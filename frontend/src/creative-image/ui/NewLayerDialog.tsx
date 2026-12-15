import { useState } from 'react'
import { shortcutLabel } from '../state/keymap.ts'
import { X } from 'lucide-react'
import { DarkroomSelect, type SelectOption } from '../../creative-canvas/components/DarkroomSelect.tsx'
import {
  LAYER_COLOR_TAGS,
  neutralFillForBlendMode,
  PIXEL_BLEND_MODES,
  type LayerColorTag,
  type PixelBlendMode,
} from '../engine/blendModes.ts'

export type NewLayerSubmit = {
  name: string
  colorTag: LayerColorTag
  blendMode: PixelBlendMode
  opacity: number
  clipped: boolean
  fillNeutral: boolean
}

const BLEND_OPTIONS: SelectOption<PixelBlendMode>[] = PIXEL_BLEND_MODES.map((m) => ({
  value: m.id,
  label: m.label,
  dividerBefore: m.dividerBefore,
}))

export function NewLayerDialog({
  defaultName,
  canClip,
  onSubmit,
  onClose,
}: {
  defaultName: string
  canClip: boolean
  onSubmit: (values: NewLayerSubmit) => void
  onClose: () => void
}) {
  const [name, setName] = useState(defaultName)
  const [colorTag, setColorTag] = useState<LayerColorTag>('none')
  const [blendMode, setBlendMode] = useState<PixelBlendMode>('normal')
  const [opacityPct, setOpacityPct] = useState(100)
  const [clipped, setClipped] = useState(false)
  const [fillNeutral, setFillNeutral] = useState(false)

  const neutral = neutralFillForBlendMode(blendMode)
  const blendLabel = PIXEL_BLEND_MODES.find((m) => m.id === blendMode)?.label ?? blendMode

  return (
    <div
      className="cc-image-modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        className="cc-image-modal"
        role="dialog"
        aria-modal="true"
        aria-label="新建图层"
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === 'Escape' && !e.nativeEvent.isComposing) onClose()
        }}
      >
        <header className="cc-image-modal-head">
          <div className="cc-image-modal-title-row">
            <h3>新建图层</h3>
            <span className="cc-image-kbd">{shortcutLabel('Ctrl+Shift+N')} · Shift+N</span>
          </div>
          <button type="button" className="btn is-icon" aria-label="关闭" onClick={onClose}>
            <X size={15} />
          </button>
        </header>

        <form
          className="cc-image-modal-body"
          onSubmit={(e) => {
            e.preventDefault()
            onSubmit({
              name: name.trim() || defaultName,
              colorTag,
              blendMode,
              opacity: Math.max(0, Math.min(1, opacityPct / 100)),
              clipped: canClip && clipped,
              fillNeutral: Boolean(neutral && fillNeutral),
            })
          }}
        >
          <div className="cc-image-form-row">
            <label htmlFor="cc-img-new-layer-name">名称</label>
            <input
              id="cc-img-new-layer-name"
              type="text"
              className="cc-image-input"
              maxLength={200}
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoFocus
              onFocus={(e) => e.currentTarget.select()}
            />
          </div>

          <div className="cc-image-form-row">
            <span>颜色标记</span>
            <div className="cc-image-color-tags" role="radiogroup" aria-label="图层颜色标记">
              {LAYER_COLOR_TAGS.map((tag) => (
                <button
                  key={tag.id}
                  type="button"
                  role="radio"
                  aria-checked={colorTag === tag.id}
                  aria-label={tag.label}
                  title={tag.label}
                  data-tag={tag.id}
                  className={`cc-image-color-swatch ${colorTag === tag.id ? 'is-selected' : ''}`}
                  onClick={() => setColorTag(tag.id)}
                />
              ))}
            </div>
          </div>

          <div className="cc-image-form-row">
            <span>混合模式</span>
            <div className="cc-image-field">
              <DarkroomSelect
                ariaLabel="混合模式"
                value={blendMode}
                options={BLEND_OPTIONS}
                onChange={(next) => {
                  setBlendMode(next)
                  if (!neutralFillForBlendMode(next)) setFillNeutral(false)
                }}
              />
            </div>
          </div>

          {neutral && (
            <div className="cc-image-neutral-box">
              <label className="cc-image-check">
                <input
                  type="checkbox"
                  checked={fillNeutral}
                  onChange={(e) => setFillNeutral(e.target.checked)}
                />
                <span>
                  填充{blendLabel}中性色（{neutral.label}）
                </span>
              </label>
              <p className="cc-image-hint">
                {neutral.label}是{blendLabel}模式的中性色，填充后可保持下方画面的原貌。
              </p>
            </div>
          )}

          <div className="cc-image-form-row">
            <label className="cc-image-check" title={canClip ? undefined : '请先建立基底图层'}>
              <input
                type="checkbox"
                disabled={!canClip}
                checked={canClip && clipped}
                onChange={(e) => setClipped(e.target.checked)}
              />
              使用前一图层创建剪贴蒙版
            </label>
          </div>
          <div className="cc-image-form-row">
            <label htmlFor="cc-img-new-layer-opacity">不透明度</label>
            <div className="cc-image-slider-row">
              <input
                aria-label="拖动调整图层不透明度"
                type="range"
                min={0}
                max={100}
                value={opacityPct}
                onChange={(e) => setOpacityPct(Number(e.target.value))}
              />
              <input
                id="cc-img-new-layer-opacity"
                type="number"
                className="cc-image-input is-num"
                min={0}
                max={100}
                value={opacityPct}
                onFocus={(e) => e.currentTarget.select()}
                onChange={(e) => setOpacityPct(Math.min(100, Math.max(0, Number(e.target.value))))}
              />
              <span>%</span>
            </div>
          </div>

          <footer className="cc-image-modal-foot">
            <button type="button" className="btn" onClick={onClose}>
              取消
            </button>
            <button type="submit" className="btn btn-primary">
              创建图层
            </button>
          </footer>
        </form>
      </div>
    </div>
  )
}
