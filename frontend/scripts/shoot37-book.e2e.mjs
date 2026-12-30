import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { readFileSync, mkdirSync } from 'node:fs'
import { demoURL } from '../src/shootdemo/entry.ts'
const dir = process.env.QA_SHOTS || 'var/v37/qa/book'
mkdirSync(dir, { recursive: true })
const browser = await chromium.launch({ channel: 'chrome' })
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 980 } })
  const log = []
  page.setDefaultTimeout(6000)
  page.on('pageerror', (err) => log.push(err.message))
  page.on('response', (r) => {
    if (r.status() >= 400) log.push(r.url())
  })
  page.on('request', (r) => {
    if (!['GET', 'HEAD'].includes(r.method()) || /\/api\//.test(r.url())) log.push(r.url())
  })
  const show = async (name) => {
    await page.evaluate(() => Promise.all([...document.querySelectorAll('main img')].map((e) => e.decode())))
    await page.screenshot({ path: dir + '/' + name + '.png', fullPage: true })
  }
  const check = async () => {
    const width = await page.evaluate(() => document.body.scrollWidth - innerWidth)
    assert.equal(width, 0, page.url())
  }
  const url = process.env.BOOK_URL || new URL('v37-plates/index.html', demoURL('v37')).href
  await page.goto(url)
  await page.getByRole('heading', { name: /展馆长廊/ }).waitFor()
  await show('三镜')
  await page.locator('[data-sel="2"]').click()
  assert.match(await page.locator('#setup').innerText(), /双色/)
  await page.locator('[data-zoom]').click()
  await page.locator('dialog[open] img').waitFor()
  await page.keyboard.press('Escape')
  let seen = new Set(),
    pairs = 0
  for (const k of ['shape', 'axis', 'mix', 'record']) {
    await page.goto(url + '#' + k)
    await page.locator('.groups [href="#' + k + '"][aria-current=page]').waitFor()
    for (const p of await page.locator('aside button').all()) {
      await p.click()
      const pics = await page.locator('.pictures img').evaluateAll(async (items) =>
        Promise.all(
          items.map(async (im) => {
            await im.decode()
            return [im.naturalWidth, im.naturalHeight, im.src]
          }),
        ),
      )
      assert.equal(pics.length, 2)
      assert.ok(pics.every(([w, h]) => w > 0 && h === 960))
      for (const [, , source] of pics) seen.add(source)
      ++pairs
      await check()
      if (pairs === 1) {
        await show('同机位')
        await page.locator('[data-side=swipe]').click()
        const range = page.getByRole('slider')
        await range.press('ArrowRight')
        assert.equal(await range.inputValue(), '51')
        await show('滑动')
        await page.locator('[data-side=two]').click()
      }
    }
  }
  assert.equal(seen.size, 33)
  await page.goto(url + '#field')
  await page.locator('.record input').first().waitFor()
  assert.equal(await page.locator('.record input').first().inputValue(), '')
  await show('复测')
  async function fill(id, v) {
    for (const el of await page.locator('#r-' + id + ' input').all()) await el.fill(v)
  }
  await fill('ax60', '5.6+3')
  await fill('far', '2.8+3')
  assert.match(await page.locator('.result').innerText(), /1 \/ 4/)
  await fill('farUp', '1.4')
  assert.equal(await page.locator('.warn').count(), 1)
  await fill('less', '-1')
  assert.equal(await page.locator('input[aria-invalid=true]').count(), 3)
  await page.locator('[data-set="1"]').click()
  await fill('ax72', '8')
  assert.match(await page.locator('#r-proLess').innerText(), /5.66/)
  const dump = page.waitForEvent('download')
  await page.locator('#csv').click()
  const csv = readFileSync(await (await dump).path(), 'utf8')
  assert.equal(csv.trim().split('\n').length, 11)
  assert.ok(
    csv.includes('AD400Pro') && csv.includes('AD200') && csv.includes('检查输入') && !csv.includes('"-1"'),
  )
  await page.reload()
  for (const width of [1024, 790, 390, 320]) {
    await page.setViewportSize({ width, height: 850 })
    for (const id of ['field', 'axis', 'hall']) {
      await page.goto(url + '#' + id)
      await page.locator(id === 'hall' ? '.triptych' : id === 'field' ? '.field' : '.pair').waitFor()
      await check()
      if (width === 390) await show(id + '390')
    }
  }
  assert.deepEqual(log, [])
  console.log(pairs, '组对比、36 张、叠图、下载复核和 4 种窄屏均通过')
} finally {
  await browser.close()
}
