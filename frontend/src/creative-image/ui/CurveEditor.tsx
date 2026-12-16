import { useLayoutEffect, useRef, useState, type PointerEvent as Pointer } from 'react'
import { curveSampler } from '../engine/adjustment'
import type { AdjustmentChannel, CurvePoint, Levels } from '../state/adjustment'
import { ValueControl } from './ValueControl'

type Edit<T> = {
  value: T
  disabled: boolean
  start: () => void
  preview: (next: T | null) => void
  commit: (next: T) => void
}
type Plot = { bins?: Uint32Array; channel: AdjustmentChannel }
const clamp = (n: number, min = 0, max = 255) => Math.max(min, Math.min(max, Math.round(n)))

function Histogram({ bins }: Pick<Plot, 'bins'>) {
  if (!bins) return null
  const peak = Math.max(1, ...bins)
  const path = Array.from(bins, (n, x) => n ? 'M' + x + ' 255v-' + Math.round(n / peak * 250) : '').join('')
  return <path d={path} className="cc-adjust-hist" strokeWidth="1.1" />
}

// Hold the starting values across re-renders. Losing capture, blur or Esc
// must cancel even if the last preview was still queued for the next frame.
function useDrag<T>(edit: Edit<T>) {
  const drag = useRef<{ id: number; owner: Element; update: (e: Pointer) => T; last: T } | null>(null)
  const cancel = useRef(() => {})
  function finish(commit: boolean) {
    const d = drag.current
    if (!d) return
    drag.current = null
    d.owner.removeAttribute('data-adjustment-drag')
    if (d.owner.hasPointerCapture(d.id)) d.owner.releasePointerCapture(d.id)
    if (commit && !edit.disabled) edit.commit(d.last)
    else edit.preview(null)
  }
  useLayoutEffect(() => { cancel.current = () => finish(false) })
  useLayoutEffect(() => {
    const reset = () => cancel.current()
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !drag.current) return
      e.preventDefault()
      e.stopPropagation()
      reset()
    }
    if (edit.disabled) reset()
    window.addEventListener('blur', reset)
    window.addEventListener('keydown', key, true)
    return () => {
      window.removeEventListener('blur', reset)
      window.removeEventListener('keydown', key, true)
      reset()
    }
  }, [edit.disabled])
  return {
    active: () => drag.current !== null,
    begin(e: Pointer, update: (e: Pointer) => T, initial: T) {
      if (edit.disabled || drag.current || !e.isPrimary || e.button !== 0) return
      e.currentTarget.setPointerCapture(e.pointerId)
      e.currentTarget.setAttribute('data-adjustment-drag', '')
      edit.start()
      drag.current = { id: e.pointerId, owner: e.currentTarget, update, last: initial }
      edit.preview(initial)
    },
    events: {
      onPointerMove(e: Pointer) {
        const d = drag.current
        if (!d || d.id !== e.pointerId) return
        d.last = d.update(e)
        edit.preview(d.last)
      },
      onPointerUp(e: Pointer) { if (drag.current?.id === e.pointerId) finish(true) },
      onPointerCancel(e: Pointer) { if (drag.current?.id === e.pointerId) finish(false) },
      onLostPointerCapture(e: Pointer) { if (drag.current?.id === e.pointerId) finish(false) },
    },
  }
}

export function CurveEditor(edit: Edit<CurvePoint[]> & Plot) {
  const { value: points, disabled, bins, channel } = edit
  const [index, setIndex] = useState(0)
  const drag = useDrag(edit)
  const selected = Math.min(index, points.length - 1)
  const [x, y] = points[selected]
  const sample = curveSampler(points)
  const path = Array.from({ length: 256 }, (_, i) => i + ',' + (255 - sample(i))).join(' ')
  const min = selected ? points[selected - 1][0] + 1 : 0
  const max = selected < points.length - 1 ? points[selected + 1][0] - 1 : 255
  const endpoint = !selected || selected === points.length - 1
  const change = (px: number, py: number): CurvePoint[] =>
    points.with(selected, [endpoint ? x : clamp(px, min, max), clamp(py)])
  function down(e: Pointer<SVGSVGElement>) {
    if (disabled || e.button || !e.isPrimary) return
    const plot = e.currentTarget
    plot.focus()
    const box = plot.getBoundingClientRect()
    const xy = (p: Pointer): CurvePoint => [clamp((p.clientX - box.left) * 255 / box.width),
      clamp((box.bottom - p.clientY) * 255 / box.height)]
    const [u, v] = xy(e)
    const distances = points.map(([a,b]) => Math.hypot(a - u, b - v))
    let at = distances.indexOf(Math.min(...distances))
    let initial = points
    if (distances[at] * box.width > 8 * 255) {
      if (points.length === 16 || points.some(([a]) => a === u)) return
      at = points.findIndex(([a]) => a > u)
      initial = points.toSpliced(at, 0, [u, v])
    }
    setIndex(at)
    drag.begin(e, p => {
      const [a, b] = xy(p)
      const input = !at || at === initial.length - 1 ? initial[at][0]
        : clamp(a, initial[at - 1][0] + 1, initial[at + 1][0] - 1)
      return initial.with(at, [input, b])
    }, initial)
  }

  return <>
    <svg className="cc-curve-plot" data-adjustment-keys="" data-channel={channel} viewBox="0 0 255 255"
      tabIndex={0} role="application" aria-label="曲线图，点击添加节点，方向键微调，删除键移除中间节点"
      aria-disabled={disabled} onPointerDown={down} {...drag.events}
      onKeyDown={e => {
        if (disabled || e.currentTarget.hasAttribute('data-adjustment-drag')) return
        const step = e.shiftKey ? 10 : 1
        let next: CurvePoint[]
        switch (e.key) {
          case 'ArrowLeft': next = change(x - step, y); break
          case 'ArrowRight': next = change(x + step, y); break
          case 'ArrowDown': next = change(x, y - step); break
          case 'ArrowUp': next = change(x, y + step); break
          case 'Delete': case 'Backspace':
            if (endpoint) return
            next = points.toSpliced(selected, 1)
            setIndex(selected - 1)
            break
          case 'Home': setIndex(0); e.preventDefault(); return
          case 'End': setIndex(points.length - 1); e.preventDefault(); return
          case '[': case ']':
            setIndex(clamp(selected + (e.key === '[' ? -1 : 1), 0, points.length - 1))
            e.preventDefault()
            return
          default: return
        }
        e.preventDefault()
        edit.start()
        edit.commit(next)
      }}>
      <Histogram bins={bins} />
      <path className="cc-curve-grid" d="M64 0v255 M128 0v255 M192 0v255 M0 64h255 M0 128h255 M0 192h255 M0 255L255 0" />
      <polyline points={path} fill="none" stroke="currentColor" strokeWidth="2" />
      {points.map(([a,b], i) => <circle key={i} cx={a} cy={255 - b} r={i === selected ? 6 : 4.5}
        fill={i === selected ? 'currentColor' : 'var(--s0)'} stroke="currentColor" strokeWidth="2" />)}
    </svg>
    <div className="cc-adjust-pair">
      {(['输入', '输出'] as const).map((label,i) => {
        const next = (n: number) => i ? change(x, n) : change(n, y)
        return <ValueControl key={label} className="cc-adjust-number" label={label} value={i ? y : x}
          min={i ? 0 : min} max={i ? 255 : max} disabled={disabled || (!i && endpoint)}
          onStart={edit.start} onPreview={n => edit.preview(n === null ? null : next(n))}
          onChange={n => edit.commit(next(n))} />
      })}
    </div>
  </>
}

const handles = ['输入黑点', '输入灰点', '输入白点', '输出黑点', '输出白点']
// Map a log decade on each side of 1.00 to half the input interval.
export function LevelsEditor(edit: Edit<Levels> & Plot) {
  const { value, bins, channel, disabled } = edit
  const drag = useDrag(edit)
  const [black, gamma, white, low, high] = value
  const gray = black + (white - black) * (1 - Math.log10(gamma / 100)) / 2
  const positions = [black, gray, white, low, high]
  function handle(i: number) {
    const label = handles[i]
    const factor = i === 1 ? 100 : 1
    const min = i === 1 ? 10 : i === 2 ? black + 1 : 0
    const max = i === 1 ? 999 : i === 0 ? white - 1 : 255
    const next = (n: number): Levels => {
      const copy: Levels = [...value]
      copy[i] = clamp(n, min, max)
      return copy
    }
    return <button key={label} type="button" role="slider" aria-label={label + '手柄'} aria-valuemin={min / factor}
      aria-valuemax={max / factor} aria-valuenow={value[i] / factor} disabled={disabled} data-index={i}
      data-adjustment-keys="" style={{ left: positions[i] * 100 / 255 + '%' }} {...drag.events}
      onPointerDown={e => {
        const box = e.currentTarget.parentElement!.getBoundingClientRect()
        const from = e.clientX
        drag.begin(e, p => {
          const x = positions[i] + (p.clientX - from) * 255 / box.width
          return next(i === 1 ? 100 * 10 ** (1 - 2 * (x - black) / (white - black)) : x)
        }, value)
      }}
      onKeyDown={e => {
        if (disabled || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return
        e.preventDefault()
        if (drag.active()) return
        // Gamma increases towards the left. Vertical keys still edit the value.
        const increase = e.key === 'ArrowUp' || e.key === (i === 1 ? 'ArrowLeft' : 'ArrowRight')
        const sign = increase ? 1 : -1
        edit.start()
        edit.commit(next(value[i] + sign * (e.shiftKey ? 10 : 1)))
      }} />
  }
  function input(i: number) {
    const factor = i === 1 ? 100 : 1
    const next = (n: number): Levels => {
      const copy: Levels = [...value]
      copy[i] = Math.round(n * factor)
      return copy
    }
    return <ValueControl key={i} className="cc-adjust-number" label={handles[i]}
      caption={i === 1 ? '灰' : i === 0 || i === 3 ? '黑' : '白'}
      min={i === 1 ? .1 : i === 2 ? black + 1 : 0} max={i === 1 ? 9.99 : i === 0 ? white - 1 : 255}
      step={1 / factor} disabled={disabled} value={value[i] / factor}
      onStart={edit.start} onPreview={n => edit.preview(n === null ? null : next(n))}
      onChange={n => edit.commit(next(n))} />
  }
  return <div className="cc-levels">
    <svg viewBox="0 0 255 255" preserveAspectRatio="none" data-channel={channel}><Histogram bins={bins} /></svg>
    <div className="cc-levels-handles">{handle(0)}{handle(1)}{handle(2)}</div>
    <div className="cc-adjust-pair">{input(0)}{input(1)}{input(2)}</div>
    <div className="cc-levels-handles is-output">{handle(3)}{handle(4)}</div>
    <div className="cc-adjust-pair"><span>输出</span>{input(3)}{input(4)}</div>
  </div>
}
