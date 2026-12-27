import type { ResultProps } from '../creative-canvas/editor/documentExtension.ts'
import { currentAccount } from '../creative-canvas/editor/api.ts'
export const scopeKey = (p: Pick<ResultProps, 'canvas' | 'conversation'>) =>
  ['shoot26', currentAccount(), p.canvas.id, p.conversation].join('.')
