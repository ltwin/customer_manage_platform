import { useContext, useEffect, useState } from 'react'
import type { SceneDocument } from '../creative-scene/api.ts'
import { CanvasCards } from '../creative-canvas/editor/documentExtension.ts'
import { studioDemo, unifiedStudio } from '../shootbinding/version.ts'
import { lightStatus } from '../shootstudio/light.ts'
import { drawing } from './draw.ts'
import { atMarker } from './data.ts'

export function Preview({
  doc,
  id,
  lit = false,
  depth = false,
  variant = '',
  fallback,
}: {
  doc?: SceneDocument
  id: string
  lit?: boolean
  depth?: boolean
  variant?: string
  fallback?: React.ReactNode
}) {
  const [result, set] = useState<{
    key: string
    url?: string
    error?: string
    gi?: ReturnType<typeof lightStatus>
  }>()
  const cards = useContext(CanvasCards)
  const background = unifiedStudio && cards
  const key = [doc?.id, doc?.revision, id, lit, depth, variant].join('/')
  useEffect(() => {
    if (background === 'covered' || !doc || !id || !atMarker(doc, id)) return
    let alive = true,
      url = ''
    const begin = () =>
      drawing(doc, id, lit ? 'lit' : 'clay', variant, depth, background ? () => alive : undefined)
        .then(({ image: blob, renderCapability }) => {
          if (alive) {
            url = URL.createObjectURL(blob)
            set({ key, url, gi: studioDemo && lit ? lightStatus(renderCapability) : undefined })
          }
        })
        .catch((e) => {
          if (alive) set({ key, error: e.message ?? '请检查显卡与模型文件' })
        })
    // Direct scene links mount their underlying cards one frame before
    // the editor. Give navigation a chance to cover them before scheduling GI.
    const timer = background ? window.setTimeout(begin, 180) : undefined
    if (!background) void begin()
    return () => {
      clearTimeout(timer)
      alive = false
      if (url) URL.revokeObjectURL(url)
    }
  }, [doc, id, lit, key, variant, depth, background])
  const current = result?.key === key ? result : undefined
  return (
    <div className="v8-frame">
      {current?.url ? (
        <img src={current.url} alt={atMarker(doc, id)?.m.name || '分镜白模'} draggable={false} />
      ) : (
        fallback || (
          <span>
            {!id
              ? '待构图'
              : current?.error ||
                (doc && !atMarker(doc, id) ? '机位不可用' : studioDemo && lit ? '正在计算光影…' : '正在取景…')}
          </span>
        )
      )}
      {current?.gi && (
        <small
          className="ss-light-status"
          data-trace={current.gi.state ?? 'unknown'}
          data-ready={current.gi.full}
          title={current.gi.detail}
        >
          {current.gi.label}
        </small>
      )}
    </div>
  )
}
