// Sample only a settled, display-referred frame. WebGPU presents the canvas
// at frame end, so take the tiny copy synchronously with the last draw.
export function scopePixels(image: HTMLImageElement | HTMLCanvasElement, longSide = 1024) {
  const w = image instanceof HTMLImageElement ? image.naturalWidth : image.width
  const h = image instanceof HTMLImageElement ? image.naturalHeight : image.height
  const scale = Math.min(1, longSide / Math.max(1, w, h))
  const width = Math.max(1, Math.round(w * scale)),
    height = Math.max(1, Math.round(h * scale))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.drawImage(image, 0, 0, width, height)
  return ctx.getImageData(0, 0, width, height)
}
export function meterFrame(image: HTMLImageElement | HTMLCanvasElement) {
  const pixels = scopePixels(image, 256)?.data
  if (!pixels) return ''
  const buckets = new Uint32Array(96)
  for (let i = 0; i < pixels.length; i += 4) {
    const y = pixels[i] * 0.2126 + pixels[i + 1] * 0.7152 + pixels[i + 2] * 0.0722
    buckets[Math.floor((y * 96) / 256)]++
  }
  const max = Math.max(1, ...buckets)
  return (
    'M0 40 ' +
    [...buckets].map((n, x) => 'L' + x + ' ' + (40 - (38 * n) / max).toFixed(1)).join(' ') +
    ' L96 40Z'
  )
}
