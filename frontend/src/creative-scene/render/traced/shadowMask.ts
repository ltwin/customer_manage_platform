import {
  NearestFilter,
  NoBlending,
  NoColorSpace,
  RGBAFormat,
  UnsignedByteType,
  Vector2,
  Vector4,
  type Camera,
  type Layers,
  type Light,
  type Object3D,
  type Scene,
  type Texture,
} from 'three'
import * as tsl from 'three/tsl'
import { NodeMaterial, NodeUpdateType, QuadMesh, RenderTarget, RendererUtils, TempNode, type NodeBuilder, type NodeFrame, type UniformNode } from 'three/webgpu'
import type { TSLNode } from '../../materials/patterns.ts'
import { SceneAreaLight } from '../lightModel/lights.ts'
import { clippedFormFactor } from '../lightModel/ltc.ts'
import type { TraceLayer } from '../trace/layer.ts'
import { LIGHT, LIGHT_ROW, type TraceTables } from '../trace/tables.ts'
import { visibilityOps } from '../trace/visibility.ts'
import { createOriginReconstructor } from './origin.ts'
import { clampSampleIndex, createSampleIndexUniform, r2PairTSL } from './sampling.ts'

// Full-screen Fragment MRT per-light ray-traced shadow mask (Q4 design §3.3):
//   - Linear RGBA8Unorm (4 B/px), 1 attachment for 1..4 casters, 2 for 5..8 casters;
//   - Slots assigned by exact Three.js scene traversal order (including intensity === 0 casters),
//     decoupled from TraceTables dynamic light ordinals uploaded every frame via ivec4[2];
//   - Dual-normal terminator split: lift along geometric normal nGeom, emitter horizon early-out
//     with smooth shading normal n, and NO extra dot(nGeom, ray.way) > 0 cutoff after ray sampling;
//   - Material named `traced_shadow_mask` with `userData.watchPipeline = true` for J6 single-pass
//     isolation without harming TraceBase probes or reflections.

type Op = (...args: TSLNode[]) => TSLNode
const T = tsl as unknown as Record<string, Op>
const { Fn, If, Loop, dot, float, floor, int, ivec2, outputStruct, select, struct, texture, uint, uniform, vec4 } = T
const { screenCoordinate } = tsl as unknown as Record<string, TSLNode>

/** Maximum shadow-casting analytic lights carried by the 2-attachment RGBA shadow mask. */
export const MAX_TRACED_SHADOW_SLOTS = 8

/** Stable material name used by J6 error isolation in gpu.ts and trace/base.ts. */
export const TRACED_SHADOW_MASK_MATERIAL_NAME = 'traced_shadow_mask'

/**
 * Whether an Object3D is an analytic light eligible for a traced shadow mask slot:
 * Directional / Point / Spot / SceneAreaLight (or cloned RectAreaLight standIn) with
 * `castShadow === true`, excluding the W5 `volumesCast` ambient stand-in.
 * Deliberately ignores `intensity === 0` so night/day toggles keep stable slots and
 * never trigger shader recompiles.
 */
export function isTracedShadowCaster(o: Object3D): o is Light {
  const l = o as Light & {
    isDirectionalLight?: boolean
    isPointLight?: boolean
    isSpotLight?: boolean
    isRectAreaLight?: boolean
  }
  return (
    l.isLight === true &&
    l.castShadow === true &&
    !o.userData.volumesCast &&
    (l.isDirectionalLight === true ||
      l.isPointLight === true ||
      l.isSpotLight === true ||
      l instanceof SceneAreaLight ||
      l.isRectAreaLight === true)
  )
}

/**
 * Enumerates visible shadow-casting analytic lights matching `layers` in exact Three.js
 * scene traversal order (matching `LightsNode.getLights()`, `RenderList`, `standIn()`,
 * and `sunShadow.ts` `castingIndex`), capped at `MAX_TRACED_SHADOW_SLOTS` (8).
 */
export function collectShadowCasters(scene: Object3D, layers?: Layers): Light[] {
  const out: Light[] = []
  const visit = (o: Object3D) => {
    if (!o.visible) return
    if ((!layers || o.layers.test(layers)) && isTracedShadowCaster(o)) {
      if (out.length < MAX_TRACED_SHADOW_SLOTS) out.push(o)
    }
    for (const c of o.children) visit(c)
  }
  visit(scene)
  return out
}

/**
 * Returns the traced shadow mask slot `0..7` for `target` within `lights`
 * (typically `builder.lightsNode.getLights()`), or `-1` when not covered.
 */
export function shadowSlotIndex(lights: readonly Object3D[], target: Light): number {
  let slot = 0
  for (const o of lights) {
    if (!isTracedShadowCaster(o)) continue
    if (slot >= MAX_TRACED_SHADOW_SLOTS) return -1
    if (o === target) return slot
    slot++
  }
  return -1
}

/** Number of RGBA8 mask attachments needed for `casterCount` shadow-casting lights (`1` for 0..4, `2` for 5..8). */
export function maskCountForCasters(casterCount: number): 1 | 2 {
  return casterCount > 4 ? 2 : 1
}

/**
 * Computes the two signed `ivec4` slot-table uploads `[slotTable0, slotTable1]`
 * mapping each mask slot `0..7` to its dynamic `TraceTables` light row index (`-1` when absent/inactive).
 */
export function buildSlotTableValues(
  casters: readonly Light[],
  lightIndexOf: (light: Light) => number,
): readonly [[number, number, number, number], [number, number, number, number]] {
  const s: number[] = [-1, -1, -1, -1, -1, -1, -1, -1]
  const limit = Math.min(casters.length, MAX_TRACED_SHADOW_SLOTS)
  for (let i = 0; i < limit; i++) {
    s[i] = lightIndexOf(casters[i])
  }
  return [
    [s[0], s[1], s[2], s[3]],
    [s[4], s[5], s[6], s[7]],
  ] as const
}

export type ShadowMaskOptions = {
  scene: Scene
  camera: Camera
  pictureLayers: Layers
  layer: TraceLayer
  tables: TraceTables
  tier: 'full' | 'proxy'
  depthTex: TSLNode
  normalPackedTex: TSLNode
  geomNormalPackedTex: TSLNode
  maskCount?: 1 | 2
}

const maskSize = /*@__PURE__*/ new Vector2()
let maskRendererState: ReturnType<typeof RendererUtils.resetRendererState> | undefined

/**
 * Full-screen Fragment MRT node producing linear RGBA8Unorm per-light ray-traced
 * shadow masks (`1` or `2` attachments) for `TracedShadowLightingPass`.
 *
 * - Built once in constructor (`setup(builder)` only registers `prepass` texture
 *   dependencies so repeated outer-graph setups never recompile the mask shader).
 * - `updateBeforeType = NodeUpdateType.FRAME` guarantees execution exactly once per
 *   `frameId`, strictly after `prepass` and before `lit`.
 */
export class ShadowMaskNode extends TempNode {
  readonly maskCount: 1 | 2
  readonly material: NodeMaterial
  readonly renderTarget: RenderTarget
  readonly sampleIndex: UniformNode<'uint', number>
  private readonly scene: Scene
  private readonly pictureLayers: Layers
  private readonly tables: TraceTables
  private readonly depthTex: TSLNode
  private readonly normalPackedTex: TSLNode
  private readonly geomNormalPackedTex: TSLNode
  private readonly slotTable0: UniformNode<'ivec4', Vector4>
  private readonly slotTable1: UniformNode<'ivec4', Vector4>
  private readonly quad: QuadMesh
  private readonly outputTextureNode: TSLNode
  private _hasDrawn = false

  constructor(options: ShadowMaskOptions) {
    super('vec4')
    this.scene = options.scene
    this.pictureLayers = options.pictureLayers
    this.tables = options.tables
    this.depthTex = options.depthTex
    this.normalPackedTex = options.normalPackedTex
    this.geomNormalPackedTex = options.geomNormalPackedTex
    this.maskCount = options.maskCount ?? maskCountForCasters(collectShadowCasters(options.scene, options.pictureLayers).length)
    this.updateBeforeType = NodeUpdateType.FRAME

    this.renderTarget = new RenderTarget(1, 1, {
      count: this.maskCount,
      type: UnsignedByteType,
      format: RGBAFormat,
      colorSpace: NoColorSpace,
      depthBuffer: false,
      minFilter: NearestFilter,
      magFilter: NearestFilter,
      generateMipmaps: false,
    })
    this.renderTarget.textures[0].name = 'tracedShadowMask0'
    if (this.maskCount === 2) this.renderTarget.textures[1].name = 'tracedShadowMask1'

    this.sampleIndex = createSampleIndexUniform()
    const makeIVec4 = uniform as unknown as (v: Vector4, type: string) => UniformNode<'ivec4', Vector4>
    this.slotTable0 = makeIVec4(new Vector4(-1, -1, -1, -1), 'ivec4')
    this.slotTable1 = makeIVec4(new Vector4(-1, -1, -1, -1), 'ivec4')

    const visOps = visibilityOps(options.layer, options.tables)
    const origin = createOriginReconstructor({
      depthTex: options.depthTex,
      normalPackedTex: options.normalPackedTex,
      geomNormalPackedTex: options.geomNormalPackedTex,
      camera: options.camera,
      tier: options.tier,
    })

    const maskCount = this.maskCount
    const slotTable0 = this.slotTable0 as unknown as TSLNode
    const slotTable1 = this.slotTable1 as unknown as TSLNode
    const sampleIndex = this.sampleIndex as unknown as TSLNode
    const tableNode = options.tables.node

    const evalMasks = () => {
      const targetSizeI = ivec2(options.depthTex.size()).toConst()
      const coord = ivec2(floor(screenCoordinate.xy)).toConst()
      const surf = origin.reconstructAt(coord, targetSizeI)
      const m0 = vec4(1, 1, 1, 1).toVar()
      const m1 = vec4(1, 1, 1, 1).toVar()
      const firstLight = visOps.header(0).y.toUint().toVar()
      const maxSlots = maskCount * 4

      If(surf.surface, () => {
        Loop({ start: uint(0), end: uint(maxSlots), type: 'uint', condition: '<' }, ({ i: s }: { i: TSLNode }) => {
          const idx0 = select(
            s.equal(uint(0)),
            slotTable0.x,
            select(s.equal(uint(1)), slotTable0.y, select(s.equal(uint(2)), slotTable0.z, slotTable0.w)),
          )
          const signedIdx = (
            maskCount === 2
              ? select(
                  s.lessThan(uint(4)),
                  idx0,
                  select(
                    s.equal(uint(4)),
                    slotTable1.x,
                    select(s.equal(uint(5)), slotTable1.y, select(s.equal(uint(6)), slotTable1.z, slotTable1.w)),
                  ),
                )
              : idx0
          ).toVar()

          // Inactive / intensity === 0 slots stay neutral 1.0 without tracing.
          const vis = float(1).toVar()
          // Branch on signedIdx >= 0 BEFORE uint cast so -1 never wraps to 0xffffffff.
          If(signedIdx.greaterThanEqual(int(0)), () => {
            const tableIdx = uint(signedIdx).toVar()
            const at = firstLight.add(tableIdx.mul(uint(LIGHT_ROW))).toVar()
            const [u1, u2] = r2PairTSL(uint(surf.coord.x), uint(surf.coord.y), s, sampleIndex)
            vis.assign(0)
            If(tableNode.element(at).x.greaterThan(LIGHT.spot + 0.5), () => {
              // Area light: emitter-level horizon early-out uses smooth shading normal `n`.
              const a = visOps.areaLight(at, surf.P)
              const E = clippedFormFactor(a.F, surf.n).toVar()
              If(E.greaterThan(0), () => {
                const ray = a.shadowRay(u1, u2, surf.lifted)
                // Omit extra dot(nGeom, ray.way) > 0 cutoff to eliminate smooth-cylinder facet stripes.
                If(visOps.occludedWithin(surf.lifted, ray.way, ray.reach, { respectCastShadow: true, finite: true }).not(), () => vis.assign(1))
              })
            }).Else(() => {
              // Directional / Point / Spot: emitter-level horizon early-out uses smooth shading normal `n`.
              const tl = visOps.tableLight(at, surf.P)
              const wl = tl.diffuseWay(surf.n).toVar()
              If(tl.inRange.greaterThan(0.5).and(dot(surf.n, wl).greaterThan(0)), () => {
                const ray = tl.shadowRay(u1, u2)
                If(visOps.occludedWithin(surf.lifted, ray.way, ray.reach, { respectCastShadow: true, finite: ray.finite }).not(), () => vis.assign(1))
              })
            })
          })

          m0.x.assign(select(s.equal(uint(0)), vis, m0.x))
          m0.y.assign(select(s.equal(uint(1)), vis, m0.y))
          m0.z.assign(select(s.equal(uint(2)), vis, m0.z))
          m0.w.assign(select(s.equal(uint(3)), vis, m0.w))
          if (maskCount === 2) {
            m1.x.assign(select(s.equal(uint(4)), vis, m1.x))
            m1.y.assign(select(s.equal(uint(5)), vis, m1.y))
            m1.z.assign(select(s.equal(uint(6)), vis, m1.z))
            m1.w.assign(select(s.equal(uint(7)), vis, m1.w))
          }
        })
      })

      return { m0, m1 }
    }

    this.material = new NodeMaterial()
    this.material.name = TRACED_SHADOW_MASK_MATERIAL_NAME
    this.material.fog = false
    this.material.blending = NoBlending
    this.material.toneMapped = false
    this.material.userData.watchPipeline = true

    if (this.maskCount === 2) {
      const MaskPair = (struct as unknown as (fields: Record<string, string>) => (...args: TSLNode[]) => TSLNode)({
        m0: 'vec4',
        m1: 'vec4',
      })
      const pairFn = Fn(() => {
        const { m0, m1 } = evalMasks()
        return MaskPair(m0, m1)
      })()
      this.material.fragmentNode = outputStruct(pairFn.get('m0'), pairFn.get('m1')) as never
    } else {
      this.material.fragmentNode = Fn(() => evalMasks().m0)() as never
    }

    this.quad = new QuadMesh(this.material)
    this.quad.name = 'TracedShadowMaskQuad'
    this.outputTextureNode = texture(this.renderTarget.textures[0] as unknown as TSLNode)
  }

  /** Latches the valid zero-based sample index `max(k, 0)` before rendering. */
  setSampleIndex(k: number) {
    this.sampleIndex.value = clampSampleIndex(k)
  }

  /** Whether the mask RT has been rendered with valid shadow data for the current frame. */
  get hasDrawn(): boolean {
    return this._hasDrawn
  }

  /** The RGBA8 mask texture attachments (`length === maskCount`). */
  get textures(): readonly Texture[] {
    return this.renderTarget.textures
  }

  /**
   * Whether `light` currently occupies an active traced shadow mask slot
   * (used by realtimeGI.ts to suppress duplicate SSSNode contact shadows on mainLight).
   */
  hasLight(light: Light | null): boolean {
    if (!light) return false
    const casters = collectShadowCasters(this.scene, this.pictureLayers)
    const slot = casters.indexOf(light)
    return slot >= 0 && slot < this.maskCount * 4 && this.tables.lightIndexOf(light) >= 0
  }

  setup(builder: NodeBuilder) {
    // Declare explicit prepass dependencies before this node completes setup so
    // RenderPipeline runs prepass -> shadowMask -> lit in exact order (Q4 design §4.2).
    this.depthTex.build(builder)
    this.normalPackedTex.build(builder)
    this.geomNormalPackedTex.build(builder)
    return this.outputTextureNode as never
  }

  updateBefore(frame: NodeFrame): undefined {
    const renderer = frame.renderer
    if (!renderer) return undefined
    const casters = collectShadowCasters(this.scene, this.pictureLayers)
    if (casters.length === 0) {
      this._hasDrawn = false
      return undefined
    }
    const [t0, t1] = buildSlotTableValues(casters, (l) => this.tables.lightIndexOf(l))
    this.slotTable0.value.set(t0[0], t0[1], t0[2], t0[3])
    this.slotTable1.value.set(t1[0], t1[1], t1[2], t1[3])

    const size = renderer.getDrawingBufferSize(maskSize)
    if (size.width <= 0 || size.height <= 0) {
      this._hasDrawn = false
      return undefined
    }
    if (this.renderTarget.width !== size.width || this.renderTarget.height !== size.height) {
      this.renderTarget.setSize(size.width, size.height)
    }

    maskRendererState = RendererUtils.resetRendererState(renderer, maskRendererState as never)
    try {
      renderer.setMRT(null)
      renderer.setRenderTarget(this.renderTarget)
      this.quad.render(renderer)
      this._hasDrawn = true
    } finally {
      RendererUtils.restoreRendererState(renderer, maskRendererState)
    }
    return undefined
  }

  dispose() {
    super.dispose()
    this._hasDrawn = false
    this.quad.dispose()
    this.renderTarget.dispose()
    for (const tex of this.renderTarget.textures) tex.dispose()
    this.material.dispose()
  }
}
