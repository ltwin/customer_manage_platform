import { Bone, BoxSelect, ClipboardCopy, ClipboardPaste, Expand, Footprints, FlipHorizontal2, MousePointer2, Move, Rotate3d, RotateCcw, Scan, Scaling, Shrink } from 'lucide-react'
import { OverflowMenu } from '../components/OverflowMenu.tsx'
import type { FaceTool, PoseTool, Tool } from '../state/sceneStore.ts'
import type { PoseCapabilities } from '../pose/state.ts'
import type { MenuItem } from './ContextMenu.tsx'

const objectTools = [
  { tool: 'box', label: '框选', hint: '左键拖动框选（W 切换）', icon: BoxSelect },
  { tool: 'tweak', label: '调整', hint: '拖动物件即移动（W 切换）', icon: MousePointer2 },
  { tool: 'move', label: '移动', hint: '显示移动手柄', icon: Move },
  { tool: 'rotate', label: '旋转', hint: '显示旋转手柄', icon: Rotate3d },
  { tool: 'scale', label: '缩放', hint: '显示缩放手柄', icon: Scaling },
] as const

export type PoseActions = {
  insert: () => void
  copy: () => void
  paste: () => void
  mirror: () => void
  clearRotation: () => void
  clearHips: () => void
  exit: () => void
}

export type FaceActions = {
  linked: () => void
  grow: () => void
  shrink: () => void
  invert: () => void
  exit: () => void
}

export type ToolbarProps = { disabled: boolean } & (
  | { mode: 'object'; tool: Tool; onTool: (t: Tool) => void }
  | { mode: 'pose'; tool: PoseTool; onTool: (t: PoseTool) => void; capabilities: PoseCapabilities; selected: readonly string[]; actions: PoseActions }
  | { mode: 'edit'; tool: FaceTool; onTool: (t: FaceTool) => void; selected: number; ready: boolean; actions: FaceActions }
)

type ToolItem = Exclude<MenuItem, 'separator' | { section: string }> & { icon: typeof Move }

export function modeToolItems(props: ToolbarProps): (ToolItem | 'separator')[] {
  if (props.mode === 'object') return objectTools.map(({ tool, ...item }) => ({
    ...item, checked: props.tool === tool, disabled: props.disabled && tool !== 'box', run: () => props.onTool(tool),
  }))
  if (props.mode === 'pose') {
    const { capabilities: caps, actions, selected, disabled } = props
    const tool = (id: PoseTool, label: string, icon: typeof Move, hint?: string): ToolItem => ({
      label, icon, hint, checked: props.tool === id, disabled: disabled || !!hint, run: () => props.onTool(id),
    })
    const action = (label: string, icon: typeof Move, run: () => void, hint?: string): ToolItem => ({
      label, icon, run, hint, disabled: disabled || !!hint,
    })
    const noBones = caps.hasEditableBones ? undefined : '当前骨架没有可编辑的骨骼'
    const noSelection = selected.length ? undefined : '先选中骨骼'
    return [
      tool('select', '选骨骼', Bone, noBones),
      tool('fk', 'FK 旋转', Rotate3d, noBones),
      tool('ik', 'IK 拖动', Footprints, caps.ikReason),
      tool('hips', '骨盆位移', Move, caps.hipsReason),
      'separator',
      action('复制姿态', ClipboardCopy, actions.copy, noBones ?? noSelection),
      action('镜像粘贴', ClipboardPaste, actions.mirror, caps.mirrorReason),
      action('清除旋转', RotateCcw, actions.clearRotation, noBones ?? noSelection),
      action('清除骨盆位移', Move, actions.clearHips, caps.hipsReason ?? (selected.includes('hips') ? undefined : '先选中骨盆')),
    ]
  }
  const tool = (id: FaceTool, label: string, icon: typeof Move): ToolItem => ({
    label, icon, checked: props.tool === id, disabled: props.disabled || !props.ready, run: () => props.onTool(id),
  })
  return [
    tool('pick', '单击选面', MousePointer2),
    tool('box', '框选面', BoxSelect),
    tool('linked', '选相连面', Scan),
    'separator',
    { label: '扩展选区', icon: Expand, disabled: props.disabled || !props.ready || !props.selected, run: props.actions.grow },
    { label: '缩减选区', icon: Shrink, disabled: props.disabled || !props.ready || !props.selected, run: props.actions.shrink },
    { label: '反选', icon: FlipHorizontal2, disabled: props.disabled || !props.ready, run: props.actions.invert },
  ]
}

export function Toolbar({ compact, ...props }: ToolbarProps & { compact?: boolean }) {
  return (
    <div className={`cc-scene-toolbar${compact ? ' is-compact' : ''}`} data-mode={props.mode} role="toolbar" aria-label="工具">
      {modeToolItems(props).map((item) => {
        if (item === 'separator') return <hr key="separator" />
        const { label, hint, disabled, checked, icon: Icon, run } = item
        return (
          <button key={label} className={checked ? 'is-active' : ''} aria-pressed={checked}
            title={hint ? `${label} · ${hint}` : label} aria-label={label} disabled={disabled} onClick={run}>
            <Icon size={16} />
          </button>
        )
      })}
    </div>
  )
}

/** The same tools remain reachable when the side rail yields its space. */
export function ToolbarOverflow({ preceding, ...props }: ToolbarProps & { preceding: MenuItem[] }) {
  const entries = modeToolItems(props)
  return <OverflowMenu
    label="更多视口操作"
    items={preceding.length ? [...preceding, 'separator', { section: '视口工具' }, ...entries] : entries}
  />
}
