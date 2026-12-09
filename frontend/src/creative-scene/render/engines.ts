import type { EvaluatedScene, SceneRender } from '../api.ts'
import { shownIn } from '../objects/shadowBudget.ts'
import { lightHasSize } from '../state/apply.ts'

// The renderers' constants and pure functions (R2 design「模块职责与协作」):
// nothing here touches the GPU, so the unit tests take it as it is.

/** The scene's renderer (data contract render.engine); path tracing is planned, not selectable. */
export type Engine = SceneRender['engine']

/** How hard the real-time GI works: the viewport's frames, or a picture to keep. */
export type Quality = 'interactive' | 'final'

/**
 * The SSGI's indirect light, against three's default of 10, which washed
 * out the shade beside sunlit walls (R2 tasks 1.2). Its own integral counts
 * about a third of a lit hemisphere's light, so near 2.5 would keep energy;
 * at 2.5 the box room's ceiling stays black. Provisional: set with the
 * calibration (tasks 5.1) and the repaint comparison (AC-R2-10).
 */
export const GI_INTENSITY = 5

/**
 * The SSGI's samples per pixel at each quality: slices × steps × 2 (R2
 * design「实时 GI 管线」), three's medium for both. The calibration (tasks
 * 5.1) tried 3 × 16 for a picture: 13% less noise for 44% more time, what
 * half as many frames again would give.
 */
export const ssgiQuality: Record<Quality, { slices: number; steps: number }> = {
  interactive: { slices: 2, steps: 8 },
  final: { slices: 2, steps: 8 },
}

/** The exports' output resolution (data contract render.resolution). */
export type Resolution = SceneRender['resolution']

export const resolutions: readonly Resolution[] = ['1k', '2k', '4k', '8k']

/** The long side of an export at a resolution, in pixels. */
export const longSideOf = (resolution: Resolution): number => ({ '1k': 1024, '2k': 2048, '4k': 4096, '8k': 8192 })[resolution]

export type ImageType = 'image/png' | 'image/jpeg'

/**
 * Transparent exports and line art use lossless PNG at every resolution.
 * Opaque clay and lit exports use PNG at 1K/2K and JPEG at 4K/8K.
 */
export function imageTypeOf(pass: 'clay' | 'line' | 'lit', resolution: Resolution, transparent = false): { type: ImageType; quality?: number } {
  if (transparent || pass === 'line' || (resolution !== '4k' && resolution !== '8k')) return { type: 'image/png' }
  return { type: 'image/jpeg', quality: 0.95 }
}

/** The file extension uploads are named with. */
export const extensionOf = (type: ImageType) => (type === 'image/jpeg' ? 'jpg' : 'png')

/** The scene's renderer; the server completes a scene stored before R2 (design R-1). */
export const engineOf = (render: SceneRender): Engine => render.engine

/** What a picture is for: an export, or the assistant's look (render_view). */
export type Use = 'export' | 'view'

/**
 * The workbench's lit picture with a sized light casting: its soft shadows' kernels turn frame by frame, averaged
 * over this many, an export and render_view alike (scene-light-radius design「workbench 的出图累积」, U2).
 */
export const WORKBENCH_FRAMES = 16

/**
 * Whether a scene's lit picture has soft shadows to average: a visible light that casts with a size, or a sky with
 * a sun (procedural or physical, whose sun always has one). Read off the document, so an export's time limit
 * (host/exportShots.ts) and its shooter (host/render.ts) agree.
 */
export function softShadowsIn(scene: EvaluatedScene): boolean {
  const sky = scene.environment.sky.kind
  if (sky === 'procedural' || sky === 'physical') return true
  const shown = shownIn(scene.objects)
  return scene.objects.some((o) => {
    const l = o.light
    return !!l && shown(o.id) && l.cast_shadow && lightHasSize(l)
  })
}

/**
 * The frames a picture is averaged over (R2 design「累积与出图」): for the
 * workbench one, or WORKBENCH_FRAMES for a lit picture with soft shadows;
 * for the real-time GI, K for an export and K_view for render_view, the
 * same for every scene. The noise keeps falling as 1/√K past 256 frames, so
 * the owner set them by the time they take (tasks 5.1, 2026-10-21): a 2K
 * lit picture in about 3.6 s on the reference device.
 */
export function framesFor(engine: Engine, use: Use, softShadows = false): number {
  if (engine === 'workbench') return softShadows ? WORKBENCH_FRAMES : 1
  return use === 'export' ? 64 : 16
}

/**
 * Q1-U2 export reflection strategy:
 * - `'raw-history'`: fixed RGBA16F raw multi-bounce history (2 unjittered warmup frames, shipped default);
 * - `'raw-no-bounce'`: no export multi-bounce history (0 warmup frames);
 * - `'spatial-high-rough'`: fixed raw history (2 warmup frames) + pure-spatial fixed-noise denoise on rough surfaces only.
 */
export type ExportReflectMode = 'raw-history' | 'raw-no-bounce' | 'spatial-high-rough'

/** Shipped default export reflection strategy (Q1 design「关键机制 2」). */
export const DEFAULT_EXPORT_REFLECT_MODE: ExportReflectMode = 'raw-history'

/**
 * Unjittered settle warmup frames skipped before export / render_view equal-weight SSAA
 * accumulation begins (Q1 design「领域模型与业务规则 1」), strictly decoupled from the
 * viewport's `convergeFrames('realtime_gi') = 12`.
 */
export function exportWarmupFrames(engine: Engine, reflectMode: ExportReflectMode = DEFAULT_EXPORT_REFLECT_MODE): number {
  if (engine !== 'realtime_gi') return 0
  return reflectMode === 'raw-no-bounce' ? 0 : 2
}

/** The frames a picture draws: the real-time GI's export warmup first (exportWarmupFrames), then the ones averaged; the workbench has no warmup. */
export const drawnFrames = (
  engine: Engine,
  use: Use,
  softShadows = false,
  reflectMode: ExportReflectMode = DEFAULT_EXPORT_REFLECT_MODE,
): number =>
  engine === 'workbench'
    ? framesFor(engine, use, softShadows)
    : exportWarmupFrames(engine, reflectMode) + framesFor(engine, use)

/** The reference device's time per pixel and frame, and per pixel encoded, rounded up. */
const frameNs: Record<Engine, number> = { workbench: 15, realtime_gi: 30 }
const encodeNs: Record<ImageType, number> = { 'image/png': 40, 'image/jpeg': 15 }

/**
 * What the world-space layer adds a pixel and frame when a picture draws it:
 * S1 base (~3.4–4.7 ns, doubled to 10) + Q4 per-pixel traced shadow mask (~3.9 ns/px in 2K, Q3 thresholds.md §2) = 14 ns/px.
 */
const worldNs = 14

/** The frames a picture warms its probes for before it draws (S2 design「导出预热与时限」). */
export const PROBE_WARMUP = 64

/**
 * A picture's probes once warm (S2 design「导出预热与时限」, S2-U9): updated
 * every frame it draws as well, or frozen as the warm-up left them. Updated
 * till the owner has the comparison: the side whose picture does not lose.
 */
export const PICTURE_AFTER_WARMUP: 'update' | 'freeze' = 'update'

/**
 * A probe level's update a frame on the reference device, whatever the picture's size (S2 tasks 5.4): 4.3–6.3 ms
 * in the reference scenes' warm-ups, about doubled as worldNs is. Counted at the most levels there are
 * (cascade.ts LEVELS_MAX): the limit is set before the scene's are known.
 */
const probeMsPerLevel = 10
const probeLevels = 5

/** How long a picture should take on the reference device, in ms; world: it draws the world-space layer, and its probes. */
export function estimateMs(engine: Engine, width: number, height: number, frames: number, type: ImageType, world: boolean): number {
  const probes = world ? probeMsPerLevel * probeLevels * (PROBE_WARMUP + (PICTURE_AFTER_WARMUP === 'update' ? frames : 0)) : 0
  return (width * height * (frames * (frameNs[engine] + (world ? worldNs : 0)) + encodeNs[type])) / 1e6 + probes
}

/** A slow device gets eight times the reference's time, and never less than these. */
const slack = 8
const minShotMs = 30_000
const minViewMs = 60_000

/** One export image's time limit, drawn and encoded. */
export const shotBudgetMs = (engine: Engine, width: number, height: number, frames: number, type: ImageType, world: boolean) =>
  Math.max(minShotMs, slack * estimateMs(engine, width, height, frames, type, world))

/** How long the lit look waits for the world-space layer (S1 design「接入、就绪与切换」, D7), within lookBudgetMs. */
export const traceWaitMs = 15_000

/**
 * render_view's time limit: a JPEG of long side 1024, square at most, with the real-time GI's frames. Set before
 * the device is known, so as if it drew the world-space layer, and waited the most for it (S1 design「时限」).
 */
export const viewBudgetMs = Math.max(minViewMs, slack * estimateMs('realtime_gi', 1024, 1024, drawnFrames('realtime_gi', 'view'), 'image/jpeg', true)) + traceWaitMs

/** Mounting the lit look and compiling its materials, within an export. */
export const lookBudgetMs = 60_000

/** An assistant's export ends within its job's 30 minutes, with five to spare for uploading and placing. */
export const jobRenderCapMs = 25 * 60_000

/** What is drawn: a viewport shading or an export pass. */
export type Look = 'solid' | 'rendered' | 'wireframe' | 'preview' | 'clay' | 'lit' | 'line'

/**
 * The renderer a picture is drawn with (R2 design R-2): the scene's for the
 * rendered view and the lit look in a perspective view, the workbench
 * otherwise. Clay, wireframe, material preview and line art are the
 * workbench's, as Blender's viewport shadings other than Rendered are;
 * so is an orthographic view, which the real-time GI does not take (the
 * viewport says so). Exports and render_view always look through a
 * perspective camera.
 */
export function effectiveEngine(engine: Engine, look: Look, perspective: boolean): Engine {
  if (!perspective) return 'workbench'
  return look === 'rendered' || look === 'lit' ? engine : 'workbench'
}

/**
 * The frames the viewport draws after it stops changing, before it stops
 * drawing (R2 design「收敛」): the real-time GI's temporal nodes settling;
 * the workbench needs the one. Calibrated (tasks 5.1): the fewest of 8, 12,
 * 16, 24 and 32 after which two frames in a row differ by less than 0.2 on
 * average, in a 1600 × 1000 view of the box room and the room from a cold
 * start.
 */
export function convergeFrames(engine: Engine): number {
  return engine === 'realtime_gi' ? 12 : 1
}
