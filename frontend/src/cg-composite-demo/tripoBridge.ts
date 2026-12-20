// Dev server only. Task handles stay local. Never relay signed URLs, arbitrary
// request bodies, provider diagnostics or account credentials to the browser.
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join } from 'node:path'
import { parseEnv } from 'node:util'
import {
  details,
  quality,
  directions,
  tripoModel,
  tripoPath,
  type Direction,
  type Ticket,
  type TripoRequest,
} from './composition/proxy/cloud.ts'

const service = 'https://openapi.tripo3d.ai/v3'
const MiB = 1024 * 1024
const validId = /^[a-z0-9-]{24,64}$/i
const routes = { views: 'image-to-multiview', single: 'image-to-model', multi: 'multiview-to-model' }
type Asset = Direction | 'model'
type Job = {
  ticket: Ticket
  fingerprint: string
  links: Partial<Record<Asset, string>>
  query?: Promise<void>
}
type Provider = {
  file_token?: string
  task_id?: string
  type?: string
  status?: string
  progress?: number
  error_code?: number
  credits_consumed?: number
  files_expired?: boolean
  output?: { model_url?: string; generate_multiview_image?: Record<string, string> }
}
class Problem extends Error {}
function keyFrom(root: string) {
  if (process.env.TRIPO_API_KEY !== undefined) return process.env.TRIPO_API_KEY.trim()
  try {
    return parseEnv(readFileSync(join(root, '.env'), 'utf8')).TRIPO_API_KEY?.trim() ?? ''
  } catch {
    return ''
  }
}
async function read<T>(req: IncomingMessage, max = 108 * MiB) {
  let size = 0
  const buffers: Buffer[] = []
  for await (const chunk of req) {
    size += chunk.length
    if (size > max) throw new Problem('图片过大，单张限 20 MB')
    buffers.push(chunk)
  }
  const raw = Buffer.concat(buffers)
  return {
    data: JSON.parse(raw.toString()) as T,
    fingerprint: createHash('sha256').update(raw).digest('hex'),
  }
}
function photo(value: unknown) {
  if (typeof value !== 'string' || !value.startsWith('data:image/png;base64,'))
    throw new Problem('请使用 PNG 裁片')
  const bytes = Buffer.from(value.slice(22), 'base64')
  if (bytes.length > 20 * MiB) throw new Problem('单张图片不能超过 20 MB')
  if (
    bytes.length < 33 ||
    bytes.toString('hex', 0, 8) !== '89504e470d0a1a0a' ||
    !bytes.readUInt32BE(16) ||
    !bytes.readUInt32BE(20)
  )
    throw new Problem('图片格式不正确')
  return bytes
}
function checked(req: TripoRequest) {
  if (
    !req ||
    typeof req.step !== 'string' ||
    !Object.hasOwn(routes, req.step) ||
    typeof req.requestId !== 'string' ||
    !validId.test(req.requestId)
  )
    throw new Problem('无效的建模请求')
  if (req.step !== 'views' && !details.includes(req.faces!)) throw new Problem('请选择代理精度')
  const list = directions.filter((k) => req.images?.[k] !== undefined)
  if (
    list[0] !== 'front' ||
    list.length !== Object.keys(req.images).length ||
    (req.step === 'multi' ? list.length < 2 : list.length !== 1)
  )
    throw new Problem('单图只需一张裁片，多视图需要正面和至少一个其他方向')
  return list.map((k) => ({ dir: k, bytes: photo(req.images[k]) }))
}
function message(e: unknown, fallback: string) {
  return e instanceof Problem ? e.message : fallback
}
function problemCode(code: unknown) {
  return typeof code === 'number' && Number.isSafeInteger(code) && code !== 0 ? '（' + code + '）' : ''
}

export function createTripoBridge(root: string, request: typeof fetch = fetch) {
  const jobs = new Map<string, Job>()
  async function call(path: string, key: string, body?: FormData | object) {
    const form = body instanceof FormData
    const r = await request(service + path, {
      method: body ? 'POST' : 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(body ? 90000 : 30000),
      headers: {
        Authorization: 'Bearer ' + key,
        ...(body && !form ? { 'Content-Type': 'application/json' } : {}),
      },
      body: form ? body : body ? JSON.stringify(body) : undefined,
    })
    const response = (await r.json()) as { code: number; data?: Provider }
    if (!r.ok || response.code !== 0) {
      if (r.status >= 500 || r.status === 408) throw Error()
      const info =
        r.status === 401 || r.status === 403
          ? 'Tripo 鉴权失败'
          : r.status === 429
            ? 'Tripo 繁忙，请稍后再查'
            : r.status === 402
              ? 'Tripo 余额不足'
              : 'Tripo 拒绝请求'
      throw new Problem(info + problemCode(response.code || r.status))
    }
    if (!response.data) throw Error()
    return response.data
  }
  async function submit(job: Job, key: string, req: TripoRequest, files: ReturnType<typeof checked>) {
    const t = job.ticket
    const inputs: Record<string, string>[] = []
    try {
      for (const { dir, bytes } of files) {
        t.message = '上传裁片 ' + (inputs.length + 1) + ' / ' + files.length
        const data = new FormData()
        data.append('file', new Blob([new Uint8Array(bytes)], { type: 'image/png' }), dir + '.png')
        const token = (await call('/files', key, data)).file_token
        if (typeof token !== 'string' || !token) throw new Problem('上传失败，未获得文件凭证')
        inputs.push({ [dir]: token })
      }
    } catch (e) {
      t.status = 'failed'
      t.message = message(e, '未能上传到 Tripo') + '，没有提交生成任务'
      return
    }
    t.message = '提交到 Tripo…'
    const payload = req.step === 'multi' ? { inputs } : { input: inputs[0].front }
    if (req.step !== 'views')
      Object.assign(payload, {
        model: tripoModel,
        texture: false,
        pbr: false,
        face_limit: req.faces,
        ...(quality(req.faces!).ultra ? { geometry_quality: 'detailed' } : {}),
      })
    try {
      // Never retry this POST, even on a timeout. Queries and downloads
      // below cannot create another billed task.
      const result = await call('/generation/' + routes[req.step], key, payload)
      if (!result.task_id || !validId.test(result.task_id)) throw Error()
      t.taskId = result.task_id
      t.status = 'waiting'
      t.message = '已提交，等待 Tripo'
    } catch (e) {
      t.status = e instanceof Problem ? 'failed' : 'uncertain'
      t.message = message(e, '提交结果未知，可能已计费。请先在 Tripo 查询任务，勿重复提交。')
    }
  }
  async function query(job: Job, key: string, first?: Provider) {
    const t = job.ticket
    const r = first ?? (await call('/tasks/' + t.taskId, key))
    if (r.task_id !== t.taskId || (r.type && r.type !== routes[t.step].replaceAll('-', '_')))
      throw new Problem('Tripo 返回的任务不匹配')
    if (Number.isFinite(r.credits_consumed)) t.credits = r.credits_consumed
    if (Number.isFinite(r.progress)) t.progress = Math.min(100, Math.max(0, Math.floor(r.progress!)))
    if (r.files_expired || ['banned', 'expired', 'failed', 'cancelled'].includes(r.status ?? '')) {
      t.status = 'failed'
      t.message = r.files_expired ? '结果已过期' : 'Tripo 任务未完成' + problemCode(r.error_code)
      return
    }
    if (r.status !== 'success') {
      t.status = r.status === 'running' ? 'running' : 'waiting'
      t.message =
        t.status === 'running'
          ? 'Tripo 生成中'
          : r.status === 'queued'
            ? 'Tripo 排队中'
            : '等待 Tripo 更新状态'
      return
    }
    const output = r.output
    const links: Job['links'] = {}
    if (t.step === 'views') {
      for (const k of directions) {
        const link = output?.generate_multiview_image?.[k + '_view_url']
        if (link) links[k] = link
      }
      if (!links.front || Object.keys(links).length < 2)
        throw new Problem('Tripo 结果缺少正面或其他视图，请恢复查询')
    } else {
      if (!output?.model_url) throw new Problem('暂未取得 GLB 地址，请恢复查询')
      links.model = output.model_url
    }
    job.links = links
    t.assets = Object.keys(links) as Asset[]
    t.status = 'ready'
    t.progress = 100
    t.message = '已生成'
  }
  async function download(link: string, model: boolean) {
    const url = new URL(link)
    if (
      url.protocol !== 'https:' ||
      url.port ||
      url.username ||
      url.password ||
      !/\.(tripo3d\.(ai|com)|tripo\.ai|amazonaws\.com|aliyuncs\.com|myqcloud\.com)$/i.test(url.hostname)
    )
      throw new Problem('Tripo 返回了未识别的下载域名，请保留任务号')
    const r = await request(url, { signal: AbortSignal.timeout(120000), redirect: 'error' })
    if (!r.ok || !r.body) throw new Problem('下载失败，请恢复查询获取新链接')
    const max = (model ? 150 : 20) * MiB
    const reader = r.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    for (;;) {
      const part = await reader.read()
      if (part.done) break
      total += part.value.length
      if (total > max) {
        await reader.cancel()
        throw new Problem('返回文件超过本机接收上限，请凭任务号另存')
      }
      chunks.push(part.value)
    }
    const bytes = Buffer.concat(chunks)
    const mime = model
      ? bytes.toString('ascii', 0, 4) === 'glTF'
        ? 'model/gltf-binary'
        : ''
      : bytes.toString('hex', 0, 8) === '89504e470d0a1a0a'
        ? 'image/png'
        : bytes.toString('hex', 0, 3) === 'ffd8ff'
          ? 'image/jpeg'
          : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
            ? 'image/webp'
            : ''
    if (!mime) throw new Problem(model ? '结果不是 GLB 文件' : '视图格式不正确')
    return { bytes, mime }
  }

  return async function handle(req: IncomingMessage, res: ServerResponse, pathname: string, method: string) {
    if (!pathname.startsWith(tripoPath + '/')) return false
    const path = pathname.slice(tripoPath.length)
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    function send(status: number, body: unknown) {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify(body))
      return true
    }
    const { host, origin } = req.headers
    if (
      !host ||
      !['127.0.0.1', '::ffff:127.0.0.1', '::1'].includes(req.socket.remoteAddress ?? '') ||
      !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host) ||
      (origin && origin !== 'http://' + host && origin !== 'https://' + host) ||
      (req.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(req.headers['sec-fetch-site']))
    )
      return send(403, { error: '仅限本机工作台' })
    const key = keyFrom(root)
    if (method === 'GET' && path === '/status') return send(200, { ready: !!key, model: tripoModel })
    if (!key) return send(503, { error: '未配置 TRIPO_API_KEY' })
    if (method === 'POST' && (path === '/jobs' || path === '/recover')) {
      if (!origin || req.headers['content-type']?.split(';')[0] !== 'application/json')
        return send(403, { error: '请在工作台确认发送' })
      try {
        if (path === '/recover') {
          // A user-supplied task number can only trigger a read under this
          // account. No uploads, URL inputs, generation or account listing.
          const { data } = await read<{ taskId: string }>(req, 1024)
          if (typeof data?.taskId !== 'string' || !validId.test(data.taskId))
            return send(400, { error: '请填写完整的 Tripo 任务号' })
          const found = await call('/tasks/' + data.taskId, key)
          const step = (Object.keys(routes) as Ticket['step'][]).find(
            (k) => routes[k].replaceAll('-', '_') === found.type,
          )
          if (!step || found.task_id !== data.taskId)
            return send(400, { error: '这个任务不是可用的建模或补图任务' })
          const ticket: Ticket = {
            id: randomUUID(),
            step,
            taskId: data.taskId,
            status: 'waiting',
            message: '查询中',
          }
          const job: Job = { ticket, fingerprint: '', links: {} }
          await query(job, key, found)
          jobs.set(ticket.id, job)
          return send(200, ticket)
        }
        const { data, fingerprint } = await read<TripoRequest & { confirm?: boolean }>(req)
        if (data?.confirm !== true) return send(403, { error: '请确认本次云端生成与费用' })
        const files = checked(data)
        const existing = jobs.get(data.requestId)
        if (existing)
          return existing.fingerprint === fingerprint
            ? send(202, existing.ticket)
            : send(409, { error: '请求号已使用，请检查原任务' })
        const ticket: Ticket = { id: data.requestId, step: data.step, status: 'sending', message: '准备上传' }
        const job: Job = { ticket, fingerprint, links: {} }
        jobs.set(ticket.id, job)
        void submit(job, key, data, files)
        return send(202, ticket)
      } catch (e) {
        return send(400, {
          error: message(
            e,
            path === '/recover' ? '无法找回该任务，请核对任务号与网络' : '请检查请求内容与图片格式',
          ),
        })
      }
    }
    const route = /^\/jobs\/([a-z0-9-]+)(?:\/(front|back|left|right|model))?$/i.exec(path)
    const job = route && jobs.get(route[1])
    if (!route || !job || method !== 'GET')
      return send(404, { error: '本机任务不存在或服务已重启，请凭任务号查询 Tripo' })
    try {
      if (!route[2]) {
        if (job.ticket.taskId && job.ticket.status !== 'failed') {
          job.query ??= query(job, key).finally(() => {
            job.query = undefined
          })
          await job.query
        }
        return send(200, job.ticket)
      }
      const link = job.links[route[2] as Asset]
      if (!link || job.ticket.status !== 'ready') return send(404, { error: '暂无这个结果' })
      const { mime, bytes } = await download(link, route[2] === 'model')
      res.writeHead(200, { 'Content-Type': mime, 'Content-Length': bytes.length })
      res.end(bytes)
      return true
    } catch (e) {
      return send(502, { error: message(e, 'Tripo 连接中断，请恢复查询，无需重新生成') })
    }
  }
}
