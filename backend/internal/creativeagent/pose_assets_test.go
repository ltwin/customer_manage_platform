package creativeagent

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/png"
	"reflect"
	"strings"
	"testing"

	"github.com/cloudwego/eino/schema"
	"github.com/google/uuid"
	"golang.org/x/image/webp"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativelibrary"
	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func TestBuiltinPoseSearchOrderAndImage(t *testing.T) {
	for _, kind := range []string{"", "pose"} {
		out, err := builtinSearch(assetSearchArgs{Kind: kind, Limit: 1})
		var page struct {
			Items []struct {
				ID    string `json:"builtin_id"`
				Kind  string `json:"kind"`
				Label string `json:"label"`
			} `json:"items"`
			HasMore bool `json:"has_more"`
			Total   int  `json:"total_count"`
		}
		if err != nil || json.Unmarshal([]byte(out), &page) != nil || page.HasMore {
			t.Fatalf("builtin %s: %v %s", kind, err, out)
		}
		var want []string
		if kind == "" {
			for _, m := range creativescene.BuiltinMaterials("") {
				want = append(want, m.ID)
			}
			want = append(want, creativescene.BuiltinModelIDs()...)
		}
		firstPose := len(want)
		want = append(want, creativescene.BuiltinPoseIDs()...)
		lastPose := len(want)
		if kind == "" {
			for _, e := range creativescene.BuiltinHDRIs("") {
				want = append(want, e.ID)
			}
		}
		if page.Total != len(want) || len(page.Items) != len(want) {
			t.Fatalf("builtin %s: %v", kind, page)
		}
		for i, item := range page.Items {
			if item.ID != want[i] || i >= firstPose && i < lastPose && (item.Kind != "pose" || item.Label == "") {
				t.Fatalf("item %d = %+v, want %s", i, item, want[i])
			}
		}
	}
	const imageID = "builtin-pose:fist_right@1"
	service := new(Service)
	img, err := service.agentImage(t.Context(), store.AccountScope{}, imageID, 1<<20)
	if err != nil || img.MIME != "image/webp" || img.RevisionID != imageID || !builtinImage(imageID) {
		t.Fatalf("pose image: %+v %v", img, err)
	}
	r, err := img.Open(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = r.Close() }()
	cfg, err := webp.DecodeConfig(r)
	if err != nil || cfg.Width != 256 || cfg.Height != 256 {
		t.Fatalf("pose image: %+v %v", cfg, err)
	}
	if _, err := service.agentImage(t.Context(), store.AccountScope{}, "builtin-pose:missing@1", 1<<20); !errors.Is(err, creativecontent.ErrNotFound) {
		t.Fatalf("missing pose image: %v", err)
	}
}

func TestPoseToolsAndThumbnaillessReference(t *testing.T) {
	search := assetToolInfo(searchAssetsTool)
	js, err := search.ToJSONSchema()
	if err != nil {
		t.Fatal(err)
	}
	kind, err := json.Marshal(js.Properties.Value("kind"))
	if err != nil || !strings.Contains(string(kind), `"pose"`) || !strings.Contains(search.Desc, "kind:pose") ||
		!strings.Contains(contextToolInfo(readAssetTool).Desc, "完整 pose 载荷") {
		t.Fatalf("pose tool descriptions: %s, %v", kind, err)
	}

	payload := creativecontent.PosePayload{RigKind: "humanoid", Bones: map[string]creativecontent.PoseBone{
		"hips": {Position: []float64{0, 0, 0}},
	}}
	facts, _ := creativecontent.PoseFactsOf(creativecontent.Payload{Pose: &payload})
	ref := reference{pose: &poseReferenceFacts{PoseFacts: facts, Bones: payload.Bones}, image: "ccrv_pose"}
	msg, err := referenceMessage("ccrv_pose", ref)
	if err != nil {
		t.Fatal(err)
	}
	omitImage(msg)
	if messageImageID(msg) != "" || !strings.HasPrefix(msg.Content, referenceLabel("ccrv_pose")+"\n") ||
		!strings.Contains(msg.Content, `"bones":{"hips":{"position":[0,0,0]}}`) || !strings.Contains(msg.Content, `"thumbnail_omitted":"context_limit"`) {
		t.Fatalf("pose reference after thumbnail omission: %s", msg.Content)
	}
}

func (f *fixture) poseAsset(scope store.AccountScope, pose creativecontent.PosePayload) string {
	f.t.Helper()
	ctx := f.t.Context()
	normalized, err := creativescene.ValidateNormalizePoseAsset(pose)
	if err != nil {
		f.t.Fatal(err)
	}
	blob := "ccbl_" + uuid.NewString()
	if _, err := f.db.Exec(`INSERT INTO creative_blobs(id,account_id,storage_driver,object_key,object_version,sha256,byte_size,mime,width,height,state,verified_at)
VALUES ($1,$2,'local','blobs/'||$1,'v1','sha256-'||repeat('f',64),100,'image/png',256,256,'ready',clock_timestamp())`, blob, scope.AccountID()); err != nil {
		f.t.Fatal(err)
	}
	var revisionID string
	err = scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		libraryRev, err := creativelibrary.LockLibraryInTx(ctx, tx)
		if err != nil {
			return err
		}
		_, err = creativecontent.WritePoseAndRetain(ctx, tx,
			creativecontent.Draft{Kind: creativecontent.PoseKind, Payload: creativecontent.Payload{Pose: &normalized}}, "",
			[]creativecontent.ObjectBinding{{Role: "thumbnail", BlobID: blob}},
			func(r creativecontent.Revision) error {
				revisionID = r.ID
				_, err := creativelibrary.CreateFromPoseRevisionInTx(ctx, tx, r, creativelibrary.ImportTarget{Title: "放松试姿", Description: "骨盆和手指"}, libraryRev)
				return err
			})
		return err
	})
	if err != nil {
		f.t.Fatal(err)
	}
	return revisionID
}

func (f *fixture) poseConsentClasses(consent Consent, classes ...string) {
	f.t.Helper()
	fields, err := json.Marshal(classes)
	if err != nil {
		f.t.Fatal(err)
	}
	if _, err := f.db.Exec("UPDATE creative_egress_consents SET scope=jsonb_set(scope,'{data_classes}',$2::jsonb) WHERE account_id=$1 AND id=$3",
		f.alice.AccountID(), string(fields), consent.ID); err != nil {
		f.t.Fatal(err)
	}
}

func TestAssistantReadsAccountPose(t *testing.T) {
	f := setup(t)
	useModel(t, f, func(m *llmgateway.ModelConfig) { m.Capability.ImageInput = true })
	f.service.SetImageReader(testImageReader{})
	f.queue()
	leg := 0.88
	pose := creativecontent.PosePayload{RigKind: "humanoid", LegLengthM: &leg, Bones: map[string]creativecontent.PoseBone{
		"hips": {Position: []float64{0, -0.04, 0}}, "rightIndexDistal": {Rotation: []float64{0, 0, 0, 1}},
	}, Source: &creativecontent.PoseSource{ModelName: "素体"}}
	rev := f.poseAsset(f.alice, pose)
	c := f.conversation(f.alice, f.canvasID)
	consent := libraryConsent(t, f, c.ID)
	h := lookupHandler(t, f, c.ID, consent)
	const search = `{"source":"account","kind":"pose","query":"放松","limit":20}`
	found, err := h.searchAssets(t.Context(), search)
	var page struct {
		Items []struct {
			Kind     string                    `json:"kind"`
			Revision string                    `json:"content_revision_id"`
			Pose     creativecontent.PoseFacts `json:"pose"`
		} `json:"items"`
	}
	if err != nil || json.Unmarshal([]byte(found), &page) != nil || len(page.Items) != 1 {
		t.Fatalf("search: %s %v", found, err)
	}
	item := page.Items[0]
	if item.Kind != "pose" || item.Revision != rev || item.Pose.RigKind != "humanoid" || item.Pose.BoneCount != 2 || !item.Pose.HasHipsPosition || !item.Pose.HasFingers ||
		!reflect.DeepEqual(item.Pose.Regions, []string{"torso", "fingers"}) || !reflect.DeepEqual(item.Pose.BonesPreview, []string{"hips", "rightIndexDistal"}) || strings.Contains(found, `"bones":`) {
		t.Fatalf("bad pose summary: %s", found)
	}
	args := fmt.Sprintf(`{"content_revision_id":%q,"offset":0,"limit":1}`, rev)
	checkRead := func(out, omission, image string) {
		t.Helper()
		var got struct {
			Pose     creativecontent.PosePayload `json:"pose"`
			Image    string                      `json:"image_revision_id"`
			Omission string                      `json:"thumbnail_omitted"`
		}
		if err := json.Unmarshal([]byte(out), &got); err != nil || !reflect.DeepEqual(got.Pose, pose) ||
			got.Image != image || got.Omission != omission || !strings.Contains(out, `"bone_count":2`) {
			t.Fatalf("read: %s (%v)", out, err)
		}
	}
	out, err := h.readAsset(t.Context(), args)
	if err != nil {
		t.Fatal(err)
	}
	checkRead(out, "", rev)
	source := []*schema.Message{
		{Role: schema.Assistant, ToolCalls: []schema.ToolCall{{ID: "pose", Function: schema.FunctionCall{Name: readAssetTool, Arguments: args}}}},
		schema.ToolMessage(out, "pose"),
	}
	bind := func() []llmgateway.Message {
		t.Helper()
		messages := []llmgateway.Message{{Role: llmgateway.RoleAssistant}, {Role: llmgateway.RoleTool, Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: out}}, ToolCallID: "pose"}}
		bound, err := h.bindMessages(t.Context(), source, messages)
		if err != nil {
			t.Fatal(err)
		}
		return bound
	}
	if got := bind(); len(got) != 3 || len(got[2].Blocks) != 2 || got[2].Blocks[1].Image == nil || got[2].Blocks[1].Image.MIME != "image/png" {
		t.Fatalf("authorized pose attachment: %+v", got)
	}
	f.poseConsentClasses(consent, "text", "media_metadata")
	if got := bind(); len(got) != 2 {
		t.Fatalf("image still attached after image consent changed: %+v", got)
	} else {
		checkRead(got[1].Blocks[0].Text, "image_preview_not_allowed", "")
	}
	out, err = h.readAsset(t.Context(), args)
	if err != nil {
		t.Fatal(err)
	}
	checkRead(out, "image_preview_not_allowed", "")

	f.poseConsentClasses(consent, "text", "image_preview")
	if _, err := h.readAsset(t.Context(), args); !errors.Is(err, ErrEgressRequired) {
		t.Fatalf("read without media_metadata: %v", err)
	}
	var refusal *toolRefusal
	if _, err := h.searchAssets(t.Context(), search); !errors.As(err, &refusal) {
		t.Fatalf("search without media_metadata: %v", err)
	}
}

func TestAssistantReadsBuiltinPoseWithoutLibraryGrant(t *testing.T) {
	f := setup(t)
	useModel(t, f, func(m *llmgateway.ModelConfig) { m.Capability.ImageInput = true })
	f.queue()
	c := f.conversation(f.alice, f.canvasID)
	consent := contextConsent(t, f, c.ID)
	h := lookupHandler(t, f, c.ID, consent)
	f.poseConsentClasses(consent, "text", "image_preview")
	found, err := h.searchAssets(t.Context(), `{"source":"builtin","kind":"pose","query":"右手握拳","limit":1}`)
	if err != nil || !strings.Contains(found, `"builtin_id":"fist_right@1"`) || !strings.Contains(found, `"has_fingers":true`) || !strings.Contains(found, `"total_count":1`) {
		t.Fatalf("search without media_metadata: %s %v", found, err)
	}
	props, err := h.searchAssets(t.Context(), `{"source":"builtin","kind":"model","query":"武器 大剑","limit":5}`)
	if err != nil || !strings.Contains(props, `"builtin_id":"cosplay_greatsword@1"`) {
		t.Fatalf("builtin prop search: %s %v", props, err)
	}
	for id, field := range map[string]string{
		"cosplay_greatsword@1":        `"id":"grip"`,
		"pose_cosplay_breakthrough@1": `"label":"破阵前一刻"`,
	} {
		out, err := h.readAsset(t.Context(), `{"builtin_id":"`+id+`"}`)
		if err != nil || !strings.Contains(out, field) || !strings.Contains(out, "image_revision_id") {
			t.Fatalf("builtin %s: %v %.300s", id, err, out)
		}
	}
	for _, tc := range []struct {
		vision  bool
		preview bool
		want    string
	}{
		{true, true, `"image_revision_id":"builtin-pose:fist_right@1"`},
		{false, true, `"thumbnail_omitted":"model_cannot_see_images"`},
		{true, false, `"thumbnail_omitted":"image_preview_not_allowed"`},
	} {
		h.held.Model.Capability.ImageInput = tc.vision
		if !tc.preview {
			f.poseConsentClasses(consent, "text")
		}
		out, err := h.readAsset(t.Context(), `{"builtin_id":"fist_right@1"}`)
		if err != nil || !strings.Contains(out, tc.want) || !strings.Contains(out, `"rightThumbMetacarpal":`) ||
			!strings.Contains(out, `"label":"右手握拳"`) || !strings.Contains(out, `"description":`) ||
			(tc.preview && tc.vision) != strings.Contains(out, `"image_revision_id":`) {
			t.Fatalf("read vision=%v preview=%v: %s %v", tc.vision, tc.preview, out, err)
		}
	}
}

func TestExternalPoseResultBudget(t *testing.T) {
	f := setup(t)
	var thumb bytes.Buffer
	if err := png.Encode(&thumb, image.NewGray(image.Rect(0, 0, 256, 256))); err != nil {
		t.Fatal(err)
	}
	f.service.SetImageReader(lookupLiveImage{data: thumb.Bytes()})
	fingerprint := "s1-4f3c2b1a09876543"
	pose := creativecontent.PosePayload{RigKind: "skeleton", SkeletonFingerprint: &fingerprint, Bones: map[string]creativecontent.PoseBone{}}
	for i := range 512 {
		pose.Bones[fmt.Sprintf("node:%d", 999000+i)] = creativecontent.PoseBone{Rotation: []float64{0.5, 0.5, 0.5, 0.5}}
	}
	id := f.poseAsset(f.alice, pose)
	args := json.RawMessage(fmt.Sprintf(`{"content_revision_id":%q,"offset":0,"limit":1}`, id))
	external, principal := f.external(false), f.principal("alice")
	full, err := external.Call(t.Context(), principal, readAssetTool, args)
	var result struct {
		Pose creativecontent.PosePayload `json:"pose"`
	}
	if err != nil || json.Unmarshal(full.Structured, &result) != nil || !reflect.DeepEqual(result.Pose, pose) || len(full.Images) != 1 {
		t.Fatalf("full external pose: result len=%d images=%d error=%v", len(full.Structured), len(full.Images), err)
	}
	f.service.limits.ToolResultBytes = len(full.Structured)
	atLimit, err := external.Call(t.Context(), principal, readAssetTool, args)
	if err != nil || string(atLimit.Structured) != string(full.Structured) {
		t.Fatalf("pose at byte limit: len=%d error=%v", len(atLimit.Structured), err)
	}
	f.service.limits.ToolResultBytes--
	over, err := external.Call(t.Context(), principal, readAssetTool, args)
	if externalCode(err) != "refused" || !strings.Contains(err.Error(), "上限") || len(over.Structured) != 0 || len(over.Images) != 0 {
		t.Fatalf("over budget: len=%d images=%d err=%v", len(over.Structured), len(over.Images), err)
	}
}
