package creativeagent

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"strings"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// Each built-in catalog uses a separate thumbnail locator. These locators
// resolve from the binary and never reach the account's media store.
const (
	builtinImagePrefix      = "builtin:"
	builtinModelImagePrefix = "builtin-model:"
	builtinHDRIImagePrefix  = "builtin-hdri:"
	builtinPoseImagePrefix  = "builtin-pose:"
)

func builtinImage(id string) bool {
	return strings.HasPrefix(id, builtinImagePrefix) || strings.HasPrefix(id, builtinModelImagePrefix) ||
		strings.HasPrefix(id, builtinPoseImagePrefix) || strings.HasPrefix(id, builtinHDRIImagePrefix)
}

// agentImage is an image the model is sent: a built-in thumbnail from the
// binary, anything else from the media store.
func (s *Service) agentImage(ctx context.Context, scope store.AccountScope, id string, maxBytes int64) (*llmgateway.ImageInput, error) {
	if builtinImage(id) {
		var thumb []byte
		var ok bool
		if model, isModel := strings.CutPrefix(id, builtinModelImagePrefix); isModel {
			thumb, ok = creativescene.BuiltinModelThumbnail(model)
		} else if key, yes := strings.CutPrefix(id, builtinHDRIImagePrefix); yes {
			thumb, ok = creativescene.BuiltinHDRIThumbnail(key)
		} else if pose, isPose := strings.CutPrefix(id, builtinPoseImagePrefix); isPose {
			thumb, ok = creativescene.BuiltinPoseThumbnail(pose)
		} else {
			thumb, ok = creativescene.BuiltinThumbnail(strings.TrimPrefix(id, builtinImagePrefix))
		}
		if !ok {
			return nil, creativecontent.ErrNotFound
		}
		sum := sha256.Sum256(thumb)
		return &llmgateway.ImageInput{RevisionID: id, Digest: "sha256-" + hex.EncodeToString(sum[:]), MIME: "image/webp", ByteSize: int64(len(thumb)),
			Open: func(context.Context) (io.ReadCloser, error) { return io.NopCloser(bytes.NewReader(thumb)), nil }}, nil
	}
	if s.images == nil {
		return nil, ErrModelCapability
	}
	return s.images.AgentImage(ctx, scope, id, maxBytes)
}

// readBuiltinAsset returns a catalog entry and checks consent to send its thumbnail.
func (s *Service) readBuiltinAsset(ctx context.Context, scope store.AccountScope, access readAccess, id string) (map[string]any, error) {
	result, image := map[string]any{"builtin_id": id}, ""
	if facts, ok := creativescene.BuiltinMaterialByID(id); ok {
		result["material"], image = facts, builtinImagePrefix+id
	} else if facts, ok := creativescene.BuiltinModelByID(id); ok {
		result["model"], image = facts, builtinModelImagePrefix+id
	} else if facts, ok := creativescene.BuiltinPoseByID(id); ok {
		result["pose"], image = facts, builtinPoseImagePrefix+id
	} else if facts, ok := creativescene.BuiltinHDRIByID(id); ok {
		result["hdri"], image = facts, builtinHDRIImagePrefix+id
	} else {
		ids := append(creativescene.BuiltinMaterialIDs(), creativescene.BuiltinModelIDs()...)
		ids = append(ids, creativescene.BuiltinPoseIDs()...)
		for _, e := range creativescene.BuiltinHDRIs("") {
			ids = append(ids, e.ID)
		}
		return nil, refuseTool("没有内置材质、模型、姿态或 HDRI %q；可用的有：%s", id, strings.Join(ids, "、"))
	}
	var consent Consent
	if err := scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		var err error
		consent, err = access.consent(ctx, tx)
		return err
	}); err != nil {
		return nil, err
	}
	switch {
	case !access.imageCapable():
		result["thumbnail_omitted"] = "model_cannot_see_images"
	case !consentHas(consent, "image_preview"):
		result["thumbnail_omitted"] = "image_preview_not_allowed"
	default:
		result["image_revision_id"] = image
	}
	return result, nil
}
