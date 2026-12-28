// Local-only integration. The API route catches every potential paid action.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { sets } from './shoot30-fixtures.mjs'
const link = process.argv[2]
assert.ok(link.startsWith('http://127.0.0.1:8810/v30.html#/creative/canvases/'))
const browser = await chromium.launch({ channel: 'chrome' })
const p = await browser.newPage({ viewport: { width: 1440, height: 920 } })
p.setDefaultTimeout(9000)
const d = p.locator('.in-window'),
  flow = d.locator('.in-flow')
const failures = [],
  orders = [],
  searches = []
let interrupt = true
p.on('pageerror', (e) => failures.push(e.message))
await p.route('**/api/**', async (route) => {
  const req = route.request()
  const path = new URL(req.url()).pathname
  const send = (json) => route.fulfill({ json })
  if (path.endsWith('/social/platforms'))
    return send({
      platforms: ['pinterest', 'xiaohongshu'],
      paging: { pinterest: 'batch', xiaohongshu: 'native' },
    })
  if (path.endsWith('/social/search')) {
    const { query, previous, expand } = req.postDataJSON()
    const operation = req.headers()['idempotency-key']
    searches.push(operation)
    const set = sets.find((x) => x.query === query.query)
    if (!set || query.platform !== 'pinterest' || expand) {
      failures.push('unexpected collection')
      return route.abort()
    }
    if (!previous) orders.push(operation)
    if (interrupt) {
      interrupt = false
      return route.abort()
    }
    const offset = previous ? 20 : 0
    const id = set.group + offset
    return send({
      search_id: 'manual_' + id,
      kind: 'image',
      platform: 'pinterest',
      query: query.query,
      items: set.batch
        .slice(offset, offset + 20)
        .map((x, i) => ({ ...x, title: x.image_id, rank: i + 1 + offset, number: i + 1 })),
      next_cursor: previous ? '' : 'manual_' + id,
      batch: { id: set.group, seen: offset + 20, total: 40, limit: 40, reserved: 82000, settled: 80050 },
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
  await d.locator('.in-recovery').waitFor()
  await p.reload()
  await open()
  await search(sets[0].query)
  await d.locator('article').first().waitFor()
  assert.equal(orders[0], orders[1])
  for (const { group, query } of sets) {
    if (group !== 'A') await search(query)
    await d.locator('article[data-id="' + group + '1"]').waitFor()
    if (group === 'A') {
      await click('选择 A2')
      await d.getByText('隐藏 AI 标记图').click()
      assert.equal(await d.locator('article[data-id=A2]').count(), 0)
      await click('已选图 1')
      await d.getByText(/有 AI 标记 · 来源第 2 张/).waitFor()
      await p.keyboard.press('Escape')
      await d.locator('.in-detail').waitFor({ state: 'hidden' })
      await d.getByText('隐藏 AI 标记图').click()
      await click('查看 A7')
      await d.getByText('查看 Pin').waitFor()
      await p.keyboard.press('Escape')
      await d.locator('.in-detail').waitFor({ state: 'hidden' })
      await click('查看 A2')
      await d.getByText('查看来源画板').waitFor()
      await p.keyboard.press('Escape')
      await d.locator('.in-detail').waitFor({ state: 'hidden' })
    }
    const count = orders.length
    await p.waitForTimeout(200)
    await flow.evaluate((e) => (e.scrollTop = e.scrollHeight))
    await p.waitForTimeout(250)
    console.log(
      group,
      searches.length,
      await flow.evaluate((e) => [e.scrollTop, e.scrollHeight, e.clientHeight]),
      await d.locator('.in-tally').innerText(),
    )
    await d.getByText('本批已看完', { exact: true }).waitFor()
    await flow.evaluate((e) => (e.scrollTop = e.scrollHeight))
    await p.waitForTimeout(130)
    await click('扩大到 80 张…')
    await d.getByText(/可能与本批重复/).waitFor()
    await click('取消')
    assert.equal(count, orders.length)
  }
  await d.locator('.in-check').last().click()
  await click('已选图 2')
  await click('前移')
  await p.keyboard.press('Escape')
  await d.locator('.in-detail').waitFor({ state: 'hidden' })
  assert.notEqual(await d.getByLabel('已选图 1', { exact: true }).getAttribute('title'), 'A2')
  const top = await flow.evaluate((e) => e.scrollTop)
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
  await p.getByText('灵感搜索', { exact: true }).first().click()
  await d.locator('article').first().waitFor()
  assert.equal(await d.locator('footer .in-strip button').count(), 2)
  assert.equal(searches.length, 7)
  assert.equal(new Set(orders).size, 3)
  assert.deepEqual(failures, [])
  console.log(
    'PASS 3 batches with 20+20, interruption and refresh, filters, origins, ordering, site switch and 1440/390',
  )
} finally {
  await browser.close()
}
