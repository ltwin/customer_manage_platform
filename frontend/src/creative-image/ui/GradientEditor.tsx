import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Plus, Trash2, X } from 'lucide-react'
import type { FillSettings } from '../state/fill.ts'
import { GeometryInput } from './GeometryOptions.tsx'

type Ramp = Pick<FillSettings, 'colors' | 'alphas'>
type Lane = keyof Ramp
type Selection = { lane: Lane; index: number }

export function FillModal({
  title,
  children,
  onClose,
  onSubmit,
}: {
  title: string
  children: ReactNode
  onClose: () => void
  onSubmit: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = dialog.current
    el?.showModal()
    return () => el?.close()
  }, [])
  return (
    <dialog
      ref={dialog}
      className="cc-image-modal cc-fill-modal"
      data-fill-modal
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          onSubmit()
        }}
      >
        <header className="cc-image-modal-head">
          <h3>{title}</h3>
          <button type="button" className="btn is-icon" aria-label="关闭" onClick={onClose}>
            <X size={15} />
          </button>
        </header>
        <div className="cc-image-modal-body">{children}</div>
        <footer className="cc-image-modal-foot">
          <button type="button" className="btn" onClick={onClose}>
            取消
          </button>
          <button type="submit" className="btn btn-primary" autoFocus>
            确定
          </button>
        </footer>
      </form>
    </dialog>
  )
}

export function ColorField({
  label,
  color,
  onChange,
}: {
  label: string
  color: string
  onChange: (value: string) => void
}) {
  const [text, setText] = useState<string | null>(null)
  return (
    <div className="cc-fill-control">
      <span>{label}</span>
      <label className="cc-fill-swatch" style={{ backgroundColor: color }} title="选择颜色">
        <input type="color" aria-label={label} value={color} onChange={(e) => onChange(e.target.value)} />
      </label>
      <input
        className="cc-image-input is-narrow"
        aria-label={label + '十六进制'}
        type="text"
        value={text ?? color.toUpperCase()}
        spellCheck={false}
        maxLength={7}
        required
        pattern="#?[a-fA-F0-9]{6}"
        onFocus={(e) => e.currentTarget.select()}
        onBlur={() => setText(null)}
        onChange={(e) => {
          const raw = e.target.value
          setText(raw)
          if (/^#?[a-f\d]{6}$/i.test(raw)) onChange('#' + raw.slice(-6).toLowerCase())
        }}
      />
    </div>
  )
}

export function OpacityField({
  label,
  value,
  onChange,
}: {
  label: string
  value: number
  onChange: (value: number) => void
}) {
  const percent = Math.round(value * 100)
  return (
    <div className="cc-fill-control">
      <span>不透明度</span>
      <input
        aria-label={label + '滑块'}
        type="range"
        min={0}
        max={100}
        value={percent}
        onChange={(e) => onChange(e.target.valueAsNumber / 100)}
      />
      <GeometryInput label={label} min={0} max={100} value={percent} onChange={(v) => onChange(v / 100)} />%
    </div>
  )
}

// The two ramps are independent. Interpolating RGBA stops together would shift
// colors at transparent stops because CSS premultiplies alpha.
export function GradientStrip({ ramp, reverse = false }: { ramp: Ramp; reverse?: boolean }) {
  const dir = reverse ? 'to left' : 'to right'
  const color = ramp.colors.map((s) => `${s.color} ${s.at * 100}%`).join(',')
  const alpha = ramp.alphas.map((s) => `rgb(0 0 0 / ${s.opacity}) ${s.at * 100}%`).join(',')
  return (
    <span aria-hidden="true" className="cc-fill-strip">
      <span
        style={{
          backgroundImage: `linear-gradient(${dir},${color})`,
          maskImage: `linear-gradient(${dir},${alpha})`,
        }}
      />
    </span>
  )
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t

function mixColor(a: string, b: string, t: number) {
  const channel = (hex: string, i: number) => parseInt(hex.slice(i, i + 2), 16)
  return (
    '#' +
    [1, 3, 5]
      .map((i) =>
        Math.round(mix(channel(a, i), channel(b, i), t))
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
  )
}

function samples({ foreground, background }: FillSettings) {
  const opaque = [
    { at: 0, opacity: 1 },
    { at: 1, opacity: 1 },
  ]
  const stops = (color: string, end: string) => [
    { at: 0, color },
    { at: 1, color: end },
  ]
  return [
    { label: '前景到背景', ramp: { colors: stops(foreground, background), alphas: opaque } },
    {
      label: '前景到透明',
      ramp: { colors: stops(foreground, foreground), alphas: [opaque[0], { at: 1, opacity: 0 }] },
    },
    { label: '黑到白', ramp: { colors: stops('#000000', '#ffffff'), alphas: opaque } },
  ]
}

function position(x: number, track: HTMLElement) {
  const rect = track.getBoundingClientRect()
  return Math.round(((x - rect.left) / rect.width) * 100) / 100
}

export function GradientEditor({
  settings,
  onClose,
  onApply,
}: {
  settings: FillSettings
  onClose: () => void
  onApply: (ramp: Ramp) => void
}) {
  const [draft, setDraft] = useState<Ramp>({ colors: settings.colors, alphas: settings.alphas })
  const [selected, setSelected] = useState<Selection>({ lane: 'colors', index: 0 })
  const { lane, index } = selected
  const stops = draft[lane]
  const endpoint = index === 0 || index === stops.length - 1
  const min = endpoint ? stops[index].at : stops[index - 1].at + 0.01
  const max = endpoint ? min : stops[index + 1].at - 0.01

  function move(at: number) {
    if (endpoint) return
    const next = Math.round(Math.min(max, Math.max(min, at)) * 100) / 100
    setDraft({ ...draft, [lane]: stops.map((s, i) => (i === index ? { ...s, at: next } : s)) })
  }

  function remove() {
    if (endpoint) return
    setDraft({ ...draft, [lane]: stops.filter((_, i) => i !== index) })
    setSelected({ lane, index: index - 1 })
  }

  function insert(row: Lane, at: number) {
    const marks = draft[row]
    const right = marks.findIndex((s) => s.at >= at)
    if (right < 1) return
    setSelected({ lane: row, index: right })
    if (marks[right].at === at) return
    const left = right - 1
    const t = (at - marks[left].at) / (marks[right].at - marks[left].at)
    if (row === 'colors') {
      const colors = draft.colors.slice()
      colors.splice(right, 0, { at, color: mixColor(colors[left].color, colors[right].color, t) })
      setDraft({ ...draft, colors })
    } else {
      const alphas = draft.alphas.slice()
      alphas.splice(right, 0, { at, opacity: mix(alphas[left].opacity, alphas[right].opacity, t) })
      setDraft({ ...draft, alphas })
    }
  }

  // Keyboard alternative to clicking in the space between stops.
  const widest = stops
    .slice(1)
    .reduce((best, s, i) => (s.at - stops[i].at > stops[best + 1].at - stops[best].at ? i : best), 0)
  const split = Math.round((stops[widest].at + stops[widest + 1].at) * 50) / 100
  const rowView = (row: Lane) => {
    const isColor = row === 'colors'
    const label = isColor ? '颜色' : '不透明度'
    return (
      <div
        className={`cc-fill-stops is-${row}`}
        role="group"
        aria-label={label + '色标'}
        title={`点击添加${label}色标`}
        onPointerDown={(e) => {
          if (e.button === 0 && e.target === e.currentTarget)
            insert(row, position(e.clientX, e.currentTarget))
        }}
      >
        {draft[row].map((mark, i) => {
          const active = row === lane && i === index
          const title = `${label}色标 ${Math.round(mark.at * 100)}%`
          const color = 'color' in mark ? mark.color : `hsl(0 0% ${mark.opacity * 100}%)`
          return (
            <button
              type="button"
              key={i}
              aria-label={title}
              title={title}
              aria-pressed={active}
              className="cc-fill-stop"
              style={{ left: mark.at * 100 + '%' }}
              onClick={() => setSelected({ lane: row, index: i })}
              onPointerDown={(e) => {
                if (e.button !== 0) return
                setSelected({ lane: row, index: i })
                e.currentTarget.setPointerCapture(e.pointerId)
              }}
              onPointerMove={(e) => {
                const track = e.currentTarget.parentElement
                if (active && track && e.currentTarget.hasPointerCapture(e.pointerId))
                  move(position(e.clientX, track))
              }}
              onKeyDown={(e) => {
                if (!active) return
                const step = e.shiftKey ? 0.1 : 0.01
                if (e.key === 'ArrowLeft') move(mark.at - step)
                else if (e.key === 'ArrowRight') move(mark.at + step)
                else if (e.key === 'Delete' || e.key === 'Backspace') remove()
                else return
                e.preventDefault()
              }}
            >
              <span style={{ backgroundColor: color }} />
            </button>
          )
        })}
      </div>
    )
  }

  return (
    <FillModal title="渐变编辑器" onClose={onClose} onSubmit={() => onApply(draft)}>
      <div className="cc-fill-presets">
        {samples(settings).map(({ label, ramp }) => (
          <button
            type="button"
            key={label}
            onClick={() => {
              setDraft(ramp)
              setSelected({ lane: 'colors', index: 0 })
            }}
          >
            <GradientStrip ramp={ramp} />
            {label}
          </button>
        ))}
      </div>
      <div>
        <span className="cc-fill-legend">不透明度</span>
        <div className="cc-fill-track">
          {rowView('alphas')}
          <GradientStrip ramp={draft} />
          {rowView('colors')}
        </div>
        <span className="cc-fill-legend">颜色</span>
      </div>
      <div className="cc-fill-stop-fields">
        <div className="cc-fill-control">
          <span>位置</span>
          {endpoint ? (
            <output className="cc-fill-position">{Math.round(stops[index].at * 100)}</output>
          ) : (
            <GeometryInput
              key={lane + index}
              label="色标位置"
              min={Math.round(min * 100)}
              max={Math.round(max * 100)}
              value={Math.round(stops[index].at * 100)}
              onChange={(v) => move(v / 100)}
            />
          )}
          %
          <button
            type="button"
            className="btn is-icon"
            aria-label="添加色标"
            title="添加色标"
            disabled={split <= stops[widest].at || split >= stops[widest + 1].at}
            onClick={() => insert(lane, split)}
          >
            <Plus size={15} />
          </button>
          <button
            type="button"
            className="btn is-icon"
            aria-label="删除色标"
            title={endpoint ? '保留两端色标' : '删除色标'}
            disabled={endpoint}
            onClick={remove}
          >
            <Trash2 size={14} />
          </button>
        </div>
        {lane === 'colors' ? (
          <ColorField
            label="色标颜色"
            color={draft.colors[index].color}
            onChange={(color) =>
              setDraft({ ...draft, colors: draft.colors.map((s, i) => (i === index ? { ...s, color } : s)) })
            }
          />
        ) : (
          <OpacityField
            label="色标不透明度"
            value={draft.alphas[index].opacity}
            onChange={(opacity) =>
              setDraft({
                ...draft,
                alphas: draft.alphas.map((s, i) => (i === index ? { ...s, opacity } : s)),
              })
            }
          />
        )}
      </div>
    </FillModal>
  )
}
