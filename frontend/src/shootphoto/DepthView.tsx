import { useEffect, useRef, useState, type RefObject } from 'react'
import { ArrowLeftRight, FlipHorizontal, X } from 'lucide-react'
import { Vector3, type OrthographicCamera } from 'three'
import { handles, type Handle } from '../shootpose/adjust.ts'
import type { Take } from '../shootpose/frame.ts'
import { useStudio } from './session.ts'
import { placeEnd } from './bodyMotion.ts'
import { pointerAction } from '../creative-scene/input/navigation.ts'

type Move = {
  key: Handle
  id: number
  origin: Vector3
  start: number
  perPixel: Vector3
  take: Take
  token: symbol
}
type Placement = { left: number; top: number }
type Inputs = {
  bounds: { w: number; h: number }
  suggested: Placement
  paper: RefObject<HTMLCanvasElement | null>
  camera: OrthographicCamera
  flip: () => void
  close: () => void
  width: number
  height: number
}
export function DepthView({ paper, camera: c, flip, close, width, height, bounds, suggested }: Inputs) {
  const s = useStudio()
  const { handle, setHandle, take, rig, change } = s.view
  const move = useRef<Move | undefined>(undefined)
  const [manual, dock] = useState<Placement>()
  const [moving, setMoving] = useState<Placement>()
  const offset = useRef<Placement | undefined>(undefined)
  const place = manual ?? moving ?? suggested
  const left = Math.max(6, Math.min(bounds.w - width - 8, place.left))
  const top = Math.max(6, Math.min(bounds.h - height - 37, place.top))
  const root = s.world(s.focus.id)
  useEffect(() => {
    const stop = () => {
      move.current = undefined
      setMoving(undefined)
    }
    window.addEventListener('blur', stop)
    return () => window.removeEventListener('blur', stop)
  }, [])
  const localDelta = (point: Vector3, d: Vector3) => {
    const inverse = root.clone().invert()
    return point.clone().add(d).applyMatrix4(inverse).sub(point.clone().applyMatrix4(inverse))
  }
  function project(key: Handle) {
    rig.set(take.pose)
    const p = rig.point(key).applyMatrix4(root).project(c)
    return { left: ((p.x + 1) * width) / 2, top: ((1 - p.y) * height) / 2 }
  }
  const edit = (d: Move, x: number) => {
    const point = d.origin.clone().addScaledVector(d.perPixel, x)
    try {
      const next = placeEnd(rig, d.take, s.pins, d.key, point)
      if (next.take !== d.take) change(next.take, d.token)
      if (next.message) s.message(next.message)
    } catch (e) {
      s.message((e as Error).message)
    }
  }
  return (
    <aside aria-label="侧向辅助视图" className="pv-depth" style={{ width: width + 2, left, top }}>
      <header
        title="拖动侧窗 · 双击自动避让"
        onDoubleClick={() => dock(undefined)}
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest('button')) return
          offset.current = { left: e.clientX - left, top: e.clientY - top }
          e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onPointerMove={(e) => {
          if (!offset.current) return
          dock({ left: e.clientX - offset.current.left, top: e.clientY - offset.current.top })
        }}
        onLostPointerCapture={() => {
          offset.current = undefined
        }}
      >
        <strong>侧视</strong>
        {width > 164 && <span>人物 · 纵深</span>}
        <button title="切换观察侧" aria-label="切换观察侧" onClick={flip}>
          <FlipHorizontal />
        </button>
        <button title="关闭侧视" aria-label="关闭侧视" onClick={close}>
          <X />
        </button>
      </header>
      <div style={{ width, height }}>
        <canvas ref={paper} aria-label="侧向白模" />
        {(Object.keys(handles) as Handle[])
          .filter((k) => rig.rig.mapping[k])
          .sort((a, b) => Number(a === handle) - Number(b === handle))
          .map((k) => {
            const p = project(k)
            return (
              <button
                className="pv-side-point"
                key={k}
                title={handles[k] + ' · 左右拖动调前后'}
                aria-label={'侧视调整' + handles[k]}
                aria-pressed={k === handle}
                style={p}
                onClick={(e) => {
                  if (!e.detail) setHandle(k)
                }}
                onPointerDown={(e) => {
                  if (e.button !== 0 || pointerAction(e) !== 'none') return
                  e.stopPropagation()
                  e.preventDefault()
                  e.currentTarget.setPointerCapture(e.pointerId)
                  setMoving({ left, top })
                  setHandle(k)
                  rig.set(take.pose)
                  const origin = rig.point(k)
                  const d = new Vector3((c.right - c.left) / width, 0, 0).applyQuaternion(c.quaternion)
                  move.current = {
                    key: k,
                    id: e.pointerId,
                    origin,
                    take,
                    token: Symbol('侧视'),
                    start: e.clientX,
                    perPixel: localDelta(origin.clone().applyMatrix4(root), d),
                  }
                }}
                onPointerMove={(e) => {
                  const d = move.current
                  if (d && d.id === e.pointerId) edit(d, (e.clientX - d.start) * (e.shiftKey ? 0.1 : 1))
                }}
                onLostPointerCapture={() => {
                  move.current = undefined
                  setMoving(undefined)
                }}
                onKeyDown={(e) => {
                  if (!['ArrowRight', 'ArrowLeft'].includes(e.key)) return
                  e.preventDefault()
                  setHandle(k)
                  rig.set(take.pose)
                  const origin = rig.point(k)
                  const d = new Vector3(e.shiftKey ? 0.001 : 0.01, 0, 0).applyQuaternion(c.quaternion)
                  edit(
                    {
                      key: k,
                      id: -1,
                      origin,
                      take,
                      token: Symbol('侧视微调'),
                      start: 0,
                      perPixel: localDelta(origin.clone().applyMatrix4(root), d),
                    },
                    e.key === 'ArrowRight' ? 1 : -1,
                  )
                }}
              >
                {handle === k && <ArrowLeftRight />}
              </button>
            )
          })}
      </div>
    </aside>
  )
}
