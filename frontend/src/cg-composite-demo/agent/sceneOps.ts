import { Euler, Quaternion, Vector3 } from 'three'
import type { ObjectUpdate, SceneObject } from '../../creative-scene/api.ts'
import { newPrimitive } from '../../creative-scene/editing.ts'
import { worldOf } from '../../creative-scene/state/world.ts'
import { applyUnlocked, localEstimate, readLens, rulerHeight, type Lens } from '../camera/match.ts'
import { localSignals, previewPlate } from '../camera/estimate.ts'
import { draftScene } from '../camera/placement.ts'
import {
  aimLight,
  changeDepth,
  lightAt,
  lightAngles,
  proxyFor,
  resizeElement,
  surface,
  toPosition,
  type Addition,
} from '../composition/commands.ts'
import { normal, caster, entryFor } from '../composition/document.ts'
import { elementSize, groundPoint } from '../composition/geometry.ts'
import { supportAt } from '../composition/surfaces.ts'
import { bool, choice, keys, number, point, string, vector, type Args } from './args.ts'
import type { SceneInputs } from './sceneKit.ts'
import type { Session } from './host.ts'

export function controlledLens(a: Args) {
  keys(a, 'estimate', 'roll', 'pitch', 'yaw', 'focal', 'altitude', 'anchor')
  const patch: Partial<Lens> = {}
  for (const [k, min, max] of [
    ['roll', -180, 180],
    ['pitch', -85, 85],
    ['yaw', -180, 180],
    ['focal', 8, 800],
    ['altitude', 0.05, 100],
  ] as const) {
    if (a[k] !== undefined) patch[k] = number(a, k, min, max)
  }
  if (a.anchor !== undefined) patch.anchor = point(a.anchor)
  if (!Object.keys(patch).length && !a.estimate) throw Error('请指定机位参数或使用本机估计')
  return patch
}
export async function alignCamera(p: SceneInputs, a: Args, session: Session) {
  const { c, bridge, match } = p
  const { size } = bridge
  const { locks, exif } = bridge.match
  const scene = c.scene!
  const camera = scene.objects.find((o) => o.id === bridge.initialCameraId)
  if (!camera?.camera || c.locked(camera.id) || camera.parent_id) throw Error('当前照片机位不可编辑')
  const patch = controlledLens(a)
  let lens = match?.lens ?? readLens(camera, size)
  const notes: string[] = []
  if (a.estimate !== undefined && bool(a, 'estimate')) {
    if (!bridge.plateUrl) throw Error('需要底图估计机位')
    const { image, edge } = await previewPlate(bridge.plateUrl)
    const signals = await localSignals(image, session.signal).catch(() => ({}))
    const result = localEstimate(lens, size, exif, signals, edge, match?.meters)
    const next = applyUnlocked(lens, result.lens, locks)
    if (result.ruler && !locks.altitude)
      next.altitude = rulerHeight(next, size, ...result.ruler, match?.meters ?? 1.7) ?? lens.altitude
    lens = next
    notes.push(...result.notes)
  }
  for (const key of Object.keys(patch) as (keyof Lens)[]) {
    if (locks[key]) throw Error('机位参数 ' + key + ' 已锁定，保留当前设置')
  }
  lens = applyUnlocked(lens, patch, locks)
  const change = draftScene(scene, camera.id, lens, size)
  if (change.error || !change.updates) throw Error(change.error || '无法匹配')
  await session.beforeWrite()
  p.update(change.updates, '助手 · 匹配机位')
  bridge.match.onApply()
  match?.close()
  c.show()
  return { lens, notes }
}

export function addGeometry(p: SceneInputs, a: Args, owner?: SceneObject) {
  const { c } = p
  const kind = choice(a, 'kind', ['ground', 'pillar', 'wall', 'box', 'stairs', 'sphere', 'cylinder', 'studio'])
  if (kind === 'studio') {
    keys(a, 'kind')
    return c.studio()
  }
  keys(a, 'kind', 'owner', 'size', 'name', 'position', 'visible')
  if (owner && !c.doc.entries[owner.id]?.image) throw Error('代理的上级需要是图像元素')
  const at = a.position === undefined ? undefined : vector(a, 'position')
  const size = a.size === undefined ? undefined : vector(a, 'size', 0.01, 1000)
  const visible =
    a.visible === undefined ? !owner && ['sphere', 'box', 'cylinder'].includes(kind) : bool(a, 'visible')
  let add: Addition
  if (kind === 'sphere') {
    const o = newPrimitive('sphere@1', at ?? [0, 0, 0], c.objects)
    o.primitive = { builtin: 'sphere@1', params: { radius: 0.5, segments: 48 } }
    o.transform.scale = size ?? [1, 1, 1]
    add = { object: o, entry: { role: 'geometry', flags: visible ? { ...normal } : { ...caster } } }
  } else {
    const k = kind === 'cylinder' ? 'pillar' : kind
    const dims = size ? { width: size[0], height: size[1], depth: size[2] } : {}
    add =
      owner && !size
        ? proxyFor(c.objects, owner, k, c.doc.entries[owner.id].image)
        : surface(c.objects, k, new Vector3(...(at ?? [0, 0, 0])), 0, { ...dims, solid: visible })
    if (size && k === 'pillar') add.object.transform.scale = [1, 1, size[2] / size[0]]
    if (at) add.object.transform.position = at
  }
  if (a.name !== undefined) add.object.name = string(a, 'name', 64)
  if (owner) {
    add.object.parent_id = owner.id
    add.object.order =
      c.objects.reduce((max, o) => (o.parent_id === owner.id ? Math.max(max, o.order) : max), 0) + 1
    add.entry = { role: 'surface', proxyFor: owner.id, flags: { ...caster, visible } }
  }
  return c.submit([add], '助手 · 添加' + add.object.name)
}

export function editObject(p: SceneInputs, a: Args, o: SceneObject) {
  keys(
    a,
    'target',
    'name',
    'select',
    'position',
    'rotation',
    'scale',
    'visible',
    'cast',
    'receive',
    'block',
    'enabled',
    'ground_point',
    'height',
    'camera_depth',
  )
  const { c } = p
  if (o.camera) throw Error('请用机位匹配工具调整相机')
  const update: ObjectUpdate = { object_id: o.id }
  if (a.name !== undefined) update.name = string(a, 'name', 64)
  if (a.enabled !== undefined) update.visible = bool(a, 'enabled')
  const flags = { ...entryFor(c.doc, o.id).flags }
  const routing = ['visible', 'cast', 'receive', 'block'] as const
  const changes = routing.some((k) => a[k] !== undefined)
  if (changes && (o.light || o.kind === 'group')) throw Error('请在可渲染的物件上调整光影开关')
  for (const k of routing) if (a[k] !== undefined) flags[k] = bool(a, k)
  if (a.position !== undefined || a.rotation !== undefined || a.scale !== undefined) {
    const transform = { ...o.transform }
    if (a.position !== undefined) transform.position = vector(a, 'position')
    if (a.scale !== undefined) transform.scale = vector(a, 'scale', 0.001, 1000)
    if (a.rotation !== undefined) {
      const [x, y, z] = vector(a, 'rotation', -360, 360)
      const deg = Math.PI / 180
      transform.rotation = new Quaternion().setFromEuler(new Euler(x * deg, y * deg, z * deg)).toArray()
    }
    update.transform = transform
  }
  if (a.height !== undefined || a.camera_depth !== undefined) {
    const image = c.doc.entries[o.id]?.image
    if (!image || !c.frame) throw Error('仅图像元素可设置实物高度和相机深度')
    if (update.transform || (a.height !== undefined && a.camera_depth !== undefined))
      throw Error('请分别设置实物高度、相机深度与变换')
    const transform =
      a.height !== undefined
        ? resizeElement(c.objects, o, image, number(a, 'height', 0.001, 10000))
        : changeDepth(c.objects, o, c.frame.camera, number(a, 'camera_depth', 0.001, 100000))
    if (!transform) throw Error('请检查高度、缩放倍率或相机远近裁切范围')
    update.transform = transform
  }
  if (a.ground_point !== undefined) {
    if (update.transform || !c.frame) throw Error('请单独设置落点')
    const at = point(a.ground_point)
    const cam = c.frame.camera
    const dest = supportAt(c.scene!, c.doc, cam, at, o.id, c.native) ?? groundPoint(cam, at)
    const image = c.doc.entries[o.id]?.image
    const foot = (image ? elementSize(image, o).base : new Vector3()).applyMatrix4(worldOf(c.objects)(o.id))
    update.transform = toPosition(c.objects, o, dest, foot)
  }
  const select = a.select !== undefined && bool(a, 'select')
  if (Object.keys(update).length > 1) p.update([update], '助手 · 调整物件')
  else if (!changes && !select) throw Error('缺少物件改动')
  if (changes) c.patch([o.id], (e) => ({ ...e, flags }), '助手 · 物件光影')
  if (select) c.choose([o.id])
  return { target: a.target, flags, selected: select }
}

export function editLight(p: SceneInputs, a: Args, existing?: SceneObject) {
  keys(a, 'target', 'kind', 'intensity', 'color', 'azimuth', 'elevation', 'cast', 'position')
  const { c } = p
  if (existing && a.kind !== undefined) throw Error('新增灯与调整现有灯请分开')
  const position = a.position === undefined ? undefined : vector(a, 'position')
  const o =
    existing ??
    lightAt(
      c.objects,
      c.frame!.camera,
      choice(a, 'kind', ['point', 'directional', 'area', 'spot']),
      position && new Vector3(...position),
    ).object
  if (!o.light) throw Error('目标不是场景灯')
  const light = { ...o.light }
  if (a.intensity !== undefined) light.intensity = number(a, 'intensity', 0, light.type === 'area' ? 100000 : 1000)
  if (a.cast !== undefined) light.cast_shadow = bool(a, 'cast')
  if (a.color !== undefined) {
    const color = string(a, 'color')
    if (!/^#[a-fA-F0-9]{6}$/.test(color)) throw Error('灯光颜色应为 #rrggbb')
    light.color = color
  }
  let transform = { ...o.transform }
  if (a.azimuth !== undefined || a.elevation !== undefined) {
    const angles = lightAngles(existing ? c.objects : [...c.objects, o], o.id)
    transform = aimLight(
      c.objects,
      o,
      a.azimuth === undefined ? angles.azimuth : number(a, 'azimuth', -360, 360),
      a.elevation === undefined ? angles.elevation : number(a, 'elevation', -90, 90),
    ).transform!
  }
  if (position) transform.position = position
  if (existing) p.update([{ object_id: o.id, transform, light }], '助手 · 调整灯光')
  else if (!c.submit([{ object: { ...o, transform, light } }], '助手 · 新建灯光')) throw Error('未能新建灯光')
  return o.id
}
