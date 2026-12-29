import { currentAccount, read, send } from '../creative-canvas/editor/api.ts'
import { graphReadSet } from '../creative-canvas/editor/graph.ts'
import {
  isPromptDraftDirty,
  type GenerationCatalog,
  promptFromNode,
  type Prompt,
  type Versions,
  type Execution,
} from '../creative-canvas/editor/generation.ts'
import { estimate } from '../shootgeneration/useDraft.ts'
import {
  approve,
  loadApproval,
  approvalKey,
  recoverExecution,
  type Target,
} from '../shootgeneration/approval.ts'
import type { Model, Quote } from '../shootgeneration/parameters.ts'
import { add, fetchCanvas } from '../shootexpo/data.ts'
import { post } from '../shootdemo/data.ts'
import { receive, type Job, type Row, type SetDraft } from './group.ts'
import { referencePrompt } from './optics.ts'
import { intentStudio } from '../shootbinding/version.ts'
import { storyboardPrompt } from './mjDraft.ts'
import { currentJob, nodeFor, recovery, retryable } from './jobState.ts'
import { numberLabel } from './choices.ts'

export type Order = { job: Job; target: Target }
export function suggested(s: Row, model: string): Prompt {
  const text = intentStudio && model === 'mj-v9' ? storyboardPrompt(s) : referencePrompt(s)
  return {
    type: 'save_prompt',
    action_key: 'gateway.generation',
    node_id: '',
    expected_topology_revision: '0',
    expected_draft_revision: null,
    read_set: [],
    model_key: model,
    text,
    parameters: { aspect_ratio: s.aspect, ...(model === 'mj-v9' ? { quality: 'hd' } : {}) },
    references: [],
  }
}
export async function prepare(
  canvas: string,
  models: Model[],
  rows: Row[],
  forms: Prompt[],
  selected: boolean[],
) {
  const account = currentAccount()
  if (!account) throw Error('请重新登录')
  const indices = rows.flatMap((_, i) => (selected[i] ? [i] : []))
  for (const i of indices) {
    const f = forms[i]
    if (!f.text.trim() || !f.parameters.aspect_ratio || !models.some((m) => m.key === f.model_key))
      throw Error('请确认提示词、画幅与模型')
    if (
      f.model_key === 'mj-v9' &&
      (/https?:|www\.|--(?:ar|aspect|quality|q|v|version|cref|oref|sref|iw|video|repeat|r|p|profile)\b/i.test(
        f.text,
      ) ||
        [...f.text.split('--')[0]].length > 1024 ||
        [...f.text].length > 2048)
    )
      throw Error('V9 请用纯文字，正文最多 1024 字，画幅、画质在选项里设置。')
  }
  const placed = await add(
    await fetchCanvas(canvas),
    indices.map((i) => ({
      type: 'core.image',
      title: numberLabel(i) + ' · ' + rows[i].title + ' · 构图参考',
    })),
    true,
  )
  const orders: Order[] = []
  for (const [j, i] of indices.entries()) {
    const draft = forms[i],
      row = rows[i],
      model = models.find((m) => m.key === draft.model_key)!
    const c = await fetchCanvas(canvas)
    await post('/canvases/' + canvas + '/commands', {
      ...draft,
      node_id: placed[j].id,
      expected_topology_revision: c.topology_revision,
      read_set: graphReadSet(c),
    })
    const fresh = await fetchCanvas(canvas)
    const node = fresh.nodes.find((n) => n.id === placed[j].id)!
    const prompt = promptFromNode(fresh, node)
    if (
      prompt.model_key !== model.key ||
      prompt.text !== draft.text ||
      prompt.references.length ||
      prompt.parameters.aspect_ratio !== draft.parameters.aspect_ratio
    )
      throw Error('草稿发生变化，先核对画布')
    const quote = await estimate(account, fresh, node, model)
    orders.push(orderFor(row, i, fresh, node, model, prompt, quote))
  }
  return orders
}

function orderFor(
  row: Row,
  index: number,
  canvas: Target['canvas'],
  node: Target['node'],
  model: Model,
  prompt: Prompt,
  quote: Quote,
): Order {
  return {
    job: {
      id: row.id,
      revision: row.revision,
      node: node.id,
      label: numberLabel(index),
      model: model.label,
      modelKey: model.key,
      aspect: String(prompt.parameters.aspect_ratio),
      quantity: model.key === 'mj-v9' ? 4 : Number(prompt.parameters.count ?? 1),
      estimate: quote.estimate_micros,
      quote,
      prompt: prompt.text,
      parameters: prompt.parameters,
    },
    target: {
      canvas,
      node,
      model,
      prompt,
      quote,
      offer: { purpose: 'media', id: node.id, run: '', block: row.id },
    },
  }
}

export async function runOrders(orders: Order[], persist: (job: Job) => void) {
  for (const { job, target } of orders) {
    let attempt = job
    try {
      const entry = await approve(target, (operation) => {
        attempt = { ...job, submitted: true, operation }
        persist(attempt)
      })
      persist({ ...attempt, execution: entry.execution })
    } catch (e) {
      // Validation/lock failures predate the new operation. Never poll the
      // previous receipt as though it belonged to the retry.
      if (!attempt.operation && target.node.status.latest_execution_id) throw e
      const receipt = loadApproval(approvalKey(target.canvas.id, job.node))
      const rejected = !attempt.operation || !receipt
      const uncertain = !rejected && receipt?.operation.operation_id !== attempt.operation
      persist({
        ...attempt,
        done: rejected || uncertain,
        outcome: rejected ? 'failed' : uncertain ? 'unknown' : undefined,
        error: (e as Error).message,
      })
    }
  }
}
type Readback = { g: SetDraft; job: Job }
export async function readJob(canvas: string, j: Job, g: SetDraft): Promise<Readback> {
  let execution = j.execution
  if (!execution) {
    const key = approvalKey(canvas, j.node)
    const entry = loadApproval(key)
    if (!entry || (j.operation && entry.operation.operation_id !== j.operation))
      return {
        g,
        job: {
          ...j,
          done: true,
          outcome: 'unknown',
          error: j.error || '当前设备未查到回执，请先核对画布记录',
        },
      }
    execution = entry.execution ?? (await recoverExecution(canvas, key, entry)).execution
  }
  const result = await read<Execution>('/canvases/' + canvas + '/executions/' + execution)
  if (result.canvas_id !== canvas || result.node_id !== j.node || result.execution_id !== execution)
    throw Error('回执不匹配')
  if (result.state === 'failed' || result.state === 'cancelled') {
    const outcome = result.error === 'generation_unverified' ? 'unknown' : result.state
    return {
      g,
      job: {
        ...j,
        execution,
        done: true,
        outcome,
        error: result.error || (outcome === 'cancelled' ? '已取消' : 'generation_failed'),
      },
    }
  }
  if (result.state !== 'succeeded')
    return { g, job: { ...j, execution, done: false, outcome: undefined, error: undefined } }
  if (j.resume) return importResults(canvas, j, g, false)
  if (result.apply_state === 'expired' || result.apply_state === 'discarded')
    return {
      g,
      job: {
        ...j,
        execution,
        done: true,
        outcome: 'failed',
        error: result.apply_state === 'expired' ? 'generation_timeout' : 'generation_not_applied',
      },
    }
  const versions = await read<Versions>('/canvases/' + canvas + '/nodes/' + j.node + '/versions')
  const pics = versions.items
    .filter((v) => v.execution_id_snapshot === execution)
    .sort((a, b) => (a.output_ordinal ?? 0) - (b.output_ordinal ?? 0))
  if (!pics.length) throw Error('等待结果入库，请继续查询')
  const next = receive(
    g,
    j.id,
    j.revision,
    pics.map((v, i) => ({
      source: v.content_revision_id,
      label: j.label + '·' + ((v.output_ordinal ?? i) + 1),
      origin: j.model + ' ' + j.aspect,
      revision: j.revision,
    })),
  )
  return {
    g: next,
    job: {
      ...j,
      execution,
      done: true,
      outcome: pics.length === j.quantity ? 'ready' : 'partial',
      error: pics.length === j.quantity ? '' : '部分图片未取回，请检查画布任务',
    },
  }
}

export async function importResults(canvas: string, job: Job, g: SetDraft, resume = true): Promise<Readback> {
  if (!job.execution) throw Error('请先核对原任务回执')
  const path = '/v26/results?' + new URLSearchParams({ canvas, execution: job.execution, node: job.node })
  type Outputs = { source: string; index: number }[]
  const results = resume
    ? await send<Outputs>(currentAccount()!, path, '{}', crypto.randomUUID())
    : await read<Outputs>(path)
  const next = receive(
    g,
    job.id,
    job.revision,
    results.map(({ source, index }) => ({
      source,
      label: job.label + '·' + (index + 1),
      origin: job.model + ' ' + job.aspect,
      revision: job.revision,
    })),
  )
  const complete = results.length >= job.quantity
  return {
    g: next,
    job: {
      ...job,
      resume: !complete && resume,
      done: complete || !resume,
      outcome: complete ? 'ready' : resume ? undefined : 'partial',
      error: complete || resume ? undefined : 'partial_import',
    },
  }
}

type ReserveNode = (replacement: Job) => Promise<void>

// Only an explicit rebuild may create a node. Record its ID first, so a lost
// response, a quote change or a refresh can resume on that same node.
async function rebuildDraft(
  live: Target['canvas'],
  row: Row,
  index: number,
  job: Job,
  model: Model,
  reserve: ReserveNode,
) {
  if (
    live.archived ||
    row.aspect !== job.aspect ||
    !job.prompt.trim() ||
    (job.modelKey ? job.modelKey !== model.key : !/midjourney|mj[ -]?v?9/i.test(job.model))
  )
    throw Error('无法核对原来的 MJ 参数，未重建。')
  const parameters = job.parameters ?? { aspect_ratio: job.aspect, quality: 'hd' }
  if (parameters.aspect_ratio !== row.aspect) throw Error('画幅与脚本不一致，未重建。')
  const existing = nodeFor(job, live.nodes)
  const id = existing?.id ?? 'cwnode_' + crypto.randomUUID()
  if (!existing) {
    await reserve({ ...job, replacementNode: id })
    await add(
      live,
      [{ type: 'core.image', nodeID: id, title: numberLabel(index) + ' · ' + row.title + ' · 构图参考' }],
      true,
    )
  }
  const fresh = await fetchCanvas(live.id)
  const blank = fresh.nodes.find((n) => n.id === id)
  if (
    !blank ||
    blank.metadata.type_key !== 'core.image' ||
    blank.prompt ||
    blank.content ||
    blank.status.latest_execution_id ||
    blank.status.active_execution_id
  )
    throw Error('重建的节点已变化，未覆盖画布内容。')
  await post('/canvases/' + live.id + '/commands', {
    ...suggested(row, model.key),
    node_id: id,
    text: job.prompt,
    parameters,
    expected_topology_revision: fresh.topology_revision,
    read_set: graphReadSet(fresh),
  })
  const saved = await fetchCanvas(live.id)
  return { live: saved, node: saved.nodes.find((n) => n.id === id) }
}

export async function retryOrder(
  canvas: string,
  g: SetDraft,
  job: Job,
  reserve?: ReserveNode,
): Promise<Order> {
  const account = currentAccount()
  const row = g.rows.find((r) => r.id === job.id)
  if (!account || !row || currentJob(g, row) !== job || !retryable(job)) throw Error('请核对最新的分镜记录。')
  const [snapshot, catalog] = await Promise.all([
    fetchCanvas(canvas),
    read<GenerationCatalog>('/generation/catalog'),
  ])
  const model = catalog.models.find((m) => m.kind === 'image' && m.key === 'mj-v9')
  if (!model) throw Error('Midjourney V9 暂不可用。')
  const previous = nodeFor(job, snapshot.nodes)
  const plan = recovery(job, snapshot.nodes)
  if (plan.busy) throw Error('原节点正在生成，请等待完成。')
  if (!plan.action) throw Error(plan.title + '，未重新提交。')
  if (!previous && !reserve) throw Error('原节点已删除，请点击「重建并生成」。')
  const resumeBlank = previous && job.replacementNode === previous.id && !previous.prompt
  const { live, node } =
    (!previous || resumeBlank) && reserve
      ? await rebuildDraft(snapshot, row, g.rows.indexOf(row), job, model, reserve)
      : { live: snapshot, node: previous }
  if (!node?.prompt) throw Error('草稿已移除，未覆盖原节点。')
  if (node.id !== job.node && (node.status.latest_execution_id || node.status.active_execution_id))
    throw Error('重建的节点已有任务，未重复提交。')
  if (
    node.id === job.node &&
    job.execution &&
    (!node.status.latest_execution_id || !retryable((await readJob(canvas, job, g)).job))
  )
    throw Error('无法核对原任务的失败状态，请检查画布。')
  const prompt = promptFromNode(live, node)
  if (
    job.aspect !== row.aspect ||
    prompt.parameters.aspect_ratio !== job.aspect ||
    isPromptDraftDirty(node, {
      model_key: model.key,
      text: job.prompt,
      parameters: job.parameters ?? { aspect_ratio: job.aspect, quality: 'hd' },
      references: [],
    })
  )
    throw Error('原节点的提示词、参数或参考已修改。已保留手改，请在画布核对。')
  const quote = await estimate(account, live, node, model)
  if (quote.estimate_micros == null) throw Error('暂时无法核对费用，未重新提交。')
  const order = orderFor(row, g.rows.indexOf(row), live, node, model, prompt, quote)
  if (node.id === job.node) order.target.retryOf = job.execution
  return order
}

export function sameRetryPrice(job: Job, quote: Quote, shown = job.quote) {
  if (shown)
    return (
      shown.provider === quote.provider &&
      shown.currency === quote.currency &&
      shown.estimate_micros === quote.estimate_micros &&
      shown.upper_micros === quote.upper_micros
    )
  // Legacy MJ cards stored only the displayed USD estimate.
  return (
    job.estimate != null &&
    quote.currency === 'USD' &&
    quote.provider === 'BeatAPI' &&
    quote.estimate_micros === job.estimate &&
    (quote.upper_micros == null || quote.upper_micros <= job.estimate)
  )
}

// Only attach an explicit selection. Titles and order are not evidence that a
// separate node belongs to a shot. Query all alternatives for that execution.
export function canvasBatches(nodes: Target['node'][], g: SetDraft) {
  return nodes.filter(
    (n) =>
      n.content?.kind === 'image' &&
      n.status.generation_state === 'succeeded' &&
      n.status.latest_execution_id &&
      (n.version_summary?.main_model_key ?? n.prompt?.model_key) === 'mj-v9' &&
      !g.jobs?.some((j) => j.execution === n.status.latest_execution_id),
  )
}
export async function attachBatch(canvas: string, g: SetDraft, job: Job, node: Target['node']) {
  const live = await fetchCanvas(canvas)
  const selected = canvasBatches(live.nodes, g).find(
    (n) => n.id === node.id && n.status.latest_execution_id === node.status.latest_execution_id,
  )
  const row = g.rows.find((r) => r.id === job.id)
  if (!selected || !row || currentJob(g, row)?.node !== job.node)
    throw Error('图片或分镜已变化，请重新选择。')
  const result = await readJob(
    canvas,
    {
      id: row.id,
      revision: row.revision,
      label: numberLabel(g.rows.indexOf(row)),
      model: 'MJ · 画布补入',
      aspect: String(selected.prompt?.parameters.aspect_ratio ?? row.aspect),
      quantity: 4,
      node: selected.id,
      execution: selected.status.latest_execution_id!,
      prompt: selected.prompt?.text ?? '',
      estimate: null,
    },
    g,
  )
  if (!result.job.done || (result.job.outcome !== 'ready' && result.job.outcome !== 'partial'))
    throw Error('这批图片暂不可用，请核对画布。')
  return { ...result.g, jobs: [...(g.jobs ?? []), result.job] }
}
