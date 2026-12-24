import { ValueControl } from './ValueControl'
import { useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { Brush, ChevronDown, Eraser, Moon, PenTool, Pipette, Sun, X } from 'lucide-react'
import { DarkroomSelect } from '../../creative-canvas/components/DarkroomSelect.tsx'
import { SAMPLE_SIZES, type SampleSize } from '../state/brushSample.ts'
import { MAX_BRUSH_DIAMETER, BRUSH_PRESETS, handTip } from '../state/brush.ts'
import { BrushEngine } from '../engine/brush.ts'
import { acquireSharedImageGpuDevice, releaseSharedImageGpuDevice } from '../engine/device.ts'
import type { BrushController } from './useBrush.ts'

const names = {
  size: '大小', hardness: '硬度', spacing: '间距', smoothing: '平滑',
  opacity: '不透明度', flow: '流量', exposure: '曝光度',
}

type Props = { brush: BrushController; parameterTarget?: boolean }
type Field = keyof typeof names

function NumberField({ brush, field, slider, disabled }: Props & { field: Field; slider?: boolean; disabled?: boolean }) {
  return <ValueControl label={names[field]} value={brush.tip[field]} disabled={disabled}
    layout={slider ? 'stack' : 'popup'} className={slider ? 'cc-brush-slider' : 'cc-image-opt-field'}
    min={field === 'size' || field === 'spacing' ? 1 : 0} max={field === 'size' ? MAX_BRUSH_DIAMETER : 100}
    unit={field === 'size' ? 'px' : '%'} onChange={n => brush.change({ [field]: Math.round(n) })} />
}

const pressureNames = { pressureSize: '笔压控制大小', pressureOpacity: '笔压控制不透明度' }

function Pressure({ brush, field, check }: Props & { field: keyof typeof pressureNames; check?: boolean }) {
  const value = brush.tip[field]
  const toggle = () => brush.change({ [field]: !value })
  const name = pressureNames[field]
  return check ? (
    <label className="cc-image-check">
      <input type="checkbox" checked={value} onChange={toggle} />{name}
    </label>
  ) : (
    <button type="button" className="btn is-icon" aria-pressed={value} title={name} aria-label={name} onClick={toggle}>
      <PenTool size={14} />
    </button>
  )
}

function Dot({ hardness }: { hardness: number }) {
  return <span className="cc-brush-dot" style={{ background: `radial-gradient(circle closest-side, currentColor ${hardness}%, transparent)` }} />
}

/** Render a scaled specimen with the active engine, on a private transparent
 * tile. The tip and its start/end lengths must use the same scale. */
function TipPreview({ tip, paint }: { tip: BrushController['tip']; paint: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const engine = useRef<BrushEngine | null>(null)
  useLayoutEffect(() => {
    const ctx = canvas.current?.getContext('2d')
    if (!ctx) return
    const { width, height } = ctx.canvas
    let cancelled = false
    async function draw(ctx: CanvasRenderingContext2D) {
      const shared = acquireSharedImageGpuDevice()
      try {
        if (!shared.device) {
          ctx.clearRect(0, 0, width, height)
          return
        }
        if (engine.current?.device !== shared.device) engine.current = new BrushEngine(shared.device)
        const size = Math.min(68, 8 + Math.sqrt(tip.size) * 4)
        const scale = size / tip.size
        const settings = handTip(tip, paint)
        const d = settings.dynamics
        settings.size = size
        if (d) settings.dynamics = { min_width_px: (d.min_width_px ?? 0) * scale,
          start_px: (d.start_px ?? 0) * scale, end_px: (d.end_px ?? 0) * scale }
        const left = paint ? 126 : 44
        const points = Array.from({ length: 65 }, (_, i) => {
          const t = i / 64
          return { x: left + t * (width - left - 44), y: height / 2 + Math.sin(2 * Math.PI * t) * 14,
            pressure: .25 + .75 * Math.sin(Math.PI * t) }
        })
        const options = { settings, tool: 'brush' as const, color: '#ffffff', mask: false, lockAlpha: false }
        const stroke = engine.current.start(options)
        try {
          stroke.addTile('preview', { width, height, x: 0, y: 0, pixels: new Uint8Array(width * height * 4) })
          if (paint) {
            stroke.draw([{ x: 43, y: height / 2, pressure: 1 }], true)
            stroke.next(options)
          }
          stroke.draw(points, true)
          const pixels = await stroke.read('preview')
          if (cancelled) return
          ctx.putImageData(new ImageData(new Uint8ClampedArray(pixels), width, height), 0, 0)
          ctx.save()
          ctx.globalCompositeOperation = 'source-in'
          ctx.fillStyle = getComputedStyle(ctx.canvas).color
          ctx.fillRect(0, 0, width, height)
          ctx.restore()
        } finally { stroke.dispose() }
      } finally { releaseSharedImageGpuDevice(shared) }
    }
    const frame = requestAnimationFrame(() => {
      void draw(ctx).catch(() => { if (!cancelled) ctx.clearRect(0, 0, width, height) })
    })
    return () => { cancelled = true; cancelAnimationFrame(frame) }
  }, [tip, paint])
  return <canvas ref={canvas} className="cc-brush-preview" aria-label="笔触预览" width={560} height={106} />
}

function TipShape({ brush }: Props) {
  const { tip } = brush
  const aspect = tip.aspect ?? 1
  return (
    <section>
      <ValueControl label="扁平度" layout="stack" unit="%" className="cc-brush-slider"
        min={1} max={100} value={Math.round(aspect * 100)}
        onChange={n => brush.change({ aspect: n / 100 })} />
      {aspect < 1 && <>
        <ValueControl label="角度" layout="stack" unit="°" className="cc-brush-slider"
          min={-180} max={180} value={tip.angle_deg ?? 0} onChange={angle_deg => brush.change({ angle_deg })} />
        <div className="cc-brush-pressure">
          <label className="cc-image-check">
            <input type="checkbox" checked={tip.follow ?? false}
              onChange={e => brush.change({ follow: e.target.checked })} />
            随笔转向
          </label>
          <button type="button" className="btn" onClick={() => brush.change({ aspect: 1, angle_deg: 0, follow: false })}>
            恢复圆笔
          </button>
        </div>
      </>}
    </section>
  )
}

function Taper({ brush }: Props) {
  const { tip } = brush
  const d = tip.dynamics
  return (
    <section>
      <label className="cc-image-check">
        <input type="checkbox" checked={!!d} onChange={brush.toggleTaper} />
        收锋
      </label>
      {d && <>
        {([['start_px', '起笔长度'], ['end_px', '收笔长度'], ['min_width_px', '最小笔径']] as const)
          .map(([field, label]) => <ValueControl key={field} label={label} layout="stack" unit="px"
            className="cc-brush-slider" min={0} max={field === 'min_width_px' ? tip.size : MAX_BRUSH_DIAMETER * 2}
            sliderLimit={field === 'min_width_px' ? tip.size : Math.max(100, tip.size * 4)}
            step={field === 'min_width_px' ? .1 : 1} value={d[field] ?? 0}
            onChange={n => brush.change({ dynamics: { ...d, [field]: n } })} />)}
        <span>长度为 0 时保留自然笔压，收锋只改变粗细。</span>
      </>}
    </section>
  )
}

function TipPanel({ brush, panel }: Props & { panel: NonNullable<BrushController['panel']> }) {
  const popup = useRef<HTMLDivElement>(null)
  const { tip } = brush
  const paint = brush.tool === 'brush' || brush.tool === 'eraser'
  const continuous = handTip(tip, paint).preset.version === 2 && tip.flow === 100
  useLayoutEffect(() => {
    const el = popup.current
    if (!el) return
    const place = () => {
      const fit = (origin: number, size: number, available: number) => {
        const end = available - size - 6
        return Math.max(6, Math.min(end, origin + 4 <= end ? origin + 4 : origin - size - 4))
      }
      el.style.left = fit(panel.x, el.offsetWidth, panel.editor.clientWidth) + 'px'
      el.style.top = fit(panel.y, el.offsetHeight, panel.editor.clientHeight) + 'px'
    }
    place()
    el.focus({ preventScroll: true })
    const observer = new ResizeObserver(place)
    observer.observe(panel.editor)
    observer.observe(el)
    return () => observer.disconnect()
  }, [panel])

  return createPortal(
    <div
      className="cc-brush-shade"
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={(e) => {
        if (e.target !== e.currentTarget) return
        e.preventDefault()
        e.stopPropagation()
        brush.closePanel()
      }}
    >
      <div
        className="cc-brush-panel"
        ref={popup}
        role="dialog"
        aria-modal="true"
        aria-label="笔尖设置"
        tabIndex={-1}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Escape') {
            e.preventDefault()
            brush.closePanel()
          }
          if (e.key === 'Tab') {
            const controls = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('button,input'))
              .filter((node) => node.offsetWidth > 0)
            const first = controls[0], last = controls.at(-1)
            if (e.shiftKey ? e.target === first || e.target === e.currentTarget : e.target === last) {
              e.preventDefault()
              if (e.shiftKey) last?.focus()
              else first?.focus()
            }
          }
        }}
      >
        <header>
          <strong>笔尖设置</strong>
          <button type="button" className="btn is-icon" onClick={brush.closePanel} aria-label="关闭笔尖设置"><X size={14} /></button>
        </header>
        <TipPreview tip={tip} paint={paint} />
        <NumberField brush={brush} field="size" slider />
        <NumberField brush={brush} field="hardness" slider />
        {paint && <TipShape brush={brush} />}
        <section>
          <strong>常规画笔</strong>
          <div className="cc-brush-presets">
            {BRUSH_PRESETS.filter(t => t.version === tip.preset.version).map(({ id, version, label, hardness }) => (
              <button
                type="button"
                key={id + version}
                className="btn"
                aria-pressed={(tip.aspect ?? 1) === 1 && tip.preset.id === id && tip.preset.version === version && tip.hardness === hardness}
                onClick={() => brush.change({ preset: { id, version }, hardness, aspect: 1, angle_deg: 0, follow: false })}
              >
                <Dot hardness={hardness} />{label}
              </button>
            ))}
          </div>
        </section>
        <section>
          <NumberField brush={brush} field="spacing" slider disabled={continuous} />
          {continuous && <span>满流量连续笔触无需间距。降低流量后可调。</span>}
          <div className={paint ? 'cc-brush-narrow' : undefined}>
            <NumberField brush={brush} field="smoothing" slider />
          </div>
          <div className="cc-brush-pressure">
            <Pressure brush={brush} field="pressureSize" check />
            {paint && <Pressure brush={brush} field="pressureOpacity" check />}
          </div>
        </section>
        {paint && <Taper brush={brush} />}
      </div>
    </div>, panel.editor,
  )
}

function EyedropperOptions({ brush, parameterTarget }: Props) {
  const target = brush.sample?.target ?? brush.target
  const original = brush.sample?.original ?? brush.colors[target]
  const candidate = brush.sample?.candidate ?? original
  return (
    <>
      <span className="cc-image-tool-chip"><Pipette size={14} />吸管</span>
      <span className="cc-image-opt-field">
        取样大小
        <DarkroomSelect ariaLabel="取样大小" size="sm" value={String(brush.size)}
          onChange={v => brush.setSize(Number(v) as SampleSize)}
          options={SAMPLE_SIZES.map(n => ({ value: String(n), label: n === 1 ? '单个像素' : `${n} × ${n} 平均` }))} />
      </span>
      <span className="cc-image-opt-field">
        取样
        <DarkroomSelect ariaLabel="取样来源" size="sm" value={brush.scope} onChange={brush.setScope}
          options={[{ value: 'current', label: parameterTarget ? '调整参数不可取样' : '当前编辑面', disabled: parameterTarget }, { value: 'all', label: '全部图层' }]} />
      </span>
      <span className="cc-image-opt-field">
        目标
        <DarkroomSelect ariaLabel="取样目标" size="sm" value={target} onChange={brush.setTarget}
          options={[{ value: 'foreground', label: '前景色' }, { value: 'background', label: '背景色' }]} />
      </span>
      <label className="cc-image-check">
        <input type="checkbox" checked={brush.showSamplingRing}
          onChange={e => brush.setShowSamplingRing(e.target.checked)} />
        显示取样环
      </label>
      <span className="cc-image-opt-field">原色<i className="cc-brush-color" style={{ background: original }} title={original} /></span>
      <span className="cc-image-opt-field">候选色<i className="cc-brush-color" style={{ background: candidate }} title={candidate} /></span>
    </>
  )
}

export function BrushOptions({ brush, parameterTarget, share }: Props & { share?: () => void }) {
  const { tool, tip, change, panel } = brush
  const tone = tool === 'burn' || tool === 'dodge'
  if (!brush.enabled) return null
  if (tool === 'eyedropper') return <div className="cc-brush-options"><EyedropperOptions brush={brush} parameterTarget={parameterTarget} /></div>
  return (
    <div className="cc-brush-options">
      {tone ? (
        <span className="cc-image-opt-field">
          {tool === 'burn' ? <Moon size={14} /> : <Sun size={14} />}
          <DarkroomSelect ariaLabel="明暗工具" value={tool} size="sm" onChange={brush.selectTool}
            options={[{ value: 'dodge', label: '减淡' }, { value: 'burn', label: '加深' }]} />
        </span>
      ) : (
        <span className="cc-image-tool-chip">
          {tool === 'brush' ? <><Brush size={14} />画笔</> : <><Eraser size={14} />橡皮擦</>}
        </span>
      )}
      <button type="button" className="btn cc-brush-trigger" aria-label="笔尖设置" aria-haspopup="dialog"
        aria-expanded={!!panel} title="笔尖设置（也可右键点击画布）"
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect()
          brush.openPanel(e.currentTarget, rect.left - 4, rect.bottom)
        }}>
        <Dot hardness={tip.hardness} /><span>{tip.size} px</span><ChevronDown size={12} />
      </button>
      {!tone && share && <button type="button" className="btn is-compact" onClick={share}
        title="将当前笔刷附到下一条助手消息，可单独选择是否带色">借给助手</button>}
      {tone ? (
        <>
          <span className="cc-image-opt-field">
            范围
            <DarkroomSelect ariaLabel="范围" value={tip.range} size="sm" onChange={(range) => change({ range })}
              options={[{ value: 'shadows', label: '阴影' }, { value: 'midtones', label: '中间调' }, { value: 'highlights', label: '高光' }]} />
          </span>
          <NumberField brush={brush} field="exposure" />
          <label className="cc-image-check">
            <input type="checkbox" checked={tip.protectTones} onChange={(e) => change({ protectTones: e.target.checked })} />
            保护色调
          </label>
        </>
      ) : (
        <>
          <NumberField brush={brush} field="opacity" />
          <Pressure brush={brush} field="pressureOpacity" />
          <NumberField brush={brush} field="flow" />
          <div className="cc-brush-wide"><NumberField brush={brush} field="smoothing" /></div>
        </>
      )}
      <Pressure brush={brush} field="pressureSize" />
      {panel && <TipPanel brush={brush} panel={panel} />}
    </div>
  )
}
