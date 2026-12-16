package creativemedia_test

import (
	"bytes"
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativelibrary"
	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func hdriInput(name, mime string, size int) creativemedia.CreateUploadInput {
	return creativemedia.CreateUploadInput{FileName: name, Kind: "hdri", Mime: mime, Size: int64(size), Rights: rights(), Target: creativemedia.Target{Kind: "asset", Asset: &creativemedia.AssetTarget{Title: name}}}
}

func TestHDRIUpload(t *testing.T) {
	f := setup(t)
	for _, tc := range []struct{ file, mime, source string }{
		{"half3.exr", "image/x-exr", "metadata"}, {"flat.hdr", "image/vnd.radiance", "assumed"}, {"rle.hdr", "image/vnd.radiance", "declared"},
	} {
		t.Run(tc.source, func(t *testing.T) {
			raw, err := os.ReadFile("hdr/testdata/" + tc.file)
			if err != nil {
				t.Fatal(err)
			}
			input := hdriInput(tc.file, tc.mime, len(raw))
			if tc.source == "declared" {
				space := "linear_srgb"
				input.InputSpace = &space
			}
			up := f.uploadInput(t, f.a, input, raw)
			if up.State != "ready" || up.Publication == nil || up.Publication.Kind != "asset" {
				t.Fatalf("%+v", up)
			}
			var id string
			if err := f.db.QueryRow("SELECT content_revision_id FROM creative_assets WHERE id=$1 AND account_id=$2 AND kind='hdri'", up.Publication.ID, f.a.AccountID()).Scan(&id); err != nil {
				t.Fatal(err)
			}
			page, err := creativelibrary.DiscoverAssets(t.Context(), f.a, creativelibrary.Search{Kind: "hdri", Limit: 10}, 65536)
			if err != nil || !bytes.Contains(page, []byte(id)) || !bytes.Contains(page, []byte(`"space_source":"`+tc.source+`"`)) || !bytes.Contains(page, []byte(`"sky":`)) {
				t.Fatalf("HDRI discovery: %s %v", page, err)
			}
			if _, err := f.svc.IssueTicket(t.Context(), f.b, creativemedia.TicketInput{ContentRevisionID: id, Role: "original", Purpose: "display"}); err == nil {
				t.Fatal("another account obtained the original")
			}
			img, err := f.svc.AgentImage(t.Context(), f.a, id, 1<<20)
			if err != nil || img.MIME != "image/png" {
				t.Fatalf("agent preview: %+v %v", img, err)
			}
			var r creativecontent.Revision
			err = f.a.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
				var err error
				r, err = creativecontent.RequireUsable(t.Context(), tx, id, "display")
				return err
			})
			if err != nil {
				t.Fatal(err)
			}
			p := r.Payload.HDRI
			if r.Kind != "hdri" || len(r.Media) != 2 || p == nil || p.SHA256 != fmt.Sprintf("%x", sha256.Sum256(raw)) || p.SpaceSource != tc.source || p.InputSpace != "linear_srgb" || p.ByteSize != int64(len(raw)) {
				t.Fatalf("%+v %+v", r, p)
			}
			for _, role := range []string{"original", "display"} {
				ticket, err := f.svc.IssueTicket(t.Context(), f.a, creativemedia.TicketInput{ContentRevisionID: id, Role: role, Purpose: "display"})
				if err != nil || role == "original" && ticket.Mime != tc.mime || role == "display" && ticket.Mime != "image/png" {
					t.Fatalf("%s: %+v %v", role, ticket, err)
				}
			}
			var count int
			if err := f.db.QueryRow("SELECT count(*) FROM creative_blobs WHERE account_id=$1 AND codec_metadata->>'recipe'='hdri-display-v1' AND width=512 AND height=256 AND state='ready'", f.a.AccountID()).Scan(&count); err != nil || count != 1 {
				t.Fatal(count, err)
			}
			if _, err := f.db.Exec("DELETE FROM creative_assets WHERE id=$1 AND account_id=$2", up.Publication.ID, f.a.AccountID()); err != nil {
				t.Fatal(err)
			}
			if gc := f.collect(t, creativemedia.GCDelete); gc.UnheldRevisions != 1 || gc.ReclaimableBlobs != 2 {
				t.Fatal(gc)
			}
		})
	}
}
func TestHDRIUploadRefusal(t *testing.T) {
	f := setup(t)
	for _, tc := range []struct {
		name   string
		change func(*creativemedia.CreateUploadInput)
		want   error
	}{
		{"staged", func(i *creativemedia.CreateUploadInput) { i.Target = creativemedia.Target{Kind: "staged"} }, creativeops.ErrValidation},
		{"space", func(i *creativemedia.CreateUploadInput) { s := "acescg"; i.InputSpace = &s }, creativeops.ErrValidation},
		{"other", func(i *creativemedia.CreateUploadInput) {
			s := "linear_srgb"
			i.Kind = "image"
			i.Mime = "image/png"
			i.InputSpace = &s
		}, creativeops.ErrValidation},
		{"size", func(i *creativemedia.CreateUploadInput) { i.Size = 64<<20 + 1 }, creativemedia.ErrSizeLimit},
		{"mime", func(i *creativemedia.CreateUploadInput) { i.Mime = "image/jpeg" }, creativemedia.ErrUnsupported},
	} {
		input := hdriInput("test.hdr", "image/vnd.radiance", 123)
		tc.change(&input)
		if _, err := f.svc.CreateUpload(t.Context(), f.a, command(t, input)); !errors.Is(err, tc.want) {
			t.Errorf("%s: %v", tc.name, err)
		}
	}
	raw, err := os.ReadFile("hdr/testdata/half3.exr")
	if err != nil {
		t.Fatal(err)
	}
	piz := bytes.Clone(raw)
	piz[bytes.Index(raw, []byte("compression\x00compression\x00"))+len("compression\x00compression\x00")+4] = 4
	for _, b := range [][]byte{sample(t, "sample.png"), piz, raw[:len(raw)-1]} {
		up := f.uploadInput(t, f.a, hdriInput("bad.exr", "image/x-exr", len(b)), b)
		if up.State != "failed" || up.Publication != nil || up.ErrorCode == "" {
			t.Fatalf("%+v", up)
		}
	}
	if f.storedBytes(t, f.a.AccountID()) != 0 {
		t.Fatal("rejected upload booked quota")
	}
}
