import { useEffect, useLayoutEffect, useRef } from 'react'

export type MenuItem =
  | { label: string; shortcut?: string; disabled?: boolean; checked?: boolean; run: () => void; /** Why it is disabled, shown under the label. */ hint?: string }
  | 'separator'
  | { section: string }

/** A menu at a screen point; closes on outside press or after a choice. */
export function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  close.current = onClose
  useLayoutEffect(() => {
    const menu = ref.current
    if (!menu) return
    const place = () => {
      menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - menu.offsetWidth - 8))}px`
      menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - menu.offsetHeight - 8))}px`
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [x, y, items.length])
  useEffect(() => {
    ref.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
    const away = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) close.current()
    }
    window.addEventListener('pointerdown', away, true)
    return () => window.removeEventListener('pointerdown', away, true)
  }, [x, y])
  return (
    <div ref={ref} className="cc-scene-menu" role="menu">
      {items.map((item, i) =>
        item === 'separator' ? (
          <hr key={i} />
        ) : 'section' in item ? (
          <div key={i} className="cc-scene-menu-section">
            {item.section}
          </div>
        ) : (
          <button
            key={i}
            role="menuitem"
            disabled={item.disabled}
            aria-checked={item.checked}
            onClick={() => {
              onClose()
              item.run()
            }}
          >
            <span>
              {item.checked !== undefined && <span className="cc-scene-check">{item.checked ? '●' : ''}</span>}
              {item.label}
              {item.disabled && item.hint && <small className="cc-scene-menu-hint">{item.hint}</small>}
            </span>
            {item.shortcut && <kbd>{item.shortcut}</kbd>}
          </button>
        ),
      )}
    </div>
  )
}
