import { shotPlacement } from '../shootgeneration/placement.ts'
import { lightStatus } from '../shootstudio/light.ts'
import { type PinnedStyle } from '../shootroom/looks.ts'
import { inWardrobe } from '../shootstudio/wardrobe.ts'
import { request } from '../api/transport.ts'
import type { RenderCapability } from '../creative-scene/render/capability.ts'
import { drawing } from '../shootdemo/draw.ts'
import { uploadGenerated } from '../creative-canvas/editor/media.ts'
import { generationDemo, studioDemo, productionDemo, version } from '../shootbinding/version.ts'
import { read, type Canvas, type CanvasNode } from '../creative-canvas/editor/api.ts'
import {
  generationReadSet,
  parameterValue,
  promptFromNode,
  type GenerationCatalog,
} from '../creative-canvas/editor/generation.ts'
import { graphReadSet } from '../creative-canvas/editor/graph.ts'
import { verifySource } from '../creative-scene/shots/source.ts'
import { type SceneDocument, type Marker } from '../creative-scene/api.ts'
import { atMarker, post } from '../shootdemo/data.ts'
import { prepareAdd, create, fetchCanvas, freeze, fullText, projectList } from '../shootexpo/data.ts'

export const brief =
  '漫展场馆内拍近卫阿米娅，成人 Cosplayer 持道具长剑，两盏闪光灯、一名助手、二十分钟。想拍一张有压迫感和电影感的封面。请围绕她为什么在这一刻拔剑和我碰撞创意，提出两个有分歧的方向，在画布各写一张创意卡。先别搭景。'
export const sample = studioDemo
  ? '近卫阿米娅 · ' + version.toUpperCase() + ' 共创实录'
  : '近卫阿米娅 · 共创实录'
export const openProject = async () => {
  const list = await projectList()
  const recent = localStorage.getItem('director.recent')
  const home = '近卫阿米娅 · 封面创作'
  return (
    list.find((p) => p.default_canvas_id === recent)?.default_canvas_id ??
    list.find((p) => p.name === home)?.default_canvas_id ??
    create(home)
  )
}

export type Frame = { doc: SceneDocument; marker: Marker; node: CanvasNode }
export function sameSequence(frame: Frame) {
  const { doc, marker } = frame
  const root = marker.variant_of ?? marker.id
  return doc.scene.timeline.markers
    .filter((m) => m.id === root || m.variant_of === root)
    .map((m) => ({ ...frame, marker: m }))
}

export const locate = (f: Frame) =>
  '「' + f.marker.name + '」(场景 ' + f.doc.id + '，修订 ' + f.doc.revision + '，分镜 ' + f.marker.id + ')'
export function isLit(f: Frame) {
  const shot = atMarker(f.doc, f.marker.id)
  return (
    !!shot &&
    !shot.problem &&
    (f.marker.variant_kind === 'light' || !!shot.facts?.lamps.length || shot.frame.render.mode === 'lit')
  )
}
export const frameKey = (f: Frame) => f.doc.id + '/' + f.marker.id
export const modelKey = 'gpt-image-2'
const gateway = async () => {
  const model = (await read<GenerationCatalog>('/generation/catalog')).models.find((m) => m.key === modelKey)
  if (!model) throw Error('本机未启用 AICodeWith 图像服务，请检查演示配置。')
  return model
}
export function isRenderNode(n: CanvasNode) {
  if (n.metadata.type_key !== 'core.image' || !n.prompt?.model_key) return false
  return generationDemo
    ? !!(n.data.config.shoot_frame || n.metadata.title?.startsWith('AI 渲染 · '))
    : !!n.metadata.title?.startsWith('AI 渲染 · ') ||
        (productionDemo && n.prompt.model_key === 'gpt-image-2' && n.prompt.references.length >= 2)
}
export type Proof = {
  aspect?: string
  lighting?: RenderCapability
  scene: string
  revision: string
  marker: string
  name: string
  output: string
  clay: string
  lit: string
  reference?: string
  wardrobe?: PinnedStyle
}
export function proofs(canvas: string): Proof[] {
  try {
    return JSON.parse(localStorage.getItem('director.render.' + canvas) || '[]') as Proof[]
  } catch {
    return []
  }
}
const proofPath = (canvas: string, output: string) =>
  '/' + version + '/proofs/' + encodeURIComponent(canvas) + '/' + encodeURIComponent(output)
export async function saveProof(canvas: string, proof: Proof) {
  if (productionDemo)
    return request<void>('/creative' + proofPath(canvas, proof.output), {
      method: 'POST',
      body: JSON.stringify(proof),
    })
  localStorage.setItem('director.render.' + canvas, JSON.stringify([proof, ...proofs(canvas)]))
}
export async function readProof(canvas: string, output: string) {
  return productionDemo
    ? read<Proof | null>(proofPath(canvas, output))
    : proofs(canvas).find((p) => p.output === output)
}
export function verifiedProof(n: CanvasNode, p?: Proof | null): Proof | undefined {
  const refs = n.prompt?.references
  if (!refs?.[0]?.content_revision_id || !refs[1]?.content_revision_id) return
  const [clay, lit, reference] = refs.map((r) => r.content_revision_id)
  if (
    p &&
    p.output === n.id &&
    refs.length === (p.reference ? 3 : 2) &&
    !refs.some((r) => r.source_node_id) &&
    p.clay === clay &&
    p.lit === lit &&
    (p.reference || '') === (reference || '')
  )
    return p
  // Never match by title, including when a single candidate looks unique.
  return {
    output: n.id,
    name: titleOfNode(n),
    scene: '',
    marker: '',
    revision: '',
    clay: clay!,
    lit: lit!,
    reference: reference || undefined,
  }
}
function titleOfNode(n: CanvasNode) {
  return n.metadata.title || '未关联成图'
}
type Preparation = {
  lighting?: RenderCapability
  clay?: string
  lit?: string
  nodes?: ReturnType<typeof prepareAdd>
  proof?: Proof
  writePrompt?: () => Promise<unknown>
  written?: boolean
  flight?: Promise<Proof>
}
const unfinished = new Map<string, Preparation>()
export function prepare(
  canvas: Canvas,
  f: Frame,
  text: string,
  reference?: string,
  wardrobe?: PinnedStyle,
  draft?: CanvasNode,
): Promise<Proof> {
  const key = JSON.stringify([
    canvas.id,
    f.doc.id,
    f.doc.revision,
    f.marker.id,
    reference,
    wardrobe,
    text.trim(),
    draft?.id,
    draft?.prompt?.draft_revision,
    draft?.data_revision,
  ])
  const step = unfinished.get(key) ?? {}
  if (step.flight) return step.flight
  unfinished.set(key, step)
  if (unfinished.size > 8) {
    const old = Array.from(unfinished).find(([, s]) => !s.flight && s !== step)
    if (old) unfinished.delete(old[0])
  }
  step.flight = finishPreparation(canvas, f, text, reference, step, wardrobe, draft)
    .then((p) => {
      unfinished.delete(key)
      return p
    })
    .finally(() => {
      step.flight = undefined
    })
  return step.flight
}
async function plate(doc: SceneDocument, marker: string, mode: 'clay' | 'lit', step: Preparation) {
  if (!studioDemo) return freeze(doc, marker, mode)
  const { image: bytes, renderCapability } = await drawing(doc, marker, mode)
  if (mode === 'lit') {
    step.lighting = renderCapability
    const status = lightStatus(renderCapability)
    if (generationDemo && !status.ready) throw Error(status.detail + '。请在支持实时 GI 的浏览器中重试。')
  }
  const upload = await uploadGenerated(
    new File([bytes], mode + '.jpg', { type: 'image/jpeg' }),
    { kind: 'image', mime: 'image/jpeg' },
    { kind: 'staged' },
  )
  if (upload.state !== 'ready') throw Error('预演图暂存未完成')
  return upload.id
}
async function finishPreparation(
  canvas: Canvas,
  f: Frame,
  text: string,
  reference: string | undefined,
  step: Preparation,
  wardrobe?: PinnedStyle,
  draft?: CanvasNode,
) {
  const { doc, marker } = f
  const aspect = atMarker(doc, marker.id)?.camera.camera?.aspect
  if (!aspect || !text.trim()) throw Error('请核对相机和渲染稿')
  if (!(await inWardrobe(await fetchCanvas(canvas.id), marker, reference, wardrobe)))
    throw Error('请确认出镜角色与可用主图')
  const local = generationDemo
    ? (await read<{ image_references: string[] }>('/v16/estimate')).image_references
    : []
  const model = generationDemo
    ? (await read<GenerationCatalog>('/generation/catalog')).models.find(
        (m) =>
          m.kind === 'image' &&
          local.includes(m.key) &&
          (!draft || draft.prompt?.model_key === m.key) &&
          m.parameters.some((field) => field.key === 'aspect_ratio' && field.options.includes(aspect)),
      )
    : await gateway()
  if (!model) throw Error('暂时没有适配这个画幅的模型，请在画布上换用兼容模型后再试。')
  if (!model.parameters.find((p) => p.key === 'aspect_ratio')?.options.includes(aspect))
    throw Error('请在场景中选用模型支持的画幅。')
  const plateA = (step.clay ??= await plate(doc, marker.id, 'clay', step))
  const plateB = (step.lit ??= await plate(doc, marker.id, 'lit', step))
  if (!(await verifySource(doc))) throw Error('场景已更新，请重开选片台，核对新版。')
  const mark = marker.name.slice(0, 40) + ' · v' + doc.revision
  const current = await fetchCanvas(canvas.id)
  if (!(await inWardrobe(current, marker, reference, wardrobe))) throw Error('造型参考已经变化，请重新确认')
  function unchanged(c: Canvas) {
    if (!draft) return
    const present = c.nodes.find((item) => item.id === draft.id)
    if (
      !present?.prompt ||
      present.prompt.draft_revision !== draft.prompt?.draft_revision ||
      present.data_revision !== draft.data_revision ||
      present.status.latest_execution_id ||
      present.status.active_execution_id ||
      present.prompt.references.length ||
      c.edges.some((e) => e.target_node_id === present.id) ||
      c.node_inputs.some((i) => i.node_id === present.id && !i.draft_id)
    )
      throw Error('当前渲染草稿或输入已变化，请重新核对。')
  }
  unchanged(current)
  step.nodes ??= prepareAdd(
    current,
    [
      {
        type: 'core.image',
        title: '结构 · ' + mark,
        ...(studioDemo ? { upload: plateA } : { source: plateA }),
      },
      {
        type: 'core.image',
        title: '光影 · ' + mark,
        ...(studioDemo ? { upload: plateB } : { source: plateB }),
      },
      ...(draft ? [] : [{ type: 'core.image', title: 'AI 渲染 · ' + mark }]),
    ],
    true,
    generationDemo ? shotPlacement(current, f.node, draft) : undefined,
  )
  const [structural, lighting, added] = await step.nodes()
  const output = draft ?? added
  const clay = structural.data.content_revision_id,
    lit = lighting.data.content_revision_id
  if (!clay || !lit) throw Error('画布上无法确认预演图')
  const proof = (step.proof ??= {
    ...(generationDemo ? { aspect } : {}),
    scene: doc.id,
    marker: marker.id,
    revision: doc.revision,
    name: marker.name,
    output: output.id,
    clay,
    lit,
    reference,
    wardrobe,
    lighting: step.lighting,
  })
  const path = '/canvases/' + canvas.id
  if (!step.writePrompt) {
    const c = await fetchCanvas(canvas.id)
    if (!(await inWardrobe(c, marker, reference, wardrobe))) throw Error('造型参考已经变化，请重新确认')
    unchanged(c)
    const parameters = generationDemo
      ? {
          ...(draft?.prompt?.parameters ??
            Object.fromEntries(
              model.parameters.filter((p) => p.default).map((p) => [p.key, parameterValue(p, p.default!)]),
            )),
          aspect_ratio: aspect,
        }
      : { aspect_ratio: aspect, count: 1, resolution: '1K', quality: 'medium', background: 'auto' }
    const payload = {
      ...promptFromNode(c, output),
      expected_topology_revision: c.topology_revision,
      read_set: graphReadSet(c),
      model_key: model.key,
      text: text.trim(),
      parameters,
      references: [clay, lit, ...(reference ? [reference] : [])].map((id, i) => ({
        role: 'reference',
        slot: 'reference',
        ordinal: i,
        content_revision_id: id,
      })),
    }
    const op = crypto.randomUUID(),
      created = new Date().toISOString()
    step.writePrompt = () => post(path + '/commands', payload, op, created)
  }
  const receiptKey = 'shoot16-proof/' + canvas.id + '/' + output.id
  if (generationDemo && draft) {
    try {
      sessionStorage.setItem(receiptKey, JSON.stringify(proof))
    } catch {
      /* server remains authoritative */
    }
  }
  if (!step.written) {
    await step.writePrompt()
    step.written = true
  }
  try {
    await saveProof(canvas.id, proof)
    if (generationDemo && draft) {
      try {
        sessionStorage.removeItem(receiptKey)
      } catch {
        /* session may be unavailable */
      }
    }
  } catch (err) {
    throw Error(
      '已保留两张预览和渲染稿。请用相同输入重试固定以补存来源。' + (err instanceof Error ? err.message : ''),
    )
  }
  return proof
}

export async function submit(canvas: Canvas, n: CanvasNode, proof: Proof) {
  const model = await gateway()
  const c = await fetchCanvas(canvas.id)
  const fresh = c.nodes.find((x) => x.id === proof.output)
  const p = fresh?.prompt
  const refs = [proof.clay, proof.lit, ...(proof.reference ? [proof.reference] : [])]
  if (
    !fresh ||
    fresh.status.generation_state !== 'idle' ||
    fresh.status.latest_execution_id ||
    !p ||
    fresh.data_revision !== n.data_revision ||
    n.prompt?.draft_revision !== p.draft_revision ||
    p.model_key !== modelKey ||
    p.parameters.resolution !== '1K' ||
    p.parameters.count !== 1 ||
    p.references.length !== refs.length ||
    p.references.some((r, i) => r.content_revision_id !== refs[i] || r.source_node_id) ||
    generationReadSet(c, n.id).length !== 1 ||
    c.node_inputs.some((i) => i.node_id === n.id && !i.draft_id) ||
    c.edges.some((e) => e.target_node_id === n.id)
  )
    throw Error('任务已提交或输入已变化，请刷新核对。')
  await post('/canvases/' + canvas.id + '/executions', {
    configuration_revision: model.configuration_revision,
    node_id: fresh.id,
    action_key: 'gateway.generation',
    draft_revision: p.draft_revision,
    expected_data_revision: fresh.data_revision,
    read_set: generationReadSet(c, fresh.id),
  })
}

export async function revise(c: Canvas, n: CanvasNode, card: CanvasNode) {
  const fresh = await fetchCanvas(c.id)
  const item = fresh.nodes.find((x) => x.id === n.id)
  if (
    !item?.prompt ||
    item.status.generation_state !== 'idle' ||
    item.status.latest_execution_id ||
    item.prompt.draft_revision !== n.prompt?.draft_revision ||
    item.data_revision !== n.data_revision ||
    fresh.nodes.find((x) => x.id === card.id)?.data.content_revision_id !== card.data.content_revision_id
  )
    throw Error('稿件已变化，请核对当前版本。')
  const text = await fullText(card)
  if (!text.trim()) throw Error('渲染稿不能为空')
  await post('/canvases/' + c.id + '/commands', {
    ...promptFromNode(fresh, item),
    read_set: graphReadSet(fresh),
    text,
  })
}
