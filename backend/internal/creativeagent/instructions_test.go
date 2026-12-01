package creativeagent

import (
	"context"
	"go/ast"
	"go/parser"
	"go/token"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

type nopWebImageImporter struct{}

func (nopWebImageImporter) PrepareWebImage(context.Context, store.AccountScope, string, string, string, creativemedia.WebImageAdmitFunc) (creativemedia.PreparedWebImage, error) {
	return creativemedia.PreparedWebImage{}, nil
}

func (nopWebImageImporter) CommitWebImageInTx(context.Context, store.TxAccountScope, creativemedia.PreparedWebImage, creativecontent.RightsDeclarationInput, func(creativecontent.Revision) error) (creativecontent.Revision, error) {
	return creativecontent.Revision{}, nil
}

func (nopWebImageImporter) AbortPreparedWebImage(context.Context, store.AccountScope, creativemedia.PreparedWebImage) error {
	return nil
}

func TestBaseInstructionCoversRegisteredToolsAndPrecedesSkill(t *testing.T) {
	checkEntries := func(label string, entries []ToolEntry) {
		t.Helper()
		for _, entry := range entries {
			if entry.Key == loadSkillTool || entry.Key == readSkillTool || entry.Key == readResultTool {
				continue
			}
			if !strings.Contains(assistantInstruction, entry.Key) {
				t.Errorf("%s: missing %s", label, entry.Key)
			}
		}
	}
	checkEntries("default", runtimeToolEntries())

	withConditional := &Service{
		fetcher:     &stubFetcher{},
		webImporter: nopWebImageImporter{},
	}
	condEntries := deployedToolEntries(withConditional)
	var condKeys []string
	for _, entry := range condEntries {
		condKeys = append(condKeys, entry.Key)
	}
	for _, required := range []string{createCharacterTool, reviseCharacterTool, searchImagesTool, importWebImagesTool} {
		if !slices.Contains(condKeys, required) {
			t.Fatalf("conditional service did not deploy %s: %v", required, condKeys)
		}
	}
	checkEntries("conditional", condEntries)

	for _, name := range []string{setNodePromptTool, generateNodeTool, compressImageTool} {
		if !strings.Contains(assistantInstruction, name) {
			t.Errorf("missing %s", name)
		}
	}
	joined := joinInstruction("skill instruction")
	if !strings.HasPrefix(joined, strings.TrimSpace(assistantInstruction)) || !strings.HasSuffix(joined, "skill instruction") {
		t.Fatal("skill changed instruction order")
	}
}

// External MCP tools must not expose the four new character-write or web-image
// tools in this phase. Uses negative assertions (no hardcoded total count) so
// parallel MCP work such as mcp-write-generate remains compatible.
func TestExternalToolsExcludeCharacterWriteAndWebImageTools(t *testing.T) {
	svc := &Service{
		fetcher:     &stubFetcher{},
		webImporter: nopWebImageImporter{},
	}
	ext := svc.ExternalTools(ExternalConfig{BaseURL: "https://crm.example.com"})
	tools, err := ext.List()
	if err != nil {
		t.Fatal(err)
	}
	forbidden := []string{createCharacterTool, reviseCharacterTool, searchImagesTool, importWebImagesTool}
	for _, tool := range tools {
		if slices.Contains(forbidden, tool.Name) {
			t.Errorf("external MCP catalog unexpectedly exposed %s", tool.Name)
		}
	}
}

// Model-visible words name the person neutrally: the creator may be a
// photographer today and anything else tomorrow (owner 2026-10-14). Every
// string literal of the package is checked, which covers tool descriptions,
// refusals and instructions alike; comments are free to say photographer.
func TestModelVisibleTextNamesNoProfession(t *testing.T) {
	if strings.Contains(assistantInstruction, "摄影师") {
		t.Error("base instruction names a profession")
	}
	fset := token.NewFileSet()
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range files {
		if strings.HasSuffix(name, "_test.go") {
			continue
		}
		file, err := parser.ParseFile(fset, name, nil, parser.SkipObjectResolution)
		if err != nil {
			t.Fatal(err)
		}
		ast.Inspect(file, func(n ast.Node) bool {
			if lit, ok := n.(*ast.BasicLit); ok && lit.Kind == token.STRING && strings.Contains(lit.Value, "摄影师") {
				t.Errorf("%s names a profession", fset.Position(lit.Pos()))
			}
			return true
		})
	}
}

// AC-15: the repaint guidance names the fields read_canvas gives an export
// image, taken from the types themselves, so renaming one fails here instead
// of leaving the guidance pointing at nothing.
func TestRepaintGuidanceNamesTheExportSource(t *testing.T) {
	tag := func(v any, field string) string {
		f, ok := reflect.TypeOf(v).FieldByName(field)
		if !ok {
			t.Fatalf("no field %s", field)
		}
		return strings.Split(f.Tag.Get("json"), ",")[0]
	}
	names := []string{
		tag(canvasNodeContext{}, "ExportSource"), tag(exportSourceContext{}, "Lens"), tag(exportSourceContext{}, "State"),
		tag(creativecanvas.SceneExportLens{}, "DepthOfField"), tag(creativecanvas.SceneExportLens{}, "FocusObjectName"), tag(creativecanvas.SceneExportLens{}, "FocusM"),
		creativecanvas.BasedOnStale,
	}
	for _, name := range names {
		if !strings.Contains(assistantInstruction, name) {
			t.Errorf("the repaint guidance does not name %s", name)
		}
	}
}
