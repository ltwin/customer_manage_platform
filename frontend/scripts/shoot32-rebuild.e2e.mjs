// Exercise real local canvas commands (including deletion and undo). Supplier
// execution and selection persistence are intercepted for this isolated fixture.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { seed } from './shoot31-sample.mjs'
import { demoURL } from '../src/shootdemo/entry.ts'

const browser = await chromium.launch({ channel: 'chrome' })
try {
  const p = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  p.setDefaultTimeout(9000)
  const issues = [],
    sent = [],
    adds = [],
    prompts = []
  let state,
    active = false,
    watch = false,
    bumped = false,
    canvas
  p.on('pageerror', (e) => issues.push(e.message))
  await p.route('**/api/**', async (route) => {
    const req = route.request(),
      path = new URL(req.url()).pathname,
      post = req.method() === 'POST'
    const ok = (json) => route.fulfill({ json })
    if (path.endsWith('/fixture-card/detail'))
      return ok({ result: JSON.stringify({ questions: [{ question: '现场退距？' }] }) })
    if (path.endsWith('/v26/selection')) {
      if (post) {
        const value = req.postDataJSON()
        if (value.revision !== state.revision) issues.push('revision mismatch')
        state = { draft: value.draft, revision: value.revision + 1 }
      }
      return ok(state)
    }
    if (post && path.endsWith('/media-access-tickets')) {
      const id = req.postDataJSON().content_revision_id
      if (/^[AB][1-4]$/.test(id)) return ok({ url: '/src/shootset/examples/' + id + '.jpg' })
    }
    if (post && path.endsWith('/v16/estimate'))
      return ok({
        provider: 'BeatAPI',
        currency: 'USD',
        estimate_micros: bumped ? 94000 : 85000,
        upper_micros: bumped ? 94000 : 85000,
      })
    if (post && path.endsWith('/executions')) {
      const payload = req.postDataJSON().payload
      sent.push(payload)
      return ok({
        execution_id: 'fixture-' + sent.length,
        node_id: payload.node_id,
        canvas_id: canvas,
        state: 'queued',
      })
    }
    if (post && /\/(runs|agent-runs|executions|generations|social)(\/|$)/.test(path)) {
      issues.push('external request')
      return route.abort()
    }
    if (!post && path.includes('/executions/fixture-')) {
      const execution_id = path.split('/').at(-1)
      const index = Number(execution_id.split('-')[1]) - 1
      return ok({
        canvas_id: canvas,
        node_id: sent[index].node_id,
        execution_id,
        state: 'succeeded',
        apply_state: 'applied',
      })
    }
    const i = sent.findIndex((t) => path.endsWith('/nodes/' + t.node_id + '/versions'))
    if (i !== -1)
      return ok({
        items: [1, 2, 3, 4].map((n) => ({
          execution_id_snapshot: 'fixture-' + (i + 1),
          output_ordinal: n - 1,
          content_revision_id: (i === 0 ? 'A' : 'B') + n,
        })),
      })
    if (post && watch && path.endsWith('/commands')) {
      const op = req.postDataJSON().payload
      if (op.type === 'batch') adds.push(...op.actions.filter((a) => a.type === 'add_node'))
      if (op.type === 'save_prompt') prompts.push(op)
    }
    if (active && !post && path.endsWith('/canvases/' + canvas)) {
      const snapshot = await (await route.fetch()).json()
      const n = snapshot.nodes.find((n) => n.id === state.draft.jobs[0].node)
      if (n) Object.assign(n.status, { active_execution_id: 'on-canvas', generation_state: 'running' })
      return ok(snapshot)
    }
    return route.continue()
  })
  canvas = await seed(p, 'V32 · 删除重建 ' + Date.now(), 'v32')
  const initial = await p.evaluate(async (id) => {
    const { read } = await import('/src/creative-canvas/editor/api.ts')
    const { suggested, prepare } = await import('/src/shootset/jobs.ts')
    const rows = ['停步', '拔剑'].map((title, k) => ({
      title,
      id: 's' + k,
      method: '实拍',
      revision: 1,
      framing: '全身',
      aspect: k ? '2:3' : '21:9',
      beat: '移重心，肩髋反向。',
      mood: '坚定',
      pictures: [],
    }))
    const models = (await read('/generation/catalog')).models
    const orders = await prepare(
      id,
      models,
      rows,
      rows.map((r, i) => ({
        ...suggested(r, 'mj-v9'),
        text: 'Hand-edited prompt ' + i + ', long coat, low-angle shot.',
      })),
      [true, true],
    )
    return {
      rows,
      jobs: orders.map(({ job }, i) => ({
        ...job,
        done: true,
        outcome: 'failed',
        submitted: true,
        error: 'generation_failed',
        execution: 'old-' + i,
      })),
      count: orders[1].target.canvas.nodes.length,
    }
  }, canvas)
  state = { draft: { subject: '展厅', rows: initial.rows, jobs: initial.jobs, stage: 'plan' }, revision: 1 }
  const panel = p.locator('#recovery')
  const mount = async () => {
    await p.locator('.cc-canvas-controls').waitFor()
    await p.evaluate(async (id) => {
      window.refreshFixture = await (await import('/scripts/shoot32-recovery-ui.tsx')).install(id, true)
    }, canvas)
    await panel.waitFor()
  }
  await p.goto(demoURL('v32') + '#/creative/canvases/' + canvas + '?review=1')
  await mount()
  const refresh = () => p.evaluate(() => window.refreshFixture())
  const change = async (id, undo = false) =>
    p.evaluate(
      async ({ canvas, id, undo }) => {
        const { post } = await import('/src/shootdemo/data.ts')
        const { graphReadSet } = await import('/src/creative-canvas/editor/graph.ts')
        const { fetchCanvas } = await import('/src/shootexpo/data.ts')
        const c = await fetchCanvas(canvas)
        const command = undo
          ? { type: 'undo', change_id: id, read_set: c.changes.find((x) => x.id === id).read_set }
          : {
              type: 'batch',
              expected_topology_revision: c.topology_revision,
              read_set: graphReadSet(c),
              actions: [{ type: 'remove_nodes', node_ids: [id] }],
            }
        const result = await post('/canvases/' + canvas + '/commands', command)
        await window.refreshFixture()
        return result.change_id
      },
      { canvas, id, undo },
    )
  const retry = panel.getByRole('button', { name: /重试第 01 镜/ })
  const rebuild = panel.getByRole('button', { name: /重建并生成第 01 镜/ })
  await retry.waitFor()
  active = true
  await refresh()
  await panel.getByText('初稿生成中', { exact: true }).waitFor()
  assert.equal(await retry.count(), 0)
  active = false
  await refresh()
  await retry.waitFor()
  const removed = await change(initial.jobs[0].node)
  await rebuild.waitFor()
  await change(removed, true)
  await retry.waitFor()
  assert.equal(await rebuild.count(), 0)
  await change(initial.jobs[0].node)
  await rebuild.waitFor()
  assert.equal(sent.length, 0)
  watch = true
  if (process.env.QA_SHOTS) await panel.screenshot({ path: process.env.QA_SHOTS + '/deleted-card.png' })
  await rebuild.evaluate((n) => {
    n.click()
    n.click()
  })
  await panel.getByText('初稿生成中', { exact: true }).waitFor()
  assert.equal(await p.getByRole('dialog').count(), 0)
  assert.equal(sent.length, 1)
  assert.equal(adds.length, 1)
  assert.equal(prompts.length, 1)
  assert.notEqual(adds[0].node_id, initial.jobs[0].node)
  assert.equal(sent[0].node_id, adds[0].node_id)
  assert.equal(sent[0].node_id, prompts[0].node_id)
  assert.equal(prompts[0].text, initial.jobs[0].prompt)
  assert.deepEqual(prompts[0].parameters, initial.jobs[0].parameters)
  assert.equal(prompts[0].model_key, 'mj-v9')
  await panel.getByText('继续选片').click()
  const desk = p.getByRole('dialog', { name: '核对分镜' })
  await desk.locator('.art-tab button').first().click()
  await desk.locator('.art-choice').nth(3).waitFor()
  await desk.locator('.art-choice').nth(2).click()
  await desk.getByRole('button', { name: '关闭' }).click()
  assert.equal(state.draft.rows[0].chosen, 'A3')
  // A price change pauses this attempt. Refreshing and retrying must
  // reuse the already-created draft and leave the other choice intact.
  await change(initial.jobs[1].node)
  bumped = true
  await panel.getByText('继续选片').click()
  await desk.getByRole('button', { name: /重建并生成第 02 镜/ }).click()
  await desk.getByText(/报价已变更/).waitFor()
  assert.equal(sent.length, 1)
  assert.equal(adds.length, 2)
  await p.reload()
  await mount()
  bumped = false
  await panel.getByRole('button', { name: /重试第 02 镜/ }).click()
  await panel.getByText('初稿生成中', { exact: true }).waitFor()
  assert.equal(sent.length, 2)
  assert.equal(adds.length, 2)
  assert.equal(prompts.length, 2)
  assert.equal(sent[1].node_id, adds[1].node_id)
  assert.equal(prompts[1].text, initial.jobs[1].prompt)
  assert.deepEqual(prompts[1].parameters, initial.jobs[1].parameters)
  assert.equal(state.draft.rows[0].chosen, 'A3')
  await panel.locator('.rs-job').waitFor({ state: 'detached' })
  const count = await p.evaluate(
    async (id) => (await (await import('/src/shootexpo/data.ts')).fetchCanvas(id)).nodes.length,
    canvas,
  )
  assert.equal(count, initial.count)
  assert.deepEqual(issues, [])
  console.log(
    'Deleted, restored, active, rebuilt with saved parameters, double click, price change + reload, choices preserved. No supplier calls.',
  )
} finally {
  await browser.close()
}
