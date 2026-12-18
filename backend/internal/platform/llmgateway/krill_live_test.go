package llmgateway_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"os"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// Explicit opt-in keeps the normal gate offline even with a configured key.
// The isolated account's gateway budget caps the complete test at 1 USD.
func TestLiveKrillModelsAndToolHistory(t *testing.T) {
	if os.Getenv("KRILL_AI_LIVE") != "1" {
		t.Skip("set KRILL_AI_LIVE=1 to run the paid Krill acceptance")
	}
	gateway, scope, _ := liveFixtureFor(t, "KRILL_AI_API_KEY", 1_000_000)
	for _, key := range []string{"gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.2-astra", "gpt-6.1-sol"} {
		t.Run(key, func(t *testing.T) {
			chat := liveChat(2000, "用一句话说明逆光人像的要点。")
			chat.ModelKey = key
			_, result := liveTurn(t, gateway, scope, "krill-"+key, chat, false)
			if result.Model != key || strings.TrimSpace(result.Text) == "" || result.Usage.InputTotalTokens == nil || result.Usage.OutputTokens == nil {
				t.Fatalf("incomplete answer: %+v", result)
			}
			t.Logf("%s answered as %s: in %d out %d; %s", key, result.Model,
				*result.Usage.InputTotalTokens, *result.Usage.OutputTokens, result.Text)
		})
	}
	liveGPTToolVision(t, gateway, scope, "gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.2-astra")
}

func liveGPTToolVision(t *testing.T, gateway *llmgateway.Service, scope store.AccountScope, keys ...string) {
	t.Helper()
	raw := liveGradientPNG(400, 400)
	sum := sha256.Sum256(raw)
	for _, key := range keys {
		t.Run("tool-vision-"+key, func(t *testing.T) {
			chat := liveChat(4000, "先调用 read_canvas，然后用一句话回答画布节点数量、图片左半边和右半边的颜色。")
			chat.ModelKey = key
			chat.Messages[1].Blocks = append(chat.Messages[1].Blocks, llmgateway.Block{Kind: llmgateway.BlockImageInput, Image: &llmgateway.ImageInput{
				RevisionID: "ccrv_live", Digest: "sha256-" + hex.EncodeToString(sum[:]), MIME: "image/png", ByteSize: int64(len(raw)),
				Open: func(context.Context) (io.ReadCloser, error) { return io.NopCloser(bytes.NewReader(raw)), nil },
			}})
			chat.Tools = []llmgateway.ToolDefinition{{Name: "read_canvas", Description: "读取画布节点", SchemaVersion: 1,
				InputSchema: json.RawMessage(`{"type":"object","properties":{},"additionalProperties":false}`)}}
			chat.ToolChoice = "required"
			_, first := liveTurn(t, gateway, scope, "gpt-tools-"+key, chat, true)
			if len(first.ToolCalls) == 0 {
				t.Fatal("missing tool call")
			}
			chat.Messages = append(chat.Messages, llmgateway.Message{Role: llmgateway.RoleAssistant, ToolCalls: first.ToolCalls, Reasoning: first.Reasoning})
			for _, call := range first.ToolCalls {
				if call.Name != "read_canvas" {
					t.Fatalf("unexpected tool %s", call.Name)
				}
				chat.Messages = append(chat.Messages, llmgateway.Message{Role: llmgateway.RoleTool, ToolCallID: call.ID,
					Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: "画布上有 3 个节点"}}})
			}
			chat.ToolChoice = "none"
			_, second := liveTurn(t, gateway, scope, "gpt-tools-"+key, chat, true)
			if !strings.Contains(second.Text, "红") || !strings.Contains(second.Text, "蓝") || (!strings.Contains(second.Text, "3") && !strings.Contains(second.Text, "三")) {
				t.Fatalf("image or tool history lost: %s", second.Text)
			}
			t.Logf("%s tool-vision: reasoning %d bytes, in %d out %d; %s", key, len(first.Reasoning),
				*second.Usage.InputTotalTokens, *second.Usage.OutputTokens, second.Text)
		})
	}
}
