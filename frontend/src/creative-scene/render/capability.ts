import type { components } from '../../api/schema'
import type { Engine } from './engines.ts'
import type { SceneGPU } from './gpu.ts'
import type { TraceStatus } from './trace/base.ts'
import type { Backend } from '../state/sceneStore.ts'

export type RenderCapability = components['schemas']['CreativeSceneRenderCapability']
export type WorldTraceCapability = NonNullable<RenderCapability['world_trace']>
export type WorldTraceStateName = WorldTraceCapability['state']

const MAX_TEXTURE_SIZE = 65536
const MAX_MAPS_OVER = 10000

const traceSeverity: Record<WorldTraceStateName, number> = {
  ready_full: 0,
  ready_proxy: 1,
  preparing: 2,
  off_disabled: 3,
  off_device: 4,
  off_compatibility: 5,
  too_large: 6,
  failed: 7,
}

function normalizePositiveInt(value: number | undefined, max: number): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > max) return undefined
  return value
}

export function mapRenderBackend(kind: 'webgpu' | 'webgl2', compatibility: boolean): RenderCapability['backend'] {
  return kind === 'webgpu' && !compatibility ? 'webgpu' : 'compatibility'
}

export function mapTraceStatus(trace: TraceStatus, warming: boolean, allowPreparing: boolean): WorldTraceCapability | undefined {
  switch (trace.state) {
    case 'off':
      return {
        state: trace.reason === 'compatibility' ? 'off_compatibility' : trace.reason === 'device' ? 'off_device' : 'off_disabled',
      }
    case 'preparing':
      return allowPreparing ? { state: 'preparing' } : undefined
    case 'ready': {
      if (warming && allowPreparing) return { state: 'preparing' }
      const state: WorldTraceStateName = trace.tier === 'full' ? 'ready_full' : 'ready_proxy'
      const mapsOver = normalizePositiveInt(trace.mapsOver, MAX_MAPS_OVER)
      return mapsOver !== undefined ? { state, maps_over: mapsOver } : { state }
    }
    case 'tooLarge':
      return { state: 'too_large' }
    case 'failed':
      return { state: 'failed' }
  }
}

/**
 * Initial ui.trace when LookView mounts or rebuilds its SceneRenderer (e.g.
 * perspective <-> ortho switch reusing the same GPU TraceBase). Cold unsynced
 * bases stay null so RenderPanel does not flash "preparing" before the first
 * realtime_gi sync; already-settled or off states sync at once.
 */
export function initialViewportTrace(state: TraceStatus): TraceStatus | null {
  return state.state === 'preparing' && state.total === 0 ? null : state
}

/**
 * Maps the active 3D editor viewport's backend and world-space layer status to
 * the closed-whitelist wire object sent in scene_context.render_capability.
 *
 * Geometry-dependent states (ready/preparing/too_large/failed) are only emitted
 * when the viewport's effective engine is realtime_gi and the timeline is not
 * playing (playback disables off-screen retrace and freezes probes), so
 * switching to clay, wireframe, ortho, workbench or playback never reports
 * stale or paused GI geometry status. Device or compatibility off-reasons
 * remain valid whenever the scene's engine is realtime_gi.
 */
export function viewportRenderCapability(
  backend: Backend | null,
  trace: TraceStatus | null,
  warming: boolean,
  sceneEngine: Engine,
  viewEngine: Engine,
  playing = false,
): RenderCapability | undefined {
  if (!backend) return undefined
  const maxTextureSize = normalizePositiveInt(backend.maxTextureSize, MAX_TEXTURE_SIZE)
  const cap: RenderCapability = {
    backend: mapRenderBackend(backend.kind, backend.compatibility),
    ...(maxTextureSize !== undefined ? { max_texture_size: maxTextureSize } : {}),
  }
  if (viewEngine === 'realtime_gi' && !playing && trace !== null) {
    const wt = mapTraceStatus(trace, warming, true)
    if (wt) cap.world_trace = wt
  } else if (sceneEngine === 'realtime_gi' && trace?.state === 'off') {
    const wt = mapTraceStatus(trace, false, false)
    if (wt) cap.world_trace = wt
  }
  return cap
}

/**
 * Maps an offscreen shooter's real GPU and completed trace state for
 * render_view / export_shots completion payloads. Never emits "preparing".
 */
export function offscreenRenderCapability(
  gpu: Pick<SceneGPU, 'backend' | 'compatibility' | 'maxTextureSize'>,
  trace: TraceStatus | null,
): RenderCapability {
  const maxTextureSize = normalizePositiveInt(gpu.maxTextureSize, MAX_TEXTURE_SIZE)
  const cap: RenderCapability = {
    backend: mapRenderBackend(gpu.backend, gpu.compatibility),
    ...(maxTextureSize !== undefined ? { max_texture_size: maxTextureSize } : {}),
  }
  if (trace !== null) {
    const wt = mapTraceStatus(trace, false, false)
    if (wt) cap.world_trace = wt
  }
  return cap
}

/**
 * Combines world_trace snapshots across multiple drawn lit+realtime_gi targets
 * in a single export, keeping the most severe degradation state. Never attaches
 * maps_over to non-ready states.
 */
export function mergeWorldTrace(
  a: WorldTraceCapability | undefined,
  b: WorldTraceCapability | undefined,
): WorldTraceCapability | undefined {
  if (!a) return b
  if (!b) return a
  const winner = traceSeverity[b.state] > traceSeverity[a.state] ? b : a
  if (winner.state !== 'ready_full' && winner.state !== 'ready_proxy') {
    return { state: winner.state }
  }
  const mapsA = a.state === 'ready_full' || a.state === 'ready_proxy' ? a.maps_over : undefined
  const mapsB = b.state === 'ready_full' || b.state === 'ready_proxy' ? b.maps_over : undefined
  const maxMaps = mapsA !== undefined && mapsB !== undefined ? Math.max(mapsA, mapsB) : (mapsA ?? mapsB)
  return maxMaps !== undefined ? { state: winner.state, maps_over: maxMaps } : { state: winner.state }
}

export function sameRenderCapability(a: RenderCapability | undefined, b: RenderCapability | undefined): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return (
    a.backend === b.backend &&
    a.max_texture_size === b.max_texture_size &&
    a.world_trace?.state === b.world_trace?.state &&
    a.world_trace?.maps_over === b.world_trace?.maps_over
  )
}
