/** Hidden `<iframe sandbox="allow-scripts">` frames under `parent`. */
export function sandboxFrame(parent: HTMLElement, src: string, onMessage: (data: unknown) => void) {
  const iframe = document.createElement('iframe')
  iframe.setAttribute('sandbox', 'allow-scripts')
  iframe.setAttribute('aria-hidden', 'true')
  iframe.tabIndex = -1
  iframe.style.display = 'none'
  iframe.src = src
  const listener = (e: MessageEvent) => {
    if (e.source !== null && e.source === iframe.contentWindow) onMessage(e.data)
  }
  window.addEventListener('message', listener)
  parent.appendChild(iframe)
  return {
    // The sandbox has an opaque origin, so no narrower target exists; the
    // request carries only the module text and parameter values.
    post: (request: unknown, transfer: Transferable[] = []) => iframe.contentWindow?.postMessage(request, '*', transfer),
    destroy: () => {
      window.removeEventListener('message', listener)
      iframe.remove()
    },
  }
}
