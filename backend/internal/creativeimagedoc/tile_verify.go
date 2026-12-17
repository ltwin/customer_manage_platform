// Package creativeimagedoc manages layered image documents and their immutable pixel tiles.
package creativeimagedoc

import (
	"bytes"
	"compress/zlib"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"hash/crc32"
	"io"

	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
)

const maxTileBytes = 2 << 20
const tileHeaderSize = 24

type TileDescriptor struct {
	Hash   string `json:"tile_hash"`
	Format string `json:"pixel_format"`
	Width  int    `json:"width"`
	Height int    `json:"height"`
}

func (d TileDescriptor) channels() (byte, int) {
	switch d.Format {
	case "rgba8":
		return 1, 4
	case "r8":
		return 2, 1
	default:
		return 0, 0
	}
}

func (d TileDescriptor) checkHeader(h []byte, size int) error {
	code, channels := d.channels()
	if channels == 0 || d.Width < 1 || d.Width > 512 || d.Height < 1 || d.Height > 512 {
		return creativeops.ErrValidation
	}
	le := binary.LittleEndian
	if string(h[:4]) != "LTI1" || h[4] != 1 || h[5] != code || h[6] != 1 || h[7] != 0 || le.Uint32(h[20:]) != crc32.ChecksumIEEE(h[:20]) {
		return creativeops.ErrValidation
	}
	if int(le.Uint16(h[8:])) != d.Width || int(le.Uint16(h[10:])) != d.Height || int(le.Uint32(h[12:])) != d.Width*d.Height*channels || int(le.Uint32(h[16:])) != size-tileHeaderSize {
		return creativeops.ErrValidation
	}
	return nil
}

func verifyTile(src io.Reader, size int, d TileDescriptor) error {
	return decodeVerifiedTile(src, size, d, nil)
}

// Decode into the caller's bounded scratch only after checking the LTI1
// dimensions. The destination is valid only after the hash check succeeds.
func decodeVerifiedTile(src io.Reader, size int, d TileDescriptor, dst []byte) error {
	if size <= tileHeaderSize || size > maxTileBytes {
		return creativeops.ErrValidation
	}
	var header [tileHeaderSize]byte
	if _, err := io.ReadFull(src, header[:]); err != nil {
		return err
	}
	if err := d.checkHeader(header[:], size); err != nil {
		return err
	}
	payload := make([]byte, size-tileHeaderSize)
	if _, err := io.ReadFull(src, payload); err != nil {
		return err
	}
	var trailing [1]byte
	if _, err := io.ReadFull(src, trailing[:]); err != io.EOF {
		return creativeops.ErrValidation
	}
	// bytes.Reader also supplies ReadByte, so zlib leaves a trailing stream visible.
	input := bytes.NewReader(payload)
	zr, err := zlib.NewReader(input)
	if err != nil {
		return creativeops.ErrValidation
	}
	rawLen := int64(binary.LittleEndian.Uint32(header[12:]))
	digest := sha256.New()
	var n int64
	var readErr error
	if dst == nil {
		n, readErr = io.Copy(digest, io.LimitReader(zr, rawLen+1))
	} else {
		if len(dst) != int(rawLen) {
			_ = zr.Close()
			return creativeops.ErrValidation
		}
		if _, readErr = io.ReadFull(zr, dst); readErr == nil {
			if _, err = io.ReadFull(zr, trailing[:]); err != io.EOF {
				readErr = creativeops.ErrValidation
			}
		}
		_, _ = digest.Write(dst)
		n = int64(len(dst))
	}
	closeErr := zr.Close()
	if readErr != nil || closeErr != nil || n != rawLen || input.Len() != 0 || hex.EncodeToString(digest.Sum(nil)) != d.Hash {
		return creativeops.ErrValidation
	}
	return nil
}
