import type { Selection } from '../creative-image/state/selection.ts'
import { coverageAt } from '../creative-image/state/selection.ts'

/**
 * cg-composite P0 (M0-A) 合成数学内核：
 * - 双层语义蒙版（核心植入区 + 欧氏外扩融合外环 - 手绘保护区）
 * - 3D 通道 A 逐像素轮廓与 2D 选区使用相同坐标
 * - 真实 RunningHub NB3 引导图与黑白硬蒙版编码
 * - 诚实白盒两层拆分（AI 主体层 + 估计地面反光与接触影）
 * - 像素级严格锁定的候选合成（选区外与前景/面部 0 像素改动）
 */

export type DualLayerMasks = {
  coreCanvas: HTMLCanvasElement
  ringCanvas: HTMLCanvasElement
  holdoutCanvas: HTMLCanvasElement
  finalEditableMaskCanvas: HTMLCanvasElement
}

export type BuildDualLayerMasksArgs = {
  width: number
  height: number
  selection: Selection
  ringWidthPx: number
  holdout?: HTMLCanvasElement | null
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
      reject(new Error('素材加载失败，请检查图片'))
    }
    img.src = src
  })
  if (imageCache.size >= 8) imageCache.delete(imageCache.keys().next().value!)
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

export function rasterizeSelection(selection: Selection, width: number, height: number): HTMLCanvasElement {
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
  const { width, height, selection, ringWidthPx } = args
  const rawCore = rasterizeSelection(selection,width,height)
  const holdoutCanvas = createCanvas(width,height)
  if (args.holdout) holdoutCanvas.getContext('2d')!.drawImage(args.holdout,0,0,width,height)

  // 3. 按 ringWidthPx（0–160px）计算平滑外扩融合外环，扣除核心区并严格裁去硬锁区
  const clampedRing = Math.max(0, Math.min(160, ringWidthPx))
  const envelopeCanvas = buildDilatedEnvelopeCanvas(rawCore, width, height, clampedRing)

  const ringCanvas = createCanvas(width, height)
  if (clampedRing > 0.5) {
    const ringCtx = ringCanvas.getContext('2d', { willReadFrequently: true })!
    ringCtx.drawImage(envelopeCanvas, 0, 0)
    ringCtx.globalCompositeOperation = 'destination-out'
    ringCtx.drawImage(rawCore, 0, 0)
    if (args.holdout) {
      ringCtx.drawImage(holdoutCanvas, 0, 0)
    }
    ringCtx.globalCompositeOperation = 'source-over'
  }

  // 4. 裁去硬锁区后的核心区
  const coreCanvas = createCanvas(width, height)
  const coreCtx = coreCanvas.getContext('2d', { willReadFrequently: true })!
  coreCtx.drawImage(rawCore, 0, 0)
  if (args.holdout) {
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
  if (args.holdout) {
    fctx.globalCompositeOperation = 'destination-out'
    fctx.drawImage(holdoutCanvas, 0, 0)
    fctx.globalCompositeOperation = 'source-over'
  }

  return {
    coreCanvas,
    ringCanvas,
    holdoutCanvas,
    finalEditableMaskCanvas,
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

  // 独立绘制画幅保护区
  if (opts.showOverlay) {
    const holdoutPat = ctx.createPattern(getHoldoutHatchCanvas(), 'repeat')
    if (holdoutPat) {
      drawMaskedLayer(ctx, w, h, masks.holdoutCanvas, holdoutPat)
    }
    const holdoutEdge = buildMaskEdgeCanvas(
      masks.holdoutCanvas,
      [239, 122, 112, 215],
      {
        threshold: 96,
        thickness: 2,
        dashed: false,
      },
    )
    ctx.drawImage(holdoutEdge, 0, 0, w, h)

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
  let editablePixels = 0

  for (let i = 0; i < w * h; i++) {
    const idx = i * 4
    // Every black pixel must also be fully protected during local alpha compositing.
    const editable = src[idx + 3]! > 0
    if (editable) editablePixels++
    const v = editable ? 255 : 0
    dst[idx] = v
    dst[idx + 1] = v
    dst[idx + 2] = v
    dst[idx + 3] = 255
  }
  octx.putImageData(dstImg, 0, 0)
  if (!editablePixels) throw Error('生成蒙版内没有可改像素，请检查保护区或重新框选')
  if (editablePixels === w * h) throw Error('蒙版没有保护任何像素。请先圈选局部，或选中主体后点「保护选区，改其余」')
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
