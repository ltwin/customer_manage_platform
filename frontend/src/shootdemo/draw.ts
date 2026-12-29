import type { SceneDocument } from '../creative-scene/api.ts'
import type { RenderCapability } from '../creative-scene/render/capability.ts'
import { renderView } from '../creative-scene/host/render.ts'
// Reuse one rendering across the canvas, shot rail and inspector. Serialise GPU work.
export type Drawing = { image: Blob; renderCapability?: RenderCapability }
const cache = new Map<string, Promise<Drawing>>()
let next = Promise.resolve()
export async function draw(doc: SceneDocument, id: string, mode: 'lit' | 'clay', variant = '') {
  return (await drawing(doc, id, mode, variant)).image
}
export function drawing(
  doc: SceneDocument,
  id: string,
  mode: 'lit' | 'clay',
  variant = '',
  depth = false,
  live?: () => boolean,
) {
  const key = [doc.id, doc.revision, id, mode, variant, depth].join('/')
  const old = cache.get(key)
  if (old) return old
  const job = next.then(async () => {
    if (live && !live()) throw new Error('预览已更新')
    const r = await renderView(
      doc.id,
      { marker_id: id, mode, ...(depth ? { depth_of_field: true } : {}) },
      async () => doc,
    )
    if (!r.ok) throw Error(r.message)
    return { image: r.image, renderCapability: r.renderCapability }
  })
  next = job.then(
    () => {},
    () => {
      cache.delete(key)
    },
  )
  cache.set(key, job)
  if (cache.size > 30) cache.delete(cache.keys().next().value!)
  return job
}
