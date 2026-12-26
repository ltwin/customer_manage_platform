import type { SceneDocument } from '../creative-scene/api.ts'
import { shownIn } from '../creative-scene/objects/shadowBudget.ts'
import { loadBody, male, female } from '../shootpose/body.ts'
import { projection } from '../shootroom/geometry.ts'
import { measure, type Meter } from '../shootdemo/meter.ts'
import { atMarker } from '../shootdemo/data.ts'

export type Sampled = Meter & { regions?: string; lighting?: string }

// Small display-space samples around projected landmarks. Never infer skin
// tone, EV on set or light ratios from pixels on the mannequin.
export async function samplePicture(
  doc: SceneDocument,
  id: string,
  image: ImageBitmap | HTMLImageElement,
): Promise<Sampled | undefined> {
  const w = image instanceof HTMLImageElement ? image.naturalWidth : image.width
  const h = image instanceof HTMLImageElement ? image.naturalHeight : image.height
  if (!w || !h) return
  const c = document.createElement('canvas')
  const scale = Math.min(1, 768 / Math.max(w, h))
  c.width = Math.round(w * scale)
  c.height = Math.round(h * scale)
  const ctx = c.getContext('2d', { willReadFrequently: true })
  if (!ctx) return
  ctx.drawImage(image, 0, 0, c.width, c.height)
  const sample = measure(ctx.getImageData(0, 0, c.width, c.height).data)
  const shot = atMarker(doc, id)
  if (!sample || !shot || shot.problem) return sample
  const visible = shownIn(shot.frame.objects)
  const project = projection(shot.frame, shot.camera.id, shot.m.frame)
  const rows: string[] = []
  for (const actor of shot.frame.objects) {
    const key = actor.model?.builtin
    if (!visible(actor.id) || (key !== female && key !== male)) continue
    const rig = await loadBody(key)
    const { projected: p } = project(rig, actor)
    const parts: string[] = []
    const location = (q: number[] | 'behind') =>
      q !== 'behind' ? [(q[0] * c.width) / 100, (q[1] * c.height) / 100] : null
    const top = location(p.crown),
      head = location(p.head)
    if (!top || !head) continue
    const radius = Math.round(Math.hypot(top[0] - head[0], top[1] - head[1]) * 0.16)
    if (radius < 2) continue
    const spot = (name: string, pos: number[] | null) => {
      if (!pos) return
      const x = Math.round(pos[0]),
        y = Math.round(pos[1])
      if (x < radius || y < radius || x + radius >= c.width || y + radius >= c.height) return
      const m = measure(ctx.getImageData(x - radius, y - radius, 2 * radius + 1, 2 * radius + 1).data)
      if (m) parts.push(name + ' ' + m.middle)
    }
    spot(
      '头部',
      head.map((n, i) => n + 0.38 * (top[i] - n)),
    )
    if (p.prop_high) spot('道具端', location(p.prop_high))
    spot('左腕', location(p.leftHand))
    spot('右腕', location(p.rightHand))
    if (parts.length) rows.push((actor.name || '人物') + '　' + parts.join(' · '))
    if (rows.length === 3) break
  }
  return { ...sample, regions: rows.join(' / ') }
}

export async function sampleBytes(doc: SceneDocument, id: string, b: Blob) {
  const image = await createImageBitmap(b)
  try {
    return await samplePicture(doc, id, image)
  } finally {
    image.close()
  }
}
