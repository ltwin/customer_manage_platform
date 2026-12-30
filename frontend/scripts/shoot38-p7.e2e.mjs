import { studio, range, write } from './shoot38-studio.mjs'
import assert from 'node:assert/strict'
await studio('P7', async (h) => {
  const { open, page, click, snap, shot, ph, btn, ready, drag, keys, settle, until } = h
  await open()
  const hand = (await snap()).xy.rightHand
  await page.mouse.click(...hand)
  await click('侧视')
  const point = btn('侧视调整右手')
  await point.waitFor()
  const paper = ph.locator('.pv-depth canvas')
  await until(() => paper.evaluate((c) => c.width !== 300 && c.height !== 150))
  const start = await snap('侧视')
  const pixels = () =>
    paper.evaluate((c) =>
      [...c.getContext('2d').getImageData(0, 0, c.width, c.height).data].reduce((a, b) => a + b, 0),
    )
  const from = await pixels()
  await shot('start')
  const b = await point.boundingBox()
  const next = await drag([b.x + b.width / 2, b.y + b.height / 2], [-6, 0], { tag: '侧视移腕' })
  await settle()
  await until(async () => (await pixels()) !== from, '侧窗画面未更新')
  const to = await pixels()
  console.log('纵深变化', next.points.rightHand[2] - start.points.rightHand[2], from, to)
  assert.notEqual(from, to)
  assert.deepEqual(next.cam, start.cam)
  assert.deepEqual(next.projection, start.projection)
  assert.deepEqual(
    next.objects.find((o) => o.camera),
    start.objects.find((o) => o.camera),
  )
  assert.equal(next.past, start.past + 1)
  assert.ok(next.points.rightHand[2] - start.points.rightHand[2] > 0.02)
  await shot('reach')
  await keys('Control+z')
  await ready()
  const undo = await snap('退回')
  assert.ok(range(undo.points.rightHand, start.points.rightHand) < 0.0001)
  assert.deepEqual(start.cam, undo.cam)
  await point.focus()
  await keys('ArrowLeft')
  await settle()
  const keyboard = await snap('键盘')
  assert.ok(range(keyboard.points.rightHand, start.points.rightHand) > 0.004)
  await keys('Control+z')
  await ready()
  await click('关闭侧视')
  assert.equal(await paper.count(), 0)
  const layouts = []
  for (const width of [1440, 1280, 1080, 850, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 890 })
    await page.waitForTimeout(300)
    const layout = await ph.evaluate((d) => {
      const out = { width: innerWidth, height: innerHeight }
      for (const k of [
        '.ph-area',
        '.ph-top',
        '.ph-stage',
        '.ph-stageview',
        '.ph-tools',
        '.ph-undo',
        '.ph-monitor',
        '.ph-bottom',
        '.ph-layout',
        '.ph-scene-tools',
        '.ph-view-switch',
        '.ph-tools .pr-scroll',
        '.ph-tools .pv-focus',
      ]) {
        const el = d.querySelector(k)
        if (!el) continue
        const b = el.getBoundingClientRect()
        out[k] = [b.x, b.y, b.width, b.height, el.scrollWidth - el.clientWidth]
      }
      const wrist = d.querySelector('.ph-stage [aria-label="拖动右手"]')
      out.hit = wrist.getBoundingClientRect().width
      return out
    })
    layouts.push(layout)
    console.log(width, '场景/顶栏溢出', layout['.ph-stageview'], layout['.ph-top'].at(-1))
    await shot('width-' + width)
    assert.ok(layout['.ph-area'][4] < 2)
    assert.ok(layout['.ph-tools .pr-scroll'][4] < 3)
    assert.ok(layout['.ph-stageview'][2] >= 300)
    if (width >= 850) {
      const combo = ph.getByRole('combobox', { name: '移动关节', exact: true })
      await combo.click()
      const options = page.getByRole('option', { name: '右手', exact: true }).first()
      const trigger = await combo.boundingBox(),
        menu = await options.boundingBox()
      assert.ok(
        menu && Math.abs(menu.x - trigger.x) < 16 && Math.abs(menu.y - trigger.y) < 320,
        JSON.stringify({ menu, trigger }),
      )
      await shot('menu-' + width)
      await keys('Escape')
    } else {
      await click('切换调整面板')
      await shot('phone-view')
      await click('切换调整面板')
    }
  }
  write('layout', layouts)
})
