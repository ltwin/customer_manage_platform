import type { Matrix4, Camera } from 'three'
import { useStudio } from './session.ts'
import { holdEnd, limbFor } from './bodyMotion.ts'
import { handles } from '../shootpose/adjust.ts'
import { segmentEnd, bodyHint } from './skinPick.ts'
export function SkinHint({
  part,
  root,
  c,
  w,
  h,
}: {
  part: string
  root: Matrix4
  c: Camera
  w: number
  h: number
}) {
  const {
    view: { rig, take },
    pins,
  } = useStudio()
  const limb = limbFor(part)
  const target = limb && take.gear.find((g) => g.link?.targets?.some((k) => k.bone === limb))
  const hint =
    limb && part !== limb && holdEnd(take, pins, limb)
      ? handles[limb] + '固定 · 拖动调弯向'
      : target
        ? target.link?.mode === 'fixed'
          ? '手已固定 · 直接移动道具'
          : '副手 · 沿握柄滑动'
        : bodyHint(part)
  if (!rig.rig.mapping[part]) return null
  rig.set(take.pose)
  const end = segmentEnd(part)
  const a = rig.point(part)
  const b = rig.rig.mapping[end] ? rig.point(end) : a.clone()
  if (part === 'head') {
    a.y += 0.046
    b.y += 0.11
  }
  const start = a.applyMatrix4(root).project(c)
  const finish = b.applyMatrix4(root).project(c)
  const x = ((start.x + 1) * w) / 2,
    y = ((1 - start.y) * h) / 2
  const x2 = ((finish.x + 1) * w) / 2,
    y2 = ((1 - finish.y) * h) / 2
  if (Math.abs(start.z) > 1) return null
  return (
    <div className="pv-skin" data-part={part}>
      <svg className="ph-guides">
        <line
          x1={x}
          y1={y}
          x2={x2}
          y2={y2}
          stroke="#ffb248"
          strokeWidth="19"
          opacity=".29"
          strokeLinecap="round"
        />
        <line x1={x} y1={y} x2={x2} y2={y2} stroke="#ffcd76" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
      <span
        style={{
          left: Math.min(Math.max((x + x2) / 2, 88), w - 88),
          top: Math.min(h - 55, Math.max(40, Math.min(y, y2) - 34)),
        }}
      >
        {hint}
      </span>
    </div>
  )
}
