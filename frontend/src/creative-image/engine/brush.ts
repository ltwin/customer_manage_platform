import type { BrushPoint, BrushSettings, BrushTool } from '../state/brush'
import shader from './shaders/brush.wgsl?raw'

type StrokeReadback = { pixels: Uint8Array; footprint: Uint32Array }

type BrushOptions = {
  tool: BrushTool
  settings: BrushSettings
  color: string
  mask: boolean
  lockAlpha: boolean
}

type Rect = { x: number; y: number; width: number; height: number }
type InputTile = Rect & {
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
  amount: GPUBuffer
  region: GPUBuffer
  bind: GPUBindGroup
}

// Mirrors Input, Cursor and Stamps in brush.wgsl. The binding size determines
// the stamp limit. Long segments resume at the next stamp in another dispatch.
const MAX_POINTS = 128
const MAX_STAMPS = 1024
const INPUT_BYTES = 64 + MAX_POINTS * 16
const STAMP_BYTES = 16 + (MAX_STAMPS / 16 + MAX_STAMPS) * 16
const CURSOR_BYTES = 48
const REGION_BYTES = 32
export const BRUSH_STROKE_BYTES = INPUT_BYTES + STAMP_BYTES + 2 * CURSOR_BYTES

const rowStride = (width: number) => Math.ceil(width / 64) * 256

export function brushTileBytes(width: number, height: number, predicted = false, readback = false) {
  // Straight RGBA source and output, f32 accumulation and R8 selection.
  return REGION_BYTES + width * height * (predicted ? 17 : 13) + (readback ? rowStride(width) * height : 0)
}

export class BrushEngine {
  readonly device: GPUDevice
  readonly interpolate: GPUComputePipeline
  readonly paint: GPUComputePipeline
  readonly expand: GPUComputePipeline
  private readonly pipeline: (entryPoint: string) => GPUComputePipeline
  private coverage?: GPUComputePipeline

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

function targetRegion(tile: Rect, points: readonly BrushPoint[], previous: BrushPoint | undefined, radius: number) {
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

export class BrushStroke {
  private readonly device: GPUDevice
  private readonly engine: BrushEngine
  private readonly options: BrushOptions
  private readonly input: GPUBuffer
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
    this.options = { ...options, settings: { ...options.settings } }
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

  get bytes() {
    let size = this.readbackBytes + (this.disposed ? 0 : BRUSH_STROKE_BYTES)
    for (const t of this.tiles.values()) size += brushTileBytes(t.width, t.height, !!t.backup)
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
      const amount = device.createBuffer({ size: width * height * 4, usage: GPUBufferUsage.STORAGE })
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
      const replay = targetRegion(t, this.history, undefined, this.options.settings.size / 2 + 1)
      if (replay) encoder.clearBuffer(this.scratch)
      device.queue.submit([encoder.finish()])
      if (replay) this.run([t], this.history, undefined, this.final, 'replay')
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
      if (points.length || final) this.run(tiles, points, this.history.at(-1), final, 'real')
      for (const p of points) this.history.push({ ...p })
      this.final = final
      if (!final && predicted.length && this.history.length) {
        this.run(tiles, predicted, this.history.at(-1), true, 'predict')
      }
    })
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
        if (prior) capacity += 1 + Math.ceil(Math.hypot(p.x - prior.x, p.y - prior.y) * 1.001 / minStep)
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
    this.stamps.destroy()
    this.cursor.destroy()
    this.scratch.destroy()
  }
}
