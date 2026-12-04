package creativeagent

import (
	"encoding/json"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"math"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/cloudwego/eino/schema"

	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

// All newly introduced model-visible text for scene-agent-posing (base.md,
// deploy/creative-skills/scene-posing.v1/**, and scene_pose_tool.go) must
// address the user neutrally as 「创作者」 and never contain 「摄影师」 or 「用户」.
func TestScenePosingModelVisibleTextHasNoForbiddenWords(t *testing.T) {
	forbidden := []string{"摄影师", "用户"}
	checkText := func(source, content string) {
		t.Helper()
		for _, word := range forbidden {
			if strings.Contains(content, word) {
				t.Errorf("%s contains forbidden word %q", source, word)
			}
		}
	}

	// 1. instructions/base.md (entire embedded instruction)
	checkText("instructions/base.md", assistantInstruction)

	// 2. Every file under deploy/creative-skills/scene-posing.v1/
	skillRoot := filepath.Join("..", "..", "..", "deploy", "creative-skills", "scene-posing.v1")
	seenSkillFiles := 0
	if err := filepath.WalkDir(skillRoot, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			return nil
		}
		raw, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		seenSkillFiles++
		checkText(path, string(raw))
		return nil
	}); err != nil {
		t.Fatalf("walk %s: %v", skillRoot, err)
	}
	if seenSkillFiles < 3 {
		t.Fatalf("expected at least 3 files under %s (manifest.json, SKILL.md, references/joint-guide.md), got %d", skillRoot, seenSkillFiles)
	}

	// 3. Every string literal in scene_pose_tool.go
	fset := token.NewFileSet()
	file, err := parser.ParseFile(fset, "scene_pose_tool.go", nil, parser.SkipObjectResolution)
	if err != nil {
		t.Fatal(err)
	}
	ast.Inspect(file, func(n ast.Node) bool {
		if lit, ok := n.(*ast.BasicLit); ok && lit.Kind == token.STRING {
			checkText(fset.Position(lit.Pos()).String(), lit.Value)
		}
		return true
	})

	// 4. Rendered pose_character tool schema & description (current & legacy)
	for _, legacy := range []bool{false, true} {
		h := &runtimeHandler{legacyToolSchemas: legacy}
		info := h.poseCharacterInfo()
		checkText("pose_character.Desc", info.Desc)
		defs, err := llmgateway.EinoToolDefinitions([]*schema.ToolInfo{info})
		if err != nil {
			t.Fatalf("EinoToolDefinitions(legacy=%v): %v", legacy, err)
		}
		checkText("pose_character.InputSchema", string(defs[0].InputSchema))
	}
}

func TestPoseCharacterSchemaPassesGatewaySubset(t *testing.T) {
	for _, legacy := range []bool{false, true} {
		h := &runtimeHandler{legacyToolSchemas: legacy}
		info, err := (&sceneTool{handler: h, name: poseCharacterTool}).Info(t.Context())
		if err != nil {
			t.Fatalf("Info(legacy=%v): %v", legacy, err)
		}
		defs, err := llmgateway.EinoToolDefinitions([]*schema.ToolInfo{info})
		if err != nil {
			t.Fatalf("EinoToolDefinitions(legacy=%v): %v", legacy, err)
		}
		if len(defs) != 1 || defs[0].Name != poseCharacterTool {
			t.Fatalf("unexpected defs: %+v", defs)
		}
		hasBG := strings.Contains(string(defs[0].InputSchema), `"run_in_background"`)
		if hasBG == legacy {
			t.Fatalf("legacy=%v: has run_in_background=%v", legacy, hasBG)
		}
		// Validate through the gateway's exact ChatRequest validator.
		req := llmgateway.ChatRequest{
			ContractVersion: llmgateway.ContractVersion,
			ModelKey:        "test-model",
			OutputLimit:     1024,
			Tools:           defs,
			Messages:        []llmgateway.Message{{Role: llmgateway.RoleUser, Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: "hi"}}}},
		}
		if err := req.Validate(); err != nil {
			t.Fatalf("gateway Validate(legacy=%v): %v", legacy, err)
		}
	}
}

// validateJSONSchemaNode recursively validates a decoded JSON value against
// the gateway-projected JSON Schema subset (type, properties, required,
// additionalProperties: false, enum, items).
func validateJSONSchemaNode(schemaObj map[string]any, value any, path string) error {
	kind, _ := schemaObj["type"].(string)
	if rawEnum, ok := schemaObj["enum"].([]any); ok {
		matched := false
		for _, allowed := range rawEnum {
			if allowed == value {
				matched = true
				break
			}
		}
		if !matched {
			return fmt.Errorf("%s: value %#v not in enum %v", path, value, rawEnum)
		}
	}
	switch kind {
	case "object":
		obj, ok := value.(map[string]any)
		if !ok {
			return fmt.Errorf("%s: expected object, got %T", path, value)
		}
		props, _ := schemaObj["properties"].(map[string]any)
		if reqRaw, ok := schemaObj["required"].([]any); ok {
			for _, item := range reqRaw {
				reqKey, _ := item.(string)
				if _, exists := obj[reqKey]; !exists {
					return fmt.Errorf("%s: missing required property %q", path, reqKey)
				}
			}
		}
		closed, hasAP := schemaObj["additionalProperties"].(bool)
		for k, v := range obj {
			childSchemaRaw, known := props[k]
			if !known {
				if hasAP && !closed {
					return fmt.Errorf("%s.%s: disallowed additional property", path, k)
				}
				continue
			}
			childSchema, ok := childSchemaRaw.(map[string]any)
			if !ok {
				return fmt.Errorf("%s.%s: invalid child schema %T", path, k, childSchemaRaw)
			}
			if err := validateJSONSchemaNode(childSchema, v, path+"."+k); err != nil {
				return err
			}
		}
	case "array":
		arr, ok := value.([]any)
		if !ok {
			return fmt.Errorf("%s: expected array, got %T", path, value)
		}
		if itemSchema, ok := schemaObj["items"].(map[string]any); ok {
			for i, elem := range arr {
				if err := validateJSONSchemaNode(itemSchema, elem, fmt.Sprintf("%s[%d]", path, i)); err != nil {
					return err
				}
			}
		}
	case "string":
		if _, ok := value.(string); !ok {
			return fmt.Errorf("%s: expected string, got %T", path, value)
		}
	case "integer":
		num, ok := value.(float64)
		if !ok || math.Trunc(num) != num {
			return fmt.Errorf("%s: expected integer, got %#v", path, value)
		}
	case "number":
		if _, ok := value.(float64); !ok {
			return fmt.Errorf("%s: expected number, got %T", path, value)
		}
	case "boolean":
		if _, ok := value.(bool); !ok {
			return fmt.Errorf("%s: expected boolean, got %T", path, value)
		}
	default:
		return fmt.Errorf("%s: unsupported schema type %q", path, kind)
	}
	return nil
}

// Regression test for P0-1 & P1-5: llmgateway.EinoToolDefinitions closes every
// object schema with additionalProperties: false. Verify that joints (25 core
// bones -> exact semantic axes), fingers (5 fingers -> curl/spread), and
// ik[].pole_hint (enum) / pole_vector (vec3) all validate cleanly against the
// closed projected schema while rejecting unknown keys/values.
func TestPoseCharacterClosedSchemaAcceptsRealisticCall(t *testing.T) {
	h := &runtimeHandler{legacyToolSchemas: false}
	info := h.poseCharacterInfo()
	defs, err := llmgateway.EinoToolDefinitions([]*schema.ToolInfo{info})
	if err != nil {
		t.Fatalf("EinoToolDefinitions: %v", err)
	}
	var root map[string]any
	if err := json.Unmarshal(defs[0].InputSchema, &root); err != nil {
		t.Fatalf("unmarshal InputSchema: %v", err)
	}
	props := root["properties"].(map[string]any)

	// 1. Verify joints is closed and declares all 25 core bones with exact semantic axes.
	jointsSchema := props["joints"].(map[string]any)
	if ap, ok := jointsSchema["additionalProperties"].(bool); !ok || ap {
		t.Fatalf("expected joints.additionalProperties=false, got %#v", jointsSchema["additionalProperties"])
	}
	jointProps := jointsSchema["properties"].(map[string]any)
	if len(jointProps) != len(poseCoreBones) {
		t.Fatalf("joints has %d bones, want %d", len(jointProps), len(poseCoreBones))
	}
	for _, bone := range poseCoreBones {
		boneSchema, ok := jointProps[bone].(map[string]any)
		if !ok {
			t.Fatalf("joints missing core bone %q", bone)
		}
		if ap, ok := boneSchema["additionalProperties"].(bool); !ok || ap {
			t.Fatalf("joints.%s expected additionalProperties=false, got %#v", bone, boneSchema["additionalProperties"])
		}
		wantAxes, ok := creativescene.SemanticBoneAxes(bone)
		if !ok {
			t.Fatalf("creativescene.SemanticBoneAxes(%q) returned false", bone)
		}
		axisProps := boneSchema["properties"].(map[string]any)
		if len(axisProps) != len(wantAxes) {
			t.Fatalf("joints.%s axis count=%d, want %d", bone, len(axisProps), len(wantAxes))
		}
		for _, axis := range wantAxes {
			as, ok := axisProps[axis].(map[string]any)
			if !ok || as["type"] != "number" {
				t.Fatalf("joints.%s.%s schema=%#v, want type=number", bone, axis, axisProps[axis])
			}
		}
	}

	// 2. Verify left/right hand fingers schemas are closed and declare all 5 fingers with curl/spread.
	for _, field := range []string{"left_hand_pose", "right_hand_pose"} {
		handProps := props[field].(map[string]any)["properties"].(map[string]any)
		fingersSchema := handProps["fingers"].(map[string]any)
		if ap, ok := fingersSchema["additionalProperties"].(bool); !ok || ap {
			t.Fatalf("%s.fingers expected additionalProperties=false, got %#v", field, fingersSchema["additionalProperties"])
		}
		fingerProps := fingersSchema["properties"].(map[string]any)
		if len(fingerProps) != len(poseHandFingerNames) {
			t.Fatalf("%s.fingers count=%d, want %d", field, len(fingerProps), len(poseHandFingerNames))
		}
		for _, finger := range poseHandFingerNames {
			fs := fingerProps[finger].(map[string]any)
			if ap, ok := fs["additionalProperties"].(bool); !ok || ap {
				t.Fatalf("%s.fingers.%s expected additionalProperties=false", field, finger)
			}
			fp := fs["properties"].(map[string]any)
			if len(fp) != 2 || fp["curl"].(map[string]any)["type"] != "number" || fp["spread"].(map[string]any)["type"] != "number" {
				t.Fatalf("%s.fingers.%s unexpected properties: %#v", field, finger, fp)
			}
		}
	}

	// 3. Verify ik[].pole_hint has explicit enum and ik[].pole_vector is a number array.
	ikProps := props["ik"].(map[string]any)["items"].(map[string]any)["properties"].(map[string]any)
	poleHintSchema := ikProps["pole_hint"].(map[string]any)
	if poleHintSchema["type"] != "string" {
		t.Fatalf("ik[].pole_hint type=%#v, want string", poleHintSchema["type"])
	}
	wantPoleEnum := []string{"out", "in", "back", "forward", "up", "down"}
	rawEnum, _ := poleHintSchema["enum"].([]any)
	gotPoleEnum := make([]string, 0, len(rawEnum))
	for _, item := range rawEnum {
		gotPoleEnum = append(gotPoleEnum, item.(string))
	}
	if !slices.Equal(gotPoleEnum, wantPoleEnum) {
		t.Fatalf("ik[].pole_hint enum=%v, want %v", gotPoleEnum, wantPoleEnum)
	}
	poleVecSchema := ikProps["pole_vector"].(map[string]any)
	if poleVecSchema["type"] != "array" || poleVecSchema["items"].(map[string]any)["type"] != "number" {
		t.Fatalf("ik[].pole_vector schema=%#v, want array of number", poleVecSchema)
	}

	// 4. Realistic call must pass BOTH the closed projected JSON Schema AND parsePoseCharacterArgs.
	realisticCall := `{
		"document_id": "cwdoc_1",
		"object_id": "sobj_hero",
		"based_on_revision": 14,
		"frame": 24,
		"preserve_frames": [0],
		"base_pose": {"mode": "asset", "builtin_id": "look_back@1", "blend": 0.85, "reset_unlisted": true},
		"joint_mode": "set",
		"joints": {
			"hips": {"yaw": -10, "pitch": 4},
			"leftUpperArm": {"raise": 8, "abduct": 14, "twist": 5},
			"rightLowerArm": {"bend": 42, "twist": -20},
			"leftEye": {"yaw": 12, "pitch": -3},
			"jaw": {"open": 8},
			"leftFoot": {"pitch": -5, "roll": 4}
		},
		"hips_position": [0, -0.05, 0],
		"left_hand_pose": {"preset": "relax", "strength": 0.8},
		"right_hand_pose": {"preset": "grip", "strength": 0.9, "fingers": {"index": {"curl": 0.65, "spread": 0.1}, "thumb": {"curl": 0.7}}},
		"head_look_at": {"object_id": "sobj_cam", "offset_m": [0, 0.05, 0]},
		"ik": [
			{"end": "rightHand", "object_id": "sobj_sword", "anchor": "grip", "offset_m": [0, 0, -0.08], "pole_hint": "back"},
			{"end": "leftHand", "position": [0.25, 1.05, 0.2], "pole_vector": [0, 0, -1]}
		],
		"run_in_background": false
	}`
	var decoded any
	if err := json.Unmarshal([]byte(realisticCall), &decoded); err != nil {
		t.Fatal(err)
	}
	if err := validateJSONSchemaNode(root, decoded, "$"); err != nil {
		t.Fatalf("realistic call rejected by closed projected JSON Schema: %v", err)
	}
	stripped, bg, err := h.backgroundArgument(t.Context(), realisticCall)
	if err != nil || bg {
		t.Fatalf("backgroundArgument: bg=%v err=%v", bg, err)
	}
	parsed, err := parsePoseCharacterArgs(stripped)
	if err != nil {
		t.Fatalf("parsePoseCharacterArgs rejected realistic call: %v", err)
	}
	if len(parsed.IK) != 2 || parsed.IK[0].PoleHint == nil || parsed.IK[0].PoleHint.Direction != "back" ||
		parsed.IK[1].PoleHint == nil || !slices.Equal(parsed.IK[1].PoleHint.Vector, []float64{0, 0, -1}) {
		t.Fatalf("unexpected parsed IK pole hints: %+v", parsed.IK)
	}

	// 5. Closed projected schema must reject unknown bones, unknown axes, unknown fingers, and bad pole_hint values.
	schemaInvalid := map[string]string{
		"unknown bone":           `{"document_id":"d","object_id":"o","based_on_revision":1,"joints":{"leftArm":{"raise":10}}}`,
		"finger bone in joints":  `{"document_id":"d","object_id":"o","based_on_revision":1,"joints":{"rightIndexProximal":{"pitch":10}}}`,
		"unknown axis on bone":   `{"document_id":"d","object_id":"o","based_on_revision":1,"joints":{"leftLowerLeg":{"pitch":10}}}`,
		"unknown finger key":     `{"document_id":"d","object_id":"o","based_on_revision":1,"right_hand_pose":{"fingers":{"pinky":{"curl":0.5}}}}`,
		"unknown finger field":   `{"document_id":"d","object_id":"o","based_on_revision":1,"right_hand_pose":{"fingers":{"index":{"bend":0.5}}}}`,
		"bad pole_hint enum":     `{"document_id":"d","object_id":"o","based_on_revision":1,"ik":[{"end":"rightHand","position":[0,1,0],"pole_hint":"sideways"}]}`,
		"array in pole_hint":     `{"document_id":"d","object_id":"o","based_on_revision":1,"ik":[{"end":"rightHand","position":[0,1,0],"pole_hint":[0,0,-1]}]}`,
		"string in pole_vector":  `{"document_id":"d","object_id":"o","based_on_revision":1,"ik":[{"end":"rightHand","position":[0,1,0],"pole_vector":["x",0,0]}]}`,
		"unknown top-level prop": `{"document_id":"d","object_id":"o","based_on_revision":1,"extra":true}`,
	}
	for name, raw := range schemaInvalid {
		var val any
		if err := json.Unmarshal([]byte(raw), &val); err != nil {
			t.Fatal(err)
		}
		if err := validateJSONSchemaNode(root, val, "$"); err == nil {
			t.Errorf("closed schema unexpectedly accepted %q: %s", name, raw)
		}
	}
}

func TestParsePoseCharacterArgs(t *testing.T) {
	validA7 := `{
		"document_id": "cwdoc_1",
		"object_id": "sobj_hero",
		"based_on_revision": 14,
		"frame": 24,
		"preserve_frames": [0],
		"base_pose": {"mode": "asset", "builtin_id": "look_back@1", "blend": 0.85, "reset_unlisted": true},
		"joints": {"leftUpperArm": {"raise": 8, "abduct": 14, "twist": 5}, "leftLowerArm": {"bend": 18}},
		"right_hand_pose": {"preset": "grip", "strength": 0.9},
		"head_look_at": {"object_id": "sobj_cam"},
		"ik": [{"end": "rightHand", "object_id": "sobj_sword", "anchor": "grip", "offset_m": [0, 0, -0.08], "pole_hint": "back"}]
	}`
	parsed, err := parsePoseCharacterArgs(validA7)
	if err != nil {
		t.Fatalf("valid A7 rejected: %v", err)
	}
	if parsed.JointMode != "set" || parsed.Frame == nil || *parsed.Frame != 24 || len(parsed.PreserveFrames) != 1 || parsed.PreserveFrames[0] != 0 {
		t.Fatalf("unexpected parsed A7: %+v", parsed)
	}

	// Valid edge cases: decimal string revision, blend=0 asset, world vector pole_hint, partial fingers without preset, empty bone map.
	validCases := map[string]string{
		"string revision & reset":   `{"document_id":"d","object_id":"o","based_on_revision":"7","base_pose":{"mode":"reset"}}`,
		"blend 0 asset":             `{"document_id":"d","object_id":"o","based_on_revision":1,"base_pose":{"mode":"asset","builtin_id":"look_back@1","blend":0}}`,
		"pole_hint vector":          `{"document_id":"d","object_id":"o","based_on_revision":1,"ik":[{"end":"leftHand","position":[0.2,1.1,0.3],"pole_hint":[0,0,-1]}]}`,
		"pole_vector vec3":          `{"document_id":"d","object_id":"o","based_on_revision":1,"ik":[{"end":"leftHand","position":[0.2,1.1,0.3],"pole_vector":[0,0,-1]}]}`,
		"ik enum and pole_vector":   `{"document_id":"d","object_id":"o","based_on_revision":1,"ik":[{"end":"rightHand","position":[-0.2,1.1,0.3],"pole_hint":"back"},{"end":"leftHand","position":[0.2,1.1,0.3],"pole_vector":[0,-1,0]}]}`,
		"fingers without preset":    `{"document_id":"d","object_id":"o","based_on_revision":1,"left_hand_pose":{"fingers":{"index":{"curl":0.5}}}}`,
		"hips_position only":        `{"document_id":"d","object_id":"o","based_on_revision":1,"hips_position":[0,-0.2,0]}`,
		"arm down explicit zeros":   `{"document_id":"d","object_id":"o","based_on_revision":1,"joints":{"leftUpperArm":{"raise":0,"abduct":0,"twist":0}}}`,
		"out-of-ROM finite allowed": `{"document_id":"d","object_id":"o","based_on_revision":1,"joints":{"leftLowerArm":{"bend":-30},"leftHand":{"roll":120}}}`,
		"head_look_at position":     `{"document_id":"d","object_id":"o","based_on_revision":1,"head_look_at":{"position":[0,1.6,3]}}`,
		"parts subset with mirror":  `{"document_id":"d","object_id":"o","based_on_revision":1,"base_pose":{"mode":"asset","builtin_id":"fist_right@1","mirror":true,"parts":["left_hand"]}}`,
		"add mode jaw & eyes":       `{"document_id":"d","object_id":"o","based_on_revision":1,"joint_mode":"add","joints":{"jaw":{"open":15},"leftEye":{"yaw":10,"pitch":-5},"rightEye":{"yaw":10}}}`,
	}
	for name, raw := range validCases {
		if _, err := parsePoseCharacterArgs(raw); err != nil {
			t.Errorf("valid case %q rejected: %v", name, err)
		}
	}

	invalidCases := map[string]string{
		"not object":                     `[]`,
		"unknown top field":              `{"document_id":"d","object_id":"o","based_on_revision":1,"base_pose":{"mode":"reset"},"extra":1}`,
		"null frame":                     `{"document_id":"d","object_id":"o","based_on_revision":1,"frame":null,"base_pose":{"mode":"reset"}}`,
		"null preserve_frames":           `{"document_id":"d","object_id":"o","based_on_revision":1,"frame":10,"preserve_frames":null,"base_pose":{"mode":"reset"}}`,
		"null inside preserve_frames":    `{"document_id":"d","object_id":"o","based_on_revision":1,"frame":10,"preserve_frames":[0,null],"base_pose":{"mode":"reset"}}`,
		"null base_pose":                 `{"document_id":"d","object_id":"o","based_on_revision":1,"base_pose":null,"hips_position":[0,0,0]}`,
		"null ik item":                   `{"document_id":"d","object_id":"o","based_on_revision":1,"ik":[null]}`,
		"null joint axis":                `{"document_id":"d","object_id":"o","based_on_revision":1,"joints":{"hips":{"pitch":null}}}`,
		"missing revision":               `{"document_id":"d","object_id":"o","base_pose":{"mode":"reset"}}`,
		"zero revision":                  `{"document_id":"d","object_id":"o","based_on_revision":0,"base_pose":{"mode":"reset"}}`,
		"preserve_frames without frame":  `{"document_id":"d","object_id":"o","based_on_revision":1,"preserve_frames":[0],"base_pose":{"mode":"reset"}}`,
		"frame out of range":             `{"document_id":"d","object_id":"o","based_on_revision":1,"frame":100001,"base_pose":{"mode":"reset"}}`,
		"no-op default keep":             `{"document_id":"d","object_id":"o","based_on_revision":1}`,
		"no-op explicit keep":            `{"document_id":"d","object_id":"o","based_on_revision":1,"base_pose":{"mode":"keep"}}`,
		"no-op empty joints & ik":        `{"document_id":"d","object_id":"o","based_on_revision":1,"joints":{},"ik":[]}`,
		"base_pose missing mode":         `{"document_id":"d","object_id":"o","based_on_revision":1,"base_pose":{},"hips_position":[0,0,0]}`,
		"base_pose bad mode":             `{"document_id":"d","object_id":"o","based_on_revision":1,"base_pose":{"mode":"copy"}}`,
		"asset fields on keep":           `{"document_id":"d","object_id":"o","based_on_revision":1,"base_pose":{"mode":"keep","mirror":true},"hips_position":[0,0,0]}`,
		"asset fields on reset":          `{"document_id":"d","object_id":"o","based_on_revision":1,"base_pose":{"mode":"reset","blend":0.5}}`,
		"asset both builtin and rev":     `{"document_id":"d","object_id":"o","based_on_revision":1,"base_pose":{"mode":"asset","builtin_id":"look_back@1","content_revision_id":"ccrv_1"}}`,
		"asset neither builtin nor rev":  `{"document_id":"d","object_id":"o","based_on_revision":1,"base_pose":{"mode":"asset"}}`,
		"asset blend > 1":                `{"document_id":"d","object_id":"o","based_on_revision":1,"base_pose":{"mode":"asset","builtin_id":"look_back@1","blend":1.2}}`,
		"asset empty parts":              `{"document_id":"d","object_id":"o","based_on_revision":1,"base_pose":{"mode":"asset","builtin_id":"look_back@1","parts":[]}}`,
		"asset unknown part":             `{"document_id":"d","object_id":"o","based_on_revision":1,"base_pose":{"mode":"asset","builtin_id":"look_back@1","parts":["wings"]}}`,
		"bad joint_mode":                 `{"document_id":"d","object_id":"o","based_on_revision":1,"joint_mode":"replace","joints":{"hips":{"yaw":10}}}`,
		"empty bone axis object":         `{"document_id":"d","object_id":"o","based_on_revision":1,"joints":{"leftUpperArm":{}}}`,
		"finger bone in joints":          `{"document_id":"d","object_id":"o","based_on_revision":1,"joints":{"rightIndexProximal":{"pitch":10}}}`,
		"node key in joints":             `{"document_id":"d","object_id":"o","based_on_revision":1,"joints":{"node:0":{"pitch":10}}}`,
		"unknown bone in joints":         `{"document_id":"d","object_id":"o","based_on_revision":1,"joints":{"leftArm":{"raise":10}}}`,
		"unknown axis on valid bone":     `{"document_id":"d","object_id":"o","based_on_revision":1,"joints":{"leftLowerLeg":{"pitch":10}}}`,
		"jaw wrong axis":                 `{"document_id":"d","object_id":"o","based_on_revision":1,"joints":{"jaw":{"pitch":10}}}`,
		"hips_position wrong length":     `{"document_id":"d","object_id":"o","based_on_revision":1,"hips_position":[0,1]}`,
		"hips_position out of range":     `{"document_id":"d","object_id":"o","based_on_revision":1,"hips_position":[0,101,0]}`,
		"hand pose empty":                `{"document_id":"d","object_id":"o","based_on_revision":1,"left_hand_pose":{}}`,
		"hand pose bad preset":           `{"document_id":"d","object_id":"o","based_on_revision":1,"left_hand_pose":{"preset":"wave"}}`,
		"hand pose strength no preset":   `{"document_id":"d","object_id":"o","based_on_revision":1,"left_hand_pose":{"strength":0.5,"fingers":{"index":{"curl":0.4}}}}`,
		"hand pose unknown finger":       `{"document_id":"d","object_id":"o","based_on_revision":1,"left_hand_pose":{"fingers":{"pinky":{"curl":0.5}}}}`,
		"hand pose empty finger":         `{"document_id":"d","object_id":"o","based_on_revision":1,"left_hand_pose":{"fingers":{"index":{}}}}`,
		"hand pose curl out of range":    `{"document_id":"d","object_id":"o","based_on_revision":1,"left_hand_pose":{"fingers":{"index":{"curl":1.5}}}}`,
		"hand pose spread out of range":  `{"document_id":"d","object_id":"o","based_on_revision":1,"left_hand_pose":{"fingers":{"index":{"spread":-1.5}}}}`,
		"head_look_at self":              `{"document_id":"d","object_id":"o","based_on_revision":1,"head_look_at":{"object_id":"o"}}`,
		"head_look_at both":              `{"document_id":"d","object_id":"o","based_on_revision":1,"head_look_at":{"position":[0,1,2],"object_id":"cam"}}`,
		"head_look_at neither":           `{"document_id":"d","object_id":"o","based_on_revision":1,"head_look_at":{}}`,
		"head_look_at anchor with pos":   `{"document_id":"d","object_id":"o","based_on_revision":1,"head_look_at":{"position":[0,1,2],"anchor":"grip"}}`,
		"ik duplicate end":               `{"document_id":"d","object_id":"o","based_on_revision":1,"ik":[{"end":"rightHand","position":[0,1,0]},{"end":"rightHand","position":[0,1,1]}]}`,
		"ik bad end":                     `{"document_id":"d","object_id":"o","based_on_revision":1,"ik":[{"end":"head","position":[0,1,0]}]}`,
		"ik both pos and obj":            `{"document_id":"d","object_id":"o","based_on_revision":1,"ik":[{"end":"rightHand","position":[0,1,0],"object_id":"sword"}]}`,
		"ik bad pole_hint string":        `{"document_id":"d","object_id":"o","based_on_revision":1,"ik":[{"end":"rightHand","position":[0,1,0],"pole_hint":"sideways"}]}`,
		"ik zero pole_hint vec":          `{"document_id":"d","object_id":"o","based_on_revision":1,"ik":[{"end":"rightHand","position":[0,1,0],"pole_hint":[0,0,0]}]}`,
		"ik bad pole_hint number":        `{"document_id":"d","object_id":"o","based_on_revision":1,"ik":[{"end":"rightHand","position":[0,1,0],"pole_hint":42}]}`,
		"ik both pole_hint & vector":     `{"document_id":"d","object_id":"o","based_on_revision":1,"ik":[{"end":"rightHand","position":[0,1,0],"pole_hint":"back","pole_vector":[0,0,-1]}]}`,
		"ik both pole_hint vec & vector": `{"document_id":"d","object_id":"o","based_on_revision":1,"ik":[{"end":"rightHand","position":[0,1,0],"pole_hint":[0,0,-1],"pole_vector":[0,-1,0]}]}`,
		"ik zero pole_vector":            `{"document_id":"d","object_id":"o","based_on_revision":1,"ik":[{"end":"rightHand","position":[0,1,0],"pole_vector":[0,0,0]}]}`,
		"ik short pole_vector":           `{"document_id":"d","object_id":"o","based_on_revision":1,"ik":[{"end":"rightHand","position":[0,1,0],"pole_vector":[0,1]}]}`,
		"ik empty pole_vector":           `{"document_id":"d","object_id":"o","based_on_revision":1,"ik":[{"end":"rightHand","position":[0,1,0],"pole_vector":[]}]}`,
		"ik null pole_vector":            `{"document_id":"d","object_id":"o","based_on_revision":1,"ik":[{"end":"rightHand","position":[0,1,0],"pole_vector":null}]}`,
		"ik > 4 items":                   `{"document_id":"d","object_id":"o","based_on_revision":1,"ik":[{"end":"leftHand","position":[0,1,0]},{"end":"rightHand","position":[0,1,0]},{"end":"leftFoot","position":[0,0,0]},{"end":"rightFoot","position":[0,0,0]},{"end":"leftHand","position":[0,2,0]}]}`,
	}
	for name, raw := range invalidCases {
		if _, err := parsePoseCharacterArgs(raw); err == nil {
			t.Errorf("invalid case %q unexpectedly accepted: %s", name, raw)
		}
	}

	// Verify valid JSON output when marshaling parsed input back.
	if _, err := json.Marshal(parsed); err != nil {
		t.Fatal(err)
	}
}
