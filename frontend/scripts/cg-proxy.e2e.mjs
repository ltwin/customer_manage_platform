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
      const { trimPart, exportPart, workPart, replacePart } = await load('composition/proxy/repair')
      const { withNormal } = await load('composition/subject/tools')
      const { adjustProxy } = await load('agent/proxyTools')
      const projection = () => draw().layers.find((layer) => layer.shadow && layer.lightId === key.id).canvas
      set({ grounded: true })
      const intact = projection(),
        lit = lamp(draw(), key.id)
      set({ grounded: true, parts: trimPart(part, element.bounds, (_, y) => y < 0.45, true) })
      const splitShadow = delta(intact, projection()),
        splitLight = delta(lit, lamp(draw(), key.id))
      const shifted = { ...part, pose: { ...part.pose, z: 0.2 } }
      set({ parts: [shifted], grounded: true })
      const shiftedShadow = projection()
      const work = workPart(
        await loadModel(await exportPart(shifted, element), 'unchanged', 'file'),
        element.bounds,
      )
      doc.entries[id] = replacePart(doc.entries[id], 0, work)
      const returnedShadow = delta(shiftedShadow, projection())
      const fallback = applyTool(attached, {
        name: 'set_normals',
        args: { subject: id, source: 'silhouette' },
      })
      const paired = withNormal(fallback, reference.map)
      const lightAt = (fusion, normals) => {
        const preset = adjustProxy(paired, { fusion }, rig.eye)
        const disabled = applyTool(preset, {
          name: 'set_normals',
          args: { subject: id, source: preset.subject.beforeMap },
        })
        doc.entries[id] = adjustProxy(disabled, { normals }, rig.eye)
        return lamp(draw(), key.id)
      }
      const low = lightAt('photo', 0),
        high = lightAt('photo', 1)
      const range = delta(low, high),
        hiddenMode = delta(low, lightAt('mesh', 0)) + delta(high, lightAt('auto', 1))
      doc.entries[id] = fitted
      const before = draw()
      set({ occlusion: 0 })
      const model = draw()
      set({ occlusion: 0, parts: [{ ...part, cast: false }] })
      const partNoShadow = draw()
      set({ occlusion: 0, parts: [{ ...part, shade: false }] })
      const partNoSurface = draw()
      set({ occlusion: 1, parts: [{ ...part, block: false }] })
      const partNoBlock = draw()
      // Distinct geometry subsets must not share a depth or normal atlas.
      set({
        occlusion: 1,
        parts: [
          { ...part, block: false },
          { ...part, shade: false, cast: false, pose: { ...part.pose, x: 0.16 } },
        ],
      })
      const asymmetric = draw()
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
        partCast: delta(shadow(model), shadow(partNoShadow)),
        partSurface: delta(lamp(model, key.id), lamp(partNoSurface, key.id)),
        partBlock: delta(lamp(model, key.id), lamp(partNoBlock, key.id)),
        partShadowUnchanged: delta(shadow(model), shadow(partNoSurface)),
        partLightUnchanged: delta(lamp(model, key.id), lamp(partNoShadow, key.id)),
        separateBuffers: delta(lamp(model, key.id), lamp(asymmetric, key.id)),
        depthOff,
        depthOn,
        largeFit,
        transmission: sum(lamp(litEdge, key.id)) - sum(lamp(flatEdge, key.id)),
        fringe: delta(shadow(litEdge), shadow(flatEdge)),
        splitShadow,
        splitLight,
        returnedShadow,
        range,
        hiddenMode,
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
  assert.ok(v.partCast > 0 && v.partSurface > 0 && v.separateBuffers > 0, JSON.stringify(v))
  assert.equal(v.partBlock, 0)
  assert.equal(v.partShadowUnchanged, 0)
  assert.equal(v.partLightUnchanged, 0)
  assert.ok(v.largeFit < 45, JSON.stringify(v))
  assert.ok(v.depthOn < v.depthOff, JSON.stringify(v))
  assert.ok(v.transmission > 0 && v.fringe > 0, JSON.stringify(v))
  assert.ok(v.composite > 0)
  assert.equal(v.splitShadow, 0)
  assert.ok(v.splitLight < 0.001, JSON.stringify(v))
  assert.equal(v.returnedShadow, 0)
  assert.ok(v.range > 0)
  assert.equal(v.hiddenMode, 0)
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
  const rows = props.locator('.px-name')
  const switches = () =>
    props
      .locator('.px-parts [aria-label^="叠加模型"]')
      .evaluateAll((items) => items.map((el) => el.getAttribute('aria-pressed')))
  await rows.nth(1).click()
  assert.deepEqual(await switches(), ['true', 'false'])
  await side('只看此件')
  await props.getByText(/当前为临时预览/).waitFor()
  await side('返回全部部件')
  assert.deepEqual(await switches(), ['true', 'false'])
  await props.getByText('切换版本', { exact: true }).click()
  await side('确认切换版本')
  assert.deepEqual(await switches(), ['false', 'true'])
  await rows.first().click()
  await props.getByText('切换版本', { exact: true }).click()
  await side('确认切换版本')
  assert.deepEqual(await switches(), ['true', 'false'])
  await props.getByText('匹配校正').click()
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
  await props.getByLabel('结构上限').fill('90')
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
  await props.getByText('NB3 补图要求').click()
  await props.getByLabel('补全说明').fill('保留瓶盖金属环')
  await props.getByLabel(/同时参考上方/).check()
  await side('NB3 补图')
  await props.getByText(/保留瓶盖金属环/).waitFor()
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
  assert.equal(requests[0].viewNotes, '保留瓶盖金属环')
  assert.deepEqual(Object.keys(requests[0].viewGuides).sort(), ['back', 'front', 'left'])
  await side('与补图前的视图交换')
  await props.getByRole('button', { name: '用 3 张视图建模' }).waitFor()
  await side('与补图前的视图交换')
  await props.getByRole('button', { name: '用 4 张视图建模' }).waitFor()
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
  const ratio = () => props.getByRole('slider', { name: /^(结构上限|模型结构)$/ }).inputValue()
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
  assert.equal(await props.getByLabel('受光方式').inputValue(), 'auto')
  assert.equal(await ratio(), '100')
  assert.equal(await props.getByRole('button', { name: '叠加模型 1' }).count(), 0)
  const combined = await read()
  assert.ok(combined !== base, '采用后画面应有变化')
  await props.getByText('匹配校正').click()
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
  assert.match(await inspect('调整受光方式').innerText(), /自适应 · NB3/)
  await side('调整受光方式')
  await props.getByLabel('结构上限').fill('59')
  const tuned = await read()
  await map.click()
  assert.equal(await ratio(), '100')
  assert.ok((await read()) !== tuned, '单独停用 NB3 后应按模型自身法线打光')
  await page.keyboard.press('ControlOrMeta+z')
  assert.equal(await isOn(map), true)
  assert.equal(await ratio(), '59')
  assert.ok((await read()) === tuned, '撤销后恢复结构设置')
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
  assert.match(await inspect('设置表面法线').innerText(), /自适应 · NB3/)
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

test('主视口放大修形、固定点、推拉、保护与分尺度受光可撤销，不干扰地面投影', async (t) => {
  const { page, props, click, side } = await studio(t)
  await side('模型')
  await side('试用 Tripo 实测模型 · 本机')
  await side('采用模型')
  await props.getByText('1 个部件启用').waitFor()
  const frame = page.locator('.cx-frame')
  const read = () =>
    frame.evaluate(async (el) => {
      await new Promise((ok) =>
        requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(ok))),
      )
      return el.toDataURL()
    })
  const drag = async (sx, sy, x, y) => {
    const rect = await page.getByLabel('代理修形视口').boundingBox()
    await page.mouse.move(rect.x + sx * rect.width, rect.y + sy * rect.height)
    await page.mouse.down()
    await page.mouse.move(rect.x + x * rect.width, rect.y + y * rect.height, { steps: 5 })
    await page.mouse.up()
  }
  await side('在视口修形')
  await page.locator('.px-stage .cx-frame[data-rendered]').waitFor()
  const view = props.getByLabel('检查视图')
  const before = await read()
  await click('放大修形视口')
  await drag(0.39, 0.5, 0.45, 0.52)
  await props.getByText('控制点 1', { exact: true }).waitFor()
  const changed = await read()
  assert.ok(before !== changed, '变形应改变匹配图')
  await page.keyboard.press('ControlOrMeta+z')
  assert.ok(before === (await read()), '拖动应只产生一条可撤销记录')
  await page.keyboard.press('ControlOrMeta+Shift+z')
  assert.ok(changed === (await read()))
  await side('固定')
  await drag(0.5, 0.42, 0.5, 0.42)
  await props.getByText('固定点 2', { exact: true }).waitFor()
  await side('推拉')
  await drag(0.55, 0.6, 0.55, 0.52)
  assert.ok(Number(await props.getByLabel('局部深度').inputValue()) > 0)
  await side('锁定部件形状')
  assert.ok(await props.getByRole('button', { name: '拖动' }).isDisabled())
  await side('用贴图')
  const prev = await read()
  await drag(0.48, 0.38, 0.52, 0.6)
  await props.getByText('助手只读', { exact: true }).waitFor()
  const brushed = await read()
  assert.ok(brushed !== prev)
  await side('用模型')
  await drag(0.53, 0.42, 0.57, 0.58)
  assert.ok((await read()) !== brushed)
  await side('擦除')
  await drag(0.48, 0.38, 0.52, 0.6)
  await view.selectOption('fused')
  const detailed = await read()
  await props.getByLabel('贴图细节').fill('0')
  assert.ok((await read()) !== detailed)
  await props.getByLabel('贴图细节').fill('100')
  await view.selectOption('shadows')
  const shadows = await read()
  await props.getByLabel('受光方式').selectOption('mesh')
  assert.ok((await read()) === shadows, '改变表面策略不应改变地面投影')
  await view.selectOption('alignment')
  await page.keyboard.press('Escape')
  await props.getByText(/部件形状已锁定/).waitFor()
  assert.ok(await props.getByRole('button', { name: '在视口修形' }).isDisabled())
  await side('解锁部件 1')
  assert.equal(await props.locator('.sx-hot button').count(), 3)
  await side('检查匹配')
  await view.selectOption('influence')
  assert.equal(await props.getByLabel('保护手绘范围').getAttribute('aria-pressed'), 'true')
  await side('完成')
  assert.equal(await props.getByLabel('受光方式').inputValue(), 'mesh')
})

test('原片和文件都能分件提取，遮挡顺序只裁剪共享像素，主体独立可编辑', async (t) => {
  const page = await fixture(t)
  const click = (name, scope = page) => scope.getByRole('button', { name, exact: true }).click()
  const masks = page.getByLabel('编辑元素蒙版')
  await click('空白画布')
  await click('合成预览')
  await page.locator('.cx-frame[data-rendered]').waitFor()
  const photo = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 700
    canvas.height = 400
    const g = canvas.getContext('2d')
    g.fillStyle = '#222529'
    g.fillRect(0, 0, 700, 400)
    g.fillStyle = '#47ae98'
    g.fillRect(350, 100, 240, 180)
    g.fillStyle = '#da7b3c'
    g.fillRect(110, 140, 280, 170)
    return canvas.toDataURL().split(',')[1]
  })
  await click('从画布添加')
  await page
    .getByLabel('选择待提取照片')
    .setInputFiles({ name: 'items.png', mimeType: 'image/png', buffer: Buffer.from(photo, 'base64') })
  await click('框选', masks)
  const matte = masks.getByLabel('元素蒙版', { exact: true })
  async function select(label, x, y, u, v) {
    const box = await matte.boundingBox()
    await masks.getByLabel('当前主体名称').fill(label)
    await page.mouse.move(box.x + x * box.width, box.y + y * box.height)
    await page.mouse.down()
    await page.mouse.move(box.x + u * box.width, box.y + v * box.height, { steps: 3 })
    await page.mouse.up()
  }
  await select('前景橙盒', 0.155, 0.35, 0.557, 0.775)
  await click('保留并选下一个', masks)
  await select('后景青盒', 0.5, 0.25, 0.843, 0.7)
  await click('透看原片', masks)
  const alphaAtOverlap = () =>
    matte.evaluate((el) => el.getContext('2d').getImageData(el.width * 0.53, el.height * 0.55, 1, 1).data[3])
  assert.equal(await alphaAtOverlap(), 255)
  await masks.getByLabel('重叠处前者优先').check()
  assert.equal(await alphaAtOverlap(), 0)
  await click('检查重叠', masks)
  assert.ok((await alphaAtOverlap()) > 0)
  await click('检查重叠', masks)
  await click('当前主体前移', masks)
  assert.equal(await alphaAtOverlap(), 255)
  await click('修整主体 2 · 前景橙盒', masks)
  assert.equal(await masks.getByLabel('当前主体名称').inputValue(), '前景橙盒')
  assert.equal(await alphaAtOverlap(), 0)
  await click('当前主体前移', masks)
  assert.equal(await alphaAtOverlap(), 255)
  await click('修整主体 2 · 后景青盒', masks)
  assert.equal(await alphaAtOverlap(), 0)
  await click('添加 2 个主体', masks)
  const obj = (n) =>
    page
      .locator('.cc-scene-outliner-wrap [role=treeitem]')
      .filter({ has: page.getByText(n, { exact: true }) })
  await obj('前景橙盒').waitFor()
  await obj('后景青盒').waitFor()
  await page.keyboard.press('ControlOrMeta+z')
  await obj('前景橙盒').waitFor({ state: 'detached' })
  assert.equal(await obj('后景青盒').count(), 0)
  // The native undo projects immediately. Redo becomes valid only when
  // the scene service acknowledges that transaction.
  const saved = () => page.locator('.cc-scene-editor').getByText('已保存', { exact: true }).first().waitFor()
  await saved()
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await obj('后景青盒').waitFor()
  await saved()
  await click('分区')
  await page.getByRole('button', { name: '检查主体 前景橙盒' }).waitFor()
  await click('深度')
  await page.getByText('机位深度 · 近亮远暗').waitFor()
  await click('分区')
  await click('检查主体 后景青盒')
  const props = page.locator('.cx-inspector')
  await click('模型代理', props)
  await props.getByLabel('当前主体裁片').waitFor()
  const alpha = await props.getByLabel('当前主体裁片').evaluate((el) => {
    const g = el.getContext('2d')
    return [
      [0.05, 0.6],
      [0.6, 0.6],
    ].map(([x, y]) => g.getImageData(el.width * x, el.height * y, 1, 1).data[3])
  })
  assert.deepEqual(alpha, [0, 255])
  await obj('前景橙盒').click()
  await click('模型代理', props)
  const solid = await props
    .getByLabel('当前主体裁片')
    .evaluate((el) => el.getContext('2d').getImageData(el.width * 0.95, el.height * 0.5, 1, 1).data[3])
  assert.equal(solid, 255)
})

test('法线大结构与相对细节分离，局部旋转保角，明显错位退回贴图，灯不改变法线', async (t) => {
  const page = await fixture(t)
  const v = await page.evaluate(async () => {
    const load = (path) => import('/src/cg-composite-demo/' + path + '.ts')
    const { createCompositor } = await load('composition/renderer')
    const { makeBlankSceneDoc } = await load('demoSceneData')
    const { createComposition } = await load('composition/document')
    const { imageObject, aimLight } = await load('composition/commands')
    const { lensCamera } = await load('composition/geometry')
    const { source, elementImage } = await load('composition/media')
    const { newCanvas } = await load('shotImages')
    const { withPart, eyeFor } = await load('composition/proxy/geometry')
    const { influence } = await load('composition/proxy/edit')
    const scene = makeBlankSceneDoc().doc.scene
    const [lens, box, key] = scene.objects
    box.visible = false
    const { camera } = lensCamera(scene, lens.id, 600)
    const doc = createComposition()
    const photo = newCanvas(256, 256)
    photo.getContext('2d').fillRect(0, 0, 256, 256)
    const image = elementImage(source(photo, 'tile'))
    const { object, entry } = imageObject(scene.objects, camera, image, false)
    const id = object.id
    scene.objects.push(object)
    // A known shallow ramp as the geometric base, in normalized crop coordinates.
    const part = {
      asset: {
        source: 'file',
        points: new Float32Array([0, 0, 0.19, 0, 1, 0.19, 1, 0, -0.19, 1, 1, -0.19]),
        indices: new Uint32Array([0, 1, 2, 1, 3, 2]),
      },
      pose: { x: 0, y: 0, z: 0, scale: 1, width: 1, height: 1, depth: 1, yaw: 0, pitch: 0, roll: 0 },
      basis: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      bounds: image.bounds,
      pins: [],
      enabled: true,
    }
    const base = withPart({ ...entry, litBy: { [key.id]: true } }, part, eyeFor(scene.objects, id, camera))
    const comp = createCompositor()
    const paint = (angle) => {
      const pixels = newCanvas(256, 256),
        ctx = pixels.getContext('2d')
      for (let i = 0; i < 256; i++) {
        const phase = angle + 13 * Math.sin(i * 1.2)
        const theta = (phase * Math.PI) / 180
        ctx.fillStyle =
          'rgb(' +
          Math.round(128 + 127 * Math.sin(theta)) +
          ',128,' +
          Math.round(128 + 127 * Math.cos(theta)) +
          ')'
        ctx.fillRect(i, 0, 1, 256)
      }
      return { kind: 'file', pixels, sourceId: image.source.id, bounds: image.bounds }
    }
    const sample = paint(0)
    function set(fusion, detail = 1, map = sample) {
      doc.entries[id] = {
        ...base,
        subject: {
          ...base.subject,
          normal: 'map',
          map,
          rig: { ...base.subject.rig, occlusion: 0, grounded: false, fusion, detail },
        },
      }
    }
    const channel = (view) => comp.render(scene, lens.id, doc, { side: 600, diagnostic: { id, view } }).lines
    const pixels = (view) => channel(view).getContext('2d').getImageData(255, 155, 90, 90).data
    const normal = (a, i) => [a[i] / 127.5 - 1, a[i + 1] / 127.5 - 1, a[i + 2] / 127.5 - 1]
    const degrees = (a, b, i) => {
      const n = normal(a, i),
        m = normal(b, i)
      return (
        (Math.acos(
          Math.max(
            -1,
            Math.min(1, n.reduce((s, x, j) => s + x * m[j], 0) / (Math.hypot(...n) * Math.hypot(...m))),
          ),
        ) *
          180) /
        Math.PI
      )
    }
    const delta = (a, b) => a.reduce((s, x, i) => s + Math.abs(x - b[i]), 0) / a.length
    try {
      set('photo')
      const raw = pixels('fused'),
        low = pixels('base')
      set('model', 0)
      const structure = pixels('fused')
      set('model')
      const full = pixels('fused')
      let n = 0,
        detail = 0,
        error = 0
      for (let i = 0; i < raw.length; i += 4) {
        if (raw[i + 3] < 254 || structure[i + 3] < 254 || raw[i + 2] < 196) continue
        const d = degrees(raw, low, i),
          m = degrees(full, structure, i)
        n++
        detail += d
        error += Math.abs(d - m)
      }
      const modelShift = delta(full, raw)
      key.transform = aimLight(scene.objects, key, 100, 24).transform
      const lampDelta = delta(full, pixels('fused'))
      set('auto', 1, paint(-61))
      const off = pixels('fused')
      set('photo', 1, doc.entries[id].subject.map)
      const original = pixels('fused')
      doc.entries[id] = influence(
        doc.entries[id],
        { points: [{ x: 0.5, y: 0.5 }], prefer: 'model', erase: false, radius: 0.45 },
        true,
      )
      const manual = delta(original, pixels('fused'))
      return {
        count: n,
        detail: detail / n,
        error: error / n,
        modelShift,
        lampDelta,
        mismatch: delta(off, original),
        manual,
      }
    } finally {
      comp.dispose()
    }
  })
  t.diagnostic(JSON.stringify(v))
  assert.ok(v.count > 4000 && v.detail > 4 && v.error < 0.75 && v.modelShift > 4, JSON.stringify(v))
  assert.equal(v.lampDelta, 0)
  assert.ok(v.mismatch < 0.5 && v.manual > 3, JSON.stringify(v))
})

test('修形 GLB 工作坐标回装、穿透隐藏和恢复、拆分并添加几何部件', async (t) => {
  const { page, props, side } = await studio(t)
  await side('模型')
  await side('试用 Tripo 实测模型 · 本机')
  await side('采用模型')
  await props.getByText('1 个部件启用').waitFor()
  const save = page.waitForEvent('download')
  await props.getByText('外部精修 · 部件 1').click()
  await side('导出修形')
  const glb = await save
  assert.match(glb.suggestedFilename(), /修形.glb/)
  await props.getByLabel('回装修形 GLB').setInputFiles({
    name: 'fixed.glb',
    mimeType: 'model/gltf-binary',
    buffer: await (await import('node:fs/promises')).readFile(await glb.path()),
  })
  await props.getByText(/仅回装部件 1/).waitFor()
  await side('采用模型')
  await props.getByText('1 个部件启用').waitFor()
  await props.getByRole('button', { name: '叠加模型 2' }).waitFor()
  await side('在视口修形')
  const frame = page.locator('.px-stage .cx-frame')
  const read = () =>
    frame.evaluate(async (el) => {
      await new Promise((ok) =>
        requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(ok))),
      )
      return el.toDataURL()
    })
  await props.getByText('局部拆分与隐藏').click()
  const before = await read()
  const drag = async () => {
    const rect = await page.getByLabel('代理修形视口').boundingBox()
    await page.mouse.move(rect.x + rect.width * 0.47, rect.y + rect.height * 0.42)
    await page.mouse.down()
    await page.mouse.move(rect.x + rect.width * 0.51, rect.y + rect.height * 0.44, { steps: 3 })
    await page.mouse.up()
  }
  await side('隐藏面')
  await drag()
  await props.getByRole('button', { name: '恢复隐藏面' }).waitFor()
  assert.ok((await read()) !== before)
  await side('恢复隐藏面')
  assert.ok((await read()) === before)
  if (!(await props.getByRole('button', { name: '拆成部件' }).isVisible()))
    await props.getByText('局部拆分与隐藏').click()
  await side('拆成部件')
  await drag()
  await props.getByLabel('修形部件').waitFor()
  assert.equal(await props.getByLabel('修形部件').inputValue(), '2')
  await side('完成')
  await props.getByText('2 个部件启用').waitFor()
  await side('编辑代理 Tab ↓')
  await page.keyboard.press('Shift+a')
  await page.getByText('圆柱', { exact: true }).last().click()
  await props.getByText('3 个部件启用').waitFor()
  await props.getByText('匹配校正').click()
  await props.getByLabel('厚度比例').fill('170')
  await side('锁定部件 4')
  assert.ok(await props.getByRole('button', { name: /在视口修形/ }).isDisabled())
})

test('镜头检查把前景遮住的模型排除在轮廓误差之外，分区能对应真实实例', async (t) => {
  const page = await fixture(t)
  const result = await page.evaluate(async () => {
    const load = (path) => import('/src/cg-composite-demo/' + path + '.ts')
    const { createCompositor } = await load('composition/renderer')
    const { makeBlankSceneDoc } = await load('demoSceneData')
    const { createComposition, renderables } = await load('composition/document')
    const { imageObject } = await load('composition/commands')
    const { lensCamera } = await load('composition/geometry')
    const { source, elementImage } = await load('composition/media')
    const { newCanvas } = await load('shotImages')
    const { withPart, eyeFor } = await load('composition/proxy/geometry')
    const { ownerHex } = await load('composition/proxy/fusion')
    const { solidPart } = await load('composition/proxy/repair')
    const scene = makeBlankSceneDoc().doc.scene
    const [lens, box] = scene.objects
    box.visible = false
    const { camera } = lensCamera(scene, lens.id, 600)
    const doc = createComposition()
    const photo = newCanvas(256, 256),
      ctx = photo.getContext('2d')
    ctx.fillStyle = '#ccc'
    ctx.fillRect(0, 0, 256, 256)
    const original = source(photo, 'square')
    const mask = newCanvas(256, 256)
    mask.getContext('2d').fillRect(0, 0, 256, 256)
    mask.getContext('2d').clearRect(80, 64, 96, 128)
    const rear = elementImage(original, mask)
    const { object, entry } = imageObject(scene.objects, camera, rear, false)
    const id = object.id
    scene.objects.push(object)
    const part = solidPart('box', rear.bounds, true)
    part.pose.depth = 0.1
    doc.entries[id] = withPart(entry, part, eyeFor(scene.objects, id, camera))
    const renderer = createCompositor()
    const read = (view) => {
      const frame = renderer.render(scene, lens.id, doc, {
        side: 600,
        diagnostic: { id: view === 'alignment' ? id : '', view },
      })
      const data = frame.lines.getContext('2d').getImageData(frame.width / 2, frame.height / 2, 1, 1).data
      return Array.from(data)
    }
    try {
      const exposed = read('alignment')
      const front = structuredClone(object)
      front.id = 'foreground'
      // Move the same image card toward the fixed camera, preserving framing.
      const cameraPos = camera.position.toArray()
      front.transform.position = object.transform.position.map((v, i) => (v + cameraPos[i]) / 2)
      front.transform.scale = object.transform.scale.map((v) => v / 2)
      scene.objects.push(front)
      doc.entries[front.id] = { ...entry, image: elementImage(original) }
      const hidden = read('alignment')
      const owner = read('ownership')
      const code = ownerHex(renderables(scene.objects).findIndex((o) => o.id === front.id) + 1)
      return { exposed, hidden, owner, code }
    } finally {
      renderer.dispose()
    }
  })
  const { exposed, hidden, owner, code } = result
  assert.ok(exposed[2] > 180 && exposed[0] > 100, JSON.stringify(result))
  assert.ok(hidden[0] < 60 && hidden[2] < 70 && hidden[3] === 255, JSON.stringify(result))
  const rgb = [1, 3, 5].map((i) => parseInt(code.slice(i, i + 2), 16))
  assert.ok(
    rgb.every((v, i) => Math.abs(v - owner[i]) <= 1),
    JSON.stringify(result),
  )
})

test('可在照片裁片外修剪超出几何，在拆分另一部件后恢复', async (t) => {
  const { page, props, side } = await studio(t)
  await side('模型')
  await side('试用 Tripo 实测模型 · 本机')
  await side('采用模型')
  await side('在视口修形')
  const rect = await page.getByLabel('代理修形视口').boundingBox()
  const xy = (x, y) => [rect.x + rect.width * x, rect.y + rect.height * y]
  await page.mouse.move(...xy(0.588, 0.41))
  await page.mouse.down()
  await page.mouse.move(...xy(0.626, 0.43), { steps: 6 })
  await page.mouse.up()
  await props.getByText('局部拆分与隐藏').click()
  await side('隐藏面')
  await page.mouse.click(...xy(0.613, 0.43))
  const restore = props.getByRole('button', { name: '恢复隐藏面' })
  await restore.waitFor()
  await side('拆成部件')
  await props.getByLabel('选取半径').fill('45')
  await page.mouse.click(...xy(0.5, 0.185))
  const parts = props.getByLabel('修形部件')
  await parts.selectOption('0')
  await side('恢复隐藏面')
  assert.equal(await restore.count(), 0)
  assert.equal(await parts.locator('option').count(), 2)
})
test('组件化代理 · 轮盘、部件级变换与历史、镜头小窗、特征点和视角独立', async (t) => {
  const { page, props, click, side, object } = await studio(t)
  const editor = page.locator('.cc-scene-editor').first(),
    bar = page.getByRole('region', { name: '合成工具' })
  await side('模型')
  await side('试用 Tripo 实测模型 · 本机')
  await side('采用模型')
  await click('自由视角')
  await editor.focus()
  const view = page.locator('.cc-scene-viewport')
  const b = await view.boundingBox(),
    x = b.x + b.width / 2,
    y = b.y + b.height / 2
  const wheel = async (dir) => {
    await page.mouse.move(x, y)
    await editor.focus()
    await page.keyboard.down('Tab')
    await page.mouse.move(x + (dir === 'left' ? -84 : 0), y + (dir === 'left' ? 0 : 84))
    await page.waitForTimeout(330)

    await page.keyboard.up('Tab')
    await page.waitForTimeout(450)
  }
  await wheel('down')
  await page.getByLabel('镜头小窗画面').waitFor()
  await page.getByLabel('代理编辑工具').waitFor()
  await page.locator('.px-tree-part[aria-selected=true]').waitFor()
  await page.getByRole('button', { name: '聚焦', exact: true }).click()
  await page.waitForTimeout(650)

  for (const key of ['g', 'r', 's']) {
    await page.mouse.move(x + 30, y + 40)
    await page.keyboard.press(key)
    await page.mouse.move(x + 74, y + 22, { steps: 2 })
    await page.keyboard.press('Enter')
    await page.waitForTimeout(180)
    assert.equal(await props.getByRole('button', { name: '重置变换' }).isEnabled(), true)
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z')
    await page.waitForTimeout(200)
    assert.equal(await props.getByRole('button', { name: '重置变换' }).isEnabled(), false)
  }
  await page.keyboard.press('Shift+d')
  await props.getByText('2 个部件启用').waitFor()
  await page.keyboard.press('Delete')
  await props.getByText('1 个部件启用').waitFor()
  await side('模型对照与特征点')
  const dialog = page.getByRole('dialog', { name: '代理配准' })
  for (const mode of ['原始网格', '初始配准', '当前修形']) {
    await click(mode, dialog)
    await dialog.getByLabel('拖动旋转体积预览').waitFor()
  }
  await click('特征点校正', dialog)
  await dialog.getByLabel('模型特征视图').click()
  const pb = await dialog.getByLabel('照片特征视图').boundingBox()
  await page.mouse.click(pb.x + pb.width * 0.58, pb.y + pb.height * 0.5)
  await click('试看校正', dialog)

  await click('采用校正', dialog)
  await props.getByLabel('模型控制点 1').waitFor()
  await page.waitForTimeout(360)
  assert.ok(await editor.evaluate((el) => el === document.activeElement))
  await page.keyboard.press('7')
  await page.waitForTimeout(500)

  for (const n of ['合成', '阴影', '分区', '深度', '受光', '代理']) {
    await click(n, bar)
    assert.equal(await bar.getByRole('button', { name: '照片机位' }).count(), 1)
    assert.equal(await bar.getByRole('button', { name: n, exact: true }).getAttribute('aria-pressed'), 'true')
  }
  await wheel('left')
  assert.equal(await editor.getAttribute('data-mode'), 'object')
  await page.locator('.px-tree-part button').first().click()
  assert.equal(await editor.getAttribute('data-mode'), 'proxy')

  await page.getByLabel('代理编辑工具').getByText('退出代理').click()
  await object('LUNE').click()
  await editor.focus()
  await wheel('down')
  await props.getByText('引用已有物件投影').click()
  const ns = props.getByLabel('场景代理来源')
  await ns.selectOption({ index: 1 })
  await side('绑定并切换投影来源')

  await props.getByRole('button', { name: /解除引用/ }).click()

  await page.getByLabel('代理编辑工具').getByText('退出代理').click()
  await object('背景墙').click()
  await wheel('down')
  await side('方块')

  assert.equal(await page.locator('.px-tree-part[aria-selected=true]').count(), 1)
})
