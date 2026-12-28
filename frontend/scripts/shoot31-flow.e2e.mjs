// Offline V31 checks. Album and search replies are local to this browser.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
const link = process.argv[2]
assert(link.startsWith('http://127.0.0.1:8811/v31.html#/creative/canvases/'))
const b = await chromium.launch({ channel: 'chrome' })
try {
  const page = await b.newPage({ viewport: { width: 1440, height: 920 } })
  page.setDefaultTimeout(12500)
  const calls = [],
    errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/api/**', (r) => {
    const path = new URL(r.request().url()).pathname
    const reply = (json) => r.fulfill({ json })
    if (path.endsWith('/social/platforms'))
      return reply({
        platforms: ['xiaohongshu', 'pinterest'],
        paging: { pinterest: 'metered', xiaohongshu: 'native' },
      })
    if (/social\/(search|album)$/.test(path)) {
      const album = path.endsWith('album')
      calls.push(album ? 'album' : 'search')
      return reply({
        kind: album ? 'album' : 'image',
        platform: 'xiaohongshu',
        query: '场照',
        search_id: album ? 'expanded' : 'page1',
        items: Array.from({ length: album ? 4 : 1 }, (_, i) => ({
          image_id: 'choose' + i,
          post_id: 'note',
          title: '侧光',
          number: i + 1,
          width: 800,
          height: 1200,
        })),
      })
    }
    if (/social\/(image|detail)$/.test(path))
      return reply({
        image: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      })
    if (
      r.request().method() === 'POST' &&
      /\/(runs|commands|executions|generations|social\/import|selection)(\/|$)/.test(path)
    ) {
      errors.push(path)
      return r.abort()
    }
    return r.continue()
  })
  await page.goto(link)
  await page.locator('.cc-canvas-controls').waitFor()
  await page.evaluate(async () => {
    const f = await import('/scripts/shoot31-ui.tsx')
    f.galleryFixture(location.hash.split('/').at(-1).split('?')[0], '场照')
  })
  const d = page.locator('.in-window')
  const click = (label, root = d) => root.getByRole('button', { name: label, exact: true }).first().click()
  await d.locator('select.in-brand').waitFor()
  await d.locator('nav button').first().click()
  await click('查看 侧光')
  await d.getByText(/查看整篇/).click()
  await click('组图 3')
  await click('03 持剑')
  await click('04 侧身')
  await click('选入组图第 4 张')
  await click('移除已选图 2')
  assert.equal(await d.locator('.in-target').innerText(), '03·04')
  const read = () => page.evaluate(() => JSON.parse(localStorage.getItem('gallery-fixture')))
  assert.deepEqual((await read()).ids, ['choose2'])
  assert.equal((await read()).origins.choose2, 'expanded')
  await page.keyboard.press('ArrowRight')
  await d.getByText('4 / 4', { exact: true }).waitFor()
  await page.keyboard.press('ArrowLeft')
  await click('整组通用')
  assert.equal(await d.locator('.in-target').innerText(), '整组')
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await page.waitForTimeout(200)
    const layout = await d.evaluate((el) => {
      const stage = el.querySelector('.in-detail')
      return [
        Math.round(stage.getBoundingClientRect().top - el.getBoundingClientRect().top),
        el.scrollWidth - el.clientWidth,
        el.querySelector('footer').scrollWidth - el.querySelector('footer').clientWidth,
      ]
    })
    assert.ok(
      layout.every((x) => x <= 2),
      layout,
    )
  }
  await click('移除已选图 1')
  assert.deepEqual((await read()).ids, [])
  await page.keyboard.press('Escape')
  await click('关闭灵感搜索')
  assert.deepEqual(calls, ['search', 'album'])
  await page.evaluate(async () => {
    const f = await import('/scripts/shoot31-ui.tsx')
    await f.scriptFixture(location.hash.split('/').at(-1).split('?')[0])
  })
  const script = page.locator('#script-fixture')
  await script.getByText('分镜脚本', { exact: true }).waitFor()
  assert.equal(await script.locator('.rs-line').count(), 5)
  assert.equal(await script.locator('.rs-mosaic,.rs-board,.rs-order').count(), 0)
  const height = await script.locator('.rs-script').evaluate((el) => el.clientHeight)
  assert.ok(height < 630, height)
  await click('查看第 1 镜 越过断桥', script)
  await click('修改这镜', script)
  await script.getByLabel('动作', { exact: true }).fill('回头，剑尖压低')
  await click('完成调整', script)
  await click('确认脚本，准备 MJ 初稿', script)
  const dialog = page.getByRole('dialog', { name: 'Midjourney V9 · 分镜初稿' })
  await dialog.waitFor()
  assert.equal(await dialog.locator('nav input').count(), 5)
  assert.equal(await dialog.getByLabel('生成模型', { exact: true }).inputValue(), 'mj-v9')
  await dialog.getByText(/原英文提示已停用/).waitFor()
  await dialog.getByLabel('生成提示词').waitFor()
  assert.match(await dialog.getByLabel('生成提示词').inputValue(), /回头，剑尖压低/)
  assert.equal(await dialog.getByLabel('画幅', { exact: true }).inputValue(), '21:9')
  assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await dialog.getByLabel('生成提示词').fill('A returning glance, lowered sword against a dark wall')
  assert.equal(await dialog.locator('.rs-view-note').count(), 0)
  assert.ok(await dialog.getByLabel('生成提示词').isVisible())
  await dialog.locator('nav button').nth(1).click()
  await dialog.getByText(/脚下全景容易引向俯视/).waitFor()
  assert.match(await dialog.getByLabel('生成提示词').inputValue(), /camera looking up/)
  await dialog.getByLabel('生成第 2 镜').uncheck()
  await dialog.getByText('本次 4 镜 · 每镜 4 张').waitFor()
  assert.equal(await script.getAttribute('data-job'), null)
  await click('关闭', dialog)
  assert.deepEqual(errors, [])
  console.log(
    'PASS non-cover selection, scopes and removal, 1440/390. Five-shot legacy conversion, edit, MJ draft review',
    height,
  )
} finally {
  await b.close()
}
