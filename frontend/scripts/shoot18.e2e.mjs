import { chromium } from 'playwright'
import { readFileSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { seed } from './shoot18-sample.mjs'
const qa = process.env.SHOOT_PREVIEWS + '/'
assert.ok(
  process.env.SHOOT_PREVIEWS && (await fetch('http://127.0.0.1:18818/healthz')).ok,
  '只能通过 V18 verify.mjs 运行',
)
const entry = 'http://127.0.0.1:8798/v18.html',
  base = entry + '#/creative/canvases/'
const get = (n) => JSON.parse(readFileSync(qa + n + '.json', 'utf8')),
  set = (n, v) => writeFileSync(qa + n + '.json', JSON.stringify(v))
const browser = await chromium.launch({
  ...(process.env.SHOOT_METAL === '1'
    ? { channel: 'chrome', args: ['--use-angle=metal'] }
    : { args: ['--enable-unsafe-swiftshader'] }),
})
const page = await browser.newPage({ viewport: { width: 1440, height: 940 } })
const wait = (t) => page.waitForTimeout(t),
  btn = (s, r = page) => r.getByRole('button', { name: s, exact: true }).first(),
  click = async (...list) => {
    for (let s of list) await btn(s).click()
  },
  text = () => page.locator('body').innerText(),
  shot = async (n) => {
    await wait(360)
    await page.screenshot({ path: qa + n + '.jpg', quality: 91 })
  }
page.setDefaultTimeout(12000)
const errs = []
page.on('response', (response) => {
  if (response.status() >= 400 && !response.url().includes('/auth/refresh'))
    console.log('QA request', response.status(), new URL(response.url()).pathname)
})
page.on('pageerror', (e) => errs.push(e.message.substring(0, 110)))
await page.route('**/api/**', (r) => {
  const u = new URL(r.request().url())
  if (!u.pathname.startsWith('/api/')) return r.continue()
  if (
    u.hostname !== '127.0.0.1' ||
    (/\/(executions|runs|generations)(\/|$)/.test(u.pathname) && r.request().method() === 'POST')
  )
    return r.abort()
  u.port = '18818'
  return r.continue({ url: u.href })
})
await page.addInitScript(() => {
  if (location.protocol === 'http:') localStorage.setItem('creative-scene:first-run-seen', '1')
})
const open = async (path = entry) => {
  await page.goto(path)
  await page.locator('.bk-launch,.bk').first().waitFor()
}
const sample = () => get('sample'),
  demo = () => base + sample().c + '?plan=' + sample().id
try {
  set('sample', await seed(page))
  await page.goto('about:blank')
  {
    await open(demo())
    const data = await page.evaluate(async ({ id, scene }) => {
      const { readPlan, snapshot, atMarker, writePlan } = await import('/src/shootdemo/data.ts')
      const { sequence, arrange, timing, horizontal, minute } = await import('/src/shootbook/schedule.ts')
      const doc = await readPlan(id)
      const p = doc.plan
      const s = await snapshot(scene, '2')
      const times = p.shots.map(minute)
      const { remaining, total, limit, maxLights, must } = timing(p)
      const facts = p.shots.map((x) => atMarker(s, x.marker).facts)
      const report = {
        remaining,
        total,
        limit,
        maxLights,
        must: must.length,
        times,
        exposures: facts.map((f) => f.exposure),
        distance: horizontal(facts[0]),
        markers: s.scene.timeline.markers.length,
        order: sequence(p, 'story').map((s) => s.id),
      }
      const changed = arrange(p, 'delivery', 2, 0)
      const reorder = arrange(changed, 'field', 0, 1)
      await writePlan(doc, reorder)
      const current = await readPlan(id)
      report.story = sequence(current.plan, 'story').map((s) => s.id)
      report.delivery = sequence(current.plan, 'delivery').map((s) => s.id)
      report.field = sequence(current.plan, 'field').map((s) => s.id)
      await writePlan(current, p)
      return report
    }, sample())
    console.log(data)
    assert.deepEqual(data.times, [6, 5, 5])
    assert.equal(data.remaining, 4)
    assert.equal(data.limit, 20)
    assert.equal(data.must, 0)
    assert.equal(data.maxLights, 1)
    assert.equal(data.distance, 3.56)
    assert.deepEqual(data.order, data.story)
    assert.equal(data.order[2], data.delivery[0])
    assert.equal(data.order[1], data.field[0])
    assert.deepEqual(data.exposures, [-1.3, -1.1, -1.3])
    console.log('P0 data pass')
  }
  await page.goto('about:blank')
  {
    await open(demo())
    await page.waitForFunction(() => document.querySelectorAll('.bk-gallery img').length === 3)
    await shot('gallery')
    await click('排期表')
    await shot('list')
    assert.match(await page.locator('.bk-data').innerText(), /余量 4 分钟/)
  }
  await page.goto('about:blank')
  {
    const started = Date.now()
    await open()
    const c = await page.evaluate(async () =>
      (await import('/src/shootexpo/data.ts')).create('手动 · ' + Date.now().toString().slice(-5)),
    )
    await page.goto(base + c)
    await page.getByText('想拍怎样的一组照片？').waitFor()
    await wait(410)
    await shot('blank')
    await click('新建策划')
    await page.locator('.bk-empty').waitFor()
    const id = await page.locator('.bk').getAttribute('data-book')
    set('manual', { id, c })
    const file = '../docs/prototypes/creative-workspace/v16/frame.png'
    await page.locator('.bk input[type=file]').first().setInputFiles(file)
    await page.locator('.bk-card img').first().waitFor()
    await click('加一镜')
    await page.getByLabel('一句话起草').fill('走入光中')
    await click('添加')
    const list = page.locator('.bk-card')
    assert.equal(await list.count(), 2)
    await page.getByLabel('动作口令').first().fill('拔剑，停。')
    await click('排期表')
    await page.getByLabel('预估分钟').first().fill('12')
    await page.getByLabel('优先级').first().selectOption('must')
    await list.first().dragTo(list.nth(1))
    const names = () => page.getByLabel('镜头名').evaluateAll((els) => els.map((e) => e.value))
    console.log('drag', await names())
    assert.equal((await names())[0], '走入光中')
    await page.keyboard.press('Control+z')
    await wait(250)
    assert.equal((await names())[0], 'frame')
    await btn('重做', page.locator('.bk')).click()
    await click('分镜板')
    assert.equal((await names())[0], 'frame')
    await wait(1100)
    await page.goto(base + c + '?plan=' + id)
    await page.reload()
    await page.locator('.bk-card img').first().waitFor()
    assert.equal(await list.count(), 2)
    assert.equal(await page.getByLabel('动作口令').first().inputValue(), '拔剑，停。')
    await click('排期表')
    assert.equal((await names())[0], '走入光中')
    assert.equal(await page.getByLabel('预估分钟').last().inputValue(), '12')
    assert.equal(await page.getByLabel('优先级').last().inputValue(), 'must')
    await click('分镜板')
    await page.locator('.bk-open').last().click()
    await page.getByLabel('从画布选择参考').selectOption({ index: 1 })
    await page.locator('.bk-slide img').waitFor()
    await click('返回分镜', '现场单')
    await page.locator('.bk-hero img').waitFor()
    await page.evaluate(() => {
      window.print = () => {
        window.manualPrint = document.querySelectorAll('.bk-print article img').length
      }
    })
    await click('打印现场单')
    await page.waitForFunction(() => window.manualPrint === 2)
    assert.ok(Date.now() - started < 300000)
    console.log('PASS manual UI to print in ms', Date.now() - started, c, id)
  }
  await page.goto('about:blank')
  {
    await open()
    const c = await page.evaluate(async () => {
      const x = await import('/src/shootexpo/data.ts')
      return x.create('V18 · 边界验收 ' + Date.now().toString().slice(-5))
    })
    await page.goto(base + c)
    await page.waitForURL(base + c)
    await page.getByText('想拍怎样的一组照片？').waitFor()
    await wait(650)
    const count = async () =>
      page.evaluate(
        async (id) => (await (await import('/src/shootexpo/data.ts')).fetchCanvas(id)).nodes.length,
        c,
      )
    assert.equal(await count(), 0)
    await shot('blank')
    const ids = []
    for (let i = 0; i < 2; i++) {
      await click('新建策划')
      await page.locator('.bk-empty').waitFor()
      ids.push(await page.locator('.bk').getAttribute('data-book'))
      await click('返回画布')
      await wait(600)
    }
    assert.equal(await count(), 2)
    for (let id of ids) {
      await page.goto(base + c + '?plan=' + id)
      await page.locator('[data-book="' + id + '"]').waitFor()
      await click('返回画布')
      await wait(500)
    }
    await page.goto(base + c + '?plan=cwdoc_missing')
    await btn('未找到指定策划，回到画布').waitFor()
    assert.equal(await count(), 2)
    set('bounds', { c, ids })
    console.log('P0 pass', c, ids)
  }
  await page.goto('about:blank')
  {
    await open(base + sample().c + '?field=' + sample().id)
    await page.locator('.bk-field .bk-hero img').waitFor()
    await shot('field')
    await page.setViewportSize({ width: 390, height: 844 })
    await shot('phone')
    const visible = async (q) => {
      const z = await page.locator(q).first().boundingBox()
      assert.ok(z && z.y >= 0 && z.height + z.y <= 844, q + ' not fully visible')
      console.log(q, z)
    }
    await visible('.bk-cue h1')
    await visible('.bk-hero')
    await visible('.bk-foot .sp-btn--primary')
    await click('拍摄前准备')
    assert.equal(await page.locator('.sp-dialog input[type=checkbox]').count(), 8)
    await click('回到现场')
    await page.locator('.bk-time button').first().click()
    await wait(1350)
    assert.match(await page.locator('.bk-time').innerText(), /00:01/)
    await page.locator('.bk-time button').first().click()
    await click('给出镜者看')
    await shot('actor')
    const [d] = await Promise.all([page.waitForEvent('download'), click('导出离线版')])
    await d.saveAs(qa + 'performer.html')
    const file = readFileSync(qa + 'performer.html', 'utf8')
    for (const k of ['cwdoc_', 'cccv_', 'ccrv_', '柔光', 'http://', '127.0.0.1', '后期'])
      assert.ok(!file.includes(k), 'unexpected ' + k)
    const p = await browser.newPage({ viewport: { width: 390, height: 844 } })
    await p.goto('file://' + qa + 'performer.html')
    assert.equal(await p.locator('article img').count(), 3)
    await p.locator('textarea').nth(1).fill('护肩挡住转头，肩膀要稍微放下来。')
    const [reply] = await Promise.all([p.waitForEvent('download'), btn('保存反馈', p).click()])
    await reply.saveAs(qa + 'feedback.json')
    await p.close()
    await click('回到摄影师')
    await page.locator('.bk input[type=file]').setInputFiles(qa + 'feedback.json')
    await click('更新对应反馈', '下一镜')
    await page.getByText(/反馈 · 护肩/).waitFor()
    await click('已处理', '需补拍')
    await wait(900)
    await page.reload()
    await btn('取消补拍').waitFor()
    await click('取消补拍', '上一镜', '已拍，下一镜')
    await wait(300)
    assert.ok((await page.locator('.bk-cue').innerText()).includes('回望'))
    await click('上一镜', '撤销已拍')
    await wait(900)
    await page.setViewportSize({ width: 1440, height: 940 })
    await page.evaluate(() => {
      window.print = () => {
        window.printReady = true
      }
    })
    await click('打印现场单')
    await page.waitForFunction(() => window.printReady === true)
    console.log('PASS field actions')
  }
  await page.goto('about:blank')
  if (process.env.SHOOT_METAL === '1') {
    {
      await open(demo())
      await page.locator('.bk-gallery img').first().waitFor()
      await page.locator('.bk-open').first().click()
      await page.locator('.bk-slide img').first().waitFor()
      await click('对比')
      await page.getByLabel('滑动对比').fill('38')
      await shot('compare')
      await click('批注')
      const a = await page.locator('.bk-arrows').boundingBox()
      await page.mouse.move(a.x + 0.82 * a.width, a.y + 0.24 * a.height)
      await page.mouse.down()
      await page.mouse.move(a.x + 0.54 * a.width, a.y + 0.34 * a.height)
      await page.mouse.up()
      await page.getByLabel('批注意图').fill('下巴收一点，眼神越过剑锋。')
      await click('保存批注')
      await wait(1250)
      await page.reload()
      await page.locator('.bk-marks').waitFor()
      await click('批注')
      await shot('note')
      await click('3D 调整')
      await wait(4350)
      assert.match(await text(), /\n192\n/)
      await shot('scene')
    }
    await page.goto('about:blank')
    {
      await open(demo() + '&shot=' + sample().shots[1][0])
      await page.locator('.bk-slide img').first().waitFor()
      await page
        .locator('.bk-layer select[aria-label="场景候选"] option')
        .nth(1)
        .waitFor({ state: 'attached' })
      await click('3D 调整')
      await btn('返回策划').waitFor({ timeout: 16000 })
      await wait(3000)
      assert.match(await text(), /\n216\n/)
      await click('返回策划')
      await page.locator('.bk-slide img').first().waitFor()
      assert.equal(await page.locator('.bk-side [aria-label="镜头名"]').inputValue(), '回望 · 目光落定')
      const choices = page.getByLabel('场景候选')
      await choices.selectOption({ index: 1 })
      await page.locator('.bk-slide img').nth(1).waitFor({ timeout: 24000 })
      console.log('render', await page.locator('.bk-slide').innerText())
      await shot('candidate')
      await click('用这一版')
      await page.waitForFunction(
        () =>
          document.querySelector('.bk-layer [aria-label=场景候选]')?.value === '' ||
          document.querySelector('.bk-notice'),
        undefined,
        { timeout: 36000 },
      )
      console.log(
        'after',
        await page.locator('.bk-notice').allTextContents(),
        await page.locator('.bk-readout').innerText(),
      )
      assert.equal(await choices.inputValue(), '')
      await wait(1200)
      const id = sample().id
      const check = () =>
        page.evaluate(
          async (id) =>
            (await (await import('/src/shootdemo/data.ts')).readPlan(id)).plan.shots[1].facts.frame,
          id,
        )
      assert.equal(await check(), 0)
      await btn('撤销', page.locator('.bk')).click()
      await wait(1400)
      assert.equal(await check(), 216)
      console.log('PASS: exact return / GI / adopt / undo')
      await click('返回分镜', '加一镜')
      await page.getByLabel('一句话起草').fill('手工镜头转场景')
      await click('添加')
      await page.locator('.bk-open').last().click()
      await page.getByLabel('场景候选').selectOption({ index: 1 })
      await page.locator('.bk-slide [data-ready=true]').waitFor({ timeout: 30000 })
      assert.equal(await page.locator('.bk-slide img').count(), 1)
      await click('用这一版')
      await page.waitForFunction(
        () => document.querySelector('.bk-layer [aria-label=场景候选]')?.value === '',
        undefined,
        { timeout: 35000 },
      )
      await wait(1200)
      await page.reload()
      await page.locator('.bk-slide img').first().waitFor()
      assert.equal(await page.locator('.bk-side [aria-label="镜头名"]').inputValue(), '手工镜头转场景')
      console.log('PASS manual shot to existing 3D')
    }
  }
  assert.deepEqual(errs, [])
  console.log('V18 offline passed')

  if (errs.length) console.log('page errors', errs)
} catch (e) {
  console.log('ERR', e.message.slice(0, 480), (await text()).slice(0, 370), errs.slice(0, 3))
  await shot('err')
  process.exitCode = 1
} finally {
  await browser.close()
}
