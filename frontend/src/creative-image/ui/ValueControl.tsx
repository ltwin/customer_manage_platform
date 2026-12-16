import { useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode, type PointerEvent as ReactPointerEvent } from 'react'
import { ChevronDown } from 'lucide-react'

type Props = {
  label: string
  caption?: string
  className?: string
  unit?: string
  value: number
  min?: number
  max?: number
  step?: number | 'any'
  disabled?: boolean
  layout?: 'popup' | 'inline' | 'stack' | 'range'
  children?: ReactNode
  sliderLabel?: string
  sliderLimit?: number
  onStart?: () => void
  onClear?: () => void
  onChange: (value: number) => void
  // Document properties preview locally and commit once per gesture.
  onPreview?: (value: number | null, alt?: boolean) => void
  altPreviewHint?: string
}

type Drag = { id: number; from: number; start: number; last: number; alt: boolean; owner: HTMLElement }

export function ValueControl({
  children, label, caption = label, className = 'cc-image-opt-field', unit, value, min, max, step = 1,
  disabled, layout = 'popup', sliderLabel, sliderLimit, onStart, onClear, onChange, onPreview, altPreviewHint,
}: Props) {
  const [text, setText] = useState<string | null>(null)
  const [temporary, setTemporary] = useState<number | null>(null)
  const [adjusting, setAdjusting] = useState(false)
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const popup = useRef<HTMLSpanElement>(null)
  const original = useRef(value)
  const drag = useRef<Drag | null>(null)
  const typed = useRef<number | null>(null)
  const cancelledRange = useRef(false)
  const active = temporary ?? value
  const clamp = (n: number) => Math.max(min ?? -Infinity, Math.min(max ?? Infinity, n))

  const finishTyping = (commit: boolean) => {
    const n = typed.current
    typed.current = null
    setText(null)
    if (!onPreview || n === null) return
    onPreview(null)
    setTemporary(null)
    if (commit && !disabled && n !== original.current) onChange(n)
  }

  const finish = (commit: boolean) => {
    const d = drag.current
    if (!d) return
    drag.current = null
    // A native range may keep producing input after Escape releases
    // pointer capture. Only a new gesture may start changing it again.
    if (!commit && d.owner.tagName === 'INPUT') cancelledRange.current = true
    setAdjusting(false)
    delete d.owner.dataset.valueAdjusting
    if (d.owner.hasPointerCapture(d.id)) d.owner.releasePointerCapture(d.id)
    setTemporary(null)
    if (onPreview) {
      onPreview(null)
      if (commit && d.last !== d.from && !disabled) onChange(d.last)
    } else if (!commit && d.last !== d.from) {
      if (!Number.isFinite(d.from)) onClear?.()
      else onChange(d.from)
    }
  }
  const change = (n: number) => {
    const d = drag.current
    if (!d) { onStart?.(); return onChange(n) }
    if (d.last === n || disabled) return
    d.last = n
    if (onPreview) {
      setTemporary(n)
      onPreview(n, d.alt)
    } else onChange(n)
  }
  const start = (e: ReactPointerEvent<HTMLElement>) => {
    if (disabled || drag.current || e.button !== 0 || !e.isPrimary) return
    if (e.currentTarget.tagName !== 'INPUT') e.preventDefault()
    // Blur commits and clears typed.current synchronously, while the preview
    // prop can still be one frame behind. Keep the same control's new value.
    const from = typed.current ?? value
    if (document.activeElement instanceof HTMLInputElement && document.activeElement !== e.currentTarget)
      document.activeElement.blur()
    cancelledRange.current = false
    onStart?.()
    setText(null)
    const owner = e.currentTarget
    try { owner.setPointerCapture(e.pointerId) } catch {
      cancelledRange.current = true
      return
    }
    owner.dataset.valueAdjusting = ''
    setAdjusting(true)
    drag.current = { id: e.pointerId, owner, start: e.clientX, from, last: from, alt: !!altPreviewHint && e.altKey }
    if (drag.current.alt) onPreview?.(from, true)
  }
  const events = {
    onPointerDown: start,
    onPointerUp: (e: ReactPointerEvent) => { if (e.pointerId === drag.current?.id) finish(true) },
    onPointerCancel: (e: ReactPointerEvent) => { if (e.pointerId === drag.current?.id) finish(false) },
    onLostPointerCapture: (e: ReactPointerEvent) => { if (e.pointerId === drag.current?.id) finish(false) },
  }
  // Keep the window listener attached through synchronous modifier-key
  // renders in the layer dock, but preview with the latest slider callback.
  const previewModifier = useEffectEvent((d: Drag) => onPreview?.(d.last, d.alt))
  const cancel = useRef(() => {})
  useLayoutEffect(() => {
    cancel.current = () => {
      finish(false)
      if (typed.current !== null) finishTyping(false)
    }
  })
  useLayoutEffect(() => {
    if (disabled) {
      cancel.current()
      setOpen(false)
    }
    return () => cancel.current()
  }, [disabled])
  useLayoutEffect(() => {
    if (!adjusting && !open) return
    const close = () => {
      cancel.current()
      setOpen(false)
    }
    const key = (e: KeyboardEvent) => {
      const d = drag.current
      if (d && altPreviewHint && e.key === 'Alt' && !e.isComposing) {
        e.preventDefault()
        if (d.alt !== e.altKey) {
          d.alt = e.altKey
          previewModifier(d)
        }
        return
      }
      if (e.type !== 'keydown' || e.key !== 'Escape' || (!open && !d)) return
      e.preventDefault()
      e.stopPropagation()
      close()
    }
    window.addEventListener('blur', close)
    window.addEventListener('keydown', key, true)
    if (altPreviewHint) window.addEventListener('keyup', key, true)
    return () => {
      window.removeEventListener('blur', close)
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('keyup', key, true)
    }
  }, [open, adjusting, altPreviewHint])

  // Use the top layer so the narrow, scrollable options bar never clips the slider.
  useLayoutEffect(() => {
    const box = popup.current, anchor = trigger.current
    if (!open || !box || !anchor) return
    box.showPopover()
    const place = () => {
      const rect = anchor.getBoundingClientRect()
      box.style.left = Math.max(6, Math.min(innerWidth - box.offsetWidth - 6, rect.right - box.offsetWidth)) + 'px'
      box.style.top = (rect.bottom + box.offsetHeight + 6 < innerHeight ? rect.bottom + 4 : rect.top - box.offsetHeight - 4) + 'px'
    }
    const outside = (e: Event) => {
      if (!box.contains(e.target as Node) && !anchor.contains(e.target as Node)) setOpen(false)
    }
    place()
    window.addEventListener('pointerdown', outside, true)
    window.addEventListener('focusin', outside, true)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('focusin', outside, true)
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
      box.hidePopover()
    }
  }, [open])

  const name = (
    <span className="cc-value-name" title={disabled ? undefined : altPreviewHint ?? '左右拖动调整，按住 Shift 加速'}
      {...events} onPointerMove={e => {
        const d = drag.current
        if (!d || d.id !== e.pointerId) return
        const dx = e.clientX - d.start
        const base = Number.isFinite(d.from) ? d.from : 0
        const unit = step === 'any' ? e.altKey ? 0.1 : 1 : step
        change(clamp(Number((base + Math.round(dx) * unit * (e.shiftKey ? 10 : 1)).toFixed(4))))
      }}>{caption}</span>
  )
  const current = Number.isFinite(active) ? active : min ?? 0
  const limit = sliderLimit ?? max ?? 20000
  const slider = (
    <input type="range" title={altPreviewHint} aria-label={sliderLabel ?? (layout === 'range' ? label : label + '滑条')}
      min={min ?? Math.min(-limit, current)} max={Math.max(limit, current)} step={step}
      value={current} disabled={disabled}
      {...events}
      onKeyDown={e => {
        if (/^(Arrow|Page|Home|End)/.test(e.key)) cancelledRange.current = false
      }}
      onChange={e => {
        if (disabled || cancelledRange.current) return
        const n = e.currentTarget.valueAsNumber
        change(clamp(step === 'any' ? Number(n.toFixed(2)) : n))
      }} />
  )
  const number = (
    <span className="cc-value-box">
      <input type="number" aria-label={label} className="cc-image-input is-num"
        min={min} max={max} step={step} disabled={disabled}
        data-editing-value={text !== null ? '' : undefined}
        value={text ?? (Number.isFinite(active) ? active : '')}
        onFocus={e => { original.current = value; onStart?.(); e.currentTarget.select() }}
        onChange={e => {
          const { value: raw, valueAsNumber: n } = e.currentTarget
          setText(raw)
          if (onPreview) {
            typed.current = Number.isFinite(n) ? clamp(n) : null
            setTemporary(typed.current)
            onPreview(typed.current)
          } else if (Number.isFinite(n)) onChange(clamp(n))
          else if (!raw) onClear?.()
        }}
        onBlur={() => finishTyping(true)}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing || (e.key !== 'Escape' && e.key !== 'Enter')) return
          if (onPreview) {
            e.preventDefault()
            e.stopPropagation()
            finishTyping(e.key === 'Enter')
          } else if (e.key === 'Escape') {
            if (Number.isFinite(original.current)) onChange(original.current)
            else onClear?.()
          }
          if (e.currentTarget.closest('.cc-brush-options,.cc-brush-panel')) {
            e.preventDefault()
            e.stopPropagation()
          }
          const panel = e.currentTarget.closest<HTMLElement>('.cc-brush-panel')
          if (panel) panel.focus({ preventScroll: true })
          else e.currentTarget.blur()
        }} />
      {unit && <span className="cc-value-unit">{unit}</span>}
      {layout === 'popup' && <>
        <button type="button" ref={trigger} className="cc-value-trigger" aria-label="展开滑杆"
          aria-description={label} aria-expanded={open} disabled={disabled} title={label + '滑杆'}
          onClick={() => setOpen(!open)}><ChevronDown size={12} /></button>
        {open && <span ref={popup} popover="manual" className="cc-value-popup">{slider}</span>}
      </>}
    </span>
  )
  return (
    <span className={className + ' cc-value-control'} data-value={label} data-disabled={!!disabled}>
      {name}
      {layout === 'inline' || layout === 'range' ? slider : null}
      {layout === 'range'
        ? children ?? <span className="cc-image-num-chip">{active}{unit}</span>
        : number}
      {layout === 'stack' && slider}
    </span>
  )
}
