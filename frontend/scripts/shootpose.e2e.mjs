// Read-only smoke test by default. --exercise creates two temporary demo
// projects and trashes only the assets created by this run. No model calls.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { studies } from './poses/studies.ts'
const origin = 'http://127.0.0.1:8791'
const entry = origin + '/v11.html'
const exercise = process.argv.includes('--exercise')
const isolated = process.argv.includes('--isolated')
const browser = await chromium.launch(
  process.platform === 'darwin'
    ? { channel: 'chrome', args: ['--use-angle=metal'] }
    : { args: ['--enable-unsafe-swiftshader'] },
)
const page = await browser.newPage({ viewport: { width: 1440, height: 937 } })
page.setDefaultTimeout(15000)
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => {
  if (/GL_INVALID|WebGL.*CONTEXT_LOST/.test(m.text())) errors.push(m.text())
})
await page.route(origin + '/api/**', (route) => {
  const req = route.request(),
    u = new URL(req.url())
  if (/\/(runs|executions)(\/|$)/.test(u.pathname) && req.method() === 'POST') {
    errors.push('Unexpected paid operation')
    return route.abort()
  }
  // A throwaway copy of the demo running the same origin and an isolated DB.
  if (isolated) {
    u.port = '18811'
    return route.continue({ url: u.href })
  }
  return route.continue()
})
const id = 'V11 QA ' + randomUUID().slice(0, 7)
const btn = (name, ctx = page) => ctx.getByRole('button', { name, exact: true }).first()
const click = async (...names) => {
  for (const name of names) await btn(name).click()
}
const library = page.locator('.pr-library')
const field = (name) => page.getByLabel(name, { exact: true }).first()
const loaded = async (selector) =>
  page.waitForFunction((s) => {
    const i = document.querySelector(s)
    return i?.complete && i.naturalWidth > 0
  }, selector)
const desk = async () => {
  await page.locator('.pr-desk').waitFor()
  await loaded('.pr-img img')
}
const shot = async (name) => {
  if (process.env.SHOOT_PREVIEWS)
    await page.screenshot({ path: process.env.SHOOT_PREVIEWS + '/' + name + '.jpg', quality: 94 })
}
const body = () =>
  page.evaluate(
    () =>
      JSON.parse(
        localStorage.getItem(
          Object.keys(localStorage).find(
            (k) => k.startsWith('v11.take.') && location.hash.includes(k.split('.').at(-1)),
          ),
        ) ?? 'null',
      )?.take,
  )
const asset = async (title, kind = 'image') =>
  page.evaluate(
    async ({ title, kind }) => {
      const { read } = await import('/src/creative-canvas/editor/api.ts')
      const result = await read('/assets?kind=' + kind + '&q=' + encodeURIComponent(title))
      return result.items.find((a) => a.title === title)
    },
    { title, kind },
  )
const currentProject = () =>
  page.evaluate(async () => {
    const { projectList } = await import('/src/shootexpo/data.ts')
    return (await projectList()).find((p) => location.hash.includes(p.default_canvas_id))
  })
const start = async (suffix) => {
  const name = id + suffix
  await page.locator('.pr-project').click()
  await field('新项目名称').fill(name)
  await click('新建')
  await page.locator('.pr-project').filter({ hasText: name }).waitFor()
  await desk()
  return currentProject()
}
const save = async (name, part = '', note = '留住手和剑的距离') => {
  const dialog = page.locator('dialog.pr-dialog[open]').last()
  await dialog.locator('fieldset input').first().fill(name)
  await dialog.locator('textarea').fill(note)
  if (part) await dialog.getByLabel('保存部位').selectOption(part)
  await dialog.getByPlaceholder('用逗号分隔').fill('Cosplay,战斗')
  await loaded('dialog.pr-dialog .pr-proof img')
  await dialog.locator('footer .pr-key').click()
  await dialog.waitFor({ state: 'hidden', timeout: 24000 })
}
const verifyCollection = async () => {
  const result = await page.evaluate(
    async (titles) => {
      const { readBuiltin } = await import('/src/shootpose/builtin.ts')
      const { builtinPoses } = await import('/src/creative-scene/pose/builtin.ts')
      const { builtinModels } = await import('/src/creative-scene/models/catalog.ts')
      const { ModelCache } = await import('/src/creative-scene/models/cache.ts')
      const { builtinKey } = await import('/src/creative-scene/models/key.ts')
      const { loadBody, female, male } = await import('/src/shootpose/body.ts')
      const { tryPose, whole, blankTake, checkFrame } = await import('/src/shootpose/frame.ts')
      const { contacts, retarget } = await import('/src/shootpose/retarget.ts')
      const r = await loadBody(female),
        m = await loadBody(male)
      const props = builtinModels.filter((x) => x.category !== 'humanoid')
      if (props.length !== 23 || builtinPoses.length !== 61) throw Error('Incomplete built-in catalog')
      const cache = new ModelCache()
      try {
        for (const prop of props) {
          const model = await cache.load(builtinKey(prop.id), null)
          if (!model.meshes.length || model.meshes.some((m) => !m.slot || !prop.materials[m.slot]))
            throw Error('Missing mesh or material ' + prop.label)
        }
      } finally {
        cache.clear()
      }
      const results = [],
        unique = new Set()
      for (const title of titles) {
        const x = builtinPoses.find((t) => t.label === title && t.category === 'cosplay')
        if (!x || x.tags.length < 3 || !x.source.note) throw Error('Incomplete pose ' + title)
        const full = readBuiltin(x)
        if (!full.guide || !full.asset.bones.hips || Object.keys(full.guide.pose).length)
          throw Error(title + ' should have one bone source')
        const take = tryPose(r, blankTake(), full, whole)
        const a = contacts(r)
        const warnings = checkFrame(r, take)
        const alt = retarget(r, m, take)
        warnings.push(...checkFrame(m, alt).filter((s) => s.includes('握')))
        const b = contacts(m)
        const support = Object.keys(a).filter((k) => Math.abs(a[k]) < 0.025 || (k === 'hips' && take.seat))
        const delta = Math.max(...support.map((k) => Math.abs(b[k] - a[k])))
        if (warnings.length || Math.abs(a.min) > 0.004 || delta > 0.01)
          throw Error([title, warnings, a.min, delta].join(' '))
        unique.add(JSON.stringify(full.asset.bones))
        results.push([Math.abs(a.min), delta])
      }
      return {
        models: props.length,
        poses: results.length,
        unique: unique.size,
        maxFloorMM: Math.max(...results.map((x) => x[0])) * 1000,
        maxShiftMM: Math.max(...results.map((x) => x[1])) * 1000,
      }
    },
    studies.map((x) => x.title),
  )
  assert.equal(result.unique, studies.length)
  console.log('Native GLBs, built-in poses and retargeted contacts', result)
}
const drag = async (x, y, dx, dy, pause = false) => {
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 3 })
  if (pause) await page.waitForTimeout(760)
  await page.mouse.move(x + dx, y + dy, { steps: 4 })
  await page.mouse.up()
}
const orbit = async (dx = 85, dy = 21, pause = false) => {
  const box = await page.locator('.pr-mat').boundingBox()
  await drag(box.x + 35, box.y + box.height * 0.45, dx, dy, pause)
}
const screen = async () =>
  page.locator('.pr-sheet canvas').evaluate(async (el) => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 64
    const ctx = canvas.getContext('2d')
    ctx.drawImage(el, 0, 0, 64, 64)
    return ctx.getImageData(0, 0, 64, 64).data.reduce((h, b) => (h * 31 + b) >>> 0, 0)
  })
const card = async (name) => {
  await click(name)
  await page
    .locator('.pr-meta strong')
    .filter({ hasText: '试用 · ' + name })
    .waitFor()
}
const verifyEdits = async () => {
  const press = (k) => page.keyboard.press(k)
  const selected = () => page.locator('.pr-meta strong').innerText()
  const active = async (s) => assert.equal(await btn(s).getAttribute('aria-pressed'), 'true')
  // Two cards, no explicit Apply. The first bone operation implicitly accepts
  // B. Undo must restore B, even on a range input, not leave the card.
  await card('雨停以后')
  await card('破阵前一刻')
  assert.ok(await btn('撤销').isDisabled())
  await press('Control+z')
  assert.equal(await selected(), '试用 · 破阵前一刻')
  const initial = await screen()
  const slider = await field('高度').boundingBox()
  await drag(slider.x + slider.width * 0.43, slider.y + slider.height / 2, 32, 0, true)
  const edited = await body()
  assert.equal(await selected(), '破阵前一刻')
  await press('Control+z')
  const baseline = await body()
  assert.equal(await selected(), '破阵前一刻')
  assert.notDeepEqual(edited.pose.rightUpperArm, baseline.pose.rightUpperArm)
  assert.equal(await screen(), initial)
  assert.ok(await btn('一键还原').isDisabled())
  await press('Control+Shift+z')
  assert.deepEqual(await body(), edited)
  await click('一键还原')
  assert.deepEqual(await body(), baseline)
  await press('Meta+z')
  assert.deepEqual(await body(), edited)
  await press('Control+y')
  assert.deepEqual(await body(), baseline)
  console.log('Card swap, one slow drag per undo, reset and redo OK')

  await card('雨停以后')
  const rain = await screen()
  await click('镜像')
  assert.notEqual(await screen(), rain)
  await press('Control+z')
  assert.equal(await screen(), rain)
  await click('机位', '侧面')
  const side = await screen()
  await field('焦距').press('ArrowRight')
  await press('Control+z')
  assert.equal(await screen(), side)
  await press('Control+z')
  assert.equal(await screen(), rain)
  await press('Control+Shift+z')
  assert.equal(await screen(), side)
  await click('用光')
  await field('方位').press('ArrowRight')
  await press('Control+z')
  assert.equal(await screen(), side)
  await click('还原机位')
  assert.equal(await screen(), rain)
  await press('Control+z')
  assert.equal(await screen(), side)
  await click('取消试姿')
  assert.equal(await screen(), initial)
  assert.deepEqual(await body(), baseline)
  await card('雨停以后')
  await click('机位', '侧面', '摆姿', '朝左')
  const manual = await body()
  await press('Control+z')
  assert.equal(await selected(), '雨停以后')
  assert.equal(await screen(), side)
  assert.notDeepEqual((await body()).pose.head, manual.pose.head)
  await press('Control+z')
  assert.equal(await screen(), rain)
  await press('Control+z')
  assert.deepEqual(await body(), baseline)
  console.log('Preview mirror, optics, lighting, cancellation and automatic apply history OK')

  // Observe the opposite side, pan, wheel and zoom without touching the
  // shot or the redo branch. Check all passes restore the observed frame.
  await active('自由观察')
  await orbit(177, 18)
  await page.keyboard.down('Shift')
  await orbit(18, 8)
  await page.keyboard.up('Shift')
  await page.mouse.wheel(0, 63)
  await btn('设为机位').waitFor()
  await click('拉远', '拉近', '全身入画')
  assert.deepEqual(await body(), baseline)
  assert.ok(await btn('重做').isEnabled())
  assert.ok(await btn('还原机位').isDisabled())
  assert.ok(await btn('一键还原').isDisabled())
  const observed = await screen()
  assert.notEqual(observed, initial)
  await click('多角度检查', '肩胯线', '关闭')
  assert.equal(await screen(), observed)
  await click('机位视角')
  assert.equal(await screen(), initial)
  await click('自由观察')
  assert.equal(await screen(), observed)
  await click('拖动关节')
  const hand = await btn('拖动左手').boundingBox()
  await drag(hand.x + hand.width / 2, hand.y + hand.height / 2, 9, -19)
  const fromSide = await body()
  assert.deepEqual(fromSide.lens, baseline.lens)
  assert.notDeepEqual(fromSide.pose.leftUpperArm, baseline.pose.leftUpperArm)
  await press('Control+z')
  assert.deepEqual(await body(), baseline)
  assert.equal(await screen(), observed)
  await click('收起关节')
  await shot('observe')
  await click('设为机位')
  await active('自由观察')
  assert.equal(await screen(), observed)
  assert.notDeepEqual((await body()).lens, baseline.lens)
  await press('Control+z')
  assert.deepEqual(await body(), baseline)
  assert.equal(await screen(), initial)
  await orbit()
  await click('自由观察')
  assert.equal(await screen(), initial)
  await orbit()
  await click('机位视角', '机位', '65', '自由观察', '设为机位')
  assert.equal((await body()).lens.mm, 65)
  await press('Control+z')
  assert.equal((await body()).lens.mm, 65)
  await press('Control+z')
  assert.deepEqual(await body(), baseline)
  await click('机位视角')
  console.log('Free view, joint unprojection, multi-angle checks and deliberate framing OK')

  // Editing a camera really changes it. Camera reset preserves all other
  // fields while a full reset restores the saved original, even after reload.
  await click('摆姿', '朝右', '道具', '大锤', '用光')
  await field('方位').press('ArrowLeft')
  const posed = await body()
  assert.notDeepEqual(posed.pose, baseline.pose)
  assert.notDeepEqual(posed.gear, baseline.gear)
  assert.notDeepEqual(posed.light, baseline.light)
  await orbit(90, -20, true)
  const aimed = await body()
  assert.notDeepEqual(aimed.lens, posed.lens)
  await press('Control+z')
  assert.deepEqual(await body(), posed)
  await press('Control+Shift+z')
  assert.deepEqual(await body(), aimed)
  await click('机位', '16:9', '85')
  await field('传感器').selectOption({ label: 'APS-C' })
  await field('倾斜').press('ArrowRight')
  await field('中心高').press('ArrowRight')
  await click('拉远')
  const configured = await body()
  await shot('camera')
  await click('还原机位')
  assert.deepEqual(await body(), posed)
  await press('Control+z')
  assert.deepEqual(await body(), configured)
  await page.reload()
  await desk()
  await active('自由观察')
  assert.deepEqual(await body(), configured)
  await click('还原机位')
  assert.deepEqual(await body(), posed)
  await click('一键还原')
  assert.deepEqual(await body(), baseline)
  await press('Control+z')
  assert.deepEqual(await body(), posed)
  await press('Control+z')
  assert.deepEqual(await body(), configured)
  // Migrate the shape of a pre-fix local draft. Never modify the server asset.
  await page.evaluate(() => {
    const key = Object.keys(localStorage).find(
      (k) => k.startsWith('v11.take.') && location.hash.includes(k.split('.').at(-1)),
    )
    const d = JSON.parse(localStorage.getItem(key))
    delete d.original
    localStorage.setItem(key, JSON.stringify(d))
  })
  await page.reload()
  await desk()
  assert.deepEqual(await body(), configured)
  await click('一键还原')
  assert.deepEqual(await body(), baseline)
  await field('搜索资产').pressSequentially('姿态')
  await field('搜索资产').press('Meta+z')
  assert.deepEqual(await body(), baseline)
  await field('搜索资产').fill('')
  console.log('Camera-only reset, complete reset, per-asset draft baseline and migration OK')
}
const collect = async () => {
  await page.locator('.v10-info .pr-collect').click()
  await save(id + ' native')
}
const cleanup = async () => {
  await page.evaluate(async (prefix) => {
    const { post } = await import('/src/shootdemo/data.ts')
    const { read } = await import('/src/creative-canvas/editor/api.ts')
    const { projectList } = await import('/src/shootexpo/data.ts')
    const rows = await read('/assets?q=' + encodeURIComponent(prefix))
    for (const a of rows.items)
      if (a.title.startsWith(prefix + ' '))
        await post('/assets/' + a.id + '/trash', { expected_revision: a.revision })
    for (const p of await projectList())
      if (p.name === prefix + ' A' || p.name === prefix + ' B')
        await post('/projects/' + p.id + '/archive', { expected_revision: p.revision })
  }, id)
}
try {
  await page.goto(entry)
  await desk()
  await shot('home')
  await verifyCollection()
  await field('搜索资产').fill('来势')
  await btn('迎锋').waitFor()
  await field('搜索资产').fill('')
  await field('资产分组').selectOption({ label: 'Cosplay' })
  await click('标签', '战斗', '双手')
  await library.getByText('同时包含').waitFor()
  await btn('破阵前一刻').waitFor()
  assert.equal(await btn('雨停以后').count(), 0)
  await shot('filters')
  const filtered = await library
    .locator('.pr-tile > button:first-child')
    .evaluateAll((rows) => rows.map((r) => r.getAttribute('aria-label')))
  await click('收起标签', '查看内置姿态')
  await page.locator('[data-builtin="pose_cosplay_breakthrough@1"]').waitFor()
  assert.deepEqual(
    await page.locator('.al-tile').evaluateAll((rows) => rows.map((r) => r.getAttribute('aria-label'))),
    filtered,
  )
  await btn('清除条件').click()
  assert.equal(await page.locator('.al-tile[data-kind="pose"]').count(), 61)
  await shot('builtin-poses')
  await page.locator('[data-builtin="pose_cosplay_guard@1"]').dblclick()
  await btn('恢复示范角度').waitFor()
  await click('侧面', '放大姿态', '恢复示范角度')
  await shot('pose-detail')
  await click('分镜预演')
  await btn('应用姿态').waitFor()
  assert.equal(await page.locator('.pr-meta strong').innerText(), '试用 · 迎锋')
  await click('取消', '清除条件')
  await page.setViewportSize({ width: 390, height: 844 })
  await click('破阵前一刻')
  await btn('应用姿态').waitFor()
  assert.equal(await library.isVisible(), false)
  for (const [width, height] of [
    [320, 590],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height })
    const commit = await btn('应用姿态').boundingBox()
    assert.ok(commit && commit.y + commit.height <= height && commit.x + commit.width <= width)
    const overflow = await page
      .locator('.pr-top,.pr-viewbar,.pr-hints,.pr-inspector,.pr-meta,.pr-status')
      .evaluateAll((els) => els.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.className))
    assert.deepEqual(overflow, [])
  }
  await click('取消', '切换资产栏')
  await library.waitFor()
  await loaded('.pr-img img')
  await shot('mobile')
  await page.setViewportSize({ width: 1440, height: 937 })
  await page.locator('.pr-inspector').waitFor()
  await btn('破阵前一刻').hover()
  await loaded('.pr-peek img')
  await click('破阵前一刻')
  await btn('应用姿态').waitFor()
  await click('镜像', '多角度检查')
  assert.equal(await page.locator('.pr-angles img').count(), 4)
  await click('肩胯线')
  await page.locator('.pr-inspection').waitFor()
  await shot('structure')
  await click('切换左右侧', '人物右侧')
  assert.equal(await page.locator('.pr-angles img').count(), 1)
  await click('人物右侧', '关闭', '机位', '侧面', '用光')
  await field('方位').press('ArrowLeft')
  await click('取消试姿')
  assert.equal(await body(), undefined)
  console.log('Native query, tags, mobile layout, non-destructive trial OK')
  await verifyEdits()
  await card('雨停以后')
  await click('道具')
  await page.locator('.pr-inspector button').filter({ hasText: '内置模型' }).click()
  await page.locator('[data-builtin="cosplay_katana@1"]').waitFor()
  assert.equal(await page.locator('.al-tile[data-kind="model"]').count(), 25)
  await shot('builtin-models')
  // A personal model tab must be available even to a new, empty account.
  const models = page.locator('.al-board').getByRole('group', { name: '模型来源' })
  await btn('我的', models).click()
  const personalSearch = page.locator('.al-board').getByPlaceholder(/^搜索标题、备注/)
  await personalSearch.fill('测试模型')
  await page.waitForFunction(() => new URLSearchParams(location.hash.split('?')[1]).get('q') === '测试模型')
  await btn('内置', models).click()
  await page.locator('[data-builtin="cosplay_katana@1"]').waitFor()
  assert.equal(await field('搜索内置模型').inputValue(), '')
  await btn('我的', models).click()
  assert.equal(await personalSearch.inputValue(), '测试模型')
  await btn('内置', models).click()
  await page.getByRole('button', { name: /^武器/ }).first().click()
  assert.equal(await page.locator('.al-tile[data-kind="model"]').count(), 13)
  await page.locator('[data-builtin="cosplay_katana@1"]').dblclick()
  await page.locator('.v-model canvas').waitFor()
  await click('左手试用')
  await page.locator('.pr-props button[title="武士刀"][aria-pressed="true"]').waitFor()
  await page.waitForFunction(() => !location.hash.includes('asset='))
  assert.deepEqual(
    (await body()).gear.map((g) => [g.kind, g.side]),
    [
      ['伞', 'right'],
      ['武士刀', 'left'],
    ],
  )
  await page.keyboard.press('Control+z')
  assert.deepEqual(
    (await body()).gear.map((g) => g.kind),
    ['伞'],
  )
  console.log('Shared native catalog, tag filters, prop picker and undo OK')
  if (exercise) {
    const A = await start(' A')
    await click('破阵前一刻', '应用姿态')
    const original = await body()
    assert.equal(original.gear[0].kind, '大剑')
    await click('雨停以后')
    await field('套用部位').selectOption('upper')
    await click('镜像', '应用姿态')
    const mixed = await body()
    assert.deepEqual(mixed.pose.hips, original.pose.hips)
    assert.deepEqual(mixed.pose.rightLowerLeg, original.pose.rightLowerLeg)
    assert.deepEqual(mixed.lens, original.lens)
    assert.deepEqual(mixed.gear, original.gear)
    await click('撤销')
    assert.deepEqual(await body(), original)
    await field('套用部位').selectOption('all')
    await click('拖动关节')
    const target = await btn('拖动左手').boundingBox()
    await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2)
    await page.mouse.down()
    await page.mouse.move(target.x + 27, target.y - 14, { steps: 5 })
    await page.mouse.up()
    assert.notDeepEqual((await body()).pose.leftUpperArm, original.pose.leftUpperArm)
    await click('撤销', '收起关节')
    assert.deepEqual(await body(), original)
    await click('手指微调')
    await field('弯曲').press('Home')
    await click('从右侧看手')
    await shot('finger')
    const finger = await body()
    assert.notDeepEqual(finger.pose.rightIndexDistal, original.pose.rightIndexDistal)
    assert.deepEqual(finger.pose.rightMiddleDistal, original.pose.rightMiddleDistal)
    await click('撤销', '收起手指微调')
    assert.deepEqual(await body(), original)
    await click('另存姿态')
    await save(id + ' arm', 'left_arm')
    const arm = await asset(id + ' arm', 'pose')
    assert.ok(arm.pose.bone_count === 4)
    await click('机位')
    await field('传感器').selectOption({ label: 'APS-C' })
    await btn('全身入画', page.locator('.pr-inspector')).click()
    await click('用光')
    await field('方位').press('ArrowLeft')
    const stored = await body()
    await orbit(121, 25)
    await btn('设为机位').waitFor()
    assert.deepEqual(await body(), stored)
    await click('收藏分镜')
    await save(id + ' study')
    const still = await asset(id + ' study')
    assert.ok(still.is_favorite)
    const frozen = await page.evaluate(
      async (a) => (await (await import('/src/shootpose/assets.ts')).attachment(a)).take,
      still,
    )
    assert.deepEqual(frozen, stored)
    await click('分镜收藏', id + ' study')
    await btn('载入完整分镜').waitFor()
    await loaded('.pr-recall img')
    await shot('reuse')
    await click('钉在取景框旁')
    await loaded('.pr-pin img')
    await click('移除参考')
    console.log('Arm, undo, sensor, light, save and pin OK')
    await page.reload()
    await desk()
    assert.deepEqual(await body(), stored)
    // A saved shot is immutable for this revision. Test the local route with
    // this test's own data only, never touching anyone else's asset.
    const states = await page.evaluate(async (a) => {
      const { getAccessToken } = await import('/src/auth/session.ts')
      const path = '/api/v1/creative/v11/attachment/' + a.id + '?rev=' + a.content_revision_id
      const headers = { Authorization: 'Bearer ' + getAccessToken(), 'Content-Type': 'application/json' }
      const post = (body) => fetch(path, { method: 'POST', body, headers }).then((r) => r.status)
      const source = await fetch(path, { headers }).then((r) => r.text())
      const statuses = [
        (await fetch(path)).status,
        (await fetch(path + 'x', { headers })).status,
        await post(source),
        await post('{"version":1,"take":{}}'),
        await post('x'.repeat(530000)),
      ]
      return [statuses, source === (await fetch(path, { headers }).then((r) => r.text()))]
    }, still)
    assert.deepEqual(states, [[401, 409, 204, 409, 400], true])
    await orbit(164, 28)
    await btn('设为机位').waitFor()
    await click('加入画布')
    await field('分镜名称').fill(id + ' original')
    await click('创建并查看')
    await page
      .getByRole('button', { name: /选片台 · 1/ })
      .first()
      .waitFor()
    await loaded('.cc-node img')
    await shot('canvas')
    const scenes = async (canvas) =>
      page.evaluate(async (c) => {
        const { fetchCanvas } = await import('/src/shootexpo/data.ts')
        const { readScene } = await import('/src/creative-scene/api.ts')
        const nodes = (await fetchCanvas(c)).nodes
        const list = await Promise.all(
          nodes.filter((n) => n.metadata.type_key === 'core.scene').map((n) => readScene(n.data.document_id)),
        )
        return list.map((d) => {
          const cam = d.scene.objects.find((o) => o.camera)
          return {
            id: d.id,
            revision: d.revision,
            count: d.scene.objects.length,
            keys: d.scene.objects.map((o) => o.id),
            marker: d.scene.timeline.markers[0]?.id,
            transform: cam?.transform,
            mm: cam?.camera.focal_mm,
            sensor: cam?.camera.sensor_mm,
            pose: d.scene.objects.find((o) => o.model?.builtin?.startsWith('body_'))?.pose,
            models: d.scene.objects.filter((o) => o.model).map((o) => o.model.builtin),
          }
        })
      }, canvas)
    const originalDocs = await scenes(A.default_canvas_id)
    assert.equal(originalDocs.length, 1)
    const doc = originalDocs[0]
    assert.deepEqual(doc.models, ['body_female@1', 'cosplay_greatsword@1'])
    assert.equal(doc.mm, stored.lens.mm)
    const error = await page.evaluate(
      async ({ lens, transform }) => {
        const { camera } = await import('/src/shootpose/frame.ts')
        const c = camera(lens)
        const error = c.position.distanceTo(c.position.clone().fromArray(transform.position))
        const angle = c.quaternion.angleTo(c.quaternion.clone().fromArray(transform.rotation).normalize())
        return { error, angle }
      },
      { lens: stored.lens, transform: doc.transform },
    )
    assert.ok(error.error < 0.0001 && error.angle < 0.0001, JSON.stringify(error))
    assert.deepEqual(doc.sensor, stored.lens.sensor)
    assert.ok(doc.marker)
    await page
      .getByRole('button', { name: /选片台 · 1/ })
      .first()
      .click()
    await loaded('.v10-frames article img')
    await collect()
    const kept = await asset(id + ' native')
    assert.ok(kept.is_favorite)
    await click('进入 3D 调整')
    assert.equal(await page.locator('.cc-scene-topbar-actions .pr-collect').count(), 0)
    await page.locator('.cc-scene-timeline-shot').first().click({ button: 'right' })
    await page.getByRole('menuitem', { name: '收藏分镜', exact: true }).click()
    await loaded('dialog.pr-dialog img')
    await btn('取消', page.locator('dialog.pr-dialog')).click()
    await page.locator('.cc-scene-topbar-title button').first().click()
    await page.locator('.pr-link').first().click()
    await desk()
    assert.deepEqual(await body(), stored)
    console.log('Native editor, frame picker, attachment immutability and reload OK')
    // Edit the original after saving. The collection must keep the old lens.
    await page.evaluate(
      async ({ docID, canvas }) => {
        const { fetchCanvas } = await import('/src/shootexpo/data.ts')
        const { currentAccount } = await import('/src/creative-canvas/editor/api.ts')
        const { commandScene, readScene } = await import('/src/creative-scene/api.ts')
        const original = await fetchCanvas(canvas)
        if (!original.nodes.some((n) => n.data.document_id === docID)) throw Error('wrong test canvas')
        const d = await readScene(docID)
        const cam = d.scene.objects.find((o) => o.camera)
        const unit = 'object:' + cam.id + ':content'
        await commandScene(currentAccount(), docID, crypto.randomUUID(), new Date().toISOString(), {
          expected: { [unit]: d.unit_revs[unit] },
          operations: [{ op: 'update_objects', updates: [{ object_id: cam.id, camera: { focal_mm: 88 } }] }],
        })
      },
      { docID: doc.id, canvas: A.default_canvas_id },
    )
    assert.equal((await scenes(A.default_canvas_id))[0].mm, 88)
    const B = await start(' B')
    await click('雨停以后', '应用姿态')
    const base = await body()
    await click('分镜收藏', id + ' study', '只借机位')
    const lens = await body()
    assert.deepEqual(lens, { ...base, lens: stored.lens })
    await click('撤销', id + ' study', '只借用光')
    assert.deepEqual(await body(), { ...base, light: stored.light })
    await click('撤销', id + ' study', '只借姿态')
    assert.deepEqual(await body(), { ...base, pose: stored.pose })
    await click('撤销', id + ' study', '载入完整分镜')
    assert.deepEqual(await body(), stored)
    await click(id + ' native')
    await page.getByText(new RegExp('3D 场景 v' + doc.revision + '\\s+·\\s+' + doc.mm)).waitFor()
    await click('复制此帧到画布')
    await page
      .getByRole('button', { name: /选片台 · 1/ })
      .first()
      .waitFor()
    const copied = (await scenes(B.default_canvas_id))[0]
    assert.notEqual(copied.id, doc.id)
    assert.notEqual(copied.marker, doc.marker)
    assert.ok(copied.keys.every((k) => !doc.keys.includes(k)))
    assert.equal(copied.mm, doc.mm)
    assert.deepEqual(copied.sensor, doc.sensor)
    assert.deepEqual(copied.pose, doc.pose)
    assert.equal(copied.count, doc.count)
    await page.locator('.pr-link').first().click()
    await desk()
    // A recalled frame is not a personal pose. Reopening it shows the collection.
    assert.equal(await btn('分镜收藏').getAttribute('aria-pressed'), 'true')
    await click('取消最爱 · ' + id + ' native')
    await btn(id + ' native').waitFor({ state: 'hidden' })
    assert.equal((await asset(id + ' native')).is_favorite, false)
    assert.equal((await scenes(A.default_canvas_id))[0].mm, 88)
    assert.equal((await scenes(B.default_canvas_id))[0].mm, doc.mm)
    console.log('Cross-project borrowing and removal preserve both camera versions')
    // A camera screenshot uploaded as a flat image must not acquire bones or
    // fabricated focal data. Keep it usable on its own without a plan.
    const png = await page.locator('.pr-sheet').screenshot({ type: 'png' })
    await field('上传图片参考').setInputFiles({ name: 'flat.png', mimeType: 'image/png', buffer: png })
    await save(id + ' flat', '', '自有白模截图')
    const image = await asset(id + ' flat')
    const hasData = await page.evaluate(
      async (a) => (await import('/src/shootpose/assets.ts')).attachment(a),
      image,
    )
    assert.equal(hasData, null)
    await click(id + ' flat')
    await page.getByText('仅图片参考', { exact: true }).waitFor()
    assert.equal(await btn('只借机位').count(), 0)
    await click('图片加入画布')
    await loaded('.cc-node img')
    await page.locator('.cc-image-node').first().click()
    await page.locator('.v10-tools .pr-collect').click()
    await loaded('dialog.pr-dialog img')
    await btn('收藏分镜', page.locator('dialog.pr-dialog')).click()
    await page.locator('dialog.pr-dialog').waitFor({ state: 'hidden' })
    const after = await asset(id + ' flat')
    assert.equal(after.id, image.id)
    assert.equal(after.content_revision_id, image.content_revision_id)
    assert.equal((await scenes(B.default_canvas_id)).length, 1)
    await page.locator('.pr-link').first().click()
    await desk()
    await click('姿态', '我的')
    await field('搜索资产').fill(id + ' arm')
    await btn(id + ' arm').waitFor()
    await click('在资产库中管理')
    const mine = page
      .locator('.al-board')
      .getByText(id + ' arm', { exact: true })
      .first()
    await mine.waitFor()
    const sources = page.locator('.al-board').getByRole('group', { name: '姿态来源' })
    await btn('内置', sources).click()
    await page.locator('[data-builtin="pose_cosplay_guard@1"]').waitFor()
    assert.equal(await field('搜索内置姿态').inputValue(), '')
    await btn('我的', sources).click()
    await mine.waitFor()
    assert.equal(await personalSearch.inputValue(), id + ' arm')
    await mine.click()
    await btn('分镜预演').click()
    await btn('应用姿态').waitFor()
    await field('套用部位').selectOption('right_arm')
    assert.ok(await btn('应用姿态').isDisabled())
    await click('镜像')
    assert.ok(await btn('应用姿态').isEnabled())
    await click('取消')
    assert.deepEqual(await body(), stored)
    console.log('Image upload, canvas favorite and native asset manager OK')

    await page.getByRole('link', { name: '画布', exact: true }).first().click()
    const frames = () =>
      page
        .getByRole('button', { name: /选片台 · 1/ })
        .first()
        .click()
    await frames()
    await loaded('.v10-frames article img')
    await page.locator('.v10-info .pr-adopt').click()
    await page.getByPlaceholder('可选，给出镜者的一句话').fill('前脚踩住，让视线先走。')
    await click('收录并打开策划')
    await loaded('.v10-cover-photo img')
    await shot('plan')
    const adopted = async () =>
      page.evaluate(async (canvas) => {
        const { fetchCanvas } = await import('/src/shootexpo/data.ts')
        const { readPlan, planType } = await import('/src/shootdemo/data.ts')
        const plans = (await fetchCanvas(canvas)).nodes.filter((n) => n.metadata.type_key === planType)
        if (plans.length !== 1) throw Error('Unexpected plan count ' + plans.length)
        const doc = await readPlan(plans[0].data.document_id)
        return doc.plan.shots
      }, B.default_canvas_id)
    const first = await adopted()
    assert.equal(first.length, 1)
    assert.equal(first[0].cue, '前脚踩住，让视线先走。')
    assert.equal(first[0].scene, copied.id)
    assert.equal(first[0].adopted, copied.revision)
    await page.locator('.v10-page .pr-collect').click()
    await save(id + ' adopted')
    assert.equal((await adopted()).length, 1)
    await click('画布')
    await frames()
    await page.locator('.v10-info .pr-adopt').click()
    await click('收录并打开策划')
    await loaded('.v10-cover-photo img')
    assert.deepEqual(await adopted(), first)
    await click('画布')
    await page.locator('.cc-image-node').first().click()
    await page.locator('.v10-tools .pr-adopt').click()
    await click('收录并打开策划')
    await page.locator('.sp-grid .sp-shot-cover').nth(1).waitFor()
    const pair = await adopted()
    assert.equal(pair.length, 2)
    assert.equal(pair[1].still, image.content_revision_id)
    assert.deepEqual(pair[0], first[0])
    await page.locator('.sp-grid .sp-shot-cover').nth(1).click()
    await page.locator('.v8-stage .pr-collect').click()
    await loaded('dialog.pr-dialog img')
    await btn('取消', page.locator('dialog.pr-dialog')).click()
    assert.deepEqual(await adopted(), pair)
    console.log('Plan selection, duplicate protection and board collection without rendering OK')
  }
  assert.deepEqual(errors, [])
} catch (e) {
  await shot('failure')
  console.error('Visible state:', (await page.locator('body').innerText()).slice(-515))
  console.error(errors)
  throw e
} finally {
  if (exercise) await cleanup().catch((e) => console.error('Temporary project cleanup:', id, e.message))
  await browser.close()
}
