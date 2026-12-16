package llmgateway

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"image"
	"image/draw"
	"image/jpeg"
	"image/png"
	"io"
	"mime/multipart"
	"net/http"
	"net/url"
	"strings"
	"time"

	"golang.org/x/image/webp"
)

const (
	runningHubWebPMaxDimension   = 16384
	runningHubWebPMaxPixels      = 64_000_000
	runningHubWebPPreferredBytes = 10 << 20
)

// runningHubClient 封装 RunningHub 标准 Model API 的共享无重定向 HTTPS 传输与协议解析。
type runningHubClient struct {
	client     *http.Client
	baseURL    string
	credential func() (string, bool)
}

func newRunningHubClient(client *http.Client, baseURL string, credential func() (string, bool)) (runningHubClient, error) {
	u, err := url.Parse(baseURL)
	if err != nil || u.Scheme != "https" || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || client == nil || credential == nil {
		return runningHubClient{}, ErrValidation
	}
	c := *client
	c.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return runningHubClient{client: &c, baseURL: strings.TrimRight(baseURL, "/"), credential: credential}, nil
}

// RunningHubImages 只翻译标准Model API，不接工作流，不自行重试或轮询。
type RunningHubImages struct {
	runningHubClient
}

var _ GenerationAdapter = (*RunningHubImages)(nil)

func NewRunningHubImages(client *http.Client, baseURL string, credential func() (string, bool)) (*RunningHubImages, error) {
	rc, err := newRunningHubClient(client, baseURL, credential)
	if err != nil {
		return nil, err
	}
	return &RunningHubImages{runningHubClient: rc}, nil
}

// RunningHubResultHosts 是 RunningHub 生成结果（图像与视频）精确 HTTPS 取件主机的单一真源。
func RunningHubResultHosts() []string {
	// H3 多模态任务也会返回香港 CDN 地址，区别于上传接口的 switch 主机。
	return append(runningHubSharedHosts(), "rh-hk-images.xiaoyaoyou.com")
}

func runningHubSharedHosts() []string {
	return []string{
		"rh-hk-images-1252422369.cos.ap-hongkong.myqcloud.com",
		"rh-images-1252422369.cos.ap-beijing.myqcloud.com",
		"rh-images-switch-1252422369.cos.ap-guangzhou.myqcloud.com",
		"rh-images.xiaoyaoyou.com",
	}
}

func RunningHubImageHosts() []string {
	return RunningHubResultHosts()
}

func runningHubUploadHosts() []string {
	// 香港区上传地址已实测；不据此扩展生成结果的取件白名单。
	return append(runningHubSharedHosts(), "rh-hk-images-switch.xiaoyaoyou.com")
}
func runningHubURL(raw string, hosts []string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Fragment != "" || u.Port() != "" && u.Port() != "443" {
		return false
	}
	for _, host := range hosts {
		if strings.EqualFold(u.Hostname(), host) {
			return true
		}
	}
	return false
}

type runningHubTask struct {
	TaskID    string `json:"taskId"`
	Status    string `json:"status"`
	ErrorCode string `json:"errorCode"`
	Results   []struct {
		URL        string `json:"url"`
		OutputType string `json:"outputType"`
	} `json:"results"`
}

func (a *RunningHubImages) Submit(ctx context.Context, call GenerationCall) (GenerationEvent, error) {
	body, path, err := a.requestBody(ctx, call)
	if err != nil {
		return GenerationEvent{}, fmt.Errorf("%w: %w", ErrNotDispatched, err)
	}
	// 上传共用有界阶段，但最终创建任务至少保留15秒；不足时尚未创建生成任务。
	if deadline, ok := ctx.Deadline(); ok && time.Until(deadline) < 15*time.Second {
		return GenerationEvent{}, fmt.Errorf("%w: insufficient submission time after uploads (%s left)", ErrNotDispatched, time.Until(deadline).Round(time.Second))
	}
	status, raw, err := a.do(ctx, path, "application/json", body)
	if err != nil {
		return GenerationEvent{}, fmt.Errorf("runninghub submit: %w", err)
	}
	t, rejected, err := parseRunningHubSubmitResponse(status, raw)
	if err != nil {
		return GenerationEvent{}, err
	}
	if rejected != nil {
		return *rejected, nil
	}
	return a.event(t)
}
func (a *RunningHubImages) Observe(ctx context.Context, call GenerationCall) (GenerationEvent, error) {
	t, err := a.queryTask(ctx, call.TaskID)
	if err != nil {
		return GenerationEvent{}, err
	}
	return a.event(t)
}

func plainRunningHubRejection(raw []byte) bool {
	switch strings.ToLower(strings.TrimSpace(string(raw))) {
	case "", "unauthorized", "forbidden", "payment", "payment required":
		return true
	default:
		return false
	}
}

func parseRunningHubSubmitResponse(status int, raw []byte) (runningHubTask, *GenerationEvent, error) {
	var t runningHubTask
	// 仅明确拒收允许重试或切备。非结构化鉴权响应只兼容已知纯文本，
	// 避免部分反序列化、任务号类型漂移或截断 JSON 被 HTTP 状态掩盖。
	authFailure := status == http.StatusUnauthorized || status == http.StatusForbidden || status == http.StatusPaymentRequired
	if json.Unmarshal(raw, &t) != nil {
		if !authFailure || !plainRunningHubRejection(raw) {
			return runningHubTask{}, nil, fmt.Errorf("%w: runninghub submit answer status=%d not decodable", ErrProtocol, status)
		}
	}
	if t.TaskID == "" && (len(t.Results) != 0 || (t.Status != "" && t.Status != "FAILED")) {
		return runningHubTask{}, nil, fmt.Errorf("%w: runninghub submit status=%d missing task id", ErrProtocol, status)
	}
	if authFailure {
		code := "credential_refused"
		if status == http.StatusPaymentRequired {
			code = "insufficient_balance"
		}
		if t.TaskID != "" || (t.ErrorCode != "" && runningHubError(t.ErrorCode) != code) {
			return runningHubTask{}, nil, fmt.Errorf("%w: runninghub submit conflicting http_status=%d", ErrProtocol, status)
		}
		ev := GenerationEvent{EventKey: "submit", Observation: GenerationObservation{State: GenerationRejected, ErrorCode: code}, Diagnostic: fmt.Sprintf("http_status=%d", status)}
		return runningHubTask{}, &ev, nil
	}
	diagnostic := fmt.Sprintf("http_status=%d provider_error=%s", status, providerToken(t.ErrorCode))
	// 5xx 及非 200/4xx 状态绝不按未受理拒收处理，保留受理未知以杜绝重复建单。
	if status >= 500 || (status != http.StatusOK && status < 400) {
		return runningHubTask{}, nil, fmt.Errorf("%w: runninghub submit %s", ErrProtocol, diagnostic)
	}
	// 只有明确的未受理错误才归零；5xx、空任务和未知错误保留受理未知。
	// 限流类（415实例占满、421共享并发、1003频率、1011繁忙）官方要求客户端排队
	// 重试，且没有任务ID；已受理的排队/运行中是813/804，不在此列。
	if t.TaskID == "" {
		code := runningHubError(t.ErrorCode)
		if code == "credential_refused" || code == "insufficient_balance" || code == "invalid_parameter" || code == "content_rejected" || code == "rate_limited" {
			ev := GenerationEvent{EventKey: "submit", Observation: GenerationObservation{State: GenerationRejected, ErrorCode: code}, Diagnostic: diagnostic}
			return runningHubTask{}, &ev, nil
		}
		return runningHubTask{}, nil, fmt.Errorf("%w: runninghub submission outcome %s", ErrProtocol, diagnostic)
	}
	if status != http.StatusOK {
		return runningHubTask{}, nil, fmt.Errorf("%w: runninghub submit %s", ErrProtocol, diagnostic)
	}
	return t, nil, nil
}

func (c *runningHubClient) queryTask(ctx context.Context, taskID string) (runningHubTask, error) {
	if taskID == "" {
		return runningHubTask{}, ErrValidation
	}
	raw, err := json.Marshal(map[string]string{"taskId": taskID})
	if err != nil {
		return runningHubTask{}, err
	}
	status, raw, err := c.do(ctx, "/openapi/v2/query", "application/json", raw)
	if err != nil {
		return runningHubTask{}, fmt.Errorf("runninghub query: %w", err)
	}
	var t runningHubTask
	if status != http.StatusOK || json.Unmarshal(raw, &t) != nil || t.TaskID != taskID {
		return runningHubTask{}, fmt.Errorf("%w: runninghub query answer status=%d task_matches=%t", ErrProtocol, status, t.TaskID == taskID)
	}
	return t, nil
}

// 标准模型的取消能力未经确认；查询同一任务，不宣称远端已取消。
func (a *RunningHubImages) Cancel(ctx context.Context, call GenerationCall) (GenerationEvent, error) {
	return a.Observe(ctx, call)
}

// 上游已受理且完成，地址被本地策略拒绝时保留任务身份，停止查询和切换供应商。
func blockedRunningHubResult(taskID, location string) (GenerationEvent, error) {
	if location == "" {
		return GenerationEvent{}, fmt.Errorf("%w: runninghub missing output location", ErrProtocol)
	}
	return GenerationEvent{
		EventKey:    "result_blocked",
		Observation: GenerationObservation{State: GenerationFailed, TaskID: taskID, ErrorCode: GenerationResultBlocked},
		Diagnostic:  "result_origin=" + locationOrigin(location),
	}, nil
}

func (a *RunningHubImages) event(t runningHubTask) (GenerationEvent, error) {
	e := GenerationEvent{Observation: GenerationObservation{TaskID: t.TaskID}}
	switch t.Status {
	case "QUEUED", "RUNNING":
		e.EventKey = "running"
		e.Observation.State = GenerationRunning
	case "FAILED":
		e.EventKey = "failed"
		e.Observation.State = GenerationFailed
		e.Observation.ErrorCode = runningHubError(t.ErrorCode)
		e.Diagnostic = "provider_error=" + providerToken(t.ErrorCode)
	case "SUCCESS":
		if len(t.Results) != 1 {
			return GenerationEvent{}, fmt.Errorf("%w: runninghub result count %d", ErrProtocol, len(t.Results))
		}
		e.EventKey = "completed"
		e.RefreshableMedia = true
		e.Observation.State = GenerationCompleted
		for i, out := range t.Results {
			if !runningHubURL(out.URL, RunningHubImageHosts()) {
				return blockedRunningHubResult(t.TaskID, out.URL)
			}
			mime := map[string]string{"png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "webp": "image/webp"}[strings.ToLower(out.OutputType)]
			if mime == "" {
				return GenerationEvent{}, fmt.Errorf("%w: runninghub output type %s", ErrProtocol, providerToken(out.OutputType))
			}
			// 一次任务单张输出；身份不依赖可轮换的签名URL。
			id := fmt.Sprintf("image-%d", i)
			e.Observation.Outputs = append(e.Observation.Outputs, GenerationOutput{ID: id, Index: i, Kind: GenerationImage, Media: &GeneratedMedia{MIME: mime, ByteSize: 25 << 20, SizeIsLimit: true, FetchURL: out.URL, ExpiresAt: time.Now().Add(15 * time.Minute)}})
		}
	default:
		return GenerationEvent{}, fmt.Errorf("%w: runninghub task state %s", ErrProtocol, providerToken(t.Status))
	}
	// 官方query没有费用维度：保持Usage为空，由真实账单完成核算。
	return e, nil
}
func runningHubError(code string) string {
	switch code {
	case "412", "802", "811", "1002", "1014":
		return "credential_refused"
	case "416", "812":
		return "insufficient_balance"
	case "301", "433", "803", "809", "1007", "1008", "1009", "1101":
		return "invalid_parameter"
	case "1501", "1505":
		return "content_rejected"
	case "415", "421", "1003", "1011":
		return "rate_limited"
	case "1006", "1504":
		return "execution_timeout"
	case "1005", "1010", "1012":
		return "server_error"
	default:
		return "generation_failed"
	}
}
func (a *RunningHubImages) requestBody(ctx context.Context, call GenerationCall) ([]byte, string, error) {
	req := call.Prepared.Generation().Snapshot().Request
	if req.Kind != GenerationImage || call.Prepared.PolicyDefinition().AdapterVersion != RunningHubImageAdapterVersion {
		return nil, "", ErrCapability
	}
	var p struct {
		AspectRatio string `json:"aspect_ratio"`
		Resolution  string `json:"resolution"`
		Quality     string `json:"quality"`
		Count       int    `json:"count"`
		Background  string `json:"background"`
	}
	if json.Unmarshal(req.Input.Parameters, &p) != nil || p.Count != 1 {
		return nil, "", fmt.Errorf("%w: runninghub image parameters", ErrCapability)
	}
	gpt25, gpt26 := isRunningHubGPT25(req.ModelKey), isRunningHubGPT26(req.ModelKey)
	if gpt25 || gpt26 {
		if p.Background != "auto" && p.Background != "opaque" && p.Background != "transparent" {
			return nil, "", fmt.Errorf("%w: runninghub image background", ErrCapability)
		}
	} else if p.Background != "auto" {
		return nil, "", fmt.Errorf("%w: runninghub image parameters", ErrCapability)
	}
	modelPath, edit := "", "image-to-image"
	switch req.ModelKey {
	case "gpt-image-2":
		modelPath = "rhart-image-g-2-official"
	case "gpt-image-2.5-sunburst":
		modelPath = "rhart-image-g-2.5-official-token/sunburst"
		edit = "edit"
	case "gpt-image-2.5-flare":
		modelPath = "rhart-image-g-2.5-official-token/flare"
		edit = "edit"
	case "gpt-image-2.6-sunburst":
		modelPath = "rhart-image-g-2.6-official-token/sunburst"
		edit = "edit"
	case "gpt-image-2.6-flare":
		modelPath = "rhart-image-g-2.6-official-token/flare"
		edit = "edit"
	case "nano-banana-pro":
		modelPath = "rhart-image-n-pro-official"
		edit = "edit"
	case "nano-banana-2":
		modelPath = "rhart-image-n-g31-flash-official"
	case "nano-banana-2.1":
		modelPath = "rhart-image-n-nb21"
	default:
		return nil, "", fmt.Errorf("%w: runninghub model %s", ErrCapability, req.ModelKey)
	}
	var body map[string]any
	switch {
	case gpt26:
		if p.Quality == "" {
			return nil, "", fmt.Errorf("%w: runninghub image quality", ErrCapability)
		}
		size, err := gptImagePixelSize(p.AspectRatio, p.Resolution)
		if err != nil {
			return nil, "", fmt.Errorf("%w: runninghub image size: %w", ErrCapability, err)
		}
		body = map[string]any{
			"prompt":       req.Input.Prompt,
			"size":         size,
			"quality":      p.Quality,
			"background":   p.Background,
			"outputFormat": "png",
		}
	case gpt25:
		if p.AspectRatio == "" || p.AspectRatio == "auto" || p.Resolution == "" || p.Quality == "" {
			return nil, "", fmt.Errorf("%w: runninghub image parameters", ErrCapability)
		}
		body = map[string]any{
			"prompt":       req.Input.Prompt,
			"aspectRatio":  p.AspectRatio,
			"resolution":   strings.ToLower(p.Resolution),
			"quality":      p.Quality,
			"background":   p.Background,
			"outputFormat": "png",
		}
	default:
		body = map[string]any{"prompt": req.Input.Prompt, "aspectRatio": p.AspectRatio, "resolution": strings.ToLower(p.Resolution)}
		if req.ModelKey == "gpt-image-2" {
			body["quality"] = p.Quality
		}
	}
	maxUploadBytes := runningHubMaxUploadBytes(req.ModelKey)
	var urls []string
	for i, ref := range req.Input.References {
		if ref.Kind == GenerationText {
			continue
		}
		data, err := readGenerationReference(ctx, call.References, ref)
		if err != nil {
			return nil, "", fmt.Errorf("reference %d (%s) read: %w", i, ref.RevisionID, err)
		}
		uploadData, uploadMIME := data, ref.MIME
		if ref.MIME == "image/webp" && runningHubRequiresWebPTranscode(req.ModelKey) {
			uploadData, uploadMIME, err = transcodeRunningHubWebP(data, maxUploadBytes)
			if err != nil {
				return nil, "", fmt.Errorf("reference %d (%s, %s, %d bytes) transcode: %w", i, ref.RevisionID, ref.MIME, len(data), err)
			}
		}
		started := time.Now()
		location, err := a.upload(ctx, uploadData, uploadMIME, maxUploadBytes)
		if err != nil {
			format := uploadMIME
			if uploadMIME != ref.MIME {
				format = ref.MIME + "->" + uploadMIME
			}
			return nil, "", fmt.Errorf("reference %d (%s, %s, %d bytes) upload after %s: %w", i, ref.RevisionID, format, len(uploadData), time.Since(started).Round(time.Millisecond), err)
		}
		urls = append(urls, location)
	}
	operation := "text-to-image"
	if len(urls) > 0 {
		operation = edit
		body["imageUrls"] = urls
	}
	raw, err := json.Marshal(body)
	return raw, "/openapi/v2/" + modelPath + "/" + operation, err
}

func runningHubRequiresWebPTranscode(model string) bool {
	switch model {
	case "nano-banana-pro", "nano-banana-2", "nano-banana-2.1":
		return true
	default:
		return false
	}
}

func runningHubMaxUploadBytes(model string) int {
	if model == "nano-banana-2.1" {
		return 10 << 20
	}
	return 25 << 20
}

// transcodeRunningHubWebP converts a WebP reference image into PNG (or JPEG if
// lossless PNG exceeds the preferred 10 MiB budget) for RunningHub Nano Banana
// endpoints whose API contract declares only JPG/PNG inputs.
func transcodeRunningHubWebP(data []byte, maxBytes int) ([]byte, string, error) {
	if maxBytes <= 0 {
		return nil, "", fmt.Errorf("%w: invalid runninghub upload budget", ErrCapability)
	}
	cfg, err := webp.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		return nil, "", fmt.Errorf("%w: decode webp header: %v", ErrCapability, err)
	}
	if cfg.Width <= 0 || cfg.Height <= 0 ||
		cfg.Width > runningHubWebPMaxDimension || cfg.Height > runningHubWebPMaxDimension ||
		int64(cfg.Width)*int64(cfg.Height) > runningHubWebPMaxPixels {
		return nil, "", fmt.Errorf("%w: webp dimensions %dx%d exceed limit", ErrCapability, cfg.Width, cfg.Height)
	}
	img, err := webp.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, "", fmt.Errorf("%w: decode webp: %v", ErrCapability, err)
	}
	return encodeRunningHubTranscodedImage(img, maxBytes)
}

func encodeRunningHubTranscodedImage(img image.Image, maxBytes int) ([]byte, string, error) {
	return encodeRunningHubTranscodedImageWithBudget(img, maxBytes, min(maxBytes, runningHubWebPPreferredBytes))
}

func encodeRunningHubTranscodedImageWithBudget(img image.Image, maxBytes, preferredBytes int) ([]byte, string, error) {
	if maxBytes <= 0 || preferredBytes <= 0 {
		return nil, "", fmt.Errorf("%w: invalid runninghub upload budget", ErrCapability)
	}
	var pngBuf bytes.Buffer
	if err := png.Encode(&pngBuf, img); err != nil {
		return nil, "", fmt.Errorf("%w: encode png: %v", ErrCapability, err)
	}
	if pngBuf.Len() <= preferredBytes {
		return pngBuf.Bytes(), "image/png", nil
	}
	opaqueImg := flattenOntoWhite(img)
	var jpeg85 []byte
	for _, quality := range []int{92, 85} {
		var jpgBuf bytes.Buffer
		if err := jpeg.Encode(&jpgBuf, opaqueImg, &jpeg.Options{Quality: quality}); err != nil {
			return nil, "", fmt.Errorf("%w: encode jpeg q=%d: %v", ErrCapability, quality, err)
		}
		if jpgBuf.Len() <= preferredBytes {
			return jpgBuf.Bytes(), "image/jpeg", nil
		}
		if quality == 85 {
			jpeg85 = jpgBuf.Bytes()
		}
	}
	var bestData []byte
	var bestMIME string
	if pngBuf.Len() <= maxBytes {
		bestData, bestMIME = pngBuf.Bytes(), "image/png"
	}
	if len(jpeg85) > 0 && len(jpeg85) <= maxBytes && (bestData == nil || len(jpeg85) < len(bestData)) {
		bestData, bestMIME = jpeg85, "image/jpeg"
	}
	if bestData != nil {
		return bestData, bestMIME, nil
	}
	return nil, "", fmt.Errorf("%w: transcoded webp exceeds %d-byte limit (png=%d, jpeg85=%d)", ErrCapability, maxBytes, pngBuf.Len(), len(jpeg85))
}

func flattenOntoWhite(img image.Image) image.Image {
	type opaquer interface {
		Opaque() bool
	}
	if o, ok := img.(opaquer); ok && o.Opaque() {
		return img
	}
	bounds := img.Bounds()
	dst := image.NewRGBA(image.Rect(0, 0, bounds.Dx(), bounds.Dy()))
	draw.Draw(dst, dst.Bounds(), image.White, image.Point{}, draw.Src)
	draw.Draw(dst, dst.Bounds(), img, bounds.Min, draw.Over)
	return dst
}

func (a *RunningHubImages) upload(ctx context.Context, data []byte, mime string, maxBytes int) (string, error) {
	ext := map[string]string{"image/png": "png", "image/jpeg": "jpg", "image/webp": "webp"}[mime]
	if ext == "" || maxBytes <= 0 {
		return "", fmt.Errorf("%w: runninghub upload format", ErrCapability)
	}
	if len(data) > maxBytes {
		return "", fmt.Errorf("%w: runninghub upload exceeds %d-byte limit (%d bytes)", ErrCapability, maxBytes, len(data))
	}
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	part, err := writer.CreateFormFile("file", "reference."+ext)
	if err != nil {
		return "", err
	}
	if _, err = part.Write(data); err != nil {
		return "", err
	}
	if err = writer.Close(); err != nil {
		return "", err
	}
	status, raw, err := a.do(ctx, "/openapi/v2/media/upload/binary", writer.FormDataContentType(), body.Bytes())
	if err != nil {
		return "", fmt.Errorf("runninghub upload: %w", err)
	}
	return parseRunningHubUploadResponse(status, raw, "image")
}

func parseRunningHubUploadResponse(status int, raw []byte, expectedType string) (string, error) {
	var out struct {
		Code *int `json:"code"`
		Data struct {
			Type string `json:"type"`
			URL  string `json:"download_url"`
		} `json:"data"`
	}
	uploadHosts := runningHubUploadHosts()
	if status != http.StatusOK || json.Unmarshal(raw, &out) != nil {
		return "", fmt.Errorf("%w: runninghub upload answer status=%d", ErrProtocol, status)
	}
	if out.Code == nil || *out.Code != 0 {
		code := "none"
		if out.Code != nil {
			code = fmt.Sprint(*out.Code)
		}
		return "", fmt.Errorf("%w: runninghub upload answer code=%s", ErrProtocol, code)
	}
	if out.Data.Type != expectedType || !runningHubURL(out.Data.URL, uploadHosts) {
		return "", fmt.Errorf("%w: runninghub upload answer type=%s location=%s", ErrProtocol, providerToken(out.Data.Type), locationOrigin(out.Data.URL))
	}
	return out.Data.URL, nil
}

func (c *runningHubClient) do(ctx context.Context, path, contentType string, body []byte) (int, []byte, error) {
	return c.doReader(ctx, path, contentType, bytes.NewReader(body), int64(len(body)))
}

func (c *runningHubClient) doReader(ctx context.Context, path, contentType string, body io.Reader, contentLength int64) (int, []byte, error) {
	key, ok := c.credential()
	if !ok || key == "" {
		return 0, nil, fmt.Errorf("%w: runninghub credential unavailable", ErrNotDispatched)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+path, body)
	if err != nil {
		return 0, nil, fmt.Errorf("%w: runninghub request", ErrNotDispatched)
	}
	if contentLength >= 0 {
		req.ContentLength = contentLength
	}
	req.Header.Set("Authorization", "Bearer "+key)
	req.Header.Set("Content-Type", contentType)
	resp, err := generationHTTPDo(c.client, req)
	if err != nil {
		return 0, nil, fmt.Errorf("%w: runninghub transport", err)
	}
	defer func() { _ = resp.Body.Close() }()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, (1<<20)+1))
	if err != nil || len(raw) > 1<<20 {
		return 0, nil, fmt.Errorf("%w: runninghub answer body status=%d unreadable or too large", ErrProtocol, resp.StatusCode)
	}
	return resp.StatusCode, raw, nil
}

// locationOrigin 只保留供应商地址的scheme与主机，路径和查询可能含签名，不进日志。
func locationOrigin(raw string) string {
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" {
		return "unparseable"
	}
	origin := u.Scheme + "://" + u.Host
	if len(origin) > 128 {
		return origin[:128]
	}
	return origin
}
