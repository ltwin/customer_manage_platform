import { photoID, shotSource } from '../creative-scene/shots/source.ts'
import { frameSignature, readFacts, type ShotFacts } from './facts.ts'
import { worldOf } from '../creative-scene/state/world.ts'
import { bindingProblem, prepareAttached } from '../creative-scene/rig/attachmentRuntime.ts'
import { stage } from './blocking.ts'
import { PerspectiveCamera, Vector3, Quaternion } from 'three'
import { currentAccount, read, send, type Canvas, type ProjectPage } from '../creative-canvas/editor/api.ts'
import {
  commandScene,
  readRevision,
  readScene,
  type SceneDocument,
  type SceneObject,
  type Marker,
} from '../creative-scene/api.ts'
import { newCamera, newModelInstance, newPrimitive } from '../creative-scene/editing.ts'
import { newMarkerID } from '../creative-scene/ids.ts'
import { builtinPose } from '../creative-scene/pose/builtin.ts'
import { evaluateAt } from '../creative-scene/timeline/evaluate.ts'

export const planType = 'photo.shoot_plan'
const sample = '潮汐守望者 · 联合预演'
export const methods = ['待定', '纯实拍', 'CG 半合成', 'CG 全合成']
export function newShot(name: string, scene = '', marker = '') {
  return {
    id: crypto.randomUUID() as string,
    name,
    method: '待定',
    cue: '',
    framing: '',
    light: '',
    need: '',
    time: '',
    scene,
    marker,
    follow: true,
    adopted: '',
    still: '',
    done: false,
    extra: false,
    protected: false,
    reference: '',
    guide: '',
    anchor: '',
  }
}
export type ShotPriority = 'must' | 'plus' | 'alt'
export type ShotStatus = 'todo' | 'done' | 'redo'
export type Shot = ReturnType<typeof newShot> & {
  clay?: string
  lit?: string
  facts?: ShotFacts
  settings?: string
  reshoot?: string
  practical?: string
  composite?: string
  /** V17 计划表字段。旧策划缺省时按默认值推导，不回写。 */
  priority?: ShotPriority
  duration?: number
  status?: ShotStatus
  place?: string
  outfit?: string
  /** 出镜者在现场单里回的「做不到」说明。 */
  performer?: string
  annotations?: { x:number; y:number; toX:number; toY:number; note:string; source:string }[]
}
export type Reference = { id: string; label: string; note: string; source: string }
export type Board = {
  refs: Reference[]
  category: string
  location: string
  day: string
  start: string
  minutes: string
  target: string
  checked: string[]
}
export type OrderKey = 'story' | 'delivery' | 'field'
export type Plan = {
  board?: Board
  story: string
  character: string
  place: string
  limits: string
  prep: string
  shots: Shot[]
  /** 现场顺序（V16 现场单沿用）。V17 的「现场」顺序与它保持同步。 */
  order: string[]
  /** V17 三种独立顺序；缺省时各顺序沿用 order。 */
  orders?: Partial<Record<OrderKey, string[]>>
}
export type Doc = { id: string; title: string; revision: string; unit_revs: { body: string }; plan: Plan }
export const readPlan = (id: string) => read<Doc>('/documents/' + id)
export const writePlan = (doc: Doc, plan: Plan, key?: { op: string; time: string }) =>
  commandScene(
    currentAccount()!,
    doc.id,
    key?.op ?? crypto.randomUUID(),
    key?.time ?? new Date().toISOString(),
    {
      expected: { body: doc.unit_revs.body },
      operations: [{ op: 'set_body', text: JSON.stringify(plan) }],
    },
  )
export async function snapshot(id: string, revision: string, marker?:string) {
  if(marker&&photoID(marker))return shotSource(id,marker,revision)
  const r = await readRevision(id, revision)
  return prepareAttached({ ...r.view, id, title: r.title, revision, unit_revs: r.unit_revs } as SceneDocument)
}
export function atMarker(doc: SceneDocument | undefined, id: string) {
  const m = doc?.scene.timeline.markers.find((m) => m.id === id)
  if (!doc || !m) return
  const frame = evaluateAt(doc.scene, m.frame)
  const camera = frame.objects.find((o) => o.id === m.camera_object_id)
  if (!camera?.camera) return
  const world = worldOf(frame.objects),
    problem = bindingProblem(frame)
  const position = (id: string) => new Vector3().setFromMatrixPosition(world(id)).toArray()
  const facts = problem ? undefined : readFacts(doc, id, m.frame, frame, camera, world)
  return { m, camera, frame, world, position, problem, facts, signature: frameSignature(frame, camera.id) }
}
export async function batch(doc: SceneDocument, addition: SceneObject[], markers: Marker[]) {
  await commandScene(currentAccount()!, doc.id, crypto.randomUUID(), new Date().toISOString(), {
    expected: { objects: doc.unit_revs.objects, timeline: doc.unit_revs.timeline },
    operations: [
      { op: 'add_objects', objects: addition },
      {
        op: 'set_timeline',
        timeline: { ...doc.scene.timeline, markers: [...doc.scene.timeline.markers, ...markers] },
      },
    ],
  })
  return readScene(doc.id)
}
type Vec = [number, number, number]
function viewCamera(
  name: string,
  position: Vec,
  target: Vec,
  focal: number,
  aspect: string,
  all: SceneObject[],
) {
  const lens = new PerspectiveCamera()
  lens.position.set(...position)
  lens.lookAt(...target)
  const cam = newCamera({ position, rotation: lens.quaternion.toArray() }, all)
  cam.name = name
  cam.camera = { aspect, focal_mm: focal }
  return cam
}
export async function variants(doc: SceneDocument, marker: string) {
  const frame = atMarker(doc, marker)
  if (!frame || frame.camera.parent_id) throw Error('请先选取一个独立的根级机位')
  const { camera, m } = frame
  const pos = new Vector3().fromArray(camera.transform.position)
  const dir = new Vector3(0, 0, -1).applyQuaternion(new Quaternion().fromArray(camera.transform.rotation))
  const actor = evaluateAt(doc.scene, m.frame).objects.find(
    (o) => o.visible && o.kind === 'model_instance' && !o.parent_id,
  )
  const point = actor
    ? new Vector3().fromArray(actor.transform.position).add(new Vector3(0, 1, 0))
    : new Vector3(0, 1, 0)
  const aim = pos.clone().addScaledVector(dir, Math.max(1, point.sub(pos).dot(dir)))
  const added: SceneObject[] = []
  const markers = [-1, 1].map((sign) => {
    const p = pos
      .clone()
      .sub(aim)
      .applyAxisAngle(new Vector3(0, 1, 0), sign * 0.43)
      .add(aim)
    const name = m.name.slice(0, 35) + (sign < 0 ? ' · A' : ' · B')
    const cam = viewCamera(
      name,
      p.toArray(),
      aim.toArray(),
      camera.camera?.focal_mm ?? 50,
      camera.camera?.aspect ?? '3:2',
      [...doc.scene.objects, ...added],
    )
    cam.camera = { ...camera.camera }
    added.push(cam)
    return { ...m, id: newMarkerID(), name, camera_object_id: cam.id }
  })
  return { doc: await batch(doc, added, markers), markers }
}

async function buildSet(doc: SceneDocument) {
  const list = [...doc.scene.objects]
  function add(name: string, kind: string, pos: Vec, params: Record<string, number>) {
    const o = newPrimitive(kind + '@1', pos, list)
    o.name = name
    o.primitive!.params = params
    list.push(o)
  }
  for (const z of [-1.5, -4.5, -7.5]) {
    add('潮门 ' + Math.abs(z), 'arch', [0, 0, z], {
      width: 4.8,
      height: 3.65,
      depth: 0.48,
      opening_width: 3.5,
      opening_height: 3.28,
    })
    for (const sign of [-1, 1])
      add('塔基', 'box', [2.07 * sign, 0, z], { height: 0.66, width: 0.85, depth: 0.85 })
  }
  for (const sign of [-1, 1]) {
    add('海堤', 'box', [2.3 * sign, 0, 0], { width: 0.44, height: 0.45, depth: 16 })
    for (const z of [0, 3.3])
      add('岸柱', 'cylinder', [2.3 * sign, 0, z], { radius_top: 0.22, radius_bottom: 0.32, height: 3.9 })
  }
  const actor = newModelInstance(
    { builtin: 'body_female@1' },
    '守灯人',
    { position: [0, 0, 0], rotation: [0, 0, 0, 1] },
    list,
  )
  const poses = ['walk_stride@1', 'look_back@1', 'hand_on_hip@1'].map((id) => builtinPose(id)!.bones)
  actor.animation = {}
  for (const bone of new Set(poses.flatMap((p) => Object.keys(p)))) {
    actor.animation['pose.' + bone + '.rotation'] = {
      keys: poses.map((p, i) => ({
        frame: i * 30,
        value: p[bone]?.rotation ?? [0, 0, 0, 1],
        interp: 'constant',
      })),
    }
  }
  actor.animation['pose.hips.position'] = {
    keys: poses.map((p, i) => ({
      frame: i * 30,
      value: p.hips?.position ?? [0, 0, 0],
      interp: 'constant',
    })),
  }
  list.push(actor)
  const cameras = [
    viewCamera('潮门初见', [-0.84, 0.65, 4.8], [0.36, 1.22, 0], 28, '3:2', list),
    viewCamera('风中回望', [1.48, 1.18, 2.64], [0.09, 0.92, 0], 50, '4:5', list),
    viewCamera('天光将至', [-0.46, 1.56, 2.14], [0.01, 1.5, 0], 61, '3:2', list),
  ]
  const markers = cameras.map((cam, i) => {
    cam.order = list.length
    list.push(cam)
    return { id: newMarkerID(), frame: i * 30, name: cam.name, camera_object_id: cam.id }
  })
  return batch(doc, list.slice(doc.scene.objects.length), markers)
}
function samplePlan(scene: SceneDocument): Plan {
  const details = [
    [
      'CG 全合成',
      '越过潮线，往镜头走一步。先看向拱门外，脚刚落地就停。',
      '低机位，留出潮墙与天空的尺度。',
      '左后方硬光切出肩线，正面用白板补。',
      '拍脚底接触影、衣摆与同角度空底。',
      '16:20',
    ],
    [
      'CG 半合成',
      '身体继续向前，听到铃声只回头。让肩膀和下巴错开。',
      '拱门做框，竖构图保留手部。',
      '右侧冷反光，眼神里留一点亮。',
      '无人物空镜、单独飘动的衣角。',
      '16:00',
    ],
    [
      '纯实拍',
      '看向岸上，呼出一口气，肩膀落下来。',
      '靠近眼神，把远处的海留在视线方向。',
      '侧逆光，负补光压暗近侧面颊。',
      '单拍灯笼和贴近脸的暖光参考。',
      '16:40',
    ],
  ]
  const shots = scene.scene.timeline.markers.slice(0, 3).map((m, i) => {
    const [method, cue, framing, light, need, time] = details[i]
    return {
      ...newShot(m.name, scene.id, m.id),
      method,
      cue,
      framing,
      light,
      need,
      time,
      adopted: i === 0 ? scene.revision : '',
    }
  })
  return {
    story: '海水即将漫过回廊。最后的守灯人正要离开，却听见了失踪船只的归航铃。她决定再等一个黎明。',
    character: '银发守灯人，深蓝长外套与旧铜灯。由戒备到释然，让视线先于身体转向。',
    place: '实拍地点为海堤边的石廊。远景延伸三重潮门，始终让海岸在人物左侧。',
    limits: '日落前 60 分钟，单人出镜，不下水。长外套限制跨步。保留鞋底和手部接触。',
    prep: '铜灯、长外套、压衣夹、反光板、灰卡。先拍回头的动作，光线变低后拍近景。',
    shots,
    order: [shots[1].id, shots[0].id, shots[2].id],
  }
}
export async function post<T>(
  path: string,
  payload: unknown,
  id = crypto.randomUUID(),
  created = new Date().toISOString(),
) {
  return send<T>(
    currentAccount()!,
    path,
    JSON.stringify({ operation_id: id, client_created_at: created, payload }),
    id,
  )
}
export async function createNodes(c: Canvas, example = false) {
  const x = Math.max(0, ...c.nodes.map((n) => n.metadata.x + n.metadata.width))
  await post('/canvases/' + c.id + '/commands', {
    type: 'batch',
    expected_topology_revision: c.topology_revision,
    read_set: [],
    actions: [planType, 'core.scene'].map((type_key, i) => ({
      type: 'add_node',
      type_key,
      title: (example ? ['潮汐守望者 · 策划', '潮汐回廊 · 3D 预演'] : ['新拍摄策划', '新 3D 场景'])[i],
      node_id: 'cwnode_' + crypto.randomUUID(),
      x: x + 100 + i * 470,
      y: 180,
    })),
  })
}
export async function openProject(name = sample, example = true) {
  let id = example
    ? (await read<ProjectPage>('/projects')).items.find((p) => p.name === name)?.default_canvas_id
    : null
  if (!id) id = (await post<{ default_canvas_id: string }>('/projects', { name })).default_canvas_id
  const fetchCanvas = () => read<Canvas>('/canvases/' + id)
  let c = await fetchCanvas()
  if (!c.nodes.length) {
    await createNodes(c, example)
    c = await fetchCanvas()
  }
  const pid = c.nodes.find((n) => String(n.metadata.type_key) === planType)?.data.document_id
  const sid = c.nodes.find((n) => n.metadata.type_key === 'core.scene')?.data.document_id
  if (example && pid && sid) {
    const d = await readPlan(pid)
    if (d.revision === '1') {
      let scene = await readScene(sid)
      if (scene.revision === '1') scene = await buildSet(scene)
      if (scene.scene.timeline.markers.length >= 3) {
        const plan = samplePlan(scene)
        // Preserve the initial blocking for shot 01 as a comparison with the direction pass.
        if (scene.revision === '2' && scene.scene.objects.some((o) => o.name === '守灯人')) await stage(scene)
        await writePlan(d, plan)
      }
    }
  }
  return id
}
