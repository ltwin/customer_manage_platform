import { MathUtils, Matrix3, Matrix4, Object3D, Quaternion, Vector3 } from 'three'
import type { components } from '../../api/schema'
import { readScene, type EvaluatedScene, type SceneDocument, type SceneObject } from '../api.ts'
import { modelCache, type SceneModel } from '../models/cache.ts'
import { summaryOf } from '../models/catalog.ts'
import { modelKey } from '../models/key.ts'
import { humanBones, isHumanBone, mirrorBone, standardAncestor } from '../rig/bones.ts'
import { posableOf, pose, poseFromScene, type Posable, type Posing } from '../rig/pose.ts'
import { editStart, storedRotations } from '../rig/poseEdit.ts'
import { inRoot, quatIn } from '../rig/retarget.ts'
import type { SkeletonTemplate } from '../rig/template.ts'
import { evaluateAt } from '../timeline/evaluate.ts'
import { ikChains, solveTwoBone, twoBone } from './ik.ts'
import {
  applySemanticBone,
  axisQuat,
  handPoseToQ,
  positiveW,
  resolvePoseParts,
  type HandPoseSpec,
  type JointMode,
  type PosePart,
} from './semantic.ts'
import { canonicalQuaternion, normalizeBoneField, restPosition, restRotation } from './stored.ts'

// Pure-CPU 4-stage humanoid pose solver (api: 助手角色摆姿工具, patterns: 人形关节语义与手势映射).
// Runs independently of WebGL/WebGPU and 3D editor UI by creating an isolated
// Posable instance and driving every stage through rig/pose.ts:pose().

export type SolvePosePayload = components['schemas']['CreativeSceneSolvePosePayload']
export type PoseClampInfo = components['schemas']['CreativeScenePoseClampInfo']
export type PoseIKEnd = components['schemas']['CreativeScenePoseIKEnd']
export type PoseIKResult = components['schemas']['CreativeScenePoseIKResult']
export type HeadLookAtResult = components['schemas']['CreativeSceneHeadLookAtResult']
export type PoseLandmarks = components['schemas']['CreativeScenePoseLandmarks']
export type BonePose = components['schemas']['CreativeSceneBonePose']

export type PoleHintDirection = 'out' | 'in' | 'back' | 'forward' | 'up' | 'down'
export type PoleHint = PoleHintDirection | readonly [number, number, number]

export type BasePoseSpec = {
  mode: 'keep' | 'reset' | 'asset'
  builtin_id?: string
  content_revision_id?: string
  blend?: number
  mirror?: boolean
  parts?: readonly PosePart[]
  reset_unlisted?: boolean
}

export type ResolvedPoseAsset = {
  bones: Readonly<Record<string, BonePose>>
  leg_length_m?: number
}

export type WorldTargetSpec = {
  position?: readonly [number, number, number]
  object_id?: string
  anchor?: string
  offset_m?: readonly [number, number, number]
}

export type IKTargetSpec = WorldTargetSpec & {
  end: PoseIKEnd
  pole_hint?: PoleHint
}

export type SolvePoseRequest = {
  object_id: string
  frame?: number
  preserve_frames?: readonly number[]
  frozen_scene_revision: number
  base_pose: BasePoseSpec
  resolved_asset?: ResolvedPoseAsset
  joint_mode?: JointMode
  joints?: Readonly<Record<string, Readonly<Record<string, number>>>>
  hips_position?: readonly [number, number, number]
  left_hand_pose?: HandPoseSpec
  right_hand_pose?: HandPoseSpec
  head_look_at?: WorldTargetSpec
  ik?: readonly IKTargetSpec[]
}

/** Failure attributable to model geometry, missing rig/target or GLB loading (maps to job code `solve_error`). */
export class SolvePoseError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SolvePoseError'
  }
}

const maxClampedEntries = 64
const landmarkBones = ['hips', 'head', 'leftHand', 'rightHand', 'leftFoot', 'rightFoot'] as const
const neckParentCandidates = ['upperChest', 'chest', 'spine', 'hips'] as const
const neckChainOrder = ['hips', 'spine', 'chest', 'upperChest'] as const

const clampOffset = (m: number) => MathUtils.clamp(m, -100, 100)

function roundDec(v: number, digits: number): number {
  const scale = 10 ** digits
  const r = Math.round(v * scale) / scale
  return r === 0 ? 0 : r
}

const roundVec = (v: Vector3, digits: number): [number, number, number] => [
  roundDec(v.x, digits),
  roundDec(v.y, digits),
  roundDec(v.z, digits),
]

function arraysEqual(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i])
}

/** Shortest-arc geodesic blend matching pose/library.ts: q_start · (q_start⁻¹ · q_goal)^t. */
function blendQuat(start: Quaternion, goal: Quaternion, t: number): Quaternion {
  const delta = start.clone().invert().multiply(goal).normalize()
  if (start.dot(goal) < 0) delta.set(-delta.x, -delta.y, -delta.z, -delta.w)
  const axis = new Vector3(delta.x, delta.y, delta.z)
  const angle = 2 * Math.atan2(axis.length(), Math.abs(delta.w))
  if (angle < 1e-7) return start.clone().normalize()
  if (Math.abs(delta.w) < 1e-7) {
    const first = [axis.x, axis.y, axis.z].find((x) => Math.abs(x) > 1e-9) ?? 1
    if (first < 0) axis.negate()
  }
  return start.clone().multiply(new Quaternion().setFromAxisAngle(axis.normalize(), angle * t)).normalize()
}

/** Document-space world matrix for object id (Y-up, matching backend sceneWorld). */
export function objectWorldMatrix(objects: ReadonlyMap<string, SceneObject>, id: string): Matrix4 {
  const chain: SceneObject[] = []
  const seen = new Set<string>()
  for (let at: SceneObject | undefined = objects.get(id); at; at = at.parent_id ? objects.get(at.parent_id) : undefined) {
    if (seen.has(at.id)) throw new SolvePoseError(`物件 ${id} 的父级链存在循环`)
    seen.add(at.id)
    chain.unshift(at)
  }
  if (!chain.length) throw new SolvePoseError(`场景中找不到物件 ${id}`)
  const m = new Matrix4()
  for (const x of chain) {
    const t = x.transform
    m.multiply(
      new Matrix4().compose(
        new Vector3().fromArray(t.position),
        new Quaternion().fromArray(t.rotation).normalize(),
        new Vector3().fromArray(t.scale),
      ),
    )
  }
  return m
}

function resolveWorldTarget(
  target: WorldTargetSpec,
  objects: ReadonlyMap<string, SceneObject>,
  models: Readonly<Record<string, SceneModel>>,
): Vector3 {
  let out: Vector3
  if (target.position) {
    out = new Vector3().fromArray(target.position)
  } else if (target.object_id) {
    const obj = objects.get(target.object_id)
    if (!obj) throw new SolvePoseError(`目标物件 ${target.object_id} 已不在场景中`)
    const world = objectWorldMatrix(objects, obj.id)
    if (target.anchor) {
      const summary = summaryOf(models, obj.model)
      const anchors = summary?.manifest?.anchors ?? []
      const want = target.anchor.startsWith('anchor:') ? target.anchor.slice('anchor:'.length) : target.anchor
      const found = anchors.find((a) => a.id === want || a.id === target.anchor)
      if (!found || found.position.length !== 3) {
        throw new SolvePoseError(`目标物件 ${obj.id} 缺少挂点 ${target.anchor}`)
      }
      out = new Vector3().fromArray(found.position).applyMatrix4(world)
    } else {
      out = new Vector3().setFromMatrixPosition(world)
    }
  } else {
    throw new SolvePoseError('空间目标缺少 position 或 object_id')
  }
  if (target.offset_m) {
    out.add(new Vector3().fromArray(target.offset_m))
  }
  return out
}

function yawPitchFromLocal(v: Vector3): { yawDeg: number; pitchDeg: number } {
  const horiz = Math.hypot(v.x, v.z)
  if (horiz < 1e-6) {
    return { yawDeg: 0, pitchDeg: v.y > 0 ? -90 : 90 }
  }
  const yawDeg = v.z < 0 && Math.abs(v.x) < 1e-6 ? 180 : MathUtils.radToDeg(Math.atan2(v.x, v.z))
  const pitchDeg = -MathUtils.radToDeg(Math.atan2(v.y, horiz))
  return { yawDeg, pitchDeg }
}

function standardPoleVector(end: PoseIKEnd, hint: PoleHintDirection): Vector3 {
  const s = end.startsWith('left') ? 1 : -1
  switch (hint) {
    case 'out':
      return new Vector3(s, 0, 0)
    case 'in':
      return new Vector3(-s, 0, 0)
    case 'forward':
      return new Vector3(0, 0, 1)
    case 'back':
      return new Vector3(0, 0, -1)
    case 'up':
      return new Vector3(0, 1, 0)
    case 'down':
      return new Vector3(0, -1, 0)
  }
}

function straightLimbFallbackNormal(end: PoseIKEnd, dir: Vector3, facing: Quaternion): Vector3 {
  const isArm = end === 'leftHand' || end === 'rightHand'
  // Standard anatomy: elbow bends backward (-Z), knee bends forward (+Z).
  const stdPole = new Vector3(0, 0, isArm ? -1 : 1).applyQuaternion(facing)
  const n = stdPole.clone().cross(dir)
  if (n.lengthSq() >= 1e-10) return n.normalize()
  // If straight limb happens to align with ±Z, fall back to outward side.
  const outPole = new Vector3(end.startsWith('left') ? 1 : -1, 0, 0).applyQuaternion(facing)
  const alt = outPole.clone().cross(dir)
  return alt.lengthSq() >= 1e-10 ? alt.normalize() : new Vector3(1, 0, 0)
}

export type SolvePoseSceneInput = {
  scene: EvaluatedScene
  models: Readonly<Record<string, SceneModel>>
  template: SkeletonTemplate
  request: SolvePoseRequest
  sceneRevision: string
}

/**
 * Pure-CPU 4-stage solver operating on an already-evaluated scene and loaded
 * target character SkeletonTemplate. Does not touch any editor or viewport state.
 */
export function solvePoseOnScene(input: SolvePoseSceneInput): SolvePosePayload {
  const { scene, models, template, request, sceneRevision } = input
  const objects = new Map(scene.objects.map((o) => [o.id, o]))
  const charObj = objects.get(request.object_id)
  if (!charObj || charObj.kind !== 'model_instance' || !charObj.model) {
    throw new SolvePoseError(`目标角色 ${request.object_id} 不存在或不是模型实例`)
  }
  const summary = summaryOf(models, charObj.model)
  if (!summary?.rig?.humanoid || Object.keys(summary.rig.humanoid).length === 0) {
    throw new SolvePoseError(`目标角色 ${request.object_id} 缺少标准人形骨骼映射`)
  }

  const p: Posable = posableOf(template, summary.rig, summary.manifest?.skeleton ?? undefined)
  if (!p.prepared) {
    throw new SolvePoseError(`目标角色 ${request.object_id} 骨架几何退化，无法构建标准人形换算`)
  }
  const prepared = p.prepared
  const facing = prepared.facing
  const facingInv = facing.clone().invert()

  // Mount the isolated skeleton under a world-matrix holder so node.matrixWorld
  // reflects the character's full document-space transform (including non-uniform parent groups).
  const charWorld = objectWorldMatrix(objects, charObj.id)
  const holder = new Object3D()
  holder.matrixAutoUpdate = false
  holder.matrix.copy(charWorld)
  holder.matrixWorld.copy(charWorld)
  holder.add(p.instance.root)

  const mappedBones = humanBones.filter((b) => !!p.mapping[b])
  const constrainedNodes = new Set([...p.constrained].map((i) => p.instance.nodes.get(i)))
  const isConstrained = (bone: string) => !!p.mapping[bone] && constrainedNodes.has(p.mapping[bone])
  const isVisible = (bone: string) => !!p.mapping[bone] || mappedBones.some((desc) => standardAncestor(bone, desc))

  // Stage 0: initialize workQ with full prepared.restQ (critical for A-pose rest preservation).
  const initialPosing = poseFromScene(charObj.pose, prepared)
  const nodes = new Map<number, Quaternion>(initialPosing?.nodes ?? [])
  const workQ: Record<string, Quaternion> = {}
  for (const b of humanBones) {
    const q = initialPosing?.bones?.[b] ?? prepared.restQ.get(b) ?? new Quaternion()
    workQ[b] = q.clone().normalize()
  }
  const workHips = initialPosing?.hips ? initialPosing.hips.clone() : new Vector3(0, 0, 0)

  const touchedRot = new Set<string>()
  let touchedHipsPos = false
  const clamped: PoseClampInfo[] = []
  const pushClamp = (entry: PoseClampInfo) => {
    if (clamped.length < maxClampedEntries) clamped.push(entry)
  }

  const differsFromRest = (bone: string): boolean => {
    const rb = prepared.restQ.get(bone) ?? new Quaternion()
    const pb = rb.clone().invert().multiply(workQ[bone]).normalize()
    return normalizeBoneField(pb.toArray(), false) !== undefined
  }
  const hasStandardBones = (): boolean => {
    if (initialPosing?.bones != null) return true
    for (const b of touchedRot) {
      if (differsFromRest(b)) return true
    }
    return false
  }
  const currentPosing = (): Posing => ({
    bones: hasStandardBones() ? workQ : null,
    hips: workHips.lengthSq() > 1e-12 ? workHips : null,
    nodes,
  })
  const applyWork = () => {
    pose(p, currentPosing())
  }

  // --- Stage 1: Base pose (q space) ---
  const basePose: BasePoseSpec = request.base_pose
  if (basePose.mode === 'reset') {
    for (const b of humanBones) {
      workQ[b] = (prepared.restQ.get(b) ?? new Quaternion()).clone()
      touchedRot.add(b)
    }
    workHips.set(0, 0, 0)
    touchedHipsPos = true
  } else if (basePose.mode === 'asset') {
    const asset = request.resolved_asset
    if (!asset) throw new SolvePoseError('缺少解析后的姿态资产载荷')
    const mirror = basePose.mirror === true
    const blendT = MathUtils.clamp(basePose.blend ?? 1, 0, 1)
    const resetUnlisted = basePose.reset_unlisted === true
    const { bones: allowedBones, hipsPosition: allowHipsPos } = resolvePoseParts(basePose.parts)

    const matchedRot = new Map<string, Quaternion>()
    let matchedHipsPos: Vector3 | null = null
    for (const [srcKey, boneVal] of Object.entries(asset.bones ?? {})) {
      if (!boneVal) continue
      const targetKey = mirror ? mirrorBone(srcKey) : srcKey
      if (!isHumanBone(targetKey)) continue
      if (isConstrained(targetKey) || !isVisible(targetKey)) continue
      if (boneVal.rotation && allowedBones.has(targetKey)) {
        const raw = new Quaternion().fromArray(boneVal.rotation).normalize()
        const goal = mirror ? new Quaternion(raw.x, -raw.y, -raw.z, raw.w).normalize() : raw
        matchedRot.set(targetKey, goal)
      }
      if (targetKey === 'hips' && boneVal.position && allowHipsPos) {
        const scale =
          prepared.legLengthM && asset.leg_length_m
            ? MathUtils.clamp(prepared.legLengthM / asset.leg_length_m, 0.2, 5)
            : 1
        matchedHipsPos = new Vector3(
          clampOffset(boneVal.position[0] * scale * (mirror ? -1 : 1)),
          clampOffset(boneVal.position[1] * scale),
          clampOffset(boneVal.position[2] * scale),
        )
      }
    }

    if (resetUnlisted) {
      for (const b of humanBones) {
        if (!matchedRot.has(b)) {
          workQ[b] = (prepared.restQ.get(b) ?? new Quaternion()).clone()
          touchedRot.add(b)
        }
      }
      if (matchedHipsPos === null) {
        workHips.set(0, 0, 0)
        touchedHipsPos = true
      }
    }

    if (blendT > 0) {
      for (const [b, qGoal] of matchedRot) {
        workQ[b] = blendQuat(workQ[b], qGoal, blendT)
        touchedRot.add(b)
      }
      if (matchedHipsPos !== null) {
        workHips.lerp(matchedHipsPos, blendT)
        workHips.set(clampOffset(workHips.x), clampOffset(workHips.y), clampOffset(workHips.z))
        touchedHipsPos = true
      }
    }
  }

  // --- Stage 2: Semantic joints, hips_position, and hand gestures ---
  const jointMode: JointMode = request.joint_mode ?? 'set'
  if (request.joints) {
    for (const [bone, angles] of Object.entries(request.joints)) {
      if (!isVisible(bone) || isConstrained(bone)) continue
      const applied = applySemanticBone(bone, workQ[bone], angles, jointMode)
      workQ[bone] = applied.quaternion
      for (const c of applied.clamped) pushClamp(c)
      touchedRot.add(bone)
    }
  }

  if (request.hips_position) {
    const [hx, hy, hz] = request.hips_position
    if (jointMode === 'add') {
      workHips.set(clampOffset(workHips.x + hx), clampOffset(workHips.y + hy), clampOffset(workHips.z + hz))
    } else {
      workHips.set(clampOffset(hx), clampOffset(hy), clampOffset(hz))
    }
    touchedHipsPos = true
  }

  for (const [side, spec] of [
    ['left', request.left_hand_pose],
    ['right', request.right_hand_pose],
  ] as const) {
    if (!spec) continue
    const fingerQs = handPoseToQ(side, spec)
    for (const [bone, q] of Object.entries(fingerQs)) {
      if (!p.mapping[bone] || isConstrained(bone)) continue
      workQ[bone] = q
      touchedRot.add(bone)
    }
  }

  // --- Stage 3: Head look-at ---
  let headLookAtPending: { targetWorld: Vector3; degenerate: boolean; clamped: boolean } | null = null
  if (request.head_look_at) {
    applyWork()
    const headNode = p.mapping.head
    if (!headNode) throw new SolvePoseError('目标角色缺少 head 骨骼映射')
    const targetWorld = resolveWorldTarget(request.head_look_at, objects, models)
    const headWorldBefore = headNode.getWorldPosition(new Vector3())
    if (targetWorld.distanceTo(headWorldBefore) < 1e-4) {
      headLookAtPending = { targetWorld, degenerate: true, clamped: false }
    } else {
      const parentBone = neckParentCandidates.find((b) => !!p.mapping[b])
      if (!parentBone) throw new SolvePoseError('目标角色缺少躯干父骨骼映射')
      const parentIdx = neckChainOrder.indexOf(parentBone)
      // Read actual FK orientation of the nearest mapped neck parent (preserving node:* and constraints).
      const gParent = facingInv
        .clone()
        .multiply(quatIn(p.instance.root, p.mapping[parentBone]!))
        .multiply(prepared.tPose.get(parentBone)!.clone().invert())
        .multiply(facing)
      for (let i = parentIdx + 1; i < neckChainOrder.length; i++) {
        gParent.multiply(workQ[neckChainOrder[i]])
      }
      const qZeroRoot = facing.clone().multiply(gParent).normalize()
      const rootInverse = p.instance.root.matrixWorld.clone().invert()
      const targetRoot = targetWorld.clone().applyMatrix4(rootInverse)
      const headRootBefore = new Vector3().setFromMatrixPosition(inRoot(p.instance.root, headNode))
      const vLocal = targetRoot.clone().sub(headRootBefore).applyQuaternion(qZeroRoot.clone().invert())
      const desired = yawPitchFromLocal(vLocal)

      const hasNeck = !!p.mapping.neck && !isConstrained('neck')
      let qNeck = new Quaternion()
      if (hasNeck) {
        const neckYaw = MathUtils.clamp(desired.yawDeg * 0.35, -45, 45)
        const neckPitch = MathUtils.clamp(desired.pitchDeg * 0.35, -35, 40)
        qNeck = positiveW(axisQuat('y', neckYaw).multiply(axisQuat('x', neckPitch)))
        workQ.neck = qNeck
        touchedRot.add('neck')
        // Re-evaluate FK after neck moves so head solves from its actual post-neck pivot.
        applyWork()
      } else {
        // Override any prior unmapped neck rotation back to rest so head_look_at never stacks stale turns.
        workQ.neck = (prepared.restQ.get('neck') ?? new Quaternion()).clone()
        touchedRot.add('neck')
      }

      const headRootPostNeck = new Vector3().setFromMatrixPosition(inRoot(p.instance.root, headNode))
      const qPostNeckRoot = hasNeck
        ? facing
            .clone()
            .multiply(
              facingInv
                .clone()
                .multiply(quatIn(p.instance.root, p.mapping.neck!))
                .multiply(prepared.tPose.get('neck')!.clone().invert())
                .multiply(facing),
            )
            .normalize()
        : qZeroRoot
      const vInNeck = targetRoot.clone().sub(headRootPostNeck).applyQuaternion(qPostNeckRoot.clone().invert())
      const headWant = vInNeck.length() < 1e-4 ? { yawDeg: 0, pitchDeg: 0 } : yawPitchFromLocal(vInNeck)
      const headYaw = MathUtils.clamp(headWant.yawDeg, -55, 55)
      const headPitch = MathUtils.clamp(headWant.pitchDeg, -40, 45)
      const yawClamped = Math.abs(headYaw - headWant.yawDeg) > 1e-4
      const pitchClamped = Math.abs(headPitch - headWant.pitchDeg) > 1e-4
      const lookClamped = yawClamped || pitchClamped
      if (yawClamped) {
        pushClamp({
          bone: 'head',
          axis: 'yaw',
          requested_deg: roundDec(headWant.yawDeg, 3),
          applied_deg: roundDec(headYaw, 3),
          reason: '超出 head.yaw 生理活动范围 [-55°, 55°]',
        })
      }
      if (pitchClamped) {
        pushClamp({
          bone: 'head',
          axis: 'pitch',
          requested_deg: roundDec(headWant.pitchDeg, 3),
          applied_deg: roundDec(headPitch, 3),
          reason: '超出 head.pitch 生理活动范围 [-40°, 45°]',
        })
      }

      workQ.head = positiveW(axisQuat('y', headYaw).multiply(axisQuat('x', headPitch)))
      touchedRot.add('head')
      headLookAtPending = { targetWorld, degenerate: false, clamped: lookClamped }
    }
  }

  // --- Stage 4: Four-limb two-bone IK ---
  let ikResults: PoseIKResult[] | undefined
  if (request.ik && request.ik.length > 0) {
    applyWork()
    const rootInverse = p.instance.root.matrixWorld.clone().invert()
    const worldToRootLinear = new Matrix3().setFromMatrix4(p.instance.root.matrixWorld).invert()
    const targets: { item: IKTargetSpec; targetWorld: Vector3 }[] = []

    for (const item of request.ik) {
      const keys = ikChains[item.end]
      if (!keys || !keys.every((k) => p.mapping[k]) || !p.mapping[item.end]) {
        throw new SolvePoseError(`目标角色缺少 ${item.end} IK 所需的骨骼映射`)
      }
      const targetWorld = resolveWorldTarget(item, objects, models)
      targets.push({ item, targetWorld })
      const targetRoot = targetWorld.clone().applyMatrix4(rootInverse)

      const posRoot = new Vector3().setFromMatrixPosition(inRoot(p.instance.root, p.mapping[keys[0]]!))
      const posMid = new Vector3().setFromMatrixPosition(inRoot(p.instance.root, p.mapping[keys[1]]!))
      const posEnd = new Vector3().setFromMatrixPosition(inRoot(p.instance.root, p.mapping[item.end]!))
      const limbDir = posMid.clone().sub(posRoot)
      const fallback = straightLimbFallbackNormal(
        item.end,
        limbDir.lengthSq() > 1e-12 ? limbDir.normalize() : new Vector3(0, -1, 0),
        facing,
      )
      const limb = twoBone(posRoot, posMid, posEnd, fallback)

      let poleDir: Vector3 | undefined
      if (typeof item.pole_hint === 'string') {
        poleDir = standardPoleVector(item.end, item.pole_hint).applyQuaternion(facing).normalize()
      } else if (Array.isArray(item.pole_hint)) {
        const v = new Vector3().fromArray(item.pole_hint).applyMatrix3(worldToRootLinear)
        if (v.lengthSq() > 1e-12) poleDir = v.normalize()
      }

      const start = editStart(p, currentPosing(), keys)
      const solved = solveTwoBone(limb, targetRoot, poleDir)
      const [upper, lower] = keys
      const turned = new Map([
        [upper, solved.upper.clone().multiply(start.inRoot.get(upper)!)],
        [lower, solved.lower.clone().multiply(start.inRoot.get(lower)!)],
      ])
      const stored = storedRotations(p, start, keys, turned)
      for (const key of keys) {
        const pb = stored[key]
        if (!pb) continue
        const rb = prepared.restQ.get(key) ?? new Quaternion()
        workQ[key] = rb.clone().multiply(new Quaternion().fromArray(pb)).normalize()
        touchedRot.add(key)
      }
      applyWork()
    }

    // Re-measure final FK end positions after all IK chains have settled.
    applyWork()
    ikResults = targets.map(({ item, targetWorld }) => {
      const reachedWorld = p.mapping[item.end]!.getWorldPosition(new Vector3())
      const residualM = roundDec(reachedWorld.distanceTo(targetWorld), 4)
      return {
        end: item.end,
        target_world_m: roundVec(targetWorld, 3),
        reached_world_m: roundVec(reachedWorld, 3),
        residual_m: residualM,
        reached: residualM <= 0.01,
      }
    })
  } else {
    // Ensure final FK world matrices reflect stages 1-3 for diagnostics and landmark measurements.
    applyWork()
  }

  // Re-measure head_look_at_result in world space AFTER Stage 4 + constraints (handling non-uniform scale & VRM constraints).
  let headLookAtResult: HeadLookAtResult | undefined
  if (headLookAtPending) {
    const { targetWorld, degenerate, clamped: lookClamped } = headLookAtPending
    const headNode = p.mapping.head!
    const headWorldFinal = headNode.getWorldPosition(new Vector3())
    const vWorld = targetWorld.clone().sub(headWorldFinal)
    if (degenerate || vWorld.length() < 1e-4) {
      headLookAtResult = {
        target_world_m: roundVec(targetWorld, 3),
        yaw_error_deg: 0,
        pitch_error_deg: 0,
        clamped: false,
        reached: false,
      }
    } else {
      const headToLocal = prepared.tPose.get('head')!.clone().invert().multiply(facing)
      const headLocalX = new Vector3(1, 0, 0).applyQuaternion(headToLocal)
      const headLocalY = new Vector3(0, 1, 0).applyQuaternion(headToLocal)
      const headLocalZ = new Vector3(0, 0, 1).applyQuaternion(headToLocal)
      const fwdWorld = headLocalZ.clone().transformDirection(headNode.matrixWorld)
      const upHint = headLocalY.clone().transformDirection(headNode.matrixWorld)
      const upWorld = upHint.clone().addScaledVector(fwdWorld, -upHint.dot(fwdWorld))
      if (upWorld.lengthSq() < 1e-10) {
        const leftHint = headLocalX.clone().transformDirection(headNode.matrixWorld)
        upWorld.crossVectors(fwdWorld, leftHint)
        if (upWorld.lengthSq() < 1e-10) {
          upWorld.set(Math.abs(fwdWorld.y) < 0.9 ? 0 : 1, Math.abs(fwdWorld.y) < 0.9 ? 1 : 0, 0)
          upWorld.addScaledVector(fwdWorld, -upWorld.dot(fwdWorld))
        }
      }
      upWorld.normalize()
      const leftWorld = new Vector3().crossVectors(upWorld, fwdWorld).normalize()
      const vInHeadWorld = new Vector3(vWorld.dot(leftWorld), vWorld.dot(upWorld), vWorld.dot(fwdWorld))
      const err = yawPitchFromLocal(vInHeadWorld)
      const yawErrorDeg = roundDec(err.yawDeg, 2)
      const pitchErrorDeg = roundDec(err.pitchDeg, 2)
      headLookAtResult = {
        target_world_m: roundVec(targetWorld, 3),
        yaw_error_deg: yawErrorDeg,
        pitch_error_deg: pitchErrorDeg,
        clamped: lookClamped,
        reached: !lookClamped && Math.abs(yawErrorDeg) <= 1.0 && Math.abs(pitchErrorDeg) <= 1.0,
      }
    }
  }

  // Collect world-space landmarks (3 decimals, metres).
  const landmarks: PoseLandmarks = {}
  for (const key of landmarkBones) {
    const node = p.mapping[key]
    if (!node) continue
    landmarks[key] = roundVec(node.getWorldPosition(new Vector3()), 3)
  }

  // --- Minimal field-level p_b patch ---
  const initialStored = charObj.pose ?? {}
  const initRotOf = (bone: string): number[] | null => {
    const r = initialStored[bone]?.rotation
    return r ? (normalizeBoneField(r, false) ?? null) : null
  }
  const initHipsPos = initialStored.hips?.position ? (normalizeBoneField(initialStored.hips.position, true) ?? null) : null

  const rotDiff = new Map<string, number[] | null>()
  for (const bone of [...touchedRot].sort()) {
    const rb = prepared.restQ.get(bone) ?? new Quaternion()
    const pb = rb.clone().invert().multiply(workQ[bone]).normalize()
    const finalP = normalizeBoneField(pb.toArray(), false) ?? null
    const prevP = initRotOf(bone)
    if (finalP === null && prevP === null) continue
    if (finalP !== null && prevP !== null && arraysEqual(finalP, prevP)) continue
    rotDiff.set(bone, finalP)
  }

  let hipsPosChanged = false
  let hipsPosDiff: number[] | null = null
  if (touchedHipsPos) {
    const finalPos = normalizeBoneField(workHips.toArray(), true) ?? null
    if (!(finalPos === null && initHipsPos === null) && !(finalPos !== null && initHipsPos !== null && arraysEqual(finalPos, initHipsPos))) {
      hipsPosChanged = true
      hipsPosDiff = finalPos
    }
  }

  const posePatch: SolvePosePayload['pose'] = {}
  for (const [bone, rot] of rotDiff) {
    if (bone === 'hips') continue
    posePatch[bone] = rot === null ? null : { rotation: canonicalQuaternion(rot) }
  }
  if (rotDiff.has('hips') || hipsPosChanged) {
    const nextRot = rotDiff.has('hips') ? rotDiff.get('hips')! : initRotOf('hips')
    const nextPos = hipsPosChanged ? hipsPosDiff : initHipsPos
    if (rotDiff.has('hips') && hipsPosChanged && nextRot === null && nextPos === null) {
      posePatch.hips = null
    } else {
      const hipsEntry: BonePose = {}
      if (rotDiff.has('hips')) hipsEntry.rotation = rotDiff.get('hips') ?? [...restRotation]
      if (hipsPosChanged) hipsEntry.position = hipsPosDiff ?? [...restPosition]
      posePatch.hips = hipsEntry
    }
  }

  const payload: SolvePosePayload = {
    scene_revision: sceneRevision,
    pose: posePatch,
    clamped,
    ...(ikResults ? { ik_results: ikResults } : {}),
    ...(headLookAtResult ? { head_look_at_result: headLookAtResult } : {}),
    landmarks,
  }
  return payload
}

export type SolvePoseDeps = {
  read(documentID: string): Promise<SceneDocument>
  loadTemplate(key: string, faces: SceneModel['faces']): Promise<SkeletonTemplate | null>
}

export const defaultPoseDeps: SolvePoseDeps = {
  read: (id) => readScene(id),
  loadTemplate: async (key, faces) => {
    const parts = await modelCache.load(key, faces)
    return parts.skeleton?.template ?? null
  },
}

/**
 * Loads only the scene snapshot and the target character's skeleton template
 * (without opening the 3D editor or loading prop GLBs), then runs the 4-stage solver.
 */
export async function solvePose(
  documentID: string,
  request: SolvePoseRequest,
  deps: SolvePoseDeps = defaultPoseDeps,
): Promise<SolvePosePayload> {
  const doc = await deps.read(documentID)
  // Omit frame -> base scene values (never evaluate frame 0 over base pose);
  // with frame -> evaluate keyframes at that exact frame.
  const evaluated: EvaluatedScene =
    request.frame !== undefined
      ? evaluateAt(doc.scene, request.frame)
      : { environment: doc.scene.environment, render: doc.scene.render, objects: doc.scene.objects }

  const charObj = evaluated.objects.find((o) => o.id === request.object_id)
  if (!charObj || charObj.kind !== 'model_instance' || !charObj.model) {
    throw new SolvePoseError(`目标角色 ${request.object_id} 不存在或不是模型实例`)
  }
  const key = modelKey(charObj.model)
  const summary = summaryOf(doc.models, charObj.model)
  if (!key || !summary || summary.usable === false) {
    throw new SolvePoseError(`目标角色 ${request.object_id} 的模型不可用`)
  }
  let template: SkeletonTemplate | null
  try {
    template = await deps.loadTemplate(key, summary.faces)
  } catch (err) {
    throw new SolvePoseError(`角色模型加载失败：${err instanceof Error ? err.message : String(err)}`)
  }
  if (!template) {
    throw new SolvePoseError(`目标角色 ${request.object_id} 没有可用的蒙皮骨架`)
  }
  return solvePoseOnScene({
    scene: evaluated,
    models: doc.models,
    template,
    request,
    sceneRevision: doc.revision,
  })
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const isVec3 = (v: unknown): v is [number, number, number] =>
  Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number' && Number.isFinite(x))

/** Validates the required structural shape of a claimed `solve_pose` job request. */
export function parseSolvePoseRequest(raw: Record<string, unknown>): SolvePoseRequest | null {
  if (typeof raw.object_id !== 'string' || !raw.object_id) return null
  if (typeof raw.frozen_scene_revision !== 'number' || !Number.isInteger(raw.frozen_scene_revision) || raw.frozen_scene_revision < 0) {
    return null
  }
  if (!isObj(raw.base_pose)) return null
  const mode = raw.base_pose.mode
  if (mode !== 'keep' && mode !== 'reset' && mode !== 'asset') return null
  if (mode === 'asset' && (!isObj(raw.resolved_asset) || !isObj(raw.resolved_asset.bones))) return null
  if ('frame' in raw && raw.frame !== undefined) {
    if (typeof raw.frame !== 'number' || !Number.isInteger(raw.frame) || raw.frame < 0 || raw.frame > 100_000) return null
  }
  if ('joint_mode' in raw && raw.joint_mode !== undefined && raw.joint_mode !== 'set' && raw.joint_mode !== 'add') {
    return null
  }
  if ('hips_position' in raw && raw.hips_position !== undefined && !isVec3(raw.hips_position)) return null
  if ('ik' in raw && raw.ik !== undefined) {
    if (!Array.isArray(raw.ik)) return null
    for (const item of raw.ik) {
      if (!isObj(item)) return null
      if (item.end !== 'leftHand' && item.end !== 'rightHand' && item.end !== 'leftFoot' && item.end !== 'rightFoot') return null
    }
  }
  return raw as unknown as SolvePoseRequest
}
