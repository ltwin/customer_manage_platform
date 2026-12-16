import { useLayoutEffect, useRef, useState } from 'react'
import { ChartNoAxesColumnIncreasing, ChartSpline, Contrast, CornerDownRight, Eye, RotateCcw, Scale, Sun, SwatchBook,
  Aperture, CircleDashed, CloudFog, Dices, Droplet, FlipHorizontal, Grid3x3, Layers, Palette,
  PaintBucket, Pipette, SlidersHorizontal, SunMoon } from 'lucide-react'
import { DarkroomSelect } from '../../creative-canvas/components/DarkroomSelect'
import type { AdjustmentHistogram } from '../engine/adjustment'
import {
  adjustmentLabel, defaultAdjustment, type Adjustment, type AdjustmentChannel,
  type AdjustmentType, type BalanceTone, type HueRange,
} from '../state/adjustment'
import { CurveEditor, LevelsEditor } from './CurveEditor'
import { ExtendedAdjustments, type Numeric } from './ExtendedAdjustments'
import { ValueControl } from './ValueControl'

const icons = {
  brightness_contrast: Sun, levels: ChartNoAxesColumnIncreasing, curves: ChartSpline, exposure: Aperture,
  vibrance: Palette, hue_saturation: SwatchBook, color_balance: Scale, black_white: SunMoon,
  photo_filter: Droplet, channel_mixer: SlidersHorizontal, color_lookup: Grid3x3,
  clarity_dehaze: CloudFog, grain: Dices,
  invert: FlipHorizontal, posterize: Layers, threshold: CircleDashed, gradient_map: PaintBucket,
  selective_color: Pipette,
}
export function AdjustmentIcon({ type }: { type: AdjustmentType }) {
  const Icon = icons[type]
  return <Icon size={16} />
}

export function AdjustmentMenu({ disabled, create }: { disabled: boolean; create: (type: AdjustmentType) => void }) {
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!open || disabled) return
    const el = menu.current!
    const place = () => {
      const r = button.current!.getBoundingClientRect()
      el.style.maxHeight = Math.max(80, r.top - 12) + 'px'
      el.style.left = Math.max(6, Math.min(innerWidth - el.offsetWidth - 6, r.left - 12)) + 'px'
      el.style.top = Math.max(6, r.top - el.offsetHeight - 4) + 'px'
    }
    el.showPopover()
    place()
    el.querySelector('button')?.focus({ preventScroll: true })
    const end = (e: Event) => {
      if (!el.contains(e.target as Node) && !button.current?.contains(e.target as Node)) setOpen(false)
    }
    window.addEventListener('resize', place)
    window.addEventListener('pointerdown', end, true)
    window.addEventListener('focusin', end, true)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('pointerdown', end, true)
      window.removeEventListener('focusin', end, true)
      el.hidePopover()
    }
  }, [open, disabled])
  return <>
    <button type="button" ref={button} disabled={disabled} className="btn is-icon" aria-label="新建调整图层"
      title="新建调整图层" aria-expanded={open} aria-haspopup="menu" onClick={() => setOpen(!open)}>
      <Contrast size={15} />
    </button>
    {open && !disabled && <div ref={menu} popover="manual" role="menu" data-adjustment-menu=""
      aria-label="新建调整图层" onKeyDown={e => {
        const items = Array.from(e.currentTarget.querySelectorAll('button'))
        if (e.key === 'Escape') {
          e.preventDefault()
          setOpen(false)
          button.current?.focus()
        }
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault()
          items[(items.indexOf(e.target as HTMLButtonElement) + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus()
        }
      }}>
      {(Object.keys(icons) as AdjustmentType[]).map(type =>
        <button key={type} type="button" role="menuitem" data-adjustment-type={type} onClick={() => {
          setOpen(false)
          button.current?.focus()
          create(type)
        }}><AdjustmentIcon type={type} />{adjustmentLabel(type)}</button>)}
    </div>}
  </>
}

export type AdjustmentControls = {
  settling: boolean
  histogram?: AdjustmentHistogram | null
  start: () => void
  preview: (patch: { adjustment: Adjustment; previewSharpeningMask?: boolean } | { visible: false } | null) => void
  commit: (next: Adjustment) => Promise<void>
}

const channels = [
  { value: 'rgb', label: 'RGB' }, { value: 'red', label: '红' },
  { value: 'green', label: '绿' }, { value: 'blue', label: '蓝' },
] as const
const ranges = [
  { value: 'master', label: '全图' }, { value: 'reds', label: '红色' },
  { value: 'yellows', label: '黄色' }, { value: 'greens', label: '绿色' },
  { value: 'cyans', label: '青色' }, { value: 'blues', label: '蓝色' }, { value: 'magentas', label: '洋红' },
] as const
const tones = [
  { value: 'shadows', label: '阴影' }, { value: 'midtones', label: '中间调' }, { value: 'highlights', label: '高光' },
] as const

export function AdjustmentProperties({ value, controls, disabled, clipped, clipError, toggleClip }: {
  value: Adjustment
  controls: AdjustmentControls
  disabled: boolean
  clipped: boolean
  clipError: string | null
  toggleClip: () => void
}) {
  const [channel, setChannel] = useState<AdjustmentChannel>('rgb')
  const [range, setRange] = useState<HueRange>('master')
  const [tone, setTone] = useState<BalanceTone>('midtones')
  const [draft, setDraft] = useState<Adjustment | null>(null)
  const [comparing, setComparing] = useState(false)
  const frame = useRef(0)
  const sequence = useRef(0)
  const latest = useRef(controls)
  useLayoutEffect(() => { latest.current = controls })
  useLayoutEffect(() => {
    const reset = () => {
      sequence.current++
      cancelAnimationFrame(frame.current)
      frame.current = 0
      setDraft(null)
      setComparing(false)
      latest.current.preview(null)
    }
    if (disabled) reset()
    window.addEventListener('blur', reset)
    return () => {
      window.removeEventListener('blur', reset)
      reset()
    }
  }, [disabled])

  const current = draft ?? value
  const { histogram, start } = controls
  function preview(next: Adjustment | null, previewSharpeningMask?: boolean) {
    sequence.current++
    cancelAnimationFrame(frame.current)
    if (!next) {
      setDraft(null)
      controls.preview(null)
      return
    }
    controls.preview({ adjustment: next, previewSharpeningMask })
    frame.current = requestAnimationFrame(() => setDraft(next))
  }
  function commit(next: Adjustment) {
    if (disabled) return
    cancelAnimationFrame(frame.current)
    const token = ++sequence.current
    void controls.commit(next).finally(() => {
      if (token === sequence.current) preview(null)
    })
  }
  function apply(next: Adjustment) {
    start()
    commit(next)
  }
  const numeric: Numeric = (label, n, set, min = -100, max = 100, balanceAxis, reset = 0, scale = 1, altPreviewHint) => {
    return <div key={label} className="cc-adjust-row" data-balance-axis={balanceAxis}>
      <ValueControl label={label} className="cc-adjust-number" layout="inline" min={min/scale} max={max/scale}
        step={1/scale} value={n/scale} disabled={disabled} onStart={start}
        altPreviewHint={altPreviewHint}
        onPreview={(v, alt) => preview(v === null ? null : set(Math.round(v * scale)), alt || undefined)}
        onChange={v => commit(set(Math.round(v * scale)))} />
      <button className="btn is-icon" type="button" title={'重置' + label} aria-label={'重置' + label}
        disabled={disabled || n === reset} onClick={() => apply(set(reset))}><RotateCcw size={12} /></button>
    </div>
  }
  function resetChannel() {
    switch (current.type) {
      case 'curves':
        apply({ ...current, settings: { ...current.settings, [channel]: defaultAdjustment('curves').settings[channel] } })
        break
      case 'levels':
        apply({ ...current, settings: { ...current.settings, [channel]: defaultAdjustment(current.type).settings[channel] } })
        break
      case 'hue_saturation':
        apply({ ...current, settings: { ...current.settings, [current.settings.colorize ? 'colorize' : range]: [0,0,0] } })
        break
      case 'color_balance':
        apply({ ...current, settings: { ...current.settings, [tone]: [0,0,0] } })
        break
    }
  }
  function plot<T>(data: T, update: (v: T) => Adjustment) {
    return {
      value: data, channel, disabled, start, bins: histogram?.[channel],
      preview: (v: T | null) => preview(v === null ? null : update(v)),
      commit: (v: T) => commit(update(v)),
    }
  }
  function body(a: Adjustment) {
    switch (a.type) {
      case 'curves': return <CurveEditor key={channel} {...plot(a.settings[channel],
        points => ({ ...a, settings: { ...a.settings, [channel]: points } }))} />
      case 'levels': return <LevelsEditor key={channel} {...plot(a.settings[channel],
        levels => ({ ...a, settings: { ...a.settings, [channel]: levels } }))} />
      case 'hue_saturation': {
        const colorize = !!a.settings.colorize
        const values = a.settings.colorize ?? a.settings[range]
        return <>
          {['色相', '饱和度', '明度'].map((name,i) => {
            const v = values[i]
            return numeric(name, v, n => ({ ...a, settings: {
              ...a.settings, [colorize ? 'colorize' : range]: values.with(i,n),
            } }), colorize && i < 2 ? 0 : i ? -100 : -180, i ? 100 : colorize ? 359 : 180,
            ['hue','saturation','luminosity'][i])
          })}
          <label><input type="checkbox" disabled={disabled} checked={colorize} onChange={e => {
            const settings = { ...a.settings }
            if (e.target.checked) settings.colorize = [0,25,0]
            else delete settings.colorize
            apply({ ...a, settings })
          }} />着色</label>
        </>
      }
      case 'color_balance': return <>
        {[
          ['青色 / 红色', 'cyan-red'], ['洋红 / 绿色', 'magenta-green'], ['黄色 / 蓝色', 'yellow-blue'],
        ].map(([name, axis], i) =>
          numeric(name, a.settings[tone][i], n => ({ ...a, settings: {
            ...a.settings, [tone]: a.settings[tone].with(i,n),
          } }), -100, 100, axis))}
        <label><input type="checkbox" disabled={disabled} checked={a.settings.preserve_luminosity}
          onChange={e => apply({ ...a, settings: { ...a.settings, preserve_luminosity: e.target.checked } })} />保持明度</label>
      </>
      default: return <ExtendedAdjustments value={a} {...{ numeric, apply, start, preview, commit, disabled }} />
    }
  }
  const show = current.type === 'levels' || current.type === 'curves'
  const compare = (active: boolean) => {
    if (active === comparing) return
    setComparing(active)
    controls.preview(active ? { visible: false } : null)
  }
  const clipTitle = clipped ? '释放当前剪贴' : '剪贴到下方图层'
  return <div className="cc-adjustment">
    <div className="cc-adjust-tools">
      {show && <DarkroomSelect size="sm" ariaLabel="调整通道" options={channels} value={channel} onChange={setChannel} />}
      {current.type === 'hue_saturation' && <DarkroomSelect size="sm" ariaLabel="色域" options={ranges} disabled={!!current.settings.colorize}
        value={current.settings.colorize ? 'master' : range} onChange={setRange} />}
      {current.type === 'color_balance' && <DarkroomSelect size="sm" ariaLabel="色调" options={tones} value={tone} onChange={setTone} />}
      {(show || current.type === 'color_balance' || current.type === 'hue_saturation') && <button type="button" className="btn is-icon"
        disabled={disabled} aria-label="重置当前通道" title="重置当前通道" onClick={resetChannel}><RotateCcw size={13} /></button>}
      {show && <span className="cc-image-hint" data-histogram={histogram ? 'ready' : 'pending'}>
        {histogram ? '采样直方图' : histogram === null ? '暂无采样' : '采样中…'}
      </span>}
    </div>
    {body(current)}
    <div className="cc-adjust-actions">
      <button type="button" className="btn is-icon" disabled={disabled || !!clipError} onClick={toggleClip}
        title={clipError ?? clipTitle} aria-label={clipTitle} aria-pressed={clipped}><CornerDownRight size={15} /></button>
      <button type="button" className="btn is-icon" aria-label="按住对比" title="按住查看调整前" data-adjustment-keys=""
        disabled={disabled} aria-pressed={comparing} onPointerDown={e => {
          if (e.button || !e.isPrimary) return
          e.currentTarget.setPointerCapture(e.pointerId)
          compare(true)
        }} onPointerUp={() => compare(false)} onLostPointerCapture={() => compare(false)}
        onPointerCancel={() => compare(false)} onBlur={() => compare(false)}
        onKeyDown={e => {
          if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); compare(true) }
          if (e.key === 'Escape') compare(false)
        }} onKeyUp={() => compare(false)}><Eye size={15}/></button>
      <button type="button" className="btn is-compact" disabled={disabled}
        onClick={() => apply(defaultAdjustment(current.type))}>重置调整</button>
    </div>
  </div>
}
