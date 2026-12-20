// Real editor, Go queue and gateway. Local provider reads every image
// stream and exposes only counts and the outbound tool declarations here.
import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './cg-assistant-host.mjs'

const read = { name: 'read_workspace', args: {} }
const look = { name: 'view_artwork', args: { source: 'canvas', reason: '检查画面中光影位置' } }
const question = { name: 'ask_artist', args: { question: '下一步怎么处理？', options: ['继续检查'] } }
const keys = (frame) => frame.previewSchema?.properties.source.enum ?? []
test('助手回看 · 读取 Skill 后仍有图，改稿、停止与下一任务不继承授权', { timeout: 130000 }, async (t) => {
  let plan = [],
    title = '',
    version = '',
    skill = '',
    layer = '',
    pointer = '',
    nextOffset = 0
  const { page, calls } = await fixture(t, (frame) => {
    skill ||= frame.messages.join(' ').match(/ccsv_[0-9a-f-]+/)?.[0]
    for (const item of frame.messages) {
      try {
        const state = JSON.parse(item)
        if (state.version) version = state.version
        if (state.read_tool === 'read_run_result') pointer = state.item_id
        if (state.next_offset) nextOffset = state.next_offset
        if (state.access && state.view === '2d') layer = state.layers[0]?.id
      } catch {}
    }
    if (!plan.length) return { text: title }
    const next = plan.shift()
    return { calls: [typeof next === 'function' ? next() : next] }
  })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(17000)
  const panel = page.getByRole('complementary', { name: '创作助手' })
  const click = (name) => page.getByRole('button', { name, exact: true }).first().click()
  const editor = panel.getByRole('textbox', { name: '创作问题' })
  const start = async (done, actions) => {
    const offset = calls.length
    title = done
    plan = actions
    await editor.fill('检查当前画面 · ' + done)
    await click('发送')
    return async () => {
      await panel.getByText(done, { exact: true }).waitFor({ timeout: 30000 })
      return calls.slice(offset)
    }
  }
  const write = (name, args) => () => ({ name, args: { version, ...args() } })
  const grant = async () => {
    await panel.getByText('共享2D 画布预览', { exact: true }).waitFor()
    await click('本次任务持续共享')
  }
  await click('空白画布')
  await click('切换助手面板')
  await editor.waitFor()
  await page.getByLabel('助手编辑权限').selectOption('auto')
  const finished = await start('第一张已核对', [
    () => ({ name: 'load_skill', args: { skill_version_id: skill } }),
    read,
    look,
    () => ({ name: 'read_skill_resource', args: { skill_version_id: skill, path: 'references/retouch.md' } }),
    read,
    look,
    write('edit_layer', () => ({ target: layer, opacity: 0.6 })),
    read,
  ])
  await click('同意并发送')
  await grant()
  const first = await finished()
  assert.deepEqual(
    first.map((r) => r.images),
    [0, 0, 0, 1, 1, 1, 1, 0, 0],
  )
  assert.ok(
    first.every(
      (f) =>
        !f.tools.includes('read_run_result') &&
        !f.tools.includes('render_layers') &&
        keys(f).includes('canvas') &&
        !keys(f).includes('composite'),
    ),
  )
  assert.ok(
    !first.some((f) =>
      f.messages.some(
        (m) => m.includes('data:image') || m.includes('preview_id') || m.includes('"success":false'),
      ),
    ),
  )
  assert.ok(first.at(-1).messages.some((m) => m.includes('"expiredPreviews":[{"source":"canvas"}]')))
  await panel.locator('.ca-sharing').waitFor({ state: 'hidden' })

  const release = await start('已撤回共享', [read, look, question, read])
  await grant()
  await panel.getByText('下一步怎么处理？', { exact: true }).first().waitFor()
  await click('停止共享')
  await click('继续检查')
  const withdrawn = await release()
  assert.deepEqual(
    withdrawn.map((f) => f.images),
    [0, 0, 1, 0, 0],
  )
  assert.equal(withdrawn.at(-1).tools.includes('view_artwork'), false)
  const scoped = await start('本任务结束', [read, look, read])
  await grant()
  assert.deepEqual(
    (await scoped()).map((f) => f.images),
    [0, 0, 1, 1],
  )
  await panel.locator('.ca-sharing').waitFor({ state: 'hidden' })
  const check = await start('已核对工具菜单', [
    read,
    write('switch_view', () => ({ view: '3d' })),
    read,
    write('switch_view', () => ({ view: '2d' })),
    read,
  ])
  const switched = await check()
  assert.ok(switched.every((f) => f.images === 0))
  assert.ok(keys(switched[2]).includes('composite') && !keys(switched[2]).includes('canvas'))
  assert.ok(switched[2].tools.includes('render_layers') && !switched[2].tools.includes('edit_layer'))
  assert.ok(keys(switched.at(-1)).includes('canvas') && !keys(switched.at(-1)).includes('composite'))
  // Model an unusually large workspace without adding hundreds of objects.
  // The agent service must issue a real text pointer and enable paging again.
  await page.route('**/__cg-demo/assistant/reply', (route) => {
    const receipt = route.request().postDataJSON()
    if (!receipt.result?.previewSources) return route.continue()
    receipt.result.longDescription = '工程说明'.repeat(900) + '摘要末尾'
    return route.continue({ postData: JSON.stringify(receipt) })
  })
  const readPart = (offset) => () => ({
    name: 'read_run_result',
    args: { item_id: pointer, offset: offset(), limit: 8192 },
  })
  const paged = await start('长摘要已核对', [read, readPart(() => 0), readPart(() => nextOffset)])
  const text = await paged()
  assert.match(pointer, /^ccci_/)
  assert.equal(text[0].tools.includes('read_run_result'), false)
  assert.ok(text.slice(1).every((f) => f.tools.includes('read_run_result') && f.images === 0))
  assert.ok(text.at(-1).messages.some((m) => m.includes('摘要末尾') && m.includes('"eof":true')))
  assert.deepEqual(errors, [])
})
