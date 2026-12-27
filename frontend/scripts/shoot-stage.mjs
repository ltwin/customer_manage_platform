// Generic staging adapter for direct_frame. Geometry describes only the
// physical space. The caller must choose actors, poses and a camera.
import { Quaternion, Vector3 } from 'three'
import { builtinPose } from '../src/creative-scene/pose/builtin.ts'
import { builtinModel } from '../src/creative-scene/models/catalog.ts'
import { solvePoseOnScene } from '../src/creative-scene/pose/solvePose.ts'
import { BodyRig } from '../src/shootpose/body.ts'
import { blankTake } from '../src/shootpose/frame.ts'
import { itemKinds, gear, canShare } from '../src/shootpose/props.ts'
import { nativeEquipment } from '../src/shootpose/layout.ts'
import { handleProblem } from '../src/shootbinding/handle.ts'
import { syncGrip, gripStats, sockets } from '../src/shootbinding/grip.ts'
import { contactMiss } from '../src/creative-scene/rig/attachments.ts'
import { localMatrix } from '../src/creative-scene/state/world.ts'

export const studioSizes = { studio_small: [4, 4, 4], studio_medium: [6, 5, 4], studio_large: [8, 6, 5] }
const requireValue = (v, why) => {
  if (!v) throw Error(why)
}
const finite = (n, max = 100) => {
  requireValue(Number.isFinite(n) && Math.abs(n) <= max, '尺寸或数值超出范围')
  return n
}
const xyz = (v) => {
  requireValue(Array.isArray(v) && v.length === 3, '坐标应为 [x,y,z] 米')
  return v.map((x) => finite(x))
}
const heading = (degrees) =>
  new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), (finite(degrees, 360) * Math.PI) / 180)
const title = (s) => {
  requireValue(typeof s === 'string' && s.trim() && s.length <= 48, '请给出人物或景物名称')
  return s.trim()
}

export function buildStage(add, design, report) {
  const { place, blocks = [] } = design
  const cyc = Object.hasOwn(studioSizes, place) ? studioSizes[place] : undefined
  requireValue(
    cyc || ['glass', 'hall', 'booth', 'custom', 'empty'].includes(place),
    '场地可选 hall、glass、booth、studio_small、studio_medium、studio_large、custom 或 empty',
  )
  const box = (name, at, w, h, d, rot) =>
    add(
      'primitive',
      name,
      at,
      { primitive: { builtin: 'box@1', params: { width: w, height: h, depth: d } } },
      rot,
    )
  if (cyc) {
    const [w, d, h] = cyc
    const z = -d / 2,
      r = 0.42
    box('背景墙', [0, r, z - 0.025], w, h - r, 0.05)
    // Tangent strips describe the curved wall/floor transition. Object
    // origins are at the bottom of each editable strip.
    for (let i = 0; i < 12; i++) {
      const a = (i * Math.PI) / 24,
        b = a + Math.PI / 24
      const y = r * (1 - Math.cos(a)),
        depth = z + r * (1 - Math.sin(a))
      const rot = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), (a + b) / 2 - Math.PI / 2)
      box('弧面 ' + (i + 1), [0, y, depth], w, 2 * r * Math.sin((b - a) / 2) + 0.001, 0.019, rot.toArray())
    }
    for (const x of [-1, 1]) box((x < 0 ? '左' : '右') + '侧墙', [x * (w / 2 + 0.025), 0, 0], 0.05, h, d)
    report.studio_m = cyc
    const [x, y, depth] = xyz(design.camera?.at)
    if (Math.abs(x) > w / 2 || y < 0 || y > h || Math.abs(depth) > d / 2)
      report.warnings.push('机位超出棚体，须确认开口或调整焦距')
  }
  requireValue(Array.isArray(blocks), 'blocks 使用数组')
  for (const b of blocks) {
    const [w, h, d] = xyz(b.size)
    requireValue(Math.min(w, h, d) >= 0.01, '场景大型各边至少 0.01 米')
    box(title(b.name), xyz(b.at), w, h, d, heading(b.yaw ?? 0).toArray())
  }
}
function handPose(side, p, prop) {
  const preset = prop && (prop.hand === side || prop.two) ? 'grip' : p[side + '_hand']
  if (!preset) return
  requireValue(['grip', 'relax', 'open', 'fist', 'point', 'pinch'].includes(preset), '请指定支持的手势')
  return { preset }
}
function handObject(person, rig, actor, add, notes) {
  const spec = person.prop
  if (!spec) return
  requireValue(
    itemKinds.includes(spec.kind) && ['left', 'right'].includes(spec.hand),
    '请指定有效内置道具和握持手',
  )
  requireValue(!spec.two || canShare(spec.kind), '该道具只能单手持握')
  const item = {
    ...gear(spec.kind, spec.hand, !!spec.two),
    roll: finite(spec.roll ?? 0, 360),
    size: finite(spec.size ?? 1, 3),
    reverse: !!spec.reverse,
  }
  requireValue(item.size >= 0.2, '道具缩放过小')
  const take = syncGrip(rig, { ...blankTake(), body: rig.id, pose: actor.pose, gear: [item] })
  actor.pose = take.pose
  const issue = handleProblem(item.kind, item.size, sockets(take.gear[0]))
  if (issue) throw Error(issue)
  const distances = gripStats(rig, take, take.gear[0]).map(contactMiss)
  requireValue(
    distances.every((x) => x <= 0.003),
    '手部没有贴合道具，请调整两腕距离或使用单手',
  )
  notes.prop = {
    kind: item.kind,
    hand: item.side,
    estimated_palm_gap_mm: distances.map((x) => Math.round(x * 10000) / 10),
  }
  for (const o of nativeEquipment(take, rig, actor.id)) {
    const { model, material_slots, bone_links } = o
    const tr = o.transform
    const at = new Vector3().fromArray(tr.position).applyMatrix4(localMatrix(actor.transform))
    const q = new Quaternion()
      .fromArray(actor.transform.rotation)
      .multiply(new Quaternion().fromArray(tr.rotation))
    const next = add(o.kind, o.name, at.toArray(), { model, material_slots, bone_links }, q.toArray())
    next.transform.scale = tr.scale
  }
}
export function stagePeople(add, d, skeleton, report, performance) {
  requireValue(Array.isArray(d.actors), 'actors 必须为数组，空镜明确传 []')
  requireValue(!d.body && !d.sword, '多人或空镜使用 actors，不能混用旧版 body/sword')
  const points = {}
  const policy = d.limits ?? {}
  const camera = xyz(d.camera?.at)
  report.actors = []
  for (const [index, p] of d.actors.entries()) {
    requireValue(['female', 'male'].includes(p.model), '请确认素体类型')
    requireValue(!p.prop || policy.props !== 'none', '已确认空手，请移除道具')
    requireValue(
      !p.prop || policy.props !== 'grip' || p.prop.kind === '握柄',
      '实拍只有握柄，完整道具请放在合成目标版',
    )
    const id = 'body_' + p.model + '@1',
      model = builtinModel(id),
      template = skeleton(model)
    const a = add(
      'model_instance',
      title(p.name),
      xyz(p.at),
      { model: { builtin: id } },
      heading(p.yaw ?? 0).toArray(),
    )
    const poseID = p.pose_id ?? p.pose
    requireValue(!poseID || typeof poseID === 'string', 'pose_id 应填写姿态资产 ID')
    const base = poseID ? builtinPose(poseID) : undefined
    requireValue(!poseID || base, '姿态资产不存在，请先检索有效内置 ID')
    requireValue(
      base ||
        Object.keys(p.joints ?? {}).length > 0 ||
        p.ik?.length ||
        (performance && (p.initial_pose || p.layers?.length || p.balance)),
      '需给出姿态资产、关节或 IK 目标',
    )
    const joints = p.joints ?? {}
    for (const axes of Object.values(joints)) for (const v of Object.values(axes)) finite(v, 360)
    const goals = p.ik ?? []
    requireValue(
      Array.isArray(goals) && new Set(goals.map((k) => k.end)).size === goals.length,
      '同一只手脚只能有一个 IK 目标',
    )
    const ik = goals
      .filter((k) => !performance || (k.relative_to === undefined && k.offset_m === undefined))
      .map((k) => {
        requireValue(
          ['leftHand', 'rightHand', 'leftFoot', 'rightFoot'].includes(k.end),
          'IK 仅支持双手和双脚',
        )
        return { end: k.end, position: xyz(k.at), pole_hint: k.pole ? xyz(k.pole) : undefined }
      })
    const input = {
      template,
      scene: { objects: [a] },
      models: {},
      sceneRevision: '1',
      request: {
        object_id: a.id,
        frozen_scene_revision: 1,
        base_pose: base ? { mode: 'asset', builtin_id: base.id, mirror: !!p.mirror } : { mode: 'reset' },
        resolved_asset: base,
        joint_mode: base ? 'add' : 'set',
        joints,
        hips_position: p.offset ? xyz(p.offset) : undefined,
        head_look_at: p.gaze ? { position: xyz(p.gaze) } : undefined,
        left_hand_pose: handPose('left', p, p.prop),
        right_hand_pose: handPose('right', p, p.prop),
        ik,
      },
    }
    const result = performance ? performance(input, p, report) : solvePoseOnScene(input)
    a.pose = Object.fromEntries(Object.entries(result.pose).filter(([, v]) => v))
    const rig = new BodyRig(id, template)
    const notes = {
      name: a.name,
      object_id: a.id,
      pose_id: base?.id,
      ...(result.study && { study: result.study }),
      limits: result.clamped,
      ik: result.ik_results ?? [],
    }
    const misses = notes.ik.filter((k) => !k.reached)
    if (misses.length)
      report.warnings.push(
        a.name +
          ' · ' +
          misses.map((k) => k.end + ' 未到目标 ' + (100 * k.residual_m).toFixed(1) + ' cm').join('，'),
      )
    if (
      p.prop &&
      misses.some((k) => k.end === p.prop.hand + 'Hand' || (p.prop.two && k.end.endsWith('Hand')))
    )
      throw Error('握持手不可达。' + report.warnings.at(-1))
    handObject(p, rig, a, add, notes)
    rig.set(a.pose)
    const world = localMatrix(a.transform)
    for (const bone of ['head', 'hips', 'leftFoot', 'rightFoot', 'leftHand', 'rightHand']) {
      points[index + 1 + '.' + bone] = rig.point(bone).applyMatrix4(world)
    }
    points[index + 1 + '.crown'] = points[index + 1 + '.head'].clone().add(new Vector3(0, 0.18, 0))
    const [x, , z] = a.transform.position
    notes.horizontal_m = +Math.hypot(camera[0] - x, camera[2] - z).toFixed(3)
    if (policy.retreat_m != null && notes.horizontal_m > finite(policy.retreat_m))
      report.warnings.push(a.name + ' · 机位至站位水平距离超过现场退距')
    report.actors.push(notes)
  }
  report.metres = Object.fromEntries(
    Object.entries(points).map(([k, v]) => [k, v.toArray().map((x) => +x.toFixed(3))]),
  )
  return points
}
