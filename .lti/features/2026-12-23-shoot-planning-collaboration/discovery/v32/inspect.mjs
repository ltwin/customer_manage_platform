import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
const require = createRequire(resolve('frontend/package.json'))
const { chromium } = require('playwright')
const out = resolve(process.argv[2] || 'var/v32/qa/atlas')
const browser = await chromium.launch({ channel: 'chrome' })
try {
  const p = await browser.newPage()
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  await p.goto(pathToFileURL(out + '/index.html').href)
  const count = await p.locator('option').count()
  assert(count >= 19)
  for (const width of [1320, 390]) {
    await p.setViewportSize({ width, height: 884 })
    for (let k = 0; k < count; k++) {
      await p.selectOption('#select', String(k))
      await p.waitForFunction(
        (n) => document.querySelector('#index').innerText.startsWith(String(n + 1).padStart(2, '0')),
        k,
      )
      await p.locator('main img').evaluateAll((imgs) => Promise.all(imgs.map((i) => i.decode())))
      assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'overflow ' + k)
      if (width > 400 && [0, 1, 6, 10, 12, 13, 14, 15, 16].includes(k))
        await p.screenshot({ path: out + '/study-' + (k + 1) + '.jpg', quality: 86, fullPage: true })
    }
    await p.click('#blind')
    assert(!(await p.locator('h1').isVisible()))
    await p.locator('figcaption button').first().click()
    assert(await p.locator('.zoom').first().isDisabled())
    await p.click('#blind')
    await p.click('[data-f="gray"]')
    assert(
      (
        await p
          .locator('main img')
          .first()
          .evaluate((i) => getComputedStyle(i).filter)
      ).includes('gray'),
    )
    await p.click('[data-f="tone"]')
    await p.locator('main button').first().click()
    await p.locator('dialog img').evaluate((i) => i.decode())
    await p.keyboard.press('Escape')
    await p.click('[data-f=""]')
    console.log(width, count, 'OK')
  }
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
