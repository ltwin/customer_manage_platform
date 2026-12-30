import { CanvasTarget } from 'three/webgpu'
import type { SceneGPU } from './gpu.ts'

// Output ownership is synchronous. A frame may schedule later builds; no
// continuation may change a different view's canvas or leave it bound.
export class ViewOutput {
  readonly target: CanvasTarget
  constructor(canvas: HTMLCanvasElement) {
    this.target = new CanvasTarget(canvas)
  }
  run<T>(gpu: SceneGPU, draw: () => T): T {
    const r = gpu.renderer
    const previous = r.getCanvasTarget()
    r.setCanvasTarget(this.target)
    try {
      return draw()
    } finally {
      r.setCanvasTarget(previous)
    }
  }
  dispose() {
    this.target.dispose()
  }
}

export function installCanvasHold(renderer: SceneGPU['renderer']) {
  // A monitor or pose preview can advance between the main pass and its HUD.
  // Only a new frame on the same output may release that output's hold.
  const held = new WeakSet<CanvasTarget>()
  const skip = () => renderer.getRenderTarget() === null && held.has(renderer.getCanvasTarget())
  const render = renderer.render.bind(renderer)
  renderer.render = (scene, camera) => {
    if (!skip()) render(scene, camera)
  }
  const clear = renderer.clear.bind(renderer)
  renderer.clear = (color, depth, stencil) => {
    if (!skip()) clear(color, depth, stencil)
  }

  return {
    advance() {
      held.delete(renderer.getCanvasTarget())
    },
    hold() {
      held.add(renderer.getCanvasTarget())
    },
  }
}
