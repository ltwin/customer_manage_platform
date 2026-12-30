import { Euler, MathUtils, Quaternion, Vector3 } from 'three'
import type { SceneObject } from '../api.ts'
import type { ViewportSession } from '../viewportSession.ts'
import { worldOf } from '../state/world.ts'
import { authoredObject, trackingOf, type Tracking, type TrackPoint } from './tracking.ts'
import { atFrame } from './relations.ts'

export type TrackEdit = {
  owner: SceneObject
  objects: SceneObject[]
  frame: number
  stage: ViewportSession
  disabled?: boolean
  subject?: string
  // General scene edits can autosave. Keep pointer samples out of the
  // command stream until the user finishes the gesture.
  preview?: (object?: SceneObject) => void
  change: (object: SceneObject, key?: string | symbol) => void
}

export function editable({ owner, frame, disabled }: TrackEdit) {
  const link = atFrame(owner.bone_links, frame)
  return !disabled && !owner.locked && (!link || link.mode === 'free')
}

export function writeTrack(edit: TrackEdit, patch: Tracking, key?: string | symbol) {
  if (!editable(edit)) return
  const o = authoredObject(edit.owner)
  edit.change({ ...o, tracking: { ...o.tracking, ...patch } }, key)
}

function reference(edit: TrackEdit, id: string, position: boolean, turn: boolean) {
  const world = worldOf(edit.objects)(id)
  const p = new Vector3(),
    q = new Quaternion()
  world.decompose(p, q, new Vector3())
  return { origin_m: position ? p.toArray() : undefined, basis: turn ? q.normalize().toArray() : undefined }
}

// Freeze the pre-aim transform at the current root before changing or
// releasing a positional relation. A damped aim still depends on this roll.
function rebased(owner: SceneObject) {
  const source = authoredObject(owner)
  const follow = trackingOf(owner)?.follow
  const base = source.transform
  if (!follow) return base
  const q = new Quaternion()
  follow.decompose(new Vector3(), q, new Vector3())
  return {
    ...base,
    position: owner.transform.position,
    rotation: q.multiply(new Quaternion().fromArray(base.rotation)).normalize().toArray(),
  }
}

export function setFollow(edit: TrackEdit, point: TrackPoint, position: boolean, turn: boolean) {
  if (!editable(edit)) return
  const { owner } = edit
  const o = authoredObject(owner)
  const t = o.tracking ?? {}
  const tracking: Tracking = {
    ...t,
    target: t.mode || position || turn ? point : undefined,
    ...reference(edit, point.object_id, position, turn),
  }
  edit.change({ ...o, tracking, transform: rebased(owner) })
}

export function aimAt(edit: TrackEdit, point: TrackPoint, key?: string | symbol) {
  if (!editable(edit)) return
  const { owner } = edit
  const o = authoredObject(owner)
  const t = o.tracking ?? {}
  const first = !t.mode
  const changed = t.target?.object_id !== point.object_id
  const rebase = changed && (t.basis || t.origin_m)
  const base = worldOf(edit.objects)(o.id)
  const q = new Quaternion()
  base.decompose(new Vector3(), q, new Vector3())
  const roll =
    first && (o.camera || o.light)
      ? MathUtils.radToDeg(new Euler().setFromQuaternion(q, 'YXZ').z)
      : t.roll_deg
  const tracking: Tracking = {
    ...t,
    disabled: false,
    target: point,
    mode: t.mode ?? (o.camera || o.light ? 'upright' : 'damped'),
    roll_deg: roll,
    rotation_offset: undefined,
    ...(rebase ? reference(edit, point.object_id, !!t.origin_m, !!t.basis) : {}),
  }
  edit.change({ ...o, tracking, ...(rebase ? { transform: rebased(owner) } : {}) }, key)
}

export function setFocusPoint(edit: TrackEdit, point?: TrackPoint) {
  if (!editable(edit)) return
  const { owner } = edit
  const o = authoredObject(owner)
  if (!o.camera) return
  const camera = {
    ...o.camera,
    depth_of_field: point ? true : o.camera.depth_of_field,
    focus_object_id: '',
    ...(!point ? { focus: owner.camera?.focus } : {}),
  }
  edit.change({ ...o, tracking: { ...o.tracking, focus: point, disabled: false }, camera })
}

// Freeze exactly what the creator sees, leaving optical focus independent.
export function fixAim(edit: TrackEdit, all = false) {
  if (!editable(edit)) return
  const { owner } = edit
  const raw = authoredObject(owner)
  const t = raw.tracking
  const ref = t?.target
  const keepFollow = !all && ref && (t?.origin_m || t?.basis)
  const tracking: Tracking = {
    ...(!all && t?.focus ? { focus: t.focus } : {}),
    ...(keepFollow ? { target: ref, ...reference(edit, ref.object_id, !!t.origin_m, !!t.basis) } : {}),
  }
  edit.change({
    ...raw,
    tracking,
    transform: owner.transform,
    ...(all && owner.camera ? { camera: owner.camera } : {}),
  })
}

export function rollOf(o: SceneObject) {
  return o.camera ? '荷兰角' : o.light ? '灯面旋转' : '轴向旋转'
}
