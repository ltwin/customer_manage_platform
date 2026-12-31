// EXPO_DEMO=v38 node frontend/scripts/shoot38-sample.mjs
import { chromium } from 'playwright'
import { demoURL } from '../src/shootdemo/entry.ts'
import assert from 'node:assert/strict'
const version = process.env.EXPO_DEMO
if (!['v38', 'v39', 'v40', 'v41', 'v42'].includes(version)) throw Error('限定 V38 至 V42 独立演示库')
const entry = demoURL(version)
const browser = await chromium.launch({
  channel: process.env.QA_LIGHT_BROWSER === '1' ? undefined : 'chrome',
  args: process.env.QA_LIMIT_BROWSER === '1' ? ['--js-flags=--max-old-space-size=384 --max-semi-space-size=8', '--renderer-process-limit=2'] : [],
})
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
  page.on('response', async r=>{
    if(r.status()>=400 && r.url().endsWith('/commands'))console.error((await r.text()).slice(0,500))
  })
  await page.goto(entry)
  await page.locator('.cc-canvas-controls,.bk-launch,.bk').first().waitFor()
  const links = await page.evaluate(
    async ({ entry, name, demo }) => {
      if (location.origin + location.pathname !== entry) throw Error('入口不符')
      const { create, fetchCanvas, projectList } = await import('/src/shootexpo/data.ts')
      const { createScene } = await import('/src/shootpose/bridge.ts')
      const { convention } = await import('/scripts/shoot37-set.mjs')
      const projects = await projectList()
      const previous = (title) => projects.find((p) => !p.archived && p.name === title)?.default_canvas_id
      const prefix = entry + '#/creative/canvases/'
      const empty = demo + ' · 从空场开始'
      const blank = previous(empty) ?? (await create(empty))
      const old = previous(name)
      if (old) {
        const doc = (await fetchCanvas(old)).nodes.find((n) => n.metadata.type_key === 'core.scene')?.data
          .document_id
        if (!doc) throw Error('同名项目已被编辑，请另取名称')
        return { blank: prefix + blank, sample: prefix + old + '?rehearse=' + doc, created: false }
      }
      if (demo === 'V42') {
        const { buildSample } = await import('/scripts/shoot42-set.mjs')
        const canvas = await create(name)
        const { id, shots } = await buildSample(canvas)
        return { blank:prefix+blank, sample:prefix+canvas+'?rehearse='+id, created:true, shots }
      }
      // Reuse the same physical set, subject and light pairs as V37.
      const layout = demo === 'V41' || (demo === 'V40' && name.includes('跟踪')) ? await (await import('/scripts/shoot40-set.mjs')).trackingSet() : await convention()
      const titles = ['破阵 · 双手持剑', '横扫 · 低姿长幅', '蓄势 · 肩颈特写']
      layout.markers.forEach((m, i) => {
        m.name = titles[i]
        const camera = layout.objects.find((o) => o.id === m.camera_object_id)
        camera.name = m.name + ' · 机位'
      })
      layout.objects.find((o) => o.model?.builtin === 'body_female@1').name = '近卫 · 动作白模'
      const canvas = await create(name)
      const node = await createScene(canvas, '展馆长廊 · 持剑三镜', layout)()
      return {
        blank: prefix + blank,
        sample: prefix + canvas + '?rehearse=' + node.data.document_id,
        created: true,
      }
    },
    { entry, demo: version.toUpperCase(), name: process.argv[2] ?? version.toUpperCase() + ' · 近卫阿米娅场照 · ' + (version === 'v42' ? '一处场馆，三份现场' : version === 'v40' ? '灯光与构图跟踪' : '三镜持剑练习') },
  )
  assert.ok(
    links.sample.startsWith(entry + '#/creative/canvases/') && links.sample.includes('?rehearse=cwdoc_'),
  )
  console.log(JSON.stringify(links))
} finally {
  await browser.close()
}
