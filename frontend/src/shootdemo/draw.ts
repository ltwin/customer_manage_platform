import type { SceneDocument } from '../creative-scene/api.ts'
import type { RenderCapability } from '../creative-scene/render/capability.ts'
import { renderView } from '../creative-scene/host/render.ts'
// Reuse one rendering across the canvas, shot rail and inspector. Serialise GPU work.
export type Drawing = { image: Blob; renderCapability?: RenderCapability }
// A canvas card can go off screen while waiting. Cancel only when every
// subscriber has left. Explicit uses (e.g. saving a still) always keep it.
const cache = new Map<string, { job: Promise<Drawing>; waiting: Set<() => boolean> }>()
const always = () => true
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
  if (old) {
    if (old.waiting.size) old.waiting.add(live ?? always)
    return old.job
  }
  const waiting = new Set([live ?? always])
  const job = next.then(async () => {
    const wanted = [...waiting].some((check) => check())
    waiting.clear()
    if (!wanted) throw new Error('预览已更新')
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
      if (cache.get(key)?.job === job) cache.delete(key)
    },
  )
  cache.set(key, { job, waiting })
  if (cache.size > 30) cache.delete(cache.keys().next().value!)
  return job
}
