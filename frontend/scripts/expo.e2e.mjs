// Local V9 only. Does not send messages or call a model.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
const b = await chromium.launch({ args: ['--enable-unsafe-swiftshader'] })
const p = await b.newPage({ viewport: { width: 1440, height: 900 } })
const errors = []
p.on('pageerror', (e) => errors.push(e.message))
p.on('response', (r) => {
  if (
    r.status() >= 400 &&
    !r.url().includes('auth/refresh') &&
    !r.url().includes('agent-connections') &&
    r.url().includes('/api/')
  )
    console.log(r.status(), r.url().split('?')[0])
})
p.setDefaultTimeout(32000)
const button = (name) => p.getByRole('button', { name, exact: true }).first()
const click = async (name) => {
  console.log('·', name)
  await button(name).click()
}
const shot = async (name) => p.screenshot({ path: '/tmp/expo-' + name + '.jpg' })
const inspect = () =>
  p.evaluate(async () => {
    const { read } = await import('/src/creative-canvas/editor/api.ts')
    const c = await read('/canvases/' + location.hash.split('/').at(-1))
    const docs = await Promise.all(
      c.nodes.filter((n) => n.data.document_id).map((n) => read('/documents/' + n.data.document_id)),
    )
    return {
      count: c.nodes.length,
      sceneRev: docs.find((d) => d.scene)?.revision,
      props: docs
        .find((d) => d.scene)
        ?.scene.objects.filter((o) => o.model?.content_revision_id)
        .map((o) => o.name),
      markers: docs.find((d) => d.scene)?.scene.timeline.markers,
      plan: docs.find((d) => d.plan)?.plan,
    }
  })
const title = 'V9 回归 ' + Date.now()
try {
  await p.goto('http://127.0.0.1:8789/v9.html')
  await click('V9 · 项目')
  await p.getByPlaceholder('新项目名称').fill(title)
  await click('新建空白画布')
  await p.getByText(title, { exact: true }).first().waitFor()
  assert.equal((await inspect()).count, 0)
  await click('自己起草')
  await click('两张都放到画布')
  const text = p.locator('.cc-text-node')
  await text.nth(1).waitFor()
  await p.waitForTimeout(850)
  await shot('text')
  assert.equal((await inspect()).count, 2)
  await text.filter({ hasText: '信使穿过' }).click()
  await click('收录到策划')
  await p
    .getByRole('dialog')
    .getByRole('button', { name: '人海重逢', exact: true, pressed: true })
    .waitFor()
  await click('关闭')
  await click('选用方向')
  await click('场地')
  await p.locator('.ex-venues button').nth(1).click()
  await click('放到画布并预览')
  await button('选择 回望').waitFor()
  assert.equal((await inspect()).plan, undefined)
  await click('全选本组')
  await p.locator('.ex-gallery img').nth(2).waitFor()
  await shot('select')
  await p.getByRole('button', { name: '试灯', exact: true }).nth(1).click()
  await p.locator('.ex-studies img').nth(1).waitFor({ timeout: 45000 })
  await shot('light')
  await click('亮调 · 通透窗光 减半档')
  assert.match(await p.locator('.ex-ev').first().textContent(), /-1 EV/)
  await click('左右换光')
  assert.equal(await button('左右换光').getAttribute('aria-pressed'), 'true')
  await p.locator('.ex-studies img').nth(1).waitFor({ timeout: 60000 })
  const compare = await inspect()
  assert.equal(compare.sceneRev, '2')
  assert.equal(compare.count, 3)
  await click('返回选片')
  await click('收录并查看')
  await p.locator('.sp-grid img').nth(2).waitFor()
  let draft = await inspect()
  assert.equal(draft.count, 4)
  assert.equal(draft.plan.shots.length, 3)
  assert.match(draft.plan.story, /信使穿过/)
  assert.doesNotMatch(draft.plan.story, /密令|跟踪/)
  assert.ok(draft.plan.shots.every((s) => s.still && s.adopted === '2'))
  const original = draft.plan.shots[1]
  await click('现场单')
  await click('下移')
  await click('标为已拍')
  await click('画布')
  await click('分镜与收录')
  await button('试两角度').waitFor()
  await p.getByRole('button', { name: '试两角度' }).nth(1).click()
  await button('选择 回望 · A').waitFor()
  draft = await inspect()
  assert.equal(draft.markers.length, 5)
  assert.equal(draft.plan.shots.length, 3)
  await click('选择 回望 · A')
  await p.getByLabel('收录为').selectOption('replace:' + original.id)
  await click('替换并查看')
  await p.locator('.sp-grid img').nth(2).waitFor()
  draft = await inspect()
  assert.equal(draft.plan.shots.length, 3)
  assert.equal(draft.plan.shots[1].id, original.id)
  assert.equal(draft.plan.order[0], original.id)
  assert.equal(draft.plan.shots[1].done, true)
  assert.notEqual(draft.plan.shots[1].marker, original.marker)
  await p.locator('.sp-shot-cover').nth(1).click()
  await click('进入 3D 调整')
  await p.locator('.cc-scene-editor').getByText('第 30 帧', { exact: true }).first().waitFor()
  await p.locator('.cc-scene-menubar').getByRole('button', { name: '添加', exact: true }).click()
  await p.getByRole('menuitem', { name: '拍摄道具…' }).click()
  await shot('props')
  const t = await p.getByRole('heading', { name: '拍摄道具' }).evaluate((h) => {
    const s = getComputedStyle(h)
    return [s.color, s.fontSize, h.getBoundingClientRect().width]
  })
  console.log('道具标题', t)
  assert.ok(t[2] > 60)
  assert.equal(await p.locator('.ex-props button').count(), 9)
  await click('中世纪双手剑')
  await p.getByRole('dialog', { name: '拍摄道具' }).waitFor({ state: 'hidden', timeout: 20000 })
  for (let i = 0; i < 30 && !(await inspect()).props?.includes('中世纪双手剑'); i++)
    await p.waitForTimeout(250)
  assert.deepEqual((await inspect()).props, ['中世纪双手剑'])
  await shot('prop-added')
  await click('返回策划')
  await click('画布')
  await p.reload()
  assert.deepEqual((await inspect()).props, ['中世纪双手剑'])
  await click('打开策划')
  await click('现场单')
  await p.locator('.v8-field img').nth(2).waitFor()
  await click('给出镜者看')
  assert.doesNotMatch(await p.locator('.v8-field').innerText(), /空景|场馆|补拍|纯实拍/)
  await click('画布')
  await click('分镜与收录')
  await click('选择 入场')
  await click('输出到画布')
  await p.locator('.cc-image-node').first().waitFor()
  await click('分镜与收录')
  await p.locator('.ex-frame').last().click()
  await p.getByLabel('目标策划').selectOption('')
  await click('收录并查看')
  await p.locator('.sp-grid img').first().waitFor()
  assert.equal(await p.locator('.sp-shot-cover').count(), 1)
  await click('画布')
  await click('分镜与收录')
  const rendered = await p.locator('.ex-gallery img').first().screenshot()
  await p
    .locator('.ex-upload input')
    .setInputFiles([{ name: '取景截图.png', mimeType: 'image/png', buffer: rendered }])
  await button('选择 取景截图').waitFor()
  await p.getByLabel('收录为').selectOption('ref')
  await p.getByLabel('目标策划').selectOption('')
  await p.getByLabel('收录为').selectOption('ref')
  await click('收录并查看')
  await click('概要与准备')
  await p.locator('.ex-summary img').first().waitFor()
  await click('画布')
  await click('分镜与收录')
  await p.getByRole('button', { name: '试灯', exact: true }).first().click()
  await p.locator('.ex-studies img').nth(1).waitFor({ timeout: 45000 })
  await shot('light-with-prop')
  const beforeLights = await inspect()
  await click('放到画布并讨论')
  await p.getByRole('dialog', { name: '同镜试灯' }).waitFor({ state: 'hidden' })
  const afterLights = await inspect()
  assert.equal(afterLights.sceneRev, beforeLights.sceneRev)
  assert.equal(afterLights.count, beforeLights.count + 2)
  assert.deepEqual(afterLights.plan, beforeLights.plan)
  await p.getByText('漫展场照协作', { exact: true }).first().waitFor()
  const draftText = await p.locator('[contenteditable=true]').first().innerText()
  assert.match(draftText, /入场.*布光指南.*只讨论/s)
  const references = p.locator('[contenteditable=true]').first().locator('[data-ref]')
  assert.equal(await references.count(), 2)
  assert.notEqual(
    await references.first().getAttribute('data-ref'),
    await references.last().getAttribute('data-ref'),
  )
  await shot('light-draft')
  assert.deepEqual(errors, [])
  console.log(
    'PASS · canvas, venue, lights, prop, scene, variants, replacement, field, reload, image, skill',
  )
} catch (e) {
  console.log((await p.locator('body').innerText()).slice(-840), errors)
  await shot('failure')
  throw e
} finally {
  await p
    .evaluate(async (title) => {
      const { read, send, currentAccount } = await import('/src/creative-canvas/editor/api.ts')
      const proj = (await read('/projects')).items.find((x) => x.name === title)
      if (!proj) return
      const id = crypto.randomUUID()
      await send(
        currentAccount(),
        '/projects/' + proj.id + '/archive',
        JSON.stringify({
          operation_id: id,
          client_created_at: new Date().toISOString(),
          payload: { expected_revision: proj.revision },
        }),
        id,
      )
    }, title)
    .finally(() => b.close())
}
