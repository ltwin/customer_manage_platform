import { isBrushTool, type BrushTool } from './brush.ts'

export type ImageToolID = 'rect' | 'ellipse' | 'lasso' | 'bucket' | 'gradient' | 'move' | 'transform' | 'crop' | 'hand' | 'zoom'
  | BrushTool | 'eyedropper'

export type ImageShortcutAction =
  | 'tool:marquee' | 'tool:next-marquee' | 'tool:lasso'
  | 'selection:all' | 'selection:none' | 'selection:invert'
  | 'tool:paint' | 'tool:next-paint' | 'paint:swap' | 'paint:reset' | 'paint:fill'
  | 'tool:brush' | 'tool:eraser' | 'tool:eyedropper' | 'tool:tone' | 'tool:next-tone'
  | 'brush:smaller' | 'brush:larger' | 'brush:softer' | 'brush:harder' | 'brush:percent'
  | 'tool:move'
  | 'tool:transform'
  | 'tool:crop'
  | 'tool:hand'
  | 'tool:zoom'
  | 'edit:undo'
  | 'edit:redo'
  | 'layer:nudge' | 'layer:opacity'
  | 'layer:new' | 'layer:new-dialog' | 'layer:clip' | 'layer:duplicate' | 'layer:merge' | 'layer:merge-visible'
  | 'layer:group' | 'layer:ungroup' | 'layer:up' | 'layer:down' | 'layer:top' | 'layer:bottom'
  | 'layer:previous' | 'layer:next' | 'layer:mask' | 'layer:image'
  | 'paint:invert' | 'paint:foreground' | 'paint:background'
  | 'view:fit'
  | 'view:actual'
  | 'view:zoom-in'
  | 'view:zoom-out'
  | 'doc:save' | 'doc:close'
  | 'mode:commit'
  | 'mode:cancel'

export type ShortcutSpec = {
  action: ImageShortcutAction
  label: string
  psKey: string
  altKey?: string
  clickableEntry: string
}

export const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)

export function shortcutLabel(label: string, apple = mac) {
  return apple ? label.replaceAll('Ctrl', '⌘').replaceAll('Alt', 'Option').replaceAll('Backspace', 'Delete') : label
}

/** Desktop bindings and alternatives available in ordinary browser tabs. */
export const IMAGE_SHORTCUTS: readonly ShortcutSpec[] = [
  { action: 'tool:marquee', label: '矩形 / 椭圆选框', psKey: 'M / Shift+M', clickableEntry: '工具轨选框组' },
  { action: 'tool:lasso', label: '自由套索', psKey: 'L', clickableEntry: '工具轨套索' },
  { action: 'selection:all', label: '全选 / 取消选区 / 反选', psKey: 'Ctrl+A / Ctrl+D / Ctrl+Shift+I', clickableEntry: '选区选项栏' },
  { action: 'tool:paint', label: '油漆桶 / 渐变', psKey: 'G / Shift+G', clickableEntry: '工具轨填色组' },
  { action: 'tool:brush', label: '画笔 / 直线', psKey: 'B / Shift+点击', clickableEntry: '工具轨画笔' },
  { action: 'tool:eraser', label: '橡皮擦', psKey: 'E', clickableEntry: '工具轨橡皮擦' },
  { action: 'tool:eyedropper', label: '吸管 / 取背景色', psKey: 'I / Alt+点击', clickableEntry: '吸管选项栏' },
  { action: 'tool:tone', label: '减淡 / 加深', psKey: 'O / Shift+O', clickableEntry: '工具轨明暗组' },
  { action: 'brush:smaller', label: '缩小 / 放大笔尖', psKey: '[ / ]', clickableEntry: '笔尖设置 · 大小' },
  { action: 'brush:softer', label: '变软 / 变硬', psKey: 'Shift+[ / Shift+]', clickableEntry: '笔尖设置 · 硬度' },
  { action: 'brush:percent', label: '不透明度 / 曝光度', psKey: '0–9，连按两位数', clickableEntry: '工具选项栏' },
  { action: 'paint:fill', label: '填充', psKey: 'Shift+F5', clickableEntry: '填充按钮' },
  { action: 'tool:move', label: '移动图层', psKey: 'V', clickableEntry: '左侧工具轨「移动」' },
  { action: 'tool:transform', label: '自由变换', psKey: 'Ctrl+T', altKey: 'Shift+T', clickableEntry: '左侧工具轨「自由变换」' },
  { action: 'tool:crop', label: '裁切 / 画布尺寸', psKey: 'C', clickableEntry: '左侧工具轨「裁切」' },
  { action: 'tool:hand', label: '抓手（临时按住空格）', psKey: 'H / Space', clickableEntry: '左侧工具轨「抓手」' },
  { action: 'tool:zoom', label: '缩放', psKey: 'Z', clickableEntry: '左侧工具轨「缩放」/ 底部缩放下拉' },
  { action: 'edit:undo', label: '撤销本人操作', psKey: 'Ctrl+Z', clickableEntry: '顶栏撤销按钮' },
  { action: 'edit:redo', label: '重做', psKey: 'Ctrl+Shift+Z', clickableEntry: '顶栏重做按钮' },
  { action: 'layer:nudge', label: '移动图层或选区', psKey: '方向键 / Shift+方向键', clickableEntry: '微移 1 / 10 像素' },
  { action: 'layer:opacity', label: '图层不透明度', psKey: '0–9', clickableEntry: '移动工具下连按两位数' },
  { action: 'layer:new', label: '新建透明图层', psKey: 'Ctrl+N', altKey: 'N', clickableEntry: '图层底栏「+」' },
  { action: 'layer:new-dialog', label: '新建图层并设置参数', psKey: 'Ctrl+Shift+N', altKey: 'Shift+N', clickableEntry: 'Alt+点击「+」' },
  { action: 'layer:clip', label: '创建 / 释放剪贴蒙版', psKey: 'Ctrl+Alt+G', altKey: 'Shift+K', clickableEntry: 'Alt+点击两层分界线' },
  { action: 'paint:invert', label: '反相图像或蒙版', psKey: 'Ctrl+I', altKey: 'Shift+I', clickableEntry: '图层菜单「反相」' },
  { action: 'layer:duplicate', label: '拷贝选区或图层', psKey: 'Ctrl+J', altKey: 'Shift+J', clickableEntry: '图层右键菜单「复制图层」' },
  { action: 'layer:merge-visible', label: '合并可见图层', psKey: 'Ctrl+Shift+E', clickableEntry: '图层操作「合并可见图层」' },
  { action: 'layer:merge', label: '向下合并 / 合并所选', psKey: 'Ctrl+E', altKey: 'Shift+E', clickableEntry: '图层右键菜单「合并」' },
  { action: 'layer:group', label: '编组 / 取消编组', psKey: 'Ctrl+G / Ctrl+Shift+G', clickableEntry: '图层菜单「编组」' },
  { action: 'layer:up', label: '下移 / 上移一层', psKey: 'Ctrl+[ / Ctrl+]', clickableEntry: '拖到两层之间' },
  { action: 'layer:top', label: '置底 / 置顶', psKey: 'Ctrl+Shift+[ / Ctrl+Shift+]', clickableEntry: '拖到栈底或栈顶' },
  { action: 'layer:next', label: '选下层 / 选上层', psKey: 'Alt+[ / Alt+]', clickableEntry: '点击图层' },
  { action: 'layer:mask', label: '编辑图像 / 蒙版', psKey: 'Ctrl+2 / Ctrl+\\', altKey: 'Shift+2 / Shift+\\', clickableEntry: '点击对应缩略图' },
  { action: 'paint:swap', label: '交换 / 重置前背景色', psKey: 'X / D', clickableEntry: '填色选项栏' },
  { action: 'paint:foreground', label: '前景色 / 背景色填充', psKey: 'Alt+Backspace / Ctrl+Backspace', clickableEntry: '填充按钮' },
  { action: 'view:fit', label: '适应视口', psKey: 'Ctrl+0', altKey: 'Shift+1', clickableEntry: '底部缩放「适应」' },
  { action: 'view:actual', label: '100% 原始像素', psKey: 'Ctrl+1', altKey: 'Shift+0', clickableEntry: '底部缩放「100%」' },
  { action: 'view:zoom-in', label: '放大视图', psKey: '+', clickableEntry: '底部缩放选择' },
  { action: 'view:zoom-out', label: '缩小视图', psKey: '-', clickableEntry: '底部缩放选择' },
  { action: 'doc:save', label: '立即同步', psKey: 'Ctrl+S', clickableEntry: '顶栏「已存本机」' },
  { action: 'doc:close', label: '返回画布', psKey: 'Shift+W', clickableEntry: '顶栏「返回画布」' },
  { action: 'mode:commit', label: '确认变换/裁切', psKey: 'Enter', clickableEntry: '选项栏「确认」' },
  { action: 'mode:cancel', label: '取消变换/裁切', psKey: 'Esc', clickableEntry: '选项栏「取消」' },
]

export type KeyEventLike = {
  key: string
  code?: string
  getModifierState?: (key: string) => boolean
  metaKey: boolean
  ctrlKey: boolean
  shiftKey: boolean
  altKey: boolean
  isComposing?: boolean
}

export function resolveImageShortcut(
  e: KeyEventLike,
  options: { hasActiveModalMode: boolean; tool?: ImageToolID },
): ImageShortcutAction | null {
  if (e.isComposing || (e.metaKey && e.ctrlKey) || e.getModifierState?.('AltGraph')) return null
  const mod = e.metaKey || e.ctrlKey
  const lower = e.key.toLowerCase()

  if (options.hasActiveModalMode) {
    if (e.key === 'Enter' && !mod && !e.altKey) return 'mode:commit'
    if (e.key === 'Escape' && !mod && !e.altKey) return 'mode:cancel'
  }

  if (!options.hasActiveModalMode) {
    if (!mod && !e.altKey) {
      if (/^Arrow(Left|Right|Up|Down)$/.test(e.key)) return 'layer:nudge'
      if (!e.shiftKey && /^[0-9]$/.test(e.key)) return isBrushTool(options.tool) ? 'brush:percent' : 'layer:opacity'
    }
    // Option on macOS may produce ©, “ or ” instead of the physical key.
    const left = e.code === 'BracketLeft' || e.key === '[' || e.key === '{'
    const right = e.code === 'BracketRight' || e.key === ']' || e.key === '}'
    if (!mod && !e.altKey && isBrushTool(options.tool)) {
      if (left) return e.shiftKey ? 'brush:softer' : 'brush:smaller'
      if (right) return e.shiftKey ? 'brush:harder' : 'brush:larger'
    }
    if (mod && e.altKey) {
      if (!e.shiftKey && (e.code === 'KeyG' || lower === 'g')) return 'layer:clip'
      if (e.shiftKey && (e.code === 'KeyN' || lower === 'n')) return 'layer:new'
      return null
    }
    if (e.altKey && !e.shiftKey) {
      if (left || right) return left ? 'layer:previous' : 'layer:next'
      if (e.key === 'Backspace') return 'paint:foreground'
    }
    // Ctrl/Command+2 switches browser tabs. Shift reaches the same targets
    // without a reserved modifier, including layouts that emit @, | or ¥.
    if (!e.altKey && mod !== e.shiftKey) {
      if (e.code === 'Digit2' || e.key === '2' || (e.shiftKey && e.key === '@')) return 'layer:image'
      if (e.code === 'Backslash' || e.key === '\\' || (e.shiftKey && e.key === '|')) return 'layer:mask'
    }
    if (!e.altKey && mod) {
      if (left || right) {
        if (e.shiftKey) return left ? 'layer:bottom' : 'layer:top'
        return left ? 'layer:down' : 'layer:up'
      }
      if (lower === 'e' && e.shiftKey) return 'layer:merge-visible'
      if (lower === 'g') return e.shiftKey ? 'layer:ungroup' : 'layer:group'
      if (!e.shiftKey && e.key === 'Backspace') return 'paint:background'
    }
    if (!e.altKey) {
      if (lower === 'n') return e.shiftKey ? 'layer:new-dialog' : 'layer:new'
      if ((mod && !e.shiftKey) || (!mod && e.shiftKey)) {
        if (lower === 'i') return 'paint:invert'
        if (lower === 'j') return 'layer:duplicate'
        if (lower === 'e') return 'layer:merge'
      }
      if (!mod && lower === 'k' && e.shiftKey) return 'layer:clip'
    }
  }
  if (!options.hasActiveModalMode && !e.altKey) {
    if (mod) {
      if (lower === 'a' && !e.shiftKey) return 'selection:all'
      if (lower === 'd' && !e.shiftKey) return 'selection:none'
      if (lower === 'i' && e.shiftKey) return 'selection:invert'
    } else {
      if (lower === 'm') return e.shiftKey ? 'tool:next-marquee' : 'tool:marquee'
      if (lower === 'l' && !e.shiftKey) return 'tool:lasso'
      if (lower === 'g') return e.shiftKey ? 'tool:next-paint' : 'tool:paint'
      if (lower === 'b' && !e.shiftKey) return 'tool:brush'
      if (lower === 'e' && !e.shiftKey) return 'tool:eraser'
      if (lower === 'i' && !e.shiftKey) return 'tool:eyedropper'
      if (lower === 'o') return e.shiftKey ? 'tool:next-tone' : 'tool:tone'
      if (lower === 'x' && !e.shiftKey) return 'paint:swap'
      if (lower === 'd' && !e.shiftKey) return 'paint:reset'
      if (lower === 'f5' && e.shiftKey) return 'paint:fill'
    }
  }

  if (mod && !e.altKey) {
    if (lower === 's' && !e.shiftKey) return 'doc:save'
    if (lower === 'z') return e.shiftKey ? 'edit:redo' : 'edit:undo'
    if (lower === 't' && !e.shiftKey) return 'tool:transform'
    if (e.key === '0') return 'view:fit'
    if (e.key === '1') return 'view:actual'
    if (e.key === '=' || e.key === '+') return 'view:zoom-in'
    if (e.key === '-') return 'view:zoom-out'
    return null
  }

  if (!mod && !e.altKey && e.shiftKey) {
    if (e.key === '+') return 'view:zoom-in'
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
        'input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=color]),textarea,select,[role="textbox"],[role="dialog"],[role="menu"],[aria-modal="true"]',
      ),
    )
  )
}
