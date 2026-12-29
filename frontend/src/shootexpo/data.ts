import {
  read,
  type Canvas,
  type CanvasNode,
  type ProjectPage,
  type Asset,
  type Content,
} from '../creative-canvas/editor/api.ts'
import { uploadFile, type MediaCapabilities } from '../creative-canvas/editor/media.ts'
import { readScene, type SceneDocument, type Marker, type SceneObject } from '../creative-scene/api.ts'
import {
  post,
  planType,
  batch,
  atMarker,
  newShot,
  readPlan,
  writePlan,
  type Doc,
  type Plan,
  type Shot,
} from '../shootdemo/data.ts'
import { emptyBoard } from '../shootdemo/board.ts'
import { draw } from '../shootdemo/draw.ts'

export const brief = '周六漫展，单人 Cosplay 场照。角色是穿过人海送信的信使，只有 20 分钟，不架灯、不占通道。'
export const pitch =
  brief +
  '请用漫展场照协作 Skill，在画布上写两张独立的创意卡，一张重逢，一张警戒。各给一个瞬间、动作和用光，让我选。暂不搭景，不建策划。'
export const lightBrief = (target: string) =>
  '围绕' +
  target +
  '讨论光影。先看原有创意、角色、道具和实际灯具限制，再读漫展协作的布光指南。分别设想亮调和暗调的叙事效果，告诉我脸、道具和背景各怎么打，推荐一版，问我想保留什么。只讨论，暂不修改或出图。'
export const ideas = [
  {
    title: '人海重逢',
    text: '广播盖过呼喊。信使穿过人潮，忽然认出了收信人。\n\n脚步没停，眼睛先回去。冷色窗光勾亮肩线，脸上留一小片暖光。',
  },
  {
    title: '紧急密令',
    text: '有人正在跟踪。信使借立柱隐去身形，等人潮散开才冲出。\n\n肩膀压低，手臂带起衣摆。用明暗交界切出凌厉的剪影。',
  },
]
export const venues = [
  {
    id: 'glass',
    title: '玻璃幕墙',
    hint: '侧逆光 · 通透',
    note: '借侧窗勾亮轮廓。试拍检查玻璃反光，避开窗框切头。',
    depth: '约 5 m 退距',
    light: '窗侧逆光，脸转向玻璃借光，留意反射。',
  },
  {
    id: 'hall',
    title: '立柱长廊',
    hint: '节奏 · 纵深',
    note: '柱间构图，避开柱线与头部重合。将器材放在通道外。',
    depth: '约 4 m 柱距',
    light: '借柱边明暗交界，眼睛朝亮面。',
  },
  {
    id: 'booth',
    title: '展位通道',
    hint: '色块 · 人潮',
    note: '先确认展位许可，贴边拍，减少后退。人流大时换近景。',
    depth: '约 4.8 m 净宽',
    light: '避开混色顶灯，优先用同侧展位的柔光。',
  },
]
export const beats = [
  ['meet', '人海重逢', '入场 / 回望 / 认出你'],
  ['guard', '紧急密令', '警觉 / 突围 / 确认目标'],
  ['empty', '只勘景', '空场与一台相机'],
]
export const projectList = async () => (await read<ProjectPage>('/projects')).items
export const create = async (name: string) =>
  (await post<{ default_canvas_id: string }>('/projects', { name })).default_canvas_id
export async function openProject() {
  const projects = await projectList()
  const recent = localStorage.getItem('expo.recent')
  return (
    projects.find((p) => p.default_canvas_id === recent)?.default_canvas_id ??
    projects.find((p) => p.name === '漫展场照 · 信使')?.default_canvas_id ??
    create('漫展场照 · 信使')
  )
}
export const fetchCanvas = (id: string) => read<Canvas>('/canvases/' + id)
export const nodeKind = (n: CanvasNode) => String(n.metadata.type_key)
export const titleOf = (n: CanvasNode) => n.metadata.title || '未命名'
function body(c?: Content) {
  return c && 'body' in c.payload ? c.payload.body : ''
}
export const textOf = (n: CanvasNode) => body(n.content)
export async function fullText(n: CanvasNode) {
  return n.content?.truncated
    ? body(await read<Content>('/content-revisions/' + encodeURIComponent(n.content.id)))
    : textOf(n)
}
export function prepareAdd(
  c: Canvas,
  entries: { type: string; title: string; text?: string; source?: string; upload?: string; nodeID?: string }[],
  below: boolean | 'series' = false,
  origin?: {x:number;y:number;step:number},
) {
  const right = Math.max(
    65,
    ...c.nodes.filter((n) => !n.parent_id).map((n) => n.metadata.x + n.metadata.width),
  )
  const bottom = Math.max(
    40,
    ...c.nodes.filter((n) => !n.parent_id).map((n) => n.metadata.y + n.metadata.height),
  )
  // Add a take beside the previous ones when the bottom row has room.
  // Keep drag positions intact and leave non-scene rows alone.
  const line = c.nodes.filter((n) => !n.parent_id && n.metadata.y + n.metadata.height >= bottom - 1)
  const top = line[0]?.metadata.y ?? 0
  const row = c.nodes.filter((n) => !n.parent_id && n.metadata.y + n.metadata.height > top - 80)
  const beside =
    below === 'series' &&
    row.length > 0 &&
    row.length < 3 &&
    row.every((n) => n.metadata.y === top && nodeKind(n) === 'core.scene')
  const left = beside
    ? Math.max(...row.map((n) => n.metadata.x + n.metadata.width)) + 90
    : below
      ? 160
      : right + 95
  const y = beside ? top : below ? bottom + 140 : 160
  const actions = entries.map((entry, i) => ({
    type: 'add_node',
    node_id: entry.nodeID ?? 'cwnode_' + crypto.randomUUID(),
    type_key: entry.type,
    title: entry.title.slice(0, 56),
    x: (origin?.x ?? left) + (i % 3) * (origin?.step ?? 440),
    y: (origin?.y ?? y) + Math.floor(i / 3) * 510,
    ...(entry.text ? { content: { kind: 'text', payload: { body: entry.text } } } : {}),
    content_revision_id: entry.source,
  }))
  const id = crypto.randomUUID(),
    created = new Date().toISOString()
  const fills=entries.flatMap((entry,i)=>entry.upload?[{type:'fill_from_upload',node_id:actions[i].node_id,upload_id:entry.upload}]:[])
  const payload = { type: 'batch', expected_topology_revision: c.topology_revision, read_set: [], actions:[...actions,...fills] }
  let attempted = false
  return async () => {
    // A previous response may have been lost after a successful transaction.
    // Look up our exact IDs first. If absent, replay the original command.
    let result = attempted ? await fetchCanvas(c.id) : undefined
    if (!result || !actions.every((a) => result?.nodes.some((n) => n.id === a.node_id))) {
      attempted = true
      await post('/canvases/' + c.id + '/commands', payload, id, created)
      result = await fetchCanvas(c.id)
    }
    return actions.map((a) => {
      const n = result.nodes.find((n) => n.id === a.node_id)
      if (!n || nodeKind(n) !== a.type_key) throw Error('新节点已被移除，请刷新画布')
      return n
    })
  }
}
export function add(...args: Parameters<typeof prepareAdd>) {
  return prepareAdd(...args)()
}

export async function install(id: string, venue: string, beat: string) {
  const scene = await readScene(id)
  if (scene.revision !== '1') throw Error('预设只能放入新场景，已有改动已保留')
  const response = await fetch('/api/v9/venue/' + venue + '-' + beat)
  if (!response.ok) throw Error('预设暂不可用')
  const set: { objects: SceneObject[]; markers: Marker[] } = await response.json()
  return batch(scene, set.objects, set.markers)
}
export async function publish(file: File, title: string) {
  const cap = await read<MediaCapabilities>('/media-capabilities')
  const r = await uploadFile(file, { kind: 'asset', asset: { title: title.slice(0, 58) } }, cap, () => {})
  const asset =
    r.publication?.kind === 'asset'
      ? await read<Asset>('/assets/' + encodeURIComponent(r.publication.id))
      : null
  const source = r.content_revision_id ?? asset?.content_revision_id
  if (!source) throw Error('图片入库未完成，请重试')
  return source
}
export async function freeze(scene: SceneDocument, id: string, mode: 'lit' | 'clay' = 'clay') {
  const name = atMarker(scene, id)?.m.name || '分镜'
  const file = new File([await draw(scene, id, mode)], 'frame.jpg', { type: 'image/jpeg' })
  return publish(file, name + (mode === 'lit' ? ' · 光影 v' : ' · 白模 v') + scene.revision)
}
export function planTitle(c: Canvas) {
  const base = '拍摄策划 · ' + Array.from(c.project_name).slice(0, 36).join('')
  const titles = new Set(c.nodes.filter((n) => nodeKind(n) === planType).map(titleOf))
  let title = base
  for (let i = 2; titles.has(title); i++) title = base + ' ' + i
  return title
}
export async function makePlan(c: Canvas) {
  const [node] = await add(c, [{ type: planType, title: planTitle(c) }])
  return { node, doc: await readPlan(node.data.document_id!) }
}
export type Pick = { node: CanvasNode; scene?: SceneDocument; marker?: Marker }
export const pickID = (p: Pick) => p.marker?.id || p.node.id
const cues: Record<string, string> = {
  入场: '向前迈一步，视线越过镜头，落脚时停半拍。',
  回望: '脚留在原地，肩向后转，最后让视线追上来。',
  认出你: '肩膀落下来，慢慢抬眼，看到我再呼气。',
  警觉: '重心压向一侧，抬起一只手，听到声音就停住。',
  突围: '前脚着地，手臂向前带，身体顺势压低。',
  确认目标: '目光越过肩头，下巴稍压，停在认出人的瞬间。',
  场地勘察: '保持空场，等路人离开后拍一张。',
}
export function fromScene(scene: SceneDocument, m: Marker, venue?: (typeof venues)[number]) {
  const name = m.name || '未命名'
  const lens = atMarker(scene, m.id)?.camera.camera
  const preset = cues[name.split(' · ')[0]]
  return {
    ...newShot(name, scene.id, m.id),
    adopted: scene.revision,
    method: '纯实拍',
    cue: preset || '',
    framing: lens
      ? lens.focal_mm +
        ' mm · ' +
        lens.aspect +
        '　' +
        (preset
          ? m.frame === 0
            ? '交代空间，保留脚下余量。'
            : m.frame === 30
              ? '检查两臂轮廓与背景分离。'
              : '眼睛对焦，给视线留白。'
          : '')
      : '',
    light: venue?.light || '',
    need: preset ? (m.frame === 0 ? '同机位空景' : m.frame === 30 ? '检查手部与衣摆' : '检查眼神光') : '',
  }
}
export async function collect(doc: Doc, picks: Pick[], role: string, progress: (s: string) => void) {
  const p = doc.plan,
    board = p.board ?? emptyBoard(),
    refs = [...board.refs]
  let story = p.story,
    place = p.place
  const added: Shot[] = []
  for (const { node, scene, marker } of picks) {
    if (nodeKind(node) === 'core.text') {
      story = [story, await fullText(node)].filter(Boolean).join('\n\n')
    } else if (scene && marker) {
      const venue = venues.find((v) => titleOf(node).includes(v.title))
      if (!place && venue) place = venue.title + ' · ' + venue.depth + '。' + venue.note
      const s = fromScene(scene, marker, venue)
      progress('保存采用画面 · ' + s.name)
      s.still = await freeze(scene, marker.id)
      added.push(s)
    } else if (node.data.content_revision_id) {
      const source = node.data.content_revision_id
      if (role === 'ref') {
        if (!refs.some((r) => r.source === source))
          refs.push({ id: crypto.randomUUID(), source, label: '视觉参考', note: titleOf(node) })
      } else added.push({ ...newShot(titleOf(node)), still: source })
    }
  }
  if (role.startsWith('replace:') && added.length !== 1) throw Error('请选一张画面替换')
  const target = role.slice(8)
  if (role.startsWith('replace:') && !p.shots.some((s) => s.id === target))
    throw Error('原镜头已移除，请重新选择')
  const replace = role.startsWith('replace:')
  const shots = replace
    ? p.shots.map((s) =>
        s.id === target
          ? {
              ...s,
              scene: added[0].scene,
              marker: added[0].marker,
              adopted: added[0].adopted,
              still: added[0].still,
            }
          : s,
      )
    : [...p.shots, ...added]
  const next: Plan = {
    ...p,
    story,
    place,
    shots,
    board: { ...board, refs, category: board.category || '漫展场照' },
    order: replace ? p.order : [...p.order, ...added.map((s) => s.id)],
  }
  if (!p.prep && p.shots.length === 0 && added.some((s) => s.scene))
    next.prep = '和出镜者确认动作范围\n确认拍摄点允许停留，保持通道畅通\n整理假发与服装'
  progress('写入拍摄策划')
  await writePlan(doc, next)
}
