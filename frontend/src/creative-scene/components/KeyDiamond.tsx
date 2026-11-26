import type { KeyState } from '../timeline/keys.ts'

type KeyDiamondProps = {
  state?: KeyState
  path: string
  label?: string
  disabled?: boolean
  onToggle: () => void
  onMenu?: (x: number, y: number) => void
}

export function KeyDiamond({ state, path, label, disabled, onToggle, onMenu }: KeyDiamondProps) {
  const action = state === 'key' ? '删除本帧关键帧' : '插入关键帧'
  const description = label ? `${label} · ${action}` : action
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
      <span className="cc-scene-key-diamond-mark" aria-hidden="true" />
    </button>
  )
}
