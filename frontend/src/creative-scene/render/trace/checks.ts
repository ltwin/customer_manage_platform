import { Color, DoubleSide, FloatType, HalfFloatType, LinearFilter, Matrix3, NearestFilter, Vector3, Vector4, type AmbientLight, type Light, type Material, type Object3D, type PerspectiveCamera, type Scene } from 'three'
import * as tsl from 'three/tsl'
import { MeshBasicNodeMaterial, QuadMesh, RenderTarget, RendererUtils, StorageTexture, type MeshPhysicalNodeMaterial, type WebGPURenderer } from 'three/webgpu'
import { materialEntry } from '../../materials/catalog.ts'
import { slotOf, slotTextures, unknownGrey } from '../../materials/instances.ts'
import { renderPolicy } from '../../materials/principled.ts'
import { patternFns, type TSLNode } from '../../materials/patterns.ts'
import type { SlotMaterial } from '../../materials/resolve.ts'
import { preExposure } from '../../world/exposure.ts'
import { gpuOf } from '../gpu.ts'
import type { TraceHandle } from './base.ts'
import { collectLights, collectMeshes, type Slot, type Traced } from './collect.ts'
import { hitShading, pcg, unit, type ShadeMode } from './hit.ts'
import type { TraceLayer } from './layer.ts'
import { AMBIENT_FILL, cellOf, DEPTH_TEXELS, IRRADIANCE_TEXELS, LEVELS_MAX, PROBE_MAX_DISTANCE_FACTOR, PROBES, RAYS, RELOCATION_UPDATES, slotOf as probeSlot, spacingOf } from '../probes/cascade.ts'
import { chebyshevVisibilityTSL, PROBE_ENCODING, PROBE_GAMMA, type ProbeEncodingMode } from '../probes/encoding.ts'
import { rescaleKernel, updateKernel, type ProbeData } from '../probes/kernels.ts'
import { cellNode, DEPTH_TILE, IRRADIANCE_TILE, probeIrradiance, slotNode, stateTexel, TILES, tileCorner, type ProbeNodes } from '../probes/lookup.ts'
import type { ProbeVolume } from '../probes/volume.ts'
import { decodeOct, encodeOct, octDecode, octEncode } from '../probes/octahedral.ts'
import { traceFirst } from './wgsl.ts'

// The e2e's checks of the layer against the raster, on the viewport's own
// device; loaded by its test hooks alone.
//  - depthCheck (S1 tasks 3.4, AC-S1-5; run again whenever three-mesh-bvh
//    is upgraded): a primary ray a pixel, its hit distance against the
//    distance the raster draws there.
//  - hitCheck (AC-S1-2): the same rays shaded at their hits (hit.ts), mesh
//    by mesh against the raster on the pixels inside each: the material's
//    outputs, the light without shadows (the raster without bump), and
//    shadow or not where the raster is wholly one or the other.
// Both draw the traced meshes alone, and the lights.
//  - atlasCheck (S2 design S2-U1): what the probe kernels need of three in
//    compute, an RGBA16F storage texture written, then loaded and sampled.
//  - probeGridCheck (S2 design「验证与交付」): the probes' TSL grid and
//    octahedral functions against their JS twins, negative cells included.
//  - probeCheck (AC-S2-2): the indirect irradiance a picture's probes give
//    each pixel against a per-pixel reference, region by region.

type Op = (...args: TSLNode[]) => TSLNode
const T = tsl as unknown as Record<string, Op>
const { Fn, If, float, fwidth, getViewPosition, instancedArray, ivec2, length, luminance, max, min, normalize, select, texture, textureLoad, textureStore, uniform, uvec2, varying, vec2, vec3, vec4 } = T
const { instanceIndex, modelScale, normalLocal, positionLocal, positionView, screenUV } = tsl as unknown as Record<string, TSLNode>

/** A layer no pass of the editor's draws: the traced meshes and the lights alone, for the raster's half. */
const CHECK_LAYER = 28

type Size = { width: number; height: number }

/** width a multiple of 16: a float row then reads back without padding. */
const sizeOf = (camera: PerspectiveCamera, width: number): Size => ({ width, height: Math.max(16, Math.round(width / camera.aspect / 16) * 16) })

const floatTarget = (s: Size, depthBuffer = true) => new RenderTarget(s.width, s.height, { type: FloatType, depthBuffer })

/**
 * Runs draw with the scene showing camera the traced meshes and the lights
 * alone, on no background and without fog; everything put back after.
 */
function isolated(renderer: WebGPURenderer, scene: Scene, camera: PerspectiveCamera, traced: readonly Traced[], draw: () => void) {
  const lights: Object3D[] = []
  scene.traverse((o) => (o as Light).isLight && lights.push(o))
  const shown = [...traced.map((t) => t.mesh), ...lights]
  const state = RendererUtils.resetRendererState(renderer, undefined as never)
  const mask = camera.layers.mask
  const { background, fog } = scene
  for (const o of shown) o.layers.enable(CHECK_LAYER)
  try {
    camera.layers.set(CHECK_LAYER)
    scene.background = null
    scene.fog = null
    renderer.setClearColor(0x000000, 0)
    draw()
  } finally {
    for (const o of shown) o.layers.disable(CHECK_LAYER)
    camera.layers.mask = mask
    scene.background = background
    scene.fog = fog
    RendererUtils.restoreRendererState(renderer, state)
  }
}

/** A pass of a ray a pixel from camera, with its neighbours' (the quad has a camera of its own: the scene camera's matrices as uniforms). */
function rayPass(camera: PerspectiveCamera, size: Size, body: (eye: TSLNode, dir: TSLNode, spread: TSLNode, neighbours: { dx: TSLNode; dy: TSLNode }) => TSLNode) {
  const inverse = uniform(camera.projectionMatrixInverse.clone())
  const world = uniform(camera.matrixWorld.clone())
  const eye = uniform(new Vector3().setFromMatrixPosition(camera.matrixWorld))
  // The angle a pixel spans: a primary ray's cone starts at the eye.
  const spread = uniform((2 * Math.tan((camera.fov * Math.PI) / 360)) / size.height)
  const material = new MeshBasicNodeMaterial({ fog: false })
  material.outputNode = Fn(() => {
    const through = (uv: TSLNode) => normalize(world.mul(vec4(normalize(getViewPosition(uv, float(0.5), inverse)), 0)).xyz)
    const dx = through(screenUV.add(vec2(1 / size.width, 0))).toVar()
    const dy = through(screenUV.add(vec2(0, 1 / size.height))).toVar()
    return body(eye, through(screenUV).toVar(), spread, { dx, dy })
  })()
  material.toneMapped = false
  return { quad: new QuadMesh(material), dispose: () => material.dispose() }
}

const readBack = async (renderer: WebGPURenderer, rt: RenderTarget, s: Size) => (await renderer.readRenderTargetPixelsAsync(rt, 0, 0, s.width, s.height)) as Float32Array

/** The distance the raster draws at: positionView's length; both sides unless said; where a clip slot (slot) cuts, nothing. */
function distanceMaterial(side: Material['side'] = DoubleSide, slot?: SlotMaterial) {
  const m = new MeshBasicNodeMaterial({ side, fog: false })
  m.outputNode = vec4(length(positionView), 0, 0, 1)
  m.toneMapped = false
  if (slot) clipAs(m, slot)
  return m
}

/** material cut where slot's clip cuts, as instances.ts applyTextures has the raster do; its textures (slotTextures). */
function clipAs(material: MeshBasicNodeMaterial, slot: SlotMaterial) {
  if (slot.kind !== 'principled' || !slot.texturing) return null
  const t = slotTextures(material, slot.texturing)
  const cutoff = renderPolicy(slot).alphaCutoff
  if (cutoff !== null) {
    material.maskNode = float(Number(slot.params.opacity ?? 1)).mul(t.color.w).greaterThanEqual(Math.max(cutoff, 1e-6))
  }
  return t
}

/** Hit or miss alike, and where both hit, no further apart than a millimetre (a tenth of one a metre further than 10 m). */
const sameDistance = (r: number | null, t: number | null) => (r === null || t === null ? r === t : Math.abs(r - t) <= Math.max(1e-3, 1e-4 * r))

export type DepthCheck = {
  width: number
  height: number
  /** The meshes traced. */
  meshes: number
  /** Pixels the raster drew a traced mesh in. */
  hits: number
  /** Pixels a ray hit something in. */
  traced: number
  /** The raster's distances added up: what changes when anything traced moves. */
  sum: number
  /** The largest difference where both hit. */
  worst: number
  /** Pixels where sameDistance does not hold. */
  mismatched: number
  /** The first few, for the report. */
  samples: { x: number; y: number; raster: number | null; trace: number | null }[]
}

/** bias is added to every traced distance: the e2e's control that a difference is seen. */
export async function depthCheck(renderer: WebGPURenderer, scene: Scene, camera: PerspectiveCamera, layer: TraceLayer, width = 320, bias = 0): Promise<DepthCheck> {
  const size = sizeOf(camera, width)
  const raster = floatTarget(size)
  const traced = floatTarget(size, false)
  const distance = distanceMaterial()
  const ray = rayPass(camera, size, (eye, dir) => {
    const hit = traceFirst(layer, eye, dir).toVar()
    return vec4(hit.get('dist'), 0, 0, select(hit.get('didHit'), float(1), float(0)))
  })
  const meshes = collectMeshes(scene, slotOf)
  isolated(renderer, scene, camera, meshes, () => {
    const { overrideMaterial } = scene
    scene.overrideMaterial = distance
    try {
      renderer.setRenderTarget(raster)
      renderer.render(scene, camera)
    } finally {
      scene.overrideMaterial = overrideMaterial
    }
    renderer.setRenderTarget(traced)
    ray.quad.render(renderer)
  })
  try {
    const a = await readBack(renderer, raster, size)
    const b = await readBack(renderer, traced, size)
    const out: DepthCheck = { ...size, meshes: meshes.length, hits: 0, traced: 0, sum: 0, worst: 0, mismatched: 0, samples: [] }
    for (let i = 0; i < size.width * size.height; i++) {
      const r = a[i * 4 + 3] > 0.5 ? a[i * 4] : null
      const t = b[i * 4 + 3] > 0.5 ? b[i * 4] + bias : null
      if (r !== null) {
        out.hits++
        out.sum += r
      }
      if (t !== null) out.traced++
      if (r !== null && t !== null) out.worst = Math.max(out.worst, Math.abs(r - t))
      if (sameDistance(r, t)) continue
      out.mismatched++
      if (out.samples.length < 8) out.samples.push({ x: i % size.width, y: Math.floor(i / size.width), raster: r, trace: t })
    }
    return out
  } finally {
    for (const d of [raster, traced, distance, ray]) d.dispose()
  }
}

// --- hitCheck --------------------------------------------------------------------------------------------------

// The raster's material outputs, from the slot material as instances.ts builds it, unlit.
const patPos: TSLNode = varying(positionLocal.mul(modelScale), 'vCheckPatPos')
const patNormal: TSLNode = varying(normalLocal.div(modelScale), 'vCheckPatNormal')
const footprint: TSLNode = max(length(fwidth(patPos)), float(1e-6))

/** A slot material's outputs as the raster gives them, unlit: (albedo), or (roughness, metalness, emission's luminance). */
function outputsMaterial(m: SlotMaterial, what: 'albedo' | 'outputs', side: Material['side']): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial({ side, fog: false })
  material.toneMapped = false
  let o: { albedo: TSLNode; rough: TSLNode; metal: TSLNode; emission: TSLNode }
  if (m.kind === 'pattern' && patternFns[m.id]) {
    const pm = Object.fromEntries(Object.entries(materialEntry(m.id)?.params ?? {}).map(([k, spec]) => [k, spec.type === 'color' ? uniform(new Color(m.params[k] as string)) : uniform(m.params[k] as number)]))
    o = patternFns[m.id]({ pos: patPos, width: fwidth, normal: patNormal, footprint, pm })
  } else {
    const p: Record<string, unknown> = m.kind === 'principled' ? m.params : { color: unknownGrey, roughness: 0.9, metalness: 0, emissive: '#000000', emissive_intensity: 0 }
    const c = new Color(p.color as string)
    const e = new Color(p.emissive as string).multiplyScalar(p.emissive_intensity as number)
    o = { albedo: vec3(c.r, c.g, c.b), rough: float(p.roughness as number), metal: float(p.metalness as number), emission: vec3(e.r, e.g, e.b) }
    material.vertexColors = what === 'albedo' && m.kind === 'principled' && !!m.vertexColors
    // The slot's textures as the raster samples them (C5c1), clip cutting as it does.
    const t = clipAs(material, m)
    if (t?.has.color) o.albedo = o.albedo.mul(t.color.xyz)
    if (t?.has.orm) o = { ...o, rough: o.rough.mul(t.orm.y), metal: o.metal.mul(t.orm.z) }
  }
  material.colorNode = what === 'albedo' ? vec4(o.albedo, 1) : vec4(o.rough, o.metal, luminance(o.emission.mul(preExposure)), 1)
  return material
}

/** Each traced mesh drawn with what make gives for its material (or materials); returns the putting back. */
function swapMaterials(traced: readonly Traced[], make: (m: Material) => Material): () => void {
  const made = new Map<Material, Material>()
  const of = (m: Material) => {
    let x = made.get(m)
    if (!x) made.set(m, (x = make(m)))
    return x
  }
  const before = traced.map((t) => t.mesh.material)
  for (const t of traced) t.mesh.material = Array.isArray(t.mesh.material) ? t.mesh.material.map(of) : of(t.mesh.material)
  return () => {
    traced.forEach((t, i) => (t.mesh.material = before[i]))
    for (const m of made.values()) m.dispose()
  }
}

/** A material as the raster draws it, a preset's without its bump: what a hit is lit as (Epic「命中点着色」; a normal map's bend it takes, C5c1). */
function withoutBump(m: Material, slot: SlotMaterial | undefined): Material {
  const c = (m as MeshPhysicalNodeMaterial).clone()
  if (slot?.kind === 'pattern') c.normalNode = null
  return c
}

export type HitReport = {
  width: number
  height: number
  /** Per mesh slot (a material row; a principled one with textures named principled+maps), the mean difference inside it in 8-bit levels, the raster against the hits. */
  meshes: { row: number; material: string; pixels: number; albedo: number; outputs: number; lit: number }[]
  /** Pixels the raster has wholly lit or wholly in shadow by the lights, and how many of them the shadow rays agree on; by row too. */
  shadow: { compared: number; agree: number; rows: Record<number, { compared: number; agree: number; rasterLit: number; hitLit: number }> }
  /** What the light is scaled by before it is made 8-bit: the raster's 99th percentile luminance at 0.8 (S0). */
  exposure: number
  /**
   * The raster drawing each mesh's sides as its material does, against the
   * shaded rays (D8: a one-sided material's back face lets the ray past):
   * pixels a surface is drawn in, and pixels where the two see different ones.
   */
  surfaces: { drawn: number; mismatched: number }
  /** Rays that ran out of goes past clip's cut faces (hit.ts CUT_RETRIES), the last face they hit taken as solid: the debug count C5c1's design asks for. */
  exhausted: number
}

const toSRGB = (x: number) => {
  const c = Math.min(Math.max(x, 0), 1)
  return 255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055)
}
const lum = (a: Float32Array, i: number) => 0.2126 * a[i * 4] + 0.7152 * a[i * 4 + 1] + 0.0722 * a[i * 4 + 2]

/**
 * slots: what each material row holds (TraceBase.slots), to name the meshes
 * in the report. turn: the environment turned so (Euler angles) for the
 * check alone, the table's header written for it and back after: the
 * product never turns it, and S1-U1 asks whether a hit samples it as the
 * raster does all the same.
 */
export async function hitCheck(renderer: WebGPURenderer, scene: Scene, camera: PerspectiveCamera, handle: TraceHandle, slots: readonly Slot[], width = 640, turn?: [number, number, number]): Promise<HitReport> {
  const turned = scene.environmentRotation.clone()
  if (turn) {
    scene.environmentRotation.set(...turn)
    handle.tables.setLights(collectLights(scene), scene)
  }
  try {
    return await check(renderer, scene, camera, handle, slots, width)
  } finally {
    if (turn) {
      scene.environmentRotation.copy(turned)
      handle.tables.setLights(collectLights(scene), scene)
    }
  }
}

async function check(renderer: WebGPURenderer, scene: Scene, camera: PerspectiveCamera, handle: TraceHandle, slots: readonly Slot[], width: number): Promise<HitReport> {
  const size = sizeOf(camera, width)
  const traced = collectMeshes(scene, slotOf)
  const shading = hitShading(handle.reflect, handle.tables, scene)
  shading.update()
  const modes: ShadeMode[] = ['id', 'albedo', 'outputs', 'unshadowed', 'direct', 'directUnshadowed', 'exhausted']
  const hits = new Map(
    modes.map((mode) => [
      mode,
      {
        rt: floatTarget(size, false),
        pass: rayPass(camera, size, (eye, dir, spread, neighbours) => {
          const { color, dist } = shading.shade(eye, dir, float(0), spread, mode, neighbours)
          return vec4(color, dist)
        }),
      },
    ]),
  )
  const rasters = ['distance', 'albedo', 'outputs', 'lit', 'direct', 'directUnshadowed'] as const
  const raster = new Map(rasters.map((r) => [r, floatTarget(size)]))
  const lights: Light[] = []
  scene.traverse((o) => (o as Light).isLight && lights.push(o as Light))
  // A frame of its own each: three draws a shadow map once a frame, and the variants differ in their shadows.
  const draw = (into: RenderTarget) => {
    gpuOf(renderer).advanceFrame()
    renderer.setRenderTarget(into)
    renderer.render(scene, camera)
  }
  /**
   * The lights as they are, or with no shadows, or the direct ones alone (no
   * environment, no ambient light). No shadows: no mesh casts one. A light's
   * own castShadow is left alone: three frees its shadow node when it is off,
   * and the sun's cascades (sunShadow.ts) are not made again when it is back.
   */
  const lit = (into: RenderTarget, { shadows, indirect }: { shadows: boolean; indirect: boolean }) => {
    const casting = shadows ? [] : traced.filter((t) => t.mesh.castShadow)
    const ambient = indirect ? [] : lights.filter((l) => (l as AmbientLight).isAmbientLight)
    const intensities = ambient.map((l) => l.intensity)
    const { environment } = scene
    for (const t of casting) t.mesh.castShadow = false
    for (const l of ambient) l.intensity = 0
    if (!indirect) scene.environment = null
    try {
      draw(into)
    } finally {
      for (const t of casting) t.mesh.castShadow = true
      ambient.forEach((l, i) => (l.intensity = intensities[i]))
      scene.environment = environment
    }
  }
  isolated(renderer, scene, camera, traced, () => {
    const sided = swapMaterials(traced, (m) => distanceMaterial(m.side, slotOf(m)))
    try {
      draw(raster.get('distance')!)
    } finally {
      sided()
    }
    for (const what of ['albedo', 'outputs'] as const) {
      const back = swapMaterials(traced, (m) => outputsMaterial(slotOf(m)!, what, m.side))
      try {
        draw(raster.get(what)!)
      } finally {
        back()
      }
    }
    const back = swapMaterials(traced, (m) => withoutBump(m, slotOf(m)))
    try {
      lit(raster.get('lit')!, { shadows: false, indirect: true })
      lit(raster.get('direct')!, { shadows: true, indirect: false })
      lit(raster.get('directUnshadowed')!, { shadows: false, indirect: false })
    } finally {
      back()
    }
    for (const { rt, pass } of hits.values()) {
      renderer.setRenderTarget(rt)
      pass.quad.render(renderer)
    }
  })
  try {
    const r = Object.fromEntries(await Promise.all(rasters.map(async (k) => [k, await readBack(renderer, raster.get(k)!, size)] as const))) as Record<(typeof rasters)[number], Float32Array>
    const h = Object.fromEntries(await Promise.all(modes.map(async (k) => [k, await readBack(renderer, hits.get(k)!.rt, size)] as const))) as Record<ShadeMode, Float32Array>
    // The e2e's dump (SCENE_E2E_TRACE_DUMP): the pictures, as read back.
    const dump = globalThis as { __traceCheckImages?: unknown }
    if (dump.__traceCheckImages !== undefined) dump.__traceCheckImages = { size, raster: r, hits: h }
    const { width: w, height: ht } = size
    const n = w * ht
    // A pixel counts where the ray and the raster see the same surface; inside a mesh where its four neighbours do and are of the same row.
    const rowAt = new Int32Array(n).fill(-1)
    const surfaces = { drawn: 0, mismatched: 0 }
    let exhausted = 0
    for (let i = 0; i < n; i++) {
      if (h.exhausted[i * 4 + 3] >= 0 && h.exhausted[i * 4] > 0.5) exhausted++
      const rd = r.distance[i * 4 + 3] > 0.5 ? r.distance[i * 4] : null
      const td = h.id[i * 4 + 3] >= 0 ? h.id[i * 4 + 3] : null
      if (rd !== null) surfaces.drawn++
      if (!sameDistance(rd, td)) surfaces.mismatched++
      if (rd !== null && td !== null && sameDistance(rd, td)) rowAt[i] = Math.round(h.id[i * 4])
    }
    const inside: number[] = []
    for (let y = 1; y < ht - 1; y++)
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x
        const row = rowAt[i]
        if (row >= 0 && rowAt[i - 1] === row && rowAt[i + 1] === row && rowAt[i - w] === row && rowAt[i + w] === row) inside.push(i)
      }
    const lums = inside.map((i) => lum(r.lit, i)).sort((a, b) => a - b)
    const exposure = 0.8 / Math.max(lums[Math.floor(0.99 * (lums.length - 1))] ?? 1, 1e-6)
    type Sum = { pixels: number; albedo: number; outputs: number; lit: number }
    const sums = new Map<number, Sum>()
    const shadow: HitReport['shadow'] = { compared: 0, agree: 0, rows: {} }
    for (const i of inside) {
      const s = sums.get(rowAt[i]) ?? { pixels: 0, albedo: 0, outputs: 0, lit: 0 }
      sums.set(rowAt[i], s)
      s.pixels++
      for (let c = 0; c < 3; c++) {
        const k = i * 4 + c
        s.albedo += Math.abs(toSRGB(r.albedo[k]) - toSRGB(h.albedo[k])) / 3
        s.outputs += (255 * Math.abs(Math.min(Math.max(r.outputs[k], 0), 1) - Math.min(Math.max(h.outputs[k], 0), 1))) / 3
        s.lit += Math.abs(toSRGB(r.lit[k] * exposure) - toSRGB(h.unshadowed[k] * exposure)) / 3
      }
      // Wholly lit or wholly in shadow by the raster (no penumbra): the shadow rays the same?
      const full = lum(r.directUnshadowed, i)
      if (full > 1e-4) {
        const rasterLit = lum(r.direct, i) / full
        if (rasterLit > 0.98 || rasterLit < 0.02) {
          const hitFull = lum(h.directUnshadowed, i)
          const hitLit = hitFull > 1e-6 ? lum(h.direct, i) / hitFull : 0
          const byRow = (shadow.rows[rowAt[i]] ??= { compared: 0, agree: 0, rasterLit: 0, hitLit: 0 })
          shadow.compared++
          byRow.compared++
          if (rasterLit > 0.5) byRow.rasterLit++
          if (hitLit > 0.5) byRow.hitLit++
          if (rasterLit > 0.5 === hitLit > 0.5) {
            shadow.agree++
            byRow.agree++
          }
        }
      }
    }
    const name = (row: number) => {
      const m = slots[row]?.material
      return !m ? '?' : m.kind === 'pattern' ? m.id : m.kind === 'principled' && m.texturing ? 'principled+maps' : m.kind
    }
    const meshes = [...sums].map(([row, s]) => ({ row, material: name(row), pixels: s.pixels, albedo: s.albedo / s.pixels, outputs: s.outputs / s.pixels, lit: s.lit / s.pixels }))
    return { ...size, meshes: meshes.sort((a, b) => a.row - b.row), shadow, exposure, surfaces, exhausted }
  } finally {
    shading.dispose()
    for (const rt of raster.values()) rt.dispose()
    for (const { rt, pass } of hits.values()) {
      rt.dispose()
      pass.dispose()
    }
  }
}

export type AtlasCheck = {
  /** Texels read back exactly as written (textureLoad), of all of them. */
  stored: number
  texels: number
  /** Bilinear samples at an explicit level within tolerance of the filtered fp16 values, of all of them. */
  sampled: number
  samples: number
  /** The largest error of a sample channel against its tolerance (within it at 1 or less). */
  worst: number
}

/**
 * S2 design S2-U1: what the probe kernels need of three r186 in compute.
 * One pass writes an RGBA16F storage texture (textureStore), the next loads
 * every texel back and samples it bilinearly at an explicit level
 * (textureSampleLevel), each into a buffer read back here. The values are
 * exact in fp16, so a load returns them as they are and a sample their
 * bilinear blend.
 */
export async function atlasCheck(renderer: WebGPURenderer): Promise<AtlasCheck> {
  const N = 8
  const S = 16
  const atlas = new StorageTexture(N, N)
  atlas.type = HalfFloatType
  atlas.minFilter = atlas.magFilter = LinearFilter
  const valueAt = (x: number, y: number) => [x * 10.5, y * 100.5, 30000, -(x + y) * 0.25]
  const loaded = instancedArray(N * N, 'vec4')
  const sampled = instancedArray(S, 'vec4')
  const write = Fn(() => {
    const x = instanceIndex.mod(N)
    const y = instanceIndex.div(N)
    textureStore(atlas, uvec2(x, y), vec4(float(x).mul(10.5), float(y).mul(100.5), 30000, float(x.add(y)).mul(-0.25))).toWriteOnly()
  })().compute(N * N)
  // Sample i sits 0.2 of a texel right of texel 2(i mod 4) and 0.8 below texel 2⌊i / 4⌋.
  const at = (i: number) => [(2 * (i % 4) + 0.2 + 0.5) / N, (2 * Math.floor(i / 4) + 0.8 + 0.5) / N]
  const read = Fn(() => {
    loaded.element(instanceIndex).assign(textureLoad(atlas, ivec2(instanceIndex.mod(N), instanceIndex.div(N))))
    If(instanceIndex.lessThan(S), () => {
      const u = float(instanceIndex.mod(4)).mul(2).add(0.7).div(N)
      const v = float(instanceIndex.div(4)).mul(2).add(1.3).div(N)
      sampled.element(instanceIndex).assign(texture(atlas, vec2(u, v)).level(0))
    })
  })().compute(N * N)
  try {
    await renderer.computeAsync(write)
    await renderer.computeAsync(read)
    const texels = new Float32Array(await renderer.getArrayBufferAsync(loaded.value))
    const samples = new Float32Array(await renderer.getArrayBufferAsync(sampled.value))
    let stored = 0
    for (let t = 0; t < N * N; t++) {
      const want = valueAt(t % N, Math.floor(t / N))
      if (want.every((w, c) => texels[4 * t + c] === w)) stored++
    }
    let good = 0
    let worst = 0
    for (let i = 0; i < S; i++) {
      const [u, v] = at(i)
      const tx = u * N - 0.5
      const ty = v * N - 0.5
      const x0 = Math.floor(tx)
      const y0 = Math.floor(ty)
      const fx = tx - x0
      const fy = ty - y0
      const lerp = (a: number, b: number, f: number) => a + (b - a) * f
      const corners = [valueAt(x0, y0), valueAt(x0 + 1, y0), valueAt(x0, y0 + 1), valueAt(x0 + 1, y0 + 1)]
      let e = 0
      for (let c = 0; c < 4; c++) {
        const want = lerp(lerp(corners[0][c], corners[1][c], fx), lerp(corners[2][c], corners[3][c], fx), fy)
        // Filtering weights carry 8 bits of fraction on some GPUs (a 1/256 step of the corners' spread), and the result is fp16-rounded.
        const spread = Math.max(...corners.map((k) => k[c])) - Math.min(...corners.map((k) => k[c]))
        const slack = spread / 256 + Math.abs(want) / 1024 + 1e-6
        e = Math.max(e, Math.abs(samples[4 * i + c] - want) / slack)
      }
      worst = Math.max(worst, e)
      if (e <= 1) good++
    }
    return { stored, texels: N * N, sampled: good, samples: S, worst }
  } finally {
    atlas.dispose()
    write.dispose()
    read.dispose()
  }
}

export type GridCheck = {
  /** Slots whose world cell (cellOf) the GPU gives as the JS does, of all tried; the same for the slot of a cell (slotOf). */
  cells: number
  slots: number
  tried: number
  /** Directions the GPU encodes within 1e-5 of the JS, and decodes back within 1e-5, of all tried. */
  encoded: number
  decoded: number
  directions: number
  /** The first few that differ, for the report. */
  samples: unknown[]
}

/**
 * The probes' grid and octahedral functions in TSL against their JS twins
 * (cascade.ts, octahedral.ts), on this device: for boxes with negative and
 * positive origins, each slot's world cell and that cell's slot back; for
 * directions over the sphere (the axes and the folds among them), the
 * octahedral point and the direction it decodes to.
 */
export async function probeGridCheck(renderer: WebGPURenderer): Promise<GridCheck> {
  const origins: [number, number, number][] = [[0, 0, 0], [-8, -3, -4], [-23, 5, -17], [-1, -1, -1], [-16, -32, 48], [7, -100, 3]]
  const slots = [0, 1, 15, 16, 17, 255, 256, 257, 1234, 2047, 3000, 4095]
  const pairs = origins.flatMap((o) => slots.map((slot) => [...o, slot]))
  const directions: [number, number, number][] = [[0, 0, 1], [0, 0, -1], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [1, 1, 0], [-1, 0, -1], [0.3, -0.2, -0.9], [-0.7, 0.7, 0]]
  for (let k = 0; k < 118; k++) {
    const y = 1 - (2 * (k + 0.5)) / 118
    const r = Math.sqrt(1 - y * y)
    const a = k * Math.PI * (3 - Math.sqrt(5))
    directions.push([r * Math.cos(a), r * Math.sin(a), y])
  }
  const unitDirs = directions.map((d) => {
    const l = Math.hypot(...d)
    return d.map((x) => x / l) as [number, number, number]
  })
  const T2 = tsl as unknown as Record<string, Op>
  const { instanceIndex } = tsl as unknown as Record<string, TSLNode>
  const input = T2.instancedArray(new Float32Array(pairs.flat()), 'vec4')
  const cellsOut = T2.instancedArray(pairs.length, 'vec4')
  const dirIn = T2.instancedArray(new Float32Array(unitDirs.flatMap((d) => [...d, 0])), 'vec4')
  const octOut = T2.instancedArray(unitDirs.length, 'vec4')
  const grid = Fn(() => {
    const at = input.element(instanceIndex)
    const cell = cellNode(T2.uint(at.w), at.xyz).toVar()
    cellsOut.element(instanceIndex).assign(vec4(cell, float(slotNode(cell))))
  })().compute(pairs.length)
  const oct = Fn(() => {
    const e = octEncode(dirIn.element(instanceIndex).xyz).toVar()
    const back = octDecode(e)
    octOut.element(instanceIndex).assign(vec4(e, back.xy))
  })().compute(unitDirs.length)
  // The decoded direction's z, separately: four floats a result.
  const octZ = T2.instancedArray(unitDirs.length, 'float')
  const z = Fn(() => {
    octZ.element(instanceIndex).assign(octDecode(octEncode(dirIn.element(instanceIndex).xyz)).z)
  })().compute(unitDirs.length)
  try {
    await renderer.computeAsync([grid, oct, z])
    const c = new Float32Array(await renderer.getArrayBufferAsync(cellsOut.value))
    const o = new Float32Array(await renderer.getArrayBufferAsync(octOut.value))
    const oz = new Float32Array(await renderer.getArrayBufferAsync(octZ.value))
    const samples: unknown[] = []
    let cells = 0
    let slotsBack = 0
    pairs.forEach(([x, y, zz, slot], i) => {
      const want = cellOf(slot, [x, y, zz])
      const got = [c[4 * i], c[4 * i + 1], c[4 * i + 2]]
      if (want.every((w, k) => w === got[k])) cells++
      else if (samples.length < 8) samples.push({ origin: [x, y, zz], slot, want, got })
      if (c[4 * i + 3] === probeSlot(want) && probeSlot(want) === slot) slotsBack++
      else if (samples.length < 8) samples.push({ cell: want, slot, gpu: c[4 * i + 3] })
    })
    let encoded = 0
    let decoded = 0
    unitDirs.forEach((d, i) => {
      const e = encodeOct(d)
      const back = decodeOct(e)
      if (Math.abs(o[4 * i] - e[0]) <= 1e-5 && Math.abs(o[4 * i + 1] - e[1]) <= 1e-5) encoded++
      else if (samples.length < 8) samples.push({ dir: d, want: e, got: [o[4 * i], o[4 * i + 1]] })
      const got = [o[4 * i + 2], o[4 * i + 3], oz[i]]
      if (got.every((g, k) => Math.abs(g - back[k]) <= 1e-5 && Math.abs(g - d[k]) <= 1e-5)) decoded++
      else if (samples.length < 8) samples.push({ dir: d, decoded: got })
    })
    return { cells, slots: slotsBack, tried: pairs.length, encoded, decoded, directions: unitDirs.length, samples }
  } finally {
    grid.dispose()
    oct.dispose()
    z.dispose()
  }
}


// --- probeCheck --------------------------------------------------------------------------------------------------

/** Paths a reference pass traces from each pixel, and the hits each path goes to (S0 probes.md「参考」). */
const PATHS = 8
const BOUNCES = 3

export type ProbeTerminal = 'probes' | 'zero'

export type ProbeRegion = {
  /** Pixels in the region the layer hits. */
  pixels: number
  /** The indirect irradiance as the composite takes it: the probes' as far as they cover, the environment's for the rest (luminance, exposed). */
  drawn: number
  /** The probes' alone, where they cover; and how far they cover, on average. */
  probes: number
  coverage: number
  /** The environment's (A_env's irradiance). */
  environment: number
  /** The reference's. */
  reference: number
  /** drawn over reference, less 1. */
  error: number
  /** Region mean indirect irradiance RGB from the probes + environment fallback (exposed, linear). */
  probeRgb: [number, number, number]
  /** Region mean indirect irradiance RGB from the per-pixel reference (exposed, linear). */
  refRgb: [number, number, number]
  /** Absolute luminance of drawn indirect irradiance (= drawn, for dark-room judging). */
  probeLuma: number
  /** Absolute luminance of reference indirect irradiance (= reference). */
  refLuma: number
  /** Signed absolute luminance difference (probeLuma - refLuma). */
  deltaLuma: number
  /** Per-channel relative RGB bias: (probeRgb[c] / refRgb[c]) - 1 (0 when both channels <= 1e-9). */
  rgbBias: [number, number, number]
}

export type ProbeCheck = {
  width: number
  height: number
  pathsPerPixel: number
  bounces: number
  terminal: ProbeTerminal
  ms: number
  probes: ProbeVolume['stats']
  /** Each level allocated: its box's lowest cell, the probes on, and their mean data age. */
  levels: { origin: number[]; on: number; dataAge: number }[]
  regions: Record<string, ProbeRegion>
  /** Over every pixel hit: the mean difference |drawn − reference| over the mean reference. */
  meanDifference: number
  /** Per pixel, row 0 at the top: the drawn and the reference irradiance's luminance, null where nothing is hit. */
  drawn: (number | null)[]
  reference: (number | null)[]
}

/**
 * The indirect irradiance at each pixel's surface, from a picture's probes
 * as the composite draws it and from a reference: the pixel's own cosine-
 * weighted paths, BOUNCES hits each shaded as the probes' rays shade theirs,
 * through the layer's original geometry; when terminal === 'probes' (default)
 * the last hit alone reads the probes (S2 3-bounce口径), while terminal === 'zero'
 * zeroes only the final indirect probe lookup while keeping sky misses, direct
 * lights and emissive for an unbiased fixed-reference convergence check.
 * Neither counts the pixel's own ambient lights (A_lt, apart in the composite).
 * Exposed as the picture is: run with its preExposure set.
 * regions are fractions of the picture (x0, y0, x1, y1, from the top left).
 */
/** The probes' irradiance at each pixel of a small picture, read again each frame (probeView). */
export type ProbeView = { width: number; height: number; read(): Promise<Float32Array>; dispose(): void }

/**
 * The irradiance a camera's picture takes from the probes as the composite
 * does (AC-S2-3, S2 task 5.3): at each pixel's first hit, their light, the
 * environment's where they do not cover it; its luminance in r, −1 where
 * nothing is hit, the coverage in g. Made once for a camera and a volume,
 * then read as often as the viewport draws.
 */
export function probeView(renderer: WebGPURenderer, scene: Scene, camera: PerspectiveCamera, handle: TraceHandle, volume: ProbeVolume, width = 192): ProbeView {
  const size = sizeOf(camera, width)
  const { uint } = tsl as unknown as Record<string, Op>
  const shading = hitShading(handle.reflect, handle.tables, scene)
  const fill = float(AMBIENT_FILL)
  const pass = rayPass(camera, size, (eye, dir) => {
    const first = shading.bounce(eye, dir, uint(0), () => vec3(0), fill)
    const toward = dir.negate().toVar()
    const out = vec4(-1, 0, 0, 0).toVar()
    If(first.front.greaterThan(0.5), () => {
      const { pre, coverage } = probeIrradiance(volume.nodes, first.P, first.nGeom, first.n, toward)
      out.assign(vec4(luminance(pre.add(shading.environmentIrradiance(first.n).mul(float(1).sub(coverage)))), coverage, 0, 0))
    })
    return out
  })
  const target = floatTarget(size, false)
  return {
    ...size,
    async read() {
      shading.update()
      const state = RendererUtils.resetRendererState(renderer, undefined as never)
      try {
        renderer.setRenderTarget(target)
        pass.quad.render(renderer)
      } finally {
        RendererUtils.restoreRendererState(renderer, state)
      }
      return readBack(renderer, target, size)
    },
    dispose() {
      pass.dispose()
      target.dispose()
      shading.dispose()
    },
  }
}

export async function probeCheck(
  renderer: WebGPURenderer,
  scene: Scene,
  camera: PerspectiveCamera,
  handle: TraceHandle,
  volume: ProbeVolume,
  { regions, width = 384, passes = 32, bounces = BOUNCES, terminal = 'probes' }: { regions: Record<string, readonly number[]>; width?: number; passes?: number; bounces?: number; terminal?: ProbeTerminal },
): Promise<ProbeCheck> {
  const started = performance.now()
  const size = sizeOf(camera, width)
  const { Loop, abs: absN, cos, cross, sin, sqrt, uint, uvec2: uv2 } = tsl as unknown as Record<string, Op>
  const shading = hitShading(handle.reflect, handle.tables, scene)
  shading.update()
  const fill = float(AMBIENT_FILL)
  const none = () => vec3(0)
  /** The irradiance at a point from the probes as the composite takes it, toward V: (rgb, coverage). */
  const fromProbes = (P: TSLNode, nGeom: TSLNode, n: TSLNode, V: TSLNode) => {
    const { pre, coverage } = probeIrradiance(volume.nodes, P, nGeom, n, V)
    return { E: pre.add(shading.environmentIrradiance(n).mul(float(1).sub(coverage))), pre, coverage }
  }
  const pixelKey = () => {
    const xy = uv2(screenUV.mul(vec2(size.width, size.height)))
    return xy.x.add(xy.y.mul(uint(size.width)))
  }
  /** A cosine-weighted direction about n from a hash (Duff et al. 2017's basis). */
  const cosineAbout = (n: TSLNode, h: TSLNode) => {
    const u1 = unit(pcg(h.bitXor(uint(0x68e31da4)))).toVar()
    const u2 = unit(pcg(h.bitXor(uint(0xb5297a4d)))).toVar()
    const sz = select(n.z.lessThan(0), float(-1), float(1))
    const a = float(-1).div(sz.add(n.z))
    const t = vec3(float(1).add(sz.mul(n.x).mul(n.x).mul(a)), sz.mul(n.x).mul(n.y).mul(a), sz.mul(n.x).negate())
    const b = cross(n, t)
    const r = sqrt(u1)
    const phi = u2.mul(2 * Math.PI)
    return normalize(t.mul(r.mul(cos(phi))).add(b.mul(r.mul(sin(phi)))).add(n.mul(sqrt(absN(float(1).sub(u1))))))
  }
  const lum = (v: TSLNode) => luminance(v)
  // (drawn, environment, coverage, the probes' pre-multiplied), the luminances; coverage −1 where nothing is hit.
  const surface = rayPass(camera, size, (eye, dir) => {
    const first = shading.bounce(eye, dir, uint(0), none, fill)
    const toward = dir.negate().toVar()
    const out = vec4(0, 0, -1, 0).toVar()
    If(first.front.greaterThan(0.5), () => {
      const p = fromProbes(first.P, first.nGeom, first.n, toward)
      out.assign(vec4(lum(p.E), lum(shading.environmentIrradiance(first.n)), p.coverage, lum(p.pre)))
    })
    return out
  })
  // Drawn indirect irradiance RGB + coverage (same point as surface, for color-bleed RGB channel bias).
  const surfaceRgb = rayPass(camera, size, (eye, dir) => {
    const first = shading.bounce(eye, dir, uint(0), none, fill)
    const toward = dir.negate().toVar()
    const out = vec4(0, 0, 0, -1).toVar()
    If(first.front.greaterThan(0.5), () => {
      const p = fromProbes(first.P, first.nGeom, first.n, toward)
      out.assign(vec4(p.E, p.coverage))
    })
    return out
  })
  const seed = uniform(0, 'uint')
  const reference = rayPass(camera, size, (eye, dir) => {
    const first = shading.bounce(eye, dir, uint(0), none, fill)
    const sum = vec3(0).toVar()
    If(first.front.greaterThan(0.5), () => {
      const key = pcg(pixelKey().bitXor(pcg(seed.add(uint(0x9e3779b9))))).toVar()
      // Loops, not unrolled: each hit's shading inlines every preset and the probes.
      Loop(PATHS, ({ i }: { i: TSLNode }) => {
        const path = pcg(key.add(uint(i).mul(uint(0x85ebca6b)))).toVar()
        const o = first.lifted.toVar()
        const d = cosineAbout(first.n, path).toVar()
        const through = vec3(1).toVar()
        const alive = float(1).toVar()
        Loop(bounces, ({ i: b }: { i: TSLNode }) => {
          If(alive.greaterThan(0.5), () => {
            const h = pcg(path.add(uint(b).add(1).mul(uint(0xc2b2ae35)))).toVar()
            const last = select(uint(b).equal(uint(bounces - 1)), float(1), float(0)).toVar()
            const toward = d.negate().toVar()
            // terminal === 'zero' zeroes ONLY the final indirect probe lookup while keeping sky misses, direct lights and emissive.
            const r = shading.bounce(
              o,
              d,
              h,
              terminal === 'zero' ? none : (P, nGeom, n) => fromProbes(P, nGeom, n, toward).E.mul(last),
              fill,
            )
            sum.addAssign(through.mul(r.L))
            // On from a shaded face that is not the last, toward a new cosine-weighted direction.
            // Continuation carries ORM s.ao to match hit.ts:bounce indirect accounting.
            alive.assign(r.front.mul(float(1).sub(last)))
            through.mulAssign(r.albedo.mul(r.ao))
            o.assign(r.lifted)
            d.assign(cosineAbout(r.n, pcg(h)))
          })
        })
      })
    })
    return vec4(sum, select(first.front.greaterThan(0.5), float(PATHS), float(0)))
  })
  const targets = [floatTarget(size, false), floatTarget(size, false), floatTarget(size, false)]
  const state = RendererUtils.resetRendererState(renderer, undefined as never)
  const n = size.width * size.height
  const sums = new Float64Array(n * 4)
  let pixels: Float32Array
  let pixelsRgb: Float32Array
  try {
    renderer.setRenderTarget(targets[0])
    surface.quad.render(renderer)
    pixels = await readBack(renderer, targets[0], size)
    renderer.setRenderTarget(targets[1])
    surfaceRgb.quad.render(renderer)
    pixelsRgb = await readBack(renderer, targets[1], size)
    for (let k = 0; k < passes; k++) {
      seed.value = k
      renderer.setRenderTarget(targets[2])
      reference.quad.render(renderer)
      const got = await readBack(renderer, targets[2], size)
      for (let i = 0; i < n * 4; i++) sums[i] += got[i]
    }
  } finally {
    RendererUtils.restoreRendererState(renderer, state)
    for (const d of [...targets, surface, surfaceRgb, reference]) d.dispose()
    shading.dispose()
  }
  const held = await volume.inspect()
  const levels = Array.from({ length: volume.allocated }, (_, l) => {
    let on = 0
    let age = 0
    for (let p = l * PROBES; p < (l + 1) * PROBES; p++) {
      if (held.offsets[4 * p + 3] > 0.5) on++
      age += held.ages[4 * p]
    }
    return { origin: held.origins[l], on, dataAge: age / PROBES }
  })
  const lumOf = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b
  const drawn: (number | null)[] = new Array(n).fill(null)
  const ref: (number | null)[] = new Array(n).fill(null)
  let difference = 0
  let total = 0
  for (let i = 0; i < n; i++) {
    if (pixels[4 * i + 2] < 0 || sums[4 * i + 3] <= 0) continue
    drawn[i] = pixels[4 * i]
    ref[i] = (Math.PI * lumOf(sums[4 * i], sums[4 * i + 1], sums[4 * i + 2])) / sums[4 * i + 3]
    difference += Math.abs(drawn[i]! - ref[i]!)
    total += ref[i]!
  }
  const out: Record<string, ProbeRegion> = {}
  for (const [name, [x0, y0, x1, y1]] of Object.entries(regions)) {
    const acc = { pixels: 0, drawn: 0, probes: 0, covered: 0, coverage: 0, environment: 0, reference: 0, probeRgb: [0, 0, 0], refRgb: [0, 0, 0] }
    for (let y = Math.floor(y0 * size.height); y < Math.floor(y1 * size.height); y++) {
      for (let x = Math.floor(x0 * size.width); x < Math.floor(x1 * size.width); x++) {
        const i = y * size.width + x
        if (drawn[i] === null) continue
        const c = pixels[4 * i + 2]
        acc.pixels++
        acc.drawn += drawn[i]!
        acc.environment += pixels[4 * i + 1]
        acc.coverage += c
        acc.reference += ref[i]!
        for (let ch = 0; ch < 3; ch++) {
          acc.probeRgb[ch] += pixelsRgb[4 * i + ch]
          acc.refRgb[ch] += (Math.PI * sums[4 * i + ch]) / sums[4 * i + 3]
        }
        if (c > 0) {
          acc.probes += pixels[4 * i + 3] / c
          acc.covered++
        }
      }
    }
    const m = Math.max(acc.pixels, 1)
    const probeRgb: [number, number, number] = [acc.probeRgb[0] / m, acc.probeRgb[1] / m, acc.probeRgb[2] / m]
    const refRgb: [number, number, number] = [acc.refRgb[0] / m, acc.refRgb[1] / m, acc.refRgb[2] / m]
    const probeLuma = acc.drawn / m
    const refLuma = acc.reference / m
    const deltaLuma = probeLuma - refLuma
    const rgbBias = [0, 1, 2].map((ch) => (probeRgb[ch] <= 1e-9 && refRgb[ch] <= 1e-9 ? 0 : probeRgb[ch] / Math.max(refRgb[ch], 1e-12) - 1)) as [number, number, number]
    out[name] = {
      pixels: acc.pixels,
      drawn: probeLuma,
      probes: acc.probes / Math.max(acc.covered, 1),
      coverage: acc.coverage / m,
      environment: acc.environment / m,
      reference: refLuma,
      error: acc.drawn / Math.max(acc.reference, 1e-12) - 1,
      probeRgb,
      refRgb,
      probeLuma,
      refLuma,
      deltaLuma,
      rgbBias,
    }
  }
  return { ...size, pathsPerPixel: passes * PATHS, bounces, terminal, ms: Math.round(performance.now() - started), probes: volume.stats, levels, regions: out, meanDifference: difference / Math.max(total, 1e-12), drawn, reference: ref }
}

// --- probeFP16Check (AC-Q2-1 real WebGPU RGBA16F atlas verification) ---------------------------------------------

export type ProbeFP16EncodingResult = {
  encoding: ProbeEncodingMode
  gamma: number
  bound: number
  maxConstRelErr: number
  maxRescale100RelErr: number
  maxRescaleRoundTripRelErr: number
  maxFp32HistoryRelErr: number
  zeroExact: boolean
  zeroNonFinite: number
  zeroVecProbeEqPFinite: boolean
  zeroVecProbeEqBiasedFinite: boolean
  zeroVecMaxRelErr: number
  pass: boolean
}

export type ProbeFP16DepthResult = {
  samples: number
  nonFinite: number
  minVariance: number
  maxVariance: number
  maxOutOfBandCheb: number
  occludedLookupFinite: boolean
  occludedLookupCoverage: number
  pass: boolean
}

export type ProbeFP16UpdateResult = {
  maxConstRelErr: number
  bound: number
  zeroExact: boolean
  zeroNonFinite: number
  depthSamples: number
  depthNonFinite: number
  depthMinVariance: number
  depthMaxVariance: number
  depthMaxOutOfBandCheb: number
  occludedLookupFinite: boolean
  occludedLookupCoverage: number
  pass: boolean
}

export type ProbeFP16Check = {
  preExposure: number
  sEnv: number
  encodings: ProbeFP16EncodingResult[]
  depth: ProbeFP16DepthResult
  updateKernel: ProbeFP16UpdateResult
  pass: boolean
}

/**
 * AC-Q2-1 real WebGPU RGBA16F verification on the locked production encoding (PROBE_ENCODING, PROBE_GAMMA):
 *  1. Constant radiance field across interior + 1px octahedral borders & corners via real rescaleKernel + probeIrradiance
 *     (within binary16 bound <= gamma * 2^-10, exact 0 -> 0 with zero NaN);
 *  2. Non-unit preExposure (!= 1) rescaleKernel x100 / x0.01 round-trip preserving linear FP32 history and decoded atlas lookup;
 *  3. Single-distance normalized depth moment quantization band [0, 5e-4] and out-of-band occlusion (dNorm = u0 + 0.2);
 *  4. Real production updateKernel write path (rays -> FP32 history -> encoded RGBA16F irradiance & normalized depth atlases with 1px octahedral borders & corners);
 *  5. Zero-vector degeneration (probe == P and probe == biased) finite non-NaN lookup.
 */
export async function probeFP16Check(renderer: WebGPURenderer): Promise<ProbeFP16Check> {
  const { storageTexture, uint } = tsl as unknown as Record<string, Op>
  const gpu = gpuOf(renderer)
  const testPreExposure = 3.7
  const testSEnv = 1.4
  const toStored = testSEnv / testPreExposure
  const toExposedBase = testPreExposure / testSEnv
  const wantExposed: [number, number, number] = [0.45, 1.35, 3.2]
  const wantStored: [number, number, number] = [wantExposed[0] * toStored, wantExposed[1] * toStored, wantExposed[2] * toStored]

  const makeAtlas = (w: number, h: number, type: typeof HalfFloatType | typeof FloatType, filter: typeof LinearFilter | typeof NearestFilter) => {
    const t = new StorageTexture(w, h)
    t.type = type
    t.minFilter = t.magFilter = filter
    t.generateMipmaps = false
    return t
  }
  const atlases = {
    irradiance: makeAtlas(TILES * IRRADIANCE_TILE, TILES * IRRADIANCE_TILE, HalfFloatType, LinearFilter),
    depth: makeAtlas(TILES * DEPTH_TILE, TILES * DEPTH_TILE, HalfFloatType, LinearFilter),
    state: makeAtlas(TILES * 2, TILES, FloatType, NearestFilter),
  }
  const count = PROBES * RAYS
  const buffers = [
    instancedArray(count, 'vec4'), // rays
    instancedArray(PROBES * IRRADIANCE_TEXELS ** 2, 'vec4'), // irradiance (FP32 linear history)
    instancedArray(PROBES * DEPTH_TEXELS ** 2, 'vec2'), // depth
    instancedArray(PROBES, 'vec4'), // offsets
    instancedArray(PROBES, 'vec4'), // cells
    instancedArray(PROBES, 'vec4'), // ages
    instancedArray(PROBES, 'vec2'), // geometry
  ]
  const [rays, irradiance, depth, offsets, cells, ages, geometry] = buffers
  const nodes: ProbeNodes = {
    allocated: 1,
    rows: uniform(1),
    irradiance: texture(atlases.irradiance),
    depth: texture(atlases.depth),
    state: texture(atlases.state),
    origins: Array.from({ length: LEVELS_MAX }, () => uniform(new Vector4(0, 0, 0, 0))),
    levels: uniform(1, 'uint'),
    fadeLo: uniform(new Vector3(1, 1, 1)),
    fadeHi: uniform(new Vector3(1, 1, 1)),
    fadeIn: uniform(32),
    toExposed: uniform(toExposedBase),
  }
  const data: ProbeData = {
    nodes,
    rays,
    irradiance,
    depth,
    offsets,
    cells,
    ages,
    geometry,
    atlases,
    u: {
      due: Array.from({ length: LEVELS_MAX }, () => uniform(0, 'uint')),
      rotation: uniform(new Matrix3()),
      frame: uniform(0, 'uint'),
      A0: uniform(32),
      alphaMax: uniform(1),
      geometryCount: uniform(0),
      follow: uniform(0),
      editCount: uniform(0),
      relocationCount: uniform(0),
      editedMin: uniform(new Vector3(Infinity, Infinity, Infinity)),
      editedMax: uniform(new Vector3(-Infinity, -Infinity, -Infinity)),
      toStored: uniform(toStored),
      rescale: uniform(1),
      fill: uniform(AMBIENT_FILL),
    },
  }

  // Test directions covering interior, octahedral fold edges, and octahedral corners.
  const rawDirs: [number, number, number][] = [
    [0, 0, 1],
    [0, 0, -1],
    [1, 0, 0],
    [-1, 0, 0],
    [0, 1, 0],
    [0, -1, 0],
    [0.2, 0.3, 0.93],
    [-0.4, 0.5, 0.76],
    [0.707, 0.707, -0.02],
    [-0.707, 0.707, -0.02],
    [0.707, -0.707, -0.02],
    [-0.707, -0.707, -0.02],
    [0.01, 0.01, -0.9999],
    [-0.01, 0.01, -0.9999],
    [0.01, -0.01, -0.9999],
    [-0.01, -0.01, -0.9999],
  ]
  const unitDirs = rawDirs.map((d) => {
    const l = Math.hypot(d[0], d[1], d[2])
    return [d[0] / l, d[1] / l, d[2] / l] as [number, number, number]
  })
  const dirIn = instancedArray(new Float32Array(unitDirs.flatMap((d) => [...d, 0])), 'vec4')

  const s = spacingOf(0)
  // Cell (4, 8, 8) sits at [1.125, 2.125, 2.125]; slot < 8 along X holds wantStored, >= 8 holds exact 0.
  const checkSlot = probeSlot([4, 8, 8])
  const histOut = instancedArray(RAYS, 'vec4')
  const initState = Fn(() => {
    const stateOut = storageTexture(atlases.state).toWriteOnly()
    const slot = instanceIndex.toVar()
    const cell = cellNode(slot, vec3(0, 0, 0)).toVar()
    const texel = stateTexel(slot, uint(0)).toVar()
    textureStore(stateOut, uvec2(texel), vec4(0, 0, 0, 64))
    textureStore(stateOut, uvec2(texel.add(ivec2(1, 0))), vec4(cell, 0))
  })().compute(PROBES)

  const initIrr = Fn(() => {
    const slot = instanceIndex.div(uint(RAYS)).toVar()
    const isZeroHalf = slot.mod(uint(16)).greaterThanEqual(uint(8))
    const val = select(isZeroHalf, vec3(0, 0, 0), vec3(wantStored[0], wantStored[1], wantStored[2]))
    irradiance.element(instanceIndex).assign(vec4(val, 1))
  })().compute(count, [RAYS])

  const depthFillU = uniform(0.9)
  const depthSide = TILES * DEPTH_TILE
  const initDepthUniform = Fn(() => {
    const depthOut = storageTexture(atlases.depth).toWriteOnly()
    const x = instanceIndex.mod(uint(depthSide))
    const y = instanceIndex.div(uint(depthSide))
    const u = depthFillU
    textureStore(depthOut, uvec2(x, y), vec4(u, u.mul(u), 0, 1))
  })().compute(depthSide * depthSide)

  const readHist = Fn(() => {
    histOut.element(instanceIndex).assign(irradiance.element(uint(checkSlot * RAYS).add(instanceIndex)))
  })().compute(RAYS)

  // Depth quantization sub-check: 6 distinct single-distance u0 values written to slots 0..5 (interior + 1px borders).
  const u0List = [0.1, 0.25, 0.35, 0.5, 0.65, 0.85]
  const u0Buf = instancedArray(new Float32Array(u0List), 'float')
  const writeDepthSlots = Fn(() => {
    const depthOut = storageTexture(atlases.depth).toWriteOnly()
    const idx = instanceIndex.toVar()
    const perTile = uint(DEPTH_TILE * DEPTH_TILE)
    const slot = idx.div(perTile).toVar()
    const rem = idx.mod(perTile)
    const lx = rem.mod(uint(DEPTH_TILE))
    const ly = rem.div(uint(DEPTH_TILE))
    const baseCorner = tileCorner(slot, uint(0), DEPTH_TILE)
    const u = u0Buf.element(slot)
    textureStore(depthOut, uvec2(baseCorner.add(vec2(float(lx), float(ly)))), vec4(u, u.mul(u), 0, 1))
  })().compute(u0List.length * DEPTH_TILE * DEPTH_TILE)

  const depthSampleCount = u0List.length * unitDirs.length
  const depthCheckOut = instancedArray(depthSampleCount, 'vec4')
  const evalDepth = Fn(() => {
    const slot = instanceIndex.div(uint(unitDirs.length)).toVar()
    const di = instanceIndex.mod(uint(unitDirs.length)).toVar()
    const dir = dirIn.element(di).xyz.toVar()
    const u0 = u0Buf.element(slot).toVar()
    const e = octEncode(dir).mul(0.5).add(0.5)
    const uv = tileCorner(slot, uint(0), DEPTH_TILE).add(1).add(e.mul(DEPTH_TEXELS)).div(vec2(depthSide, depthSide))
    const m = texture(nodes.depth, uv).level(0).toVar()
    const variance = max(m.y.sub(m.x.mul(m.x)), 0).toVar()
    const dOut = u0.add(0.2).toVar()
    const chebOut = chebyshevVisibilityTSL(dOut, m)
    depthCheckOut.element(instanceIndex).assign(vec4(m.x, m.y, variance, chebOut))
  })().compute(depthSampleCount)

  const tempBuffers = [dirIn, histOut, u0Buf, depthCheckOut]
  const encodings: ProbeFP16EncodingResult[] = []

  try {
    await renderer.computeAsync([initState, initDepthUniform])

    {
      const bound = PROBE_GAMMA * 2 ** -10
      const cfgNodes: ProbeNodes = { ...nodes }
      const rescale = rescaleKernel(data, count)
      const numDirs = unitDirs.length
      // Queries: [0..numDirs-1] P_const, [numDirs..2*numDirs-1] P_zero, [2*numDirs] probe==P, [2*numDirs+1] probe==biased.
      const totalQueries = numDirs * 2 + 2
      const queryOut = instancedArray(totalQueries, 'vec4')
      const probeCenter = new Vector3((4 + 0.5) * s, (8 + 0.5) * s, (8 + 0.5) * s)
      const biasOffset = s * 0.5
      const evalLookup = Fn(() => {
        const i = instanceIndex.toVar()
        const P = vec3(1.0, 2.0, 2.0).toVar()
        const nGeom = vec3(0, 0, 1).toVar()
        const qDir = vec3(0, 0, 1).toVar()
        const V = vec3(0, 0, 1).toVar()
        If(i.lessThan(uint(numDirs)), () => {
          qDir.assign(dirIn.element(i).xyz)
        })
          .ElseIf(i.lessThan(uint(numDirs * 2)), () => {
            P.assign(vec3(3.0, 2.0, 2.0))
            qDir.assign(dirIn.element(i.sub(uint(numDirs))).xyz)
          })
          .ElseIf(i.equal(uint(numDirs * 2)), () => {
            // Zero-vector case 1: probe == P (toProbeLen === 0)
            P.assign(vec3(probeCenter.x, probeCenter.y, probeCenter.z))
          })
          .Else(() => {
            // Zero-vector case 2: probe == biased (distLen === 0)
            P.assign(vec3(probeCenter.x, probeCenter.y, probeCenter.z - biasOffset))
          })
        const { pre, coverage } = probeIrradiance(cfgNodes, P, nGeom, qDir, V)
        queryOut.element(i).assign(vec4(pre, coverage))
      })().compute(totalQueries)

      const measureLookup = async () => {
        await renderer.computeAsync(evalLookup)
        return new Float32Array(await renderer.getArrayBufferAsync((queryOut as { value: never }).value))
      }
      const relErrOf = (buf: Float32Array, start: number, len: number) => {
        let worst = 0
        for (let k = start; k < start + len; k++) {
          const cov = buf[4 * k + 3]
          if (!Number.isFinite(cov) || cov < 0.99) return Infinity
          for (let c = 0; c < 3; c++) {
            const v = buf[4 * k + c] / cov
            if (!Number.isFinite(v)) return Infinity
            worst = Math.max(worst, Math.abs(v - wantExposed[c]) / wantExposed[c])
          }
        }
        return worst
      }

      try {
        // 1. Initialize linear FP32 history and populate RGBA16F irradiance atlas via real rescaleKernel(1.0).
        ;(data.u.rescale as { value: number }).value = 1
        ;(nodes.toExposed as { value: number }).value = toExposedBase
        await renderer.computeAsync([initIrr, rescale])
        const q1 = await measureLookup()
        const maxConstRelErr = relErrOf(q1, 0, numDirs)
        let zeroExact = true
        let zeroNonFinite = 0
        for (let k = numDirs; k < numDirs * 2; k++) {
          for (let c = 0; c < 4; c++) {
            const v = q1[4 * k + c]
            if (!Number.isFinite(v)) zeroNonFinite++
            if (c < 3 && v !== 0) zeroExact = false
          }
        }
        const z1Idx = numDirs * 2
        const z2Idx = numDirs * 2 + 1
        const zeroVecProbeEqPFinite = [0, 1, 2, 3].every((c) => Number.isFinite(q1[4 * z1Idx + c])) && q1[4 * z1Idx + 3] > 0.99
        const zeroVecProbeEqBiasedFinite = [0, 1, 2, 3].every((c) => Number.isFinite(q1[4 * z2Idx + c])) && q1[4 * z2Idx + 3] > 0.99
        const zeroVecMaxRelErr = relErrOf(q1, z1Idx, 2)

        // 2. Non-unit preExposure rescaleKernel x100 step.
        ;(data.u.rescale as { value: number }).value = 100
        ;(nodes.toExposed as { value: number }).value = toExposedBase / 100
        await renderer.computeAsync([rescale, readHist])
        const h100 = new Float32Array(await renderer.getArrayBufferAsync((histOut as { value: never }).value))
        let maxFp32HistoryRelErr = 0
        for (let t = 0; t < RAYS; t++) {
          for (let c = 0; c < 3; c++) {
            const want = wantStored[c] * 100
            maxFp32HistoryRelErr = Math.max(maxFp32HistoryRelErr, Math.abs(h100[4 * t + c] - want) / want)
          }
        }
        const q100 = await measureLookup()
        const maxRescale100RelErr = relErrOf(q100, 0, numDirs)
        for (let k = numDirs; k < numDirs * 2; k++) {
          for (let c = 0; c < 3; c++) {
            const v = q100[4 * k + c]
            if (!Number.isFinite(v)) zeroNonFinite++
            if (v !== 0) zeroExact = false
          }
        }

        // 3. rescaleKernel x0.01 round-trip back to original scale.
        ;(data.u.rescale as { value: number }).value = 0.01
        ;(nodes.toExposed as { value: number }).value = toExposedBase
        await renderer.computeAsync([rescale, readHist])
        const hBack = new Float32Array(await renderer.getArrayBufferAsync((histOut as { value: never }).value))
        for (let t = 0; t < RAYS; t++) {
          for (let c = 0; c < 3; c++) {
            maxFp32HistoryRelErr = Math.max(maxFp32HistoryRelErr, Math.abs(hBack[4 * t + c] - wantStored[c]) / wantStored[c])
          }
        }
        const qBack = await measureLookup()
        const maxRescaleRoundTripRelErr = relErrOf(qBack, 0, numDirs)
        for (let k = numDirs; k < numDirs * 2; k++) {
          for (let c = 0; c < 3; c++) {
            const v = qBack[4 * k + c]
            if (!Number.isFinite(v)) zeroNonFinite++
            if (v !== 0) zeroExact = false
          }
        }

        const pass =
          maxConstRelErr <= bound &&
          maxRescale100RelErr <= bound &&
          maxRescaleRoundTripRelErr <= bound &&
          maxFp32HistoryRelErr < 1e-5 &&
          zeroExact &&
          zeroNonFinite === 0 &&
          zeroVecProbeEqPFinite &&
          zeroVecProbeEqBiasedFinite &&
          zeroVecMaxRelErr <= bound

        encodings.push({
          encoding: PROBE_ENCODING,
          gamma: PROBE_GAMMA,
          bound,
          maxConstRelErr,
          maxRescale100RelErr,
          maxRescaleRoundTripRelErr,
          maxFp32HistoryRelErr,
          zeroExact,
          zeroNonFinite,
          zeroVecProbeEqPFinite,
          zeroVecProbeEqBiasedFinite,
          zeroVecMaxRelErr,
          pass,
        })
      } finally {
        rescale.dispose()
        evalLookup.dispose()
        gpu.release((queryOut as { value: object }).value)
      }
    }

    // 4. Single-distance depth moment quantization band [0, 5e-4] & out-of-band occlusion (dNorm = u0 + 0.2).
    await renderer.computeAsync([writeDepthSlots, evalDepth])
    const dArr = new Float32Array(await renderer.getArrayBufferAsync((depthCheckOut as { value: never }).value))
    let depthNonFinite = 0
    let minVariance = Infinity
    let maxVariance = 0
    let maxOutOfBandCheb = 0
    for (let i = 0; i < depthSampleCount; i++) {
      const mx = dArr[4 * i]
      const my = dArr[4 * i + 1]
      const v = dArr[4 * i + 2]
      const cheb = dArr[4 * i + 3]
      if (![mx, my, v, cheb].every(Number.isFinite)) {
        depthNonFinite++
        continue
      }
      minVariance = Math.min(minVariance, v)
      maxVariance = Math.max(maxVariance, v)
      maxOutOfBandCheb = Math.max(maxOutOfBandCheb, cheb)
    }

    // Real probeIrradiance lookup under out-of-band occlusion (u0 = 0.15 < actual dNorm ~ 0.33..0.67).
    const occludedNodes: ProbeNodes = { ...nodes }
    ;(depthFillU as { value: number }).value = 0.15
    const occludedOut = instancedArray(1, 'vec4')
    const evalOccluded = Fn(() => {
      // Point halfway between 8 probes in cell (4, 8, 8): distLen = sqrt(3)/2 * s ~ 0.2165 m, farthest = s * PROBE_MAX_DISTANCE_FACTOR => dNorm = 1/3 ~ 0.333 ~ u0 + 0.183.
      const center = (4.5 + 0.5) * s
      const pZ = (8.5 + 0.5) * s - s * 0.5
      const { pre, coverage } = probeIrradiance(occludedNodes, vec3(center, center + 1.0, pZ), vec3(0, 0, 1), vec3(0, 0, 1), vec3(0, 0, 1))
      occludedOut.element(uint(0)).assign(vec4(pre, coverage))
    })().compute(1)
    let occludedLookupFinite = false
    let occludedLookupCoverage = 0
    try {
      await renderer.computeAsync([initDepthUniform, evalOccluded])
      const occ = new Float32Array(await renderer.getArrayBufferAsync((occludedOut as { value: never }).value))
      occludedLookupFinite = [0, 1, 2, 3].every((c) => Number.isFinite(occ[c]))
      occludedLookupCoverage = occ[3]
    } finally {
      evalOccluded.dispose()
      gpu.release((occludedOut as { value: object }).value)
    }

    // Reference check using PROBE_MAX_DISTANCE_FACTOR sanity (ensures shared factor matches cascade.ts).
    const factorOk = Math.abs(PROBE_MAX_DISTANCE_FACTOR - 1.5 * Math.sqrt(3)) < 1e-12
    const depthResult: ProbeFP16DepthResult = {
      samples: depthSampleCount,
      nonFinite: depthNonFinite,
      minVariance,
      maxVariance,
      maxOutOfBandCheb,
      occludedLookupFinite,
      occludedLookupCoverage,
      pass: factorOk && depthNonFinite === 0 && minVariance >= 0 && maxVariance <= 5e-4 && maxOutOfBandCheb < 0.02 && occludedLookupFinite,
    }

    // 5. Real production updateKernel FP16 write-path check (constant radiance + single signed distance -> interior, 1px borders & corners).
    const updateBound = PROBE_GAMMA * 2 ** -10
    const updateRayModeU = uniform(0) // 0 = u0List on slots 0..5 & 0.85 elsewhere; 1 = uniform occluded 0.15
    const farthestMeters = s * PROBE_MAX_DISTANCE_FACTOR
    const initUpdateProbes = Fn(() => {
      const slot = instanceIndex.toVar()
      const cell = cellNode(slot, vec3(0, 0, 0)).toVar()
      offsets.element(slot).assign(vec4(0, 0, 0, 1))
      cells.element(slot).assign(vec4(cell, 0))
      ages.element(slot).assign(vec4(64, 64, RELOCATION_UPDATES + 1, 0))
      geometry.element(slot).assign(vec2(0, 64))
    })().compute(PROBES)
    const initUpdateRays = Fn(() => {
      const slot = instanceIndex.div(uint(RAYS)).toVar()
      const lane = instanceIndex.mod(uint(RAYS)).toVar()
      const isZeroHalf = slot.mod(uint(16)).greaterThanEqual(uint(8))
      const rad = select(isZeroHalf, vec3(0, 0, 0), vec3(wantStored[0] / Math.PI, wantStored[1] / Math.PI, wantStored[2] / Math.PI))
      const safeSlot = min(slot, uint(u0List.length - 1))
      const slotU = select(slot.lessThan(uint(u0List.length)), u0Buf.element(safeSlot), float(0.85))
      const u = select(updateRayModeU.greaterThan(0.5), float(0.15), slotU).toVar()
      // Mix 8 negative-signed non-enclosed rays (< 25% threshold) with 56 positive rays so both sign branches execute at exact distance u.
      const signedDist = select(lane.lessThan(uint(8)), u.mul(farthestMeters).negate(), u.mul(farthestMeters))
      rays.element(instanceIndex).assign(vec4(rad, signedDist))
    })().compute(count, [RAYS])
    const updateK = updateKernel(data, count)
    const updateNodes: ProbeNodes = { ...nodes }
    const numDirsUpd = unitDirs.length
    const updQueryOut = instancedArray(numDirsUpd * 2, 'vec4')
    const evalUpdateLookup = Fn(() => {
      const i = instanceIndex.toVar()
      const P = vec3(1.0, 2.0, 2.0).toVar()
      const qDir = vec3(0, 0, 1).toVar()
      If(i.lessThan(uint(numDirsUpd)), () => {
        qDir.assign(dirIn.element(i).xyz)
      }).Else(() => {
        P.assign(vec3(3.0, 2.0, 2.0))
        qDir.assign(dirIn.element(i.sub(uint(numDirsUpd))).xyz)
      })
      const { pre, coverage } = probeIrradiance(updateNodes, P, vec3(0, 0, 1), qDir, vec3(0, 0, 1))
      updQueryOut.element(i).assign(vec4(pre, coverage))
    })().compute(numDirsUpd * 2)
    const updOccNodes: ProbeNodes = { ...nodes }
    const updOccOut = instancedArray(1, 'vec4')
    const evalUpdateOccluded = Fn(() => {
      const center = (4.5 + 0.5) * s
      const pZ = (8.5 + 0.5) * s - s * 0.5
      const { pre, coverage } = probeIrradiance(updOccNodes, vec3(center, center + 1.0, pZ), vec3(0, 0, 1), vec3(0, 0, 1), vec3(0, 0, 1))
      updOccOut.element(uint(0)).assign(vec4(pre, coverage))
    })().compute(1)

    let updateResult: ProbeFP16UpdateResult
    try {
      // Force alpha = 0 & depthAlpha = 0 while keeping dataAge >= fadeIn (64 -> 65) and relocationAge > RELOCATION_UPDATES.
      ;(data.u.A0 as { value: number }).value = 64
      ;(data.u.alphaMax as { value: number }).value = 0
      ;(nodes.toExposed as { value: number }).value = toExposedBase
      ;(updateRayModeU as { value: number }).value = 0
      await renderer.computeAsync([initUpdateProbes, initUpdateRays, updateK, evalUpdateLookup, evalDepth])
      const uq = new Float32Array(await renderer.getArrayBufferAsync((updQueryOut as { value: never }).value))
      let updMaxConstRelErr = 0
      for (let k = 0; k < numDirsUpd; k++) {
        const cov = uq[4 * k + 3]
        if (!Number.isFinite(cov) || cov < 0.99) {
          updMaxConstRelErr = Infinity
          break
        }
        for (let c = 0; c < 3; c++) {
          const v = uq[4 * k + c] / cov
          updMaxConstRelErr = Number.isFinite(v) ? Math.max(updMaxConstRelErr, Math.abs(v - wantExposed[c]) / wantExposed[c]) : Infinity
        }
      }
      let updZeroExact = true
      let updZeroNonFinite = 0
      for (let k = numDirsUpd; k < numDirsUpd * 2; k++) {
        for (let c = 0; c < 4; c++) {
          const v = uq[4 * k + c]
          if (!Number.isFinite(v)) updZeroNonFinite++
          if (c < 3 && v !== 0) updZeroExact = false
        }
      }
      const udArr = new Float32Array(await renderer.getArrayBufferAsync((depthCheckOut as { value: never }).value))
      let updDepthNonFinite = 0
      let updDepthMinVar = Infinity
      let updDepthMaxVar = 0
      let updDepthMaxCheb = 0
      for (let i = 0; i < depthSampleCount; i++) {
        const mx = udArr[4 * i]
        const my = udArr[4 * i + 1]
        const v = udArr[4 * i + 2]
        const cheb = udArr[4 * i + 3]
        if (![mx, my, v, cheb].every(Number.isFinite)) {
          updDepthNonFinite++
          continue
        }
        updDepthMinVar = Math.min(updDepthMinVar, v)
        updDepthMaxVar = Math.max(updDepthMaxVar, v)
        updDepthMaxCheb = Math.max(updDepthMaxCheb, cheb)
      }
      ;(updateRayModeU as { value: number }).value = 1
      await renderer.computeAsync([initUpdateProbes, initUpdateRays, updateK, evalUpdateOccluded])
      const uOcc = new Float32Array(await renderer.getArrayBufferAsync((updOccOut as { value: never }).value))
      const updOccFinite = [0, 1, 2, 3].every((c) => Number.isFinite(uOcc[c]))
      const updOccCoverage = uOcc[3]

      updateResult = {
        maxConstRelErr: updMaxConstRelErr,
        bound: updateBound,
        zeroExact: updZeroExact,
        zeroNonFinite: updZeroNonFinite,
        depthSamples: depthSampleCount,
        depthNonFinite: updDepthNonFinite,
        depthMinVariance: updDepthMinVar,
        depthMaxVariance: updDepthMaxVar,
        depthMaxOutOfBandCheb: updDepthMaxCheb,
        occludedLookupFinite: updOccFinite,
        occludedLookupCoverage: updOccCoverage,
        pass:
          updMaxConstRelErr <= updateBound &&
          updZeroExact &&
          updZeroNonFinite === 0 &&
          updDepthNonFinite === 0 &&
          updDepthMinVar >= 0 &&
          updDepthMaxVar <= 5e-4 &&
          updDepthMaxCheb < 0.02 &&
          updOccFinite,
      }
    } finally {
      for (const c of [initUpdateProbes, initUpdateRays, updateK, evalUpdateLookup, evalUpdateOccluded]) c.dispose()
      gpu.release((updQueryOut as { value: object }).value)
      gpu.release((updOccOut as { value: object }).value)
    }

    return {
      preExposure: testPreExposure,
      sEnv: testSEnv,
      encodings,
      depth: depthResult,
      updateKernel: updateResult,
      pass: encodings.every((e) => e.pass) && depthResult.pass && updateResult.pass,
    }
  } finally {
    for (const c of [initState, initIrr, initDepthUniform, readHist, writeDepthSlots, evalDepth]) c.dispose()
    for (const b of [...buffers, ...tempBuffers]) gpu.release((b as { value: object }).value)
    for (const t of Object.values(atlases)) t.dispose()
  }
}
