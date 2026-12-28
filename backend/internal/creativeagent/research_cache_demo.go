//go:build shootdemo

package creativeagent

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/platform/socialsearch"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// A bounded, expiring contact sheet for human review. Only the preview,
// never the original download, survives a restart. No automatic refetch.
const sheetLifetime = 8 * time.Hour

var sheetMu sync.Mutex

var sheetDir = "var/v21/contact"

func sheetPath(step, id string) string {
	return filepath.Join(sheetDir, fmt.Sprintf("%x.png", sha256.Sum256([]byte(step+"|"+id))))
}
func cleanSheets() {
	sheetMu.Lock()
	defer sheetMu.Unlock()
	files, _ := os.ReadDir(sheetDir)
	type sheet struct {
		name string
		when time.Time
	}
	var live []sheet
	for _, file := range files {
		if file.IsDir() || filepath.Ext(file.Name()) != ".png" || len(file.Name()) != 68 {
			continue
		}
		info, err := file.Info()
		if err == nil {
			live = append(live, sheet{file.Name(), info.ModTime()})
		}
	}
	sort.Slice(live, func(i, j int) bool { return live[i].when.After(live[j].when) })
	for i, f := range live {
		if i >= 24 || time.Since(f.when) >= sheetLifetime {
			_ = os.Remove(filepath.Join(sheetDir, f.name))
		}
	}
}
func rememberSheet(step, id string, data []byte) {
	if len(data) > 2<<20 || os.MkdirAll(sheetDir, 0700) != nil {
		return
	}
	sheetMu.Lock()
	err := os.WriteFile(sheetPath(step, id), data, 0600)
	sheetMu.Unlock()
	if err == nil {
		cleanSheets()
		time.AfterFunc(sheetLifetime, cleanSheets)
	}
}
func recallSheet(step, id string) []byte {
	sheetMu.Lock()
	defer sheetMu.Unlock()
	path := sheetPath(step, id)
	info, err := os.Stat(path)
	if err != nil || info.Size() > 2<<20 || time.Since(info.ModTime()) >= sheetLifetime {
		return nil
	}
	data, err := os.ReadFile(path)
	if err != nil || fmt.Sprintf("proof:%x", sha256.Sum256(data)) != id {
		return nil
	}
	return data
}
func referenceGroup() string {
	if extensionProofTools[previewWebTool] != "" {
		return "拍摄参考"
	}
	return "造型研究 · 待核"
}

func (s *Service) studyForDisplay(ctx context.Context, scope store.AccountScope, detail BlockDetail) (BlockDetail, error) {
	var proof struct {
		Purpose string         `json:"purpose"`
		Run     string         `json:"search_run"`
		Block   string         `json:"search_block"`
		ID      string         `json:"preview_content_revision_id"`
		Cells   []researchCell `json:"cells"`
		Crop    []int          `json:"crop"`
	}
	if json.Unmarshal([]byte(detail.Result), &proof) != nil || proof.Run == "" || proof.Block == "" {
		return BlockDetail{}, ErrNotFound
	}
	if err := scope.WithTxScope(ctx, func(tx store.TxAccountScope) error { return tx.RequireCreativeMediaRead(ctx) }); err != nil {
		return BlockDetail{}, err
	}
	// Recover titles and public page links from the exact authorised search.
	search, hits, err := s.imageCandidates(ctx, scope, proof.Run, proof.Block)
	if err != nil {
		// Keep the public note attributable after private addresses expire.
		// Never make another network call or mark this as a new visual observation.
		var page socialAnswer
		if search.ToolKey != searchSocialTool || json.Unmarshal([]byte(search.Result), &page) != nil || (page.Platform != socialsearch.XHS && page.Platform != socialsearch.Pinterest) || len(page.Items) != page.Count {
			return BlockDetail{}, ErrNotFound
		}
		for _, row := range page.Items {
			hit := imageSearchHit{Title: row.Title}
			// Only XHS exposes a stable public post ID. Never guess a Pin URL.
			if page.Platform == socialsearch.XHS {
				hit.PageURL = "https://www.xiaohongshu.com/explore/" + row.Post
			}
			hits = append(hits, hit)
		}
	}
	manual := map[string]string{}
	if proof.Purpose == "character" {
		manual, err = manualOriginals(ctx, scope, search.StepID)
		if err != nil {
			return BlockDetail{}, err
		}
	}
	cells := make([]map[string]any, 0, len(proof.Cells))
	for _, cell := range proof.Cells {
		if cell.Number < 1 || cell.Number > len(hits) {
			return BlockDetail{}, ErrNotFound
		}
		item := hits[cell.Number-1]
		page := ""
		if validWebPageURL(item.PageURL) {
			page = item.PageURL
		}
		cells = append(cells, map[string]any{"number": cell.Number, "available": cell.Available && proof.ID != "", "title": item.Title, "page": page, "revision": manual[item.ImageURL]})
	}
	data, err := json.Marshal(map[string]any{"purpose": proof.Purpose, "run": proof.Run, "block": proof.Block, "search": search.StepID, "cells": cells, "crop": proof.Crop, "png": recallSheet(detail.StepID, proof.ID)})
	detail.Result = string(data)
	return detail, err
}

// Manual picks use the search step's timestamp as the frozen command time.
// Only expose mappings from that search on this canvas. The editor checks
// the live revision again, so replacing or undoing a node wins on reload.
func manualOriginals(ctx context.Context, scope store.AccountScope, step string) (map[string]string, error) {
	out := map[string]string{}
	err := scope.WithReadSnapshot(ctx, func(tx store.ReadTxAccountScope) error {
		rows, err := tx.QueryPage(ctx, "creative_operation_receipts", "response",
			`operation_type=$2 AND result_kind='canvas_change' AND retained_until>clock_timestamp()
 AND client_created_at=(SELECT created_at FROM creative_agent_steps WHERE account_id=$1 AND id=$3)
 AND response->>'group_node_id' IN (SELECT id FROM creative_nodes WHERE account_id=$1 AND canvas_id IN
 (SELECT canvas_id FROM creative_agent_runs WHERE account_id=$1 AND id IN
 (SELECT run_id FROM creative_agent_steps WHERE account_id=$1 AND id=$3)))`, []store.OrderBy{{Column: "created_at", Desc: true}}, 32, 0, creativecanvas.PlaceWebImagesOperationKey, step)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var data []byte
			if err = rows.Scan(&data); err != nil {
				return err
			}
			var result creativecanvas.PlaceWebImagesResult
			if json.Unmarshal(data, &result) != nil {
				continue
			}
			for _, item := range result.Items {
				if item.Status == "imported" && out[item.ImageURL] == "" {
					out[item.ImageURL] = item.ContentRevisionID
				}
			}
		}
		return rows.Err()
	})
	return out, err
}
