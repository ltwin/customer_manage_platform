package creativecanvas_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"io"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
	"github.com/samson/customer-manage-platform/backend/internal/platform/versionedfs"
)

type stubCanvasWebOpener map[string][]byte

func (m stubCanvasWebOpener) Open(_ context.Context, rawURL string) (io.ReadCloser, error) {
	body, ok := m[rawURL]
	if !ok {
		return nil, &creativemedia.WebImageError{Reason: creativemedia.WebImageReasonHTTPStatus, StatusCode: 404}
	}
	return io.NopCloser(bytes.NewReader(body)), nil
}

func newTestMediaService(t *testing.T) *creativemedia.Service {
	t.Helper()
	key := bytes.Repeat([]byte{9}, 32)
	signer, err := creativemedia.NewPartSigner(key, "http://localhost/part")
	if err != nil {
		t.Fatal(err)
	}
	adapter, err := versionedfs.NewLocal(filepath.Join(t.TempDir(), "media"), signer)
	if err != nil {
		t.Fatal(err)
	}
	cfg := creativemedia.DefaultConfig()
	svc, err := creativemedia.NewService(cfg, adapter, creativemedia.NewVerifier(cfg), key, "/api/v1/creative/media")
	if err != nil {
		t.Fatal(err)
	}
	return svc
}

func testImagePNG(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := range h {
		for x := range w {
			img.Set(x, y, color.RGBA{R: 50, G: 110, B: 200, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func testImageJPEG(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := range h {
		for x := range w {
			img.Set(x, y, color.RGBA{R: 220, G: 150, B: 60, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: 85}); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestPlaceWebImagesPartialSuccessReplayUndoGCRedo(t *testing.T) {
	db, a, _ := setup(t)
	media := newTestMediaService(t)
	p := project(t, a)

	url0 := "https://img.example.com/furina-full.png?token=secret0#top"
	page0 := "https://wiki.example.com/furina?utm=1#gallery"
	url1 := "http://192.168.1.10/private.png?k=v"
	url2 := "https://img.example.com/furina-side.jpg?sig=secret2"

	opener := stubCanvasWebOpener{
		url0: testImagePNG(t, 400, 600),
		url2: testImageJPEG(t, 800, 400),
	}
	prep0, err := media.PrepareWebImage(t.Context(), a, "run-1/step-1/0", url0, page0, opener, nil)
	if err != nil {
		t.Fatal(err)
	}
	prep2, err := media.PrepareWebImage(t.Context(), a, "run-1/step-1/2", url2, "", opener, nil)
	if err != nil {
		t.Fatal(err)
	}

	groupID := "cwnode_" + uuid.NewString()
	node0 := "cwnode_" + uuid.NewString()
	node1 := "cwnode_" + uuid.NewString()
	node2 := "cwnode_" + uuid.NewString()
	payload := creativecanvas.PlaceWebImagesCommandPayload{
		CanvasID:    p.CanvasID,
		GroupNodeID: groupID,
		GroupTitle:  "芙宁娜 · 网页参考",
		StepID:      "ccst_" + uuid.NewString(),
		Items: []creativecanvas.FrozenWebImageSpec{
			{Index: 0, ImageURL: url0, PageURL: page0, Title: "芙宁娜立绘", NodeID: node0},
			{Index: 1, ImageURL: url1, PageURL: "https://wiki.example.com/private", Title: "私网图", NodeID: node1},
			{Index: 2, ImageURL: url2, Title: "", NodeID: node2},
		},
	}
	rawPayload, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	frozenCmd := creativeops.Command{
		OperationID: uuid.NewString(),
		CreatedAt:   time.Now().UTC(),
		Payload:     rawPayload,
	}

	commitCalls := 0
	outcome := creativecanvas.PlaceWebImagesRunOutcome{
		Commits: map[int]creativecanvas.WebImageCommitFunc{
			0: func(ctx context.Context, tx store.TxAccountScope, retain func(creativecontent.Revision) error) (creativecontent.Revision, error) {
				commitCalls++
				return media.CommitWebImageInTx(ctx, tx, prep0, creativecontent.RightsDeclarationInput{}, retain)
			},
			2: func(ctx context.Context, tx store.TxAccountScope, retain func(creativecontent.Revision) error) (creativecontent.Revision, error) {
				commitCalls++
				return media.CommitWebImageInTx(ctx, tx, prep2, creativecontent.RightsDeclarationInput{}, retain)
			},
		},
		Failures: map[int]string{
			1: creativemedia.WebImageReasonRefusedAddress,
		},
	}

	receipt, err := creativecanvas.PlaceWebImages(t.Context(), a, frozenCmd, outcome)
	if err != nil {
		t.Fatalf("PlaceWebImages: %v", err)
	}
	if commitCalls != 2 {
		t.Fatalf("expected 2 commit callbacks, got %d", commitCalls)
	}
	var res creativecanvas.PlaceWebImagesResult
	if err := json.Unmarshal(receipt.Outcome.Response, &res); err != nil {
		t.Fatal(err)
	}
	if res.ImportedCount != 2 || res.GroupNodeID != groupID || res.ChangeID == "" || len(res.Items) != 3 {
		t.Fatalf("unexpected result: %+v", res)
	}
	if res.Items[0].Status != "imported" || res.Items[0].NodeID != node0 || res.Items[0].ImageURL != "https://img.example.com/furina-full.png" || res.Items[0].PageURL != "https://wiki.example.com/furina" || res.Items[0].Width != 400 || res.Items[0].Height != 600 || res.Items[0].ContentRevisionID == "" {
		t.Fatalf("item[0] = %+v", res.Items[0])
	}
	if res.Items[1].Status != "failed" || res.Items[1].Reason != creativemedia.WebImageReasonRefusedAddress || res.Items[1].ImageURL != "http://192.168.1.10/private.png" || res.Items[1].PageURL != "" || res.Items[1].NodeID != "" {
		t.Fatalf("item[1] = %+v", res.Items[1])
	}
	if res.Items[2].Status != "imported" || res.Items[2].NodeID != node2 || res.Items[2].ImageURL != "https://img.example.com/furina-side.jpg" || res.Items[2].PageURL != "" || res.Items[2].Width != 800 || res.Items[2].Height != 400 || res.Items[2].ContentRevisionID == "" {
		t.Fatalf("item[2] = %+v", res.Items[2])
	}
	if strings.Contains(string(receipt.Outcome.Response), "secret") || strings.Contains(string(receipt.Outcome.Response), "utm=") {
		t.Fatalf("receipt leaked query strings: %s", string(receipt.Outcome.Response))
	}

	// Verify canvas graph structure, fitMediaSize, and web_import versions.
	canvas, err := creativecanvas.GetCanvas(t.Context(), a, p.CanvasID)
	if err != nil {
		t.Fatal(err)
	}
	if len(canvas.Nodes) != 3 {
		t.Fatalf("expected 1 group + 2 image nodes, got %d", len(canvas.Nodes))
	}
	byID := map[string]creativecanvas.Node{}
	for _, n := range canvas.Nodes {
		byID[n.ID] = n
	}
	g := byID[groupID]
	n0 := byID[node0]
	n2 := byID[node2]
	if g.TypeKey != "core.group" || g.Title != "芙宁娜 · 网页参考" {
		t.Fatalf("group node = %+v", g)
	}
	if n0.TypeKey != "core.image" || n0.ParentID == nil || *n0.ParentID != groupID || n0.Title != "芙宁娜立绘" || n0.Width != 300 || n0.Height != 450 {
		t.Fatalf("node0 = %+v", n0)
	}
	if n2.TypeKey != "core.image" || n2.ParentID == nil || *n2.ParentID != groupID || n2.Title != "网页图片" || n2.Width != 300 || n2.Height != 150 || n2.X <= n0.X+n0.Width {
		t.Fatalf("node2 = %+v", n2)
	}
	vers0, err := creativecanvas.ListNodeVersions(t.Context(), a, p.CanvasID, node0)
	if err != nil || len(vers0.Items) != 1 || vers0.Items[0].Origin != "web_import" || vers0.Items[0].ContentRevisionID != res.Items[0].ContentRevisionID {
		t.Fatalf("versions0 = %+v err=%v", vers0, err)
	}

	// Fault-recovery replay with empty RunOutcome returns the exact first authoritative receipt.
	replay, err := creativecanvas.PlaceWebImages(t.Context(), a, frozenCmd, creativecanvas.PlaceWebImagesRunOutcome{})
	if err != nil {
		t.Fatalf("replay PlaceWebImages: %v", err)
	}
	var replayRes creativecanvas.PlaceWebImagesResult
	if err := json.Unmarshal(replay.Outcome.Response, &replayRes); err != nil {
		t.Fatalf("unmarshal replay response: %v", err)
	}
	if !reflect.DeepEqual(replayRes, res) {
		t.Fatalf("replay result differed:\ngot:  %+v\nwant: %+v", replayRes, res)
	}
	if commitCalls != 2 {
		t.Fatalf("replay re-invoked commits: %d", commitCalls)
	}

	// Single-step Undo removes group + both images.
	undoReceipt, err := creativecanvas.Undo(t.Context(), a, command(t, creativecanvas.UndoInput{
		CanvasID: p.CanvasID,
		ChangeID: res.ChangeID,
		ReadSet:  creativecanvas.ReadSetFor(canvas),
	}))
	if err != nil {
		t.Fatalf("Undo: %v", err)
	}
	var undoRes creativecanvas.ChangeResult
	if err := json.Unmarshal(undoReceipt.Outcome.Response, &undoRes); err != nil {
		t.Fatal(err)
	}
	afterUndo, err := creativecanvas.GetCanvas(t.Context(), a, p.CanvasID)
	if err != nil {
		t.Fatal(err)
	}
	if len(afterUndo.Nodes) != 0 {
		t.Fatalf("expected 0 nodes after undo, got %d", len(afterUndo.Nodes))
	}

	// Run GC (delete mode): revisions MUST survive via creative_change_content_refs.
	gcReport, err := media.CollectGarbage(t.Context(), a, creativemedia.GCDelete)
	if err != nil {
		t.Fatalf("CollectGarbage: %v", err)
	}
	if gcReport.UnheldRevisions != 0 || gcReport.ReclaimableBlobs != 0 {
		t.Fatalf("GC reclaimed undo-held web imports: %+v", gcReport)
	}

	// Single-step Redo restores the exact same group, nodes, and content_revision_ids.
	if _, err := creativecanvas.Redo(t.Context(), a, command(t, creativecanvas.UndoInput{
		CanvasID: p.CanvasID,
		ChangeID: undoRes.ChangeID,
		ReadSet:  creativecanvas.ReadSetFor(afterUndo),
	})); err != nil {
		t.Fatalf("Redo after GC: %v", err)
	}
	afterRedo, err := creativecanvas.GetCanvas(t.Context(), a, p.CanvasID)
	if err != nil {
		t.Fatal(err)
	}
	if len(afterRedo.Nodes) != 3 {
		t.Fatalf("expected 3 nodes after redo, got %d", len(afterRedo.Nodes))
	}
	redoByID := map[string]creativecanvas.Node{}
	for _, n := range afterRedo.Nodes {
		redoByID[n.ID] = n
	}
	if redoByID[node0].ContentRevisionID == nil || *redoByID[node0].ContentRevisionID != res.Items[0].ContentRevisionID ||
		redoByID[node2].ContentRevisionID == nil || *redoByID[node2].ContentRevisionID != res.Items[2].ContentRevisionID {
		t.Fatalf("redo did not restore exact content revisions: %+v %+v", redoByID[node0], redoByID[node2])
	}

	// Verify only 1 creative_changes row was created by PlaceWebImages (plus 1 undo + 1 redo = 3 total).
	var changeCount int
	if err := db.QueryRow(`SELECT count(*) FROM creative_changes WHERE account_id='canvas-a' AND canvas_id=$1`, p.CanvasID).Scan(&changeCount); err != nil {
		t.Fatal(err)
	}
	if changeCount != 3 {
		t.Fatalf("expected 3 changes (import, undo, redo), got %d", changeCount)
	}
}

func TestPlaceWebImagesGuardRollbackArchivedAndCrossAccount(t *testing.T) {
	db, a, b := setup(t)
	media := newTestMediaService(t)
	pa := project(t, a)
	pb := project(t, b)

	url0 := "https://img.example.com/0.png"
	url1 := "https://img.example.com/1.png"
	opener := stubCanvasWebOpener{
		url0: testImagePNG(t, 200, 200),
		url1: testImagePNG(t, 200, 200),
	}
	prepA0, err := media.PrepareWebImage(t.Context(), a, "run-g/step-1/0", url0, "", opener, nil)
	if err != nil {
		t.Fatal(err)
	}

	makeCmd := func(canvasID string, items []creativecanvas.FrozenWebImageSpec) creativeops.Command {
		raw, err := json.Marshal(creativecanvas.PlaceWebImagesCommandPayload{
			CanvasID:    canvasID,
			GroupNodeID: "cwnode_" + uuid.NewString(),
			GroupTitle:  "参考",
			StepID:      "ccst_" + uuid.NewString(),
			Items:       items,
		})
		if err != nil {
			t.Fatal(err)
		}
		return creativeops.Command{OperationID: uuid.NewString(), CreatedAt: time.Now().UTC(), Payload: raw}
	}

	// 1. Guard failure blocks placement before commits execute.
	guardErr := errors.New("stale execution epoch")
	guardCmd := makeCmd(pa.CanvasID, []creativecanvas.FrozenWebImageSpec{{Index: 0, ImageURL: url0, NodeID: "cwnode_" + uuid.NewString()}})
	guardCmd.Guard = func(context.Context, store.TxAccountScope, string, creativeops.Command) error {
		return guardErr
	}
	called := false
	_, err = creativecanvas.PlaceWebImages(t.Context(), a, guardCmd, creativecanvas.PlaceWebImagesRunOutcome{
		Commits: map[int]creativecanvas.WebImageCommitFunc{
			0: func(ctx context.Context, tx store.TxAccountScope, retain func(creativecontent.Revision) error) (creativecontent.Revision, error) {
				called = true
				return media.CommitWebImageInTx(ctx, tx, prepA0, creativecontent.RightsDeclarationInput{}, retain)
			},
		},
	})
	if !errors.Is(err, guardErr) || called {
		t.Fatalf("guard failure: err=%v called=%v", err, called)
	}

	// 2. Mid-batch commit failure rolls back item 0 atomically (stays stored, zero canvas nodes).
	boom := errors.New("injected commit failure")
	rollbackCmd := makeCmd(pa.CanvasID, []creativecanvas.FrozenWebImageSpec{
		{Index: 0, ImageURL: url0, NodeID: "cwnode_" + uuid.NewString()},
		{Index: 1, ImageURL: url1, NodeID: "cwnode_" + uuid.NewString()},
	})
	_, err = creativecanvas.PlaceWebImages(t.Context(), a, rollbackCmd, creativecanvas.PlaceWebImagesRunOutcome{
		Commits: map[int]creativecanvas.WebImageCommitFunc{
			0: func(ctx context.Context, tx store.TxAccountScope, retain func(creativecontent.Revision) error) (creativecontent.Revision, error) {
				return media.CommitWebImageInTx(ctx, tx, prepA0, creativecontent.RightsDeclarationInput{}, retain)
			},
			1: func(context.Context, store.TxAccountScope, func(creativecontent.Revision) error) (creativecontent.Revision, error) {
				return creativecontent.Revision{}, boom
			},
		},
	})
	if !errors.Is(err, boom) {
		t.Fatalf("rollback err=%v, want boom", err)
	}
	var importState string
	if err := db.QueryRow(`SELECT state FROM creative_generation_imports WHERE account_id='canvas-a'`).Scan(&importState); err != nil {
		t.Fatal(err)
	}
	if importState != "stored" {
		t.Fatalf("expected rolled-back import to remain stored, got %q", importState)
	}
	cA, err := creativecanvas.GetCanvas(t.Context(), a, pa.CanvasID)
	if err != nil || len(cA.Nodes) != 0 {
		t.Fatalf("canvas A after rollback: nodes=%d err=%v", len(cA.Nodes), err)
	}

	// 3. Cross-account isolation:
	// 3a. Account B cannot place onto Account A's canvas.
	crossCanvasCmd := makeCmd(pa.CanvasID, []creativecanvas.FrozenWebImageSpec{{Index: 0, ImageURL: url0, NodeID: "cwnode_" + uuid.NewString()}})
	_, err = creativecanvas.PlaceWebImages(t.Context(), b, crossCanvasCmd, creativecanvas.PlaceWebImagesRunOutcome{
		Commits: map[int]creativecanvas.WebImageCommitFunc{
			0: func(ctx context.Context, tx store.TxAccountScope, retain func(creativecontent.Revision) error) (creativecontent.Revision, error) {
				return media.CommitWebImageInTx(ctx, tx, prepA0, creativecontent.RightsDeclarationInput{}, retain)
			},
		},
	})
	if !errors.Is(err, creativecanvas.ErrNotFound) {
		t.Fatalf("cross-account canvas err=%v, want ErrNotFound", err)
	}

	// 3b. Account B cannot commit Account A's PreparedWebImage onto Account B's canvas.
	crossHandleCmd := makeCmd(pb.CanvasID, []creativecanvas.FrozenWebImageSpec{{Index: 0, ImageURL: url0, NodeID: "cwnode_" + uuid.NewString()}})
	_, err = creativecanvas.PlaceWebImages(t.Context(), b, crossHandleCmd, creativecanvas.PlaceWebImagesRunOutcome{
		Commits: map[int]creativecanvas.WebImageCommitFunc{
			0: func(ctx context.Context, tx store.TxAccountScope, retain func(creativecontent.Revision) error) (creativecontent.Revision, error) {
				return media.CommitWebImageInTx(ctx, tx, prepA0, creativecontent.RightsDeclarationInput{}, retain)
			},
		},
	})
	if !errors.Is(err, creativemedia.ErrState) {
		t.Fatalf("cross-account handle err=%v, want ErrState", err)
	}
	cB, err := creativecanvas.GetCanvas(t.Context(), b, pb.CanvasID)
	if err != nil || len(cB.Nodes) != 0 {
		t.Fatalf("canvas B after cross-account rejection: nodes=%d err=%v", len(cB.Nodes), err)
	}

	// 4. Archived project refuses placement.
	if _, err := creativecanvas.ArchiveProject(t.Context(), a, command(t, creativecanvas.ProjectStateInput{
		ProjectID:        pa.ProjectID,
		ExpectedRevision: 1,
	})); err != nil {
		t.Fatal(err)
	}
	archivedCmd := makeCmd(pa.CanvasID, []creativecanvas.FrozenWebImageSpec{{Index: 0, ImageURL: url0, NodeID: "cwnode_" + uuid.NewString()}})
	_, err = creativecanvas.PlaceWebImages(t.Context(), a, archivedCmd, creativecanvas.PlaceWebImagesRunOutcome{
		Commits: map[int]creativecanvas.WebImageCommitFunc{
			0: func(ctx context.Context, tx store.TxAccountScope, retain func(creativecontent.Revision) error) (creativecontent.Revision, error) {
				return media.CommitWebImageInTx(ctx, tx, prepA0, creativecontent.RightsDeclarationInput{}, retain)
			},
		},
	})
	if !errors.Is(err, creativecanvas.ErrArchived) {
		t.Fatalf("archived project err=%v, want ErrArchived", err)
	}
}

func TestCheckPlaceWebImagesReceiptBudgetPure(t *testing.T) {
	cjkPath := strings.Repeat("芙", 1000)
	items := make([]creativecanvas.FrozenWebImageSpec, 8)
	for i := range 8 {
		items[i] = creativecanvas.FrozenWebImageSpec{
			Index:    i,
			ImageURL: "https://cdn.example.com/" + cjkPath + "/" + string(rune('a'+i)) + ".png?token=secret",
			PageURL:  "https://wiki.example.com/" + cjkPath + "/" + string(rune('a'+i)) + "?utm=1",
			Title:    "超长中文路径测试",
			NodeID:   "cwnode_" + uuid.NewString(),
		}
	}
	payload := creativecanvas.PlaceWebImagesCommandPayload{
		CanvasID:    "cccv_" + uuid.NewString(),
		GroupNodeID: "cwnode_" + uuid.NewString(),
		GroupTitle:  "网页参考图",
		StepID:      "ccst_" + uuid.NewString(),
		Items:       items,
	}
	if err := creativecanvas.CheckPlaceWebImagesReceiptBudget(payload); err != nil {
		t.Fatalf("CheckPlaceWebImagesReceiptBudget failed for 8 long CJK URLs: %v", err)
	}

	bad := payload
	bad.Items = nil
	if err := creativecanvas.CheckPlaceWebImagesReceiptBudget(bad); !errors.Is(err, creativeops.ErrValidation) {
		t.Fatalf("empty items err=%v, want ErrValidation", err)
	}
}

func TestPlaceWebImagesEightLongCJKPageURLsAndMalformedCredentialURL(t *testing.T) {
	_, a, _ := setup(t)
	media := newTestMediaService(t)
	p := project(t, a)

	cjkPath := strings.Repeat("芙", 1000)
	imgBytes := testImagePNG(t, 128, 128)
	opener := stubCanvasWebOpener{}
	items := make([]creativecanvas.FrozenWebImageSpec, 8)
	preps := make([]creativemedia.PreparedWebImage, 8)
	for i := range 8 {
		imgURL := "https://cdn.example.com/img-" + string(rune('0'+i)) + ".png?sig=secret"
		pageURL := "https://wiki.example.com/" + cjkPath + "/" + string(rune('0'+i)) + "?utm=track"
		opener[imgURL] = imgBytes
		prep, err := media.PrepareWebImage(t.Context(), a, "run-cjk/step-1/"+string(rune('0'+i)), imgURL, pageURL, opener, nil)
		if err != nil {
			t.Fatal(err)
		}
		preps[i] = prep
		items[i] = creativecanvas.FrozenWebImageSpec{
			Index:    i,
			ImageURL: imgURL,
			PageURL:  pageURL,
			Title:    "立绘",
			NodeID:   "cwnode_" + uuid.NewString(),
		}
	}

	payload := creativecanvas.PlaceWebImagesCommandPayload{
		CanvasID:    p.CanvasID,
		GroupNodeID: "cwnode_" + uuid.NewString(),
		GroupTitle:  "超长来源页批次",
		StepID:      "ccst_" + uuid.NewString(),
		Items:       items,
	}
	if err := creativecanvas.CheckPlaceWebImagesReceiptBudget(payload); err != nil {
		t.Fatalf("CheckPlaceWebImagesReceiptBudget: %v", err)
	}
	rawPayload, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	commits := make(map[int]creativecanvas.WebImageCommitFunc, 8)
	for i := range 8 {
		prep := preps[i]
		commits[i] = func(ctx context.Context, tx store.TxAccountScope, retain func(creativecontent.Revision) error) (creativecontent.Revision, error) {
			return media.CommitWebImageInTx(ctx, tx, prep, creativecontent.RightsDeclarationInput{}, retain)
		}
	}
	receipt, err := creativecanvas.PlaceWebImages(t.Context(), a, creativeops.Command{
		OperationID: uuid.NewString(),
		CreatedAt:   time.Now().UTC(),
		Payload:     rawPayload,
	}, creativecanvas.PlaceWebImagesRunOutcome{Commits: commits})
	if err != nil {
		t.Fatalf("PlaceWebImages 8 long CJK URLs failed: %v", err)
	}
	if len(receipt.Outcome.Response) >= 64<<10 {
		t.Fatalf("receipt size %d >= 64 KiB", len(receipt.Outcome.Response))
	}
	var res creativecanvas.PlaceWebImagesResult
	if err := json.Unmarshal(receipt.Outcome.Response, &res); err != nil {
		t.Fatal(err)
	}
	if res.ImportedCount != 8 || len(res.Items) != 8 {
		t.Fatalf("unexpected count: imported=%d len=%d", res.ImportedCount, len(res.Items))
	}
	for i, it := range res.Items {
		if it.Status != "imported" || it.NodeID != items[i].NodeID || it.ContentRevisionID == "" {
			t.Fatalf("item[%d] lost identity: %+v", i, it)
		}
		if len(it.PageURL) > creativecanvas.WebImportDisplayURLMaxBytes || !utf8.ValidString(it.PageURL) {
			t.Fatalf("item[%d] page_url invalid/unbounded: len=%d", i, len(it.PageURL))
		}
		if strings.HasSuffix(it.PageURL, "%") || (len(it.PageURL) >= 2 && it.PageURL[len(it.PageURL)-2] == '%') {
			t.Fatalf("item[%d] page_url split percent-escape: %q", i, it.PageURL)
		}
	}

	// Malformed URL with credentials in a failed item collapses to [invalid_url] with zero credential echo.
	prepOK, err := media.PrepareWebImage(t.Context(), a, "run-mal/step-1/0", "https://cdn.example.com/img-0.png?sig=secret", "", opener, nil)
	if err != nil {
		t.Fatal(err)
	}
	malPayload := creativecanvas.PlaceWebImagesCommandPayload{
		CanvasID:    p.CanvasID,
		GroupNodeID: "cwnode_" + uuid.NewString(),
		GroupTitle:  "脱敏校验",
		StepID:      "ccst_" + uuid.NewString(),
		Items: []creativecanvas.FrozenWebImageSpec{
			{Index: 0, ImageURL: "https://cdn.example.com/img-0.png?sig=secret", NodeID: "cwnode_" + uuid.NewString()},
			{Index: 1, ImageURL: "https://alice:secret@img.example.com/%zz?k=v", NodeID: "cwnode_" + uuid.NewString()},
		},
	}
	rawMal, err := json.Marshal(malPayload)
	if err != nil {
		t.Fatal(err)
	}
	malReceipt, err := creativecanvas.PlaceWebImages(t.Context(), a, creativeops.Command{
		OperationID: uuid.NewString(),
		CreatedAt:   time.Now().UTC(),
		Payload:     rawMal,
	}, creativecanvas.PlaceWebImagesRunOutcome{
		Commits: map[int]creativecanvas.WebImageCommitFunc{
			0: func(ctx context.Context, tx store.TxAccountScope, retain func(creativecontent.Revision) error) (creativecontent.Revision, error) {
				return media.CommitWebImageInTx(ctx, tx, prepOK, creativecontent.RightsDeclarationInput{}, retain)
			},
		},
		Failures: map[int]string{1: creativemedia.WebImageReasonUnsupportedURL},
	})
	if err != nil {
		t.Fatalf("PlaceWebImages malformed URL batch failed: %v", err)
	}
	var malRes creativecanvas.PlaceWebImagesResult
	if err := json.Unmarshal(malReceipt.Outcome.Response, &malRes); err != nil {
		t.Fatal(err)
	}
	if malRes.Items[1].ImageURL != creativecontent.WebURLInvalidPlaceholder {
		t.Fatalf("malformed failed item image_url = %q, want %q", malRes.Items[1].ImageURL, creativecontent.WebURLInvalidPlaceholder)
	}
	if strings.Contains(string(malReceipt.Outcome.Response), "alice") || strings.Contains(string(malReceipt.Outcome.Response), "secret") {
		t.Fatalf("receipt echoed credentials from malformed URL: %s", string(malReceipt.Outcome.Response))
	}
}
