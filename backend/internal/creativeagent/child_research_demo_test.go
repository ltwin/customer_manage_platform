//go:build shootdemo

package creativeagent

import (
	"context"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

func TestShootDemoChildSources(t *testing.T) {
	for _, mode := range []string{"researcher", "general", "foreign", "fake"} {
		t.Run(mode, func(t *testing.T) {
			f, c, _ := studioSet(t)
			useChildren(t, f)
			ref := approveRole(t, f, "旅人").Revision
			consent := libraryConsent(t, f, c.ID)
			if mode == "foreign" {
				ref = f.revision(f.alice, "私有笔记")
			}
			who, skills := "researcher", ""
			if mode == "general" {
				who = "general"
				skills = `,"skills":["continuity"]`
			}
			finished := false
			f.vendor.script = func(_ context.Context, r llmgateway.ProviderRequest, n int) (llmgateway.Result, error) {
				if n == 1 {
					return scriptedResult(r, call("ask", 0, delegateTool, `{"agent":"`+who+`","references":["`+ref+`"],"task":"核对服装"`+skills+`}`)), nil
				}
				if n == 2 && mode != "foreign" {
					v := requestText(r)
					if !strings.Contains(v, "测试夹克") || strings.Contains(v, "秘密") || len(r.Chat.Tools) != 1 || r.Chat.Tools[0].Name != "submit_evidence" || strings.Contains(v, "连续性检查") != (mode == "general") {
						t.Error("wrong materials")
					}
					quote := "夹克"
					if mode == "fake" {
						quote = "不存在的红伞"
					}
					return scriptedResult(r, call("result", 0, "submit_evidence", `{"evidence":[{"source":1,"quote":"`+quote+`","fact":"衣着"}],"unknown":"鞋子"}`)), nil
				}
				if mode == "foreign" || mode == "fake" {
					finished = lastTool(r)["report"] == nil && len(r.Chat.Messages) > 2
				} else {
					finished = lastTool(r)["report"] != nil && strings.Contains(requestText(r), "鞋子")
				}
				return scriptedResult(r), nil
			}
			run, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "秘密"})
			if err != nil {
				t.Fatal(err)
			}
			if err = f.work(f.alice, run.ID); err != nil || !finished {
				t.Fatal("source verification", err)
			}
		})
	}
}

func TestShootDemoScopedPages(t *testing.T) {
	full := []sourceNote{{Number: 1, Text: strings.Repeat("人", 1200) + "落脚"}}
	preview, reader := pageReader(full)
	if preview[0].Pages != 2 || strings.Contains(preview[0].Text, "落脚") || reader == nil {
		t.Fatal("unexpected first page")
	}
	for _, attempt := range []string{`{"source":1,"page":3}`, `{"source":2,"page":1}`, `{"source":0,"page":1}`, `{"source":1,"page":-1}`, `{"source":1,"page":2,"id":"another"}`} {
		if _, err := reader.Read(attempt); err == nil {
			t.Fatal(attempt)
		}
	}
	v, err := reader.Read(`{"source":1,"page":2}`)
	if err != nil || !strings.Contains(v, "落脚") {
		t.Fatal(v, err)
	}
}
