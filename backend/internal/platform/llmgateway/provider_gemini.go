package llmgateway

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

// GoogleGemini adapts the Google Gemini generateContent / streamGenerateContent
// protocol. Thinking deployments seal their model parts (including opaque
// thoughtSignature tokens) and hand them back verbatim on later turns of the
// same deployment.
type GoogleGemini struct{ client *http.Client }

// NewGoogleGemini builds the adapter with implicit retries disabled.
func NewGoogleGemini(client *http.Client) *GoogleGemini {
	return &GoogleGemini{client: client}
}

func (a *GoogleGemini) Key() ProviderKey { return ProviderGoogleGemini }

// geminiReasoningFormat marks reasoning sealed by this adapter. Each record
// stores the exact model parts (thought summaries, visible text, function calls
// and thoughtSignature tokens) produced by one deployment so later turns replay
// the signature beside the exact content it was generated with.
const geminiReasoningFormat = "google_gemini"

// maxGeminiBytes bounds one complete answer or SSE event line. It is wider than
// chat completions because encrypted thought signatures ride along with parts.
const maxGeminiBytes = 4 << 20

type geminiReasoning struct {
	Format     string            `json:"format"`
	Deployment string            `json:"deployment"`
	Model      string            `json:"model"`
	Parts      []json.RawMessage `json:"parts"`
}

func decodeGeminiReasoning(raw string) (geminiReasoning, bool) {
	if !strings.HasPrefix(raw, "{") {
		return geminiReasoning{}, false
	}
	var r geminiReasoning
	if json.Unmarshal([]byte(raw), &r) != nil || r.Format != geminiReasoningFormat || len(r.Parts) == 0 {
		return geminiReasoning{}, false
	}
	return r, true
}

// matches reports whether the sealed parts still correspond to the contract
// message handed back by the caller, ensuring a thought signature is never
// replayed next to edited words or altered tool calls. Call IDs are matched
// positionally rather than by exact string because callers (such as
// creativeagent) project provider call IDs into durable step-scoped IDs before
// executing tools; encodeGeminiAssistant maps each projected ID back to the
// original upstream wire ID for functionResponse pairing.
func (r geminiReasoning) matches(m Message) bool {
	var text strings.Builder
	var calls []geminiFunctionCall
	for _, raw := range r.Parts {
		var p geminiPart
		if json.Unmarshal(raw, &p) != nil {
			return false
		}
		if p.FunctionCall != nil {
			calls = append(calls, *p.FunctionCall)
			continue
		}
		if !p.Thought {
			text.WriteString(p.Text)
		}
	}
	var want strings.Builder
	for _, b := range m.Blocks {
		if b.Kind == BlockText {
			want.WriteString(b.Text)
		}
	}
	gotText := text.String()
	wantText := want.String()
	if (gotText != wantText && strings.TrimSpace(gotText) != wantText) || len(calls) != len(m.ToolCalls) {
		return false
	}
	for i, c := range m.ToolCalls {
		if calls[i].Name != c.Name {
			return false
		}
		gotArgs, err := canonicalJSON(normalizeGeminiArgs(calls[i].Args))
		if err != nil {
			return false
		}
		wantArgs, err := canonicalJSON(normalizeGeminiArgs(c.Arguments))
		if err != nil || !bytes.Equal(gotArgs, wantArgs) {
			return false
		}
	}
	return true
}

type geminiRequest struct {
	SystemInstruction *geminiContent          `json:"systemInstruction,omitempty"`
	Contents          []geminiContent         `json:"contents"`
	Tools             []geminiTool            `json:"tools,omitempty"`
	ToolConfig        *geminiToolConfig       `json:"toolConfig,omitempty"`
	GenerationConfig  *geminiGenerationConfig `json:"generationConfig,omitempty"`
}

type geminiContent struct {
	Role  string `json:"role,omitempty"`
	Parts []any  `json:"parts"`
}

type geminiTool struct {
	FunctionDeclarations []geminiFunctionDeclaration `json:"functionDeclarations"`
}

type geminiFunctionDeclaration struct {
	Name                 string          `json:"name"`
	Description          string          `json:"description"`
	ParametersJSONSchema json.RawMessage `json:"parametersJsonSchema"`
}

type geminiToolConfig struct {
	FunctionCallingConfig *geminiFunctionCallingConfig `json:"functionCallingConfig,omitempty"`
}

type geminiFunctionCallingConfig struct {
	Mode string `json:"mode"`
}

type geminiGenerationConfig struct {
	MaxOutputTokens  int                   `json:"maxOutputTokens,omitempty"`
	Temperature      *float64              `json:"temperature,omitempty"`
	ResponseMimeType string                `json:"responseMimeType,omitempty"`
	ThinkingConfig   *geminiThinkingConfig `json:"thinkingConfig,omitempty"`
}

type geminiThinkingConfig struct {
	ThinkingLevel string `json:"thinkingLevel,omitempty"`
}

type geminiFunctionCall struct {
	ID   string          `json:"id,omitempty"`
	Name string          `json:"name"`
	Args json.RawMessage `json:"args,omitempty"`
}

type geminiPart struct {
	Text             string              `json:"text,omitempty"`
	Thought          bool                `json:"thought,omitempty"`
	ThoughtSignature string              `json:"thoughtSignature,omitempty"`
	FunctionCall     *geminiFunctionCall `json:"functionCall,omitempty"`
}

type geminiUsage struct {
	PromptTokenCount        *int64 `json:"promptTokenCount"`
	CachedContentTokenCount *int64 `json:"cachedContentTokenCount"`
	CandidatesTokenCount    *int64 `json:"candidatesTokenCount"`
	ToolUsePromptTokenCount *int64 `json:"toolUsePromptTokenCount"`
	ThoughtsTokenCount      *int64 `json:"thoughtsTokenCount"`
	TotalTokenCount         *int64 `json:"totalTokenCount"`
}

type geminiAPIError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
	Status  string `json:"status"`
}

type geminiResponse struct {
	Candidates []struct {
		Index        int    `json:"index"`
		FinishReason string `json:"finishReason"`
		Content      *struct {
			Role  string       `json:"role"`
			Parts []geminiPart `json:"parts"`
		} `json:"content"`
	} `json:"candidates"`
	PromptFeedback *struct {
		BlockReason string `json:"blockReason"`
	} `json:"promptFeedback"`
	UsageMetadata *geminiUsage    `json:"usageMetadata"`
	ModelVersion  string          `json:"modelVersion"`
	ResponseID    string          `json:"responseId"`
	Error         *geminiAPIError `json:"error"`
}

// Invoke performs exactly one attempt against the deployment.
func (a *GoogleGemini) Invoke(ctx context.Context, p ProviderRequest) (Result, error) {
	body, err := a.encode(ctx, p)
	if err != nil {
		return Result{}, err
	}
	base := strings.TrimSuffix(p.Model.BaseURL, "/")
	modelPath := url.PathEscape(p.Snapshot.RequestModelID)
	endpoint := base + "/v1beta/models/" + modelPath + ":generateContent"
	if p.Stream {
		endpoint = base + "/v1beta/models/" + modelPath + ":streamGenerateContent?alt=sse"
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return Result{}, fmt.Errorf("%w: build request: %w", ErrValidation, err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", map[bool]string{true: "text/event-stream", false: "application/json"}[p.Stream])
	req.Header.Set("Authorization", "Bearer "+p.Credential)

	resp, err := a.client.Do(req)
	if err != nil {
		return Result{}, classifyTransport(err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		detail, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<10))
		return Result{}, classifyStatus(p.Model, resp.StatusCode, summarizeGeminiDetail(detail, p.Credential))
	}
	var result Result
	if p.Stream {
		result, err = a.readStream(resp.Body, p.Sink, p.Model.DeploymentKey, p.Credential)
	} else {
		result, err = a.readSingle(resp.Body, p.Model.DeploymentKey, p.Credential)
	}
	if err != nil {
		return Result{}, err
	}
	if err := validateResult(result, p.Snapshot); err != nil {
		return Result{}, err
	}
	return result, nil
}

func (a *GoogleGemini) encode(ctx context.Context, p ProviderRequest) ([]byte, error) {
	gen := &geminiGenerationConfig{
		MaxOutputTokens: p.Chat.OutputLimit,
		Temperature:     p.Chat.Temperature,
	}
	if p.Chat.ResponseFormat == "json_object" {
		gen.ResponseMimeType = "application/json"
	}
	effort := effectiveReasoningEffort(p.Model.Deployment, p.Chat)
	if effort != "" {
		level, err := geminiThinkingLevel(effort)
		if err != nil {
			return nil, err
		}
		if level != "" {
			gen.ThinkingConfig = &geminiThinkingConfig{ThinkingLevel: level}
		}
	}
	out := geminiRequest{GenerationConfig: gen}
	if len(p.Chat.Tools) > 0 {
		decls := make([]geminiFunctionDeclaration, 0, len(p.Chat.Tools))
		for _, t := range p.Chat.Tools {
			decls = append(decls, geminiFunctionDeclaration{
				Name:                 t.Name,
				Description:          t.Description,
				ParametersJSONSchema: t.InputSchema,
			})
		}
		out.Tools = []geminiTool{{FunctionDeclarations: decls}}
		if mode := geminiToolChoiceMode(p.Chat.ToolChoice); mode != "" {
			out.ToolConfig = &geminiToolConfig{
				FunctionCallingConfig: &geminiFunctionCallingConfig{Mode: mode},
			}
		}
	}

	var systemParts []string
	callNameByID := make(map[string]string)
	callWireIDByID := make(map[string]string)
	replayReasoning := effort != "" && effort != "none"

	appendContent := func(role string, parts []any) {
		if len(parts) == 0 {
			return
		}
		if n := len(out.Contents); n > 0 && out.Contents[n-1].Role == role {
			out.Contents[n-1].Parts = append(out.Contents[n-1].Parts, parts...)
			return
		}
		out.Contents = append(out.Contents, geminiContent{Role: role, Parts: parts})
	}

	for _, m := range p.Chat.Messages {
		switch m.Role {
		case RoleSystem:
			var text strings.Builder
			for _, b := range m.Blocks {
				text.WriteString(b.Text)
			}
			if s := text.String(); s != "" {
				systemParts = append(systemParts, s)
			}
		case RoleAssistant:
			parts, err := encodeGeminiAssistant(m, replayReasoning, p.Model.DeploymentKey, p.Snapshot, callNameByID, callWireIDByID)
			if err != nil {
				return nil, err
			}
			appendContent("model", parts)
		case RoleTool:
			part, err := encodeGeminiToolResult(ctx, m, callNameByID, callWireIDByID)
			if err != nil {
				return nil, err
			}
			// All tool responses of a parallel step share one user content turn.
			appendContent("user", []any{part})
		default:
			parts, err := geminiUserParts(ctx, m.Blocks)
			if err != nil {
				return nil, err
			}
			appendContent("user", parts)
		}
	}
	if len(systemParts) > 0 {
		out.SystemInstruction = &geminiContent{
			Parts: []any{map[string]any{"text": strings.Join(systemParts, "\n\n")}},
		}
	}
	if len(out.Contents) == 0 {
		return nil, fmt.Errorf("%w: gemini request needs at least one non-system message", ErrValidation)
	}
	return json.Marshal(out)
}

func geminiThinkingLevel(effort string) (string, error) {
	switch effort {
	case "minimal":
		return "MINIMAL", nil
	case "low":
		return "LOW", nil
	case "medium":
		return "MEDIUM", nil
	case "high":
		return "HIGH", nil
	case "xhigh":
		return "XHIGH", nil
	default:
		return "", fmt.Errorf("%w: gemini thinking level %q", ErrCapability, effort)
	}
}

func geminiToolChoiceMode(choice string) string {
	switch choice {
	case "auto":
		return "AUTO"
	case "required":
		return "ANY"
	case "none":
		return "NONE"
	default:
		return ""
	}
}

// encodeGeminiAssistant replays the sealed model parts when they belong to this
// deployment and accepted model identity and still match the message; otherwise
// it rebuilds the turn from its text and tool calls without thought signatures.
func encodeGeminiAssistant(
	m Message,
	replay bool,
	deployment string,
	snapshot ModelSnapshot,
	callNameByID map[string]string,
	callWireIDByID map[string]string,
) ([]any, error) {
	if replay {
		if r, ok := decodeGeminiReasoning(m.Reasoning); ok &&
			r.Deployment == deployment &&
			snapshot.AcceptsModelID(r.Model) &&
			r.matches(m) {
			parts := make([]any, 0, len(r.Parts))
			callIdx := 0
			for _, raw := range r.Parts {
				var p geminiPart
				if json.Unmarshal(raw, &p) == nil && p.FunctionCall != nil && callIdx < len(m.ToolCalls) {
					c := m.ToolCalls[callIdx]
					callNameByID[c.ID] = c.Name
					callWireIDByID[c.ID] = p.FunctionCall.ID
					callIdx++
				}
				parts = append(parts, raw)
			}
			return parts, nil
		}
	}
	parts := make([]any, 0, len(m.ToolCalls)+1)
	var text strings.Builder
	for _, b := range m.Blocks {
		if b.Kind == BlockText {
			text.WriteString(b.Text)
		}
	}
	if text.Len() > 0 {
		parts = append(parts, map[string]any{"text": text.String()})
	}
	for _, c := range m.ToolCalls {
		args := normalizeGeminiArgs(c.Arguments)
		if !isJSONObject(args) {
			return nil, fmt.Errorf("%w: assistant tool call arguments must be a json object", ErrValidation)
		}
		fc := map[string]any{"name": c.Name, "args": args}
		if c.ID != "" {
			fc["id"] = c.ID
		}
		callNameByID[c.ID] = c.Name
		callWireIDByID[c.ID] = c.ID
		parts = append(parts, map[string]any{"functionCall": fc})
	}
	return parts, nil
}

func encodeGeminiToolResult(
	ctx context.Context,
	m Message,
	callNameByID map[string]string,
	callWireIDByID map[string]string,
) (map[string]any, error) {
	name := callNameByID[m.ToolCallID]
	if name == "" {
		return nil, fmt.Errorf("%w: tool result %q references unknown call", ErrValidation, m.ToolCallID)
	}
	var text strings.Builder
	var frParts []map[string]any
	var imageRefs []map[string]string
	for _, b := range m.Blocks {
		switch b.Kind {
		case BlockText:
			text.WriteString(b.Text)
		case BlockImageInput:
			encoded, err := readImage(ctx, b.Image)
			if err != nil {
				return nil, err
			}
			displayName := "image_" + strconv.Itoa(len(frParts)+1)
			frParts = append(frParts, map[string]any{
				"inlineData": map[string]any{
					"mimeType":    b.Image.MIME,
					"data":        encoded,
					"displayName": displayName,
				},
			})
			imageRefs = append(imageRefs, map[string]string{"$ref": displayName})
		}
	}
	response := map[string]any{"result": text.String()}
	if len(imageRefs) > 0 {
		response["images"] = imageRefs
	}
	fr := map[string]any{
		"name":     name,
		"response": response,
	}
	if wireID := callWireIDByID[m.ToolCallID]; wireID != "" {
		fr["id"] = wireID
	}
	if len(frParts) > 0 {
		fr["parts"] = frParts
	}
	return map[string]any{"functionResponse": fr}, nil
}

func geminiUserParts(ctx context.Context, blocks []Block) ([]any, error) {
	parts := make([]any, 0, len(blocks))
	for _, b := range blocks {
		switch b.Kind {
		case BlockText:
			if b.Text != "" {
				parts = append(parts, map[string]any{"text": b.Text})
			}
		case BlockImageInput:
			encoded, err := readImage(ctx, b.Image)
			if err != nil {
				return nil, err
			}
			parts = append(parts, map[string]any{
				"inlineData": map[string]any{"mimeType": b.Image.MIME, "data": encoded},
			})
		}
	}
	return parts, nil
}

func normalizeGeminiArgs(raw json.RawMessage) json.RawMessage {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return json.RawMessage("{}")
	}
	return trimmed
}

func isJSONObject(raw json.RawMessage) bool {
	trimmed := bytes.TrimSpace(raw)
	return len(trimmed) >= 2 && trimmed[0] == '{' && json.Valid(trimmed)
}

type geminiPartKind int

const (
	geminiPartText geminiPartKind = iota
	geminiPartThought
	geminiPartFunctionCall
)

type geminiAssembledPart struct {
	kind geminiPartKind
	text strings.Builder
	fc   *geminiFunctionCall
	sig  string
}

func (p *geminiAssembledPart) raw() (json.RawMessage, bool) {
	var out geminiPart
	switch p.kind {
	case geminiPartText:
		s := p.text.String()
		if s == "" {
			return nil, false
		}
		out = geminiPart{Text: s, ThoughtSignature: p.sig}
	case geminiPartThought:
		s := p.text.String()
		if s == "" {
			return nil, false
		}
		out = geminiPart{Text: s, Thought: true, ThoughtSignature: p.sig}
	case geminiPartFunctionCall:
		if p.fc == nil || !json.Valid(p.fc.Args) {
			return nil, false
		}
		out = geminiPart{FunctionCall: p.fc, ThoughtSignature: p.sig}
	default:
		return nil, false
	}
	encoded, err := json.Marshal(out)
	return encoded, err == nil
}

// geminiAccumulator reassembles single or streamed generateContent responses
// into one canonical Result and replayable sealed parts list.
type geminiAccumulator struct {
	stream       bool
	credential   string
	model        string
	responseID   string
	finishReason string
	finished     bool
	blockReason  string
	usage        *geminiUsage
	text         strings.Builder
	parts        []*geminiAssembledPart
	calls        []ToolCall
	hasThought   bool
}

func (acc *geminiAccumulator) add(chunk geminiResponse, sink Sink) error {
	if chunk.Error != nil {
		detail := strings.TrimSpace(chunk.Error.Status + ": " + chunk.Error.Message)
		class := "stream_error"
		if chunk.Error.Code == http.StatusBadRequest || chunk.Error.Code == http.StatusUnprocessableEntity {
			// Permanent client/schema rejection inside an HTTP 200 stream still
			// leaves billing unknown, but must stop chat retry loops instead of
			// repeating the same invalid request.
			class = "invalid_request"
		}
		return &ProviderError{
			Outcome:    OutcomeUnknown,
			Class:      class,
			StatusCode: chunk.Error.Code,
			Detail:     summarizeGeminiDetail([]byte(detail), acc.credential),
		}
	}
	if chunk.ModelVersion != "" {
		acc.model = chunk.ModelVersion
	}
	if chunk.ResponseID != "" {
		acc.responseID = chunk.ResponseID
	}
	if chunk.UsageMetadata != nil {
		acc.usage = chunk.UsageMetadata
	}
	if chunk.PromptFeedback != nil &&
		chunk.PromptFeedback.BlockReason != "" &&
		chunk.PromptFeedback.BlockReason != "BLOCK_REASON_UNSPECIFIED" {
		acc.blockReason = chunk.PromptFeedback.BlockReason
	}
	for _, cand := range chunk.Candidates {
		if cand.Index != 0 {
			return &ProviderError{
				Outcome: OutcomeProtocol,
				Class:   "unexpected_candidate",
				Detail:  strconv.Itoa(cand.Index),
			}
		}
		if cand.Content != nil {
			for _, part := range cand.Content.Parts {
				acc.addPart(part, sink)
			}
		}
		if cand.FinishReason != "" && cand.FinishReason != "FINISH_REASON_UNSPECIFIED" {
			acc.finishReason = cand.FinishReason
			acc.finished = true
		}
	}
	return nil
}

func (acc *geminiAccumulator) addPart(part geminiPart, sink Sink) {
	if part.Thought || part.ThoughtSignature != "" {
		acc.hasThought = true
	}
	if part.FunctionCall != nil {
		args := normalizeGeminiArgs(part.FunctionCall.Args)
		callID := part.FunctionCall.ID
		if callID == "" {
			if acc.responseID != "" {
				callID = "call_" + acc.responseID + "_" + strconv.Itoa(len(acc.calls))
			} else {
				callID = newID("call")
			}
		}
		acc.calls = append(acc.calls, ToolCall{
			ID:        callID,
			Index:     len(acc.calls),
			Name:      part.FunctionCall.Name,
			Arguments: args,
		})
		fc := &geminiFunctionCall{
			ID:   part.FunctionCall.ID,
			Name: part.FunctionCall.Name,
			Args: args,
		}
		acc.parts = append(acc.parts, &geminiAssembledPart{
			kind: geminiPartFunctionCall,
			fc:   fc,
			sig:  part.ThoughtSignature,
		})
		return
	}
	if part.Thought {
		if part.Text != "" {
			if n := len(acc.parts); acc.stream && n > 0 && acc.parts[n-1].kind == geminiPartThought && acc.parts[n-1].sig == "" {
				acc.parts[n-1].text.WriteString(part.Text)
				acc.parts[n-1].sig = part.ThoughtSignature
			} else {
				p := &geminiAssembledPart{kind: geminiPartThought, sig: part.ThoughtSignature}
				p.text.WriteString(part.Text)
				acc.parts = append(acc.parts, p)
			}
			return
		}
		acc.attachSignature(part.ThoughtSignature)
		return
	}
	if part.Text != "" {
		acc.text.WriteString(part.Text)
		emit(sink, DeltaText, part.Text)
		if n := len(acc.parts); acc.stream && n > 0 && acc.parts[n-1].kind == geminiPartText && acc.parts[n-1].sig == "" {
			acc.parts[n-1].text.WriteString(part.Text)
			acc.parts[n-1].sig = part.ThoughtSignature
		} else {
			p := &geminiAssembledPart{kind: geminiPartText, sig: part.ThoughtSignature}
			p.text.WriteString(part.Text)
			acc.parts = append(acc.parts, p)
		}
		return
	}
	// Streamed Gemini answers frequently deliver thoughtSignature on a trailing
	// empty-text part; attach it to the previous populated part because Gemini
	// rejects parts with an uninitialized data oneof on replay.
	acc.attachSignature(part.ThoughtSignature)
}

func (acc *geminiAccumulator) attachSignature(sig string) {
	if sig == "" || len(acc.parts) == 0 {
		return
	}
	last := acc.parts[len(acc.parts)-1]
	if last.sig == "" {
		last.sig = sig
	}
}

func (acc *geminiAccumulator) result(deployment string) Result {
	finish := FinishRefused
	if acc.finished {
		finish = mapGeminiFinish(acc.finishReason, len(acc.calls) > 0)
	}
	res := Result{
		Text:              acc.text.String(),
		ToolCalls:         acc.calls,
		FinishReason:      finish,
		Model:             acc.model,
		ProviderRequestID: acc.responseID,
		Usage:             mapGeminiUsage(acc.usage),
	}
	if acc.hasThought && len(acc.parts) > 0 && res.Consumable() {
		rawParts := make([]json.RawMessage, 0, len(acc.parts))
		for _, p := range acc.parts {
			raw, ok := p.raw()
			if !ok {
				rawParts = nil
				break
			}
			rawParts = append(rawParts, raw)
		}
		if len(rawParts) > 0 {
			res.Reasoning = recordGeminiReasoning(deployment, res.Model, rawParts)
		}
	}
	return res
}

// recordGeminiReasoning seals model parts for later replay on the same
// deployment. An oversized record is dropped so the turn stays valid.
func recordGeminiReasoning(deployment, model string, parts []json.RawMessage) string {
	encoded, err := json.Marshal(geminiReasoning{
		Format:     geminiReasoningFormat,
		Deployment: deployment,
		Model:      model,
		Parts:      parts,
	})
	if err != nil || len(encoded) > maxTextBytes {
		return ""
	}
	return string(encoded)
}

func summarizeGeminiDetail(raw []byte, credential string) string {
	detail := strings.TrimSpace(string(raw))
	if credential != "" {
		detail = strings.ReplaceAll(detail, credential, "[REDACTED]")
	}
	if len(detail) > 500 {
		detail = detail[:500]
	}
	return detail
}

func (a *GoogleGemini) readSingle(body io.Reader, deployment, credential string) (Result, error) {
	raw, err := io.ReadAll(io.LimitReader(body, maxGeminiBytes))
	if err != nil {
		return Result{}, classifyTransport(err)
	}
	var payload geminiResponse
	if err := json.Unmarshal(raw, &payload); err != nil {
		return Result{}, &ProviderError{Outcome: OutcomeProtocol, Class: "malformed_body", Detail: err.Error()}
	}
	acc := geminiAccumulator{stream: false, credential: credential}
	if err := acc.add(payload, nil); err != nil {
		return Result{}, err
	}
	if !acc.finished && acc.blockReason == "" {
		return Result{}, &ProviderError{Outcome: OutcomeProtocol, Class: "no_candidate", Detail: payload.ResponseID}
	}
	return acc.result(deployment), nil
}

func (a *GoogleGemini) readStream(body io.Reader, sink Sink, deployment, credential string) (Result, error) {
	scanner := eventLines(body, maxGeminiBytes)
	var (
		acc      = geminiAccumulator{stream: true, credential: credential}
		sawChunk bool
	)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		payload := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if payload == "" || payload == "[DONE]" {
			continue
		}
		var chunk geminiResponse
		if err := json.Unmarshal([]byte(payload), &chunk); err != nil {
			return Result{}, &ProviderError{Outcome: OutcomeProtocol, Class: "malformed_chunk", Detail: err.Error()}
		}
		sawChunk = true
		if err := acc.add(chunk, sink); err != nil {
			return Result{}, err
		}
	}
	if err := scanner.Err(); err != nil {
		return Result{}, classifyTransport(err)
	}
	if !sawChunk || (!acc.finished && acc.blockReason == "") {
		return Result{}, &ProviderError{
			Outcome: OutcomeUnknown,
			Class:   "incomplete_stream",
			Detail:  "stream ended before finishReason",
		}
	}
	return acc.result(deployment), nil
}

func mapGeminiFinish(reason string, hasToolCalls bool) FinishReason {
	switch reason {
	case "STOP":
		if hasToolCalls {
			return FinishToolCalls
		}
		return FinishStop
	case "MAX_TOKENS", "CONTINUATION":
		return FinishLength
	case "SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII",
		"IMAGE_SAFETY", "IMAGE_PROHIBITED_CONTENT", "IMAGE_RECITATION",
		"LANGUAGE", "ESCALATION", "PUP_LIMITED_DISABLED":
		return FinishRefused
	default:
		return FinishError
	}
}

// mapGeminiUsage converts Gemini UsageMetadata into the contract's disjoint
// components:
//   - promptTokenCount already includes cachedContentTokenCount; proto3 JSON
//     omits zero fields, so an absent cachedContentTokenCount alongside a
//     reported promptTokenCount means zero cached tokens.
//   - toolUsePromptTokenCount (server-side tool prompt input) is added into
//     InputTotalTokens when present so input is never understated.
//   - candidatesTokenCount excludes thoughtsTokenCount in Gemini, while our
//     contract bills output inclusive of reasoning tokens (matching Google's
//     output pricing), so OutputTokens = candidatesTokenCount + thoughtsTokenCount.
func mapGeminiUsage(u *geminiUsage) UsageEvidence {
	if u == nil {
		return UsageEvidence{}
	}
	var evidence UsageEvidence
	var inTotal int64
	if u.PromptTokenCount != nil {
		inTotal = *u.PromptTokenCount
		if u.ToolUsePromptTokenCount != nil {
			inTotal += *u.ToolUsePromptTokenCount
		}
		total := inTotal
		evidence.InputTotalTokens = &total
		cached := int64(0)
		if u.CachedContentTokenCount != nil {
			cached = *u.CachedContentTokenCount
		}
		evidence.InputCachedTokens = &cached
	}
	if u.CandidatesTokenCount != nil || u.ThoughtsTokenCount != nil {
		var outTotal int64
		if u.CandidatesTokenCount != nil {
			outTotal += *u.CandidatesTokenCount
		}
		if u.ThoughtsTokenCount != nil {
			thoughts := *u.ThoughtsTokenCount
			outTotal += thoughts
			evidence.ReasoningTokens = &thoughts
		}
		evidence.OutputTokens = &outTotal
	} else if u.PromptTokenCount != nil && u.TotalTokenCount != nil && *u.TotalTokenCount == inTotal {
		zero := int64(0)
		evidence.OutputTokens = &zero
	}
	return evidence
}
