import type { MessagePart } from './agentOutgoing.ts'

// A compact excerpt for sent messages only. The complete immutable message
// stays available on demand, including the exact references and user's text.
export function messagePreview(parts: MessagePart[]) {
  const paragraphs = parts
    .flatMap((p) => (p.kind === 'text' ? [p.text] : []))
    .join('')
    .trim()
  const refs = /\b(?:ccrv|ccrn|cccv|cwnode|cwdoc|sobj|smk|ccst)_[\w-]{8,}/gu
  if (paragraphs.length < 148 && !paragraphs.match(refs)) return
  const lines = paragraphs
    .split(/\n+/)
    .map((s) => s.trim())
    .filter(Boolean)
  const chosen =
    lines.find((s) => s.length > 8 && !s.match(refs)) ?? lines.find((s) => !s.match(refs)) ?? lines[0] ?? ''
  const subject = parts.find((p) => p.kind === 'chip' && p.scene)
  const first = (subject && lines.length > 1 ? (lines.at(-1) ?? chosen) : chosen).replace(refs, '…')
  return (first.length > 88 ? first.slice(0, 85) + '…' : first) || '已发送的委托'
}
