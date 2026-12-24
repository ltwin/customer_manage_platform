import { useState, useEffect, useRef, type ReactNode } from 'react'
import { Pencil, ImageOff, X, Check, Plus } from 'lucide-react'
import { read, type Content } from '../creative-canvas/editor/api.ts'
import { useMediaURL } from '../creative-canvas/editor/MediaView.tsx'
import { type Reference, type Plan, type Board } from './data.ts'
import { checkItems } from './board.ts'

function LibraryImage({ source, label }: { source: string; label: string }) {
  const [asset, set] = useState<Content>()
  const [bad, fail] = useState(false)
  useEffect(() => {
    const ac = new AbortController()
    void read<Content>('/content-revisions/' + encodeURIComponent(source), ac.signal)
      .then((c) => {
        if (!ac.signal.aborted) set(c)
      })
      .catch(() => {
        if (!ac.signal.aborted) fail(true)
      })
    return () => ac.abort()
  }, [source])
  const { url, error } = useMediaURL(asset?.id, asset?.media, 'display', true)
  if (error || bad)
    return (
      <span className="sp-failed">
        <ImageOff size={18} />
        图像不可用
      </span>
    )
  return url ? (
    <img alt={label} src={url} onError={() => fail(true)} draggable={false} />
  ) : (
    <span className="sp-failed">读取中…</span>
  )
}
export function Picture({ item }: { item: Reference }) {
  const { source, note, label } = item
  const tile = /^tide:[0-5]$/.test(source) ? Number(source.slice(-1)) : -1
  return (
    <span className="sp-picture">
      {tile >= 0 ? (
        <span
          role="img"
          aria-label={note || label}
          className="sp-tile"
          style={{ backgroundPosition: `${(tile % 3) * 50}% ${tile > 2 ? 100 : 0}%` }}
        />
      ) : (
        <LibraryImage key={source} source={source} label={note || label} />
      )}
    </span>
  )
}

export function Dialog({
  title,
  close,
  children,
}: {
  title: string
  close: () => void
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current!
    d.showModal()
    return () => d.close()
  }, [])
  return (
    <dialog
      className="sp-modal"
      ref={ref}
      aria-label={title}
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      <div>
        <header>
          <h3>{title}</h3>
          <button aria-label="关闭" onClick={close}>
            <X size={18} />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  )
}

// A note reads like a caption until the photographer chooses to edit it.
export function Note({
  label,
  value,
  change,
  hint,
  short = false,
  required = false,
}: {
  label: string
  value: string
  change: (v: string) => void
  hint: string
  short?: boolean
  required?: boolean
}) {
  const [draft, type] = useState<string>()
  const composing = useRef(false)
  const initial = useRef('')
  const [collision, warn] = useState(false)
  const writing = draft !== undefined
  if (!writing)
    return (
      <button
        type="button"
        className={'sp-note' + (value ? '' : ' is-empty')}
        aria-label={'编辑' + label}
        onClick={() => {
          initial.current = value
          type(value)
          warn(false)
        }}
      >
        <span>{value || hint}</span>
        <Pencil size={13} />
      </button>
    )
  function commit(explicit = false) {
    const val = draft?.trim() ?? ''
    if ((!val && required) || val === initial.current.trim()) {
      type(undefined)
      return
    }
    if (value !== initial.current && !explicit) {
      warn(true)
      return
    }
    change(val)
    type(undefined)
  }
  return (
    <div className="sp-write">
      <textarea
        aria-label={label}
        rows={short ? 1 : 3}
        autoFocus
        value={draft}
        placeholder={hint}
        onCompositionStart={() => (composing.current = true)}
        onCompositionEnd={() => (composing.current = false)}
        onKeyDown={(e) => {
          if (composing.current || e.nativeEvent.isComposing) return
          if (e.key === 'Escape') {
            e.stopPropagation()
            type(undefined)
          }
          if (e.key === 'Enter' && (short || e.ctrlKey || e.metaKey)) {
            e.preventDefault()
            commit()
          }
        }}
        onChange={(e) => type(e.target.value)}
        onBlur={() => commit()}
      />
      {collision && (
        <div role="alert">
          内容刚刚更新。<button onClick={() => type(undefined)}>保留新版</button>
          <button onClick={() => commit(true)}>采用我的修改</button>
        </div>
      )}
      {!collision && (
        <button
          aria-label={'完成' + label}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => commit()}
        >
          <Check size={15} />
        </button>
      )}
    </div>
  )
}

type ChecklistProps = { plan: Plan; board: Board; update: (patch: Partial<Plan>) => void }
export function Checklist({ plan, board, update }: ChecklistProps) {
  const items = checkItems(plan.prep)
  const [line, enter] = useState('')
  const checked = items.filter((i) => board.checked.includes(i)).length
  function save(list: string[], done = board.checked) {
    update({ prep: list.join('\n'), board: { ...board, checked: done.filter((d) => list.includes(d)) } })
  }
  function append(values: string[]) {
    const list = Array.from(new Set([...items, ...values].map((x) => x.trim()).filter(Boolean)))
    if (list.length > items.length) save(list)
    enter('')
  }
  return (
    <section className="sp-checks">
      <div className="sp-heading">
        <h3>准备清单</h3>
        <small>
          {checked} / {items.length}
        </small>
      </div>
      {items.length > 0 && <progress value={checked} max={items.length} />}
      {items.map((text, i) => {
        const on = board.checked.includes(text)
        return (
          <div className={'sp-task' + (on ? ' done' : '')} key={i}>
            <input
              type="checkbox"
              aria-label={text}
              checked={on}
              onChange={() =>
                update({
                  board: {
                    ...board,
                    checked: on ? board.checked.filter((t) => t !== text) : [...board.checked, text],
                  },
                })
              }
            />
            <Note
              label={'清单第' + (i + 1) + '项'}
              value={text}
              short
              required
              hint="准备事项"
              change={(v) =>
                save(
                  items.map((t, k) => (k === i ? v : t)),
                  board.checked.map((t) => (t === text ? v : t)),
                )
              }
            />
            <button aria-label={'移除' + text} onClick={() => save(items.filter((_, k) => k !== i))}>
              <X size={13} />
            </button>
          </div>
        )
      })}
      <form
        onSubmit={(e) => {
          e.preventDefault()
          append(checkItems(line))
        }}
      >
        <button aria-label="添加准备事项" disabled={!line.trim()}>
          <Plus size={16} />
        </button>
        <input
          aria-label="准备事项"
          placeholder="添加事项，回车继续"
          value={line}
          onChange={(e) => enter(e.target.value)}
          onPaste={(e) => {
            const parts = checkItems(e.clipboardData.getData('text'))
            if (parts.length > 1) {
              e.preventDefault()
              append(parts)
            }
          }}
        />
      </form>
      {!items.length && (
        <div className="sp-quick">
          {['服装', '道具', '备用电池', '反光板'].map((x) => (
            <button onClick={() => append([x])} key={x}>
              + {x}
            </button>
          ))}
        </div>
      )}
    </section>
  )
}
