import type { Job } from './journal.ts'
import type { Intent } from './outbox.ts'

export type SaveStatus =
  | 'idle'
  | 'saving'
  | 'saved'
  | 'offline'
  | 'conflict'
  | 'rejected'
  | 'unconfirmed'

export const saveStatusText: Record<Exclude<SaveStatus, 'idle'>, string> = {
  saving: '保存中',
  saved: '已保存',
  offline: '离线 · 修改保留在本机',
  conflict: '保存冲突 · 待处理',
  rejected: '保存被拒绝',
  unconfirmed: '保存待确认',
}

export type JobOrigin =
  | { kind: 'current-canvas'; canvasID: string }
  | { kind: 'other-canvas'; canvasID: string }
  | { kind: 'projects' }
  | { kind: 'workspace' }

const canvasJobPath = /^\/canvases\/([^/]+)\/(?:commands|executions)$/

/** 从单通道队列任务路径解析所属画布 ID；非画布写路径（如 /projects、/assets）返回 null。 */
export function jobCanvasID(
  job: Pick<Job, 'path'> | null | undefined,
): string | null {
  if (!job?.path) return null
  const match = canvasJobPath.exec(job.path)
  if (!match) return null
  try {
    return decodeURIComponent(match[1]!)
  } catch {
    return match[1]!
  }
}

/** 识别阻塞任务的归属来源，供工作区恢复横幅展示来源标注与直达入口。 */
export function jobOrigin(
  job: Pick<Job, 'path'> | null | undefined,
  currentCanvasID: string,
): JobOrigin | null {
  if (!job?.path) return null
  const cid = jobCanvasID(job)
  if (cid) {
    return cid === currentCanvasID
      ? { kind: 'current-canvas', canvasID: cid }
      : { kind: 'other-canvas', canvasID: cid }
  }
  if (job.path === '/projects' || job.path.startsWith('/projects/'))
    return { kind: 'projects' }
  return { kind: 'workspace' }
}

// 画布的保存状态只由本机 outbox、单通道 job 和网络推出，不进撤销栈。
// 「已保存」只在本会话发出的修改全部拿到服务端回执后出现，不提前显示成功。
export function saveStatus({
  canvasID,
  outbox,
  job,
  busy,
  online,
  comparing,
  confirmedOnce,
  hasPendingDrafts = false,
  hasDraftConflict = false,
}: {
  canvasID: string
  outbox: Intent[]
  job: Job | null | undefined
  // 单通道请求正在发送中。
  busy: boolean
  online: boolean
  // 另一窗口改过同一节点，正在对比两份内容。
  comparing: boolean
  // 本会话至少有一次画布修改得到服务端确认。
  confirmedOnce: boolean
  // 当前画布存在尚未同步到服务端的脏提示词草稿或在途保存。
  hasPendingDrafts?: boolean
  // 当前画布存在尚未人工处理的提示词基线冲突。
  hasDraftConflict?: boolean
}): SaveStatus {
  const waiting = outbox.some(
    (i) => i.canvasID === canvasID && i.state !== 'confirmed',
  )
  const targetCanvasID = jobCanvasID(job)
  const canvasJob = job && targetCanvasID === canvasID ? job : null
  const blockedElsewhere =
    !!job &&
    !canvasJob &&
    !busy &&
    (job.state === 'rejected' || job.state === 'unknown')

  if (
    comparing ||
    hasDraftConflict ||
    canvasJob?.conflict ||
    (blockedElsewhere && job.conflict)
  )
    return 'conflict'
  if (!online) {
    if (waiting || canvasJob || hasPendingDrafts) return 'offline'
    if (blockedElsewhere)
      return job.state === 'rejected' ? 'rejected' : 'unconfirmed'
    return 'idle'
  }
  if (canvasJob?.state === 'rejected') return 'rejected'
  if (canvasJob?.state === 'unknown' && !busy) return 'unconfirmed'
  if (blockedElsewhere)
    return job.state === 'rejected' ? 'rejected' : 'unconfirmed'
  if (waiting || canvasJob || hasPendingDrafts) return 'saving'
  return confirmedOnce ? 'saved' : 'idle'
}
