import type { MessagePart } from './agentOutgoing.ts'

// A compact excerpt for sent messages only. The complete immutable message
// stays available on demand, including the exact references and user's text.
export function messagePreview(parts: MessagePart[]) {
  const paragraphs = parts
    .flatMap((p) => (p.kind === 'text' ? [p.text] : []))
    .join('')
    .trim()
  if (paragraphs.startsWith('我选择了以下搜索结果\n参考范围\n'))
    return '已选 ' + (paragraphs.match(/^图片 \d+ · /gm)?.length ?? 0) + ' 张参考，请撰写分镜脚本'
  if (paragraphs.startsWith('确认分镜方向，现在请执行白模试摆') && paragraphs.includes('｜'))
    return '已确认 ' + (paragraphs.match(/^\d{2}｜/gm)?.length ?? 0) + ' 镜脚本，请试摆白模'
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
