import type { KeyState } from '../timeline/keys.ts'

type KeyDiamondProps = {
  state?: KeyState
  path: string
  label?: string
  disabled?: boolean
  onToggle: () => void
  onMenu?: (x: number, y: number) => void
}

const colors: Record<KeyState | 'none', string> = {
  key: '#d6b43c',
  animated: '#82ae77',
  changed: '#f28c28',
  none: 'var(--muted, #888)',
}

export function KeyDiamond({ state, path, label, disabled, onToggle, onMenu }: KeyDiamondProps) {
  const action = state === 'key' ? '删除本帧关键帧' : '插入关键帧'
  const description = label ? `${label} · ${action}` : action
  const color = colors[state ?? 'none']
  return (
    <button
      type="button"
      className="cc-scene-key-diamond"
      data-key={state ?? 'none'}
      data-path={path}
      disabled={disabled}
      aria-label={description}
      title={description}
      aria-pressed={state === 'key'}
      style={{
        width: 14, height: 14, padding: 0, border: 0, background: 'none',
        display: 'inline-grid', placeItems: 'center', flexShrink: 0, cursor: disabled ? undefined : 'pointer',
      }}
      onClick={(e) => {
        e.stopPropagation()
        onToggle()
      }}
      onContextMenu={(e) => {
        e.preventDefault()
        e.stopPropagation()
        onMenu?.(e.clientX, e.clientY)
      }}
    >
      <span
        className="cc-scene-key-diamond-mark"
        aria-hidden="true"
        style={{
          width: 7, height: 7, boxSizing: 'border-box', transform: 'rotate(45deg)',
          border: `1px solid ${color}`, background: state === 'key' || state === 'changed' ? color : undefined,
        }}
      />
    </button>
  )
}
