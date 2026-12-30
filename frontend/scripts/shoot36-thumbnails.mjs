import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { writeFileSync } from 'node:fs'
import { demoURL } from '../src/shootdemo/entry.ts'
// Render the same lamp models that are shown in both viewports.
const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] })
try {
  const page = await browser.newPage()
  const photo = process.env.EXPO_DEMO === 'v37'
  await page.goto(demoURL(photo ? 'v37':'v36'))
  await page.locator('.cc-canvas-controls,.bk-launch,.bk').first().waitFor()
  const shots = await page.evaluate(async (photo) => {
    const { createEquipment } = await import('/src/creative-scene/fixtures/equipment.ts')
    const { modifiers, optics, kitFor } = await import('/src/creative-scene/fixtures/catalog.ts')
    const { v } = await import('/src/shootpose/body.ts')
    const three = performance.getEntriesByType('resource').find((e) => /\/three\.js(\?|$)/.test(e.name))
    if (!three) throw Error('没有找到工作室渲染模块')
    const { WebGLRenderer, Scene, PerspectiveCamera, HemisphereLight, DirectionalLight, Matrix4 } =
      await import(three.name)
    const gl = new WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true })
    gl.setSize(300, 200)
    const scene = new Scene()
    const key = new DirectionalLight(0xffefe0, 3),
      rim = new DirectionalLight(0xe2f6ff, 5)
    key.position.set(2, 4, -1)
    rim.position.set(-2, 2, 1)
    scene.add(key, rim, new HemisphereLight(0xfff7f1, 0x9092a8, 2.3))
    const c = new PerspectiveCamera(35, 1.5, 0.01, 20)
    const results = {}
    const extra=['ad200','ad400pro','h200','octa60','deep120']
    for (const key of photo ? extra : modifiers.filter((id) => id !== 'custom' && !extra.includes(id))) {
      const rated=key==='ad200'||key==='ad400pro'
      const id=rated?'reflector':key
      const m = optics[id]
      const obj = { light: { type: 'area', fixture: rated?{head:key,modifier:id}:kitFor(id), intensity: 1, color: '#fff4de' } }
      const model = createEquipment(obj, m.width, m.height)
      scene.add(model.rig)
      model.update(new Matrix4().makeTranslation(0, 1.8, 0), obj, true, 0)
      const z = Math.min(0.23, Math.max(m.width, m.height) * 0.23)
      const centre = v([0, 1.765, z])
      const direction = v([1, 0.32, -0.81]).normalize()
      c.position.copy(centre).addScaledVector(direction, Math.max(0.72, 1.88 * m.height, 1.53 * m.width))
      c.lookAt(centre)
      gl.render(scene, c)
      results[key] = gl.domElement.toDataURL('image/webp', 0.96)
      scene.remove(model.rig)
      model.dispose()
    }
    gl.dispose()
    return results
  },photo)
  for (const [id, url] of Object.entries(shots)) {
    assert.match(id, /^[a-z_0-9]+$/)
    assert.match(url, /^data:image\/webp/)
    writeFileSync(
      fileURLToPath(new URL('../src/shootphoto/equipment/' + id + '.webp', import.meta.url)),
      Buffer.from(url.split(',')[1], 'base64'),
    )
  }
  console.log(Object.keys(shots))
} finally {
  await browser.close()
}
