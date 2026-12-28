// Browser replay of the independent entry. No paid search or model dispatch.
import { chromium } from 'playwright'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
const url = process.argv[2]
assert.ok(url.startsWith('http://127.0.0.1:8808/v28.html#/creative/canvases/'))
const b = await chromium.launch({ channel: 'chrome' })
const p = await b.newPage({ viewport: { width: 1360, height: 880 } })
p.setDefaultTimeout(10500)
const errors = []
p.on('pageerror', (e) => errors.push(e.message))
const dialog = p.locator('.sp-window')
const data = readFileSync('../docs/prototypes/creative-workspace/v16/turnaround.png').toString('base64')
let calls = 0
await p.route('**/api/**', (r) => {
  const path = new URL(r.request().url()).pathname
  if (path.endsWith('/social/search')) {
    const { query } = r.request().postDataJSON()
    calls++
    return r.fulfill({
      json: {
        query: query.query,
        platform: 'xiaohongshu',
        search_id: 'manual_' + calls,
        items: [1, 2, 3, 4, 5, 6, 7, 8].map((number) => ({
          number,
          title: '参考 ' + number,
          image_id: 'id' + calls + '-' + number,
          width: number % 2 ? 200 : 300,
          height: 270,
          likes: 10 * number,
          favorites: 10 - number,
          post_id: 'abc123',
        })),
      },
    })
  }
  if (path.endsWith('/social/image')) return r.fulfill({ json: { image: data } })
  if (r.request().method() === 'POST' && /\/(runs|executions|generations|social\/import)(\/|$)/.test(path))
    return r.abort()
  return r.continue()
})
const shot = (name) => p.screenshot({ path: '../var/v28/qa/' + name + '.jpg', quality: 85 })
try {
  await p.goto(url)
  await p.locator('.cc-canvas-controls').first().waitFor()
  await p.waitForTimeout(450)
  await p.mouse.click(233, 355, { button: 'right' })
  await p.getByText('社媒搜索', { exact: true }).first().click()
  const query = async (value) => {
    await dialog.locator('form input').fill(value)
    await dialog.locator('form input').press('Enter')
    await dialog.locator('.sp-queries').getByText(value, { exact: true }).waitFor()
  }
  await query('持剑 cos')
  await dialog.locator('.sp-tick').first().click()
  await query('场照压光')
  await dialog.locator('select').first().selectOption('likes')
  assert.equal(await dialog.locator('article').first().getAttribute('data-id'), 'id2-8')
  await dialog.locator('.sp-tick').first().click()
  await dialog.locator('select').first().selectOption('favorites')
  assert.equal(await dialog.locator('article').first().getAttribute('data-id'), 'id2-1')
  await dialog.locator('select').last().selectOption('wide')
  assert.equal(await dialog.locator('article').count(), 4)
  for (const width of [1360, 390]) {
    await p.setViewportSize({ width, height: 844 })
    await p.waitForTimeout(300)
    assert.ok(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth))
    await shot('picker' + width)
  }
  await dialog.locator('nav button').last().click()
  assert.deepEqual(await dialog.locator('article').evaluateAll((a) => a.map((x) => x.dataset.id)), [
    'id1-1',
    'id2-8',
  ])
  await dialog.locator('.sp-view').first().click()
  await dialog.locator('.sp-back').click()
  await dialog.locator('header>button').click()
  await p.setViewportSize({ width: 1360, height: 880 })
  await p.waitForTimeout(280)
  await p.mouse.click(233, 355, { button: 'right' })
  await p.getByText('社媒搜索', { exact: true }).first().click()
  assert.equal(await dialog.locator('.sp-tray button').count(), 2)
  assert.equal(calls, 2)
  assert.deepEqual(errors, [])
  console.log('OK · cross-query selection, order, shape, reopen at 1360/390')
} catch (e) {
  console.log(errors, (await p.locator('body').innerText()).slice(-450))
  await shot('oops')
  throw e
} finally {
  await b.close()
}
