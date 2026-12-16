import type { ImageSessionSnapshot } from '../state/session.ts'
import { X } from 'lucide-react'
import { DarkroomSelect, type SelectOption } from '../../creative-canvas/components/DarkroomSelect.tsx'
import type { CompositorTelemetry } from '../engine/compositor.ts'
import type { PerformanceModePreference, TierBudget } from '../engine/profile.ts'
import { IMAGE_SHORTCUTS, mac, shortcutLabel } from '../state/keymap.ts'

const PERF_OPTIONS: readonly SelectOption<PerformanceModePreference>[] = [
  { value: 'auto', label: '自动（推荐）', subtitle: '按本机 GPU 与内存自动分级并在持续掉帧时安全降档' },
  { value: 'low', label: '省内存（Low · 192 MiB）', subtitle: '1–2 并行解码 Worker，适合核显或低内存环境' },
  { value: 'high', label: '高性能（High · 768 MiB–1.5 GiB）', subtitle: '4–8 并行解码 Worker + 宽预取环，仍受真实显存池硬上限约束' },
]

function formatMiB(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`
}

export function PerformanceSettingsDialog({
  preference, usage, onRelease,
  budget,
  telemetry,
  adapterSummary,
  onChangePreference,
  onClose,
}: {
  usage?: ImageSessionSnapshot['pixelUsage']
  onRelease: () => void
  preference: PerformanceModePreference
  budget: TierBudget | null
  telemetry: CompositorTelemetry | null
  adapterSummary: string
  onChangePreference: (next: PerformanceModePreference) => void
  onClose: () => void
}) {
  return (
    <div
      className="cc-image-modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        className="cc-image-modal cc-image-modal-wide"
        role="dialog"
        aria-modal="true"
        aria-label="性能与快捷键设置"
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === 'Escape') onClose()
        }}
      >
        <header className="cc-image-modal-head">
          <h3>编辑器设置与快捷键</h3>
          <button type="button" className="btn is-icon" aria-label="关闭" onClick={onClose}>
            <X size={15} />
          </button>
        </header>

        <div className="cc-image-modal-body">
          <div className="cc-image-form-stack">
            <span className="cc-image-label">性能与显存档位（仅存本机，不写入文档）</span>
            <div className="cc-image-field">
              <DarkroomSelect
                ariaLabel="性能与显存档位"
                value={preference}
                options={PERF_OPTIONS}
                onChange={onChangePreference}
              />
            </div>
            <div className="cc-image-diag-grid">
              <div>
                <span className="cc-image-hint">图形设备</span>
                <strong>{adapterSummary || 'WebGPU 未激活'}</strong>
              </div>
              <div>
                <span className="cc-image-hint">当前生效档位</span>
                <strong>
                  {budget ? `${budget.label} · ${budget.workerCount} Workers` : '—'}
                </strong>
              </div>
              <div>
                <span className="cc-image-hint">GPU 显存池占用</span>
                <strong>
                  {telemetry
                    ? `${formatMiB(telemetry.poolBytes)} / ${formatMiB(telemetry.poolLimitBytes)}`
                    : '—'}
                </strong>
              </div>
              <div>
                <span className="cc-image-hint">视口帧耗时（p95）</span>
                <strong>
                  {telemetry ? `${telemetry.p95FrameMs.toFixed(1)} ms · mip ${telemetry.activeMip}` : '—'}
                </strong>
              </div>
              {usage && <>
                <div><span className="cc-image-hint">本地像素缓存 / 预算</span>
                  <strong>{formatMiB(usage.resident)} / {formatMiB(usage.limit)}</strong></div>
                <div><span className="cc-image-hint">草稿像素占用 / 共享节省</span>
                  <strong>{formatMiB(usage.bytes)} / {formatMiB(usage.logical - usage.unique)}</strong></div>
              </>}
            </div>
            <button className="btn is-compact" type="button" disabled={!usage?.resident} onClick={onRelease}>
              释放可重新读取的像素缓存
            </button>
          </div>

          <div className="cc-image-form-stack">
            <span className="cc-image-label">图像编辑快捷键</span>
            <span className="cc-image-hint">浏览器可能保留部分组合键。可用 N 快速新建图层，Shift+N 打开参数，Shift+I 反相。</span>
            <span className="cc-image-hint">
              {mac ? 'Option+右键或 Control+Option 按住主键拖动' : 'Alt+右键拖动'}，左右调大小，上下调硬度。
              也可右键单击画布或点选项栏笔尖。Esc 取消。
            </span>
            <span className="cc-image-hint">
              按住 {shortcutLabel('Alt')} 点击，画笔和橡皮擦可临时取前景色，加深和减淡可临时互换。
            </span>
            <div className="cc-image-shortcut-table">
              {IMAGE_SHORTCUTS.map((s) => (
                <div key={s.action} className="cc-image-shortcut-row">
                  <span>{s.label}</span>
                  <span className="cc-image-kbd">
                    {shortcutLabel(s.psKey)}
                    {s.altKey ? ` / ${shortcutLabel(s.altKey)}` : ''}
                  </span>
                  <span className="cc-image-hint">{shortcutLabel(s.clickableEntry)}</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        <footer className="cc-image-modal-foot">
          <button type="button" className="btn btn-primary" onClick={onClose}>
            完成
          </button>
        </footer>
      </div>
    </div>
  )
}
