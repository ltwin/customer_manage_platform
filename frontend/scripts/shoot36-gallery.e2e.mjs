import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { demoURL } from '../src/shootdemo/entry.ts'
const browser = await chromium.launch({ channel: 'chrome' })
try {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const go = async (width) => {
    await page.setViewportSize({ width, height: width > 1000 ? 1050 : 860 })
    const local = process.env.GALLERY_FILE
    await page.goto(
      local ? pathToFileURL(local).href : new URL('/v36-plates/index.html', demoURL('v36')).href,
    )
    console.log(page.url(), await page.title(), errors)
    const wall = page.locator('#wall')
    const buttons = wall.getByRole('button')
    await buttons.first().waitFor()
    const check = async () => {
      await page.evaluate(() =>
        Promise.all(
          Array.from(document.images)
            .filter((img) => img.src)
            .map((i) => i.decode()),
        ),
      )
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
    }
    await check()
    assert.equal(await buttons.count(), 8)
    await page.screenshot({ path: process.env.QA_SHOTS + '/grid-' + width + '.png', fullPage: true })
    await buttons.nth(3).click()
    await check()
    const split = page.locator('#compare')
    const input = split.getByRole('slider')
    await input.press('ArrowLeft')
    assert.equal(await input.inputValue(), '49')
    await page.getByLabel('交换左右').click()
    assert.equal(await page.locator('#first').getAttribute('alt'), '八角箱 + 40° 栅格')
    await page.screenshot({ path: process.env.QA_SHOTS + '/split-' + width + '.jpg' })
    await page.keyboard.press('Escape')
    for (const tab of [
      '附件变化',
      '厂商配光',
      '双色轮廓',
      '墙面光斑',
      '投影半影',
      '镜面高光',
      '体积光',
      '配光方向',
    ]) {
      await page.getByRole('button', { name: tab, exact: true }).click()
      await check()
      if (['双色轮廓', '厂商配光', '附件变化'].includes(tab)) {
        assert.equal(await buttons.count(), 8)
        if (width === 1280)
          await page.screenshot({ path: process.env.QA_SHOTS + '/' + tab + '.png', fullPage: true })
      }
      await buttons.first().click()
      await check()
      await page.getByText('总览', { exact: true }).click()
    }
    console.log(width, '已核对图片、A/B、键盘、无横向溢出')
  }
  for (const width of [1280, 390]) await go(width)
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
