import wasm from '../../../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.wasm?url'
import loader from '../../../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.js?url'
import { areaOf, cropCanvas, newCanvas } from '../shotImages.ts'
import { clamp, type Pt } from '../camera/match.ts'
import { removeSpecks, contactPoints } from './matte.ts'
import type { ElementImage, Source } from './document.ts'

export function source(pixels: HTMLCanvasElement, title: string, fromLayer?: string): Source {
  return { id: crypto.randomUUID(), title, pixels, fromLayer }
}
export async function fileSource(file: File) {
  if (!/^image\/(jpeg|webp|png)$/.test(file.type)) throw Error('支持 JPG、PNG 和 WebP 素材')
  const bitmap = await createImageBitmap(file)
  try {
    const c = newCanvas(bitmap.width, bitmap.height)
    const ctx = c.getContext('2d')
    if (!ctx) throw Error('无法按此尺寸读取图片')
    ctx.drawImage(bitmap, 0, 0)
    return source(c, file.name.replace(/\.[^.]+$/, ''))
  } finally {
    bitmap.close()
  }
}
export function elementImage(asset: Source, mask?: HTMLCanvasElement): ElementImage {
  const { pixels } = asset
  const out = newCanvas(pixels.width, pixels.height),
    ctx = out.getContext('2d')!
  ctx.drawImage(pixels, 0, 0)
  if (mask) {
    ctx.globalCompositeOperation = 'destination-in'
    ctx.drawImage(mask, 0, 0, out.width, out.height)
  }
  const bounds = areaOf(out)
  if (!bounds || bounds.width < 2 || bounds.height < 2) throw Error('蒙版没有保留有效像素，请调整选区')
  return { source: asset, mask, pixels: cropCanvas(out, bounds), bounds }
}
export function detectContacts(image: ElementImage) {
  const { pixels } = image
  const h = Math.ceil(pixels.height * 0.075)
  const strip = pixels.getContext('2d')!.getImageData(0, pixels.height - h, pixels.width, h)
  return contactPoints(strip.data, pixels.width, h, pixels.height)
}

const weights = {
  point: 'interactive_segmenter/magic_touch/float32/1/magic_touch.tflite',
  portrait: 'image_segmenter/selfie_multiclass_256x256/float32/1/selfie_multiclass_256x256.tflite',
}
const runtime = { wasmLoaderPath: loader, wasmBinaryPath: wasm }
// Only model weights are requested over the network, never the source or mask.
export async function predictMask(photo: HTMLCanvasElement, point?: Pt, signal?: AbortSignal) {
  const url = 'https://storage.googleapis.com/mediapipe-models/' + (point ? weights.point : weights.portrait)
  const [{ ImageSegmenter, InteractiveSegmenter }, response] = await Promise.all([
    import('@mediapipe/tasks-vision'),
    fetch(url, {
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      cache: 'force-cache',
      signal: AbortSignal.any([AbortSignal.timeout(45000), ...(signal ? [signal] : [])]),
    }),
  ])
  if (!response.ok) throw Error('模型下载失败。可手绘选区或导入透明图片')
  const options = {
    baseOptions: { modelAssetBuffer: new Uint8Array(await response.arrayBuffer()) },
    outputConfidenceMasks: true,
    outputCategoryMask: false,
  }
  const scale = Math.min(1, 1280 / Math.max(photo.width, photo.height))
  const input = newCanvas(
    Math.max(1, Math.round(photo.width * scale)),
    Math.max(1, Math.round(photo.height * scale)),
  )
  input.getContext('2d')!.drawImage(photo, 0, 0, input.width, input.height)
  const segmenter = point
    ? await InteractiveSegmenter.createFromOptions(runtime, options)
    : await ImageSegmenter.createFromOptions(runtime, { ...options, runningMode: 'IMAGE' })
  try {
    signal?.throwIfAborted()
    const result =
      segmenter instanceof InteractiveSegmenter
        ? segmenter.segment(input, { keypoint: point })
        : segmenter.segment(input)
    try {
      const masks = result.confidenceMasks
      const out = masks?.[0]
      if (!out) throw Error('没有识别出轮廓，请重新选择或手工补画')
      const c = newCanvas(out.width, out.height),
        ctx = c.getContext('2d')!
      const data = ctx.createImageData(out.width, out.height)
      const values = out.getAsFloat32Array()
      const invert = !point || masks.length > 1
      for (let i = 0; i < values.length; i++) {
        const v = clamp(((invert ? 1 - values[i] : values[i]) - 0.2) / 0.47, 0, 1)
        data.data[4 * i + 3] = Math.round(v * v * (3 - 2 * v) * 255)
      }
      if (!point) removeSpecks(data.data, out.width, out.height)
      ctx.putImageData(data, 0, 0)
      return c
    } finally {
      result.close()
    }
  } finally {
    segmenter.close()
  }
}
