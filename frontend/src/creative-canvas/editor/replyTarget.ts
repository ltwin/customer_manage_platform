import { createContext } from 'react'
import type { SceneRefDraft } from './promptReferences.ts'

export type ReplyTarget = {
  note?: string
  key: string
  run: string
  title: string
  context: string
  scene: SceneRefDraft
}
export const TargetReply = createContext<((target: ReplyTarget) => void) | undefined>(undefined)

export type ReplyProps = {
  run: string
  conversation: string
  draft: string
  fill: (text: string) => void
  target?: ReplyTarget
  clear: () => void
}
export function suggestedText(result: unknown): string[] {
  if (!result || typeof result !== 'object' || !('items' in result) || !Array.isArray(result.items)) return []
  const items: string[] = []
  for (const raw of result.items) {
    if (typeof raw !== 'string') continue
    const text = raw.trim()
    if (
      !text ||
      [...text].length > 36 ||
      items.includes(text) ||
      /^(?:\/)|@\[|:\/\/|[<>\p{Cc}\p{Cf}]/u.test(text)
    )
      continue
    items.push(text)
    if (items.length === 3) break
  }
  return items
}
export const withReply = (draft: string, choice: string) => {
  if (!draft.trim()) return choice
  if (draft.trimEnd().endsWith(choice)) return draft
  return draft + (/\s$/.test(draft) ? '' : '\n') + choice
}
