import { Box3, Matrix4, Mesh, Quaternion, SkinnedMesh, Vector3, type BufferGeometry, type Object3D } from 'three'
import { createStore } from 'zustand/vanilla'
import type { components } from '../../api/schema'
import { isHumanBone } from './bones.ts'
import { bindConstraints, jointParents, resetConstraints, runConstraints, type BoundConstraint } from './constraints.ts'
import { apply, offsetHips, prepare, type Mapping, type Pose, type Prepared } from './retarget.ts'
import { poseHash, staticGeometries, staticGeometry, traceKeyOf } from './skin.ts'
import { instantiate, type SkeletonInstance, type SkeletonTemplate } from './template.ts'

// The current pose of each skinned object: the scene's (data: 场景文档「姿态」,
// evaluated at the frame shown), turned into what posing an instance takes
// (poseFromScene). Under __sceneTest a test pose the e2e sets by object ID
// goes over it. Every drawing path reads it from here, so the viewport, the
// world-space layer, bounds and exports agree.

type Rig = components['schemas']['CreativeModelRig']
type Skeleton = components['schemas']['CreativeModelSkeleton']
type ScenePose = NonNullable<components['schemas']['CreativeSceneObject']['pose']>

/**
 * What pose() puts on an instance: each standard bone's q_b (patterns: 标准人形
 * 骨骼, a change from the T pose; null leaves them at rest), the hips' offset
 * in standard space, and node index → a rotation after the node's rest one.
 */
export type Posing = { bones: Pose | null; hips: Vector3 | null; nodes: ReadonlyMap<number, Quaternion> }

/** A pose of standard bones alone, as the e2e and tests write them. */
export const posingOf = (bones: Pose): Posing => ({ bones, hips: null, nodes: new Map() })

/**
 * The scene's pose as pose() takes it: a standard bone's stored p_b becomes
 * q_b = r_b · p_b, the bones it leaves out r_b (Epic revision v12); null when
 * the model can show none of it, which is the rest. Standard keys need the
 * humanoid's preparation; node keys do not.
 */
const nodePoseKey = /^node:(0|[1-9][0-9]{0,5})$/

export function poseFromScene(scene: ScenePose | undefined, prepared: Prepared | null): Posing | null {
  if (!scene) return null
  const p = new Map<string, Quaternion>()
  let hips: Vector3 | null = null
  const nodes = new Map<number, Quaternion>()
  for (const [key, b] of Object.entries(scene)) {
    if (nodePoseKey.test(key)) {
      if (b.rotation) nodes.set(Number(key.slice(5)), new Quaternion().fromArray(b.rotation).normalize())
    } else if (prepared && isHumanBone(key)) {
      if (b.rotation) p.set(key, new Quaternion().fromArray(b.rotation).normalize())
      if (key === 'hips' && b.position) hips = new Vector3().fromArray(b.position)
    }
  }
  const bones = prepared && p.size ? Object.fromEntries([...prepared.restQ].map(([b, r]) => [b, p.has(b) ? r.clone().multiply(p.get(b)!) : r.clone()])) : null
  return bones || hips || nodes.size ? { bones, hips, nodes } : null
}

/** Whether q moves anything on p: what p cannot take is left out. */
const moves = (p: Posable, q: Posing | null): q is Posing =>
  !!q && (((!!q.bones || !!q.hips) && !!p.prepared) || [...q.nodes.keys()].some((i) => p.instance.nodes.has(i)))

/** A pose as the e2e writes it: standard bone → [x, y, z, w]. */
export type PoseInput = Readonly<Record<string, readonly [number, number, number, number]>>

/** Object ID → its test pose; an object not here is at rest. */
export const testPoses = createStore<Readonly<Record<string, Pose>>>(() => ({}))

/** Sets an object's test pose, or puts it back at rest with null. */
export function setPose(objectId: string, input: PoseInput | null) {
  const rest = { ...testPoses.getState() }
  delete rest[objectId]
  if (!input) {
    testPoses.setState(rest, true)
    return
  }
  const pose: Record<string, Quaternion> = {}
  for (const [b, q] of Object.entries(input)) {
    if (!isHumanBone(b)) throw new Error(`${b} 不是标准人形骨骼名`)
    pose[b] = new Quaternion(...q).normalize()
  }
  testPoses.setState({ ...rest, [objectId]: pose }, true)
}

/** The object's test pose; null when the e2e set none. */
export const poseOf = (objectId: string): Pose | null => testPoses.getState()[objectId] ?? null

/** What an object is posed in: its test pose, if any, over the scene's. */
export function posingFor(objectId: string | undefined, scene: ScenePose | undefined, prepared: Prepared | null): Posing | null {
  const test = objectId ? poseOf(objectId) : null
  return test ? posingOf(test) : poseFromScene(scene, prepared)
}

// The e2e fixture page sets __sceneTest before the editor loads (render/gpu.ts).
if ((globalThis as { __sceneTest?: boolean }).__sceneTest === true) Object.assign(globalThis, { __scenePose: { set: setPose } })

const mappingOf = (rig: Rig | undefined, nodes: ReadonlyMap<number, Object3D>): Mapping =>
  Object.fromEntries(Object.entries(rig?.humanoid ?? {}).flatMap(([b, n]) => (nodes.has(n) ? [[b, nodes.get(n)!]] : [])))

/**
 * What a humanoid model's poses need of its template, worked out once per
 * model: null when it has no humanoid mapping, or its skeleton gives no facing
 * (patterns: 标准人形骨骼: drawn as a skeleton that is not humanoid).
 */
export function prepareTemplate(t: SkeletonTemplate, rig: Rig | undefined): Prepared | null {
  return rig?.humanoid ? prepare(t.root, mappingOf(rig, t.nodes)) : null
}

/** An instance with what it takes to pose it. */
export type Posable = {
  instance: SkeletonInstance
  mapping: Mapping
  prepared: Prepared | null
  constraints: readonly BoundConstraint[]
  /** The model's skeleton summary and its constrained nodes, which pose mode leaves out (design「约束」). */
  skeleton: Skeleton
  constrained: ReadonlySet<number>
  /** Every node's rest rotation and position, to go back to. */
  rest: ReadonlyMap<Object3D, { quaternion: Quaternion; position: Vector3 }>
}

/** A fresh instance (at rest) made posable. */
export function posable(instance: SkeletonInstance, rig: Rig | undefined, skeleton: Skeleton, prepared: Prepared | null): Posable {
  const mapping = mappingOf(rig, instance.nodes)
  const constraints = bindConstraints(rig?.constraints ?? [], jointParents(skeleton), (i) => instance.nodes.get(i)!, instance.root)
  const rest = new Map([...instance.nodes.values()].map((o) => [o, { quaternion: o.quaternion.clone(), position: o.position.clone() }]))
  return { instance, mapping, prepared, constraints, skeleton, constrained: new Set((rig?.constraints ?? []).map((c) => c.node)), rest }
}

/**
 * Puts a pose on the instance (patterns: 标准人形骨骼「求值顺序」: the pose,
 * then the node constraints) and updates its world matrices. Node keys go
 * first, after each node's rest rotation; a mapped node then takes its
 * standard bone's rotation. null, or nothing the model can take, is the
 * rest: no constraint runs there, so it is the model as stored.
 */
export function pose(p: Posable, q: Posing | null) {
  resetConstraints(p.constraints)
  for (const [o, r] of p.rest) {
    o.quaternion.copy(r.quaternion)
    o.position.copy(r.position)
  }
  if (moves(p, q)) {
    for (const [i, r] of q.nodes) p.instance.nodes.get(i)?.quaternion.multiply(r)
    if (p.prepared && q.bones) apply(p.prepared, p.instance.root, p.mapping, q.bones)
    if (p.prepared && q.hips && p.mapping.hips) offsetHips(p.prepared, p.instance.root, p.mapping.hips, q.hips)
    p.instance.root.updateWorldMatrix(true, true)
    runConstraints(p.constraints)
  }
  p.instance.root.updateWorldMatrix(true, true)
}

const prepared = new WeakMap<SkeletonTemplate, Map<string, Prepared | null>>()
const noSkeleton: Skeleton = { joints: [], fingerprint: '' }

/** A rig by its content: its mapping and constraints. */
export const rigKey = (rig: Rig | undefined) => JSON.stringify(rig ?? null)

/**
 * A fresh instance of a model's template, made posable; the humanoid's
 * preparation is worked out once per template and rig. A model's rig is
 * fixed, but a summary may come without it first (a model being placed) and
 * with it after.
 */
export function posableOf(t: SkeletonTemplate, rig: Rig | undefined, skeleton: Skeleton | undefined): Posable {
  const byRig = prepared.get(t) ?? new Map<string, Prepared | null>()
  prepared.set(t, byRig)
  const key = rigKey(rig)
  if (!byRig.has(key)) byRig.set(key, prepareTemplate(t, rig))
  return posable(instantiate(t), rig, skeleton ?? noSkeleton, byRig.get(key)!)
}

/** The posable each drawn instance poses, by object ID (objects/SkinnedModel.tsx): what pose mode draws and picks bones on. */
export const shownPosables = createStore<Readonly<Record<string, Posable>>>(() => ({}))

const shownModelKeys = new WeakMap<Posable, string>()

export function shownPosableForRevision(id: string, modelKey: string | undefined): Posable | null {
  const instance = shownPosables.getState()[id]
  return instance && modelKey && shownModelKeys.get(instance) === modelKey ? instance : null
}

/** Registers the drawn skeleton until that model instance unmounts. */
export function showPosable(id: string, p: Posable, modelKey: string): () => void {
  shownModelKeys.set(p, modelKey)
  shownPosables.setState({ ...shownPosables.getState(), [id]: p }, true)
  return () => {
    const { [id]: now, ...rest } = shownPosables.getState()
    if (now === p) shownPosables.setState(rest, true)
  }
}

/** Posed geometries, held from the cache until released. */
export type Held = { geometries: ReadonlyMap<string, BufferGeometry>; release(): void }

/**
 * Puts a pose on the instance and gives each skinned part's static geometry
 * in it, by part id (rig/skin.ts): rest, the model's rest geometries as
 * loaded; any other pose, the cache's under its trace key, held till release.
 */
export function posedGeometries(p: Posable, modelKey: string, rest: ReadonlyMap<string, BufferGeometry>, q: Posing | null): Held {
  pose(p, q)
  const hash = moves(p, q) ? poseHash(q) : 'rest'
  if (hash === 'rest') return { geometries: rest, release: () => {} }
  const keys = p.instance.skinned.map((part) => traceKeyOf(modelKey, part, hash))
  const geometries = new Map(p.instance.skinned.map((part, i) => [part.id, staticGeometries.acquire(keys[i], () => staticGeometry(part, p.instance.root))]))
  let held = true
  return {
    geometries,
    release: () => {
      if (held) for (const k of keys) staticGeometries.release(k)
      held = false
    },
  }
}

/** What the posed instance covers in its root's space: its skinned parts' geometries and the meshes riding its joints. */
export function skeletonBounds(p: Posable, geometries: ReadonlyMap<string, BufferGeometry>): Box3 {
  const box = new Box3()
  for (const g of geometries.values()) {
    if (!g.boundingBox) g.computeBoundingBox()
    box.union(g.boundingBox!)
  }
  const toRoot = p.instance.root.matrixWorld.clone().invert()
  const m = new Matrix4()
  p.instance.root.traverse((o) => {
    if (!(o instanceof Mesh) || o instanceof SkinnedMesh) return
    if (!o.geometry.boundingBox) o.geometry.computeBoundingBox()
    box.union(o.geometry.boundingBox!.clone().applyMatrix4(m.multiplyMatrices(toRoot, o.matrixWorld)))
  })
  return box
}
