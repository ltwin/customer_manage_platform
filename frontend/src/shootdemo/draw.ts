import type { SceneDocument } from '../creative-scene/api.ts'
import { renderView } from '../creative-scene/host/render.ts'
// Reuse one rendering across the canvas, shot rail and inspector. Serialise GPU work.
const cache = new Map<string, Promise<Blob>>()
let next = Promise.resolve()
export function draw(doc: SceneDocument, id: string, mode: 'lit' | 'clay') {
  const key = [doc.id, doc.revision, id, mode].join('/')
  const old = cache.get(key)
  if (old) return old
  const job = next.then(async () => {
    const r = await renderView(doc.id, { marker_id: id, mode }, async () => doc)
    if (!r.ok) throw Error(r.message)
    return r.image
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
