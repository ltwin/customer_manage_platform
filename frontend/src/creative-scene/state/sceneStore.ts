import type { CoupledDraftEvent } from './undo.ts'
import { createStore } from 'zustand/vanilla'
import type { Scene, SceneObject } from '../api.ts'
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
import { forgetUnits, pruneEdits, shotTitle, withDraftValue, withoutDraftPaths } from '../timeline/keys.ts'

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
export type MenuKind = 'add' | 'select' | 'object' | 'pose' | 'face' | 'view' | 'display'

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

export type Popup =
  | { kind: 'menu'; menu: MenuKind; x: number; y: number; targetID?: string }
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
export type ObjectTab = 'object' | 'data' | 'pose' | 'material'
export type PropertiesTab = SceneTab | ObjectTab
export const isSceneTab = (tab: PropertiesTab): tab is SceneTab => tab === 'render' || tab === 'output' || tab === 'environment'
export const isObjectTab = (tab: PropertiesTab): tab is ObjectTab => !isSceneTab(tab)

export type BottomTab = 'timeline' | 'assets' | 'poses'
export type TabAvailability = Record<ObjectTab, { enabled: boolean; reason?: string }>

export function tabAvailability(active: SceneObject | undefined, model: SceneModel | undefined, faceEdit?: FaceEdit | null): TabAvailability {
  const selectionHint = '选中物件后在这里调整'
  const availability = (enabled: boolean, reason: string) => enabled ? { enabled } : { enabled, reason }
  return {
    object: availability(!!active, selectionHint),
    data: availability(!!active && active.kind !== 'group', active ? '空组不包含物件数据' : selectionHint),
    pose: availability(!!active && modesFor(active, model).includes('pose'), '选中带骨骼的角色可查看或编辑姿态'),
    material: availability(
      !!faceEdit || (!!active && (active.kind === 'primitive' || active.kind === 'model_instance')),
      active ? '此物件类型不包含材质槽' : selectionHint,
    ),
  }
}

/** The viewport's renderer, for the render tab to show. */
export type Backend = { kind: 'webgpu' | 'webgl2'; compatibility: boolean }

/** A revision from the history list, with the models its snapshot names. */
export type Preview = { revision: string; scene: Scene; models: Record<string, SceneModel>; compare?: { runID: string; viewLock: CompareViewLock } }

export type DopeMode = 'summary' | 'dopesheet'
export type DraftBoneCheck = (object: SceneObject, bone: string) => boolean
type LightOrigin = { type: LightType; area?: number }
type LightType = NonNullable<SceneObject['light']>['type']
export type DraftReviewReason = { kind: 'light-type-changed'; fromType: LightType; toType: LightType }
export type ActiveDraftMeta = {
  markerID: string | null
  detachedShot?: { name: string; originalFrame: number }
  reviewItems?: Readonly<Record<string, DraftReviewReason>>
  freeFrame?: boolean
  lightOrigins?: Readonly<Record<string, LightOrigin>>
}
export type DraftBucket = ActiveDraftMeta & { key: string; frame: number; unkeyed: PathValues; baseline: PathValues }
export type StashedDrafts = Readonly<Record<string, DraftBucket>>
export type PendingDraftEntry = { id: string; path: string; label: string; value: unknown; review?: DraftReviewReason }
export type PendingDraftGroup = ActiveDraftMeta & {
  bucketKey: string
  frame: number
  entries: PendingDraftEntry[]
  markerName?: string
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
  playing: boolean
  loop: boolean
  followShotCamera: boolean
  linkShotKeys: boolean
  dopeMode: DopeMode
  mutedChannels: ReadonlySet<string>
  activeDraftMeta: ActiveDraftMeta
  stashedDrafts: StashedDrafts
  /** 已改未记录: values of keyed properties changed here without a key, by object and path; never saved. */
  unkeyed: PathValues
  /** 自动关键帧: a change to a keyed property writes a key at the current frame. Kept per browser, off by default. */
  autoKey: boolean
  /**
   * 首次插帧的基线 (Epic design): the value a property had before it was first
   * changed here without a channel, by object and path, for the first key to
   * keep in the other shots.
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

const emptyDraftMeta: ActiveDraftMeta = { markerID: null }
const intensityPath = 'light.intensity'
// A detached draft keeps its original bucket identity when it becomes active.
const detachedKey = Symbol('detached draft key')
type DetachedShot = NonNullable<ActiveDraftMeta['detachedShot']> & { [detachedKey]?: string }

export const draftBucketKey = (frame: number, markerID: string | null): string =>
  markerID ? `shot:${markerID}` : `frame:${frame}`

export function activeBucketKey(frame: number, { markerID, detachedShot }: ActiveDraftMeta): string {
  if (detachedShot) {
    return (detachedShot as DetachedShot)[detachedKey] ?? `detached:${detachedShot.name}@${detachedShot.originalFrame}`
  }
  return draftBucketKey(frame, markerID)
}

function withDetachedKey(shot: NonNullable<ActiveDraftMeta['detachedShot']>, key: string): DetachedShot {
  if ((shot as DetachedShot)[detachedKey] === key) return shot
  return Object.defineProperty({ ...shot }, detachedKey, { value: key })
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

function draftMetaOf({ markerID, freeFrame, detachedShot, reviewItems, lightOrigins }: ActiveDraftMeta): ActiveDraftMeta {
  return {
    markerID,
    ...(freeFrame ? { freeFrame } : {}),
    ...(detachedShot ? { detachedShot } : {}),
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
  return draftMetaOf({ ...meta, reviewItems, lightOrigins })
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
  scene: Scene | undefined, frame: number, unkeyed: PathValues, baseline: PathValues,
  prevMeta: ActiveDraftMeta, freshLightIDs?: ReadonlySet<string>,
): ActiveDraftMeta {
  if (!hasPathValues(unkeyed) && !hasPathValues(baseline)) return emptyDraftMeta
  const owner = prevMeta.markerID || prevMeta.detachedShot || prevMeta.freeFrame
    ? prevMeta : { markerID: scene?.timeline.markers.find((m) => m.frame === frame)?.id ?? null }
  const freeFrame = owner.freeFrame || (!owner.markerID && !owner.detachedShot) || undefined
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
  const meta = cleanMeta({ ...owner, freeFrame, lightOrigins, reviewItems }, unkeyed, baseline)
  return sameDraftMeta(meta, prevMeta) ? prevMeta : meta
}

function sameDraftMeta(a: ActiveDraftMeta, b: ActiveDraftMeta): boolean {
  return a.markerID === b.markerID && a.freeFrame === b.freeFrame && a.detachedShot === b.detachedShot &&
    a.lightOrigins === b.lightOrigins && a.reviewItems === b.reviewItems
}

function withStashedBucket(stashed: StashedDrafts, key: string, bucket?: DraftBucket): StashedDrafts {
  if (stashed[key] === bucket) return stashed
  if (bucket) return { ...stashed, [key]: bucket }
  const { [key]: _, ...rest } = stashed
  return rest
}

function activeBucket(state: DraftState): DraftBucket {
  const { activeDraftMeta: meta, frame, unkeyed, baseline } = state
  return { ...meta, key: activeBucketKey(frame, meta), frame, unkeyed, baseline }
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
    ? withStashedBucket(stash, activeBucketKey(current.frame, current.activeDraftMeta))
    : stash
  return { unkeyed: current.unkeyed, baseline: current.baseline, activeDraftMeta: current.activeDraftMeta, stashedDrafts }
}

function restoreAt(frame: number, stashedDrafts: StashedDrafts, scene?: Scene, bucketKey?: string): Partial<EditorUI> {
  const marker = scene?.timeline.markers.find((m) => m.frame === frame)
  const buckets = Object.values(stashedDrafts).filter((bucket) => bucket.frame === frame)
  const bucket = bucketKey !== undefined ? buckets.find((candidate) => candidate.key === bucketKey) : (marker && buckets.find((candidate) => candidate.markerID === marker.id))
    ?? buckets.find((candidate) => candidate.markerID)
    ?? buckets.find((candidate) => candidate.key === draftBucketKey(frame, null))
    ?? buckets.find((candidate) => candidate.detachedShot)
  if (!bucket) return { ...atFrame(frame), activeDraftMeta: emptyDraftMeta, stashedDrafts }
  const { key, frame: _, unkeyed, baseline, ...meta } = bucket
  if (meta.detachedShot) meta.detachedShot = withDetachedKey(meta.detachedShot, key)
  return {
    frame, unkeyed, baseline, activeDraftMeta: meta,
    stashedDrafts: withStashedBucket(stashedDrafts, key),
  }
}

const clampedFrame = (frame: number) => Math.max(0, Math.min(MAX_TIMELINE_FRAME, Math.round(frame)))
const cameraPatch = (camera?: string | null) => camera ? { cameraView: camera, lastCamera: camera } : {}

export function navigateFrame(state: EditorUI, targetFrame: number, options?: { scene?: Scene; camera?: string | null; bucketKey?: string }): Partial<EditorUI> | null {
  if (state.preview || Number.isNaN(targetFrame)) return null
  const frame = clampedFrame(targetFrame)
  const camera = cameraPatch(options?.camera)
  const bucketKey = options?.bucketKey
  if (bucketKey && state.stashedDrafts[bucketKey]?.frame === frame) {
    return { ...restoreAt(frame, state.playing ? state.stashedDrafts : stashActive(state), options?.scene, bucketKey), playing: false, ...camera }
  }
  if (state.playing) return { ...stopPlaybackState(state, options?.scene, frame), ...camera }
  if (frame !== state.frame) return { ...restoreAt(frame, stashActive(state), options?.scene), ...camera }
  if (!hasPathValues(state.unkeyed) && !hasPathValues(state.baseline) &&
      Object.values(state.stashedDrafts).some((bucket) => bucket.frame === frame)) {
    return { ...restoreAt(frame, state.stashedDrafts, options?.scene), ...camera }
  }
  return options?.camera ? camera : null
}

export function frameNavigation(state: EditorUI, frame: number, camera?: string | null, scene?: Scene): Partial<EditorUI> | null {
  return navigateFrame(state, frame, { scene, camera })
}

export function startPlaybackState(state: EditorUI, scene: Scene, range: { start: number; end: number }): Partial<EditorUI> | null {
  if (state.playing || state.preview || state.modal || state.pickFocus || state.exporting) return null
  const { start, end } = range
  const frame = clampedFrame(state.frame < start || state.frame > end || (!state.loop && state.frame === end) ? start : state.frame)
  const camera = state.followShotCamera ? playbackCameraAt(scene.timeline.markers, scene.objects, null, frame) : null
  return { ...atFrame(frame), playing: true, activeDraftMeta: emptyDraftMeta, stashedDrafts: stashActive(state), ...cameraPatch(camera) }
}

export function stopPlaybackState(state: EditorUI, scene?: Scene, at = state.frame): Partial<EditorUI> {
  const frame = clampedFrame(Number.isNaN(at) ? state.frame : at)
  if (state.playing) return { ...restoreAt(frame, state.stashedDrafts, scene), playing: false }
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
  const notices: string[] = []
  const markers = nextScene.timeline.markers

  const reconcileBucket = (bucket: DraftBucket, active: boolean): DraftBucket => {
    let { unkeyed, baseline, frame, markerID, freeFrame, detachedShot, key, lightOrigins, reviewItems } = bucket
    if (markerID) {
      const marker = markers.find((m) => m.id === markerID)
      if (marker) {
        if (active && hasPathValues(unkeyed) && marker.frame !== frame) {
          notices.push(`「${shotTitle(markers, marker.id)}」已移至第 ${marker.frame} 帧，未记录修改已跟随`)
        }
        frame = marker.frame
      } else {
        const name = shotTitle(prevScene?.timeline.markers ?? [], markerID) || '分镜'
        if (hasPathValues(unkeyed)) {
          key = detachedBucketKey(markerID, frame)
          detachedShot = withDetachedKey({ name, originalFrame: frame }, key)
          notices.push(`原分镜「${name}」已删除，第 ${frame} 帧的未记录修改已保留待确认`)
        } else {
          key = draftBucketKey(frame, null)
          freeFrame = true
        }
        markerID = null
      }
    }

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
    const pruned = pruneEdits(nextScene, unkeyed, baseline, !!detachedShot, options?.canKeyBone)
    unkeyed = pruned.unkeyed
    baseline = pruned.baseline
    if (options?.movedUnits?.length) baseline = forgetUnits(baseline, options.movedUnits)
    const meta = cleanMeta({ markerID, freeFrame, detachedShot, lightOrigins, reviewItems }, unkeyed, baseline)
    if (unkeyed === bucket.unkeyed && baseline === bucket.baseline && frame === bucket.frame &&
        key === bucket.key && sameDraftMeta(meta, bucket)) return bucket
    return { ...meta, key, frame, unkeyed, baseline }
  }

  let stashed = state.stashedDrafts
  for (const [key, bucket] of Object.entries(state.stashedDrafts)) {
    const next = reconcileBucket(bucket, false)
    const hasDraft = hasPathValues(next.unkeyed) || hasPathValues(next.baseline)
    if (!hasDraft || next.key !== key) stashed = withStashedBucket(stashed, key)
    if (hasDraft) stashed = withStashedBucket(stashed, next.key, next)
  }
  if (!state.playing) {
    const bucket = activeBucket(state)
    const { unkeyed, baseline, frame, key, ...meta } = reconcileBucket(bucket, true)
    if (frame !== state.frame && (hasPathValues(unkeyed) || hasPathValues(baseline))) {
      stashed = withStashedBucket(stashed, key, { ...meta, unkeyed, baseline, frame, key })
      patch.unkeyed = {}
      patch.baseline = {}
      patch.activeDraftMeta = emptyDraftMeta
    } else {
      if (unkeyed !== state.unkeyed) patch.unkeyed = unkeyed
      if (baseline !== state.baseline) patch.baseline = baseline
      if (!sameDraftMeta(meta, state.activeDraftMeta)) patch.activeDraftMeta = meta
    }
  }
  if (stashed !== state.stashedDrafts) patch.stashedDrafts = stashed
  return { patch: Object.keys(patch).length ? patch : null, notices }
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
    if (entries.length) groups.push({
      ...draftMetaOf(meta), bucketKey, frame, entries,
      ...(meta.markerID ? { markerName: shotTitle(scene.timeline.markers, meta.markerID) } : {}),
    })
  }
  if (!state.playing) collect(state.frame, activeBucketKey(state.frame, state.activeDraftMeta), state.activeDraftMeta, state.unkeyed)
  for (const [key, bucket] of Object.entries(state.stashedDrafts)) collect(bucket.frame, key, bucket, bucket.unkeyed)
  return groups.sort((a, b) => a.frame - b.frame || a.bucketKey.localeCompare(b.bucketKey))
}

const lightTypeLabels: Record<LightType, string> = { area: '面光', directional: '平行光', point: '点光', spot: '聚光' }

export function formatPendingDraftLines(groups: readonly PendingDraftGroup[], scene: Scene, currentFrame: number): string[] {
  return groups.flatMap((group) => {
    const name = group.markerID && shotTitle(scene.timeline.markers, group.markerID)
    const location = name ? `「${name}」第 ${group.frame} 帧` : `第 ${group.frame} 帧`
    return group.entries.map(({ label, review }) => {
      const reasons: string[] = []
      if (group.detachedShot) reasons.push(`原分镜「${group.detachedShot.name}」已删除（第 ${group.detachedShot.originalFrame} 帧）`)
      if (review) reasons.push(`灯型已从${lightTypeLabels[review.fromType]}改为${lightTypeLabels[review.toType]}，强度待确认`)
      const detail = reasons.length ? `（${reasons.join('，')}）` : ''
      const showFrame = groups.length > 1 || group.frame !== currentFrame || reasons.length > 0
      return showFrame ? `${location} · ${label}${detail}` : label
    })
  })
}

export function removeDraftPaths(
  state: DraftState, bucketKey: string, pathsByID: Readonly<Record<string, readonly string[]>>,
): Partial<EditorUI> {
  const stashed = state.stashedDrafts[bucketKey]
  const active = !stashed && !state.playing && activeBucketKey(state.frame, state.activeDraftMeta) === bucketKey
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
  if (scene && group.markerID) {
    const marker = scene.timeline.markers.find((shot) => shot.id === group.markerID)
    if (marker) group = { ...group, frame: marker.frame }
    else {
      const detachedShot = { name: group.markerName || '分镜', originalFrame: group.frame }
      group = { ...group, bucketKey: detachedBucketKey(group.markerID, group.frame), detachedShot, markerID: null }
    }
  }
  const stashed = state.stashedDrafts[group.bucketKey]
  const hasActive = hasPathValues(state.unkeyed) || hasPathValues(state.baseline)
  const active = !stashed && !state.playing && state.frame === group.frame &&
    (!hasActive || activeBucketKey(state.frame, state.activeDraftMeta) === group.bucketKey)
  const meta: ActiveDraftMeta = stashed ?? (active && hasActive ? state.activeDraftMeta : group)
  const baseline = stashed?.baseline ?? (active ? state.baseline : {})
  const previous = stashed?.unkeyed ?? (active ? state.unkeyed : {})
  let unkeyed = previous
  let { reviewItems, lightOrigins } = meta
  for (const entry of entries) {
    const { id, path } = entry
    if (entry.value === undefined || unkeyed[id]?.[path] !== undefined) continue
    if (scene && !pruneEdits(scene, { [id]: { [path]: entry.value } }, {}, !!meta.detachedShot, canKeyBone).unkeyed[id]) continue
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
    const key = channelKey(id, path)
    if (review) reviewItems = { ...reviewItems, [key]: review }
  }
  if (unkeyed === previous) return {}
  const detachedShot = meta.detachedShot && withDetachedKey(meta.detachedShot, group.bucketKey)
  const activeDraftMeta = draftMetaOf({ ...meta, freeFrame: meta.freeFrame || (!meta.markerID && !detachedShot) || undefined, detachedShot, reviewItems, lightOrigins })
  if (active) return { unkeyed, activeDraftMeta }
  const bucket = { ...activeDraftMeta, key: group.bucketKey, frame: stashed?.frame ?? group.frame, unkeyed, baseline }
  return { stashedDrafts: withStashedBucket(state.stashedDrafts, group.bucketKey, bucket) }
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
  const { activeDraftMeta: meta, frame = meta.detachedShot?.originalFrame } = state
  const key = frame !== undefined || meta.markerID ? activeBucketKey(frame ?? 0, meta) : null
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

function detachedBucketKey(markerID: string, frame: number): string {
  return `detached:${markerID}@${frame}`
}

function findDetachedBucket(stashed: StashedDrafts, markerID: string): DraftBucket | undefined {
  return Object.values(stashed).find((bucket) => bucket.detachedShot && bucket.key === detachedBucketKey(markerID, bucket.frame))
}

export function applyDraftDeltas(
  state: DraftState, deltas: readonly DraftPathDelta[], direction: 'undo' | 'redo', scene?: Scene, canKeyBone?: DraftBoneCheck, stayAtFrame = false,
): Partial<EditorUI> {
  let stashed = draftBuckets(state)
  let target: { key: string; frame: number } | undefined
  const activeKey = activeBucketKey(state.frame, state.activeDraftMeta)
  for (const delta of deltas) {
    const { id, path, bucketKey } = delta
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
    const marker = scene?.timeline.markers.find((m) => m.id === source.markerID)
    const detached = source.markerID && !marker && findDetachedBucket(stashed, source.markerID)
    const key = detached ? detached.key : bucketKey
    const bucket = stashed[key]
    const meta = bucket ?? source
    const frame = marker?.frame ?? bucket?.frame ?? delta.frame
    if (value !== undefined && scene) {
      if (meta.markerID && !marker) continue
      if (pruneEdits(scene, { [id]: { [path]: value } }, {}, !!meta.detachedShot, canKeyBone).unkeyed[id]?.[path] === undefined) continue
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
    let reviewItems = retainEntries(meta.reviewItems, (key) => key !== reviewKey)
    if (value !== undefined && normalized.review) reviewItems = { ...reviewItems, [reviewKey]: normalized.review }
    const lightOrigins = value !== undefined && normalized.origin
      ? { ...meta.lightOrigins, [id]: normalized.origin } : meta.lightOrigins
    const nextMeta = cleanMeta({ ...meta, reviewItems, lightOrigins }, unkeyed, baseline)
    stashed = withStashedBucket(stashed, key, hasPathValues(unkeyed) || hasPathValues(baseline)
      ? { ...nextMeta, key, frame, unkeyed, baseline } : undefined)
    if (!target || key === activeKey) target = { key, frame }
  }
  if (!target) return {}
  if (stayAtFrame && state.playing) return { stashedDrafts: stashed }
  return stayAtFrame ? restoreAt(state.frame, stashed, scene, activeKey)
    : { ...restoreAt(target.frame, stashed, scene, target.key), playing: false }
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
    const deltas = step.deltas.filter(({ bucketKey: key, id, path }) => {
      // A formerly bound shot can be confirmed as a detached free-frame recording.
      const sameBucket = key === bucketKey || (key.startsWith('shot:') && bucketKey.startsWith(`detached:${key.slice(5)}@`))
      return !sameBucket || !pathsByID[id]?.includes(path)
    })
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
  private detached = new Map<string, Set<string>>()
  private readonly canKeyBone?: DraftBoneCheck

  constructor(canKeyBone?: DraftBoneCheck) {
    this.canKeyBone = canKeyBone
  }

  confirm(id: string) {
    this.pruned = this.pruned.filter((record) => {
      record.intents.delete(id)
      return record.intents.size > 0
    })
    for (const [shot, intents] of this.detached) {
      intents.delete(id)
      if (!intents.size) this.detached.delete(shot)
    }
  }

  clear() {
    this.pruned = []
    this.detached.clear()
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
      const detached = old.markerID && !scene.timeline.markers.some((m) => m.id === old.markerID)
        ? next[detachedBucketKey(old.markerID, old.frame)] : undefined
      if (detached && old.markerID) this.detached.set(old.markerID, new Set(ids))
      const remaining = detached ?? next[old.key]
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
      const legal = pruneEdits(scene, old.unkeyed, old.baseline, !!(old.detachedShot || detached), this.canKeyBone)
      const unkeyed = removed(removed(old.unkeyed, legal.unkeyed), remaining?.unkeyed)
      const baseline = removed(removed(old.baseline, legal.baseline), remaining?.baseline)
      if (hasPathValues(unkeyed) || hasPathValues(baseline)) {
        this.pruned.push({ bucket: { ...old, unkeyed, baseline }, intents: new Set(ids) })
      }
    }
  }

  restore(state: DraftState, scene: Scene, queued: ReadonlySet<string>): Partial<EditorUI> {
    if (!this.pruned.length && !this.detached.size) return {}
    const stashedBefore = draftBuckets(state)
    let stashed = stashedBefore
    let activeKey = activeBucketKey(state.frame, state.activeDraftMeta)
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
    for (const [markerID, ids] of this.detached) {
      if (!failed(ids)) continue
      const marker = scene.timeline.markers.find((shot) => shot.id === markerID)
      const bucket = findDetachedBucket(stashed, markerID)
      if (marker || !pending(ids)) this.detached.delete(markerID)
      if (!marker || !bucket) continue
      const key = draftBucketKey(marker.frame, markerID)
      stashed = withStashedBucket(stashed, bucket.key)
      merge({ ...bucket, key, frame: marker.frame, markerID, detachedShot: undefined })
      if (activeKey === bucket.key && marker.frame === state.frame) activeKey = key
    }
    this.pruned = this.pruned.filter(({ bucket, intents }) => {
      if (!failed(intents)) return true
      const marker = scene.timeline.markers.find((shot) => shot.id === bucket.markerID)
      if (!marker && bucket.markerID) return pending(intents)
      const legal = pruneEdits(scene, bucket.unkeyed, bucket.baseline, !!bucket.detachedShot, this.canKeyBone)
      const frame = marker?.frame ?? bucket.frame
      if (!stashed[activeKey] && frame === state.frame) activeKey = bucket.key
      merge({ ...bucket, ...legal, frame })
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
    return restoreAt(state.frame, stashed, scene, activeKey)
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
    popup: null,
    sheet: false,
    history: saved?.history ?? false,
    code: null,
    preview: null,
    modal: null,
    boxing: false,
    notice: '',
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
    playing: false,
    loop: true,
    followShotCamera: true,
    linkShotKeys: true,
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
): PropertiesTab {
  if (!had && has) return 'object'
  if (had && isObjectTab(ui.propertiesTab)) {
    if (!has) return ui.sceneTab
    if (active && !tabAvailability(active, model, faceEdit)[ui.propertiesTab].enabled) return 'object'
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
