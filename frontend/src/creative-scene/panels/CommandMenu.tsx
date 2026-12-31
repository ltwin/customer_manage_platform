import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { ChevronLeft, ChevronRight, Search } from 'lucide-react'
import type { MenuItem } from './ContextMenu.tsx'
import './commands.css'

type Item = Extract<MenuItem, { label: string }>
export type CommandRow = Item | { label: string; children: Item[] }
type Props = {
  x: number
  y: number
  title: string
  rows: CommandRow[]
  close: () => void
  variant?: 'add' | 'context'
}

export function CommandMenu({ x, y, title, rows, close, variant = 'context' }: Props) {
  const adding = variant === 'add'
  const flyoutId = useId()
  const list = useRef<HTMLDivElement>(null)
  const flyout = useRef<HTMLDivElement>(null)
  const pending = useRef<{ timer: number; row?: number } | undefined>(undefined)
  const lastMouse = useRef<{ x: number; y: number } | null>(null)
  const [child, setChild] = useState(-1)
  const root = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const closing = useRef(close)
  closing.current = close
  const [group, enter] = useState('')
  const [query, filter] = useState('')
  const [index, highlight] = useState(0)
  const q = query.trim().toLowerCase()
  const parent = rows.find((i) => i.label === group && 'children' in i)
  const choices: CommandRow[] = q
    ? rows
        .flatMap((i) => ('children' in i ? i.children : [i]))
        .filter((i) => i.label.toLowerCase().includes(q))
    : !adding && parent && 'children' in parent
      ? parent.children
      : rows
  const submenu = adding && !q && parent && 'children' in parent ? parent.children : undefined
  function cancelHover() {
    window.clearTimeout(pending.current?.timer)
    pending.current = undefined
  }
  function collapse() {
    cancelHover()
    setChild(-1)
    enter('')
    if (!adding) highlight(0)
  }
  function hover(e: ReactPointerEvent<HTMLButtonElement>, item: CommandRow, n: number) {
    if (e.pointerType === 'touch') return
    if (!adding || q) return highlight(n)
    const { clientX: x, clientY: y } = e
    const previous = lastMouse.current
    lastMouse.current = { x, y }
    // Dwell is measured from entry into the row, even if the hand keeps moving.
    if (pending.current?.row === n) return
    cancelHover()
    if (item.label === group) {
      setChild(-1)
      highlight(n)
      return
    }
    // Crossing a neighbouring row on the way to a tall submenu should not
    // replace it. Allow a longer crossing while heading towards its near edge.
    const panel = flyout.current?.getBoundingClientRect()
    let crossing = false
    if (panel && previous && x !== previous.x) {
      const edge = panel.left >= previous.x ? panel.left : panel.right
      const distance = (edge - previous.x) / (x - previous.x)
      const hit = previous.y + distance * (y - previous.y)
      crossing = distance >= 1 && hit >= panel.top - 10 && hit <= panel.bottom + 10
    }
    if (!group) highlight(n)
    if (!group && !('children' in item)) return
    pending.current = {
      row: n,
      timer: window.setTimeout(
        () => {
          pending.current = undefined
          highlight(n)
          setChild(-1)
          enter('children' in item ? item.label : '')
        },
        crossing ? 300 : 85,
      ),
    }
  }
  function choose(item?: CommandRow, n = index) {
    cancelHover()
    if (!item) return
    if ('children' in item) {
      enter(item.label)
      highlight(adding ? n : 0)
      setChild(adding ? 0 : -1)
      ;(input.current ?? root.current)?.focus({ preventScroll: true })
      if (!adding) list.current?.scrollTo(0, 0)
      return
    }
    if (item.disabled) return
    close()
    item.run()
  }
  useEffect(() => () => window.clearTimeout(pending.current?.timer), [])
  useLayoutEffect(() => {
    const panel = flyout.current
    const box = root.current
    const anchor = list.current?.querySelector<HTMLElement>('[aria-expanded=true]')
    if (!panel || !box || !anchor) return
    const place = () => {
      const rect = box.getBoundingClientRect()
      const top = anchor.getBoundingClientRect().top - 6
      const right = innerWidth - rect.right - 8
      const left = rect.left - 8
      const reverse = right < panel.offsetWidth && left > right
      panel.style.left =
        Math.max(
          8,
          Math.min(
            reverse ? rect.left - panel.offsetWidth + 1 : rect.right - 1,
            innerWidth - panel.offsetWidth - 8,
          ),
        ) + 'px'
      panel.style.top = Math.max(8, Math.min(top, innerHeight - panel.offsetHeight - 8)) + 'px'
      box.dataset.reverse = String(reverse)
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(panel)
    observer.observe(box)
    window.addEventListener('resize', place)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', place)
      delete box.dataset.reverse
    }
  }, [group, adding, x, y])
  useLayoutEffect(() => {
    const box = root.current!
    const place = () => {
      box.style.left = Math.max(8, Math.min(x, innerWidth - box.offsetWidth - 8)) + 'px'
      box.style.top = Math.max(8, Math.min(y, innerHeight - box.offsetHeight - 8)) + 'px'
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(box)
    window.addEventListener('resize', place)
    ;(input.current ?? box).focus({ preventScroll: true })
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', place)
    }
  }, [x, y])
  useEffect(() => {
    const away = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) closing.current()
    }
    window.addEventListener('pointerdown', away, true)
    return () => window.removeEventListener('pointerdown', away, true)
  }, [])
  return (
    <div
      className="cc-scene-menu sc-commands"
      aria-label={title}
      role="menu"
      ref={root}
      data-add={adding}
      onPointerLeave={(e) => {
        if (!adding || e.pointerType === 'touch') return
        lastMouse.current = null
        cancelHover()
        if (group) pending.current = { timer: window.setTimeout(collapse, 240) }
      }}
      tabIndex={-1}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.nativeEvent.isComposing) return
        cancelHover()
        const inside = submenu && child >= 0
        const current = inside ? submenu[child] : choices[index]
        switch (e.key) {
          case 'ArrowUp':
          case 'ArrowDown': {
            const length = inside ? submenu.length : choices.length
            if (!length) break
            const n = ((inside ? child : index) + length + (e.key === 'ArrowUp' ? -1 : 1)) % length
            if (inside) setChild(n)
            else {
              if (adding) collapse()
              highlight(n)
            }
            ;(inside ? flyout : list).current
              ?.querySelectorAll('[role=menuitem]')
              [n]?.scrollIntoView({ block: 'nearest' })
            break
          }
          case 'ArrowRight':
            if (q || !current || !('children' in current)) return
            choose(current)
            break
          case 'ArrowLeft':
            if (q || !group) return
            collapse()
            break
          case 'Escape':
            if (query) {
              filter('')
              highlight(0)
            } else if (group) collapse()
            else close()
            break
          case 'Enter':
            if (!e.repeat) choose(current)
            break
          case 'Tab':
            close()
            break
          default:
            return
        }
        e.preventDefault()
      }}
    >
      {adding && (
        <label className="sc-search" onPointerEnter={collapse}>
          <Search size={15} />
          <input
            ref={input}
            value={query}
            placeholder="搜索物件…"
            aria-label="搜索物件"
            onChange={(e) => {
              collapse()
              filter(e.target.value)
              highlight(0)
            }}
          />
        </label>
      )}
      {!adding && group && !q ? (
        <button className="sc-up" onClick={collapse}>
          <ChevronLeft size={14} />
          {group}
        </button>
      ) : (
        <div className="sc-heading" onPointerEnter={adding ? collapse : undefined}>
          {q ? '搜索结果' : title}
        </div>
      )}
      <div ref={list} className="sc-options" onScroll={adding ? collapse : undefined}>
        {choices.map((i, n) => {
          const folder = 'children' in i
          return (
            <button
              type="button"
              key={i.label + n}
              role="menuitem"
              tabIndex={-1}
              disabled={!folder && i.disabled}
              data-current={n === index}
              aria-haspopup={folder ? 'menu' : undefined}
              aria-expanded={folder ? group === i.label : undefined}
              aria-controls={folder && submenu && group === i.label ? flyoutId : undefined}
              onPointerMove={(e) => hover(e, i, n)}
              onClick={() => choose(i, n)}
            >
              <span>
                {i.label}
                {!folder && i.disabled && i.hint && <small>{i.hint}</small>}
              </span>
              {folder ? <ChevronRight size={14} /> : i.shortcut && <kbd aria-hidden="true">{i.shortcut}</kbd>}
            </button>
          )
        })}
        {!choices.length && <div className="sc-heading">没有匹配的物件</div>}
      </div>
      {submenu && (
        <div
          ref={flyout}
          key={group}
          id={flyoutId}
          className="cc-scene-menu sc-commands sc-flyout"
          role="menu"
          aria-label={group}
          onPointerEnter={cancelHover}
        >
          <div className="sc-options">
            {submenu.map((item, n) => (
              <button
                key={item.label}
                type="button"
                role="menuitem"
                tabIndex={-1}
                disabled={item.disabled}
                data-current={child === n}
                onPointerMove={() => setChild(n)}
                onClick={() => choose(item)}
              >
                <span>{item.label}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
