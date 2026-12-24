import {
  TAB_SESSION_LOCK_PREFIX, localRaster, patchRaster, strokeRaster, localRoots, mapPixelRoots, trimPixelCache,
  type DeferredTransform, type TransformRenderer, type DraftCandidate, type ImportSource, type LocalPublisher, type LocalRaster, type LocalTile, type PixelDraft, type PixelDraftStore,
} from './localPixels.ts'
import { combineCoverage, WHOLE_FACE, type StrokeEvidence } from './strokeCoverage.ts'
import { StrokeQueue, type StrokeEnd, type StrokePatch, type StrokeTarget, type StrokeTicket } from './strokes.ts'
import { LayerThumbnailCache } from './thumbnailCache.ts'
import type { DecodedTileSlice } from './imageDecode.ts'
import type { Asset } from '../../creative-canvas/editor/api.ts'
import { ApiError } from '../../api/transport.ts'
import type {
  CommandReceipt,
  DocumentCommandPayload,
  MaterialOperation,
  ImageBounds,
  ImageDocument,
  ImageLayer,
  ImageManifest,
  ImageInputResult,
  ImageResolution,
  ImageResolutionResult,
  ImagePreviewResult,
  ImageState,
  RevisionItem,
  RevisionPage,
  RevisionView,
} from '../api.ts'
import { reviewHistoryEntry } from './reviewHistory.ts'
import { decodeRunImage, generateLayerID, imageCommandReader, isTransientImageError, type ImageReader } from '../api.ts'
import {
  MAX_IMAGE_LAYERS,
  adjustmentReads,
  assertImageCapacity,
  applyImageOps,
  applyUnitViewPatch,
  cloneImageState,
  collectManifestRootIDs,
  expectedMapForUnits,
  isPixelOperation,
  nextOrderInParent,
  pictureRevision,
  replacementUnit,
  touchedUnitsForOps,
  writtenUnitsForOps,
  type ImageOperation,
  type LayerPatch,
} from './apply.ts'
import { isAdjustment, sameAdjustment } from './adjustment.ts'
import { buildInverseOps, OwnUndoStack, type HistoryBlock, type UndoEntry } from './undo.ts'
import type { Selection } from './selection.ts'
import type { LayerChange } from './layerFocus.ts'
import { sanitizeSegment } from '../workers/opfs.ts'
import type { OpfsDirtyEntry, OpfsDirtyKey, OpfsDirtyOpMeta } from '../workers/protocol.ts'

export const TAB_SESSION_STORAGE_KEY = 'creative-image-tab-session-id:v1'
const TAB_SESSION_WINDOW_KEY = '__creativeImageActiveTabSessionID'
const TAB_SESSION_BC_NAME = 'creative-image:tab-session-probe:v1'

export type TabSessionStorage = Pick<Storage, 'getItem' | 'setItem'>

export type TabLockManagerLike = {
  request(
    name: string,
    options: { mode?: 'exclusive' | 'shared'; ifAvailable?: boolean },
    callback: (lock: unknown | null) => Promise<unknown> | unknown,
  ): Promise<unknown>
}

export type TabWindowScope = {
  [TAB_SESSION_WINDOW_KEY]?: string
  closed?: boolean
  opener?: TabWindowScope | null
}

type ActiveLeaseState = {
  id: string
  pending: Promise<boolean>
  acquired: boolean
  releaseLock: (() => void) | null
  channel: BroadcastChannel | null
}

const defaultWindowLeases = new Map<string, ActiveLeaseState>()
let pagehideHookInstalled = false

function installPagehideCleanup(): void {
  if (pagehideHookInstalled) return
  if (typeof globalThis.addEventListener !== 'function') return
  pagehideHookInstalled = true
  globalThis.addEventListener('pagehide', () => {
    for (const lease of defaultWindowLeases.values()) {
      try {
        lease.releaseLock?.()
      } catch {
        // Ignore cleanup errors during unload.
      }
      try {
        lease.channel?.close()
      } catch {
        // Ignore cleanup errors during unload.
      }
    }
    defaultWindowLeases.clear()
  })
}

function getDefaultWindowScope(): TabWindowScope | null {
  return typeof globalThis.window !== 'undefined'
    ? (globalThis.window as unknown as TabWindowScope)
    : null
}

function getDefaultLockManager(): TabLockManagerLike | null {
  try {
    const locks = (globalThis as { navigator?: { locks?: TabLockManagerLike } }).navigator?.locks
    return locks && typeof locks.request === 'function' ? locks : null
  } catch {
    return null
  }
}

function collectLiveOpenerSessionIDs(startOpener: TabWindowScope | null | undefined): Set<string> {
  const ids = new Set<string>()
  let cur: TabWindowScope | null | undefined = startOpener
  let hops = 0
  while (cur && hops < 8) {
    hops += 1
    try {
      if (cur.closed) break
      const activeID = cur[TAB_SESSION_WINDOW_KEY]
      if (typeof activeID === 'string' && activeID.length > 0) {
        ids.add(activeID)
      }
      const next = cur.opener
      if (!next || next === cur) break
      cur = next
    } catch {
      // Cross-origin opener cannot be inspected; Web Locks will handle same-origin duplicates.
      break
    }
  }
  return ids
}

function attachBroadcastResponder(id: string): BroadcastChannel | null {
  try {
    if (typeof BroadcastChannel !== 'function') return null
    const ch = new BroadcastChannel(TAB_SESSION_BC_NAME)
    ;(ch as BroadcastChannel & { unref?: () => void }).unref?.()
    ch.onmessage = (ev: MessageEvent<{ type?: string; id?: string }>) => {
      if (ev.data?.type === 'probe' && ev.data.id === id) {
        ch.postMessage({ type: 'alive', id })
      }
    }
    return ch
  } catch {
    return null
  }
}

async function probeBroadcastConflict(id: string, timeoutMs = 45): Promise<boolean> {
  try {
    if (typeof BroadcastChannel !== 'function') return false
    const ch = new BroadcastChannel(TAB_SESSION_BC_NAME)
    return await new Promise<boolean>((resolve) => {
      let settled = false
      const done = (conflict: boolean) => {
        if (settled) return
        settled = true
        try {
          ch.close()
        } catch {
          // Ignore.
        }
        resolve(conflict)
      }
      const timer = setTimeout(() => done(false), timeoutMs)
      ch.onmessage = (ev: MessageEvent<{ type?: string; id?: string }>) => {
        if (ev.data?.type === 'alive' && ev.data.id === id) {
          clearTimeout(timer)
          done(true)
        }
      }
      ch.postMessage({ type: 'probe', id })
    })
  } catch {
    return false
  }
}

async function acquireExclusiveTabLock(
  lockManager: TabLockManagerLike,
  id: string,
): Promise<{ acquired: boolean; release: (() => void) | null }> {
  return await new Promise<{ acquired: boolean; release: (() => void) | null }>((resolve) => {
    let resolved = false
    const finish = (value: { acquired: boolean; release: (() => void) | null }) => {
      if (!resolved) {
        resolved = true
        resolve(value)
      }
    }
    void lockManager
      .request(`${TAB_SESSION_LOCK_PREFIX}${id}`, { mode: 'exclusive', ifAvailable: true }, (lock) => {
        if (!lock) {
          finish({ acquired: false, release: null })
          return
        }
        return new Promise<void>((releaseLock) => {
          finish({ acquired: true, release: releaseLock })
        })
      })
      .catch(() => {
        finish({ acquired: true, release: null })
      })
  })
}

function startBackgroundDefaultLease(id: string): ActiveLeaseState {
  const existing = defaultWindowLeases.get(id)
  if (existing) return existing
  installPagehideCleanup()
  const locks = getDefaultLockManager()
  const channel = attachBroadcastResponder(id)
  let resolvePending!: (ok: boolean) => void
  const pending = new Promise<boolean>((r) => {
    resolvePending = r
  })
  const state: ActiveLeaseState = {
    id,
    pending,
    acquired: false,
    releaseLock: null,
    channel,
  }
  defaultWindowLeases.set(id, state)
  if (!locks) {
    state.acquired = true
    resolvePending(true)
    return state
  }
  void acquireExclusiveTabLock(locks, id).then(({ acquired, release }) => {
    state.acquired = acquired
    if (acquired) {
      state.releaseLock = release
      resolvePending(true)
    } else {
      // Another live tab already holds the exclusive lock (e.g. browser Duplicate Tab).
      // Remove tentative lease so claimTabSessionLease() rotates to a fresh ID before touching OPFS.
      if (defaultWindowLeases.get(id) === state) {
        defaultWindowLeases.delete(id)
      }
      try {
        channel?.close()
      } catch {
        // Ignore.
      }
      resolvePending(false)
    }
  })
  return state
}

/**
 * Returns a per-tab session ID persisted in sessionStorage for same-tab reload recovery,
 * while strictly isolating live same-origin tabs opened with an opener (cloned sessionStorage)
 * by checking live opener claims synchronously and backing claims with Web Locks.
 */
export function resolveTabSessionID(
  storage?: TabSessionStorage | null,
  windowScope?: TabWindowScope | null,
): string {
  const isDefaultBrowserCall =
    storage === undefined && windowScope === undefined && getDefaultWindowScope() !== null
  const scope = windowScope !== undefined ? windowScope : isDefaultBrowserCall ? getDefaultWindowScope() : null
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
    // Same live browser tab (e.g. StrictMode remount or opening another doc in same tab):
    // reuse the ID already claimed by this window realm.
    const alreadyClaimed = scope?.[TAB_SESSION_WINDOW_KEY]
    if (typeof alreadyClaimed === 'string' && /^[A-Za-z0-9._-]+$/.test(alreadyClaimed)) {
      if (isDefaultBrowserCall) startBackgroundDefaultLease(alreadyClaimed)
      return alreadyClaimed
    }

    const openerIDs = collectLiveOpenerSessionIDs(scope?.opener)
    const existing = target?.getItem(TAB_SESSION_STORAGE_KEY)
    if (existing && /^[A-Za-z0-9._-]+$/.test(existing) && !openerIDs.has(existing)) {
      if (scope) scope[TAB_SESSION_WINDOW_KEY] = existing
      if (isDefaultBrowserCall) startBackgroundDefaultLease(existing)
      return existing
    }
    const created = crypto.randomUUID()
    target?.setItem(TAB_SESSION_STORAGE_KEY, created)
    if (scope) scope[TAB_SESSION_WINDOW_KEY] = created
    if (isDefaultBrowserCall) startBackgroundDefaultLease(created)
    return created
  } catch {
    return crypto.randomUUID()
  }
}

/**
 * Acquires an exclusive live-tab lease (Web Locks API, with BroadcastChannel fallback)
 * for `candidateID` BEFORE reading/writing OPFS. If another live tab already holds
 * `candidateID` (e.g. Chrome window.open or Duplicate Tab with cloned sessionStorage),
 * immediately rotates to a fresh UUID, updates sessionStorage, and claims the new lock.
 */
export async function claimTabSessionLease(args: {
  candidateID: string
  storage?: TabSessionStorage | null
  windowScope?: TabWindowScope | null
  locks?: TabLockManagerLike | null
  useDefaultBrowserLeases?: boolean
}): Promise<{ tabSessionID: string; release: (() => void) | null; rotated: boolean }> {
  const { candidateID, storage, windowScope, locks, useDefaultBrowserLeases = false } = args
  const scope = windowScope !== undefined ? windowScope : useDefaultBrowserLeases ? getDefaultWindowScope() : null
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

  const persist = (nextID: string) => {
    try {
      target?.setItem(TAB_SESSION_STORAGE_KEY, nextID)
    } catch {
      // Ignore storage errors.
    }
    if (scope) scope[TAB_SESSION_WINDOW_KEY] = nextID
  }

  // If this browser window already started or acquired a lock for candidateID, await that single attempt
  // (prevents two concurrent lock requests for the same ID inside the same window from colliding with each other).
  if (useDefaultBrowserLeases) {
    const existingLease = defaultWindowLeases.get(candidateID)
    if (existingLease) {
      const ok = await existingLease.pending
      if (ok) {
        return { tabSessionID: candidateID, release: null, rotated: false }
      }
    }
  }

  const openerIDs = collectLiveOpenerSessionIDs(scope?.opener)
  let currentID = candidateID
  let rotated = false
  if (openerIDs.has(currentID)) {
    currentID = crypto.randomUUID()
    persist(currentID)
    rotated = true
  }

  const lockManager = locks !== undefined ? locks : useDefaultBrowserLeases ? getDefaultLockManager() : null
  if (lockManager) {
    if (useDefaultBrowserLeases) {
      const lease = startBackgroundDefaultLease(currentID)
      const ok = await lease.pending
      if (ok) {
        return { tabSessionID: currentID, release: null, rotated }
      }
      // Exclusive lock is currently held by another live tab -> rotate immediately!
      const fresh = crypto.randomUUID()
      persist(fresh)
      const freshLease = startBackgroundDefaultLease(fresh)
      await freshLease.pending
      return { tabSessionID: fresh, release: null, rotated: true }
    }

    const attempt = await acquireExclusiveTabLock(lockManager, currentID)
    if (attempt.acquired) {
      return { tabSessionID: currentID, release: attempt.release, rotated }
    }
    const fresh = crypto.randomUUID()
    persist(fresh)
    const freshLock = await acquireExclusiveTabLock(lockManager, fresh)
    return { tabSessionID: fresh, release: freshLock.release, rotated: true }
  }

  // Fallback when Web Locks API is absent: probe live peers via BroadcastChannel.
  if (useDefaultBrowserLeases) {
    const conflict = await probeBroadcastConflict(currentID)
    if (conflict) {
      const fresh = crypto.randomUUID()
      persist(fresh)
      startBackgroundDefaultLease(fresh)
      return { tabSessionID: fresh, release: null, rotated: true }
    }
    startBackgroundDefaultLease(currentID)
  }
  return { tabSessionID: currentID, release: null, rotated }
}

export type RecoveredOpfsOperation = {
  operationID: string
  tabSessionID: string
  meta?: OpfsDirtyOpMeta
  tiles: { tileKey: string; wire: Uint8Array }[]
}

/**
 * Verifies an OPFS dirty operation is 100% complete before allowing crash recovery:
 * metadata must carry explicit `complete: true`, non-empty frozen `expected` revisions,
 * non-empty `expectedTileKeys`, and EVERY expected tile must exist on disk.
 */
export function isCompleteOpfsOperation(op: Pick<RecoveredOpfsOperation, 'meta' | 'tiles'>): boolean {
  const meta = op.meta
  if (!meta || meta.complete !== true) return false
  if (typeof meta.clientCreatedAt !== 'string' || meta.clientCreatedAt.trim().length === 0) {
    return false
  }
  if (!meta.expected || typeof meta.expected !== 'object' || Object.keys(meta.expected).length === 0) {
    return false
  }
  if (!Array.isArray(meta.expectedTileKeys) || meta.expectedTileKeys.length === 0) {
    return false
  }
  const present = new Set<string>()
  for (const tile of op.tiles) {
    try {
      present.add(sanitizeSegment(tile.tileKey))
    } catch {
      // Ignore malformed keys.
    }
  }
  for (const expectedKey of meta.expectedTileKeys) {
    try {
      if (!present.has(sanitizeSegment(expectedKey))) return false
    } catch {
      return false
    }
  }
  return true
}

/**
 * Builds the exact commitOps arguments for an interrupted OPFS pixel edit recovery,
 * preserving the original frozen idempotency key (`commandID`) and frozen `expected`
 * unit revisions so lost ACKs replay idempotently while concurrent writes trigger HTTP 409
 * and safely land local pixels as a new "未合并的改动" layer.
 */
export function buildRecoveredOpfsCommitArgs(
  rec: RecoveredOpfsOperation,
  manifestID: string,
): {
  label: string
  ops: ImageOperation[]
  operationID: string
  clientCreatedAt: string
  opfsOperationID: string
  recordUndo: false
  explicitExpected: Record<string, string>
  pixelFallback: NonNullable<PendingImageCommand['pixelFallback']>
} {
  if (!isCompleteOpfsOperation(rec) || !rec.meta) {
    throw new Error('OPFS 待恢复条目不完整，已拒绝重放')
  }
  const meta = rec.meta
  return {
    label: `恢复：${meta.label}`,
    ops: [
      {
        op: 'set_layer_pixels',
        id: meta.layerID,
        manifest_root_id: manifestID,
        pixel_bounds: { ...meta.bounds },
      },
    ],
    operationID: meta.commandID || rec.operationID,
    clientCreatedAt: meta.clientCreatedAt!,
    opfsOperationID: rec.operationID,
    recordUndo: false,
    explicitExpected: { ...meta.expected! },
    pixelFallback: {
      sourceLayerName: meta.layerName,
      manifestRootID: manifestID,
      bounds: { ...meta.bounds },
      offsetX: meta.offsetX,
      offsetY: meta.offsetY,
    },
  }
}

export type ImageSaveStatus =
  | { kind: 'loading' }
  | { kind: 'unavailable'; message: string; retryOnReconnect: boolean }
  | { kind: 'idle'; revision: string }
  | { kind: 'saving'; pending: number; revision: string }
  | { kind: 'error'; message: string; revision: string }
  | { kind: 'trashed'; revision: string }

export type PendingImageCommand = {
  evidence?: StrokeEvidence
  operationID: string
  createdAt: string
  label: string
  ops: ImageOperation[]
  expected: Record<string, string>
  state: 'pending' | 'sent'
  local?: boolean
  recordUndo?: boolean
  versionConflict?: boolean
  sizeRejected?: boolean
  conflictCopy?: boolean
  // Frozen independently from the command's wire expectations. A parameter
  // edit requires only attributes, but saving its complete tree needs canvas.
  copyCanvas?: string
  rebased?: boolean
  rebaseEventSeq?: string
  // Document revision at gesture start, distinct from the last write to the face.
  originRevision?: string
  // The write succeeded but fetching intervening revisions failed.
  receipt?: CommandReceipt
  // The projection of an undone merge removes the merged layer and adds
  // back the originals, but the wire command must touch the collection once.
  undoMerge?: { from?: string; predecessor?: string; units?: string[] }
  // Once sent, retries must keep the exact wire ops and idempotency key.
  wireOps?: ImageOperation[]
  wireReader?: ImageReader
  publishedRoots?: Record<string, { id: string; manifest: ImageManifest }>
  beforeState: ImageState
  isPixel: boolean
  /** A rejected reversal must retain its position and never replay over a newer write. */
  undoOrRedo?: 'undo' | 'redo'
  // A predecessor is an actual outbox operation ID, not its ephemeral
  // batch marker. It must still resolve after journal recovery.
  historySource?: { revision?: string; predecessor?: string }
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
    reader?: ImageReader,
  ): Promise<CommandReceipt>
  mergeFace?(id: string, revision: string, layer: string, face: 'image' | 'mask', root: string, signal: AbortSignal): Promise<ImageInputResult['forward']>
  stageEvidence?(id: string, key: string, created: string, target: string, evidence: StrokeEvidence, signal: AbortSignal): Promise<string>
  protectStroke?(id: string, key: string, created: string, evidence: StrokeEvidence): Promise<void>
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

type LayerGroupCommand = {
  id: string
  created: string
  payload: DocumentCommandPayload
  label: string
  before: ImageDocument['unit_revs']
  entry?: UndoEntry
  undo?: boolean
  receipt?: CommandReceipt
}

type TrialFrame = {
  op?: Extract<ImageOperation, { op: 'set_layer_pixels' | 'set_mask_pixels' }>
  evidence?: StrokeEvidence
}
type TrialView = 'composite' | 'light' | 'dark' | 'original'
type HandTrial = {
  layerID: string
  mask: boolean
  revision: string
  check: () => void
  frames: TrialFrame[]
  floor: number
  cursor: number
  view: TrialView
}

export type ImageSessionSnapshot = {
  trial?: { view: TrialView; layerID: string; mask: boolean; changed: boolean; canUndo: boolean; canRedo: boolean; failed: boolean }
  layerGroupPending?: 'saving' | 'confirm' | 'refresh'
  documentID: string
  accountID: string
  tabSessionID: string
  base: ImageDocument | null
  projected: ImageState | null
  revisionEpoch: number
  manifests: ReadonlyMap<string, ImageManifest>
  status: ImageSaveStatus
  notice: string | null
  blockedHistory?: HistoryBlock
  keptHistory: readonly HistoryBlock[]
  conflictNotice: string | null
  canUndo: boolean
  canRedo: boolean
  pendingCount: number
  pendingStrokes: number
  draftCandidates: readonly DraftCandidate[]
  pixelUsage: ReturnType<typeof trimPixelCache> & { bytes: number; lowSpace: boolean }
  localSave?: { drawing: boolean; syncing: boolean; conflict: boolean; sizeRejected?: string; retryIn: number; offline: boolean; durable: boolean; error: string | null; progress: string; diskFailed: boolean }
  firstImportState: 'idle' | 'importing' | 'error'
  firstImportError: string | null
  lastPreviewRevision: string | null
  recoveredOpfsOps: readonly RecoveredOpfsOperation[]
}

type SessionListener = (snapshot: ImageSessionSnapshot, change?: LayerChange) => void

const SIZE_MESSAGE = '文档或操作超过保存上限，已暂停同步。可撤回超限操作。'
const CONFLICT_MESSAGE = '其他位置已修改文档，本机编辑已暂停同步'
const RETRY_DELAYS = [1000, 3000, 10000]
const DETACH_GRACE_MS = 1200
const INVALIDATE_THROTTLE_MS = 200
const UNIT_BATCH_LIMIT = 200

const ACTOR_LABELS: Record<string, string> = {
  photographer: '另一标签页',
  agent: '助手',
  system: '系统',
}

const DOCUMENT_VERSION_CONFLICT_CODES = new Set([
  'creative_document_conflict',
  'creative_revision_conflict',
  'version_conflict',
])

/**
 * Matches ONLY genuine document/revision version conflicts (HTTP 409 with a version-conflict code).
 * Explicitly excludes `idempotency_conflict` and `creative_operation_expired` so idempotency errors
 * never trigger fallback "未合并的改动" layer creation or silent replay.
 */
function isDocumentVersionConflictError(err: unknown): boolean {
  if (err instanceof ApiError) {
    return err.status === 409 && DOCUMENT_VERSION_CONFLICT_CODES.has(err.code)
  }
  if (err && typeof err === 'object') {
    const e = err as { code?: string }
    return typeof e.code === 'string' && DOCUMENT_VERSION_CONFLICT_CODES.has(e.code)
  }
  return false
}

function historyRefused(cmd: PendingImageCommand, err: unknown): boolean {
  return !!cmd.historySource && err instanceof ApiError && err.status === 409 &&
    err.code === 'image_resolution_stale' &&
    !(err.details && typeof err.details === 'object' && 'evidence_expired' in err.details && err.details.evidence_expired)
}

function isTrashedError(err: unknown): boolean {
  if (err instanceof ApiError) {
    return err.code === 'creative_document_trashed' || err.status === 410
  }
  return false
}

function conflictGroup(image: ImageState): ImageLayer[] {
  if (!image.layers.length) throw new Error('本机没有可另存的图层')
  const group: ImageLayer = {
    id: generateLayerID(), name: '未合并的改动', kind: 'group', parent_id: null, order: 0,
    visible: false, color_tag: 'orange',
    blend_mode: image.layers.some((l) => l.kind === 'adjustment') ? 'normal' : 'pass_through', opacity: 1, fill_opacity: 1,
    locked_all: false, locked_position: false, offset_x: 0, offset_y: 0,
    pixel_bounds: { x: 0, y: 0, width: 0, height: 0 },
  }
  const ids = new Map(image.layers.map((layer) => [layer.id, generateLayerID()]))
  const copies = cloneImageState(image).layers
  for (const layer of copies) {
    // This recovery tree is a static copy. A normal add cannot attach
    // the original server-owned painting or claim its group identity.
    delete layer.paint_source
    if (layer.mask) delete layer.mask.paint_source
    layer.id = ids.get(layer.id)!
    layer.parent_id = layer.parent_id ? ids.get(layer.parent_id)! : group.id
    if (!layer.parent_id) throw new Error('本机图层组不完整，无法另存')
  }
  return [group, ...copies]
}

// Reopened snapshots may have the server's object key order. Preserve the
// order of arrays, in particular the layer stack and LUT entries.
function recoveryKey(value: ImageState | ImageLayer | undefined) {
  return JSON.stringify(value, (_, v) => v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : v)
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

export const UNDO_DEPTH = 100
const SAVE_IDLE_MS = 800
const SAVE_MAX_MS = 10_000

// Session-only metadata. Never serialize history markers into a command,
// expected revisions, or the draft journal.
type LocalBatch = {
  historyBefore?: OwnUndoStack
  awaitingReversal?: boolean
  priorCoverage?: Map<string, StrokeEvidence>
  marker: string
  after: Record<string, string>
  kind: 'patch' | 'pixels' | 'single'
  gesture: string
  fields: Map<string, LayerPatch>
}

type PixelOp = Extract<ImageOperation, { op: 'set_layer_pixels' }>
function samePixels(a: PixelOp, b: PixelOp): boolean {
  const sameBounds = (l: ImageBounds, r: ImageBounds) =>
    l.x === r.x && l.y === r.y && l.width === r.width && l.height === r.height
  const x = a.transform_source, y = b.transform_source
  return a.manifest_root_id === b.manifest_root_id && sameBounds(a.pixel_bounds, b.pixel_bounds) &&
    (x && y ? x.manifest_root_id === y.manifest_root_id && sameBounds(x.pixel_bounds, y.pixel_bounds) &&
      x.sampling?.origin_x === y.sampling?.origin_x && x.sampling?.origin_y === y.sampling?.origin_y &&
      x.sampling?.left === y.sampling?.left && x.sampling?.top === y.sampling?.top &&
      x.rotation_rad === y.rotation_rad && x.scale_x === y.scale_x && x.scale_y === y.scale_y : !x && !y)
}

// Only explicit absolute attributes commute. Lock changes, structural and
// pixel operations, recovered commands and frozen retries form boundaries.
function compactPatch(cmd: PendingImageCommand): LayerPatch | null {
  const op = cmd.ops[0]
  if (cmd.opfsOperationID || cmd.ops.length !== 1 ||
      op?.op !== 'update_layers' || op.layers.length !== 1) return null
  const patch = op.layers[0]!
  const old = cmd.beforeState.layers.find((layer) => layer.id === patch.id)
  if (!old || old.locked_all || patch.locked_all !== undefined || patch.locked_position !== undefined ||
      patch.adjustment || patch.mask_properties || patch.clipped !== undefined || patch.locked_pixels !== undefined ||
      patch.locked_transparency !== undefined ||
      (old.locked_position && (patch.offset_x !== undefined || patch.offset_y !== undefined))) return null
  const forward = { ...patch }
  for (const key of Object.keys(patch) as (keyof LayerPatch)[]) {
    if (key === 'id') continue
    if (key !== 'mask_properties' && (patch[key] === undefined || patch[key] === old[key])) delete forward[key]
  }
  return forward
}

// Fold a delta (or its inverse) into the net patch relative to the start of
// the batch. No rescan of the gesture history, no intermediate raster copies.
function foldPatch(cmd: PendingImageCommand, patch: LayerPatch): void {
  const op = cmd.ops[0]
  const layers = op?.op === 'update_layers' ? op.layers.filter((p) => p.id !== patch.id) : []
  const old = cmd.beforeState.layers.find((l) => l.id === patch.id)!
  const next = { ...(op?.op === 'update_layers' && op.layers.find((p) => p.id === patch.id)), ...patch }
  for (const key of Object.keys(next) as (keyof LayerPatch)[]) {
    if (key !== 'id' && key !== 'mask_properties' && next[key] === old[key]) delete next[key]
  }
  if (Object.keys(next).length > 1) layers.push(next)
  cmd.ops = layers.length ? [{ op: 'update_layers', layers }] : []
}

type CommitArgs = {
  evidence?: StrokeEvidence
  label: string
  ops: ImageOperation[]
  operationID?: string
  clientCreatedAt?: string
  opfsOperationID?: string
  pixelFallback?: PendingImageCommand['pixelFallback']
  recordUndo?: boolean
  undoOrRedo?: 'undo' | 'redo'
  explicitExpected?: Record<string, string>
  localEdit?: boolean
  historyEntry?: UndoEntry
}

// Source bindings are server-owned. A hand edit that detached or dirtied
// a source must restore the original unit, never send a forged source object.
function restoreForHistory(before: ImageState, ops: ImageOperation[]) {
  if (ops.length === 1 && ops[0]?.op === 'merge_layers') return ['layers']
  const removed = ops.length === 1 && ops[0]?.op === 'remove_layers' ? ops[0].ids : null
  if (removed && before.layers.some(l => removed.includes(l.id) && (l.paint_source || l.mask?.paint_source)))
    return ['layers']
  if (!ops.length || !ops.every(o => o.op === 'set_layer_pixels' || o.op === 'set_mask_pixels' || o.op === 'set_layer_mask'))
    return
  const units = new Set<string>()
  let restore = false
  for (const op of ops) {
    const layer = before.layers.find(l => l.id === op.id)
    const key = 'layer:' + op.id
    if (op.op === 'set_layer_pixels') {
      restore ||= !!layer?.paint_source?.clean
      units.add(key + ':pixels')
    } else {
      restore ||= !!layer?.mask?.paint_source
      if (op.op === 'set_layer_mask') units.add(key)
      units.add(key + ':mask')
    }
  }
  if (restore) return [...units]
}

export class ImageSession {
  readonly documentID: string
  readonly accountID: string
  readonly thumbnails: LayerThumbnailCache
  readonly onDispose: (() => void)[] = []

  private _tabSessionID: string
  private readonly tabStorage?: TabSessionStorage | null
  private readonly tabWindowScope?: TabWindowScope | null
  private readonly tabLocks?: TabLockManagerLike | null
  private readonly useDefaultBrowserLeases: boolean
  private readonly explicitTabSessionID: boolean
  private tabLeaseClaimed = false
  private tabLeasePromise: Promise<string> | null = null
  private releaseInjectedTabLock: (() => void) | null = null

  private readonly transport: ImageSessionTransport
  private readonly clock: SessionClock
  private readonly opfs?: OpfsDirtyStore
  private readonly listeners = new Set<SessionListener>()
  private readonly selectionRollback = new Set<(selection: Selection | null) => void>()
  private readonly renewedEvidence = new WeakSet<PendingImageCommand>()
  private readonly undoStack = new OwnUndoStack(UNDO_DEPTH)
  // Receipt-only transports cannot assign the next selection's anchor until
  // the server has accepted or skipped the document step.
  private pendingLayerGroup?: LayerGroupCommand
  private historyReceipt?: { selections: [Selection | null, Selection | null][]; reset: boolean; material?: boolean }
  // Deliberately outside PendingImageCommand: no gesture log in OPFS or on the wire.
  private readonly batches = new WeakMap<PendingImageCommand, LocalBatch>()
  private readonly delayed = new Set<LocalBatch>()
  private saveTimer: unknown = null
  private saveDeadline = 0
  private readonly intermediateRoots = new Set<string>()
  private readonly unitLastActor = new Map<string, string>()

  private base: ImageDocument | null = null
  private projected: ImageState | null = null
  private revisionEpoch = 0
  private manifests = new Map<string, ImageManifest>()
  private queue: PendingImageCommand[] = []
  private status: ImageSaveStatus = { kind: 'loading' }
  private blockedHistory?: HistoryBlock
  private keptHistory: HistoryBlock[] = []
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
  private syncPromise: Promise<'unchanged' | 'incremental' | 'full'> | null = null
  private pendingSync = false
  private opening = false
  private pumping = false
  private readonly renderTransform?: TransformRenderer
  private readonly rendering = new Map<string, Promise<LocalRaster>>()
  private completedTransforms = 0
  private readonly publishRaster?: LocalPublisher
  private readonly draftStore?: PixelDraftStore
  private readonly rasters = new Map<string, LocalRaster>()
  private readonly published = new Map<string, string>()
  private retryTimer: unknown = null
  private retryCount = 0
  private localError: string | null = null
  private localProgress = ''
  private uploading: AbortController | null = null
  private writing = Promise.resolve()
  private writeScheduled = false
  private diskFailed = false
  private draftVersion = 0
  private savedVersion = -1
  private draftReadFailed = false
  private draftCandidates: DraftCandidate[] = []
  private decidingDraft = false
  private resolvingConflict = false
  private cacheLimit = 256 * 1024 ** 2
  private pixelUsage = trimPixelCache([], this.cacheLimit)
  private replayBase: ImageState | null = null
  // Session-only, bounded diagnostic trail. No coordinates, layer names,
  // document identifiers, pixel data or raw exceptions leave the editor.
  private readonly penEvents: {
    at: number; sequence: number; phase: string; count: number; epoch: number
  }[] = []

  strokeTrace() { return this.penEvents.map(event => ({ ...event })) }

  recordStroke(sequence: number, phase: StrokeEnd | 'down' | 'lost-capture' |
    'cancel' | 'read' | 'accepted' | 'error' | 'draft' | 'disk-error' | 'ack' | 'present' | 'superseded', count = 0) {
    if (this.penEvents.length >= 768) this.penEvents.splice(0, 128)
    this.penEvents.push({ at: Math.round(performance.now()), sequence, phase, count, epoch: this.revisionEpoch })
  }

  private trial?: HandTrial
  private readonly strokes = new StrokeQueue(
    (target, patch) => this.applyStroke(target, patch),
    () => this.strokeChanged(),
  )
  private readonly strokeCommands = new WeakSet<PendingImageCommand>()
  private strokeCursor: string | null = null
  private strokeConflict = false
  private strokeBarriers = 0
  private disposed = false
  private snapshotCache: ImageSessionSnapshot | null = null

  constructor(options: {
    documentID: string
    accountID: string
    tabSessionID?: string
    tabStorage?: TabSessionStorage | null
    tabWindowScope?: TabWindowScope | null
    tabLocks?: TabLockManagerLike | null
    transport: ImageSessionTransport
    clock: SessionClock
    opfs?: OpfsDirtyStore
    renderTransform?: TransformRenderer
    publishRaster?: LocalPublisher
    draftStore?: PixelDraftStore
  }) {
    this.documentID = options.documentID
    this.accountID = options.accountID
    this.thumbnails = new LayerThumbnailCache(options.accountID, options.documentID)
    this.tabStorage = options.tabStorage
    this.tabWindowScope = options.tabWindowScope
    this.tabLocks = options.tabLocks
    this.explicitTabSessionID = options.tabSessionID !== undefined
    this.useDefaultBrowserLeases =
      options.tabSessionID === undefined &&
      options.tabStorage === undefined &&
      options.tabWindowScope === undefined &&
      options.tabLocks === undefined &&
      getDefaultWindowScope() !== null
    this._tabSessionID =
      options.tabSessionID ?? resolveTabSessionID(options.tabStorage, options.tabWindowScope)
    this.transport = options.transport
    this.clock = options.clock
    this.opfs = options.opfs
    this.renderTransform = options.renderTransform
    this.publishRaster = options.publishRaster
    this.draftStore = options.draftStore
  }

  get tabSessionID(): string {
    return this._tabSessionID
  }

  private async ensureTabSessionClaimed(): Promise<string> {
    if (this.explicitTabSessionID || this.tabLeaseClaimed) {
      return this._tabSessionID
    }
    if (!this.tabLeasePromise) {
      this.tabLeasePromise = claimTabSessionLease({
        candidateID: this._tabSessionID,
        storage: this.tabStorage,
        windowScope: this.tabWindowScope,
        locks: this.tabLocks,
        useDefaultBrowserLeases: this.useDefaultBrowserLeases,
      }).then((res) => {
        this.tabLeaseClaimed = true
        this.releaseInjectedTabLock = res.release
        if (res.tabSessionID !== this._tabSessionID) {
          this._tabSessionID = res.tabSessionID
          this.snapshotCache = null
        }
        return this._tabSessionID
      })
    }
    return this.tabLeasePromise
  }

  get renderedTransformCount(): number {
    return this.completedTransforms
  }

  get isDisposed(): boolean {
    return this.disposed
  }

  get hasUnsaved(): boolean {
    return !!this.pendingLayerGroup || this.pendingStrokes > 0 || this.queue.length > 0 || this.inFlightOpfsCount > 0
  }

  get drawing(): boolean {
    return this.strokes.active
  }

  get pendingStrokes(): number {
    return this.strokes.size
  }

  // The outbox, OPFS, history, exports and assistant always read projected.
  // Only the brush and the viewport opt in to this temporary face.
  brushState(): ImageState | null {
    const trial = this.trial
    const frame = trial?.frames[trial.cursor - 1]
    return this.projected && trial && frame?.op && trial.view !== 'original' &&
      this.projected.layers.some(l => l.id === trial.layerID)
      ? applyImageOps(this.projected, [frame.op]) : this.projected
  }

  startTrial(layerID: string, mask: boolean) {
    if (!this.base || this.trial || this.pendingStrokes || this.base.trashed_at || this.disposed || !this.historyAvailable())
      throw new Error('请先完成当前编辑')
    const layer = this.projected?.layers.find(l => l.id === layerID)
    if (!layer || layer.locked_all || (mask ? !layer.mask?.enabled : layer.kind !== 'pixel' || layer.locked_pixels))
      throw new Error('请选择可绘制的像素图层或蒙版')
    this.trial = { layerID, mask, frames: [], floor: 0, cursor: 0, view: 'composite', revision: this.base.revision,
      check: this.guardRender([layerID], mask ? 'mask' : 'pixels', false) }
    this.emit()
  }

  viewTrial(view: TrialView | 'undo' | 'redo') {
    const trial = this.trial
    if (!trial || this.pendingStrokes) return
    if (view === 'undo' || view === 'redo') {
      trial.cursor = Math.max(trial.floor, Math.min(trial.frames.length, trial.cursor + (view === 'undo' ? -1 : 1)))
      if (trial.view === 'original') trial.view = 'composite'
    } else trial.view = view
    this.revisionEpoch++
    this.emit()
  }

  discardTrial() {
    const trial = this.trial
    if (!trial) return
    this.trial = undefined
    // A sealed readback may still be awaiting its device. Its captured
    // trial identity will no longer match when it returns.
    if (this.pendingStrokes) {
      this.strokes.dispose()
      this.strokes.error = null
    }
    this.releaseTrialFrames(trial.frames)
    this.revisionEpoch++
    this.strokeChanged()
  }

  async acceptTrial() {
    const trial = this.trial
    if (!trial || this.drawing) return
    await this.flushStrokes()
    if (this.trial !== trial || this.pendingStrokes) return
    const frame = trial.frames[trial.cursor - 1]
    if (!frame || !this.base) return
    trial.check()
    if (this.queue[0]?.versionConflict || this.strokeConflict || this.localError || this.resolvingConflict)
      throw new Error('请先处理原稿的保存问题，试画已保留')
    const evidence = frame.evidence && { ...frame.evidence, revision: this.base.revision, readRevision: trial.revision }
    // install projects synchronously. One local command owns the exact
    // raster already shown, even when publication happens later.
    this.trial = undefined
    const before = this.projected
    try {
      if (frame.op) await this.install({ label: '采用试画', localEdit: true, ops: [frame.op], evidence })
      else if (evidence) {
        this.enqueueProtection(evidence)
        this.emit()
      }
    } catch (error) {
      if (this.projected === before && !this.disposed) {
        this.trial = trial
        this.emit()
      }
      throw error
    } finally {
      if (this.trial !== trial) this.releaseTrialFrames(trial.frames, [frame])
    }
  }

  // A same-colour frame shares its predecessor's pixels. Evicting one
  // must not invalidate a retained frame, including the adopted root.
  private releaseTrialFrames(removed: TrialFrame[], kept: TrialFrame[] = []) {
    const live = new Set(kept.map(f => f.op))
    this.discardStaged(removed.flatMap(f => f.op && !live.has(f.op) ? [f.op] : []))
  }

  private addTrialFrame(trial: HandTrial, frame: TrialFrame) {
    frame.op ??= trial.frames[trial.cursor - 1]?.op
    const prior = trial.frames[trial.cursor - 1]?.evidence
    if (prior) {
      const next = frame.evidence
      frame.evidence = next ? { ...next, unchanged: prior.unchanged || next.unchanged,
        encoded: combineCoverage(prior.encoded, next.encoded, this.projected!.canvas.width) } : prior
    }
    const removed = trial.frames.splice(trial.cursor)
    trial.frames.push(frame)
    // Keep a bounded undo window. Each root is self-contained and shares
    // unchanged pixel blocks. Removing an old step never drops current ink.
    const retained = () => trial.frames.flatMap(f => f.op ? this.rasters.get(f.op.manifest_root_id) ?? [] : [])
    // The first retained frame becomes a non-undoable base. A jump
    // from it to the original would roll back every evicted pen at once.
    if (trial.frames.length > 100) trial.floor = 1
    while (trial.frames.length > 1 && (trial.frames.length > 101 ||
      trimPixelCache(retained(), Infinity).resident > this.cacheLimit)) {
      removed.push(trial.frames.shift()!)
      trial.floor = 1
    }
    trial.cursor = trial.frames.length
    if (removed.length) this.releaseTrialFrames(removed, trial.frames)
    this.revisionEpoch++
    this.emit()
  }

  beginStroke(layerID: string, mask: boolean): StrokeTicket {
    if (this.trial && !this.pendingStrokes) this.trial.check()
    if (this.trial && (this.trial.layerID !== layerID || this.trial.mask !== mask || this.trial.view === 'original'))
      throw new Error('请返回正在试画的目标，或先采用、放弃试画')
    if (!this.base || this.base.trashed_at || this.disposed || !this.projected || !this.publishRaster) {
      throw new Error('本地图像会话不可用')
    }
    if (this.resolvingConflict || this.strokeConflict || this.queue[0]?.versionConflict ||
        this.strokeBarriers || this.historyReceipt || this.pendingLayerGroup || this.draftCandidates.length) {
      throw new Error('请先处理待完成的编辑')
    }
    const layer = this.projected.layers.find((l) => l.id === layerID)
    if (!layer || layer.locked_all || (mask ? !layer.mask?.enabled : layer.kind !== 'pixel' || layer.locked_pixels)) {
      throw new Error('当前图层或蒙版不可编辑')
    }
    if (!this.pendingStrokes) this.strokeCursor = this.undoStack.cursor
    const roots = (mask ? [layer.mask?.manifest_root_id] : [layer.manifest_root_id, layer.transform_source?.manifest_root_id])
      .filter((id): id is string => !!id)
    const ticket = this.strokes.begin({ layerID, mask, roots, readRevision: this.base.revision })
    this.recordStroke(ticket.sequence, 'down', this.strokes.size)
    return ticket
  }

  async checkTrialEditor(original: string, signal: AbortSignal) {
    const fail = () => new Error('无法确认原页面的手修已同步，未采用试画')
    if (this.draftReadFailed || this.disposed || !this.base) throw fail()
    if (original === this.tabSessionID) return
    const locks = this.tabLocks === undefined ? getDefaultLockManager() : this.tabLocks
    const store = this.draftStore
    if (!locks || !store?.hasPending || !/^[A-Za-z0-9._-]+$/.test(original)) throw fail()
    await locks.request(TAB_SESSION_LOCK_PREFIX + original, { mode: 'exclusive', ifAvailable: true }, async lock => {
      if (!lock || await store.hasPending!(original)) throw fail()
    })
    signal.throwIfAborted()
    if (this.disposed) throw fail()
  }

  // Observe saves without draining the pen queue or acquiring its edit barrier.
  // Structural edits and changes to an ancestor can affect every selected face.
  pendingAgentInputs(ids: readonly string[], structureOnly = false): boolean {
    if (!this.pendingStrokes && !this.queue.length) return false
    if (!ids.length && !structureOnly) return true
    const layers = this.projected?.layers ?? []
    const requested = new Set(ids)
    const selected = new Set(requested)
    const parents = new Map(layers.map(layer => [layer.id, layer.parent_id]))
    for (const id of selected) {
      const parent = parents.get(id)
      if (parent) selected.add(parent)
    }
    for (const layer of layers) {
      let parent = layer.parent_id
      while (parent) {
        if (requested.has(parent)) {
          selected.add(layer.id)
          break
        }
        parent = parents.get(parent) ?? null
      }
    }
    if (this.strokes.targets.some(target => selected.has(target.layerID))) return true
    return this.queue.some(cmd => (cmd.evidence && selected.has(cmd.evidence.layerID)) ||
      writtenUnitsForOps(cmd.beforeState, cmd.ops).some(unit =>
        unit === 'layers' || unit === 'canvas' || selected.has(unit.split(':')[1]!)))
  }

  flushStrokes(): Promise<void> {
    return this.strokes.flush()
  }

  private async afterStrokes<T>(action: () => Promise<T>): Promise<T> {
    if (this.strokes.active) throw new Error('请先完成当前笔迹')
    this.strokeBarriers++
    try {
      await this.flushStrokes()
      return action()
    } finally {
      this.strokeBarriers--
    }
  }

  private strokeChanged() {
    if (this.disposed) return
    if (!this.pendingStrokes) {
      if (this.detachRequested && !this.attachedCount && this.detachTimer === null) this.expireDetachedHistory()
      this.strokeCursor = null
      if (this.strokeConflict) {
        this.strokeConflict = false
        this.recomputeProjected()
      }
      this.resumeInvalidation()
      this.maybeDispose()
    }
    this.updateStatus()
    this.emit()
  }

  // No raster or history entry. Keep the gesture's own id and its exact
  // position among pending writes, including across detach and OPFS replay.
  private enqueueProtection(evidence: StrokeEvidence) {
    this.queue.push({
      operationID: crypto.randomUUID(), createdAt: new Date(this.clock.now()).toISOString(),
      label: '同色笔迹', evidence, ops: [], expected: {}, state: 'pending', isPixel: false,
      local: true, recordUndo: false, beforeState: cloneImageState(this.projected!),
    })
    if (this.strokeConflict) this.isolateLocalBranch()
    void this.checkpoint()
    this.updateStatus()
    void this.pump()
  }

  private async applyStroke(target: StrokeTarget, patch: StrokePatch) {
    const { layerID, mask, roots, predecessor } = target
    const trial = this.trial
    const layer = this.brushState()?.layers.find((l) => l.id === layerID)
    if (!layer || this.disposed || !this.base || !this.projected) throw new Error('笔迹源已失效')
    const evidence: StrokeEvidence | undefined = patch.coverage && {
      ...patch.coverage, stageID: crypto.randomUUID(), sessionID: this.tabSessionID,
      revision: this.base.revision, readRevision: target.readRevision ?? this.base.revision,
      layerID, face: mask ? 'mask' : 'image',
    }
    if (!patch.tiles.length) {
      if (trial && evidence) this.addTrialFrame(trial, { evidence })
      else if (evidence) this.enqueueProtection(evidence)
      return
    }
    const root = mask ? layer.mask?.manifest_root_id : layer.manifest_root_id
    const resolved = root && (this.published.get(root) ?? root)
    // A receipt can rename the preceding pen-up's root and reorder its slots
    // while this readback is in flight. Keep the remote names for publication
    // but prefer its pinned local bytes if an edge needs to grow.
    const alias = resolved && [predecessor, ...roots].find((id) => id && this.published.get(id) === resolved)
    const raster = await strokeRaster(layer, mask, patch, resolved ? this.manifests.get(resolved) : undefined,
      resolved ? this.rasters.get(resolved)?.tiles ?? [] : [], this.rasters.values(),
      alias ? this.rasters.get(alias) : undefined)
    if (trial !== this.trial) return
    if (this.disposed || this.undoStack.cursor !== this.strokeCursor) throw new Error('笔迹处理期间历史已变化')
    const hasPixels = !!raster.manifest.tiles.length
    if (!hasPixels && !root) {
      if (trial && evidence) this.addTrialFrame(trial, { evidence })
      else if (evidence) this.enqueueProtection(evidence)
      return
    }
    if (evidence) evidence.revision = this.base.revision
    const id = hasPixels ? this.stageReady(raster) : ''
    const op: ImageOperation = mask
      ? { op: 'set_mask_pixels', id: layerID, manifest_root_id: id }
      : { op: 'set_layer_pixels', id: layerID, manifest_root_id: id,
          pixel_bounds: hasPixels ? raster.manifest.bounds : { x: 0, y: 0, width: 0, height: 0 } }
    if (trial) {
      this.addTrialFrame(trial, { op, evidence })
      target.appliedEpoch = this.revisionEpoch
      return
    }
    try {
      const accepted = this.install({ label: mask ? '绘制蒙版' : '绘制', ops: [op], localEdit: true, evidence }, true)
      // install updates the projection synchronously. Capture this pen's
      // version before any later pen, undo or receipt can advance it.
      const epoch = this.revisionEpoch
      await accepted
      target.appliedEpoch = epoch
    } catch (err) {
      this.discardStaged([op])
      throw err
    }
  }

  // Capture dependencies before GPU/Worker readback. No await is allowed
  // between the final check and commitOps, which installs the outbox entry.
  guardRender(ids: readonly string[], face: 'both' | 'mask' | 'pixels' = 'both', tree = true) {
    const keys = tree ? ['canvas', 'layers'] : ['canvas']
    for (const id of ids) {
      keys.push('layer:' + id)
      if (face !== 'mask') keys.push('layer:' + id + ':pixels')
      if (face !== 'pixels') keys.push('layer:' + id + ':mask')
    }
    const revisions = this.base?.unit_revs
    const cursor = this.undoStack.cursor
    return () => {
      const head = this.base?.unit_revs
      if (!head || !revisions || this.disposed || this.pendingStrokes || this.undoStack.cursor !== cursor ||
        keys.some(key => head[key] !== revisions[key] &&
          (!head[key] || !this.ownRevisions.has(Number(head[key]))))) {
        throw new Error('编辑期间图层或画布已变化，请确认后重试')
      }
    }
  }

  // A confirmed action keeps its cursor until its reversal settles.
  // Drawing and selection guards use the optimistic cursor so a pen drawn
  // over a pending undo does not jump on receipt.
  historyCursor(): string | null {
    for (const cmd of this.queue) {
      const batch = this.batches.get(cmd)
      if (cmd.undoOrRedo && batch?.awaitingReversal && batch.historyBefore) return batch.historyBefore.cursor
    }
    return this.undoStack.cursor
  }

  private selectionGeneration = 0

  resetSelectionHistory(): void {
    this.selectionGeneration++
    if (this.historyReceipt) {
      this.historyReceipt.selections.length = 0
      this.historyReceipt.reset = true
    }
    this.undoStack.resetSelections()
  }

  recordSelection(before: Selection | null, after: Selection | null): void {
    if (before === after) return
    if (this.pendingStrokes && !this.drawing && !this.strokes.error) {
      const generation = this.selectionGeneration
      void this.strokes.afterPen(async () => {
        if (generation !== this.selectionGeneration) return
        this.recordSelectionNow(before, after)
        this.strokes.restoreSelection(after)
      }, false).catch(() => { /* Disposed tabs own no selection history. */ })
      return
    }
    this.recordSelectionNow(before, after)
  }

  private recordSelectionNow(before: Selection | null, after: Selection | null) {
    if (this.historyReceipt && !this.historyReceipt.material) {
      this.historyReceipt.selections.push([before, after])
      return
    }
    const hadRedo = this.undoStack.canRedo
    this.undoStack.recordSelection(before, after)
    if (hadRedo && !this.undoStack.canRedo) {
      if (this.intermediateRoots.size) this.trimPixels()
      this.emit()
    }
  }

  onSelectionRollback(listener: (selection: Selection | null) => void): () => void {
    this.selectionRollback.add(listener)
    return () => this.selectionRollback.delete(listener)
  }

  pairSelection(before: Selection | null, after: Selection | null): void {
    this.undoStack.pairSelection(before, after)
  }

  canStepSelection(redo: boolean): boolean {
    return !this.historyReceipt && this.undoStack.canStepSelection(redo)
  }

  stepSelection(redo: boolean): Selection | null | undefined {
    return this.historyReceipt ? undefined : this.undoStack.stepSelection(redo)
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
        trial: this.trial && { layerID: this.trial.layerID, mask: this.trial.mask, view: this.trial.view,
          changed: this.trial.cursor > 0, canUndo: this.trial.cursor > this.trial.floor, canRedo: this.trial.cursor < this.trial.frames.length, failed: !!this.strokes.error },
        revisionEpoch: this.revisionEpoch,
        manifests: this.manifests,
        status: this.status,
        notice: this.notice,
        blockedHistory: this.blockedHistory,
        keptHistory: this.keptHistory,
        conflictNotice: this.conflictNotice,
        canUndo: this.historyAvailable() && (this.strokes.sealed || this.undoStack.canUndo),
        canRedo: this.historyAvailable() && this.undoStack.canRedo,
        draftCandidates: this.draftCandidates,
        pixelUsage: { ...this.pixelUsage, bytes: 0, lowSpace: false, ...this.draftStore?.usage?.() },
        localSave: this.pendingStrokes || this.queue.some((c) => c.local) ? {
          drawing: this.drawing, syncing: this.pumping,
          // Restore a failed readback before offering the conflict copy.
          conflict: !!this.queue[0]?.versionConflict && !this.strokes.error,
          sizeRejected: this.queue[0]?.sizeRejected ? this.queue[0].label || '本机编辑' : undefined,
          retryIn: this.retryTimer === null ? 0 : RETRY_DELAYS[this.retryCount - 1]! / 1000,
          offline: !this.clock.online(), durable: !this.pendingStrokes && this.savedVersion === this.draftVersion,
          error: this.strokes.error?.message ?? this.localError, progress: this.localProgress, diskFailed: this.diskFailed,
        } : undefined,
        layerGroupPending: !this.pendingLayerGroup ? undefined : this.historyReceipt ? 'saving'
          : this.pendingLayerGroup.receipt ? 'refresh' : 'confirm',
        pendingCount: this.queue.length,
        pendingStrokes: this.pendingStrokes,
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

  private emit(change?: LayerChange): void {
    this.snapshotCache = null
    const snap = this.snapshot()
    for (const listener of this.listeners) {
      listener(snap, change)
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
    // A lost response can leave the server one revision ahead. Until the
    // frozen request is reconciled, show its original local projection once.
    let state = this.replayBase ?? this.base.image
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
    if (this.queue.length || this.pendingStrokes) {
      this.status = { kind: 'saving', pending: this.queue.length + this.pendingStrokes, revision: this.base.revision }
      return
    }
    this.status = { kind: 'idle', revision: this.base.revision }
  }

  clearNotice(): void {
    if (this.notice === null && this.conflictNotice === null) return
    this.notice = null
    this.blockedHistory = undefined
    this.conflictNotice = null
    this.emit()
  }

  setNotice(message: string | null): void {
    this.blockedHistory = undefined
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
      this.strokes.cancelActive()
      this.discardTrial()
      this.detachRequested = true
      if (this.detachTimer !== null) this.clock.clearTimeout(this.detachTimer)
      this.detachTimer = this.clock.setTimeout(() => {
        this.detachTimer = null
        if (this.pendingStrokes) return
        this.expireDetachedHistory()
        this.maybeDispose()
      }, DETACH_GRACE_MS)
      // Even an empty outbox can call maybeDispose synchronously. Install
      // the grace timer first so a remount can reuse the session and pool.
      this.flushPending()
    }
  }

  private expireDetachedHistory() {
    // Pending writes can outlive the editor. After the StrictMode grace
    // period a later attach starts a new history, even while offline.
    this.undoStack.clear()
    this.blockedHistory = undefined
    this.keptHistory = []
    if (this.intermediateRoots.size) void this.checkpoint()
    for (const cmd of this.queue) {
      cmd.recordUndo = false
      this.batches.delete(cmd)
      const resolver = this.pendingResolvers.get(cmd.operationID)
      if (resolver) resolver.recordUndo = false
    }
    this.queue = this.queue.filter((cmd) => cmd.ops.length || cmd.evidence)
    this.updateStatus()
    this.snapshotCache = null
  }

  private maybeDispose(): void {
    if (this.disposed || !this.detachRequested || this.attachedCount > 0 || this.detachTimer !== null) return
    if (this.hasUnsaved || this.pumping) return
    this.dispose()
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.strokes.dispose()
    this.clearDebounce()
    this.clearRetry()
    this.uploading?.abort()
    void this.writing.then(() => {
      this.rasters.clear()
      this.draftStore?.release?.()
    })
    if (this.detachTimer !== null) {
      this.clock.clearTimeout(this.detachTimer)
      this.detachTimer = null
    }
    if (this.invalidateTimer !== null) {
      this.clock.clearTimeout(this.invalidateTimer)
      this.invalidateTimer = null
    }
    if (this.releaseInjectedTabLock) {
      try {
        this.releaseInjectedTabLock()
      } catch {
        // Ignore lock release errors.
      }
      this.releaseInjectedTabLock = null
    }
    for (const fn of this.onDispose.splice(0)) {
      try {
        fn()
      } catch {
        // Ignore cleanup errors.
      }
    }
    this.listeners.clear()
    this.selectionRollback.clear()
  }

  private restoreDraft(saved: PixelDraft): void {
    for (const [root, raster] of saved.rasters) {
      this.rasters.set(root, raster)
      this.manifests.set(root, raster.manifest)
    }
    const first = saved.commands[0]!
    // The remote head may already have deleted or replaced a layer that
    // unsent work depends on. Reconstruct the local view from its own base.
    this.replayBase = first.beforeState
    if (first.wireOps || first.evidence?.inputID) {
      for (const [root, published] of Object.entries(first.publishedRoots ?? {})) {
        this.published.set(root, published.id)
        this.manifests.set(published.id, published.manifest)
      }
    }
    this.queue = saved.commands.map((cmd) => {
      const evidence = cmd.evidence && { ...cmd.evidence }
      if (evidence && 'sampleRevision' in evidence) {
        // A legacy stage may have lost its receipt. Its payload changes, so
        // use a fresh staging key only for an input we have not received.
        delete evidence.sampleRevision
        if (!evidence.inputID) evidence.stageID = crypto.randomUUID()
      }
      return { ...cmd, evidence, state: 'pending', recordUndo: false }
    })
    this.savedVersion = this.draftVersion
    if (first.versionConflict) this.localError = first.sizeRejected ? SIZE_MESSAGE : CONFLICT_MESSAGE
    this.notice = '已恢复本机未同步的编辑'
    this.trimPixels()
  }

  async decideDraft(action: 'restore' | 'keep' | 'discard', candidate?: DraftCandidate): Promise<void> {
    if (this.decidingDraft || this.disposed || !this.draftCandidates.length) return
    if (action === 'keep') {
      this.draftCandidates = []
      this.emit()
      return
    }
    if (!candidate || !this.draftCandidates.includes(candidate) || !this.draftStore?.claim || this.queue.length) return
    this.decidingDraft = true
    try {
      const saved = await this.draftStore.claim(candidate, action === 'discard')
      if (this.disposed) {
        this.draftStore.release?.()
        return
      }
      if (saved) {
        this.restoreDraft(saved)
        this.draftCandidates = []
        this.revisionEpoch++
        this.recomputeProjected()
        await this.loadDraftManifests()
        this.updateStatus()
        void this.pump()
      } else {
        this.draftCandidates = this.draftCandidates.filter((item) => item !== candidate)
      }
    } finally {
      this.decidingDraft = false
      this.emit()
    }
  }

  // A failed cold read has no authoritative head yet. Do not expose the
  // blank-document editor or write a new journal over an unread draft.
  open(): void {
    if (this.disposed || this.base || this.opening) return
    this.opening = true
    void this.start().catch((error: unknown) => {
      if (this.disposed) return
      this.status = {
        kind: 'unavailable', message: this.clock.online() ? errorText(error) : '网络已断开，联网后将重新读取文档',
        retryOnReconnect: isTransientImageError(error),
      }
      this.emit()
    }).finally(() => { this.opening = false })
  }

  /** Initial load of full document + missing manifest roots + tab-scoped OPFS dirty recovery. */
  async start(): Promise<ImageDocument> {
    this.status = { kind: 'loading' }
    this.emit()
    await this.ensureTabSessionClaimed()
    if (this.disposed) {
      return this.base ?? (await this.transport.readDocument(this.documentID))
    }
    const doc = await this.transport.readDocument(this.documentID)
    if (this.disposed) return doc
    await this.syncMissingManifests(doc.image)
    this.base = doc
    if (!doc.trashed_at && this.draftStore) {
      try {
        const saved = await this.draftStore.read(this.tabSessionID)
        if (saved?.commands.length && !this.disposed) {
          this.restoreDraft(saved)
        } else if (!this.disposed) {
          this.draftCandidates = await this.draftStore.candidates?.(this.tabSessionID).catch(() => []) ?? []
        }
      } catch {
        this.draftReadFailed = true
        this.notice = '无法读取本机草稿，已保留原文件。本次编辑请等待同步完成再离开'
      }
    }
    this.revisionEpoch += 1
    this.recomputeProjected()
    if (this.replayBase) await this.loadDraftManifests()
    this.updateStatus()
    await this.refreshRecoveredOpfsOps()
    this.emit()
    if (this.queue.length) void this.pump()
    return doc
  }

  async refreshRecoveredOpfsOps(): Promise<readonly RecoveredOpfsOperation[]> {
    if (!this.opfs || this.disposed) return []
    try {
      const tabID = await this.ensureTabSessionClaimed()
      if (this.disposed) return []
      const entries = await this.opfs.listDirty(this.accountID, this.documentID, tabID)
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
      // Strictly filter out incomplete/partial OPFS entries (missing tiles, missing complete flag,
      // or missing frozen expected revisions) so half-written edits NEVER enter recovery!
      this.recoveredOpfsOps = [...grouped.values()].filter((op) => isCompleteOpfsOperation(op))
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

  private async loadDraftManifests(): Promise<void> {
    try {
      if (this.replayBase) await this.syncMissingManifests(this.replayBase)
      if (this.projected) await this.syncMissingManifests(this.projected)
    } catch {
      this.notice = '部分原图暂时无法读取，本机草稿仍保留'
    }
  }

  private async syncMissingManifests(state: ImageState): Promise<void> {
    const needed = [...collectManifestRootIDs(state)].filter((id) => !id.startsWith('local-') && !this.manifests.has(id))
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
   * Persists dirty tiles into tab-and-operation-isolated OPFS BEFORE publishing the
   * commit-complete metadata record. Tiles are flushed completely first; metadata with
   * `complete: true`, `expectedTileKeys`, frozen `expected`, and frozen `commandID` is
   * written strictly last so an interrupted write can never masquerade as complete.
   */
  async writeOpfsDirtyTiles(
    operationID: string,
    tiles: readonly { tileKey: string; wire: Uint8Array }[],
    meta?: OpfsDirtyOpMeta,
  ): Promise<void> {
    if (!this.opfs || tiles.length === 0) return
    this.inFlightOpfsCount += 1
    try {
      const tabID = await this.ensureTabSessionClaimed()
      // Step 1: Flush ALL dirty tile files first (strict sequential barrier before meta.json).
      await Promise.all(
        tiles.map((t) =>
          this.opfs!.putDirty(
            {
              accountID: this.accountID,
              documentID: this.documentID,
              tabSessionID: tabID,
              operationID,
              tileKey: t.tileKey,
            },
            t.wire,
          ),
        ),
      )
      // Step 2: Only after all tiles have durably flushed, publish the complete metadata commit record.
      if (meta && this.opfs.putOpMeta) {
        const pixelUnitKey = `layer:${meta.layerID}:pixels`
        const frozenExpected =
          meta.expected && Object.keys(meta.expected).length > 0
            ? { ...meta.expected }
            : this.base?.unit_revs[pixelUnitKey] !== undefined
              ? expectedMapForUnits(this.base.unit_revs, ['canvas', 'layer:' + meta.layerID, pixelUnitKey])
              : undefined
        const expectedTileKeys =
          meta.expectedTileKeys && meta.expectedTileKeys.length > 0
            ? [...new Set(meta.expectedTileKeys)]
            : [...new Set(tiles.map((t) => t.tileKey))]
        const committedMeta: OpfsDirtyOpMeta = {
          ...meta,
          commandID: meta.commandID || operationID,
          clientCreatedAt: meta.clientCreatedAt || new Date(this.clock.now()).toISOString(),
          expected: frozenExpected,
          expectedTileKeys,
          complete: meta.complete ?? true,
        }
        await this.opfs.putOpMeta(
          this.accountID,
          this.documentID,
          tabID,
          operationID,
          committedMeta,
        )
      }
    } finally {
      this.inFlightOpfsCount = Math.max(0, this.inFlightOpfsCount - 1)
      this.maybeDispose()
    }
  }

  async recoverOpfsDirtyTiles(): Promise<OpfsDirtyEntry[]> {
    if (!this.opfs) return []
    const tabID = await this.ensureTabSessionClaimed()
    return this.opfs.listDirty(this.accountID, this.documentID, tabID)
  }

  /** Sets first-import progress state when importing frozen source_origin.initial_content_revision_id. */
  setFirstImportState(state: 'idle' | 'importing' | 'error', error: string | null = null): void {
    this.firstImportState = state
    this.firstImportError = error
    this.emit()
  }

  async stagePixels(bounds: ImageBounds, tiles: readonly DecodedTileSlice[], edge: 256 | 512 = 512, source?: ImportSource): Promise<string> {
    return this.stageRaster(bounds, tiles, edge, 'rgba8', source)
  }

  async stageMask(bounds: ImageBounds, tiles: readonly DecodedTileSlice[], edge: 256 | 512 = 512): Promise<string> {
    return this.stageRaster(bounds, tiles, edge, 'r8')
  }

  async stagePatch(
    root: string,
    changed: readonly DecodedTileSlice[],
    removed: readonly { tx: number; ty: number }[],
  ): Promise<string> {
    if (!this.publishRaster || this.disposed) throw new Error('本地图像会话不可用')
    const resolved = this.published.get(root) ?? root
    const base = this.manifests.get(resolved)
    if (!base) throw new Error('编辑目标清单未就绪')
    const local = this.rasters.get(resolved)
    return this.stageReady(await patchRaster(base, local?.tiles ?? [], changed, removed, this.rasters.values()))
  }

  private async stageRaster(bounds: ImageBounds, tiles: readonly DecodedTileSlice[], edge: 256 | 512,
    format: ImageManifest['pixel_format'], source?: ImportSource): Promise<string> {
    if (!this.publishRaster || this.disposed) throw new Error('本地图像会话不可用')
    const raster = await localRaster(bounds, tiles, edge, this.rasters.values(), format)
    if (source) raster.source = source
    return this.stageReady(raster)
  }

  private stageReady(raster: LocalRaster): string {
    if (this.disposed) throw new Error('本地图像会话已关闭')
    const root = 'local-' + crypto.randomUUID()
    this.rasters.set(root, raster)
    this.manifests = new Map(this.manifests).set(root, raster.manifest)
    return root
  }

  // Only pre-affine OPFS drafts carry deferred local raster roots.
  deferredTransform(root: string): DeferredTransform | undefined {
    const recipe = this.rasters.get(root)?.deferred
    if (!recipe || this.rasters.has(recipe.sourceRoot)) return recipe
    const remote = this.published.get(recipe.sourceRoot)
    return remote ? { ...recipe, sourceRoot: remote } : recipe
  }

  private async materialize(root: string): Promise<LocalRaster> {
    const raster = this.rasters.get(root)
    if (!raster) throw new Error('缺少本地像素')
    const recipe = this.deferredTransform(root)
    if (!recipe) return raster
    const existing = this.rendering.get(root)
    if (existing) return existing
    const render = this.renderTransform
    if (!render) throw new Error('无法生成变换像素')
    const work = (async () => {
      let source = this.manifests.get(recipe.sourceRoot)
      if (!source && !recipe.sourceRoot.startsWith('local-')) {
        const loaded = await this.transport.batchGetManifests([recipe.sourceRoot])
        source = loaded[recipe.sourceRoot]
        if (source) this.registerManifest(recipe.sourceRoot, source)
      }
      if (!source) throw new Error('缺少变换原图')
      const local = this.rasters.get(raster.deferred!.sourceRoot) ??
        [...this.rasters].find(([id]) => this.published.get(id) === recipe.sourceRoot)?.[1]
      const slices = await render(recipe, source, local)
      const result = await localRaster(raster.manifest.bounds, slices, source.tile_edge === 256 ? 256 : 512, this.rasters.values())
      this.completedTransforms++
      if (!this.disposed && this.rasters.get(root) === raster) {
        this.rasters.set(root, result)
        this.manifests = new Map(this.manifests).set(root, result.manifest)
        this.emit()
      }
      return result
    })()
    this.rendering.set(root, work)
    try { return await work } finally { this.rendering.delete(root) }
  }

  // Strict reads use the exact same pixels as publication, including when both
  // request a result concurrently. Bind tiles before the first GPU strip read.
  async pixelsForRead(layers: readonly ImageLayer[], adopt: (id: string, tile: LocalTile) => void) {
    const manifests = new Map(this.manifests)
    const roots = new Set(layers.flatMap((layer) => [layer.manifest_root_id, layer.mask?.manifest_root_id]))
    for (const root of roots) {
      if (!root?.startsWith('local-')) continue
      if (!this.rasters.has(root)) {
        const remote = this.published.get(root)
        const manifest = remote && this.manifests.get(remote)
        if (!manifest) throw new Error('缺少图层像素')
        manifests.set(root, manifest)
        continue
      }
      const raster = await this.materialize(root)
      manifests.set(root, raster.manifest)
      raster.tiles.forEach((tile, i) => adopt(raster.manifest.tiles[i]!.tile_id, tile))
    }
    return manifests
  }

  setPixelBudget(limit: number): void {
    this.cacheLimit = limit
    this.trimPixels()
    this.emit()
  }

  releasePixelCache(): void {
    this.trimPixels(0)
    this.emit()
  }

  discardStaged(ops: ImageOperation[]): void {
    this.discardStagedRoots(localRoots(ops))
  }

  discardStagedRoots(roots: Iterable<string>): void {
    const pinned = this.strokeRoots()
    for (const root of roots) {
      if (pinned.has(root) || this.queue.some((cmd) => localRoots(cmd.ops).has(root)) || this.published.has(root)) continue
      this.rasters.delete(root)
      this.manifests.delete(root)
    }
    this.trimPixels()
  }

  private strokeRoots() {
    return new Set(this.strokes.targets.flatMap(({ roots, predecessor }) => predecessor ? [...roots, predecessor] : roots))
  }

  // Sweep only superseded roots. A freshly staged raster may still be
  // owned by a rendering task that has not enqueued its command yet.
  private retainedRoots(): Set<string> {
    const keep = this.strokeRoots()
    if (!this.intermediateRoots.size) return keep
    const retain = (ops: ImageOperation[]) => {
      for (const op of ops) {
        if (op.op === 'set_layer_pixels') {
          keep.add(op.manifest_root_id)
          if (op.transform_source) keep.add(op.transform_source.manifest_root_id)
        } else if (op.op === 'merge_layers' || op.op === 'add_layers' || op.op === 'set_layer_mask' || op.op === 'set_mask_pixels' || op.op === 'repaint_layer') {
          for (const root of localRoots([op])) keep.add(root)
        }
      }
    }
    for (const ops of this.undoStack.pixelHistory()) retain(ops)
    for (const cmd of this.queue) retain(cmd.ops)
    for (const root of this.intermediateRoots) {
      if (!keep.has(root) || this.published.has(root)) {
        this.intermediateRoots.delete(root)
        if (!this.published.has(root)) {
          this.rasters.delete(root)
          this.manifests.delete(root)
        }
      }
    }
    return keep
  }

  private trimPixels(limit = this.cacheLimit): void {
    if (this.intermediateRoots.size) this.retainedRoots()
    const pending = new Set(this.queue.flatMap((cmd) => [...localRoots(cmd.ops)]))
    for (const root of this.strokeRoots()) pending.add(root)
    const live = this.base && collectManifestRootIDs(this.base.image)
    // Confirmed roots have a remote fallback. Never rely on deleted journal
    // files for them. Prefer the current local image over old upload versions.
    const remote = []
    for (const [root, raster] of this.rasters) {
      const id = this.published.get(root)
      if (!id || pending.has(root)) continue
      if (!live?.has(id) || raster.tiles.some((t) => !t.block.pixels)) this.rasters.delete(root)
      else remote.push(root)
    }
    let usage = trimPixelCache(this.rasters.values(), Infinity)
    for (const root of remote) {
      if (usage.resident <= limit) break
      this.rasters.delete(root)
      usage = trimPixelCache(this.rasters.values(), Infinity)
    }
    this.pixelUsage = { ...trimPixelCache(this.rasters.values(), limit), limit: this.cacheLimit }
  }

  // Seed both names while transferring ownership. A remounted compositor can
  // reconstruct the complete working set without requesting a local ID over HTTP.
  seedLocalPixels(adopt: (tileID: string, tile: LocalTile) => void): void {
    const visible = this.projected && collectManifestRootIDs(this.projected)
    if (visible) {
      const frame = this.trial?.frames[this.trial.cursor - 1]
      if (frame?.op) visible.add(frame.op.manifest_root_id)
      // Source publication can precede the command receipt. The viewport
      // may already use the remote tile names while the projection uses local IDs.
      for (const layer of this.projected!.layers) {
        const recipe = layer.manifest_root_id && this.deferredTransform(layer.manifest_root_id)
        if (recipe) visible.add(recipe.sourceRoot)
      }
    }
    for (const [root, raster] of this.rasters) {
      const id = this.published.get(root)
      const remote = id && visible?.has(id) ? this.manifests.get(id) : undefined
      if (!visible?.has(root) && !remote) continue
      // A server read may sort slots, while a patched root keeps local
      // tiles first. Transferring a tile by index can replace unrelated pixels.
      const publishedSlots = remote && new Map(remote.tiles.map(slot => [slot.tx + ',' + slot.ty, slot.tile_id]))
      raster.tiles.forEach((tile, i) => {
        // A frozen transform may still be reading the local name during ACK.
        adopt(raster.manifest.tiles[i]!.tile_id, tile)
        const remoteID = publishedSlots?.get(tile.tx + ',' + tile.ty)
        if (remoteID) adopt(remoteID, tile)
      })
    }
  }

  private checkpoint(): Promise<void> {
    this.draftVersion++
    const store = this.draftStore
    if (!store || this.draftReadFailed) {
      this.diskFailed = true
      return Promise.resolve()
    }
    // A slow disk needs at most one successor. Snapshot the latest version
    // when the writer starts. prepareLocal still awaits its frozen write.
    if (this.writeScheduled) return this.writing
    this.writeScheduled = true
    this.inFlightOpfsCount++
    this.writing = this.writing.then(async () => {
      this.writeScheduled = false
      const version = this.draftVersion
      try {
        await store.write(this.tabSessionID, this.snapshotDraft())
        this.savedVersion = version
        if (this.penEvents.length) this.recordStroke(0, 'draft', version)
        this.diskFailed = false
      } catch {
        if (this.penEvents.length) this.recordStroke(0, 'disk-error', version)
        this.diskFailed = true
      } finally {
        this.inFlightOpfsCount--
        this.trimPixels()
        this.emit()
        this.maybeDispose()
      }
    })
    return this.writing
  }

  private snapshotDraft(queue = this.queue): PixelDraft {
    const commands = structuredClone(queue.filter((cmd) => cmd.local && (cmd.ops.length || cmd.evidence)))
    for (const cmd of commands) delete cmd.recordUndo
    const rasters = new Map<string, LocalRaster>()
    for (const cmd of commands) {
      for (const root of localRoots(cmd.ops)) {
        const raster = this.rasters.get(root)
        if (!raster) continue
        const recipe = this.deferredTransform(root)
        rasters.set(root, recipe ? { ...raster, deferred: recipe } : raster)
        if (recipe?.sourceRoot.startsWith('local-')) {
          const source = this.rasters.get(recipe.sourceRoot)
          if (!source) throw new Error('草稿缺少变换原图')
          rasters.set(recipe.sourceRoot, source)
        }
      }
    }
    const protectedRoots = this.strokeRoots()
    const retained = [...this.retainedRoots()].filter((root) => !rasters.has(root) && (!this.published.has(root) || protectedRoots.has(root)))
      .flatMap((root) => this.rasters.get(root) ?? [])
    return { commands, rasters, retained }
  }

  private clearRetry(): void {
    if (this.retryTimer !== null) this.clock.clearTimeout(this.retryTimer)
    this.retryTimer = null
    this.retryCount = 0
  }

  networkChanged(): void {
    if (this.disposed) return
    this.clearRetry()
    this.clearDebounce()
    if (!this.clock.online()) {
      // Stop disposable transfers. A command may have already committed,
      // so keep its frozen body and wait for its result.
      this.uploading?.abort()
    } else {
      if (this.status.kind === 'unavailable' && this.status.retryOnReconnect) this.open()
      else if (!this.queue.length) this.invalidate()
      else void this.pump()
    }
    this.emit()
  }

  private pauseAfterFailure(err: unknown): void {
    this.localProgress = ''
    if (isTransientImageError(err) || (this.uploading?.signal.aborted && !(err instanceof ApiError))) {
      if (!this.clock.online()) return
      const delay = RETRY_DELAYS[this.retryCount]
      if (delay !== undefined) {
        this.retryCount++
        this.retryTimer = this.clock.setTimeout(() => {
          this.retryTimer = null
          void this.pump()
        }, delay)
        return
      }
    }
    this.localError = errorText(err)
  }

  retryLocal(): void {
    this.strokes.retry()
    this.clearRetry()
    if (this.queue[0]?.versionConflict) {
      if (this.diskFailed) void this.checkpoint()
      return
    }
    this.localError = null
    this.localProgress = ''
    if (this.diskFailed && this.queue.some((cmd) => cmd.local)) void this.checkpoint()
    this.updateStatus()
    this.emit()
    void this.pump()
  }

  private async stageCoverage(cmd: PendingImageCommand, signal: AbortSignal): Promise<void> {
    const e = cmd.evidence
    if (!e || e.inputID) return
    if (!this.transport.stageEvidence) throw new Error('笔迹证据暂时无法同步')
    const input = await this.transport.stageEvidence(this.documentID, e.stageID, cmd.createdAt, cmd.operationID, e, signal)
    signal.throwIfAborted()
    if (!input) throw new Error('未取得笔迹凭据')
    e.inputID = input
  }

  private async prepareLocal(cmd: PendingImageCommand): Promise<void> {
    if (cmd.wireOps) {
      if (localRoots(cmd.wireOps).size) throw new Error('本地草稿的清单未准备好')
      // A definitive expiry can replace the evidence on a frozen write.
      // Do not rebuild its pixel payload or re-evaluate the original expected versions.
      const wire = cmd.wireOps[0]
      if (cmd.evidence && cmd.wireOps.length === 1 && wire &&
          (wire.op === 'set_layer_pixels' || wire.op === 'set_mask_pixels') && wire.evidence_id &&
          wire.evidence_id !== cmd.evidence.inputID) {
        const controller = new AbortController()
        this.uploading = controller
        await this.stageCoverage(cmd, controller.signal)
        controller.signal.throwIfAborted()
        cmd.wireOps = [{ ...wire, evidence_id: cmd.evidence.inputID }]
        await this.checkpoint()
      }
      // Only pre-I4 frozen journals lack a reader. Their version alone
      // cannot distinguish mask-aware clients from pre-mask pixel writes.
      cmd.wireReader ??= imageCommandReader({ operations: cmd.wireOps, expected: cmd.expected }, 'masks-v1')
      return
    }
    const controller = new AbortController()
    this.uploading = controller
    if (!cmd.ops.length && cmd.evidence) {
      await this.stageCoverage(cmd, controller.signal)
      await this.checkpoint()
      return
    }
    for (const root of localRoots(cmd.ops)) {
      if (this.published.has(root)) continue
      const staged = this.rasters.get(root)
      const raster = staged?.deferred ? await this.materialize(root) : staged
      controller.signal.throwIfAborted()
      if (!raster || !this.publishRaster) throw new Error('本地像素缺失，无法同步')
      const result = await this.publishRaster(raster, controller.signal, (message) => {
        if (controller.signal.aborted) return
        this.localProgress = message
        this.emit()
      })
      controller.signal.throwIfAborted()
      this.published.set(root, result.id)
      this.thumbnails.promote(root, result.id)
      this.manifests = new Map(this.manifests).set(result.id, result.manifest)
    }
    controller.signal.throwIfAborted()
    cmd.publishedRoots = {}
    for (const root of localRoots(cmd.ops)) {
      const id = this.published.get(root)!
      cmd.publishedRoots[root] = { id, manifest: this.manifests.get(id)! }
    }
    const resolved = this.resolveRoots(cmd.ops)
    // Placement hints belong to the optimistic preview only. The server
    // reconstructs these values from the immutable source, never the job.
    for (const op of resolved) if (op.op === 'repaint_layer') delete op.local_origin
    // A fresh local ID can resolve to the exact starting manifest. The API
    // rejects a zero-diff write. Drop it before freezing any request body.
    const omitted = new Set<string>()
    if (!cmd.opfsOperationID && !cmd.pixelFallback) {
      for (const op of resolved) {
        const unit = replacementUnit(op)
        if (unit && cmd.expected[unit] === this.base?.unit_revs[unit] && this.unchangedPixels(cmd.beforeState, [op])) {
          omitted.add(unit)
        }
      }
    }
    const batch = this.batches.get(cmd)
    if (omitted.size && omitted.size === resolved.length) {
      if (batch?.kind === 'single' && !cmd.undoOrRedo) {
        this.undoStack.discardBatch(batch.marker)
        // Losing this queue's own zero-diff marker cannot invalidate a
        // later pen-down. Its original pixels and unit heads are unchanged.
        if (this.pendingStrokes && this.strokeCursor === batch.gesture) this.strokeCursor = this.undoStack.cursor
      }
      // Keep the original operation id even when publication revealed the
      // same root. A net-zero history step does not add drawing intent.
      if (cmd.undoOrRedo) delete cmd.evidence
      if (cmd.evidence) {
        await this.stageCoverage(cmd, controller.signal)
        controller.signal.throwIfAborted()
      }
      cmd.ops = []
      if (cmd.evidence) await this.checkpoint()
      return
    }
    if (omitted.size && batch) {
      this.undoStack.omitUnchangedFaces(batch.marker, omitted)
      for (const unit of omitted) delete batch.after[unit]
    }
    if (cmd.evidence && (cmd.evidence.unchanged || cmd.evidence.readRevision !== cmd.evidence.revision)) {
      const op = resolved[0]
      if (resolved.length !== 1 || (op?.op !== 'set_layer_pixels' && op?.op !== 'set_mask_pixels'))
        throw new Error('笔迹目标与待保存的编辑不匹配')
      await this.stageCoverage(cmd, controller.signal)
      controller.signal.throwIfAborted()
      resolved[0] = { ...op, evidence_id: cmd.evidence.inputID }
    }
    cmd.wireOps = omitted.size ? resolved.filter((op) => !omitted.has(replacementUnit(op) ?? '')) : resolved
    if (localRoots(cmd.wireOps).size) throw new Error('分块尚未完成同步')
    cmd.wireReader ??= imageCommandReader({ operations: cmd.wireOps, expected: cmd.expected },
      cmd.beforeState.composition || this.base?.image.composition ? 'composite-v1' : 'paint-v1')
    // The recovery journal must identify exactly the request that could have
    // reached the server, including when its response is lost.
    await this.checkpoint()
  }

  // A rejected write is safe to replace only after the server has compared
  // the original and every intervening root, including stroke protections.
  // Never replay dependent followers or transform/selection history here.
  private async rebaseFace(cmd: PendingImageCommand): Promise<boolean> {
    if (!this.transport.mergeFace || cmd.rebased || cmd.undoOrRedo || cmd.historySource || cmd.receipt ||
        this.pendingStrokes || this.queue.length !== 1 || cmd.ops.length !== 1) return false
    const op = (cmd.wireOps ?? this.resolveRoots(cmd.ops))[0]
    if (!op || (op.op !== 'set_layer_pixels' && op.op !== 'set_mask_pixels') ||
        (op.op === 'set_layer_pixels' && op.transform_source)) return false
    const unit = replacementUnit(op)!
    const revision = cmd.originRevision ?? cmd.expected[unit]
    if (!revision || !cmd.expected[unit] || BigInt(cmd.expected[unit]!) > BigInt(revision)) return false
    const controller = new AbortController()
    this.uploading = controller
    const result = await this.transport.mergeFace(this.documentID, revision, op.id,
      op.op === 'set_layer_pixels' ? 'image' : 'mask', op.manifest_root_id, controller.signal)
    if (!result?.event_seq || typeof result.manifest_root_id !== 'string') return false
    const fresh = await this.transport.readDocument(this.documentID, controller.signal)
    if (fresh.trashed_at || fresh.revision !== result.revision) return false
    const layer = fresh.image.layers.find(l => l.id === op.id)
    if (!layer) return false
    const root = result.manifest_root_id
    const merged = { ...op, manifest_root_id: root }
    delete merged.evidence_id
    if (merged.op === 'set_layer_pixels' && !op.manifest_root_id && root) merged.pixel_bounds = { ...layer.pixel_bounds }
    const projected = applyImageOps(fresh.image, [merged])
    await this.syncMissingManifests(fresh.image)
    await this.syncMissingManifests(projected)
    if (controller.signal.aborted || this.disposed || this.pendingStrokes || this.queue.length !== 1 || this.queue[0] !== cmd) return false
    const batch = this.batches.get(cmd)
    const retry: PendingImageCommand = {
      ...cmd, operationID: crypto.randomUUID(), createdAt: new Date(this.clock.now()).toISOString(),
      expected: expectedMapForUnits(fresh.unit_revs, touchedUnitsForOps(fresh.image, [merged])),
      rebaseEventSeq: result.event_seq, state: 'pending', beforeState: cloneImageState(fresh.image), ops: [merged],
      rebased: true, wireOps: undefined, wireReader: undefined, publishedRoots: undefined,
      evidence: cmd.evidence && { ...cmd.evidence, revision: fresh.revision, stageID: crypto.randomUUID(), inputID: undefined },
    }
    if (batch) {
      if (!this.undoStack.rebaseFace(batch.marker, retry.beforeState, retry.ops, fresh.unit_revs)) return false
      this.batches.set(retry, batch)
    }
    const pending = this.pendingResolvers.get(cmd.operationID)
    if (pending) {
      this.pendingResolvers.delete(cmd.operationID)
      this.pendingResolvers.set(retry.operationID, pending)
    }
    if (this.strokeCommands.has(cmd)) this.strokeCommands.add(retry)
    this.base = fresh
    this.replayBase = null
    this.queue = [retry]
    this.revisionEpoch++
    this.recomputeProjected()
    this.updateStatus()
    if (retry.local) void this.checkpoint()
    this.emit()
    return true
  }

  // Comparing endpoints misses a change that was subsequently reversed.
  // Read only intervening attribute revisions and refuse a gap or long chain.
  private async patchUncontested(cmd: PendingImageCommand, fresh: ImageDocument, patches: LayerPatch[]) {
    const independent = (state: ImageState) => patches.every(patch => {
      const old = cmd.beforeState.layers.find(l => l.id === patch.id)
      const current = state.layers.find(l => l.id === patch.id)
      return old && current && current.locked_all === old.locked_all && current.locked_position === old.locked_position &&
        !patch.adjustment && patch.clipped === undefined && patch.mask_properties === undefined &&
        (Object.keys(patch) as (keyof LayerPatch)[]).every(key => key !== 'mask_properties' && old[key] === current[key])
    })
    if (!independent(fresh.image)) return false
    const start = cmd.originRevision
    if (!start) return false
    const diff = BigInt(fresh.revision) - BigInt(start)
    if (diff <= 1n) return diff >= 0n
    if (diff > 100n) return false
    const units = [...new Set(patches.map(p => 'layer:' + p.id))]
    const page = await this.transport.readRevisions(this.documentID, null, undefined, { since: start, limit: 100 })
    if (page.next_cursor || BigInt(page.items.length) !== diff) return false
    let revision = BigInt(start)
    for (const item of [...page.items].sort((a, b) => Number(BigInt(a.revision) - BigInt(b.revision)))) {
      revision++
      if (BigInt(item.revision) !== revision || item.changed_units.includes('*') ||
          units.some(u => item.removed_units.includes(u))) return false
      const changed = units.filter(u => item.changed_units.includes(u))
      if (!changed.length || item.revision === fresh.revision) continue
      if (changed.length > UNIT_BATCH_LIMIT) return false
      const view = await this.transport.readRevision(this.documentID, item.revision, changed)
      const data = (view.view as { image_units?: Record<string, unknown> }).image_units
      if (view.revision !== item.revision || !data || changed.some(u => !data[u]) ||
          !independent(applyUnitViewPatch(cmd.beforeState, [], data))) return false
    }
    return true
  }

  // The server versions a layer as a unit. A remote rename can coexist
  // with a local opacity change, but never replay over the same field.
  private async rebaseIndependentPatch(cmd: PendingImageCommand): Promise<boolean> {
    const op = cmd.ops[0]
    if (cmd.rebased || cmd.undoOrRedo || cmd.historySource || this.queue.length !== 1 || cmd.ops.length !== 1 ||
        op?.op !== 'update_layers' || !cmd.wireOps) return false
    const fresh = await this.transport.readDocument(this.documentID)
    if (fresh.trashed_at) return false
    const batch = this.batches.get(cmd)
    if (!await this.patchUncontested(cmd, fresh, [...op.layers, ...(batch?.fields.values() ?? [])])) return false
    await this.syncMissingManifests(fresh.image)
    if (this.disposed || this.pendingStrokes || this.queue.length !== 1 || this.queue[0] !== cmd) return false
    this.base = fresh
    this.replayBase = null
    this.queue = [{
      ...cmd, operationID: crypto.randomUUID(), createdAt: new Date(this.clock.now()).toISOString(),
      expected: expectedMapForUnits(fresh.unit_revs, Object.keys(cmd.expected)),
      state: 'pending', beforeState: cloneImageState(fresh.image), rebased: true, wireOps: undefined, wireReader: undefined,
    }]
    if (batch) {
      this.undoStack.rebaseBatch(batch.marker, fresh.unit_revs)
      this.batches.set(this.queue[0]!, batch)
    }
    this.revisionEpoch++
    this.recomputeProjected()
    this.updateStatus()
    void this.checkpoint()
    this.emit()
    return true
  }

  // A rejected history-only request must not overwrite another tab. If the
  // user has built more edits on it, keep the entire draft for reconciliation.
  private async rejectHistory(cmd: PendingImageCommand, batch: LocalBatch, protectedStep = false): Promise<boolean> {
    const op = cmd.ops[0]
    const toggledClip = cmd.ops.length === 1 && op?.op === 'update_layers' &&
      op.layers.length === 1 && op.layers[0]?.clipped !== undefined
    if ((!cmd.undoOrRedo && !toggledClip) || this.queue.length !== 1) return false
    const fresh = await this.transport.readDocument(this.documentID)
    await this.syncMissingManifests(fresh.image)
    if (this.disposed || this.pendingStrokes || this.queue.length !== 1 || this.queue[0] !== cmd) return false
    let selection: Selection | null | undefined
    if (cmd.undoOrRedo) {
      if (!batch.historyBefore) return false
      selection = this.undoStack.restorePositions(batch.historyBefore, cmd.undoOrRedo)
      if (protectedStep) this.undoStack.blockProtected(cmd.undoOrRedo)
    } else this.undoStack.discardBatch(batch.marker)
    this.queue.shift()
    this.base = fresh
    this.replayBase = null
    this.localProgress = ''
    this.clearRetry()
    this.revisionEpoch++
    this.recomputeProjected()
    this.updateStatus()
    void this.checkpoint()
    if (selection !== undefined) for (const restore of this.selectionRollback) restore(selection)
    if (cmd.undoOrRedo) this.reportHistoryConflict(cmd.undoOrRedo)
    else this.setNotice('剪贴基底已变化，请确认当前层级后重试')
    return true
  }

  // A lone transformed layer can be saved as a separate copy on a genuine
  // version conflict. Never redirect a dependent crop/merge chain to another
  // layer or replay a first placement's resize over another editor's canvas.
  private async splitConflictingPixels(cmd: PendingImageCommand): Promise<boolean> {
    const op = cmd.ops[0]
    if (cmd.undoOrRedo || cmd.historySource || cmd.ops.length !== 1 || !cmd.wireOps || this.queue.length !== 1 ||
        (op?.op !== 'set_layer_pixels' && op?.op !== 'set_mask_pixels' && op?.op !== 'set_layer_mask') ||
        (op.op === 'set_layer_pixels' && !op.manifest_root_id)) return false
    const original = cmd.beforeState.layers.find((layer) => layer.id === op.id)
    if (!original) return false
    const fresh = await this.transport.readDocument(this.documentID)
    if (fresh.trashed_at) return false
    await this.syncMissingManifests(fresh.image)
    if (this.disposed || this.pendingStrokes || this.queue.length !== 1 || this.queue[0] !== cmd) return false
    if (fresh.image.layers.length >= MAX_IMAGE_LAYERS) return false
    if (op.op !== 'set_layer_pixels') {
      // A mask belongs to its original image, never the newer remote pixels.
      // A group or clipped layer needs its entire dependency tree to compare.
      const local = applyImageOps(cmd.beforeState, cmd.ops)
      const target = local.layers.find((layer) => layer.id === op.id)!
      const copies = target.kind === 'group' || target.kind === 'adjustment' || target.clipped
        ? conflictGroup(local)
        : [{ ...target, id: generateLayerID(), name: '未合并的改动', color_tag: 'orange' as const,
          visible: false, parent_id: null }]
      if (fresh.image.layers.length + copies.length > MAX_IMAGE_LAYERS) return false
      copies[0]!.order = nextOrderInParent(fresh.image.layers, null)
      await this.enqueueConflictCopy(fresh, copies)
      this.setNotice('蒙版或图层定位已在其他位置修改，本机图像和蒙版已另存为隐藏的「未合并的改动」')
      return true
    }
    const layer: ImageLayer = {
      id: generateLayerID(), name: '未合并的改动', kind: 'pixel', visible: false, parent_id: null,
      order: nextOrderInParent(fresh.image.layers, null), color_tag: 'orange',
      blend_mode: 'normal', opacity: 1, fill_opacity: 1, locked_all: false, locked_position: false,
      offset_x: original.offset_x, offset_y: original.offset_y, pixel_bounds: { ...op.pixel_bounds },
      manifest_root_id: op.manifest_root_id,
      transform_source: op.transform_source,
    }
    await this.enqueueConflictCopy(fresh, [layer])
    this.setNotice('原图层已在其他位置修改，本机像素将另存为隐藏图层「未合并的改动」')
    return true
  }

  // A removed or newly locked face can fail validation before the generic
  // revision check runs. Verify a changed dependency before offering manual
  // recovery. A 400 must never auto-replay or silently create a copy.
  private async targetChanged(cmd: PendingImageCommand, error: unknown): Promise<boolean> {
    if (!(error instanceof ApiError) || error.status !== 400 || error.code !== 'validation_failed' ||
        cmd.receipt || !cmd.wireOps || !Object.keys(cmd.expected).length) return false
    // A structural check (e.g. merging only visible layers) can precede the
    // revision check for any command. Only a proven dependency change counts.
    const fresh = await this.transport.readDocument(this.documentID)
    return !fresh.trashed_at && Object.entries(cmd.expected).some(([unit, rev]) => fresh.unit_revs[unit] !== rev)
  }

  // An old journal can have an unknown command outcome. Always send its
  // frozen envelope first. Only an explicit upgrade rejection permits this
  // comparison. Never fill missing pre-mask dependencies from a newer read.
  private async retryWithCurrentReader(cmd: PendingImageCommand): Promise<boolean> {
    if (!cmd.wireOps || (cmd.wireReader !== 'masks-v1' && cmd.wireReader !== 'adjustments-v1' && cmd.wireReader !== 'adjustments-v2' && cmd.wireReader !== 'paint-v1') || cmd.receipt || cmd.undoMerge) return false
    const fresh = await this.transport.readDocument(this.documentID)
    if (fresh.trashed_at || this.disposed || this.queue[0] !== cmd) return false
    const required = touchedUnitsForOps(cmd.beforeState, cmd.wireOps)
    if (!required.length || required.some((unit) => !cmd.expected[unit]) ||
        Object.entries(cmd.expected).some(([unit, rev]) => fresh.unit_revs[unit] !== rev)) return false
    const current = touchedUnitsForOps(fresh.image, cmd.wireOps)
    if (current.length !== required.length || current.some((unit, i) => unit !== required[i])) return false
    const reader = fresh.image.composition ? 'composite-v1' : 'paint-v1'
    if (cmd.wireReader === reader) return false
    cmd.wireReader = reader
    cmd.state = 'pending'
    await this.checkpoint()
    return true
  }

  // A conflict is a definitive rejection. Only then is it safe to replace
  // the frozen request with a new operation against a freshly read head.
  async resolveLocalConflict(action: 'copy' | 'discard' | 'undo-size'): Promise<void> {
    if (this.pendingStrokes) return this.afterStrokes(() => this.resolveLocalConflict(action))
    const first = this.queue[0]
    if (this.resolvingConflict || !first?.versionConflict || !this.projected || this.disposed) return
    if (!this.clock.online()) throw new Error('请联网后再处理版本冲突')
    this.resolvingConflict = true
    try {
      const fresh = await this.transport.readDocument(this.documentID)
      if (fresh.trashed_at) throw new Error('云端文档已在回收站，本机草稿仍保留')
      await this.syncMissingManifests(fresh.image)
      if (this.disposed || first !== this.queue[0]) return
      if (action === 'undo-size') {
        if (!first.sizeRejected || !first.wireOps || first.receipt) throw new Error('无法确认超限操作')
        await this.undoSizeRejection(fresh, first)
        return
      }
      if (action === 'copy') {
        const op = first.ops[0]
        // Another tab may have inserted a layer while the copy was uploading.
        // Retry the same tree with a fresh order, never nest copies recursively.
        // The current remote projection may no longer contain a local
        // target. The last accepted gesture owns the complete candidate tree.
        const last = this.queue.at(-1)!
        const layers = first.conflictCopy && this.queue.length === 1 && op?.op === 'add_layers'
          ? structuredClone(op.layers) : conflictGroup(applyImageOps(last.beforeState, last.ops))
        if (fresh.image.layers.length + layers.length > MAX_IMAGE_LAYERS) {
          throw new Error('另存后将超过 512 层。请先精简图层，本机编辑仍保留。')
        }
        layers[0]!.order = nextOrderInParent(fresh.image.layers, null)
        await this.enqueueConflictCopy(fresh, layers)
        this.setNotice(layers[0]?.kind === 'group'
          ? '本机图层已移入隐藏的「未合并的改动」，可在图层面板逐层比较'
          : '本机像素已移入「未合并的改动」图层')
        void this.pump()
      } else {
        // A stale journal must never resurrect an explicitly discarded edit.
        await this.writing
        if (this.disposed) return
        if (this.draftStore && !this.draftReadFailed) {
          await this.draftStore.write(this.tabSessionID, { commands: [], rasters: new Map() })
        }
        if (this.disposed) return
        this.base = fresh
        this.releaseConflictRoots([])
        this.queue = []
        this.localError = null
        this.localProgress = ''
        this.replayBase = null
        this.revisionEpoch++
        this.recomputeProjected()
        this.trimPixels()
        this.updateStatus()
        this.setNotice('已采用云端版本')
        this.invalidate()
      }
    } finally {
      this.resolvingConflict = false
      if (action === 'undo-size' && !this.disposed) this.emit()
    }
  }

  // A definitive 413 is safe to withdraw. Never silently lose a follower:
  // accept an already queued inverse, otherwise replay only independent
  // edits on existing layers with their original revision preconditions.
  private async undoSizeRejection(fresh: ImageDocument, first: PendingImageCommand) {
    const original = first.beforeState
    const following = this.queue.slice(1)
    const rejected = applyImageOps(original, first.ops)
    const previous = new Map(original.layers.map(l => [l.id, l]))
    const changed = new Set(rejected.layers.filter(layer =>
      recoveryKey(layer) !== recoveryKey(previous.get(layer.id))).map(l => l.id))
    const queue: PendingImageCommand[] = []
    let state = original
    for (const cmd of following) {
      if (cmd.wireOps || cmd.receipt || !cmd.local || cmd.versionConflict || cmd.undoMerge) {
        throw new Error('后续操作的同步状态无法确认，已保留完整草稿')
      }
      if (cmd === following[0] && recoveryKey(applyImageOps(rejected, cmd.ops)) === recoveryKey(original)) {
        continue
      }
      const independent = (id: string) => !changed.has(id) && state.layers.some(l => l.id === id) &&
        cmd.beforeState.layers.some(l => l.id === id)
      if (first.ops.some(o => o.op === 'resize_canvas') || !cmd.ops.every(o =>
        o.op === 'update_layers' ? o.layers.every(l => independent(l.id) && l.clipped === undefined)
          : (o.op === 'set_layer_pixels' || o.op === 'set_layer_mask' || o.op === 'set_mask_pixels') && independent(o.id))) {
        throw new Error('后续操作可能依赖超限内容，已保留完整草稿。可精简图层后另存为图层组。')
      }
      queue.push({ ...cmd, beforeState: state, recordUndo: false })
      state = applyImageOps(state, cmd.ops)
      assertImageCapacity(state)
    }
    if (queue.length && recoveryKey(fresh.image) !== recoveryKey(original)) {
      throw new Error('云端版本已变化，已保留完整草稿')
    }
    // Install the replacement journal first, just as for a conflict copy.
    await this.writing
    if (this.disposed) return
    if (this.draftReadFailed || !this.draftStore) throw new Error('无法更新本机草稿')
    await this.draftStore.write(this.tabSessionID, this.snapshotDraft(queue))
    if (this.disposed) return
    this.clearDebounce()
    // A regular rejected gesture never changed the server's unit heads.
    // Keep its predecessors and independent followers undoable. Inverses
    // have already relinked those heads and need a fresh history baseline.
    if (following.length !== queue.length || this.queue.some(cmd => cmd.undoOrRedo)) {
      this.undoStack.clear()
    } else {
      const rejectedBatch = this.batches.get(first)
      if (rejectedBatch) this.undoStack.discardBatch(rejectedBatch.marker)
      queue.forEach((cmd, i) => {
        const batch = this.batches.get(following[i]!)
        if (batch) this.batches.set(cmd, batch)
      })
    }
    this.base = fresh
    this.queue = queue
    this.replayBase = null
    this.localError = null
    this.localProgress = ''
    this.revisionEpoch++
    this.recomputeProjected()
    this.trimPixels()
    this.updateStatus()
    this.setNotice(queue.length ? '已撤回超限操作，继续同步其余编辑' : '已撤回超限操作')
    void this.pump()
  }

  private releaseConflictRoots(layers: ImageLayer[]): void {
    const retained = localRoots([{ op: 'add_layers', layers }])
    this.clearDebounce()
    this.undoStack.clear()
    for (const cmd of this.queue) {
      for (const root of localRoots(cmd.ops)) {
        if (!retained.has(root) && !this.published.has(root)) {
          this.rasters.delete(root)
          this.manifests.delete(root)
        }
      }
    }
  }

  private async enqueueConflictCopy(fresh: ImageDocument, layers: ImageLayer[]): Promise<void> {
    const ops: ImageOperation[] = [{ op: 'add_layers', layers }]
    const expected = expectedMapForUnits(fresh.unit_revs, touchedUnitsForOps(fresh.image, ops))
    const first = this.queue[0]!
    const adjustments = first.beforeState.layers.some(l => l.kind === 'adjustment') ||
      layers.some(l => l.kind === 'adjustment')
    if (adjustments) {
      // Older journals may first record the canvas on a later add_layers.
      // Never infer it from the fresh head or cross a local crop.
      const versions = new Set<string>()
      for (const cmd of this.queue) {
        if (cmd.copyCanvas) versions.add(cmd.copyCanvas)
        if (cmd.expected.canvas) versions.add(cmd.expected.canvas)
      }
      if (versions.size !== 1 || !versions.has(fresh.unit_revs.canvas!) ||
          this.queue.some(cmd => cmd.ops.some(op => op.op === 'resize_canvas'))) {
        throw new Error('画布定位已变化，无法安全另存，本机草稿仍保留')
      }
    }
    assertImageCapacity(applyImageOps(fresh.image, ops))
    const queue: PendingImageCommand[] = [{
      label: '另存冲突图层', operationID: crypto.randomUUID(), createdAt: new Date(this.clock.now()).toISOString(),
      ops, state: 'pending', isPixel: true, local: true, conflictCopy: true,
      expected, beforeState: cloneImageState(fresh.image),
      ...(adjustments && { copyCanvas: fresh.unit_revs.canvas }),
      recordUndo: true,
    }]
    // Commit the replacement journal before releasing the only reference to
    // a local mask or its surrounding layers. No edit may race this handoff.
    if (adjustments) {
      if (!this.draftStore || this.draftReadFailed) throw new Error('无法保存冲突副本，本机草稿仍保留')
      const previous = this.resolvingConflict
      this.resolvingConflict = true
      try {
        await this.writing
        if (this.disposed) throw new Error('会话已关闭')
        await this.draftStore.write(this.tabSessionID, this.snapshotDraft(queue))
      } finally {
        this.resolvingConflict = previous
      }
    }
    this.releaseConflictRoots(layers)
    this.clearRetry()
    this.base = fresh
    this.replayBase = null
    this.localError = null
    this.localProgress = ''
    this.queue = queue
    this.revisionEpoch++
    this.recomputeProjected()
    void this.checkpoint()
    this.updateStatus()
    this.emit()
  }

  // A gap ACK can carry somebody else's edit in the same authoritative
  // snapshot. Verify the face and positioning units against our predicted
  // receipt, even when a stroke is still reading back outside the outbox.
  private reconcileStrokeReceipt(before: ImageDocument, cmd: PendingImageCommand, receipt: CommandReceipt) {
    const actual = this.base
    if (!actual || actual === before) return
    const targets: Pick<StrokeTarget, 'layerID' | 'mask'>[] = this.strokes.targets
    for (const dependent of this.queue) {
      if (!this.strokeCommands.has(dependent)) continue
      const op = dependent.ops[0]
      if (op?.op === 'set_layer_pixels' || op?.op === 'set_mask_pixels') {
        targets.push({ layerID: op.id, mask: op.op === 'set_mask_pixels' })
      }
    }
    if (!targets.length) return
    const expected = applyReceiptUnitRevs(before.unit_revs, receipt)
    const predicted = applyImageOps(cmd.beforeState, cmd.wireOps ?? cmd.ops)
    const incompatible = targets.some(({ layerID, mask }) => {
      const key = 'layer:' + layerID
      const units = ['canvas', key, key + (mask ? ':mask' : ':pixels')]
      if (units.some((unit) => actual.unit_revs[unit] !== expected[unit])) return true
      const a = predicted.layers.find((l) => l.id === layerID)
      const b = actual.image.layers.find((l) => l.id === layerID)
      if (!a || !b) return !!a !== !!b
      const root = mask ? a.mask?.manifest_root_id : a.manifest_root_id
      return (root && (this.published.get(root) ?? root)) !== (mask ? b.mask?.manifest_root_id : b.manifest_root_id) ||
        a.offset_x !== b.offset_x || a.offset_y !== b.offset_y || a.locked_all !== b.locked_all ||
        a.kind !== b.kind || a.parent_id !== b.parent_id || a.visible !== b.visible ||
        (mask ? a.mask?.enabled !== b.mask?.enabled || a.mask?.default_fill !== b.mask?.default_fill
          : !!a.locked_pixels !== !!b.locked_pixels || !!a.locked_transparency !== !!b.locked_transparency) ||
        predicted.canvas.width !== actual.image.canvas.width || predicted.canvas.height !== actual.image.canvas.height
    })
    if (!incompatible) return
    // Preserve the old projection until all sealed work has entered it. If
    // the only unadmitted stroke is cancelled, strokeChanged reveals the head.
    this.strokeConflict = !!this.pendingStrokes
    this.isolateLocalBranch()
  }

  // A delayed ACK may arrive together with somebody else's deletion,
  // clipping change, or update of a duplicate source. Projecting the queue
  // over that tree would hide our candidate before the server can reject it.
  private reconcileAdjustmentReceipt(): void {
    const actual = this.base
    if (!actual || !this.queue.length) return
    const remoteAdjustment = actual.image.layers.some(l => l.kind === 'adjustment')
    let isolate = false
    this.queue = this.queue.filter(cmd => {
      if (cmd.wireOps || cmd.versionConflict) return true
      // A remote clip can make a previously plain pixel layer its base.
      // Check the collection on both sides before replaying any reordering.
      const dependent = (cmd.expected.layers && remoteAdjustment) ||
        cmd.beforeState.layers.some(layer => layer.kind === 'adjustment' &&
          (cmd.expected.layers || cmd.expected['layer:' + layer.id] || cmd.expected['layer:' + layer.id + ':mask'])) ||
        cmd.ops.some(op => op.op === 'add_layers' && op.layers.some(l => l.kind === 'adjustment'))
      if (!dependent || !Object.entries(cmd.expected).some(([unit, rev]) => actual.unit_revs[unit] !== rev)) return true
      // Later local edits were made against this exact optimistic tree.
      isolate = true
      if (cmd.local) return true
      // Without local journaling the caller still owns this unsent edit.
      // Reject only its promise, never the preceding successful receipt.
      this.pendingResolvers.get(cmd.operationID)?.reject(new Error('图层已在其他位置修改，请核对后重试'))
      this.pendingResolvers.delete(cmd.operationID)
      return false
    })
    if (isolate) {
      const journal = this.queue.find(cmd => cmd.local)
      if (journal) journal.versionConflict = true
    }
  }

  private isolateLocalBranch() {
    const first = this.queue[0]
    if (!first) return
    first.versionConflict = true
    this.localError = CONFLICT_MESSAGE
    this.replayBase = first.beforeState
  }

  private advanceDependents(cmd: PendingImageCommand, receipt?: CommandReceipt): void {
    const revisions = receipt ? applyReceiptUnitRevs({}, receipt) : {}
    for (const dependent of this.queue) {
      if (!dependent.local || dependent === cmd || dependent.wireOps) continue
      const marker = this.batches.get(cmd)?.marker
      const previous = this.batches.get(dependent)?.historyBefore
      if (marker && previous) {
        previous.settleBatch(marker, receipt ? applyReceiptUnitRevs(cmd.expected, receipt) : cmd.expected, receipt?.revision)
      }
      if (receipt && dependent.originRevision && BigInt(dependent.originRevision) + 1n === BigInt(receipt.revision))
        dependent.originRevision = receipt.revision
      if (receipt && dependent.evidence && !dependent.evidence.inputID) {
        // Only contiguous local predecessors may move the protection base.
        // A missed revision can include a conflicting remote write.
        if (BigInt(dependent.evidence.revision) + 1n === BigInt(receipt.revision))
          dependent.evidence.revision = receipt.revision
      }
      if (dependent.historySource?.predecessor === cmd.operationID) {
        // A dropped zero-diff undo/redo inherits the last real source.
        dependent.historySource = receipt ? { revision: receipt.revision } : cmd.historySource
      }
      if (receipt && dependent.undoMerge?.predecessor === cmd.operationID) {
        dependent.undoMerge = { units: dependent.undoMerge.units, from: String(BigInt(receipt.revision) - 1n) }
      }
      if (dependent.copyCanvas && revisions.canvas) dependent.copyCanvas = revisions.canvas
      const units = new Set(touchedUnitsForOps(dependent.beforeState, dependent.ops))
      for (const unit of Object.keys(this.batches.get(dependent)?.after ?? {})) units.add(unit)
      for (const unit of units) {
        // Only this queue's receipts advance expectations. Never substitute
        // another tab's current revision after an invalidation.
        if (revisions[unit]) dependent.expected[unit] = revisions[unit]!
      }
      // A completed parent root may be shared by many transforms. Retire
      // the temporary ID from both the journal and the undo snapshot.
      dependent.ops = mapPixelRoots(dependent.ops, (id) => this.published.get(id) ?? id)
      for (const layer of dependent.beforeState.layers) {
        const source = layer.transform_source
        if (source) source.manifest_root_id = this.published.get(source.manifest_root_id) ?? source.manifest_root_id
        const root = layer.manifest_root_id
        if (root && this.published.has(root)) layer.manifest_root_id = this.published.get(root)!
        const mask = layer.mask
        if (mask?.manifest_root_id) mask.manifest_root_id = this.published.get(mask.manifest_root_id) ?? mask.manifest_root_id
      }
    }
  }

  private resolveRoots(ops: ImageOperation[]): ImageOperation[] {
    return mapPixelRoots(ops, (id) => this.published.get(id) ?? id)
  }

  private unchangedPixels(before: ImageState, ops: ImageOperation[]): boolean {
    const op = ops[0]
    if (op?.op === 'set_mask_pixels') {
      const old = before.layers.find((layer) => layer.id === op.id)?.mask
      return !!old && (old.manifest_root_id ?? '') === op.manifest_root_id
    }
    if (op?.op !== 'set_layer_pixels') return false
    const baseline = buildInverseOps(before, ops)?.inverseOps[0]
    return baseline?.op === 'set_layer_pixels' && samePixels(baseline, op)
  }

  private historyAvailable(): boolean {
    const last = this.queue.findLast(cmd => cmd.ops.length || !cmd.evidence)
    return !this.pendingLayerGroup && !this.historyReceipt && !this.resolvingConflict && !this.queue[0]?.versionConflict &&
      (!last || this.batches.has(last))
  }

  private historyHead(): Record<string, string> {
    const head = { ...this.base!.unit_revs }
    for (const cmd of this.queue) Object.assign(head, this.batches.get(cmd)?.after)
    return head
  }

  private clearDebounce(): void {
    if (this.saveTimer !== null) this.clock.clearTimeout(this.saveTimer)
    this.saveTimer = null
    this.delayed.clear()
  }

  flushPending(): void {
    this.clearDebounce()
    void this.pump()
  }

  private deferSave(batch: LocalBatch, merged: boolean): void {
    // Once a batch is due, a slow predecessor must not restart its clock.
    if (!this.draftStore || !this.clock.online() || this.detachRequested ||
        (merged && !this.delayed.has(batch))) return
    const now = this.clock.now()
    if (this.saveTimer === null) this.saveDeadline = now + SAVE_MAX_MS
    else this.clock.clearTimeout(this.saveTimer)
    this.delayed.add(batch)
    const wait = Math.min(SAVE_IDLE_MS, this.saveDeadline - now)
    if (wait <= 0) this.clearDebounce()
    else this.saveTimer = this.clock.setTimeout(() => this.flushPending(), wait)
  }

  private replaceTail(tail: PendingImageCommand, index: number, projected: ImageState): void {
    if (tail === this.queue[0]) {
      this.uploading?.abort()
      this.clearRetry()
      this.localProgress = ''
      this.localError = null
    }
    this.queue.splice(index, 1)
    // Only unsent, protection-only records can follow this gesture. They
    // keep their own identity and coverage but no longer refer to its raster.
    if (index === this.queue.length) return
    const state = cloneImageState(projected)
    for (let i = this.queue.length - 1; i >= index; i--) {
      const protection = this.queue[i]!
      const e = protection.evidence!
      const layer = state.layers.find(l => l.id === e.layerID)
      if (!layer || (e.face === 'mask' && !layer.mask)) {
        // The local insertion itself was withdrawn before it reached the server.
        this.queue.splice(i, 1)
        continue
      }
      const before = protection.beforeState
      const origin = before.layers.find(l => l.id === e.layerID)
      if (origin?.offset_x !== layer.offset_x || origin.offset_y !== layer.offset_y ||
          before.canvas.width !== state.canvas.width || before.canvas.height !== state.canvas.height) {
        // The old spans cannot be interpreted in another document coordinate frame.
        e.encoded = WHOLE_FACE
      }
      protection.beforeState = state
    }
  }

  // Every gesture moves the cursor now, even if its pixels have never been
  // published. Only absolute patches or full replacements of the same layer
  // may share an outgoing command. A frozen request remains immutable.
  private enqueueLocal(cmd: PendingImageCommand, projected: ImageState, history: UndoEntry | undefined,
    allowMerge: boolean, patch: LayerPatch | null): void {
    const inverse = buildInverseOps(cmd.beforeState, cmd.ops)
    if (!inverse || (!cmd.recordUndo && !history)) {
      this.clearDebounce()
      this.queue.push(cmd)
      return
    }
    const op = cmd.ops[0]!
    const restoreUnits = restoreForHistory(cmd.beforeState, cmd.ops)
    const pixels = !restoreUnits && !cmd.undoMerge && allowMerge && cmd.ops.length === 1 && op.op === 'set_layer_pixels' &&
      cmd.beforeState.layers.some((l) => l.id === op.id && l.kind === 'pixel' && !l.locked_all)
    const kind = patch ? 'patch' : pixels ? 'pixels' : 'single'
    const head = this.historyHead()
    const before = expectedMapForUnits(head, writtenUnitsForOps(cmd.beforeState, cmd.ops))
    // A protection has no history step or document revision. Undo the last
    // unsent gesture in its original queue slot, without publishing it first.
    let index = this.queue.length - 1
    if (history && cmd.undoOrRedo === 'undo') {
      while (index >= 0) {
        const pending = this.queue[index]!
        if (pending.ops.length || !pending.evidence || pending.evidence.inputID ||
            pending.state !== 'pending' || pending.wireOps || pending.versionConflict) break
        index--
      }
    }
    const tail = this.queue[index]
    const prior = tail && !tail.wireOps && !tail.rebased ? this.batches.get(tail) : undefined
    const lastOp = tail?.ops[0]
    if (history?.stroke && cmd.undoOrRedo === 'redo') {
      cmd.evidence = { ...history.stroke, revision: this.base!.revision, stageID: crypto.randomUUID() }
    }
    const cancel = history && prior?.kind === 'single' && prior.gesture === history.id
    // A new absolute paint on the same face can replace a queued
    // reversal only if it retains that reversal's evidence boundary.
    const compatible = (!history && pixels) || cmd.historySource?.predecessor === tail?.operationID ||
      (cmd.historySource?.revision === tail?.historySource?.revision &&
        cmd.historySource?.predecessor === tail?.historySource?.predecessor)
    const merge = compatible && prior && prior.kind === kind && (!tail?.evidence || cmd.undoOrRedo === 'undo' ||
      !!cmd.evidence) && (kind === 'patch' ||
      (kind === 'pixels' && lastOp?.op === 'set_layer_pixels' && op.op === 'set_layer_pixels' && lastOp.id === op.id))
    const batch: LocalBatch = (cancel || merge) ? prior! : {
      marker: 'pending:' + cmd.operationID, kind, after: {}, gesture: history?.id ?? cmd.operationID, fields: new Map(),
    }
    // A removal no longer has layer units. Its inverse tells us exactly
    // which units exist on this side of the gesture (including insertions).
    const after: Record<string, string> = {}
    for (const unit of writtenUnitsForOps(projected, inverse.inverseOps)) after[unit] = batch.marker
    Object.assign(batch.after, after)
    if (history) {
      if (!cancel && (!merge || tail?.undoOrRedo)) {
        batch.historyBefore ??= this.undoStack.checkpoint(history.id)
        batch.awaitingReversal ||= history.confirmedRevision > 0 || !!tail?.wireOps
      }
      if (cmd.undoOrRedo === 'undo') this.undoStack.recordUndone(history, 0, after)
      else this.undoStack.recordRedone(history, 0, after)
    } else {
      const e = cmd.evidence
      this.undoStack.push({
        stroke: e && { sessionID: e.sessionID, layerID: e.layerID, face: e.face,
          revision: e.revision, readRevision: e.readRevision,
          encoded: e.encoded, unchanged: e.unchanged },
        id: cmd.operationID, label: cmd.label, confirmedRevision: 0, localOnly: true, restoreUnits,
        unitRevsBefore: before, unitRevsAfter: after, inverseOps: inverse.inverseOps,
        readRevs: expectedMapForUnits(head, adjustmentReads(cmd.beforeState, cmd.ops)),
        forwardOps: cmd.ops, isPixelUndo: inverse.isPixelUndo || cmd.isPixel,
      })
    }
    for (const root of localRoots(cmd.ops)) this.intermediateRoots.add(root)
    if (merge) this.undoStack.markSharedBatch(batch.marker)
    if (patch) batch.fields.set(patch.id, { ...batch.fields.get(patch.id), ...patch })
    let insertAt = this.queue.length
    if (tail && (merge || cancel)) {
      // Undo of an unsent burst restores its exact prefix. Reusing the
      // larger union would protect pixels the photographer just withdrew.
      if (merge && tail.evidence && history && cmd.undoOrRedo === 'undo') {
        const prior = batch.priorCoverage?.get(history.id)
        batch.priorCoverage?.delete(history.id)
        if (prior) cmd.evidence = { ...prior, revision: tail.evidence.revision, stageID: crypto.randomUUID(), inputID: undefined }
      } else if (merge && tail.evidence && cmd.evidence) {
        const coverage = batch.priorCoverage ??= new Map()
        coverage.set(history?.id ?? cmd.operationID, tail.evidence)
        if (coverage.size > UNDO_DEPTH) coverage.delete(coverage.keys().next().value!)
        cmd.evidence.encoded = combineCoverage(tail.evidence.encoded, cmd.evidence.encoded, projected.canvas.width)
        cmd.evidence.readRevision = tail.evidence.readRevision
        cmd.evidence.revision = tail.evidence.revision
        cmd.evidence.unchanged = true
      }
      this.replaceTail(tail, index, projected)
      insertAt = index
      cmd.originRevision = tail.originRevision
      cmd.beforeState = tail.beforeState
      cmd.copyCanvas = tail.copyCanvas ?? cmd.copyCanvas
      cmd.expected = { ...cmd.expected, ...tail.expected }
      // A batch containing a normal edit is still user work on conflict.
      if (!tail.undoOrRedo) cmd.undoOrRedo = undefined
      cmd.historySource = tail.historySource
      if (patch) {
        foldPatch(tail, patch)
        cmd.ops = tail.ops
      }
    }
    if (cancel || !cmd.ops.length || (pixels && this.unchangedPixels(cmd.beforeState, cmd.ops))) {
      this.undoStack.settleBatch(batch.marker, this.historyHead())
      if (this.delayed.delete(batch) && !this.delayed.size) this.clearDebounce()
      if (!this.queue.length) this.replayBase = null
      // An undo followed by redo before publication is a history round
      // trip, not an additional same-colour stamp by the photographer.
      if (!cancel && !cmd.undoOrRedo && cmd.evidence) {
        cmd.ops = []
        cmd.recordUndo = false
        this.queue.splice(insertAt, 0, cmd)
      }
      return
    }
    this.batches.set(cmd, batch)
    this.queue.splice(insertAt, 0, cmd)
    if (kind === 'single') this.clearDebounce()
    else this.deferSave(batch, !!merge && tail?.state !== 'sent')
  }

  /**
   * Enqueues one logical edit command into the single-in-flight outbox.
   * Optimistically projects onto `projected` for immediate UI & GPU feedback.
   */
  commitOps(args: CommitArgs): Promise<CommandReceipt | null> {
    return this.pendingStrokes ? this.afterStrokes(() => this.install(args)) : this.install(args)
  }

  private install(args: CommitArgs, stroke = false): Promise<CommandReceipt | null> {
    if (this.pendingLayerGroup) return Promise.reject(new Error('请先核对图层组操作'))
    if (this.disposed) {
      return Promise.reject(new Error('会话已关闭'))
    }
    if (this.resolvingConflict) return Promise.reject(new Error('正在处理版本冲突'))
    if (this.draftCandidates.length) return Promise.reject(new Error('请先选择如何处理本机草稿'))
    if (!this.base || !this.projected) {
      return Promise.reject(new Error('文档尚未加载完成'))
    }
    if (this.base.trashed_at) {
      return Promise.reject(new Error('文档已在回收站，无法修改'))
    }
    // An earlier command may have finished while this edit was rendering.
    if (this.published.size && isPixelOperation(args.ops)) {
      const live = collectManifestRootIDs(this.base.image)
      args = { ...args, ops: mapPixelRoots(args.ops, (id) => {
        const published = this.published.get(id)
        return published && live.has(published) ? published : id
      }) }
    }
    if (this.blockedHistory) this.notice = null
    this.blockedHistory = undefined
    const beforeState = cloneImageState(this.projected)
    const only = args.ops.length === 1 ? args.ops[0] : undefined
    if (only?.op === 'update_layers') {
      for (const patch of only.layers) {
        if (!('adjustment' in patch)) continue
        const layer = beforeState.layers.find((l) => l.id === patch.id)
        if (!layer?.adjustment || layer.locked_all || !isAdjustment(patch.adjustment) ||
            layer.adjustment.type !== patch.adjustment.type) return Promise.reject(new Error('调整参数或图层目标无效'))
        if (only.layers.length === 1 && Object.keys(patch).length === 2 &&
            sameAdjustment(layer.adjustment, patch.adjustment)) return Promise.resolve(null)
      }
    }
    const touched = touchedUnitsForOps(beforeState, args.ops)
    const expected = args.explicitExpected ?? expectedMapForUnits(this.base.unit_revs, touched)
    const operationID = args.operationID ?? crypto.randomUUID()
    const newRoots = localRoots(args.ops)
    const local = args.localEdit || this.queue.some((c) => c.local) || newRoots.size > 0 ||
      Boolean(this.draftStore && !args.opfsOperationID && !args.pixelFallback)
    const cmd: PendingImageCommand = {
      local, evidence: args.evidence, recordUndo: args.recordUndo !== false,
      originRevision: args.explicitExpected ? undefined : this.base.revision,
      operationID,
      createdAt: args.clientCreatedAt ?? new Date(this.clock.now()).toISOString(),
      label: args.label,
      ops: structuredClone(args.ops),
      // An adjustment may be appended while an ordinary edit is in flight.
      // Keep the original coordinates separate from the wire preconditions.
      copyCanvas: this.base.unit_revs.canvas,
      expected,
      state: 'pending',
      beforeState,
      isPixel: isPixelOperation(args.ops),
      undoOrRedo: args.undoOrRedo,
      pixelFallback: args.pixelFallback,
      opfsOperationID: args.opfsOperationID,
    }

    if (args.undoOrRedo === 'redo' && args.historyEntry?.copyRevision)
      cmd.undoMerge = { from: args.historyEntry.copyRevision, units: ['layers'] }
    const history = args.historyEntry
    if (args.undoOrRedo && history) {
      const marker = history.historyMarkers?.at(-1)
      const source = marker && this.queue.find(item => this.batches.get(item)?.marker === marker)
      if (source) cmd.historySource = { predecessor: source.operationID }
      else if (marker || (!history.historyRevision && history.sourceRevision))
        return Promise.reject(new Error('未能确认历史操作版本，请保留本机草稿'))
      else if (history.historyRevision) cmd.historySource = { revision: history.historyRevision }
    }
    const restoreUnits = args.historyEntry?.restoreUnits
    if (args.undoOrRedo === 'undo' && args.historyEntry && restoreUnits) {
      const pending = this.queue.findLast(item => this.batches.get(item)?.gesture === args.historyEntry!.id)
      cmd.undoMerge = pending ? { predecessor: pending.operationID, units: restoreUnits }
        : { from: args.historyEntry.mergeFrom, units: restoreUnits }
    }
    const allowMerge = !args.explicitExpected && !args.opfsOperationID && !args.pixelFallback &&
      (!args.operationID || cmd.isPixel)
    const patch = local && allowMerge ? compactPatch(cmd) : null
    if (patch && Object.keys(patch).length === 1) return Promise.resolve(null)
    if (patch) cmd.ops = [{ op: 'update_layers', layers: [patch] }]
    let projected: ImageState
    try {
      projected = applyImageOps(this.projected, cmd.ops)
      assertImageCapacity(projected)
    } catch (error) {
      return Promise.reject(error)
    }
    const promise = local ? Promise.resolve(null) : new Promise<CommandReceipt | null>((resolve, reject) => {
      this.pendingResolvers.set(operationID, {
        resolve,
        reject,
        recordUndo: args.recordUndo !== false,
      })
    })

    if (newRoots.size) this.thumbnails.prepare(projected, this.rasters, newRoots,
      stroke ? { state: beforeState, manifests: this.manifests } : undefined)
    if (local) {
      this.enqueueLocal(cmd, projected, args.historyEntry, allowMerge, patch)
      if (stroke) {
        this.strokeCursor = this.undoStack.cursor
        this.strokeCommands.add(cmd)
        const op = cmd.ops[0]
        if (op?.op === 'set_layer_pixels' || op?.op === 'set_mask_pixels') {
          for (const target of this.strokes.targets) {
            if (target.layerID === op.id && target.mask === (op.op === 'set_mask_pixels')) {
              target.predecessor = op.manifest_root_id
            }
          }
        }
        if (this.strokeConflict) this.isolateLocalBranch()
      }
      void this.checkpoint()
    } else this.queue.push(cmd)
    this.revisionEpoch += 1
    this.projected = projected
    this.updateStatus()
    // Announce a structural gesture once, alongside its optimistic projection.
    // Receipts and remote refreshes must never replay a local focus change.
    const op = args.ops.find(o => o.op === 'add_layers' || o.op === 'duplicate_layers' ||
      o.op === 'remove_layers' || o.op === 'merge_layers' || (o.op === 'repaint_layer' && o.new_layer_id) ||
      (o.op === 'set_layer_mask' && !!o.mask !== !!beforeState.layers.find(l => l.id === o.id)?.mask))
    this.emit(op ? { step: args.historyEntry?.id ?? operationID, direction: args.undoOrRedo,
      before: beforeState.layers, op } : undefined)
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

  private resumeInvalidation(): void {
    if (this.pendingSync && !this.pendingStrokes && !this.queue.length) {
      this.pendingSync = false
      this.invalidate()
    }
  }

  private async pump(): Promise<void> {
    if (this.pumping || this.disposed || this.localError || this.retryTimer !== null) return
    const next = this.queue.find((c) => c.state === 'pending')
    if (!next) {
      // A net-zero burst drains the outbox without a receipt.
      this.resumeInvalidation()
      this.maybeDispose()
      return
    }
    const batch = this.batches.get(next)
    if (batch && this.delayed.has(batch)) return
    if (!this.clock.online()) {
      if (next.local) {
        this.localProgress = '网络已断开，联网后继续同步'
        this.emit()
      }
      return
    }

    this.pumping = true
    next.state = 'sent'
    this.updateStatus()
    this.emit()

    let settle: (() => void) | null = null
    try {
      if (next.local) await this.prepareLocal(next)
      if (this.disposed || !this.queue.includes(next)) return
      if (next.local && !next.ops.length && !next.wireOps) {
        if (next.evidence) {
          if (!this.transport.protectStroke || !next.evidence.inputID) throw new Error('笔迹凭据不可用')
          await this.transport.protectStroke(this.documentID, next.operationID, next.createdAt, next.evidence)
          if (this.disposed || this.queue[0] !== next) return
        }
        this.advanceDependents(next)
        if (batch) this.undoStack.settleBatch(batch.marker, next.expected)
        this.queue.shift()
        this.replayBase = null
        this.localProgress = ''
        this.clearRetry()
        this.recomputeProjected()
        this.updateStatus()
        void this.checkpoint()
        this.emit()
        return
      }
      if (!this.clock.online()) {
        next.state = 'pending'
        return
      }
      const wireOps = next.wireOps ?? next.ops
      if (next.undoMerge && !next.undoMerge.from) throw new Error('无法确认修改前的版本，请保留本机草稿')
      if (next.historySource && !next.historySource.revision) throw new Error('未能确认历史操作版本，请保留本机草稿')
      const payload: DocumentCommandPayload = {
        ...(next.historySource && { history_source_revision: next.historySource.revision }),
        expected: next.expected,
        ...(next.rebaseEventSeq && { rebase_event_seq: next.rebaseEventSeq }),
        operations: next.undoMerge
          ? [{ op: 'restore_units', from_revision: next.undoMerge.from, units: next.undoMerge.units ?? ['layers'] }]
          : wireOps,
      }

      // A plain image draft stays readable by the existing paint client.
      // Freeze the actual capability before dispatch, including ACK loss.
      next.wireReader ??= imageCommandReader(payload,
        next.beforeState.composition || this.base?.image.composition ? 'composite-v1' : 'paint-v1')
      const receipt = next.receipt ?? await this.transport.command(
        this.documentID,
        next.operationID,
        next.createdAt,
        payload,
        this.attachedCount === 0,
        next.wireReader,
      )

      if (next.local) next.receipt = receipt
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

      // Converge base cleanly: if ACK skipped intermediate revisions (e.g. another tab saved v2
      // while our disjoint edit received v3) or flagged reset_required / "*", pull missing
      // revisions or authoritative document BEFORE advancing the sync cursor!
      const beforeReceipt = this.base
      if (this.base) {
        // A catch-up read must not replay the queue over a newly clipped
        // tree before the acknowledged command and its followers are split.
        this.replayBase ??= next.beforeState
        await this.applyCommandReceipt(this.base, wireOps, receipt, next.local, !!next.undoMerge?.units?.some(u => u !== 'layers'))
      }

      const resolver = this.pendingResolvers.get(next.operationID)
      this.pendingResolvers.delete(next.operationID)

      this.clearRetry()
      this.replayBase = null
      this.advanceDependents(next, receipt)
      const restoreUnits = next.undoMerge ? undefined : restoreForHistory(next.beforeState, wireOps)
      const mergeFrom = restoreUnits ? String(BigInt(receipt.revision) - 1n) : undefined
      if (batch) {
        if (mergeFrom) this.undoStack.confirmMerge(batch.gesture, mergeFrom)
        this.undoStack.settleBatch(batch.marker, applyReceiptUnitRevs(next.expected, receipt), receipt.revision)
      } else if ((next.local ? next.recordUndo : resolver?.recordUndo) && this.base) {
        const inv = buildInverseOps(next.beforeState, wireOps)
        if (inv) {
          const unitRevsAfter: Record<string, string> = {}
          const changed = [...(receipt.changed_units ?? []), ...(receipt.removed_units ?? [])]
          for (const u of changed) {
            if (this.base.unit_revs[u] !== undefined) {
              unitRevsAfter[u] = receipt.revision
            }
          }
          if (Object.keys(unitRevsAfter).length > 0) {
            this.undoStack.push({
              id: next.operationID,
              label: next.label,
              unitRevsBefore: next.expected,
              readRevs: expectedMapForUnits({ ...next.expected, ...(next.copyCanvas && { canvas: next.copyCanvas }) },
                adjustmentReads(next.beforeState, wireOps)),
              confirmedRevision: confirmedRev,
              mergeFrom, restoreUnits,
              unitRevsAfter,
              inverseOps: inv.inverseOps,
              forwardOps: wireOps,
              isPixelUndo: inv.isPixelUndo,
            })
          }
        }
      }

      this.queue = this.queue.filter((c) => c.operationID !== next.operationID)
      if (this.strokeCommands.has(next)) this.recordStroke(0, 'ack', Number(receipt.revision))
      if (beforeReceipt) this.reconcileStrokeReceipt(beforeReceipt, next, receipt)
      if (beforeReceipt && (Number(receipt.revision) !== Number(beforeReceipt.revision) + 1 ||
          receipt.reset_required || receipt.changed_units.includes('*'))) this.reconcileAdjustmentReceipt()
      // A caller awaiting an earlier online edit must still get its receipt.
      // Preserve the local projection until the journal reaches the front.
      if (this.queue[0]?.versionConflict) this.isolateLocalBranch()
      else if (!next.local && this.queue.some(cmd => cmd.versionConflict)) this.replayBase = this.queue[0]!.beforeState
      if (this.pendingStrokes && this.undoStack.cursor === next.operationID) this.strokeCursor = next.operationID
      if (this.rasters.size) this.trimPixels()
      if (next.local || this.intermediateRoots.size || this.queue.some((c) => c.local)) {
        this.localProgress = ''
        void this.checkpoint()
      }
      if (!this.strokeConflict) this.recomputeProjected()
      this.updateStatus()
      this.emit()
      settle = () => resolver?.resolve(receipt)
    } catch (err) {
      if (this.disposed) return
      // The browser may still report online after losing an ACK. Preserve
      // that exact request and any followers, including on a version conflict.
      if (!next.local && this.draftStore && (isTransientImageError(err) || isDocumentVersionConflictError(err)) &&
          !next.undoOrRedo && !next.opfsOperationID) {
        next.wireOps = next.ops
        for (const item of this.queue) {
          item.local = true
          this.pendingResolvers.get(item.operationID)?.resolve(null)
          this.pendingResolvers.delete(item.operationID)
        }
        void this.checkpoint()
      }
      const staleEvidence = !!next.evidence && err instanceof ApiError && err.code === 'image_resolution_stale'
      if (isDocumentVersionConflictError(err) || (staleEvidence && !next.wireOps)) {
        try {
          if (await this.rebaseFace(next)) return
        } catch (failure) {
          // A failed read cannot establish overlap. Retain the exact original
          // journal for recovery instead of manufacturing a conflict layer.
          if (next.local && this.queue[0] === next && isTransientImageError(failure)) {
            next.state = 'pending'
            this.pauseAfterFailure(failure)
            this.emit()
            return
          }
        }
      }
      if (next.local) {
        const protectedStep = historyRefused(next, err)
        // A redo can be refused while restaging its brush evidence,
        // before the replacement itself has a frozen wire request.
        const rejected = !next.receipt && (protectedStep || (!!next.wireOps && isDocumentVersionConflictError(err)))
        if (rejected && !this.pendingStrokes) {
          if (batch && await this.rejectHistory(next, batch, protectedStep).catch(() => false)) return
          if (!next.rebased && await this.splitConflictingPixels(next).catch(() => false)) return
          if (await this.rebaseIndependentPatch(next).catch(() => false)) return
        }
        const upgrade = !next.receipt && err instanceof ApiError && err.status === 426 &&
          err.code === 'image_reader_upgrade'
        if (upgrade && await this.retryWithCurrentReader(next).catch(() => false)) return
        const size = !next.receipt && !!next.wireOps && err instanceof ApiError &&
          err.status === 413 && err.code === 'creative_size_limit'
        const stale = !!(next.evidence || next.rebaseEventSeq) && err instanceof ApiError && err.code === 'image_resolution_stale'
        // Only the server can confirm that the old input expired without
        // being adopted, and that the dependencies have not moved. Lost
        // acknowledgements always retry the original request first.
        if (stale && err.status === 409 && err.details && typeof err.details === 'object' &&
            'evidence_expired' in err.details && err.details.evidence_expired === true &&
            !next.receipt && next.evidence?.inputID && this.queue[0] === next && !this.renewedEvidence.has(next)) {
          this.renewedEvidence.add(next)
          next.evidence = { ...next.evidence, stageID: crypto.randomUUID(), inputID: undefined }
          next.state = 'pending'
          await this.checkpoint()
          return
        }
        const needsRecovery = stale || size || upgrade || rejected || await this.targetChanged(next, err).catch(() => false)
        if (!this.disposed && this.queue.includes(next)) {
          next.state = 'pending'
          if (needsRecovery) {
            next.versionConflict = true
            if (size) next.sizeRejected = true
            this.localError = stale ? '笔迹未能同步，图层或记录已变化。已保留本机草稿，请核对后处理。'
              : size ? SIZE_MESSAGE : upgrade ? '旧稿的图层或画布版本无法确认，已保留本机草稿' : CONFLICT_MESSAGE
            void this.checkpoint()
          } else {
            if (next.receipt) void this.checkpoint()
            this.pauseAfterFailure(err)
          }
          this.emit()
        }
      } else {
        settle = await this.handleCommandFailure(next, err)
      }
    } finally {
      this.uploading = null
      this.pumping = false
      if (!this.disposed && !this.localError && this.queue.some((c) => c.state === 'pending')) {
        void this.pump()
      } else {
        this.maybeDispose()
      }
      this.resumeInvalidation()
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

      if (isDocumentVersionConflictError(err) || historyRefused(cmd, err)) {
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
          if (historyRefused(cmd, err)) this.undoStack.blockProtected(cmd.undoOrRedo)
          this.queue = this.queue.filter((c) => c.operationID !== cmd.operationID)
          this.recomputeProjected()
          this.updateStatus()
          this.emit()
          const resolver = this.pendingResolvers.get(cmd.operationID)
          this.pendingResolvers.delete(cmd.operationID)
          return () => resolver?.resolve(null)
        }

        if (cmd.beforeState.layers.some((l) => l.kind === 'adjustment') ||
            cmd.ops.some((op) => op.op === 'add_layers' && op.layers.some((l) => l.kind === 'adjustment'))) {
          this.queue = this.queue.filter((item) => item !== cmd)
          this.recomputeProjected()
          this.updateStatus()
          this.setNotice('调整图层已在其他位置修改，请核对后重试')
          const resolver = this.pendingResolvers.get(cmd.operationID)
          this.pendingResolvers.delete(cmd.operationID)
          return () => resolver?.reject(err)
        }
        if (!cmd.isPixel) {
          if (cmd.ops.some((op) => op.op === 'update_layers' && op.layers.some((p) =>
            p.clipped !== undefined || p.mask_properties !== undefined))) {
            this.queue = this.queue.filter((c) => c !== cmd)
            this.recomputeProjected()
            this.updateStatus()
            this.setNotice('蒙版参数或剪贴关系已在其他位置修改，请核对后重试')
            const resolver = this.pendingResolvers.get(cmd.operationID)
            this.pendingResolvers.delete(cmd.operationID)
            return () => resolver?.resolve(null)
          }
          const patches = cmd.ops.flatMap(o => o.op === 'update_layers' ? o.layers : [])
          if (patches.length && !await this.patchUncontested(cmd, fresh, patches)) throw err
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
          await this.applyCommandReceipt(fresh, cmd.ops, retryReceipt)
          const resolver = this.pendingResolvers.get(cmd.operationID)
          this.pendingResolvers.delete(cmd.operationID)
          if (resolver?.recordUndo) {
            const inv = buildInverseOps(fresh.image, cmd.ops)
            if (inv) {
              const unitRevsAfter: Record<string, string> = {}
              const changed = [...(retryReceipt.changed_units ?? []), ...(retryReceipt.removed_units ?? [])]
              for (const u of changed) {
                if (this.base.unit_revs[u] !== undefined) {
                  unitRevsAfter[u] = retryReceipt.revision
                }
              }
              if (Object.keys(unitRevsAfter).length > 0) {
                this.undoStack.push({
                  id: retryOpID,
                  unitRevsBefore: replayedExpected,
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
            visible: false,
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
          await this.applyCommandReceipt(fresh, addOps, addReceipt)
          this.conflictNotice = `图层「${fb.sourceLayerName}」已被其他写入更新；本机像素改动已另存为隐藏图层「未合并的改动」`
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

  // The server owns material membership and provenance. Only publish a local
  // history step after the durable document receipt, never a fabricated layer.
  private materialRetry?: {
    id: string; created: string; payload: DocumentCommandPayload; label: string
    reversal?: { entry: UndoEntry; undo: boolean }
  }

  get unconfirmedMaterial() {
    return this.historyReceipt ? undefined : this.materialRetry?.label
  }

  async retryMaterialReceipt() {
    const previous = this.materialRetry
    if (!previous) return
    await this.submitMaterials(previous.payload, previous.label, previous.reversal)
  }

  async importLayeredAsset(asset: Asset, point?: { x: number; y: number }) {
    const base = this.base
    if (!base || asset.kind !== 'layered_image' || asset.deleted_at || asset.unavailable)
      throw new Error('分层图像不可用')
    return this.changeLayerGroup({
      expected: { layers: base.unit_revs.layers!, canvas: base.unit_revs.canvas! },
      operations: [{
        op: 'import_layered_asset',
        layered_asset: { asset_id: asset.id, expected_asset_revision: asset.revision, content_revision_id: asset.content_revision_id },
        ...(point && { drop_x: Math.round(point.x), drop_y: Math.round(point.y) }),
      }],
    }, '导入图层组「' + asset.title + '」')
  }

  // The server allocates layer IDs and copies private paint sources. A reversal
  // restores only collection membership (plus the first placement's canvas),
  // even if the asset has since been deleted.
  private async changeLayerGroup(payload: DocumentCommandPayload, label: string, entry?: UndoEntry, undo?: boolean) {
    const base = this.base
    if (!base || this.disposed || base.trashed_at || this.historyReceipt || this.resolvingConflict ||
        this.draftCandidates.length || this.pendingStrokes || this.queue.length || this.materialRetry || this.pendingLayerGroup) {
      this.flushPending()
      throw new Error('请等待当前编辑保存完成后再操作图层组')
    }
    this.pendingLayerGroup = {
      id: crypto.randomUUID(), created: new Date(this.clock.now()).toISOString(),
      payload, label, entry, undo, before: { ...base.unit_revs },
    }
    return this.settleLayerGroup(true)
  }

  // A failed read after an ACK never sends a second write. If the ACK was
  // lost, reuse the original id, timestamp and preconditions until resolved.
  private async settleLayerGroup(initial: boolean) {
    const cmd = this.pendingLayerGroup
    if (!cmd || this.disposed || this.historyReceipt) return
    const { id, created, payload, label, entry, undo, before } = cmd
    this.historyReceipt = { selections: [], reset: false }
    this.emit()
    try {
      const submit = () => this.transport.command(this.documentID, id, created, payload, false, 'composite-v1')
      cmd.receipt ??= await submit().catch(error => {
        if (!initial || !isTransientImageError(error)) throw error
        return submit()
      })
      const receipt = cmd.receipt
      const rev = Number(receipt.revision)
      await this.convergeAuthoritative(rev, true)
      if (this.disposed) return
      const version = await this.resolutionVersion(receipt.revision)
      if (this.disposed) return
      const after = Object.fromEntries(Object.entries(version.unit_revs).filter(([, v]) => v === receipt.revision))
      if (entry) {
        if (undo) this.undoStack.recordUndone(entry, rev, after)
        else this.undoStack.recordRedone(entry, rev, after)
      } else {
        this.undoStack.push({
          layerImport: true, id, label, confirmedRevision: rev, unitRevsAfter: after,
          unitRevsBefore: Object.fromEntries(Object.entries(before).filter(([key]) => key in after)),
          readRevs: after.canvas ? undefined : { canvas: before.canvas! },
          inverseOps: [], forwardOps: [], isPixelUndo: true,
        })
      }
      this.blockedHistory = undefined
      this.pendingLayerGroup = undefined
      this.notice = label + ' · 已保存'
      return version.image.layers.find(layer => layer.kind === 'group' && !layer.parent_id &&
        after['layer:' + layer.id])?.id
    } catch (error) {
      if (cmd.receipt || isTransientImageError(error)) {
        if (initial) this.invalidate()
        return
      }
      this.pendingLayerGroup = undefined
      this.invalidate()
      if (initial) throw error
      this.notice = label + '未完成，' + errorText(error)
    } finally {
      this.historyReceipt = undefined
      if (!this.disposed) this.emit()
      this.maybeDispose()
    }
  }

  async commitMaterials(operation: MaterialOperation, label: string, directoryRevision: string | undefined): Promise<void> {
    if (this.pendingStrokes) return this.afterStrokes(() => this.commitMaterials(operation, label, directoryRevision))
    const base = this.base
    if (!base?.image_materials_enabled || this.disposed || base.trashed_at) throw new Error('此工程当前不可添加素材')
    if (base.unit_revs['cg:materials'] !== directoryRevision) throw new Error('素材目录已更新，请核对后再提交')
    if (operation.op === 'put_image_material' && !directoryRevision) operation = { ...operation, base_document_revision: base.revision }
    return this.submitMaterials({ operations: [structuredClone(operation)], expected: { 'cg:materials': directoryRevision ?? null } }, label)
  }

  private async submitMaterials(payload: DocumentCommandPayload, label: string, reversal?: { entry: UndoEntry; undo: boolean }): Promise<void> {
    if (!this.base || this.disposed || this.base.trashed_at || this.historyReceipt || this.resolvingConflict ||
        this.draftCandidates.length || this.queue.length || this.pendingLayerGroup) {
      this.flushPending()
      throw new Error('请等待画面保存完成再处理素材，当前选择已保留')
    }
    const cmd = this.materialRetry ?? { id: crypto.randomUUID(), created: new Date(this.clock.now()).toISOString(), payload, label, reversal }
    if (cmd.payload !== payload) throw new Error('请先在工程素材中核对上次保存')
    // Local gestures can be recorded even before the first call times out.
    // On retries, holdMaterialPosition keeps the original cursor.
    this.undoStack.holdMaterialPosition()
    this.materialRetry = cmd
    this.historyReceipt = { selections: [], reset: false, material: true }
    this.emit()
    try {
      let receipt: CommandReceipt
      try {
        receipt = await this.transport.command(this.documentID, cmd.id, cmd.created, cmd.payload, false, 'composite-v1')
      } catch (error) {
        if (isTransientImageError(error)) {
          throw new Error('未收到保存结果，请在工程素材中核对上次保存')
        }
        this.undoStack.releaseMaterialPosition()
        this.materialRetry = undefined
        if (isDocumentVersionConflictError(error)) this.invalidate()
        throw error
      }
      this.materialRetry = undefined
      if (this.disposed) return
      const rev = Number(receipt.revision)
      const after = { 'cg:materials': receipt.revision }
      const previous = payload.expected?.['cg:materials']
      this.undoStack.settleMaterial(reversal?.entry ?? {
        material: true, id: cmd.id, label: cmd.label, confirmedRevision: rev,
        unitRevsAfter: after, unitRevsBefore: previous ? { 'cg:materials': previous } : {},
        inverseOps: [], forwardOps: [], isPixelUndo: false,
      }, rev, after, reversal?.undo)
      this.blockedHistory = undefined
      try {
        await this.convergeAuthoritative(rev, !this.base.image.composition)
        this.notice = cmd.label + ' · 已保存'
      } catch {
        this.notice = cmd.label + ' · 已保存，正在重新读取目录'
        this.invalidate()
      }
    } finally {
      this.historyReceipt = undefined
      if (!this.disposed) this.emit()
    }
  }

  private async reverseMaterials(entry: UndoEntry, undo: boolean) {
    const source = entry.historyRevision
    if (!source || !this.base) return { applied: false }
    try {
      await this.submitMaterials({
        expected: { 'cg:materials': this.base.unit_revs['cg:materials'] ?? null },
        history_source_revision: source,
        operations: [{ op: 'restore_units', units: ['cg:materials'], from_revision: String(BigInt(source) - 1n) }],
      }, (undo ? '撤销' : '重做') + entry.label, { entry, undo })
      return { applied: true }
    } catch (error) {
      if (error instanceof ApiError && error.code === 'image_resolution_stale') {
        entry.historyConflict = true
        this.reportHistoryConflict(undo ? 'undo' : 'redo')
      } else this.setNotice(error instanceof Error ? error.message : '撤回工程素材失败')
      return { applied: false, notice: this.notice ?? undefined }
    }
  }

  undo() {
    return this.moveHistory('undo')
  }

  redo() {
    return this.moveHistory('redo')
  }

  // Choose between a temporary selection and a document step at the same
  // queue position, after all earlier pens but before subsequent ones.
  stepHistory(redo: boolean) {
    return this.moveHistory(redo ? 'redo' : 'undo', true)
  }

  private async moveHistory(direction: 'undo' | 'redo', includeSelection = false): Promise<{
    applied: boolean; skipped?: boolean; notice?: string; selection?: Selection | null
  }> {
    if (this.strokes.active) return { applied: false }
    return this.strokes.afterPen(async () => {
      try {
        const selection = includeSelection ? this.stepSelection(direction === 'redo') : undefined
        const result = selection !== undefined
          ? { applied: true, selection }
          : await this.applyHistory(direction)
        if (result.selection !== undefined) this.strokes.restoreSelection(result.selection)
        return result
      } finally {
        if (this.pendingStrokes) this.strokeCursor = this.undoStack.cursor
      }
    })
  }

  private historyPlan(direction: 'undo' | 'redo') {
    return this.undoStack.plan(direction, this.historyHead(),
      unit => this.unitLastActor.get(unit) ?? '其他写入者或另一标签页')
  }

  private reportHistoryConflict(direction: 'undo' | 'redo') {
    const plan = this.historyPlan(direction)
    this.blockedHistory = plan.kind === 'blocked' ? plan.block : undefined
    const action = direction === 'undo' ? '撤销' : '重做'
    this.notice = plan.kind === 'blocked' ? `未能${action}「${plan.block.label}」。${plan.block.reason}。`
      : `未能${action}，请核对当前版本后重试。`
    this.emit()
  }

  keepHistoryStep(direction: 'undo' | 'redo', id: string) {
    if (!this.base || this.pendingStrokes || this.disposed || !this.historyAvailable() ||
        this.blockedHistory?.id !== id || this.blockedHistory.direction !== direction) return false
    const plan = this.historyPlan(direction)
    if (plan.kind !== 'blocked' || plan.block.id !== id || plan.block.reason !== this.blockedHistory.reason) {
      this.reportHistoryConflict(direction)
      return false
    }
    if (!this.undoStack.keep(direction, id)) return false
    this.keptHistory = [plan.block, ...this.keptHistory].slice(0, UNDO_DEPTH)
    this.trimPixels()
    this.setNotice('已保留当前结果。可在历史版本中查看本次选择。')
    return true
  }

  private async resolutionVersion(revision: string) {
    if (this.base?.revision === revision) return this.base
    const v = await this.transport.readRevision(this.documentID, revision)
    const image = (v.view as { image?: ImageResolution['current'] }).image
    if (v.revision !== revision || !image) throw new Error('未能读取合并的图像版本')
    return { revision, unit_revs: v.unit_revs, image: decodeRunImage(image) }
  }

  // Only photographer decisions create an undo step here. Receipt retries
  // must never pop the next older gesture or append the same merge twice.
  async finishResolution(result: ImageResolutionResult, blocked?: HistoryBlock): Promise<void> {
    if (this.disposed || !this.base) return
    const revision = result.written_revision
    if (!revision) {
      if (blocked) this.keepHistoryStep(blocked.direction, blocked.id)
      return
    }
    if (this.ownRevisions.has(Number(revision))) return
    if (!result.previous_revision) throw new Error('回执缺少合并前版本')
    const before = await this.resolutionVersion(result.previous_revision)
    await this.convergeAuthoritative(Number(revision), true)
    const after = await this.resolutionVersion(revision)
    if (this.disposed || this.ownRevisions.has(Number(revision))) return
    if (Number(this.base.revision) < Number(revision)) throw new Error('正在等候合并版本同步')
    const entry = reviewHistoryEntry(result, before, after)
    if (blocked) this.undoStack.keep(blocked.direction, blocked.id)
    this.undoStack.push(entry)
    this.setNotice(result.state === 'copied' ? '已另存为隐藏图层，可在图层面板中显示' : '已合并，可单独撤销本次修改')
  }

  private async applyHistory(direction: 'undo' | 'redo'): Promise<{
    applied: boolean; skipped?: boolean; notice?: string; selection?: Selection | null
  }> {
    if (!this.base || this.disposed || this.base.trashed_at || !this.historyAvailable()) return { applied: false }
    const head = this.historyHead()
    const undo = direction === 'undo'
    const decision = this.historyPlan(direction)
    if (this.blockedHistory) this.notice = null
    this.blockedHistory = undefined
    if (decision.kind === 'empty') return { applied: false }
    if (decision.kind === 'blocked') {
      this.reportHistoryConflict(direction)
      return { applied: false, skipped: true, notice: this.notice ?? undefined }
    }

    const { entry } = decision
    if (entry.layerImport && entry.historyRevision) {
      const units = entry.unitRevsAfter.canvas ? ['layers', 'canvas'] : ['layers']
      await this.changeLayerGroup({
        expected: { ...decision.expected, canvas: head.canvas! },
        history_source_revision: entry.historyRevision,
        operations: [{ op: 'restore_units', units, from_revision: String(BigInt(entry.historyRevision) - 1n) }],
      }, (undo ? '撤销' : '重做') + entry.label, entry, undo)
      return { applied: !this.pendingLayerGroup }
    }
    if (entry.material) return this.reverseMaterials(entry, undo)
    const ops = this.resolveRoots(undo ? entry.inverseOps : entry.forwardOps)
    // The browser journals edits locally. Receipt-only callers without a
    // draft store retain their synchronous conflict/receipt contract.
    const local = !!this.draftStore || !!this.queue.length || localRoots(ops).size > 0
    const pending = local ? undefined : { selections: [] as [Selection | null, Selection | null][], reset: false }
    if (pending) this.historyReceipt = pending
    try {
      // Already at this gesture's position. Waiting for the tail here
      // would deadlock against a later pen waiting for the restored source.
      const receipt = await this.install({
        label: (undo ? '撤销：' : '重做：') + entry.label,
        ops, recordUndo: false, undoOrRedo: direction, localEdit: local,
        historyEntry: entry,
        explicitExpected: local ? undefined : {
          ...expectedMapForUnits(head, touchedUnitsForOps(this.base.image, ops)), ...decision.expected,
        },
      })
      // Selections remain paired with the same gesture on failed attempts.
      const applied = () => ({
        applied: true, selection: this.undoStack.pairedSelection(entry.id, !undo),
      })
      if (local) return applied()
      if (!receipt) {
        this.reportHistoryConflict(direction)
        return { applied: false, skipped: true, notice: this.notice ?? undefined }
      }
      const after = applyReceiptUnitRevs({}, receipt)
      if (undo) this.undoStack.recordUndone(entry, Number(receipt.revision), after)
      else {
        if (entry.restoreUnits) entry.mergeFrom = String(BigInt(receipt.revision) - 1n)
        this.undoStack.recordRedone(entry, Number(receipt.revision), after)
      }
      return pending?.selections.length || pending?.reset ? { applied: true } : applied()
    } finally {
      if (pending) {
        this.historyReceipt = undefined
        if (!this.disposed) {
          for (const [before, after] of pending.selections) this.undoStack.recordSelection(before, after)
          if (pending.selections.length && this.intermediateRoots.size) this.trimPixels()
          this.emit()
        }
      }
    }
  }

  /** Whole-document restore to a historical revision (creates a new head revision). */
  async restoreWhole(targetRevision: string): Promise<CommandReceipt> {
    if (this.pendingLayerGroup) throw new Error('请先核对图层组操作')
    if (this.pendingStrokes) return this.afterStrokes(() => this.restoreWhole(targetRevision))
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
    this.undoStack.clear()
    this.undoStack.recordOwnRevision(Number(receipt.revision))
    if (this.intermediateRoots.size) void this.checkpoint()
    const fresh = await this.transport.readDocument(this.documentID)
    await this.syncMissingManifests(fresh.image)
    this.base = fresh
    this.trimPixels()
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
      if (this.clock.online()) void this.syncFromServer().catch(() => { this.pendingSync = true })
    }, INVALIDATE_THROTTLE_MS)
  }

  private async applyCommandReceipt(
    baseBefore: ImageDocument,
    ops: readonly ImageOperation[],
    receipt: CommandReceipt,
    keepPending = false,
    refreshSource = false,
  ): Promise<void> {
    const prevRev = Number(baseBefore.revision)
    const ackRev = Number(receipt.revision)
    const receiptRequiresReset = refreshSource ||
      // New groups receive independent server-issued source IDs.
      ops.some(op => op.op === 'repaint_layer' && op.new_layer_id) ||
      Boolean((receipt as CommandReceipt & { reset_required?: boolean }).reset_required) ||
      (receipt.changed_units ?? []).includes('*')
    const hasSkippedRevisions =
      Number.isFinite(prevRev) && Number.isFinite(ackRev) && ackRev > prevRev + 1

    if (!receiptRequiresReset && !hasSkippedRevisions) {
      if (Number.isFinite(prevRev) && Number.isFinite(ackRev) && ackRev <= prevRev) {
        // Idempotent replay of an earlier command after newer revisions were already synced:
        // never regress local revision backwards; refresh authoritative state if needed.
        try {
          await this.convergeAuthoritative(prevRev, true)
        } catch {
          this.pendingSync = true
          this.invalidate()
        }
        return
      }
      const nextUnitRevs = applyReceiptUnitRevs(baseBefore.unit_revs, receipt)
      const nextImage = applyImageOps(baseBefore.image, ops)
      this.base = {
        ...baseBefore,
        revision: receipt.revision,
        unit_revs: nextUnitRevs,
        image: nextImage,
      }
      return
    }

    // Skipped intermediate revisions (ackRev > prevRev + 1) or reset_required / "*":
    // Keep base.revision at prevRev until authoritative intermediate changes are merged!
    this.base = baseBefore
    try {
      await this.convergeAuthoritative(ackRev, receiptRequiresReset)
      if (keepPending && this.base && Number(this.base.revision) < ackRev) {
        throw new Error('已收到保存回执，等待读取最新版本')
      }
    } catch (error) {
      // Keep dependent edits behind the confirmed head until the missing
      // versions arrive. Retry reads only, even if the tab is reopened.
      if (keepPending) throw error
      // Transient fetch failure: leave base.revision at prevRev (NEVER jump cursor to ackRev)
      // and schedule a follow-up sync so the next heartbeat fetches missing revisions.
      this.pendingSync = true
      this.invalidate()
    }
  }

  private async convergeAuthoritative(minRevision: number, forceFull: boolean): Promise<void> {
    while (this.syncPromise && !this.disposed) {
      await this.syncPromise.catch(() => {})
    }
    if (this.disposed || !this.base) return
    if (!forceFull && Number(this.base.revision) >= minRevision) {
      return
    }
    await this.syncFromServerInternal({ forceFull, minRevision })
    if (!this.disposed && this.base && Number(this.base.revision) < minRevision) {
      await this.syncFromServerInternal({ forceFull: true, minRevision })
    }
  }

  // A heartbeat already in flight may predate the run finishing. Wait
  // for it and issue a fresh incremental read before preparing the queue.
  async refreshForQueue(signal: AbortSignal): Promise<void> {
    while (this.syncPromise && !this.disposed) {
      signal.throwIfAborted()
      await this.syncPromise
    }
    signal.throwIfAborted()
    if (this.disposed) throw new Error('请重新打开图像文档')
    await this.syncFromServer()
    signal.throwIfAborted()
  }

  /** Exposed directly for deterministic unit tests and immediate sync. */
  async syncFromServer(): Promise<'unchanged' | 'incremental' | 'full'> {
    if (this.disposed || !this.base) return 'unchanged'
    if (this.pendingLayerGroup) {
      await this.settleLayerGroup(false)
      return this.pendingLayerGroup ? 'unchanged' : 'full'
    }
    if (this.pendingStrokes || this.queue.some((cmd) => cmd.local)) {
      this.pendingSync = true
      return 'unchanged'
    }
    if (this.syncing) {
      this.pendingSync = true
      return 'unchanged'
    }
    return this.syncFromServerInternal({ forceFull: false })
  }

  private async syncFromServerInternal(options: {
    forceFull: boolean
    minRevision?: number
  }): Promise<'unchanged' | 'incremental' | 'full'> {
    if (this.disposed || !this.base) return 'unchanged'
    const startingHead = this.base
    const stale = () => {
      if (this.disposed) return true
      // A heartbeat that started before the first offline edit must not
      // replace its base. Explicit ACK reconciliation is allowed to advance.
      if (options.minRevision !== undefined || (this.base === startingHead && !this.pendingStrokes && !this.queue.some((c) => c.local))) return false
      this.pendingSync = true
      return true
    }
    const readFull = async (): Promise<'unchanged' | 'full'> => {
      const fullDoc = await this.transport.readDocument(this.documentID)
      if (this.disposed || !this.base || Number(fullDoc.revision) < Number(this.base.revision)) return 'unchanged'
      // The first material and a history restore both require a full read.
      // Preserve the compositor inputs only when every native unit proves
      // continuity, even if another tab wrote while this read was in flight.
      const previous = this.base
      const samePicture = fullDoc.id === previous.id && !!fullDoc.image.composition &&
        fullDoc.revision === fullDoc.unit_revs['cg:materials'] &&
        pictureRevision(fullDoc) === pictureRevision(previous) &&
        Object.keys(previous.unit_revs).every(k => k === 'cg:materials' || previous.unit_revs[k] === fullDoc.unit_revs[k]) &&
        Object.keys(fullDoc.unit_revs).every(k => k === 'cg:materials' || previous.unit_revs[k] === fullDoc.unit_revs[k])
      if (!samePicture) await this.syncMissingManifests(fullDoc.image)
      if (stale() || !this.base || Number(fullDoc.revision) < Number(this.base.revision)) return 'unchanged'
      if (samePicture) {
        this.base = { ...fullDoc, image: { ...previous.image, composition: fullDoc.image.composition } }
      } else {
        this.base = fullDoc
        this.revisionEpoch++
      }
      this.recomputeProjected()
      this.updateStatus()
      this.emit()
      return 'full'
    }
    const run = (async (): Promise<'unchanged' | 'incremental' | 'full'> => {
      this.syncing = true
      try {
        if (options.forceFull) return await readFull()

        const startBase = this.base!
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
          if (stale()) return 'unchanged'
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
          if (options.minRevision !== undefined && options.minRevision > currentRevNum) {
            // The history list did not include the expected receipt.
            return await readFull()
          }
          return 'unchanged'
        }

        // Check for whole restore "*", reset_required, revision gaps, or > 200 deduplicated units.
        let needFull = resetRequired
        const toFetch = new Set<string>()
        const netRemoved = new Set<string>()
        let targetRev = startBase.revision
        let expectedNextRev = currentRevNum + 1

        for (const item of newer) {
          const itemRevNum = Number(item.revision)
          if (Number.isFinite(itemRevNum) && itemRevNum > expectedNextRev) {
            // Gap in revision history -> fall back to authoritative full document read.
            needFull = true
            break
          }
          if (Number.isFinite(itemRevNum)) {
            expectedNextRev = itemRevNum + 1
          }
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

        if (netRemoved.has('cg:materials') || (toFetch.has('cg:materials') && !startBase.image.composition) ||
          [...toFetch, ...netRemoved].some(u => !/^(canvas|layers|meta|cg:materials|layer:[^:]+(:(mask|pixels))?)$/.test(u))) needFull = true
        if (toFetch.size > UNIT_BATCH_LIMIT) {
          needFull = true
        }
        if (options.minRevision !== undefined && Number(targetRev) < options.minRevision) {
          needFull = true
        }

        if (needFull) return await readFull()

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

        if (toFetch.has('cg:materials') && !mergedUnits['cg:materials']) return await readFull()
        if (!!latestUnitRevs['cg:materials'] !== !!startBase.image.composition) return await readFull()
        // Missing attribute units must not silently leave stale settings
        // under a newer revision, or turn a new adjustment into a blank row.
        if (this.base.image.layers.some((l) => l.kind === 'adjustment' &&
            toFetch.has('layer:' + l.id) && !mergedUnits['layer:' + l.id])) return await readFull()
        let patchedImage: ImageState
        try {
          patchedImage = applyUnitViewPatch(this.base.image, [...netRemoved], mergedUnits)
        } catch {
          return await readFull()
        }
        await this.syncMissingManifests(patchedImage)
        if (stale()) return 'unchanged'
        this.base = {
          ...this.base,
          title: latestTitle,
          revision: targetRev,
          unit_revs: latestUnitRevs,
          image: patchedImage,
        }
        if (patchedImage.layers !== startBase.image.layers) this.revisionEpoch += 1
        this.recomputeProjected()
        this.updateStatus()
        this.emit()
        return 'incremental'
      } finally {
        this.syncing = false
        this.syncPromise = null
        if (this.pendingSync && !this.pendingStrokes && !this.disposed) {
          this.pendingSync = false
          this.invalidate()
        }
      }
    })()
    this.syncPromise = run
    return run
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

// The page lease can change on reload. A different editor must first
// check the previous owner's lock and journal, without loading its pixels.
export async function waitForTrialInputs(account: string, id: string, targets: string[], signal: AbortSignal, original?: string) {
  signal.throwIfAborted()
  const current = activeSessions.get(JSON.stringify([account, id]))
  if (!current || current.isDisposed) {
    if (original) throw new Error('请重新打开试画所在的图像文档')
    return
  }
  if (original) await current.checkTrialEditor(original, signal)
  signal.throwIfAborted()
  const session = current
  const pending = () => session.pendingAgentInputs(targets, targets.length === 0)
  await new Promise<void>((resolve, reject) => {
    function stop() {
      off()
      signal.removeEventListener('abort', abort)
      const i = session.onDispose.indexOf(closed)
      if (i >= 0) session.onDispose.splice(i, 1)
    }
    function abort() { stop(); reject(signal.reason) }
    function closed() {
      off()
      signal.removeEventListener('abort', abort)
      reject(new Error('原页面已关闭，未采用试画'))
    }
    function check() {
      const { status, localSave, draftCandidates, base } = session.snapshot()
      if (!base || base.trashed_at || status.kind === 'error' || status.kind === 'unavailable' ||
          draftCandidates.length ||
          (pending() && (localSave?.conflict || localSave?.sizeRejected || localSave?.error || localSave?.offline))) {
        stop()
        reject(new Error('原稿未同步，未采用试画'))
      } else if (!pending()) {
        stop()
        resolve()
      }
    }
    const off = session.subscribe(check)
    session.onDispose.push(closed)
    signal.addEventListener('abort', abort, { once: true })
    check()
  })
}

// Read-only lookup for a remount during detach grace. Never create a pool,
// attach a listener or reuse a snapshot across an account change in render.
export function warmImageSnapshot(account: string, id: string): ImageSessionSnapshot | null {
  const session = activeSessions.get(JSON.stringify([account, id]))
  if (!session || session.isDisposed || session.accountID !== account || session.documentID !== id) return null
  return session.snapshot()
}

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
