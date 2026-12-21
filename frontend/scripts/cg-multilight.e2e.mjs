// Run from frontend. Each fixture uses a new Vite instance, no external generation.
import assert from 'node:assert/strict'
import test from 'node:test'
import { openDemo } from './cg-demo-browser.mjs'

async function fixture(t) {
  const page = await openDemo(t)
  const errors = []
  page.setDefaultTimeout(16000)
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/__cg-demo/nb3/jobs**', (route) => {
    errors.push('unexpected cloud job')
    return route.abort()
  })
  t.after(() => assert.deepEqual(errors, []))
  return page
}

test('双灯 · 逐灯蒙版、分组、自遮光、物件权重和独看都作用于正确的贡献', async (t) => {
  const page = await fixture(t)
  const v = await page.evaluate(async () => {
    const load = (path) => import('/src/cg-composite-demo/' + path + '.ts')
    const { createCompositor, paintFrame } = await load('composition/renderer')
    const { makeBlankSceneDoc } = await load('demoSceneData')
    const { createComposition, entryFor } = await load('composition/document')
    const { imageObject, aimLight, surface } = await load('composition/commands')
    const { lensCamera } = await load('composition/geometry')
    const { source, elementImage } = await load('composition/media')
    const { newCanvas, asCanvas } = await load('shotImages')
    const { applyTool, editMask, setLamp } = await load('composition/subject/tools')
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
      const solo = draw({ solo: [key.id] })
      const stroke = { radius: 0.22, points: [{ x: 0.5, y: 0.5 }], erase: false }
      doc.entries[id] = editMask(fitted, key.id, stroke)
      const protectedFrame = draw()
      const merged = draw({ split: 'combined' })
      doc.entries[id] = editMask(doc.entries[id], key.id, { ...stroke, erase: true })
      const restored = draw()
      doc.entries[id] = applyTool(fitted, {
        name: 'set_normals',
        args: { subject: id, source: 'flat', occlusion: 1 },
      })
      const shaded = draw()
      doc.entries[id] = fitted
      const originalBox = entryFor(doc, box.id)
      doc.entries[box.id] = setLamp(setLamp(originalBox, key.id, { weight: 0 }), fill.id, { weight: 0 })
      const dim = draw()
      doc.entries[box.id] = originalBox
      doc.groups = [{ id: 'g1', name: '棚', lights: [key.id, fill.id], gain: 1 }]
      const group = draw({ split: 'group' })
      const unsplit = draw({ split: 'combined' })
      const target = draw({ onlyLights: true, split: 'group', target: { channelId: 'g1', objectId: id } })
      const targetSingle = draw({
        onlyLights: true,
        split: 'light',
        target: { channelId: key.id, objectId: id },
      })
      const gain = doc.groups[0]
      doc.groups = [{ ...gain, gain: 0.25 }]
      const less = draw({ split: 'group' })
      return {
        axes: reference.map.orientation,
        solo: delta(lamp(solo, key.id), lamp(before, key.id)),
        baseline: sum(lamp(before, key.id)),
        protected: sum(lamp(protectedFrame, key.id)),
        other: delta(lamp(before, fill.id), lamp(protectedFrame, fill.id)),
        restored: delta(lamp(restored, key.id), lamp(before, key.id)),
        shade: sum(lamp(shaded, key.id)),
        unchanged: delta(body(before, id), body(shaded, id)),
        boxBefore: sum(body(before, box.id), 0),
        boxDim: sum(body(dim, box.id), 0),
        untouched: delta(lamp(before, key.id), lamp(dim, key.id)),
        equalGroup: delta(lamp(group), lamp(unsplit)),
        equalTarget: delta(lamp(target), lamp(group)),
        equalSingle: delta(lamp(targetSingle, key.id), lamp(before, key.id)),
        merged: delta(composite(merged), composite(protectedFrame)),
        group: delta(composite(before), composite(group)),
        groupCount: group.layers.filter((l) => l.illumination).length,
        groupPass: target.layers.map((l) => l.key),
        want: 'illumination:' + id + ':g1',
        gain: sum(lamp(less)) / sum(lamp(group)),
      }
    } finally {
      comp.dispose()
    }
  })
  assert.equal(v.axes.x.sign, 'keep')
  assert.equal(v.solo, 0)
  assert.ok(v.protected < v.baseline * 0.97, JSON.stringify(v))
  assert.equal(v.other, 0)
  assert.ok(v.restored < 0.15, JSON.stringify(v))
  assert.ok(v.shade < v.baseline * 0.98 && v.shade > v.baseline * 0.05, JSON.stringify(v))
  assert.equal(v.unchanged, 0)
  assert.ok(v.boxDim < v.boxBefore, JSON.stringify(v))
  assert.equal(v.untouched, 0)
  assert.equal(v.equalGroup, 0)
  assert.equal(v.equalTarget, 0)
  assert.equal(v.equalSingle, 0)
  assert.ok(v.merged < 0.1 && v.group < 0.1, JSON.stringify(v))
  assert.equal(v.groupCount, 1)
  assert.deepEqual(v.groupPass, [v.want])
  assert.ok(v.gain > 0 && v.gain < 0.7)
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

test('独看、局部笔刷、保留另一盏灯的 2D 手修，指定回传与一次撤销', async (t) => {
  const { page, props, click, side, layer, preview, output } = await studio(t)
  await side('独看 · 棚拍主光')
  await side('仅看补光')
  await page
    .locator('.ml-diagnostic')
    .getByText(/棚拍主光/)
    .waitFor()
  await props.getByLabel('补光保护范围').selectOption({ label: '棚拍主光' })
  await side('保护原光')
  await page.getByLabel('保护笔柔边').fill('72')
  await page.getByLabel('保护笔强度').fill('65')
  const box = await page.locator('.cx-frame').boundingBox()
  await page.mouse.click(box.x + 0.5 * box.width, box.y + 0.5 * box.height)
  await page.keyboard.press('Escape')
  assert.equal(await props.getByRole('button', { name: '清除保护' }).isEnabled(), true)
  await props.getByLabel('补光保护范围').selectOption({ label: '暖色轮廓灯' })
  assert.equal(await props.getByRole('button', { name: '清除保护' }).isEnabled(), false)
  await props.getByLabel('体积辅助受光').check()
  await props.getByLabel('自身遮光').fill('45')
  await output('按灯光拆分')
  await click('分层回传 2D')
  const key = 'LUNE · 棚拍主光 · 补光',
    rim = 'LUNE · 暖色轮廓灯 · 补光'
  await layer(key).waitFor()
  await layer(rim).waitFor()
  await layer(rim).getByText(rim, { exact: true }).click()
  const opacity = page.locator('.cc-image-layers').getByLabel('不透明度', { exact: true })
  await opacity.fill('62')
  await opacity.press('Enter')
  await layer(rim).getByText(/62%/).waitFor()
  await click('回场景', layer(key))
  await preview()
  await side('主体受光')
  assert.equal(await props.getByLabel('自身遮光').inputValue(), '45')
  await props.getByLabel('棚拍主光 · 受光强度').fill('178')
  await click('分层输出设置')
  await page.getByLabel('仅回传补光').check()
  await page.getByText(/保留并隐藏手修旧版/).waitFor()
  await click('仅更新「' + key + '」')
  assert.equal(await page.getByText(/保留并隐藏手修旧版/).count(), 0)
  await click('更新指定补光')
  const hidden = page.locator('.cc-image-layer-row.is-hidden-layer')
  await hidden.filter({ hasText: key }).waitFor()
  assert.equal(await hidden.filter({ hasText: rim }).count(), 0)
  assert.equal(await layer(key).count(), 1)
  await layer(rim).getByText(rim, { exact: true }).click()
  assert.equal(await opacity.inputValue(), '62')
  // Old versions can be shown for comparison without rejoining the live set.
  await click('显示 ' + key, hidden.filter({ hasText: key }))
  await layer(key).nth(1).waitFor()
  const linked = () => layer(key).getByRole('button', { name: '图层联动 · ' + key })
  assert.equal(await linked().count(), 1)
  await page.keyboard.press('ControlOrMeta+z')
  await hidden.filter({ hasText: key }).waitFor()
  await page.keyboard.press('ControlOrMeta+z')
  await hidden.filter({ hasText: key }).waitFor({ state: 'detached' })
  assert.equal(await layer(key).count(), 1)
  assert.equal(await layer(rim).count(), 1)
  assert.equal(await linked().count(), 1)
})
test('编组不移动原灯，回传灯组还能从 2D 定位到原主体再次更新', async (t) => {
  const { page, props, click, side, layer, object, preview, output } = await studio(t)
  await object('棚拍主光').click()
  await props.getByLabel('新灯组名称').fill('一组')
  await side('新建组')
  await side('重命名灯组')
  await props.getByLabel('修改灯组名称').fill('商品塑形')
  await side('保存名称')
  await object('暖色轮廓灯').click()
  await props.getByLabel('灯组归属').selectOption({ label: '商品塑形 · 1 盏' })
  await props.getByLabel('灯组增益').fill('135')
  await side('独看 · 商品塑形')
  await page
    .locator('.ml-diagnostic')
    .getByText(/商品塑形/)
    .waitFor()
  await side('恢复全部')
  await output('按灯组拆分')
  await click('分层回传 2D')
  const pass = 'LUNE · 商品塑形 · 补光'
  await layer(pass).waitFor()
  assert.equal(await layer('LUNE · 暖色轮廓灯 · 补光').count(), 0)
  await click('回场景', layer(pass))
  await preview()
  await side('主体受光')
  await props.locator('.ml-groups summary').click()
  const link = props.getByLabel('商品塑形 · 整组受光')
  await link.uncheck()
  assert.ok(!(await props.getByLabel('暖色轮廓灯 · 受光', { exact: true }).isChecked()))
  await link.check()
  await props.getByLabel('暖色轮廓灯 · 受光强度').fill('70')
  await click('分层输出设置')
  await page.getByLabel('仅回传补光').check()
  await click('仅更新「' + pass + '」')
  await click('更新指定补光')
  await page.locator('.cc-image-layer-row.is-hidden-layer').filter({ hasText: pass }).waitFor()
  assert.equal(await layer(pass).count(), 1)
})

test('导入方向相反的法线，校准预选、对比、手动覆盖及切换来源', async (t) => {
  const { page, props, side } = await studio(t)
  const sample = await page.evaluate(async () => {
    const img = new Image()
    img.src = '/cg-demo-assets/subject-bottle-normal.png'
    await img.decode()
    const canvas = document.createElement('canvas')
    canvas.width = img.naturalWidth
    canvas.height = img.naturalHeight
    const ctx = canvas.getContext('2d')
    ctx.drawImage(img, 0, 0)
    const raw = ctx.getImageData(0, 0, canvas.width, canvas.height)
    for (let i = 0; i < raw.data.length; i += 4) raw.data[i] = 255 - raw.data[i]
    ctx.putImageData(raw, 0, 0)
    return canvas.toDataURL('image/png').split(',')[1]
  })
  await side('法线')
  await props
    .getByLabel('选择法线贴图')
    .setInputFiles({ name: 'reversed.png', mimeType: 'image/png', buffer: Buffer.from(sample, 'base64') })
  const region = props.getByRole('region', { name: '法线候选' })
  await region.getByText(/X 建议翻转/).waitFor()
  const x = (scope) => scope.getByRole('button', { name: '翻转 X', exact: true })
  assert.equal(await x(region).getAttribute('aria-pressed'), 'true')
  await side('试看')
  await region.getByRole('button', { name: '原始方向' }).click()
  assert.equal(await x(region).getAttribute('aria-pressed'), 'false')
  await region.getByRole('button', { name: '使用建议' }).click()
  await side('采用法线')
  assert.equal(await x(props).getAttribute('aria-pressed'), 'true')
  await side('轮廓估算')
  assert.equal(await x(props).getAttribute('aria-pressed'), 'false')
  await side('已导入')
  assert.equal(await x(props).getAttribute('aria-pressed'), 'true')
  await side('翻转 X')
  assert.equal(await x(props).getAttribute('aria-pressed'), 'false')
  await page.keyboard.press('ControlOrMeta+z')
  assert.equal(await x(props).getAttribute('aria-pressed'), 'true')
})

test('合并光层不能被局部回传叠亮，先重新拆层再单灯改稿', async (t) => {
  const { page, click, layer, preview, output } = await studio(t)
  await click('分层回传 2D')
  const combined = layer('LUNE · 补光')
  await combined.waitFor()
  await click('回场景', combined)
  await preview()
  await output('按灯光拆分')
  await page.getByLabel('仅回传补光').check()
  const source = page.getByLabel('回传光源')
  await source.selectOption({ label: '棚拍主光' })
  await page.getByRole('alert').filter({ hasText: '已合并' }).waitFor()
  await click('更新指定补光')
  await page
    .getByText(/旧补光已合并/)
    .first()
    .waitFor()
  if (!(await source.isVisible())) await click('分层输出设置')
  await source.selectOption({ label: '全部补光' })
  await click('回传补光')
  await layer('LUNE · 暖色轮廓灯 · 补光').waitFor()
  await layer('LUNE · 棚拍主光 · 补光').waitFor()
  assert.equal(await combined.count(), 0)
  assert.equal(await layer('LUNE').count(), 1)
})

test('照片底图与两个本机 PNG，用同一盏主光时也能只更新其中一件', (t) => twoSubjects(t, false))
test('同源提取两个主体，只更新左侧主光，保留右侧补光、原片和旧影', (t) => twoSubjects(t, true))

async function photoSubjects(t, aligned, withFill = true) {
  const page = await fixture(t)
  const inspector = page.locator('.cx-inspector')
  const click = (name, root = page) => root.getByRole('button', { name, exact: true }).click()
  const item = (name) =>
    page
      .locator('.cc-scene-outliner-wrap [role=treeitem]')
      .filter({ has: page.getByText(name, { exact: true }) })
  const layer = (name) =>
    page
      .locator('.cc-image-layer-row:not(.is-hidden-layer)')
      .filter({ has: page.getByText(name, { exact: true }) })
  await page.locator('.vf-start-main input[type=file]').setInputFiles('public/cg-demo-assets/base-plate.jpg')
  await click('合成预览')
  await page.locator('.cx-frame[data-rendered]').waitFor()
  const [left, right] = aligned ? ['底图元素', '底图元素 2'] : ['subject-bottle', 'fg-cone']
  if (aligned) {
    await item('构图方块').click()
    await click('停用', inspector)
    for (const [first, x1, y1, x2, y2] of [
      [true, 0.25, 0.21, 0.37, 0.86],
      [false, 0.52, 0.4, 0.62, 0.85],
    ]) {
      await click(first ? '提取元素' : '同源再取')
      const edit = page.locator('.cx-mask')
      await click('框选', edit)
      const b = await edit.locator('canvas').boundingBox()
      await page.mouse.move(b.x + x1 * b.width, b.y + y1 * b.height)
      await page.mouse.down()
      await page.mouse.move(b.x + x2 * b.width, b.y + y2 * b.height, { steps: 4 })
      await page.mouse.up()
      await edit.getByLabel('放置方式').selectOption('light')
      await click('添加到场景', edit)
      await click('法线', inspector)
      await click('轮廓估算', inspector)
      await click('受光', inspector)
      await inspector.getByLabel('棚拍主光 · 受光', { exact: true }).check()
      await inspector.getByText(/只回传新增补光/).waitFor()
      if (withFill && first) await inspector.getByLabel('柔和辅光 · 受光', { exact: true }).check()
      await click('返回合成属性', inspector)
    }
  } else {
    await page
      .getByLabel('导入图像元素')
      .setInputFiles(['public/cg-demo-assets/subject-bottle.png', 'public/cg-demo-assets/fg-cone.png'])
    for (const name of [left, right]) {
      await item(name).click()
      await click('主体受光', inspector)
      await click('法线', inspector)
      await click('轮廓估算', inspector)
      await click('受光', inspector)
      await inspector.getByLabel('棚拍主光 · 受光', { exact: true }).check()
      if (name === left) await inspector.getByLabel('柔和辅光 · 受光', { exact: true }).check()
      await click('返回合成属性', inspector)
    }
  }
  await click('分层输出设置')
  await click('按灯光拆分')
  await click('分层回传 2D')
  return { page, click, inspector, item, layer, left, right }
}

async function twoSubjects(t, aligned) {
  const { page, click, inspector, layer, left, right } = await photoSubjects(t, aligned)
  const leftKey = left + ' · 棚拍主光 · 补光',
    leftFill = left + ' · 柔和辅光 · 补光',
    rightKey = right + ' · 棚拍主光 · 补光'
  for (const name of [leftKey, leftFill, rightKey]) await layer(name).waitFor()
  if (aligned) assert.equal(await page.locator('.cc-image-layer-row:not(.is-hidden-layer)').count(), 4)
  await click('回场景', layer(leftKey))
  await page.locator('.cx-frame[data-rendered]').waitFor()
  await click('主体受光', inspector)
  await inspector.getByLabel('棚拍主光 · 受光强度').fill('37')
  await click('分层输出设置')
  await page.getByLabel('仅回传补光').check()
  await page.getByLabel('回传光源').selectOption({ label: '棚拍主光' })
  await page.getByLabel('回传主体').selectOption({ label: left })
  await click('更新指定补光')
  await page.locator('.cc-scene-editor').waitFor({ state: 'detached' })
  const hidden = page.locator('.cc-image-layer-row.is-hidden-layer')
  await hidden.filter({ hasText: leftKey }).waitFor()
  assert.equal(await hidden.count(), 1)
  if (aligned) assert.equal(await page.locator('.cc-image-layer-row:not(.is-hidden-layer)').count(), 4)
  for (const name of [leftKey, leftFill, rightKey]) assert.equal(await layer(name).count(), 1)
}

const keyName = 'LUNE · 棚拍主光 · 补光',
  rimName = 'LUNE · 暖色轮廓灯 · 补光'
async function published(page, test, why) {
  const until = Date.now() + 14500
  while (Date.now() < until) {
    const resp = await page.request.get(
      new URL('/api/v1/creative/documents/doc_cg_composite_demo', page.url()).href,
    )
    assert.equal(resp.status(), 200)
    const state = await resp.json()
    const layers = state.image.layers
    if (test(layers, state)) return layers
    await new Promise((r) => setTimeout(r, 90))
  }
  throw Error('未达到预期状态 · ' + why)
}
test('动态关联 · 只改主体主光，原位保留 2D 蒙版、透明度和栈，撤销后再同步', async (t) => {
  const { page, props, click, side, layer, preview, output } = await studio(t)
  await output('按灯光拆分')
  await click('分层回传 2D')
  await layer(keyName).waitFor()
  await layer(keyName).getByText(keyName, { exact: true }).click()
  const opacity = page.locator('.cc-image-layers').getByLabel('不透明度', { exact: true })
  await opacity.fill('62')
  await opacity.press('Enter')
  await layer(keyName).getByText(/62%/).waitFor()
  await click('添加图层蒙版')
  await layer(keyName).getByLabel('图层蒙版缩略图').waitFor()
  const key = (layers) => layers.find((l) => l.name === keyName)
  const before = await published(page, (ls) => key(ls)?.opacity === 0.62 && key(ls).mask, '手修蒙版')
  await click('回场景', layer(keyName))
  await preview()
  await side('主体受光')
  await props.getByLabel('棚拍主光 · 受光强度').fill('37')
  await click('联动 · 1')
  await page.getByText('待同步 · 1 层').waitFor()
  await click('2D 合成')
  await page.locator('.cc-scene-editor').waitFor({ state: 'detached' })
  assert.deepEqual(await published(page, () => true, '只返回不写入'), before)
  const compare = async () => {
    await click('3D 图层联动')
    await click('预览更新')
    const dialog = page.getByRole('dialog', { name: '预览场景更新' })
    await dialog.waitFor()
    await dialog.getByRole('slider').fill('33')
    const images = await dialog.locator('img').evaluateAll(async (nodes) => {
      await Promise.all(nodes.map((n) => n.decode()))
      return { different: nodes[0].src !== nodes[1].src, width: nodes[0].naturalWidth }
    })
    assert.ok(images.different && images.width > 0)
    assert.deepEqual(await published(page, () => true, '预览不写入'), before)
  }
  await compare()
  await click('保留原稿')
  await compare()
  const simulated = await page.getByAltText('更新后的合成预览').getAttribute('src')
  await click('应用更新')
  const original = key(before).manifest_root_id
  const after = await published(page, (ls) => key(ls)?.manifest_root_id !== original, '更新主光')
  const next = key(after).manifest_root_id
  assert.ok(next)
  assert.deepEqual(
    after.map((l) =>
      l.id === key(before).id ? { ...l, manifest_root_id: original, demo_node: key(before).demo_node } : l,
    ),
    before,
  )
  // Capture a fresh comparison after changing only the scene. Its left side must
  // exactly reproduce the full-resolution right side that was just accepted.
  await click('回场景', layer(keyName))
  await preview()
  await side('主体受光')
  await props.getByLabel('棚拍主光 · 受光强度').fill('72')
  await click('联动 · 1')
  await click('预览更新')
  const actual = await page.getByAltText('当前 2D 原稿').getAttribute('src')
  assert.ok(simulated && actual === simulated, '预览与实际 2D 合成 PNG 必须一致')
  await click('保留原稿')
  await page.keyboard.press('ControlOrMeta+z')
  await published(page, (ls) => key(ls)?.manifest_root_id === original, '撤销后主光还原')
  await click('回场景', layer(keyName))
  await preview()
  await click('联动 · 1')
  await click('同步改动并返回 2D')
  await page.locator('.cc-scene-editor').waitFor({ state: 'detached' })
  const redo = await published(page, (ls) => key(ls)?.manifest_root_id !== original, '撤销后重新同步')
  assert.equal(key(redo).id, key(before).id)
  assert.deepEqual(key(redo).mask, key(before).mask)
})

test('动态关联 · 冻结、栅格化与按需同步互不越界，单独刷新保留冻结', async (t) => {
  const { page, props, click, side, layer, preview, output } = await studio(t)
  const control = (name) => page.getByLabel(name + ' · 联动方式', { exact: true })
  const close = () => click('关闭', page.getByRole('dialog', { name: '3D 图层联动' }))
  const root = (layers, name) => layers.find((l) => l.name === name)?.manifest_root_id
  const done = () => page.locator('.cc-scene-editor').waitFor({ state: 'detached' })
  await output('按灯光拆分')
  await click('分层回传 2D')
  await layer(keyName).waitFor()
  const before = await published(page, (ls) => !!root(ls, rimName), '首次分灯')
  await click('图层联动 · ' + keyName)
  await click('管理关联')
  await control(keyName).selectOption('frozen')
  await click('原地栅格化 · ' + rimName)
  await click('切断关联并栅格化')
  const detached = await published(
    page,
    (ls) => ls.some((l) => l.name === rimName && l.demo_node.type === 'raster'),
    '断开场景',
  )
  assert.equal(root(before, rimName), root(detached, rimName))
  assert.equal(await layer(rimName).getByRole('button', { name: '回场景' }).count(), 0)
  await click('回场景', layer(keyName))
  await preview()
  await side('主体受光')
  await props.getByLabel('棚拍主光 · 受光强度').fill('185')
  await props.getByLabel('暖色轮廓灯 · 受光强度').fill('32')
  await click('联动 · 1')
  await page
    .locator('.lk-steps')
    .getByText(/冻结.*关联灯光/)
    .waitFor()
  await click('2D 合成')
  await done()
  await page.locator('.lk-access .lk-count').filter({ hasText: /^1$/ }).waitFor()
  assert.deepEqual(await published(page, () => true, '冻结'), detached)
  await click('3D 图层联动')
  await click('更新一次 · ' + keyName)
  await page.locator('.cc-scene-editor').waitFor({ state: 'detached' })
  const frozen = await published(page, (ls) => root(ls, keyName) !== root(before, keyName), '冻结刷新')
  assert.equal(root(frozen, rimName), root(before, rimName))
  await click('3D 图层联动')
  await click('管理关联')
  assert.equal(await control(keyName).inputValue(), 'frozen')
  assert.equal(await control(rimName).count(), 0)
  await control(keyName).selectOption('live')
  await close()
  await click('回场景', layer(keyName))
  await preview()
  await side('主体受光')
  await props.getByLabel('棚拍主光 · 受光强度').fill('20')
  await click('2D 合成')
  await done()
  assert.equal(root(await published(page, () => true, '按需'), keyName), root(frozen, keyName))
  await page.locator('.lk-access .lk-count').filter({ hasText: /^1$/ }).waitFor()
  await click('3D 图层联动')
  await page.getByText('待同步 · 关联灯光').waitFor()
  await click('更新图层', page.getByRole('dialog'))
  const after = await published(page, (ls) => root(ls, keyName) !== root(frozen, keyName), '手动同步')
  assert.equal(root(after, rimName), root(before, rimName))
  assert.equal(after.length, before.length)
})

async function paintLine(page) {
  await page.keyboard.press('b')
  const view = await page.locator('.cc-image-canvas-frame').boundingBox()
  await page.mouse.move(view.x + view.width * 0.45, view.y + view.height * 0.45)
  await page.mouse.down()
  await page.mouse.move(view.x + view.width * 0.54, view.y + view.height * 0.5, { steps: 8 })
  await page.mouse.up()
}

test('动态关联 · 移动场景主灯同步本体与归一化阴影，独立笔触、另一盏补光和素材不变', async (t) => {
  const { page, props, click, layer, preview, output, object } = await studio(t)
  await output('按灯光拆分')
  await click('分层回传 2D')
  await layer(keyName).waitFor()
  const root = (ls, name) => ls.find((l) => l.name === name)?.manifest_root_id
  const initial = await published(page, (ls) => !!root(ls, keyName), '影棚')
  await page.getByRole('button', { name: /^新建图层（/ }).click()
  await published(page, (ls) => ls.length === initial.length + 1, '独立层')
  await paintLine(page)
  const before = await published(
    page,
    (ls) => !!ls.find((l) => !initial.some((i) => i.id === l.id))?.manifest_root_id,
    '独立笔触',
  )
  await click('回场景', layer(keyName))
  await preview()
  await object('棚拍主光').click()
  const angle = props.getByRole('slider', { name: '方位', exact: true })
  await angle.fill('65')
  await page.getByRole('button', { name: /^联动 · [1-9]/ }).click()
  await page.getByText('接影与光照', { exact: false }).first().waitFor()
  await click('2D 合成')
  await page.locator('.cc-scene-editor').waitFor({ state: 'detached' })
  await click('更新图层')
  const after = await published(page, (ls) => root(ls, keyName) !== root(before, keyName), '主灯同步')
  assert.deepEqual(
    after.map((l) => l.id),
    before.map((l) => l.id),
  )
  const diff = before.filter((l, i) => after[i].manifest_root_id !== l.manifest_root_id).map((l) => l.name)
  assert.ok(diff.includes(keyName))
  assert.ok(diff.includes('背景墙') || diff.includes('棚景地面'), JSON.stringify(diff))
  assert.ok(
    diff.some((n) => /投射影/.test(n)),
    JSON.stringify(diff),
  )
  assert.ok(
    diff.some((n) => /接触影/.test(n)),
    JSON.stringify(diff),
  )
  assert.ok(!diff.includes('LUNE') && !diff.includes(rimName))
  for (const [i, l] of before.entries()) {
    if (!initial.some((i) => i.id === l.id) || l.name === '底图') assert.deepEqual(after[i], l)
  }
  await page.keyboard.press('ControlOrMeta+z')
  const undone = await published(page, (ls) => root(ls, keyName) === root(before, keyName), '批量撤销')
  assert.deepEqual(undone, before)
})

test('动态关联 · 直接绘制和锁定的补光受保护，其他图层正常联动', async (t) => {
  const { page, props, click, layer, preview, output, object } = await studio(t)
  await output('按灯光拆分')
  await click('分层回传 2D')
  await layer(keyName).waitFor()
  const root = (ls, name) => ls.find((l) => l.name === name)?.manifest_root_id
  const initial = await published(page, (ls) => !!root(ls, keyName), '初始层')
  await layer(rimName).getByText(rimName, { exact: true }).click()
  await click('锁定图像像素')
  await layer(keyName).getByText(keyName, { exact: true }).click()
  await paintLine(page)
  await click('原地栅格化…')
  await click('取消')
  assert.equal(root(await published(page, () => true, '取消'), keyName), root(initial, keyName))
  await paintLine(page)
  await click('原地栅格化…')
  await click('切断关联并栅格化')
  const converted = await published(
    page,
    (ls) => ls.some((l) => l.name === keyName && l.demo_node.type === 'raster'),
    '原位转换',
  )
  assert.equal(root(converted, keyName), root(initial, keyName))
  await page.keyboard.press('ControlOrMeta+z')
  await published(
    page,
    (ls) => ls.some((l) => l.name === keyName && l.demo_node.type === 'renderPass'),
    '撤销栅格化',
  )
  await layer(keyName).getByRole('button', { name: '回场景' }).waitFor()
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await published(
    page,
    (ls) => ls.some((l) => l.name === keyName && l.demo_node.type === 'raster'),
    '重做栅格化',
  )
  await paintLine(page)
  const before = await published(
    page,
    (ls) => root(ls, keyName) !== root(initial, keyName) && ls.find((l) => l.name === rimName)?.locked_pixels,
    '像素涂改',
  )
  assert.equal(await layer(keyName).getByRole('button', { name: '回场景' }).count(), 0)
  await click('回场景', layer(rimName))
  await preview()
  await object('棚拍主光').click()
  await props.getByRole('slider', { name: '方位', exact: true }).fill('68')
  await object('暖色轮廓灯').click()
  await props.getByRole('slider', { name: '强度', exact: true }).fill('12')
  await click('2D 合成')
  await page.locator('.cc-scene-editor').waitFor({ state: 'detached' })
  await click('更新图层')
  const after = await published(
    page,
    (ls) => root(ls, '棚景地面') !== root(before, '棚景地面'),
    '仅更新未受保护的层',
  )
  for (const name of [keyName, rimName])
    assert.deepEqual(
      after.find((l) => l.name === name),
      before.find((l) => l.name === name),
    )
  await click('重新渲染到新图层 · ' + keyName)
  await click('渲染到新图层')
  const added = await published(page, (ls) => ls.length === after.length + 1, '重渲染')
  assert.deepEqual(
    added.find((l) => l.name === keyName),
    { ...before.find((l) => l.name === keyName), visible: false },
  )
  assert.equal(added.find((l) => l.name === keyName + ' · 新渲染')?.demo_node.type, 'renderPass')
  await page.keyboard.press('ControlOrMeta+z')
  assert.deepEqual(await published(page, (ls) => ls.length === after.length, '撤销重渲染'), after)
})

test('动态关联 · 自选照片原位提取，同源两个主体，停用和恢复一盏灯后保持身份', async (t) => {
  const { page, inspector: props, click, item: object, layer: row } = await photoSubjects(t, true, false)
  const key = '底图元素 · 棚拍主光 · 补光'
  const preview = () => page.locator('.cx-frame[data-rendered]').waitFor()
  const lamp = () => props.getByLabel('棚拍主光 · 受光', { exact: true })
  await row(key).waitFor()
  const first = (ls) => ls.find((l) => l.name === key)
  const before = await published(page, (ls) => !!first(ls), '两层原位补光')
  assert.equal(before.length, 3)
  await click('回场景', row(key))
  await preview()
  await click('主体受光', props)
  await lamp().uncheck()
  await click('2D 合成')
  await click('更新图层')
  const off = await published(page, (ls) => first(ls)?.visible === false, '只关闭第一个主体补光')
  assert.equal(first(off).demo_node.autoHidden, true)
  await click('显示 ' + key)
  await published(page, (ls) => first(ls)?.visible && !first(ls).demo_node.autoHidden, '手动接管空通道')
  await page.keyboard.press('ControlOrMeta+z')
  await published(page, (ls) => !first(ls)?.visible && first(ls).demo_node.autoHidden, '撤销恢复自动显示')
  assert.deepEqual(
    off.filter((l) => l.name !== key),
    before.filter((l) => l.name !== key),
  )
  await click('合成预览')
  await preview()
  await object('底图元素').click()
  await click('主体受光', props)
  await lamp().check()
  await click('2D 合成')
  await click('更新图层')
  const on = await published(page, (ls) => first(ls)?.visible, '自动恢复')
  assert.equal(first(on).id, first(before).id)
  assert.ok(!first(on).demo_node.autoHidden)
  assert.deepEqual(
    on.filter((l) => l.name !== key),
    before.filter((l) => l.name !== key),
  )
})

test('动态关联 · 局部重绘采用后叠在顶层，改灯不重发生成也不改变候选像素', async (t) => {
  const { page, props, click, layer, preview, output, object } = await studio(t)
  const jobs = []
  await page.route('**/__cg-demo/nb3/jobs', (r) => {
    jobs.push(r.request().postDataJSON())
    return r.fulfill({ json: { jobId: 'local-overlay' } })
  })
  await page.route('**/__cg-demo/nb3/jobs/local-overlay', (r) =>
    r.fulfill({
      json: {
        status: 'done',
        candidates: [{ index: 0, status: 'ready', imageUrl: '/__cg-demo/nb3/image/local-overlay' }],
      },
    }),
  )
  await page.route('**/__cg-demo/nb3/image/local-overlay', async (r) => {
    const patch = await page.evaluate(async (url) => {
      const img = new Image()
      img.src = url
      await img.decode()
      const c = document.createElement('canvas')
      c.width = img.naturalWidth
      c.height = img.naturalHeight
      const ctx = c.getContext('2d')
      ctx.drawImage(img, 0, 0)
      ctx.fillStyle = '#358999'
      ctx.fillRect(0, 0, c.width, c.height)
      return c.toDataURL().split(',')[1]
    }, jobs[0].baseImageDataUrl)
    await r.fulfill({ contentType: 'image/png', body: Buffer.from(patch, 'base64') })
  })
  await output('按灯光拆分')
  await click('分层回传 2D')
  await layer(keyName).waitFor()
  const root = (ls, name) => ls.find((l) => l.name === name)?.manifest_root_id
  await published(page, (ls) => !!root(ls, keyName), '初始层')
  await click('框选', page.locator('.vf-bottom'))
  const b = await page.locator('.cc-image-canvas-frame').boundingBox()
  await page.mouse.move(b.x + 0.443 * b.width, b.y + 0.452 * b.height)
  await page.mouse.down()
  await page.mouse.move(b.x + 0.552 * b.width, b.y + 0.469 * b.height, { steps: 5 })
  await page.mouse.up()
  await page.getByLabel('清除选区', { exact: true }).first().waitFor()
  await page.getByLabel('创作指令').fill('局部蓝色标签')
  await click('预览发送')
  await click('确认发送并生成')
  await click('采用为新层')
  const top = (ls) => ls.find((l) => l.name.includes('局部蓝色标签'))
  const before = await published(page, (ls) => !!top(ls), '采用局部候选')
  assert.equal(jobs.length, 1)
  assert.ok(jobs[0].maskImageDataUrl)
  assert.equal(top(before).order, Math.max(...before.map((l) => l.order)))
  await click('回场景', layer(keyName))
  await preview()
  await object('棚拍主光').click()
  await props.getByRole('slider', { name: '方位', exact: true }).fill('48')
  await click('2D 合成')
  await page.locator('.cc-scene-editor').waitFor({ state: 'detached' })
  await click('更新图层')
  const after = await published(page, (ls) => root(ls, keyName) !== root(before, keyName), '重绘之后改灯')
  assert.deepEqual(top(after), top(before))
  assert.equal(jobs.length, 1)
  assert.equal(after.length, before.length)
})

test('离开场景 · 构图参考和单件直出都保留待更新状态，不暗中回传旧通道', async (t) => {
  const { page, props, click, layer, preview, output, object } = await studio(t)
  await output('按灯光拆分')
  await click('分层回传 2D')
  await layer(keyName).waitFor()
  const initial = await published(page, (ls) => ls.some((l) => l.name === keyName), '初始图层')
  for (const action of ['用作 AI 构图', '渲染为图层']) {
    await click('回场景', layer(keyName))
    await preview()
    await object('棚拍主光').click()
    await props
      .getByRole('slider', { name: '方位', exact: true })
      .fill(action === '用作 AI 构图' ? '54' : '71')
    await object('背景墙').click()
    if (action === '渲染为图层') {
      await click('单件与 AI 选项')
      await page.getByLabel('仅所选物件', { exact: true }).uncheck()
      await click('全部可见')
    }
    await click(action)
    await page.locator('.cc-scene-editor').waitFor({ state: 'detached' })
    await page.locator('.lk-access .lk-count').waitFor()
    const current = await published(
      page,
      (ls) => action === '用作 AI 构图' || ls.length > initial.length,
      '回传结果',
    )
    for (const old of initial)
      assert.deepEqual(
        current.find((l) => l.id === old.id),
        old,
      )
  }
})

test('旧候选 · 等待生成时继续手绘，独立置入仅增加一层，撤销保留画笔', async (t) => {
  const page = await fixture(t)
  const click = (name) => page.getByRole('button', { name, exact: true }).click()
  let jobs = 0
  await page.route('**/__cg-demo/nb3/jobs', (route) => {
    jobs++
    return route.fulfill({ json: { jobId: 'late' } })
  })
  const hold = Promise.withResolvers()
  t.after(() => hold.resolve())
  await page.route('**/__cg-demo/nb3/jobs/late', async (route) => {
    await hold.promise
    await route.fulfill({
      json: {
        status: 'done',
        candidates: [{ index: 0, status: 'ready', imageUrl: '/cg-demo-assets/subject-bottle.png' }],
      },
    })
  })
  await click('空白画布')
  await page.getByRole('button', { name: /^新建图层（/ }).click()
  const initial = await published(page, (ls) => ls.length === 2, '新增图层')
  await page.locator('.vf-bottom').getByRole('button', { name: '框选', exact: true }).click()
  const b = await page.locator('.cc-image-canvas-frame').boundingBox()
  await page.mouse.move(b.x + b.width * 0.18, b.y + b.height * 0.21)
  await page.mouse.down()
  await page.mouse.move(b.x + b.width * 0.73, b.y + b.height * 0.78, { steps: 6 })
  await page.mouse.up()
  await page.getByRole('button', { name: '清除选区', exact: true }).first().waitFor()
  await page.getByLabel('创作指令').fill('仅添加一个蓝色瓶子')
  await click('预览发送')
  await click('确认发送并生成')
  await page.getByRole('button', { name: '停止排队' }).waitFor()
  await paintLine(page)
  const painted = await published(
    page,
    (ls) => ls.some((l) => l.manifest_root_id !== initial.find((i) => i.id === l.id)?.manifest_root_id),
    '生成中手绘',
  )
  hold.resolve()
  await page.getByRole('button', { name: '独立置入' }).waitFor()
  await click('改前')
  await click('改前')
  await click('独立置入')
  const after = await published(page, (ls) => ls.length === painted.length + 1, '独立置入')
  assert.deepEqual(
    after.filter((l) => painted.some((p) => p.id === l.id)),
    painted,
  )
  assert.equal(jobs, 1)
  await page.keyboard.press('ControlOrMeta+z')
  assert.deepEqual(await published(page, (ls) => ls.length === painted.length, '撤销后保留画笔'), painted)
})

test('节点权限 · 蒙版可画，反相询问，普通复制保留来源，复制栅格化与上方绘画各自可撤销', async (t) => {
  const { page, layer, click, output } = await studio(t)
  await output('按灯光拆分')
  await click('分层回传 2D')
  const row = layer(keyName)
  const key = (ls) => ls.find((l) => l.name === keyName)
  await row.getByText(keyName, { exact: true }).click()
  await click('添加图层蒙版')
  const init = await published(page, (ls) => !!key(ls)?.mask, '蒙版')
  await row.getByLabel('图层蒙版缩略图').click()
  await page.keyboard.press('d')
  await paintLine(page)
  const base = await published(page, (ls) => !!key(ls).mask.manifest_root_id, '蒙版落笔')
  assert.equal(key(base).manifest_root_id, key(init).manifest_root_id)
  await row.getByText(keyName, { exact: true }).click()
  await page.keyboard.press('ControlOrMeta+i')
  const dialog = page.getByRole('dialog', { name: '编辑 3D 渲染图层' })
  await dialog.waitFor()
  assert.equal(await dialog.getByText('在上方新建绘画层').count(), 0)
  await click('取消', dialog)
  await page.keyboard.press('ControlOrMeta+j')
  const dupe = await published(page, (ls) => ls.length === base.length + 1, '原生复制')
  assert.deepEqual(dupe.find((l) => !base.some((b) => b.id === l.id)).demo_node, key(base).demo_node)
  await page.keyboard.press('ControlOrMeta+z')
  await published(page, (ls) => ls.length === base.length, '撤销复制')
  await row.getByText(keyName, { exact: true }).click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.locator('.vf-header button:enabled').filter({ hasText: '范围' }).waitFor()
  await page.keyboard.press('ControlOrMeta+j')
  const sampled = await published(page, (ls) => ls.length === base.length + 1, '通过选区拷贝像素')
  const sample = sampled.find((l) => !base.some((b) => b.id === l.id))
  assert.ok(sample?.manifest_root_id)
  assert.equal(sample.demo_node, undefined)
  await page.keyboard.press('ControlOrMeta+z')
  await published(page, (ls) => ls.length === base.length, '撤销像素采样')
  await page.keyboard.press('ControlOrMeta+d')
  await row.getByText(keyName, { exact: true }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: '复制并栅格化' }).click()
  const copied = await published(
    page,
    (ls) => ls.length === base.length + 1 && !key(ls).visible,
    '复制栅格化',
  )
  const copy = copied.find((l) => l.demo_node?.type === 'raster')
  assert.equal(copy.manifest_root_id, key(base).manifest_root_id)
  assert.deepEqual(copy.mask, key(base).mask)
  await page.keyboard.press('ControlOrMeta+z')
  assert.deepEqual(await published(page, (ls) => ls.length === base.length, '撤销副本'), base)
  await row.getByText(keyName, { exact: true }).click()
  await paintLine(page)
  await dialog.waitFor()
  if (process.env.CG_REVIEW_DIR) await dialog.screenshot({ path: process.env.CG_REVIEW_DIR + '/paint.png' })
  assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await click('在上方新建绘画层')
  const added = await published(page, (ls) => ls.length === base.length + 1, '新建绘画层')
  assert.deepEqual(key(added), key(base))
  await paintLine(page)
  await published(
    page,
    (ls) => ls.some((l) => l.name === keyName + ' · 手绘' && !!l.manifest_root_id),
    '上层手绘',
  )
})
test('节点权限 · 变换后的渲染层保留缩放和位置，更新只替换变换来源', async (t) => {
  const { page, layer, click, output, preview, side, props } = await studio(t)
  await output('按灯光拆分')
  await click('分层回传 2D')
  const row = layer(keyName)
  const key = (ls) => ls.find((l) => l.name === keyName)
  await row.getByText(keyName, { exact: true }).click()
  await page.keyboard.press('Shift+t')
  const scale = page.getByLabel('缩放百分比', { exact: true })
  await scale.fill('73')
  await scale.press('Enter')
  await page.keyboard.press('Enter')
  const before = key(await published(page, (ls) => !!key(ls)?.transform_source, '变换'))
  assert.equal(before.transform_source.scale_x, 0.73)
  await click('回场景', row)
  await preview()
  await side('主体受光')
  await props.getByLabel('棚拍主光 · 受光强度').fill('32')
  await click('2D 合成')
  await click('更新图层')
  const after = key(
    await published(page, (ls) => key(ls)?.manifest_root_id !== before.manifest_root_id, '变换后同步'),
  )
  assert.deepEqual(after.transform_source, {
    ...before.transform_source,
    manifest_root_id: after.manifest_root_id,
  })
  assert.deepEqual(after.pixel_bounds, before.pixel_bounds)
  assert.equal(after.offset_x, before.offset_x)
  await page.keyboard.press('ControlOrMeta+z')
  assert.deepEqual(
    key(
      await published(page, (ls) => key(ls)?.manifest_root_id === before.manifest_root_id, '撤销变换后同步'),
    ),
    before,
  )
})

test('隐藏关联 · 复制栅格化后保留手绘，默认跳过隐藏原层，显示即提示，显式更新保持隐藏', async (t) => {
  const { page, props, click, side, layer, preview, output } = await studio(t)
  const copyName = keyName + ' · 像素副本'
  const get = (ls, name) => ls.find((l) => l.name === name)
  const key = (ls) => get(ls, keyName)
  const rim = (ls) => get(ls, rimName)
  const copy = (ls) => get(ls, copyName)
  const chip = page.getByRole('button', { name: '图层联动 · ' + keyName, exact: true })
  const pending = page.locator('.lk-chip.pending').and(chip)
  const badge = page.locator('.lk-access .lk-count')
  const snap = async (name) => {
    if (process.env.CG_REVIEW_DIR)
      await page.screenshot({ path: process.env.CG_REVIEW_DIR + '/' + name + '.png' })
  }
  await output('按灯光拆分')
  await click('分层回传 2D')
  await layer(keyName).locator('button:enabled').filter({ hasText: '回场景' }).waitFor()
  await layer(keyName).getByText(keyName, { exact: true }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: '复制并栅格化' }).click()
  await layer(copyName).getByText(copyName, { exact: true }).click()
  await paintLine(page)
  const base = await published(
    page,
    (ls) => copy(ls)?.manifest_root_id && copy(ls).manifest_root_id !== key(ls).manifest_root_id,
    '副本绘画',
  )
  assert.equal(key(base).visible, false)
  await chip.waitFor()
  await click('回场景', layer(rimName))
  await preview()
  await side('主体受光')
  await props.getByLabel('棚拍主光 · 受光强度').fill('39')
  await props.getByLabel('暖色轮廓灯 · 受光强度').fill('182')
  await click('联动 · 2')
  await page
    .locator('.lk-steps')
    .getByText(/已隐藏.*关联灯光/)
    .waitFor()
  assert.equal(await page.getByRole('button', { name: '更新全部关联图层（2）' }).isEnabled(), true)
  await snap('scene')
  await click('2D 合成')
  await badge.filter({ hasText: /^2$/ }).waitFor()
  await pending.waitFor()
  assert.match(await chip.getAttribute('title'), /已隐藏.*待同步.*关联灯光/)
  await click('选择更新范围')
  await page.getByRole('menuitem', { name: '更新可见图层（1）' }).waitFor()
  await page.getByRole('menuitem', { name: '更新全部关联图层（2）' }).waitFor()
  await snap('scope')
  await page.keyboard.press('Escape')
  await click('更新图层')
  const one = await published(
    page,
    (ls) => rim(ls).manifest_root_id !== rim(base).manifest_root_id,
    '更新可见补光',
  )
  await page.getByRole('status').filter({ hasText: '跳过 1 个隐藏层' }).waitFor()
  assert.deepEqual(key(one), key(base))
  assert.deepEqual(copy(one), copy(base))
  await badge.filter({ hasText: /^1$/ }).waitFor()
  await click('显示 ' + keyName)
  await layer(keyName).locator('.lk-chip.pending').waitFor()
  await page
    .locator('.vf-header button:enabled')
    .filter({ hasText: /^更新图层$/ })
    .waitFor()
  assert.equal(
    key(await published(page, (ls) => key(ls).visible, '显示原层')).manifest_root_id,
    key(base).manifest_root_id,
  )
  await click('隐藏 ' + keyName)
  await page.getByRole('button', { name: '显示 ' + keyName, exact: true }).waitFor()
  await pending.click()
  const dialog = page.getByRole('dialog', { name: '3D 图层联动' })
  await dialog.getByText(/已隐藏.*待同步.*关联灯光/).waitFor()
  assert.equal(await dialog.getByRole('button', { name: '预览更新' }).isDisabled(), true)
  assert.ok(await dialog.evaluate((el) => el.clientWidth >= el.scrollWidth))
  await dialog.locator('button:enabled').filter({ hasText: '更新全部关联图层' }).waitFor()
  await snap('detail')
  await click('关闭', dialog)
  await click('选择更新范围')
  assert.equal(await page.getByRole('menuitem', { name: '更新可见图层（0）' }).isDisabled(), true)
  await page.getByRole('menuitem', { name: '更新全部关联图层（1）' }).click()
  const both = await published(
    page,
    (ls) => key(ls).manifest_root_id !== key(base).manifest_root_id,
    '更新隐藏原层',
  )
  assert.equal(key(both).visible, false)
  assert.deepEqual(copy(both), copy(base))
  assert.deepEqual(rim(both), rim(one))
  await badge.waitFor({ state: 'detached' })
  await page.keyboard.press('ControlOrMeta+z')
  await pending.waitFor()
  assert.deepEqual(
    await published(page, (ls) => key(ls).manifest_root_id === key(base).manifest_root_id, '撤销隐藏更新'),
    one,
  )
  await pending.click()
  await click('更新一次 · ' + keyName, dialog)
  const single = await published(
    page,
    (ls) => key(ls).manifest_root_id !== key(base).manifest_root_id,
    '单独刷新隐藏层',
  )
  assert.equal(key(single).visible, false)
  assert.deepEqual(copy(single), copy(base))
  await badge.waitFor({ state: 'detached' })
  // An explicitly hidden pass must not be promoted to "auto restore"
  // after the light stops contributing and then comes back.
  let lastRoot = key(single).manifest_root_id
  for (const lit of [false, true]) {
    await click('回场景', layer(rimName))
    await preview()
    await side('主体受光')
    await props.getByLabel('棚拍主光 · 受光', { exact: true }).setChecked(lit)
    await click('选择更新范围', page.locator('.cx-outputs'))
    if (lit) await click('更新一次 · ' + keyName, page.locator('.lk-steps'))
    else await click('更新全部关联图层（1）')
    await page.locator('.cc-scene-editor').waitFor({ state: 'detached' })
    await badge.waitFor({ state: 'detached' })
    const refreshed = await published(page, (ls) => key(ls).manifest_root_id !== lastRoot, '隐藏补光切换')
    lastRoot = key(refreshed).manifest_root_id
    assert.equal(key(refreshed).visible, false)
    assert.ok(!key(refreshed).demo_node.autoHidden)
    assert.deepEqual(copy(refreshed), copy(base))
  }
})
