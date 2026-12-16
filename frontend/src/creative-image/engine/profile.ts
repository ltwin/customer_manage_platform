export type PerformanceTier = 'low' | 'standard' | 'high'
export type PerformanceModePreference = 'auto' | 'low' | 'high'

export const PERF_MODE_STORAGE_KEY = 'creative-image-perf-mode:v1'

export const BASELINE_LIMITS = {
  maxTextureDimension2D: 8192,
  maxSampledTexturesPerShaderStage: 16,
  maxBufferSize: 256 * 1024 * 1024,
  maxStorageBufferBindingSize: 128 * 1024 * 1024,
} as const

export type HardwareProbe = {
  maxTextureDimension2D: number
  maxSampledTexturesPerShaderStage: number
  maxBufferSize: number
  hardwareConcurrency: number
  deviceMemoryGiB: number | null
  vendor: string
  architecture: string
  description: string
  isFallbackAdapter: boolean
}

export type TierBudget = {
  tier: PerformanceTier
  label: string
  maxPoolBytes: number
  workerCount: number
  prefetchRings: number
  maxPyramidMip: number
}

const MiB = 1024 * 1024

export const TIER_BUDGET_BOUNDS = {
  low: { minBytes: 192 * MiB, maxBytes: 192 * MiB, minWorkers: 1, maxWorkers: 2, prefetchRings: 0 },
  standard: { minBytes: 256 * MiB, maxBytes: 384 * MiB, minWorkers: 2, maxWorkers: 4, prefetchRings: 1 },
  high: { minBytes: 768 * MiB, maxBytes: 1536 * MiB, minWorkers: 4, maxWorkers: 8, prefetchRings: 2 },
} as const

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v))
}

export function classifyHardwareTier(probe: HardwareProbe): PerformanceTier {
  if (probe.isFallbackAdapter) return 'low'
  if (/swiftshader|llvmpipe|software|basic render/i.test(`${probe.vendor} ${probe.description}`)) {
    return 'low'
  }
  const hasHighTexture = probe.maxTextureDimension2D >= 16384 && probe.maxSampledTexturesPerShaderStage >= 16
  const hasHighCpu = probe.hardwareConcurrency >= 8
  const hasHighMem = probe.deviceMemoryGiB === null || probe.deviceMemoryGiB >= 8
  if (hasHighTexture && hasHighCpu && hasHighMem && probe.maxBufferSize >= 512 * MiB) {
    return 'high'
  }
  if (probe.hardwareConcurrency >= 4 && (probe.deviceMemoryGiB === null || probe.deviceMemoryGiB >= 4)) {
    return 'standard'
  }
  return 'low'
}

export function resolveEffectiveTier(
  autoTier: PerformanceTier,
  preference: PerformanceModePreference,
  stepDowns = 0,
): PerformanceTier {
  const order: readonly PerformanceTier[] = ['low', 'standard', 'high']
  const baseTier: PerformanceTier = preference === 'auto' ? autoTier : preference
  const idx = order.indexOf(baseTier)
  return order[Math.max(0, idx - Math.max(0, stepDowns))]!
}

export function budgetForTier(tier: PerformanceTier, probe: HardwareProbe): TierBudget {
  const hw = Math.max(1, Math.floor(probe.hardwareConcurrency || 4))
  if (tier === 'low') {
    return {
      tier: 'low',
      label: '省内存（192 MiB）',
      maxPoolBytes: 192 * MiB,
      workerCount: clamp(Math.floor(hw / 4) || 1, 1, 2),
      prefetchRings: 0,
      maxPyramidMip: 3,
    }
  }
  if (tier === 'standard') {
    const targetBytes = probe.deviceMemoryGiB !== null && probe.deviceMemoryGiB < 8 ? 256 * MiB : 320 * MiB
    return {
      tier: 'standard',
      label: `标准（${Math.round(targetBytes / MiB)} MiB）`,
      maxPoolBytes: clamp(targetBytes, 256 * MiB, 384 * MiB),
      workerCount: clamp(Math.floor(hw / 2), 2, 4),
      prefetchRings: 1,
      maxPyramidMip: 3,
    }
  }
  const memCap = probe.deviceMemoryGiB !== null ? Math.floor(probe.deviceMemoryGiB * 96 * MiB) : 1024 * MiB
  const targetBytes = clamp(memCap, 768 * MiB, 1536 * MiB)
  return {
    tier: 'high',
    label: `高性能（${targetBytes >= 1024 * MiB ? `${(targetBytes / (1024 * MiB)).toFixed(1)} GiB` : `${Math.round(targetBytes / MiB)} MiB`}）`,
    maxPoolBytes: targetBytes,
    workerCount: clamp(hw >= 10 ? 8 : Math.min(8, Math.max(4, Math.floor(hw * 0.75))), 4, 8),
    prefetchRings: 2,
    maxPyramidMip: 3,
  }
}

/**
 * Computes adaptive requiredLimits for adapter.requestDevice: stays 100%
 * compatible with WebGPU default baseline (8192 / 16 / 256 MiB) while requesting
 * higher supported limits on desktop GPUs (up to 16384 / 48 / 512 MiB).
 */
export function buildRequiredLimits(adapterLimits: Partial<GPUSupportedLimits>): Record<string, number> {
  const dim = Math.min(
    16384,
    Math.max(BASELINE_LIMITS.maxTextureDimension2D, adapterLimits.maxTextureDimension2D ?? BASELINE_LIMITS.maxTextureDimension2D),
  )
  const sampled = Math.min(
    48,
    Math.max(BASELINE_LIMITS.maxSampledTexturesPerShaderStage, adapterLimits.maxSampledTexturesPerShaderStage ?? BASELINE_LIMITS.maxSampledTexturesPerShaderStage),
  )
  const buf = Math.min(
    512 * MiB,
    Math.max(BASELINE_LIMITS.maxBufferSize, adapterLimits.maxBufferSize ?? BASELINE_LIMITS.maxBufferSize),
  )
  const limits: Record<string, number> = {}
  if (adapterLimits.maxTextureDimension2D !== undefined && dim > BASELINE_LIMITS.maxTextureDimension2D) {
    limits.maxTextureDimension2D = Math.min(dim, adapterLimits.maxTextureDimension2D)
  }
  if (adapterLimits.maxSampledTexturesPerShaderStage !== undefined && sampled > BASELINE_LIMITS.maxSampledTexturesPerShaderStage) {
    limits.maxSampledTexturesPerShaderStage = Math.min(sampled, adapterLimits.maxSampledTexturesPerShaderStage)
  }
  if (adapterLimits.maxBufferSize !== undefined && buf > BASELINE_LIMITS.maxBufferSize) {
    limits.maxBufferSize = Math.min(buf, adapterLimits.maxBufferSize)
  }
  return limits
}

export function probeHardwareFromAdapter(adapter: GPUAdapter): HardwareProbe {
  const nav = (globalThis as { navigator?: { hardwareConcurrency?: number; deviceMemory?: number } }).navigator
  const info = (adapter as GPUAdapter & { info?: GPUAdapterInfo; isFallbackAdapter?: boolean }).info
  return {
    maxTextureDimension2D: adapter.limits.maxTextureDimension2D,
    maxSampledTexturesPerShaderStage: adapter.limits.maxSampledTexturesPerShaderStage,
    maxBufferSize: adapter.limits.maxBufferSize,
    hardwareConcurrency: nav?.hardwareConcurrency ?? 4,
    deviceMemoryGiB: typeof nav?.deviceMemory === 'number' ? nav.deviceMemory : null,
    vendor: info?.vendor ?? '',
    architecture: info?.architecture ?? '',
    description: info?.description ?? '',
    isFallbackAdapter: Boolean((adapter as GPUAdapter & { isFallbackAdapter?: boolean }).isFallbackAdapter),
  }
}

export function readPerformanceMode(storage?: Pick<Storage, 'getItem'>): PerformanceModePreference {
  try {
    const raw = storage?.getItem(PERF_MODE_STORAGE_KEY)
    if (raw === 'auto' || raw === 'low' || raw === 'high') return raw
  } catch {
    // Storage may be blocked.
  }
  return 'auto'
}

export function writePerformanceMode(
  storage: Pick<Storage, 'setItem'> | undefined,
  mode: PerformanceModePreference,
): void {
  try {
    storage?.setItem(PERF_MODE_STORAGE_KEY, mode)
  } catch {
    // Ignore storage quota/security errors.
  }
}

export type GpuPoolCategory = 'tiles' | 'mips' | 'belowCache' | 'scratch' | 'buffers'

export type PoolEntry = {
  key: string
  category: GpuPoolCategory
  bytes: number
  pinned: boolean
  lastTouch: number
  dispose: () => void
}

/**
 * Hard-capped GPU memory pool accounting for true allocated bytes across all
 * categories (tile textures + mip levels + belowCache + isolated-group scratch
 * + staging buffers). Evicts unpinned LRU entries before exceeding maxBytes.
 */
export class GpuPoolTracker {
  private maxBytes: number
  private readonly entries = new Map<string, PoolEntry>()
  private readonly byCategory: Record<GpuPoolCategory, number> = {
    tiles: 0,
    mips: 0,
    belowCache: 0,
    scratch: 0,
    buffers: 0,
  }
  private total = 0
  private peak = 0
  private clock = 0

  constructor(maxBytes: number) {
    this.maxBytes = Math.max(16 * MiB, maxBytes)
  }

  get limitBytes(): number {
    return this.maxBytes
  }

  get totalBytes(): number {
    return this.total
  }

  get peakBytes(): number {
    return this.peak
  }

  get pinnedBytes(): number {
    let sum = 0
    for (const entry of this.entries.values()) {
      if (entry.pinned) sum += entry.bytes
    }
    return sum
  }

  resetPeak(): void {
    this.peak = this.total
  }

  get entryCount(): number {
    return this.entries.size
  }

  breakdown(): Record<GpuPoolCategory, number> {
    return { ...this.byCategory }
  }

  setLimitBytes(nextMaxBytes: number): number {
    this.maxBytes = Math.max(16 * MiB, nextMaxBytes)
    return this.evictToFit(0)
  }

  touch(key: string): void {
    const e = this.entries.get(key)
    if (e) e.lastTouch = ++this.clock
  }

  setPinned(key: string, pinned: boolean): void {
    const e = this.entries.get(key)
    if (e) e.pinned = pinned
  }

  /**
   * Registers an allocation and evicts unpinned LRU entries first so that
   * totalBytes stays within limitBytes whenever unpinned space is available.
   */
  allocate(entry: Omit<PoolEntry, 'lastTouch'>): boolean {
    if (this.entries.has(entry.key)) {
      this.release(entry.key)
    }
    this.evictToFit(entry.bytes)
    if (this.total + entry.bytes > this.maxBytes) {
      return false
    }
    const full: PoolEntry = { ...entry, lastTouch: ++this.clock }
    this.entries.set(entry.key, full)
    this.byCategory[entry.category] += entry.bytes
    this.total += entry.bytes
    if (this.total > this.peak) this.peak = this.total
    return true
  }

  /**
   * Transfers an already-allocated GPU resource from one pool key/category to
   * another without destroying it (e.g. promoting scratch -> mips/belowCache).
   */
  reclassify(
    fromKey: string,
    toKey: string,
    toCategory: GpuPoolCategory,
    pinned: boolean,
    dispose: () => void,
  ): boolean {
    const existing = this.entries.get(fromKey)
    if (!existing) return false
    if (toKey !== fromKey && this.entries.has(toKey)) {
      this.release(toKey)
    }
    this.entries.delete(fromKey)
    this.byCategory[existing.category] -= existing.bytes
    const next: PoolEntry = {
      key: toKey,
      category: toCategory,
      bytes: existing.bytes,
      pinned,
      lastTouch: ++this.clock,
      dispose,
    }
    this.entries.set(toKey, next)
    this.byCategory[toCategory] += next.bytes
    return true
  }

  /** Detaches an entry from tracking without calling dispose() (caller takes ownership). */
  detach(key: string): PoolEntry | null {
    const e = this.entries.get(key)
    if (!e) return null
    this.entries.delete(key)
    this.byCategory[e.category] -= e.bytes
    this.total -= e.bytes
    return e
  }

  release(key: string): boolean {
    const e = this.entries.get(key)
    if (!e) return false
    this.entries.delete(key)
    this.byCategory[e.category] -= e.bytes
    this.total -= e.bytes
    e.dispose()
    return true
  }

  evictCategory(category: GpuPoolCategory, predicate?: (key: string) => boolean): number {
    let evicted = 0
    for (const [key, e] of [...this.entries.entries()]) {
      if (e.category !== category) continue
      if (predicate && !predicate(key)) continue
      if (this.release(key)) evicted++
    }
    return evicted
  }

  clear(): void {
    for (const e of this.entries.values()) {
      e.dispose()
    }
    this.entries.clear()
    this.byCategory.tiles = 0
    this.byCategory.mips = 0
    this.byCategory.belowCache = 0
    this.byCategory.scratch = 0
    this.byCategory.buffers = 0
    this.total = 0
  }

  evictToFit(incomingBytes: number): number {
    if (this.total + incomingBytes <= this.maxBytes) return 0
    const candidates = [...this.entries.values()]
      .filter((e) => !e.pinned)
      .sort((a, b) => a.lastTouch - b.lastTouch)
    let count = 0
    for (const c of candidates) {
      if (this.total + incomingBytes <= this.maxBytes) break
      if (this.release(c.key)) count++
    }
    return count
  }
}

/**
 * Monitors consecutive slow interactive frames (> 24 ms) and triggers automatic
 * tier step-down when sustained frame drops occur.
 */
export class FrameDropGovernor {
  private readonly thresholdMs: number
  private readonly consecutiveLimit: number
  private slowStreak = 0

  constructor(thresholdMs = 24, consecutiveLimit = 8) {
    this.thresholdMs = thresholdMs
    this.consecutiveLimit = consecutiveLimit
  }

  recordFrame(durationMs: number): boolean {
    if (durationMs > this.thresholdMs) {
      this.slowStreak++
      if (this.slowStreak >= this.consecutiveLimit) {
        this.slowStreak = 0
        return true
      }
      return false
    }
    this.slowStreak = 0
    return false
  }

  reset(): void {
    this.slowStreak = 0
  }
}
