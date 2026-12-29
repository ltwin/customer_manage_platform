import type { Lens } from '../shootpose/frame.ts'

type Paint = (lens: Lens, canvas: HTMLCanvasElement) => void
// The camera shelf asks the live working viewport for a contact sheet of the
// current set. Keep it independent of GI capture and render only visible tiles.
export class ContactSheet {
  private slots = new Map<HTMLCanvasElement, Lens>()
  private queue = new Set<HTMLCanvasElement>()
  private source?: object
  private draw?: Paint
  private request = 0
  private timer = 0
  private busy = false
  pause(value: boolean) {
    this.busy = value
    if (!value) this.schedule()
  }

  attach(canvas: HTMLCanvasElement, lens: Lens) {
    this.slots.set(canvas, lens)
    this.queue.add(canvas)
    this.schedule()
    return () => {
      this.queue.delete(canvas)
      this.slots.delete(canvas)
    }
  }
  bind(source: object, draw: Paint) {
    if (source === this.source) return
    this.draw = draw
    this.source = source
    this.queue = new Set(this.slots.keys())
    for (const tile of this.queue) tile.dataset.ready = 'pending'
    if (this.request) cancelAnimationFrame(this.request)
    window.clearTimeout(this.timer)
    this.request = 0
    this.timer = window.setTimeout(() => {
      this.timer = 0
      this.schedule()
    }, 120)
  }
  private schedule() {
    if (this.busy || !this.draw || !this.queue.size || this.timer || this.request) return
    this.request = requestAnimationFrame(() => {
      this.request = 0
      if (this.busy) return
      const canvas = this.queue.values().next().value
      if (!canvas || !this.draw) return
      this.queue.delete(canvas)
      const lens = this.slots.get(canvas)
      if (lens && canvas.isConnected) {
        try {
          this.draw(lens, canvas)
          canvas.dataset.ready = 'true'
        } catch {
          canvas.dataset.ready = 'failed'
        }
      }
      this.schedule()
    })
  }
  detach() {
    cancelAnimationFrame(this.request)
    window.clearTimeout(this.timer)
    this.request = this.timer = 0
    this.draw = undefined
    this.source = undefined
    this.queue.clear()
  }
}
