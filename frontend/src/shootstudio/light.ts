import type { RenderCapability } from '../creative-scene/render/capability.ts'

type Trace = NonNullable<RenderCapability['world_trace']>['state']
const diagnostics: Record<Trace, string> = {
  ready_full: '实时 GI',
  ready_proxy: '实时 GI · 简化几何',
  preparing: 'GI 准备中',
  off_disabled: 'GI 已关闭',
  off_device: '设备不支持 GI',
  off_compatibility: '兼容模式 · 无 GI',
  too_large: '场景超限 · 无 GI',
  failed: '追踪失败 · 无 GI',
}
export function lightStatus(value?: RenderCapability) {
  const state = value?.world_trace?.state
  const ready = value?.backend === 'webgpu' && (state === 'ready_full' || state === 'ready_proxy')
  const full = ready && state === 'ready_full' && !value.world_trace?.maps_over
  const label =
    value?.backend === 'compatibility'
      ? diagnostics.off_compatibility
      : value?.world_trace?.maps_over
        ? '实时 GI · 部分贴图缺失'
        : state && Object.hasOwn(diagnostics, state)
          ? diagnostics[state]
          : 'GI 状态未确认'
  const detail = [
    label,
    full ? 'WebGPU 全场追踪就绪' : ready ? '请复核材质和遮挡' : '请在可用的 WebGPU 设备上复核光影',
  ].join(' · ')
  return { label, detail, ready, full, state }
}
