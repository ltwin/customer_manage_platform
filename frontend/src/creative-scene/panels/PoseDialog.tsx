import { createPortal } from 'react-dom'
import type { ReactNode } from 'react'
import { X } from 'lucide-react'
import { useFocusTrap } from '../../components/useFocusTrap.ts'
import { hasOpenDarkroomSelect } from '../components/DarkroomSelect.tsx'

export function PoseDialog({ title, onClose, busy, children }: {
  title: string; onClose(): void; busy?: boolean; children: ReactNode
}) {
  const ref = useFocusTrap<HTMLDivElement>(true, onClose, false)
  return createPortal(
    <div className="cc-pose-dialog-overlay" onPointerDown={(e) => {
      if (e.target === e.currentTarget && !busy) onClose()
    }}>
      <div className="cc-pose-dialog" ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title}
        onKeyDown={(e) => {
          if (e.key === 'Tab') return
          e.stopPropagation()
          if (e.key === 'Escape' && !hasOpenDarkroomSelect()) {
            e.preventDefault()
            if (!busy) onClose()
          }
        }}>
        <header><h2>{title}</h2><button type="button" className="btn is-ghost is-icon" aria-label="关闭" disabled={busy} onClick={onClose}><X size={16} /></button></header>
        {children}
      </div>
    </div>, document.body,
  )
}
