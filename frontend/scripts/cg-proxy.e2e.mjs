// Run from frontend. Each fixture uses a new Vite instance, no external generation.
import assert from 'node:assert/strict'
import test from 'node:test'
import { openDemo } from './cg-demo-browser.mjs'

async function fixture(t) {
  const page = await openDemo(t)
  const errors = []
  page.setDefaultTimeout(16000)
  page.on('console', (msg) => {
    if (msg.type() === 'error' && msg.text().includes('ERROR:')) errors.push(msg.text().slice(0, 800))
  })
  await page.route('**/__cg-demo/tripo/jobs**', (route) => {
    errors.push('unexpected tripo')
    return route.abort()
  })
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/__cg-demo/nb3/jobs**', (route) => {
    errors.push('unexpected cloud job')
    return route.abort()
  })
  t.after(() => assert.deepEqual(errors, []))
  return page
}

test('Tripo 实测 GLB · 逐灯遮光、投影、原片、法线及单通道回传', async (t) => {
  const page = await fixture(t)
  const v = await page.evaluate(async () => {
    const load = (path) => import('/src/cg-composite-demo/' + path + '.ts')
    const { createCompositor, paintFrame } = await load('composition/renderer')
    const { makeBlankSceneDoc } = await load('demoSceneData')
    const { createComposition } = await load('composition/document')
    const { imageObject, aimLight, surface } = await load('composition/commands')
    const { lensCamera } = await load('composition/geometry')
    const { source, elementImage } = await load('composition/media')
    const { newCanvas, asCanvas } = await load('shotImages')
    const { applyTool } = await load('composition/subject/tools')
    const { alignedNormal } = await load('composition/subject/normal')
    const scene = makeBlankSceneDoc().doc.scene
    const [lens, box, key, fill] = scene.objects
    const { camera } = lensCamera(scene, lens.id, 600)
    const doc = createComposition()
    const element = elementImage(source(await asCanvas('/cg-demo-assets/subject-bottle.png'), 'bottle'))
    const reference = alignedNormal(
      element,
      await asCanvas('/cg-demo-assets/subject-bottle-normal.png'),
      'nb3',
      'bottle',
    )
    const { object, entry } = imageObject(scene.objects, camera, element, false)
    const id = object.id
    scene.objects.push(object)
    box.transform.position = [1.04, 0, 0]
    box.transform.scale = [0.65, 0.65, 0.65]
    const floor = surface(scene.objects, 'ground')
    scene.objects.push(floor.object)
    doc.entries[floor.object.id] = floor.entry
    key.light = { ...key.light, color: '#ffa460', intensity: 3, cast_shadow: true }
    fill.light = { ...key.light, color: '#84c0ff' }
    key.transform = aimLight(scene.objects, key, -65, 15).transform
    fill.transform = aimLight(scene.objects, fill, 55, 26).transform
    const base = { ...entry, litBy: { [key.id]: true, [fill.id]: true } }
    const fitted = applyTool(base, {
      name: 'fit_volume',
      args: { subject: id, pins: [{ x: 0.5, y: 0.38, depth: 1.5, shift: 0.2, radius: 0.18 }] },
    })
    doc.entries[id] = fitted
    const { loadModel } = await load('composition/proxy/model')
    const { fitModel, silhouetteOf, overlap } = await load('composition/proxy/match')
    const { withPart, eyeFor } = await load('composition/proxy/geometry')
    const { readSilhouette } = await load('composition/subject/field')
    const model = await loadModel(
      await (await fetch('/cg-demo-assets/subject-bottle.glb')).blob(),
      'LUNE',
      'sample',
    )
    const field = readSilhouette(element.pixels)
    const part = fitModel(model, field, element.bounds)
    const fit = overlap(field.solid, silhouetteOf([part], element.bounds, field.width, field.height))
    const attached = withPart(base, part, eyeFor(scene.objects, id, camera))
    const rig = attached.subject.rig
    const set = (args = {}, cast = true) => {
      doc.entries[id] = {
        ...attached,
        flags: { ...attached.flags, cast },
        subject: { ...attached.subject, rig: { ...rig, ...args } },
      }
    }
    const comp = createCompositor()
    const draw = (extra = {}) =>
      comp.render(scene, lens.id, doc, { side: 600, layeredLight: true, split: 'light', ...extra })
    const lamp = (frame, lightId) => frame.layers.find((l) => l.illumination && l.lightId === lightId)?.canvas
    const body = (frame, key) => frame.layers.find((l) => l.key === 'object:' + key).canvas
    const pix = (c) => c.getContext('2d').getImageData(0, 0, c.width, c.height).data
    const sum = (canvas, index = 3) =>
      pix(canvas).reduce((total, v, i) => (i % 4 === index ? total + v : total), 0)
    const delta = (a, b) => {
      const p = pix(a),
        q = pix(b)
      let d = 0
      for (let i = 0; i < p.length; i++) d += Math.abs(p[i] - q[i])
      return d / p.length
    }
    // A photographed plate is opaque. Test the visible result, not unpremultiplied
    // RGB from sub-pixel shadow edges on a transparent framebuffer.
    const plate = newCanvas(600, 400)
    const pctx = plate.getContext('2d')
    pctx.fillStyle = '#828282'
    pctx.fillRect(0, 0, 600, 400)
    const composite = (frame) => {
      const canvas = newCanvas(frame.width, frame.height)
      paintFrame(canvas.getContext('2d'), frame, plate, 'composite')
      return canvas
    }

    try {
      const before = draw()
      set({ occlusion: 0 })
      const model = draw()
      set({ occlusion: 1, fringe: 0.7 })
      const full = draw()
      const target = draw({ onlyLights: true, target: { objectId: id, channelId: key.id } })
      set({ occlusion: 1, fringe: 0.7 }, false)
      const uncast = draw()
      set({ occlusion: 0, normals: 0 })
      const flat = draw()
      const previous = doc.entries[id]
      doc.entries[id] = {
        ...previous,
        subject: {
          ...previous.subject,
          normal: 'map',
          map: reference.map,
          rig: { ...previous.subject.rig, normals: 0.4 },
        },
      }
      const mixed = draw()
      const { difference } = await load('composition/proxy/requests')
      const largeFit = Number(difference([{ ...part, pose: { ...part.pose, scale: 2 } }], element).percent)
      // A prop just in front of a photographic card is occluded only
      // when the actual registered mesh reaches closer to the camera.
      const prop = structuredClone(object)
      prop.id = 'thin-prop'
      prop.name = '贴近原片的道具'
      prop.transform.position[2] += 0.025
      scene.objects.push(prop)
      doc.entries[prop.id] = {
        role: 'geometry',
        flags: { visible: true, cast: false, block: true, receive: false },
      }
      const crossing = (depth) => {
        set({ depth, grounded: false }, false)
        doc.entries[id].flags.visible = false
        return sum(body(draw({ layeredLight: false }), prop.id))
      }
      const depthOff = crossing(false),
        depthOn = crossing(true)
      scene.objects.pop()
      delete doc.entries[prop.id]
      key.transform = aimLight(scene.objects, key, 165, 17).transform
      const soft = newCanvas(element.pixels.width, element.pixels.height)
      const ctx = soft.getContext('2d')
      ctx.globalAlpha = 0.5
      ctx.drawImage(element.pixels, 0, 0)
      const fringeFrame = (fringe, transmission) => {
        set({
          normals: 0,
          occlusion: 0,
          fringe,
          transmission,
          parts: [{ ...part, pose: { ...part.pose, scale: 0.56 } }],
        })
        doc.entries[id].image = { ...element, pixels: soft }
        return draw()
      }
      const flatEdge = fringeFrame(0, 0),
        litEdge = fringeFrame(0.9, 0.85)
      const shadow = (frame) => frame.layers.find((l) => l.key === 'cast:' + key.id).canvas
      return {
        depthOff,
        depthOn,
        largeFit,
        transmission: sum(lamp(litEdge, key.id)) - sum(lamp(flatEdge, key.id)),
        fringe: delta(shadow(litEdge), shadow(flatEdge)),
        triangles: part.asset.indices.length / 3,
        fit,
        intensity: sum(lamp(full, key.id)),
        unoccluded: sum(lamp(model, key.id)),
        self: delta(lamp(full, key.id), lamp(model, key.id)),
        map: delta(lamp(mixed, key.id), lamp(flat, key.id)),
        normal: delta(lamp(model, key.id), lamp(flat, key.id)),
        keep: delta(body(full, id), body(before, id)),
        noCast: delta(lamp(full, key.id), lamp(uncast, key.id)),
        change: delta(shadow(full), shadow(uncast)),
        ground: delta(shadow(before), shadow(model)),
        composite: delta(composite(before), composite(model)),
        one: delta(lamp(target, key.id), lamp(full, key.id)),
      }
    } finally {
      comp.dispose()
    }
  })
  assert.ok(v.largeFit < 45, JSON.stringify(v))
  assert.ok(v.depthOn < v.depthOff, JSON.stringify(v))
  assert.ok(v.transmission > 0 && v.fringe > 0, JSON.stringify(v))
  assert.ok(v.composite > 0)
  assert.equal(v.triangles, 87160)
  assert.ok(v.fit > 0.8)
  assert.ok(v.intensity > 0 && v.unoccluded > v.intensity)
  assert.ok(v.self > 0 && v.change > 0 && v.ground > 0 && v.map > 0 && v.normal > 0)
  assert.equal(v.noCast, 0)
  assert.equal(v.keep, 0)
  assert.equal(v.one, 0)
})

async function studio(t) {
  const page = await fixture(t)
  const props = page.locator('.cx-inspector')
  const click = (name, scope = page) => scope.getByRole('button', { name, exact: true }).click()
  const side = (name) => click(name, props)
  const light = (n) => props.getByLabel(n + ' · 受光', { exact: true })
  const layer = (n) =>
    page
      .locator('.cc-image-layer-row:not(.is-hidden-layer)')
      .filter({ has: page.getByText(n, { exact: true }) })
  const object = (n) =>
    page
      .locator('.cc-scene-outliner-wrap [role=treeitem]')
      .filter({ has: page.getByText(n, { exact: true }) })
  const preview = () => page.locator('.cx-frame[data-rendered]').waitFor()
  const output = async (split) => {
    await click('分层输出设置')
    await click(split)
  }
  await click('空白画布')
  await click('合成预览')
  await preview()
  await click('搭建影棚')
  await object('背景墙').waitFor()
  await click('从画布添加')
  await click('试用实测法线 · LUNE')
  await props.getByText(/实测样片/).waitFor()
  await light('棚拍主光').check()
  await light('暖色轮廓灯').check()
  return { page, props, click, side, light, layer, object, preview, output }
}

test('本地 GLB 及实测模型可选用、拖动部件、逐灯回传和改稿', async (t) => {
  const { page, props, click, side, layer, output, preview } = await studio(t)
  await side('模型')
  await side('试用 Tripo 实测模型 · 本机')
  await props.getByText('模型候选').waitFor()
  await side('试看模型')
  await side('代理')
  await side('看原版')
  await side('采用模型')
  await props.getByText('1 个部件启用').waitFor()
  const pin = props.getByLabel('模型轮廓对比')
  await pin.scrollIntoViewIfNeeded()
  const box = await pin.boundingBox()
  await page.mouse.move(box.x + box.width * 0.49, box.y + box.height * 0.3)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.68, box.y + box.height * 0.34, { steps: 4 })
  await page.mouse.up()
  await props.getByLabel('局部深度').fill('12')
  await props.getByLabel('自身遮光').fill('49')
  await side('添加部件或新版本')
  await props.getByLabel('选择代理 GLB').setInputFiles('public/cg-demo-assets/subject-bottle.glb')
  await side('叠加为部件')
  await side('采用模型')
  await props.getByText('2 个部件启用').waitFor()
  await side('叠加模型 2')
  await props.getByText('1 个部件启用').waitFor()
  await props.getByText('位置、比例和朝向').click()
  await props.getByLabel('厚度比例').fill('117')
  await output('按灯光拆分')
  await click('分层回传 2D')
  const key = 'LUNE · 棚拍主光 · 补光'
  await layer(key).waitFor()
  await click('回场景', layer(key))
  await preview()
  await side('模型代理')
  assert.equal(await props.getByLabel('自身遮光').inputValue(), '49')
  assert.equal(await props.getByLabel('厚度比例').inputValue(), '117')
  assert.equal(await props.getByLabel('模型控制点 1').count(), 1)
  await props.getByLabel('网格法线').fill('90')
  await page.getByRole('button', { name: /联动 · [1-9]/ }).waitFor()
  await click('2D 合成')
  await layer(key).waitFor()
  assert.equal(await layer(key).count(), 1)
})
test('模型云端确认、取消、补图、暂停和恢复查询、下载、采用，切换 2D 不重复提交', async (t) => {
  const { page, props, side, click } = await studio(t)
  const posts = [],
    queries = []
  let hold = true
  const { readFile } = await import('node:fs/promises')
  const file = await readFile('public/cg-demo-assets/subject-bottle.png')
  const model = await readFile('public/cg-demo-assets/subject-bottle.glb')
  await page.route('**/__cg-demo/tripo/status', (r) => r.fulfill({ json: { ready: true } }))
  await page.route('**/__cg-demo/tripo/jobs**', async (r) => {
    if (r.request().method() === 'POST') {
      const body = r.request().postDataJSON()
      posts.push(body)
      return r.fulfill({ json: { id: body.requestId } })
    }
    const url = new URL(r.request().url())
    const suffix = url.pathname.split('/jobs/')[1].split('/')
    const job = posts.find((p) => p.requestId === suffix[0])
    if (!job) return r.fulfill({ status: 404 })
    if (suffix[1])
      return r.fulfill(
        suffix[1] === 'model'
          ? { contentType: 'model/gltf-binary', body: model }
          : { contentType: 'image/png', body: file },
      )
    queries.push(job.step)
    return r.fulfill({
      json: {
        id: job.requestId,
        step: job.step,
        status: hold ? 'running' : 'ready',
        progress: hold ? 27 : 100,
        message: 'Tripo 生成中',
        credits: job.step === 'views' ? 10 : 20,
        taskId: 'test-' + job.step,
        assets: job.step === 'views' ? ['front', 'left', 'back', 'right'] : ['model'],
      },
    })
  })
  await side('模型')
  await side('从当前裁片单图建模')
  await props.getByText(/预计 20 积分/).waitFor()
  await side('取消')
  assert.equal(posts.length, 0)
  await side('Tripo 补图')
  await side('确认发送')
  await props.getByText('27%').waitFor()
  await side('暂停查询')
  await props.getByText(/暂停查询中/).waitFor()
  hold = false
  await side('恢复查询')
  await props.locator('.px-view img').last().waitFor()
  assert.equal(posts.length, 1)
  assert.equal(posts[0].step, 'views')
  assert.deepEqual(Object.keys(posts[0].images), ['front'])
  assert.equal(posts[0].confirm, true)
  await side('对照视图')
  const modal = page.getByRole('dialog', { name: '检查建模素材' })
  assert.equal(await modal.locator('img').count(), 4)
  await click('检查左侧', modal)
  assert.equal(await modal.locator('img').count(), 1)
  await page.keyboard.press('ArrowRight')
  await modal.getByRole('img', { name: '背面' }).waitFor()
  await page.keyboard.press('Escape')
  await modal.waitFor({ state: 'hidden' })
  await side('移除左侧')
  await side('交换左右')
  await props.getByLabel('模型面数上限').selectOption('350000')
  await side('用 3 张视图建模')
  await side('确认发送')
  await props.getByText('模型候选').waitFor()
  assert.equal(posts.length, 2)
  assert.equal(posts[1].faces, 350000)
  assert.deepEqual(Object.keys(posts[1].images).sort(), ['back', 'front', 'left'])
  assert.ok(queries.filter((k) => k === 'views').length >= 2)
  const pending = page.waitForEvent('download')
  await side('保存原始 GLB')
  const download = await pending
  assert.ok((await readFile(await download.path())).equals(model))
  await click('2D 合成')
  await click('合成预览')
  await page
    .locator('.cc-scene-outliner-wrap [role=treeitem]')
    .filter({ has: page.getByText('LUNE', { exact: true }) })
    .click()
  await side('模型代理')
  await props.getByText('模型候选').waitFor()
  await side('采用模型')
  await props.getByText('1 个部件启用').waitFor()
  assert.equal(posts.length, 2)
})
test('手工三视图与 NB3 四宫格拆分后逐格核对，不能自动提交到 Tripo', async (t) => {
  const { page, props, side, click, object } = await studio(t)
  const { readFile } = await import('node:fs/promises')
  const png = await readFile('public/cg-demo-assets/subject-bottle.png')
  const requests = []
  await page.route('**/__cg-demo/nb3/jobs', (r) => {
    requests.push(r.request().postDataJSON())
    return r.fulfill({ json: { jobId: 'proxy-views-test' } })
  })
  await page.route('**/__cg-demo/nb3/jobs/proxy-views-test', (r) =>
    r.fulfill({
      json: { status: 'done', candidates: [{ status: 'ready', imageUrl: '/__cg-demo/nb3/image/fourtest' }] },
    }),
  )
  const grid = await page.evaluate(() => {
    const c = document.createElement('canvas')
    c.width = c.height = 200
    const ctx = c.getContext('2d')
    for (const [i, color] of ['red', 'blue', 'green', 'white'].entries()) {
      ctx.fillStyle = color
      ctx.fillRect((i % 2) * 100, Math.floor(i / 2) * 100, 100, 100)
    }
    return c.toDataURL().split(',')[1]
  })
  await page.route('**/__cg-demo/nb3/image/fourtest', (r) =>
    r.fulfill({ contentType: 'image/png', body: Buffer.from(grid, 'base64') }),
  )
  await side('模型')
  await side('试用 Tripo 实测模型 · 本机')
  await side('采用模型')
  await side('添加部件或新版本')
  const picker = page.waitForEvent('filechooser')
  await side('横排三视图')
  await (await picker).setFiles({ name: 'views.png', mimeType: 'image/png', buffer: png })
  await props.getByRole('button', { name: '用 3 张视图建模' }).waitFor()
  await side('NB3 补图')
  assert.equal(requests.length, 0)
  await side('确认发送')
  await props.getByRole('button', { name: '用 4 张视图建模' }).waitFor()
  await object('棚拍主光').click()
  await click('LUNE · 视图待检查')
  await props.getByRole('button', { name: '用 4 张视图建模' }).waitFor()
  const samples = await props.locator('.px-view img').evaluateAll(async (images) => {
    const ctx = document.createElement('canvas').getContext('2d')
    return Promise.all(
      images.map(async (i) => {
        await i.decode()
        ctx.drawImage(i, 0, 0)
        return [i.alt, ...ctx.getImageData(50, 50, 1, 1).data.slice(0, 3)]
      }),
    )
  })
  assert.deepEqual(samples, [
    ['正面', 255, 0, 0],
    ['左侧', 0, 0, 255],
    ['背面', 0, 128, 0],
    ['右侧', 255, 255, 255],
  ])
  assert.equal(requests.length, 1)
  assert.equal(requests[0].purpose, 'proxy-views')
  assert.equal(requests[0].aspectRatio, '1:1')
  assert.equal(requests[0].count, 1)
  assert.equal(requests[0].confirm, true)
  assert.equal(requests[0].references, undefined)
  await side('返回已绑定模型')
  await props.getByText('1 个部件启用').waitFor()
  await side('添加部件或新版本')
  await props.getByRole('button', { name: '用 4 张视图建模' }).waitFor()
  assert.equal(requests.length, 1)
})
test('照片原位补光从已付费任务找回模型，沿用关闭投影，单独调遮光只回传补光', async (t) => {
  const page = await fixture(t)
  await page.setViewportSize({ width: 1100, height: 750 })
  const props = page.locator('.cx-inspector')
  const click = (name, root = page) => root.getByRole('button', { name, exact: true }).click()
  const side = (name) => click(name, props)
  const taskId = 'aaaa0000-1111-2222-3333-4444bbbb5555'
  const ticket = {
    id: 'aaaabbbb-1111-2222-3333-4444bbbb5555',
    taskId,
    step: 'multi',
    status: 'ready',
    credits: 20,
    assets: ['model'],
  }
  const { readFile } = await import('node:fs/promises')
  const api = []
  await page.route('**/__cg-demo/tripo/status', (r) => r.fulfill({ json: { ready: true } }))
  await page.route('**/__cg-demo/tripo/recover', (r) => {
    api.push(r.request().postDataJSON())
    return r.fulfill({ json: ticket })
  })
  await page.route('**/__cg-demo/tripo/jobs/' + ticket.id, (r) => r.fulfill({ json: ticket }))
  await page.route('**/__cg-demo/tripo/jobs/' + ticket.id + '/model', async (r) =>
    r.fulfill({
      contentType: 'model/gltf-binary',
      body: await readFile('public/cg-demo-assets/subject-bottle.glb'),
    }),
  )
  await page
    .locator('.vf-start-main input[type=file]')
    .setInputFiles('public/cg-demo-assets/subject-bottle.png')
  await click('合成预览')
  await page.locator('.cx-frame[data-rendered]').waitFor()
  await page.locator('.cc-scene-outliner-wrap [role=treeitem]').filter({ hasText: '构图方块' }).click()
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
  await props.getByLabel('棚拍主光 · 受光', { exact: true }).check()
  await side('模型')
  await props.getByText('凭任务号找回 Tripo 结果').click()
  await props.getByLabel('Tripo 任务号').fill(taskId)
  await side('找回已有结果')
  await props.getByText('模型候选').waitFor()
  await side('采用模型')
  await props.getByText('1 个部件启用').waitFor()
  await props.getByText('Tripo · 20 积分').click()
  await props.getByText(taskId).waitFor()
  assert.deepEqual(api, [{ taskId }])
  assert.equal(await props.getByLabel('模型向外投影').isChecked(), false)
  await props.getByLabel('自身遮光').fill('85')
  await props.getByLabel('贴合支撑面').uncheck()
  await side('返回合成属性')
  for (const name of ['投影', '入镜'])
    assert.equal(await props.getByRole('button', { name, exact: true }).getAttribute('aria-pressed'), 'false')
  await click('分层回传 2D')
  const layers = page.locator('.cc-image-layer-row')
  await layers.filter({ hasText: '底图元素 · 补光' }).waitFor()
  assert.equal(await layers.count(), 2)
})

test('从大纲找到候选，模型与法线单独开关并恢复原有像素、深度与投影设置', async (t) => {
  const { page, props, click, side, object, light } = await studio(t)
  const frame = page.locator('.cx-frame[data-rendered]')
  const mesh = props.getByRole('switch', { name: '启用模型代理' })
  const map = props.getByRole('switch', { name: '启用法线贴图' })
  const read = async () =>
    frame.evaluate(async (el) => {
      await new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)))
      return el.toDataURL()
    })
  const inspect = (key) => props.getByRole('button', { name: key, exact: true })
  const isOn = async (el) => (await el.getAttribute('aria-checked')) === 'true'
  const ratio = () => props.getByRole('slider', { name: '网格法线' }).inputValue()
  const base = await read()
  await side('模型')
  await side('试用 Tripo 实测模型 · 本机')
  await props.getByText('模型候选').waitFor()
  assert.equal(await mesh.count(), 0)
  await object('棚拍主光').click()
  const pending = page.getByRole('button', { name: 'LUNE · 模型待采用' })
  assert.ok(
    await pending.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    '大纲中的模型状态需要完整可读',
  )
  await pending.click()
  await side('试看模型')
  await side('代理')
  await side('看原版')
  assert.ok((await read()) === base, '结束试看应回到相同的合成预览')
  await side('采用模型')
  assert.equal(await isOn(mesh), true)
  assert.equal(await ratio(), '35')
  assert.equal(await props.getByRole('button', { name: '叠加模型 1' }).count(), 0)
  const combined = await read()
  assert.ok(combined !== base, '采用后画面应有变化')
  await props.getByText('位置、比例和朝向').click()
  await props.getByLabel('厚度比例').scrollIntoViewIfNeeded()
  // The main switch is reachable without scrolling up past the pose controls.
  assert.ok(
    await mesh.evaluate((el) => {
      const b = el.getBoundingClientRect()
      return el.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2))
    }),
  )
  await mesh.click()
  assert.equal(await isOn(mesh), false)
  await props.getByText(/已保留 1 个部件/).waitFor()
  assert.equal(await props.getByText(/个部件启用/).count(), 0)
  assert.ok((await read()) === base, '停用模型后应完全恢复之前的拟合体积和 NB3')
  await side('返回合成属性')
  assert.match(await inspect('投影形体').innerText(), /拟合体积/)
  assert.equal(await isOn(map), true)
  await mesh.click()
  assert.ok((await read()) === combined, '重新启用应复原画面')
  assert.match(await inspect('调整法线混合').innerText(), /NB3 65% · 模型 35%/)
  await side('调整法线混合')
  await props.getByLabel('网格法线').fill('59')
  const tuned = await read()
  await map.click()
  assert.equal(await ratio(), '100')
  assert.ok((await read()) !== tuned, '单独停用 NB3 后应按模型自身法线打光')
  await page.keyboard.press('ControlOrMeta+z')
  assert.equal(await isOn(map), true)
  assert.equal(await ratio(), '59')
  assert.ok((await read()) === tuned, '撤销后恢复混合比例')
  await page.keyboard.press('ControlOrMeta+Shift+z')
  assert.equal(await isOn(map), false)
  await side('返回合成属性')
  await map.click()
  assert.ok((await read()) === tuned)
  await click('LUNE · 模型已启用')
  assert.equal(await ratio(), '59')
  await props.getByLabel('模型向外投影').uncheck()
  await props.getByLabel('使用网格深度').uncheck()
  await props.getByLabel('自身遮光').fill('43')
  await mesh.click()
  await click('LUNE · 模型已停用')
  assert.equal(await isOn(mesh), false)
  await mesh.click()
  assert.equal(await props.getByLabel('模型向外投影').isChecked(), false)
  assert.equal(await props.getByLabel('使用网格深度').isChecked(), false)
  assert.equal(await props.getByLabel('自身遮光').inputValue(), '43')
  await side('设置主体受光')
  assert.equal(await light('棚拍主光').isChecked(), true)
  assert.equal(await light('暖色轮廓灯').isChecked(), true)
  assert.match(await inspect('设置表面法线').innerText(), /NB3 41% · 模型 59%/)
  await side('返回合成属性')
  await page.setViewportSize({ width: 1100, height: 750 })
  assert.deepEqual(
    await props
      .locator('.sx-entry small, .sx-summary span, .sx-switch')
      .evaluateAll((els) =>
        els.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.innerText),
      ),
    [],
  )
  await side('投影形体')
  await side('透明平面')
  await side('模型代理')
  assert.equal(await inspect('模型代理').getAttribute('aria-pressed'), 'true')
  await side('模型')
  await mesh.click()
  await props.getByText(/向外投影已关闭/).waitFor()
  await side('投影')
  assert.equal(await inspect('透明平面').getAttribute('aria-pressed'), 'true')
})
