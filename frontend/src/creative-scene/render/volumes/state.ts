import { Color, Matrix4, Sphere, Vector2, Vector3, Vector4, type AmbientLight, type Camera, type DirectionalLight, type HemisphereLight, type Light, type Object3D, type OrthographicCamera, type PerspectiveCamera, type PointLight, type Scene, type SpotLight, type Texture } from 'three'
import * as tsl from 'three/tsl'
import type { TSLNode } from '../../materials/patterns.ts'
import { sheet, writeSheet } from '../lightModel/photometry.ts'
import type { Distribution } from '../../fixtures/photometry.ts'
import { SceneAreaLight, sizeOf } from '../lightModel/lights.ts'
import { chordFactor, coefficients, type Coefficients, type Volume } from './medium.ts'

// What every volume pass reads (scene-volumes design「登记与出图」「选灯与编译」):
// the volumes of the scene being drawn and the lights that light them, as
// uniforms shared by the viewport and the offscreen shooter, written just
// before a picture and drawn in the same synchronous call (prepareVolumes,
// as world/atmosphere/aerial.ts prepareAerial). The lights' slots decide the
// march's code: their kinds and whether each casts make its structure
// signature; positions, colours and cones are uniforms.

type Op = (...args: TSLNode[]) => TSLNode
const { uniform, uniformArray } = tsl as unknown as Record<string, Op>
const { renderGroup } = tsl as unknown as Record<string, TSLNode>
type Uniform<T> = TSLNode & { value: T }
type Swappable = TSLNode & { value: Texture }

export const MAX_VOLUMES = 8
/** Lights that light the volumes, and their shadow maps: 4 a casting directional light (its cascades), 1 a spot or point. With the depth and the environment, 14 of WebGPU's 16 textures a stage. */
export const MAX_LIGHTS = 6
export const MAX_MAPS = 12
export const volumeProfiles = sheet(1, MAX_LIGHTS)
const uploaded: (Distribution | undefined)[] = []
/** A casting directional light's cascades (render/sunShadow.ts): its maps. */
export const CASCADES = 4

/** A volume object as <Volume> registers it: its document-space group, read live, and its fields. */
export type VolumeEntry = { object: Object3D; volume: Volume; rank: number }

/** The scene's volume objects by object ID (objects/Volume.tsx). */
export function volumeObjects(scene: Object3D): Map<string, VolumeEntry> {
  let map = scene.userData.volumeObjects as Map<string, VolumeEntry> | undefined
  if (!map) {
    map = new Map()
    scene.userData.volumeObjects = map
  }
  return map
}

// The volumes: inverse world matrix; σs and g; σt and the edge falloff; shape (0 box, 1 sphere) and the chord factor.
const inv = Array.from({ length: MAX_VOLUMES }, () => new Matrix4())
const sct = Array.from({ length: MAX_VOLUMES }, () => new Vector4())
const ext = Array.from({ length: MAX_VOLUMES }, () => new Vector4())
const shp = Array.from({ length: MAX_VOLUMES }, () => new Vector4())
const casting = Array.from({ length: MAX_VOLUMES }, () => 0)

export type VolumeUniforms = {
  inv: TSLNode
  sct: TSLNode
  ext: TSLNode
  shp: TSLNode
  count: Uniform<number>
  /** 1 while a lit picture with volumes is drawn. */
  on: Uniform<number>
  /** The volumes that cast shadows on surfaces, by index, and how many. */
  castList: TSLNode
  castCount: Uniform<number>
}

// Every lit material's shadow reads them (shadow.ts): in the render's group, written once a render, not into each object's.
const shared = <T extends TSLNode>(node: T): T => (node as TSLNode & { setGroup(group: TSLNode): T }).setGroup(renderGroup)

export const V: VolumeUniforms = {
  inv: shared(uniformArray(inv, 'mat4')),
  sct: shared(uniformArray(sct, 'vec4')),
  ext: shared(uniformArray(ext, 'vec4')),
  shp: shared(uniformArray(shp, 'vec4')),
  count: shared(uniform(0, 'int') as Uniform<number>),
  on: shared(uniform(0) as Uniform<number>),
  castList: shared(uniformArray(casting, 'int')),
  castCount: shared(uniform(0, 'int') as Uniform<number>),
}

export type SlotKind = 'directional' | 'spot' | 'point' | 'area'
/**
 * A light that lights the volumes: its kind, whether its shadow map is sampled, and whether the light has a size,
 * its map then read raw (render/lightModel/shadowFilter.ts rawDepth) and compared here (lights.ts). An area light
 * (data: 面光源) lights them as a light at its centre shining one way, cosine-weighted, of its face's luminous
 * intensity L · A, its falloff held at max(d², A / π); its shadow a point light's cube.
 */
export type Slot = { kind: SlotKind; cast: boolean; sized: boolean; light: Lit }

/** What a slot's uniforms hold; the march reads them (lights.ts). */
export type SlotUniforms = {
  /** color × intensity, pre-exposed. */
  radiance: Uniform<Color>
  /** A spot's, point's or area light's world position (its centre). */
  position: Uniform<Vector3>
  /** Toward a directional light; along a spot's axis, the way an area light faces. */
  direction: Uniform<Vector3>
  profile: Uniform<number>
  axis: Uniform<Vector3>
  /** A spot's cos(angle) and cos(angle · (1 − penumbra)). */
  cone: Uniform<Vector2>
  /** distance (0: none), decay, and a spot's or point's radius (the effective distance, scene-light-radius); an area light's √(A / π). */
  falloff: Uniform<Vector3>
  /** A point's or area light's shadow camera near and far; the view's near and far a directional light's cascades split (far no further than maxFar, as CSMShadowNode). */
  range: Uniform<Vector2>
  /** The shadow matrices (one, or a cascade's each) and biases. */
  matrices: Uniform<Matrix4>[]
  biases: Uniform<number>[]
  /** A cascade's share of the view's near..far. */
  cascades: Uniform<Vector2>[]
}

export const slotUniforms: SlotUniforms[] = Array.from({ length: MAX_LIGHTS }, () => ({
  radiance: uniform(new Color()) as Uniform<Color>,
  position: uniform(new Vector3()) as Uniform<Vector3>,
  direction: uniform(new Vector3()) as Uniform<Vector3>,
  profile: uniform(0) as Uniform<number>,
  axis: uniform(new Vector3()) as Uniform<Vector3>,
  cone: uniform(new Vector2()) as Uniform<Vector2>,
  falloff: uniform(new Vector3()) as Uniform<Vector3>,
  range: uniform(new Vector2()) as Uniform<Vector2>,
  matrices: Array.from({ length: CASCADES }, () => uniform(new Matrix4()) as Uniform<Matrix4>),
  biases: Array.from({ length: CASCADES }, () => uniform(0) as Uniform<number>),
  cascades: Array.from({ length: CASCADES }, () => uniform(new Vector2()) as Uniform<Vector2>),
}))

/** The sky light from the ambient and hemisphere lights, the environment's intensity. */
export const ambientRadiance = uniform(new Color()) as Uniform<Color>
export const environmentIntensity = uniform(1) as Uniform<number>

type Cascaded = { lights: { shadow?: { map?: { depthTexture?: Texture | null } | null; matrix: Matrix4; bias: number } }[]; _cascades: Vector2[]; maxFar: number }
type Lit = DirectionalLight | SpotLight | PointLight | SceneAreaLight

const cascadesOf = (light: DirectionalLight) => (light.shadow as { shadowNode?: Partial<Cascaded> }).shadowNode as Cascaded | undefined
const mapsOf = (kind: SlotKind) => (kind === 'directional' ? CASCADES : 1)

/** Whether a light's shadow maps exist to be sampled: three makes them when a material first builds the light's shadow. */
function castsNow(light: Lit): boolean {
  if (!light.castShadow) return false
  if ((light as DirectionalLight).isDirectionalLight) {
    const node = cascadesOf(light as DirectionalLight)
    return node?.lights?.length === CASCADES && node.lights.every((l) => !!l.shadow?.map?.depthTexture)
  }
  return !!light.shadow.map?.depthTexture
}

/** Whether a light's shadow is filtered for its size, its maps read raw (render/lightModel/shadowFilter.ts). */
const filtered = (light: Lit) => !!(light.shadow as { filterNode?: unknown }).filterNode

/** A light as the selection sees it. */
export type Candidate = { kind: SlotKind; cast: boolean; sized: boolean; sun: boolean; intensity: number; position: Vector3; decay: number; radius: number }

/**
 * Which lights light the volumes, at most MAX_LIGHTS and MAX_MAPS shadow
 * maps: a casting sun or moon first, then by the light they bring to the
 * volumes, a directional light its intensity, a spot or point its intensity
 * at the nearest point of the volumes' bounding spheres (with its decay).
 * Ties keep the scene's order. The rest only light surfaces.
 */
export function selectLights(candidates: readonly Candidate[], bounds: readonly Sphere[]): number[] {
  const estimate = (c: Candidate) => {
    if (c.kind === 'directional') return c.intensity
    let nearest = Infinity
    for (const b of bounds) nearest = Math.min(nearest, Math.max(c.position.distanceTo(b.center) - b.radius, 0))
    // At the effective distance, as the march lights them (lights.ts).
    return c.intensity / Math.max(Math.pow(Math.max(nearest, c.radius), c.decay), 0.01)
  }
  const order = candidates.map((c, i) => ({ i, first: c.sun && c.cast ? 1 : 0, e: estimate(c) }))
  order.sort((a, b) => b.first - a.first || b.e - a.e || a.i - b.i)
  const out: number[] = []
  let maps = 0
  for (const { i } of order) {
    if (out.length === MAX_LIGHTS) break
    const c = candidates[i]
    const need = c.cast ? mapsOf(c.kind) : 0
    if (maps + need > MAX_MAPS) continue
    maps += need
    out.push(i)
  }
  return out
}

const structure = (c: Pick<Candidate, 'kind' | 'cast' | 'sized'>) => ['directional', 'spot', 'point', 'area'].indexOf(c.kind) * 4 + (c.cast ? 0 : 2) + (c.sized ? 1 : 0)

/**
 * The slots the chosen lights go in: by kind, casting first, then in the
 * scene's order, whatever their light at the volumes. The signature then
 * changes only with the kinds and how many: a light dragged past another
 * swaps no slots, so builds no march.
 */
export function slotOrder(candidates: readonly Pick<Candidate, 'kind' | 'cast' | 'sized'>[], chosen: readonly number[]): number[] {
  return [...chosen].sort((a, b) => structure(candidates[a]) - structure(candidates[b]) || a - b)
}

/** The march's structure: each slot's kind, whether it casts and whether its map is read raw (+s), and whether there is an environment. */
export const signatureOf = (slots: readonly Pick<Slot, 'kind' | 'cast' | 'sized'>[], environment: boolean) =>
  `${slots.map((s) => `${s.kind}${s.cast ? '+' : ''}${s.cast && s.sized ? 's' : ''}`).join(',')}|${environment ? 'env' : ''}`

/** What the march is built for, as prepareVolumes left it. */
export const lighting = { slots: [] as Slot[], environment: null as Texture | null, signature: '' }

/** Which volumes cast on surfaces, as indices into the uniforms (in document order). */
export function castList(volumes: readonly Pick<Volume, 'cast_shadow'>[]): number[] {
  const out: number[] = []
  volumes.forEach((v, i) => v.cast_shadow && out.push(i))
  return out
}

function visibleInScene(o: Object3D): boolean {
  for (let p: Object3D | null = o; p; p = p.parent) if (!p.visible) return false
  return true
}

const spheres = Array.from({ length: MAX_VOLUMES }, () => new Sphere())
const bounds: Sphere[] = []
const positions: Vector3[] = []
const media = new WeakMap<Volume, Coefficients>()
const corner = new Vector3()
const targetAt = new Vector3()
const tint = new Color()

/**
 * Before a picture: the scene's visible volumes (the first MAX_VOLUMES in
 * document order) and the lights that light them, or off when the look
 * draws none (only the lit looks mark the scene, objects/Lighting.tsx) or
 * no volume is visible. After applyExposure, whose intensities it reads.
 */
export function prepareVolumes(scene: Scene, camera: Camera, drawn: boolean) {
  const entries = drawn && (scene.userData.volumes as number | undefined) ? [...volumeObjects(scene).values()].filter((e) => visibleInScene(e.object)) : []
  if (entries.length === 0) {
    V.on.value = 0
    V.count.value = 0
    V.castCount.value = 0
    return
  }
  entries.sort((a, b) => a.rank - b.rank)
  const list = entries.slice(0, MAX_VOLUMES)
  bounds.length = 0
  list.forEach(({ object, volume }, i) => {
    object.updateWorldMatrix(true, false)
    inv[i].copy(object.matrixWorld).invert()
    // The fields are a new object when they change (objects/Volume.tsx).
    let c = media.get(volume)
    if (!c) media.set(volume, (c = coefficients(volume)))
    sct[i].set(c.scatter[0], c.scatter[1], c.scatter[2], volume.anisotropy)
    ext[i].set(c.extinction[0], c.extinction[1], c.extinction[2], volume.edge_falloff)
    shp[i].set(volume.shape === 'sphere' ? 1 : 0, chordFactor(volume), 0, 0)
    // The unit box's corners bound either shape.
    const sphere = spheres[i]
    sphere.center.setFromMatrixPosition(object.matrixWorld)
    sphere.radius = corner.set(0.5, 0.5, 0.5).applyMatrix4(object.matrixWorld).distanceTo(sphere.center)
    for (const [x, y, z] of [[-0.5, 0.5, 0.5], [0.5, -0.5, 0.5], [0.5, 0.5, -0.5]] as const) sphere.radius = Math.max(sphere.radius, corner.set(x, y, z).applyMatrix4(object.matrixWorld).distanceTo(sphere.center))
    bounds.push(sphere)
  })
  V.count.value = list.length
  const casts = castList(list.map((e) => e.volume))
  casts.forEach((v, k) => (casting[k] = v))
  V.castCount.value = casts.length
  V.on.value = 1

  // The lights, in the scene's order.
  const lights: Lit[] = []
  ambientRadiance.value.setRGB(0, 0, 0)
  scene.traverseVisible((o) => {
    const l = o as Light
    if (!l.isLight || l.userData.studio === true) return
    // An even radiance from all round, as the materials take them (unoccluded).
    if ((l as AmbientLight).isAmbientLight) ambientRadiance.value.add(tint.copy(l.color).multiplyScalar(l.intensity / Math.PI))
    else if ((l as HemisphereLight).isHemisphereLight) {
      const h = l as HemisphereLight
      ambientRadiance.value.add(tint.copy(h.color).add(h.groundColor).multiplyScalar(h.intensity / (2 * Math.PI)))
    } else if ((l as DirectionalLight).isDirectionalLight || (l as SpotLight).isSpotLight || (l as PointLight).isPointLight || l instanceof SceneAreaLight) lights.push(l as Lit)
  })
  const candidates = lights.map((light, i): Candidate => {
    const kind: SlotKind = light instanceof SceneAreaLight ? 'area' : (light as DirectionalLight).isDirectionalLight ? 'directional' : (light as SpotLight).isSpotLight ? 'spot' : 'point'
    const cast = castsNow(light)
    const position = light.getWorldPosition((positions[i] ??= new Vector3()))
    // An area light as the light at its centre of its face's luminous intensity, falling off as 1 / max(d², A / π).
    if (light instanceof SceneAreaLight) return { kind, cast, sized: cast && filtered(light), sun: false, intensity: light.intensity * light.area(), position, decay: 2, radius: Math.sqrt(light.area() / Math.PI) }
    return { kind, cast, sized: cast && filtered(light), sun: light.userData.sun === true, intensity: light.intensity, position, decay: kind === 'directional' ? 0 : (light as PointLight).decay, radius: kind === 'directional' ? 0 : sizeOf(light) }
  })
  const slots = slotOrder(candidates, selectLights(candidates, bounds)).map((i): Slot => ({ kind: candidates[i].kind, cast: candidates[i].cast, sized: candidates[i].sized, light: lights[i] }))
  const { near, far } = camera as PerspectiveCamera | OrthographicCamera
  slots.forEach((slot, k) => writeSlot(slotUniforms[k], slot, near, far))
  lighting.slots = slots
  lighting.environment = scene.environment
  environmentIntensity.value = scene.environmentIntensity
  lighting.signature = signatureOf(slots, scene.environment !== null)
}

function writeSlot(u: SlotUniforms, { kind, cast, light }: Slot, near: number, far: number) {
  u.radiance.value.copy(light.color).multiplyScalar(light.intensity)
  light.getWorldPosition(u.position.value)
  if (light instanceof SceneAreaLight) {
    const area = light.area()
    const profile = light.profile?.d
    u.profile.value = profile ? 1 : 0
    if (profile) {
      const k = slotUniforms.indexOf(u)
      if (uploaded[k] !== profile) {
        writeSheet(volumeProfiles, k, profile)
        uploaded[k] = profile
      }
    }
    u.axis.value.copy(light.halfX).normalize()
    u.radiance.value.multiplyScalar(area)
    // It shines down its −Z: against halfX × halfY.
    u.direction.value.crossVectors(light.halfX, light.halfY).normalize().negate()
    u.falloff.value.set(0, 2, Math.sqrt(area / Math.PI))
    if (cast) u.biases[0].value = light.shadow.bias
    return
  }
  if (kind === 'point') {
    const p = light as PointLight
    u.falloff.value.set(p.distance, p.decay, sizeOf(p))
    if (cast) u.biases[0].value = p.shadow.bias
    return
  }
  const aimed = light as DirectionalLight | SpotLight
  aimed.target.getWorldPosition(targetAt)
  if (kind === 'directional') {
    u.direction.value.subVectors(u.position.value, targetAt).normalize()
    u.range.value.set(near, Math.min(far, cascadesOf(light as DirectionalLight)?.maxFar ?? far))
    return
  }
  const s = light as SpotLight
  u.direction.value.subVectors(targetAt, u.position.value).normalize()
  u.cone.value.set(Math.cos(s.angle), Math.cos(s.angle * (1 - s.penumbra)))
  u.falloff.value.set(s.distance, s.decay, sizeOf(s))
  if (cast) u.biases[0].value = s.shadow.bias
}

/**
 * After the scene pass of a picture (VolumeNode.updateBefore): the shadow
 * maps three drew this frame and their matrices, and the environment, into
 * the march's texture nodes. three makes a light's maps as its materials
 * build and frees them when it stops casting, so they are read when drawn.
 */
export function bindVolumeTextures(maps: readonly (readonly Swappable[])[], skies: readonly Swappable[]) {
  lighting.slots.forEach(({ kind, cast, light }, k) => {
    if (!cast) return
    const u = slotUniforms[k]
    if (kind === 'directional') {
      const node = cascadesOf(light as DirectionalLight)!
      node.lights.forEach((l, c) => {
        const shadow = l.shadow!
        const map = shadow.map?.depthTexture
        if (map && maps[k][c]) maps[k][c].value = map
        u.matrices[c].value.copy(shadow.matrix)
        u.biases[c].value = shadow.bias
        u.cascades[c].value.copy(node._cascades[c])
      })
      return
    }
    const map = light.shadow.map?.depthTexture
    if (map && maps[k][0]) maps[k][0].value = map
    u.matrices[0].value.copy(light.shadow.matrix)
    // three sets a point's shadow far to its distance as it draws the map, this frame's; an area light's is a point's.
    if (kind === 'point' || kind === 'area') {
      const camera = light.shadow.camera as PerspectiveCamera
      u.range.value.set(camera.near, camera.far)
    }
  })
  if (lighting.environment) for (const s of skies) s.value = lighting.environment
}

/** A slot's shadow textures as they are now: what a march built for it first binds. */
export function slotMaps({ kind, light }: Slot): Texture[] {
  if (kind === 'directional') return cascadesOf(light as DirectionalLight)!.lights.map((l) => l.shadow!.map!.depthTexture!)
  return [light.shadow.map!.depthTexture!]
}

/** After a picture: off, so a renderer without prepareVolumes draws none. */
export function finishVolumes() {
  V.on.value = 0
  V.castCount.value = 0
}
