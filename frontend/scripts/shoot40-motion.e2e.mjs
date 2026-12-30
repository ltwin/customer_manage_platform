import assert from 'node:assert/strict'
import { withTrackingSet, aim, diff } from './shoot40-studio.mjs'
import { skinPoint } from './shoot38-surface.mjs'
import { general } from './shoot38-set.mjs'

// Exercise WebGPU sharing: the compatibility path uses a separate monitor.
await withTrackingSet('motion', async (h) => {
  const { page, ph, click, btn, snap, probe, drag, lighting, ready, keys, back } = h
  await lighting()
  await click('影棚全景')
  const display = ph.getByRole('combobox', { name: '显示模式' })
  const look = process.env.QA_ENGINE ?? '白模'
  assert.ok(['白模', '工作台', '实时 GI'].includes(look))
  if (look === '实时 GI') {
    await page.evaluate(async () => {
      const url = performance.getEntriesByType('resource')
        .find((e) => e.name.includes('/creative-scene/render/sceneRenderer.ts')).name
      const { SceneRenderer } = await import(url)
      const previous = SceneRenderer.prototype.render
      SceneRenderer.prototype.render = function (camera, frame) {
        const ok = previous.call(this, camera, frame)
        if (ok && !this.monitorView && frame.engine === 'realtime_gi' && this.probeStats?.drawn &&
            this.gpu.renderer.domElement === document.querySelector('.ph-native-surface canvas')) {
          window.giFrames = (window.giFrames ?? 0) + 1
        }
        return ok
      }
    })
  }
  if (!(await display.innerText()).includes(look)) {
    await display.click()
    await page.getByRole('option', { name: new RegExp('^' + look) }).click()
  }
  if (look === '实时 GI') await page.waitForFunction(() => window.giFrames >= 2, null, { timeout: 35000 })
  await ready()
  const before = await probe('before')
  await h.shot('lamp-start')
  const giBefore = await page.evaluate(() => window.giFrames ?? 0)
  // Read only on frames touching the main swap chain. Asking for a fresh
  // texture while the viewport was held would itself cause a blank frame.
  await page.evaluate(() => {
    const stage = globalThis.probe38.s.memory.viewport.stage
    const { gpu, scene } = stage.device.getState()
    if (gpu.backend !== 'webgpu') throw Error('此验证需要共享 WebGPU 设备')
    const canvas = document.querySelector('.ph-native-surface canvas')
    const context = canvas.getContext('webgpu')
    const get = context.getCurrentTexture
    const thumbnail = new OffscreenCanvas(16, 12).getContext('2d', { willReadFrequently: true })
    const lamp = scene.getObjectByName(globalThis.probe38.s.current.id)
    const meshes = () => {
      const ids = []
      lamp.traverse((o) => {
        if (o.isMesh) ids.push(o.id)
      })
      return ids.join(':')
    }
    const initial = meshes()
    let touched = false
    const frames = []
    context.getCurrentTexture = function () {
      touched = true
      return get.call(this)
    }
    function read() {
      if (!touched) return
      touched = false
      thumbnail.drawImage(canvas, 0, 0, 16, 12)
      const pixels = thumbnail.getImageData(0, 0, 16, 12).data
      let lit = 0
      for (let i = 0; i < pixels.length; i += 4)
        if (pixels[i + 3] > 0 && pixels[i] + pixels[i + 1] + pixels[i + 2] > 24) lit++
      const at = lamp.matrixWorld.elements.slice(12, 15)
      frames.push({ lit, stable: initial && initial === meshes(), at: at.join(',') })
    }
    stage.afterDraw.add(read)
    globalThis.endSampling = () => {
      stage.afterDraw.delete(read)
      context.getCurrentTexture = get
      return frames
    }
  })
  const tag = await btn('影棚选择 灯 1').boundingBox()
  assert.ok(tag)
  await drag([tag.x + tag.width / 2, tag.y + tag.height / 2], [51, 15], { steps: 30 })
  const frames = await page.evaluate(() => globalThis.endSampling())
  const giDraws = (await page.evaluate(() => window.giFrames ?? 0)) - giBefore
  const locations = new Set(frames.map((f) => f.at)).size
  console.log(look, '拖灯采样', frames.length, '帧，最少可见像素', Math.min(...frames.map((f) => f.lit)),
    '灯位数', locations, 'GI 绘制', giDraws)
  assert.ok(locations > 2, '主视口拖动时应更新灯位')
  if (look === '实时 GI') assert.ok(giDraws > 2)
  assert.ok(frames.length > 2 && frames.every((f) => f.lit > 20 && f.stable))
  const after = await probe('drag')
  aim(after)
  assert.ok(diff(after.at, before.at) > 0.02)
  await ready()
  await h.shot('lamp-end')
  await click('聚焦人物')
  const p = await skinPoint(page, 'chest')
  await page.mouse.click(...p)
  const start = await snap()
  assert.equal(start.tab, 'person')
  assert.equal(await btn('拖动右手').count(), 0)
  const moved = await drag(p, [26, 0])
  assert.ok(diff(start.transform.position, moved.transform.position) > 0.02)
  assert.equal(start.transform.position[1], moved.transform.position[1])
  const pose = (state) => state.objects.find((o) => o.id === state.actor).pose
  assert.deepEqual(pose(moved), pose(start))
  console.log('站位移动', diff(start.transform.position, moved.transform.position).toFixed(3), 'm')
  await h.shot('position')
  await keys('Control+z')
  assert.ok(diff(start.transform.position, (await snap()).transform.position) < 1e-6)
  await click('摆姿')
  await btn('拖动右手').waitFor()
  await page.mouse.click(...(await skinPoint(page, 'head')))
  await keys('r z 1 0 Enter')
  const posed = await snap()
  assert.notDeepEqual(pose(posed), pose(start))
  assert.deepEqual(posed.transform, start.transform)
  await h.shot('posing')
  await keys('Escape')
  assert.equal((await snap()).tab, 'person')
  await click('进入摆姿')
  await btn('拖动右手').waitFor()
  await click('站位')
  assert.equal(await btn('拖动右手').count(), 0)
  await general(h)
  assert.equal(await page.evaluate(() => globalThis.edit38.ui.getState().poseMode), null)
  await back()
  assert.equal((await snap()).tab, 'person')
  await keys('g x 0 . 2 Enter')
  const shifted = await snap()
  assert.deepEqual(pose(shifted), pose(posed))
  assert.ok(Math.abs(shifted.transform.position[0] - start.transform.position[0] - 0.2) < 1e-5)
})
