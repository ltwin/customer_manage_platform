import { Euler, MathUtils, Matrix4, Quaternion, Vector3 } from 'three'
import type { EvaluatedScene, SceneObject } from '../creative-scene/api.ts'
import { ModelCache } from '../creative-scene/models/cache.ts'
import { builtinModel } from '../creative-scene/models/catalog.ts'
import { builtinKey } from '../creative-scene/models/key.ts'
import { pose, posableOf, poseFromScene, type Posable } from '../creative-scene/rig/pose.ts'
import { editStart, storedRotations } from '../creative-scene/rig/poseEdit.ts'
import type { SkeletonTemplate } from '../creative-scene/rig/template.ts'
import {
  checkPoseCompatibility,
  computePosePatch,
  extractPoseAsset,
  type PoseAsset,
} from '../creative-scene/pose/library.ts'
import { solvePoseOnScene, type SolvePoseRequest } from '../creative-scene/pose/solvePose.ts'
import { resolvePoseParts, type HandSide, type PosePart } from '../creative-scene/pose/semantic.ts'
import { mergePose, type Pose } from '../creative-scene/pose/stored.ts'

export type Vec = [number, number, number]
export type Body = 'body_female@1' | 'body_male@1'
export const female = 'body_female@1'
export const male = 'body_male@1'
export const v = (values: readonly number[]) => new Vector3().fromArray(values)
export const xyz = (a: Vector3): Vec => [a.x, a.y, a.z]
export const rad = MathUtils.degToRad
export const angles = ([yaw, pitch, roll]: Vec) =>
  new Quaternion().setFromEuler(new Euler(rad(pitch), rad(yaw), rad(roll), 'YXZ'))
export const up = new Vector3(0, 1, 0)
export const sides: HandSide[] = ['left', 'right']
export type Adjustment = Omit<
  SolvePoseRequest,
  'object_id' | 'frozen_scene_revision' | 'base_pose' | 'resolved_asset'
>
const preview: Omit<EvaluatedScene, 'objects'> = {
  environment: {
    sky: { kind: 'color', color: '#ecece9' },
    ambient: { color: '#ffffff', intensity: 1 },
    fog: null,
  },
  render: {
    mode: 'clay',
    exposure_ev: 0,
    engine: 'workbench',
    resolution: '2k',
    transparent_background: false,
    exposure_ev100: 15,
    exposure_mode: 'ambient',
    exposure_compensation: 0,
  },
}

// Rehearsal controls are named for the visible part. A chest/upper-body
// change must not rotate the hip root, which also drives both legs.
const partBones = (part: PosePart) =>
  [...resolvePoseParts([part]).bones].filter((k) => k !== 'hips' || part === 'all' || part === 'lower')

// Native scene preview can use WebGPU, while this viewer uses WebGL.
// They must not share a mutable vertex buffer layout (notably skinIndex).
const modelCache = new ModelCache()
export async function loadBody(id: Body) {
  const parts = await modelCache.load(builtinKey(id), null)
  if (!parts.skeleton) throw Error('未能载入素体骨架')
  return new BodyRig(id, parts.skeleton.template)
}

// In a rehearsal, all interaction and measurements are in metres relative to
// a single actor. Only the camera moves around them. A separate rig instance
// is used for drawing so measurements never mutate the displayed pose.
export class BodyRig {
  readonly id: Body
  readonly template: SkeletonTemplate
  readonly rig: Posable
  readonly restFeet: Record<string, Quaternion> = {}
  constructor(id: Body, template: SkeletonTemplate) {
    this.id = id
    this.template = template
    this.rig = this.fresh()
    for (const side of sides) this.restFeet[side] = this.rotation(side + 'Foot')
  }
  fresh() {
    const model = builtinModel(this.id)!
    return posableOf(this.template, model.rig, model.manifest.skeleton)
  }
  set(p: Pose) {
    pose(this.rig, poseFromScene(p, this.rig.prepared))
  }
  point(k: string) {
    return this.rig.mapping[k]!.getWorldPosition(new Vector3())
  }
  rotation(k: string) {
    return this.rig.mapping[k]!.getWorldQuaternion(new Quaternion())
  }
  // Estimate the centre of the handle between the knuckles and curled tips.
  palm(side: HandSide) {
    const across = this.point(side + 'IndexProximal')
      .sub(this.point(side + 'LittleProximal'))
      .normalize()
    const point = ['IndexProximal', 'LittleProximal', 'MiddleDistal', 'RingDistal']
      .reduce((a, k) => a.add(this.point(side + k)), new Vector3())
      .multiplyScalar(0.25)
    const forward = this.point(side + 'MiddleProximal')
      .sub(this.point(side + 'Hand'))
      .normalize()
    return { point, across, forward }
  }
  actor(p: Pose, id = 'performer'): SceneObject {
    return {
      id,
      kind: 'model_instance',
      name: this.id === female ? '女素体' : '男素体',
      parent_id: null,
      order: 1,
      visible: true,
      locked: false,
      model: { builtin: this.id },
      pose: p,
      transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
    }
  }
  adjust(p: Pose, a: Adjustment) {
    const actor = this.actor(p)
    const report = solvePoseOnScene({
      template: this.template,
      scene: { ...preview, objects: [actor] },
      models: {},
      sceneRevision: '1',
      request: { ...a, object_id: actor.id, frozen_scene_revision: 1, base_pose: { mode: 'keep' } },
    })
    const result = mergePose(p, report.pose) ?? {}
    this.set(result)
    return { pose: result, report }
  }
  asset(p: Pose, part: PosePart = 'all') {
    const out = extractPoseAsset(
      { rig: this.rig, pose: p },
      {
        scope: part === 'all' ? 'all' : 'selected',
        selectedBones: partBones(part),
        includeHipsPosition: part === 'all' || part === 'lower',
        source: { builtin_model_id: this.id },
      },
    )
    if (!out) throw Error('没有可保存的骨骼')
    return out
  }
  matches(asset: PoseAsset, part: PosePart, mirror: boolean) {
    return checkPoseCompatibility(
      asset,
      { rig: this.rig },
      { mirror, selectedBones: part === 'all' ? undefined : partBones(part) },
    ).compatible
  }
  apply(p: Pose, asset: PoseAsset, part: PosePart = 'all', mirror = false, t = 1) {
    if (asset.rig_kind !== 'humanoid') throw Error('请在原生场景中为同骨架模型套用这一姿态')
    const { patch, noEffectReason } = computePosePatch(
      asset,
      { rig: this.rig, pose: p },
      { t, mirror, selectedBones: part === 'all' ? undefined : partBones(part) },
    )
    if (!Object.keys(patch).length && noEffectReason?.includes('骨架')) throw Error(noEffectReason)
    const out = mergePose(p, patch) ?? {}
    this.set(out)
    return out
  }
  // Turn in actor space (e.g. planted foot, palm facing the lens). Store the
  // exact same rest-relative rotations as the native editor.
  orient(p: Pose, goals: Map<string, Quaternion>) {
    this.set(p)
    const keys = [...goals.keys()]
    const start = editStart(this.rig, poseFromScene(p, this.rig.prepared), keys)
    const rotations = storedRotations(this.rig, start, keys, goals)
    const out =
      mergePose(p, Object.fromEntries(Object.entries(rotations).map(([k, rotation]) => [k, { rotation }]))) ??
      {}
    this.set(out)
    return out
  }
  foot(p: Pose, side: HandSide, angle: Vec) {
    return this.orient(p, new Map([[side + 'Foot', angles(angle).multiply(this.restFeet[side])]]))
  }
  hand(p: Pose, side: HandSide, axis: Vector3, forward?: Vector3) {
    this.set(p)
    const k = side + 'Hand',
      arm = side + 'LowerArm'
    const reach = this.point(k).sub(this.point(arm)).normalize()
    const { across, forward: f } = this.palm(side)
    const basis = (a: Vector3, b: Vector3) => {
      const x = a.clone().normalize()
      let z = x.clone().cross(b)
      if (z.length() < 1e-5) z = x.clone().cross(Math.abs(x.y) < 0.9 ? up : new Vector3(1, 0, 0))
      z.normalize()
      return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x, z.clone().cross(x), z))
    }
    const goal = basis(axis, forward ?? reach).multiply(basis(across, f).invert())
    // Distribute pronation along the forearm, keeping wrist and elbow fixed.
    const twist = reach.dot(new Vector3(goal.x, goal.y, goal.z))
    const pronation = new Quaternion(reach.x * twist, reach.y * twist, reach.z * twist, goal.w).normalize()
    return this.orient(
      p,
      new Map([
        [arm, pronation.multiply(this.rotation(arm))],
        [k, goal.multiply(this.rotation(k))],
      ]),
    )
  }
}
