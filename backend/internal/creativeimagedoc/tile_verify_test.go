package creativeimagedoc

import (
	"bytes"
	"compress/zlib"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"hash/crc32"
	"os"
	"testing"
)

func TestLTI1Vectors(t *testing.T) {
	data, err := os.ReadFile("testdata/lti1_vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var vectors []struct {
		Format        string
		Width, Height int
		SHA256        string
		Wire          string `json:"wire_hex"`
	}
	if err := json.Unmarshal(data, &vectors); err != nil {
		t.Fatal(err)
	}
	for _, v := range vectors {
		wire, err := hex.DecodeString(v.Wire)
		if err != nil {
			t.Fatal(err)
		}
		d := TileDescriptor{v.SHA256, v.Format, v.Width, v.Height}
		if err := verifyTile(bytes.NewReader(wire), len(wire), d); err != nil {
			t.Fatal(err)
		}
		for _, i := range []int{0, 4, 5, 6, 7, 8, 10, 12, 16, 20, len(wire) - 1} {
			bad := bytes.Clone(wire)
			bad[i] ^= 1
			if i < 20 {
				binary.LittleEndian.PutUint32(bad[20:], crc32.ChecksumIEEE(bad[:20]))
			}
			if verifyTile(bytes.NewReader(bad), len(bad), d) == nil {
				t.Fatalf("accepted byte change at %d", i)
			}
		}
		trailer := append(bytes.Clone(wire), 0)
		if verifyTile(bytes.NewReader(trailer), len(wire), d) == nil {
			t.Fatal("accepted extra body byte")
		}
		for _, payload := range [][]byte{trailer[24:], bytes.Repeat([]byte{0}, 2<<20), compressedZeros(t, 2<<20)} {
			bad := append(bytes.Clone(wire[:24]), payload...)
			binary.LittleEndian.PutUint32(bad[16:], uint32(len(payload)))
			binary.LittleEndian.PutUint32(bad[20:], crc32.ChecksumIEEE(bad[:20]))
			if verifyTile(bytes.NewReader(bad), len(bad), d) == nil {
				t.Fatal("accepted invalid compressed payload")
			}
		}
		d.Hash = string(bytes.Repeat([]byte("0"), 64))
		if verifyTile(bytes.NewReader(wire), len(wire), d) == nil {
			t.Fatal("accepted different pixel hash")
		}
	}
}
func compressedZeros(t *testing.T, n int) []byte {
	t.Helper()
	var out bytes.Buffer
	w := zlib.NewWriter(&out)
	if _, err := w.Write(make([]byte, n)); err != nil {
		t.Fatal(err)
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}
