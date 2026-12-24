package creativeagent

import (
	"encoding/json"
	"fmt"
	"os"
	"slices"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativeskill"
)

const brushPackages = "../../../deploy/creative-skills"

func syncBrush(t *testing.T, f *fixture) string {
	t.Helper()
	_, err := f.skills.SyncPlatform(t.Context(), os.DirFS(brushPackages))
	checkLive(t, err)
	page, err := f.service.ListSkills(t.Context(), f.alice, "brush-painting", "", 20)
	checkLive(t, err)
	if len(page.Items) != 1 {
		t.Fatalf("brush package missing or ambiguous: %d", len(page.Items))
	}
	return page.Items[0].VersionID
}

// This checks platform routing, not whether a live model makes a good choice.
func TestBrushSkillOptional(t *testing.T) {
	pkg, err := creativeskill.ReadPackage(os.DirFS(brushPackages + "/brush-painting.v1"))
	checkLive(t, err)
	if pkg.Slug != "brush-painting" || pkg.Manifest.ManifestSchemaVersion != 2 || !slices.Equal(pkg.Manifest.RequiredTools, []string{"read_skill_resource@2"}) || len(pkg.Resources) != 4 {
		t.Fatal("unexpected dependencies or resources")
	}
	for _, prompt := range []string{"头发精修", "厚涂感，保留一层", "只用 AI 生图", "只用画笔分层画", "给生成稿补两笔", "只讲怎么画飞丝", "改画织物", "手绘雷电", "改画精密魔法阵", "停止"} {
		t.Run(prompt, func(t *testing.T) {
			f := setup(t)
			version := syncBrush(t, f)
			if syncBrush(t, f) != version {
				t.Fatal("duplicate on resync")
			}
			h := skillHandler(t, f, "", InstructionSegment{Type: "text", Text: prompt})
			text, err := h.initializeSkills(t.Context())
			checkLive(t, err)
			// Discovery text is JSON. Compare the escaped body as well as
			// literal instructions, including when the catalog omits this entry.
			body, err := json.Marshal(pkg.Instructions)
			checkLive(t, err)
			if strings.Contains(text, string(body)) || strings.Contains(text, pkg.Instructions) || f.count("creative_run_skills", "run_id=$1 AND activated_at IS NOT NULL", h.held.RunID) != 0 {
				t.Fatal("keywords activated the skill")
			}
			if !strings.Contains(text, version) {
				_, err = h.discoverSkills(t.Context(), "brush-painting", "", "discover")
				checkLive(t, err)
			}
			read := func(path string) (string, error) {
				return h.readSkillResource(t.Context(), fmt.Sprintf(`{"skill_version_id":%q,"path":"references/%s.md"}`, version, path))
			}
			if _, err = read("hair"); err == nil {
				t.Fatal("read without activation")
			}
			if prompt == "只讲怎么画飞丝" || prompt == "改画织物" {
				_, err = h.activateSkill(t.Context(), version)
				checkLive(t, err)
				names := []string{"hair", "revision"}
				if prompt == "改画织物" {
					names = []string{"form", "paths"}
				}
				for _, name := range names {
					body, err := read(name)
					checkLive(t, err)
					want, err := os.ReadFile(brushPackages + "/brush-painting.v1/references/" + name + ".md")
					checkLive(t, err)
					if body != string(want) || strings.TrimSpace(body) == "" {
						t.Fatal("missing technique", name)
					}
				}
			}
			if f.count("creative_image_jobs", "run_id=$1", h.held.RunID) != 0 {
				t.Fatal("skill should not create work")
			}
		})
	}
}

func TestBrushGroupsStayLocalInBackground(t *testing.T) {
	task := ToolTask{ToolKey: paintImageTool, State: taskSucceeded, Result: json.RawMessage(`{"written_revision":"8","brush_hints":[{}],"brush_partial":true}`)}
	content, err := noticeContent(task)
	checkLive(t, err)
	if strings.Contains(content, "brush_") || !strings.Contains(content, `"written_revision":"8"`) || !strings.Contains(string(task.Result), "brush_hints") {
		t.Fatal(content)
	}
}

func TestBrushOptionalNotes(t *testing.T) {
	pkg, err := creativeskill.ReadPackage(os.DirFS(brushPackages + "/brush-painting.v1"))
	checkLive(t, err)
	// Check the published resource boundaries rather than an editorial vocabulary.
	for _, file := range pkg.Resources {
		body, err := os.ReadFile(brushPackages + "/brush-painting.v1/" + file.Path)
		checkLive(t, err)
		if !strings.Contains(pkg.Instructions, file.Path) || file.SHA256 != digestBytes(body) {
			t.Errorf("resource missing or not the published revision: %s", file.Path)
		}
		if strings.Contains(pkg.Description+pkg.Instructions, strings.TrimSpace(string(body))) {
			t.Errorf("optional resource inlined in entry point: %s", file.Path)
		}
	}
}
