import { useCallback, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown } from 'lucide-react'
import '../../creative-scene/components/DarkroomSelect.css'
import { decrementDarkroomSelectOpen, incrementDarkroomSelectOpen } from './darkroomSelectState.ts'

export type SelectOption<T extends string = string> = {
  value: T
  label: string
  subtitle?: string
  disabled?: boolean
  indent?: number
  dividerBefore?: boolean
}

type SelectProps<T extends string> = {
  value: T
  options: readonly SelectOption<T>[]
  onChange: (value: T) => void
  ariaLabel?: string
  title?: string
  disabled?: boolean
  placeholder?: string
  searchable?: boolean
  className?: string
  size?: 'sm' | 'md'
  id?: string
}

const edge = 8
const gap = 4
const heightLimit = 280

function swallowDismissalClick(pointerId: number) {
  const listeners = new AbortController()
  const { signal } = listeners
  const options = { capture: true, signal }
  const stop = () => listeners.abort()
  window.addEventListener('click', (event) => {
    if (event.detail === 0 || (event instanceof PointerEvent && event.pointerId !== pointerId)) return
    event.preventDefault()
    event.stopPropagation()
    stop()
  }, options)
  window.addEventListener('pointerup', (event) => {
    if (event.pointerId === pointerId) window.setTimeout(stop, 0)
  }, options)
  window.addEventListener('pointercancel', (event) => {
    if (event.pointerId === pointerId) stop()
  }, options)
  window.addEventListener('pointerdown', stop, options)
  window.addEventListener('blur', stop, { signal })
}

function positionMenu(trigger: HTMLButtonElement, menu: HTMLDivElement) {
  const rect = trigger.getBoundingClientRect()
  const maxWidth = Math.max(0, window.innerWidth - 2 * edge)
  const below = Math.max(0, window.innerHeight - rect.bottom - gap - edge)
  const above = Math.max(0, rect.top - gap - edge)

  menu.style.minWidth = `${Math.min(rect.width, maxWidth)}px`
  menu.style.maxWidth = `${maxWidth}px`
  menu.style.maxHeight = `${heightLimit}px`
  const flip = menu.offsetHeight > below && above > below
  menu.style.maxHeight = `${Math.min(heightLimit, flip ? above : below)}px`
  menu.style.left = `${Math.max(edge, Math.min(rect.left, window.innerWidth - edge - menu.offsetWidth))}px`
  menu.style.top = `${Math.max(edge, flip ? rect.top - gap - menu.offsetHeight : rect.bottom + gap)}px`
}

export function DarkroomSelect<T extends string = string>({
  value, options, onChange, ariaLabel, title, disabled, placeholder, searchable, className, size = 'md', id,
}: SelectProps<T>) {
  const [opened, setOpened] = useState(false)
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(-1)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const activeRef = useRef<HTMLDivElement>(null)
  const isCountedRef = useRef(false)
  const listId = useId()
  const open = opened && !disabled

  const term = searchable ? query.trim().toLowerCase() : ''
  const filtered = term ? options.filter((opt) =>
    [opt.label, opt.subtitle, opt.value].some((text) => text?.toLowerCase().includes(term))
  ) : options
  const first = filtered.findIndex((opt) => !opt.disabled)
  const last = filtered.findLastIndex((opt) => !opt.disabled)
  const index = filtered[activeIndex] && !filtered[activeIndex].disabled ? activeIndex : first
  const optionId = (i: number) => `${listId}-option-${i}`
  const activeId = index === -1 ? undefined : optionId(index)

  const uncount = useCallback(() => {
    if (!isCountedRef.current) return
    isCountedRef.current = false
    decrementDarkroomSelectOpen()
  }, [])

  const close = useCallback((restoreFocus = false) => {
    uncount()
    setOpened(false)
    if (restoreFocus) triggerRef.current?.focus({ preventScroll: true })
  }, [uncount])

  const show = (fromEnd = false) => {
    if (disabled) return
    const selected = options.findIndex((opt) => opt.value === value && !opt.disabled)
    setQuery('')
    setActiveIndex(selected !== -1 ? selected : fromEnd ? options.findLastIndex((opt) => !opt.disabled) : -1)
    setOpened(true)
  }

  useLayoutEffect(() => {
    if (disabled && opened) close()
  }, [close, disabled, opened])

  useLayoutEffect(() => {
    if (!open || !triggerRef.current || !menuRef.current) return
    const trigger = triggerRef.current
    const menu = menuRef.current
    if (!isCountedRef.current) {
      incrementDarkroomSelectOpen()
      isCountedRef.current = true
    }
    positionMenu(trigger, menu)
    const openRect = trigger.getBoundingClientRect()
    ;(searchable ? searchRef.current : listRef.current)?.focus({ preventScroll: true })

    const away = (e: PointerEvent) => {
      if (!(e.target instanceof Node) || trigger.contains(e.target) || menu.contains(e.target)) return
      e.preventDefault()
      e.stopPropagation()
      swallowDismissalClick(e.pointerId)
      close(true)
    }
    const resize = () => close(true)
    const scroll = (e: Event) => {
      if (e.target instanceof Node && menu.contains(e.target)) return
      if (e.target === window || (e.target instanceof Node && e.target.contains(trigger))) {
        const next = trigger.getBoundingClientRect()
        if (Math.abs(next.top - openRect.top) > 1 || Math.abs(next.left - openRect.left) > 1) close(true)
      }
    }
    window.addEventListener('pointerdown', away, true)
    window.addEventListener('resize', resize)
    window.addEventListener('scroll', scroll, true)
    return () => {
      window.removeEventListener('pointerdown', away, true)
      window.removeEventListener('resize', resize)
      window.removeEventListener('scroll', scroll, true)
      uncount()
    }
  }, [open, searchable, close, uncount])

  useLayoutEffect(() => {
    const list = listRef.current
    const option = activeRef.current
    if (!open || !list || !option) return
    const top = option.offsetTop
    const bottom = top + option.offsetHeight
    if (top < list.scrollTop) list.scrollTop = top
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight
  }, [open, index, query])

  const choose = (option: SelectOption<T> | undefined) => {
    if (!option || option.disabled) return
    close(true)
    onChange(option.value)
  }

  const onPopupKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    e.stopPropagation()
    const inSearch = e.target === searchRef.current
    if (inSearch && e.nativeEvent.isComposing) return
    switch (e.key) {
      case 'ArrowDown': {
        const next = filtered.findIndex((opt, i) => i > index && !opt.disabled)
        setActiveIndex(next === -1 ? first : next)
        break
      }
      case 'ArrowUp': {
        const next = filtered.findLastIndex((opt, i) => i < index && !opt.disabled)
        setActiveIndex(next === -1 ? last : next)
        break
      }
      case 'Home':
        setActiveIndex(first)
        break
      case 'End':
        setActiveIndex(last)
        break
      case ' ':
        if (inSearch) return
        choose(filtered[index])
        break
      case 'Enter':
        choose(filtered[index])
        break
      case 'Escape':
      case 'Tab':
        close(true)
        break
      default:
        if (inSearch) return
    }
    e.preventDefault()
  }

  return (
    <>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={ariaLabel}
        title={title}
        disabled={disabled}
        data-value={value}
        data-size={size}
        className={`btn cc-darkroom-select cc-scene-select${className ? ` ${className}` : ''}`}
        onClick={() => open ? close(true) : show()}
        onKeyDown={(e) => {
          if (open && e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            close(true)
            return
          }
          if (!['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) return
          e.preventDefault()
          e.stopPropagation()
          if (!open) show(e.key === 'ArrowUp')
        }}
      >
        <span className="cc-darkroom-select-label cc-scene-select-label">
          {options.find((opt) => opt.value === value)?.label ?? placeholder ?? value}
        </span>
        <ChevronDown size={13} aria-hidden="true" className="cc-darkroom-select-caret cc-scene-select-caret" />
      </button>
      {open && typeof document !== 'undefined' && createPortal(
        <div
          ref={menuRef}
          className="cc-darkroom-select-popup cc-scene-select-popup"
          onKeyDown={onPopupKeyDown}
          style={{ position: 'fixed', zIndex: 110 }}
        >
          {searchable && (
            <input
              ref={searchRef}
              type="text"
              role="searchbox"
              aria-label="搜索选项"
              aria-controls={listId}
              aria-activedescendant={activeId}
              placeholder="搜索选项"
              className="cc-darkroom-select-search cc-scene-select-search"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                setActiveIndex(-1)
              }}
            />
          )}
          <div
            ref={listRef}
            id={listId}
            role="listbox"
            tabIndex={-1}
            aria-label={ariaLabel ?? title ?? '选项'}
            aria-activedescendant={activeId}
            className="cc-darkroom-select-list cc-scene-select-list"
          >
            {!filtered.length && <div role="status" className="cc-darkroom-select-empty cc-scene-select-empty">无匹配项</div>}
            {filtered.map((opt, i) => (
              <div
                key={`${opt.value}:${i}`}
                ref={i === index ? activeRef : undefined}
                id={optionId(i)}
                role="option"
                aria-selected={opt.value === value}
                aria-disabled={opt.disabled || undefined}
                data-value={opt.value}
                data-active={i === index || undefined}
                data-divider={opt.dividerBefore && i > 0 ? 'true' : undefined}
                className="cc-darkroom-select-option cc-scene-select-option"
                style={opt.indent ? { paddingInlineStart: 8 + 12 * opt.indent } : undefined}
                onPointerDown={(e) => {
                  if (e.pointerType === 'mouse') e.preventDefault()
                }}
                onClick={() => choose(opt)}
              >
                <span className="cc-darkroom-select-option-label cc-scene-select-option-label">{opt.label}</span>
                {opt.subtitle && <small className="cc-darkroom-select-option-sub cc-scene-select-option-sub">{opt.subtitle}</small>}
              </div>
            ))}
          </div>
        </div>,
        triggerRef.current?.closest('[data-select-root], .cc-scene-editor, .cc-image-editor, .v-stage, .cc-workspace') ?? document.body,
      )}
    </>
  )
}
