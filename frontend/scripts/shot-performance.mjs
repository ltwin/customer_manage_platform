import { plantedBalance } from './shot-balance.mjs'
import { Vector3 } from 'three'
import { poseParts } from '../src/creative-scene/pose/semantic.ts'
import { builtinPose } from '../src/creative-scene/pose/builtin.ts'
import { solvePoseOnScene } from '../src/creative-scene/pose/solvePose.ts'
import { mergePose } from '../src/creative-scene/pose/stored.ts'
import { BodyRig } from '../src/shootpose/body.ts'
import { localMatrix } from '../src/creative-scene/state/world.ts'

export const check = (v, message) => {
  if (!v) throw Error(message)
}
const sides = ['left', 'right']
const points = ['hips', 'chest', 'head', ...sides.flatMap((side) => [side + 'Hand', side + 'Foot'])]
const cm = (m) => Math.round(m * 1000) / 10

function landmarks(rig, pose) {
  rig.set(pose ?? {})
  return Object.fromEntries(points.map((k) => [k, rig.point(k)]))
}
function solveOn(input, actor, request) {
  const reply = solvePoseOnScene({ ...input, scene: { objects: [actor] }, request })
  return { ...reply, pose: mergePose(actor.pose, reply.pose) ?? {} }
}
function vector(v) {
  return Array.isArray(v) && v.length === 3 && v.every((x) => Number.isFinite(x) && Math.abs(x) < 100)
}

// Layer an explicitly chosen part over the base in the target rig's coordinates.
// The solver returns a PATCH; leaving out the merge silently resets untouched limbs.
export function perform(input, person, report) {
  const actor = input.scene.objects[0],
    req = input.request
  const rig = new BodyRig(actor.model.builtin, input.template)
  const rest = landmarks(rig, {})
  const anchor = { ...actor, pose: person.initial_pose }
  const layers = person.layers ?? []
  check(Array.isArray(layers) && layers.length <= 6, 'layers 应为少量部位参考')
  const base = req.resolved_asset
  const start = base
    ? solveOn(input, anchor, {
        object_id: actor.id,
        base_pose: { ...req.base_pose, reset_unlisted: true },
        resolved_asset: base,
      }).pose
    : (anchor.pose ?? {})
  const prior = landmarks(rig, start)
  let pose = start
  for (const part of layers) {
    const asset = builtinPose(part.pose_id)
    check(asset, '请确认部位参考的内置姿态 ID')
    check(
      Array.isArray(part.parts) && part.parts.length && part.parts.every((x) => poseParts.includes(x)),
      '请明确借用哪一部分动作',
    )
    check(
      part.blend === undefined || (Number.isFinite(part.blend) && part.blend > 0 && part.blend <= 1),
      '部位参考的 blend 应在 0 到 1 之间',
    )
    pose = solveOn(
      input,
      { ...actor, pose },
      {
        object_id: actor.id,
        base_pose: {
          mode: 'asset',
          parts: part.parts,
          blend: part.blend,
          mirror: !!part.mirror,
          builtin_id: asset.id,
        },
        resolved_asset: asset,
      },
    ).pose
  }
  const mode = base || layers.length || person.initial_pose ? 'add' : 'set'
  const request = { ...req, base_pose: { mode: 'keep' }, resolved_asset: undefined, joint_mode: mode }
  const solve = (ik) => solveOn(input, { ...actor, pose }, { ...request, ik })
  let final = solve(req.ik)
  // If instructed to plant a foot, preserve its designed X/Z and correct the
  // ankle against the rig's standing height. Never guess a knee direction.
  const plants = person.plant ?? []
  check(Array.isArray(plants) && plants.every((x) => sides.includes(x)), 'plant 只接受 left 或 right')
  if (person.balance) {
    const balance = plantedBalance(rig, person, actor, rest, final.pose, request)
    final = solveOn(input, { ...actor, pose }, { ...request, ...balance })
    for (const side of sides) final.pose = rig.foot(final.pose, side, [person[side + '_foot_yaw'] ?? 0, 0, 0])
    if (final.ik_results?.some((k) => k.end.endsWith('Foot') && k.residual_m > 0.01))
      throw Error('当前落脚点未能同时贴地，请缩小步幅或重新分配髋位。')
  } else if (plants.length) {
    const ik = [...(req.ik ?? [])]
    const world = localMatrix(actor.transform)
    const current = landmarks(rig, final.pose)
    for (const side of new Set(plants)) {
      const end = side + 'Foot'
      if (ik.some((k) => k.end === end)) continue
      const p = current[end].clone().applyMatrix4(world)
      const pole = person[side + '_knee']
      if (pole !== undefined) check(vector(pole), '膝向须为三元向量')
      p.y = rest[end].y + actor.transform.position[1]
      ik.push({ end, position: p.toArray(), ...(pole ? { pole_hint: pole } : {}) })
    }
    final = solve(ik)
    for (const side of new Set(plants))
      final.pose = rig.foot(final.pose, side, [0, person[side + '_foot_yaw'] ?? 0, 0])
  }
  // With an explicit bend, the direction takes precedence over distance.
  // Never modify a planted foot, a shared grip or an exact IK goal implicitly.
  const goals = person.ik ?? []
  check(
    !goals.some((g) => g.bend != null && (g.relative_to !== undefined || g.offset_m !== undefined)),
    '相对目标不能叠加 bend',
  )
  if (goals.some((g) => g.bend != null)) {
    rig.set(final.pose)
    const mat = localMatrix(actor.transform)
    const point = (k) => rig.point(k).applyMatrix4(mat)
    const adjusted = goals
      .filter((g) => g.bend != null)
      .map((g) => {
        const arm = g.end.endsWith('Hand'),
          side = g.end.startsWith('left') ? 'left' : 'right'
        check(Number.isFinite(g.bend) && g.bend >= 1 && g.bend <= 145, 'ik.bend 填 1–145 度，精确到点请省略')
        check(
          arm
            ? !person.prop || !(person.prop.two || person.prop.hand === side)
            : !person.balance && !plants.includes(side),
          '固定接触点与指定屈角不可同时使用',
        )
        const root = point(side + 'Upper' + (arm ? 'Arm' : 'Leg')),
          mid = point(side + 'Lower' + (arm ? 'Arm' : 'Leg'))
        const a = root.distanceTo(mid),
          b = mid.distanceTo(point(g.end))
        const dir = new Vector3(...g.at).sub(root)
        check(dir.lengthSq() > 1e-8, '屈角需要明确手脚朝向，不能把目标放在肩或髋上')
        const dist = Math.sqrt(a * a + b * b + 2 * a * b * Math.cos((g.bend * Math.PI) / 180))
        return { end: g.end, position: dir.setLength(dist).add(root).toArray(), pole_hint: g.pole }
      })
    const bent = solveOn(
      input,
      { ...actor, pose: final.pose },
      { object_id: actor.id, base_pose: { mode: 'keep' }, ik: adjusted },
    )
    final = {
      ...final,
      pose: bent.pose,
      ik_results: [
        ...(final.ik_results ?? []).filter((k) => !adjusted.some((x) => x.end === k.end)),
        ...(bent.ik_results ?? []),
      ],
    }
  }
  // Resolve anchors after torso, stance, gaze and all absolute goals. Arm IK
  // leaves the anchored bones alone. Evaluate both arms from the same pose.
  check(
    goals.every((g) => g.reserve_bend === undefined || g.relative_to !== undefined),
    'reserve_bend 仅用于相对手势',
  )
  const anchors = goals.filter((g) => g.relative_to !== undefined || g.offset_m !== undefined)
  if (anchors.length) {
    rig.set(final.pose)
    const mat = localMatrix(actor.transform)
    const targets = anchors.map((g) => {
      check(
        ['leftHand', 'rightHand'].includes(g.end) &&
          [
            'hips',
            'chest',
            'head',
            'leftUpperArm',
            'rightUpperArm',
            'leftUpperLeg',
            'rightUpperLeg',
          ].includes(g.relative_to),
        '相对定位只用于手，参考点为髋、胸、头、左右肩或大腿根',
      )
      check(
        g.at === undefined &&
          g.bend === undefined &&
          vector(g.offset_m) &&
          g.offset_m.every((v) => Math.abs(v) <= 1.5) &&
          (!g.pole || vector(g.pole)),
        '相对目标只给 relative_to、offset_m 与可选 pole，不叠加 at 或 bend',
      )
      const side = g.end.startsWith('left') ? 'left' : 'right'
      check(!person.prop || !(person.prop.two || person.prop.hand === side), '持物手不能叠加身体相对目标')
      const position = rig
        .point(g.relative_to)
        .add(new Vector3(...g.offset_m))
        .applyMatrix4(mat)
      // A free gesture may explicitly reserve a bend. Never silently shorten
      // an exact target or treat the preference as a physical contact.
      if (g.reserve_bend !== undefined) {
        check(
          Number.isFinite(g.reserve_bend) && g.reserve_bend >= 1 && g.reserve_bend <= 135,
          'reserve_bend 取 1–135 度',
        )
        const shoulder = rig.point(side + 'UpperArm').applyMatrix4(mat)
        const elbow = rig.point(side + 'LowerArm').applyMatrix4(mat)
        const a = shoulder.distanceTo(elbow),
          b = elbow.distanceTo(rig.point(g.end).applyMatrix4(mat))
        const reach = Math.sqrt(a * a + b * b + 2 * a * b * Math.cos((g.reserve_bend * Math.PI) / 180))
        const direction = position.clone().sub(shoulder)
        if (direction.length() > reach) {
          report.warnings.push(
            (side === 'left' ? '左' : '右') +
              '手按保留屈肘角回收 ' +
              cm(direction.length() - reach) +
              ' cm，请看画内落点',
          )
          position.copy(direction.setLength(reach).add(shoulder))
        }
      }
      return { end: g.end, position: position.toArray(), pole_hint: g.pole }
    })
    const posed = solveOn(
      input,
      { ...actor, pose: final.pose },
      { object_id: actor.id, base_pose: { mode: 'keep' }, ik: targets },
    )
    final = {
      ...final,
      pose: posed.pose,
      ik_results: [...(final.ik_results ?? []), ...(posed.ik_results ?? [])],
      clamped: [...(final.clamped ?? []), ...(posed.clamped ?? [])],
    }
  }
  const after = landmarks(rig, final.pose)
  const delta = Object.fromEntries(points.map((k) => [k, cm(after[k].distanceTo(prior[k]))]))
  const ground = sides.map((side) => cm(after[side + 'Foot'].y - rest[side + 'Foot'].y))
  const changed = Object.keys({ ...start, ...final.pose }).filter(
    (b) => JSON.stringify(start[b]) !== JSON.stringify(final.pose[b]),
  )
  const support = changed.some((b) => /hips|Leg|Foot|Toes/.test(b))
  // Check motion relative to hips. Translating the whole body can change
  // support without changing the silhouette or adapting a single joint.
  const relative = ['chest', 'leftHand', 'rightHand', 'leftFoot', 'rightFoot'].map((k) =>
    after[k].clone().sub(after.hips).distanceTo(prior[k].clone().sub(prior.hips)),
  )
  const inherited = !!base && relative.every((d) => d < 0.015)
  const unaltered = base && !changed.some((b) => /hips|spine|chest|Shoulder|Arm|Leg|Foot|Toes/.test(b))
  const reason = typeof person.keep_reason === 'string' && person.keep_reason.trim()
  if (unaltered && !reason)
    throw Error(
      actor.name + '：仍是资产原动作。请根据动作动机设计身体变化，或用 keep_reason 解释保留原姿的理由。',
    )
  if (inherited && !reason)
    report.warnings.push(
      actor.name + ' · 四肢和胸腔相对髋几乎未变。若非刻意保留，请按角色改一处发力关系，先看示范视角。',
    )
  if (base && !support && !reason) report.warnings.push(actor.name + ' · 支撑仍沿用底姿，核对髋位与发力脚')
  if (ground.some((v) => v < -4) || ground.every((v) => v > 5))
    report.warnings.push(actor.name + ' · 左右脚踝相对站姿高度 ' + ground.join(' / ') + ' cm，核对脚底和地面')
  const weight = person.support
  if (sides.includes(weight)) {
    const foot = weight + 'Foot'
    const span = new Vector3().subVectors(after.hips, after[foot])
    if (ground[sides.indexOf(weight)] > 6)
      report.warnings.push(actor.name + ' · 指定承重脚离地，考虑脚部 IK 或调整髋位')
    if (Math.hypot(span.x, span.z) > 0.5)
      report.warnings.push(actor.name + ' · 髋部与支撑脚相距较远，需核对是否能定住')
  }
  if (final.clamped?.length) report.warnings.push(actor.name + ' · 有关节到达活动限位，请复看')
  return {
    ...final,
    study: {
      base: base?.label ?? (person.initial_pose ? '来源帧' : '原创动作'),
      ...(base ? { inherited } : {}),
      layers: layers.map((x) => ({ name: builtinPose(x.pose_id).label, parts: x.parts })),
      support_changed: support,
      ...(person.balance
        ? { balance: { bend: person.balance.bend, left_pct: person.balance.left_pct } }
        : {}),
      ...(reason ? { keep_reason: reason.slice(0, 160) } : {}),
      before_grip_delta_cm: delta,
      ankle_height_cm: ground,
    },
  }
}
