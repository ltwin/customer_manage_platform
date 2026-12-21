// One editor session owns the access switch. The model never gets a handle
// to cached pixels. Only explicit view_artwork calls enqueue an attachment.
export type VisualSource = { source: string; target?: string }
type Stamp = (scope: VisualSource) => string | undefined
type Shot = VisualSource & {
  run: string
  version: string
  stamp: string
  pixels: string
}
type Delivery = Shot & {
  id: string
  step: string
  label: string
  preview: string
  comparison?: boolean
}
const same = (a: VisualSource, b: VisualSource) => a.source === b.source && a.target === b.target
const maxShots = 8
const maxBytes = 8 << 20

export class Vision {
  private enabled = true
  private epoch = 0
  private listeners = new Set<() => void>()
  private pending: Delivery[] = []
  private sending = new Map<string, string[]>()
  private history: Delivery[] = []
  private observations = new Map<string, string>()
  forget: (ids: string[]) => void = () => {}
  subscribe = (cb: () => void) => {
    this.listeners.add(cb)
    return () => {
      this.listeners.delete(cb)
    }
  }
  getEnabled = () => this.enabled
  private notify() {
    for (const fn of this.listeners) fn()
  }
  setEnabled = (enabled: boolean) => {
    if (enabled === this.enabled) return
    this.enabled = enabled
    this.clear()
  }
  clear() {
    this.epoch++
    const ids = [...this.pending.map((d) => d.id), ...Array.from(this.sending.values()).flat()]
    this.pending = []
    this.sending.clear()
    this.history = []
    this.observations.clear()
    if (ids.length) this.forget(ids)
    this.notify()
  }
  // Disabling and then re-enabling cannot revive a capture in progress.
  guard() {
    const epoch = this.epoch
    const check = () => {
      if (!this.enabled || epoch !== this.epoch)
        throw Error('视觉访问已关闭或改变，请仅依据文字与工程参数继续。')
    }
    check()
    return check
  }
  finish(ended: (run: string) => boolean) {
    const dropped = this.pending.filter((d) => ended(d.run))
    this.pending = this.pending.filter((d) => !ended(d.run))
    const ids = dropped.map((d) => d.id)
    for (const [run, active] of this.sending) {
      if (!ended(run)) continue
      this.sending.delete(run)
      ids.push(...active)
    }
    if (ids.length) this.forget(ids)
    // Keep only the bounded local receipt gallery for completed runs.
    for (const frame of this.history) {
      if (frame.run && ended(frame.run)) {
        this.observations.delete(frame.step)
        frame.run = ''
        frame.pixels = ''
      }
    }
  }
  receipt = (step: string) => this.history.find((d) => d.step === step)
  last(run: string, scope: VisualSource) {
    return this.history.find((d) => d.run === run && same(d, scope))
  }
  previous(run: string, scope: VisualSource, pixels: string) {
    return this.history.find((d) => d.run === run && same(d, scope) && d.pixels !== pixels)
  }
  describe(run: string, stamp: Stamp, observation?: string) {
    const viewed = this.history.filter((d) => d.run === run)
    if (observation && viewed[0]) this.observations.set(viewed[0].step, observation)
    return viewed.map((d) => {
      const now = stamp(d)
      return {
        source: d.source,
        target: d.target,
        version: d.version,
        state: now === undefined ? 'unavailable' : now === d.stamp ? 'current' : 'changed',
        observation: this.observations.get(d.step),
      }
    })
  }
  hasPending(run: string, scope: VisualSource, stamp: string, compare: boolean) {
    return this.pending.some(
      (d) =>
        d.run === run &&
        same(d, scope) &&
        d.stamp === stamp &&
        (!compare || d.pixels !== d.preview || !this.previous(run, scope, d.pixels)),
    )
  }
  queue(frame: Delivery) {
    const pending = this.pending.filter((d) => d.run === frame.run)
    if (
      pending.length >= maxShots ||
      pending.reduce((n, d) => n + d.preview.length, frame.preview.length) * 0.75 > maxBytes
    )
      throw Error('本次回看已达到图片上限，请先检查已有画面。')
    this.pending.push(frame)
  }
  remove(id: string) {
    this.pending = this.pending.filter((d) => d.id !== id)
    this.forget([id])
  }
  // Only an authenticated control exchange may consume a queue. Re-check
  // the requested scope at dispatch, without revoking access on edits.
  forTurn(run: string, available: string[], stamp: Stamp) {
    const batch = this.pending.filter((d) => d.run === run)
    this.pending = this.pending.filter((d) => d.run !== run)
    const current = batch.filter((d) => this.enabled && available.includes(d.id) && stamp(d) === d.stamp)
    const ids = current.map((d) => d.id)
    this.sending.delete(run)
    if (ids.length) {
      this.sending.set(run, ids)
      for (const frame of current) {
        const last = this.last(run, frame)
        const observation = last && last.stamp === frame.stamp && this.observations.get(last.step)
        if (observation) this.observations.set(frame.step, observation)
        frame.comparison = frame.preview !== frame.pixels
        this.history.unshift(frame)
      }
      let bytes = 0
      const cut = this.history.findIndex((d, i) => {
        bytes += d.preview.length + (d.pixels === d.preview ? 0 : d.pixels.length)
        return i >= maxShots || bytes > (maxBytes * 4) / 3
      })
      if (cut >= 0) for (const old of this.history.splice(cut)) this.observations.delete(old.step)
      this.notify()
    }
    return ids
  }
}

export async function compareShots(before: string, after: string) {
  const images = await Promise.all(
    [before, after].map(async (data) => {
      const img = new Image()
      img.src = data
      await img.decode()
      return img
    }),
  )
  const canvas = document.createElement('canvas')
  const w = Math.min(768, Math.max(...images.map((img) => img.naturalWidth)))
  const h = Math.min(1024, Math.max(...images.map((img) => img.naturalHeight)))
  canvas.width = w * 2 + 4
  canvas.height = h
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#292d34'
  ctx.fillRect(0, 0, canvas.width, h)
  images.forEach((img, i) => {
    const s = Math.min(w / img.naturalWidth, h / img.naturalHeight)
    const width = img.naturalWidth * s,
      height = img.naturalHeight * s
    ctx.drawImage(img, i * (w + 4) + (w - width) / 2, (h - height) / 2, width, height)
  })
  return canvas.toDataURL('image/jpeg', 0.91)
}
