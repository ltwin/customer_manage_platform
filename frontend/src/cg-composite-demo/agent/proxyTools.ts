import { asCanvas, newCanvas } from '../shotImages.ts'
import type { Entry } from '../composition/document.ts'
import type { CompositionTools } from '../composition/useComposition.ts'
import { directions, details, type Detail } from '../composition/proxy/cloud.ts'
import { activeRig, enableModel, eyeFor, withPart } from '../composition/proxy/geometry.ts'
import { fitModel } from '../composition/proxy/match.ts'
import type { Pose, Rig } from '../composition/proxy/model.ts'
import { readSilhouette } from '../composition/subject/field.ts'
import {
  candidateFor,
  currentDraft,
  difference,
  planFor,
  planImages,
  viewImage,
  type Draft,
} from '../composition/proxy/requests.ts'
import { bool, choice, keys, number, string, type Args } from './args.ts'
import type { Session } from './host.ts'
import type { materials } from './references.ts'

export function proxyContext(e: Entry, draft?: Draft) {
  const rig = e.subject?.rig
  if (!rig && !draft) return
  return {
    active: !!activeRig(e),
    fallback: e.subject?.beforeModel,
    meshDepth: rig?.depth,
    grounded: rig?.grounded,
    normals: rig?.normals,
    occlusion: rig?.occlusion,
    fringe: rig?.fringe,
    transmission: rig?.transmission,
    parts: rig?.parts.map((p, i) => ({
      part: i + 1,
      enabled: p.enabled,
      source: p.asset.source,
      triangles: p.asset.indices.length / 3,
      pose: p.pose,
      controls: p.pins.length,
    })),
    views: directions.filter((k) => draft?.views[k]),
    status: draft?.status,
    stale: draft ? !currentDraft(draft, e) : false,
    candidateFaces: draft?.candidate && draft.candidate.asset.indices.length / 3,
  }
}
export async function inspectProxy(e: Entry, draft: Draft | undefined, type: string) {
  if (!e.image) throw Error('请选择一个图像主体')
  if (draft && !currentDraft(draft, e)) throw Error('候选与当前主体不匹配')
  if (type === 'proxy_views') {
    const sheet = newCanvas(768, 768)
    if (!draft || !directions.some((k) => draft.views[k])) throw Error('没有建模视图')
    const ctx = sheet.getContext('2d')!
    for (const [i, k] of directions.entries()) {
      const url = draft.views[k]
      if (!url) continue
      const image = await asCanvas(url)
      const f = 384 / Math.max(image.width, image.height)
      ctx.drawImage(
        image,
        (i % 2) * 384 + 192 - (image.width * f) / 2,
        Math.floor(i / 2) * 384 + 192 - (image.height * f) / 2,
        image.width * f,
        image.height * f,
      )
    }
    return sheet
  }
  const parts = draft?.candidate ? [draft.candidate] : e.subject?.rig?.parts
  if (!parts?.length) throw Error('当前没有模型代理或候选')
  return difference(parts, e.image).pixels
}
const poseLimits: Record<keyof Pose, [number, number]> = {
  x: [-1, 1],
  y: [-1, 1],
  z: [-1.5, 1.5],
  scale: [0.02, 2.5],
  width: [0.05, 2.5],
  height: [0.05, 2.5],
  depth: [0.01, 3],
  yaw: [-180, 180],
  pitch: [-180, 180],
  roll: [-180, 180],
}
export function adjustProxy(e: Entry, a: Args, eye: Rig['eye']) {
  const rig = e.subject?.rig
  if (!e.image || !rig) throw Error('此主体还没有已采用的模型')
  const fields = ['occlusion', 'normals', 'fringe', 'transmission'] as const
  const poseKeys = Object.keys(poseLimits) as (keyof Pose)[]
  keys(
    a,
    'subject',
    'active',
    'part',
    'meshDepth',
    'grounded',
    'enabled',
    'realign',
    ...fields,
    ...poseKeys,
    'pin',
  )
  const next = { ...rig }
  for (const k of fields) if (a[k] !== undefined) next[k] = number(a, k, 0, 1)
  if (a.grounded !== undefined) next.grounded = bool(a, 'grounded')
  if (a.meshDepth !== undefined) next.depth = bool(a, 'meshDepth')
  if (a.part !== undefined || [...poseKeys, 'realign', 'enabled', 'pin'].some((k) => a[k] !== undefined)) {
    const index =
      a.part === undefined && rig.parts.length === 1 ? 0 : number(a, 'part', 1, rig.parts.length) - 1
    if (!Number.isInteger(index)) throw Error('请指定有效部件号')
    const old = rig.parts[index]
    let p = { ...old }
    if (a.realign !== undefined && bool(a, 'realign')) {
      p = fitModel(old.asset, readSilhouette(e.image.pixels), e.image.bounds)
      next.eye = eye
    }
    p.pose = { ...p.pose }
    for (const k of poseKeys) if (a[k] !== undefined) p.pose[k] = number(a, k, ...poseLimits[k])
    if (a.pin !== undefined) {
      if (!Array.isArray(a.pin) || a.pin.length !== 6) throw Error('控制点需要 x, y, dx, dy, dz, radius')
      const v: Args = { ...a.pin }
      p.pins = [
        ...p.pins,
        {
          x: number(v, '0', 0, 1),
          y: number(v, '1', 0, 1),
          dx: number(v, '2', -1, 1),
          dy: number(v, '3', -1, 1),
          dz: number(v, '4', -1, 1),
          radius: number(v, '5', 0.02, 1),
        },
      ]
    }
    if (a.enabled !== undefined) p.enabled = bool(a, 'enabled')
    next.parts = rig.parts.map((part, i) => (i === index ? p : part))
    if (!next.parts.some((p) => p.enabled)) throw Error('请保留一个选中部件，停用整个模型请用 active=false')
  }
  const updated = { ...e, subject: { ...e.subject, rig: next } }
  return a.active === undefined ? updated : enableModel(updated, bool(a, 'active'))
}

export async function proxyAction(
  c: CompositionTools,
  id: string,
  tool: string,
  a: Args,
  session: Session,
  refs: ReturnType<typeof materials>,
) {
  const jobs = c.proxies!,
    entry = c.doc.entries[id],
    draft = jobs.drafts[id]
  if (!entry?.image || !jobs) throw Error('请选择 3D 场景的图像主体')
  const eye = eyeFor(c.objects, id, c.frame?.camera)
  function reveal() {
    c.choose([id])
    c.openSubject('mesh', [id])
  }
  if (tool === 'set_proxy_view') {
    keys(a, 'subject', 'view', 'reference')
    const view = choice(a, 'view', [...directions, 'three'] as const)
    const next = jobs.read(id, entry)
    const url = await refs.image(string(a, 'reference'))
    const blob = await new Promise<Blob>((resolve, reject) =>
      url.toBlob((b) => (b ? resolve(b) : reject(Error('无法读取参考图')))),
    )
    const data = await viewImage(blob, view)
    await session.beforeWrite()
    const views = { ...next.views, ...data }
    jobs.setViews(id, entry, views)
    reveal()
    return { subject: a.subject, views: Object.keys(views) }
  }
  if (tool === 'resume_proxy') {
    keys(a, 'subject')
    if (draft?.status !== 'paused' || !draft.receipt) throw Error('没有可恢复的查询')
    reveal()
    const result = await jobs.execute(id, entry, { resume: true })
    if (!result) throw Error('未得到结果，请检查任务状态，不要再次生成')
    return {
      subject: a.subject,
      status: result.candidate ? '待采用' : '待检查视图',
      credits: result.receipt?.credits,
    }
  }
  if (tool === 'generate_proxy') {
    keys(a, 'subject', 'step', 'faces')
    const step = choice(a, 'step', ['single', 'multi', 'nb3', 'views'])
    const faces = a.faces === undefined ? 100000 : (number(a, 'faces', 100000, 1000000) as Detail)
    if (!details.includes(faces)) throw Error('面数只支持 100000、350000 或 1000000')
    const d = jobs.read(id, entry)
    if (d.status !== 'idle') throw Error('请先处理已有任务或候选，不要重复提交')
    const plan = planFor(step, entry.image, d.views, faces)
    await session.confirm({
      title: plan.title,
      detail: plan.detail,
      images: planImages(plan),
      options: ['确认发送并生成'],
      paid: true,
    })
    await session.beforeWrite()
    reveal()
    const result = await jobs.execute(id, entry, { plan })
    if (!result) throw Error('未得到候选，请查看模型面板并恢复查询，勿重复提交')
    return {
      subject: a.subject,
      step,
      status: result.candidate ? '待采用' : '待检查视图',
      views: directions.filter((k) => result.views[k]),
      triangles: result.candidate && result.candidate.asset.indices.length / 3,
      credits: result.receipt?.credits,
    }
  }
  if (tool === 'apply_proxy') {
    keys(a, 'subject', 'append')
    if (!draft?.candidate) throw Error('没有等待采用的模型')
    const part = candidateFor(draft, entry, draft.candidate)
    const append = a.append !== undefined && bool(a, 'append')
    const next = withPart(entry, part, eye, append)
    const diff = difference(next.subject!.rig!.parts, entry.image)
    await session.confirm({
      title: append ? '叠加模型部件' : '采用模型代理',
      detail:
        '轮廓重合 ' +
        diff.percent +
        '%。橙色缺少几何，紫色超出原片。请检查侧面和厚度。保留原片及已有投影开关。',
      images: [{ src: diff.pixels.toDataURL(), label: '轮廓对比' }],
      options: ['确认采用模型'],
    })
    await session.beforeWrite()
    c.patch([id], () => next, '助手 · 采用几何代理')
    jobs.clear(id)
    reveal()
    return { subject: a.subject, updated: true, overlap: Number(diff.percent), status: '已采用' }
  }
  const next = adjustProxy(entry, a, eye)
  c.patch([id], () => next, '助手 · 调整模型代理')
  reveal()
  return { subject: a.subject, updated: true, proxy: proxyContext(next, draft) }
}
