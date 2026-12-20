import { featureProof, registerPairs, type Pair } from '../composition/proxy/landmarks.ts'
import { asCanvas, newCanvas } from '../shotImages.ts'
import type { Entry } from '../composition/document.ts'
import type { CompositionTools } from '../composition/useComposition.ts'
import { directions, details, defaultFaces, type Detail } from '../composition/proxy/cloud.ts'
import { activeRig, enableModel, eyeFor, withPart } from '../composition/proxy/geometry.ts'
import { fitModel } from '../composition/proxy/match.ts'
import { checkPart, influence, putPin, remapHandle } from '../composition/proxy/edit.ts'
import { repairProof } from '../composition/proxy/repairProof.ts'
import { cutRegion, solids, solidPart, replacePart, type Solid } from '../composition/proxy/repair.ts'
import { modes, type FusionMode } from '../composition/proxy/model.ts'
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
import { bool, choice, keys, number, string, point, type Args } from './args.ts'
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
    fusion: rig?.fusion ?? 'auto',
    paired: e.subject?.normal === 'map',
    detail: rig?.detail ?? 1,
    detailScale: rig?.scale ?? 1,
    spatial: rig?.spatial !== false,
    painted: rig?.influence?.length ?? 0,
    paintLocked: !!rig?.protectPaint,
    occlusion: rig?.occlusion,
    fringe: rig?.fringe,
    transmission: rig?.transmission,
    parts: rig?.parts.map((p, i) => ({
      part: i + 1,
      enabled: p.enabled,
      source: p.asset.source,
      triangles: p.asset.indices.length / 3,
      pose: p.pose,
      localTransform: p.placement?.matrix,
      name: p.name,
      hasPriorCorrections: !!p.placement?.prior,
      controls: p.pins.length,
      shapeLocked: !!p.locked,
      partCast: p.cast !== false,
      partShade: p.shade !== false,
      partBlock: p.block !== false,
      hiddenFaces: p.original ? (p.original.indices.length - p.asset.indices.length) / 3 : 0,
      pinBounds: e.image?.bounds ?? p.bounds,
      pins: p.pins.map((pin) => remapHandle(pin, p.bounds, e.image?.bounds ?? p.bounds)),
    })),
    alternateViews: !!draft?.previousViews,
    views: directions.filter((k) => draft?.views[k]),
    status: draft?.status,
    stale: draft ? !currentDraft(draft, e) : false,
    replacePart: draft?.returnPart === undefined ? undefined : draft.returnPart + 1,
    candidateFaces: draft?.candidate && draft.candidate.asset.indices.length / 3,
  }
}
export async function inspectProxy(e: Entry, draft: Draft | undefined, type: string) {
  if (!e.image) throw Error('请选择一个图像主体')
  if (draft && !currentDraft(draft, e)) throw Error('候选与当前主体不匹配')
  if (type === 'proxy_features') {
    const parts = e.subject?.rig?.parts
    if (!parts?.some((p) => p.enabled)) throw Error('请先采用模型代理')
    return featureProof(parts, e.image)
  }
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
    'partCast',
    'partShade',
    'partBlock',
    'fusion',
    'detail',
    'detailScale',
    'spatial',
    'fixed',
    'pinIndex',
    'removePin',
    'landmarks',
    'reach',
    ...poseKeys,
    'pin',
  )
  if (a.reach !== undefined && a.landmarks === undefined) throw Error('请提供特征点')
  if (
    a.landmarks !== undefined &&
    (a.part === undefined ||
      Object.keys(a).some((k) => !['subject', 'part', 'landmarks', 'reach', 'version'].includes(k)))
  )
    throw Error('请单独为一个部件校正特征点')
  const next = { ...rig }
  for (const k of fields) if (a[k] !== undefined) next[k] = number(a, k, 0, 1)
  if (a.fusion !== undefined) next.fusion = choice(a, 'fusion', Object.keys(modes) as FusionMode[])
  if (a.detail !== undefined) next.detail = number(a, 'detail', 0, 2)
  if (a.detailScale !== undefined) next.scale = number(a, 'detailScale', 0.25, 4)
  if (a.spatial !== undefined) next.spatial = bool(a, 'spatial')
  if (a.grounded !== undefined) {
    if (rig.parts.some((p) => p.locked && p.enabled)) throw Error('存在已锁定部件，保留原支撑面')
    next.grounded = bool(a, 'grounded')
  }
  if (a.meshDepth !== undefined) next.depth = bool(a, 'meshDepth')
  if (a.fixed !== undefined && a.pin === undefined) throw Error('请指定固定点')
  if (a.pinIndex !== undefined && a.pin === undefined) throw Error('请提供控制点新值')
  if (a.removePin !== undefined && a.pin !== undefined) throw Error('移除和修改控制点请分开操作')
  if (
    a.part !== undefined ||
    [...poseKeys, 'realign', 'enabled', 'pin', 'removePin', 'partCast', 'partShade', 'partBlock'].some(
      (k) => a[k] !== undefined,
    )
  ) {
    const index =
      a.part === undefined && rig.parts.length === 1 ? 0 : number(a, 'part', 1, rig.parts.length) - 1
    if (!Number.isInteger(index)) throw Error('请指定有效部件号')
    const old = rig.parts[index]
    checkPart(old)
    let p = { ...old }
    if (a.realign !== undefined && bool(a, 'realign')) {
      p = {
        ...old,
        ...fitModel(old.asset, readSilhouette(e.image.pixels), e.image.bounds),
        enabled: old.enabled,
        id: old.id,
        placement: undefined,
        seatFrom: undefined,
      }
      if (rig.parts.some((q) => q.locked && q.enabled)) throw Error('其他部件已锁定，保留原匹配机位')
      next.eye = eye
    }
    p.pose = { ...p.pose }
    for (const k of poseKeys) if (a[k] !== undefined) p.pose[k] = number(a, k, ...poseLimits[k])
    if (a.pin !== undefined) {
      if (!Array.isArray(a.pin) || a.pin.length !== 6) throw Error('控制点需要 x, y, dx, dy, dz, radius')
      const v: Args = { ...a.pin }
      const i = a.pinIndex === undefined ? p.pins.length : number(a, 'pinIndex', 1, p.pins.length) - 1
      const fixed = a.fixed === undefined ? !!p.pins[i]?.fixed : bool(a, 'fixed')
      p = putPin(
        p,
        i,
        remapHandle(
          {
            fixed,
            x: number(v, '0', 0, 1),
            y: number(v, '1', 0, 1),
            dx: number(v, '2', -1, 1),
            dy: number(v, '3', -1, 1),
            dz: number(v, '4', -1, 1),
            radius: number(v, '5', 0.02, 1),
          },
          e.image.bounds,
          p.bounds,
        ),
      )
      if (fixed && (p.pins[i].dx || p.pins[i].dy || p.pins[i].dz)) throw Error('固定点位移必须为零')
    }
    if (a.removePin !== undefined) p = putPin(p, number(a, 'removePin', 1, p.pins.length) - 1)
    if (a.landmarks !== undefined) {
      if (!p.enabled || !Array.isArray(a.landmarks)) throw Error('请为启用部件提供特征点列表')
      p = registerPairs(
        p,
        e.image.bounds,
        a.landmarks as Pair[],
        a.reach === undefined ? 0.18 : number(a, 'reach', 0.02, 1),
      )
    }
    if (a.partCast !== undefined) p.cast = bool(a, 'partCast')
    if (a.partShade !== undefined) p.shade = bool(a, 'partShade')
    if (a.partBlock !== undefined) p.block = bool(a, 'partBlock')
    if (a.enabled !== undefined) p.enabled = bool(a, 'enabled')
    next.parts = rig.parts.map((part, i) => (i === index ? p : part))
    if (!next.parts.some((p) => p.enabled)) throw Error('请保留一个选中部件，停用整个模型请用 active=false')
  }
  const updated = { ...e, subject: { ...e.subject, rig: next } }
  return a.active === undefined ? updated : enableModel(updated, bool(a, 'active'))
}

export function paintInfluence(entry: Entry, a: Args) {
  keys(a, 'subject', 'action', 'points', 'radius', 'opacity', 'softness')
  const prefer = choice(a, 'action', ['model', 'photo', 'reset', 'clear'] as const)
  if (prefer === 'clear') return influence(entry)
  if (!Array.isArray(a.points) || !a.points.length || a.points.length > 128)
    throw Error('每笔请提供 1 至 128 个裁片坐标')
  return influence(entry, {
    prefer,
    points: a.points.map(point),
    radius: number(a, 'radius', 0.001, 0.5),
    softness: a.softness === undefined ? 0.65 : number(a, 'softness', 0, 1),
    opacity: a.opacity === undefined ? 1 : number(a, 'opacity', 0.01, 1),
    erase: prefer === 'reset',
  })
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
  if (tool === 'add_proxy_part') {
    keys(a, 'subject', 'kind')
    if (draft && draft.status !== 'idle') throw Error('请先处理已有候选')
    const kind = choice(a, 'kind', Object.keys(solids) as Solid[])
    const next = withPart(entry, solidPart(kind, entry.image.bounds, !entry.subject?.rig), eye, true)
    c.patch([id], () => next, '助手 · 添加' + solids[kind] + '代理')
    reveal()
    return { subject: a.subject, part: next.subject!.rig!.parts.length, proxy: proxyContext(next, draft) }
  }
  if (tool === 'set_proxy_view') {
    keys(a, 'subject', 'view', 'reference')
    if (a.view === 'swap') {
      if (a.reference !== undefined) throw Error('交换视图时无需参考图编号')
      jobs.swapViews(id, entry)
      reveal()
      return { subject: a.subject, views: Object.keys(draft!.previousViews!) }
    }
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
    keys(a, 'subject', 'step', 'faces', 'notes', 'guides')
    const step = choice(a, 'step', ['single', 'multi', 'nb3', 'views'])
    const faces = a.faces === undefined ? defaultFaces : (number(a, 'faces', 100000, 2000000) as Detail)
    if (!details.includes(faces)) throw Error('面数只支持 100000、350000、1000000 或 2000000')
    const d = jobs.read(id, entry)
    if (d.status !== 'idle') throw Error('请先处理已有任务或候选，不要重复提交')
    const plan = planFor(step, entry.image, d.views, faces, {
      notes: a.notes === undefined ? undefined : string(a, 'notes', 600),
      guides: a.guides === undefined ? false : bool(a, 'guides'),
    })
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
    if (draft.returnPart !== undefined && append) throw Error('外部修形只回装到原部件')
    const next =
      draft.returnPart === undefined
        ? withPart(entry, part, eye, append)
        : enableModel(replacePart(entry, draft.returnPart, part), true)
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
  if (tool === 'repair_proxy') {
    keys(a, 'subject', 'part', 'action', 'points', 'radius')
    const action = choice(a, 'action', ['trim', 'split', 'restore'] as const)
    const index = number(a, 'part', 1, entry.subject?.rig?.parts.length ?? 0) - 1
    if (!Number.isInteger(index)) throw Error('请提供部件序号')
    if (action !== 'restore' && (!Array.isArray(a.points) || !a.points.length || a.points.length > 128))
      throw Error('请提供 1 至 128 个点')
    const next =
      action === 'restore'
        ? cutRegion(entry, index, action)
        : cutRegion(entry, index, action, (a.points as unknown[]).map(point), number(a, 'radius', 0.001, 0.5))
    const diff = repairProof(c.objects.find((o) => o.id === id)!, entry, next, index, action)
    await session.confirm({
      title: '检查模型局部修改',
      detail:
        '部件 ' +
        (index + 1) +
        ' · ' +
        { trim: '穿透隐藏', split: '穿透拆分', restore: '恢复隐藏面' }[action] +
        ' · ' +
        diff.count.toLocaleString() +
        ' 个三角面。橙色标出本次变更，灰色为其余区域。' +
        (action === 'restore' ? '仅恢复该部件隐藏面。' : '穿透前后面，切口不自动封闭。'),
      images: diff.images,
      options: ['采用这次修改'],
    })
    await session.beforeWrite()
    c.patch([id], () => next, '助手 · 修正几何部件')
    reveal()
    return { subject: a.subject, proxy: proxyContext(next, draft) }
  }
  if (tool === 'paint_proxy_mask') {
    const next = paintInfluence(entry, a)
    c.patch([id], () => next, '助手 · 手绘受光范围')
    reveal()
    return { subject: a.subject, updated: true, painted: next.subject!.rig!.influence?.length ?? 0 }
  }
  const next = adjustProxy(entry, a, eye)
  if (a.landmarks !== undefined) {
    const show = (e: Entry, label: string) => ({
      src: featureProof(e.subject!.rig!.parts, e.image!).toDataURL(),
      label,
    })
    await session.confirm({
      title: '核对代理特征点',
      detail: '左侧是模型，右侧是原片。检查内部特征对齐和相邻区域的变形。',
      images: [show(entry, '校正前'), show(next, '校正后')],
      options: ['采用特征点校正'],
    })
    await session.beforeWrite()
  }
  c.patch([id], () => next, '助手 · 调整模型代理')
  reveal()
  return { subject: a.subject, updated: true, proxy: proxyContext(next, draft) }
}
