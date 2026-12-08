import { ApiError } from '../../api/transport.ts'
import type {
  CommandReceipt,
  DocumentCommandPayload,
  ImageBounds,
  ImageDocument,
  ImageLayer,
  ImageManifest,
  ImagePreviewResult,
  ImageState,
  RevisionItem,
  RevisionPage,
  RevisionView,
} from '../api.ts'
import { generateLayerID } from '../api.ts'
import {
  applyImageOps,
  applyUnitViewPatch,
  cloneImageState,
  collectManifestRootIDs,
  expectedMapForUnits,
  isPixelOperation,
  nextOrderInParent,
  touchedUnitsForOps,
  type ImageOperation,
} from './apply.ts'
import { buildInverseOps, OwnUndoStack } from './undo.ts'
import type { OpfsDirtyEntry, OpfsDirtyKey, OpfsDirtyOpMeta } from '../workers/protocol.ts'

export const TAB_SESSION_STORAGE_KEY = 'creative-image-tab-session-id:v1'

export type TabSessionStorage = Pick<Storage, 'getItem' | 'setItem'>

/**
 * Returns a stable per-tab session ID persisted in sessionStorage so that
 * page reloads and React StrictMode remounts recover the same tab's OPFS
 * dirty tiles while two distinct browser tabs remain strictly isolated.
 */
export function resolveTabSessionID(storage?: TabSessionStorage | null): string {
  const target =
    storage !== undefined
      ? storage
      : (() => {
          try {
            return typeof globalThis.sessionStorage !== 'undefined' ? globalThis.sessionStorage : null
          } catch {
            return null
          }
        })()
  try {
    const existing = target?.getItem(TAB_SESSION_STORAGE_KEY)
    if (existing && /^[A-Za-z0-9._-]+$/.test(existing)) {
      return existing
    }
    const created = crypto.randomUUID()
    target?.setItem(TAB_SESSION_STORAGE_KEY, created)
    return created
  } catch {
    return crypto.randomUUID()
  }
}

export type RecoveredOpfsOperation = {
  operationID: string
  tabSessionID: string
  meta?: OpfsDirtyOpMeta
  tiles: { tileKey: string; wire: Uint8Array }[]
}

export type ImageSaveStatus =
  | { kind: 'loading' }
  | { kind: 'idle'; revision: string }
  | { kind: 'saving'; pending: number; revision: string }
  | { kind: 'error'; message: string; revision: string }
  | { kind: 'trashed'; revision: string }

export type PendingImageCommand = {
  operationID: string
  createdAt: string
  label: string
  ops: ImageOperation[]
  expected: Record<string, string>
  state: 'pending' | 'sent'
  beforeState: ImageState
  isPixel: boolean
  /** Marks own-undo / redo batches so HTTP 409 skips instead of replaying over newer writes. */
  undoOrRedo?: 'undo' | 'redo'
  /** Local pixel manifest payload if pixel 409 needs fallback "未合并的改动" layer. */
  pixelFallback?: {
    sourceLayerName: string
    manifestRootID: string
    bounds: ImageBounds
    offsetX: number
    offsetY: number
  }
  /** Associated OPFS dirty operation ID to delete ONLY after ACK. */
  opfsOperationID?: string
}

export type ImageSessionTransport = {
  readDocument(id: string, signal?: AbortSignal): Promise<ImageDocument>
  readRevisions(
    id: string,
    cursor: string | null,
    signal?: AbortSignal,
    filter?: { since?: string; limit?: number },
  ): Promise<RevisionPage>
  readRevision(
    id: string,
    revision: string,
    units?: readonly string[],
    signal?: AbortSignal,
  ): Promise<RevisionView>
  batchGetManifests(manifestIDs: readonly string[], signal?: AbortSignal): Promise<Record<string, ImageManifest>>
  command(
    id: string,
    operationID: string,
    createdAt: string,
    payload: DocumentCommandPayload,
    keepalive?: boolean,
  ): Promise<CommandReceipt>
  publishPreview?(
    id: string,
    operationID: string,
    createdAt: string,
    uploadID: string,
    renderedRevision: string,
  ): Promise<ImagePreviewResult>
}

export type OpfsDirtyStore = {
  putDirty(key: OpfsDirtyKey, wire: Uint8Array): Promise<void>
  putOpMeta?(
    accountID: string,
    documentID: string,
    tabSessionID: string,
    operationID: string,
    meta: OpfsDirtyOpMeta,
  ): Promise<void>
  deleteOperation(accountID: string, documentID: string, tabSessionID: string, operationID: string): Promise<void>
  listDirty(accountID: string, documentID: string, tabSessionID?: string): Promise<OpfsDirtyEntry[]>
}

export type SessionClock = {
  now(): number
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
  online(): boolean
}

export type ImageSessionSnapshot = {
  documentID: string
  accountID: string
  tabSessionID: string
  base: ImageDocument | null
  projected: ImageState | null
  revisionEpoch: number
  manifests: ReadonlyMap<string, ImageManifest>
  status: ImageSaveStatus
  notice: string | null
  conflictNotice: string | null
  canUndo: boolean
  canRedo: boolean
  pendingCount: number
  firstImportState: 'idle' | 'importing' | 'error'
  firstImportError: string | null
  lastPreviewRevision: string | null
  recoveredOpfsOps: readonly RecoveredOpfsOperation[]
}

type SessionListener = (snapshot: ImageSessionSnapshot) => void

const DETACH_GRACE_MS = 1200
const INVALIDATE_THROTTLE_MS = 200
const UNIT_BATCH_LIMIT = 200

const ACTOR_LABELS: Record<string, string> = {
  photographer: '另一标签页',
  agent: '助手',
  system: '系统',
}

function isConflictError(err: unknown): boolean {
  if (err instanceof ApiError) {
    return err.status === 409 || err.code === 'creative_document_conflict' || err.code === 'version_conflict'
  }
  if (err && typeof err === 'object') {
    const e = err as { status?: number; code?: string }
    return e.status === 409 || e.code === 'creative_document_conflict' || e.code === 'version_conflict'
  }
  return false
}

function isTrashedError(err: unknown): boolean {
  if (err instanceof ApiError) {
    return err.code === 'creative_document_trashed' || err.status === 410
  }
  return false
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function applyReceiptUnitRevs(
  current: Readonly<Record<string, string>>,
  receipt: CommandReceipt,
): Record<string, string> {
  const next: Record<string, string> = { ...current }
  for (const u of receipt.changed_units ?? []) {
    if (u !== '*') next[u] = receipt.revision
  }
  for (const u of receipt.annotated_units ?? []) {
    if (u !== '*') next[u] = receipt.revision
  }
  for (const u of receipt.removed_units ?? []) {
    delete next[u]
  }
  return next
}

export class ImageSession {
  readonly documentID: string
  readonly accountID: string
  readonly tabSessionID: string
  readonly onDispose: (() => void)[] = []

  private readonly transport: ImageSessionTransport
  private readonly clock: SessionClock
  private readonly opfs?: OpfsDirtyStore
  private readonly listeners = new Set<SessionListener>()
  private readonly undoStack = new OwnUndoStack(100)
  private readonly unitLastActor = new Map<string, string>()

  private base: ImageDocument | null = null
  private projected: ImageState | null = null
  private revisionEpoch = 0
  private manifests = new Map<string, ImageManifest>()
  private queue: PendingImageCommand[] = []
  private status: ImageSaveStatus = { kind: 'loading' }
  private notice: string | null = null
  private conflictNotice: string | null = null
  private firstImportState: 'idle' | 'importing' | 'error' = 'idle'
  private firstImportError: string | null = null
  private lastPreviewRevision: string | null = null
  private recoveredOpfsOps: RecoveredOpfsOperation[] = []

  private attachedCount = 0
  private detachRequested = false
  private detachTimer: unknown = null
  private invalidateTimer: unknown = null
  private inFlightOpfsCount = 0
  private syncing = false
  private pendingSync = false
  private pumping = false
  private disposed = false
  private snapshotCache: ImageSessionSnapshot | null = null

  constructor(options: {
    documentID: string
    accountID: string
    tabSessionID?: string
    tabStorage?: TabSessionStorage | null
    transport: ImageSessionTransport
    clock: SessionClock
    opfs?: OpfsDirtyStore
  }) {
    this.documentID = options.documentID
    this.accountID = options.accountID
    this.tabSessionID = options.tabSessionID ?? resolveTabSessionID(options.tabStorage)
    this.transport = options.transport
    this.clock = options.clock
    this.opfs = options.opfs
  }

  get isDisposed(): boolean {
    return this.disposed
  }

  get hasUnsaved(): boolean {
    return this.queue.length > 0 || this.inFlightOpfsCount > 0
  }

  get ownRevisions(): ReadonlySet<number> {
    return this.undoStack.ownRevisionSet
  }

  snapshot(): ImageSessionSnapshot {
    if (!this.snapshotCache) {
      this.snapshotCache = {
        documentID: this.documentID,
        accountID: this.accountID,
        tabSessionID: this.tabSessionID,
        base: this.base,
        projected: this.projected,
        revisionEpoch: this.revisionEpoch,
        manifests: this.manifests,
        status: this.status,
        notice: this.notice,
        conflictNotice: this.conflictNotice,
        canUndo: this.undoStack.canUndo,
        canRedo: this.undoStack.canRedo,
        pendingCount: this.queue.length,
        firstImportState: this.firstImportState,
        firstImportError: this.firstImportError,
        lastPreviewRevision: this.lastPreviewRevision,
        recoveredOpfsOps: this.recoveredOpfsOps,
      }
    }
    return this.snapshotCache
  }

  subscribe(listener: SessionListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emit(): void {
    this.snapshotCache = null
    const snap = this.snapshot()
    for (const listener of this.listeners) {
      listener(snap)
    }
  }

  private recomputeProjected(): void {
    if (!this.base) {
      this.projected = null
      return
    }
    if (this.queue.length === 0) {
      this.projected = this.base.image
      return
    }
    let state = this.base.image
    for (const cmd of this.queue) {
      state = applyImageOps(state, cmd.ops)
    }
    this.projected = state
  }

  private updateStatus(): void {
    if (!this.base) {
      this.status = { kind: 'loading' }
      return
    }
    if (this.base.trashed_at) {
      this.status = { kind: 'trashed', revision: this.base.revision }
      return
    }
    if (this.queue.length > 0) {
      this.status = { kind: 'saving', pending: this.queue.length, revision: this.base.revision }
      return
    }
    this.status = { kind: 'idle', revision: this.base.revision }
  }

  clearNotice(): void {
    if (this.notice === null && this.conflictNotice === null) return
    this.notice = null
    this.conflictNotice = null
    this.emit()
  }

  setNotice(message: string | null): void {
    this.notice = message
    this.emit()
  }

  registerManifest(manifestID: string, manifest: ImageManifest): void {
    if (this.manifests.has(manifestID)) return
    const next = new Map(this.manifests)
    next.set(manifestID, manifest)
    this.manifests = next
    this.emit()
  }

  /** StrictMode-safe attach/detach: delays disposal until in-flight OPFS + outbox finish. */
  attach(): void {
    this.attachedCount += 1
    this.detachRequested = false
    if (this.detachTimer !== null) {
      this.clock.clearTimeout(this.detachTimer)
      this.detachTimer = null
    }
  }

  detach(): void {
    this.attachedCount = Math.max(0, this.attachedCount - 1)
    if (this.attachedCount === 0 && !this.disposed) {
      this.detachRequested = true
      if (this.detachTimer !== null) this.clock.clearTimeout(this.detachTimer)
      this.detachTimer = this.clock.setTimeout(() => {
        this.detachTimer = null
        this.maybeDispose()
      }, DETACH_GRACE_MS)
    }
  }

  private maybeDispose(): void {
    if (this.disposed || !this.detachRequested || this.attachedCount > 0) return
    if (this.queue.length > 0 || this.inFlightOpfsCount > 0 || this.pumping) return
    this.dispose()
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    if (this.detachTimer !== null) {
      this.clock.clearTimeout(this.detachTimer)
      this.detachTimer = null
    }
    if (this.invalidateTimer !== null) {
      this.clock.clearTimeout(this.invalidateTimer)
      this.invalidateTimer = null
    }
    for (const fn of this.onDispose.splice(0)) {
      try {
        fn()
      } catch {
        // Ignore cleanup errors.
      }
    }
    this.listeners.clear()
  }

  /** Initial load of full document + missing manifest roots + tab-scoped OPFS dirty recovery. */
  async start(): Promise<ImageDocument> {
    this.status = { kind: 'loading' }
    this.emit()
    const doc = await this.transport.readDocument(this.documentID)
    if (this.disposed) return doc
    await this.syncMissingManifests(doc.image)
    this.base = doc
    this.revisionEpoch += 1
    this.recomputeProjected()
    this.updateStatus()
    await this.refreshRecoveredOpfsOps()
    this.emit()
    return doc
  }

  async refreshRecoveredOpfsOps(): Promise<readonly RecoveredOpfsOperation[]> {
    if (!this.opfs || this.disposed) return []
    try {
      const entries = await this.opfs.listDirty(this.accountID, this.documentID, this.tabSessionID)
      const grouped = new Map<string, RecoveredOpfsOperation>()
      for (const entry of entries) {
        let bucket = grouped.get(entry.operationID)
        if (!bucket) {
          bucket = {
            operationID: entry.operationID,
            tabSessionID: entry.tabSessionID,
            meta: entry.meta,
            tiles: [],
          }
          grouped.set(entry.operationID, bucket)
        } else if (!bucket.meta && entry.meta) {
          bucket.meta = entry.meta
        }
        bucket.tiles.push({ tileKey: entry.tileKey, wire: entry.wire })
      }
      this.recoveredOpfsOps = [...grouped.values()]
      return this.recoveredOpfsOps
    } catch {
      return this.recoveredOpfsOps
    }
  }

  markRecoveredOpfsConsumed(operationID: string): void {
    const next = this.recoveredOpfsOps.filter((op) => op.operationID !== operationID)
    if (next.length !== this.recoveredOpfsOps.length) {
      this.recoveredOpfsOps = next
      this.emit()
    }
  }

  private async syncMissingManifests(state: ImageState): Promise<void> {
    const needed = [...collectManifestRootIDs(state)].filter((id) => !this.manifests.has(id))
    if (needed.length === 0) return
    const loaded = await this.transport.batchGetManifests(needed)
    if (this.disposed) return
    const next = new Map(this.manifests)
    for (const [id, m] of Object.entries(loaded)) {
      next.set(id, m)
    }
    this.manifests = next
  }

  /**
   * Persists dirty tiles (and optional replay metadata) into tab-and-operation-isolated OPFS
   * before enqueuing a pixel command. Tracks in-flight OPFS count so StrictMode detach()
   * never disposes mid-flush.
   */
  async writeOpfsDirtyTiles(
    operationID: string,
    tiles: readonly { tileKey: string; wire: Uint8Array }[],
    meta?: OpfsDirtyOpMeta,
  ): Promise<void> {
    if (!this.opfs || tiles.length === 0) return
    this.inFlightOpfsCount += 1
    try {
      const writes: Promise<void>[] = tiles.map((t) =>
        this.opfs!.putDirty(
          {
            accountID: this.accountID,
            documentID: this.documentID,
            tabSessionID: this.tabSessionID,
            operationID,
            tileKey: t.tileKey,
          },
          t.wire,
        ),
      )
      if (meta && this.opfs.putOpMeta) {
        writes.push(
          this.opfs.putOpMeta(this.accountID, this.documentID, this.tabSessionID, operationID, meta),
        )
      }
      await Promise.all(writes)
    } finally {
      this.inFlightOpfsCount = Math.max(0, this.inFlightOpfsCount - 1)
      this.maybeDispose()
    }
  }

  async recoverOpfsDirtyTiles(): Promise<OpfsDirtyEntry[]> {
    if (!this.opfs) return []
    return this.opfs.listDirty(this.accountID, this.documentID, this.tabSessionID)
  }

  /** Sets first-import progress state when importing frozen source_origin.initial_content_revision_id. */
  setFirstImportState(state: 'idle' | 'importing' | 'error', error: string | null = null): void {
    this.firstImportState = state
    this.firstImportError = error
    this.emit()
  }

  /**
   * Enqueues one logical edit command into the single-in-flight outbox.
   * Optimistically projects onto `projected` for immediate UI & GPU feedback.
   */
  commitOps(args: {
    label: string
    ops: ImageOperation[]
    operationID?: string
    opfsOperationID?: string
    pixelFallback?: PendingImageCommand['pixelFallback']
    recordUndo?: boolean
    undoOrRedo?: 'undo' | 'redo'
    explicitExpected?: Record<string, string>
  }): Promise<CommandReceipt | null> {
    if (this.disposed) {
      return Promise.reject(new Error('会话已关闭'))
    }
    if (!this.base || !this.projected) {
      return Promise.reject(new Error('文档尚未加载完成'))
    }
    if (this.base.trashed_at) {
      return Promise.reject(new Error('文档已在回收站，无法修改'))
    }
    const beforeState = cloneImageState(this.projected)
    const touched = touchedUnitsForOps(beforeState, args.ops)
    const expected = args.explicitExpected ?? expectedMapForUnits(this.base.unit_revs, touched)
    const operationID = args.operationID ?? crypto.randomUUID()
    const cmd: PendingImageCommand = {
      operationID,
      createdAt: new Date(this.clock.now()).toISOString(),
      label: args.label,
      ops: args.ops,
      expected,
      state: 'pending',
      beforeState,
      isPixel: isPixelOperation(args.ops),
      undoOrRedo: args.undoOrRedo,
      pixelFallback: args.pixelFallback,
      opfsOperationID: args.opfsOperationID,
    }

    const promise = new Promise<CommandReceipt | null>((resolve, reject) => {
      this.pendingResolvers.set(operationID, {
        resolve,
        reject,
        recordUndo: args.recordUndo !== false,
      })
    })

    this.queue = [...this.queue, cmd]
    this.revisionEpoch += 1
    this.recomputeProjected()
    this.updateStatus()
    this.emit()
    void this.pump()
    return promise
  }

  private readonly pendingResolvers = new Map<
    string,
    {
      resolve: (r: CommandReceipt | null) => void
      reject: (e: unknown) => void
      recordUndo: boolean
    }
  >()

  private async pump(): Promise<void> {
    if (this.pumping || this.disposed) return
    const next = this.queue.find((c) => c.state === 'pending')
    if (!next) {
      this.maybeDispose()
      return
    }
    if (!this.clock.online()) return

    this.pumping = true
    next.state = 'sent'
    this.updateStatus()
    this.emit()

    let settle: (() => void) | null = null
    try {
      const payload: DocumentCommandPayload = {
        expected: next.expected,
        operations: next.ops,
      }

      const receipt = await this.transport.command(
        this.documentID,
        next.operationID,
        next.createdAt,
        payload,
        this.attachedCount === 0,
      )

      // Delete ONLY this acknowledged operation's OPFS dirty folder!
      if (this.opfs && next.opfsOperationID) {
        await this.opfs
          .deleteOperation(this.accountID, this.documentID, this.tabSessionID, next.opfsOperationID)
          .catch(() => {})
        this.recoveredOpfsOps = this.recoveredOpfsOps.filter(
          (op) => op.operationID !== next.opfsOperationID,
        )
      }

      const confirmedRev = Number(receipt.revision)
      this.undoStack.recordOwnRevision(confirmedRev)

      // Apply confirmed ops onto base and update revision / unit_revs cleanly.
      if (this.base) {
        const nextUnitRevs = applyReceiptUnitRevs(this.base.unit_revs, receipt)
        const nextImage = applyImageOps(this.base.image, next.ops)
        this.base = {
          ...this.base,
          revision: receipt.revision,
          unit_revs: nextUnitRevs,
          image: nextImage,
        }
      }

      const resolver = this.pendingResolvers.get(next.operationID)
      this.pendingResolvers.delete(next.operationID)

      if (resolver?.recordUndo && this.base) {
        const inv = buildInverseOps(next.beforeState, next.ops)
        if (inv) {
          const unitRevsAfter: Record<string, string> = {}
          const changed = [...(receipt.changed_units ?? []), ...(receipt.removed_units ?? [])]
          for (const u of changed) {
            if (this.base.unit_revs[u] !== undefined) {
              unitRevsAfter[u] = this.base.unit_revs[u]!
            }
          }
          if (Object.keys(unitRevsAfter).length > 0) {
            this.undoStack.push({
              id: next.operationID,
              label: next.label,
              confirmedRevision: confirmedRev,
              unitRevsAfter,
              inverseOps: inv.inverseOps,
              forwardOps: next.ops,
              isPixelUndo: inv.isPixelUndo,
            })
          }
        }
      }

      this.queue = this.queue.filter((c) => c.operationID !== next.operationID)
      this.recomputeProjected()
      this.updateStatus()
      this.emit()
      settle = () => resolver?.resolve(receipt)
    } catch (err) {
      settle = await this.handleCommandFailure(next, err)
    } finally {
      this.pumping = false
      if (!this.disposed && this.queue.some((c) => c.state === 'pending')) {
        void this.pump()
      } else {
        this.maybeDispose()
      }
      settle?.()
    }
  }

  private async handleCommandFailure(cmd: PendingImageCommand, err: unknown): Promise<(() => void) | null> {
    try {
      if (isTrashedError(err)) {
        if (this.base) {
          this.base = { ...this.base, trashed_at: new Date(this.clock.now()).toISOString() }
        }
        this.queue = this.queue.filter((c) => c.operationID !== cmd.operationID)
        this.recomputeProjected()
        this.updateStatus()
        this.emit()
        const resolver = this.pendingResolvers.get(cmd.operationID)
        this.pendingResolvers.delete(cmd.operationID)
        return () => resolver?.reject(err)
      }

      if (isConflictError(err)) {
        const prevRev = this.base?.revision
        // Refresh authoritative document first.
        const fresh = await this.transport.readDocument(this.documentID)
        await this.syncMissingManifests(fresh.image)
        if (prevRev) {
          try {
            const revPage = await this.transport.readRevisions(this.documentID, null, undefined, {
              since: prevRev,
              limit: 20,
            })
            for (const item of revPage.items) {
              const actorLabel = ACTOR_LABELS[item.actor_kind] ?? item.actor_kind
              for (const u of [
                ...(item.changed_units ?? []),
                ...(item.annotated_units ?? []),
                ...(item.removed_units ?? []),
              ]) {
                this.unitLastActor.set(u, actorLabel)
              }
            }
          } catch {
            // Actor lookup is best-effort for conflict notice.
          }
        }
        this.base = fresh
        this.revisionEpoch += 1

        // Own-undo / redo 409 MUST NEVER replay over a newer external write!
        if (cmd.undoOrRedo) {
          const conflictingActors = new Set<string>()
          for (const u of Object.keys(cmd.expected)) {
            const label = this.unitLastActor.get(u)
            if (label) conflictingActors.add(label)
          }
          const who = conflictingActors.size > 0 ? [...conflictingActors].join(' / ') : '其他写入者或另一标签页'
          this.notice =
            cmd.undoOrRedo === 'undo'
              ? `已跳过「${cmd.label}」（${who}已更新该图层，避免覆盖新改动）`
              : `已跳过「${cmd.label}」（后续改动已被${who}覆盖，无法重做）`
          this.queue = this.queue.filter((c) => c.operationID !== cmd.operationID)
          this.recomputeProjected()
          this.updateStatus()
          this.emit()
          const resolver = this.pendingResolvers.get(cmd.operationID)
          this.pendingResolvers.delete(cmd.operationID)
          return () => resolver?.resolve(null)
        }

        if (!cmd.isPixel) {
          // Attribute 409: replay onto latest revision once using the strict OpenAPI wire format.
          const touched = touchedUnitsForOps(fresh.image, cmd.ops)
          if (touched.length === 0) {
            this.notice = `操作「${cmd.label}」对应的目标已不存在，已同步最新文档`
            this.queue = this.queue.filter((c) => c.operationID !== cmd.operationID)
            this.recomputeProjected()
            this.updateStatus()
            this.emit()
            const resolver = this.pendingResolvers.get(cmd.operationID)
            this.pendingResolvers.delete(cmd.operationID)
            return () => resolver?.resolve(null)
          }
          const replayedExpected = expectedMapForUnits(fresh.unit_revs, touched)
          const retryOpID = crypto.randomUUID()
          const retryReceipt = await this.transport.command(
            this.documentID,
            retryOpID,
            new Date(this.clock.now()).toISOString(),
            { expected: replayedExpected, operations: cmd.ops },
          )
          const revNum = Number(retryReceipt.revision)
          this.undoStack.recordOwnRevision(revNum)
          const nextUnitRevs = applyReceiptUnitRevs(fresh.unit_revs, retryReceipt)
          const nextImage = applyImageOps(fresh.image, cmd.ops)
          this.base = {
            ...fresh,
            revision: retryReceipt.revision,
            unit_revs: nextUnitRevs,
            image: nextImage,
          }
          const resolver = this.pendingResolvers.get(cmd.operationID)
          this.pendingResolvers.delete(cmd.operationID)
          if (resolver?.recordUndo) {
            const inv = buildInverseOps(fresh.image, cmd.ops)
            if (inv) {
              const unitRevsAfter: Record<string, string> = {}
              const changed = [...(retryReceipt.changed_units ?? []), ...(retryReceipt.removed_units ?? [])]
              for (const u of changed) {
                if (this.base.unit_revs[u] !== undefined) {
                  unitRevsAfter[u] = this.base.unit_revs[u]!
                }
              }
              if (Object.keys(unitRevsAfter).length > 0) {
                this.undoStack.push({
                  id: retryOpID,
                  label: cmd.label,
                  confirmedRevision: revNum,
                  unitRevsAfter,
                  inverseOps: inv.inverseOps,
                  forwardOps: cmd.ops,
                  isPixelUndo: inv.isPixelUndo,
                })
              }
            }
          }
          this.queue = this.queue.filter((c) => c.operationID !== cmd.operationID)
          this.recomputeProjected()
          this.updateStatus()
          this.emit()
          return () => resolver?.resolve(retryReceipt)
        }

        // Pixel 409: keep server's authoritative layer and save local pixels as new layer "未合并的改动"!
        if (cmd.pixelFallback) {
          const fb = cmd.pixelFallback
          const conflictLayer: ImageLayer = {
            id: generateLayerID(),
            kind: 'pixel',
            name: '未合并的改动',
            parent_id: null,
            order: nextOrderInParent(fresh.image.layers, null),
            visible: true,
            color_tag: 'orange',
            blend_mode: 'normal',
            opacity: 1,
            fill_opacity: 1,
            locked_position: false,
            locked_all: false,
            offset_x: fb.offsetX,
            offset_y: fb.offsetY,
            pixel_bounds: { ...fb.bounds },
            manifest_root_id: fb.manifestRootID,
          }
          const addOps: ImageOperation[] = [{ op: 'add_layers', layers: [conflictLayer] }]
          const addOpID = crypto.randomUUID()
          const addReceipt = await this.transport.command(
            this.documentID,
            addOpID,
            new Date(this.clock.now()).toISOString(),
            {
              expected: expectedMapForUnits(fresh.unit_revs, ['layers']),
              operations: addOps,
            },
          )
          if (this.opfs && cmd.opfsOperationID) {
            await this.opfs
              .deleteOperation(this.accountID, this.documentID, this.tabSessionID, cmd.opfsOperationID)
              .catch(() => {})
            this.recoveredOpfsOps = this.recoveredOpfsOps.filter(
              (op) => op.operationID !== cmd.opfsOperationID,
            )
          }
          this.undoStack.recordOwnRevision(Number(addReceipt.revision))
          const nextUnitRevs = applyReceiptUnitRevs(fresh.unit_revs, addReceipt)
          this.base = {
            ...fresh,
            revision: addReceipt.revision,
            unit_revs: nextUnitRevs,
            image: applyImageOps(fresh.image, addOps),
          }
          this.conflictNotice = `图层「${fb.sourceLayerName}」已被其他写入更新；本机像素改动已另存为新图层「未合并的改动」`
          this.queue = this.queue.filter((c) => c.operationID !== cmd.operationID)
          this.recomputeProjected()
          this.updateStatus()
          this.emit()
          const resolver = this.pendingResolvers.get(cmd.operationID)
          this.pendingResolvers.delete(cmd.operationID)
          return () => resolver?.resolve(addReceipt)
        }
      }

      // Other errors (or pixel 409 without fallback): drop failed item, keep OPFS dirty tiles intact.
      this.queue = this.queue.filter((c) => c.operationID !== cmd.operationID)
      this.recomputeProjected()
      this.status = {
        kind: 'error',
        message: errorText(err),
        revision: this.base?.revision ?? '0',
      }
      this.emit()
      const resolver = this.pendingResolvers.get(cmd.operationID)
      this.pendingResolvers.delete(cmd.operationID)
      return () => resolver?.reject(err)
    } catch (recoveryErr) {
      // Double-failure guard: if re-read or replay throws a second error, NEVER leave promise/status stuck!
      this.queue = this.queue.filter((c) => c.operationID !== cmd.operationID)
      this.recomputeProjected()
      this.status = {
        kind: 'error',
        message: errorText(recoveryErr),
        revision: this.base?.revision ?? '0',
      }
      this.emit()
      const resolver = this.pendingResolvers.get(cmd.operationID)
      this.pendingResolvers.delete(cmd.operationID)
      return () => resolver?.reject(recoveryErr)
    }
  }

  /** Own-only Cmd+Z undo (skips externally advanced units; pixel undo swaps root with zero reupload). */
  async undo(): Promise<{ applied: boolean; skipped?: boolean; notice?: string }> {
    if (!this.base || this.queue.length > 0) return { applied: false }
    const decision = this.undoStack.popUndoable(
      this.base.unit_revs,
      (unit) => this.unitLastActor.get(unit) ?? '其他写入者或另一标签页',
    )
    if (decision.kind === 'empty') {
      return { applied: false }
    }
    if (decision.kind === 'blocked_all') {
      this.notice = decision.reason
      this.emit()
      return { applied: false, skipped: true, notice: decision.reason }
    }

    const receipt = await this.commitOps({
      label: `撤销：${decision.entry.label}`,
      ops: decision.entry.inverseOps,
      explicitExpected: decision.expected,
      recordUndo: false,
      undoOrRedo: 'undo',
    })
    if (receipt && this.base) {
      this.undoStack.recordUndone(decision.entry, Number(receipt.revision), this.base.unit_revs)
      if (decision.skippedReason) {
        this.notice = decision.skippedReason
      }
      this.emit()
      return { applied: true, notice: decision.skippedReason }
    }
    return { applied: false, skipped: true, notice: this.notice ?? undefined }
  }

  async redo(): Promise<{ applied: boolean; skipped?: boolean; notice?: string }> {
    if (!this.base || this.queue.length > 0) return { applied: false }
    const decision = this.undoStack.popRedoable(this.base.unit_revs)
    if (decision.kind !== 'apply') {
      if (decision.kind === 'blocked_all') {
        this.notice = decision.reason
        this.emit()
      }
      return { applied: false, skipped: decision.kind === 'blocked_all', notice: decision.kind === 'blocked_all' ? decision.reason : undefined }
    }
    const receipt = await this.commitOps({
      label: `重做：${decision.entry.label}`,
      ops: decision.entry.forwardOps,
      explicitExpected: decision.expected,
      recordUndo: false,
      undoOrRedo: 'redo',
    })
    if (receipt && this.base) {
      this.undoStack.recordRedone(decision.entry, Number(receipt.revision), this.base.unit_revs)
      this.emit()
      return { applied: true }
    }
    return { applied: false, skipped: true, notice: this.notice ?? undefined }
  }

  /** Whole-document restore to a historical revision (creates a new head revision). */
  async restoreWhole(targetRevision: string): Promise<CommandReceipt> {
    if (!this.base) throw new Error('文档尚未加载')
    const operationID = crypto.randomUUID()
    const receipt = await this.transport.command(
      this.documentID,
      operationID,
      new Date(this.clock.now()).toISOString(),
      {
        expected_revision: this.base.revision,
        operations: [{ op: 'restore', revision: targetRevision }],
      },
    )
    this.undoStack.recordOwnRevision(Number(receipt.revision))
    this.undoStack.clear()
    const fresh = await this.transport.readDocument(this.documentID)
    await this.syncMissingManifests(fresh.image)
    this.base = fresh
    this.revisionEpoch += 1
    this.recomputeProjected()
    this.updateStatus()
    this.emit()
    return receipt
  }

  /**
   * Throttled SSE invalidation trigger (B5 multi-tab sync).
   * Idle heartbeats with no new revisions leave `this.base` reference identical
   * and emit zero notifications (zero GPU redraw!).
   */
  invalidate(): void {
    if (this.disposed || !this.base) return
    if (this.invalidateTimer !== null) return
    this.invalidateTimer = this.clock.setTimeout(() => {
      this.invalidateTimer = null
      void this.syncFromServer()
    }, INVALIDATE_THROTTLE_MS)
  }

  /** Exposed directly for deterministic unit tests and immediate sync. */
  async syncFromServer(): Promise<'unchanged' | 'incremental' | 'full'> {
    if (this.disposed || !this.base) return 'unchanged'
    if (this.syncing) {
      this.pendingSync = true
      return 'unchanged'
    }
    this.syncing = true
    try {
      const startBase = this.base
      const localRevNum = Number(startBase.revision)

      // Paginate GET /revisions?since_revision=<local_rev> until next_cursor is null.
      const collected: RevisionItem[] = []
      let cursor: string | null = null
      let resetRequired = false
      do {
        const page = await this.transport.readRevisions(this.documentID, cursor, undefined, {
          since: startBase.revision,
          limit: 100,
        })
        if ((page as RevisionPage & { reset_required?: boolean }).reset_required) {
          resetRequired = true
          break
        }
        collected.push(...page.items)
        cursor = page.next_cursor
      } while (cursor && !this.disposed)

      if (this.disposed) return 'unchanged'

      // Filter strictly newer than current base (in case own commit already advanced local base).
      const currentRevNum = Number(this.base?.revision ?? localRevNum)
      const newer = collected
        .filter((item) => Number(item.revision) > currentRevNum)
        .sort((a, b) => Number(a.revision) - Number(b.revision))

      // Idle heartbeat: zero newer revisions -> preserve exact `base` object identity & skip emit!
      if (!resetRequired && newer.length === 0) {
        return 'unchanged'
      }

      // Check for whole restore "*", reset_required, or > 200 deduplicated units.
      let needFull = resetRequired
      const toFetch = new Set<string>()
      const netRemoved = new Set<string>()
      let targetRev = startBase.revision

      for (const item of newer) {
        targetRev = item.revision
        const actorLabel = ACTOR_LABELS[item.actor_kind] ?? item.actor_kind
        const changed = item.changed_units ?? []
        const annotated = item.annotated_units ?? []
        const removed = item.removed_units ?? []

        if (changed.includes('*') || item.restored_from !== null) {
          needFull = true
          break
        }
        for (const u of removed) {
          netRemoved.add(u)
          toFetch.delete(u)
          this.unitLastActor.set(u, actorLabel)
        }
        for (const u of [...changed, ...annotated]) {
          netRemoved.delete(u)
          toFetch.add(u)
          this.unitLastActor.set(u, actorLabel)
        }
      }

      if (toFetch.size > UNIT_BATCH_LIMIT) {
        needFull = true
      }

      if (needFull) {
        const fullDoc = await this.transport.readDocument(this.documentID)
        if (this.disposed) return 'unchanged'
        // Discard stale response older than current base.
        if (this.base && Number(fullDoc.revision) < Number(this.base.revision)) {
          return 'unchanged'
        }
        await this.syncMissingManifests(fullDoc.image)
        this.base = fullDoc
        this.revisionEpoch += 1
        this.recomputeProjected()
        this.updateStatus()
        this.emit()
        return 'full'
      }

      // Incremental convergence: fetch units in chunks of <= 200 and root-hash diff manifests.
      const unitList = [...toFetch]
      const mergedUnits: Record<string, unknown> = {}
      let latestUnitRevs: Record<string, string> = { ...(this.base?.unit_revs ?? {}) }
      let latestTitle = this.base?.title ?? ''

      if (unitList.length > 0) {
        for (let i = 0; i < unitList.length; i += UNIT_BATCH_LIMIT) {
          const chunk = unitList.slice(i, i + UNIT_BATCH_LIMIT)
          const revView = await this.transport.readRevision(this.documentID, targetRev, chunk)
          if (this.disposed) return 'unchanged'
          if (this.base && Number(revView.revision) < Number(this.base.revision)) {
            return 'unchanged'
          }
          latestUnitRevs = { ...revView.unit_revs }
          latestTitle = revView.title
          const viewUnits = (revView.view as { image_units?: Record<string, unknown> }).image_units
          if (viewUnits) {
            Object.assign(mergedUnits, viewUnits)
          }
        }
      } else {
        // Pure removal revision (e.g., remove_layers) still needs authoritative unit_revs.
        const revView = await this.transport.readRevision(this.documentID, targetRev, ['layers'])
        if (this.disposed) return 'unchanged'
        latestUnitRevs = { ...revView.unit_revs }
        latestTitle = revView.title
        const viewUnits = (revView.view as { image_units?: Record<string, unknown> }).image_units
        if (viewUnits) Object.assign(mergedUnits, viewUnits)
      }

      if (!this.base || Number(targetRev) <= Number(this.base.revision)) {
        return 'unchanged'
      }

      const patchedImage = applyUnitViewPatch(this.base.image, [...netRemoved], mergedUnits)
      await this.syncMissingManifests(patchedImage)
      this.base = {
        ...this.base,
        title: latestTitle,
        revision: targetRev,
        unit_revs: latestUnitRevs,
        image: patchedImage,
      }
      this.revisionEpoch += 1
      this.recomputeProjected()
      this.updateStatus()
      this.emit()
      return 'incremental'
    } finally {
      this.syncing = false
      if (this.pendingSync && !this.disposed) {
        this.pendingSync = false
        void this.syncFromServer()
      }
    }
  }

  /** Publishes an idle monotonic preview for the current settled revision. */
  async publishMonotonicPreview(
    uploadID: string,
    renderedRevision: string,
  ): Promise<ImagePreviewResult | null> {
    if (!this.transport.publishPreview || this.disposed) return null
    if (this.lastPreviewRevision && Number(renderedRevision) <= Number(this.lastPreviewRevision)) {
      return null
    }
    const res = await this.transport.publishPreview(
      this.documentID,
      crypto.randomUUID(),
      new Date(this.clock.now()).toISOString(),
      uploadID,
      renderedRevision,
    )
    this.lastPreviewRevision = res.current_rendered_revision
    this.emit()
    return res
  }
}

const activeSessions = new Map<string, ImageSession>()

export function sessionForImage(
  documentID: string,
  create: () => ImageSession,
): ImageSession {
  const existing = activeSessions.get(documentID)
  if (existing && !existing.isDisposed) return existing
  const session = create()
  activeSessions.set(documentID, session)
  session.onDispose.push(() => {
    if (activeSessions.get(documentID) === session) {
      activeSessions.delete(documentID)
    }
  })
  return session
}

export function anyImageSessionUnsaved(): boolean {
  for (const s of activeSessions.values()) {
    if (!s.isDisposed && s.hasUnsaved) return true
  }
  return false
}
