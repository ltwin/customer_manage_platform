import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { RotateCcw, RotateCw } from 'lucide-react'
import type { BodyRig } from './body.ts'
import { xyz } from './body.ts'
import { lens, type Take } from './frame.ts'
import type { HandSide } from '../creative-scene/pose/semantic.ts'
import { Studio } from './studio.ts'

export function HandDetail({ rig, take, side }: { rig: BodyRig; take: Take; side: HandSide }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const detail = useRef<Studio | undefined>(undefined)
  const [angle, rotate] = useState(0)
  const [error, fail] = useState(false)
  useLayoutEffect(() => {
    try {
      detail.current = new Studio(canvas.current!)
    } catch {
      fail(true)
    }
    return () => {
      detail.current?.dispose()
      detail.current = undefined
    }
  }, [])
  useEffect(() => {
    const job = requestAnimationFrame(() => {
      if (!detail.current) return
      try {
        rig.set(take.pose)
        const spec = lens((side === 'left' ? 38 : -38) + angle, 16, 70, '3:2')
        spec.distance = 0.79
        spec.target = xyz(rig.palm(side).point)
        detail.current.draw(rig, { ...take, lens: spec }, 540, 360)
        fail(false)
      } catch {
        fail(true)
      }
    })
    return () => cancelAnimationFrame(job)
  }, [side, take, angle, rig])
  return (
    <div className="pr-magnify">
      <canvas ref={canvas} aria-label="手部预览" hidden={error} />
      {error ? (
        <small>手部放大暂不可用</small>
      ) : (
        <>
          <button className="pr-icon" aria-label="从左侧看手" onClick={() => rotate((a) => a - 45)}>
            <RotateCcw />
          </button>
          <button className="pr-icon" aria-label="从右侧看手" onClick={() => rotate((a) => a + 45)}>
            <RotateCw />
          </button>
        </>
      )}
    </div>
  )
}
