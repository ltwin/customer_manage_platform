import assert from 'node:assert/strict'
import { testStudio } from './shoot34-harness.mjs'
import { atFrame } from '../src/creative-scene/rig/relations.ts'
await testStudio(
  '持剑人物组合跨场景',
  async ({ fresh, enter, ready, page, ph, btn, click, shot, read, until }) => {
    const get = async (doc) => (await read(doc)).scene
    const original = await fresh('V34 人物与武器')
    await enter()
    await page.locator('.ph-startup').getByText('放置摄影棚', { exact: true }).click()
    await ready()
    await click('姿态预设')
    await ph.getByLabel('同时套用摄影机').check()
    await ph.getByLabel('带入道具').check()
    await click('预览姿态 破阵前一刻')
    await btn('套用姿态').waitFor()
    await click('套用姿态')
    await click('拍摄分镜')
    const m = await until(async () => (await get(original.doc)).timeline.markers[0])
    await ready()
    const before = await get(original.doc)
    const sword = before.objects.find((o) => atFrame(o.bone_links, m.frame)?.mode === 'follow')
    const owner = before.objects.find((o) => o.id === atFrame(sword.bone_links, m.frame).actor_id)
    const arm = atFrame(sword.bone_links, m.frame).driver.bone
    assert.ok(arm === 'rightHand' || arm === 'leftHand')
    await click('现场清单')
    await click('多选')
    await click('选中 ' + sword.name)
    await click('存为组合 · 1')
    await ph
      .getByText(/请同时选择对应人物/)
      .first()
      .waitFor()
    await shot('missing-performer')
    await click('选中 ' + owner.name)
    await click('存为组合 · 2')
    const box = page.getByRole('dialog', { name: '存入个人资产库' })
    await box.locator('[name=title]').fill('持剑素体 · 破阵')
    const receipt = page.waitForResponse(
      (r) => r.url().endsWith('/from-scene-assembly') && r.request().method() === 'POST',
      { timeout: 40000 },
    )
    await box.getByRole('button', { name: '存入', exact: true }).click()
    const asset = await (await receipt).json()
    assert.ok(asset.asset_id, asset.error?.message)
    await box.waitFor({ state: 'detached' })
    await click('返回画布')
    await ph.waitFor({ state: 'detached' })
    const dest = await fresh('V34 跨景持握')
    await enter()
    await page.locator('.ph-startup').getByText('保留当前场景').click()
    await ready()
    await click('道具库')
    await click('我的组合')
    await btn('预览放置 ' + asset.title).waitFor()
    for (const width of [1024, 390, 1440]) {
      await page.setViewportSize({ width, height: 920 })
      await page.waitForTimeout(160)
      const UI = await ph.evaluate((d) => {
        const tabs = d.querySelector('.ph-tabs')
        const active = d.querySelector('.ph-categories button[aria-pressed=true]')
        const strip = active.parentElement.getBoundingClientRect()
        const bounds = active.getBoundingClientRect()
        return {
          overflow: tabs.scrollWidth - tabs.clientWidth,
          active: bounds.left >= strip.left - 1 && bounds.right <= strip.right + 1,
          labels: [...d.querySelectorAll('.ph-filterline .cc-darkroom-select-label')].map((el) => [
            el.clientWidth,
            el.scrollWidth,
          ]),
          bg: getComputedStyle(d.querySelector('.ph-rack .cc-media')).backgroundImage,
        }
      })
      assert.ok(UI.overflow <= 1 && UI.active, JSON.stringify({ width, UI }))
      assert.equal(UI.labels.length, 2)
      assert.ok(UI.labels.every(([client, scroll]) => client >= 22 && scroll <= client + 1))
      assert.notEqual(UI.bg, 'none')
    }
    await ph.getByRole('combobox', { name: '资产分组', exact: true }).click()
    const option = page.getByRole('option', { name: '分组', exact: true }).first()
    await option.waitFor()
    const trigger = await ph.getByRole('combobox', { name: '资产分组', exact: true }).boundingBox()
    const menu = await option.boundingBox()
    assert.ok(Math.abs(menu.x - trigger.x) < 14 && Math.abs(menu.y - trigger.y) < 300)
    await page.keyboard.press('Escape')
    await option.waitFor({ state: 'hidden' })
    await click('预览放置 ' + asset.title)
    await btn('确认放置').waitFor()
    await ready()
    await shot('preview')
    assert.equal((await get(dest.doc)).objects.length, 1)
    await click('确认放置')
    const stored = await until(async () => {
      const s = await get(dest.doc)
      return s.objects.length === 4 && s
    }, '组合写入失败')
    const copy = stored.objects.find((o) => o.model?.builtin === sword.model.builtin)
    const performer = stored.objects.find((o) => o.model?.builtin === owner.model.builtin)
    assert.ok(copy && performer)
    assert.notEqual(copy.id, sword.id)
    assert.notEqual(owner.id, performer.id)
    assert.equal(atFrame(copy.bone_links, 0)?.actor_id, performer.id)
    await ready()
    await click('摆姿')
    const handle = ph.locator('[aria-label="拖动' + (arm === 'rightHand' ? '右' : '左') + '手"]')
    const coord = async () => {
      const b = await handle.boundingBox()
      assert.ok(b)
      return [b.x + b.width / 2, b.y + b.height / 2]
    }
    const [x, y] = await coord()
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 26, y - 32, { steps: 6 })
    await page.mouse.up()
    await ph.getByText('未拍摄', { exact: true }).first().waitFor()
    await shot('moving')
    await click('拍摄分镜')
    const current = await until(async () => {
      const s = await get(dest.doc)
      return s.timeline.markers.length && s
    })
    await ready()
    await shot('rebound')
    const world = async (s) =>
      page.evaluate(
        async ({ scene, id, frame }) => {
          const { evaluateAt } = await import('/src/creative-scene/timeline/evaluate.ts')
          const { worldOf } = await import('/src/creative-scene/state/world.ts')
          return worldOf(evaluateAt(scene, frame).objects)(id).toArray()
        },
        { scene: s, id: copy.id, frame: s.timeline.markers[0]?.frame ?? 0 },
      )
    const home = await world(stored),
      motion = await world(current)
    assert.ok(
      motion.some((v, i) => Math.abs(v - home[i]) > 0.01),
      '挂点随手移动后武器未跟随',
    )
    assert.deepEqual(await get(original.doc), before)
  },
)
