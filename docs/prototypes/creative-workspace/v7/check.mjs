// Run from a checkout with frontend dependencies installed. All writes use a fresh browser context.
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const { chromium } = createRequire(resolve('frontend/package.json'))('playwright')
const browser = await chromium.launch({ headless: true })
const p = await browser.newPage({ viewport: { width: 1366, height: 768 } })
const errors = []
p.on('pageerror', (e) => errors.push(e.message))
p.on('response', (r) => {
  if (r.status() >= 400) errors.push(r.url())
})
p.setDefaultTimeout(3200)
const q = (s) => p.locator(s)
const doIt = (cmd) =>
  q('[data-do="' + cmd + '"]:visible')
    .first()
    .click()
const go = (v) => doIt('view:' + v)
const names = () => q('.caption b').allTextContents()
const save = () => q('dialog .actions .btn-primary').click()
const fill = (k, v) => q('dialog [name="' + k + '"]').fill(v)
const title = () => q('h1').textContent()
const width = async (w, h) => {
  await p.setViewportSize({ width: w, height: h })
  await p.waitForTimeout(120)
}
try {
  await p.goto(process.argv[2] || 'http://127.0.0.1:8777/creative-workspace/v7/plan.html')
  await q('.shot').first().waitFor()
  const original = await names()
  assert.equal(original.length, 6)
  await doIt('method:全合成')
  await q('[name=background]').fill('海上的岛')
  await q('[name=background]').blur()
  await doIt('suggest')
  await save()
  assert.equal(await q('.checks input[type=checkbox]').count(), 5)
  await doIt('undo')
  assert.equal(await q('.checks input[type=checkbox]').count(), 2)
  await doIt('redo')
  await doIt('order:delivery')
  await q('.shot.selected .moves button').last().click()
  assert.equal((await names())[1], original[0])
  await doIt('order:story')
  assert.deepEqual(await names(), original)
  await q('.shot').first().dragTo(q('.shot').nth(2))
  assert.equal((await names())[2], original[0])
  await doIt('undo')
  await doIt('compare')
  for (const i of [1, 2]) await q('.shot .frame').nth(i).click()
  assert.equal(await q('dialog .compare figure').count(), 2)
  await doIt('close')
  await doIt('variant:t5')
  await doIt('adopt:t5')
  await doIt('undo')
  await go('field')
  assert.equal((await q('.qrow b').allTextContents())[0], original[2])
  await doIt('capture')
  await q('.cue input[type=checkbox]').first().check()
  await doIt('model')
  assert.equal(await q('dialog .fact').count(), 0)
  await doIt('forward')
  await doIt('close')
  await go('ideas')
  await q('.ref .frame').first().click()
  const r = await q('#markpic').boundingBox()
  await p.mouse.move(r.x + 20, r.y + 12)
  await p.mouse.down()
  await p.mouse.move(r.x + 105, r.y + 155)
  await p.mouse.up()
  await fill('note', '只借留白，保留服装')
  await save()
  assert.match(await q('.ref').first().innerText(), /已圈选/)
  await q('[data-do^="fromRef:"]').first().click()
  assert.equal((await names()).length, 7)
  await doIt('plans')
  await doIt('use:1')
  assert.equal((await names()).length, 3)
  await q('[name=framing]').fill('人物靠右')
  await q('[name=framing]').blur()
  assert.equal(await q('.shot .under em').count(), 1)
  await doIt('keep')
  await doIt('new')
  await fill('title', '车窗')
  await fill('titles', '车票\n回望\n空镜')
  await fill('target', '3')
  await save()
  assert.deepEqual(await names(), ['车票', '回望', '空镜'])
  assert.doesNotMatch(await q('.work').innerText(), /待补|调研角色/)
  await doIt('importShots')
  await q('#upload').setInputFiles(fileURLToPath(new URL('../v4/assets/photo-08.jpg', import.meta.url)))
  await q('.shot img').waitFor()
  await p.reload()
  await q('.shot img').waitFor()
  assert.equal(await title(), '车窗')
  assert.equal(
    await q('.shot img').evaluate(async (im) => {
      await im.decode()
      return im.naturalWidth
    }),
    850,
  )
  await doIt('supplies')
  await q('[data-list=prep] input').fill('纸鹤')
  await q('[data-list=prep] input').press('Enter')
  await q('dialog .checks input[type=checkbox]').check()
  await doIt('close')
  await doIt('plans')
  await doIt('use:0')
  await q('#filter').selectOption('待定')
  assert.equal((await names()).length, 1)
  await q('#filter').selectOption('全部')
  await go('field')
  assert.match(await q('.qhead').innerText(), /已拍 1/)
  for (const [w, h] of [
    [390, 844],
    [375, 812],
    [1024, 768],
    [1280, 800],
    [1440, 900],
  ]) {
    await width(w, h)
    for (const v of ['ideas', 'shots', 'field']) {
      await go(v)
      const bad = await p.evaluate(() =>
        [...document.querySelectorAll('header,.work,.detail,.toolbar,.cue,.qhead,.fieldacts')]
          .filter((e) => e.scrollWidth > e.clientWidth + 1)
          .map((el) => el.className),
      )
      assert.deepEqual(bad, [], w + ' ' + v + ' ' + bad)
    }
    if (w < 760) {
      await go('shots')
      await q('.shot .frame').nth(2).click()
      await doIt('method:半合成')
      await doIt('hide')
      await go('field')
      await doIt('next')
      await doIt('skip')
    }
  }
  await doIt('new')
  await fill('title', '照片开局')
  await doIt('startPhotos')
  await q('#upload').setInputFiles(
    ['01', '02'].map((n) => fileURLToPath(new URL('../v4/assets/photo-' + n + '.jpg', import.meta.url))),
  )
  await q('.shot img').first().waitFor()
  assert.equal(await title(), '照片开局')
  assert.equal((await names()).length, 2)
  await q('#filter').selectOption('全合成')
  await doIt('clear')
  assert.equal(await q('.shot.selected').count(), 1)
  assert.deepEqual(errors, [])
  console.log(
    'PASS · local plans, mixed methods, undo, three orders, comparison, field checklist, model preview, reference areas, import & reload, mobile and desktop',
  )
} finally {
  await browser.close()
}
