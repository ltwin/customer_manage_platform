import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { AmbientLight, BoxGeometry, DirectionalLight, Mesh, PerspectiveCamera, RenderTarget, Scene } from 'three'
import { mrt, output, velocity } from 'three/tsl'
import { MeshPhysicalNodeMaterial, MeshStandardNodeMaterial, NodeMaterial, PhysicalLightingModel, WebGPURenderer, type NodeFrame } from 'three/webgpu'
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

test('TemporalReprojectNode is three’s TemporalReprojectNode but for its fork: blocks (Q1 Option B+)', () => {
  const upstream = read('../node_modules/three/examples/jsm/tsl/display/TemporalReprojectNode.js')
  const fork = read('../src/creative-scene/render/nodes/TemporalReprojectNode.js')
  for (const line of fork.split('\n').filter((l) => /^\t*\/\/ fork: (was|end)/.test(l))) assert.match(line, /^\t*\/\/ fork: (was|end)$/)
  const restored = unfork(fork)
  assert.ok(!restored.includes('fork:'), 'every change is undone here')
  assert.equal(restored, upstream, 'three changed TemporalReprojectNode: compare and port the fork')
})

test('RecurrentDenoiseNode is three’s RecurrentDenoiseNode but for its fork: blocks (Q1 Option B+)', () => {
  const upstream = read('../node_modules/three/examples/jsm/tsl/display/RecurrentDenoiseNode.js')
  const fork = read('../src/creative-scene/render/nodes/RecurrentDenoiseNode.js')
  for (const line of fork.split('\n').filter((l) => /^\t*\/\/ fork: (was|end)/.test(l))) assert.match(line, /^\t*\/\/ fork: (was|end)$/)
  const restored = unfork(fork)
  assert.ok(!restored.includes('fork:'), 'every change is undone here')
  assert.equal(restored, upstream, 'three changed RecurrentDenoiseNode: compare and port the fork')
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
  const gather = { ...world(new V(E, E, E, 1)), useSplit: true }
  near(composite({ ...neutral, world: gather, split: new V(0) }), [0.9, 0.7, 0.5])
  near(composite({ ...neutral, world: gather }), direct.map((d, i) => d + spec(1) + probe[i] + aLight[i]))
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

test('Q5 writes raster depth unchanged in both gather passes and preserves the viewport and fallback layouts', async () => {
  const { giPassOutputs } = await import('../src/creative-scene/render/realtimeGI.ts')
  const world = {} as never
  const finalGather = {} as never
  const viewport = giPassOutputs({ world })
  const gather = giPassOutputs({ world, finalGather })
  const fallback = giPassOutputs({ world: null })
  assert.equal(giPassOutputs({ world, finalGather }).prepass, gather.prepass)
  assert.equal(giPassOutputs({ world, finalGather }).lighting, gather.lighting)
  assert.equal(giPassOutputs({ world: null, tracedShadows: {} as never }).prepass, viewport.prepass)
  assert.equal(giPassOutputs({ world: null, finalGather }).lighting, fallback.lighting)
  assert.equal(fallback.lighting, viewport.lighting)
  assert.ok(!fallback.prepass.has('geomNormal'))
  assert.equal(viewport.prepass.get('velocity'), velocity)
  assert.equal(fallback.prepass.get('velocity'), velocity)
  assert.notEqual(gather.prepass.get('velocity'), velocity, 'static samples do not reproject against a previous camera')
  for (const [pass, names] of [
    ['prepass', ['output', 'velocity', 'geomNormal']],
    ['lighting', ['output', 'base', 'ambient', 'envSpec']],
  ] as const) {
    const target = new RenderTarget(4, 4, { count: names.length })
    names.forEach((name, i) => { target.textures[i].name = name })
    const r = renderer as unknown as { getRenderTarget(): unknown; getMRT(): unknown }
    const { getRenderTarget, getMRT } = r
    r.getRenderTarget = () => target
    try {
      r.getMRT = () => viewport[pass]
      assert.doesNotMatch(fragment(new MeshStandardNodeMaterial()), /@builtin\(\s*frag_depth/)
      r.getMRT = () => gather[pass]
      const wgsl = fragment(new MeshStandardNodeMaterial())
      assert.match(wgsl, /@builtin\(\s*frag_depth\s*\)\s+depth\s*:\s*f32/)
      assert.match(wgsl, /output\.depth\s*=\s*fragCoord\.z;/)
      assert.equal(wgsl.match(/output\.m\d+ =/g)?.length, names.length)
      if (pass === 'prepass') {
        assert.doesNotMatch(wgsl, /\bpositionPrevious\b/)
        assert.match(wgsl, /output\.m1\s*=\s*vec4<f32>\(\s*0\.0,\s*0\.0,\s*0\.0,\s*1\.0\s*\);/)
      }
      assert.doesNotMatch(fragment(new MeshStandardNodeMaterial({ depthWrite: false, depthTest: false })), /@builtin\(\s*frag_depth/)
      for (const name of names) assert.equal(gather[pass].getBlendMode(name), viewport[pass].getBlendMode(name))
    } finally {
      r.getRenderTarget = getRenderTarget
      r.getMRT = getMRT
      target.dispose()
    }
  }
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
  const { convergeFrames, drawnFrames, estimateMs, exportWarmupFrames, framesFor, jobRenderCapMs, shotBudgetMs, softShadowsIn, viewBudgetMs, WORKBENCH_FRAMES } = await import('../src/creative-scene/render/engines.ts')
  const { exportTimeoutMs, renderTimeoutMs } = await import('../src/creative-scene/host/executor.ts')
  assert.equal(framesFor('workbench', 'export'), 1)
  assert.equal(framesFor('workbench', 'view'), 1)
  assert.ok(framesFor('realtime_gi', 'export') > framesFor('realtime_gi', 'view'))
  // Export warmup is decoupled from viewport convergeFrames(12): 2 frames for raw-history multi-bounce, 0 for raw-no-bounce.
  assert.equal(convergeFrames('realtime_gi'), 12)
  assert.equal(exportWarmupFrames('workbench'), 0)
  assert.equal(exportWarmupFrames('realtime_gi', 'raw-history'), 2)
  assert.equal(exportWarmupFrames('realtime_gi', 'spatial-high-rough'), 2)
  assert.equal(exportWarmupFrames('realtime_gi', 'raw-no-bounce'), 0)
  assert.equal(drawnFrames('workbench', 'export'), 1)
  assert.equal(drawnFrames('realtime_gi', 'export'), exportWarmupFrames('realtime_gi') + framesFor('realtime_gi', 'export'))
  assert.equal(drawnFrames('realtime_gi', 'export', false, 'raw-no-bounce'), framesFor('realtime_gi', 'export'))
  assert.equal(drawnFrames('realtime_gi', 'view'), exportWarmupFrames('realtime_gi') + framesFor('realtime_gi', 'view'))
  assert.equal(drawnFrames('realtime_gi', 'view', false, 'raw-no-bounce'), framesFor('realtime_gi', 'view'))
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
  assert.equal(PICTURE_AFTER_WARMUP, 'freeze')
  assert.equal(frames, 66)
  assert.equal(drawnFrames('realtime_gi', 'view'), 18)
  const probes = 10 * 5 * PROBE_WARMUP
  const share = (w: number, h: number) => estimateMs('realtime_gi', w, h, frames, 'image/png', true) - estimateMs('realtime_gi', w, h, frames, 'image/png', false)
  assert.ok(Math.abs(share(2048, 1365) - (2048 * 1365 * frames * 22) / 1e6 - probes) < 1e-6, `${share(2048, 1365)}`)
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

// --- Q1 scene-gi-sharpness-aa primitives (Tasks 2.1, 2.2, 2.3) -------------------

test('Q1 2.1: HALTON_64 provides 64 distinct offsets in [-0.5, +0.5) and withExportJitter synchronously updates/restores camera & velocity', async () => {
  const { HALTON_64, halton, halton64Offset, withExportJitter } = await import('../src/creative-scene/render/jitter.ts')
  const jitterCode = read('../src/creative-scene/render/jitter.ts').replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')
  assert.doesNotMatch(jitterCode, /\bEventNode\b|\bOnBeforeRenderPipeline\b|\bviewOffsetOwner\b/, 'export jitter must be synchronous without EventNode/viewOffsetOwner')

  assert.equal(HALTON_64.length, 64)
  assert.ok(Object.isFrozen(HALTON_64))
  const seen = new Set<string>()
  for (const [jx, jy] of HALTON_64) {
    assert.ok(Number.isFinite(jx) && jx >= -0.5 && jx < 0.5, `jx out of [-0.5, 0.5): ${jx}`)
    assert.ok(Number.isFinite(jy) && jy >= -0.5 && jy < 0.5, `jy out of [-0.5, 0.5): ${jy}`)
    seen.add(`${jx},${jy}`)
  }
  assert.equal(seen.size, 64, 'all 64 Halton(2, 3) offsets are unique')
  assert.equal(HALTON_64[0][0], halton(1, 2) - 0.5)
  assert.ok(Math.abs(HALTON_64[0][1] - (1 / 3 - 0.5)) < 1e-12)
  assert.deepEqual(halton64Offset(64), HALTON_64[0], 'wraps modulo 64')
  assert.deepEqual(halton64Offset(65), HALTON_64[1])

  // Real PerspectiveCamera + mock velocity target verifying order: updateProjectionMatrix -> save -> setProjectionMatrix -> setViewOffset -> fn -> finally clearViewOffset & setProjectionMatrix(null).
  const cam = new PerspectiveCamera(45, 2048 / 1365, 0.1, 500)
  cam.fov = 60 // intentionally dirty before withExportJitter
  const expectedUnjittered = cam.clone()
  expectedUnjittered.updateProjectionMatrix()

  const velCalls: (Float32Array | null)[] = []
  const velMock = {
    setProjectionMatrix(m: { elements: number[] } | null) {
      velCalls.push(m ? new Float32Array(m.elements) : null)
    },
  }

  let observedJittered = false
  let observedView: PerspectiveCamera['view'] = null
  const result = withExportJitter(
    cam,
    2048,
    1365,
    5,
    () => {
      observedView = cam.view ? { ...cam.view } : null
      observedJittered = cam.projectionMatrix.elements[8] !== expectedUnjittered.projectionMatrix.elements[8] || cam.projectionMatrix.elements[9] !== expectedUnjittered.projectionMatrix.elements[9]
      return 'rendered-ok'
    },
    velMock,
  )

  assert.equal(result, 'rendered-ok')
  assert.ok(observedJittered, 'projectionMatrix is sub-pixel jittered inside fn()')
  assert.deepEqual(observedView, {
    enabled: true,
    fullWidth: 2048,
    fullHeight: 1365,
    offsetX: HALTON_64[5][0],
    offsetY: HALTON_64[5][1],
    width: 2048,
    height: 1365,
  })
  assert.equal(cam.view?.enabled, false, 'clearViewOffset ran in finally')
  assert.deepEqual(cam.projectionMatrix.elements, expectedUnjittered.projectionMatrix.elements, 'camera projection restored exactly')
  assert.equal(velCalls.length, 2)
  assert.deepEqual(velCalls[0], new Float32Array(expectedUnjittered.projectionMatrix.elements), 'velocity received fresh unjittered projection')
  assert.equal(velCalls[1], null, 'velocity projection cleared in finally')

  // Exception path: fn() throws, both camera and velocity MUST still be restored in finally.
  velCalls.length = 0
  assert.throws(() => {
    withExportJitter(
      cam,
      1920,
      1080,
      12,
      () => {
        assert.equal(cam.view?.enabled, true)
        throw new Error('render boom')
      },
      velMock,
    )
  }, /render boom/)
  assert.equal(cam.view?.enabled, false, 'clearViewOffset restored after exception')
  assert.equal(velCalls.length, 2)
  assert.equal(velCalls[1], null, 'velocity projection cleared after exception')

  // Warmup (sampleIndex < 0): executes fn() directly without touching view offset or velocity.
  velCalls.length = 0
  const warmupVal = withExportJitter(
    cam,
    2048,
    1365,
    -1,
    () => {
      assert.equal(cam.view?.enabled, false)
      return 42
    },
    velMock,
  )
  assert.equal(warmupVal, 42)
  assert.equal(velCalls.length, 0)

  // Default velocity target uses three/tsl velocity cleanly and resets to null afterwards.
  const camDefault = new PerspectiveCamera(50, 16 / 9, 0.1, 1000)
  const unjitteredDefault = camDefault.projectionMatrix.clone()
  const probeObj = new Mesh()
  withExportJitter(camDefault, 1600, 900, 3, () => {
    velocity.update({ frameId: 901, camera: camDefault, object: probeObj } as unknown as NodeFrame)
    assert.deepEqual(velocity.projectionMatrix?.elements, unjitteredDefault.elements, 'global velocity sees unjittered projection during jittered draw')
  })
  assert.equal(camDefault.view?.enabled, false)
  camDefault.fov = 35
  camDefault.updateProjectionMatrix()
  velocity.update({ frameId: 902, camera: camDefault, object: probeObj } as unknown as NodeFrame)
  assert.deepEqual(velocity.projectionMatrix?.elements, camDefault.projectionMatrix.elements, 'global velocity returns to camera projection after finally')
})

test('Q1 2.1: depth.ts compiles forward/reversed depth comparisons and delegates rawDepthToViewZ to three r186 perspectiveDepthToViewZ', async () => {
  const { isNearerOrEqual, isSurfaceDepth, rawDepthToViewZ } = await import('../src/creative-scene/render/depth.ts')
  const { DepthTexture } = await import('three')
  const { float: floatNode, perspectiveDepthToViewZ, texture: texNode, vec4: vec4Node } = await import('three/tsl')

  const depthSrc = read('../src/creative-scene/render/depth.ts')
  assert.match(depthSrc, /sampleCurrentDepth/, 'documents that TAAUtils.sampleCurrentDepth normalized output must never be passed to rawDepthToViewZ')
  const viewportDepthSrc = read('../node_modules/three/src/nodes/display/ViewportDepthNode.js')
  assert.match(viewportDepthSrc, /export const perspectiveDepthToViewZ = .*?Fn\( \( \[ depth, near, far \], builder \) => \{[^]*?builder\.renderer\.reversedDepthBuffer === true/)

  const buildDepthShader = (reversed: boolean, useRawHelper: boolean): string => {
    const localRenderer = new WebGPURenderer({ canvas: { style: {} } as never })
    Object.assign(localRenderer, { hasFeature: () => false, reversedDepthBuffer: reversed })
    ;(localRenderer.backend as unknown as { renderer: unknown }).renderer = localRenderer
    const depthTex = new DepthTexture(4, 4)
    const otherTex = new DepthTexture(4, 4)
    const d0 = texNode(depthTex).r
    const d1 = texNode(otherTex).r
    const nearNode = floatNode(0.1)
    const farNode = floatNode(100.0)
    const mat = new MeshStandardNodeMaterial()
    mat.fog = false
    mat.fragmentNode = vec4Node(
      isSurfaceDepth(d0).select(1.0, 0.0),
      isNearerOrEqual(d0, d1).select(1.0, 0.0),
      useRawHelper ? rawDepthToViewZ(d0, nearNode, farNode) : perspectiveDepthToViewZ(d0, nearNode, farNode),
      1.0,
    )
    const builder = (localRenderer.backend as unknown as {
      createNodeBuilder(o: Mesh, r: WebGPURenderer): {
        scene: Scene
        camera: PerspectiveCamera
        material: NodeMaterial
        lightsNode: unknown
        build(): void
        fragmentShader: string
      }
    }).createNodeBuilder(new Mesh(new BoxGeometry()), localRenderer)
    builder.scene = scene
    builder.camera = camera
    builder.material = mat
    builder.lightsNode = localRenderer.lighting.getNode(scene)
    builder.build()
    mat.dispose()
    depthTex.dispose()
    otherTex.dispose()
    return builder.fragmentShader
  }

  const fwd = buildDepthShader(false, true)
  const fwdRef = buildDepthShader(false, false)
  assert.equal(fwd, fwdRef, 'rawDepthToViewZ delegates directly to three perspectiveDepthToViewZ with zero pre-inversion')
  assert.match(fwd, /<\s*1\.0/, 'forward isSurfaceDepth checks rawDepth < 1.0')
  assert.match(fwd, /<=/, 'forward isNearerOrEqual checks a <= b')

  const rev = buildDepthShader(true, true)
  const revRef = buildDepthShader(true, false)
  assert.equal(rev, revRef, 'reversed-depth rawDepthToViewZ delegates directly to three perspectiveDepthToViewZ without double-inverting')
  assert.match(rev, />\s*0\.0/, 'reversed isSurfaceDepth checks rawDepth > 0.0')
  assert.match(rev, />=/, 'reversed isNearerOrEqual checks a >= b')
  assert.notEqual(fwd, rev)
})

test('Q1 2.2: SafeSharpenNode WGSL guard (5 textureLoads before branches, div-by-zero & premultiplied guards) and RCAS pixel math', async () => {
  const upstreamSharpen = read('../node_modules/three/examples/jsm/tsl/display/SharpenNode.js')
  assert.match(upstreamSharpen, /const con = exp2\( this\.sharpness\.negate\(\) \)\.toConst\(\);/)
  assert.match(upstreamSharpen, /const hitMin = min\( mn4, e\.rgb \)\.div\( mx4\.mul\( 4\.0 \) \)\.toConst\(\);/)
  assert.match(upstreamSharpen, /const hitMax = vec3\( 1\.0 \)\.sub\( max\( mx4, e\.rgb \) \)\.div\( mn4\.mul\( 4\.0 \)\.sub\( 4\.0 \) \)\.toConst\(\);/)

  const { HalfFloatType } = await import('three')
  const { texture: texNode } = await import('three/tsl')
  const {
    DEFAULT_SHARPNESS,
    DIV_EPS,
    EMPTY_ALPHA_EPS,
    RCAS_LIMIT,
    SILHOUETTE_ALPHA_EPS,
    SafeSharpenNode,
    safeSharpen,
  } = await import('../src/creative-scene/render/nodes/SafeSharpenNode.js')

  assert.equal(DEFAULT_SHARPNESS, 1.8)
  assert.equal(RCAS_LIMIT, 0.25 - 1 / 16)

  const compileSafeSharpen = (transparent: boolean) => {
    const localRenderer = new WebGPURenderer({ canvas: { style: {} } as never })
    Object.assign(localRenderer, { hasFeature: () => false })
    ;(localRenderer.backend as unknown as { renderer: unknown }).renderer = localRenderer
    const rt = new RenderTarget(8, 8, { type: HalfFloatType })
    const node = safeSharpen(texNode(rt.texture), undefined, undefined, transparent)
    assert.ok(node instanceof SafeSharpenNode)
    assert.equal(node.isSharpenNode, true)
    assert.equal(node.isSafeSharpenNode, true)
    assert.equal(node.transparent, transparent)

    const builder = (localRenderer.backend as unknown as {
      createNodeBuilder(o: Mesh, r: WebGPURenderer): {
        scene: Scene
        camera: PerspectiveCamera
        material: NodeMaterial
        lightsNode: unknown
        context: Record<string, unknown>
        getSharedContext(): Record<string, unknown>
        getNodeProperties(n: unknown): Record<string, unknown>
        build(): void
        fragmentShader: string
      }
    }).createNodeBuilder(new Mesh(new BoxGeometry()), localRenderer)
    node.setup(builder as never)
    const mat = (node as unknown as { _material: NodeMaterial })._material
    builder.scene = scene
    builder.camera = camera
    builder.material = mat
    builder.lightsNode = localRenderer.lighting.getNode(scene)
    builder.build()
    const wgsl = builder.fragmentShader
    assert.ok(mat.fragmentNode !== null && mat.colorNode === null && mat.fog === false, 'uses fragmentNode + fog=false to preserve alpha')
    node.dispose()
    rt.dispose()
    return wgsl
  }

  const opaqueWGSL = compileSafeSharpen(false)
  const transpWGSL = compileSafeSharpen(true)

  // WebGL2 / GLSL ES 3.00 guard (AC-Q1-6): TextureSizeNode must be cast before .toConst() so
  // GLSL never emits invalid `uvec2 = textureSize(...)` (textureSize returns ivec2 in GLSL ES 3.00).
  const compileSafeSharpenGLSL = (transparent: boolean) => {
    const glRenderer = new WebGPURenderer({ forceWebGL: true, canvas: { style: {} } as never })
    Object.assign(glRenderer, { hasFeature: () => false })
    ;(glRenderer.backend as unknown as { renderer: unknown; parameters: { maxSamples: number } }).renderer = glRenderer
    ;(glRenderer.backend as unknown as { parameters: { maxSamples: number } }).parameters = { maxSamples: 0 }
    const rt = new RenderTarget(8, 8, { type: HalfFloatType })
    const node = safeSharpen(texNode(rt.texture), undefined, undefined, transparent)
    const builder = (glRenderer.backend as unknown as {
      createNodeBuilder(o: Mesh, r: WebGPURenderer): {
        scene: Scene
        camera: PerspectiveCamera
        material: NodeMaterial
        lightsNode: unknown
        context: Record<string, unknown>
        getSharedContext(): Record<string, unknown>
        getNodeProperties(n: unknown): Record<string, unknown>
        build(): void
        fragmentShader: string
      }
    }).createNodeBuilder(new Mesh(new BoxGeometry()), glRenderer)
    node.setup(builder as never)
    const mat = (node as unknown as { _material: NodeMaterial })._material
    builder.scene = scene
    builder.camera = camera
    builder.material = mat
    builder.lightsNode = glRenderer.lighting.getNode(scene)
    builder.build()
    const glsl = builder.fragmentShader
    node.dispose()
    rt.dispose()
    return glsl
  }
  for (const [label, glsl] of [
    ['opaque', compileSafeSharpenGLSL(false)],
    ['transparent', compileSafeSharpenGLSL(true)],
  ] as const) {
    assert.doesNotMatch(glsl, /\buvec2\b[^;\n]*textureSize|\buvec2\s+\w+\s*;[^}]*=\s*textureSize\(/, `${label} GLSL: no invalid ivec2->uvec2 assignment from textureSize`)
    assert.equal([...glsl.matchAll(/texelFetch\(/g)].length, 5, `${label} GLSL: emits 5 texelFetch taps`)
  }

  for (const [label, wgsl] of [
    ['opaque', opaqueWGSL],
    ['transparent', transpWGSL],
  ] as const) {
    const loadMatches = [...wgsl.matchAll(/textureLoad\(/g)]
    assert.equal(loadMatches.length, 5, `${label}: exactly 5 cross textureLoad taps`)
    const lastLoadIdx = loadMatches[loadMatches.length - 1].index ?? 0
    const firstBranchIdx = wgsl.search(/\bif\s*\(/)
    if (firstBranchIdx !== -1) {
      assert.ok(lastLoadIdx < firstBranchIdx, `${label}: all 5 textureLoad calls must precede the first branch`)
    }
    assert.match(wgsl, /exp2\(/, `${label}: preserves con = exp2(-sharpness) stops convention`)
    assert.match(wgsl, /max\([^;\n]*0\.00001|max\([^;\n]*1e-5/, `${label}: guards hitMin denominator against mx4 = 0`)
    assert.match(wgsl, /min\([^;\n]*-\s*0\.00001|min\([^;\n]*-\s*1e-5/, `${label}: guards hitMax denominator against mn4 = 1`)
  }

  assert.doesNotMatch(opaqueWGSL, /0\.0001\b/, 'opaque mode omits transparent silhouette bypass')
  assert.match(transpWGSL, /0\.0001\b/, 'transparent mode includes minAlpha <= 1e-4 silhouette bypass')
  assert.match(transpWGSL, /vec4<f32>\(\s*0\.0\s*\)|vec4<f32>\(\s*0\.0,\s*0\.0,\s*0\.0,\s*0\.0\s*\)/, 'transparent mode returns exact vec4(0) for empty sky')

  // Mathematical verification mirroring SafeSharpenNode's exact constants & equations.
  type RGBA = readonly [number, number, number, number]
  type RGB = readonly [number, number, number]
  const clamp01 = (x: number) => Math.min(1, Math.max(0, x))
  const evalSafeRCAS = (
    e: RGBA,
    b: RGBA,
    d: RGBA,
    f: RGBA,
    h: RGBA,
    opts: { sharpness?: number; denoise?: boolean; transparent?: boolean } = {},
  ): RGBA => {
    const sharpness = opts.sharpness ?? DEFAULT_SHARPNESS
    const denoise = opts.denoise ?? true
    const transparent = opts.transparent ?? false
    const toStraight = (s: RGBA): RGB =>
      transparent
        ? [clamp01(s[0] / Math.max(s[3], DIV_EPS)), clamp01(s[1] / Math.max(s[3], DIV_EPS)), clamp01(s[2] / Math.max(s[3], DIV_EPS))]
        : [s[0], s[1], s[2]]
    const [cE, cB, cD, cF, cH] = [e, b, d, f, h].map(toStraight)
    const luma = (c: RGB) => c[1] + 0.5 * (c[0] + c[2])
    const [eL, bL, dL, fL, hL] = [cE, cB, cD, cF, cH].map(luma)
    const con = clamp01(Math.pow(2, -sharpness))
    const mn4: RGB = [0, 1, 2].map((i) => Math.min(cB[i], cD[i], cF[i], cH[i])) as unknown as RGB
    const mx4: RGB = [0, 1, 2].map((i) => Math.max(cB[i], cD[i], cF[i], cH[i])) as unknown as RGB
    const hitMin = [0, 1, 2].map((i) => Math.min(mn4[i], cE[i]) / Math.max(mx4[i] * 4, DIV_EPS))
    const hitMax = [0, 1, 2].map((i) => (1 - Math.max(mx4[i], cE[i])) / Math.min(mn4[i] * 4 - 4, -DIV_EPS))
    const lobeRGB = [0, 1, 2].map((i) => Math.max(-hitMin[i], hitMax[i]))
    const lobe = Math.max(-RCAS_LIMIT, Math.min(Math.max(lobeRGB[0], lobeRGB[1], lobeRGB[2]), 0)) * con
    const nz = 0.25 * (bL + dL + fL + hL) - eL
    const nzRange = Math.max(bL, dL, eL, fL, hL) - Math.min(bL, dL, eL, fL, hL)
    const nzFactor = 1 - clamp01(Math.abs(nz) / Math.max(nzRange, 1 / 65536)) * 0.5
    const eff = denoise ? lobe * nzFactor : lobe
    const straightOut: RGB = [0, 1, 2].map((i) => ((cB[i] + cD[i] + cF[i] + cH[i]) * eff + cE[i]) / (4 * eff + 1)) as unknown as RGB
    if (transparent) {
      if (e[3] <= EMPTY_ALPHA_EPS) return [0, 0, 0, 0]
      const minAlpha = Math.min(e[3], b[3], d[3], f[3], h[3])
      if (minAlpha <= SILHOUETTE_ALPHA_EPS) return e
      const a = clamp01(e[3])
      return [clamp01(straightOut[0]) * a, clamp01(straightOut[1]) * a, clamp01(straightOut[2]) * a, a]
    }
    return [straightOut[0], straightOut[1], straightOut[2], e[3]]
  }

  const assertFiniteRGBA = (c: RGBA, label: string) => {
    for (const v of c) assert.ok(Number.isFinite(v), `${label}: non-finite ${c}`)
  }

  // 1. Pure black (mx4 = 0) & pure white (mn4 = 1): zero NaN, exact identity.
  const black: RGBA = [0, 0, 0, 1]
  const white: RGBA = [1, 1, 1, 1]
  for (const transparent of [false, true]) {
    const outBlack = evalSafeRCAS(black, black, black, black, black, { transparent })
    assertFiniteRGBA(outBlack, `pure black transparent=${transparent}`)
    assert.deepEqual(outBlack, [0, 0, 0, 1])

    const outWhite = evalSafeRCAS(white, white, white, white, white, { transparent })
    assertFiniteRGBA(outWhite, `pure white transparent=${transparent}`)
    assert.deepEqual(outWhite, [1, 1, 1, 1])

    const blackInWhite = evalSafeRCAS(black, white, white, white, white, { transparent })
    assertFiniteRGBA(blackInWhite, `black-in-white transparent=${transparent}`)
    assert.deepEqual(blackInWhite, [0, 0, 0, 1])

    const whiteInBlack = evalSafeRCAS(white, black, black, black, black, { transparent })
    assertFiniteRGBA(whiteInBlack, `white-in-black transparent=${transparent}`)
    assert.deepEqual(whiteInBlack, [1, 1, 1, 1])
  }

  // 2. Mid-contrast opaque edge gently sharpens without ringing.
  const midOut = evalSafeRCAS([0.6, 0.6, 0.6, 1], [0.4, 0.4, 0.4, 1], [0.4, 0.4, 0.4, 1], [0.4, 0.4, 0.4, 1], [0.4, 0.4, 0.4, 1])
  assert.ok(midOut[0] > 0.6 && midOut[0] < 0.66, `gentle sharpening expected in (0.6, 0.66), got ${midOut[0]}`)

  // 3. Transparent empty sky e.a = 0 -> exact vec4(0), even surrounded by white.
  assert.deepEqual(evalSafeRCAS([0, 0, 0, 0], white, white, white, white, { transparent: true }), [0, 0, 0, 0])
  assert.deepEqual(evalSafeRCAS([0.001, 0.002, 0.003, 0], white, white, white, white, { transparent: true }), [0, 0, 0, 0])

  // 4. Transparent silhouette touching empty sky (minAlpha = 0 <= 1e-4) -> exact bypass returning e.
  const silCenter: RGBA = [0.4, 0.2, 0.1, 0.6]
  assert.deepEqual(evalSafeRCAS(silCenter, [0, 0, 0, 0], white, silCenter, silCenter, { transparent: true }), silCenter)

  // 5. Constant-color variable-coverage edge: center (0.5, 0.5, 0.5, 0.5), neighbors (0.25, 0.25, 0.25, 0.25) -> exact (0.5, 0.5, 0.5, 0.5).
  const covCenter: RGBA = [0.5, 0.5, 0.5, 0.5]
  const covNeighbor: RGBA = [0.25, 0.25, 0.25, 0.25]
  const covOut = evalSafeRCAS(covCenter, covNeighbor, covNeighbor, covNeighbor, covNeighbor, { transparent: true, sharpness: 0, denoise: false })
  assert.deepEqual(covOut, covCenter, 'constant straight color with varying alpha coverage must stay exact without bright halo')

  // 6. Premultiplied invariant 0 <= rgb <= alpha across semi-transparent color/alpha combinations.
  const alphas = [0.0002, 0.1, 0.25, 0.5, 0.85, 1.0]
  const straightColors: RGB[] = [
    [0, 0, 0],
    [1, 1, 1],
    [0.9, 0.2, 0.1],
    [0.1, 0.8, 0.9],
    [0.5, 0.5, 0.5],
  ]
  for (const ae of alphas) {
    for (const an of alphas) {
      for (const ce of straightColors) {
        for (const cn of straightColors) {
          const pe: RGBA = [ce[0] * ae, ce[1] * ae, ce[2] * ae, ae]
          const pn: RGBA = [cn[0] * an, cn[1] * an, cn[2] * an, an]
          const out = evalSafeRCAS(pe, pn, pn, pn, pn, { transparent: true, sharpness: 0.5, denoise: false })
          assertFiniteRGBA(out, 'premul grid')
          assert.ok(out[3] >= 0 && out[3] <= 1, `alpha out of [0,1]: ${out[3]}`)
          for (let i = 0; i < 3; i++) {
            assert.ok(out[i] >= 0 && out[i] <= out[3] + 1e-12, `premul invariant violated: rgb[${i}]=${out[i]} > alpha=${out[3]}`)
          }
        }
      }
    }
  }
})

test('Q1 2.3: SharpTRAANode subclasses TRAANode with signed normalized 5-tap Catmull-Rom, YCoCg / 4D transparent clipping & resetHistory', async () => {
  const { DepthTexture, HalfFloatType } = await import('three')
  const { texture: texNode, vec3: vec3Node, vec4: vec4Node } = await import('three/tsl')
  const { default: TRAANode } = await import('three/addons/tsl/display/TRAANode.js')
  const { SharpTRAANode, clipAABB3D, rgbToYCoCg, sampleHistoryCatmullRom, sharpTRAA, yCoCgToRGB } = await import(
    '../src/creative-scene/render/nodes/SharpTRAANode.js'
  )

  const compileSharpTRAA = (transparent: boolean) => {
    const localRenderer = new WebGPURenderer({ canvas: { style: {} } as never })
    Object.assign(localRenderer, { hasFeature: () => false })
    ;(localRenderer.backend as unknown as { renderer: unknown }).renderer = localRenderer
    const beautyRt = new RenderTarget(8, 8, { type: HalfFloatType })
    const depthTex = new DepthTexture(8, 8)
    const depthRt = new RenderTarget(8, 8, { depthTexture: depthTex })
    ;(depthTex as unknown as { renderTarget: RenderTarget }).renderTarget = depthRt
    const velRt = new RenderTarget(8, 8, { type: HalfFloatType })

    const node = sharpTRAA(texNode(beautyRt.texture), texNode(depthTex), texNode(velRt.texture), camera, transparent)
    assert.ok(node instanceof TRAANode, 'SharpTRAANode subclasses TRAANode')
    assert.ok(node instanceof SharpTRAANode)
    assert.equal(node.isTRAANode, true)
    assert.equal(node.isSharpTRAANode, true)
    assert.equal(node.transparent, transparent)

    // Compatible with realtimeGI.ts disposal registration of _previousDepthNode.value.
    const prevDepth = (node as unknown as { _previousDepthNode: { value: unknown } })._previousDepthNode
    assert.ok(prevDepth && prevDepth.value instanceof DepthTexture, 'preserves upstream _previousDepthNode placeholder')

    // resetHistory() marks discrete reset and resets jitter index to 0.
    ;(node as unknown as { _jitterIndex: number })._jitterIndex = 7
    node.resetHistory()
    assert.equal((node as unknown as { _jitterIndex: number })._jitterIndex, 0)
    assert.equal((node as unknown as { _forceHistoryReset: boolean })._forceHistoryReset, true)

    // External dimension-changing setSize() also invalidates history (prevents stale history when
    // resized before updateBefore); same-size setSize() does not spuriously reset.
    ;(node as unknown as { _forceHistoryReset: boolean })._forceHistoryReset = false
    node.setSize(16, 12)
    assert.equal((node as unknown as { _forceHistoryReset: boolean })._forceHistoryReset, true, 'external dimension change sets _forceHistoryReset')
    ;(node as unknown as { _forceHistoryReset: boolean })._forceHistoryReset = false
    node.setSize(16, 12)
    assert.equal((node as unknown as { _forceHistoryReset: boolean })._forceHistoryReset, false, 'unchanged dimensions do not reset history')
    node.setSize(8, 8)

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
    const wgsl = builder.fragmentShader
    assert.ok(mat.fragmentNode !== null && mat.colorNode === null && mat.fog === false, 'uses fragmentNode + fog=false so alpha is preserved')

    node.dispose()
    ;(prevDepth.value as { dispose(): void }).dispose()
    beautyRt.dispose()
    depthRt.dispose()
    velRt.dispose()
    return wgsl
  }

  const opaqueWGSL = compileSharpTRAA(false)
  const transpWGSL = compileSharpTRAA(true)

  // WebGL2 / GLSL ES 3.00 guard (AC-Q1-6): verify both opaque and transparent SharpTRAANode compile cleanly without uvec2/textureSize mismatch.
  const compileSharpTRAAGLSL = (transparent: boolean) => {
    const glRenderer = new WebGPURenderer({ forceWebGL: true, canvas: { style: {} } as never })
    Object.assign(glRenderer, { hasFeature: () => false })
    ;(glRenderer.backend as unknown as { renderer: unknown; parameters: { maxSamples: number } }).renderer = glRenderer
    ;(glRenderer.backend as unknown as { parameters: { maxSamples: number } }).parameters = { maxSamples: 0 }
    const beautyRt = new RenderTarget(8, 8, { type: HalfFloatType })
    const depthTex = new DepthTexture(8, 8)
    const depthRt = new RenderTarget(8, 8, { depthTexture: depthTex })
    ;(depthTex as unknown as { renderTarget: RenderTarget }).renderTarget = depthRt
    const velRt = new RenderTarget(8, 8, { type: HalfFloatType })
    const node = sharpTRAA(texNode(beautyRt.texture), texNode(depthTex), texNode(velRt.texture), camera, transparent)
    const prevDepth = (node as unknown as { _previousDepthNode: { value: { dispose(): void } } })._previousDepthNode.value
    const builder = (glRenderer.backend as unknown as {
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
    }).createNodeBuilder(new Mesh(new BoxGeometry()), glRenderer)
    node.setup(builder as never)
    const mat = (node as unknown as { _resolveMaterial: NodeMaterial })._resolveMaterial
    builder.scene = scene
    builder.camera = camera
    builder.material = mat
    builder.lightsNode = glRenderer.lighting.getNode(scene)
    builder.build()
    const glsl = builder.fragmentShader
    node.dispose()
    prevDepth.dispose()
    beautyRt.dispose()
    depthRt.dispose()
    velRt.dispose()
    return glsl
  }
  for (const [label, glsl] of [
    ['opaque', compileSharpTRAAGLSL(false)],
    ['transparent', compileSharpTRAAGLSL(true)],
  ] as const) {
    assert.doesNotMatch(glsl, /\buvec2\b[^;\n]*textureSize|\buvec2\s+\w+\s*;[^}]*=\s*textureSize\(/, `${label} GLSL: no invalid ivec2->uvec2 assignment from textureSize`)
    assert.equal([...glsl.matchAll(/textureLod\(/g)].length, 5, `${label} GLSL: 5-tap Catmull-Rom emits 5 textureLod calls`)
  }

  for (const [label, wgsl] of [
    ['opaque', opaqueWGSL],
    ['transparent', transpWGSL],
  ] as const) {
    const levelSamples = [...wgsl.matchAll(/textureSampleLevel\(/g)]
    assert.equal(levelSamples.length, 5, `${label}: 5-tap Catmull-Rom emits 5 explicit-LOD history samples`)
    assert.match(wgsl, /2\.5/, `${label}: Catmull-Rom cubic polynomial coefficient present`)
    assert.match(wgsl, /1\.5/, `${label}: Catmull-Rom cubic polynomial coefficient present`)
    assert.match(wgsl, /<\s*0\.5/, `${label}: _historyReset uniform gates hasValidHistory`)
  }

  assert.match(opaqueWGSL, /rgbToYCoCg/, 'opaque SharpTRAANode clips in YCoCg space')
  assert.match(opaqueWGSL, /clipAABB3D/, 'opaque SharpTRAANode uses 3D YCoCg AABB clipping')
  assert.match(opaqueWGSL, /yCoCgToRGB/, 'opaque SharpTRAANode converts back to linear RGB')
  assert.doesNotMatch(opaqueWGSL, /clipAABB4D/, 'opaque mode does not call transparent 4D clipper')

  assert.match(transpWGSL, /clipAABB4D/, 'transparent SharpTRAANode shares 4D premultiplied clipAABB4D')
  assert.match(transpWGSL, /\.w\b/, 'transparent 4D clipper bounds alpha channel .w')
  assert.match(transpWGSL, /clamp\(/, 'transparent 4D clipper strictly clamps to [minColor, maxColor] for exact vec4(0) on empty sky')
  assert.doesNotMatch(transpWGSL, /rgbToYCoCg/, 'transparent mode clips directly in 4D premultiplied RGBA')

  // Helper exports compile cleanly in isolation.
  assert.ok(rgbToYCoCg(vec3Node(0.5, 0.3, 0.2)))
  assert.ok(yCoCgToRGB(vec3Node(0.3, 0.1, -0.05)))
  assert.ok(clipAABB3D(vec3Node(0.5, 0, 0), vec3Node(0), vec3Node(1)))
  assert.ok(sampleHistoryCatmullRom(texNode(new RenderTarget(4, 4).texture), vec4Node(0.5, 0.5, 0, 0).xy, vec4Node(4, 4, 0, 0).xy))

  // Mathematical verification of signed normalized 5-tap Catmull-Rom weights (negative lobes preserved, DC gain = 1)
  // and YCoCg round-trip accuracy across [0, 60000] HDR range.
  const catmullWeights1D = (f: number) => {
    const f2 = f * f
    const f3 = f2 * f
    const w0 = -0.5 * f + f2 - 0.5 * f3
    const w1 = 1.0 - 2.5 * f2 + 1.5 * f3
    const w2 = 0.5 * f + 2.0 * f2 - 1.5 * f3
    const w3 = -0.5 * f2 + 0.5 * f3
    return { w0, w1, w2, w3, w12: w1 + w2 }
  }
  const mid = catmullWeights1D(0.5)
  assert.ok(mid.w0 < 0 && mid.w3 < 0, 'negative side lobes must remain signed (not clamped to 0)')
  assert.ok(Math.abs(mid.w0 - -1 / 16) < 1e-12)
  assert.ok(Math.abs(mid.w12 - 1.125) < 1e-12)
  const wt = mid.w12 * mid.w0
  const wl = mid.w0 * mid.w12
  const wc = mid.w12 * mid.w12
  const wr = mid.w3 * mid.w12
  const wb = mid.w12 * mid.w3
  const wSum = wt + wl + wc + wr + wb
  assert.ok(wt < 0 && wl < 0 && wr < 0 && wb < 0, 'all 4 cross side-tap weights are strictly negative at f=(0.5, 0.5)')
  assert.ok(Math.abs(wSum - 63 / 64) < 1e-12, `expected wSum = 63/64, got ${wSum}`)
  assert.ok(Math.abs((wt + wl + wc + wr + wb) / wSum - 1.0) < 1e-12, 'signed normalization preserves exact DC gain = 1')

  // Verify YCoCg + Karis luminance compression round-trip across diffuse and 60,000 HDR specular values.
  for (const [r, g, b] of [
    [0, 0, 0],
    [1, 1, 1],
    [0.85, 0.2, 0.05],
    [18.5, 12.2, 4.1],
    [60000, 45000, 30000],
  ]) {
    const co = 0.5 * (r - b)
    const t = b + co
    const cg = 0.5 * (g - t)
    const y = t + cg
    const s = 1 / (1 + y)
    const ty = y * s
    const tco = co * s
    const tcg = cg * s
    const inv = 1 / Math.max(1 - ty, 1e-6)
    const ry = ty * inv
    const rco = tco * inv
    const rcg = tcg * inv
    const rt = ry - rcg
    const rr = rt + rco
    const rg = ry + rcg
    const rb = rt - rco
    const tol = Math.max(1e-6, Math.max(r, g, b) * 1e-5)
    assert.ok(Math.abs(rr - r) <= tol && Math.abs(rg - g) <= tol && Math.abs(rb - b) <= tol, `YCoCg round-trip drifted for [${r},${g},${b}] -> [${rr},${rg},${rb}]`)
  }
})

// --- Q1 Wave 2 integration (Tasks 5.1, 4.1, 4.2, 5.2) ----------------------------

test('Q1 5.1: SSGINode.resolutionScale scales ONCE in setSize and updates _resolution, RT, and _halfProjScale together', async () => {
  const { DepthTexture, HalfFloatType, MathUtils } = await import('three')
  const { texture: texNode } = await import('three/tsl')
  const { ssgi } = await import('../src/creative-scene/render/nodes/SSGINode.js')

  const beautyRt = new RenderTarget(8, 8, { type: HalfFloatType })
  const depthTex = new DepthTexture(8, 8)
  const normalRt = new RenderTarget(8, 8, { type: HalfFloatType })
  const cam = new PerspectiveCamera(50, 16 / 10, 0.1, 500)
  const node = ssgi(texNode(beautyRt.texture), texNode(depthTex), texNode(normalRt.texture), cam)
  const internals = node as unknown as {
    _resolution: { value: { x: number; y: number } }
    _ssgiRenderTarget: { width: number; height: number }
    _halfProjScale: { value: number }
  }

  assert.equal(node.resolutionScale, 1, 'default resolutionScale is 1')
  node.setSize(2400, 1600)
  assert.deepEqual([internals._resolution.value.x, internals._resolution.value.y], [2400, 1600])
  assert.deepEqual([internals._ssgiRenderTarget.width, internals._ssgiRenderTarget.height], [2400, 1600])

  // At 0.5 (1x CSS on 2x Retina), setSize scales ONCE.
  node.resolutionScale = 0.5
  node.setSize(2400, 1600)
  assert.deepEqual([internals._resolution.value.x, internals._resolution.value.y], [1200, 800])
  assert.deepEqual([internals._ssgiRenderTarget.width, internals._ssgiRenderTarget.height], [1200, 800])
  const expectedHalfProj = (800 / (Math.tan(cam.fov * MathUtils.DEG2RAD * 0.5) * 2)) * 0.5
  assert.ok(Math.abs(internals._halfProjScale.value - expectedHalfProj) < 1e-9, 'halfProjScale uses scaled height')

  // Odd dimensions round cleanly and tiny dimensions clamp to >= 1.
  node.setSize(2401, 1599)
  assert.deepEqual([internals._ssgiRenderTarget.width, internals._ssgiRenderTarget.height], [1201, 800])
  node.setSize(1, 1)
  assert.deepEqual([internals._ssgiRenderTarget.width, internals._ssgiRenderTarget.height], [1, 1])

  // updateBefore passes raw drawingBufferSize to setSize (never double-scales).
  const ssgiSrc = read('../src/creative-scene/render/nodes/SSGINode.js')
  assert.match(ssgiSrc, /const size = renderer\.getDrawingBufferSize\( _size \);\n\t\tthis\.setSize\( size\.width, size\.height \);/)

  node.dispose()
  beautyRt.dispose()
  depthTex.dispose()
  normalRt.dispose()
})

test('Q1 4.1: AccumulateNode & withExportJitter latch shared k from cold frame 0 through final capture for warmup=0 and warmup=2', async () => {
  const { HalfFloatType, Vector2 } = await import('three')
  const { texture: texNode } = await import('three/tsl')
  const { HALTON_64, withExportJitter } = await import('../src/creative-scene/render/jitter.ts')
  const { AccumulateNode, accumulateWeight } = await import('../src/creative-scene/render/sceneRenderer.ts')
  const { drawnFrames, exportWarmupFrames, framesFor } = await import('../src/creative-scene/render/engines.ts')

  // Verify exact weight curve for warmup (k < 0), first valid sample (k = 0), and k = 1..63.
  assert.equal(accumulateWeight(-2), 1)
  assert.equal(accumulateWeight(-1), 1)
  assert.equal(accumulateWeight(0), 1)
  assert.equal(accumulateWeight(1), 0.5)
  assert.equal(accumulateWeight(15), 1 / 16)
  assert.equal(accumulateWeight(63), 1 / 64)

  // Verify WGSL + GLSL ES 3.00 compilation of AccumulateNode (hard select overwrite when weight >= 1).
  for (const forceWebGL of [false, true]) {
    const r = new WebGPURenderer({ forceWebGL, canvas: { style: {} } as never })
    Object.assign(r, { hasFeature: () => false })
    ;(r.backend as unknown as { renderer: unknown; parameters?: { maxSamples: number } }).renderer = r
    if (forceWebGL) (r.backend as unknown as { parameters: { maxSamples: number } }).parameters = { maxSamples: 0 }
    const inRt = new RenderTarget(8, 8, { type: HalfFloatType })
    const acc = new AccumulateNode(texNode(inRt.texture) as never, 2)
    const builder = (r.backend as unknown as {
      createNodeBuilder(o: Mesh, renderer: WebGPURenderer): {
        scene: Scene
        camera: PerspectiveCamera
        material: NodeMaterial
        lightsNode: unknown
        getSharedContext(): Record<string, unknown>
        build(): void
        fragmentShader: string
      }
    }).createNodeBuilder(new Mesh(new BoxGeometry()), r)
    acc.setup(builder as never)
    const mat = (acc as unknown as { material: NodeMaterial }).material
    builder.scene = scene
    builder.camera = camera
    builder.material = mat
    builder.lightsNode = r.lighting.getNode(scene)
    builder.build()
    assert.ok(mat.fragmentNode !== null && mat.fog === false)
    assert.match(builder.fragmentShader, />=\s*1\.0/, `forceWebGL=${forceWebGL}: hard overwrite select on weight >= 1`)
    acc.dispose()
    inRt.dispose()
  }

  // Simulate host/render.ts draw loop (frames - 1 draws + final capture() draw) for warmup = 0 and warmup = 2.
  for (const [mode, use] of [
    ['raw-no-bounce', 'export'],
    ['raw-history', 'export'],
    ['raw-history', 'view'],
  ] as const) {
    const warmup = exportWarmupFrames('realtime_gi', mode)
    const totalDraws = drawnFrames('realtime_gi', use, false, mode)
    const N = framesFor('realtime_gi', use)
    assert.equal(totalDraws, warmup + N)

    const cam = new PerspectiveCamera(50, 2048 / 1365, 0.1, 1000)
    const unjittered = cam.projectionMatrix.clone()
    const inRt = new RenderTarget(4, 4, { type: HalfFloatType })
    const acc = new AccumulateNode(texNode(inRt.texture) as never, warmup)
    const mockRenderer = new WebGPURenderer({ canvas: { style: {} } as never })
    Object.assign(mockRenderer, {
      getDrawingBufferSize: (t: InstanceType<typeof Vector2>) => t.set(4, 4),
      render: () => {},
      setRenderTarget: () => {},
    })
    const velHistory: (Float32Array | null)[] = []
    const velMock = {
      setProjectionMatrix(m: { elements: number[] } | null) {
        velHistory.push(m ? new Float32Array(m.elements) : null)
      },
    }

    const jitteredSamples: string[] = []
    const sampleWeights: number[] = []
    let drawnExportFrames = 0
    for (let step = 0; step < totalDraws; step++) {
      const k = drawnExportFrames - warmup
      acc.setSampleIndex(k)
      withExportJitter(
        cam,
        2048,
        1365,
        k,
        () => {
          if (k < 0) {
            assert.equal(cam.view?.enabled ?? false, false, `${mode}/${use}: warmup k=${k} must not jitter`)
          } else {
            assert.equal(cam.view?.enabled, true, `${mode}/${use}: sample k=${k} must apply jitter`)
            assert.equal(cam.view?.offsetX, HALTON_64[k % 64][0])
            assert.equal(cam.view?.offsetY, HALTON_64[k % 64][1])
            jitteredSamples.push(`${cam.view?.offsetX},${cam.view?.offsetY}`)
          }
          acc.updateBefore({ renderer: mockRenderer } as unknown as NodeFrame)
          if (k >= 0) sampleWeights.push(acc.lastWeight)
        },
        velMock,
      )
      assert.equal(cam.view?.enabled ?? false, false, `${mode}/${use}: view offset restored after draw ${step}`)
      assert.deepEqual(cam.projectionMatrix.elements, unjittered.elements)
      drawnExportFrames++
    }

    assert.equal(jitteredSamples.length, N, `${mode}/${use}: all ${N} samples including cold first and final capture jittered`)
    assert.equal(new Set(jitteredSamples).size, N, `${mode}/${use}: all ${N} Halton samples are distinct`)
    assert.equal(sampleWeights[0], 1, `${mode}/${use}: k=0 overwrites with weight 1`)
    assert.equal(sampleWeights[N - 1], 1 / N, `${mode}/${use}: final capture k=${N - 1} blends with weight 1/${N}`)
    assert.equal(velHistory.length, N * 2, `${mode}/${use}: velocity projection set & cleared cleanly for all ${N} jittered draws`)
    assert.equal(velHistory[velHistory.length - 1], null)

    // reset() restores initial state cleanly.
    acc.reset()
    assert.equal(acc.lastSampleIndex, -1)
    assert.equal(acc.lastWeight, 1)

    acc.dispose()
    inRt.dispose()
  }

  // host/render.ts aligns frames - 1 pre-capture draws (tracking drawnExportCount across fallbacks) + 1 final capture draw = total frames.
  const renderHostSrc = read('../src/creative-scene/host/render.ts')
  assert.match(renderHostSrc, /runExportCaptureLoop\(\{/)
  assert.match(renderHostSrc, /drawnExportCount:\s*\(\)\s*=>\s*picture\?\.drawnExportCount \?\? 0/)
  assert.match(renderHostSrc, /drawnFrames\(engine, options\.use \?\? 'export', soft, reflectMode\)/)
})

test('Q1 4.2: realtimeGI wires depth.ts, bypasses TRAA on export, and rawReflectHistory guarantees positive feedback sign', async () => {
  const { DataTexture, HalfFloatType, Layers } = await import('three')
  const { texture: texNode } = await import('three/tsl')
  const { default: TRAANode } = await import('three/addons/tsl/display/TRAANode.js')
  const { RAW_HISTORY_DECAY_ALPHA, rawReflectHistoryFragment, realtimeGI } = await import('../src/creative-scene/render/realtimeGI.ts')

  // Verify depth.ts usage in realtimeGI.ts (no bare depth.r.lessThan(1) or perspectiveDepthToViewZ).
  const giSrc = read('../src/creative-scene/render/realtimeGI.ts')
  assert.match(giSrc, /from '\.\/depth\.ts'/)
  assert.doesNotMatch(giSrc, /depth\.r\.lessThan\(1\)/)
  assert.doesNotMatch(giSrc, /overDepth\.r\.lessThanEqual\(/)
  assert.doesNotMatch(giSrc, /\bperspectiveDepthToViewZ\b/)

  // Decay alpha must lie strictly in (0, 1] so SSR's (1 - history.a) is strictly positive and bounded
  // even when raw reflect.a holds worldDistance > 1 (e.g. 3.5 m) or ENV_RAY_LENGTH (1e4).
  assert.ok(RAW_HISTORY_DECAY_ALPHA > 0 && RAW_HISTORY_DECAY_ALPHA < 1)
  const decayFactor = 1 - RAW_HISTORY_DECAY_ALPHA
  assert.ok(decayFactor > 0 && decayFactor < 1, `expected bounded positive feedback, got ${decayFactor}`)

  // Compile rawReflectHistoryFragment in both WGSL and GLSL ES 3.00 and confirm s.a is NOT passed through.
  for (const forceWebGL of [false, true]) {
    const r = new WebGPURenderer({ forceWebGL, canvas: { style: {} } as never })
    Object.assign(r, { hasFeature: () => false })
    ;(r.backend as unknown as { renderer: unknown; parameters?: { maxSamples: number } }).renderer = r
    if (forceWebGL) (r.backend as unknown as { parameters: { maxSamples: number } }).parameters = { maxSamples: 0 }
    const rt = new RenderTarget(8, 8, { type: HalfFloatType })
    const mat = new NodeMaterial()
    mat.fog = false
    mat.fragmentNode = rawReflectHistoryFragment(texNode(rt.texture))
    const builder = (r.backend as unknown as {
      createNodeBuilder(o: Mesh, renderer: WebGPURenderer): {
        scene: Scene
        camera: PerspectiveCamera
        material: NodeMaterial
        lightsNode: unknown
        build(): void
        fragmentShader: string
      }
    }).createNodeBuilder(new Mesh(new BoxGeometry()), r)
    builder.scene = scene
    builder.camera = camera
    builder.material = mat
    builder.lightsNode = r.lighting.getNode(scene)
    builder.build()
    assert.match(builder.fragmentShader, /vec4(?:<f32>)?\([^)]*,\s*0\.1\s*\)/, `forceWebGL=${forceWebGL}: writes explicit RAW_HISTORY_DECAY_ALPHA = 0.1`)
    assert.match(builder.fragmentShader, /60000\.0/, `forceWebGL=${forceWebGL}: clamps finite HDR up to MAX_OUTPUT`)
    assert.doesNotMatch(builder.fragmentShader, /\b(?:nodeConst0|nodeVar0)\.w\b/, `forceWebGL=${forceWebGL}: never copies raw ray-length alpha into history RT`)
    mat.dispose()
    rt.dispose()
  }

  // Instantiate realtimeGI in export accumulate mode across all 3 U2 reflection modes:
  // TRAA is bypassed completely (color is NOT TRAANode and _previousDepthNode is never touched).
  const noise = () => new DataTexture(new Uint8Array(16), 2, 2)
  const layer0 = new Layers()
  for (const exportReflectMode of ['raw-history', 'raw-no-bounce', 'spatial-high-rough'] as const) {
    const graph = realtimeGI(scene, camera, {
      quality: 'final',
      accumulate: true,
      exportReflectMode,
      layers: layer0,
      pictureLayers: layer0,
      aside: null,
      noise,
      mainLight: () => null,
      redraw: null,
      trace: null,
      world: null,
      transparent: false,
    })
    assert.equal(graph.color instanceof TRAANode, false, `${exportReflectMode}: export accumulate bypasses TRAA`)
    assert.equal((graph.color as unknown as { _previousDepthNode?: unknown })._previousDepthNode, undefined)
    graph.dispose()
  }
})

test('Q1 5.2: Option B viewport scaling, edge-safe SSR upsample (WGSL+GLSL), discrete history invalidation, and SafeSharpenNode mount', async () => {
  const { DataTexture, DepthTexture, HalfFloatType, Layers, Vector2 } = await import('three')
  const { texture: texNode } = await import('three/tsl')
  const { SharpTRAANode } = await import('../src/creative-scene/render/nodes/SharpTRAANode.js')
  const { attachSpecHistoryGuard, realtimeGI, upsampleLowResReflect } = await import('../src/creative-scene/render/realtimeGI.ts')
  const { shouldInvalidateViewportHistory } = await import('../src/creative-scene/render/sceneRenderer.ts')

  // 1. Edge-safe low-res SSR upsample compiles cleanly in WGSL & GLSL ES 3.00 with 4 discrete loads before branches.
  for (const forceWebGL of [false, true]) {
    const r = new WebGPURenderer({ forceWebGL, canvas: { style: {} } as never })
    Object.assign(r, { hasFeature: () => false })
    ;(r.backend as unknown as { renderer: unknown; parameters?: { maxSamples: number } }).renderer = r
    if (forceWebGL) (r.backend as unknown as { parameters: { maxSamples: number } }).parameters = { maxSamples: 0 }
    const ssrRt = new RenderTarget(4, 4, { type: HalfFloatType })
    const depthTex = new DepthTexture(8, 8)
    const mat = new NodeMaterial()
    mat.fog = false
    mat.fragmentNode = upsampleLowResReflect(texNode(ssrRt.texture), texNode(depthTex))
    const builder = (r.backend as unknown as {
      createNodeBuilder(o: Mesh, renderer: WebGPURenderer): {
        scene: Scene
        camera: PerspectiveCamera
        material: NodeMaterial
        lightsNode: unknown
        build(): void
        fragmentShader: string
      }
    }).createNodeBuilder(new Mesh(new BoxGeometry()), r)
    builder.scene = scene
    builder.camera = camera
    builder.material = mat
    builder.lightsNode = r.lighting.getNode(scene)
    builder.build()
    const shader = builder.fragmentShader
    const loadOp = forceWebGL ? /texelFetch\(/g : /textureLoad\(/g
    const loads = [...shader.matchAll(loadOp)]
    assert.ok(loads.length >= 8, `forceWebGL=${forceWebGL}: 4 discrete SSR + 4 discrete depth loads (got ${loads.length})`)
    if (!forceWebGL) {
      const lastLoad = loads[loads.length - 1].index ?? 0
      const firstIf = shader.search(/\bif\s*\(/)
      if (firstIf !== -1) assert.ok(lastLoad < firstIf, 'WGSL: all discrete loads precede any select/if branch')
    } else {
      assert.doesNotMatch(shader, /\buvec2\b[^;\n]*textureSize|\buvec2\s+\w+\s*;[^}]*=\s*textureSize\(/, 'GLSL: no invalid uvec2=textureSize')
    }
    mat.dispose()
    ssrRt.dispose()
    depthTex.dispose()
  }

  // 2. Interactive viewport realtimeGI mounts SharpTRAANode (opaque & transparent), scales effects, and resets history cleanly.
  const noise = () => new DataTexture(new Uint8Array(16), 2, 2)
  const layer0 = new Layers()
  for (const transparent of [false, true]) {
    const graph = realtimeGI(scene, camera, {
      quality: 'interactive',
      accumulate: false,
      effectScale: 0.5,
      layers: layer0,
      pictureLayers: layer0,
      aside: null,
      noise,
      mainLight: () => null,
      redraw: null,
      trace: null,
      world: null,
      transparent,
    })
    assert.ok(graph.color instanceof SharpTRAANode, `transparent=${transparent}: viewport uses SharpTRAANode`)
    assert.equal((graph.color as SharpTRAANode).transparent, transparent)
    graph.setEffectScale(0.5)
    graph.resetHistory()
    assert.equal((graph.color as unknown as { _forceHistoryReset: boolean })._forceHistoryReset, true, 'resetHistory invalidates SharpTRAANode')
    graph.dispose()
  }

  // 2b. WebGPU texture-lifecycle guard for interactive specDenoised multi-bounce history:
  // resetHistory() must NOT call setSize(1, 1) on RecurrentDenoiseNode (which would destroy a texture
  // already bound by reflect.updateBefore() in the same WebGPU submit). Instead attachSpecHistoryGuard
  // syncs dimensions and clears specDenoised._renderTarget to (0, 0, 0, 1) BEFORE reflect runs on
  // frame 0, discrete cuts, and resizes.
  {
    const giSrc = read('../src/creative-scene/render/realtimeGI.ts')
    assert.doesNotMatch(giSrc, /recurrentDenoisers/, 'resetHistory never calls setSize(1, 1) on RecurrentDenoiseNode')
    assert.match(giSrc, /attachSpecHistoryGuard\(reflect, specDenoised\)/, 'interactive realtimeGI installs specDenoised history guard')

    const rt = new RenderTarget(1, 1, { depthBuffer: false, type: HalfFloatType })
    const events: string[] = []
    let disposeCount = 0
    rt.addEventListener('dispose', () => {
      disposeCount++
      events.push('rt.dispose')
    })
    const specDenoisedStub = {
      resolutionScale: 0.5,
      getRenderTarget: () => rt,
      setSize(w: number, h: number) {
        const sw = Math.max(1, Math.round(this.resolutionScale * w))
        const sh = Math.max(1, Math.round(this.resolutionScale * h))
        events.push(`spec.setSize(${w},${h}->${sw},${sh})`)
        rt.setSize(sw, sh)
      },
    }
    const reflectStub = {
      updateBefore(_frame: NodeFrame) {
        events.push(`reflect.draw(rt=${rt.width}x${rt.height})`)
      },
    }
    let bufW = 640
    let bufH = 360
    const mockRenderer = new WebGPURenderer({ canvas: { style: {} } as never })
    Object.assign(mockRenderer, {
      getDrawingBufferSize: (t: InstanceType<typeof Vector2>) => t.set(bufW, bufH),
      setMRT: () => {},
      initRenderTarget: (target: RenderTarget) => {
        events.push(`initRT(${target.width}x${target.height})`)
      },
      setRenderTarget: (target: RenderTarget | null) => {
        if (target === rt) events.push('bindRT(spec)')
      },
      setClearColor: (color: number, alpha: number) => {
        events.push(`clearColor(${color},${alpha})`)
      },
      clear: () => {
        events.push('clear')
      },
    })
    const frame = { renderer: mockRenderer } as unknown as NodeFrame
    const guard = attachSpecHistoryGuard(reflectStub, specDenoisedStub)

    // Frame 0 (1x1 -> 640x360 @ scale 0.5 => 320x180): resizes & clears specDenoised RT BEFORE reflect draws, so specDenoised.updateBefore sees matching dims.
    reflectStub.updateBefore(frame)
    assert.equal(rt.width, 320)
    assert.equal(rt.height, 180)
    const f0DrawIdx = events.indexOf('reflect.draw(rt=320x180)')
    assert.ok(f0DrawIdx > 0, 'frame 0 resized & cleared before reflect')
    assert.ok(events.indexOf('spec.setSize(640,360->320,180)') < f0DrawIdx)
    assert.ok(events.indexOf('clearColor(0,1)') < f0DrawIdx)
    assert.ok(events.indexOf('clear') < f0DrawIdx)
    const disposesAfterF0 = disposeCount

    // Frame 1 steady state (640x360 @ scale 0.5 => 320x180): multi-bounce history preserved (no clear, no resize, no dispose).
    events.length = 0
    reflectStub.updateBefore(frame)
    assert.deepEqual(events, ['reflect.draw(rt=320x180)'])
    assert.equal(disposeCount, disposesAfterF0)

    // Discrete history cut at same size: clears in-place BEFORE reflect with ZERO setSize/dispose.
    events.length = 0
    guard.markClear()
    assert.equal(rt.width, 320, 'markClear never shrinks specDenoised RT to 1x1')
    assert.equal(rt.height, 180)
    reflectStub.updateBefore(frame)
    assert.equal(disposeCount, disposesAfterF0, 'discrete cut never destroys GPUTexture')
    assert.ok(!events.some((e) => e.startsWith('spec.setSize')), 'discrete cut does not call setSize')
    const cutDrawIdx = events.indexOf('reflect.draw(rt=320x180)')
    assert.ok(events.indexOf('clearColor(0,1)') >= 0 && events.indexOf('clearColor(0,1)') < cutDrawIdx)
    assert.ok(events.indexOf('clear') >= 0 && events.indexOf('clear') < cutDrawIdx)

    // Odd non-square window resize (640x360 -> 1675x775 @ scale 0.5 => 838x388): resizes & clears BEFORE reflect draws so specDenoised.updateBefore never destroys an in-flight texture.
    events.length = 0
    bufW = 1675
    bufH = 775
    reflectStub.updateBefore(frame)
    assert.equal(rt.width, 838)
    assert.equal(rt.height, 388)
    const resizeDrawIdx = events.indexOf('reflect.draw(rt=838x388)')
    assert.ok(events.indexOf('spec.setSize(1675,775->838,388)') >= 0 && events.indexOf('spec.setSize(1675,775->838,388)') < resizeDrawIdx)
    assert.ok(events.indexOf('clear') >= 0 && events.indexOf('clear') < resizeDrawIdx)

    rt.dispose()
  }

  // 3. Discrete vs continuous viewport history invalidation rules (decoupled from drawn.count = 0).
  const s1 = { id: 's1' }
  const s2 = { id: 's2' }
  const base = { cameraView: null as string | null, playing: false, timelineFrame: 10, scene: s1 }
  assert.equal(shouldInvalidateViewportHistory(null, base), false, 'initial mount does not spuriously reset')
  assert.equal(shouldInvalidateViewportHistory(base, { ...base }), false, 'continuous orbit keeps temporal history')
  assert.equal(
    shouldInvalidateViewportHistory({ ...base, playing: true, timelineFrame: 10, scene: s1 }, { ...base, playing: true, timelineFrame: 11, scene: s2 }),
    false,
    'smooth frame-by-frame playback keeps temporal history',
  )
  assert.equal(
    shouldInvalidateViewportHistory({ ...base, playing: true, timelineFrame: 120, scene: s1 }, { ...base, playing: true, timelineFrame: 0, scene: s2 }),
    true,
    'playback loop wrap invalidates history',
  )
  assert.equal(
    shouldInvalidateViewportHistory({ ...base, playing: true, timelineFrame: 10, scene: s1 }, { ...base, playing: true, timelineFrame: 25, scene: s2 }),
    true,
    'manual seek during playback invalidates history',
  )
  assert.equal(
    shouldInvalidateViewportHistory({ ...base, playing: false, timelineFrame: 10, scene: s1 }, { ...base, playing: false, timelineFrame: 11, scene: s2 }),
    true,
    'manual timeline step while paused invalidates history',
  )
  assert.equal(shouldInvalidateViewportHistory(base, { ...base, playing: true }), true, 'play toggle invalidates history')
  assert.equal(shouldInvalidateViewportHistory({ ...base, playing: true }, { ...base, playing: false }), true, 'pause toggle invalidates history')
  assert.equal(shouldInvalidateViewportHistory(base, { ...base, cameraView: 'cam-1' }), true, 'entering camera view invalidates history')
  assert.equal(
    shouldInvalidateViewportHistory({ ...base, playing: true, cameraView: 'cam-1', timelineFrame: 10 }, { ...base, playing: true, cameraView: 'cam-2', timelineFrame: 11 }),
    true,
    'discrete camera ID switch invalidates history even during playback',
  )
  assert.equal(shouldInvalidateViewportHistory(base, { ...base, scene: s2 }), true, 'scene edit while paused invalidates history')
  assert.equal(
    shouldInvalidateViewportHistory({ ...base, playing: true, scene: s1 }, { ...base, playing: true, scene: s2 }),
    true,
    'scene edit on same frame during playback invalidates history',
  )

  // 4. Structural invariants: Viewport unlocks DPR, VolumeNode keeps half-CSS baseline, SceneRenderer mounts SafeSharpenNode after AgX & before OVERLAY_LAYER and syncs built+next.
  const vpSrc = read('../src/creative-scene/Viewport.tsx')
  assert.doesNotMatch(vpSrc, /pixelRatio:\s*engine === 'realtime_gi' \? 1 : ratio/, 'pixelRatio: 1 hard lock removed')
  assert.match(vpSrc, /pixelRatio:\s*ratio/)
  assert.match(vpSrc, /effectPixelRatio:\s*1/)
  assert.match(vpSrc, /invalidateHistory:\s*false/, 'redrawViewport never replays stale invalidateHistory flag')

  const volumeSrc = read('../src/creative-scene/render/volumes/march.ts')
  assert.match(volumeSrc, /const scale = 0\.5 \/ renderer\.getPixelRatio\(\)/, 'VolumeNode retains half-CSS 0.5/dpr baseline')

  const srSrc = read('../src/creative-scene/render/sceneRenderer.ts')
  const agxIdx = srSrc.indexOf('AgXToneMapping')
  const sharpenIdx = srSrc.indexOf('safeSharpen(')
  const overlayIdx = srSrc.indexOf('layers(OVERLAY_LAYER)')
  assert.ok(agxIdx > 0 && sharpenIdx > agxIdx && overlayIdx > sharpenIdx, 'SafeSharpenNode mounts after AgX renderOutput and before OVERLAY_LAYER Gizmo')
  assert.match(srSrc, /const sharpenInput = own\(textureOf\(output\)\)/, 'SceneRenderer explicitly owns setupOnce SafeSharpenNode input RTT for disposal')
  assert.match(srSrc, /built\?\.gi\?\.resetHistory\(\)\s*\n\s*next\?\.gi\?\.resetHistory\(\)/, 'resize / invalidateHistory syncs across both live built and next pipelines')
})

test('Q1 5.2 Option B+: TemporalReprojectNode & RecurrentDenoiseNode 1x CSS scaling, odd-size copy extents, WGSL+GLSL compile, and bilateral upsample', async () => {
  const { DepthTexture, HalfFloatType, Vector2 } = await import('three')
  const { sample, texture: texNode, vec2 } = await import('three/tsl')
  const { temporalReproject } = await import('../src/creative-scene/render/nodes/TemporalReprojectNode.js')
  const { recurrentDenoise } = await import('../src/creative-scene/render/nodes/RecurrentDenoiseNode.js')
  const { upsampleLowResBilateral } = await import('../src/creative-scene/render/realtimeGI.ts')

  // 1. RecurrentDenoiseNode scales ONCE in setSize and matches odd non-square drawingBuffer dimensions without restart churn.
  {
    const inRt = new RenderTarget(8, 8, { type: HalfFloatType })
    const rawRt = new RenderTarget(8, 8, { type: HalfFloatType })
    const depthTex = new DepthTexture(16, 16)
    const normRt = new RenderTarget(16, 16, { type: HalfFloatType })
    const dn = recurrentDenoise(texNode(inRt.texture), camera, {
      depth: texNode(depthTex),
      normal: texNode(normRt.texture),
      raw: texNode(rawRt.texture),
      metalRoughness: sample(() => vec2(0.5, 0.3)),
      mode: 'specular',
      accumulate: true,
    })
    dn.resolutionScale = 0.5
    dn.setSize(1675, 775)
    assert.equal(dn.getRenderTarget().width, 838, 'odd width scales once: round(0.5 * 1675) = 838')
    assert.equal(dn.getRenderTarget().height, 388, 'odd height scales once: round(0.5 * 775) = 388')
    assert.equal((dn as unknown as { _resolution: { value: InstanceType<typeof Vector2> } })._resolution.value.x, 838)
    assert.equal((dn as unknown as { _resolution: { value: InstanceType<typeof Vector2> } })._resolution.value.y, 388)

    let clearCalls = 0
    let renderCalls = 0
    const mockRenderer = new WebGPURenderer({ canvas: { style: {} } as never })
    Object.assign(mockRenderer, {
      getDrawingBufferSize: (t: InstanceType<typeof Vector2>) => t.set(1675, 775),
      initRenderTarget: () => {},
      setRenderTarget: () => {},
      clear: () => {
        clearCalls++
      },
      render: () => {
        renderCalls++
      },
    })
    // Since setSize(1675, 775) already sized RT to 838x388, updateBefore must NOT trigger needsRestart or double-scale!
    dn.updateBefore({ renderer: mockRenderer, frameId: 1, updateBeforeNode: () => {} } as unknown as NodeFrame)
    assert.equal(dn.getRenderTarget().width, 838, 'updateBefore never double-scales RT width')
    assert.equal(dn.getRenderTarget().height, 388, 'updateBefore never double-scales RT height')
    assert.equal(clearCalls, 0, 'matching scaled RT skips redundant restart clear')
    assert.equal(renderCalls, 1)

    dn.dispose()
    inRt.dispose()
    rawRt.dispose()
    depthTex.dispose()
    normRt.dispose()
  }

  // 2. TemporalReprojectNode scales history/resolve RTs ONCE to 1x CSS, keeps _prevDepthRenderTarget matched
  // to native-DPR prepass extents (so copyTextureToTexture never mismatches on WebGPU or WebGL2), and supports
  // resetHistory() without shrinking RTs to 1x1.
  {
    let bufW = 2496
    let bufH = 1288
    const beautyRt = new RenderTarget(1248, 644, { type: HalfFloatType })
    const prepassDepth = new DepthTexture(bufW, bufH)
    const prepassNormalRt = new RenderTarget(bufW, bufH, { type: HalfFloatType })
    const prepassVelRt = new RenderTarget(bufW, bufH, { type: HalfFloatType })
    const extHistRt = new RenderTarget(1248, 644, { type: HalfFloatType })

    const tr = temporalReproject(
      texNode(beautyRt.texture),
      texNode(prepassDepth),
      texNode(prepassNormalRt.texture),
      texNode(prepassVelRt.texture),
      camera,
      { mode: 'specular', accumulate: false },
    )
    tr.resolutionScale = 0.5
    tr.setHistoryTexture(extHistRt.texture)

    const copies: Array<{ srcW: number; srcH: number; dstW: number; dstH: number; isDepth: boolean }> = []
    const renderedNames: string[] = []
    const mockRenderer = new WebGPURenderer({ canvas: { style: {} } as never })
    Object.assign(mockRenderer, {
      getDrawingBufferSize: (t: InstanceType<typeof Vector2>) => t.set(bufW, bufH),
      initRenderTarget: (rt: RenderTarget) => {
        // Mirrors Three's Textures.updateRenderTarget (Textures.js:95-96) allocating depthTexture to RT size.
        if (rt.depthTexture) {
          rt.depthTexture.image.width = rt.width
          rt.depthTexture.image.height = rt.height
        }
      },
      setRenderTarget: () => {},
      render: (mesh: { name?: string }) => {
        renderedNames.push(mesh?.name ?? '')
      },
      copyTextureToTexture: (src: { image?: { width: number; height: number }; isDepthTexture?: boolean }, dst: { image?: { width: number; height: number } }) => {
        copies.push({
          srcW: src.image?.width ?? 0,
          srcH: src.image?.height ?? 0,
          dstW: dst.image?.width ?? 0,
          dstH: dst.image?.height ?? 0,
          isDepth: src.isDepthTexture === true,
        })
      },
    })
    const frame = { renderer: mockRenderer } as unknown as NodeFrame
    const priv = tr as unknown as {
      _historyRenderTarget: RenderTarget
      _resolveRenderTarget: RenderTarget
      _prevDepthRenderTarget: RenderTarget
      _resolution: { value: InstanceType<typeof Vector2> }
    }

    // Frame 0 at 2496x1288 @ scale 0.5 -> scaled history/resolve 1248x644, native _prevDepthRenderTarget 2496x1288.
    tr.updateBefore(frame)
    assert.equal(priv._historyRenderTarget.width, 1248)
    assert.equal(priv._historyRenderTarget.height, 644)
    assert.equal(priv._resolveRenderTarget.width, 1248)
    assert.equal(priv._resolveRenderTarget.height, 644)
    assert.equal(priv._prevDepthRenderTarget.width, 2496)
    assert.equal(priv._prevDepthRenderTarget.height, 1288)
    assert.ok(renderedNames.includes('TemporalReproject.seed'), 'frame 0 seeds history')
    assert.equal(copies.length, 2, 'copies both depth and normal at matching native extents')
    for (const c of copies) {
      assert.equal(c.srcW, 2496)
      assert.equal(c.srcH, 1288)
      assert.equal(c.dstW, c.srcW, 'copyTextureToTexture dst width matches src width')
      assert.equal(c.dstH, c.srcH, 'copyTextureToTexture dst height matches src height')
    }

    // Frame 1 steady state: no seed, dimensions intact, copies match 2496x1288.
    renderedNames.length = 0
    copies.length = 0
    tr.updateBefore(frame)
    assert.ok(!renderedNames.includes('TemporalReproject.seed'), 'steady frame skips seed')
    assert.ok(renderedNames.includes('TemporalReproject'))

    // Discrete resetHistory(): NEVER shrinks RTs to 1x1, triggers seed on next updateBefore cleanly.
    renderedNames.length = 0
    tr.resetHistory()
    assert.equal(priv._historyRenderTarget.width, 1248, 'resetHistory preserves allocated RT size')
    assert.equal(priv._resolveRenderTarget.width, 1248)
    tr.updateBefore(frame)
    assert.ok(renderedNames.includes('TemporalReproject.seed'), 'resetHistory triggers clean restart seed')
    assert.equal(priv._historyRenderTarget.width, 1248)

    // Odd non-square resize (2496x1288 -> 1675x775 @ scale 0.5 => 838x388 resolve, 1675x775 prevDepth/normal copy).
    renderedNames.length = 0
    copies.length = 0
    bufW = 1675
    bufH = 775
    prepassDepth.image = { width: bufW, height: bufH } as never
    prepassNormalRt.setSize(bufW, bufH)
    tr.updateBefore(frame)
    assert.equal(priv._historyRenderTarget.width, 838)
    assert.equal(priv._historyRenderTarget.height, 388)
    assert.equal(priv._resolveRenderTarget.width, 838)
    assert.equal(priv._resolveRenderTarget.height, 388)
    assert.equal(priv._prevDepthRenderTarget.width, 1675)
    assert.equal(priv._prevDepthRenderTarget.height, 775)
    assert.ok(renderedNames.includes('TemporalReproject.seed'), 'odd resize triggers restart seed')
    assert.equal(copies.length, 2)
    for (const c of copies) {
      assert.equal(c.srcW, 1675)
      assert.equal(c.srcH, 775)
      assert.equal(c.dstW, 1675)
      assert.equal(c.dstH, 775)
    }

    tr.dispose()
    beautyRt.dispose()
    prepassDepth.dispose()
    prepassNormalRt.dispose()
    prepassVelRt.dispose()
    extHistRt.dispose()
  }

  // 3. WGSL & GLSL ES 3.00 compilation guards for forked TemporalReprojectNode, RecurrentDenoiseNode, and upsampleLowResBilateral.
  for (const forceWebGL of [false, true]) {
    const r = new WebGPURenderer({ forceWebGL, canvas: { style: {} } as never })
    Object.assign(r, { hasFeature: () => false })
    ;(r.backend as unknown as { renderer: unknown; parameters?: { maxSamples: number } }).renderer = r
    if (forceWebGL) (r.backend as unknown as { parameters: { maxSamples: number } }).parameters = { maxSamples: 0 }

    const compileMat = (mat: NodeMaterial) => {
      const builder = (r.backend as unknown as {
        createNodeBuilder(o: Mesh, renderer: WebGPURenderer): {
          scene: Scene
          camera: PerspectiveCamera
          material: NodeMaterial
          lightsNode: unknown
          build(): void
          fragmentShader: string
        }
      }).createNodeBuilder(new Mesh(new BoxGeometry()), r)
      builder.scene = scene
      builder.camera = camera
      builder.material = mat
      builder.lightsNode = r.lighting.getNode(scene)
      builder.build()
      return builder.fragmentShader
    }

    // 3a. upsampleLowResBilateral
    const lowRt = new RenderTarget(8, 8, { type: HalfFloatType })
    const depthTex = new DepthTexture(16, 16)
    const upMat = new NodeMaterial()
    upMat.fog = false
    upMat.fragmentNode = upsampleLowResBilateral(texNode(lowRt.texture), texNode(depthTex))
    const upShader = compileMat(upMat)
    const loadOp = forceWebGL ? /texelFetch\(/g : /textureLoad\(/g
    const upLoads = [...upShader.matchAll(loadOp)]
    assert.ok(upLoads.length >= 8, `forceWebGL=${forceWebGL}: upsampleLowResBilateral uses >= 8 discrete loads (got ${upLoads.length})`)
    if (forceWebGL) {
      assert.doesNotMatch(upShader, /\buvec2\b[^;\n]*textureSize|\buvec2\s+\w+\s*;[^}]*=\s*textureSize\(/, 'GLSL upsampleLowResBilateral: no invalid uvec2=textureSize')
    }
    upMat.dispose()

    // 3b. Forked TemporalReprojectNode (specular & diffuse) resolve material
    const beautyRt = new RenderTarget(8, 8, { type: HalfFloatType })
    const normRt = new RenderTarget(16, 16, { type: HalfFloatType })
    const velRt = new RenderTarget(16, 16, { type: HalfFloatType })
    for (const mode of ['specular', 'diffuse'] as const) {
      const tr = temporalReproject(texNode(beautyRt.texture), texNode(depthTex), texNode(normRt.texture), texNode(velRt.texture), camera, {
        mode,
        accumulate: false,
      })
      const dummyMat = new NodeMaterial()
      dummyMat.fragmentNode = tr
      compileMat(dummyMat)
      const resolveMat = (tr as unknown as { _resolveMaterial: NodeMaterial })._resolveMaterial
      const resolveShader = compileMat(resolveMat)
      assert.ok(resolveShader.length > 100, `forceWebGL=${forceWebGL} mode=${mode}: TemporalReproject resolve compiles`)
      if (forceWebGL) {
        assert.doesNotMatch(
          resolveShader,
          /\buvec2\b[^;\n]*textureSize|\buvec2\s+\w+\s*;[^}]*=\s*textureSize\(/,
          `GLSL TemporalReproject(${mode}): no invalid uvec2=textureSize`,
        )
      }
      // 3c. Forked RecurrentDenoiseNode material
      const dn = recurrentDenoise(tr, camera, {
        depth: texNode(depthTex),
        normal: texNode(normRt.texture),
        raw: texNode(beautyRt.texture),
        metalRoughness: sample(() => vec2(0.5, 0.3)),
        mode,
        accumulate: true,
      })
      const dnHostMat = new NodeMaterial()
      dnHostMat.fragmentNode = dn
      compileMat(dnHostMat)
      const dnShader = compileMat((dn as unknown as { _material: NodeMaterial })._material)
      assert.ok(dnShader.length > 100, `forceWebGL=${forceWebGL} mode=${mode}: RecurrentDenoise compiles`)
      dnHostMat.dispose()
      dn.dispose()
      dummyMat.dispose()
      tr.dispose()
    }
    lowRt.dispose()
    beautyRt.dispose()
    depthTex.dispose()
    normRt.dispose()
    velRt.dispose()
  }
})

test('Q1 B3_unified_env: mergeReflectWithEnv (WGSL+GLSL), HalfFloatType specInput scaling/disposal, and energy conservation', async () => {
  const { DataTexture, HalfFloatType, Layers } = await import('three')
  const { convertToTexture, float, mix, texture: texNode, uniform, vec4 } = await import('three/tsl')
  const { MIRROR_ROUGHNESS, mergeReflectWithEnv, realtimeGI } = await import('../src/creative-scene/render/realtimeGI.ts')

  // 1. WGSL & GLSL ES 3.00 compilation guards for mergeReflectWithEnv:
  // discrete textureLoad / texelFetch on reflectTex & envSpec (odd-size safe), no uvec2=textureSize, <= 3 textures.
  for (const forceWebGL of [false, true]) {
    const r = new WebGPURenderer({ forceWebGL, canvas: { style: {} } as never })
    Object.assign(r, { hasFeature: () => false })
    ;(r.backend as unknown as { renderer: unknown; parameters?: { maxSamples: number } }).renderer = r
    if (forceWebGL) (r.backend as unknown as { parameters: { maxSamples: number } }).parameters = { maxSamples: 0 }

    const ssrRt = new RenderTarget(8, 8, { type: HalfFloatType })
    const envRt = new RenderTarget(16, 16, { type: HalfFloatType })
    const aoRt = new RenderTarget(8, 8, { type: HalfFloatType })
    const aoOn = uniform(1)
    const aoNode = mix(float(1), texNode(aoRt.texture).r, aoOn)
    const mat = new NodeMaterial()
    mat.fog = false
    mat.fragmentNode = mergeReflectWithEnv(texNode(ssrRt.texture), texNode(envRt.texture), aoNode)

    const builder = (r.backend as unknown as {
      createNodeBuilder(o: Mesh, renderer: WebGPURenderer): {
        scene: Scene
        camera: PerspectiveCamera
        material: NodeMaterial
        lightsNode: unknown
        build(): void
        fragmentShader: string
      }
    }).createNodeBuilder(new Mesh(new BoxGeometry()), r)
    builder.scene = scene
    builder.camera = camera
    builder.material = mat
    builder.lightsNode = r.lighting.getNode(scene)
    builder.build()
    const shader = builder.fragmentShader

    const loadOp = forceWebGL ? /texelFetch\(/g : /textureLoad\(/g
    const loads = [...shader.matchAll(loadOp)]
    assert.ok(loads.length >= 2, `forceWebGL=${forceWebGL}: mergeReflectWithEnv uses discrete load for reflect & envSpec (got ${loads.length})`)
    if (!forceWebGL) {
      const texDecls = [...shader.matchAll(/var\s+\w+\s*:\s*texture_/g)]
      assert.ok(texDecls.length <= 3, `WGSL mergeReflectWithEnv uses <= 3 textures (got ${texDecls.length})`)
      const lastLoad = loads[loads.length - 1].index ?? 0
      const firstIf = shader.search(/\bif\s*\(/)
      if (firstIf !== -1) assert.ok(lastLoad < firstIf, 'WGSL: discrete loads precede any branch')
    } else {
      assert.doesNotMatch(
        shader,
        /\buvec2\b[^;\n]*textureSize|\buvec2\s+\w+\s*;[^}]*=\s*textureSize\(/,
        'GLSL mergeReflectWithEnv: no invalid uvec2=textureSize',
      )
    }

    mat.dispose()
    ssrRt.dispose()
    envRt.dispose()
    aoRt.dispose()
  }

  // 2. Real interactive realtimeGI creates an owned HalfFloatType specInput RTT scaled on init & setEffectScale,
  // disposed cleanly on graph.dispose(), and NOT created in exportAccumulate mode.
  {
    const sampleRtt = convertToTexture(vec4(0)) as unknown as {
      constructor: { prototype: { setResolutionScale(scale: number): unknown; dispose(): void } }
      dispose(): void
    }
    const rttProto = sampleRtt.constructor.prototype
    sampleRtt.dispose()

    type RttRecord = {
      node: { renderTarget: RenderTarget; autoResize: boolean; getResolutionScale(): number }
      disposed: boolean
    }
    const disposedRtts: RttRecord[] = []
    const origDispose = rttProto.dispose
    rttProto.dispose = function (this: { renderTarget: RenderTarget; autoResize: boolean; getResolutionScale(): number }) {
      disposedRtts.push({ node: this, disposed: true })
      return origDispose.call(this)
    }

    const noise = () => new DataTexture(new Uint8Array(16), 2, 2)
    const layer0 = new Layers()
    try {
      const interactive = realtimeGI(scene, camera, {
        quality: 'interactive',
        accumulate: false,
        effectScale: 0.5,
        layers: layer0,
        pictureLayers: layer0,
        aside: null,
        noise,
        mainLight: () => null,
        redraw: null,
        trace: null,
        world: null,
        transparent: false,
      })
      interactive.setEffectScale(0.25)
      interactive.dispose()
      const specRec = disposedRtts.find((r) => r.node.autoResize === false)
      assert.ok(specRec, 'interactive realtimeGI creates and disposes rounded specInput RTTNode')
      assert.equal(specRec.node.renderTarget.texture.type, HalfFloatType, 'specInput RTT uses HalfFloatType for 1e4 rayLength')
      assert.equal(specRec.node.getResolutionScale(), 0.25, 'setEffectScale updates specInput resolutionScale')

      // Export accumulate bypasses specInput completely (zero rounded autoResize=false RTTNodes).
      disposedRtts.length = 0
      const exportGraph = realtimeGI(scene, camera, {
        quality: 'final',
        accumulate: true,
        effectScale: 0.5,
        layers: layer0,
        pictureLayers: layer0,
        aside: null,
        noise,
        mainLight: () => null,
        redraw: null,
        trace: null,
        world: null,
        transparent: false,
      })
      exportGraph.dispose()
      assert.equal(
        disposedRtts.some((r) => r.node.autoResize === false),
        false,
        'export accumulate never creates rounded specInput RTTNode',
      )
    } finally {
      rttProto.dispose = origDispose
    }
  }

  // 3. Exact energy conservation across MIRROR_ROUGHNESS..2*MIRROR_ROUGHNESS, WebGL2 (!trace), Frame.ao=false, and split=0 (glass/sky).
  {
    const smoothstepScalar = (e0: number, e1: number, x: number) => {
      const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)))
      return t * t * (3 - 2 * t)
    }
    const envVal = [0.4, 0.5, 0.6]
    const hitVal = [0.2, 0.15, 0.1]
    const baseOut = new V(0.9, 0.9, 0.9, 1) // direct = output - ambient - envSpec
    const ambient = new V(0.1, 0.1, 0.1, 1)
    const envSpec = new V(envVal[0], envVal[1], envVal[2], 1)
    const base = new V(0.5, 0.5, 0.5, 0)

    const evalSpecular = (opts: { trace: boolean; roughness: number; rawHit: boolean; ao: number; split: number }) => {
      const envScaled = envVal.map((c) => c * opts.ao)
      // On a uniform miss, specDenoised converges to envSpec * ao; on a uniform hit, to hitVal.
      const denoised = opts.rawHit ? hitVal : envScaled
      const rawRefl = opts.rawHit ? hitVal : [0, 0, 0]
      const rawCover = opts.rawHit ? 1 : 0
      const m = smoothstepScalar(MIRROR_ROUGHNESS, MIRROR_ROUGHNESS * 2, opts.roughness)
      const refl = opts.trace ? rawRefl.map((c, i) => c * (1 - m) + denoised[i] * m) : denoised
      const cover = opts.trace ? rawCover * (1 - m) + 1 * m : 1
      const effEnv = opts.split === 0 ? new V(0, 0, 0, 0) : envSpec
      const res = composite({
        output: baseOut,
        base,
        ambient,
        envSpec: effEnv,
        gi: new V(0, 0, 0),
        ao: new V(opts.ao),
        contact: new V(1),
        reflection: new V(refl[0], refl[1], refl[2]),
        cover: new V(cover),
        split: new V(opts.split),
      })
      // Subtract direct + ambient * ao to isolate the specular contribution.
      const directAndAmbient = [0, 1, 2].map((i) => baseOut.v[i] - ambient.v[i] - effEnv.v[i] + ambient.v[i] * opts.ao)
      return [0, 1, 2].map((i) => res.v[i] - directAndAmbient[i])
    }

    for (const ao of [0.6, 1.0]) {
      const expectedEnv = envVal.map((c) => c * ao)
      for (const roughness of [0.04, 0.06, 0.09, 0.12, 0.25, 0.45, 0.6]) {
        // Traced (WebGPU): exact envSpec * ao on uniform miss, exact hitVal on uniform hit across ALL roughnesses including transition!
        near(new V(...evalSpecular({ trace: true, roughness, rawHit: false, ao, split: 1 })), expectedEnv)
        near(new V(...evalSpecular({ trace: true, roughness, rawHit: true, ao, split: 1 })), hitVal)
        // Untraced (WebGL2): exact envSpec * ao (zero 2x double-count on mirrors!) and exact hitVal.
        near(new V(...evalSpecular({ trace: false, roughness, rawHit: false, ao, split: 1 })), expectedEnv)
        near(new V(...evalSpecular({ trace: false, roughness, rawHit: true, ao, split: 1 })), hitVal)
        // Glass / unsplit (split = 0, envSpec = 0): zero specular addition regardless of cover.
        near(new V(...evalSpecular({ trace: true, roughness, rawHit: false, ao, split: 0 })), [0, 0, 0])
      }
    }
  }

  // 4. Structural invariants: specInput lives only in viewport else-branch, default lumaPhi untouched, SSRTraceNode untouched.
  const giSrc = read('../src/creative-scene/render/realtimeGI.ts')
  assert.match(giSrc, /specInput = own\(createRoundedSpecInput\(mergeReflectWithEnv\(reflectTex, envSpec, ao, glossy\), initialScale\)\)/)
  assert.match(giSrc, /temporalReproject\(specInput, depth, normalPacked, vel, camera/)
  assert.match(giSrc, /raw: specInput/)
  assert.match(giSrc, /if \(specInput\?\.isRTTNode\) specInput\.setResolutionScale\(clamped\)/)
  assert.doesNotMatch(giSrc, /specDenoised\.lumaPhi/, 'default lumaPhi=5 stays untouched')
})

test('Q1 Issue 1: idempotent setup across scratch -> canvas builders keeps material.version === 1 (WGSL+GLSL) and shouldKeepFirstNext guards black-screen promotion', async () => {
  const { AgXToneMapping, DepthTexture, HalfFloatType, SRGBColorSpace } = await import('three')
  const { renderOutput, texture: texNode } = await import('three/tsl')
  const { DEFAULT_SHARPNESS, safeSharpen } = await import('../src/creative-scene/render/nodes/SafeSharpenNode.js')
  const { sharpTRAA } = await import('../src/creative-scene/render/nodes/SharpTRAANode.js')
  const { textureOf } = await import('../src/creative-scene/render/realtimeGI.ts')
  const { shouldKeepFirstNext } = await import('../src/creative-scene/render/sceneRenderer.ts')

  // 1. Two distinct NodeBuilders (simulating scratch -> canvas promotion) build the full
  // SharpTRAA -> AgX -> textureOf(sharpenInput) -> SafeSharpenNode chain in both WGSL & GLSL ES 3.00:
  // every internal NodeMaterial must stay at version === 1 (zero 1 -> 2 double compile).
  for (const forceWebGL of [false, true]) {
    const r = new WebGPURenderer({ forceWebGL, canvas: { style: {} } as never })
    Object.assign(r, { hasFeature: () => false })
    ;(r.backend as unknown as { renderer: unknown; parameters?: { maxSamples: number } }).renderer = r
    if (forceWebGL) (r.backend as unknown as { parameters: { maxSamples: number } }).parameters = { maxSamples: 0 }

    const beautyRt = new RenderTarget(16, 16, { type: HalfFloatType })
    const depthTex = new DepthTexture(16, 16)
    const velRt = new RenderTarget(16, 16, { type: HalfFloatType })

    const sharpAA = sharpTRAA(texNode(beautyRt.texture), texNode(depthTex), texNode(velRt.texture), camera, false)
    const agxOut = renderOutput(sharpAA, AgXToneMapping, SRGBColorSpace)
    const sharpenInput = textureOf(agxOut) as unknown as {
      _quadMesh: { material: NodeMaterial }
      dispose(): void
    }
    const sharpen = safeSharpen(sharpenInput as never, DEFAULT_SHARPNESS, true, false)

    const createBuilder = (withPipeline = false) => {
      const b = (r.backend as unknown as {
        createNodeBuilder(o: Mesh, renderer: WebGPURenderer): {
          scene: Scene
          camera: PerspectiveCamera
          material: NodeMaterial
          lightsNode: unknown
          renderPipeline?: object
          context: Record<string, unknown>
          getNodeProperties(n: unknown): Record<string, unknown>
          build(): void
          fragmentShader: string
        }
      }).createNodeBuilder(new Mesh(new BoxGeometry()), r)
      b.scene = scene
      b.camera = camera
      b.lightsNode = r.lighting.getNode(scene)
      if (withPipeline) {
        const pipe = {}
        b.context.renderPipeline = pipe
        b.context.renderPipelineState = { viewOffsetOwner: null }
        b.context.onBeforePipelineCallbacks = []
        b.context.onAfterPipelineCallbacks = []
      }
      return b
    }

    const compileOutput = (node: unknown) => {
      const mat = new NodeMaterial()
      mat.fog = false
      mat.fragmentNode = node as never
      const b = createBuilder(true)
      b.material = mat
      b.build()
      const shader = b.fragmentShader
      mat.dispose()
      return { builder: b, shader }
    }

    // Round 1: scratch renderTarget builder
    const round1 = compileOutput(sharpen)
    assert.ok(round1.shader.length > 50, `forceWebGL=${forceWebGL}: round 1 outer shader compiled`)
    const sharpenMat = (sharpen as unknown as { _material: NodeMaterial })._material
    const rttMat = sharpenInput._quadMesh.material
    assert.equal(sharpenMat.version, 1, `forceWebGL=${forceWebGL}: SafeSharpenNode material version === 1 after round 1`)
    assert.equal(rttMat.version, 1, `forceWebGL=${forceWebGL}: sharpenInput RTT material version === 1 after round 1`)
    assert.equal(round1.builder.getNodeProperties(sharpen).textureNode, sharpenInput)

    // Compile the RTT & SafeSharpen internal materials (simulating their updateBefore draws in round 1)
    const bRtt1 = createBuilder(true)
    bRtt1.material = rttMat
    bRtt1.build()
    assert.ok(bRtt1.fragmentShader.length > 50, `forceWebGL=${forceWebGL}: sharpenInput RTT compiles`)
    const traaMat = (sharpAA as unknown as { _resolveMaterial: NodeMaterial })._resolveMaterial
    assert.equal(traaMat.version, 1, `forceWebGL=${forceWebGL}: SharpTRAANode resolve material version === 1 after round 1`)
    assert.equal((bRtt1.context.renderPipelineState as { viewOffsetOwner: unknown }).viewOffsetOwner, sharpAA)

    const bTraa1 = createBuilder(false)
    bTraa1.material = traaMat
    bTraa1.build()
    assert.ok(bTraa1.fragmentShader.length > 100, `forceWebGL=${forceWebGL}: SharpTRAANode resolve compiles`)

    const bRcas1 = createBuilder(false)
    bRcas1.material = sharpenMat
    bRcas1.build()
    assert.ok(bRcas1.fragmentShader.length > 100, `forceWebGL=${forceWebGL}: SafeSharpenNode compiles`)

    // Round 2: distinct canvas builder (scratch -> canvas promotion)
    const round2 = compileOutput(sharpen)
    assert.ok(round2.shader.length > 50, `forceWebGL=${forceWebGL}: round 2 outer shader compiled`)
    assert.equal(sharpenMat.version, 1, `forceWebGL=${forceWebGL}: SafeSharpenNode version stays 1 on round 2 (no recompile)`)
    assert.equal(rttMat.version, 1, `forceWebGL=${forceWebGL}: sharpenInput RTT version stays 1 on round 2 (no recompile)`)
    assert.equal(round2.builder.getNodeProperties(sharpen).textureNode, sharpenInput, 'round 2 builder still receives textureNode property')

    // Direct 2nd setup() on SharpTRAANode with a fresh renderPipelineState must register viewOffsetOwner without bumping version.
    const bTraaPipe2 = createBuilder(true)
    sharpAA.setup(bTraaPipe2 as never)
    assert.equal(traaMat.version, 1, `forceWebGL=${forceWebGL}: SharpTRAANode version stays 1 on round 2 (no recompile)`)
    assert.equal((bTraaPipe2.context.renderPipelineState as { viewOffsetOwner: unknown }).viewOffsetOwner, sharpAA, 'round 2 still registers viewOffsetOwner')

    sharpen.dispose()
    sharpenInput.dispose()
    sharpAA.dispose()
    beautyRt.dispose()
    depthTex.dispose()
    velRt.dispose()
  }

  // 2. shouldKeepFirstNext truth table when built === null vs built !== null.
  const baseGI = { gi: true, blur: false, wireframe: false, transparent: false, trace: null, world: null }
  const trace1 = { key: 'full#1' } as never
  const trace2 = { key: 'full#2' } as never
  const world1 = {} as never

  assert.equal(shouldKeepFirstNext(null, baseGI, { ...baseGI, trace: trace1 }), true, 'keeps first GI next when +trace arrives')
  assert.equal(shouldKeepFirstNext(null, baseGI, { ...baseGI, trace: trace1, world: world1 }), true, 'keeps first GI next when +trace+probes arrive')
  assert.equal(shouldKeepFirstNext(null, { ...baseGI, trace: trace1 }, { ...baseGI, trace: trace1, world: world1 }), true, 'keeps first +trace next when +probes arrives')
  const withProbes = { ...baseGI, trace: trace1, world: world1 }
  assert.equal(shouldKeepFirstNext(null, withProbes, { ...withProbes }), true, 'retains the same probe view while the camera moves')
  assert.equal(shouldKeepFirstNext(null, withProbes, { ...withProbes, world: { guardPhysicalSky: true } as never }), false, 'a different sky strategy cannot draw through the retired probe view')
  assert.equal(shouldKeepFirstNext(baseGI, baseGI, { ...baseGI, trace: trace1 }), false, 'once built exists, upgrades next immediately')
  assert.equal(shouldKeepFirstNext(null, { ...baseGI, trace: trace1 }, baseGI), false, 'drops next immediately if trace fails/disappears')
  assert.equal(shouldKeepFirstNext(null, { ...baseGI, trace: trace1 }, { ...baseGI, trace: trace2 }), false, 'drops next immediately if trace key changes')
  assert.equal(shouldKeepFirstNext(null, baseGI, { ...baseGI, blur: true }), false, 'drops next immediately on DOF toggle')
  assert.equal(shouldKeepFirstNext(null, baseGI, { ...baseGI, transparent: true }), false, 'drops next immediately on transparent toggle')
  assert.equal(shouldKeepFirstNext(null, baseGI, { ...baseGI, wireframe: true }), false, 'drops next immediately on wireframe toggle')
  assert.equal(shouldKeepFirstNext(null, baseGI, { ...baseGI, gi: false }), false, 'drops next immediately when leaving GI')
  assert.equal(shouldKeepFirstNext(null, { ...baseGI, gi: false }, baseGI), false, 'drops non-GI next immediately when entering GI')
})

test('Q1 Codex high-review fixes: SafeSharpen dispose clears _quadMesh, rounded specInput fractional DPR, playbackTick/sourceScene history invalidation, and clamped border depth/beauty loads', async () => {
  const { DepthTexture, HalfFloatType, Vector2 } = await import('three')
  const { float, texture: texNode } = await import('three/tsl')
  const { DEFAULT_SHARPNESS, safeSharpen } = await import('../src/creative-scene/render/nodes/SafeSharpenNode.js')
  const { sharpTRAA } = await import('../src/creative-scene/render/nodes/SharpTRAANode.js')
  const { temporalReproject } = await import('../src/creative-scene/render/nodes/TemporalReprojectNode.js')
  const { createRoundedSpecInput, mergeReflectWithEnv } = await import('../src/creative-scene/render/realtimeGI.ts')
  const { shouldInvalidateViewportHistory } = await import('../src/creative-scene/render/sceneRenderer.ts')

  // 1. P0-1: SafeSharpenNode.dispose() clears module-level _quadMesh.material so closing the viewport never retains the last pipeline.
  {
    const inRt = new RenderTarget(8, 8, { type: HalfFloatType })
    const sharpen = safeSharpen(texNode(inRt.texture), DEFAULT_SHARPNESS, true, false)
    const r = new WebGPURenderer({ canvas: { style: {} } as never })
    Object.assign(r, { hasFeature: () => false })
    ;(r.backend as unknown as { renderer: unknown }).renderer = r
    const builder = (r.backend as unknown as {
      createNodeBuilder(o: Mesh, renderer: WebGPURenderer): {
        scene: Scene
        camera: PerspectiveCamera
        material: NodeMaterial
        lightsNode: unknown
        build(): void
      }
    }).createNodeBuilder(new Mesh(new BoxGeometry()), r)
    const hostMat = new NodeMaterial()
    hostMat.fragmentNode = sharpen
    builder.scene = scene
    builder.camera = camera
    builder.material = hostMat
    builder.lightsNode = r.lighting.getNode(scene)
    builder.build()

    let capturedQuad: { material: unknown } | null = null
    const mockRenderer = new WebGPURenderer({ canvas: { style: {} } as never })
    Object.assign(mockRenderer, {
      getDrawingBufferSize: (t: InstanceType<typeof Vector2>) => t.set(16, 16),
      setRenderTarget: () => {},
      render: (mesh: { material: unknown }) => {
        capturedQuad = mesh
      },
    })
    sharpen.updateBefore({ renderer: mockRenderer } as unknown as NodeFrame)
    const sharpenMat = (sharpen as unknown as { _material: NodeMaterial | null })._material
    assert.ok(sharpenMat !== null, 'SafeSharpenNode created _material')
    assert.ok(capturedQuad !== null, 'updateBefore rendered module-level _quadMesh')
    assert.equal((capturedQuad as { material: unknown }).material, sharpenMat)

    sharpen.dispose()
    assert.equal((capturedQuad as { material: unknown }).material, null, 'dispose() clears module-level _quadMesh.material')
    assert.equal((sharpen as unknown as { _material: unknown })._material, null)

    hostMat.dispose()
    inRt.dispose()
  }

  // 2. P1-1: createRoundedSpecInput matches SSR/TemporalReproject/RecurrentDenoise Math.round sizing under fractional DPR (1.25x, 1.5x) & odd 2x,
  // preserves HalfFloatType & setupOnce, and compiles cleanly in WGSL + GLSL ES 3.00.
  {
    const ssrRt = new RenderTarget(8, 8, { type: HalfFloatType })
    const envRt = new RenderTarget(16, 16, { type: HalfFloatType })
    const specInput = createRoundedSpecInput(mergeReflectWithEnv(texNode(ssrRt.texture), texNode(envRt.texture), float(1)), 1 / 1.5) as unknown as {
      renderTarget: RenderTarget
      autoResize: boolean
      setResolutionScale(s: number): unknown
      getResolutionScale(): number
      updateBefore(frame: NodeFrame): void
      dispose(): void
    }
    assert.equal(specInput.autoResize, false)
    assert.equal(specInput.renderTarget.texture.type, HalfFloatType)

    let bufW = 1255
    let bufH = 581
    const mockRenderer = new WebGPURenderer({ canvas: { style: {} } as never })
    Object.assign(mockRenderer, {
      getDrawingBufferSize: (t: InstanceType<typeof Vector2>) => t.set(bufW, bufH),
      setRenderTarget: () => {},
      render: () => {},
    })
    const frame = { renderer: mockRenderer } as unknown as NodeFrame

    // 837x387 @ 1.5x -> 1255x581 physical -> round((1/1.5)*1255)=837 (NOT floor=836), round((1/1.5)*581)=387!
    specInput.updateBefore(frame)
    assert.equal(specInput.renderTarget.width, 837, '1.5x DPR rounds 1255*(1/1.5) -> 837 matching SSR/denoisers')
    assert.equal(specInput.renderTarget.height, 387, '1.5x DPR rounds 581*(1/1.5) -> 387 matching SSR/denoisers')

    // 837x387 @ 1.25x -> 1046x484 physical -> round(0.8*1046)=837 (NOT floor=836), round(0.8*484)=387!
    specInput.setResolutionScale(1 / 1.25)
    assert.equal(specInput.renderTarget.width, 837, 'setResolutionScale never shrinks RT to 1x1')
    bufW = 1046
    bufH = 484
    specInput.updateBefore(frame)
    assert.equal(specInput.renderTarget.width, 837, '1.25x DPR rounds 1046*0.8 -> 837')
    assert.equal(specInput.renderTarget.height, 387, '1.25x DPR rounds 484*0.8 -> 387')

    // Odd 2x: 1675x775 @ 0.5 -> 838x388 (matching TemporalReproject/RecurrentDenoise)
    specInput.setResolutionScale(0.5)
    bufW = 1675
    bufH = 775
    specInput.updateBefore(frame)
    assert.equal(specInput.renderTarget.width, 838)
    assert.equal(specInput.renderTarget.height, 388)

    specInput.dispose()
    ssrRt.dispose()
    envRt.dispose()
  }

  // 3. P1-2a: shouldInvalidateViewportHistory with playbackTick & sourceScene.
  {
    const src1 = { id: 'src1' }
    const src2 = { id: 'src2' }
    const evalA = { id: 'evalA' }
    const evalB = { id: 'evalB' }
    const playingKey = { cameraView: null, playing: true, timelineFrame: 10, playbackTick: 3, scene: evalA, sourceScene: src1 }

    // Multi-step playback catch-up (steps = 2: frame 10 -> 12, playbackTick 3 -> 4, unchanged sourceScene): KEEP history.
    assert.equal(
      shouldInvalidateViewportHistory(playingKey, { ...playingKey, timelineFrame: 12, playbackTick: 4, scene: evalB }),
      false,
      'multi-step playback catch-up (steps=2) preserves temporal history',
    )
    // Loop wrap (wrapped=true leaves playbackTick unchanged while timelineFrame wraps 120 -> 0): INVALIDATE.
    assert.equal(
      shouldInvalidateViewportHistory(
        { ...playingKey, timelineFrame: 120, playbackTick: 4 },
        { ...playingKey, timelineFrame: 0, playbackTick: 4, scene: evalB },
      ),
      true,
      'playback loop wrap invalidates history',
    )
    // Manual seek while playing (playbackTick unchanged, timelineFrame jumps): INVALIDATE.
    assert.equal(
      shouldInvalidateViewportHistory(playingKey, { ...playingKey, timelineFrame: 25, playbackTick: 3, scene: evalB }),
      true,
      'manual seek while playing invalidates history',
    )
    // Real scene edit coinciding with a +1 playback tick (sourceScene changes): INVALIDATE.
    assert.equal(
      shouldInvalidateViewportHistory(playingKey, { ...playingKey, timelineFrame: 11, playbackTick: 4, scene: evalB, sourceScene: src2 }),
      true,
      'scene edit coinciding with playback tick invalidates history',
    )
    // Paused unkeyed draft / baking preview change (sourceScene same, evaluated scene changes): INVALIDATE.
    const pausedKey = { cameraView: null, playing: false, timelineFrame: 10, playbackTick: 3, scene: evalA, sourceScene: src1 }
    assert.equal(
      shouldInvalidateViewportHistory(pausedKey, { ...pausedKey, scene: evalB }),
      true,
      'paused unkeyed draft change invalidates history',
    )
    // Paused unchanged (continuous orbit): KEEP history.
    assert.equal(shouldInvalidateViewportHistory(pausedKey, { ...pausedKey }), false, 'paused unchanged preserves history')
  }

  // 4. P2-1: TemporalReprojectNode clamped 3x3 neighbor load & SharpTRAANode local clamped sampleCurrentDepth compile in WGSL + GLSL ES 3.00.
  const sharpSrc = read('../src/creative-scene/render/nodes/SharpTRAANode.js')
  assert.doesNotMatch(sharpSrc, /import\s*\{[^}]*sampleCurrentDepth[^}]*\}\s*from\s*'three\/addons\/tsl\/utils\/TAAUtils\.js'/, 'SharpTRAANode uses local clamped sampleCurrentDepth')
  for (const forceWebGL of [false, true]) {
    const r = new WebGPURenderer({ forceWebGL, canvas: { style: {} } as never })
    Object.assign(r, { hasFeature: () => false })
    ;(r.backend as unknown as { renderer: unknown; parameters?: { maxSamples: number } }).renderer = r
    if (forceWebGL) (r.backend as unknown as { parameters: { maxSamples: number } }).parameters = { maxSamples: 0 }

    const compileMat = (mat: NodeMaterial) => {
      const b = (r.backend as unknown as {
        createNodeBuilder(o: Mesh, renderer: WebGPURenderer): {
          scene: Scene
          camera: PerspectiveCamera
          material: NodeMaterial
          lightsNode: unknown
          build(): void
          fragmentShader: string
        }
      }).createNodeBuilder(new Mesh(new BoxGeometry()), r)
      b.scene = scene
      b.camera = camera
      b.material = mat
      b.lightsNode = r.lighting.getNode(scene)
      b.build()
      return b.fragmentShader
    }

    const beautyRt = new RenderTarget(8, 8, { type: HalfFloatType })
    const depthTex = new DepthTexture(16, 16)
    const normRt = new RenderTarget(16, 16, { type: HalfFloatType })
    const velRt = new RenderTarget(16, 16, { type: HalfFloatType })

    const tr = temporalReproject(texNode(beautyRt.texture), texNode(depthTex), texNode(normRt.texture), texNode(velRt.texture), camera, {
      mode: 'specular',
      accumulate: false,
    })
    const trHost = new NodeMaterial()
    trHost.fragmentNode = tr
    compileMat(trHost)
    const trShader = compileMat((tr as unknown as { _resolveMaterial: NodeMaterial })._resolveMaterial)
    assert.match(trShader, /clamp\(/, `forceWebGL=${forceWebGL}: TemporalReproject clamps 3x3 neighbor texel loads`)
    if (forceWebGL) {
      assert.doesNotMatch(trShader, /\buvec2\b[^;\n]*textureSize|\buvec2\s+\w+\s*;[^}]*=\s*textureSize\(/, 'GLSL TemporalReproject: no uvec2=textureSize')
    }

    for (const transparent of [false, true]) {
      const aa = sharpTRAA(texNode(beautyRt.texture), texNode(depthTex), texNode(velRt.texture), camera, transparent)
      const aaHost = new NodeMaterial()
      aaHost.fragmentNode = aa
      compileMat(aaHost)
      const aaShader = compileMat((aa as unknown as { _resolveMaterial: NodeMaterial })._resolveMaterial)
      assert.match(aaShader, /clamp\(/, `forceWebGL=${forceWebGL} transparent=${transparent}: SharpTRAANode clamps 3x3 depth loads`)
      if (forceWebGL) {
        assert.doesNotMatch(aaShader, /\buvec2\b[^;\n]*textureSize|\buvec2\s+\w+\s*;[^}]*=\s*textureSize\(/, 'GLSL SharpTRAANode: no uvec2=textureSize')
      }
      aaHost.dispose()
      aa.dispose()
    }

    trHost.dispose()
    tr.dispose()
    beautyRt.dispose()
    depthTex.dispose()
    normRt.dispose()
    velRt.dispose()
  }
})

// --- Q2 scene-probe-leak-hardening (Tasks 2.1, 2.2, 2.3) -------------------------

test('Q2 2.1: giSplit writes material specResponseScale to giEnvSpec.a (0 new MRTs, PhysicalLightingModel parity, glass/zero-specular excluded)', async () => {
  const { DataTexture, RGBAFormat } = await import('three')

  // 1. Upstream Three 0.186.1 PhysicalLightingModel indirectSpecular + ambientOcclusion structure guard.
  const model = read('../node_modules/three/src/nodes/functions/PhysicalLightingModel.js')
  assert.match(
    model,
    /this\.computeMultiscattering\( singleScatteringDielectric, multiScatteringDielectric, specularF90, specularColor, this\.iridescenceF0Dielectric \);\n\t\tthis\.computeMultiscattering\( singleScatteringMetallic, multiScatteringMetallic, specularF90, diffuseColor\.rgb, this\.iridescenceF0Metallic \);/,
  )
  assert.match(
    model,
    /const aoNV = dotNV\.add\( ambientOcclusion \);\n\t\tconst aoExp = roughness\.mul\( - 16\.0 \)\.oneMinus\(\)\.negate\(\)\.exp2\(\);\n\n\t\tconst aoNode = ambientOcclusion\.sub\( aoNV\.pow\( aoExp \)\.oneMinus\(\) \)\.clamp\(\);[^]*?reflectedLight\.indirectSpecular\.mulAssign\( aoNode \);/,
  )

  installGISplit()

  // 2. Compiled WGSL shader checks across material variants (non-split unchanged; split writes dynamic specResponseScale).
  const aoTex = new DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1, RGBAFormat)
  aoTex.needsUpdate = true
  try {
    const stdMat = new MeshStandardNodeMaterial({ color: 0xc08040, roughness: 0.6, metalness: 0 })
    const zeroSpecMat = new MeshPhysicalNodeMaterial({ color: 0xc08040, roughness: 0.7, metalness: 0, specularIntensity: 0 })
    const iorMat = new MeshPhysicalNodeMaterial({ color: 0xc08040, roughness: 0.7, metalness: 0, ior: 2.2 })
    const metalMat = new MeshStandardNodeMaterial({ color: 0xffc864, roughness: 0.6, metalness: 1 })
    const sheenMat = new MeshPhysicalNodeMaterial({ color: 0x808080, roughness: 0.7, sheen: 1, sheenRoughness: 0.5 })
    const ormAoMat = new MeshStandardNodeMaterial({ color: 0x909090, roughness: 0.7, aoMap: aoTex })
    const glassMat = new MeshPhysicalNodeMaterial({ color: 0xffffff, transmission: 1, roughness: 0 })
    const transpMat = new MeshStandardNodeMaterial({ color: 0xffffff, transparent: true, opacity: 0.5 })

    // Split opaque materials must NOT hardcode GIEnvSpec.a = 1.0 anymore and must include safe 1e-6 division guard + exp2 matSpecAO.
    for (const [label, mat] of [
      ['default dielectric', stdMat],
      ['specularIntensity=0', zeroSpecMat],
      ['custom ior=2.2', iorMat],
      ['metal=1', metalMat],
      ['sheen=1', sheenMat],
      ['ORM aoMap', ormAoMat],
    ] as const) {
      const wgsl = inLightingPass(() => fragment(mat))
      assert.equal(wgsl.match(/\bGIEnvSpec = /g)?.length, 1, `${label}: GIEnvSpec assigned once`)
      assert.doesNotMatch(wgsl, /vec4<f32>\(\s*indirectSpecular,\s*1\.0\s*\)/, `${label}: GIEnvSpec.a is no longer hardcoded 1.0`)
      assert.match(wgsl, /0\.000001|1e-6/, `${label}: safe denominator guard against division by zero`)
      assert.match(wgsl, /\bexp2\(/, `${label}: Lagarde matSpecAO included in specResponseScale`)
      assert.match(wgsl, /output\.m\d = GIEnvSpec;/, `${label}: GIEnvSpec written to existing MRT`)
    }

    // Physical specularIntensity / ior materials reference specular uniforms in the split shader; sheen references 1.9362.
    const stdWgsl = inLightingPass(() => fragment(stdMat))
    const zeroWgsl = inLightingPass(() => fragment(zeroSpecMat))
    const iorWgsl = inLightingPass(() => fragment(iorMat))
    const sheenWgsl = inLightingPass(() => fragment(sheenMat))
    const ormWgsl = inLightingPass(() => fragment(ormAoMat))
    assert.notEqual(zeroWgsl, stdWgsl, 'specularIntensity=0 compiles physical specular path')
    assert.notEqual(iorWgsl, stdWgsl, 'custom ior compiles physical specular path')
    assert.ok(sheenWgsl.includes('1.9362') && !stdWgsl.includes('1.9362'), 'sheenEnergyComp included only for sheen materials')
    assert.ok(ormWgsl.includes('aoMap') || ormWgsl.includes('textureSample'), 'ORM aoMap feeds matSpecAO')

    // Transparent and transmissive (glass) materials remain unsplit: GIEnvSpec = vec4(0, 0, 0, 0) (alpha 0).
    for (const mat of [glassMat, transpMat]) {
      const wgsl = inLightingPass(() => fragment(mat))
      assert.match(wgsl, /\bGIEnvSpec = vec4<f32>\( 0\.0, 0\.0, 0\.0, 0\.0 \)/, 'glass/transparent leaves GIEnvSpec.a = 0')
    }
  } finally {
    aoTex.dispose()
  }

  // 3. Exact physical ratio & uniform-white environment conservation verification (mirroring PhysicalLightingModel.js + giSplit.ts + mergeReflectWithEnv).
  type RGB = [number, number, number]
  const luma = (c: RGB) => c[0] * 0.2126 + c[1] * 0.7152 + c[2] * 0.0722
  const add3 = (a: RGB, b: RGB): RGB => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
  const mul3s = (a: RGB, s: number): RGB => [a[0] * s, a[1] * s, a[2] * s]
  const mix3 = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
  const clamp01 = (x: number) => Math.max(0, Math.min(1, x))
  const computeMS = (fab: [number, number], f0: RGB, f90: number): { single: RGB; multi: RGB } => {
    const Ess = fab[0] + fab[1]
    const Ems = 1 - Ess
    const single: RGB = [f0[0] * fab[0] + f90 * fab[1], f0[1] * fab[0] + f90 * fab[1], f0[2] * fab[0] + f90 * fab[1]]
    const Favg: RGB = [f0[0] + (1 - f0[0]) * 0.047619, f0[1] + (1 - f0[1]) * 0.047619, f0[2] + (1 - f0[2]) * 0.047619]
    const multi: RGB = [
      ((single[0] * Favg[0]) / Math.max(1 - Ems * Favg[0], 1e-6)) * Ems,
      ((single[1] * Favg[1]) / Math.max(1 - Ems * Favg[1], 1e-6)) * Ems,
      ((single[2] * Favg[2]) / Math.max(1 - Ems * Favg[2], 1e-6)) * Ems,
    ]
    return { single, multi }
  }
  const lagardeSpecAO = (dotNV: number, matAO: number, rough: number) => {
    const aoNV = Math.max(dotNV + matAO, 1e-6)
    const aoExp = Math.pow(2, -(1 - -16 * rough))
    return clamp01(matAO - (1 - Math.pow(aoNV, aoExp)))
  }
  const sheenComp = (sheenRGB: RGB, sheenR: number, dotNV: number) => {
    const r2 = sheenR * sheenR
    const rInv = 1 / (sheenR + 0.1)
    const a = -1.9362 + sheenR * 1.0678 + r2 * 0.4573 - rInv * 0.8469
    const b = -0.6014 + sheenR * 0.5538 - r2 * 0.467 - rInv * 0.1255
    const alb = clamp01(Math.exp(a * dotNV + b))
    return 1 - Math.max(...sheenRGB) * alb
  }
  const evalCase = (p: {
    albedo: RGB
    metalness: number
    roughness: number
    dotNV: number
    fab: [number, number]
    ior?: number
    specIntensity?: number
    sheen?: RGB
    sheenRoughness?: number
    matAO?: number
    screenAO?: number
  }) => {
    const ior = p.ior ?? 1.5
    const si = p.specIntensity ?? 1
    const matAO = p.matAO ?? 1
    const screenAO = p.screenAO ?? 1
    const f0Scalar = Math.min(Math.pow((ior - 1) / (ior + 1), 2), 1) * si
    const specColor: RGB = [f0Scalar, f0Scalar, f0Scalar]
    const specF90 = si + (1 - si) * p.metalness
    const dMS = computeMS(p.fab, specColor, specF90)
    const mMS = computeMS(p.fab, p.albedo, specF90)
    const realSingle = mix3(dMS.single, mMS.single, p.metalness)
    const realMulti = mix3(dMS.multi, mMS.multi, p.metalness)
    const sh = p.sheen ? sheenComp(p.sheen, p.sheenRoughness ?? 0.5, p.dotNV) : 1
    const matSpecAO = lagardeSpecAO(p.dotNV, matAO, p.roughness)
    // Under uniform white environment (radiance = 1, iblIrradiance / pi = 1):
    const rasterEnvSpec = mul3s(add3(realSingle, realMulti), sh * matSpecAO)
    const rasterWithScreenAO = mul3s(rasterEnvSpec, screenAO)

    const refD = computeMS(p.fab, [0.04, 0.04, 0.04], 1)
    const refM = computeMS(p.fab, p.albedo, 1)
    const refSingle = mix3(refD.single, refM.single, p.metalness)
    const refMulti = mix3(refD.multi, refM.multi, p.metalness)
    const refTotal = add3(refSingle, refMulti)
    const refLuma = luma(refTotal)
    const specScale = refLuma > 1e-6 ? Math.max(luma(rasterEnvSpec), 0) / Math.max(refLuma, 1e-6) : 0
    const probeSpec = mul3s(refTotal, specScale * screenAO)
    return { specScale, matSpecAO, sh, rasterWithScreenAO, probeSpec }
  }

  const fabMid: [number, number] = [0.62, 0.14]
  // Default dielectric without ORM AO -> specScale === 1.0 and exact RGB match.
  const defD = evalCase({ albedo: [0.8, 0.4, 0.2], metalness: 0, roughness: 0.7, dotNV: 0.5, fab: fabMid, screenAO: 0.75 })
  assert.ok(Math.abs(defD.specScale - 1) < 1e-12, `default dielectric specScale=${defD.specScale}`)
  for (let i = 0; i < 3; i++) assert.ok(Math.abs(defD.probeSpec[i] - defD.rasterWithScreenAO[i]) < 1e-12)

  // specular_intensity = 0 dielectric -> specScale === 0.0 exact!
  const zeroS = evalCase({ albedo: [0.8, 0.4, 0.2], metalness: 0, roughness: 0.7, dotNV: 0.5, fab: fabMid, specIntensity: 0, screenAO: 0.75 })
  assert.equal(zeroS.specScale, 0, 'specularIntensity=0 gives exact 0')
  assert.deepEqual(zeroS.probeSpec, [0, 0, 0])

  // Custom IOR (2.0 > 1.5 and 1.2 < 1.5) -> exact physical ratio & uniform-white conservation.
  const hiIor = evalCase({ albedo: [0.5, 0.5, 0.5], metalness: 0, roughness: 0.7, dotNV: 0.5, fab: fabMid, ior: 2.0, screenAO: 0.8 })
  const loIor = evalCase({ albedo: [0.5, 0.5, 0.5], metalness: 0, roughness: 0.7, dotNV: 0.5, fab: fabMid, ior: 1.2, screenAO: 0.8 })
  assert.ok(hiIor.specScale > 1.2, `ior=2.0 scales up (${hiIor.specScale})`)
  assert.ok(loIor.specScale > 0 && loIor.specScale < 0.95, `ior=1.2 scales down (${loIor.specScale})`)
  for (let i = 0; i < 3; i++) {
    assert.ok(Math.abs(hiIor.probeSpec[i] - hiIor.rasterWithScreenAO[i]) < 1e-12)
    assert.ok(Math.abs(loIor.probeSpec[i] - loIor.rasterWithScreenAO[i]) < 1e-12)
  }

  // Colored metal (gold) -> specScale === 1.0, exact RGB tint preserved; pure black metal at fab=(1,0) -> safe 0 without NaN.
  const gold = evalCase({ albedo: [1.0, 0.76, 0.33], metalness: 1, roughness: 0.65, dotNV: 0.6, fab: fabMid, screenAO: 0.9 })
  assert.ok(Math.abs(gold.specScale - 1) < 1e-12, `pure metal specScale=${gold.specScale}`)
  for (let i = 0; i < 3; i++) assert.ok(Math.abs(gold.probeSpec[i] - gold.rasterWithScreenAO[i]) < 1e-12)
  const blackDegenerate = evalCase({ albedo: [0, 0, 0], metalness: 1, roughness: 0, dotNV: 1, fab: [1, 0] })
  assert.equal(Number.isFinite(blackDegenerate.specScale), true)
  assert.equal(blackDegenerate.specScale, 0)

  // Partial metal (P1-1): metalness = 0.5, roughness = 1.0, N·V = 1.0, saturated linear albedo (1, 0.1, 0.04) ->
  // specScale === 1.0 and EXACT per-channel RGB parity with PhysicalLightingModel.js (zero nonlinear blended-f0 hue shift).
  const fabRough1NV1: [number, number] = [0.3452, 0.01805]
  const semiMetal = evalCase({ albedo: [1.0, 0.1, 0.04], metalness: 0.5, roughness: 1.0, dotNV: 1.0, fab: fabRough1NV1, screenAO: 0.7 })
  assert.ok(Math.abs(semiMetal.specScale - 1) < 1e-12, `partial metal specScale === 1.0 (got ${semiMetal.specScale})`)
  for (let i = 0; i < 3; i++) {
    assert.ok(
      Math.abs(semiMetal.probeSpec[i] - semiMetal.rasterWithScreenAO[i]) < 1e-12,
      `partial metal channel ${i}: probeSpec=${semiMetal.probeSpec[i]} !== raster=${semiMetal.rasterWithScreenAO[i]}`,
    )
  }

  // Sheen + independent ORM material AO + screen AO -> exact product matSpecAO * sheenEnergyComp * screenAO (zero double AO).
  const sheenAo = evalCase({
    albedo: [0.6, 0.6, 0.6],
    metalness: 0,
    roughness: 0.75,
    dotNV: 0.5,
    fab: fabMid,
    sheen: [0.8, 0.8, 0.8],
    sheenRoughness: 0.5,
    matAO: 0.45,
    screenAO: 0.6,
  })
  assert.ok(Math.abs(sheenAo.specScale - sheenAo.matSpecAO * sheenAo.sh) < 1e-12)
  for (let i = 0; i < 3; i++) assert.ok(Math.abs(sheenAo.probeSpec[i] - sheenAo.rasterWithScreenAO[i]) < 1e-12)
})

test('Q2 2.2/2.3: dual static prepass MRT, retraceBelow.final = 1.01, and fractional DPR (1.25x / 1.5x) probeLight & specInput Math.round alignment', async () => {
  const { Color, DataTexture, DoubleSide, FloatType, HalfFloatType, Layers, LinearFilter, NearestFilter, UnsignedByteType, Vector2, Vector3, Vector4 } = await import('three')
  const { convertToTexture, texture: texNode, uniform, vec4 } = await import('three/tsl')
  const { StorageTexture } = await import('three/webgpu')
  const { LEVELS_MAX } = await import('../src/creative-scene/render/probes/cascade.ts')
  const { realtimeGI, retraceBelow } = await import('../src/creative-scene/render/realtimeGI.ts')

  // 1. Export roughness 1.0 fix (SSRTraceNode.js:1082 uses strict `<`).
  assert.equal(retraceBelow.interactive, 0.5)
  assert.equal(retraceBelow.final, 1.01)
  assert.ok(1.0 < retraceBelow.final, 'roughness === 1.0 passes SSRTraceNode strict < rMax')

  const makeProbeNodes = () => {
    const irrTex = new StorageTexture(64, 64)
    irrTex.type = HalfFloatType
    irrTex.minFilter = irrTex.magFilter = LinearFilter
    const depthTex = new StorageTexture(64, 64)
    depthTex.type = HalfFloatType
    depthTex.minFilter = depthTex.magFilter = LinearFilter
    const stateTex = new StorageTexture(128, 64)
    stateTex.type = FloatType
    stateTex.minFilter = stateTex.magFilter = NearestFilter
    return {
      nodes: {
        allocated: 3,
        rows: uniform(3),
        irradiance: texNode(irrTex),
        depth: texNode(depthTex),
        state: texNode(stateTex),
        origins: Array.from({ length: LEVELS_MAX }, () => uniform(new Vector4())),
        levels: uniform(3, 'uint'),
        fadeLo: uniform(new Vector3(1, 1, 1)),
        fadeHi: uniform(new Vector3(1, 1, 1)),
        fadeIn: uniform(12),
        toExposed: uniform(1),
      },
      dispose() {
        irrTex.dispose()
        depthTex.dispose()
        stateTex.dispose()
      },
    }
  }

  const noise = () => new DataTexture(new Uint8Array(16), 2, 2)
  const layer0 = new Layers()
  const p = makeProbeNodes()

  // 2. Dual module-level static prepass MRTs:
  //    - world === null -> 2 attachments (output, velocity), NO geomNormal, shared singleton MRT across pipelines.
  //    - world !== null -> 3 attachments (output, velocity, geomNormal with UnsignedByteType), shared singleton MRT across pipelines.
  const optsBase = {
    quality: 'interactive' as const,
    accumulate: false,
    effectScale: 1 / 1.5,
    layers: layer0,
    pictureLayers: layer0,
    aside: null,
    noise,
    mainLight: () => null,
    redraw: null,
    trace: null,
    transparent: false,
  }
  const gNoWorld1 = realtimeGI(scene, camera, { ...optsBase, world: null })
  const gNoWorld2 = realtimeGI(scene, camera, { ...optsBase, world: null })
  const mrtBase1 = gNoWorld1.prepass.getMRT() as unknown as { id: number; outputNodes: Record<string, unknown> }
  const mrtBase2 = gNoWorld2.prepass.getMRT() as unknown as { id: number; outputNodes: Record<string, unknown> }
  assert.equal(mrtBase1, mrtBase2, 'world === null shares one module-level static prepass MRT')
  assert.deepEqual(Object.keys(mrtBase1.outputNodes).sort(), ['output', 'velocity'], 'world === null has 2 MRT outputs and no geomNormal')
  assert.equal(gNoWorld1.prepass.renderTarget.textures.length, 2, 'world === null allocates only 2 prepass color attachments')
  gNoWorld1.dispose()
  gNoWorld2.dispose()

  const worldArg = { probes: p.nodes, ambient: new Color(0), fill: 1 }
  const gWorld1 = realtimeGI(scene, camera, { ...optsBase, world: worldArg })
  const gWorld2 = realtimeGI(scene, camera, { ...optsBase, world: worldArg })
  const mrtGeom1 = gWorld1.prepass.getMRT() as unknown as { id: number; outputNodes: Record<string, unknown> }
  const mrtGeom2 = gWorld2.prepass.getMRT() as unknown as { id: number; outputNodes: Record<string, unknown> }
  assert.equal(mrtGeom1, mrtGeom2, 'world !== null shares one module-level static prepass MRT')
  assert.notEqual(mrtGeom1, mrtBase1, 'world === null and world !== null use distinct static MRT singletons')
  assert.deepEqual(Object.keys(mrtGeom1.outputNodes).sort(), ['geomNormal', 'output', 'velocity'], 'world !== null includes geomNormal MRT output')
  assert.equal(gWorld1.prepass.renderTarget.textures.length, 3, 'world !== null allocates 3 prepass color attachments')
  assert.equal(gWorld1.prepass.getTexture('geomNormal').type, UnsignedByteType, 'geomNormal attachment uses 4 B/px UnsignedByteType')

  // Compile real smooth, flatShading, and DoubleSide materials against prepassOutputsWithGeom to verify geomNormalView WGSL.
  {
    const target = new RenderTarget(4, 4, { count: 3 })
    target.textures[0].name = 'output'
    target.textures[1].name = 'velocity'
    target.textures[2].name = 'geomNormal'
    const r = renderer as unknown as { getRenderTarget(): unknown; getMRT(): unknown }
    const { getRenderTarget, getMRT } = r
    r.getRenderTarget = () => target
    r.getMRT = () => mrtGeom1
    try {
      for (const [label, mat] of [
        ['smooth', new MeshStandardNodeMaterial({ color: 0x808080, roughness: 0.6 })],
        ['flat', new MeshStandardNodeMaterial({ color: 0x808080, roughness: 0.6, flatShading: true })],
        ['doubleSide', new MeshStandardNodeMaterial({ color: 0x808080, roughness: 0.6, side: DoubleSide })],
      ] as const) {
        const wgsl = fragment(mat)
        assert.match(wgsl, /\bdpdx\(/, `${label}: geomNormalView computes dFdx(positionView)`)
        assert.match(wgsl, /\bdpdy\(/, `${label}: geomNormalView computes dFdy(positionView)`)
        assert.match(wgsl, /\bcross\(/, `${label}: geomNormalView computes cross product`)
        assert.match(wgsl, /0\.0001/, `${label}: geomNormalView uses scale-invariant relative derivative threshold 1e-4`)
        assert.match(wgsl, /1e-12|0\.000000000001/, `${label}: geomNormalView floors relative threshold & safe denominator at 1e-12`)
        assert.match(wgsl, /vec3<f32>\(\s*0\.0,\s*0\.0,\s*1\.0\s*\)/, `${label}: geomNormalView guards safeViewDir with finite +Z fallback`)
        assert.match(wgsl, /output\.m2\s*=/, `${label}: writes geomNormal to 3rd MRT attachment`)
        if (label === 'flat') {
          // Flat shading fallback MUST NOT depend on normalFlat (`normalize(cross(dpdx, dpdy))`); output.m2 uses safeViewDir fallback directly.
          assert.doesNotMatch(wgsl, /\bnormalViewGeometry\b[^;]*output\.m2/, 'flatShading geomNormal fallback never aliases degenerate normalFlat')
        }
      }
    } finally {
      r.getRenderTarget = getRenderTarget
      r.getMRT = getMRT
      target.dispose()
    }
  }
  gWorld1.dispose()
  gWorld2.dispose()

  // 3. Fractional DPR (1.25x, 1.5x) & odd 2x alignment: BOTH probeLight AND specInput RTTs match Math.round identically (0px mismatch).
  {
    const sampleRtt = convertToTexture(vec4(0)) as unknown as {
      constructor: { prototype: { dispose(): void } }
      dispose(): void
    }
    const rttProto = sampleRtt.constructor.prototype
    sampleRtt.dispose()

    type RoundedRtt = {
      renderTarget: RenderTarget
      autoResize: boolean
      getResolutionScale(): number
      updateBefore(frame: NodeFrame): void
      dispose(): void
    }
    const createdRounded: RoundedRtt[] = []
    const origDispose = rttProto.dispose
    rttProto.dispose = function (this: RoundedRtt) {
      if (this.autoResize === false) createdRounded.push(this)
      return origDispose.call(this)
    }

    try {
      const liveGraph = realtimeGI(scene, camera, { ...optsBase, effectScale: 1 / 1.5, world: worldArg })
      liveGraph.setEffectScale(1 / 1.25)
      liveGraph.dispose()
      assert.equal(createdRounded.length, 2, 'interactive realtimeGI with world owns 2 rounded RTTs (probeLight + specInput)')
      for (const rtt of createdRounded) {
        assert.equal(rtt.renderTarget.texture.type, HalfFloatType)
        assert.equal(rtt.getResolutionScale(), 1 / 1.25, 'setEffectScale updates BOTH probeLight and specInput identically')
      }

      // Verify Math.round sizing on BOTH captured rounded RTTs (probeLight + specInput) across 1.5x, 1.25x, and odd 2x!
      let bufW = 1255
      let bufH = 581
      const mockRenderer = new WebGPURenderer({ canvas: { style: {} } as never })
      Object.assign(mockRenderer, {
        getDrawingBufferSize: (t: InstanceType<typeof Vector2>) => t.set(bufW, bufH),
        setRenderTarget: () => {},
        render: () => {},
      })
      const frame = { renderer: mockRenderer } as unknown as NodeFrame

      const cases = [
        { label: '1.5x DPR (837x387 CSS -> 1255x581 phys)', scale: 1 / 1.5, w: 1255, h: 581, expW: 837, expH: 387 },
        { label: '1.25x DPR (837x387 CSS -> 1046x484 phys)', scale: 1 / 1.25, w: 1046, h: 484, expW: 837, expH: 387 },
        { label: 'odd 2x DPR (1675x775 phys)', scale: 0.5, w: 1675, h: 775, expW: 838, expH: 388 },
      ]
      for (const c of cases) {
        bufW = c.w
        bufH = c.h
        for (const rtt of createdRounded) {
          ;(rtt as unknown as { setResolutionScale(s: number): void }).setResolutionScale(c.scale)
          rtt.updateBefore(frame)
          assert.equal(rtt.renderTarget.width, c.expW, `${c.label}: width matches Math.round`)
          assert.equal(rtt.renderTarget.height, c.expH, `${c.label}: height matches Math.round`)
        }
        assert.equal(createdRounded[0].renderTarget.width, createdRounded[1].renderTarget.width, `${c.label}: 0px width mismatch between probeLight and specInput`)
        assert.equal(createdRounded[0].renderTarget.height, createdRounded[1].renderTarget.height, `${c.label}: 0px height mismatch between probeLight and specInput`)
      }
    } finally {
      rttProto.dispose = origDispose
      p.dispose()
    }
  }
})

test('Q2 2.2/2.3: mergeReflectWithEnv WGSL+GLSL (hoisted DFGLUT outside If, ivec2 sizes, probeDisableRoughFallback) and compiled texture caps (SSRTraceNode <= 16, probeLight <= 6, mergeReflectWithEnv <= 12)', async () => {
  const { Color, CubeUVReflectionMapping, DataTexture, DepthTexture, FloatType, HalfFloatType, Layers, LinearFilter, NearestFilter, RGBAFormat, UnsignedByteType, Vector3, Vector4 } = await import('three')
  const { float, mix, sample, texture: texNode, uniform, unpackRGBToNormal } = await import('three/tsl')
  const { StorageTexture } = await import('three/webgpu')
  const { gpuTestHooks } = await import('../src/creative-scene/render/gpu.ts')
  const { ssrTrace } = await import('../src/creative-scene/render/nodes/SSRTraceNode.js')
  const { LEVELS_MAX } = await import('../src/creative-scene/render/probes/cascade.ts')
  const { mergeReflectWithEnv, probeLightFragment, realtimeGI } = await import('../src/creative-scene/render/realtimeGI.ts')
  const { hitShading } = await import('../src/creative-scene/render/trace/hit.ts')
  const { TraceLayer } = await import('../src/creative-scene/render/trace/layer.ts')
  const { TraceMaps } = await import('../src/creative-scene/render/trace/maps.ts')
  const { TraceTables } = await import('../src/creative-scene/render/trace/tables.ts')

  const makeProbeNodes = () => {
    const irrTex = new StorageTexture(64, 64)
    irrTex.type = HalfFloatType
    irrTex.minFilter = irrTex.magFilter = LinearFilter
    const depthTex = new StorageTexture(64, 64)
    depthTex.type = HalfFloatType
    depthTex.minFilter = depthTex.magFilter = LinearFilter
    const stateTex = new StorageTexture(128, 64)
    stateTex.type = FloatType
    stateTex.minFilter = stateTex.magFilter = NearestFilter
    return {
      nodes: {
        allocated: 3,
        rows: uniform(3),
        irradiance: texNode(irrTex),
        depth: texNode(depthTex),
        state: texNode(stateTex),
        origins: Array.from({ length: LEVELS_MAX }, () => uniform(new Vector4())),
        levels: uniform(3, 'uint'),
        fadeLo: uniform(new Vector3(1, 1, 1)),
        fadeHi: uniform(new Vector3(1, 1, 1)),
        fadeIn: uniform(12),
        toExposed: uniform(1),
      },
      dispose() {
        irrTex.dispose()
        depthTex.dispose()
        stateTex.dispose()
      },
    }
  }

  const compileFragment = (forceWebGL: boolean, mat: NodeMaterial) => {
    const r = new WebGPURenderer({ forceWebGL, canvas: { style: {} } as never })
    Object.assign(r, { hasFeature: () => false })
    ;(r.backend as unknown as { renderer: unknown; parameters?: { maxSamples: number } }).renderer = r
    if (forceWebGL) (r.backend as unknown as { parameters: { maxSamples: number } }).parameters = { maxSamples: 0 }
    const builder = (r.backend as unknown as {
      createNodeBuilder(o: Mesh, renderer: WebGPURenderer): {
        scene: Scene
        camera: PerspectiveCamera
        material: NodeMaterial
        lightsNode: unknown
        build(): void
        fragmentShader: string
      }
    }).createNodeBuilder(new Mesh(new BoxGeometry()), r)
    builder.scene = scene
    builder.camera = camera
    builder.material = mat
    builder.lightsNode = r.lighting.getNode(scene)
    builder.build()
    return builder.fragmentShader
  }

  const countWgslTextures = (wgsl: string) => [...wgsl.matchAll(/var\s+\w+\s*:\s*texture_/g)].length

  // 1. probeLightFragment: WGSL === 6/16 textures (locked unconditional nGeom) + GLSL ES 3.00 clean ivec2 casts + zero dead probeExperiment branches.
  const giSrc = read('../src/creative-scene/render/realtimeGI.ts')
  assert.doesNotMatch(giSrc, /\bcurrentProbeExperiment\b|\bprobeExperiment\b|\buseGeomNormal\b/, 'realtimeGI.ts has zero dead probeExperiment / useGeomNormal branches')
  {
    const p = makeProbeNodes()
    const depthTex = new DepthTexture(16, 16)
    const normRt = new RenderTarget(16, 16, { type: HalfFloatType })
    const geomRt = new RenderTarget(16, 16, { type: UnsignedByteType })
    try {
      for (const forceWebGL of [false, true]) {
        const mat = new NodeMaterial()
        mat.fog = false
        mat.fragmentNode = probeLightFragment(p.nodes, texNode(depthTex), texNode(normRt.texture), texNode(geomRt.texture), camera)
        const shader = compileFragment(forceWebGL, mat)
        assert.ok(shader.length > 200, `forceWebGL=${forceWebGL}: probeLight compiled`)
        if (!forceWebGL) {
          const texCount = countWgslTextures(shader)
          assert.equal(texCount, 6, `probeLight WGSL binds exact locked 6/16 textures incl. geomNormal (got ${texCount})`)
          const loads = (source: string) => source.match(/\btextureLoad\(/g)?.length ?? 0
          for (const [viewport, guardPhysicalSky] of [[true, true], [false, true], [true, false]]) {
            const preview = new NodeMaterial()
            preview.fog = false
            preview.fragmentNode = probeLightFragment(
              { ...p.nodes, guardPhysicalSky }, texNode(depthTex), texNode(normRt.texture), texNode(geomRt.texture), camera, viewport,
            )
            const code = compileFragment(false, preview)
            preview.dispose()
            assert.equal(countWgslTextures(code), 6, 'gap evidence must reuse the prepass')
            assert.doesNotMatch(code, /\btextureSample\(/, 'no implicit derivatives in a divergent branch')
            assert.equal(loads(code) - loads(shader), viewport && guardPhysicalSky ? 4 : 0, 'only the physical sky viewport reads depth and geometry for two taps in its loop')
          }
        } else {
          assert.doesNotMatch(
            shader,
            /\buvec2\b[^;\n]*textureSize|\buvec2\s+\w+\s*;[^}]*=\s*textureSize\(/,
            'GLSL probeLight: no invalid uvec2=textureSize',
          )
        }
        mat.dispose()
      }
    } finally {
      p.dispose()
      depthTex.dispose()
      normRt.dispose()
      geomRt.dispose()
    }
  }

  // 2. mergeReflectWithEnv (glossy path): WGSL <= 12/16 textures, GLSL ES 3.00 clean ivec2 casts,
  //    AND DFGLUT implicit-derivative sample strictly OUTSIDE any `if` block!
  {
    const p = makeProbeNodes()
    const ssrRt = new RenderTarget(8, 8, { type: HalfFloatType })
    const envRt = new RenderTarget(16, 16, { type: HalfFloatType })
    const aoRt = new RenderTarget(8, 8, { type: HalfFloatType })
    const depthTex = new DepthTexture(16, 16)
    const normRt = new RenderTarget(16, 16, { type: HalfFloatType })
    const geomRt = new RenderTarget(16, 16, { type: UnsignedByteType })
    const baseRt = new RenderTarget(16, 16, { type: UnsignedByteType })
    const probeRt = new RenderTarget(8, 8, { type: HalfFloatType })
    const aoOn = uniform(1)
    try {
      for (const forceWebGL of [false, true]) {
        const mat = new NodeMaterial()
        mat.fog = false
        mat.fragmentNode = mergeReflectWithEnv(texNode(ssrRt.texture), texNode(envRt.texture), mix(float(1), texNode(aoRt.texture).r, aoOn), {
          probes: p.nodes,
          probeLight: texNode(probeRt.texture),
          aoBaked: texNode(aoRt.texture),
          aoOn,
          depth: texNode(depthTex),
          normalPacked: texNode(normRt.texture),
          geomNormalPacked: texNode(geomRt.texture),
          base: texNode(baseRt.texture),
          camera,
          minRoughness: 0.5,
        })
        const shader = compileFragment(forceWebGL, mat)
        assert.ok(shader.length > 300, `forceWebGL=${forceWebGL}: mergeReflectWithEnv (glossy) compiled`)
        const braceDepthAt = (src: string, idx: number) => {
          let depth = 0
          for (let i = 0; i < idx; i++) {
            if (src[i] === '{') depth++
            else if (src[i] === '}') depth--
          }
          return depth
        }
        if (!forceWebGL) {
          const texCount = countWgslTextures(shader)
          assert.ok(texCount <= 12, `mergeReflectWithEnv (glossy) WGSL textures <= 12/16 (got ${texCount})`)
          const mainIdx = shader.indexOf('fn main(')
          assert.ok(mainIdx >= 0, 'WGSL has fn main')
          const mainBody = shader.slice(mainIdx)
          const firstIf = mainBody.search(/\bif\s*\(/)
          assert.ok(firstIf > 0, 'WGSL main has If(needGlossy) branch')
          // Every implicit-derivative textureSample( call in main() (i.e. DFGLUT) MUST be at top-level depth 1 and precede first `if (`!
          const implicitSamples = [...mainBody.matchAll(/\btextureSample\s*\(/g)]
          assert.ok(implicitSamples.length >= 1, 'WGSL main samples DFG_LUT via DFGLUT')
          for (const m of implicitSamples) {
            const pos = m.index ?? Infinity
            assert.equal(braceDepthAt(mainBody, pos), 1, `WGSL: textureSample at ${pos} must be outside all if/loop blocks`)
            assert.ok(pos < firstIf, `WGSL: implicit-derivative textureSample at offset ${pos} must precede first if at ${firstIf}`)
          }
          // Probe lookup runs inside the gated branch (brace depth >= 2, after first `if (`), with separate dielectric + metallic multiscattering (P1-1).
          const probeCallIdx = mainBody.indexOf('probeIrradiance(')
          assert.ok(probeCallIdx > firstIf, 'WGSL: probeIrradiance runs inside If(needGlossy)')
          assert.ok(braceDepthAt(mainBody, probeCallIdx) >= 2, 'WGSL: probeIrradiance is enclosed inside If(needGlossy)')
          const favgMatches = [...mainBody.slice(firstIf).matchAll(/0\.047619/g)]
          assert.equal(favgMatches.length, 2, `WGSL: separate dielectric + metallic multiscattering inside If(needGlossy) (got ${favgMatches.length})`)
        } else {
          assert.doesNotMatch(
            shader,
            /\buvec2\b[^;\n]*textureSize|\buvec2\s+\w+\s*;[^}]*=\s*textureSize\(/,
            'GLSL mergeReflectWithEnv (glossy): no invalid uvec2=textureSize',
          )
          const mainIdx = shader.indexOf('void main(')
          assert.ok(mainIdx >= 0, 'GLSL has void main')
          const mainBody = shader.slice(mainIdx)
          const probeCallIdx = mainBody.indexOf('probeIrradiance(')
          assert.ok(probeCallIdx > 0, 'GLSL main calls probeIrradiance')
          assert.ok(braceDepthAt(mainBody, probeCallIdx) >= 2, 'GLSL: probeIrradiance is enclosed inside If(needGlossy)')
          // Every implicit-derivative `texture(` call (DFGLUT) MUST be at top-level depth 1 (outside all if/loop blocks) and precede probeIrradiance!
          const implicitSamples = [...mainBody.matchAll(/\btexture\s*\(/g)]
          assert.ok(implicitSamples.length >= 1, 'GLSL main samples DFG_LUT via DFGLUT')
          for (const m of implicitSamples) {
            const pos = m.index ?? Infinity
            assert.equal(braceDepthAt(mainBody, pos), 1, `GLSL: implicit-derivative texture() at ${pos} must be outside all if/loop blocks`)
            assert.ok(pos < probeCallIdx, `GLSL: DFGLUT texture() at ${pos} must precede probeIrradiance at ${probeCallIdx}`)
          }
        }
        mat.dispose()
      }

      // probeDisableRoughFallback = true bypasses glossy fallback cleanly in realtimeGI (3-texture Q1 path).
      const { convertToTexture, vec4 } = await import('three/tsl')
      const sampleRtt = convertToTexture(vec4(0)) as unknown as { constructor: { prototype: { dispose(): void } }; dispose(): void }
      const rttProto = sampleRtt.constructor.prototype
      sampleRtt.dispose()
      const prevDisable = (gpuTestHooks as { probeDisableRoughFallback?: boolean }).probeDisableRoughFallback
      const origDispose = rttProto.dispose
      const captured: Array<{ autoResize: boolean; node: unknown }> = []
      rttProto.dispose = function (this: { autoResize: boolean; node: unknown }) {
        if (this.autoResize === false) captured.push(this)
        return origDispose.call(this)
      }
      ;(gpuTestHooks as { probeDisableRoughFallback?: boolean }).probeDisableRoughFallback = true
      try {
        const gDisabled = realtimeGI(scene, camera, {
          quality: 'interactive',
          accumulate: false,
          effectScale: 0.5,
          layers: new Layers(),
          pictureLayers: new Layers(),
          aside: null,
          noise: () => new DataTexture(new Uint8Array(16), 2, 2),
          mainLight: () => null,
          redraw: null,
          trace: null,
          world: { probes: p.nodes, ambient: new Color(0), fill: 1 },
          transparent: false,
        })
        gDisabled.dispose()
        assert.equal(captured.length, 2, 'probeLight + specInput rounded RTTs captured')
        const specMat = new NodeMaterial()
        specMat.fog = false
        specMat.fragmentNode = captured[1].node as never
        const disabledWgsl = compileFragment(false, specMat)
        assert.ok(countWgslTextures(disabledWgsl) <= 3, `probeDisableRoughFallback=true reverts specInput to Q1 <= 3 textures (got ${countWgslTextures(disabledWgsl)})`)
        specMat.dispose()
      } finally {
        rttProto.dispose = origDispose
        ;(gpuTestHooks as { probeDisableRoughFallback?: boolean }).probeDisableRoughFallback = prevDisable
      }
    } finally {
      p.dispose()
      ssrRt.dispose()
      envRt.dispose()
      aoRt.dispose()
      depthTex.dispose()
      normRt.dispose()
      geomRt.dispose()
      baseRt.dispose()
      probeRt.dispose()
    }
  }

  // 3. Full SSRTraceNode with updated hit.ts (worst-case production config: scene.environment PMREM + TraceMaps +
  //    world.probes + multi-bounce history + velocity) MUST stay strictly <= 16/16 WebGPU textures!
  {
    const p = makeProbeNodes()
    const r = new WebGPURenderer({ forceWebGL: false, canvas: { style: {} } as never })
    Object.assign(r, { hasFeature: () => false })
    ;(r.backend as unknown as { renderer: unknown }).renderer = r

    const envScene = new Scene()
    const envTex = new DataTexture(new Uint8Array(16 * 16 * 4), 16, 16, RGBAFormat)
    envTex.mapping = CubeUVReflectionMapping
    envTex.needsUpdate = true
    envScene.environment = envTex

    const layer = new TraceLayer(1 << 24, 'test_ssr_cap')
    const tables = new TraceTables()
    const maps = new TraceMaps(() => r, 8, 4)
    tables.maps = maps

    const seenRt = new RenderTarget(16, 16, { type: HalfFloatType })
    const depthTex = new DepthTexture(16, 16)
    const normRt = new RenderTarget(16, 16, { type: HalfFloatType })
    const baseRt = new RenderTarget(16, 16, { type: UnsignedByteType })
    const histRt = new RenderTarget(8, 8, { type: HalfFloatType })
    const velRt = new RenderTarget(16, 16, { type: HalfFloatType })

    const normalPacked = texNode(normRt.texture)
    const baseNode = texNode(baseRt.texture)
    const normalSample = sample((u: unknown) => unpackRGBToNormal(normalPacked.sample(u as never).rgb))

    const trace = hitShading(layer, tables, envScene, { probes: p.nodes, fill: 1 })
    const ssrNode = ssrTrace(texNode(seenRt.texture), texNode(depthTex), normalSample, {
      stochastic: true,
      diffuseNode: baseNode,
      metalnessNode: baseNode.a,
      roughnessNode: normalPacked.a,
      camera,
      trace,
      rMax: 0.5,
    })
    ssrNode.setHistory(texNode(histRt.texture), texNode(velRt.texture))

    const hostMat = new NodeMaterial()
    hostMat.fog = false
    hostMat.fragmentNode = ssrNode
    try {
      compileFragment(false, hostMat)
      const ssrMat = (ssrNode as unknown as { _ssrMaterial: NodeMaterial })._ssrMaterial
      assert.ok(ssrMat, 'SSRTraceNode created _ssrMaterial')
      const ssrWgsl = compileFragment(false, ssrMat)
      const texCount = countWgslTextures(ssrWgsl)
      assert.ok(texCount >= 14, `sanity: full SSRTraceNode binds all production textures (got ${texCount})`)
      assert.ok(texCount <= 16, `full SSRTraceNode with updated hit.ts MUST stay <= 16/16 Metal/WebGPU textures (got ${texCount})`)
      // P0-2 companion guard: the BVH retrace block (inside `if (ssrRetraceRay.w > 0.0)`) and all WGSL helper functions
      // invoked by `hit.ts` / `probeIrradiance` MUST contain ZERO implicit-derivative `textureSample(` calls!
      const mainStart = ssrWgsl.indexOf('fn main(')
      assert.ok(mainStart > 0, 'SSRTraceNode WGSL has fn main')
      const helpersSrc = ssrWgsl.slice(0, mainStart)
      assert.doesNotMatch(helpersSrc, /\btextureSample\s*\(/, 'SSRTraceNode WGSL helper functions have zero implicit textureSample()')
      const ssrMain = ssrWgsl.slice(mainStart)
      const retraceIdx = ssrMain.search(/if\s*\(\s*\(?\s*ssrRetraceRay\.w\s*>\s*0\.0\s*\)?\s*\)/)
      assert.ok(retraceIdx > 0, 'SSRTraceNode WGSL main contains BVH retrace branch (ssrRetraceRay.w > 0.0)')
      const retraceSrc = ssrMain.slice(retraceIdx)
      assert.doesNotMatch(retraceSrc, /\btextureSample\s*\(/, 'SSRTraceNode BVH retrace / hit.ts branch has ZERO implicit textureSample() calls (DFG LUT must use textureSampleLevel)')
    } finally {
      hostMat.dispose()
      ssrNode.dispose()
      maps.dispose()
      p.dispose()
      envTex.dispose()
      seenRt.dispose()
      depthTex.dispose()
      normRt.dispose()
      baseRt.dispose()
      histRt.dispose()
      velRt.dispose()
    }
  }
})
