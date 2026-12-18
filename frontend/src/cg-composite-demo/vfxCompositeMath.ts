import type { Selection } from '../creative-image/state/selection.ts'
import { coverageAt } from '../creative-image/state/selection.ts'

/**
 * 基于真实 ImageEditor 的 Selection 蒙版 + 可选前景长枪 Holdout 保护，
 * 生成严格像素对齐的透明 PNG 局部合成图（选区外 100% 透明，绝不触碰原片人物与长枪）。
 */

const imageCache = new Map<string, Promise<HTMLImageElement>>()

export function loadDemoImage(src: string): Promise<HTMLImageElement> {
  const cached = imageCache.get(src)
  if (cached) return cached
  const p = new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error(`加载演示素材失败：${src}`))
    img.src = src
  })
  imageCache.set(src, p)
  return p
}

export function selectionToMaskCanvas(
  selection: Selection | null,
  width: number,
  height: number,
  protectSpear: boolean,
): HTMLCanvasElement {
  const mask = document.createElement('canvas')
  mask.width = width
  mask.height = height
  const ctx = mask.getContext('2d')!

  if (selection && selection.max > 0) {
    const imgData = ctx.createImageData(width, height)
    const d = imgData.data
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const cov = coverageAt(selection, x, y)
        if (cov > 0) {
          const i = (y * width + x) * 4
          d[i] = 255
          d[i + 1] = 255
          d[i + 2] = 255
          d[i + 3] = cov
        }
      }
    }
    ctx.putImageData(imgData, 0, 0)
  } else {
    // 兜底：若尚未建选区，默认覆盖右侧空地（1200x800 比例自适应）
    const sx = width / 1200
    const sy = height / 800
    ctx.fillStyle = '#ffffff'
    ctx.beginPath()
    ctx.moveTo(640 * sx, 28 * sy)
    ctx.lineTo(1185 * sx, 28 * sy)
    ctx.lineTo(1185 * sx, 788 * sy)
    ctx.lineTo(630 * sx, 788 * sy)
    ctx.quadraticCurveTo(605 * sx, 520 * sy, 640 * sx, 28 * sy)
    ctx.closePath()
    ctx.fill()
  }

  // 前景遮挡切边（Holdout）：擦除长枪枪杆 + 人物面部硬锁，保证绝不改写前景与五官
  if (protectSpear) {
    const sx = width / 1200
    const sy = height / 800
    ctx.save()
    ctx.globalCompositeOperation = 'destination-out'
    ctx.strokeStyle = '#ffffff'
    ctx.lineCap = 'round'
    ctx.lineWidth = 36 * Math.min(sx, sy)
    ctx.beginPath()
    ctx.moveTo(368 * sx, 675 * sy)
    ctx.lineTo(600 * sx, 290 * sy)
    ctx.stroke()

    ctx.fillStyle = '#ffffff'
    ctx.beginPath()
    ctx.ellipse(365 * sx, 315 * sy, 60 * sx, 74 * sy, 0, 0, Math.PI * 2)
    ctx.fill()
    ctx.restore()
  }

  return mask
}

export async function renderCandidatePatchCanvas(args: {
  width: number
  height: number
  scheme: 'c1' | 'c2' | 'blend'
  selection: Selection | null
  protectSpear: boolean
  blendMaskCanvas: HTMLCanvasElement | null
}): Promise<HTMLCanvasElement> {
  const { width, height, scheme, selection, protectSpear, blendMaskCanvas } = args
  const out = document.createElement('canvas')
  out.width = width
  out.height = height
  const ctx = out.getContext('2d')!

  if (scheme === 'c1') {
    const img = await loadDemoImage('/cg-demo-assets/cand-1-street.jpg')
    ctx.drawImage(img, 0, 0, width, height)
  } else if (scheme === 'c2') {
    const img = await loadDemoImage('/cg-demo-assets/cand-2-beacon.jpg')
    ctx.drawImage(img, 0, 0, width, height)
  } else {
    const [c1, c2] = await Promise.all([
      loadDemoImage('/cg-demo-assets/cand-1-street.jpg'),
      loadDemoImage('/cg-demo-assets/cand-2-beacon.jpg'),
    ])
    ctx.drawImage(c1, 0, 0, width, height)
    if (blendMaskCanvas) {
      const tmp = document.createElement('canvas')
      tmp.width = width
      tmp.height = height
      const tctx = tmp.getContext('2d')!
      tctx.drawImage(c2, 0, 0, width, height)
      tctx.globalCompositeOperation = 'destination-in'
      tctx.drawImage(blendMaskCanvas, 0, 0, width, height)
      ctx.drawImage(tmp, 0, 0)
    }
  }

  const mask = selectionToMaskCanvas(selection, width, height, protectSpear)
  ctx.globalCompositeOperation = 'destination-in'
  ctx.drawImage(mask, 0, 0)
  ctx.globalCompositeOperation = 'source-over'
  return out
}

export function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob)
      else reject(new Error('无法编码合成图层像素'))
    }, 'image/png')
  })
}

export function rightEmptyZonePolygon(width: number, height: number) {
  const sx = width / 1200
  const sy = height / 800
  return [
    { x: Math.round(640 * sx), y: Math.round(28 * sy) },
    { x: Math.round(1185 * sx), y: Math.round(28 * sy) },
    { x: Math.round(1185 * sx), y: Math.round(788 * sy) },
    { x: Math.round(630 * sx), y: Math.round(788 * sy) },
    { x: Math.round(612 * sx), y: Math.round(510 * sy) },
  ]
}
