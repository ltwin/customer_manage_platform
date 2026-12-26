// Only launched by docs/prototypes/creative-workspace/v15/verify.mjs.
// Same app, disposable authenticated service, deny all model executions.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { compose } from './shot-series.mjs'
import { fixture, lens, trial, scoutLayout } from './shoot14-fixtures.mjs'

const qa = process.env.SHOOT_PREVIEWS
assert.ok(qa && (await fetch('http://127.0.0.1:18815/healthz')).ok, '请通过 V15 verify.mjs 运行')
const origin = 'http://127.0.0.1:8795',
  entry = origin + '/v15.html'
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
  u.port = '18815'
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
  await click('V15 · 项目')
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
  async cards() {
    await project('验证 · 画布角色卡')
    const blank = await stage()
    const counts = async () =>
      page.evaluate(async () => {
        const { read } = await import('/src/creative-canvas/editor/api.ts')
        const { fetchCanvas } = await import('/src/shootexpo/data.ts')
        const c = await fetchCanvas(location.hash.split('/')[3].split('?')[0])
        const { items } = await read('/assets?limit=50')
        return {
          nodes: c.nodes.filter((n) => n.metadata.type_key === 'core.character'),
          library: items.filter((i) => i.kind === 'character'),
          assets: items.length,
        }
      })
    const file = async (name, color) => {
      const src = await page.evaluate((color) => {
        const s = document.createElement('canvas')
        s.width = 130
        s.height = 210
        const g = s.getContext('2d')
        g.fillStyle = color
        g.fillRect(0, 0, 130, 210)
        return s.toDataURL('image/png').split(',')[1]
      }, color)
      await field('上传造型参考').setInputFiles({
        name,
        mimeType: 'image/png',
        buffer: Buffer.from(src, 'base64'),
      })
      await page.locator('.al-style-film img').first().waitFor()
    }
    await click('角色参考')
    await field('角色名').fill('漫展测试员')
    await field('版本说明').fill('雾蓝外套')
    await field('外貌描述').fill('黑发、雾蓝领口的长外套。')
    assert.ok(await btn('在画布建卡').isDisabled())
    await file('test.png', '#b0c9ce')
    await field('当前图视角').selectOption('detail')
    assert.ok(await btn('在画布建卡').isDisabled())
    await field('当前图视角').selectOption('front')
    await page.locator('.al-styles button').filter({ hasText: '半写实 CG' }).click()
    await file('cg.png', '#4e6e86')
    await field('当前图视角').selectOption('side')
    await snap('15-card')
    await click('在画布建卡')
    await page.locator('.ss-card-body').waitFor({ state: 'detached' })
    await page.reload()
    await btn('角色参考').waitFor()
    const a = await counts()
    assert.equal(a.nodes.length, 1)
    assert.equal(a.assets, 0)
    assert.equal(a.nodes[0].content.payload.character.style_groups[0].style, 'cg')
    await click('角色参考', '存入资产库')
    await page.getByText(/已存入资产库 · 版本 1/).waitFor()
    await snap('15-library')
    await click('编辑画布卡')
    await field('外貌描述').fill('黑色短发，雾蓝长风衣')
    await click('保存画布卡')
    await page.locator('.ss-card-body').waitFor({ state: 'detached' })
    const b = await counts()
    assert.equal(b.nodes.length, 1)
    assert.equal(b.library.length, 1)
    assert.equal(b.library[0].content_revision_id, a.nodes[0].data.content_revision_id)
    assert.notEqual(b.nodes[0].data.content_revision_id, a.nodes[0].data.content_revision_id)
    assert.equal(b.nodes[0].version_summary.count, 2)
    await click('角色参考', '新建画布卡')
    await field('角色名').fill('第二位')
    await field('版本说明').fill('冬装')
    await field('外貌描述').fill('短外套')
    await click('使用 test.png')
    await field('同时存入资产库').check()
    await click('在画布建卡')
    await page.locator('.ss-card-body').waitFor({ state: 'detached' })
    const c = await counts()
    assert.equal(c.nodes.length, 2)
    assert.equal(c.library.length, 2)
    console.log('新图不进库、只建画布卡、两组风格、后续入库、修改后旧版仍在、同时入库、刷新验证通过')
    const design = fixture()
    design.cast = design.cast.slice(0, 1)
    design.shots = design.shots.slice(0, 1)
    design.shots[0].actors = design.shots[0].actors.slice(0, 1)
    design.shots[0].light = trial('现场灯', 12).light
    const role = a.nodes[0]
    const solved = compose({
      design,
      target: blank.scene,
      studio: true,
      bindings: [{ id: 'a', node_id: role.id, revision_id: role.data.content_revision_id }],
    })
    const base = await edit(blank, solved.operations)
    assert.equal(base.scene.timeline.markers[0].cast_refs[0].node_id, role.id)
    assert.equal(base.scene.render.engine, 'realtime_gi')
    await page.reload()
    await click('选片台 · 1 镜', 'AI 渲染')
    const picker = page.locator('.sr-looks')
    await field('提示词').fill('本地验证，不执行')
    assert.ok(await btn('固定画面并核对').isDisabled())
    await click('沿用原卡')
    await picker.locator('.sr-look-grid button').first().waitFor({ timeout: 24000 })
    await picker.getByRole('button', { name: /^半写实 CG/ }).click()
    await picker.locator('.sr-look-grid button').first().click()
    await page.locator('.v10-compare img').nth(2).waitFor({ timeout: 36000 })
    await snap('15-inputs')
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
    assert.equal(got.proof.wardrobe.previous, true)
    assert.equal(got.proof.wardrobe.character, role.data.content_revision_id)
    assert.equal(got.proof.revision, base.revision)
    assert.equal((await counts()).assets, 2)
    assert.equal(got.proof.lighting?.world_trace?.state, 'ready_full')
    assert.deepEqual(got.ids, [
      got.proof.clay,
      got.proof.lit,
      role.content.payload.character.style_groups[0].views[0].content_revision_id,
    ])
    await snap('15-receipt')
    await page.unroute(path)
    console.log('原分镜沿用旧版 CG 侧面图，2 份预演仅进画布，光影使用 GI，停在费用核对前')
  },
  async brief() {
    await project('验证 · 委托')
    await click('试拍近卫阿米娅')
    assert.match(await field('拍摄想法').inputValue(), /近卫阿米娅/)
    await click('只有握柄')
    await field('本次补充要求').fill('本次只勘景')
    await field('现场限制').fill('握柄 28 cm，一名助手')
    await snap('15-brief')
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
  async exposure() {
    await project('验证 · 曝光分支')
    const blank = await stage()
    const stageSet = await edit(
      blank,
      compose({ studio: true, target: blank.scene, design: fixture() }).operations,
    )
    const origin = stageSet.scene.timeline.markers[1]
    const lit = await edit(
      stageSet,
      compose({
        studio: true,
        target: stageSet.scene,
        design: { from: origin.id, shots: [trial('先试', 18), trial('第二案', 33)] },
      }).operations,
    )
    const readDoc = () =>
      page.evaluate(async (id) => (await import('/src/creative-scene/api.ts')).readScene(id), lit.id)
    await page.reload()
    await click('选片台 · 3 镜 + 2 备选', '试灯')
    await page.locator('.v10-frames article').filter({ hasText: '先试' }).locator('button').click()
    await btn('试曝光').waitFor({ timeout: 40000 })
    await click('试曝光')
    const setValue = async (value) => {
      await field('曝光补偿 EV').evaluate((el, v) => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v)
        el.dispatchEvent(new Event('input', { bubbles: true }))
      }, value)
    }
    assert.equal(await btn('另存备选').isDisabled(), true)
    await setValue(-1.3)
    await page.locator('.ss-ev figure img').nth(1).waitFor({ timeout: 45000 })
    assert.deepEqual(
      await page.locator('.ss-ev [data-trace]').evaluateAll((e) => e.map((item) => item.dataset.trace)),
      ['ready_full', 'ready_full'],
    )
    await snap('15-exposure')
    await click('还原')
    assert.equal(await btn('另存备选').isDisabled(), true)
    await click('关闭对照')
    assert.equal((await readDoc()).revision, lit.revision)
    await click('试曝光')
    await setValue(-1.3)
    await page.locator('.ss-ev figure img').nth(1).waitFor({ timeout: 45000 })
    await click('另存备选')
    await page.locator('.v10-frames article').filter({ hasText: '-0.8 EV' }).waitFor({ timeout: 26000 })
    await page.reload()
    await btn('选片台 · 3 镜 + 3 备选').waitFor()
    const end = await readDoc()
    const after = end.scene.timeline.markers.at(-1)
    assert.equal(Number(end.revision), Number(lit.revision) + 1)
    assert.equal(after.variant_of, origin.id)
    assert.equal(after.variant_kind, 'light')
    const { evaluateChannelsAt } = await import('../src/creative-scene/timeline/evaluate.ts')
    const { frameSignature } = await import('../src/shootdemo/facts.ts')
    const actual = (scene, m) => frameSignature(evaluateChannelsAt(scene, m.frame), m.camera_object_id)
    for (const m of lit.scene.timeline.markers)
      assert.equal(actual(lit.scene, m), actual(end.scene, m), m.name)
    const light = lit.scene.timeline.markers.at(-2)
    const alt = evaluateChannelsAt(end.scene, after.frame)
    assert.equal(alt.render.exposure_ev, -1.3)
    alt.render = { ...alt.render, exposure_ev: -0.5 }
    assert.equal(frameSignature(alt, after.camera_object_id), actual(lit.scene, light))
    console.log('实测并排 GI，两次预览与取消未写入，另存只新增一项，原镜签名不变')
  },
  async series() {
    await project('验证 · 三镜组照')
    const blank = await stage()
    const locationStudy = compose({ studio: true, target: blank.scene, design: scoutLayout() })
    const set = await edit(blank, locationStudy.operations)
    assert.equal(set.scene.timeline?.markers.length ?? 0, 0)
    const first = compose({ studio: true, target: set.scene, design: { ...fixture(), place: 'existing' } })
    const base = await edit(set, first.operations)
    assert.ok(base.scene.objects.some((o) => o.id === locationStudy.report.scout_camera))
    assert.deepEqual(base.scene.objects.slice(0, set.scene.objects.length), set.scene.objects)
    console.log('勘景不增加镜数，原位加入人物和三镜，保留观察机位与布景')
    const second = base.scene.timeline.markers[1].id
    const extra = compose({
      studio: true,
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
    await snap('15-single')
    await click('选片台 · 3 镜 + 3 备选')
    const frames = page.locator('.v10-frames article')
    await frames.nth(2).locator('img').waitFor({ timeout: 40000 })
    assert.equal(await frames.count(), 3)
    await frames.nth(1).locator('button').click()
    await snap('15-three')
    await click('试灯')
    await frames.nth(1).locator('img').waitFor({ timeout: 40000 })
    assert.equal(await frames.count(), 2)
    await frames.nth(1).locator('button').click()
    assert.equal(doc.scene.render.engine, 'realtime_gi')
    const trace = await frames
      .locator('.ss-light-status')
      .evaluateAll((elements) => elements.map((v) => v.dataset.trace))
    console.log('两种实拍灯位实际追踪状态', trace)
    await page.locator('.ss-spots').filter({ hasText: '头部' }).waitFor()
    console.log('光影估算', await page.locator('.ss-spots').innerText())
    await snap('15-lamps')
    assert.deepEqual(trace, ['ready_full', 'ready_full'])
    const actions = page.locator('.ss-frame-talk')
    assert.equal(await actions.locator('button:visible').count(), 3)
    await click('更多操作', '分镜对照')
    const pair = page.getByRole('dialog', { name: '分镜对照' })
    await pair.locator('[data-trace="ready_full"]').nth(1).waitFor({ timeout: 30000 })
    assert.match(await pair.innerText(), /同一机位/)
    await btn('结构', pair).click()
    await field('A 版', pair).selectOption(extra.report.shots[0].marker.id)
    await pair.getByText(/机位或焦段有变化/).waitFor()
    await pair
      .getByText(/肩胯夹角/)
      .first()
      .waitFor()
    await snap('15-pair')
    await page.keyboard.press('Escape')
    await pair.waitFor({ state: 'hidden' })
    assert.equal(await frames.count(), 2)
    console.log('同镜光影与动作对照，切换机位时显示取景变化')
    await click('收录到策划', '整组 · 3 镜', '收录并打开策划')
    await btn('保存采用图').waitFor()
    let info = await state()
    assert.equal(info.plan.plan.shots.length, 3)
    const [A, B, C] = info.plan.plan.shots
    assert.equal(B.marker, extra.report.shots[2].marker.id)
    assert.equal(B.facts.frame, 96)
    assert.equal(A.facts.frame, 0)
    assert.equal(C.facts.frame, 48)
    await click('画布')
    await btn('选片台 · 3 镜 + 3 备选').waitFor()
    const mainURL = page.url().split('?')[0]
    await page.goto(mainURL + '?plan=' + info.plan.id)
    await btn('保存采用图').waitFor()
    await click('概要与准备')
    await btn('请助手整理策划').waitFor()
    await click('画布')
    await page.waitForURL(mainURL)
    await click('选片台 · 3 镜 + 3 备选', '备选 3')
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
    await snap('15-timeline')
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
  console.log('V15 通过，无付费请求')
} catch (e) {
  console.error(e.message, errors, (await page.locator('body').innerText()).slice(-560))
  await snap('15-failed')
  throw e
} finally {
  await browser.close()
}
