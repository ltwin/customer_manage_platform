// Browser write checks only run through the isolated local API in v13/verify.mjs.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chromium } from 'playwright'
import { builtinModel } from '../src/creative-scene/models/catalog.ts'

function inspectPDF(name, terms, forbidden = []) {
  const result = spawnSync('pdftotext', ['-layout', qa + '/' + name + '.pdf', '-'], { encoding: 'utf8' })
  if (result.error?.code === 'ENOENT') {
    console.log('未安装 pdftotext，需人工核对导出的 ' + name + '.pdf')
    return
  }
  assert.equal(result.status, 0)
  const actual = result.stdout.replace(/\s+/g, '')
  for (const t of terms) assert.ok(actual.includes(t.replace(/\s+/g, '')), name + ' 缺少 ' + t)
  for (const t of forbidden) assert.ok(!actual.includes(t.replace(/\s+/g, '')), name + ' 出现 ' + t)
}
const origin = 'http://127.0.0.1:8793'
const entry = origin + '/v13.html'
const qa = process.env.SHOOT_PREVIEWS
assert.ok(qa && (await fetch('http://127.0.0.1:18813/healthz')).ok, '请通过 V13 verify.mjs 运行')
const browser = await chromium.launch(
  process.platform === 'darwin'
    ? { channel: 'chrome', args: ['--use-angle=metal'] }
    : { args: ['--enable-unsafe-swiftshader'] },
)
const context = await browser.newContext({ viewport: { width: 1440, height: 940 } })
const page = await context.newPage()
page.setDefaultTimeout(12500)
const btn = (name, root = page) => root.getByRole('button', { name, exact: true }).first()
const click = async (...names) => {
  for (const name of names) await btn(name).click()
}
await page.addInitScript(() => localStorage.setItem('creative-scene:first-run-seen', '1'))
const errors = []
const pictures = async (name) => page.screenshot({ path: qa + '/' + name + '.jpg', quality: 90 })
page.on('pageerror', (e) => errors.push(e.message))
page.on('response', (r) => {
  if (r.status() > 399 && !r.url().includes('scene-models') && !r.url().includes('refresh'))
    console.log(r.status(), new URL(r.url()).pathname)
})
let cut = '',
  cutCount = 0
const operationKeys = []
let models = 0,
  blocked = 0,
  drop = false,
  dropAll = false
const maleName = builtinModel('body_male@1').glb.name
await page.context().route('**/api/**', async (r) => {
  const u = new URL(r.request().url())
  if (!u.pathname.startsWith('/api/')) return r.continue()
  if (
    u.origin !== origin ||
    (/\/(runs|executions)(\/|$)/.test(u.pathname) && r.request().method() === 'POST')
  ) {
    errors.push('越界请求 ' + u.pathname)
    return r.abort()
  }
  if (u.pathname.includes('scene-models/')) {
    models++
    if (dropAll || (drop && u.pathname.endsWith(maleName))) {
      blocked++
      return r.fulfill({ status: 503, body: 'model offline' })
    }
  }
  u.port = '18813'
  if (
    cut === 'canvas' &&
    /\/canvases\/.+\/commands$/.test(u.pathname) &&
    r.request().postData()?.includes('"add_node"')
  ) {
    const response = await r.fetch({ url: u.href })
    if (response.ok()) cut = 'after-add'
    return r.fulfill({ response })
  }
  if (
    (cut === 'plan' || cut === 'replay') &&
    /\/documents\/.+\/commands$/.test(u.pathname) &&
    r.request().postData()?.includes('"set_body"')
  ) {
    operationKeys.push(r.request().headers()['idempotency-key'])
    const response = await r.fetch({ url: u.href })
    if (cut === 'plan' && response.ok()) {
      cut = 'replay'
      cutCount++
      return r.abort('failed')
    }
    cut = ''
    return r.fulfill({ response })
  }
  if (cut === 'proof' && r.request().method() === 'POST' && u.pathname.includes('/v13/proofs/')) {
    cut = ''
    cutCount++
    return r.fulfill({
      status: 503,
      contentType: 'application/json',
      body: '{"message":"模拟来源服务不可用"}',
    })
  }
  const abortRead =
    r.request().method() === 'GET' &&
    ((cut === 'after-add' && /\/canvases\/cccv_[^/]+$/.test(u.pathname)) ||
      (cut === 'scene' && /\/documents\/cwdoc_[^/]+$/.test(u.pathname)))
  if (abortRead) {
    cut = ''
    cutCount++
    return r.fulfill({ status: 503, contentType: 'application/json', body: '{"message":"模拟读取超时"}' })
  }
  if (
    (cut === 'add' &&
      /\/canvases\/.+\/commands$/.test(u.pathname) &&
      r.request().postData()?.includes('"add_node"')) ||
    (cut === 'write' &&
      /\/documents\/.+\/commands$/.test(u.pathname) &&
      r.request().postData()?.includes('"set_timeline"'))
  ) {
    const response = await r.fetch({ url: u.href })
    if (response.ok()) {
      cut = ''
      cutCount++
      return r.abort('failed')
    }
    return r.fulfill({ response })
  }
  return r.continue({ url: u.href })
})
const desk = async () => await page.locator('.gr-desk').waitFor()
// The desk serializes cross-tab writes with a Web Lock. Read the committed
// copy after that operation, rather than racing the click's render effect.
const board = async (length) => {
  const value = await page.waitForFunction((n) => {
    const id = location.hash.split('/')[3]
    const key = Object.keys(localStorage).find((k) => k.startsWith('v13.take.') && k.endsWith(id))
    const draft = key && JSON.parse(localStorage.getItem(key))
    return draft?.shots?.length === n ? draft : null
  }, length)
  return value.jsonValue()
}
const visit = async () => {
  await page.goto(entry)
  await page.getByRole('link', { name: '分镜预演', exact: true }).last().click()
  await desk()
}
const picker = async () => {
  await page
    .getByRole('button', { name: /选片台 · \d+/ })
    .last()
    .click()
  await page.locator('.v10-frames article').first().waitFor()
}
const planState = () =>
  page.evaluate(async () => {
    const { fetchCanvas } = await import('/src/shootexpo/data.ts')
    const { planType, readPlan } = await import('/src/shootdemo/data.ts')
    const canvas = await fetchCanvas(location.hash.split('/')[3].split('?')[0])
    const node = canvas.nodes.find((n) => n.metadata.type_key === planType)
    return await readPlan(node.data.document_id)
  })
const project = async (title) => {
  await visit()
  await page.locator('.pr-project').click()
  await page.getByLabel('新项目名称', { exact: true }).fill(title)
  await click('新建')
  await page.locator('.pr-project').filter({ hasText: title }).waitFor()
  await desk()
}
const readScene = async () =>
  page.evaluate(async () => {
    const { fetchCanvas } = await import('/src/shootexpo/data.ts')
    const { readScene } = await import('/src/creative-scene/api.ts')
    const c = await fetchCanvas(location.hash.split('/')[3])
    return readScene(c.nodes.find((n) => n.metadata.type_key === 'core.scene').data.document_id)
  })
const waitSaved = async () => {
  await page.waitForTimeout(380)
  await page.locator('.cc-scene-save-pill.is-saved').waitFor()
}
const checks = {
  async editions() {
    await visit()
    await click('记录一镜', '机位', '85', '记录一镜', '第 1 镜')
    const first = (await board(2)).shots[0]
    await click('破阵前一刻')
    await btn('应用姿态').waitFor()
    await click('复制此镜')
    const strip = (await board(3)).shots
    assert.deepEqual(
      strip.map((s) => s.take.lens.mm),
      [45, 85, 37],
    )
    assert.deepEqual(strip[0], first)
    await page.keyboard.press('Control+z')
    await btn('第 3 镜').waitFor({ state: 'detached' })
    assert.deepEqual((await board(2)).shots[0], first)
    console.log('D1 · 45/85 试姿复制得到 45/85/37，撤销保留原镜')
    cut = 'add'
    await click('整组加入画布', '创建并查看')
    await btn('继续写入').waitFor()
    assert.equal(cutCount, 1)
    await click('继续写入')
    await picker()
    const frames = page.locator('.v10-frames article button')
    assert.equal(await frames.count(), 2)
    assert.equal(
      await page.evaluate(async () => {
        const { fetchCanvas } = await import('/src/shootexpo/data.ts')
        const canvas = await fetchCanvas(location.hash.split('/')[3])
        return canvas.nodes.filter((n) => n.metadata.type_key === 'core.scene').length
      }),
      1,
    )
    console.log('E7 · 真实创建成功后丢回包，重试没有空节点')
    const note = page.getByPlaceholder('写下这版想保留或改变的地方，再选择委托')
    await note.fill('保留全身，只改左手')
    await frames.nth(1).click()
    assert.equal(await note.inputValue(), '')
    await note.fill('第二镜保持空手')
    await frames.first().click()
    assert.equal(await note.inputValue(), '保留全身，只改左手')
    await pictures('01-picks')
    await click('收录到策划', '整组 · 2 镜', '收录并打开策划')
    await btn('保存采用图').waitFor()
    const plan = await planState()
    assert.equal(plan.plan.shots.length, 2)
    assert.ok(plan.plan.shots.every((s) => s.adopted && !s.framing))
    console.log('D2/D3 · 修改意见隔离，结构参数没有写进笔记')
    await click('保存采用图')
    await page.getByText(/已固定结构预览/).waitFor({ timeout: 36000 })
    const after = await planState()
    assert.ok(after.plan.shots.every((s) => s.clay && !s.still))
    await pictures('01-plan')
    console.log('E6 · 两张结构图已单独保存，采用图仍可替换')
  },
  async resources() {
    drop = true
    await page.goto(entry + '#/creative/assets')
    await page.locator('.pr-shell').waitFor()
    await page.getByText('资产库', { exact: true }).first().waitFor()
    assert.equal(models, 0)
    await pictures('00-assets')
    await page.getByRole('link', { name: '返回分镜预演' }).click()
    await desk()
    assert.equal(blocked, 0)
    await click('摆姿', '男素体')
    await page.getByText(/男素体暂不可用/).waitFor()
    assert.ok(blocked > 0)
    assert.equal(await btn('女素体').getAttribute('aria-pressed'), 'true')
    drop = false
    await click('男素体')
    await page.locator('button[aria-pressed=true]').filter({ hasText: '男素体' }).first().waitFor()
    await click('女素体')
    await page.locator('button[aria-pressed=true]').filter({ hasText: '女素体' }).first().waitFor()
    console.log('E9 · 资产库无模型请求，单个素体 503 后保留原镜，可原地重试', blocked)
  },
  async sources() {
    if (!page.url().includes('/canvases/')) await checks.editions()
    const old = await planState()
    const sceneID = old.plan.shots[0].scene
    const test = await page.evaluate(
      async ({ planID, sceneID }) => {
        const { currentAccount } = await import('/src/creative-canvas/editor/api.ts')
        const { fetchCanvas, add, publish, freeze } = await import('/src/shootexpo/data.ts')
        const { readScene, commandScene } = await import('/src/creative-scene/api.ts')
        const { expectedUnits } = await import('/src/creative-scene/state/intents.ts')
        const { readPlan, writePlan, newShot, post, snapshot } = await import('/src/shootdemo/data.ts')
        const { saveProof, readProof } = await import('/src/shootdirector/data.ts')
        const { promptFromNode } = await import('/src/creative-canvas/editor/generation.ts')
        const { graphReadSet } = await import('/src/creative-canvas/editor/graph.ts')
        const id = location.hash.split('/')[3],
          doc = await readPlan(planID)
        const scene = await readScene(sceneID)
        const a = doc.plan.shots[0]
        const lit = await freeze(await snapshot(scene.id, scene.revision), a.marker, 'lit')
        // Upload a JPEG via the same media path as a photographer reusing a sketch.
        const picture = await fetch(document.querySelector('.sp-shot-cover img').src).then((r) => r.blob())
        const uploaded = await publish(new File([picture], 'upload.jpg', { type: 'image/jpeg' }), '手绘参考')
        const shot = { ...newShot('第三镜 · 上传'), still: uploaded, done: true, cue: '回眸' }
        await writePlan(doc, {
          ...doc.plan,
          shots: [...doc.plan.shots, shot],
          order: [...doc.plan.order, shot.id],
        })
        const [image, output] = await add(
          await fetchCanvas(id),
          [
            { type: 'core.image', title: '手绘参考', source: uploaded },
            { type: 'core.image', title: 'AI 渲染 · 迎锋 · v2' },
          ],
          true,
        )
        const c = await fetchCanvas(id)
        await post('/canvases/' + id + '/commands', {
          ...promptFromNode(c, output),
          read_set: graphReadSet(c),
          model_key: 'gpt-image-2',
          text: '仅保存离线核对稿',
          parameters: {},
          references: [a.clay, lit].map((content_revision_id, ordinal) => ({
            slot: 'reference',
            role: 'reference',
            content_revision_id,
            ordinal,
          })),
        })
        const receipt = {
          scene: sceneID,
          output: output.id,
          revision: scene.revision,
          marker: a.marker,
          name: '迎锋',
          clay: a.clay,
          lit,
        }
        await saveProof(id, receipt)
        const readback = await readProof(id, output.id)
        const marker = scene.scene.timeline.markers[0]
        const operation = {
          op: 'update_objects',
          updates: [{ object_id: marker.camera_object_id, camera: { focal_mm: 24 } }],
        }
        const editNames = {
          op: 'set_timeline',
          timeline: {
            ...scene.scene.timeline,
            markers: scene.scene.timeline.markers.map((m, i) => ({ ...m, name: i ? '迎锋' : 'A 改名' })),
          },
        }
        const operations = [operation, editNames]
        const keys = operations.flatMap((op) => expectedUnits(op, scene))
        await commandScene(currentAccount(), scene.id, crypto.randomUUID(), new Date().toISOString(), {
          expected: Object.fromEntries(keys.map((k) => [k, scene.unit_revs[k]])),
          operations,
        })
        return { doc: doc.id, shot, receipt, readback, id, other: image.id }
      },
      { planID: old.id, sceneID },
    )
    assert.deepEqual(test.receipt, test.readback)
    await page.evaluate(() => localStorage.clear())
    await page.reload()
    await click('拍摄策划')
    await page.getByText('来源已更新', { exact: true }).first().waitFor()
    const lens = await page.locator('.sp-grid article').first().innerText()
    assert.match(lens, /45 mm/)
    assert.doesNotMatch(lens, /24 mm/)
    await pictures('01-adopted')
    await page.locator('.sp-shot-cover').nth(2).click()
    const source = page.getByLabel('分镜来源', { exact: true })
    await source.selectOption(sceneID + '@' + old.plan.shots[0].marker)
    await pictures('01-replace')
    await click('保留原稿')
    assert.equal((await planState()).plan.shots[2].still, test.shot.still)
    await source.selectOption(sceneID + '@' + old.plan.shots[0].marker)
    await click('确认替换')
    await page
      .getByText(/已保存 · v/)
      .first()
      .waitFor()
    const swapped = await planState()
    assert.ok(swapped.plan.shots[2].adopted)
    await source.selectOption(test.other)
    await click('确认替换')
    await page
      .getByText(/已保存 · v/)
      .first()
      .waitFor()
    const next = await planState()
    assert.equal(next.plan.shots.length, 3)
    const third = next.plan.shots[2]
    assert.equal(third.id, test.shot.id)
    assert.equal(third.still, test.shot.still)
    assert.equal(third.cue, '回眸')
    assert.ok(third.done)
    console.log('D7 · 上传图片 → 对照取消 → 确认换 3D → 同镜替换回图片，保留已拍和口令')
    await page.locator('.v8-thumb').first().click()
    await click('采用新版')
    await page
      .getByText(/已采用 v3/)
      .first()
      .waitFor({ timeout: 32000 })
    await page
      .getByText(/已保存 · v/)
      .first()
      .waitFor()
    const first = (await planState()).plan.shots[0]
    assert.equal(first.adopted, '3')
    assert.equal(first.framing, '')
    console.log('D3 · 来源改为 24 mm 后仍显示 45 mm，确认后才切新版')
    const [actual, unbound] = await page.evaluate(async ({ id, receipt }) => {
      const { readProof, verifiedProof } = await import('/src/shootdirector/data.ts')
      const { fetchCanvas } = await import('/src/shootexpo/data.ts')
      const n = (await fetchCanvas(id)).nodes.find((n) => n.id === receipt.output)
      const saved = await readProof(id, n.id)
      return [verifiedProof(n, saved), verifiedProof(n, null)]
    }, test)
    assert.equal(actual.marker, test.receipt.marker)
    assert.equal(unbound.scene, '')
    console.log('E5 · 清空存储并改名，同名镜不会接管原渲染来源')
  },
  async relations() {
    await project('三镜握持与关系轨')
    await click('记录一镜', '交换主副手', '记录一镜', '松开', '记录一镜', '整组加入画布', '创建并查看')
    await picker()
    const raw = await readScene()
    await page.locator('.v10-frames article button').nth(1).click()
    await click('进入 3D 调整')
    const markers = page.locator('.cc-scene-timeline-shot')
    await markers.nth(1).waitFor()
    await waitSaved()
    const blade = raw.scene.objects.find((o) => o.bone_links?.length)
    const row = (id) => page.locator('.cc-scene-row[data-object-id="' + id + '"]')
    const driver = () => row(blade.id).locator('.cc-row-relation')
    await driver().filter({ hasText: '左手' }).click()
    await click('摄影表')
    const focus = page.getByLabel('编辑范围', { exact: true })
    assert.match(await focus.innerText(), /当前分镜/)
    const select = async (name, v) => {
      await page.getByLabel(name, { exact: true }).first().click()
      await page.locator('.cc-darkroom-select-option[data-value="' + v + '"]').click()
    }
    const lane = page.locator('.cc-dope-lane[data-channel-key$="|bone_links"]').first()
    const key = (f) => lane.locator('[data-key-id$="@' + f + '"]')
    await key(24).waitFor()
    assert.match(await key(24).getAttribute('title'), /左手/)
    assert.match(await key(0).getAttribute('title'), /右手/)
    assert.match(await key(48).getAttribute('title'), /松开/)
    assert.match(await markers.first().getAttribute('title'), /只移动取景标记/)
    await pictures('02-relations')
    await key(0).click()
    await key(24).click({ modifiers: ['Shift'] })
    await key(24).click({ button: 'right' })
    await page.getByRole('menuitem', { name: /删除选中的 2 枚键/ }).waitFor()
    await page.getByRole('menuitem', { name: /跳转到关系键 · 第 24 帧/ }).click()
    await driver().filter({ hasText: '左手' }).waitFor()
    await key(24).click()
    await key(24).click({ button: 'right' })
    await page.getByRole('menuitem', { name: /删除关系键/ }).click()
    await driver().filter({ hasText: '右手' }).waitFor()
    await waitSaved()
    await page.locator('.cc-scene-editor').focus()
    await page.keyboard.press('Control+z')
    await driver().filter({ hasText: '左手' }).waitFor()
    await waitSaved()
    await select('编辑范围', 'interval')
    await select('编辑范围', 'shot')
    const lamp = raw.scene.objects.find((o) => o.light)
    const getWorld = async () =>
      page.evaluate(async (id) => {
        const { readScene } = await import('/src/creative-scene/api.ts')
        const { atMarker } = await import('/src/shootdemo/data.ts')
        const d = await readScene(id)
        return d.scene.timeline.markers.map((m) =>
          atMarker(d, m.id).position(d.scene.objects.find((o) => o.light).id),
        )
      }, raw.id)
    const start = await getWorld()
    const editor = page.locator('.cc-scene-editor')
    await row(lamp.id).locator('.cc-scene-row-name').click()
    await row(blade.bone_links[0].actor_id)
      .locator('.cc-scene-row-name')
      .click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] })
    await editor.focus()
    await page.keyboard.press('Control+p')
    await page.getByRole('menuitem', { name: '骨骼父级…', exact: true }).click()
    await page.getByLabel('目标骨骼', { exact: true }).first().click()
    await page.getByRole('searchbox', { name: '搜索选项' }).fill('头部')
    await page.locator('.cc-darkroom-select-option[data-value=head]').click()
    await click('应用关系')
    await waitSaved()
    await page.locator('.cc-relations summary').filter({ hasText: '骨骼空间偏移' }).click()
    const offset = page
      .locator('.cc-relations')
      .getByRole('group', { name: '位置 (cm)' })
      .locator('input')
      .first()
    await offset.fill(String(Number(await offset.inputValue()) + 100))
    await offset.press('Enter')
    await waitSaved()
    const moved = await getWorld()
    assert.deepEqual([moved[0], moved[2]], [start[0], start[2]])
    assert.ok(Math.abs(Math.hypot(...moved[1].map((v, i) => v - start[1][i])) - 1) < 0.003)
    await editor.focus()
    await page.keyboard.press('Control+z')
    await waitSaved()
    const undo = await getWorld()
    assert.ok(undo.every((v, i) => v.every((x, j) => Math.abs(x - start[i][j]) < 1e-5)))
    await page.keyboard.press('Control+Shift+z')
    await waitSaved()
    assert.deepEqual(await getWorld(), moved)
    await editor.focus()
    await page.keyboard.press('Control+z')
    await waitSaved()
    await page.keyboard.press('Control+z')
    await waitSaved()
    console.log('E2 · 主光挂头骨，第二镜移动一米，撤销和重做，其他镜不受影响')
    const cam = raw.scene.timeline.markers[1].camera_object_id
    const getCamera = async (id) =>
      page.evaluate(async (id) => {
        const { fetchCanvas } = await import('/src/shootexpo/data.ts')
        const { readScene } = await import('/src/creative-scene/api.ts')
        const { atMarker } = await import('/src/shootdemo/data.ts')
        const c = await fetchCanvas(location.hash.split('/')[3])
        const d = await readScene(c.nodes.find((n) => n.metadata.type_key === 'core.scene').data.document_id)
        const f = atMarker(d, d.scene.timeline.markers[1].id)
        return {
          world: f.position(id),
          local: f.camera.transform.position,
          parent: f.camera.parent_id,
          problem: f.problem,
        }
      }, id)
    const before = await getCamera(cam)
    await row(cam).locator('.cc-scene-row-name').click()
    if (!(await page.getByLabel('物件父级', { exact: true }).count()))
      await page.locator('.cc-relations summary,.cc-relations .rel-toggle').first().click()
    await select('物件父级', lamp.id)
    await waitSaved()
    const after = await getCamera(cam)
    assert.equal(after.parent, lamp.id)
    assert.ok(after.world.every((x, i) => Math.abs(x - before.world[i]) < 0.00001))
    assert.ok(Math.abs(after.world[1] - after.local[1]) > 1)
    assert.ok(!after.problem)
    console.log('D4/D9 · 分镜关系键可回看、删除和撤销。相机改挂灯后 Y 值', after.local[1], after.world[1])
    await page.reload()
    await picker()
    await page.locator('.v10-frames article button').nth(1).click()
    await page.locator('details.v10-details summary').click()
    const text = await page.locator('.v10-details').innerText()
    assert.ok(text.includes(after.world.map((x) => Number(x.toFixed(2))).join('，')), text)
    await pictures('02-world')
    console.log('D4 · 重开后选片台的相机坐标与世界矩阵吻合')
  },
  async planMenu() {
    await page.goto(entry)
    await click('V13 · 项目')
    await page.getByPlaceholder('新项目名称').fill('近卫阿米娅 · 漫展场照')
    await click('新建空白画布')
    await page.locator('.ex-intro h1').filter({ hasText: '近卫阿米娅 · 漫展场照' }).waitFor()
    await click('讨论创意', '填入持剑示例', 'CG 半合成')
    await page.locator('.sd-places button').filter({ hasText: '立柱长廊' }).click()
    await page.getByLabel('现场限制').fill('20 分钟，一名助手，灯架不落地。实物道具剑，后期只加剑光。')
    assert.match(await page.getByLabel('拍摄想法').inputValue(), /近卫阿米娅/)
    await page.screenshot({ path: qa + '/plan-brief.jpg', animations: 'disabled', quality: 94 })
    await click('关闭', '收起委托')
    const pane = page.locator('.react-flow__pane')
    const position = { x: 420, y: 310 }
    const menuItem = (name) => page.getByRole('menuitem', { name, exact: true })
    await pane.click({ button: 'right', position })
    await page.getByRole('menu', { name: '画布右键菜单' }).waitFor()
    assert.equal(await menuItem('拍摄策划').count(), 1)
    await menuItem('拍摄策划').hover()
    await page.screenshot({ path: qa + '/plan-menu.jpg', animations: 'disabled', quality: 94 })
    await menuItem('拍摄策划').click()
    const card = page.locator('.react-flow__node .v8-card')
    await card.getByText('双击编排分镜').waitFor()
    await page.locator('.cc-selection-tools button:enabled').filter({ hasText: '查看策划' }).waitFor()
    const empty = await planState()
    assert.equal(empty.plan.shots.length, 0)
    await card.dblclick()
    await btn('添加第一镜').waitFor()
    await pictures('plan-empty')
    await click('添加第一镜', '编辑镜头名')
    await page.getByLabel('镜头名', { exact: true }).fill('人群中的停步')
    await click('完成镜头名', '画布')
    await btn('V13 · 项目').waitFor()
    await page.reload()
    await card.getByText(/1 镜/).waitFor()
    await card.click({ button: 'right' })
    await menuItem('打开拍摄策划').click()
    await page.getByText('人群中的停步', { exact: true }).first().waitFor()
    const saved = await planState()
    assert.equal(saved.id, empty.id)
    assert.deepEqual(saved.plan.shots.map((s) => s.name), ['人群中的停步'])
    await click('画布')
    await pane.dblclick({ position: { x: 240, y: 178 } })
    await menuItem('拍摄策划').click()
    await card.nth(1).waitFor()
    const ready = page.locator('.cc-selection-tools button:enabled').filter({ hasText: '查看策划' })
    await ready.waitFor()
    const blank = { x: 188, y: 102 }
    await pane.click({ button: 'right', position: blank })
    await menuItem('撤销').click()
    await card.nth(1).waitFor({ state: 'detached' })
    await pane.click({ button: 'right', position: blank })
    await menuItem('重做').click()
    await card.nth(1).waitFor()
    await click('新建节点')
    await menuItem('拍摄策划').waitFor()
    await page.keyboard.press('Escape')
    console.log('画布右键、双击和加号菜单，手动加镜、保存、刷新、右键重开、撤销与重做')
    await page.getByRole('link', { name: '分镜预演', exact: true }).last().click()
    await desk()
    await click('加入画布', '创建并查看')
    await picker()
    await click('收录到策划')
    const dialog = page.getByRole('dialog', { name: '收录到策划' })
    const dest = dialog.getByLabel('拍摄策划')
    const title = '拍摄策划 · 近卫阿米娅 · 漫展场照'
    assert.deepEqual((await dest.locator('option').allTextContents()).sort(), [title, title + ' 2', '新建拍摄策划'].sort())
    await dest.selectOption({ label: title })
    const mode = dialog.getByLabel('写入方式')
    await mode.selectOption({ index: 1 })
    await page.screenshot({ path: qa + '/plan-adopt.jpg', animations: 'disabled', quality: 94 })
    await click('确认替换并打开')
    await btn('编辑分镜').waitFor()
    const updated = await page.evaluate(async (id) => (await import('/src/shootdemo/data.ts')).readPlan(id), saved.id)
    assert.equal(updated.plan.shots.length, 1)
    assert.equal(updated.plan.shots[0].id, saved.plan.shots[0].id)
    assert.equal(updated.plan.shots[0].name, '人群中的停步')
    assert.ok(updated.plan.shots[0].adopted && updated.plan.shots[0].scene)
    console.log('两份策划同名时追加序号，选片台正确写回指定分镜并保留手填名称和镜号')
  },
  async brief() {
    await project('双人无道具讨论')
    await page.getByRole('link', { name: '画布', exact: true }).first().click()
    await click('讨论创意')
    await page.getByLabel('拍摄想法').fill('两个朋友放学后重逢，拍三镜')
    await click('双人', '空手', '纯实拍')
    await page.locator('.sd-places button').filter({ hasText: '玻璃幕墙' }).click()
    await page.getByLabel('现场限制').fill('无灯架，最多后退 2 米')
    await pictures('03-brief-local')
    await click('存成画布卡')
    await btn('设计分镜').waitFor()
    const text = await page.evaluate(async () => {
      const { fetchCanvas, textOf } = await import('/src/shootexpo/data.ts')
      const c = await fetchCanvas(location.hash.split('/')[3])
      return c.nodes
        .filter((n) => n.metadata.type_key === 'core.text')
        .map((n) => textOf(n))
        .join('')
    })
    for (const v of ['玻璃幕墙', '无灯架', '空手', '双人', '重逢']) assert.ok(text.includes(v))
    assert.doesNotMatch(text, /持剑|拔剑|封面/)
    await page.reload()
    await click('设计分镜')
    await click('无影棚')
    assert.equal(await page.locator('.sd-places button').count(), 3)
    await page.locator('.sd-places button').nth(1).click()
    await click('CG 半合成', '只有握柄')
    await page.getByLabel('现场限制').fill('手中只有一根 28cm 替代杆')
    assert.deepEqual(
      await page
        .locator('.sd-volume')
        .evaluateAll((items) => items.map((el) => el.getBoundingClientRect().height)),
      [80, 80, 80],
    )
    await pictures('03-studio')
    await click('自定义', '空镜')
    await page.locator('.sd-places button').first().click()
    assert.equal(await btn('只有握柄').count(), 0)
    assert.equal(await page.getByLabel('拍摄想法').inputValue(), '')
    console.log('D8 · 双人空手可保存至画布，回读限制，切换棚体、实物和自定义空镜')
  },
  async lights() {
    await project('试灯 · 标记 24')
    await click('记录一镜', '用光')
    const azimuth = page.getByRole('slider', { name: /方位/ })
    await azimuth.evaluate((el) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '115')
      el.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click('记录一镜')
    assert.equal((await board(2)).shots[1].take.light.azimuth, 115)
    await click('整组加入画布', '创建并查看')
    await picker()
    await click('试灯')
    const frames = page.locator('.v10-frames article')
    assert.equal(await frames.count(), 2)
    await frames.nth(1).locator('button').click()
    await page.locator('details.v10-details summary').click()
    await frames.nth(1).locator('img').waitFor({ timeout: 36000 })
    const panel = page.locator('.v10-details .sd-light')
    const info = await panel.innerText()
    assert.match(info, /平行光/)
    assert.doesNotMatch(info, /cd\/m/)
    assert.match(info, /从画面右后方/)
    await pictures('04-lights')
    const toggle = page.getByRole('group', { name: '查看分镜' })
    await btn('结构', toggle).click()
    assert.match(await frames.nth(1).innerText(), /白模/)
    await btn('光影', toggle).click()
    await click('收录到策划', '整组 · 2 镜', '收录并打开策划')
    await btn('保存采用图').waitFor()
    const doc = await planState()
    const [first, second] = doc.plan.shots
    assert.equal(second.facts.frame, 24)
    assert.notDeepEqual(first.facts.lamps[0].axis, second.facts.lamps[0].axis)
    await page.locator('.sp-shot-cover').nth(1).click()
    await btn('光影', toggle).click()
    await page.locator('.sd-light svg').waitFor()
    await click('固定试灯图')
    await page.getByText(/试灯图已固定/).waitFor({ timeout: 30000 })
    assert.ok((await planState()).plan.shots[1].lit)
    await page.getByLabel('制作方式', { exact: true }).selectOption('CG 半合成')
    await page.getByText('合成目标', { exact: true }).first().waitFor()
    await page
      .getByText(/已保存 · v/)
      .first()
      .waitFor()
    await pictures('04-adopt-light')
    console.log('D5 · 第 24 帧方位 115°，方向、预演切换、收录和固定试灯图一致')
  },
  async field() {
    await project('交接 · 雾中来信')
    await click('记录一镜', '机位', '85', '记录一镜', '整组加入画布', '创建并查看')
    await picker()
    await click('收录到策划', '整组 · 2 镜', '收录并打开策划', '保存采用图')
    await page.getByText(/已固定结构预览/).waitFor({ timeout: 40000 })
    await page.locator('.sp-shot-cover img').first().waitFor()
    const id = (await planState()).id
    const url = await page.evaluate(async (id) => {
      const { readPlan, writePlan, newShot } = await import('/src/shootdemo/data.ts')
      const { emptyBoard } = await import('/src/shootdemo/board.ts')
      const { publish } = await import('/src/shootexpo/data.ts')
      const doc = await readPlan(id)
      const [a, b] = doc.plan.shots
      const picture = await fetch(document.querySelector('.sp-shot-cover img').src).then((r) => r.blob())
      const uploaded = await publish(
        new File([picture], 'composition.jpg', { type: 'image/jpeg' }),
        '构图参考',
      )
      const third = {
        ...newShot('风停后 · 上传'),
        still: uploaded,
        cue: '听到一，再慢慢回头。',
        framing: '右侧留三分之一，避开广告屏',
        method: 'CG 全合成',
        composite: '替换远处的塔',
        practical: '手持替身',
      }
      const pending = { ...newShot('待定 · 仅摄影师'), cue: '此稿尚在修改' }
      const plan = {
        ...doc.plan,
        prep: '助手确认手持灯，禁止落架\n核对甲片',
        board: { ...emptyBoard(), day: '2027-01-02', location: '展厅 B' },
        shots: [
          {
            ...a,
            name: '聚势',
            method: 'CG 半合成',
            time: '16:20',
            cue: '收下巴，握紧剑。',
            need: '单独拍一张空背景',
            light: '主光手持，不架灯',
            practical: '软质道具剑',
            composite: '剑刃延长',
          },
          { ...b, name: '回望', method: '纯实拍' },
          third,
          pending,
        ],
        order: [a.id, b.id, third.id, pending.id],
      }
      await writePlan(doc, plan)
      return location.href.split('?')[0] + '?field=' + id
    }, id)
    await page.goto(url)
    const sf = page.locator('.sf-host')
    await sf.waitFor()
    await sf.locator('.sf-photo img').waitFor()
    await click('标为已拍', '标记补拍')
    await sf.getByLabel('补拍原因').fill('手指挡住剑格，向外移两厘米')
    await sf
      .getByText(/已保存 · v/)
      .first()
      .waitFor()
    await pictures('05-field')
    await click('下一镜')
    assert.match(await sf.innerText(), /动作口令未填写/)
    await click('设为自由发挥', '现场提前')
    await sf
      .getByText(/已保存 · v/)
      .first()
      .waitFor()
    let saved = (await planState()).plan
    assert.deepEqual(
      saved.shots.map((s) => s.name),
      ['聚势', '回望', '风停后 · 上传', '待定 · 仅摄影师'],
    )
    assert.equal(saved.order[0], saved.shots[1].id)
    assert.equal(saved.board.location, '展厅 B')
    assert.ok(saved.shots[0].done && saved.shots[0].extra && saved.shots[0].reshoot.includes('剑格'))
    await page.reload()
    await sf.getByText('自由发挥', { exact: true }).first().waitFor()
    await click('下一镜')
    await page.setViewportSize({ width: 390, height: 844 })
    await page.locator('.sf-photo img').waitFor()
    await pictures('05-phone')
    assert.equal(await sf.locator('textarea').inputValue(), '手指挡住剑格，向外移两厘米')
    for (const w of [320, 375, 390, 430, 768, 1024, 1280]) {
      await page.setViewportSize({ width: w, height: 844 })
      assert.ok(
        await sf
          .locator('.sf-move button')
          .evaluateAll((els) => els.every((x) => x.scrollWidth <= x.clientWidth + 1)),
        '现场调整按钮 ' + w + ' px',
      )
      assert.deepEqual(
        await sf.evaluate((root) =>
          [...root.querySelectorAll('.sf-top,.sf-bar,.sf-scroll,.sf-info,.sf-work')]
            .filter((x) => x.scrollWidth > x.clientWidth + 2)
            .map((x) => x.className),
        ),
        [],
        w + ' px',
      )
    }
    await click('下一镜')
    assert.match(await sf.innerText(), /右侧留三分之一/)
    await click('查看大图')
    await page.keyboard.press('Escape')
    assert.equal(await sf.getAttribute('data-zoom'), 'false')
    const print = async (name) => {
      await page.waitForFunction(
        () => [...document.querySelectorAll('.sf-paper img')].filter((im) => im.naturalWidth).length === 3,
      )
      await page.emulateMedia({ media: 'print' })
      const text = await page.locator('body').innerText()
      await page.pdf({
        path: qa + '/' + name + '.pdf',
        format: 'A4',
        printBackground: true,
        preferCSSPageSize: true,
      })
      await page.emulateMedia({ media: null })
      return text
    }
    for (const term of [
      '交接 · 雾中来信',
      '2027-01-02',
      '已拍 · 需补拍',
      '手指挡住剑格',
      '另拍素材',
      '右侧留三分之一',
      '机高',
      '自由发挥',
    ])
      assert.ok((await sf.locator('.sf-paper').textContent()).includes(term), term)
    const crew = await print('05-field')
    assert.match(crew, /需补拍/)
    assert.match(crew, /待定 · 仅摄影师/)
    await page.setViewportSize({ width: 390, height: 844 })
    await click('给出镜者看')
    await pictures('05-actor')
    const text = await print('05-actor')
    inspectPDF('05-field', [
      '雾中来信',
      '手指挡住剑格',
      '待定 · 仅摄影师',
      '广告屏',
      '已拍 · 需补拍',
      '2027-01-02',
    ])
    inspectPDF(
      '05-actor',
      ['握紧剑', '慢慢回头', '自由发挥'],
      ['已拍', '拇指', '待定', '举灯', '合成', '机高', '剑格'],
    )
    for (const term of [
      '仅摄影师',
      '此稿尚在修改',
      '助手确认',
      '需补拍',
      '机高',
      '手指挡住剑格',
      '单独拍',
      'CG 全合成',
      '剑刃延长',
      '广告屏',
    ])
      assert.ok(!text.includes(term), term)
    assert.match(text, /握紧剑/)
    console.log('D6 · 两镜重排、上传、实物和 CG、拍摄状态和补拍原因持久化，320–1280 px 及两种 A4')
    await page.setViewportSize({ width: 1440, height: 940 })
  },
  async six() {
    const { fixtures, seedGroup } = await import('./shoot13-assignments.mjs')
    await project('六镜验收 · 分镜交接')
    await page.getByRole('link', { name: '画布', exact: true }).first().click()
    await btn('讨论创意').waitFor()
    const { before, facts, alternate, c } = await page.evaluate(seedGroup, fixtures())
    assert.equal(before.plan.shots.length, 6)
    assert.equal(facts[1].people.length, 2)
    assert.deepEqual(facts[1].props, [])
    assert.ok(facts[0].props.some((p) => p.includes('剑')))
    assert.equal(facts[2].lamps.length, 0)
    assert.ok(facts[4].props.every((p) => !p.includes('剑')))
    assert.equal(facts[4].props.length, 1)
    assert.ok(before.plan.shots[5].still && !before.plan.shots[5].scene)
    console.log(
      '六镜已创建',
      facts.map((f) => [f.mm, f.people.length, f.props.join(), f.lamps.length]),
    )
    await page.reload()
    await click('拍摄策划')
    const covers = page.locator('.sp-shot-cover')
    await covers.nth(5).locator('img').waitFor()
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll('.sp-shot-cover img')].filter((i) => i.naturalWidth > 0).length === 6,
    )
    await pictures('06-six')
    await covers.nth(2).click()
    const select = page.getByLabel('分镜来源', { exact: true })
    await select.selectOption(alternate)
    await page.locator('.v13-compare figure').last().locator('img').waitFor({ timeout: 36000 })
    await pictures('06-six-try')
    await click('保留原稿')
    assert.deepEqual((await planState()).plan.shots, before.plan.shots)
    await select.selectOption(alternate)
    const second = await page.context().newPage()
    try {
      await second.goto(entry + '#/creative/canvases/' + c)
      await btn('拍摄策划', second).waitFor({ timeout: 17000 })
      await second.evaluate(async (id) => {
        const { readPlan, writePlan } = await import('/src/shootdemo/data.ts')
        const d = await readPlan(id)
        await writePlan(d, { ...d.plan, prep: d.plan.prep + '\n备份存储卡' })
      }, before.id)
    } finally {
      await second.close()
    }
    await click('确认替换')
    await page.waitForFunction(
      async (id) =>
        (await (await import('/src/shootdemo/data.ts')).readPlan(id)).plan.shots[2].facts?.mm === 68,
      before.id,
    )
    const after = await planState()
    const same = (plan) => plan.shots.filter((_, i) => i !== 2)
    assert.deepEqual(same(after.plan), same(before.plan))
    assert.equal(after.plan.shots[2].cue, before.plan.shots[2].cue)
    assert.equal(after.plan.shots[2].framing, before.plan.shots[2].framing)
    assert.equal(after.plan.shots[2].id, before.plan.shots[2].id)
    assert.deepEqual(after.plan.order, before.plan.order)
    assert.deepEqual(after.plan.prep.split('\n'), ['整理服装', '备份存储卡'])
    await click('整组 · 6', '保存采用图')
    await page.getByText(/已固定结构预览/).waitFor({ timeout: 50000 })
    await click('现场单')
    await page.getByRole('button', { name: /第 05 镜/ }).click()
    await click('标为已拍', '标记补拍')
    await page.getByLabel('补拍原因').fill('拇指挡住追踪标记，换握法补拍')
    await page
      .getByText(/已保存 · v/)
      .first()
      .waitFor()
    await page.locator('.sf-photo img').waitFor()
    await pictures('06-six-field')
    const result = await planState()
    assert.deepEqual(
      result.plan.shots.flatMap((s, i) => (s.extra ? [i + 1] : [])),
      [5],
    )
    assert.deepEqual(
      result.plan.shots.map((s) => s.id),
      before.plan.shots.map((s) => s.id),
    )
    assert.equal(result.plan.shots[4].done, true)
    assert.equal(result.plan.shots[5].still, before.plan.shots[5].still)
    await page.waitForFunction(
      () => [...document.querySelectorAll('.sf-paper img')].filter((im) => im.naturalWidth).length === 6,
    )
    await page.emulateMedia({ media: 'print' })
    await page.pdf({ path: qa + '/06-six.pdf', format: 'A4', printBackground: true, preferCSSPageSize: true })
    await page.emulateMedia({ media: null })
    inspectPDF(
      '06-six',
      [
        '迎锋',
        '一起笑',
        '雨后',
        '蝶影',
        '握柄试拍',
        '夜廊',
        '68 mm',
        '备份存储卡',
        '拇指挡住追踪标记',
        '已拍 · 需补拍',
        '110 × 110 cm',
        '全画幅',
      ],
      ['\\n', '提前', '标为已拍'],
    )
    const fallback = await context.newPage()
    const failures = blocked
    try {
      dropAll = true
      await fallback.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined }))
      await fallback.goto(entry + '#/creative/canvases/' + c + '?field=' + before.id)
      await fallback.locator('.sf-photo img').waitFor()
      await fallback.waitForFunction(
        () => [...document.querySelectorAll('.sf-paper img')].filter((i) => i.naturalWidth > 0).length === 6,
      )
      await btn('下一镜', fallback).click()
      await btn('标为已拍', fallback).click()
      await fallback
        .getByText(/已保存 · v/)
        .first()
        .waitFor()
      assert.equal((await planState()).plan.shots[1].done, true)
      console.log('E9 · 无 GPU 和模型仍显示六镜，02 写入已拍', blocked - failures)
    } finally {
      await fallback.close()
      dropAll = false
    }
    console.log('03 单换 49→68 mm，保留其他 5 镜及并发清单，05 已拍且待补，原图与顺序均保持')
  },
  async retry() {
    for (const fault of ['canvas', 'scene', 'write']) {
      await project('断点重试 · ' + fault)
      await click('记录一镜', '机位', '85', '记录一镜', '整组加入画布')
      const count = cutCount
      cut = fault
      await click('创建并查看')
      await btn('继续写入').waitFor()
      assert.equal(cutCount, count + 1)
      await click('继续写入')
      await picker()
      assert.equal(await page.locator('.v10-frames article').count(), 2)
      const sizes = await page.evaluate(async () => {
        const { fetchCanvas } = await import('/src/shootexpo/data.ts')
        const { readScene } = await import('/src/creative-scene/api.ts')
        const c = await fetchCanvas(location.hash.split('/')[3])
        const scenes = c.nodes.filter((n) => n.metadata.type_key === 'core.scene')
        return Promise.all(
          scenes.map(async (n) => (await readScene(n.data.document_id)).scene.timeline.markers.length),
        )
      })
      assert.deepEqual(sizes, [2])
      console.log('E7 · 继续写入仅一份完整两镜场景', fault)
    }
  },
  async parallel() {
    await project('本机草稿 · 甲乙两页')
    await click('记录一镜')
    const count = async (n) =>
      page.waitForFunction(
        (n) =>
          JSON.parse(
            localStorage.getItem(
              Object.keys(localStorage).find(
                (k) => k.startsWith('v13.take.') && k.endsWith(location.hash.split('/')[3]),
              ),
            ) || 'null',
          )?.shots?.length === n,
        n,
      )
    await count(1)
    const another = await context.newPage()
    try {
      await another.goto(page.url())
      await another.locator('.gr-desk').waitFor({ timeout: 30000 })
      await btn('记录一镜', another).click()
      await count(2)
      await click('第 1 镜')
      await page.waitForTimeout(150)
      assert.equal((await board(2)).shots.length, 2)
      await click('机位', '85')
      await btn('本页副本 · 查看共享稿').waitFor()
      const their = (await board(2)).shots
      assert.equal(their.length, 2)
      assert.equal(their[0].take.lens.mm, 45)
      await page.reload()
      await desk()
      await click('本页副本 · 查看共享稿')
      await btn('回到本页副本').waitFor()
      await btn('第 2 镜').waitFor()
      await click('回到本页副本')
      await btn('本页副本 · 查看共享稿').waitFor()
      assert.equal(await btn('第 2 镜').count(), 0)
      const myState = await page.evaluate(() =>
        JSON.parse(
          sessionStorage.getItem(
            Object.keys(sessionStorage).find((k) => k.startsWith('v13.take.') && k.endsWith('.copy')),
          ),
        ),
      )
      assert.equal(myState.shots[0].take.lens.mm, 85)
      console.log('两页录镜 · 查看旧稿不回写，修改后保留 85 mm 副本与 45 mm 组照')
    } finally {
      await another.close()
    }
  },
  async receipts() {
    await project('保存回包 · 续写')
    await click('记录一镜', '机位', '85', '记录一镜', '整组加入画布', '创建并查看')
    await picker()
    await click('收录到策划', '整组 · 2 镜', '收录并打开策划')
    await btn('保存采用图').waitFor()
    const old = await planState()
    cut = 'plan'
    await click('保存采用图')
    await btn('重试保存').waitFor({ timeout: 40000 })
    assert.equal(cut, 'replay')
    const written = await planState()
    assert.ok(written.plan.shots.every((s) => s.clay))
    await click('重试保存')
    await page.getByText('已保存 · v' + written.revision, { exact: true }).waitFor()
    assert.equal(cut, '')
    assert.ok(operationKeys[0])
    assert.equal(operationKeys[0], operationKeys[1])
    assert.equal((await planState()).revision, written.revision)
    assert.equal(+written.revision, +old.revision + 1)
    console.log('E1 · 保存回执丢失，同一操作重放，修订只增加一次')
    await page.locator('.sp-shot-cover').first().click()
    await btn('光影', page.getByRole('group', { name: '查看分镜' })).click()
    const other = written.plan.shots[1]
    const source = page.getByLabel('分镜来源', { exact: true })
    await source.selectOption(other.scene + '@' + other.marker)
    const names = await page.locator('.v13-compare figcaption').allTextContents()
    assert.equal(names.filter((n) => n.includes('光影')).length, 2)
    await click('确认替换')
    await page.getByText(/已替换并固定光影图/).waitFor({ timeout: 48000 })
    const updated = await planState()
    assert.ok(updated.plan.shots[0].lit)
    assert.equal(updated.plan.shots[0].id, written.plan.shots[0].id)
    await click('现场单')
    const field = page.locator('.sf-host')
    await field.locator('.sf-photo img').waitFor()
    assert.equal(await btn('光影', field).getAttribute('aria-pressed'), 'true')
    await btn('结构', field).click()
    await click('给出镜者看')
    await field.locator('.sf-photo img').waitFor()
    await page.waitForFunction(() => {
      const shown = document.querySelector('.sf-photo img'),
        onPaper = document.querySelector('.sf-paper article img')
      if (!shown?.naturalWidth || !onPaper?.naturalWidth) return false
      const preview = (img) => {
        const surface = document.createElement('canvas')
        surface.width = 80
        surface.height = 100
        surface.getContext('2d').drawImage(img, 0, 0, 80, 100)
        return surface.toDataURL()
      }
      return preview(shown) === preview(onPaper)
    })
    await click('摄影师视图', '回到策划', '画布')
    console.log('D5 · 同模式对照，确认换版后固定光影，临时改结构交付时屏显和纸面相同')
    const counts = () =>
      page.evaluate(async () => {
        const { fetchCanvas } = await import('/src/shootexpo/data.ts')
        const c = await fetchCanvas(location.hash.split('/')[3].split('?')[0])
        return c.nodes
          .filter((n) => n.metadata.type_key === 'core.image')
          .map((n) => n.id)
          .sort()
      })
    assert.deepEqual(await counts(), [])
    await picker()
    await click('AI 渲染')
    await page.getByLabel('提示词', { exact: true }).fill('仅验证来源，禁止执行')
    // The disposable API has no model keys. Only advertise the needed aspect;
    // all media uploads, canvas edits, prompts and receipt writes go to Postgres.
    await page.route('**/api/v1/creative/generation/catalog', (r) =>
      r.fulfill({
        json: {
          models: [
            { key: 'gpt-image-2', kind: 'image', parameters: [{ key: 'aspect_ratio', options: ['4:5'] }] },
          ],
        },
      }),
    )
    cut = 'proof'
    await click('固定画面并核对')
    await page.getByText(/请用相同输入重试固定/).waitFor({ timeout: 40000 })
    const first = await counts()
    assert.equal(first.length, 3)
    await click('固定画面并核对')
    await btn('确认付费渲染 1 张').waitFor()
    await page.waitForFunction(() =>
      Array.from(document.querySelectorAll('button')).some(
        (b) => b.textContent.includes('确认付费渲染') && !b.disabled,
      ),
    )
    assert.deepEqual(await counts(), first)
    assert.equal(await page.locator('.v10-render select[aria-label=渲染记录] option').count(), 1)
    await pictures('06-proof-retry')
    await page.unroute('**/api/v1/creative/generation/catalog')
    console.log('E7 · 固定任务最后一步 503，重试沿用 3 节点及同一对结构和光影图；没有派发生图')
  },
}
try {
  const only = process.argv.slice(2)
  const all = ['resources', ...Object.keys(checks).filter((key) => key !== 'resources')]
  for (const name of only.length ? only : all) {
    console.log('开始检查', name)
    await checks[name]()
    assert.deepEqual(errors, [])
  }
  console.log('V13 通过 · 没有调用付费服务')
} catch (e) {
  console.error(e.message, errors, (await page.locator('body').innerText()).slice(-940))
  await pictures('failed')
  throw e
} finally {
  await browser.close()
}
