// Explicit local exercise. Does not start a run, use a search API or generate media.
import { readFileSync } from 'node:fs'
import { demoURL } from '../src/shootdemo/entry.ts'
import { chromium } from 'playwright'
import { pathToFileURL } from 'node:url'
export const entry = 'http://127.0.0.1:8811/v31.html'
export async function seed(page, name = '近卫阿米娅 · 漫展场照', version = 'v31') {
  if (
    version !== 'v31' &&
    version !== 'v32' &&
    version !== 'v33' &&
    version !== 'v34' &&
    version !== 'v35' &&
    version !== 'v36' && version !== 'v37'
  )
    throw Error('未支持的演示版本')
  const entry = demoURL(version)
  const asset = (file) =>
    readFileSync(new URL('../../docs/prototypes/creative-workspace/' + file, import.meta.url))
  const card = JSON.parse(asset('v18/fixtures/amiya.json')).card
  const picture = 'data:image/png;base64,' + asset('v16/turnaround.png').toString('base64')
  await page.goto(entry)
  // V33 can resume directly in the last canvas; either shell has finished login.
  await page
    .locator(
      version === 'v33' || version === 'v34' || version === 'v35' || version === 'v36' || version === 'v37'
        ? '.cc-canvas-controls,.bk-launch,.bk'
        : '.bk-launch,.bk',
    )
    .first()
    .waitFor()
  return page.evaluate(
    async ({ name, card, picture, entry }) => {
      if (location.origin + location.pathname !== entry) throw Error('请核对演示端口')
      const { projectList, create, publish, fetchCanvas } = await import('/src/shootexpo/data.ts')
      const { cardCommands } = await import('/src/shootstudio/characters.ts')
      const { currentAccount } = await import('/src/creative-canvas/editor/api.ts')
      const existing = (await projectList()).find((p) => p.name === name)
      if (existing) return existing.default_canvas_id
      const canvas = await create(name)
      const blob = await (await fetch(picture)).blob()
      const source = await publish(
        new File([blob], '近卫阿米娅.png', { type: 'image/png' }),
        '近卫阿米娅 · 三视图',
      )
      await cardCommands(
        currentAccount(),
        canvas,
      )({
        canvas,
        card: {
          ...card,
          sources: [],
          views: [{ view: 'turnaround', provenance: 'generated', content_revision_id: source }],
        },
      })
      const doc = await fetchCanvas(canvas)
      if (!doc.nodes.some((n) => n.metadata.type_key === 'core.character')) throw Error('没有示例角色卡')
      return canvas
    },
    { name, card, picture, entry },
  )
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const page = await browser.newPage()
    await page.route('**/api/**', (r) =>
      r.request().method() === 'POST' && /\/(runs|executions|generations)(\/|$)/.test(r.request().url())
        ? r.abort()
        : r.continue(),
    )
    const id = await seed(page, process.argv[2])
    console.log(entry + '#/creative/canvases/' + id + '?review=1')
  } finally {
    await browser.close()
  }
}
