import type { components } from '../../api/schema'
import { ApiError, request } from '../../api/transport.ts'
import { getAuthSnapshot } from '../../auth/session.ts'
import { read } from './api.ts'
import { invalidateReads } from './readCache.ts'

export type MediaCapabilities =
  components['schemas']['CreativeMediaCapabilities']
export type Upload = components['schemas']['CreativeUpload']
export type UploadTarget = components['schemas']['CreativeUploadTarget']
export type UploadCandidate = components['schemas']['CreativeUploadCandidate']
export type MediaTicket = components['schemas']['CreativeMediaTicket']
export type MediaObject = components['schemas']['CreativeMediaObject']
export type MediaKind = 'image' | 'video' | 'audio'
export const mediaKinds: readonly MediaKind[] = ['image', 'video', 'audio']
export const isMediaKind = (kind: string): kind is MediaKind =>
  (mediaKinds as readonly string[]).includes(kind)

// Picks the rendition that fits the purpose; originals only for download or
// when no display rendition was derived. A model is shown only through its
// thumbnail: its original is a GLB, never an image.
export function pickRendition(
  media: MediaObject[] | undefined,
  prefer: 'display' | 'original' | 'thumbnail',
): MediaObject | undefined {
  if (!media?.length) return undefined
  if (prefer === 'thumbnail') return media.find((m) => m.role === 'thumbnail')
  return (
    media.find((m) => m.role === prefer) ??
    media.find((m) => m.role === 'original')
  )
}

// The picker and validation share the server's enabled formats. File metadata
// is only a preflight check; the server still verifies the actual bytes.
export function mediaFileAccept(
  capabilities: MediaCapabilities,
  kind: MediaKind,
): string {
  return capabilities.formats
    .filter((format) => format.kind === kind)
    .flatMap((format) => [format.mime, ...format.extensions])
    .join(',')
}

const mimeAliases: Record<string, string> = {
  'image/jpg': 'image/jpeg',
  'audio/mp3': 'audio/mpeg',
  'audio/x-mp3': 'audio/mpeg',
  'audio/x-wav': 'audio/wav',
  'audio/wave': 'audio/wav',
  'audio/vnd.wave': 'audio/wav',
  'video/x-m4v': 'video/mp4',
}

export function classifyFile(
  file: File,
  capabilities: MediaCapabilities,
  expectedKind?: MediaKind,
): { kind: MediaKind; mime: string } | { error: string } {
  const result = classifyUpload(file, capabilities, expectedKind)
  if ('error' in result) return result
  if (result.kind === 'hdri') return { error: 'HDRI 只能导入到资产库' }
  return { kind: result.kind, mime: result.mime }
}

export type InputSpace = components['schemas']['CreativeUploadCreatePayload']['input_space']
export type UploadKind = MediaCapabilities['formats'][number]['kind']

export function classifyUpload(
  file: File,
  capabilities: MediaCapabilities,
  expectedKind?: MediaKind,
): { kind: UploadKind; mime: string } | { error: string } {
  const extension = /\.[^.]+$/.exec(file.name)?.[0].toLowerCase() ?? ''
  const rawMime = file.type.split(';')[0].trim().toLowerCase()
  const declared = mimeAliases[rawMime] ?? rawMime
  const format = capabilities.formats.find((f) =>
    f.extensions.includes(extension),
  )
  if (!format) return { error: '暂不支持此文件格式' }
  if (expectedKind && format.kind !== expectedKind) {
    const label = { image: '图片', video: '视频', audio: '音频' }[expectedKind]
    const extensions = capabilities.formats
      .filter((f) => f.kind === expectedKind)
      .flatMap((f) => f.extensions)
      .join('、')
    return { error: `请选择${label}文件（${extensions}）` }
  }
  if (
    format.kind !== 'hdri' &&
    declared &&
    declared !== 'application/octet-stream' &&
    declared !== format.mime
  )
    return { error: '文件类型与扩展名不一致，请选择正确的媒体文件' }
  const limit =
    format.kind === 'hdri' ? 64 * 1024 * 1024 : format.kind === 'image'
      ? capabilities.image_max_bytes
      : capabilities.av_max_bytes
  if (file.size > limit)
    return { error: `文件超过 ${Math.round(limit / 1048576)} MB 上限` }
  if (file.size < 1) return { error: '文件为空' }
  return { kind: format.kind, mime: format.mime }
}

export type Wait = (ms: number) => Promise<void>
const wait: Wait = (ms) => new Promise((r) => setTimeout(r, ms))

export type UploadProgress = {
  stage: 'creating' | 'uploading' | 'verifying' | 'done' | 'failed'
  sent: number
  total: number
  upload?: Upload
  message?: string
}

// uploadFile drives one session end to end. Each write carries a fresh
// operation id so a replay is exact; part PUTs are retried per part.
export async function uploadFile(
  file: File,
  target: UploadTarget,
  capabilities: MediaCapabilities,
  onProgress: (p: UploadProgress) => void,
  signal?: AbortSignal,
  inputSpace?: InputSpace,
): Promise<Upload> {
  const classified = target.kind === 'asset' ? classifyUpload(file, capabilities) : classifyFile(file, capabilities)
  if ('error' in classified) throw new Error(classified.error)
  return uploadAs(file, classified, target, onProgress, signal, wait, inputSpace)
}

/** What the editor produces itself: baked models, their thumbnails, screenshots, and an imported model's images. */
export type Generated = { kind: 'model'; mime: 'model/gltf-binary' } | { kind: 'image'; mime: 'image/png' | 'image/jpeg' | 'image/webp' }

/**
 * Uploads bytes the editor produced itself, such as a baked model GLB and its
 * thumbnail. Model files are never offered in file pickers: capabilities do
 * not list them, so only this path declares kind model. A hidden tab's timers
 * are throttled, so a caller working in the background passes its own pause.
 */
export function uploadGenerated(
  file: File,
  declared: Generated,
  target: UploadTarget,
  signal?: AbortSignal,
  pause: Wait = wait,
  onProgress?: (p: UploadProgress) => void,
): Promise<Upload> {
  let session: Upload | undefined
  const track = (p: UploadProgress) => {
    session = p.upload ?? session
    onProgress?.(p)
  }
  return uploadAs(file, declared, target, track, signal, pause).catch(
    (e: unknown) => {
      // 会话建好后中止或失败：取消它，不占着额度等过期；取消不了的
      // （已经落成暂存候选）等它结束后放弃。
      if (session) {
        const live = session
        void cancelUpload(live).catch(() =>
          settledUpload(live.id)
            .then(dropStaged)
            .catch(() => {}),
        )
      }
      throw e
    },
  )
}

function dropStaged(upload: Upload) {
  const p = upload.publication
  if (upload.state === 'ready' && p?.kind === 'candidate')
    void discardCandidate(p.id, p.revision).catch(() => {})
}

async function uploadAs(
  file: File,
  classified: { kind: UploadKind | 'model'; mime: string },
  target: UploadTarget,
  onProgress: (p: UploadProgress) => void,
  signal: AbortSignal | undefined,
  pause: Wait,
  inputSpace?: InputSpace,
): Promise<Upload> {
  onProgress({ stage: 'creating', sent: 0, total: file.size })
  const operation = crypto.randomUUID()
  // 建会话不随撤销中止：请求一旦发出，服务器可能已经建好会话，
  // 拿到会话后再取消，不留下占着额度的孤儿会话。
  let upload = await request<Upload>('/creative/uploads', {
    method: 'POST',
    headers: { 'Idempotency-Key': operation },
    body: JSON.stringify({
      operation_id: operation,
      client_created_at: new Date().toISOString(),
      payload: {
        file_name: readableFileName(file.name),
        kind: classified.kind,
        mime: classified.mime,
        ...(classified.kind === 'hdri' && inputSpace ? { input_space: inputSpace } : {}),
        size: file.size,
        target,
      },
    }),
  })
  onProgress({ stage: 'creating', sent: 0, total: file.size, upload })
  if (signal?.aborted) {
    await cancelUpload(upload).catch(() => {})
    throw new Error('已取消')
  }
  upload = await poll(upload.id, (u) => u.state !== 'created', signal, pause)
  if (upload.state !== 'uploading')
    throw new Error(describeFailure(upload) ?? '上传会话未能初始化')
  const numbers = Array.from({ length: upload.part_count }, (_, i) => i + 1)
  let sent = 0
  onProgress({ stage: 'uploading', sent, total: file.size, upload })
  for (let i = 0; i < numbers.length; i += 3) {
    const batch = numbers.slice(i, i + 3)
    const authorized = await request<
      components['schemas']['CreativeUploadPartAuthorizations']
    >(
      `/creative/uploads/${encodeURIComponent(upload.id)}/part-authorizations`,
      { method: 'POST', signal, body: JSON.stringify({ part_numbers: batch }) },
    )
    const session = upload
    await Promise.all(
      authorized.parts.map(async (part) => {
        const start = (part.part_number - 1) * session.part_size
        const chunk = file.slice(
          start,
          Math.min(start + session.part_size, file.size),
        )
        for (let attempt = 0; ; attempt++) {
          try {
            const res = await fetch(part.url, {
              method: part.method,
              headers: part.headers,
              body: chunk,
              signal,
              credentials: 'omit',
            })
            if (!res.ok)
              throw new Error(
                `分片 ${part.part_number} 上传失败（${res.status}）`,
              )
            break
          } catch (e) {
            if (attempt >= 2 || signal?.aborted) throw e
            await pause(400 * (attempt + 1))
          }
        }
        sent += chunk.size
        onProgress({
          stage: 'uploading',
          sent,
          total: file.size,
          upload: session,
        })
      }),
    )
  }
  const completeOperation = crypto.randomUUID()
  upload = await request<Upload>(
    `/creative/uploads/${encodeURIComponent(upload.id)}/complete`,
    {
      method: 'POST',
      headers: { 'Idempotency-Key': completeOperation },
      signal,
      body: JSON.stringify({
        operation_id: completeOperation,
        client_created_at: new Date().toISOString(),
        payload: { expected_revision: upload.revision, parts: [] },
      }),
    },
  )
  onProgress({ stage: 'verifying', sent: file.size, total: file.size, upload })
  upload = await poll(
    upload.id,
    (u) => ['ready', 'failed', 'expired', 'cancelled'].includes(u.state),
    signal,
    pause,
  )
  if (upload.state !== 'ready') {
    const message = describeFailure(upload) ?? '上传失败'
    onProgress({
      stage: 'failed',
      sent: file.size,
      total: file.size,
      upload,
      message,
    })
    throw new Error(message)
  }
  invalidateReads()
  onProgress({ stage: 'done', sent: file.size, total: file.size, upload })
  return upload
}

// 撤销导入时取消会话；已经结束的会话（ready/failed 等）服务器会拒绝，
// 这时内容已随撤销组回退或从未写入，调用方忽略即可。
export async function cancelUpload(upload: Upload): Promise<void> {
  const operation = crypto.randomUUID()
  await request<Upload>(
    `/creative/uploads/${encodeURIComponent(upload.id)}/cancel`,
    {
      method: 'POST',
      headers: { 'Idempotency-Key': operation },
      body: JSON.stringify({
        operation_id: operation,
        client_created_at: new Date().toISOString(),
        payload: { expected_revision: upload.revision },
      }),
    },
  )
  invalidateReads()
}

// 撤销后迟到的上传会落成待绑定候选；导入已撤销，直接放弃它。
export async function discardCandidate(id: string, revision: string) {
  const operation = crypto.randomUUID()
  await request<UploadCandidate>(
    `/creative/upload-candidates/${encodeURIComponent(id)}/discard`,
    {
      method: 'POST',
      headers: { 'Idempotency-Key': operation },
      body: JSON.stringify({
        operation_id: operation,
        client_created_at: new Date().toISOString(),
        payload: { candidate_revision: revision },
      }),
    },
  )
  invalidateReads()
}

// 取消没赶上（会话已在校验或已发布）时，等它结束再看结果。
export function settledUpload(id: string): Promise<Upload> {
  return poll(id, (u) =>
    ['ready', 'failed', 'expired', 'cancelled'].includes(u.state),
  )
}

async function poll(
  id: string,
  done: (u: Upload) => boolean,
  signal?: AbortSignal,
  pause: Wait = wait,
): Promise<Upload> {
  for (let attempt = 0; attempt < 600; attempt++) {
    const upload = await read<Upload>(
      `/uploads/${encodeURIComponent(id)}`,
      signal,
    )
    if (done(upload)) return upload
    await pause(Math.min(250 + attempt * 50, 1500))
    if (signal?.aborted) throw new Error('已取消')
  }
  throw new Error('等待服务器处理超时，请稍后在上传状态中查看')
}

export function describeFailure(upload: Upload): string | null {
  if (upload.state === 'ready') return null
  const code = upload.error_code
  const messages: Record<string, string> = {
    hdri_format: '请检查文件内容，重新导出 RGBE 或单部件扫描线 EXR',
    hdri_compression: '请将 EXR 改存为 NONE、RLE、ZIPS 或 ZIP 压缩',
    hdri_dimensions: '请导出宽高比 1.5 至 2.5、尺寸不超过 8192×4096 的全景',
    hdri_space: '请将全景转换为线性 sRGB 后重新上传',
    hdri_nonfinite: '全景含 NaN 或无穷值，请清理后重新导出',
    media_unsupported: '文件内容不是支持的媒体格式',
    size_limit: '文件超过大小上限',
    size_mismatch: '文件大小与声明不一致，请重新选择',
    parts_incomplete: '分片未完整上传，请重试',
    init_failed: '存储初始化失败，请联系管理员检查存储配置',
    quota_exceeded: '媒体存储额度不足',
    promote_interrupted: '媒体处理被中断，请重试',
    publish_failed: '媒体发布失败，请重试',
    complete_failed: '存储合并失败，请稍后重试',
    verify_failed: '媒体校验失败',
    promote_failed: '媒体写入失败，请稍后重试',
    expired: '上传会话已过期',
    cancelled: '上传已取消',
  }
  // Only the reason class reaches the client; details stay in worker logs.
  return messages[code] ?? (upload.state === 'failed' ? '上传失败' : null)
}

// Browsers name files dragged from web pages by their URL segment; decode a
// percent-encoded name so titles read naturally, keeping it when malformed.
export function readableFileName(name: string): string {
  if (!name.includes('%')) return name
  try {
    return decodeURIComponent(name)
  } catch {
    return name
  }
}

// Tickets are cached per revision/role/purpose until shortly before expiry.
const tickets = new Map<string, Promise<MediaTicket>>()
const readyTickets = new Map<string, MediaTicket>()
function ticketKey(
  revision: string,
  role: string,
  purpose: string,
  fileName = '',
) {
  return `${getAuthSnapshot().sessionEpoch}:${revision}:${role}:${purpose}:${fileName}`
}
/** 已取得且未过期的展示票据可同步复用，避免组件重挂载时闪回加载态。 */
export type TicketRole = 'original' | 'display' | 'thumbnail'

export function cachedMediaTicket(
  revision: string,
  role: TicketRole,
) {
  const ticket = readyTickets.get(ticketKey(revision, role, 'display'))
  return ticket && new Date(ticket.expires_at).getTime() > Date.now() + 30000
    ? ticket
    : undefined
}
export function invalidateMediaTicket(
  revision: string,
  role: TicketRole,
) {
  const key = ticketKey(revision, role, 'display')
  tickets.delete(key)
  readyTickets.delete(key)
}
export function mediaTicket(
  revision: string,
  role: TicketRole,
  purpose: 'display' | 'download',
  fileName?: string,
): Promise<MediaTicket> {
  const key = ticketKey(revision, role, purpose, fileName)
  const cached = tickets.get(key)
  if (cached) return cached
  const promise = request<MediaTicket>('/creative/media-access-tickets', {
    method: 'POST',
    body: JSON.stringify({
      content_revision_id: revision,
      role,
      purpose,
      ...(fileName ? { file_name: fileName } : {}),
    }),
  }).then((ticket) => {
    // clear 或重试之后，旧请求不能重新填回缓存或清掉新请求。
    if (tickets.get(key) !== promise) return ticket
    readyTickets.set(key, ticket)
    const ttl = new Date(ticket.expires_at).getTime() - Date.now() - 30000
    setTimeout(
      () => {
        if (tickets.get(key) === promise) {
          tickets.delete(key)
          readyTickets.delete(key)
        }
      },
      Math.max(1000, ttl),
    )
    return ticket
  })
  promise.catch(() => {
    if (tickets.get(key) === promise) tickets.delete(key)
  })
  tickets.set(key, promise)
  return promise
}
export function clearMediaTickets() {
  tickets.clear()
  readyTickets.clear()
}

/** 图片票据已包含读取授权；仅在浮窗内存中持有字节，不持久化。 */
export async function readMediaImage(url: string, signal: AbortSignal) {
  const response = await fetch(url, {
    signal,
    credentials: 'same-origin',
    cache: 'no-store',
  })
  if (!response.ok) throw new ApiError(response.status, 'media_read_failed', '媒体加载失败')
  return response.blob()
}
