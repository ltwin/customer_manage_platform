import { fullFrame, presetOf } from '../creative-scene/cameraOptics.ts'
import { Vector3, type Matrix4 } from 'three'
import type { EvaluatedScene, SceneDocument, SceneObject } from '../creative-scene/api.ts'
import { shownIn } from '../creative-scene/objects/shadowBudget.ts'
import { summaryOf } from '../creative-scene/models/catalog.ts'
import { atFrame } from '../creative-scene/rig/relations.ts'

type XYZ = [number, number, number]
type LampType = NonNullable<SceneObject['light']>['type']
export type Lamp = {
  name: string
  kind: LampType
  color: string
  strength: number
  at?: XYZ
  axis?: XYZ
  size?: number[]
}
export type ShotFacts = {
  version: 1
  lit?: boolean
  document: string
  revision: string
  marker: string
  frame: number
  mm: number
  aperture?: number
  shutter?: number
  iso?: number
  aspect: string
  sensor?: number[]
  camera: XYZ
  forward: XYZ
  people: { name: string; at: XYZ }[]
  lamps: Lamp[]
  props: string[]
  ambient: number
  exposure: number
}
const round = (n: number) => Math.round(n * 10000) / 10000
const xyz = (v: Vector3): XYZ => [round(v.x), round(v.y), round(v.z)]
const point = (m: Matrix4) => xyz(new Vector3().setFromMatrixPosition(m))
const axis = (m: Matrix4) => xyz(new Vector3(0, 0, -1).transformDirection(m))
export function readFacts(
  doc: SceneDocument,
  marker: string,
  time: number,
  frame: EvaluatedScene,
  camera: SceneObject,
  world: (id: string | null) => Matrix4,
): ShotFacts {
  const lamps: Lamp[] = [],
    people: ShotFacts['people'] = [],
    props: string[] = []
  const shown = shownIn(frame.objects)
  for (const o of frame.objects) {
    if (!shown(o.id)) continue
    const l = o.light,
      mat = world(o.id)
    if (l) {
      const strength = l.intensity ?? (l.type === 'area' ? 10000 : 1)
      if (strength <= 0) continue
      lamps.push({
        name: o.name || '灯',
        kind: l.type,
        color: l.color ?? '#ffffff',
        strength,
        ...(l.type !== 'directional' && { at: point(mat) }),
        ...(l.type !== 'point' && { axis: axis(mat) }),
        ...(l.type === 'area' && {
          size: [
            round((l.width ?? 1) * new Vector3().setFromMatrixColumn(mat, 0).length()),
            round((l.height ?? 1) * new Vector3().setFromMatrixColumn(mat, 1).length()),
          ],
        }),
      })
    } else if (o.model && summaryOf(doc.models ?? {}, o.model)?.manifest?.skeleton) {
      const root = new Vector3().fromArray(o.pose?.hips?.position ?? [0, 0, 0])
      root.y = 0
      people.push({ name: o.name || '人物', at: xyz(root.applyMatrix4(mat)) })
    } else if (
      (o.model || o.kind === 'group' || o.kind === 'primitive') &&
      atFrame(o.bone_links, time)?.mode &&
      atFrame(o.bone_links, time)?.mode !== 'free'
    )
      props.push(o.name)
  }
  return {
    version: 1,
    ...(frame.render?.mode === 'lit' ||
    lamps.length ||
    doc.scene?.timeline?.markers?.find((m) => m.id === marker)?.variant_kind === 'light'
      ? { lit: true }
      : {}),
    document: doc.id,
    revision: doc.revision,
    marker,
    frame: time,
    mm: camera.camera!.focal_mm ?? 50,
    ...(camera.camera!.f_stop ? { aperture: camera.camera!.f_stop } : {}),
    ...(camera.camera!.shutter_s ? { shutter: camera.camera!.shutter_s } : {}),
    ...(camera.camera!.iso ? { iso: camera.camera!.iso } : {}),
    aspect: camera.camera!.aspect ?? '3:2',
    sensor: [...(camera.camera!.sensor_mm ?? fullFrame)],
    camera: point(world(camera.id)),
    forward: axis(world(camera.id)),
    lamps,
    people,
    props,
    ambient: frame.environment?.ambient?.intensity ?? 0,
    exposure: frame.render?.exposure_ev ?? 0,
  }
}
export function stageAxes(f: ShotFacts) {
  const cam = new Vector3().fromArray(f.camera)
  const facing = new Vector3().fromArray(f.forward)
  facing.y = 0
  if (facing.lengthSq() < 1e-7) facing.set(0, 0, -1)
  facing.normalize()
  const right = new Vector3(-facing.z, 0, facing.x)
  const centre = f.people.length
    ? f.people
        .reduce((v, p) => v.add(new Vector3().fromArray(p.at)), new Vector3())
        .divideScalar(f.people.length)
    : cam.clone().addScaledVector(facing, 2)
  const vector = (v: Vector3) => ({ x: v.dot(right), z: v.dot(facing) })
  const project = (p: XYZ) => vector(new Vector3().fromArray(p).sub(centre))
  const look = (dir: XYZ) => vector(new Vector3().fromArray(dir))
  return { project, look, centre, overhead: Math.hypot(f.forward[0], f.forward[2]) < 0.001 }
}
export const strengthLabel = (l: Lamp) =>
  Math.round(l.strength * 100) / 100 +
  (l.kind === 'area' ? ' cd/m²' : l.kind === 'directional' ? '（场景强度）' : ' cd')
export const typeLabel = { area: '面光', directional: '平行光', point: '点光', spot: '聚光' }
export const distance = (n: number) => Number(n.toFixed(2)) + ' m'
export function cameraLabel(f: ShotFacts) {
  const sensor = f.sensor?.length === 2 ? (presetOf(f.sensor) ?? f.sensor.join(' × ') + ' mm 感光面') : ''
  const centre = f.people.length ? stageAxes(f).centre : undefined
  const horizontal = centre ? distance(Math.hypot(centre.x - f.camera[0], centre.z - f.camera[2])) : ''
  return [
    f.mm + ' mm',
    sensor,
    f.aspect,
    '机高 ' + distance(f.camera[1]),
    horizontal && (f.people.length > 1 ? '距人物中心 ' : '水平退距 ') + horizontal,
  ]
    .filter(Boolean)
    .join(' · ')
}
export function describeLamp(l: Lamp, f: ShotFacts) {
  const axes = stageAxes(f)
  const p = l.at ? axes.project(l.at) : axes.look(l.axis!)
  const a = l.at ? p.x : -p.x,
    b = l.at ? -p.z : p.z
  const radial = Math.hypot(a, b)
  const side = radial < 0.02 ? '' : Math.abs(a) < radial * 0.16 ? '' : a < 0 ? '画面左' : '画面右'
  const depth = radial < 0.02 ? '垂直' : Math.abs(b) < radial * 0.22 ? '侧' : b > 0 ? '前' : '后'
  const orientation = side + depth
  if (l.at)
    return [
      orientation + '方',
      distance(l.at[1]) + ' 高',
      f.people.length
        ? '距主体中心水平 ' + distance(radial)
        : '位置 ' + l.at.map((x) => +x.toFixed(2)).join(' / ') + ' m',
    ].join(' · ')
  const angle = (Math.asin(Math.max(-1, Math.min(1, -l.axis![1]))) * 180) / Math.PI
  return (
    '从' + orientation + '方照入 · ' + (angle >= 0 ? '俯射 ' : '仰射 ') + Math.abs(Math.round(angle)) + '°'
  )
}
const triple = (v: unknown): v is XYZ => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite)
// Snapshots can be written by an earlier client or an agent. A partial
// snapshot must not take down the field sheet when its scene is offline.
export function factsMatch(
  f: ShotFacts | undefined,
  shot: { scene: string; marker: string; adopted: string },
): f is ShotFacts {
  return (
    !!f &&
    f.version === 1 &&
    !!shot.adopted &&
    !!shot.scene &&
    !!shot.marker &&
    f.document === shot.scene &&
    f.revision === shot.adopted &&
    f.marker === shot.marker &&
    (f.sensor === undefined ||
      (Array.isArray(f.sensor) && f.sensor.length === 2 && f.sensor.every(Number.isFinite))) &&
    triple(f.camera) &&
    triple(f.forward) &&
    [f.mm, f.ambient, f.exposure, f.frame].every(Number.isFinite) &&
    typeof f.aspect === 'string' &&
    Array.isArray(f.lamps) &&
    f.lamps.every(
      (l) =>
        !!l &&
        typeof l.name === 'string' &&
        typeof l.color === 'string' &&
        Object.hasOwn(typeLabel, l.kind) &&
        Number.isFinite(l.strength) &&
        (l.kind === 'directional' ? l.at === undefined : triple(l.at)) &&
        (l.kind === 'point' ? l.axis === undefined : triple(l.axis)) &&
        (l.size === undefined || (Array.isArray(l.size) && l.size.every(Number.isFinite))),
    ) &&
    Array.isArray(f.people) &&
    f.people.every((p) => !!p && typeof p.name === 'string' && triple(p.at)) &&
    Array.isArray(f.props) &&
    f.props.every((p) => typeof p === 'string')
  )
}

// Include transforms on the ancestor chain even when an ancestor happens to
// be a second camera. Its own lens and any unrelated camera are immaterial.
export function frameSignature(frame: EvaluatedScene, active: string) {
  const byID = new Map(frame.objects.map((o) => [o.id, o]))
  const keep = new Set<string>()
  const visible = shownIn(frame.objects)
  for (const object of frame.objects) {
    if (object.id !== active && (object.kind === 'camera' || !visible(object.id))) continue
    let o: SceneObject | undefined = object
    while (o && !keep.has(o.id)) {
      keep.add(o.id)
      o = o.parent_id ? byID.get(o.parent_id) : undefined
    }
  }
  const objects = frame.objects
    .filter((o) => keep.has(o.id))
    .map((o) => ({
      ...o,
      camera: o.id === active ? o.camera : undefined,
      order: undefined,
      name: undefined,
      locked: undefined,
      animation: undefined,
      bone_links: undefined,
    }))
    .sort((a, b) => a.id.localeCompare(b.id))
  return JSON.stringify({ ...frame, objects, active })
}

export function exposureLabel(f?: ShotFacts) {
  if (!f) return ''
  const time = f.shutter && Number.isFinite(f.shutter) && f.shutter > 0 ? f.shutter : 0
  return [
    f.aperture && Number.isFinite(f.aperture) ? 'f/' + f.aperture : '',
    time ? (time < 1 ? '1/' + Math.round(1 / time) : String(time)) + ' s' : '',
    f.iso && Number.isFinite(f.iso) ? 'ISO ' + f.iso : '',
  ]
    .filter(Boolean)
    .join(' · ')
}
