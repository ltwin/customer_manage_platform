// Display-referred luma, not a light meter or a judgement about faces.
// Ignore transparent samples, including the matte of a transparent export.
export type Meter = { bins: number[]; bright: number; dark: number; middle: number }
export function measure(data: Uint8ClampedArray): Meter | undefined {
  const histogram = new Uint32Array(256)
  let count = 0
  for (let i = 0; i + 3 < data.length; i += 4) {
    if (data[i + 3] < 128) continue
    histogram[Math.round(0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2])]++
    count++
  }
  if (!count) return
  const bins = Array<number>(32).fill(0)
  let bright = 0,
    dark = 0,
    below = 0,
    middle = 0
  histogram.forEach((amount, i) => {
    bins[i >> 3] += amount
    if (i >= 250) bright += amount
    if (i <= 5) dark += amount
    if (below * 2 < count) middle = i
    below += amount
  })
  const percent = (n: number) => Math.round((n * 1000) / count) / 10
  return { bins, bright: percent(bright), dark: percent(dark), middle }
}
export const meterLabel = ({ middle, dark, bright }: Meter) =>
  '全图亮度中位 ' + middle + '/255 · 近黑 ' + dark + '% · 近白 ' + bright + '%'
export async function meterImage(blob: Blob) {
  const img = await createImageBitmap(blob)
  try {
    const canvas = document.createElement('canvas')
    const scale = Math.min(1, 512 / Math.max(img.width, img.height))
    canvas.width = Math.max(1, Math.round(img.width * scale))
    canvas.height = Math.max(1, Math.round(img.height * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    return measure(ctx.getImageData(0, 0, canvas.width, canvas.height).data)
  } finally {
    img.close()
  }
}
