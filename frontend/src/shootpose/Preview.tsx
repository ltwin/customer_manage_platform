import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Minus, Plus, RotateCcw } from 'lucide-react'
import type { BuiltinPose } from '../creative-scene/pose/builtin.ts'
import { builtinPoseThumbnail } from '../creative-canvas/assets/builtin.ts'
import { type BodyRig, loadBody } from './body.ts'
import { readBuiltin } from './builtin.ts'
import { fit, tryPose, whole } from './frame.ts'
import { Studio, prepareStudio } from './studio.ts'

// Use a private rig and one WebGL context for the current open viewer.
// Inspecting another pose never moves the rehearsal camera or its actor.
type Angle = { yaw: number; elevation: number; roll: number; zoom: number }
type Drag = { id: number; x: number; y: number; start: Angle }
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

export function PosePreview({ entry }: { entry: BuiltinPose }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const viewer = useRef<Studio | null>(null)
  const [rig, ready] = useState<BodyRig>()
  const [size, resize] = useState([0, 0])
  const [failed, fail] = useState(false)
  const drag = useRef<Drag | undefined>(undefined)
  const base = useMemo(() => readBuiltin(entry), [entry])
  const guide = base.guide!
  const initial = useMemo(
    () => ({ yaw: guide.lens.yaw, elevation: guide.lens.elevation, roll: guide.lens.roll, zoom: 1 }),
    [guide],
  )
  const [view, set] = useState<Angle>()
  const angle = view ?? initial
  const frame = useMemo(
    () => (rig?.id === guide.body ? tryPose(rig, guide, base, whole) : undefined),
    [rig, guide, base],
  )
  const zoom = (k: number) =>
    set((a) => ({ ...(a ?? initial), zoom: clamp((a ?? initial).zoom * k, 0.75, 4) }))
  useLayoutEffect(() => {
    set(undefined)
    drag.current = undefined
  }, [entry.id])
  useEffect(() => {
    let active = true
    fail(false)
    void Promise.all([loadBody(guide.body), prepareStudio()]).then(
      ([r]) => {
        if (active) ready(r)
      },
      () => {
        if (active) fail(true)
      },
    )
    return () => {
      active = false
    }
  }, [guide.body])
  useLayoutEffect(() => {
    const el = canvas.current!
    const observer = new ResizeObserver(([r]) =>
      resize([Math.round(r.contentRect.width), Math.round(r.contentRect.height)]),
    )
    observer.observe(el)
    try {
      viewer.current = new Studio(el)
    } catch {
      fail(true)
    }
    return () => {
      observer.disconnect()
      viewer.current?.dispose()
      viewer.current = null
    }
  }, [])
  useEffect(() => {
    const el = canvas.current!
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      const k = Math.exp(-clamp(e.deltaY * 0.0015, -0.4, 0.4))
      set((a) => ({ ...(a ?? initial), zoom: clamp((a ?? initial).zoom * k, 0.75, 4) }))
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [initial])
  useLayoutEffect(() => {
    const [w, h] = size
    if (!rig || !frame || !w || !h || failed) return
    const job = requestAnimationFrame(() => {
      const { yaw, elevation, roll, zoom } = angle
      const view = { ...frame, lens: { ...frame.lens, yaw, elevation, roll, aspect: w + ':' + h } }
      try {
        view.lens = fit(rig, view, 1.19)
        view.lens.distance /= zoom
        const ratio = window.devicePixelRatio || 1
        viewer.current?.draw(rig, view, Math.round(w * ratio), Math.round(h * ratio))
      } catch {
        fail(true)
      }
    })
    return () => cancelAnimationFrame(job)
  }, [frame, angle, rig, size, failed])
  return (
    <div className="pr-spin">
      <canvas
        aria-label={entry.label + ' · 旋转查看'}
        ref={canvas}
        onPointerDown={(e) => {
          if (e.button !== 0 || drag.current) return
          e.currentTarget.setPointerCapture(e.pointerId)
          drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, start: angle }
        }}
        onPointerMove={(e) => {
          const d = drag.current
          if (!d || e.pointerId !== d.id) return
          set({
            ...d.start,
            yaw: d.start.yaw - (e.clientX - d.x) * 0.38,
            elevation: clamp(d.start.elevation + (e.clientY - d.y) * 0.29, -85, 85),
          })
        }}
        onLostPointerCapture={(e) => {
          if (e.pointerId === drag.current?.id) drag.current = undefined
        }}
      />
      {failed || !frame ? (
        <img className="v-pose-still" src={builtinPoseThumbnail(entry.id)} alt={entry.label} />
      ) : (
        <div role="group" aria-label="检查姿态">
          {['正面', '侧面', '背面'].map((name, i) => (
            <button key={name} onClick={() => set({ yaw: i * 90, elevation: 0, roll: 0, zoom: 1 })}>
              {name}
            </button>
          ))}
          <button aria-label="缩小姿态" onClick={() => zoom(1 / 1.22)}>
            <Minus size={16} />
          </button>
          <button aria-label="放大姿态" onClick={() => zoom(1.22)}>
            <Plus size={16} />
          </button>
          <button aria-label="恢复示范角度" title="恢复示范角度" onClick={() => set(undefined)}>
            <RotateCcw size={16} />
          </button>
        </div>
      )}
    </div>
  )
}
