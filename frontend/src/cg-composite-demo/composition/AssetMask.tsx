import { useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type KeyboardEvent } from 'react'
import {
  Check,
  ArrowLeft,
  ArrowRight,
  Eraser,
  PenLine,
  RotateCcw,
  RotateCw,
  Minus,
  Plus,
  Scan,
  UserRound,
  WandSparkles,
  X,
} from 'lucide-react'
import type { Pt } from '../camera/match.ts'
import { newCanvas } from '../shotImages.ts'
import type { MaskEdit } from './useComposition.ts'
import type { ElementImage, Stroke } from './document.ts'
import { assignedMask, cutoutThumb, separate, type Cutout } from './instances.ts'
import { elementImage, predictMask } from './media.ts'

type Tool = 'point' | 'box' | 'brush' | 'erase'
type Action = Stroke & { box?: boolean; mask?: HTMLCanvasElement; replace?: boolean }
type Props = {
  edit: MaskEdit
  onApply: (images: ElementImage[], align: boolean, light?: boolean) => void
  close: () => void
}
function paintMask(edit: MaskEdit, steps: Action[], scale: number) {
  const src = edit.source.pixels
  const w = Math.max(1, Math.round(src.width * scale)),
    h = Math.max(1, Math.round(src.height * scale))
  const c = newCanvas(w, h),
    ctx = c.getContext('2d')!
  if (edit.initial) ctx.drawImage(edit.initial, 0, 0, w, h)
  else if (edit.image) ctx.fillRect(0, 0, w, h)
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'
  for (const s of steps) {
    if (s.replace) ctx.clearRect(0, 0, w, h)
    ctx.globalCompositeOperation = s.erase ? 'destination-out' : 'source-over'
    if (s.mask) {
      ctx.drawImage(s.mask, 0, 0, w, h)
      continue
    }
    const p = s.points[0],
      q = s.points.at(-1)!
    if (!p) continue
    if (s.box) {
      ctx.fillRect(p.x * w, p.y * h, (q.x - p.x) * w, (q.y - p.y) * h)
      continue
    }
    ctx.lineWidth = 2 * s.radius * w
    ctx.beginPath()
    ctx.moveTo(p.x * w, p.y * h)
    for (const pt of s.points) ctx.lineTo(pt.x * w + 0.001, pt.y * h)
    ctx.stroke()
  }
  return c
}
export function AssetMask({ edit, onApply, close }: Props) {
  const c = useRef<HTMLCanvasElement>(null)
  const root = useRef<HTMLElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const reset = { zoom: 1, x: 0, y: 0 }
  const [view, setView] = useState(reset)
  const [pan, setPan] = useState(false)
  const grab = useRef<Pt | null>(null)
  const redo = useRef<Action[]>([])
  const [operation, setOperation] = useState<'new' | 'add' | 'subtract'>('new')
  const [queue, store] = useState<(Cutout & { thumb: string })[]>([])
  const [slot, place] = useState<number>()
  const position = Math.min(slot ?? queue.length, queue.length)
  const [compare, showOverlap] = useState(false)
  const [initial, setInitial] = useState(edit.initial)
  const [frontFirst, resolveOverlap] = useState(false)
  const [name, rename] = useState('')
  const [steps, setSteps] = useState<Action[]>([])
  const [tool, setTool] = useState<Tool>(edit.id || edit.initial ? 'erase' : 'point')
  const [hover, setHover] = useState<Pt>()
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const [placement, setPlacement] = useState(edit.align ? 'aligned' : 'free')
  const [ghost, setGhost] = useState(true)
  const [radius, size] = useState(1.1)
  const src = edit.source.pixels
  const drag = useRef<Action | null>(null)
  const controller = useRef<AbortController | null>(null)
  useLayoutEffect(() => {
    root.current?.focus({ preventScroll: true })
    const el = stage.current!
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      const box = el.getBoundingClientRect()
      zoom(
        Math.exp(-Math.sign(e.deltaY) * 0.2),
        e.clientX - box.left - box.width / 2,
        e.clientY - box.top - box.height / 2,
      )
    }
    const release = () => {
      grab.current = null
      setPan(false)
    }
    el.addEventListener('wheel', wheel, { passive: false })
    window.addEventListener('blur', release)
    return () => {
      el.removeEventListener('wheel', wheel)
      window.removeEventListener('blur', release)
      controller.current?.abort()
    }
  }, [])
  function zoom(factor: number, x = 0, y = 0) {
    setView((old) => {
      const zoom = Math.min(12, Math.max(1, old.zoom * factor))
      const k = zoom / old.zoom
      return { zoom, x: zoom === 1 ? 0 : x + (old.x - x) * k, y: zoom === 1 ? 0 : y + (old.y - y) * k }
    })
  }
  function grabStart(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 1 && !(pan && e.button === 0)) return
    e.stopPropagation()
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    grab.current = { x: e.clientX - view.x, y: e.clientY - view.y }
    setHover(undefined)
  }
  function moveStage(e: PointerEvent<HTMLDivElement>) {
    const start = grab.current
    if (!start || !e.currentTarget.hasPointerCapture(e.pointerId)) return
    const bounds = c.current!.getBoundingClientRect()
    const constrain = (v: number, length: number) => Math.max(-length / 2, Math.min(length / 2, v))
    setView({
      ...view,
      x: constrain(e.clientX - start.x, bounds.width),
      y: constrain(e.clientY - start.y, bounds.height),
    })
  }
  function undo() {
    if (busy || !steps.length || drag.current) return
    redo.current.push(steps.at(-1)!)
    setSteps(steps.slice(0, -1))
  }
  function forward() {
    if (busy || drag.current) return
    const next = redo.current.pop()
    if (next) setSteps([...steps, next])
  }
  function shortcut(e: KeyboardEvent) {
    if (e.nativeEvent.isComposing || (e.target instanceof HTMLInputElement && e.target.type === 'text'))
      return
    if (e.code === 'Space' && !(e.target instanceof HTMLSelectElement)) setPan(true)
    else if ((e.metaKey || e.ctrlKey) && e.code === 'KeyZ') {
      if (e.shiftKey) forward()
      else undo()
    } else if ((e.metaKey || e.ctrlKey) && e.code === 'KeyY') forward()
    else if (e.key === '[' || e.key === ']')
      size((r) => Math.min(9, Math.max(0.05, r * (e.key === '[' ? 0.8 : 1.25))))
    else if (e.key === '0') setView(reset)
    else if (e.key === '+' || e.key === '=') zoom(1.5)
    else if (e.key === '-') zoom(1 / 1.5)
    else return
    e.preventDefault()
    e.stopPropagation()
  }
  const previewScale = Math.min(1, Math.min(4096, 1400 * view.zoom) / Math.max(src.width, src.height))
  const covered = useMemo(() => {
    if (!frontFirst || !position) return
    const out = newCanvas(
      Math.max(1, Math.round(src.width * previewScale)),
      Math.max(1, Math.round(src.height * previewScale)),
    )
    const ctx = out.getContext('2d')!
    for (const item of queue.slice(0, position)) ctx.drawImage(item.mask, 0, 0, out.width, out.height)
    return out
  }, [frontFirst, position, queue, src, previewScale])
  useLayoutEffect(() => {
    const canvas = c.current
    if (!canvas) return
    const mask = paintMask({ ...edit, initial }, steps, previewScale)
    const { width: w, height: h } = mask
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(src, 0, 0, w, h)
    ctx.globalCompositeOperation = 'destination-in'
    const assigned = covered ? assignedMask(mask, covered) : mask
    ctx.drawImage(assigned, 0, 0)
    if (compare && queue.length) {
      const overlay = newCanvas(w, h),
        o = overlay.getContext('2d')!
      for (const item of queue) o.drawImage(item.mask, 0, 0, w, h)
      o.globalCompositeOperation = 'destination-in'
      o.drawImage(mask, 0, 0)
      o.drawImage(src, 0, 0, w, h)
      o.globalCompositeOperation = 'source-in'
      o.fillStyle = '#ff9055be'
      o.fillRect(0, 0, w, h)
      ctx.globalCompositeOperation = 'source-over'
      ctx.drawImage(overlay, 0, 0)
    }
    if (ghost) {
      ctx.globalCompositeOperation = 'destination-over'
      ctx.globalAlpha = steps.length || edit.image || initial ? 0.36 : 0.9
      ctx.drawImage(src, 0, 0, w, h)
    }
  }, [edit, initial, steps, src, ghost, previewScale, covered, queue, compare])
  async function infer(pt?: Pt, add = false, subtract = false) {
    if (busy) return
    const ctrl = new AbortController()
    controller.current = ctrl
    setBusy(true)
    setError('')
    try {
      const mask = await predictMask(src, pt, ctrl.signal)
      if (!ctrl.signal.aborted) {
        redo.current = []
        setSteps((old) => [
          ...old,
          { mask, points: [], radius: 0, replace: !add && !subtract, erase: subtract },
        ])
      }
    } catch {
      if (!ctrl.signal.aborted) setError('本机提取失败，可直接框选或用画笔涂选')
    } finally {
      if (!ctrl.signal.aborted) setBusy(false)
    }
  }
  function draw(e: PointerEvent<HTMLCanvasElement>, start = false) {
    const el = e.currentTarget,
      rect = el.getBoundingClientRect()
    const p = { x: (e.clientX - rect.left) / rect.width, y: (e.clientY - rect.top) / rect.height }
    setHover(p)
    if (busy) return
    if (start && e.button === 0) {
      setError('')
      root.current?.focus({ preventScroll: true })
      const subtract = e.altKey || (!e.shiftKey && operation === 'subtract')
      const add = e.shiftKey || (!e.altKey && operation === 'add')
      if (tool === 'point') return void infer(p, add, subtract)
      redo.current = []
      el.setPointerCapture(e.pointerId)
      const next: Action = {
        points: [p],
        radius: radius / 100,
        erase: tool === 'erase' || e.altKey || (tool === 'box' && subtract),
        box: tool === 'box',
        replace: tool === 'box' && !add && !subtract,
      }
      drag.current = next
      setSteps((old) => [...old, next])
    } else if (drag.current && el.hasPointerCapture(e.pointerId)) {
      const next = { ...drag.current, points: [...drag.current.points, p] }
      drag.current = next
      setSteps((old) => [...old.slice(0, -1), next])
    }
  }
  const hasSelection = !!(initial || steps.length || edit.image)
  useLayoutEffect(() => {
    root.current
      ?.querySelector('.px-queue [data-active=true]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [position, queue, hasSelection])
  function take(): Cutout {
    return { mask: paintMask({ ...edit, initial }, steps, 1), name }
  }
  function withCurrent<T extends Cutout>(item: T, items: T[]) {
    const list = items.slice()
    list.splice(position, 0, item)
    return list
  }
  function saved() {
    const item = take()
    return { ...item, thumb: cutoutThumb(elementImage(edit.source, item.mask)) }
  }
  function activate(index?: number) {
    try {
      const list = hasSelection ? withCurrent(saved(), queue) : queue.slice()
      const item = index === undefined ? undefined : list.splice(index, 1)[0]
      store(list)
      place(item ? index : undefined)
      setInitial(item?.mask)
      rename(item?.name ?? '')
      setSteps([])
      setOperation(item ? 'add' : 'new')
      if (tool === 'erase' && !item) setTool('point')
      redo.current = []
      if (!list.length || !item) showOverlap(false)
      setError('')
    } catch {
      setError('当前蒙版为空，请先补画或撤销')
    }
  }
  function remove(i: number) {
    if (i === position && hasSelection) {
      setInitial(undefined)
      showOverlap(false)
      setSteps([])
      rename('')
      setOperation('new')
      place(undefined)
      redo.current = []
    } else {
      const target = i > position && hasSelection ? i - 1 : i
      store(queue.filter((_, j) => j !== target))
      place(hasSelection ? position - Number(i < position) : undefined)
      if (queue.length === 1) showOverlap(false)
    }
    setError('')
  }
  const items: ((Cutout & { thumb: string }) | undefined)[] = queue.slice()
  if (hasSelection) items.splice(position, 0, undefined)
  function done() {
    try {
      const images = separate(edit.source, hasSelection ? withCurrent(take(), queue) : queue, frontFirst)
      if (!images.length) throw Error('请先选出主体')
      onApply(
        images.map((image) => ({ ...image, floating: placement === 'floating' })),
        placement !== 'free',
        placement === 'light',
      )
    } catch (e) {
      setError(e instanceof Error ? e.message : '请检查蒙版')
    }
  }
  const brush = tool === 'brush' || tool === 'erase'
  return (
    <section
      className="cx-mask cx"
      aria-label="编辑元素蒙版"
      tabIndex={-1}
      ref={root}
      onKeyDown={shortcut}
      onKeyUp={(e) => {
        if (e.code === 'Space') setPan(false)
      }}
    >
      <div className="cx-row">
        <strong>{edit.id ? '修整蒙版' : '提取元素'}</strong>
        <div className="cx-segment">
          {(
            [
              ['point', '点选', WandSparkles],
              ['box', '框选', Scan],
              ['brush', '补画', PenLine],
              ['erase', '擦除', Eraser],
            ] as const
          ).map(([k, n, I]) => (
            <button key={k} aria-pressed={tool === k} onClick={() => setTool(k)}>
              <I />
              {n}
            </button>
          ))}
        </div>
        <button
          title="作为可选工具提取整张照片里的人物，首次下载约 16 MB 模型"
          disabled={busy}
          onClick={() => void infer()}
        >
          <UserRound />
          人像
        </button>
        {!brush && (
          <select
            aria-label="选区操作"
            value={operation}
            onChange={(e) => setOperation(e.target.value as typeof operation)}
          >
            <option value="new">新选区</option>
            <option value="add">加选</option>
            <option value="subtract">减选</option>
          </select>
        )}
        {brush && (
          <input
            type="range"
            min=".05"
            max="9"
            step=".05"
            aria-label="笔刷半径"
            value={radius}
            onChange={(e) => size(+e.target.value)}
          />
        )}
        <button aria-pressed={ghost} onClick={() => setGhost(!ghost)}>
          透看原片
        </button>
        <button aria-label="撤回蒙版笔迹" disabled={!steps.length || busy} onClick={undo}>
          <RotateCcw />
        </button>
        <button aria-label="重做蒙版笔迹" disabled={!redo.current.length || busy} onClick={forward}>
          <RotateCw />
        </button>
        <button aria-label="退出蒙版编辑" onClick={close}>
          <X />
        </button>
      </div>
      <div
        className="cx-mask-stage"
        ref={stage}
        onPointerDownCapture={grabStart}
        onPointerMove={moveStage}
        onLostPointerCapture={() => {
          grab.current = null
        }}
      >
        <div
          style={{
            transform: 'translate(' + view.x + 'px,' + view.y + 'px) scale(' + view.zoom + ')',
            aspectRatio: src.width + '/' + src.height,
            width: 'min(100cqw, calc(100cqh * ' + src.width / src.height + '))',
          }}
        >
          <canvas
            aria-label="元素蒙版"
            ref={c}
            style={{ cursor: pan ? 'grab' : brush ? 'none' : 'crosshair' }}
            onPointerDown={(e) => draw(e, true)}
            onPointerMove={(e) => draw(e)}
            onPointerLeave={() => setHover(undefined)}
            onLostPointerCapture={() => {
              drag.current = null
            }}
          />
          {brush && !pan && hover && (
            <i
              className="cx-brush"
              style={{
                borderWidth: 1 / view.zoom,
                outlineWidth: 1 / view.zoom,
                left: hover.x * 100 + '%',
                top: hover.y * 100 + '%',
                width: radius * 2 + '%',
              }}
            />
          )}
        </div>
      </div>
      {!edit.id && (
        <div className="px-cuts">
          {!!queue.length && (
            <div className="px-review">
              <div className="px-queue" role="group" aria-label="主体顺序">
                {items.map((item, i) => {
                  const title = (item ? item.name : name) || '主体 ' + (i + 1)
                  return (
                    <div key={i} data-active={!item}>
                      <button
                        disabled={busy || !item}
                        aria-label={'修整主体 ' + (i + 1) + ' · ' + title}
                        aria-pressed={!item}
                        title={item ? '回选并修整 ' + title : '正在编辑 ' + title}
                        onClick={() => activate(i)}
                      >
                        <b>{i + 1}</b>
                        {item && <img src={item.thumb} alt="" />}
                        <span>{title}</span>
                      </button>
                      <button
                        disabled={busy}
                        aria-label={'移除待添加主体 ' + (i + 1)}
                        onClick={() => remove(i)}
                      >
                        <X />
                      </button>
                    </div>
                  )
                })}
              </div>
              <div className="cx-segment">
                <button
                  aria-label="当前主体前移"
                  title="当前主体前移"
                  disabled={!hasSelection || busy || !position}
                  onClick={() => place(position - 1)}
                >
                  <ArrowLeft />
                </button>
                <button
                  aria-label="当前主体后移"
                  title="当前主体后移"
                  disabled={!hasSelection || busy || position >= queue.length}
                  onClick={() => place(position + 1)}
                >
                  <ArrowRight />
                </button>
              </div>
              <button
                disabled={!hasSelection}
                aria-pressed={compare}
                onClick={() => showOverlap(!compare)}
                title="橙色标出当前蒙版和其他蒙版重叠的区域"
              >
                检查重叠
              </button>
            </div>
          )}
          <input
            type="text"
            maxLength={48}
            aria-label="当前主体名称"
            value={name}
            onChange={(e) => rename(e.target.value)}
            placeholder={queue.length ? '主体 ' + (position + 1) : '主体名称（可选）'}
          />
          <button disabled={busy || !hasSelection} onClick={() => activate()}>
            <Plus />
            保留并选下一个
          </button>
          {!!queue.length && (
            <label className="cx-check" title="按加入顺序，前面的蒙版优先保留重叠像素，不推断真实空间位置">
              <input
                type="checkbox"
                checked={frontFirst}
                onChange={(ev) => {
                  showOverlap(false)
                  resolveOverlap(ev.target.checked)
                }}
              />
              重叠处前者优先
            </label>
          )}
          {!!queue.length && (
            <small className="px-assigned">
              {compare
                ? '橙色为重叠区域'
                : !hasSelection
                  ? '继续框选或回选主体'
                  : frontFirst
                    ? position
                      ? '已扣除前 ' + position + ' 项重叠区域'
                      : '第一项优先保留'
                    : '保留各自蒙版'}
            </small>
          )}
        </div>
      )}
      <div className="cx-row">
        <div className="cx-zoom cx-segment">
          <button aria-label="缩小蒙版" disabled={view.zoom <= 1} onClick={() => zoom(1 / 1.5)}>
            <Minus />
          </button>
          <button title="恢复全图 · 0" onClick={() => setView(reset)}>
            {Math.round(view.zoom * 100)}%
          </button>
          <button aria-label="放大蒙版" disabled={view.zoom >= 12} onClick={() => zoom(1.5)}>
            <Plus />
          </button>
        </div>
        <span className="cx-hint" role="status">
          {busy
            ? '正在本机分割…'
            : error ||
              (brush ? '滚轮缩放 · 空格拖动 · [ ] 调笔刷' : 'Shift 加选 · Alt 减选 · 首次点选下载约 6 MB')}
        </span>
        {!edit.id && (
          <select value={placement} aria-label="放置方式" onChange={(e) => setPlacement(e.target.value)}>
            <option value="free">独立摆放</option>
            <option value="light">原位补光 · 保留旧影</option>
            <option value="aligned">原位遮挡</option>
            <option value="floating">悬空遮挡</option>
          </select>
        )}
        <button disabled={busy} className="cx-primary" onClick={done}>
          <Check />
          {edit.id
            ? '应用蒙版'
            : queue.length
              ? '添加 ' + (queue.length + Number(hasSelection)) + ' 个主体'
              : '添加到场景'}
        </button>
      </div>
    </section>
  )
}
