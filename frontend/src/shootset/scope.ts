import { createContext } from 'react'
import type { ResultProps } from '../creative-canvas/editor/documentExtension.ts'
import { currentAccount } from '../creative-canvas/editor/api.ts'
export const StudyConversation = createContext<string | undefined>(undefined)
export const scopeKey = (p: Pick<ResultProps, 'canvas' | 'conversation'>) =>
  ['shoot26', currentAccount(), p.canvas.id, p.conversation].join('.')
