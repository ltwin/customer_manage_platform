import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { once } from 'node:events'
import { PlaneGeometry } from 'three'
import {
  silhouette,
  fitVolume,
  fieldNormals,
  reliefField,
} from '../src/cg-composite-demo/composition/subject/field.ts'
import { buildVolume } from '../src/cg-composite-demo/composition/subject/volume.ts'
import {
  mapTransform,
  checkNormal,
  reviseSubject,
} from '../src/cg-composite-demo/composition/subject/normal.ts'
import {
  createComposition,
  asElement,
  shadowSet,
  duplicateEntries,
  type Entry,
  type ElementImage,
} from '../src/cg-composite-demo/composition/document.ts'
import { runTools, type Scope } from '../src/cg-composite-demo/composition/subject/tools.ts'
import { verifyTools, type Tool } from '../src/cg-composite-demo/composition/subject/contract.ts'
import { createRunningHubDemoBridge } from '../src/cg-composite-demo/runninghubLiveBridge.ts'
import type { SceneObject } from '../src/creative-scene/api.ts'

function mask(w = 48, h = 80, hole = false) {
  const rgba = new Uint8ClampedArray(4 * w * h)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (hole && x > w * 0.22 && x < w * 0.78 && y > h * 0.21 && y < h * 0.62) continue
      rgba[(w * y + x) * 4 + 3] = 255
    }
  return silhouette(rgba, w, h)
}
function entry(): Entry {
  const pixels = {} as HTMLCanvasElement
  const image: ElementImage = {
    pixels,
    source: { pixels, id: 'x', title: '道具' },
    bounds: { x: 50, y: 50, width: 600, height: 900 },
  }
  return { flags: { ...asElement }, image, role: 'element', subject: { shape: fitVolume(mask()) } }
}
test('闭合的投影网格保留内孔，边界两面共用，不需要人物骨架', () => {
  const ring = mask(48, 80, true)
  const card = new PlaneGeometry(0.6, 1, 24, 24).translate(0, 0.5, 0)
  const shape = fitVolume(ring)
  const mesh = buildVolume(ring, shape, card)
  const box = mesh.boundingBox!
  assert.ok(box.min.z < -0.04 && box.max.z > 0.04)
  assert.equal(box.min.y, 0)
  const attr = mesh.getAttribute('position')
  for (let i = 0; i < attr.count; i++)
    assert.ok(Math.abs(attr.getX(i)) > 0.13 || Math.abs(attr.getY(i) - 0.58) > 0.17)
  const lines = new Map<string, number>()
  const indices = mesh.index!.array
  for (let i = 0; i < indices.length; i += 3)
    for (let k = 0; k < 3; k++) {
      const a = indices[i + k],
        b = indices[i + ((k + 1) % 3)]
      const key = Math.min(a, b) + '-' + Math.max(a, b)
      lines.set(key, (lines.get(key) ?? 0) + (a < b ? 1 : -1))
    }
  assert.ok([...lines.values()].every((n) => n === 0))
  assert.throws(() => silhouette(new Uint8ClampedArray(16), 2, 2), /轮廓/)
  card.dispose()
  mesh.dispose()
})
test('自动厚度随内接体积变化，局部厚度和深度独立，不影响控制区外像素', () => {
  const full = mask(),
    frame = mask(48, 80, true)
  assert.ok(fitVolume(full).depth > fitVolume(frame).depth)
  const baseline = fitVolume(full)
  const a = reliefField(full, baseline)
  const b = reliefField(full, {
    ...baseline,
    pins: [{ x: 0.5, y: 0.5, radius: 0.2, depth: 1.4, shift: -0.3 }],
  })
  const i = 40 * 48 + 24
  assert.ok(b.front[i] - b.back[i] > a.front[i] - a.back[i])
  assert.ok(b.front[i] + b.back[i] < -0.2)
  assert.equal(b.front[10], a.front[10])
  const normals = fieldNormals(full, baseline)
  assert.ok(normals[(40 * 48 + 3) * 4] < 110 && normals[(40 * 48 + 45) * 4] > 146)
  assert.ok(normals[(2 * 48 + 24) * 4 + 1] > 155 && normals[(77 * 48 + 24) * 4 + 1] < 100)
})
test('法线是原始 RGB 数据，新裁边保持来源坐标，替换素材不会继承旧法线与局部保护', () => {
  const valid = new Uint8ClampedArray([128, 128, 255, 255, 0, 128, 128, 255])
  assert.equal(checkNormal(valid, valid).plausible, 1)
  assert.throws(() => checkNormal(new Uint8ClampedArray([40, 40, 40, 255]), valid.slice(0, 4)), /RGB/)
  const old = entry(),
    image = old.image!
  const bounds = { x: 110, y: 230, width: 300, height: 450 }
  old.subject = {
    normal: 'map',
    map: { kind: 'nb3', sourceId: image.source.id, pixels: image.pixels, bounds: image.bounds, label: 'map' },
    exclude: [{ radius: 0.05, erase: false, points: [{ x: 0.2, y: 0.3 }] }],
  }
  const cropped = reviseSubject(old, { ...image, bounds })
  assert.equal(cropped.subject?.map, old.subject.map)
  assert.ok(Math.abs(cropped.subject!.exclude![0].points[0].x - 0.2) < 1e-6)
  assert.ok(Math.abs(cropped.subject!.exclude![0].points[0].y - 0.2) < 1e-6)
  const t = mapTransform(bounds, image.bounds)
  assert.ok(t.every((x, i) => Math.abs(x - [0.1, 0.3, 0.5, 0.5][i]) < 1e-6))
  const replaced = reviseSubject(cropped, { ...image, source: { ...image.source, id: 'y' } })
  assert.equal(replaced.subject?.map, undefined)
  assert.equal(replaced.subject?.exclude, undefined)
  assert.equal(replaced.subject?.normal, 'flat')
})
test('Agent 工具仅在指定主体上执行，逐灯控制，拒绝过期或越权的整批计划', () => {
  const doc = createComposition()
  doc.entries = { a: entry(), b: entry() }
  const scope: Scope = {
    subjects: [{ id: 'a', alias: 's1', name: '物品', entry: doc.entries.a }],
    lights: [{ id: 'key', alias: 'l1', name: '主光' }],
    receivers: [{ id: 'floor', alias: 'r1', name: '原地面' }],
  }
  const calls: Tool[] = [
    {
      name: 'fit_volume',
      args: {
        subject: 's1',
        depth: 0.34,
        roundness: 0.4,
        pins: [{ x: 0.5, y: 0.1, radius: 0.1, depth: 0.7, shift: 0.1 }],
      },
    },
    { name: 'set_shadow', args: { subject: 's1', mode: 'off' } },
    { name: 'set_receiver', args: { subject: 's1', receiver: 'r1', cast: false } },
    { name: 'set_normals', args: { subject: 's1', source: 'silhouette', relief: 0.9 } },
    { name: 'set_light', args: { subject: 's1', light: 'l1', lit: true, weight: 0.64 } },
    { name: 'set_gain', args: { subject: 's1', gain: 0.7 } },
    { name: 'prepare_nb3_normal', args: { subject: 's1' } },
  ]
  const out = runTools(doc, scope, calls, () => false)
  assert.deepEqual(out.requests, ['a'])
  const next = out.document.entries.a
  assert.equal(next.subject?.shape?.depth, 0.34)
  assert.equal(next.subject?.shape?.pins.length, 1)
  assert.equal(next.flags.cast, false)
  assert.deepEqual(next.subject?.skipReceivers, ['floor'])
  assert.equal(next.subject?.normal, 'silhouette')
  assert.equal(next.litBy?.key, true)
  assert.equal(next.subject?.weights?.key, 0.64)
  assert.equal(next.subject?.gain, 0.7)
  assert.equal(out.document.entries.b, doc.entries.b)
  assert.equal(doc.entries.a.flags.cast, true)
  assert.throws(() => runTools(out.document, scope, calls, () => false), /新修改/)
  assert.throws(() => runTools(doc, scope, calls, () => true), /锁定/)
  assert.throws(
    () =>
      runTools(
        doc,
        scope,
        [...calls, { name: 'set_gain', args: { subject: 's2', gain: 0.27 } }],
        () => false,
      ),
    /越界/,
  )
  for (const args of [{ depth: NaN }, { depth: 3 }, { depth: '1' }, { raw: true }, { pins: [{ x: 0.2 }] }]) {
    assert.throws(() => verifyTools([{ name: 'fit_volume', args: { subject: 's1', ...args } }], ['s1'], []))
  }
  const dup = duplicateEntries(
    out.document,
    new Map([
      ['a', 'b2'],
      ['key', 'light2'],
    ]),
  )
  assert.equal(dup.entries.b2.subject?.weights?.light2, 0.64)
  assert.equal(next.subject?.weights?.light2, undefined)
})
test('手工代理和自动代理对同一盏灯只投一次，主体开关能关闭全部替身', () => {
  const a = entry(),
    b = { ...entry(), proxyFor: 'a' }
  const surfaces = [
    { object: { id: 'a' } as SceneObject, entry: a },
    { object: { id: 'b' } as SceneObject, entry: b },
  ]
  const ids = () => [...shadowSet(surfaces, 'key')]
  assert.deepEqual(ids(), ['b'])
  a.subject!.proxyMode = 'volume'
  assert.deepEqual(ids(), ['a'])
  a.subject!.proxyMode = 'linked'
  a.castsFor = { key: false }
  assert.deepEqual(ids(), [])
  a.castsFor = undefined
  a.flags.cast = false
  assert.deepEqual(ids(), [])
})

test('组合代理沿用同一投影总开关，拒绝未注册方法和自定义字段', () => {
  const tools = verifyTools([{ name: 'set_shadow', args: { subject: 's1', mode: 'linked' } }], ['s1'], [])
  assert.equal(tools[0].name, 'set_shadow')
  assert.throws(() => verifyTools([{ name: 'raw_mutation', args: { subject: 's1' } }], ['s1'], []))
  assert.throws(() =>
    verifyTools([{ name: 'fit_volume', args: { subject: 's1', depth: 0.3, lighting: 1 } }], ['s1'], []),
  )
})

async function local(
  t: test.TestContext,
  handler: (req: IncomingMessage, res: ServerResponse) => Promise<boolean>,
  env: string,
) {
  const key = process.env[env]
  process.env[env] = 'local-test'
  const server = createServer(async (req, res) => {
    await handler(req, res)
  })
  t.after(() => {
    if (key === undefined) delete process.env[env]
    else process.env[env] = key
    server.close()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const addr = server.address()
  assert.ok(addr && typeof addr !== 'string')
  return 'http://127.0.0.1:' + addr.port
}
test('NB3 数据通道隔离了普通修图提示，拒绝多图和额外参考，重复请求只提交一次', async (t) => {
  const bridge = createRunningHubDemoBridge({ repoRoot: '.' })
  const root = await local(
    t,
    (req, res) => bridge.handleRequest(req, res, req.url!, req.method!),
    'RUNNINGHUB_API_KEY',
  )
  const http = globalThis.fetch
  const image =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4//8/AwAI/AL+l+2QZAAAAABJRU5ErkJggg=='
  let uploaded = 0,
    generated = 0
  t.mock.method(globalThis, 'fetch', async (url: string, opts: RequestInit) => {
    const path = new URL(url).pathname
    if (path.endsWith('media/upload/binary'))
      return Response.json({ data: { download_url: 'https://mock.runninghub.ai/' + ++uploaded } })
    if (path.endsWith('/nano-banana-3/edit')) {
      generated++
      const payload = JSON.parse(String(opts.body))
      assert.equal(payload.maskUrl, 'https://mock.runninghub.ai/2')
      assert.deepEqual(payload.imageUrls, ['https://mock.runninghub.ai/1'])
      assert.equal(payload.thinkingLevel, 'minimal')
      assert.equal(payload.resolution, '1K')
      assert.match(payload.systemPrompt, /camera-space normal map/)
      assert.doesNotMatch(payload.prompt, /自由修图/)
      return Response.json({ status: 'SUCCESS', results: [{ url: 'https://mock.runninghub.ai/result' }] })
    }
    if (path === '/result') return new Response(Buffer.from(image.split(',')[1], 'base64'))
    throw Error('unexpected')
  })
  const url = root + '/__cg-demo/nb3/jobs'
  const send = (patch: object) =>
    http(url, {
      method: 'POST',
      headers: { origin: root, 'content-type': 'application/json' },
      body: JSON.stringify({
        modelId: 'nano-banana-3',
        purpose: 'subject-normal',
        requestId: 'a'.repeat(36),
        confirm: true,
        prompt: '自由修图',
        resolution: '1k',
        count: 1,
        baseImageDataUrl: image,
        maskImageDataUrl: image,
        aspectRatio: '1:1',
        ...patch,
      }),
    })
  assert.equal((await send({ confirm: false })).status, 403)
  assert.equal((await send({ count: 2 })).status, 400)
  assert.equal((await send({ references: [{}] })).status, 400)
  const { jobId } = await (await send({})).json()
  assert.ok(jobId)
  assert.equal((await (await send({})).json()).jobId, jobId)
  const result = await (await http(url + '/' + jobId)).json()
  assert.equal(result.status, 'done')
  assert.equal(uploaded, 2)
  assert.equal(generated, 1)
})
test('NB3 建模补图只上传一次当前 PNG，固定四视图指令，重发同号不重复计费', async (t) => {
  const bridge = createRunningHubDemoBridge({ repoRoot: '.' })
  const root = await local(
    t,
    (req, res) => bridge.handleRequest(req, res, req.url!, req.method!),
    'RUNNINGHUB_API_KEY',
  )
  const http = globalThis.fetch
  const png =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4//8/AwAI/AL+l+2QZAAAAABJRU5ErkJggg=='
  const calls: string[] = []
  const prompts: { prompt: string; imageUrls: string[] }[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname
    calls.push(path)
    if (path.endsWith('media/upload/binary'))
      return Response.json({ data: { download_url: 'https://mock.runninghub.ai/cutout' } })
    if (path.endsWith('/nano-banana-3/edit')) {
      const input = JSON.parse(String(init.body))
      assert.equal(input.resolution, '2K')
      assert.equal(input.aspectRatio, '1:1')
      prompts.push(input)
      if (prompts.length === 1) assert.deepEqual(input.imageUrls, ['https://mock.runninghub.ai/cutout'])
      assert.equal(input.maskUrl, undefined)
      assert.match(input.prompt, /Top left front.*bottom right right profile/)
      assert.doesNotMatch(input.prompt, /不应转发/)
      return Response.json({ status: 'SUCCESS', results: [{ url: 'https://mock.runninghub.ai/result' }] })
    }
    if (path === '/result') return new Response(Buffer.from(png.split(',')[1], 'base64'))
    throw Error('unexpected route')
  })
  const url = root + '/__cg-demo/nb3/jobs'
  const send = (extra: object) =>
    http(url, {
      method: 'POST',
      headers: { origin: root, 'content-type': 'application/json' },
      body: JSON.stringify({
        confirm: true,
        requestId: 'b'.repeat(36),
        purpose: 'proxy-views',
        modelId: 'nano-banana-3',
        resolution: '2k',
        aspectRatio: '1:1',
        count: 1,
        baseImageDataUrl: png,
        prompt: '不应转发',
        ...extra,
      }),
    })
  assert.equal((await send({ confirm: false })).status, 403)
  for (const change of [
    { references: [{}] },
    { maskImageDataUrl: png },
    { viewNotes: '长'.repeat(601) },
    { viewGuides: { angle: png } },
    { viewGuides: { left: 42 } },
    { resolution: '1k' },
    { count: 2 },
    { modelId: 'nano-banana-pro' },
  ])
    assert.equal((await send(change)).status, 400)
  assert.equal(calls.length, 0)
  const { jobId } = await (await send({})).json()
  assert.ok(jobId)
  assert.equal((await (await send({})).json()).jobId, jobId)
  const reply = await (await http(url + '/' + jobId)).json()
  assert.equal(reply.status, 'done')
  assert.equal(calls.length, 3)
  assert.equal(reply.candidates.length, 1)
  const guided = {
    requestId: 'c'.repeat(36),
    viewNotes: '不补桌面，保留右侧把手',
    viewGuides: { left: png, back: png },
  }
  const result = await (await send(guided)).json()
  assert.ok(result.jobId)
  const receipt = await (await http(url + '/' + result.jobId)).json()
  assert.equal(receipt.status, 'done')
  assert.equal(prompts[1].imageUrls.length, 3)
  assert.match(prompts[1].prompt, /Image 2 shows a left.*Image 3 shows a back.*保留右侧把手/)
  assert.equal((await (await send(guided)).json()).jobId, result.jobId)
  assert.equal(prompts.length, 2)
})
