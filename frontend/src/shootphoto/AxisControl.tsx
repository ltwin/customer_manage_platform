import { Vector3 } from 'three'
import { pivotOf, type Axis, type Mode } from '../creative-scene/transform/modal.ts'
import type { Station } from './session.ts'
import type { useTransform } from './useTransform.ts'
import { jointIssue, jointTarget } from './jointTransform.ts'
import { transformTargets } from './transforms.ts'
import type { PointerEvent } from 'react'

type Controls = ReturnType<typeof useTransform>
const colors = ['#ff686b', '#79d786', '#66adff']
export function AxisControl({
  s,
  ctl,
  start,
}: {
  s: Station
  ctl: Controls
  start: (e: PointerEvent, mode: Mode, axis: Axis) => void
}) {
  const mode = ctl.tool === 'move' ? 'grab' : ctl.tool
  if (mode === 'box' || mode === 'tweak' || !s.current) return null
  const joint = jointTarget(s)
  if (joint && jointIssue(s, mode)) return null
  const targets = joint ? [joint] : transformTargets(s, s.selection.selected)
  if (!targets.length) return null
  const pivot = pivotOf(targets)
  const center = ctl.view.toScreen(pivot)
  const pixels =
    Math.max(
      ...colors.map((_, i) =>
        ctl.view.toScreen(pivot.clone().add(new Vector3().setComponent(i, 0.01))).distanceTo(center),
      ),
    ) * 100
  const factor = 1 / Math.max(0.01, pixels)
  const size = mode === 'rotate' ? 49 : 68
  return (
    <svg
      className="pv-gizmo"
      aria-label="变换手柄"
      style={{ left: center.x, top: center.y }}
      viewBox="-86 -86 172 172"
    >
      <circle r="5" fill="#222b" stroke="#fff" strokeWidth="2" />
      {([0, 1, 2] as Axis[]).map((axis) => {
        const u = new Vector3().setComponent(axis, 1)
        const project = (p: Vector3) =>
          ctl.view.toScreen(p.multiplyScalar(factor * size).add(pivot)).sub(center)
        const a = project(u.clone())
        const points =
          mode === 'rotate'
            ? Array.from({ length: 65 }, (_, i) => {
                const b = (i * Math.PI) / 32
                return project(
                  new Vector3()
                    .setComponent((axis + 1) % 3, Math.cos(b))
                    .setComponent((axis + 2) % 3, Math.sin(b)),
                )
                  .toArray()
                  .join(',')
              }).join(' ')
            : '0,0 ' + a.toArray().join(',')
        if (mode !== 'rotate' && a.length() < 10) return null
        return (
          <g
            key={axis}
            aria-label={
              ['X', 'Y', 'Z'][axis] +
              ' 轴' +
              (mode === 'rotate' ? '旋转' : mode === 'scale' ? '缩放' : '移动')
            }
            role="button"
            stroke={colors[axis]}
            fill="none"
            onPointerDown={(e) => start(e, mode, axis)}
          >
            <polyline stroke="transparent" strokeWidth="14" points={points} />
            <polyline className="pv-line" strokeWidth="2.5" points={points} />
            {mode !== 'rotate' && (
              <g transform={'translate(' + a.x + ' ' + a.y + ')'}>
                {mode === 'scale' ? (
                  <rect width="18" height="18" x="-9" y="-9" rx="3" fill={colors[axis]} />
                ) : (
                  <circle r="10" fill={colors[axis]} />
                )}
                <text textAnchor="middle" dy="4" fill="#111621" stroke="none" fontSize="11" fontWeight="700">
                  {['X', 'Y', 'Z'][axis]}
                </text>
              </g>
            )}
          </g>
        )
      })}
    </svg>
  )
}
