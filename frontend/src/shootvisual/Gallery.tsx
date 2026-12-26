import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { GalleryHorizontal } from 'lucide-react'
import StudioDialog from '../creative-canvas/editor/StudioDialog.tsx'
import { read } from '../creative-canvas/editor/api.ts'
import type { DocumentHost } from '../creative-canvas/editor/documentExtension.ts'
import { Visual } from './Visual.tsx'
import { type Sketch, readSketch } from './visual.ts'
import { Button } from '../shootplan/ui/components.tsx'

export function Gallery({ host }: { host: DocumentHost }) {
  const { canvas, selection } = host
  const { search } = useLocation()
  const route = new URLSearchParams(search)
  const navigate = useNavigate()
  const [ids, set] = useState<string[]>([])
  const [versions, show] = useState<Sketch[]>([])
  const [warning, warn] = useState('')
  const [retry, reset] = useState(0)
  const open = route.has('sketch')
  const pictures = canvas.nodes
    .filter((n) => n.content?.kind === 'image')
    .map((n) => n.data.content_revision_id)
    .join('/')
  const selected = canvas.nodes.find((n) => selection.length === 1 && selection.includes(n.id))?.data
    .content_revision_id
  const close = () => {
    route.delete('sketch')
    navigate({ search: route.toString() }, { replace: true })
  }
  useEffect(() => {
    const a = new AbortController()
    void read<string[]>('/v19/visual?' + new URLSearchParams({ canvas: canvas.id }), a.signal)
      .then(async (list) => {
        if (a.signal.aborted) return
        set(list)
        if (open) {
          const loaded = await Promise.all(list.map((id) => readSketch(canvas.id, id, a.signal)))

          if (!a.signal.aborted) {
            show(loaded)
            warn('')
          }
        }
      })
      .catch(() => {
        if (!a.signal.aborted) warn('无法读取草图，请刷新重试。')
      })
    return () => a.abort()
  }, [canvas.id, pictures, open, retry])
  if (!ids.length && !open) return null
  const label = selected && ids.includes(selected) ? '查看草图' : '草图 · ' + ids.length
  const wanted = route.get('sketch')
  const pos = (v: Sketch) => canvas.nodes.find((n) => n.data.content_revision_id === v.id)?.metadata.x ?? 0
  const ordered = versions.filter((v) => ids.includes(v.id)).sort((x, y) => pos(x) - pos(y))
  const picked = ordered.filter((v) => v.id === wanted)
  return (
    <>
      <Button
        icon={<GalleryHorizontal size={15} />}
        onClick={() => {
          route.set('sketch', selected && ids.includes(selected) ? selected : 'all')
          navigate({ search: route.toString() })
        }}
      >
        {label}
      </Button>
      {open && (
        <StudioDialog title="画布草图" onClose={close} overlayClassName="sv-dialog sv-gallery">
          {warning ? (
            <button onClick={() => reset(retry + 1)}>{warning}</button>
          ) : !versions.length ? (
            <p>{ids.length ? '正在读取原稿…' : '当前画布没有已保存的草图。'}</p>
          ) : (
            <div className="sv-grid">
              {(picked.length ? picked : ordered).map((v) => (
                <Visual key={v.id} v={v} canvas={canvas} onLeave={close} />
              ))}
            </div>
          )}
        </StudioDialog>
      )}
    </>
  )
}
