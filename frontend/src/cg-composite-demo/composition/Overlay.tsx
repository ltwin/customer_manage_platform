import { movedEntry } from './proxy/component.ts'
import type { PerspectiveCamera, OrthographicCamera } from 'three'
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointer } from 'react'
import type { EvaluatedScene, SceneTransform } from '../../creative-scene/api.ts'
import { type Pt } from '../camera/match.ts'
import type { Stroke } from './document.ts'
import type { CompositionTools, Draw } from './useComposition.ts'
import { createCompositor, paintFrame, type Options, type Frame } from './renderer.ts'
import { surfaces } from './commands.ts'
import { editMask, maskStrokes } from './subject/tools.ts'

import { ProxyStage, type Temporary } from './proxy/Stage.tsx'
import { renderables } from './document.ts'
import { inspections, ownerHex, type Inspection } from './proxy/fusion.ts'
type FrameBox = { left: number; top: number; width: number; height: number }
export type LiveTransform = { id: string; transform: SceneTransform }
type Props = {
  c: CompositionTools
  scene: EvaluatedScene
  cameraId: string
  box: FrameBox
  showOverlays: boolean
  live: LiveTransform[]
  observer?: PerspectiveCamera | OrthographicCamera
  monitor?: import('./renderer.ts').ViewMode
}
const steps: Record<Draw, string[]> = {
  ground: ['点击地面'],
  wall: ['墙脚起点', '墙脚终点', '墙顶高度'],
  pillar: ['柱脚中心', '柱顶', '底面半径'],
  stairs: ['底边起点', '底边终点', '最高一级'],
  box: ['底边起点', '底边终点', '顶部高度'],
  aim: ['标定物落点', '影子末端'],
  place: ['点选台面、台阶或地面'],
  contacts: ['第一个支撑点', '第二个支撑点'],
  protect: ['刷掉与原片重复的新影'],
  restore: ['恢复新增投影'],
  shade: ['在主体上刷去新增补光'],
  unshade: ['在主体上恢复补光'],
}
const toolLabel: Record<Draw, string> = {
  ...surfaces,
  aim: '匹配光向',
  place: '指定落点',
  contacts: '两点支撑',
  protect: '保护旧影',
  restore: '恢复投影',
  shade: '保护原光',
  unshade: '恢复补光',
}
export function CompositionOverlay({
  c,
  scene,
  cameraId,
  box,
  live,
  showOverlays,
  observer,
  monitor,
}: Props) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const drawing = useRef<Stroke | null>(null)
  const [draft, stroke] = useState<Stroke>()
  const [cursor, setCursor] = useState<Pt>()
  const [softness, setSoftness] = useState(60)
  const [opacity, setOpacity] = useState(100)
  const [quality, setQuality] = useState('')
  const [attempt, retry] = useState(0)
  const paused = !!c.busy
  const [renderError, setRenderError] = useState('')
  const backend = useRef<ReturnType<typeof createCompositor> | null>(null)
  const { draw, points, plate, selected, radius, setProblem, work } = c
  const [working, temporary] = useState<Temporary>()
  const trial = work && working?.base === c.entry ? working?.next : undefined
  const view = work?.view
  const requestedMode =
    monitor ??
    (view === 'lights' || view === 'shadows' || view === 'guides' || view === 'composite' ? view : c.mode)
  const isolatedGI = requestedMode === 'indirect' || requestedMode === 'reflection'
  const mode =
    isolatedGI && (scene.render.engine !== 'realtime_gi' || (observer && 'isOrthographicCamera' in observer))
      ? 'composite'
      : requestedMode
  const diagnostic =
    !monitor && view && view in inspections
      ? (view as Inspection)
      : mode === 'depth' || mode === 'ownership'
        ? mode
        : undefined
  const focusId = c.active?.id
  const inspectId = diagnostic === 'depth' || diagnostic === 'ownership' ? '' : focusId
  const doc = c.reviewing?.document ?? c.doc
  const native = useRef(c.native)
  native.current = c.native
  const { solo, brushLight } = c
  const lampMask = draw === 'shade' || draw === 'unshade'
  const brush = draw === 'protect' || draw === 'restore' || lampMask
  useLayoutEffect(() => {
    drawing.current = null
    stroke(undefined)
    setCursor(undefined)
  }, [draw, focusId, brushLight])
  const side = monitor
    ? Math.max(120, Math.round(Math.max(box.width, box.height) * 1.25))
    : Math.min(
        1440,
        Math.max(80, Math.round(Math.max(box.width, box.height) * Math.min(devicePixelRatio, 1.5))),
      )
  useLayoutEffect(() => {
    try {
      backend.current = createCompositor()
    } catch {
      setRenderError('此设备无法创建合成视图')
      setProblem('无法创建合成视图')
    }
    return () => {
      backend.current?.dispose()
      backend.current = null
      setProblem('')
    }
  }, [setProblem])
  const request = useRef<number | undefined>(undefined)
  const latest = useRef<() => void>(() => {})
  const models = c.models
  const orthographic = !!observer && 'isOrthographicCamera' in observer
  useLayoutEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let timer: number | undefined
    latest.current = () => {
      if (paused || signal.aborted) return
      const renderer = backend.current,
        el = canvas.current
      if (!renderer || !el) return
      try {
        const projected = live.length
          ? {
              ...scene,
              objects: scene.objects.map((o) => {
                const change = live.find((l) => l.id === o.id)
                return change ? { ...o, transform: change.transform } : o
              }),
            }
          : scene
        let state = doc
        const moving = live.find((l) => l.id.startsWith('proxy:'))
        if (moving && focusId && c.active && doc.entries[focusId])
          state = {
            ...doc,
            entries: {
              ...doc.entries,
              [focusId]: movedEntry(doc.entries[focusId], c.active, { id: moving.id, ...moving.transform }),
            },
          }
        if (trial && focusId) state = { ...doc, entries: { ...doc.entries, [focusId]: trial } }
        if (draft && lampMask && focusId && doc.entries[focusId]?.image) {
          const e = doc.entries[focusId]
          state = {
            ...doc,
            entries: {
              ...doc.entries,
              [focusId]: editMask(e, brushLight, draft),
            },
          }
        } else if (draft && (draw === 'protect' || draw === 'restore'))
          state = { ...doc, protection: [...doc.protection, draft] }
        const scale = side / Math.max(1, box.width, box.height)
        const options: Options = {
          models,
          signal,
          observer: observer
            ? {
                camera: observer,
                width: Math.max(1, Math.round(box.width * scale)),
                height: Math.max(1, Math.round(box.height * scale)),
              }
            : undefined,
          side: live.length ? Math.min(800, side) : side,
          guides: mode === 'guides',
          diagnostic: diagnostic && inspectId !== undefined ? { view: diagnostic, id: inspectId } : undefined,
          layeredLight: true,
          solo: solo?.lights,
          onlyLights: mode === 'lights',
          selected:
            monitor || view || !showOverlays || mode === 'lights' || mode === 'shadows' || mode === 'plate'
              ? []
              : selected,
          native: (id) => native.current(id),
        }
        const paint = (out: Frame, stage: string) => {
          if (el.width !== out.width || el.height !== out.height) {
            el.width = out.width
            el.height = out.height
          }
          paintFrame(el.getContext('2d')!, out, diagnostic || observer ? undefined : plate?.pixels, mode)
          el.dataset.rendered = String(Number(el.dataset.rendered ?? 0) + 1)
          el.dataset.quality = stage
          setRenderError('')
          if (!monitor) setProblem('')
        }
        const gi = scene.render.engine === 'realtime_gi'
        const refining =
          !diagnostic &&
          mode !== 'plate' &&
          mode !== 'guides' &&
          mode !== 'shadows' &&
          !orthographic &&
          (gi || mode !== 'lights')
        const label = gi ? '实时 GI' : '工作台'
        paint(renderer.render(projected, cameraId, state, options), refining ? 'draft' : 'inspection')
        setQuality(refining ? label + ' · 交互预览' : orthographic && gi ? '正交检查 · 直接光' : '')
        if (refining && !live.length && !draft) {
          timer = window.setTimeout(
            () => {
              const progress = (status: string) => {
                if (!signal.aborted) setQuality(status)
              }
              void renderer
                .resolve(projected, cameraId, state, { ...options, progress })
                .then((out) => {
                  if (signal.aborted) return
                  paint(out, scene.render.engine)
                  setQuality(label + ' · 预览完成')
                })
                .catch((err: unknown) => {
                  if (signal.aborted) return
                  setQuality('交互预览 · 未收敛')
                  setRenderError(err instanceof Error ? err.message : '光照渲染失败')
                })
            },
            monitor ? 620 : 360,
          )
        }
      } catch (e) {
        const reason = e instanceof Error ? e.message : '合成预览失败'
        setRenderError(reason)
        if (!monitor) setProblem(reason)
      }
    }
    if (request.current === undefined)
      request.current = requestAnimationFrame(() => {
        request.current = undefined
        latest.current()
      })
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [
    attempt,
    paused,
    models,
    orthographic,
    cameraId,
    observer,
    monitor,
    box.width,
    box.height,
    scene,
    live,
    side,
    mode,
    showOverlays,
    selected,
    doc,
    plate,
    draft,
    trial,
    diagnostic,
    view,
    inspectId,
    setProblem,
    c.active,
    focusId,
    lampMask,
    solo,
    brushLight,
    draw,
  ])
  useEffect(
    () => () => {
      if (request.current !== undefined) cancelAnimationFrame(request.current)
      request.current = undefined
    },
    [],
  )
  const pointer = (e: ReactPointer<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }
  }
  const down = (e: ReactPointer<HTMLCanvasElement>) => {
    if (!draw || e.button !== 0) return
    e.stopPropagation()
    c.focus()
    const pt = pointer(e)
    if (!brush) {
      c.clickPoint(pt)
      return
    }
    if (lampMask) {
      const uv = c.imagePoint(pt)
      if (!uv) return
      const next = c.imagePoint({ ...pt, x: pt.x + 0.001 }) ?? c.imagePoint({ ...pt, x: pt.x - 0.001 })
      if (!next) return
      const image = c.entry!.image!
      const slope =
        Math.hypot(next.x - uv.x, ((next.y - uv.y) * image.pixels.height) / image.pixels.width) / 0.001
      drawing.current = {
        points: [uv],
        radius: (radius * slope) / 100,
        erase: draw === 'unshade',
        softness: softness / 100,
        opacity: opacity / 100,
      }
    } else drawing.current = { points: [pt], radius: radius / 100, erase: draw === 'restore' }
    e.currentTarget.setPointerCapture(e.pointerId)
    stroke(drawing.current)
  }
  const move = (e: ReactPointer<HTMLCanvasElement>) => {
    const pt = pointer(e)
    setCursor(pt)
    if (!drawing.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return
    const point = lampMask ? c.imagePoint(pt) : pt
    if (!point) return
    drawing.current = { ...drawing.current, points: [...drawing.current.points, point] }
    stroke(drawing.current)
  }
  function finish() {
    if (!drawing.current) return
    const mark = drawing.current
    if (lampMask && focusId && c.entry?.image)
      c.patch([focusId], (e) => editMask(e, brushLight, mark), '调整局部补光保护')
    else if (draw === 'protect' || draw === 'restore')
      c.modify({ protection: [...doc.protection, mark] }, '调整旧影保护')
    drawing.current = null
    stroke(undefined)
  }
  const frameCanvas = (
    <canvas
      className={'cx-frame' + (draw ? ' is-drawing' : '')}
      style={
        work
          ? { top: 0, left: 0, width: '100%', height: '100%' }
          : { ...box, cursor: brush ? 'none' : draw ? 'crosshair' : 'default' }
      }
      ref={canvas}
      aria-label={monitor ? '镜头小窗画面' : '合成画面'}
      onPointerDown={down}
      onPointerMove={move}
      onPointerLeave={() => setCursor(undefined)}
      onPointerUp={finish}
      onLostPointerCapture={finish}
    />
  )
  const badge =
    quality && !paused ? (
      <span className="cx-quality" data-gi={scene.render.engine === 'realtime_gi'}>
        {quality}
      </span>
    ) : null
  if (monitor)
    return renderError ? (
      <small role="alert">{renderError}</small>
    ) : (
      <>
        {frameCanvas}
        {badge}
      </>
    )
  return (
    <>
      {work ? (
        <ProxyStage key={work.owner} c={c} box={box} preview={temporary} draft={working}>
          {frameCanvas}
        </ProxyStage>
      ) : (
        frameCanvas
      )}
      {!work && badge}
      {!work && (mode === 'ownership' || mode === 'depth') && (
        <aside className="cx px-legend-bar">
          <strong>
            {mode === 'depth' ? (observer ? '视口深度 · 近亮远暗' : '机位深度 · 近亮远暗') : '可见主体'}
          </strong>
          {mode === 'ownership' && (
            <div>
              {renderables(c.objects).map((o, i) => {
                const e = c.doc.entries[o.id]
                if (!e?.image || (!e.flags.visible && !e.flags.block)) return null
                return (
                  <button
                    key={o.id}
                    title={o.name}
                    aria-label={'检查主体 ' + o.name}
                    onClick={() => {
                      c.choose([o.id])
                      c.setInspector(true)
                      c.end()
                      c.show()
                    }}
                  >
                    <i style={{ background: ownerHex(i + 1) }} />
                    <span>{o.name}</span>
                  </button>
                )
              })}
            </div>
          )}
          <button onClick={() => c.show()}>返回合成</button>
        </aside>
      )}
      {!work && !diagnostic && (solo || mode === 'lights') && !draw && !c.reviewing && (
        <aside className="cx ml-diagnostic">
          <span>
            {solo ? '独看 · ' + solo.name : '全部灯光'}
            {mode === 'lights' ? ' · 仅看补光' : ''}
          </span>
          <button onClick={() => c.inspectLight()}>恢复全部</button>
        </aside>
      )}
      {renderError && (
        <div className="cx-message" role="alert">
          {renderError} <button onClick={() => retry((n) => n + 1)}>重试</button>
        </div>
      )}
      {c.reviewing && (
        <aside className="cx cx-instruction">
          <b>{c.reviewing.label} · 试看</b>
          <button onClick={c.end}>退出试看 · Esc</button>
        </aside>
      )}
      {draw && (
        <>
          <svg className="cx-guides" style={box} viewBox={'0 0 ' + box.width + ' ' + box.height}>
            {brush && cursor && (
              <circle
                cx={cursor.x * box.width}
                cy={cursor.y * box.height}
                r={(box.width * radius) / 100}
                stroke="#fff"
                fill="#5ffacf28"
              />
            )}
            {!brush && (
              <>
                <polyline
                  points={[...points, ...(cursor ? [cursor] : [])]
                    .map((q) => q.x * box.width + ',' + q.y * box.height)
                    .join(' ')}
                  stroke="#b1f5e0"
                  strokeWidth={2}
                  fill="none"
                />
                {points.map((pt, i) => (
                  <circle
                    key={i}
                    cx={pt.x * box.width}
                    cy={pt.y * box.height}
                    r="5"
                    fill="#1f272b"
                    stroke="#86f8df"
                    strokeWidth="2"
                  />
                ))}
              </>
            )}
          </svg>
          <aside className="cx cx-instruction">
            <b>
              {toolLabel[draw]}
              {lampMask
                ? ' · ' +
                  (brushLight ? (c.emitters.find((l) => l.id === brushLight)?.name ?? '指定灯') : '全部灯')
                : ''}
            </b>
            {draw === 'aim' && (
              <label>
                参照高度{' '}
                <input
                  type="number"
                  min=".01"
                  max="999"
                  step=".1"
                  value={c.height}
                  onChange={(e) => c.setHeight(Math.max(0.01, +e.target.value))}
                />{' '}
                m
              </label>
            )}
            {brush && (
              <>
                <input
                  type="range"
                  min=".25"
                  max="15"
                  step=".25"
                  aria-label="保护笔大小"
                  value={radius}
                  onChange={(e) => c.setRadius(Number(e.target.value))}
                />
                {lampMask && (
                  <>
                    <label>
                      柔边
                      <input
                        type="range"
                        aria-label="保护笔柔边"
                        min="0"
                        max="100"
                        value={softness}
                        onChange={(e) => setSoftness(+e.target.value)}
                      />
                      <output>{softness}%</output>
                    </label>
                    <label>
                      强度
                      <input
                        type="range"
                        aria-label="保护笔强度"
                        min="1"
                        max="100"
                        value={opacity}
                        onChange={(e) => setOpacity(+e.target.value)}
                      />
                      <output>{opacity}%</output>
                    </label>
                  </>
                )}
                <button
                  onClick={() =>
                    c.start(
                      lampMask
                        ? draw === 'shade'
                          ? 'unshade'
                          : 'shade'
                        : draw === 'protect'
                          ? 'restore'
                          : 'protect',
                    )
                  }
                >
                  {draw === 'protect' || draw === 'shade' ? '恢复' : '保护'}
                </button>
                <button
                  disabled={
                    lampMask ? !c.entry || !maskStrokes(c.entry, brushLight)?.length : !doc.protection.length
                  }
                  onClick={() =>
                    lampMask && focusId
                      ? c.patch([focusId], (e) => editMask(e, brushLight), '清空补光保护')
                      : c.modify({ protection: [] }, '清空保护')
                  }
                >
                  清空
                </button>
              </>
            )}
            {!lampMask && <span>{steps[draw][points.length]}</span>}
            <button onClick={c.end}>{brush ? '完成' : '取消'} · Esc</button>
          </aside>
        </>
      )}
    </>
  )
}
