export type ImageToolID = 'move' | 'transform' | 'crop' | 'hand' | 'zoom'

export type ImageShortcutAction =
  | 'tool:move'
  | 'tool:transform'
  | 'tool:crop'
  | 'tool:hand'
  | 'tool:zoom'
  | 'edit:undo'
  | 'edit:redo'
  | 'layer:new-dialog'
  | 'view:fit'
  | 'view:actual'
  | 'view:zoom-in'
  | 'view:zoom-out'
  | 'doc:close'
  | 'mode:commit'
  | 'mode:cancel'

export type ShortcutSpec = {
  action: ImageShortcutAction
  label: string
  psKey: string
  altKey?: string
  clickableEntry: string
}

/** Single source of truth for I1 desktop shortcuts + ordinary-tab reachable alternatives. */
export const IMAGE_SHORTCUTS: readonly ShortcutSpec[] = [
  { action: 'tool:move', label: '移动图层', psKey: 'V', clickableEntry: '左侧工具轨「移动」' },
  { action: 'tool:transform', label: '自由变换', psKey: '⌘T', altKey: 'Shift+T', clickableEntry: '左侧工具轨「自由变换」' },
  { action: 'tool:crop', label: '裁切 / 画布尺寸', psKey: 'C', clickableEntry: '左侧工具轨「裁切」' },
  { action: 'tool:hand', label: '抓手（临时按住空格）', psKey: 'H / Space', clickableEntry: '左侧工具轨「抓手」' },
  { action: 'tool:zoom', label: '缩放', psKey: 'Z', clickableEntry: '左侧工具轨「缩放」/ 底部缩放下拉' },
  { action: 'edit:undo', label: '撤销本人操作', psKey: '⌘Z', clickableEntry: '顶栏撤销按钮' },
  { action: 'edit:redo', label: '重做', psKey: '⇧⌘Z', clickableEntry: '顶栏重做按钮' },
  { action: 'layer:new-dialog', label: '新建图层（含中性色）', psKey: '⇧⌘N', altKey: 'Alt+点击 +', clickableEntry: '图层底栏 Alt+点击「+」' },
  { action: 'view:fit', label: '适应视口', psKey: '⌘0', altKey: 'Shift+1', clickableEntry: '底部缩放「适应」' },
  { action: 'view:actual', label: '100% 原始像素', psKey: '⌘1', altKey: 'Shift+0', clickableEntry: '底部缩放「100%」' },
  { action: 'view:zoom-in', label: '放大视图', psKey: '+', clickableEntry: '底部缩放选择' },
  { action: 'view:zoom-out', label: '缩小视图', psKey: '-', clickableEntry: '底部缩放选择' },
  { action: 'doc:close', label: '返回画布', psKey: '⇧W', clickableEntry: '顶栏「返回画布」' },
  { action: 'mode:commit', label: '确认变换/裁切', psKey: 'Enter', clickableEntry: '选项栏「确认」' },
  { action: 'mode:cancel', label: '取消变换/裁切', psKey: 'Esc', clickableEntry: '选项栏「取消」' },
]

export type KeyEventLike = {
  key: string
  metaKey: boolean
  ctrlKey: boolean
  shiftKey: boolean
  altKey: boolean
  isComposing?: boolean
}

export function resolveImageShortcut(
  e: KeyEventLike,
  options: { hasActiveModalMode: boolean },
): ImageShortcutAction | null {
  if (e.isComposing) return null
  const mod = e.metaKey || e.ctrlKey
  const lower = e.key.toLowerCase()

  if (options.hasActiveModalMode) {
    if (e.key === 'Enter' && !mod && !e.altKey) return 'mode:commit'
    if (e.key === 'Escape' && !mod && !e.altKey) return 'mode:cancel'
  }

  if (mod && !e.altKey) {
    if (lower === 'z') return e.shiftKey ? 'edit:redo' : 'edit:undo'
    if (lower === 't' && !e.shiftKey) return 'tool:transform'
    if (lower === 'n' && e.shiftKey) return 'layer:new-dialog'
    if (e.key === '0') return 'view:fit'
    if (e.key === '1') return 'view:actual'
    if (e.key === '=' || e.key === '+') return 'view:zoom-in'
    if (e.key === '-') return 'view:zoom-out'
    return null
  }

  if (!mod && !e.altKey && e.shiftKey) {
    if (lower === 't') return 'tool:transform'
    if (lower === 'w') return 'doc:close'
    if (e.key === '!' || e.key === '1') return 'view:fit'
    if (e.key === ')' || e.key === '0') return 'view:actual'
    return null
  }

  if (!mod && !e.altKey && !e.shiftKey) {
    if (lower === 'v') return 'tool:move'
    if (lower === 'c') return 'tool:crop'
    if (lower === 'h') return 'tool:hand'
    if (lower === 'z') return 'tool:zoom'
    if (e.key === '=' || e.key === '+') return 'view:zoom-in'
    if (e.key === '-') return 'view:zoom-out'
  }

  return null
}

export function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!target || typeof HTMLElement === 'undefined' || !(target instanceof HTMLElement)) {
    return false
  }
  return (
    target.isContentEditable ||
    Boolean(
      target.closest(
        'input,textarea,select,[role="textbox"],[role="dialog"],[role="menu"],[aria-modal="true"]',
      ),
    )
  )
}
