import { builtInGripProblem } from './handle.ts'
import { Quaternion, Vector3 } from 'three'
import {
  type SceneObject,
  type ObjectUpdate,
  type Scene,
  type AnimationPatch,
} from '../creative-scene/api.ts'
import type { Pose, PosePatch } from '../creative-scene/pose/stored.ts'
import { mergePose } from '../creative-scene/pose/stored.ts'
import { editStart, storedRotations } from '../creative-scene/rig/poseEdit.ts'
import { poseFromScene } from '../creative-scene/rig/pose.ts'
import {
  atFrame,
  gripPose,
  measure,
  palmSocket,
  sideOf,
  report,
  contactMiss,
  contactNote,
  resolveLink,
  rotation,
  quat,
  turnPole,
  v3,
  boneMatrix,
  withHand,
  shaft,
  type GripAxis,
  type Link,
  type Socket,
} from '../creative-scene/rig/attachments.ts'
import { placeLink, nextMarker, type EditScope } from '../creative-scene/rig/editScope.ts'
import { scopedKeys } from '../creative-scene/timeline/scopedKeys.ts'
import { context } from './native.ts'
import { relationCycle } from '../creative-scene/rig/relations.ts'
import { evaluateChannelsAt } from '../creative-scene/timeline/evaluate.ts'

export const contacts = (k?: Link) => [...(k?.driver ? [k.driver] : []), ...(k?.targets ?? [])]
export const isHand = (name: string) => ['rightHand', 'leftHand'].includes(name)
const opposite = (b: string) => (b === 'rightHand' ? 'leftHand' : 'rightHand')
const y = new Vector3(0, 1, 0)
const radians = (d: number) => (d * Math.PI) / 180

export type Action =
  | { op: 'parent'; bone: string; point: number[]; snap: boolean }
  | { op: 'offset'; position: number[]; rotation: number[] }
  | { op: 'attach'; bone: string; point: number[]; snap: boolean; gripAxis?: GripAxis }
  | { op: 'contact'; bone: string; point: number[]; positionOnly?: boolean; gripAxis?: GripAxis }
  | { op: 'fixed' | 'release' | 'transfer' | 'unpin' | 'dropSupport' | 'clear' }
  | { op: 'support'; point: number[] }
  | { op: 'roll' | 'elbow' | 'turn'; degrees: number }
  | { op: 'slide'; point: number[] }
  | { op: 'move'; axis: number; metres: number }

function poseChange(
  raw: SceneObject,
  frame: number,
  current: Pose,
  next: Pose,
  freeze: string[],
  markers: Scene['timeline']['markers'],
  scope: EditScope,
  resume?: number,
): ObjectUpdate | undefined {
  const keys = new Set([...Object.keys(current), ...Object.keys(next), ...freeze])
  const pose: PosePatch = {},
    set: NonNullable<AnimationPatch['set']> = []
  for (const bone of keys) {
    if (!freeze.includes(bone) && JSON.stringify(current[bone]) === JSON.stringify(next[bone])) continue
    const path = 'pose.' + bone + '.rotation'
    const track = raw.animation?.[path]?.keys
    if (frame > 0 || track?.length || resume !== undefined) {
      set.push(
        ...scopedKeys(
          { path, keys: track ?? [], sample: 'quaternion', base: raw.pose?.[bone]?.rotation ?? [0, 0, 0, 1] },
          frame,
          next[bone]?.rotation ?? [0, 0, 0, 1],
          markers,
          scope === 'shot' ? 'shot' : 'interval',
          resume,
        ),
      )
    } else pose[bone] = next[bone] ?? null
  }
  if (!Object.keys(pose).length && !set.length) return
  return {
    object_id: raw.id,
    ...(Object.keys(pose).length ? { pose } : {}),
    ...(set.length ? { animation: { set } } : {}),
  }
}
export function bindingCommand(
  raw: Scene,
  objects: SceneObject[],
  frame: number,
  actor: SceneObject,
  prop: SceneObject,
  action: Action,
  scope: EditScope = 'shot',
): ObjectUpdate[] {
  if (prop.id === actor.id) throw Error('物件不能绑定到自己')
  if ((prop.camera || prop.light) && !['parent', 'offset', 'release', 'clear'].includes(action.op))
    throw Error('摄像机和灯光只支持骨骼父级')
  const onward =
    scope === 'shot' ? nextMarker(raw, frame) : prop.bone_links?.find((k) => k.frame > frame)?.frame
  const later = onward === undefined ? undefined : evaluateChannelsAt(raw, onward).objects
  const s = context(objects, actor, prop),
    t = prop.transform,
    actorID = actor.id
  const obj = raw.objects.find((o) => o.id === prop.id)!
  const previous = atFrame(obj.bone_links, frame)
  if (['parent', 'attach', 'contact'].includes(action.op)) {
    const reason = relationCycle(objects, prop.id, actor.id)
    if (reason) throw Error(reason)
    if (previous?.targets?.length && previous.actor_id !== actorID)
      throw Error('请先解除原骨架的 IK 接触，再更换骨架')
  }
  if (
    previous?.mode === 'parent' &&
    !['parent', 'offset', 'release', 'clear', 'attach', 'contact'].includes(action.op)
  )
    throw Error('普通骨骼父级不控制手部，请先设置握持关系')
  const before = actor.pose ?? {}
  let pose = before,
    key: Link | undefined
  const held = contacts(previous),
    primary = held[0],
    aux = held[1]
  // Changing a grip's axis or pivot must not silently drop the other hand.
  const retainedSupport = (bone: string) =>
    previous?.actor_id === actorID && primary?.bone === bone && aux ? [aux] : []
  const direction = shaft(primary?.grip_axis)
  const preserveAxis = (s: Socket) => (primary?.grip_axis ? { ...s, grip_axis: primary.grip_axis } : s)
  const arm = () => {
    if (!primary || !isHand(primary.bone)) throw Error('请选择手部挂点')
    return primary.bone
  }
  if (
    !['parent', 'attach', 'contact', 'clear'].includes(action.op) &&
    (!previous || previous.mode === 'free' || previous.actor_id !== actorID)
  )
    throw Error('该物件当前未绑定到所选人物')
  if (action.op === 'turn' && !previous?.driver) throw Error('请先让物件跟随手部')
  if (action.op === 'support' && aux) throw Error('副手已经连接，请直接移动副握点')
  if (action.op === 'dropSupport' && !aux) throw Error('该物件当前没有副手')
  const updates: ObjectUpdate[] = []
  const whole = () => ({ ...previous!, frame })
  const follow = (d: Socket, targets: Socket[] = []): Link => ({
    frame,
    mode: 'follow',
    actor_id: actorID,
    driver: d,
    targets,
  })
  const fixed = (targets: Socket[]): Link => ({
    frame,
    mode: 'fixed',
    actor_id: actorID,
    targets,
    placement: t,
  })
  const free: Link = { frame, mode: 'free', placement: t }
  const tools = objects.filter((o) => o.id !== prop.id)
  switch (action.op) {
    case 'parent': {
      // A rigid child reads a bone's final transform, even on a wrist.
      // It never poses fingers or takes a hand away from a grip constraint.
      const { bone, point, snap } = action
      const driver = snap
        ? { bone, point, position: [0, 0, 0], rotation: [0, 0, 0, 1] }
        : measure(s, t, bone, point)
      key = { frame, mode: 'parent', actor_id: actorID, driver }
      break
    }
    case 'offset': {
      if (!previous?.driver) throw Error('此关系没有骨骼偏移')
      key = {
        ...previous,
        frame,
        driver: { ...previous.driver, position: action.position, rotation: action.rotation },
      }
      break
    }
    case 'attach': {
      const { bone, point, snap } = action
      let socket = measure(s, t, bone, point)
      if (snap) {
        if (isHand(bone)) {
          pose = gripPose(before, sideOf(bone))
          const p = s.rig
          resolveLink(s, pose, free, t)
          socket = palmSocket(p, sideOf(bone), point)
          const axis = y
            .clone()
            .applyQuaternion(quat(socket.rotation))
            .applyQuaternion(rotation(boneMatrix(p, bone)))
          if (axis.y < -0.2)
            socket.rotation = quat(socket.rotation)
              .multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), Math.PI))
              .toArray()
        } else socket = { bone, point, position: [0, 0, 0], rotation: [0, 0, 0, 1] }
      }
      if (action.gripAxis) {
        socket.grip_axis = action.gripAxis
        if (snap)
          socket.rotation = quat(socket.rotation)
            .multiply(new Quaternion().setFromUnitVectors(shaft(action.gripAxis), y))
            .toArray()
      }
      key = follow(socket, retainedSupport(bone))
      break
    }
    case 'contact': {
      const side = sideOf(action.bone)
      if (!isHand(action.bone)) throw Error('接触需要选择一只手')
      if (action.positionOnly) {
        const palm = palmSocket(s.rig, side, action.point)
        key = fixed([
          { ...palm, position_only: true, grip_axis: action.gripAxis },
          ...retainedSupport(action.bone),
        ])
      } else {
        const h = withHand(s, pose, t, side, action.point, false, action.gripAxis)
        pose = h.pose
        key = fixed([h.socket, ...retainedSupport(action.bone)])
      }
      break
    }
    case 'release':
      key = free
      break
    case 'clear':
      return [{ object_id: obj.id, bone_links: obj.bone_links?.filter((k) => k.frame !== frame) ?? [] }]
    case 'fixed':
      key = fixed(held.filter((h) => isHand(h.bone)))
      if (!key.targets?.length) key = free
      break
    case 'unpin':
      key = follow(preserveAxis(measure(s, t, arm(), primary.point)), held.slice(1))
      break
    case 'support': {
      const side = sideOf(opposite(arm()))
      const delta = v3(action.point).sub(v3(primary.point))
      if (delta.clone().multiply(v3(t.scale)).length() < 0.085) throw Error('手掌间距不足，请留出至少 8.5 cm')
      const h = withHand(s, pose, t, side, action.point, delta.dot(direction) > 0, primary.grip_axis)
      pose = h.pose
      key = previous!.mode === 'fixed' ? fixed([primary, h.socket]) : follow(primary, [h.socket])
      break
    }
    case 'dropSupport':
      key = previous!.mode === 'fixed' ? fixed([primary]) : follow(primary)
      break
    case 'transfer': {
      const to = opposite(arm())
      if (!aux) {
        const h = withHand(s, pose, t, sideOf(to), primary.point, false, primary.grip_axis)
        if (contactMiss(h.report) > 0.003) throw Error(contactNote(h.report) + '，请先移近道具')
        pose = h.pose
      } else {
        const check = report(s, aux, t)
        if (contactMiss(check) > 0.003) throw Error('副手尚未贴合。' + contactNote(check) + '，请先调整握点')
      }
      key = follow(preserveAxis(measure(s, t, to, aux?.point ?? primary.point)), aux ? [primary] : [])
      break
    }

    case 'turn': {
      const bone = arm()
      const base = rotation(boneMatrix(s.rig, bone))
      const axis = direction
        .clone()
        .applyQuaternion(quat(t.rotation))
        .applyQuaternion(rotation(s.parent))
        .applyQuaternion(rotation(s.actor).invert())
      const target = new Quaternion().setFromAxisAngle(axis, radians(action.degrees)).multiply(base)
      const start = editStart(s.rig, poseFromScene(pose, s.rig.prepared), [bone])
      const q = storedRotations(s.rig, start, [bone], new Map([[bone, target]]))
      pose = mergePose(pose, { [bone]: { rotation: q[bone] } }) ?? {}
      break
    }
    case 'elbow': {
      if (!aux) throw Error('请先启用双手握持')
      key = whole()
      key.targets = key.targets!.map((h) => (h === aux ? turnPole(s, h, radians(action.degrees)) : h))
      break
    }
    case 'slide': {
      if (!aux) throw Error('请先启用双手握持')
      if (v3(action.point).sub(v3(primary.point)).multiply(v3(t.scale)).length() < 0.085)
        throw Error('手掌间距不足，请留出至少 8.5 cm')
      key = whole()
      key.targets = key.targets!.map((h) => (h === aux ? { ...h, point: action.point } : h))
      break
    }
    case 'roll': {
      const spin = new Quaternion().setFromAxisAngle(direction, radians(action.degrees))
      if (previous?.driver)
        key = follow(
          { ...primary, rotation: quat(primary.rotation).multiply(spin).normalize().toArray() },
          held.slice(1),
        )
      else {
        const q = quat(t.rotation).multiply(spin).normalize()
        const pivot = v3(primary.point).multiply(v3(t.scale))
        const pos = v3(t.position)
          .add(pivot.clone().applyQuaternion(quat(t.rotation)))
          .sub(pivot.applyQuaternion(q))
        key = { ...whole(), placement: { ...t, position: pos.toArray(), rotation: q.toArray() } }
      }
      break
    }
    case 'move': {
      const position = v3(t.position)
      position.setComponent(action.axis, position.getComponent(action.axis) + action.metres)
      if (previous?.driver)
        key = follow(
          preserveAxis(measure(s, { ...t, position: position.toArray() }, primary.bone, primary.point)),
          held.slice(1),
        )
      else key = { ...(previous ?? free), frame, placement: { ...t, position: position.toArray() } }
      break
    }
  }
  if (key) {
    if (['support', 'slide', 'transfer'].includes(action.op)) {
      const issue = builtInGripProblem(prop, key)
      if (issue) throw Error(issue)
    }
    const reserved = new Set((key.mode === 'parent' ? [] : contacts(key)).map((h) => h.bone).filter(isHand))
    if (reserved.size) {
      const until = Math.min(
        onward ?? Infinity,
        obj.bone_links?.find((k) => k.frame > frame)?.frame ?? Infinity,
      )
      for (const o of tools) {
        const candidates = [
          atFrame(o.bone_links, frame),
          ...(o.bone_links ?? []).filter((k) => k.frame > frame && k.frame < until),
        ]
        const conflict = candidates.find(
          (k) =>
            k?.mode !== 'parent' && k?.actor_id === actorID && contacts(k).some((h) => reserved.has(h.bone)),
        )
        if (conflict)
          throw Error('第 ' + Math.max(frame, conflict.frame) + ' 帧手已被「' + o.name + '」占用，请先松开')
      }
    }
    const resolved = resolveLink(s, pose, key, t)
    pose = resolved.pose
    const links = placeLink(
      raw,
      obj,
      key,
      scope,
      onward === undefined
        ? undefined
        : {
            frame: onward,
            mode: 'free',
            placement: key.mode === 'parent' ? undefined : later?.find((o) => o.id === obj.id)?.transform,
          },
    )
    updates.push({
      object_id: prop.id,
      bone_links: links,
      // Passive keys overlay ordinary animation. Do not rewrite the base
      // transform or create a pending transform draft on a keyed camera.
      ...(frame === 0 && key.mode !== 'parent' && previous?.mode !== 'parent'
        ? { transform: resolved.transform }
        : {}),
    })
  }
  const freeze = key
    ? (previous?.targets?.flatMap((s) => ['UpperArm', 'LowerArm', 'Hand'].map((k) => sideOf(s.bone) + k)) ??
      [])
    : []
  const change = poseChange(
    raw.objects.find((o) => o.id === actorID)!,
    frame,
    before,
    pose,
    freeze,
    raw.timeline?.markers ?? [],
    scope,
    obj.bone_links?.find((k) => k.frame > frame)?.frame ?? onward,
  )
  if (change) updates.push(change)
  return updates
}
