import type { ElementImage, Source } from './document.ts'
import { elementImage } from './media.ts'
import { newCanvas } from '../shotImages.ts'
import type { Pt } from '../camera/match.ts'

export type Cutout = { mask: HTMLCanvasElement; name?: string }
export function polygonMask(source: Source, points: Pt[]) {
  const { width, height } = source.pixels
  const canvas = newCanvas(width, height),
    ctx = canvas.getContext('2d')!
  ctx.beginPath()
  for (const p of points) ctx.lineTo(p.x * width, p.y * height)
  ctx.closePath()
  ctx.fill()
  return canvas
}
// Resolve the same raw masks for the working preview and final cutouts.
// Overlap is accumulated once per preceding item, including soft alpha.
export function assignedMask(mask: HTMLCanvasElement, covered: HTMLCanvasElement) {
  const { width, height } = covered
  const result = newCanvas(width, height)
  const ctx = result.getContext('2d')!
  ctx.drawImage(mask, 0, 0, width, height)
  ctx.globalCompositeOperation = 'destination-out'
  ctx.drawImage(covered, 0, 0)
  return result
}
// Ordering only resolves ownership of overlapping photo pixels. Never infer
// metric depth from it or trim a shadow caster to this one visible camera.
export function separate(source: Source, cuts: Cutout[], frontFirst = false): ElementImage[] {
  const { width, height } = source.pixels
  const covered = frontFirst && cuts.length > 1 ? newCanvas(width, height) : undefined
  return cuts.map(({ mask, name }, i) => {
    const result = covered && i ? assignedMask(mask, covered) : mask
    covered?.getContext('2d')!.drawImage(mask, 0, 0, width, height)
    try {
      return { ...elementImage(source, result), label: name?.trim() || undefined }
    } catch {
      throw Error('第 ' + (i + 1) + ' 个主体没有可见区域，请修正蒙版或检查遮挡顺序')
    }
  })
}
export function cutoutThumb(image: ElementImage) {
  const p = image.pixels
  const scale = Math.min(1, 192 / Math.max(p.width, p.height))
  const small = newCanvas(Math.max(1, Math.round(p.width * scale)), Math.max(1, Math.round(p.height * scale)))
  small.getContext('2d')!.drawImage(p, 0, 0, small.width, small.height)
  return small.toDataURL()
}
