import { withTrackingSet, diff, close, aim } from './shoot40-studio.mjs'
import assert from 'node:assert/strict'
await withTrackingSet('dual', async (h) => {
  const {
    page,
    doc,
    primary,
    ready,
    lighting,
    probe,
    standard,
    back,
    act,
    shot,
    keys,
    read,
    until,
    field,
    click,
    dragHandle,
  } = h
  await lighting()
  const first = await probe('panel')
  assert.equal(first.selection, primary.id)
  aim(first)
  await shot('photo')
  await field('输入灯面旋转', 42)
  const rolled = await probe('roll')
  assert.equal(rolled.serialized.roll_deg, 42)
  aim(rolled)
  await keys('g x 1 Enter')
  const moved = await probe('G photo')
  aim(moved)
  close(moved.at, [first.at[0] + 1, ...first.at.slice(1)])
  await standard()
  const native = await probe('general')
  assert.equal(native.selection, primary.id)
  close(native.at, moved.at)
  close(native.rotation, moved.rotation)
  await shot('general')
  await act('暂停约束')
  const paused = await probe('paused')
  assert.equal(paused.serialized.disabled, true)
  close(paused.rotation, paused.raw.rotation)
  await act('启用约束')
  const resume = await probe('enabled')
  close(resume.rotation, native.rotation)
  await field('输入影响权重', 50)
  const half = await probe('half')
  assert.ok(half.direction > 0 && half.direction < paused.direction)
  await field('输入影响权重', 100)
  await page.locator('.cc-scene-editor').first().focus()
  await keys('g z 1 Enter')
  const higher = await probe('G general')
  aim(higher)
  close(higher.at, [native.at[0], native.at[1] + 1, native.at[2]])
  await keys('r z 1 5 Enter')
  const turned = await probe('R general')
  assert.ok(turned.serialized.rotation_offset && turned.direction > 0.01)
  await keys('Control+z')
  const undo = await probe('undo R')
  close(undo.rotation, higher.rotation)
  const count = undo.past
  await dragHandle('拖动跟踪目标', 14, 7, true)
  const cancelled = await probe('cancel general drag')
  close(cancelled.point, undo.point)
  assert.equal(cancelled.past, count)
  await dragHandle('拖动跟踪目标', 21, 0)
  const shift = await probe('offset')
  aim(shift)
  assert.equal(shift.past, count + 1)
  assert.ok(diff(shift.point, higher.point) > 0.01)
  await back()
  const backIn = await probe('return')
  close(backIn.point, shift.point)
  close(backIn.rotation, shift.rotation)
  await act('固定朝向')
  const fixed = await probe('freeze')
  close(fixed.rotation, shift.rotation)
  assert.ok(!fixed.serialized?.mode)
  await keys('Control+z')
  const restored = await probe('undo photo')
  close(restored.point, shift.point)
  const revision = (await read(doc)).revision
  await click('更新本镜')
  await until(async () => (await read(doc)).revision !== revision)
  await ready()
  await page.reload()
  await ready()
  await lighting()
  const again = await probe('reopen')
  close(again.at, restored.at)
  close(again.rotation, restored.rotation)
  aim(again)
})
