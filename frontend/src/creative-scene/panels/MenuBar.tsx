import { useRef } from 'react'
import { OverflowMenu } from '../components/OverflowMenu.tsx'
import type { Mode } from '../modes/modes.ts'
import type { MenuKind } from '../state/sceneStore.ts'
import { ToolbarOverflow, type ToolbarProps } from './Toolbar.tsx'

const menus: { menu: MenuKind; label: string }[] = [
  { menu: 'add', label: '添加' },
  { menu: 'select', label: '选择' },
  { menu: 'object', label: '物件' },
  { menu: 'pose', label: '姿态' },
  { menu: 'face', label: '面' },
  { menu: 'view', label: '视图' },
]

export function MenuBar({ mode, onOpen, disabled, compact, toolbar }: {
  mode: Mode
  onOpen: (menu: MenuKind, x: number, y: number) => void
  disabled: (menu: MenuKind) => boolean
  compact?: boolean
  toolbar?: ToolbarProps
}) {
  const overflow = useRef<HTMLSpanElement>(null)
  const current = menus.filter(({ menu }) => menu === 'select' || menu === 'view' ||
    ((mode === 'object'||mode==='proxy') && (menu === 'add' || menu === 'object')) ||
    (mode === 'pose' && menu === 'pose') || (mode === 'edit' && menu === 'face'))
  const secondary = compact ? current.filter(({ menu }) => menu !== 'add' && menu !== 'view') : []
  const secondaryItems = secondary.map(({ menu, label }) => ({
    label,
    disabled: disabled(menu),
    run: () => {
      const rect = overflow.current?.getBoundingClientRect()
      if (rect) onOpen(menu, rect.left, rect.bottom + 4)
    },
  }))
  return (
    <nav className={`cc-scene-menubar${compact ? ' is-compact' : ''}`} aria-label="场景菜单">
      {current.filter((item) => !secondary.includes(item)).map(({ menu, label }) => (
        <button
          key={menu}
          disabled={disabled(menu)}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect()
            onOpen(menu, r.left, r.bottom + 4)
          }}
        >
          {label}
        </button>
      ))}
      {(compact || toolbar) && (
        <span ref={overflow}>
          {toolbar ? <ToolbarOverflow {...toolbar} preceding={secondaryItems} /> : <OverflowMenu label="更多视口操作" items={secondaryItems} />}
        </span>
      )}
    </nav>
  )
}
