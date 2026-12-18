import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import { GlideScope } from './GlideScope'
import type { ControlOption } from './SegmentedControl'

type Props<T extends string> = {
  options: readonly ControlOption<T>[]
  value: T
  onChange: (value: T) => void
  id?: string
  disabled?: boolean
  className?: string
  'aria-label'?: string
  'aria-describedby'?: string
}

export function SelectField<T extends string>({ options, value, onChange, disabled, className = '', ...props }: Props<T>) {
  const [open, setOpen] = useState(false)
  const [highlight, setHighlight] = useState(0)
  const trigger = useRef<HTMLButtonElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  const listId = useId()
  const selected = options.findIndex(option => option.value === value)
  const enabled = options.map((option, i) => (option.disabled ? -1 : i)).filter(i => i >= 0)

  function show() {
    setHighlight(enabled.includes(selected) ? selected : enabled[0] ?? -1)
    setOpen(true)
  }

  function choose(index: number) {
    const option = options[index]
    if (disabled || !option || option.disabled) return
    onChange(option.value)
    setOpen(false)
  }

  useEffect(() => {
    if (disabled) setOpen(false)
  }, [disabled])

  useLayoutEffect(() => {
    const panel = popup.current
    const button = trigger.current
    if (!open || !panel || !button) return
    panel.showPopover()
    const align = () => {
      const rect = button.getBoundingClientRect()
      panel.style.minWidth = Math.min(Math.max(rect.width, 168), window.innerWidth - 16) + 'px'
      panel.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - panel.offsetWidth - 8)) + 'px'
      const below = window.innerHeight - rect.bottom - 10
      const above = rect.top - 10
      const up = below < panel.scrollHeight && above > below
      panel.dataset.side = up ? 'top' : 'bottom'
      panel.style.maxHeight = Math.max(48, Math.min(320, up ? above : below)) + 'px'
      panel.style.top = (up ? rect.top - panel.offsetHeight - 5 : rect.bottom + 5) + 'px'
    }
    align()
    window.addEventListener('resize', align)
    window.addEventListener('scroll', align, true)
    return () => {
      window.removeEventListener('resize', align)
      window.removeEventListener('scroll', align, true)
      panel.hidePopover()
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    function outside(event: Event) {
      if (!(event.target instanceof Node) || popup.current?.contains(event.target) || trigger.current?.contains(event.target)) return
      setOpen(false)
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
    }
  }, [open])

  useEffect(() => {
    if (open) document.getElementById(listId + '-' + highlight)?.scrollIntoView({ block: 'nearest' })
  }, [open, listId, highlight])

  return (
    <>
      <button
        {...props}
        type="button"
        className={className ? 'ui-select ' + className : 'ui-select'}
        ref={trigger}
        role="combobox"
        disabled={disabled}
        aria-expanded={open}
        aria-controls={listId}
        aria-haspopup="listbox"
        aria-activedescendant={open && highlight >= 0 ? listId + '-' + highlight : undefined}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={event => {
          const pos = enabled.indexOf(highlight)
          switch (event.key) {
            case 'Tab':
              setOpen(false)
              return
            case 'Escape':
              if (!open) return
              event.stopPropagation()
              setOpen(false)
              break
            case 'ArrowDown':
            case 'ArrowUp':
            case 'Home':
            case 'End':
              if (!open) show()
              else if (enabled.length) {
                const index =
                  event.key === 'Home'
                    ? 0
                    : event.key === 'End'
                      ? enabled.length - 1
                      : pos + (event.key === 'ArrowDown' ? 1 : -1)
                setHighlight(enabled[(index + enabled.length) % enabled.length])
              }
              break
            case 'Enter':
            case ' ':
              if (open) choose(highlight)
              else show()
              break
            default:
              return
          }
          event.preventDefault()
        }}
      >
        <span className="ui-select-label">{options[selected]?.label}</span>
        <ChevronDown className="ui-select-chev" size={14} aria-hidden="true" />
      </button>
      {open && (
        <div popover="manual" ref={popup} className="ui-select-pop">
          <GlideScope className="ui-pop-glide" role="listbox" id={listId} aria-label={props['aria-label']}>
            {options.map((option, index) => (
              <div
                key={option.value}
                id={listId + '-' + index}
                role="option"
                aria-selected={selected === index}
                aria-disabled={option.disabled}
                data-glide={option.disabled ? undefined : ''}
                data-highlight={!option.disabled && highlight === index}
                onPointerDown={event => event.preventDefault()}
                onPointerMove={option.disabled ? undefined : () => setHighlight(index)}
                onClick={() => choose(index)}
              >
                <span className="ui-select-opt-label">{option.label}</span>
                {selected === index && <Check className="ui-select-check" size={14} aria-hidden="true" />}
              </div>
            ))}
          </GlideScope>
        </div>
      )}
    </>
  )
}
