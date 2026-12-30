import { Minus, Plus } from 'lucide-react'
import { godox, powerLabel, stepOf, type Strobe } from './flash.ts'

export function FlashDial({
  kit,
  set,
  disabled,
}: {
  kit: Strobe
  set: (k: Strobe) => void
  disabled?: boolean
}) {
  const spec = godox[kit.head]
  const step = stepOf(kit)
  const change = (v: number) => set({ ...kit, flash_thirds: v })
  return (
    <div className="fx-dial">
      <div>
        <span>闪光功率</span>
        <small>{spec.ws} Ws · 每格 ⅓ 档</small>
      </div>
      <div>
        <button
          type="button"
          disabled={disabled || step <= spec.min}
          aria-label="闪光减少三分之一档"
          onClick={() => change(step - 1)}
        >
          <Minus size={13} />
        </button>
        <output aria-label="当前闪光功率">{powerLabel(step)}</output>
        <button
          type="button"
          disabled={disabled || step >= 0}
          aria-label="闪光增加三分之一档"
          onClick={() => change(step + 1)}
        >
          <Plus size={13} />
        </button>
      </div>
      <input
        aria-label="闪光档位"
        aria-valuetext={powerLabel(step)}
        disabled={disabled}
        type="range"
        min={spec.min}
        max={0}
        step={1}
        value={step}
        onChange={(e) => change(e.target.valueAsNumber)}
      />
      <div>
        <small>{powerLabel(spec.min)}</small>
        <small>1/1</small>
      </div>
    </div>
  )
}
