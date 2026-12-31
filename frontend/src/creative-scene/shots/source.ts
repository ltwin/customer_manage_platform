import { readScene, type SceneDocument, type Marker } from '../api.ts'
import { prepareAttached } from '../rig/attachmentRuntime.ts'
import { listShots, shotVersion } from './api.ts'
import { sceneKey, type Catalog } from './address.ts'

export const photoID = (v?: string) => v?.startsWith('cshot_') ?? false
export const liveSourceKey = (s: { scene: string; marker: string }) =>
  s.scene + (photoID(s.marker) ? '/' + s.marker : '') + '@'

// Read-only adapter for image, contact sheet and plan consumers that take a
// marker. The marker is never sent to the scene command or its timeline.
export function shotView(doc: SceneDocument): SceneDocument {
  const f = doc.shot_frame
  if (!doc.shot_id || !f) throw Error('分镜缺少固定机位信息')
  const marker: Marker = {
    id: doc.shot_id,
    name: doc.title,
    frame: f.frame,
    camera_object_id: f.camera_object_id,
    ...(f.cast_refs?.length ? { cast_refs: f.cast_refs } : {}),
  }
  return { ...doc, scene: { ...doc.scene, timeline: { ...doc.scene.timeline, markers: [marker] } } }
}
export async function shotSource(
  id: string,
  shotID: string,
  revision?: string,
  signal?: AbortSignal,
  catalog?: Catalog,
) {
  if (revision) {
    // Pinned reads depend only on the immutable tuple, not on a write lease.
    const d = await shotVersion(id, { id: shotID, generation: 1 }, revision, signal)
    return prepareAttached(shotView(d))
  }
  const s = (catalog ?? (await listShots(id, signal))).items.find((s) => s.id === shotID && !s.archived)
  if (!s) throw Error('分镜已归档或移除')
  return prepareAttached(shotView(await readScene(sceneKey(id, s), signal)))
}

export async function verifySource(d: SceneDocument) {
  if (!d.shot_id) return (await readScene(d.id)).revision === d.revision
  const c = await listShots(d.id)
  return c.items.some(
    (s) => s.id === d.shot_id && !s.archived && s.generation === d.generation && s.revision === d.revision,
  )
}
