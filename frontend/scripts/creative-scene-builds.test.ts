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
      shading: { dispose() { events.push('shading') } },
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
    assert.deepEqual(events, [...(failed ? [] : ['pipeline created']), 'rays', 'update', 'rescale', 'shading', 'buffer released', 'atlas released', 'device released'])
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
      shadowMaskFailed: () => false,
      finalGatherFailed: () => false,
      waitWatchedPipelines: async () => {},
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

test('Q4: runExportCaptureLoop validates final capture across 5 failure timings, discards partial candidates, and enforces 2*frames budget', async () => {
  const { runExportCaptureLoop } = await import('../src/creative-scene/render/sceneRenderer.ts')
  const { DeviceLostError, ShotTimeout } = await import('../src/creative-scene/render/gpu.ts')

  // Helper simulating a SceneRenderer + GPU validation queue with failure injected at a chosen draw/phase.
  const runScenario = async (
    frames: number,
    inject: null | {
      atDraw: number
      phase: 'during-draw' | 'post-wait'
    },
  ) => {
    const warmup = 2
    let generation = 1
    let drawnExport = 0
    let fallbackLatched = false
    let usingTracedShadow = true
    let failedPending = false
    let drawSeq = 0
    const drawnKsByGen = new Map<number, number[]>()
    const capturedBlobs: { gen: number; count: number; stale: boolean }[] = []

    const renderFrame = () => {
      drawSeq++
      // Mirrors SceneRenderer.render() checking fallback BEFORE lookOf/build.
      if (fallbackLatched && usingTracedShadow) {
        usingTracedShadow = false
        generation++
        drawnExport = 0
      }
      const k = drawnExport - warmup
      const list = drawnKsByGen.get(generation) ?? []
      list.push(k)
      drawnKsByGen.set(generation, list)
      drawnExport++
      if (inject && drawSeq === inject.atDraw && usingTracedShadow) {
        if (inject.phase === 'during-draw') fallbackLatched = true
        else failedPending = true
      }
    }

    const out = await runExportCaptureLoop({
      frames,
      trackExportGI: true,
      drawnExportCount: () => drawnExport,
      exportGeneration: () => generation,
      drawOne: () => renderFrame(),
      captureFinal: () => {
        renderFrame()
        const rec = { gen: generation, count: drawnExport, stale: fallbackLatched && usingTracedShadow }
        capturedBlobs.push(rec)
        return rec
      },
      settle: async () => {},
      waitWatchedPipelines: async () => {
        if (failedPending) {
          failedPending = false
          fallbackLatched = true
        }
      },
      checkFallback: () => usingTracedShadow && fallbackLatched,
      isLost: () => false,
    })

    return { out, drawnKsByGen, capturedBlobs, usingTracedShadow, generation }
  }

  // 0. Clean 18-frame (render_view) and 66-frame (export) runs accept gen 1 in exact `frames` draws.
  for (const frames of [18, 66]) {
    const res = await runScenario(frames, null)
    assert.equal(res.out.totalDraws, frames)
    assert.equal(res.out.generation, 1)
    assert.equal(res.out.result.count, frames)
    const ks = res.drawnKsByGen.get(1)!
    assert.equal(ks[0], -2)
    assert.equal(ks[ks.length - 1], frames - 3)
  }

  // 1–5. Five failure timings on 18-frame render_view (maxTotalDraws = 36):
  //   (1) first frame, (2) mid-run frame 8, (3) penultimate frame 17,
  //   (4) synchronous failure during final capture frame 18,
  //   (5) delayed validation failure arriving in waitWatchedPipelines() AFTER final capture frame 18.
  const timings: { label: string; atDraw: number; phase: 'during-draw' | 'post-wait'; expectedDraws: number; expectedCaptures: number }[] = [
    { label: 'frame 1', atDraw: 1, phase: 'post-wait', expectedDraws: 19, expectedCaptures: 1 },
    { label: 'mid frame 8', atDraw: 8, phase: 'post-wait', expectedDraws: 26, expectedCaptures: 1 },
    { label: 'penultimate frame 17', atDraw: 17, phase: 'post-wait', expectedDraws: 35, expectedCaptures: 1 },
    { label: 'sync failure in final capture frame 18', atDraw: 18, phase: 'during-draw', expectedDraws: 36, expectedCaptures: 2 },
    { label: 'delayed validation after final capture frame 18', atDraw: 18, phase: 'post-wait', expectedDraws: 36, expectedCaptures: 2 },
  ]
  for (const t of timings) {
    const res = await runScenario(18, { atDraw: t.atDraw, phase: t.phase })
    assert.equal(res.usingTracedShadow, false, `${t.label}: fell back off traced shadows`)
    assert.equal(res.out.generation, 2, `${t.label}: accepted fallback generation 2`)
    assert.equal(res.out.totalDraws, t.expectedDraws, `${t.label}: totalDraws within 2*frames budget`)
    assert.equal(res.capturedBlobs.length, t.expectedCaptures, `${t.label}: capture call count`)
    assert.equal(res.out.result.gen, 2, `${t.label}: discarded gen-1 candidate and returned clean gen-2`)
    assert.equal(res.out.result.count, 18, `${t.label}: accepted image has full 18 frames`)
    const gen2Ks = res.drawnKsByGen.get(2)!
    assert.equal(gen2Ks.length, 18, `${t.label}: complete fallback sample sequence`)
    assert.equal(gen2Ks[0], -2)
    assert.equal(gen2Ks[17], 15)
  }

  // 6. Budget exhaustion throws explicitly (never returns partial / first-frame Blob).
  let exhaustedCaptures = 0
  await assert.rejects(
    runExportCaptureLoop({
      frames: 6,
      trackExportGI: true,
      drawnExportCount: () => 6,
      exportGeneration: () => 1,
      drawOne: () => {},
      captureFinal: () => (++exhaustedCaptures, 'partial'),
      settle: async () => {},
      waitWatchedPipelines: async () => {},
      checkFallback: () => true, // keeps failing forever
      isLost: () => false,
    }),
    /多次降级/,
  )
  assert.equal(exhaustedCaptures, 0, 'never captures while pending fallback keeps tripping')

  // 7. Abort, DeviceLostError, and ShotTimeout propagate immediately.
  const ac = new AbortController()
  ac.abort()
  await assert.rejects(
    runExportCaptureLoop({
      frames: 18,
      trackExportGI: true,
      drawnExportCount: () => 0,
      exportGeneration: () => 1,
      drawOne: () => {},
      captureFinal: () => 'x',
      settle: async () => {},
      waitWatchedPipelines: async () => {},
      checkFallback: () => false,
      isLost: () => false,
      signal: ac.signal,
    }),
    (e: unknown) => e instanceof DOMException && e.name === 'AbortError',
  )
  await assert.rejects(
    runExportCaptureLoop({
      frames: 18,
      trackExportGI: true,
      drawnExportCount: () => 0,
      exportGeneration: () => 1,
      drawOne: () => {},
      captureFinal: () => 'x',
      settle: async () => {},
      waitWatchedPipelines: async () => {},
      checkFallback: () => false,
      isLost: () => true,
    }),
    DeviceLostError,
  )
  await assert.rejects(
    runExportCaptureLoop({
      frames: 18,
      trackExportGI: true,
      drawnExportCount: () => 0,
      exportGeneration: () => 1,
      drawOne: () => {},
      captureFinal: () => 'x',
      settle: async () => {},
      waitWatchedPipelines: async () => {},
      checkFallback: () => false,
      isLost: () => false,
      deadline: performance.now() - 10,
    }),
    ShotTimeout,
  )
})

test('Q4 J6: SceneRenderer isolates traced_shadow_mask failure without calling trace().fail(), rebuilds with probes+reflections intact, while shared trace failure still fails TraceBase', async () => {
  const { Color, PerspectiveCamera, Scene } = await import('three')
  const { SceneRenderer, clearTracedShadowsDisabled } = await import('../src/creative-scene/render/sceneRenderer.ts')

  const makeExportHarness = () => {
    const r = renderer()
    Object.assign(r.internals, {
      toneMappingExposure: 1,
      info: { render: { drawCalls: 0, triangles: 0 } },
      getPixelRatio: () => 1,
      setPixelRatio: () => {},
      getSize: (t: { set(w: number, h: number): unknown }) => t.set(512, 512),
      getDrawingBufferSize: (t: { set(w: number, h: number): unknown }) => t.set(512, 512),
      setSize: () => {},
      getClearColor: (c: InstanceType<typeof Color>) => c.set(0x000000),
      render: () => {},
    })
    const shadowMat = { name: 'traced_shadow_mask' }
    const ssrMat = { name: 'ssr_trace' }
    const gather = { name: 'traced_final_gather' }
    const filter = { name: 'traced_final_gather_filter' }
    let failed: object | null = null
    const indices: number[] = []
    let steps = 0
    let shadowPipFailed = false
    let shadowErrFlag = false
    let ssrPipFailed = false
    let computeErrFlag = false
    let traceFailCalls = 0
    let traceState: { state: 'ready' | 'failed' } = { state: 'ready' }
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
      pipelineFailed: (m: object) => m === failed || (m === shadowMat ? shadowPipFailed : m === ssrMat ? ssrPipFailed : false),
      computeFailed: () => computeErrFlag,
      shadowMaskFailed: () => shadowErrFlag,
      finalGatherFailed: () => false,
      waitWatchedPipelines: async () => {},
      onError: () => () => {},
      dispose: () => {},
    }
    const scene = new Scene()
    const camera = new PerspectiveCamera(50, 1, 0.1, 100)
    const sr = new SceneRenderer(gpu as never, scene, camera)
    const builtKeys: string[] = []
    const stubTrace = {
      get state() {
        return traceState
      },
      handle: () => (traceState.state === 'ready' ? { key: 'full#1', reflect: {}, probes: {}, tables: {}, tier: 'full' } : null),
      setPaused: () => {},
      sync: () => {},
      drawn: () => {},
      fail: () => {
        traceFailCalls++
        traceState = { state: 'failed' }
      },
      redraw: null,
    }
    const stubProbes = {
      warm: true,
      outgrown: false,
      layer: {},
      nodes: {},
      stats: { drawn: true },
      compiled: async () => {},
      step: () => { steps++ },
      dispose: () => {},
    }
    const priv = sr as unknown as {
      built: { key: string; look: { trace: unknown; world: unknown; tracedShadows: number; finalGather: boolean } } | null
      view: { bind(): void } | null
      build(look: { gi: boolean; quality: string; accumulate: boolean; trace: { key: string } | null; world: unknown; tracedShadows: number; finalGather: boolean }): unknown
      trace(): unknown
      probesFor(): unknown
    }
    priv.view = { bind() {} }
    priv.trace = () => stubTrace
    priv.probesFor = () => stubProbes
    priv.build = (look) => {
      const key = `gi-${look.quality}${look.trace ? `+trace-${look.trace.key}` : ''}${look.world ? '+probes' : ''}${look.tracedShadows > 0 ? `+tshad${look.tracedShadows}` : ''}${look.finalGather ? '+fg' : ''}+acc`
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
        gi: {
          traced: look.trace ? ssrMat : null,
          tracedShadow: look.tracedShadows > 0 ? shadowMat : null,
          tracedFinalGather: look.finalGather ? gather : null,
          tracedFinalGatherFilter: look.finalGather ? filter : null,
          setFinalGatherSampleIndex: (k: number) => indices.push(k),
          setShadowSampleIndex: () => {},
          setEffectScale: () => {},
          resetHistory: () => {},
          dispose: () => {},
        },
        accumulate: { setSampleIndex: () => {} },
        settleWarmup: 2,
        pipeline: { render() {}, dispose() {} },
        dispose() {},
      }
    }
    const frame = { width: 512, height: 512, pixelRatio: 1, dof: null, engine: 'realtime_gi' as const, quality: 'final' as const, accumulate: true }
    return {
      sr,
      gpu,
      priv,
      camera,
      frame,
      builtKeys,
      indices, stubProbes,
      get steps() { return steps },
      failGather: (filterOnly: boolean) => { failed = filterOnly ? filter : gather },
      get traceFailCalls() {
        return traceFailCalls
      },
      setShadowPipFailed: (v: boolean) => (shadowPipFailed = v),
      setShadowErrFlag: (v: boolean) => (shadowErrFlag = v),
      setSsrPipFailed: (v: boolean) => (ssrPipFailed = v),
      setComputeErrFlag: (v: boolean) => (computeErrFlag = v),
    }
  }

  for (const filterOnly of [false, true]) {
    const h = makeExportHarness()
    await h.sr.warm(h.camera, h.frame, 1)
    for (let i = 0; i < 4; i++) h.sr.render(h.camera, h.frame)
    assert.deepEqual(h.indices, [-2, -1, 0, 1])
    assert.equal(h.steps, 1)
    h.failGather(filterOnly)
    assert.ok(h.sr.checkFallback())
    assert.equal(h.sr.finalGatherFallbackActive, true)
    h.sr.render(h.camera, h.frame)
    assert.equal(h.traceFailCalls, 0)
    assert.equal(h.priv.built?.key, 'gi-final+trace-full#1+probes+tshad1+acc')
    assert.equal(h.steps, 1, 'same warmed volume survives the rebuild')
    h.sr.render(h.camera, { ...h.frame, preExposure: 2 })
    assert.equal(h.steps, 2)
    h.sr.render(h.camera, h.frame)
    assert.equal(h.steps, 3, 'returning to the previous EV cannot freeze mutated probes')
    await h.sr.warm(h.camera, h.frame, 1)
    h.priv.probesFor = () => ({ ...h.stubProbes, warm: false })
    h.sr.render(h.camera, h.frame)
    assert.equal(h.steps, 5, 'replacement volume is stepped')
    h.sr.dispose()
  }

  // Case A: Shadow mask pipeline failure isolates cleanly — trace().fail() NEVER called, probes+reflections survive!
  {
    const h = makeExportHarness()
    h.sr.render(h.camera, h.frame)
    assert.equal(h.priv.built?.key, 'gi-final+trace-full#1+probes+tshad1+fg+acc')
    assert.equal(h.sr.exportGeneration, 1)
    assert.equal(h.sr.drawnExportCount, 1)
    assert.equal(h.sr.shadowFallbackActive, false)

    // Pipeline error arrives for traced_shadow_mask alone.
    h.setShadowPipFailed(true)
    assert.equal(h.sr.checkFallback(), true, 'checkFallback flags active pipeline invalidated')
    assert.equal(h.sr.shadowFallbackActive, true, 'device latch set')
    assert.equal(h.traceFailCalls, 0, 'J6: shadow mask failure must NEVER call trace().fail()')

    // Next render rebuilds WITHOUT +tshad while KEEPING +trace+probes, increments exportGeneration, resets drawnExportCount.
    h.sr.render(h.camera, h.frame)
    assert.equal(h.priv.built?.key, 'gi-final+trace-full#1+probes+fg+acc', 'fallback keeps trace reflections and probes alive')
    assert.equal(h.sr.exportGeneration, 2)
    assert.equal(h.sr.drawnExportCount, 1, 'drawnExportCount reset cleanly for new generation')
    assert.equal(h.sr.checkFallback(), false, 'rebuilt fallback pipeline is now valid')
    assert.equal(h.traceFailCalls, 0)
    clearTracedShadowsDisabled(h.gpu as never)
    h.sr.dispose()
  }

  // Case B: Shared SSR reflection pipeline failure DOES call trace().fail(true).
  {
    const h = makeExportHarness()
    h.sr.render(h.camera, h.frame)
    h.setSsrPipFailed(true)
    assert.equal(h.sr.checkFallback(), true)
    assert.equal(h.traceFailCalls, 1, 'shared SSR failure calls trace().fail(true)')
    assert.equal(h.sr.shadowFallbackActive, false, 'SSR failure does not falsely latch shadow-only fallback')
    h.sr.render(h.camera, h.frame)
    assert.equal(h.priv.built?.key, 'gi-final+acc', 'rebuilt without trace/probes/tshad')
    h.sr.dispose()
  }
})

test('Q5 grants a third full capture only for new failures in separate generations', async () => {
  const { runExportCaptureLoop } = await import('../src/creative-scene/render/sceneRenderer.ts')
  const simulate = async (failures: number[], maxTotalDraws?: number, initial = 0) => {
    let gen = 0, draws = 0, mask = initial, invalid = false
    let retries = 0
    const draw = () => {
      if (invalid) { gen++; draws = 0; invalid = false }
      draws++
    }
    return runExportCaptureLoop({
      frames: 6, trackExportGI: true, maxTotalDraws,
      drawnExportCount: () => draws, exportGeneration: () => gen,
      fallbackDomains: () => mask,
      onRetry: () => { retries++ },
      drawOne: draw,
      captureFinal: () => {
        draw()
        if (failures[gen]) { invalid = true; mask |= failures[gen] }
        return [gen, draws, retries]
      },
      settle: async () => {}, waitWatchedPipelines: async () => {},
      checkFallback: () => invalid, isLost: () => false,
    })
  }
  for (const order of [[1, 2], [2, 1], [1, 4]]) {
    const out = await simulate(order)
    assert.deepEqual(out.result, [2, 6, 2])
    assert.equal(out.totalDraws, 18)
    await assert.rejects(simulate(order, 17), /多次降级/)
  }
  assert.equal((await simulate([3])).totalDraws, 12)
  for (const order of [[1, 1], [3, 2], [1, 2, 4]]) await assert.rejects(simulate(order, 50), /多次降级/)
  await assert.rejects(simulate([1, 2], undefined, 1), /多次降级/)
})

test('three early independent failures still cannot start a fourth generation', async () => {
  const { runExportCaptureLoop } = await import('../src/creative-scene/render/sceneRenderer.ts')
  let generation = 0, calls = 0
  await assert.rejects(runExportCaptureLoop({
    frames: 18, trackExportGI: true, drawnExportCount: () => 1,
    exportGeneration: () => generation,
    fallbackDomains: () => (1 << calls) - 1,
    checkFallback: () => calls > 0,
    drawOne() { calls++; generation++ },
    captureFinal() { assert.fail('no partial capture') },
    settle: async () => {}, waitWatchedPipelines: async () => {}, isLost: () => false,
  }), /多次降级/)
  assert.equal(calls, 3)
})


test('Q5 overlap keeps validation per draw, never has more than two outstanding, and drains before capture or cancellation', async () => {
  const { runExportCaptureLoop } = await import('../src/creative-scene/render/sceneRenderer.ts')
  for (const cancel of [false, true]) {
    const signal = new AbortController()
    let draws = 0, outstanding = 0, checked = 0, captured = false
    const fences: number[] = []
    const run = runExportCaptureLoop({
      frames: 10, trackExportGI: true, allowOverlap: () => true,
      drawnExportCount: () => draws, exportGeneration: () => 1,
      drawOne() { draws++; assert.ok(++outstanding <= 2) },
      captureFinal() {
        assert.equal(outstanding, 0)
        assert.equal(draws, 9)
        captured = true
        return ++draws
      },
      settle: async () => { outstanding = 0; fences.push(draws) },
      waitWatchedPipelines: async () => {
        assert.equal(++checked, draws)
        if (draws === 5 && cancel) signal.abort()
      },
      checkFallback: () => false, isLost: () => false, signal: signal.signal,
    })
    if (cancel) await assert.rejects(run, { name: 'AbortError' })
    else assert.equal((await run).result, 10)
    assert.equal(outstanding, 0)
    assert.equal(captured, !cancel)
    assert.deepEqual(fences, cancel ? [1, 2, 3, 4, 5] : [1, 2, 3, 4, 6, 8, 9])
  }
})


test('Q5 guards physical-sky pictures and viewports by default, with an offscreen-only baseline override', async () => {
  const { SceneRenderer } = await import('../src/creative-scene/render/sceneRenderer.ts')
  const { gpuTestHooks } = await import('../src/creative-scene/render/gpu.ts')
  const guard = (SceneRenderer.prototype as unknown as { guardPhysicalSky(): boolean }).guardPhysicalSky
  const picture = { viewport: false, scene: { userData: { physical: {} } } }
  const original = gpuTestHooks.probeLeakGuard
  try {
    assert.equal(guard.call(picture), true)
    assert.equal(guard.call({ ...picture, viewport: true }), true)
    for (const enabled of [false, true]) {
      gpuTestHooks.probeLeakGuard = enabled
      assert.equal(guard.call(picture), enabled)
      assert.equal(guard.call({ ...picture, viewport: true }), true)
      for (const viewport of [false, true]) {
        assert.equal(guard.call({ viewport, scene: { userData: {} } }), false)
      }
    }
  } finally {
    gpuTestHooks.probeLeakGuard = original
  }
})

test('Q5 viewport retains guarded probes across camera moves and starts cold on a sky change', async () => {
  const { Box3, PerspectiveCamera, Scene } = await import('three')
  const { SceneRenderer } = await import('../src/creative-scene/render/sceneRenderer.ts')
  const scene = new Scene()
  const camera = new PerspectiveCamera()
  const handle = { key: 'full#1', probes: {} }
  const gpu = { renderer: {}, release() {} }
  const sr = new SceneRenderer(gpu as never, scene, camera, { aside: () => [], top: () => [] })
  const trace = { handle: () => handle, bounds: new Box3(), slots: [] }
  const view = sr as unknown as {
    trace(): unknown
    lookOf(eye: typeof camera, frame: object): {
      look: { world: { guardPhysicalSky: boolean } | null; finalGather: boolean }
      probes: InstanceType<typeof ProbeVolume>
    }
  }
  view.trace = () => trace
  const frame = () => view.lookOf(camera, { engine: 'realtime_gi', quality: 'interactive' })
  try {
    scene.userData.physical = {}
    const first = frame()
    assert.equal(first.look.world, null)
    assert.equal(first.probes.nodes.guardPhysicalSky, true)
    Object.defineProperty(first.probes, 'warm', { value: true })
    const still = frame()
    assert.equal(still.look.world?.guardPhysicalSky, true)
    assert.equal(still.look.finalGather, false)
    camera.position.x += 0.4
    const moved = frame()
    assert.equal(moved.probes, first.probes)
    assert.equal(moved.look.world, still.look.world)
    assert.equal(moved.look.finalGather, false)

    delete scene.userData.physical
    const ordinary = frame()
    assert.notEqual(ordinary.probes, first.probes)
    assert.equal(ordinary.look.world, null)
    Object.defineProperty(ordinary.probes, 'warm', { value: true })
    assert.equal(frame().look.world?.guardPhysicalSky, false)
    scene.userData.physical = {}
    const restored = frame()
    assert.notEqual(restored.probes, first.probes)
    assert.equal(restored.probes.nodes.guardPhysicalSky, true)
    assert.equal(restored.look.world, null)
  } finally {
    sr.dispose()
  }
})

test('Q5 invalidates a pending sample before retrying a degraded picture', async () => {
  const { runExportCaptureLoop } = await import('../src/creative-scene/render/sceneRenderer.ts')
  let generation = 0, draws = 0, pending = false, trip = false
  const { result, totalDraws } = await runExportCaptureLoop({
    frames: 8, trackExportGI: true, allowOverlap: () => generation === 0,
    drawnExportCount: () => draws, exportGeneration: () => generation,
    drawOne() {
      if (trip) {
        assert.equal(pending, false, 'old generation was drained')
        generation++
        draws = 0
        trip = false
      }
      draws++
      pending = true
    },
    waitWatchedPipelines: async () => { trip = generation === 0 && draws === 5 },
    checkFallback: () => trip, isLost: () => false,
    settle: async () => { pending = false },
    captureFinal() { return [generation, ++draws] },
  })
  assert.deepEqual(result, [1, 8])
  assert.equal(totalDraws, 13)
})
