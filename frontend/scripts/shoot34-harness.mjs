// Local photography demos only. Browser tests have no need for inference, social search or generations.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { demoURL } from '../src/shootdemo/entry.ts'
const version = process.env.EXPO_DEMO ?? 'v34'
assert.match(version, /^v(3[4-9]|4[012])$/, '未知摄影工作区版本')
const entry = demoURL(version)
export async function testStudio(name, run, instrument) {
  const args = ['--enable-unsafe-swiftshader']
  if (process.env.QA_LIMIT_BROWSER === '1') args.push('--js-flags=--max-old-space-size=384 --max-semi-space-size=8', '--renderer-process-limit=2')
  const browser = await chromium.launch({ channel: process.env.QA_LIGHT_BROWSER === '1' ? undefined : 'chrome', args })
  const viewport=process.env.QA_COMPACT === '1' ? {width:1240,height:820} : {width:1440,height:920}
  const page = await browser.newPage({ viewport, ...(['v41','v42'].includes(version) && process.env.QA_COMPACT==='1' ? {deviceScaleFactor:0.75} : {}) })
  if (process.env.QA_WEBGL === '1') await page.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true }))
  page.setDefaultTimeout(12000)
  await page.addInitScript(() => performance.setResourceTimingBufferSize(12000))
  const ph = page.locator('dialog.ph')
  const errors = [],
    writes = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/api/**', (r) => {
    const path = new URL(r.request().url()).pathname
    if (r.request().method() === 'POST') {
      if (/\/(runs|generations|executions|social\/(search|album))(\/|$)/.test(path)) {
        errors.push(path)
        return r.abort()
      }
      if (path.endsWith('/commands')) writes.push(path)
    }
    return r.continue()
  })
  page.on('response', (r) => {
    if (r.status() >= 400 && /\/(commands|assets)(\/|$)/.test(r.url()))
      void r.text().then((s) => console.log(r.status(), s.slice(0, 260)))
  })
  const btn = (name) => ph.getByRole('button', { name, exact: true })
  const click = (name) => btn(name).click()
  const shot = async (file) => {
    if (process.env.QA_SHOTS)
      await page.screenshot({ path: process.env.QA_SHOTS + '/' + file + '.jpg', quality: 91 })
  }
  const ready = async () => {
    await ph.locator('.ph-monitor[aria-busy=false] :is(img,canvas[data-live])').waitFor({ timeout: 50000 })
  }
  const enter = async () => {
    await page.locator('.cc-scene-editor').getByRole('button', { name: '摄影师模式', exact: true }).click()
  }
  const read = (id) =>
    page.evaluate(async (id) => (await import('/src/creative-scene/api.ts')).readScene(id), id)
  const until = async (f, msg = '未达到预期') => {
    for (let i = 0; i < 85; i++) {
      const result = await f()
      if (result) return result
      await page.waitForTimeout(160)
    }
    throw Error(msg)
  }
  // Keep the regular project picker clean. Only the projects this browser
  // created itself may be archived; never match an existing name.
  const fixtures = []
  const project = async (label) => {
    const id = await page.evaluate(
      async (label) => (await import('/src/shootexpo/data.ts')).create(label + ' ' + Date.now()),
      label,
    )
    fixtures.push(id)
    return {id,url:entry+'#/creative/canvases/'+id}
  }
  const fresh = async (label, studio = false) => {
    const {id,url}=await project(label)
    await page.goto(url)
    await page.locator('.cc-canvas-controls').waitFor()
    if (studio) {
      const start = page.getByRole('button', { name: '新建摄影现场' })
      await start.waitFor()
      await shot('launch')
      await start.click()
    } else {
      await page.mouse.click(300, 400, { button: 'right' })
      await page
        .getByText('3D 场景', { exact: true })
        .filter({ visible: true })
        .and(page.locator(':not(.react-flow__node *)'))
        .last()
        .click()
    }
    const doc = await until(() =>
      page.evaluate(
        async (id) =>
          (await (await import('/src/shootexpo/data.ts')).fetchCanvas(id)).nodes.find(
            (n) => n.metadata.type_key === 'core.scene',
          )?.data.document_id,
        id,
      ),
    )
    if (!studio) await page.locator('.react-flow__node').first().dblclick()
    await page.locator(studio ? '.ph-startup' : '.cc-scene-editor').waitFor()
    console.log(url + '?rehearse=' + doc)
    return { doc, url, id }
  }
  try {
    await instrument?.(page)
    await page.goto(entry)
    assert.equal(page.url().split('#')[0], entry, '错误的演示库入口')
    await page.locator('.cc-canvas-controls,.bk-launch,.bk').first().waitFor()
    await run({ page, ph, btn, click, shot, ready, enter, read, until, fresh, project, errors, writes })
    assert.deepEqual(errors, [])
    console.log(name, '通过', writes.length, '次写入')
  } catch (e) {
    console.error(
      '捕获错误',
      errors,
      (await page.locator('[role=alert],.ph-error,.cc-editor-dialog').allInnerTexts().catch(()=>[])).join(' ').slice(-500),
    )
    await shot('failed')
    throw e
  } finally {
    try {
      if (fixtures.length && process.env.QA_KEEP_FIXTURES !== '1') {
        await page.evaluate(async (ids) => {
          const { projectList } = await import('/src/shootexpo/data.ts')
          const { post } = await import('/src/shootdemo/data.ts')
          const projects = await projectList()
          for (const canvasID of ids) {
            const project = projects.find((p) => p.default_canvas_id === canvasID && !p.archived)
            if (project)
              await post('/projects/' + project.id + '/archive', { expected_revision: project.revision })
          }
        }, fixtures)
      }
    } finally {
      await browser.close()
    }
  }
}
