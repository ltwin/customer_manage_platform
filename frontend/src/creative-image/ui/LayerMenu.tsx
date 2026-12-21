import { useLayoutEffect, useRef } from 'react'
import { shortcutLabel } from '../state/keymap.ts'

export type MenuAnchor = {
  kind: 'layer' | 'mask' | 'panel'
  id: string | null
  x: number
  y: number
  trigger: HTMLElement
}

export type LayerCommand = {
  label: string
  run: () => void
  shortcut?: string
  disabled?: boolean
  reason?: string
}

export function LayerMenu({ anchor, sections, close, menuLabel }: {
  menuLabel?: string
  anchor: MenuAnchor
  sections: LayerCommand[][]
  close: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const label = anchor.kind === 'mask' ? '蒙版操作' : anchor.kind === 'layer' ? '图层右键菜单' : '图层操作与快捷键'
  useLayoutEffect(() => {
    const menu = ref.current!
    menu.showPopover()
    const place = () => {
      const { x, y } = anchor
      menu.style.left = Math.max(6, x + menu.offsetWidth + 6 <= innerWidth ? x : x - menu.offsetWidth) + 'px'
      menu.style.top = Math.max(6, Math.min(y, innerHeight - menu.offsetHeight - 6)) + 'px'
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(menu)
    const outside = (e: Event) => {
      if (menu.contains(e.target as Node)) return
      if (anchor.kind === 'panel' && anchor.trigger.contains(e.target as Node)) return
      close()
    }
    menu.focus({ preventScroll: true })
    window.addEventListener('pointerdown', outside, true)
    window.addEventListener('focusin', outside, true)
    window.addEventListener('blur', close)
    window.addEventListener('resize', close)
    // Selecting a row can finish scrolling it into view during this frame.
    // Dismiss on subsequent scrolls, not the one that opened the menu.
    const listen = requestAnimationFrame(() => window.addEventListener('scroll', outside, true))
    return () => {
      observer.disconnect()
      window.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('focusin', outside, true)
      window.removeEventListener('blur', close)
      window.removeEventListener('resize', close)
      cancelAnimationFrame(listen)
      window.removeEventListener('scroll', outside, true)
      menu.hidePopover()
    }
  }, [anchor, close])

  return (
    <div ref={ref} role="menu" aria-label={menuLabel ?? label} data-layer-menu={anchor.kind} popover="manual" tabIndex={-1}
      onContextMenu={e => { e.preventDefault(); e.stopPropagation() }}
      onKeyDown={e => {
        e.stopPropagation()
        if (e.key === 'Escape' || e.key === 'Tab') {
          e.preventDefault()
          close()
          anchor.trigger.focus({ preventScroll: true })
          return
        }
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
        e.preventDefault()
        const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'))
        if (!items.length) return
        const index = items.findIndex(item => item === document.activeElement)
        const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 :
          e.key === 'ArrowUp' ? (index <= 0 ? items.length - 1 : index - 1) : (index + 1) % items.length
        items[next]!.focus()
      }}>
      {sections.filter(items => items.length).map(items => (
        <div key={items[0]!.label} role="group">
          {items.map(({ label, run, shortcut, disabled, reason }) =>
            <button key={label} role="menuitem" type="button" aria-label={label} disabled={disabled} title={reason}
              onClick={() => { close(); run() }}>
              <span>{label}</span>
              {shortcut && <kbd aria-hidden="true">{shortcutLabel(shortcut)}</kbd>}
            </button>)}
        </div>
      ))}
    </div>
  )
}
