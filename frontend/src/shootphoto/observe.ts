import { MathUtils, OrthographicCamera, Quaternion, Vector3, type Camera, type Matrix4 } from 'three'
import { positionToView, positionToDoc } from '../creative-scene/space.ts'
import type { CameraView } from '../creative-scene/viewState.ts'
import { camera, type Lens } from '../shootpose/frame.ts'
import { v, xyz } from '../shootpose/body.ts'

const span = 2 * Math.tan(Math.PI / 8)
export function fromGeneral(view: CameraView): Lens {
  const target = positionToDoc(view.target)
  const dir = v(positionToDoc(view.position)).sub(v(target))
  return {
    target,
    distance: view.ortho ? 1 / (view.zoom * span) : dir.length(),
    yaw: MathUtils.radToDeg(Math.atan2(dir.x, dir.z)),
    elevation: MathUtils.radToDeg(Math.atan2(dir.y, Math.hypot(dir.x, dir.z))),
    roll: 0,
    mm: 40,
    aspect: '1:1',
  }
}
export function toGeneral(lens: Lens, ortho: boolean): CameraView {
  return {
    target: positionToView(lens.target),
    position: positionToView(camera(lens).position.toArray()),
    ortho,
    zoom: 1 / (lens.distance * span),
  }
}
export function observation(lens: Lens, ortho: boolean, aspect: number) {
  const perspective = camera(lens)
  if (!ortho) {
    perspective.fov = 45
    perspective.far = 5000
    perspective.updateProjectionMatrix()
    return perspective
  }
  const r = (lens.distance * span) / 2
  const c = new OrthographicCamera(-r * aspect, r * aspect, r, -r, -5000, 5000)
  c.position.copy(perspective.position)
  c.quaternion.copy(perspective.quaternion)
  c.updateMatrixWorld()
  return c
}
export function faceAxis(lens: Lens, dir: readonly number[]): Lens {
  const n = v(positionToDoc(dir))
  return {
    ...lens,
    roll: 0,
    yaw: MathUtils.radToDeg(Math.atan2(n.x, n.z || 0.00001)),
    elevation: 89.994 * n.y,
  }
}
export function pan(lens: Lens, c: ReturnType<typeof observation>, dx: number, dy: number) {
  const vector = new Vector3(dx, dy, 0).applyQuaternion(c.quaternion)
  return { ...lens, target: xyz(v(lens.target).add(vector)) }
}
export function allowViewport(e: KeyboardEvent) {
  return (
    !e.isComposing &&
    !e.defaultPrevented &&
    !e.repeat &&
    !(e.target as HTMLElement)?.closest?.(
      'input,textarea,select,[contenteditable],[role=menu],[role=listbox],[role=combobox],.cc-agent-panel,.cc-dialog-overlay,.cc-agent-pop,.pr-dialog',
    ) &&
    !document.querySelector(
      'dialog.ph [role=listbox],.ph-guard,dialog.pr-dialog[open],.cc-dialog-overlay, .cc-agent-shot-view',
    )
  )
}

export function sideCamera(source: Camera, root: Matrix4, width: number, height: number, flip: boolean) {
  const y = 1.09 * root.getMaxScaleOnAxis()
  const x = (y * width) / height
  const c = new OrthographicCamera(-x, x, y, -y, 0.01, 150)
  const q = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), flip ? -Math.PI / 2 : Math.PI / 2)
  c.quaternion.copy(source.quaternion).multiply(q)
  c.position
    .set(0, 0.91, 0)
    .applyMatrix4(root)
    .addScaledVector(new Vector3(0, 0, 1).applyQuaternion(c.quaternion), Math.max(3, 4 * y))
  c.updateMatrixWorld(true)
  return c
}
