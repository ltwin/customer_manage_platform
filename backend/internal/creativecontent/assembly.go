package creativecontent

import (
	"context"
	"encoding/json"
	"math"
	"slices"

	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const (
	AssemblyKind            = "assembly"
	MaxAssemblyPayloadBytes = maxScenePayload
)

type AssemblyBounds struct {
	Min [3]float64 `json:"min"`
	Max [3]float64 `json:"max"`
}

// AssemblySource is display metadata for the originating scene. It never
// becomes an owning reference and does not participate in content_hash.
type AssemblySource struct {
	ShotID     string               `json:"shot_id,omitempty"`
	DocumentID string               `json:"document_id"`
	Revision   creativeops.Revision `json:"revision"`
	RootCount  int                  `json:"root_count"`
}

type AssemblyBrief struct {
	Mount       string          `json:"mount"`
	Bounds      AssemblyBounds  `json:"bounds"`
	SizeM       [3]float64      `json:"size_m"`
	ObjectCount int             `json:"object_count"`
	KindCounts  map[string]int  `json:"kind_counts"`
	ModelCount  int             `json:"model_count"`
	HasLights   bool            `json:"has_lights"`
	HasCameras  bool            `json:"has_cameras"`
	HasVolumes  bool            `json:"has_volumes"`
	Source      *AssemblySource `json:"source,omitempty"`
}

type AssemblyObjectFact struct {
	LocalID         string     `json:"local_id"`
	ParentLocalID   *string    `json:"parent_local_id"`
	Kind            string     `json:"kind"`
	Name            string     `json:"name"`
	Position        [3]float64 `json:"position"`
	ModelName       string     `json:"model_name,omitempty"`
	Builtin         string     `json:"builtin,omitempty"`
	LightType       string     `json:"light_type,omitempty"`
	ModelRevisionID string     `json:"-"`
}

type AssemblyFacts struct {
	Mount       string               `json:"mount"`
	Bounds      AssemblyBounds       `json:"bounds"`
	SizeM       [3]float64           `json:"size_m"`
	ObjectCount int                  `json:"object_count"`
	KindCounts  map[string]int       `json:"kind_counts"`
	ModelCount  int                  `json:"model_count"`
	HasLights   bool                 `json:"has_lights"`
	HasCameras  bool                 `json:"has_cameras"`
	HasVolumes  bool                 `json:"has_volumes"`
	Objects     []AssemblyObjectFact `json:"objects"`
	Source      *AssemblySource      `json:"source,omitempty"`
	Omitted     int                  `json:"omitted,omitempty"`
}

type assemblyPreviewPayload struct {
	Mount       string          `json:"mount"`
	Bounds      AssemblyBounds  `json:"bounds"`
	ContentHash string          `json:"content_hash"`
	ObjectCount int             `json:"object_count"`
	KindCounts  map[string]int  `json:"kind_counts"`
	ModelCount  int             `json:"model_count"`
	HasLights   bool            `json:"has_lights"`
	HasCameras  bool            `json:"has_cameras"`
	HasVolumes  bool            `json:"has_volumes"`
	Source      *AssemblySource `json:"source,omitempty"`
}

type rawAssemblyDoc struct {
	Mount       string          `json:"mount"`
	Bounds      AssemblyBounds  `json:"bounds"`
	ContentHash string          `json:"content_hash"`
	Source      *AssemblySource `json:"source,omitempty"`
	// Full form fields:
	Objects []rawAssemblyObject `json:"objects"`
	// Preview form fields:
	ObjectCount int            `json:"object_count"`
	KindCounts  map[string]int `json:"kind_counts"`
	ModelCount  int            `json:"model_count"`
	HasLights   bool           `json:"has_lights"`
	HasCameras  bool           `json:"has_cameras"`
	HasVolumes  bool           `json:"has_volumes"`
}

type rawAssemblyObject struct {
	LocalID       string  `json:"local_id"`
	ParentLocalID *string `json:"parent_local_id"`
	Kind          string  `json:"kind"`
	Name          string  `json:"name"`
	Transform     struct {
		Position []float64 `json:"position"`
	} `json:"transform"`
	Primitive *struct {
		Builtin string `json:"builtin"`
	} `json:"primitive"`
	Model *struct {
		ContentRevisionID string `json:"content_revision_id"`
		Builtin           string `json:"builtin"`
	} `json:"model"`
	MaterialSlots map[string]json.RawMessage `json:"material_slots"`
	Light         *struct {
		Type string `json:"type"`
	} `json:"light"`
}

// WriteAssemblyAndRetain is the single library assembly writer. Its caller
// (creativescene) has normalized and validated the assembly payload and locked
// the referenced models, textures and 256×256 PNG thumbnail.
func WriteAssemblyAndRetain(ctx context.Context, tx store.TxAccountScope, draft Draft, objects []ObjectBinding, retain func(Revision) error) (Revision, error) {
	if draft.Kind != AssemblyKind || len(objects) != 1 || objects[0].Role != "thumbnail" || objects[0].Position != 0 || objects[0].BlobID == "" {
		return Revision{}, creativeops.ErrValidation
	}
	if retain == nil {
		return Revision{}, ErrMissingRoot
	}
	return write(ctx, tx, draft, writeOptions{objects: objects}, func(r Revision) error {
		if len(r.Media) != 1 || !IsPoseThumbnail(r.Media[0]) {
			return creativeops.ErrValidation
		}
		return retain(r)
	}, validate)
}

// HoldAssemblyRefs records that holder (an assembly revision written in this
// transaction) holds its referenced model revisions (role='assembly_model')
// and texture image revisions (role='texture').
func HoldAssemblyRefs(ctx context.Context, tx store.TxAccountScope, holder string, modelRevIDs, textureRevIDs []string) error {
	models := slices.Compact(slices.Sorted(slices.Values(modelRevIDs)))
	if err := holdRevisionImages(ctx, tx, holder, "assembly_model", models); err != nil {
		return err
	}
	textures := slices.Compact(slices.Sorted(slices.Values(textureRevIDs)))
	return holdRevisionImages(ctx, tx, holder, "texture", textures)
}

func assemblySizeM(b AssemblyBounds) [3]float64 {
	var out [3]float64
	for i := range out {
		v := math.Round((b.Max[i]-b.Min[i])*1000) / 1000
		if v <= 0 {
			v = 0
		}
		out[i] = v
	}
	return out
}

func summarizeAssemblyObjects(objs []rawAssemblyObject) (kindCounts map[string]int, modelCount int, hasLights, hasCameras, hasVolumes bool) {
	kindCounts = map[string]int{}
	models := map[string]struct{}{}
	for _, o := range objs {
		kindCounts[o.Kind]++
		switch o.Kind {
		case "model_instance":
			if o.Model != nil && o.Model.ContentRevisionID != "" {
				models[o.Model.ContentRevisionID] = struct{}{}
			}
		case "light":
			hasLights = true
		case "camera":
			hasCameras = true
		case "volume":
			hasVolumes = true
		}
	}
	return kindCounts, len(models), hasLights, hasCameras, hasVolumes
}

func previewAssemblyPayload(raw json.RawMessage) (json.RawMessage, bool) {
	var doc rawAssemblyDoc
	if json.Unmarshal(raw, &doc) != nil || len(doc.Objects) == 0 {
		return raw, false
	}
	kindCounts, modelCount, hasLights, hasCameras, hasVolumes := summarizeAssemblyObjects(doc.Objects)
	preview := assemblyPreviewPayload{
		Mount:       doc.Mount,
		Bounds:      doc.Bounds,
		ContentHash: doc.ContentHash,
		ObjectCount: len(doc.Objects),
		KindCounts:  kindCounts,
		ModelCount:  modelCount,
		HasLights:   hasLights,
		HasCameras:  hasCameras,
		HasVolumes:  hasVolumes,
		Source:      doc.Source,
	}
	out, err := json.Marshal(preview)
	if err != nil {
		return raw, false
	}
	return out, true
}

// AssemblyBriefOf extracts summary metadata from either the full assembly
// payload or its list-cropped preview form.
func AssemblyBriefOf(p Payload) (AssemblyBrief, bool) {
	if len(p.Assembly) == 0 {
		return AssemblyBrief{}, false
	}
	var doc rawAssemblyDoc
	if json.Unmarshal(p.Assembly, &doc) != nil {
		return AssemblyBrief{}, false
	}
	if len(doc.Objects) > 0 {
		kindCounts, modelCount, hasLights, hasCameras, hasVolumes := summarizeAssemblyObjects(doc.Objects)
		return AssemblyBrief{
			Mount:       doc.Mount,
			Bounds:      doc.Bounds,
			SizeM:       assemblySizeM(doc.Bounds),
			ObjectCount: len(doc.Objects),
			KindCounts:  kindCounts,
			ModelCount:  modelCount,
			HasLights:   hasLights,
			HasCameras:  hasCameras,
			HasVolumes:  hasVolumes,
			Source:      doc.Source,
		}, true
	}
	if doc.ObjectCount <= 0 {
		return AssemblyBrief{}, false
	}
	kc := doc.KindCounts
	if kc == nil {
		kc = map[string]int{}
	}
	return AssemblyBrief{
		Mount:       doc.Mount,
		Bounds:      doc.Bounds,
		SizeM:       assemblySizeM(doc.Bounds),
		ObjectCount: doc.ObjectCount,
		KindCounts:  kc,
		ModelCount:  doc.ModelCount,
		HasLights:   doc.HasLights,
		HasCameras:  doc.HasCameras,
		HasVolumes:  doc.HasVolumes,
		Source:      doc.Source,
	}, true
}

// AssemblyFactsOf decodes the full assembly payload into the assistant-facing
// summary with per-object overview entries (never model code).
func AssemblyFactsOf(p Payload) (AssemblyFacts, bool) {
	if len(p.Assembly) == 0 {
		return AssemblyFacts{}, false
	}
	var doc rawAssemblyDoc
	if json.Unmarshal(p.Assembly, &doc) != nil || len(doc.Objects) == 0 {
		return AssemblyFacts{}, false
	}
	kindCounts, modelCount, hasLights, hasCameras, hasVolumes := summarizeAssemblyObjects(doc.Objects)
	objs := make([]AssemblyObjectFact, 0, len(doc.Objects))
	for _, o := range doc.Objects {
		var pos [3]float64
		if len(o.Transform.Position) == 3 {
			copy(pos[:], o.Transform.Position)
		}
		fact := AssemblyObjectFact{
			LocalID:       o.LocalID,
			ParentLocalID: o.ParentLocalID,
			Kind:          o.Kind,
			Name:          o.Name,
			Position:      pos,
		}
		if o.Primitive != nil && o.Primitive.Builtin != "" {
			fact.Builtin = o.Primitive.Builtin
		}
		if o.Model != nil {
			if o.Model.Builtin != "" {
				fact.Builtin = o.Model.Builtin
			}
			fact.ModelRevisionID = o.Model.ContentRevisionID
		}
		if o.Light != nil && o.Light.Type != "" {
			fact.LightType = o.Light.Type
		}
		objs = append(objs, fact)
	}
	return AssemblyFacts{
		Mount:       doc.Mount,
		Bounds:      doc.Bounds,
		SizeM:       assemblySizeM(doc.Bounds),
		ObjectCount: len(doc.Objects),
		KindCounts:  kindCounts,
		ModelCount:  modelCount,
		HasLights:   hasLights,
		HasCameras:  hasCameras,
		HasVolumes:  hasVolumes,
		Objects:     objs,
		Source:      doc.Source,
	}, true
}

// AssemblyModelRevisionIDs returns the distinct sorted model revision IDs
// referenced by a full assembly payload.
func AssemblyModelRevisionIDs(p Payload) []string {
	if len(p.Assembly) == 0 {
		return nil
	}
	var doc rawAssemblyDoc
	if json.Unmarshal(p.Assembly, &doc) != nil || len(doc.Objects) == 0 {
		return nil
	}
	var out []string
	for _, o := range doc.Objects {
		if o.Model != nil && o.Model.ContentRevisionID != "" {
			out = append(out, o.Model.ContentRevisionID)
		}
	}
	slices.Sort(out)
	return slices.Compact(out)
}

// AssemblyTextureRevisionIDs returns the distinct sorted texture image
// revision IDs referenced by material_slots in a full assembly payload.
func AssemblyTextureRevisionIDs(p Payload) []string {
	if len(p.Assembly) == 0 {
		return nil
	}
	var doc rawAssemblyDoc
	if json.Unmarshal(p.Assembly, &doc) != nil || len(doc.Objects) == 0 {
		return nil
	}
	var slots []json.RawMessage
	for _, o := range doc.Objects {
		for _, raw := range o.MaterialSlots {
			slots = append(slots, raw)
		}
	}
	return TextureImageIDs(slots...)
}
