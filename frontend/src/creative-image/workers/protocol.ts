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
}

export type TileWorkerRequest =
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
      url: string
      expectedWidth?: number
      expectedHeight?: number
      expectedFormat?: PixelFormat
      cleanCache?: OpfsCleanKey
    }
  | {
      id: number
      op: 'putOpfsDirty'
      key: OpfsDirtyKey
      wire: Uint8Array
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
}

export type TileWorkerResponse =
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
      op: 'putOpfsDirty' | 'deleteOpfsOperation' | 'clearAccountCleanCache'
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
