import { type HTMLAttributes } from 'react'
import './ui.css'

/** Offset geometry stays in layout pixels when an ancestor is scaled. */
function move(scope: HTMLElement, target: EventTarget | null) {
  const item = target instanceof Element ? target.closest<HTMLElement>('[data-glide]') : null
  if (
    !item ||
    item.closest('[data-glide-scope]') !== scope ||
    item.matches(':disabled, [aria-disabled="true"]')
  ) {
    scope.removeAttribute('data-hovering')
    return
  }
  const layer = scope.querySelector<HTMLElement>(':scope > .ui-glide-layer')
  if (!layer) return
  let x = 0, y = 0
  for (let el: HTMLElement | null = item; el && el !== scope; el = el.offsetParent as HTMLElement | null) {
    x += el.offsetLeft
    y += el.offsetTop
  }
  layer.style.transform = `translate3d(${x}px, ${y}px, 0)`
  layer.style.width = item.offsetWidth + 'px'
  layer.style.height = item.offsetHeight + 'px'
  const isDanger =
    item.hasAttribute('data-danger') ||
    item.classList.contains('danger') ||
    item.classList.contains('account-menu-danger')
  layer.toggleAttribute('data-danger', isDanger)
  scope.setAttribute('data-hovering', '')
}

export function GlideScope({ children, className = '', ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      {...props}
      data-glide-scope=""
      className={className ? 'ui-glide ' + className : 'ui-glide'}
      onPointerMove={event => move(event.currentTarget, event.target)}
      onPointerLeave={event => event.currentTarget.removeAttribute('data-hovering')}
      onFocusCapture={event => move(event.currentTarget, event.target)}
      onBlurCapture={event => move(event.currentTarget, event.relatedTarget)}
    >
      <span aria-hidden="true" className="ui-glide-layer" />
      {children}
    </div>
  )
}
