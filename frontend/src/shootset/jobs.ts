import { currentAccount, read, send } from '../creative-canvas/editor/api.ts'
import { graphReadSet } from '../creative-canvas/editor/graph.ts'
import {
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
import type { Model } from '../shootgeneration/parameters.ts'
import { add, fetchCanvas } from '../shootexpo/data.ts'
import { post } from '../shootdemo/data.ts'
import { receive, type Job, type Row, type SetDraft } from './group.ts'
import { referencePrompt } from './optics.ts'
import { intentStudio } from '../shootbinding/version.ts'
import { storyboardPrompt } from './mjDraft.ts'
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
    const aspect = String(prompt.parameters.aspect_ratio)
    const quantity = model.key === 'mj-v9' ? 4 : Number(prompt.parameters.count ?? 1)
    const job: Job = {
      id: row.id,
      revision: row.revision,
      node: node.id,
      label: numberLabel(i),
      model: model.label,
      aspect,
      quantity,
      estimate: quote.estimate_micros,
      prompt: prompt.text,
    }
    orders.push({
      job,
      target: {
        canvas: fresh,
        node,
        model,
        prompt,
        quote,
        offer: { purpose: 'media', id: node.id, run: '', block: row.id },
      },
    })
  }
  return orders
}
export async function runOrders(orders: Order[], persist: (job: Job) => void) {
  for (const { job, target } of orders) {
    persist({ ...job, submitted: true })
    try {
      const entry = await approve(target)
      persist({ ...job, submitted: true, execution: entry.execution })
    } catch (e) {
      persist({
        ...job,
        submitted: true,
        done: !loadApproval(approvalKey(target.canvas.id, job.node)),
        error: (e as Error).message,
      })
    }
  }
}
export async function readJob(canvas: string, j: Job, g: SetDraft) {
  let execution = j.execution
  if (!execution) {
    const key = approvalKey(canvas, j.node)
    const entry = loadApproval(key)
    if (!entry)
      return { g, job: { ...j, done: true, error: j.error || '当前设备未查到回执，请先核对画布记录' } }
    execution = entry.execution ?? (await recoverExecution(canvas, key, entry)).execution
  }
  const result = await read<Execution>('/canvases/' + canvas + '/executions/' + execution)
  if (result.node_id !== j.node || result.execution_id !== execution) throw Error('回执不匹配')
  if (j.resume) return importResults(canvas, j, g, false)
  if (['failed', 'cancelled'].includes(result.state))
    return { g, job: { ...j, execution, done: true, error: result.error || '未完成，先核对费用再重做' } }
  if (result.state !== 'succeeded') return { g, job: { ...j, execution, error: undefined } }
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
      error: pics.length === j.quantity ? '' : '部分图片未取回，请检查画布任务',
    },
  }
}

export async function importResults(canvas: string, job: Job, g: SetDraft, resume = true) {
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
  return { g: next, job: { ...job, resume: true, done: results.length >= job.quantity, error: undefined } }
}
