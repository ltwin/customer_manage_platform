import {
  budgetForTier,
  buildRequiredLimits,
  classifyHardwareTier,
  probeHardwareFromAdapter,
  resolveEffectiveTier,
  type HardwareProbe,
  type PerformanceModePreference,
  type PerformanceTier,
  type TierBudget,
} from './profile.ts'

export type WebGpuDiagnostics =
  | {
      available: true
      probe: HardwareProbe
      autoTier: PerformanceTier
      canvasFormat: GPUTextureFormat
    }
  | {
      available: false
      reason: 'no_navigator_gpu' | 'no_adapter' | 'device_failed'
      message: string
    }

export async function probeWebGpuEnvironment(): Promise<WebGpuDiagnostics> {
  const nav = (globalThis as { navigator?: Navigator }).navigator
  if (!nav || !('gpu' in nav) || !nav.gpu) {
    return {
      available: false,
      reason: 'no_navigator_gpu',
      message: '当前浏览器未启用 WebGPU，无法进入 8K 编辑视口（可先以 WebGL2 只读预览查看画面，画布预览与历史导出不受影响）',
    }
  }
  try {
    const adapter = await nav.gpu.requestAdapter({ powerPreference: 'high-performance' })
    if (!adapter) {
      return {
        available: false,
        reason: 'no_adapter',
        message: '未检测到可用 WebGPU 图形适配器，请检查浏览器硬件加速设置',
      }
    }
    const probe = probeHardwareFromAdapter(adapter)
    const autoTier = classifyHardwareTier(probe)
    return {
      available: true,
      probe,
      autoTier,
      canvasFormat: nav.gpu.getPreferredCanvasFormat(),
    }
  } catch (err) {
    return {
      available: false,
      reason: 'device_failed',
      message: err instanceof Error ? err.message : 'WebGPU 适配器初始化失败',
    }
  }
}

export type DeviceEventListener = (event:
  | { type: 'lost'; epoch: number; reason: string; message: string; nextTier: PerformanceTier }
  | { type: 'restored'; epoch: number; budget: TierBudget }
  | { type: 'budget'; epoch: number; budget: TierBudget }
) => void

export class ImageGpuDevice {
  private gpuDevice: GPUDevice | null = null
  private probe: HardwareProbe | null = null
  private autoTier: PerformanceTier = 'standard'
  private preference: PerformanceModePreference = 'auto'
  private stepDowns = 0
  private epoch = 0
  private canvasFormat: GPUTextureFormat = 'bgra8unorm'
  private disposed = false
  private readonly listeners = new Set<DeviceEventListener>()

  get device(): GPUDevice | null {
    return this.gpuDevice
  }

  get deviceEpoch(): number {
    return this.epoch
  }

  get hardwareProbe(): HardwareProbe | null {
    return this.probe
  }

  get preferredFormat(): GPUTextureFormat {
    return this.canvasFormat
  }

  get effectiveBudget(): TierBudget | null {
    if (!this.probe) return null
    const tier = resolveEffectiveTier(this.autoTier, this.preference, this.stepDowns)
    return budgetForTier(tier, this.probe)
  }

  subscribe(listener: DeviceEventListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emit(event: Parameters<DeviceEventListener>[0]): void {
    for (const listener of this.listeners) {
      listener(event)
    }
  }

  setPreference(preference: PerformanceModePreference): TierBudget | null {
    this.preference = preference
    this.stepDowns = 0
    const budget = this.effectiveBudget
    if (budget) {
      this.emit({ type: 'budget', epoch: this.epoch, budget })
    }
    return budget
  }

  stepDownTier(): TierBudget | null {
    if (!this.probe) return null
    const prev = this.effectiveBudget?.tier
    this.stepDowns = Math.min(2, this.stepDowns + 1)
    const budget = this.effectiveBudget
    if (budget && budget.tier !== prev) {
      this.emit({ type: 'budget', epoch: this.epoch, budget })
    }
    return budget
  }

  private initializing?: ReturnType<ImageGpuDevice['requestDevice']>

  async initialize(preference: PerformanceModePreference = 'auto') {
    this.preference = preference
    if (this.gpuDevice && this.probe && !this.disposed) {
      const budget = this.effectiveBudget!
      return { device: this.gpuDevice, budget, epoch: this.epoch, probe: this.probe }
    }
    if (this.initializing) return this.initializing
    this.initializing = this.requestDevice()
    try { return await this.initializing } finally { this.initializing = undefined }
  }

  private async requestDevice() {
    const nav = (globalThis as { navigator?: Navigator }).navigator
    if (!nav?.gpu) {
      throw new Error('当前浏览器不支持 WebGPU')
    }
    const adapter = await nav.gpu.requestAdapter({ powerPreference: 'high-performance' })
    if (!adapter) {
      throw new Error('未检测到可用 WebGPU 图形适配器')
    }
    const probe = probeHardwareFromAdapter(adapter)
    const requiredLimits = buildRequiredLimits(adapter.limits)
    let device: GPUDevice
    try {
      device = await adapter.requestDevice({ requiredLimits })
    } catch {
      // Fall back to WebGPU default baseline limits (8192 / 16 / 256 MiB).
      device = await adapter.requestDevice()
    }
    if (this.disposed) {
      device.destroy()
      throw new Error('图形设备已释放')
    }

    this.gpuDevice = device
    this.probe = probe
    this.autoTier = classifyHardwareTier(probe)
    this.canvasFormat = nav.gpu.getPreferredCanvasFormat()
    this.epoch += 1
    const boundEpoch = this.epoch
    const budget = this.effectiveBudget!

    void device.lost.then((info) => {
      if (this.disposed || this.epoch !== boundEpoch) return
      this.gpuDevice = null
      this.epoch += 1
      this.stepDowns = Math.min(2, this.stepDowns + 1)
      const nextTier = resolveEffectiveTier(this.autoTier, this.preference, this.stepDowns)
      this.emit({
        type: 'lost',
        epoch: this.epoch,
        reason: info.reason ?? 'unknown',
        message: info.message || 'WebGPU 图形设备已重置',
        nextTier,
      })
    })

    this.emit({ type: 'restored', epoch: boundEpoch, budget })
    return { device, budget, epoch: boundEpoch, probe }
  }

  async reconnect(): Promise<{ device: GPUDevice; budget: TierBudget; epoch: number }> {
    const res = await this.initialize(this.preference)
    return { device: res.device, budget: res.budget, epoch: res.epoch }
  }

  /** Controlled loss trigger for E2E recovery verification. */
  simulateDeviceLossForTest(): void {
    this.gpuDevice?.destroy()
  }

  dispose(): void {
    this.disposed = true
    this.epoch += 1
    this.gpuDevice?.destroy()
    this.gpuDevice = null
    this.listeners.clear()
  }
}

let sharedGpuDevice: ImageGpuDevice | null = null
let sharedGpuRefs = 0
let sharedGpuIdleTimer: ReturnType<typeof setTimeout> | null = null

/**
 * Shares a warm WebGPU device across close/reopen within a workspace session so
 * hot-reopening an 8K document avoids redundant adapter/device creation while
 * staying 100% lazy on idle canvases and auto-disposing after idle grace.
 */
export function acquireSharedImageGpuDevice(): ImageGpuDevice {
  if (sharedGpuIdleTimer !== null) {
    clearTimeout(sharedGpuIdleTimer)
    sharedGpuIdleTimer = null
  }
  if (!sharedGpuDevice) {
    sharedGpuDevice = new ImageGpuDevice()
  }
  sharedGpuRefs += 1
  return sharedGpuDevice
}

export function releaseSharedImageGpuDevice(gpu: ImageGpuDevice): void {
  if (gpu !== sharedGpuDevice) {
    gpu.dispose()
    return
  }
  sharedGpuRefs = Math.max(0, sharedGpuRefs - 1)
  if (sharedGpuRefs === 0) {
    if (sharedGpuIdleTimer !== null) clearTimeout(sharedGpuIdleTimer)
    sharedGpuIdleTimer = setTimeout(() => {
      sharedGpuIdleTimer = null
      if (sharedGpuRefs === 0 && sharedGpuDevice === gpu) {
        sharedGpuDevice = null
        gpu.dispose()
      }
    }, 30_000)
  }
}
