package creativecanvas

import (
	"encoding/json"
	"time"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativegraph"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
)

type NodeMetadata struct {
	TypeKey     string  `json:"type_key"`
	TypeVersion int     `json:"type_version"`
	Title       string  `json:"title"`
	Intent      string  `json:"intent"`
	X           float64 `json:"x"`
	Y           float64 `json:"y"`
	Width       float64 `json:"width"`
	Height      float64 `json:"height"`
	ZOrder      int     `json:"z_order"`
}
type NodeData struct {
	SchemaVersion     int             `json:"schema_version"`
	Config            json.RawMessage `json:"config"`
	ContentID         *string         `json:"content_id"`
	ContentRevisionID *string         `json:"content_revision_id"`
	SelectedVersionID *string         `json:"selected_version_id"`
	DocumentID        *string         `json:"document_id"`
}
type NodeStatus struct {
	ContentState      string               `json:"content_state"`
	GenerationState   string               `json:"generation_state"`
	ActiveExecutionID *string              `json:"active_execution_id"`
	LatestExecutionID *string              `json:"latest_execution_id"`
	ApplyState        *string              `json:"apply_state"`
	Error             *string              `json:"error"`
	Revision          creativeops.Revision `json:"status_revision"`
}
type NodeCapabilities struct {
	Actions        []string `json:"actions"`
	PromptMode     string   `json:"prompt_mode"`
	DisabledReason *string  `json:"disabled_reason"`
}

func (n Node) MarshalJSON() ([]byte, error) {
	status := n.Status
	status.ContentState = "empty"
	if n.ContentRevisionID != nil || n.DocumentID != nil {
		status.ContentState = "ready"
	}
	if n.Unavailable {
		status.ContentState = "unavailable"
	}
	if status.GenerationState == "" {
		status.GenerationState = "idle"
	}
	status.Revision = n.StatusRevision
	status.ActiveExecutionID = n.ActiveExecutionID
	status.LatestExecutionID = n.LatestExecutionID
	capabilities := NodeCapabilities{Actions: []string{}, PromptMode: "unavailable"}
	if d, ok := definition(n.TypeKey); ok && d.SchemaVersion == n.TypeVersion {
		capabilities.Actions = d.Actions
		capabilities.PromptMode = d.PromptMode
	} else {
		reason := "此节点类型当前只读"
		capabilities.DisabledReason = &reason
	}
	if n.ReadOnly {
		capabilities.Actions = []string{}
		reason := "项目已归档"
		capabilities.DisabledReason = &reason
	}

	var summary json.RawMessage
	if n.DocumentTrashed != nil {
		summary = n.DocumentSummary
		if len(summary) == 0 {
			summary = json.RawMessage("null")
		}
	}
	return json.Marshal(struct {
		ID                string                    `json:"id"`
		ParentID          *string                   `json:"parent_id"`
		CreatedAt         time.Time                 `json:"created_at"`
		Metadata          NodeMetadata              `json:"metadata"`
		Data              NodeData                  `json:"data"`
		Status            NodeStatus                `json:"status"`
		Prompt            *NodePrompt               `json:"prompt"`
		Capabilities      NodeCapabilities          `json:"capabilities"`
		PlacementRevision creativeops.Revision      `json:"placement_revision"`
		DataRevision      creativeops.Revision      `json:"data_revision"`
		Content           *creativecontent.Revision `json:"content,omitempty"`
		VersionSummary    *VersionSummary           `json:"version_summary,omitempty"`
		DocumentSummary   json.RawMessage           `json:"document_summary,omitempty"`
		DocumentTrashed   *bool                     `json:"document_trashed,omitempty"`
		Character         *CharacterNodeView        `json:"character,omitempty"`
		BasedOnSourceType string                    `json:"based_on_source_type,omitempty"`
		BasedOnState      string                    `json:"based_on_state,omitempty"`
	}{ID: n.ID, ParentID: n.ParentID, CreatedAt: n.CreatedAt.UTC(), Metadata: NodeMetadata{TypeKey: n.TypeKey, TypeVersion: n.TypeVersion, Title: n.Title, Intent: n.Intent, X: n.X, Y: n.Y, Width: n.Width, Height: n.Height, ZOrder: n.ZOrder}, Data: NodeData{SchemaVersion: 1, Config: n.Config, ContentID: n.ContentID, ContentRevisionID: n.ContentRevisionID, SelectedVersionID: n.SelectedVersionID, DocumentID: n.DocumentID}, Status: status, Prompt: n.Prompt, Capabilities: capabilities, PlacementRevision: n.PlacementRevision, DataRevision: n.DataRevision, Content: n.Content, VersionSummary: n.Versions, Character: n.Character, DocumentSummary: summary, DocumentTrashed: n.DocumentTrashed, BasedOnSourceType: n.BasedOnSourceType, BasedOnState: n.BasedOnState})
}

// The persistence projection is deliberately independent from the public DTO.

func nodeStateJSON(n Node) json.RawMessage {
	return creativegraph.Canonical(map[string]any{"id": n.ID, "type_key": n.TypeKey, "type_version": n.TypeVersion, "title": n.Title, "intent": n.Intent, "x": n.X, "y": n.Y, "width": n.Width, "height": n.Height, "z_order": n.ZOrder, "parent_id": n.ParentID, "config": n.Config, "content_id": n.ContentID, "content_revision_id": n.ContentRevisionID, "selected_version_id": n.SelectedVersionID, "document_id": n.DocumentID})
}
