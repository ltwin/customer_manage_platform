//go:build shootdemo

package creativeagent

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"strings"
	"sync"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/platform/socialsearch"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// The client supplies handles only. Manual pages are scoped to this account,
// canvas and query. Agent pages additionally require a visible tool record.
type PickerRef struct {
	Kind       string `json:"kind,omitempty"`
	Sort       string `json:"sort,omitempty"`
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
	img := p.Items[r.Number-1]
	if img.Preview == "" {
		img.Preview = socialsearch.PublicPreview(img.Original, 960)
	}
	return img, nil
}
func (s *Service) PickerSearch(ctx context.Context, scope store.AccountScope, canvas string, in socialsearch.Request, prev *PickerRef) (any, error) {
	return s.BrowsePage(ctx, scope, canvas, in, prev, uuid.NewString())
}

// Same operation and parameters replay the original private page. Striped
// locking prevents duplicate in-flight requests without serializing browsers.
var browseLocks [64]sync.Mutex

func (s *Service) BrowsePage(ctx context.Context, scope store.AccountScope, canvas string, in socialsearch.Request, prev *PickerRef, operation string) (any, error) {
	return s.BrowseCollection(ctx, scope, canvas, in, prev, operation, 0)
}
func (s *Service) BrowseCollection(ctx context.Context, scope store.AccountScope, canvas string, in socialsearch.Request, prev *PickerRef, operation string, expand int) (any, error) {
	if _, err := uuid.Parse(operation); err != nil {
		return nil, socialsearch.ErrQuery
	}
	if err := pickerScope(ctx, scope, canvas); err != nil {
		return nil, err
	}
	q, err := in.Normalize()
	if err != nil || q.Cursor != "" || s.social[q.Platform] == nil {
		return nil, socialsearch.ErrQuery
	}
	limit := 40
	if expand != 0 {
		if expand != 80 || prev != nil || q.Platform != socialsearch.Pinterest || s.social.Paging()[q.Platform] != "batch" {
			return nil, socialsearch.ErrQuery
		}
		limit = expand
	}
	token := ""
	if prev != nil {
		if prev.Platform != q.Platform || prev.Query != q.Query {
			return nil, socialsearch.ErrQuery
		}
		page, e := s.pickerPage(ctx, scope, canvas, *prev)
		if e != nil || (page.Batch != nil && page.Batch.Page > 0) != (s.social.Paging()[q.Platform] == "metered") || (page.Batch != nil && page.Batch.Page == 0) != (s.social.Paging()[q.Platform] == "batch") || page.Next == "" || (page.Kind != "" && page.Kind != q.Type) || page.Sort != q.Sort {
			return nil, ErrNotFound
		}
		token = page.Next
		q.Cursor = prev.Search
	}
	digest := sha256.Sum256([]byte(strings.Join([]string{scope.AccountID(), canvas, q.Platform, q.Query, q.Type, q.Sort, q.Cursor, operation, s.social.Paging()[q.Platform], fmt.Sprint(limit)}, "\x00")))
	id := fmt.Sprintf("manual_%x", digest[:16])
	lock := &browseLocks[digest[0]%64]
	lock.Lock()
	defer lock.Unlock()
	if p, e := loadPage(scope.AccountID(), manualPageKey(canvas, q, id)); e == nil {
		answer := socialMetadata(id, q, p, token)
		answer.Kind = q.Type
		answer.Sort = q.Sort
		answer.Points = p.Cost
		return answer, nil
	}
	p, err := s.social.SearchWith(ctx, q, token, socialsearch.Operation{Scope: scope.AccountID() + "/" + canvas, ID: operation, Limit: limit, Budget: limit*2000 + 2000})
	if err != nil {
		return nil, err
	}

	if err = storePage(scope.AccountID(), manualPageKey(canvas, q, id), p); err != nil {
		return nil, err
	}
	answer := socialMetadata(id, q, p, token)
	answer.Kind = q.Type
	answer.Sort = q.Sort
	answer.Points = p.Cost
	return answer, nil
}

func (s *Service) PickerBill(ctx context.Context, scope store.AccountScope, canvas string, r PickerRef) (int, error) {
	if e := pickerScope(ctx, scope, canvas); e != nil {
		return 0, e
	}
	page, e := s.pickerPage(ctx, scope, canvas, r)
	if e != nil || page.Batch == nil {
		return 0, ErrNotFound
	}
	if page.Batch.Settled > 0 {
		return page.Batch.Settled, nil
	}
	bill, ok := s.social[r.Platform].(interface {
		Bill(context.Context, string) (int, error)
	})
	if !ok {
		return 0, ErrNotFound
	}
	return bill.Bill(ctx, page.Batch.ID)
}

func (s *Service) StopCollection(ctx context.Context, scope store.AccountScope, canvas, operation string) error {
	if _, err := uuid.Parse(operation); err != nil {
		return socialsearch.ErrQuery
	}
	if e := pickerScope(ctx, scope, canvas); e != nil {
		return e
	}
	target, ok := s.social[socialsearch.Pinterest].(interface {
		Stop(context.Context, string, string) error
	})
	if !ok {
		return ErrNotFound
	}
	return target.Stop(ctx, scope.AccountID()+"/"+canvas, operation)
}
