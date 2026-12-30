// Verify the live scene, not just matching canvas sizes. No document edits.
import { testStudio } from './shoot34-harness.mjs'
import { demoURL } from '../src/shootdemo/entry.ts'
import { strict as assert } from 'node:assert'
import { writeFileSync } from 'node:fs'
const link = process.argv[2]
assert.equal(process.env.EXPO_DEMO, 'v39')
assert.ok(link?.startsWith(demoURL('v39') + '#/creative/canvases/cccv_') && link.includes('?rehearse=cwdoc_'))
await testStudio('同场景的双视图', async ({ page, ph, click, shot, ready, enter, writes }) => {
  await page.goto(link)
  await ready()
  await page.waitForFunction(
    () => [...document.querySelectorAll('.ph-strip .ph-proof canvas')].every((c) => c.dataset.ready === 'true'),
    null,
    { timeout: 60000 },
  )
  const errors = []
  page.on('console', (e) => {
    if (
      /validation error|destroyed (texture|buffer)|\binvalid (texture|buffer|render)|uncaught error|device lost|GPUValidationError/i.test(
        e.text(),
      )
    )
      errors.push(e.text().slice(0, 128))
  })
  await page.evaluate(async () => {
    const dep = performance
      .getEntriesByType('resource')
      .find((t) => t.name.includes('/creative-scene/render/sceneRenderer.ts')).name
    const { SceneRenderer } = await import(dep)
    const p = SceneRenderer.prototype,
      r = p.render
    const ids = new WeakMap()
    let n = 0
    const id = (o) => (o ? ids.get(o) || (ids.set(o, ++n), n) : null)
    window.census = []
    window.shotPane = document.querySelector('.ph-monitor canvas[data-live]')
    window.stagePane = document.querySelector('.ph-stageview canvas')
    p.render = function (camera, frame) {
      const ok = r.call(this, camera, frame)
      const out = this.gpu.renderer.domElement
      if (!ok || (out !== window.stagePane && out !== window.shotPane)) return ok
      const role = out === window.stagePane ? 'stage' : 'film'
      const prev = census.findLast((e) => e.role === role)
      if (!prev || prev.time < performance.now() - 125) {
        const skeletons = [],
          lights = [],
          meshes = []
        this.scene.traverse((o) => {
          if (o.isSkinnedMesh) skeletons.push([id(o), id(o.skeleton)])
          if (o.isLight && o.userData.baseIntensity !== undefined) lights.push(id(o))
          if (o.userData.objectID) meshes.push(id(o))
        })
        census.push({
          role,
          time: performance.now(),
          scene: id(this.scene),
          gpu: id(this.gpu),
          device: id(this.gpu.renderer.backend.device),
          camera: id(camera),
          renderer: id(this),
          engine: frame.engine,
          shader: this.built?.key,
          skeletons,
          lights,
          meshes,
        })
      }
      return ok
    }
  })
  const check = async (label) => {
    const [a, b] = await page.evaluate(() => ['stage', 'film'].map((x) => census.findLast((v) => v.role === x)))
    console.log(
      label,
      a?.scene,
      b?.scene,
      a?.gpu,
      b?.gpu,
      a?.camera,
      b?.camera,
      b?.skeletons,
      b?.lights,
      b?.shader,
    )
    assert.ok(a && b && a.device && a.skeletons.length && b.lights.length > 1)
    for (const k of ['scene', 'gpu', 'device', 'skeletons', 'lights', 'meshes'])
      assert.deepEqual(a[k], b[k], label + ' ' + k)
    assert.notEqual(a.camera, b.camera)
    assert.equal(b.engine, 'realtime_gi')
    assert.match(b.shader, /\+probes/)
  }
  const native = page.locator('.cc-scene-editor')
  const film = page.locator('.cc-shot-monitor')
  const switchNative = async () => {
    await click('通用模式')
    await ph.waitFor({ state: 'detached' })
    await native.getByRole('button', { name: '分镜监看', exact: true }).waitFor()
  }
  await switchNative()
  await native.getByRole('button', { name: '分镜监看', exact: true }).click()
  const waitNative = async () => {
    await film.locator('canvas[data-live]').waitFor({ timeout: 9000 })
    await page.waitForFunction(
      () => document.querySelector('.cc-shot-monitor')?.getAttribute('aria-busy') === 'false',
      null,
      { timeout: 40000 },
    )
    assert.ok(await page.evaluate(() => shotPane === document.querySelector('.cc-shot-monitor canvas')))
  }
  await waitNative()
  await check('通用')
  await shot('native')
  await enter()
  await ready()
  await check('摄影师')
  await shot('photo')
  const pn = ph.locator('.ph-strip button[aria-label^="查看"]')
  for (const i of [1, 2, 0]) {
    await pn.nth(i).click()
    await page.waitForFunction(
      (i) =>
        document.querySelectorAll('.ph-strip button[aria-label^="查看"]')[i]?.getAttribute('aria-pressed') ===
        'true',
      i,
    )
    await ready()
    await check('镜头 ' + (i + 1))
    const sc = ph.locator('.ph-monitor canvas[data-live]').first()
    assert.ok(await sc.evaluate((c) => window.shotPane === c))
    await sc.screenshot({ path: process.env.QA_SHOTS + '/camera-' + i + '.png' })
  }
  await switchNative()
  await waitNative()
  await native.getByRole('button', { name: '关闭分镜监看' }).click()
  const count = () => page.evaluate(() => census.filter((e) => e.role === 'film').length)
  const frozen = await count()
  await page.waitForTimeout(500)
  assert.equal(await count(), frozen)
  await enter()
  await ready()
  assert.ok(
    await page.evaluate(
      () =>
        shotPane === document.querySelector('.ph-monitor canvas[data-live]') &&
        stagePane === document.querySelector('.ph-stageview canvas'),
    ),
  )
  assert.deepEqual(writes, [])
  assert.deepEqual(errors, [])
  writeFileSync(
    process.env.QA_SHOTS + '/census.json',
    JSON.stringify(await page.evaluate(() => census), null, 2),
  )
})
