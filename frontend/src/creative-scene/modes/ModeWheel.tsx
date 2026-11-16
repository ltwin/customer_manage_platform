import { modeDirections, modeLabels, type Mode, type Wheel } from './modes.ts'

// Tab's mode wheel (design「模式轮盘」), drawn round where the pointer was
// when Tab went down. The modes the active object lacks are not drawn and
// their directions stay empty. A layer over the page takes the pointer
// while the wheel is open, so nothing behind it is clicked; the gesture is
// modes/modes.ts wheelStep, fed by SceneEditor.tsx.

const radius = 84

const offsets = {
  left: { x: -radius, y: 0 },
  right: { x: radius, y: 0 },
  up: { x: 0, y: -radius },
  down: { x: 0, y: radius },
} as const

type Point = { x: number; y: number }

export function ModeWheel({ wheel, current, onMove, onClick }: { wheel: Wheel; current: Mode; onMove: (p: Point) => void; onClick: (p: Point) => void }) {
  if (wheel.phase === 'closed') return null
  const { center, modes, hover } = wheel
  return (
    <div
      className="cc-scene-wheel-layer"
      onPointerMove={(e) => onMove({ x: e.clientX, y: e.clientY })}
      onPointerDown={(e) => {
        e.preventDefault()
        e.stopPropagation()
        onClick({ x: e.clientX, y: e.clientY })
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="cc-scene-wheel" role="menu" aria-label="模式轮盘" data-phase={wheel.phase} style={{ left: center.x, top: center.y }}>
        <span className="cc-scene-wheel-center" aria-hidden />
        {modes.map((m) => {
          const at = offsets[modeDirections[m]]
          return (
            <span
              key={m}
              role="menuitemradio"
              aria-checked={m === current}
              data-mode={m}
              data-hover={m === hover || undefined}
              className="cc-scene-wheel-item"
              style={{ transform: `translate(calc(${at.x}px - 50%), calc(${at.y}px - 50%))` }}
            >
              {modeLabels[m]}
            </span>
          )
        })}
      </div>
    </div>
  )
}
