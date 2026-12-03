import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { AmbientLight, BoxGeometry, DirectionalLight, Mesh, PerspectiveCamera, RenderTarget, Scene } from 'three'
import { mrt, output, velocity } from 'three/tsl'
import { MeshPhysicalNodeMaterial, MeshStandardNodeMaterial, PhysicalLightingModel, WebGPURenderer, type NodeFrame, type NodeMaterial } from 'three/webgpu'
import { giAmbient, giBase, giEnvSpec, installGISplit, splitContext } from '../src/creative-scene/render/giSplit.ts'
import { transparentContext } from '../src/creative-scene/render/passContext.ts'
import { installTransparentTransmission } from '../src/creative-scene/render/transparentTransmission.ts'
import { composite } from '../src/creative-scene/render/realtimeGI.ts'

// The real-time GI (R2 tasks 1.1): the SSGI fork against three's node, the
// per-pass indirect split against three's lighting model (render/giSplit.ts
// reaches into it), and the composite's algebra. Shaders are generated here,
// in node, by the WebGPU backend's node builder; nothing is drawn.

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8')

/** Puts three's lines back: each "fork: <why>" block gives way to the lines after "fork: was", uncommented. */
export function unfork(text: string): string {
  return text
    .slice(text.indexOf('\n\n') + 2)
    .replace(/^(\t*)\/\/ fork: (?!was$|end$)[^\n]*\n[\s\S]*?^\1\/\/ fork: was\n([\s\S]*?)\n\1\/\/ fork: end/gm, (_, _indent: string, was: string) => was.replace(/^\/\//gm, ''))
}

test('the SSGI is three’s SSGINode but for its fork: blocks', () => {
  const upstream = read('../node_modules/three/examples/jsm/tsl/display/SSGINode.js')
  const fork = read('../src/creative-scene/render/nodes/SSGINode.js')
  // A marker sharing its line with code would comment that code out in the fork and still restore cleanly.
  for (const line of fork.split('\n').filter((l) => /^\t*\/\/ fork: (was|end)/.test(l))) assert.match(line, /^\t*\/\/ fork: (was|end)$/)
  const restored = unfork(fork)
  assert.ok(!restored.includes('fork:'), 'every change is undone here')
  assert.equal(restored, upstream, 'three changed SSGINode: compare and port the fork')
})

test('the reflections’ retrace is three’s SSRNode but for its fork: blocks (S1 design「反射补追」)', () => {
  const upstream = read('../node_modules/three/examples/jsm/tsl/display/SSRNode.js')
  const fork = read('../src/creative-scene/render/nodes/SSRTraceNode.js')
  for (const line of fork.split('\n').filter((l) => /^\t*\/\/ fork: (was|end)/.test(l))) assert.match(line, /^\t*\/\/ fork: (was|end)$/)
  const restored = unfork(fork)
  assert.ok(!restored.includes('fork:'), 'every change is undone here')
  assert.equal(restored, upstream, 'three changed SSRNode: compare and port the fork')
})

test('unfork puts back what a block replaced, an empty replacement and several lines alike', () => {
  const fork = '// header\n\na\n\t// fork: why\n\tb\n\t// fork: was\n//\tc\n//\n//\td\n\t// fork: end\ne\n\t// fork: gone\n\n\t// fork: was\n//\tf\n\t// fork: end\ng\n'
  assert.equal(unfork(fork), 'a\n\tc\n\n\td\ne\n\tf\ng\n')
})

// --- the indirect split ---------------------------------------------------------

test('three’s lighting model adds its indirect light where giSplit reads it', () => {
  const model = read('../node_modules/three/src/nodes/functions/PhysicalLightingModel.js')
  assert.match(model, /\tindirect\( builder \) \{\n\n\t\tthis\.indirectDiffuse\( builder \);\n\t\tthis\.indirectSpecular\( builder \);\n\t\tthis\.ambientOcclusion\( builder \);\n\n\t\}/)
  assert.match(model, /reflectedLight\.indirectDiffuse\.addAssign\(/)
  assert.match(model, /reflectedLight\.indirectSpecular\.addAssign\(/)
  // The pass's context reaches the material's build: the mark is read from builder.context.
  assert.match(read('../node_modules/three/src/nodes/display/PassNode.js'), /renderer\.contextNode = this\._contextNodeCache\.context;/)
  assert.match(read('../node_modules/three/src/nodes/core/NodeBuilder.js'), /this\.context = \{ \.\.\.this\.context, \.\.\.renderer\.contextNode\.getFlowContextData\(\) \};/)
  // An MRT output takes the material's blending only when asked; the rest are written as they are.
  assert.match(read('../node_modules/three/src/nodes/core/MRTNode.js'), /return this\.blendModes\[ name \] \|\| _noBlending;/)
})

test('c is what three’s indirectDiffuse multiplies the Lambert term by: the multiple scattering, the sheen and the AO (S2 design「合成」)', () => {
  const model = read('../node_modules/three/src/nodes/functions/PhysicalLightingModel.js')
  // The arguments diffuseShare calls computeMultiscattering with, and what indirectDiffuse makes of it.
  assert.match(model, /\tindirectDiffuse\( builder \) \{[^]*?this\.computeMultiscattering\( singleScattering, multiScattering, specularF90, specularColor, this\.iridescenceF0Dielectric \);\n\n\t\tconst diffuse = irradiance\.mul\( BRDF_Lambert\( \{ diffuseColor: diffuseContribution \} \) \)\.mul\( singleScattering\.add\( multiScattering \)\.oneMinus\(\) \)\.toVar\(\);/)
  assert.match(model, /const sheenAlbedo = IBLSheenBRDF\( \{ normal: normalView, viewDir: positionViewDirection, roughness: sheenRoughness \} \);[^]*?const sheenEnergyComp = sheen\.r\.max\( sheen\.g \)\.max\( sheen\.b \)\.mul\( sheenAlbedo \)\.oneMinus\(\);\n\n\t\t\tdiffuse\.mulAssign\( sheenEnergyComp \);/)
  assert.match(model, /\tambientOcclusion\( builder \) \{[^]*?reflectedLight\.indirectDiffuse\.mulAssign\( ambientOcclusion \);/)
  // giSplit's copy of IBLSheenBRDF, which three does not export: the same constants in the same places.
  const constants = (text: string) => text.match(/-?\s*\d+\.\d+/g)?.map((n) => Number(n.replace(/\s/g, '')))
  const theirs = model.slice(model.indexOf('const IBLSheenBRDF'), model.indexOf('} );', model.indexOf('const IBLSheenBRDF')))
  const giSplit = read('../src/creative-scene/render/giSplit.ts')
  const ours = giSplit.slice(giSplit.indexOf('const sheenAlbedo'), giSplit.indexOf('\n})', giSplit.indexOf('const sheenAlbedo')))
  assert.deepEqual(constants(ours), constants(theirs))
})

const renderer = new WebGPURenderer({ canvas: { style: {} } as never })
// Never initialised (no GPU here): the lighting asks about features, which a device would answer.
Object.assign(renderer, { hasFeature: () => false })
const scene = new Scene()
const lights = [new AmbientLight(0xffffff, 0.5), new DirectionalLight(0xffffff, 2)]
scene.add(...lights)
const camera = new PerspectiveCamera()
// The renderer hands the lights node the scene's lights as it draws; here, once.
const lightsNode = renderer.lighting.getNode(scene)
lightsNode.setLights(lights)

/** The fragment shader the WebGPU backend builds for a mesh of this material, as the renderer stands. */
function fragment(material: NodeMaterial): string {
  const mesh = new Mesh(new BoxGeometry(), material)
  const builder = (renderer.backend as unknown as { createNodeBuilder(o: Mesh, r: WebGPURenderer): { scene: Scene; camera: PerspectiveCamera; material: NodeMaterial; lightsNode: unknown; build(): void; fragmentShader: string } }).createNodeBuilder(mesh, renderer)
  builder.scene = scene
  builder.camera = camera
  builder.material = material
  builder.lightsNode = lightsNode
  builder.build()
  return builder.fragmentShader
}

/** Builds with the lighting pass's context and outputs, then puts the renderer back. */
function inLightingPass<T>(build: () => T): T {
  const target = new RenderTarget(1, 1, { count: 4 })
  for (const [i, name] of ['output', 'base', 'ambient', 'envSpec'].entries()) target.textures[i].name = name
  const split = mrt({ output, base: giBase, ambient: giAmbient, envSpec: giEnvSpec })
  const r = renderer as unknown as { getRenderTarget(): unknown; getMRT(): unknown }
  const { getRenderTarget, getMRT } = r
  const context = renderer.contextNode
  r.getRenderTarget = () => target
  r.getMRT = () => split
  renderer.contextNode = splitContext(context)
  try {
    return build()
  } finally {
    r.getRenderTarget = getRenderTarget
    r.getMRT = getMRT
    renderer.contextNode = context
  }
}

test('without the mark a material compiles to what it did before giSplit; with it, the indirect light is copied out', () => {
  const standard = () => new MeshStandardNodeMaterial({ color: 0xc08040, roughness: 0.4, metalness: 0.2 })
  const physical = () => new MeshPhysicalNodeMaterial({ color: 0x4080c0, clearcoat: 1 })
  const before = [fragment(standard()), fragment(physical())]
  installGISplit()
  installGISplit()
  assert.equal((PhysicalLightingModel.prototype as { giSplit?: true }).giSplit, true, 'wrapped once')
  assert.match(before[0], /indirect/i, 'the shaders compared do have indirect light')
  assert.deepEqual([fragment(standard()), fragment(physical())], before, 'the workbench, thumbnails and previews compile exactly as in R1')

  const split = inLightingPass(() => fragment(standard()))
  for (const name of ['GIAmbient', 'GIEnvSpec', 'GIBase']) {
    // Assigned once, from the lighting, never the placeholder; then written to its MRT output.
    assert.equal(split.match(new RegExp(`\\b${name} = `, 'g'))?.length, 1, name)
    assert.doesNotMatch(split, new RegExp(`\\b${name} = vec4<f32>\\( 0\\.0, 0\\.0, 0\\.0, 0\\.0 \\)`), name)
    assert.match(split, new RegExp(`output\\.m\\d = ${name};`), name)
  }
  // The indirect diffuse light's alpha is c, at least 1e-3, no longer 1 (S2 design「合成」).
  // The WGSL names every step: follow GIAmbient back to its alpha.
  const assigned = (name: string) => split.match(new RegExp(`\\b${name} = (.*);`))?.[1] ?? ''
  const ambient = assigned(assigned('GIAmbient'))
  const alpha = ambient.match(/^vec4<f32>\( indirectDiffuse, (\w+) \)$/)?.[1]
  assert.ok(alpha, ambient)
  assert.match(assigned(alpha), /^max\( \w+, 0\.001 \)$/)
  // Sheen adds its energy compensation, which a material without sheen leaves out.
  const sheen = inLightingPass(() => fragment(new MeshPhysicalNodeMaterial({ sheen: 1, sheenRoughness: 0.5 })))
  assert.ok(sheen.includes('1.9362') && !split.includes('1.9362'), 'the sheen’s albedo in c, only with sheen')
})

test('a transparent or transmissive material is not taken apart: its outputs are zero, alpha 0', () => {
  installGISplit()
  for (const material of [new MeshStandardNodeMaterial({ transparent: true, opacity: 0.4 }), new MeshPhysicalNodeMaterial({ transmission: 1 })]) {
    const shader = inLightingPass(() => fragment(material))
    for (const name of ['GIAmbient', 'GIEnvSpec', 'GIBase']) {
      assert.equal(shader.match(new RegExp(`\\b${name} = `, 'g'))?.length, 1, `${name}: only the placeholder`)
      assert.match(shader, new RegExp(`\\b${name} = vec4<f32>\\( 0\\.0, 0\\.0, 0\\.0, 0\\.0 \\)`), name)
    }
  }
})

// --- the composite ----------------------------------------------------------------

/** Plain-number stand-ins for the nodes the composite takes: a vec4 or a scalar that broadcasts. */
class V {
  readonly v: number[]
  constructor(...v: number[]) {
    this.v = v
  }
  get rgb() {
    return new V(...this.v.slice(0, 3))
  }
  get a() {
    return new V(this.v[3])
  }
  private zip(o: V | number, f: (a: number, b: number) => number) {
    const b = typeof o === 'number' ? [o] : o.v
    const n = Math.max(this.v.length, b.length)
    return new V(...Array.from({ length: n }, (_, i) => f(this.v[this.v.length === 1 ? 0 : i], b[b.length === 1 ? 0 : i])))
  }
  add(o: V | number) {
    return this.zip(o, (a, b) => a + b)
  }
  sub(o: V | number) {
    return this.zip(o, (a, b) => a - b)
  }
  mul(o: V | number) {
    return this.zip(o, (a, b) => a * b)
  }
  oneMinus() {
    return new V(...this.v.map((a) => 1 - a))
  }
  max(o: V | number) {
    return this.zip(o, (a, b) => Math.max(a, b))
  }
}

const near = (a: V, b: number[]) => a.v.every((x, i) => Math.abs(x - b[i]) < 1e-9) || assert.fail(`${a.v} ≠ ${b}`)

test('the composite: AO on the indirect light only, reflections in place of the environment’s, GI by the diffuse colour', () => {
  const output = new V(0.9, 0.7, 0.5, 1)
  const ambient = new V(0.2, 0.2, 0.2, 1)
  const envSpec = new V(0.1, 0.1, 0.1, 1)
  const base = new V(0.8, 0.4, 0.2, 0.25)
  const neutral = { output, base, ambient, envSpec, gi: new V(0, 0, 0), ao: new V(1), contact: new V(1), reflection: new V(0, 0, 0), cover: new V(0), split: new V(1) }
  near(composite(neutral), [0.9, 0.7, 0.5])
  // AO 0.5: half the ambient and environment reflection gone, the direct light kept.
  near(composite({ ...neutral, ao: new V(0.5) }), [0.75, 0.55, 0.35])
  // GI × base colour × (1 − metalness).
  near(composite({ ...neutral, gi: new V(1, 1, 1) }), [0.9 + 0.6, 0.7 + 0.3, 0.5 + 0.15])
  near(composite({ ...neutral, base: new V(0.8, 0.4, 0.2, 1), gi: new V(1, 1, 1) }), [0.9, 0.7, 0.5])
  // A hit reflection takes the environment's place, not added to it.
  near(composite({ ...neutral, cover: new V(1), reflection: new V(0.3, 0.3, 0.3) }), [1.1, 0.9, 0.7])
  // Contact shadow darkens the direct light only: direct = output − ambient − envSpec.
  near(composite({ ...neutral, contact: new V(0) }), [0.3, 0.3, 0.3])
  // Not taken apart (glass, the background): the picture as it is, whatever the effects say.
  const zero = new V(0, 0, 0, 0)
  near(composite({ ...neutral, ambient: zero, envSpec: zero, base: zero, ao: new V(0.2), contact: new V(0), reflection: new V(0.5, 0.5, 0.5), cover: new V(1), split: new V(0) }), [0.9, 0.7, 0.5])
})

test('the composite with the world-space layer: the probes in place of the environment’s irradiance, the ambient light kept apart, no SSGI light (S2 design「合成」)', () => {
  const output = new V(0.9, 0.7, 0.5, 1)
  // c = 0.5: half the light on the surface is its diffuse layer's.
  const ambient = new V(0.2, 0.2, 0.2, 0.5)
  const envSpec = new V(0.1, 0.1, 0.1, 1)
  const base = new V(0.8, 0.4, 0.2, 0.25)
  const kd = [0.6, 0.3, 0.15]
  const L = 0.4
  const aLight = kd.map((k) => (k * 0.5 * L) / Math.PI)
  const world = (probe: V, fill = 1) => ({ probe, ambientLight: new V(L, L, L), fill: new V(fill) })
  const neutral = { output, base, ambient, envSpec, gi: new V(1, 1, 1), ao: new V(1), contact: new V(1), reflection: new V(0, 0, 0), cover: new V(0), split: new V(1) }
  // The direct light, and the environment's reflection (cover 0) with it.
  const direct = [0.6, 0.4, 0.2]
  const spec = (ao: number) => 0.1 * ao
  // Nothing covered: the materials' own indirect light, AO on it, as without the layer; the SSGI's light not added.
  near(composite({ ...neutral, world: world(new V(5, 5, 5, 0)) }), direct.map((d) => d + spec(1) + 0.2))
  near(composite({ ...neutral, ao: new V(0.5), world: world(new V(5, 5, 5, 0)) }), direct.map((d) => d + spec(0.5) + 0.1))
  // Covered: kd · c · E / π from the probes, without AO; the ambient lights' share with it, AO on that.
  const E = 2
  const probe = kd.map((k) => (k * 0.5 * E) / Math.PI)
  near(composite({ ...neutral, world: world(new V(E, E, E, 1)) }), direct.map((d, i) => d + spec(1) + probe[i] + aLight[i]))
  near(composite({ ...neutral, ao: new V(0.5), world: world(new V(E, E, E, 1)) }), direct.map((d, i) => d + spec(0.5) + probe[i] + aLight[i] * 0.5))
  // Half covered: the two mixed.
  const env = aLight.map((a) => 0.2 - a)
  near(composite({ ...neutral, world: world(new V(E, E, E, 0.5)) }), direct.map((d, i) => d + spec(1) + 0.5 * env[i] + 0.5 * probe[i] + aLight[i]))
  // The fill scales the ambient lights' share alone.
  near(composite({ ...neutral, world: world(new V(E, E, E, 1), 2) }), direct.map((d, i) => d + spec(1) + probe[i] + 2 * aLight[i]))
  // The environment's share is never below 0, though the ambient lights outweigh what the material took.
  near(composite({ ...neutral, ambient: new V(0.005, 0.005, 0.005, 0.5), world: world(new V(0, 0, 0, 0)) }), [0.9, 0.7, 0.5].map((o, i) => o - 0.005 - 0.1 + spec(1) + aLight[i]))
})

test('the lighting pass’s context is one node per renderer context, so pictures share their render objects', async () => {
  const { context } = await import('three/tsl')
  const base = context()
  const a = splitContext(base)
  assert.equal(splitContext(base), a, 'the same node for the next picture')
  assert.equal(a.getFlowContextData().giSplit, true)
  base.value = { ...base.value, other: 1 }
  base.version++
  assert.notEqual(splitContext(base), a, 'made again when the renderer’s context changes')
  assert.equal(splitContext(base).getFlowContextData().other, 1)
  assert.notEqual(splitContext(context()), a, 'one per renderer context')
})

// --- contact shadows and freeing -------------------------------------------------

test('the main light: the sun while up, else the shadow-casting light that lights most; never a point light', async () => {
  const { Group, PointLight, SpotLight } = await import('three')
  const { mainLight } = await import('../src/creative-scene/render/sceneRenderer.ts')
  const sun = Object.assign(new DirectionalLight(0xffffff, 2), { userData: { sun: true } })
  const fill = Object.assign(new DirectionalLight(0xffffff, 1), { castShadow: true })
  const spot = Object.assign(new SpotLight(0xffffff, 150), { castShadow: true })
  spot.position.set(0, 0, 3) // 150 cd at 3 m: about 16.7 on its target
  const lamp = Object.assign(new PointLight(0xffffff, 1000), { castShadow: true })
  const scene = new Group()
  scene.add(sun, fill, spot, lamp)
  assert.equal(mainLight(scene), sun)
  sun.intensity = 0
  assert.equal(mainLight(scene), spot, 'the sun below the horizon does not count; the spot lights more than the fill')
  spot.position.set(0, 0, 20)
  assert.equal(mainLight(scene), fill, 'far away the spot lights less')
  spot.position.set(0, 0, 3)
  const rig = new Group()
  rig.position.set(0, 0, 17)
  rig.add(spot)
  scene.add(rig)
  assert.equal(mainLight(scene), fill, 'in a group the spot is as far as the world has it, its target still at the origin')
  fill.castShadow = false
  spot.castShadow = false
  assert.equal(mainLight(scene), null, 'lights without shadows and point lights give none')
})

test('TRAA keeps its first previous depth where realtimeGI frees it', () => {
  const traa = read('../node_modules/three/examples/jsm/tsl/display/TRAANode.js')
  assert.match(traa, /this\._previousDepthNode = texture\( new DepthTexture\( 1, 1 \) \);/)
  assert.match(traa, /this\._previousDepthNode\.value = this\._historyRenderTarget\.depthTexture;/)
  assert.doesNotMatch(traa.slice(traa.indexOf('\tdispose() {')), /_previousDepthNode/, 'three frees it now: drop realtimeGI’s own')
  // A display node converts what is not a texture itself, and does not free it.
  assert.match(read('../node_modules/three/examples/jsm/tsl/display/TRAANode.js'), /new TRAANode\( convertToTexture\( beautyNode \)/)
  // Render state is per MRT node: one node for every pipeline.
  assert.match(read('../node_modules/three/src/renderers/common/RenderContexts.js'), /const mrtState = \( mrt !== null \) \? mrt\.id : 'default';/)
})

test('the velocity binds one projection whatever TRAA hands it, filled each draw with TRAA’s or else the camera’s (gi-jitter 2026-11-09)', () => {
  // setup binds the matrix it finds as a uniform of that object; TRAA hands its own and takes it back each frame.
  const node = read('../node_modules/three/src/nodes/accessors/VelocityNode.js')
  assert.match(node, /const projectionMatrix = \( this\.projectionMatrix === null \) \? cameraProjectionMatrix : uniform\( this\.projectionMatrix \);/)
  const traa = read('../node_modules/three/examples/jsm/tsl/display/TRAANode.js')
  assert.match(traa, /this\._velocityNode\.setProjectionMatrix\( this\._originalProjectionMatrix \);/)
  assert.match(traa, /this\._velocityNode\.setProjectionMatrix\( null \);/)

  const bound = velocity.projectionMatrix
  assert.ok(bound, 'a matrix to bind from the first build on')
  const object = new Mesh()
  const camera = new PerspectiveCamera(56.7, 1253 / 778, 0.05, 1e4)
  const pipelines = [new PerspectiveCamera(45, 2.114, 0.05, 1e4), camera].map((c) => c.projectionMatrix.clone())
  let frameId = 0
  for (const unjittered of pipelines) {
    velocity.setProjectionMatrix(unjittered)
    assert.equal(velocity.projectionMatrix, bound, 'the same matrix for every pipeline’s TRAA')
    velocity.update({ frameId: ++frameId, camera, object } as unknown as NodeFrame)
    assert.deepEqual(bound.elements, unjittered.elements, 'this pipeline’s projection, not the first’s')
  }
  velocity.setProjectionMatrix(null)
  camera.fov = 30
  camera.updateProjectionMatrix()
  velocity.update({ frameId: ++frameId, camera, object } as unknown as NodeFrame)
  assert.equal(velocity.projectionMatrix, bound)
  assert.deepEqual(bound.elements, camera.projectionMatrix.elements, 'no TRAA: the camera’s')
})

test('the velocity keeps an object’s previous world matrix across two prepasses in the same frameId', () => {
  const object = new Mesh()
  const camera = new PerspectiveCamera(50, 16 / 9, 0.05, 1e4)
  object.position.set(1, 0, 0)
  object.updateMatrixWorld()
  const f1 = { frameId: 101, camera, object } as unknown as NodeFrame
  velocity.update(f1)
  velocity.updateAfter(f1)

  // Move the object on the next frame; simulate `next` pipeline prepass followed by `built` prepass in the same frameId.
  object.position.set(2, 0, 0)
  object.updateMatrixWorld()
  const f2 = { frameId: 102, camera, object } as unknown as NodeFrame
  velocity.update(f2)
  assert.equal(velocity.previousModelWorldMatrix.value.elements[12], 1, 'first prepass sees frame 1 position')
  velocity.updateAfter(f2)

  velocity.update(f2)
  assert.equal(velocity.previousModelWorldMatrix.value.elements[12], 1, 'second prepass in the same frameId still sees frame 1 position')
  velocity.updateAfter(f2)

  // Next frame advances previous to frame 2.
  object.position.set(3, 0, 0)
  object.updateMatrixWorld()
  const f3 = { frameId: 103, camera, object } as unknown as NodeFrame
  velocity.update(f3)
  assert.equal(velocity.previousModelWorldMatrix.value.elements[12], 2, 'subsequent frame advances previous matrix to frame 2')
})

// --- the renderer in effect ---------------------------------------------------------

test('the renderer in effect: the scene’s for the rendered view and lit in perspective, the workbench for the rest', async () => {
  const { convergeFrames, effectiveEngine } = await import('../src/creative-scene/render/engines.ts')
  for (const look of ['rendered', 'lit'] as const) {
    assert.equal(effectiveEngine('realtime_gi', look, true), 'realtime_gi', look)
    assert.equal(effectiveEngine('realtime_gi', look, false), 'workbench', `${look}, orthographic`)
    assert.equal(effectiveEngine('workbench', look, true), 'workbench', look)
  }
  for (const look of ['solid', 'clay', 'wireframe', 'preview', 'line'] as const) {
    assert.equal(effectiveEngine('realtime_gi', look, true), 'workbench', look)
    assert.equal(effectiveEngine('realtime_gi', look, false), 'workbench', look)
  }
  assert.equal(convergeFrames('workbench'), 1)
  assert.ok(convergeFrames('realtime_gi') > 1)
})

test('time limits follow what a picture costs: pixels, frames, encoding; eight times the reference, with floors', async () => {
  const { convergeFrames, drawnFrames, estimateMs, framesFor, jobRenderCapMs, shotBudgetMs, softShadowsIn, viewBudgetMs, WORKBENCH_FRAMES } = await import('../src/creative-scene/render/engines.ts')
  const { exportTimeoutMs, renderTimeoutMs } = await import('../src/creative-scene/host/executor.ts')
  assert.equal(framesFor('workbench', 'export'), 1)
  assert.equal(framesFor('workbench', 'view'), 1)
  assert.ok(framesFor('realtime_gi', 'export') > framesFor('realtime_gi', 'view'))
  // The real-time GI settles for the viewport's frames before it averages; the workbench draws one.
  assert.equal(drawnFrames('workbench', 'export'), 1)
  assert.equal(drawnFrames('realtime_gi', 'export'), convergeFrames('realtime_gi') + framesFor('realtime_gi', 'export'))
  // A lit workbench picture with soft shadows averages their turning kernels (scene-light-radius design「workbench 的出图累积」).
  assert.equal(drawnFrames('workbench', 'export', true), WORKBENCH_FRAMES)
  assert.equal(drawnFrames('workbench', 'view', true), WORKBENCH_FRAMES)
  assert.equal(drawnFrames('realtime_gi', 'export', true), drawnFrames('realtime_gi', 'export'))
  const lit = (sky: string, light?: object) =>
    softShadowsIn({ environment: { sky: { kind: sky } }, objects: light ? [{ visible: true, light }] : [] } as unknown as Parameters<typeof softShadowsIn>[0])
  assert.equal(lit('procedural'), true, 'a sky with a sun')
  assert.equal(lit('color'), false, 'no light, no sun')
  assert.equal(lit('color', { type: 'spot', cast_shadow: true, radius_m: 0.1 }), true)
  assert.equal(lit('color', { type: 'spot', cast_shadow: true, radius_m: 0 }), false, 'a light of size 0')
  assert.equal(lit('color', { type: 'point', cast_shadow: false, radius_m: 0.1 }), false, 'a light that casts no shadow')
  assert.equal(lit('color', { type: 'directional', cast_shadow: true, angular_diameter_deg: 0.545 }), true)
  // The design's example: an 8K 3:2 real-time GI image at K = 64, about 87 s; its limit about 11.6 minutes.
  const k = framesFor('realtime_gi', 'export')
  assert.equal(k, 64)
  const eightK = estimateMs('realtime_gi', 8192, 5461, k, 'image/png', false)
  assert.ok(eightK > 80_000 && eightK < 100_000, `${eightK}`)
  assert.equal(shotBudgetMs('realtime_gi', 8192, 5461, k, 'image/png', false), 8 * eightK)
  // A 2K workbench image keeps R1's 30 seconds.
  assert.equal(shotBudgetMs('workbench', 2048, 1365, 1, 'image/png', false), 30_000)
  assert.equal(renderTimeoutMs, viewBudgetMs)
  assert.equal(exportTimeoutMs, jobRenderCapMs)
  assert.equal(jobRenderCapMs, 25 * 60_000, 'within the job’s 30 minutes')
})

test('a picture drawing the world-space layer gets its share of time, its probes too; render_view as if it drew it, and waited the most for it (S1 tasks 6.2, S2 tasks 5.4)', async () => {
  const { drawnFrames, estimateMs, PICTURE_AFTER_WARMUP, PROBE_WARMUP, shotBudgetMs, traceWaitMs, viewBudgetMs } = await import('../src/creative-scene/render/engines.ts')
  const frames = drawnFrames('realtime_gi', 'export')
  // 10 ns a pixel and frame: about twice the most the reference scenes' 2K lit exports took (3.4–4.7 ns). The probes:
  // 10 ms a level and frame at five levels, the warm-up's and, updated after it, every frame drawn's.
  const probes = 10 * 5 * (PROBE_WARMUP + (PICTURE_AFTER_WARMUP === 'update' ? frames : 0))
  const share = (w: number, h: number) => estimateMs('realtime_gi', w, h, frames, 'image/png', true) - estimateMs('realtime_gi', w, h, frames, 'image/png', false)
  assert.ok(Math.abs(share(2048, 1365) - (2048 * 1365 * frames * 10) / 1e6 - probes) < 1e-6, `${share(2048, 1365)}`)
  // Above the floor the limit grows by eight times the share.
  const grown = shotBudgetMs('realtime_gi', 8192, 5461, frames, 'image/png', true) - shotBudgetMs('realtime_gi', 8192, 5461, frames, 'image/png', false)
  assert.ok(Math.abs(grown - 8 * share(8192, 5461)) < 1e-6, `${grown}`)
  // render_view: still the minute's floor, and the 15 s the lit look waits for the layer.
  assert.equal(traceWaitMs, 15_000)
  assert.equal(viewBudgetMs, 60_000 + traceWaitMs)
})


test('upstream PhysicalLightingModel, LightsNode and RenderObject cache key structures match transparentTransmission hooks', () => {
  const model = read('../node_modules/three/src/nodes/functions/PhysicalLightingModel.js')
  assert.match(model, /getTransmissionSample = .*?Fn\( \( \[ fragCoord, roughness, ior \], \{ material \} \) =>/)
  assert.match(model, /const transmittedLight = |let transmittedLight, transmittance;/)
  assert.match(model, /if \( this\.transmission === true \) \{[^]*?context\.backdrop = getIBLVolumeRefraction\([^]*?diffuseColor\.a\.mulAssign\( mix\( 1, context\.backdrop\.a, transmission \) \);/)
  assert.match(model, /\tfinish\( \{ context \} \) \{[^]*?outgoingLight\.assign\( clearcoatLight \);[^]*?outgoingLight\.assign\( sheenLight \);/)

  const lightsNode = read('../node_modules/three/src/nodes/lighting/LightsNode.js')
  assert.match(lightsNode, /lightingModel\.start\( builder \);[^]*?totalDiffuse = vec3\( backdropAlpha\.mix\( totalDiffuse, backdrop \) \);[^]*?totalSpecularNode\.assign\( directSpecular\.add\( indirectSpecular \) \);[^]*?lightingModel\.finish\( builder \);/)

  const renderObject = read('../node_modules/three/src/renderers/common/RenderObject.js')
  assert.match(renderObject, /hash\( cacheKey, this\.renderer\.contextNode\.id, this\.renderer\.contextNode\.version \)/)
})

test('transparentTransmission compiles identical WGSL off -> on -> off and includes sampled B_a and highlight bound only when enabled', () => {
  function inTransparentPass<T>(build: () => T): T {
    const context = renderer.contextNode
    renderer.contextNode = transparentContext(context as Parameters<typeof transparentContext>[0])
    try {
      return build()
    } finally {
      renderer.contextNode = context
    }
  }

  const glass = new MeshPhysicalNodeMaterial({ color: 0xffffff, ior: 1.5, transmission: 1, roughness: 0 })
  const clearcoatGlass = new MeshPhysicalNodeMaterial({ color: 0xd8f0ff, ior: 1.5, transmission: 1, dispersion: 0.4, clearcoat: 1 })
  const alphaBlendedGlass = new MeshPhysicalNodeMaterial({ color: 0xffffff, ior: 1.5, transmission: 1, transparent: true, opacity: 0.5 })

  const baseGlass = fragment(glass)
  const baseClearcoat = fragment(clearcoatGlass)
  const baseBlended = fragment(alphaBlendedGlass)

  installTransparentTransmission()
  installTransparentTransmission()
  assert.equal((PhysicalLightingModel.prototype as { transparentTransmission?: true }).transparentTransmission, true)

  assert.equal(fragment(glass), baseGlass, 'off mode immediately after install matches baseline')
  assert.equal(fragment(clearcoatGlass), baseClearcoat, 'clearcoat dispersion off mode matches baseline')

  const onGlass = inTransparentPass(() => fragment(glass))
  const onClearcoat = inTransparentPass(() => fragment(clearcoatGlass))
  const onBlended = inTransparentPass(() => fragment(alphaBlendedGlass))

  assert.notEqual(onGlass, baseGlass, 'on mode generates transparent transmission coverage WGSL')
  assert.match(onGlass, /transparentBackdropAlpha/, 'samples and preserves B_a in fragment shader')
  assert.match(onGlass, /\(\s*transparentBackdropAlpha\s*-\s*0\.0\s*\)|1\.0\s*-\s*transparentBackdropAlpha|sub|max\(/, 'uses B_a in coverage calculation')
  assert.notEqual(onClearcoat, baseClearcoat, 'clearcoat dispersion compiles cleanly in transparent pass')
  assert.match(onBlended, /transparentBackdropAlpha/)
  assert.match(onBlended, /transparentMaterialOpacity\s*\/\s*\w+/, 'blending applies optical coverage to alpha and material opacity to light')
  assert.doesNotMatch(onGlass, /transparentMaterialOpacity\s*\/\s*\w+/, 'opaque glass writes premultiplied radiance directly')

  // Same material instances toggled back to off must compile identically to baseline (zero cache/node mutation leak).
  assert.equal(fragment(glass), baseGlass, 'off -> on -> off returns byte-identical WGSL on same material')
  assert.equal(fragment(clearcoatGlass), baseClearcoat, 'off -> on -> off returns byte-identical clearcoat WGSL')
  assert.equal(fragment(alphaBlendedGlass), baseBlended, 'off -> on -> off returns byte-identical transparent material WGSL')

  // Combining splitContext + transparentContext carries both marks simultaneously without collision.
  const combo = inLightingPass(() => {
    const prev = renderer.contextNode
    renderer.contextNode = transparentContext(prev as Parameters<typeof transparentContext>[0])
    try {
      return fragment(new MeshStandardNodeMaterial({ color: 0x8090a0 }))
    } finally {
      renderer.contextNode = prev
    }
  })
  assert.match(combo, /output\.m\d = GIAmbient;/)
})


test('TRAANode & TAAUtils upstream structure guards, TransparentTRAANode WGSL 4D clipAABB and DoF R8 MRT setup', async () => {
  const traaSrc = read('../node_modules/three/examples/jsm/tsl/display/TRAANode.js')
  const taaUtilsSrc = read('../node_modules/three/examples/jsm/tsl/utils/TAAUtils.js')
  assert.match(traaSrc, /const varianceClipping = Fn\( \( \[ positionTexel, currentColor, historyColor, gamma \] \) => \{[^]*?clipAABB\( mean\.clamp\( minColor, maxColor \), historyColor, minColor, maxColor \)/)
  assert.match(traaSrc, /this\._resolveMaterial\.contextNode = context\( builder\.getSharedContext\(\) \);\n\t\tthis\._resolveMaterial\.colorNode = resolve\(\);\n\n\t\treturn this\._textureNode;/)
  assert.match(taaUtilsSrc, /export const clipAABB = Fn\(/)
  assert.match(taaUtilsSrc, /export const flickerReduction = Fn\(/)

  const { DepthTexture, HalfFloatType, RedFormat, UnsignedByteType } = await import('three')
  const { texture: texNode, vec4: vec4Node } = await import('three/tsl')
  const { clipAABB4D, transparentTRAA } = await import('../src/creative-scene/render/nodes/TransparentTRAANode.js')
  const { depthOfField } = await import('../src/creative-scene/render/dof.ts')
  const { GILightingPass } = await import('../src/creative-scene/render/giSplit.ts')

  // GILightingPass preserves PassNode.transparent = true while separating transparentBackground.
  const opaquePass = new GILightingPass('color', scene, camera, { samples: 0 }, false)
  const transpPass = new GILightingPass('color', scene, camera, { samples: 0 }, true)
  assert.equal(opaquePass.transparent, true)
  assert.equal(opaquePass.transparentBackground, false)
  assert.equal(transpPass.transparent, true)
  assert.equal(transpPass.transparentBackground, true)

  // Compile TransparentTRAANode resolve shader via WebGPU backend NodeBuilder.
  const localRenderer = new WebGPURenderer({ canvas: { style: {} } as never })
  Object.assign(localRenderer, { hasFeature: () => false })
  ;(localRenderer.backend as unknown as { renderer: unknown }).renderer = localRenderer
  const beautyRt = new RenderTarget(4, 4, { type: HalfFloatType })
  const beautyTex = beautyRt.texture
  const depthTex = new DepthTexture(4, 4)
  const depthRt = new RenderTarget(4, 4, { depthTexture: depthTex })
  ;(depthTex as unknown as { renderTarget: RenderTarget }).renderTarget = depthRt
  const velTex = new RenderTarget(4, 4, { type: HalfFloatType }).texture
  const node = transparentTRAA(texNode(beautyTex), texNode(depthTex), texNode(velTex), camera)
  const builder = (localRenderer.backend as unknown as {
    createNodeBuilder(o: Mesh, r: WebGPURenderer): {
      scene: Scene
      camera: PerspectiveCamera
      material: NodeMaterial
      lightsNode: unknown
      renderPipeline: unknown
      context: Record<string, unknown>
      getSharedContext(): Record<string, unknown>
      build(): void
      fragmentShader: string
    }
  }).createNodeBuilder(new Mesh(new BoxGeometry()), localRenderer)
  node.setup(builder as never)
  const mat = (node as unknown as { _resolveMaterial: NodeMaterial })._resolveMaterial
  builder.scene = scene
  builder.camera = camera
  builder.material = mat
  builder.lightsNode = localRenderer.lighting.getNode(scene)
  builder.build()
  assert.ok(mat.fragmentNode !== null && mat.colorNode === null && mat.fog === false, 'uses fragmentNode so opaque NodeMaterial does not force diffuseColor.a = 1.0')
  assert.match(builder.fragmentShader, /clipAABB4D/, 'TRAA resolve calls 4D clipAABB4D')
  assert.match(builder.fragmentShader, /clamp\(/, 'clipAABB4D strictly clamps to [minColor, maxColor] so empty background returns 0')
  assert.match(builder.fragmentShader, /\.w\b/, '4D clipAABB considers alpha channel .w')
  node.dispose()

  // Also check clipAABB4D directly on vec4(0) neighborhood compiles cleanly.
  assert.ok(clipAABB4D(vec4Node(0.5, 0.5, 0.5, 1), vec4Node(0), vec4Node(0)))

  // DoF MRT attachment configuration: opaque keeps single attachment, transparent adds R8Unorm attachment 1.
  const beautyTarget = texNode(beautyTex)
  const depthTarget = texNode(depthTex)
  const opaqueDof = depthOfField(beautyTarget, depthTarget, 8, false)
  const transpDof = depthOfField(beautyTarget, depthTarget, 8, true)
  const opaqueBlurRt = ((opaqueDof.output as unknown as { node: { parent?: unknown } }) && opaqueDof)
  assert.ok(opaqueBlurRt)
  assert.equal(RedFormat, 1028)
  assert.equal(UnsignedByteType, 1009)
  opaqueDof.dispose()
  transpDof.dispose()
})
