import type { OpfsCleanKey, OpfsDirtyEntry, OpfsDirtyKey } from './protocol.ts'

// OPFS storage for dirty tiles (isolated per account/document/tabSession/operation/tileKey)
// and clean tiles (isolated per account/tileID). Every sync access handle is opened and
// closed strictly within a single call so two tabs never contend on exclusive file locks.

type SyncAccessHandle = {
  getSize(): number
  read(buffer: ArrayBufferView, options?: { at?: number }): number
  write(buffer: ArrayBufferView, options?: { at?: number }): number
  truncate(newSize: number): void
  flush(): void
  close(): void
}

type SyncCapableFileHandle = FileSystemFileHandle & {
  createSyncAccessHandle?: () => Promise<SyncAccessHandle>
}

export type OpfsBackend = {
  putDirty(key: OpfsDirtyKey, wire: Uint8Array): Promise<void>
  getDirty(key: OpfsDirtyKey): Promise<Uint8Array | null>
  deleteOperation(accountID: string, documentID: string, tabSessionID: string, operationID: string): Promise<void>
  listDirty(accountID: string, documentID: string, tabSessionID?: string): Promise<OpfsDirtyEntry[]>
  putClean(key: OpfsCleanKey, wire: Uint8Array): Promise<void>
  getClean(key: OpfsCleanKey): Promise<Uint8Array | null>
  clearAccountClean(accountID: string): Promise<void>
}

export function sanitizeSegment(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9._-]/g, '_')
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    throw new Error(`Invalid OPFS path segment: ${raw}`)
  }
  return cleaned
}

export function dirtyOpfsPath(key: OpfsDirtyKey): readonly string[] {
  return [
    'creative-image',
    'dirty',
    sanitizeSegment(key.accountID),
    sanitizeSegment(key.documentID),
    sanitizeSegment(key.tabSessionID),
    sanitizeSegment(key.operationID),
    `${sanitizeSegment(key.tileKey)}.lti1`,
  ]
}

export function cleanOpfsPath(key: OpfsCleanKey): readonly string[] {
  return [
    'creative-image',
    'clean',
    sanitizeSegment(key.accountID),
    `${sanitizeSegment(key.tileID)}.lti1`,
  ]
}

async function getDir(
  root: FileSystemDirectoryHandle,
  segments: readonly string[],
  create: boolean,
): Promise<FileSystemDirectoryHandle | null> {
  let cur = root
  for (const seg of segments) {
    try {
      cur = await cur.getDirectoryHandle(seg, { create })
    } catch {
      return null
    }
  }
  return cur
}

async function writeFileBytes(handle: SyncCapableFileHandle, data: Uint8Array): Promise<void> {
  if (typeof handle.createSyncAccessHandle === 'function') {
    const sync = await handle.createSyncAccessHandle()
    try {
      sync.truncate(0)
      sync.write(data, { at: 0 })
      sync.flush()
    } finally {
      sync.close()
    }
    return
  }
  const writable = await handle.createWritable()
  try {
    const copy = new Uint8Array(data.byteLength)
    copy.set(data)
    await writable.write(copy)
  } finally {
    await writable.close()
  }
}

async function readFileBytes(handle: SyncCapableFileHandle): Promise<Uint8Array> {
  if (typeof handle.createSyncAccessHandle === 'function') {
    const sync = await handle.createSyncAccessHandle()
    try {
      const size = sync.getSize()
      const out = new Uint8Array(size)
      if (size > 0) sync.read(out, { at: 0 })
      return out
    } finally {
      sync.close()
    }
  }
  const file = await handle.getFile()
  return new Uint8Array(await file.arrayBuffer())
}

async function iterDirEntries(
  dir: FileSystemDirectoryHandle,
): Promise<[string, FileSystemHandle][]> {
  const entries: [string, FileSystemHandle][] = []
  const iterable = dir as unknown as {
    entries?: () => AsyncIterableIterator<[string, FileSystemHandle]>
  }
  if (typeof iterable.entries !== 'function') return entries
  for await (const entry of iterable.entries()) {
    entries.push(entry)
  }
  return entries
}

export function createNativeOpfsBackend(): OpfsBackend | null {
  const storage = (globalThis as { navigator?: { storage?: StorageManager } }).navigator?.storage
  if (!storage || typeof storage.getDirectory !== 'function') return null

  const rootPromise = () => storage.getDirectory()

  return {
    async putDirty(key, wire) {
      const root = await rootPromise()
      const path = dirtyOpfsPath(key)
      const dir = await getDir(root, path.slice(0, -1), true)
      if (!dir) return
      const file = (await dir.getFileHandle(path.at(-1)!, { create: true })) as SyncCapableFileHandle
      await writeFileBytes(file, wire)
    },

    async getDirty(key) {
      const root = await rootPromise()
      const path = dirtyOpfsPath(key)
      const dir = await getDir(root, path.slice(0, -1), false)
      if (!dir) return null
      try {
        const file = (await dir.getFileHandle(path.at(-1)!)) as SyncCapableFileHandle
        return await readFileBytes(file)
      } catch {
        return null
      }
    },

    async deleteOperation(accountID, documentID, tabSessionID, operationID) {
      const root = await rootPromise()
      const tabDir = await getDir(
        root,
        ['creative-image', 'dirty', sanitizeSegment(accountID), sanitizeSegment(documentID), sanitizeSegment(tabSessionID)],
        false,
      )
      if (!tabDir) return
      try {
        await tabDir.removeEntry(sanitizeSegment(operationID), { recursive: true })
      } catch {
        // Already removed.
      }
    },

    async listDirty(accountID, documentID, tabSessionID) {
      const root = await rootPromise()
      const docDir = await getDir(
        root,
        ['creative-image', 'dirty', sanitizeSegment(accountID), sanitizeSegment(documentID)],
        false,
      )
      if (!docDir) return []
      const entries: OpfsDirtyEntry[] = []
      const tabDirs = tabSessionID
        ? (() => {
            const safe = sanitizeSegment(tabSessionID)
            return [[safe, null] as const]
          })()
        : (await iterDirEntries(docDir)).filter(([, h]) => h.kind === 'directory')

      for (const [tabName, maybeHandle] of tabDirs) {
        let tabDir: FileSystemDirectoryHandle | null = maybeHandle as FileSystemDirectoryHandle | null
        if (!tabDir) {
          tabDir = await getDir(docDir, [tabName], false)
        }
        if (!tabDir) continue
        for (const [opName, opHandle] of await iterDirEntries(tabDir)) {
          if (opHandle.kind !== 'directory') continue
          for (const [fileName, fileHandle] of await iterDirEntries(opHandle as FileSystemDirectoryHandle)) {
            if (fileHandle.kind !== 'file' || !fileName.endsWith('.lti1')) continue
            try {
              const wire = await readFileBytes(fileHandle as SyncCapableFileHandle)
              entries.push({
                tabSessionID: tabName,
                operationID: opName,
                tileKey: fileName.slice(0, -5),
                wire,
              })
            } catch {
              // Skip unreadable/concurrently deleted tile.
            }
          }
        }
      }
      return entries
    },

    async putClean(key, wire) {
      const root = await rootPromise()
      const path = cleanOpfsPath(key)
      const dir = await getDir(root, path.slice(0, -1), true)
      if (!dir) return
      const file = (await dir.getFileHandle(path.at(-1)!, { create: true })) as SyncCapableFileHandle
      await writeFileBytes(file, wire)
    },

    async getClean(key) {
      const root = await rootPromise()
      const path = cleanOpfsPath(key)
      const dir = await getDir(root, path.slice(0, -1), false)
      if (!dir) return null
      try {
        const file = (await dir.getFileHandle(path.at(-1)!)) as SyncCapableFileHandle
        return await readFileBytes(file)
      } catch {
        return null
      }
    },

    async clearAccountClean(accountID) {
      const root = await rootPromise()
      const cleanDir = await getDir(root, ['creative-image', 'clean'], false)
      if (!cleanDir) return
      try {
        await cleanDir.removeEntry(sanitizeSegment(accountID), { recursive: true })
      } catch {
        // Nothing to clear.
      }
    },
  }
}

/** Deterministic in-memory OPFS backend for Node unit tests and environments without OPFS. */
export function createMemoryOpfsBackend(): OpfsBackend {
  const dirty = new Map<string, Uint8Array>()
  const clean = new Map<string, Uint8Array>()

  const dirtyKeyStr = (k: OpfsDirtyKey) => dirtyOpfsPath(k).join('/')
  const cleanKeyStr = (k: OpfsCleanKey) => cleanOpfsPath(k).join('/')

  return {
    async putDirty(key, wire) {
      dirty.set(dirtyKeyStr(key), wire.slice())
    },
    async getDirty(key) {
      return dirty.get(dirtyKeyStr(key))?.slice() ?? null
    },
    async deleteOperation(accountID, documentID, tabSessionID, operationID) {
      const prefix = [
        'creative-image',
        'dirty',
        sanitizeSegment(accountID),
        sanitizeSegment(documentID),
        sanitizeSegment(tabSessionID),
        sanitizeSegment(operationID),
      ].join('/') + '/'
      for (const k of dirty.keys()) {
        if (k.startsWith(prefix)) dirty.delete(k)
      }
    },
    async listDirty(accountID, documentID, tabSessionID) {
      const prefix = tabSessionID
        ? [
            'creative-image',
            'dirty',
            sanitizeSegment(accountID),
            sanitizeSegment(documentID),
            sanitizeSegment(tabSessionID),
          ].join('/') + '/'
        : [
            'creative-image',
            'dirty',
            sanitizeSegment(accountID),
            sanitizeSegment(documentID),
          ].join('/') + '/'
      const entries: OpfsDirtyEntry[] = []
      for (const [k, wire] of dirty.entries()) {
        if (!k.startsWith(prefix)) continue
        const parts = k.split('/')
        const tab = parts[4]!
        const op = parts[5]!
        const file = parts[6]!
        entries.push({
          tabSessionID: tab,
          operationID: op,
          tileKey: file.endsWith('.lti1') ? file.slice(0, -5) : file,
          wire: wire.slice(),
        })
      }
      return entries
    },
    async putClean(key, wire) {
      clean.set(cleanKeyStr(key), wire.slice())
    },
    async getClean(key) {
      return clean.get(cleanKeyStr(key))?.slice() ?? null
    },
    async clearAccountClean(accountID) {
      const prefix = ['creative-image', 'clean', sanitizeSegment(accountID)].join('/') + '/'
      for (const k of clean.keys()) {
        if (k.startsWith(prefix)) clean.delete(k)
      }
    },
  }
}
