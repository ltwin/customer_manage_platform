// No pixels in React state or storage. The local service owns the approved
// JPEG. A grant identifies that exact source version for one run only.
export type Sharing = 'once' | 'task'
export type VisualSource = { source: string; target?: string }
type Grant = VisualSource & {
  id: string
  run: string
  stamp: string
  scope: Sharing
  label: string
  sent?: boolean
}
export const taskShare = '本次任务持续共享'
export const onceShare = '仅发送一次'

export class Vision {
  private grants: Grant[] = []
  private listeners = new Set<() => void>()
  private status = ''
  private stopped = new Set<string>()
  private expired = new Map<string, VisualSource[]>()
  getExpired = () => this.expired.size > 0
  stale(run: string) {
    return this.expired.get(run) ?? []
  }
  forget: (ids: string[]) => void = () => {}
  subscribe = (cb: () => void) => {
    this.listeners.add(cb)
    return () => {
      this.listeners.delete(cb)
    }
  }
  getStatus = () => this.status
  private notify() {
    const next = this.grants
      .filter((g) => g.scope === 'task')
      .map((g) => g.label + (g.target ? ' · ' + g.target : ''))
      .join('、')
    this.status = next
    for (const fn of this.listeners) fn()
  }
  private drop(test: (g: Grant) => boolean, revoke = true) {
    const ids = this.grants.filter(test).map((g) => g.id)
    if (!ids.length) return
    this.grants = this.grants.filter((g) => !ids.includes(g.id))
    if (revoke) this.forget(ids)
    this.notify()
  }
  clear() {
    this.expired.clear()
    this.drop(() => true)
    this.stopped.clear()
    this.notify()
  }
  stop = () => {
    for (const g of this.grants) if (g.scope === 'task') this.stopped.add(g.run)
    for (const id of this.stopped) this.expired.delete(id)
    this.drop((g) => this.stopped.has(g.run))
  }
  finish(ended: (run: string) => boolean) {
    const before = this.expired.size
    for (const id of this.expired.keys()) if (ended(id)) this.expired.delete(id)
    this.drop((g) => ended(g.run))
    if (before !== this.expired.size) this.notify()
    for (const id of this.stopped) if (ended(id)) this.stopped.delete(id)
  }
  isStopped(run: string) {
    return this.stopped.has(run)
  }
  approve(grant: Grant) {
    if (this.stopped.has(grant.run)) throw Error('创作者已停止本任务的图片共享')
    const stale = this.stale(grant.run).filter((g) => g.source !== grant.source || g.target !== grant.target)
    if (stale.length) this.expired.set(grant.run, stale)
    else this.expired.delete(grant.run)
    this.grants.push(grant)
    this.notify()
  }
  remove(id: string) {
    this.drop((g) => g.id === id)
  }
  shared(run: string) {
    return this.grants
      .filter((g) => g.run === run && !g.sent)
      .map(({ source, target, scope }) => ({ source, target, scope }))
  }
  prune(current: (s: VisualSource) => string | undefined) {
    this.drop((g) => {
      if (g.stamp === current(g)) return false
      if (!g.sent) this.expired.set(g.run, [...this.stale(g.run), { source: g.source, target: g.target }])
      return true
    })
  }
  // Called only by the private control channel, never by read_workspace.
  forTurn(run: string, available?: string[]) {
    this.drop((g) => g.run === run && (!!g.sent || (!!available && !available.includes(g.id))), false)
    const active = this.grants.filter((g) => g.run === run)
    for (const g of active) if (g.scope === 'once') g.sent = true
    return active.map((g) => g.id)
  }
}
