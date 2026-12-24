import { useEffect, useState } from 'react'
import type { SceneDocument } from '../creative-scene/api.ts'
import { draw } from './draw.ts'
import { atMarker } from './data.ts'

export function Preview({ doc, id, lit = false }: { doc?: SceneDocument; id: string; lit?: boolean }) {
  const [result, set] = useState<{ key: string; url?: string; error?: string }>()
  const key = [doc?.id, doc?.revision, id, lit].join('/')
  useEffect(() => {
    if (!doc || !id || !atMarker(doc, id)) return
    let alive = true,
      url = ''
    draw(doc, id, lit ? 'lit' : 'clay')
      .then((blob) => {
        if (alive) {
          url = URL.createObjectURL(blob)
          set({ key, url })
        }
      })
      .catch((e) => {
        if (alive) set({ key, error: e.message ?? '请检查显卡与模型文件' })
      })
    return () => {
      alive = false
      if (url) URL.revokeObjectURL(url)
    }
  }, [doc, id, lit, key])
  const current = result?.key === key ? result : undefined
  return (
    <div className="v8-frame">
      {current?.url ? (
        <img src={current.url} alt={atMarker(doc, id)?.m.name || '分镜白模'} draggable={false} />
      ) : (
        <span>
          {!id ? '待构图' : current?.error || (doc && !atMarker(doc, id) ? '机位不可用' : '正在取景…')}
        </span>
      )}
    </div>
  )
}
