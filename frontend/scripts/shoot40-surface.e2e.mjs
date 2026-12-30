// Observe the actual perspective camera used by the shared live renderer.
// Neither the document nor the projection code is changed by this test.
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { testStudio } from './shoot34-harness.mjs'
import { demoURL } from '../src/shootdemo/entry.ts'

const url = process.argv[2]
assert.equal(process.env.EXPO_DEMO, 'v40')
assert.ok(url?.startsWith(demoURL('v40') + '#/creative/canvases/cccv_') && url.includes('?rehearse=cwdoc_'))
const observe = async (page) => {
  await page.route(/\/src\/shootphoto\/LiveCamera\.tsx(\?|$)/, async (route) => {
    const res = await route.fetch()
    try {
      const source = await res.text()
      const anchor = 'c.updateMatrixWorld();'
      assert.ok(source.includes(anchor))
      await route.fulfill({
        response: res,
        body: source.replace(anchor, anchor + '\n globalThis.lens40 = {c,doc,snapshot,lens};'),
      })
    } finally {
      await res.dispose()
    }
  })
}
await testStudio(
  '摄影机监看投影',
  async ({ page, ph, read, ready, click, shot, writes, until }) => {
    const doc = url.split('?rehearse=')[1]
    const before = await read(doc)
    await page.goto(url)
    await ready()
    const rows = []
    for (const [i, m] of before.scene.timeline.markers.entries()) {
      const item = ph.locator('.ph-strip button[aria-label^="查看"]').nth(i)
      if ((await item.getAttribute('aria-pressed')) !== 'true') await item.click()
      await until(
        () => page.evaluate((id) => globalThis.lens40?.doc.scene.timeline.markers[0].id === id, m.id),
        '监看没有切镜',
      )
      await ready()
      await click('机位')
      await ph.getByRole('button', { name: '拖动构图锚点' }).waitFor()
      const r = await page.evaluate(async (id) => {
        const { c, snapshot, lens } = globalThis.lens40
        const { docToView } = await import('/src/creative-scene/space.ts')
        const tracking = performance
          .getEntriesByType('resource')
          .find((e) => new URL(e.name).pathname === '/src/creative-scene/rig/tracking.ts')?.name
        const { trackingOf } = await import(tracking ?? '/src/creative-scene/rig/tracking.ts')
        const o = snapshot.objects.find((o) => o.id === id)
        const info = trackingOf(o)
        if (!info?.point) throw Error(info?.error ?? '监看缺少目标')
        const xy = info.point.clone().applyQuaternion(docToView).project(c)
        const frame = document.querySelector('.ph-monitor .ph-film').getBoundingClientRect()
        const handle = document.querySelector('.ph-monitor .ct-composer .ct-dot').getBoundingClientRect()
        const dx = frame.left + ((xy.x + 1) * frame.width) / 2 - handle.left - handle.width / 2
        const dy = frame.top + ((1 - xy.y) * frame.height) / 2 - handle.top - handle.height / 2
        const main = document.querySelector('.ph-stageview canvas')
        const film = document.querySelector('.ph-monitor canvas[data-live]')
        if (!window.show40) window.show40 = { main, film }
        return {
          width: frame.width,
          height: frame.height,
          mm: lens.optics.focalMM,
          anchor: o.tracking.anchor,
          driftPx: Math.hypot(dx, dy),
          depth: lens.optics.focusM,
          diff: Math.abs(lens.optics.focusM - o.camera.focus),
          reused: !!main && !!film && window.show40.main === main && window.show40.film === film,
          visible: xy.z > 0 && xy.z < 1,
        }
      }, m.camera_object_id)
      rows.push(r)
      console.log(m.name, JSON.stringify(r))
      assert.ok(r.reused && r.visible)
      assert.ok(r.diff < 1e-6 && r.driftPx < 2)
      await shot('monitor-' + (i + 1))
    }
    assert.equal(rows.length, 3)
    if (process.env.QA_SHOTS)
      writeFileSync(process.env.QA_SHOTS + '/monitor.json', JSON.stringify(rows, null, 2))
    assert.equal((await read(doc)).revision, before.revision)
    assert.deepEqual(writes, [])
  },
  observe,
)
