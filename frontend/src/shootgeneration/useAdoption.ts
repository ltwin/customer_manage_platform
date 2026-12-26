import { useEffect, useState } from 'react'
import { currentAccount, type Canvas } from '../creative-canvas/editor/api.ts'
import { onCanvasInvalidate } from '../creative-canvas/editor/canvasEvents.ts'
import { planType, readPlan, type Doc } from '../shootdemo/data.ts'

// Several conversation cards can be visible at once. Share the in-flight
// document request only. A card in history is not evidence of adoption.
const pending = new Map<string, Promise<Doc>>()
function inspect(id: string) {
  const key = currentAccount() + '/' + id
  const old = pending.get(key)
  if (old) return old
  const p = readPlan(id).finally(() => pending.delete(key))
  pending.set(key, p)
  return p
}
export function useAdoption(c: Canvas, picture?: string | null) {
  const docs = picture
    ? c.nodes
        .filter((n) => n.metadata.type_key === planType && n.data.document_id)
        .map((n) => n.data.document_id)
        .sort()
        .join(',')
    : ''
  const [snapshot, set] = useState<{ key: string; docs: string[] }>()
  const key = [currentAccount(), c.id, docs, picture].join('/')
  useEffect(() => {
    if (!picture || !docs) return
    let serial = 0,
      timer = 0
    const refresh = async () => {
      const counter = ++serial
      const results = await Promise.all(
        docs.split(',').map(async (id) => {
          const doc = await inspect(id).catch(() => undefined)
          return doc?.plan.shots.some((s) => s.still === picture) ? id : ''
        }),
      )
      if (serial === counter) set({ key, docs: results.filter(Boolean) })
    }
    const later = () => {
      clearTimeout(timer)
      timer = window.setTimeout(refresh, 350)
    }
    void refresh()
    const off = onCanvasInvalidate(later)
    window.addEventListener('focus', later)
    return () => {
      serial++
      clearTimeout(timer)
      off()
      window.removeEventListener('focus', later)
    }
  }, [key, docs, picture])
  const records = snapshot?.key === key ? snapshot.docs : []
  return c.nodes.filter(
    (n) => n.data.document_id && n.metadata.type_key === planType && records.includes(n.data.document_id),
  )
}
