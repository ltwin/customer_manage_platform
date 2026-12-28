import { intentStudio } from '../shootbinding/version.ts'
import { RoomContext } from '../shootroom/host.ts'
import { useThumbnails } from '../creative-canvas/editor/MediaView.tsx'
import { useContext, useState } from 'react'
import { ShotPreviews } from '../shootstudio/Research.tsx'
import type { Row } from './group.ts'
import { purposeLabels } from '../shootstudio/choices.ts'

const labels = {
  selected: '看图借鉴',
  provided: '沿用已有材料',
  offline: '离线设计',
  no_match: '未采用外图',
  skip: '跳过调研',
}
function CanvasEvidence({ shot }: { shot: Row }) {
  const room = useContext(RoomContext)
  const nodes =
    shot.pick_revisions?.map((id) =>
      room.current?.host.canvas.nodes.find((n) => n.data.content_revision_id === id),
    ) ?? []
  const thumbs = useThumbnails(nodes.map((n) => n?.content).filter((c) => !!c))
  return (
    <div className="sp-used">
      {nodes.map((n, i) => {
        const id = n?.data.content_revision_id
        return (
          <button
            type="button"
            key={i}
            disabled={!id}
            onClick={() => n && room.current?.host.focus?.([n.id], true)}
          >
            {id && thumbs[id] && <img src={thumbs[id]} alt="" />}图片 {shot.pick_numbers?.[i]}
            {!id && ' · 已变更'}
          </button>
        )
      })}
    </div>
  )
}
export function Evidence({ shot }: { shot: Row }) {
  const [open, show] = useState(false)
  const { basis, inspiration, sources } = shot
  if (!basis || !inspiration) return null
  const uses = basis === 'selected' ? sources : undefined
  return (
    <>
      {intentStudio && !!shot.pick_revisions?.length && <CanvasEvidence shot={shot} />}
      <details className="rs-evidence" onToggle={(e) => show(e.currentTarget.open)}>
        <summary>
          <span>
            {shot.revision > 1
              ? '原提案依据'
              : shot.pick_revisions?.length
                ? '画布参考 · ' + shot.pick_numbers?.map((n) => '图 ' + n).join('、')
                : labels[basis]}
          </span>
          {!!uses?.length && (
            <small>{[...new Set(uses.map((s) => purposeLabels[s.purpose]))].join(' · ')}</small>
          )}
        </summary>
        <p>{inspiration}</p>
        {!intentStudio && open && shot.pick_revisions?.length ? <CanvasEvidence shot={shot} /> : null}
        {open && uses && shot.selection_ids && <ShotPreviews ids={shot.selection_ids} sources={uses} />}
      </details>
    </>
  )
}
