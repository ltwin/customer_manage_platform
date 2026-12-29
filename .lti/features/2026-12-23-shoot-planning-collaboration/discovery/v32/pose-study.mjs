// 手动研究样例。为六个阶段分别选了站位明确的内置资产，和产品 Agent 分开。
// 只运行于本机 V32，创建独立练习画布。禁止搜索、模型运行和生图。
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { mkdirSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
const require = createRequire(resolve('frontend/package.json'))
const { chromium } = require('playwright')
const { seed } = await import(pathToFileURL(resolve('frontend/scripts/shoot31-sample.mjs')))
const out = 'var/v32/qa/poses'
mkdirSync(out, { recursive: true })
const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] })
try {
  const page = await browser.newPage()
  await page.route('**/api/**', (r) =>
    r.request().method() === 'POST' && /\/(runs|generations|executions|search)(\/|$)/.test(r.request().url())
      ? r.abort()
      : r.continue(),
  )
  const canvas = await seed(page, '动作拆解 · 六个瞬间', 'v32')
  const url = 'http://127.0.0.1:8812/v32.html#/creative/canvases/' + canvas + '?review=1'
  await page.goto(url)
  await page.locator('.cc-canvas-controls').waitFor()
  const rows = await page.evaluate(async (canvas) => {
    const { prepareStudio } = await import('/src/shootpose/studio.ts')
    await prepareStudio()
    const { loadBody, female, male } = await import('/src/shootpose/body.ts')
    const { readBuiltin } = await import('/src/shootpose/builtin.ts')
    const { builtinPoses } = await import('/src/creative-scene/pose/builtin.ts')
    const { sequence } = await import('/src/shootbinding/sequence.ts')
    const { createScene } = await import('/src/shootpose/bridge.ts')
    const { tryPose, blankTake, whole, fit } = await import('/src/shootpose/frame.ts')
    const { syncGrip } = await import('/src/shootbinding/grip.ts')
    const { propIDs } = await import('/src/shootpose/props.ts')
    const { readScene } = await import('/src/creative-scene/api.ts')
    const { fetchCanvas } = await import('/src/shootexpo/data.ts')
    const { prepareAttached } = await import('/src/creative-scene/rig/attachmentRuntime.ts')
    const { draw } = await import('/src/shootdemo/draw.ts')
    const rig = await loadBody(female)
    const titles = ['蓄力', '突进', '挥砍', '格挡', '落地', '收势']
    const poses = ['wake', 'salute', 'cutback', 'protect', 'revenant', 'vow'].map((name, i) => {
      const id = 'pose_cosplay_' + name + '@1',
        entry = builtinPoses.find((p) => p.id === id)
      const take = syncGrip(rig, tryPose(rig, blankTake(), readBuiltin(entry), whole))
      // 共同画幅与焦距，按姿态保留观察侧并单独调整距离。
      take.lens = fit(rig, { ...take, lens: { ...take.lens, aspect: '3:2', mm: 42 } }, 1.12)
      return { name: titles[i] + ' · ' + entry.label, description: entry.label, id, take, original: take }
    })
    const layout = sequence(poses, { [female]: rig, [male]: await loadBody(male) })
    layout.realtime = true
    const name = '动作研究 · 右手持剑'
    const c = await fetchCanvas(canvas)
    const existing = c.nodes.find((n) => n.metadata.type_key === 'core.scene')
    const node = existing ?? (await createScene(canvas, name, layout)())
    const doc = await prepareAttached(await readScene(node.data.document_id))
    const out = []
    for (const [i, p] of poses.entries()) {
      const m = doc.scene.timeline.markers[i]
      if (!m || !m.name.includes(p.description)) throw Error('练习场景已改动，停止覆盖')
      const blob = await draw(doc, m.id, 'clay')
      const img = await new Promise((done, fail) => {
        const file = new FileReader()
        file.onload = () => done(file.result)
        file.onerror = fail
        file.readAsDataURL(blob)
      })
      out.push({ name: p.name, asset: p.id, model: propIDs[p.take.gear[0].kind], img })
    }
    return out
  }, canvas)
  writeFileSync(out + '/link', url)
  writeFileSync(
    out + '/index.html',
    '<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>定格练习</title><style>body{font:15px/1.6 system-ui;background:#1d2123;color:white;margin:3vw}h1{font-size:21px}section{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(340px,100%),1fr));gap:20px}img{width:100%;border-radius:6px}small{display:block;color:#acb6be}a{color:#a6e9d1}</style><h1>六个瞬间　/　剑与身体</h1><p>手选内置资产 · 保留各自观察侧，统一 3:2 与 42 mm。分别取景，不代表连贯动作或人体可行性。　<a href="' +
      url +
      '">打开共用场景所在画布 ↗</a></p><section>' +
      rows
        .map(
          (r) =>
            '<div><img alt="' +
            r.name +
            '" src="' +
            r.img +
            '"><b>' +
            r.name +
            '</b><small>' +
            r.asset +
            '　/　' +
            r.model +
            '</small></div>',
        )
        .join('') +
      '</section></html>',
  )
  await page.setViewportSize({ width: 1260, height: 852 })
  await page.goto(pathToFileURL(resolve(out, 'index.html')).href)
  await page.locator('img').evaluateAll((items) => Promise.all(items.map((i) => i.decode())))
  await page.screenshot({ path: out + '/sheet.jpg', quality: 92, fullPage: true })
  console.log(
    rows.map((r) => r.asset),
    url,
  )
} finally {
  await browser.close()
}
