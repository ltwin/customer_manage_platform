import { FINE_SEGMENTS_PER_PASS, passWork, fineSegments, strokeColor, contourTip, usesContour, resolveTipGeometry, tipHardness, maxBrushWidth, type FineSegment, type BrushPoint, type BrushSettings, type BrushTool } from '../state/brush'
import shader from './shaders/brush.wgsl?raw'

type StrokeReadback = { pixels: Uint8Array; footprint: Uint32Array }

export type BrushOptions = {
  tool: BrushTool
  settings: BrushSettings
  color: string
  mask: boolean
  lockAlpha: boolean
}

type Rect = { x: number; y: number; width: number; height: number }
export type InputTile = Rect & {
  pixels: Uint8Array
  sourceTexture?: GPUTexture
  previewScale?: number
  previewWhite?: boolean
  coverage?: Uint8Array
}

type Tile = Rect & {
  source: GPUTexture
  selection: GPUTexture
  output: GPUTexture
  backup?: GPUTexture
  prefix?: GPUBuffer
  pending?: Rect
  fineBind?: GPUBindGroup
  colorBind?: GPUBindGroup
  pigment?: GPUBuffer
  amount: GPUBuffer
  region: GPUBuffer
  bind: GPUBindGroup
}

// Roughly two full 512px windows of work per queue drain. This controls
// latency, never admission. A checkpoint does not terminate the stroke.
const SLICE_WORK = 2 * 512 * 512 * FINE_SEGMENTS_PER_PASS
const SLICE_PASSES = 32
// Mirrors Input, Cursor and Stamps in brush.wgsl. The binding size determines
// the stamp limit. Long segments resume at the next stamp in another dispatch.
const MAX_POINTS = 4 * FINE_SEGMENTS_PER_PASS
const MAX_STAMPS = 1024
const INPUT_BYTES = 64 + 9 * FINE_SEGMENTS_PER_PASS * 16
const STAMP_BYTES = 16 + (MAX_STAMPS / 16 + MAX_STAMPS) * 16
const CURSOR_BYTES = 48
const REGION_BYTES = 32
export const BRUSH_STROKE_BYTES = INPUT_BYTES + STAMP_BYTES + 2 * CURSOR_BYTES

const rowStride = (width: number) => Math.ceil(width / 64) * 256

export function brushTileBytes(width: number, height: number, predicted = false, readback = false) {
  // Straight RGBA source and output, f32 accumulation and R8 selection.
  return REGION_BYTES + width * height * (predicted ? 17 : 13) + (readback ? rowStride(width) * height : 0)
}

function maxDabs(a: BrushPoint, b: BrushPoint, minStep: number) {
  return 1 + Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) * 1.001 / minStep)
}

// A few distant points can expand to thousands of legacy dabs. Break
// between input points only. The shader cursor still owns spacing and
// interpolation, including the endpoint of a segment spanning dispatches.
function* stampBlocks(points: readonly BrushPoint[], s: BrushSettings, tile: Rect) {
  const step = s.pressureSize ? 1 : Math.max(1, s.size * s.spacing / 100)
  for (let start = 0; start < points.length;) {
    let end = start, capacity = 2
    while (end < points.length && end - start < MAX_POINTS) {
      const dabs = end ? maxDabs(points[end - 1], points[end], step) : 0
      if (end > start && capacity + dabs > MAX_STAMPS) break
      capacity += dabs
      end++
    }
    const block = !start && end === points.length ? points : points.slice(start, end)
    const region = targetRegion(tile, block, points[start - 1], s.size / 2 + 1)
    const cost = region ? Math.ceil(capacity / 16) * Math.ceil(region.width / 8) * Math.ceil(region.height / 8) * 64 : 0
    yield { block, cost, final: end === points.length }
    start = end
  }
}

export class BrushEngine {
  readonly device: GPUDevice
  readonly interpolate: GPUComputePipeline
  readonly paint: GPUComputePipeline
  readonly expand: GPUComputePipeline
  private readonly pipeline: (entryPoint: string) => GPUComputePipeline
  private coverage?: GPUComputePipeline
  private fine?: GPUComputePipeline
  private color?: GPUComputePipeline

  constructor(device: GPUDevice) {
    this.device = device
    const module = device.createShaderModule({ label: 'image-brush', code: shader })
    const pipeline = (entryPoint: string) => device.createComputePipeline({
      label: 'brush-' + entryPoint,
      layout: 'auto',
      compute: { module, entryPoint },
    })
    this.pipeline = pipeline
    this.interpolate = pipeline('interpolate')
    this.paint = pipeline('paint')
    this.expand = pipeline('expandPreview')
  }

  finePipeline(colored: boolean) {
    if (colored) return this.color ??= this.pipeline('paintColor')
    return this.fine ??= this.pipeline('paintFine')
  }

  // One working tile per face. Preserve the exact RGBA8 rounding between
  // strokes on the device rather than copying each one back to the host.
  async batch(tile: InputTile, steps: readonly { options: BrushOptions; points: readonly BrushPoint[]; passes?: FineSegment[][] }[],
              ready: () => Promise<void>) {
    if (!steps.length) return tile.pixels
    const stroke = this.start(steps[0].options)
    try {
      stroke.addTile('cell', tile)
      let queued = 0, work = 0
      const checkpoint = async () => {
        if (queued) await this.device.queue.onSubmittedWorkDone()
        queued = work = 0
        await ready()
      }
      for (const [i, step] of steps.entries()) {
        if (i % 16 === 0 || queued >= SLICE_PASSES || work >= SLICE_WORK) await checkpoint()
        if (i) stroke.next(step.options)
        const { passes, points } = step
        if (passes) {
          let start = 0
          for (let j = 0; j < passes.length; j++) {
            const cost = passWork(passes[j], tile)
            if (queued && (queued >= SLICE_PASSES || work + cost > SLICE_WORK)) {
              if (start < j) stroke.drawPrepared(passes.slice(start, j), false)
              await checkpoint()
              start = j
            }
            work += cost
            queued++
          }
          stroke.drawPrepared(start ? passes.slice(start) : passes)
        } else if (step.options.settings.preset?.version === 2) {
          // Standalone fine calls without a prepared plan use the live
          // brush path. Never feed their knots into the stamp scheduler.
          const chunk = MAX_POINTS * SLICE_PASSES
          for (let start = 0; start < points.length; start += chunk) {
            if (start) await checkpoint()
            const end = Math.min(points.length, start + chunk)
            stroke.draw(start || end < points.length ? points.slice(start, end) : points, end === points.length)
            queued += Math.ceil((end - start) / MAX_POINTS)
          }
        } else {
          for (const { block, cost, final } of stampBlocks(points, step.options.settings, tile)) {
            if (queued && (queued >= SLICE_PASSES || work + cost > SLICE_WORK)) await checkpoint()
            stroke.draw(block, final)
            work += cost
            queued++
          }
        }
      }
      return await stroke.read('cell')
    } finally { stroke.dispose() }
  }

  coveragePipeline() {
    return this.coverage ??= this.pipeline('packFootprint')
  }

  start(options: BrushOptions) {
    return new BrushStroke(this, options)
  }
}

function maskRgba(pixels: Uint8Array) {
  const rgba = new Uint8Array(pixels.length * 4)
  for (let i = 0; i < pixels.length; i++) {
    const value = pixels[i]!
    rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = value
    rgba[i * 4 + 3] = 255
  }
  return rgba
}

function targetRegion(tile: Rect, points: readonly Pick<BrushPoint, 'x' | 'y'>[], previous: BrushPoint | undefined, radius: number) {
  let left = previous?.x ?? Infinity
  let top = previous?.y ?? Infinity
  let right = previous?.x ?? -Infinity
  let bottom = previous?.y ?? -Infinity
  for (const p of points) {
    left = Math.min(left, p.x)
    right = Math.max(right, p.x)
    top = Math.min(top, p.y)
    bottom = Math.max(bottom, p.y)
  }
  const x = Math.max(0, Math.floor(left - radius - tile.x))
  const y = Math.max(0, Math.floor(top - radius - tile.y))
  const width = Math.min(tile.width, Math.ceil(right + radius - tile.x)) - x
  const height = Math.min(tile.height, Math.ceil(bottom + radius - tile.y)) - y
  return width > 0 && height > 0 ? { x, y, width, height } : null
}

function freezeOptions(o: BrushOptions): BrushOptions {
  const { preset, dynamics } = o.settings
  if (preset && preset.version !== 1 && preset.version !== 2) throw new Error('不支持的笔尖版本')
  if (preset?.version === 2 && o.tool !== 'brush' && o.tool !== 'eraser') throw new Error('精细笔尖仅用于画笔和橡皮擦')
  return { ...o, settings: resolveTipGeometry({ ...o.settings, preset: preset && { ...preset },
    dynamics: dynamics && structuredClone(dynamics) }) }
}

export class BrushStroke {
  private readonly device: GPUDevice
  private readonly engine: BrushEngine
  private options: BrushOptions
  private readonly arcs: number[] = []
  private sealed = 0
  private readonly input: GPUBuffer
  private colorStops?: GPUBuffer
  private uploadedColors?: [number, number][]
  private readonly stamps: GPUBuffer
  private readonly cursor: GPUBuffer
  private readonly scratch: GPUBuffer
  private readonly interpolate: GPUBindGroup
  private readonly replay: GPUBindGroup
  private readonly tiles = new Map<string, Tile>()
  private readonly history: BrushPoint[] = []
  private validation = Promise.resolve<GPUError | null>(null)
  private final = false
  private disposed = false
  private readbackBytes = 0

  constructor(engine: BrushEngine, options: BrushOptions) {
    this.device = engine.device
    this.engine = engine
    this.options = freezeOptions(options)
    const storage = (size: number) => this.device.createBuffer({
      size,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    })
    this.input = storage(INPUT_BYTES)
    this.stamps = storage(STAMP_BYTES)
    this.cursor = storage(CURSOR_BYTES)
    this.scratch = storage(CURSOR_BYTES)
    const bind = (cursor: GPUBuffer) => this.device.createBindGroup({
      layout: engine.interpolate.getBindGroupLayout(0),
      entries: [this.input, cursor, this.stamps].map((buffer, binding) => ({ binding, resource: { buffer } })),
    })
    this.interpolate = bind(this.cursor)
    this.replay = bind(this.scratch)
  }

  // Indices before this point cannot be affected by extending the stroke.
  get prefixLength() {
    return this.options.settings.preset?.version === 2 ? this.sealed : this.history.length
  }

  get bytes() {
    let size = this.readbackBytes + (this.disposed ? 0 : BRUSH_STROKE_BYTES + (this.colorStops?.size ?? 0))
    for (const t of this.tiles.values()) size += brushTileBytes(t.width, t.height, !!t.backup) + (t.prefix?.size ?? 0) + (t.pigment?.size ?? 0)
    return size
  }

  // Pop before handing the shared device back to the compositor. A validation
  // failure must reject readback, never become a successful all-zero patch.
  private checked(work: () => void) {
    if (this.disposed) throw new Error('笔迹已释放')
    this.device.pushErrorScope('out-of-memory')
    this.device.pushErrorScope('validation')
    try {
      work()
    } finally {
      this.validation = Promise.all([this.validation, this.device.popErrorScope(), this.device.popErrorScope()])
        .then(([past, invalid, oom]) => past ?? invalid ?? oom)
    }
  }

  private rgba(width: number, height: number) {
    return this.device.createTexture({
      size: [width, height], format: 'rgba8unorm',
      usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC |
        GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING,
    })
  }

  addTile(key: string, tile: InputTile) {
    const { width, height, x, y, pixels, coverage, sourceTexture, previewScale } = tile
    if (this.tiles.has(key)) throw new Error('重复的笔迹分块')
    if (![x, y, width, height].every(Number.isSafeInteger) || width < 1 || height < 1 ||
        (coverage && coverage.length !== width * height) ||
        (sourceTexture ? (!previewScale && (sourceTexture.width !== width || sourceTexture.height !== height)) ||
          sourceTexture.format !== 'rgba8unorm' : pixels.length !== width * height * (this.options.mask ? 1 : 4))) {
      throw new Error('笔迹分块尺寸无效')
    }
    this.checked(() => {
      const device = this.device
      const source = this.rgba(width, height)
      const output = this.rgba(width, height)
      const selection = device.createTexture({
        size: [width, height], format: 'r8unorm', usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING,
      })
      const selected = coverage ?? new Uint8Array(width * height).fill(255)
      device.queue.writeTexture({ texture: selection }, selected.buffer,
        { offset: selected.byteOffset, bytesPerRow: width }, [width, height])
      const encoder = device.createCommandEncoder()
      const region = device.createBuffer({ size: REGION_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
      if (sourceTexture && previewScale) {
        device.queue.writeBuffer(region, 0, new Int32Array([previewScale, Number(this.options.mask && tile.previewWhite)]))
        const pass = encoder.beginComputePass()
        pass.setPipeline(this.engine.expand)
        pass.setBindGroup(0, device.createBindGroup({
          layout: this.engine.expand.getBindGroupLayout(0),
          entries: [
            { binding: 3, resource: { buffer: region } },
            { binding: 4, resource: sourceTexture.createView() },
            { binding: 7, resource: source.createView() },
          ],
        }))
        pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8))
        pass.end()
      } else if (sourceTexture) {
        encoder.copyTextureToTexture({ texture: sourceTexture }, { texture: source }, [width, height])
      } else {
        const data = this.options.mask ? maskRgba(pixels) : pixels
        device.queue.writeTexture({ texture: source }, data.buffer,
          { offset: data.byteOffset, bytesPerRow: width * 4 }, [width, height])
      }
      encoder.copyTextureToTexture({ texture: source }, { texture: output }, [width, height])
      const amount = device.createBuffer({ size: width * height * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST })
      const bind = device.createBindGroup({
        layout: this.engine.paint.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.input } },
          { binding: 2, resource: { buffer: this.stamps } },
          { binding: 3, resource: { buffer: region } },
          { binding: 4, resource: source.createView() },
          { binding: 5, resource: selection.createView() },
          { binding: 6, resource: { buffer: amount } },
          { binding: 7, resource: output.createView() },
        ],
      })
      const t = { width, height, x, y, source, selection, output, amount, region, bind }
      this.tiles.set(key, t)
      // A late tile uses an independent cursor. It must not advance the live
      // stroke, even if precise source data arrives after pointerup.
      const replay = targetRegion(t, this.history, undefined, maxBrushWidth(this.options.settings) / 2 + 1)
      if (replay) encoder.clearBuffer(this.scratch)
      device.queue.submit([encoder.finish()])
      if (replay && this.options.settings.preset?.version === 2) this.fineRun([t], this.final, true)
      else if (replay) this.run([t], this.history, undefined, this.final, 'replay')
    })
  }

  private getTile(key: string) {
    const t = this.tiles.get(key)
    if (!t) throw new Error('笔迹分块未就绪')
    return t
  }

  texture(key: string) {
    return this.getTile(key).output
  }

  draw(points: readonly BrushPoint[], final: boolean, predicted: readonly BrushPoint[] = []) {
    if (this.final) throw new Error('笔迹已结束')
    this.checked(() => {
      const tiles = Array.from(this.tiles.values())
      for (const t of tiles) {
        if (!t.backup) continue
        const encoder = this.device.createCommandEncoder()
        encoder.copyTextureToTexture({ texture: t.backup }, { texture: t.output }, [t.width, t.height])
        this.device.queue.submit([encoder.finish()])
        t.backup.destroy()
        t.backup = undefined
      }
      if (this.options.settings.preset?.version === 2) {
        for (const p of points) {
          if (![p.x,p.y,p.pressure].every(Number.isFinite) || p.pressure < 0 || p.pressure > 1)
            throw new Error('笔迹采样无效')
          const last = this.history.at(-1)
          const delta = last ? Math.hypot(p.x - last.x, p.y - last.y) : 0
          if (last && !delta) {
            last.pressure = p.pressure
            continue
          }
          this.arcs.push((this.arcs.at(-1) ?? 0) + delta)
          this.history.push({ ...p })
        }
        this.fineRun(tiles, final, false)
        this.final = final
        if (!final && predicted.length && this.history.length) {
          const s = this.options.settings
          if (this.history.length > 1 && !s.dynamics?.end_px && !s.dynamics?.start_px && !s.dynamics?.width && !s.dynamics?.opacity && !s.dynamics?.colors)
            this.sweep(tiles, fineSegments([this.history.at(-1)!, ...predicted], s), true)
        }
        return
      }
      if (points.length || final) this.run(tiles, points, this.history.at(-1), final, 'real')
      for (const p of points) this.history.push({ ...p })
      this.final = final
      if (!final && predicted.length && this.history.length) {
        this.run(tiles, predicted, this.history.at(-1), true, 'predict')
      }
    })
  }

  // Only for complete, preflighted host strokes. The cell is already
  // resident, so no prediction, pending tail or late-tile replay is needed.
  drawPrepared(passes: FineSegment[][], final = true) {
    if (this.final || this.options.settings.preset?.version !== 2) throw new Error('精细笔迹状态无效')
    this.checked(() => {
      const tiles = Array.from(this.tiles.values())
      for (const parts of passes) this.dispatchFine(tiles, parts, false)
      this.final = final
    })
  }

  // Only for sealed, ordered strokes on the same staged face.
  next(options: BrushOptions) {
    if (!this.final || options.mask !== this.options.mask) throw new Error('连续笔迹目标无效')
    this.checked(() => {
      const encoder = this.device.createCommandEncoder()
      for (const t of this.tiles.values()) {
        encoder.copyTextureToTexture({ texture: t.output }, { texture: t.source }, [t.width, t.height])
        encoder.clearBuffer(t.amount)
      }
      encoder.clearBuffer(this.cursor)
      this.device.queue.submit([encoder.finish()])
      this.options = freezeOptions(options)
      this.history.length = this.arcs.length = this.sealed = 0
      this.final = false
    })
  }

  // The last end_px (and, for a short stroke, its start) can still change.
  // Restore only its dirty rectangle from the immutable base and the exact
  // f32 amount of the sealed prefix. Never source a later stroke from a guess.
  private fineRun(tiles: Tile[], final: boolean, replay: boolean) {
    const s = this.options.settings, d = s.dynamics
    const length = this.arcs.at(-1) ?? 0
    // Low flow needs the remaining travel under the tip as well as the
    // taper. Only seal after extending the stroke can no longer change it.
    const tail = Math.max(d?.end_px ?? 0, s.flow < 100 ? Math.max(.5, s.size / 2) : 0,
      (s.aspect ?? 1) < 1 ? s.size / 2 + 1 : 0)
    let stable = replay ? 0 : this.sealed
    if (final) stable = this.history.length - 1
    else if (!d?.width && !d?.opacity && !d?.colors && length >= tail + (d?.start_px ?? 0)) {
      // At least the final segment can change from a cap to a join.
      while (stable + 2 < this.arcs.length && this.arcs[stable + 1] <= length - tail) stable++
    }
    const first = replay ? 0 : this.sealed
    if (!replay) this.sealed = Math.max(0, stable)
    if (!tiles.length || !this.history.length) return
    const segments = fineSegments(this.history, s, this.arcs, first)
    const limit = final ? Infinity : length ? this.arcs[stable] : -1
    const cut = segments.findIndex(part => part.end > limit)
    const restore = tiles.filter(t => t.prefix)
    if (restore.length) {
      const encoder = this.device.createCommandEncoder()
      for (const t of restore) encoder.copyBufferToBuffer(t.prefix!, 0, t.amount, 0, t.amount.size)
      this.device.queue.submit([encoder.finish()])
      this.dispatchFine(restore, [], false, true)
    }
    if (cut !== 0) this.sweep(tiles, cut < 0 ? segments : segments.slice(0, cut))
    const pending = cut < 0 ? [] : segments.slice(cut)
    if (!pending.length && !restore.length) return
    const save = this.device.createCommandEncoder()
    const points = pending.flatMap(({ a, b }) => [a, b])
    const radius = maxBrushWidth(s) / 2 + 1
    for (const t of tiles) {
      const region = points.length && targetRegion(t, points, undefined, radius)
      if (!region) {
        t.prefix?.destroy()
        t.prefix = t.pending = undefined
        continue
      }
      t.pending = region
      t.prefix ??= this.device.createBuffer({
        size: t.amount.size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
      })
      save.copyBufferToBuffer(t.amount, 0, t.prefix, 0, t.amount.size)
    }
    this.device.queue.submit([save.finish()])
    this.sweep(tiles, pending)
  }

  private sweep(tiles: Tile[], segments: FineSegment[], predict = false) {
    const count = FINE_SEGMENTS_PER_PASS
    if (predict && segments.length > count) return
    for (let i = 0; i < segments.length; i += count) this.dispatchFine(tiles, segments.slice(i, i + count), predict)
  }

  // All passes for one frozen stroke share the same color track. Reuse
  // the allocation across consecutive strokes, including smaller ramps.
  private uploadStops(keys: [number, number][]) {
    if (this.uploadedColors === keys) return
    const data = new Float32Array(4 * keys.length)
    for (const [i, [at, rgb]] of keys.entries()) {
      data.set([rgb >> 16, (rgb >> 8) & 255, rgb & 255, at], i * 4)
    }
    if (!this.colorStops || this.colorStops.size < data.byteLength) {
      this.colorStops?.destroy()
      this.colorStops = this.device.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST })
      for (const tile of this.tiles.values()) tile.colorBind = undefined
    }
    this.device.queue.writeBuffer(this.colorStops, 0, data)
    this.uploadedColors = keys
  }

  private dispatchFine(tiles: Tile[], parts: FineSegment[], predict: boolean, restore = false) {
    const { mask, lockAlpha, tool, settings: s, color } = this.options
    const contour = usesContour(s)
    const rgb = Number.parseInt(color.slice(1), 16)
    const colors = s.dynamics?.colors
    const stops = s.contour ? colors : undefined
    if (stops) this.uploadStops(stops)
    const flags = Number(mask) | (Number(lockAlpha) << 1) | (Number(predict) << 5) | (Number(restore) << 7)
      | (Number(contour) << 8) | (Number(s.dynamics?.interpolation === 'smooth') << 9)
    const stride = contour || (s.aspect ?? 1) < 1 ? 9 : colors ? 7 : 4
    const data = new Float32Array(16 + parts.length * stride * 4)
    new Uint32Array(data.buffer).set([parts.length * stride, flags, tool === 'eraser' ? 1 : 0, stride])
    data.set([s.size, s.spacing / 100, s.hardness / 100, s.flow / 100, s.opacity / 100, stops?.length ?? 0,
      s.dynamics?.min_width_px ?? 0, s.aspect ?? 1], 4)
    data.set([(rgb >> 16) / 255, ((rgb >> 8) & 255) / 255, (rgb & 255) / 255, 1], 12)
    const points = []
    let diameter = 0
    for (const [index, { a, b, start, end, remaining, enterX, enterY, exitX, exitY, tip, span }] of parts.entries()) {
      data.set([a.x, a.y, a.base, a.opacity, b.x, b.y, b.base, b.opacity,
        a.taper, b.taper, start, remaining, enterX, enterY, exitX, exitY], 16 + index * stride * 4)
      if (stride >= 7) {
        const total = end + remaining || 1
        // Program ramps use global arc positions. Legacy studio programs
        // retain the endpoint RGB pairs that their geometry was split at.
        const c0 = stops ? [start / total, end / total, 0] : colors ? strokeColor(colors, start / total) : [0,0,0]
        const c1 = colors && !stops ? strokeColor(colors, end / total) : [0,0,0]
        // The contour kernel has no fixed-axis nib. Reuse its four
        // unused slots for the real segment, keeping the same GPU stride.
        const geometry = span ? [span[0].x,span[0].y,span[1].x,span[1].y]
          : [...(tip?.axis ?? [1,0]), Number(!!tip?.clipStart), Number(!!tip?.clipEnd)]
        data.set([...geometry, ...c0, tipHardness(s,start/total), ...c1, tipHardness(s,end/total)],
          32 + index * stride * 4)
        if (contour) {
          const x=b.x-a.x, y=b.y-a.y
          data.set([...contourTip(s,start/total,enterX || enterY ? enterX : x,enterX || enterY ? enterY : y),
            ...contourTip(s,end/total,exitX || exitY ? exitX : x,exitX || exitY ? exitY : y)],44+index*stride*4)
        } else if (tip) {
          const [p,q] = tip.span ?? [a,b]
          data.set([...(tip.previous ?? [0,0]), ...(tip.next ?? [0,0]), p.x,p.y,q.x,q.y], 44 + index * stride * 4)
        }
      }
      diameter = Math.max(diameter, a.base, b.base)
      points.push(a, b)
    }
    const device = this.device
    const pipeline = this.engine.finePipeline(!!colors)
    device.queue.writeBuffer(this.input, 0, data)
    const encoder = device.createCommandEncoder()
    const touched = []
    for (const t of tiles) {
      const area = restore ? t.pending : targetRegion(t, points, undefined, diameter / 2 + 1)
      if (!area) continue
      if (predict) {
        t.backup = this.rgba(t.width, t.height)
        encoder.copyTextureToTexture({ texture: t.output }, { texture: t.backup }, [t.width, t.height])
      }
      if (colors) t.pigment ??= device.createBuffer({
        size: t.width * t.height * 16, usage: GPUBufferUsage.STORAGE,
      })
      const key = colors ? 'colorBind' : 'fineBind'
      t[key] ??= device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.input } },
          { binding: 3, resource: { buffer: t.region } },
          { binding: 4, resource: t.source.createView() },
          { binding: 5, resource: t.selection.createView() },
          { binding: 6, resource: { buffer: t.amount } },
          { binding: 7, resource: t.output.createView() },
          ...(colors ? [
            { binding: 9, resource: { buffer: t.pigment! } },
            { binding: 10, resource: { buffer: this.colorStops ?? this.input } },
          ] : []),
        ],
      })
      device.queue.writeBuffer(t.region, 0, new Int32Array([t.x, t.y, area.x, area.y, area.width, area.height]))
      touched.push({ bind: t[key], area })
    }
    const pass = encoder.beginComputePass()
    pass.setPipeline(pipeline)
    for (const { bind, area } of touched) {
      pass.setBindGroup(0, bind)
      pass.dispatchWorkgroups(Math.ceil(area.width / 8), Math.ceil(area.height / 8))
    }
    pass.end()
    device.queue.submit([encoder.finish()])
  }


  private run(tiles: Tile[], points: readonly BrushPoint[], previous: BrushPoint | undefined,
              final: boolean, mode: 'real' | 'predict' | 'replay') {
    const { settings: s, color, mask, lockAlpha, tool } = this.options
    const flags = Number(mask) | (Number(lockAlpha) << 1) | (Number(s.pressureSize) << 2) |
      (Number(s.pressureOpacity) << 3) | (Number(s.protectTones) << 4) | (Number(mode === 'predict') << 5)
    const rgb = Number.parseInt(color.slice(1), 16)
    const cursor = mode === 'real' ? this.cursor : this.scratch
    const device = this.device
    let start = 0
    do {
      const block = points.slice(start, start + MAX_POINTS)
      start += block.length
      const data = new Float32Array(16 + block.length * 4)
      new Uint32Array(data.buffer).set([
        block.length, flags | (final && start === points.length ? 64 : 0),
        { brush: 0, eraser: 1, dodge: 2, burn: 3 }[tool],
        { shadows: 0, midtones: 1, highlights: 2 }[s.range],
      ])
      data.set([s.size, s.spacing / 100, s.hardness / 100, s.flow / 100, s.opacity / 100, s.exposure / 100], 4)
      data.set([(rgb >> 16) / 255, ((rgb >> 8) & 255) / 255, (rgb & 255) / 255, 1], 12)
      // Upper bound only. Actual spacing, pressure interpolation and the
      // partial last step are computed exclusively in the shader.
      let capacity = 2
      const minStep = s.pressureSize ? 1 : Math.max(1, s.size * s.spacing / 100)
      for (let i = 0; i < block.length; i++) {
        const p = block[i]!
        const prior = i === 0 ? previous : block[i - 1]
        if (![p.x, p.y, p.pressure].every(Number.isFinite)) throw new Error('笔迹采样无效')
        if (prior) capacity += maxDabs(prior, p, minStep)
        data.set([p.x, p.y, p.pressure], 16 + 4 * i)
      }
      if (mode === 'predict' && (capacity > MAX_STAMPS || start < points.length)) return
      const encoder = device.createCommandEncoder({ label: 'brush-' + mode })
      if (mode === 'predict') encoder.copyBufferToBuffer(this.cursor, 0, cursor, 0, CURSOR_BYTES)
      encoder.clearBuffer(cursor, 0, 4)
      device.queue.writeBuffer(this.input, 0, data)
      const touched = []
      for (const tile of tiles) {
        const area = targetRegion(tile, block, previous, s.size / 2 + 1)
        if (!area) continue
        if (mode === 'predict') {
          tile.backup = this.rgba(tile.width, tile.height)
          encoder.copyTextureToTexture({ texture: tile.output }, { texture: tile.backup }, [tile.width, tile.height])
        }
        device.queue.writeBuffer(tile.region, 0, new Int32Array([tile.x, tile.y, area.x, area.y, area.width, area.height]))
        touched.push({ tile, area })
      }
      const pass = encoder.beginComputePass()
      for (let n = 0; n < capacity; n += MAX_STAMPS) {
        pass.setPipeline(this.engine.interpolate)
        pass.setBindGroup(0, mode === 'real' ? this.interpolate : this.replay)
        pass.dispatchWorkgroups(1)
        pass.setPipeline(this.engine.paint)
        for (const { tile, area } of touched) {
          pass.setBindGroup(0, tile.bind)
          pass.dispatchWorkgroups(Math.ceil(area.width / 8), Math.ceil(area.height / 8))
        }
      }
      pass.end()
      device.queue.submit([encoder.finish()])
      previous = block.at(-1)
    } while (start < points.length)
  }

  read(key: string, original = false): Promise<Uint8Array> {
    return this.readTile(key, original, false)
  }

  // Each bit reports a real nonzero brush contribution. This is evidence for
  // later conflict checks, never a substitute for the actual R8 selection.
  readWithCoverage(key: string) {
    return this.readTile(key, false, true)
  }

  private readTile(key: string, original: boolean, includeCoverage: false): Promise<Uint8Array>
  private readTile(key: string, original: false, includeCoverage: true): Promise<StrokeReadback>
  private async readTile(key: string, original: boolean, includeCoverage: boolean): Promise<Uint8Array | StrokeReadback> {
    const t = this.getTile(key)
    const { width, height } = t
    const stride = rowStride(width)
    const pixelBytes = stride * height
    const extra = includeCoverage ? Math.ceil(width * height / 32) * 4 : 0
    const size = pixelBytes + extra
    let packed: GPUBuffer | undefined
    const buffer = this.device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
    this.readbackBytes += size + extra
    try {
      this.checked(() => {
        const encoder = this.device.createCommandEncoder()
        encoder.copyTextureToBuffer({ texture: original ? t.source : t.backup ?? t.output }, { buffer, bytesPerRow: stride }, [width, height])
        if (extra) {
          const pipeline = this.engine.coveragePipeline()
          packed = this.device.createBuffer({ size: extra, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC })
          const pass = encoder.beginComputePass()
          pass.setPipeline(pipeline)
          pass.setBindGroup(0, this.device.createBindGroup({
            layout: pipeline.getBindGroupLayout(0),
            entries: [
              { binding: 0, resource: { buffer: this.input } },
              { binding: 4, resource: t.source.createView() },
              { binding: 6, resource: { buffer: t.amount } },
              { binding: 8, resource: { buffer: packed } },
            ],
          }))
          pass.dispatchWorkgroups(Math.ceil(extra / (4 * 64)))
          pass.end()
          encoder.copyBufferToBuffer(packed, 0, buffer, pixelBytes, extra)
        }
        this.device.queue.submit([encoder.finish()])
      })
      const [error] = await Promise.all([this.validation, buffer.mapAsync(GPUMapMode.READ)])
      if (error) throw new Error('笔迹计算失败：' + error.message)
      const mapped = new Uint8Array(buffer.getMappedRange())
      const result = new Uint8Array(width * height * (this.options.mask ? 1 : 4))
      for (let y = 0; y < height; y++) {
        if (this.options.mask) {
          for (let x = 0; x < width; x++) result[y * width + x] = mapped[y * stride + x * 4]!
        } else {
          result.set(mapped.subarray(y * stride, y * stride + width * 4), y * width * 4)
        }
      }
      if (!includeCoverage) return result
      return { pixels: result, footprint: new Uint32Array(mapped.buffer, pixelBytes, extra / 4).slice() }
    } finally {
      buffer.destroy()
      packed?.destroy()
      this.readbackBytes -= size + extra
    }
  }

  // Transfer the confirmed texture to the viewport. All accumulators,
  // predictions and source storage are rebuildable from the real points.
  retireTile(key: string) {
    const t = this.getTile(key)
    this.tiles.delete(key)
    t.prefix?.destroy()
    t.pigment?.destroy()
    t.amount.destroy()
    t.region.destroy()
    t.selection.destroy()
    t.source.destroy()
    if (t.backup) t.output.destroy()
    return t.backup ?? t.output
  }

  removeTile(key: string) {
    if (this.tiles.has(key)) this.retireTile(key).destroy()
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    for (const key of this.tiles.keys()) this.removeTile(key)
    this.history.length = 0
    this.input.destroy()
    this.colorStops?.destroy()
    this.stamps.destroy()
    this.cursor.destroy()
    this.scratch.destroy()
  }
}
