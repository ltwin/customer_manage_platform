import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assistantProxy } from '../src/cg-composite-demo/agent/devServer.ts'
import { modelEnvironment } from '../src/cg-composite-demo/agent/modelEnvironment.ts'
import { Vision } from '../src/cg-composite-demo/agent/vision.ts'
import { describeLinks, linkedScope } from '../src/cg-composite-demo/agent/links.ts'
import type { PreviousPass } from '../src/cg-composite-demo/composition/delivery.ts'
import { EditorHost, type Call, type Kit } from '../src/cg-composite-demo/agent/host.ts'

test('助手只接收模型目录点名的凭据和额度，保留环境变量覆盖与自定义目录', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cg-config-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeFile(
    join(dir, '.env'),
    [
      'DEEPSEEK_API_KEY=local',
      'export AICODEWITH_API_KEY="test # quoted"',
      'FOUR_ROUTER_API_KEY=router',
      'KRILL_AI_API_KEY=krill',
      'STUDIO_MODEL_KEY=test-connection',
      'CREATIVE_LLM_CATALOG=cfg/models.json',
      'CREATIVE_LLM_MONTHLY_LIMIT_MICROS=15000000',
      'DATABASE_URL=private',
      'RUNNINGHUB_API_KEY=unrelated',
    ].join('\n'),
  )
  const catalog = join(dir, 'cfg', 'models.json')
  const keys = await modelEnvironment(
    dir,
    async (options) => {
      assert.deepEqual(options, {
        CREATIVE_LLM_CATALOG: catalog,
        CREATIVE_LLM_MONTHLY_LIMIT_MICROS: '15000000',
        CREATIVE_LLM_MONTHLY_TOKEN_LIMIT: '420000',
      })
      return [
        'AICODEWITH_API_KEY',
        'DEEPSEEK_API_KEY',
        'KRILL_AI_API_KEY',
        'FOUR_ROUTER_API_KEY',
        'STUDIO_MODEL_KEY',
        'ABSENT',
      ]
    },
    {
      DEEPSEEK_API_KEY: ' override ',
      KRILL_AI_API_KEY: '',
      CREATIVE_LLM_MONTHLY_TOKEN_LIMIT: '420000',
      OTHER_SECRET: 'private',
    },
  )
  assert.deepEqual(keys, {
    CREATIVE_LLM_CATALOG: catalog,
    CREATIVE_LLM_MONTHLY_LIMIT_MICROS: '15000000',
    CREATIVE_LLM_MONTHLY_TOKEN_LIMIT: '420000',
    DEEPSEEK_API_KEY: 'override',
    AICODEWITH_API_KEY: 'test # quoted',
    FOUR_ROUTER_API_KEY: 'router',
    STUDIO_MODEL_KEY: 'test-connection',
  })
  assert.deepEqual(await modelEnvironment(join(dir, 'no-env'), async () => ['KRILL_AI_API_KEY'], {}), {})
  await assert.rejects(
    modelEnvironment(
      dir,
      async () => {
        throw Error('secret in configuration')
      },
      {},
    ),
    (e) => e instanceof Error && e.message.includes('CREATIVE_LLM_CATALOG') && !e.message.includes('secret'),
  )
})

test('助手只接受明确的关联更新范围，错号或混用参数不会退回批量更新', () => {
  const host = new EditorHost()
  const layer: PreviousPass = {
    id: 'original',
    key: 'cast:group',
    name: '投影',
    channelId: 'group',
    grouped: true,
    hidden: 'group',
    shadow: true,
    edited: false,
    locked: false,
    mode: 'live',
    pending: ['接影与光照'],
  }
  const rows = [layer, { ...layer, id: 'protected', locked: true }]
  const status = describeLinks(host, rows)
  const target = status.sceneLinks[0].layer
  assert.equal(status.sceneLinks[0].hiddenBy, 'group')
  assert.equal(status.sceneLinks[0].channel, host.id('g', 'group'))
  assert.equal(status.sceneLinks[1].update, 'blocked')
  assert.equal(status.sceneUpdates.ready, 0)
  assert.equal(status.sceneUpdates.all, 1)
  const select = (options: Record<string, unknown>) =>
    linkedScope(host, rows, { passes: 'linked', ...options })
  assert.equal(select({}), 'visible')
  assert.equal(select({ include_hidden: false }), 'visible')
  assert.equal(select({ include_hidden: true }), 'all')
  assert.deepEqual(select({ target }), { layer: layer.id })
  assert.throws(() => select({ target, include_hidden: true }), /单层更新/)
  assert.throws(() => select({ target: 'unknown' }), /关联图层/)
  assert.throws(() => select({ include_hidden: 'false' }), /开关/)
  assert.throws(() => select({ split: 'light' }), /不支持/)
})

function workspace() {
  const host = new EditorHost()
  const stopped = new AbortController()
  let writes = 0,
    confirms = 0
  const publish = () => {
    const kit: Kit = {
      version: crypto.randomUUID(),
      ready: () => true,
      scope: () => '画布',
      label: '画布',
      describe: () => ({ selected: 'i1' }),
      picture: async () => {
        throw Error('未授权预览')
      },
      execute: async (_name, _a, s) => {
        await s.beforeWrite()
        writes++
        publish()
        return { changed: true }
      },
    }
    host.publish('2d', kit)
  }
  publish()
  host.ask = async () => {
    confirms++
    return '执行这一步'
  }
  const submit = (tool: string, replace: Partial<Call> = {}, pending = true) => {
    const call: Call = {
      id: crypto.randomUUID(),
      run: 'run1',
      step: crypto.randomUUID(),
      batch: 'model1',
      tool,
      args: tool === 'read_workspace' ? {} : { version: host.version, target: 'i1', opacity: 0.25 },
      ...replace,
    }
    return host.execute(call, stopped.signal, () => Promise.resolve(pending))
  }
  return { host, submit, publish, writes: () => writes, confirms: () => confirms }
}

test('同步工具菜单不授予编辑权限，2D 下拒绝 3D 合成预览且不会擅自扩大分享范围', async () => {
  const { submit, confirms, writes } = workspace()
  const context = await submit('__cg_context', { args: { available: [] } })
  assert.ok('result' in context)
  assert.deepEqual(context.result.sources, ['canvas'])
  assert.ok('error' in (await submit('edit_layer')))
  const view = (source: string, target?: string) =>
    submit('view_artwork', { args: { source, target, reason: '检查特效落点' } })
  const result = await view('composite')
  assert.ok('error' in result && result.error.includes('canvas') && result.error.includes('switch_view'))
  const wide = await view('canvas', 'i1')
  assert.ok('error' in wide && wide.error.includes('target'))
  assert.equal(writes(), 0)
  assert.equal(confirms(), 0)
})

test('按需附图，暂时不可读不丢观察，改稿不撤权，关闭和结束任务切断后续使用', () => {
  const vision = new Vision()
  const removed: string[] = []
  vision.forget = (ids) => removed.push(...ids)
  const frame = {
    run: 'a',
    source: 'subject',
    target: 'o1',
    stamp: 'v1',
    version: 'v1',
    label: '主体',
    pixels: 'one',
    preview: 'one',
    id: '1',
    step: 's1',
  }
  const original = () => 'v1'
  vision.queue(frame)
  assert.deepEqual(vision.forTurn('other', ['1'], original), [])
  assert.deepEqual(vision.forTurn('a', ['1'], original), ['1'])
  assert.deepEqual(vision.forTurn('a', ['1'], original), [])
  assert.equal(vision.describe('a', original, '左上侧光')[0].state, 'current')
  assert.equal(vision.describe('a', () => undefined)[0].state, 'unavailable')
  assert.equal(vision.describe('a', original)[0].observation, '左上侧光')
  assert.equal(vision.describe('a', () => 'v2')[0].state, 'changed')
  assert.equal(vision.last('a', frame)?.pixels, 'one')
  assert.equal(vision.last('a', { ...frame, target: 'o2' }), undefined)
  assert.equal(vision.last('other', frame), undefined)
  vision.queue({ ...frame, id: '2', step: 's2' })
  assert.deepEqual(
    vision.forTurn('a', ['2'], () => 'v2'),
    [],
  )
  assert.equal(vision.getEnabled(), true)
  vision.finish((run) => run === 'a')
  assert.equal(vision.last('a', frame), undefined)
  assert.equal(vision.receipt('s1')?.preview, 'one')
  const recheck = vision.guard()
  vision.queue({ ...frame, run: 'b', id: '3', step: 's3' })
  assert.deepEqual(vision.forTurn('b', ['3'], original), ['3'])
  vision.setEnabled(false)
  assert.equal(vision.receipt('s1'), undefined)
  assert.deepEqual(removed, ['3'])
  assert.throws(() => vision.guard(), /关闭/)
  vision.setEnabled(true)
  assert.throws(recheck, /改变/)
  assert.equal(vision.last('b', frame), undefined)
})

test('看图开关独立于编辑权限，草稿和只读操作不会绕开关闭状态', async () => {
  const { host, submit, writes, confirms } = workspace()
  host.vision.setEnabled(false)
  for (const mode of ['ask', 'read', 'auto'] as const) {
    host.setMode(mode)
    const context = host.context('run1')
    assert.ok('result' in context)
    assert.deepEqual(context.result.sources, [])
    const result = await submit('view_artwork', { args: { source: 'canvas', reason: '检查画面' } })
    assert.ok('error' in result && result.error.includes('视觉访问已关闭'))
  }
  assert.equal(writes(), 0)
  assert.equal(confirms(), 0)
})

test('本地回看记录最多保留八张，不跨任务复用像素', () => {
  const vision = new Vision()
  for (let i = 1; i <= 10; i++) {
    const id = String(i)
    vision.queue({
      run: 'a',
      source: 'canvas',
      stamp: id,
      version: id,
      label: '画布',
      pixels: id,
      preview: id,
      id,
      step: id,
    })
    vision.forTurn('a', [id], () => id)
  }
  assert.equal(vision.receipt('2'), undefined)
  assert.ok(vision.receipt('3'))
  assert.equal(vision.describe('a', () => '10').length, 8)
  assert.deepEqual(
    vision.describe('b', () => '10'),
    [],
  )
})

test('助手读到本轮版本后才可写，重复交付相同步骤复用回执', async () => {
  const { host, submit, writes, confirms } = workspace()
  assert.ok('error' in (await submit('edit_layer')))
  await submit('read_workspace')
  assert.ok('error' in (await submit('raw_mutation')))
  assert.ok('error' in (await submit('edit_layer', { run: 'run2' })))
  assert.ok('error' in (await submit('edit_layer', {}, false)))
  assert.equal(writes(), 0)
  host.setMode('read')
  assert.ok('error' in (await submit('edit_layer')))
  host.setMode('ask')
  const before = confirms()
  const first = await submit('edit_layer', { step: 'same' })
  assert.ok('result' in first)
  assert.deepEqual(await submit('edit_layer', { step: 'same' }), first)
  assert.equal(writes(), 1)
  assert.equal(confirms(), before + 1)
})

test('同一轮允许已授权的连续调用；队列中插入手工改动则失效，其他轮不得沿用', async () => {
  const { host, submit, writes, publish } = workspace()
  await submit('read_workspace')
  const args = { version: host.version }
  host.ask = async () => '本轮允许本机编辑'
  assert.ok('result' in (await submit('edit_layer', { args })))
  host.ask = async () => {
    throw Error('不应重复请求授权')
  }
  assert.ok('result' in (await submit('edit_layer', { args })))
  assert.ok('error' in (await submit('edit_layer', { args, batch: 'model2' })))
  publish()
  assert.ok('error' in (await submit('edit_layer', { args })))
  assert.equal(writes(), 2)
})

test('手动接管、停止和跳过都不会落笔或触发备用生成', async () => {
  const { host, submit, writes, publish } = workspace()
  await submit('read_workspace')
  host.ask = async () => {
    publish()
    return '执行这一步'
  }
  const refusal = await submit('edit_layer')
  assert.ok('error' in refusal && refusal.error.includes('已改变'))
  await submit('read_workspace')
  host.ask = async () => {
    host.setMode('read')
    return '执行这一步'
  }
  assert.ok('error' in (await submit('edit_layer')))
  host.setMode('ask')
  host.ask = async () => ''
  const first = await submit('edit_layer')
  host.ask = async () => {
    throw Error('同一请求已跳过')
  }
  const next = await submit('edit_layer')
  host.setMode('auto')
  const afterGrant = await submit('edit_layer')
  for (const r of [first, next, afterGrant]) assert.ok('result' in r && r.result.status === 'skipped')
  assert.equal(writes(), 0)
})

test('桥接只允许本机同源、当前文档与已打开的助手，拒绝前不会启动数据库', async (t) => {
  let connects = 0
  const proxy = assistantProxy(
    async () => {
      connects++
      throw Error('unexpected')
    },
    () => 'doc',
  )
  const server = createServer(async (req, res) => {
    const handled = await proxy(req, res, req.url!)
    if (!handled) res.end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
  })
  const addr = server.address()
  assert.ok(addr && typeof addr !== 'string')
  const root = 'http://127.0.0.1:' + addr.port
  const send = (path: string, patch: Record<string, string>) =>
    fetch(root + '/__cg-demo/assistant/' + path, {
      method: 'POST',
      headers: {
        origin: root,
        'x-cg-document': 'doc',
        'x-cg-session': crypto.randomUUID(),
        'Content-Type': 'application/json',
        ...patch,
      },
      body: '{}',
    })
  assert.equal((await send('session', { origin: 'https://other.invalid' })).status, 403)
  assert.equal((await send('session', { 'x-cg-document': 'stale' })).status, 409)
  assert.equal((await send('session', { 'Content-Type': 'text/plain' })).status, 400)
  assert.equal((await send('creative/conversations/123/runs', {})).status, 410)
  assert.equal((await send('creative/assets', {})).status, 404)
  assert.equal(connects, 0)
})

test('切换作品后只允许旧会话关闭，不可重用旧标识或关闭新作品', async (t) => {
  let doc = 'first'
  const dir = await mkdtemp(join(tmpdir(), 'cg-check-'))
  const sock = join(dir, 'test')
  t.after(() => rm(dir, { recursive: true, force: true }))
  const received: { url?: string; key?: string }[] = []
  const bridge = createServer((req, res) => {
    const key = req.headers['x-cg-session']
    assert.equal(typeof key, 'string')
    received.push({ url: req.url, key: key as string })
    res.writeHead(204)
    res.end()
  })
  bridge.listen(sock)
  await once(bridge, 'listening')
  t.after(() => {
    bridge.close()
  })
  const handle = assistantProxy(
    async () => sock,
    () => doc,
  )
  const server = createServer((req, res) => void handle(req, res, req.url!))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
  })
  const addr = server.address()
  assert.ok(addr && typeof addr !== 'string')
  const origin = 'http://127.0.0.1:' + addr.port
  const token = crypto.randomUUID()
  const post = async (name: string, action: string) =>
    (
      await fetch(origin + '/__cg-demo/assistant/' + action, {
        method: 'POST',
        headers: { origin, 'Content-Type': 'application/json', 'X-CG-Session': token, 'X-CG-Document': name },
        body: '{}',
      })
    ).status
  assert.equal(await post('first', 'session'), 204)
  doc = 'second'
  assert.equal(await post('second', 'session'), 204)
  assert.equal(await post('first', 'reply'), 409)
  assert.equal(await post('first', 'close'), 204)
  assert.equal(await post('first', 'close'), 410)
  assert.equal(await post('second', 'reply'), 204)
  assert.equal(await post('second', 'close'), 204)
  assert.equal(await post('second', 'reply'), 410)
  assert.notEqual(received[0].key, token)
  assert.notEqual(received[0].key, received[1].key)
  assert.equal(received[0].key, received[2].key)
  assert.equal(received[1].key, received[3].key)
  assert.equal(received.length, 5)
})
