import { useEffect, useMemo, useRef, useState } from 'react'
import { currentAccount, read, send } from '../creative-canvas/editor/api.ts'
import { saved, keep } from './choices.ts'
import type { SetDraft } from './group.ts'
type State = { revision: number; draft?: SetDraft }
export function useSelection(key: string, defaultValue: () => SetDraft) {
  const [, account, canvas, , , block] = key.split('.')
  const path = useMemo(
    () => (block ? '/v26/selection?' + new URLSearchParams({ block, canvas }) : ''),
    [block, canvas],
  )
  const [g, set] = useState(() => saved<SetDraft>(key, defaultValue()))
  const [error, fail] = useState('')
  const [loading, wait] = useState(!!path)
  const queue = useRef(Promise.resolve())
  const version = useRef(0)
  const conflict = useRef(false)
  useEffect(() => {
    if (!path) return
    let live = true
    void read<State>(path)
      .then((state) => {
        if (!live) return
        version.current = state.revision
        if (state.draft) {
          set(state.draft)
          keep(key, state.draft)
        }
      })
      .catch(() => {
        if (live) {
          fail('暂时无法读取项目选片，请刷新再试。')
          conflict.current = true
        }
      })
      .finally(() => {
        if (live) wait(false)
      })
    return () => {
      live = false
    }
  }, [path, key])
  function update(next: SetDraft) {
    if (conflict.current || currentAccount() !== account) return
    set(next)
    if (!keep(key, next)) fail('本地草稿空间不足')
    if (!path) return
    queue.current = queue.current
      .then(async () => {
        if (conflict.current) return
        const value = await send<State>(
          account,
          path,
          JSON.stringify({ draft: next, revision: version.current }),
          crypto.randomUUID(),
        )
        version.current = value.revision
      })
      .catch(() => {
        conflict.current = true
        fail('选片未同步，可能在另一窗口改过。已保留本机草稿，请重新打开核对。')
      })
  }
  // A rebuild must win the selection revision before adding anything or
  // spending on a new execution. A stale tab cannot create a second node.
  async function checkpoint(next: SetDraft) {
    update(next)
    await queue.current
    if (conflict.current || currentAccount() !== account) throw Error('分镜记录已变化，未重建。请刷新核对。')
  }
  return { g, update, checkpoint, loading, error, conflict: !!error && conflict.current }
}
