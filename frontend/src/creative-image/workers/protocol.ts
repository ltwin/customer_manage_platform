import type { PixelDifference, PixelMerge, PixelMergeResult } from './pixelResolution.ts'
import type { BucketInput } from './bucket.ts'
import type { Selection, SelectionCommand, SelectSize } from '../state/selection.ts'

export const LTI1_MAGIC = [0x4c, 0x54, 0x49, 0x31] as const
export const LTI1_VERSION = 1
export const LTI1_HEADER_SIZE = 24
export const LTI1_MAX_BYTES = 2 * 1024 * 1024
export const LTI1_MAX_COMPRESSED_BYTES = LTI1_MAX_BYTES - LTI1_HEADER_SIZE
export const TILE_EDGE_DEFAULT = 512
export const EXPORT_MAX_BYTES = 320 * 1024 * 1024

export type PixelFormat = 'rgba8' | 'r8'
export type ExportFormat = 'png' | 'jpeg' | 'webp'

export type OpfsDirtyKey = {
  accountID: string
  documentID: string
  tabSessionID: string
  operationID: string
  tileKey: string
}

export type OpfsCleanKey = {
  accountID: string
  tileID: string
  /** Only fitted viewport reads may use a reduced copy. */
  mip?: number
}

export type OpfsDirtyOpMeta = {
  layerID: string
  layerName: string
  label: string
  bounds: { x: number; y: number; width: number; height: number }
  offsetX: number
  offsetY: number
  format: PixelFormat
  tileEdge: number
  manifestRootID?: string
  /** Frozen command idempotency key shared across original submit and interrupted recovery replay. */
  commandID?: string
  /** Frozen RFC3339 client_created_at shared across original submit and recovery replay (included in Go creativeops request hash). */
  clientCreatedAt?: string
  /** Frozen expected unit revisions captured when the pixel edit began (never recomputed on reload). */
  expected?: Record<string, string>
  /** Exact list of expected tile keys that must all exist in OPFS for recovery to be eligible. */
  expectedTileKeys?: string[]
  /** Explicit completeness flag committed strictly AFTER all dirty tiles have been flushed. */
  complete?: boolean
}

export type TileWorkerRequest =
  | { id: number; op: 'resolvePixels'; input: PixelMerge }
  | { id: number; op: 'accumulateChanges'; input: PixelDifference }
  | { id: number; op: 'cancelFetch' }
  | {
      id: number
      op: 'cacheViewportMip'
      key: OpfsCleanKey & { mip: number }
      pixels: Uint8Array
      width: number
      height: number
      format: PixelFormat
    }
  | { id: number; op: 'bucket'; input: BucketInput }
  | {id:number; op:'select'; old:Selection|null; size:SelectSize; command:SelectionCommand}
  | { id: number; op: 'compressTile'; pixels: Uint8Array; width: number; height: number; format?: PixelFormat }
  | {
      id: number
      op: 'encodeTile'
      pixels: Uint8Array
      width: number
      height: number
      format: PixelFormat
      opfs?: OpfsDirtyKey
    }
  | {
      id: number
      op: 'decodeTile'
      wire: Uint8Array
      expectedWidth?: number
      expectedHeight?: number
      expectedFormat?: PixelFormat
      cleanCache?: OpfsCleanKey
    }
  | {
      id: number
      op: 'fetchAndDecodeTile'
      url: string | null
      expectedWidth?: number
      expectedHeight?: number
      expectedFormat?: PixelFormat
      cleanCache?: OpfsCleanKey
      downsampleMip?: number
    }
  | {
      id: number
      op: 'putOpfsDirty'
      key: OpfsDirtyKey
      wire: Uint8Array
    }
  | {
      id: number
      op: 'putOpfsOpMeta'
      accountID: string
      documentID: string
      tabSessionID: string
      operationID: string
      meta: OpfsDirtyOpMeta
    }
  | {
      id: number
      op: 'getOpfsDirty'
      key: OpfsDirtyKey
    }
  | {
      id: number
      op: 'deleteOpfsOperation'
      accountID: string
      documentID: string
      tabSessionID: string
      operationID: string
    }
  | {
      id: number
      op: 'listOpfsDirty'
      accountID: string
      documentID: string
      tabSessionID?: string
    }
  | {
      id: number
      op: 'clearAccountCleanCache'
      accountID: string
    }

export type OpfsDirtyEntry = {
  tabSessionID: string
  operationID: string
  tileKey: string
  wire: Uint8Array
  meta?: OpfsDirtyOpMeta
}

export type TileWorkerResponse =
  | { id: number; ok: true; op: 'resolvePixels'; result: PixelMergeResult }
  | { id: number; ok: true; op: 'accumulateChanges'; result: Uint8Array }
  | { id: number; ok: true; op: 'bucket'; result: Map<number, Uint8Array> }
  | {id:number; ok:true; op:'select'; result:Selection}
  | { id: number; ok: true; op: 'compressTile'; wire: Uint8Array }
  | {
      id: number
      ok: true
      op: 'encodeTile'
      wire: Uint8Array
      sha256: string
      declaredSize: number
    }
  | {
      id: number
      ok: true
      op: 'decodeTile' | 'fetchAndDecodeTile'
      pixels: Uint8Array
      width: number
      height: number
      format: PixelFormat
      sha256: string
      fromCleanCache: boolean
    }
  | {
      id: number
      ok: true
      op: 'cacheViewportMip' | 'putOpfsDirty' | 'putOpfsOpMeta' | 'deleteOpfsOperation' | 'clearAccountCleanCache'
    }
  | {
      id: number
      ok: true
      op: 'getOpfsDirty'
      wire: Uint8Array | null
    }
  | {
      id: number
      ok: true
      op: 'listOpfsDirty'
      entries: OpfsDirtyEntry[]
    }
  | {
      id: number
      ok: false
      error: string
      code?: string
    }

export type ExportWorkerRequest =
  | {
      command: 'start'
      width: number
      height: number
      format: ExportFormat
      quality: number
      matteColor?: string
      maxBytes: number
      forceNoSimd?: boolean
      simulateWorkerFailure?: 'oom' | 'encode_failed'
    }
  | {
      command: 'strip'
      y: number
      rows: number
      rgba: Uint8Array
    }
  | {
      command: 'finish'
    }

export type ExportErrorCode = 'size_limit' | 'oom' | 'encode_failed' | 'magic_mismatch'

export type ExportWorkerResponse =
  | { ready: true }
  | { stored: true }
  | {
      done: true
      bytes: Uint8Array
      mime: 'image/png' | 'image/jpeg' | 'image/webp'
      extension: 'png' | 'jpg' | 'webp'
      usedSimd?: boolean
    }
  | {
      error: string
      code: ExportErrorCode
    }
