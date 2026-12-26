// No provider calls. The default touches browser-local rehearsal data only.
// --exercise routes the entire browser to the isolated V12 test server.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
const origin = 'http://127.0.0.1:8792'
const id = 'V12 ' + randomUUID().slice(0, 8)
const other = 'http://127.0.0.1:8791'
const exercise = process.argv.includes('--exercise')
const browser = await chromium.launch(
  process.platform === 'darwin'
    ? { channel: 'chrome', args: ['--use-angle=metal'] }
    : { args: ['--enable-unsafe-swiftshader'] },
)
const page = await browser.newPage({ viewport: { width: 1440, height: 920 } })
page.setDefaultTimeout(17500)
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('response', (r) => {
  if (r.status() >= 400 && r.url().includes('/commands')) errors.push('command ' + r.status())
})
// The wrong port must correct the entry before even trying a saved V11 session.
await page.route(other + '/api/**', (r) => {
  errors.push('V12 contacted the V11 API')
  return r.abort()
})
await page.route(origin + '/api/**', (r) => {
  const u = new URL(r.request().url())
  if (/\/(runs|executions)(\/|$)/.test(u.pathname) && r.request().method() === 'POST') {
    errors.push('Unexpected paid operation')
    return r.abort()
  }
  if (exercise) {
    u.port = '18812'
    return r.continue({ url: u.href })
  }
  return r.continue()
})
const btn = (name, root = page) => root.getByRole('button', { name, exact: true }).first()
const click = async (...names) => {
  for (const name of names) await btn(name).click()
}
const field = (name) => page.getByLabel(name, { exact: true }).first()
const undo = () => page.keyboard.press('Control+z')
const shot = async (name) => {
  if (!process.env.SHOOT_PREVIEWS) return
  await page.waitForTimeout(300)
  await page.screenshot({ path: process.env.SHOOT_PREVIEWS + '/' + name + '.jpg', quality: 93 })
}
const body = () =>
  page.evaluate(() =>
    JSON.parse(
      localStorage.getItem(
        Object.keys(localStorage).find(
          (k) => k.startsWith('v12.take.') && location.hash.includes(k.split('.').at(-1)),
        ),
      ) ?? 'null',
    ),
  )
const waitForImage = (selector) =>
  page.waitForFunction((s) => {
    const img = document.querySelector(s)
    return img?.complete && img.naturalWidth > 0
  }, selector)
const desk = async () => {
  await page.locator('.gr-desk').waitFor()
  await waitForImage('.pr-img img')
}
const gauges = async (n) => {
  const gap = await page
    .locator('.gr-reports [data-gap], .rel-measure [data-gap]')
    .evaluateAll((els) => els.map((e) => +e.dataset.gap))
  assert.equal(gap.length, n)
  assert.ok(
    gap.every((g) => g < 0.00001),
    JSON.stringify(gap),
  )
}
const drag = async (x, y, dx, dy) => {
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx, y + dy, { steps: 9 })
  await page.mouse.up()
}
const saveAs = async (name) => {
  const d = page.locator('dialog.pr-dialog[open]').last()
  await d.locator('fieldset input').first().fill(name)
  await d.locator('textarea').fill('交换主副手前后的机位与握法')
  await d.getByPlaceholder('用逗号分隔').fill('Cosplay,战斗')
  await waitForImage('dialog.pr-dialog .pr-proof img')
  await d.locator('footer .pr-key').click()
  await d.waitFor({ state: 'hidden', timeout: 24000 })
}
const scenes = () =>
  page.evaluate(async () => {
    const { fetchCanvas } = await import('/src/shootexpo/data.ts')
    const { readScene } = await import('/src/creative-scene/api.ts')
    const canvas = await fetchCanvas(location.hash.split('/')[3])
    const docs = canvas.nodes.filter((n) => n.metadata.type_key === 'core.scene')
    return Promise.all(docs.map((n) => readScene(n.data.document_id)))
  })
const openPicker = async () => {
  await page
    .getByRole('button', { name: /选片台 · \d+/ })
    .last()
    .click()
  await waitForImage('.v10-frames article img')
}
const arm = async (f) => {
  const marker = page.locator('.cc-scene-timeline-shot').nth(f - 1)
  await marker.click()
  assert.equal(await marker.getAttribute('aria-pressed'), 'true')
}
const goScene = async () => {
  await click('进入 3D 调整')
  await page.locator('.cc-scene-editor canvas').first().waitFor()
  await waitSaved()
}
const waitSaved = async () => {
  await page.locator('.cc-scene-save-pill.is-saved').waitFor()
  await page.waitForTimeout(330)
}
// V12 can run on its own. Exercise the actual cross-port redirect when V11
// is also up, and the equivalent extensionless entry on a V12-only machine.
const testEntry = async () => {
  const direct = origin + '/v12.html'
  if (!exercise) return direct
  const probe = { method: 'HEAD', redirect: 'manual' }
  const inverse = await fetch(origin + '/v11.html', probe)
  assert.equal(inverse.status, 302)
  assert.equal(inverse.headers.get('location'), other + '/v11.html')
  const mixed = other + '/v12.html'
  const response = await fetch(mixed, { ...probe, signal: AbortSignal.timeout(2000) }).catch((err) => {
    if (err.cause?.code !== 'ECONNREFUSED') throw err
  })
  if (!response) return origin + '/v12'
  assert.equal(response.status, 302)
  assert.equal(response.headers.get('location'), direct)
  return mixed
}
const singleShot = async (entry) => {
  await page.locator('.pr-project').click()
  await field('新项目名称').fill(id + ' 单镜')
  await click('新建')
  await page
    .locator('.pr-project')
    .filter({ hasText: id + ' 单镜' })
    .waitFor()
  await desk()
  const project = new URL(page.url())
  // Also check the extensionless URL independently of V11 availability.
  await page.goto(origin + '/v12?from=bookmark' + project.hash)
  await desk()
  assert.equal(page.url(), origin + '/v12.html?from=bookmark' + project.hash)
  await click('破阵前一刻', '加入画布')
  assert.equal(await field('分镜名称').inputValue(), '破阵前一刻')
  await click('创建并查看')
  await page.locator('.cc-node img').first().waitFor()
  await page.reload()
  await page.locator('.cc-node img').first().waitFor()
  const docs = await scenes()
  assert.equal(docs.length, 1)
  const { objects, timeline } = docs[0].scene
  assert.equal(timeline.markers.length, 1)
  const [mark] = timeline.markers
  assert.equal(mark.name, '破阵前一刻')
  const camera = objects.find((o) => o.id === mark.camera_object_id).camera
  assert.equal(camera.focal_mm, 37)
  assert.equal(camera.aspect, '4:5')
  const actor = objects.find((o) => o.model?.builtin === 'body_female@1')
  assert.ok(actor?.pose?.hips)
  const sword = objects.find((o) => o.model?.builtin === 'cosplay_greatsword@1')
  const [link] = sword.bone_links
  assert.equal(link.actor_id, actor.id)
  assert.equal(link.mode, 'follow')
  assert.equal(link.driver.bone, 'rightHand')
  assert.equal(link.targets[0].bone, 'leftHand')
  assert.equal(objects.filter((o) => o.kind === 'light').length, 2)
  await shot('00-single')
  // A valid V12 bookmark keeps its fragment even if the port was mistyped.
  await page.goto(entry + project.hash)
  await desk()
  assert.equal(page.url(), project.href)
  assert.equal(await page.locator('.pr-project').innerText(), id + ' 单镜')
  // The other database may hold a different canvas. Don't create a new one
  // or silently replace it with the current project on an invalid deep link.
  const stale = '#/creative/canvases/cccv_' + randomUUID() + '/rehearse'
  const writes = []
  const track = (request) => {
    const { pathname } = new URL(request.url())
    if (request.method() === 'POST' && /\/(projects|commands)$/.test(pathname)) writes.push(pathname)
  }
  page.on('request', track)
  await page.goto(entry + stale)
  await page.getByText('V12 中找不到这张画布').waitFor()
  assert.equal(page.url(), origin + '/v12.html' + stale)
  await page.getByRole('link', { name: '进入 V12 分镜预演' }).click()
  await desk()
  page.off('request', track)
  assert.deepEqual(writes, [])
  assert.equal(page.url(), project.href)
  console.log('Single 破阵前一刻 shot, blade binding, lights, camera, reload and old bookmarks passed')
}
try {
  await page.addInitScript(() => localStorage.setItem('creative-scene:first-run-seen', '1'))
  const entry = await testEntry()
  await page.goto(entry)
  assert.equal(new URL(page.url()).origin, origin)
  await desk()
  if (exercise) {
    await singleShot(entry)
    await page.locator('.pr-project').click()
    await field('新项目名称').fill(id)
    await click('新建')
    await page.getByRole('button', { name: id, exact: true }).waitFor()
    await desk()
  } else {
    const catalog = await page.evaluate(async () => {
      const { read } = await import('/src/creative-canvas/editor/api.ts')
      const c = JSON.stringify(await read('/agent/catalog'))
      return ['prop-binding', 'inspect_grip', 'set_grip'].map((k) => c.includes(k))
    })
    assert.ok(catalog.every(Boolean))
  }
  await gauges(2)
  await page.waitForFunction(() => {
    const c = document.querySelector('.pr-sheet canvas')
    if (c.width < 300) return false
    const sample = document.createElement('canvas')
    sample.width = sample.height = 48
    const ctx = sample.getContext('2d')
    ctx.drawImage(c, 0, 0, 48, 48)
    return new Set(ctx.getImageData(0, 0, 48, 48).data).size > 36
  })
  await shot('01-opening')
  await click('多角度检查')
  await waitForImage('dialog.pr-dialog img')
  await shot('01-angles')
  await page.keyboard.press('Escape')
  await page.locator('dialog.pr-dialog').waitFor({ state: 'hidden' })
  await click('转腕增加')
  const original = await body()
  await click('副手肘向增加')
  await gauges(2)
  await undo()
  assert.deepEqual((await body()).take, original.take)
  await click('一键还原')
  const home = await body()
  const mat = await page.locator('.pr-mat').boundingBox()
  await drag(mat.x + 28, mat.y + 200, 105, 22)
  assert.deepEqual((await body()).take, home.take)
  await btn('设为机位').waitFor()
  await click('自由观察', '拖动关节')
  const handle = page.locator('.pr-target[aria-label^="拖动右手"]').first()
  await handle.waitFor()
  const h = await handle.boundingBox()
  await drag(h.x + h.width * 0.5, h.y + h.height * 0.5, 14, -8)
  assert.notDeepEqual((await body()).take.pose, home.take.pose)
  await gauges(2)
  await undo()
  assert.deepEqual((await body()).take, home.take)
  await click(
    '收起关节',
    '记录一镜',
    '转腕增加',
    '交换主副手',
    '记录一镜',
    '固定',
    '记录一镜',
    '松开',
    '记录一镜',
  )
  const stored = await body()
  assert.equal(stored.shots.length, 4)
  assert.deepEqual(
    stored.shots.map((s) => s.take.gear[0].link.mode),
    ['follow', 'follow', 'fixed', 'free'],
  )
  await click('第 1 镜', '复制此镜', '前移此镜', '移除此镜')
  assert.deepEqual((await body()).shots, stored.shots)
  await click('第 2 镜')
  await page.reload()
  await desk()
  await waitForImage('.gr-rail img')
  assert.equal((await body()).focusShot, stored.shots[1].id)
  await gauges(2)
  await shot('02-strip')
  await click('固定', '剑尖抵地')
  await shot('03-fixed')
  await undo()
  await undo()
  assert.deepEqual((await body()).shots, stored.shots)
  console.log(
    'Rehearsal, visible handles, inspect-only orbit, wrist and elbow undo, four shots and reload passed',
  )
  for (const [width, height] of [
    [1280, 780],
    [987, 765],
    [390, 844],
    [320, 720],
  ]) {
    await page.setViewportSize({ width, height })
    await page.waitForTimeout(300)
    const geometry = await page.evaluate(() => {
      const boxes = ['.pr-sheet canvas', '.gr-strip', '.pr-center', '.gr-rail'].map(
        (s) => document.querySelector(s)?.getBoundingClientRect().width,
      )
      return {
        boxes,
        above: document.documentElement.scrollWidth - innerWidth,
        strip:
          document.querySelector('.gr-strip').scrollWidth - document.querySelector('.gr-strip').clientWidth,
      }
    })
    console.log(width, geometry)
    assert.ok(geometry.above <= 1 && geometry.strip <= 2 && geometry.boxes[0] > 100 && geometry.boxes[3] > 15)
    if (width === 390 || width === 1280) await shot('04-' + width)
  }
  await page.setViewportSize({ width: 1440, height: 920 })
  if (exercise) {
    await click('收藏分镜')
    await saveAs(id + ' 预演')
    await click('草稿', '分镜收藏', id + ' 预演', '载入完整分镜')
    assert.deepEqual((await body()).take, stored.shots[1].take)
    await click('整组加入画布')
    await field('分镜名称').fill(id + ' 整组')
    await click('创建并查看')
    await page.locator('.cc-node img').first().waitFor()
    await openPicker()
    assert.equal(await page.locator('.v10-frames article').count(), 4)
    const [source] = await scenes()
    assert.equal(source.scene.timeline.markers.length, 4)
    const linked = source.scene.objects.filter((o) => o.bone_links)
    assert.equal(linked.length, 1)
    assert.deepEqual(
      linked[0].bone_links.map((k) => k.frame),
      [0, 24, 48, 72],
    )
    await page.locator('.v10-frames article button').nth(1).click()
    await page.locator('.v10-info .pr-collect').click()
    await saveAs(id + ' 场景')
    await shot('05-picker')
    await goScene()
    const shotsOnBar = page.locator('.cc-scene-timeline-shot')
    const native = page.locator('.cc-relations')
    const row = (objectID) => page.locator('.cc-scene-row[data-object-id="' + objectID + '"]')
    const blade = row(linked[0].id)
    assert.equal(await page.locator('.cc-scene-topbar-actions .pr-collect, .gr-entry, .gr-native').count(), 0)
    assert.equal(await shotsOnBar.nth(1).getAttribute('aria-pressed'), 'true')
    const target = source.scene.timeline.markers[0]
    await shotsOnBar.nth(0).click({ button: 'right' })
    const collectItem = page.getByRole('menuitem', { name: '收藏分镜', exact: true })
    await collectItem.waitFor()
    await shot('05-menu')
    await collectItem.click()
    const saveDialog = page.locator('dialog.pr-dialog[open]')
    assert.equal(await saveDialog.locator('fieldset input').first().inputValue(), target.name)
    await saveDialog.locator('.pr-proof-camera').filter({ hasText: '第 0 帧' }).waitFor()
    await saveAs(id + ' 时间线')
    const saved = await page.evaluate(async (title) => {
      const { read } = await import('/src/creative-canvas/editor/api.ts')
      const { attachment } = await import('/src/shootpose/assets.ts')
      const asset = (await read('/assets?kind=image&q=' + encodeURIComponent(title))).items.find(
        (a) => a.title === title,
      )
      return { favorite: asset.is_favorite, ...(await attachment(asset)) }
    }, id + ' 时间线')
    assert.ok(saved.favorite)
    assert.deepEqual(saved.source, { document: source.id, revision: source.revision, marker: target.id })
    assert.equal(await shotsOnBar.nth(1).getAttribute('aria-pressed'), 'true')
    assert.equal((await scenes())[0].revision, source.revision)
    console.log('Timeline saved the clicked marker, preserved revision and playhead')

    const driver = (bone) => blade.locator('.cc-row-relation').filter({ hasText: bone })
    await driver('左手').click()
    assert.equal(await blade.getAttribute('aria-level'), '2')
    await arm(1)
    await driver('右手').waitFor()
    await gauges(2)
    await click('进入姿态模式')
    await page.locator('.cc-relations.is-pose .rel-ref').waitFor()
    const x = page.locator('.cc-scene-bones input[type=number]').first()
    await x.waitFor()
    const old = await x.inputValue()
    await x.fill('32')
    await x.press('Enter')
    await native.getByRole('button', { name: '记录此帧修改' }).waitFor()
    await shotsOnBar.nth(0).click({ button: 'right' })
    assert.ok(await page.getByRole('menuitem', { name: /收藏分镜.*记录/ }).isDisabled())
    await page.keyboard.press('Escape')
    await page.locator('.cc-scene-editor').focus()
    await undo()
    await page.waitForFunction(
      (expected) => document.querySelector('.cc-scene-bones input[type=number]').value === expected,
      old,
    )
    await shot('06-pose')
    await page.locator('.cc-relations.is-pose .rel-ref').first().click()
    await arm(2)
    await click('转腕减小', '交换主副手')
    await driver('右手').waitFor()
    await gauges(2)
    await click('解除关系并保持变换')
    await waitSaved()
    await undo()
    await driver('右手').waitFor()
    await waitSaved()
    await shot('06-native')
    // Child first, active armature last. The shortcut offers both forms
    // of parenting. A camera on the occupied wrist is a passive child.
    const actor = row(linked[0].bone_links[0].actor_id)
    const camera = row(target.camera_object_id)
    const lamp = source.scene.objects.find((o) => o.light)
    const lampRow = row(lamp.id)
    const focusEditor = () => page.locator('.cc-scene-editor').focus()
    const undoScene = async () => {
      await focusEditor()
      await undo()
      await waitSaved()
    }
    const pick = async (name, value, search) => {
      await field(name).click()
      if (search) await page.getByRole('searchbox', { name: '搜索选项' }).fill(search)
      await page.locator('.cc-darkroom-select-option[data-value="' + value + '"]').click()
    }
    await camera.locator('.cc-scene-row-name').click()
    await actor
      .locator('.cc-scene-row-name')
      .click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] })
    await focusEditor()
    await page.keyboard.press('Control+p')
    const asBone = page.getByRole('menuitem', { name: '骨骼父级…', exact: true })
    await asBone.waitFor()
    await shot('06-choice')
    await asBone.click()
    await pick('目标骨骼', 'rightHand', '右手')
    assert.ok(await native.getByLabel('保持变换').isChecked())
    await click('应用关系')
    await waitSaved()
    const keyed = (await scenes())[0].scene.objects.find((o) => o.id === target.camera_object_id)
    assert.deepEqual(
      keyed.bone_links.map((k) => [k.frame, k.mode]),
      [
        [24, 'parent'],
        [48, 'free'],
      ],
    )
    assert.equal(keyed.bone_links[0].driver.bone, 'rightHand')
    assert.equal(await camera.getAttribute('aria-level'), '2')
    await native.locator('summary').filter({ hasText: '骨骼空间偏移' }).click()
    const offset = native.getByRole('group', { name: '位置 (cm)' }).locator('input').first()
    const val = Number(await offset.inputValue())
    await offset.fill(String(val + 3))
    await offset.press('Enter')
    await waitSaved()
    const moved = (await scenes())[0].scene.objects.find((o) => o.id === target.camera_object_id)
    assert.ok(Math.abs(moved.bone_links[0].driver.position[0] - (val + 3) / 100) < 1e-5)
    await undoScene()
    await shot('06-camera')
    await focusEditor()
    await page.keyboard.press('Alt+p')
    await page.getByRole('menuitem', { name: '清除骨骼父级（保持变换）' }).click()
    await waitSaved()
    assert.equal(await camera.getAttribute('aria-level'), '1')
    await undoScene()
    await undoScene()
    assert.ok(!(await scenes())[0].scene.objects.find((o) => o.id === target.camera_object_id).bone_links)
    const beforeDrag = (await scenes())[0].revision
    await lampRow.locator('.cc-scene-row-name').click()
    const from = await lampRow.boundingBox()
    const to = await actor.boundingBox()
    await page.mouse.move(from.x + 69, from.y + 12)
    await page.keyboard.down('Shift')
    await page.mouse.down()
    await page.mouse.move(to.x + 65, to.y + 13, { steps: 8 })
    await page.locator('.cc-row-drop-hint').waitFor()
    await page.mouse.up()
    await page.keyboard.up('Shift')
    await field('目标骨骼').waitFor()
    await btn('取消', native).click()
    await actor.locator('.cc-scene-row-name').click()
    await lampRow.locator('.cc-scene-row-name').click({ modifiers: ['Shift'] })
    assert.equal(await page.locator('.cc-scene-row.is-selected').count(), 3)
    assert.equal((await scenes())[0].revision, beforeDrag)
    await actor.locator('.cc-row-fold').click()
    await blade.waitFor({ state: 'hidden' })
    await actor.locator('.cc-row-fold').click()
    await driver('右手').waitFor()
    await driver('右手').click()
    await click('编辑骨骼关系')
    assert.ok(await btn('应用关系', native).isDisabled())
    await pick('关系类型', 'parent')
    await native.getByText(/将解除手部约束/).waitFor()
    await btn('取消', native).click()
    await click('进入姿态模式')
    await focusEditor()
    await page.keyboard.press('Control+p')
    await page.locator('.cc-darkroom-select-option[data-value="' + lamp.id + '"]').click()
    assert.equal((await field('目标骨骼').innerText()).trim(), '右手')
    await btn('取消', native).click()
    await driver('右手').click()
    for (const [width, height] of [
      [1080, 734],
      [1440, 920],
    ]) {
      await page.setViewportSize({ width, height })
      await page.waitForTimeout(210)
      const over = await native.evaluate((root) =>
        Array.from(root.querySelectorAll('.rel-row, .rel-buttons, .rel-heading, .rel-vector'))
          .filter((el) => el.scrollWidth > el.clientWidth + 1)
          .map((el) => el.innerText),
      )
      assert.deepEqual(over, [])
    }
    console.log('Pose selection, drag, passive camera, offset and clear/undo passed')
    await arm(3)
    await gauges(2)
    assert.equal(await blade.getAttribute('aria-level'), '1')
    assert.equal(await blade.locator('.cc-row-relation').innerText(), 'IK')
    // The free and fixed keys store parent-local placements. Reparenting
    // must not move either cut, and one undo restores both and the tree.
    const heldWorld = async (doc) =>
      page.evaluate(
        async ([doc, childID]) => {
          const { worldOf } = await import('/src/creative-scene/state/world.ts')
          const { evaluateAt } = await import('/src/creative-scene/timeline/evaluate.ts')
          return [48, 72].map((f) => worldOf(evaluateAt(doc.scene, f).objects)(childID).elements)
        },
        [doc, linked[0].id],
      )
    const beforeGroup = (await scenes())[0]
    const expected = await heldWorld(beforeGroup)
    await pick('物件父级', lamp.id)
    await waitSaved()
    const grouped = (await scenes())[0]
    const tool = grouped.scene.objects.find((o) => o.id === linked[0].id)
    assert.equal(tool.parent_id, lamp.id)
    assert.equal(Number(grouped.revision), Number(beforeGroup.revision) + 1)
    const actual = await heldWorld(grouped)
    assert.ok(actual.every((row, i) => row.every((v, j) => Math.abs(v - expected[i][j]) < 1e-5)))
    await undoScene()
    const undone = (await scenes())[0]
    const original = beforeGroup.scene.objects.find((o) => o.id === linked[0].id)
    const restored = undone.scene.objects.find((o) => o.id === linked[0].id)
    assert.equal(restored.parent_id, original.parent_id)
    assert.deepEqual(restored.bone_links, original.bone_links)
    console.log('Reparented fixed/released cuts and restored both in one undo')
    await arm(4)
    await gauges(0)
    await click('设置骨骼父级')
    await field('目标骨骼').click()
    await page.getByRole('searchbox', { name: '搜索选项' }).fill('头部')
    await page.locator('.cc-darkroom-select-option[data-value=head]').click()
    assert.ok(await native.getByLabel('保持变换').isChecked())
    await shot('06-setup')
    await click('应用关系')
    await driver('头部').waitFor()
    await waitSaved()
    await native.locator('summary').filter({ hasText: '骨骼空间偏移' }).click()
    await shot('06-parent')
    await page.locator('.cc-scene-editor').focus()
    await undo()
    await btn('设置骨骼父级').waitFor()
    await waitSaved()
    await click('设置骨骼父级')
    await field('关系类型').click()
    await page.locator('.cc-darkroom-select-option[data-value=attach]').click()
    await field('目标骨骼').click()
    await page.locator('.cc-darkroom-select-option[data-value=rightHand]').click()
    await field('道具局部柄轴').click()
    await page.locator('.cc-darkroom-select-option[data-value=x]').click()
    await click('用当前掌心标记握点')
    assert.equal(await native.locator('input[type=number]').count(), 3)
    await click('应用关系')
    await waitSaved()
    await gauges(1)
    await undo()
    await waitSaved()
    await arm(1)
    await gauges(2)
    await page.locator('.cc-scene-editor').focus()
    await click('新建分镜')
    await waitSaved()
    const sameFrame = page.locator('.cc-scene-timeline-shot.is-group')
    await sameFrame.click({ button: 'right' })
    const rows = page.locator('.cc-shot-group-row')
    assert.equal(await rows.count(), 2)
    const alternate = rows.nth(1)
    const otherID = await alternate.getAttribute('data-shot-id')
    await alternate.locator('.cc-shot-group-select').click({ button: 'right' })
    await collectItem.click()
    await saveAs(id + ' 同帧')
    const same = await page.evaluate(async (title) => {
      const { read } = await import('/src/creative-canvas/editor/api.ts')
      const { attachment } = await import('/src/shootpose/assets.ts')
      const asset = (await read('/assets?kind=image&q=' + encodeURIComponent(title))).items.find(
        (a) => a.title === title,
      )
      return attachment(asset)
    }, id + ' 同帧')
    assert.equal(same.source.marker, otherID)
    await page.locator('.cc-scene-editor').focus()
    await undo()
    await waitSaved()
    assert.equal(await shotsOnBar.count(), 4)
    assert.equal((await scenes())[0].scene.timeline.markers.length, 4)
    console.log('Same-frame group picked one marker')
    await page.reload()
    await openPicker()
    const [changed] = await scenes()
    const track = changed.scene.objects.find((o) => o.bone_links).bone_links
    for (const i of [0, 2, 3]) assert.deepEqual(track[i], linked[0].bone_links[i])
    assert.equal(track[1].driver.bone, 'rightHand')
    assert.ok(Number(changed.revision) > Number(source.revision))
    await page.locator('.v10-frames article button').nth(1).click()
    await click('请助手检查握持')
    await page.getByText('道具绑定与握持', { exact: true }).first().waitFor()
    await page.waitForFunction(() =>
      Array.from(document.querySelectorAll('textarea,[contenteditable="true"]')).some((x) =>
        (x.value ?? x.innerText).includes('第 24 帧'),
      ),
    )
    await shot('07-request')
    console.log('Native handles, undo, scene receipt & revision checks passed')
    await page.reload()
    await page.locator('.pr-link').first().click()
    await desk()
    await click('分镜收藏', id + ' 场景', '复制此帧到画布')
    await page
      .getByRole('button', { name: /选片台 · 2/ })
      .first()
      .waitFor()
    const copied = (await scenes()).find((d) => d.id !== source.id)
    const item = copied.scene.objects.find((o) => o.bone_links)
    assert.equal(copied.scene.timeline.markers.length, 1)
    assert.equal(item.bone_links.length, 1)
    assert.equal(item.bone_links[0].frame, 0)
    assert.equal(item.bone_links[0].driver.bone, 'leftHand')
    assert.notEqual(item.bone_links[0].actor_id, track[1].actor_id)
    assert.ok(copied.scene.objects.some((o) => o.id === item.bone_links[0].actor_id))
    await openPicker()
    await page.locator('.v10-frames article button').filter({ hasText: '02 ·' }).first().click()
    await click('收录到策划', '整组 · 4 镜', '收录并打开策划')
    await page.getByText('保存采用图', { exact: true }).first().waitFor()
    const shots = await page.evaluate(async () => {
      const { fetchCanvas } = await import('/src/shootexpo/data.ts')
      const { readPlan, planType } = await import('/src/shootdemo/data.ts')
      const canvas = await fetchCanvas(location.hash.split('/')[3])
      const plan = canvas.nodes.find((n) => n.metadata.type_key === planType)
      return (await readPlan(plan.data.document_id)).plan.shots
    })
    assert.deepEqual(
      shots.map((s) => s.marker),
      changed.scene.timeline.markers.map((m) => m.id),
    )
    assert.ok(shots.every((s) => s.scene === changed.id && s.adopted === changed.revision))
    await shot('08-plan')
    console.log('Personal collection, original revision, remapped single shot, plan passed')
  }
  assert.deepEqual(errors, [])
  console.log('V12 checks complete. No paid requests.')
} catch (e) {
  console.log(errors, (await page.locator('body').innerText()).slice(-390))
  await shot('failure')
  throw e
} finally {
  await page.close().catch(() => {})
  await browser.close()
}
