import type { CoupledDraftEvent } from './undo.ts'
import { createStore } from 'zustand/vanilla'
import type { Marker, Scene, SceneObject } from '../api.ts'
import type { FaceEdit } from '../faceEdit/state.ts'
import { closedWheel, modesFor, type Mode, type Wheel } from '../modes/modes.ts'
import type { PoseMode } from '../pose/state.ts'
import type { Context } from '../input/keymap.ts'
import type { SceneModel } from '../models/cache.ts'
import type { Device, DevicePreference } from '../input/navigation.ts'
import { emptySelection, type Selection } from '../input/selection.ts'
import type { CameraView, SavedView } from '../viewState.ts'
import type { TraceStatus } from '../render/trace/base.ts'
import { promotePanel, type CompetingPanel } from '../layout.ts'
import { emittingArea, maxLightIntensity, sameValue, worldAreaScale } from './apply.ts'
import { SCENE_TARGET, baseValue, channelLabel, sceneBaseValue } from '../timeline/channels.ts'
import { MAX_TIMELINE_FRAME, channelKey, playbackCameraAt } from '../timeline/dopeSheet.ts'
import type { PathValues } from '../timeline/evaluate.ts'
import { forgetUnits, pruneEdits, withDraftValue, withoutDraftPaths } from '../timeline/keys.ts'

// Editor UI state, never part of the document: what is selected, which tool
// and panels are showing, open menus and prompts. The selection, tool,
// panels and camera come back on the next visit (viewState.ts); document
// state lives in the session (sync.ts).

export type Tool = 'box' | 'tweak' | 'move' | 'rotate' | 'scale'

/** Composition guides drawn in the camera view's frame, never in an export. */
export type Guide = 'thirds' | 'golden' | 'diagonals' | 'center'
export const guides: readonly Guide[] = ['thirds', 'golden', 'diagonals', 'center']

export type PoseTool = 'select' | 'fk' | 'ik' | 'hips'
export type FaceTool = 'pick' | 'box' | 'linked'
export type MenuKind = 'add' | 'select' | 'object' | 'pose' | 'face' | 'view' | 'display' | 'parent' | 'clear-parent'

export type CompareViewLock = {
  position: [number, number, number]
  quaternion: [number, number, number, number]
  target: [number, number, number]
  zoom: number
  viewWidth: number
  viewHeight: number
  cameraView: string | null
  cameraMissingInBefore: boolean
} & (
  | { ortho: true; left: number; right: number; top: number; bottom: number }
  | { ortho: false; fov: number; aspect: number; framingFov?: number; framingAspect?: number }
)

export type DopeFocusTarget = { seq: number; targetId: string; path?: string; frame?: number }

/**
 * Blender's viewport shading. Solid and rendered are the clay and lit looks
 * the exports use; wireframe and material preview are for editing only.
 */
export type DisplayMode = 'wireframe' | 'solid' | 'preview' | 'rendered'
export type Look = 'clay' | 'lit'
export const displayModes: readonly { mode: DisplayMode; label: string }[] = [
  { mode: 'wireframe', label: '线框' },
  { mode: 'solid', label: '白模' },
  { mode: 'preview', label: '材质预览' },
  { mode: 'rendered', label: '最终渲染' },
]

/** Non-technical notice shown in the render tab when an export fell back from traced shadows alone (Q4 J6). */
export const SHADOW_FALLBACK_NOTICE = '本次出图已改用常规阴影，屏幕外反射与间接光照仍可用'

/**
 * Transitions the document-scoped `shadowFallbackNote` UI flag after a manual export succeeds:
 * - sets `true` if any shooter fell back from traced shadows;
 * - clears back to `false` on a subsequent clean `lit` export;
 * - preserves `prev` when only `clay`/`line` passes were exported.
 */
export function nextShadowFallbackNote(
  prev: boolean,
  passes: readonly string[],
  shooters: readonly { readonly shadowFallback?: boolean }[],
): boolean {
  if (shooters.some((s) => s.shadowFallback === true)) return true
  if (passes.includes('lit')) return false
  return prev
}

export const FINAL_GATHER_FALLBACK_NOTICE = '本次出图已改用探针近似间接光照，屏幕外反射与光追阴影仍可用'
export const TRACED_BOTH_FALLBACK_NOTICE = '本次出图已改用常规阴影与探针近似间接光照，屏幕外反射仍可用'

export function nextFinalGatherFallbackNote(
  prev: boolean,
  passes: readonly string[],
  shooters: readonly { readonly finalGatherFallback?: boolean }[],
): boolean {
  return passes.includes('lit') ? shooters.some((s) => s.finalGatherFallback === true) : prev
}

export function tracedFallbackNotice(shadow: boolean, gather: boolean, shared = false): string | null {
  if (shared) return '本次出图已改用屏幕空间光照与反射，画面效果可能有所变化'
  if (shadow) return gather ? TRACED_BOTH_FALLBACK_NOTICE : SHADOW_FALLBACK_NOTICE
  return gather ? FINAL_GATHER_FALLBACK_NOTICE : null
}

export type Popup =
  | { kind: 'menu'; menu: MenuKind; x: number; y: number; targetID?: string; hits?: string[] }
  | { kind: 'face-assign'; slot: string; edit: FaceEdit; source: 'menu' | 'npanel' | 'material'; shared: readonly string[] }
  | { kind: 'delete'; x: number; y: number; ids: string[] }
  | { kind: 'rename'; x: number; y: number; id: string }
  /** A property's key menu (Properties right-click): 插入关键帧, 清除动画. */
  | { kind: 'key'; x: number; y: number; id: string; path: string }

/**
 * What the code panel edits: a model about to be created at a point on the
 * ground, or a model instance. `opened` changes each time the panel is
 * opened anew; a new model becoming an instance keeps the same panel.
 */
export type CodeTarget = ({ kind: 'new'; position: [number, number, number] } | { kind: 'object'; id: string }) & { opened: number }

export type SidebarTab = 'outliner' | 'assets'

export type SceneTab = 'render' | 'output' | 'environment'
export type ObjectTab = 'object' | 'constraints' | 'data' | 'pose' | 'material'
export type PropertiesTab = SceneTab | ObjectTab
export const isSceneTab = (tab: PropertiesTab): tab is SceneTab => tab === 'render' || tab === 'output' || tab === 'environment'
export const isObjectTab = (tab: PropertiesTab): tab is ObjectTab => !isSceneTab(tab)

export type BottomTab = 'timeline' | 'assets' | 'poses' | 'shots'
export type TabAvailability = Record<ObjectTab, { enabled: boolean; reason?: string }>

export function tabAvailability(active: SceneObject | undefined, model: SceneModel | undefined, faceEdit?: FaceEdit | null, locked = active?.locked ?? false): TabAvailability {
  const selectionHint = '选中物件后在这里调整'
  const availability = (enabled: boolean, reason: string) => enabled ? { enabled } : { enabled, reason }
  return {
    object: availability(!!active, selectionHint),
    constraints: availability(!!active, selectionHint),
    data: availability(!!active && active.kind !== 'group', active ? '空组不包含物件数据' : selectionHint),
    pose: availability(!!active && modesFor(active, model, locked).includes('pose'), '选中带骨骼的角色可查看或编辑姿态'),
    material: availability(
      !!faceEdit || (!!active && (active.kind === 'primitive' || active.kind === 'model_instance')),
      active ? '此物件类型不包含材质槽' : selectionHint,
    ),
  }
}

/** The viewport's renderer, for the render tab to show. */
export type Backend = { kind: 'webgpu' | 'webgl2'; compatibility: boolean; maxTextureSize?: number }

/** A revision from the history list, with the models its snapshot names. */
export type Preview = { revision: string; scene: Scene; models: Record<string, SceneModel>; compare?: { runID: string; viewLock: CompareViewLock } }

export type NoticeLevel = 'info' | 'warning' | 'error'

const ERROR_NOTICE_PATTERN = /失败|读不出来|读不到|没有保存|没有生效|未完成|不可用|没能放进|不兼容|无法套用|已删除或未绑定|不在场景中|已失效|出错|错误/
const WARNING_NOTICE_PATTERN = /还没有|没有摄像机|需重新绑定|先选中|请先|不能|无法|只能|已达|上限|已跳过|已清空|去掉了|已取消|已退出|已变化|正在保存|正在修改|请稍后|请重新|剪贴板里没有|剪贴板暂无|不在剪贴板|没有关键帧|没有可动画|没有可收录|没有可镜像|没有对应|没有变化|需要确认|跳变|锁定的物件|不是代码模型|没有落在|多个材质槽|把材质拖到|把指针放在|拖动具有完整/

export function inferNoticeLevel(text: string): NoticeLevel {
  if (!text) return 'info'
  if (ERROR_NOTICE_PATTERN.test(text)) return 'error'
  if (WARNING_NOTICE_PATTERN.test(text)) return 'warning'
  return 'info'
}

export function noticeDurationMs(level: NoticeLevel): number {
  if (level === 'error') return 6500
  if (level === 'warning') return 5500
  return 4000
}

export function noticePatch(
  state: Pick<EditorUI, 'noticeSeq'>,
  text: string,
  level?: NoticeLevel,
): Pick<EditorUI, 'notice' | 'noticeLevel' | 'noticeSeq'> {
  if (!text) return { notice: '', noticeLevel: 'info', noticeSeq: state.noticeSeq }
  return { notice: text, noticeLevel: level ?? inferNoticeLevel(text), noticeSeq: state.noticeSeq + 1 }
}

export type DopeMode = 'summary' | 'dopesheet'
export type DraftBoneCheck = (object: SceneObject, bone: string) => boolean
type LightOrigin = { type: LightType; area?: number }
type LightType = NonNullable<SceneObject['light']>['type']
export type DraftReviewReason = { kind: 'light-type-changed'; fromType: LightType; toType: LightType }
export type ActiveDraftMeta = {
  reviewItems?: Readonly<Record<string, DraftReviewReason>>
  lightOrigins?: Readonly<Record<string, LightOrigin>>
}
export type DraftBucket = ActiveDraftMeta & { key: string; frame: number; unkeyed: PathValues; baseline: PathValues }
export type StashedDrafts = Readonly<Record<string, DraftBucket>>
export type PendingDraftEntry = { id: string; path: string; label: string; value: unknown; review?: DraftReviewReason }
export type PendingDraftGroup = ActiveDraftMeta & {
  bucketKey: string
  frame: number
  entries: PendingDraftEntry[]
}

export type EditorUI = {
  selection: Selection
  tool: Tool
  toolbar: boolean
  sidebar: boolean
  /** What the sidebar's top half shows: the object list or the asset panel. */
  sidebarTab: SidebarTab
  bottomOpen: boolean
  bottomTab: BottomTab
  panelOrder: CompetingPanel[]
  lastOpened: CompetingPanel
  /** What the properties area shows; not saved with the view. */
  propertiesTab: PropertiesTab
  /** The scene tab last stayed on: clearing the selection goes back to it from the object tab. */
  sceneTab: SceneTab
  /** The viewport's renderer once made. */
  backend: Backend | null
  /**
   * The viewport's world-space layer (render/trace/base.ts): off and why
   * from the start, the rest once the real-time GI's lit look has drawn
   * (the render panel's notes, S1 design「降级与提示」).
   */
  trace: TraceStatus | null
  /** The layer ready, the viewport's probes still warming in the background (S2 design「就绪的那一刻」): the panel says it prepares. */
  probesWarming: boolean
  /** Latest manual lit export fell back from traced shadows to conventional shadow maps while keeping reflections/probes (Q4 J6). */
  shadowFallbackNote: boolean
  finalGatherFallbackNote: boolean
  sharedTraceFallbackNote: boolean
  popup: Popup | null
  sheet: boolean
  history: boolean
  /** The code panel; it and the history panel share one place. */
  code: CodeTarget | null
  preview: Preview | null
  /** A G / R / S transform is running; its text goes to the status bar. */
  modal: string | null
  boxing: boolean
  notice: string
  noticeLevel: NoticeLevel
  noticeSeq: number
  device: DevicePreference
  guessed: Device | null
  ortho: boolean
  /** Closing while edits wait on a conflict asks first. */
  confirmClose: boolean
  /** The camera the viewport looks through (0), or null for free navigation. */
  cameraView: string | null
  /** The camera 0 goes to when none is selected. */
  lastCamera: string | null
  /** The free view the camera view was entered from: 0 again goes back to it, navigating by hand drops it. */
  viewBack: CameraView | null
  guides: Guide[]
  showOverlays: boolean
  /** A camera waiting for a click on the object to focus on. */
  pickFocus: string | null
  /** The export dialog is open. */
  exporting: boolean
  /** 景深预览: the camera view blurs as the camera's depth of field does, until turned off. */
  dofPreview: boolean
  /** The shading this browser chose for the scene; null until chosen, then render.mode decides. */
  display: DisplayMode | null
  /** Local lighting choice for the interactive viewport only. */
  viewEngine?: import('../render/engines.ts').Engine
  /** Where Shift+Z goes back to from wireframe. */
  wireBack: DisplayMode
  /** Edit mode's face edit on the active object (faceEdit/state.ts); not saved with the view. */
  faceEdit: FaceEdit | null
  /** Pose mode on a model with a skeleton: its object, and the bones selected, the last the active one; not saved with the view. */
  poseMode: PoseMode | null
  poseTool: PoseTool
  faceTool: FaceTool
  npanelOpen: boolean
  dopeFocus: DopeFocusTarget | null
  outlinerFocus: { seq: number; objectID: string } | null
  /** Tab's mode wheel (modes/modes.ts). */
  wheel: Wheel
  /** The timeline's current frame: the viewport shows the scene evaluated there. */
  frame: number
  /** The active shot bookmark focused by the ruler popover, toolbar, and output panel. */
  activeMarkerID: string | null
  playing: boolean
  /** Monotonic tick incremented on non-wrapped playback advances (unchanged on loop wrap or manual seek). */
  playbackTick: number
  loop: boolean
  followShotCamera: boolean
  dopeMode: DopeMode
  mutedChannels: ReadonlySet<string>
  activeDraftMeta: ActiveDraftMeta
  stashedDrafts: StashedDrafts
  /** 已改未记录: values of keyed properties changed here without a key, by object and path; never saved. */
  unkeyed: PathValues
  /** 自动关键帧: a change to a keyed property writes a key at the current frame. Kept per browser, off by default. */
  autoKey: boolean
  /**
   * 首次插帧的基线: the value a property had before it was first changed here
   * without a channel, by object and path, restored to the base when the first
   * keyframe is recorded.
   */
  baseline: PathValues
}

const autoKeyKey = 'scene.autoKey'

let scrubCommitDepth = 0

export function runScrubCommit<T>(fn: () => T): T {
  scrubCommitDepth += 1
  try {
    return fn()
  } finally {
    scrubCommitDepth -= 1
  }
}

export function isScrubCommit(): boolean {
  return scrubCommitDepth > 0
}

export type ScrubPreview = { startValue: number; lastPreview: number | null }

export function isCurrentScrub(preview: ScrubPreview, value: number): boolean {
  return value === preview.startValue || value === preview.lastPreview
}

/** The empty editing surfaces at a frame before a draft is restored. */
export const atFrame = (frame: number): Pick<EditorUI, 'frame' | 'unkeyed' | 'baseline'> => ({ frame, unkeyed: {}, baseline: {} })

type DraftValues = Pick<EditorUI, 'unkeyed' | 'baseline' | 'activeDraftMeta' | 'stashedDrafts'>
export type DraftState = DraftValues & Pick<EditorUI, 'frame' | 'playing'>

const emptyDraftMeta: ActiveDraftMeta = {}
const intensityPath = 'light.intensity'

export const draftBucketKey = (frame: number): string => `frame:${frame}`

export function activeBucketKey(frame: number): string {
  return draftBucketKey(frame)
}

export function resolveActiveMarkerID(
  markers: readonly Marker[],
  frame: number,
  activeMarkerID: string | null,
  activeCamera?: string | null,
): string | null {
  const atCurrent = markers.filter((m) => m.frame === frame)
  if (!atCurrent.length) return null
  const current = activeMarkerID ? atCurrent.find((m) => m.id === activeMarkerID) : undefined
  if (current) {
    if (!activeCamera || current.camera_object_id === activeCamera) return current.id
    const byCamera = atCurrent.find((m) => m.camera_object_id === activeCamera)
    return byCamera ? byCamera.id : current.id
  }
  if (activeCamera) {
    const byCamera = atCurrent.find((m) => m.camera_object_id === activeCamera)
    if (byCamera) return byCamera.id
  }
  return atCurrent[0].id
}

export function hasPathValues(values: PathValues): boolean {
  return Object.values(values).some((paths) => Object.values(paths).some((value) => value !== undefined))
}

function intensityIDs(unkeyed: PathValues, baseline: PathValues): string[] {
  return [...new Set([...Object.keys(unkeyed), ...Object.keys(baseline)])]
    .filter((id) => unkeyed[id]?.[intensityPath] !== undefined || baseline[id]?.[intensityPath] !== undefined)
}

function retainEntries<T>(record: Readonly<Record<string, T>> | undefined, keep: (key: string) => boolean) {
  if (!record) return undefined
  const entries = Object.entries(record)
  const kept = entries.filter(([key]) => keep(key))
  return kept.length === 0 ? undefined : kept.length === entries.length ? record : Object.fromEntries(kept)
}

function draftMetaOf({ reviewItems, lightOrigins }: ActiveDraftMeta): ActiveDraftMeta {
  return {
    ...(reviewItems ? { reviewItems } : {}),
    ...(lightOrigins ? { lightOrigins } : {}),
  }
}

function cleanMeta(meta: ActiveDraftMeta, unkeyed: PathValues, baseline: PathValues): ActiveDraftMeta {
  if (!hasPathValues(unkeyed) && !hasPathValues(baseline)) return emptyDraftMeta
  const reviewItems = retainEntries(meta.reviewItems, (key) => {
    const split = key.indexOf('|')
    return split >= 0 && unkeyed[key.slice(0, split)]?.[key.slice(split + 1)] !== undefined
  })
  const lightOrigins = retainEntries(meta.lightOrigins, (id) =>
    unkeyed[id]?.[intensityPath] !== undefined || baseline[id]?.[intensityPath] !== undefined)
  return draftMetaOf({ reviewItems, lightOrigins })
}

function lightOrigin(scene: Scene, id: string): LightOrigin | undefined {
  const light = scene.objects.find((object) => object.id === id)?.light
  if (!light) return undefined
  return light.type === 'area'
    ? { type: light.type, area: emittingArea(light, worldAreaScale(scene.objects, id)) }
    : { type: light.type }
}

function normalizeDraftIntensity(
  value: unknown, recorded: LightOrigin | undefined, next: LightOrigin | undefined, review?: DraftReviewReason,
): { value: unknown; origin?: LightOrigin; review?: DraftReviewReason } {
  if (!next) return { value, origin: recorded, review }
  if (!recorded || recorded.type === next.type) return { value, origin: recorded ?? next }
  const area = recorded.type === 'area' ? recorded.area : next.area
  const validArea = area !== undefined && Number.isFinite(area) && area > 0
  const factor = recorded.type === 'directional' || next.type === 'directional' ? undefined
    : recorded.type === 'area' ? (validArea ? area : undefined)
    : next.type === 'area' ? (validArea ? 1 / area : undefined) : 1
  if (factor !== undefined) {
    return { value: typeof value === 'number' ? Math.min(value * factor, maxLightIntensity(next.type)) : value, origin: next }
  }
  return { value, origin: recorded, review: { kind: 'light-type-changed', fromType: recorded.type, toType: next.type } }
}

export function stampActiveDraftMeta(
  scene: Scene | undefined, unkeyed: PathValues, baseline: PathValues,
  prevMeta: ActiveDraftMeta, freshLightIDs?: ReadonlySet<string>,
): ActiveDraftMeta {
  if (!hasPathValues(unkeyed) && !hasPathValues(baseline)) return emptyDraftMeta
  let lightOrigins = prevMeta.lightOrigins
  let reviewItems = prevMeta.reviewItems
  for (const id of intensityIDs(unkeyed, baseline)) {
    const fresh = freshLightIDs?.has(id)
    if (fresh || !lightOrigins?.[id]) {
      const origin = scene && lightOrigin(scene, id)
      if (origin && !sameValue(origin, lightOrigins?.[id])) lightOrigins = { ...lightOrigins, [id]: origin }
    }
    const key = channelKey(id, intensityPath)
    if (fresh) reviewItems = retainEntries(reviewItems, (path) => path !== key)
  }
  const meta = cleanMeta({ lightOrigins, reviewItems }, unkeyed, baseline)
  return sameDraftMeta(meta, prevMeta) ? prevMeta : meta
}

function sameDraftMeta(a: ActiveDraftMeta, b: ActiveDraftMeta): boolean {
  return a.lightOrigins === b.lightOrigins && a.reviewItems === b.reviewItems
}

function withStashedBucket(stashed: StashedDrafts, key: string, bucket?: DraftBucket): StashedDrafts {
  if (stashed[key] === bucket) return stashed
  if (bucket) return { ...stashed, [key]: bucket }
  const { [key]: _, ...rest } = stashed
  return rest
}

function activeBucket(state: DraftState): DraftBucket {
  const { activeDraftMeta: meta, frame, unkeyed, baseline } = state
  return { ...meta, key: activeBucketKey(frame), frame, unkeyed, baseline }
}

function stashActive(state: DraftState): StashedDrafts {
  if (!hasPathValues(state.unkeyed) && !hasPathValues(state.baseline)) return state.stashedDrafts
  const bucket = activeBucket(state)
  return withStashedBucket(state.stashedDrafts, bucket.key, bucket)
}

/** Put an edit made at a captured frame back in the pool, leaving the live frame in place. */
export function draftsAfterFrameEdit(current: DraftState, edited: DraftState): DraftValues {
  if (current.frame === edited.frame) return {
    unkeyed: edited.unkeyed, baseline: edited.baseline,
    activeDraftMeta: edited.activeDraftMeta, stashedDrafts: edited.stashedDrafts,
  }
  const stash = stashActive(edited)
  const stashedDrafts = hasPathValues(current.unkeyed) || hasPathValues(current.baseline)
    ? withStashedBucket(stash, activeBucketKey(current.frame))
    : stash
  return { unkeyed: current.unkeyed, baseline: current.baseline, activeDraftMeta: current.activeDraftMeta, stashedDrafts }
}

function restoreAt(frame: number, stashedDrafts: StashedDrafts): Partial<EditorUI> {
  const key = draftBucketKey(frame)
  const bucket = stashedDrafts[key]
  if (!bucket) return { ...atFrame(frame), activeDraftMeta: emptyDraftMeta, stashedDrafts }
  const { unkeyed, baseline } = bucket
  return {
    frame, unkeyed, baseline, activeDraftMeta: draftMetaOf(bucket),
    stashedDrafts: withStashedBucket(stashedDrafts, key),
  }
}

const clampedFrame = (frame: number) => Math.max(0, Math.min(MAX_TIMELINE_FRAME, Math.round(frame)))
const cameraPatch = (camera?: string | null) => camera ? { cameraView: camera, lastCamera: camera } : {}

export function navigateFrame(
  state: EditorUI,
  targetFrame: number,
  options?: { scene?: Scene; camera?: string | null; activeMarkerID?: string | null },
): Partial<EditorUI> | null {
  if (state.preview || Number.isNaN(targetFrame)) return null
  const frame = clampedFrame(targetFrame)
  const camera = cameraPatch(options?.camera)
  const nextMarker = options?.activeMarkerID !== undefined
    ? options.activeMarkerID
    : options?.scene ? resolveActiveMarkerID(options.scene.timeline.markers, frame, state.activeMarkerID, options.camera ?? state.cameraView) : state.activeMarkerID
  const markerPatch = nextMarker !== state.activeMarkerID ? { activeMarkerID: nextMarker } : {}
  if (state.playing) return { ...stopPlaybackState(state, options?.scene, frame), ...camera, ...markerPatch }
  if (frame !== state.frame) return { ...restoreAt(frame, stashActive(state)), ...camera, ...markerPatch }
  if (!hasPathValues(state.unkeyed) && !hasPathValues(state.baseline) &&
      state.stashedDrafts[draftBucketKey(frame)]) {
    return { ...restoreAt(frame, state.stashedDrafts), ...camera, ...markerPatch }
  }
  return options?.camera || 'activeMarkerID' in markerPatch ? { ...camera, ...markerPatch } : null
}

export function frameNavigation(state: EditorUI, frame: number, camera?: string | null, scene?: Scene): Partial<EditorUI> | null {
  return navigateFrame(state, frame, { scene, camera })
}

export function startPlaybackState(state: EditorUI, scene: Scene, range: { start: number; end: number }): Partial<EditorUI> | null {
  if (state.playing || state.preview || state.modal || state.pickFocus || state.exporting) return null
  const { start, end } = range
  const frame = clampedFrame(state.frame < start || state.frame > end || (!state.loop && state.frame === end) ? start : state.frame)
  const camera = state.followShotCamera ? playbackCameraAt(scene.timeline.markers, scene.objects, null, frame, state.cameraView) : null
  const nextMarker = resolveActiveMarkerID(scene.timeline.markers, frame, state.activeMarkerID, camera ?? state.cameraView)
  const markerPatch = nextMarker !== state.activeMarkerID ? { activeMarkerID: nextMarker } : {}
  return { ...atFrame(frame), playing: true, activeDraftMeta: emptyDraftMeta, stashedDrafts: stashActive(state), ...cameraPatch(camera), ...markerPatch }
}

export function stopPlaybackState(state: EditorUI, scene?: Scene, at = state.frame): Partial<EditorUI> {
  const frame = clampedFrame(Number.isNaN(at) ? state.frame : at)
  if (state.playing) {
    const nextMarker = scene ? resolveActiveMarkerID(scene.timeline.markers, frame, state.activeMarkerID, state.cameraView) : state.activeMarkerID
    return {
      ...restoreAt(frame, state.stashedDrafts),
      playing: false,
      ...(nextMarker !== state.activeMarkerID ? { activeMarkerID: nextMarker } : {}),
    }
  }
  return navigateFrame(state, frame, { scene }) ?? {}
}

/** Find stored, unanimated paths whose base values changed among the supplied candidates. */
export function changedDraftBaselines(prev: Scene, next: Scene, values: PathValues): Record<string, string[]> {
  const changed: Record<string, string[]> = {}
  for (const [id, paths] of Object.entries(values)) {
    const before = prev.objects.find((o) => o.id === id)
    const after = next.objects.find((o) => o.id === id)
    const animation = id === SCENE_TARGET ? next.animation : after?.animation
    const affected = Object.keys(paths).filter((path) => {
      if (animation?.[path]?.keys.length) return false
      if (id === SCENE_TARGET) return !sameValue(sceneBaseValue(prev, path), sceneBaseValue(next, path))
      return before && after && !sameValue(baseValue(before, path), baseValue(after, path))
    })
    if (affected.length) changed[id] = affected
  }
  return changed
}

export function invalidateStashedBaselines(stashed: StashedDrafts, pathsByID: Readonly<Record<string, readonly string[]>>, keepBucket?: string): StashedDrafts {
  let next = stashed
  for (const [key, bucket] of Object.entries(stashed)) {
    if (key === keepBucket) continue
    let baseline = bucket.baseline
    for (const [id, paths] of Object.entries(pathsByID)) baseline = withoutDraftPaths(baseline, id, paths)
    if (baseline === bucket.baseline) continue
    const { unkeyed, frame } = bucket
    next = withStashedBucket(next, key, hasPathValues(unkeyed) || hasPathValues(baseline)
      ? { ...cleanMeta(bucket, unkeyed, baseline), key, frame, unkeyed, baseline } : undefined)
  }
  return next
}

export function reconcileDrafts(
  prevScene: Scene | undefined, nextScene: Scene, state: DraftState, options?: { movedUnits?: readonly string[]; canKeyBone?: DraftBoneCheck },
): { patch: Partial<EditorUI> | null; notices: string[] } {
  const patch: Partial<EditorUI> = {}

  const reconcileBucket = (bucket: DraftBucket, active: boolean): DraftBucket => {
    let { unkeyed, baseline, lightOrigins, reviewItems } = bucket
    const { frame, key } = bucket

    if (!active && prevScene && prevScene !== nextScene) {
      for (const [id, paths] of Object.entries(changedDraftBaselines(prevScene, nextScene, baseline))) {
        baseline = withoutDraftPaths(baseline, id, paths)
      }
    }
    for (const id of intensityIDs(unkeyed, baseline)) {
      const next = lightOrigin(nextScene, id)
      if (!next) continue
      const recorded = lightOrigins?.[id] ?? (prevScene && lightOrigin(prevScene, id))
      const reviewKey = channelKey(id, intensityPath)
      const previous = unkeyed[id]?.[intensityPath]
      const adjusted = normalizeDraftIntensity(previous, recorded, next)
      if (previous !== adjusted.value) unkeyed = withDraftValue(unkeyed, id, intensityPath, adjusted.value)
      if (adjusted.origin && adjusted.origin !== lightOrigins?.[id]) lightOrigins = { ...lightOrigins, [id]: adjusted.origin }
      if (adjusted.review) {
        baseline = withoutDraftPaths(baseline, id, [intensityPath])
        if (previous !== undefined && !sameValue(adjusted.review, reviewItems?.[reviewKey])) {
          reviewItems = { ...reviewItems, [reviewKey]: adjusted.review }
        }
      } else {
        reviewItems = retainEntries(reviewItems, (path) => path !== reviewKey)
        const prior = baseline[id]?.[intensityPath]
        const nextValue = normalizeDraftIntensity(prior, recorded, next).value
        if (nextValue !== prior) baseline = withDraftValue(baseline, id, intensityPath, nextValue)
      }
    }
    const pruned = pruneEdits(nextScene, unkeyed, baseline, options?.canKeyBone)
    unkeyed = pruned.unkeyed
    baseline = pruned.baseline
    if (options?.movedUnits?.length) baseline = forgetUnits(baseline, options.movedUnits)
    const meta = cleanMeta({ lightOrigins, reviewItems }, unkeyed, baseline)
    if (unkeyed === bucket.unkeyed && baseline === bucket.baseline && sameDraftMeta(meta, bucket)) return bucket
    return { ...meta, key, frame, unkeyed, baseline }
  }

  let stashed = state.stashedDrafts
  for (const [key, bucket] of Object.entries(state.stashedDrafts)) {
    const next = reconcileBucket(bucket, false)
    const hasDraft = hasPathValues(next.unkeyed) || hasPathValues(next.baseline)
    if (!hasDraft) stashed = withStashedBucket(stashed, key)
    else if (next !== bucket) stashed = withStashedBucket(stashed, key, next)
  }
  if (!state.playing) {
    const bucket = activeBucket(state)
    const { unkeyed, baseline, ...rest } = reconcileBucket(bucket, true)
    const meta = draftMetaOf(rest)
    if (unkeyed !== state.unkeyed) patch.unkeyed = unkeyed
    if (baseline !== state.baseline) patch.baseline = baseline
    if (!sameDraftMeta(meta, state.activeDraftMeta)) patch.activeDraftMeta = meta
  }
  if (stashed !== state.stashedDrafts) patch.stashedDrafts = stashed
  return { patch: Object.keys(patch).length ? patch : null, notices: [] }
}

export function collectPendingDrafts(
  state: Pick<EditorUI, 'frame' | 'playing' | 'unkeyed' | 'activeDraftMeta' | 'stashedDrafts'>, scene: Scene,
): PendingDraftGroup[] {
  const names = new Map(scene.objects.map((object) => [object.id, object.name]))
  const groups: PendingDraftGroup[] = []
  const collect = (frame: number, bucketKey: string, meta: ActiveDraftMeta, values: PathValues) => {
    const entries: PendingDraftEntry[] = []
    for (const [id, paths] of Object.entries(values)) {
      const target = id === SCENE_TARGET ? '场景' : `「${names.get(id) || '物件'}」`
      for (const [path, value] of Object.entries(paths)) {
        if (value === undefined) continue
        const review = meta.reviewItems?.[channelKey(id, path)]
        entries.push({ id, path, label: `${target}的${channelLabel(path)}`, value, ...(review ? { review } : {}) })
      }
    }
    if (entries.length) groups.push({ ...draftMetaOf(meta), bucketKey, frame, entries })
  }
  if (!state.playing) collect(state.frame, activeBucketKey(state.frame), state.activeDraftMeta, state.unkeyed)
  for (const [key, bucket] of Object.entries(state.stashedDrafts)) collect(bucket.frame, key, bucket, bucket.unkeyed)
  return groups.sort((a, b) => a.frame - b.frame || a.bucketKey.localeCompare(b.bucketKey))
}

const lightTypeLabels: Record<LightType, string> = { area: '面光', directional: '平行光', point: '点光', spot: '聚光' }

export function formatPendingDraftLines(groups: readonly PendingDraftGroup[], _scene: Scene, currentFrame: number): string[] {
  return groups.flatMap((group) => {
    const location = `第 ${group.frame} 帧`
    return group.entries.map(({ label, review }) => {
      const detail = review
        ? `（灯型已从${lightTypeLabels[review.fromType]}改为${lightTypeLabels[review.toType]}，强度待确认）`
        : ''
      const showFrame = groups.length > 1 || group.frame !== currentFrame || !!review
      return showFrame ? `${location} · ${label}${detail}` : label
    })
  })
}

export function removeDraftPaths(
  state: DraftState, bucketKey: string, pathsByID: Readonly<Record<string, readonly string[]>>,
): Partial<EditorUI> {
  const stashed = state.stashedDrafts[bucketKey]
  const active = !stashed && !state.playing && activeBucketKey(state.frame) === bucketKey
  const bucket = stashed ?? (active ? activeBucket(state) : undefined)
  if (!bucket) return {}
  let { unkeyed, baseline } = bucket
  for (const [id, paths] of Object.entries(pathsByID)) {
    unkeyed = withoutDraftPaths(unkeyed, id, paths)
    baseline = withoutDraftPaths(baseline, id, paths)
  }
  if (unkeyed === bucket.unkeyed && baseline === bucket.baseline) return {}
  const { key, frame } = bucket
  const activeDraftMeta = cleanMeta(bucket, unkeyed, baseline)
  if (active) return { unkeyed, baseline, activeDraftMeta }
  const next = hasPathValues(unkeyed) || hasPathValues(baseline) ? { ...activeDraftMeta, key, frame, unkeyed, baseline } : undefined
  return { stashedDrafts: withStashedBucket(state.stashedDrafts, bucketKey, next) }
}

export function restoreDraftEntries(
  state: DraftState, group: PendingDraftGroup, entries: readonly PendingDraftEntry[] = group.entries, scene?: Scene, canKeyBone?: DraftBoneCheck,
): Partial<EditorUI> {
  const key = draftBucketKey(group.frame)
  const stashed = state.stashedDrafts[key]
  const hasActive = hasPathValues(state.unkeyed) || hasPathValues(state.baseline)
  const active = !stashed && !state.playing && state.frame === group.frame
  const meta: ActiveDraftMeta = stashed ?? (active && hasActive ? state.activeDraftMeta : group)
  const baseline = stashed?.baseline ?? (active ? state.baseline : {})
  const previous = stashed?.unkeyed ?? (active ? state.unkeyed : {})
  let unkeyed = previous
  let { reviewItems, lightOrigins } = meta
  for (const entry of entries) {
    const { id, path } = entry
    if (entry.value === undefined || unkeyed[id]?.[path] !== undefined) continue
    if (scene && !pruneEdits(scene, { [id]: { [path]: entry.value } }, {}, canKeyBone).unkeyed[id]) continue
    let value: unknown = entry.value
    let review = entry.review
    if (path === intensityPath) {
      const recorded = group.lightOrigins?.[id]
      const next = scene && lightOrigin(scene, id)
      const reconciled = normalizeDraftIntensity(value, recorded, next, review)
      value = reconciled.value
      review = reconciled.review
      if (reconciled.origin) lightOrigins = { ...lightOrigins, [id]: reconciled.origin }
    }
    unkeyed = withDraftValue(unkeyed, id, path, value)
    const reviewKey = channelKey(id, path)
    if (review) reviewItems = { ...reviewItems, [reviewKey]: review }
  }
  if (unkeyed === previous) return {}
  const activeDraftMeta = draftMetaOf({ reviewItems, lightOrigins })
  if (active) return { unkeyed, activeDraftMeta }
  const bucket = { ...activeDraftMeta, key, frame: stashed?.frame ?? group.frame, unkeyed, baseline }
  return { stashedDrafts: withStashedBucket(state.stashedDrafts, key, bucket) }
}

export function discardDrafts(state: DraftValues & Partial<Pick<EditorUI, 'frame' | 'playing'>>, bucketKey?: string): Partial<EditorUI> {
  const clearBucketUnkeyed = (bucket: DraftBucket): DraftBucket | undefined => {
    if (!hasPathValues(bucket.baseline)) return undefined
    const meta = cleanMeta(bucket, {}, bucket.baseline)
    return { ...meta, key: bucket.key, frame: bucket.frame, unkeyed: {}, baseline: bucket.baseline }
  }
  if (bucketKey === undefined) {
    let stashed: StashedDrafts = {}
    for (const [k, bucket] of Object.entries(state.stashedDrafts)) {
      const kept = clearBucketUnkeyed(bucket)
      if (kept) stashed = withStashedBucket(stashed, k, kept)
    }
    const activeMeta = hasPathValues(state.baseline)
      ? cleanMeta(state.activeDraftMeta, {}, state.baseline)
      : emptyDraftMeta
    return { unkeyed: {}, activeDraftMeta: activeMeta, stashedDrafts: stashed }
  }
  const stashedBucket = state.stashedDrafts[bucketKey]
  if (stashedBucket) return { stashedDrafts: withStashedBucket(state.stashedDrafts, bucketKey, clearBucketUnkeyed(stashedBucket)) }
  const { activeDraftMeta: meta, frame } = state
  const key = frame !== undefined ? activeBucketKey(frame) : null
  if (!state.playing && (bucketKey === key || (key === null && /^frame:\d+$/.test(bucketKey))) && hasPathValues(state.unkeyed)) {
    const activeMeta = hasPathValues(state.baseline)
      ? cleanMeta(meta, {}, state.baseline)
      : emptyDraftMeta
    return { unkeyed: {}, activeDraftMeta: activeMeta }
  }
  return {}
}

export function discardActiveDraftPath(state: DraftState, id: string, path: string): Partial<EditorUI> {
  if (state.playing || state.unkeyed[id]?.[path] === undefined) return {}
  const unkeyed = withoutDraftPaths(state.unkeyed, id, [path])
  if (unkeyed === state.unkeyed) return {}
  return { unkeyed, activeDraftMeta: cleanMeta(state.activeDraftMeta, unkeyed, state.baseline) }
}

export type DraftPathDelta = {
  bucketKey: string
  frame: number
  meta: ActiveDraftMeta
  beforeMeta?: ActiveDraftMeta
  afterMeta?: ActiveDraftMeta
  id: string
  path: string
  before: unknown
  after: unknown
  baselineChange?: { before: unknown; after: unknown }
}

export type DraftHistoryStep = { label: string; order: number; coupledID?: string; deltas: readonly DraftPathDelta[] }
export type DraftHistory = {
  undo: DraftHistoryStep[]
  redo: DraftHistoryStep[]
  // Hold in-flight reversals even if a later edit clears the redo stack.
  pendingCoupled?: Readonly<Record<string, DraftHistoryStep>>
  // Hold unconfirmed coupled writes even if later local drafts push them past the undo cap.
  unconfirmedCoupled?: Readonly<Record<string, DraftHistoryStep>>
}

export const emptyDraftHistory = (): DraftHistory => ({ undo: [], redo: [] })

function draftBuckets(state: DraftState): StashedDrafts {
  return state.playing ? state.stashedDrafts : stashActive(state)
}

export function diffDraftDeltas(before: DraftState, after: DraftState, includeBaselines = false): DraftPathDelta[] {
  const old = draftBuckets(before)
  const next = draftBuckets(after)
  const deltas: DraftPathDelta[] = []
  for (const bucketKey of new Set([...Object.keys(old), ...Object.keys(next)])) {
    const from = old[bucketKey]
    const to = next[bucketKey]
    if (from?.unkeyed === to?.unkeyed && (!includeBaselines || from?.baseline === to?.baseline)) continue
    const bucket = to ?? from
    for (const id of new Set([...Object.keys(from?.unkeyed ?? {}), ...Object.keys(to?.unkeyed ?? {}), ...Object.keys(includeBaselines ? from?.baseline ?? {} : {}), ...Object.keys(includeBaselines ? to?.baseline ?? {} : {})])) {
      const a = from?.unkeyed[id]
      const b = to?.unkeyed[id]
      const fromBase = includeBaselines ? from?.baseline[id] : undefined
      const toBase = includeBaselines ? to?.baseline[id] : undefined
      for (const path of new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {}), ...Object.keys(fromBase ?? {}), ...Object.keys(toBase ?? {})])) {
        const baselineChange = sameValue(fromBase?.[path], toBase?.[path]) ? undefined : { before: fromBase?.[path], after: toBase?.[path] }
        if (sameValue(a?.[path], b?.[path]) && !baselineChange) continue
        deltas.push({
          bucketKey, frame: bucket.frame, meta: draftMetaOf(bucket), id, path,
          before: a?.[path], after: b?.[path], baselineChange,
          beforeMeta: from && draftMetaOf(from), afterMeta: to && draftMetaOf(to),
        })
      }
    }
  }
  return deltas
}

export function applyDraftDeltas(
  state: DraftState, deltas: readonly DraftPathDelta[], direction: 'undo' | 'redo', scene?: Scene, canKeyBone?: DraftBoneCheck, stayAtFrame = false,
): Partial<EditorUI> {
  let stashed = draftBuckets(state)
  let target: { key: string; frame: number } | undefined
  const activeKey = activeBucketKey(state.frame)
  for (const delta of deltas) {
    const { id, path } = delta
    const rawValue = direction === 'undo' ? delta.before : delta.after
    const rawExpected = direction === 'undo' ? delta.after : delta.before
    const source = (direction === 'undo' ? delta.beforeMeta : delta.afterMeta) ?? delta.meta
    const targetMeta = (direction === 'undo' ? delta.afterMeta : delta.beforeMeta) ?? delta.meta
    const reviewKey = channelKey(id, path)
    const nextLight = path === intensityPath && scene ? lightOrigin(scene, id) : undefined
    const normalized = path === intensityPath
      ? normalizeDraftIntensity(rawValue, source.lightOrigins?.[id], nextLight, source.reviewItems?.[reviewKey])
      : { value: rawValue }
    const { value } = normalized
    const expected = path === intensityPath
      ? normalizeDraftIntensity(rawExpected, targetMeta.lightOrigins?.[id], nextLight).value
      : rawExpected
    const key = draftBucketKey(delta.frame)
    const bucket = stashed[key]
    const meta = bucket ?? source
    const frame = bucket?.frame ?? delta.frame
    if (value !== undefined && scene) {
      if (pruneEdits(scene, { [id]: { [path]: value } }, {}, canKeyBone).unkeyed[id]?.[path] === undefined) continue
    }
    if (!sameValue(bucket?.unkeyed[id]?.[path], expected)) continue
    let baseline = bucket?.baseline ?? {}
    if (delta.baselineChange) {
      const expectedBase = direction === 'undo' ? delta.baselineChange.after : delta.baselineChange.before
      const restoredBase = direction === 'undo' ? delta.baselineChange.before : delta.baselineChange.after
      if (sameValue(baseline[id]?.[path], expectedBase)) {
        baseline = restoredBase === undefined ? withoutDraftPaths(baseline, id, [path]) : withDraftValue(baseline, id, path, restoredBase)
      }
    }
    let unkeyed = bucket?.unkeyed ?? {}
    unkeyed = value === undefined ? withoutDraftPaths(unkeyed, id, [path]) : withDraftValue(unkeyed, id, path, value)
    let reviewItems = retainEntries(meta.reviewItems, (reviewItemKey) => reviewItemKey !== reviewKey)
    if (value !== undefined && normalized.review) reviewItems = { ...reviewItems, [reviewKey]: normalized.review }
    const lightOrigins = value !== undefined && normalized.origin
      ? { ...meta.lightOrigins, [id]: normalized.origin } : meta.lightOrigins
    const nextMeta = cleanMeta({ reviewItems, lightOrigins }, unkeyed, baseline)
    stashed = withStashedBucket(stashed, key, hasPathValues(unkeyed) || hasPathValues(baseline)
      ? { ...nextMeta, key, frame, unkeyed, baseline } : undefined)
    if (!target || key === activeKey) target = { key, frame }
  }
  if (!target) return {}
  if (stayAtFrame && state.playing) return { stashedDrafts: stashed }
  return stayAtFrame ? restoreAt(state.frame, stashed)
    : { ...restoreAt(target.frame, stashed), playing: false }
}

export function pushDraftHistory(
  history: DraftHistory, label: string, order: number, deltas: readonly DraftPathDelta[], limit = 60, coupledID?: string,
): DraftHistory {
  if (!deltas.length) return history
  const step: DraftHistoryStep = { label, order, deltas, ...(coupledID && { coupledID }) }
  return {
    ...history,
    undo: [...history.undo, step].slice(-limit),
    redo: [],
    ...(coupledID && { unconfirmedCoupled: { ...history.unconfirmedCoupled, [coupledID]: step } }),
  }
}

export function evictedCoupledIDs(before: DraftHistory, after: DraftHistory): string[] {
  const kept = new Set(after.undo.map((step) => step.coupledID).filter((id): id is string => !!id))
  return before.undo.flatMap((step) => (step.coupledID && !kept.has(step.coupledID) ? [step.coupledID] : []))
}

export function pruneDraftHistoryPaths(history: DraftHistory, bucketKey: string, pathsByID: Readonly<Record<string, readonly string[]>>, throughOrder = Infinity): DraftHistory {
  const prune = (steps: DraftHistoryStep[]) => steps.flatMap((step) => {
    if (step.order > throughOrder) return [step]
    const deltas = step.deltas.filter(({ bucketKey: key, id, path }) => key !== bucketKey || !pathsByID[id]?.includes(path))
    return deltas.length ? [{ ...step, deltas }] : []
  })
  return { ...history, undo: prune(history.undo), redo: prune(history.redo) }
}

export function nextHistoryTarget(direction: 'undo' | 'redo', serverOrder: number | null, draftOrder?: number): 'server' | 'draft' | null {
  if (serverOrder === null) return draftOrder === undefined ? null : 'draft'
  if (draftOrder === undefined) return 'server'
  return (direction === 'undo' ? serverOrder > draftOrder : serverOrder < draftOrder) ? 'server' : 'draft'
}

type PrunedBucket = { bucket: DraftBucket; intents: Set<string> }

/** Remembers only the paths an optimistic projection removed. */
export class OptimisticDraftPrunes {
  private pruned: PrunedBucket[] = []
  private readonly canKeyBone?: DraftBoneCheck

  constructor(canKeyBone?: DraftBoneCheck) {
    this.canKeyBone = canKeyBone
  }

  confirm(id: string) {
    this.pruned = this.pruned.filter((record) => {
      record.intents.delete(id)
      return record.intents.size > 0
    })
  }

  clear() {
    this.pruned = []
  }

  forgetEdited(deltas: readonly DraftPathDelta[]) {
    if (!this.pruned.length) return
    for (const { bucketKey, id, path } of deltas) {
      for (const { bucket } of this.pruned) {
        if (bucket.key !== bucketKey) continue
        bucket.unkeyed = withoutDraftPaths(bucket.unkeyed, id, [path])
        bucket.baseline = withoutDraftPaths(bucket.baseline, id, [path])
      }
    }
    this.pruned = this.pruned.filter(({ bucket }) => hasPathValues(bucket.unkeyed) || hasPathValues(bucket.baseline))
  }

  capture(before: DraftState, after: DraftState, scene: Scene, ids: readonly string[]) {
    if (!ids.length) return
    const next = draftBuckets(after)
    for (const old of Object.values(draftBuckets(before))) {
      const remaining = next[old.key]
      const removed = (from: PathValues, to: PathValues = {}): PathValues => {
        let values: PathValues = {}
        for (const [id, paths] of Object.entries(from)) {
          for (const [path, value] of Object.entries(paths)) {
            if (value !== undefined && to[id]?.[path] === undefined) values = withDraftValue(values, id, path, value)
          }
        }
        return values
      }
      // Recover structural pruning only. A stale baseline from a base-value edit stays invalid.
      const legal = pruneEdits(scene, old.unkeyed, old.baseline, this.canKeyBone)
      const unkeyed = removed(removed(old.unkeyed, legal.unkeyed), remaining?.unkeyed)
      const baseline = removed(removed(old.baseline, legal.baseline), remaining?.baseline)
      if (hasPathValues(unkeyed) || hasPathValues(baseline)) {
        this.pruned.push({ bucket: { ...old, unkeyed, baseline }, intents: new Set(ids) })
      }
    }
  }

  restore(state: DraftState, scene: Scene, queued: ReadonlySet<string>): Partial<EditorUI> {
    if (!this.pruned.length) return {}
    const stashedBefore = draftBuckets(state)
    let stashed = stashedBefore
    const failed = (ids: Set<string>) => [...ids].some((id) => !queued.has(id))
    const pending = (ids: Set<string>) => [...ids].some((id) => queued.has(id))
    const merge = (bucket: DraftBucket) => {
      const live = stashed[bucket.key]
      let unkeyed = live?.unkeyed ?? {}
      let baseline = live?.baseline ?? {}
      let meta = draftMetaOf(live ?? bucket)
      for (const [id, paths] of Object.entries(bucket.unkeyed)) {
        for (const [path, value] of Object.entries(paths)) {
          if (unkeyed[id]?.[path] !== undefined) continue
          unkeyed = withDraftValue(unkeyed, id, path, value)
          const key = channelKey(id, path)
          if (bucket.reviewItems?.[key]) meta = { ...meta, reviewItems: { ...meta.reviewItems, [key]: bucket.reviewItems[key] } }
          if (path === intensityPath && bucket.lightOrigins?.[id]) meta = { ...meta, lightOrigins: { ...meta.lightOrigins, [id]: bucket.lightOrigins[id] } }
        }
      }
      for (const [id, paths] of Object.entries(bucket.baseline)) {
        for (const [path, value] of Object.entries(paths)) {
          if (baseline[id]?.[path] !== undefined || unkeyed[id]?.[path] !== undefined) continue
          baseline = withDraftValue(baseline, id, path, value)
          if (path === intensityPath && bucket.lightOrigins?.[id]) meta = { ...meta, lightOrigins: { ...meta.lightOrigins, [id]: bucket.lightOrigins[id] } }
        }
      }
      if (hasPathValues(unkeyed) || hasPathValues(baseline)) {
        stashed = withStashedBucket(stashed, bucket.key, { ...meta, key: bucket.key, frame: bucket.frame, unkeyed, baseline })
      }
    }
    this.pruned = this.pruned.filter(({ bucket, intents }) => {
      if (!failed(intents)) return true
      const legal = pruneEdits(scene, bucket.unkeyed, bucket.baseline, this.canKeyBone)
      merge({ ...bucket, ...legal })
      for (const [id, paths] of Object.entries(legal.unkeyed)) {
        bucket.unkeyed = withoutDraftPaths(bucket.unkeyed, id, Object.keys(paths))
      }
      for (const [id, paths] of Object.entries(legal.baseline)) {
        bucket.baseline = withoutDraftPaths(bucket.baseline, id, Object.keys(paths))
      }
      return pending(intents) && (hasPathValues(bucket.unkeyed) || hasPathValues(bucket.baseline))
    })
    if (stashed === stashedBefore) return {}
    if (state.playing) return { stashedDrafts: stashed }
    return restoreAt(state.frame, stashed)
  }
}

export function prioritizePanel(state: Pick<EditorUI, 'panelOrder'>, panel: CompetingPanel): Pick<EditorUI, 'panelOrder' | 'lastOpened'> {
  return { panelOrder: promotePanel(state.panelOrder, panel), lastOpened: panel }
}

export function readAutoKey(): boolean {
  try {
    return localStorage.getItem(autoKeyKey) === 'on'
  } catch {
    return false
  }
}

export function writeAutoKey(on: boolean) {
  try {
    localStorage.setItem(autoKeyKey, on ? 'on' : 'off')
  } catch {
    // Only a preference of this browser.
  }
}

export function createEditorStore(device: DevicePreference, saved: SavedView | null = null) {
  const store = createStore<EditorUI>(() => ({
    selection: saved?.selection ?? emptySelection,
    tool: saved?.tool ?? 'box',
    toolbar: saved?.toolbar ?? true,
    sidebar: saved?.sidebar ?? true,
    sidebarTab: saved?.sidebarTab ?? 'outliner',
    bottomOpen: saved?.bottomOpen ?? true,
    bottomTab: saved?.bottomTab ?? (saved?.sidebarTab === 'assets' ? 'assets' : 'timeline'),
    panelOrder: ['left', 'agent', 'drawer'],
    lastOpened: 'left',
    propertiesTab: 'environment',
    sceneTab: 'environment',
    backend: null,
    trace: null,
    probesWarming: false,
    shadowFallbackNote: false,
    finalGatherFallbackNote: false,
    sharedTraceFallbackNote: false,
    popup: null,
    sheet: false,
    history: saved?.history ?? false,
    code: null,
    preview: null,
    modal: null,
    boxing: false,
    notice: '',
    noticeLevel: 'info',
    noticeSeq: 0,
    device,
    guessed: null,
    ortho: saved?.camera?.ortho ?? false,
    confirmClose: false,
    cameraView: null,
    lastCamera: saved?.lastCamera ?? null,
    viewBack: null,
    guides: saved?.guides ?? [],
    showOverlays: saved?.showOverlays ?? true,
    pickFocus: null,
    exporting: false,
    dofPreview: false,
    display: saved?.display ?? null,
    ...(saved?.viewEngine ? { viewEngine: saved.viewEngine } : {}),
    wireBack: saved?.wireBack ?? 'solid',
    faceEdit: null,
    poseMode: null,
    poseTool: 'select',
    faceTool: 'pick',
    npanelOpen: false,
    dopeFocus: null,
    outlinerFocus: null,
    wheel: closedWheel,
    frame: 0,
    activeMarkerID: null,
    playing: false,
    playbackTick: 0,
    loop: true,
    followShotCamera: true,
    dopeMode: saved?.dopeMode ?? 'dopesheet',
    mutedChannels: new Set(),
    activeDraftMeta: emptyDraftMeta,
    stashedDrafts: {},
    unkeyed: {},
    autoKey: readAutoKey(),
    baseline: {},
  }))

  // The existing editor passes both tab fields with the broader PropertiesTab
  // type. Keep that caller working while keeping the remembered scene tab valid.
  type Patch = Partial<EditorUI> | { propertiesTab: PropertiesTab; sceneTab: PropertiesTab }
  function setState(...args:
    | [next: Patch | ((state: EditorUI) => Partial<EditorUI>), replace?: false]
    | [next: EditorUI | ((state: EditorUI) => EditorUI), replace: true]
  ) {
    if (args[1]) return store.setState(args[0], true)
    const next = args[0]
    store.setState((state) => {
      const { sceneTab, ...patch } = typeof next === 'function' ? next(state) : next
      return {
        ...patch,
        ...(sceneTab && isSceneTab(sceneTab) ? { sceneTab } : {}),
        ...('poseMode' in patch && patch.poseMode === null ? { poseTool: 'select' } : {}),
        ...('faceEdit' in patch && patch.faceEdit === null ? { faceTool: 'pick' } : {}),
      }
    })
  }
  return { ...store, setState }
}

/**
 * The properties tab once the selection changes (R2 design「属性区选项卡」):
 * selecting where nothing was selected shows the object; clearing the
 * selection from an object tab goes back to the last scene tab. Switching
 * objects keeps the current tab when the new object supports it.
 */
export function tabAfterSelection(
  ui: Pick<EditorUI, 'propertiesTab' | 'sceneTab'>,
  had: boolean,
  has: boolean,
  active?: SceneObject,
  model?: SceneModel,
  faceEdit?: FaceEdit | null,
  locked = active?.locked ?? false,
): PropertiesTab {
  if (!had && has) return 'object'
  if (had && isObjectTab(ui.propertiesTab)) {
    if (!has) return ui.sceneTab
    if (active && !tabAvailability(active, model, faceEdit, locked)[ui.propertiesTab].enabled) return 'object'
  }
  return ui.propertiesTab
}

/** The shading shown: the one chosen here, or the scene's suggested look. */
export function displayOf(ui: Pick<EditorUI, 'display'>, render: { mode: string } | undefined): DisplayMode {
  return ui.display ?? (render?.mode === 'lit' ? 'rendered' : 'solid')
}

/** Shift+Z: wireframe and back to the mode before it. */
export function toggleWireframe(ui: Pick<EditorUI, 'wireBack'>, shown: DisplayMode): Pick<EditorUI, 'display' | 'wireBack'> {
  return shown === 'wireframe' ? { display: ui.wireBack, wireBack: ui.wireBack } : { display: 'wireframe', wireBack: shown }
}

export type EditorStore = ReturnType<typeof createEditorStore>

/** Which keymap context applies now; the innermost layer wins. */
export function contextOf(ui: EditorUI): Context {
  if (ui.modal) return 'modal'
  if (ui.popup || ui.exporting || ui.sheet || ui.confirmClose) return 'menu'
  if (ui.boxing) return 'boxselect'
  if (ui.preview) return 'preview'
  if (ui.wheel.phase !== 'closed') return 'menu'
  if (ui.faceEdit) return 'faceedit'
  if (ui.poseMode) return 'pose'
  return 'idle'
}

/** The mode the editor is in: edit mode is face edit. */
export const modeOf = (ui: Pick<EditorUI, 'faceEdit' | 'poseMode'>): Mode => (ui.faceEdit ? 'edit' : ui.poseMode ? 'pose' : 'object')

function withoutCoupledRecord(
  record: Readonly<Record<string, DraftHistoryStep>> | undefined,
  coupledID: string,
): Readonly<Record<string, DraftHistoryStep>> | undefined {
  if (!record || !(coupledID in record)) return record
  const { [coupledID]: _, ...rest } = record
  return Object.keys(rest).length ? rest : undefined
}

function withCoupledMaps(
  undo: DraftHistoryStep[],
  redo: DraftHistoryStep[],
  pendingCoupled?: Readonly<Record<string, DraftHistoryStep>>,
  unconfirmedCoupled?: Readonly<Record<string, DraftHistoryStep>>,
): DraftHistory {
  return {
    undo,
    redo,
    ...(pendingCoupled && { pendingCoupled }),
    ...(unconfirmedCoupled && { unconfirmedCoupled }),
  }
}

function rebaseSuccessorsAfterRollback(remaining: DraftHistoryStep[], step: DraftHistoryStep): DraftHistoryStep[] {
  const next = [...remaining]
  const deltas = [...step.deltas]
  for (let i = 0; i < next.length; i++) {
    const successor = next[i]
    if (successor.order <= step.order || !deltas.length) continue
    next[i] = {
      ...successor,
      deltas: successor.deltas.map((delta) => {
        const index = deltas.findIndex((prior) => prior.bucketKey === delta.bucketKey &&
          prior.id === delta.id && prior.path === delta.path && sameValue(prior.after, delta.before))
        if (index < 0) return delta
        const [prior] = deltas.splice(index, 1)
        return { ...delta, before: prior.before, beforeMeta: prior.beforeMeta }
      }),
    }
  }
  return next
}

/** Move the local half when its matching server step moves, or discard a refused write. */
export function settleCoupledDraft(
  history: DraftHistory, coupledID: string, event: CoupledDraftEvent,
  state: DraftState, scene?: Scene, canKeyBone?: DraftBoneCheck,
): { history: DraftHistory; patch?: Partial<EditorUI> } {
  if (event === 'saved') {
    const unconfirmed = withoutCoupledRecord(history.unconfirmedCoupled, coupledID)
    if (unconfirmed === history.unconfirmedCoupled) return { history }
    return { history: withCoupledMaps(history.undo, history.redo, history.pendingCoupled, unconfirmed) }
  }
  const pending = history.pendingCoupled?.[coupledID]
  if (event === 'confirm' || event === 'undoRejected' || event === 'redoRejected' || event === 'redoInvalidated') {
    if (!pending) return { history }
    const remainingPending = withoutCoupledRecord(history.pendingCoupled, coupledID)
    if (event === 'confirm') return { history: withCoupledMaps(history.undo, history.redo, remainingPending, history.unconfirmedCoupled) }
    if (event === 'redoInvalidated') {
      const patch = applyDraftDeltas(state, pending.deltas, 'undo', scene, canKeyBone, true)
      const remainingUndo = rebaseSuccessorsAfterRollback(history.undo.filter((entry) => entry.coupledID !== coupledID), pending)
      return { history: withCoupledMaps(remainingUndo, history.redo, remainingPending, history.unconfirmedCoupled), patch }
    }
    const from = event === 'undoRejected' ? 'redo' : 'undo'
    const to = from === 'redo' ? 'undo' : 'redo'
    const patch = applyDraftDeltas(state, pending.deltas, from, scene, canKeyBone, true)
    const prunedFrom = history[from].filter((entry) => entry.coupledID !== coupledID)
    const restored = [...history[to], pending].sort((a, b) => to === 'undo' ? a.order - b.order : b.order - a.order)
    const undo = from === 'undo' ? prunedFrom : restored
    const redo = from === 'redo' ? prunedFrom : restored
    return { history: withCoupledMaps(undo, redo, remainingPending, history.unconfirmedCoupled), patch }
  }
  if (event === 'forget') {
    return {
      history: withCoupledMaps(
        history.undo.filter((entry) => entry.coupledID !== coupledID),
        history.redo.filter((entry) => entry.coupledID !== coupledID),
        withoutCoupledRecord(history.pendingCoupled, coupledID),
        withoutCoupledRecord(history.unconfirmedCoupled, coupledID),
      ),
    }
  }
  const from = event === 'redo' ? 'redo' : 'undo'
  const to = from === 'undo' ? 'redo' : 'undo'
  const step = history[from].find((entry) => entry.coupledID === coupledID) ??
    (event === 'rollback' ? history.unconfirmedCoupled?.[coupledID] : undefined)
  const unconfirmed = event === 'rollback' ? withoutCoupledRecord(history.unconfirmedCoupled, coupledID) : history.unconfirmedCoupled
  if (!step) {
    if (unconfirmed === history.unconfirmedCoupled) return { history }
    return { history: withCoupledMaps(history.undo, history.redo, history.pendingCoupled, unconfirmed) }
  }
  const patch = applyDraftDeltas(state, step.deltas, from, scene, canKeyBone, event === 'rollback')
  const remaining = history[from].filter((entry) => entry.coupledID !== coupledID)
  if (event === 'rollback') {
    // A later edit on the same path can survive the refusal. Its undo must
    // restore the value before the refused step, rather than resurrect it.
    return { history: withCoupledMaps(rebaseSuccessorsAfterRollback(remaining, step), history.redo, history.pendingCoupled, unconfirmed), patch }
  }
  const ordered = [...history[to], step].sort((a, b) => to === 'undo' ? a.order - b.order : b.order - a.order)
  const undo = from === 'undo' ? remaining : ordered
  const redo = from === 'redo' ? remaining : ordered
  return {
    history: withCoupledMaps(undo, redo, { ...history.pendingCoupled, [coupledID]: step }, unconfirmed),
    patch,
  }
}

export function pendingPosePaths(id: string, state: Pick<DraftState, 'unkeyed' | 'baseline'>): string[] {
  return [...new Set([...Object.keys(state.unkeyed[id] ?? {}), ...Object.keys(state.baseline[id] ?? {})])]
    .filter((path) => path.startsWith('pose.'))
}
