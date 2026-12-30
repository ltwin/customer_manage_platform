import { createStore } from 'zustand/vanilla'
import type { Camera, Scene, PerspectiveCamera, OrthographicCamera } from 'three'
import type { EvaluatedScene, SceneDocument } from './api.ts'
import type { EditorStore } from './state/sceneStore.ts'
import { docToView } from './space.ts'
import type { SceneGPU } from './render/gpu.ts'

// The editor owns the DOM node and the one R3F root. Tools borrow its surface.
// Only the frame being shown is published here, never another undoable document.
export type StageFrame = {
  slot: HTMLElement
  token: object
  moving: boolean
  scene: EvaluatedScene
  models: SceneDocument['models']
  eye: Camera
  grid: boolean
  equipment: boolean
  ink: boolean
  active: string
  through?: string
  meterCamera?: string
  shown: () => void
}
export type ViewDevice = { generation: number; scene: Scene; gpu: SceneGPU; camera: Camera; redraw: () => void }
export const vacant = createStore<StageFrame | null>(() => null)
export function createViewportSession(ui: EditorStore) {
  const frame = createStore<StageFrame | null>(() => null)
  const device = createStore<ViewDevice | null>(() => null)
  const observers = new Set<() => void>()
  return {
    frame,
    device,
    targetPick: createStore<{owner: string; field:'target'|'focus'} | null>(()=>null),
    afterDraw: new Set<() => void>(),
    generation: 0,
    ui,
    presented: undefined as object | undefined,
    present(token: object) {
      if (this.presented === token) return
      this.presented = token
      for (const notify of observers) notify()
    },
    subscribeView(notify: () => void) {
      observers.add(notify)
      return () => {
        observers.delete(notify)
      }
    },
  }
}
export type ViewportSession = ReturnType<typeof createViewportSession>

// The pose tools express their rays in document space. Apply the change of
// basis once; preserve the exact film offset, crop and orthographic scale.
export function applyViewCamera(target: Camera, source: Camera) {
  target.position.copy(source.position).applyQuaternion(docToView)
  target.quaternion.copy(source.quaternion).premultiply(docToView)
  const to = target as PerspectiveCamera | OrthographicCamera
  const from = source as PerspectiveCamera | OrthographicCamera
  to.near = from.near
  to.far = from.far
  // CameraControls and temporal jitter may write to the crop. Do not
  // alias the photographer's camera or inherit a previous off-axis shot.
  to.view = from.view && { ...from.view }
  if ('isPerspectiveCamera' in to && 'isPerspectiveCamera' in from) {
    to.fov = from.fov
    to.aspect = from.aspect
    to.zoom = from.zoom
    to.filmGauge = from.filmGauge
    to.filmOffset = from.filmOffset
  }
  if ('isOrthographicCamera' in to && 'isOrthographicCamera' in from) {
    to.left = from.left
    to.right = from.right
    to.top = from.top
    to.bottom = from.bottom
    to.zoom = from.zoom
  }
  to.updateProjectionMatrix()
  target.updateMatrixWorld()
}
