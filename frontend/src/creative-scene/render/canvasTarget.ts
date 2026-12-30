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
