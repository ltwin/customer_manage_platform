// From frontend: node scripts/cg-lighting.e2e.mjs. Exercises real WebGL pixels,
// native scene commands and 2D layer revisions without inference or model downloads.
import assert from 'node:assert/strict'
import test from 'node:test'
import { openDemo } from './cg-demo-browser.mjs'

test('多灯投影、遮挡与透明轮廓，按灯或物件拆分可重建合成预览', async (t) => {
  const page = await openDemo(t)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const metrics = await page.evaluate(async () => {
    const { captureChannelAStructure } = await import('/src/cg-composite-demo/scene3dPasses.ts')
    const { createCompositor, paintFrame } = await import('/src/cg-composite-demo/composition/renderer.ts')
    const { makeBlankSceneDoc } = await import('/src/cg-composite-demo/demoSceneData.ts')
    const { surface, imageObject, aimLight } = await import('/src/cg-composite-demo/composition/commands.ts')
    const { createComposition, caster, disabled, blocker, asElement } = await import(
      '/src/cg-composite-demo/composition/document.ts'
    )
    const { lensCamera } = await import('/src/cg-composite-demo/composition/geometry.ts')
    const { source, elementImage } = await import('/src/cg-composite-demo/composition/media.ts')
    const { newCanvas } = await import('/src/cg-composite-demo/shotImages.ts')
    const scene = makeBlankSceneDoc().doc.scene,
      objects = scene.objects
    const [lens, box, key, fill] = objects
    const doc = createComposition()
    const add = ({ object, entry }) => {
      objects.push(object)
      doc.entries[object.id] = entry
      return object
    }
    const floor = add(surface(objects, 'ground'))
    const { camera } = lensCamera(scene, lens.id, 600)
    const comp = createCompositor()
    const out = (options = {}) => comp.render(scene, lens.id, doc, { side: 600, ...options })
    const measure = (frame) => {
      const result = {}
      for (const { canvas, key } of frame.layers) {
        const p = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
        let n = 0,
          x = 0,
          r = 0
        for (let i = 3; i < p.length; i += 4) {
          const a = p[i] / 255
          n += a
          x += a * (Math.floor(i / 4) % canvas.width)
          r += a * p[i - 3]
        }
        result[key] = { n: Math.round(n), x: n ? Math.round(x / n) : 0, r: n ? Math.round(r / n) : 0 }
      }
      return result
    }
    const blend = (frame) => {
      const c = newCanvas(frame.width, frame.height),
        ctx = c.getContext('2d')
      paintFrame(ctx, frame, undefined, 'shadows')
      return ctx.getImageData(0, 0, c.width, c.height).data
    }
    try {
      const cg = 'object:' + box.id
      const capture = () =>
        captureChannelAStructure({
          scene,
          composition: doc,
          cameraId: lens.id,
          models: {},
          native: () => null,
          strictLock: false,
          lighting: true,
          target: { id: box.id, name: box.name },
        })
      const originalGuide = await capture()
      const left = measure(out())
      key.transform = aimLight(objects, key, -58, 42).transform
      const right = measure(out())
      const relitGuide = await capture()
      const guide = {
        sameClay: originalGuide.clayDataUrl === relitGuide.clayDataUrl,
        sameDepth: originalGuide.depthDataUrl === relitGuide.depthDataUrl,
        changedLighting:
          !!originalGuide.lightingDataUrl &&
          !!relitGuide.lightingDataUrl &&
          originalGuide.lightingDataUrl !== relitGuide.lightingDataUrl,
      }
      key.transform = aimLight(objects, key, 58, 42).transform
      fill.light.cast_shadow = true
      fill.light.intensity = 45
      const split = out({ split: 'light' })
      const perLight = measure(split)
      const combined = out()
      const both = measure(combined)
      const a = blend(combined),
        b = blend(split)
      let error = 0
      for (let i = 0; i < a.length; i++) error += Math.abs(a[i] - b[i])
      const channels = {}
      const prior = key.light
      fill.visible = false
      for (const type of ['spot', 'area']) {
        key.light = {
          type,
          color: '#ffffff',
          intensity: 42,
          cast_shadow: true,
          width: 1.2,
          height: 1,
          angle: 0.67,
          distance: 10,
          decay: 2,
        }
        key.transform.position = [3, 3, 2]
        key.transform = aimLight(objects, key, 56.31, 39.76).transform
        const aimed = measure(out())
        key.transform = aimLight(objects, key, -123.69, -39.76).transform
        const away = measure(out())
        channels[type] = [aimed['cast:all'].n, away['cast:all'].n, aimed[cg].r, away[cg].r]
      }
      key.light = prior
      key.transform = aimLight(objects, key, 58, 42).transform
      fill.visible = true
      const second = structuredClone(box)
      second.id = 'nearby'
      second.transform.position = [0.29, 0, 0.43]
      objects.push(second)
      const sourceA = blend(out()),
        sourceB = blend(out({ split: 'object' }))
      let casterError = 0
      for (let i = 0; i < sourceA.length; i++) casterError += Math.abs(sourceA[i] - sourceB[i])
      casterError /= sourceA.length
      objects.pop()
      doc.protection = [{ points: [{ x: 0.5, y: 0.5 }], radius: 1, erase: false }]
      const protectedPass = measure(out())
      doc.protection = []
      fill.light.cast_shadow = false
      const wall = add(surface(objects, 'wall', undefined, 0, { width: 5 }))
      wall.transform.position = [0, 0, 1]
      doc.entries[wall.id].flags = blocker
      const occluded = measure(out())
      wall.visible = false
      doc.entries[floor.id].flags = { ...disabled }
      const noGround = measure(out())
      doc.entries[floor.id].flags.receive = true
      box.visible = false
      const image = newCanvas(128, 240),
        ctx = image.getContext('2d')
      ctx.fillStyle = '#467491'
      ctx.fillRect(0, 0, 128, 240)
      const card = add(imageObject(objects, camera, elementImage(source(image, '道具')), false))
      const entry = doc.entries[card.id]
      entry.flags = { ...caster }
      const solid = measure(out())
      ctx.clearRect(12, 30, 100, 170)
      entry.image = elementImage(source(image, '道具'))
      const hollow = measure(out())
      const byObject = measure(out({ split: 'object' }))
      entry.castsFor = { [key.id]: false }
      const unlinked = measure(out())
      entry.flags = { ...asElement, cast: false }
      const original = measure(out())
      entry.litBy = { [key.id]: true }
      const lit = measure(out())
      return {
        channels,
        guide,
        casterError,
        left: left['cast:all'],
        right: right['cast:all'],
        touch: left['contact:all'],
        cg: left[cg],
        occluded: occluded[cg],
        fill: perLight['cast:' + fill.id],
        key: perLight['cast:' + key.id],
        dual: both['cast:all'],
        error: error / a.length,
        protectedN: protectedPass['cast:all'].n + protectedPass['contact:all'].n,
        noGround: noGround['cast:all'].n,
        solid: solid['cast:all'],
        hollow: hollow['cast:all'],
        onlyShadow: !hollow['object:' + card.id],
        byObject: byObject['cast:' + card.id],
        unlinked: unlinked['cast:all'].n,
        original: original['object:' + card.id],
        lit: lit['object:' + card.id],
        noCast: lit['cast:all'].n,
      }
    } finally {
      comp.dispose()
    }
  })
  const {
    left,
    right,
    touch,
    cg,
    occluded,
    fill,
    key,
    dual,
    error,
    protectedN,
    noGround,
    solid,
    hollow,
    onlyShadow,
    byObject,
    unlinked,
    original,
    lit,
    noCast,
  } = metrics
  assert.deepEqual(metrics.guide, { sameClay: true, sameDepth: true, changedLighting: true })
  assert.ok(left.n > 100 && touch.n > 1 && left.x < 300 && right.x > 300)
  assert.ok(cg.n > 100 && occluded.n === 0)
  assert.ok(fill.x > 300 && key.x < 300 && dual.n > Math.max(fill.n, key.n))
  for (const [type, [lit, unlit, bright, dark]] of Object.entries(metrics.channels)) {
    assert.ok(lit > 100 && unlit === 0 && bright > dark, type + ' must illuminate and cast along local -Z')
  }
  assert.ok(metrics.casterError < 0.02, '按投影物件拆分的平均像素差 ' + metrics.casterError)
  assert.ok(error < 0.02, '拆分再叠加的平均像素差 ' + error)
  assert.equal(protectedN, 0)
  assert.equal(noGround, 0)
  assert.equal(onlyShadow, true)
  assert.ok(hollow.n > 10 && hollow.n < solid.n * 0.7)
  assert.deepEqual(byObject, hollow)
  assert.equal(unlinked, 0)
  assert.equal(noCast, 0)
  assert.ok(Math.abs(original.r - 70) <= 1 && lit.r > original.r)
  assert.deepEqual(errors, [])
})

async function setup(t) {
  const page = await openDemo(t)
  page.setDefaultTimeout(18000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const scene = page.locator('.cc-scene-editor')
  const inspector = scene.locator('.cx-inspector')
  const layers = page.locator('.cc-image-layers')
  const row = (name) =>
    layers
      .locator('.cc-image-layer-row:not(.is-hidden-layer)')
      .filter({ has: page.getByText(name, { exact: true }) })
      .first()
  const object = (name) =>
    scene
      .locator('.cc-scene-outliner-wrap [role=treeitem]')
      .filter({ has: page.locator('.cc-scene-row-name').filter({ hasText: new RegExp('^' + name + '$') }) })
  const click = (name, scope = page) => scope.getByRole('button', { name, exact: true }).click()
  const press = (key) => page.keyboard.press(key)
  const preview = () => scene.locator('.cx-frame[data-rendered]').waitFor()
  const returnTo = (name) => click('回场景', row(name))
  const point = async (x, y, selector = '.cx-frame') => {
    const box = await page.locator(selector).boundingBox()
    return { x: box.x + box.width * x, y: box.y + box.height * y }
  }
  const mark = async (x, y, selector) => {
    const p = await point(x, y, selector)
    await page.mouse.click(p.x, p.y)
  }
  const extract = async (x1, y1, x2, y2, align) => {
    await click('框选', scene.locator('.cx-mask'))
    const canvas = '.cx-mask canvas'
    const a = await point(x1, y1, canvas),
      b = await point(x2, y2, canvas)
    await page.mouse.move(a.x, a.y)
    await page.mouse.down()
    await page.mouse.move(b.x, b.y, { steps: 4 })
    await page.mouse.up()
    await page.getByLabel('放置方式').selectOption(align)
    await click('添加到场景')
    await page.locator('.cx-mask').waitFor({ state: 'hidden' })
  }
  return {
    page,
    errors,
    scene,
    inspector,
    layers,
    row,
    object,
    click,
    press,
    preview,
    returnTo,
    mark,
    extract,
  }
}
test('照片机位使用原生物件与灯光，工具撤销、回场景、仅更新阴影', async (t) => {
  const { page, scene, errors, inspector, layers, row, object, click, press, preview, returnTo, mark } =
    await setup(t)
  await page.locator('.vf-start-main input[type=file]').setInputFiles('public/cg-demo-assets/base-plate.jpg')
  await click('合成预览')
  await preview()
  await click('接影地面')
  await object('接影地面').waitFor()
  assert.equal(
    await inspector.getByRole('button', { name: '入镜', exact: true }).getAttribute('aria-pressed'),
    'false',
  )
  await click('入镜', inspector)
  await press('ControlOrMeta+z')
  await inspector.locator('button[aria-pressed=false]').filter({ hasText: '入镜' }).waitFor()
  await click('画代理')
  await click('墙面')
  for (const [x, y] of [
    [0.08, 0.82],
    [0.24, 0.82],
    [0.18, 0.28],
  ])
    await mark(x, y)
  await object('墙面代理').waitFor()
  await press('ControlOrMeta+z')
  await object('墙面代理').waitFor({ state: 'detached' })
  await click('灯光', scene.locator('.cx-tools'))
  await click('棚拍主光', scene.locator('.cx-dropdown'))
  const casts = inspector.getByLabel('产生阴影', { exact: true })
  await casts.click()
  await press('g')
  await scene.getByText(/^移动 .*锁轴/).waitFor()
  await press('Escape')
  await casts.check()
  await inspector.getByRole('slider', { name: '方位', exact: true }).fill('-55')
  await click('分层回传 2D')
  await row('投射影').waitFor()
  await row('接触影').waitFor()
  await row('构图方块').waitFor()
  await returnTo('构图方块')
  await preview()
  await inspector.locator('.cx-label').getByText('构图方块', { exact: true }).waitFor()
  await click('灯光', scene.locator('.cx-tools'))
  await click('棚拍主光', scene.locator('.cx-dropdown'))
  assert.equal(await inspector.getByRole('slider', { name: '方位', exact: true }).inputValue(), '-55')
  await click('分层输出设置')
  await page.getByLabel('仅回传阴影').check()
  await click('回传阴影')
  await layers.locator('.is-hidden-layer').filter({ hasText: '投射影' }).waitFor()
  await row('构图方块').waitFor()
  assert.equal(await layers.locator('.is-hidden-layer').filter({ hasText: '构图方块' }).count(), 0)
  await press('ControlOrMeta+z')
  await layers.locator('.is-hidden-layer').filter({ hasText: '投射影' }).waitFor({ state: 'detached' })
  await row('投射影').waitFor()
  await returnTo('构图方块')
  await preview()
  await click('投影', inspector)
  await click('分层输出设置')
  await page.getByLabel('仅回传阴影').check()
  await click('回传阴影')
  await layers.locator('.is-hidden-layer').filter({ hasText: '投射影' }).waitFor()
  assert.equal(await row('投射影').count(), 0)
  await row('构图方块').waitFor()
  assert.deepEqual(errors, [])
})

test('同源蒙版、批量导入、多个代理、受光和重新编辑共享同一套场景', async (t) => {
  const { page, errors, scene, inspector, row, object, click, press, preview, returnTo, mark, extract } =
    await setup(t)
  await page.locator('.vf-start-main input[type=file]').setInputFiles('public/cg-demo-assets/base-plate.jpg')
  await click('合成预览')
  await preview()
  await click('提取元素')
  await extract(0.25, 0.21, 0.37, 0.86, 'aligned')
  await inspector.getByText(/原位对齐/).waitFor()
  await click('同源再取')
  await extract(0.52, 0.4, 0.62, 0.85, 'free')
  await inspector.getByText(/独立图像/).waitFor()
  await object('底图元素').waitFor()
  await object('底图元素 2').waitFor()
  await click('修蒙版')
  await click('放大蒙版')
  await page.locator('.cx-zoom').getByText('150%').waitFor()
  await mark(0.55, 0.6, '.cx-mask canvas')
  await press('ControlOrMeta+z')
  assert.equal(await page.getByRole('button', { name: '重做蒙版笔迹' }).isEnabled(), true)
  await press('ControlOrMeta+Shift+z')
  await click('撤回蒙版笔迹')
  await click('应用蒙版')
  await click('搭建影棚')
  await object('背景墙').waitFor()
  const png = await page.evaluate(() => {
    const c = document.createElement('canvas')
    c.width = 124
    c.height = 240
    const ctx = c.getContext('2d')
    ctx.fillStyle = '#527697'
    ctx.fillRect(12, 20, 100, 220)
    ctx.clearRect(35, 70, 50, 95)
    return c.toDataURL().split(',')[1]
  })
  const files = ['杯子', '茶罐', '灯笼'].map((n) => ({
    name: n + '.png',
    mimeType: 'image/png',
    buffer: Buffer.from(png, 'base64'),
  }))
  await page.getByLabel('导入图像元素').setInputFiles(files)
  for (const name of ['杯子', '茶罐', '灯笼']) await object(name).waitFor()
  await object('茶罐').click()
  const lit = inspector.getByLabel('棚拍主光 · 受光')
  assert.equal(await lit.isChecked(), false)
  await lit.check()
  await object('杯子').click()
  assert.equal(await lit.isChecked(), false)
  for (const kind of ['方块', '立柱']) {
    await object('茶罐').click()
    const details = inspector.locator('details').filter({ hasText: '附加几何代理' })
    if (!(await details.evaluate((el) => el.open))) await details.locator('summary').click()
    await click(kind, details)
    await object('茶罐 · ' + kind + '代理').waitFor()
  }
  await object('茶罐').click()
  await press('g')
  await scene.getByText(/^移动 .*锁轴/).waitFor()
  for (const key of ['x', '0', '.', '1', 'Enter']) await press(key)
  await click('分层输出设置')
  await click('按灯光拆分')
  await click('分层回传 2D')
  await row('茶罐').waitFor({ timeout: 20000 })
  await row('背景墙').waitFor()
  await row('棚拍主光 · 投射影').waitFor()
  assert.equal(await row('茶罐 · 立柱代理').count(), 0)
  await returnTo('茶罐')
  await preview()
  await inspector.getByText('附加几何代理 · 2').waitFor()
  assert.equal(await lit.isChecked(), true)
  await click('仅投影', inspector)
  await click('更新 2D 图层')
  await scene.waitFor({ state: 'detached' })
  await page.locator('.cc-image-layer-row.is-hidden-layer').filter({ hasText: '茶罐' }).first().waitFor()
  assert.equal(await row('茶罐').count(), 0)
  await row('杯子').waitFor()
  assert.deepEqual(errors, [])
})

test('隐藏 2D 层可作为独立来源，刷新和同源替换必须显式应用，支持撤销', async (t) => {
  const { page, errors, inspector, layers, object, click, press, preview, extract } = await setup(t)
  await click('空白画布')
  await click('隐藏 底图')
  await page.getByRole('button', { name: '显示 底图' }).waitFor()
  await click('合成预览')
  await preview()
  await click('从画布添加')
  await click('底图 · 已隐藏')
  await inspector.getByText('2D 图层快照').waitFor()
  await click('2D 合成')
  const input = layers.getByLabel('不透明度', { exact: true })
  await input.fill('43')
  await input.press('Enter')
  await click('合成预览')
  await preview()
  await object('底图').click()
  await inspector.getByText('原层有新版 · 仍用快照').waitFor()
  await click('从源图层刷新', inspector)
  await click('应用替换')
  await inspector.getByText('2D 图层快照').waitFor()
  await click('同源再取')
  await extract(0.2, 0.2, 0.6, 0.58, 'free')
  const picker = inspector.getByLabel('选择替换素材')
  const title = () => inspector.locator('.cx-source strong').first().innerText()
  await picker.setInputFiles('public/cg-demo-assets/ref-mascot.jpg')
  await click('仅此项')
  assert.equal(await title(), 'ref-mascot')
  await object('底图').click()
  assert.equal(await title(), '底图')
  await press('ControlOrMeta+z')
  await object('底图 2').click()
  assert.equal(await title(), '底图')
  await picker.setInputFiles('public/cg-demo-assets/ref-signpost.jpg')
  await click('同源 2 项')
  for (const name of ['底图', '底图 2']) {
    await object(name).click()
    assert.equal(await title(), 'ref-signpost')
  }
  const height = inspector.getByLabel('物件高度', { exact: true })
  await height.fill('.65')
  await height.press('Enter')
  await page.waitForFunction(() => document.querySelector('.cx-size input')?.valueAsNumber === 0.65)
  assert.deepEqual(errors, [])
})

test('原生物件直出使用真正的接影面，透明物件以真实轮廓和独立设定进入 AI 选区', async (t) => {
  const { page, scene, errors, inspector, row, object, click, preview } = await setup(t)
  await click('空白画布')
  await click('3D 摆位')
  await click('接影地面')
  await object('构图方块').click()
  await click('单件与 AI 选项')
  await click('渲染为图层')
  await row('构图方块 · 场景投影').waitFor({ timeout: 30000 })
  await click('合成预览')
  await preview()
  await object('构图方块').click()
  await click('停用', inspector)
  const png = await page.evaluate(() => {
    const c = document.createElement('canvas')
    c.width = 144
    c.height = 280
    const ctx = c.getContext('2d')
    ctx.fillStyle = '#459ca5'
    ctx.fillRect(0, 0, 144, 280)
    ctx.clearRect(21, 30, 102, 220)
    return c.toDataURL().split(',')[1]
  })
  await page
    .getByLabel('导入图像元素')
    .setInputFiles({ name: '镂空灯箱.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') })
  await object('镂空灯箱').click()
  await inspector.getByRole('button', { name: /设定 0/ }).click()
  await page.locator('.vf-sheet input[type=file]').setInputFiles('public/cg-demo-assets/ref-signpost.jpg')
  await page.locator('.vf-sheet img').waitFor()
  await click('完成', page.locator('.vf-sheet'))
  await click('用作 AI 构图', scene)
  await page.locator('.vf-scope').filter({ hasText: '镂空灯箱 · 选区' }).waitFor()
  await page.locator('.vf-controls .vf-refs img').waitFor()
  const ratio = await page.evaluate(async () => {
    const { structure } = await import('/src/cg-composite-demo/composition/structure.ts')
    const { createComposition, blocker } = await import('/src/cg-composite-demo/composition/document.ts')
    const { makeBlankSceneDoc } = await import('/src/cg-composite-demo/demoSceneData.ts')
    const { imageObject, surface } = await import('/src/cg-composite-demo/composition/commands.ts')
    const { lensCamera } = await import('/src/cg-composite-demo/composition/geometry.ts')
    const { elementImage, source } = await import('/src/cg-composite-demo/composition/media.ts')
    const scene = makeBlankSceneDoc().doc.scene
    const [camera, box] = scene.objects
    const doc = createComposition()
    box.visible = false
    const c = document.createElement('canvas')
    c.width = 144
    c.height = 280
    const ctx = c.getContext('2d')
    ctx.fillRect(0, 0, 144, 280)
    ctx.clearRect(21, 30, 102, 220)
    const { object, entry } = imageObject(
      scene.objects,
      lensCamera(scene, camera.id, 480).camera,
      elementImage(source(c, '镂空灯箱')),
      false,
    )
    scene.objects.push(object)
    doc.entries[object.id] = entry
    const result = structure(scene, camera.id, doc, 480, { guide: true })
    const { width: w, height: h } = result.silhouetteCanvas
    const data = result.picking.pixels.data
    let count = 0
    for (let i = 3; i < data.length; i += 4) if (data[i]) count++
    const part = result.parts[0]
    const wall = surface(scene.objects, 'wall')
    wall.object.transform.position = [0, 0, 1]
    doc.entries[wall.object.id] = { ...wall.entry, flags: blocker }
    scene.objects.push(wall.object)
    let hidden = false
    try {
      structure(scene, camera.id, doc, 480, { guide: true })
    } catch (err) {
      hidden = err.message.includes('没有可见区域')
    }
    return {
      alpha: data[(Math.floor(h / 2) * w + Math.floor(w / 2)) * 4 + 3],
      area: count / (part.width * part.height),
      hidden,
    }
  })
  assert.equal(ratio.alpha, 0)
  assert.ok(ratio.area > 0.35 && ratio.area < 0.55)
  assert.equal(ratio.hidden, true)
  assert.deepEqual(errors, [])
})

test('多选只带入对应轮廓和设定图，返回后可用同一选区做纯 2D 二次改稿', async (t) => {
  const { page, scene, inspector, object, click, press, preview, errors, layers } = await setup(t)
  let jobs = 0
  await page.route('**/__cg-demo/nb3/jobs*', (route) => {
    jobs++
    return route.abort()
  })
  await click('空白画布')
  await click('合成预览')
  await preview()
  await click('搭建影棚')
  await object('棚景地面').waitFor()
  const png = await page.evaluate(() => {
    const c = document.createElement('canvas')
    c.width = 144
    c.height = 280
    const ctx = c.getContext('2d')
    ctx.fillStyle = '#488474'
    ctx.fillRect(0, 0, 144, 280)
    return c.toDataURL().split(',')[1]
  })
  const names = ['A罐', 'B罐', 'C罐']
  const files = names.map((n) => ({
    name: n + '.png',
    mimeType: 'image/png',
    buffer: Buffer.from(png, 'base64'),
  }))
  await page.getByLabel('导入图像元素').setInputFiles(files)
  for (const [i, name] of names.entries()) {
    await object(name).click()
    await inspector.getByRole('button', { name: /设定 0/ }).click()
    await page.locator('.vf-sheet input[type=file]').setInputFiles(files[i])
    await page.locator('.vf-sheet img').waitFor()
    await click('完成', page.locator('.vf-sheet'))
  }
  await press('g')
  await scene.getByText(/^移动 .*锁轴/).waitFor()
  await press('Escape')
  await object('A罐').click()
  await object('C罐').click({ modifiers: ['ControlOrMeta'] })
  await inspector.getByText('已选 2 项').waitFor()
  await click('用作 AI 构图')
  const prompt = page.getByLabel('创作指令')
  await prompt.fill('给两侧物件增加边缘反光')
  await click('生成设置')
  await page.getByLabel('发送底图').selectOption('full')
  await click('完成', page.locator('.vf-sheet'))
  await click('预览发送')
  const images = page.locator('.vf-files img')
  await images.nth(5).waitFor()
  const alts = await images.evaluateAll((items) => items.map((i) => i.alt))
  assert.deepEqual(alts.slice(0, 4), ['全幅合成', '白色可改', '构图', '深度'])
  assert.match(alts[4], /A罐/)
  assert.match(alts[5], /C罐/)
  assert.equal(alts.length, 6)
  const mask = await images.nth(1).evaluate(async (img) => {
    await img.decode()
    const c = document.createElement('canvas')
    c.width = img.naturalWidth
    c.height = img.naturalHeight
    const ctx = c.getContext('2d')
    ctx.drawImage(img, 0, 0)
    return [0.25, 0.5, 0.75].map((x) => ctx.getImageData(c.width * x, c.height * 0.5, 1, 1).data[0])
  })
  assert.deepEqual(mask, [255, 0, 255])
  await click('返回修改')
  await click('生成设置')
  await page.locator('.vf-options select').first().selectOption('local')
  await click('完成', page.locator('.vf-sheet'))
  await click('试调光')
  await click('采用为新层')
  await layers.locator('strong').filter({ hasText: '调光' }).waitFor()
  await click('切回纯 2D')
  await page
    .locator('.vf-scope')
    .filter({ hasText: /^选区$/ })
    .waitFor()
  assert.equal(await page.locator('.vf-guide').count(), 0)
  await prompt.fill('只调整反光')
  await click('试调光')
  await click('采用为新层')
  await layers.locator('strong').filter({ hasText: '调光' }).nth(1).waitFor()
  assert.equal(jobs, 0)
  assert.deepEqual(errors, [])
})

test('悬空遮挡保持原图位置，调整深度能在前景和后景之间切换', async (t) => {
  const { page, click, preview, extract, inspector, errors } = await setup(t)
  await click('空白画布')
  await click('合成预览')
  await preview()
  const check = async (front) =>
    page.waitForFunction((isFront) => {
      const c = document.querySelector('.cx-frame')
      if (!c) return false
      const pixel = c
        .getContext('2d')
        .getImageData(Math.floor(0.5 * c.width), Math.floor(0.7 * c.height), 1, 1).data
      return pixel[3] === 255 && (isFront ? pixel[0] > 249 : pixel[0] < 190)
    }, front)
  await check(false)
  await click('提取元素')
  await extract(0.42, 0.56, 0.57, 0.82, 'floating')
  await inspector.getByText(/悬空对齐/).waitFor()
  await check(true)
  const depth = inspector.getByLabel('相机深度')
  await depth.fill('6')
  await depth.press('Enter')
  await check(false)
  await depth.fill('1.5')
  await depth.press('Enter')
  await check(true)
  assert.deepEqual(errors, [])
})

test('原生渲染后再加接影面，原位刷新同时新建场景投影，撤销只返回上版', async (t) => {
  const { page, scene, errors, layers, row, object, click, press } = await setup(t)
  await click('空白画布')
  await click('3D 摆位')
  await object('构图方块').click()
  await click('单件与 AI 选项')
  await click('渲染为图层')
  await row('构图方块').waitFor()
  assert.equal(await row('构图方块 · 场景投影').count(), 0)
  await row('构图方块').getByRole('button', { name: /^3D / }).click()
  await layers.getByRole('button', { name: /回 3D 空间重调/ }).click()
  await click('接影地面')
  await object('构图方块').click()
  await click('单件与 AI 选项')
  await scene.getByRole('button', { name: /原位刷新/ }).click()
  await row('构图方块 · 场景投影').waitFor()
  assert.equal(await layers.locator('strong').count(), 3)
  await press('ControlOrMeta+z')
  await row('构图方块 · 场景投影').waitFor({ state: 'detached' })
  await row('构图方块').waitFor()
  assert.equal(await layers.locator('strong').count(), 2)
  assert.equal(await page.locator('[role=alert]').count(), 0)
  assert.deepEqual(errors, [])
})

test('单件渲染 · 锁住原件后另存图层，不写回原图', async (t) => {
  const { page, scene, errors, layers, row, object, click } = await setup(t)
  await click('空白画布')
  await click('3D 摆位')
  await object('构图方块').click()
  await click('单件与 AI 选项')
  await click('渲染为图层')
  await row('构图方块').waitFor()
  await click('锁定图像像素')
  const read = async () =>
    (
      await (
        await page.request.get(new URL('/api/v1/creative/documents/doc_cg_composite_demo', page.url()).href)
      ).json()
    ).image.layers
  await row('构图方块').getByRole('button', { name: /^3D / }).click()
  await layers.getByRole('button', { name: /回 3D 空间重调/ }).click()
  await object('构图方块').click()
  const before = (await read()).find((l) => l.name === '构图方块')
  assert.equal(before.locked_pixels, true)
  await click('单件与 AI 选项')
  await scene.getByRole('button', { name: /另存为图层/ }).click()
  await layers.getByText('构图方块', { exact: true }).nth(1).waitFor()
  assert.deepEqual(
    (await read()).find((l) => l.id === before.id),
    before,
  )
  assert.deepEqual(errors, [])
})

test('单件渲染 · 本体和配对阴影可分别栅格化，从原机位单独重渲染，保留像素层', async (t) => {
  const { page, errors, row, object, click, press } = await setup(t)
  await click('空白画布')
  await click('3D 摆位')
  await click('接影地面')
  await object('构图方块').click()
  await click('单件与 AI 选项')
  await click('渲染为图层')
  const read = async () =>
    (
      await (
        await page.request.get(new URL('/api/v1/creative/documents/doc_cg_composite_demo', page.url()).href)
      ).json()
    ).image.layers
  await row('构图方块 · 场景投影').waitFor()
  for (const name of ['构图方块', '构图方块 · 场景投影']) {
    await row(name).getByText(name, { exact: true }).click({ button: 'right' })
    await page.getByRole('menuitem', { name: '原地栅格化…' }).click()
    await click('切断关联并栅格化')
    await click('重新渲染到新图层 · ' + name)
    await page.getByLabel('隐藏原像素层', { exact: false }).uncheck()
    const original = (await read()).find((l) => l.name === name)
    assert.equal(original.demo_node.type, 'raster')
    await click('渲染到新图层')
    await row(name + ' · 新渲染').waitFor()
    const after = await read()
    assert.deepEqual(
      after.find((l) => l.id === original.id),
      original,
    )
    assert.equal(after.length, 4)
    assert.equal(after.find((l) => l.name === name + ' · 新渲染').demo_node.type, 'renderPass')
    await press('ControlOrMeta+z')
    await row(name + ' · 新渲染').waitFor({ state: 'detached' })
  }
  assert.deepEqual(errors, [])
})
