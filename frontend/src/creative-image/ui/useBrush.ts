import { borrowTip, currentBrush } from '../state/borrow.ts'
import type { BrushHint } from '../../creative-canvas/editor/brushHints.ts'
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type PointerEvent as ReactPointerEvent } from 'react'
import {
  BrushInput,
  adjustTip,
  brushGesture,
  brushPercent,
  defaultBrush,
  isBrushTool,
  handTip,
  stepBrushSize,
  stepHardness,
  type BrushPoint,
  type BrushSettings,
  type BrushTool,
} from '../state/brush.ts'
import { isEditableEventTarget, mac, resolveImageShortcut, type ImageShortcutAction, type ImageToolID } from '../state/keymap.ts'
import type { SampleSize } from '../state/brushSample.ts'
import type { StrokeEnd } from '../state/strokes.ts'
import { recoverPointerCapture } from './pointerCapture.ts'

type ColorTarget = 'foreground' | 'background'
type Scope = 'current' | 'all'
type XY = { x: number; y: number }
type ViewportEvent = ReactPointerEvent<HTMLDivElement>
type Args = {
  tool: ImageToolID
  targetKey: string
  zoom: number
  blocked: boolean
  spacePressed: boolean
  screenToDoc: (x: number, y: number) => XY
  colors: Record<ColorTarget, string>
  setColor: (target: ColorTarget, color: string) => void
  selectTool: (tool: ImageToolID) => void
  begin: (tool: BrushTool, settings: BrushSettings, point: BrushPoint) => boolean
  append: (points: BrushPoint[], predicted: BrushPoint[]) => void
  end: (reason: StrokeEnd) => Promise<boolean> | undefined
  validAnchor: (point: BrushPoint) => boolean
  lostCapture: () => void
  cancel: () => void
  sample: (point: BrushPoint, scope: Scope, size: SampleSize, signal: AbortSignal) => Promise<string | null>
  error: (message: string | null) => void
}

type Panel = XY & { editor: HTMLElement }
export type BrushCursorPoint = XY & { width: number; height: number; pressure: number; heading?: number }
type PickColor = {
  kind: 'sample'
  target: ColorTarget
  scope: Scope
  size: SampleSize
  original: string
  candidate: string | null
  point?: XY
  request?: AbortController
  released: boolean
}
type Tip = ReturnType<typeof defaultBrush>
type Capture = {
  id: number
  viewport: HTMLDivElement
  stopRecovery?: () => void
  rect: DOMRect
  toPoint: (event: PointerEvent) => BrushPoint & { time: number }
} & (
  | PickColor
  | { kind: 'adjust'; tool: BrushTool; start: XY; zoom: number; from: Tip }
  | { kind: 'stroke'; tool: BrushTool; input: BrushInput; last: BrushPoint; heading?: number }
)

function initialSettings() {
  return { brush: defaultBrush('brush'), eraser: defaultBrush('eraser'), dodge: defaultBrush('dodge'), burn: defaultBrush('burn') }
}

function release(capture: Capture) {
  capture.stopRecovery?.()
  if (capture.viewport.hasPointerCapture(capture.id)) capture.viewport.releasePointerCapture(capture.id)
}

function position(event: Pick<PointerEvent, 'clientX' | 'clientY'>, rect: DOMRect, pressure = 1): BrushCursorPoint {
  return { x: event.clientX - rect.left, y: event.clientY - rect.top, width: rect.width, height: rect.height, pressure }
}

export function useBrush(args: Args) {
  const { tool, targetKey, blocked, zoom, colors, spacePressed } = args
  const enabled = isBrushTool(tool) || tool === 'eyedropper'
  const [settings, setSettings] = useState(initialSettings)
  const [lastTone, setLastTone] = useState<'burn' | 'dodge'>('dodge')
  const [scope, setScope] = useState<Scope>('all')
  const [size, setSize] = useState<SampleSize>(1)
  const [alt, setAlt] = useState(false)
  const [target, setTarget] = useState<ColorTarget>('foreground')
  const [sample, setSample] = useState<Pick<PickColor, 'original' | 'candidate' | 'target'> | null>(null)
  const [panel, setPanel] = useState<Panel | null>(null)
  // A high-frequency pen move should re-render only the cursor, not the whole editor.
  const cursorRef = useRef<((point: BrushCursorPoint | null) => void) | null>(null)
  const setCursor = useCallback((point: BrushCursorPoint | null) => cursorRef.current?.(point), [])
  const [showSamplingRing, setShowSamplingRing] = useState(true)
  const [adjusting, setAdjusting] = useState(false)
  const active = useRef<Capture | null>(null)
  const sampling = useRef<PickColor | null>(null)
  const anchor = useRef<{ tool: BrushTool; point: BrushPoint } | null>(null)
  const confirmed = useRef<typeof anchor.current>(null)
  const anchorGeneration = useRef(0)
  const digits = useRef<ReturnType<typeof brushPercent>['next']>(null)
  const suppressMenu = useRef(false)
  const latest = useRef(args)
  useLayoutEffect(() => { latest.current = args })

  const temporary = alt && (tool === 'brush' || tool === 'eraser')
  const dropper = !adjusting && (tool === 'eyedropper' || !!sample || (temporary && !active.current))
  const tip = settings[isBrushTool(tool) ? tool : 'brush']
  const hint = useMemo(() => currentBrush(tool, tip, colors.foreground), [tool, tip, colors.foreground])
  const update = useCallback((id: BrushTool, patch: Partial<Tip>) => {
    setSettings(old => {
      const next = { ...old[id], ...patch }
      if (next.dynamics && (next.dynamics.min_width_px ?? 0) > next.size)
        next.dynamics = { ...next.dynamics, min_width_px: next.size }
      return { ...old, [id]: next }
    })
  }, [])
  // Until the first explicit choice, pen strokes use size pressure and
  // mouse strokes keep the traditional brush. Freeze it on the very first
  // down, without waiting for a hover event or a React state update.
  const autoPressure = useRef(true)
  const change = (patch: Partial<Tip>) => {
    if (!isBrushTool(tool) || active.current) return
    if (tool === 'brush' && patch.pressureSize !== undefined) autoPressure.current = false
    update(tool, patch)
  }
  // Toggling the effect for comparison keeps each tool's last lengths.
  const disabledTapers = useRef<Partial<Record<'brush' | 'eraser', Tip['dynamics']>>>({})
  const toggleTaper = () => {
    if ((tool !== 'brush' && tool !== 'eraser') || active.current) return
    if (tip.dynamics) disabledTapers.current[tool] = tip.dynamics
    change({ dynamics: tip.dynamics ? undefined : disabledTapers.current[tool] ??
      { start_px: 0, end_px: Math.max(12, tip.size * 2), min_width_px: 0 } })
  }
  const clearAnchor = useCallback(() => {
    anchorGeneration.current++
    anchor.current = confirmed.current = null
  }, [])
  const takeBrush = (hint: BrushHint) => {
    if (active.current || sampling.current || blocked) {
      args.error('请先结束当前操作，再取用画笔')
      return false
    }
    const picked = borrowTip(hint)
    if (picked.tool === 'brush') autoPressure.current = false
    delete disabledTapers.current[picked.tool]
    clearAnchor()
    setPanel(null)
    args.selectTool(picked.tool)
    setSettings(old => ({ ...old, [picked.tool]: picked.tip }))
    if (picked.color) args.setColor('foreground', picked.color)
    return true
  }
  const cancelSample = useCallback(() => {
    sampling.current?.request?.abort()
    sampling.current = null
    setSample(null)
  }, [])
  const cancel = useCallback(() => {
    const drag = active.current
    active.current = null
    cancelSample()
    setPanel(null)
    setCursor(null)
    digits.current = null
    if (!drag) return
    if (drag.kind === 'stroke') {
      clearAnchor()
      latest.current.cancel()
    } else if (drag.kind === 'adjust') {
      update(drag.tool, drag.from)
      setAdjusting(false)
    }
    release(drag)
  }, [cancelSample, clearAnchor, setCursor, update])

  // Explicit Escape discards the active stroke. On an OS interruption seal
  // only confirmed input, never the cancel event's position or predictions.
  const seal = useCallback((drag: Extract<Capture, { kind: 'stroke' }>, reason: StrokeEnd) => {
    active.current = null
    if (reason !== 'up') latest.current.append(drag.input.read([], true), [])
    const applied = latest.current.end(reason)
    const point = drag.input.endpoint
    if (applied && latest.current.validAnchor(point)) {
      // Fast Shift-clicks may use a pending endpoint. A no-op must not
      // permanently replace the last endpoint that changed actual pixels.
      const generation = anchorGeneration.current
      const next = { tool: drag.tool, point }
      anchor.current = next
      void applied.then(changed => {
        if (anchorGeneration.current !== generation) return
        if (changed) confirmed.current = next
        else if (anchor.current === next) anchor.current = confirmed.current
      })
    }
    release(drag)
  }, [])

  const interrupt = useCallback((reason: Exclude<StrokeEnd, 'up'>) => {
    const drag = active.current
    if (!drag) return
    if (drag.kind !== 'stroke') return cancel()
    seal(drag, reason)
    setCursor(null)
  }, [cancel, seal, setCursor])

  useLayoutEffect(() => {
    if (tool === 'burn' || tool === 'dodge') setLastTone(tool)
    clearAnchor()
    return cancel
  }, [targetKey, tool, clearAnchor, cancel])
  useLayoutEffect(() => {
    if (blocked) cancel()
  }, [blocked, cancel])
  useLayoutEffect(() => {
    const blur = () => {
      setAlt(false)
      interrupt('window-blur')
      setCursor(null)
    }
    const modifier = (event: KeyboardEvent) => {
      if (!event.isComposing) setAlt(event.altKey && !event.ctrlKey && !event.metaKey)
    }
    window.addEventListener('blur', blur)
    window.addEventListener('keydown', modifier, true)
    window.addEventListener('keyup', modifier, true)
    return () => {
      window.removeEventListener('blur', blur)
      window.removeEventListener('keydown', modifier, true)
      window.removeEventListener('keyup', modifier, true)
    }
  }, [interrupt, setCursor])

  const openPanel = (source: HTMLElement, x: number, y: number) => {
    const editor = source.closest<HTMLElement>('.cc-image-editor')
    if (!editor || !isBrushTool(tool) || active.current) return
    const rect = editor.getBoundingClientRect()
    setCursor(null)
    setPanel({ editor, x: x - rect.left, y: y - rect.top })
  }

  // Ignore superseded reads even when an underlying GPU readback cannot be aborted.
  const finishPick = (drag: PickColor) => {
    if (sampling.current !== drag || !drag.released || drag.request) return
    cancelSample()
    if (drag.candidate && latest.current.colors[drag.target] === drag.original) {
      latest.current.setColor(drag.target, drag.candidate)
    }
  }
  // One readback at a time. Coalesce movement while the GPU is busy; a
  // released gesture waits for its final pixel without keeping the ring visible.
  const pick = async (drag: PickColor, point: BrushPoint) => {
    const x = Math.floor(point.x), y = Math.floor(point.y)
    if (drag.point?.x === x && drag.point.y === y) return
    drag.point = { x, y }
    if (drag.request) return
    const request = new AbortController()
    drag.request = request
    try {
      while (!request.signal.aborted) {
        const at: XY = drag.point
        const picked = await latest.current.sample({ x: at.x, y: at.y, pressure: 1 }, drag.scope, drag.size, request.signal)
        if (request.signal.aborted) return
        drag.candidate = picked
        if (!drag.released) setSample({ original: drag.original, candidate: picked, target: drag.target })
        if (at === drag.point) break
      }
    } catch (e) {
      if (request.signal.aborted) return
      drag.candidate = null
      if (!drag.released) setSample({ original: drag.original, candidate: null, target: drag.target })
      latest.current.error(e instanceof Error ? e.message : '读取颜色失败，请重试')
    } finally {
      if (drag.request === request) {
        drag.request = undefined
        finishPick(drag)
      }
    }
  }

  const down = (e: ViewportEvent) => {
    if (active.current) return true
    suppressMenu.current = false
    if (!enabled || blocked || !e.isPrimary || isEditableEventTarget(e.target)) return false
    if (spacePressed || e.button === 1) {
      setCursor(null)
      return false
    }
    const mode = brushGesture(tool, e, mac)
    if (!mode) return false
    e.preventDefault()
    const viewport = e.currentTarget
    viewport.focus({ preventScroll: true })
    suppressMenu.current = mode === 'adjust' || mode === 'panel'
    if (mode === 'panel') {
      openPanel(viewport, e.clientX, e.clientY)
      return true
    }
    const rect = viewport.getBoundingClientRect()
    const toPoint = (event: PointerEvent) => ({
      ...args.screenToDoc(event.clientX - rect.left, event.clientY - rect.top),
      time: event.timeStamp,
      pressure: event.pressure,
    })
    const capture = { id: e.pointerId, viewport, rect, toPoint }
    digits.current = null
    if (mode === 'adjust') {
      cancelSample()
      if (!isBrushTool(tool)) return true
      active.current = { ...capture, kind: mode, tool, from: tip, zoom, start: { x: e.clientX, y: e.clientY } }
      setAdjusting(true)
    } else if (isBrushTool(mode)) {
      cancelSample()
      try {
        const pressureSize = mode === 'brush' && autoPressure.current ? e.pointerType === 'pen' : tip.pressureSize
        if (pressureSize !== tip.pressureSize) update(mode, { pressureSize })
        const frozen = handTip({ ...tip, pressureSize }, mode === 'brush' || mode === 'eraser')
        const input = new BrushInput(toPoint(e.nativeEvent), e.pointerType, frozen)
        const from = e.shiftKey && anchor.current?.tool === mode ? anchor.current.point : input.start
        if (!args.begin(mode, frozen, from)) return true
        active.current = { ...capture, kind: 'stroke', tool: mode, input, last: input.start }
        if (from.x !== input.start.x || from.y !== input.start.y) args.append([input.start], [])
      } catch (error) {
        cancel()
        args.error(error instanceof Error ? error.message : '画笔不可用，请重试')
        return true
      }
    } else {
      cancelSample()
      args.error(null)
      const channel = mode === 'sample' ? target : mode
      const original = colors[channel]
      const drag: Capture = {
        ...capture, kind: 'sample', scope, size, original, target: channel, candidate: null, released: false,
      }
      active.current = sampling.current = drag
      setSample({ original, candidate: null, target: channel })
      void pick(drag, toPoint(e.nativeEvent))
    }
    const pressure = active.current.kind === 'stroke' ? active.current.input.start.pressure : 1
    setCursor(position(e, rect, pressure))
    try {
      viewport.setPointerCapture(e.pointerId)
    } catch {
      cancel()
      args.error('未能跟踪指针，请重新按下')
    }
    return true
  }

  const advance = (drag: Capture, event: PointerEvent, final: boolean) => {
    if (drag.kind === 'adjust') {
      update(drag.tool, adjustTip(drag.from, event.clientX - drag.start.x, event.clientY - drag.start.y, drag.zoom))
      return
    }
    if (drag.kind === 'sample') {
      void pick(drag, drag.toPoint(event))
      return
    }
    const coalesced = event.getCoalescedEvents?.()
    const batch = coalesced?.length ? coalesced.map(drag.toPoint) : [drag.toPoint(event)]
    if (final && coalesced?.length) batch.push(drag.toPoint(event))
    const points = drag.input.read(batch, final)
    for (const p of points) {
      if (p.x !== drag.last.x || p.y !== drag.last.y)
        drag.heading = Math.atan2(p.y - drag.last.y, p.x - drag.last.x) * 180 / Math.PI
      drag.last = p
    }
    // Browser mouse extrapolation can overshoot a fast stop by an entire
    // tile. Pen-only prediction stays inside four CSS pixels of the tip.
    const predicted: BrushPoint[] = []
    if (!final && event.pointerType === 'pen') {
      const near = []
      for (const p of event.getPredictedEvents?.() ?? []) {
        if (near.length === 8 || Math.hypot(p.clientX - event.clientX, p.clientY - event.clientY) > 4) break
        near.push(drag.toPoint(p))
      }
      predicted.push(...drag.input.predict(near))
    }
    args.append(points, predicted)
  }

  const move = (e: ViewportEvent) => {
    const drag = active.current
    if (drag && drag.id !== e.pointerId) return true
    if (!drag && e.isPrimary && enabled) setAlt(e.altKey && !e.ctrlKey && !e.metaKey)
    if (!drag && (!enabled || blocked || panel || spacePressed || !e.isPrimary || e.buttons)) return false
    if (!drag) {
      setCursor(position(e, e.currentTarget.getBoundingClientRect()))
      return false
    }
    // A hover following early release isn't a sample, even if pointerup is still in flight.
    if (drag.kind === 'stroke' && !(e.buttons & 1)) return true
    advance(drag, e.nativeEvent, false)
    if (drag.kind !== 'adjust') {
      const pressure = drag.kind === 'stroke' ? drag.input.endpoint.pressure : 1
      setCursor({ ...position(e, drag.rect, pressure), heading: drag.kind === 'stroke' ? drag.heading : undefined })
    }
    return true
  }

  const up = (e: ViewportEvent) => {
    const drag = active.current
    if (!drag || drag.id !== e.pointerId) return false
    if (drag.kind === 'stroke' && e.type === 'lostpointercapture') {
      args.lostCapture()
      drag.stopRecovery ??= recoverPointerCapture(drag.viewport, e.nativeEvent, event => {
        if (active.current !== drag) return
        if (event?.type === 'pointerup') finish(drag, event)
        else interrupt(event ? 'pointer-cancel' : 'capture-timeout')
      }, event => {
        if (active.current === drag) advance(drag, event, false)
      })
    } else if (e.type === 'pointerup') finish(drag, e.nativeEvent)
    else interrupt('pointer-cancel')
    return true
  }

  const finish = (drag: Capture, event: PointerEvent) => {
    advance(drag, event, true)
    setCursor(position(event, drag.viewport.getBoundingClientRect()))
    if (drag.kind === 'stroke') return seal(drag, 'up')
    active.current = null
    if (drag.kind === 'adjust') setAdjusting(false)
    else {
      drag.released = true
      setSample(null)
      finishPick(drag)
    }
    release(drag)
  }

  const intercept = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && (active.current || sampling.current)) {
      e.preventDefault()
      e.stopPropagation()
      cancel()
      return true
    }
    // Numeric fields are guarded by the editor. A focused checkbox must
    // still allow tool shortcuts after the user toggles the sampling ring.
    if (panel) return true
    if (!active.current) return false
    if (e.code === 'Space' || resolveImageShortcut(e, { tool, hasActiveModalMode: false })) {
      e.preventDefault()
      e.stopPropagation()
    }
    return true
  }

  const shortcut = (action: ImageShortcutAction, e: KeyboardEvent) => {
    if (action !== 'brush:percent') digits.current = null
    switch (action) {
      case 'brush:smaller':
      case 'brush:larger':
        change({ size: stepBrushSize(tip.size, action === 'brush:smaller' ? -1 : 1) })
        break
      case 'brush:softer':
      case 'brush:harder':
        change({ hardness: stepHardness(tip.hardness, action === 'brush:softer' ? -1 : 1) })
        break
      case 'brush:percent': {
        if (e.repeat) break
        const { value, next } = brushPercent(Number(e.key), e.timeStamp, digits.current)
        digits.current = next
        change(tool === 'dodge' || tool === 'burn' ? { exposure: value } : { opacity: value })
        break
      }
      default: return false
    }
    return true
  }

  const contextMenu = (e: MouseEvent<HTMLDivElement>) => {
    if (!suppressMenu.current) return
    suppressMenu.current = false
    e.preventDefault()
    e.stopPropagation()
  }

  return {
    hint, takeBrush,
    tool, enabled, lastTone, selectTool: args.selectTool, tip, change, toggleTaper, panel, openPanel, closePanel: () => setPanel(null),
    target, setTarget, scope, setScope, size, setSize, sample, colors, dropper,
    showSamplingRing, setShowSamplingRing,
    active, down, move, up, cancel, contextMenu, clearAnchor, intercept, shortcut,
    cursorRef, showCursor: enabled && !blocked && !spacePressed && !panel,
    leave: () => { if (!active.current) setCursor(null) },
    adjusting, zoom,
  }
}

export type BrushController = ReturnType<typeof useBrush>
