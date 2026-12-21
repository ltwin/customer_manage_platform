import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { createServer as createViteServer } from 'vite'
import {
  binding,
  boundsOfAlpha,
  canAdopt,
  freeTarget,
  generationArea,
  projectedRefs,
  targetForScene,
  visibleRegions,
} from '../src/cg-composite-demo/shot.ts'
import { projectStarter } from '../src/cg-composite-demo/starter.ts'
import { createRunningHubDemoBridge } from '../src/cg-composite-demo/runninghubLiveBridge.ts'
import { cgCompositeDemoApi, DEMO_DOC_ID } from '../src/cg-composite-demo/viteDemoApiPlugin.ts'
import type { VfxReferenceItem, Binding } from '../src/cg-composite-demo/vfxTypes.ts'

const a = { id: 'a', name: '机械伴侣' }
const b = { id: 'b', name: '路灯' }
const img = (id: string, egress = true): VfxReferenceItem => ({
  id,
  name: id,
  thumb: 'local',
  view: '背面',
  intent: '仅借几何轮廓',
  egress,
})
const bindings = { a: binding(a, [img('a1'), img('private', false)]), b: binding(b, [img('b1')]) }

test('局部生成按联合范围留边，覆盖大部分画面时保留全幅蒙版，隐私裁片不得退回整图', () => {
  const box = { x: 0, y: 180, width: 300, height: 200 }
  assert.deepEqual(generationArea(box, 1600, 1000, 'auto'), { x: 0, y: 120, width: 360, height: 320 })
  assert.equal(generationArea(box, 1600, 1000, 'full'), undefined)
  const full = { x: 0, y: 0, width: 1600, height: 1000 }
  assert.equal(generationArea(full, 1600, 1000, 'auto'), undefined)
  assert.throws(() => generationArea(full, 1600, 1000, 'crop'), /已覆盖全幅/)
})

test('纯平面局部重绘不带入场景参考，指定物件只发送允许的设定', () => {
  assert.deepEqual(projectedRefs(binding(freeTarget), bindings, 600, 300), [])
  const refs = projectedRefs(bindings.a, bindings, 600, 300)
  assert.deepEqual(
    refs.map((r) => r.ref.id),
    ['a1'],
  )
  assert.match(refs[0]!.intent, /机械伴侣.*背面.*仅借几何轮廓/)
})

test('相机投影按可见像素分物件，保留孔洞和前景遮挡', () => {
  const ids = [1, 0, 1, 2, 2, 1, 2, 1, 0, 0]
  const pixels = new Uint8ClampedArray(ids.flatMap((v) => [0, 0, v, v ? 255 : 0]))
  const both = visibleRegions(pixels.slice(), 5, [a, b])
  assert.deepEqual(both, [
    { ...a, x: 0, y: 0, width: 3, height: 2 },
    { ...b, x: 1, y: 0, width: 4, height: 2 },
  ])
  const only = visibleRegions(pixels, 5, [a, b], a.id)
  assert.equal(only.length, 1)
  assert.deepEqual(
    Array.from(pixels.filter((_, i) => i % 4 === 3)),
    ids.map((v) => (v === 1 ? 255 : 0)),
  )
  assert.deepEqual(boundsOfAlpha(pixels, 5, 2, 1), { x: 0, y: 0, width: 4, height: 2 })
  assert.equal(boundsOfAlpha(new Uint8ClampedArray(8), 2, 1), undefined)
})

test('联合构图按相机画幅定位设定，裁片外的物件不发送', () => {
  const scene: Binding = {
    ...binding({ id: 'scene', name: '构图' }),
    guide: {
      target: { id: 'scene', name: '构图' },
      silhouetteCanvas: { width: 100, height: 100 } as HTMLCanvasElement,
      objectCount: 2,
      strictLock: false,
      clayDataUrl: '',
      depthDataUrl: '',
      contourDataUrl: '',
      cameraSummary: '',
      parts: [
        { ...a, x: 0, y: 20, width: 40, height: 60 },
        { ...b, x: 60, y: 0, width: 40, height: 100 },
      ],
    },
  }
  const refs = projectedRefs(scene, bindings, 200, 200)
  assert.deepEqual(
    refs.map((r) => r.ref.id),
    ['a1', 'b1'],
  )
  assert.match(refs[0]!.intent, /0–40%.*20–80%/)
  assert.deepEqual(
    projectedRefs(scene, bindings, 200, 200, { x: 100, y: 0, width: 100, height: 200 }).map((r) => r.owner),
    ['路灯'],
  )
})

test('选择零件默认定位所属物件，相机和灯光不作为参考目标', () => {
  const objects = [
    { ...a, kind: 'group' },
    { id: 'ear', kind: 'primitive', name: '左耳', parent_id: a.id },
    { ...b, kind: 'light' },
  ]
  assert.deepEqual(targetForScene(objects, 'ear'), a)
  assert.equal(targetForScene(objects, 'b'), undefined)
})

test('选区映射到方块底部中心，支持横竖幅，旧结果不可覆盖新修订', () => {
  for (const [w, h] of [
    [1200, 800],
    [800, 1200],
  ]) {
    const projected = projectStarter({ x: w / 2, y: h / 2, width: 100, height: 150 }, w, h)
    const units = (4.4 * 36) / 50 / 1200
    assert.equal(projected.position[0], 50 * units)
    assert.equal(projected.position[1], 0.9 - 150 * units)
    assert.equal(projected.params.height, 150 * units)
  }
  assert.ok(canAdopt('2', '2', false))
  assert.ok(!canAdopt('2', '3', false))
  assert.ok(!canAdopt('2', '2', true))
})

test('本地桥接按 NB3 原生蒙版格式发送并取回候选，缺少蒙版能力时拒绝请求', async (t) => {
  const key = process.env.RUNNINGHUB_API_KEY
  process.env.RUNNINGHUB_API_KEY = 'test-only'
  const localFetch = globalThis.fetch
  const bridge = createRunningHubDemoBridge({ repoRoot: '.' })
  const server = createServer(async (req, res) => {
    await bridge.handleRequest(req, res, req.url!, req.method!)
  })
  t.after(() => {
    if (key === undefined) delete process.env.RUNNINGHUB_API_KEY
    else process.env.RUNNINGHUB_API_KEY = key
    server.close()
  })
  const bytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4//8/AwAI/AL+l+2QZAAAAABJRU5ErkJggg==',
    'base64',
  )
  const image = 'data:image/png;base64,' + bytes.toString('base64')
  let uploads = 0
  const calls: Record<string, unknown>[] = []
  t.mock.method(globalThis, 'fetch', async (url: string | URL, init: RequestInit) => {
    const path = new URL(url).pathname
    if (path.endsWith('media/upload/binary'))
      return Response.json({ data: { download_url: 'https://mock.runninghub.ai/' + ++uploads } })
    if (path.endsWith('/nano-banana-3/edit')) {
      calls.push(JSON.parse(String(init.body)))
      return Response.json({ status: 'SUCCESS', results: [{ url: 'https://mock.runninghub.ai/result' }] })
    }
    if (path === '/result') return new Response(bytes)
    throw new Error('unexpected request')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const addr = server.address()
  assert.ok(addr && typeof addr !== 'string')
  const root = 'http://127.0.0.1:' + addr.port + '/__cg-demo/nb3'
  const submit = (modelId: string, extra = {}) =>
    localFetch(root + '/jobs', {
      method: 'POST',
      body: JSON.stringify({
        modelId,
        prompt: '修复碎发',
        baseImageDataUrl: image,
        maskImageDataUrl: image,
        references: [],
        count: 1,
        ...extra,
      }),
    })
  assert.equal((await submit('nano-banana-pro')).status, 400)
  assert.equal(uploads, 0)
  const created = await submit('nano-banana-3')
  assert.equal(created.status, 202)
  const { jobId } = await created.json()
  const result = await (await localFetch(root + '/jobs/' + jobId)).json()
  assert.equal(result.status, 'done')
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0]!.imageUrls, ['https://mock.runninghub.ai/1'])
  assert.equal(calls[0]!.maskUrl, 'https://mock.runninghub.ai/2')
  assert.match(String(calls[0]!.prompt), /修复碎发/)
  const photo = await localFetch('http://127.0.0.1:' + addr.port + result.candidates[0].imageUrl)
  assert.deepEqual(Buffer.from(await photo.arrayBuffer()), bytes)
  const guide = {
    localCropHint: true,
    overview: { dataUrl: image, bounds: [8.5, 10, 68, 90] },
    structure3D: { clayDataUrl: image, depthDataUrl: image, lightingDataUrl: image, strictLock: true },
    references: [{ name: '道具 A', intent: '三视图', dataUrl: image }],
  }
  assert.equal((await submit('nano-banana-3', { ...guide, localCropHint: false })).status, 400)
  assert.equal(uploads, 2)
  const shot = await submit('nano-banana-3', guide)
  assert.equal(shot.status, 202)
  const snap = await (await localFetch(root + '/jobs/' + (await shot.json()).jobId)).json()
  assert.equal(snap.status, 'done')
  assert.equal(calls.length, 2)
  assert.equal((calls[1]!.imageUrls as string[]).length, 6)
  assert.equal(calls[1]!.maskUrl, 'https://mock.runninghub.ai/9')
  assert.match(String(calls[1]!.prompt), /Image 2 — 全图参考.*8.5%.*68%.*只输出与图 1 对齐的裁片/)
  assert.match(String(calls[1]!.prompt), /Image 5 — 场景光影参考/)
  assert.match(String(calls[1]!.prompt), /Image 6 — 参考图 道具 A.*三视图/)
})

test('演示图像任务列表在初始和切换后的文档都返回完整 JSON，释放连接供 NB3 轮询', async (t) => {
  const server = await createViteServer({
    configFile: false,
    plugins: [cgCompositeDemoApi()],
    server: { host: '127.0.0.1', port: 0, watch: null, hmr: false },
    optimizeDeps: { noDiscovery: true },
  })
  t.after(() => server.close())
  await server.listen()
  const origin = server.resolvedUrls?.local[0]
  assert.ok(origin)
  const check = async (id: string) => {
    const url = new URL('/api/v1/creative/documents/' + id + '/image-jobs', origin)
    const response = await fetch(url, { signal: AbortSignal.timeout(5000) })
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type') ?? '', /^application\/json\b/)
    assert.deepEqual(await response.json(), { jobs: [] })
  }
  await check(DEMO_DOC_ID)
  const plate = await fetch(new URL('/__cg-demo/load-plate', origin), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'tutorial' }),
    signal: AbortSignal.timeout(5000),
  })
  assert.equal(plate.status, 200)
  const { docId } = await plate.json()
  assert.notEqual(docId, DEMO_DOC_ID)
  await check(docId)
})
