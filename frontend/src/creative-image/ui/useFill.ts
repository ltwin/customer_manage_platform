import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { generateLayerID, type ImageLayer, type ImageManifest, type ImageState } from '../api.ts'
import type { ImageCompositor } from '../engine/compositor.ts'
import { insertLayer } from '../state/layerStack.ts'
import { applyImageOp, type ImageOperation } from '../state/apply.ts'
import {
  defaultFill,
  gradientEnd,
  paintBlockReason,
  paintFace,
  type FillSettings,
  type GradientLine,
  type PaintRequest,
} from '../state/fill.ts'
import type { ImageToolID } from '../state/keymap.ts'
import type { Selection, SelectPoint } from '../state/selection.ts'
import type { ImageSession } from '../state/session.ts'
import type { TileWorkerPool } from '../workers/pool.ts'

type Args = {
  onRenderEdit?: (id: string) => void
  tool: ImageToolID
  state: ImageState | null
  layer: ImageLayer | null
  mask: boolean
  selection: Selection | null
  sessionRef: RefObject<ImageSession | null>
  poolRef: RefObject<TileWorkerPool | null>
  compositorRef: RefObject<ImageCompositor | null>
  blocked: boolean
  setBusy: (s: string | null) => void
  error: (s: string | null) => void
}
type Preview = { state: ImageState; manifests: ReadonlyMap<string, ImageManifest> }
type GradientDraft = {
  session: ImageSession
  gpu: ImageCompositor
  state: ImageState
  layer: ImageLayer
  mask: boolean
  selection: Selection | null
  settings: FillSettings
  line: GradientLine
  controller: AbortController
  owned: Set<string>
  claimed: boolean
  start(): Promise<ImageOperation | null>
}

function releasePreview({ session, gpu, owned }: GradientDraft) {
  if (!owned.size) return
  const live = new Set<string>()
  session.seedLocalPixels((id) => live.add(id))
  gpu.releaseInactiveImports(live, owned)
}

type Active = { pointer: number; handle: 'start' | 'end'; from: GradientLine; previous: GradientLine | null }
const length = (a: SelectPoint, b: SelectPoint) => Math.hypot(a.x - b.x, a.y - b.y)
function valid(line: GradientLine | null): line is GradientLine {
  return !!line && length(line.start, line.end) > 0.01
}

export function useFill({
  onRenderEdit,
  state,
  layer,
  tool,
  mask,
  selection,
  sessionRef,
  poolRef,
  compositorRef,
  blocked,
  setBusy,
  error,
}: Args) {
  const [settings, update] = useState(defaultFill)
  const [dialog, setDialog] = useState(false)
  const [line, setLine] = useState<GradientLine | null>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [lastTool, setLastTool] = useState<'gradient' | 'bucket'>('bucket')
  const drag = useRef<Active | null>(null)
  const job = useRef<AbortController | null>(null)
  const painting = useRef(false)
  const draft = useRef<GradientDraft | null>(null)
  const previous = useRef<Promise<void>>(Promise.resolve())
  const frozen = useRef<(() => void) | null>(null)
  const target = mask ? '图层蒙版' : '图像像素'
  const change = (next: FillSettings) => {
    const linked =
      settings.colors.length === 2 &&
      settings.colors[0]!.color === settings.foreground &&
      settings.colors[1]!.color === settings.background
    update(
      linked && next.colors === settings.colors
        ? {
            ...next,
            colors: [
              { at: 0, color: next.foreground },
              { at: 1, color: next.background },
            ],
          }
        : next,
    )
  }
  const cancel = useCallback(() => {
    drag.current = null
    frozen.current = null
    job.current?.abort()
    draft.current?.controller.abort()
    setLine(null)
    setPreview(null)
    setDialog(false)
  }, [])
  useEffect(() => {
    if (tool === 'gradient' || tool === 'bucket') setLastTool(tool)
    cancel()
  }, [layer?.id, mask, tool, cancel])
  useEffect(() => {
    if (blocked && !painting.current) cancel()
  }, [blocked, cancel])
  useEffect(() => {
    const blur = () => {
      if (drag.current) cancel()
    }
    const ctl = job
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('blur', blur)
      ctl.current?.abort()
    }
  }, [cancel])
  const blockedNow = (copying = false) => {
    if (blocked || painting.current) return true
    const message = paintBlockReason(state?.layers ?? [], layer, mask, selection, copying)
    if (message) error(message)
    if (!message && !copying && !mask && layer?.demo_node?.type === 'renderPass') {
      onRenderEdit?.(layer.id)
      return true
    }
    return !!message
  }
  const commit = async (
    request: Exclude<PaintRequest, { copy: true }> | { copy: true; after: (id: string) => void },
  ) => {
    const copied = 'copy' in request ? request.after : null
    const session = sessionRef.current,
      gpu = compositorRef.current,
      pool = poolRef.current
    if (!session || !gpu || !pool || !state || !layer || blockedNow(!!copied)) return
    try {
      frozen.current?.()
    } catch {
      cancel()
      error('渐变目标已经改变，请重新绘制')
      return
    }
    const label =
      'copy' in request
        ? '通过拷贝的图层'
        : 'invert' in request
          ? '反相'
          : 'line' in request
            ? '渐变'
            : request.seed
              ? '油漆桶'
              : '填充'
    // Wait before computing a replacement, not only before publishing it.
    // A previously captured React layer can still reference the pre-pen root.
    if (session.pendingStrokes) {
      painting.current = true
      setBusy('正在应用' + label + '…')
      try {
        await session.flushStrokes()
      } catch (e) {
        error(e instanceof Error ? e.message : '笔迹尚未就绪')
        return
      } finally {
        painting.current = false
        setBusy(null)
      }
    }
    if (session !== sessionRef.current || gpu !== compositorRef.current) return
    const source = session.snapshot().projected
    const targetLayer = source?.layers.find(item => item.id === layer.id)
    const reason = paintBlockReason(source?.layers ?? [], targetLayer ?? null, mask, selection, !!copied)
    if (!source || !targetLayer || reason) {
      error(reason ?? '编辑目标已变化，请重新操作')
      return
    }
    if (
      !mask &&
      !copied &&
      targetLayer.transform_source &&
      !window.confirm(`${label}将固定此图层的当前变换。可通过撤销恢复原始变换。继续${label}？`)
    )
      return
    const guard = session.guardRender([targetLayer.id], mask ? 'mask' : 'pixels', !!copied)
    // A confirmation can arrive during debounce, GPU work or after display.
    // Claim the exact inputs synchronously before setBusy cleans up the effect.
    const candidate = draft.current
    const ready =
      'line' in request &&
      candidate &&
      candidate.line === request.line &&
      candidate.settings === settings &&
      candidate.selection === selection &&
      candidate.state === source &&
      candidate.session === session &&
      candidate.layer === targetLayer &&
      candidate.gpu === gpu &&
      candidate.mask === mask &&
      !candidate.controller.signal.aborted
        ? candidate
        : null
    if (ready) {
      ready.claimed = true
      draft.current = null
    }
    job.current?.abort()
    const controller = ready?.controller ?? new AbortController()
    job.current = controller
    painting.current = true
    setBusy('正在应用' + label + '…')
    error(null)
    let op: ImageOperation | null = null
    try {
      op = ready
        ? await ready.start()
        : await paintFace({
            session,
            gpu,
            pool,
            layers: source.layers,
            layer: targetLayer,
            mask,
            settings,
            selection,
            request,
            canvas: source.canvas,
            signal: controller.signal,
          })
      controller.signal.throwIfAborted()
      const now = session.snapshot().projected
      const latest = now?.layers.find((l) => l.id === targetLayer.id)
      if (
        !now ||
        session !== sessionRef.current ||
        now.canvas.width !== source.canvas.width ||
        now.canvas.height !== source.canvas.height ||
        !latest ||
        latest.offset_x !== targetLayer.offset_x ||
        latest.offset_y !== targetLayer.offset_y ||
        paintBlockReason(now.layers, latest, mask, selection, !!copied) ||
        (mask
          ? !latest.mask ||
            latest.mask.manifest_root_id !== targetLayer.mask?.manifest_root_id ||
            latest.mask.default_fill !== targetLayer.mask?.default_fill
          : latest.manifest_root_id !== targetLayer.manifest_root_id ||
            !!latest.locked_transparency !== !!targetLayer.locked_transparency ||
            JSON.stringify(latest.transform_source) !== JSON.stringify(targetLayer.transform_source))
      ) {
        throw new Error('编辑期间目标已变化，请确认图层后重试')
      }
      guard()
      if (copied) {
        if (!op || op.op !== 'set_layer_pixels') throw new Error('选中的区域没有可复制的像素')
        const id = generateLayerID()
        op = insertLayer(now.layers, latest, {
          ...latest,
          id,
          name: `图层 ${now.layers.length + 1}`,
          // Selection copy samples a new raster, never a whole render pass.
          demo_node: undefined,
          transform_source: undefined,
          mask: undefined,
          locked_position: false,
          locked_pixels: false,
          locked_transparency: false,
          clipped: false,
          pixel_bounds: op.pixel_bounds,
          manifest_root_id: op.manifest_root_id,
        })
        await session.commitOps({ label, ops: [op], localEdit: true })
        copied(id)
      } else if (op) await session.commitOps({ label: label + ' · ' + target, ops: [op], localEdit: true })
      frozen.current = null
      setLine(null)
      setPreview(null)
    } catch (e) {
      // A synchronous refusal can batch both busy updates into one render,
      // so effect cleanup alone cannot clear this claimed, discarded root.
      if (ready) setPreview(null)
      if (op) session.discardStaged([op])
      if (!controller.signal.aborted) error(e instanceof Error ? e.message : '填色失败')
    } finally {
      if (ready) releasePreview(ready)
      if (job.current === controller) job.current = null
      painting.current = false
      setBusy(null)
    }
  }
  // Preview roots are temporary. They never enter the projected session,
  // history, background preview publisher or the document outbox.
  useEffect(() => {
    const session = sessionRef.current,
      gpu = compositorRef.current,
      pool = poolRef.current
    if (!valid(line) || !layer || !state || !session || !gpu || !pool || blocked) {
      setPreview(null)
      return
    }
    const controller = new AbortController()
    const owned = new Set<string>()
    let pending: ImageOperation | null = null
    let work: Promise<ImageOperation | null> | undefined
    const task: GradientDraft = {
      session,
      gpu,
      state,
      layer,
      mask,
      selection,
      settings,
      line,
      controller,
      owned,
      claimed: false,
      start() {
        if (!work) {
          // A queued preview sees its cancellation before reading a single
          // tile. Never overlap an old bake with the newer drag position.
          work = previous.current.then(() =>
            paintFace({
              session,
              gpu,
              pool,
              layers: state.layers,
              layer,
              mask,
              settings,
              selection,
              request: { line },
              canvas: state.canvas,
              signal: controller.signal,
            }),
          )
          previous.current = work.then(
            () => {},
            () => {},
          )
        }
        return work
      },
    }
    draft.current = task
    const render = async () => {
      if (task.claimed || controller.signal.aborted) return
      try {
        const op = await task.start()
        if (task.claimed) return
        if (!op) {
          if (!controller.signal.aborted) setPreview(null)
          return
        }
        if (controller.signal.aborted) {
          session.discardStaged([op])
          return
        }
        pending = op
        const next = applyImageOp(state, op)
        const manifests = await session.pixelsForRead(
          next.layers.filter((l) => l.id === layer.id),
          (id, t) => {
            if (!task.claimed && !controller.signal.aborted) {
              owned.add(id)
              gpu.adoptImportedTile(id, t)
            }
          },
        )
        if (!task.claimed && !controller.signal.aborted) setPreview({ state: next, manifests })
      } catch (e) {
        if (!task.claimed && !controller.signal.aborted) {
          if (draft.current === task) draft.current = null
          setPreview(null)
          error(e instanceof Error ? e.message : '渐变预览失败')
        }
      }
    }
    const timer = window.setTimeout(() => void render(), drag.current ? 70 : 0)
    return () => {
      clearTimeout(timer)
      if (draft.current === task) draft.current = null
      if (task.claimed) return
      controller.abort()
      if (pending) session.discardStaged([pending])
      releasePreview(task)
    }
  }, [line, settings, selection, layer, mask, state, sessionRef, compositorRef, poolRef, blocked, error])
  const begin = (pointer: number, p: SelectPoint, zoom: number) => {
    if (blockedNow() || !state) return
    error(null)
    if (tool === 'bucket') {
      if (p.x >= 0 && p.y >= 0 && p.x < state.canvas.width && p.y < state.canvas.height)
        void commit({
          color: settings.foreground,
          opacity: settings.opacity,
          seed: { x: Math.floor(p.x), y: Math.floor(p.y) },
        })
      return
    }
    if (!line && layer)
      frozen.current = sessionRef.current?.guardRender([layer.id], mask ? 'mask' : 'pixels', false) ?? null
    const handle = line && length(line.start, p) * zoom <= 10 ? 'start' : 'end'
    const from = line && length(line[handle], p) * zoom <= 10 ? line : { start: p, end: p }
    drag.current = { pointer, handle, from, previous: line }
    setLine(from)
  }
  const move = (p: SelectPoint, shift: boolean, done: boolean) => {
    const d = drag.current
    if (!d) return
    const fixed = d.from[d.handle === 'start' ? 'end' : 'start']
    const next = { ...d.from, [d.handle]: gradientEnd(fixed, p, shift) }
    if (done) {
      drag.current = null
      if (!valid(next) && !d.previous) frozen.current = null
    }
    // Pointer-up usually repeats the final move coordinates. Keep the
    // existing draft and its in-flight computation in that case.
    const result = done && !valid(next) ? d.previous : next
    setLine((old) =>
      old && result && !length(old.start, result.start) && !length(old.end, result.end) ? old : result,
    )
  }
  const confirm = () => {
    if (valid(line) && !drag.current) void commit({ line })
  }
  const open = () => {
    if (!blockedNow()) setDialog(true)
  }
  return {
    painting,
    settings,
    change,
    dialog,
    open,
    close: () => setDialog(false),
    copy: (onCopied: (id: string) => void) => void commit({ copy: true, after: onCopied }),
    invert: () => void commit({ invert: true }),
    fill: (color: string, opacity: number) => {
      setDialog(false)
      void commit({ color, opacity })
    },
    line,
    preview,
    drag,
    begin,
    move,
    cancel,
    confirm,
    target,
    lastTool,
    swap: () => change({ ...settings, foreground: settings.background, background: settings.foreground }),
    reset: () =>
      change({ ...settings, foreground: defaultFill.foreground, background: defaultFill.background }),
  }
}
