import type { SelectionCommand } from '../creative-image/state/selection.ts'
import type { Take, Binding } from './vfxTypes.ts'
import { boundsOfAlpha, type Area } from './shot.ts'
import { loadDemoImage, renderMaskBinaryDataUrl } from './vfxCompositeMath.ts'

export function newCanvas(width: number, height: number) {
  const c = document.createElement('canvas')
  c.width = width
  c.height = height
  return c
}

export function cropCanvas(input: HTMLCanvasElement, area?: Area) {
  if (!area) return input
  const out = newCanvas(area.width, area.height)
  out.getContext('2d')!.drawImage(input, -area.x, -area.y)
  return out
}

export function areaOf(c: HTMLCanvasElement, padding = 0) {
  const { width, height } = c
  return boundsOfAlpha(c.getContext('2d')!.getImageData(0, 0, width, height).data, width, height, padding)
}

export function toSelection(
  c: HTMLCanvasElement,
  width: number,
  height: number,
  dx = 0,
  dy = 0,
): SelectionCommand {
  const dest = newCanvas(width, height)
  const ctx = dest.getContext('2d')!
  ctx.drawImage(c, dx, dy, width, height)
  const rgba = ctx.getImageData(0, 0, width, height).data
  const pixels = new Uint8Array(width * height)
  for (let i = 0; i < pixels.length; i++) pixels[i] = rgba[i * 4 + 3]!
  if (!pixels.some((v) => v > 0)) throw new Error('物件在画面外或被遮挡，请重新摆位')
  return { type: 'mask', op: 'replace', background: 0, tiles: [{ x: 0, y: 0, width, height, pixels }] }
}

export async function asCanvas(url: string, width?: number, height?: number) {
  const img = await loadDemoImage(url)
  const c = newCanvas(width || img.naturalWidth, height || img.naturalHeight)
  c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height)
  return c
}

export async function restoreCandidate(url: string, take: Take) {
  const { crop, masks } = take
  if (!crop || !masks) return url
  const { width, height } = masks.coreCanvas
  const c = newCanvas(width, height)
  c.getContext('2d')!.drawImage(await loadDemoImage(url), crop.x, crop.y, crop.width, crop.height)
  return c.toDataURL()
}

export async function localLight(base: string, variant: number) {
  const img = await loadDemoImage(base)
  const c = newCanvas(img.naturalWidth, img.naturalHeight)
  const ctx = c.getContext('2d')!
  ctx.filter = variant
    ? 'brightness(.83) contrast(1.1) saturate(.78)'
    : 'brightness(1.18) contrast(.98) saturate(1.12)'
  ctx.drawImage(img, 0, 0)
  return c.toDataURL()
}

function encode(c: HTMLCanvasElement) {
  const png = c.toDataURL()
  return png.length > 10_900_000 ? c.toDataURL('image/jpeg', 0.96) : png
}

function overview(base: HTMLCanvasElement, crop: Area) {
  const { width, height } = base
  const scale = Math.min(1, 1024 / Math.max(width, height))
  const small = newCanvas(Math.round(width * scale), Math.round(height * scale))
  const ctx = small.getContext('2d')!
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(base, 0, 0, small.width, small.height)
  const percent = (n: number) => Math.round(n * 1000) / 10
  return {
    dataUrl: small.toDataURL('image/jpeg', 0.9),
    bounds: [
      percent(crop.x / width),
      percent(crop.y / height),
      percent((crop.x + crop.width) / width),
      percent((crop.y + crop.height) / height),
    ],
  }
}

export async function prepareRequest(
  take: Take,
  opts: { modelId: string; resolution: string; count: number; blank: boolean },
  includeOverview = false,
) {
  const { target, masks, crop } = take
  const base = await asCanvas(take.base)
  const { width, height } = base
  const plate = cropCanvas(base, crop)
  const guide = target.guide
  const aligned = async (url: string) =>
    crop ? encode(cropCanvas(await asCanvas(url, width, height), crop)) : url
  const references = await Promise.all(
    take.references.map(async ({ ref, intent, owner }, i) => ({
      name: owner + ' ' + (i + 1),
      intent,
      dataUrl: ref.thumb.startsWith('data:') ? ref.thumb : encode(await asCanvas(ref.thumb)),
    })),
  )
  return {
    ...opts,
    prompt: take.prompt,
    aspectRatio: closestNb3AspectRatio(plate.width, plate.height),
    baseImageDataUrl: encode(plate),
    overview: crop && includeOverview ? overview(base, crop) : undefined,
    maskImageDataUrl: masks
      ? renderMaskBinaryDataUrl(cropCanvas(masks.finalEditableMaskCanvas, crop))
      : undefined,
    structure3D: guide
      ? {
          clayDataUrl: await aligned(guide.clayDataUrl),
          depthDataUrl: await aligned(guide.depthDataUrl),
          lightingDataUrl: guide.lightingDataUrl ? await aligned(guide.lightingDataUrl) : undefined,
          strictLock: guide.strictLock,
        }
      : null,
    references,
    localCropHint: !!crop,
  }
}
export type CloudRequest = Awaited<ReturnType<typeof prepareRequest>>

const NB3_RATIOS: readonly { label: string; val: number }[] = [
  { label: '1:1', val: 1 },
  { label: '3:2', val: 3 / 2 },
  { label: '2:3', val: 2 / 3 },
  { label: '4:3', val: 4 / 3 },
  { label: '3:4', val: 3 / 4 },
  { label: '5:4', val: 5 / 4 },
  { label: '4:5', val: 4 / 5 },
  { label: '16:9', val: 16 / 9 },
  { label: '9:16', val: 9 / 16 },
  { label: '21:9', val: 21 / 9 },
]

export function closestNb3AspectRatio(width: number, height: number): string {
  if (width <= 0 || height <= 0) return '3:2'
  const r = width / height
  let best = NB3_RATIOS[0]!
  let bestDiff = Infinity
  for (const cand of NB3_RATIOS) {
    const diff = Math.abs(Math.log(r / cand.val))
    if (diff < bestDiff) {
      bestDiff = diff
      best = cand
    }
  }
  return best.label
}

export async function prepareImageFileForPlate(file: File | 'blank') {
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')!
  if (file === 'blank') {
    canvas.width = 1536
    canvas.height = 1024
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
  } else {
    const bitmap = await createImageBitmap(file)
    try {
      const scale = Math.min(1, 4096 / Math.max(bitmap.width, bitmap.height))
      canvas.width = Math.round(bitmap.width * scale)
      canvas.height = Math.round(bitmap.height * scale)
      if (Math.min(canvas.width, canvas.height) < 64) throw new Error('图片短边至少需要 64 像素')
      if (
        scale < 1 &&
        !window.confirm(
          '原片超过原型的工作尺寸。用 ' +
            canvas.width +
            ' × ' +
            canvas.height +
            ' 的副本继续？原文件保留在本机。',
        )
      )
        throw new Error('已取消导入')
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    } finally {
      bitmap.close()
    }
  }
  return {
    width: canvas.width,
    height: canvas.height,
    title: file === 'blank' ? '未命名作品' : file.name.replace(/\.[^.]+$/, '') || '自由创作',
    dataUrl: canvas.toDataURL('image/png'),
  }
}

export async function addReferences(target: Binding, files: File[], view?: string): Promise<Binding> {
  const list = files.filter((f) => f.type.startsWith('image/'))
  if (!list.length) throw new Error('请拖入图片文件')
  if (list.length + target.refs.length > 6) throw new Error('每个目标最多 6 张参考图')
  const refs = [...target.refs]
  for (const file of list) {
    const image = await createImageBitmap(file)
    const c = document.createElement('canvas')
    const k = Math.min(1, 1536 / Math.max(image.width, image.height))
    c.width = Math.max(1, Math.round(image.width * k))
    c.height = Math.max(1, Math.round(image.height * k))
    const ctx = c.getContext('2d')!
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, c.width, c.height)
    ctx.drawImage(image, 0, 0, c.width, c.height)
    image.close()
    const slot = view || ['主视图', '侧面', '背面'].find((v) => !refs.some((r) => r.view === v)) || '细节'
    refs.push({
      original: file,
      id: crypto.randomUUID(),
      name: file.name,
      view: slot,
      thumb: c.toDataURL('image/jpeg', 0.94),
      intent: '提取道具主体',
      egress: true,
    })
    view = undefined
  }
  return { ...target, version: target.version + 1, refs }
}
