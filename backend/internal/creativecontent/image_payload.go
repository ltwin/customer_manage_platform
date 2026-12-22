package creativecontent

import (
	"bytes"
	"encoding/json"

	"github.com/google/uuid"
)

// ImageDirectory is the only extension with an independent size budget. The
// image domain validates the document and owns the referenced immutable row.
type ImageDirectory struct {
	Version int    `json:"version"`
	RootID  string `json:"materials_root_id"`
}

func (r ImageDirectory) Valid() bool {
	id, err := uuid.Parse(r.RootID)
	return err == nil && id != uuid.Nil && id.String() == r.RootID && r.Version == 1
}

// ImageDirectoryBytes counts only the compact, bounded header. In particular
// unknown fields, whitespace and the rest of the snapshot get no discount.
func (p *Payload) ImageDirectoryBytes() int {
	if len(p.LayeredImage) == 0 {
		return 0
	}
	var obj map[string]json.RawMessage
	var r ImageDirectory
	if json.Unmarshal(p.LayeredImage, &obj) != nil || json.Unmarshal(obj["composition"], &r) != nil || !r.Valid() {
		return 0
	}
	var fields map[string]json.RawMessage
	if json.Unmarshal(obj["composition"], &fields) != nil || len(fields) != 2 || fields["version"] == nil || fields["materials_root_id"] == nil {
		return 0
	}
	h, _ := json.Marshal(r)
	return len(h) + len(`,"composition":`)
}

func (p *Payload) imagePayloadFits() bool {
	return len(p.LayeredImage) <= maxScenePayload || len(p.LayeredImage)-p.ImageDirectoryBytes() <= maxScenePayload
}

// Only a DB round trip is allowed to strip PostgreSQL's JSONB separator
// whitespace. Newly submitted payloads keep the original raw-byte limit.
func (p *Payload) restoreImageBytes() error {
	if len(p.LayeredImage) <= maxScenePayload {
		return nil
	}
	var compact bytes.Buffer
	if err := json.Compact(&compact, p.LayeredImage); err != nil {
		return err
	}
	p.LayeredImage = compact.Bytes()
	return nil
}
