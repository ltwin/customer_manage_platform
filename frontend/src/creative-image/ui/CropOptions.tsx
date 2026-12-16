import { useRef } from 'react'
import { ArrowLeftRight, Crop, Grid3X3, Maximize, RotateCcw, TriangleAlert } from 'lucide-react'
import { DarkroomSelect } from '../../creative-canvas/components/DarkroomSelect.tsx'
import type { IntRect } from '../engine/geometry.ts'
import { fitCrop } from '../state/boxGestures.ts'
import {
  cropAspect, cropConstraint, cropGuides, freeCrop, swapCrop,
  type CropConstraint, type CropPreview,
} from '../state/crop.ts'
import type { Size } from '../state/placement.ts'
import { ValueControl } from './ValueControl'

const presets = [
  { value: 'ratio', label: '比例' },
  { value: 'pixels', label: '宽 × 高 × 分辨率' },
  { value: 'original', label: '原始比例', dividerBefore: true },
  ...['1:1', '4:5', '5:7', '2:3', '3:2', '4:3', '16:9', '9:16'].map((value) => ({ value, label: value })),
]

type PreviewProps = {
  preview: CropPreview
  onPreview: (preview: CropPreview) => void
}

type CropOptionsProps = PreviewProps & {
  draft: IntRect
  canvas: Size
  constraint: CropConstraint
  ppi: number
  remove: boolean
  onChange: (draft: IntRect) => void
  onConstraint: (constraint: CropConstraint) => void
  onPpi: (ppi: number) => void
  onRemove: (remove: boolean) => void
  onReset: () => void
  onReveal?: () => void
}

export function CropOptions({
  draft, canvas, constraint, ppi, remove, preview,
  onChange, onConstraint, onPpi, onRemove, onPreview, onReset, onReveal,
}: CropOptionsProps) {
  const { preset } = constraint
  const pixels = preset === 'pixels'
  // Derive each keystroke from the frame at focus. Entering "16" must not
  // irreversibly shrink the frame to the intermediate "1" first.
  const initial = useRef(draft)
  const constrain = (next: CropConstraint, base: IntRect) => {
    onConstraint(next)
    const aspect = cropAspect(next)
    if (aspect) onChange(fitCrop(base, aspect))
  }
  const field = (axis: 'width' | 'height') => {
    const label = axis === 'width' ? '宽' : '高'
    if (pixels) return (
      <ValueControl className="cc-image-crop-number" label={`裁切${label}度`} caption={label} unit="px"
        value={draft[axis]} min={1} max={20000} onChange={n => onChange({ ...draft, [axis]: Math.round(n) })} />
    )
    const ratio = (value: string) => constrain({ ...constraint, preset: 'ratio', [axis]: value }, initial.current)
    return <ValueControl className="cc-image-crop-number" label={`比例${label}度`} caption={label}
      value={constraint[axis] === '' ? NaN : Number(constraint[axis])} min={0} max={20000} step="any" sliderLimit={32}
      onStart={() => { initial.current = draft }} onChange={n => ratio(String(n))} onClear={() => ratio('')} />
  }
  const swap = () => {
    if (!pixels) {
      const { width, height } = constraint
      const swapped = presets.find((item) => item.value === `${height}:${width}`)
      onConstraint({ preset: swapped?.value ?? 'ratio', width: height, height: width })
    }
    onChange(swapCrop(draft))
  }
  return (
    <>
      <div className="cc-image-crop-settings">
        <Crop size={15} className="cc-image-crop-symbol" />
        <DarkroomSelect ariaLabel="裁切比例" size="sm" className="cc-image-crop-ratio"
          value={preset} options={presets} onChange={(value) => constrain(cropConstraint(value, canvas), draft)} />
        {field('width')}
        <button type="button" className="btn is-icon" title="交换宽高" aria-label="交换宽高" onClick={swap}>
          <ArrowLeftRight size={14} />
        </button>
        {field('height')}
        {pixels && (
          <ValueControl className="cc-image-crop-number" label="分辨率" caption="分辨率" unit="ppi"
            value={ppi} min={1} max={2400} onChange={n => onPpi(Math.round(n))} />
        )}
        <button type="button" className="btn is-compact" title="清除尺寸约束，保留当前取景"
          onClick={() => onConstraint(freeCrop)}>清除</button>
        <span className="cc-image-sep" />
        <span className="cc-image-guide-select">
          <Grid3X3 size={14} />
          <DarkroomSelect ariaLabel="构图参考线" title="构图参考线 (O)" size="sm" options={cropGuides}
            value={preview.guide} onChange={(guide) => onPreview({ ...preview, guide })} />
        </span>
        <span className="cc-image-sep" />
        <label className="cc-image-check">
          <input type="checkbox" checked={remove} onChange={(e) => onRemove(e.target.checked)} />
          删除裁剪的像素
        </label>
        {onReveal && (
          <button type="button" className="btn is-compact cc-image-reveal" onClick={onReveal} aria-label="显示全部"
            title="将裁切框扩展到所有可见图层的边界"><Maximize size={13} /><span>显示全部</span></button>
        )}
      </div>
      <span className="cc-image-opt-grow" />
      <button type="button" className="btn is-icon" aria-label="重置裁切" title="重置裁切" onClick={onReset}>
        <RotateCcw size={14} />
      </button>
    </>
  )
}

export function CropProperties({ draft, extent, preview, remove, onPreview, onChange }: PreviewProps & {
  extent?: Size
  draft: IntRect
  remove: boolean
  onChange: (next: IntRect) => void
}) {
  const field = (key: keyof IntRect, label: string, name: string) => {
    const dimension = key === 'width' || key === 'height'
    return <ValueControl className="cc-image-crop-number" label={name} caption={label} unit="px"
      value={draft[key]} min={dimension ? 1 : undefined} max={dimension ? 20000 : undefined}
      onChange={n => onChange({ ...draft, [key]: Math.round(n) })} />
  }
  return (
    <div className="cc-image-crop-properties">
      <div className="cc-image-crop-geometry">
        {field('width', '宽', '裁切框宽度')}
        {field('height', '高', '裁切框高度')}
        {field('x', 'X', '裁切框 X')}
        {field('y', 'Y', '裁切框 Y')}
      </div>
      <div className="cc-image-crop-preview">
        {extent && (
          <div className="cc-image-prop-meta">
            <span>含裁外区域</span>
            <span>{extent.width} × {extent.height} px</span>
          </div>
        )}
        <label className="cc-image-check">
          <input type="checkbox" checked={preview.showOutside}
            onChange={(e) => onPreview({ ...preview, showOutside: e.target.checked })} />
          显示裁外区域
        </label>
        <ValueControl className="cc-image-crop-shade" label="遮罩不透明度" layout="range"
          min={0} max={100} unit="%" value={preview.shade} disabled={!preview.showOutside}
          onChange={n => onPreview({ ...preview, shade: n })} />
      </div>
      {remove && <p className="cc-image-crop-warning"><TriangleAlert size={14} />应用后将删除未锁定图层的裁外像素</p>}
    </div>
  )
}
