import { useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { Vector3 } from 'three'
import { Maximize, ZoomIn, ZoomOut } from 'lucide-react'
import { worldOf } from '../../../creative-scene/state/world.ts'
import type { Pt } from '../../camera/match.ts'
import type { CompositionTools } from '../useComposition.ts'
import { elementGeometry } from '../geometry.ts'
import type { Entry } from '../document.ts'
import type { Handle, Influence, Part } from './model.ts'
import { cutRegion } from './repair.ts'
import { activePart, influence, partAt, pinSpace, putPin, setRig } from './edit.ts'
import { editors, isBrush, previews } from './editorState.ts'

export type Temporary = { base: Entry; next: Entry }
type Props = {
  c: CompositionTools
  box: { left: number; top: number; width: number; height: number }
  preview: (value?: Temporary) => void
  draft?: Temporary
  children: ReactNode
}
type Drag =
  | { kind: 'pan'; x: number; y: number; origin: Pt }
  | { kind: 'brush'; mark: Influence }
  | { kind: 'cut'; points: Pt[] }
  | { kind: 'pin'; i: number; part: Part; start: Pt; pin: Handle }

const clamp = (v: number, min = -1, max = 1) => Math.max(min, Math.min(max, v))
const center = { x: 0.5, y: 0.5 }
function projectCard(
  o: NonNullable<CompositionTools['active']>,
  objects: CompositionTools['objects'],
  frame: NonNullable<CompositionTools['frame']>,
  image: NonNullable<Entry['image']>,
) {
  const camera = frame.camera
  const world = worldOf(objects)(o.id)
  const g = elementGeometry(o, image)
  const a = g.getAttribute('position'),
    n = Math.round(Math.sqrt(a.count)) - 1
  const vertex = (i: number) => new Vector3().fromBufferAttribute(a, i)
  g.dispose()
  return (pt: Pt) => {
    const x = pt.x * n,
      y = pt.y * n,
      i = clamp(Math.floor(x), 0, n - 1),
      j = clamp(Math.floor(y), 0, n - 1)
    const row = (r: number) => {
      const k = r * (n + 1) + i
      return vertex(k).lerp(vertex(k + 1), x - i)
    }
    const v = row(j)
      .lerp(row(j + 1), y - j)
      .applyMatrix4(world)
      .project(camera)
    return { x: (1 + v.x) / 2, y: (1 - v.y) / 2 }
  }
}
// All revisions during a stroke are private to the preview. A pointer-up
// produces exactly one undo operation; cancellation never writes the draft.
export function ProxyStage({ c, box, preview, draft, children }: Props) {
  const w = c.work!,
    tool = w.tool,
    entry = c.entry!,
    image = entry.image!,
    r = entry.subject!.rig!
  const index = activePart(r, w.part),
    part = r.parts[index]
  const cutting = tool === 'trim' || tool === 'split'
  const brush = isBrush(tool) || cutting
  const [trail, mark] = useState<Pt[]>([])
  const [origin, offset] = useState(center)
  const [zoom, magnify] = useState(1)
  const [cursor, hover] = useState<Pt>()
  const [hint, note] = useState('')
  const drag = useRef<Drag | undefined>(undefined)
  const pending = useRef<Entry | undefined>(undefined)
  const project = useMemo(
    () => projectCard(c.active!, c.objects, c.frame!, image),
    [c.active, c.objects, c.frame, image],
  )
  function onCard(screen: Pt) {
    const hit = c.imagePoint(screen)
    if (hit || isBrush(tool)) return hit
    // A silhouette handle often ends up just outside the rectangular cutout.
    // Invert the registered surface's extrapolation near the boundary.
    let uv = { ...center }
    for (let n = 0; n < 6; n++) {
      const a = project(uv)
      const b = project({ ...uv, x: uv.x + 0.001 })
      const d = project({ ...uv, y: uv.y + 0.001 })
      const x = b.x - a.x,
        y = b.y - a.y,
        z = d.x - a.x,
        t = d.y - a.y
      const det = x * t - y * z
      if (Math.abs(det) < 1e-14) return
      uv = {
        x: uv.x + (0.001 * ((screen.x - a.x) * t - (screen.y - a.y) * z)) / det,
        y: uv.y + (0.001 * ((screen.y - a.y) * x - (screen.x - a.x) * y)) / det,
      }
    }
    if (!cutting && Math.max(Math.abs(uv.x - 0.5), Math.abs(uv.y - 0.5)) > 0.85) return
    const mapped = project(uv)
    if (Math.hypot(mapped.x - screen.x, mapped.y - screen.y) < 0.001) return uv
  }
  const shown = draft?.base === entry ? draft.next.subject!.rig!.parts[index] : part
  useLayoutEffect(() => {
    drag.current = undefined
    pending.current = undefined
    preview(undefined)
    note('')
    hover(undefined)
    mark([])
  }, [entry, tool, index, preview])
  const pos = (uv: Pt) => {
    const p = project(uv)
    return { x: (p.x - origin.x) * zoom + 0.5, y: (p.y - origin.y) * zoom + 0.5 }
  }
  const point = (e: PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    return {
      x: origin.x + ((e.clientX - rect.left) / rect.width - 0.5) / zoom,
      y: origin.y + ((e.clientY - rect.top) / rect.height - 0.5) / zoom,
    }
  }
  const toPart = (uv: Pt) => pinSpace(uv, image.bounds, part.bounds)
  const toImage = (pt: Pt) => pinSpace(pt, part.bounds, image.bounds)
  const place = (p: Handle) => pos(toImage({ x: p.x + p.dx, y: p.y + p.dy }))
  const pixels = (a: Pt, b: Pt) => Math.hypot((a.x - b.x) * box.width, (a.y - b.y) * box.height)
  const span = (uv: Pt, radius: number) => pixels(pos(uv), pos({ x: uv.x + radius, y: uv.y }))
  const rad = (p: Handle) => (p.radius * Math.max(part.bounds.width, part.bounds.height)) / image.bounds.width
  function apply(next: Entry) {
    pending.current = next
    preview({ base: entry, next })
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current
    if (d?.kind === 'pan') {
      offset({
        x: clamp(d.origin.x - (e.clientX - d.x) / (box.width * zoom), 0, 1),
        y: clamp(d.origin.y - (e.clientY - d.y) / (box.height * zoom), 0, 1),
      })
      return
    }
    if (tool === 'check') return
    const uv = onCard(point(e))
    hover(uv)
    if (!uv || !d) return
    if (d.kind === 'cut') {
      d.points = [...d.points, uv]
      mark(d.points)
    } else if (d.kind === 'brush') {
      d.mark = { ...d.mark, points: [...d.mark.points, uv] }
      apply(influence(entry, d.mark, true))
    } else {
      const pt = toPart(uv)
      const pin = { ...d.pin }
      const dx = pt.x - d.start.x,
        dy = pt.y - d.start.y
      if (pin.fixed) {
        pin.x += dx
        pin.y += dy
      } else if (tool === 'push') pin.dz = clamp(pin.dz - dy)
      else {
        pin.dx = clamp(pin.dx + dx)
        pin.dy = clamp(pin.dy + dy)
      }
      apply(setRig(entry, partAt(r, index, putPin(d.part, d.i, pin))))
    }
  }
  function down(e: PointerEvent<HTMLDivElement>) {
    e.stopPropagation()
    if (drag.current || e.button > 1) return
    c.focus()
    e.currentTarget.setPointerCapture(e.pointerId)
    if (e.button === 1 || e.altKey || tool === 'check') {
      drag.current = { kind: 'pan', origin, x: e.clientX, y: e.clientY }
      return
    }
    const screen = point(e)
    const uv = onCard(screen)
    if (!uv) return note('请在当前主体内操作')
    if (c.locked(w.owner)) return note('请先解锁物件')
    note('')
    hover(uv)
    if (tool === 'photo' || tool === 'model' || tool === 'reset') {
      if (entry.subject?.normal !== 'map') return note('请先启用法线贴图')
      const mark = {
        prefer: tool,
        points: [uv],
        erase: tool === 'reset',
        opacity: w.opacity,
        softness: 0.65,
        radius: w.radius,
      }
      drag.current = { kind: 'brush', mark }
      apply(influence(entry, mark, true))
      return
    }
    if (part.locked) return note('当前部件形状已锁定')
    if (cutting) {
      drag.current = { kind: 'cut', points: [uv] }
      mark([uv])
      return
    }
    const start = toPart(uv)
    let i = part.pins.findLastIndex((pin) => pixels(place(pin), pos(uv)) <= 10)
    if (i < 0) i = part.pins.length
    const pin = part.pins[i] ?? { ...start, dx: 0, dy: 0, dz: 0, radius: w.radius, fixed: tool === 'fixed' }
    c.setWork({ pin: i })
    drag.current = { kind: 'pin', i, part, pin, start }
    if (!part.pins[i]) apply(setRig(entry, partAt(r, index, putPin(part, i, pin))))
  }
  function finish(commit: boolean) {
    if (commit && drag.current?.kind === 'cut' && cutting && !c.locked(w.owner)) {
      try {
        const edited = cutRegion(entry, index, tool, drag.current.points, w.radius)
        c.patch(
          [w.owner],
          (e) => (entry === e ? edited : e),
          tool === 'trim' ? '隐藏局部三角面' : '拆分几何部件',
        )
        if (tool === 'split') c.setWork({ part: r.parts.length, tool: 'check', pin: undefined })
      } catch (error) {
        note(error instanceof Error ? error.message : '无法拆分')
      }
    }
    mark([])
    const next = pending.current
    if (commit && next && drag.current && !c.locked(w.owner)) {
      c.patch([w.owner], (e) => (e === entry ? next : e), brush ? '手绘受光范围' : '调整模型局部形状')
    }
    pending.current = undefined
    drag.current = undefined
    preview(undefined)
  }
  function changeZoom(amount: number) {
    const next = clamp(amount, 1, 8)
    if (next === 1) offset(center)
    else if (zoom === 1) offset(project(center))
    magnify(next)
  }
  const circle = cursor && pos(cursor)
  const reach = brush
    ? w.radius
    : (w.radius * Math.max(part.bounds.width, part.bounds.height)) / image.bounds.width
  return (
    <>
      <div
        className="px-stage"
        style={{ ...box, cursor: tool === 'check' ? 'grab' : 'crosshair' }}
        aria-label="代理修形视口"
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={() => finish(true)}
        onPointerCancel={() => finish(false)}
        onLostPointerCapture={() => finish(false)}
        onPointerLeave={() => hover(undefined)}
        onWheel={(e) => {
          e.stopPropagation()
          changeZoom(zoom * (e.deltaY > 0 ? 0.88 : 1.12))
        }}
      >
        <div
          style={{
            position: 'absolute',
            left: (0.5 - origin.x * zoom) * 100 + '%',
            top: (0.5 - origin.y * zoom) * 100 + '%',
            width: zoom * 100 + '%',
            height: zoom * 100 + '%',
          }}
        >
          {children}
        </div>
        <svg viewBox={'0 0 ' + box.width + ' ' + box.height} aria-hidden="true">
          {trail.length > 0 && (
            <polyline
              points={trail
                .map((pt) => {
                  const p = pos(pt)
                  return p.x * box.width + ',' + p.y * box.height
                })
                .join(' ')}
              stroke={tool === 'trim' ? '#ff7258ac' : '#78cfffbb'}
              fill="none"
              strokeWidth={2 * span(trail[0], reach)}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}
          {cursor && circle && tool !== 'check' && (
            <circle
              cx={circle.x * box.width}
              cy={circle.y * box.height}
              r={span(cursor, reach)}
              fill="#ffffff0c"
              stroke="#ffffffb8"
              strokeDasharray={brush ? undefined : '3 3'}
            />
          )}
          {!brush &&
            tool !== 'check' &&
            shown.pins.map((p, i) => {
              const xy = place(p),
                x = xy.x * box.width,
                y = xy.y * box.height
              const color = p.fixed ? '#ffc06a' : '#9efae4'
              return (
                <g key={i}>
                  {w.pin === i && (
                    <circle
                      cx={x}
                      cy={y}
                      r={span(toImage(p), rad(p))}
                      stroke={color}
                      fill="none"
                      strokeDasharray="4 3"
                    />
                  )}
                  <circle
                    cx={x}
                    cy={y}
                    r={w.pin === i ? 9 : 7}
                    fill="#132328"
                    stroke={color}
                    strokeWidth="1.5"
                  />
                  <text x={x} y={y + 3.5} textAnchor="middle" fontSize="10" fill={color}>
                    {p.fixed ? '◆' : i + 1}
                  </text>
                </g>
              )
            })}
        </svg>
      </div>
      <aside className="cx cx-instruction px-bar" onPointerDown={(e) => e.stopPropagation()}>
        <b>
          {editors[tool][0]} · {previews[w.view]}
        </b>
        {hint ? <span role="status">{hint}</span> : <span>{zoom > 1 ? 'Alt 拖动平移' : '滚轮缩放'}</span>}
        <button aria-label="缩小修形视口" disabled={zoom <= 1} onClick={() => changeZoom(zoom / 1.5)}>
          <ZoomOut />
        </button>
        <button aria-label="适合画面" onClick={() => changeZoom(1)}>
          <Maximize />
          {Math.round(zoom * 100)}%
        </button>
        <button aria-label="放大修形视口" disabled={zoom >= 8} onClick={() => changeZoom(zoom * 1.5)}>
          <ZoomIn />
        </button>
        <button onClick={c.end}>结束 · Esc</button>
      </aside>
    </>
  )
}
