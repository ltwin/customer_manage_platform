import type { PerspectiveCamera } from 'three'

// Principal point normalized in the picture, measured from its upper left.
// The prototype stores this optional metadata beside the lens in local scene revisions.
export type Principal = { x: number; y: number }
export function principalOf(camera: unknown): Principal | undefined {
  const p = (camera as { photoCenter?: Principal } | null)?.photoCenter
  return p && Number.isFinite(p.x) && Number.isFinite(p.y) ? p : undefined
}

// Temporal rendering and snapshot AA both reset view offsets. Apply the lens
// shift after every projection rebuild, independently of the sample jitter.
const original = new WeakMap<PerspectiveCamera, PerspectiveCamera['updateProjectionMatrix']>()
export function setPhotoCenter(camera: PerspectiveCamera, center?: Principal, fillX = 1, fillY = 1) {
  const update = original.get(camera) ?? camera.updateProjectionMatrix
  const x = center ? (1 - 2 * center.x) * fillX : 0
  const y = center ? (2 * center.y - 1) * fillY : 0
  if (x || y) {
    original.set(camera, update)
    camera.updateProjectionMatrix = function () {
      update.call(this)
      this.projectionMatrix.elements[8] += x
      this.projectionMatrix.elements[9] += y
      this.projectionMatrixInverse.copy(this.projectionMatrix).invert()
    }
  } else if (original.delete(camera)) {
    camera.updateProjectionMatrix = update
  }
  camera.updateProjectionMatrix()
}
