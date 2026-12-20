import { newCanvas } from '../../shotImages.ts'
import type { ElementImage, Entry } from '../document.ts'
import {
  directions,
  defaultFaces,
  quality,
  tripoPath,
  viewNames,
  type Ticket,
  type Direction,
  type TripoRequest,
  type TripoStep,
  type Views,
  type Detail,
} from './cloud.ts'
import type { Area } from '../../shot.ts'
import type { Part, Rig } from './model.ts'
import { normalEdges, rememberFit, mappedPoints, overlap, silhouetteOf } from './match.ts'
import { readSilhouette } from '../subject/field.ts'

export type Step = TripoStep | 'nb3'
export type Plan = {
  requestId: string
  step: Step
  faces: Detail
  images: Views
  notes?: string
  guides?: Views
  title: string
  detail: string
}
export type Receipt = { id: string; taskId?: string; credits?: number; message: string; progress?: number }
export type Draft = {
  image: ElementImage
  views: Views
  previousViews?: Views
  status: 'idle' | 'confirm' | 'running' | 'paused' | 'error' | 'candidate'
  message: string
  started?: number
  plan?: Plan
  receipt?: Receipt
  before?: Rig
  candidate?: Part
  returnPart?: number
  file?: Blob
}
export function currentDraft(draft: Draft, entry: Entry) {
  return (
    draft.image.pixels === entry.image?.pixels &&
    // An independent map or a light edit can change shading during a long
    // job. Adoption keeps those values. Only reject conflicting geometry.
    (!(draft.plan || draft.candidate) ||
      (draft.before?.parts === entry.subject?.rig?.parts &&
        draft.before?.eye === entry.subject?.rig?.eye &&
        draft.before?.grounded === entry.subject?.rig?.grounded))
  )
}
export function crop(image: ElementImage) {
  const c = image.pixels,
    scale = Math.min(1, 2048 / Math.max(c.width, c.height))
  const target = newCanvas(
    Math.max(1, Math.round(c.width * scale)),
    Math.max(1, Math.round(c.height * scale)),
  )
  target.getContext('2d')!.drawImage(c, 0, 0, target.width, target.height)
  return target.toDataURL()
}
export function planFor(
  step: Step,
  image: ElementImage,
  views: Views = {},
  faces: Detail = defaultFaces,
  options?: { notes?: string; guides?: boolean },
): Plan {
  if (step !== 'nb3' && (options?.notes || options?.guides))
    throw Error('只有 NB3 补图支持结构说明和参考视图')
  const notes = options?.notes?.trim()
  if (notes && notes.length > 600) throw Error('结构说明请控制在 600 字以内')
  const guides = options?.guides ? { ...views } : undefined
  if (guides && !directions.some((k) => guides[k])) throw Error('请先准备指定主体的设定视图')
  const images = step === 'multi' ? { ...views } : { front: crop(image) }
  if (!images.front || (step === 'multi' && directions.filter((d) => images[d]).length < 2))
    throw Error('请放入正面和至少一个其他方向的参考图')
  const title = {
    views: 'Tripo 补四视图',
    nb3: 'NB3 补四视图',
    single: 'Tripo 单图建模',
    multi: 'Tripo 多视图建模',
  }[step]
  const detail =
    step === 'nb3'
      ? '发送当前主体裁片' +
        (guides ? '和 ' + directions.filter((k) => guides[k]).length + ' 张参考视图' : '') +
        '到 RunningHub，生成一张 2K 四宫格。可能计费，金额未知。' +
        (notes ? ' 补全说明「' + notes + '」' : '')
      : step === 'views'
        ? '发送这张主体裁片到 Tripo，预计 10 积分。检查视图后另行决定是否建模。'
        : '发送所示 ' +
          Object.values(images).filter(Boolean).length +
          ' 张图到 Tripo H3.1，生成无纹理 GLB，上限 ' +
          faces / 10000 +
          ' 万面，' +
          quality(faces).label +
          '。预计 ' +
          quality(faces).credits +
          ' 积分。最终以服务回执为准。'
  return { requestId: crypto.randomUUID(), step, images, faces, title, detail, notes, guides }
}
export function planImages(plan: Plan) {
  return directions
    .flatMap((k) =>
      plan.images[k]
        ? [{ src: plan.images[k]!, label: plan.step === 'multi' ? viewNames[k] : '主体裁片' }]
        : [],
    )
    .concat(
      directions.flatMap((k) =>
        plan.guides?.[k] ? [{ src: plan.guides[k]!, label: '参考 · ' + viewNames[k] }] : [],
      ),
    )
}
export async function viewImage(file: Blob, layout: Direction | 'sheet' | 'three'): Promise<Views> {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type)) throw Error('视图请用 PNG、JPEG 或 WebP')
  const bitmap = await createImageBitmap(file)
  try {
    const isGrid = layout === 'sheet',
      cols = isGrid ? 2 : layout === 'three' ? 3 : 1
    const width = bitmap.width / cols,
      height = bitmap.height / (isGrid ? 2 : 1)
    if (width < 2 || height < 2) throw Error('视图尺寸过小')
    const names: readonly Direction[] = isGrid
      ? directions
      : layout === 'three'
        ? ['front', 'left', 'back']
        : [layout]
    const views: Views = {}
    const scale = Math.min(1, 2048 / Math.max(width, height))
    for (const [i, name] of names.entries()) {
      const c = newCanvas(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)))
      c.getContext('2d')!.drawImage(
        bitmap,
        (i % cols) * width,
        Math.floor(i / cols) * height,
        width,
        height,
        0,
        0,
        c.width,
        c.height,
      )
      views[name] = c.toDataURL()
    }
    return views
  } finally {
    bitmap.close()
  }
}
export function candidateFor(draft: Draft, entry: Entry, part: Part) {
  if (!currentDraft(draft, entry) || draft.status !== 'candidate' || draft.candidate !== part)
    throw Error('素材、蒙版或模型已变化，请重新检查候选')
  return part
}
export function matchFile(
  file: Blob,
  name: string,
  image: ElementImage,
  kind: 'file' | 'tripo' | 'sample',
  signal: AbortSignal,
  working = false,
  normal?: import('../subject/types.ts').NormalMap,
) {
  const field = readSilhouette(image.pixels)
  let cue: Float32Array | undefined
  if (!working && normal?.sourceId === image.source.id) {
    const g = newCanvas(field.width, field.height).getContext('2d')!
    const b = normal.bounds,
      a = image.bounds
    g.drawImage(
      normal.pixels,
      ((b.x - a.x) * field.width) / a.width,
      ((b.y - a.y) * field.height) / a.height,
      (b.width * field.width) / a.width,
      (b.height * field.height) / a.height,
    )
    cue = normalEdges(g.getImageData(0, 0, field.width, field.height).data, field)
  }
  signal.throwIfAborted()
  // Decode and compare full-resolution triangle projections away from the
  // editor thread. Transfer only newly-created buffers, never a live document.
  return new Promise<Part>((resolve, reject) => {
    const worker = new Worker(new URL('./matchWorker.ts', import.meta.url), { type: 'module' })
    const stop = () => {
      signal.removeEventListener('abort', cancel)
      worker.terminate()
    }
    const cancel = () => {
      stop()
      reject(signal.reason)
    }
    signal.addEventListener('abort', cancel, { once: true })
    worker.onmessage = (event: MessageEvent<{ part?: Part; error?: string }>) => {
      stop()
      if (event.data.part) {
        const part = event.data.part
        if (!working) rememberFit(part, field, image.bounds)
        resolve(part)
      } else reject(Error(event.data.error || '模型无法匹配'))
    }
    worker.onerror = () => {
      stop()
      reject(Error('无法启动本机网格匹配，请检查浏览器后重试'))
    }
    try {
      worker.postMessage({ file, name, kind, area: image.bounds, field, working, cue })
    } catch (e) {
      stop()
      reject(e)
    }
  })
}
class JobFailure extends Error {}
export function canResume(error: unknown) {
  return !(error instanceof JobFailure)
}
async function read(path: string, signal: AbortSignal, body?: object) {
  const reply = await fetch(path, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(155000)]),
    cache: 'no-store',
    redirect: 'error',
    ...(body
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : {}),
  })
  if (!reply.ok) {
    const data = await reply.json().catch(() => ({}))
    const note = typeof data.error === 'string' ? data.error : '本机工作台暂时无法取得结果'
    if (reply.status >= 400 && reply.status < 500) throw new JobFailure(note)
    throw Error(note)
  }
  return reply
}
export async function recover(taskId: string, signal: AbortSignal) {
  const t = (await (await read(tripoPath + '/recover', signal, { taskId })).json()) as Ticket
  if (t.taskId !== taskId || !t.id || !['single', 'multi', 'views'].includes(t.step))
    throw new JobFailure('未找到相应建模记录')
  if (t.status === 'failed') throw new JobFailure(t.message)
  const plan: Plan = {
    step: t.step,
    requestId: t.id,
    images: {},
    title: '找回已有任务',
    faces: 100000,
    detail: '',
  }
  const receipt: Receipt = {
    id: t.id,
    taskId,
    message: '找回已有任务',
    credits: t.credits,
    progress: t.progress,
  }
  return { plan, receipt }
}
async function wait(signal: AbortSignal) {
  signal.throwIfAborted()
  return new Promise<void>((resolve, reject) => {
    const cancel = () => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel)
      resolve()
    }, 2000)
    signal.addEventListener('abort', cancel, { once: true })
  })
}
type Result = { file: Blob } | { views: Views }
// Progress, pause and resume operate on the local job identifier. Only the
// explicit initial call may submit a job, never a status or download retry.
export async function runPlan(
  plan: Plan,
  resume: Receipt | undefined,
  progress: (value: Receipt) => void,
  signal: AbortSignal,
): Promise<Result> {
  const { step, images, requestId, faces } = plan
  const nb3 = step === 'nb3'
  const base = (nb3 ? '/__cg-demo/nb3' : tripoPath) + '/jobs'
  let id = resume?.id
  if (!resume) {
    const input = nb3
      ? {
          purpose: 'proxy-views',
          modelId: 'nano-banana-3',
          requestId,
          count: 1,
          resolution: '2k',
          aspectRatio: '1:1',
          baseImageDataUrl: images.front,
          viewNotes: plan.notes,
          viewGuides: plan.guides,
        }
      : ({ step, images, requestId, faces } satisfies TripoRequest)
    if (!nb3) progress({ id: requestId, message: '连接本机工作台…' })
    const r = await read(base, signal, { ...input, confirm: true })
    const ticket = await r.json()
    id = nb3 ? ticket.jobId : ticket.id
  }
  if (typeof id !== 'string' || !id.match(/^[a-z0-9-]{1,80}$/i) || (!nb3 && id !== requestId))
    throw new JobFailure('提交状态未知，请先检查服务商任务，勿重复提交')
  progress({ ...resume, id, message: '等待任务进度…' })
  const path = base + '/' + id
  const start = performance.now()
  while (performance.now() - start < 20 * 60_000) {
    const body = await (await read(path, signal)).json()
    if (nb3) {
      const c = body.candidates?.[0]
      if (c?.status === 'ready' && /^\/__cg-demo\/nb3\/image\/[a-z0-9-]+$/i.test(c.imageUrl)) {
        const file = await (await read(c.imageUrl, signal)).blob()
        return { views: await viewImage(file, 'sheet') }
      }
      if (body.status === 'failed' || body.status === 'done')
        throw new JobFailure(c?.errorMessage || '未返回四视图')
      progress({ id, message: body.message || '正在生成四视图' })
    } else {
      const t = body as Ticket
      if (t.step !== step || t.id !== id) throw new JobFailure('返回的任务与本次请求不匹配')
      progress({
        id,
        taskId: t.taskId,
        credits: t.credits,
        progress: t.progress,
        message: t.status === 'ready' ? '下载结果…' : t.message,
      })
      if (t.status === 'failed' || t.status === 'uncertain') throw new JobFailure(t.message)
      if (t.status === 'ready') {
        if (step !== 'views') return { file: await (await read(path + '/model', signal)).blob() }
        const views: Views = {}
        for (const k of directions)
          if (t.assets?.includes(k))
            Object.assign(views, await viewImage(await (await read(path + '/' + k, signal)).blob(), k))
        return { views }
      }
    }
    await wait(signal)
  }
  throw Error('等待时间较长，可恢复查询，无需再次计费')
}

// Include geometry beyond the crop in the denominator. Use the same box
// for controls, so off-matte vertices are visible and can be pulled back.
export function comparisonBounds(parts: Part[], bounds: Area) {
  let left = 0,
    right = 1,
    top = 0,
    bottom = 1
  for (const part of parts)
    if (part.enabled) {
      const points = mappedPoints(part, bounds)
      for (let i = 0; i < points.length; i += 3) {
        left = Math.min(left, points[i])
        right = Math.max(right, points[i])
        top = Math.min(top, points[i + 1])
        bottom = Math.max(bottom, points[i + 1])
      }
    }
  const pad = 0.04 * Math.min(bounds.width, bounds.height)
  return {
    x: bounds.x + left * bounds.width - pad,
    y: bounds.y + top * bounds.height - pad,
    width: (right - left) * bounds.width + 2 * pad,
    height: (bottom - top) * bounds.height + 2 * pad,
  }
}
export function difference(parts: Part[], image: ElementImage) {
  const a = image.bounds,
    box = comparisonBounds(parts, a)
  const f = 416 / Math.max(box.width, box.height)
  const w = Math.max(1, Math.round(f * box.width)),
    h = Math.max(1, Math.round(f * box.height))
  const cover = silhouetteOf(parts, box, w, h)
  const pixels = newCanvas(w, h)
  const ctx = pixels.getContext('2d')!
  ctx.drawImage(
    image.pixels,
    ((a.x - box.x) * w) / box.width,
    ((a.y - box.y) * h) / box.height,
    (a.width * w) / box.width,
    (a.height * h) / box.height,
  )
  const src = ctx.getImageData(0, 0, w, h)
  const solid = new Uint8Array(w * h)
  for (let i = 0; i < solid.length; i++) solid[i] = src.data[i * 4 + 3] >= 64 ? 1 : 0
  for (let i = 0; i < solid.length; i++) {
    if (solid[i] && !cover[i]) src.data.set([255, 169, 87, 255], 4 * i)
    else if (!solid[i] && cover[i]) src.data.set([166, 144, 255, 255], 4 * i)
    else if (cover[i] && (!cover[i - 1] || !cover[i + 1] || !cover[i - w] || !cover[i + w]))
      src.data.set([82, 251, 203, 255], 4 * i)
  }
  ctx.putImageData(src, 0, 0)
  return { pixels, box, percent: (100 * overlap(solid, cover)).toFixed(1) }
}
