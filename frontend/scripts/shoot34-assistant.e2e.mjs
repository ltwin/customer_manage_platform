import assert from 'node:assert/strict'
import { testStudio } from './shoot34-harness.mjs'
await testStudio(
  '摄影助手 · 取景与协作',
  async ({ fresh, ph, page, read, click, enter, until, shot, ready }) => {
    const { doc } = await fresh('V34 助手面板')
    await enter()
    await page.locator('.ph-startup').getByText('放置摄影棚', { exact: true }).click()
    await ready()
    const saved = await read(doc)
    await click('助手')
    const a = page.locator('.cc-agent-panel')
    const chip = a.locator('.ph-context')
    await chip.waitFor()
    const editor = a.locator('[contenteditable=true]').first()
    await editor.fill('保留手势，只调主光')
    await a.getByText('摄影现场', { exact: true }).first().waitFor()
    await click('−1 档')
    await ph.getByLabel('取景焦距', { exact: true }).selectOption('85')
    const data = async () =>
      page.evaluate(async () => {
        const path = performance
          .getEntriesByType('resource')
          .find((o) => o.name.includes('/creative-scene/context.ts'))?.name
        return (await import(path ?? '/src/creative-scene/context.ts')).sceneContext.getState()?.studio
      })
    const state = await until(async () => {
      const s = await data()
      return s?.draft && s.focal_mm === 85 ? s : null
    }, '没有更新工作机位')
    assert.equal(state.lights.length, 2)
    assert.equal(state.joints.rightHand.length, 3)
    const lamp = saved.scene.objects.find((o) => o.id === state.selected_id)
    assert.equal(lamp.light.intensity, state.lights[0].intensity * 2)
    await click('道具库')
    await click('预览放置 椅子')
    await ph.getByText('预览中', { exact: true }).first().waitFor()
    assert.deepEqual(await data(), state)
    await page.keyboard.press('Escape')
    await ph.getByText('预览中', { exact: true }).first().waitFor({ state: 'hidden' })
    await ready()
    await a.getByText('附上取景').click()
    await a.getByRole('button', { name: '取景中…' }).waitFor()
    assert.equal(await a.locator('button.cc-agent-send').isDisabled(), true)
    await editor.press('Enter')
    await a.locator('.cc-prompt-mention img').waitFor({ timeout: 35000 })
    assert.match(await editor.innerText(), /保留手势/)
    await shot('attached')
    await a.getByRole('button', { name: '收起创作助手' }).click()
    await a.waitFor({ state: 'hidden' })
    await click('助手')
    await editor.waitFor()
    assert.ok((await editor.innerText()).includes('保留手势'))
    assert.equal((await data()).draft, true)
    assert.equal(await editor.locator('.cc-prompt-mention img').count(), 1)
    for (const w of [1024, 390, 1440]) {
      await page.setViewportSize({ width: w, height: 850 })
      await page.waitForTimeout(220)
      const x = await a.boundingBox()
      assert.ok(x.x >= 0 && x.x + x.width <= w + 1)
      assert.ok((await ph.locator('.ph-stage').boundingBox()).width >= 150)
      if (w === 1024) {
        await click('顶视与清单')
        assert.ok(await ph.locator('.ph-plan').isVisible())
        await click('物件属性')
        assert.ok(await ph.locator('.ph-tools').isVisible())
      }
      if (w === 390) {
        await a.getByRole('button', { name: '收起创作助手' }).click()
        await shot('compact-closed')
        await click('助手')
        await editor.waitFor()
      }
      await shot('dock-' + w)
    }
    await click('通用模式')
    await chip.waitFor({ state: 'hidden' })
    await enter()
    await ready()
    await chip.waitFor()
    assert.ok((await editor.innerText()).includes('保留手势'))
    assert.equal((await data()).focal_mm, 85)
    assert.equal((await read(doc)).revision, saved.revision)
    // Test a second writer, then use the same bridge as the real run's result card.
    await page.evaluate(
      async ({ doc, lamp }) => {
        const { commandScene, readScene } = await import('/src/creative-scene/api.ts')
        const { currentAccount } = await import('/src/creative-canvas/editor/api.ts')
        const d = await readScene(doc)
        const key = 'object:' + lamp.id + ':content'
        if (!d.unit_revs[key]) throw Error(Object.keys(d.unit_revs).join())
        await commandScene(currentAccount(), doc, crypto.randomUUID(), new Date().toISOString(), {
          expected: { [key]: d.unit_revs[key] },
          operations: [
            {
              op: 'update_objects',
              updates: [
                { object_id: lamp.id, light: { ...lamp.light, intensity: lamp.light.intensity * 1.5 } },
              ],
            },
          ],
        })
        ;(await import('/src/creative-canvas/editor/canvasEvents.ts')).notifyCanvasInvalidate()
      },
      { doc, lamp },
    )
    await ph.getByText('采用现场改动').waitFor()
    await shot('conflict')
    await click('采用现场改动')
    await until(async () => (await data())?.lights[0]?.intensity === lamp.light.intensity * 1.5)
    assert.equal((await data()).focal_mm, 85)
    await ready()
    await page.evaluate(
      async ({ doc, rev, id }) => {
        const path = performance
          .getEntriesByType('resource')
          .find((o) => o.name.includes('/creative-scene/agentBridge.ts'))?.name
        const bridge = (
          await import(path ?? '/src/creative-scene/agentBridge.ts')
        ).sceneAgentBridge.getState()
        bridge.locate({
          documentID: doc,
          target: { kind: 'object', objectID: id },
          level: 'L1',
          frame: null,
          paths: [],
          bones: [],
        })
        await bridge.toggleCompare({ documentID: doc, runID: 'local-comparison', beforeRevision: rev })
      },
      { doc, rev: saved.revision, id: lamp.id },
    )
    const view = ph.locator('.ph-assistant-compare')
    await view.locator('.ph-monitor[aria-busy=false] img').nth(1).waitFor({ timeout: 50000 })
    await shot('before-after')
    await click('关闭对比')
    await view.waitFor({ state: 'hidden' })
    await page.keyboard.press('Control+z')
    await until(async () => !(await data())?.draft, '冲突后应仍可撤销未冲突的焦段')
    assert.equal((await data()).lights[0].intensity, lamp.light.intensity * 1.5)
  },
)
