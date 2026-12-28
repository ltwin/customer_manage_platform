//go:build shootdemo

package creativeagent

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/platform/socialsearch"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// The client supplies handles only. Manual pages are scoped to this account,
// canvas and query. Agent pages additionally require a visible tool record.
type PickerRef struct {
	UsePreview bool   `json:"use_preview,omitempty"`
	Search     string `json:"search_id"`
	Query      string `json:"query"`
	Platform   string `json:"platform"`
	Run        string `json:"run,omitempty"`
	Block      string `json:"block,omitempty"`
	Number     int    `json:"number"`
	ID         string `json:"image_id"`
}

func manualPageKey(canvas string, q socialsearch.Request, id string) string {
	return fmt.Sprintf("manual/%x", sha256.Sum256([]byte(canvas+"\x00"+q.Platform+"\x00"+q.Query+"\x00"+id)))
}
func pickerScope(ctx context.Context, scope store.AccountScope, canvas string) error {
	return scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if err := tx.RequireCreativeMediaRead(ctx); err != nil {
			return err
		}
		ok, err := tx.Exists(ctx, "creative_canvases", "id=$2", canvas)
		if err != nil {
			return err
		}
		if !ok {
			return ErrNotFound
		}
		return nil
	})
}
func (s *Service) pickerPage(ctx context.Context, scope store.AccountScope, canvas string, r PickerRef) (socialsearch.Page, error) {
	empty := socialsearch.Page{}
	if r.Search == "" || len(r.Search) > 80 {
		return empty, ErrNotFound
	}
	if strings.HasPrefix(r.Search, "manual_") {
		if r.Run != "" || r.Block != "" {
			return empty, ErrNotFound
		}
		return loadPage(scope.AccountID(), manualPageKey(canvas, socialsearch.Request{Platform: r.Platform, Query: r.Query}, r.Search))
	}
	ok, err := scope.Exists(ctx, "creative_agent_runs", "id=$2 AND canvas_id=$3", r.Run, canvas)
	if err != nil || !ok {
		return empty, ErrNotFound
	}
	d, err := s.ShootResult(ctx, scope, r.Run, r.Block)
	var answer socialAnswer
	if err != nil || d.ToolKey != searchSocialTool || json.Unmarshal([]byte(d.Result), &answer) != nil || answer.Search != r.Search || answer.Query != r.Query || answer.Platform != r.Platform {
		return empty, ErrNotFound
	}
	return loadPage(scope.AccountID(), answer.Search)
}
func (s *Service) PickerImage(ctx context.Context, scope store.AccountScope, canvas string, r PickerRef) (socialsearch.Candidate, error) {
	var empty socialsearch.Candidate
	if err := pickerScope(ctx, scope, canvas); err != nil {
		return empty, err
	}
	p, err := s.pickerPage(ctx, scope, canvas, r)
	if err != nil || r.Number < 1 || r.Number > len(p.Items) || r.ID == "" || p.Items[r.Number-1].ID != r.ID {
		return empty, ErrNotFound
	}
	return p.Items[r.Number-1], nil
}
func (s *Service) PickerSearch(ctx context.Context, scope store.AccountScope, canvas string, in socialsearch.Request, prev *PickerRef) (any, error) {
	if err := pickerScope(ctx, scope, canvas); err != nil {
		return nil, err
	}
	q, err := in.Normalize()
	if err != nil || q.Cursor != "" || s.social[q.Platform] == nil {
		return nil, socialsearch.ErrQuery
	}
	token := ""
	if prev != nil {
		if prev.Platform != q.Platform || prev.Query != q.Query {
			return nil, socialsearch.ErrQuery
		}
		page, e := s.pickerPage(ctx, scope, canvas, *prev)
		if e != nil || page.Next == "" {
			return nil, ErrNotFound
		}
		token = page.Next
		q.Cursor = prev.Search
	}
	p, err := s.social.Search(ctx, q, token)
	if err != nil {
		return nil, err
	}
	id := "manual_" + uuid.NewString()
	if err = storePage(scope.AccountID(), manualPageKey(canvas, q, id), p); err != nil {
		return nil, err
	}
	return socialMetadata(id, q, p, token), nil
}
