// Real editor, Go queue and gateway. Local provider reads every image
// stream and exposes only counts and the outbound tool declarations here.
import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './cg-assistant-host.mjs'

const read = { name: 'read_workspace', args: {} }
const look = { name: 'view_artwork', args: { source: 'canvas', reason: '检查画面中光影位置' } }
const question = { name: 'ask_artist', args: { question: '下一步怎么处理？', options: ['继续检查'] } }
const keys = (frame) => frame.previewSchema?.properties.source.enum ?? []
test('视觉访问 · 按需看图、记录观察、前后对比、关闭与跨任务隔离', { timeout: 130000 }, async (t) => {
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
  const toggle = panel.getByRole('switch', { name: '助手视觉访问' })
  const compare = { ...look, args: { ...look.args, compare_previous: true } }
  await click('空白画布')
  await click('切换助手面板')
  await editor.waitFor()
  await page.getByLabel('助手编辑权限').selectOption('auto')
  assert.equal(await toggle.getAttribute('aria-checked'), 'true')
  await panel.locator('input[type=file]').first().setInputFiles('public/cg-demo-assets/subject-bottle.png')
  await panel.locator('.ca-media button').first().waitFor()
  const finished = await start('第一张已核对', [
    () => ({ name: 'load_skill', args: { skill_version_id: skill } }),
    read,
    write('place_image', () => ({ reference: 'r1' })),
    read,
    look,
    { name: 'read_workspace', args: { observation: '瓶身侧面有高光' } },
    () => ({ name: 'read_skill_resource', args: { skill_version_id: skill, path: 'references/retouch.md' } }),
    read,
    look,
    write('edit_layer', () => ({ target: layer, opacity: 0.6 })),
    read,
    compare,
    read,
  ])
  await page.getByRole('alertdialog').filter({ hasText: '无需逐张确认' }).waitFor()
  assert.equal(calls.length, 0)
  await click('同意并发送')
  const first = await finished()
  assert.deepEqual(
    first.map((r) => r.images),
    [0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0],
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
  assert.ok(first[8].messages.some((m) => m.includes('瓶身侧面有高光') && m.includes('"state":"current"')))
  assert.ok(first[9].messages.some((m) => m.includes('"cached":true')))
  assert.ok(first[11].messages.some((m) => m.includes('瓶身侧面有高光') && m.includes('"state":"changed"')))
  assert.ok(first[12].messages.some((m) => m.includes('左为上次画面')))
  assert.equal(await panel.locator('.ca-expired, .ca-review').count(), 0)
  await panel.locator('.cc-agent-fold[aria-expanded=false]').first().click()
  const receipts = panel.locator('.ca-viewed > button')
  await receipts.nth(2).click()
  const gallery = page.getByRole('dialog', { name: '助手回看记录' })
  await gallery.getByText(/左为上次/).waitFor()
  const image = gallery.locator('img')
  await image.evaluate((el) => el.decode())
  assert.ok(await image.evaluate((el) => el.naturalWidth > el.naturalHeight * 2))
  await click('关闭回看记录')

  const release = await start('已关闭视觉访问', [read, look, question, read])
  await panel.getByText('下一步怎么处理？', { exact: true }).first().waitFor()
  await toggle.click()
  await panel.locator('.ca-viewed').first().waitFor({ state: 'hidden' })
  await click('继续检查')
  const withdrawn = await release()
  assert.deepEqual(
    withdrawn.map((f) => f.images),
    [0, 0, 1, 0, 0],
  )
  assert.equal(withdrawn.at(-1).tools.includes('view_artwork'), false)
  assert.ok(withdrawn.at(-1).messages.some((m) => m.includes('"visionEnabled":false')))
  const closed = await start('仅处理参数', [read])
  assert.ok((await closed()).every((f) => !f.images && !f.tools.includes('view_artwork')))
  await toggle.click()
  await page.getByLabel('助手编辑权限').selectOption('read')
  const scoped = await start('新任务开始', [read, compare, read])
  const next = await scoped()
  assert.deepEqual(
    next.map((f) => f.images),
    [0, 0, 1, 0],
  )
  assert.ok(next.every((f) => !f.tools.includes('edit_layer')))
  assert.ok(next[2].messages.some((m) => m.includes('仅附当前版本') && m.includes('"cached":false')))
  await page.getByLabel('助手编辑权限').selectOption('auto')
  const camera = { name: 'view_artwork', args: { source: 'composite', reason: '核对机位合成' } }
  const check = await start('已核对工具菜单', [
    read,
    write('switch_view', () => ({ view: '3d' })),
    read,
    camera,
    { ...question, args: { question: '切换选择后核对机位？', options: ['核对机位'] } },
    read,
    camera,
    write('switch_view', () => ({ view: '2d' })),
    read,
  ])
  await panel.getByText('切换选择后核对机位？', { exact: true }).first().waitFor()
  await click('收起创作助手')
  await page.locator('[role=treeitem]').filter({ hasText: '构图方块' }).first().click()
  await page.locator('.cc-scene-topbar').getByRole('button', { name: '助手', exact: true }).click()
  await click('核对机位')
  const switched = await check()
  assert.deepEqual(
    switched.map((f) => f.images),
    [0, 0, 0, 0, 1, 0, 0, 1, 0, 0],
  )
  assert.ok(
    switched[7].messages.some((m) => m.includes('"cached":true') && m.includes('"source":"composite"')),
  )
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
  await panel.getByLabel('对话操作').click()
  await page.getByRole('option', { name: '外发说明' }).click()
  await click('撤回同意')
  await page.getByRole('alertdialog').getByRole('button', { name: '撤回同意' }).click()
  await page.getByText(/下次发送时会再请你确认/).waitFor()
  assert.equal(await toggle.getAttribute('aria-checked'), 'false')
  assert.equal(await panel.locator('.ca-viewed').count(), 0)
  assert.deepEqual(errors, [])
})
