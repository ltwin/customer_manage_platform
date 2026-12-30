import { useMemo, useState } from 'react'
import { X, RotateCcw } from 'lucide-react'
import type { ViewfinderProps } from '../creative-scene/SceneEditor.tsx'

import { preference } from './previewBudget.ts'
import { LiveCamera, type LivePicture } from './LiveCamera.tsx'

export function Viewfinder({ stage, doc, snapshot, marker, moving, close }: ViewfinderProps) {
  const lens = snapshot.objects.find((o) => o.id === marker?.camera_object_id)?.camera
  const [picture, complete] = useState<LivePicture>()
  const [error, fail] = useState('')
  const [mode] = useState(preference)
  const view = useMemo(
    () =>
      marker
        ? { ...doc, scene: { ...snapshot, timeline: { ...doc.scene.timeline, markers: [marker] } } }
        : null,
    [doc, snapshot, marker],
  )
  const [w, h] = (lens?.aspect ?? '3:2').split(':').map(Number)
  const busy = moving || picture?.doc !== view
  return (
    <aside
      className="cc-shot-monitor"
      aria-label="分镜监看"
      aria-busy={busy && !!lens && !error}
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      <header>
        <strong>{marker?.name || '分镜监看'}</strong>
        <button
          type="button"
          className="btn is-icon"
          aria-label="关闭分镜监看"
          title="关闭分镜监看"
          onClick={close}
        >
          <X size={14} />
        </button>
      </header>
      {error ? (
        <button type="button" className="btn" onClick={() => fail('')} title={error}>
          <RotateCcw size={14} />
          重新取景
        </button>
      ) : !lens || !view ? (
        <p>选择带摄影机的分镜后取景</p>
      ) : (
        <>
          <div
            className="cc-shot-film"
            style={{ aspectRatio: w / h, width: 'min(100%, ' + (w / h) * 256 + 'px)' }}
          >
            <LiveCamera
              doc={view}
              stage={stage}
              token={snapshot}
              snapshot={snapshot}
              moving={moving}
              mode={mode}
              histogram={false}
              complete={complete}
              fail={fail}
            />
          </div>
          <footer>
            <span>
              {lens.focal_mm} mm · {lens.aspect}
            </span>
            <span>{busy ? '正在细化' : picture?.status.label}</span>
          </footer>
        </>
      )}
    </aside>
  )
}
