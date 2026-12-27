import { useRef, useState } from 'react'
import { GripHorizontal, Eye, EyeOff } from 'lucide-react'
import { Photo } from './Picker.tsx'
import type { Picture } from './group.ts'

export function Overlay({ pic }: { pic: Picture }) {
  const [pos, place] = useState({ x: 16, y: 100 })
  const [width, resize] = useState(210)
  const [opacity, fade] = useState(90)
  const [hidden, hide] = useState(false)
  const drag = useRef<{ x: number; y: number } | undefined>(undefined)
  return (
    <div
      className="rs-overlay"
      style={{ left: pos.x, top: pos.y, width: hidden ? 'auto' : width }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div
        className="rs-handle"
        onPointerDown={(e) => {
          drag.current = { x: e.clientX - pos.x, y: e.clientY - pos.y }
          e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onPointerMove={(e) => {
          if (!drag.current) return
          const { clientWidth: w, clientHeight: h } = e.currentTarget.parentElement!.parentElement!
          place({
            x: Math.min(w - 96, Math.max(0, e.clientX - drag.current.x)),
            y: Math.min(h - 48, Math.max(0, e.clientY - drag.current.y)),
          })
        }}
        onLostPointerCapture={() => {
          drag.current = undefined
        }}
      >
        <GripHorizontal size={14} />
        参考 · {pic.label}
        <button
          aria-label={hidden ? '显示参考' : '隐藏参考'}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => hide(!hidden)}
        >
          {hidden ? <Eye size={15} /> : <EyeOff size={15} />}
        </button>
      </div>
      {!hidden && (
        <>
          <div style={{ opacity: opacity / 100, pointerEvents: 'none' }}>
            <Photo key={pic.source} pic={pic} />
          </div>
          <div className="rs-handle">
            <label>
              大小
              <input
                aria-label="参考大小"
                type="range"
                min={140}
                max={540}
                value={width}
                onChange={(e) => resize(+e.target.value)}
              />
            </label>
            <label>
              透明度
              <input
                aria-label="参考透明度"
                type="range"
                min={0}
                max={95}
                value={100 - opacity}
                onChange={(e) => fade(100 - Number(e.target.value))}
              />
            </label>
          </div>
        </>
      )}
    </div>
  )
}
