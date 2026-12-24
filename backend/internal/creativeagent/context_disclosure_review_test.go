package creativeagent

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"reflect"
	"strings"
	"time"

	"github.com/cloudwego/eino/components/tool"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	img "github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// Stand in only for the editor publishing its preview. The native document
// tool executes unmodified. Do not change its receipt or give the model a
// second read grant. The ordinary batch machinery has to find the new image.
type trialEdit struct {
	tool.InvokableTool
	editor *trialEditor
}

func (w trialEdit) InvokableRun(ctx context.Context, args string, opts ...tool.Option) (string, error) {
	result, err := w.InvokableTool.InvokableRun(ctx, args, opts...)
	if err == nil && stringArgument(result, "written_revision") == "5" {
		if err := w.editor.publish(ctx); err != nil {
			// Never turn a successful write into a retryable failure.
			w.editor.stopped = err
			w.editor.trace.t.Errorf("trial preview: %v", err)
		}
	}
	return result, err
}

type trialEditor struct {
	x             *syntheticImage
	original      img.Layer
	before, after string
	rendered      []byte
	url           []byte
	trace         *disclosureTrace
	browser       bool
	stopped       error
	sent          bool
}

func attachTrialEditor(x *syntheticImage, before string, original img.Layer, trace *disclosureTrace, browser bool) *trialEditor {
	e := &trialEditor{x: x, before: before, original: original, trace: trace, browser: browser, after: x.sizedMediaRevision(x.alice, "image", "image/png", 512, 512)}
	x.service.SetImageReader(e)
	for i, d := range x.service.definitions {
		if d.entry.Key == editImageDocTool {
			x.service.definitions[i].bind = func(h *runtimeHandler) tool.InvokableTool { return trialEdit{d.bind(h), e} }
		}
	}
	return e
}

func (e *trialEditor) AgentImage(ctx context.Context, scope store.AccountScope, id string, limit int64) (*llmgateway.ImageInput, error) {
	data := e.x.preview
	if id == e.after {
		data = e.rendered
	} else if id != e.before {
		return nil, errors.New("not a trial image")
	}
	if len(data) == 0 {
		return nil, errors.New("trial preview not ready")
	}
	return (disclosurePreview{&syntheticImage{preview: data}}).AgentImage(ctx, scope, id, limit)
}

func (e *trialEditor) publish(ctx context.Context) error {
	x := e.x
	var d img.DocumentState
	err := x.alice.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		cur, err := creativedocument.ReadCurrentInTx(ctx, tx, x.doc, img.TypeKey)
		if err != nil {
			return err
		}
		if cur.Revision != 5 {
			return errors.New("unexpected revision")
		}
		return json.Unmarshal(cur.Content.Payload.LayeredImage, &d)
	})
	if err != nil {
		return err
	}
	var mask string
	if err := x.db.QueryRowContext(ctx, "SELECT manifest_id FROM creative_image_edit_inputs WHERE account_id=$1 AND document_id=$2", x.alice.AccountID(), x.doc).Scan(&mask); err != nil {
		return err
	}
	if len(d.Layers) != 2 || !reflect.DeepEqual(e.original, d.Layers[0]) || d.Layers[1].Kind != "adjustment" || d.Layers[1].Mask == nil || mask == "" || d.Layers[1].Mask.Root != mask {
		return errors.New("not the selected synthetic adjustment")
	}
	if e.browser {
		if err := e.render(ctx, d.Layers); err != nil {
			return err
		}
	} else {
		// Ordinary Go regression only checks which revision is bound. Never
		// allow this stand-in at the network boundary.
		e.rendered = x.preview
	}
	return x.alice.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		_, ok, err := tx.AdvanceImagePreview(ctx, x.doc, 5, e.after)
		if err == nil && !ok {
			return errors.New("did not publish the new preview")
		}
		return err
	})
}

func (e *trialEditor) render(ctx context.Context, layers []img.Layer) error {
	if err := e.trace.saveTiles(e.x, layers); err != nil {
		return err
	}
	return e.renderSaved(ctx)
}

func (e *trialEditor) renderSaved(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	stem := strings.TrimSuffix(e.trace.file.Name(), ".jsonl")
	cmd := exec.CommandContext(ctx, "node", "scripts/creative-image-local-adjustment.e2e.mjs", stem+".tiles.json")
	cmd.Dir = "../../../frontend"
	cmd.Env = []string{"PATH=" + os.Getenv("PATH"), "HOME=" + os.Getenv("HOME"), "TMPDIR=" + os.Getenv("TMPDIR")}
	report, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("Chrome %w: %s", err, report)
	}
	data, err := os.ReadFile(stem + ".composite.png")
	if err != nil {
		return err
	}
	e.rendered = data
	e.url = []byte("data:image/png;base64," + base64.StdEncoding.EncodeToString(e.rendered))
	e.trace.record(map[string]any{"event": "rendered", "revision": 5, "preview_id": e.after, "report": strings.TrimSpace(string(report))})
	return nil
}
