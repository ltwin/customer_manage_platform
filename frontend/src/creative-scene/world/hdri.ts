import {
  DataTexture,
  DataUtils,
  EquirectangularReflectionMapping,
  HalfFloatType,
  LinearFilter,
  LinearSRGBColorSpace,
  RepeatWrapping,
  RGBAFormat,
} from 'three'
import { PMREMGenerator, type WebGPURenderer } from 'three/webgpu'
import { authorizedFetch } from '../../auth/session.ts'
import { invalidateMediaTicket, mediaTicket } from '../../creative-canvas/editor/media.ts'
import catalog from '../hdris.gen.json' with { type: 'json' }
import type { SceneEnvironment } from '../api.ts'
import type { SceneGPU } from '../render/gpu.ts'

type Sky = SceneEnvironment['sky']
export const hdris = catalog.hdris
export const hdriID = (sky: Sky) => (sky.hdri ? 'builtin:' + sky.hdri : 'rev:' + (sky.content_revision_id ?? ''))
export const hdriGain = (sky: Sky) => (sky.intensity ?? 1) * 2 ** (hdris.find((e) => e.id === sky.hdri)?.ev_offset ?? 0)
export const hdriFailure = 'HDRI 全景不可用，请检查素材或重新选择'
const { fromHalfFloat: linear, toHalfFloat: half } = DataUtils
const ceiling = half(60000)

// Ignore signs on NaNs. Overflow in FLOAT → HALF can also yield +Infinity.
export function clampHalf(data: Uint16Array) {
  for (let i = 0; i < data.length; i++) {
    const x = data[i]
    if (x > 0x7c00) data[i] = 0
    else if (x > ceiling) data[i] = ceiling
  }
  return data
}

type Raster = { data: Uint16Array; width: number; height: number }
// Rows are in texture order (south to north). Filter in linear light.
export function boxFilter(src: Raster, width: number, height: number): Raster {
  width = Math.min(width, src.width)
  height = Math.min(height, src.height)
  if (width === src.width && height === src.height) return src
  const data = new Uint16Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    const top = Math.floor((y * src.height) / height)
    const bottom = Math.floor(((y + 1) * src.height) / height)
    for (let x = 0; x < width; x++) {
      const left = Math.floor((x * src.width) / width)
      const right = Math.floor(((x + 1) * src.width) / width)
      let r = 0,
        g = 0,
        b = 0
      for (let j = top; j < bottom; j++) {
        for (let i = left; i < right; i++) {
          const k = (j * src.width + i) * 4
          r += linear(src.data[k])
          g += linear(src.data[k + 1])
          b += linear(src.data[k + 2])
        }
      }
      const n = (bottom - top) * (right - left)
      const index = (y * width + x) * 4
      data[index] = half(r / n)
      data[index + 1] = half(g / n)
      data[index + 2] = half(b / n)
      data[index + 3] = 0x3c00
    }
  }
  return { data, width, height }
}

export type Brightest = { direction: [number, number, number]; luminance: number }
export function brightest(src: Raster): Brightest {
  const { data, width, height } = boxFilter(src, 256, 128)
  let index = 0,
    luminance = -1
  for (let i = 0; i < data.length; i += 4) {
    const l = linear(data[i]) * 0.2126 + linear(data[i + 1]) * 0.7152 + linear(data[i + 2]) * 0.0722
    if (l > luminance) {
      index = i / 4
      luminance = l
    }
  }
  const lon = (((index % width) + 0.5) / width - 0.5) * 2 * Math.PI
  const lat = ((Math.floor(index / width) + 0.5) / height - 0.5) * Math.PI
  const cos = Math.cos(lat)
  return { direction: [cos * Math.cos(lon), Math.sin(lat), cos * Math.sin(lon)], luminance }
}

async function fetchMap(id: string, signal: AbortSignal) {
  if (id.startsWith('builtin:')) {
    const file = hdris.find((e) => e.id === id.slice(8))?.file
    if (!file) throw Error(hdriFailure)
    return authorizedFetch('/api/v1/creative/scene-hdris/' + file.name, { signal })
  }
  invalidateMediaTicket(id.slice(4), 'original')
  const ticket = await mediaTicket(id.slice(4), 'original', 'display')
  return fetch(ticket.url, { credentials: 'same-origin', signal })
}

export async function decodePanorama(buffer: ArrayBuffer): Promise<Raster> {
  const exr = new DataView(buffer).getUint32(0, true) === 0x01312f76
  const loader = exr
    ? new (await import('three/addons/loaders/EXRLoader.js')).EXRLoader()
    : new (await import('three/addons/loaders/HDRLoader.js')).HDRLoader()
  const { width, height, data, flipY } = loader.setDataType(HalfFloatType).parse(buffer)
  if (!width || !height || !(data instanceof Uint16Array) || data.length !== width * height * 4) throw Error(hdriFailure)
  if (flipY) {
    const stride = 4 * width
    const tmp = new Uint16Array(stride)
    for (let y = 0; y < Math.floor(height / 2); y++) {
      const a = y * stride,
        b = (height - 1 - y) * stride
      tmp.set(data.subarray(a, a + stride))
      data.copyWithin(a, b, b + stride)
      data.set(tmp, b)
    }
  }
  return { width, height, data: clampHalf(data) }
}

// Retain only the measured peak for the two most recent viewport sources.
// Adding a light shouldn't transfer or decode an 8K original a second time.
const peaks = new Map<string, Brightest>()
function rememberPeak(id: string, peak: Brightest) {
  if (!id.startsWith('builtin:')) return
  if (id.startsWith('rev:')) return
  peaks.delete(id)
  peaks.set(id, peak)
  if (peaks.size > 2) peaks.delete(peaks.keys().next().value!)
}

async function prepare(renderer: WebGPURenderer, id: string, full: boolean, signal: AbortSignal) {
  const response = await fetchMap(id, signal)
  if (!response.ok) throw Error(hdriFailure)
  const original = await decodePanorama(await response.arrayBuffer())
  signal.throwIfAborted()
  const raster =
    full || original.width <= 4096 ? original : boxFilter(original, 4096, Math.round((4096 * original.height) / original.width))
  const peak = brightest(raster)
  if (!full) rememberPeak(id, peak)
  const texture = new DataTexture(raster.data, raster.width, raster.height, RGBAFormat, HalfFloatType)
  texture.mapping = EquirectangularReflectionMapping
  texture.colorSpace = LinearSRGBColorSpace
  texture.wrapS = RepeatWrapping
  texture.minFilter = texture.magFilter = LinearFilter
  texture.needsUpdate = true
  const generator = new PMREMGenerator(renderer)
  try {
    const target = generator.fromEquirectangular(texture)
    return {
      texture,
      environment: target.texture,
      peak,
      dispose() {
        target.dispose()
        texture.dispose()
      },
    }
  } catch (e) {
    texture.dispose()
    throw e
  } finally {
    generator.dispose()
  }
}

export type Panorama = Awaited<ReturnType<typeof prepare>>
type Entry = { users: number; abort: AbortController; ready: Promise<Panorama>; value?: Panorama }

// Device-local ownership. Never dispose a texture that another view is using.
class Pool {
  private entries = new Map<string, Entry>()
  private renderer: WebGPURenderer
  constructor(renderer: WebGPURenderer) {
    this.renderer = renderer
  }
  acquire(id: string, full: boolean) {
    const key = (full ? 'export:' : 'view:') + id
    let entry = this.entries.get(key)
    if (!entry) {
      const abort = new AbortController()
      const next: Entry = { users: 0, abort, ready: prepare(this.renderer, id, full, abort.signal) }
      void next.ready.then(
        (value) => {
          if (abort.signal.aborted) value.dispose()
          else next.value = value
        },
        () => {
          if (this.entries.get(key) === next) this.entries.delete(key)
        },
      )
      entry = next
    }
    const held = entry
    held.users++
    this.entries.delete(key)
    this.entries.set(key, held)
    this.trim()
    return {
      ready: held.ready,
      release: () => {
        held.users--
        // A personal panorama needs fresh authority on remount after revocation.
        if (!held.users && (!held.value || id.startsWith('rev:')) && this.entries.get(key) === held) this.drop(key, held)
        this.trim()
      },
    }
  }
  private trim() {
    for (const [key, e] of this.entries) {
      if (this.entries.size <= 2) break
      if (!e.users) this.drop(key, e)
    }
  }
  private drop(key: string, e: Entry) {
    this.entries.delete(key)
    e.abort.abort()
    e.value?.dispose()
  }
  dispose() {
    for (const [key, e] of this.entries) this.drop(key, e)
  }
}

export function holdPanorama(gpu: SceneGPU, id: string, full: boolean) {
  return gpu.cache('hdris', () => new Pool(gpu.renderer)).acquire(id, full)
}

export async function measurePanorama(sky: Sky, signal: AbortSignal) {
  const id = hdriID(sky)
  const measured = peaks.get(id)
  if (measured) return measured
  const response = await fetchMap(id, signal)
  if (!response.ok) throw Error(hdriFailure)
  const peak = brightest(await decodePanorama(await response.arrayBuffer()))
  signal.throwIfAborted()
  rememberPeak(id, peak)
  return peak
}
