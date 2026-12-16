package versionedfs

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/aliyun/alibabacloud-oss-go-sdk-v2/oss"
)

// OSSAPI is the SDK surface the adapter depends on; tests inject a fake.
type OSSAPI interface {
	ListMultipartUploads(context.Context, *oss.ListMultipartUploadsRequest, ...func(*oss.Options)) (*oss.ListMultipartUploadsResult, error)
	InitiateMultipartUpload(context.Context, *oss.InitiateMultipartUploadRequest, ...func(*oss.Options)) (*oss.InitiateMultipartUploadResult, error)
	ListParts(context.Context, *oss.ListPartsRequest, ...func(*oss.Options)) (*oss.ListPartsResult, error)
	CompleteMultipartUpload(context.Context, *oss.CompleteMultipartUploadRequest, ...func(*oss.Options)) (*oss.CompleteMultipartUploadResult, error)
	AbortMultipartUpload(context.Context, *oss.AbortMultipartUploadRequest, ...func(*oss.Options)) (*oss.AbortMultipartUploadResult, error)
	HeadObject(context.Context, *oss.HeadObjectRequest, ...func(*oss.Options)) (*oss.HeadObjectResult, error)
	GetObject(context.Context, *oss.GetObjectRequest, ...func(*oss.Options)) (*oss.GetObjectResult, error)
	PutObject(context.Context, *oss.PutObjectRequest, ...func(*oss.Options)) (*oss.PutObjectResult, error)
	DeleteObject(context.Context, *oss.DeleteObjectRequest, ...func(*oss.Options)) (*oss.DeleteObjectResult, error)
	Presign(context.Context, any, ...func(*oss.PresignOptions)) (*oss.PresignResult, error)
}

// OSS stores staging and blobs in one private bucket under creative-v2/.
// Part writes use server-signed URLs bound to key/uploadId/partNumber.
type OSS struct {
	api    OSSAPI
	bucket string
}

func NewOSS(api OSSAPI, bucket string) (*OSS, error) {
	if api == nil || bucket == "" {
		return nil, errors.New("creative media oss api and bucket are required")
	}
	return &OSS{api: api, bucket: bucket}, nil
}
func (s *OSS) Driver() string { return "oss" }
func (s *OSS) Bucket() string { return s.bucket }

func (s *OSS) InitMultipart(ctx context.Context, key, mime string) (string, error) {
	if err := validKey(key); err != nil {
		return "", err
	}
	result, err := s.api.InitiateMultipartUpload(ctx, &oss.InitiateMultipartUploadRequest{Bucket: oss.Ptr(s.bucket), Key: oss.Ptr(key), ContentType: oss.Ptr(mime)})
	if err != nil {
		return "", classify(err)
	}
	if result == nil || result.UploadId == nil || *result.UploadId == "" {
		return "", ErrUnknownResult
	}
	return *result.UploadId, nil
}
func (s *OSS) AuthorizePart(ctx context.Context, key, session string, part int, expires time.Time) (PartAuthorization, error) {
	if err := validKey(key); err != nil {
		return PartAuthorization{}, err
	}
	if session == "" || part < 1 || part > 10000 {
		return PartAuthorization{}, fmt.Errorf("%w: part authorization", ErrState)
	}
	result, err := s.api.Presign(ctx, &oss.UploadPartRequest{Bucket: oss.Ptr(s.bucket), Key: oss.Ptr(key), UploadId: oss.Ptr(session), PartNumber: int32(part)}, oss.PresignExpiration(expires))
	if err != nil {
		return PartAuthorization{}, classify(err)
	}
	headers := map[string]string{}
	for k, v := range result.SignedHeaders {
		headers[k] = v
	}
	return PartAuthorization{Number: part, Method: result.Method, URL: result.URL, Headers: headers, ExpiresAt: result.Expiration}, nil
}
func (s *OSS) ListParts(ctx context.Context, key, session string) ([]Part, error) {
	if err := validKey(key); err != nil {
		return nil, err
	}
	parts := []Part{}
	marker := int32(0)
	for {
		result, err := s.api.ListParts(ctx, &oss.ListPartsRequest{Bucket: oss.Ptr(s.bucket), Key: oss.Ptr(key), UploadId: oss.Ptr(session), MaxParts: 1000, PartNumberMarker: marker})
		if err != nil {
			return nil, classify(err)
		}
		if result == nil {
			return nil, ErrUnknownResult
		}
		for _, p := range result.Parts {
			parts = append(parts, Part{Number: int(p.PartNumber), ETag: strings.Trim(deref(p.ETag), `"`), Size: p.Size})
		}
		if !result.IsTruncated || result.NextPartNumberMarker <= marker {
			return parts, nil
		}
		marker = result.NextPartNumberMarker
	}
}
func (s *OSS) CompleteMultipart(ctx context.Context, key, session string, parts []Part) (string, error) {
	if err := validKey(key); err != nil {
		return "", err
	}
	body := &oss.CompleteMultipartUpload{}
	for _, p := range parts {
		body.Parts = append(body.Parts, oss.UploadPart{PartNumber: int32(p.Number), ETag: oss.Ptr(`"` + p.ETag + `"`)})
	}
	result, err := s.api.CompleteMultipartUpload(ctx, &oss.CompleteMultipartUploadRequest{Bucket: oss.Ptr(s.bucket), Key: oss.Ptr(key), UploadId: oss.Ptr(session), CompleteMultipartUpload: body})
	if err != nil {
		return "", classify(err)
	}
	if result == nil || deref(result.VersionId) == "" {
		return "", fmt.Errorf("%w: bucket versioning is required for fixed staging versions", ErrUnknownResult)
	}
	return *result.VersionId, nil
}
func (s *OSS) AbortMultipart(ctx context.Context, key, session string) error {
	if err := validKey(key); err != nil {
		return err
	}
	_, err := s.api.AbortMultipartUpload(ctx, &oss.AbortMultipartUploadRequest{Bucket: oss.Ptr(s.bucket), Key: oss.Ptr(key), UploadId: oss.Ptr(session)})
	if err != nil && !errors.Is(classify(err), ErrNotFound) {
		return classify(err)
	}
	return nil
}
func (s *OSS) StatCurrent(ctx context.Context, key string) (ObjectStat, error) {
	if err := validKey(key); err != nil {
		return ObjectStat{}, err
	}
	result, err := s.api.HeadObject(ctx, &oss.HeadObjectRequest{Bucket: oss.Ptr(s.bucket), Key: oss.Ptr(key)})
	if err != nil {
		return ObjectStat{}, classify(err)
	}
	if result == nil || deref(result.VersionId) == "" {
		return ObjectStat{}, fmt.Errorf("%w: bucket versioning is required for fixed versions", ErrUnknownResult)
	}
	return ObjectStat{Size: result.ContentLength, Version: *result.VersionId}, nil
}
func (s *OSS) StatVersion(ctx context.Context, key, version string) (ObjectStat, error) {
	if err := validKey(key); err != nil {
		return ObjectStat{}, err
	}
	if version == "" {
		return ObjectStat{}, ErrNotFound
	}
	result, err := s.api.HeadObject(ctx, &oss.HeadObjectRequest{Bucket: oss.Ptr(s.bucket), Key: oss.Ptr(key), VersionId: oss.Ptr(version)})
	if err != nil {
		return ObjectStat{}, classify(err)
	}
	return ObjectStat{Size: result.ContentLength, Version: version}, nil
}
func (s *OSS) OpenVersion(ctx context.Context, key, version string, rng *ByteRange) (io.ReadCloser, ObjectStat, error) {
	stat, err := s.StatVersion(ctx, key, version)
	if err != nil {
		return nil, ObjectStat{}, err
	}
	request := &oss.GetObjectRequest{Bucket: oss.Ptr(s.bucket), Key: oss.Ptr(key), VersionId: oss.Ptr(version)}
	if rng != nil {
		if rng.Start < 0 || rng.End < rng.Start || rng.End >= stat.Size {
			return nil, ObjectStat{}, ErrRange
		}
		request.Range = oss.Ptr("bytes=" + strconv.FormatInt(rng.Start, 10) + "-" + strconv.FormatInt(rng.End, 10))
		request.RangeBehavior = oss.Ptr("standard")
	}
	result, err := s.api.GetObject(ctx, request)
	if err != nil {
		return nil, ObjectStat{}, classify(err)
	}
	if result == nil || result.Body == nil {
		return nil, ObjectStat{}, ErrUnknownResult
	}
	return result.Body, stat, nil
}

// SignVersionRead signs a GET for one fixed version, for providers that only
// accept public HTTPS references. The URL is a bearer grant until it expires.
func (s *OSS) SignVersionRead(ctx context.Context, key, version string, expires time.Time) (string, error) {
	if err := validKey(key); err != nil {
		return "", err
	}
	if version == "" {
		return "", fmt.Errorf("%w: version read signature", ErrState)
	}
	result, err := s.api.Presign(ctx, &oss.GetObjectRequest{Bucket: oss.Ptr(s.bucket), Key: oss.Ptr(key), VersionId: oss.Ptr(version)}, oss.PresignExpiration(expires))
	if err != nil {
		return "", classify(err)
	}
	if result == nil || !strings.HasPrefix(result.URL, "https://") {
		return "", fmt.Errorf("%w: version read signature is not https", ErrUnknownResult)
	}
	// 内网endpoint签出的地址外部取不到；明确报错，而不是让供应商取图失败。
	if u, err := url.Parse(result.URL); err != nil || strings.Contains(u.Hostname(), "-internal.") {
		return "", fmt.Errorf("%w: version read signature uses an internal endpoint", ErrState)
	}
	return result.URL, nil
}
func (s *OSS) PublishVerified(ctx context.Context, key string, body io.Reader, size int64, mime string) (string, error) {
	if err := validKey(key); err != nil {
		return "", err
	}
	result, err := s.api.PutObject(ctx, &oss.PutObjectRequest{Bucket: oss.Ptr(s.bucket), Key: oss.Ptr(key), Body: body, ContentLength: oss.Ptr(size), ContentType: oss.Ptr(mime), ForbidOverwrite: oss.Ptr("true")})
	if err != nil {
		return "", classify(err)
	}
	if result == nil || deref(result.VersionId) == "" {
		return "", fmt.Errorf("%w: bucket versioning is required for fixed blob versions", ErrUnknownResult)
	}
	return *result.VersionId, nil
}
func (s *OSS) DeleteExact(ctx context.Context, key, version string) error {
	if err := validKey(key); err != nil {
		return err
	}
	if version == "" {
		return ErrNotFound
	}
	_, err := s.api.DeleteObject(ctx, &oss.DeleteObjectRequest{Bucket: oss.Ptr(s.bucket), Key: oss.Ptr(key), VersionId: oss.Ptr(version)})
	if err != nil && !errors.Is(classify(err), ErrNotFound) {
		return classify(err)
	}
	return nil
}
func (s *OSS) DeleteCurrent(ctx context.Context, key string) error {
	if err := validKey(key); err != nil {
		return err
	}
	// No version id: on a versioned bucket this writes a delete marker and the
	// fixed versions become noncurrent instead of disappearing.
	_, err := s.api.DeleteObject(ctx, &oss.DeleteObjectRequest{Bucket: oss.Ptr(s.bucket), Key: oss.Ptr(key)})
	if err != nil && !errors.Is(classify(err), ErrNotFound) {
		return classify(err)
	}
	return nil
}
func deref(v *string) string {
	if v == nil {
		return ""
	}
	return *v
}

// classify maps service errors to sentinels and flattens the SDK's multi-line
// error text into one diagnosable line (code, HTTP status, request id).
func classify(err error) error {
	var serviceErr *oss.ServiceError
	if errors.As(err, &serviceErr) {
		switch {
		case serviceErr.StatusCode == http.StatusNotFound || serviceErr.Code == "NoSuchKey" || serviceErr.Code == "NoSuchUpload":
			return ErrNotFound
		case serviceErr.StatusCode == http.StatusRequestedRangeNotSatisfiable:
			return ErrRange
		}
		return fmt.Errorf("oss %s (http %d, request %s): %s", serviceErr.Code, serviceErr.StatusCode, serviceErr.RequestID, strings.SplitN(serviceErr.Message, "\n", 2)[0])
	}
	return err
}

func (s *OSS) AbortMultipartAtKey(ctx context.Context, key string) error {
	if err := validKey(key); err != nil {
		return err
	}
	req := oss.ListMultipartUploadsRequest{Bucket: oss.Ptr(s.bucket), Prefix: oss.Ptr(key)}
	for {
		page, err := s.api.ListMultipartUploads(ctx, &req)
		if err != nil {
			return classify(err)
		}
		for _, u := range page.Uploads {
			if deref(u.Key) == key && deref(u.UploadId) != "" {
				if err := s.AbortMultipart(ctx, key, *u.UploadId); err != nil {
					return err
				}
			}
		}
		if !page.IsTruncated {
			return nil
		}
		if deref(req.KeyMarker) == deref(page.NextKeyMarker) && deref(req.UploadIdMarker) == deref(page.NextUploadIdMarker) {
			return ErrUnknownResult
		}
		req.KeyMarker, req.UploadIdMarker = page.NextKeyMarker, page.NextUploadIdMarker
	}
}
