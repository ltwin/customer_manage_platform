// Use only the explicitly isolated local service. Browser probes observe the
// existing store, keyboard, canvas and network. No direct mutation of live UI state.
import assert from 'node:assert/strict'
import { studio, write, range } from './shoot38-studio.mjs'
import { general } from './shoot38-set.mjs'

const phase = process.env.QA_PHASE
assert.equal(process.env.EXPO_DEMO, 'v42')
assert.ok(
  ['empty', 'studio', 'general', 'album', 'legacy', 'handoff', 'compare', 'story', 'export'].includes(phase),
)
const infoKey = (doc) => doc.shot_id ?? 'main'
const summary = (doc) => ({
  doc: doc.id,
  shot: infoKey(doc),
  revision: doc.revision,
  content: doc.content_revision_id,
  frame: doc.shot_frame?.frame,
  camera: doc.shot_frame?.camera_object_id,
  lens: doc.scene.objects
    .filter((o) => o.camera)
    .map((o) => [o.camera.aspect, o.camera.focal_mm, o.camera.f_stop]),
  lamps: doc.scene.objects
    .filter((o) => o.light)
    .map((o) => [o.name, o.light.fixture?.modifier, o.light.fixture?.flash_thirds]),
  count: doc.scene.objects.length,
  step: doc.scene.objects.some((o) => o.name === '摄影台阶'),
  grip: doc.scene.objects.filter((o) => o.bone_links?.some((k) => k.actor_id)).map((o) => o.name),
  markers: doc.scene.timeline.markers.length,
  keys: doc.scene.objects.reduce(
    (n, o) => n + Object.values(o.animation ?? {}).reduce((i, v) => i + v.keys.length, 0),
    0,
  ),
})

await studio('v42-' + phase, async (h) => {
  const { page, ph, shot, keys, until, settle, project, read, ready, writes } = h
  const log = []
  const dom = page.locator('.cc-scene-editor')
  const list = page.locator('.sa-strip:visible')
  const top = page.locator('.sa-top:visible')
  const panel = page.locator('dialog.sa-dialog:visible')
  const button = (scope, name) => scope.getByRole('button', { name, exact: true })
  const topMenu = async (name) => {
    await top.locator('.sa-target').click()
    await top.getByRole('menuitem', { name, exact: true }).click()
  }
  const errors = []
  page.on('response', async (r) => {
    const path = new URL(r.url()).pathname
    if (path.includes('/scene-shots') && r.status() >= 400 && !path.endsWith('/preview')) {
      errors.push([r.status(), path, (await r.text().catch(() => '')).slice(0, 300)])
    }
  })
  let id
  const catalog = () =>
    page.evaluate(async (id) => (await import('/src/creative-scene/shots/api.ts')).listShots(id), id)
  const branch = async (item) =>
    item
      ? page.evaluate(
          async ({ id, item }) => {
            const { sceneKey } = await import('/src/creative-scene/shots/address.ts')
            return (await import('/src/creative-scene/api.ts')).readScene(sceneKey(id, item))
          },
          { id, item },
        )
      : read(id)
  const active = () =>
    page.evaluate(() => {
      const { session, ui, projected } = globalThis.edit38
      const d = session.state.base
      const photo = !!document.querySelector('dialog.ph')
      const s = photo && globalThis.probe38?.s
      const store = ui.getState()
      return {
        shot: d?.shot_id ?? 'main',
        revision: d?.revision,
        key: session.documentID,
        frame: store.frame,
        photo,
        active: s ? s.selection?.active : store.selection.active,
        saved:
          session.state.status === 'saved' &&
          (!photo || (s?.b.doc.revision === d?.revision && s?.b.doc.shot_id === d?.shot_id)),
        dirty: !!projected.active,
        mode: store.bottomTab,
        notice: store.notice,
        backend: store.backend?.kind,
        drafts: Object.keys(store.unkeyed),
        conflict: session.state.conflicts.length,
      }
    })
  const saved = async (item, before) => {
    const a = await until(async () => {
      const v = await active()
      return v.saved && v.shot === (item?.id ?? 'main') && v.revision !== before && v
    }, '等待保存或指定分镜超时')
    assert.ok(!a.dirty && !a.conflict && !a.drafts.length, JSON.stringify(a))
    await settle()
    return a
  }
  const nshots = async (n) =>
    until(async () => {
      const c = await catalog()
      const a = c.items.filter((item) => !item.archived)
      return a.length === n && a
    }, '目录镜数不符 ' + n)
  const choose = async (item) => {
    const t = performance.now()
    if (item) await button(list, '编辑 ' + item.title).click()
    else await list.locator('.sa-home').click()
    const state = await saved(item)
    if (state.photo) await ready()
    const ms = Math.round(performance.now() - t)
    const same = await page.evaluate(() => !globalThis.mainSurface || globalThis.mainSurface.isConnected)
    assert.ok(same, '切镜更换了主视口')
    assert.equal(await top.locator('.sa-target span').innerText(), item?.title ?? '主世界')
    log.push({ switch: state.shot, ms, backend: state.backend, frame: state.frame })
    return state
  }
  const point = async () => {
    const mode = await ph.count()
    const region = mode ? ph.locator('.ph-stageview') : dom.locator('.cc-scene-viewport canvas').first()
    const box = await region.boundingBox()
    assert.ok(box)
    await (mode ? region : dom).focus()
    await page.mouse.move(box.x + box.width * 0.31, box.y + box.height * 0.75)
  }
  const freezeSurface = () =>
    page.evaluate(() => {
      const surface = document.querySelector('.cc-scene-viewport canvas')
      if (!surface) throw Error('找不到统一视口')
      globalThis.mainSurface = surface
    })
  async function snapshot(tag, items) {
    const results = []
    for (const s of [undefined, ...items]) results.push(summary(await branch(s)))
    log.push({ tag, results })
    console.log(tag, JSON.stringify(results))
    return results
  }
  const waitThumbs = async (n) => {
    await until(async () => (await list.locator('.sa-tile .sa-proof img').count()) === n, '缩略图未就绪')
    const images = await list.locator('img').evaluateAll((items) =>
      items.map((img) => {
        const c = document.createElement('canvas')
        c.width = c.height = 40
        const ctx = c.getContext('2d')
        ctx.drawImage(img, 0, 0, 40, 40)
        const data = ctx.getImageData(0, 0, 40, 40).data
        const colors = new Set()
        for (let k = 0; k < data.length; k += 4) colors.add(data[k] * 65536 + data[k + 1] * 256 + data[k + 2])
        return [img.naturalWidth, img.naturalHeight, colors.size]
      }),
    )
    for (const [w, h, colors] of images) assert.ok(w && h && colors > 2, JSON.stringify(images))
    log.push({ images })
  }
  try {
    if (phase === 'empty') {
      const f = await h.fresh('V42 · 无机位')
      id = f.doc
      await until(() => page.evaluate(() => !!globalThis.edit38?.handle.current?.captureViewLock()))
      await freezeSurface()
      const base = await branch()
      assert.equal((await active()).mode, 'timeline')
      assert.ok(!base.scene.objects.some((o) => o.camera))
      await dom.locator('.cc-scene-timeline-frame button').click()
      const field = dom.getByLabel('当前帧号', { exact: true })
      await field.fill('36')
      await field.press('Enter')
      await until(async () => (await active()).frame === 36)
      await dom.locator('.cc-dope-add-shot').click()
      const [a] = await nshots(1)
      await list.waitFor()
      assert.equal((await active()).shot, 'main')
      assert.equal(a.frame, 36)
      await button(list, '从当前视角拍摄').click()
      const [, b] = await nshots(2)
      assert.notEqual(a.camera_object_id, b.camera_object_id)
      assert.deepEqual(await branch(), base)
      const av = await branch(a)
      assert.deepEqual(av.scene.timeline, base.scene.timeline)
      assert.equal(av.scene.objects.filter((o) => o.camera).length, 1)
      assert.equal((await choose(a)).frame, 36)
      await shot('01-general')
      await button(list, '另拍一镜').click()
      const [, , copy] = await nshots(3)
      assert.equal(copy.source.shot_id, a.id)
      assert.equal((await choose()).frame, 36)
      await snapshot('empty', [a, b, copy])
      assert.deepEqual(await branch(), base)
      return
    }
    const { id: canvas, url } = await project('V42 · ' + phase)
    id = await page.evaluate(
      async ({ canvas, legacy }) => {
        if (!legacy) return (await (await import('/scripts/shoot42-set.mjs')).buildSample(canvas)).id
        const { createScene } = await import('/src/shootpose/bridge.ts')
        const layout = await (await import('/scripts/shoot40-set.mjs')).trackingSet()
        return (await createScene(canvas, '动画测试', layout)()).data.document_id
      },
      { canvas, legacy: phase === 'legacy' },
    )
    const route = url + '?rehearse=' + id
    const start = performance.now()
    await page.goto(route)
    await ready()
    await list.waitFor()
    await freezeSurface()
    const base = await branch()
    log.push({ readyMs: Math.round(performance.now() - start) })
    const initialWrites = writes.length
    if (phase === 'legacy') {
      assert.equal(base.scene.timeline.markers.length, 3)
      await nshots(0)
      await button(list, '管理分镜').click()
      await panel.getByText('建立独立分镜', { exact: true }).first().click()
      const [a] = await nshots(1)
      assert.equal(a.marker_id, base.scene.timeline.markers[0].id)
      await button(list, '管理分镜').click()
      await button(panel, '打开已有分镜').click()
      await saved(a)
      assert.deepEqual((await branch(a)).scene, base.scene)
      assert.deepEqual(await branch(), base)
      assert.equal((await catalog()).items.length, 1)
      assert.equal(writes.length, initialWrites)
      await shot('legacy')
      return
    }
    const items = await nshots(3),
      [a, b, c] = items
    const original = await snapshot('original', items)
    assert.deepEqual(
      original.map((o) => o.step),
      [false, true, false, false],
    )
    assert.deepEqual(
      original.map((o) => o.markers + o.keys),
      [0, 0, 0, 0],
    )
    assert.ok(
      original.slice(1).every((s) => s.frame === 0 && s.camera === a.camera_object_id && s.grip.length),
    )
    await waitThumbs(3)
    await shot('studio')
    const mod = await page.evaluate(() => (/Mac/.test(navigator.platform) ? 'Meta' : 'Control'))
    if (phase === 'studio' || phase === 'general') {
      if (phase === 'general') {
        await general(h)
        if (!(await list.isVisible())) await dom.getByRole('tab', { name: '分镜', exact: true }).click()
      }
      const originalA = await branch(a)
      await choose(a)
      const menu = page.locator('[data-scene-commands] [role=menu]:visible').last()
      await point()
      await keys('Shift+a')
      await menu.getByRole('textbox').fill('方块')
      await menu.getByRole('menuitem', { name: '方块', exact: true }).click()
      const created = await saved(a, a.revision)
      const cube = (await branch(a)).scene.objects.find(
        (o) => !originalA.scene.objects.some((p) => p.id === o.id),
      )
      assert.ok(cube)
      assert.equal(created.active, cube.id)
      const change = async (seq) => {
        const prev = await active()
        await point()
        await keys(seq)
        if (seq === 'x') {
          await menu.getByRole('menuitem', { name: '删除 1 个物件', exact: true }).click()
          assert.equal(await page.getByText('请先更新或撤销本镜对这些物件的手调。').isVisible(), false)
        }
        const state = await saved(a, prev.revision)
        const actual = (await branch(a)).scene.objects.find((o) => o.id === cube.id)
        log.push({ seq, revision: state.revision, object: actual?.transform })
        assert.ok(!actual?.animation)
        return actual
      }
      const after = await change('s 2 Enter')
      await choose(b)
      assert.equal((await choose(a)).active, cube.id)
      assert.deepEqual(
        after.transform.scale,
        cube.transform.scale.map((n) => n * 2),
      )
      assert.equal(await change('x'), undefined)
      await choose(b)
      await point()
      await keys(mod + '+z')
      assert.equal((await active()).revision, '1')
      await choose(a)
      assert.deepEqual((await change(mod + '+z')).transform, after.transform)
      assert.equal(await change(mod + '+Shift+z'), undefined)
      assert.ok(await change(mod + '+z'))
      await shot('undo')
      const revised = await branch(a)
      assert.deepEqual(revised.scene.timeline, base.scene.timeline)
      assert.deepEqual(await branch(), base)
      assert.deepEqual((await snapshot('changed', items)).slice(2), original.slice(2))
      if (phase === 'studio') await general(h)
      else {
        await h.enter()
        await ready()
      }
      await saved(a)
      await shot('after-switch')
      assert.deepEqual(await branch(a), revised)
      await page.reload()
      await ready()
      await choose(a)
      assert.deepEqual(await branch(a), revised)
      await button(list, a.title + ' 设置').click()
      await button(panel, '回看原拍').click()
      await panel.locator('.sa-proof img').waitFor()
      await shot('original')
      await button(panel, '恢复为原拍').click()
      await button(panel, '确认恢复并保留历史').click()
      await saved(a, revised.revision)
      assert.deepEqual((await branch(a)).scene, originalA.scene)
      assert.deepEqual(await branch(), base)
    } else if (phase === 'story') {
      // Work through the actual panels and commands. Observe persisted
      // revisions independently from the controls to catch pending-only edits.
      await choose(a)
      await general(h)
      const tree = dom.getByRole('tree', { name: '物件列表' })
      if (!(await tree.isVisible())) await button(dom, '切换侧栏').click()
      await dom.getByLabel('搜索物件').fill('摄影台阶')
      await tree.getByText('摄影台阶', { exact: true }).click()
      await dom.getByRole('tab', { name: '物件数据', exact: true }).click()
      const width = dom.getByLabel('宽（m）', { exact: true }).first()
      await width.fill('2.45')
      await width.press('Enter')
      const modA = await saved(a, a.revision)
      const stepOf = (doc) => doc.scene.objects.find((o) => o.name === '摄影台阶')
      const modified = stepOf(await branch(a))
      assert.equal(modified.primitive.params.width, 2.45)
      await shot('step')
      await h.enter()
      await ready()
      assert.equal((await active()).active, modified.id)
      await h.click('材质')
      const finish = ph.locator('[data-kind=finish]:enabled').first()
      await finish.click()
      await h.click('取消预览')
      assert.equal((await branch(a)).revision, modA.revision)
      await finish.click()
      await h.click('应用材质')
      const mat = await saved(a, modA.revision)
      assert.notDeepEqual(stepOf(await branch(a)).material_slots, modified.material_slots)
      await h.click('道具')
      const held = await h.snap('转剑前')
      assert.equal(held.holds.length, 2)
      assert.equal(held.picked, held.holds[0].id)
      await point()
      await keys('r y 4 Enter')
      await saved(a, mat.revision)
      const rotated = await h.snap('转剑后')
      const sword = (state) => state.objects.find((o) => o.id === held.picked)
      assert.ok(range(sword(rotated).world, sword(held).world) > 0.01)
      assert.equal(rotated.holds.length, 2)
      assert.ok(range(held.holds[0].point, rotated.holds[0].point) < 0.003)
      assert.ok(rotated.holds.every((v) => v.mm < 3 && v.palm !== null && v.palm < 3))
      const revisedA = await branch(a)
      assert.equal(summary(revisedA).keys, 0)
      await shot('grip')
      await h.click('分镜')
      await choose(b)
      await h.click('控光附件')
      await h.click('预览换装 八角柔光箱 90 cm')
      await h.click('确认换装')
      await saved(b, b.revision)
      const revisedB = await branch(b)
      assert.equal(revisedB.scene.objects.find((o) => o.name === '主灯').light.fixture.modifier, 'octa')
      assert.equal(summary(revisedB).keys, 0)
      await h.click('分镜')
      await shot('modifier')
      await page.reload()
      await ready()
      await freezeSurface()
      await choose(a)
      assert.deepEqual(await branch(a), revisedA)
      const reopened = await h.snap('切镜重开')
      assert.ok(range(sword(rotated).world, sword(reopened).world) < 0.0001)
      await choose(b)
      assert.deepEqual(await branch(b), revisedB)
      assert.deepEqual(await branch(), base)
      assert.deepEqual(summary(await branch(c)), original[3])
      await snapshot('reopened', items)
    } else if (phase === 'album') {
      const trigger = top.locator('.sa-target')
      await trigger.focus()
      await page.keyboard.press('ArrowDown')
      const focused = () => top.locator('[role=menuitem]:focus span').innerText()
      assert.equal(await focused(), '主世界')
      await page.keyboard.press('ArrowDown')
      assert.equal(await focused(), a.title)
      await page.keyboard.press('Escape')
      assert.equal(await trigger.getAttribute('aria-expanded'), 'false')
      assert.equal((await active()).shot, 'main')
      await choose(a)
      await choose(b)
      await choose(c)
      await choose()
      const one = list.locator('.sa-tile').first()
      const last = list.locator('.sa-tile').last()
      await last.dragTo(one)
      await until(async () => (await catalog()).items[0].id === c.id, '排序未更新')
      await button(list, a.title + ' 设置').click()
      await panel.getByLabel('分镜名称').fill('高台 · 第一版')
      await button(panel, '保存名称').click()
      const renamed = await until(async () =>
        (await catalog()).items.find((o) => o.title === '高台 · 第一版'),
      )
      await choose(renamed)
      await topMenu('分镜设置')
      await button(panel, '复制').click()
      const copy = (await nshots(4)).at(-1)
      assert.equal(copy.source.shot_id, a.id)
      await choose(copy)
      await topMenu('分镜设置')
      await button(panel, '归档').click()
      await nshots(3)
      await saved()
      await button(list, '管理分镜').click()
      await shot('archive')
      await button(panel, '恢复').click()
      const restored = (await nshots(4)).find((o) => o.id === copy.id)
      assert.equal(restored.generation, 3)
      await choose(restored)
      assert.deepEqual((await branch(restored)).scene, (await branch(a)).scene)
      assert.equal(writes.length, initialWrites)
      assert.deepEqual(await branch(), base)
    } else if (phase === 'handoff') {
      const delayed = new RegExp('/scene-shots/' + a.id + '$')
      let release, started
      const gate = new Promise((r) => {
        release = r
      })
      const blocked = new Promise((r) => {
        started = r
      })
      await page.route(
        delayed,
        async (route) => {
          started()
          await gate
          await route.continue().catch(() => {})
        },
        { times: 1 },
      )
      try {
        await button(list, '编辑 ' + a.title).click()
        await blocked
        await choose(b)
      } finally {
        release()
      }
      await settle()
      assert.equal((await active()).shot, b.id)
      await choose(a)
      await general(h)
      await saved(a)
      const src = await page.evaluate(async () => {
        const { sceneContext } = await import('/src/creative-scene/context.ts')
        return sceneContext.getState()
      })
      assert.equal(src.shot.shot_id, a.id)
      assert.equal(src.shot.generation, a.generation)
      assert.equal(writes.length, initialWrites)
      assert.deepEqual(await branch(), base)
    } else if (phase === 'export') {
      await button(list, '管理分镜').click()
      await button(panel, '整组导出到画布').click()
      await until(
        async () =>
          await page.evaluate(async (id) => {
            const { fetchCanvas } = await import('/src/shootexpo/data.ts')
            return (
              (await fetchCanvas(id)).nodes.filter((n) => n.metadata.type_key === 'core.image').length === 3
            )
          }, canvas),
        '未一次性写入三张图片',
      )
      await shot('export')
      assert.deepEqual(await branch(), base)
    } else {
      for (const s of [a, b, c, a]) {
        await choose(s)
        await shot('shot-' + s.title)
        await general(h)
        assert.equal((await active()).shot, s.id)
        await h.enter()
        await ready()
        assert.equal((await active()).shot, s.id)
      }
      assert.equal(writes.length, initialWrites)
      assert.deepEqual(await snapshot('no changes', items), original)
    }
  } finally {
    const status = await active().catch(() => undefined)
    const feedback = await page
      .locator('.sa-feedback,.ph-error,.cc-notice')
      .allTextContents()
      .catch(() => [])
    console.log('active', status, feedback, errors)
    write(phase + '-report', { log, status, feedback, errors, writes })
    assert.deepEqual(errors, [])
  }
})
