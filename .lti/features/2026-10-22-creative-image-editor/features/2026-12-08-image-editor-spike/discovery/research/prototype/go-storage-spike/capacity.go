// Copy under backend/cmd/i0capacity to resolve the repository's internal types.
package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
)

type plane struct {
	Tiles []string `json:"tiles,omitempty"`
	Root  string   `json:"root,omitempty"`
}
type layer struct {
	ID     int   `json:"id"`
	Pixels plane `json:"pixels"`
	Mask   plane `json:"mask"`
}
type doc struct {
	Width  int     `json:"width"`
	Height int     `json:"height"`
	Layers []layer `json:"layers"`
}

func marshal(v any) []byte {
	b, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	return b
}
func digest(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}
func bytesUsed(d doc) (int, int) {
	raw := marshal(d)
	// Scene is a raw JSON payload carrier of the same length as a future "image" field.
	snap := marshal(creativecontent.Payload{Scene: raw})
	command := marshal(map[string]any{"operation_id": "a09bb1d2-3614-407e-822e-1198c3b9126c", "client_created_at": "2026-12-08T00:00:00Z", "payload": map[string]any{"expected_revision": 1, "operations": []any{map[string]any{"op": "replace_image", "image": d}}}})
	return len(snap), len(command)
}
func planes(photo []byte, w, h, edge, id int) (plane, plane) {
	var ids, masks []string
	tile := make([]byte, edge*edge*4)
	mask := make([]byte, edge*edge)
	for y := 0; y < h; y += edge {
		for x := 0; x < w; x += edge {
			tw, th := min(edge, w-x), min(edge, h-y)
			for row := 0; row < th; row++ {
				sy := (y + row + id*7) % h
				sx := (x + id*11) % w
				run := min(tw, w-sx)
				line := tile[row*tw*4 : (row+1)*tw*4]
				if id == 1 {
					for k := 0; k < len(line); k += 4 {
						copy(line[k:], []byte{128, 128, 128, 255})
					}
				} else {
					copy(line, photo[(sy*w+sx)*4:(sy*w+sx+run)*4])
					copy(line[run*4:], photo[sy*w*4:(sy*w+tw-run)*4])
				}
				for col := 0; col < tw; col++ {
					mask[row*tw+col] = byte(x + col + y + row + id*17)
				}
			}
			ids = append(ids, digest(tile[:tw*th*4]))
			masks = append(masks, digest(mask[:tw*th]))
		}
	}
	return plane{Tiles: ids}, plane{Tiles: masks}
}
func measure(photo []byte, w, h, edge int) []map[string]any {
	inline, external := doc{Width: w, Height: h}, doc{Width: w, Height: h}
	var rows []map[string]any
	var snapAt, httpAt, maxManifest int
	unique := map[string]bool{}
	for i := 0; i < 20; i++ {
		pixels, mask := planes(photo, w, h, edge, i)
		for _, p := range []plane{pixels, mask} {
			maxManifest = max(maxManifest, len(marshal(p)))
			for _, id := range p.Tiles {
				unique[id] = true
			}
		}
		inline.Layers = append(inline.Layers, layer{i, pixels, mask})
		external.Layers = append(external.Layers, layer{i, plane{Root: digest(marshal(pixels))}, plane{Root: digest(marshal(mask))}})
		snap, command := bytesUsed(inline)
		if snap > 512<<10 && snapAt == 0 {
			snapAt = i + 1
		}
		if command > 1<<20 && httpAt == 0 {
			httpAt = i + 1
		}
		if i == 9 || i == 19 {
			root, request := bytesUsed(external)
			count := len(pixels.Tiles)
			rows = append(rows, map[string]any{"width": w, "height": h, "edge": edge, "layers": i + 1, "masks": i + 1, "tilesPerPlane": count, "uniqueBlobs": len(unique), "rootPayload": root, "rootRequest": request, "inlinePayload": snap, "inlineRequest": command, "maxManifest": maxManifest, "firstInlineSnapshotRejection": snapAt, "firstInlineRequestRejection": httpAt, "unitsAtPlaneGranularity": 2*(i+1) + 1, "unitsAtTileGranularity": 2*(i+1)*count + 1, "historyAdditionalRootHolds50": 50 * 2 * (i + 1), "manifestEntriesRewritten50": 50 * count, "inlineHistoryPayloadBytes50": 50 * snap, "externalHistoryPayloadBytes50": 50 * root})
		}
	}
	return rows
}
func main() {
	if len(os.Args) != 2 {
		panic("provide fixture cache directory")
	}
	var rows []map[string]any
	for _, size := range [][2]int{{8192, 8192}, {9504, 6336}, {10240, 10240}} {
		w, h := size[0], size[1]
		raw, err := os.ReadFile(filepath.Join(os.Args[1], fmt.Sprintf("orion-%dx%d.rgba", w, h)))
		if err != nil || len(raw) != w*h*4 {
			panic("missing fixture")
		}
		for _, edge := range []int{256, 512} {
			rows = append(rows, measure(raw, w, h, edge)...)
		}
	}
	code := make([]string, 8)
	for i := range code {
		code[i] = strings.Repeat("x", 65536)
	}
	result := map[string]any{"rows": rows, "inlineCodePayload": len(marshal(creativecontent.Payload{Scene: marshal(map[string]any{"paint_code": code})}))}
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	if err := enc.Encode(result); err != nil {
		panic(err)
	}
}
