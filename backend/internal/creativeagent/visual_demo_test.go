//go:build shootdemo

package creativeagent

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

func TestShootDemoVisualResearch(t *testing.T) {
	prior, v := generationStudio, visualStudio
	generationStudio, visualStudio = true, true
	defer func() { generationStudio, visualStudio = prior, v }()
	p := &proposalTool{}
	for _, a := range []string{`{"name":"阿米娅","variant":"近卫","appearance":"默认服装","missing":"背部待推演"}`, `{"name":"阿米娅","question":"术师还是近卫？"}`} {
		if _, err := p.InvokableRun(context.Background(), a); err != nil {
			t.Fatal(err)
		}
	}
	for _, a := range []string{`{"name":"阿米娅","uses":["背面"]}`, `{"name":"阿米娅"}`, `{"name":"阿米娅","appearance":"默认服装","picks":[1,2,3,4]}`} {
		if _, err := p.InvokableRun(context.Background(), a); err == nil {
			t.Fatal(a)
		}
	}
}

func TestShootDemoVisualXML(t *testing.T) {
	const start = `<svg viewBox="0 0 100 150">`
	const end = `</svg>`
	for _, s := range []string{`<path d="M1 1L99 99" stroke="#abc"/>`, `<defs><linearGradient id="day"><stop offset="10%" stop-color="#fff"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#day)"/><text x="20">甲 &amp; 乙</text>`} {
		ok, err := cleanVisual(start + s + end)
		if err != nil {
			t.Fatal(err)
		}
		again, err := cleanVisual(ok)
		if err != nil || again != ok {
			t.Fatal(err, again)
		}
	}
	for _, s := range []string{`<script/>`, `<rect onclick='go()'/>`, `<image href='https://example.org'/>`, `<foreignObject/>`, `<text style='color:red'/>`, `<circle fill='url(//example.org)'/>`, `<animate/>`, `<rect/></svg><svg>`, `<g>`, `<use href='#x'/>`, `<g onload="x"/>`, `<!DOCTYPE x>`, `<path fill="url(#missing)"/>`, `<g xmlns:s="https://example.org"><s:text/></g>`, `<rect x='1' x='2'/>`, `<circle fill='url(&#35;bad)'/>`} {
		if _, err := cleanVisual(start + s + end); err == nil {
			t.Fatal(s)
		}
	}
}

func TestShootDemoVisualVersions(t *testing.T) {
	useGenerationStudio(t)
	old := visualStudio
	defer func() { visualStudio = old }()
	enableVisualTools()
	f := setup(t)
	f.queue()
	c := f.conversation(f.alice, f.canvasID)
	consent := libraryConsent(t, f, c.ID)
	const first = `{"title":"提剑","intent":"看斜线","svg":"<svg viewBox='0 0 300 400'><path d='M10 20L120 200' stroke='red'/></svg>"}`
	id := ""
	for _, phase := range []string{"first", "edit"} {
		before := f.vendor.calls()
		f.vendor.script = func(_ context.Context, r llmgateway.ProviderRequest, n int) (llmgateway.Result, error) {
			if n > before+1 {
				return scriptedResult(r), nil
			}
			args := first
			if phase == "edit" {
				args = fmt.Sprintf(`{"title":"压剑","intent":"握点不变","parent":%q,"before":"M10 20","after":"M10 80"}`, id)
			}
			return scriptedResult(r, call("d", 0, presentVisual, args)), nil
		}
		run, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "画个构图示意"})
		if err != nil {
			t.Fatal(err)
		}
		if err = f.work(f.alice, run.ID); err != nil {
			t.Fatal(err)
		}
		var step string
		if err = f.db.QueryRow("select id from creative_agent_steps where run_id=$1 and tool_key='present_visual' and state='succeeded'", run.ID).Scan(&step); err != nil {
			t.Fatal(err)
		}
		canvas, err := creativecanvas.GetCanvas(t.Context(), f.alice, f.canvasID)
		if err != nil || len(canvas.Nodes) != 0 {
			t.Fatal("unexpected canvas write", err)
		}
		v, err := LoadVisual(t.Context(), f.alice, canvas, step)
		if err != nil || v.ID != step || v.Parent != id {
			t.Fatal(err, v)
		}
		if phase == "edit" && !strings.Contains(v.SVG, "M10 80L120 200") {
			t.Fatal(v)
		}
		if _, err := LoadVisual(t.Context(), f.bob, canvas, step); err == nil {
			t.Fatal("not isolated")
		}
		canvas.ID = "other"
		if _, err := LoadVisual(t.Context(), f.alice, canvas, step); err == nil {
			t.Fatal("wrong canvas")
		}
		id = step
	}
}

func TestShootDemoVisualFragment(t *testing.T) {
	const s = `<g><path d="M1 1"></path><line x1="1"></line></g>`
	if got := matchingFragment(s, "</path>\n  <line"); got != "</path><line" {
		t.Fatal(got)
	}
	for _, bad := range []string{"", "M 1 1", "1", "<path d='M1 1'>"} {
		if matchingFragment(s, bad) != "" {
			t.Fatal(bad)
		}
	}
}

func TestShootDemoVisualMarker(t *testing.T) {
	const s = `<svg viewBox="0 0 80 80"><defs><marker id="arrow" markerWidth="8" markerHeight="8" refX="2" refY="4" orient="auto"><path d="M0 0L8 4L0 8Z"/></marker></defs><line x1="8" x2="74" marker-end="url(#arrow)"/></svg>`
	if _, err := cleanVisual(s); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{strings.Replace(s, "<path", `<path marker-end="url(#arrow)"`, 1), strings.Replace(s, "#arrow", "https://example.org", 1), strings.Replace(s, "marker-end", "clip-path", 1)} {
		if _, err := cleanVisual(bad); err == nil {
			t.Fatal(bad)
		}
	}
}
