//go:build shootdemo

package creativeagent

import (
	"context"
	"errors"
	"strings"

	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

type DemoReplyHint struct {
	Code       string `json:"code"`
	ReportedBy string `json:"reported_by,omitempty"`
	Preferred  string `json:"preferred,omitempty"`
}

// Only disclose familiar display names. Never reflect deployment IDs, hosts,
// provider messages or the contents of the stored snapshot in this hint.
func vendorLabel(key string) string {
	switch key {
	case "krill-ai":
		return "Krill AI"
	case "aicodewith":
		return "AiCodeWith"
	case "deepseek":
		return "DeepSeek"
	default:
		return ""
	}
}

// Read the terminal rejection from the historical request. A changed
// configuration only affects the preferred deployment for the next turn.
func (s *Service) DemoReplyIssue(ctx context.Context, scope store.AccountScope, canvas, runID string) (DemoReplyHint, error) {
	run, err := s.ReadRun(ctx, scope, runID)
	if err != nil {
		return DemoReplyHint{}, err
	}
	if run.CanvasID != canvas || run.State != RunFailed {
		return DemoReplyHint{}, ErrNotFound
	}
	if generationStudio && run.ErrorCode == "creative_model_empty_result" {
		// The provider returned no usable output. Explain a confirmed length
		// cutoff without reading any free-form model content into the UI.
		var id string
		err = scope.QueryRow(ctx, "llm_requests", "id",
			`id=(SELECT id FROM llm_requests WHERE account_id=$1 AND caller_service='creative_agent'
			    AND caller_group_id=$2 ORDER BY created_at DESC,id DESC LIMIT 1)
			AND state='succeeded' AND result_payload->>'finish_reason'='length'
			AND result_payload->'usage'->>'output_tokens'<>'0'
			AND result_payload->'usage'->>'output_tokens'=result_payload->'usage'->>'reasoning_tokens'`, run.ID).Scan(&id)
		if errors.Is(err, store.ErrNoRows) {
			return DemoReplyHint{Code: run.ErrorCode}, nil
		}
		if err != nil {
			return DemoReplyHint{}, err
		}
		return DemoReplyHint{Code: "reasoning_length_limit"}, nil
	}
	if generationStudio && run.ErrorCode == "creative_run_failed" {
		var code string
		err = scope.QueryRow(ctx, "llm_requests", "failure_class",
			"id=(SELECT id FROM llm_requests WHERE account_id=$1 AND caller_service='creative_agent' AND caller_group_id=$2 ORDER BY created_at DESC,id DESC LIMIT 1) AND state='failed' AND failure_class='tool_arguments_not_json'", run.ID).Scan(&code)
		if err != nil && !errors.Is(err, store.ErrNoRows) {
			return DemoReplyHint{}, err
		}
		if code == "tool_arguments_not_json" {
			return DemoReplyHint{Code: "incomplete_tool_call"}, nil
		}
		return DemoReplyHint{Code: run.ErrorCode}, nil
	}
	if run.ErrorCode != "creative_model_providers_exhausted" {
		return DemoReplyHint{}, ErrNotFound
	}
	var snapshot llmgateway.ModelSnapshot
	err = scope.QueryRow(ctx, "llm_requests", "model_snapshot",
		`id=(SELECT id FROM llm_requests WHERE account_id=$1 AND caller_service='creative_agent' AND caller_group_id=$2
		ORDER BY created_at DESC, id DESC LIMIT 1)
		AND state='failed' AND failure_class='insufficient_balance' AND failure_http_status=402`, run.ID).Scan(&snapshot)
	if errors.Is(err, store.ErrNoRows) {
		return DemoReplyHint{Code: run.ErrorCode}, nil
	}
	if err != nil {
		return DemoReplyHint{}, err
	}
	vendor, _, _ := strings.Cut(snapshot.DeploymentKey, "/")
	hint := DemoReplyHint{Code: "creative_model_balance_exhausted", ReportedBy: vendorLabel(vendor)}
	if preferred, lookupErr := s.models.Model(snapshot.ModelKey); lookupErr == nil {
		hint.Preferred = vendorLabel(preferred.VendorKey)
	}
	return hint, nil
}
