import { withTrackingSet, diff, aim, close } from './shoot40-studio.mjs'
import assert from 'node:assert/strict'
await withTrackingSet('lamp', async (h) => {
  const {
    page,
    ph,
    click,
    act,
    probe,
    shot,
    lighting,
    field,
    keys,
    settle,
    dragHandle,
    snap,
    drag,
    read,
    doc,
  } = h
  const start = await snap()
  await lighting()
  const before = await probe('initial')
  aim(before)
  await act('固定朝向')
  const fixed = await probe('fixed')
  close(fixed.rotation, before.rotation)
  await field('输入高度', before.at[1] + 0.25)
  const raised = await probe('raise')
  close(raised.rotation, before.rotation)
  assert.ok(Math.abs(raised.at[1] - before.at[1] - 0.25) < 0.01)
  await act('跟踪目标')
  const head = await probe('head')
  assert.equal(head.serialized.target.bone, 'head')
  aim(head)
  await ph.getByLabel('跟踪部位', { exact: true }).click()
  await page.getByRole('option', { name: '右肩', exact: true }).click()
  const shoulder = await probe('shoulder')
  assert.equal(shoulder.serialized.target.bone, 'rightShoulder')
  aim(shoulder)
  await ph.locator('summary').filter({ hasText: '目标偏移' }).click()
  await field('输入前后', 30)
  const feather = await probe('feather')
  aim(feather)
  assert.ok(Math.abs(diff(feather.point, shoulder.point) - 0.3) < 0.00001)
  await field('输入灯面旋转', 65)
  const face = await probe('roll')
  aim(face)
  assert.equal(face.serialized.roll_deg, 65)
  close(face.point, feather.point)
  assert.ok(diff(face.rotation, feather.rotation) > 0.1)
  await click('影棚全景')
  await shot('feather')
  const dst = ph.locator('[aria-label="顶视图选择 灯 1"] circle').first()
  const spot = await dst.boundingBox()
  await drag([spot.x + spot.width / 2, spot.y + spot.height / 2], [13, 15])
  const slid = await probe('plan')
  aim(slid)
  assert.equal(slid.serialized.roll_deg, 65)
  assert.ok(diff(slid.at, face.at) > 0.02)
  await click('聚焦人物')
  await click('人物属性')
  assert.equal(await ph.getByRole('button', { name: '站位', exact: true }).getAttribute('aria-pressed'), 'true')
  await field('输入横向', 0.27)
  const moved = await probe('move')
  aim(moved)
  assert.ok(diff(moved.point, slid.point) > 0.2)
  close(moved.at, slid.at)
  await lighting()
  await act('拾取跟踪目标')
  await page.keyboard.press('Escape')
  await settle()
  const cancel = await probe('cancel pick')
  close(cancel.point, moved.point)
  await click('聚焦人物')
  const rig = await snap()
  await act('拾取跟踪目标')
  await page.mouse.click(...rig.xy.chest)
  await ph.locator('.ct-guide[data-pick=true]').waitFor({ state: 'hidden' })
  const picked = await probe('surface')
  aim(picked)
  assert.equal(picked.serialized.target.object_id, start.actor)
  assert.ok(diff(picked.point, moved.point) > 0.05)
  await dragHandle('拖动跟踪目标', 15, 10, true)
  const cancelled = await probe('escape')
  close(cancelled.point, picked.point)
  await dragHandle('拖动跟踪目标', 19, -17)
  const final = await probe('drag')
  aim(final)
  assert.ok(diff(final.point, picked.point) > 0.02)
  await keys('Control+z')
  close((await probe('undo drag')).point, picked.point)
  await click('测光表')
  await ph.getByLabel('综合测光').waitFor()
  await shot('meter')
  assert.equal((await read(doc)).revision, start.revision)
})
