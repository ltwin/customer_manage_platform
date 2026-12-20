import { checkOrientation } from './orientation.ts'
import type { ElementImage, Entry, Stroke } from '../document.ts'
import { newCanvas } from '../../shotImages.ts'
import type { Area } from '../../shot.ts'
import { readSilhouette, fitVolume, fieldNormals } from './field.ts'
import type { NormalMap, Volume } from './types.ts'

const inferred = new WeakMap<HTMLCanvasElement, { shape: Volume; pixels: HTMLCanvasElement }>()
export function localNormal(pixels: HTMLCanvasElement, shape?: Volume) {
  const hit = inferred.get(pixels)
  if (hit && hit.shape === shape) return hit.pixels
  const field = readSilhouette(pixels, 384)
  const out = newCanvas(field.width, field.height)
  const volume = shape ?? fitVolume(field)
  out
    .getContext('2d')!
    .putImageData(new ImageData(fieldNormals(field, volume), field.width, field.height), 0, 0)
  inferred.set(pixels, { shape: volume, pixels: out })
  return out
}

export function normalInput(entry: Entry) {
  const { image, subject: s } = entry
  if (!s || !image) return
  if (s.normal === 'silhouette') return localNormal(image.pixels, s.shape)
  if (s.normal === 'map' && s.map?.sourceId === image.source.id) return s.map.pixels
}

// UV from the newly trimmed card into a map made for an earlier crop. Source
// registration is immutable. Pixels outside the original data get a flat normal.
export function mapTransform(current: Area, original: Area): [number, number, number, number] {
  return [
    (current.x - original.x) / original.width,
    1 - (current.y + current.height - original.y) / original.height,
    current.width / original.width,
    current.height / original.height,
  ]
}

export function reviseSubject(entry: Entry, next: ElementImage): Entry {
  const before = entry.image,
    s = entry.subject
  if (!before || !s) return { ...entry, image: next }
  if (before.source.id !== next.source.id) {
    // Keep the artist's light links. Spatial edits authored on another photo
    // must never silently land on the new subject.
    const shape = s.shape ? fitVolume(readSilhouette(next.pixels)) : undefined
    return {
      ...entry,
      image: next,
      subject: {
        ...s,
        normal: s.normal === 'map' ? 'flat' : s.normal,
        rig: undefined,
        beforeModel: undefined,
        beforeMap: undefined,
        blendBySource: undefined,
        proxyMode: s.proxyMode === 'mesh' ? 'card' : s.proxyMode,
        map: undefined,
        flipX: false,
        flipY: false,
        axesBySource: undefined,
        lampMasks: undefined,
        shape,
        exclude: undefined,
      },
    }
  }
  const a = before.bounds,
    b = next.bounds
  const point = ({ x, y }: { x: number; y: number }) => ({
    x: (a.x + a.width * x - b.x) / b.width,
    y: (a.y + a.height * y - b.y) / b.height,
  })
  const shape = s.shape && {
    ...s.shape,
    pins: s.shape.pins.map((p) => ({
      ...p,
      ...point(p),
      radius: (p.radius * Math.max(a.width, a.height)) / Math.max(b.width, b.height),
    })),
  }
  const remap = <S extends Stroke>(strokes: S[]): S[] =>
    strokes.map((stroke) => ({
      ...stroke,
      points: stroke.points.map(point),
      radius: (stroke.radius * a.width) / b.width,
    }))
  const exclude = s.exclude && remap(s.exclude)
  const lampMasks =
    s.lampMasks &&
    Object.fromEntries(Object.entries(s.lampMasks).map(([id, strokes]) => [id, remap(strokes)]))
  const rig = s.rig?.influence ? { ...s.rig, influence: remap(s.rig.influence) } : s.rig
  return { ...entry, image: next, subject: { ...s, shape, exclude, lampMasks, rig } }
}

const feather = new WeakMap<Stroke[], HTMLCanvasElement>()
export function lightExclusion(image: ElementImage, strokes?: Stroke[]) {
  if (!strokes?.length) return
  const known = feather.get(strokes)
  if (known) return known
  const { width: w, height: h } = image.pixels
  const out = newCanvas(w, h),
    ctx = out.getContext('2d')!
  ctx.lineJoin = ctx.lineCap = 'round'
  for (const stroke of strokes) {
    if ('prefer' in stroke) ctx.strokeStyle = stroke.prefer === 'photo' ? '#f00' : '#0f0'
    const pt = stroke.points[0]
    if (!pt) continue
    ctx.globalCompositeOperation = stroke.erase ? 'destination-out' : 'source-over'
    ctx.beginPath()
    ctx.moveTo(pt.x * w, pt.y * h)
    for (const p of stroke.points) ctx.lineTo(p.x * w + 0.001, p.y * h)
    // Nested strokes keep the whole path at a uniform opacity, regardless
    // of pointer event frequency and self-intersections.
    const softness = stroke.softness ?? 0
    const steps = softness ? 16 : 1
    let previous = 0
    for (let k = 0; k < steps; k++) {
      const t = (k + 1) / steps
      const opacity = (stroke.opacity ?? 1) * t * t * (3 - 2 * t)
      ctx.globalAlpha = (opacity - previous) / (1 - previous)
      ctx.lineWidth = 2 * stroke.radius * w * (1 - (softness * k) / steps)
      ctx.stroke()
      previous = opacity
    }
  }
  feather.set(strokes, out)
  return out
}

// A plausible vector length does not establish handedness. checkOrientation
// tests both axes independently before offering a reversible correction.
export function checkNormal(rgba: Uint8ClampedArray, mask: Uint8ClampedArray) {
  if (rgba.length !== mask.length) throw Error('法线与主体尺寸不符')
  let count = 0,
    valid = 0,
    variation = 0
  for (let i = 0; i < rgba.length; i += 4) {
    if (mask[i + 3] < 100) continue
    count++
    if (rgba[i + 3] < 64) continue
    const x = rgba[i] / 127.5 - 1,
      y = rgba[i + 1] / 127.5 - 1,
      z = rgba[i + 2] / 127.5 - 1
    const length = Math.hypot(x, y, z)
    if (z >= -0.08 && length > 0.62 && length < 1.37) valid++
    variation += Math.hypot(x, y)
  }
  if (count === 0 || valid / count < 0.65)
    throw Error('颜色不符合朝向镜头的 RGB 法线，请检查通道或更换贴图。原受光未改。')
  return { plausible: valid / count, flat: variation / count < 0.04 }
}

export function alignedNormal(
  image: ElementImage,
  raw: HTMLCanvasElement,
  kind: NormalMap['kind'],
  label: string,
) {
  const { width: w, height: h } = raw
  const cut = image.bounds,
    full = { x: 0, y: 0, width: image.source.pixels.width, height: image.source.pixels.height }
  const error = (a: Area) => Math.abs(Math.log(a.width / a.height / (w / h)))
  // Full-size maps and a smaller crop can have the same aspect ratio. An
  // exact match to the original dimensions takes precedence over that tie.
  const fullSize = w === full.width && h === full.height
  const bounds = kind === 'file' && (fullSize || error(full) < error(cut)) ? full : cut
  if (error(bounds) > 0.028) throw Error('请使用与元素裁片或原片比例一致的法线图')
  const size = Math.min(1, 480 / Math.max(w, h))
  const test = newCanvas(Math.max(1, Math.round(w * size)), Math.max(1, Math.round(h * size)))
  const ctx = test.getContext('2d', { willReadFrequently: true })!
  const sx = test.width / bounds.width,
    sy = test.height / bounds.height
  ctx.drawImage(
    image.pixels,
    (cut.x - bounds.x) * sx,
    (cut.y - bounds.y) * sy,
    cut.width * sx,
    cut.height * sy,
  )
  const mask = ctx.getImageData(0, 0, test.width, test.height).data
  ctx.clearRect(0, 0, test.width, test.height)
  ctx.drawImage(raw, 0, 0, test.width, test.height)
  const data = ctx.getImageData(0, 0, test.width, test.height).data
  const stats = checkNormal(data, mask)
  const orientation = checkOrientation(data, mask, test.width, test.height)
  const map: NormalMap = { pixels: raw, kind, bounds, orientation, sourceId: image.source.id, label }
  return { map, stats }
}

export async function rawPixels(blob: Blob) {
  if (!/^image\/(png|webp|jpeg)$/.test(blob.type)) throw Error('请使用 PNG、WebP 或 JPG 法线图')
  const bitmap = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' })
  try {
    const out = newCanvas(bitmap.width, bitmap.height)
    const ctx = out.getContext('2d')
    if (!ctx) throw Error('无法按原尺寸读取法线数据')
    ctx.drawImage(bitmap, 0, 0)
    return out
  } finally {
    bitmap.close()
  }
}
