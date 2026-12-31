import { handleKey, lookup, type Action, type Context, type KeyEventLike } from './keymap.ts'
import type { SceneObject } from '../api.ts'
import type { Selection } from './selection.ts'
import type { ViewportHandle } from '../Viewport.tsx'
import type { MenuItem } from '../panels/ContextMenu.tsx'

// The scene editor owns writes. Only interaction with the live camera, surface
// and the photographer's local shot tools depends on the workspace.
export type ScreenPoint = { x: number; y: number }
export type CommandView = Pick<
  ViewportHandle,
  'groundPoint' | 'viewPose' | 'centrePoint' | 'pointer' | 'snapAt'
> & {
  duplicate: (copies: SceneObject[], roots: string[], commit: (objects: SceneObject[]) => void) => boolean
  select: (selection: Selection) => void
  focus: () => void
  notify: (message: string) => void
  transform: (action: 'grab' | 'rotate' | 'scale') => void
  shelf: (tab: 'sets' | 'items' | 'materials' | 'modifiers') => void
  shot: (copy: boolean) => void
  pose: (id: string, bone: string) => void
  prop: (id: string) => void
  home: () => void
  frame: () => void
  extras: (id?: string) => MenuItem[]
}
export type SceneCommands = {
  view: { current: CommandView | null }
  run: (action: Action) => void
  context: (id: string | undefined, at: ScreenPoint, hits: string[], pose: boolean) => void
  busy: boolean
}

// In the studio object edits are shared. Navigation and pose controls stay
// with the active tool. Never fall through from a pose/preview to idle keys.
export function dispatchSceneKey(
  e: KeyEventLike,
  context: Context,
  mac: boolean,
  run: (action: Action) => void,
  studio = false,
) {
  if (studio) {
    if (context !== 'idle') return false
    const b = lookup(e, context, mac)
    if (
      !b ||
      (b.group !== '编辑' && b.action !== 'select-invert' && b.action !== 'select-parent') ||
      ['grab', 'rotate', 'scale'].includes(b.action)
    )
      return false
  }
  return handleKey(e, context, mac, run)
}

export function contextSelection(selection: Selection, id: string): Selection {
  return { selected: selection.selected.includes(id) ? selection.selected : [id], active: id }
}

export function commands(items: MenuItem[]): Extract<MenuItem, { label: string }>[] {
  return items.filter((i): i is Extract<MenuItem, { label: string }> => typeof i !== 'string' && 'label' in i && (!i.disabled || !!i.hint))
}
