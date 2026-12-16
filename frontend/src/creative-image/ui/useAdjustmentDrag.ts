import { useLayoutEffect, useRef, type PointerEvent as Pointer } from 'react'

type DragEdit<T> = {
  disabled: boolean
  start: () => void
  preview: (next: T | null) => void
  commit: (next: T) => void
}

// Hold the starting values across re-renders. Losing capture, blur or Esc
// must cancel even if the last preview was still queued for the next frame.
export function useAdjustmentDrag<T>(edit: DragEdit<T>) {
  const drag = useRef<{ id: number; owner: Element; update: (e: Pointer) => T; last: T } | null>(null)
  const cancel = useRef(() => {})
  function finish(commit: boolean) {
    const d = drag.current
    if (!d) return
    drag.current = null
    d.owner.removeAttribute('data-adjustment-drag')
    if (d.owner.hasPointerCapture(d.id)) d.owner.releasePointerCapture(d.id)
    if (commit && !edit.disabled) edit.commit(d.last)
    else edit.preview(null)
  }
  useLayoutEffect(() => { cancel.current = () => finish(false) })
  useLayoutEffect(() => {
    const reset = () => cancel.current()
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !drag.current) return
      e.preventDefault()
      e.stopPropagation()
      reset()
    }
    if (edit.disabled) reset()
    window.addEventListener('blur', reset)
    window.addEventListener('keydown', key, true)
    return () => {
      window.removeEventListener('blur', reset)
      window.removeEventListener('keydown', key, true)
      reset()
    }
  }, [edit.disabled])
  return {
    active: () => drag.current !== null,
    begin(e: Pointer, update: (e: Pointer) => T, initial: T) {
      if (edit.disabled || drag.current || !e.isPrimary || e.button !== 0) return
      e.currentTarget.setPointerCapture(e.pointerId)
      e.currentTarget.setAttribute('data-adjustment-drag', '')
      edit.start()
      drag.current = { id: e.pointerId, owner: e.currentTarget, update, last: initial }
      edit.preview(initial)
    },
    events: {
      onPointerMove(e: Pointer) {
        const d = drag.current
        if (!d || d.id !== e.pointerId) return
        d.last = d.update(e)
        edit.preview(d.last)
      },
      onPointerUp(e: Pointer) { if (drag.current?.id === e.pointerId) finish(true) },
      onPointerCancel(e: Pointer) { if (drag.current?.id === e.pointerId) finish(false) },
      onLostPointerCapture(e: Pointer) { if (drag.current?.id === e.pointerId) finish(false) },
    },
  }
}
