import { useState } from 'react'
import { AlertTriangle, Info, Link2, Unlink2, X } from 'lucide-react'
import type { ExportFormat } from '../workers/protocol.ts'

export type ExportRequestParams = {
  format: ExportFormat
  quality: number
  matteColor: string
  outputWidth: number
  outputHeight: number
  mode: 'new_node' | 'writeback_source'
  title: string
  reuseUploadID?: string
}

export type ExportDialogFailure = {
  code: 'size_limit' | 'oom' | 'encode_failed' | 'magic_mismatch' | 'writeback_conflict'
  message: string
  reusableUploadID?: string
}

const MATTE_PRESETS = [
  { label: '白色', value: '#ffffff' },
  { label: '黑色', value: '#000000' },
  { label: '50% 灰', value: '#808080' },
] as const

export function ExportDialog({
  documentTitle,
  canvasWidth,
  canvasHeight,
  revision,
  writebackStatus,
  busy,
  progress,
  failure,
  onSubmit,
  onClearFailure,
  onClose,
}: {
  documentTitle: string
  canvasWidth: number
  canvasHeight: number
  revision: string
  writebackStatus: { trusted: true } | { trusted: false; reason: string }
  busy: boolean
  progress: string | null
  failure: ExportDialogFailure | null
  onSubmit: (params: ExportRequestParams) => void
  onClearFailure: () => void
  onClose: () => void
}) {
  const [format, setFormat] = useState<ExportFormat>('png')
  const [quality, setQuality] = useState(90)
  const [matteColor, setMatteColor] = useState('#ffffff')
  const [matteConfirmed, setMatteConfirmed] = useState(true)
  const [outputWidth, setOutputWidth] = useState(canvasWidth)
  const [outputHeight, setOutputHeight] = useState(canvasHeight)
  const [lockAspect, setLockAspect] = useState(true)
  const [mode, setMode] = useState<'new_node' | 'writeback_source'>('new_node')
  const [title, setTitle] = useState(documentTitle)

  const aspect = canvasWidth / Math.max(1, canvasHeight)

  const updateWidth = (w: number) => {
    const clamped = Math.max(1, Math.min(20000, Math.round(w || 1)))
    setOutputWidth(clamped)
    if (lockAspect) {
      setOutputHeight(Math.max(1, Math.min(20000, Math.round(clamped / aspect))))
    }
  }

  const updateHeight = (h: number) => {
    const clamped = Math.max(1, Math.min(20000, Math.round(h || 1)))
    setOutputHeight(clamped)
    if (lockAspect) {
      setOutputWidth(Math.max(1, Math.min(20000, Math.round(clamped * aspect))))
    }
  }

  const effectiveMode = mode === 'writeback_source' && !writebackStatus.trusted ? 'new_node' : mode
  const jpegNeedsConfirm = format === 'jpeg' && !matteConfirmed
  const overPixelLimit = outputWidth * outputHeight > 10240 * 10240

  const submitWith = (overrides: Partial<ExportRequestParams> = {}) => {
    onSubmit({
      format: overrides.format ?? format,
      quality: overrides.quality ?? quality,
      matteColor: overrides.matteColor ?? matteColor,
      outputWidth: overrides.outputWidth ?? outputWidth,
      outputHeight: overrides.outputHeight ?? outputHeight,
      mode: overrides.mode ?? effectiveMode,
      title: (overrides.title ?? title).trim() || documentTitle,
      reuseUploadID: overrides.reuseUploadID,
    })
  }

  return (
    <div
      className="cc-image-modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose()
      }}
    >
      <div
        className="cc-image-modal cc-image-export-modal"
        role="dialog"
        aria-modal="true"
        aria-label="导出图像文档"
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === 'Escape' && !busy) onClose()
        }}
      >
        <header className="cc-image-modal-head">
          <h3>导出图像文档</h3>
          <button type="button" className="btn is-icon" aria-label="关闭" disabled={busy} onClick={onClose}>
            <X size={15} />
          </button>
        </header>

        <div className="cc-image-modal-body">
          <div className="cc-image-export-meta">
            <div>
              <strong>
                {canvasWidth} × {canvasHeight} px（8 位 sRGB）
              </strong>
              <span className="cc-image-hint">来源修订：第 {revision} 版</span>
            </div>
          </div>

          <div className="cc-image-form-stack">
            <span className="cc-image-label">导出格式</span>
            <div className="cc-image-segmented" role="radiogroup" aria-label="导出格式">
              {(
                [
                  ['png', 'PNG（无损）'],
                  ['jpeg', 'JPEG'],
                  ['webp', 'WebP'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={format === id}
                  className={format === id ? 'is-active' : ''}
                  disabled={busy}
                  onClick={() => {
                    setFormat(id)
                    onClearFailure()
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
            <p className="cc-image-hint">
              {format === 'png'
                ? 'PNG 保留完整直通 Alpha 通道（无损压缩，无质量滑块）。'
                : format === 'jpeg'
                  ? 'JPEG 不保留透明通道，透明像素将显式混合至下方铺底色。'
                  : 'WebP 由内置 WASM 编码器产出并核验 RIFF/WEBP 魔数与扩展名。'}
            </p>
          </div>

          {format !== 'png' && (
            <div className="cc-image-form-row">
              <label htmlFor="cc-img-export-quality">压缩质量</label>
              <div className="cc-image-slider-row">
                <input
                  id="cc-img-export-quality"
                  type="range"
                  min={1}
                  max={100}
                  value={quality}
                  disabled={busy}
                  onChange={(e) => setQuality(Number(e.target.value))}
                />
                <span className="cc-image-num-chip">{quality}%</span>
              </div>
            </div>
          )}

          {format === 'jpeg' && (
            <div className="cc-image-neutral-box">
              <div className="cc-image-form-row">
                <span>透明铺底色</span>
                <div className="cc-image-matte-row">
                  {MATTE_PRESETS.map((preset) => (
                    <button
                      key={preset.value}
                      type="button"
                      className={`btn is-compact ${matteColor === preset.value ? 'is-active' : ''}`}
                      onClick={() => setMatteColor(preset.value)}
                    >
                      {preset.label}
                    </button>
                  ))}
                  <input
                    type="text"
                    className="cc-image-input is-narrow"
                    aria-label="铺底十六进制色值"
                    value={matteColor}
                    onChange={(e) => setMatteColor(e.target.value)}
                  />
                </div>
              </div>
              <label className="cc-image-check">
                <input
                  type="checkbox"
                  checked={matteConfirmed}
                  onChange={(e) => setMatteConfirmed(e.target.checked)}
                />
                <span>确认将透明区域铺底为 {matteColor} 后导出 JPEG</span>
              </label>
            </div>
          )}

          <div className="cc-image-form-row">
            <span>输出分辨率</span>
            <div className="cc-image-dim-row">
              <input
                type="number"
                className="cc-image-input is-num"
                aria-label="输出宽度"
                min={1}
                max={20000}
                value={outputWidth}
                disabled={busy}
                onChange={(e) => updateWidth(Number(e.target.value))}
              />
              <span className="cc-image-hint">×</span>
              <input
                type="number"
                className="cc-image-input is-num"
                aria-label="输出高度"
                min={1}
                max={20000}
                value={outputHeight}
                disabled={busy}
                onChange={(e) => updateHeight(Number(e.target.value))}
              />
              <button
                type="button"
                className="btn is-icon"
                aria-label={lockAspect ? '已锁定宽高比' : '未锁定宽高比'}
                title={lockAspect ? '已锁定宽高比' : '未锁定宽高比'}
                onClick={() => setLockAspect((v) => !v)}
              >
                {lockAspect ? <Link2 size={14} /> : <Unlink2 size={14} />}
              </button>
            </div>
          </div>
          {overPixelLimit && (
            <p className="cc-image-alert is-danger" role="alert">
              输出总像素超过 10240 × 10240（104MP）上限，请调低输出分辨率。
            </p>
          )}

          <div className="cc-image-form-stack">
            <span className="cc-image-label">导出目标</span>
            <button
              type="button"
              role="radio"
              aria-checked={effectiveMode === 'new_node'}
              className={`cc-image-radio-card ${effectiveMode === 'new_node' ? 'is-selected' : ''}`}
              disabled={busy}
              onClick={() => setMode('new_node')}
            >
              <span className="cc-image-radio-dot" aria-hidden="true" />
              <div>
                <strong>落为画布新图片节点</strong>
                <span className="cc-image-hint">
                  在画布上新建图片节点并记录来源指纹（后续文档改动时自动提示「图像文档已更新」）
                </span>
              </div>
            </button>

            <button
              type="button"
              role="radio"
              aria-checked={effectiveMode === 'writeback_source'}
              className={`cc-image-radio-card ${effectiveMode === 'writeback_source' ? 'is-selected' : ''}`}
              disabled={busy || !writebackStatus.trusted}
              onClick={() => setMode('writeback_source')}
            >
              <span className="cc-image-radio-dot" aria-hidden="true" />
              <div>
                <strong>写回来源图片节点</strong>
                <span className="cc-image-hint">
                  {writebackStatus.trusted
                    ? '向来源图片节点追加可撤销的新版本并保留历史版本与画布连线'
                    : writebackStatus.reason}
                </span>
              </div>
            </button>
          </div>

          {effectiveMode === 'new_node' && (
            <div className="cc-image-form-row">
              <label htmlFor="cc-img-export-title">新节点标题</label>
              <input
                id="cc-img-export-title"
                type="text"
                className="cc-image-input"
                maxLength={200}
                value={title}
                disabled={busy}
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>
          )}

          {failure && (
            <div className="cc-image-error-card" role="alert">
              <div className="cc-image-error-head">
                <AlertTriangle size={15} />
                <strong>
                  {failure.code === 'size_limit'
                    ? '导出失败：文件体积超出平台 320 MiB 上限'
                    : failure.code === 'oom'
                      ? '导出失败：整图编码器内存不足'
                      : failure.code === 'writeback_conflict'
                        ? '写回冲突：来源图片节点已被外部更新'
                        : '导出失败'}
                </strong>
              </div>
              <p className="cc-image-hint">
                {failure.message}。系统不会静默缩图或降质；所有未提交编辑与本地脏分块均已保留。
              </p>
              <div className="cc-image-error-actions">
                {failure.code === 'writeback_conflict' && failure.reusableUploadID ? (
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={busy}
                    onClick={() =>
                      submitWith({
                        mode: 'new_node',
                        reuseUploadID: failure.reusableUploadID,
                      })
                    }
                  >
                    复用本次导出改存为新节点
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={busy}
                      onClick={() => {
                        const nextW = Math.max(1, Math.round(outputWidth * 0.5))
                        const nextH = Math.max(1, Math.round(outputHeight * 0.5))
                        setOutputWidth(nextW)
                        setOutputHeight(nextH)
                        submitWith({ outputWidth: nextW, outputHeight: nextH })
                      }}
                    >
                      降低输出分辨率（50%）重试
                    </button>
                    <button
                      type="button"
                      className="btn"
                      disabled={busy}
                      onClick={() => {
                        setFormat('webp')
                        setQuality(88)
                        submitWith({ format: 'webp', quality: 88 })
                      }}
                    >
                      切换为 WebP（高质量）重试
                    </button>
                    <button
                      type="button"
                      className="btn"
                      disabled={busy}
                      onClick={() => {
                        setFormat('jpeg')
                        setQuality(88)
                        setMatteConfirmed(true)
                        submitWith({ format: 'jpeg', quality: 88, matteColor })
                      }}
                    >
                      切换为 JPEG（显式铺底）重试
                    </button>
                  </>
                )}
              </div>
            </div>
          )}

          <div className="cc-image-info-strip">
            <Info size={14} />
            <span>沿用平台大图导出上限（320 MiB）；超限时将明确报错，绝不静默缩图或降质。</span>
          </div>

          {progress && (
            <p className="cc-image-hint" role="status">
              {progress}
            </p>
          )}
        </div>

        <footer className="cc-image-modal-foot">
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || jpegNeedsConfirm || overPixelLimit}
            onClick={() => submitWith()}
          >
            {busy ? '正在导出…' : effectiveMode === 'writeback_source' ? '写回来源节点' : '导出到画布'}
          </button>
        </footer>
      </div>
    </div>
  )
}
