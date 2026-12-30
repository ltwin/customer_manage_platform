import type {
  AnimationPatch,
  CommandReceipt,
  ObjectUpdate,
  Scene,
  SceneAnimation,
  SceneEnvironment,
  SceneObject,
  SceneOperation,
  SceneRender,
  Timeline,
} from '../api.ts'
import { builtinSpec, defaultParams, topologyChanged } from '../builtins/catalog.ts'
import { sameTransform, worldOf } from './world.ts'
import { completeSky } from '../world/physicalSky.ts'
import { channelOf, inContentUnit, lightDefaults, lightDefaultsOf, lookupSceneChannel, sceneChannelUnit, type Sample, type SceneUnit } from '../timeline/channels.ts'
import { mergePose, normalizePose, roundedKey, withPose } from '../pose/stored.ts'
import { cameraDefaults } from './cameraDefaults.ts'

export { cameraDefaults, lightDefaults, lightDefaultsOf }

// The client's copy of the server's operation semantics, used only to show
// edits before their receipt. Anything the server would reject is skipped
// here; the receipt or the next read decides.

export type RenameOp = { op: 'rename'; title: string }
export type RestoreUnitsOp = {
  op: 'restore_units'
  from_revision: string
  units: string[]
}
export type WireOp = SceneOperation | RenameOp | RestoreUnitsOp

export type SceneState = { title: string; scene: Scene }

/**
 * What an undo or redo shows before its receipt, taken from the step it
 * reverses: objects that come back whole, fields of objects that stay, and
 * objects that go away.
 */
export type ProjectionPatch = {
  put: SceneObject[]
  fields: Record<string, Partial<SceneObject>>
  removed: string[]
  /** For objects that stay, each listed unit's channels (unitChannels), replacing what that unit has. */
  channels?: Record<string, { placement?: Animation; content?: Animation }>
  sceneChannels?: Partial<Record<SceneUnit, Animation>>
  environment?: SceneEnvironment
  render?: SceneRender
  timeline?: Timeline
}

export const placementUnit = (id: string) => `object:${id}`
export const contentUnit = (id: string) => `object:${id}:content`

export const placementKeys = ['name', 'transform', 'visible', 'locked', 'tracking', 'bone_links'] as const
export const contentKeys = [
  'primitive',
  'model',
  'material_slots',
  'light',
  'camera',
  'volume',
  'pose',
] as const

/** Splits an object unit name; null for any other unit. */
export function objectOfUnit(
  unit: string,
): { id: string; content: boolean } | null {
  const m = /^object:(sobj_[A-Za-z0-9_-]{21})(:content)?$/.exec(unit)
  return m ? { id: m[1], content: !!m[2] } : null
}

/** The object and all its descendants. */
export function subtree(objects: readonly SceneObject[], ids: Iterable<string>): Set<string> {
  const children = new Map<string, string[]>()
  for (const o of objects)
    if (o.parent_id) {
      const list = children.get(o.parent_id) ?? []
      list.push(o.id)
      children.set(o.parent_id, list)
    }
  const out = new Set<string>()
  const walk = (id: string) => {
    if (out.has(id)) return
    out.add(id)
    for (const c of children.get(id) ?? []) walk(c)
  }
  for (const id of ids) walk(id)
  return out
}

/** Fills missing primitive params and volume fields with their defaults, as the server does. */
export function completeObject(added: SceneObject): SceneObject {
  const animated = added.animation ? withAnimation(added, added.animation) : added
  const o = animated.pose ? withPose(animated, normalizePose(animated.pose)) : animated
  if (o.volume) return { ...o, volume: { ...volumeDefaults, ...o.volume } }
  if (!o.primitive) return o
  return {
    ...o,
    primitive: {
      ...o.primitive,
      params: { ...defaultParams(o.primitive.builtin), ...o.primitive.params },
    },
  }
}

export type Animation = SceneAnimation

const normalized = (q: unknown) => {
  if (!Array.isArray(q) || q.length !== 4) return q
  const [x, y, z, w] = q as number[]
  const n = Math.sqrt(x * x + y * y + z * z + w * w)
  return n > 0 && Math.abs(n - 1) > 1e-14 ? [x / n, y / n, z / n, w / n] : q
}

/** A bone key's value to the stored decimals, its sign kept (the server's roundedBoneValue). */
const roundedBone = (v: unknown, position: boolean) =>
  Array.isArray(v) && v.every((x) => typeof x === 'number' && Number.isFinite(x)) ? roundedKey(v as number[], position) : v

type KeySpec = ReturnType<typeof channelOf> | ReturnType<typeof lookupSceneChannel>

/** A key's stored value, also used when simulating shot isolation. */
export function completeKeyValue(value: unknown, sample: Sample | undefined, bone: boolean): unknown {
  const normalizedValue = sample === 'quaternion' ? normalized(value) : value
  return bone ? roundedBone(normalizedValue, sample === 'vector') : normalizedValue
}

/** Completes one newly written key (matching the server's completeKey). */
function completeKey(spec: KeySpec, k: Animation[string]['keys'][number]) {
  return {
    ...k,
    interp: k.interp ?? (spec?.sample === 'discrete' ? 'constant' : 'linear'),
    value: completeKeyValue(k.value, spec?.sample, !!(spec && 'rig' in spec && spec.rig)),
  }
}

/**
 * o with these channels, completed as the server's completeAnimation does: a
 * key without interp takes linear, a discrete one constant, quaternions are
 * stored normalised and bone keys to the pose's decimals. Channels without
 * keys are dropped, and an empty animation is not stored.
 */
function withAnimation(o: SceneObject, channels: Animation): SceneObject {
  const animation: Animation = {}
  for (const [path, ch] of Object.entries(channels)) {
    if (!ch.keys.length) continue
    const spec = channelOf(path, o.kind)
    animation[path] = { keys: ch.keys.map((k) => completeKey(spec, k)) }
  }
  const { animation: _, ...rest } = o
  return Object.keys(animation).length ? { ...rest, animation } : rest
}

/**
 * As the server's animationPatch.apply: clear, then delete, then set, each
 * key by its frame. Only newly set keys are normalized so already-stored bone
 * quaternions are never re-rounded.
 */
export function patchAnimation(o: SceneObject, patch: AnimationPatch): SceneObject {
  return withChannels(o, editChannels(o.animation, patch, (path) => channelOf(path, o.kind, o.light?.type)))
}

function editChannels(
  channels: Animation | undefined,
  patch: AnimationPatch,
  specOf: (path: string) => KeySpec,
): Animation {
  const animation: Animation = { ...channels }
  for (const path of patch.clear ?? []) delete animation[path]
  for (const d of patch.delete ?? []) {
    const ch = animation[d.path]
    if (ch) animation[d.path] = { keys: ch.keys.filter((k) => k.frame !== d.frame) }
  }
  for (const { path, ...raw } of patch.set ?? []) {
    const key = completeKey(specOf(path), raw)
    const keys = (animation[path]?.keys ?? []).filter((k) => k.frame !== key.frame)
    animation[path] = { keys: [...keys, key].sort((a, b) => a.frame - b.frame) }
  }
  for (const [path, ch] of Object.entries(animation)) if (!ch.keys.length) delete animation[path]
  return animation
}

function withChannels<S extends Scene | SceneObject>(target: S, animation: Animation): S {
  if (Object.keys(animation).length) return { ...target, animation }
  const next = { ...target }
  delete next.animation
  return next
}

export function sceneUnitChannels(scene: Scene, unit: SceneUnit): Animation {
  return Object.fromEntries(Object.entries(scene.animation ?? {}).filter(([path]) => sceneChannelUnit(path) === unit))
}

/** o's channels in one unit: the placement unit's (transform, visible) or the content unit's (camera). */
export const unitChannels = (o: SceneObject, content: boolean): Animation =>
  Object.fromEntries(Object.entries(o.animation ?? {}).filter(([path]) => inContentUnit(path) === content))

/** o with one unit's channels replaced, as restoring that unit does; the other unit's stay. */
export const withUnitChannels = (o: SceneObject, content: boolean, channels: Animation): SceneObject =>
  withAnimation(o, { ...unitChannels(o, !content), ...channels })

type Light = NonNullable<SceneObject['light']>
type LightField = Exclude<keyof Light, 'type' | 'fixture'>
type Volume = NonNullable<SceneObject['volume']>

// The light table of data: 场景文档 — the fields each type has besides type,
// and the three.js defaults the server stores for those left out.
const lightFields: Record<Light['type'], readonly LightField[]> = {
  directional: ['color', 'intensity', 'cast_shadow', 'angular_diameter_deg'],
  point: ['color', 'intensity', 'cast_shadow', 'distance', 'decay', 'radius_m'],
  spot: ['color', 'intensity', 'cast_shadow', 'distance', 'decay', 'angle', 'penumbra', 'radius_m'],
  area: ['color', 'intensity', 'cast_shadow', 'shape', 'width', 'height'],
}
/** The top of a light type's intensity: an area light's luminance, cd/m², the others' 1000. */
export const maxLightIntensity = (type: Light['type']) => (type === 'area' ? 100000 : 1000)

/** An area light's emitting area, m², its object's world transform scaling its face by areaScale (worldAreaScale). */
export function emittingArea(l: Light, areaScale: number): number {
  const a = (l.width ?? lightDefaults.width) * (l.height ?? lightDefaults.height) * areaScale
  return (l.shape ?? lightDefaults.shape) === 'ellipse' ? (a * Math.PI) / 4 : a
}

/**
 * How much object id's world transform, its parents' included, scales an area in its local XY plane: |X × Y| of
 * its world matrix's first two columns, a parallelogram's too (data: 面光源「等效发光强度」; the server's
 * worldAreaScale).
 */
export function worldAreaScale(objects: readonly SceneObject[], id: string): number {
  const e = worldOf(objects)(id).elements
  const [ax, ay, az, bx, by, bz] = [e[0], e[1], e[2], e[4], e[5], e[6]]
  return Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx)
}

/**
 * A type change's intensity when the update writes none (data: 面光源「换类型」, Epic I6): to and from an area
 * light the equivalent luminous intensity kept, the old area at before and the new at after (worldAreaScale before
 * and after the update); then held to the new type's top. As the server's mergeLight, and the properties write it.
 */
export function convertedIntensity(cur: Light, next: Light, before: number, after: number): number {
  let v = next.intensity ?? lightDefaultsOf(next.type).intensity
  if (cur.type === 'area' && (next.type === 'point' || next.type === 'spot')) v *= emittingArea(cur, before)
  else if (next.type === 'area' && (cur.type === 'point' || cur.type === 'spot')) {
    const a = emittingArea(next, after)
    if (a > 0) v /= a
  }
  return Math.min(v, maxLightIntensity(next.type))
}

/**
 * A document light's size: the radius of a point or spot light, the angular
 * diameter of a directional one; left out, the default the server stores. An
 * area light's size is its width and height, not this: 0 (lightHasSize).
 */
export function lightSize(l: Light): number {
  if (l.type === 'area') return 0
  return l.type === 'directional' ? (l.angular_diameter_deg ?? lightDefaults.angular_diameter_deg) : (l.radius_m ?? lightDefaults.radius_m)
}

/** Whether a document light has a size: an area light always (data: 面光源), any other at lightSize above 0. */
export const lightHasSize = (l: Light): boolean => l.type === 'area' || lightSize(l) > 0

/** The volume fields the server stores for those left out (data: 体积物件). */
export const volumeDefaults: Required<Volume> = {
  shape: 'box',
  scatter_color: '#cccccc',
  scatter_density: 0.1,
  anisotropy: 0,
  absorption_color: '#cccccc',
  absorption_density: 0,
  edge_falloff: 0.1,
  cast_shadow: false,
}

/** As the server's mergeVolume: the update changes only what it carries. */
export const mergeVolume = (cur: Volume, patch: Volume): Required<Volume> => ({ ...volumeDefaults, ...cur, ...patch })

/**
 * As the server's mergeLight: the update changes only what it carries, a new
 * type keeps the fields it shares and fills the ones it gains. Null where the
 * server refuses, an update with a field the resulting type lacks.
 */
export function mergeLight(cur: Light, patch: NonNullable<ObjectUpdate['light']>, before = 1, after = 1): Light | null {
  const type = patch.type ?? cur.type
  const has: readonly string[] = lightFields[type]
  if (Object.keys(patch).some((k) => k !== 'type' && !(k === 'fixture' && type === 'area') && !has.includes(k))) return null
  const defaults = lightDefaultsOf(type)
  const next: Record<string, unknown> = { type }
  if (type === 'area' && (patch.fixture ?? cur.fixture)) next.fixture = patch.fixture ?? cur.fixture
  for (const k of lightFields[type]) next[k] = patch[k] ?? cur[k] ?? defaults[k]
  if (type !== cur.type && patch.intensity === undefined) next.intensity = convertedIntensity(cur, next as Light, before, after)
  return next as Light
}

/** Whether a light update changes the type to or from an area light without writing intensity: the merge needs the world scales. */
const convertsArea = (cur: Light, patch: NonNullable<ObjectUpdate['light']>) =>
  patch.type !== undefined && patch.type !== cur.type && patch.intensity === undefined && (cur.type === 'area' || patch.type === 'area')

/** u on o; a light turned to or from an area light at areaScale before and after (mergeLight). */
export function updateObject(o: SceneObject, u: ObjectUpdate, areaScale: { before: number; after: number } = { before: 1, after: 1 }): SceneObject {
  const next: SceneObject = { ...o }
  if (u.name !== undefined) next.name = u.name
  if (u.transform !== undefined) next.transform = u.transform
  if (u.visible !== undefined) next.visible = u.visible
  if (u.locked !== undefined) next.locked = u.locked
  if (u.tracking !== undefined) {
    if (u.tracking.target || u.tracking.focus) next.tracking = u.tracking
    else delete next.tracking
  }
  if (u.bone_links !== undefined) {
    if (u.bone_links.length) next.bone_links = u.bone_links
    else delete next.bone_links
  }
  const spec = u.primitive && o.primitive ? builtinSpec(o.primitive.builtin) : undefined
  if (u.primitive && o.primitive && spec) {
    const params = { ...o.primitive.params, ...u.primitive.params }
    // As the server does: faces written replace (null clears); otherwise a
    // change of a topology parameter clears them (data: 场景内置基础体).
    const kept = o.primitive.faces && !topologyChanged(spec, o.primitive.params ?? {}, params) ? o.primitive.faces : undefined
    const faces = u.primitive.faces !== undefined ? u.primitive.faces : kept
    const { faces: _, ...rest } = o.primitive
    next.primitive = { ...rest, params, ...(faces ? { faces } : {}) }
  }
  if (u.material_slots !== undefined) next.material_slots = u.material_slots
  if (u.light && o.light) next.light = mergeLight(o.light, u.light, areaScale.before, areaScale.after) ?? o.light
  if (u.camera && o.camera) next.camera = { ...cameraDefaults, ...o.camera, ...u.camera }
  if (u.volume && o.volume) next.volume = mergeVolume(o.volume, u.volume)
  const merged = u.pose && o.kind === 'model_instance' ? withPose(next, mergePose(o.pose, u.pose)) : next
  return u.animation ? patchAnimation(merged, u.animation) : merged
}

export function applyOp(state: SceneState, op: WireOp): SceneState {
  const { scene } = state
  switch (op.op) {
    case 'rename':
      return { ...state, title: op.title }
    case 'restore_units':
      return state
    // A physical sky is stored complete, as the server's completeSky does.
    case 'set_environment':
    case 'set_render': {
      let next = scene
      if (op.op === 'set_environment' && op.environment)
        next = { ...next, environment: { ...op.environment, sky: completeSky(op.environment.sky) } }
      if (op.op === 'set_render' && op.render)
        next = { ...next, render: { ...next.render, ...op.render } }
      if (op.animation)
        next = withChannels(next, editChannels(next.animation, op.animation, lookupSceneChannel))
      return { ...state, scene: next }
    }
    // Merged by key; markers are stored by frame, as the server sorts them.
    case 'set_timeline': {
      const { fps, markers, range } = op.timeline
      const timeline = {
        ...scene.timeline,
        fps: fps ?? scene.timeline.fps,
        markers: markers ? [...markers].sort((a, b) => a.frame - b.frame) : scene.timeline.markers,
      }
      if (range === null) delete timeline.range
      else if (range !== undefined) timeline.range = range
      return { ...state, scene: { ...scene, timeline } }
    }
    case 'add_objects': {
      const present = new Set(scene.objects.map((o) => o.id))
      const added = op.objects
        .filter((o) => !present.has(o.id))
        .map(completeObject)
      return { ...state, scene: { ...scene, objects: [...scene.objects, ...added] } }
    }
    case 'update_objects': {
      const updates = new Map(op.updates.map((u) => [u.object_id, u]))
      // As the server's: a light turned to or from an area light at the world scale before every transform here is
      // written and after, so such lights merge last.
      const converting = scene.objects.filter((o) => o.light && updates.get(o.id)?.light && convertsArea(o.light, updates.get(o.id)!.light!))
      const moved = scene.objects.map((o) => {
        const u = updates.get(o.id)
        if (!u) return o
        return converting.includes(o) ? updateObject(o, { ...u, light: undefined }) : updateObject(o, u)
      })
      return {
        ...state,
        scene: {
          ...scene,
          objects: moved.map((o, i) => {
            const was = scene.objects[i]
            if (!converting.includes(was)) return o
            const scale = { before: worldAreaScale(scene.objects, o.id), after: worldAreaScale(moved, o.id) }
            return { ...o, light: mergeLight(was.light!, updates.get(o.id)!.light!, scale.before, scale.after) ?? was.light }
          }),
        },
      }
    }
    case 'remove_objects': {
      const gone = subtree(scene.objects, op.object_ids)
      return {
        ...state,
        scene: { ...scene, objects: scene.objects.filter((o) => !gone.has(o.id)) },
      }
    }
    // As the server: create, then move (a transform replaces the local
    // one), then remove.
    case 'reparent_objects': {
      const present = new Set(scene.objects.map((o) => o.id))
      const created = (op.create_groups ?? []).filter((g) => !present.has(g.id))
      const moves = new Map(op.moves.map((m) => [m.object_id, m]))
      const gone = new Set(op.remove_groups ?? [])
      const objects = [...scene.objects, ...created]
        .map((o) => {
          const m = moves.get(o.id)
          if (!m) return o
          const moved = { ...o, parent_id: m.parent_id, order: m.order, ...(m.transform ? { transform: m.transform } : {}) }
          return m.bone_links !== undefined ? updateObject(moved, { object_id: o.id, bone_links: m.bone_links }) : moved
        })
        .filter((o) => !gone.has(o.id))
      return { ...state, scene: { ...scene, objects } }
    }
    case 'replace_objects': {
      const present = new Set(scene.objects.map((o) => o.id))
      const added = op.add_objects.filter((o) => !present.has(o.id)).map(completeObject)
      const moves = new Map((op.moves ?? []).map((m) => [m.object_id, m]))
      const gone = new Set(op.remove_object_ids)
      const objects = [...scene.objects, ...added]
        .map((o) => {
          const m = moves.get(o.id)
          if (!m) return o
          const moved = { ...o, parent_id: m.parent_id, order: m.order, ...(m.transform ? { transform: m.transform } : {}) }
          return m.bone_links !== undefined ? updateObject(moved, { object_id: o.id, bone_links: m.bone_links }) : moved
        })
        .filter((o) => !gone.has(o.id))
      return { ...state, scene: { ...scene, objects } }
    }
    // A committed or derived model changes no unit until an operation places it.
    case 'commit_model':
    case 'derive_model':
      return state
    case 'set_instance_model': {
      const targets = new Set(instanceTargets(op))
      return {
        ...state,
        scene: {
          ...scene,
          objects: scene.objects.map((o) =>
            // material_slots, when given, replaces the slots whole in the same content unit.
            targets.has(o.id) ? { ...o, model: op.model, ...(op.material_slots ? { material_slots: op.material_slots } : {}) } : o,
          ),
        },
      }
    }
  }
}

/** A receipt's poses_cleared: the pose keys and bone channels the server took off each object (Epic 修订 v11). */
export type PosesCleared = NonNullable<CommandReceipt['poses_cleared']>

/** state with what a model change's receipt cleared taken off: a pose key, or a bone channel by its path. */
export function clearPoses(state: SceneState, cleared: PosesCleared): SceneState {
  if (!cleared.length) return state
  const byObject = new Map<string, string[]>()
  for (const c of cleared) byObject.set(c.object_id, [...(byObject.get(c.object_id) ?? []), c.key])
  const objects = state.scene.objects.map((o) => {
    const keys = byObject.get(o.id)
    if (!keys) return o
    const pose = { ...o.pose }
    const animation = { ...o.animation }
    for (const k of keys) {
      if (k.startsWith('pose.')) delete animation[k]
      else delete pose[k]
    }
    const { pose: _p, animation: _a, ...rest } = o
    return { ...rest, ...(Object.keys(pose).length ? { pose } : {}), ...(Object.keys(animation).length ? { animation } : {}) }
  })
  return { ...state, scene: { ...state.scene, objects } }
}

/**
 * A model committed by a local intent has no IDs until its receipt. Until
 * then the view, copies and later edits use these placeholders; the receipt
 * replaces them everywhere before the base moves on.
 */
export const localRevision = (intentID: string, ref: string) => `local:${intentID}:${ref}`
export const localContent = (intentID: string, ref: string) => `local-content:${intentID}:${ref}`

export function parsePlaceholder(id: string): { intent: string; ref: string; content: boolean } | null {
  const m = /^local(-content)?:([^:]+):([a-z0-9_]{1,32})$/.exec(id)
  return m ? { intent: m[2], ref: m[3], content: !!m[1] } : null
}

/** The ops with every {ref} model reference written as a revision ID. */
export function withModelRevisions(ops: readonly WireOp[], revisionOf: (ref: string) => string): WireOp[] {
  const resolve = (m: SceneObject['model']) =>
    m?.ref !== undefined ? { content_revision_id: revisionOf(m.ref) } : m
  return ops.map((op) => {
    if (op.op === 'add_objects' && op.objects.some((o) => o.model?.ref !== undefined))
      return { ...op, objects: op.objects.map((o) => (o.model?.ref !== undefined ? { ...o, model: resolve(o.model) } : o)) }
    if (op.op === 'replace_objects' && op.add_objects.some((o) => o.model?.ref !== undefined))
      return { ...op, add_objects: op.add_objects.map((o) => (o.model?.ref !== undefined ? { ...o, model: resolve(o.model) } : o)) }
    if (op.op === 'set_instance_model' && op.model.ref !== undefined)
      return { ...op, model: resolve(op.model)! }
    return op
  })
}

/** The instances set_instance_model changes, as the server reads it. */
export const instanceTargets = (
  op: Extract<WireOp, { op: 'set_instance_model' }>,
): string[] =>
  op.scope === 'all_instances' ? (op.object_ids ?? []) : [op.object_id]

export function applyPatch(state: SceneState, patch: ProjectionPatch): SceneState {
  const gone = new Set(patch.removed)
  const put = new Map(patch.put.map((o) => [o.id, o]))
  const objects = state.scene.objects
    .filter((o) => !gone.has(o.id))
    .map((o) => {
      const whole = put.get(o.id)
      if (whole) {
        put.delete(o.id)
        return { ...whole, parent_id: o.parent_id, order: o.order }
      }
      const fields = patch.fields[o.id]
      const channels = patch.channels?.[o.id]
      let next = fields ? { ...o, ...fields } : o
      if (channels?.placement) next = withUnitChannels(next, false, channels.placement)
      if (channels?.content) next = withUnitChannels(next, true, channels.content)
      return next
    })
  // Objects coming back keep their recorded parent when it still exists;
  // the server settles order clashes.
  const parents = new Set([...objects, ...put.values()].map((o) => o.id))
  for (const o of put.values())
    objects.push({ ...o, parent_id: o.parent_id && parents.has(o.parent_id) ? o.parent_id : null })
  let scene: Scene = {
    ...state.scene,
    objects,
    environment: patch.environment ?? state.scene.environment,
    render: patch.render ?? state.scene.render,
    timeline: patch.timeline ?? state.scene.timeline,
  }
  if (patch.sceneChannels) {
    const animation = { ...scene.animation }
    for (const path of Object.keys(animation)) {
      const unit = sceneChannelUnit(path)
      if (unit && patch.sceneChannels[unit]) delete animation[path]
    }
    scene = withChannels(scene, { ...animation, ...patch.sceneChannels.environment, ...patch.sceneChannels.render })
  }
  return { ...state, scene }
}

export function applyOps(state: SceneState, ops: readonly WireOp[]): SceneState {
  return ops.reduce(applyOp, state)
}

/** Equal as JSON values: what the server would store is the same. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const ka = Object.keys(a).filter((k) => (a as Record<string, unknown>)[k] !== undefined)
  const kb = Object.keys(b).filter((k) => (b as Record<string, unknown>)[k] !== undefined)
  return ka.length === kb.length && ka.every((k) => sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
}

const updateKeys = ['name', 'transform', 'visible', 'locked', 'tracking', 'bone_links', 'material_slots', 'light', 'camera', 'volume'] as const

/** The fields of u that would change o; null when none would. */
function changedPart(o: SceneObject, u: ObjectUpdate): ObjectUpdate | null {
  const out: ObjectUpdate = { object_id: u.object_id }
  let any = false
  for (const k of updateKeys)
    if (u[k] !== undefined && !sameValue(u[k], o[k])) {
      ;(out as Record<string, unknown>)[k] = u[k]
      any = true
    }
  if (u.primitive && !o.primitive) {
    out.primitive = u.primitive
    any = true
  } else if (u.primitive && o.primitive) {
    const now = o.primitive.params ?? {}
    const params = Object.fromEntries(Object.entries(u.primitive.params ?? {}).filter(([k, v]) => !sameValue(v, now[k])))
    const faces = u.primitive.faces !== undefined && !sameValue(u.primitive.faces, o.primitive.faces ?? null)
    if (Object.keys(params).length || faces) {
      out.primitive = { ...(Object.keys(params).length ? { params } : {}), ...(faces ? { faces: u.primitive.faces } : {}) }
      any = true
    }
  }
  // An animation patch stays whole: its clear, delete and set read as one.
  // Only the bones that would change, each as written: the pose merges by bone.
  if (u.pose && o.kind === 'model_instance') {
    const pose = Object.fromEntries(Object.entries(u.pose).filter(([key, b]) => !sameValue(mergePose(o.pose, { [key]: b })?.[key], o.pose?.[key])))
    if (Object.keys(pose).length) {
      out.pose = pose
      any = true
    }
  }
  if (u.animation && !sameValue(patchAnimation(o, u.animation).animation, o.animation)) {
    out.animation = u.animation
    any = true
  }
  return any ? out : null
}

/**
 * Drops what would change nothing: fields already holding the value, updates
 * left empty and renames or settings to what is already there. Every saved
 * edit is a whole snapshot on the server and an undo step, so clearing an
 * object already at the origin must not be one. Other operations pass as
 * they are; an object the state does not have is left for the server.
 */
export function withoutNoops(ops: readonly WireOp[], state: SceneState): WireOp[] {
  const out: WireOp[] = []
  let probe = state
  for (const op of ops) {
    let kept: WireOp | null = op
    if (op.op === 'update_objects') {
      const byID = new Map(probe.scene.objects.map((o) => [o.id, o]))
      const updates = op.updates.flatMap((u) => {
        const o = byID.get(u.object_id)
        if (!o) return [u]
        const part = changedPart(o, u)
        return part ? [part] : []
      })
      kept = updates.length ? { ...op, updates } : null
    } else if (op.op === 'rename') {
      if (op.title === probe.title) kept = null
    } else if (op.op === 'set_environment' || op.op === 'set_render') {
      if (sameValue(applyOp(probe, op).scene, probe.scene)) kept = null
    } else if (op.op === 'set_timeline') {
      if (sameValue(applyOp(probe, op).scene.timeline, probe.scene.timeline)) kept = null
    } else if (op.op === 'reparent_objects') {
      kept = reparentWithoutNoops(op, probe)
    }
    if (!kept) continue
    out.push(kept)
    probe = applyOp(probe, kept)
  }
  return out
}

/**
 * A reparent without the moves that leave an object where it is: same
 * parent, same order, and a transform equal within float noise. Without
 * moves, new groups become an add and removed ones a remove (moves must have
 * one item); with neither, nothing is left.
 */
function reparentWithoutNoops(op: Extract<WireOp, { op: 'reparent_objects' }>, state: SceneState): WireOp | null {
  const byID = new Map(state.scene.objects.map((o) => [o.id, o]))
  const moves = op.moves.filter((m) => {
    const o = byID.get(m.object_id)
    if (!o) return true
    return (o.parent_id ?? null) !== m.parent_id || o.order !== m.order || (m.transform !== undefined && !sameTransform(m.transform, o.transform)) ||
      (m.bone_links !== undefined && !sameValue(m.bone_links, o.bone_links ?? []))
  })
  if (moves.length) return moves.length === op.moves.length ? op : { ...op, moves }
  if (op.create_groups?.length && !op.remove_groups?.length) return { op: 'add_objects', objects: op.create_groups }
  if (op.remove_groups?.length && !op.create_groups?.length) return { op: 'remove_objects', object_ids: op.remove_groups }
  return null
}
