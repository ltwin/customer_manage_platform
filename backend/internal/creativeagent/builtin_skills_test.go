package creativeagent

import (
	"io/fs"
	"os"
	"slices"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativeskill"
)

// Every built-in package is synced into every deployment on start. One that
// names a tool this runtime does not register is hidden from the picker as
// unavailable, so a manifest that drifts from the registry has to fail here
// rather than ship as a skill nobody can see.
func TestBuiltInSkillPackagesOnlyNameRegisteredTools(t *testing.T) {
	root := os.DirFS("../../../deploy/creative-skills")
	entries, err := fs.ReadDir(root, ".")
	if err != nil {
		t.Fatal(err)
	}
	registered := map[string]bool{}
	for _, definition := range agentToolDefinitions() {
		tool := definition.entry
		registered[toolRef(tool.Key, tool.Version)] = true
	}
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		sub, err := fs.Sub(root, entry.Name())
		if err != nil {
			t.Fatal(err)
		}
		pkg, err := creativeskill.ReadPackage(sub)
		if err != nil {
			t.Fatalf("%s: %v", entry.Name(), err)
		}
		if ok, why := runnableHere(registered, pkg.Manifest.Dependencies()); !ok {
			t.Errorf("%s: %s", entry.Name(), why)
		}
	}
}

func TestSceneFundamentalsBuiltInSkillPackage(t *testing.T) {
	sub := os.DirFS("../../../deploy/creative-skills/scene-fundamentals.v1")
	pkg, err := creativeskill.ReadPackage(sub)
	if err != nil {
		t.Fatalf("read scene-fundamentals.v1: %v", err)
	}
	if pkg.Slug != "scene-fundamentals" || pkg.DisplayName != "3D 场景基础指南" || pkg.Manifest.ManifestSchemaVersion != 2 {
		t.Fatalf("unexpected package header: slug=%q display=%q schema=%d", pkg.Slug, pkg.DisplayName, pkg.Manifest.ManifestSchemaVersion)
	}
	if len(pkg.Description) == 0 || len(pkg.Description) > 192 {
		t.Fatalf("description UTF-8 bytes=%d must be within 1..192", len(pkg.Description))
	}
	// Must only bind unconditional tools so text-only models and accounts without
	// library consent can still discover and load the base 3D skill.
	for _, forbidden := range []string{"render_view@1", "read_library@2", "search_assets@2"} {
		if slices.Contains(pkg.Manifest.RequiredTools, forbidden) {
			t.Errorf("scene-fundamentals must not require conditional tool %s", forbidden)
		}
	}
	for _, required := range []string{"read_scene@1", "edit_scene@1", "read_skill_resource@2"} {
		if !slices.Contains(pkg.Manifest.RequiredTools, required) {
			t.Errorf("scene-fundamentals missing required tool %s", required)
		}
	}
	gotResources := map[string]bool{}
	for _, r := range pkg.Resources {
		gotResources[r.Path] = true
	}
	for _, want := range []string{
		"references/render-and-output.md",
		"references/environment-and-volumes.md",
		"references/lighting-and-exposure.md",
		"references/camera-materials-workflow.md",
	} {
		if !gotResources[want] {
			t.Errorf("scene-fundamentals missing resource %s", want)
		}
	}
	// Every text file in the package must stay neutral (no profession wording).
	err = fs.WalkDir(sub, ".", func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil || d.IsDir() {
			return walkErr
		}
		raw, err := fs.ReadFile(sub, p)
		if err != nil {
			return err
		}
		if strings.Contains(string(raw), "摄影师") {
			t.Errorf("scene-fundamentals.v1/%s names a profession", p)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}
