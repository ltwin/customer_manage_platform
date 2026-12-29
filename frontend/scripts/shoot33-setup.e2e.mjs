// Exercises V33 controls as a user. No generations, agents or external research.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { demoURL } from '../src/shootdemo/entry.ts'
const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] })
const page = await browser.newPage({ viewport: { width: 1440, height: 920 } })
page.setDefaultTimeout(15000)
const errors = [],
  writes = []
page.on('pageerror', (e) => errors.push(e.message))
await page.route('**/api/**', (r) => {
  const path = new URL(r.request().url()).pathname
  if (r.request().method() === 'POST') {
    if (/\/(runs|generations|executions|social\/(search|album))(\/|$)/.test(path)) {
      errors.push(path)
      return r.abort()
    }
    if (path.endsWith('/commands')) writes.push(path)
  }
  return r.continue()
})
const shot = async (name) => {
  if (process.env.QA_SHOTS)
    await page.screenshot({ path: process.env.QA_SHOTS + '/' + name + '.jpg', quality: 91 })
}
const ph = page.locator('dialog.ph')
const btn = (name) => ph.getByRole('button', { name, exact: true })
const click = (name) => btn(name).click()
const setup = page.locator('dialog.ph-startup')
const enter = () =>
  page.locator('.cc-scene-editor').getByRole('button', { name: '摄影师模式', exact: true }).click()
const open = async (id) => {
  await page.locator('.react-flow__node[data-id="' + id + '"]').dblclick()
  await page.locator('.cc-scene-editor').waitFor()
  assert.equal((await ph.count()) + (await setup.count()), 0)
}
const monitor = ph.locator('.ph-monitor[aria-busy=false] img')
const ready = () => monitor.waitFor({ timeout: 50000 })
const brightness = () =>
  monitor.evaluate(async (img) => {
    await img.decode()
    const canvas = document.createElement('canvas')
    canvas.width = 80
    canvas.height = 100
    const ctx = canvas.getContext('2d')
    ctx.drawImage(img, 0, 0, 80, 100)
    return ctx.getImageData(0, 0, 80, 100).data.reduce((a, v, i) => (i % 4 === 3 ? a : a + v), 0) / 24000
  })
const read = (id) =>
  page.evaluate(async (id) => (await import('/src/creative-scene/api.ts')).readScene(id), id)
page.on('response', (r) => {
  if (r.status() >= 400 && r.url().includes('/commands'))
    void r.text().then((b) => console.log(r.status(), b.slice(0, 300)))
})
try {
  await page.goto(demoURL('v33'))
  await page.locator('.cc-canvas-controls,.bk-launch,.bk').first().waitFor()
  const id = await page.evaluate(async () =>
    (await import('/src/shootexpo/data.ts')).create('V33 空棚测试 ' + Date.now()),
  )
  const url = demoURL('v33') + '#/creative/canvases/' + id
  console.log(url)
  await page.goto(url)
  await page.locator('.cc-canvas-controls').waitFor()
  const scenes = () =>
    page.evaluate(
      async (id) =>
        (await (await import('/src/shootexpo/data.ts')).fetchCanvas(id)).nodes.filter(
          (n) => n.metadata.type_key === 'core.scene' && n.data.document_id,
        ),
      id,
    )
  const created = new Set()
  for (const [i, mode] of ['skip', 'bare', 'full'].entries()) {
    await page.mouse.click([260, 1170, 255][i], [410, 410, 760][i], { button: 'right' })
    await page
      .getByText('3D 场景', { exact: true })
      .filter({ visible: true })
      .and(page.locator(':not(.react-flow__node *)'))
      .last()
      .click()
    let n
    for (let j = 0; j < 30 && !n; j++) {
      await page.waitForTimeout(150)
      n = (await scenes()).find((n) => !created.has(n.id))
    }
    assert.ok(n)
    created.add(n.id)
    const doc = n.data.document_id
    const prev = await read(doc)
    assert.deepEqual(
      prev.scene.objects.map((o) => o.name),
      ['地面'],
    )
    await open(n.id)
    const count = writes.length
    await enter()
    await setup.waitFor()
    assert.equal(await setup.locator('h2').evaluate((e) => getComputedStyle(e).color), 'rgb(244, 245, 246)')
    assert.equal(writes.length, count)
    if (mode === 'full') {
      await shot('prompt')
      await page.keyboard.press('Escape')
      await setup.waitFor({ state: 'detached' })
      await enter()
      await setup.waitFor()
    }
    if (mode === 'skip') {
      await setup.getByText('保留当前场景').click()
      await btn('选择人物').waitFor()
      await ready()
      await shot('skip')
      await click('通用模式')
      await enter()
      await btn('选择人物').waitFor()
      assert.equal(writes.length, count)
      await page.reload()
      await open(n.id)
      await enter()
      await btn('选择人物').waitFor()
      assert.equal((await read(doc)).revision, prev.revision)
      await click('预览放置 女素体')
      await click('确认放置')
      await btn('姿态库').waitFor()
      await click('拍摄分镜')
      await btn('查看 分镜 01').waitFor()
      const saved = await read(doc)
      assert.equal(saved.scene.objects.filter((o) => o.model).length, 1)
      assert.equal(saved.scene.objects.filter((o) => o.light).length, 0)
      assert.deepEqual(saved.scene.environment, prev.scene.environment)
      console.log('保留、重进、刷新无写入，手动放置人物后拍摄无附加灯光')
    } else {
      if (mode === 'bare') await setup.getByRole('checkbox').uncheck()
      await setup.getByText('放置摄影棚', { exact: true }).click()
      await ready()
      const now = await read(doc)
      const kit = mode === 'full'
      assert.equal(writes.length, count + 1)
      assert.equal(now.scene.objects.filter((o) => o.model).length, kit ? 1 : 0)
      assert.equal(now.scene.objects.filter((o) => o.light).length, kit ? 2 : 0)
      assert.equal(now.scene.objects.filter((o) => o.name.startsWith('弧面')).length, 12)
      assert.equal(now.scene.objects.find((o) => o.name === '背景墙').primitive.params.width, 6)
      assert.equal(now.scene.timeline.markers.length, 0)
      assert.equal(now.scene.render.engine, 'realtime_gi')
      assert.equal(now.scene.environment.ambient.intensity, 0)
      assert.equal(now.scene.environment.sky.color, '#000000')
      assert.equal(now.scene.environment.sky.kind, 'color')
      await shot(mode)
      const light = await brightness()
      console.log(mode, '取景器亮度', light)
      if (kit) {
        assert.ok(light > 5)
        await click('现场清单')
        await click('切换开关 柔光主灯')
        await click('切换开关 条形轮廓光')
        await ready()
        await shot('dark')
        const dark = await brightness()
        console.log('双灯关闭', dark)
        assert.ok(dark < 2)
        // Undo both independent light toggles, then the single native setup edit.
        await click('撤销')
        await click('撤销')
        await click('撤销')
        await ph.locator('.ph-setlist .ph-listrow').nth(1).waitFor({ state: 'detached' })
        await click('摆姿')
        await btn('选择人物').waitFor()
        const reverted = await read(doc)
        assert.deepEqual(reverted.scene, prev.scene)
        await click('重做')
        await btn('姿态库').waitFor()
        await ready()
        assert.deepEqual((await read(doc)).scene, now.scene)
        console.log('放置、撤销和重做均为一步，恢复原世界设置')
      } else {
        assert.ok(light < 2)
        await click('拍摄分镜')
        await btn('查看 分镜 01').waitFor()
        assert.equal((await read(doc)).scene.objects.filter((o) => o.model || o.light).length, 0)
        console.log('仅放置空棚，拍摄空镜无隐藏角色或灯光')
      }
      await click('通用模式')
      await enter()
      await ready()
    }
    await click('通用模式')
    await page.locator('.cc-scene-topbar-title button').first().click()
    await page.locator('.cc-scene-editor').waitFor({ state: 'detached' })
  }
  assert.deepEqual(errors, [])
} catch (e) {
  console.log(errors, (await page.locator('body').innerText()).slice(-540))
  await shot('failure')
  throw e
} finally {
  await browser.close()
}
