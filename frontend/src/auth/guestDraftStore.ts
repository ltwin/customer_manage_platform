let draft = ''
let postAuthTarget: string | null = null

export function peekGuestDraft() { return draft }
export function setGuestDraft(text: string) { draft = text }
export function clearGuestDraft() { draft = '' }
export function setPostAuthTarget(target: string | null) { postAuthTarget = target }
export function peekPostAuthTarget() { return postAuthTarget }
export function takePostAuthTarget() {
  const target = postAuthTarget
  postAuthTarget = null
  return target
}
