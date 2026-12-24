import { useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'

export function Dialog({
  name,
  children,
  busy,
  close,
}: {
  name: string
  children: ReactNode
  busy?: boolean
  close: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current!
    d.showModal()
    return () => d.close()
  }, [])
  return createPortal(
    <dialog
      ref={ref}
      className="pr pr-dialog"
      aria-label={name}
      onClick={(e) => {
        e.stopPropagation()
        if (!busy && e.target === ref.current) close()
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) close()
      }}
    >
      <div className="pr-dialog-in">
        <header className="pr-row">
          <h2>{name}</h2>
          <span className="pr-grow" />
          <button className="pr-icon" aria-label="关闭" disabled={busy} onClick={close}>
            <X />
          </button>
        </header>
        {children}
      </div>
    </dialog>,
    document.body,
  )
}
