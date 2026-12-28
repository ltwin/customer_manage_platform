// Local fixtures only. Browser requests to paid services are intercepted.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
const url = process.argv[2]
assert.ok(url.startsWith('http://127.0.0.1:8809/v29.html#/creative/canvases/'))
const b = await chromium.launch({ channel: 'chrome' })
const p = await b.newPage({ viewport: { width: 1360, height: 864 } })
p.setDefaultTimeout(10000)
const d = p.locator('.in-window'),
  f = d.locator('.in-flow')
let failNext = ''
const calls = [],
  errors = []
p.on('pageerror', (e) => errors.push(e.message))
await p.route('**/api/**', (r) => {
  const path = new URL(r.request().url()).pathname
  if (path.endsWith('/social/platforms'))
    return r.fulfill({ json: { platforms: ['xiaohongshu', 'pinterest'] } })
  if (path.endsWith('/social/search')) {
    const { query, previous } = r.request().postDataJSON()
    calls.push({ query, previous, key: r.request().headers()['idempotency-key'] })
    if (failNext) {
      const code = failNext
      failNext = ''
      const message =
        code === 'social_expired'
          ? '翻页信息已过期'
          : code === 'social_credits'
            ? '社媒搜索供应商积分不足'
            : '笔记搜索服务暂时不可用，请稍后重试'
      return r.fulfill({ status: 422, json: { error: { code, message } } })
    }
    const id = 'manual_' + calls.length
    return r.fulfill({
      json: {
        search_id: id,
        kind: query.type,
        query: query.query,
        platform: query.platform,
        sort: query.sort,
        next_cursor: id,
        points: 10,
        items: Array.from({ length: 200 }, (_, i) => ({
          number: i + 1,
          image_id: id + '-' + i,
          board_only: query.platform === 'pinterest',
          post_id: id + '-' + Math.floor(i / 2),
          title: '图 ' + i,
          width: i % 3 ? 300 : 600,
          height: 400,
          likes: i,
          author: '示例',
        })),
      },
    })
  }
  if (/social\/(image|detail)$/.test(path))
    return r.fulfill({
      json: {
        image: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      },
    })
  if (/\/(runs|executions|generations|social\/import)(\/|$)/.test(path) && r.request().method() === 'POST') {
    errors.push(path)
    return r.abort()
  }
  return r.continue()
})
const click = async (name, root = d) => root.getByRole('button', { name, exact: true }).first().click()
const query = async (text) => {
  const input = d.locator('form input')
  await input.fill(text)
  await input.press('Enter')
  await d.locator('article').first().waitFor()
}
try {
  await p.goto(url)
  await p.locator('.cc-canvas-controls').waitFor()
  await p.waitForTimeout(650)
  await click('灵感搜索', p)
  await query('剑兔')
  await d.locator('.in-check').first().click()
  await d.locator('.in-view').first().click()
  await click('组图 2')
  await p.keyboard.press('Space')
  await p.keyboard.press('Escape')
  assert.equal(await d.locator('footer .in-strip button').count(), 2)
  await click('最多收藏')
  await d.locator('article').first().waitFor()
  assert.equal(calls[1].query.sort, 'collect_count_descending')
  await click('展开组图')
  await f.evaluate((el) => {
    el.scrollTop = el.scrollHeight
  })
  await d.getByText(/200 篇 · 400 张/).waitFor()
  assert.equal(calls[2].previous.search_id, 'manual_2')
  for (let i = 0; i < 3; i++) {
    await f.evaluate((el) => {
      el.scrollTop = el.scrollHeight
    })
    await p.waitForTimeout(350)
  }
  assert.equal(calls.length, 6)
  assert.ok((await d.locator('article').count()) < 60)
  const top = await f.evaluate((el) => el.scrollTop)
  await query('场照压光')
  await d.locator('.in-check').first().click()
  await d.locator('nav button').filter({ hasText: '剑兔' }).click()
  await p.waitForTimeout(260)
  assert.ok(Math.abs(top - (await f.evaluate((el) => el.scrollTop))) < 2)
  assert.equal(calls.length, 7)
  await d.getByLabel('画幅', { exact: true }).selectOption('wide')
  await p.waitForTimeout(120)
  for (const width of [1360, 390]) {
    await p.setViewportSize({ width, height: 844 })
    await p.waitForTimeout(200)
    assert.ok(await d.evaluate((el) => el.scrollWidth <= el.clientWidth))
    assert.ok(await d.locator('footer').evaluate((el) => el.scrollWidth <= el.clientWidth))
  }
  await click('关闭灵感搜索')
  await p.setViewportSize({ width: 1360, height: 864 })
  await p.waitForTimeout(300)
  await p.mouse.click(233, 355, { button: 'right' })
  await p.getByText('灵感搜索', { exact: true }).first().click()
  await d.locator('article').first().waitFor()
  assert.equal(await d.locator('footer .in-strip button').count(), 3)
  assert.equal(calls.length, 7)
  const failure = d.getByRole('alert')
  const searchUnavailable = async (text, code = 'social_unavailable') => {
    failNext = code
    const input = d.locator('form input')
    await input.fill(text)
    await click('搜索')
    await failure.waitFor()
    assert.equal(await d.getByText(/暂无匹配的作品|试试其他画幅/).count(), 0)
  }
  await d.getByLabel('画幅', { exact: true }).selectOption('any')
  await searchUnavailable('近卫阿米娅 cos')
  assert.equal(calls.length, 8)
  assert.match(await failure.innerText(), /笔记搜索服务暂时不可用/)
  for (const width of [390, 1360]) {
    await p.setViewportSize({ width, height: 844 })
    assert.ok(await failure.evaluate((el) => el.scrollWidth <= el.clientWidth))
    assert.ok(await failure.getByRole('button', { name: /改搜单图/ }).isVisible())
  }
  await click('改搜单图 · 约 ¥0.10')
  await d.locator('article').first().waitFor()
  assert.equal(calls.length, 9)
  assert.equal(calls.at(-1).query.type, 'image')
  assert.equal(calls.at(-1).query.query, '近卫阿米娅 cos')
  assert.equal(calls.at(-1).previous, undefined)
  failNext = 'social_unavailable'
  await click('最多点赞')
  await click('查看已有单图')
  await d.locator('article').first().waitFor()
  assert.equal(calls.length, 10)
  assert.equal(await d.locator('footer .in-strip button').count(), 3)
  await click('综合')
  await d.locator('article').first().waitFor()
  await d.locator('form button:enabled').waitFor()
  failNext = 'social_unavailable'
  await f.evaluate((el) => {
    el.scrollTop = el.scrollHeight
  })
  await failure.waitFor()
  const failedPage = calls.at(-1)
  assert.equal(failedPage.previous.search_id, 'manual_11')
  assert.ok((await d.locator('article').count()) > 0)
  await f.evaluate((el) => {
    el.scrollTop -= 90
  })
  await p.waitForTimeout(120)
  await f.evaluate((el) => {
    el.scrollTop = el.scrollHeight
  })
  await p.waitForTimeout(150)
  assert.equal(calls.length, 12)
  await click('重试下一页')
  await d.getByText(/200 篇 · 400 张/).waitFor()
  assert.deepEqual(calls.at(-1), failedPage)
  await d.locator('form button:enabled').waitFor()
  failNext = 'social_expired'
  await f.evaluate((el) => {
    el.scrollTop = el.scrollHeight
  })
  await click('重新搜索 · 约 ¥0.10')
  await d.getByText(/300 篇 · 600 张/).waitFor()
  await failure.waitFor({ state: 'hidden' })
  assert.equal(calls.length, 15)
  assert.equal(calls.at(-1).previous, undefined)
  await searchUnavailable('额度测试', 'social_credits')
  assert.match(await failure.innerText(), /积分不足/)
  assert.equal(await failure.getByRole('button').count(), 0)
  assert.equal(await d.locator('footer .in-strip button').count(), 3)
  const site = d.getByLabel('搜索平台', { exact: true })
  await site.selectOption('pinterest')
  assert.equal(calls.length, 16)
  await query('近卫阿米娅 cos')
  assert.equal(calls.at(-1).query.platform, 'pinterest')
  assert.equal(calls.at(-1).previous, undefined)
  assert.equal(calls.at(-1).query.type, 'image')
  assert.equal(calls.at(-1).query.sort, '')
  assert.equal(await d.getByText('最多收藏').count(), 0)
  await d.locator('.in-check').first().click()
  await d.locator('.in-view').first().click()
  await d.getByText('查看来源画板').waitFor()
  await p.keyboard.press('Escape')
  await d.locator('form button:enabled').waitFor()
  await f.evaluate((el) => {
    el.scrollTop = el.scrollHeight
  })
  await d.getByText('400 张', { exact: true }).waitFor()
  assert.equal(calls.at(-1).previous.platform, 'pinterest')
  assert.equal(calls.at(-1).previous.search_id, 'manual_17')
  await site.selectOption('xiaohongshu')
  await d.getByText('最多收藏').waitFor()
  assert.equal(await d.locator('footer .in-strip button').count(), 4)
  assert.equal(calls.length, 18)
  await site.selectOption('pinterest')
  await d.getByText('400 张', { exact: true }).waitFor()
  assert.equal(calls.length, 18)
  await p.setViewportSize({ width: 390, height: 844 })
  assert.ok(await d.evaluate((el) => el.scrollWidth <= el.clientWidth))
  assert.ok(await site.isVisible())
  assert.deepEqual(errors, [])
  console.log(
    'PASS same keyword on two platforms, no search on switch, separate cursor, board label, mixed selections',
  )
  console.log(
    'PASS note outage, explicit image fallback, cached results, retained selection, cursor retry, expiry and credits',
  )
  console.log(
    'PASS virtualized 1000, server sort, cursor, groups, keyboard, restore, 1360/390, toolbar/menu, no agent',
  )
} finally {
  await b.close()
}
