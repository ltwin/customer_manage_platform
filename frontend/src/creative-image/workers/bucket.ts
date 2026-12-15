import { coverageAt, EDGE, type Selection, type SelectPoint, type SelectSize } from '../state/selection.ts'

export type BucketInput = SelectSize & {
  seed: SelectPoint
  channels: 1 | 4
  defaultValue: number
  tolerance: number
  contiguous: boolean
  selection: Selection | null
  tiles: Map<number, Uint8Array>
  // A cell reached from another carries its original seed color and a set
  // of local entry positions. Direct callers may also pass a complete image.
  sample?: Uint8Array
  entries?: number[]
}

const STRIDE = 64
const keyAt = (x: number, y: number) => (y >> 9) * STRIDE + (x >> 9)
type Cell = {
  key: number
  w: number
  h: number
  src: Uint8Array | undefined
  selection: number | Uint8Array
  result: Uint8Array | null
}

// Flood maximal horizontal spans. A row can have multiple disjoint fronts,
// but is scheduled only once. The bitmap costs one bit per document pixel,
// even on a maze where millions of pending JS span objects would exhaust RAM.
function flood(
  width: number,
  height: number,
  entries: readonly number[],
  visit: (x: number, y: number) => boolean,
) {
  const stride = Math.ceil(width / 32)
  const pending = new Uint32Array(stride * height)
  const rows = new Uint16Array(height)
  const first = new Uint16Array(height).fill(stride)
  const last = new Uint16Array(height)
  let count = 0
  function schedule(row: number, left: number, right: number) {
    const start = left >>> 5,
      end = right >>> 5
    if (first[row] === stride) rows[count++] = row
    first[row] = Math.min(first[row]!, start)
    last[row] = Math.max(last[row]!, end)
    const begin = row * stride + start,
      stop = row * stride + end
    const low = -1 << (left & 31),
      high = 0xffffffff >>> (31 - (right & 31))
    if (start === end) {
      pending[begin]! |= low & high
    } else {
      pending[begin]! |= low
      pending.fill(0xffffffff, begin + 1, stop)
      pending[stop]! |= high
    }
  }
  for (const pos of entries) {
    const x = pos % width
    schedule(Math.floor(pos / width), x, x)
  }
  while (count) {
    const row = rows[--count]!
    const start = first[row]!,
      end = last[row]!
    first[row] = stride
    last[row] = 0
    let processed = -1
    for (let w = start; w <= end; w++) {
      const i = row * stride + w
      let word = pending[i]!
      pending[i] = 0
      while (word && processed < w * 32 + 31) {
        const column = w * 32 + 31 - Math.clz32(word & -word)
        word &= word - 1
        if (column <= processed || !visit(column, row)) continue
        let left = column,
          right = column
        while (left > 0 && visit(left - 1, row)) left--
        while (right + 1 < width && visit(right + 1, row)) right++
        if (row > 0) schedule(row - 1, left, right)
        if (row + 1 < height) schedule(row + 1, left, right)
        processed = right
      }
    }
  }
}

/** The source and output use tight edge strides. The selection has a padded 512 grid. */
export function bucketCoverage(input: BucketInput): Map<number, Uint8Array> {
  const { width, height, channels, defaultValue, selection, contiguous, tiles } = input
  const result = new Map<number, Uint8Array>()
  if (
    ![width, height].every((n) => Number.isInteger(n) && n > 0 && n <= 20000) ||
    width * height > 10240 ** 2 ||
    (selection && (selection.width !== width || selection.height !== height))
  ) {
    throw new Error('油漆桶画布尺寸不匹配')
  }
  const sx = Math.floor(input.seed.x),
    sy = Math.floor(input.seed.y)
  if (!(sx >= 0 && sy >= 0 && sx < width && sy < height) || (!input.sample && !coverageAt(selection, sx, sy)))
    return result
  const cells: Cell[] = []
  let loaded = 0
  for (let y = 0; y < height; y += EDGE)
    for (let x = 0; x < width; x += EDGE) {
      const key = keyAt(x, y)
      const w = Math.min(EDGE, width - x),
        h = Math.min(EDGE, height - y)
      const src = tiles.get(key)
      if (src) {
        if (src.length !== w * h * channels) throw new Error('油漆桶分块数据不完整')
        loaded++
      }
      const weight = selection?.tiles.get(key) ?? selection?.background ?? 255
      cells[key] = { key, w, h, src, selection: weight, result: null }
    }
  if (loaded !== tiles.size) throw new Error('油漆桶分块超出画布')
  const tolerance = Math.max(0, Math.min(255, input.tolerance))
  const uniform = (!tiles.size && !input.sample) || tolerance === 255
  if (uniform && !selection?.tiles.size) {
    for (const cell of cells)
      if (cell) {
        result.set(cell.key, new Uint8Array(cell.w * cell.h).fill(selection?.background ?? 255))
      }
    return result
  }

  const seed = cells[keyAt(sx, sy)]!
  const offset = input.sample ? 0 : ((sy & 511) * seed.w + (sx & 511)) * channels
  const sample = input.sample ?? seed.src
  const red = sample?.[offset] ?? (channels === 1 ? defaultValue : 0)
  const green = sample?.[offset + 1] ?? 0
  const blue = sample?.[offset + 2] ?? 0
  const alpha = sample?.[offset + 3] ?? 0
  function visit(x: number, y: number): boolean {
    const cell = cells[keyAt(x, y)]!
    const col = x & 511,
      row = y & 511,
      i = row * cell.w + col
    if (cell.result?.[i]) return false
    const coverage = typeof cell.selection === 'number' ? cell.selection : cell.selection[row * EDGE + col]!
    if (!coverage) return false
    if (!uniform) {
      const src = cell.src
      if (channels === 1) {
        if (Math.abs((src?.[i] ?? defaultValue) - red) > tolerance) return false
      } else {
        const index = i * 4
        const a = src?.[index + 3] ?? 0
        if (Math.abs(a - alpha) > tolerance) return false
        // Preserve hidden RGB in storage. It cannot split a transparent region.
        if (
          (a || alpha) &&
          (Math.abs((src?.[index] ?? 0) - red) > tolerance ||
            Math.abs((src?.[index + 1] ?? 0) - green) > tolerance ||
            Math.abs((src?.[index + 2] ?? 0) - blue) > tolerance)
        )
          return false
      }
    }
    if (!cell.result) {
      cell.result = new Uint8Array(cell.w * cell.h)
      result.set(cell.key, cell.result)
    }
    cell.result[i] = coverage
    return true
  }
  if (contiguous) {
    flood(width, height, input.entries ?? [sy * width + sx], visit)
  } else {
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) visit(x, y)
  }
  return result
}

/** Keep source reads bounded to one cell at a time. Only the 8-bit result
 * and new edges survive a visit. An island in the same cell may be reached
 * via a later path around a hole, so track entry points, not visited cells. */
export async function bucketByTile(
  options: Omit<BucketInput, 'tiles' | 'entries' | 'sample'>,
  read: (region: SelectSize & SelectPoint) => Promise<Uint8Array>,
  scan: (task: BucketInput, signal: AbortSignal) => Promise<Map<number, Uint8Array>>,
  signal: AbortSignal,
) {
  const { width, height, selection, channels, contiguous, tolerance, defaultValue } = options
  const sx = Math.floor(options.seed.x),
    sy = Math.floor(options.seed.y)
  const result = new Map<number, Uint8Array>()
  const pending = new Map<number, Set<number>>()
  const enter = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= width || y >= height || !coverageAt(selection, x, y)) return
    const key = keyAt(x, y)
    const pos = (y & 511) * Math.min(EDGE, width - (x & ~511)) + (x & 511)
    if (result.get(key)?.[pos]) return
    let incoming = pending.get(key)
    if (!incoming) pending.set(key, (incoming = new Set()))
    incoming.add(pos)
  }
  enter(sx, sy)
  if (!pending.size) return result
  if (!contiguous) {
    for (let y = 0; y < height; y += EDGE)
      for (let x = 0; x < width; x += EDGE) {
        const key = keyAt(x, y)
        const weight = selection?.tiles.get(key) ?? selection?.background ?? 255
        if (weight && !pending.has(key)) pending.set(key, new Set())
      }
  }
  let sample: Uint8Array | undefined = tolerance === 255 ? new Uint8Array(channels) : undefined
  for (const [key, incoming] of pending) {
    signal.throwIfAborted()
    pending.delete(key)
    const x = (key % STRIDE) * EDGE,
      y = Math.floor(key / STRIDE) * EDGE
    const w = Math.min(EDGE, width - x),
      h = Math.min(EDGE, height - y)
    const src = tolerance === 255 ? undefined : await read({ x, y, width: w, height: h })
    signal.throwIfAborted()
    if (src && !sample) {
      const offset = ((sy - y) * w + sx - x) * channels
      sample = src.slice(offset, offset + channels)
    }
    const weight = selection?.tiles.get(key) ?? selection?.background ?? 255
    const local: Selection | null =
      weight === 255
        ? null
        : {
            width: w,
            height: h,
            background: 0,
            max: 255,
            outline: '',
            tiles: new Map([[0, weight]]),
          }
    const entries = contiguous ? [...incoming] : undefined
    const first = entries?.[0] ?? 0
    const mask = (
      await scan(
        {
          width: w,
          height: h,
          seed: { x: first % w, y: Math.floor(first / w) },
          channels,
          contiguous,
          selection: local,
          tolerance,
          defaultValue,
          sample,
          entries,
          tiles: src ? new Map([[0, src]]) : new Map(),
        },
        signal,
      )
    ).get(0)
    if (!mask) continue
    const old = result.get(key)
    if (contiguous) {
      // Propagate only newly reached boundary pixels, with no diagonal hops.
      for (let i = 0; i < w; i++) {
        const end = (h - 1) * w + i
        if (mask[i] && !old?.[i]) enter(x + i, y - 1)
        if (mask[end] && !old?.[end]) enter(x + i, y + h)
      }
      for (let i = 0; i < h; i++) {
        const start = i * w,
          end = start + w - 1
        if (mask[start] && !old?.[start]) enter(x - 1, y + i)
        if (mask[end] && !old?.[end]) enter(x + w, y + i)
      }
    }
    if (old) {
      for (let i = 0; i < mask.length; i++) if (old[i]) mask[i] = old[i]!
    }
    result.set(key, mask)
  }
  return result
}
