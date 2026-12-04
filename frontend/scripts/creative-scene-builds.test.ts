import test from 'node:test'
import assert from 'node:assert/strict'
import { Material, Mesh, RenderTarget } from 'three'
import { BuildLifetime, buildLifetime } from '../src/creative-scene/render/buildLifetime.ts'
import { ViewportTextureNode, type WebGPURenderer } from 'three/webgpu'

const deferred = () => {
  let resolve!: () => void
  const promise = new Promise<void>((r) => { resolve = r })
  return { promise, resolve }
}

// Exercise the browser's yielding path with controllable task boundaries, without a GPU or wall-clock sleeps.
let yieldPage = () => Promise.resolve()
Object.defineProperty(globalThis, 'scheduler', { configurable: true, value: { yield: () => yieldPage() } })
const { drawBuilt, builds } = await import('../src/creative-scene/render/deferredBuild.ts')
const { ProbeVolume } = await import('../src/creative-scene/render/probes/volume.ts')

function renderer() {
  const material = new Material()
  const cache = new Map<string, { usedTimes: number }>()
  const stats = { created: 0, stages: 0, draws: 0 }
  const object: { material: Material; object: Mesh; lightsNode: null; onDispose(): void; _bindings?: unknown[] } = { material, object: new Mesh(), lightsNode: null, onDispose() {} }
  const bound = new Map<object, { initialized?: boolean }>()
  material.addEventListener('dispose', () => object.onDispose())
  const target = new RenderTarget()
  let current: RenderTarget | null = target
  let mrt: unknown = null
  const beforeNodes: ViewportTextureNode[] = []
  const pipelineEvents: string[] = []
  const buildContexts: unknown[] = []
  let pipelineReady = true
  let pipelineError = false
  const pipeline = {}
  const r = {
    _currentRenderContext: { target },
    backend: { get: () => ({ error: pipelineError }) },
    contextNode: {},
    getRenderTarget: () => current,
    setRenderTarget: (t: RenderTarget | null) => { current = t },
    getActiveCubeFace: () => 0,
    getActiveMipmapLevel: () => 0,
    getMRT: () => mrt,
    setMRT: (m: unknown) => { mrt = m },
    _objects: { get: () => object },
    _nodes: {
      get: () => ({}),
      getForRender: () => ({ updateBeforeNodes: beforeNodes }),
      getNodeFrameForRender: () => ({ updateBeforeNode: () => { pipelineEvents.push('copy') } }),
      getForRenderCacheKey: () => 'same-key',
      nodeBuilderCache: cache,
      _createNodeBuilder: () => {
        stats.created++
        return {
          context: {}, flowNodes: { vertex: [], fragment: [{ build: () => { stats.stages++ } }], compute: [] },
          prebuild() {}, setBuildStage() {}, setShaderStage() {}, flowNode() { stats.stages++ },
          buildCode() { buildContexts.push(r._currentRenderContext) }, buildUpdateNodes() {},
        }
      },
      _createNodeBuilderState: () => { buildContexts.push(r._currentRenderContext); return { usedTimes: 0 } },
    },
    _geometries: { updateForRender() {} },
    _bindings: {
      getForRender(o: object) { pipelineEvents.push('bind'); bound.set(o, { initialized: true }) },
      has: (o: object) => bound.has(o),
      get: (o: object) => bound.get(o) ?? {},
    },
    _pipelines: {
      isReady: () => pipelineReady,
      getForRender(_object: unknown, promises: Promise<void>[]) {
        pipelineEvents.push('compile')
        if (pipelineError) promises.push(Promise.resolve())
        else pipelineReady = true
        return pipeline
      },
    },
    _renderObjectDirect() { stats.draws++ },
  }
  const gpu = r as unknown as WebGPURenderer
  return { gpu, material, target, object, cache, stats, beforeNodes, pipelineEvents, buildContexts, internals: r, unready: (failed = false) => { pipelineReady = false; pipelineError = failed }, draw: () => drawBuilt(gpu, () => r._renderObjectDirect()) }
}

test('a deferred shader and its bindings use the original render context, then restore the active context', async () => {
  const r = renderer()
  const original = r.internals._currentRenderContext
  r.draw()
  const other = { target: new RenderTarget() }
  r.internals._currentRenderContext = other
  await builds(r.gpu)
  assert.deepEqual(r.buildContexts, [original, original])
  assert.equal(r.internals._currentRenderContext, other)
})

test('glass copies its current framebuffer before precompiled bindings allocate its texture', async () => {
  const r = renderer()
  r.beforeNodes.push(new ViewportTextureNode())
  r.unready()
  r.draw()
  await builds(r.gpu)
  assert.equal(r.draw(), true)
  assert.deepEqual(r.pipelineEvents, ['copy', 'bind', 'compile'])
})

test('a refused GPU pipeline whose promise resolves stops waiting and reaches the normal failure path', async () => {
  const r = renderer()
  r.unready(true)
  r.draw()
  await builds(r.gpu)
  assert.equal(r.draw(), false, 'pipeline compilation started')
  await builds(r.gpu)
  assert.equal(r.draw(), true, 'a resolved failure is terminal, not another compile')
  assert.equal(r.stats.draws, 1, 'the renderer can run its existing failure checks')
  assert.equal(r.pipelineEvents.filter(e => e === 'compile').length, 1)
})

test('a material disposed before its queued build starts is never compiled or cached', async () => {
  const r = renderer()
  assert.equal(r.draw(), false)
  r.material.dispose()
  await builds(r.gpu)
  assert.equal(r.stats.created, 0)
  assert.equal(r.cache.size, 0)
})

test('material, render-object, target and device disposal stop a build at the next yield', async () => {
  for (const kind of ['material', 'object', 'target', 'device']) {
    const entered = deferred()
    const resume = deferred()
    const r = renderer()
    let released = false
    yieldPage = () => { entered.resolve(); return resume.promise }
    r.draw()
    await entered.promise
    if (kind === 'material') r.material.dispose()
    if (kind === 'object') r.object.onDispose()
    if (kind === 'target') r.target.dispose()
    if (kind === 'device') buildLifetime(r.gpu).close(() => { released = true })
    assert.equal(released, false, 'device release waits for the builder')
    resume.resolve()
    await builds(r.gpu)
    await Promise.resolve()
    assert.equal(r.stats.stages, 0, kind)
    assert.equal(r.cache.size, 0, kind)
    if (kind === 'device') assert.equal(released, true)
  }
  yieldPage = () => Promise.resolve()
})

test('an unconsumed shader is removed when its render object goes away', async () => {
  const r = renderer()
  r.draw()
  await builds(r.gpu)
  assert.equal(r.cache.get('same-key')?.usedTimes, 0)
  r.material.dispose()
  assert.equal(r.cache.size, 0)
})

test('a render object left out of every draw goes with no bind groups; one drawn keeps its own', async () => {
  // Uncounted, three's deleteForRender would make them, building the shader, and count the camera's shared group out.
  const left = renderer()
  left.unready()
  assert.equal(left.draw(), false, 'its shader is being built')
  left.material.dispose()
  assert.deepEqual(left.object._bindings, [])
  const drawn = renderer()
  drawn.unready()
  drawn.draw()
  await builds(drawn.gpu)
  assert.equal(drawn.draw(), true, 'piped: its bind groups are counted in')
  drawn.material.dispose()
  assert.equal(drawn.object._bindings, undefined, 'three destroys what it counted')
})

test('renderers with equal material cache keys build independently', async () => {
  const a = renderer()
  const b = renderer()
  a.draw()
  b.draw()
  await Promise.all([builds(a.gpu), builds(b.gpu)])
  assert.equal(a.stats.created, 1)
  assert.equal(b.stats.created, 1)
  assert.equal(a.draw(), true)
  assert.equal(b.draw(), true)
})

test('renderer release follows pending compilation and the cleanup it schedules', async () => {
  const lifetime = new BuildLifetime()
  const ready = deferred()
  const events: string[] = []
  const task = lifetime.track(ready.promise.then(() => { events.push('compiled') }))
  lifetime.track(task.then(() => { events.push('kernels disposed') }))
  lifetime.close(() => { events.push('device disposed') })
  assert.equal(lifetime.closed, true)
  assert.deepEqual(events, [])
  ready.resolve()
  await lifetime.settled()
  await Promise.resolve()
  assert.deepEqual(events, ['compiled', 'kernels disposed', 'device disposed'])
})

test('retired probes keep kernels, buffers and atlases until compute compilation has completed', async () => {
  for (const failed of [false, true]) {
    const ready = deferred()
    const events: string[] = []
    const bindings = new Map<object, { bindings?: unknown[] }>()
    const r = {
      _bindings: { get(c: object) { let d = bindings.get(c); if (!d) bindings.set(c, (d = {})); return d } },
      _nodes: { get: () => ({}) },
    }
    const kernels = {
      ready: false, compiled: Promise.resolve(),
      ...Object.fromEntries(['rays', 'update', 'rescale'].map((name) => {
        const c = { dispose() {
          assert.ok(r._bindings.get(c).bindings, 'disposing an unfinished shader must not trigger a synchronous rebuild')
          events.push(name)
        } }
        return [name, c]
      })),
    }
    const pending = new BuildLifetime()
    kernels.compiled = buildLifetime(r).track(pending.track(ready.promise.then(() => {
      if (!failed) events.push('pipeline created')
      kernels.ready = true
    })))
    const volume = Object.assign(Object.create(ProbeVolume.prototype), {
      renderer: r, builds: pending, kernels, disposed: false, buffers: [{ value: {} }],
      data: { atlases: { color: { dispose: () => events.push('atlas released') } } },
      release: () => events.push('buffer released'),
    }) as InstanceType<typeof ProbeVolume>
    volume.dispose()
    volume.dispose()
    buildLifetime(r).close(() => { events.push('device released') })
    assert.deepEqual(events, [], 'nothing is released while the compiler can still allocate')
    ready.resolve()
    await buildLifetime(r).settled()
    await Promise.resolve()
    assert.deepEqual(events, [...(failed ? [] : ['pipeline created']), 'rays', 'update', 'rescale', 'buffer released', 'atlas released', 'device released'])
  }
})

test('SceneRenderer keeps the first compatible GI next pipeline until it breaks black screen, then upgrades to +trace/+probes, but drops immediately on mode/DOF/trace invalidation', async () => {
  const { Color, PerspectiveCamera, Scene } = await import('three')
  const { SceneRenderer } = await import('../src/creative-scene/render/sceneRenderer.ts')

  const makeHarness = () => {
    const r = renderer()
    // Minimal renderer hooks used by SceneRenderer.render()
    Object.assign(r.internals, {
      toneMappingExposure: 1,
      info: { render: { drawCalls: 0, triangles: 0 } },
      getPixelRatio: () => 1,
      setPixelRatio: () => {},
      getSize: (t: { set(w: number, h: number): unknown }) => t.set(640, 360),
      setSize: () => {},
      getClearColor: (c: InstanceType<typeof Color>) => c.set(0x000000),
      render: () => {},
    })
    const gpu = {
      renderer: r.gpu,
      backend: 'webgpu' as const,
      compatibility: false,
      maxTextureSize: 8192,
      trace: { supported: true, maxBytes: 1e9 },
      isLost: () => false,
      lost: new Promise<never>(() => {}),
      capture: () => new Blob(),
      settle: async () => {},
      advanceFrame: () => {},
      holdCanvas: () => {},
      resetFrames: () => {},
      compile: async () => {},
      compiler: null,
      cache: <T extends { dispose(): void }>(_k: string, create: () => T) => create(),
      release: () => {},
      pipelineFailed: () => false,
      computeFailed: () => false,
      onError: () => () => {},
      dispose: () => {},
    }
    const scene = new Scene()
    const camera = new PerspectiveCamera(50, 16 / 9, 0.1, 100)
    const sr = new SceneRenderer(gpu as never, scene, camera, { aside: () => [], top: () => [] }, () => {})

    let traceHandle: { key: string } | null = null
    let probesWarm = false
    const builtKeys: string[] = []
    const disposedKeys: string[] = []

    const stubTrace = {
      handle: () => traceHandle,
      setPaused: () => {},
      sync: () => {},
      drawn: () => {},
      fail: () => {},
      redraw: null,
    }
    const stubProbes = {
      get warm() {
        return probesWarm
      },
      outgrown: false,
      layer: null,
      nodes: {},
      stats: { drawn: false },
      step: () => {},
      dispose: () => {},
    }
    const priv = sr as unknown as {
      built: { key: string } | null
      next: { key: string } | null
      view: { bind(): void } | null
      build(look: { gi: boolean; blur: boolean; wireframe: boolean; transparent: boolean; trace: { key: string } | null; world: unknown }): unknown
      trace(): unknown
      probesFor(): unknown
    }
    priv.view = { bind() {} }
    priv.trace = () => stubTrace
    priv.probesFor = () => stubProbes
    priv.build = (look) => {
      const key = look.wireframe
        ? 'wire'
        : `${look.gi ? `gi-interactive${look.trace ? `+trace-${look.trace.key}` : ''}${look.world ? '+probes' : ''}` : 'shaded'}${look.blur ? '+dof' : ''}${look.transparent ? '+transparent' : ''}`
      builtKeys.push(key)
      return {
        key,
        look,
        scenePasses: [],
        passes: [],
        ao: null,
        aoOn: null,
        nightLook: { value: 0 },
        dof: null,
        background: { value: new Color() },
        gi: null,
        accumulate: null,
        settleWarmup: 0,
        pipeline: {
          render() {
            r.internals._renderObjectDirect()
          },
          dispose() {},
        },
        dispose() {
          disposedKeys.push(key)
        },
      }
    }

    const baseFrame = { width: 640, height: 360, pixelRatio: 1, dof: null, engine: 'realtime_gi' as const, quality: 'interactive' as const }
    return {
      sr,
      r,
      priv,
      camera,
      baseFrame,
      builtKeys,
      disposedKeys,
      setTrace: (k: string | null) => {
        traceHandle = k ? { key: k } : null
      },
      setProbesWarm: (w: boolean) => {
        probesWarm = w
      },
    }
  }

  // Scenario A: built === null starts compiling gi-interactive -> +trace and +probes arrive mid-compile ->
  // keeps gi-interactive until promoted to built, THEN upgrades in background to gi-interactive+trace-full#1+probes.
  {
    const h = makeHarness()
    h.r.unready()
    h.sr.render(h.camera, h.baseFrame)
    assert.equal(h.priv.built, null)
    assert.equal(h.priv.next?.key, 'gi-interactive')

    h.setTrace('full#1')
    h.sr.render(h.camera, h.baseFrame)
    assert.equal(h.priv.next?.key, 'gi-interactive', '+trace arrival must NOT discard first GI next during black screen')
    assert.deepEqual(h.disposedKeys, [])

    h.setProbesWarm(true)
    h.sr.render(h.camera, h.baseFrame)
    assert.equal(h.priv.next?.key, 'gi-interactive', '+probes arrival must NOT discard first GI next during black screen')
    assert.deepEqual(h.disposedKeys, [])

    // First next finishes background shader + pipeline compilation -> promoted to built, breaking black screen!
    await builds(h.r.gpu)
    h.sr.render(h.camera, h.baseFrame)
    assert.equal(h.priv.built?.key, 'gi-interactive', 'first GI pipeline promoted to built')
    assert.equal(h.priv.next, null)

    // Next frame: built is now shown, so SceneRenderer starts background upgrade to +trace+probes.
    h.r.unready()
    h.sr.render(h.camera, h.baseFrame)
    assert.equal(h.priv.built?.key, 'gi-interactive', 'built stays live on screen during upgrade')
    assert.equal(h.priv.next?.key, 'gi-interactive+trace-full#1+probes', 'background upgrade starts once built exists')
    h.sr.dispose()
  }

  // Scenario B: built === null drops next immediately on blur/transparent/wireframe toggle or trace invalidation.
  {
    const h = makeHarness()
    h.r.unready()
    h.setTrace('full#1')
    h.sr.render(h.camera, h.baseFrame)
    assert.equal(h.priv.next?.key, 'gi-interactive+trace-full#1')

    // Trace key changes -> immediately drop old next
    h.setTrace('full#2')
    h.sr.render(h.camera, h.baseFrame)
    assert.equal(h.priv.next?.key, 'gi-interactive+trace-full#2')
    assert.ok(h.disposedKeys.includes('gi-interactive+trace-full#1'))

    // DOF enabled -> immediately drop old next
    h.sr.render(h.camera, { ...h.baseFrame, dof: { focalMm: 50, sensorWidthMm: 36, fStop: 2.8, focusDistance: 2 } })
    assert.equal(h.priv.next?.key, 'gi-interactive+trace-full#2+dof')

    // Transparent toggled -> immediately drop old next
    h.sr.render(h.camera, { ...h.baseFrame, transparent: true })
    assert.equal(h.priv.next?.key, 'gi-interactive+trace-full#2+transparent')

    // Wireframe toggled -> immediately drop old next
    h.sr.render(h.camera, { ...h.baseFrame, wireframe: true })
    assert.equal(h.priv.next?.key, 'wire')
    h.sr.dispose()
  }
})

test('P1-4: runExportPreCaptureFrames compensates for mid-export trace fallback reset and respects abort/bound', async () => {
  const { runExportPreCaptureFrames } = await import('../src/creative-scene/render/sceneRenderer.ts')

  // 1. Normal path (18 frames = 2 warmup + 16 samples): draws exact 17 pre-capture frames -> capture draws k = 15.
  {
    const warmup = 2
    let drawnExportFrames = 0
    const drawnKs: number[] = []
    const attempts = await runExportPreCaptureFrames({
      frames: 18,
      trackExportGI: true,
      drawnExportCount: () => drawnExportFrames,
      drawOne: () => {
        drawnKs.push(drawnExportFrames - warmup)
        drawnExportFrames++
      },
      settle: async () => {},
      isLost: () => false,
    })
    assert.equal(attempts, 17, 'normal path draws exact frames - 1 pre-capture frames')
    assert.equal(drawnExportFrames, 17)
    // Capture draws the final 18th frame at k = 17 - 2 = 15.
    assert.equal(drawnExportFrames - warmup, 15)
    assert.equal(drawnKs[0], -2)
    assert.equal(drawnKs[drawnKs.length - 1], 14)
  }

  // 2. Mid-export fallback (pipelineFailed triggers trace().fail(true) on frame 2 -> frame 3 rebuilds & resets drawnExportFrames = 0):
  // keeps drawing until the fallback pipeline reaches drawnExportFrames === 17 so capture still renders full k = 15 (16 valid samples).
  {
    const warmup = 2
    let drawnExportFrames = 0
    let fallbackTriggered = false
    let totalDraws = 0
    const fallbackKs: number[] = []
    const attempts = await runExportPreCaptureFrames({
      frames: 18,
      trackExportGI: true,
      drawnExportCount: () => drawnExportFrames,
      drawOne: () => {
        totalDraws++
        if (totalDraws === 3 && !fallbackTriggered) {
          // Simulates SceneRenderer rebuilding built without trace and resetting drawnExportFrames = 0 before drawing.
          fallbackTriggered = true
          drawnExportFrames = 0
        }
        const k = drawnExportFrames - warmup
        if (fallbackTriggered) fallbackKs.push(k)
        drawnExportFrames++
      },
      settle: async () => {},
      isLost: () => false,
    })
    assert.equal(attempts, 19, 'draws 2 failed-pipeline frames + 17 full fallback pre-capture frames')
    assert.equal(drawnExportFrames, 17, 'fallback pipeline reached frames - 1 before capture')
    assert.equal(drawnExportFrames - warmup, 15, 'final capture draws k = frames - 1 - settleWarmup (15)')
    assert.deepEqual(fallbackKs, [-2, -1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14])
  }

  // 3. Hard upper bound stops pathological infinite reset loop (attempts <= frames * 2), and signal.aborted aborts immediately.
  {
    const attempts = await runExportPreCaptureFrames({
      frames: 6,
      trackExportGI: true,
      drawnExportCount: () => 0,
      drawOne: () => {},
      settle: async () => {},
      isLost: () => false,
    })
    assert.equal(attempts, 12, 'bounded by frames * 2 when drawnExportCount never advances')

    const ac = new AbortController()
    let calls = 0
    await assert.rejects(
      runExportPreCaptureFrames({
        frames: 18,
        trackExportGI: true,
        drawnExportCount: () => calls,
        drawOne: () => {
          calls++
          if (calls === 2) ac.abort()
        },
        settle: async () => {},
        isLost: () => false,
        signal: ac.signal,
      }),
      (err: unknown) => err instanceof DOMException && err.name === 'AbortError',
    )
    assert.equal(calls, 2, 'stops immediately when signal aborts')
  }
})
