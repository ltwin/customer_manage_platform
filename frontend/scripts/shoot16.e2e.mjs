// Only launched by docs/prototypes/creative-workspace/v16/verify.mjs.
// Same app, disposable authenticated API and local provider fixtures.
import assert from 'node:assert/strict'
import { compose } from './shot-series.mjs'
import { fixture, trial } from './shoot14-fixtures.mjs'
import { chromium } from 'playwright'
import { writeFileSync } from 'node:fs'

const qa = process.env.SHOOT_PREVIEWS
assert.ok(qa && (await fetch('http://127.0.0.1:18816/healthz')).ok, '请通过 V16 verify.mjs 运行')
const origin = 'http://127.0.0.1:8796',
  entry = origin + '/v16.html'
const browser = await chromium.launch(
  process.env.SHOOT_METAL === '1'
    ? { channel: 'chrome', args: ['--use-angle=metal'] }
    : { args: ['--enable-unsafe-swiftshader'] },
)
const context = await browser.newContext({ viewport: { width: 1440, height: 940 } })
const page = await context.newPage()
page.setDefaultTimeout(16000)
const errors = []
let executions = 0
let delayDraft
let loseReceipt = false,
  holdLookup = false,
  lookupCount = 0
page.on('pageerror', (e) => errors.push(e.message))
page.on('response', (r) => {
  if (r.status() >= 400 && !r.url().includes('agent-connections') && !r.url().includes('refresh'))
    console.log(r.status(), new URL(r.url()).pathname)
})
await page.addInitScript(() => localStorage.setItem('creative-scene:first-run-seen', '1'))
await context.route('**/api/**', async (r) => {
  const u = new URL(r.request().url())
  if (!u.pathname.startsWith('/api/')) return r.continue()
  if (u.origin !== origin) {
    errors.push('禁止外部调用 ' + u.pathname)
    return r.abort()
  }
  if (r.request().method() === 'POST' && /\/executions$/.test(u.pathname)) executions++
  u.port = '18816'
  if (delayDraft && u.pathname.endsWith('/commands')) await delayDraft(r.request())
  if (loseReceipt && r.request().method() === 'POST' && u.pathname.endsWith('/executions')) {
    loseReceipt = false
    const accepted = await r.fetch({ url: u.href, maxRetries: 0, maxRedirects: 0 })
    if (!accepted.ok()) errors.push('临时库未接单 ' + accepted.status())
    await accepted.dispose()
    return r.abort('connectionreset')
  }
  if (r.request().method() === 'GET' && u.pathname.includes('/operations/')) {
    lookupCount++
    if (holdLookup) return r.abort('internetdisconnected')
  }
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
  await click('V16 · 项目')
  await page.getByPlaceholder('新项目名称').fill(title)
  await click('新建空白画布')
  await page.getByText(title, { exact: true }).first().waitFor()
  await btn('试拍近卫阿米娅').or(btn('近卫阿米娅 · 漫展场照')).first().waitFor()
}
async function begin(note = '') {
  await project('验证 · ' + (note || '角色'))
  if (await btn('试拍近卫阿米娅').isVisible()) await click('试拍近卫阿米娅')
  else await click('近卫阿米娅 · 漫展场照')
  if (note) await field('本次补充要求').fill(note)
  await click('确认造型与创意', '发送')
  if (await btn('同意并发送').isVisible({ timeout: 1200 })) await click('同意并发送')
  else {
    const x = await Promise.race([
      btn('同意并发送')
        .waitFor()
        .then(() => true),
      page
        .locator('.sg-card,.sg-offer')
        .first()
        .waitFor()
        .then(() => false),
    ])
    if (x) await click('同意并发送')
  }
}
const card = page.getByLabel('模型选项', { exact: true }).first()
const read = async () =>
  page.evaluate(async () => {
    const { fetchCanvas } = await import('/src/shootexpo/data.ts')
    return fetchCanvas(location.hash.split('/')[3].split('?')[0])
  })
async function fixtureImage() {
  const data = await page.evaluate(async () => {
    const img = new Image()
    img.src = '/src/shootstudio/sample.svg'
    await img.decode()
    const c = document.createElement('canvas')
    c.width = img.naturalWidth
    c.height = img.naturalHeight
    c.getContext('2d').drawImage(img, 0, 0)
    return c.toDataURL('image/png').split(',')[1]
  })
  writeFileSync(process.env.SHOOT_FAKE_OUTPUT, Buffer.from(data, 'base64'))
}
async function quote(t) {
  await card.locator('.sg-foot strong').filter({ hasText: t }).waitFor()
}
async function stage() {
  return page.evaluate(async () => {
    const { fetchCanvas, add } = await import('/src/shootexpo/data.ts')
    const { readScene } = await import('/src/creative-scene/api.ts')
    const canvas = await fetchCanvas(location.hash.split('/')[3].split('?')[0])
    if (
      !canvas.project_name.startsWith('验证 · ') ||
      canvas.nodes.some((n) => n.metadata.type_key === 'core.scene')
    )
      throw Error('仅在验证项目建景')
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

async function renderDraft(manual = false) {
  await checks.reuse()
  const blank = await stage()
  const role = (await read()).nodes.find((n) => n.metadata.type_key === 'core.character')
  const design = fixture()
  design.cast = design.cast.slice(0, 1)
  design.shots = design.shots.slice(0, 1)
  design.shots[0].actors = design.shots[0].actors.slice(0, 1)
  design.shots[0].light = trial('现场灯', 12).light
  const doc = await edit(
    blank,
    compose({
      design,
      target: blank.scene,
      studio: true,
      bindings: [{ id: 'a', node_id: role.id, revision_id: role.data.content_revision_id }],
    }).operations,
  )
  await page.reload()
  await click('选片台 · 1 镜', 'AI 渲染')
  await page.locator('.v10-compare img').nth(2).waitFor({ timeout: 44000 })
  if (manual) {
    await field('提示词').fill('手写分镜稿，按白模和灯光，图三只参考衣装。')
    await click('固定画面并核对')
  } else {
    await click('请助手准备渲染', '发送')
    await btn('同意并发送').or(btn('固定预演图')).first().waitFor()
    if (await btn('同意并发送').isVisible()) await click('同意并发送')
    await btn('固定预演图').waitFor()
    const fresh = await read()
    assert.equal(fresh.nodes.filter((n) => n.data.config.shoot_frame).length, 1)
    assert.equal(fresh.nodes.filter((n) => n.metadata.type_key === 'core.text').length, 0)
    await click('固定预演图')
  }
  await btn('生成分镜').waitFor({ timeout: 55000 })
  await page.waitForFunction(() =>
    Array.from(document.querySelectorAll('button')).some(
      (b) => b.textContent === '生成分镜' && !b.disabled,
    ),
  )
  await snap(manual ? 'written16' : 'render16')
  const freshAfter = await read()
  const n = freshAfter.nodes.find((n) => n.prompt?.references.length === 3)
  assert.ok(n)
  const p = await page.evaluate(
    async (id) =>
      (await import('/src/shootdirector/data.ts')).readProof(location.hash.split('/')[3].split('?')[0], id),
    n.id,
  )
  assert.equal(p.wardrobe.character, role.data.content_revision_id)
  assert.equal(p.wardrobe.angle, 'turnaround')
  assert.equal(p.lighting.world_trace.state, 'ready_full')
  assert.equal(p.aspect, '3:2')
  assert.deepEqual(
    n.prompt.references.map((r) => r.content_revision_id),
    [p.clay, p.lit, p.reference],
  )
  const [clay, lit] = [p.clay, p.lit].map((id) =>
    freshAfter.nodes.find((t) => t.data.content_revision_id === id),
  )
  assert.equal(clay.metadata.y, lit.metadata.y)
  assert.equal(n.metadata.y, clay.metadata.y)
  assert.ok(
    clay.metadata.x + clay.metadata.width < lit.metadata.x &&
      lit.metadata.x + lit.metadata.width < n.metadata.x,
  )
  assert.equal(p.revision, doc.revision)
  assert.equal(p.marker, doc.scene.timeline.markers[0].id)
  return { n, doc, p }
}
const checks = {
  async render() {
    const start = executions
    const { n, p } = await renderDraft()
    assert.equal(executions, start)
    await page.reload()
    await quote('0.04')
    assert.ok(await field('画幅', card).isDisabled())
    const options = await field('生成模型', card)
      .locator('option')
      .evaluateAll((xs) => xs.map((x) => x.value))
    assert.deepEqual(options, ['gpt-image-2', 'gpt-image-2.5-sunburst'])
    await field('生成模型', card).selectOption('gpt-image-2.5-sunburst')
    await field('分辨率', card).selectOption('4K')
    await quote('0.16')
    assert.equal(await field('画幅', card).inputValue(), '3:2')
    await click('生成分镜')
    await btn('对照与收录').waitFor({ timeout: 46000 })
    assert.equal(executions, start + 1)
    await click('对照与收录')
    await page.waitForFunction(() =>
      Array.from(document.querySelectorAll('button')).some(
        (b) => b.textContent.includes('采纳并打开策划') && !b.disabled,
      ),
    )
    await snap('compare16')
    await click('采纳并打开策划')
    await btn('采纳并打开策划').waitFor({ state: 'hidden' })
    await snap('collected16')
    const plan = await page.evaluate(async () => {
      const { fetchCanvas } = await import('/src/shootexpo/data.ts')
      const { readPlan, planType } = await import('/src/shootdemo/data.ts')
      const c = await fetchCanvas(location.hash.split('/')[3].split('?')[0])
      const plan = c.nodes.find((node) => node.metadata.type_key === planType)
      return (await readPlan(plan.data.document_id)).plan
    })
    const image = (await read()).nodes.find((node) => node.id === n.id)
    assert.equal(image.prompt.model_key, 'gpt-image-2.5-sunburst')
    assert.equal(plan.shots.length, 1)
    assert.equal(plan.shots[0].still, image.data.content_revision_id)
    assert.deepEqual([plan.shots[0].clay, plan.shots[0].lit], [p.clay, p.lit])
    await click('画布')
    await btn('概要与准备').waitFor({ state: 'hidden' })
    assert.equal(
      await page.locator('.v10-render:visible').count(),
      0,
      '回到画布不应再次打开已经采纳的渲染记录',
    )
    await btn('已收录 · 查看策划').waitFor()
    await click('对照原镜')
    await btn('已收录 · 打开策划').waitFor()
    await click('已收录 · 打开策划')
    await btn('概要与准备').waitFor()
    await click('画布')
    await btn('已收录 · 查看策划').click()
    await btn('概要与准备').waitFor()
    const after = await read()
    assert.equal(after.nodes.filter((node) => node.metadata.type_key === 'photo.shoot_plan').length, 1)
    assert.equal(executions, start + 1)
  },
  async changed() {
    const start = executions
    const { n, doc } = await renderDraft(true)
    const updated = await edit(
      doc,
      compose({
        studio: true,
        target: doc.scene,
        design: { from: doc.scene.timeline.markers[0].id, shots: [trial('新版', 28)] },
      }).operations,
    )
    assert.notEqual(updated.revision, doc.revision)
    await click('生成分镜')
    await page
      .getByText(/原分镜已更新/)
      .first()
      .waitFor()
    const status = await page.evaluate(async (id) => {
      const { fetchCanvas } = await import('/src/shootexpo/data.ts')
      const { currentAccount, read } = await import('/src/creative-canvas/editor/api.ts')
      const { estimate } = await import('/src/shootgeneration/useDraft.ts')
      const c = await fetchCanvas(location.hash.split('/')[3].split('?')[0])
      const n = c.nodes.find((n) => n.id === id)
      const m = (await read('/generation/catalog')).models.find((m) => m.key === n.prompt.model_key)
      try {
        await estimate(currentAccount(), c, n, m)
        return 200
      } catch (e) {
        return e.status
      }
    }, n.id)
    assert.ok(status === 409 || status === 422, '应由服务端拦下旧稿，实际 ' + status)
    assert.equal(executions, start)
  },
  async whileGenerating() {
    await begin('生成期间继续整理画布')
    await quote('0.32')
    await fixtureImage()
    const start = executions
    const reviews = []
    const capture = (r) => {
      const body = r.postData()
      if (body?.includes('请核对第一张生成结果')) reviews.push(body)
    }
    page.on('request', capture)
    const accepted = page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().endsWith('/executions'),
    )
    await click('生成三视图并建卡')
    assert.ok((await accepted).ok())
    const draft = '下一版试试侧逆光，保留本次成图。'
    const note = await page.evaluate(async (text) => {
      const { add, fetchCanvas } = await import('/src/shootexpo/data.ts')
      const { post } = await import('/src/shootdemo/data.ts')
      const { graphReadSet } = await import('/src/creative-canvas/editor/graph.ts')
      const { promptFromNode } = await import('/src/creative-canvas/editor/generation.ts')
      const c = await fetchCanvas(location.hash.split('/')[3].split('?')[0])
      const n = c.nodes[0]
      if (!c.project_name.startsWith('验证 · ') || !n.status.active_execution_id)
        throw Error('未观察到验证任务')
      const path = '/canvases/' + c.id + '/commands'
      await post(path, { ...promptFromNode(c, n), text, read_set: graphReadSet(c) })
      const next = await fetchCanvas(c.id)
      await post(path, {
        type: 'batch',
        expected_topology_revision: next.topology_revision,
        read_set: graphReadSet(next),
        actions: [{ type: 'move_node', node_id: n.id, x: n.metadata.x + 30, y: n.metadata.y + 45 }],
      })
      const [other] = await add(await fetchCanvas(c.id), [
        { type: 'core.text', title: '现场', text: '先去北门' },
      ])
      return other.id
    }, draft)
    const other = page.locator('.react-flow__node[data-id="' + note + '"]')
    await other.click()
    await other.locator('.is-selected').waitFor()
    const ready = page.getByText('已建立画布角色卡', { exact: true }).first()
    await ready
      .or(page.getByText(/画布已换版|原委托已恢复/))
      .first()
      .waitFor({ timeout: 42000 })
    assert.ok(await ready.isVisible(), '生成后应自动核对并建卡')
    await page.locator('.sr-written').first().waitFor()
    const { nodes } = await read()
    page.off('request', capture)
    const output = nodes.find((n) => n.metadata.type_key === 'core.image')
    const otherNode = nodes.find((n) => n.id === note)
    assert.equal(output.prompt.text, draft)
    assert.equal(otherNode.content.payload.body, '先去北门')
    assert.equal(reviews.length, 1)
    assert.ok(reviews[0].includes(output.data.content_revision_id))
    assert.ok(!reviews[0].includes(otherNode.data.content_revision_id), '自动核对不应附上顺手选中的节点')
    const roles = nodes.filter((n) => n.metadata.type_key === 'core.character')
    assert.equal(roles.length, 1)
    assert.equal(
      roles[0].content.payload.character.views[0].content_revision_id,
      output.data.content_revision_id,
    )
    assert.equal(executions, start + 1)
  },
  async flow() {
    await begin()
    await quote('0.32')
    await fixtureImage()
    const base = executions
    await btn('生成三视图并建卡', card).dblclick()
    await page.getByLabel('三视图核对结果', { exact: true }).first().waitFor({ timeout: 38000 })
    await page.getByText('已建立画布角色卡', { exact: true }).first().waitFor()
    await page.locator('.sr-written').first().waitFor()
    await snap('flow16')
    const c = await read()
    assert.equal(executions, base + 1)
    assert.equal(c.nodes.filter((n) => n.metadata.type_key === 'core.character').length, 1)
    const role = c.nodes.find((n) => n.metadata.type_key === 'core.character')
    const pic = c.nodes.find((n) => n.metadata.type_key === 'core.image')
    assert.equal(role.content.payload.character.views[0].view, 'turnaround')
    assert.equal(role.content.payload.character.views[0].content_revision_id, pic.data.content_revision_id)
    assert.equal(role.content.payload.character.views[0].provenance, 'generated')
    await page.reload()
    await page.locator('.sr-written').first().waitFor()
    assert.equal(executions, base + 1)
    assert.equal((await read()).nodes.length, 3)
  },
  async correction() {
    await begin('手动更正')
    await quote('0.32')
    const base = executions
    await click('造型资料')
    await field('角色名').fill('巡林人')
    await field('服装版本').fill('冬季披肩')
    await field('外貌与衣装').fill('棕色长发，暗绿披肩。')
    await click('更新草稿')
    await page
      .locator('.sg-preview')
      .getByText(/暗绿披肩/)
      .waitFor()
    await quote('0.32')
    await page.reload()
    await quote('0.32')
    await click('造型资料')
    assert.equal(await field('角色名').inputValue(), '巡林人')
    assert.equal(await field('服装版本').inputValue(), '冬季披肩')
    assert.equal(await field('外貌与衣装').inputValue(), '棕色长发，暗绿披肩。')
    await click('更新草稿')
    await fixtureImage()
    await btn('生成三视图并建卡', card).click()
    await page.getByText('已建立画布角色卡', { exact: true }).first().waitFor({ timeout: 46000 })
    await page.locator('.sr-written').first().waitFor()
    const c = await read()
    assert.equal(executions, base + 1)
    const roles = c.nodes.filter((n) => n.metadata.type_key === 'core.character')
    assert.equal(roles.length, 1)
    assert.equal(roles[0].content.payload.character.name, '巡林人')
    assert.equal(roles[0].content.payload.character.variant, '冬季披肩')
    assert.equal(c.nodes.filter((n) => n.metadata.type_key === 'core.text').length, 1)
  },
  async lost() {
    await begin('断线回执')
    await quote('0.32')
    await fixtureImage()
    const base = executions
    await page.getByLabel('建卡后继续聊拍法').uncheck()
    await page.getByLabel('生成后交助手看图核对').uncheck()
    loseReceipt = true
    holdLookup = true
    await btn('生成后我来核对', card).click()
    await page.locator('.sg-result img').first().waitFor({ timeout: 41000 })
    assert.equal(loseReceipt, false)
    assert.equal(executions, base + 1)
    const before = lookupCount
    holdLookup = false
    await page.reload()
    await btn('我已核对，用这张建卡').waitFor({ timeout: 35000 })
    assert.ok(lookupCount > before, '刷新后只读取原操作回执')
    await click('我已核对，用这张建卡')
    await page.locator('.sg-card').filter({ hasText: '已有画布角色卡' }).first().waitFor()
    assert.equal(executions, base + 1)
    assert.equal((await read()).nodes.length, 2)
  },
  async manual() {
    await begin('摄影师核对')
    await quote('0.32')
    const base = executions
    await fixtureImage()
    await page.getByLabel('生成后交助手看图核对').uncheck()
    await page.getByLabel('建卡后继续聊拍法').uncheck()
    await btn('生成后我来核对', card).click()
    await btn('V16 · 项目').waitFor()
    await page.getByLabel('生成记录').first().waitFor()
    await page.reload()
    await btn('我已核对，用这张建卡').waitFor({ timeout: 45000 })
    assert.equal((await read()).nodes.length, 1)
    await click('我已核对，用这张建卡')
    await page.locator('.sg-card').filter({ hasText: '已有画布角色卡' }).first().waitFor()
    const c = await read()
    assert.equal(c.nodes.length, 2)
    assert.equal(executions, base + 1)
    assert.equal(await page.getByLabel('三视图核对结果').count(), 0)
  },
  async reuse() {
    await begin('现有资料')
    await quote('0.32')
    const base = executions
    await fixtureImage()
    await page.getByLabel('建卡后继续聊拍法').uncheck()
    await click('用已有图片')
    await page.locator('.sg-file input').setInputFiles(process.env.SHOOT_FAKE_OUTPUT)
    await btn('用这张图建卡').click()
    await page.locator('.sg-card').filter({ hasText: '已有画布角色卡' }).first().waitFor()
    const c = await read()
    const role = c.nodes.find((n) => n.metadata.type_key === 'core.character').content.payload.character
    assert.equal(role.appearance, '棕色长发，深色外套。')
    assert.equal(role.views[0].provenance, 'unknown')
    assert.equal(executions, base)
  },
  async single() {
    const base = executions
    await begin('单张立绘')
    await quote('0.32')
    await fixtureImage()
    await page.getByLabel('建卡后继续聊拍法').uncheck()
    await click('用已有图片')
    await field('图片视角').selectOption('front')
    await page.locator('.sg-file input').setInputFiles(process.env.SHOOT_FAKE_OUTPUT)
    await click('用这张图建卡')
    await page.locator('.sg-card').filter({ hasText: '已有画布角色卡' }).first().waitFor()
    const c = await read()
    const role = c.nodes.find((n) => n.metadata.type_key === 'core.character').content.payload.character
    assert.equal(role.views[0].view, 'front')
    assert.equal(executions, base)
  },
  async reject() {
    await begin('任务失败')
    await quote('0.32')
    const base = executions
    await card.getByText('提示词与更多参数').click()
    await field('生成提示词', card).fill('失败验证')
    await page.locator('.sg-preview').getByText('失败验证').waitFor()
    await quote('0.32')
    await btn('生成三视图并建卡', card).click()
    await btn('修改方案').waitFor({ timeout: 45000 })
    await click('修改方案')
    await quote('0.32')
    assert.equal(await field('生成提示词', card).inputValue(), '失败验证')
    await btn('生成三视图并建卡', card).click()
    await btn('确认本次生成').waitFor()
    assert.equal(executions, base + 1)
    assert.equal((await read()).nodes.length, 1)
  },
  async conflict() {
    const start = executions
    await begin('草稿冲突')
    await quote('0.32')
    await card.getByText('提示词与更多参数').click()
    const mine = '摄影师手改的服装说明。'
    const other = '画布里刚保存的新版。'
    const paused = Promise.withResolvers()
    const release = Promise.withResolvers()
    delayDraft = async (request) => {
      if (request.method() === 'POST' && request.postDataJSON()?.payload?.text === mine) {
        paused.resolve()
        await release.promise
      }
    }
    try {
      await field('生成提示词', card).fill(mine)
      let timer
      try {
        await Promise.race([
          paused.promise,
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(Error('未观察到自动保存')), 12000)
          }),
        ])
      } finally {
        clearTimeout(timer)
      }
      await page.evaluate(async (text) => {
        const { fetchCanvas } = await import('/src/shootexpo/data.ts')
        const { post } = await import('/src/shootdemo/data.ts')
        const { promptFromNode } = await import('/src/creative-canvas/editor/generation.ts')
        const { graphReadSet } = await import('/src/creative-canvas/editor/graph.ts')
        const c = await fetchCanvas(location.hash.split('/')[3].split('?')[0])
        if (!c.project_name.startsWith('验证 · ') || c.nodes.length !== 1) throw Error('只在隔离库操作')
        await post('/canvases/' + c.id + '/commands', {
          ...promptFromNode(c, c.nodes[0]),
          text,
          read_set: graphReadSet(c),
        })
      }, other)
    } finally {
      release.resolve()
      delayDraft = undefined
    }
    await btn('保留我的提示词').waitFor()
    assert.equal(await field('生成提示词', card).inputValue(), mine)
    assert.equal((await read()).nodes[0].prompt.text, other)
    await click('保留我的提示词')
    await quote('0.32')
    assert.equal((await read()).nodes[0].prompt.text, mine)
    assert.equal(executions, start)
  },
  async options() {
    const base = executions
    await begin()
    await card.waitFor()
    await quote('0.32')
    await snap('model16')
    assert.equal((await read()).nodes.length, 1)
    assert.equal(executions, base)
    await field('生成模型', card).selectOption('gpt-image-2')
    await quote('0.16')
    assert.equal(await field('画质', card).inputValue(), 'high')
    await field('分辨率', card).selectOption('1K')
    await quote('0.04')
    await card.getByText('提示词与更多参数').click()
    await field('生成提示词', card).fill('保留摄影师手写文字。')
    await field('生成模型', card).selectOption('gpt-image-2.6-flare')
    await quote('0.06')
    const c = await read()
    assert.equal(c.nodes[0].prompt.text, '保留摄影师手写文字。')
    assert.equal(c.nodes[0].prompt.model_key, 'gpt-image-2.6-flare')
    await page.reload()
    await btn('V16 · 项目').waitFor()
    await quote('0.06')
    assert.equal(executions, base)
  },
  async outfit() {
    await begin('确认测试')
    await page.getByText('这次穿的是默认服装吗？').first().waitFor()
    assert.equal((await read()).nodes.length, 0)
    await page.locator('.sg-offer').getByRole('button', { name: '核对', exact: true }).first().click()
    assert.match(await field('外貌与衣装').inputValue(), /棕色/)
    await click('更新草稿', '确认这套造型')
    await quote('0.32')
  },
  async hub() {
    const base = executions
    await begin('验证未计价渠道')
    await quote('暂无报价')
    await fixtureImage()
    await card.getByLabel('分辨率', { exact: true }).selectOption('1K')
    await click('添加参考图')
    await page.locator('.sg-file input').setInputFiles(process.env.SHOOT_FAKE_OUTPUT)
    await click('使用参考图')
    await quote('暂无报价')
    await page.getByLabel('建卡后继续聊拍法').uncheck()
    await page.getByLabel('生成后交助手看图核对').uncheck()
    await click('生成后我来核对')
    await card.getByText(/RunningHub 未接入/).waitFor()
    assert.equal(executions, base)
    await btn('取消', card).click()
    assert.equal(executions, base)
    await click('生成后我来核对')
    await field('画质', card).selectOption('high')
    await quote('暂无报价')
    await btn('生成后我来核对', card).waitFor()
    await click('生成后我来核对')
    assert.equal(executions, base)
    await click('确认本次生成')
    await btn('我已核对，用这张建卡').waitFor({ timeout: 47000 })
    assert.equal(executions, base + 1)
  },
  async video() {
    const base = executions
    await begin('视频验证')
    await card.waitFor()
    await btn('首尾帧', card)
      .or(card.getByRole('tab', { name: '首尾帧' }))
      .first()
      .click()
    assert.equal(await field('画幅', card).count(), 0)
    await card.getByRole('tab', { name: '全能参考' }).click()
    assert.equal(await field('画幅', card).count(), 1)
    await snap('video16')
    assert.equal(executions, base)
  },
}
try {
  for (const t of process.argv.length > 2
    ? process.argv.slice(2)
    : Object.keys(checks).filter(
        (t) => process.env.SHOOT_METAL === '1' || !['render', 'changed'].includes(t),
      )) {
    console.log('检查', t)
    await checks[t]()
    assert.deepEqual(errors, [])
    console.log('通过', t)
  }
} catch (e) {
  await snap('failed16')
  console.log((await page.locator('body').innerText()).slice(-950))
  throw e
} finally {
  await browser.close()
}
