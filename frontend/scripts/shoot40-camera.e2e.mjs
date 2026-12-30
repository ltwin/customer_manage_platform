import { withTrackingSet, close, framed } from './shoot40-studio.mjs'
import assert from 'node:assert/strict'
await withTrackingSet('framing', async (h) => {
  const {
    page,
    ph,
    doc,
    click,
    act,
    shot,
    keys,
    settle,
    ready,
    read,
    standard,
    back,
    probe,
    field,
    dragHandle,
    until,
    camera,
  } = h
  const look = async (name) => {
    const out = await probe(name, 'camera')
    framed(out)
    return out
  }
  await click('机位')
  const first = await look('start')
  await act('固定朝向')
  const stationary = await probe('lock direction', 'camera')
  close(stationary.rotation, first.rotation)
  assert.ok(stationary.serialized.focus)
  const tripod = await ph.locator('[aria-label="顶视图选择 摄影机"] circle').first().boundingBox()
  assert.ok(tripod)
  await h.drag([tripod.x + tripod.width / 2, tripod.y + tripod.height / 2], [13, -12])
  const translated = await probe('plan, fixed direction', 'camera')
  assert.ok(Math.hypot(...stationary.at.map((x, i) => translated.at[i] - x)) > 0.01)
  close(translated.rotation, stationary.rotation)
  assert.notEqual(translated.depth, stationary.depth)
  await keys('Control+z')
  close((await probe('undo plan', 'camera')).at, stationary.at)
  await keys('Control+z')
  close((await look('resume aim')).anchor, first.anchor)
  await act('构图左上')
  const thirds = await look('thirds')
  close(thirds.anchor, [1 / 3, 1 / 3])
  await field('输入荷兰角', 17)
  const tilted = await look('roll')
  close(tilted.anchor, thirds.anchor)
  close(tilted.at, first.at)
  assert.equal(tilted.serialized.roll_deg, 17)
  await shot('thirds')
  await dragHandle('拖动构图锚点', 29, 14, true)
  close((await look('cancel')).anchor, thirds.anchor)
  const rect = await ph.locator('.ph-screen .ph-film').boundingBox()
  await dragHandle('拖动构图锚点', 15, -11)
  const moved = await look('drag')
  close(moved.anchor, [1 / 3 + 15 / rect.width, 1 / 3 - 11 / rect.height], 0.012)
  assert.equal(moved.past, tilted.past + 1)
  await keys('Control+z')
  close((await look('undo')).anchor, thirds.anchor)
  await keys('Control+Shift+z')
  close((await look('redo')).anchor, moved.anchor)
  for (const aspect of ['16:9', '21:9', '2:3']) {
    await ph.getByLabel('取景画幅', { exact: true }).selectOption(aspect)
    await ph.getByLabel('取景焦距', { exact: true }).selectOption(aspect === '2:3' ? '35' : '50')
    await ready()
    const step = await look(aspect)
    close(step.anchor, moved.anchor)
    assert.equal(step.serialized.roll_deg, 17)
  }
  const previous = await look('before translation')
  await keys('g x 1 Enter')
  const dolly = await look('move camera')
  close(dolly.at, [previous.at[0] + 1, ...previous.at.slice(1)])
  await ph.getByLabel('对焦部位', { exact: true }).click()
  await page.getByRole('option', { name: '左手', exact: true }).click()
  const focus = await look('focus')
  close(focus.rotation, dolly.rotation)
  close(focus.at, dolly.at)
  assert.ok(Math.abs(focus.depth - dolly.depth) > 0.005)
  await ph.getByRole('checkbox', { name: '跟随移动' }).check()
  const follow = await look('bind')
  close(follow.at, focus.at)
  await click('人物属性')
  assert.equal(await ph.getByRole('button', { name: '站位', exact: true }).getAttribute('aria-pressed'), 'true')
  await field('输入横向', 0.32)
  const shifted = await look('follow')
  close(
    shifted.at.map((x, i) => x - follow.at[i]),
    shifted.hero.map((x, i) => x - follow.hero[i]),
  )
  await click('机位')
  await ph.getByRole('checkbox', { name: '跟随移动' }).uncheck()
  close((await look('release follow')).at, shifted.at)
  await standard()
  const native = await look('general')
  close(native.at, shifted.at)
  await act('构图右上')
  const right = await look('right')
  close(right.anchor, [2 / 3, 1 / 3])
  await shot('camera-general')
  await back()
  const final = await look('return')
  close(final.anchor, right.anchor)
  const rev = (await read(doc)).revision
  await click('更新本镜')
  await until(async () => (await read(doc)).revision !== rev)
  await ready()
  await page.reload()
  await ready()
  await click('机位')
  const reopened = await look('reloaded')
  assert.equal(reopened.selection, camera)
  close(reopened.at, final.at)
  close(reopened.rotation, final.rotation)
  close(reopened.anchor, right.anchor)
  await shot('portrait')
  await settle()
})
