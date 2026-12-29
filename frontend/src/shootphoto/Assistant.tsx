import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Matrix4 } from 'three'
import type { PhotographyProps } from '../creative-scene/SceneEditor.tsx'
import type { SceneDocument } from '../creative-scene/api.ts'
import { evaluateChannelsAt } from '../creative-scene/timeline/evaluate.ts'
import { localUnder, worldOf } from '../creative-scene/state/world.ts'
import { Monitor } from './Monitor.tsx'
import './assistant.css'

const widthKey = 'v34.studio.assistant-width'
function defaultWidth() {
  try {
    return Number(localStorage.getItem(widthKey)) || 364
  } catch {
    return 364
  }
}
export function ResizeAssistant() {
  const [width, resize] = useState(defaultWidth)
  const line = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const host = line.current?.closest<HTMLElement>('.cc-workspace')
    host?.style.setProperty('--ph-agent', width + 'px')
    return () => {
      host?.style.removeProperty('--ph-agent')
    }
  }, [width])
  const change = (value: number) => {
    const px = Math.max(314, Math.min(530, value, window.innerWidth - 640))
    resize(px)
    try {
      localStorage.setItem(widthKey, String(px))
    } catch {
      /* session only */
    }
  }
  return (
    <div
      ref={line}
      className="ph-assistant-grip"
      role="separator"
      aria-orientation="vertical"
      aria-label="调整助手宽度"
      tabIndex={0}
      onDoubleClick={() => change(364)}
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault()
          change(width + (e.key === 'ArrowLeft' ? 20 : -20))
        }
      }}
      onPointerDown={(e) => {
        e.preventDefault()
        e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) change(window.innerWidth - e.clientX)
      }}
    />
  )
}

// Compare from the photographer's view, even before a first camera is saved.
// A missing or reparented camera is pinned at its current world transform.
type Comparison = NonNullable<NonNullable<PhotographyProps['work']>['comparison']>
export function AssistantComparison({ before, current }: { before: Comparison; current?: SceneDocument }) {
  const { revision, scene, models } = before
  const prior = useMemo(() => {
    if (!current) return
    const marker = current.scene.timeline.markers[0]
    const state = evaluateChannelsAt(scene, marker.frame)
    const id = marker.camera_object_id
    const camera = current.scene.objects.find((o) => o.id === id)
    if (!camera) return
    const transform = localUnder(new Matrix4(), worldOf(current.scene.objects)(id))
    if (!transform) return
    const frozen = { ...camera, parent_id: null, transform, bone_links: undefined }
    const objects = [...state.objects.filter((o) => o.id !== id), frozen]
    return {
      ...current,
      revision,
      models,
      scene: { ...state, objects, timeline: { ...scene.timeline, markers: [marker] } },
    }
  }, [scene, revision, models, current])
  return (
    <div className="ph-guard ph-assistant-compare">
      <div className="ph-compare" role="region" aria-label="助手修改前后">
        <div className="ph-line">
          <strong>同机位对比</strong>
          <span className="ph-fill" />
          <button onClick={before.close}>关闭对比</button>
        </div>
        {prior && current ? (
          <section>
            <div>
              <span>修改前 · 第 {revision} 版</span>
              <Monitor doc={prior} />
            </div>
            <div>
              <span>当前取景</span>
              <Monitor doc={current} />
            </div>
          </section>
        ) : (
          <p>请先检查当前机位，再重新对比。</p>
        )}
      </div>
    </div>
  )
}
