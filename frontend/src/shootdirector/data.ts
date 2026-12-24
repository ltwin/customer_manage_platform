import { read, type Canvas, type CanvasNode } from '../creative-canvas/editor/api.ts'
import {
  generationReadSet,
  promptFromNode,
  type GenerationCatalog,
} from '../creative-canvas/editor/generation.ts'
import { graphReadSet } from '../creative-canvas/editor/graph.ts'
import { readScene, type SceneDocument, type Marker } from '../creative-scene/api.ts'
import { atMarker, post } from '../shootdemo/data.ts'
import { add, create, fetchCanvas, freeze, fullText, projectList } from '../shootexpo/data.ts'

export const brief =
  '漫展场馆内拍近卫阿米娅，成人 Cosplayer 持道具长剑，两盏闪光灯、一名助手、二十分钟。想拍一张有压迫感和电影感的封面。请围绕她为什么在这一刻拔剑和我碰撞创意，提出两个有分歧的方向，在画布各写一张创意卡。先别搭景。'
export const sample = '近卫阿米娅 · 共创实录'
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
export const locate = (f: Frame) =>
  '「' + f.marker.name + '」(场景 ' + f.doc.id + '，修订 ' + f.doc.revision + '，分镜 ' + f.marker.id + ')'
export const isLit = (f: Frame) =>
  f.doc.scene.render.mode === 'lit' ||
  f.doc.scene.objects.some((o) => o.visible && o.light && !['预演主光', '预演轮廓光'].includes(o.name))
export const frameKey = (f: Frame) => f.doc.id + '/' + f.marker.id
export const modelKey = 'gpt-image-2'
const gateway = async () => {
  const model = (await read<GenerationCatalog>('/generation/catalog')).models.find((m) => m.key === modelKey)
  if (!model) throw Error('本机未启用 AICodeWith 图像服务，请检查演示配置。')
  return model
}
export type Proof = {
  scene: string
  revision: string
  marker: string
  name: string
  output: string
  clay: string
  lit: string
  reference?: string
}
export function proofs(canvas: string): Proof[] {
  try {
    return JSON.parse(localStorage.getItem('director.render.' + canvas) || '[]') as Proof[]
  } catch {
    return []
  }
}
export async function prepare(canvas: Canvas, f: Frame, text: string, reference?: string) {
  const { doc, marker } = f
  const aspect = atMarker(doc, marker.id)?.camera.camera?.aspect
  if (!aspect || !text.trim()) throw Error('请核对相机和渲染稿')
  const model = await gateway()
  if (!model.parameters.find((p) => p.key === 'aspect_ratio')?.options.includes(aspect))
    throw Error('请在场景中选用模型支持的画幅。')
  const clay = await freeze(doc, marker.id)
  const lit = await freeze(doc, marker.id, 'lit')
  if ((await readScene(doc.id)).revision !== doc.revision) throw Error('场景已更新，请重开选片台，核对新版。')
  const mark = marker.name.slice(0, 40) + ' · v' + doc.revision
  const [, , output] = await add(
    await fetchCanvas(canvas.id),
    [
      { type: 'core.image', title: '结构 · ' + mark, source: clay },
      { type: 'core.image', title: '光影 · ' + mark, source: lit },
      { type: 'core.image', title: 'AI 渲染 · ' + mark },
    ],
    true,
  )
  const proof = {
    scene: doc.id,
    marker: marker.id,
    revision: doc.revision,
    name: marker.name,
    output: output.id,
    clay,
    lit,
    reference,
  }
  const path = '/canvases/' + canvas.id
  const c = await fetchCanvas(canvas.id)
  const payload = {
    ...promptFromNode(c, output),
    read_set: graphReadSet(c),
    model_key: modelKey,
    text: text.trim(),
    parameters: { aspect_ratio: aspect, count: 1, resolution: '1K', quality: 'medium', background: 'auto' },
    references: [clay, lit, ...(reference ? [reference] : [])].map((id, i) => ({
      role: 'reference',
      slot: 'reference',
      ordinal: i,
      content_revision_id: id,
    })),
  }
  await post(path + '/commands', payload)
  localStorage.setItem('director.render.' + canvas.id, JSON.stringify([proof, ...proofs(canvas.id)]))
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
