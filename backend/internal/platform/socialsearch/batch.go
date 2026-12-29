package socialsearch

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

var (
	ErrUnknownCharge = errors.New("submission not confirmed")
	ErrCollecting    = errors.New("collection pending")
	ErrStopped       = errors.New("collection stopped")
)

// These values originate on the server. Amounts are integer microdollars.
type Operation struct {
	Scope, ID     string
	Limit, Budget int
}
type BatchInfo struct {
	Page      int    `json:"page,omitempty"`
	Delivered int    `json:"delivered,omitempty"`
	Reason    string `json:"reason,omitempty"`
	ID        string `json:"id"`
	Limit     int    `json:"limit"`
	Total     int    `json:"total"`
	Seen      int    `json:"seen"`
	Estimate  int    `json:"estimate"`
	Reserved  int    `json:"reserved"`
	Settled   int    `json:"settled,omitempty"`
	Partial   bool   `json:"partial,omitempty"`
}
type receipt struct {
	Native *nativeCursor `json:",omitempty"`
	BatchInfo
	Fingerprint          string
	Run                  string
	Status               string
	Created              time.Time
	RawCount, DurationMS int
}

func digest(parts ...string) string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(strings.Join(parts, "\x00"))))
}
func writePrivate(path string, value any) error {
	data, err := json.Marshal(value)
	if err != nil {
		return ErrRemote
	}
	f, err := os.CreateTemp(filepath.Dir(path), ".tmp-*")
	if err != nil {
		return ErrRemote
	}
	defer func() { _ = os.Remove(f.Name()) }()
	_, err = f.Write(data)
	if err == nil {
		err = f.Sync()
	}
	if e := f.Close(); err != nil || e != nil || os.Rename(f.Name(), path) != nil {
		return ErrRemote
	}
	return nil
}

var batchLocks [64]sync.Mutex

func (s *Silentflow) Collect(ctx context.Context, query, token string, op Operation) (Page, error) {
	if s.key == "" {
		return Page{}, ErrAuth
	}
	if op.Scope == "" || op.ID == "" || s.dir == "" {
		return Page{}, ErrCredits
	}
	if ctx.Err() != nil {
		return Page{}, ctx.Err()
	}
	if token != "" {
		return s.next(query, token, op.Scope)
	}
	if op.Limit != 20 && op.Limit != 40 && op.Limit != 80 {
		return Page{}, ErrQuery
	}
	reserve := op.Limit*2000 + 2000
	if op.Budget < reserve {
		return Page{}, ErrCredits
	}
	id := digest("silentflow", op.Scope, op.ID)
	fingerprint := batchFingerprint(query, op.Scope, op.Limit)
	return s.collect(ctx, query, op, id, fingerprint, reserve, nil)
}

func (rec *receipt) decodeForResume(raw []byte, fingerprint string) error {
	if json.Unmarshal(raw, rec) != nil {
		return ErrUnknownCharge
	}
	if rec.Fingerprint != fingerprint {
		return ErrQuery
	}
	if time.Since(rec.Created) > 8*time.Hour {
		return ErrPageExpired
	}
	if rec.Status == "stopped" {
		return ErrStopped
	}
	if rec.Status == "rejected" {
		return ErrBusiness
	}
	if !apifyID.MatchString(rec.Run) {
		return ErrUnknownCharge
	}
	return nil
}

func (s *Silentflow) collect(ctx context.Context, query string, op Operation, id, fingerprint string, reserve int, cur *nativeCursor) (Page, error) {
	lock := &batchLocks[sha256.Sum256([]byte(id))[0]%64]
	lock.Lock()
	defer lock.Unlock()
	if ctx.Err() != nil {
		return Page{}, ctx.Err()
	}
	if err := os.MkdirAll(s.dir, 0700); err != nil {
		return Page{}, ErrRemote
	}
	path := filepath.Join(s.dir, id)
	if cur != nil {
		if e := os.WriteFile(filepath.Join(s.dir, digest("stop", op.Scope, op.ID)+".ref"), []byte(id), 0600); e != nil {
			return Page{}, ErrRemote
		}
	}
	var rec receipt
	raw, err := os.ReadFile(path)
	switch {
	case err == nil:
		if err := rec.decodeForResume(raw, fingerprint); err != nil {
			return Page{}, err
		}
		if rec.Status == "ready" {
			return cachedPage(path, rec, 0)
		}
	case os.IsNotExist(err):
		if reserve < 2050 || op.Budget < reserve {
			return Page{}, ErrCredits
		}
		s.expireMedia()
		// Fence before POST. Even a process crash, a 5xx or a lost response
		// must not cause a second paid run. Never guess the latest account run.
		slot, e := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if e != nil {
			return Page{}, ErrUnknownCharge
		}
		_ = slot.Close()
		rec = receipt{BatchInfo: BatchInfo{ID: id, Limit: op.Limit, Reserved: reserve, Estimate: reserve - 1950}, Fingerprint: fingerprint, Status: "submitting", Created: time.Now()}
		if cur != nil {
			rec.Native = cur
			rec.Page = len(cur.History) + 1
			rec.Limit = (reserve - 50) / 2000
			rec.Estimate = rec.Limit*2000 + 50
		}
		if e = writePrivate(path, rec); e != nil {
			return Page{}, e
		}
		// Keep the short submission alive across a tab closing so we can bind its ID.
		submit, cancel := context.WithTimeout(context.WithoutCancel(ctx), 25*time.Second)
		var run actorRun
		if cur == nil {
			run, e = s.start(submit, query, op.Limit, reserve)
		} else {
			run, e = s.startNative(submit, query, cur.From, reserve)
		}
		cancel()
		if e != nil {
			if errors.Is(e, ErrRemote) || errors.Is(e, context.DeadlineExceeded) {
				return Page{}, ErrUnknownCharge
			}
			rec.Status = "rejected"
			rec.Reserved = 0
			_ = writePrivate(path, rec)
			return Page{}, e
		}
		rec.Run = run.ID
		rec.Status = "waiting"
		if e = writePrivate(path, rec); e != nil {
			return Page{}, ErrUnknownCharge
		}
	default:
		return Page{}, ErrRemote
	}
	// Once launched, finish reconciling the run even if the browser leaves.
	wait, cancel := context.WithTimeout(context.WithoutCancel(ctx), 195*time.Second)
	defer cancel()
	return s.finish(wait, path, &rec)
}

func batchFingerprint(query, scope string, limit int) string {
	return digest(actorPath, actorBuild, "pins/details/ai-all", query, scope, strconv.Itoa(limit))
}

func (s *Silentflow) waitForTerminal(ctx context.Context, route, id string) (actorRun, error) {
	var run actorRun
	for {
		var err error
		run, err = s.run(ctx, route+"?waitForFinish=18", nil)
		if err != nil || run.ID != id {
			return actorRun{}, ErrCollecting
		}
		switch run.Status {
		case "RUNNING", "READY", "TIMING-OUT", "ABORTING":
			if !pause(ctx, 300*time.Millisecond) {
				return actorRun{}, ErrCollecting
			}
			continue
		case "SUCCEEDED", "FAILED", "TIMED-OUT", "ABORTED":
		default:
			return actorRun{}, ErrCollecting
		}
		return run, nil
	}
}

func (s *Silentflow) finish(ctx context.Context, path string, rec *receipt) (Page, error) {
	route := "actor-runs/" + rec.Run
	run, err := s.waitForTerminal(ctx, route, rec.Run)
	if err != nil {
		return Page{}, err
	}
	rec.DurationMS = run.Stats.Duration
	rec.Partial = run.Status != "SUCCEEDED"
	var dataErr error
	if run.Dataset != "" {
		var items []Candidate
		if rec.Native == nil {
			items, rec.RawCount, dataErr = s.readBatch(ctx, run.Dataset, rec.Limit)
		} else {
			items, dataErr = s.readNative(ctx, run, rec)
		}
		if dataErr == nil {
			rec.Total = len(items)
			dataErr = writePrivate(path+".items", items)
		}
	} else if !rec.Partial {
		dataErr = ErrRemote
	}
	// Startup alone can appear before per-result charges. Do not book a zero
	// or a partial estimate as the final bill.
	for i := 0; i <= 2; i++ {
		amount := int(math.Round(run.Usage * 1e6))
		billed := run.Charges["apify-default-dataset-item"]
		if amount > 0 && billed >= rec.RawCount && amount >= billed*2000+50 && (rec.RawCount > 0 || i >= 2) {
			rec.Settled = amount
			break
		}
		if i == 2 || !pause(ctx, time.Duration(1<<i)*350*time.Millisecond) {
			break
		}
		next, e := s.run(ctx, route, nil)
		if e != nil || next.ID != rec.Run {
			break
		}
		run = next
	}
	rec.Status = "ready"
	if dataErr != nil {
		rec.Status = "reading"
	}
	if dataErr == nil && rec.Partial && rec.Total == 0 && rec.Native == nil {
		rec.Status = "stopped"
	}
	if err := writePrivate(path, rec); err != nil {
		return Page{}, err
	}
	if rec.Settled == 0 && dataErr == nil {
		go s.settleLater(rec.ID)
	}
	if dataErr != nil {
		return Page{}, ErrCollecting
	}
	return cachedPage(path, *rec, 0)
}
func pause(ctx context.Context, d time.Duration) bool {
	select {
	case <-ctx.Done():
		return false
	case <-time.After(d):
		return true
	}
}
func (s *Silentflow) next(query, token, scope string) (Page, error) {
	id, pos, ok := strings.Cut(token, ":")
	offset, err := strconv.Atoi(pos)
	if !ok || len(id) != 64 || !apifyID.MatchString(id) || err != nil || offset < 20 || offset%20 != 0 {
		return Page{}, ErrPageExpired
	}
	path := filepath.Join(s.dir, id)
	data, e := os.ReadFile(path)
	var r receipt
	if e != nil || json.Unmarshal(data, &r) != nil || r.ID != id || r.Fingerprint != batchFingerprint(query, scope, r.Limit) {
		return Page{}, ErrPageExpired
	}
	return cachedPage(path, r, offset)
}
func cachedPage(path string, r receipt, offset int) (Page, error) {
	if r.Status == "stopped" {
		return Page{}, ErrStopped
	}
	if r.Status != "ready" || time.Since(r.Created) > 8*time.Hour || offset > r.Total {
		return Page{}, ErrPageExpired
	}
	raw, e := os.ReadFile(path + ".items")
	var items []Candidate
	if e != nil || json.Unmarshal(raw, &items) != nil || len(items) != r.Total {
		return Page{}, ErrPageExpired
	}
	if r.Native != nil {
		r.Seen = r.Total
		page := Page{Batch: &r.BatchInfo, Provider: "imbuedata", Items: items}
		if r.Reason == "" {
			page.Next = r.ID
		}
		return page, nil
	}
	r.Seen = min(offset+20, r.Total)
	page := Page{Batch: &r.BatchInfo, Provider: "silentflow", Items: items[offset:r.Seen]}
	if r.Seen < r.Total {
		page.Next = r.ID + ":" + strconv.Itoa(r.Seen)
	}
	return page, nil
}

// Bill may only be called with a verified server-side page. It cannot start
// an Actor, and a delayed charge need not hold the waterfall open.
func (s *Silentflow) Bill(ctx context.Context, id string) (int, error) {
	if len(id) != 64 || !apifyID.MatchString(id) {
		return 0, ErrPageExpired
	}
	lock := &batchLocks[sha256.Sum256([]byte(id))[0]%64]
	lock.Lock()
	defer lock.Unlock()
	path := filepath.Join(s.dir, id)
	data, e := os.ReadFile(path)
	var r receipt
	if e != nil || json.Unmarshal(data, &r) != nil || r.ID != id || !apifyID.MatchString(r.Run) || time.Since(r.Created) > 8*time.Hour {
		return 0, ErrPageExpired
	}
	if r.Settled > 0 {
		return r.Settled, nil
	}
	run, e := s.run(ctx, "actor-runs/"+r.Run, nil)
	if e != nil || run.ID != r.Run {
		return 0, ErrCollecting
	}
	amount := int(math.Round(run.Usage * 1e6))
	billed := run.Charges["apify-default-dataset-item"]
	if billed < r.RawCount || amount < billed*2000+50 {
		return 0, nil
	}
	r.Settled = amount
	return amount, writePrivate(path, r)
}

func (s *Silentflow) settleLater(id string) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	for _, seconds := range []int{8, 15, 35} {
		if !pause(ctx, time.Duration(seconds)*time.Second) {
			return
		}
		if n, _ := s.Bill(ctx, id); n > 0 {
			return
		}
	}
}

// Stop is separate from closing the window. Read the atomically published
// binding without taking the polling lock, and let finish settle partial data.
func (s *Silentflow) Stop(ctx context.Context, scope, operation string) error {
	return s.stop(ctx, digest("silentflow", scope, operation))
}
func (s *Silentflow) stop(ctx context.Context, id string) error {
	path := filepath.Join(s.dir, id)
	data, e := os.ReadFile(path)
	var r receipt
	if e != nil || json.Unmarshal(data, &r) != nil || r.ID != id || !apifyID.MatchString(r.Run) || time.Since(r.Created) > 8*time.Hour {
		return ErrPageExpired
	}
	if r.Status != "waiting" {
		return nil
	}
	aborted, e := s.run(ctx, "actor-runs/"+r.Run+"/abort", map[string]any{})
	if e != nil || aborted.ID != r.Run {
		return ErrRemote
	}
	return nil
}

// Keep operation fences for replay protection, expire the private media list.
func (s *Silentflow) expireMedia() {
	files, _ := os.ReadDir(s.dir)
	for _, f := range files {
		if f.IsDir() || len(f.Name()) != 70 || !strings.HasSuffix(f.Name(), ".items") {
			continue
		}
		if m, err := f.Info(); err == nil && time.Since(m.ModTime()) >= 8*time.Hour {
			_ = os.Remove(filepath.Join(s.dir, f.Name()))
		}
	}
}
