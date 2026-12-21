import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { deflateSync, inflateSync } from 'node:zlib'

const prefix = '/__cg-demo/nb3'
const api = '/openapi/v2/'
const MiB = 1024 * 1024
const ratios = ['1:1', '3:2', '2:3', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9']
const wide = [...ratios, '1:4', '4:1', '1:8', '8:1']

type MaskKind = 'none' | 'bw' | 'alpha'
function model(
  id: string,
  label: string,
  endpointPath: string,
  limit: number,
  note: string,
  maskKind: MaskKind = 'none',
) {
  return {
    id,
    label,
    endpoint: api + endpointPath,
    supportsNativeMask: maskKind !== 'none',
    maskKind,
    note,
    limit,
  }
}
const models = [
  model(
    'nano-banana-3',
    'Nano Banana 3（官方稳定）',
    'google/nano-banana-3/edit',
    14,
    '原生黑白硬蒙版 maskUrl + 思考档 + SystemPrompt · 最多 14 图',
    'bw',
  ),
  model(
    'nano-banana-pro',
    'Nano Banana Pro',
    'rhart-image-n-pro-official/edit',
    10,
    '官方稳定版 · 视觉引导，最多 10 图',
    'none',
  ),
  model(
    'nano-banana-2.1-official',
    'Nano Banana 2.1 官方',
    'rhart-image-n-nb21-official/image-to-image',
    14,
    '视觉引导 · 支持 thinkingLevel，最多 14 图',
    'none',
  ),
  model(
    'gpt-image-2.6-sunburst',
    'GPT Image 2.6 · Sunburst',
    'rhart-image-g-2.6-official-token/sunburst/edit',
    16,
    '按 token 计费 · 原生 Alpha 蒙版，最多 16 图',
    'alpha',
  ),
]
type Model = typeof models[number]
type Input = {
  purpose?: 'subject-normal' | 'proxy-views'
  viewNotes?:string
  viewGuides?:Record<string,string>
  confirm?: boolean
  requestId?: string
  modelId?: string
  prompt: string
  aspectRatio?: string
  resolution?: '1k' | '2k'
  count?: 1 | 2
  baseImageDataUrl: string
  maskImageDataUrl?: string
  blank?: boolean
  overview?: { dataUrl: string, bounds: number[] }
  structure3D?: { clayDataUrl: string, depthDataUrl?: string, lightingDataUrl?: string, strictLock: boolean } | null
  references?: { name: string, dataUrl: string, intent: string }[]
  localCropHint?: boolean
}
type Candidate = {
  index: number
  status: 'queued' | 'running' | 'ready' | 'safety_rejected' | 'failed'
  imageUrl?: string
  durationMs?: number
  errorCode?: string
  errorMessage?: string
  billable?: boolean
}
type Job = {
  purpose?: Input['purpose']
  requestId?: string
  jobId: string
  modelId: string
  modelLabel: string
  endpoint: string
  status: 'uploading' | 'running' | 'done' | 'failed'
  message: string
  probeNote: string
  candidates: Candidate[]
}
type Photo = { bytes: Buffer, mime: string }
type Reply = {
  code?: number | string
  errorCode?: number | string
  errorMessage?: string
  msg?: string
  failedReason?: unknown
  data?: { download_url?: string }
  status?: string
  taskId?: string
  results?: { url?: string }[]
}

class BridgeError extends Error {
  code: string
  safety: boolean
  constructor(message: string, code = 'INVALID_INPUT', safety = false) {
    super(message)
    this.code = code
    this.safety = safety
  }
}

function credential(root: string) {
  const key = process.env.RUNNINGHUB_API_KEY?.trim()
  if (key) return key
  try {
    const match = readFileSync(join(root, '.env'), 'utf8')
      .match(/^\s*(?:export\s+)?RUNNINGHUB_API_KEY\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s#]+))/m)
    const envKey = (match?.[1] ?? match?.[2] ?? match?.[3] ?? '').trim()
    if (envKey) return envKey
  } catch {
    // fallback to local antigravity runninghub config
  }
  try {
    const cfg = JSON.parse(readFileSync(join(homedir(), '.gemini', 'config', 'runninghub.json'), 'utf8')) as {
      apiKey?: string
      api_key?: string
    }
    return (cfg.apiKey ?? cfg.api_key ?? '').trim()
  } catch {
    return ''
  }
}

const png = Buffer.from('89504e470d0a1a0a', 'hex')
function imageType(bytes: Buffer) {
  if (bytes.subarray(0, 8).equals(png)) return 'image/png'
  if (bytes.length >= 3 && bytes.readUInt16BE(0) === 0xffd8 && bytes[2] === 255) return 'image/jpeg'
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
  return ''
}

function decode(value: string): Photo {
  const match = typeof value === 'string' && /^data:image\/(png|jpeg|jpg);base64,/i.exec(value)
  if (!match) throw new BridgeError('请提供 PNG 或 JPEG 的 Base64 data URL')
  const encoded = value.slice(match[0].length)
  if (encoded.length > Math.ceil(8 * MiB / 3) * 4 || Buffer.byteLength(encoded, 'base64') > 8 * MiB)
    throw new BridgeError('单图超过 8 MiB，请先压缩或缩小尺寸', 'TOO_LARGE')
  const bytes = Buffer.from(encoded, 'base64')
  const mime = 'image/' + match[1].toLowerCase().replace('jpg', 'jpeg')
  if (bytes.length < 8 || imageType(bytes) !== mime || bytes.toString('base64') !== encoded)
    throw new BridgeError('图片格式或 Base64 数据错误')
  return { bytes, mime }
}

// Node 20 无内置 PNG 像素解码器。只处理画布常用的非交错 8 位灰度、RGB 和 RGBA。
function pngChunk(type: string, data: Buffer) {
  const out = Buffer.alloc(data.length + 12)
  out.writeUInt32BE(data.length)
  out.write(type, 4)
  data.copy(out, 8)
  let crc = -1
  for (const byte of out.subarray(4, -4)) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0)
  }
  out.writeUInt32BE((~crc) >>> 0, out.length - 4)
  return out
}

function paeth(a: number, b: number, c: number) {
  const x = Math.abs(b - c), y = Math.abs(a - c), z = Math.abs(a + b - c - c)
  return x <= y && x <= z ? a : y <= z ? b : c
}

function alphaMask(mask: Photo, base: Photo): Photo {
  const src = mask.bytes
  const invalid = new BridgeError('原生蒙版须为与底图同尺寸的 8 位黑白 PNG，请重新导出')
  if (mask.mime !== 'image/png' || src.length < 45 || src[24] !== 8 || src[28]) throw invalid
  const w = src.readUInt32BE(16), h = src.readUInt32BE(20)
  const channels = [1, 0, 3, 0, 2, 0, 4][src[25]]
  if (!w || !h || w * h > 16_777_216 || !channels) throw invalid
  if (base.mime === 'image/png' && !base.bytes.subarray(16, 24).equals(src.subarray(16, 24))) throw invalid
  const parts: Buffer[] = []
  for (let i = 8; i + 12 <= src.length;) {
    const length = src.readUInt32BE(i)
    if (i + 12 + length > src.length) throw invalid
    if (src.toString('ascii', i + 4, i + 8) === 'IDAT') parts.push(src.subarray(i + 8, i + 8 + length))
    i += length + 12
  }
  const stride = w * channels + 1
  const raw = inflateSync(Buffer.concat(parts), { maxOutputLength: stride * h })
  if (raw.length !== stride * h) throw invalid
  const pixels = Buffer.alloc((w * 2 + 1) * h)
  for (let row = 0; row < h; row++) {
    const start = row * stride
    const filter = raw[start]
    if (filter > 4) throw invalid
    for (let i = start + 1; i < start + stride; i++) {
      const left = i > start + channels ? raw[i - channels] : 0
      const up = row ? raw[i - stride] : 0
      const corner = row && i > start + channels ? raw[i - stride - channels] : 0
      if (filter === 1) raw[i] += left
      if (filter === 2) raw[i] += up
      if (filter === 3) raw[i] += (left + up) >>> 1
      if (filter === 4) raw[i] += paeth(left, up, corner)
    }
    // 白色可编辑 -> 透明，黑色保护 -> 不透明。输出灰度 + alpha。
    for (let x = 0; x < w; x++) {
      const i = start + 1 + x * channels
      const opacity = channels % 2 === 0 ? raw[i + channels - 1] : 255
      pixels[row * (2 * w + 1) + 2 * x + 2] = 255 - Math.round(raw[i] * opacity / 255)
    }
  }
  const header = Buffer.from(src.subarray(16, 29))
  header[9] = 4
  const bytes = Buffer.concat([png, pngChunk('IHDR', header), pngChunk('IDAT', deflateSync(pixels)), pngChunk('IEND', Buffer.alloc(0))])
  if (bytes.length >= 4 * MiB) throw new BridgeError('原生蒙版须小于 4 MiB，请缩小画布')
  return { bytes, mime: 'image/png' }
}

function pixelSize(ratio: string, resolution: string) {
  const [x, y] = ratio.split(':').map(Number)
  const scale = Math.max((resolution === '1k' ? 1024 : 2048) / Math.max(x, y), Math.sqrt(655360 / (x * y)))
  return Math.ceil(x * scale / 16) * 16 + 'x' + Math.ceil(y * scale / 16) * 16
}

function prepareNormal(input: Input, model: Model) {
  if (
    model.id !== 'nano-banana-3' ||
    !input.aspectRatio ||
    !ratios.includes(input.aspectRatio) ||
    input.resolution !== '1k' ||
    input.count !== 1 ||
    !input.maskImageDataUrl ||
    input.structure3D ||
    input.references?.length ||
    input.blank ||
    input.confirm !== true ||
    !input.requestId ||
    !/^[a-z0-9-]{24,64}$/i.test(input.requestId)
  )
    throw new BridgeError('请核对已确认的单张法线请求')
  const base = decode(input.baseImageDataUrl),
    mask = decode(input.maskImageDataUrl)
  if (
    base.mime !== 'image/png' ||
    mask.mime !== 'image/png' ||
    base.bytes.length < 33 ||
    mask.bytes.length < 33 ||
    !base.bytes.subarray(16, 24).equals(mask.bytes.subarray(16, 24)) ||
    base.bytes.readUInt32BE(16) > 1024 ||
    base.bytes.readUInt32BE(20) > 1024
  )
    throw new BridgeError('需要不超过 1024 像素的等大 PNG 裁片和黑白蒙版')
  return {
    photos: [base],
    mask,
    count: 1,
    params: {
      aspectRatio: input.aspectRatio,
      resolution: '1K',
      background: 'opaque',
      outputFormat: 'png',
      thinkingLevel: 'minimal',
      systemPrompt:
        'Perform dense surface-normal estimation. Return only a single pixel-aligned camera-space normal map as raw RGB data. Never output a photograph, depth map, illustration or labels.',
      prompt: [
        'Convert the object in Image 1 within the white editable mask into its dense camera-space surface normal map. Preserve every edge, hole, viewpoint, scale, orientation and position. Leave the black protected region exactly unchanged.',
        'Encode unit vectors as RGB = 255 * (N + 1) / 2. +X points to image right (red), +Y points up (green), +Z faces the camera (blue). Frontal surfaces are (128,128,255), left faces low red, right faces high red, upward faces high green. Smooth continuous gradients over curved surfaces. Model the volume and fine relief.',
        'Remove all albedo, printed graphics, highlights, shadows, light and texture colour. Do not redraw the silhouette or add a border, chart, text, cast shadow or extra view.',
      ].join(' '),
    },
  }
}
function prepareViews(input: Input, model: Model) {
  if (
    model.id !== 'nano-banana-3' ||
    input.confirm !== true ||
    input.count !== 1 ||
    input.resolution !== '2k' ||
    input.aspectRatio !== '1:1' ||
    input.structure3D ||
    input.references?.length ||
    input.blank ||
    input.maskImageDataUrl ||
    !input.requestId ||
    !/^[a-z0-9-]{24,64}$/i.test(input.requestId)
  )
    throw new BridgeError('请确认仅使用当前裁片生成一张四视图')
  const base = decode(input.baseImageDataUrl)
  if (
    base.mime !== 'image/png' ||
    base.bytes.length < 33 ||
    base.bytes.readUInt32BE(16) > 2048 ||
    base.bytes.readUInt32BE(20) > 2048
  )
    throw new BridgeError('请使用不超过 2048 像素的主体 PNG')
  if (input.viewNotes !== undefined && (typeof input.viewNotes !== 'string' || input.viewNotes.length > 600))
    throw new BridgeError('结构说明过长或格式不正确')
  const guides = input.viewGuides
  const directions = ['front', 'left', 'back', 'right']
  if (
    guides !== undefined &&
    (!guides ||
      typeof guides !== 'object' ||
      Array.isArray(guides) ||
      Object.keys(guides).some((k) => !directions.includes(k)))
  )
    throw new BridgeError('只能使用已确认的建模参考视图')
  const photos = [base],
    labels: string[] = []
  for (const k of directions) {
    if (!guides || !Object.hasOwn(guides, k)) continue
    const url = guides[k]
    if (typeof url !== 'string') throw new BridgeError('参考视图格式不正确')
    const guide = decode(url)
    if (
      guide.mime !== 'image/png' ||
      guide.bytes.length < 33 ||
      guide.bytes.readUInt32BE(16) > 2048 ||
      guide.bytes.readUInt32BE(20) > 2048
    )
      throw new BridgeError('建模参考图需要不超过 2048 像素的 PNG')
    photos.push(guide)
    labels.push(
      'Image ' +
        photos.length +
        ' shows a ' +
        k +
        ' reference. Use only for hidden design, not pose or background.',
    )
  }
  if (photos.length > model.limit) throw new BridgeError('参考视图数量超过模型限制')
  return {
    photos,
    mask: undefined,
    count: 1,
    params: {
      aspectRatio: '1:1',
      resolution: '2K',
      background: 'opaque',
      outputFormat: 'png',
      thinkingLevel: 'minimal',
      systemPrompt:
        'Render exactly one square, unlabelled, orthographic 2 by 2 turnaround sheet for 3D reconstruction.',
      prompt: [
        'Turn only the isolated subject from Image 1 around its upright axis. Preserve visible geometry and pose. Infer missing structure where occluded. Do not copy occluders.',
        ...labels,
        ...(input.viewNotes?.trim()
          ? ['Geometry notes, secondary to the required layout: ' + input.viewNotes.trim()]
          : []),
        'Exactly four equal quadrants. Top left front matching the original, top right left profile, bottom left back, bottom right right profile.',
        'Complete subject in each cell, centered with 8% margin. Same scale, height, pose, asymmetric features, openings, moving parts and surface details.',
        'No standard pose or redesign. No mirrored details, perspective, ground, shadows, frames, lines, labels or typography. Uniform white background, flat diffuse illumination.',
      ].join(' '),
    },
  }
}

function prepare(input: Input, model: Model) {
  if (input.purpose === 'proxy-views') return prepareViews(input, model)
  if (input.purpose === 'subject-normal') return prepareNormal(input, model)
  const { prompt, aspectRatio = '3:2', resolution = '2k', count = 1, structure3D, references = [] } = input
  const allowed = model.id === 'nano-banana-3' || model.id.startsWith('nano-banana-2') ? wide : ratios
  if (typeof prompt !== 'string' || !prompt.trim() || ![1, 2].includes(count) ||
      !['1k', '2k'].includes(resolution) || !allowed.includes(aspectRatio) || !Array.isArray(references))
    throw new BridgeError('请检查指令、张数、分辨率与画幅')
  if (input.maskImageDataUrl && !model.supportsNativeMask) throw new BridgeError('该模型不支持硬蒙版，请选择 NB3 或支持蒙版的模型')
  const photos: Photo[] = []
  const lines: string[] = []
  function add(data: string, role: string) {
    if (photos.length >= model.limit) throw new BridgeError('含底图和引导图最多 ' + model.limit + ' 张，请减少参考图')
    photos.push(decode(data))
    lines.push('Image ' + photos.length + ' — ' + role)
  }
  add(input.baseImageDataUrl, input.blank ? '空白画布，仅用于指定构图比例，按照创作指令生成完整画面。' : '主底图 / original base plate. Keep framing, lens, lighting and untouched areas identical.')
  let mask: Photo | undefined
  if (input.maskImageDataUrl) {
    if (model.maskKind === 'bw') {
      // NB3 原生 maskUrl 直接吃黑白 PNG（白=允许修改，黑=保持原图，同尺寸对齐 Image 1）
      mask = decode(input.maskImageDataUrl)
    } else if (model.maskKind === 'alpha') {
      mask = alphaMask(decode(input.maskImageDataUrl), photos[0])
    }
  }
  if (input.overview) {
    const { bounds } = input.overview
    if (!input.localCropHint || !mask || !Array.isArray(bounds) || bounds.length !== 4 ||
        !bounds.every((n) => Number.isFinite(n) && n >= 0 && n <= 100) ||
        bounds[0] >= bounds[2] || bounds[1] >= bounds[3])
      throw new BridgeError('全图参考需对应带蒙版的局部裁片，请检查裁片范围')
    add(input.overview.dataUrl, '全图参考，仅判断现场光向、空间、尺度和色调。图 1 是其中从左上 (' +
      bounds[0] + '%, ' + bounds[1] + '%) 到右下 (' + bounds[2] + '%, ' + bounds[3] +
      '%) 的裁片。只输出与图 1 对齐的裁片，禁止输出全图、拼贴或改变取景。')
  }
  if (structure3D) {
    add(structure3D.clayDataUrl, '3D 通道 A 白模，仅锚定位置、体量与透视。' +
      (structure3D.strictLock ? 'Strictly lock silhouette and placement.' : 'Use geometry as spatial perspective guidance.'))
    if (structure3D.depthDataUrl) add(structure3D.depthDataUrl, '3D 深度图，遵循前后遮挡与接地关系。Respect spatial depth, never copy gray shading.')
    if (structure3D.lightingDataUrl) add(structure3D.lightingDataUrl,
      '场景光影参考，与图 1 对齐。采用物件的受光方向、明暗、色温和接触影，保留现场环境与已有阴影。忽略灰底与粗模材质，只在蒙版内融合。')
  }
  for (const ref of references) {
    if (typeof ref?.name !== 'string' || typeof ref.intent !== 'string') throw new BridgeError('参考图需注明名称和创作者意图')
    add(ref.dataUrl, '参考图 ' + ref.name + '，创作者意图 / intent — ' + ref.intent)
  }
  const hasMask = Boolean(input.maskImageDataUrl)
  if (input.localCropHint) lines.push('当前为局部裁片，只合成局部，禁止扩图。Keep crop edges aligned. No outpainting.')
  if (input.blank && !hasMask) {
    lines.push(prompt.trim())
  } else if (hasMask) {
    lines.push(
      '合成指令 / Edit — ' + prompt.trim(),
      '仅在蒙版白色区域内无缝植入或重绘，严格保持蒙版黑色保护区 100% 原样不变。保持原片的透视和现场光。仅按创作指令修改，未要求新增物体时不要添加道具或投影。',
      'Edit strictly inside the white mask region only. Keep all black-masked regions outside the mask 100% untouched. Preserve context and style unless requested otherwise. Avoid changes not requested in the brief.',
    )
  } else {
    lines.push(
      '合成指令 / Edit — ' + prompt.trim(),
      '基于主底图进行真实摄影级合成或修改，自然保留原有构图、主体身份与未要求改动的部分，使新增元素与原画面光影、镜头景深和色彩质感浑然一体。',
      'Apply the edit seamlessly to Image 1 while preserving original framing, photographic realism, subject identity, and untouched areas. Match real camera lighting, depth of field, grain, and natural shadows.',
    )
  }
  const instruction = lines.join('\n')
  if (instruction.length > (model.maskKind === 'alpha' ? 32000 : 20000)) throw new BridgeError('合成指令过长，请缩短')

  let settings: Record<string, unknown>
  if (model.id === 'nano-banana-3') {
    settings = {
      aspectRatio,
      resolution: resolution.toUpperCase(),
      background: 'auto',
      outputFormat: 'png',
      thinkingLevel: 'medium',
      systemPrompt: input.blank && !hasMask ? 'Create a new image based on the brief. The white base is only a framing guide.' : hasMask
        ? 'You are a precision VFX compositing engine. Strictly edit only inside the white mask region of Image 1. Keep every black-masked pixel outside the white mask 100% untouched. Follow 3D perspective/depth guides and reference images when provided, and the creator’s brief.'
        : 'You are a precision VFX compositing engine. Apply the requested edit to Image 1. Preserve unrequested areas and follow any explicit style, lighting, subject or composition changes. Follow 3D perspective/depth guides and reference images faithfully when provided.',
    }
  } else if (model.maskKind === 'alpha') {
    settings = { size: pixelSize(aspectRatio, resolution), quality: 'medium', background: 'auto', outputFormat: 'png' }
  } else {
    settings = {
      aspectRatio,
      resolution,
      ...(model.id === 'nano-banana-2.1-official' ? { thinkingLevel: 'medium' } : {}),
    }
  }
  return { photos, mask, count, params: { prompt: instruction, ...settings } }
}

const limited = new Set(['415', '421', '1003', '1011', '429'])
const runningHubHosts = ['https://www.runninghub.ai', 'https://www.runninghub.cn'] as const
let preferredHostIndex = 0

async function post(path: string, key: string, body: object, job: Job): Promise<Reply> {
  const multipart = body instanceof FormData
  let hostIdx = preferredHostIndex
  let triedAlternateHost = false
  for (let retry = 0; ; retry++) {
    const response = await fetch(runningHubHosts[hostIdx] + path, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(60000),
      headers: { Authorization: 'Bearer ' + key, ...(multipart ? {} : { 'Content-Type': 'application/json' }) },
      body: multipart ? body : JSON.stringify(body),
    })
    const result: Reply = await response.json().catch(() => null) ?? {}
    const raw = String(result.errorCode || result.code || '')
    const code = !response.ok && (!raw || raw === '0' || limited.has(String(response.status)))
      ? String(response.status) : raw
    if (response.ok && (!code || code === '0') && result.status !== 'FAILED' && !result.errorMessage) {
      preferredHostIndex = hostIdx
      return result
    }
    // 国际区 (.ai) 与中国区 (.cn) 账号域自动切换一次
    const onceOnly = !!job.purpose && path === job.endpoint
    if (!onceOnly && (code === '1' || code === '412') && !triedAlternateHost) {
      triedAlternateHost = true
      hostIdx = hostIdx === 0 ? 1 : 0
      continue
    }
    // Never echo an upstream message, signed URL or credential to the browser.
    const reason = JSON.stringify([result.errorMessage, result.msg, result.failedReason, result.errorCode])
    const safety = ['1501', '1505'].includes(code) ||
      /safety|content[_ -]?(?:policy|security|filter|moderation)|nsfw|real people prohibited|违规|敏感|内容安全|审核未通过/i.test(reason)
    const safeCode = /^\d{1,6}$/.test(code) ? code : 'PROVIDER_ERROR'
    if (safety) throw new BridgeError('内容安全审核未通过，请调整素材或指令', safeCode, true)
    if (!onceOnly && limited.has(code) && retry < 4 && !(result.taskId && path !== api + 'query')) {
      const seconds = 2 ** (retry + 1)
      job.message = '服务繁忙，' + seconds + ' 秒后重试（' + (retry + 1) + '/4）'
      await sleep(seconds * 1000)
      continue
    }
    const auth = ['1', '412', '802', '811', '1002', '1014'].includes(code)
    throw new BridgeError(auth ? 'RunningHub 鉴权失败，请核对账号配置' :
      limited.has(code) ? 'RunningHub 繁忙，请稍后再试' : 'RunningHub 请求失败（' + safeCode + '）', safeCode)
  }
}

async function upload(photo: Photo, key: string, job: Job) {
  const form = new FormData()
  form.append('file', new Blob([new Uint8Array(photo.bytes)], { type: photo.mime }),
    photo.mime === 'image/png' ? 'image.png' : 'image.jpg')
  const reply = await post(api + 'media/upload/binary', key, form, job)
  const url = reply.data?.download_url
  if (!url?.startsWith('https://')) throw new BridgeError('上传未返回图片地址', 'UPLOAD_FAILED')
  return url
}

// Match RunningHubResultHosts in generation_runninghub.go (+ international HK/switch CDN). Never forward Authorization to a CDN.
const cdns = new Set([
  'rh-hk-images-1252422369.cos.ap-hongkong.myqcloud.com',
  'rh-images-1252422369.cos.ap-beijing.myqcloud.com',
  'rh-images-switch-1252422369.cos.ap-guangzhou.myqcloud.com',
  'rh-images.xiaoyaoyou.com',
  'rh-hk-images.xiaoyaoyou.com',
  'rh-hk-images-switch.xiaoyaoyou.com',
])
function isAllowedCdnHost(host: string) {
  const h = host.toLowerCase()
  return (
    cdns.has(h) ||
    h.endsWith('.xiaoyaoyou.com') ||
    h.endsWith('.runninghub.ai') ||
    h.endsWith('.runninghub.cn') ||
    h.endsWith('.myqcloud.com')
  )
}
async function download(location: string): Promise<Photo> {
  const url = new URL(location)
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !isAllowedCdnHost(url.hostname))
    throw new BridgeError('结果地址不在允许范围', 'BLOCKED_URL')
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(60000) })
  if (!response.ok || !response.body) throw new BridgeError('下载图片失败', 'DOWNLOAD_FAILED')
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let length = 0
  while (true) {
    const part = await reader.read()
    if (part.done) break
    length += part.value.length
    if (length > 25 * MiB) {
      await reader.cancel()
      throw new BridgeError('结果图片超过 25 MiB', 'TOO_LARGE')
    }
    chunks.push(part.value)
  }
  const bytes = Buffer.concat(chunks)
  const mime = imageType(bytes)
  if (!mime) throw new BridgeError('结果图片格式无效', 'INVALID_IMAGE')
  return { bytes, mime }
}

async function generate(job: Job, key: string, body: object) {
  let reply = await post(job.endpoint, key, body, job)
  const taskId = reply.taskId
  const deadline = Date.now() + 10 * 60_000
  while (taskId && (reply.status === 'QUEUED' || reply.status === 'RUNNING')) {
    if (Date.now() > deadline) throw new BridgeError('轮询超时，远端可能仍在运行', 'TIMEOUT')
    await sleep(3000)
    reply = await post(api + 'query', key, { taskId }, job)
  }
  const location = reply.results?.[0]?.url
  if (reply.status !== 'SUCCESS' || !location) throw new BridgeError('未取得生成结果', 'NO_RESULT')
  return download(location)
}

function fail(candidate: Candidate, error: unknown) {
  const problem = error instanceof BridgeError ? error : new BridgeError('网络异常，请核实远端任务状态', 'NETWORK')
  candidate.status = problem.safety ? 'safety_rejected' : 'failed'
  candidate.errorCode = problem.code
  candidate.errorMessage = problem.message
  if (problem.safety || problem.code === 'STOPPED') candidate.billable = false
}

async function readInput(req: IncomingMessage) {
  const chunks: Buffer[] = []
  let length = 0
  for await (const chunk of req) {
    length += chunk.length
    if (length > 184 * MiB) throw new BridgeError('请求过大，请压缩图片', 'TOO_LARGE')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Input
}

export function createRunningHubDemoBridge(options: { repoRoot: string }) {
  const jobs = new Map<string, Job>()
  const images = new Map<string, Photo>()
  let queue = Promise.resolve()

  async function run(job: Job, input: ReturnType<typeof prepare>, key: string) {
    const tokens: string[] = []
    const pending = () => job.candidates.some(c => c.status === 'queued')
    try {
      const imageUrls: string[] = []
      for (const photo of input.photos) {
        if (!pending()) return
        job.message = '上传图片 ' + (imageUrls.length + 1) + '/' + input.photos.length
        imageUrls.push(await upload(photo, key, job))
      }
      if (!pending()) return
      const maskUrl = input.mask ? await upload(input.mask, key, job) : undefined
      job.status = 'running'
      for (const candidate of job.candidates) {
        if (candidate.status !== 'queued') continue
        candidate.status = 'running'
        job.message = '生成第 ' + (candidate.index + 1) + ' 张'
        const start = Date.now()
        try {
          const photo = await generate(job, key, { ...input.params, imageUrls, maskUrl })
          const token = randomUUID()
          images.set(token, photo)
          tokens.push(token)
          candidate.imageUrl = prefix + '/image/' + token
          candidate.status = 'ready'
        } catch (error) {
          fail(candidate, error)
          // An ambiguous submit or a refusal must not cause another charge.
          for (const other of job.candidates) {
            if (other.status === 'queued') fail(other, new BridgeError('前一张未完成，已停止排队', 'STOPPED'))
          }
        } finally {
          candidate.durationMs = Date.now() - start
        }
        if (pending()) {
          job.message = '首张已就绪，可停止下一张'
          await sleep(3000)
        }
      }
    } catch (error) {
      for (const c of job.candidates) if (c.status === 'queued') fail(c, error)
    } finally {
      const ready = job.candidates.filter(c => c.status === 'ready').length
      job.status = ready ? 'done' : 'failed'
      job.message = ready ? '已完成 ' + ready + '/' + job.candidates.length + ' 张' : job.candidates[0].errorMessage ?? '任务失败'
      setTimeout(() => {
        jobs.delete(job.jobId)
        for (const token of tokens) images.delete(token)
      }, 30 * 60_000).unref()
    }
  }

  async function handleRequest(req: IncomingMessage, res: ServerResponse, pathname: string, method: string): Promise<boolean> {
    if (!pathname.startsWith(prefix + '/')) return false
    const path = pathname.slice(prefix.length)
    function send(status: number, data: unknown) {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify(data))
      return true
    }
    if (method === 'GET' && path === '/status') {
      return send(200, {
        ready: !!credential(options.repoRoot), defaultModelId: models[0].id,
        models: models.map(({ id, label, endpoint, supportsNativeMask, note }) =>
          ({ id, label, endpoint, supportsNativeMask, note })),
      })
    }
    const image = /^\/image\/([^/]+)$/.exec(path)
    if (method === 'GET' && image) {
      const photo = images.get(image[1])
      if (!photo) return send(404, { error: '图片不存在或已过期' })
      res.writeHead(200, { 'Content-Type': photo.mime, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
      res.end(photo.bytes)
      return true
    }
    const match = /^\/jobs\/([^/]+)(\/stop)?$/.exec(path)
    if (match && method === (match[2] ? 'POST' : 'GET')) {
      const job = jobs.get(match[1])
      if (!job) return send(404, { error: '任务不存在或已过期' })
      if (!match[2]) return send(200, job)
      for (const c of job.candidates) {
        if (c.status === 'queued') fail(c, new BridgeError('已停止排队', 'STOPPED'))
      }
      return send(200, { ok: true })
    }
    if (method !== 'POST' || path !== '/jobs') return false
    const { origin, host } = req.headers
    if (origin && origin !== 'http://' + host && origin !== 'https://' + host)
      return send(403, { error: '只允许同源请求' })
    const key = credential(options.repoRoot)
    if (!key) return send(503, { error: '未配置 RunningHub 凭据' })
    try {
      const body = await readInput(req)
      if (body.purpose === 'subject-normal' || body.purpose === 'proxy-views') {
        if (
          !origin ||
          !host ||
          !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host) ||
          !req.headers['content-type']?.startsWith('application/json') ||
          body.confirm !== true
        )
          return send(403, { error: '请在本机工作台确认发送' })
        const existing = Array.from(jobs.values()).find(
          (j) => j.purpose === body.purpose && j.requestId === body.requestId,
        )
        if (existing) return send(202, { jobId: existing.jobId })
      }
      const model = models.find(m => m.id === (body.modelId ?? models[0].id))
      if (!model) return send(400, { error: '模型不存在' })
      const input = prepare(body, model)
      const job: Job = {
        ...(body.purpose === 'subject-normal' || body.purpose === 'proxy-views' ? { purpose: body.purpose, requestId: body.requestId } : {}),
        jobId: randomUUID(),
        modelId: model.id,
        modelLabel: model.label,
        endpoint: model.endpoint,
        status: 'uploading',
        message: '等待上传',
        probeNote:
          body.purpose === 'proxy-views'
            ? 'NB3 四视图 · 单张 2K，请核对方位与姿态'
            : body.purpose === 'subject-normal'
            ? 'NB3 估计法线 · 1K · 需核对朝向和轮廓'
            : model.maskKind === 'bw'
              ? 'NB3 原生黑白硬蒙版 maskUrl + 本地双层保护锁回贴'
              : model.maskKind === 'alpha'
                ? '原生透明蒙版，锁定区同步本地回贴'
                : '视觉引导，硬锁区域同步底图回贴',
        candidates: Array.from({ length: input.count }, (_, index) => ({ index, status: 'queued' })),
      }
      jobs.set(job.jobId, job)
      queue = queue.then(() => run(job, input, key))
      return send(202, { jobId: job.jobId })
    } catch (error) {
      return send(error instanceof BridgeError && error.code === 'TOO_LARGE' ? 413 : 400,
        { error: error instanceof BridgeError ? error.message : '请检查 JSON 参数和图片格式' })
    }
  }
  return { handleRequest }
}
