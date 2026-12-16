import { useRef, type PointerEvent } from 'react'
import './SplitHandle.css'

export type SplitHandleProps = {
  orientation: 'vertical' | 'horizontal'
  value: number
  min: number
  max: number
  invert?: boolean
  ariaLabel: string
  className?: string
  onChange: (next: number) => void
  onCommit?: (final: number) => void
}

type Drag = { pointerId: number; start: number; initial: number; current: number }

export function SplitHandle({
  orientation, value, min, max, invert, ariaLabel, className, onChange, onCommit,
}: SplitHandleProps) {
  const drag = useRef<Drag | null>(null)
  const vertical = orientation === 'vertical'
  const coordinate = (e: PointerEvent) => vertical ? e.clientX : e.clientY
  const nextValue = (initial: number, delta: number) => Math.min(max, Math.max(min, initial + (invert ? -delta : delta)))

  const move = (e: PointerEvent) => {
    const current = drag.current
    if (!current || e.pointerId !== current.pointerId) return
    const next = nextValue(current.initial, coordinate(e) - current.start)
    if (current.current === next) return
    current.current = next
    onChange(next)
  }

  const finish = (e: PointerEvent) => {
    const current = drag.current
    if (!current || e.pointerId !== current.pointerId) return
    drag.current = null
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
    } catch {
      // Capture may already be released.
    }
    onCommit?.(current.current)
  }

  return (
    <div
      role="separator"
      aria-label={ariaLabel}
      aria-orientation={orientation}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      className={`cc-darkroom-split-handle cc-scene-split-handle is-${orientation}${className ? ` ${className}` : ''}`}
      onPointerDown={(e) => {
        if (e.button !== 0 || drag.current) return
        e.preventDefault()
        e.currentTarget.focus({ preventScroll: true })
        try {
          e.currentTarget.setPointerCapture(e.pointerId)
        } catch {
          // Synthetic pointer events may not allow capture.
        }
        drag.current = { pointerId: e.pointerId, start: coordinate(e), initial: value, current: value }
      }}
      onPointerMove={move}
      onPointerUp={(e) => {
        move(e)
        finish(e)
      }}
      onPointerCancel={finish}
      onLostPointerCapture={finish}
      onKeyDown={(e) => {
        const before = vertical ? 'ArrowLeft' : 'ArrowUp'
        const after = vertical ? 'ArrowRight' : 'ArrowDown'
        if (e.key !== before && e.key !== after) return
        e.preventDefault()
        e.stopPropagation()
        const next = nextValue(value, (e.shiftKey ? 24 : 8) * (e.key === before ? -1 : 1))
        onChange(next)
        onCommit?.(next)
      }}
    />
  )
}
