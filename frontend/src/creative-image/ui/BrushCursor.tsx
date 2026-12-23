import { useImperativeHandle, useState } from 'react'
import type { BrushController, BrushCursorPoint } from './useBrush.ts'

export function BrushCursor({ brush, fallback }: { brush: BrushController; fallback: BrushCursorPoint | null }) {
  const [position, setCursor] = useState<BrushCursorPoint | null>(null)
  useImperativeHandle(brush.cursorRef, () => setCursor, [])
  const cursor = position ?? fallback
  const { tip, adjusting, sample, zoom } = brush
  if (!brush.showCursor || !cursor) return null
  const { x, y, width, height } = cursor
  const sampling = brush.dropper
  const min = tip.dynamics?.min_width_px ?? 0
  const diameter = Math.max(1, (tip.pressureSize ? min + (tip.size - min) * cursor.pressure : tip.size) * zoom)
  const angle = (tip.angle_deg ?? 0) + (tip.follow ? cursor.heading ?? 0 : 0)
  const aspect = tip.aspect ?? 1
  const offset = Math.min(86, Math.max(16, diameter / 2 + 10))
  const left = Math.max(6, x + offset + 132 > width ? x - offset - 126 : x + offset)
  const top = Math.max(6, Math.min(height - 68, y - 30))
  return (
    <div className="cc-brush-cursor" data-sampling={sampling} aria-hidden="true">
      {!sampling && (
        <div
          data-adjusting={adjusting}
          className="cc-brush-ring"
          style={{
            left: x, top: y, width: diameter, height: Math.max(1, diameter * aspect),
            transform: aspect < 1 ? `translate(-50%, -50%) rotate(${angle}deg)` : undefined,
            background: adjusting
              ? `radial-gradient(ellipse closest-side, var(--brush-adjust) ${tip.hardness}%, transparent)`
              : undefined,
          }}
        />
      )}
      {adjusting && (
        <div className="cc-brush-hud" style={{ left, top }}>
          <span>直径</span><strong>{tip.size} px</strong>
          <span>硬度</span><strong>{tip.hardness}%</strong>
        </div>
      )}
      {brush.showSamplingRing && sample?.candidate && (
        <div className="cc-sample-ring" data-color={sample.candidate} style={{
          left: x, top: y,
          background: `linear-gradient(to bottom, ${sample.candidate} 50%, ${sample.original} 50%)`,
        }} />
      )}
    </div>
  )
}
