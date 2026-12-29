package creativescene

import (
	"context"
	"encoding/json"
	"fmt"
	"unicode/utf8"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// AssemblyRead is the trusted assembly revision payload and display title
// returned by EditInput.ReadableAssembly inside the write transaction.
type AssemblyRead struct {
	Payload json.RawMessage
	Title   string
}

var placeAssemblyKeys = map[string]bool{
	"op":                   true,
	"assembly_revision_id": true,
	"name":                 true,
	"parent_id":            true,
	"order":                true,
	"transform":            true,
	"yaw_deg":              true,
	"look_at":              true,
}

// expandPlaceAssembly turns a place_assembly operation into a standard
// add_objects operation (root group + remapped subtree). It runs strictly
// after fillBuiltinMaterials and resolveSlots (preserving saved builtin
// material slots) and before prepareAgentObjects / resolveLookAt.
func expandPlaceAssembly(ctx context.Context, tx store.TxAccountScope, in EditInput, scene Scene) ([]json.RawMessage, string, error) {
	out := make([]json.RawMessage, len(in.Operations))
	var placedRootID string
	for i, raw := range in.Operations {
		out[i] = raw
		var fields map[string]json.RawMessage
		if json.Unmarshal(raw, &fields) != nil {
			continue
		}
		var kind string
		if json.Unmarshal(fields["op"], &kind) != nil || kind != "place_assembly" {
			continue
		}
		expanded, rootID, err := expandOnePlaceAssembly(ctx, tx, in, scene, fields)
		if err != nil {
			return nil, "", err
		}
		out[i] = expanded
		placedRootID = rootID
	}
	return out, placedRootID, nil
}

func parsePlaceAssemblyArgs(fields map[string]json.RawMessage) (asmRevID, customName string, err error) {
	for k := range fields {
		if !placeAssemblyKeys[k] {
			return "", "", invalid("place_assembly 不支持字段 %s", k)
		}
	}
	if rawID, ok := fields["assembly_revision_id"]; !ok || json.Unmarshal(rawID, &asmRevID) != nil || !revisionIDPattern.MatchString(asmRevID) {
		return "", "", invalid("place_assembly 缺少合法的 assembly_revision_id")
	}
	if rawName, ok := fields["name"]; ok {
		if json.Unmarshal(rawName, &customName) != nil || utf8.RuneCountInString(customName) > maxNameRunes {
			return "", "", invalid("place_assembly.name 须为不超过 %d 字的字符串", maxNameRunes)
		}
	}
	return asmRevID, customName, nil
}

func expandOnePlaceAssembly(
	ctx context.Context,
	tx store.TxAccountScope,
	in EditInput,
	scene Scene,
	fields map[string]json.RawMessage,
) (json.RawMessage, string, error) {
	asmRevID, customName, err := parsePlaceAssemblyArgs(fields)
	if err != nil {
		return nil, "", err
	}
	if in.ReadableAssembly == nil {
		return nil, "", invalid("当前调用不支持 place_assembly")
	}
	read, err := in.ReadableAssembly(ctx, tx, asmRevID)
	if err != nil {
		return nil, "", err
	}
	var asm AssemblyPayload
	if err := json.Unmarshal(read.Payload, &asm); err != nil || len(asm.Objects) == 0 || len(asm.Objects) > maxAssemblyObjects {
		return nil, "", invalid("组合资产 %s 内容无效", asmRevID)
	}
	totalObjects := len(scene.Objects) + 1 + len(asm.Objects)
	if totalObjects > maxObjects {
		return nil, "", &creativedocument.LimitError{
			Limit:   maxObjects,
			Message: fmt.Sprintf("放入该组合后场景物件总数将达 %d 个，超过上限 %d 个", totalObjects, maxObjects),
		}
	}
	items, rootID, err := buildUnpackedAssemblyItems(scene, asm, asmRevID, customName, read.Title, fields)
	if err != nil {
		return nil, "", err
	}
	addOp, err := json.Marshal(map[string]any{"op": "add_objects", "objects": items})
	if err != nil {
		return nil, "", err
	}
	return addOp, rootID, nil
}

func buildUnpackedAssemblyItems(
	scene Scene,
	asm AssemblyPayload,
	asmRevID, customName, title string,
	fields map[string]json.RawMessage,
) ([]any, string, error) {
	used := make(map[string]bool, len(scene.Objects)+1+len(asm.Objects))
	for _, o := range scene.Objects {
		used[o.ID] = true
	}
	allocID := func() string {
		id := newObjectID()
		for used[id] {
			id = newObjectID()
		}
		used[id] = true
		return id
	}
	rootID := allocID()
	localToID := make(map[string]string, len(asm.Objects))
	for _, o := range asm.Objects {
		if o.LocalID == "" || localToID[o.LocalID] != "" {
			return nil, "", invalid("组合资产 %s 存在重复或空的 local_id", asmRevID)
		}
		localToID[o.LocalID] = allocID()
	}

	rootName := customName
	if rootName == "" {
		rootName = truncateRunes(title, maxNameRunes)
	}
	if rootName == "" {
		rootName = "组合"
	}
	rootItem := map[string]any{"id": rootID, "kind": KindGroup, "name": rootName, "visible": true, "locked": false, "parent_id": nil}
	if rawParent, ok := fields["parent_id"]; ok {
		rootItem["parent_id"] = rawParent
	}
	for _, passKey := range []string{"order", "transform", "yaw_deg", "look_at"} {
		if rawVal, ok := fields[passKey]; ok {
			rootItem[passKey] = rawVal
		}
	}

	items := make([]any, 0, 1+len(asm.Objects))
	items = append(items, rootItem)
	for _, o := range asm.Objects {
		parentID := rootID
		if o.ParentLocalID != nil {
			mapped, ok := localToID[*o.ParentLocalID]
			if !ok {
				return nil, "", invalid("组合资产 %s 内部父级引用 %q 无效", asmRevID, *o.ParentLocalID)
			}
			parentID = mapped
		}
		p := parentID
		items = append(items, Object{
			ID: localToID[o.LocalID], Kind: o.Kind, Name: o.Name, ParentID: &p, Order: o.Order,
			Transform: o.Transform, Visible: o.Visible, Locked: o.Locked,
			Primitive: o.Primitive, Model: o.Model, MaterialSlots: o.MaterialSlots,
			BoneLinks: unpackAssemblyBinding(o.Binding, localToID), Pose: o.Pose, Light: o.Light, Camera: fromAssemblyCamera(o.Camera, localToID), Volume: o.Volume,
		})
	}
	return items, rootID, nil
}

func truncateRunes(s string, maxRunes int) string {
	runes := []rune(s)
	if len(runes) <= maxRunes {
		return s
	}
	return string(runes[:maxRunes])
}
