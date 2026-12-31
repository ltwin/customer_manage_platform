import assert from 'node:assert/strict'
import { withTrackingSet } from './shoot40-studio.mjs'
import { general } from './shoot38-set.mjs'
const phase = process.env.QA_PHASE
assert.ok(['v41', 'v42'].includes(process.env.EXPO_DEMO))
await withTrackingSet('edit-' + phase, async (h) => {
  const { page, ph, click, doc, old, settle, shot, read, until, keys } = h
  const menu = page.locator('[data-scene-commands] [role=menu]').first()
  const item = (name) => menu.getByRole('menuitem', { name, exact: true })
  const edit = () =>
    page.evaluate(() => {
      const { session, ui } = globalThis.edit38
      const p = !!document.querySelector('dialog.ph')
      const s = p ? globalThis.probe38.s : null
      return {
        saved: session.state.status === 'saved' && (!s || s.b.doc.revision === session.state.base.revision),
        sel: s ? s.selection : ui.getState().selection,
        revision: session.state.base.revision,
        pose: s?.view.editJoints,
        mode: p ? '摄影' : '通用',
        last: session.state.base.scene.objects.at(-1)?.name,
      }
    })
  const saved = async (prev) => {
    const r = await until(async () => {
      const t = await edit()
      return t.saved && t.revision !== prev && t
    }, '保存未完成')
    await settle()
    return r
  }
  const point = async (x = 0.62, y = 0.73) => {
    const el = (await ph.count())
      ? ph.locator('.ph-stageview')
      : page.locator('.cc-scene-viewport canvas').first()
    const b = await el.boundingBox()
    const at = [b.x + x * b.width, b.y + y * b.height]
    await ((await ph.count()) ? el : page.locator('.cc-scene-editor').first()).focus()
    await page.mouse.move(...at)
    return at
  }
  const add = async (label, x = 0.62, y = 0.73) => {
    const prev = await edit()
    const before = await read(doc)
    await point(x, y)
    await keys('Shift+a')
    await menu.waitFor({ timeout: 3000 })
    if (label === '方块') await shot(prev.mode + '-添加')
    await menu.getByRole('textbox').fill(label)
    await item(label).click()
    await saved(prev.revision)
    const after = await read(doc)
    const added = after.scene.objects.filter((o) => !before.scene.objects.some((p) => p.id === o.id))
    const t = await edit()
    console.log(
      t.mode,
      label,
      added.map((o) => [o.name, o.transform.position]),
      t.sel,
    )
    assert.equal(added.length, 1)
    assert.equal(t.sel.active, added[0].id)
    assert.deepEqual(after.scene.timeline.markers, before.scene.timeline.markers)
    return added[0]
  }
  try {
    await click('影棚全景')
    await settle()
    if (phase === 'remove') {
      const mod = await page.evaluate(() => (/Mac/.test(navigator.platform) ? 'Meta' : 'Control'))
      const box = await add('方块', 0.32, 0.77)
      await page.evaluate(() => {
        globalThis.conflictFlashes = []
        new MutationObserver((records) => {
          for (const record of records)
            for (const el of record.addedNodes)
              if (el.nodeType === 1 && el.matches('.ph-guard')) globalThis.conflictFlashes.push(el.innerText)
        }).observe(document.body, { childList: true, subtree: true })
      })
      const current = () =>
        page.evaluate((id) => {
          const e = globalThis.edit38
          const objects = document.querySelector('dialog.ph')
            ? globalThis.probe38.s.scene.objects
            : e.shownObjects
          return {
            scale: objects.find((o) => o.id === id)?.transform.scale,
            pending: e.projected.active?.values[id],
            dirty: !!e.projected.active,
          }
        }, box.id)
      const change = async (seq) => {
        const prev = await edit()
        await point()
        console.log(prev.mode, seq, prev.revision, prev.sel.active)
        await keys(seq)
        if (seq === 'x') {
          await item('删除 1 个物件').click({ timeout: 2500 })
          await settle()
          const warning = page.getByText('请先更新或撤销本镜对这些物件的手调。', { exact: true })
          assert.equal(await warning.isVisible(), false, '缩放后删除被手调检查拦截')
        }
        await saved(prev.revision)
        return (await read(doc)).scene.objects.find((o) => o.id === box.id)
      }
      await point()
      await keys('s 2 Enter')
      const scaled = await current()
      console.log('缩放后', scaled)
      assert.deepEqual(
        scaled.scale,
        box.transform.scale.map((n) => n * 2),
      )
      if(process.env.EXPO_DEMO==='v42'){
        assert.equal(scaled.pending,undefined)
        assert.equal(scaled.dirty,false)
      }else assert.ok(scaled.pending)
      assert.equal(await change('x'), undefined)
      assert.equal((await current()).dirty, false)
      assert.ok(await change(mod + '+z'))
      assert.deepEqual(await current(), scaled)
      await general(h)
      assert.deepEqual(await current(), scaled)
      assert.equal(await change(mod + '+Shift+z'), undefined)
      assert.equal((await current()).dirty, false)
      assert.ok(await change(mod + '+z'))
      assert.deepEqual(await current(), scaled)
      await point()
      await keys(mod + '+z')
      assert.deepEqual((await current()).scale, box.transform.scale)
      await keys(mod + '+Shift+z')
      assert.deepEqual(await current(), scaled)
      await page
        .locator('[data-object-id="' + box.id + '"]')
        .first()
        .click()
      assert.equal((await edit()).sel.active, box.id)
      assert.equal(await change('Delete'), undefined)
      assert.equal((await current()).dirty, false)
      assert.deepEqual((await read(doc)).scene.timeline, old.scene.timeline)
      assert.deepEqual(await page.evaluate(() => globalThis.conflictFlashes), [])
      console.log('双模式删除、跨模式重做、逐步撤销与重做通过')
    }
    if (['edit', 'group'].includes(phase)) {
      const mod = await page.evaluate(() => (/Mac/.test(navigator.platform) ? 'Meta' : 'Control'))
      const op = async (seq) => {
        const t = await edit()
        await point()
        console.log('执行', t.mode, seq, t.sel.active)
        for (const k of seq.split(' ')) await keys(k)
        await saved(t.revision)
        const d = await read(doc)
        return page.evaluate(async (d) => {
          const { evaluateChannelsAt } = await import('/src/creative-scene/timeline/evaluate.ts')
          return evaluateChannelsAt(d.scene, globalThis.edit38.ui.getState().frame).objects
        }, d)
      }
      for (const mode of ['摄影', '通用']) {
        if (mode === '通用') await general(h)
        const box = await add('方块', 0.32, 0.77)
        const select = async (ids) => {
          await page.evaluate((ids) => {
            const next = { active: ids.at(-1), selected: ids }
            if (document.querySelector('dialog.ph')) globalThis.probe38.s.chooseSelection(next)
            else globalThis.edit38.ui.setState({ selection: next })
          }, ids)
          await settle()
          assert.deepEqual((await edit()).sel.selected, ids)
        }
        if (phase === 'edit') {
          const count = (await read(doc)).scene.objects.length
          const t = await edit()
          await point()
          await keys('F2')
          const input = page.getByLabel('物件名称', { exact: true }).filter({ visible: true }).first()
          await input.fill(mode + 'X')
          await input.press('Enter')
          await saved(t.revision)
          const list = await op('Shift+d x 1 Enter')
          const copy = list.find((o) => o.name.startsWith(mode + 'X') && o.id !== box.id)
          assert.equal(list.length, count + 1)
          assert.ok(copy)
          assert.equal((await edit()).sel.active, copy.id)
          assert.ok(Math.abs(copy.transform.position[0] - box.transform.position[0] - 1) < 0.001)
          assert.equal((await op(mod + '+z')).length, count)
          assert.equal((await op(mod + '+Shift+z')).length, count + 1)
          await select([copy.id])
          await point()
          await keys('Shift+d')
          await keys('x 2 Escape')
          await until(async () => (await edit()).saved)
          assert.equal((await read(doc)).scene.objects.length, count + 1)
          await select([copy.id])
          assert.equal((await op('h')).find((o) => o.id === copy.id).visible, false)
          assert.ok((await op('Alt+h')).find((o) => o.id === copy.id).visible)
          await select([copy.id])
          await point()
          await keys('x')
          await menu.waitFor({ timeout: 2000 })
          await keys('Escape')
          assert.equal((await read(doc)).scene.objects.length, count + 1)
          assert.equal((await op('Delete')).length, count)
        } else {
          const ball = await add('球体', 0.7, 0.65)
          const ids = [box.id, ball.id]
          await select(ids)
          const parent = await op(mod + '+p')
          assert.equal(parent.find((o) => o.id === box.id).parent_id, ball.id)
          await select([box.id])
          await point()
          await keys('[')
          assert.equal((await edit()).sel.active, ball.id)
          await select([box.id])
          const clear = await op('Alt+p')
          assert.ok(!clear.find((o) => o.id === box.id).parent_id)
          await select(ids)
          const grouped = await op(mod + '+g')
          const g = grouped.find((o) => o.id === box.id).parent_id
          assert.ok(g)
          assert.equal(grouped.find((o) => o.id === ball.id).parent_id, g)
          assert.equal((await edit()).sel.active, g)
          const free = await op(mod + '+Alt+g')
          assert.ok(!free.some((o) => o.id === g))
          await select([box.id])
          const isolate = await op('Shift+h')
          assert.equal(isolate.find((o) => o.id === ball.id).visible, false)
          await op('Alt+h')
          await select([h.camera])
          let warned = false
          page.once('dialog', async (d) => {
            warned = d.message().includes('分镜')
            await d.dismiss()
          })
          await point()
          await keys('Delete')
          assert.ok(warned)
        }
        assert.deepEqual((await read(doc)).scene.timeline.markers, old.scene.timeline.markers)
      }
    }
    if (['model', 'import', 'library'].includes(phase)) {
      const open = async (label) => {
        await point(0.34, 0.74)
        await keys('Shift+a')
        await menu.getByRole('textbox').fill(label)
        await item(label).click()
        await settle()
      }
      if (phase === 'model') {
        await open('代码模型…')
        const panel = ph.locator('.cc-scene-code')
        const generate = panel.getByRole('button', { name: '生成', exact: true })
        await until(() => generate.isEnabled(), '代码编辑器未就绪')
        await shot('code')
        await generate.click()
        await saved(old.revision)
        const doc1 = await read(doc)
        const made = doc1.scene.objects.find((o) => !old.scene.objects.some((x) => x.id === o.id))
        assert.ok(made?.model?.content_revision_id)
        console.log('代码模型', made.name)
        await panel.getByRole('button', { name: '关闭代码面板' }).click()
        assert.equal((await edit()).sel.active, made.id)
      } else if (phase === 'import') {
        const doc1 = old
        const { glbOf } = await import('./fixtures/rig/glb.ts')
        const { BoxGeometry } = await import('three')
        const box = new BoxGeometry(0.45, 0.7, 0.36)
        const glb = glbOf(
          {
            scenes: [{ nodes: [0] }],
            nodes: [{ mesh: 0 }],
            meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] }],
            materials: [{ name: 'reflector' }],
          },
          [
            { array: box.attributes.position.array, type: 'VEC3' },
            { array: box.attributes.normal.array, type: 'VEC3' },
            { array: box.index.array, type: 'SCALAR' },
          ],
        )
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), open('导入模型…')])
        await chooser.setFiles({
          name: 'V41-测试板.glb',
          mimeType: 'model/gltf-binary',
          buffer: Buffer.from(glb),
        })
        const submit = ph
          .getByRole('dialog', { name: '导入模型' })
          .getByRole('button', { name: '导入', exact: true })
        await until(() => submit.isEnabled(), '未解析测试板')
        await shot('import')
        await submit.click()
        await saved(doc1.revision)
        const doc2 = await read(doc)
        const placed = doc2.scene.objects.find((o) => !doc1.scene.objects.some((x) => x.id === o.id))
        assert.ok(placed?.model?.content_revision_id)
        assert.equal((await edit()).sel.active, placed.id)
        assert.deepEqual(doc2.scene.timeline, old.scene.timeline)
        console.log('模型导入和选中', placed.name, placed.transform.position)
        await general(h)
        assert.equal((await edit()).sel.active, placed.id)
      } else {
        await open('从资产库添加…')
        const rack = () => page.evaluate(() => globalThis.probe38.s.memory.shelf)
        assert.equal(await rack(), 'items')
        await shot('items')
        await add('方块')
        await open('选择材质…')
        assert.equal(await rack(), 'materials')
        await shot('materials')
        const mat = ph.locator('[data-kind=finish]:enabled').first()
        await mat.click({ timeout: 4000 })
        await ph.getByText('应用材质', { exact: true }).first().waitFor({ timeout: 4000 })
        await shot('trial')
        await click('取消预览')
        await open('场地预设…')
        assert.equal(await rack(), 'sets')
        await shot('site')
      }
    }
    if (phase === 'hover') {
      const sub = menu.locator('.sc-flyout')
      for (const side of ['right', 'left']) {
        if (side === 'left') await general(h)
        const prev = await edit()
        await point(side === 'right' ? 0.17 : 0.96, 0.86)
        await keys('Shift+a')
        const lights = item('摄影灯')
        await lights.hover()
        await item('裸灯头').waitFor({ timeout: 2500 })
        const a = await menu.boundingBox(),
          b = await sub.boundingBox()
        assert.ok(side === 'right' ? b.x >= a.x + a.width - 2 : b.x + b.width <= a.x + 2)
        assert.ok(
          b.x >= 7 &&
            b.y >= 7 &&
            b.x + b.width <= page.viewportSize().width - 7 &&
            b.y + b.height <= page.viewportSize().height - 7,
        )
        assert.equal(await lights.getAttribute('aria-expanded'), 'true')
        const dest = await item('深抛柔光箱 120 cm').boundingBox()
        await page.mouse.move(dest.x + dest.width / 2, dest.y + dest.height / 2, { steps: 12 })
        await settle()
        assert.ok(await item('深抛柔光箱 120 cm').isVisible())
        await shot('hover-' + side)
        await item('基础几何体').hover()
        await item('方块').waitFor({ timeout: 2500 })
        await keys('Escape')
        await sub.waitFor({ state: 'hidden' })
        assert.ok(await lights.isVisible())
        await keys('ArrowRight ArrowDown')
        await item('圆柱').waitFor({ timeout: 2500 })
        await keys('ArrowLeft')
        await sub.waitFor({ state: 'hidden' })
        await menu.getByRole('textbox').fill('方块')
        assert.equal(await menu.getByRole('menuitem').count(), 1)
        await keys('Escape')
        assert.equal((await edit()).revision, prev.revision)
        await item('基础几何体').hover()
        await item('方块').click({ timeout: 3000 })
        await saved(prev.revision)
        const next = await edit()
        const docAfter = await read(doc)
        assert.equal(
          docAfter.scene.objects.find((o) => o.id === next.sel.active)?.primitive?.builtin,
          'box@1',
        )
        assert.deepEqual(docAfter.scene.timeline, old.scene.timeline)
        console.log(next.mode, side, '悬停、斜移、键盘、搜索、添加通过', a, b)
      }
    }
    if (phase === 'pointer') {
      const right = async (x, y) => {
        const at = await point(x, y)
        await page.mouse.click(...at, { button: 'right' })
        await menu.waitFor({ timeout: 2500 })
        return menu.getAttribute('aria-label')
      }
      for (const mode of ['摄影', '通用']) {
        if (mode === '通用') await general(h)
        const blank = await right(0.82, 0.88)
        console.log('空地菜单', mode, blank)
        assert.equal(blank, '场景')
        await menu.getByText('添加物件', { exact: true }).click()
        await menu.getByText('基础几何体', { exact: true }).click()
        const first = await edit()
        await item('方块').click()
        await saved(first.revision)
        const active = (await edit()).sel.active
        assert.ok(active)
        await keys('Alt+a')
        await settle()
        const name = await right(0.82, 0.84)
        console.log('实体菜单', mode, name)
        assert.match(name, /方块/)
        assert.equal((await edit()).sel.active, active)
        await shot(mode + '-右键')
        await menu.getByText('变换', { exact: true }).click()
        await menu.getByText('移动', { exact: true }).click()
        await keys('x')
        const pos = page.mouse
        await pos.move(600, 340, { steps: 3 })
        await pos.click(600, 340, { button: 'right' })
        await settle()
        assert.equal(await menu.count(), 0)
        const v = await edit()
        await point()
        await keys('Delete')
        await saved(v.revision)
      }
    }
    if (phase === 'roundtrip') {
      const hash = async () =>
        page.evaluate(() => {
          const { stage } = globalThis.probe38.s.memory.viewport
          const { scene, generation } = stage.device.getState()
          return [scene.uuid, generation, globalThis.edit38.projected.past.length]
        })
      const box = await add('方块', 0.19, 0.61)
      const tag = ph.locator('.ph-tag[data-id="' + box.id + '"]')
      const clickRename = async (locator, name) => {
        const prev = await edit()
        await locator.click({ button: 'right', timeout: 3500 })
        await menu.getByText('重命名', { exact: true }).click()
        const field = page.getByLabel('物件名称', { exact: true }).filter({ visible: true }).first()
        await field.fill(name)
        await field.press('Enter')
        await saved(prev.revision)
        assert.equal((await read(doc)).scene.objects.find((o) => o.id === box.id).name, name)
      }
      await clickRename(tag, '试光台')
      await shot('studio')
      const before = await hash()
      await general(h)
      assert.equal((await edit()).sel.active, box.id)
      await clickRename(page.locator('[data-object-id="' + box.id + '"]').first(), '台阶')
      const after = await edit()
      await h.back()
      assert.equal((await edit()).sel.active, box.id)
      const resumed = await hash()
      assert.deepEqual(before.slice(0, 2), resumed.slice(0, 2))
      await point()
      await keys('Meta+z')
      await saved(after.revision)
      assert.equal((await read(doc)).scene.objects.find((o) => o.id === box.id).name, '试光台')
      let last = await edit()
      await point()
      await keys('Meta+Shift+z')
      await saved(last.revision)
      await page.reload()
      await h.ready()
      const reloaded = await read(doc)
      assert.equal(reloaded.scene.objects.find((o) => o.id === box.id).name, '台阶')
      assert.deepEqual(reloaded.scene.timeline, old.scene.timeline)
      assert.deepEqual(
        reloaded.scene.objects.filter((o) => o.bone_links),
        old.scene.objects.filter((o) => o.bone_links),
      )
      console.log('同一场景和设备', before, resumed, '右键命名、跨模式撤销、重开通过')
    }
    if (phase === 'context') {
      const right = async (id) => {
        const t = ph.locator('.ph-tag[data-id="' + id + '"]').first()
        if ((await edit()).pose) await page.mouse.click(...(await point(0.45, 0.48)), { button: 'right' })
        else await t.click({ button: 'right' })
        await menu.waitFor({ timeout: 3000 })
        console.log('菜单', await menu.innerText())
        const b = await menu.boundingBox(),
          v = page.viewportSize()
        assert.ok(b.x >= 7 && b.y >= 7 && b.x + b.width < v.width && b.y + b.height < v.height)
        assert.ok(
          (await menu.evaluate((el) => parseInt(getComputedStyle(el).backgroundColor.match(/\d+/)[0]))) < 80,
        )
      }
      await right(h.actor.id)
      await shot('actor')
      await item('进入摆姿模式').click()
      await until(async () => (await edit()).pose, '姿态入口')
      await point()
      await keys('x Delete Shift+a')
      assert.equal(await menu.count(), 0)
      assert.equal((await read(doc)).revision, old.revision)
      await right(h.actor.id)
      assert.equal(await menu.getByText('删除', { exact: true }).count(), 0)
      await item('调整站位').click()
      await right(h.primary.id)
      await shot('lamp')
      await item('更换控光附件…').click()
      await settle()
      assert.equal(await page.evaluate(() => globalThis.probe38.s.memory.shelf), 'modifiers')
      await right(h.camera)
      if (process.env.EXPO_DEMO==='v42') {
        const count=async()=>page.evaluate(async id=>(await(await import('/src/creative-scene/shots/api.ts')).listShots(id)).items,doc)
        await item('使用此机位拍摄分镜').click()
        await until(async()=>(await count()).length===1)
        assert.equal((await count())[0].camera_object_id,h.camera)
        assert.deepEqual(await read(doc),old)
        await point()
        await keys('Shift+a')
        await item('拍摄分镜').click()
        await until(async()=>(await count()).length===2)
        assert.deepEqual(await read(doc),old)
      } else {
        await item('复制当前分镜').click()
        await saved(old.revision)
        const d = await read(doc),
          m = d.scene.timeline.markers
        assert.equal(m.length, 4)
        assert.notEqual(m[3].camera_object_id, m[0].camera_object_id)
        assert.equal(m[3].variant_of, m[0].id)
        await point()
        await keys('Shift+a')
        await item('分镜').click()
        const eye = await page.evaluate(() => globalThis.probe38.c.position.toArray())
        await item('从当前视角新建分镜').click()
        await saved(d.revision)
        const result = await read(doc),
          ms = result.scene.timeline.markers
        assert.equal(ms.length, 5)
        assert.deepEqual(
          result.scene.objects.find((o) => o.id === ms[4].camera_object_id).transform.position,
          eye,
        )
        assert.deepEqual(ms.slice(0, 3), old.scene.timeline.markers)
      }
      await general(h)
      await page
        .locator('.cc-scene-editor')
        .locator('[data-object-id="' + h.primary.id + '"]')
        .first()
        .click({ button: 'right', timeout: 3000 })
      await menu.getByText('创建为场景道具').waitFor({ timeout: 3000 })
      await shot('wire-menu')
      await keys('Escape')
    }
    if (phase === 'add') {
      for (const mode of ['摄影', '通用']) {
        if (mode === '通用') await general(h)
        await point()
        await keys('Shift+a')
        await menu.waitFor({ timeout: 3500 })
        await menu.getByRole('textbox').fill('x')
        await keys('Escape Escape')
        await menu.waitFor({ state: 'hidden' })
        assert.equal((await read(doc)).revision, (await edit()).revision)
        const box = await add('方块')
        const light = await add('条形柔光箱', 0.33)
        assert.equal(light.light.fixture.modifier, 'strip')
        assert.ok(
          Math.abs(box.transform.position[0] - light.transform.position[0]) +
            Math.abs(box.transform.position[2] - light.transform.position[2]) >
            0.1,
        )
        const cam = await add('摄像机')
        assert.ok(cam.camera)
        const pre = await edit()
        await point()
        await keys('Meta+z')
        await saved(pre.revision)
        assert.ok(!(await read(doc)).scene.objects.some((o) => o.id === cam.id))
      }
      assert.deepEqual((await read(doc)).scene.timeline.markers, old.scene.timeline.markers)
    }
  } catch (e) {
    await shot('failure').catch(() => {})
    console.log(
      '失败现场',
      await edit().catch(() => null),
      await menu.innerText({ timeout: 300 }).catch(() => ''),
    )
    throw e
  }
})
