// Local-only integration. The API route catches every potential paid action.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { sets } from './shoot30-fixtures.mjs'
const link = process.argv[2]
assert.ok(link.startsWith('http://127.0.0.1:8811/v31.html#/creative/canvases/'))
const browser = await chromium.launch({ channel: 'chrome' })
const p = await browser.newPage({ viewport: { width: 1440, height: 920 } })
p.setDefaultTimeout(9000)
const d = p.locator('.in-window'),
  flow = d.locator('.in-flow')
const failures = [],
  searches = []

p.on('pageerror', (e) => failures.push(e.message))
await p.route('**/api/**', async (route) => {
  const req = route.request()
  const path = new URL(req.url()).pathname
  const send = (json) => route.fulfill({ json })
  if (path.endsWith('/social/platforms'))
    return send({
      platforms: ['pinterest', 'xiaohongshu'],
      paging: { pinterest: 'metered', xiaohongshu: 'native' },
    })
  if (path.endsWith('/social/search')) {
    const { query, previous, expand } = req.postDataJSON()
    const operation = req.headers()['idempotency-key']
    searches.push(operation)

    if (query.query === 'study 4') return send({ search_id: 'manual_4', ...query, items: [] })
    const n = searches.length
    assert.equal(!!previous, n > 1)
    assert.equal(expand, undefined)
    assert.equal(query.platform, 'pinterest')
    const size = [18, 25, 20][n - 1]
    const id = 'manual_' + n
    return send({
      search_id: id,
      kind: 'image',
      platform: query.platform,
      query: query.query,
      items: Array.from({ length: size }, (_, i) => ({
        title: '示例 ' + n + ' ' + i,
        image_id: n + '_' + i,
        post_id: n + '_' + i,
        width: 480,
        height: 620,
        rank: i + 1,
        number: i + 1,
        board_only: true,
      })),
      next_cursor: n < 3 ? id : '',
      batch: {
        id: 'page' + n,
        page: n,
        seen: size,
        total: size,
        delivered: size,
        reason: n === 3 ? 'done' : '',
        reserved: 60000,
        settled: size * 2000 + 50,
      },
    })
  }
  if (/social\/(image|detail)$/.test(path))
    return send({
      image: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    })
  if (req.method() === 'POST' && /\/(runs|executions|generations|social\/import)(\/|$)/.test(path)) {
    failures.push(path)
    return route.abort()
  }
  return route.continue()
})
const click = async (name, root = d) => root.getByRole('button', { name, exact: true }).first().click()
const open = async () => {
  await p.locator('.cc-canvas-controls').waitFor()
  await p.waitForTimeout(420)
  await click('灵感搜索', p)
  await d.locator('select.in-brand').waitFor()
}
const site = d.locator('select.in-brand')
const search = async (q) => {
  await d.locator('form input').fill(q)
  await d.locator('form input').press('Enter')
}
try {
  await p.goto(link)
  await open()
  await site.selectOption('pinterest')
  await search(sets[0].query)

  await d.locator('article').first().waitFor()
  await d.locator('.in-check').first().click()
  const end = () => flow.evaluate((e) => (e.scrollTop = e.scrollHeight))
  await end()
  await p.waitForTimeout(260)
  assert.equal(searches.length, 1)
  assert.equal(await d.getByLabel('自动续页').isChecked(), true)
  await flow.hover()
  await p.mouse.wheel(0, 300)
  await d.getByText(/已加载 43.*0.08610/).waitFor()
  await d.getByText('自动续页').click()
  await end()
  await flow.hover()
  await p.mouse.wheel(0, 300)
  await p.waitForTimeout(320)
  assert.equal(searches.length, 2)
  await d.getByText('自动续页').click()
  await flow.evaluate((e) => (e.scrollTop -= 450))
  await flow.hover()
  await p.mouse.wheel(0, 1200)
  await d.getByText(/已加载 63/).waitFor()
  assert.equal(searches.length, 3)
  assert.equal(await d.getByText(/扩大到|隐藏 AI/).count(), 0)
  await end()
  await p.waitForTimeout(100)
  const top = await flow.evaluate((e) => e.scrollTop)
  await p.reload()
  await open()
  await d.locator('article').first().waitFor()
  await p.waitForTimeout(450)
  assert.ok(Math.abs((await flow.evaluate((e) => e.scrollTop)) - top) < 3)
  await d.locator('.in-check').last().click()
  await d.getByText('已到最后一页').waitFor()
  await site.selectOption('xiaohongshu')
  await site.selectOption('pinterest')
  await p.waitForTimeout(280)
  assert.ok(Math.abs((await flow.evaluate((e) => e.scrollTop)) - top) < 3)
  for (const width of [1440, 390]) {
    await p.setViewportSize({ width, height: 844 })
    await p.waitForTimeout(150)
    for (const sel of ['header', 'footer', '.in-filters'])
      assert.ok(await d.locator(sel).evaluate((e) => e.scrollWidth <= e.clientWidth + 1), sel + ' ' + width)
  }
  await click('关闭灵感搜索')
  await p.setViewportSize({ width: 1440, height: 920 })
  await p.waitForTimeout(600)
  const point = await p.evaluate(() => {
    for (let y = 160; y < 560; y += 30)
      for (let x = 160; x < 800; x += 30) {
        const el = document.elementFromPoint(x, y)
        if (el?.classList.contains('react-flow__pane')) return { x, y }
      }
  })
  assert.ok(point)
  await p.mouse.click(point.x, point.y, { button: 'right' })
  await p.getByRole('menuitem', { name: '灵感搜索' }).click()
  await d.locator('article').first().waitFor()
  assert.equal(await d.locator('footer .in-remove').count(), 2)

  assert.equal(searches.length, 3)
  assert.deepEqual(failures, [])
  await click('关闭灵感搜索')
  await p.evaluate(async () => {
    ;(await import('/scripts/shoot31-ui.tsx')).topics(location.hash.split('/').at(-1).split('?')[0])
  })
  await d.getByText('10 个方向 · 已搜 3').waitFor()
  await d.locator('nav button').filter({ hasText: 'study 1' }).first().click()
  await click('查看 参考1')
  await d.locator('.in-uses button').first().click()
  await d.getByLabel('服装轮廓 用途').fill('借剑线')
  await d.locator('.in-uses button').nth(1).click()
  await d.getByLabel('材质 用途').fill('借肩髋')
  await p.keyboard.press('Escape')
  await d.locator('.in-groups button').nth(4).click()
  await p.waitForTimeout(200)
  assert.equal(searches.length, 3)
  assert.equal(await d.locator('nav button').count(), 3)
  await d.locator('nav button').nth(1).click()
  await d.getByText('10 个方向 · 已搜 4').waitFor()
  await p.setViewportSize({ width: 390, height: 844 })
  const draft = await p.evaluate(() => JSON.parse(localStorage.getItem('topics-fixture')))
  assert.equal(draft.ids.length, 1)
  assert.deepEqual(
    draft.uses.p1.map((x) => x.note),
    ['借剑线', '借肩髋'],
  )
  assert.equal(searches.length, 4)
  assert.deepEqual(failures, [])
  console.log('PASS 10 topics 3 active 7 dormant one request for study 4, two uses')
  console.log(
    'PASS 18+25+20, three calls, auto scroll, opt-out, restored top',
    top,
    '2 picks, two entries, 1440/390',
  )
} finally {
  await browser.close()
}
