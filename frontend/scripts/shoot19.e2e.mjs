import { chromium } from 'playwright'
import { readFileSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { seed } from './shoot18-sample.mjs'
const qa = process.env.SHOOT_PREVIEWS + '/'
assert.ok(
  process.env.SHOOT_PREVIEWS && (await fetch('http://127.0.0.1:18819/healthz')).ok,
  '只能通过 V19 verify.mjs 运行',
)
const entry = 'http://127.0.0.1:8799/v19.html',
  base = entry + '#/creative/canvases/'
const get = (n) => JSON.parse(readFileSync(qa + n + '.json', 'utf8')),
  set = (n, v) => writeFileSync(qa + n + '.json', JSON.stringify(v))
const browser = await chromium.launch({
  ...(process.env.SHOOT_METAL === '1'
    ? { channel: 'chrome', args: ['--use-angle=metal'] }
    : { args: ['--enable-unsafe-swiftshader'] }),
})
const page = await browser.newPage({ viewport: { width: 1440, height: 940 } })
const wait = (t) => page.waitForTimeout(t),
  btn = (s, r = page) => r.getByRole('button', { name: s, exact: true }).first(),
  click = async (...list) => {
    for (let s of list) await btn(s).click()
  },
  text = () => page.locator('body').innerText(),
  shot = async (n) => {
    await wait(360)
    await page.screenshot({ path: qa + n + '.jpg', quality: 91 })
  }
page.setDefaultTimeout(12000)
const errs = []
page.on('response', (response) => {
  if (response.status() >= 400 && !response.url().includes('/auth/refresh'))
    console.log('QA request', response.status(), new URL(response.url()).pathname)
})
page.on('pageerror', (e) => errs.push(e.message.substring(0, 110)))
await page.route('**/api/**', (r) => {
  const u = new URL(r.request().url())
  if (!u.pathname.startsWith('/api/')) return r.continue()
  if (
    u.hostname !== '127.0.0.1' ||
    (/\/(executions|generations)(\/|$)/.test(u.pathname) && r.request().method() === 'POST')
  )
    return r.abort()
  u.port = '18819'
  return r.continue({ url: u.href })
})
await page.addInitScript(() => {
  if (location.protocol === 'http:') localStorage.setItem('creative-scene:first-run-seen', '1')
})
const open = async (path = entry) => {
  await page.goto(path)
  await page.locator('.bk-launch,.bk').first().waitFor()
}
const sample = () => get('sample')
try {
  set('sample', await seed(page, undefined, 19))

  await open(base + sample().c)
  await click('创意与场地')
  await click('近卫阿米娅示例', '确认造型与创意')
  await page
    .getByText(/适合看图时/)
    .first()
    .waitFor()
  assert.ok(!(await text()).includes('在画布写两种'))
  const deliver = async (target) => {
    await click('发送')
    await btn('同意并发送').or(target).first().waitFor()
    if (await btn('同意并发送').isVisible()) await click('同意并发送')
    await target.waitFor()
    await wait(400)
  }
  const first = page.getByLabel('草图 · 斜线与目光', { exact: true }).first()
  await deliver(first)
  await shot('first')
  const nodes = async () =>
    page.evaluate(
      async (c) => (await (await import('/src/shootexpo/data.ts')).fetchCanvas(c)).nodes,
      sample().c,
    )
  const before = await nodes()
  await first.getByText('加入画布').click()
  await first.getByText('定位').waitFor()
  const list = await nodes()
  assert.equal(list.length, before.length + 1)
  const newID = list.find((n) => !before.some((old) => n.id === old.id)).data.content_revision_id
  await first.getByText('引用修改').click()
  await page
    .getByText(/请只修改这一处/)
    .first()
    .waitFor()
  await page.locator('.cc-agent-panel [contenteditable="true"]').last().press('End')
  await page.keyboard.insertText('剑尖压低。')
  await deliver(btn('对比原稿'))
  await click('对比原稿')
  await page.locator('.sv-compare').waitFor()
  await shot('diff')
  const pair = await page
    .locator('.sv-compare img')
    .evaluateAll((imgs) => imgs.map((n) => decodeURIComponent(n.src.split(',')[1])))
  assert.equal(pair.length, 2)
  assert.equal(pair[0].replace('M28 51', 'M28 105'), pair[1])
  assert.ok(pair[1].includes('M28 105'))
  await page.keyboard.press('Escape')
  await page.reload()
  await btn('草图 · 1').waitFor()
  await click('草图 · 1')
  await page.locator('.sv-grid .sv-sketch').waitFor()
  assert.ok(newID.startsWith('ccrv_'))
  await page.locator('.sv-grid').getByText('带入预演').click()
  await page
    .getByText(/同一场景/)
    .first()
    .waitFor()
  await shot('handoff')
  assert.equal((await nodes()).length, list.length)
  const inspect = () =>
    page.evaluate(async ({ scene, id }) => {
      const { readScene } = await import('/src/creative-scene/api.ts')
      const { readPlan } = await import('/src/shootdemo/data.ts')
      const doc = await readScene(scene)
      return {
        rev: doc.revision,
        marks: doc.scene.timeline.markers.map((x) => x.id),
        plan: (await readPlan(id)).plan.shots,
      }
    }, sample())
  const original = await inspect()
  assert.equal(original.rev, '2')
  const editor = page.locator('.cc-agent-panel [contenteditable="true"]').last()
  await editor.press('Control+End')
  await page.keyboard.insertText(' QA ' + sample().scene + ' ' + original.plan[0].marker + ' ')
  await deliver(page.getByText('预演交接已核验', { exact: true }).first())
  const updated = await inspect()
  assert.equal(updated.rev, '3')
  assert.equal(updated.marks.length, original.marks.length + 1)
  assert.equal((await nodes()).filter((x) => x.metadata.type_key === 'core.scene').length, 1)
  assert.deepEqual(updated.plan, original.plan)
  await shot('candidate')
  console.log('PASS V19 · one scene, candidate +1, adopted plan unchanged')
  console.log('PASS V19 · role → SVG → native image → read_visual → exact edit → compare')
  assert.deepEqual(errs, [])
} catch (e) {
  await shot('err')
  console.log((await text()).slice(-750))
  throw e
} finally {
  await browser.close()
}
