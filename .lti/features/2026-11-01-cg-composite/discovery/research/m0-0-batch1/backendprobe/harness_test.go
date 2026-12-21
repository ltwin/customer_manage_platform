// 只通过临时测试包运行。主线未打补丁，所有文档、瓦片、媒体都经现有领域入口。
package batchprobe

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	doc "github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	img "github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/platform/auth"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store/storetest"
	"github.com/samson/customer-manage-platform/backend/internal/platform/versionedfs"
)

const account = "m00-test"

func TestMain(m *testing.M) {
	if os.Getenv("M00_CHILD") != "" {
		os.Exit(m.Run())
	}
	storetest.Main(m, store.MigrateUp)
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func require(t *testing.T, ok bool, msg string, args ...any) {
	t.Helper()
	if !ok {
		t.Fatalf(msg, args...)
	}
}

func sum(b []byte) string { return fmt.Sprintf("%x", sha256.Sum256(b)) }
func encode(t *testing.T, v any) []byte {
	t.Helper()
	b, err := json.Marshal(v)
	must(t, err)
	return b
}

func read(t *testing.T, name string) []byte {
	t.Helper()
	b, err := os.ReadFile(name)
	must(t, err)
	return b
}

func writeJSON(t *testing.T, name string, v any) {
	t.Helper()
	b, err := json.MarshalIndent(v, "", "  ")
	must(t, err)
	must(t, os.WriteFile(name, append(b, '\n'), 0600))
}

type process struct {
	DB      string
	Objects string
	Samples string
	Reports string
	Old     string
	Copy    string
	Patches []string
}

type ids struct {
	Old, Copy string
	Patches   []string
}

// 每段独立启动测试二进制。只有原生文档 ID、对象存储、数据库在段间传递。
// 冷读进程没有样本路径和旧进程输出目录，且不继承任何服务凭证。
func TestRoundTrip(t *testing.T) {
	base, err := filepath.Abs(os.Getenv("M00_DATA"))
	must(t, err)
	require(t, os.Getenv("M00_DATA") != "", "指定一次性输出目录")
	path := filepath.Join(base, "native")
	must(t, os.MkdirAll(path, 0700))
	exe, err := os.Executable()
	must(t, err)
	conn := storetest.NewURL(t)
	db, err := sql.Open("pgx", conn)
	must(t, err)
	_, err = db.ExecContext(t.Context(), "INSERT INTO accounts(id,password_hash,status) VALUES($1,'test','active'),('m00-other','test','active')", account)
	must(t, err)
	must(t, db.Close())
	job := process{DB: conn, Objects: t.TempDir()}
	for _, phase := range []string{"legacy", "adopt", "cold", "rework", "reopen", "rollback", "capacity"} {
		out := filepath.Join(path, phase)
		must(t, os.MkdirAll(out, 0700))
		job.Reports = out
		job.Samples = ""
		input := phase == "legacy" || phase == "adopt" || phase == "rework"
		if input {
			job.Samples = base
		}
		ctx, cancel := context.WithTimeout(t.Context(), 2*time.Minute)
		cmd := exec.CommandContext(ctx, exe, "-test.run=^TestProcess$", "-test.v", "-test.timeout=110s")
		cmd.Stdin = bytes.NewReader(encode(t, job))
		cmd.Dir = t.TempDir()
		cmd.Env = []string{"M00_CHILD=" + phase, "HOME=" + cmd.Dir, "TMPDIR=" + cmd.Dir}
		result, err := cmd.CombinedOutput()
		cancel()
		t.Logf("%s %s", phase, strings.ReplaceAll(string(result), conn, "[临时库]"))
		must(t, err)
		if input {
			var refs ids
			must(t, json.Unmarshal(read(t, filepath.Join(out, "ids.json")), &refs))
			job.Old, job.Copy, job.Patches = refs.Old, refs.Copy, refs.Patches
		}
	}
	checkEvidence(t, path)
}

type bench struct {
	process
	t      *testing.T
	ctx    context.Context
	scope  store.AccountScope
	other  store.AccountScope
	upload img.TileUploads
	db     *sql.DB
}

func TestProcess(t *testing.T) {
	phase := os.Getenv("M00_CHILD")
	if phase == "" {
		t.Skip("由 TestRoundTrip 创建隔离会话")
	}
	var p process
	must(t, json.NewDecoder(os.Stdin).Decode(&p))
	ctx := img.WithReader(t.Context(), "paint-v1")
	db, err := sql.Open("pgx", p.DB)
	must(t, err)
	t.Cleanup(func() { must(t, db.Close()) })
	st, err := store.Open(ctx, p.DB)
	must(t, err)
	t.Cleanup(st.Close)
	key := bytes.Repeat([]byte{7}, 32)
	sign, err := creativemedia.NewPartSigner(key, "/parts")
	must(t, err)
	fs, err := versionedfs.NewLocal(p.Objects, sign)
	must(t, err)
	cfg := creativemedia.DefaultConfig()
	media, err := creativemedia.NewService(cfg, fs, creativemedia.NewVerifier(cfg), key, "/media")
	must(t, err)
	b := bench{process: p, t: t, ctx: ctx, db: db, scope: st.ScopeFor(auth.AccountContext{AccountID: account}), other: st.ScopeFor(auth.AccountContext{AccountID: "m00-other"}), upload: img.TileUploads{Media: media}}
	t.Logf("pid=%d local=%s samples=%v", os.Getpid(), fs.Driver(), p.Samples != "")
	switch phase {
	case "legacy":
		b.legacy()
	case "adopt":
		b.adopt()
	case "cold", "reopen":
		b.reopen(phase)
	case "rework":
		b.rework()
	case "rollback":
		b.rollback()
	case "capacity":
		b.capacity()
	default:
		t.Fatal("未知检查")
	}
}

type obj = map[string]any

func cmd(t *testing.T, v any) creativeops.Command {
	return creativeops.Command{OperationID: uuid.NewString(), CreatedAt: time.Now(), Payload: encode(t, v)}
}

func (b *bench) create(name string, width int) string {
	ty, ok := doc.Lookup(img.TypeKey)
	require(b.t, ok, "主线没有注册图像文档")
	var d doc.Document
	err := b.scope.WithTxScope(b.ctx, func(tx store.TxAccountScope) error {
		var e error
		d, e = doc.CreateInTx(b.ctx, tx, ty, name, encode(b.t, obj{"canvas": obj{"width": width, "height": width}}), doc.Photographer)
		return e
	})
	must(b.t, err)
	return d.ID
}

type state struct {
	ID       string            `json:"id"`
	Revision string            `json:"revision"`
	Content  string            `json:"content_revision_id"`
	Units    map[string]string `json:"unit_revs"`
	Image    img.DocumentState `json:"image"`
}

func (b *bench) get(id string) state {
	raw, err := doc.Read(b.ctx, b.scope, id)
	must(b.t, err)
	var s state
	must(b.t, json.Unmarshal(raw, &s))
	require(b.t, s.ID == id && s.Revision != "" && s.Image.Version == 1, "未识别的图像文档")
	return s
}

func (b *bench) change(s state, ops ...obj) (doc.CommandResult, error) {
	in := obj{"document_id": s.ID, "operations": ops, "expected": s.Units}
	if ops[0]["op"] == "restore" {
		delete(in, "expected")
		in["expected_revision"] = s.Revision
	}
	r, err := doc.Command(b.ctx, b.scope, cmd(b.t, in))
	var answer doc.CommandResult
	if err == nil {
		err = json.Unmarshal(r.Outcome.Response, &answer)
	}
	return answer, err
}

func (b *bench) apply(s state, ops ...obj) state {
	b.t.Helper()
	r, err := b.change(s, ops...)
	must(b.t, err)
	next := b.get(s.ID)
	require(b.t, next.Revision == fmt.Sprint(int64(r.Revision)) && next.Revision != s.Revision, "回执版次与实读不符")
	return next
}
