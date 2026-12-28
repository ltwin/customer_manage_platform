import { useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'

export function DraftDialog({
  title,
  busy,
  close,
  children,
}: {
  title: string
  busy?: boolean
  close: () => void
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current!
    d.showModal()
    return () => d.close()
  }, [])
  return createPortal(
    <dialog
      className="rs-drafts rs-planner"
      aria-label={title}
      ref={ref}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) close()
      }}
      onKeyDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <header>
        <strong>{title}</strong>
        <button className="rs-end" aria-label="关闭" disabled={busy} onClick={close}>
          <X size={18} />
        </button>
      </header>
      {children}
    </dialog>,
    document.body,
  )
}
