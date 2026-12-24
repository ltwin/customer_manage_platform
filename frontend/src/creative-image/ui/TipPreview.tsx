import { memo, useLayoutEffect, useMemo, useRef } from 'react'
import type { BrushHint } from '../../creative-canvas/editor/brushHints.ts'
import { handTip } from '../state/brush.ts'
import { borrowTip } from '../state/borrow.ts'
import { BrushEngine } from '../engine/brush.ts'
import { acquireSharedImageGpuDevice, releaseSharedImageGpuDevice } from '../engine/device.ts'
import type { BrushController } from './useBrush.ts'

export const SharedTipPreview = memo(function SharedTipPreview({ hint }: { hint: BrushHint }) {
  const tip = useMemo(() => borrowTip(hint).tip, [hint])
  return <TipPreview tip={tip} paint />
})

/** Render a scaled specimen with the active engine, on a private transparent
 * tile. The tip and its start/end lengths must use the same scale. */
export function TipPreview({ tip, paint }: { tip: BrushController['tip']; paint: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const engine = useRef<BrushEngine | null>(null)
  useLayoutEffect(() => {
    const ctx = canvas.current?.getContext('2d')
    if (!ctx) return
    const { width, height } = ctx.canvas
    let cancelled = false
    async function draw(ctx: CanvasRenderingContext2D) {
      const shared = acquireSharedImageGpuDevice()
      try {
        if (!shared.device) {
          ctx.clearRect(0, 0, width, height)
          return
        }
        if (engine.current?.device !== shared.device) engine.current = new BrushEngine(shared.device)
        const size = Math.min(68, 8 + Math.sqrt(tip.size) * 4)
        const scale = size / tip.size
        const settings = handTip(tip, paint)
        const d = settings.dynamics
        settings.size = size
        if (d) settings.dynamics = { min_width_px: (d.min_width_px ?? 0) * scale,
          start_px: (d.start_px ?? 0) * scale, end_px: (d.end_px ?? 0) * scale }
        const left = paint ? 126 : 44
        const points = Array.from({ length: 65 }, (_, i) => {
          const t = i / 64
          return { x: left + t * (width - left - 44), y: height / 2 + Math.sin(2 * Math.PI * t) * 14,
            pressure: .25 + .75 * Math.sin(Math.PI * t) }
        })
        const options = { settings, tool: 'brush' as const, color: '#ffffff', mask: false, lockAlpha: false }
        const stroke = engine.current.start(options)
        try {
          stroke.addTile('preview', { width, height, x: 0, y: 0, pixels: new Uint8Array(width * height * 4) })
          if (paint) {
            stroke.draw([{ x: 43, y: height / 2, pressure: 1 }], true)
            stroke.next(options)
          }
          stroke.draw(points, true)
          const pixels = await stroke.read('preview')
          if (cancelled) return
          ctx.putImageData(new ImageData(new Uint8ClampedArray(pixels), width, height), 0, 0)
          ctx.save()
          ctx.globalCompositeOperation = 'source-in'
          ctx.fillStyle = getComputedStyle(ctx.canvas).color
          ctx.fillRect(0, 0, width, height)
          ctx.restore()
        } finally { stroke.dispose() }
      } finally { releaseSharedImageGpuDevice(shared) }
    }
    const frame = requestAnimationFrame(() => {
      void draw(ctx).catch(() => { if (!cancelled) ctx.clearRect(0, 0, width, height) })
    })
    return () => { cancelled = true; cancelAnimationFrame(frame) }
  }, [tip, paint])
  return <canvas ref={canvas} className="cc-brush-preview" aria-label="笔触预览" width={560} height={106} />
}
