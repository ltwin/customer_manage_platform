import { socialApi } from '../shootbinding/version.ts'
import { useContext, useState, useRef } from 'react'
import { RoomContext } from '../shootroom/host.ts'
import { currentAccount, send } from '../creative-canvas/editor/api.ts'
import { fetchCanvas } from '../shootexpo/data.ts'
import { keep } from '../shootset/choices.ts'
import { locator, message, type Photo, type Draft } from '../shootsearch/picker.ts'
import type { Input } from '../shootsearch/Picker.tsx'
const api = socialApi
export function usePlacement(
  { canvas, record, standalone, conversation, locked, shots, close }: Input,
  selected: Photo[],
  draft: Draft,
  storage: string,
) {
  const account = currentAccount()
  const room = useContext(RoomContext)
  const hold = useRef(false)
  const [busy, wait] = useState('')
  const [notify, tell] = useState(!!record)
  const [failed, report] = useState<string[]>([])
  const [fallback, allowFallback] = useState<string[]>([])
  const [error, say] = useState('')
  const [operation, renew] = useState(() => crypto.randomUUID())
  function reset() {
    report([])
    allowFallback([])
    say('')
    renew(crypto.randomUUID())
  }
  async function commit(previews: string[] = []) {
    if (!account || locked || hold.current || !selected.length) return
    if (selected.length !== draft.ids.length) {
      say('部分选择已过期，请清空后重新选择。')
      return
    }
    const host = room.current?.host
    if (!host || host.canvas.id !== canvas || host.agentState) {
      say('请等原画布上的任务完成后再导入。')
      return
    }
    hold.current = true
    wait('正在加入画布')
    say('')
    try {
      const r = await send<{
        items: {
          node_id?: string
          content_revision_id?: string
          status: string
          reason?: string
          fallback?: boolean
        }[]
      }>(
        account,
        api + 'import',
        JSON.stringify({
          canvas,
          items: selected.map((p) => ({ ...locator(p), use_preview: previews.includes(p.id) })),
        }),
        operation,
      )
      const same = () => room.current?.host.canvas.id === canvas && currentAccount() === account
      if (!same()) return
      const ids = r.items.flatMap((x) => (x.node_id ? [x.node_id] : []))
      host.refresh(ids)
      const missing = selected.filter((_, i) => !r.items[i]?.node_id)
      if (missing.length) {
        report(missing.map((x) => x.id))
        renew(crypto.randomUUID())
        allowFallback(selected.filter((_, i) => r.items[i]?.fallback).map((i) => i.id))
        const reasons = selected.flatMap((_, i) =>
          !r.items[i]?.node_id
            ? ['图 ' + (i + 1) + (r.items[i]?.reason === 'too_large' ? ' 原图过大' : ' 导入失败')]
            : [],
        )
        say(reasons.join('、') + '。' + (ids.length ? '已保留成功项。' : '') + '可重试或移除，尚未发送。')
        return
      }
      if (notify) {
        const doc = await fetchCanvas(canvas)
        const nodes = r.items.map((v) =>
          doc.nodes.find(
            (n) =>
              n.id === v.node_id &&
              n.data.content_revision_id === v.content_revision_id &&
              n.content?.kind === 'image',
          ),
        )
        if (!same() || room.current?.host.agentState || nodes.some((n) => !n))
          throw Error('已加入画布，部分引用已变动，请核对后重试。')
        room.current?.follow(
          message(selected, draft, shots),
          record && !standalone ? 'shoot-set' : 'visual-research',
          true,
          nodes.filter((n) => !!n),
          conversation,
        )
      }
      if (!record) {
        keep(storage, { ids: [], note: '', notes: {} })
      }
      close()
    } catch (e) {
      say(e instanceof Error ? e.message : '导入失败，请检查原图并重试。')
    } finally {
      hold.current = false
      wait('')
    }
  }

  return { busy, notify, tell, failed, fallback, error, say, reset, commit }
}
