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
const field = (name) => ph.getByLabel(name, { exact: true })
const lens = () => ph.locator('.pr-camera-info').getAttribute('title')
async function drag(el, dx, dy) {
  const r = await el.boundingBox()
  if (!r) throw Error('missing drag target')
  const x = r.x + r.width / 2,
    y = r.y + r.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx, y + dy, { steps: 6 })
  await page.mouse.up()
}
async function enter(name, text) {
  await field(name).fill(String(text))
  await field(name).press('Enter')
}
const pos = (loc) =>
  loc
    .locator('.cc-workspace-modes button')
    .evaluateAll((bs) =>
      bs.map((b) => [
        b.textContent,
        ...['x', 'y', 'width', 'height'].map((k) => b.getBoundingClientRect()[k]),
      ]),
    )
try {
  await page.goto(demoURL('v33'))
  await page.locator('.cc-canvas-controls,.bk-launch,.bk').first().waitFor()
  const test = await page.evaluate(async () => {
    const { create } = await import('/src/shootexpo/data.ts')
    const { studioObjects, createScene } = await import('/src/shootpose/bridge.ts')
    const { loadBody, female } = await import('/src/shootpose/body.ts')
    const { blankTake } = await import('/src/shootpose/frame.ts')
    const rig = await loadBody(female)
    const layout = studioObjects(blankTake(), rig)
    const canvas = await create('V33 摄影棚联动 ' + Date.now())
    const node = await createScene(canvas, '布光练习', layout)()
    return { canvas, id: node.data.document_id }
  })
  const link = demoURL('v33') + '#/creative/canvases/' + test.canvas + '?rehearse=' + test.id
  console.log(link)
  const read = () =>
    page.evaluate(async (id) => {
      const { readScene } = await import('/src/creative-scene/api.ts')
      const { evaluateChannelsAt } = await import('/src/creative-scene/timeline/evaluate.ts')
      const { scene, revision } = await readScene(id)
      return {
        revision,
        frames: scene.timeline.markers.map((m) => {
          const state = evaluateChannelsAt(scene, m.frame)
          const set = state.objects.filter((o) => o.visible)
          return {
            id: m.id,
            frame: m.frame,
            cam: set.find((o) => o.id === m.camera_object_id),
            people: set.filter((o) => o.model?.builtin?.startsWith('body')),
            items: set.filter((o) => o.model?.builtin?.startsWith('cosplay')),
            lights: set.filter((o) => o.light),
          }
        }),
      }
    }, test.id)
  await page.goto(link)
  await ph.locator('.ph-stage .pr-sheet').waitFor()
  const n = writes.length,
    before = await read()
  const coords = await pos(ph)
  await click('通用模式')
  const general = page.locator('.cc-scene-editor')
  assert.deepEqual(await pos(general), coords)
  await general.getByRole('button', { name: '摄影师模式', exact: true }).click()
  await ph.locator('.ph-stage .pr-sheet').waitFor()
  const stage = ph.locator('.ph-stageview')
  const bounds = await stage.boundingBox()
  assert.ok(bounds.width > 1440 * 0.53)
  const original = await lens()
  await click('姿态预设')
  assert.equal(await field('同时套用摄影机').isChecked(), false)
  await click('预览姿态 破阵前一刻')
  await click('套用姿态')
  assert.equal(await lens(), original)
  await click('摄影机预设')
  await ph.locator('.ph-saved canvas[data-ready=true]').first().waitFor()
  await click('预览机位 破阵前一刻')
  await click('套用机位')
  const adapted = await lens()
  assert.match(adapted, /37 mm/)
  await click('撤销')
  assert.equal(await lens(), original)
  await click('姿态预设')
  await field('同时套用摄影机').check()
  await click('预览姿态 破阵前一刻')
  await click('套用姿态')
  assert.equal(await lens(), adapted)
  await click('摄影机预设')
  await field('机位预设名称').fill('棚内低角度')
  await click('存为机位预设')
  await field('取景焦距').selectOption('85')
  assert.match(await lens(), /85 mm/)
  await click('预览机位 棚内低角度')
  await click('套用机位')
  assert.equal(await lens(), adapted)
  await click('摆姿')
  const left = ph.locator('[aria-label="拖动左手"]')
  const jointPos = await left.boundingBox()
  await drag(left, 24, -12)
  assert.notDeepEqual(await left.boundingBox(), jointPos)
  await page.keyboard.press('Control+z')
  assert.deepEqual(await left.boundingBox(), jointPos)
  console.log('分开套用、组合套用、自存机位、拖动关节与撤销通过')
  await click('灯具')
  const place = async (name, x, y) =>
    btn('预览放置 ' + name).dragTo(stage, {
      targetPosition: { x: Math.round(bounds.width * x), y: Math.round(bounds.height * y) },
    })
  await place('八角柔光箱', 0.32, 0.68)
  await field('输入灯面宽度').waitFor()
  await enter('输入灯面宽度', '1.2')
  const first = await field('输入横向').inputValue()
  await drag(btn('顶视图选择 灯 3'), 16, -7)
  assert.notEqual(await field('输入横向').inputValue(), first)
  await click('撤销')
  assert.equal(await field('输入横向').inputValue(), first)
  const light = btn('影棚选择 灯 3')
  await drag(light, 44, 9)
  assert.notEqual(await field('输入横向').inputValue(), first)
  const height = await field('输入高度').inputValue()
  await drag(btn('垂直移动'), 0, -21)
  assert.ok(Number(await field('输入高度').inputValue()) > Number(height))
  await click('−1 档')
  await click('关灯')
  await click('开灯')
  assert.equal(Number(await field('强度').inputValue()), 21)
  await click('现场清单')
  await click('单独预览 八角柔光箱')
  assert.ok(await btn('拍摄分镜').isDisabled())
  await click('结束单灯预览')
  await click('顶视图')
  await click('道具库')
  await place('椅子', 0.67, 0.64)
  await ph.getByText('从本镜移除', { exact: true }).waitFor()
  await enter('输入横向', '1.25')
  await click('摆姿')
  await enter('输入横向', '.16')
  await enter('输入转身', '15')
  assert.equal(await lens(), adapted)
  assert.equal(writes.length, n)
  console.log('两视图移动灯具、灯面尺寸、强度、放置道具和人物绕轴通过')
  await click('直方图')
  await ph.locator('.ph-spec[data-ready=true]').waitFor({ timeout: 60000 })
  await ph.locator('.ph-hist svg path[d^=M0]').last().waitFor()
  await shot('studio-adjusted')
  await field('新分镜名称').fill('套用动作与机位')
  await click('拍摄分镜')
  await btn('查看 套用动作与机位').waitFor()
  const one = await read()
  assert.equal(one.frames.length, 2)
  const [orig, two] = one.frames
  assert.deepEqual(orig.cam, before.frames[0].cam)
  assert.equal(orig.items.length, 0)
  assert.equal(orig.lights.length, 2)
  assert.equal(two.cam.camera.focal_mm, 37)
  assert.notEqual(two.cam.id, orig.cam.id)
  assert.equal(two.lights[2].light.intensity, 21)
  assert.ok(Math.abs(two.lights[2].transform.scale[0] * two.lights[2].light.width - 1.2) < 0.001)
  assert.ok(Math.abs(two.people[0].transform.position[0] - 0.16) < 0.001)
  assert.ok(Math.abs(two.items[0].transform.position[0] - 1.25) < 0.001)
  assert.ok(two.people[0].pose)
  await click('通用模式')
  await general.getByRole('button', { name: '摄影师模式', exact: true }).click()
  await btn('查看 套用动作与机位').waitFor()
  assert.match(await ph.locator('.ph-strip [aria-pressed=true]').innerText(), /套用动作与机位/)
  await click('摄影机预设')
  await click('预览机位 布光练习')
  await click('套用机位')
  await click('通用模式')
  await click('更新并继续')
  await ph.waitFor({ state: 'detached' })
  await general.getByRole('button', { name: '摄影师模式', exact: true }).click()
  await btn('查看 套用动作与机位').waitFor()
  const updated = await read()
  assert.notEqual(updated.revision, one.revision)
  assert.equal(updated.frames[1].cam.id, two.cam.id)
  assert.equal(updated.frames[1].cam.camera.focal_mm, orig.cam.camera.focal_mm)
  assert.deepEqual(updated.frames[1].people, two.people)
  assert.deepEqual(updated.frames[1].lights, two.lights)
  assert.deepEqual(updated.frames[0], orig)
  console.log('同一分镜往返，单改机位保持 ID、人物、布光和前镜不变')
  await click('人物')
  await click('预览放置 男素体')
  await click('确认放置')
  await field('目标人物').waitFor()
  await click('抬起')
  await click('道具库')
  await field('放置方式').selectOption('right')
  await click('预览持握 武士刀')
  await click('确认持握')
  await ph.locator('.gr-current').waitFor()
  await field('新分镜名称').fill('双人镜')
  await click('拍摄分镜')
  await btn('查看 双人镜').waitFor()
  const last = await read()
  assert.equal(last.frames[1].people.length, 1)
  assert.equal(last.frames[2].people.length, 2)
  assert.ok(last.frames[2].people[1].pose.head)
  const held = last.frames[2].items.find((o) => o.model?.builtin === 'cosplay_katana@1')
  assert.equal(held.bone_links.at(-1).actor_id, last.frames[2].people[1].id)
  assert.equal(last.frames[1].items.length, 1)
  assert.deepEqual(errors, [])
  console.log('增设第二位人物独立摆姿、保存和原镜隔离通过')
} catch (e) {
  await shot('studio-error')
  console.error((await ph.innerText({ timeout: 1200 }).catch(() => '')).slice(-740))
  throw e
} finally {
  await browser.close()
}
