// A browser can report capture loss with buttons=0 just before pointerup.
// Only that released state has a short deadline. A held pen can keep moving
// outside the viewport for as long as necessary, even if recapture fails.
export function recoverPointerCapture(
  viewport: HTMLElement,
  lost: PointerEvent,
  finish: (event?: PointerEvent) => void,
  outside: (event: PointerEvent) => void,
) {
  const { pointerId } = lost
  if (lost.target !== viewport || viewport.hasPointerCapture(pointerId)) return
  if (lost.buttons & 1) {
    try {
      viewport.setPointerCapture(pointerId)
      if (viewport.hasPointerCapture(pointerId)) return
    } catch { /* Fall back to tracking this pointer on the window. */ }
  }

  const controller = new AbortController()
  const options = { capture: true, signal: controller.signal }
  let timer: number | undefined
  const stop = () => {
    controller.abort()
    window.clearTimeout(timer)
  }
  const settle = (event?: PointerEvent) => {
    if (event && event.pointerId !== pointerId) return
    stop()
    finish(event?.type === 'pointerdown' ? undefined : event)
  }
  const released = () => { timer ??= window.setTimeout(settle, 64) }
  if (!(lost.buttons & 1)) released()
  // A second loss notification can arrive without a single real move
  // between the two. Only actual pressed movement can rescind a release.
  window.addEventListener('lostpointercapture', event => {
    if (event.pointerId === pointerId && event.target === viewport && !(event.buttons & 1)) released()
  }, options)
  window.addEventListener('pointermove', event => {
    if (event.pointerId !== pointerId) return
    if (!(event.buttons & 1)) return released()
    window.clearTimeout(timer)
    timer = undefined
    // Inside the viewport the React handler already owns this event.
    if (!event.composedPath().includes(viewport)) outside(event)
  }, options)
  window.addEventListener('pointerup', settle, options)
  window.addEventListener('pointercancel', settle, options)
  window.addEventListener('pointerdown', settle, options)
  window.addEventListener('blur', stop, { signal: controller.signal })
  return stop
}
