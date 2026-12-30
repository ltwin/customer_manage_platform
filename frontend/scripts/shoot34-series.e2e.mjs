import assert from 'node:assert/strict'
import { testStudio } from './shoot34-harness.mjs'
import { evaluateChannelsAt } from '../src/creative-scene/timeline/evaluate.ts'
import { atFrame } from '../src/creative-scene/rig/relations.ts'
await testStudio(
  '空景到双镜，布光及复用',
  async ({ fresh, page, ph, btn, click, enter, read, until, ready, shot }) => {
    page.on('response', (r) => {
      if (r.status() >= 400 && r.url().endsWith('/commands')) {
        const ops = r.request().postDataJSON()?.payload?.operations
        console.log('拒绝的场景操作', JSON.stringify(ops).slice(0, 680))
      }
    })
    const metering = ['v37', 'v38', 'v39'].includes(process.env.EXPO_DEMO)
    const { doc } = await fresh(metering ? 'V37 场照双镜 QA' : 'V34 近卫阿米娅 · 从零试拍')
    const get = async () => (await read(doc)).scene
    await enter()
    await page.locator('.ph-startup').getByText('保留当前场景', { exact: true }).click()
    await ready()
    await click('场地')
    await ph.getByLabel('推荐环境').check()
    await ph.getByLabel('双灯').check()
    await click('预览放置 展馆长廊')
    await btn('确认放置').waitFor()
    await ready()
    await shot('venue')
    await click('确认放置')
    await until(async () => (await get()).objects.filter((o) => o.light).length === 2)
    await ready()
    if (metering) {
      const lamps = (await get()).objects.filter((o) => o.light)
      assert.deepEqual(
        lamps.map((o) => o.light.fixture?.head),
        ['ad400pro', 'ad200'],
      )
      assert.deepEqual(
        lamps.map((o) => o.light.fixture.flash_thirds),
        [-15, -17],
      )
    }
    await click('人物')
    await btn('预览放置 女素体').dblclick()
    const actor = await until(async () =>
      (await get()).objects.find((o) => o.model?.builtin === 'body_female@1'),
    )
    await ready()
    const pose = async (name) => {
      await click('姿态预设')
      await ph.getByLabel('同时套用摄影机').check()
      await ph.getByLabel('带入道具').check()
      await click('预览姿态 ' + name)
      await btn('套用姿态').waitFor()
      await ready()
      await click('套用姿态')
      await ph.getByText('未拍摄', { exact: true }).first().waitFor()
    }
    const take = async (name, count) => {
      await ph.getByLabel('新分镜名称').fill(name)
      await click('拍摄分镜')
      const m = await until(async () => {
        const s = await get()
        return s.timeline.markers.length === count && s.timeline.markers.find((m) => m.name === name)
      }, '未能拍下 ' + name)
      await ready()
      return m
    }
    const shotState = (s, m) => evaluateChannelsAt(s, m.frame).objects
    await pose('破阵前一刻')
    if (metering) {
      await click('测光表')
      await ph.locator('.ex-lamp').first().click()
      const fit = ph.locator('.ex-fit').first()
      await fit.waitFor()
      if (await fit.isEnabled()) await fit.click()
      await ready()
      console.log('现场灯位', await ph.getByLabel('综合测光').innerText())
      await click('顶视图')
    }
    await shot('weapon')
    const first = await take('破阵', 1)
    const saved = await get()
    assert.equal(saved.objects.filter((o) => o.camera).length, 1)
    const weapon = shotState(saved, first).find(
      (o) => o.model && atFrame(o.bone_links, first.frame)?.actor_id === actor.id,
    )
    assert.ok(weapon)
    await pose('踏空引锋')
    await ph.getByLabel('取景焦距', { exact: true }).selectOption('50')
    const second = await take('踏空', 2)
    assert.notEqual(second.camera_object_id, first.camera_object_id)
    const pair = await get()
    assert.equal(pair.objects.filter((o) => o.camera).length, 2)
    const a1 = shotState(pair, first).find((o) => o.id === actor.id),
      a2 = shotState(pair, second).find((o) => o.id === actor.id)
    assert.notDeepEqual(a1.pose, a2.pose)
    assert.equal(shotState(pair, second).find((o) => o.id === second.camera_object_id).camera.focal_mm, 50)
    if (metering) {
      for (const m of [first, second])
        assert.equal(
          shotState(pair, m).find((o) => o.id === m.camera_object_id).camera.exposure_mode,
          'photo',
        )
      const key = shotState(pair, first).find((o) => o.light?.fixture?.head === 'ad400pro')
      assert.ok(key.light.fixture.flash_thirds > -15)
    }
    const addLamp = async (name, count, global = false) => {
      await click('灯具')
      assert.equal(await btn('仅本镜').getAttribute('aria-pressed'), 'true')
      await click('预览放置 ' + name)
      await btn('确认放置').waitFor()
      if (global) await click('整场')
      await ready()
      await shot(global ? 'all' : 'single')
      await click('确认放置')
      await until(async () => (await get()).objects.filter((o) => o.light).length === count, '灯具未加入')
      await ready()
    }
    await addLamp('矩形柔光箱', 3)
    const lamps = async (m) => shotState(await get(), m).filter((o) => o.light && o.visible)
    assert.equal((await lamps(first)).length, 2)
    assert.equal((await lamps(second)).length, 3)
    await addLamp('聚光灯', 4, true)
    assert.equal((await lamps(first)).length, 3)
    assert.equal((await lamps(second)).length, 4)
    await click('分镜')
    await click('查看 破阵')
    await until(async () => (await btn('查看 破阵').getAttribute('aria-pressed')) === 'true')
    await ready()
    await shot('revisit')
    await click('现场清单')
    await click('多选')
    await click('全选灯具')
    await click('存为组合 · 3')
    const box = page.getByRole('dialog', { name: '存入个人资产库' })
    const name = '漫展 · 三灯 ' + doc.slice(-6)
    await box.locator('[name=title]').fill(name)
    const savedAsset = page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().endsWith('/from-scene-assembly'),
      { timeout: 40000 },
    )
    await box.getByRole('button', { name: '存入', exact: true }).click()
    const receipt = await (await savedAsset).json()
    assert.ok(receipt.asset_id)
    await box.waitFor({ state: 'detached', timeout: 40000 })
    await click('灯具')
    await click('我的组合')
    await click('预览放置 ' + receipt.title)
    await btn('确认放置').waitFor()
    await ready()
    await shot('reuse')
    await click('取消预览')
    assert.equal((await get()).objects.filter((o) => o.light).length, 4)
    const before = await get()
    await click('预览放置 ' + receipt.title)
    await ph.locator('.ph-confirm').getByText('只给当前分镜布光').waitFor()
    await click('整场')
    await ph.locator('.ph-confirm').getByText('放置到整个场景').waitFor()
    await click('仅本镜')
    await ph.locator('.ph-confirm').getByText('只给当前分镜布光').waitFor()
    await ready()
    await click('确认放置')
    await until(async () => (await lamps(first)).length === 6, '第一镜未收到完整灯组')
    assert.equal((await lamps(second)).length, 4, '另一镜被本镜灯组影响')
    await ready()
    await shot('rig-local')
    await page.keyboard.press('Control+z')
    await until(async () => (await get()).objects.length === before.objects.length, '灯组不能一次撤销')
    assert.equal((await lamps(first)).length, 3)
    assert.equal((await lamps(second)).length, 4)
    assert.deepEqual((await get()).timeline, before.timeline)
    await click('通用模式')
    await enter()
    await ready()
    assert.equal((await get()).timeline.markers.length, 2)
    if (metering && process.env.QA_KEEP_FIXTURES !== '1')
      await page.evaluate(
        async ({ id, title }) => {
          const { read } = await import('/src/creative-canvas/editor/api.ts')
          const { post } = await import('/src/shootdemo/data.ts')
          const a = await read('/assets/' + id)
          if (a.id === id && a.title === title && String(a.revision) === '1')
            await post('/assets/' + id + '/trash', { expected_revision: a.revision })
        },
        { id: receipt.asset_id, title: name },
      )
  },
)
