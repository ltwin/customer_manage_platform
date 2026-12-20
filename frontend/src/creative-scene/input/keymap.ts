// The editor's keymap: Blender 2.80+ defaults (left-click select). This table
// is the only source for the dispatcher, the status bar, menu shortcut labels
// and the shortcut sheet, so what is shown always matches what happens.

export type Context = 'idle' | 'modal' | 'boxselect' | 'menu' | 'preview' | 'faceedit' | 'pose'

export type Action =
  | 'add-menu'
  | 'grab'
  | 'rotate'
  | 'scale'
  | 'duplicate'
  | 'delete-confirm'
  | 'delete'
  | 'hide'
  | 'hide-unselected'
  | 'reveal'
  | 'clear-location'
  | 'clear-rotation'
  | 'clear-scale'
  | 'rename'
  | 'group'
  | 'ungroup'
  | 'parent'
  | 'clear-parent'
  | 'merge-models'
  | 'select-parent'
  | 'select-all'
  | 'deselect-all'
  | 'select-invert'
  | 'toggle-tool'
  | 'toggle-toolbar'
  | 'toggle-sidebar'
  | 'toggle-npanel'
  | 'toggle-assets'
  | 'view-front'
  | 'view-back'
  | 'view-right'
  | 'view-left'
  | 'view-top'
  | 'view-bottom'
  | 'view-ortho'
  | 'camera-view'
  | 'camera-to-view'
  | 'frame-selected'
  | 'frame-all'
  | 'view-menu'
  | 'display-menu'
  | 'toggle-wireframe'
  | 'undo'
  | 'redo'
  | 'save'
  | 'shortcuts'
  | 'escape'
  | 'axis-x'
  | 'axis-y'
  | 'axis-z'
  | 'plane-x'
  | 'plane-y'
  | 'plane-z'
  | 'confirm'
  | 'cancel'
  | 'mode-wheel'
  | 'face-transform'
  | 'select-linked-pick'
  | 'select-linked'
  | 'select-more'
  | 'select-less'
  | 'insert-keyframe'
  | 'delete-keyframe'
  | 'toggle-playback'
  | 'prev-frame'
  | 'next-frame'
  | 'pose-copy'
  | 'pose-paste'
  | 'pose-paste-mirror'

export type Group = '导航' | '选择' | '变换' | '编辑' | '面编辑' | '姿态模式' | '姿态架' | '时间线' | '视图' | '通用'

/** Modifiers must match exactly; an omitted one must not be held. */
export type Mods = { mod?: boolean; shift?: boolean; alt?: boolean }

export type Binding = {
  codes: string[]
  mods?: Mods
  contexts: Context[]
  action: Action
  label: string
  group: Group
}

/** Pointer gestures shown on the sheet and status bar; not dispatched here. */
export type Gesture = { keys: string; label: string; group: Group }

const idle: Context[] = ['idle']
// Face edit and pose mode look around, undo and open panels as object mode does.
const viewing: Context[] = ['idle', 'preview', 'faceedit', 'pose']
const modes: Context[] = ['idle', 'faceedit', 'pose']
const faceEdit: Context[] = ['faceedit']
const pose: Context[] = ['pose']
const modal: Context[] = ['modal']

export const bindings: readonly Binding[] = [
  { codes: ['KeyA'], mods: { shift: true }, contexts: idle, action: 'add-menu', label: '添加', group: '编辑' },
  { codes: ['KeyG'], contexts: idle, action: 'grab', label: '移动', group: '变换' },
  { codes: ['KeyR'], contexts: idle, action: 'rotate', label: '旋转', group: '变换' },
  { codes: ['KeyS'], contexts: idle, action: 'scale', label: '缩放', group: '变换' },
  { codes: ['KeyD'], mods: { shift: true }, contexts: idle, action: 'duplicate', label: '复制', group: '编辑' },
  { codes: ['KeyX'], contexts: idle, action: 'delete-confirm', label: '删除', group: '编辑' },
  { codes: ['Delete'], contexts: idle, action: 'delete', label: '直接删除', group: '编辑' },
  { codes: ['KeyH'], contexts: idle, action: 'hide', label: '隐藏', group: '编辑' },
  { codes: ['KeyH'], mods: { shift: true }, contexts: idle, action: 'hide-unselected', label: '隐藏未选', group: '编辑' },
  { codes: ['KeyH'], mods: { alt: true }, contexts: idle, action: 'reveal', label: '全部显示', group: '编辑' },
  { codes: ['KeyG'], mods: { alt: true }, contexts: idle, action: 'clear-location', label: '清除位置', group: '变换' },
  { codes: ['KeyR'], mods: { alt: true }, contexts: idle, action: 'clear-rotation', label: '清除旋转', group: '变换' },
  { codes: ['KeyS'], mods: { alt: true }, contexts: idle, action: 'clear-scale', label: '清除缩放', group: '变换' },
  { codes: ['F2'], contexts: idle, action: 'rename', label: '重命名', group: '编辑' },
  { codes: ['KeyG'], mods: { mod: true }, contexts: idle, action: 'group', label: '编组', group: '编辑' },
  { codes: ['KeyG'], mods: { mod: true, alt: true }, contexts: idle, action: 'ungroup', label: '取消编组', group: '编辑' },
  { codes: ['KeyP'], mods: { mod: true }, contexts: idle, action: 'parent', label: '设置父级（挂到活动物件下）', group: '编辑' },
  { codes: ['KeyP'], mods: { alt: true }, contexts: idle, action: 'clear-parent', label: '清除父级', group: '编辑' },
  { codes: ['KeyJ'], mods: { mod: true }, contexts: idle, action: 'merge-models', label: '合并模型', group: '编辑' },
  { codes: ['BracketLeft'], contexts: idle, action: 'select-parent', label: '选中父级', group: '选择' },
  { codes: ['KeyA'], contexts: modes, action: 'select-all', label: '全选', group: '选择' },
  { codes: ['KeyA'], mods: { alt: true }, contexts: modes, action: 'deselect-all', label: '取消全选', group: '选择' },
  { codes: ['KeyI'], mods: { mod: true }, contexts: modes, action: 'select-invert', label: '反选', group: '选择' },
  { codes: ['KeyW'], contexts: idle, action: 'toggle-tool', label: '切换框选 / 调整', group: '选择' },
  { codes: ['KeyT'], contexts: viewing, action: 'toggle-toolbar', label: '工具栏', group: '视图' },
  { codes: ['KeyN'], contexts: viewing, action: 'toggle-npanel', label: '精调浮条', group: '视图' },
  { codes: ['F1'], mods: { shift: true }, contexts: viewing, action: 'toggle-assets', label: '资产面板', group: '视图' },
  { codes: ['Digit1', 'Numpad1'], contexts: viewing, action: 'view-front', label: '前视', group: '视图' },
  { codes: ['Digit1', 'Numpad1'], mods: { mod: true }, contexts: viewing, action: 'view-back', label: '后视', group: '视图' },
  { codes: ['Digit3', 'Numpad3'], contexts: viewing, action: 'view-right', label: '右视', group: '视图' },
  { codes: ['Digit3', 'Numpad3'], mods: { mod: true }, contexts: viewing, action: 'view-left', label: '左视', group: '视图' },
  { codes: ['Digit7', 'Numpad7'], contexts: viewing, action: 'view-top', label: '顶视', group: '视图' },
  { codes: ['Digit7', 'Numpad7'], mods: { mod: true }, contexts: viewing, action: 'view-bottom', label: '底视', group: '视图' },
  { codes: ['Digit5', 'Numpad5'], contexts: viewing, action: 'view-ortho', label: '正交 / 透视', group: '视图' },
  { codes: ['Digit0', 'Numpad0'], contexts: viewing, action: 'camera-view', label: '相机视图', group: '视图' },
  { codes: ['Digit0', 'Numpad0'], mods: { mod: true, alt: true }, contexts: idle, action: 'camera-to-view', label: '摄像机对齐当前视角', group: '视图' },
  { codes: ['Period', 'NumpadDecimal'], contexts: viewing, action: 'frame-selected', label: '聚焦选中', group: '视图' },
  { codes: ['Home'], contexts: viewing, action: 'frame-all', label: '显示全部', group: '视图' },
  { codes: ['Backquote'], contexts: viewing, action: 'view-menu', label: '视图菜单', group: '视图' },
  { codes: ['KeyZ'], contexts: viewing, action: 'display-menu', label: '显示模式', group: '视图' },
  { codes: ['KeyZ'], mods: { shift: true }, contexts: viewing, action: 'toggle-wireframe', label: '切换线框', group: '视图' },
  { codes: ['KeyZ'], mods: { mod: true }, contexts: modes, action: 'undo', label: '撤销', group: '通用' },
  { codes: ['KeyZ'], mods: { mod: true, shift: true }, contexts: modes, action: 'redo', label: '重做', group: '通用' },
  { codes: ['KeyS'], mods: { mod: true }, contexts: ['idle', 'modal', 'boxselect', 'menu', 'preview', 'faceedit', 'pose'], action: 'save', label: '保存（自动）', group: '通用' },
  { codes: ['Slash'], mods: { shift: true }, contexts: viewing, action: 'shortcuts', label: '快捷键速查', group: '通用' },
  { codes: ['Escape'], contexts: ['idle', 'boxselect', 'menu', 'preview', 'faceedit', 'pose'], action: 'escape', label: '取消 / 退出', group: '通用' },
  // Blender's pie: held, point and let go; tapped, it stays lit for a click.
  { codes: ['Tab'], contexts: modes, action: 'mode-wheel', label: '模式轮盘：按住指向松开，或轻按后点选（物体 / 编辑 / 姿态 / 代理）', group: '通用' },
  // Faces are given materials here, never moved: shape is the model code's (AI 原生，不做网格编辑).
  { codes: ['KeyG', 'KeyR', 'KeyS'], contexts: faceEdit, action: 'face-transform', label: 'G / R / S 不移动面：形状由模型代码决定', group: '面编辑' },
  // Bones turn (R); G is the hands', feet's and hips' (IK, 骨盆位移); S says bones do not scale.
  { codes: ['KeyR'], contexts: pose, action: 'rotate', label: '旋转选中的骨骼', group: '姿态模式' },
  { codes: ['KeyG'], contexts: pose, action: 'grab', label: '拖动手、脚（IK）或骨盆', group: '姿态模式' },
  { codes: ['KeyS'], contexts: pose, action: 'scale', label: 'S 不缩放骨骼', group: '姿态模式' },
  { codes: ['KeyR'], mods: { alt: true }, contexts: pose, action: 'clear-rotation', label: '选中骨骼的旋转清回静止', group: '姿态模式' },
  { codes: ['KeyG'], mods: { alt: true }, contexts: pose, action: 'clear-location', label: '清除骨盆位移', group: '姿态模式' },
  { codes: ['KeyC'], mods: { mod: true }, contexts: pose, action: 'pose-copy', label: '复制选中骨骼的姿态', group: '姿态模式' },
  { codes: ['KeyV'], mods: { mod: true }, contexts: pose, action: 'pose-paste', label: '粘贴姿态到选中的骨骼', group: '姿态模式' },
  { codes: ['KeyV'], mods: { mod: true, shift: true }, contexts: pose, action: 'pose-paste-mirror', label: '镜像粘贴到对侧（人形）', group: '姿态模式' },
  { codes: ['KeyI'], contexts: pose, action: 'insert-keyframe', label: '给选中骨骼插入关键帧', group: '姿态模式' },
  { codes: ['KeyI'], mods: { alt: true }, contexts: pose, action: 'delete-keyframe', label: '删除选中骨骼在当前帧的关键帧', group: '姿态模式' },
  { codes: ['KeyL'], contexts: faceEdit, action: 'select-linked-pick', label: '加选指针下相连的部分', group: '面编辑' },
  { codes: ['KeyL'], mods: { mod: true }, contexts: faceEdit, action: 'select-linked', label: '选择相连（选区所在的整个部分）', group: '面编辑' },
  { codes: ['NumpadAdd'], mods: { mod: true }, contexts: faceEdit, action: 'select-more', label: '扩展选区（相邻面片）', group: '面编辑' },
  { codes: ['NumpadSubtract'], mods: { mod: true }, contexts: faceEdit, action: 'select-less', label: '缩减选区（边缘面片）', group: '面编辑' },
  { codes: ['KeyI'], contexts: idle, action: 'insert-keyframe', label: '插入关键帧（选中物件在当前帧）', group: '时间线' },
  { codes: ['KeyI'], mods: { alt: true }, contexts: idle, action: 'delete-keyframe', label: '删除当前帧的关键帧', group: '时间线' },
  { codes: ['Space'], contexts: modes, action: 'toggle-playback', label: '播放 / 暂停', group: '时间线' },
  { codes: ['ArrowLeft'], contexts: modes, action: 'prev-frame', label: '上一帧', group: '时间线' },
  { codes: ['ArrowRight'], contexts: modes, action: 'next-frame', label: '下一帧', group: '时间线' },
  { codes: ['KeyX'], contexts: modal, action: 'axis-x', label: '锁定 X 轴', group: '变换' },
  { codes: ['KeyY'], contexts: modal, action: 'axis-y', label: '锁定 Y 轴', group: '变换' },
  { codes: ['KeyZ'], contexts: modal, action: 'axis-z', label: '锁定 Z 轴', group: '变换' },
  { codes: ['KeyX'], mods: { shift: true }, contexts: modal, action: 'plane-x', label: '排除 X 轴', group: '变换' },
  { codes: ['KeyY'], mods: { shift: true }, contexts: modal, action: 'plane-y', label: '排除 Y 轴', group: '变换' },
  { codes: ['KeyZ'], mods: { shift: true }, contexts: modal, action: 'plane-z', label: '排除 Z 轴', group: '变换' },
  { codes: ['KeyG'], contexts: modal, action: 'grab', label: '改为移动', group: '变换' },
  { codes: ['KeyR'], contexts: modal, action: 'rotate', label: '改为旋转', group: '变换' },
  { codes: ['KeyS'], contexts: modal, action: 'scale', label: '改为缩放', group: '变换' },
  { codes: ['Enter', 'NumpadEnter', 'Space'], contexts: modal, action: 'confirm', label: '确认', group: '变换' },
  { codes: ['Escape'], contexts: modal, action: 'cancel', label: '取消', group: '变换' },
]

export const gestures: readonly Gesture[] = [
  { keys: '中键拖动', label: '环绕视角', group: '导航' },
  { keys: 'Shift + 中键拖动', label: '平移视角', group: '导航' },
  { keys: 'Ctrl + 中键拖动 / 滚轮', label: '推拉视角', group: '导航' },
  { keys: 'Alt + 左键拖动', label: '环绕（没有中键时）', group: '导航' },
  { keys: '触控板双指滑动', label: '环绕（触控板模式）', group: '导航' },
  { keys: '触控板捏合', label: '推拉', group: '导航' },
  { keys: '左键单击', label: '选中', group: '选择' },
  { keys: 'Shift + 单击', label: '加选 / 设为活动 / 取消', group: '选择' },
  { keys: '左键拖动', label: '框选（Shift 加选，Ctrl 减选）', group: '选择' },
  { keys: '变换中按 Ctrl', label: '吸附（1 m / 5° / 0.1）', group: '变换' },
  { keys: '变换中按 Shift', label: '精细调整', group: '变换' },
  { keys: '变换中输入数字', label: '精确数值，Tab 换轴', group: '变换' },
  { keys: '右键', label: '菜单；变换中为取消', group: '编辑' },
  { keys: '左键单击', label: '选中一块平面（面片）', group: '面编辑' },
  { keys: 'Shift + 单击', label: '加选 / 取消面片', group: '面编辑' },
  { keys: '左键单击', label: '选中骨骼（12 px 以内最近的一根）', group: '姿态模式' },
  { keys: 'Shift + 单击', label: '加选 / 设为活动 / 取消骨骼', group: '姿态模式' },
  { keys: '姿态卡片单击 / 方向键', label: '在姿态架中预览姿态并用混合条调节强度', group: '姿态架' },
  { keys: '姿态卡片双击', label: '直接套用 100% 姿态（Alt 镜像）', group: '姿态架' },
  { keys: 'Tab / E', label: '预览中对比原姿态 / 切换外推范围（-200%…200%）', group: '姿态架' },
  { keys: 'Enter', label: '应用当前混合预览', group: '姿态架' },
  { keys: 'Esc / 点击空白处', label: '退出姿态预览并恢复原姿态', group: '姿态架' },
  { keys: '物体或面编辑中拖动卡片', label: '放到视口或大纲角色上，Alt 镜像', group: '姿态架' },
  { keys: '拖动已选手脚', label: '选骨骼工具中启动 Auto-IK，松手确认', group: '姿态模式' },
  { keys: '左键拖动', label: '框选看得见的面片（Shift 加选，Ctrl 减选）', group: '面编辑' },
  { keys: '触控板双指滑动 / 捏合', label: '滚动 / 以指针为中心缩放时间线', group: '时间线' },
  { keys: '单击 / Shift + 单击', label: '选中 / 加选或取消关键帧', group: '时间线' },
  { keys: '拖动空白处', label: '框选关键帧', group: '时间线' },
  { keys: '拖动关键帧 / G', label: '移动选中的关键帧', group: '时间线' },
  { keys: 'Shift + D', label: '复制选中的关键帧', group: '时间线' },
  { keys: 'X / Delete', label: '删除选中的关键帧', group: '时间线' },
  { keys: 'T / 右键', label: '设置关键帧插值', group: '时间线' },
  { keys: 'A / Alt + A', label: '全选 / 取消全选关键帧', group: '时间线' },
]

export type KeyLike = {
  code: string
  key?: string
  metaKey: boolean
  ctrlKey: boolean
  shiftKey: boolean
  altKey: boolean
  isComposing?: boolean
  /** The key is held down and the system is repeating it. */
  repeat?: boolean
  target?: unknown
}

export function isMac(platform: string = typeof navigator === 'undefined' ? '' : navigator.platform): boolean {
  return /Mac|iPhone|iPad/.test(platform)
}

/** Keys typed into a field or during IME composition are never shortcuts. */
export function typing(e: KeyLike): boolean {
  if (e.isComposing) return true
  const t = e.target as { tagName?: string; isContentEditable?: boolean } | null | undefined
  if (!t) return false
  if (t.isContentEditable) return true
  return ['INPUT', 'TEXTAREA', 'SELECT'].includes((t.tagName ?? '').toUpperCase())
}

function codeOf(e: KeyLike, mac: boolean): string {
  // Mac laptops have no separate Delete key.
  return mac && e.code === 'Backspace' ? 'Delete' : e.code
}

export function matches(e: KeyLike, b: Binding, mac: boolean): boolean {
  const mod = mac ? e.metaKey : e.ctrlKey
  const other = mac ? e.ctrlKey : e.metaKey
  const m = b.mods ?? {}
  return (
    b.codes.includes(codeOf(e, mac)) &&
    mod === !!m.mod &&
    e.shiftKey === !!m.shift &&
    e.altKey === !!m.alt &&
    !other
  )
}

const nativeSpaceRoles = ['checkbox', 'radio', 'switch', 'tab', 'menuitem', 'option', 'combobox']
const nativeSpaceSelector = [
  'button:not([data-playback-toggle])', 'a[href]', 'summary', '[role="button"]:not([data-playback-toggle])',
  ...nativeSpaceRoles.map((role) => `[role="${role}"]`),
].join(', ')

export function isNativeSpaceControl(target: unknown): boolean {
  const element = target as {
    closest?: (selector: string) => unknown
    tagName?: string
    role?: string | null
    getAttribute?: (name: string) => string | null | undefined
    dataset?: { playbackToggle?: string }
  } | null | undefined
  if (element?.closest?.(nativeSpaceSelector)) return true
  const tag = element?.tagName?.toLowerCase()
  const role = element?.role ?? element?.getAttribute?.('role')
  const toggle = element?.dataset?.playbackToggle !== undefined || element?.getAttribute?.('data-playback-toggle') != null
  if ((tag === 'button' || role === 'button') && !toggle) return true
  if (tag === 'summary' || (tag === 'a' && element?.getAttribute?.('href') != null)) return true
  return nativeSpaceRoles.includes(role ?? '')
}

export function lookup(e: KeyLike, context: Context, mac: boolean): Binding | null {
  if (typing(e)) return null
  const binding = bindings.find((b) => b.contexts.includes(context) && matches(e, b, mac))
  return binding?.action === 'toggle-playback' && isNativeSpaceControl(e.target) ? null : binding ?? null
}

export type KeyEventLike = KeyLike & { preventDefault(): void; stopPropagation(): void }

/** Holding Cmd+Z steps back one edit after another, as in Blender. */
const repeating: ReadonlySet<Action> = new Set(['undo', 'redo'])

/**
 * Handles one keydown at the editor root. A matched key is claimed so the
 * browser and the canvas behind the editor do nothing with it. A held key
 * acts once: repeats would flip a panel or an axis back and forth, and each
 * repeated edit would be a revision of its own.
 */
export function handleKey(
  e: KeyEventLike,
  context: Context,
  mac: boolean,
  run: (action: Action) => void,
): boolean {
  const b = lookup(e, context, mac)
  if (!b) return false
  e.preventDefault()
  e.stopPropagation()
  if (!e.repeat || repeating.has(b.action)) run(b.action)
  return true
}

/**
 * Esc cancels a transform, stops playback, closes a menu, exits history
 * preview, or clears selection, in that order.
 */
export function escapeTarget(s: { modal: boolean; playing?: boolean; menu: boolean; preview: boolean; npanel?: boolean; selection: boolean }):
  | 'cancel-modal'
  | 'stop-playback'
  | 'close-menu'
  | 'exit-preview'
  | 'close-npanel'
  | 'deselect'
  | 'none' {
  if (s.modal) return 'cancel-modal'
  if (s.playing) return 'stop-playback'
  if (s.menu) return 'close-menu'
  if (s.preview) return 'exit-preview'
  if (s.npanel) return 'close-npanel'
  if (s.selection) return 'deselect'
  return 'none'
}

const keyNames: Record<string, string> = {
  Period: '.',
  NumpadDecimal: '.',
  BracketLeft: '[',
  Backquote: '`',
  Slash: '/',
  Escape: 'Esc',
  Space: '空格',
  ArrowLeft: '←',
  ArrowRight: '→',
  NumpadEnter: 'Enter',
  NumpadAdd: '小键盘 +',
  NumpadSubtract: '小键盘 −',
}

function keyName(code: string, mac: boolean): string {
  if (code === 'Delete') return mac ? '⌫' : 'Delete'
  if (keyNames[code]) return keyNames[code]
  const m = /^(?:Key|Digit|Numpad)(.+)$/.exec(code)
  return m ? m[1] : code
}

/** How a binding reads on screen, for example 「Shift A」 or 「⌘Z」. */
export function keysLabel(b: Binding, mac: boolean): string {
  if (b.action === 'shortcuts') return '?'
  const m = b.mods ?? {}
  const parts = [
    m.mod ? (mac ? '⌘' : 'Ctrl') : '',
    m.alt ? (mac ? '⌥' : 'Alt') : '',
    m.shift ? (mac ? '⇧' : 'Shift') : '',
  ].filter(Boolean)
  const key = keyName(b.codes[0], mac)
  return mac ? parts.join('') + key : [...parts, key].join(' + ')
}

/** The label of an action's shortcut in a context, for menus and hints. */
export function shortcutFor(action: Action, mac: boolean, context: Context = 'idle'): string {
  const b = bindings.find((x) => x.action === action && x.contexts.includes(context))
  return b ? keysLabel(b, mac) : ''
}

/** A captured Tab press must not release the mode wheel, even if the gesture ends first. */
export function capturePoseCompareRelease() {
  const listeners = new AbortController()
  const { signal } = listeners
  const capture = { capture: true, signal }
  window.addEventListener('keydown', (event) => {
    if (event.code === 'Tab' && event.repeat) {
      event.preventDefault()
      event.stopImmediatePropagation()
    }
  }, capture)
  window.addEventListener('keyup', (event) => {
    if (event.code !== 'Tab') return
    event.preventDefault()
    event.stopImmediatePropagation()
    listeners.abort()
  }, capture)
  window.addEventListener('blur', () => listeners.abort(), { once: true, signal })
}
