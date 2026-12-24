import type { StrokeCoverage } from './strokeCoverage.ts'
import type { Selection } from './selection.ts'
import type { DecodedTileSlice } from './imageDecode.ts'

export type StrokeEnd = 'up' | 'window-blur' | 'pointer-cancel' | 'capture-timeout'

// Coordinates stay relative to the pen-down grid. An earlier pen-up can move
// the manifest origin by whole cells before this readback reaches the head.
export type StrokePatch = {
  coverage?: StrokeCoverage
  x: number
  y: number
  edge: 256 | 512
  tiles: readonly DecodedTileSlice[]
  read?: (id: string) => Promise<Uint8Array>
  baked?: readonly DecodedTileSlice[]
}

// One full undo window plus a small margin for readback and admission.
export const MAX_PENDING_STROKES = 128

type Readback = Promise<StrokePatch | null>

export type StrokeTicket = {
  readonly sequence: number
  /** A preceding history step changes the source, even on the very same cell. */
  readonly ready?: Promise<void>
  readonly restoredSelection?: Selection | null
  readonly appliedEpoch?: number
  /** Releases the GPU lease even on disposal. A recoverable failure keeps it. */
  readonly settled: Promise<void>
  cancel(): void
  seal(result: Readback, retry?: () => Readback): Promise<void>
}

export type StrokeTarget = {
  readRevision?: string
  layerID: string
  mask: boolean
  roots: string[]
  predecessor?: string
  restoredSelection?: Selection | null
  appliedEpoch?: number
}

function completion() {
  let resolve!: () => void
  let reject!: (error: unknown) => void
  const promise = new Promise<void>((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}

type Pending = {
  target: StrokeTarget
  settled: Promise<void>
  release: () => void
  following?: { run: () => Promise<void>; abort: () => void }[]
  attempt?: ReturnType<typeof completion>
  retry?: () => Readback
  replayFailure?: boolean
  result?: { patch: StrokePatch | null } | { error: unknown }
}

// Readbacks run concurrently. Only the contiguous ready prefix may change
// history. Rejection handlers are attached on seal, even for distant followers.
export class StrokeQueue {
  private sequence = 0
  private readonly pending: Pending[] = []
  private running = false
  private boundary?: Pending
  private readonly apply: (target: StrokeTarget, patch: StrokePatch) => Promise<void>
  private readonly changed: () => void
  error: Error | null = null

  constructor(apply: StrokeQueue['apply'], changed: () => void) {
    this.apply = apply
    this.changed = changed
  }

  get size() { return this.pending.length }
  get active() { return this.size > 0 && !this.pending.at(-1)?.attempt }
  get sealed() { return !!this.pending[0]?.attempt }
  get targets() { return this.pending.map(({ target }) => target) }

  // Attach a history action to the last pen known *now*. Waiting for a
  // changing queue in the UI would let a later pen overtake the action.
  afterPen<T>(action: () => Promise<T>, changesSource = true): Promise<T> {
    const last = this.pending.at(-1)
    if (!last?.attempt) return action()
    if (this.error) return Promise.reject(this.error)
    if (changesSource) this.boundary = last
    const following = last.following ??= []
    return new Promise<T>((resolve, reject) => {
      following.push({
        run: async () => {
          try { resolve(await action()) } catch (error) { reject(error) }
        },
        abort: () => reject(new Error('会话已关闭')),
      })
    })
  }

  // A pen captured while a history step was waiting still sees the old
  // selection in React. Only that step's followers need the restored one.
  restoreSelection(selection: Selection | null) {
    for (let i = 1; i < this.pending.length; i++) this.pending[i]!.target.restoredSelection = selection
  }

  begin(target: StrokeTarget): StrokeTicket {
    if (this.active) throw new Error('上一笔尚未抬起')
    if (this.error) throw this.error
    if (this.size >= MAX_PENDING_STROKES) throw new Error('待保存的笔迹过多，请稍后再画')
    const { promise: settled, resolve: release } = completion()
    const ready = this.boundary?.settled
    const entry: Pending = { target, release, settled }
    const sequence = ++this.sequence
    this.pending.push(entry)
    this.changed()
    return {
      sequence, settled, ready,
      get appliedEpoch() { return target.appliedEpoch },
      get restoredSelection() { return target.restoredSelection },
      cancel: () => {
        if (this.pending.at(-1) === entry && !entry.attempt) this.cancelActive()
      },
      seal: (read, retry) => {
        if (this.pending.at(-1) !== entry || entry.attempt) {
          void read.catch(() => {})
          return Promise.reject(new Error('笔迹已结束'))
        }
        entry.retry = retry
        entry.attempt = completion()
        this.receive(entry, read)
        this.changed()
        return entry.attempt.promise
      },
    }
  }

  cancelActive() {
    if (!this.active) return
    this.pending.pop()!.release()
    this.changed()
  }

  async flush() {
    await Promise.all(this.pending.map((entry) => entry.attempt?.promise))
  }

  dispose() {
    this.boundary = undefined
    for (const entry of this.pending.splice(0)) {
      for (const next of entry.following ?? []) next.abort()
      entry.attempt?.reject(new Error('会话已关闭'))
      entry.release()
    }
  }

  retry() {
    const entry = this.pending[0]
    if (!this.error || !entry?.result) return
    this.error = null
    entry.attempt = completion()
    // The original seal caller already received the failure. A fresh flush
    // observes this attempt and the snapshot exposes errors to a new viewer.
    void entry.attempt.promise.catch(() => {})
    // A lost device often rejects every in-flight read. Replay failures
    // individually at the head so each follower can read its predecessor.
    // Already successful immutable readbacks remain valid.
    for (const item of this.pending) item.replayFailure = !!item.attempt
    this.changed()
    void this.drain()
  }

  private receive(entry: Pending, read: Readback) {
    void read.then(
      (patch) => { entry.result = { patch } },
      (error: unknown) => { entry.result = { error } },
    ).then(() => this.drain())
  }

  private async drain() {
    if (this.running || this.error || !this.pending[0]?.result) return
    this.running = true
    try {
      while (this.pending[0]?.result) {
        const entry = this.pending[0]
        const result = entry.result!
        try {
          if ('error' in result) {
            if (!entry.replayFailure || !entry.retry) throw result.error
            entry.replayFailure = false
            entry.result = undefined
            this.receive(entry, Promise.resolve().then(entry.retry))
            return
          }
          if (result.patch?.tiles.length || result.patch?.coverage) await this.apply(entry.target, result.patch)
        } catch (error) {
          if (this.pending[0] !== entry) return
          this.error = error instanceof Error ? error : new Error(String(error))
          entry.attempt!.reject(this.error)
          return
        }
        if (this.pending[0] !== entry) return
        // An action can synchronously enqueue another action or dispose us.
        if (entry.following) for (const next of entry.following) {
          await next.run()
          if (this.pending[0] !== entry) return
        }
        if (this.boundary === entry) this.boundary = undefined
        this.pending.shift()
        entry.result = undefined
        entry.retry = undefined
        entry.release()
        entry.attempt!.resolve()
      }
    } finally {
      this.running = false
      this.changed()
      // A discarded trial may have been replaced while its last raster was
      // hashing. Wake the new, already-sealed pen without reusing its ID.
      if (this.pending[0]?.result && !this.error) void this.drain()
    }
  }
}
