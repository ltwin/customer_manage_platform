import { useMemo, useState, type CSSProperties } from 'react'
import { Columns2, SplitSquareHorizontal, X } from 'lucide-react'
import type { SceneDocument } from '../creative-scene/api.ts'
import { evaluateChannelsAt } from '../creative-scene/timeline/evaluate.ts'
import { Preview } from '../shootdemo/Preview.tsx'
import './lightCompare.css'

function optics(doc: SceneDocument, id: string) {
  const marker = doc.scene.timeline.markers.find((m) => m.id === id)
  if (!marker) return
  const camera = evaluateChannelsAt(doc.scene, marker.frame).objects.find(
    (o) => o.id === marker.camera_object_id,
  )?.camera
  if (!camera) return
  const [w, h] = (camera.aspect ?? '3:2').split(':').map(Number)
  return { aspect: w / h, depth: !!camera.depth_of_field }
}

type Props = {
  doc: SceneDocument
  draft?: SceneDocument
  from: string
  choose: (id: string) => void
}
export function LightCompare({ doc, draft, from, choose }: Props) {
  const [wipe, setWipe] = useState(false)
  const [split, move] = useState(50)
  const current = draft?.scene.timeline.markers[0]
  const a = useMemo(() => optics(doc, from), [doc, from])
  const b = useMemo(() => (draft && current ? optics(draft, current.id) : undefined), [current, draft])
  // A manual edit may have the same revision and marker as the saved frame.
  // Never serve the stored picture as that draft or reuse an earlier trial.
  const variant = useMemo(() => (draft ? crypto.randomUUID() : ''), [draft])
  const matching = !!(a && b && a.aspect === b.aspect)
  const overlay = wipe && matching
  const area = { '--aspect': b?.aspect ?? 1, '--split': split + '%' } as CSSProperties
  return (
    <div className="ph-guard">
      <div className="ph-compare ph-light-compare" role="dialog" aria-label="布光对比">
        <div className="ph-compare-bar">
          <label>
            <b>A</b>
            <select aria-label="对比来源" value={from} onChange={(e) => choose(e.target.value)}>
              {doc.scene.timeline.markers.map((m, i) => (
                <option key={m.id} value={m.id}>
                  {String(i + 1).padStart(2, '0')} · {m.name.replace(/^\d+\s*·\s*/, '')}
                </option>
              ))}
            </select>
          </label>
          <span>
            <b>B</b>当前取景
          </span>
          <div role="group" aria-label="对比方式">
            <button type="button" aria-pressed={!overlay} onClick={() => setWipe(false)}>
              <Columns2 size={14} />
              并排
            </button>
            <button
              type="button"
              disabled={!matching}
              title={matching ? '拖动分界线' : '画幅不同，请并排对比'}
              aria-pressed={overlay}
              onClick={() => setWipe(true)}
            >
              <SplitSquareHorizontal size={14} />
              滑动
            </button>
          </div>
          <button type="button" aria-label="关闭对比" title="关闭对比" onClick={() => choose('')}>
            <X size={16} />
          </button>
        </div>
        <div className="ph-light-mats" data-overlay={overlay} style={area}>
          <div>
            <Preview doc={doc} id={from} lit depth={a?.depth} />
            {current && draft ? (
              <Preview doc={draft} id={current.id} variant={variant} lit depth={b?.depth} />
            ) : (
              <span>当前机位不可用</span>
            )}
            {overlay && (
              <>
                <span className="ph-split-line" />
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  value={split}
                  onChange={(e) => move(e.target.valueAsNumber)}
                  aria-label="布光对比分界线"
                />
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
