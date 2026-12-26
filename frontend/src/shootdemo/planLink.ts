import { productionDemo, studioDemo } from '../shootbinding/version.ts'

export function planLink(search: string) {
  if (!productionDemo) return
  const query = new URLSearchParams(search)
  const sheet = query.get('field')
  if (sheet) return { id: sheet, tab: 2 }
  const board = studioDemo && query.get('plan')
  if (board) return { id: board, tab: 3 }
}

export function currentPlanLink() {
  return planLink(location.hash.split('?')[1] ?? '')
}

export function clearPlanLink(canvas: string, id: string) {
  const link = currentPlanLink()
  if (link && (link.id === id || (studioDemo && link.tab === 3 && link.id === 'first'))) {
    location.replace(location.href.split('#')[0] + '#/creative/canvases/' + canvas)
  }
}
