import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { RenderTarget } from 'three'
import { NodeFrame, ViewportTextureNode } from 'three/webgpu'
import { advance, canvasPngBlob, DeviceLostError, deviceState, lossCounter, reset, type FrameState } from '../src/creative-scene/render/gpu.ts'

// The renderer entry steps three's private frame state (render/gpu.ts). These
// checks fail first when a three upgrade moves it.

const three = (path: string) => readFileSync(new URL(`../node_modules/three/src/${path}`, import.meta.url), 'utf8')

test('three keeps the frame state and the loop where the entry reaches for them', () => {
  const renderer = three('renderers/common/Renderer.js')
  assert.match(renderer, /this\._nodes = new NodeManager\(/)
  assert.match(renderer, /this\._animation = new Animation\(/)
  assert.match(three('renderers/common/Animation.js'), /\n\tstop\(\) \{/)
  assert.match(three('renderers/common/nodes/NodeManager.js'), /this\.nodeFrame = new NodeFrame\(\)/)
  const frame = new NodeFrame() as unknown as FrameState
  for (const key of ['frameId', 'time', 'deltaTime'] as const) assert.equal(typeof frame[key], 'number', key)
  for (const key of ['updateMap', 'updateBeforeMap', 'updateAfterMap'] as const) assert.ok(frame[key] instanceof WeakMap, key)
})

test('a lost WebGPU device and a lost WebGL context both reach onDeviceLost, dispose does not', () => {
  const webgpu = three('renderers/webgpu/WebGPUBackend.js')
  assert.match(webgpu, /if \( info\.reason === 'destroyed' \) return;/)
  assert.match(webgpu, /renderer\.onDeviceLost\( deviceLossInfo \)/)
  assert.match(three('renderers/webgl-fallback/WebGLBackend.js'), /renderer\.onDeviceLost\( contextLossInfo \)/)
})

/** A node that updates once per frame and counts its runs. */
function frameNode() {
  const node = {
    runs: 0,
    getUpdateBeforeType: () => 'frame',
    updateReference: () => node,
    updateBefore() {
      node.runs++
    },
  }
  return node
}

test('advancing steps the frame by a fixed time; a node runs once per frame', () => {
  const frame = new NodeFrame()
  const state = frame as unknown as FrameState
  const node = frameNode()
  advance(state)
  frame.updateBeforeNode(node as never)
  frame.updateBeforeNode(node as never)
  assert.equal(node.runs, 1)
  advance(state)
  frame.updateBeforeNode(node as never)
  assert.equal(node.runs, 2)
  assert.equal(state.frameId, 2)
  assert.ok(Math.abs(state.time - 2 / 60) < 1e-12)
})

test('after a reset the next picture’s frame 1 runs a node kept from the last picture again', () => {
  const frame = new NodeFrame()
  const state = frame as unknown as FrameState
  const node = frameNode()
  advance(state)
  frame.updateBeforeNode(node as never)
  reset(state)
  assert.equal(state.frameId, 0)
  assert.equal(state.time, 0)
  advance(state)
  frame.updateBeforeNode(node as never)
  assert.equal(node.runs, 2, 'the second shot draws its own pass')
})

test('resetting only the count would skip it: the records are what the reset is for', () => {
  const frame = new NodeFrame()
  const state = frame as unknown as FrameState
  const node = frameNode()
  advance(state)
  frame.updateBeforeNode(node as never)
  state.frameId = 0
  advance(state)
  frame.updateBeforeNode(node as never)
  assert.equal(node.runs, 1)
})

test('a capture on a lost device throws, and one that loses the device while drawing gives no image', () => {
  const device = deviceState()
  const encode = () => new Blob(['png'])
  assert.equal(device.capture(() => {}, encode).size, 3)
  device.loseAfter(2, () => device.markLost())
  device.capture(() => {}, encode)
  assert.throws(() => device.capture(() => {}, encode), DeviceLostError, 'the loss after the second capture discards it')
  assert.throws(() => device.capture(() => assert.fail('nothing is drawn on a lost device'), encode), DeviceLostError)
})

test('a WebGL context marked lost fails the capture before onDeviceLost arrives', () => {
  let contextLost = false
  const device = deviceState(() => contextLost)
  assert.throws(() =>
    device.capture(
      () => (contextLost = true),
      () => assert.fail('not encoded'),
    ),
  DeviceLostError)
  assert.equal(device.isLost(), true)
})

test('resources cached on a device go with it, lost or disposed; the loss settles once', async () => {
  const disposed: string[] = []
  const res = (name: string) => ({ dispose: () => disposed.push(name) })
  const device = deviceState()
  const room = device.cache('room', () => res('room'))
  assert.equal(device.cache('room', () => res('other')), room)
  device.markLost()
  device.markLost()
  assert.deepEqual(disposed, ['room'])
  assert.ok((await device.lost) instanceof DeviceLostError)
  assert.throws(() => device.cache('room', () => res('late')), DeviceLostError)
  const other = deviceState()
  other.cache('sky', () => res('sky'))
  other.dispose()
  assert.deepEqual(disposed, ['room', 'sky'])
})

test('each render target’s viewport texture has a size of its own, as glass in the viewport and an export need', () => {
  // three clones them from one texture, source and all; the entry gives each its own (render/gpu.ts).
  assert.match(three('nodes/display/ViewportTextureNode.js'), /const framebufferTexture = defaultFramebuffer\.clone\(\);/)
  const node = new ViewportTextureNode()
  const viewport = node.getTextureForReference(new RenderTarget(2394, 1692))
  const shot = node.getTextureForReference(new RenderTarget(2048, 1365))
  shot.image.width = 2048
  assert.notEqual(viewport.source, shot.source)
  assert.notEqual(viewport.image.width, 2048)
})

test('a disposed render target’s viewport texture goes to the next target: none piles up, none is destroyed', () => {
  const node = new ViewportTextureNode()
  const first = new RenderTarget(64, 64)
  const old = node.getTextureForReference(first)
  let disposed = 0
  old.addEventListener('dispose', () => disposed++)
  const live = node.getTextureForReference(new RenderTarget(64, 64))
  first.dispose()
  const next = node.getTextureForReference(new RenderTarget(64, 64))
  assert.equal(next, old, 'taken over')
  assert.notEqual(next, live)
  assert.notEqual(node.getTextureForReference(new RenderTarget(64, 64)), old, 'a live one is never shared')
  assert.equal(disposed, 0)
})

test('the viewport rebuilds on a lost device until the third loss within 10 seconds', () => {
  const lost = lossCounter()
  assert.equal(lost(0), 'rebuild')
  assert.equal(lost(4000), 'rebuild')
  assert.equal(lost(9999), 'stop')
  const spaced = lossCounter()
  assert.deepEqual([0, 6000, 12000, 18000].map(spaced), ['rebuild', 'rebuild', 'rebuild', 'rebuild'], 'never three within 10 seconds')
})

// scene-performance「每帧统计」: SceneRenderer.lastFrame is three's counts after a render less before.

import { measure } from '../src/creative-scene/render/sceneRenderer.ts'

test('three resets its render counts only as its animation loop begins a frame', () => {
  const resets = (path: string) => (three(path).match(/info\.reset\(\)|this\.reset\(\)/g) ?? []).length
  assert.equal(resets('renderers/common/Animation.js'), 1)
  assert.equal(resets('renderers/common/Renderer.js'), 0, 'not inside a render: the counts before and after one subtract')
})

test('a frame counts what its render drew, whatever came before it', () => {
  const counts = { drawCalls: 5000, triangles: 1e6 }
  const draw = (n: number) => () => {
    counts.drawCalls += n
    counts.triangles += n * 12
  }
  const first = measure(counts, draw(40))
  assert.deepEqual([first.draws, first.triangles], [40, 480])
  const second = measure(counts, draw(3))
  assert.deepEqual([second.draws, second.triangles], [3, 36])
  assert.ok(second.cpuMs >= 0)
  assert.ok(measure(counts, () => {}, performance.now() - 20).cpuMs >= 20, 'timed from when render() began')
})


test('canvasBlob rejects a fallback format and returns the original encoded bytes', async () => {
  const { canvasBlob } = await import('../src/creative-scene/render/gpu.ts')
  const fakeCanvas = (url: string) => ({ toDataURL: () => url }) as unknown as HTMLCanvasElement

  assert.throws(
    () => canvasBlob(fakeCanvas('data:image/png;base64,AAAA'), 'image/jpeg', 0.95),
    /图片编码失败/,
  )
  assert.throws(
    () => canvasBlob(fakeCanvas('data:,'), 'image/png'),
    /图片编码失败/,
  )
  const png = canvasBlob(fakeCanvas(`data:image/png;base64,${btoa('ok')}`), 'image/png')
  assert.equal(png.type, 'image/png')
  assert.equal(await png.text(), 'ok')
})


test('NodeMaterial.prototype.setupFog upstream structure guard and transparentBackground WGSL isolation (off -> on -> off)', async () => {
  const nodeMatSrc = three('materials/nodes/NodeMaterial.js')
  assert.match(nodeMatSrc, /\tsetupFog\( builder, outputNode \) \{\n\n\t\tconst fogNode = builder\.fogNode;\n\n\t\tif \( fogNode \) \{[^]*?outputNode = vec4\( fogNode\.toVar\(\) \);[^]*?return outputNode;\n\n\t\}/)
  assert.match(nodeMatSrc, /\tsetupOutput\( builder, outputNode \) \{\n\n\t\t\/\/ FOG\n\n\t\tif \( this\.fog === true \) \{\n\n\t\t\toutputNode = this\.setupFog\( builder, outputNode \);/)

  const { BoxGeometry, Fog, Mesh, PerspectiveCamera, Scene } = await import('three')
  const { color, float, fog, rangeFogFactor } = await import('three/tsl')
  const { MeshPhysicalNodeMaterial, WebGPURenderer } = await import('three/webgpu')
  const { installTransparentFog } = await import('../src/creative-scene/render/gpu.ts')
  const { transparentContext } = await import('../src/creative-scene/render/passContext.ts')

  const renderer = new WebGPURenderer({ canvas: { style: {} } as never })
  Object.assign(renderer, { hasFeature: () => false })
  const scene = new Scene()
  scene.fog = new Fog(0xabcdef, 1, 20)
  const camera = new PerspectiveCamera()
  const lightsNode = renderer.lighting.getNode(scene)
  const fogNode = fog(color(0xabcdef), rangeFogFactor(float(1), float(20)))

  const buildFrag = (mat: InstanceType<typeof MeshPhysicalNodeMaterial>, transparentPass: boolean) => {
    const prev = renderer.contextNode
    if (transparentPass) renderer.contextNode = transparentContext(prev as Parameters<typeof transparentContext>[0])
    try {
      const mesh = new Mesh(new BoxGeometry(), mat)
      const builder = (renderer.backend as unknown as {
        createNodeBuilder(o: InstanceType<typeof Mesh>, r: typeof renderer): {
          scene: InstanceType<typeof Scene>
          camera: InstanceType<typeof PerspectiveCamera>
          material: typeof mat
          lightsNode: unknown
          fogNode: unknown
          build(): void
          fragmentShader: string
        }
      }).createNodeBuilder(mesh, renderer)
      builder.scene = scene
      builder.camera = camera
      builder.material = mat
      builder.lightsNode = lightsNode
      builder.fogNode = fogNode
      builder.build()
      return builder.fragmentShader
    } finally {
      renderer.contextNode = prev
    }
  }

  const glass = new MeshPhysicalNodeMaterial({ transmission: 1, ior: 1.5 })
  const blended = new MeshPhysicalNodeMaterial({ transmission: 1, ior: 1.5, transparent: true, opacity: 0.5 })

  const baseGlass = buildFrag(glass, false)
  const baseBlended = buildFrag(blended, false)

  installTransparentFog()
  installTransparentFog()

  assert.equal(buildFrag(glass, false), baseGlass, 'off state matches baseline')
  const onGlass = buildFrag(glass, true)
  const onBlended = buildFrag(blended, true)
  assert.notEqual(onGlass, baseGlass, 'transparentBackground + transmission + !transparent wraps fog with alpha guard')
  assert.match(onGlass, /1e-6|0\.000001/, 'contains alpha denominator guard')
  assert.equal(onBlended, baseBlended, 'material.transparent = true leaves setupFog unchanged')
  assert.equal(buildFrag(glass, false), baseGlass, 'off -> on -> off returns byte-identical WGSL')
})


test('SMAANode upstream structure guard and 4-channel transparent edge detection WGSL compile check', async () => {
  const smaaSrc = readFileSync(new URL('../node_modules/three/examples/jsm/tsl/display/SMAANode.js', import.meta.url), 'utf8')
  assert.match(smaaSrc, /const SMAA_THRESHOLD = 0\.1;[^]*?const C = this\.textureNode\.sample\( uvNode \)\.rgb\.toVar\(\);[^]*?delta\.x = max\( t\.r, t\.g, t\.b \);/)
  assert.match(smaaSrc, /this\._materialEdges\.contextNode = sharedContext;\n\t\tthis\._materialEdges\.fragmentNode = SMAAEdgeDetection\(\);\n\t\tthis\._materialEdges\.needsUpdate = true;/)

  const prevImage = globalThis.Image
  class StubImage {
    onload: (() => void) | null = null
    set src(_v: string) {
      this.onload?.()
    }
  }
  globalThis.Image = StubImage as unknown as typeof Image
  try {
    const { BoxGeometry, HalfFloatType, Mesh, PerspectiveCamera, Scene } = await import('three')
    const { texture: texNode } = await import('three/tsl')
    const { smaa } = await import('three/addons/tsl/display/SMAANode.js')
    const { WebGPURenderer } = await import('three/webgpu')
    const { installTransparentSMAA } = await import('../src/creative-scene/render/sceneRenderer.ts')

    const renderer = new WebGPURenderer({ canvas: { style: {} } as never })
    Object.assign(renderer, { hasFeature: () => false })
    const scene = new Scene()
    const camera = new PerspectiveCamera()
    const lightsNode = renderer.lighting.getNode(scene)

    const beauty = new RenderTarget(4, 4, { type: HalfFloatType }).texture
    const aa = smaa(texNode(beauty))
    installTransparentSMAA(aa as unknown as Parameters<typeof installTransparentSMAA>[0])

    const builder = (renderer.backend as unknown as {
      createNodeBuilder(o: InstanceType<typeof Mesh>, r: typeof renderer): {
        scene: InstanceType<typeof Scene>
        camera: InstanceType<typeof PerspectiveCamera>
        material: unknown
        lightsNode: unknown
        getSharedContext(): Record<string, unknown>
        build(): void
        fragmentShader: string
      }
    }).createNodeBuilder(new Mesh(new BoxGeometry()), renderer)
    aa.setup(builder as never)
    builder.scene = scene
    builder.camera = camera
    builder.material = (aa as unknown as { _materialEdges: unknown })._materialEdges
    builder.lightsNode = lightsNode
    builder.build()

    assert.match(builder.fragmentShader, /\.w\b/, '4-channel SMAA edge pass reads alpha .w')
    assert.match(builder.fragmentShader, /0\.1/, 'keeps SMAA_THRESHOLD = 0.1')
    aa.dispose()
  } finally {
    globalThis.Image = prevImage
  }
})

test('canvasPngBlob rejects with DeviceLostError when the device is lost during async toBlob', async () => {
  const pending = deviceState()
  const hung = canvasPngBlob({ toBlob: () => {} }, pending)
  pending.markLost()
  await assert.rejects(hung, DeviceLostError)

  const lateNull = deviceState()
  const returned = canvasPngBlob(
    {
      toBlob: (cb) => {
        lateNull.markLost()
        cb(null)
      },
    },
    lateNull,
  )
  await assert.rejects(returned, DeviceLostError)

  const healthy = deviceState()
  const ok = await canvasPngBlob(
    {
      toBlob: (cb) => cb(new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' })),
    },
    healthy,
  )
  assert.equal(ok.type, 'image/png')
})

test('bindUnifiedDispose routes bare renderer.dispose() and SceneGPU.dispose() through one idempotent teardown path', async () => {
  const { BuildLifetime } = await import('../src/creative-scene/render/buildLifetime.ts')
  const { bindUnifiedDispose, gpuTestHooks } = await import('../src/creative-scene/render/gpu.ts')

  // 1. Bare renderer.dispose() (R3F unmount) cleans gpuTestHooks.live, device cache, BuildLifetime, rawDispose, and WebGL context once;
  // subsequent gpu.dispose() and renderer.dispose() are strictly idempotent no-ops with zero recursion.
  {
    const events: string[] = []
    let rawCalls = 0
    const mockRenderer = {
      dispose: async () => {
        rawCalls++
        events.push('rawDispose')
      },
    }
    const lifetime = new BuildLifetime()
    const device = deviceState()
    device.cache('trace-cache', () => ({ dispose: () => events.push('cacheDisposed') }))
    const hook = { role: 'viewport' as const, info: {} as never, lose: () => {}, programs: 0 }
    gpuTestHooks.live.add(hook)

    const gpuDispose = bindUnifiedDispose(
      mockRenderer,
      lifetime,
      device,
      () => {
        gpuTestHooks.live.delete(hook)
        events.push('hookDeleted')
      },
      () => {
        events.push('loseContext')
      },
    )

    await mockRenderer.dispose()
    gpuDispose()
    await mockRenderer.dispose()

    assert.equal(gpuTestHooks.live.has(hook), false, 'bare renderer.dispose() removes gpuTestHooks.live entry')
    assert.equal(lifetime.closed, true, 'BuildLifetime closed')
    assert.equal(device.disposed, true, 'DeviceState disposed')
    assert.equal(rawCalls, 1, 'rawDispose invoked exactly once without recursion')
    assert.deepEqual(events, ['hookDeleted', 'cacheDisposed', 'rawDispose', 'loseContext'])
  }

  // 2. Reverse order (gpu.dispose() then renderer.dispose()) while a tracked build is pending:
  // deletes live hook & closes lifetime immediately, defers cache + rawDispose until build settles, runs once.
  {
    let resolveBuild!: () => void
    const pendingBuild = new Promise<void>((r) => {
      resolveBuild = r
    })
    const events: string[] = []
    const mockRenderer = {
      dispose: async () => {
        events.push('rawDispose')
      },
    }
    const lifetime = new BuildLifetime()
    lifetime.track(pendingBuild)
    const device = deviceState()
    device.cache('sky-cache', () => ({ dispose: () => events.push('cacheDisposed') }))
    const hook = { role: 'viewport' as const, info: {} as never, lose: () => {}, programs: 0 }
    gpuTestHooks.live.add(hook)

    const gpuDispose = bindUnifiedDispose(
      mockRenderer,
      lifetime,
      device,
      () => {
        gpuTestHooks.live.delete(hook)
        events.push('hookDeleted')
      },
      () => {
        events.push('loseContext')
      },
    )

    gpuDispose()
    const secondPromise = mockRenderer.dispose()
    assert.equal(gpuTestHooks.live.has(hook), false, 'hook removed immediately on close')
    assert.equal(lifetime.closed, true, 'lifetime marked closed immediately')
    assert.deepEqual(events, ['hookDeleted'], 'cache & rawDispose wait for pending build')

    resolveBuild()
    await secondPromise
    assert.deepEqual(events, ['hookDeleted', 'cacheDisposed', 'rawDispose', 'loseContext'])
  }

  // 3. P2-2: async rawDispose() is awaited before renderer.dispose() resolves and before any optional onAfterRawDispose runs;
  // gpu.ts make() does NOT synchronously force WEBGL_lose_context ahead of Three r186's async WebGLBackend.dispose().
  {
    let finishRaw!: () => void
    const rawPending = new Promise<void>((r) => {
      finishRaw = r
    })
    const events: string[] = []
    const mockRenderer = {
      dispose: async () => {
        events.push('rawStart')
        await rawPending
        events.push('rawEnd')
      },
    }
    const lifetime = new BuildLifetime()
    const device = deviceState()
    bindUnifiedDispose(
      mockRenderer,
      lifetime,
      device,
      () => events.push('hookDeleted'),
      () => events.push('afterRaw'),
    )
    let resolved = false
    const p = mockRenderer.dispose().then(() => {
      resolved = true
    })
    await Promise.resolve()
    assert.equal(resolved, false, 'renderer.dispose() waits for async rawDispose() to settle')
    assert.deepEqual(events, ['hookDeleted', 'rawStart'], 'onAfterRawDispose does not fire prematurely before rawDispose settles')

    finishRaw()
    await p
    assert.equal(resolved, true)
    assert.deepEqual(events, ['hookDeleted', 'rawStart', 'rawEnd', 'afterRaw'])
  }

  // 4. Structural guard: gpu.ts make() wires bindUnifiedDispose without forcing premature WEBGL_lose_context,
  // and never recursively calls renderer.dispose() inside lifetime.close.
  const gpuSrc = readFileSync(new URL('../src/creative-scene/render/gpu.ts', import.meta.url), 'utf8')
  assert.match(gpuSrc, /const dispose = bindUnifiedDispose\(renderer, lifetime, device,/, 'make() delegates WebGL context loss to async WebGLBackend.dispose()')
  assert.match(gpuSrc, /const rawDispose = renderer\.dispose\.bind\(renderer\)/, 'captures rawDispose before overriding')
  assert.match(gpuSrc, /renderer\.dispose = teardown/, 'overrides renderer.dispose for R3F unmount')
})
