import type { Job, Row, SetDraft } from './group.ts'
import type { CanvasNode } from '../creative-canvas/editor/api.ts'
import { generationFailureText, generationPhase } from '../creative-canvas/editor/labelMeta.ts'

export function currentJob(g: SetDraft, r: Row) {
  return g.jobs?.findLast((j) => j.id === r.id && j.revision === r.revision)
}

// Old selections used done for any terminal state, including failures.
export function phase(j: Job) {
  if (!j.done) return j.error || !j.execution ? 'checking' : 'pending'
  if (j.outcome) return j.outcome
  if (!j.error) return 'ready'
  if (j.error === '部分图片未取回，请检查画布任务' || j.error === 'partial_import') return 'partial'
  if (!j.execution || j.error === 'generation_unverified') return 'unknown'
  return 'failed'
}

export function label(j: Job) {
  switch (phase(j)) {
    case 'checking':
      return '核对回执中'
    case 'pending':
      return '初稿生成中'
    case 'cancelled':
      return '已取消'
    case 'partial':
      return '部分图片未取回'
    case 'unknown':
      return '结果待核对'
    case 'failed':
      return '初稿生成失败'
    case 'ready':
      return '已取回'
  }
}

export function problem(j: Job) {
  const status = phase(j)
  if (status === 'failed') {
    if (j.error && !j.error.startsWith('generation_')) return j.error
    return j.error && j.error !== 'generation_failed' ? generationFailureText(j.error) : ''
  }
  if (status === 'unknown' || status === 'checking') return '请先核对原任务，避免重复扣费。'
  if (status === 'partial') return '已到的图片可以先选，重新取图不会发起生成。'
  return ''
}

export function retryable(j: Job) {
  return phase(j) === 'failed' || phase(j) === 'cancelled'
}
export function nodeFor(job: Job, nodes: CanvasNode[]) {
  return (
    (job.replacementNode && nodes.find((n) => n.id === job.replacementNode)) ||
    nodes.find((n) => n.id === job.node)
  )
}

// The execution record is historical. Deletion, undo and activity in the
// node editor can all change which action is currently appropriate.
export function recovery(job: Job, nodes?: CanvasNode[]) {
  if (!retryable(job)) return { title: label(job) }
  if (!nodes) return { title: '核对节点中' }
  const node = nodeFor(job, nodes)
  if (!node) return { title: '原节点已删除', action: 'rebuild' as const }
  const status = node.status
  const active = generationPhase(status.generation_state)
  if (status.active_execution_id || active)
    return {
      title: active === 'queued' ? '排队中' : active === 'reconciling' ? '核对结果中' : '初稿生成中',
      busy: true,
    }
  if (status.error === 'generation_unverified') return { title: '结果待核对' }
  if (status.generation_state === 'succeeded' && !['expired', 'discarded'].includes(status.apply_state ?? ''))
    return { title: '原节点已有新图' }
  return { title: node.id === job.replacementNode ? '已重建，待生成' : label(job), action: 'retry' as const }
}

export function unfinished(g: SetDraft) {
  return g.rows.flatMap((r) => {
    const job = currentJob(g, r)
    return job && phase(job) !== 'ready' ? [job] : []
  })
}
export function replaceJob(g: SetDraft, job: Job): SetDraft {
  const jobs = g.jobs ?? []
  const index = jobs.findLastIndex(
    (j) =>
      j.node === job.node &&
      j.id === job.id &&
      j.revision === job.revision &&
      (job.operation
        ? j.operation === job.operation
        : !j.operation && (!j.execution || j.execution === job.execution)),
  )
  return { ...g, jobs: index < 0 ? [...jobs, job] : jobs.with(index, job) }
}
