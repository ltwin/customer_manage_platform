import { ValueControl } from './ValueControl'
import { Link2, Link2Off, RotateCcw } from 'lucide-react'
import type { AffineTransform } from '../engine/geometry.ts'

export function TransformOptions({ draft, linked, onLink, onChange, onReset }: {
  draft: AffineTransform
  linked: boolean
  onLink: () => void
  onChange: (next: AffineTransform) => void
  onReset: () => void
}) {
  const scale = (axis: 'scaleX' | 'scaleY') => (
    <ValueControl label={axis === 'scaleX' ? '缩放百分比' : '高度百分比'}
      caption={axis === 'scaleX' ? '宽' : '高'} unit="%" min={0.005} max={2000} step="any"
      value={Number((draft[axis] * 100).toFixed(3))}
      onChange={value => onChange({ ...draft, [axis]: value / 100 })} />
  )
  return (
    <>
      {scale('scaleX')}
      <button type="button" className="btn is-icon" aria-label="保持宽高比" aria-pressed={linked}
        title="保持宽高比（拖动时按 Shift 临时切换）" onClick={onLink}>
        {linked ? <Link2 size={15} /> : <Link2Off size={15} />}
      </button>
      {scale('scaleY')}
      <ValueControl label="旋转角度" caption="旋转" unit="°" step="any" sliderLimit={360}
        value={Number((draft.rotationRad * 180 / Math.PI).toFixed(2))}
        onChange={degrees => onChange({ ...draft, rotationRad: (degrees % 360) * Math.PI / 180 })} />
      <button type="button" className="btn is-icon" aria-label="重置变换" title="重置变换" onClick={onReset}>
        <RotateCcw size={14} />
      </button>
    </>
  )
}
