import type { IntRect } from '../engine/geometry.ts'
import { CoverageMeter } from './measurement.ts'

export type ReadBand = (top: number, rows: number) => Promise<Uint8Array>

// Samples are taken on the native grid, never on JPEG, resized or annotated
// pixels. A tall source does not require an extra full-resolution bitmap.
export async function measureInspection(area: IntRect, read: ReadBand, mask: boolean) {
  const meter = new CoverageMeter()
  const rows = Math.min(256, Math.max(1, Math.floor(1048576 / area.width)))
  for (let y = 0; y < area.height; y += rows) {
    const height = Math.min(rows, area.height - y)
    const rgba = await read(y, height)
    if (rgba.length !== area.width * height * 4) throw new Error('回看图像不完整')
    meter.add({ ...area, y: area.y + y, height }, rgba, area.width, 4, mask ? 0 : 3)
  }
  return meter.summary()
}

// Draw in the inspection's coordinate system. No margins, no change in
// scale, and never pass the annotated copy back to the editor or exporter.
export function gridReader(read: ReadBand, width: number, height: number): ReadBand {
  const overlay = new OffscreenCanvas(width, height)
  const c = overlay.getContext('2d')
  if (!c) throw new Error('无法生成回看刻度')
  const line = (x: number, y: number, x2: number, y2: number) => {
    c.beginPath()
    c.moveTo(x, y)
    c.lineTo(x2, y2)
    c.lineWidth = 2
    c.strokeStyle = 'rgba(0,0,0,.44)'
    c.stroke()
    c.lineWidth = 1
    c.strokeStyle = 'rgba(180,244,255,.88)'
    c.setLineDash([4, 4])
    c.stroke()
    c.setLineDash([])
  }
  const size = Math.min(18, Math.max(10, Math.round(Math.max(width, height) / 100)))
  c.font = 'bold ' + size + 'px sans-serif'
  c.textAlign = 'center'
  c.textBaseline = 'middle'
  const label = (x: number, y: number, value: number) => {
    if (width < 96 || height < 76) return
    c.fillStyle = 'rgba(8,20,30,.85)'
    c.fillRect(x - size * 1.3, y - size * .75, size * 2.6, size * 1.5)
    c.fillStyle = '#d4faff'
    c.fillText(value + '%', x, y)
  }
  const divisions = (extent: number) => extent > size * 46 ? 10 : extent > size * 16 ? 4 : 2
  for (let i = 1; i < divisions(width); i++) {
    const u = i / divisions(width), x = width * u
    line(x, 0, x, height)
    label(x, size, u * 100)
  }
  for (let j = 1; j < divisions(height); j++) {
    const v = j / divisions(height), y = height * v
    line(0, y, width, y)
    label(size * 1.5, y, v * 100)
  }
  const band = new OffscreenCanvas(width, 1)
  const b = band.getContext('2d', { willReadFrequently: true })
  if (!b) throw new Error('无法生成回看刻度')
  return async (top, rows) => {
    const pixels = await read(top, rows)
    band.height = rows
    b.putImageData(new ImageData(new Uint8ClampedArray(pixels), width, rows), 0, 0)
    b.drawImage(overlay, 0, -top)
    return new Uint8Array(b.getImageData(0, 0, width, rows).data.buffer)
  }
}

// Draw red outside the selection over a copy of the composite. Keep partial
// coverage and straight alpha, including where the underlying image is clear.
export function selectionOverlay(composite: ReadBand, mask: ReadBand): ReadBand {
  return async (top, rows) => {
    const pixels = await composite(top, rows)
    const coverage = await mask(top, rows)
    for (let i = 0; i < pixels.length; i += 4) {
      const red = (255 - coverage[i]) / 510
      if (!red) continue
      const base = pixels[i + 3] / 255 * (1 - red)
      const alpha = base + red
      pixels[i] = Math.round((255 * red + pixels[i] * base) / alpha)
      pixels[i + 1] = Math.round(pixels[i + 1] * base / alpha)
      pixels[i + 2] = Math.round(pixels[i + 2] * base / alpha)
      pixels[i + 3] = Math.round(255 * alpha)
    }
    return pixels
  }
}
