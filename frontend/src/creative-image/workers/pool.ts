import { comparisonBudget, comparisonBytes, type PixelDifference, type PixelMerge, type PixelMergeResult } from './pixelResolution.ts'
import type { BucketInput } from './bucket.ts'
import type { Selection, SelectionCommand, SelectSize } from '../state/selection.ts'
import type {
  OpfsCleanKey,
  OpfsDirtyEntry,
  OpfsDirtyKey,
  OpfsDirtyOpMeta,
  PixelFormat,
  TileWorkerRequest,
  TileWorkerResponse,
} from './protocol.ts'

export type TaskPriority = 0 | 1 | 2 // 0 = visible HD tile, 1 = prefetch ring, 2 = background save/OPFS

export type TaskEpoch = {
  deviceEpoch?: number
  revisionEpoch?: number
  manifestRootID?: string
}

type WorkerRequestBody = TileWorkerRequest extends infer R
  ? R extends TileWorkerRequest
    ? Omit<R, 'id'>
    : never
  : never

type DecodeTileSuccess = Extract<TileWorkerResponse, { ok: true; op: 'decodeTile' | 'fetchAndDecodeTile' }>
type VoidOpSuccess = Extract<
  TileWorkerResponse,
  { ok: true; op: 'cacheViewportMip' | 'putOpfsDirty' | 'putOpfsOpMeta' | 'deleteOpfsOperation' | 'clearAccountCleanCache' }
>

type PendingTask = {
  id: number
  priority: TaskPriority
  distanceSq: number
  epoch: TaskEpoch
  request: TileWorkerRequest
  transfer: Transferable[]
  resolve: (value: TileWorkerResponse) => void
  reject: (reason: unknown) => void
}

type WorkerSlot = {
  worker: Worker
  busy: PendingTask | null
}

export class StaleEpochError extends Error {
  readonly stale = true
  constructor(reason = 'Task superseded by newer epoch') {
    super(reason)
  }
}

export type WorkerFactory = () => Worker

function defaultWorkerFactory(): Worker {
  return new Worker(new URL('./tileWorker.ts', import.meta.url), { type: 'module' })
}

/**
 * Dynamic 1–8 parallel ES Module Web Worker pool for tile codec & OPFS I/O.
 * Prioritizes visible HD tiles by distance to viewport center and discards
 * stale results from superseded device/revision epochs.
 */
export class TileWorkerPool {
  private readonly factory: WorkerFactory
  private targetWorkers: number
  private readonly slots: WorkerSlot[] = []
  private readonly queue: PendingTask[] = []
  private nextID = 1
  private deviceEpoch = 1
  private revisionEpoch = 1
  private disposed = false

  constructor(workerCount: number, factory: WorkerFactory = defaultWorkerFactory) {
    this.factory = factory
    this.targetWorkers = Math.max(1, Math.min(8, Math.round(workerCount)))
    this.ensureWorkers()
  }

  get workerCount(): number {
    return this.targetWorkers
  }

  get currentDeviceEpoch(): number {
    return this.deviceEpoch
  }

  get currentRevisionEpoch(): number {
    return this.revisionEpoch
  }

  setWorkerCount(count: number): void {
    const next = Math.max(1, Math.min(8, Math.round(count)))
    if (next === this.targetWorkers || this.disposed) return
    this.targetWorkers = next
    this.ensureWorkers()
    this.trimIdleWorkers()
    this.drain()
  }

  bumpDeviceEpoch(nextEpoch?: number): number {
    if (nextEpoch !== undefined) {
      if (nextEpoch <= this.deviceEpoch) return this.deviceEpoch
      this.deviceEpoch = nextEpoch
    } else {
      this.deviceEpoch += 1
    }
    this.pruneStaleQueue()
    return this.deviceEpoch
  }

  bumpRevisionEpoch(nextEpoch?: number): number {
    if (nextEpoch !== undefined) {
      if (nextEpoch <= this.revisionEpoch) return this.revisionEpoch
      this.revisionEpoch = nextEpoch
    } else {
      this.revisionEpoch += 1
    }
    this.pruneStaleQueue()
    return this.revisionEpoch
  }

  private isEpochStale(epoch: TaskEpoch): boolean {
    if (epoch.deviceEpoch !== undefined && epoch.deviceEpoch !== this.deviceEpoch) return true
    if (epoch.revisionEpoch !== undefined && epoch.revisionEpoch !== this.revisionEpoch) return true
    return false
  }

  private pruneStaleQueue(): void {
    for (let i = this.queue.length - 1; i >= 0; i--) {
      const task = this.queue[i]!
      if (this.isEpochStale(task.epoch)) {
        this.queue.splice(i, 1)
        task.reject(new StaleEpochError())
      }
    }
  }

  private ensureWorkers(): void {
    if (this.disposed) return
    while (this.slots.length < this.targetWorkers) {
      const worker = this.factory()
      const slot: WorkerSlot = { worker, busy: null }
      worker.onmessage = (event: MessageEvent<TileWorkerResponse>) => {
        this.onMessage(slot, event.data)
      }
      worker.onerror = (event: ErrorEvent) => {
        this.onError(slot, event.message || 'Tile worker error')
      }
      this.slots.push(slot)
    }
  }

  private trimIdleWorkers(): void {
    for (let i = this.slots.length - 1; i >= 0 && this.slots.length > this.targetWorkers; i--) {
      if (this.slots[i]!.busy === null) {
        this.slots[i]!.worker.terminate()
        this.slots.splice(i, 1)
      }
    }
  }

  private onMessage(slot: WorkerSlot, msg: TileWorkerResponse): void {
    const task = slot.busy
    slot.busy = null
    if (task && task.id === msg.id) {
      if (this.isEpochStale(task.epoch)) {
        task.reject(new StaleEpochError())
      } else if (!msg.ok) {
        task.reject(new Error(msg.error))
      } else {
        task.resolve(msg)
      }
    }
    this.trimIdleWorkers()
    this.drain()
  }

  private onError(slot: WorkerSlot, message: string): void {
    const task = slot.busy
    slot.busy = null
    const idx = this.slots.indexOf(slot)
    if (idx !== -1) {
      slot.worker.terminate()
      this.slots.splice(idx, 1)
    }
    if (task) task.reject(new Error(message))
    if (!this.disposed) {
      this.ensureWorkers()
      this.drain()
    }
  }

  private drain(): void {
    if (this.disposed) return
    while (this.queue.length > 0) {
      const free = this.slots.find((s) => s.busy === null)
      if (!free) return
      const task = this.queue.shift()!
      if (this.isEpochStale(task.epoch)) {
        task.reject(new StaleEpochError())
        continue
      }
      free.busy = task
      free.worker.postMessage(task.request, task.transfer)
    }
  }

  private enqueue<T extends TileWorkerResponse>(
    request: WorkerRequestBody,
    options: { priority?: TaskPriority; distanceSq?: number; epoch?: TaskEpoch; transfer?: Transferable[] } = {},
  ): Promise<T> {
    if (this.disposed) {
      return Promise.reject(new Error('TileWorkerPool 已释放'))
    }
    const epoch = options.epoch ?? {}
    if (this.isEpochStale(epoch)) {
      return Promise.reject(new StaleEpochError())
    }
    const id = this.nextID++
    const fullRequest = { ...request, id } as TileWorkerRequest
    return new Promise<T>((resolve, reject) => {
      const task: PendingTask = {
        id,
        priority: options.priority ?? 1,
        distanceSq: options.distanceSq ?? 0,
        epoch,
        request: fullRequest,
        transfer: options.transfer ?? [],
        resolve: resolve as (v: TileWorkerResponse) => void,
        reject,
      }
      // Maintain priority then distanceSq ordering.
      let insertAt = this.queue.length
      for (let i = 0; i < this.queue.length; i++) {
        const cur = this.queue[i]!
        if (
          task.priority < cur.priority ||
          (task.priority === cur.priority && task.distanceSq < cur.distanceSq)
        ) {
          insertAt = i
          break
        }
      }
      this.queue.splice(insertAt, 0, task)
      this.ensureWorkers()
      this.drain()
    })
  }

  select(old: Selection | null, size: SelectSize, command: SelectionCommand, signal?: AbortSignal): Promise<Selection> {
    if (signal?.aborted) return Promise.reject(signal.reason)
    const id = this.nextID
    const result = this.enqueue<Extract<TileWorkerResponse, { op: 'select' }>>(
      { op: 'select', old, size, command }, { priority: 0 },
    ).then((reply) => reply.result)
    return this.abortTask(id, result, signal)
  }

  private abortTask<T>(id: number, result: Promise<T>, signal?: AbortSignal): Promise<T> {
    if (!signal) return result
    // CPU-only selections and bucket fills can be terminated. A network read
    // may share its worker with pending OPFS writes, so cancel just its fetch.
    const abort = () => {
      const index = this.queue.findIndex((item) => item.id === id)
      if (index >= 0) this.queue.splice(index, 1)[0]!.reject(signal.reason)
      const slot = this.slots.find((item) => item.busy?.id === id)
      if (slot?.busy?.request.op === 'fetchAndDecodeTile') {
        slot.worker.postMessage({ op: 'cancelFetch', id } satisfies TileWorkerRequest)
      } else if (slot) {
        const op = slot.busy?.request.op
        this.onError(slot, op === 'bucket' ? '油漆桶计算已中止' : op === 'select' ? '选区计算已中止' : '分块比较已中止')
      }
    }
    signal.addEventListener('abort', abort, { once: true })
    return result.finally(() => signal.removeEventListener('abort', abort))
  }

  // Reserve the result and source copies before queueing so multiple previews
  // cannot fan out across the pool and exceed the comparison memory limit.
  private pendingComparisonBytes = 0

  private async compare(input: PixelMerge | PixelDifference, signal?: AbortSignal) {
    signal?.throwIfAborted()
    const bytes = comparisonBytes(input)
    if (this.pendingComparisonBytes + bytes > comparisonBudget) throw new Error('超出分块比较预算')
    this.pendingComparisonBytes += bytes
    try {
      const transfer: ArrayBuffer[] = []
      const copy = (src: Uint8Array) => {
        const bytes = new Uint8Array(src)
        transfer.push(bytes.buffer)
        return bytes
      }
      const { width, height, format } = input
      const source = { width, height, format, base: copy(input.base),
        protectedMask: input.protectedMask && copy(input.protectedMask) }
      const id = this.nextID
      const request: WorkerRequestBody = 'proposal' in input
        ? { op: 'resolvePixels', input: { ...source, proposal: copy(input.proposal), head: copy(input.head),
          region: input.region && copy(input.region) } }
        : { op: 'accumulateChanges', input: { ...source, intermediate: copy(input.intermediate) } }
      const result = this.enqueue<Extract<TileWorkerResponse, { op: 'resolvePixels' | 'accumulateChanges' }>>(
        request, { priority: 1, transfer },
      )
      return await this.abortTask(id, result, signal)
    } finally {
      this.pendingComparisonBytes -= bytes
    }
  }

  async resolvePixels(input: PixelMerge, signal?: AbortSignal): Promise<PixelMergeResult> {
    const result = await this.compare(input, signal)
    if (result.op !== 'resolvePixels') throw new Error('分块比较响应无效')
    return result.result
  }

  async accumulateChanges(input: PixelDifference, signal?: AbortSignal): Promise<Uint8Array> {
    const result = await this.compare(input, signal)
    if (result.op !== 'accumulateChanges') throw new Error('分块比较响应无效')
    return result.result
  }

  /** Consumes the caller's source copies. Selection buffers remain live in the editor. */
  bucket(input: BucketInput, signal?: AbortSignal): Promise<Map<number, Uint8Array>> {
    if (signal?.aborted) return Promise.reject(signal.reason)
    const id = this.nextID
    const unique = new Set<ArrayBuffer>()
    for (const tile of input.tiles.values()) {
      if (tile.buffer instanceof ArrayBuffer) unique.add(tile.buffer)
    }
    const result = this.enqueue<Extract<TileWorkerResponse, { op: 'bucket' }>>(
      { op: 'bucket', input }, { priority: 0, transfer: [...unique] },
    ).then((reply) => reply.result)
    return this.abortTask(id, result, signal)
  }

  /** Compress a cache miss whose raw pixels were already hashed before lookup. */
  compressTile(pixels: Uint8Array, width: number, height: number, format: PixelFormat = 'rgba8'): Promise<Uint8Array> {
    const copy = pixels.slice()
    return this.enqueue<Extract<TileWorkerResponse, { ok: true; op: 'compressTile' }>>(
      { op: 'compressTile', pixels: copy, width, height, format },
      { priority: 2, transfer: [copy.buffer] },
    ).then((r) => r.wire)
  }

  encodeTile(
    pixels: Uint8Array,
    width: number,
    height: number,
    format: PixelFormat,
    opfs?: OpfsDirtyKey,
    priority: TaskPriority = 2,
  ): Promise<{ wire: Uint8Array; sha256: string; declaredSize: number }> {
    const copy = pixels.slice()
    return this.enqueue<Extract<TileWorkerResponse, { ok: true; op: 'encodeTile' }>>(
      { op: 'encodeTile', pixels: copy, width, height, format, opfs },
      { priority, transfer: [copy.buffer] },
    ).then((r) => ({ wire: r.wire, sha256: r.sha256, declaredSize: r.declaredSize }))
  }

  decodeTile(
    wire: Uint8Array,
    options: {
      expectedWidth?: number
      expectedHeight?: number
      expectedFormat?: PixelFormat
      cleanCache?: OpfsCleanKey
      priority?: TaskPriority
      distanceSq?: number
      epoch?: TaskEpoch
    } = {},
  ): Promise<{ pixels: Uint8Array; width: number; height: number; format: PixelFormat; sha256: string; fromCleanCache: boolean }> {
    const copy = wire.slice()
    return this.enqueue<DecodeTileSuccess>(
      {
        op: 'decodeTile',
        wire: copy,
        expectedWidth: options.expectedWidth,
        expectedHeight: options.expectedHeight,
        expectedFormat: options.expectedFormat,
        cleanCache: options.cleanCache,
      },
      {
        priority: options.priority ?? 0,
        distanceSq: options.distanceSq ?? 0,
        epoch: options.epoch,
        transfer: [copy.buffer],
      },
    ).then((r) => ({
      pixels: r.pixels,
      width: r.width,
      height: r.height,
      format: r.format,
      sha256: r.sha256,
      fromCleanCache: r.fromCleanCache,
    }))
  }

  fetchAndDecodeTile(
    url: string | null,
    options: {
      expectedWidth?: number
      expectedHeight?: number
      expectedFormat?: PixelFormat
      cleanCache?: OpfsCleanKey
      downsampleMip?: number
      signal?: AbortSignal
      priority?: TaskPriority
      distanceSq?: number
      epoch?: TaskEpoch
    } = {},
  ): Promise<{ pixels: Uint8Array; width: number; height: number; format: PixelFormat; sha256: string; fromCleanCache: boolean }> {
    const { signal } = options
    if (signal?.aborted) return Promise.reject(signal.reason)
    const id = this.nextID
    const result = this.enqueue<DecodeTileSuccess>(
      {
        op: 'fetchAndDecodeTile',
        url,
        expectedWidth: options.expectedWidth,
        expectedHeight: options.expectedHeight,
        expectedFormat: options.expectedFormat,
        cleanCache: options.cleanCache,
        downsampleMip: options.downsampleMip,
      },
      {
        priority: options.priority ?? 0,
        distanceSq: options.distanceSq ?? 0,
        epoch: options.epoch,
      },
    ).then((r) => ({
      pixels: r.pixels,
      width: r.width,
      height: r.height,
      format: r.format,
      sha256: r.sha256,
      fromCleanCache: r.fromCleanCache,
    }))
    return this.abortTask(id, result, signal)
  }

  // Imported viewport data is already reduced. Bound the copies waiting
  // behind foreground work and never transfer a live raster's backing buffer.
  private pendingMipBytes = 0

  cacheViewportMip(key: OpfsCleanKey & { mip: number }, pixels: Uint8Array,
    width: number, height: number, format: PixelFormat): void {
    const bytes = pixels.byteLength
    if (key.mip < 2 || this.pendingMipBytes + bytes > 8 * 1024 * 1024) return
    this.pendingMipBytes += bytes
    const copy = pixels.slice()
    void this.enqueue<VoidOpSuccess>(
      { op: 'cacheViewportMip', key, pixels: copy, width, height, format },
      { priority: 2, transfer: [copy.buffer] },
    ).catch(() => {}).finally(() => { this.pendingMipBytes -= bytes })
  }

  putOpfsDirty(key: OpfsDirtyKey, wire: Uint8Array): Promise<void> {
    const copy = wire.slice()
    return this.enqueue<VoidOpSuccess>(
      { op: 'putOpfsDirty', key, wire: copy },
      { priority: 2, transfer: [copy.buffer] },
    ).then(() => undefined)
  }

  putOpfsOpMeta(
    accountID: string,
    documentID: string,
    tabSessionID: string,
    operationID: string,
    meta: OpfsDirtyOpMeta,
  ): Promise<void> {
    return this.enqueue<VoidOpSuccess>(
      { op: 'putOpfsOpMeta', accountID, documentID, tabSessionID, operationID, meta },
      { priority: 2 },
    ).then(() => undefined)
  }

  getOpfsDirty(key: OpfsDirtyKey): Promise<Uint8Array | null> {
    return this.enqueue<Extract<TileWorkerResponse, { ok: true; op: 'getOpfsDirty' }>>(
      { op: 'getOpfsDirty', key },
      { priority: 1 },
    ).then((r) => r.wire)
  }

  deleteOpfsOperation(
    accountID: string,
    documentID: string,
    tabSessionID: string,
    operationID: string,
  ): Promise<void> {
    return this.enqueue<VoidOpSuccess>(
      { op: 'deleteOpfsOperation', accountID, documentID, tabSessionID, operationID },
      { priority: 2 },
    ).then(() => undefined)
  }

  listOpfsDirty(
    accountID: string,
    documentID: string,
    tabSessionID?: string,
  ): Promise<OpfsDirtyEntry[]> {
    return this.enqueue<Extract<TileWorkerResponse, { ok: true; op: 'listOpfsDirty' }>>(
      { op: 'listOpfsDirty', accountID, documentID, tabSessionID },
      { priority: 1 },
    ).then((r) => r.entries)
  }

  clearAccountCleanCache(accountID: string): Promise<void> {
    return this.enqueue<VoidOpSuccess>(
      { op: 'clearAccountCleanCache', accountID },
      { priority: 2 },
    ).then(() => undefined)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    while (this.queue.length > 0) {
      this.queue.shift()!.reject(new Error('TileWorkerPool 已关闭'))
    }
    for (const slot of this.slots) {
      if (slot.busy) slot.busy.reject(new Error('TileWorkerPool 已关闭'))
      slot.worker.terminate()
    }
    this.slots.length = 0
  }
}
