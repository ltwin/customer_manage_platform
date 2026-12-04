import test from 'node:test'
import assert from 'node:assert/strict'
import {
  initialViewportTrace,
  mergeWorldTrace,
  offscreenRenderCapability,
  sameRenderCapability,
  viewportRenderCapability,
  type RenderCapability,
} from '../src/creative-scene/render/capability.ts'
import { clearSceneContext, sceneContext, setSceneContext } from '../src/creative-scene/context.ts'
import { messageSteps } from '../src/creative-canvas/editor/agentState.ts'
import { renderShots } from '../src/creative-scene/host/exportShots.ts'
import type { Shooter } from '../src/creative-scene/host/render.ts'
import { SceneExecutor } from '../src/creative-scene/host/executor.ts'
import type { CompletePayload, SceneJob } from '../src/creative-scene/host/jobs.ts'
import type { Upload } from '../src/creative-canvas/editor/media.ts'

test('viewportRenderCapability maps backends, warming, mapsOver and filters stale geometry state', () => {
  // Missing backend (uninitialized or after device lost) produces undefined.
  assert.equal(viewportRenderCapability(null, { state: 'ready', tier: 'full', pending: 0 }, false, 'realtime_gi', 'realtime_gi'), undefined)

  // WebGPU + realtime_gi ready_full with mapsOver.
  assert.deepEqual(
    viewportRenderCapability(
      { kind: 'webgpu', compatibility: false, maxTextureSize: 16384 },
      { state: 'ready', tier: 'full', pending: 0, mapsOver: 3 },
      false,
      'realtime_gi',
      'realtime_gi',
    ),
    { backend: 'webgpu', max_texture_size: 16384, world_trace: { state: 'ready_full', maps_over: 3 } },
  )

  // Warming probes while trace is ready maps to preparing in viewport channel.
  assert.deepEqual(
    viewportRenderCapability(
      { kind: 'webgpu', compatibility: false, maxTextureSize: 8192 },
      { state: 'ready', tier: 'proxy', pending: 0 },
      true,
      'realtime_gi',
      'realtime_gi',
    ),
    { backend: 'webgpu', max_texture_size: 8192, world_trace: { state: 'preparing' } },
  )

  // Switching viewport to clay or ortho (viewEngine=workbench) drops stale geometry state (ready/tooLarge),
  // but keeps device/compatibility off-reasons when sceneEngine is realtime_gi.
  assert.deepEqual(
    viewportRenderCapability(
      { kind: 'webgpu', compatibility: false, maxTextureSize: 8192 },
      { state: 'ready', tier: 'proxy', pending: 0 },
      false,
      'realtime_gi',
      'workbench',
    ),
    { backend: 'webgpu', max_texture_size: 8192 },
  )
  assert.deepEqual(
    viewportRenderCapability(
      { kind: 'webgl2', compatibility: true, maxTextureSize: 4096 },
      { state: 'off', reason: 'compatibility' },
      false,
      'realtime_gi',
      'workbench',
    ),
    { backend: 'compatibility', max_texture_size: 4096, world_trace: { state: 'off_compatibility' } },
  )

  // Workbench scene omits world_trace.
  assert.deepEqual(
    viewportRenderCapability(
      { kind: 'webgpu', compatibility: true, maxTextureSize: 4096 },
      { state: 'off', reason: 'compatibility' },
      false,
      'workbench',
      'workbench',
    ),
    { backend: 'compatibility', max_texture_size: 4096 },
  )

  // Timeline playback pauses off-screen retrace and probe updates: omit geometry
  // states while retaining backend, texture limit and hardware off-reasons.
  assert.deepEqual(
    viewportRenderCapability(
      { kind: 'webgpu', compatibility: false, maxTextureSize: 16384 },
      { state: 'ready', tier: 'full', pending: 0 },
      false,
      'realtime_gi',
      'realtime_gi',
      true,
    ),
    { backend: 'webgpu', max_texture_size: 16384 },
  )
  assert.deepEqual(
    viewportRenderCapability(
      { kind: 'webgl2', compatibility: true, maxTextureSize: 4096 },
      { state: 'off', reason: 'compatibility' },
      false,
      'realtime_gi',
      'realtime_gi',
      true,
    ),
    { backend: 'compatibility', max_texture_size: 4096, world_trace: { state: 'off_compatibility' } },
  )

  // Perspective <-> ortho switch reuses the same GPU TraceBase: cold unsynced
  // preparing(0/0) stays null, while settled ready/tooLarge/failed/off sync immediately.
  assert.equal(initialViewportTrace({ state: 'preparing', done: 0, total: 0 }), null)
  assert.deepEqual(initialViewportTrace({ state: 'preparing', done: 1, total: 4 }), { state: 'preparing', done: 1, total: 4 })
  assert.deepEqual(initialViewportTrace({ state: 'ready', tier: 'proxy', pending: 0 }), { state: 'ready', tier: 'proxy', pending: 0 })
  assert.deepEqual(initialViewportTrace({ state: 'tooLarge' }), { state: 'tooLarge' })
  assert.deepEqual(initialViewportTrace({ state: 'off', reason: 'device' }), { state: 'off', reason: 'device' })
})

test('offscreenRenderCapability never emits preparing and mergeWorldTrace keeps worst degradation without invalid maps_over', () => {
  assert.deepEqual(
    offscreenRenderCapability({ backend: 'webgpu', compatibility: false, maxTextureSize: 8192 }, { state: 'preparing', done: 1, total: 5 }),
    { backend: 'webgpu', max_texture_size: 8192 },
  )
  assert.deepEqual(
    offscreenRenderCapability({ backend: 'webgpu', compatibility: false, maxTextureSize: 8192 }, { state: 'ready', tier: 'proxy', pending: 0 }),
    { backend: 'webgpu', max_texture_size: 8192, world_trace: { state: 'ready_proxy' } },
  )
  assert.deepEqual(
    offscreenRenderCapability({ backend: 'webgl2', compatibility: true, maxTextureSize: 4096 }, null),
    { backend: 'compatibility', max_texture_size: 4096 },
  )

  assert.deepEqual(mergeWorldTrace({ state: 'ready_full' }, { state: 'ready_proxy' }), { state: 'ready_proxy' })
  assert.deepEqual(mergeWorldTrace({ state: 'ready_proxy' }, { state: 'too_large' }), { state: 'too_large' })
  assert.deepEqual(mergeWorldTrace({ state: 'too_large' }, { state: 'failed' }), { state: 'failed' })
  // Never attaches maps_over when the winning merged state is not ready_*.
  assert.deepEqual(mergeWorldTrace({ state: 'ready_full', maps_over: 4 }, { state: 'too_large' }), { state: 'too_large' })
  assert.deepEqual(mergeWorldTrace({ state: 'ready_full', maps_over: 2 }, { state: 'ready_proxy', maps_over: 5 }), { state: 'ready_proxy', maps_over: 5 })
})

test('sceneContext deep-compares renderCapability and messageSteps serializes it cleanly', () => {
  clearSceneContext('cwdoc_rc')
  let notifications = 0
  const unsub = sceneContext.subscribe(() => { notifications++ })
  try {
    const cap1: RenderCapability = { backend: 'webgpu', max_texture_size: 8192, world_trace: { state: 'ready_full', maps_over: 1 } }
    setSceneContext({ documentID: 'cwdoc_rc', selected: [], names: {}, renderCapability: cap1 })
    assert.equal(notifications, 1)
    // Identical content must not trigger a re-render.
    setSceneContext({ documentID: 'cwdoc_rc', selected: [], names: {}, renderCapability: { backend: 'webgpu', max_texture_size: 8192, world_trace: { state: 'ready_full', maps_over: 1 } } })
    assert.equal(notifications, 1)
    // Changing maps_over alone must trigger an update.
    setSceneContext({ documentID: 'cwdoc_rc', selected: [], names: {}, renderCapability: { backend: 'webgpu', max_texture_size: 8192, world_trace: { state: 'ready_full', maps_over: 2 } } })
    assert.equal(notifications, 2)
    assert.equal(sameRenderCapability(cap1, sceneContext.getState()?.renderCapability), false)

    const withCap = messageSteps('ccnv_1', {
      model: 'gpt-6.1-sol',
      segments: [{ type: 'text', text: '测试' }],
      scene: sceneContext.getState(),
    })
    assert.deepEqual(
      (withCap[0].payload as { scene_context: unknown }).scene_context,
      {
        document_id: 'cwdoc_rc',
        selected_object_ids: [],
        render_capability: { backend: 'webgpu', max_texture_size: 8192, world_trace: { state: 'ready_full', maps_over: 2 } },
      },
    )

    const withoutCap = messageSteps('ccnv_1', {
      model: 'gpt-6.1-sol',
      segments: [{ type: 'text', text: '测试' }],
      scene: { documentID: 'cwdoc_rc', selected: [] },
    })
    assert.deepEqual((withoutCap[0].payload as { scene_context: unknown }).scene_context, {
      document_id: 'cwdoc_rc',
      selected_object_ids: [],
    })
  } finally {
    unsub()
    clearSceneContext('cwdoc_rc')
  }
})

test('renderShots samples capability after each lit+realtime_gi shoot and merges worst degradation', async () => {
  const doc = {
    document_id: 'cwdoc_multi',
    revision: '5',
    title: '多镜',
    models: {},
    scene: {
      version: 1,
      render: { mode: 'lit', engine: 'realtime_gi', resolution: '2k', exposure_ev: 0 },
      environment: { sky: { kind: 'color', color: '#202020' }, ambient: { color: '#ffffff', intensity: 0.4 }, fog: null },
      timeline: {
        markers: [
          { id: 'smk_1', name: '镜头1', frame: 0, camera_object_id: 'cam_1' },
          { id: 'smk_2', name: '镜头2', frame: 20, camera_object_id: 'cam_1' },
        ],
      },
      objects: [
        {
          id: 'cam_1',
          kind: 'camera',
          name: '主机位',
          parent_id: null,
          order: 1,
          visible: true,
          locked: false,
          transform: { position: [0, 1.5, 5], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
          camera: { focal_mm: 35, sensor_mm: [36, 24], aspect: '3:2', near: 0.1, far: 1000 },
        },
      ],
    },
  }
  const traceByShot: RenderCapability[] = [
    { backend: 'webgpu', max_texture_size: 8192, world_trace: { state: 'ready_full' } },
    { backend: 'webgpu', max_texture_size: 8192, world_trace: { state: 'too_large' } },
  ]
  let shotIndex = 0
  const shooter: Shooter = {
    maxTextureSize: 8192,
    world: true,
    capability(look) {
      if (look === 'clay') return { backend: 'webgpu', max_texture_size: 8192 }
      return traceByShot[Math.min(shotIndex - 1, traceByShot.length - 1)]
    },
    async shoot() {
      shotIndex++
      return new Blob(['img'], { type: 'image/png' })
    },
    async setLook() {},
    async setScene() {},
    async confirm() {},
    close() {},
  }
  const res = await renderShots(
    { read: async () => doc as never, loadModels: async () => {}, open: async () => shooter },
    'cwdoc_multi',
    { cameraObjectIDs: [], markerIDs: ['smk_1', 'smk_2'], passes: ['lit'] },
  )
  assert.equal(res.ok, true)
  if (res.ok) {
    assert.deepEqual(res.renderCapability, {
      backend: 'webgpu',
      max_texture_size: 8192,
      world_trace: { state: 'too_large' },
    })
  }

  // Clay-only export omits world_trace while still reporting backend and max_texture_size.
  shotIndex = 0
  const clayOnly = await renderShots(
    { read: async () => doc as never, loadModels: async () => {}, open: async () => shooter },
    'cwdoc_multi',
    { cameraObjectIDs: [], markerIDs: ['smk_1'], passes: ['clay'] },
  )
  assert.equal(clayOnly.ok, true)
  if (clayOnly.ok) {
    assert.deepEqual(clayOnly.renderCapability, { backend: 'webgpu', max_texture_size: 8192 })
  }
})

test('SceneExecutor forwards render_capability in render_view and export_shots complete payloads', async () => {
  const completed: CompletePayload[] = []
  const fakeUpload: Upload = { id: 'ccup_1', contentID: 'ccnt_1', revisionID: 'ccrv_1', kind: 'image' }
  const executor = new SceneExecutor({
    api: {
      claim: async () => null,
      lease: async () => ({ lease_until: '2099-01-01T00:00:00Z' }),
      complete: async (_id, _op, _at, payload) => {
        completed.push(payload)
        return { job_id: 'csjob_1', state: 'succeeded', result: {} }
      },
    },
    ticker: {
      wait: () => new Promise<void>(() => {}),
      every: () => () => {},
    },
    compile: async () => { throw new Error('unused') },
    upload: async () => fakeUpload,
    discard: async () => {},
    replaced: async () => null,
    deviceLost: () => {},
    render: async () => ({
      ok: true,
      image: new Blob(['jpg'], { type: 'image/jpeg' }),
      revision: '7',
      renderCapability: { backend: 'webgpu', max_texture_size: 8192, world_trace: { state: 'ready_proxy' } },
    }),
    exportImages: async () => ({
      ok: true,
      revision: '7',
      effectiveTransparentBackground: false,
      images: [{ camera: 'cam_1', pass: 'lit', blob: new Blob(['png'], { type: 'image/png' }) }],
      renderCapability: { backend: 'compatibility', max_texture_size: 4096, world_trace: { state: 'off_compatibility' } },
    }),
    uploadExport: async () => fakeUpload,
  })

  const renderJob: SceneJob = {
    id: 'csjob_r',
    document_id: 'cwdoc_1',
    kind: 'render_view',
    claim_token: 'tok_r',
    lease_until: '2099-01-01T00:00:00Z',
    request: { preset: 'overview', mode: 'lit' },
  }
  const rOut = await executor.run(renderJob)
  assert.equal(rOut.state, 'completed')
  assert.deepEqual(completed[0]?.render?.render_capability, {
    backend: 'webgpu',
    max_texture_size: 8192,
    world_trace: { state: 'ready_proxy' },
  })

  const exportJob: SceneJob = {
    id: 'csjob_e',
    document_id: 'cwdoc_1',
    kind: 'export_shots',
    claim_token: 'tok_e',
    lease_until: '2099-01-01T00:00:00Z',
    request: { canvas_id: 'c_1', scene_node_id: 'n_1', camera_object_ids: ['cam_1'], passes: ['lit'] },
  }
  const eOut = await executor.run(exportJob)
  assert.equal(eOut.state, 'completed')
  assert.deepEqual(completed[1]?.export?.render_capability, {
    backend: 'compatibility',
    max_texture_size: 4096,
    world_trace: { state: 'off_compatibility' },
  })
})
