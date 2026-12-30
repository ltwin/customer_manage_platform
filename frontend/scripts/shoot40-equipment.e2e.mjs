import assert from 'node:assert/strict'
import { withTrackingSet } from './shoot40-studio.mjs'
import { general } from './shoot38-set.mjs'

// One isolated set, the same shared device, actual camera, overlays and prop import.
await withTrackingSet('equipment', async (h) => {
  const { page, ph, click, btn, lighting, doc, primary, old, shot, camera, ready, read, keys, until, settle, back } = h
  await lighting()
  await click('影棚全景')
  await ready()
  if (process.env.QA_PHASE === 'props') return props(h)
  const inspect = async (label) => {
    await settle()
    const state = await page.evaluate(({ lamp, camera }) => {
      const stage = globalThis.probe38.s.memory.viewport.stage
      const { scene, generation } = stage.device.getState()
      function item(id) {
        const root = scene.getObjectByName(id)
        const ids = [], markers = [], emitters = []
        root?.traverseVisible((p) => {
          if (p.isMesh && p.material.visible && p.layers.isEnabled(30)) {
            if (p.castShadow || p.receiveShadow || p.layers.isEnabled(0)) throw Error('器材进入成像层')
            ids.push(p.id)
          }
          if (p.isLine && p.layers.isEnabled(30)) markers.push(p.name || 'line')
          if (p.isLight) emitters.push(p.uuid)
        })
        return { ids, markers, emitters }
      }
      const bodies = [], cones = []
      scene.traverseVisible((p) => {
        if (p.name === 'camera-body') bodies.push(p.id)
        if (p.name === 'camera-frustum') cones.push(p.id)
      })
      return { lamp: item(lamp), camera: item(camera), generation, bodies, cones,
        through: stage.frame.getState()?.through ?? globalThis.edit38.ui.getState().cameraView,
        past: globalThis.edit38.projected.past.length }
    }, { lamp: primary.id, camera })
    console.log(label, state.generation, '灯件', state.lamp.ids.length, '相机件', state.camera.ids.length,
      '灯线', state.lamp.markers.length, '机身', state.bodies.length, '视锥', state.cones.length)
    return state
  }
  const first = await inspect('摄影')
  assert.ok(first.lamp.ids.length > 12 && first.camera.ids.length > 12)
  assert.equal(first.bodies.length, 1)
  assert.equal(first.cones.length, 0)
  assert.ok(first.lamp.emitters.length)
  await btn('影棚选择 摄影机').waitFor()
  assert.equal(await ph.locator('.ph-tag').evaluateAll((tags) => {
    const rects = tags.map((tag) => tag.getBoundingClientRect())
    return rects.some((a, i) => rects.slice(i + 1).some((b) =>
      a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom))
  }), false)
  await shot('studio')
  const clean = async (label) => {
    const s = await inspect(label)
    assert.deepEqual(s.lamp.emitters, first.lamp.emitters)
    assert.deepEqual([s.lamp.ids, s.lamp.markers, s.bodies, s.cones], [[], [], [], []])
    assert.equal(s.generation, first.generation)
  }
  await click('显示器材')
  await clean('隐藏')
  assert.equal(await ph.locator('.ph-tag,.ph-lift').count(), 0)
  await shot('hidden')
  await click('显示器材')
  await click('机位视角')
  await clean('摄影取景')
  await shot('through')
  await click('自由观察')
  const returned = await inspect('退出取景')
  assert.deepEqual(returned.camera.ids, first.camera.ids)
  assert.equal(returned.cones.length, 1)
  await shot('lens')
  await general(h)
  const wire = await inspect('通用')
  assert.equal(wire.generation, first.generation)
  assert.equal(wire.bodies.length + wire.lamp.ids.length, 0)
  assert.ok(wire.lamp.markers.includes('area-outline') && wire.cones.length >= 1)
  const generalUI = page.locator('.cc-scene-editor')
  const close = generalUI.getByRole('button', { name: /关闭提示/ }).first()
  if (await close.isVisible()) await close.click()
  await shot('wire')
  const overlays = generalUI.getByRole('button', { name: '显示叠加层', exact: true })
  await overlays.click()
  await clean('关闭叠加')
  await overlays.click()
  await generalUI.focus()
  await keys('0')
  await until(() => page.evaluate(() => globalThis.edit38.ui.getState().cameraView))
  await clean('通用取景')
  await keys('0')
  await back()
  const again = await inspect('回摄影')
  assert.equal(again.generation, first.generation)
  assert.deepEqual(again.lamp.ids, first.lamp.ids)
  assert.deepEqual(again.camera.ids, first.camera.ids)
  assert.equal(again.past, first.past)
  assert.equal((await read(doc)).revision, old.revision)
  console.log('同一设备和网格，无版本、历史或照明变更')
  if (process.env.QA_PHASE !== 'views') await props(h)
})

async function props(h) {
  const { page, ph, click, btn, lighting, doc, old, shot, camera, ready, read, keys, until, back } = h
  const generalUI = page.locator('.cc-scene-editor')
  await lighting()
  await btn('影棚选择 灯 1').click({ button: 'right' })
  await ph.getByRole('menuitem', { name: '创建为场景道具' }).click()
  console.log('提交灯具道具')
  const getProps = async (n) => until(async () => {
    const next = await read(doc)
    const props = next.scene.objects.filter((o) => o.name.endsWith(' · 道具'))
    if (props.length !== n) return
    assert.deepEqual(next.scene.timeline, old.scene.timeline)
    for (const o of old.scene.objects.filter((o) => o.light || o.camera))
      assert.deepEqual(next.scene.objects.find((x) => x.id === o.id), o)
    for (const p of props) {
      assert.equal(p.kind, 'model_instance')
      assert.ok(!p.camera && !p.light && next.models[p.model.content_revision_id]?.usable)
    }
    return props
  }, '道具数量未达到 ' + n)
  const [lamp] = await getProps(1)
  console.log('已保存灯具道具')
  await until(() => page.evaluate((id) => globalThis.probe38.s.current?.id === id, lamp.id))
  await ready()
  await shot('light-prop')
  await general(h)
  console.log('通用右键')
  const row = generalUI.locator('[data-object-id="' + camera + '"]').first()
  await row.click({ button: 'right' })
  await page.getByRole('menuitem', { name: '创建为场景道具' }).click()
  console.log('提交相机道具')
  const both = await getProps(2)
  console.log('双入口道具已保存', both.map((o) => o.name))
  await generalUI.focus()
  await keys('Control+z')
  assert.equal((await getProps(1))[0].id, lamp.id)
  await keys('Control+Shift+z')
  await getProps(2)
  await back()
  await click('影棚全景')
  await click('显示器材')
  await ready()
  await shot('props')
  console.log('道具单步撤销与恢复通过')
}
