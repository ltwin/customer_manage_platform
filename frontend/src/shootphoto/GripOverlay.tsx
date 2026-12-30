import type { PointerEvent } from 'react'
import { Vector3, MathUtils, type Camera } from 'three'
import { MoveUpRight, RotateCw } from 'lucide-react'
import { contactPoint, tipOf, handSockets } from '../creative-scene/rig/contactTransform.ts'
import { atFrame } from '../creative-scene/rig/relations.ts'
import { canMove, type Station } from './session.ts'
export function GripOverlay({
  s,
  c,
  w,
  h,
  aim,
}: {
  s: Station
  c: Camera
  w: number
  h: number
  aim: (e: PointerEvent, roll: boolean) => void
}) {
  const o = s.current
  if (!o || !canMove(s, o)) return null
  const frame = s.b.shot.frame
  const link = atFrame(o.bone_links, frame)
  const point = contactPoint(o, frame, s.contact)
  if (!point || !link) return null
  const project = (point: number[]) => {
    const p = new Vector3().fromArray(point).applyMatrix4(s.world(o.id)).project(c)
    return { x: ((1 + p.x) * w) / 2, y: ((1 - p.y) * h) / 2 }
  }
  const tip = tipOf(o),
    start = project(point)
  const end = tip && project(point.every((x, i) => x === tip[i]) ? handSockets(link)[0].point : tip)
  const grip = project(handSockets(link)[0].point)
  const t =
    end &&
    Math.min(
      1,
      ...[
        [end.x - start.x, w, start.x],
        [end.y - start.y, h, start.y],
      ].map(([d, span, origin]) =>
        Math.abs(d) < 1 ? 1 : Math.max(0, (d > 0 ? span - 36 - origin : 56 - origin) / d),
      ),
    )
  const marker =
    end && t !== undefined
      ? {
          x: MathUtils.clamp(start.x + t * (end.x - start.x), 70, w - 30),
          y: MathUtils.clamp(start.y + t * (end.y - start.y), 65, h - 38),
        }
      : undefined
  return (
    <>
      <svg className="ph-guides" aria-label="握柄与旋转中心">
        {marker && (
          <line
            x1={start.x}
            y1={start.y}
            x2={marker.x}
            y2={marker.y}
            stroke="#f5bf72"
            strokeDasharray="3 5"
          />
        )}
        {handSockets(link).map((slot) => {
          const p = project(slot.point)
          return (
            <circle
              key={slot.bone}
              cx={p.x}
              cy={p.y}
              r={5}
              fill="#101619ad"
              stroke="white"
              strokeWidth={1.5}
            />
          )
        })}
        <circle cx={start.x} cy={start.y} r="9" fill="none" stroke="#ffbf6d" strokeWidth={2} />
      </svg>
      {marker && (
        <>
          <button
            className="pv-tip"
            type="button"
            aria-label="拖动道具末端"
            title="拖动末端改变方向"
            onPointerDown={(e) => aim(e, false)}
            style={{ left: marker.x, top: marker.y }}
          >
            <MoveUpRight />
          </button>
          <button
            className="pv-tip"
            type="button"
            aria-label="转动刃面"
            title="左右拖动，绕握柄转动"
            onPointerDown={(e) => aim(e, true)}
            style={{ left: grip.x + 36, top: grip.y - 30 }}
          >
            <RotateCw />
          </button>
        </>
      )}
    </>
  )
}
