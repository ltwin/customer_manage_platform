import type { ImageLayer, ImageManifest, ImageState } from '../api'
import type { BrushPoint, BrushSettings, BrushTool } from '../state/brush'
import { averageColor, averageMask, sampleBounds, type SampleSize } from '../state/brushSample'
import { brushBlockReason, visibleCoverage } from '../state/fill'
import type { DecodedTileSlice } from '../state/imageDecode'
import { samplingPlan } from '../state/placement'
import type { Selection } from '../state/selection'
import type { ImageSession } from '../state/session'
import { CoverageRecorder } from '../state/strokeCoverage'
import type { StrokeEnd, StrokePatch, StrokeTicket } from '../state/strokes'
import { BrushEngine, BRUSH_STROKE_BYTES, brushTileBytes, type BrushStroke } from './brush'
import type { ImageCompositor, CompositorScene, BrushPreviewTile } from './compositor'
import type { ImageGpuDevice } from './device'
import { intersectRect, unionRect, type IntRect } from './geometry'

type Input = {
  tool: BrushTool
  settings: BrushSettings
  color: string
  mask: boolean
  layer: ImageLayer
  selection: Selection | null
  canvas: ImageState['canvas']
}

type Source = {
  edge: 256 | 512
  x: number
  y: number
  slots: Map<string, string>
  sampled?: ReturnType<typeof sampledCells>
}

type Cell = IntRect & {
  key: string
  tx: number
  ty: number
  coverage?: Uint8Array
  loaded?: Promise<void>
  lastHit: number
  touched: IntRect
  compact?: { texture: GPUTexture; release: () => void }
  release?: () => void
  provisional?: boolean
  before?: Promise<Uint8Array>
  output?: ReturnType<BrushStroke['readWithCoverage']>
}

const message = (e: unknown) => e instanceof Error ? e.message : '笔迹处理失败，请重试'
const cellKey = (x: number, y: number) => x + ',' + y
const channels = (mask: boolean) => mask ? 1 : 4

// Only compare actual stroke bounds. Predictions have been rolled back by
// readback. Do not treat a fully clipped or same-colour stroke as an edit.
function cellChanged(c: Cell, pixels: Uint8Array, before: Uint8Array, stride: number) {
  const area = c.touched
  const row = c.width * stride
  const left = (area.x - c.x) * stride
  const top = area.y - c.y
  for (let y = top; y < top + area.height; y++) {
    const from = y * row + left
    const end = from + area.width * stride
    for (let i = from; i < end; i++) if (pixels[i] !== before[i]) return true
  }
  return false
}

function blankCell(layer: ImageLayer, mask: boolean, edge: number) {
  const pixels = new Uint8Array(edge * edge * channels(mask))
  return mask && layer.mask?.default_fill === 'white' ? pixels.fill(255) : pixels
}

function extendCell(layer: ImageLayer, mask: boolean, edge: number,
  original?: { pixels: Uint8Array; width: number; height: number }) {
  if (original?.width === edge && original.height === edge) return original.pixels
  const pixels = blankCell(layer, mask, edge)
  if (original) {
    const stride = original.width * channels(mask)
    for (let i = 0; i < original.height; i++) {
      pixels.set(original.pixels.subarray(i * stride, (i + 1) * stride), i * edge * channels(mask))
    }
  }
  return pixels
}

function span(a: BrushPoint, b: BrushPoint, size: number): IntRect {
  const r = size / 2 + 1
  const x = Math.floor(Math.min(a.x, b.x) - r), y = Math.floor(Math.min(a.y, b.y) - r)
  return { x, y, width: Math.ceil(Math.max(a.x, b.x) + r) - x, height: Math.ceil(Math.max(a.y, b.y) + r) - y }
}

// Cover the swept tip, not the whole bounding box of a long diagonal.
function crosses(a: BrushPoint, b: BrushPoint, tile: IntRect, radius: number) {
  let from = 0, to = 1
  for (const axis of ['x', 'y'] as const) {
    const min = tile[axis] - radius
    const max = tile[axis] + (axis === 'x' ? tile.width : tile.height) + radius
    const delta = b[axis] - a[axis]
    if (!delta) {
      if (a[axis] < min || a[axis] > max) return false
    } else {
      const v = (min - a[axis]) / delta, u = (max - a[axis]) / delta
      from = Math.max(from, Math.min(u, v))
      to = Math.min(to, Math.max(u, v))
    }
  }
  return from <= to
}

// On the first stroke over a parametrically transformed image only its
// footprint is needed for feedback. Materialize the rest after a real edit,
// in small requests so another stroke can interleave its own exact reads.
function sampledCells(gpu: ImageCompositor, manifest: ImageManifest,
  plan: ReturnType<typeof samplingPlan>, signal: AbortSignal) {
  const memo = new Map<string, Promise<DecodedTileSlice | undefined>>()
  const edge = manifest.tile_edge
  const { output } = plan
  const read = (tx: number, ty: number) => {
    const key = cellKey(tx, ty)
    const old = memo.get(key)
    if (old) return old
    const x = tx * edge, y = ty * edge
    if (x < 0 || y < 0 || x >= output.width || y >= output.height) return
    signal.throwIfAborted()
    const rect = { x: output.x + x, y: output.y + y,
      width: Math.min(edge, output.width - x), height: Math.min(edge, output.height - y) }
    const pending = gpu.renderDeferred({ ...plan, output: rect }, manifest)
      .then(([tile]) => tile && { ...tile, tx, ty })
    memo.set(key, pending)
    return pending
  }
  const bake = async () => {
    const tiles: DecodedTileSlice[] = []
    for (let ty = 0; ty * edge < output.height; ty++) {
      for (let tx = 0; tx * edge < output.width; tx++) {
        const tile = await read(tx, ty)
        if (tile) tiles.push(tile)
      }
    }
    return tiles
  }
  return { read, bake }
}

export async function sampleBrushColor(session: ImageSession, gpu: ImageCompositor,
  toScene: (state: ImageState, manifests: ReadonlyMap<string, ImageManifest>, revision: number, move: null) => CompositorScene,
  id: string | undefined, mask: boolean, point: BrushPoint, scope: 'current' | 'all', size: SampleSize, signal: AbortSignal) {
  await session.flushStrokes()
  signal.throwIfAborted()
  const snap = session.snapshot(), state = snap.projected
  if (!state || !snap.base) return null
  return sampleFrozenColor(session, gpu, toScene, state, snap.revisionEpoch,
    id, mask, point, scope, size, signal)
}

export async function sampleFrozenColor(session: Pick<ImageSession, 'pixelsForRead'>, gpu: ImageCompositor,
  toScene: Parameters<typeof sampleBrushColor>[2], state: ImageState, epoch: number,
  id: string | undefined, mask: boolean, point: BrushPoint, scope: 'current' | 'all', size: SampleSize, signal: AbortSignal) {
  const area = sampleBounds(point.x, point.y, size, state.canvas)
  if (!area) return null
  const selected = state.layers.find(l => l.id === id)
  if (scope === 'current' && !selected) return null
  const layers = scope === 'current' && selected ? [selected] : state.layers
  const manifests = await session.pixelsForRead(layers, (key, tile) => gpu.adoptImportedTile(key, tile))
  signal.throwIfAborted()
  if (scope === 'current' && mask && selected?.mask) {
    const m = manifests.get(selected.mask.manifest_root_id ?? '')
    const fill = selected.mask.default_fill === 'white' ? 255 : 0
    if (!m) return fill ? '#ffffff' : '#000000'
    return averageMask({
      ...area, x: area.x - selected.offset_x - m.bounds.x, y: area.y - selected.offset_y - m.bounds.y,
    }, fill, m.tile_edge, async (tx, ty) => {
      signal.throwIfAborted()
      const slot = m.tiles.find(t => t.tx === tx && t.ty === ty)
      return slot ? gpu.readRawTile(slot.tile_id, signal) : undefined
    })
  }
  if (scope === 'current' && selected?.kind !== 'pixel') return null
  const scene = toScene({ ...state, layers }, manifests, epoch, null)
  if (scope === 'current') scene.layers = scene.layers.map(l => ({
    ...l, visible: true, opacity: 1, fill_opacity: 1, blend_mode: 'normal', parent_id: null,
    mask: undefined, clipped: false,
  }))
  const pixels = await gpu.sampleArea(scene, area, signal)
  signal.throwIfAborted()
  return averageColor(pixels)
}

export class BrushEditing {
  readonly gpu: ImageCompositor
  readonly device: ImageGpuDevice
  readonly session: ImageSession
  readonly error: (s: string) => void
  private engine?: BrushEngine
  private current: Drawing | null = null
  private readonly jobs = new Set<Drawing>()
  private widePreviewBytes = 0
  private readonly unsubscribe: () => void
  private release?: () => void

  constructor(session: ImageSession, gpu: ImageCompositor, device: ImageGpuDevice, error: (s: string) => void) {
    this.session = session
    this.gpu = gpu
    this.device = device
    this.error = error
    gpu.beforePresent = () => {
      try { this.current?.flush(false) } catch (e) { this.cancel(); error(message(e)) }
    }
    this.unsubscribe = device.subscribe(event => {
      if (event.type === 'lost') {
        this.engine = undefined
        this.cancel()
        for (const job of this.jobs) job.lost()
      }
    })
  }

  // Include sealed pens still awaiting presentation. On low-memory devices
  // leave enough room for the exact stroke, readback and viewport compositor.
  pinWidePreview(bytes: number): (() => void) | undefined {
    const budget = this.device.effectiveBudget?.maxPoolBytes ?? 192 * 1024 ** 2
    if (this.widePreviewBytes + bytes > budget * 2 / 3) return
    const unpin = this.gpu.reserveBrushMemory(bytes)
    this.widePreviewBytes += bytes
    return () => {
      unpin()
      this.widePreviewBytes -= bytes
    }
  }

  start(input: Input) {
    const device = this.device.device
    if (!device) throw new Error('正在恢复图形设备，请稍后再试')
    if (this.engine?.device !== device) this.engine = new BrushEngine(device)
    return this.engine.start({ ...input, lockAlpha: !input.mask && !!input.layer.locked_transparency })
  }

  begin(input: Input, point: BrushPoint) {
    if (this.current || this.release) return false
    if (!this.jobs.size && this.session.pendingStrokes) throw new Error('正在恢复先前的笔迹，请稍候再画')
    // Keep accepting real input while limiting concurrently allocated GPU
    // tiles. Waiting pens retain their input and predecessor references only.
    const budget = this.device.effectiveBudget?.maxPoolBytes ?? 192 * 1024 ** 2
    const parallel = Math.min(12, Math.max(3, Math.floor(budget / (48 * 1024 ** 2))))
    const prior = [...this.jobs]
    const wide = input.settings.size > 1024 || prior.some(pen => pen.input.settings.size > 1024)
    const gate = prior.at(wide ? -1 : -parallel)?.ticket.settled
    const ticket = this.session.beginStroke(input.layer.id, input.mask)
    try {
      const job = new Drawing(this, input, ticket, gate)
      this.jobs.add(job)
      this.current = job
      void ticket.settled.then(() => {
        this.jobs.delete(job)
        if (ticket.appliedEpoch !== undefined && !this.release) {
          this.session.recordStroke(ticket.sequence, 'accepted', ticket.appliedEpoch)
          this.gpu.handoffBrushPreview(String(ticket.sequence), ticket.appliedEpoch, presented => {
            this.session.recordStroke(ticket.sequence, presented ? 'present' : 'superseded', ticket.appliedEpoch)
            job.dispose()
          })
        } else job.dispose()
        if (!this.jobs.size) this.release?.()
      })
      job.append([point], [])
      return true
    } catch (err) {
      this.current = null
      ticket.cancel()
      throw err
    }
  }

  predecessors(input: Input, sequence: number) {
    // Remember even cells we have not entered yet. The previous ticket can
    // settle between pointerdown and a later crossing into the same cell.
    const sources = new Map<string, Drawing>()
    for (const job of this.jobs) {
      if (job.ticket.sequence < sequence && job.sealed && job.input.layer.id === input.layer.id && job.input.mask === input.mask)
        for (const key of job.keys()) sources.set(key, job)
    }
    return sources
  }

  append(points: BrushPoint[], predicted: BrushPoint[]) {
    try { this.current?.append(points, predicted) } catch (e) { this.cancel(); this.error(message(e)) }
  }

  lostCapture() {
    if (this.current) this.session.recordStroke(this.current.ticket.sequence, 'lost-capture')
  }

  end(reason: StrokeEnd) {
    const job = this.current
    if (!job) return
    this.current = null
    this.session.recordStroke(job.ticket.sequence, reason)
    job.seal()
    return job.ticket.settled.then(() => job.ticket.appliedEpoch !== undefined)
  }

  cancel() {
    if (this.current) this.session.recordStroke(this.current.ticket.sequence, 'cancel')
    this.current?.cancel()
    this.current = null
  }

  // A pen-up is already an edit. Retain the compositor and its device ref
  // until the session has accepted that edit, independently of UI teardown.
  detach(release: () => void) {
    this.cancel()
    this.gpu.detachViewport()
    this.release = () => { this.unsubscribe(); release() }
    if (!this.jobs.size) this.release()
  }
}

// A Drawing owns the GPU version and immutable pen-down inputs until its
// StrokeTicket settles. Keying cells by document position also handles an
// earlier pen expanding the grid to the left while the next pen is down.
class Drawing {
  readonly input: Input
  readonly ticket: StrokeTicket
  readonly editor: BrushEditing
  sealed = false
  private readonly key: string
  private gate?: Promise<void>
  private readonly abort = new AbortController()
  private readonly cells = new Map<string, Cell>()
  private readonly points: BrushPoint[] = []
  private previous = new Map<string, Drawing>()
  private preparing?: Promise<void>
  private buffered?: BrushPoint[]
  private residentLimit = 0
  private wide = false
  private readonly lanes: Promise<void>[] = []
  private readonly scheduled = new Set<Cell>()
  private lane = 0
  private origin!: Pick<Source, 'x' | 'y' | 'edge'>
  private predicted: BrushPoint[] = []
  private prediction: IntRect | null = null
  private drawn = 0
  private source?: Promise<Source>
  private warm?: { id: string; pending: ReturnType<ImageCompositor['warmBrushSource']> }
  private slots?: Source['slots']
  private stroke?: BrushStroke
  private release?: () => void
  private failure: unknown
  private epoch = 0

  constructor(editor: BrushEditing, input: Input, ticket: StrokeTicket, gate?: Promise<void>) {
    this.gate = gate
    if (gate) void gate.then(() => { this.gate = undefined })
    this.editor = editor
    this.input = input
    this.ticket = ticket
    this.key = String(ticket.sequence)
    if (!ticket.ready) this.prepare()
    else {
      // Preserve real points while an earlier undo changes the source grid.
      // In particular, never borrow the GPU texture of the undone pen.
      this.buffered = []
      this.preparing = ticket.ready.then(() => this.beginBuffered()).catch(error => {
        this.failure = error
      })
    }
  }

  private beginBuffered() {
    const { editor, input, ticket } = this
    if (this.abort.signal.aborted || editor.session.isDisposed) return
    const state = editor.session.snapshot().projected
    const layer = state?.layers.find(l => l.id === input.layer.id)
    if (ticket.restoredSelection !== undefined) input.selection = ticket.restoredSelection
    const reason = state && layer && brushBlockReason(state, layer, input.mask, input.selection, input.tool)
    if (!state || !layer || reason || state.canvas.width !== input.canvas.width ||
        state.canvas.height !== input.canvas.height ||
        (!input.mask && layer.transform_source && !input.layer.transform_source)) {
      // An undo may remove the target altogether. Do not paint a different
      // layer, bake without consent or permanently block the save queue.
      editor.error(reason || '撤销改变了绘制目标，请确认后重新绘制')
      return
    }
    input.layer = layer
    this.prepare()
    const points = this.buffered!
    this.buffered = undefined
    this.append(points, [])
  }

  private prepare() {
    const { editor, input, ticket } = this
    this.previous = editor.predecessors(input, ticket.sequence)
    const { layer, mask } = input
    const root = mask ? layer.mask?.manifest_root_id : layer.manifest_root_id
    const m = root && editor.session.snapshot().manifests.get(root)
    const bounds = mask ? (m && m.bounds) : layer.pixel_bounds
    this.origin = {
      x: bounds && bounds.width ? bounds.x : -layer.offset_x,
      y: bounds && bounds.height ? bounds.y : -layer.offset_y,
      edge: m && m.tile_edge === 256 ? 256 : 512,
    }
    const side = this.origin.edge
    const budget = editor.device.effectiveBudget?.maxPoolBytes ?? 192 * 1024 * 1024
    this.residentLimit = Math.max(8, Math.floor(budget / 4 / brushTileBytes(side, side, true, true)))
    // A single 5000px dab spans up to 121 512px tiles. Its full set of
    // accumulators alone can exceed the entire GPU pool.
    const { start_px = 0, end_px = 0 } = input.settings.dynamics ?? {}
    const span = input.settings.size + start_px + end_px
    this.wide = (input.settings.size > 1024 || span > input.settings.size) &&
      (Math.ceil((span + 2) / side) + 1) ** 2 > this.residentLimit
    this.init()
  }

  private init() {
    this.epoch = this.editor.device.deviceEpoch
    this.release = this.editor.gpu.reserveBrushMemory(BRUSH_STROKE_BYTES)
    try { this.stroke = this.editor.start(this.input) } catch (e) { this.release(); throw e }
  }

  keys() { return this.cells.keys() }

  private async loadSource(): Promise<Source> {
    const { mask, layer } = this.input
    const { gpu, session } = this.editor
    const root = mask ? layer.mask?.manifest_root_id : layer.manifest_root_id
    const result: Source = { ...this.origin, slots: new Map() }
    if (!root) return result
    const manifests = await session.pixelsForRead([layer], (id, t) => gpu.adoptImportedTile(id, t))
    const manifest = manifests.get(root)
    if (!manifest) throw new Error('编辑目标清单未就绪')
    if (!mask && layer.transform_source?.sampling) {
      result.sampled = sampledCells(gpu, manifest, samplingPlan(layer.transform_source), this.abort.signal)
    } else {
      for (const t of manifest.tiles) result.slots.set(cellKey(t.tx, t.ty), t.tile_id)
      this.slots = result.slots
    }
    return result
  }

  private async initial(cell: Cell, stroke: BrushStroke): Promise<{ pixels: Promise<Uint8Array>; texture?: () => GPUTexture | undefined } | undefined> {
    const previous = this.previous.get(cell.key)
    if (previous) return previous.result(cell.key)
    const src = await (this.source ??= this.loadSource())
    const id = src.slots.get(cellKey(cell.tx, cell.ty))
    if (this.stroke !== stroke) return
    const gpu = this.editor.gpu
    if (!this.wide && id && gpu.brushSource(id) && !cell.compact) {
      // Full-resolution GPU sources can be copied directly. At fit zoom use
      // the resident mip for immediate feedback, in parallel with exact IO.
      this.compactOldCells(stroke)
      const release = gpu.reserveBrushMemory(brushTileBytes(cell.width, cell.height, true, true))
      const cached = gpu.brushSource(id)
      if (cached && (!cached.mip || !this.sealed) &&
          (cached.mip || (cached.width === cell.width && cached.height === cell.height))) {
        try {
          stroke.addTile(cell.key, { ...cell, pixels: new Uint8Array(), sourceTexture: cached.texture,
            previewScale: cached.mip ? 1 << cached.mip : undefined,
            previewWhite: this.input.layer.mask?.default_fill === 'white' })
        } catch (err) { release(); throw err }
        cell.release = release
        cell.provisional = cached.mip !== 0
        this.show(cell)
        if (!cell.provisional) {
          cell.before = stroke.read(cell.key, true)
          void cell.before.catch(() => {})
          if (this.sealed) this.read(cell, stroke)
          return
        }
      } else release()
    }
    const warmed = id && this.warm?.id === id ? await this.warm.pending : undefined
    const tile = warmed ?? (id ? await gpu.readRawTile(id, this.abort.signal) :
      await src.sampled?.read(cell.tx, cell.ty))
    const pixels = extendCell(this.input.layer, this.input.mask, src.edge, tile)
    return { pixels: Promise.resolve(pixels) }
  }

  private async result(key: string) {
    const cell = this.cells.get(key)!
    await cell.loaded
    if (this.failure) throw this.failure
    if (!cell.output) throw new Error('上一笔尚未完成，请重试')
    return {
      pixels: cell.output.then(result => result.pixels),
      texture: () => this.stroke && cell.release ? this.stroke.texture(key) : cell.compact?.texture,
    }
  }

  private async attach(cell: Cell, stroke: BrushStroke) {
    const { gpu } = this.editor
    const source = await this.initial(cell, stroke)
    if (!source || stroke !== this.stroke) return
    cell.before = source.pixels
    // Upload the prior immutable version only when the GPU version has gone.
    // Never await an unrelated outbox receipt to start the next pen.
    const texture = source.texture?.()
    const pixels = texture && texture.width === cell.width ? new Uint8Array() : await source.pixels
    if (stroke !== this.stroke) return
    if (cell.provisional) {
      stroke.removeTile(cell.key)
      cell.provisional = false
    } else this.compactOldCells(stroke)
    const release = cell.release ?? gpu.reserveBrushMemory(brushTileBytes(cell.width, cell.height, true, true))
    try {
      stroke.addTile(cell.key, { ...cell, pixels, sourceTexture: pixels.length ? undefined : texture })
      cell.release = release
      cell.compact?.release()
      cell.compact = undefined
    } catch (e) {
      cell.release = undefined
      release()
      throw e
    }
    this.show(cell)
    if (this.sealed) this.read(cell, stroke)
  }

  private compactOldCells(stroke: BrushStroke) {
    const full = [...this.cells.values()].filter(cell => cell.release)
    if (full.length < this.residentLimit) return
    full.sort((a, b) => a.lastHit - b.lastHit)
    for (const cell of full) {
      if (cell.provisional) continue
      // Do not retire the last segment before its end stamp or before the
      // frame incorporating a folded-back segment has been encoded.
      if (!this.sealed && cell.lastHit >= Math.min(this.drawn, stroke.prefixLength)) break
      this.read(cell, stroke)
      const texture = stroke.retireTile(cell.key)
      cell.release!()
      cell.release = undefined
      const release = this.editor.gpu.reserveBrushMemory(cell.width * cell.height * 4)
      cell.compact = { texture, release: () => { texture.destroy(); release() } }
      this.show(cell)
      break
    }
  }

  private read(cell: Cell, stroke: BrushStroke) {
    cell.output ??= stroke.readWithCoverage(cell.key)
    void cell.output.catch(() => {}) // The ordered pen-up promise owns the rejection.
  }

  // Large tips replay the same immutable path as a late tile. Only a few
  // full working sets live at once. Coalesce motion while a cell is queued,
  // and always include the end stamp before reading pixels and evidence.
  private queueWide(cell: Cell) {
    if (this.scheduled.has(cell)) return
    this.scheduled.add(cell)
    const stroke = this.stroke!
    const index = this.lane++ % 4
    const start = this.lanes[index] ?? this.gate ?? Promise.resolve()
    this.lanes[index] = cell.loaded = start.then(async () => {
      if (stroke !== this.stroke || this.failure) return
      if (!cell.before) cell.before = (await this.initial(cell, stroke))?.pixels
      const pixels = await cell.before
      if (!pixels || stroke !== this.stroke) return
      this.scheduled.delete(cell)
      const final = this.sealed
      const { gpu, device } = this.editor
      const bytes = cell.width * cell.height * 4
      // A preview is optional under pressure. The exact full-resolution
      // readback is mandatory for every touched cell, including offscreen cells.
      const pin = cell.compact ? undefined : this.editor.pinWidePreview(bytes)
      if (!pin && !cell.compact && !final) return
      let release: (() => void) | undefined
      try {
        release = gpu.reserveBrushMemory(brushTileBytes(cell.width, cell.height, !final, final))
        stroke.addTile(cell.key, { ...cell, pixels })
        if (final) this.read(cell, stroke)
        const texture = stroke.retireTile(cell.key)
        if (cell.compact) {
          cell.compact.texture.destroy()
          cell.compact.texture = texture
        } else if (pin) {
          cell.compact = { texture, release() { this.texture.destroy(); pin() } }
        } else texture.destroy()
        if (cell.compact) this.show(cell)
      } finally {
        release?.()
        if (!cell.compact) pin?.()
      }
      if (final) await cell.output
      else await device.device?.queue.onSubmittedWorkDone()
    }).catch((error: unknown) => {
      if (stroke === this.stroke) this.failure = error
    })
  }

  private queueCell(cell: Cell) {
    if (this.wide) return
    const stroke = this.stroke!
    const attach = () => { if (stroke === this.stroke) return this.attach(cell, stroke) }
    cell.loaded = (this.gate ? this.gate.then(attach) : this.attach(cell, stroke)).catch((error: unknown) => {
      if (this.stroke === stroke) this.failure = error
    })
  }

  private cover(a: BrushPoint, b: BrushPoint) {
    const { layer, settings, canvas, selection } = this.input
    const { x, y, edge } = this.origin
    const bounds = intersectRect(span(a, b, settings.size), { x: 0, y: 0, width: canvas.width, height: canvas.height })
    if (!bounds) return
    const left = layer.offset_x + x, top = layer.offset_y + y
    for (let ty = Math.floor((bounds.y - top) / edge); top + ty * edge < bounds.y + bounds.height; ty++) {
      for (let tx = Math.floor((bounds.x - left) / edge); left + tx * edge < bounds.x + bounds.width; tx++) {
        const docX = left + tx * edge, docY = top + ty * edge
        const key = cellKey(docX, docY)
        const area = { x: docX, y: docY, width: edge, height: edge }
        if (!crosses(a, b, area, settings.size / 2 + 1)) continue
        const touched = intersectRect(area, bounds)
        if (!touched) continue
        const lastHit = this.points.length + 1
        const existing = this.cells.get(key)
        if (existing) {
          existing.lastHit = lastHit
          existing.touched = unionRect(existing.touched, touched)!
          if (existing.compact && existing.output) {
            // Replay from the *original* cell. Starting from the retired
            // color would apply this stroke's opacity twice on a return.
            existing.output = undefined
            this.queueCell(existing)
          }
          continue
        }
        const clip = selection || docX < 0 || docY < 0 || docX + edge > canvas.width || docY + edge > canvas.height
        const coverage = clip ? visibleCoverage(selection, area, canvas) : undefined
        if (clip && !coverage) continue
        const cell = { ...area, key, tx, ty, coverage, lastHit, touched }
        this.cells.set(key, cell)
        this.queueCell(cell)
      }
    }
  }

  append(points: BrushPoint[], predicted: BrushPoint[]) {
    if ((this.buffered ?? this.points).length + points.length > 250_000) throw new Error('单笔过长，请分段绘制')
    if (this.buffered) {
      for (const point of points) this.buffered.push(point)
      return
    }
    for (const p of points) {
      this.cover(this.points.at(-1) ?? p, p)
      this.points.push(p)
    }
    this.predicted = predicted
    this.editor.gpu.scheduleBrushRender()
    if (points.length && !this.gate) this.warmNext()
  }

  private warmNext() {
    const b = this.points.at(-1), a = this.points.at(-2)
    if (!this.slots || !a || !b || this.sealed) return
    const dx = b.x - a.x, dy = b.y - a.y, distance = Math.hypot(dx, dy)
    if (distance < 1) return
    const { layer, settings } = this.input
    const { edge, x, y } = this.origin
    const look = (settings.size / 2 + Math.min(distance * 2, edge / 2)) / distance
    const left = layer.offset_x + x, top = layer.offset_y + y
    const tx = Math.floor((b.x + dx * look - left) / edge)
    const ty = Math.floor((b.y + dy * look - top) / edge)
    if (this.cells.has(cellKey(left + tx * edge, top + ty * edge))) return
    const id = this.slots.get(cellKey(tx, ty))
    if (!id || id === this.warm?.id) return
    this.warm = { id, pending: this.editor.gpu.warmBrushSource(id, this.abort.signal) }
  }

  private show(dirty: IntRect) {
    const tiles: BrushPreviewTile[] = []
    for (const c of this.cells.values()) {
      if (!intersectRect(dirty, c)) continue
      const texture = c.compact?.texture ?? (c.release && this.stroke!.texture(c.key))
      if (texture) tiles.push({ x: c.x, y: c.y, texture })
    }
    if (tiles.length) this.editor.gpu.updateBrushPreview(this.key, this.input.layer.id, this.input.mask, tiles, dirty)
  }

  flush(final: boolean) {
    if (!this.stroke || (!final && this.points.length === this.drawn && !this.predicted.length && !this.prediction)) return
    const fresh = this.points.slice(this.drawn)
    const next = final ? [] : this.predicted
    let dirty = this.prediction
    let from = this.points[Math.max(0, this.drawn - 1)]!
    const size = this.input.settings.size
    // Extending a short stroke can change both ends. Invalidate the
    // previous unsettled range, including cells the cursor has left.
    const prefix = this.stroke.prefixLength
    for (let i = prefix; i + 1 < this.drawn; i++)
      dirty = unionRect(dirty, span(this.points[i], this.points[i + 1], size))
    for (const p of fresh) {
      dirty = unionRect(dirty, span(from, p, size))
      from = p
    }
    this.prediction = null
    for (const p of next) {
      this.prediction = unionRect(this.prediction, span(from, p, size))
      from = p
    }
    if (final) dirty = unionRect(dirty, span(from, from, size))
    dirty = unionRect(dirty, this.prediction)
    this.stroke.draw(fresh, final, this.wide ? [] : next)
    if (this.wide) {
      for (const cell of this.cells.values()) {
        if (final || cell.lastHit > Math.min(this.drawn, prefix)) this.queueWide(cell)
      }
    }
    this.predicted = []
    this.drawn = this.points.length
    if (!this.wide && dirty) this.show(dirty)
    const prediction = this.prediction
    if (prediction) requestAnimationFrame(() => {
      // There may be no next pointermove when a pen stops in place.
      if (this.stroke && !this.sealed && prediction === this.prediction) this.editor.gpu.scheduleBrushRender()
    })
    if (final) for (const cell of this.cells.values()) if (cell.release && !cell.provisional) this.read(cell, this.stroke)
  }

  seal() {
    this.sealed = true
    void this.ticket.seal(this.finish(), () => this.retry()).catch((e: unknown) => {
      this.editor.session.recordStroke(this.ticket.sequence, 'error')
      this.editor.error(message(e))
    })
  }

  private async finish(): Promise<StrokePatch | null> {
    if (this.preparing) await this.preparing
    if (this.failure) throw this.failure
    this.flush(true)
    await Promise.all([...this.cells.values()].map(c => c.loaded))
    if (this.failure) throw this.failure
    const tiles: DecodedTileSlice[] = []
    const recorder = new CoverageRecorder(this.input.canvas)
    let started = performance.now()
    for (const c of this.cells.values()) {
      const [result, before] = await Promise.all([c.output!, c.before!])
      if (!result || !before || this.editor.device.deviceEpoch !== this.epoch) throw new Error('图形设备已重置，请重试笔迹')
      const { pixels, footprint } = result
      recorder.add(c, footprint, pixels, before, channels(this.input.mask))
      if (cellChanged(c, pixels, before, channels(this.input.mask))) {
        this.editor.gpu.rememberBrushPixels(this.key, c.x, c.y, pixels)
        tiles.push({ tx: c.tx, ty: c.ty, width: c.width, height: c.height, pixels })
      }
      if (performance.now() - started > 4) {
        await new Promise(resolve => setTimeout(resolve, 0))
        started = performance.now()
      }
    }
    this.editor.session.recordStroke(this.ticket.sequence, 'read', tiles.length)
    const coverage = recorder.finish()
    if (!tiles.length) return coverage ? { ...this.origin, tiles, coverage } : null
    const source = await (this.source ??= this.loadSource())
    const baked = await source.sampled?.bake()
    return { ...this.origin, tiles, coverage, baked, read: async id => (await this.editor.gpu.readRawTile(id)).pixels }
  }

  private async retry() {
    this.lost()
    this.failure = undefined
    if (this.buffered) {
      this.beginBuffered()
      return this.finish()
    }
    this.init()
    this.source = this.slots = this.warm = undefined
    this.drawn = 0
    for (const c of this.cells.values()) {
      c.output = c.before = undefined
      this.queueCell(c)
    }
    return this.finish()
  }

  lost() {
    this.editor.gpu.clearBrushPreview(this.key)
    this.stroke?.dispose()
    this.scheduled.clear()
    this.lanes.length = 0
    this.stroke = undefined
    this.release?.()
    this.release = undefined
    for (const c of this.cells.values()) {
      c.release?.()
      c.release = undefined
      c.provisional = false
      c.compact?.release()
      c.compact = undefined
    }
  }

  cancel() {
    this.dispose()
    this.ticket.cancel()
  }

  dispose() {
    this.abort.abort()
    this.lost()
    this.previous.clear()
    this.source = this.slots = this.warm = undefined
    this.buffered = undefined
    this.points.length = 0
    // The following pen may still borrow the result, but it never needs
    // these original bytes, selection buffers or the baked source again.
    for (const c of this.cells.values()) c.before = c.coverage = undefined
  }
}
