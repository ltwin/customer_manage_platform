import type { CropGuide, CropPreview } from '../state/crop.ts'
import { direction, handles, resizeCursor, type Handle } from '../state/boxGestures.ts'

const labels: Record<Handle, string> = {
  nw: '左上', n: '上', ne: '右上', e: '右', se: '右下', s: '下', sw: '左下', w: '左',
}

type Frame = { left: number; top: number; width: number; height: number }

function CropGrid({ guide }: { guide: CropGuide }) {
  if (guide === 'none') return null
  const stops = guide === 'golden' ? [38.2, 61.8] : guide === 'grid'
    ? [12.5, 25, 37.5, 50, 62.5, 75, 87.5] : [100 / 3, 200 / 3]
  const path = guide === 'diagonal' ? 'M0 0L100 100 M0 100L100 0'
    : stops.map((p) => `M${p} 0V100 M0 ${p}H100`).join(' ')
  return (
    <svg className="cc-image-crop-grid" data-guide={guide} viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      <path d={path} vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

export function EditFrame({ box, angle = 0, crop, draw }: {
  box: Frame
  angle?: number
  crop?: CropPreview
  draw?: boolean
}) {
  return (
    <div
      className={crop ? 'cc-image-crop-box' : 'cc-image-transform-box'}
      data-frame={draw ? 'draw' : 'move'}
      style={{ ...box, transform: angle ? `rotate(${angle}rad)` : undefined,
        boxShadow: crop ? `0 0 0 100vmax rgb(0 0 0 / ${crop.showOutside ? crop.shade : 100}%)` : undefined }}
    >
      {crop && <CropGrid guide={crop.guide} />}
      {handles.map((handle) => {
        const { x, y } = direction(handle)
        const corner = x !== 0 && y !== 0
        // Keep the centre draggable at low zoom. Opposing corner targets extend
        // outwards instead of overlapping the entire image.
        const small = box.width < 46 || box.height < 46
        if ((!x && box.width < 46) || (!y && box.height < 46)) return null
        const span = small ? 12 : 20
        const insetX = Math.max(0, (span + 6 - box.width) / 2)
        const insetY = Math.max(0, (span + 6 - box.height) / 2)
        return (
          <button
            key={handle}
            type="button"
            tabIndex={-1}
            data-handle={handle}
            className={`cc-image-handle is-${handle}${corner ? ' is-corner' : ''}`}
            aria-label={crop ? `${labels[handle]}裁切手柄` : handle === 'se' ? '缩放控制点' : `${labels[handle]}缩放控制点`}
            style={{
              left: (x + 1) * box.width / 2 + x * insetX,
              top: (y + 1) * box.height / 2 + y * insetY,
              width: !x && crop ? box.width - span : span,
              height: !y && crop ? box.height - span : span,
              cursor: resizeCursor(handle, angle),
            }}
          />
        )
      })}
    </div>
  )
}
