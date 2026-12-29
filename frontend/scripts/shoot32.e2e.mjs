// Local-only integration exercise. Creates its own canvas and a shared test scene.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { seed } from './shoot31-sample.mjs'
import { demoURL } from '../src/shootdemo/entry.ts'

const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] })
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/api/**', (r) => {
    const path = new URL(r.request().url()).pathname
    if (
      r.request().method() === 'POST' &&
      /\/(runs|generations|executions|social\/(search|album)|selection)(\/|$)/.test(path)
    ) {
      errors.push(path)
      return r.abort()
    }
    return r.continue()
  })
  const canvas = await seed(page, 'V32 回放 · ' + Date.now(), 'v32')
  await page.goto(demoURL('v32') + '#/creative/canvases/' + canvas + '?review=1')
  await page.locator('.cc-canvas-controls').waitFor()
  await page.evaluate(async (id) => {
    const { scriptFixture } = await import('/scripts/shoot31-ui.tsx')
    await scriptFixture(id)
  }, canvas)
  const panel = page.locator('#script-fixture')
  await panel.getByRole('button', { name: '核对分镜' }).click()
  const d = page.getByRole('dialog', { name: '核对分镜' })
  const tabs = d.locator('.art-tab button')
  assert.equal(await tabs.count(), 5)
  await d.locator('.art-tab input').nth(1).check()
  assert.equal(await d.getByText('收录到拍摄策划').isEnabled(), false)
  await d.getByRole('button', { name: '让助手试摆' }).click()
  const sent = JSON.parse(await panel.getAttribute('data-job'))
  assert.equal(sent.skill, 'shoot-audition')
  assert.equal(sent.text.split('\n').length, 3)
  assert.match(sent.text, /抬手/)
  await panel.getByRole('button', { name: '核对分镜' }).click()
  await tabs.nth(2).click()
  await d.getByText('试机位的手持道具').click()
  await d.getByLabel('手持道具', { exact: true }).selectOption('直剑')
  await d.getByLabel('持物手').selectOption('left')
  await tabs.nth(0).click()
  assert.equal(await d.getByLabel('手持道具', { exact: true }).inputValue(), '')
  await tabs.nth(2).click()
  assert.equal(await d.getByLabel('持物手').inputValue(), 'left')
  await page.setViewportSize({ width: 390, height: 830 })
  assert(await d.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await page.setViewportSize({ width: 1440, height: 920 })
  await d.getByRole('button', { name: '关闭' }).click()
  const result = await page.evaluate(async (canvas) => {
    const { referenceScene } = await import('/src/shootset/previs.ts')
    const { currentAccount } = await import('/src/creative-canvas/editor/api.ts')
    const { setup } = await import('/src/shootcamera/session.ts')
    const g = JSON.parse(localStorage.getItem('fixture.' + currentAccount() + '.' + canvas))
    const { scene, request } = await referenceScene(canvas, g, 2)
    const next = await referenceScene(canvas, { ...g, scene }, 0)
    const { doc, marker } = request.source
    const selected = setup(doc, marker)
    return {
      engine: doc.scene.render.engine,
      shared: next.scene.doc === scene.doc,
      markers: doc.scene.timeline.markers.length,
      prop: selected.initial.take.gear.map((v) => [v.kind, v.side]),
      other: setup(doc, next.request.source.marker).initial.take.gear.length,
    }
  }, canvas)
  assert.deepEqual(result, {
    engine: 'realtime_gi',
    shared: true,
    markers: 5,
    prop: [['直剑', 'left']],
    other: 0,
  })
  assert.deepEqual(errors, [])
  console.log(result)
} finally {
  await browser.close()
}
