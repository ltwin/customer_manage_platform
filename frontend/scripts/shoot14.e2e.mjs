// Only launched by docs/prototypes/creative-workspace/v14/verify.mjs.
// Same app, disposable authenticated service, deny all model executions.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { compose } from './shot-series.mjs'
import { fixture, lens, trial, scoutLayout } from './shoot14-fixtures.mjs'

const qa = process.env.SHOOT_PREVIEWS
assert.ok(qa && (await fetch('http://127.0.0.1:18814/healthz')).ok, '请通过 V14 verify.mjs 运行')
const origin = 'http://127.0.0.1:8794',
  entry = origin + '/v14.html'
const browser = await chromium.launch(
  process.platform === 'darwin'
    ? { channel: 'chrome', args: ['--use-angle=metal'] }
    : { args: ['--enable-unsafe-swiftshader'] },
)
const context = await browser.newContext({ viewport: { width: 1440, height: 940 } })
const page = await context.newPage()
page.setDefaultTimeout(16000)
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('response', (r) => {
  if (r.status() >= 400 && !r.url().includes('agent-connections') && !r.url().includes('refresh'))
    console.log(r.status(), new URL(r.url()).pathname)
})
await page.addInitScript(() => localStorage.setItem('creative-scene:first-run-seen', '1'))
await context.route('**/api/**', async (r) => {
  const u = new URL(r.request().url())
  if (!u.pathname.startsWith('/api/')) return r.continue()
  if (
    u.origin !== origin ||
    (/\/(runs|executions)(\/|$)/.test(u.pathname) && r.request().method() === 'POST')
  ) {
    errors.push('禁止外部调用 ' + u.pathname)
    return r.abort()
  }
  u.port = '18814'
  return r.continue({ url: u.href })
})
const btn = (name, root = page) => root.getByRole('button', { name, exact: true }).first()
const click = async (...names) => {
  for (const name of names) await btn(name).click()
}
const field = (name, root = page) => root.getByLabel(name, { exact: true }).first()
const snap = async (name) =>
  page.screenshot({ path: qa + '/' + name + '.jpg', quality: 94, animations: 'disabled' })
async function project(title) {
  await page.goto(entry)
  await click('V14 · 项目')
  await page.getByPlaceholder('新项目名称').fill(title)
  await click('新建空白画布')
  await page.locator('.ex-intro h1').filter({ hasText: title }).waitFor()
}
async function stage() {
  return page.evaluate(async () => {
    const { fetchCanvas, add } = await import('/src/shootexpo/data.ts')
    const { readScene } = await import('/src/creative-scene/api.ts')
    const canvas = await fetchCanvas(location.hash.split('/')[3])
    if (!canvas.project_name.startsWith('验证 · ') || canvas.nodes.length) throw Error('仅在空白验证项目建景')
    const [node] = await add(canvas, [{ title: '展厅长廊', type: 'core.scene' }])
    return readScene(node.data.document_id)
  })
}
const edit = async (doc, operations) =>
  page.evaluate(
    async ({ id, revision, operations }) => {
      const { readScene, commandScene } = await import('/src/creative-scene/api.ts')
      const { currentAccount } = await import('/src/creative-canvas/editor/api.ts')
      const { expectedUnits } = await import('/src/creative-scene/state/intents.ts')
      const doc = await readScene(id)
      if (doc.revision !== revision) throw Error('修订不匹配')
      const expected = Object.fromEntries(
        operations.flatMap((op) => expectedUnits(op, doc)).map((k) => [k, doc.unit_revs[k] ?? null]),
      )
      await commandScene(currentAccount(), id, crypto.randomUUID(), new Date().toISOString(), {
        expected,
        operations,
      })
      return readScene(id)
    },
    { id: doc.id, revision: doc.revision, operations },
  )
const state = () =>
  page.evaluate(async () => {
    const { fetchCanvas } = await import('/src/shootexpo/data.ts')
    const { readPlan } = await import('/src/shootdemo/data.ts')
    const c = await fetchCanvas(location.hash.split('/')[3].split('?')[0])
    const plan = c.nodes.find((n) => n.metadata.type_key === 'photo.shoot_plan')
    return {
      kinds: c.nodes.map((n) => n.metadata.type_key),
      plan: plan ? await readPlan(plan.data.document_id) : null,
    }
  })
const checks = {
  async brief() {
    await project('验证 · 委托')
    await click('试拍近卫阿米娅')
    assert.match(await field('拍摄想法').inputValue(), /近卫阿米娅/)
    await click('只有握柄')
    await field('本次补充要求').fill('本次只勘景')
    await field('现场限制').fill('握柄 28 cm，一名助手')
    await snap('14-brief')
    await click('存成画布卡')
    await btn('设计分镜').waitFor()
    const card = await page.evaluate(async () => {
      const { fetchCanvas, textOf } = await import('/src/shootexpo/data.ts')
      const c = await fetchCanvas(location.hash.split('/')[3])
      return textOf(c.nodes[0])
    })
    assert.match(card, /近卫阿米娅/)
    assert.match(card, /28 cm/)
    assert.doesNotMatch(card, /本次只勘景/)
  },
  async wardrobe() {
    await project('验证 · 两套参考')
    const blank = await stage()
    const first = compose({ target: blank.scene, design: fixture() })
    const base = await edit(blank, first.operations)
    const ids = await page.evaluate(async () => {
      const { publish, add, fetchCanvas } = await import('/src/shootexpo/data.ts')
      const c = await fetchCanvas(location.hash.split('/')[3])
      const deck = []
      for (const [i, color] of ['#b74f47', '#e0c398', '#517a86'].entries()) {
        const surface = document.createElement('canvas')
        surface.width = 180
        surface.height = 240
        const g = surface.getContext('2d')
        g.fillStyle = color
        g.fillRect(0, 0, 180, 240)
        g.fillStyle = '#ffffff'
        g.font = '600 50px sans-serif'
        g.fillText('0' + (i + 1), 20, 195)
        const blob = await new Promise((resolve) => surface.toBlob(resolve))
        const title = '测试参考' + (i + 1)
        const source = await publish(new File([blob], title + '.png', { type: 'image/png' }), title)
        deck.push({ title, source, type: 'core.image' })
      }
      await add(c, deck)
      return deck.map((x) => x.source)
    })
    await page.reload()
    await click('角色参考', '选图建卡')
    await field('角色名').fill('测试员')
    await field('版本说明').fill('银灰礼装')
    await field('外貌描述').fill('虚构角色，短发。仅用于测试造型引用。')
    const editor = page.locator('.al-style-editor')
    const chooseStyle = async (t) => editor.locator('.al-styles button').filter({ hasText: t }).click()
    for (const [i, name] of ['2D 赛璐璐', '半写实 CG', '写实摄影'].entries()) {
      await chooseStyle(name)
      await btn('使用 测试参考' + (i + 1), editor).click()
      await field('当前图视角', editor).selectOption(['front', 'side', 'back'][i])
      await field('当前图来源', editor).selectOption(['official', 'generated', 'practical'][i])
    }
    await chooseStyle('半写实 CG')
    await editor.locator('img').first().waitFor()
    await editor.locator('legend').scrollIntoViewIfNeeded()
    await snap('14-card')
    await click('创建角色卡')
    await btn('放到画布').waitFor()
    await snap('14-placement')
    await click('放到画布')
    await page.locator('.sr-character-body').waitFor({ state: 'detached' })
    await page.reload()
    await btn('选片台 · 3 镜').waitFor()
    const card = await page.evaluate(async () => {
      const { fetchCanvas } = await import('/src/shootexpo/data.ts')
      const c = await fetchCanvas(location.hash.split('/')[3])
      return c.nodes.find((n) => n.metadata.type_key === 'core.character')
    })
    assert.equal(card.content.payload.character.views[0].content_revision_id, ids[0])
    assert.equal(card.content.payload.character.view_style, 'cel')
    assert.equal(card.content.payload.character.style_groups.length, 2)
    await click('选片台 · 3 镜', 'AI 渲染')
    const act = page.locator('.sr-looks')
    await act.locator('.sr-look-grid button').first().click()
    await act.getByRole('button', { name: /写实摄影/ }).click()
    assert.equal(await field('造型参考').inputValue(), '')
    await act.locator('.sr-look-grid button').first().click()
    await act.getByRole('button', { name: /半写实 CG/ }).click()
    await act.locator('.sr-look-grid button').first().click()
    await field('提示词').fill('验证时不提交生成')
    await page.locator('.v10-compare img').nth(2).waitFor()
    await snap('14-style')
    const path = '**/api/v1/creative/generation/catalog'
    await page.route(path, (r) =>
      r.fulfill({
        json: {
          models: [
            {
              key: 'gpt-image-2',
              kind: 'image',
              parameters: [{ key: 'aspect_ratio', options: ['3:2', '4:5'] }],
            },
          ],
        },
      }),
    )
    await click('固定画面并核对')
    await btn('确认付费渲染 1 张').waitFor({ timeout: 44000 })
    await page.waitForFunction(() =>
      Array.from(document.querySelectorAll('button')).some(
        (b) => b.textContent.includes('确认付费渲染') && !b.disabled,
      ),
    )
    const got = await page.evaluate(async () => {
      const { fetchCanvas } = await import('/src/shootexpo/data.ts')
      const { readProof } = await import('/src/shootdirector/data.ts')
      const c = await fetchCanvas(location.hash.split('/')[3])
      const output = c.nodes.find((n) => n.prompt?.references.length === 3)
      return {
        proof: await readProof(c.id, output.id),
        ids: output.prompt.references.map((x) => x.content_revision_id),
      }
    })
    assert.equal(got.proof.wardrobe.style, 'cg')
    assert.equal(got.proof.wardrobe.angle, 'side')
    assert.equal(got.proof.wardrobe.character, card.data.content_revision_id)
    assert.equal(got.proof.revision, base.revision)
    assert.deepEqual(got.ids, [got.proof.clay, got.proof.lit, ids[1]])
    await snap('14-receipt')
    await page.unroute(path)
    await page.reload()
    await click('角色参考', '补充视图')
    await chooseStyle('半写实 CG')
    await field('当前图备注').fill('只供核对剪裁')
    await click('存为新版本')
    await page.getByText(/已保存到我的角色卡/).waitFor()
    await page.reload()
    await click('渲染记录')
    await page.getByText('图三 · 半写实 CG · 侧面', { exact: false }).waitFor()
    const historical = await page.evaluate(async (output) => {
      const { readProof } = await import('/src/shootdirector/data.ts')
      return readProof(location.hash.split('/')[3], output)
    }, got.proof.output)
    assert.deepEqual(historical, got.proof)
    console.log('同卡三组画风，切换清除旧图，固定修订与图三为半写实 CG 侧面，未派发生图')
  },
  async series() {
    await project('验证 · 三镜组照')
    const blank = await stage()
    const locationStudy = compose({ target: blank.scene, design: scoutLayout() })
    const set = await edit(blank, locationStudy.operations)
    assert.equal(set.scene.timeline?.markers.length ?? 0, 0)
    const first = compose({ target: set.scene, design: { ...fixture(), place: 'existing' } })
    const base = await edit(set, first.operations)
    assert.ok(base.scene.objects.some((o) => o.id === locationStudy.report.scout_camera))
    assert.deepEqual(base.scene.objects.slice(0, set.scene.objects.length), set.scene.objects)
    console.log('勘景不增加镜数，原位加入人物和三镜，保留观察机位与布景')
    const second = base.scene.timeline.markers[1].id
    const extra = compose({
      target: base.scene,
      design: {
        from: second,
        shots: [{ name: '侧面机位', camera: lens(48) }, trial('窗侧柔光', 24), trial('廊下暗调', 7)],
      },
    })
    const doc = await edit(base, extra.operations)
    await page.reload()
    await btn('选片台 · 3 镜 + 3 备选').waitFor()
    assert.deepEqual((await state()).kinds, ['core.scene'])
    assert.equal(doc.scene.objects.filter((o) => o.model?.builtin === 'body_female@1').length, 2)
    assert.equal(doc.scene.objects.filter((o) => o.model?.builtin === 'cosplay_jian@1').length, 1)
    await page.locator('.sr-scene-contact img').nth(2).waitFor({ timeout: 45000 })
    await snap('14-single')
    await click('选片台 · 3 镜 + 3 备选')
    const frames = page.locator('.v10-frames article')
    await frames.nth(2).locator('img').waitFor({ timeout: 40000 })
    assert.equal(await frames.count(), 3)
    await frames.nth(1).locator('button').click()
    await snap('14-three')
    await click('试灯')
    await frames.nth(1).locator('img').waitFor({ timeout: 40000 })
    assert.equal(await frames.count(), 2)
    await frames.nth(1).locator('button').click()
    await snap('14-lamps')
    await click('收录到策划', '整组 · 3 镜', '收录并打开策划')
    await btn('保存采用图').waitFor()
    let info = await state()
    assert.equal(info.plan.plan.shots.length, 3)
    const [A, B, C] = info.plan.plan.shots
    assert.equal(B.marker, extra.report.shots[2].marker.id)
    assert.equal(B.facts.frame, 96)
    assert.equal(A.facts.frame, 0)
    assert.equal(C.facts.frame, 48)
    await click('画布', '选片台 · 3 镜 + 3 备选', '备选 3')
    await frames.filter({ hasText: '侧面机位' }).locator('button').click()
    await click('收录到策划', '确认替换并打开')
    await btn('保存采用图').waitFor()
    info = await state()
    assert.deepEqual(
      info.plan.plan.shots.map((s) => s.id),
      [A.id, B.id, C.id],
    )
    assert.equal(info.plan.plan.shots[1].marker, extra.report.shots[0].marker.id)
    console.log('同名素体换位、换手，1 场景 3 镜 + 3 备选，整组收录与换镜不增加镜数')
    await click('画布', '选片台 · 3 镜 + 3 备选', '全部')
    await frames.filter({ hasText: '廊下暗调' }).locator('button').click()
    const entered = Date.now()
    await click('进入 3D 调整')
    await page.locator('.cc-scene-save-pill').waitFor()
    // The save badge can appear before the first WebGPU frame. Verify the
    // pixels from the composited viewport, excluding editor chrome and guides.
    const viewport = page.locator('.cc-scene-viewport').first()
    await viewport.waitFor()
    let ready = 0
    for (let i = 0; i < 34 && ready < 2; i++) {
      await page.waitForTimeout(260)
      const png = await viewport.screenshot({ timeout: 12000 })
      const range = await page.evaluate(async (bytes) => {
        const image = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/png' }))
        const canvas = document.createElement('canvas')
        canvas.width = 96
        canvas.height = 96
        const g = canvas.getContext('2d')
        g.drawImage(
          image,
          image.width * 0.22,
          image.height * 0.18,
          image.width * 0.56,
          image.height * 0.64,
          0,
          0,
          96,
          96,
        )
        image.close()
        const data = g.getImageData(0, 0, 96, 96).data
        const lights = []
        for (let k = 0; k < data.length; k += 4) lights.push((data[k] + data[k + 1] + data[k + 2]) / 3)
        lights.sort((a, b) => a - b)
        return lights[Math.floor(lights.length * 0.9)] - lights[Math.floor(lights.length * 0.1)]
      }, Array.from(png))
      if (range > 12) ready++
      else ready = 0
    }
    const marker = page.locator('.cc-scene-timeline-shot[aria-pressed="true"]')
    assert.match(await marker.getAttribute('title'), /廊下暗调.*第 96 帧/)
    const visible = await marker.evaluate(
      (el) =>
        new Promise((resolve) => {
          const observer = new IntersectionObserver(([item]) => {
            observer.disconnect()
            resolve(item.intersectionRatio)
          })
          observer.observe(el)
        }),
    )
    assert.ok(visible > 0.95, '初次自动缩放后选中的试灯标记应在时间轴内')
    await snap('14-timeline')
    assert.equal(ready, 2, '试灯进入编辑器后应实际显示光影画面')
    console.log('进入试灯至连续两次可见像素采样', Date.now() - entered, 'ms')
    const panel = page.locator('.cc-scene-environment')
    const control = panel.getByLabel('强度', { exact: true }).first()
    assert.equal(await panel.getByText(/环境在「最终渲染」里生效/).count(), 0, '试灯应直接进入最终渲染视图')
    await control.waitFor()
    const intensities = async () =>
      page.evaluate(async (id) => {
        const { readScene } = await import('/src/creative-scene/api.ts')
        const { evaluateChannelsAt } = await import('/src/creative-scene/timeline/evaluate.ts')
        const { scene } = await readScene(id)
        return [0, 24, 48, 72, 96].map(
          (frame) => evaluateChannelsAt(scene, frame).environment.ambient.intensity,
        )
      }, doc.id)
    const before = await intensities()
    const saved = async () => {
      await page.waitForTimeout(530)
      await page.locator('.cc-scene-save-pill.is-saved').waitFor()
      return intensities()
    }
    assert.ok(Math.abs(Number(await control.inputValue()) - before[4]) < 0.01)
    await control.fill('0.31')
    await control.press('Enter')
    const next = await saved()
    assert.deepEqual(next, [...before.slice(0, 4), 0.31])
    const editor = page.locator('.cc-scene-editor')
    await editor.focus()
    await page.keyboard.press('Control+z')
    assert.deepEqual(await saved(), before)
    await page.keyboard.press('Control+Shift+z')
    assert.deepEqual(await saved(), next)
    await page.reload()
    await btn('选片台 · 3 镜 + 3 备选').waitFor()
    assert.deepEqual(await intensities(), next)
    console.log('试灯定位到 96 帧，独立改环境光，撤销、重做与刷新保留其他镜头')
  },
}
try {
  const args = process.argv.slice(2)
  for (const name of args.length ? args : Object.keys(checks)) {
    console.log('开始', name)
    await checks[name]()
    assert.deepEqual(errors, [])
  }
  console.log('V14 通过，无付费请求')
} catch (e) {
  console.error(e.message, errors, (await page.locator('body').innerText()).slice(-560))
  await snap('14-failed')
  throw e
} finally {
  await browser.close()
}
