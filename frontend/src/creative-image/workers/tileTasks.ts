import type { PreparedUploadTile } from '../api.ts'
import type { DecodedTileSlice } from '../state/imageDecode.ts'
import type { TileWorkerPool } from './pool.ts'

// Keep slots full even when one tile is slow. Stop assigning new work after a
// failure, but settle all in-flight jobs before allowing a retry.
export async function runTileTasks<T>(
  items: readonly T[],
  limit: number,
  process: (item: T, index: number) => Promise<void>,
): Promise<void> {
  let cursor = 0
  let failure: { error: unknown } | undefined
  const run = async () => {
    while (!failure && cursor < items.length) {
      const index = cursor++
      try {
        await process(items[index]!, index)
      } catch (error) {
        failure ??= { error }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run))
  if (failure) throw failure.error
}

export async function prepareUploadTiles(
  pool: Pick<TileWorkerPool, 'encodeTile' | 'workerCount'>,
  tiles: readonly DecodedTileSlice[],
  onProgress?: (done: number, total: number) => void,
): Promise<PreparedUploadTile[]> {
  const prepared = new Array<PreparedUploadTile>(tiles.length)
  const pending = new Map<Uint8Array, ReturnType<TileWorkerPool['encodeTile']>>()
  let done = 0
  await runTileTasks(tiles, pool.workerCount, async ({ tx, ty, width, height, pixels }, i) => {
    // Solid fills share pixel buffers. Cache the promise before yielding so
    // concurrent slots share the encoding too. The pool owns the transfer copy.
    let encoding = pending.get(pixels)
    if (!encoding) {
      encoding = pool.encodeTile(pixels, width, height, 'rgba8')
      pending.set(pixels, encoding)
    }
    const { sha256, wire } = await encoding
    prepared[i] = { tx, ty, width, height, format: 'rgba8', sha256, wire }
    onProgress?.(++done, tiles.length)
  })
  return prepared
}
