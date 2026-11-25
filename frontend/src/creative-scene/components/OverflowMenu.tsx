import { useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { MoreHorizontal } from 'lucide-react'
import type { MenuItem } from '../panels/ContextMenu.tsx'

export function OverflowMenu({ label = '更多操作', items, className }: { label?: string; items: MenuItem[]; className?: string }) {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const menuId = useId()

  const close = () => {
    setOpen(false)
    triggerRef.current?.focus({ preventScroll: true })
  }

  useLayoutEffect(() => {
    const trigger = triggerRef.current
    const menu = menuRef.current
    if (!open || !trigger || !menu) return
    const rect = trigger.getBoundingClientRect()
    const left = Math.max(8, Math.min(rect.right - menu.offsetWidth, window.innerWidth - menu.offsetWidth - 8))
    const below = window.innerHeight - rect.bottom - 12
    const above = rect.top - 12
    const flip = menu.offsetHeight > below && above > below
    menu.style.maxHeight = `${Math.max(0, flip ? above : below)}px`
    menu.style.left = `${left}px`
    menu.style.top = `${Math.max(8, flip ? rect.top - menu.offsetHeight - 4 : rect.bottom + 4)}px`
    const first = menu.querySelector<HTMLButtonElement>('button:not(:disabled)')
    ;(first ?? menu).focus({ preventScroll: true })

    const outside = (e: PointerEvent) => {
      if (e.target instanceof Node && !trigger.contains(e.target) && !menu.contains(e.target)) setOpen(false)
    }
    window.addEventListener('pointerdown', outside, true)
    return () => window.removeEventListener('pointerdown', outside, true)
  }, [open])

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`btn cc-scene-overflow${className ? ` ${className}` : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={label}
        onClick={() => setOpen(!open)}
      >
        <MoreHorizontal size={16} aria-hidden="true" />
      </button>
      {open && typeof document !== 'undefined' && createPortal(
        <div
          ref={menuRef}
          id={menuId}
          className="cc-scene-menu"
          role="menu"
          tabIndex={-1}
          aria-label={label}
          style={{ position: 'fixed', zIndex: 110, overflowY: 'auto', boxSizing: 'border-box' }}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === 'Escape') {
              e.preventDefault()
              close()
            }
          }}
        >
          {items.map((item, i) => item === 'separator' ? (
            <hr key={i} role="separator" />
          ) : 'section' in item ? (
            <div key={i} className="cc-scene-menu-section">{item.section}</div>
          ) : (
            <button
              key={i}
              type="button"
              role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
              disabled={item.disabled}
              aria-checked={item.checked}
              onClick={() => {
                close()
                item.run()
              }}
            >
              <span>
                {item.checked !== undefined && <span className="cc-scene-check" aria-hidden="true">{item.checked ? '●' : ''}</span>}
                {item.label}
                {item.disabled && item.hint && <small className="cc-scene-menu-hint">{item.hint}</small>}
              </span>
              {item.shortcut && <kbd>{item.shortcut}</kbd>}
            </button>
          ))}
        </div>,
        document.querySelector('.cc-workspace') ?? document.body,
      )}
    </>
  )
}
