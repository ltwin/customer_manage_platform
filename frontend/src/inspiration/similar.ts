import type { Photo } from '../shootsearch/picker.ts'

// Compare only previews the photographer has already opened. Never load
// extra images or send fingerprints to a model. Ignore flat placeholders.
export function signature(luma: number[]) {
  const mean = luma.reduce((a, b) => a + b, 0) / luma.length
  const centered = luma.map((x) => x - mean)
  const length = Math.hypot(...centered)
  if (length < Math.sqrt(luma.length) * 7) return
  return Float32Array.from(centered, (x) => x / length)
}
export function sample(img: HTMLImageElement) {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 24
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.drawImage(img, 0, 0, 24, 24)
  const pixels = ctx.getImageData(0, 0, 24, 24).data
  const gray = []
  for (let i = 0; i < pixels.length; i += 4)
    gray.push(0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2])
  return signature(gray)
}

export function cluster(photos: Photo[], known: Map<string, Float32Array>) {
  const covers: Photo[] = []
  const groups = new Map<string, Photo[]>()
  for (const item of photos) {
    const a = known.get(item.id)
    const similar =
      a &&
      covers.find((other) => {
        if (Math.abs(item.aspect / other.aspect - 1) > 0.1) return false
        const b = known.get(other.id)
        if (!b || a.length !== b.length) return false
        let sum = 0
        for (let i = 0; i < a.length; i++) sum += a[i] * b[i]
        return sum > 0.975
      })
    if (!similar) {
      covers.push(item)
      continue
    }
    const group = groups.get(similar.id) ?? [similar]
    group.push(item)
    groups.set(similar.id, group)
    groups.set(item.id, group)
  }
  return { covers, groups, hidden: photos.length - covers.length }
}

export function metadata(p: Photo) {
  return p.page.items[p.number - 1]
}
export function aiLabel(p: Photo) {
  const marker = metadata(p)?.ai
  return marker == null ? '来源未提供 AI 标记' : marker ? '有 AI 标记' : '未标记 AI'
}
