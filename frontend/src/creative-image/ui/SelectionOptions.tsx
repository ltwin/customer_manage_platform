import { useEffect, useRef, useState } from 'react'
import { Square, SquarePlus, SquareMinus, Blend, ChevronDown } from 'lucide-react'
import type { ImageToolID } from '../state/keymap.ts'
import type { useSelection } from './useSelection.ts'

const modes = [
  ['replace', '新选区', Square],
  ['add', '添加到选区', SquarePlus],
  ['subtract', '从选区减去', SquareMinus],
  ['intersect', '与选区交叉', Blend],
] as const
export function SelectionOptions({ s }: { s: ReturnType<typeof useSelection> }) {
  return (
    <>
      <div className="cc-image-mode-row" role="group" aria-label="选区运算">
        {modes.map(([id, name, Icon]) => (
          <button
            type="button"
            key={id}
            className="btn is-icon"
            aria-label={name}
            aria-pressed={s.effective === id}
            title={name}
            onClick={() => s.setMode(id)}
          >
            <Icon size={15} />
          </button>
        ))}
      </div>
      <span className="cc-image-sep" />
      <label className="cc-image-opt-field">
        羽化
        <input
          aria-label="羽化半径"
          type="number"
          min={0}
          max={250}
          className="cc-image-input is-num"
          value={s.feather}
          onChange={(e) => s.setFeather(Math.max(0, Math.min(250, Number(e.target.value))))}
        />{' '}
        px
      </label>
      <button
        type="button"
        className="btn is-compact"
        disabled={!s.value || !s.feather || s.pending}
        onClick={() => void s.execute({ type: 'feather', radius: s.feather })}
      >
        羽化当前选区
      </button>
      <span className="cc-image-sep" />
      <button
        type="button"
        className="btn is-compact"
        disabled={s.pending}
        onClick={() => void s.execute({ type: 'all' })}
      >
        全选
      </button>
      <button
        type="button"
        className="btn is-compact"
        disabled={!s.value || s.pending}
        onClick={() => void s.execute({ type: 'invert' })}
      >
        反选
      </button>
      <button
        type="button"
        className="btn is-compact"
        disabled={!s.value && !s.pending}
        onClick={() => void s.execute(null)}
      >
        取消选区
      </button>
    </>
  )
}

export function ToolGroup({
  items,
  current,
  disabled,
  choose,
  active,
}: {
  active: boolean
  items: readonly { id: ImageToolID; label: string; icon: typeof Square }[]
  current: ImageToolID
  disabled: boolean
  choose: (id: ImageToolID) => void
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const item = items.find((it) => it.id === current) ?? items[0]!
  const Icon = item.icon
  useEffect(() => {
    if (!open) return
    const close = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', close, true)
    document.addEventListener('keydown', key, true)
    return () => {
      document.removeEventListener('pointerdown', close, true)
      document.removeEventListener('keydown', key, true)
    }
  }, [open])
  return (
    <div
      ref={ref}
      className="cc-image-toolgroup"
      onContextMenu={(e) => {
        e.preventDefault()
        if (!disabled) setOpen(true)
      }}
    >
      <button
        type="button"
        className={`cc-image-tool-btn ${active ? 'is-active' : ''}`}
        disabled={disabled}
        aria-pressed={active}
        aria-label={item.label}
        title={item.label}
        onClick={() => {
          choose(item.id)
          setOpen(false)
        }}
      >
        <Icon size={16} />
      </button>
      <button
        type="button"
        className="cc-image-group-more"
        title="切换工具"
        aria-label={items.map((i) => i.label).join(' / ')}
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen(!open)}
      >
        <ChevronDown size={9} />
      </button>
      {open && (
        <div role="group" className="cc-image-group-popup">
          {items.map(({ id, label, icon: Symbol }) => (
            <button
              type="button"
              key={id}
              className="btn"
              aria-pressed={active && current === id}
              onClick={() => {
                choose(id)
                setOpen(false)
              }}
            >
              <Symbol size={14} />
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
