//go:build cgprototype

package creativeagent

import (
	"context"
	"encoding/json"
	"sync"
	"time"

	"github.com/google/uuid"
)

// The queue is an I/O adapter, not an agent loop. Eino owns tool ordering,
// progress blocks, receipts, cancellation and the next model turn.
type EditorCall struct {
	ID    string          `json:"id"`
	Run   string          `json:"run"`
	Step  string          `json:"step"`
	Batch string          `json:"batch"`
	Tool  string          `json:"tool"`
	Args  json.RawMessage `json:"args"`
}

type EditorReply struct {
	ID      string          `json:"id"`
	Result  json.RawMessage `json:"result"`
	Error   string          `json:"error,omitempty"`
	Share   string          `json:"share,omitempty"`
	Preview string          `json:"preview,omitempty"`
}

type exchange struct {
	call  EditorCall
	reply chan EditorReply
	ctx   context.Context
}
type EditorPort struct {
	done    chan struct{}
	next    chan *exchange
	mu      sync.Mutex
	current map[string]*exchange
}
type editorHost struct {
	mu     sync.Mutex
	ports  map[string]*EditorPort
	images map[string]preview
	limit  int
}

func (s *Service) EnableEditors() {
	s.editor = &editorHost{ports: make(map[string]*EditorPort), images: make(map[string]preview), limit: s.limits.ImagePreviewCount}
}
func (s *Service) OpenEditor(owner string) *EditorPort {
	port := &EditorPort{done: make(chan struct{}), next: make(chan *exchange), current: make(map[string]*exchange)}
	h, ok := s.editor.(*editorHost)
	if !ok {
		return nil
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if old := h.ports[owner]; old != nil {
		return old
	}
	h.ports[owner] = port
	return port
}

// Closing a document disconnects any tools waiting for this exact page.
func (s *Service) CloseEditor(owner string) {
	h, ok := s.editor.(*editorHost)
	if !ok {
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if p := h.ports[owner]; p != nil {
		delete(h.ports, owner)
		close(p.done)
	}
	for key, item := range h.images {
		if item.owner == owner {
			delete(h.images, key)
		}
	}
}

func (p *EditorPort) closed() bool {
	select {
	case <-p.done:
		return true
	default:
		return false
	}
}

// An expired call is never reissued. The editor memoizes receipts by step.
func (p *EditorPort) Take(ctx context.Context) (EditorCall, bool) {
	for {
		select {
		case <-ctx.Done():
			return EditorCall{}, false
		case <-p.done:
			return EditorCall{}, false
		case x := <-p.next:
			if x.ctx.Err() == nil && !p.closed() {
				return x.call, true
			}
		}
	}
}
func (p *EditorPort) Pending(id string) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	x := p.current[id]
	return x != nil && x.ctx.Err() == nil && !p.closed()
}
func (p *EditorPort) Deliver(reply EditorReply) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	x := p.current[reply.ID]
	if x == nil || x.ctx.Err() != nil || p.closed() {
		return false
	}
	delete(p.current, reply.ID)
	x.reply <- reply
	return true
}
func (h *editorHost) invoke(ctx context.Context, owner, run, step, batch, name string, args json.RawMessage) (string, error) {
	h.mu.Lock()
	p := h.ports[owner]
	h.mu.Unlock()
	if p == nil || step == "" {
		return "", refuseTool("请重新打开合成工作台")
	}
	ctx, cancel := context.WithTimeout(ctx, 12*time.Minute)
	defer cancel()
	call := EditorCall{ID: uuid.NewString(), Run: run, Step: step, Batch: batch, Tool: name, Args: args}
	x := &exchange{call: call, ctx: ctx, reply: make(chan EditorReply, 1)}
	p.mu.Lock()
	p.current[call.ID] = x
	p.mu.Unlock()
	defer func() { p.mu.Lock(); delete(p.current, call.ID); p.mu.Unlock() }()
	select {
	case <-p.done:
		return "", errReadRefused
	case <-ctx.Done():
		return "", ctx.Err()
	case <-time.After(25 * time.Second):
		return "", refuseTool("工作台未连接，未发出编辑操作")
	case p.next <- x:
	}
	select {
	case <-p.done:
		return "", errReadRefused
	case <-ctx.Done():
		return "", ctx.Err()
	case r := <-x.reply:
		if r.Error != "" {
			return "", refuseTool("%s", r.Error)
		}
		if len(r.Result) > 48<<10 {
			return "", refuseTool("工程摘要过长，请缩小查询范围")
		}
		var result map[string]any
		if err := json.Unmarshal(r.Result, &result); err != nil || result == nil {
			return "", refuseTool("工作台未返回有效回执，请重新读取")
		}
		if r.Preview != "" {
			if name != "view_artwork" {
				return "", errReadRefused
			}
			if err := h.savePreview(p, call, owner, r); err != nil {
				return "", refuseTool("预览未发送。请检查图片、共享容量与工作区状态，必要时停止共享旧图。")
			}
			// Only descriptive metadata enters the journal. No media handle
			// can be mistaken for a text result pointer or used for replay.
			result["sharing"] = r.Share
			result["delivery"] = "图片随模型请求直接提供，不能通过 read_run_result 读取。"
		}
		out, err := json.Marshal(result)
		return string(out), err
	}
}
