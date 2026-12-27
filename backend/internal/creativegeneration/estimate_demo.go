//go:build shootdemo

package creativegeneration

import (
	"context"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	gw "github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// Local images can be attached to the mainline upload and multipart
// providers, and to the AiCodeWith models with a documented inline path.
func StudioImageReference(m Model) bool {
	if m.Kind != "image" {
		return false
	}
	switch m.ConfigurationRevision {
	case gw.KrillImagePolicyVersion, gw.RunningHubLegacyPolicyVersion, gw.RunningHubGPT2526PolicyVersion:
		return true
	}
	return gw.ShootInlineImageSupported(m.Key)
}
func studioSupplier(adapter string) string {
	switch adapter {
	case gw.BeatVersion:
		return "BeatAPI"
	case gw.KrillImageAdapterVersion:
		return "Krill"
	case gw.AICodeWithImageAdapterVersion:
		return "AiCodeWith"
	case gw.RunningHubImageAdapterVersion, gw.RunningHubVideoAdapterVersion:
		return "RunningHub"
	}
	return ""
}

type StudioEstimate struct {
	Provider string `json:"provider"`
	Currency string `json:"currency"`
	Price    *int64 `json:"estimate_micros"`
	Upper    *int64 `json:"upper_micros"`
}

// Use the same policy, resolved parameters and reference facts as Request.
// Stop before admission: no hold, job, outbound request or task ticket.
func (p *Product) StudioEstimate(ctx context.Context, scope store.AccountScope, in creativecanvas.RequestExecutionInput) (StudioEstimate, error) {
	var result StudioEstimate
	var key string
	err := scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if err := tx.RequireCreativeCapability(ctx, "node_generate"); err != nil {
			return err
		}
		return tx.QueryRow(ctx, "creative_node_prompt_drafts", "model_key", "canvas_id=$2 AND node_id=$3 AND revision=$4", in.CanvasID, in.NodeID, int64(in.DraftRevision)).Scan(&key)
	})
	if err != nil {
		return result, err
	}
	r, ok := p.registrations[key]
	if !ok || r.Model.ConfigurationRevision != in.ConfigurationRevision || in.ActionKey != creativecanvas.GenerationAction {
		return result, creativecanvas.ErrActionUnavailable
	}
	if r.Ensure != nil {
		if err = r.Ensure(ctx, scope); err != nil {
			return result, err
		}
	}
	err = scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if err := tx.RequireCreativeCapability(ctx, "generation_apply"); err != nil {
			return err
		}
		admission, _, err := r.PrepareInTx(ctx, tx, in)
		if err != nil {
			return err
		}
		q := admission.Prepared.Quote()
		result.Currency = q.Currency
		result.Provider = studioSupplier(admission.Prepared.PolicyDefinition().AdapterVersion)
		if admission.Prepared.PolicyDefinition().Billing != gw.GenerationBillingDisabled {
			result.Price = &q.EstimateMicros
			result.Upper = q.UpperBoundMicros
		}
		return nil
	})
	return result, err
}

// GuardStudioImages is installed once during demo startup. Native node
// submissions and the chat card both pass through the same check in the
// snapshot used for pricing and admission, before any budget is reserved.
func (p *Product) GuardStudioImages(check func(context.Context, store.TxAccountScope, creativecanvas.RequestExecutionInput) error) {
	for key, r := range p.registrations {
		if r.Model.Kind != "image" {
			continue
		}
		original := r.PrepareInTx
		r.PrepareInTx = func(ctx context.Context, tx store.TxAccountScope, in creativecanvas.RequestExecutionInput) (gw.GenerationAdmission, int64, error) {
			if err := check(ctx, tx, in); err != nil {
				return gw.GenerationAdmission{}, 0, err
			}
			admission, rev, err := original(ctx, tx, in)
			if err != nil {
				return admission, rev, err
			}
			// Use the mainline priority and capability matching. The model
			// card names a single provider. Never send a rejected generation
			// to a second provider without a new choice by the photographer.
			if len(admission.Route) > 1 {
				admission.Route = admission.Route[:1]
			}
			request := admission.Prepared.Generation().Snapshot().Request
			for _, ref := range request.Input.References {
				if ref.Kind == gw.GenerationImage && (admission.Prepared.PolicyDefinition().AdapterVersion == gw.AICodeWithImageAdapterVersion && (!gw.ShootInlineImageSupported(request.ModelKey) || ref.ByteSize > 10_000_000) || (ref.MIME != "image/jpeg" && ref.MIME != "image/png" && ref.MIME != "image/webp")) {
					return gw.GenerationAdmission{}, 0, gw.ErrCapability
				}
			}
			return admission, rev, nil
		}
		p.registrations[key] = r
	}
}
