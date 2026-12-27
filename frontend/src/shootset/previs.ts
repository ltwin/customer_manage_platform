import { readScene } from '../creative-scene/api.ts'
import { sequence } from '../shootbinding/sequence.ts'
import { createScene } from '../shootpose/bridge.ts'
import { prepareStudio } from '../shootpose/studio.ts'
import { female, male, loadBody } from '../shootpose/body.ts'
import { blankTake } from '../shootpose/frame.ts'
import { comparisonLens } from './optics.ts'
import { chosen, type SetDraft, type Row } from './group.ts'

function setupShot(s: Row) {
  const take = blankTake()
  take.lens = comparisonLens(s, take.lens)
  return { id: s.id, name: s.title, description: s.beat, take, original: take }
}
// A neutral starting rig. No automatic 2D pose reconstruction.
export async function referenceScene(canvas: string, g: SetDraft, index: number) {
  let scene = g.scene
  if (!scene) {
    await prepareStudio()
    const [a, b] = await Promise.all([loadBody(female), loadBody(male)])
    const layout = sequence(g.rows.map(setupShot), { [female]: a, [male]: b })
    const node = await createScene(canvas, '组照 · 机位对照', layout)()
    const doc = await readScene(node.data.document_id!)
    scene = {
      doc: doc.id,
      markers: Object.fromEntries(g.rows.map((r, i) => [r.id, doc.scene.timeline.markers[i].id])),
    }
  }
  const doc = await readScene(scene.doc)
  const base = scene.markers[g.rows[index].id]
  const marker =
    doc.scene.timeline.markers.filter((m) => m.variant_of === base && m.name.endsWith(' · 手调')).at(-1)
      ?.id ?? base
  if (!doc.scene.timeline.markers.some((m) => m.id === marker))
    throw Error('该镜不在原时间轴，请从场景选择已有分镜。')
  const references = Object.fromEntries(
    g.rows.flatMap((s) => (chosen(s) && scene?.markers[s.id] ? [[scene.markers[s.id], chosen(s)!]] : [])),
  )
  return { scene, request: { source: { doc, marker }, references } }
}
