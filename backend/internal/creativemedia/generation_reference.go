package creativemedia

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
	"github.com/samson/customer-manage-platform/backend/internal/platform/versionedfs"
)

// GenerationSource 是画布按发送顺序给出的参考身份；字节与摘要由本包从存储读出。
type GenerationSource struct {
	RevisionID string
	Role       string
}

// GenerationReferencesInTx 把画布参考固定为Gateway参考：摘要、MIME和大小只取自
// 已就绪的original对象（文字取正文），并要求生成用途授权。顺序与重复条目保持原样。
func (s *Service) GenerationReferencesInTx(ctx context.Context, tx store.TxAccountScope, sources []GenerationSource) ([]llmgateway.GenerationReference, error) {
	out := make([]llmgateway.GenerationReference, 0, len(sources))
	for _, src := range sources {
		rev, err := creativecontent.RequireGenerationReferenceRow(ctx, tx, tx.QueryRow, src.RevisionID)
		if err != nil {
			return nil, err
		}
		ref := llmgateway.GenerationReference{Role: src.Role, RevisionID: src.RevisionID, Kind: llmgateway.GenerationKind(rev.Kind)}
		if rev.Kind == "text" {
			if rev.Payload.Body == nil {
				return nil, llmgateway.ErrConflict
			}
			sum := sha256.Sum256([]byte(*rev.Payload.Body))
			ref.Digest, ref.MIME, ref.ByteSize = hex.EncodeToString(sum[:]), "text/plain", int64(len(*rev.Payload.Body))
			out = append(out, ref)
			continue
		}
		for _, m := range rev.Media {
			if m.Role != "original" {
				continue
			}
			var digest string
			if err := tx.QueryRow(ctx, "creative_blobs", "sha256", "id=$2 AND state='ready'", m.BlobID).Scan(&digest); err != nil {
				return nil, err
			}
			ref.Digest, ref.MIME, ref.ByteSize = strings.TrimPrefix(digest, "sha256-"), m.Mime, m.ByteSize
		}
		if ref.Digest == "" {
			return nil, creativecontent.ErrNotFound
		}
		out = append(out, ref)
	}
	return out, nil
}

// GenerationReaderInTx 是事务内的可信事实端口，供准入预检在同一事务里读取，
// 不另开连接。语义与 GenerationReaderFor 相同。
func (s *Service) GenerationReaderInTx(tx store.TxAccountScope) llmgateway.GenerationMediaReader {
	return txGenerationReader{tx: tx}
}

type txGenerationReader struct{ tx store.TxAccountScope }

func (r txGenerationReader) ResolveGenerationMedia(ctx context.Context, ref llmgateway.GenerationReference) (llmgateway.GenerationMediaMetadata, error) {
	// 文字参考只有身份事实；正文已由画布编入提示词。
	if ref.Kind == llmgateway.GenerationText {
		rev, err := creativecontent.RequireGenerationReferenceRow(ctx, r.tx, r.tx.QueryRow, ref.RevisionID)
		if err != nil {
			return llmgateway.GenerationMediaMetadata{}, err
		}
		if rev.Kind != "text" || rev.Payload.Body == nil {
			return llmgateway.GenerationMediaMetadata{}, llmgateway.ErrConflict
		}
		sum := sha256.Sum256([]byte(*rev.Payload.Body))
		if hex.EncodeToString(sum[:]) != ref.Digest || ref.MIME != "text/plain" || int64(len(*rev.Payload.Body)) != ref.ByteSize {
			return llmgateway.GenerationMediaMetadata{}, llmgateway.ErrConflict
		}
		return llmgateway.GenerationMediaMetadata{RevisionID: ref.RevisionID, Digest: ref.Digest, ExtractorVersion: FactsExtractorVersion, Kind: ref.Kind, MIME: ref.MIME, ByteSize: ref.ByteSize}, nil
	}
	if err := validGenerationReference(ref); err != nil {
		return llmgateway.GenerationMediaMetadata{}, err
	}
	rev, err := creativecontent.RequireGenerationReferenceRow(ctx, r.tx, r.tx.QueryRow, ref.RevisionID)
	if err != nil {
		return llmgateway.GenerationMediaMetadata{}, err
	}
	return resolveGenerationMedia(ctx, r.tx, rev, ref)
}

// GenerationReferenceOpenerFor 绑定一个账号，按冻结身份打开参考original对象的字节，
// 供Adapter在Submit时外发。每次打开重查生成用途授权，并登记短期读pin防止对象被回收。
func (s *Service) GenerationReferenceOpenerFor(scope store.AccountScope) llmgateway.GenerationReferenceOpener {
	return &referenceOpener{svc: s, scope: scope}
}

type referenceOpener struct {
	svc   *Service
	scope store.AccountScope
}

// translateReferenceOpenError 在媒体层面向 Gateway 的边界将确定性撤权、缺失与对象尺寸不符
// 双层包装为 llmgateway.ErrNotFound，同时保留原 creativecontent 语义；对象存储瞬时故障保持原样可重试。
func translateReferenceOpenError(err error) error {
	if err == nil {
		return nil
	}
	if errors.Is(err, creativecontent.ErrUsageDenied) ||
		errors.Is(err, creativecontent.ErrNotFound) ||
		errors.Is(err, creativecontent.ErrMissingRoot) ||
		errors.Is(err, store.ErrNoRows) ||
		errors.Is(err, versionedfs.ErrNotFound) {
		return fmt.Errorf("%w: %w", llmgateway.ErrNotFound, err)
	}
	return err
}

func (o *referenceOpener) OpenGenerationReference(ctx context.Context, ref llmgateway.GenerationReference) (io.ReadCloser, error) {
	key, version, _, err := o.pin(ctx, ref, o.svc.cfg.ReadPinTTL)
	if err != nil {
		return nil, translateReferenceOpenError(err)
	}
	body, stat, err := o.svc.adapter.OpenVersion(ctx, key, version, nil)
	if err != nil {
		return nil, translateReferenceOpenError(fmt.Errorf("object storage open: %w", err))
	}
	if stat.Size != ref.ByteSize {
		_ = body.Close()
		return nil, translateReferenceOpenError(fmt.Errorf("%w: stored object size %d != frozen %d", creativecontent.ErrNotFound, stat.Size, ref.ByteSize))
	}
	return body, nil
}

// referenceLinkTTL 覆盖供应商受理后取参考图的窗口；读pin同样长，地址有效期内对象不被回收。
const referenceLinkTTL = 10 * time.Minute

// versionReadSigner 只有能签公网只读地址的存储驱动实现（OSS）；本地驱动不支持。
type versionReadSigner interface {
	SignVersionRead(ctx context.Context, key, version string, expires time.Time) (string, error)
}

// LinkGenerationReference 与打开字节走同一套授权与冻结身份复核，再给出固定版本的签名地址。
func (o *referenceOpener) LinkGenerationReference(ctx context.Context, ref llmgateway.GenerationReference) (string, error) {
	signer, ok := o.svc.adapter.(versionReadSigner)
	if !ok {
		return "", fmt.Errorf("%w: %s storage cannot sign public reference links", llmgateway.ErrUnavailable, o.svc.adapter.Driver())
	}
	key, version, expiresAt, err := o.pin(ctx, ref, referenceLinkTTL)
	if err != nil {
		return "", translateReferenceOpenError(err)
	}
	stat, err := o.svc.adapter.StatVersion(ctx, key, version)
	if err != nil {
		return "", translateReferenceOpenError(fmt.Errorf("object storage stat: %w", err))
	}
	if stat.Size != ref.ByteSize {
		return "", translateReferenceOpenError(fmt.Errorf("%w: stored object size %d != frozen %d", creativecontent.ErrNotFound, stat.Size, ref.ByteSize))
	}
	location, err := signer.SignVersionRead(ctx, key, version, expiresAt)
	if err != nil {
		return "", fmt.Errorf("object storage sign: %w", err)
	}
	return location, nil
}

// pin 复查生成用途授权与冻结身份，在共享屏障与行共享锁下登记读pin，返回固定对象版本与精确到期时刻。
func (o *referenceOpener) pin(ctx context.Context, ref llmgateway.GenerationReference, ttl time.Duration) (string, string, time.Time, error) {
	if err := validGenerationReference(ref); err != nil {
		return "", "", time.Time{}, fmt.Errorf("reference identity: %w", err)
	}
	var key, version string
	var expiresAt time.Time
	err := o.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		// Shared account barrier + FOR SHARE blob lock serialize against GC's
		// LockCreativeWrite + FOR UPDATE deleting mark, closing the TOCTOU window.
		if err := tx.LockCreativeRead(ctx); err != nil {
			return err
		}
		rev, err := creativecontent.RequireGenerationReferenceRow(ctx, tx, tx.QueryRowForShare, ref.RevisionID)
		if err != nil {
			return fmt.Errorf("revision or generation grant: %w", err)
		}
		meta, err := resolveGenerationMedia(ctx, tx, rev, ref)
		if err != nil {
			return fmt.Errorf("media facts: %w", err)
		}
		blobID := ""
		for _, m := range rev.Media {
			if m.Role == "original" {
				blobID = m.BlobID
			}
		}
		var objectVersion *string
		if err := tx.QueryRowForShare(ctx, "creative_blobs", "object_key,object_version", "id=$2 AND state='ready'", blobID).Scan(&key, &objectVersion); err != nil {
			return fmt.Errorf("blob %s not ready: %w", blobID, err)
		}
		if objectVersion == nil || meta.ByteSize != ref.ByteSize {
			return fmt.Errorf("%w: blob %s version=%t size %d != frozen %d", creativecontent.ErrNotFound, blobID, objectVersion != nil, meta.ByteSize, ref.ByteSize)
		}
		version = *objectVersion
		now, err := tx.CreativeNow(ctx)
		if err != nil {
			return err
		}
		expiresAt = now.Add(ttl)
		if err := tx.Insert(ctx, "creative_blob_read_pins", []string{"id", "blob_id", "owner_kind", "expires_at"}, "ccpn_"+uuid.NewString(), blobID, "processing", expiresAt); err != nil {
			return fmt.Errorf("read pin: %w", err)
		}
		return nil
	})
	if err != nil {
		return "", "", time.Time{}, err
	}
	return key, version, expiresAt, nil
}
