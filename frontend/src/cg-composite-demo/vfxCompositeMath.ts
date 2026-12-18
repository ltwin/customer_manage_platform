import type { Selection } from '../creative-image/state/selection.ts'
import { coverageAt } from '../creative-image/state/selection.ts'

/**
 * cg-composite P0 (M0-A) 合成数学内核：
 * - 双层语义蒙版（核心植入区 + 欧氏外扩融合外环 - 前景长枪/五官硬锁）
 * - 3D 通道 A 轮廓自动提取包围多边形（直通真实 ImageEditor 套索选区）
 * - 真实 RunningHub NB3 引导图与黑白硬蒙版编码
 * - 诚实白盒两层拆分（AI 主体层 + 估计地面反光与接触影）
 * - 像素级严格锁定的候选合成（选区外与前景/面部 0 像素改动）
 */

export type DualLayerMasks = {
  coreCanvas: HTMLCanvasElement
  ringCanvas: HTMLCanvasElement
  holdoutCanvas: HTMLCanvasElement
  finalEditableMaskCanvas: HTMLCanvasElement
  faceConflict: boolean
}

export type BuildDualLayerMasksArgs = {
  width: number
  height: number
  selection: Selection | null
  structureSilhouette: HTMLCanvasElement | null
  ringWidthPx: number
  protectSpear: boolean
  protectFace: boolean
  fullFrameIfEmpty?: boolean
}

export type DualMaskOverlayOptions = {
  showOverlay: boolean
  contourDataUrl?: string | null
  showContour?: boolean
}

export type SplitWhiteboxArgs = {
  baseCanvas: HTMLCanvasElement | HTMLImageElement
  generatedImg: HTMLImageElement
  masks: Pick<DualLayerMasks, 'coreCanvas' | 'ringCanvas' | 'finalEditableMaskCanvas'>
  width: number
  height: number
}

export type SplitWhiteboxResult = {
  subjectCanvas: HTMLCanvasElement
  shadowCanvas: HTMLCanvasElement
}

export type CompositeLiveCandidateArgs = {
  width: number
  height: number
  primaryUrl: string
  secondaryUrl?: string | null
  scheme: 'c1' | 'c2' | 'blend'
  finalEditableMaskCanvas: HTMLCanvasElement
  blendMaskCanvas: HTMLCanvasElement | null
}

// 1200×800 基准坐标系下的人物面部五官硬锁区与前景长枪杆切边几何（精校至实拍原片像素）
const FACE_LOCK_BASE = { cx: 408, cy: 206, rx: 46, ry: 56 } as const
const SPEAR_LOCK_BASE = { x1: 422, y1: 688, x2: 734, y2: 168, width: 32 } as const

const imageCache = new Map<string, Promise<HTMLImageElement>>()
const selectionCanvasCache = new WeakMap<Selection, { width: number; height: number; canvas: HTMLCanvasElement }>()
const contourImageCache = new Map<string, HTMLImageElement>()
const overlayRenderGen = new WeakMap<HTMLCanvasElement, number>()

let cachedSandPatternCanvas: HTMLCanvasElement | null = null
let cachedHoldoutPatternCanvas: HTMLCanvasElement | null = null

function createCanvas(width: number, height: number): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = Math.max(1, Math.round(width))
  c.height = Math.max(1, Math.round(height))
  return c
}

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / Math.max(1e-6, edge1 - edge0))
  return t * t * (3 - 2 * t)
}

export function loadDemoImage(src: string): Promise<HTMLImageElement> {
  const cached = imageCache.get(src)
  if (cached) return cached
  const p = new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image()
    if (!src.startsWith('data:') && !src.startsWith('blob:')) {
      img.crossOrigin = 'anonymous'
    }
    img.onload = () => resolve(img)
    img.onerror = () => {
      imageCache.delete(src)
      reject(new Error(`加载演示素材失败：${src}`))
    }
    img.src = src
  })
  imageCache.set(src, p)
  return p
}

export function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob)
      else reject(new Error('无法编码合成图层像素'))
    }, 'image/png')
  })
}

export function rightEmptyZonePolygon(width: number, height: number): { x: number; y: number }[] {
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

function drawRightFallbackZone(ctx: CanvasRenderingContext2D, width: number, height: number) {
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

function rasterizeSelection(selection: Selection, width: number, height: number): HTMLCanvasElement {
  const cached = selectionCanvasCache.get(selection)
  if (cached && cached.width === width && cached.height === height) {
    return cached.canvas
  }
  const canvas = createCanvas(width, height)
  const ctx = canvas.getContext('2d')!
  const imgData = ctx.createImageData(width, height)
  const d = imgData.data
  const scaleX = selection.width / width
  const scaleY = selection.height / height
  const exactSize = selection.width === width && selection.height === height

  for (let y = 0; y < height; y++) {
    const sy = exactSize ? y : Math.min(selection.height - 1, Math.floor(y * scaleY))
    for (let x = 0; x < width; x++) {
      const sx = exactSize ? x : Math.min(selection.width - 1, Math.floor(x * scaleX))
      const cov = coverageAt(selection, sx, sy)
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
  selectionCanvasCache.set(selection, { width, height, canvas })
  return canvas
}

function detectFaceConflict(selection: Selection | null, width: number, height: number): boolean {
  if (!selection || selection.max <= 0) return false
  const sx = width / 1200
  const sy = height / 800
  const cx = FACE_LOCK_BASE.cx * sx
  const cy = FACE_LOCK_BASE.cy * sy
  const rx = FACE_LOCK_BASE.rx * sx
  const ry = FACE_LOCK_BASE.ry * sy
  const x0 = Math.max(0, Math.floor(cx - rx))
  const x1 = Math.min(width - 1, Math.ceil(cx + rx))
  const y0 = Math.max(0, Math.floor(cy - ry))
  const y1 = Math.min(height - 1, Math.ceil(cy + ry))
  const scaleX = selection.width / width
  const scaleY = selection.height / height

  let hitCount = 0
  for (let y = y0; y <= y1; y += 2) {
    const dy = (y - cy) / ry
    const dy2 = dy * dy
    if (dy2 > 1) continue
    const selY = Math.min(selection.height - 1, Math.floor(y * scaleY))
    for (let x = x0; x <= x1; x += 2) {
      const dx = (x - cx) / rx
      if (dx * dx + dy2 > 1) continue
      const selX = Math.min(selection.width - 1, Math.floor(x * scaleX))
      if (coverageAt(selection, selX, selY) >= 24) {
        hitCount++
        if (hitCount >= 6) return true
      }
    }
  }
  return false
}

function buildHoldoutCanvas(
  width: number,
  height: number,
  protectSpear: boolean,
  protectFace: boolean,
): HTMLCanvasElement {
  const holdout = createCanvas(width, height)
  if (!protectSpear && !protectFace) return holdout
  const ctx = holdout.getContext('2d')!
  const sx = width / 1200
  const sy = height / 800
  const sMin = Math.min(sx, sy)

  ctx.fillStyle = '#ffffff'
  ctx.strokeStyle = '#ffffff'

  if (protectSpear) {
    ctx.save()
    ctx.lineCap = 'round'
    ctx.lineWidth = SPEAR_LOCK_BASE.width * sMin
    ctx.beginPath()
    ctx.moveTo(SPEAR_LOCK_BASE.x1 * sx, SPEAR_LOCK_BASE.y1 * sy)
    ctx.lineTo(SPEAR_LOCK_BASE.x2 * sx, SPEAR_LOCK_BASE.y2 * sy)
    ctx.stroke()
    ctx.restore()
  }

  if (protectFace) {
    ctx.beginPath()
    ctx.ellipse(
      FACE_LOCK_BASE.cx * sx,
      FACE_LOCK_BASE.cy * sy,
      FACE_LOCK_BASE.rx * sx,
      FACE_LOCK_BASE.ry * sy,
      0,
      0,
      Math.PI * 2,
    )
    ctx.fill()
  }

  return holdout
}

/**
 * 1D 平方欧氏距离变换（Felzenszwalb & Huttenlocher, O(N)），
 * 支撑 0–160px 融合外环在 60fps 滑杆拖动下实时各向同性平滑外扩。
 */
const EDT_INF = 1e12

function edt1d(
  f: Float64Array,
  d: Float64Array,
  v: Int32Array,
  z: Float64Array,
  n: number,
) {
  let k = 0
  v[0] = 0
  z[0] = -Infinity
  z[1] = Infinity

  for (let q = 1; q < n; q++) {
    let s = (f[q]! + q * q - (f[v[k]!]! + v[k]! * v[k]!)) / (2 * q - 2 * v[k]!)
    while (k > 0 && s <= z[k]!) {
      k--
      s = (f[q]! + q * q - (f[v[k]!]! + v[k]! * v[k]!)) / (2 * q - 2 * v[k]!)
    }
    k++
    v[k] = q
    z[k] = s
    z[k + 1] = Infinity
  }

  k = 0
  for (let q = 0; q < n; q++) {
    while (z[k + 1]! < q) k++
    const dx = q - v[k]!
    d[q] = dx * dx + f[v[k]!]!
  }
}

function buildDilatedEnvelopeCanvas(
  rawCore: HTMLCanvasElement,
  width: number,
  height: number,
  ringWidthPx: number,
): HTMLCanvasElement {
  const clampedRing = Math.max(0, Math.min(200, ringWidthPx))
  const out = createCanvas(width, height)
  if (clampedRing <= 0.5) return out

  // 在 1/4 分辨率上执行精确 2D 欧氏距离变换，总耗时 < 2ms
  const scale = width > 480 ? 4 : 2
  const sw = Math.max(2, Math.round(width / scale))
  const sh = Math.max(2, Math.round(height / scale))

  const small = createCanvas(sw, sh)
  const sctx = small.getContext('2d', { willReadFrequently: true })!
  sctx.imageSmoothingEnabled = true
  sctx.drawImage(rawCore, 0, 0, sw, sh)
  const src = sctx.getImageData(0, 0, sw, sh).data

  const maxDim = Math.max(sw, sh)
  const grid = new Float64Array(sw * sh)
  let hasAny = false
  for (let i = 0; i < sw * sh; i++) {
    if (src[i * 4 + 3]! >= 36) {
      grid[i] = 0
      hasAny = true
    } else {
      grid[i] = EDT_INF
    }
  }
  if (!hasAny) return out

  const f = new Float64Array(maxDim)
  const d = new Float64Array(maxDim)
  const v = new Int32Array(maxDim)
  const z = new Float64Array(maxDim + 1)

  // 列变换
  for (let x = 0; x < sw; x++) {
    for (let y = 0; y < sh; y++) f[y] = grid[y * sw + x]!
    edt1d(f, d, v, z, sh)
    for (let y = 0; y < sh; y++) grid[y * sw + x] = d[y]!
  }
  // 行变换
  for (let y = 0; y < sh; y++) {
    const rowOff = y * sw
    for (let x = 0; x < sw; x++) f[x] = grid[rowOff + x]!
    edt1d(f, d, v, z, sw)
    for (let x = 0; x < sw; x++) grid[rowOff + x] = d[x]!
  }

  const ringSmall = clampedRing / scale
  const ringSq = ringSmall * ringSmall
  const envImg = sctx.createImageData(sw, sh)
  const ed = envImg.data

  for (let i = 0; i < sw * sh; i++) {
    const distSq = grid[i]!
    if (distSq >= ringSq) continue
    const dist = Math.sqrt(distSq)
    // 余弦平滑衰减：贴近核心区保持满权重无缝衔接，外缘平滑归零
    const t = dist / ringSmall
    const alpha = Math.round(255 * 0.5 * (1 + Math.cos(Math.PI * t)))
    if (alpha > 0) {
      const idx = i * 4
      ed[idx] = 255
      ed[idx + 1] = 255
      ed[idx + 2] = 255
      ed[idx + 3] = alpha
    }
  }
  sctx.putImageData(envImg, 0, 0)

  const octx = out.getContext('2d')!
  octx.imageSmoothingEnabled = true
  octx.imageSmoothingQuality = 'high'
  octx.drawImage(small, 0, 0, width, height)
  return out
}

export function buildDualLayerMasks(args: BuildDualLayerMasksArgs): DualLayerMasks {
  const { width, height, selection, structureSilhouette, ringWidthPx, protectSpear, protectFace, fullFrameIfEmpty } = args
  const hasSelection = Boolean(selection && selection.max > 0)
  const hasSilhouette = Boolean(structureSilhouette && structureSilhouette.width > 0 && structureSilhouette.height > 0)

  // 1. 原始核心植入区（支持 3D 通道 A 投影轮廓与真实 2D 选区单独使用或合并；自由模式无选区时支持整图直出）
  const rawCore = createCanvas(width, height)
  const rctx = rawCore.getContext('2d', { willReadFrequently: true })!
  if (hasSelection && selection) {
    const selCanvas = rasterizeSelection(selection, width, height)
    rctx.drawImage(selCanvas, 0, 0, width, height)
  }
  if (hasSilhouette && structureSilhouette) {
    // 归一化为纯白 Alpha，与选区无缝合并
    const silNorm = createCanvas(width, height)
    const snctx = silNorm.getContext('2d')!
    snctx.drawImage(structureSilhouette, 0, 0, width, height)
    snctx.globalCompositeOperation = 'source-in'
    snctx.fillStyle = '#ffffff'
    snctx.fillRect(0, 0, width, height)
    rctx.drawImage(silNorm, 0, 0)
  }
  if (!hasSelection && !hasSilhouette) {
    if (fullFrameIfEmpty) {
      rctx.fillStyle = '#ffffff'
      rctx.fillRect(0, 0, width, height)
    } else {
      drawRightFallbackZone(rctx, width, height)
    }
  }

  // 2. 前景长枪杆 + 人物五官硬锁区与面部冲突检测（仅开启面部保护时检测，绝不误锁自由创作者照片）
  const faceConflict = protectFace ? detectFaceConflict(selection, width, height) : false
  const holdoutCanvas = buildHoldoutCanvas(width, height, protectSpear, protectFace)

  // 3. 按 ringWidthPx（0–160px）计算平滑外扩融合外环，扣除核心区并严格裁去硬锁区
  const clampedRing = Math.max(0, Math.min(160, ringWidthPx))
  const envelopeCanvas = buildDilatedEnvelopeCanvas(rawCore, width, height, clampedRing)

  const ringCanvas = createCanvas(width, height)
  if (clampedRing > 0.5) {
    const ringCtx = ringCanvas.getContext('2d', { willReadFrequently: true })!
    ringCtx.drawImage(envelopeCanvas, 0, 0)
    ringCtx.globalCompositeOperation = 'destination-out'
    ringCtx.drawImage(rawCore, 0, 0)
    if (protectSpear || protectFace) {
      ringCtx.drawImage(holdoutCanvas, 0, 0)
    }
    ringCtx.globalCompositeOperation = 'source-over'
  }

  // 4. 裁去硬锁区后的核心区
  const coreCanvas = createCanvas(width, height)
  const coreCtx = coreCanvas.getContext('2d', { willReadFrequently: true })!
  coreCtx.drawImage(rawCore, 0, 0)
  if (protectSpear || protectFace) {
    coreCtx.globalCompositeOperation = 'destination-out'
    coreCtx.drawImage(holdoutCanvas, 0, 0)
    coreCtx.globalCompositeOperation = 'source-over'
  }

  // 5. 最终可改蒙版：core + feathered ring - holdout（非可改区与硬锁区严格 100% 透明）
  const finalEditableMaskCanvas = createCanvas(width, height)
  const fctx = finalEditableMaskCanvas.getContext('2d', { willReadFrequently: true })!
  if (clampedRing > 0.5) {
    fctx.drawImage(envelopeCanvas, 0, 0)
  }
  fctx.drawImage(rawCore, 0, 0)
  if (protectSpear || protectFace) {
    fctx.globalCompositeOperation = 'destination-out'
    fctx.drawImage(holdoutCanvas, 0, 0)
    fctx.globalCompositeOperation = 'source-over'
  }

  return {
    coreCanvas,
    ringCanvas,
    holdoutCanvas,
    finalEditableMaskCanvas,
    faceConflict,
  }
}

function getWarmSandHatchCanvas(): HTMLCanvasElement {
  if (cachedSandPatternCanvas) return cachedSandPatternCanvas
  const tile = createCanvas(14, 14)
  const ctx = tile.getContext('2d')!
  ctx.fillStyle = 'rgba(215, 191, 152, 0.14)'
  ctx.fillRect(0, 0, 14, 14)
  ctx.strokeStyle = 'rgba(215, 191, 152, 0.36)'
  ctx.lineWidth = 1.4
  ctx.beginPath()
  ctx.moveTo(-4, 14)
  ctx.lineTo(14, -4)
  ctx.moveTo(4, 20)
  ctx.lineTo(20, 4)
  ctx.stroke()
  cachedSandPatternCanvas = tile
  return tile
}

function getHoldoutHatchCanvas(): HTMLCanvasElement {
  if (cachedHoldoutPatternCanvas) return cachedHoldoutPatternCanvas
  const tile = createCanvas(12, 12)
  const ctx = tile.getContext('2d')!
  ctx.fillStyle = 'rgba(239, 122, 112, 0.18)'
  ctx.fillRect(0, 0, 12, 12)
  ctx.strokeStyle = 'rgba(239, 122, 112, 0.54)'
  ctx.lineWidth = 1.5
  ctx.beginPath()
  ctx.moveTo(-2, -2)
  ctx.lineTo(14, 14)
  ctx.moveTo(-8, 4)
  ctx.lineTo(8, 20)
  ctx.moveTo(4, -8)
  ctx.lineTo(20, 8)
  ctx.stroke()
  cachedHoldoutPatternCanvas = tile
  return tile
}

/**
 * 从单通道 Alpha 蒙版提取边界描边（支持实线或虚线样式），无需重建矢量路径。
 */
function buildMaskEdgeCanvas(
  maskCanvas: HTMLCanvasElement,
  rgba: readonly [number, number, number, number],
  opts: { threshold: number; thickness: number; dashed?: boolean },
): HTMLCanvasElement {
  const w = maskCanvas.width
  const h = maskCanvas.height
  const out = createCanvas(w, h)
  const srcCtx = maskCanvas.getContext('2d', { willReadFrequently: true })!
  const src = srcCtx.getImageData(0, 0, w, h).data
  const octx = out.getContext('2d', { willReadFrequently: true })!
  const dstImg = octx.createImageData(w, h)
  const dst = dstImg.data

  const { threshold, thickness, dashed } = opts
  const [r, g, b, a] = rgba
  const step = Math.max(1, thickness)

  for (let y = step; y < h - step; y++) {
    const rowOff = y * w
    for (let x = step; x < w - step; x++) {
      const idx = (rowOff + x) * 4
      if (src[idx + 3]! < threshold) continue
      const isEdge =
        src[((y - step) * w + x) * 4 + 3]! < threshold ||
        src[((y + step) * w + x) * 4 + 3]! < threshold ||
        src[(rowOff + (x - step)) * 4 + 3]! < threshold ||
        src[(rowOff + (x + step)) * 4 + 3]! < threshold
      if (!isEdge) continue
      if (dashed && (((x + y) >> 3) & 1) === 1) continue
      dst[idx] = r
      dst[idx + 1] = g
      dst[idx + 2] = b
      dst[idx + 3] = a
    }
  }
  octx.putImageData(dstImg, 0, 0)
  return out
}

function drawMaskedLayer(
  targetCtx: CanvasRenderingContext2D,
  width: number,
  height: number,
  maskCanvas: HTMLCanvasElement,
  fill: string | CanvasPattern,
) {
  const tmp = createCanvas(width, height)
  const tctx = tmp.getContext('2d')!
  tctx.drawImage(maskCanvas, 0, 0, width, height)
  tctx.globalCompositeOperation = 'source-in'
  tctx.fillStyle = fill
  tctx.fillRect(0, 0, width, height)
  targetCtx.drawImage(tmp, 0, 0)
}

function drawDualMaskOverlaySync(
  canvas: HTMLCanvasElement,
  masks: DualLayerMasks,
  opts: DualMaskOverlayOptions,
  contourImg: HTMLImageElement | null,
) {
  const w = canvas.width
  const h = canvas.height
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.clearRect(0, 0, w, h)

  if (opts.showOverlay) {
    // 1. 融合外环：暖沙色斜纹 + 克制虚边
    const sandPat = ctx.createPattern(getWarmSandHatchCanvas(), 'repeat')
    if (sandPat) {
      drawMaskedLayer(ctx, w, h, masks.ringCanvas, sandPat)
    }
    const ringEdge = buildMaskEdgeCanvas(masks.ringCanvas, [215, 191, 152, 165], {
      threshold: 24,
      thickness: 2,
      dashed: true,
    })
    ctx.drawImage(ringEdge, 0, 0, w, h)

    // 2. 核心植入区：冷青色半透明 + 清晰虚边
    drawMaskedLayer(ctx, w, h, masks.coreCanvas, 'rgba(104, 200, 232, 0.21)')
    const coreEdge = buildMaskEdgeCanvas(masks.coreCanvas, [118, 220, 252, 232], {
      threshold: 96,
      thickness: 2,
      dashed: true,
    })
    ctx.drawImage(coreEdge, 0, 0, w, h)
  }

  // 3. 前景 Holdout 切边与面部硬锁：开启叠色或触发面部硬拦截时显眼渲染
  if (opts.showOverlay || masks.faceConflict) {
    const holdoutPat = ctx.createPattern(getHoldoutHatchCanvas(), 'repeat')
    if (holdoutPat) {
      drawMaskedLayer(ctx, w, h, masks.holdoutCanvas, holdoutPat)
    }
    const holdoutEdge = buildMaskEdgeCanvas(
      masks.holdoutCanvas,
      masks.faceConflict ? [244, 114, 104, 250] : [239, 122, 112, 215],
      {
        threshold: 96,
        thickness: masks.faceConflict ? 3 : 2,
        dashed: false,
      },
    )
    ctx.drawImage(holdoutEdge, 0, 0, w, h)

    if (masks.faceConflict) {
      const sx = w / 1200
      const sy = h / 800
      const cx = FACE_LOCK_BASE.cx * sx
      const topY = Math.max(22, (FACE_LOCK_BASE.cy - FACE_LOCK_BASE.ry) * sy - 16)
      const label = '五官硬锁 · 已扣除'
      ctx.save()
      ctx.font = `600 ${Math.max(12, Math.round(13 * Math.min(sx, sy)))}px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif`
      const tw = ctx.measureText(label).width
      const padX = 10
      const pillW = tw + padX * 2
      const pillH = Math.max(22, Math.round(24 * Math.min(sx, sy)))
      const pillX = Math.max(8, Math.min(w - pillW - 8, cx - pillW / 2))
      const pillY = Math.max(8, topY - pillH / 2)

      ctx.fillStyle = '#1b1516'
      ctx.strokeStyle = 'rgba(239, 122, 112, 0.82)'
      ctx.lineWidth = 1.5
      ctx.beginPath()
      ctx.roundRect(pillX, pillY, pillW, pillH, 6)
      ctx.fill()
      ctx.stroke()

      ctx.fillStyle = '#f6b3ad'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(label, pillX + pillW / 2, pillY + pillH / 2 + 0.5)
      ctx.restore()
    }
  }

  // 4. 3D 通道 A 轮廓核验线（可用于 compose 预览及 review 对齐核验）
  if (opts.showContour && contourImg) {
    ctx.save()
    ctx.globalAlpha = 0.92
    ctx.drawImage(contourImg, 0, 0, w, h)
    ctx.restore()
  }
}

export function renderDualMaskOverlayCanvas(
  canvas: HTMLCanvasElement,
  masks: DualLayerMasks,
  opts: DualMaskOverlayOptions,
): void {
  const gen = (overlayRenderGen.get(canvas) ?? 0) + 1
  overlayRenderGen.set(canvas, gen)

  const contourUrl = opts.showContour ? opts.contourDataUrl ?? null : null
  const cachedContour = contourUrl ? contourImageCache.get(contourUrl) ?? null : null

  drawDualMaskOverlaySync(canvas, masks, opts, cachedContour)

  if (contourUrl && !cachedContour) {
    void loadDemoImage(contourUrl)
      .then((img) => {
        contourImageCache.set(contourUrl, img)
        if (overlayRenderGen.get(canvas) === gen) {
          drawDualMaskOverlaySync(canvas, masks, opts, img)
        }
      })
      .catch(() => {
        // 轮廓图加载失败时保持已渲染的双层蒙版不变
      })
  }
}

/**
 * 合成「原图 + 醒目青色可改区域轮廓 + 红区禁改提示」引导图，
 * 供真实 RunningHub NB3 模型精准理解局部植入边界与人物硬锁边界。
 */
export function renderAnnotatedGuideDataUrl(
  baseImage: HTMLImageElement | HTMLCanvasElement,
  masks: DualLayerMasks,
): string {
  const w = masks.coreCanvas.width
  const h = masks.coreCanvas.height
  const out = createCanvas(w, h)
  const ctx = out.getContext('2d')!

  ctx.drawImage(baseImage, 0, 0, w, h)

  // 可改核心区：淡青提示 + 醒目青色实线外框
  drawMaskedLayer(ctx, w, h, masks.coreCanvas, 'rgba(0, 224, 255, 0.13)')
  const coreBorder = buildMaskEdgeCanvas(masks.coreCanvas, [0, 232, 255, 245], {
    threshold: 96,
    thickness: 3,
    dashed: false,
  })
  ctx.drawImage(coreBorder, 0, 0)

  // 融合外环外边界：柔和暖金虚线提示光影自然过渡范围
  const outerBorder = buildMaskEdgeCanvas(masks.finalEditableMaskCanvas, [242, 206, 134, 175], {
    threshold: 28,
    thickness: 2,
    dashed: true,
  })
  ctx.drawImage(outerBorder, 0, 0)

  // 前景长枪与人物五官禁改区：红斜线 Holdout + 暗红警示轮廓（匹配 NB3 桥接引导语义）
  const holdoutPat = ctx.createPattern(getHoldoutHatchCanvas(), 'repeat')
  if (holdoutPat) {
    drawMaskedLayer(ctx, w, h, masks.holdoutCanvas, holdoutPat)
  } else {
    drawMaskedLayer(ctx, w, h, masks.holdoutCanvas, 'rgba(255, 68, 68, 0.14)')
  }
  const lockBorder = buildMaskEdgeCanvas(masks.holdoutCanvas, [255, 78, 74, 235], {
    threshold: 96,
    thickness: 2,
    dashed: false,
  })
  ctx.drawImage(lockBorder, 0, 0)

  return out.toDataURL('image/jpeg', 0.92)
}

/**
 * 导出白 = 可改、黑 = 硬锁的标准黑白硬蒙版 PNG Data URL。
 */
export function renderMaskBinaryDataUrl(finalEditableMaskCanvas: HTMLCanvasElement): string {
  const w = finalEditableMaskCanvas.width
  const h = finalEditableMaskCanvas.height
  const srcCtx = finalEditableMaskCanvas.getContext('2d', { willReadFrequently: true })!
  const src = srcCtx.getImageData(0, 0, w, h).data

  const out = createCanvas(w, h)
  const octx = out.getContext('2d', { willReadFrequently: true })!
  const dstImg = octx.createImageData(w, h)
  const dst = dstImg.data

  for (let i = 0; i < w * h; i++) {
    const idx = i * 4
    const editable = src[idx + 3]! >= 24
    const v = editable ? 255 : 0
    dst[idx] = v
    dst[idx + 1] = v
    dst[idx + 2] = v
    dst[idx + 3] = 255
  }
  octx.putImageData(dstImg, 0, 0)
  return out.toDataURL('image/png')
}

function blurSingleChannelAlpha(
  alphaValues: Uint8ClampedArray,
  width: number,
  height: number,
  downscale: number,
): Uint8ClampedArray {
  const raw = createCanvas(width, height)
  const rctx = raw.getContext('2d')!
  const img = rctx.createImageData(width, height)
  const d = img.data
  for (let i = 0; i < width * height; i++) {
    const a = alphaValues[i]!
    if (a > 0) {
      const idx = i * 4
      d[idx] = 255
      d[idx + 1] = 255
      d[idx + 2] = 255
      d[idx + 3] = a
    }
  }
  rctx.putImageData(img, 0, 0)

  const sw = Math.max(4, Math.round(width / downscale))
  const sh = Math.max(4, Math.round(height / downscale))
  const small = createCanvas(sw, sh)
  const sctx = small.getContext('2d', { willReadFrequently: true })!
  sctx.imageSmoothingEnabled = true
  sctx.imageSmoothingQuality = 'high'
  sctx.drawImage(raw, 0, 0, sw, sh)

  const out = createCanvas(width, height)
  const octx = out.getContext('2d', { willReadFrequently: true })!
  octx.imageSmoothingEnabled = true
  octx.imageSmoothingQuality = 'high'
  octx.drawImage(small, 0, 0, width, height)
  const blurred = octx.getImageData(0, 0, width, height).data
  const res = new Uint8ClampedArray(width * height)
  for (let i = 0; i < width * height; i++) {
    res[i] = blurred[i * 4 + 3]!
  }
  return res
}

function getLowFreqImageData(
  source: HTMLCanvasElement | HTMLImageElement,
  width: number,
  height: number,
  downscale: number,
): Uint8ClampedArray {
  const sw = Math.max(8, Math.round(width / downscale))
  const sh = Math.max(8, Math.round(height / downscale))
  const small = createCanvas(sw, sh)
  const sctx = small.getContext('2d', { willReadFrequently: true })!
  sctx.imageSmoothingEnabled = true
  sctx.imageSmoothingQuality = 'high'
  sctx.drawImage(source, 0, 0, sw, sh)

  const full = createCanvas(width, height)
  const fctx = full.getContext('2d', { willReadFrequently: true })!
  fctx.imageSmoothingEnabled = true
  fctx.imageSmoothingQuality = 'high'
  fctx.drawImage(small, 0, 0, width, height)
  return fctx.getImageData(0, 0, width, height).data
}

/**
 * 诚实白盒两层拆分：
 * - subjectCanvas（AI 主体层）：提取核心区与强色彩/结构差分像素，边缘平滑羽化，输出独立透明 RGBA 图层；
 * - shadowCanvas（估计地面反光与接触影）：在融合外环及底部接触带计算低频明度比值，提取压暗阴影与柔和反光，
 *   让创作者在真实 LayerDock 中独立开关或调节阴影透明度。
 */
export function splitWhiteboxSubjectAndShadow(args: SplitWhiteboxArgs): SplitWhiteboxResult {
  const { baseCanvas, generatedImg, masks, width, height } = args

  const baseBuf = createCanvas(width, height)
  const bctx = baseBuf.getContext('2d', { willReadFrequently: true })!
  bctx.drawImage(baseCanvas, 0, 0, width, height)
  const baseData = bctx.getImageData(0, 0, width, height).data

  const genBuf = createCanvas(width, height)
  const gctx = genBuf.getContext('2d', { willReadFrequently: true })!
  gctx.drawImage(generatedImg, 0, 0, width, height)
  const genData = gctx.getImageData(0, 0, width, height).data

  const baseLow = getLowFreqImageData(baseBuf, width, height, 10)
  const genLow = getLowFreqImageData(genBuf, width, height, 10)

  const coreData = masks.coreCanvas.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, width, height).data
  const ringData = masks.ringCanvas.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, width, height).data
  const finalData = masks.finalEditableMaskCanvas.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, width, height).data

  const pixelCount = width * height
  const rawSubjectAlpha = new Uint8ClampedArray(pixelCount)
  const rawShadowDensity = new Float32Array(pixelCount)
  const rawBounceStrength = new Float32Array(pixelCount)

  for (let y = 0; y < height; y++) {
    // 底部 48% 区域视为地面接触带，允许在核心区内也分离出纯粹的地面接触影
    const floorZone = smoothstep(0.5, 0.72, y / Math.max(1, height - 1))
    const rowOff = y * width

    for (let x = 0; x < width; x++) {
      const i = rowOff + x
      const idx = i * 4
      const finalA = finalData[idx + 3]! / 255
      if (finalA <= 0.004) continue

      const coreA = coreData[idx + 3]! / 255
      const ringA = ringData[idx + 3]! / 255

      const rb = baseData[idx]! / 255
      const gb = baseData[idx + 1]! / 255
      const bb = baseData[idx + 2]! / 255
      const rg = genData[idx]! / 255
      const gg = genData[idx + 1]! / 255
      const bg = genData[idx + 2]! / 255

      const lb = 0.2126 * rb + 0.7152 * gb + 0.0722 * bb
      const lg = 0.2126 * rg + 0.7152 * gg + 0.0722 * bg

      const lbLow =
        0.2126 * (baseLow[idx]! / 255) +
        0.7152 * (baseLow[idx + 1]! / 255) +
        0.0722 * (baseLow[idx + 2]! / 255)
      const lgLow =
        0.2126 * (genLow[idx]! / 255) +
        0.7152 * (genLow[idx + 1]! / 255) +
        0.0722 * (genLow[idx + 2]! / 255)

      const ratioRaw = (lg + 0.035) / (lb + 0.035)
      const ratioLow = (lgLow + 0.035) / (lbLow + 0.035)
      const ratio = 0.62 * ratioLow + 0.38 * ratioRaw

      // 扣除纯明度压暗后的色度/结构残差：纯阴影像素的残差极低，真实物体像素的残差显著
      const scaleDark = Math.min(1, ratioRaw)
      const nr = rg - rb * scaleDark
      const ng = gg - gb * scaleDark
      const nb = bg - bb * scaleDark
      const nonShadowDiff = Math.sqrt(nr * nr + ng * ng + nb * nb) / 1.732
      const fullColorDiff =
        Math.sqrt((rg - rb) * (rg - rb) + (gg - gb) * (gg - gb) + (bg - bb) * (bg - bb)) / 1.732

      const chromaScore = smoothstep(0.065, 0.19, nonShadowDiff)
      const brightScore = smoothstep(0.055, 0.16, lg - lb)
      const upperStructScore = (1 - floorZone) * smoothstep(0.055, 0.15, fullColorDiff)
      const fgLikelihood = Math.max(chromaScore, brightScore, upperStructScore)

      // 核心区优先保留主体结构，外环仅在强前景溢出时吸收
      const regionWeight = Math.min(1, coreA + ringA * 0.7 * smoothstep(0.18, 0.36, nonShadowDiff))
      const subj = clamp01(fgLikelihood * regionWeight * finalA)
      rawSubjectAlpha[i] = Math.round(subj * 255)

      // 阴影与地面反光归属：融合外环全区 + 核心区底部接触带中的非主体区
      const shadowZoneWeight = Math.min(1, ringA + coreA * floorZone) * (1 - subj * 0.85) * finalA
      if (shadowZoneWeight > 0.01) {
        if (ratio < 0.96) {
          const darken = clamp01((1 - ratio) * 1.18)
          rawShadowDensity[i] = darken * shadowZoneWeight
        } else if (lg > lb + 0.035) {
          // 亮部地面冷暖反光柔和保留
          const lift = clamp01((lg - lb) * 1.45)
          rawBounceStrength[i] = lift * shadowZoneWeight * 0.45
        }
      }
    }
  }

  // 对主体 Alpha 做轻微羽化平滑，避免锯齿与孤立噪点
  const smoothSubjectAlpha = blurSingleChannelAlpha(rawSubjectAlpha, width, height, 3)

  const subjectCanvas = createCanvas(width, height)
  const sctx = subjectCanvas.getContext('2d')!
  const subjImg = sctx.createImageData(width, height)
  const sd = subjImg.data

  const shadowCanvas = createCanvas(width, height)
  const shctx = shadowCanvas.getContext('2d')!
  const shImg = shctx.createImageData(width, height)
  const shd = shImg.data

  for (let i = 0; i < pixelCount; i++) {
    const idx = i * 4
    const finalA = finalData[idx + 3]! / 255
    if (finalA <= 0.004) continue

    // 结合原始与平滑 Alpha，既保锐利细节又消边界噪点，并严格锁在 finalEditableMask 内
    const blendedSubj = Math.min(
      finalA,
      clamp01((rawSubjectAlpha[i]! * 0.55 + smoothSubjectAlpha[i]! * 0.45) / 255),
    )
    const subjByte = Math.round(blendedSubj * 255)
    if (subjByte > 2) {
      sd[idx] = genData[idx]!
      sd[idx + 1] = genData[idx + 1]!
      sd[idx + 2] = genData[idx + 2]!
      sd[idx + 3] = subjByte
    }

    const dark = rawShadowDensity[i]!
    const bounce = rawBounceStrength[i]!
    if (dark > 0.015) {
      // 中性略冷的暗房阴影灰度（在 multiply 正片叠底与 normal 下均自然无白边）
      const alphaByte = Math.round(clamp01(dark * 0.92) * 255)
      if (alphaByte > 2) {
        shd[idx] = 16
        shd[idx + 1] = 20
        shd[idx + 2] = 28
        shd[idx + 3] = alphaByte
      }
    } else if (bounce > 0.015) {
      // 地面冷蓝/暖调漫反光柔和保留
      const alphaByte = Math.round(clamp01(bounce * 0.75) * 255)
      if (alphaByte > 2) {
        shd[idx] = genData[idx]!
        shd[idx + 1] = genData[idx + 1]!
        shd[idx + 2] = genData[idx + 2]!
        shd[idx + 3] = alphaByte
      }
    }
  }

  sctx.putImageData(subjImg, 0, 0)
  shctx.putImageData(shImg, 0, 0)

  // 对阴影层做一次轻微平滑并再次严格裁切到 finalEditableMaskCanvas，确保边缘柔顺且 0 越界
  const smoothShadow = createCanvas(width, height)
  const smCtx = smoothShadow.getContext('2d')!
  smCtx.save()
  smCtx.filter = 'blur(2.5px)'
  smCtx.drawImage(shadowCanvas, 0, 0)
  smCtx.restore()
  smCtx.globalCompositeOperation = 'destination-in'
  smCtx.drawImage(masks.finalEditableMaskCanvas, 0, 0, width, height)
  smCtx.globalCompositeOperation = 'source-over'

  return { subjectCanvas, shadowCanvas: smoothShadow }
}

/**
 * 通用候选实景合成：支持任意 URL（RunningHub NB3 实机返回图或本地回放演示图），
 * 经由 finalEditableMaskCanvas 像素级锁定裁切，确保选区外与前景长枪/五官 0 像素改动。
 */
export async function compositeLiveCandidate(
  args: CompositeLiveCandidateArgs,
): Promise<HTMLCanvasElement> {
  const { width, height, primaryUrl, secondaryUrl, scheme, finalEditableMaskCanvas, blendMaskCanvas } = args
  const out = createCanvas(width, height)
  const ctx = out.getContext('2d')!

  if (scheme === 'c1') {
    const img = await loadDemoImage(primaryUrl)
    ctx.drawImage(img, 0, 0, width, height)
  } else if (scheme === 'c2') {
    const img = await loadDemoImage(secondaryUrl || primaryUrl)
    ctx.drawImage(img, 0, 0, width, height)
  } else {
    const primaryImg = await loadDemoImage(primaryUrl)
    ctx.drawImage(primaryImg, 0, 0, width, height)
    if (secondaryUrl && blendMaskCanvas) {
      const secondaryImg = await loadDemoImage(secondaryUrl)
      const tmp = createCanvas(width, height)
      const tctx = tmp.getContext('2d')!
      tctx.drawImage(secondaryImg, 0, 0, width, height)
      tctx.globalCompositeOperation = 'destination-in'
      tctx.drawImage(blendMaskCanvas, 0, 0, width, height)
      ctx.drawImage(tmp, 0, 0)
    }
  }

  ctx.globalCompositeOperation = 'destination-in'
  ctx.drawImage(finalEditableMaskCanvas, 0, 0, width, height)
  ctx.globalCompositeOperation = 'source-over'
  return out
}

/**
 * 从 3D 通道 A 投影轮廓自动提取平滑外扩包围多边形（Andrew 单调链凸包），
 * 直接喂给真实 ImageEditor 的 executeSelection 生成真实蚁行线选区。
 */
export function silhouetteToLassoPolygon(
  silhouetteCanvas: HTMLCanvasElement,
): { x: number; y: number }[] {
  const w = silhouetteCanvas.width
  const h = silhouetteCanvas.height
  if (w <= 0 || h <= 0) return rightEmptyZonePolygon(1200, 800)

  const ctx = silhouetteCanvas.getContext('2d')
  if (!ctx) return rightEmptyZonePolygon(w, h)
  const data = ctx.getImageData(0, 0, w, h).data

  const step = Math.max(2, Math.round(Math.min(w, h) / 220))
  const points: { x: number; y: number }[] = []

  for (let y = 0; y < h; y += step) {
    let minX = -1
    let maxX = -1
    const rowOff = y * w
    for (let x = 0; x < w; x += step) {
      if (data[(rowOff + x) * 4 + 3]! >= 64) {
        if (minX === -1) minX = x
        maxX = x
      }
    }
    if (minX !== -1) {
      points.push({ x: minX, y })
      if (maxX !== minX) points.push({ x: maxX, y })
    }
  }

  if (points.length < 3) {
    return rightEmptyZonePolygon(w, h)
  }

  // Andrew's Monotone Chain 凸包（O(M log M)，零自交，兼容多物体分组轮廓）
  points.sort((a, b) => (a.x !== b.x ? a.x - b.x : a.y - b.y))
  const cross = (o: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x)

  const lower: { x: number; y: number }[] = []
  for (const p of points) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) {
      lower.pop()
    }
    lower.push(p)
  }
  const upper: { x: number; y: number }[] = []
  for (let i = points.length - 1; i >= 0; i--) {
    const p = points[i]!
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) {
      upper.pop()
    }
    upper.push(p)
  }
  lower.pop()
  upper.pop()
  const hull = lower.concat(upper)
  if (hull.length < 3) return rightEmptyZonePolygon(w, h)

  // 计算质心并沿法向温和外扩约 18px，为 NB3 留出干净的结构呼吸边
  let cx = 0
  let cy = 0
  for (const p of hull) {
    cx += p.x
    cy += p.y
  }
  cx /= hull.length
  cy /= hull.length

  const pad = Math.max(12, Math.round(Math.min(w, h) * 0.022))
  const expanded: { x: number; y: number }[] = []
  for (const p of hull) {
    const dx = p.x - cx
    const dy = p.y - cy
    const len = Math.hypot(dx, dy) || 1
    const nx = Math.max(4, Math.min(w - 4, Math.round(p.x + (dx / len) * pad)))
    const ny = Math.max(4, Math.min(h - 4, Math.round(p.y + (dy / len) * pad)))
    const prev = expanded[expanded.length - 1]
    if (!prev || Math.hypot(nx - prev.x, ny - prev.y) >= 8) {
      expanded.push({ x: nx, y: ny })
    }
  }

  return expanded.length >= 3 ? expanded : rightEmptyZonePolygon(w, h)
}

/* ---------- 兼容保留旧签名（基于新版双层蒙版内核） ---------- */

export function selectionToMaskCanvas(
  selection: Selection | null,
  width: number,
  height: number,
  protectSpear: boolean,
): HTMLCanvasElement {
  return buildDualLayerMasks({
    width,
    height,
    selection,
    structureSilhouette: null,
    ringWidthPx: 0,
    protectSpear,
    protectFace: protectSpear,
  }).finalEditableMaskCanvas
}

export async function renderCandidatePatchCanvas(args: {
  width: number
  height: number
  scheme: 'c1' | 'c2' | 'blend'
  selection: Selection | null
  protectSpear: boolean
  blendMaskCanvas: HTMLCanvasElement | null
}): Promise<HTMLCanvasElement> {
  const mask = selectionToMaskCanvas(args.selection, args.width, args.height, args.protectSpear)
  return compositeLiveCandidate({
    width: args.width,
    height: args.height,
    primaryUrl: '/cg-demo-assets/cand-1-street.jpg',
    secondaryUrl: '/cg-demo-assets/cand-2-beacon.jpg',
    scheme: args.scheme,
    finalEditableMaskCanvas: mask,
    blendMaskCanvas: args.blendMaskCanvas,
  })
}
