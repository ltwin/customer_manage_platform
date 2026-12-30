import { useLayoutEffect, useRef, useState } from 'react'

export type Inspection = 'normal' | 'mono' | 'color' | 'warning' | 'spot'

const luma = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b
// Encoded 8-bit preview luma only. No claim about RAW clipping or exposure.
const shadows = [57, 102, 248],
  highlights = [255, 45, 82]
const palette = Array.from({ length: 256 }, (_, y) => {
  return y < 8
    ? [69, 63, 167]
    : y < 48
      ? [61, 131, 223]
      : y < 98
        ? [63, 176, 185]
        : y < 143
          ? [109, 198, 126]
          : y < 190
            ? [227, 182, 98]
            : y < 247
              ? [251, 127, 67]
              : [234, 58, 83]
})
export function ExposureScope({ pixels, mode }: { pixels: ImageData; mode: Inspection }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [at, locate] = useState({ x: 0.5, y: 0.5 })
  const { width: w, height: h, data } = pixels
  useLayoutEffect(() => {
    const ctx = canvas.current?.getContext('2d')
    if (!ctx) return
    const image = ctx.createImageData(w, h)
    if (mode !== 'spot')
      for (let i = 0; i < data.length; i += 4) {
        const y = luma(data[i], data[i + 1], data[i + 2])
        const color =
          mode === 'color'
            ? palette[Math.floor(y)]
            : Math.max(data[i], data[i + 1], data[i + 2]) >= 247
              ? highlights
              : y < 8
                ? shadows
                : undefined
        if (color) {
          image.data[i] = color[0]
          image.data[i + 1] = color[1]
          image.data[i + 2] = color[2]
          image.data[i + 3] = mode === 'color' ? 240 : 188
        }
      }
    ctx.putImageData(image, 0, 0)
  }, [mode, w, h, data])
  const k = 4 * (Math.min(h - 1, Math.floor(at.y * h)) * w + Math.min(w - 1, Math.floor(at.x * w)))
  return (
    <div className="ex-scope" data-mode={mode} onDoubleClick={(e) => e.stopPropagation()}>
      <canvas
        aria-label="显示曝光检查"
        width={w}
        height={h}
        ref={canvas}
        onPointerDown={(e) => {
          const r = e.currentTarget.getBoundingClientRect()
          locate({ x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height })
        }}
      />
      {mode === 'spot' && <i style={{ left: at.x * 100 + '%', top: at.y * 100 + '%' }} />}
      <span>
        {mode === 'color' ? (
          <>
            显示亮度　0 <b /> 255
          </>
        ) : mode === 'spot' ? (
          'RGB ' +
          data[k] +
          ' / ' +
          data[k + 1] +
          ' / ' +
          data[k + 2] +
          ' · Y′ ' +
          Math.round(luma(data[k], data[k + 1], data[k + 2]))
        ) : (
          '蓝 Y′ < 8　红 任一通道 ≥ 247'
        )}
      </span>
    </div>
  )
}
