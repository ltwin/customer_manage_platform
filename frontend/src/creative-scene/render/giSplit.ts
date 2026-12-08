import { Color, type Camera, type Fog, type Scene } from 'three'
import { context, diffuseColor, float, Fn, luminance, metalness, mix, normalView, positionViewDirection, property, roughness, select, sheen, sheenRoughness, specularColor, specularF90, uniform, vec3, vec4 } from 'three/tsl'
import { PassNode, PhysicalLightingModel, type NodeBuilder } from 'three/webgpu'
import type { TSLNode } from '../materials/patterns.ts'
import { transparentContext, type PassContext } from './passContext.ts'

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
