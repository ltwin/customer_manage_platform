import {
  canTarget,
  authoredObject,
  editTransform,
  trackingOf,
  hasTracking,
} from '../src/creative-scene/rig/tracking.ts'
import { aimAt, fixAim, setFocusPoint, setFollow, writeTrack } from '../src/creative-scene/rig/trackEdit.ts'
import { evaluateLinks } from '../src/shootbinding/native.ts'
import { sameValue } from '../src/creative-scene/state/apply.ts'

function check(valid, message) {
  if (!valid) throw Error(message)
}
export function trackingReport(o) {
  if (!o || !hasTracking(o)) return
  const r = trackingOf(o)
  return {
    ...o.tracking,
    aim_world_m: r?.point?.toArray(),
    focus_m: o.tracking.focus ? o.camera?.focus : undefined,
    warning: r?.error,
  }
}

// Use the same edit functions as the panels. A position-only move updates
// only the base position. Never silently bake a tracked roll or focus depth.
export function applyStudioTracking(a, object, env, change) {
  const track = a.track ?? {}
  const camera = !!object.camera
  const { saved, state } = env
  const frame = a.frame
  const previous = authoredObject(object)
  let value = previous
  const solve = () =>
    evaluateLinks({ ...saved, objects: saved.objects.map((o) => (o.id === object.id ? value : o)) }, frame)
      .scene
  const edit = () => ({
    owner: value === previous ? object : solve().objects.find((o) => o.id === object.id),
    objects: state.objects,
    frame,
    change: (next) => {
      value = next
    },
  })
  const t = object.tracking ?? {}
  const id = track.target_id ?? t.target?.object_id ?? env.report.actor_id
  function target(key, bone) {
    check(
      key && env.byID.has(key) && canTarget(state.objects, object.id, key, frame),
      '需要可用且无环的跟踪目标',
    )
    check(!env.work?.pending_ids?.includes(key), '目标有未拍下的手动修改，请先保留该镜')
    return { object_id: key, ...(bone && bone !== 'origin' ? { bone } : {}) }
  }
  const { mode, offset_m, anchor, focus_id, focus_bone, influence } = track
  if (a.carry) {
    check(['move', 'turn', 'both', 'detach'].includes(a.carry), '未知器材跟随方式')
    check(
      !a.track && a.roll_deg == null && !a.aim && !a.aim_at && !change.transform,
      '搬动器材和跟踪朝向需分别设置',
    )
  }
  check(!('follow_move' in track || 'follow_turn' in track), '跟踪朝向请仅使用 track，搬动机身需另行操作')
  check(!a.fixture, '请先放置器材，再对已有物件设置跟踪')
  if (a.track) check(!a.aim && !a.aim_at, '持续跟踪与单次瞄准分开调整')
  check(!a.aim_at && !a.aim, '器材有跟踪关系，请使用 track 指定部位或先固定朝向')
  check(!a.track || Object.keys(track).length, '缺少跟踪操作')
  check(!mode || ['upright', 'damped', 'pause', 'resume', 'fixed'].includes(mode), '无效跟踪方式')
  check(camera || !(anchor || focus_bone || focus_id), '只有摄像机支持构图和对焦')
  check(
    !anchor || (anchor.length === 2 && anchor.every((n) => Number.isFinite(n) && n >= 0 && n <= 1)),
    '锚点超出取景框',
  )
  check(
    !offset_m || (offset_m.length === 3 && offset_m.every((n) => Number.isFinite(n) && Math.abs(n) <= 100)),
    '目标偏移须为三个米数',
  )
  check(influence == null || (influence >= 0 && influence <= 1), '影响权重须在 0…1 之间')
  if (change.transform?.position) {
    const shifted = editTransform(object, { ...object.transform, position: change.transform.position })
    value = { ...value, transform: shifted.transform }
  }
  if (mode === 'fixed' || mode === 'pause' || mode === 'resume') {
    check(
      Object.keys(track).length === 1 && a.roll_deg == null && hasTracking(object),
      '暂停、恢复和固定请单独执行',
    )
    if (mode === 'fixed') fixAim(edit())
    else writeTrack(edit(), { disabled: mode === 'pause' })
  } else {
    if (mode || track.bone || track.target_id || offset_m || anchor || influence != null) {
      check(object.light?.type !== 'point', '全向点光源无需跟踪')
      const same = id === t.target?.object_id
      const point = target(id, track.bone ?? (same ? t.target.bone : undefined))
      // Switching the body part has the same reset semantics as the panel.
      point.offset_m = offset_m ?? (same && point.bone === t.target.bone ? t.target.offset_m : undefined)
      if (!t.mode || !same || track.bone || anchor) aimAt(edit(), point)
      writeTrack(edit(), {
        target: point,
        mode: mode ?? value.tracking?.mode ?? 'upright',
        ...(anchor && { anchor, rotation_offset: undefined }),
        ...(influence != null && { influence }),
        disabled: false,
      })
    }
    if (a.roll_deg != null) {
      check(value.tracking?.mode, '当前朝向尚未跟踪')
      writeTrack(edit(), { roll_deg: a.roll_deg })
    }
    if (a.carry) {
      const pivot = value.tracking?.target ?? target(id)
      setFollow(edit(), pivot, ['move', 'both'].includes(a.carry), ['turn', 'both'].includes(a.carry))
    }
    if (focus_id || focus_bone) {
      const focusID = focus_id ?? id
      const part =
        focus_bone ?? (focusID === value.tracking?.target?.object_id ? value.tracking.target.bone : undefined)
      setFocusPoint(edit(), focus_bone === 'fixed' ? undefined : target(focusID, part))
    }
  }
  // Serialize the smallest authored patch. The native service fences cuts.
  delete change.transform
  for (const k of ['position', 'rotation']) {
    if (!sameValue(previous.transform[k], value.transform[k]))
      (change.transform ??= {})[k] = value.transform[k]
  }
  if (!sameValue(previous.tracking ?? {}, value.tracking ?? {})) change.tracking = value.tracking ?? {}
  if (camera) {
    for (const k of ['focus', 'focus_object_id', 'depth_of_field']) {
      if (value.camera[k] !== previous.camera[k]) (change.camera ??= {})[k] = value.camera[k]
    }
    value = { ...value, camera: { ...value.camera, ...change.camera } }
  } else value = { ...value, light: { ...value.light, ...change.light } }
  const out = solve().objects.find((o) => o.id === object.id)
  check(!trackingOf(out)?.error, trackingOf(out)?.error)
  return out
}
