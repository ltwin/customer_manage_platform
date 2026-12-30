import assert from 'node:assert/strict'
import { studio } from './shoot38-studio.mjs'
await studio('P5b', async (h) => {
  const { page, open, click, snap, ph, keys, shot } = h
  await open()
  const st = await snap('双手重叠')
  const blade = st.holds[0].id
  const p = await page.evaluate(async () => {
    const { s, c, device, w, h, surface } = globalThis.probe38
    const { atFrame } = await import('/src/creative-scene/rig/relations.ts')
    const o = s.scene.objects.find((o) => o.name === '大剑')
    const link = atFrame(o.bone_links, s.b.shot.frame)
    const r = surface.current.getBoundingClientRect()
    for (const slot of [link.driver, ...link.targets]) {
      const origin = c.position.clone().fromArray(slot.point).applyMatrix4(s.world(o.id)).project(c)
      for (const dx of [0, 4, -4, 7, -7])
        for (const dy of [0, -4, 5]) {
          const x = origin.x + (2 * dx) / w,
            y = origin.y + (2 * dy) / h
          const results = device.current.hits(c, { x, y })
          if (results.some((a) => a.id === o.id) && results.some((a) => a.part === slot.bone)) {
            return [r.left + ((1 + x) * w) / 2, r.top + ((1 - y) * h) / 2]
          }
        }
    }
  })
  assert.ok(p)
  const openChoice = async () => {
    await page.mouse.click(...p, { button: 'right' })
    const all = await ph.locator('.pv-context [role=menuitem]').allTextContents()
    console.log(all)
    assert.ok(all.some((a) => a === '大剑') && all.some((a) => a.includes('手')))
  }
  await openChoice()
  await shot('palm')
  await ph.getByRole('menuitem', { name: '大剑', exact: true }).click()
  assert.equal((await snap('选剑')).picked, blade)
  await openChoice()
  await ph.locator('.pv-context [role=menuitem]').filter({ hasText: '手' }).first().click()
  const current = await snap('选手')
  assert.equal(current.picked, st.actor)
  assert.deepEqual(current.objects, st.objects)
  assert.equal(current.past, st.past)
  await click('影棚全景')
  await keys('Home 1')
})
