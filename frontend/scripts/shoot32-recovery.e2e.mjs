// Local QA only. Mock the supplier boundary, never submit an execution to the server.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { seed } from './shoot31-sample.mjs'
import { demoURL } from '../src/shootdemo/entry.ts'
const browser = await chromium.launch({ channel: 'chrome' })
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 980 } })
  const errors = []
  page.setDefaultTimeout(10500)
  page.on('pageerror', (e) => errors.push(e.message))
  let paid = 0,
    output = '',
    canvas = '',
    original = '',
    latest = 'task0',
    changed = false,
    price = 85000,
    preflight = 'failed'
  const operations = []
  let recovering = ''
  const prompt = 'Low-angle shot. A figure in a long coat, one hand raised.'
  const rows = ['停步', '回望'].map((title, i) => ({
    title,
    id: 's' + i,
    revision: 1,
    method: '实拍',
    aspect: i ? '2:3' : '21:9',
    framing: '全身',
    beat: '肩线倾斜，视线移向左上方。',
    mood: '沉静',
    pictures: i
      ? [1, 2, 3, 4].map((n) => ({ source: 'B' + n, label: '02·' + n, origin: 'MJ', revision: 1 }))
      : [],
    chosen: i ? 'B3' : undefined,
  }))
  const jobs = rows.map((r, i) => ({
    id: r.id,
    node: 'node' + i,
    execution: 'task' + i,
    submitted: true,
    done: !!i,
    label: '0' + (i + 1),
    model: 'Midjourney V9',
    prompt,
    revision: 1,
    aspect: r.aspect,
    quantity: 4,
    estimate: 85000,
  }))
  let state = { draft: { subject: '展厅', rows, jobs, stage: 'plan' }, revision: 1 }
  const questions = [
    {
      question: '这组照片怎么组织？',
      options: [
        { label: '自由分镜', description: '每一镜都能尝试不同的姿态。', recommended: true },
        { label: '剧情组图', description: '从停步到回望，动作前后衔接。' },
      ],
    },
    {
      question: '现场有道具剑吗？',
      options: [{ label: '有实物' }, { label: '后期添加' }, { label: '不使用' }],
    },
    { question: '还有什么场地限制？' },
  ]
  await page.route('**/api/**', async (route) => {
    const req = route.request(),
      path = new URL(req.url()).pathname,
      post = req.method() === 'POST'
    const ok = (json) => route.fulfill({ json })
    if (path.endsWith('/fixture-card/detail')) return ok({ result: JSON.stringify({ questions }) })
    if (path.endsWith('/v26/selection')) {
      if (post) {
        const value = req.postDataJSON()
        if (state.revision !== value.revision) errors.push('revision')
        state = { draft: value.draft, revision: state.revision + 1 }
      }
      return ok(state)
    }
    if (path.endsWith('/media-access-tickets') && post) {
      const id = req.postDataJSON().content_revision_id
      if (/^[AB][1-4]$/.test(id)) return ok({ url: '/src/shootset/examples/' + id + '.jpg' })
    }
    if (path.endsWith('/v16/estimate') && post) {
      return ok({ currency: 'USD', estimate_micros: price, upper_micros: price, provider: 'BeatAPI' })
    }
    if (original && path.endsWith('/canvases/' + canvas) && !post) {
      const live = await (await route.fetch()).json()
      const n = live.nodes.find((n) => n.id === original)
      if (changed) n.prompt.text += ' Edited.'
      n.status = {
        ...n.status,
        generation_state: preflight,
        error: 'generation_failed',
        latest_execution_id: latest,
        active_execution_id: preflight === 'running' ? latest : null,
      }
      return ok(live)
    }
    if (original && path.endsWith('/commands') && post) {
      errors.push('retry tried to modify canvas')
      return route.abort()
    }
    if (recovering && path.endsWith('/operations/' + recovering)) {
      return ok({
        operation_type: 'canvas.submit_generation',
        operation_id: recovering,
        result_kind: 'node_execution',
        result_id: latest,
        response: { execution_id: latest, node_id: original, canvas_id: canvas },
      })
    }
    if (path.endsWith('/executions') && post) {
      paid++
      const op = req.postDataJSON()
      operations.push(op.operation_id)
      output = op.payload.node_id
      if (output !== original) errors.push('wrong node')
      latest = paid === 1 ? 'task1' : 'mock'
      if (paid === 2) {
        recovering = op.operation_id
        return route.abort('failed')
      }
      return ok({ execution_id: latest, canvas_id: canvas, node_id: output, state: 'queued' })
    }
    if (post && /\/(agent-runs|runs|generations|executions|social|messages)(\/|$)/.test(path)) {
      errors.push(path)
      return route.abort()
    }
    if (path.endsWith('/executions/task0') || path.endsWith('/executions/task1'))
      return ok({
        canvas_id: canvas,
        node_id: original,
        execution_id: path.split('/').at(-1),
        state: 'failed',
        error: 'generation_failed',
      })
    if (path.endsWith('/executions/mock'))
      return ok({
        canvas_id: canvas,
        node_id: output,
        execution_id: 'mock',
        state: 'succeeded',
        apply_state: 'applied',
      })
    if (output && path.endsWith('/nodes/' + output + '/versions'))
      return ok({
        items: [
          { execution_id_snapshot: 'older', output_ordinal: 0, content_revision_id: 'other' },
          ...[3, 1, 0, 2].map((i) => ({
            output_ordinal: i,
            content_revision_id: 'A' + (i + 1),
            execution_id_snapshot: 'mock',
          })),
        ],
      })
    return route.continue()
  })
  canvas = await seed(page, 'V32 · 单镜恢复 ' + Date.now(), 'v32')
  // Only the initial order may create a node. Install the supplier failure
  // on this real draft, then reject all canvas commands for the entire retry.
  const baseline = await page.evaluate(
    async ({ canvas, row, prompt }) => {
      const { prepare, suggested } = await import('/src/shootset/jobs.ts')
      const { read } = await import('/src/creative-canvas/editor/api.ts')
      const models = (await read('/generation/catalog')).models
      const [order] = await prepare(
        canvas,
        models,
        [row],
        [{ ...suggested(row, 'mj-v9'), text: prompt }],
        [true],
      )
      return { job: order.job, count: order.target.canvas.nodes.length }
    },
    { canvas, row: rows[0], prompt },
  )
  original = baseline.job.node
  Object.assign(jobs[0], baseline.job)
  const panel = page.locator('#recovery')
  const load = async () => {
    await page.locator('.cc-canvas-controls').waitFor()
    await page.evaluate(async (id) => (await import('/scripts/shoot32-recovery-ui.tsx')).install(id), canvas)
    await panel.waitFor()
  }
  await page.goto(demoURL('v32') + '#/creative/canvases/' + canvas + '?review=1')
  await load()
  const card = panel.locator('.cc-question')
  assert(await card.getByText('下一题').isDisabled())
  await card.getByText('剧情组图').click()
  await card.getByText('下一题').click()
  await card.getByText('后期添加').click()
  await card.getByText('上一题').click()
  assert(await card.getByRole('radio').nth(1).isChecked())
  await card.getByText('下一题').click()
  await card.getByText('下一题').click()
  await card.getByLabel('自己填写').fill('退距三米')
  await card.getByText('发送回答').click()
  assert.deepEqual(JSON.parse(await panel.getAttribute('data-answer')), {
    skill: 'fixture-light',
    conversation: 'fixture-room',
    submit: true,
    text: '我的回答\n这组照片怎么组织？　剧情组图\n现场有道具剑吗？　后期添加\n还有什么场地限制？　退距三米',
  })
  await panel.getByText('初稿生成失败', { exact: true }).waitFor()
  assert.equal(paid, 0)
  if (process.env.QA_SHOTS) await panel.screenshot({ path: process.env.QA_SHOTS + '/retry-card.png' })
  const button = panel.getByRole('button', { name: '重试第 01 镜' })
  assert.match(await button.innerText(), /0.085/)
  preflight = 'running'
  await button.click()
  await panel.getByText(/原节点正在生成/).waitFor()
  preflight = 'failed'
  changed = true
  await button.click()
  await panel.getByText(/已保留手改/).waitFor()
  changed = false
  price = 130000
  await button.click()
  await panel.getByText(/报价已变更/).waitFor()
  assert.equal(paid, 0)
  assert.equal(state.draft.jobs.length, 2)
  price = 85000
  await page.reload()
  await load()
  // An older card can point to a failure followed by an equally failed
  // retry from the editor. It still owns the prior browser receipt.
  await page.evaluate(
    async ({ id, original }) => {
      const { approvalKey, remember } = await import('/src/shootgeneration/approval.ts')
      remember(approvalKey(id, original), {
        operation: { operation_id: 'initial', payload: { node_id: original } },
        output: original,
        execution: 'task0',
        offer: 's0',
      })
    },
    { id: canvas, original },
  )
  latest = 'manual-attempt'
  await button.evaluate((n) => {
    n.click()
    n.click()
  })
  await panel.getByText('初稿生成中', { exact: true }).waitFor()
  assert.equal(paid, 1)
  assert.equal(await page.getByRole('dialog').count(), 0)
  await panel.getByText('初稿生成失败', { exact: true }).waitFor()
  assert.equal(state.draft.jobs[2].execution, 'task1')
  await panel.getByText('继续选片').click()
  const desk = page.getByRole('dialog', { name: '核对分镜' })
  await desk.getByRole('button', { name: '重试第 01 镜' }).click()
  await desk.getByText('初稿生成中', { exact: true }).first().waitFor()
  assert.equal(paid, 2)
  assert.equal(output, original)
  assert.equal(new Set(operations).size, 2)
  assert.equal(await page.getByRole('dialog').count(), 1)
  await desk.locator('.art-tab button').nth(1).click()
  await desk.locator('.art-choice').nth(1).click()
  await desk.locator('.art-tab button').first().click()
  await desk.locator('.art-choice').nth(3).waitFor()
  assert.deepEqual(
    state.draft.rows[0].pictures.map((p) => p.source),
    ['A1', 'A2', 'A3', 'A4'],
  )
  assert.equal(state.draft.rows[1].chosen, 'B2')
  assert.deepEqual(
    state.draft.jobs.filter((j) => j.id === 's0').map((j) => [j.node, j.execution, j.prompt]),
    ['task0', 'task1', 'mock'].map((exec) => [original, exec, prompt]),
  )
  assert.equal(
    await page.evaluate(
      async (id) => (await (await import('/src/shootexpo/data.ts')).fetchCanvas(id)).nodes.length,
      canvas,
    ),
    baseline.count,
  )
  await desk.locator('.art-choice').nth(3).click()
  await desk.getByRole('button', { name: '关闭' }).click()
  await page.waitForFunction(() => !document.querySelector('#recovery .rs-job'))
  await page.reload()
  await load()
  await panel.getByRole('button', { name: '继续选片' }).click()
  await desk.locator('.art-choice').nth(3).waitFor()
  assert.equal(await desk.locator('.art-choice').nth(3).getAttribute('aria-pressed'), 'true')
  assert.equal(state.draft.rows[1].chosen, 'B2')
  assert.equal(paid, 2)
  await desk.getByRole('button', { name: '关闭' }).click()
  await page.setViewportSize({ width: 390, height: 850 })
  assert(await card.evaluate((n) => n.scrollWidth <= n.clientWidth))
  if (process.env.QA_SHOTS) await panel.screenshot({ path: process.env.QA_SHOTS + '/ask-card.png' })
  assert.deepEqual(errors, [])
  console.log(
    'ask_user, blocked changed price/draft/running, double click, 2 retries on 1 node, lost receipt recovery, selection + reload OK',
  )
} finally {
  await browser.close()
}
