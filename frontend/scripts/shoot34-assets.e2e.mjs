import assert from 'node:assert/strict'
import { testStudio } from './shoot34-harness.mjs'
// Build an original small faceted column in memory, then exercise the real GLB import and library.
export async function importColumn(page, name) {
  const bytes = await page.evaluate(async () => {
    const { Group, Mesh, CylinderGeometry, MeshStandardMaterial } =
      await import('/node_modules/three/build/three.module.js')
    const { GLTFExporter } = await import('/node_modules/three/examples/jsm/exporters/GLTFExporter.js')
    const g = new Group()
    const m = new MeshStandardMaterial({ color: '#8c857a' })
    g.rotation.y = (Date.now() % 13911) * 0.00001
    m.name = 'stone'
    for (const [radius, h, y] of [
      [0.32, 0.1, 0.05],
      [0.26, 0.06, 0.13],
      [0.19, 0.8, 0.56],
      [0.26, 0.05, 0.985],
      [0.32, 0.08, 1.05],
    ]) {
      const piece = new Mesh(new CylinderGeometry(radius, radius, h, 10), m)
      piece.position.y = y
      g.add(piece)
    }
    return Array.from(new Uint8Array(await new GLTFExporter().parseAsync(g, { binary: true })))
  })
  const picker = page.locator('.cc-scene-editor input[aria-label="选择模型文件"]')
  await picker.setInputFiles({
    name: name + '.glb',
    mimeType: 'model/gltf-binary',
    buffer: Buffer.from(bytes),
  })
  const dialog = page.getByRole('dialog', { name: '导入模型' })
  await dialog.getByRole('button', { name: '导入', exact: true }).click()
  await dialog.waitFor({ state: 'detached', timeout: 45000 })
}
await testStudio(
  '模型材质跨工作区',
  async ({ page, fresh, enter, btn, read, ph, ready, click, shot, until }) => {
    const { doc } = await fresh('V34 资产实测')
    const name = '石柱' + Date.now().toString().slice(-6)
    await importColumn(page, name)
    await enter()
    await page.locator('.ph-startup').getByText('保留当前场景').click()
    await ready()
    const original = await read(doc)
    await click('道具库')
    await click('我的')
    await ph.getByRole('searchbox', { name: '搜索模型' }).fill(name)
    const column = btn('预览放置 ' + name)
    await column.click()
    await btn('确认放置').waitFor()
    await until(() =>
      ph
        .locator('.ph-confirm')
        .innerText()
        .then((t) => t.includes(name)),
    )
    await ready()
    await shot('personal')
    await page.keyboard.press('Escape')
    assert.equal((await read(doc)).revision, original.revision)
    await column.dragTo(ph.locator('svg.ph-map'), { targetPosition: { x: 126, y: 95 } })
    const hasColumn = async () => (await read(doc)).scene.objects.find((o) => o.name === name)
    const added = await until(hasColumn, '个人模型未放置')
    assert.ok(added.model.content_revision_id && Math.abs(added.transform.position[0]) > 0.1)
    await btn('存入资产库').waitFor()
    await click('材质')
    const first = ph.locator('.ph-rack .ph-place').first()
    await first.click()
    await btn('应用材质').waitFor()
    await ready()
    await shot('material')
    await click('应用材质')
    await until(
      async () => JSON.stringify((await hasColumn()).material_slots) !== JSON.stringify(added.material_slots),
    )
    await click('道具库')
    await click('存入资产库')
    const confirm = ph.locator('.cc-editor-dialog')
    await confirm.locator('[name=title]').fill(name + ' 新材质')
    await shot('save')
    await confirm.getByRole('button', { name: '存入', exact: true }).click()
    await confirm.waitFor({ state: 'detached', timeout: 35000 })
    await click('通用模式')
    await enter()
    await click('道具库')
    await click('我的')
    await btn('预览放置 ' + name + ' 新材质').dblclick()
    await until(async () => (await read(doc)).scene.objects.length === original.scene.objects.length + 2)
    await click('通用模式')
    await shot('general')
    await enter()
    await ready()
    await page.keyboard.press('Control+z')
    await until(async () => (await read(doc)).scene.objects.length === original.scene.objects.length + 1)
    await ready()
    assert.equal((await read(doc)).scene.timeline.markers.length, 0)
  },
)
