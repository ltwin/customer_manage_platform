import { studio, range, write } from './shoot38-studio.mjs'
import { general } from './shoot38-set.mjs'
import assert from 'node:assert/strict'

// Compare screen-normalized turns, push direction and travel across both
// viewports. Merely checking that a view changed misses inverted drags.
await studio('P1-compare', async (h) => {
  const { open, page, ph, snap, click, keys, ready, enter, until } = h
  const { doc } = await open()
  const baseline = await snap()
  const result = []
  const readNative = () =>
    page.evaluate(() => {
      const { handle } = globalThis.edit38
      const eye = handle.current.captureViewLock()
      const { position, target } = eye
      const [x, y, z] = position.map((p, i) => p - target[i])
      return {
        target: [target[0], target[2], -target[1]],
        yaw: (Math.atan2(x, -y) * 180) / Math.PI,
        elevation: (Math.atan2(z, Math.hypot(x, y)) * 180) / Math.PI,
        distance: eye.ortho ? eye.viewHeight / (eye.zoom * 2 * Math.tan(Math.PI / 8)) : Math.hypot(x, y, z),
        ortho: eye.ortho,
      }
    })
  const diff = (a, b, height) => {
    // Each surface has its own height and therefore a different absolute
    // azimuth after the turn. Compare in the local right/up camera basis.
    const az = (a.yaw * Math.PI) / 180,
      el = (a.elevation * Math.PI) / 180
    const [x, y, z] = b.target.map(
      (v, i) => ((v - a.target[i]) * height) / (a.distance * 2 * Math.tan(Math.PI / 8)),
    )
    return {
      yaw: ((b.yaw - a.yaw) * height) / 360,
      up: ((b.elevation - a.elevation) * height) / 360,
      scale: b.distance / a.distance,
      move: (range(b.target, a.target) * height) / (a.distance * 2 * Math.tan(Math.PI / 8)),
      shift: [
        x * Math.cos(az) - z * Math.sin(az),
        y * Math.cos(el) - (x * Math.sin(az) + z * Math.cos(az)) * Math.sin(el),
      ],
    }
  }
  const move = async (box, key) => {
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
    const opt = key === 'Alt' ? { key } : { button: 'middle', key }
    const delta = key === 'Control' ? [0, 55] : [27, 13]
    if (opt.key) await page.keyboard.down(opt.key)
    await page.mouse.move(x, y)
    await page.mouse.down({ button: opt.button ?? 'left' })
    await page.mouse.move(x + delta[0], y + delta[1], { steps: 10 })
    await page.mouse.up({ button: opt.button ?? 'left' })
    if (opt.key) await page.keyboard.up(opt.key)
    await page.waitForTimeout(720)
  }
  for (const ortho of [false, true]) {
    await click('聚焦人物')
    if (((await snap()).projection[15] === 1) !== ortho) await keys('5')
    const photoBox = await ph.locator('.ph-stageview').boundingBox()
    const items = []
    for (const key of ['Alt', null, 'Control', 'Shift']) {
      const start = await snap()
      await move(photoBox, key)
      const end = await snap('摄影师 ' + key)
      assert.deepEqual(start.objects, end.objects)
      assert.equal(end.past, baseline.past)
      items.push({ key, photo: diff(start.free, end.free, start.h) })
    }
    await click('聚焦人物')
    const box = await general(h)
    await until(async () => (await readNative()).ortho === ortho)
    await page.waitForTimeout(550)
    for (const it of items) {
      const start = await readNative()
      await move(box, it.key)
      const end = await readNative()
      it.general = diff(start, end, box.height)
      result.push({ ortho, ...it })
      console.log(
        ortho,
        it.key,
        JSON.stringify([it.general, it.photo], (k, v) => (typeof v === 'number' ? +v.toFixed(4) : v)),
      )
      write('compare', result)
    }
    await enter()
    await ready()
    assert.equal((await h.read(doc)).revision, baseline.revision)
  }
  for (const { ortho, key, photo: a, general: b } of result) {
    const name = String(key) + (ortho ? ' 正交' : ' 透视')
    if (key === 'Control') {
      assert.ok(a.scale < 0.91 && b.scale < 0.91, name)
      assert.ok(Math.abs(a.scale - b.scale) < 0.045, name)
    } else if (key === 'Shift') {
      assert.ok(a.move > 20 && b.move > 20, name)
      assert.ok(range(a.shift, b.shift) < 1.5 && range(a.shift, [-27, 13]) < 0.25, name)
    } else {
      assert.ok(a.yaw < 0 && a.up > 0, name)
      assert.ok(Math.abs(a.yaw - b.yaw) < 1.5 && Math.abs(a.up - b.up) < 1.5, name)
    }
  }
})
