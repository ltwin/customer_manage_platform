package creativecontent

import "regexp"

// HDRIKind is an account's HDRI environment map (scene-material-lookdev L1,
// data: HDRI 环境配置与内置库): an equirectangular .hdr or .exr whose
// original the media worker verified. Only the worker writes it
// (WriteMediaAndRetain); scenes reference it from sky.content_revision_id.
const HDRIKind = "hdri"

// HDRI limits the worker enforces before decoding and this package checks
// again on every write.
const (
	MaxHDRIBytes  = 64 << 20
	MaxHDRIWidth  = 8192
	MaxHDRIHeight = 4096
	// HDRIClamp is the linear value renderers clamp every component to.
	HDRIClamp = 60000
)

// HDRIInputSpaces are the colour spaces an HDRI may be interpreted in. v1
// supports linear sRGB only; another space needs its conversion defined and
// verified first.
var HDRIInputSpaces = []string{"linear_srgb"}

// HDRIPayload is what the worker measured on the original. The colour
// interpretation is fixed with the revision: changing it means a new upload.
type HDRIPayload struct {
	Format       string  `json:"format"`
	Width        int     `json:"width"`
	Height       int     `json:"height"`
	ByteSize     int64   `json:"byte_size"`
	MaxLuminance float64 `json:"max_luminance"`
	Clamped      bool    `json:"clamped"`
	InputSpace   string  `json:"input_space"`
	SpaceSource  string  `json:"space_source"`
	SHA256       string  `json:"sha256"`
}

var hdriSHA256 = regexp.MustCompile(`^[0-9a-f]{64}$`)

// valid checks the payload against the contract's bounds.
func (p HDRIPayload) valid() bool {
	ratio := float64(p.Width) / float64(max(p.Height, 1))
	return (p.Format == "hdr" || p.Format == "exr") &&
		p.Width >= 1 && p.Width <= MaxHDRIWidth && p.Height >= 1 && p.Height <= MaxHDRIHeight && ratio >= 1.5 && ratio <= 2.5 &&
		p.ByteSize >= 1 && p.ByteSize <= MaxHDRIBytes && p.MaxLuminance >= 0 &&
		validInputSpace(p.InputSpace) && (p.SpaceSource == "metadata" || p.SpaceSource == "declared" || p.SpaceSource == "assumed") &&
		hdriSHA256.MatchString(p.SHA256)
}

func validInputSpace(s string) bool {
	for _, v := range HDRIInputSpaces {
		if s == v {
			return true
		}
	}
	return false
}
