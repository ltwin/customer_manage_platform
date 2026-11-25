import { useId, useState, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'

type AccordionSectionProps = {
  title: string
  defaultOpen?: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
  modified?: boolean
  badge?: ReactNode
  actions?: ReactNode
  className?: string
  children: ReactNode
}

export function AccordionSection({
  title, defaultOpen = false, open, onOpenChange, modified, badge, actions, className, children,
}: AccordionSectionProps) {
  const [expanded, setExpanded] = useState(defaultOpen)
  const bodyId = useId()
  const isOpen = open ?? expanded
  return (
    <section className={`cc-scene-accordion${className ? ` ${className}` : ''}`}>
      <div className="cc-scene-accordion-header" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
        <button
          type="button"
          className="btn cc-scene-accordion-toggle"
          aria-expanded={isOpen}
          aria-controls={bodyId}
          style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 1 }}
          onClick={() => {
            if (open === undefined) setExpanded(!isOpen)
            onOpenChange?.(!isOpen)
          }}
        >
          <ChevronRight size={14} aria-hidden="true" style={{ transform: isOpen ? 'rotate(90deg)' : undefined, transition: 'transform 120ms' }} />
          {title}
          {modified && (
            <span
              className="cc-scene-accordion-dot"
              role="img"
              aria-label="已修改"
              style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--run, #f28c28)' }}
            />
          )}
          {badge}
        </button>
        {actions}
      </div>
      <div id={bodyId} className="cc-scene-accordion-body" hidden={!isOpen}>
        {children}
      </div>
    </section>
  )
}
