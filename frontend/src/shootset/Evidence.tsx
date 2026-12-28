import { useState } from 'react'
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
export function Evidence({ shot }: { shot: Row }) {
  const [open, show] = useState(false)
  const { basis, inspiration, sources } = shot
  if (!basis || !inspiration) return null
  const uses = basis === 'selected' ? sources : undefined
  return (
    <details className="rs-evidence" onToggle={(e) => show(e.currentTarget.open)}>
      <summary>
        <span>{shot.revision > 1 ? '原提案依据' : labels[basis]}</span>
        {!!uses?.length && (
          <small>{[...new Set(uses.map((s) => purposeLabels[s.purpose]))].join(' · ')}</small>
        )}
      </summary>
      <p>{inspiration}</p>
      {open && uses && shot.selection_ids && <ShotPreviews ids={shot.selection_ids} sources={uses} />}
    </details>
  )
}
