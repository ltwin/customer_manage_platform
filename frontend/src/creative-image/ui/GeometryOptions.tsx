import { useState } from 'react'
import { Link2, Link2Off, RotateCcw } from 'lucide-react'
import type { AffineTransform } from '../engine/geometry.ts'

// Leave partial input (a minus, decimal point or empty field) alone while typing.
// Only finite values reach the live preview, and blur restores the applied value.
export function GeometryInput({ label, value, min, max, step = 1, onChange }: {
  label?: string
  value: number
  min?: number
  max?: number
  step?: number | 'any'
  onChange: (value: number) => void
}) {
  const [text, setText] = useState<string | null>(null)
  return (
    <input type="number" className="cc-image-input is-num" aria-label={label}
      value={text ?? value} min={min} max={max} step={step}
      onFocus={(e) => e.currentTarget.select()}
      onBlur={() => setText(null)}
      onChange={(e) => {
        const { value: raw, valueAsNumber: n } = e.currentTarget
        setText(raw)
        if (Number.isFinite(n)) onChange(Math.max(min ?? -Infinity, Math.min(max ?? Infinity, n)))
      }}
    />
  )
}

export function TransformOptions({ draft, linked, onLink, onChange, onReset }: {
  draft: AffineTransform
  linked: boolean
  onLink: () => void
  onChange: (next: AffineTransform) => void
  onReset: () => void
}) {
  const scale = (axis: 'scaleX' | 'scaleY') => (
    <label className="cc-image-opt-field">
      {axis === 'scaleX' ? '宽' : '高'}
      <GeometryInput label={axis === 'scaleX' ? '缩放百分比' : '高度百分比'}
        min={0.005} max={2000} step="any" value={Number((draft[axis] * 100).toFixed(3))}
        onChange={(value) => onChange({ ...draft, [axis]: value / 100 })} />
      %
    </label>
  )
  return (
    <>
      {scale('scaleX')}
      <button type="button" className="btn is-icon" aria-label="保持宽高比" aria-pressed={linked}
        title="保持宽高比（拖动时按 Shift 临时切换）" onClick={onLink}>
        {linked ? <Link2 size={15} /> : <Link2Off size={15} />}
      </button>
      {scale('scaleY')}
      <label className="cc-image-opt-field">
        旋转
        <GeometryInput label="旋转角度" step="any" value={Number((draft.rotationRad * 180 / Math.PI).toFixed(2))}
          onChange={(degrees) => onChange({ ...draft, rotationRad: (degrees % 360) * Math.PI / 180 })} />
        °
      </label>
      <button type="button" className="btn is-icon" aria-label="重置变换" title="重置变换" onClick={onReset}>
        <RotateCcw size={14} />
      </button>
    </>
  )
}
