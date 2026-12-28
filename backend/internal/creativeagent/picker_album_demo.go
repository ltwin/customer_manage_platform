//go:build shootdemo

package creativeagent

import (
	"context"
	"crypto/sha256"
	"fmt"
	"net/url"
	"path"
	"strings"

	"github.com/samson/customer-manage-platform/backend/internal/platform/socialsearch"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// A note lookup is an explicit, billable action on an existing result. No
// arbitrary post id or URL may cross this boundary from the browser.
func (s *Service) PickerAlbum(ctx context.Context, scope store.AccountScope, canvas string, r PickerRef) (any, error) {
	provider, ok := s.social[socialsearch.XHS].(interface {
		Album(context.Context, string) (socialsearch.Page, error)
	})
	if !ok || r.Platform != socialsearch.XHS {
		return nil, socialsearch.ErrQuery
	}
	if err := pickerScope(ctx, scope, canvas); err != nil {
		return nil, err
	}
	original, err := s.pickerPage(ctx, scope, canvas, r)
	if err != nil || (original.Kind != "" && original.Kind != "image") || r.Number < 1 || r.Number > len(original.Items) || r.ID == "" || original.Items[r.Number-1].ID != r.ID {
		return nil, ErrNotFound
	}
	post := original.Items[r.Number-1].Post
	q := socialsearch.Request{Platform: r.Platform, Query: r.Query}
	digest := sha256.Sum256([]byte("album/" + post))
	id := fmt.Sprintf("manual_%x", digest[:16])
	account := scope.AccountID()
	key := manualPageKey(canvas, q, id)
	lock := &browseLocks[digest[0]%64]
	lock.Lock()
	defer lock.Unlock()
	page, err := loadPage(account, key)
	if err != nil {
		// Across related keywords reuse the same private response in this canvas.
		shared := manualPageKey(canvas, socialsearch.Request{Platform: r.Platform}, id)
		page, err = loadPage(account, shared)
		if err != nil {
			page, err = provider.Album(ctx, post)
			if err != nil {
				return nil, err
			}
			if err = storePage(account, shared, page); err != nil {
				return nil, err
			}
		}
		// Keep an already selected search hit checked when opening the album.
		ids := map[string]string{}
		for _, it := range original.Items {
			if it.Post == post {
				if key := photoKey(it.Original); key != "" {
					ids[key] = it.ID
				}
			}
		}
		for i, it := range page.Items {
			if it.Post != post {
				return nil, socialsearch.ErrRemote
			}
			if match := ids[photoKey(it.Original)]; match != "" {
				page.Items[i].ID = match
			}
		}
		if err = storePage(account, key, page); err != nil {
			return nil, err
		}
	}
	answer := socialMetadata(id, q, page, "")
	answer.Kind = "album"
	answer.Points = page.Cost
	return answer, nil
}

func photoKey(raw string) string {
	u, e := url.Parse(raw)
	if e != nil || u.Path == "" {
		return ""
	}
	key, _, _ := strings.Cut(path.Base(u.Path), "!")
	return key
}
