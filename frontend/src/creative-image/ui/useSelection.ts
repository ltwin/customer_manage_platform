import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import type { ImageToolID } from '../state/keymap.ts'
import type { ImageSession } from '../state/session.ts'
import type { TileWorkerPool } from '../workers/pool.ts'
import {
  coverageAt,
  operationForKeys,
  selectionBox,
  type Selection,
  type SelectionCommand,
  type SelectPoint,
  type SelectSize,
  type SelectOp,
  type SelectShape,
} from '../state/selection.ts'
import type { SelectionPreview } from './SelectionOverlay.tsx'

const SELECTION_PROGRESS_DELAY_MS = 400

type Keys = { shiftKey: boolean; altKey: boolean }
type Drag = {
  stopRecovery?: () => void
  id: number
  start: SelectPoint
  last: SelectPoint
  op: SelectOp
  points: SelectPoint[]
  move: boolean
  shape: SelectShape['kind']
  shift: boolean
  alt: boolean
  zoom: number
}
const nextMarquee = (t: 'rect' | 'ellipse'): 'rect' | 'ellipse' => (t === 'rect' ? 'ellipse' : 'rect')
const modeCursor = (op: SelectOp) => {
  if (op === 'replace') return 'crosshair'
  const mark = op === 'intersect' ? 'M16 16l6 6m-6 0 6-6' : op === 'add' ? 'M15 19h8m-4-4v8' : 'M15 19h8'
  const d = 'M1 11h7m6 0h7M11 1v7m0 6v7' + mark
  return `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="25" height="25"><path d="${d}" stroke="white" stroke-width="3"/><path d="${d}" stroke="black"/></svg>`)}") 11 11, crosshair`
}
export function isMarquee(t: ImageToolID): t is SelectShape['kind'] {
  return t === 'rect' || t === 'ellipse' || t === 'lasso'
}

export function useSelection(
  id: string,
  size: SelectSize,
  tool: ImageToolID,
  pool: RefObject<TileWorkerPool | null>,
  session: RefObject<ImageSession | null>,
  report: (message: string) => void,
) {
  const [value, setValue] = useState<Selection | null>(null)
  const [preview, setPreview] = useState<SelectionPreview | null>(null)
  const [marquee, setMarquee] = useState<'rect' | 'ellipse'>('rect')
  const [mode, setMode] = useState<SelectOp>('replace')
  const [keys, setKeys] = useState({ shiftKey: false, altKey: false })
  const [feather, setFeather] = useState(0)
  const [phase, setPhase] = useState<'idle' | 'pending' | 'slow'>('idle')
  const pending = phase !== 'idle'
  const showProgress = phase === 'slow'
  const active = useRef<Drag | null>(null)
  const job = useRef<AbortController | null>(null)
  const current = useRef<Selection | null>(null)
  const liveSize = useRef(size)
  const assign = useCallback((s: Selection | null) => {
    current.current = s
    setValue(s)
  }, [])
  const cancel = useCallback(() => {
    job.current?.abort()
    job.current = null
    active.current?.stopRecovery?.()
    active.current = null
    setPreview(null)
    setPhase('idle')
  }, [])
  const reset = useCallback(() => {
    cancel()
    session.current?.resetSelectionHistory()
    assign(null)
  }, [assign, cancel, session])
  useEffect(() => {
    reset()
    return cancel
  }, [id, reset, cancel])
  useEffect(() => {
    const prev = liveSize.current
    liveSize.current = size
    if (size.width === prev.width && size.height === prev.height) return
    // A paired crop/undo can install its matching selection in the same render.
    if (job.current || active.current) cancel()
    if (current.current && (current.current.width !== size.width || current.current.height !== size.height))
      assign(null)
  }, [size, cancel, assign])
  useEffect(() => {
    if (tool === 'rect' || tool === 'ellipse') setMarquee(tool)
    if (active.current) cancel()
    const blur = () => {
      setKeys({ shiftKey: false, altKey: false })
      if (active.current) cancel()
    }
    const change = (e: KeyboardEvent) => {
      if (!e.shiftKey && active.current) active.current.shift = false
      if (!e.altKey && active.current) active.current.alt = false
      if (e.key === 'Shift' || e.key === 'Alt') setKeys({ shiftKey: e.shiftKey, altKey: e.altKey })
    }
    window.addEventListener('blur', blur)
    window.addEventListener('keydown', change, true)
    window.addEventListener('keyup', change, true)
    return () => {
      window.removeEventListener('blur', blur)
      window.removeEventListener('keydown', change, true)
      window.removeEventListener('keyup', change, true)
    }
  }, [tool, cancel])
  const record = (after: Selection | null) => {
    session.current?.recordSelection(current.current, after)
    assign(after)
  }
  const pair = useCallback(
    (before: Selection | null, after: Selection | null) => {
      session.current?.pairSelection(before, after)
      assign(after)
    },
    [session, assign],
  )
  const step = async (redo: boolean) => {
    const doc = session.current
    if (!doc || pending || active.current) return
    const result = await doc.stepHistory(redo)
    if (doc === session.current && result.applied && result.selection !== undefined) assign(result.selection)
  }
  const execute = async (
    input: SelectionCommand | null | ((signal: AbortSignal) => Promise<SelectionCommand>),
    validate?: () => void,
  ) => {
    if (!input) {
      cancel()
      record(null)
      return
    }
    const worker = pool.current
    if (!worker || job.current) return
    const controller = new AbortController()
    job.current = controller
    // Block edits immediately, but keep the marquee and cursor steady for quick selections.
    setPhase('pending')
    const progressTimer = window.setTimeout(() => {
      if (job.current === controller) setPhase('slow')
    }, SELECTION_PROGRESS_DELAY_MS)
    try {
      const command = typeof input === 'function' ? await input(controller.signal) : input
      const old =
        command.type === 'all' || ((command.type === 'draw' || command.type === 'mask') && command.op === 'replace')
          ? null
          : current.current
      const s = await worker.select(
        old,
        { width: size.width, height: size.height },
        command,
        controller.signal,
      )
      if (!controller.signal.aborted) {
        validate?.()
        record(s)
      }
    } catch (e) {
      if (!controller.signal.aborted) report(e instanceof Error ? e.message : '选区计算失败')
    } finally {
      window.clearTimeout(progressTimer)
      if (!controller.signal.aborted) {
        job.current = null
        setPhase('idle')
        setPreview(null)
      }
    }
  }
  const effective = active.current?.op ?? operationForKeys(mode, keys.shiftKey, keys.altKey)
  const inside = (p: SelectPoint) => !!value && coverageAt(value, p.x, p.y) >= 128
  const begin = (pointerId: number, p: SelectPoint, ev: Keys, zoom: number) => {
    if (pending || active.current || !isMarquee(tool)) return false
    const op = operationForKeys(mode, ev.shiftKey, ev.altKey)
    active.current = {
      id: pointerId,
      start: p,
      last: p,
      zoom,
      shape: tool,
      points: [p],
      op,
      move: op === 'replace' && inside(p),
      shift: ev.shiftKey,
      alt: ev.altKey,
    }
    return true
  }
  const drag = (pointerId: number, p: SelectPoint, ev: Keys, space: boolean, done: boolean) => {
    const d = active.current
    if (!d || d.id !== pointerId) return
    if (d.move) {
      const dx = Math.round(p.x - d.start.x),
        dy = Math.round(p.y - d.start.y)
      setPreview({ shift: { x: dx, y: dy } })
      if (done) {
        active.current = null
        if (dx || dy) void execute({ type: 'move', dx, dy })
        else setPreview(null)
      }
      return
    }
    if (space && d.shape !== 'lasso')
      d.start = { x: d.start.x + p.x - d.last.x, y: d.start.y + p.y - d.last.y }
    d.last = p
    if (d.shape === 'lasso') d.points.push(p)
    const shape: SelectShape = {
      kind: d.shape,
      points:
        d.shape === 'lasso'
          ? d.points
          : selectionBox(d.start, p, ev.shiftKey && !d.shift, ev.altKey && !d.alt),
    }
    setPreview({ shape })
    if (!done) return
    active.current = null
    if (
      d.shape === 'lasso'
        ? d.points.length < 4
        : Math.min(
            Math.abs(shape.points[1]!.x - shape.points[0]!.x),
            Math.abs(shape.points[1]!.y - shape.points[0]!.y),
          ) *
            d.zoom <
          1
    ) {
      setPreview(null)
      if (d.op === 'replace' && Math.hypot(p.x - d.start.x, p.y - d.start.y) * d.zoom < 2) record(null)
      return
    }
    void execute({ type: 'draw', shape, op: d.op, feather })
  }
  return {
    value,
    preview,
    active,
    begin,
    drag,
    pending,
    showProgress,
    cancel,
    reset,
    step,
    pair,
    execute,
    mode,
    effective,
    setMode,
    feather,
    setFeather,
    marquee,
    canUndo: session.current?.canStepSelection(false) ?? false,
    canRedo: session.current?.canStepSelection(true) ?? false,
    cursor: (p: SelectPoint | null) =>
      showProgress
        ? 'progress'
        : active.current?.move || (!active.current && p && effective === 'replace' && inside(p))
          ? 'move'
          : modeCursor(effective),
    next: nextMarquee(marquee),
  }
}
