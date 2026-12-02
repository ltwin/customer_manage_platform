import { MathUtils, Quaternion, Vector3 } from 'three'
import type { components } from '../../api/schema'
import { humanBones, mirrorBone, standardAncestor } from '../rig/bones.ts'
import type { Posable } from '../rig/pose.ts'
import { builtinPoseCategories, type BuiltinPoseMeta } from './builtin.ts'
import { canonicalQuaternion, normalizeBoneField, restPosition, restRotation, roundedKey, type Pose, type PosePatch } from './stored.ts'

export type PoseAsset = components['schemas']['CreativePosePayload']
export type PoseAssetBone = components['schemas']['CreativePoseBone']
export type PoseAssetSource = components['schemas']['CreativePoseSource']

type ReadonlyBone = { readonly [K in keyof PoseAssetBone]: Readonly<PoseAssetBone[K]> }
export type PoseSnapshot = Readonly<Omit<PoseAsset, 'bones' | 'source'>> & {
  readonly bones: Readonly<Partial<Record<string, ReadonlyBone>>>
}

export type PoseRig = Pick<Posable, 'prepared' | 'mapping' | 'skeleton' | 'constrained'> & {
  instance: Pick<Posable['instance'], 'nodes'>
}

export type PoseTarget = {
  rig: PoseRig | null
  /** The effective scene pose, with timeline and live edits evaluated by the caller. */
  pose?: Pose
  locked?: boolean
  hidden?: boolean
  loading?: boolean
}

export type PoseScope = 'selected' | 'modified' | 'all'
export type ExtractPoseOptions = {
  scope: PoseScope
  selectedBones?: readonly string[]
  includeHipsPosition?: boolean
  source?: PoseAssetSource
}

export type PoseCompatibilityOptions = { mirror?: boolean; selectedBones?: readonly string[] }
export type PoseCompatibility = { compatible: boolean; reason: string | null; affectedBones: number }
export type PoseApplyOptions = PoseCompatibilityOptions & { t: number }
export type PosePatchResult = {
  patch: PosePatch
  changedBones: string[]
  skippedConstrained: string[]
  skippedUnmapped: string[]
  noEffectReason: string | null
}

const fingerprintPattern = /^s1-[0-9a-f]{16}$/
const nodePattern = /^node:(0|[1-9][0-9]{0,5})$/
const armatureKind = (rig: PoseRig) => rig.prepared ? 'humanoid' : 'skeleton'
const rotationOf = (v: readonly number[] = restRotation) => new Quaternion(v[0], v[1], v[2], v[3]).normalize()

function rigBones(rig: PoseRig) {
  const jointIDs = new Set(rig.skeleton.joints.map(({ node }) => node))
  const constrained = new Set([...rig.constrained].map((node) => rig.instance.nodes.get(node)))
  const mapped = humanBones.filter((key) => !!rig.mapping[key])
  const isConstrained = (key: string) => rig.prepared
    ? !!rig.mapping[key] && constrained.has(rig.mapping[key])
    : rig.constrained.has(Number(key.slice(5)))
  const keys = rig.prepared ? mapped : [...jointIDs].filter((id) => rig.instance.nodes.has(id)).map((id) => `node:${id}`)
  return { jointIDs, mapped, isConstrained, editable: keys.filter((key) => !isConstrained(key)) }
}

/** Fast check matching extractPoseAsset(..., { scope: 'all' }) without running per-bone quaternion math. */
export function hasEditablePoseBones(target: PoseTarget): boolean {
  const { rig } = target
  if (!rig?.skeleton.joints.length) return false
  if (!rig.prepared && !fingerprintPattern.test(rig.skeleton.fingerprint)) return false
  return rigBones(rig).editable.length > 0
}

/** The editable fields of the effective pose, including explicitly collected rest values. */
export function extractPoseAsset(target: PoseTarget, options: ExtractPoseOptions): PoseAsset | null {
  const { rig, pose } = target
  if (!rig?.skeleton.joints.length) return null
  const { scope, includeHipsPosition, source } = options
  const selection = new Set(options.selectedBones)
  const { editable } = rigBones(rig)
  const bones: PoseAsset['bones'] = {}
  for (const key of editable) {
    if (scope === 'selected' && !selection.has(key)) continue
    const current = pose?.[key]
    const rotation = current?.rotation ?? restRotation
    const bone: PoseAssetBone = {}
    if (scope !== 'modified' || normalizeBoneField(rotation, false)) {
      const relative = rotationOf(rotation)
      const rest = rig.prepared?.restQ.get(key)
      bone.rotation = canonicalQuaternion((rest ? rest.clone().multiply(relative) : relative).toArray())
    }
    if (rig.prepared && key === 'hips') {
      const position = current?.position ?? restPosition
      if (includeHipsPosition ?? (scope === 'all' || (scope === 'modified' && !!normalizeBoneField(position, true))))
        bone.position = roundedKey(position, true)
    }
    if (bone.rotation || bone.position) bones[key] = bone
  }
  if (!Object.keys(bones).length) return null
  const shared = { bones, ...(source && { source: { ...source } }) }
  if (rig.prepared) {
    const leg = rig.prepared.legLengthM
    return { ...shared, rig_kind: 'humanoid', ...(leg !== null && { leg_length_m: leg }) }
  }
  const fingerprint = rig.skeleton.fingerprint
  return fingerprintPattern.test(fingerprint) ? { ...shared, rig_kind: 'skeleton', skeleton_fingerprint: fingerprint } : null
}

function affected(pose: PoseSnapshot, target: PoseTarget, { mirror, selectedBones }: PoseCompatibilityOptions) {
  const matched: { key: string; bone: ReadonlyBone }[] = []
  const skippedConstrained: string[] = []
  const skippedUnmapped: string[] = []
  const result = (reason: string | null) => ({ matched, skippedConstrained, skippedUnmapped, reason })
  const { rig } = target
  const subject = rig?.skeleton.joints.length ? '角色' : '物件'
  if (target.locked) return result(`这个${subject}已锁定`)
  if (target.hidden) return result(`这个${subject}已隐藏`)
  if (target.loading) return result('角色模型正在加载')
  if (!rig?.skeleton.joints.length) return result('这个物件没有可用骨架')
  if (pose.rig_kind !== armatureKind(rig)) return result('姿态与角色的骨架种类不同')
  const { jointIDs, mapped, isConstrained } = rigBones(rig)
  if (!rig.prepared) {
    const fingerprint = pose.skeleton_fingerprint
    if (!fingerprint || !fingerprintPattern.test(fingerprint) || fingerprint !== rig.skeleton.fingerprint)
      return result('姿态与角色的骨架指纹不同')
    if (Object.keys(pose.bones).some((key) => !nodePattern.test(key) || !jointIDs.has(Number(key.slice(5)))))
      return result('该姿态包含不属于当前骨架的关节')
    if (mirror) return result('镜像只支持标准人形姿态')
  }
  const selected = new Set(selectedBones)
  for (const [sourceKey, bone] of Object.entries(pose.bones)) {
    if (!bone?.rotation && !bone?.position) continue
    const key = mirror ? mirrorBone(sourceKey) : sourceKey
    if (selected.size && !selected.has(key)) continue
    if (isConstrained(key)) {
      skippedConstrained.push(key)
      continue
    }
    // A missing standard joint can still rotate its mapped descendants.
    const visible = rig.prepared
      ? !!rig.mapping[key] || mapped.some((descendant) => standardAncestor(key, descendant))
      : rig.instance.nodes.has(Number(key.slice(5)))
    if (visible) matched.push({ key, bone })
    else skippedUnmapped.push(key)
  }
  if (matched.length) return result(null)
  if (skippedUnmapped.length) return result('该姿态包含的骨骼在当前模型上未映射，画面无变化')
  if (skippedConstrained.length) return result('匹配的骨骼受约束，无法直接修改')
  return result(selected.size ? '选中骨骼无匹配' : '该姿态没有可套用的骨骼')
}

export function checkPoseCompatibility(pose: PoseSnapshot, target: PoseTarget, options: PoseCompatibilityOptions = {}): PoseCompatibility {
  const { matched, reason } = affected(pose, target, options)
  return { compatible: matched.length > 0, affectedBones: matched.length, reason }
}

/** q_start · (q_start⁻¹ · q_goal)^t, including extrapolation past either end. */
function blend(start: Quaternion, goal: Quaternion, t: number): Quaternion {
  const delta = start.clone().invert().multiply(goal).normalize()
  if (start.dot(goal) < 0) delta.set(-delta.x, -delta.y, -delta.z, -delta.w)
  const axis = new Vector3(delta.x, delta.y, delta.z)
  const angle = 2 * Math.atan2(axis.length(), Math.abs(delta.w))
  if (angle < 1e-7) return start.clone()
  if (Math.abs(delta.w) < 1e-7) {
    const first = [axis.x, axis.y, axis.z].find((x) => Math.abs(x) > 1e-9) ?? 1
    if (first < 0) axis.negate()
  }
  return start.clone().multiply(new Quaternion().setFromAxisAngle(axis.normalize(), angle * t)).normalize()
}

function legRatio(target: number | null | undefined, source: number | undefined) {
  return target && source ? MathUtils.clamp(target / source, 0.2, 5) : 1
}

const clampOffset = (m: number) => MathUtils.clamp(m, -100, 100)

export function computePosePatch(pose: PoseSnapshot, target: PoseTarget, options: PoseApplyOptions): PosePatchResult {
  const patch: PosePatch = {}
  const changedBones: string[] = []
  if (options.t === 0) return { patch, changedBones, skippedConstrained: [], skippedUnmapped: [], noEffectReason: null }
  const { matched, skippedConstrained, skippedUnmapped, reason } = affected(pose, target, options)
  const t = MathUtils.clamp(options.t, -2, 2)
  const prepared = target.rig?.prepared
  for (const { key, bone } of matched) {
    const start = target.pose?.[key]
    const fields: PoseAssetBone = {}
    if (bone.rotation) {
      const rest = prepared?.restQ.get(key) ?? new Quaternion()
      const qStart = rest.clone().multiply(rotationOf(start?.rotation)).normalize()
      const goal = rotationOf(bone.rotation)
      const qGoal = options.mirror ? new Quaternion(goal.x, -goal.y, -goal.z, goal.w) : goal
      fields.rotation = canonicalQuaternion(rest.clone().invert().multiply(blend(qStart, qGoal, t)).toArray())
    }
    if (prepared && key === 'hips' && bone.position) {
      const scale = legRatio(prepared.legLengthM, pose.leg_length_m)
      const from = start?.position ?? restPosition
      const goal = bone.position.map((x, i) => clampOffset(x * scale * (i === 0 && options.mirror ? -1 : 1)))
      fields.position = roundedKey(from.map((x, i) => clampOffset(x + t * (goal[i] - x))), true)
    }
    patch[key] = fields
    changedBones.push(key)
  }
  return { patch, changedBones, skippedConstrained, skippedUnmapped, noEffectReason: reason }
}

/** Merge field by field so adding a hips rotation preserves the saved offset and basis. */
export function mergePoseAssetBones(existing: PoseAsset, incoming: PoseAsset): PoseAsset {
  if (existing.rig_kind !== incoming.rig_kind || (existing.rig_kind === 'skeleton' &&
      (!fingerprintPattern.test(existing.skeleton_fingerprint ?? '') || existing.skeleton_fingerprint !== incoming.skeleton_fingerprint)))
    throw new Error('两份姿态的骨架不兼容')
  if (existing.rig_kind === 'humanoid' && existing.leg_length_m !== undefined &&
      incoming.leg_length_m === undefined && incoming.bones.hips?.position)
    throw new Error('当前角色缺少腿长基准，无法并入骨盆位移')
  const bones = Object.fromEntries(Object.entries(existing.bones).map(([key, bone]) => [key, copyBone(bone)]))
  for (const [key, bone] of Object.entries(incoming.bones)) {
    const updated = copyBone(bone)
    if (key === 'hips' && updated.position) {
      const scale = legRatio(existing.leg_length_m, incoming.leg_length_m)
      updated.position = roundedKey(updated.position.map((m) => clampOffset(m * scale)), true)
    }
    bones[key] = { ...bones[key], ...updated }
  }
  const leg = existing.leg_length_m ?? (!existing.bones.hips?.position && incoming.bones.hips?.position ? incoming.leg_length_m : undefined)
  return { ...existing, bones, ...(leg !== undefined && { leg_length_m: leg }) }
}

function copyBone(bone: ReadonlyBone): PoseAssetBone {
  return {
    ...(bone.rotation && { rotation: [...bone.rotation] }),
    ...(bone.position && { position: [...bone.position] }),
  }
}

export type RemovePoseBonesResult = { pose: PoseAsset; error?: never } | { pose?: never; error: string }

export function removePoseAssetBones(existing: PoseAsset, keysToRemove: Iterable<string>): RemovePoseBonesResult {
  const removed = new Set(keysToRemove)
  const bones = Object.fromEntries(Object.entries(existing.bones).filter(([key]) => !removed.has(key)))
  return Object.keys(bones).length ? { pose: { ...existing, bones } } : { error: '至少保留一根骨骼' }
}

export function formatBuiltinPoseJSON(pose: PoseSnapshot, meta: BuiltinPoseMeta): string {
  if (pose.rig_kind !== 'humanoid' || !Object.keys(pose.bones).length)
    throw new Error('内置姿态至少收录一根标准人形骨骼')
  if (!/^[a-z0-9_]+@[1-9][0-9]*$/.test(meta.id) || !builtinPoseCategories.some(({ id }) => id === meta.category))
    throw new Error('请填写有效的内置姿态 ID 和品类')
  if (!meta.label.trim() || [...meta.label].length > 80)
    throw new Error('名称须为 1 到 80 个字符')
  if (meta.tags && (meta.tags.length > 16 || meta.tags.some((tag) => [...tag].length > 32)))
    throw new Error('最多 16 项标签，每项不超过 32 个字符')
  if (!meta.source.author.trim() || !meta.source.license.trim())
    throw new Error('请填写作者和许可')
  return JSON.stringify({
    id: meta.id,
    label: meta.label,
    category: meta.category,
    tags: meta.tags,
    rig_kind: 'humanoid',
    leg_length_m: pose.leg_length_m,
    bones: pose.bones,
    source: meta.source,
  }, null, 2)
}
