import { useState, type PointerEvent } from 'react'
import { type Camera, type Matrix4 } from 'three'
import { ikChains } from '../creative-scene/pose/ik.ts'
import { handles } from '../shootpose/adjust.ts'
import { limbFor } from './bodyMotion.ts'
import { bendArc, ends, knuckles, swivel, type End } from './limbArc.ts'
import { useStudio } from './session.ts'

export function BendControl({
  c,
  w,
  h,
  root,
  skin,
  begin,
}: {
  c: Camera
  skin: string
  w: number
  h: number
  root: Matrix4
  begin: (e: PointerEvent, end: End) => void
}) {
  const s = useStudio()
  const {
    view: { rig, take, change },
    part,
    setPart,
  } = s
  const [hover, show] = useState<End>()
  rig.set(take.pose)
  return (
    <>
      {ends.map((end) => {
        const key = ikChains[end][1]
        if (!rig.rig.mapping[key] || !rig.rig.mapping[end]) return null
        const arc = bendArc(rig, end, root, c, w, h)
        const { x, y } = arc.p
        if (x < 0 || x > w || y < 0 || y > h) return null
        const active = key === part,
          hot = active || hover === end
        const name = knuckles[end]
        return (
          <div
            key={key}
            className="pv-bend"
            data-related={
              hot ||
              limbFor(part) === end ||
              limbFor(skin) === end ||
              !!take.gear.some(
                (g) => g.link?.driver?.bone === end || g.link?.targets?.some((t) => t.bone === end),
              )
            }
            data-active={active}
            data-locked={!!arc.warning}
          >
            {hot && !arc.warning && (
              <svg className="ph-guides" aria-hidden="true">
                <polyline
                  points={Array.from({ length: 37 }, (_, i) =>
                    arc
                      .at((i - 18) * 3)
                      .toArray()
                      .join(','),
                  ).join(' ')}
                  fill="none"
                  stroke="#181a1f91"
                  strokeWidth="4"
                />
                <polyline
                  points={Array.from({ length: 37 }, (_, i) =>
                    arc
                      .at((i - 18) * 3)
                      .toArray()
                      .join(','),
                  ).join(' ')}
                  fill="none"
                  stroke="#ffcb85"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                />
                {[-54, 54].map((angle) => (
                  <circle key={angle} r={2.7} cx={arc.at(angle).x} cy={arc.at(angle).y} fill="#ffe0ae" />
                ))}
              </svg>
            )}
            <button
              className="pv-hinge"
              aria-label={'拖动' + name}
              aria-pressed={active}
              data-bone={key}
              title={arc.warning || name + ' · 保持' + handles[end] + '位置，拖动弯向'}
              style={{ left: x, top: y }}
              onPointerEnter={() => show(end)}
              onPointerLeave={() => show(undefined)}
              onPointerDown={(e) => begin(e, end)}
              onClick={(e) => {
                if (e.detail === 0) setPart(key)
              }}
              onKeyDown={(e) => {
                if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return
                e.preventDefault()
                setPart(key)
                if (arc.warning) return s.message(arc.warning)
                change(
                  swivel(rig, take, end, (e.shiftKey ? 1 : 5) * (e.key === 'ArrowLeft' ? -1 : 1)),
                  'bend' + end,
                )
              }}
            />
          </div>
        )
      })}
    </>
  )
}
