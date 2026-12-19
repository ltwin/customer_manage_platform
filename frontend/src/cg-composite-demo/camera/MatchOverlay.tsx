import { useMemo, useRef, type PointerEvent } from 'react'
import { clamp, horizonPoint, pitchAt, gridLines, type Pt, type Line } from './match.ts'
import type { MatchPanelState } from './useMatch.ts'

export function MatchOverlay({
  state: d,
  frame,
}: {
  state: MatchPanelState
  frame: { width: number; height: number; left: number; top: number }
}) {
  const { lens: m, tool, size, locks } = d
  const drag = useRef<((p: Pt) => void) | null>(null)
  const { width: w, height: h } = frame
  const x = (p: Pt) => p.x * w,
    y = (p: Pt) => p.y * h
  function point(e: PointerEvent<SVGSVGElement>) {
    const r = e.currentTarget.getBoundingClientRect()
    return { x: clamp((e.clientX - r.left) / r.width, 0, 1), y: clamp((e.clientY - r.top) / r.height, 0, 1) }
  }
  const dot = (p: Pt, color: string, label: string, move?: (p: Pt) => void) => (
    <g
      transform={`translate(${x(p)},${y(p)})`}
      className={move ? 'movable' : ''}
      onPointerDown={(e) => {
        e.stopPropagation()
        if (move) {
          e.currentTarget.ownerSVGElement!.setPointerCapture(e.pointerId)
          drag.current = move
        }
      }}
    >
      <circle r={14} fill="transparent" />
      <circle r={6} fill="#14181e" stroke={color} strokeWidth={2.2} />
      <circle r={2} fill={color} />
      <text
        x={x(p) > w - 80 ? -11 : 11}
        textAnchor={x(p) > w - 80 ? 'end' : 'start'}
        y={y(p) < 26 ? 23 : -11}
        fill={color}
      >
        {label}
      </text>
    </g>
  )
  const rule = ([a, b]: Line, color: string, key: string, dash = false) => (
    <line
      key={key}
      x1={x(a)}
      x2={x(b)}
      y1={y(a)}
      y2={y(b)}
      stroke={color}
      strokeWidth={1.6}
      strokeDasharray={dash ? '6 4' : undefined}
    />
  )
  const dragHorizon = (p: Pt) => d.editLens({ pitch: pitchAt(m, size, p) })
  const pivot = horizonPoint(m, size)
  const span = Math.min(size.width, size.height) * 0.34
  const ends = [horizonPoint(m, size, -span), horizonPoint(m, size, span)]
  const move = (p: Pt) => {
    if (tool === 'place' && d.target) d.revise({ place: p })
    else if (tool === 'horizon' && !locks.anchor) d.editLens({ anchor: p })
  }
  const grid = useMemo(() => (d.grid && !d.compare ? gridLines(m, size) : []), [d.grid, d.compare, m, size])
  const blue = '#86e5ff',
    amber = '#ffbf78',
    green = '#a2f2bc'
  return (
    <svg
      className="vf-match-overlay"
      style={{ ...frame }}
      aria-label="照片透视辅助线"
      onPointerDown={(e) => {
        if (d.compare || e.button !== 0) return
        e.currentTarget.setPointerCapture(e.pointerId)
        drag.current = move
        move(point(e))
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) drag.current?.(point(e))
      }}
      onLostPointerCapture={() => {
        drag.current = null
      }}
    >
      {!d.compare && (
        <>
          <g pointerEvents="none" fill="none">
            {grid.map(({ key, index: i, line: [a, b] }) => (
              <line
                key={key}
                x1={x(a)}
                y1={y(a)}
                x2={x(b)}
                y2={y(b)}
                stroke={i === 0 ? '#ffc782' : i % 2 ? '#f1faff46' : '#e9f7ff80'}
                strokeWidth={i === 0 ? 1.3 : 0.8}
              />
            ))}
          </g>
          {rule(
            [
              horizonPoint(m, size, -Math.hypot(size.width, size.height)),
              horizonPoint(m, size, Math.hypot(size.width, size.height)),
            ],
            blue,
            'horizon',
            tool !== 'horizon',
          )}
          {tool === 'horizon' && (
            <>
              {dot(pivot, blue, '地平线', locks.pitch ? undefined : dragHorizon)}
              {ends.map((p, i) => (
                <g key={i}>
                  {dot(
                    p,
                    blue,
                    i ? '倾角' : '',
                    locks.roll
                      ? undefined
                      : (q) => {
                          const a =
                            (Math.atan2((q.y - pivot.y) * size.height, (q.x - pivot.x) * size.width) * 180) /
                            Math.PI
                          const roll = i ? a : a > 0 ? a - 180 : a + 180
                          d.editLens({ roll, pitch: pitchAt({ ...m, roll }, size, pivot) })
                        },
                  )}
                </g>
              ))}
              {dot(m.anchor, amber, '地面原点', locks.anchor ? undefined : (p) => d.editLens({ anchor: p }))}
            </>
          )}
          {tool === 'scale' && (
            <>
              {rule(d.ruler, green, 'ruler')}
              {d.ruler.map((p, i) => (
                <g key={i}>
                  {dot(p, green, i ? '顶端' : '落地点', (q) => {
                    const ruler: Line = [...d.ruler]
                    ruler[i] = q
                    d.revise({ ruler })
                  })}
                </g>
              ))}
            </>
          )}
          {tool === 'lines' &&
            d.lines.map((line, i) => (
              <g key={i}>
                {rule(line, i < 2 ? amber : green, String(i))}
                {line.map((p, j) => (
                  <g key={j}>
                    {dot(p, i < 2 ? amber : green, j ? '' : (i < 2 ? 'X' : 'Z') + ((i % 2) + 1), (q) => {
                      const lines = structuredClone(d.lines)
                      lines[i][j] = q
                      d.revise({ lines })
                    })}
                  </g>
                ))}
              </g>
            ))}
          {d.place &&
            (tool === 'place' || tool === 'horizon') &&
            dot(d.place, green, tool === 'place' ? (d.target?.name ?? '落点') : '物件落点', (q) =>
              d.revise({ place: q }),
            )}
        </>
      )}
    </svg>
  )
}
