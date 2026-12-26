import { chromium } from 'playwright'
import ts from 'typescript'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
const req = createRequire(import.meta.url)
const browser = await chromium.launch({ channel: 'chrome', args: ['--disable-gpu', '--disable-extensions'] })
try {
  const page = await browser.newPage()
  page.on('pageerror', (e) => console.log('pageerror', e.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.log('error', msg.text())
  })
  await page.route('**/*', (r) =>
    r.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="app"></div>' }),
  )
  await page.goto('https://fixture.invalid')
  if (!(await page.evaluate(() => typeof crypto.randomUUID === 'function')))
    throw Error('还原实际浏览器的安全上下文后再运行保存测试。')
  page.setDefaultTimeout(4000)
  const libs = {}
  for (const [alias, name, pkg] of [
    ['react', 'react', 'react'],
    ['react/jsx-runtime', 'react-jsx-runtime', 'react'],
    ['scheduler', 'scheduler', 'scheduler'],
    ['react-dom', 'react-dom', 'react-dom'],
    ['client', 'react-dom-client', 'react-dom'],
  ])
    libs[alias] = readFileSync(
      join(dirname(req.resolve(pkg + '/package.json')), 'cjs', name + '.production.js'),
      'utf8',
    )
  for (const name of ['editions.ts', 'usePlan.ts', 'Editor.tsx']) {
    const str = readFileSync('src/shootdemo/' + name, 'utf8')
    libs['./' + name] = ts.transpileModule(str, {
      fileName: name,
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    }).outputText
  }
  await page.evaluate((libs) => {
    const mods = {}
    const require = (id) => mods[id] ?? {}
    function mount([id, code]) {
      const exports = (mods[id] = {})
      new Function('exports', 'require', 'module', code)(exports, require, { exports })
    }
    Object.entries(libs).forEach((entry) => {
      if (!entry[0].startsWith('.')) mount(entry)
    })
    const React = mods.react
    const doc = (v, cue) => ({
      id: 'plan1',
      title: '对照策划',
      revision: String(v),
      unit_revs: { body: String(v) },
      plan: {
        order: ['M'],
        shots: [
          {
            id: 'M',
            name: '第1镜',
            scene: 'scene1',
            adopted: '2',
            marker: 'marker',
            still: '',
            cue,
            done: v > 2,
          },
        ],
        story: '第' + v + '版现场安排',
      },
    })
    let server = doc(2, '旧口令')
    const seen = []
    window.stats = () => ({ server, seen })
    window.change = () => {
      server = doc(3, '新口令（已拍）')
      window.dispatchEvent(new Event('focus'))
    }
    mods['../creative-scene/rig/attachmentRuntime.ts'] = { prepareAttached: (v) => v }
    mods['./data.ts'] = {
      readPlan: async () => structuredClone(server),
      writePlan: async (base, plan) => {
        const match = base.unit_revs.body === server.unit_revs.body
        seen.push({
          expected: base.unit_revs.body,
          actual: server.unit_revs.body,
          newCue: plan.shots[0].cue,
          match,
        })
        if (!match) throw Error('revision conflict')
        const next = doc(+server.revision + 1, '')
        server = { ...next, plan: structuredClone(plan) }
        return { revision: server.revision }
      },
      snapshot: async () => ({ revision: '2' }),
      atMarker: () => undefined,
    }
    mods['../creative-scene/api.ts'] = { readScene: async () => ({ revision: '2' }) }
    mods['../creative-canvas/editor/canvasEvents.ts'] = {
      onCanvasInvalidate: (fn) => {
        window.invalidate = fn
        return () => {}
      },
    }
    mods['../shootexpo/data.ts'] = {
      freeze: () =>
        new Promise((resolve) => {
          window.unfreeze = () => resolve('still_2')
        }),
    }
    mods['./useShotMode.ts'] = { useShotMode: () => ['clay'], storedFacts: (s) => s.facts }
    mods['./Sequence.tsx'] = { default: ({ plan }) => React.createElement('p', {}, plan.shots[0].cue) }
    mods['./board.ts'] = { boardFor: () => ({ refs: [] }), referenceOf: () => undefined }
    mods['lucide-react'] = new Proxy({}, { get: () => () => null })
    for (const id of ['./editions.ts', './usePlan.ts', './Editor.tsx']) mount([id, libs[id]])
    window.root = mods.client.createRoot(document.getElementById('app'))
    window.root.render(
      React.createElement(mods['./Editor.tsx'].default, {
        id: 'plan1',
        resultsOnly: true,
        canvas: { project_name: '外景', nodes: [] },
      }),
    )
  }, libs)
  const txt = () => page.locator('body').innerText()
  await page.getByText('旧口令', { exact: true }).waitFor()
  console.log('before', await txt())
  await page.getByText('保存采用图', { exact: true }).click()
  await page.waitForFunction(() => !!window.unfreeze)
  await page.evaluate(() => window.change())
  await page.getByText('新口令（已拍）', { exact: true }).waitFor()
  console.log('during', await txt())
  await page.evaluate(() => window.unfreeze())
  await page.waitForFunction(() => window.stats().seen.length > 0)
  const check = await page.evaluate(() => window.stats())
  if (
    check.server.plan.shots[0].clay !== 'still_2' ||
    !check.server.plan.shots[0].done ||
    check.server.plan.shots[0].cue !== '新口令（已拍）' ||
    check.server.plan.story !== '第3版现场安排'
  )
    throw Error(JSON.stringify(check))
  console.log('after', await txt(), JSON.stringify(await page.evaluate(() => window.stats())))
} finally {
  await browser.close()
}
