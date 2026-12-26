// Local V23, latest conversation with a completed, unsaved A/B audition.
// node scripts/shoot23-auditions.e2e.mjs <canvas-id> <run-id>
// Replay the recorded blocks only in this browser. Never submit a run or adopt a shot.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const [canvas, run] = process.argv.slice(2)
assert.match(canvas, /^cccv_[\w-]+$/)
assert.match(run, /^ccrn_[\w-]+$/)
const browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=metal'] })
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 940 } })
  page.setDefaultTimeout(15000)
  const errors = [],
    requests = []
  let failNext = false
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/api/**', (route) => {
    const request = route.request(),
      url = new URL(request.url())
    if (request.method() === 'POST' && /\/(runs|generations|executions)(\/|$)/.test(url.pathname)) {
      errors.push('unexpected submission')
      return route.abort()
    }
    if (url.pathname.endsWith('/v23/auditions') && url.searchParams.get('run') === run) {
      requests.push(url.searchParams.get('block'))
      if (failNext) {
        failNext = false
        return route.abort()
      }
    }
    return route.continue()
  })
  await page.goto('http://127.0.0.1:8803/v23.html#/creative/canvases/' + canvas)
  await page.getByRole('button', { name: '打开创作助手' }).click()
  const turn = page.locator('[data-run="' + run + '"]'),
    card = turn.locator('.pc-choices')
  const images = card.locator('img')
  const checkImages = async () => {
    await images.nth(1).waitFor()
    await images.evaluateAll(async (imgs) => Promise.all(imgs.map((img) => img.decode())))
    assert.equal(await images.count(), 2)
    assert.ok(
      await images.evaluateAll((imgs) => imgs.every((img) => img.naturalWidth > 0 && img.clientWidth > 0)),
    )
  }
  await checkImages()

  // Drop the historical result once so the live Results tree mounts BEFORE
  // the first tool completes. Keep the original run and network stream intact.
  const replay = (phase) =>
    page.evaluate(
      async ({ run, phase }) => {
        const { useAgentRuns } = await import('/src/creative-canvas/editor/agentRuns.ts')
        const state = useAgentRuns.getState(),
          view = state.runs[run]
        const trials = view.blocks.filter(
          (b) => b.payload.tool_key === 'audition_poses' && b.state === 'succeeded',
        )
        const end = view.blocks.indexOf(trials[0])
        const blocks = phase === 'before' ? view.blocks.slice(0, end) : view.blocks
        const override = {
          ...view,
          outdated: phase === 'reset',
          run: { ...view.run, state: 'running' },
          blocks,
        }
        useAgentRuns.setState({
          stopping: { ...state.stopping, [run]: phase === 'done' ? undefined : override },
        })
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
        return trials.at(-1).id
      },
      { run, phase },
    )

  const stream = async () => {
    await replay('reset')
    await card.waitFor({ state: 'detached' })
    await replay('before')
    await replay('trial')
    return replay('done')
  }
  const before = requests.length
  const last = await stream()
  await checkImages()
  assert.deepEqual(requests.slice(before), [last])
  failNext = true
  await stream()
  await turn.getByRole('button', { name: '重新加载试摆' }).click()
  await checkImages()
  assert.deepEqual(requests.slice(before), [last, last, last])
  await card.locator('.pc-grid button').nth(1).click()
  await card.getByRole('button', { name: '调整' }).click()
  await page.locator('.pc-camera').getByText('试摆 · B', { exact: true }).waitFor()
  assert.deepEqual(errors, [])
  console.log('历史打开、流式试摆、失败重试、选择 B 进入调整均通过')
} finally {
  await browser.close()
}
