// EXPO_DEMO=v37 node frontend/scripts/shoot37-sample.mjs
import { chromium } from 'playwright'
import { demoURL } from '../src/shootdemo/entry.ts'
import assert from 'node:assert/strict'
if (process.env.EXPO_DEMO !== 'v37') throw Error('限定 V37 独立演示库')
const entry = demoURL('v37')
const browser = await chromium.launch({ channel: 'chrome' })
try {
  const page = await browser.newPage()
  await page.route('**/*', (r) => {
    const q = r.request(),
      url = q.url()
    if (!url.startsWith(new URL(entry).origin + '/') && !/^(blob|data):/.test(url)) return r.abort()
    if (q.method() === 'POST' && /\/(runs|executions|generations|social|search)(\/|$)/.test(url))
      return r.abort()
    return r.continue()
  })
  await page.goto(entry)
  await page.locator('.cc-canvas-controls,.bk-launch,.bk').first().waitFor()
  const links = await page.evaluate(
    async ({ entry, name }) => {
      if (location.origin + location.pathname !== entry) throw Error('入口不符')
      const { create, fetchCanvas, projectList } = await import('/src/shootexpo/data.ts')
      const { createScene } = await import('/src/shootpose/bridge.ts')
      const { convention } = await import('/scripts/shoot37-set.mjs')
      const projects = await projectList()
      const previous = (title) => projects.find((p) => !p.archived && p.name === title)?.default_canvas_id
      const prefix = entry + '#/creative/canvases/'
      const empty = 'V37 · 从空场开始'
      const blank = previous(empty) ?? (await create(empty))
      const old = previous(name)
      if (old) {
        const doc = (await fetchCanvas(old)).nodes.find((n) => n.metadata.type_key === 'core.scene')?.data
          .document_id
        if (!doc) throw Error('同名项目已被编辑，请另取名称')
        return { blank: prefix + blank, sample: prefix + old + '?rehearse=' + doc, created: false }
      }
      const layout = await convention()
      const canvas = await create(name)
      const node = await createScene(canvas, '展馆长廊 · 双灯三镜', layout)()
      return {
        blank: prefix + blank,
        sample: prefix + canvas + '?rehearse=' + node.data.document_id,
        created: true,
      }
    },
    { entry, name: process.argv[2] ?? 'V37 · 漫展试灯 · AD200 与 AD400Pro' },
  )
  assert.ok(
    links.sample.startsWith(entry + '#/creative/canvases/') && links.sample.includes('?rehearse=cwdoc_'),
  )
  console.log(JSON.stringify(links))
} finally {
  await browser.close()
}
