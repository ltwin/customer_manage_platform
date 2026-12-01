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
)

// TestLiveGeminiModelsAnswer verifies both built-in Gemini 4 models through the
// AiCodeWith Google Gemini endpoint, including identity control, streaming and
// non-streaming answers, and usage completeness (proto3 zero-cache settling).
func TestLiveGeminiModelsAnswer(t *testing.T) {
	if os.Getenv("GEMINI_LIVE") != "1" {
		t.Skip("set GEMINI_LIVE=1 to run the paid Gemini acceptance")
	}
	for _, key := range []string{"gemini-4-hydrogen", "gemini-4-neon"} {
		t.Run(key, func(t *testing.T) {
			gateway, scope, _ := liveFixtureFor(t, "AICODEWITH_API_KEY", aicodewithBudgetMicros)
			chat := liveChat(2048, "你是谁？用一句话简短回复。")
			chat.ModelKey = key
			chat.ReasoningEffort = "low"
			chat.Messages[0].Blocks[0].Text = "你是「拾光」工作室的创作助手，只自称「创作助手」。回答尽量简短。"
			_, result := liveTurn(t, gateway, scope, "live-"+key, chat, true)
			if strings.TrimSpace(result.Text) == "" || result.FinishReason != llmgateway.FinishStop {
				t.Fatalf("incomplete answer: %+v", result)
			}
			if !result.Usage.Complete() {
				t.Fatalf("usage incomplete: %+v", result.Usage)
			}
			if !strings.Contains(result.Text, "创作助手") {
				t.Fatalf("systemInstruction did not decide identity: %s", result.Text)
			}
			t.Logf("%s stream answered as %s: in %d (cached %d) out %d; %s", key, result.Model,
				*result.Usage.InputTotalTokens, *result.Usage.InputCachedTokens, *result.Usage.OutputTokens, result.Text)

			// Non-streaming (:generateContent).
			unaryChat := liveChat(1024, "用一句话说明逆光人像的要点。")
			unaryChat.ModelKey = key
			unaryChat.ReasoningEffort = "low"
			_, unaryResult := liveTurn(t, gateway, scope, "live-unary-"+key, unaryChat, false)
			if strings.TrimSpace(unaryResult.Text) == "" || unaryResult.FinishReason != llmgateway.FinishStop || !unaryResult.Usage.Complete() {
				t.Fatalf("incomplete unary response: %+v", unaryResult)
			}
			t.Logf("%s non-stream answered as %s: in %d (cached %d) out %d; %s",
				key, unaryResult.Model, *unaryResult.Usage.InputTotalTokens, *unaryResult.Usage.InputCachedTokens, *unaryResult.Usage.OutputTokens, unaryResult.Text)
		})
	}
}

// TestLiveGeminiToolVisionAndThoughtSignature verifies streamed function calling
// (with additionalProperties:false via parametersJsonSchema), thoughtSignature
// sealing and replay across a multi-turn tool loop, and multimodal image input
// inside both user messages and tool responses.
func TestLiveGeminiToolVisionAndThoughtSignature(t *testing.T) {
	if os.Getenv("GEMINI_LIVE") != "1" {
		t.Skip("set GEMINI_LIVE=1 to run the paid Gemini acceptance")
	}
	raw := liveGradientPNG(200, 200)
	sum := sha256.Sum256(raw)
	makeImg := func() llmgateway.Block {
		return llmgateway.Block{
			Kind: llmgateway.BlockImageInput,
			Image: &llmgateway.ImageInput{
				RevisionID: "ccrv_live",
				Digest:     "sha256-" + hex.EncodeToString(sum[:]),
				MIME:       "image/png",
				ByteSize:   int64(len(raw)),
				Open:       func(context.Context) (io.ReadCloser, error) { return io.NopCloser(bytes.NewReader(raw)), nil },
			},
		}
	}
	for _, key := range []string{"gemini-4-hydrogen", "gemini-4-neon"} {
		t.Run(key, func(t *testing.T) {
			gateway, scope, _ := liveFixtureFor(t, "AICODEWITH_API_KEY", aicodewithBudgetMicros)
			chat := liveChat(4096, "先算出 17×23，并调用 inspect_canvas 查看画布节点和参考图，再用一句话说出计算结果、画布节点数量，以及参考图左半边和右半边的颜色。")
			chat.ModelKey = key
			chat.ReasoningEffort = "medium"
			chat.Tools = []llmgateway.ToolDefinition{{
				Name:          "inspect_canvas",
				Description:   "读取画布节点与参考图",
				SchemaVersion: 1,
				InputSchema:   json.RawMessage(`{"type":"object","properties":{"detail":{"type":"string"}},"additionalProperties":false}`),
			}}
			chat.ToolChoice = "required"

			group := "live-gemini-loop-" + key
			_, first := liveTurn(t, gateway, scope, group, chat, true)
			if first.FinishReason != llmgateway.FinishToolCalls || len(first.ToolCalls) == 0 {
				t.Fatalf("expected tool calls: %+v", first)
			}
			answer := llmgateway.Message{Role: llmgateway.RoleAssistant, Reasoning: first.Reasoning, ToolCalls: first.ToolCalls}
			if first.Text != "" {
				answer.Blocks = []llmgateway.Block{{Kind: llmgateway.BlockText, Text: first.Text}}
			}
			chat.Messages = append(chat.Messages, answer)
			for _, call := range first.ToolCalls {
				chat.Messages = append(chat.Messages, llmgateway.Message{
					Role:       llmgateway.RoleTool,
					ToolCallID: call.ID,
					Blocks: []llmgateway.Block{
						{Kind: llmgateway.BlockText, Text: "画布上有 3 个节点，附带参考图如下"},
						makeImg(),
					},
				})
			}
			chat.ToolChoice = "auto"

			_, second := liveTurn(t, gateway, scope, group, chat, true)
			if second.FinishReason != llmgateway.FinishStop || !second.Usage.Complete() {
				t.Fatalf("incomplete second turn: %+v", second)
			}
			if !strings.Contains(second.Text, "391") ||
				(!strings.Contains(second.Text, "3") && !strings.Contains(second.Text, "三")) ||
				!strings.Contains(second.Text, "红") || !strings.Contains(second.Text, "蓝") {
				t.Fatalf("second turn missed tool/vision/calculation facts: %s", second.Text)
			}
			t.Logf("%s tool+vision loop passed (sealed %d bytes, in %d out %d): %s",
				key, len(first.Reasoning), *second.Usage.InputTotalTokens, *second.Usage.OutputTokens, second.Text)
		})
	}
}

// TestLiveGeminiReasoningEfforts verifies all four declared Gemini 4 thinking
// levels (low, medium, high, xhigh) through the real adapter wire payload.
func TestLiveGeminiReasoningEfforts(t *testing.T) {
	if os.Getenv("GEMINI_LIVE") != "1" {
		t.Skip("set GEMINI_LIVE=1 to run the paid Gemini acceptance")
	}
	for _, key := range []string{"gemini-4-hydrogen", "gemini-4-neon"} {
		t.Run(key, func(t *testing.T) {
			gateway, scope, _ := liveFixtureFor(t, "AICODEWITH_API_KEY", aicodewithBudgetMicros)
			for _, effort := range []string{"low", "medium", "high", "xhigh"} {
				chat := liveChat(2048, "只回复 OK。")
				chat.ModelKey = key
				chat.ReasoningEffort = effort
				_, result := liveTurn(t, gateway, scope, "live-effort-"+key+"-"+effort, chat, true)
				if strings.TrimSpace(result.Text) == "" || result.FinishReason != llmgateway.FinishStop || !result.Usage.Complete() {
					t.Fatalf("%s effort=%s incomplete: %+v", key, effort, result)
				}
				t.Logf("%s effort=%s answered as %s: in %d (cached %d) out %d; %s",
					key, effort, result.Model, *result.Usage.InputTotalTokens, *result.Usage.InputCachedTokens, *result.Usage.OutputTokens, result.Text)
			}
		})
	}
}
