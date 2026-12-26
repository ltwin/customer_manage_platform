import type { SceneObject, Marker, Channel, SceneAnimation } from '../creative-scene/api.ts'
import { newMarkerID } from '../creative-scene/ids.ts'
import { type BodyRig, type Body } from '../shootpose/body.ts'
import type { BoardShot, Look, Version } from '../shootpose/history.ts'
import { studioObjects, label, type Layout } from '../shootpose/layout.ts'
import { syncGrip } from './grip.ts'

const slot = (i: number) => i * 24
export const shotLimit = 32 // one camera per shot, matching the scene limit
export const shotNumber = (i: number) => String(i + 1).padStart(2, '0')
export const shotMode = ({ take }: Look) => {
  const item = take.gear[0],
    k = item?.link
  if (!item) return '空手'
  if (k?.mode === 'free') return '已松手'
  if (k?.mode === 'fixed') return '固定接触'
  if (k?.driver && !k.driver.bone.endsWith('Hand')) return '骨骼挂接'
  return (item.side === 'right' ? '右手' : '左手') + (item.two ? '主握' : '握持')
}
export function lookOf(v: Version): Look {
  const { name, description, fromShot, assetID, original, take } = v
  return { name, description, fromShot, assetID, original, take }
}
export function shownLook(v: Version): Look {
  return v.shots?.find((s) => s.id === v.focusShot) ?? v
}
export function withLook(v: Version, l: Look): Version {
  const data = lookOf(l)
  if (!v.focusShot || !v.shots?.some((s) => s.id === v.focusShot)) return { ...v, ...data }
  return { ...v, shots: v.shots.map((s) => (s.id === v.focusShot ? { ...s, ...data } : s)) }
}
export function appendShot(v: Version, id: string, candidate: Look = shownLook(v)): Version {
  const shots = [...(v.shots ?? []), { ...lookOf(candidate), id }]
  return { ...v, shots, focusShot: v.focusShot ? id : undefined }
}
export function editStrip(v: Version, op: 'earlier' | 'later' | 'remove'): Version {
  const shots = v.shots?.slice() ?? []
  const at = shots.findIndex((s) => s.id === v.focusShot)
  if (at < 0) return v
  const [selected] = shots.splice(at, 1)
  if (op === 'remove') return { ...v, shots, focusShot: undefined }
  shots.splice(Math.min(shots.length, Math.max(0, at + (op === 'earlier' ? -1 : 1))), 0, selected)
  return { ...v, shots }
}

function track(values: unknown[], protect = false): Channel | undefined {
  if (
    (!protect || values.length === 1) &&
    values.every((v) => JSON.stringify(v) === JSON.stringify(values[0]))
  )
    return
  return { keys: values.map((value, i) => ({ frame: slot(i), value, interp: 'constant' })) }
}

// The same model in successive cuts remains one editable scene object.
// Missing instances are hidden and release their hands at that cut.
type Row = (SceneObject | undefined)[]
function combine(samples: Row, rigs: Record<Body, BodyRig>): SceneObject {
  const first = samples.find((o) => o !== undefined)!
  const obj = { ...first, visible: !!samples[0] }
  const animation: SceneAnimation = {}
  const put = (path: string, values: unknown[]) => {
    // A track is needed even when two cuts start at the same angle.
    // Otherwise the editor updates the shared base pose on the first drag.
    const c = track(values, path.startsWith('pose.'))
    if (c) animation[path] = c
  }
  put('visible', samples.map(Boolean))
  const rows = samples.map((o) => o ?? first)
  for (const key of ['position', 'rotation', 'scale'] as const)
    put(
      'transform.' + key,
      rows.map((o) => o.transform[key]),
    )
  if (first.light)
    put(
      'light.intensity',
      rows.map((o) => o.light!.intensity),
    )
  const performer = first.model?.builtin && rigs[first.model.builtin as Body]
  const bones = new Set(
    performer ? Object.keys(performer.rig.mapping).filter((b) => performer.rig.mapping[b]) : [],
  )
  for (const b of bones) {
    put(
      'pose.' + b + '.rotation',
      rows.map((o) => o.pose?.[b]?.rotation ?? [0, 0, 0, 1]),
    )
    if (b === 'hips')
      put(
        'pose.hips.position',
        rows.map((o) => o.pose?.hips?.position ?? [0, 0, 0]),
      )
  }
  if (samples.some((o) => o?.bone_links?.length)) {
    obj.bone_links = samples.map((o, i) => ({
      ...(o?.bone_links?.[0] ?? { mode: 'free' as const }),
      frame: slot(i),
    }))
  }
  if (Object.keys(animation).length) obj.animation = animation
  return obj
}

export function sequence(shots: BoardShot[], rigs: Record<Body, BodyRig>): Layout {
  if (!shots.length || shots.length > shotLimit) throw Error('一组分镜可加入 1 至 ' + shotLimit + ' 台机位')
  const cameras: SceneObject[] = [],
    markers: Marker[] = []
  const samples = new Map<string, Row>()
  const layouts = shots.map(({ take }, i) => {
    const rig = rigs[take.body]
    const d = studioObjects(syncGrip(rig, take), rig)
    const ids = new Map<string, string>()
    const count = new Map<string, number>()
    for (const o of d.objects) {
      if (o.kind === 'camera') {
        const name = label(shotNumber(i) + ' · ' + shots[i].name)
        cameras.push({ ...o, name })
        markers.push({ frame: slot(i), camera_object_id: o.id, name, id: newMarkerID() })
        continue
      }
      // An articulated primitive assembly may have distinct geometry and
      // joints at each cut. Keep it together with that shot's parent.
      const type = o.model?.builtin ?? (o.light ? o.name : o.id)
      const ordinal = count.get(type) ?? 0
      count.set(type, ordinal + 1)
      const key = type + '#' + ordinal
      let row = samples.get(key)
      if (!row) {
        row = Array.from({ length: shots.length })
        samples.set(key, row)
      }
      const id = row.find(Boolean)?.id ?? o.id
      ids.set(o.id, id)
      row[i] = {
        ...o,
        id,
        parent_id: o.parent_id ? ids.get(o.parent_id)! : null,
        bone_links: o.bone_links?.map((k) => (k.actor_id ? { ...k, actor_id: ids.get(k.actor_id)! } : k)),
      }
    }
    return d
  })
  const fill = track(layouts.map((d) => d.environment.ambient.intensity))
  return {
    objects: [...Array.from(samples.values(), (row) => combine(row, rigs)), ...cameras],
    cameraID: cameras[0].id,
    markers,
    environment: layouts[0].environment,
    environmentKeys: fill
      ? { set: fill.keys.map((k) => ({ ...k, path: 'environment.ambient.intensity' })) }
      : undefined,
  }
}
