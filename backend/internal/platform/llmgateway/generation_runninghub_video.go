package llmgateway

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"
)

const (
	runningHubVideoUploadConcurrency = 3
	runningHubVideoMinSubmitWindow   = 15 * time.Second
	promptRefLegendPrefix            = "\n\n参考编号说明："
	promptRefLegendSuffix            = "。按提示词描述使用对应附件，未点名的附件仍作为整体风格与内容参考。"
	promptCharacterSettingsMarker    = "\n\n角色设定：\n"
)

// RunningHubVideos 翻译 RunningHub MiniMax H3 标准视频 Model API，不自行重试或轮询。
type RunningHubVideos struct {
	runningHubClient
}

var _ GenerationAdapter = (*RunningHubVideos)(nil)

func NewRunningHubVideos(client *http.Client, baseURL string, credential func() (string, bool)) (*RunningHubVideos, error) {
	rc, err := newRunningHubClient(client, baseURL, credential)
	if err != nil {
		return nil, err
	}
	return &RunningHubVideos{runningHubClient: rc}, nil
}

type runningHubVideoRef struct {
	ref           GenerationReference
	globalOrdinal int // 1-based ordinal in req.Input.References (including text refs)
	kindIndex     int // 1-based ordinal within its GenerationKind
}

type runningHubVideoRejectError struct {
	code       string
	diagnostic string
	cause      error
}

func (e *runningHubVideoRejectError) Error() string { return e.cause.Error() }
func (e *runningHubVideoRejectError) Unwrap() error { return e.cause }

func (a *RunningHubVideos) Submit(ctx context.Context, call GenerationCall) (GenerationEvent, error) {
	body, path, err := a.requestBody(ctx, call)
	if err != nil {
		var reject *runningHubVideoRejectError
		if errors.As(err, &reject) {
			return GenerationEvent{
				EventKey:    "submit",
				Observation: GenerationObservation{State: GenerationRejected, ErrorCode: reject.code},
				Diagnostic:  reject.diagnostic,
			}, nil
		}
		return GenerationEvent{}, fmt.Errorf("%w: %w", ErrNotDispatched, err)
	}
	// 上传完成后至少保留 15 秒用于最终建单；不足时尚未向供应商派发生成任务。
	if deadline, ok := ctx.Deadline(); ok && time.Until(deadline) < runningHubVideoMinSubmitWindow {
		return GenerationEvent{}, fmt.Errorf("%w: insufficient submission time after uploads (%s left)", ErrNotDispatched, time.Until(deadline).Round(time.Second))
	}
	status, raw, err := a.do(ctx, path, "application/json", body)
	if err != nil {
		return GenerationEvent{}, fmt.Errorf("runninghub video submit: %w", err)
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

func (a *RunningHubVideos) Observe(ctx context.Context, call GenerationCall) (GenerationEvent, error) {
	t, err := a.queryTask(ctx, call.TaskID)
	if err != nil {
		return GenerationEvent{}, err
	}
	return a.event(t)
}

// 标准模型的取消能力未经确认；查询同一任务，不宣称远端已取消。
func (a *RunningHubVideos) Cancel(ctx context.Context, call GenerationCall) (GenerationEvent, error) {
	return a.Observe(ctx, call)
}

func (a *RunningHubVideos) event(t runningHubTask) (GenerationEvent, error) {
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
			return GenerationEvent{}, fmt.Errorf("%w: runninghub video result count %d", ErrProtocol, len(t.Results))
		}
		e.EventKey = "completed"
		e.RefreshableMedia = true
		e.Observation.State = GenerationCompleted
		for i, out := range t.Results {
			if !runningHubURL(out.URL, RunningHubResultHosts()) {
				return GenerationEvent{}, fmt.Errorf("%w: runninghub video output location", ErrProtocol)
			}
			if strings.ToLower(out.OutputType) != "mp4" {
				return GenerationEvent{}, fmt.Errorf("%w: runninghub video output type %s", ErrProtocol, providerToken(out.OutputType))
			}
			e.Observation.Outputs = append(e.Observation.Outputs, GenerationOutput{
				ID:    fmt.Sprintf("video-%d", i),
				Index: i,
				Kind:  GenerationVideo,
				Media: &GeneratedMedia{
					MIME:        "video/mp4",
					ByteSize:    runningHubVideoOutputMaxBytes,
					SizeIsLimit: true,
					FetchURL:    out.URL,
					ExpiresAt:   time.Now().Add(15 * time.Minute),
				},
			})
		}
	default:
		return GenerationEvent{}, fmt.Errorf("%w: runninghub video task state %s", ErrProtocol, providerToken(t.Status))
	}
	return e, nil
}

func (a *RunningHubVideos) requestBody(ctx context.Context, call GenerationCall) ([]byte, string, error) {
	req := call.Prepared.Generation().Snapshot().Request
	if req.Kind != GenerationVideo || call.Prepared.PolicyDefinition().AdapterVersion != RunningHubVideoAdapterVersion {
		return nil, "", &runningHubVideoRejectError{code: "invalid_parameter", diagnostic: "local_reject=invalid_adapter", cause: ErrCapability}
	}
	var p struct {
		GenerationMode string `json:"generation_mode"`
		AspectRatio    string `json:"aspect_ratio"`
		Resolution     string `json:"resolution"`
		Duration       string `json:"duration"`
	}
	if err := json.Unmarshal(req.Input.Parameters, &p); err != nil || p.Resolution == "" || p.Duration == "" {
		return nil, "", &runningHubVideoRejectError{code: "invalid_parameter", diagnostic: "local_reject=invalid_parameters", cause: ErrCapability}
	}

	path, err := runningHubVideoPath(req, p.GenerationMode, p.AspectRatio)
	if err != nil {
		return nil, "", err
	}

	mediaRefs, err := precheckRunningHubVideoReferences(req.Mode, req.Input.References)
	if err != nil {
		return nil, "", err
	}

	uploaded, err := a.uploadReferences(ctx, call.References, mediaRefs)
	if err != nil {
		return nil, "", err
	}

	prompt := alignRunningHubVideoPrompt(req.Input.Prompt, req.Mode, mediaRefs)
	body := map[string]any{
		"prompt":         prompt,
		"resolution":     p.Resolution,
		"duration":       p.Duration,
		"aigc_watermark": false,
	}
	switch req.Mode {
	case "text_to_video":
		body["ratio"] = p.AspectRatio
	case "multimodal_to_video":
		body["ratio"] = p.AspectRatio
		var imageURLs, videoURLs, audioURLs []string
		for i, item := range mediaRefs {
			switch item.ref.Kind {
			case GenerationImage:
				imageURLs = append(imageURLs, uploaded[i])
			case GenerationVideo:
				videoURLs = append(videoURLs, uploaded[i])
			case GenerationAudio:
				audioURLs = append(audioURLs, uploaded[i])
			}
		}
		if len(imageURLs) > 0 {
			body["imageUrls"] = imageURLs
		}
		if len(videoURLs) > 0 {
			body["videoUrls"] = videoURLs
		}
		if len(audioURLs) > 0 {
			body["audioUrls"] = audioURLs
		}
	case "image_to_video":
		body["firstFrameUrl"] = uploaded[0]
		if len(uploaded) == 2 {
			body["lastFrameUrl"] = uploaded[1]
		}
	}
	raw, err := json.Marshal(body)
	return raw, path, err
}

func runningHubVideoPath(req GenerationRequest, generationMode, ratio string) (string, error) {
	var path string
	switch req.ModelKey {
	case "minimax-h3":
		switch req.Mode {
		case "text_to_video":
			if (generationMode != "" && generationMode != "reference") || ratio == "" || ratio == "adaptive" {
				return "", &runningHubVideoRejectError{code: "invalid_parameter", diagnostic: "local_reject=invalid_ratio", cause: ErrCapability}
			}
			path = "/openapi/v2/minimax/hailuo-h3/text-to-video"
		case "multimodal_to_video":
			if (generationMode != "" && generationMode != "reference") || ratio == "" {
				return "", &runningHubVideoRejectError{code: "invalid_parameter", diagnostic: "local_reject=invalid_ratio", cause: ErrCapability}
			}
			path = "/openapi/v2/minimax/hailuo-h3/multimodal-to-video"
		case "image_to_video":
			if generationMode != "frames" || ratio != "" {
				return "", &runningHubVideoRejectError{code: "invalid_parameter", diagnostic: "local_reject=invalid_frames_parameters", cause: ErrCapability}
			}
			path = "/openapi/v2/minimax/hailuo-h3/image-to-video"
		default:
			return "", &runningHubVideoRejectError{code: "invalid_parameter", diagnostic: "local_reject=invalid_mode", cause: ErrCapability}
		}
	default:
		return "", &runningHubVideoRejectError{code: "invalid_parameter", diagnostic: "local_reject=unknown_model", cause: fmt.Errorf("%w: runninghub video model %s", ErrCapability, req.ModelKey)}
	}

	return path, nil
}

func precheckRunningHubVideoReferences(mode string, refs []GenerationReference) ([]runningHubVideoRef, error) {
	var mediaRefs []runningHubVideoRef
	counts := map[GenerationKind]int{}
	for i, ref := range refs {
		if ref.Kind == GenerationText {
			continue
		}
		_, _, maxBytes, ok := runningHubVideoUploadSpec(ref.Kind, ref.MIME)
		if !ok {
			return nil, &runningHubVideoRejectError{
				code:       "invalid_parameter",
				diagnostic: "local_reject=unsupported_reference_mime",
				cause:      fmt.Errorf("%w: reference %d (%s) unsupported format %s", ErrCapability, i, ref.RevisionID, ref.MIME),
			}
		}
		if ref.ByteSize <= 0 || ref.ByteSize > maxBytes {
			return nil, &runningHubVideoRejectError{
				code:       "invalid_parameter",
				diagnostic: "local_reject=reference_size_exceeded",
				cause:      fmt.Errorf("%w: reference %d (%s) size %d exceeds %d", ErrCapability, i, ref.RevisionID, ref.ByteSize, maxBytes),
			}
		}
		counts[ref.Kind]++
		mediaRefs = append(mediaRefs, runningHubVideoRef{
			ref:           ref,
			globalOrdinal: i + 1,
			kindIndex:     counts[ref.Kind],
		})
	}
	switch mode {
	case "text_to_video":
		if len(mediaRefs) != 0 {
			return nil, &runningHubVideoRejectError{code: "invalid_parameter", diagnostic: "local_reject=unexpected_references", cause: ErrCapability}
		}
	case "multimodal_to_video":
		if len(mediaRefs) == 0 || counts[GenerationImage] > 9 || counts[GenerationVideo] > 3 || counts[GenerationAudio] > 3 {
			return nil, &runningHubVideoRejectError{code: "invalid_parameter", diagnostic: "local_reject=reference_count_invalid", cause: ErrCapability}
		}
	case "image_to_video":
		if counts[GenerationImage] < 1 || counts[GenerationImage] > 2 || counts[GenerationVideo] > 0 || counts[GenerationAudio] > 0 {
			return nil, &runningHubVideoRejectError{code: "invalid_parameter", diagnostic: "local_reject=frames_reference_invalid", cause: ErrCapability}
		}
	default:
		return nil, &runningHubVideoRejectError{code: "invalid_parameter", diagnostic: "local_reject=invalid_mode", cause: ErrCapability}
	}
	return mediaRefs, nil
}

func runningHubVideoUploadSpec(kind GenerationKind, mime string) (ext, expectedType string, maxBytes int64, ok bool) {
	switch kind {
	case GenerationImage:
		ext = map[string]string{"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp"}[mime]
		return ext, "image", runningHubVideoImageMaxBytes, ext != ""
	case GenerationVideo:
		if mime == "video/mp4" {
			return "mp4", "video", runningHubVideoMaxBytes, true
		}
	case GenerationAudio:
		ext = map[string]string{"audio/mpeg": "mp3", "audio/wav": "wav"}[mime]
		return ext, "audio", runningHubAudioMaxBytes, ext != ""
	}
	return "", "", 0, false
}

func (a *RunningHubVideos) uploadReferences(ctx context.Context, opener GenerationReferenceOpener, mediaRefs []runningHubVideoRef) ([]string, error) {
	if len(mediaRefs) == 0 {
		return nil, nil
	}
	if opener == nil {
		return nil, fmt.Errorf("%w: generation reference reader", ErrUnavailable)
	}
	uploaded := make([]string, len(mediaRefs))
	errs := make([]error, len(mediaRefs))

	subCtx, cancel := context.WithCancel(ctx)
	defer cancel()

	sem := make(chan struct{}, runningHubVideoUploadConcurrency)
	var wg sync.WaitGroup
	for idx, item := range mediaRefs {
		wg.Add(1)
		go func(idx int, item runningHubVideoRef) {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
			case <-subCtx.Done():
				errs[idx] = subCtx.Err()
				return
			}
			defer func() { <-sem }()
			if err := subCtx.Err(); err != nil {
				errs[idx] = err
				return
			}
			started := time.Now()
			loc, err := a.verifyAndUploadReference(subCtx, opener, item.ref)
			if err != nil {
				errs[idx] = fmt.Errorf("reference %d (%s, %s, %d bytes) after %s: %w", item.globalOrdinal-1, item.ref.RevisionID, item.ref.MIME, item.ref.ByteSize, time.Since(started).Round(time.Millisecond), err)
				cancel()
				return
			}
			uploaded[idx] = loc
		}(idx, item)
	}
	wg.Wait()

	// 优先上报确定性的永久本地拒绝（如摘要篡改、格式/大小不符），避免被兄弟协程的
	// context.Canceled 掩盖而误走盲目重试。
	var firstErr, firstNonCanceled error
	for _, err := range errs {
		if err == nil {
			continue
		}
		var reject *runningHubVideoRejectError
		if errors.As(err, &reject) {
			return nil, err
		}
		if firstErr == nil {
			firstErr = err
		}
		if firstNonCanceled == nil && !errors.Is(err, context.Canceled) {
			firstNonCanceled = err
		}
	}
	if firstNonCanceled != nil {
		return nil, firstNonCanceled
	}
	if firstErr != nil {
		return nil, firstErr
	}
	return uploaded, nil
}

func (a *RunningHubVideos) verifyAndUploadReference(ctx context.Context, opener GenerationReferenceOpener, ref GenerationReference) (string, error) {
	ext, expectedType, maxBytes, ok := runningHubVideoUploadSpec(ref.Kind, ref.MIME)
	if !ok || ref.ByteSize <= 0 || ref.ByteSize > maxBytes {
		return "", &runningHubVideoRejectError{code: "invalid_parameter", diagnostic: "local_reject=invalid_reference", cause: ErrCapability}
	}
	rc, err := opener.OpenGenerationReference(ctx, ref)
	if err != nil {
		if errors.Is(err, ErrCapability) || errors.Is(err, ErrValidation) {
			return "", &runningHubVideoRejectError{code: "invalid_parameter", diagnostic: "local_reject=reference_invalid", cause: err}
		}
		if errors.Is(err, ErrConflict) || errors.Is(err, ErrNotFound) {
			return "", &runningHubVideoRejectError{code: "generation_failed", diagnostic: "local_reject=reference_unavailable", cause: err}
		}
		return "", fmt.Errorf("open: %w", err)
	}

	tmp, err := os.CreateTemp("", "runninghub-video-ref-*")
	if err != nil {
		_ = rc.Close() // 临时文件创建失败，保留原错误。
		return "", fmt.Errorf("create temp file: %w", err)
	}
	tmpPath := tmp.Name()
	defer func() {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
	}()

	hasher := sha256.New()
	written, err := io.Copy(io.MultiWriter(tmp, hasher), io.LimitReader(rc, ref.ByteSize+1))
	_ = rc.Close() // 上传前释放只读流，完整性由下方长度和摘要校验。
	if err != nil {
		return "", fmt.Errorf("read after %d bytes: %w", written, err)
	}
	gotDigest := hex.EncodeToString(hasher.Sum(nil))
	if written != ref.ByteSize || written > maxBytes || gotDigest != ref.Digest {
		return "", &runningHubVideoRejectError{
			code:       "generation_failed",
			diagnostic: "local_reject=reference_digest_mismatch",
			cause:      fmt.Errorf("%w: generation reference bytes (read %d, frozen %d, digest_match=%t)", ErrConflict, written, ref.ByteSize, gotDigest == ref.Digest),
		}
	}
	if _, err := tmp.Seek(0, io.SeekStart); err != nil {
		return "", fmt.Errorf("rewind temp file: %w", err)
	}

	var prefixBuf bytes.Buffer
	mw := multipart.NewWriter(&prefixBuf)
	boundary := mw.Boundary()
	if _, err := mw.CreateFormFile("file", "reference."+ext); err != nil {
		return "", err
	}
	prefix := prefixBuf.Bytes()
	suffix := []byte("\r\n--" + boundary + "--\r\n")
	contentLength := int64(len(prefix)) + written + int64(len(suffix))
	body := io.MultiReader(bytes.NewReader(prefix), tmp, bytes.NewReader(suffix))

	status, raw, err := a.doReader(ctx, "/openapi/v2/media/upload/binary", mw.FormDataContentType(), body, contentLength)
	if err != nil {
		return "", fmt.Errorf("runninghub upload: %w", err)
	}
	return parseRunningHubUploadResponse(status, raw, expectedType)
}

// alignRunningHubVideoPrompt 仅在协议翻译层改写画布自动生成的「参考编号说明」段落，
// 使提示词序号与 H3 分组数组（imageUrls/videoUrls/audioUrls）或首尾帧字段一致，
// 不修改创作者正文、角色设定或既有 creativecanvas 契约；所有替换文案严格短于原模板，不会扩长提示词。
func alignRunningHubVideoPrompt(prompt, mode string, mediaRefs []runningHubVideoRef) string {
	if len(mediaRefs) == 0 {
		return prompt
	}
	// 自动生成的参考编号说明只可能紧接「角色设定」段之前，或位于提示词末尾；
	// 先锚定后缀再反向寻找前缀，避免角色外貌等自由文本中的同名段落干扰。
	endPos := strings.LastIndex(prompt, promptRefLegendSuffix+promptCharacterSettingsMarker)
	if endPos < 0 && strings.HasSuffix(prompt, promptRefLegendSuffix) {
		endPos = len(prompt) - len(promptRefLegendSuffix)
	}
	if endPos < 0 {
		return prompt
	}
	start := strings.LastIndex(prompt[:endPos], promptRefLegendPrefix)
	if start < 0 {
		return prompt
	}
	legendStart := start + len(promptRefLegendPrefix)
	legend := prompt[legendStart:endPos]
	for _, item := range mediaRefs {
		var oldLabel, newTarget string
		switch item.ref.Kind {
		case GenerationImage:
			oldLabel = fmt.Sprintf("[图%d] 对应附件第 %d 项", item.kindIndex, item.globalOrdinal)
			if mode == "image_to_video" {
				if item.kindIndex == 1 {
					newTarget = "[图1] 对应首帧图"
				} else {
					newTarget = fmt.Sprintf("[图%d] 对应尾帧图", item.kindIndex)
				}
			} else {
				newTarget = fmt.Sprintf("[图%d] 对应参考图 %d", item.kindIndex, item.kindIndex)
			}
		case GenerationVideo:
			oldLabel = fmt.Sprintf("[视频%d] 对应附件第 %d 项", item.kindIndex, item.globalOrdinal)
			newTarget = fmt.Sprintf("[视频%d] 对应参考视频 %d", item.kindIndex, item.kindIndex)
		case GenerationAudio:
			oldLabel = fmt.Sprintf("[音频%d] 对应附件第 %d 项", item.kindIndex, item.globalOrdinal)
			newTarget = fmt.Sprintf("[音频%d] 对应参考音频 %d", item.kindIndex, item.kindIndex)
		default:
			continue
		}
		legend = strings.Replace(legend, oldLabel, newTarget, 1)
	}
	return prompt[:legendStart] + legend + prompt[endPos:]
}
