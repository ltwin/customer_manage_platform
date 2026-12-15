import { useState } from 'react'
import { ArrowLeftRight, Check, ChevronDown, PaintBucket, X } from 'lucide-react'
import type { FillSettings } from '../state/fill.ts'
import { GeometryInput } from './GeometryOptions.tsx'
import { ColorField, FillModal, GradientEditor, GradientStrip, OpacityField } from './GradientEditor.tsx'

type Controls = { settings: FillSettings; onChange: (next: FillSettings) => void }

export function ColorSwatches({ settings, onChange }: Controls) {
  const { foreground, background } = settings
  const color = (key: 'background' | 'foreground', label: string) => (
    <label
      className={`cc-fill-swatch is-${key}`}
      style={{ backgroundColor: settings[key] }}
      title={`${label} ${settings[key].toUpperCase()}`}
    >
      <input
        type="color"
        aria-label={label}
        value={settings[key]}
        onChange={(e) => onChange({ ...settings, [key]: e.target.value })}
      />
    </label>
  )
  return (
    <div className="cc-fill-swatches" role="group" aria-label="前景色和背景色">
      {color('foreground', '前景色')}
      {color('background', '背景色')}
      <button
        type="button"
        className="cc-fill-swap"
        title="交换前景色和背景色 (X)"
        aria-label="交换前景色和背景色"
        onClick={() => onChange({ ...settings, foreground: background, background: foreground })}
      >
        <ArrowLeftRight size={13} />
      </button>
      <button
        type="button"
        className="cc-fill-reset"
        aria-label="恢复默认黑白色"
        title="恢复默认黑白色 (D)"
        onClick={() => onChange({ ...settings, foreground: '#000000', background: '#ffffff' })}
      />
    </div>
  )
}

export function FillOptions({
  settings,
  onChange,
  tool,
  target,
  onFill,
  editing,
  confirm,
  cancel,
}: Controls & {
  tool: 'bucket' | 'gradient'
  target: string
  onFill: () => void
  editing: boolean
  confirm: () => void
  cancel: () => void
}) {
  const [showEditor, setShowEditor] = useState(false)
  const update = (patch: Partial<FillSettings>) => onChange({ ...settings, ...patch })
  return (
    <>
      <div className="cc-fill-options">
        {tool === 'bucket' ? (
          <>
            <label className="cc-image-opt-field" title="油漆桶使用前景色">
              <span className="cc-fill-swatch" style={{ backgroundColor: settings.foreground }}>
                <input
                  type="color"
                  aria-label="油漆桶颜色"
                  value={settings.foreground}
                  onChange={(e) => update({ foreground: e.target.value })}
                />
              </span>
              前景色
            </label>
            <label className="cc-image-opt-field">
              容差
              <GeometryInput
                label="容差"
                value={settings.tolerance}
                min={0}
                max={255}
                onChange={(value) => update({ tolerance: Math.round(value) })}
              />
            </label>
            <label className="cc-image-check" title="仅填充与落点相连的相近颜色">
              <input
                type="checkbox"
                checked={settings.contiguous}
                onChange={(e) => update({ contiguous: e.target.checked })}
              />
              连续
            </label>
          </>
        ) : (
          <>
            <button
              type="button"
              className="btn is-compact cc-fill-open-gradient"
              title="编辑渐变"
              aria-label="编辑渐变"
              aria-haspopup="dialog"
              onClick={() => setShowEditor(true)}
            >
              <GradientStrip ramp={settings} reverse={settings.reverse} />
              <ChevronDown size={12} />
            </button>
            <div className="cc-fill-kinds" role="group" aria-label="渐变类型">
              {(['linear', 'radial'] as const).map((kind) => {
                const label = kind === 'linear' ? '线性' : '径向'
                return (
                  <button
                    key={kind}
                    type="button"
                    className="btn is-compact"
                    title={label + '渐变'}
                    aria-label={label + '渐变'}
                    aria-pressed={settings.kind === kind}
                    onClick={() => update({ kind })}
                  >
                    <span className={`cc-fill-sample is-${kind}`} />
                    <span className="cc-fill-kind-name">{label}</span>
                  </button>
                )
              })}
            </div>
            <label className="cc-image-check">
              <input
                type="checkbox"
                checked={settings.reverse}
                onChange={(e) => update({ reverse: e.target.checked })}
              />
              反向
            </label>
            <label className="cc-image-check" title="在相近色阶间增加细微噪点，减轻色带断层">
              <input
                type="checkbox"
                checked={settings.dither}
                onChange={(e) => update({ dither: e.target.checked })}
              />
              抖动
            </label>
          </>
        )}
        <label className="cc-image-opt-field">
          不透明度
          <GeometryInput
            label="工具不透明度"
            min={0}
            max={100}
            value={Math.round(settings.opacity * 100)}
            onChange={(value) => update({ opacity: value / 100 })}
          />
          %
        </label>
        <span className="cc-image-sep" />
        <span className="cc-fill-target" title={target}>
          {target}
        </span>
        {!editing && (
          <button type="button" className="btn is-compact" title="填充选区或画布" onClick={onFill}>
            <PaintBucket size={13} /> 填充…
          </button>
        )}
      </div>
      {tool === 'gradient' && showEditor && (
        <GradientEditor
          settings={settings}
          onClose={() => setShowEditor(false)}
          onApply={(ramp) => {
            update(ramp)
            setShowEditor(false)
          }}
        />
      )}
      {editing && (
        <div className="cc-image-edit-actions">
          <button
            className="btn is-compact"
            type="button"
            aria-label="取消渐变"
            title="取消渐变 (Esc)"
            onClick={cancel}
          >
            <X size={13} /> 取消
          </button>
          <button
            className="btn btn-primary is-compact"
            type="button"
            aria-label="确认渐变"
            title="确认渐变 (Enter)"
            onClick={confirm}
          >
            <Check size={13} /> 确认
          </button>
        </div>
      )}
    </>
  )
}

export function FillDialog({
  settings,
  onClose,
  onFill,
}: {
  settings: FillSettings
  onClose: () => void
  onFill: (color: string, opacity: number) => void
}) {
  const [source, setSource] = useState<'foreground' | 'background' | 'custom'>('foreground')
  const [custom, setCustom] = useState(settings.foreground)
  const [opacity, setOpacity] = useState(settings.opacity)
  const colors = { foreground: settings.foreground, background: settings.background, custom }
  return (
    <FillModal title="填充" onClose={onClose} onSubmit={() => onFill(colors[source], opacity)}>
      <div className="cc-image-segmented" role="group" aria-label="填充内容">
        {(['foreground', 'background', 'custom'] as const).map((key) => (
          <button
            type="button"
            key={key}
            aria-pressed={source === key}
            className={source === key ? 'is-active' : ''}
            onClick={() => setSource(key)}
          >
            <span className="cc-fill-sample" style={{ backgroundColor: colors[key] }} />
            {key === 'custom' ? '自定义' : key === 'foreground' ? '前景色' : '背景色'}
          </button>
        ))}
      </div>
      <ColorField
        label="填充颜色"
        color={colors[source]}
        onChange={(next) => {
          setCustom(next)
          setSource('custom')
        }}
      />
      <OpacityField label="填充不透明度" value={opacity} onChange={setOpacity} />
    </FillModal>
  )
}
