import type { LinkMode, PassReceipt } from './passGraph.ts'
import type { LightChannel, LightTarget } from './lightGroups.ts'
import type { ImageLayer } from '../../creative-image/api.ts'

export type OutputMode = 'all' | 'shadows' | 'lights'
export type PreviousPass = {
  id: string
  name: string
  objectId?: string
  channelId?: string
  grouped?: boolean
  members?: string[]
  key: string
  shadow: boolean
  // A suppressed empty pass can recover on a normal refresh. Artist-hidden
  // layers (including those behind a hidden parent/base) require explicit scope.
  hidden?: 'layer' | 'group' | 'clip'
  autoHidden?: boolean
  mode?: LinkMode
  receipt?: PassReceipt
  protection?: string
  pending?: string[]
  issue?: string
  edited: boolean
  locked: boolean
}

// Placements can be renumbered by inserting unrelated layers. Compare the
// pixels, matte and compositing parameters, not names or stack indices.
export function layerAppearance(l: ImageLayer) {
  return JSON.stringify([
    l.offset_x,
    l.offset_y,
    l.pixel_bounds?.x,
    l.pixel_bounds?.y,
    l.pixel_bounds?.width,
    l.pixel_bounds?.height,
    l.opacity,
    l.fill_opacity,
    l.blend_mode,
    l.mask ?? null,
    l.parent_id ?? null,
  ])
}
export const isIndirect = (key: string) => key.startsWith('indirect:') || key.startsWith('reflection:')
export const isLightPass = (key: string) => key.startsWith('illumination:') || isIndirect(key)
export function planDelivery(
  previous: PreviousPass[],
  output: OutputMode,
  channels: LightChannel[],
  target?: LightTarget,
) {
  const selected = target && channels.find((ch) => ch.id === target.channelId)
  const result = { replace: [] as PreviousPass[], issue: '', edited: [] as PreviousPass[] }
  if (target && (!selected || output !== 'lights'))
    return { ...result, issue: '请重新指定要回传的灯光或灯组' }
  for (const p of previous) {
    if (p.hidden) continue
    if (output === 'shadows' && !p.shadow) continue
    if (output === 'lights' && (!isLightPass(p.key) || (target && isIndirect(p.key)))) continue
    if (target && selected) {
      if (target.objectId && p.objectId !== target.objectId) continue
      if (!p.channelId) {
        result.issue = '旧补光已合并。请先按灯或灯组回传全部补光，避免重复叠光。'
        continue
      }
      const old = p.members ?? [p.channelId]
      const touches = old.some((id) => selected.lights.includes(id))
      if (p.channelId !== target.channelId) {
        if (touches) result.issue = '旧层包含本次选择的灯。请按当前分组重新回传全部补光。'
        continue
      }
      if (
        old.length !== selected.lights.length ||
        !touches ||
        old.some((id) => !selected.lights.includes(id))
      ) {
        result.issue = '灯组成员已改变，请重新回传全部补光。'
        continue
      }
    }
    if (p.mode === 'frozen') result.issue = '「' + p.name + '」已冻结。请恢复联动或缩小范围。'
    if (p.locked) result.issue = '「' + p.name + '」已锁定，请先解锁或缩小更新范围。'
    if (p.edited) result.edited.push(p)
    result.replace.push(p)
  }
  return result
}
