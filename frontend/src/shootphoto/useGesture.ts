import { useLayoutEffect, useEffectEvent, useRef, useState } from 'react'
import type { Draft } from './scene.ts'
import type { EditKey } from '../shootpose/history.ts'

// Keep mouse-rate changes local. In particular they must not republish the scene to
// the covered editor, its timeline and the assistant for every pointermove.
export function useGesture(enabled: boolean, commit: (draft: Draft, key: EditKey) => void) {
  const pointer = useRef<
    { id: number; slider: boolean; key: symbol; value?: Draft; cancelled?: boolean } | undefined
  >(undefined)
  const [trial, preview] = useState<Draft>()
  const finish = useEffectEvent((e: PointerEvent) => {
    const d = pointer.current
    if (!d || d.id !== e.pointerId) return
    pointer.current = undefined
    preview(undefined)
    if (d.value && !d.cancelled && e.type === 'pointerup') commit(d.value, d.key)
  })
  useLayoutEffect(() => {
    if (!enabled) return
    const start = (e: PointerEvent) => {
      if (!e.isPrimary || !(e.target instanceof Element) || !e.target.closest('dialog.ph')) return
      pointer.current = {
        id: e.pointerId,
        slider: e.target.matches('input[type=range]'),
        key: Symbol('手调'),
      }
    }
    const stop = (e: PointerEvent) => finish(e)
    const blur = () => {
      pointer.current = undefined
      preview(undefined)
    }
    const right = (e: MouseEvent) => {
      if (e.button !== 2 || !pointer.current) return
      pointer.current.cancelled = true
      preview(undefined)
    }
    const cancel = (e: KeyboardEvent) => {
      const d = pointer.current
      if (!d?.value) return
      if (e.key === 'Escape' || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z')) {
        e.preventDefault()
        e.stopImmediatePropagation()
        d.cancelled = true
        preview(undefined)
      }
    }
    window.addEventListener('pointerdown', start, true)
    window.addEventListener('pointerup', stop, true)
    window.addEventListener('pointercancel', stop, true)
    window.addEventListener('lostpointercapture', stop, true)
    window.addEventListener('mousedown', right, true)
    window.addEventListener('blur', blur)
    window.addEventListener('keydown', cancel, true)
    return () => {
      window.removeEventListener('pointerdown', start, true)
      window.removeEventListener('pointerup', stop, true)
      window.removeEventListener('pointercancel', stop, true)
      window.removeEventListener('lostpointercapture', stop, true)
      window.removeEventListener('mousedown', right, true)
      window.removeEventListener('blur', blur)
      window.removeEventListener('keydown', cancel, true)
    }
  }, [enabled])
  const stage = (value: Draft, key?: EditKey) => {
    const d = pointer.current
    if (!enabled || !d || (!d.slider && typeof key !== 'symbol')) return false
    if (!d.cancelled) {
      d.value = value
      preview(value)
    }
    return true
  }
  return { trial, stage }
}
