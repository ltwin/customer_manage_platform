import { useLayoutEffect, useRef } from 'react'

export function Adjust({
  label,
  value,
  min = 0,
  max = 100,
  step = 1,
  disabled,
  change,
  suffix = '%',
}: {
  label: string
  value: number
  min?: number
  max?: number
  step?: number
  disabled?: boolean
  change: (value: number) => void
  suffix?: string
}) {
  const display = Math.round(value * 100)
  return (
    <label className="cx-value sx-adjust">
      <span>{label}</span>
      <input
        type="range"
        disabled={disabled}
        aria-label={label}
        min={Math.min(min, display)}
        max={Math.max(max, display)}
        step={step}
        value={display}
        onChange={(e) => change(+e.target.value / 100)}
      />
      <output>
        {display}
        {suffix}
      </output>
    </label>
  )
}

export function Tile({
  pixels,
  label,
  clip,
}: {
  pixels: HTMLCanvasElement
  label: string
  clip?: HTMLCanvasElement
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const c = ref.current!
    const scale = Math.min(1, 520 / Math.max(pixels.width, pixels.height))
    c.width = Math.max(1, Math.round(pixels.width * scale))
    c.height = Math.max(1, Math.round(pixels.height * scale))
    const ctx = c.getContext('2d')!
    ctx.drawImage(pixels, 0, 0, c.width, c.height)
    if (clip) {
      ctx.globalCompositeOperation = 'destination-in'
      ctx.drawImage(clip, 0, 0, c.width, c.height)
    }
  }, [pixels, clip])
  return <canvas ref={ref} aria-label={label} />
}
