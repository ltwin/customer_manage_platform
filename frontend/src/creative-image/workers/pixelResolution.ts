import type { components } from '../../api/schema'
import type { PixelFormat } from './protocol.ts'

type Manifest = components['schemas']['CreativeImageManifest']
type Shape = { width: number; height: number; format: PixelFormat }
type Baseline = Shape & { base: Uint8Array; protectedMask?: Uint8Array }
export type PixelDifference = Baseline & { intermediate: Uint8Array }
export type PixelMerge = Baseline & { proposal: Uint8Array; head: Uint8Array; region?: Uint8Array }
export type PixelMergeResult = { pixels: Uint8Array; conflicts: Uint8Array; conflictPixels: number }
export const comparisonBudget = 8 * 1024 * 1024
const maxSlots = 4096
const maxHistory = 5000

function channels(format: PixelFormat) {
  if (format === 'rgba8') return 4
  if (format === 'r8') return 1
  throw new Error('分块通道无效')
}

// Count live source, transferable copies and result, including the R8 masks.
// Check before slicing input buffers, as well as at the Worker boundary.
export function comparisonBytes(input: PixelDifference | PixelMerge) {
  const { width, height, format, base, protectedMask } = input
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1)
    throw new Error('分块尺寸无效')
  const count = width * height
  const size = count * channels(format)
  const merging = 'proposal' in input
  // The worker consumes the transferred review plane as its conflict output.
  const region = merging ? input.region : undefined
  if (region !== undefined && (!(region instanceof Uint8Array) || region.byteLength !== count))
    throw new Error('局部范围尺寸不匹配')
  const total = 2 * ((merging ? 3 : 2) * size + (protectedMask ? count : 0)) + (merging ? size : 0) + (region ? 2 : 1) * count
  if (total > comparisonBudget || width > 512 || height > 512) throw new Error('超出分块比较预算')
  const inputs = merging ? [base, input.proposal, input.head] : [base, input.intermediate]
  if (inputs.some(buf => !(buf instanceof Uint8Array) || buf.byteLength !== size))
    throw new Error('分块尺寸不匹配')
  if (protectedMask !== undefined && (!(protectedMask instanceof Uint8Array) || protectedMask.byteLength !== count))
    throw new Error('保护范围尺寸不匹配')
  return total
}

function equal(a: Uint8Array, b: Uint8Array, i: number, stride: number) {
  return a[i] === b[i] && (stride === 1 ||
    a[i + 1] === b[i + 1] && a[i + 2] === b[i + 2] && a[i + 3] === b[i + 3])
}

// Union the differences from B, even when a subsequent edit restored B.
export function accumulateChanges(input: PixelDifference) {
  comparisonBytes(input)
  const { base, intermediate, protectedMask } = input
  const stride = channels(input.format)
  const out = protectedMask ? new Uint8Array(protectedMask) : new Uint8Array(input.width * input.height)
  for (let pixel = 0; pixel < out.length; pixel++) {
    if (!equal(base, intermediate, pixel * stride, stride)) out[pixel] = 255
  }
  return out
}

// For a reversal B is the recorded after-image and P is the before-image.
// Apply the reviewed coverage exactly once. The endpoints, including the RGB
// of transparent pixels, must be byte-identical to the corresponding face.
export function mixPixelCoverage(output: Uint8Array, proposal: Uint8Array, i: number, stride: number, r: number) {
  if (!r) return
  if (r === 255) {
    for (let c = 0; c < stride; c++) output[i + c] = proposal[i + c]!
  } else if (stride === 1) {
    output[i] = Math.round((output[i]! * (255 - r) + proposal[i]! * r) / 255)
  } else {
    const h = output[i + 3]! * (255 - r), p = proposal[i + 3]! * r
    if (h + p === 0) return
    for (let c = 0; c < 3; c++)
      output[i + c] = Math.round((output[i + c]! * h + proposal[i + c]! * p) / (h + p))
    output[i + 3] = Math.round((h + p) / 255)
  }
}

// Shared by direct stroke groups and JS painting. Apply the outer limit
// once. Painting and erasing back to transparent cannot change hidden RGB.
export function finishPaintTile(before: Uint8Array, painted: Uint8Array, mask: boolean, coverage?: Uint8Array) {
  if (painted === before) return before
  const stride = mask ? 1 : 4
  let pixels = painted
  if (coverage && !coverage.every(c => c === 255)) {
    pixels = before.slice()
    for (let i = 0; i < coverage.length; i++)
      mixPixelCoverage(pixels, painted, i * stride, stride, coverage[i])
  }
  if (!mask) for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i+3] || before[i+3]) continue
    pixels[i] = before[i]
    pixels[i+1] = before[i+1]
    pixels[i+2] = before[i+2]
  }
  return pixels
}

// Conflicts retain H unless an explicit, separately authorized region is supplied.
export function resolvePixels(input: PixelMerge, consumeRegion = false): PixelMergeResult {
  comparisonBytes(input)
  const { base, proposal, head, protectedMask } = input
  const stride = channels(input.format)
  const pixels = new Uint8Array(head)
  const conflicts = consumeRegion && input.region ? input.region : new Uint8Array(input.width * input.height)
  let conflictPixels = 0
  for (let pixel = 0; pixel < conflicts.length; pixel++) {
    const i = pixel * stride
    const r = input.region?.[pixel] ?? 0
    conflicts[pixel] = 0
    if (equal(base, proposal, i, stride) || equal(head, proposal, i, stride)) continue
    if (protectedMask?.[pixel] || !equal(head, base, i, stride)) {
      mixPixelCoverage(pixels, proposal, i, stride, r)
      conflicts[pixel] = 255
      conflictPixels++
      continue
    }
    for (let c = 0; c < stride; c++) pixels[i + c] = proposal[i + c]!
  }
  return { pixels, conflicts, conflictPixels }
}

type ID = string | null
export type PixelFacePlan = {
  // Only explicit null means a known empty face. Missing history is unsafe.
  base: ID
  proposal: ID
  head: ID
  historyComplete: boolean
  intermediate: readonly ID[]
  manifests: ReadonlyMap<string, Manifest>
  format: PixelFormat
  defaultFill: 0 | 255
  // Keys are "tx,ty" in the common grid. Missing keys have no extra protection.
  protectedTiles?: ReadonlyMap<string, Uint8Array | 'all'>
}
export type ResolutionCell = Shape & { tx: number; ty: number; x: number; y: number }
export type PixelFaceIO = {
  pool: {
    resolvePixels(input: PixelMerge, signal?: AbortSignal): Promise<PixelMergeResult>
    accumulateChanges(input: PixelDifference, signal?: AbortSignal): Promise<Uint8Array>
  }
  signal?: AbortSignal
  // Derive these planes one slot at a time. They have different semantics:
  // protection contributes to conflict detection, region only to its resolution.
  protection?(cell: ResolutionCell): Uint8Array | 'all' | undefined
  region?(cell: ResolutionCell): Uint8Array | undefined
  load(id: string, cell: ResolutionCell, signal?: AbortSignal): Promise<Uint8Array>
  // Staging owns conflict storage. It must not publish anything until the
  // entire face and its server-side checks have succeeded.
  stage(cell: ResolutionCell, tile: PixelMergeResult, signal?: AbortSignal): Promise<ID>
}

function cellAt(grid: Manifest, tx: number, ty: number): ResolutionCell {
  const { tile_edge: edge, bounds } = grid
  const width = Math.min(edge, bounds.width - tx * edge), height = Math.min(edge, bounds.height - ty * edge)
  if (!Number.isSafeInteger(tx) || !Number.isSafeInteger(ty) || tx < 0 || ty < 0 || width <= 0 || height <= 0)
    throw new Error('分块坐标超出网格')
  return { tx, ty, x: bounds.x + tx * edge, y: bounds.y + ty * edge, width, height, format: grid.pixel_format }
}

function indexTiles(grid: Manifest, m: Manifest | null) {
  const index = new Map<string, string>()
  if (!m) return index
  const b = m.bounds, g = grid.bounds
  if (m.tiles.length > maxSlots) throw new Error('分块清单超出预算')
  if (grid.tile_edge !== m.tile_edge || grid.pixel_format !== m.pixel_format ||
      b.x !== g.x || b.y !== g.y || b.width !== g.width || b.height !== g.height)
    throw new Error('分块网格已变化，请核对图层位置')
  for (const { tx, ty, tile_id } of m.tiles) {
    cellAt(grid, tx, ty)
    const key = tx + ',' + ty
    if (!tile_id || index.has(key)) throw new Error('历史分块重复或缺失')
    index.set(key, tile_id)
  }
  return index
}

type Difference = { cell: ResolutionCell; base: ID; proposal: ID; head: ID; sources: Set<ID> }

async function compareTile(change: Difference, protection: Uint8Array | 'all' | undefined,
  fill: number, io: PixelFaceIO) {
  const { cell, sources } = change
  const { pool, signal } = io
  const { width, height, format } = cell
  const count = width * height, size = count * channels(format)
  async function load(id: ID) {
    signal?.throwIfAborted()
    if (id === null) return new Uint8Array(size).fill(fill)
    const pixels = await io.load(id, cell, signal)
    signal?.throwIfAborted()
    if (!(pixels instanceof Uint8Array) || pixels.byteLength !== size) throw new Error('历史分块尺寸不匹配')
    return pixels
  }
  let mask = protection === 'all' ? new Uint8Array(count).fill(255) : protection
  const base = await load(change.base)
  const proposal = await load(change.proposal)
  if (protection !== 'all') {
    for (const id of sources) {
      const intermediate = id === change.proposal ? proposal : await load(id)
      mask = await pool.accumulateChanges({ width, height, format, base, intermediate, protectedMask: mask }, signal)
    }
  }
  const head = change.head === change.base ? base : await load(change.head)
  const merged = await pool.resolvePixels({ width, height, format, base, proposal, head, protectedMask: mask, region: io.region?.(cell) }, signal)
  signal?.throwIfAborted()
  const tileID = await io.stage(cell, merged, signal)
  signal?.throwIfAborted()
  if (tileID === null ? merged.pixels.byteLength !== size || merged.pixels.some(value => value !== fill) : !tileID)
    throw new Error('合并分块未暂存')
  return { tileID, conflicts: merged.conflictPixels }
}

export async function resolvePixelFace(plan: PixelFacePlan, io: PixelFaceIO) {
  io.signal?.throwIfAborted()
  const { format, defaultFill, protectedTiles } = plan
  if (!plan.historyComplete || !Array.isArray(plan.intermediate)) throw new Error('历史记录不完整')
  if (plan.intermediate.length > maxHistory) throw new Error('历史记录超出比较预算')
  channels(format)
  if (defaultFill !== 0 && !(format === 'r8' && defaultFill === 255)) throw new Error('分块默认值无效')
  function lookup(id: ID) {
    if (id === null) return null
    const m = plan.manifests.get(id)
    if (!id || !m) throw new Error('缺少历史分块清单')
    return m
  }
  const current = lookup(plan.head)
  const skip = plan.proposal === plan.base || plan.proposal === plan.head
  const old = skip ? null : lookup(plan.base), next = skip ? null : lookup(plan.proposal)
  const grid = current ?? old ?? next
  if (!grid) return { manifest: null, comparedTiles: 0, conflictPixels: 0 }
  const { bounds, tile_edge } = grid
  if (grid.pixel_format !== format || ![256,512].includes(tile_edge) ||
      ![bounds.x,bounds.y,bounds.width,bounds.height].every(Number.isSafeInteger) ||
      Math.abs(bounds.x) > 100000 || Math.abs(bounds.y) > 100000 ||
      bounds.width <= 0 || bounds.height <= 0 || bounds.width > 20000 || bounds.height > 20000 ||
      bounds.width * bounds.height > 10240 ** 2)
    throw new Error('无效的分块网格')

  const head = indexTiles(grid, current)
  if (skip) return { manifest: current, comparedTiles: 0, conflictPixels: 0 }
  const base = old === current ? head : indexTiles(grid, old), proposal = indexTiles(grid, next)
  // Reject a malformed protection key before the first staged tile. Silently
  // ignoring it could turn a conflicting pixel into an automatic overwrite.
  if (protectedTiles && io.protection) throw new Error('保护范围来源重复')
  if (protectedTiles) for (const [key, mask] of protectedTiles) {
    if (!/^(0|[1-9]\d*),(0|[1-9]\d*)$/.test(key)) throw new Error('保护范围坐标无效')
    const [tx, ty] = key.split(',').map(Number)
    const cell = cellAt(grid, tx!, ty!)
    if (mask !== 'all' && (!(mask instanceof Uint8Array) || mask.length !== cell.width * cell.height))
      throw new Error('保护范围尺寸不匹配')
  }
  const changes = new Map<string, Difference>()
  for (const key of new Set([...base.keys(), ...proposal.keys()])) {
    const b = base.get(key) ?? null, p = proposal.get(key) ?? null, h = head.get(key) ?? null
    if (p === b || p === h) continue
    const [tx, ty] = key.split(',').map(Number)
    const cell = cellAt(grid, tx!, ty!)
    changes.set(key, { cell, base: b, proposal: p, head: h, sources: new Set() })
  }
  // Keep only the IDs of distinct intervening writes at candidate coordinates.
  // Intermediate roots are metadata, no decoded tile survives the next cell.
  let refs = 0
  for (const root of new Set<ID>(plan.intermediate)) {
    if (root === plan.base || root === plan.head) continue
    const snapshot = indexTiles(grid, lookup(root))
    for (const [key, change] of changes) {
      const id = snapshot.get(key) ?? null
      if (id !== change.base && id !== change.head) {
        if (++refs > 8 * maxSlots) throw new Error('历史分块超出比较预算')
        change.sources.add(id)
      }
    }
  }

  let comparedTiles = 0, conflictPixels = 0
  const ordered = [...changes].sort(([, a], [, b]) => a.cell.ty - b.cell.ty || a.cell.tx - b.cell.tx)
  for (const [key, change] of ordered) {
    io.signal?.throwIfAborted()
    const protection = protectedTiles?.get(key) ?? io.protection?.(change.cell)
    let id = change.proposal
    if (change.head !== change.base || change.sources.size || protection === 'all' || protection?.some(Boolean)) {
      const result = await compareTile(change, protection, defaultFill, io)
      comparedTiles++
      conflictPixels += result.conflicts
      id = result.tileID
    }
    if (id === null) head.delete(key)
    else head.set(key, id)
  }
  if (head.size > maxSlots) throw new Error('合并清单超出预算')
  // An explicit empty manifest carries bounds. Only drop it when the side
  // whose default pixels won really used an implicit, unbounded empty face.
  if (!head.size && (plan.proposal === null && (!conflictPixels || io.region) || plan.head === null))
    return { manifest: null, conflictPixels, comparedTiles }
  const tiles = Array.from(head, ([key, tile_id]) => {
    const [tx, ty] = key.split(',').map(Number)
    return { tx: tx!, ty: ty!, tile_id }
  }).sort((a,b) => a.ty - b.ty || a.tx - b.tx)
  const manifest: Manifest = { tile_edge, pixel_format: format, bounds: { ...bounds }, tiles }
  return { manifest, conflictPixels, comparedTiles }
}
