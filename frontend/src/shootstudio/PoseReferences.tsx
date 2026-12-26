import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowUpRight } from 'lucide-react'
import { builtinPoseThumbnail } from '../creative-canvas/assets/builtin.ts'
import { builtinPose } from '../creative-scene/pose/builtin.ts'
import type { AgentBlock } from '../creative-canvas/editor/agentBlocks.ts'
import { posePath } from '../shootpose/bridge.ts'
import { result } from '../shootroom/takes.ts'
import { roomRecord } from '../shootroom/records.ts'

function referenceIDs(item: unknown) {
  if (!Array.isArray(item)) return []
  const ids: string[] = []
  for (const value of item as unknown[]) {
    if (
      !value ||
      typeof value !== 'object' ||
      !('pose_id' in value) ||
      typeof value.pose_id !== 'string' ||
      !builtinPose(value.pose_id)
    )
      continue
    ids.push(value.pose_id)
  }
  return ids
}

export function PoseReferences({ block, canvas }: { block: AgentBlock; canvas: string }) {
  const [ids, set] = useState<string[]>([])
  const [selected, pick] = useState(0)
  useEffect(() => {
    let live = true
    void roomRecord(block)
      .then((d) => {
        if (live) set(referenceIDs(result(d).items))
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [block])
  const current = builtinPose(ids[selected])
  if (!current) return null
  return (
    <details className="gesture-refs">
      <summary>姿态参考 · {ids.length} 个动作</summary>
      <div className="gesture-grid">
        {ids.map((id, i) => (
          <button
            type="button"
            key={id + i}
            aria-label={i + 1 + ' ' + builtinPose(id)?.label}
            aria-pressed={selected === i}
            onClick={() => pick(i)}
          >
            <img alt="" loading="lazy" src={builtinPoseThumbnail(id)} />
            <span>{i + 1}</span>
          </button>
        ))}
      </div>
      <strong>{current.label}</strong>
      <p>{current.source.note}</p>
      <Link
        to={posePath(canvas) + '?asset=' + encodeURIComponent(current.id)}
        target="_blank"
        rel="noopener noreferrer"
      >
        在分镜预演中试姿
        <ArrowUpRight size={14} />
      </Link>
    </details>
  )
}
export function ProofCell({
  png,
  index,
  total,
  label,
}: {
  png: string
  index: number
  total: number
  label?: string
}) {
  const cols = total > 8 ? 4 : total > 4 ? 3 : Math.min(total, 2)
  const rows = Math.ceil(total / cols)
  return (
    <div
      className="gesture-mask"
      style={{
        backgroundImage: 'url(data:image/png;base64,' + png + ')',
        backgroundSize: cols * 100 + '% ' + rows * 100 + '%',
        backgroundPosition:
          ((index % cols) / Math.max(1, cols - 1)) * 100 +
          '% ' +
          (Math.floor(index / cols) / Math.max(1, rows - 1)) * 100 +
          '%',
      }}
      role="img"
      aria-label={label ?? '动作剪影 ' + (index + 1)}
    />
  )
}
