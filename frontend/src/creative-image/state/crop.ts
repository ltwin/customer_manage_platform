import type { IntRect } from '../engine/geometry.ts'
import type { Size } from './placement.ts'

export const cropGuides = [
  { value: 'thirds', label: '三分法' },
  { value: 'grid', label: '网格' },
  { value: 'diagonal', label: '对角线' },
  { value: 'golden', label: '黄金分割' },
  { value: 'none', label: '无参考线' },
] as const

export type CropGuide = typeof cropGuides[number]['value']
export type CropPreview = { guide: CropGuide; showOutside: boolean; shade: number }
export const defaultCropPreview: CropPreview = { guide: 'thirds', showOutside: true, shade: 50 }
export const freeCrop = { preset: 'ratio', width: '', height: '' }
export type CropConstraint = typeof freeCrop

export function cropConstraint(preset: string, canvas: Size): CropConstraint {
  if (preset === 'ratio' || preset === 'pixels') return { ...freeCrop, preset }
  if (preset === 'original') {
    let a = canvas.width
    let b = canvas.height
    while (b) [a, b] = [b, a % b]
    return { preset, width: String(canvas.width / a), height: String(canvas.height / a) }
  }
  const [width, height] = preset.split(':')
  return { preset, width, height }
}

export function cropAspect({ width, height }: CropConstraint): number | null {
  const ratio = Number(width) / Number(height)
  return Number(width) > 0 && Number(height) > 0 && Number.isFinite(ratio)
    ? Math.min(20000, Math.max(1 / 20000, ratio)) : null
}

export function swapCrop(rect: IntRect): IntRect {
  const delta = Math.floor(rect.width / 2) - Math.floor(rect.height / 2)
  return { x: rect.x + delta, y: rect.y - delta, width: rect.height, height: rect.width }
}

export function nextGuide(current: CropGuide): CropGuide {
  return cropGuides[(cropGuides.findIndex((item) => item.value === current) + 1) % cropGuides.length].value
}
