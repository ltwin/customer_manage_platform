import type { PendingDraftEntry, PendingDraftGroup } from './sceneStore.ts'
import type { PathValues } from '../timeline/evaluate.ts'
import { channelKey } from '../timeline/dopeSheet.ts'

export type DraftCommitBucket = { group: PendingDraftGroup; entries: PendingDraftEntry[]; pathsByID: Record<string, string[]>; throughOrder: number }
export type DraftCommit = { buckets: DraftCommitBucket[]; outcome?: DraftOutcome }
export type DraftOutcome = { ok: true } | { ok: false; message: string }

export function draftPaths(entries: readonly PendingDraftEntry[]): Record<string, string[]> {
  const paths = new Map<string, string[]>()
  for (const { id, path } of entries) {
    const list = paths.get(id)
    if (list) list.push(path)
    else paths.set(id, [path])
  }
  return Object.fromEntries(paths)
}

export function waitForDraftOutcomes(
  commits: readonly DraftCommit[], waiters: Set<() => void>, timeoutMs: number, signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted || commits.every((commit) => commit.outcome)) return Promise.resolve()
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      waiters.delete(check)
      signal?.removeEventListener('abort', done)
      resolve()
    }
    const check = () => { if (commits.every((commit) => commit.outcome)) done() }
    const timer = setTimeout(done, timeoutMs)
    waiters.add(check)
    signal?.addEventListener('abort', done, { once: true })
  })
}

export function consumedDraftEntries(group: PendingDraftGroup | undefined, remaining: PathValues, written: ReadonlySet<string>): PendingDraftEntry[] {
  return group?.entries.filter(({ id, path }) => written.has(channelKey(id, path)) && remaining[id]?.[path] === undefined) ?? []
}

export function draftSaveOutcome(commits: readonly DraftCommit[]): DraftOutcome {
  for (const { outcome } of commits) {
    if (outcome && !outcome.ok) return outcome
  }
  return commits.every((commit) => commit.outcome)
    ? { ok: true } : { ok: false, message: '等待关键帧保存超时，请查看场景保存状态' }
}
