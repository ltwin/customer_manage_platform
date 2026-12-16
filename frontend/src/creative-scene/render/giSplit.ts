import { Color, DataTexture, NearestFilter, NoColorSpace, RGBAFormat, UnsignedByteType, Vector3, type Camera, type DirectionalLight, type Fog, type Light, type Object3D, type Scene, type Texture } from 'three'
import { clamp, context, diffuseColor, float, floor, Fn, ivec2, length, luminance, max, metalness, mix, normalView, positionViewDirection, positionWorld, property, renderGroup, roughness, screenCoordinate, select, sheen, sheenRoughness, specularColor, specularF90, texture, uniform, vec3, vec4 } from 'three/tsl'
import { PassNode, PhysicalLightingModel, type NodeBuilder, type TextureNode } from 'three/webgpu'
import type { TSLNode } from '../materials/patterns.ts'
import { transparentContext, type PassContext } from './passContext.ts'
import { shadowSlotIndex, type ShadowMaskNode } from './traced/shadowMask.ts'
import { towardSun, volumesCast, volumeShadow } from './volumes/shadow.ts'

// The real-time GI's lighting pass takes the materials' indirect light apart
// (R2 design「合成」): the AO is to shade only the indirect light, and the
// screen-space reflections to take the place of the materials' own
// environment reflection. three's examples multiply the AO over the whole
// picture, or rewrite PhysicalLightingModel.indirectSpecular for every
// material in every pass; here the materials' lighting is left whole and the
// indirect light copied out, in the one pass whose context says so.
//
// three has no public way to do this: indirect() and the reflectedLight it
// adds to are touched here only, and a unit test keeps them in sight.
//  - Built without the mark (the workbench, thumbnails, previews), a
//    material compiles to exactly what it did before.
//  - A render object's cache key holds the renderer's context, so the same
//    material in the lighting pass is a pipeline of its own. The context is
//    one per renderer context (splitContext), not one per pass as
//    PassNode.contextNode would make it: with a pipeline built per picture,
//    every export would otherwise leave a set of render objects behind.
//  - Transparent and transmissive materials are not taken apart, as three's
//    builtinAOContext leaves them: they write nothing (alpha 0), and with the
//    material's blending the outputs keep what is behind them.
//  - The indirect diffuse light's alpha is c, the share of the light falling
//    on the surface that its diffuse layer reflects (S2 design「合成」): the
//    world-space layer's composite puts the probes' light through it, and
//    takes the scene's ambient light out of the material's by it.

/** The context mark: set on the lighting pass's contextNode. */
const mark = 'giSplit'

/** The indirect diffuse light; alpha c (diffuseShare), above 0 where a material was taken apart. */
export const giAmbient = property('vec4', 'GIAmbient', vec4(0))
/**
 * The indirect specular light (the environment's reflection). Alpha holds
 * `specResponseScale`: the ratio of the material's real indirect specular
 * multiscattering response (including ior, specularIntensity, specularColor,
 * iridescence, metalness, sheenEnergyComp, and material specular AO) to the
 * default two-path dielectric (`f0 = 0.04`) + metallic (`f0 = albedo`) mixed by
 * `metalness` (`f90 = 1`) reference used by realtimeGI.ts rough glossy probe
 * fallback (0 for unsplit/glass/zero-specular).
 */
export const giEnvSpec = property('vec4', 'GIEnvSpec', vec4(0))
/** The base colour and metalness, for the GI's albedo and the reflections' Fresnel. */
export const giBase = property('vec4', 'GIBase', vec4(0))

const contexts = new WeakMap<PassContext, { version: number; context: PassContext }>()

/** The renderer's context with the mark: the same node for as long as the renderer's is unchanged. */
export function splitContext(base: PassContext): PassContext {
  let made = contexts.get(base)
  if (!made || made.version !== base.version) {
    made = { version: base.version, context: context({ ...base.getFlowContextData(), [mark]: true }) as PassContext }
    contexts.set(base, made)
  }
  return made.context
}

/**
 * The real-time GI's lighting pass: draws with the materials taken apart, and
 * without the scene's fog (linear, objects/Lighting.tsx). Fogged here, the
 * picture would have the fog where the composite takes the indirect light
 * out, and none on the GI, reflections and contact shadows it puts in: the
 * composite lays the fog over it all (realtimeGI.ts), from these uniforms.
 * Inherited PassNode.transparent stays true so alpha_mode: blend queues keep drawing.
 */
export class GILightingPass extends PassNode {
  readonly fog = { on: uniform(0), color: uniform(new Color()), near: uniform(0), far: uniform(1) }
  readonly transparentBackground: boolean

  constructor(
    scope: ConstructorParameters<typeof PassNode>[0],
    scene: Scene,
    camera: Camera,
    options?: ConstructorParameters<typeof PassNode>[3],
    transparentBackground = false,
  ) {
    super(scope, scene, camera, options)
    this.transparentBackground = transparentBackground
  }

  contextFor(base: PassContext): PassContext {
    const split = splitContext(base)
    return this.transparentBackground ? transparentContext(split) : split
  }

  updateBefore(frame: Parameters<PassNode['updateBefore']>[0]) {
    const renderer = frame.renderer!
    const scene = this.scene as Scene
    const base = renderer.contextNode
    const fog = scene.fog as Fog | null
    // Another kind of fog (none the editor makes) stays the materials'.
    const linear = fog?.isFog === true
    this.fog.on.value = linear ? 1 : 0
    if (linear) {
      this.fog.color.value.copy(fog.color)
      this.fog.near.value = fog.near
      this.fog.far.value = fog.far
      scene.fog = null
    }
    const prevBackground = scene.background
    const prevClearAlpha = renderer.getClearAlpha()
    const prevClearColor = this.transparentBackground ? renderer.getClearColor(new Color()) : null
    if (this.transparentBackground) {
      scene.background = null
      renderer.setClearColor(0x000000, 0)
    }
    renderer.contextNode = this.contextFor(base as PassContext)
    try {
      return super.updateBefore(frame)
    } finally {
      if (this.transparentBackground) {
        scene.background = prevBackground
        renderer.setClearColor(prevClearColor!, prevClearAlpha)
      }
      renderer.contextNode = base
      scene.fog = fog
    }
  }
}

/** Shared 1×1 white pixel bytes (linear RGBA8Unorm = 1.0 visibility). */
const WHITE_MASK_PIXEL = new Uint8Array([255, 255, 255, 255])

function createWhiteMaskPlaceholder(name: string): DataTexture {
  const tex = new DataTexture(WHITE_MASK_PIXEL, 1, 1, RGBAFormat, UnsignedByteType)
  tex.name = name
  tex.colorSpace = NoColorSpace
  tex.minFilter = NearestFilter
  tex.magFilter = NearestFilter
  tex.generateMipmaps = false
  tex.needsUpdate = true
  return tex
}

/**
 * Renderer-scoped stable texture-node binding for traced shadow masks (Q4 design §4.1):
 * holds TWO distinct-UUID 1×1 white placeholder DataTextures so Three r186
 * `TextureNode.getUniformHash()` (which hashes `this.value.uuid`) never aliases
 * `mask0` and `mask1` into one uniform slot when compiling 5+ light materials.
 */
export type TracedShadowBinding = {
  readonly placeholder0: DataTexture
  readonly placeholder1: DataTexture
  readonly mask0: TextureNode
  readonly mask1: TextureNode
  /** Points mask0/mask1 at the active frame's mask textures (or back to placeholders if null). */
  bind(textures: readonly Texture[] | null): void
  /** Resets mask0/mask1 back to their independent placeholders (prevents dangling RT refs). */
  reset(): void
  /** Disposes both placeholders and detaches from the renderer cache. */
  dispose(): void
}

const tracedShadowBindings = new WeakMap<object, TracedShadowBinding>()

/** Returns the stable per-renderer traced shadow mask binding (creating it once per renderer). */
export function tracedShadowBindingFor(renderer: object): TracedShadowBinding {
  let binding = tracedShadowBindings.get(renderer)
  if (!binding) {
    const placeholder0 = createWhiteMaskPlaceholder('tracedShadowPlaceholder0')
    const placeholder1 = createWhiteMaskPlaceholder('tracedShadowPlaceholder1')
    const mask0 = texture(placeholder0) as unknown as TextureNode
    const mask1 = texture(placeholder1) as unknown as TextureNode
    const reset = () => {
      mask0.value = placeholder0
      mask1.value = placeholder1
    }
    binding = {
      placeholder0,
      placeholder1,
      mask0,
      mask1,
      bind(textures) {
        mask0.value = textures?.[0] ?? placeholder0
        mask1.value = textures?.[1] ?? placeholder1
      },
      reset,
      dispose() {
        reset()
        placeholder0.dispose()
        placeholder1.dispose()
        tracedShadowBindings.delete(renderer)
      },
    }
    tracedShadowBindings.set(renderer, binding)
  }
  return binding
}

type AnalyticLightNodeLike = {
  light: Light
  baseColorNode: TSLNode
  shadowColorNode: TSLNode
}

const volumeLightUniforms = new WeakMap<Light, TSLNode>()

/** Shared per-light renderGroup direction/position uniform so opaque materials share one BindGroup (W5). */
export function volumeLightUniformFor(light: Light): TSLNode {
  let node = volumeLightUniforms.get(light)
  if (node) return node
  if ((light as DirectionalLight).isDirectionalLight) {
    const dirLight = light as DirectionalLight
    const toward = new Vector3(0, 1, 0)
    const tmp = new Vector3()
    node = (uniform(toward).setGroup(renderGroup) as unknown as TSLNode & { onRenderUpdate(fn: () => void): TSLNode }).onRenderUpdate(() => {
      dirLight.getWorldPosition(toward)
      dirLight.target.getWorldPosition(tmp)
      toward.sub(tmp)
      if (toward.lengthSq() > 1e-12) toward.normalize()
      else toward.set(0, 1, 0)
    })
  } else {
    const at = new Vector3()
    node = (uniform(at).setGroup(renderGroup) as unknown as TSLNode & { onRenderUpdate(fn: () => void): TSLNode }).onRenderUpdate(() => {
      light.getWorldPosition(at)
    })
  }
  volumeLightUniforms.set(light, node)
  return node
}

/** Multiplies scalar traced visibility by W5 RGB volume transmittance along the light ray (0 extra textures). */
function applyVolumeTransmittance(vis: TSLNode, light: Light): TSLNode {
  if ((light as DirectionalLight).isDirectionalLight) {
    return towardSun(vis, volumeLightUniformFor(light))
  }
  const posUniform = volumeLightUniformFor(light)
  const p = positionWorld as unknown as TSLNode
  const to = posUniform.sub(p)
  const dist = length(to)
  return (vec3(vis) as unknown as TSLNode).mul(volumeShadow(p, to.div(max(dist, float(1e-6)) as unknown as TSLNode), dist as unknown as TSLNode))
}

const tracedShadowContexts = new WeakMap<TracedShadowBinding, WeakMap<PassContext, { version: number; context: PassContext }>>()

/**
 * Derives and caches the traced-shadow `PassContext` per `(binding, base)` so repeated
 * multi-shot exports reuse the exact same context identity (zero extra material recompiles
 * and zero RenderObject leaks).
 */
export function tracedShadowContext(base: PassContext, binding: TracedShadowBinding): PassContext {
  let byBase = tracedShadowContexts.get(binding)
  if (!byBase) {
    byBase = new WeakMap()
    tracedShadowContexts.set(binding, byBase)
  }
  let made = byBase.get(base)
  if (!made || made.version !== base.version) {
    const getShadow = (lightNode: AnalyticLightNodeLike, builder: NodeBuilder): TSLNode => {
      const mat = (builder as unknown as { material?: { transparent?: boolean; transmission?: number } }).material
      if (mat?.transparent || (mat?.transmission ?? 0) > 0) return lightNode.shadowColorNode
      const lights = (builder as unknown as { lightsNode?: { getLights(): Object3D[] } | null }).lightsNode?.getLights() ?? []
      const slot = shadowSlotIndex(lights, lightNode.light)
      if (slot < 0) return lightNode.shadowColorNode
      // Three r186 AnalyticLightNode.setupShadow eagerly wraps `colorNode.mul(shadowNode)` into a
      // VarIntent pushed onto `builder.stack.nodes` before invoking `context.getShadow`. Remove that
      // unused entry so LightsNode.analyze does not register redundant ShadowNode updateBefore passes
      // on opaque materials (glass and 9th+ lights still return `lightNode.shadowColorNode` above).
      const stackNodes = (builder as unknown as { stack?: { nodes?: unknown[] } | null }).stack?.nodes
      if (stackNodes) {
        const unusedIdx = stackNodes.lastIndexOf(lightNode.shadowColorNode)
        if (unusedIdx >= 0) stackNodes.splice(unusedIdx, 1)
      }
      // Lazy-bind only the mask carrying this slot so 1..4 light scenes never bind mask1.
      const clampOp = clamp as unknown as (...args: TSLNode[]) => TSLNode
      const ivec2Op = ivec2 as unknown as (...args: TSLNode[]) => TSLNode
      const floorOp = floor as unknown as (...args: TSLNode[]) => TSLNode
      const texNode = (slot < 4 ? binding.mask0 : binding.mask1) as unknown as TSLNode
      const sizeI = ivec2Op(texNode.size()).toConst()
      const zero2 = ivec2Op(0 as unknown as TSLNode)
      const one2 = ivec2Op(1 as unknown as TSLNode)
      const maxC = sizeI.sub(one2).max(zero2).toConst()
      const coord = clampOp(ivec2Op(floorOp((screenCoordinate as unknown as TSLNode).xy)), zero2, maxC).toConst()
      const maskVec = texNode.load(coord)
      const ch = slot % 4
      // One ray per light per sample. The mask encodes a bit (0 or 255),
      // even for area lights. Decode it before applying continuous volume
      // transmittance. Soft penumbrae come from accumulation across samples.
      const bit = ch === 0 ? maskVec.r : ch === 1 ? maskVec.g : ch === 2 ? maskVec.b : maskVec.a
      const vis: TSLNode = bit.round()
      const factor: TSLNode = volumesCast(builder) ? applyVolumeTransmittance(vis, lightNode.light) : vis
      return lightNode.baseColorNode.mul(factor)
    }
    made = {
      version: base.version,
      context: context({ ...base.getFlowContextData(), tracedShadowMask: true, getShadow }) as PassContext,
    }
    byBase.set(base, made)
  }
  return made.context
}

/**
 * Real-time GI lighting pass backed by per-pixel ray-traced shadow masks (Q4 design §4.1–4.2):
 * inherits GILightingPass (preserving giSplit, fog removal, transparentBackground, and asItsPass),
 * registers `shadowMask` before `super.setup` for strict `prepass -> shadowMask -> lit` order,
 * and swaps renderer-scoped `binding.mask0/mask1` before rendering without recompiling materials.
 */
export class TracedShadowLightingPass extends GILightingPass {
  private readonly shadowMask: ShadowMaskNode
  private readonly binding: TracedShadowBinding

  constructor(
    scope: ConstructorParameters<typeof PassNode>[0],
    scene: Scene,
    camera: Camera,
    options: ConstructorParameters<typeof PassNode>[3],
    transparentBackground: boolean,
    shadowMask: ShadowMaskNode,
    binding: TracedShadowBinding,
  ) {
    super(scope, scene, camera, options, transparentBackground)
    this.shadowMask = shadowMask
    this.binding = binding
  }

  override contextFor(base: PassContext): PassContext {
    return tracedShadowContext(super.contextFor(base), this.binding)
  }

  override setup(builder: NodeBuilder) {
    // Build shadowMask (and its prepass dependencies) before lit so RenderPipeline
    // executes prepass -> shadowMask -> lit in exact order.
    this.shadowMask.build(builder)
    return super.setup(builder)
  }

  override updateBefore(frame: Parameters<PassNode['updateBefore']>[0]) {
    this.binding.bind(this.shadowMask.hasDrawn ? this.shadowMask.textures : null)
    return super.updateBefore(frame)
  }

  override dispose() {
    this.binding.reset()
    super.dispose()
  }
}

type Node = ReturnType<typeof vec4>

type Builder = NodeBuilder & {
  context: Record<string, unknown> & { reflectedLight: { indirectDiffuse: Node; indirectSpecular: Node }; ambientOcclusion: TSLNode }
  material: { transparent: boolean; transmission?: number }
}

/** The PhysicalLightingModel's members indirectShares reads, untyped in @types/three. */
type Model = {
  computeMultiscattering(singleScatter: TSLNode, multiScatter: TSLNode, specularF90: TSLNode, f0: TSLNode, iridescenceF0?: TSLNode | null): void
  iridescenceF0Dielectric: TSLNode | null
  iridescenceF0Metallic: TSLNode | null
  sheen: boolean
}

/**
 * three r186's IBLSheenBRDF (nodes/functions/PhysicalLightingModel.js), which
 * it does not export: the sheen's albedo indirectDiffuse compensates the
 * diffuse layer for. A unit test keeps it the same as three's.
 */
const sheenAlbedo = Fn(([normal, viewDir, roughness]: TSLNode[]) => {
  const dotNV = normal.dot(viewDir).saturate()
  const r2 = roughness.mul(roughness)
  const rInv = roughness.add(0.1).reciprocal()
  const a = float(-1.9362).add(roughness.mul(1.0678)).add(r2.mul(0.4573)).sub(rInv.mul(0.8469))
  const b = float(-0.6014).add(roughness.mul(0.5538)).sub(r2.mul(0.467)).sub(rInv.mul(0.1255))
  return a.mul(dotNV).add(b).exp().saturate()
})

/**
 * Indirect diffuse & specular response factors for split opaque materials
 * (S2 design「合成」 + Q2 design §4):
 * - `diffuse` (c in `giAmbient.a`): what indirectDiffuse multiplies the Lambert
 *   term by — dielectric multiscattering energy left to diffuse, sheen energy
 *   compensation, and material AO, floored at 1e-3 so the composite identifies
 *   split pixels by alpha > 0.
 * - `specular` (`specResponseScale` in `giEnvSpec.a`): ratio of the material's
 *   actual indirect specular multiscattering total (PhysicalLightingModel.js:832-895,
 *   including ior, specularIntensity, specularColor, iridescence, metalness,
 *   sheenEnergyComp, and Lagarde material specular occlusion `matSpecAO`) to the
 *   default two-path reference (dielectric `f0 = 0.04` and metallic `f0 = diffuseColor.rgb`,
 *   both `f90 = 1`, mixed by `metalness`) used by `realtimeGI.ts` `mergeReflectWithEnv`
 *   (0 when `specular_intensity = 0` or unsplit glass/transparent/background).
 */
function indirectShares(model: Model, ambientOcclusion: TSLNode): { diffuse: TSLNode; specular: TSLNode } {
  const singleD = vec3().toVar()
  const multiD = vec3().toVar()
  model.computeMultiscattering(singleD, multiD, specularF90, specularColor, model.iridescenceF0Dielectric)
  const singleM = vec3().toVar()
  const multiM = vec3().toVar()
  model.computeMultiscattering(singleM, multiM, specularF90, diffuseColor.rgb, model.iridescenceF0Metallic)

  const sheenEnergyComp =
    model.sheen === true ? sheen.r.max(sheen.g).max(sheen.b).mul(sheenAlbedo(normalView, positionViewDirection, sheenRoughness)).oneMinus().toVar() : null

  let diffuse: TSLNode = luminance(singleD.add(multiD).oneMinus())
  if (sheenEnergyComp) diffuse = diffuse.mul(sheenEnergyComp)
  diffuse = diffuse.mul(ambientOcclusion).max(1e-3)

  let realTotal: TSLNode = mix(singleD, singleM, metalness).add(mix(multiD, multiM, metalness))
  if (sheenEnergyComp) realTotal = realTotal.mul(sheenEnergyComp)
  const dotNV = normalView.dot(positionViewDirection).clamp()
  const aoNV = dotNV.add(ambientOcclusion)
  const aoExp = roughness.mul(-16.0).oneMinus().negate().exp2()
  const matSpecAO = ambientOcclusion.sub(aoNV.max(1e-6).pow(aoExp).oneMinus()).clamp()
  const realLuma = luminance(realTotal.mul(matSpecAO)).max(0).toVar()

  const refSingleD = vec3().toVar()
  const refMultiD = vec3().toVar()
  model.computeMultiscattering(refSingleD, refMultiD, float(1), vec3(0.04))
  const refSingleM = vec3().toVar()
  const refMultiM = vec3().toVar()
  model.computeMultiscattering(refSingleM, refMultiM, float(1), diffuseColor.rgb)
  const refTotal: TSLNode = mix(refSingleD, refSingleM, metalness).add(mix(refMultiD, refMultiM, metalness))
  const refLuma = luminance(refTotal).toVar()
  const specular = select(refLuma.greaterThan(1e-6), realLuma.div(refLuma.max(1e-6)), float(0))

  return { diffuse, specular }
}

/** Wraps PhysicalLightingModel.indirect once; nothing changes until a pass carries the mark. */
export function installGISplit(model: { prototype: { indirect(builder: NodeBuilder): void } } = PhysicalLightingModel): void {
  const proto = model.prototype as { indirect(builder: NodeBuilder): void; giSplit?: true }
  if (proto.giSplit) return
  const indirect = proto.indirect
  proto.indirect = function (this: Model, builder: NodeBuilder) {
    indirect.call(this, builder)
    const { context: ctx, material } = builder as Builder
    if (ctx[mark] !== true || material.transparent || (material.transmission ?? 0) > 0) return
    // What indirect() leaves, AO included: the whole of the material's indirect light.
    const { diffuse, specular } = indirectShares(this, ctx.ambientOcclusion)
    giAmbient.assign(vec4(ctx.reflectedLight.indirectDiffuse, diffuse))
    giEnvSpec.assign(vec4(ctx.reflectedLight.indirectSpecular, specular))
    giBase.assign(vec4(diffuseColor.rgb, metalness))
  }
  proto.giSplit = true
}
