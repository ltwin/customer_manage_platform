//go:build shootdemo

package creativeagent

import (
	"encoding/json"
	"os"
	"os/exec"
	"reflect"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// Crosses the same admission, native document writer and operation receipt
// as the interactive demo. Two identical rigs exchange places and a prop.
func TestShootDemoSeries(t *testing.T) {
	if _, err := os.Stat("../../../var/v9/builtin/catalog.json"); os.IsNotExist(err) {
		if os.Getenv("SHOOT_REQUIRE_MODELS") == "1" {
			t.Fatal("missing built-in model files")
		}
		t.Skip("needs the local shootdemo model pack")
	}
	raw, err := os.ReadFile("../creativescene/models.json")
	if err != nil {
		t.Fatal(err)
	}
	creativescene.UseBuiltinModelsForTest(t, raw)
	f, conv, _, doc := visualScene(t, true)
	handle := texturedHandler(t, f, conv.ID)
	t.Chdir("../../..")
	ctx := t.Context()
	body, err := exec.CommandContext(ctx, "node", "--input-type=module", "-e", `import {fixture} from './frontend/scripts/shoot14-fixtures.mjs';console.log(JSON.stringify(fixture()))`).Output()
	if err != nil {
		t.Fatal(err)
	}
	run := func(key string, rev, src int64, design string) (string, error) {
		t.Helper()
		args, _ := json.Marshal(map[string]any{"document_id": doc, "based_on_revision": rev, "source_revision": src, "design_json": design})
		return (&seriesTool{handle}).InvokableRun(withToolStep(ctx, key), string(args))
	}
	read := func() creativescene.Scene {
		t.Helper()
		var scene creativescene.Scene
		err := f.alice.WithTxScope(ctx, func(tx store.TxAccountScope) error {
			cur, e := creativedocument.ReadCurrentInTx(ctx, tx, doc, "scene")
			if e != nil {
				return e
			}
			return json.Unmarshal(cur.Content.Payload.Scene, &scene)
		})
		if err != nil {
			t.Fatal(err)
		}
		return scene
	}
	r, err := run("series-one", 1, 0, string(body))
	if err != nil {
		t.Fatal(err)
	}
	before := read()
	if before.Timeline == nil || len(before.Timeline.Markers) != 3 || handle.docRevision(t, doc) != 2 {
		t.Fatal("expected three shots in one revision")
	}
	again, err := run("series-one", 1, 0, string(body))
	var first, replay any
	if err != nil || json.Unmarshal([]byte(r), &first) != nil || json.Unmarshal([]byte(again), &replay) != nil || !reflect.DeepEqual(first, replay) || handle.docRevision(t, doc) != 2 {
		t.Fatalf("replay %v · revision %d", err, handle.docRevision(t, doc))
	}
	if _, err = run("stale", 1, 0, string(body)); err == nil {
		t.Fatal("stale scene was overwritten")
	}
	m := before.Timeline.Markers[1]
	design := strings.ReplaceAll(`{"from":"SOURCE","shots":[{"name":"机位 B","camera":{"at":[1,1,3],"to":[0,1,0],"aspect":"4:5","mm":42}},{"name":"侧光","light":{"sky":"#334455","ambient":0.17,"ev":-0.6,"lamps":[{"name":"斜侧","at":[-2,2,1],"to":[0,1,0],"tint":"#fffacd","power":45,"width":0.6,"height":0.6}]}},{"name":"亮调","light":{"sky":"#deeffe","ambient":0.8,"ev":0.1,"lamps":[]}}]}`, "SOURCE", m.ID)
	if _, err = run("light", 2, 0, design); err != nil {
		t.Fatal(err)
	}
	after := read()
	if len(after.Timeline.Markers) != 6 {
		t.Fatal("missing cameras")
	}
	lit := creativescene.EvaluateAt(after, 72)
	if *lit.Environment.Sky.Color != "#334455" || lit.Environment.Ambient.Intensity != 0.17 || lit.Render.ExposureEV != -0.6 {
		t.Fatalf("lighting %+v %+v", lit.Environment, lit.Render)
	}
	for _, marker := range after.Timeline.Markers {
		if marker.VariantOf != "" && marker.VariantOf != m.ID {
			t.Fatal("wrong origin")
		}
	}
	for _, frame := range []int{0, 24, 48} {
		old, next := creativescene.EvaluateAt(before, frame), creativescene.EvaluateAt(after, frame)
		if *next.Environment.Sky.Color != *old.Environment.Sky.Color || next.Render.ExposureEV != old.Render.ExposureEV {
			t.Fatal("relighting leaked")
		}
		for i, o := range old.Objects {
			a, b := o, next.Objects[i]
			a.BoneLinks = nil
			b.BoneLinks = nil
			ba, _ := json.Marshal(a)
			bb, _ := json.Marshal(b)
			if string(ba) != string(bb) {
				t.Fatalf("%d · original object %s changed", frame, o.Name)
			}
		}
		for _, o := range next.Objects[len(old.Objects):] {
			if o.Light != nil && o.Visible {
				t.Fatal("trial light visible in original")
			}
		}
	}
	var reply struct{ Roles []struct{ Actor string } }
	if json.Unmarshal([]byte(r), &reply) != nil || len(reply.Roles) != 2 {
		t.Fatal("missing role identities")
	}
	adjustment := strings.NewReplacer("SRC", m.ID, "ACTOR", reply.Roles[0].Actor).Replace(`{"from":"SRC","shots":[{"name":"停顿","intent":"保持视线","adaptation":"躯干回转","actors":[{"object_id":"ACTOR","joints":{"chest":{"yaw":-12}}}]}]}`)
	if _, err = run("pose", 3, 2, adjustment); err != nil {
		t.Fatal(err)
	}
	if handle.docRevision(t, doc) != 4 || len(read().Timeline.Markers) != 7 {
		t.Fatal("pinned source branch lost other edits")
	}
}
