package creativescene

import (
	"context"
	"errors"
	"fmt"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// ErrHDRIUnavailable is an HDRI sky's content_revision_id that does not
// exist, belongs to another account, is not an HDRI or cannot be displayed
// (400 creative_hdri_unavailable). It is always a *creativeops.FieldError
// naming sky.content_revision_id.
var ErrHDRIUnavailable = errors.New("creative scene: hdri unavailable")

const hdriRefPath = "environment.sky.content_revision_id"

// hdriRef is the account HDRI an environment references, "" for none.
func hdriRef(e Environment) string {
	if e.Sky.Kind == "hdri" && e.Sky.ContentRevisionID != nil {
		return *e.Sky.ContentRevisionID
	}
	return ""
}

// hdriRefs is hdriRef as a snapshot's reference list.
func hdriRefs(e Environment) []string {
	if id := hdriRef(e); id != "" {
		return []string{id}
	}
	return nil
}

// opHDRIUse is the account HDRI the last set_environment of a batch writes,
// with that operation's index; ok is false when the batch writes none. The
// last one is what the snapshot keeps.
func opHDRIUse(ops []sceneOp) (u imageUse, ok bool) {
	for i := len(ops) - 1; i >= 0; i-- {
		if o, is := ops[i].(*setEnvironmentOp); is && o.Environment != nil {
			id := hdriRef(*o.Environment)
			return imageUse{image: id, op: i, path: hdriRefPath}, id != ""
		}
	}
	return imageUse{}, false
}

func requireAgentHDRI(ctx context.Context, tx store.TxAccountScope, in EditInput, u imageUse) error {
	if in.ReadableHDRI != nil {
		ok, err := in.ReadableHDRI(ctx, tx, u.image)
		if err != nil || ok {
			return err
		}
	}
	return &creativeops.FieldError{Err: ErrHDRIUnavailable, Op: u.op, Path: u.path, ContentRevisionID: u.image,
		Message: "这一轮无法读取该全景，请检查资产库授权或改用内置全景"}
}

// verifyHDRI checks that u's revision is an HDRI this account can display.
// One the snapshot already holds (held) is read without locking, as
// verifyImages does; a new one is locked by RequireUsable.
func verifyHDRI(ctx context.Context, tx store.TxAccountScope, u imageUse, held bool) error {
	usable := false
	if held {
		batch, err := creativecontent.ReadDisplayBatchInTx(ctx, tx, []string{u.image})
		if err != nil {
			return err
		}
		res := batch[u.image]
		usable = res.Err == nil && res.Revision.Kind == creativecontent.HDRIKind
	} else {
		r, err := creativecontent.RequireUsable(ctx, tx, u.image, "display")
		switch {
		case errors.Is(err, creativecontent.ErrNotFound), errors.Is(err, creativecontent.ErrUsageDenied), errors.Is(err, creativecontent.ErrMissingRoot):
		case err != nil:
			return err
		default:
			usable = r.Kind == creativecontent.HDRIKind
		}
	}
	if !usable {
		return &creativeops.FieldError{Err: ErrHDRIUnavailable, Op: u.op, Path: u.path, ContentRevisionID: u.image, Message: fmt.Sprintf("引用的 HDRI %s 不可用，请换选或重新上传", u.image)}
	}
	return nil
}

// verifySceneHDRI is verifyHDRI for a restored scene: both revisions'
// reference rows hold the HDRI, but it may no longer be displayable.
func verifySceneHDRI(ctx context.Context, tx store.TxAccountScope, e Environment) error {
	if id := hdriRef(e); id != "" {
		return verifyHDRI(ctx, tx, imageUse{image: id, op: -1, path: hdriRefPath}, true)
	}
	return nil
}

// hdriView is one entry of a read's hdris: what the editor shows about an
// account HDRI and needs to fetch it. Every field but usable is null when
// the revision cannot be shown.
type hdriView struct {
	Usable      bool    `json:"usable"`
	Format      *string `json:"format"`
	Width       *int    `json:"width"`
	Height      *int    `json:"height"`
	ByteSize    *int64  `json:"byte_size"`
	Clamped     *bool   `json:"clamped"`
	InputSpace  *string `json:"input_space"`
	SpaceSource *string `json:"space_source"`
}

// readHDRIs reads the listed revisions in the caller's snapshot.
func readHDRIs(ctx context.Context, tx store.ReadTxAccountScope, ids []string) (map[string]hdriView, error) {
	out := make(map[string]hdriView, len(ids))
	if len(ids) == 0 {
		return out, nil
	}
	batch, err := creativecontent.ReadDisplayBatch(ctx, tx, ids)
	if err != nil {
		return nil, err
	}
	for _, id := range ids {
		var v hdriView
		if res := batch[id]; res.Err == nil && res.Revision.Kind == creativecontent.HDRIKind && res.Revision.Payload.HDRI != nil {
			p := *res.Revision.Payload.HDRI
			v = hdriView{Usable: true, Format: &p.Format, Width: &p.Width, Height: &p.Height, ByteSize: &p.ByteSize, Clamped: &p.Clamped, InputSpace: &p.InputSpace, SpaceSource: &p.SpaceSource}
		}
		out[id] = v
	}
	return out, nil
}

// withHDRIDefaults is an HDRI sky as a read returns it: the defaults the
// snapshot leaves out filled in. Other skies are returned as they are.
func (s Sky) withHDRIDefaults() Sky {
	if s.Kind != "hdri" {
		return s
	}
	zero, one, visible, color := 0.0, defaultHDRIIntensity, true, defaultHDRIBackgroundColor
	fill(&s.RotationDeg, zero)
	fill(&s.Intensity, one)
	fill(&s.BackgroundVisible, visible)
	fill(&s.BackgroundBlur, zero)
	fill(&s.BackgroundColor, color)
	return s
}
