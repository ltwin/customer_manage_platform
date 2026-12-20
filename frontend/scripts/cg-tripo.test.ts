import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { createTripoBridge } from '../src/cg-composite-demo/tripoBridge.ts'

const png =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const body = () => ({
  confirm: true,
  requestId: randomUUID(),
  step: 'single',
  faces: 100000,
  images: { front: png },
})
async function open(t: TestContext, mock: typeof fetch) {
  const saved = process.env.TRIPO_API_KEY
  process.env.TRIPO_API_KEY = 'fake-secret'
  const handle = createTripoBridge('/unused', mock)
  const server = createServer(async (req, res) => {
    if (!(await handle(req, res, req.url!, req.method!))) res.end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    if (saved === undefined) delete process.env.TRIPO_API_KEY
    else process.env.TRIPO_API_KEY = saved
  })
  const addr = server.address()
  assert.ok(addr && typeof addr === 'object')
  const origin = 'http://127.0.0.1:' + addr.port
  const base = origin + '/__cg-demo/tripo'
  const send = (request: object, from = origin) =>
    fetch(base + '/jobs', {
      method: 'POST',
      headers: { origin: from, 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    })
  const get = (id: string) => fetch(base + '/jobs/' + id)
  const recover = (taskId: string) =>
    fetch(base + '/recover', {
      method: 'POST',
      headers: { origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ taskId }),
    })
  return { send, get, recover }
}

test('Tripo 只接受显式本机确认，校验视图、精度和 PNG 后才联网', async (t) => {
  let calls = 0
  const { send } = await open(t, async () => {
    calls++
    throw Error()
  })
  assert.equal((await send(body(), 'http://localhost:8088')).status, 403)
  assert.equal((await send({ ...body(), confirm: false })).status, 403)
  for (const b of [
    { step: 'multi' },
    { step: 'text' },
    { images: { front: png, back: png } },
    { step: 'multi', images: { left: png, right: png } },
    { images: { front: 'https://example.com' } },
    { faces: 100 },
  ]) {
    assert.equal((await send({ ...body(), ...b })).status, 400)
  }
  assert.equal(calls, 0)
})
const ok = (data: object) => Response.json({ code: 0, data })
test('多视图不丢方向，不发提示词和光照，重复请求、查询及下载不重复计费', async (t) => {
  let files = 0,
    charged = 0,
    queried = 0
  const task_id = randomUUID()
  const { send, get } = await open(t, async (input, init) => {
    const uri = new URL(String(input))
    if (uri.hostname === 'cdn.tripo3d.ai') {
      assert.equal(init?.headers, undefined)
      return new Response('glTFtest')
    }
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer fake-secret')
    if (uri.pathname === '/v3/files') {
      assert.ok(init?.body instanceof FormData)
      assert.equal((init.body.get('file') as File).type, 'image/png')
      return ok({ file_token: 'test_upload_token_' + ++files })
    }
    if (uri.pathname === '/v3/generation/multiview-to-model') {
      charged++
      assert.deepEqual(JSON.parse(String(init?.body)), {
        inputs: [
          { front: 'test_upload_token_1' },
          { back: 'test_upload_token_2' },
          { right: 'test_upload_token_3' },
        ],
        model: 'v3.1-20260211',
        texture: false,
        pbr: false,
        face_limit: 100000,
      })
      return ok({ task_id })
    }
    assert.equal(uri.pathname, '/v3/tasks/' + task_id)
    if (!queried++) return ok({ task_id, status: 'running', progress: 41 })
    return ok({
      status: 'success',
      type: 'multiview_to_model',
      task_id,
      credits_consumed: 20,
      output: { model_url: 'https://cdn.tripo3d.ai/a?secret' },
    })
  })
  const b = { ...body(), step: 'multi', images: { right: png, front: png, back: png }, prompt: 'ignore' }
  const replies = await Promise.all([send(b), send(b)])
  for (const r of replies) assert.equal((await r.json()).id, b.requestId)
  assert.equal((await send({ ...b, faces: 350000 })).status, 409)
  assert.equal((await (await get(b.requestId)).json()).progress, 41)
  const ticket = await (await get(b.requestId)).json()
  assert.equal(ticket.status, 'ready')
  assert.equal(ticket.credits, 20)
  assert.doesNotMatch(JSON.stringify(ticket), /secret|https:|test_upload_token_|file_token|model_url/)
  assert.deepEqual(Object.keys(ticket).sort(), [
    'assets',
    'credits',
    'id',
    'message',
    'progress',
    'status',
    'step',
    'taskId',
  ])
  assert.equal(await (await get(b.requestId + '/model')).text(), 'glTFtest')
  assert.equal(charged, 1)
  assert.equal(files, 3)
})
test('补图只传单张，返回四个独立资源，拒绝跨域回源及泄露结果链接', async (t) => {
  const task_id = randomUUID()
  const { send, get } = await open(t, async (input, init) => {
    const path = new URL(String(input)).pathname
    if (path === '/v3/files') return ok({ file_token: 'file-test' })
    if (path === '/v3/generation/image-to-multiview') {
      assert.deepEqual(JSON.parse(String(init?.body)), { input: 'file-test' })
      return ok({ task_id })
    }
    if (path === '/v3/tasks/' + task_id)
      return ok({
        task_id,
        status: 'success',
        credits_consumed: 10,
        output: {
          generate_multiview_image: Object.fromEntries(
            ['front', 'left', 'back', 'right'].map((k) => [
              k + '_view_url',
              k === 'left' ? 'https://127.0.0.1/secret' : 'https://cdn.tripo3d.ai/' + k,
            ]),
          ),
        },
      })
    assert.equal(path, '/back')
    return new Response(Buffer.from(png.slice(22), 'base64'))
  })
  const b = { ...body(), step: 'views' }
  await send(b)
  const ticket = await (await get(b.requestId)).json()
  assert.deepEqual(ticket.assets, ['front', 'left', 'back', 'right'])
  assert.equal((await get(b.requestId + '/left')).status, 502)
  assert.equal((await get(b.requestId + '/back')).headers.get('content-type'), 'image/png')
})
test('单图提交超时不重试，不暴露错误正文，轮询不重提', async (t) => {
  let charged = 0
  const { send, get } = await open(t, async (input, init) => {
    if (String(input).endsWith('/files')) return ok({ file_token: 't' })
    charged++
    assert.equal(String(input), 'https://openapi.tripo3d.ai/v3/generation/image-to-model')
    assert.equal(JSON.parse(String(init?.body)).input, 't')
    throw Error('secret')
  })
  const req = body()
  await send(req)
  await send(req)
  const result = await (await get(req.requestId)).json()
  assert.equal(result.status, 'uncertain')
  assert.doesNotMatch(result.message, /secret/)
  assert.equal(charged, 1)
})
test('任务号找回只读授权范围内的建模结果，过期或其他类型均不取文件', async (t) => {
  const task_id = randomUUID()
  const methods: string[] = []
  let change: object = {}
  const { recover, get } = await open(t, async (path, options) => {
    methods.push(options?.method ?? 'GET')
    assert.equal(String(path), 'https://openapi.tripo3d.ai/v3/tasks/' + task_id)
    return ok({
      task_id,
      type: 'image_to_model',
      status: 'success',
      credits_consumed: 20,
      output: { model_url: 'https://cdn.tripo3d.ai/mock.glb' },
      ...change,
    })
  })
  assert.equal((await recover('bad')).status, 400)
  const r = await (await recover(task_id)).json()
  assert.equal(r.status, 'ready')
  assert.equal(r.step, 'single')
  assert.equal((await (await get(r.id)).json()).taskId, task_id)
  change = { type: 'text_to_model' }
  assert.equal((await recover(task_id)).status, 400)
  change = { files_expired: true, output: undefined }
  assert.equal((await (await recover(task_id)).json()).status, 'failed')
  assert.deepEqual(methods, ['GET', 'GET', 'GET', 'GET'])
})

test('高精与极致面数明确提交 Ultra 几何质量，普通档不产生增强费用', async (t) => {
  const payloads: Record<string, unknown>[] = []
  const { send } = await open(t, async (input, init) => {
    const uri = new URL(String(input))
    if (uri.pathname === '/v3/files') return ok({ file_token: 'uploaded-token' })
    payloads.push(JSON.parse(String(init?.body)))
    return ok({ task_id: randomUUID() })
  })
  for (const faces of [350000, 1000000, 2000000]) {
    const r = await send({
      ...body(),
      faces,
      ...(faces === 2000000 ? { step: 'multi', images: { front: png, back: png } } : {}),
    })
    assert.equal(r.status, 202)
  }
  assert.deepEqual(
    payloads.map((p) => [p.face_limit, p.geometry_quality, p.texture, p.pbr]),
    [
      [350000, undefined, false, false],
      [1000000, 'detailed', false, false],
      [2000000, 'detailed', false, false],
    ],
  )
})
