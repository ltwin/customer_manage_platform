// Run with node scripts/cg-subject.e2e.mjs. All cloud endpoints are blocked
// or stubbed; WebGL, the document editor and the three.js scene run normally.
import assert from 'node:assert/strict'
import test from 'node:test'
import { openDemo } from './cg-demo-browser.mjs'

test('纯侧光下平面投影退化为线，拟合网格可调厚度、换向、按灯分层且与主体受光独立', async (t) => {
  const page = await openDemo(t)
  const results = await page.evaluate(async () => {
    const load = (path) => import('/src/cg-composite-demo/' + path + '.ts')
    const { createCompositor, paintFrame } = await load('composition/renderer')
    const { makeBlankSceneDoc } = await load('demoSceneData')
    const { surface, imageObject, aimLight, fittedProxy } = await load('composition/commands')
    const { createComposition, caster, asElement, blocker } = await load('composition/document')
    const { lensCamera } = await load('composition/geometry')
    const { source, elementImage } = await load('composition/media')
    const { newCanvas, asCanvas } = await load('shotImages')
    const { applyTool } = await load('composition/subject/tools')
    const { normalRequest, inspectSubjects, normalCandidate } = await load('composition/subject/requests')
    const scene = makeBlankSceneDoc().doc.scene,
      objects = scene.objects,
      doc = createComposition()
    const [lens, box, key, fill] = objects
    box.visible = fill.visible = false
    const { camera } = lensCamera(scene, lens.id, 640)
    const add = ({ object, entry }) => {
      objects.push(object)
      doc.entries[object.id] = entry
      return object
    }
    const floor = add(surface(objects, 'ground'))
    key.light.angular_diameter_deg = 0.5
    const aim = (x, y) => {
      key.transform = aimLight(objects, key, x, y).transform
    }
    aim(90, 54)
    const input = newCanvas(100, 220),
      ctx = input.getContext('2d')
    ctx.fillStyle = '#586487'
    ctx.fillRect(0, 58, 100, 162)
    ctx.fillRect(33, 0, 34, 58)
    const card = add(imageObject(objects, camera, elementImage(source(input, '道具')), false))
    const id = card.id,
      e = doc.entries[id]
    e.flags = { ...caster }
    const comp = createCompositor()
    const out = (options = {}) => comp.render(scene, lens.id, doc, { side: 640, layeredLight: true, ...options })
    const pixels = (c) => c.getContext('2d').getImageData(0, 0, c.width, c.height).data
    const mass = (canvas) => {
      if (!canvas) return { area: 0, sum: 0, x: -1 }
      let area = 0,
        sum = 0,
        x = 0
      const data = pixels(canvas)
      for (let i = 3; i < data.length; i += 4) {
        const a = data[i]
        area += a > 8 ? 1 : 0
        sum += a
        x += a * (Math.floor(i / 4) % canvas.width)
      }
      return { area, sum: Math.round(sum / 255), x: sum ? Math.round(x / sum) : -1 }
    }
    const compare = (a, b) => {
      let error = 0
      for (let i = 0; i < a.length; i++) error += Math.abs(a[i] - b[i])
      return error / a.length
    }
    const cast = () => mass(out().layers.find((l) => l.key.startsWith('cast:')).canvas)
    const light = () => mass(out().layers.find((l) => l.illumination)?.canvas)
    const frame = (split) => {
      const result = out({ split })
      const c = newCanvas(result.width, result.height)
      paintFrame(c.getContext('2d'), result, undefined, 'composite')
      return { image: pixels(c), count: result.layers.filter((l) => l.illumination).length }
    }
    const op = (name, args) => Object.assign(e, applyTool(e, { name, args: { subject: id, ...args } }))
    try {
      const flat = cast()
      op('fit_volume', {})
      const volume = cast()
      const proxy = add(fittedProxy(objects, card, e))
      const linked = cast()
      const linkedLayer = mass(out({ split: 'object' }).layers.find((l) => l.key === 'cast:' + id)?.canvas)
      e.flags = { ...asElement, receive: true }
      const beauty = () => pixels(out().layers.find((l) => l.key === 'object:' + id).canvas)
      const body = beauty()
      aim(0, 32)
      const linkReceives = cast()
      proxy.visible = false
      const ownerReceives = cast()
      proxy.visible = true
      aim(90, 54)
      e.flags = { ...caster }
      proxy.transform.position = [0.45, 0, 0]
      const moved = cast()
      e.flags = { ...asElement, receive: true }
      const stable = compare(body, beauty())
      const leaks = out().layers.some((l) => l.objectId === proxy.id && !l.shadow)
      e.flags = { ...caster }
      proxy.visible = false
      const fallback = cast()
      op('set_receiver', { receiver: floor.id, cast: false })
      const excluded = cast()
      box.visible = true
      const withOther = cast()
      box.visible = false
      op('set_receiver', { receiver: floor.id, cast: true })
      const restored = cast()
      const only = !out().layers.some((l) => l.key === 'object:' + id)
      op('fit_volume', { depth: 0.2 })
      const thin = cast()
      e.castsFor = { [key.id]: false }
      const off = cast()
      e.flags = { ...asElement, cast: false }
      key.light.intensity = 3
      e.litBy = { [key.id]: true }
      aim(90, 0)
      const raw = light()
      const before = pixels(out().layers.find((l) => l.key === 'object:' + id).canvas)
      op('set_normals', { source: 'silhouette' })
      const right = light()
      aim(-90, 0)
      const left = light()
      op('set_normals', { source: 'silhouette', flipX: true })
      const reversed = light()
      const original = pixels(out().layers.find((l) => l.key === 'object:' + id).canvas)
      const duplicate = structuredClone(key)
      duplicate.id = 'other-light'
      duplicate.transform = aimLight(objects, key, 90, 0).transform
      objects.push(duplicate)
      e.litBy[duplicate.id] = true
      const merged = frame('combined'),
        split = frame('light')
      e.subject.exclude = [{ points: [{ x: 0.5, y: 0.5 }], radius: 2, erase: false }]
      const protectedLight = light()
      e.subject.exclude = []
      e.flags = { ...blocker }
      e.image.aligned = true
      const onPlate = out()
        .layers.filter((l) => l.objectId === id)
        .map((l) => [l.illumination, mass(l.canvas).area])
      const { alignedNormal } = await load('composition/subject/normal')
      const square = newCanvas(200, 200),
        sq = square.getContext('2d')
      sq.fillStyle = '#848195'
      sq.fillRect(28, 45, 100, 100)
      const crop = elementImage(source(square, '正方形'))
      const fullMap = newCanvas(200, 200),
        normalCtx = fullMap.getContext('2d')
      normalCtx.fillStyle = '#8080ff'
      normalCtx.fillRect(0, 0, 200, 200)
      const aligned = alignedNormal(crop, fullMap, 'file', '原幅').map.bounds
      const originalPlate = await asCanvas('/cg-demo-assets/subject-bottle.png')
      const asset = elementImage(source(originalPlate, '私有文件名'))
      e.image = asset
      const report = inspectSubjects(scene, doc, [id])
      const request = normalRequest(asset)
      const generated = await asCanvas('/cg-demo-assets/subject-bottle-normal.png')
      const template = await asCanvas(request.input.baseImageDataUrl)
      const { x, y, width, height } = request.crop
      template
        .getContext('2d')
        .drawImage(
          generated,
          template.width * x,
          template.height * y,
          template.width * width,
          template.height * height,
        )
      const { map, stats } = await normalCandidate(
        asset,
        request,
        await new Promise((resolve) => template.toBlob(resolve)),
      )
      e.subject = { normal: 'map', map }
      e.litBy[duplicate.id] = false
      const masked = light()
      e.flags = { ...asElement, cast: false }
      const nbLeft = light()
      aim(90, 0)
      const nbRight = light()
      return {
        flat,
        linkReceives,
        ownerReceives,
        linked,
        linkedLayer,
        moved,
        stable,
        leaks,
        fallback,
        excluded,
        withOther,
        restored,
        volume,
        thin,
        only,
        off,
        raw,
        left,
        right,
        reversed,
        protectedLight,
        onPlate,
        masked,
        aligned,
        mapCheck: stats.plausible,
        nbLeft,
        nbRight,
        hasName: JSON.stringify(report.context).includes('私有文件名'),
        originalError: compare(before, original),
        splitError: compare(merged.image, split.image),
        split: split.count,
        merged: merged.count,
      }
    } finally {
      comp.dispose()
    }
  })
  assert.equal(results.flat.area, 0)
  assert.ok(
    results.volume.area > 2500 && results.thin.area > 500 && results.thin.area < results.volume.area * 0.45,
    JSON.stringify(results),
  )
  assert.deepEqual(results.linkReceives, results.ownerReceives)
  assert.deepEqual(results.linked, results.volume)
  assert.deepEqual(results.linkedLayer, results.volume)
  assert.ok(results.moved.x > results.volume.x + 30)
  assert.equal(results.stable, 0)
  assert.equal(results.leaks, false)
  assert.deepEqual(results.fallback, results.volume)
  assert.equal(results.excluded.area, 0)
  assert.ok(results.withOther.area > 0)
  assert.deepEqual(results.restored, results.volume)
  assert.ok(results.only)
  assert.equal(results.off.area, 0)
  assert.equal(results.raw.area, 0)
  assert.ok(results.left.x < 305 && results.right.x > 335)
  assert.deepEqual(results.reversed, results.right)
  assert.equal(results.originalError, 0)
  assert.equal(results.split, 2)
  assert.equal(results.merged, 1)
  assert.ok(results.splitError < 0.06, '同灯分层重合误差 ' + results.splitError)
  assert.equal(results.protectedLight.area, 0)
  assert.equal(results.onPlate.length, 1)
  assert.ok(results.onPlate[0][0] && results.onPlate[0][1] > 200)
  assert.equal(results.hasName, false)
  assert.deepEqual(results.aligned, { x: 0, y: 0, width: 200, height: 200 })
  assert.equal(results.masked.area, 0)
  assert.ok(results.mapCheck > 0.98 && results.nbLeft.x < 300 && results.nbRight.x > 340, JSON.stringify(results))
})

async function setup(t) {
  const page = await openDemo(t)
  page.setDefaultTimeout(15000)
  const errors = []
  page.on('pageerror', (err) => errors.push(err.message))
  await page.route('**/__cg-demo/nb3/**', (route) => {
    if (route.request().method() === 'GET' && route.request().url().endsWith('/status')) return route.continue()
    errors.push('unexpected generation')
    return route.abort()
  })
  await page.route('**/__cg-demo/subject/plan', (route) => {
    errors.push('unexpected plan')
    return route.abort()
  })
  const click = async (name, scope = page) => scope.getByRole('button', { name, exact: true }).click()
  const props = page.locator('.cx-inspector')
  const side = (name) => click(name, props)
  const lamp = (n) => props.getByRole('checkbox', { name: n + ' · 受光', exact: true })
  const slider = (n) => page.getByRole('slider', { name: n, exact: true })
  const preview = () => page.locator('.cx-frame[data-rendered]').waitFor()
  const mark = async (selector, x, y) => {
    const r = await page.locator(selector).boundingBox()
    await page.mouse.click(r.x + x * r.width, r.y + y * r.height)
  }
  const layers = page.locator('.cc-image-layer-row:not(.is-hidden-layer)')
  const object = (name) =>
    page.locator('.cc-scene-outliner-wrap [role=treeitem]').filter({ has: page.getByText(name, { exact: true }) })
  const start = async () => {
    await click('空白画布')
    await click('合成预览')
    await preview()
    await click('搭建影棚')
    await object('背景墙').waitFor()
  }
  return { page, props, click, side, lamp, slider, preview, mark, layers, object, start, errors }
}

test('实测样片可转动、添加局部调节点、刷掉补光、分灯回传并重新编辑，全程不提交云端', async (t) => {
  const { page, props, click, side, lamp, slider, mark, preview, start, layers, errors } = await setup(t)
  await start()
  await click('从画布添加')
  await click('试用实测法线 · LUNE')
  await props.getByText(/实测样片/).waitFor()
  assert.equal(await lamp('棚拍主光').isChecked(), false)
  await lamp('棚拍主光').check()
  await slider('棚拍主光 · 受光强度').fill('155')
  await side('体积')
  await mark('.sx-hot', 0.47, 0.31)
  await slider('局部厚度').fill('122')
  const spin = page.locator('.sx-spin canvas')
  const box = await spin.boundingBox()
  await page.mouse.move(box.x + 18, box.y + 44)
  await page.mouse.down()
  await page.mouse.move(box.x + 52, box.y + 47, { steps: 3 })
  await page.mouse.up()
  await side('透明平面')
  await side('拟合体积')
  assert.equal(await slider('局部厚度').inputValue(), '122')
  await side('受光')
  await side('保护原光')
  await mark('.cx-frame', 0.5, 0.5)
  await page.keyboard.press('Escape')
  assert.equal(await props.getByRole('button', { name: '清除保护' }).isEnabled(), true)
  await page.keyboard.press('ControlOrMeta+z')
  assert.equal(await props.getByRole('button', { name: '清除保护' }).isDisabled(), true)
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await lamp('暖色轮廓灯').check()
  await side('保留原光')
  await side('恢复补光')
  await click('分层输出设置')
  await click('按灯光拆分')
  await click('分层回传 2D')
  const layer = layers.filter({ hasText: 'LUNE · 棚拍主光 · 补光' })
  await layer.waitFor({ timeout: 25000 })
  assert.match(await layer.innerText(), /滤色/)
  assert.equal(await layers.filter({ hasText: /LUNE .*补光/ }).count(), 2)
  await click('回场景', layer)
  await preview()
  await side('主体受光')
  assert.equal(await slider('棚拍主光 · 受光强度').inputValue(), '155')
  assert.equal(await props.getByRole('button', { name: '清除保护' }).isEnabled(), true)
  await side('体积')
  assert.equal(await slider('局部厚度').inputValue(), '122')
  await side('受光')
  await lamp('暖色轮廓灯').uncheck()
  await click('分层输出设置')
  await page.getByLabel('仅回传补光').check()
  await click('回传补光')
  await page.locator('.cc-scene-editor').waitFor({ state: 'detached' })
  const hidden = page.locator('.cc-image-layer-row.is-hidden-layer')
  await hidden.filter({ hasText: 'LUNE · 暖色轮廓灯 · 补光' }).waitFor()
  assert.equal(await hidden.filter({ hasText: /投射影|接触影/ }).count(), 0)
  assert.equal(await layers.filter({ hasText: /LUNE .*补光/ }).count(), 1)
  const visible = await layers.locator('strong').allTextContents()
  const added = visible.indexOf('LUNE · 棚拍主光 · 补光')
  assert.ok(
    added > visible.indexOf('棚拍主光 · 投射影') && added < visible.indexOf('LUNE'),
    JSON.stringify(visible),
  )
  await page.keyboard.press('ControlOrMeta+z')
  await hidden.filter({ hasText: 'LUNE · 暖色轮廓灯 · 补光' }).waitFor({ state: 'detached' })
  assert.equal(await layers.filter({ hasText: /LUNE .*补光/ }).count(), 2)
  assert.deepEqual(errors, [])
})

test('原位补光保留照片，既不复制主体也不重造地面影，导入法线可预览后采用', async (t) => {
  const { page, props, click, side, lamp, preview, object, layers, errors } = await setup(t)
  await page.locator('.vf-start-main input[type=file]').setInputFiles('public/cg-demo-assets/subject-bottle.png')
  await click('合成预览')
  await preview()
  await object('构图方块').click()
  await side('停用')
  await click('提取元素')
  const edit = page.locator('.cx-mask')
  await click('框选', edit)
  const b = await edit.locator('canvas').boundingBox()
  await page.mouse.move(b.x + 1, b.y + 1)
  await page.mouse.down()
  await page.mouse.move(b.x + b.width - 1, b.y + b.height - 1, { steps: 3 })
  await page.mouse.up()
  await edit.getByLabel('放置方式').selectOption('light')
  await click('添加到场景', edit)
  await lamp('棚拍主光').check()
  await props.getByText(/只回传新增补光/).waitFor()
  const upload = props.getByLabel('选择法线贴图')
  await upload.setInputFiles('public/cg-demo-assets/subject-bottle-normal.png')
  await side('试看')
  await page.getByText('法线候选 · 试看').waitFor()
  assert.equal(await page.getByRole('button', { name: '分层回传 2D' }).isDisabled(), true)
  await side('采用法线')
  await props.getByRole('button', { name: '已导入', exact: true }).waitFor()
  await side('返回合成属性')
  for (const n of ['入镜', '投影'])
    assert.equal(await props.getByRole('button', { name: n, exact: true }).getAttribute('aria-pressed'), 'false')
  await click('分层回传 2D')
  await layers.filter({ hasText: '底图元素 · 补光' }).waitFor({ timeout: 20000 })
  assert.equal(await layers.count(), 2)
  assert.deepEqual(errors, [])
})

test('助手只接收所选裁片，确认前不发送，逐项试看、一起撤销，NB3 由创作者另行确认', async (t) => {
  const { page, props, side, lamp, slider, object, start, errors } = await setup(t)
  let calls = 0,
    normal = 0,
    payload
  await page.route('**/__cg-demo/subject/plan', async (route) => {
    calls++
    payload = route.request().postDataJSON()
    await route.fulfill({
      json: {
        note: '确认轮廓与厚度',
        tools: [
          {
            name: 'fit_volume',
            args: { subject: 's1', depth: 0.43, pins: [{ x: 0.5, y: 0.2, radius: 0.2, depth: 0.75, shift: 0.1 }] },
          },
          { name: 'set_light', args: { subject: 's1', light: 'l1', lit: true } },
          { name: 'set_gain', args: { subject: 's1', gain: 1.2 } },
          { name: 'prepare_nb3_normal', args: { subject: 's1' } },
        ],
      },
    })
  })
  await page.route('**/__cg-demo/nb3/jobs', async (route) => {
    normal++
    await route.fulfill({ json: { jobId: 'test-job' } })
  })
  await page.route('**/__cg-demo/nb3/jobs/test-job', async (route) =>
    route.fulfill({ json: { status: 'failed', candidates: [{ errorMessage: '测试失败，不收费' }] } }),
  )
  await start()
  await page
    .getByLabel('导入图像元素')
    .setInputFiles(['public/cg-demo-assets/subject-bottle.png', 'public/cg-demo-assets/fg-cone.png'])
  await object('subject-bottle').click()
  await side('光影助手')
  const text = props.getByLabel('主体光影指令')
  await text.fill('按轮廓拟合。')
  await text.press('g')
  assert.match(await text.inputValue(), /g$/)
  await side('检查发送范围')
  assert.equal(calls, 0)
  await side('确认分析')
  await props.getByText('确认轮廓与厚度').waitFor()
  assert.equal(calls, 1)
  assert.equal(payload.images.length, 1)
  assert.equal(payload.context.subjects.length, 1)
  assert.equal(JSON.stringify(payload.context).includes('subject-bottle'), false)
  await props.locator('.sx-call').filter({ hasText: '120%' }).click()
  await side('试看方案')
  await page.getByText('助手方案 · 试看').waitFor()
  await side('应用所选')
  await props.getByText('确认生成法线').waitFor()
  assert.equal(normal, 0)
  assert.equal(await lamp('棚拍主光').isChecked(), true)
  assert.equal(await slider('补光强度').inputValue(), '100')
  await side('确认生成法线')
  await props.getByText('测试失败，不收费').waitFor()
  assert.equal(normal, 1)
  await side('移除记录')
  await side('体积')
  assert.equal(await slider('厚度').inputValue(), '43')
  assert.equal(await slider('局部厚度').inputValue(), '75')
  await page.keyboard.press('ControlOrMeta+z')
  await props.getByText('自动拟合体积').waitFor()
  await side('受光')
  assert.equal(await lamp('棚拍主光').isChecked(), false)
  await object('fg-cone').click()
  await side('主体受光')
  assert.equal(await lamp('棚拍主光').isChecked(), false)
  assert.deepEqual(errors, [])
})

test('本机建议按轮廓生成调节点，独立体积代理支持原生 G/R/S，保留主体与接影排除', async (t) => {
  const { page, props, click, side, slider, object, start, errors } = await setup(t)
  await start()
  await page.getByLabel('导入图像元素').setInputFiles('public/cg-demo-assets/subject-bottle.png')
  await object('subject-bottle').waitFor()
  await side('光影助手')
  await props.getByLabel('试补光').check()
  await side('查看本机建议')
  await props.getByText(/1 处微调/).waitFor()
  await side('试看方案')
  await page.getByText('本机建议 · 试看').waitFor()
  await side('应用所选')
  await slider('局部厚度').waitFor()
  assert.ok(+(await slider('局部厚度').inputValue()) < 100)
  await props.locator('.sx-catch summary').click()
  await props.getByLabel('投影到 棚景地面').uncheck()
  await side('单独移动代理')
  const child = object('subject-bottle · 体积代理')
  await child.waitFor()
  for (const [key, label] of [
    ['r', '旋转'],
    ['s', '缩放'],
    ['g', '移动'],
  ]) {
    await page.keyboard.press(key)
    await page
      .locator('.cc-scene-status')
      .filter({ hasText: label + ' ·' })
      .waitFor()
    if (key === 'g') for (const k of ['x', '0', '.', '3', 'Enter']) await page.keyboard.press(k)
    else await page.keyboard.press('Escape')
  }
  await side('返回主体调形')
  await props.locator('.sx-catch summary').click()
  assert.equal(await props.getByLabel('投影到 棚景地面').isChecked(), false)
  await props.getByLabel('投影到 棚景地面').check()
  await side('选择体积代理')
  await click('自由视角')
  await page.getByRole('button', { name: '照片机位' }).waitFor()
  await click('照片机位')
  await side('返回主体调形')
  await side('受光')
  assert.equal(await props.getByRole('checkbox', { checked: true }).count(), 1)
  assert.deepEqual(errors, [])
})
test('法线确认前不提交，任务跨 2D 切换保留，更换素材后的旧候选不能覆盖当前版本', async (t) => {
  const { page, props, click, side, object, start, preview, errors } = await setup(t)
  let sent
  let finish
  const paused = new Promise((resolve) => {
    finish = resolve
  })
  let created = 0
  await page.route('**/__cg-demo/nb3/jobs', async (route) => {
    created++
    sent = route.request().postDataJSON()
    await route.fulfill({ json: { jobId: 'queued-map' } })
  })
  await page.route('**/__cg-demo/nb3/jobs/queued-map', async (route) => {
    await paused
    await route.fulfill({
      json: { status: 'done', candidates: [{ status: 'ready', imageUrl: '/__cg-demo/nb3/image/test' }] },
    })
  })
  await start()
  await page.getByLabel('导入图像元素').setInputFiles('public/cg-demo-assets/subject-bottle.png')
  await object('subject-bottle').waitFor()
  await side('主体受光')
  await side('NB3 法线')
  await props.getByAltText('主体硬蒙版').waitFor()
  assert.equal(created, 0)
  await side('确认生成法线')
  await props.getByText('暂停查询').waitFor()
  assert.equal(sent.confirm, true)
  assert.equal(sent.purpose, 'subject-normal')
  assert.equal(sent.count, 1)
  assert.equal(sent.references, undefined)
  assert.match(sent.baseImageDataUrl, /^data:image\/png;base64,/)
  assert.match(sent.maskImageDataUrl, /^data:image\/png;base64,/)
  await click('2D 合成')
  await click('合成预览')
  await preview()
  await object('subject-bottle').click()
  await side('主体受光')
  await props.getByText('暂停查询').waitFor()
  await side('返回合成属性')
  await props.getByLabel('选择替换素材').setInputFiles('public/cg-demo-assets/fg-cone.png')
  await side('应用替换')
  await side('主体受光')
  // Simulate a provider respecting the padded upload dimensions.
  const generated = await page.evaluate(async (url) => {
    const img = new Image()
    img.src = url
    await img.decode()
    const c = document.createElement('canvas')
    c.width = img.width
    c.height = img.height
    c.getContext('2d').fillStyle = '#8080ff'
    c.getContext('2d').fillRect(0, 0, c.width, c.height)
    return c.toDataURL().split(',')[1]
  }, sent.baseImageDataUrl)
  await page.route('**/__cg-demo/nb3/image/test', (route) =>
    route.fulfill({ body: Buffer.from(generated, 'base64'), contentType: 'image/png' }),
  )
  finish()
  await props.getByText(/无法直接覆盖新版/).waitFor()
  assert.equal(await props.getByRole('button', { name: '采用法线' }).isDisabled(), true)
  assert.equal(created, 1)
  assert.deepEqual(errors, [])
})
