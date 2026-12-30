import { studio, range, write } from './shoot38-studio.mjs'
import { general } from './shoot38-set.mjs'
import assert from 'node:assert/strict'

// A tiny original baton with no predefined anchors. Its only socket must
// come from an explicit click on the mesh. Import via the regular GLB dialog.
async function makeBaton(page, name) {
  const bytes = await page.evaluate(async () => {
    const { Group, Mesh, CylinderGeometry, MeshStandardMaterial } =
      await import('/node_modules/three/build/three.module.js')
    const { GLTFExporter } = await import('/node_modules/three/examples/jsm/exporters/GLTFExporter.js')
    const group = new Group()
    for (const [r, y, h, colour] of [
      [0.027, 0.32, 0.64, '#1b538c'],
      [0.043, 0.65, 0.09, '#dc9035'],
      [0.043, 0.025, 0.05, '#dc9035'],
    ]) {
      const material = new MeshStandardMaterial({ color: colour })
      material.name = colour
      const mesh = new Mesh(new CylinderGeometry(r, r, h, 12), material)
      mesh.position.y = y
      group.add(mesh)
    }
    return Array.from(new Uint8Array(await new GLTFExporter().parseAsync(group, { binary: true })))
  })
  const file = page.locator('.cc-scene-editor input[aria-label="选择模型文件"]')
  await file.setInputFiles({ name: name + '.glb', mimeType: 'model/gltf-binary', buffer: Buffer.from(bytes) })
  const dialog = page.getByRole('dialog', { name: '导入模型' })
  const receipt = page.waitForResponse(
    (r) => r.request().method() === 'POST' && r.url().endsWith('/assets/from-glb'),
    { timeout: 45000 },
  )
  await dialog.getByRole('button', { name: '导入', exact: true }).click()
  const asset = await (await receipt).json()
  assert.ok(asset.asset_id, JSON.stringify(asset))
  await dialog.waitFor({ state: 'detached', timeout: 45000 })
  return asset.asset_id
}
await studio('P8-personal', async (h) => {
  const { open, ph, click, page, snap, btn, ready, enter, keys, read, shot, until, shoot, visit, drag } = h
  const { doc, url } = await open(false)
  const name = '试握指挥棒' + doc.slice(-7)
  await general(h)
  const id = await makeBaton(page, name)
  try {
    const asset = () =>
      page.evaluate(
        async (id) => (await import('/src/creative-canvas/editor/api.ts')).read('/assets/' + id),
        id,
      )
    const library = await asset()
    await enter()
    await ready()
    await click('道具库')
    await click('我的')
    await ph.getByRole('searchbox', { name: '搜索模型' }).fill(name)
    const place = btn('预览放置 ' + name)
    await place.click()
    await btn('确认放置').waitFor()
    const before = await read(doc)
    await ready()
    await keys('Escape')
    assert.equal((await read(doc)).revision, before.revision)
    await place.dragTo(ph.locator('svg.ph-map'), { targetPosition: { x: 126, y: 95 } })
    const target = await until(async () => (await read(doc)).scene.objects.find((o) => o.name === name))
    await ready()
    await click('现场清单')
    await click('选中 ' + name)
    const from = await snap('本人模型')
    const item = (x) => x.objects.find((o) => o.id === target.id)
    assert.equal(from.picked, target.id)
    await keys('.')
    await ph.locator('.pv-surface-grip summary').click()
    await click('拾取握点')
    const at = await page.evaluate((id) => {
      const { s, c, w, h, surface } = globalThis.probe38
      const b = surface.current.getBoundingClientRect()
      const q = c.position.clone().set(0, 0.24, 0).applyMatrix4(s.world(id)).project(c)
      return [b.x + ((q.x + 1) * w) / 2, b.y + ((1 - q.y) * h) / 2]
    }, target.id)
    await shot('surface')
    await page.mouse.click(...at)
    await click('右手握住')
    const gripped = await snap('右手持棒')
    const check = (st) => {
      assert.equal(st.holds.length, 1)
      assert.equal(st.holds[0].id, target.id)
      assert.equal(st.holds[0].bone, 'rightHand')
      assert.ok(st.holds[0].mm < 3 && st.holds[0].palm < 3)
    }
    check(gripped)
    await shot('picked')
    await keys('r y 1 5 Enter')
    const turned = await snap('转棒')
    check(turned)
    assert.ok(range(gripped.holds[0].point, turned.holds[0].point) < 0.003)
    assert.ok(range(item(gripped).world, item(turned).world) > 0.02)
    await click('摆姿')
    await click('聚焦人物')
    const palm = await snap()
    const moved = await drag(palm.xy.rightHand, [17, -15], { tag: '握着个人模型移动手腕' })
    check(moved)
    assert.ok(range(moved.points.rightHand, turned.points.rightHand) > 0.001)
    const saved = await shoot(doc, 1)
    check(saved)
    await page.goto(url + '?rehearse=' + doc)
    await page.reload()
    await ready()
    const opened = await visit(1)
    check(opened)
    assert.ok(range(item(saved).world, item(opened).world) < 0.0001)
    await click('现场清单')
    await click('选中 ' + name)
    await click('松开')
    const free = await snap('松开')
    assert.equal(free.holds.length, 0)
    assert.ok(range(item(free).world, item(opened).world) < 0.0001)
    await keys('Control+z')
    await ready()
    check(await snap('撤回松开'))
    assert.equal((await asset()).revision, library.revision)
    await shot('saved')
    write('personal', { asset: id, object: target.id, contact: opened.holds[0] })
  } finally {
    await page.evaluate(
      async ({ id, name }) => {
        const { read } = await import('/src/creative-canvas/editor/api.ts')
        const { post } = await import('/src/shootdemo/data.ts')
        const a = await read('/assets/' + id)
        if (a.id === id && a.title === name && String(a.revision) === '1')
          await post('/assets/' + id + '/trash', { expected_revision: a.revision })
      },
      { id, name },
    )
  }
})
