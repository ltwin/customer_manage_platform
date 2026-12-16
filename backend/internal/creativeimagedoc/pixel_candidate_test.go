package creativeimagedoc

import (
	"bytes"
	"context"
	"errors"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func TestPixelCandidateVerifiedStorage(t *testing.T) {
	r := setupReplay(t)
	doc := r.doc(t)
	ctx := t.Context()
	for _, format := range []string{"rgba8", "r8"} {
		t.Run(format, func(t *testing.T) {
			grid := Bounds{X: -33, Y: 8, Width: 512, Height: 256}
			root := func(left, right string) string {
				t.Helper()
				input := ManifestInput{DocumentID: doc, Edge: 256, Bounds: grid, Format: format}
				for i, id := range []string{left, right} {
					if id != "" {
						input.Put = append(input.Put, Slot{Coordinate{i, 0}, id})
					}
				}
				id, err := CreateManifest(ctx, r.scope, input)
				if err != nil {
					t.Fatal(err)
				}
				return id
			}
			a := r.upload(t, doc, format, 256, 15)
			b := r.upload(t, doc, format, 256, 70)
			c := r.upload(t, doc, format, 256, 201)
			merge := PixelMerge{Base: root(a, a), Proposed: root(b, a), Head: root(a, c), Format: format, HistoryComplete: true}
			expected := root(b, c)
			// A protection on a different slot cannot force decoding.
			if err := r.service.VerifyPixelCandidate(ctx, r.scope, merge, expected, nil); err != nil {
				t.Fatal(err)
			}
			if err := r.service.VerifyPixelCandidate(ctx, r.scope, merge, merge.Proposed, nil); !errors.Is(err, ErrResolutionStale) {
				t.Fatal("accepted replaced bystander", err)
			}
			if err := r.service.VerifyPixelCandidate(ctx, r.other, merge, expected, nil); !errors.Is(err, creativedocument.ErrNotFound) {
				t.Fatal("cross-account candidate", err)
			}
			// Change opposite corners of one tile. Only the combined candidate
			// may be adopted. Substituting one byte in either corner fails.
			makeTile := func(firstValue, lastValue byte) string {
				t.Helper()
				d := TileDescriptor{Format: format, Width: 256, Height: 256}
				_, channels := d.channels()
				raw := bytes.Repeat([]byte{15}, 256*256*channels)
				raw[0], raw[len(raw)-1] = firstValue, lastValue
				desc, wire := pixelWire(t, d, raw)
				staged := r.start(t, doc, desc, wire)
				if staged.TileID != "" {
					return staged.TileID
				}
				done, err := r.service.Complete(ctx, r.scope, makeCommand(t, CompleteRequest{[]string{staged.UploadID}}))
				if err != nil {
					t.Fatal(err)
				}
				return first(t, done).TileID
			}
			corners := merge
			corners.Proposed = root(makeTile(26, 15), a)
			corners.Head = root(makeTile(15, 47), a)
			combined := root(makeTile(26, 47), a)
			if err := r.service.VerifyPixelCandidate(ctx, r.scope, corners, combined, nil); err != nil {
				t.Fatal(err)
			}
			for _, wrong := range []string{corners.Head, corners.Proposed, root(makeTile(26, 48), a)} {
				if err := r.service.VerifyPixelCandidate(ctx, r.scope, corners, wrong, nil); !errors.Is(err, ErrResolutionStale) {
					t.Fatal("accepted unverified pixel", err)
				}
			}
			// A second version touched every pixel in the first tile and then
			// returned it to A. Endpoints look compatible but the history is not.
			merge.Intermediate = []string{root(c, a)}
			if err := r.service.VerifyPixelCandidate(ctx, r.scope, merge, expected, nil); !errors.Is(err, ErrResolutionStale) {
				t.Fatal("lost ABA", err)
			}
			merge.Intermediate = nil
			protect := func(_ context.Context, box Bounds, dst []byte) error {
				if box.X != grid.X || box.Y != grid.Y {
					t.Fatal(box)
				}
				dst[0] = 1
				return nil
			}
			if err := r.service.VerifyPixelCandidate(ctx, r.scope, merge, expected, protect); !errors.Is(err, ErrResolutionStale) {
				t.Fatal("lost protected pixel", err)
			}
			// The first corner is protected, but the reviewer explicitly
			// accepted it at half strength. A different candidate, region
			// translation or non-conflict corner must fail verification.
			region, err := CreateManifest(ctx, r.scope, ManifestInput{
				DocumentID: doc, Edge: 256, Bounds: Bounds{Width: 8192, Height: 8192}, Format: "r8",
				Put: []Slot{{TileID: r.upload(t, doc, "r8", 256, 128)}},
			})
			if err != nil {
				t.Fatal(err)
			}
			corners.OffsetX, corners.OffsetY = 33, -8
			half := root(makeTile(21, 47), a)
			if err = r.service.VerifyReviewedPixels(ctx, r.scope, corners, half, region, protect); err != nil {
				t.Fatal("reviewed candidate rejected", err)
			}
			for _, wrong := range []string{corners.Head, combined, root(makeTile(21, 48), a)} {
				if err = r.service.VerifyReviewedPixels(ctx, r.scope, corners, wrong, region, protect); !errors.Is(err, ErrResolutionStale) {
					t.Fatal("wrong reviewed candidate accepted", err)
				}
			}
			corners.OffsetX--
			if err = r.service.VerifyReviewedPixels(ctx, r.scope, corners, half, region, protect); !errors.Is(err, ErrResolutionStale) {
				t.Fatal("accepted painted pixel outside the canvas", err)
			}
			if err = r.service.VerifyReviewedPixels(ctx, r.scope, corners, corners.Head, region, protect); err != nil {
				t.Fatal("out-of-bounds conflict did not preserve H", err)
			}
			stopped, cancel := context.WithCancel(ctx)
			cancel()
			if err := r.service.VerifyPixelCandidate(stopped, r.scope, merge, expected, nil); !errors.Is(err, context.Canceled) {
				t.Fatal(err)
			}
			// Compare a real decoded tile against its trusted pixel hash.
			verifier := candidateReader{service: r.service, scope: r.scope, format: format}
			n := 256 * 256
			if format == "rgba8" {
				n *= 4
			}
			buf := make([]byte, n)
			box := Bounds{X: grid.X, Y: grid.Y, Width: 256, Height: 256}
			if read, err := verifier.read(ctx, b, box, buf); err != nil || read != n || buf[0] != 70 {
				t.Fatal(read, err)
			}
			if _, err := verifier.read(ctx, b, Bounds{Width: 1, Height: 1}, buf); !errors.Is(err, ErrResolutionStale) {
				t.Fatal("wrong tile bounds", err)
			}
			var count int
			if err := r.scope.WithReadSnapshot(ctx, func(tx store.ReadTxAccountScope) error {
				return tx.QueryRow(ctx, "creative_documents", "revision", "id=$2", doc).Scan(&count)
			}); err != nil || count != 1 {
				t.Fatal("verification changed document", count, err)
			}
		})
	}
}
