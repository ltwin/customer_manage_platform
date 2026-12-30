import type {
  EvaluatedScene,
  SceneObject,
  SceneOperation,
  ObjectUpdate,
  SceneAnimation,
  AnimationPatch,
} from '../creative-scene/api.ts'
import {
  objectPaths,
  baseValue,
  sceneBaseValue,
  sceneChannelPaths,
  sceneChannelUnit,
} from '../creative-scene/timeline/channels.ts'
import { atFrame } from '../creative-scene/rig/relations.ts'
import { placeLink, nextMarker } from '../creative-scene/rig/editScope.ts'
import { sameValue } from '../creative-scene/state/apply.ts'
import { label } from '../shootpose/layout.ts'
import type { Base } from './scene.ts'

type SetKeys = NonNullable<AnimationPatch['set']>
// Protect the pre-roll and restore the source at the next cut. Refuse to splice
// into a continuous animation: a new ease key would also reshape the old curve.
function delta(
  frame: number,
  end: number | undefined,
  animation: SceneAnimation | undefined,
  path: string,
  before: unknown,
  value: unknown,
): SetKeys {
  if (before === undefined || value === undefined || sameValue(before, value)) return []
  const keys = animation?.[path]?.keys ?? []
  const prev = keys.findLast((k) => k.frame < frame)
  const here = keys.find((k) => k.frame === frame)
  const after = keys.find((k) => k.frame > frame)
  if (
    (prev && prev.interp !== 'constant' && (here || after)) ||
    (here && after && here.interp !== 'constant')
  )
    throw Error('这镜包含连续动画，请存为备选，避免影响原曲线。')
  const set: SetKeys = [{ frame, path, value, interp: 'constant' }]
  if (frame > 0 && !prev) set.unshift({ path, frame: frame - 1, value: before, interp: 'constant' })
  if (end !== undefined && (!after || after.frame > end))
    set.push({ path, frame: end, value: before, interp: 'constant' })
  return set
}
export function update(b: Base, state: EvaluatedScene, title: string) {
  const target = b.doc.scene,
    marks = target.timeline.markers
  const marker = { ...b.shot, name: title.trim() ? label(title) : b.shot.name }
  const frame = marker.frame,
    end = nextMarker(target, frame)
  if (!b.hasMarker || marks.some((m) => m.frame === frame && m.id !== marker.id))
    throw Error('该帧没有独立分镜，请另拍一镜。')
  const byId = new Map(target.objects.map((o) => [o.id, o]))
  const previous = new Map((b.recorded ?? b.base.state).objects.map((o) => [o.id, o]))
  const added: SceneObject[] = [],
    updates: ObjectUpdate[] = []
  const ops: SceneOperation[] = []
  for (const o of state.objects) {
    const raw = byId.get(o.id),
      base = previous.get(o.id)
    if (!raw) {
      const keys = delta(frame, end, undefined, 'visible', false, o.visible)
      const obj = { ...o, order: target.objects.reduce((a, x) => Math.max(a, x.order), 0) + added.length + 1 }
      if (keys.length) {
        obj.visible = false
        obj.animation = {
          visible: { keys: keys.map(({ frame, value, interp }) => ({ frame, value, interp })) },
        }
      }
      if (obj.tracking?.target || obj.tracking?.focus) {
        const tracking = delta(frame, end, undefined, 'tracking', {}, obj.tracking)
        obj.animation = { ...obj.animation, tracking: { keys: tracking.map(({ frame, value, interp }) => ({ frame, value, interp })) } }
        delete obj.tracking
      }
      if (end !== undefined && obj.bone_links?.length)
        obj.bone_links = [...obj.bone_links, { mode: 'free', frame: end }]
      added.push(obj)
      continue
    }
    if (!base || base === o) continue
    const set = [...new Set([...objectPaths(o), ...objectPaths(base)])].flatMap((path) =>
      delta(frame, end, raw.animation, path, baseValue(base, path), baseValue(o, path)),
    )
    const l = atFrame(o.bone_links, frame),
      old = atFrame(raw.bone_links, frame)
    const links = !sameValue(old, l)
      ? placeLink(target, raw, { ...(l ?? { mode: 'free' }), frame })
      : undefined
    if (!set.length && !links) continue
    if (raw.locked) throw Error(raw.name + ' 已锁定')
    updates.push({
      object_id: o.id,
      ...(set.length ? { animation: { set } } : {}),
      ...(links ? { bone_links: links } : {}),
    })
  }
  if (added.length) ops.push({ op: 'add_objects', objects: added })
  if (updates.length) ops.push({ op: 'update_objects', updates })
  for (const unit of ['environment', 'render'] as const) {
    const set = sceneChannelPaths(state)
      .filter((p) => sceneChannelUnit(p) === unit)
      .flatMap((p) =>
        delta(
          frame,
          end,
          target.animation,
          p,
          sceneBaseValue(b.recorded ?? b.base.state, p),
          sceneBaseValue(state, p),
        ),
      )
    if (set.length) ops.push({ op: unit === 'render' ? 'set_render' : 'set_environment', animation: { set } })
  }
  if (
    !sameValue(
      marker,
      marks.find((m) => m.id === marker.id),
    )
  )
    ops.push({
      op: 'set_timeline',
      timeline: { ...target.timeline, markers: marks.map((m) => (marker.id === m.id ? marker : m)) },
    })
  if (!ops.length) throw Error('当前镜头没有变化。')
  return { ops, marker }
}
