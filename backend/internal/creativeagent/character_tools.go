package creativeagent

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativelibrary"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const (
	createCharacterTool = "create_character"
	reviseCharacterTool = "revise_character"
)

func isCharacterWriteTool(name string) bool {
	return name == createCharacterTool || name == reviseCharacterTool
}

// libraryClosedGuardError is returned by libraryGuard when library search is
// turned off after the initial requireLibrary check and before the write
// transaction commits. It wraps ErrLibraryClosed while exposing a tool-level
// refusal message so the run can continue without committing any library write.
type libraryClosedGuardError struct{}

func (libraryClosedGuardError) Error() string { return ErrLibraryClosed.Error() }
func (libraryClosedGuardError) Unwrap() error { return ErrLibraryClosed }
func (libraryClosedGuardError) PublicMessage() string {
	return "素材库检索已关闭，查不了账号里的素材；内置材质和内置模型（素体）用 source: \"builtin\" 查"
}

type libraryPhaseOutcome struct {
	Status          string
	Response        json.RawMessage
	Message         string
	FailureCode     string
	Fields          []string
	RevisionIDs     []string
	CurrentRevision creativeops.Revision
}

func classifyLibraryFailure(err error) libraryPhaseOutcome {
	var fieldErr *creativecontent.CharacterFieldError
	if errors.As(err, &fieldErr) {
		return libraryPhaseOutcome{
			Status:      "refused",
			FailureCode: "invalid_fields",
			Message:     "角色卡参数不合法，请修正出错字段后重试",
			Fields:      slices.Clone(fieldErr.Fields),
		}
	}
	var imageErr *creativecontent.CharacterImageError
	if errors.As(err, &imageErr) {
		return libraryPhaseOutcome{
			Status:      "refused",
			FailureCode: "image_unavailable",
			Message:     "角色卡中有图片不可用，请更换后重试",
			RevisionIDs: slices.Clone(imageErr.RevisionIDs),
		}
	}
	switch {
	case errors.Is(err, creativelibrary.ErrNotCharacter):
		return libraryPhaseOutcome{
			Status:      "not_found",
			FailureCode: "not_character",
			Message:     "目标资产不存在或不是角色卡，请重新查找",
		}
	case errors.Is(err, ErrLibraryClosed):
		return libraryPhaseOutcome{
			Status:      "refused",
			FailureCode: "library_closed",
			Message:     libraryClosedGuardError{}.PublicMessage(),
		}
	case errors.Is(err, creativelibrary.ErrVersionConflict), errors.Is(err, creativecanvas.ErrVersionConflict):
		return libraryPhaseOutcome{Status: "conflict", FailureCode: "conflict", Message: err.Error()}
	case errors.Is(err, creativelibrary.ErrNotFound), errors.Is(err, creativecanvas.ErrNotFound), errors.Is(err, store.ErrNoRows):
		return libraryPhaseOutcome{Status: "not_found", FailureCode: "not_found", Message: err.Error()}
	case errors.Is(err, creativelibrary.ErrTrashed):
		return libraryPhaseOutcome{Status: "trashed", FailureCode: "trashed", Message: err.Error()}
	case errors.Is(err, creativeops.ErrValidation), errors.Is(err, creativelibrary.ErrGroupDepth), errors.Is(err, creativelibrary.ErrGroupNameTaken):
		return libraryPhaseOutcome{Status: "refused", FailureCode: "validation_failed", Message: err.Error()}
	}
	var public creativeops.Public
	if errors.As(err, &public) {
		return libraryPhaseOutcome{Status: "refused", FailureCode: "refused", Message: public.PublicMessage()}
	}
	return libraryPhaseOutcome{}
}

func newStructuredRefusal(message string, fields, revisionIDs []string) error {
	payload := map[string]any{
		"success": false,
		"code":    "creative_tool_refused",
		"message": message,
	}
	if len(fields) > 0 {
		payload["fields"] = fields
	}
	if len(revisionIDs) > 0 {
		payload["content_revision_ids"] = revisionIDs
	}
	raw, err := marshalToolResult(payload)
	if err != nil {
		return err
	}
	return &structuredRefusal{result: raw}
}

func decodeObjectMap(raw string) (map[string]json.RawMessage, error) {
	d := json.NewDecoder(strings.NewReader(raw))
	var root map[string]json.RawMessage
	if err := d.Decode(&root); err != nil || root == nil {
		return nil, errToolArguments
	}
	if err := d.Decode(new(any)); err != io.EOF {
		return nil, errToolArguments
	}
	return root, nil
}

func isJSONNull(raw json.RawMessage) bool {
	return bytes.Equal(bytes.TrimSpace(raw), []byte("null"))
}

var createCharacterAllowedFields = map[string]bool{
	"name":        true,
	"appearance":  true,
	"views":       true,
	"sources":     true,
	"aliases":     true,
	"variant":     true,
	"origin":      true,
	"ip":          true,
	"work":        true,
	"attribution": true,
	"source_urls": true,
	"description": true,
}

var reviseCharacterAllowedFields = map[string]bool{
	"asset_id":          true,
	"expected_revision": true,
	"name":              true,
	"appearance":        true,
	"views":             true,
	"sources":           true,
	"aliases":           true,
	"variant":           true,
	"origin":            true,
	"ip":                true,
	"clear_ip":          true,
	"work":              true,
	"attribution":       true,
	"source_urls":       true,
}

func prepareCharacterCreate(raw string) (libraryPlan, error) {
	root, err := decodeObjectMap(raw)
	if err != nil {
		return libraryPlan{}, newStructuredRefusal("参数不符合工具说明：须是一个 JSON 对象，且只能使用说明里列出的字段", nil, nil)
	}
	var unknown, nullFields []string
	for key, val := range root {
		if !createCharacterAllowedFields[key] {
			unknown = append(unknown, key)
			continue
		}
		if isJSONNull(val) {
			nullFields = append(nullFields, key)
		}
	}
	if len(unknown) > 0 {
		slices.Sort(unknown)
		return libraryPlan{}, newStructuredRefusal("角色卡参数包含未列出的字段，请对照工具说明修正后重试", unknown, nil)
	}
	if len(nullFields) > 0 {
		slices.Sort(nullFields)
		return libraryPlan{}, newStructuredRefusal("角色卡参数不合法，请修正出错字段后重试", nullFields, nil)
	}
	if badFields := validateCharacterJSONFieldTypes(root, false); len(badFields) > 0 {
		return libraryPlan{}, newStructuredRefusal("角色卡参数格式不合法，请修正出错字段后重试", badFields, nil)
	}
	var args struct {
		Name        string                            `json:"name"`
		Appearance  string                            `json:"appearance"`
		Views       []creativecontent.CharacterView   `json:"views"`
		Sources     []creativecontent.CharacterSource `json:"sources"`
		Aliases     []string                          `json:"aliases"`
		Variant     string                            `json:"variant"`
		Origin      string                            `json:"origin"`
		IP          *creativecontent.CharacterIP      `json:"ip"`
		Work        string                            `json:"work"`
		Attribution string                            `json:"attribution"`
		SourceURLs  []string                          `json:"source_urls"`
		Description string                            `json:"description"`
	}
	if err := strictArgumentsDetailed(raw, &args); err != nil {
		return libraryPlan{}, newStructuredRefusal("角色卡参数格式不合法，请对照工具说明修正后重试", extractDecodeErrorFields(err), nil)
	}
	if utf8.RuneCountInString(args.Description) > creativelibrary.DescriptionLimit {
		return libraryPlan{}, newStructuredRefusal("角色卡参数不合法，请修正出错字段后重试", []string{"description"}, nil)
	}
	sources := args.Sources
	if sources == nil {
		sources = []creativecontent.CharacterSource{}
	}
	input := creativelibrary.CreateCharacterInput{
		Character: creativecontent.CharacterPayload{
			Name:        args.Name,
			Appearance:  args.Appearance,
			Views:       args.Views,
			Sources:     sources,
			Aliases:     args.Aliases,
			Variant:     args.Variant,
			Origin:      args.Origin,
			IP:          args.IP,
			Work:        args.Work,
			Attribution: args.Attribution,
			SourceURLs:  args.SourceURLs,
		},
		Target: creativelibrary.CharacterTarget{
			Description: args.Description,
		},
	}
	p, err := phase(createCharacterTool, input)
	if err != nil {
		return libraryPlan{}, err
	}
	return libraryPlan{Items: []libraryItemPlan{{Phases: []libraryPhasePlan{p}}}}, nil
}

func prepareCharacterRevise(raw string) (libraryPlan, error) {
	root, err := decodeObjectMap(raw)
	if err != nil {
		return libraryPlan{}, newStructuredRefusal("参数不符合工具说明：须是一个 JSON 对象，且只能使用说明里列出的字段", nil, nil)
	}
	var unknown, nullFields []string
	for key, val := range root {
		if !reviseCharacterAllowedFields[key] {
			unknown = append(unknown, key)
			continue
		}
		if isJSONNull(val) {
			nullFields = append(nullFields, key)
		}
	}
	if len(unknown) > 0 {
		slices.Sort(unknown)
		return libraryPlan{}, newStructuredRefusal("角色卡参数包含未列出的字段，请对照工具说明修正后重试", unknown, nil)
	}
	if len(nullFields) > 0 {
		slices.Sort(nullFields)
		return libraryPlan{}, newStructuredRefusal("角色卡参数不合法，请修正出错字段后重试", nullFields, nil)
	}
	if badFields := validateCharacterJSONFieldTypes(root, true); len(badFields) > 0 {
		return libraryPlan{}, newStructuredRefusal("角色卡参数不合法，请修正出错字段后重试", badFields, nil)
	}
	var args struct {
		AssetID          string                             `json:"asset_id"`
		ExpectedRevision creativeops.Revision               `json:"expected_revision"`
		Name             *string                            `json:"name"`
		Appearance       *string                            `json:"appearance"`
		Views            *[]creativecontent.CharacterView   `json:"views"`
		Sources          *[]creativecontent.CharacterSource `json:"sources"`
		Aliases          *[]string                          `json:"aliases"`
		Variant          *string                            `json:"variant"`
		Origin           *string                            `json:"origin"`
		IP               *creativecontent.CharacterIP       `json:"ip"`
		ClearIP          bool                               `json:"clear_ip"`
		Work             *string                            `json:"work"`
		Attribution      *string                            `json:"attribution"`
		SourceURLs       *[]string                          `json:"source_urls"`
	}
	if err := strictArgumentsDetailed(raw, &args); err != nil {
		return libraryPlan{}, newStructuredRefusal("角色卡参数不合法，请修正出错字段后重试", extractDecodeErrorFields(err), nil)
	}
	var invalid []string
	if !validLibraryID(args.AssetID) {
		invalid = append(invalid, "asset_id")
	}
	if args.ExpectedRevision < 1 {
		invalid = append(invalid, "expected_revision")
	}
	if len(invalid) > 0 {
		return libraryPlan{}, newStructuredRefusal("角色卡参数不合法，请修正出错字段后重试", invalid, nil)
	}
	if args.ClearIP && args.IP != nil {
		return libraryPlan{}, newStructuredRefusal("清空所属 IP 时不能同时传入 ip，请修正后重试", []string{"clear_ip", "ip"}, nil)
	}
	hasPatch := args.Name != nil || args.Appearance != nil || args.Views != nil ||
		args.Sources != nil || args.Aliases != nil || args.Variant != nil ||
		args.Origin != nil || args.ClearIP || args.IP != nil || args.Work != nil ||
		args.Attribution != nil || args.SourceURLs != nil
	if !hasPatch {
		return libraryPlan{}, newStructuredRefusal("修改角色卡至少需要提供一个变更字段", []string{"patch"}, nil)
	}
	patch := creativelibrary.CharacterPatchInput{
		ID:               args.AssetID,
		ExpectedRevision: args.ExpectedRevision,
		Name:             args.Name,
		Appearance:       args.Appearance,
		Views:            args.Views,
		Sources:          args.Sources,
		Aliases:          args.Aliases,
		Variant:          args.Variant,
		Origin:           args.Origin,
		ClearIP:          args.ClearIP,
		IP:               args.IP,
		Work:             args.Work,
		Attribution:      args.Attribution,
		SourceURLs:       args.SourceURLs,
		RetainUndoHold:   true,
	}
	p, err := phase(reviseCharacterTool, patch)
	if err != nil {
		return libraryPlan{}, err
	}
	return libraryPlan{Items: []libraryItemPlan{{ID: args.AssetID, Revision: args.ExpectedRevision, Phases: []libraryPhasePlan{p}}}}, nil
}

func strictArgumentsDetailed(raw string, out any) error {
	d := json.NewDecoder(strings.NewReader(raw))
	d.DisallowUnknownFields()
	if err := d.Decode(out); err != nil {
		return err
	}
	if err := d.Decode(new(any)); err != io.EOF {
		return errToolArguments
	}
	return nil
}

// validateCharacterJSONFieldTypes inspects top-level and nested JSON field
// types and unknown nested object keys for create_character / revise_character,
// returning exact JSON field paths (e.g. "views", "views[0].view", "ip.extra").
func validateCharacterJSONFieldTypes(root map[string]json.RawMessage, isRevise bool) []string {
	var fields []string
	add := func(path string) {
		if path != "" && !slices.Contains(fields, path) {
			fields = append(fields, path)
		}
	}
	checkString := func(path string, raw json.RawMessage) {
		var s string
		if isJSONNull(raw) || json.Unmarshal(raw, &s) != nil {
			add(path)
		}
	}
	checkStringSlice := func(path string, raw json.RawMessage) {
		var elems []json.RawMessage
		if json.Unmarshal(raw, &elems) != nil {
			add(path)
			return
		}
		for i, elem := range elems {
			var s string
			if isJSONNull(elem) || json.Unmarshal(elem, &s) != nil {
				add(fmt.Sprintf("%s[%d]", path, i))
			}
		}
	}
	checkStringObject := func(prefix string, raw json.RawMessage, allowed map[string]bool) {
		obj, err := decodeObjectMap(string(raw))
		if err != nil {
			add(prefix)
			return
		}
		keys := make([]string, 0, len(obj))
		for k := range obj {
			keys = append(keys, k)
		}
		slices.Sort(keys)
		for _, k := range keys {
			subPath := prefix + "." + k
			if !allowed[k] {
				add(subPath)
				continue
			}
			checkString(subPath, obj[k])
		}
	}

	keys := make([]string, 0, len(root))
	for k := range root {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	for _, k := range keys {
		raw := root[k]
		switch k {
		case "name", "appearance", "variant", "origin", "work", "attribution", "description":
			checkString(k, raw)
		case "asset_id":
			if isRevise {
				var id string
				if json.Unmarshal(raw, &id) != nil || !validLibraryID(id) {
					add(k)
				}
			}
		case "expected_revision":
			if isRevise {
				var rev creativeops.Revision
				if json.Unmarshal(raw, &rev) != nil || rev < 1 {
					add(k)
				}
			}
		case "clear_ip":
			if isRevise {
				var b bool
				if json.Unmarshal(raw, &b) != nil {
					add(k)
				}
			}
		case "aliases", "source_urls":
			checkStringSlice(k, raw)
		case "ip":
			checkStringObject("ip", raw, map[string]bool{"name": true, "key": true})
		case "views":
			var elems []json.RawMessage
			if json.Unmarshal(raw, &elems) != nil {
				add("views")
				continue
			}
			viewAllowed := map[string]bool{"content_revision_id": true, "view": true, "note": true}
			for i, elem := range elems {
				checkStringObject(fmt.Sprintf("views[%d]", i), elem, viewAllowed)
			}
		case "sources":
			var elems []json.RawMessage
			if json.Unmarshal(raw, &elems) != nil {
				add("sources")
				continue
			}
			sourceAllowed := map[string]bool{"content_revision_id": true}
			for i, elem := range elems {
				checkStringObject(fmt.Sprintf("sources[%d]", i), elem, sourceAllowed)
			}
		}
	}
	slices.Sort(fields)
	return fields
}

func extractDecodeErrorFields(err error) []string {
	var typeErr *json.UnmarshalTypeError
	if errors.As(err, &typeErr) && typeErr.Field != "" {
		return []string{typeErr.Field}
	}
	msg := err.Error()
	const prefix = `json: unknown field "`
	if idx := strings.Index(msg, prefix); idx >= 0 {
		rest := msg[idx+len(prefix):]
		if end := strings.IndexByte(rest, '"'); end > 0 {
			return []string{rest[:end]}
		}
	}
	return nil
}

type createCharacterToolResult struct {
	AssetID           string                                 `json:"asset_id"`
	Revision          creativeops.Revision                   `json:"revision"`
	ContentRevisionID string                                 `json:"content_revision_id"`
	Title             string                                 `json:"title"`
	Character         *creativelibrary.CharacterReceiptBrief `json:"character"`
}

type reviseCharacterToolResult struct {
	AssetID                   string                                 `json:"asset_id"`
	Revision                  creativeops.Revision                   `json:"revision"`
	ContentRevisionID         string                                 `json:"content_revision_id"`
	PreviousContentRevisionID string                                 `json:"previous_content_revision_id"`
	UndoExpiresAt             string                                 `json:"undo_expires_at,omitempty"`
	Reused                    bool                                   `json:"reused"`
	Title                     string                                 `json:"title"`
	Character                 *creativelibrary.CharacterReceiptBrief `json:"character"`
}

// projectCharacterToolResult projects a completed character library call into
// the flat card receipt JSON (on applied) or a typed structuredRefusal error
// (on known rolled-back failures / settled not_run). Used identically on first
// execution, complete replay, and settling convergence.
func projectCharacterToolResult(c libraryCall) (string, error) {
	if len(c.Progress) != 1 || len(c.Progress[0]) != 1 {
		return "", newStructuredRefusal("角色卡写入状态异常，请核对资产库后重试", nil, nil)
	}
	state := c.Progress[0][0]
	if state.Status == "applied" {
		var res creativelibrary.CharacterAssetResult
		if err := json.Unmarshal(state.Result, &res); err != nil {
			return "", err
		}
		if c.Tool == createCharacterTool {
			return marshalToolResult(createCharacterToolResult{
				AssetID:           res.ID,
				Revision:          res.Revision,
				ContentRevisionID: res.ContentRevisionID,
				Title:             res.Title,
				Character:         res.Character,
			})
		}
		return marshalToolResult(reviseCharacterToolResult{
			AssetID:                   res.ID,
			Revision:                  res.Revision,
			ContentRevisionID:         res.ContentRevisionID,
			PreviousContentRevisionID: res.PreviousContentRevisionID,
			UndoExpiresAt:             res.UndoExpiresAt,
			Reused:                    res.Reused,
			Title:                     res.Title,
			Character:                 res.Character,
		})
	}
	return "", newStructuredRefusal(characterFailureMessage(state), state.Fields, state.RevisionIDs)
}

func characterFailureMessage(state libraryPhaseState) string {
	switch state.FailureCode {
	case "invalid_fields":
		return "角色卡参数不合法，请修正出错字段后重试"
	case "image_unavailable":
		return "角色卡中有图片不可用，请更换后重试"
	case "not_character", "not_found":
		return "目标资产不存在或不是角色卡，请重新查找"
	case "trashed":
		return "角色卡在回收站里，请先恢复后再修改"
	case "conflict":
		return "角色卡已更新，请重新读取后再改"
	case "library_closed":
		return libraryClosedGuardError{}.PublicMessage()
	}
	switch state.Status {
	case "not_found":
		return "目标资产不存在或不是角色卡，请重新查找"
	case "trashed":
		return "角色卡在回收站里，请先恢复后再修改"
	case "conflict":
		return "角色卡已更新，请重新读取后再改"
	case "not_run":
		return "角色卡写入未执行，请核对资产库后重试"
	}
	if state.Message != "" {
		return state.Message
	}
	return "角色卡写入被拒绝，请检查参数后重试"
}

func projectLibraryCallResult(c libraryCall) (string, error) {
	if isCharacterWriteTool(c.Tool) {
		return projectCharacterToolResult(c)
	}
	return string(c.Summary), nil
}
