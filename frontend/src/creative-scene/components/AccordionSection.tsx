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
    <section className={`cc-scene-accordion${isOpen ? ' is-open' : ''}${className ? ` ${className}` : ''}`}>
      <div className="cc-scene-accordion-header">
        <button
          type="button"
          className="cc-scene-accordion-toggle"
          aria-expanded={isOpen}
          aria-controls={bodyId}
          onClick={() => {
            if (open === undefined) setExpanded(!isOpen)
            onOpenChange?.(!isOpen)
          }}
        >
          <ChevronRight size={13} className="cc-scene-accordion-chev" aria-hidden="true" />
          <span className="cc-scene-accordion-title">{title}</span>
          {modified && (
            <span
              className="cc-scene-accordion-dot"
              role="img"
              aria-label="已修改"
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
