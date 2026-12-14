import { HalfFloatType, NearestFilter, NoBlending, RGBAFormat, Vector2, type PerspectiveCamera, type Scene } from 'three'
import * as tsl from 'three/tsl'
import { NodeMaterial, NodeUpdateType, QuadMesh, RenderTarget, RendererUtils, TempNode, type NodeBuilder, type NodeFrame } from 'three/webgpu'
import type { TSLNode as N } from '../../materials/patterns.ts'
import { isSurfaceDepth, rawDepthToViewZ } from '../depth.ts'
import { MAX_OUTPUT } from '../gpu.ts'
import { probeIrradiance, type ProbeNodes } from '../probes/lookup.ts'
import { hitShading, type HitShading } from '../trace/hit.ts'
import type { TraceLayer } from '../trace/layer.ts'
import type { TraceTables } from '../trace/tables.ts'
import { createOriginReconstructor, type OriginInput } from './origin.ts'
import { clampSampleIndex, cosineHemisphereTSL, createSampleIndexUniform, FINAL_GATHER_SAMPLE_SLOT, gatherRaySeedTSL, r2PairTSL } from './sampling.ts'

const { Fn, If, dot, float, floor, ivec2, max, select, texture, uint, unpackRGBToNormal, vec3, vec4 } = tsl as unknown as Record<string, (...args: N[]) => N>
const { screenCoordinate } = tsl

const DEPTH_FACTOR = -0.5 / (0.02 * 0.02)
const NORMAL_POWER = 16
const spatialWeight = (dx: number, dy: number) => Math.exp(-0.5 * (dx * dx + dy * dy))

/** CPU reference used when comparing filtering before and after temporal averaging. */
export function gatherWeight(dx: number, dy: number, centerZ: number, z: number, cosine: number, valid = true) {
  if (!valid) return 0
  const rel = (z - centerZ) / Math.max(Math.abs(centerZ), 1e-4)
  return spatialWeight(dx, dy) * Math.exp(DEPTH_FACTOR * rel * rel) * Math.max(0, cosine) ** NORMAL_POWER
}

export function safeIrradiance(value: number) {
  return value > 0 ? Math.min(value, MAX_OUTPUT) : 0
}

function finiteRGB(rgb: N): N {
  const c = rgb.toVar()
  const safe = (v: N) => select(v.equal(v), v.clamp(0, MAX_OUTPUT), float(0))
  return vec3(safe(c.r), safe(c.g), safe(c.b))
}

class IrradiancePass extends TempNode {
  readonly material = new NodeMaterial()
  readonly renderTarget = new RenderTarget(1, 1, {
    type: HalfFloatType, format: RGBAFormat, minFilter: NearestFilter, magFilter: NearestFilter,
    depthBuffer: false, generateMipmaps: false,
  })
  readonly outputTextureNode = texture(this.renderTarget.texture)
  private readonly size = new Vector2()
  private readonly quad = new QuadMesh(this.material)
  private readonly inputs: N[]
  private state: ReturnType<typeof RendererUtils.resetRendererState> | undefined

  constructor(label: string, inputs: N[]) {
    super('vec4')
    this.inputs = inputs
    this.updateBeforeType = NodeUpdateType.FRAME
    this.material.name = label
    this.material.fog = this.material.toneMapped = false
    this.material.blending = NoBlending
    this.material.userData.watchPipeline = true
    this.renderTarget.texture.name = label
  }

  setup(builder: NodeBuilder) {
    // Schedule the upstream producers in the outer graph even though this pass draws a separate quad.
    for (const input of this.inputs) input.build(builder)
    return this.outputTextureNode as never
  }

  updateBefore(frame: NodeFrame): undefined {
    const renderer = frame.renderer
    if (!renderer) return
    const { width, height } = renderer.getDrawingBufferSize(this.size)
    if (width < 1 || height < 1) return
    this.renderTarget.setSize(width, height)
    this.state = RendererUtils.resetRendererState(renderer, this.state as never)
    try {
      renderer.setMRT(null)
      renderer.setRenderTarget(this.renderTarget)
      this.quad.render(renderer)
    } finally {
      RendererUtils.restoreRendererState(renderer, this.state)
    }
  }

  dispose() {
    super.dispose()
    this.quad.dispose()
    this.renderTarget.dispose()
    this.renderTarget.texture.dispose()
    this.material.dispose()
  }
}

export type GatherInput = OriginInput & {
  layer: TraceLayer
  tables: TraceTables
  scene: Scene
  probes: ProbeNodes
  fill: number
}

export class FinalGatherNode extends IrradiancePass {
  readonly sampleIndex = createSampleIndexUniform()
  private readonly shading: HitShading

  readonly input: GatherInput

  constructor(input: GatherInput) {
    super('traced_final_gather', [input.depthTex, input.normalPackedTex, input.geomNormalPackedTex])
    this.input = input
    const origin = createOriginReconstructor(input)
    const shading = this.shading = hitShading(input.layer, input.tables, input.scene)
    this.material.fragmentNode = Fn(() => {
      const coord = ivec2(floor(screenCoordinate.xy)).toConst()
      const surface = origin.reconstructAt(coord, ivec2(input.depthTex.size()).toConst())
      const out = vec4(0).toVar()
      If(surface.surface, () => {
        const px = uint(coord.x).toVar()
        const py = uint(coord.y).toVar()
        const k = this.sampleIndex
        const dir = cosineHemisphereTSL(surface.n, ...r2PairTSL(px, py, uint(FINAL_GATHER_SAMPLE_SLOT), k))
        // Zero radiance is a valid sample. Resampling here would brighten bumped surfaces.
        out.a.assign(1)
        If(dot(dir, surface.nGeom).greaterThan(0), () => {
          const ray = shading.gatherOne(surface.lifted, dir, gatherRaySeedTSL(px, py, k), {
            indirect: (p, geom, normal, view) => {
              const { pre, coverage } = probeIrradiance(input.probes, p, geom, normal, view, { point: surface.P, normal: surface.nGeom })
              return pre.add(shading.environmentIrradiance(normal).mul(coverage.oneMinus()))
            },
            fill: float(input.fill), envMip: 0.5, maxDistance: 0,
          })
          out.rgb.assign(finiteRGB(ray.L.mul(Math.PI)))
        })
      })
      return out
    })()
  }

  setSampleIndex(k: number) { this.sampleIndex.value = clampSampleIndex(k) }

  updateBefore(frame: NodeFrame): undefined {
    this.shading.update()
    return super.updateBefore(frame)
  }

  dispose() {
    super.dispose()
    this.shading.dispose()
  }
}

export class FinalGatherFilterNode extends IrradiancePass {
  constructor(rawGather: FinalGatherNode, depth: N, packed: N, camera: PerspectiveCamera) {
    super('traced_final_gather_filter', [rawGather, depth, packed])
    const near = tsl.uniform(0).onRenderUpdate(() => camera.near)
    const far = tsl.uniform(0).onRenderUpdate(() => camera.far)
    const raw = rawGather.outputTextureNode
    const zAt = (d: N): N => rawDepthToViewZ(d, near, far)
    const normalAt = (p: N) => unpackRGBToNormal(packed.load(p).rgb).normalize().toVar()
    this.material.fragmentNode = Fn(() => {
      const size = ivec2(raw.size()).toConst()
      const p = ivec2(floor(screenCoordinate.xy)).toConst()
      const d = depth.load(p).r.toVar()
      const out = vec4(0).toVar()
      If(isSurfaceDepth(d), () => {
        const center = normalAt(p)
        const z = zAt(d).toVar()
        const scale = max(z.abs(), float(1e-4)).toVar()
        const sum = raw.load(p).rgb.toVar()
        const total = float(1).toVar()
        for (let y = -1; y <= 1; y++) {
          for (let x = -1; x <= 1; x++) {
            if (!x && !y) continue
            const q = p.add(ivec2(x, y)).toConst()
            const inside = q.x.greaterThanEqual(0).and(q.y.greaterThanEqual(0)).and(q.x.lessThan(size.x)).and(q.y.lessThan(size.y))
            const tap = q.clamp(ivec2(0), size.sub(ivec2(1))).toConst()
            const sample = raw.load(tap).toVar()
            const nd = depth.load(tap).r.toVar()
            const rel = zAt(nd).sub(z).div(scale).toVar()
            const wd = rel.mul(rel).mul(DEPTH_FACTOR).exp()
            const wn = dot(center, normalAt(tap)).max(0).pow(NORMAL_POWER)
            const valid = inside.and(isSurfaceDepth(nd)).and(sample.a.greaterThan(0.5))
            const weight = select(valid, wn.mul(wd).mul(spatialWeight(x, y)), float(0)).toVar()
            sum.addAssign(sample.rgb.mul(weight))
            total.addAssign(weight)
          }
        }
        out.assign(vec4(finiteRGB(sum.div(total)), 1))
      })
      return out
    })()
  }
}
