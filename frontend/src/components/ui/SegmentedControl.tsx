import { useLayoutEffect, useRef, type ReactNode } from 'react'
import './ui.css'

export type ControlOption<T extends string> = { value: T; label: ReactNode; title?: string; disabled?: boolean }
type Props<T extends string> = {
  value: T
  onChange: (value: T) => void
  options: readonly ControlOption<T>[]
  'aria-label'?: string
  id?: string
  className?: string
  disabled?: boolean
  tabIdPrefix?: string
  panelIdPrefix?: string
}

function useSegmentTrack(selection: string, options?: readonly ControlOption<string>[]) {
  const group = useRef<HTMLDivElement>(null)
  const previous = useRef<number | null>(null)
  useLayoutEffect(() => {
    const root = group.current
    const active = root?.querySelector<HTMLElement>('[data-selected=true], [aria-current=page]')
    if (!root || !active) return
    const measure = () => {
      if (previous.current !== null) {
        root.dataset.direction = active.offsetLeft >= previous.current ? 'right' : 'left'
      }
      previous.current = active.offsetLeft
      root.style.setProperty('--seg-left', active.offsetLeft + 'px')
      root.style.setProperty('--seg-right', Math.max(0, root.clientWidth - active.offsetLeft - active.offsetWidth) + 'px')
      if (!root.hasAttribute('data-ready')) {
        requestAnimationFrame(() => root.setAttribute('data-ready', ''))
      }
    }
    measure()
    const observer = new ResizeObserver(measure)
    for (const child of [root, ...root.children]) if (child.tagName !== 'SPAN') observer.observe(child)
    return () => observer.disconnect()
  }, [selection, options])
  return group
}

export function SegmentedNavigation({ path, children, className = '' }: { path: string; children: ReactNode; className?: string }) {
  const group = useSegmentTrack(path)
  return (
    <div
      className={className ? 'ui-segments ' + className : 'ui-segments'}
      ref={group}
      onPointerDown={() => group.current?.setAttribute('data-pressing', '')}
      onPointerUp={() => group.current?.removeAttribute('data-pressing')}
      onPointerLeave={() => group.current?.removeAttribute('data-pressing')}
      onPointerCancel={() => group.current?.removeAttribute('data-pressing')}
    >
      <span aria-hidden="true" className="ui-segment-thumb" />
      {children}
    </div>
  )
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  className = '',
  disabled,
  tabIdPrefix,
  panelIdPrefix,
  ...props
}: Props<T>) {
  const group = useSegmentTrack(value, options)
  const hasSelection = options.some(option => option.value === value && !option.disabled)
  const focusValue = hasSelection ? value : options.find(option => !option.disabled)?.value
  return (
    <div
      {...props}
      className={className ? 'ui-segments ' + className : 'ui-segments'}
      ref={group}
      role={tabIdPrefix ? 'tablist' : 'radiogroup'}
      onPointerDown={() => { if (!disabled) group.current?.setAttribute('data-pressing', '') }}
      onPointerUp={() => group.current?.removeAttribute('data-pressing')}
      onPointerLeave={() => group.current?.removeAttribute('data-pressing')}
      onPointerCancel={() => group.current?.removeAttribute('data-pressing')}
    >
      {hasSelection && <span aria-hidden="true" className="ui-segment-thumb" />}
      {options.map(option => (
        <button
          key={option.value}
          title={option.title}
          type="button"
          disabled={disabled || option.disabled}
          role={tabIdPrefix ? 'tab' : 'radio'}
          aria-selected={tabIdPrefix ? value === option.value : undefined}
          aria-checked={tabIdPrefix ? undefined : value === option.value}
          data-selected={value === option.value}
          tabIndex={focusValue === option.value ? 0 : -1}
          id={tabIdPrefix && tabIdPrefix + option.value}
          aria-controls={panelIdPrefix && panelIdPrefix + option.value}
          onClick={() => onChange(option.value)}
          onKeyDown={event => {
            const enabled = options.filter(item => !item.disabled)
            const pos = enabled.indexOf(option)
            const next = ({ ArrowLeft: pos - 1, ArrowRight: pos + 1, Home: 0, End: enabled.length - 1 } as Record<string, number>)[event.key]
            if (next === undefined) return
            event.preventDefault()
            const index = (next + enabled.length) % enabled.length
            group.current?.querySelectorAll<HTMLButtonElement>('button:enabled')[index]?.focus()
            onChange(enabled[index].value)
          }}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}
