package creativelibrary

import (
	"context"
	"errors"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func TestGenericAssetPortsRejectPose(t *testing.T) {
	r := creativecontent.Revision{Kind: creativecontent.PoseKind, Payload: creativecontent.Payload{Pose: &creativecontent.PosePayload{
		RigKind: "humanoid", Bones: map[string]creativecontent.PoseBone{"hips": {Position: []float64{0, 0, 0}}},
	}}}
	for _, call := range []func(context.Context, store.TxAccountScope, creativecontent.Revision, ImportTarget) (AssetResult, error){
		CreateFromRevisionInTx, SaveRevisionInTx,
	} {
		if _, err := call(t.Context(), store.TxAccountScope{}, r, ImportTarget{Title: "姿态"}); !errors.Is(err, creativeops.ErrValidation) {
			t.Fatalf("generic port accepted a pose revision: %v", err)
		}
	}
}
