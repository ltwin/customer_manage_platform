import type { SceneObject } from '../creative-scene/api.ts'
import { Matrix3, Raycaster, Vector3, type Camera, type Object3D, type Vector2 } from 'three'
import { docToView } from '../creative-scene/space.ts'
import { shownPosables } from '../creative-scene/rig/pose.ts'
import { ASIDE_LAYER } from '../creative-scene/render/sceneRenderer.ts'
import { aimRaycaster } from '../creative-scene/objects/pickLines.ts'
import { ghostOf } from '../creative-scene/placement/raycast.ts'
import type { ViewportSession } from '../creative-scene/viewportSession.ts'
import { hitRegion } from './skinPick.ts'

const viewToDoc = docToView.clone().invert()
function owner(o: Object3D) {
  let id: string | undefined
  for (let p: Object3D | null = o; p; p = p.parent) {
    if (!p.visible) return
    if (!id && typeof p.userData.objectID === 'string') id = p.userData.objectID
  }
  return id
}
export class WorkplacePicker {
  private ray = new Raycaster()
  private session: ViewportSession
  constructor(session: ViewportSession) {
    this.session = session
  }
  pick(c: Camera, ndc: Vector2, surfaces = false) {
    return this.hits(c, ndc, surfaces, true)[0]
  }
  hits(_c: Camera, ndc: Vector2, surfaces = false, first = false, panel?: { objects: SceneObject[]; slot: HTMLElement }) {
    const host = this.session.device.getState()
    const f = panel ?? this.session.frame.getState()
    if (!f || !host) return []
    const { slot } = f
    const size = { width: slot.clientWidth, height: slot.clientHeight }
    const rc = this.ray
    rc.layers.set(0)
    if (!surfaces) rc.layers.enable(ASIDE_LAYER)
    // Use the displayed meshes, their accelerated pose raycasts, and the
    // native line-pick tolerance. Only positions/normals leave view space.
    aimRaycaster(rc, host.camera, ndc, size, surfaces)
    host.scene.updateMatrixWorld(true)
    const result: { id: string; point: Vector3; normal?: Vector3; part?: string }[] = []
    for (const hit of rc.intersectObjects(host.scene.children, true)) {
      const id = owner(hit.object)
      if (!id || ghostOf(hit.object)) continue
      const o = ("objects" in f ? f.objects : f.scene.objects).find((obj) => obj.id === id)
      if (!o || o.kind === 'group' || o.kind === 'volume') continue
      if (surfaces && (o.camera || o.light)) continue
      if (!surfaces && o.primitive && (o.primitive.builtin === 'ground@1' || o.locked)) continue
      const rig = shownPosables.getState()[id]
      const part = rig && hitRegion(rig, hit)
      if (result.some((it) => it.id === id && it.part === part)) continue
      const normal = hit.face?.normal
        .clone()
        .applyMatrix3(new Matrix3().getNormalMatrix(hit.object.matrixWorld))
        .normalize()
      if (normal && normal.dot(rc.ray.direction) > 0) normal.negate()
      result.push({
        id,
        part,
        point: hit.point.clone().applyQuaternion(viewToDoc),
        normal: normal?.applyQuaternion(viewToDoc),
      })
      if (first) break
    }
    return result
  }
}
