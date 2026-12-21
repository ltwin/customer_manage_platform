import type { Binding, CropMode, Target, VfxReferenceItem } from './vfxTypes.ts'

export const freeTarget = { id: 'free', name: '自由创作' }
export function binding(target: Target, refs: VfxReferenceItem[] = []): Binding {
  return { ...target, refs, version: 1 }
}

export function targetForScene(
  objects: readonly { id: string; parent_id?: string | null; kind: string; name: string }[],
  id?: string | null,
) {
  let item = objects.find((o) => o.id === id)
  if (!item || ['light', 'camera'].includes(item.kind)) return
  // Select the nearest group for a composed prop. Independent primitives keep their own identity.
  const parent = objects.find((o) => o.id === item?.parent_id)
  if (parent?.kind === 'group') item = parent
  return { id: item.id, name: item.name }
}

export type Area = { x: number; y: number; width: number; height: number }
export function boundsOfAlpha(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  padding = 0,
): Area | undefined {
  let left = width,
    right = -1,
    top = height,
    bottom = -1
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!data[(y * width + x) * 4 + 3]) continue
      left = Math.min(left, x)
      top = Math.min(top, y)
      right = Math.max(right, x)
      bottom = Math.max(bottom, y)
    }
  }
  if (right < left) return
  const x = Math.max(0, left - padding),
    y = Math.max(0, top - padding)
  return {
    x,
    y,
    width: Math.min(width, right + padding + 1) - x,
    height: Math.min(height, bottom + padding + 1) - y,
  }
}

// Disconnected regions share one crop. The original mask protects the gaps.
// A crop-only request is a privacy choice and cannot fall back to a full frame.
export function generationArea(bounds: Area, width: number, height: number, mode: CropMode) {
  if (mode === 'full') return
  const padding = Math.min(96, Math.round(Math.min(width, height) * 0.06))
  const x = Math.max(0, bounds.x - padding)
  const y = Math.max(0, bounds.y - padding)
  const w = Math.min(width, bounds.x + bounds.width + padding) - x
  const h = Math.min(height, bounds.y + bounds.height + padding) - y
  if (mode === 'auto' && w * h >= width * height * 0.85) return
  if (w === width && h === height) throw Error('裁片已覆盖全幅。请缩小选区或选择允许发送全图的方式')
  return { x, y, width: w, height: h }
}

export function enabledRefs(target: Binding) {
  return target.refs.filter((r) => r.egress)
}
export function referenceIntent(target: Target, ref: VfxReferenceItem) {
  return (
    (target.id === freeTarget.id ? '本次编辑' : '仅对应物件「' + target.name + '」') +
    ' · ' +
    (ref.view || '参考') +
    ' · ' +
    ref.intent +
    '。不要照搬参考图的背景或视角。'
  )
}

export function canAdopt(base: string, current: string | undefined, pending: boolean) {
  return Boolean(base && base === current && !pending)
}

// Determine which objects actually contribute pixels to this camera, not just which objects are in the outliner.
export function visibleRegions(pixels: Uint8ClampedArray, width: number, targets: Target[], only?: string) {
  const boxes = new Map<string, Target & Area>()
  for (let i = 0; i < pixels.length; i += 4) {
    const code = (pixels[i]! << 16) | (pixels[i + 1]! << 8) | pixels[i + 2]!
    const target = targets[code - 1]
    if (!target || !pixels[i + 3] || (only && target.id !== only)) {
      pixels[i + 3] = 0
      continue
    }
    const x = (i / 4) % width,
      y = Math.floor(i / 4 / width)
    const area = boxes.get(target.id)
    if (!area) boxes.set(target.id, { ...target, x, y, width: 1, height: 1 })
    else {
      const right = Math.max(area.x + area.width, x + 1)
      area.x = Math.min(x, area.x)
      area.width = right - area.x
      area.height = y + 1 - area.y
    }
    pixels[i] = pixels[i + 1] = pixels[i + 2] = 255
  }
  return Array.from(boxes.values())
}

export function projectedRefs(
  target: Binding,
  bindings: Record<string, Binding>,
  width: number,
  height: number,
  crop?: Area,
) {
  const guide = target.guide
  const items = enabledRefs(target).map((ref) => ({
    ref,
    owner: target.name,
    intent: referenceIntent(target, ref),
  }))
  if (!guide || target.id !== 'scene') return items
  const rect = crop ?? { x: 0, y: 0, width, height }
  const percent = (x: number) => Math.max(0, Math.min(100, Math.round(100 * x)))
  for (const part of guide.parts) {
    const binding = bindings[part.id]
    if (!binding) continue
    const sx = width / guide.silhouetteCanvas.width,
      sy = height / guide.silhouetteCanvas.height
    const x1 = percent((part.x * sx - rect.x) / rect.width),
      x2 = percent(((part.x + part.width) * sx - rect.x) / rect.width)
    const y1 = percent((part.y * sy - rect.y) / rect.height),
      y2 = percent(((part.y + part.height) * sy - rect.y) / rect.height)
    if (x1 >= x2 || y1 >= y2) continue
    for (const ref of enabledRefs(binding)) {
      items.push({
        ref,
        owner: part.name,
        intent:
          referenceIntent(part, ref) +
          ' 对应白模中的范围（左上为原点）x ' +
          x1 +
          '–' +
          x2 +
          '%，y ' +
          y1 +
          '–' +
          y2 +
          '%。',
      })
    }
  }
  return items
}
