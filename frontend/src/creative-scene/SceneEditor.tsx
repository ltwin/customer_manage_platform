import { HistoryShot, ShotStrip, ShotTarget } from './shots/Album.tsx'
import { useShotTarget, useAlbum, type Album, type Take as PhotoTake } from './shots/useAlbum.ts'
import { exportAlbum } from './shots/export.ts'
import { fromViewport, photoEdits } from './shots/photoEdits.ts'
import { fromDocument, type ShotRef } from './shots/address.ts'
import { TrackGuide } from './rig/TrackGuide.tsx'
import { TrackingPanel } from './rig/TrackingPanel.tsx'
import type { TrackEdit } from './rig/trackEdit.ts'
import { authoredObject, editTransform, hasTracking } from './rig/tracking.ts'
import { LocateFixed } from 'lucide-react'
import { canCopyEquipment, bakeEquipmentProp } from './fixtures/equipmentProp.ts'
import { uploadBake } from './host/bake.ts'
import { kitFor, studioLamp, optics, type Modifier } from './fixtures/catalog.ts'
import { contactPivot, moveLinked, handSockets, rigidParent } from './rig/contactTransform.ts'
import { worldOf } from './state/world.ts'
import { atFrame } from './rig/relations.ts'
import { workingFrame, framePatch, projectFrame, projectedChannels, frameConflict, restoreWarning, affects, removalDependency, confirmedFrame, type FramePatch } from './state/workingFrame.ts'
import { dragModel, assetMaterials } from './library/instances.ts'
import { ViewLooks } from './ViewLooks.tsx'
import { looks, lookOf, chooseLook } from './lookOptions.ts'
import { createViewportSession } from './viewportSession.ts'
import { WorkspacePanel } from './workspaceViewport.tsx'
import { WorkspaceModes } from './WorkspaceModes.tsx'
import { useDocumentExtension } from '../creative-canvas/editor/documentExtension.ts'
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type FocusEvent as ReactFocusEvent, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { Bone, Box, Camera, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, CircleHelp, Cloud, Film, Folder, Globe, History, ImageDown, Layers, Lightbulb, Minimize2, Palette, PanelBottom, PanelLeft, Redo2, Shapes, SlidersHorizontal, Sun, Triangle, Undo2, Video } from 'lucide-react'
import { useStore } from 'zustand'
import ConfirmDialog from '../components/ConfirmDialog'
import { currentAccount, read } from '../creative-canvas/editor/api.ts'
import { discardCandidate, uploadGenerated, type Upload } from '../creative-canvas/editor/media.ts'
import { errorMessage } from '../creative-canvas/editor/queue.ts'
import { activityText, AgentActivity, bakingObjects, editedGlobalUnits, editedObjects, editedTargetsFromKeys, highlightedObjects, highlightedUnits, jobPlaceholders } from './agentActivity.ts'
import { studioFor, clearSceneAgentBridge, sceneAgentBridge, setSceneAgentBridge, type AfterRestoreRequest, type CompareRunRequest, type LocateChangeRequest } from './agentBridge.ts'
import { exportScene, readRevision, readScene, type EvaluatedScene, type Marker, type ObjectUpdate, type Scene, type SceneObject } from './api.ts'
import { builtins } from './builtins/catalog.ts'
import { clearSceneContext, setSceneContext } from './context.ts'
import { clearParent, dropRows, groupSelection, parentToActive, ungroupSelection, type DropPlace } from './grouping.ts'
import { hdriGain } from './world/hdri.ts'
import { inspectLighting, useInspection } from './state/inspectLighting.ts'
import { clearingFaces, panoramaLight, clearOp, duplicate, groundBuiltin, lightLabels, localPose, newCamera, newEmpty, newLight, newModelInstance, newPrimitive, newVolume, nextOrder, objectsLabel, rowOffsets, transformOp, visibilityOp, volumeLabels } from './editing.ts'
import { runManualExport, type ExportPlan, type Progress } from './host/exportShots.ts'
import { cameraFraming } from './host/framing.ts'
import { loadModels } from './host/loadModels.ts'
import type { EditScope } from './rig/editScope.ts'
import { bindingProblem, bindings, applyBindings, rawStage, posePreview, type RelationRequest } from './rig/attachmentRuntime.ts'
import { relationsAt } from './rig/relations.ts'
import { openShooter, type Shooter } from './host/render.ts'
import { ExportDialog, type ExportCompleted, type UnkeyedChoice } from './panels/ExportDialog.tsx'
import { ScreenshotDialog } from './panels/ScreenshotDialog.tsx'
import type { CaptureViewport } from './screenshot.ts'
import { CommandMenu, type CommandRow } from './panels/CommandMenu.tsx'
import { commands, contextSelection, dispatchSceneKey, type SceneCommands, type CommandView } from './input/commands.ts'
import { escapeTarget, isMac, shortcutFor, typing, type Action } from './input/keymap.ts'
import { readPreference, resolveDevice, viewDirections, writePreference, type DevicePreference } from './input/navigation.ts'
import { boxSelect, click, emptySelection, invertSelection, listClick, prune, selectAll, selectParent, topmost } from './input/selection.ts'
import { ContextMenu, type MenuItem } from './panels/ContextMenu.tsx'
import { ConflictPrompt } from './panels/ConflictPrompt.tsx'
import { FirstRunHint } from './panels/FirstRunHint.tsx'
import { assignFaces, assignOps, derivedRef, newSlotName, slotFaces } from './faceEdit/assign.ts'
import type { EditMesh } from './faceEdit/meshes.ts'
import {
  boxFaces,
  clickPatch,
  faceEditBlock,
  faceSource,
  growFaces,
  invertFaces,
  linkedPick,
  selectAllFaces,
  selectedCount,
  selectLinked,
  shrinkFaces,
  type FaceSelection,
} from './faceEdit/state.ts'
import { useFaceMeshes } from './faceEdit/useFaceMeshes.ts'
import { newIntentID, newMarkerID, newObjectID } from './ids.ts'
import { forkPlan, ModelEdits, sharingInstances, withPreviews } from './modelEdits.ts'
import { modelCache, modelSummaries, type SceneModel } from './models/cache.ts'
import { builtinModel, builtinBodies, builtinSummaries, summaryOf, type BuiltinModel } from './models/catalog.ts'
import { builtinKey, builtinOf, modelKey } from './models/key.ts'
import type { SlotCount } from './models/faces.ts'
import { codeGenerator, isImported, isMerged, isStaticModel } from './models/generator.ts'
import { MergeDialog } from './merge/MergeDialog.tsx'
import { bakeMergeToGLB, renderMergedThumbnail, type SourceModelData } from './merge/bake.ts'
import { buildMergeReplacement, checkMergeSurvivorShear, collectMergePlan, stillValidForMerge, type MergeOriginMode, type MergePlan } from './merge/plan.ts'
import { CodePanel } from './panels/CodePanel.tsx'
import { HistoryPanel } from './panels/HistoryPanel.tsx'
import { MenuBar } from './panels/MenuBar.tsx'
import { BuiltinModelInfo } from './panels/BuiltinModelInfo.tsx'
import { ImportedModelInfo } from './panels/ImportedModelInfo.tsx'
import { ModelParams } from './panels/ModelParams.tsx'
import { Outliner } from './panels/Outliner.tsx'
import { AssetPanel } from './panels/AssetPanel.tsx'
import ImportModelDialog from './import/ImportModelDialog.tsx'
import { pushRecent, readRecent } from './library/recent.ts'
import { EnvironmentPanel } from './panels/EnvironmentPanel.tsx'
import { RenderPanel } from './panels/RenderPanel.tsx'
import { OutputPanel } from './panels/OutputPanel.tsx'
import { PoseShelfSlot } from './panels/PoseShelfSlot.tsx'
import { SavePoseDialog } from './panels/SavePoseDialog.tsx'
import type { PoseCapture } from './pose/capture.ts'
import { checkPoseCompatibility, computePosePatch, hasEditablePoseBones, type PoseTarget } from './pose/library.ts'
import type { BlendContext, ShelfPose } from './pose/shelfGesture.ts'
import { livePose } from './pose/live.ts'
import { renderPoseThumbnail } from './library/poseThumbnail.ts'
import { LightFields } from './panels/LightFields.tsx'
import { VolumeFields } from './panels/VolumeFields.tsx'
import { FaceAssignmentCard, MaterialSlots } from './panels/MaterialSlots.tsx'
import { copyMaterials, slotsOf, type MaterialSlot } from './materials/slotEdits.ts'
import { Properties, type FieldKeys } from './panels/Properties.tsx'
import { ShortcutSheet } from './panels/ShortcutSheet.tsx'
import { SceneSavePill, StatusBar } from './panels/StatusBar.tsx'
import { Toolbar, modeToolItems, type FaceActions, type PoseActions, type ToolbarProps } from './panels/Toolbar.tsx'
import { NPanel } from './panels/NPanel.tsx'
import { DarkroomSelect, hasOpenDarkroomSelect } from './components/DarkroomSelect.tsx'
import { SplitHandle } from './components/SplitHandle.tsx'
import { BOTTOM_HEIGHT_MAX, BOTTOM_HEIGHT_MIN, LEFT_WIDTH_MAX, LEFT_WIDTH_MIN, OUTLINER_RATIO_MAX, OUTLINER_RATIO_MIN, promotePanel, readLayout, resolveWorkspaceLayout, writeLayout, type SavedLayout } from './layout.ts'
import type { SceneJobLauncher } from './host/launcher.ts'
import { iframeFactory, SandboxHost } from './sandbox/host.ts'
import { defaultModuleCode } from './sandbox/template.ts'
import { renderThumbnail } from './sandbox/thumbnail.ts'
import { renderAssemblyThumbnail, renderMaterialBall, renderMaterialThumbnail } from './library/thumbnail.ts'
import { assetMaterial } from '../creative-canvas/viewer/modelInfo.ts'
import { materialEntry } from './materials/catalog.ts'
import { openScene } from './session.ts'
import { applyOps, cameraDefaults, localContent, localRevision, sameValue, subtree, withoutNoops, worldAreaScale, type WireOp } from './state/apply.ts'
import {
  activeBucketKey, applyDraftDeltas, changedDraftBaselines, collectPendingDrafts, diffDraftDeltas, draftsAfterFrameEdit, contextOf, createEditorStore, discardActiveDraftPath, discardDrafts, displayModes, displayOf, emptyDraftHistory, formatPendingDraftLines,
  invalidateStashedBaselines, isSceneTab, isScrubCommit, modeOf, navigateFrame, nextHistoryTarget, nextFinalGatherFallbackNote, nextShadowFallbackNote, noticeDurationMs, noticePatch, OptimisticDraftPrunes, prioritizePanel, pruneDraftHistoryPaths, pushDraftHistory, evictedCoupledIDs, reconcileDrafts, removeDraftPaths, resolveActiveMarkerID, restoreDraftEntries, pendingPosePaths, settleCoupledDraft,
  stampActiveDraftMeta, startPlaybackState, stopPlaybackState, tabAfterSelection, tabAvailability, toggleWireframe, writeAutoKey,
  type BottomTab, type DraftBoneCheck, type DraftHistory, type DraftState, type EditorUI, type MenuKind, type NoticeLevel, type PendingDraftEntry, type PendingDraftGroup, type Popup, type PropertiesTab,
} from './state/sceneStore.ts'
import { consumedDraftEntries, draftPaths, draftSaveOutcome, waitForDraftOutcomes, type DraftCommit, type DraftOutcome } from './state/draftCommit.ts'
import { UndoStack, type CoupledDraftEvent } from './state/undo.ts'
import type { LocalTransform, Mode } from './transform/modal.ts'
import { assemblyTarget, materialTarget, saveTarget, whenAssemblyShown, whenShown, type AssemblyTarget, type DocumentConflict, type LibraryAsset, type MaterialTarget, type SaveRequest, type SaveTarget } from './saveModel.ts'
import { readView, viewKey, ViewSaver, type WorkspaceView, type CameraView } from './viewState.ts'
import { probeRender } from './render/probe.ts'
import { effectiveEngine, engineOf } from './render/engines.ts'
import { viewportRenderCapability } from './render/capability.ts'
import { Viewport, type DragAssembly, type DragModel, type LibraryDrag, type ViewportHandle } from './Viewport.tsx'
import { assemblyPayloadOf, isFullAssemblyPayload } from '../creative-canvas/viewer/assemblyInfo.ts'
import { unpackAssembly } from './assembly/plan.ts'
import type { Placed } from './placement/snap.ts'
import { lockedIn, selectShadowCasters, shownIn } from './objects/shadowBudget.ts'
import { newCameraExposure } from './world/exposure.ts'
import { evaluateAt, evaluateChannelsAt, evaluateObject, withUnkeyed, withUnkeyedScene } from './timeline/evaluate.ts'
import { SCENE_TARGET, baseValue, sceneBaseValue } from './timeline/channels.ts'
import { addShot, canReliablyConvertLightIntensity, clearChannel, deleteKeysAt, insertKeys, insertKeyTargets, keyStateOf, keyTabScope, moveShot, objectKeyStatusAt, removeShot, resolveDeleteKeyTargets, resolveKeyTargets, routeEdit, sceneKeyStateOf, shotTitle, withDraftValue, withoutDraftPaths } from './timeline/keys.ts'
import { PlaybackButton, TimelinePanel } from './timeline/TimelinePanel.tsx'
import { adjacentKeyFrame, advancePlaybackFrame, buildDopeTree, channelKey, effectiveRange, evaluatePreviewAt, MAX_TIMELINE_FRAME, playbackCameraAt, stepPlaybackClock } from './timeline/dopeSheet.ts'
import type { PathValues } from './timeline/evaluate.ts'
import { modeLabels, modesFor, wheelStep, type Mode as EditorMode, type WheelEvent } from './modes/modes.ts'
import { ModeWheel } from './modes/ModeWheel.tsx'
import { activeBone, clickBone, invertBones, keyPaths, poseCapabilities, prunePoseMode, selectAllBones, withIK } from './pose/state.ts'
import { copyBones, mirrorName, pasteBones, pasteMirrored, poseClipboard } from './pose/clipboard.ts'
import { clearHipsOffset, clearRotations } from './pose/clear.ts'
import { ModelPicker, type PickedModel } from './panels/LibraryPicker.tsx'
import { mergePose, restPosition, restRotation, type PosePatch } from './pose/stored.ts'
import { boneRotationMergeKey, hipsPositionMergeKey } from './pose/euler.ts'
import { bonesOf } from './pose/pick.ts'
import { PosePanel, type PoseEditContext, type PoseFieldsProps } from './pose/PosePanel.tsx'
import { shownPosableForRevision, shownPosables } from './rig/pose.ts'
import { poseChannel } from './timeline/channels.ts'
import type { BoneKeyState } from './pose/BoneOverlay.tsx'
import './scene.css'

/** The properties area's tabs, in Blender's order. */
const propertiesTabs = {
  render: { label: '渲染设置', icon: Sun },
  output: { label: '输出与导出', icon: Film },
  environment: { label: '世界环境', icon: Globe },
  object: { label: '物件属性', icon: Box },
  constraints: {label:'物体约束',icon:LocateFixed},
  data: { label: '物件数据', icon: Shapes },
  pose: { label: '骨骼姿态', icon: Bone },
  material: { label: '材质面板', icon: Palette },
} satisfies Record<PropertiesTab, { label: string; icon: typeof Box }>
const propertyOrder = Object.keys(propertiesTabs) as PropertiesTab[]
const dataIcons = { camera: Camera, light: Lightbulb, volume: Cloud, model_instance: Shapes, primitive: Triangle, group: Folder } as const
const bottomTabs: readonly [BottomTab, string][] = [['timeline', '时间线'], ['assets', '资产浏览器'], ['poses', '姿态架']]

function storage(): Storage | undefined {
  try {
    return window.localStorage
  } catch {
    return undefined
  }
}

const noObjects: ReadonlySet<string> = new Set()
const MAX_MATERIAL_SLOTS = 32
const materialSlotLimitReason = `材质槽已达 ${MAX_MATERIAL_SLOTS} 个上限`
const modifierKeys = new Set(['ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'MetaLeft', 'MetaRight', 'AltLeft', 'AltRight'])

const agentNotice = '助手正在修改此物件，你的修改可能让它重做'
const focusKinds: readonly SceneObject['kind'][] = ['primitive', 'model_instance', 'group']
const savedWaitMs = 15_000
const draftReviewReason = '部分灯光强度因灯型变更需要确认，请返回对应帧重新设置强度'
type DraftCommitResult = { ok: true } | { ok: false; failedFrames: number[]; message: string }
type PreviewSource = { source: 'history'; runID: null } | { source: 'compare'; runID: string }
type PreviewRequest = PreviewSource & { instanceID: string; seq: number; revision: string; controller: AbortController }

function animationPaths(ops: readonly WireOp[]): Set<string> {
  const paths = new Set<string>()
  const add = (id: string, patch: ObjectUpdate['animation']) => {
    for (const key of patch?.set ?? []) paths.add(channelKey(id, key.path))
    for (const key of patch?.delete ?? []) paths.add(channelKey(id, key.path))
    for (const path of patch?.clear ?? []) paths.add(channelKey(id, path))
  }
  for (const op of ops) {
    if (op.op === 'update_objects') for (const update of op.updates) add(update.object_id, update.animation)
    if (op.op === 'set_environment' || op.op === 'set_render') add(SCENE_TARGET, op.animation)
  }
  return paths
}

/** Resolves true once nothing waits to be saved, false after the wait or abort. */
function whenSaved(session: ReturnType<typeof openScene>, ms: number, signal?: AbortSignal): Promise<boolean> {
  if (!session.hasUnsaved()) return Promise.resolve(true)
  if (signal?.aborted) return Promise.resolve(false)
  return new Promise((resolve) => {
    const cleanup = () => {
      window.clearTimeout(timer)
      stop()
      signal?.removeEventListener('abort', onAbort)
    }
    const onAbort = () => {
      cleanup()
      resolve(false)
    }
    const timer = window.setTimeout(() => {
      cleanup()
      resolve(false)
    }, ms)
    const stop = session.store.subscribe(() => {
      if (session.hasUnsaved()) return
      cleanup()
      resolve(true)
    })
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

const discardUpload = (upload: Upload) =>
  upload.publication?.kind === 'candidate' ? discardCandidate(upload.publication.id, upload.publication.revision) : Promise.resolve()

/** What the viewport needs of a built-in model to drag and place it: its key stands for both the asset and the revision. */
function builtinDragModel(m: BuiltinModel): DragModel {
  const key = builtinKey(m.id)
  return { assetID: key, revision: key, summary: builtinSummaries[key]!, mount: m.mount, bounds: m.manifest.bounds }
}

/** What the viewport needs of an assembly asset to show a snapped bounds ghost before fetching full details. */
function dragAssembly(asset: LibraryAsset): DragAssembly | null {
  if (asset.kind !== 'assembly' || asset.unavailable || asset.deleted_at) return null
  const brief = asset.assembly
  const payload = assemblyPayloadOf(asset.content)
  const bounds = brief?.bounds ?? payload?.bounds
  const mount = brief?.mount ?? payload?.mount ?? 'floor'
  if (!bounds || bounds.min.length !== 3 || bounds.max.length !== 3) return null
  return { kind: 'assembly', assetID: asset.id, mount, bounds }
}

export type ViewfinderProps = {
  stage: NonNullable<WorkspaceView['stage']>
  doc: import('./api.ts').SceneDocument
  snapshot: EvaluatedScene
  marker?: Marker
  moving: boolean
  close: () => void
}
export type PhotographyProps = {
  album?: Album
  changePhoto?: (ops: WireOp[], key?: string | symbol) => void
  timeline?: import('react').ReactNode
  commands?: SceneCommands
  commandPanels?: import('react').ReactNode
  copyEquipment?: (source: SceneObject, objects: SceneObject[]) => Promise<string>
  viewport?: WorkspaceView
  doc: import('./api.ts').SceneDocument
  marker?: string
  frame: number
  selected?: string
  blocked: boolean
  close: () => void
  leaveScene?: () => void
  visit: (marker: Marker) => void
  capture: (revision: string, ops: WireOp[], marker: Marker | null, label: string) => Promise<void>
  undo?: () => void
  redo?: () => void
  favorite?: (m: Marker) => void
  agent?: () => void
  work?: {
    open: boolean
    publish: (state: import('./context.ts').StudioContext) => void
    active?: FramePatch
    epoch: number
    write: (patch: FramePatch | undefined, key?: string | symbol) => void
    reset: () => void
    resolve: (keep: boolean) => void
    comparison?: Pick<import('./api.ts').SceneDocument, 'scene' | 'revision' | 'models'> & { close: () => void }
    select: (id: string) => void
  }
  library?: {
    refresh: number
    saveAssembly: (ids: readonly string[]) => string | undefined
    save: (id: string, slot?: string) => string | undefined
    recent: readonly string[]
    placed: (id: string) => void
  }
}

export type ShotActionProps = {
  input: { documentID: string; revision: string; markerID: string; name: string; shot?: ShotRef }
  close: () => void
  onDone: (message: string) => void
}

export type ModelPickerProps = {
  close: () => void
  add: (model: { name: string; code: string; params: Record<string, unknown> }) => Promise<void>
}

/**
 * `host` is the page's job launcher: while the editor is open it claims this
 * scene's jobs first. `canvasID` and `sceneNodeID` say where exports go; the
 * editor always opens from a canvas node, and without them there is no export.
 */
export default function SceneEditor({
  ModelPicker: PresetPicker,
  ShotAction,
  initialMarkerID,
  returnLabel,
  documentID,
  onClose,
  host,
  canvasID,
  sceneNodeID,
  onSaveModel,
  onPlaceScreenshot,
  onExported,
  onFocusExportedNodes,
  libraryTick = 0,
  agentOpen,
  onToggleAgent,
  onAgentParkedChange,
  agentState,
  hostHolding,
}: {
  ModelPicker?: React.ComponentType<ModelPickerProps>
  ShotAction?: React.ComponentType<ShotActionProps>
  initialMarkerID?: string
  returnLabel?: string
  documentID: string
  onClose: () => void
  host?: SceneJobLauncher
  canvasID?: string
  sceneNodeID?: string
  /** Opens the canvas page's 「存入资产库」 dialog; without it the entries are hidden. */
  onSaveModel?: (request: SaveRequest) => void
  /** Uses the owning canvas's image import, including its upload tray and undo. */
  onPlaceScreenshot?: (file: File) => void
  /** Called right after scene export places new nodes on the canvas. */
  onExported?: (nodeIDs: readonly string[]) => void
  /** Closes the scene editor and smoothly frames the newly exported canvas nodes. */
  onFocusExportedNodes?: (nodeIDs: readonly string[]) => void
  /** Changes when the page wrote to the asset library; the asset panel reads it again. */
  libraryTick?: number
  agentOpen?: boolean
  onToggleAgent?: (next?: boolean) => void
  onAgentParkedChange?: (parked: boolean) => void
  agentState?: 'run' | 'wait'
  hostHolding?: string | null
}) {
  const extension = useDocumentExtension()
  const independent = !!extension?.independentShots
  const target = useShotTarget(documentID, independent)
  const journal = target.key
  const opened = target.active
  const { session, work } = useMemo(
    () => ({ session: openScene(journal, opened?.seed,target.epoch), work: workingFrame() }),
    [journal, opened, target.epoch],
  )
  // Attach and connect in effects, paired with their cleanup: StrictMode
  // runs cleanup and setup once more after mounting.
  useEffect(() => {
    session.attach()
    return () => session.detach()
  }, [session])
  const undo = useMemo(() => new UndoStack(session, opened?.previous), [session, opened])
  useEffect(() => undo.connect(), [undo])
  useSyncExternalStore(
    useCallback((cb) => undo.subscribe(cb), [undo]),
    () => `${undo.latestUndoOrder()}:${undo.earliestRedoOrder()}`,
  )
  // The view as it was left: camera, selection, tool and panels.
  const view = useMemo(() => {
    const key = viewKey(currentAccount(), session.documentID)
    const saved = readView(storage(), key)
    const initial = saved ?? { camera: null, selection: emptySelection, tool: 'box' as const, toolbar: true, sidebar: true, history: false }
    return { saved, saver: new ViewSaver(storage(), key, initial) }
  }, [session])
  const unified = !!extension?.ViewSession
  const ui = useMemo(() => {
    const editor = createEditorStore(readPreference(storage()), view.saved)
    // Author in clay until the first explicit shading choice. Output settings
    // remain those of the document, regardless of workspace.
    if (unified && !view.saved?.display) editor.setState({ display: 'solid' })
    if (independent) {
      const frame = opened?.seed?.shot_frame
      const camera = frame ? (frame.missing ? null : frame.camera_object_id) : opened?.camera ?? null
      editor.setState({
        frame: frame?.frame ?? opened?.frame ?? 0,
        cameraView: camera, lastCamera: camera ?? view.saved?.lastCamera ?? null,
        ...(opened?.reveal ? { bottomOpen:true,bottomTab:'shots' as const } : {}),
      })
    }
    return editor
  }, [view, unified, independent, opened])
  const previousAgentOpen = useRef(false)
  useEffect(() => {
    if (agentOpen && !previousAgentOpen.current) ui.setState((st) => prioritizePanel(st, 'agent'))
    previousAgentOpen.current = !!agentOpen
  }, [agentOpen, ui])
  const mac = useMemo(() => isMac(), [])
  // WebGPU or WebGL2 (render/probe.ts); null while asking.
  const Photography = extension?.Photography
  const ViewSession = extension?.ViewSession ?? Fragment
  const Viewfinder = extension?.Viewfinder
  const [monitorOpen, toggleMonitor] = useState(false)
  const shared = !!extension?.shareWorkingFrame
  const projected = useStore(work.store)
  const activeWork = shared ? projected.active : undefined
  const workspace = useMemo<WorkspaceView>(() => ({
    selection: emptySelection,
    tool: 'box',
    device: 'auto',
    ...opened?.workspace,
    stage: unified ? createViewportSession(ui) : undefined,
  }), [ui, unified, opened])
  const [, refreshContact] = useState(0)
  const [gripPreview, showGripPreview] = useState<EvaluatedScene>()
  const [resumeView, resume] = useState<CameraView>()
  const [studio, publishStudio] = useState<import('./context.ts').StudioContext>()
  const [shooting, setShooting] = useState(!!Photography && !!initialMarkerID && !initialMarkerID.startsWith('cshot_'))
  const [renderable, setRenderable] = useState<boolean | null>(null)
  useEffect(() => {
    let live = true
    void probeRender().then((ok) => live && setRenderable(ok))
    return () => {
      live = false
    }
  }, [])
  const s = useStore(session.store)
  const u = useStore(ui)
  const [inspection, setInspection] = useInspection(journal)
  const photoWork = useMemo(() => confirmedFrame(activeWork, s.queue), [activeWork, s.queue])
  const storedScene = useCallback(() => session.state.view?.scene, [session])
  const prevSceneRef = useRef<Scene | undefined>(undefined)
  const pendingCommitsRef = useRef(new Map<string, DraftCommit>())
  const canKeyDraftBone = useCallback<DraftBoneCheck>((object, bone) => {
    const model = summaryOf(session.state.base?.models ?? {}, object.model) ?? summaryOf(modelCache.known.getState(), object.model)
    if (!model) return true
    if (!model.manifest?.skeleton) return false
    return prunePoseMode({ objectID: object.id, selected: [bone] }, modelKey(object.model), model).selected.length > 0
  }, [session])
  const optimisticPrunes = useMemo(() => new OptimisticDraftPrunes(canKeyDraftBone), [canKeyDraftBone])
  const commitWaitersRef = useRef(new Set<() => void>())
  const activeDraftCommit = useRef<Promise<DraftCommitResult> | null>(null)
  const [committingDrafts, setCommittingDrafts] = useState(false)
  const [draftHistory, setDraftHistory] = useState<DraftHistory>(emptyDraftHistory)
  const draftHistoryRef = useRef(draftHistory)
  const updateDraftHistory = useCallback((next: DraftHistory) => {
    draftHistoryRef.current = next
    setDraftHistory(next)
  }, [])
  const clearDraftHistory = useCallback(() => {
    if (draftHistoryRef.current.undo.length || draftHistoryRef.current.redo.length) updateDraftHistory(emptyDraftHistory())
  }, [updateDraftHistory])
  useLayoutEffect(() => {
    prevSceneRef.current = session.state.view?.scene
    if(!independent)return
    clearDraftHistory()
    showGripPreview(undefined)
    publishStudio(undefined)
    resume(undefined)
    if (opened && !root.current?.inert) root.current?.focus({preventScroll:true})
    setReplacing(null)
    setLibraryDrag(null)
    setShowBinding(false)
    requestRelation(undefined)
  },[session,independent,clearDraftHistory,opened])
  const clearDraftRedo = useCallback(() => {
    if (draftHistoryRef.current.redo.length) updateDraftHistory({ ...draftHistoryRef.current, redo: [] })
  }, [updateDraftHistory])
  const recordDraftStep = useCallback((stepLabel: string, before: DraftState, after: DraftState, coupledID?: string, order = undo.allocateOrder()) => {
    const deltas = diffDraftDeltas(before, after, !!coupledID)
    if (!deltas.length) return
    undo.clearRedo()
    work.clearRedo()
    optimisticPrunes.forgetEdited(deltas)
    const prev = draftHistoryRef.current
    const next = pushDraftHistory(prev, stepLabel, order, deltas, 60, coupledID)
    for (const evicted of evictedCoupledIDs(prev, next)) undo.forgetCoupled(evicted)
    updateDraftHistory(next)
  }, [undo, optimisticPrunes, updateDraftHistory, work])

  const settlePoseDraft = useCallback((id: string, event: CoupledDraftEvent) => {
    const result = settleCoupledDraft(draftHistoryRef.current, id, event, ui.getState(), storedScene(), canKeyDraftBone)
    if (result.history !== draftHistoryRef.current) updateDraftHistory(result.history)
    if (result.patch) ui.setState(result.patch)
  }, [canKeyDraftBone, storedScene, ui, updateDraftHistory])
  useLayoutEffect(() => undo.onCoupledStep(settlePoseDraft), [undo, settlePoseDraft])
  useLayoutEffect(() => undo.onCoupledStep(work.settleRemoval), [undo, work])

  const stopPlayback = useCallback((atFrame?: number) => {
    const state = ui.getState()
    if (!state.playing && atFrame === undefined) return
    const patch = stopPlaybackState(state, storedScene(), atFrame)
    ui.setState({
      ...patch,
      ...(state.playing && patch.unkeyed && Object.keys(patch.unkeyed).length
        ? noticePatch(state, `已恢复第 ${patch.frame} 帧的未记录修改`, 'info') : {}),
    })
  }, [ui, storedScene])
  const startPlayback = () => {
    const scene = storedScene()
    if (!scene || !['idle', 'faceedit', 'pose'].includes(contextOf(ui.getState()))) return
    const patch = startPlaybackState(ui.getState(), scene, effectiveRange(scene))
    if (patch) ui.setState(patch)
  }
  const togglePlayback = () => {
    if (ui.getState().playing) stopPlayback()
    else startPlayback()
  }
  const activatePlaybackButton = () => {
    if (contextOf(ui.getState()) === 'modal') handle.current?.modalAction('confirm')
    else togglePlayback()
  }
  useEffect(() => {
    if (!u.playing) return
    let clock = { lastNow: performance.now(), carryMs: 0 }
    let sceneAtRange: Scene | undefined
    let range = { start: 0, end: 80 }
    let animation = requestAnimationFrame(tick)
    function tick(now: number) {
      const state = ui.getState()
      const scene = storedScene()
      if (!state.playing || !scene || state.preview) return
      if (!document.hidden) {
        if (sceneAtRange !== scene) {
          sceneAtRange = scene
          range = effectiveRange(scene)
        }
        const { steps, next } = stepPlaybackClock(clock, now, scene.timeline.fps || 24, 250)
        clock = next
        if (steps >= 1) {
          const { nextFrame, stopped, wrapped } = advancePlaybackFrame(state.frame, steps, range, state.loop)
          const cam = state.followShotCamera ? playbackCameraAt(scene.timeline.markers, scene.objects, state.frame, nextFrame, state.cameraView) : null
          const camera = cam ? { cameraView: cam, lastCamera: cam } : {}
          const nextMarker = resolveActiveMarkerID(scene.timeline.markers, nextFrame, state.activeMarkerID, cam ?? state.cameraView)
          const markerPatch = nextMarker !== state.activeMarkerID ? { activeMarkerID: nextMarker } : {}
          if (stopped) {
            stopPlayback(nextFrame)
            if (cam || 'activeMarkerID' in markerPatch) ui.setState({ ...camera, ...markerPatch })
            return
          }
          ui.setState({
            frame: nextFrame,
            playbackTick: wrapped ? state.playbackTick : state.playbackTick + 1,
            ...camera,
            ...markerPatch,
          })
        }
      }
      animation = requestAnimationFrame(tick)
    }
    const resetClock = () => {
      if (!document.hidden) clock = { lastNow: performance.now(), carryMs: 0 }
    }
    document.addEventListener('visibilitychange', resetClock)
    return () => {
      cancelAnimationFrame(animation)
      document.removeEventListener('visibilitychange', resetClock)
    }
  }, [u.playing, ui, storedScene, stopPlayback])
  const [windowWidth, setWindowWidth] = useState(() => window.innerWidth)
  const [panelSizes, setPanelSizes] = useState(() => readLayout(storage()))
  const body = useRef<HTMLDivElement>(null)
  const [bodyHeight, setBodyHeight] = useState(() => Math.max(1, window.innerHeight - 66))
  useEffect(() => {
    const resize = () => setWindowWidth(window.innerWidth)
    window.addEventListener('resize', resize)
    resize()
    return () => window.removeEventListener('resize', resize)
  }, [])
  useEffect(() => {
    if (!body.current) return
    const observer = new ResizeObserver(([entry]) => setBodyHeight(Math.max(1, entry.contentRect.height)))
    observer.observe(body.current)
    return () => observer.disconnect()
  }, [])
  const workspaceLayout = resolveWorkspaceLayout({
    windowWidth,
    toolbarWant: u.toolbar,
    sidebarWant: u.sidebar,
    leftWidthWant: panelSizes.leftWidth,
    agentWant: !!agentOpen,
    drawerKind: u.history ? 'history' : u.code ? 'code' : null,
    panelOrder: agentOpen && !previousAgentOpen.current ? promotePanel(u.panelOrder, 'agent') : u.panelOrder,
  })
  const root = useRef<HTMLElement>(null)
  const wasAgentParked = useRef(false)
  useEffect(() => {
    const parked = workspaceLayout.agentParked && !(shooting && shared)
    if (parked && !wasAgentParked.current) {
      const focused = document.activeElement
      if (focused === document.body || focused === document.documentElement || focused?.closest('.cc-agent-panel')) {
        root.current?.focus({ preventScroll: true })
      }
    }
    wasAgentParked.current = parked
    onAgentParkedChange?.(parked)
  }, [workspaceLayout.agentParked, onAgentParkedChange, shooting, shared])
  useEffect(() => () => onAgentParkedChange?.(false), [onAgentParkedChange])
  const resizePanel = (key: keyof SavedLayout, value: number) => setPanelSizes((sizes) => ({ ...sizes, [key]: value }))
  const savePanel = (key: keyof SavedLayout, value: number) => writeLayout(storage(), { ...panelSizes, [key]: value })
  const handle = useRef<ViewportHandle | null>(null)
  const commandView = useRef<CommandView | null>(null)
  const studioCommands = shooting && !!extension?.sceneCommands
  const commandSurface = () => studioCommands ? commandView.current : handle.current
  const [poseViewport, setPoseViewport] = useState<HTMLDivElement | null>(null)
  const cancelPosePreviewRef = useRef<(() => boolean) | null>(null)
  const [poseSave, setPoseSave] = useState<PoseCapture | null>(null)
  const [poseSaveOpen, setPoseSaveOpen] = useState(false)
  const [poseRefresh, setPoseRefresh] = useState(0)
  const [posesSeen, setPosesSeen] = useState(false)
  const poseShelfVisible = u.bottomOpen && u.bottomTab === 'poses'
  if (poseShelfVisible && !posesSeen) setPosesSeen(true)
  const capture = useRef<CaptureViewport | null>(null)
  const [pickPreset, setPickPreset] = useState(false)
  const [collecting, setCollecting] = useState<ShotActionProps['input'] | null>(null)
  const [screenshotOpen, setScreenshotOpen] = useState(false)
  const captureViewport = useCallback((signal?: AbortSignal) => {
    if (!capture.current) return Promise.reject(new Error('视口尚未就绪，请稍后重试'))
    return capture.current(signal)
  }, [])
  /** Where the pointer last was over the editor: Tab's wheel opens round it. */
  const pointer = useRef<{ x: number; y: number } | null>(null)
  const [confirmRestoreRevision, setConfirmRestoreRevision] = useState<string | null>(null)
  const instanceID = useMemo(() => `${journal}:${crypto.randomUUID()}`, [journal])
  const mountedInstance = useRef<string | null>(null)
  const previewReqRef = useRef<{ seq: number; request: PreviewRequest | null }>({ seq: 0, request: null })
  const [pendingPreview, setPendingPreview] = useState<PreviewRequest | null>(null)
  const [previewError, setPreviewError] = useState('')
  const cancelPendingPreview = useCallback((updateUI = true) => {
    const arbiter = previewReqRef.current
    arbiter.seq++
    arbiter.request?.controller.abort()
    arbiter.request = null
    if (updateUI) {
      setPendingPreview(null)
      setPreviewError('')
    }
  }, [])
  useLayoutEffect(() => {
    mountedInstance.current = instanceID
    cancelPendingPreview()
    setConfirmRestoreRevision(null)
    return () => {
      mountedInstance.current = null
      cancelPendingPreview(false)
      clearSceneAgentBridge(journal, instanceID)
    }
  }, [journal, instanceID, cancelPendingPreview])
  const closePreview = useCallback(() => {
    cancelPendingPreview()
    setConfirmRestoreRevision(null)
    ui.setState({ preview: null })
  }, [cancelPendingPreview, ui])
  const loadPreview = useCallback(async (source: PreviewSource, revision: string) => {
    cancelPendingPreview()
    setConfirmRestoreRevision(null)
    if (source.source === 'compare') stopPlayback()
    const arbiter = previewReqRef.current
    const request = { ...source, instanceID, seq: arbiter.seq, revision, controller: new AbortController() }
    arbiter.request = request
    setPendingPreview(request)
    const ownsRequest = () => mountedInstance.current === request.instanceID &&
      arbiter.seq === request.seq && !request.controller.signal.aborted
    try {
      const response = await readRevision(journal, revision, request.controller.signal)
      if (!ownsRequest()) return
      const snapshot = response.view as { scene: Scene; models?: Record<string, SceneModel> }
      const { scene } = snapshot
      const models = snapshot.models ?? {}
      const { modal, boxing } = ui.getState()
      if (modal || boxing) handle.current?.cancelPointerGesture()
      if (source.source === 'compare') {
        const viewLock = handle.current?.captureViewLock()
        if (!viewLock) throw new Error('视口尚未就绪，请稍后重试')
        const cameraMissingInBefore = !!viewLock.cameraView &&
          !scene.objects.some((object) => object.kind === 'camera' && object.id === viewLock.cameraView)
        stopPlayback()
        ui.setState({ preview: { revision, scene, models, compare: { runID: source.runID, viewLock: { ...viewLock, cameraMissingInBefore } } } })
      } else {
        stopPlayback()
        ui.setState({ preview: { revision, scene, models }, selection: emptySelection })
      }
    } catch (error) {
      if (!ownsRequest()) return
      if (source.source === 'history') setPreviewError(errorMessage(error))
      else ui.setState((st) => noticePatch(st, `改前画面暂时读不出来 · ${errorMessage(error)}`, 'error'))
    } finally {
      if (ownsRequest()) {
        arbiter.request = null
        setPendingPreview(null)
      }
    }
  }, [cancelPendingPreview, journal, instanceID, stopPlayback, ui])
  const toggleCompare = useCallback((req: CompareRunRequest) => {
    if (req.documentID !== journal || sceneAgentBridge.getState()?.instanceID !== instanceID) return
    const pending = previewReqRef.current.request
    if (pending?.source === 'compare' && pending.runID === req.runID) return cancelPendingPreview()
    if (ui.getState().preview?.compare?.runID === req.runID) return closePreview()
    return loadPreview({ source: 'compare', runID: req.runID }, req.beforeRevision)
  }, [journal, instanceID, cancelPendingPreview, closePreview, loadPreview, ui])
  const afterRestore = useCallback((req: AfterRestoreRequest) => {
    if (req.documentID !== journal || sceneAgentBridge.getState()?.instanceID !== instanceID) return
    const pending = previewReqRef.current.request
    const current = ui.getState().preview?.compare
    if (current?.runID === req.runID) {
      // Returning from A must let a newer request to compare B finish.
      if (pending?.source === 'compare' && pending.runID !== req.runID) ui.setState({ preview: null })
      else closePreview()
    } else if (pending?.runID === req.runID || pending?.source === 'history') cancelPendingPreview()
    session.invalidate()
  }, [journal, instanceID, closePreview, cancelPendingPreview, session, ui])
  // The asset panel: the model being dragged out of it, the models last placed, and asks to focus its search.
  const [libraryDrag, setLibraryDrag] = useState<LibraryAsset | null>(null)
  const assemblyPlaceAbort = useRef<AbortController | null>(null)
  useEffect(() => () => assemblyPlaceAbort.current?.abort(), [])
  /** A built-in textured material dragged from the asset panel (C5c2): the slot it writes. */
  const [builtinDrag, setBuiltinDrag] = useState<{ title: string; slot: MaterialSlot } | null>(null)
  const [builtinModelDrag, setBuiltinModelDrag] = useState<BuiltinModel | null>(null)
  // 替换模型: the instance whose model is being picked; and per instance, the name of the model it was last changed to, for the receipt's notice.
  const [replacing, setReplacing] = useState<string | null>(null)
  const replacedTo = useRef(new Map<string, string>())
  const [recentAssets, setRecentAssets] = useState(() => readRecent(storage(), currentAccount()))
  const [assetFocus, setAssetFocus] = useState(0)
  // 导入模型（GLB）：place 为 true 时导入后放进场景（「添加 > 导入模型…」），否则只进资产库。
  const modelInput = useRef<HTMLInputElement>(null)
  const importPlace = useRef(false)
  const importPoint = useRef<{x:number;y:number}|undefined>(undefined)
  const [modelImport, setModelImport] = useState<{ file: File; place: boolean } | null>(null)
  const [importTick, setImportTick] = useState(0)
  // 合并模型（Join）：轻量确认弹框与异步烘焙中止/占位符回收跟踪。
  const [mergeModal, setMergeModal] = useState<{ plan: MergePlan; busy: boolean; error: string } | null>(null)
  const mergeAbort = useRef<{ controller: AbortController; cancel: () => void } | null>(null)
  const pendingMergedPlaceholders = useRef(new Map<string, string>())
  const pendingEquipment = useRef<AbortController | null>(null)
  useEffect(() => () => pendingEquipment.current?.abort(), [documentID, shooting])
  useEffect(() => () => mergeAbort.current?.cancel(), [])
  // Keep assets mounted once opened so switching tabs preserves the browser state.
  const [assetsSeen, setAssetsSeen] = useState(() => u.bottomOpen && u.bottomTab === 'assets')
  if (!assetsSeen && u.bottomOpen && u.bottomTab === 'assets') setAssetsSeen(true)
  const [outputPicked, setOutputPicked] = useState<ReadonlySet<string> | null>(null)
  const [exportInitialIDs, setExportInitialIDs] = useState<readonly string[]>()
  const exportAbort = useRef<AbortController | null>(null)
  const [exportRun, setExportRun] = useState<{
    busy: boolean
    progress: Progress | null
    error: string
    completed: ExportCompleted | null
  }>({ busy: false, progress: null, error: '', completed: null })
  useEffect(() => () => exportAbort.current?.abort(), [])
  // The code sandbox starts with the first bake and goes with the editor.
  const sandbox = useRef<SandboxHost | null>(null)
  const modelEdits = useMemo(
    () =>
      new ModelEdits({
        session,
        cache: modelCache,
        compile: (input) => {
          sandbox.current ??= new SandboxHost(iframeFactory(root.current ?? document.body))
          return sandbox.current.compile(input)
        },
        thumbnail: renderThumbnail,
        upload: (file, declared, signal) => uploadGenerated(file, declared, { kind: 'staged' }, signal),
        discard: (upload) =>
          upload.publication?.kind === 'candidate' ? discardCandidate(upload.publication.id, upload.publication.revision) : Promise.resolve(),
      }),
    [session],
  )
  useEffect(
    () => () => {
      modelEdits.dispose()
      sandbox.current?.dispose()
      sandbox.current = null
    },
    [modelEdits],
  )
  const baking = useStore(modelEdits.store)
  useEffect(() => host?.prefer(documentID), [host, documentID])
  // What the assistant is doing to this scene: outlines, placeholders, status.
  const agentActivity = useMemo(() => new AgentActivity(journal), [journal])
  useEffect(() => agentActivity.start(), [agentActivity])
  const agent = useStore(agentActivity.store)
  const recentlyChangedObjects = useMemo(() => highlightedObjects({ jobs: [], recent: agent.recent }), [agent.recent])
  const recentUnits = useMemo(() => highlightedUnits({ jobs: [], recent: agent.recent }), [agent.recent])
  const bakingIDs = useMemo(() => bakingObjects({ jobs: agent.jobs, recent: [] }), [agent.jobs])
  const placeholders = useMemo(() => jobPlaceholders(agent.jobs), [agent.jobs])

  const objects = useMemo(() => s.view?.scene.objects ?? [], [s.view])
  // The scene at the timeline's frame (design「求值放在哪里」): evaluated once per snapshot and frame, the unkeyed values
  // over it. Document structure and channels are read from s.view; what an edit computes from the picture, from shown.
  const stored: Scene | undefined = u.preview?.scene ?? s.view?.scene
  const outlinerKeyStatus = useMemo(
    () => stored ? objectKeyStatusAt(stored, u.frame, u.preview ? undefined : u.unkeyed) : undefined,
    [stored, u.frame, u.preview, u.unkeyed],
  )
  const BindingPanel = bindings?.panel
  const [selectedScope, setScope] = useState<EditScope>()
  const scope: EditScope | undefined = independent ? 'scene' : bindings?.scope
    ? selectedScope ?? ((stored?.timeline.markers.length ?? 0) > 1 ? 'shot' : 'scene')
    : undefined
  const [relationRequest, requestRelation] = useState<{ id: string; seq: number; frame: number; request: RelationRequest }>()
  const [relationLines, setRelationLines] = useState(true)
  const [rigRevision, refreshRigs] = useState(0)
  const previewPose = useStore(livePose, (state) =>
    bindings && !u.preview && !u.playing && stored?.objects.some((o) => o.bone_links?.length || o.tracking || o.animation?.tracking || activeWork?.values[o.id]?.tracking) ? state : null,
  )
  const evaluated = useMemo(() => {
    // An external skeleton arriving in the model cache changes the solved
    // poses without changing the scene document or the current frame.
    void rigRevision
    return stored && (u.preview && !u.preview.compare ? evaluateAt(stored, u.frame) : evaluatePreviewAt(stored, u.frame, u.mutedChannels))
  }, [stored, u.frame, u.preview, u.mutedChannels, rigRevision])
  const shown = useMemo(
    () =>
      evaluated &&
      (u.preview || u.playing
        ? evaluated
        : posePreview(projectFrame(withUnkeyedScene(evaluated, u.unkeyed), u.frame, activeWork), previewPose)),
    [evaluated, u.preview, u.playing, u.unkeyed, u.frame, activeWork, previewPose],
  )
  const pendingDraftFrame = u.playing || !Object.keys(u.unkeyed).length ? 0 : u.frame
  const draftScene = s.view?.scene
  const { playing, unkeyed, activeDraftMeta, stashedDrafts } = u
  const pendingDrafts = useMemo(() => draftScene ? collectPendingDrafts({ frame: pendingDraftFrame, playing, unkeyed, activeDraftMeta, stashedDrafts }, draftScene) : [],
    [draftScene, pendingDraftFrame, playing, unkeyed, activeDraftMeta, stashedDrafts])
  const shownObjects = useMemo(() => shown?.objects ?? [], [shown])
  const relations = useMemo(() => BindingPanel && !u.preview ? relationsAt(shownObjects, u.frame) : undefined,
    [BindingPanel, shownObjects, u.frame, u.preview])
  const pendingRelation = pendingDrafts.some((d) => d.frame === u.frame)
  useEffect(() => {
    if (!relationRequest) return
    if (relationRequest.id !== u.selection.active || u.propertiesTab !== 'object') requestRelation(undefined)
    else if (relationRequest.frame !== u.frame && relationRequest.request.setup) {
      // Keep the panel and its disclosure state, never the old frame's form.
      requestRelation({ ...relationRequest, request: {} })
    }
  }, [relationRequest, u.selection.active, u.frame, u.propertiesTab])
  useEffect(() => {
    let active = true
    const cache = optimisticPrunes
    const deferredMoved = new Set<string>()
    const reconcile = (scene: Scene | undefined, ids: readonly string[]) => {
      if (!scene || prevSceneRef.current === scene) return
      const state = ui.getState()
      if (state.preview?.compare) return
      const { patch, notices } = reconcileDrafts(prevSceneRef.current, scene, state, { canKeyBone: canKeyDraftBone })
      prevSceneRef.current = scene
      if (patch) cache.capture(state, { ...state, ...patch }, scene, ids)
      const nextMarker = resolveActiveMarkerID(scene.timeline.markers, state.frame, state.activeMarkerID)
      const markerPatch = nextMarker !== state.activeMarkerID ? { activeMarkerID: nextMarker } : undefined
      const notice = notices.at(-1)
      if (patch || markerPatch || notice) ui.setState({ ...patch, ...markerPatch, ...(notice ? noticePatch(state, notice) : {}) })
    }
    reconcile(storedScene(), [])
    const settle = (id: string, outcome: DraftOutcome) => {
      const record = pendingCommitsRef.current.get(id)
      if (!record) return
      pendingCommitsRef.current.delete(id)
      record.outcome = outcome
      if (!pendingCommitsRef.current.size) setCommittingDrafts(false)
      if (!outcome.ok) {
        ui.setState((state) => {
          let next = state
          for (const { group, entries } of [...record.buckets].reverse()) next = { ...next, ...restoreDraftEntries(next, group, entries, storedScene(), canKeyDraftBone) }
          return { ...next, ...noticePatch(next, outcome.message) }
        })
      } else {
        let history = draftHistoryRef.current
        for (const { group, pathsByID, throughOrder } of record.buckets) {
          history = pruneDraftHistoryPaths(history, group.bucketKey, pathsByID, throughOrder)
        }
        updateDraftHistory(history)
      }
      for (const wake of commitWaitersRef.current) wake()
    }
    const reconcileMoved = (units: readonly string[]) => {
      const scene = storedScene()
      if (!scene) return
      const state = ui.getState()
      if (state.preview?.compare) {
        for (const unit of units) deferredMoved.add(unit)
        return
      }
      const replaced = prevSceneRef.current === scene ? null : reconcileDrafts(prevSceneRef.current, scene, state, { canKeyBone: canKeyDraftBone })
      prevSceneRef.current = scene
      const { patch, notices } = reconcileDrafts(scene, scene, { ...state, ...replaced?.patch }, { movedUnits: units, canKeyBone: canKeyDraftBone })
      const notice = notices.at(-1) ?? replaced?.notices.at(-1)
      if (replaced?.patch || patch || notice) ui.setState({ ...replaced?.patch, ...patch, ...(notice ? noticePatch(state, notice) : {}) })
    }
    const stop = session.observe({
      queued: (intent) => {
        if (!intent.step) {
          clearDraftRedo()
          work.clearRedo()
        }
      },
      restored: () => {
        cache.clear()
        clearDraftHistory()
      },
      moved: reconcileMoved,
      confirmed: (intent, receipt) => {
        pendingMergedPlaceholders.current.delete(intent.id)
        cache.confirm(intent.id)
        settle(intent.id, { ok: true })
        const cleared = receipt.poses_cleared ?? []
        if (!cleared.length) return
        const ids = [...new Set(cleared.map((c) => c.object_id))]
        const bones = cleared.filter((c) => !c.key.startsWith('pose.')).length
        const channels = cleared.length - bones
        const to = ids.length === 1 ? (replacedTo.current.get(ids[0]) ?? '新模型') : '新模型'
        const parts = [bones ? `${bones} 根骨骼的姿态` : '', channels ? `${channels} 条骨骼通道` : ''].filter(Boolean).join('和')
        ui.setState((st) => noticePatch(st, `换成${to}后去掉了${parts}，撤销可以找回`, 'warning'))
      },
      cancelled: (intent) => {
        const mergedPlaceholder = pendingMergedPlaceholders.current.get(intent.id)
        if (mergedPlaceholder) {
          pendingMergedPlaceholders.current.delete(intent.id)
          modelCache.unregister(mergedPlaceholder)
        }
        settle(intent.id, { ok: false, message: '已取消保存，已恢复草稿' })
      },
      rejected: (intent) => {
        const mergedPlaceholder = pendingMergedPlaceholders.current.get(intent.id)
        if (mergedPlaceholder) {
          pendingMergedPlaceholders.current.delete(intent.id)
          modelCache.unregister(mergedPlaceholder)
        }
        const conflict = session.state.conflicts.find((group) => group.intents.some((item) => item.id === intent.id))
        settle(intent.id, { ok: false, message: conflict?.message ?? '关键帧保存未完成，已恢复草稿' })
      },
    })
    const unsubscribe = session.store.subscribe((state, previous) => {
      const pending = state.queue.filter((intent) => !intent.step).map((intent) => intent.id)
      reconcile(state.view?.scene, pending)
      if (previous.queue.some((intent) => !intent.step && !pending.includes(intent.id))) {
        // A receipt publishes its queue before its confirmed observer fires.
        queueMicrotask(() => {
          const scene = storedScene()
          if (!active || !scene) return
          const restored = cache.restore(ui.getState(), scene, new Set(session.state.queue.map((intent) => intent.id)))
          if (Object.keys(restored).length) ui.setState(restored)
        })
      }
      if (pendingMergedPlaceholders.current.size) {
        const conflicted = new Set<string>()
        for (const group of state.conflicts) for (const item of group.intents) conflicted.add(item.id)
        for (const [id, placeholder] of pendingMergedPlaceholders.current) {
          if (state.missing || conflicted.has(id)) {
            pendingMergedPlaceholders.current.delete(id)
            modelCache.unregister(placeholder)
          }
        }
      }
      if (!pendingCommitsRef.current.size) return
      const conflicts = new Map<string, string>()
      for (const group of state.conflicts) {
        for (const intent of group.intents) conflicts.set(intent.id, group.message)
        // These changes are retried from their restored drafts. Keep any unrelated conflicts in the existing UI.
        if (group.intents.length && group.intents.every((intent) => pendingCommitsRef.current.has(intent.id))) {
          queueMicrotask(() => { if (active) session.discard(group.id) })
        }
      }
      const queued = new Set(state.queue.map((intent) => intent.id))
      for (const id of pendingCommitsRef.current.keys()) {
        const message = conflicts.get(id)
        if (message !== undefined) settle(id, { ok: false, message })
        else if (state.missing) settle(id, { ok: false, message: '场景已不存在，已恢复草稿' })
        else if (!queued.has(id)) {
          // The session publishes the new queue before firing its synchronous confirmed observer.
          queueMicrotask(() => {
            if (active && !session.state.queue.some((intent) => intent.id === id)) {
              settle(id, { ok: false, message: '关键帧保存未完成，已恢复草稿' })
            }
          })
        }
      }
    })
    const unsubscribePreview = ui.subscribe((state, previous) => {
      if (state.preview?.compare || !previous.preview?.compare) return
      if (deferredMoved.size) {
        const units = [...deferredMoved]
        deferredMoved.clear()
        reconcileMoved(units)
      } else reconcile(storedScene(), session.state.queue.filter((intent) => !intent.step).map((intent) => intent.id))
    })
    return () => {
      active = false
      stop()
      unsubscribe()
      unsubscribePreview()
    }
  }, [session, work, storedScene, ui, optimisticPrunes, canKeyDraftBone, clearDraftHistory, clearDraftRedo, updateDraftHistory])
  const localModels = useStore(modelCache.local)
  const knownModels = useStore(modelCache.known)
  const failedModels = useStore(modelCache.failed)
  const models = useMemo(() => (u.preview ? { ...builtinSummaries, ...u.preview.models } : modelSummaries(s.base?.models, localModels, knownModels)), [u.preview, s.base, localModels, knownModels])
  useEffect(()=>{
    let mounted=true
    if (bindings?.prepare && stored) {
      const keys=new Set(stored.objects.map(o=>modelKey(o.model)).filter(Boolean))
      const actors=Object.fromEntries(Object.entries(models).filter(([id,m])=>keys.has(id)&&m.manifest?.skeleton))
      void bindings.prepare(actors).then(changed=>{if(mounted&&changed)refreshRigs(n=>n+1)})
    }
    return ()=>{mounted=false}
  },[models,stored])
  // A placed asset's model is told apart once the server describes it.
  useEffect(() => {
    if (s.base) modelCache.settle(Object.keys(s.base.models ?? {}))
  }, [s.base])
  const readOnly = target.locked || s.trashed || s.missing || !!u.preview || !s.base
  useLayoutEffect(() => {
    if (readOnly) session.setDragging(false)
  }, [readOnly, session])
  const display = displayOf(u, shown?.render)
  const byID = useMemo(() => new Map(objects.map((o) => [o.id, o])), [objects])
  const selected = u.selection.selected
  const active = u.selection.active ? (byID.get(u.selection.active) ?? null) : null
  const poses = useStore(shownPosables)
  const poseRig = u.poseMode ? poses[u.poseMode.objectID] : undefined
  const editableBones = poseRig ? bonesOf(poseRig).map((bone) => bone.key) : []
  const clipboard = poseClipboard()
  const poseCaps = poseCapabilities(poseRig, !!clipboard?.humanoid &&
    Object.keys(clipboard.bones).some((bone) => editableBones.includes(mirrorName(bone))))
  const faceObject = u.faceEdit ? byID.get(u.faceEdit.objectID) : undefined
  /** A model instance's summary, from what the editor knows of the scene's models. */
  const modelOf = (o: SceneObject | undefined) => summaryOf(models, o?.model)
  const faceMeshes = useFaceMeshes(u.faceEdit, faceObject, modelOf(faceObject), modelCache)
  /** A model instance whose model can be drawn; anything else has no model to fail. */
  const usableModel = (o: SceneObject | undefined) => modelOf(o)?.usable !== false
  const shownOf = useMemo(() => shownIn(shownObjects), [shownObjects])
  const lockedOf = useMemo(() => lockedIn(shownObjects), [shownObjects])
  const shownActive = shownObjects.find((o) => o.id === u.selection.active) ?? null
  const shownModel = modelKey(shownActive?.model)
  const shownBuiltin = shownModel ? builtinModel(builtinOf(shownModel) ?? '') : undefined
  const activeModel = modelOf(active ?? undefined)
  const tabAvail = tabAvailability(shownActive ?? undefined, modelOf(shownActive ?? undefined), u.faceEdit, shownActive ? lockedOf(shownActive.id) : false)
  // Selecting shows the object tab; clearing the selection goes back to the scene tab (R2「属性区选项卡」).
  const hasObject = !!shownActive || selected.length > 0
  const previousSelection = useRef<{ hasObject: boolean; activeID?: string }>({ hasObject: false })
  useEffect(() => {
    if (u.preview?.compare) return
    const previous = previousSelection.current
    const activeID = active?.id
    if (previous.hasObject === hasObject && previous.activeID === activeID) return
    previousSelection.current = { hasObject, activeID }
    const now = ui.getState()
    if (now.poseMode && now.poseMode.objectID === activeID && now.propertiesTab === 'pose') return
    const tab = tabAfterSelection(now, previous.hasObject, hasObject, active ?? undefined, activeModel, now.faceEdit, active ? lockedOf(active.id) : false)
    if (tab !== now.propertiesTab) ui.setState({ propertiesTab: tab })
  }, [hasObject, active, activeModel, lockedOf, u.preview?.compare, ui])
  // Bakes waiting for their uploads show on their instances, in the viewport only.
  const drawn = useMemo(() => (shown && !u.preview ? withPreviews(shown, baking.previews) : shown), [shown, u.preview, baking.previews])
  const inspectedView = useMemo(() => {
    const view = drawn ?? shown
    return view ? inspectLighting(view, inspection) : null
  }, [drawn, shown, inspection])
  const activity = Object.values(baking.status).some((x) => x.state === 'baking')
    ? '正在生成模型…'
    : Object.values(baking.status).some((x) => x.state === 'uploading')
      ? '正在保存模型…'
      : activityText(agent.jobs, byID)

  useEffect(() => {
    const previous = window.document.activeElement
    root.current?.focus()
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus()
    }
  }, [])
  useEffect(() => {
    // Before the first read there are no objects yet, only a remembered selection.
    if (!s.view || u.preview?.compare) return
    const sel = ui.getState().selection
    const next = prune(sel, extension?.shareViewport ? shownObjects : objects)
    if (next !== sel) ui.setState({ selection: next })
  }, [objects, ui, s.view, u.preview?.compare, extension?.shareViewport, shownObjects])
  // Selecting what the assistant works on says so; it does not stop anything.
  const lastSelected = useRef(selected)
  useEffect(() => {
    if (lastSelected.current === selected) return
    lastSelected.current = selected
    if (selected.some((id) => bakingIDs.has(id))) ui.setState((st) => noticePatch(st, agentNotice, 'warning'))
    else if (selected.some((id) => recentlyChangedObjects.has(id))) ui.setState((st) => noticePatch(st, '助手刚刚修改了此物件', 'info'))
  }, [selected, bakingIDs, recentlyChangedObjects, ui])
  // The assistant panel sends this with a new run; a scene that cannot be edited is not offered.
  const editable = !!s.base && !s.trashed && !s.missing && !target.locked
  const previewOrtho = u.preview?.compare?.viewLock.ortho
  const shownRender = shown?.render
  const targetName = independent
    ? s.base?.shot_id
      ? target.catalog?.items.find((item) => item.id === s.base?.shot_id)?.title ?? s.base.title
      : '主世界'
    : undefined
  const targetWarning = !independent ? undefined
    : target.locked ? '当前分镜只读，请先切到可编辑的现场'
    : !editable ? '当前现场不可编辑'
    : u.preview ? '请先退出历史预览，再让助手调整现场'
    : s.status !== 'saved' ? '请先完成当前现场的保存'
    : undefined
  useLayoutEffect(() => {
    if (!editable && !independent) return clearSceneContext(documentID)
    const live = shooting && shared ? studio : undefined
    const published = (live ? (live.selected_id ? [live.selected_id] : []) : selected).filter((id) => byID.has(id))
    const names: Record<string, string> = {}
    for (const id of published) {
      const name = byID.get(id)?.name
      if (name) names[id] = name
    }
    const sceneEngine = shownRender ? engineOf(shownRender) : 'workbench'
    const viewEngine = shownRender ? effectiveEngine(u.viewEngine ?? sceneEngine, display, !(previewOrtho ?? u.ortho)) : 'workbench'
    const renderCapability = viewportRenderCapability(u.backend, u.trace, u.probesWarming, sceneEngine, viewEngine, playing)
    setSceneContext({
      documentID,
      ...(independent ? { targetName, targetWarning } : {}),
      ...(s.base?.shot_id ? { shot:fromDocument(s.base) } : {}),
      selected: published,
      names,
      ...(live ? { studio: live } : {}),
      ...(renderCapability ? { renderCapability } : {}),
    })
  }, [documentID, s.base, independent, targetName, targetWarning, studio, shared, shooting, selected, editable, byID, u.backend, u.trace, u.probesWarming, display, u.viewEngine, u.ortho, previewOrtho, shownRender, playing])
  useEffect(() => () => clearSceneContext(documentID), [documentID])
  useEffect(() => {
    const { saver } = view
    const stop = ui.subscribe((state) => saver.ui(state))
    const flush = () => saver.flush()
    window.addEventListener('pagehide', flush)
    return () => {
      stop()
      window.removeEventListener('pagehide', flush)
      saver.flush()
    }
  }, [ui, view])
  useEffect(() => {
    if (!u.notice) return
    const t = window.setTimeout(() => ui.setState({ notice: '', noticeLevel: 'info' }), noticeDurationMs(u.noticeLevel))
    return () => window.clearTimeout(t)
  }, [u.notice, u.noticeLevel, u.noticeSeq, ui])
  // Pushed as they happen: copying undo.notice on every render looped, since
  // each copy re-renders the editor.
  useEffect(() => undo.onNotice((notice) => ui.setState((st) => noticePatch(st, notice))), [undo, ui])

  const notify = (notice: string, level?: NoticeLevel) => {
    if (studioCommands && commandView.current) return commandView.current.notify(notice)
    ui.setState((st) => noticePatch(st, notice, level))
  }
  // Face edit lasts while its object can be edited and stays active; new
  // triangles (another revision, other builtin parameters) clear the selection.
  useEffect(() => {
    const fe = u.faceEdit
    if (!fe || u.preview?.compare) return
    const o = byID.get(fe.objectID)
    const reason = u.preview ? '正在预览历史版本' : s.trashed ? '场景在回收站' : s.missing ? '场景已不存在' : readOnly ? '场景只读' : faceEditBlock(o, usableModel(o), modelOf(o), o ? { shown: shownOf(o.id), locked: lockedOf(o.id) } : undefined)
    if (reason !== null || u.selection.active !== fe.objectID || faceMeshes?.state === 'failed') {
      const why = faceMeshes?.state === 'failed' ? faceMeshes.message : reason
      ui.setState((st) => ({ faceEdit: null, ...(why ? noticePatch(st, `已退出面编辑：${why}`, 'warning') : {}) }))
      return
    }
    const source = o && faceSource(o, modelOf(o))
    if (source && source !== fe.source) {
      ui.setState((st) => ({ faceEdit: { ...fe, source, selected: {} }, ...(selectedCount(fe.selected) ? noticePatch(st, '物件内容变了，面选区已清空', 'warning') : {}) }))
    }
  })
  // Pose mode lasts while its object is there, active, and has a skeleton (design「编辑器状态」).
  useEffect(() => {
    const pm = u.poseMode
    if (!pm || u.preview?.compare) return
    const o = byID.get(pm.objectID)
    const model = o && modelOf(o)
    const oLocked = o ? lockedOf(o.id) : false
    const reason = u.preview ? '正在预览历史版本' : readOnly ? '场景只读' : !o ? '物件已删除' : oLocked ? '物件或其父级已锁定' : !modesFor(o, model, oLocked).includes('pose') ? '模型没有骨架' : u.selection.active !== pm.objectID ? '' : null
    if (reason !== null) {
      ui.setState((st) => ({ poseMode: null, ...(reason ? noticePatch(st, `已退出姿态模式：${reason}`, 'warning') : {}) }))
      return
    }
    const next = prunePoseMode(pm, modelKey(o!.model) ?? undefined, model)
    const toolUnavailable = (u.poseTool === 'ik' && !poseCaps.canIK) || (u.poseTool === 'hips' && !poseCaps.canHips)
      || (u.poseTool === 'fk' && !poseCaps.hasEditableBones)
    if (next !== pm || toolUnavailable) ui.setState({ poseMode: next, ...(toolUnavailable ? { poseTool: 'select' } : {}) })
  })

  /** The modes the active object has; a read-only scene stays in object mode. */
  const modesHere = (): EditorMode[] => (readOnly || u.preview ? ['object'] : modesFor(active ?? undefined, modelOf(active ?? undefined), active ? lockedOf(active.id) : false))

  const poseEntry = useCallback((object: SceneObject, model: SceneModel | undefined) => ({
    poseMode: {
      objectID: object.id,
      selected: [],
      model: modelKey(object.model) ?? undefined,
      fingerprint: model?.manifest?.skeleton?.fingerprint,
    },
    faceEdit: null,
    popup: null,
    propertiesTab: 'pose' as const,
  }), [])

  /** Into mode on the active object, from the wheel or the header; what blocks it says why. */
  const switchMode = (mode: EditorMode) => {
    const now = ui.getState()
    if (mode === modeOf(now) || now.preview?.compare) return
    if (mode === 'object') return ui.setState({ faceEdit: null, poseMode: null })
    if (readOnly || now.preview) return notify(now.preview ? '正在预览历史版本，不能切换模式' : '场景只读，不能切换模式')
    if (mode === 'edit') {
      const reason = faceEditBlock(active ?? undefined, usableModel(active ?? undefined), modelOf(active ?? undefined), active ? { shown: shownOf(active.id), locked: lockedOf(active.id) } : undefined)
      const source = active && faceSource(active, modelOf(active))
      if (reason || !active || !source) return notify(reason ?? '不能面编辑')
      return ui.setState({ faceEdit: { objectID: active.id, source, selected: {}, added: [] }, poseMode: null, popup: null, propertiesTab: 'material' })
    }
    if (!active) return notify('先选中一个带骨骼的角色，再进入姿态模式')
    if (lockedOf(active.id)) return notify('锁定的物件不能进入姿态模式，请先解锁')
    if (!modesFor(active, modelOf(active), false).includes('pose')) return notify('先选中一个带骨骼的角色，再进入姿态模式')
    ui.setState(poseEntry(active, modelOf(active)))
  }

  /** One event on Tab's wheel; a mode it picks is entered. */
  const stepWheel = (e: WheelEvent) => {
    const { wheel, enter } = wheelStep(ui.getState().wheel, e)
    ui.setState({ wheel })
    if (enter) switchMode(enter)
  }
  useEffect(() => {
    const blur = () => stepWheel({ kind: 'blur' })
    window.addEventListener('blur', blur)
    return () => window.removeEventListener('blur', blur)
  })

  /** A selection command in pose mode over the bones drawn (pose/pick.ts). */
  const selectBones = (next: (sel: readonly string[], drawn: readonly string[]) => readonly string[]) => {
    const { poseMode: pm, preview } = ui.getState()
    const p = pm && shownPosables.getState()[pm.objectID]
    if (!pm || preview?.compare) return
    ui.setState({ poseMode: { ...pm, selected: next(pm.selected, p ? bonesOf(p).map((b) => b.key) : []) } })
  }
  /** Pose mode's object: as stored, as the frame shows it, and what its skeleton is (pose/clipboard.ts). */
  const posing = () => {
    const pm = ui.getState().poseMode
    const o = pm && byID.get(pm.objectID)
    const p = pm && shownPosables.getState()[pm.objectID]
    if (!pm || !o || !p) return null
    return { pm, o, shown: shownObjects.find((x) => x.id === pm.objectID) ?? o, target: { prepared: p.prepared, fingerprint: p.skeleton.fingerprint } }
  }
  // A manual move on a shot handed off from the photographer is still one
  // edit of that shot. Do not split the pose between unkeyed timeline entries
  // and the photographer's frame patch. Explicit auto-key and the ordinary
  // timeline outside this handoff keep their existing behavior.
  function continuingShot(state: ReturnType<typeof ui.getState>) {
    return (
      !independent && shared &&
      extension?.shareViewport &&
      !state.preview &&
      !state.playing &&
      !state.autoKey &&
      !state.mutedChannels.size &&
      !Object.keys(state.unkeyed).length &&
      workspace.shotFrame === state.frame &&
      (!activeWork || activeWork.frame === state.frame) &&
      !!stored?.timeline.markers.some((m) => m.frame === state.frame)
    )
  }
  /** One edit of the posed object's bones, including a shared per-shot working frame. */
  const applyPoseEdit = (
    objectID: string,
    pose: PosePatch,
    text: string,
    options?: { merge?: string; targetFrame?: number; poseLibrary?: boolean },
  ): boolean => {
    const before = ui.getState()
    if (stored && !readOnly && continuingShot(before) && (options?.targetFrame ?? before.frame) === before.frame) {
      const conflict = frameConflict(stored, activeWork)
      if (conflict) {
        notify(conflict, 'warning')
        return false
      }
      const base = evaluateChannelsAt(stored, before.frame)
      const current = activeWork ? projectedChannels(base, activeWork) : base
      const actor = current.objects.find((o) => o.id === objectID)
      if (!actor || lockedOf(objectID)) return false
      const next = {
        ...current,
        objects: current.objects.map((o) => (o === actor ? { ...o, pose: mergePose(o.pose, pose) } : o)),
      }
      const patch = framePatch(before.frame, base, next)
      if (sameValue(activeWork, patch)) return false
      undo.clearRedo()
      clearDraftRedo()
      work.record(patch, undo.allocateOrder(), options?.merge ?? Symbol(text))
      notify('已调整本镜 · 可在摄影师模式更新或另存')
      return true
    }
    const sent = edit([{ op: 'update_objects', updates: [{ object_id: objectID, pose }] }], text, options)
    const after = ui.getState()
    return (
      !!sent ||
      after.unkeyed !== before.unkeyed ||
      after.baseline !== before.baseline ||
      after.stashedDrafts !== before.stashedDrafts
    )
  }
  const livePoseTarget = (id: string): PoseTarget => {
    const state = ui.getState()
    const scene = state.preview?.scene ?? session.state.view?.scene
    const object = scene?.objects.find((item) => item.id === id)
    if (!scene || !object) return { rig: null }
    const revision = modelKey(object.model)
    const model = modelOf(object)
    const posable = shownPosableForRevision(id, revision)
    const rig = posable && model?.manifest?.skeleton?.fingerprint === posable.skeleton.fingerprint ? posable : null
    const evaluatedScene = state.preview && !state.preview.compare
      ? evaluateAt(scene, state.frame)
      : evaluatePreviewAt(scene, state.frame, state.mutedChannels)
    const shownScene = state.preview || state.playing ? evaluatedScene : withUnkeyedScene(evaluatedScene, state.unkeyed)
    const shownObject = shownScene.objects.find((item) => item.id === id) ?? withUnkeyed(evaluateObject(object, state.frame), state.unkeyed[id])
    return {
      rig, locked: lockedIn(shownScene.objects)(id), hidden: !shownIn(shownScene.objects)(id),
      loading: !!revision && !rig && model?.usable !== false && modelCache.peek(revision) !== null &&
        (!model?.manifest || !!model.manifest.skeleton?.joints.length),
      pose: shownObject.pose,
    }
  }
  const poseEditingBlocked = readOnly || u.playing || !!u.modal || poseSaveOpen
  const canWritePose = () => {
    const state = ui.getState()
    const sc = session.state
    return !!sc.base && !sc.trashed && !sc.missing && !state.preview && !state.playing && !state.modal
  }
  const blendContext = (): BlendContext | null => {
    const state = ui.getState()
    const pm = state.poseMode
    const scene = session.state.view?.scene
    if (!canWritePose() || !pm || !scene) return null
    const revision = modelKey(scene.objects.find((o) => o.id === pm.objectID)?.model)
    const target = livePoseTarget(pm.objectID)
    if (!revision || !target.rig || target.locked || target.hidden) return null
    return { documentID, objectID: pm.objectID, modelKey: revision, target, frame: state.frame,
      selectedBones: pm.selected, autoKey: state.autoKey }
  }
  const captureID = u.poseMode?.objectID ?? u.selection.active
  const poseSaveReason = readOnly ? '当前场景只读' : u.playing ? '请先暂停播放' : u.modal ? '请先完成当前编辑' : poseSave ? undefined : (() => {
    const object = captureID ? shown?.objects.find((item) => item.id === captureID) : undefined
    if (!object) return '先选中带可编辑骨骼的角色'
    const revision = modelKey(object.model)
    const model = modelOf(object)
    const posable = shownPosableForRevision(object.id, revision)
    const rig = posable && model?.manifest?.skeleton?.fingerprint === posable.skeleton.fingerprint ? posable : null
    const loading = !!revision && !rig && model?.usable !== false && modelCache.peek(revision) !== null &&
      (!model?.manifest || !!model.manifest.skeleton?.joints.length)
    if (lockedOf(object.id)) return '这个角色已锁定'
    if (!shownOf(object.id)) return '这个角色已隐藏'
    if (loading) return '角色模型正在加载'
    return !hasEditablePoseBones({ rig }) ? '先选中带可编辑骨骼的角色' : undefined
  })()
  const captureCurrentPose = (): PoseCapture | null => {
    if (!canWritePose() || livePose.getState()) return null
    const state = ui.getState()
    const id = state.poseMode?.objectID ?? state.selection.active
    const object = session.state.view?.scene.objects.find((o) => o.id === id)
    if (!id || !object) return null
    const target = livePoseTarget(id)
    const summary = modelOf(object)
    const key = modelKey(object.model)
    const manifest = summary?.manifest
    if (!key || !summary || !manifest?.skeleton || !target.rig || target.locked || target.hidden) return null
    const evaluatedPose = structuredClone(target.pose)
    const viewport = handle.current?.poseThumbnailView(id)
    return {
      name: object.name || '未命名姿态', target: { ...target, pose: evaluatedPose },
      selectedBones: [...(state.poseMode?.selected ?? [])],
      source: { document_id: documentID, shot_id:session.state.base?.shot_id, object_id: id, frame: state.frame, revision: session.state.base?.revision,
        model_name: [...(summary.name_hint || object.name || '')].slice(0, 120).join(''),
        ...(object.model?.builtin && { builtin_model_id: object.model.builtin }),
        ...(object.model?.content_revision_id && { model_revision_id: object.model.content_revision_id }) },
      render: async (boneKeys, evaluatedPoseOverride) => {
        const parts = await modelCache.load(key, summary.faces)
        return renderPoseThumbnail({ modelKey: key, parts, manifest, rig: summary.rig, evaluatedPose: evaluatedPoseOverride ?? evaluatedPose, boneKeys, ...viewport })
      },
    }
  }
  const openPoseSave = () => {
    if (poseSaveReason) return
    cancelPosePreviewRef.current?.()
    const snapshot = poseSave ?? captureCurrentPose()
    if (snapshot) {
      setPoseSave(snapshot)
      setPoseSaveOpen(true)
    }
  }
  const refreshPoses = () => setPoseRefresh((value) => value + 1)
  const commitLibraryPose = (id: string, patch: PosePatch, title: string) => {
    if (!canWritePose()) return
    if (applyPoseEdit(id, patch, `套用姿态「${title}」`, { poseLibrary: true })) {
      const state = ui.getState()
      if (!state.poseMode && !state.faceEdit) ui.setState({ selection: { selected: [id], active: id } })
      const object = session.state.view?.scene.objects.find((o) => o.id === id)
      notify(`已将姿态套用到「${object?.name || '未命名角色'}」`)
    } else notify('骨骼的姿态没有变化')
  }
  const applyLibraryPose = (card: ShelfPose, id: string, mirror: boolean, selectedBones?: readonly string[]) => {
    if (!canWritePose()) return
    const target = livePoseTarget(id)
    const match = checkPoseCompatibility(card.pose, target, { selectedBones, mirror })
    if (!match.compatible) return notify(match.reason ?? '无法套用此姿态')
    const { patch } = computePosePatch(card.pose, target, { t: 1, selectedBones, mirror })
    commitLibraryPose(id, patch, card.title)
  }
  const pickPoseDrop = (x: number, y: number) => {
    const element = document.elementFromPoint(x, y)
    const row = element?.closest<HTMLElement>('[data-pose-drop-object-id]')
    const id = row?.dataset.poseDropObjectId ?? (element?.closest('.cc-scene-viewport') ? handle.current?.pickObjectForPoseDrop(x, y) : null)
    const object = id && session.state.view?.scene.objects.find((item) => item.id === id)
    return object ? { id: object.id, name: object.name || '未命名物件', row: row ?? undefined } : null
  }
  /** One edit of the posed object's bones; nothing changed says so. */
  const editBones = (objectID: string, pose: PosePatch, text: string) => {
    if (!applyPoseEdit(objectID, pose, text)) notify('骨骼的姿态没有变化')
  }
  const copyPose = () => {
    const c = posing()
    if (!c) return
    if (!c.pm.selected.length) return notify('先选中骨骼')
    copyBones(c.shown.pose, c.pm.selected, c.target)
    notify(`已复制 ${c.pm.selected.length} 根骨骼的姿态`)
  }
  const pastePose = (mirror: boolean) => {
    const c = posing()
    if (!c) return
    const clip = poseClipboard()
    if (!clip) return notify('剪贴板里没有姿态：先选中骨骼按 Ctrl+C')
    if (!mirror && !c.pm.selected.length) return notify('先选中骨骼')
    const r = mirror ? pasteMirrored(clip, c.target) : pasteBones(clip, c.pm.selected, c.target)
    if (!r) return notify('选中的骨骼不在剪贴板里')
    if ('error' in r) return notify(r.error)
    const patch = mirror ? Object.fromEntries(Object.entries(r.pose).filter(([bone]) => editableBones.includes(bone))) : r.pose
    if (!Object.keys(patch).length) return notify('剪贴板暂无可镜像姿态')
    editBones(c.o.id, patch, mirror ? '镜像粘贴姿态' : '粘贴姿态')
  }
  /** Alt+R (rotation) and Alt+G (the hips' offset) on the selected bones (pose/clear.ts). */
  const clearBones = (rotation: boolean, only?: string) => {
    const c = posing()
    if (!c) return
    if (!c.pm.selected.length) return notify('先选中骨骼')
    const targets = only ? [only] : c.pm.selected
    const patch = rotation ? clearRotations(c.o, targets) : clearHipsOffset(c.o, targets)
    if (!patch) return notify('只有骨盆有位移：选中骨盆再按 Alt+G')
    editBones(c.o.id, patch, rotation ? '清除骨骼旋转' : '清除骨盆位移')
  }
  /** I in pose mode: the selected bones, and what a selected end's IK changed and is not keyed yet. */
  const insertBoneKeys = (only?: string) => {
    stopPlayback()
    const raw = ui.getState().poseMode
    if (!raw) return
    const o = byID.get(raw.objectID)
    const pm = o ? prunePoseMode(raw, modelKey(o.model) ?? undefined, modelOf(o)) : raw
    if (pm !== raw) ui.setState({ poseMode: pm })
    const t = ui.getState()
    const id = pm.objectID
    const paths = only || pm.selected.length
      ? keyPaths(only ? { ...pm, selected: [only] } : pm, (path) => t.unkeyed[id]?.[path] !== undefined || t.baseline[id]?.[path] !== undefined)
      : pendingPosePaths(id, t)
    if (!paths.length) return notify('先选中骨骼再打关键帧')
    insertKeysOn([id], paths)
  }
  /** Alt+I in pose mode: the selected bones' keys at the frame. */
  const deleteBoneKeys = () => {
    const sc = storedScene()
    const pm = ui.getState().poseMode
    if (!sc || !pm) return
    if (!pm.selected.length) return notify('先选中骨骼')
    const ops = deleteKeysAt(sc, [pm.objectID], ui.getState().frame, keyPaths(pm, () => false))
    if (!ops.length) return notify('选中的骨骼在当前帧没有关键帧')
    writeKeys(ops, '删除骨骼的关键帧')
  }
  /** A bone's key state at the frame for its outline: a key here on either of its channels, or a channel. */
  const boneKeyState = (key: string): BoneKeyState => {
    const o = u.poseMode && byID.get(u.poseMode.objectID)
    const paths = key === 'hips' ? [poseChannel(key), poseChannel(key, true)] : [poseChannel(key)]
    const states = o ? paths.map((path) => keyStateOf(o, path, u.frame, {})) : []
    return states.includes('key') ? 'key' : states.includes('animated') ? 'animated' : undefined
  }

  /** A selection command in face edit, once the meshes are ready. */
  const selectFaces = (next: (sel: FaceSelection, meshes: readonly EditMesh[]) => FaceSelection) => {
    const { faceEdit: fe, preview } = ui.getState()
    if (!fe || preview?.compare || faceMeshes?.state !== 'ready') return
    ui.setState({ faceEdit: { ...fe, selected: next(fe.selected, faceMeshes.meshes) } })
  }
  const facePick = (hit: { key: string; triangle: number } | null, shift: boolean, linked: boolean) =>
    selectFaces((sel, meshes) => {
      const mesh = hit ? meshes.find((m) => m.key === hit.key) : undefined
      if (linked) return mesh && hit ? linkedPick(shift ? sel : {}, mesh, hit.triangle) : shift ? sel : {}
      const shape = mesh?.shape()
      const patch = hit && shape ? (shape.patches[shape.patchOf[hit.triangle]] ?? []) : []
      return clickPatch(sel, mesh ? mesh.key : null, patch, shift)
    })
  /** The object's assignment as it is now, and the slots its GLB has. */
  const facesOf = (o: SceneObject) =>
    o.kind === 'primitive' ? { faces: o.primitive?.faces, glbSlots: ['main'] } : { faces: modelOf(o)?.faces, glbSlots: (modelOf(o)?.manifest?.slots ?? []).map((x) => x.id) }
  /** 「选择」 / 「取消选择」 on a slot: its triangles added to the selection or taken out. */
  const selectSlot = (slot: string, add: boolean) =>
    selectFaces((sel, meshes) => {
      const fe = ui.getState().faceEdit
      const o = fe && byID.get(fe.objectID)
      if (!o) return sel
      const theirs = slotFaces(facesOf(o).faces, meshes, slot)
      const all = meshes.map((m) => {
        const out = new Set(theirs[m.key] ?? [])
        return [m.key, add ? [...(sel[m.key] ?? []), ...out] : (sel[m.key] ?? []).filter((t) => !out.has(t))] as const
      })
      return Object.fromEntries(all.filter(([, t]) => t.length).map(([k, t]) => [k, [...new Set(t)].sort((a, b) => a - b)]))
    })
  /**
   * 「指定」: the selected faces to a slot, one revision. A model derives a
   * revision over the same GLB, drawn from the bytes face edit read until
   * the receipt names it; the selection stays for the next slot.
   */
  const assignSlot = async (slot: string, applyToAll: boolean) => {
    const fe = ui.getState().faceEdit
    const o = fe && byID.get(fe.objectID)
    if (!fe || !o || readOnly || faceMeshes?.state !== 'ready') return
    if (!selectedCount(fe.selected)) return notify('先选中要指定的面')
    const { faces, glbSlots } = facesOf(o)
    const next = assignFaces(faces, faceMeshes.meshes, fe.selected, slot, { builtin: o.kind === 'primitive', glbSlots })
    if ('error' in next) return notify(next.error)
    const label = `给「${o.name || '物件'}」指定面到 ${slot}`
    const done = () => {
      const now = ui.getState().faceEdit
      if (now?.objectID === fe.objectID && now.source === fe.source) ui.setState({ faceEdit: { ...now, added: now.added.filter((x) => x !== slot) } })
    }
    if (o.kind === 'primitive') {
      if (edit(assignOps(o, next.faces, { scope: 'this', objectIDs: [o.id] }), label)) done()
      return
    }
    const from = o.model?.content_revision_id
    const model = modelOf(o)
    if (!from || !model) return
    const fork = forkPlan(objects, o.id, model.content_id || undefined, applyToAll)
    let glb: ArrayBuffer
    try {
      glb = await modelCache.bytes(from)
    } catch {
      return notify('模型读取失败，面分配没有保存')
    }
    if (session.state.view?.scene.objects.find((x) => x.id === o.id)?.model?.content_revision_id !== from) return notify('物件的模型刚被换掉，面分配没有保存')
    const id = newIntentID()
    const placeholder = localRevision(id, derivedRef)
    modelCache.register(placeholder, { glb, summary: { ...model, content_id: fork.baseContentID ?? localContent(id, derivedRef), faces: next.faces } })
    if (!edit(assignOps(o, next.faces, fork), label, { id })) {
      modelCache.unregister(placeholder)
      return notify('场景现在不能编辑，面分配没有保存')
    }
    done()
  }
  const requestFaceAssignment = (slot: string, source: Extract<Popup, { kind: 'face-assign' }>['source']) => {
    const fe = ui.getState().faceEdit
    if (!fe || !faceObject || readOnly || faceMeshes?.state !== 'ready' || !selectedCount(fe.selected)) return
    const shared = sharingInstances(objects, fe.objectID).sort()
    if (shared.length) ui.setState({ popup: { kind: 'face-assign', slot, source, edit: fe, shared } })
    else void assignSlot(slot, false)
  }
  const facePrompt = u.popup?.kind === 'face-assign' ? u.popup : null
  const cancelFacePrompt = () => {
    ui.setState({ popup: null })
    root.current?.focus({ preventScroll: true })
  }
  const faceConfirmation = facePrompt && (
    <FaceAssignmentCard
      slot={facePrompt.slot}
      shared={facePrompt.shared.length}
      onCancel={cancelFacePrompt}
      onAssign={(all) => {
        cancelFacePrompt()
        if (ui.getState().faceEdit !== facePrompt.edit || !sameValue(sharingInstances(storedScene()?.objects ?? [], facePrompt.edit.objectID).sort(), facePrompt.shared)) {
          return notify('面选区或共用实例已变化，请重新指定')
        }
        void assignSlot(facePrompt.slot, all)
      }}
    />
  )
  useEffect(() => {
    if (facePrompt && (readOnly || facePrompt.edit !== u.faceEdit ||
      (facePrompt.source === 'npanel' && !u.npanelOpen) ||
      (facePrompt.source === 'material' && (u.propertiesTab !== 'material' || !workspaceLayout.leftWidth)))) {
      ui.setState({ popup: null })
    }
  }, [facePrompt, readOnly, u.faceEdit, u.npanelOpen, u.propertiesTab, ui, workspaceLayout.leftWidth])
  const addSlot = () => {
    const { faceEdit: fe, preview } = ui.getState()
    const o = fe && byID.get(fe.objectID)
    if (!fe || !o || preview || readOnly || faceMeshes?.state !== 'ready') return
    const taken = [...slotsOf(o, modelOf(o)).map((x) => x.slot), ...fe.added]
    if (taken.length >= MAX_MATERIAL_SLOTS) return notify(materialSlotLimitReason)
    ui.setState({ faceEdit: { ...fe, added: [...fe.added, newSlotName(taken)] } })
  }
  const pickLinked = () => {
    const hit = handle.current?.faceUnderPointer()
    if (!hit) return notify('把指针放在物件上再按 L，选中它相连的部分')
    selectFaces((sel, meshes) => {
      const mesh = meshes.find((m) => m.key === hit.key)
      return mesh ? linkedPick(sel, mesh, hit.triangle) : sel
    })
  }
  /** Editing what the assistant works on goes ahead, with the soft notice. */
  const warnAgentTargets = (ids: readonly string[], units: readonly string[], draft: boolean) => {
    if (ids.some((id) => recentlyChangedObjects.has(id)) ||
        units.some((unit) => recentUnits.has(unit))) {
      notify(draft ? '助手刚刚修改了这项设置，你的改动已暂存为本地草稿' : '助手刚刚修改了这项设置，你的改动已正常生效')
      return true
    } else if (ids.some((id) => bakingIDs.has(id))) notify(agentNotice)
    return false
  }
  const warnAgent = (ops: readonly WireOp[]) => {
    const channels = [...animationPaths(ops)]
    const keyed = editedTargetsFromKeys(channels.map((key) => key.split('|', 1)[0]),
      channels.filter((key) => key.startsWith(`${SCENE_TARGET}|`)).map((key) => key.slice(SCENE_TARGET.length + 1)))
    warnAgentTargets([...editedObjects(ops), ...keyed.objects], [...editedGlobalUnits(ops), ...keyed.units], false)
  }
  /**
   * Every edit goes through the timeline first (design「编辑分流」): a keyed
   * property takes a key or waits unkeyed, a first change of one without a
   * channel keeps its value before for I. Nothing may be left to send.
   */
  const unmuteEditedChannels = (paths: ReadonlySet<string>) => {
    const current = ui.getState().mutedChannels
    const next = new Set(current)
    for (const path of paths) next.delete(path)
    if (next.size !== current.size) ui.setState((st) => ({ mutedChannels: next, ...noticePatch(st, '已自动取消该通道静音', 'info') }))
  }
  const routePropertyEdit = (scene: Scene, ops: WireOp[], state: ReturnType<typeof ui.getState> & { poseBaseWithoutChannel?: boolean }) => {
    if (bindings?.edit && scene.objects.some(o=>o.bone_links?.length)) {
      const current=withUnkeyedScene(evaluatePreviewAt(scene,state.frame,state.mutedChannels),state.unkeyed)
      ops = bindings.edit(scene, current, state.frame, ops, scope)
    }
    if (!state.mutedChannels.size) return routeEdit(scene, ops, {...state,scope})
    const shown = withUnkeyedScene(evaluatePreviewAt(scene, state.frame, state.mutedChannels), state.unkeyed)
    const before: Scene = { ...shown, timeline: scene.timeline }
    const after = applyOps({ scene: before, title: '' }, ops).scene
    const beforeObjects = new Map(before.objects.map((object) => [object.id, object]))
    const afterObjects = new Map(after.objects.map((object) => [object.id, object]))
    const edited = animationPaths(ops)
    const echoes: { id: string; path: string; value: unknown }[] = []
    let comparisonDrafts = state.unkeyed
    for (const key of state.mutedChannels) {
      const split = key.indexOf('|')
      const id = key.slice(0, split)
      const path = key.slice(split + 1)
      const fromObject = beforeObjects.get(id)
      const toObject = afterObjects.get(id)
      const from = id === SCENE_TARGET ? sceneBaseValue(before, path) : fromObject && baseValue(fromObject, path)
      const to = id === SCENE_TARGET ? sceneBaseValue(after, path) : toObject && baseValue(toObject, path)
      if (to !== undefined && !sameValue(from, to)) edited.add(key)
      if (from !== undefined && state.unkeyed[id]?.[path] === undefined) {
        // Whole transforms and environment updates echo the muted display.
        // Compare against that display without turning its temporary values into drafts.
        comparisonDrafts = withDraftValue(comparisonDrafts, id, path, from)
        echoes.push({ id, path, value: from })
      }
    }
    const routed = routeEdit(scene, ops, { ...state, scope,unkeyed: comparisonDrafts })
    for (const { id, path, value } of echoes) {
      if (!edited.has(channelKey(id, path)) || sameValue(routed.unkeyed[id]?.[path], value)) {
        routed.unkeyed = withoutDraftPaths(routed.unkeyed, id, [path])
      }
    }
    unmuteEditedChannels(edited)
    return routed
  }

  const edit = (
    ops: WireOp[], label: string, options?: Parameters<typeof session.edit>[2] & { targetFrame?: number; poseLibrary?: boolean },
  ) => {
    if (ui.getState().preview || target.locked) return null
    stopPlayback()
    const view = session.state.view?.scene
    const current = ui.getState()
    const { targetFrame, poseLibrary, ...sessionOptions } = options ?? {}
    const t = targetFrame === undefined || targetFrame === current.frame
      ? current : { ...current, ...navigateFrame(current, targetFrame, { scene: view }) }
    let routed: ReturnType<typeof routePropertyEdit>
    try {
      routed = view ? routePropertyEdit(view, ops, { ...t, poseBaseWithoutChannel: poseLibrary }) : { ops, unkeyed: t.unkeyed, baseline: t.baseline }
    } catch (err) {
      notify((err as Error).message,'warning')
      return null
    }
    if (view && poseLibrary) routed.ops = withoutNoops(routed.ops, { scene: view, title: '' })
    const coupledID = poseLibrary && routed.ops.length && routed.unkeyed !== t.unkeyed ? newIntentID() : undefined
    const historyOrder = coupledID ? undo.allocateOrder() : undefined
    const projected = view && routed.ops.length ? applyOps({ scene: view, title: '' }, routed.ops).scene : view
    const lightWrites = ops.flatMap((op) => op.op === 'update_objects'
      ? op.updates.filter((update) => update.light?.intensity !== undefined || update.light?.type !== undefined) : [])
    if (routed.unkeyed !== t.unkeyed || routed.baseline !== t.baseline || lightWrites.length > 0) {
      const beforeDraft = routed.unkeyed !== t.unkeyed ? current : null
      const freshLightIDs = new Set<string>()
      const nextScene = projected
      for (const update of lightWrites) {
        const id = update.object_id
        const before = view?.objects.find((object) => object.id === id)?.light
        const after = nextScene?.objects.find((object) => object.id === id)?.light
        if (view && nextScene && before && after && before.type !== after.type) {
          if (canReliablyConvertLightIntensity(before, after, worldAreaScale(view.objects, id), worldAreaScale(nextScene.objects, id))) freshLightIDs.add(id)
        } else if (update.light?.intensity !== undefined) freshLightIDs.add(id)
      }
      ui.setState(draftsAfterFrameEdit(current, {
        ...t,
        unkeyed: routed.unkeyed,
        baseline: routed.baseline,
        activeDraftMeta: stampActiveDraftMeta(nextScene, routed.unkeyed, routed.baseline, t.activeDraftMeta, freshLightIDs),
      }))
      if (beforeDraft) recordDraftStep(label, beforeDraft, ui.getState(), coupledID, historyOrder)
    }
    let warnedDraft = false
    if (routed.unkeyed !== t.unkeyed) {
      const touched = Object.entries(routed.unkeyed).flatMap(([id, paths]) =>
        Object.entries(paths).filter(([path, value]) => !sameValue(value, t.unkeyed[id]?.[path]))
          .map(([path]) => ({ id, path })))
      const targets = editedTargetsFromKeys(touched.map(({ id }) => id),
        touched.filter(({ id }) => id === SCENE_TARGET).map(({ path }) => path))
      warnedDraft = warnAgentTargets(targets.objects, targets.units, true)
    }
    if (!routed.ops.length) return null
    const nextOptions = isScrubCommit() ? { ...sessionOptions, merge: undefined } : sessionOptions
    const out = session.edit(routed.ops, label, {
      ...nextOptions,
      ...(coupledID && { id: coupledID, coupledID, historyOrder, merge: undefined }),
    })
    if (!out && coupledID) settlePoseDraft(coupledID, 'rollback')
    if (out) {
      if (view && projected) {
        const pathsByID: Record<string, string[]> = {}
        for (const bucket of Object.values(ui.getState().stashedDrafts)) {
          for (const [id, paths] of Object.entries(changedDraftBaselines(view, projected, bucket.baseline))) {
            pathsByID[id] = [...(pathsByID[id] ?? []), ...paths]
          }
        }
        for (const [id, paths] of Object.entries(routed.baseline)) {
          const fresh = Object.keys(paths).filter((path) => !sameValue(paths[path], t.baseline[id]?.[path]))
          if (fresh.length) pathsByID[id] = [...(pathsByID[id] ?? []), ...fresh]
        }
        ui.setState((state) => ({
          stashedDrafts: invalidateStashedBaselines(state.stashedDrafts, pathsByID, activeBucketKey(t.frame)),
        }))
      }
      if (!warnedDraft) warnAgent(routed.ops)
    }
    return out
  }

  /** Check the captured bone against the same frame, including its current local draft. */
  const isPoseEditCurrent = (context: PoseEditContext): boolean => {
    const state = ui.getState()
    const sc = storedScene()
    if (context.documentID !== documentID || !sc || !session.state.base || session.state.trashed || session.state.missing || state.preview) return false
    const o = sc.objects.find((object) => object.id === context.objectID)
    if (!o || modelKey(o.model) !== context.modelKey) return false
    const model = summaryOf(session.state.base.models ?? {}, o.model) ??
      modelCache.local.getState()[context.modelKey]?.summary ?? summaryOf(modelCache.known.getState(), o.model) ?? modelOf(o)
    const oLocked = lockedIn(sc.objects)(o.id)
    if (oLocked || !modesFor(o, model, oLocked).includes('pose') ||
        model?.manifest?.skeleton?.fingerprint !== context.fingerprint || !model?.manifest?.skeleton ||
        !prunePoseMode({ objectID: o.id, selected: [context.boneKey] }, context.modelKey, model).selected.length) return false
    const at = context.frame === state.frame ? state : { ...state, ...navigateFrame(state, context.frame, { scene: sc }) }
    const shownAt = withUnkeyedScene(evaluatePreviewAt(sc, context.frame, at.mutedChannels), at.unkeyed)
    if (!shownIn(shownAt.objects)(o.id)) return false
    const rotationPath = poseChannel(context.boneKey)
    const positionPath = poseChannel(context.boneKey, true)
    const animation = { ...o.animation }
    for (const path of [rotationPath, positionPath]) {
      if (at.mutedChannels.has(channelKey(o.id, path))) delete animation[path]
    }
    const pose = withUnkeyed(evaluateObject({ ...o, animation }, context.frame), at.unkeyed[o.id]).pose?.[context.boneKey]
    return sameValue(context.startQuat, pose?.rotation ?? restRotation) && sameValue(context.startHips, pose?.position ?? restPosition)
  }
  const commitPoseField = (context: PoseEditContext, patch: PosePatch): boolean => {
    if (!isPoseEditCurrent(context)) {
      notify('目标已切换，未提交的骨骼输入已取消')
      return false
    }
    const { objectID, boneKey, frame } = context
    const position = !!patch[boneKey]?.position
    return applyPoseEdit(objectID, patch, position ? '调整骨盆位移' : '调整骨骼旋转', {
      targetFrame: frame,
      merge: position ? hipsPositionMergeKey(objectID, frame) : boneRotationMergeKey(objectID, boneKey, frame),
    })
  }
  const select = (ids: string[]) => {
    if (ui.getState().preview?.compare) return
    const next = { selected: ids, active: ids.at(-1) ?? null }
    ui.setState({ selection: next })
    if (studioCommands) commandView.current?.select(next)
  }
  /** The selection a transform moves: topmost, effectively unlocked. */
  const movable = () => topmost(selected, shownObjects).filter((id) => !lockedOf(id))
  const label = (verb: string, ids: string[]) => objectsLabel(verb, ids.length, byID.get(ids[0])?.name)

  /** Keys stay in the parent's space (Epic「层级与通道」): under another parent a keyed transform shows elsewhere in other shots. */
  const warnKeyedReparent = (op: WireOp) => {
    if (op.op !== 'reparent_objects') return
    const keyed = op.moves.some((m) => Object.keys(byID.get(m.object_id)?.animation ?? {}).some((p) => p.startsWith('transform.')))
    if (keyed) notify('改挂的物件记了位置、旋转或缩放关键帧，其他帧的位置可能跳变')
  }
  /** Ctrl+G, Ctrl+Alt+G, Ctrl+P and Alt+P: one edit each, keeping world positions. */
  const regroup = (action: 'group' | 'ungroup' | 'parent' | 'clear-parent') => {
    const sel = { selected, active: active?.id ?? null }
    // World positions as this frame shows them; only base transforms are written.
    const r =
      action === 'group'
        ? groupSelection(shownObjects, sel)
        : action === 'ungroup'
          ? ungroupSelection(shownObjects, sel)
          : action === 'parent'
            ? parentToActive(shownObjects, sel)
            : clearParent(shownObjects, sel)
    if (!r) return
    if ('error' in r) return notify(r.error)
    if (!edit([r.op], r.label, r.inverse ? { inverse: r.inverse } : undefined)) return
    warnKeyedReparent(r.op)
    if (action === 'group' && r.op.op === 'reparent_objects') {
      const g = r.op.create_groups?.[0]
      if (g) select([g.id])
    }
  }

  const slotNamesOf = (o: SceneObject) => slotsOf(o, modelOf(o)).map((x) => x.slot)
  /** 复制材质到选中物件: one update of every target, one undo step. */
  const copyMaterialsToSelected = (sourceID: string) => {
    const updates = copyMaterials(objects, sourceID, selected, slotNamesOf)
    if (!updates.length) return notify('选中的物件没有对应的材质槽位')
    edit([{ op: 'update_objects', updates }], label('复制材质到', updates.map((x) => x.object_id)))
  }
  const drop = (moving: string[], target: string, place: DropPlace) => {
    const r = dropRows(shownObjects, moving, target, place)
    if (!r) return
    if ('error' in r) return notify(r.error)
    if (edit([r.op], r.label, r.inverse ? { inverse: r.inverse } : undefined)) warnKeyedReparent(r.op)
  }

  const transform = (mode: Mode) => {
    stopPlayback()
    const pm = ui.getState().poseMode
    if (pm) {
      // Pose mode: R turns the selected bones; G drags the active one, a hand or foot by IK or the hips; S does nothing.
      if (mode === 'scale') return notify('骨骼不能缩放')
      if (!pm.selected.length) return notify('先选中骨骼')
      if (mode === 'grab') {
        if (!handle.current?.startBoneTransform(pm.objectID, pm.selected, 'grab')) notify('这根骨骼只能旋转（R）；拖动手或脚用 IK')
        return
      }
      if (!handle.current?.startBoneTransform(pm.objectID, pm.selected, 'rotate')) notify('选中的骨骼不能旋转')
      return
    }
    const ids = movable()
    if (!ids.length) return notify(selected.length ? '锁定的物件不能变换，先在属性栏解锁' : '先选中物件')
    handle.current?.startTransform(mode, ids, { label: label(mode === 'grab' ? '移动' : mode === 'rotate' ? '旋转' : '缩放', ids) })
  }
  const remove = (ids: string[]) => {
    if (!ids.length) return
    const sc = storedScene()
    const gone = sc ? subtree(sc.objects, ids) : new Set(ids)
    if (extension?.sceneCommands && [...gone].some(id=>lockedOf(id)))
      return notify('要删除的物件或下级已锁定，请先解锁。','warning')
    const pending = extension?.sceneCommands ? work.store.getState().active : undefined
    const dependency = pending && removalDependency(pending, gone)
    if (dependency) return notify('其他物件有未记录的' + dependency + '调整，请先更新本镜或撤销该调整。', 'warning')
    const attached = sc?.objects.filter((o) => !gone.has(o.id) && o.bone_links?.some((k) => gone.has(k.actor_id ?? '')))
    if(attached?.length&&!window.confirm('将从整个场景删除骨架。'+attached.length+' 件关联物会在各取景标记和关系键处保留位置，帧间运动会改为分段固定。继续删除？'))return
    const affectedShots = sc
      ? sc.timeline.markers.filter((m) => m.camera_object_id && gone.has(m.camera_object_id)).length
      : 0
    if (extension?.sceneCommands && affectedShots &&
        !window.confirm('此操作将从整个场景删除机位，影响 '+affectedShots+' 个分镜。继续删除？')) return
    const coupled = pending && [...gone].some(id => pending.values[id] || pending.links[id])
      ? { coupledID: newIntentID(), historyOrder: undo.allocateOrder() }
      : undefined
    if (!edit([{ op: 'remove_objects', object_ids: ids }], label('删除', ids), coupled)) return
    if (coupled) work.detach(coupled.coupledID, gone, coupled.historyOrder)
    if (affectedShots > 0) {
      notify(`已删除摄像机，有 ${affectedShots} 个分镜需重新绑定机位`, 'warning')
    }
  }
  const duplicateAndMove = () => {
    stopPlayback()
    const ids = topmost(selected, shownObjects)
    if (!ids.length) return notify('先选中物件')
    if (ids.some((id) => lockedOf(id))) return notify('锁定的物件不能复制，请先解锁')
    const copies = duplicate(objects, ids, undefined, shownObjects)
    const copied = new Set(copies.map((c) => c.id))
    const roots = copies.filter((c) => !c.parent_id || !copied.has(c.parent_id)).map((c) => c.id)
    if (studioCommands) {
      const revision=s.base?.revision
      if (!commandView.current?.duplicate(copies,roots,next=>{
        if (session.state.base?.revision!==revision || session.hasUnsaved()) return notify('场景已更新，请重新复制。','warning')
        const pending = edit([{op:'add_objects',objects:copies}],label('复制',ids),{held:true})
        if(!pending)return
        const moves=next.filter(o=>roots.includes(o.id)).map(o=>({id:o.id,...o.transform}))
        edit([transformOp(moves)],pending.label)
        session.release(pending.id)
        select(roots)
      })) notify('当前物件无法复制移动','warning')
      return
    }
    const held = edit([{ op: 'add_objects', objects: copies }], label('复制', ids), { held: true })
    if (!held) return
    select(roots)
    // The copies exist in the 3D scene once React has rendered them.
    let tries = 0
    const start = () => {
      if (handle.current?.startTransform('grab', roots, { held: held.id, label: held.label })) return
      if (++tries < 5) requestAnimationFrame(start)
      else session.release(held.id)
    }
    requestAnimationFrame(start)
  }
  const addCamera = () => {
    const pose = commandSurface()?.viewPose()
    if (!pose) return
    // Under a physical sky the default camera's exposure carries over (Epic revision v5): ambient metering with its compensation, or by hand as bright as the view.
    const render = shown?.render
    const exposure =
      shown?.environment.sky.kind !== 'physical' || !render
        ? undefined
        : render.exposure_mode === 'manual'
          ? { exposure_mode: 'manual' as const, ...newCameraExposure(render.exposure_ev100, cameraDefaults.f_stop) }
          : { exposure_mode: 'ambient' as const, exposure_compensation: render.exposure_compensation }
    const o = newCamera(pose, objects, undefined, exposure)
    if (edit([{ op: 'add_objects', objects: [o] }], `添加「${o.name}」`)) {
      select([o.id])
      ui.setState({ lastCamera: o.id })
    }
  }
  /** Above where the pointer is, facing the way the view looks. */
  const addLight = (type: keyof typeof lightLabels, at?: { x: number; y: number }, studio: boolean | Exclude<Modifier, 'custom'> = false) => {
    const pose = commandSurface()?.viewPose()
    if (!pose && !studio) return
    // The add menu can be used before the first GPU frame is ready.
    const o = newLight(
      type,
      commandSurface()?.groundPoint(at) ?? [0, 0, studio ? 1.5 : 0],
      pose?.rotation ?? [-Math.sin(0.15), 0, 0, Math.cos(0.15)],
      objects,
    )
    if (studio) {
      o.name = '摄影灯 ' + (1 + objects.filter((obj) => obj.light).length)
      o.light = studioLamp(kitFor(studio === true ? 'octa' : studio))
    }
    if (edit([{ op: 'add_objects', objects: [o] }], `添加「${o.name}」`)) select([o.id])
  }
  const addEmpty = () => {
    const o = newEmpty(commandSurface()?.centrePoint() ?? [0, 0, 0], objects)
    if (edit([{ op: 'add_objects', objects: [o] }], `添加「${o.name}」`)) select([o.id])
  }
  /** On what the view's centre looks at; another volume's bounds are passed through (Viewport.tsx centrePoint). */
  const addVolume = (shape: keyof typeof volumeLabels) => {
    const o = newVolume(shape, commandSurface()?.centrePoint() ?? [0, 0, 0], objects)
    if (edit([{ op: 'add_objects', objects: [o] }], `添加「${o.name}」`)) select([o.id])
  }
  /**
   * 0 looks through the active camera, else the last one used, else the
   * first. In the camera view it goes back to the view it came from, unless
   * another camera is active: then it looks through that one.
   */
  const cameraView = () => {
    if (ui.getState().preview?.compare) return
    if (u.cameraView && !(active?.kind === 'camera' && active.id !== u.cameraView)) {
      ui.setState({ cameraView: null })
      return
    }
    const cameras = (shown?.objects ?? []).filter((o) => o.kind === 'camera')
    const target = active?.kind === 'camera' ? active : (cameras.find((c) => c.id === u.lastCamera) ?? cameras[0])
    if (!target) return notify('场景里没有摄像机，先在「添加」菜单里添加摄像机')
    ui.setState({ cameraView: target.id, lastCamera: target.id })
  }
  const openMerge = () => {
    const state = ui.getState()
    if (readOnly || state.preview) return notify('当前只读或正在预览，不能合并模型')
    if (state.playing) stopPlayback()
    if (state.modal || state.faceEdit || state.poseMode) return notify('请先退出当前编辑模式，再合并模型')
    if (mergeModal?.busy) return
    const plan = collectMergePlan(objects, state.selection, models, (rev) => modelCache.peek(rev) ?? null)
    if ('error' in plan) return notify(plan.error)
    const hiddenAtFrame = plan.included.find((o) => !shownOf(o.id))
    if (hiddenAtFrame) return notify(`不能合并隐藏物件「${hiddenAtFrame.name || hiddenAtFrame.id}」，请先显示后再合并`)
    const bottomShearErr = checkMergeSurvivorShear(objects, plan, 'bottom-center')
    if (bottomShearErr && (!plan.activeSource || checkMergeSurvivorShear(objects, plan, 'active'))) {
      return notify(bottomShearErr)
    }
    setMergeModal({ plan, busy: false, error: '' })
  }

  const closeMerge = () => {
    if (mergeModal?.busy) {
      mergeAbort.current?.cancel()
      return
    }
    setMergeModal(null)
    root.current?.focus({ preventScroll: true })
  }

  const confirmMerge = async ({ name, originMode }: { name: string; originMode: MergeOriginMode }) => {
    if (!mergeModal || mergeModal.busy) return
    const { plan } = mergeModal
    const snapshotObjects = session.state.view?.scene.objects
    if (!snapshotObjects || !stillValidForMerge(snapshotObjects, plan)) {
      setMergeModal(null)
      notify('参与合并的物件刚被修改，请重新合并', 'warning')
      return
    }
    const preShearErr = checkMergeSurvivorShear(snapshotObjects, plan, originMode)
    if (preShearErr) {
      setMergeModal({ plan, busy: false, error: preShearErr })
      return
    }
    const baseline = session.baseline(plan.frozenUnits, plan.frozenModels)
    if (!baseline) {
      setMergeModal({ plan, busy: false, error: '场景当前不可编辑，请重新合并' })
      return
    }
    const controller = new AbortController()
    let userCancelled = false
    let finished = false
    const handle = {
      controller,
      cancel: () => {
        userCancelled = true
        controller.abort()
      },
    }
    mergeAbort.current = handle
    setMergeModal({ plan, busy: true, error: '' })
    const uploaded: Upload[] = []
    try {
      const modelData = new Map<string, SourceModelData>()
      const revisions = [...new Set(plan.sources.map((o) => o.model?.content_revision_id).filter((r): r is string => !!r))]
      for (const rev of revisions) {
        const summary = models[rev]
        if (!summary?.usable) throw new Error('部分源模型不可用，请刷新后再合并')
        const parts = await modelCache.load(rev, summary.faces)
        if (controller.signal.aborted) return
        if (summary.manifest?.skeleton || parts.skeleton) {
          throw new Error('不能合并带骨骼蒙皮的模型')
        }
        modelData.set(rev, { parts, summary })
      }

      const baked = await bakeMergeToGLB({
        objects: snapshotObjects,
        plan,
        originMode,
        getModelData: (o) => {
          const rev = o.model?.content_revision_id
          const entry = rev ? modelData.get(rev) : undefined
          if (!entry) throw new Error(`模型「${o.name || o.id}」尚未加载完成`)
          return entry
        },
      })
      if (controller.signal.aborted) return

      const mergedID = newObjectID()
      const built = buildMergeReplacement({
        objects: snapshotObjects,
        plan,
        pivotWorld: baked.pivotWorld,
        mergedID,
        modelRef: { ref: 'merged' },
        name,
        materialSlots: baked.materialSlots,
      })
      if ('error' in built) throw new Error(built.error)

      const thumbBlob = await renderMergedThumbnail(baked.glb, baked.manifest, baked.materialSlots)
      if (controller.signal.aborted) return

      const normalizedName = built.mergedObject.name
      const safeName = normalizedName.replace(/[^\w\u4e00-\u9fa5-]+/g, '_').slice(0, 40) || 'merged'
      const stageUpload = (file: File, declared: Parameters<typeof uploadGenerated>[1]) =>
        uploadGenerated(file, declared, { kind: 'staged' }, controller.signal).then((up) => {
          if (finished || controller.signal.aborted) {
            void discardUpload(up)
            return up
          }
          uploaded.push(up)
          return up
        })
      const [glbUpload, thumbUpload] = await Promise.all([
        stageUpload(new File([baked.glb], `${safeName}.glb`, { type: 'model/gltf-binary' }), { kind: 'model', mime: 'model/gltf-binary' }),
        stageUpload(new File([thumbBlob], 'thumbnail.png', { type: 'image/png' }), { kind: 'image', mime: 'image/png' }),
      ])
      if (controller.signal.aborted) return

      const frozen = session.baselineOf(baseline.id)
      const liveObjects = session.state.view?.scene.objects ?? []
      if (!frozen || frozen.broken || !stillValidForMerge(liveObjects, plan)) {
        throw new Error('参与合并的物件刚被修改，请重新合并')
      }

      const intentID = newIntentID()
      const placeholder = localRevision(intentID, 'merged')
      modelCache.register(placeholder, {
        glb: baked.glb,
        summary: {
          content_id: localContent(intentID, 'merged'),
          usable: true,
          manifest: baked.manifest,
          generator: { language: 'merged', mount: baked.mount },
          name_hint: normalizedName,
          faces: null,
          merge: { source_count: baked.sourceCount },
        },
      })
      const commitOp: WireOp = {
        op: 'commit_model',
        ref: 'merged',
        glb_upload_id: glbUpload.id,
        thumbnail_upload_id: thumbUpload.id,
        generator: { language: 'merged', mount: baked.mount },
        merge: { source_count: baked.sourceCount },
        manifest: baked.manifest,
        name_hint: normalizedName,
      }
      const queued = session.edit(
        [commitOp, built.replaceOp],
        `合并 ${baked.sourceCount} 个物件为「${normalizedName || '合并模型'}」`,
        { baseline: baseline.id, id: intentID, inverse: built.inverseOp },
      )
      if (!queued) {
        modelCache.unregister(placeholder)
        throw new Error('场景当前不可编辑，请重新合并')
      }
      pendingMergedPlaceholders.current.set(intentID, placeholder)
      uploaded.length = 0
      setMergeModal(null)
      select([mergedID])
      notify(
        baked.mixedUV
          ? `已合并 ${baked.sourceCount} 个物件（部分源物件无 UV，含贴图的材质槽将自动使用三平面映射）`
          : `已合并 ${baked.sourceCount} 个物件为「${normalizedName || '合并模型'}」`,
      )
      root.current?.focus({ preventScroll: true })
    } catch (e) {
      if (userCancelled) return
      controller.abort()
      const msg = e instanceof Error ? e.message : errorMessage(e)
      setMergeModal((cur) => (cur ? { ...cur, busy: false, error: msg } : null))
    } finally {
      finished = true
      session.dropBaseline(baseline.id)
      if (mergeAbort.current === handle) mergeAbort.current = null
      for (const up of uploaded) void discardUpload(up)
      if (userCancelled) {
        setMergeModal(null)
        root.current?.focus({ preventScroll: true })
      }
    }
  }

  // A single editor intent creates a static GLB plus its instance. A shot's
  // current evaluated transform includes tracking and any unsaved manual aim.
  const copyEquipment = async (source: SceneObject, frameObjects: SceneObject[]) => {
    if (pendingEquipment.current) throw Error('正在制作器材道具，请稍候。')
    const revision = session.state.base?.revision
    const frame = ui.getState().frame
    const controller = new AbortController()
    const check = () => {
      const state = ui.getState()
      if (controller.signal.aborted || session.isDisposed || readOnly || state.preview || state.playing ||
          !revision || revision !== session.state.base?.revision || session.hasUnsaved() ||
          session.state.conflicts.length || frame !== state.frame)
        throw Error('场景已变化或正在同步，请重新创建道具。')
    }
    check()
    pendingEquipment.current = controller
    const name = Array.from(source.name || (source.camera ? '摄像机' : '摄影灯')).slice(0, 73).join('') + ' · 道具'
    let staged: Upload[] = []
    try {
      const { glb, manifest, position } = await bakeEquipmentProp(source, frameObjects)
      check()
      const png = await renderMergedThumbnail(glb, manifest, {})
      check()
      const sent = await uploadBake({
        upload: (file, type, signal) => uploadGenerated(file, type, { kind: 'staged' }, signal),
      }, glb, png, controller.signal)
      staged = sent.uploads
      if (!sent.ok) throw sent.cause
      check()
      const [model, thumbnail] = sent.uploads
      const intent = newIntentID()
      const ref = 'equipment'
      const generator = { language: 'merged', mount: 'floor' } as const
      const item = newModelInstance({ ref }, name, { position, rotation: [0, 0, 0, 1] }, session.state.view!.scene.objects)
      const ops: WireOp[] = [
        { op: 'commit_model', ref, generator, manifest, name_hint: name,
          glb_upload_id: model.id, thumbnail_upload_id: thumbnail.id },
        { op: 'add_objects', objects: [item] },
      ]
      const placeholder = localRevision(intent, ref)
      modelCache.register(placeholder, { glb, summary: {
        content_id: localContent(intent, ref), usable: true, generator, manifest, name_hint: name, faces: null,
      } })
      if (!session.edit(ops, '创建场景道具「' + name + '」', { id: intent })) {
        modelCache.unregister(placeholder)
        throw Error('场景当前不可编辑，请稍后再试。')
      }
      pendingMergedPlaceholders.current.set(intent, placeholder)
      staged = []
      warnAgent(ops)
      if (!shooting) select([item.id])
      if (!(await whenSaved(session, savedWaitMs, controller.signal)))
        throw Error('道具仍在同步，请稍后检查保存状态。')
      if (!session.state.base?.scene.objects.some((o) => o.id === item.id))
        throw Error('道具未保存，请检查场景同步状态。')
      return item.id
    } finally {
      for (const up of staged) void discardUpload(up)
      pendingEquipment.current = null
    }
  }

  /** Ctrl+Alt+0 moves the active camera to where the view looks from. */
  const cameraToView = () => {
    if (active?.kind !== 'camera') return notify('先选中一台摄像机')
    if (lockedOf(active.id)) return notify('锁定的物件不能变换，先在属性栏解锁')
    const pose = commandSurface()?.viewPose()
    if (!pose) return
    // The parent and the scale as this frame shows them; the routing makes it a key or a base value.
    const transform = localPose(shownObjects, active.parent_id ?? null, pose, shownActive?.transform.scale ?? active.transform.scale)
    if (edit([{ op: 'update_objects', updates: [{ object_id: active.id, transform }] }], `「${active.name || '摄像机'}」对齐当前视角`))
      ui.setState({ cameraView: active.id, lastCamera: active.id })
  }
  // --- the timeline (design「前端」) ----------------------------------------
  /** Shot and key commands already say what to key: they skip the edit routing. */
  const writeKeys = (ops: WireOp[], label: string) => {
    if (readOnly || ui.getState().preview || !ops.length) return null
    stopPlayback()
    const out = session.edit(ops, label)
    if (out) warnAgent(ops)
    return out
  }
  const goToFrame = useCallback((frame: number, camera?: string | null, activeMarkerID?: string | null) => {
    cancelPendingPreview()
    const state = ui.getState()
    const next = navigateFrame(state, frame, { scene: storedScene(), camera, activeMarkerID })
    if (next) ui.setState({
      ...next,
      ...(state.playing && next.unkeyed && Object.keys(next.unkeyed).length
        ? noticePatch(state, `已恢复第 ${next.frame} 帧的未记录修改`, 'info') : {}),
    })
  }, [cancelPendingPreview, storedScene, ui])
  const goToShot = useCallback((marker: Marker) => {
    const sc = storedScene()
    const m = sc?.timeline.markers.find((shot) => shot.id === marker.id) ?? marker
    const camera = sc?.objects.some((o) => o.id === m.camera_object_id && o.kind === 'camera') ? m.camera_object_id : null
    if (!camera) {
      goToFrame(m.frame, null, m.id)
      ui.setState((st) => ({ cameraView: null, viewBack: null, activeMarkerID: m.id, ...noticePatch(st, '该分镜绑定的摄像机已删除或未绑定，请先换绑机位', 'error') }))
      return
    }
    goToFrame(m.frame, camera, m.id)
  }, [goToFrame, storedScene, ui])
  const locatedMarker = useRef('')
  useEffect(() => {
    if (!initialMarkerID || !s.view || initialMarkerID === locatedMarker.current || (independent && (initialMarkerID==='photo' || opened))) return
    // An unqualified entry from the photography workspace still selects
    // the same first native shot. No temporary camera or timeline edit.
    const marker = Photography && initialMarkerID === 'photo'
      ? s.view.scene.timeline.markers[0]
      : s.view.scene.timeline.markers.find(m => m.id === initialMarkerID)
    if (marker) {
      locatedMarker.current = initialMarkerID
      goToShot(marker)
      if (marker.variant_kind === 'light') ui.setState({ display: 'rendered' })
    }
  }, [initialMarkerID, s.view, goToShot, ui, Photography, independent, opened])
  const [showBinding, setShowBinding]=useState(false)
  const focusSequence = useRef(0)
  const openRelations = (id: string, request: RelationRequest = {}) => {
    if (!relations || !byID.has(id) || u.modal) return
    const seq = ++focusSequence.current
    if (studioCommands) {
      commandView.current?.select({active:id,selected:[id]})
      setShowBinding(true)
    }
    requestRelation({ id, seq, frame: u.frame, request })
    ui.setState((st) => ({
      selection: { selected: [id], active: id }, outlinerFocus: { seq, objectID: id },
      popup: null, poseMode: null, faceEdit: null, propertiesTab: 'object', sidebar: true, ...prioritizePanel(st, 'left'),
    }))
  }
  const selectRelation = (id: string, bone?: string) => {
    const object = byID.get(id)
    if (!object || u.modal) return
    if (!bone) return openRelations(id)
    if (studioCommands && commandView.current) {
      setShowBinding(false)
      return commandView.current.pose(id,bone)
    }
    if (lockedOf(id)) return notify('请先解锁骨架')
    const next = poseEntry(object, modelOf(object))
    ui.setState((st) => ({
      ...next, selection: { selected: [id], active: id }, poseMode: { ...next.poseMode, selected: [bone] },
      outlinerFocus: { seq: ++focusSequence.current, objectID: id }, sidebar: true, ...prioritizePanel(st, 'left'),
    }))
  }
  const editRelation = (updates: ObjectUpdate[], text: string) => {
    // A button may disappear when its relationship changes. Keep undo in the editor.
    if (document.activeElement instanceof HTMLButtonElement) root.current?.focus({ preventScroll: true })
    edit([{ op: 'update_objects', updates }], text)
  }
  const changeParent = (child: string, parent: string | null) => {
    if (readOnly || lockedOf(child) || pendingRelation || u.modal || playing) return
    const result = parent ? parentToActive(shownObjects, { selected: [child, parent], active: parent })
      : clearParent(shownObjects, { selected: [child], active: child })
    if (!result) return
    if ('error' in result) return notify(result.error)
    if (edit([result.op], result.label, result.inverse ? { inverse: result.inverse } : undefined)) warnKeyedReparent(result.op)
  }
  const locate = useCallback((req: LocateChangeRequest) => {
    if (req.documentID !== journal || sceneAgentBridge.getState()?.instanceID !== instanceID) return
    closePreview()
    const initial = ui.getState()
    if (initial.modal || initial.boxing) handle.current?.cancelPointerGesture()
    if (initial.playing) stopPlayback()
    const scene = storedScene()
    if (!scene) return
    if (req.frame !== null) {
      const marker = scene.timeline.markers.find((m) => m.id === req.shotID && m.frame === req.frame)
      if (marker) goToShot(marker)
      else goToFrame(req.frame)
    }
    const state = ui.getState()
    const seq = ++focusSequence.current
    const path = req.paths.length === 1 ? req.paths[0] : undefined
    const frame = req.frame ?? undefined
    const sidebar = window.innerWidth >= 1200 ? { sidebar: true, ...prioritizePanel(state, 'left') } : {}
    const focusDope = (targetId: string, propertiesTab: PropertiesTab) => {
      const tree = buildDopeTree(scene, state.unkeyed, state.stashedDrafts, { propertiesTab, currentFrame: state.frame })
      return {
        dopeFocus: { seq, targetId, path, frame },
        ...(targetId === 'timeline' || tree.groups.some((group) => group.id === targetId)
          ? { bottomOpen: true, bottomTab: 'timeline' as const } : {}),
      }
    }
    if (req.level === 'L3') {
      if (req.target.kind !== 'unit') return
      const unit = req.target.unit
      if (unit === 'timeline') ui.setState(focusDope(unit, state.propertiesTab))
      else if (unit === 'environment' || unit === 'render') {
        ui.setState({ ...sidebar, propertiesTab: unit, sceneTab: unit, ...focusDope(SCENE_TARGET, unit) })
      }
      return
    }
    if (req.target.kind !== 'object') return
    const objectID = req.target.objectID
    const object = scene.objects.find((o) => o.id === objectID)
    if (!object) {
      ui.setState((st) => noticePatch(st, '这个物件当前不在场景中', 'error'))
      return
    }
    const model = summaryOf(modelSummaries(session.state.base?.models, modelCache.local.getState(), modelCache.known.getState()), object.model)
    const pose = poseEntry(object, model).poseMode
    const objLocked = lockedIn(scene.objects)(objectID)
    const bones = req.bones.length && !session.state.trashed && !session.state.missing && modesFor(object, model, objLocked).includes('pose')
      ? prunePoseMode({ ...pose, selected: [...req.bones] }, pose.model, model) : null
    const poseMode = bones?.selected.length ? bones : null
    const tabs = tabAvailability(object, model, null, objLocked)
    const touchesData = req.touchedData || req.paths.some((key) => /^(camera|light|volume)\./.test(key))
    const propertiesTab = poseMode ? 'pose' : req.touchedMaterial && tabs.material.enabled ? 'material' :
      touchesData && tabs.data.enabled ? 'data' : 'object'
    previousSelection.current = { hasObject: true, activeID: objectID }
    ui.setState({
      ...sidebar,
      ...focusDope(objectID, propertiesTab),
      selection: click(emptySelection, objectID, false),
      poseMode,
      ...(poseMode && state.poseMode?.objectID !== objectID ? { poseTool: 'select' } : {}),
      faceEdit: null,
      popup: null,
      pickFocus: null,
      propertiesTab,
      outlinerFocus: { seq, objectID },
    })
  }, [journal, instanceID, closePreview, ui, stopPlayback, storedScene, goToShot, goToFrame, session, poseEntry])
  const bridgeRevision = s.base?.revision
  const liveMarkers = s.base?.scene.timeline.markers
  const bridgeMarkers = useMemo(() => liveMarkers?.map(({ id, name, frame, camera_object_id }) =>
    ({ id, name, frame, cameraID: camera_object_id })), [liveMarkers])
  const bridgeCompare = u.preview?.compare
  const bridgePreviewRevision = bridgeCompare ? u.preview?.revision : undefined
  const compareLoading = pendingPreview?.instanceID === instanceID && pendingPreview.source === 'compare' ? pendingPreview.runID : null
  useLayoutEffect(() => {
    if (!bridgeRevision || !bridgeMarkers || s.missing || s.trashed || !renderable) {
      clearSceneAgentBridge(journal, instanceID)
      return
    }
    setSceneAgentBridge({
      instanceID,
      documentID:journal,
      revision: bridgeRevision,
      markers: bridgeMarkers,
      compare:
        bridgeCompare && bridgePreviewRevision ? { runID: bridgeCompare.runID, revision: bridgePreviewRevision } : null,
      compareLoading,
      locate: (req) => {
        const active = studioFor(documentID)
        if (active) {
          const frame = work.store.getState().active?.frame
          if (req.frame !== null && frame !== undefined && req.frame !== frame) {
            active.alert('请先拍下或还原这次手调，再定位到别的分镜。')
            return
          }
          if (req.target.kind === 'object') active.locate(req.target.objectID)
          else active.locateUnit(req.target.unit)
        }
        locate(req)
      },
      toggleCompare,
      afterRestore,
      restoreWarning: (units) => {
        const scene = session.state.base?.scene
        return scene ? restoreWarning(scene, work.store.getState().active, units) : ''
      },
    })
  }, [instanceID, documentID, journal, bridgeRevision, bridgeMarkers, bridgeCompare, bridgePreviewRevision, compareLoading,
    locate, toggleCompare, afterRestore, session, work, s.missing, s.trashed, renderable])
  /** The camera a new shot looks through: the one looked through, else the active one, else the last used, else the first. */
  const shotCamera = () => {
    const cameras = objects.filter((o) => o.kind === 'camera')
    const state = ui.getState()
    const pick = [state.cameraView, active?.kind === 'camera' ? active.id : null, state.lastCamera].find((id) => id && cameras.some((c) => c.id === id))
    return pick ?? cameras[0]?.id ?? ''
  }
  const newShot = (atFrame?: number) => {
    stopPlayback()
    const sc = storedScene()
    if (!sc) return
    const cameraID = shotCamera()
    if (!cameraID) return notify('场景里还没有摄像机，请先添加摄像机再创建分镜', 'warning')
    const targetFrame = atFrame ?? ui.getState().frame
    if (targetFrame < 0 || targetFrame > MAX_TIMELINE_FRAME) return notify('已到时间线帧数上限', 'warning')
    const m: Marker = { id: newMarkerID(), name: '', frame: targetFrame, camera_object_id: cameraID }
    if (writeKeys(addShot(sc, m), '新建分镜')) goToShot(m)
  }
  const deleteShot = (id: string) => {
    stopPlayback()
    const sc = storedScene()
    if (!sc || !writeKeys(removeShot(sc, id), `删除「${shotTitle(sc.timeline.markers, id)}」`)) return
    const next = storedScene()
    if (next) {
      const state = ui.getState()
      const nextMarker = resolveActiveMarkerID(next.timeline.markers, state.frame, state.activeMarkerID)
      if (nextMarker !== state.activeMarkerID) ui.setState({ activeMarkerID: nextMarker })
    }
  }
  const moveShotTo = (id: string, frame: number) => {
    stopPlayback()
    const sc = storedScene()
    const from = sc?.timeline.markers.find((m) => m.id === id)
    if (!sc || !from || from.frame === frame) return
    const stateBefore = ui.getState()
    const wasActiveHere = stateBefore.frame === from.frame &&
      resolveActiveMarkerID(sc.timeline.markers, from.frame, stateBefore.activeMarkerID) === id
    if (!writeKeys(moveShot(sc, id, frame), `挪动「${shotTitle(sc.timeline.markers, id)}」`)) return
    if (wasActiveHere) goToFrame(frame, null, id)
    else {
      const next = storedScene()
      if (next) {
        const state = ui.getState()
        const nextMarker = resolveActiveMarkerID(next.timeline.markers, state.frame, state.activeMarkerID)
        if (nextMarker !== state.activeMarkerID) ui.setState({ activeMarkerID: nextMarker })
      }
    }
  }
  const changeShot = (id: string, change: Partial<Marker>, label: string) => {
    const sc = storedScene()
    if (sc) writeKeys([{ op: 'set_timeline', timeline: { markers: sc.timeline.markers.map((m) => (m.id === id ? { ...m, ...change } : m)) } }], label)
  }
  const setTimelineRange = (range: { start: number; end: number }) => {
    stopPlayback()
    writeKeys([{ op: 'set_timeline', timeline: { range } }], '设置播放区间')
  }
  const toggleMuteChannel = (key: string) => ui.setState((state) => {
    const mutedChannels = new Set(state.mutedChannels)
    if (!mutedChannels.delete(key)) mutedChannels.add(key)
    return { mutedChannels }
  })
  /** I, or 插入关键帧 on one property: what the frame shows becomes a key there. */
  const insertKeysOn = (ids: string[], paths?: string[]) => {
    stopPlayback()
    const sc = storedScene()
    if (!sc || !ids.length || readOnly) return
    const t = ui.getState()
    const r = insertKeys(sc, ids, t, paths)
    const ops = withoutNoops(r.ops, { scene: sc, title: '' })
    const written = animationPaths(ops)
    const key = activeBucketKey(t.frame)
    const group = collectPendingDrafts(t, sc).find((candidate) => candidate.bucketKey === key)
    const consumed = consumedDraftEntries(group, r.unkeyed, written)
    if (consumed.some((entry) => entry.review)) return notify(draftReviewReason)
    const text = ids.includes(SCENE_TARGET) ? '插入关键帧' : label('插入关键帧', ids)
    const intent = writeKeys(ops, text)
    if (!intent) return
    if (group && consumed.length) {
      trackDraftCommit(intent.id, group, consumed, draftPaths(consumed))
    }
    unmuteEditedChannels(written)
    const consumedPaths = draftPaths(consumed)
    for (const [id, paths] of Object.entries(t.baseline)) {
      const keyed = Object.keys(paths).filter((path) => written.has(channelKey(id, path)) &&
        r.baseline[id]?.[path] === undefined && t.unkeyed[id]?.[path] === undefined)
      if (keyed.length) consumedPaths[id] = [...(consumedPaths[id] ?? []), ...keyed]
    }
    ui.setState((state) => removeDraftPaths(state, key, consumedPaths))
  }
  const insertCurrentKeys = () => {
    stopPlayback()
    const sc = storedScene()
    if (!sc) return
    const t = ui.getState()
    if (keyTabScope(t.propertiesTab) === 'none') return notify('输出与导出页没有可动画属性')
    const targets = resolveKeyTargets(sc, t.selection.selected, t.propertiesTab, t.unkeyed, t.baseline)
    if (!targets) return notify('先选中物件，或切到环境/渲染面板再按 I')
    insertKeysOn(targets.ids, targets.paths)
  }
  const insertKeyReasonFor = (state: EditorUI, sc: Scene | undefined): string | undefined => {
    if (readOnly) return '当前场景只读'
    if (!sc) return '场景正在加载'
    if (state.poseMode) {
      const id = state.poseMode.objectID
      const o = sc.objects.find((item) => item.id === id)
      const pm = o ? prunePoseMode(state.poseMode, modelKey(o.model) ?? undefined, modelOf(o)) : state.poseMode
      if (!pm.selected.length && !pendingPosePaths(id, state).length) return '先选中骨骼再打关键帧'
      return undefined
    }
    if (keyTabScope(state.propertiesTab) === 'none') return '输出与导出页没有可动画属性'
    const targets = resolveKeyTargets(sc, state.selection.selected, state.propertiesTab, state.unkeyed, state.baseline)
    if (!targets) return '先选中物件，或切到环境/渲染面板再插入关键帧'
    return undefined
  }
  const insertContextKeys = () => {
    const state = ui.getState()
    if (state.poseMode) return insertBoneKeys()
    return insertCurrentKeys()
  }
  /** Alt+I removes direct keys for the active properties tab at the current frame. */
  const deleteKeysHere = () => {
    const sc = storedScene()
    if (!sc) return
    const t = ui.getState()
    const scope = keyTabScope(t.propertiesTab)
    if (scope === 'none') return notify('输出与导出页没有可动画属性')
    const emptyMessage = scope === 'object' ? '选中的物件在当前帧没有关键帧' : '当前面板在这一帧没有关键帧'
    const targets = resolveDeleteKeyTargets(sc, t.selection.selected, t.propertiesTab)
    if (!targets) return notify(emptyMessage)
    const ops = deleteKeysAt(sc, targets.ids, t.frame, targets.paths)
    if (!ops.length) return notify(emptyMessage)
    writeKeys(ops, scope === 'object' ? label('删除关键帧', targets.ids) : '删除场景关键帧')
  }
  const deleteKey = (sc: Scene, id: string, path: string, frame: number) =>
    writeKeys(deleteKeysAt(sc, [id], frame, [path]), id === SCENE_TARGET ? '删除场景关键帧' : label('删除关键帧', [id]))
  const toggleKeyAt = (id: string, path: string) => {
    const sc = storedScene()
    if (!sc || readOnly) return
    const { frame, unkeyed } = ui.getState()
    const object = id === SCENE_TARGET ? undefined : sc.objects.find((o) => o.id === id)
    const state = id === SCENE_TARGET ? sceneKeyStateOf(sc, path, frame, unkeyed)
      : object && keyStateOf(object, path, frame, unkeyed)
    if (state === 'key') deleteKey(sc, id, path, frame)
    else insertKeysOn([id], [path])
  }
  const keyControls = (id: string): Omit<FieldKeys, 'state'> => ({
    toggle: (path) => toggleKeyAt(id, path),
    menu: (path, x, y) => {
      if (!readOnly) ui.setState({ popup: { kind: 'key', x, y, id, path } })
    },
  })
  const sceneKeys: FieldKeys | undefined = stored && !u.preview ? {
    state: (path) => sceneKeyStateOf(stored, path, u.frame, u.unkeyed),
    ...keyControls(SCENE_TARGET),
  } : undefined
  const objectKeys: FieldKeys | undefined = active && !u.preview ? {
    state: (path) => keyStateOf(active, path, u.frame, u.unkeyed),
    ...keyControls(active.id),
  } : undefined
  const openExport = (ids?: readonly string[]) => {
    stopPlayback()
    setExportInitialIDs(ids)
    setExportRun({ busy: false, progress: null, error: '', completed: null })
    ui.setState({ exporting: true })
  }
  /** 清除动画: the property keeps what it shows now across all frames. */
  const clearAnimation = (id: string, path: string) => {
    stopPlayback()
    unmuteEditedChannels(new Set([channelKey(id, path)]))
    const sc = storedScene()
    const t = ui.getState()
    if (sc) writeKeys(clearChannel(sc, id, path, t.frame, t.unkeyed[id]?.[path]), id === SCENE_TARGET ? '清除场景动画' : `清除「${byID.get(id)?.name || '物件'}」的动画`)
  }
  const currentMarkerID = resolveActiveMarkerID(s.view?.scene.timeline.markers ?? [], u.frame, u.activeMarkerID)
  const currentShot = currentMarkerID ? s.view?.scene.timeline.markers.find((m) => m.id === currentMarkerID) : undefined

  /** A click while picking sets the camera's focus object instead of selecting. */
  const pickFocus = (id: string | null) => {
    const cameraID = ui.getState().pickFocus
    if (!cameraID) return false
    const target = id ? byID.get(id) : undefined
    if (!target) {
      notify('点选要对焦的物件，Esc 取消')
      return true
    }
    if (!focusKinds.includes(target.kind)) {
      notify('只能对焦到基础体、模型实例或空物体')
      return true
    }
    ui.setState({ pickFocus: null })
    edit([{ op: 'update_objects', updates: [{ object_id: cameraID, camera: { focus_object_id: target.id } }] }], `「${byID.get(cameraID)?.name || '摄像机'}」对焦到「${target.name || '物件'}」`)
    return true
  }
  /** The dialog takes the focus with it when it goes: the keys stay with the editor. */
  const closeExport = () => {
    if (exportRun.busy) return
    setExportRun({ busy: false, progress: null, error: '', completed: null })
    ui.setState({ exporting: false })
    root.current?.focus()
  }
  const cancelExport = () => {
    exportAbort.current?.abort()
  }
  const continueExport = () => {
    setExportRun((prev) => ({ ...prev, error: '', completed: null }))
  }
  const focusExportedNodes = (nodeIDs: readonly string[]) => {
    if (!onFocusExportedNodes) return
    if (session.blockedCount() > 0) {
      closeExport()
      ui.setState({ confirmClose: true })
      return
    }
    closeExport()
    onFocusExportedNodes(nodeIDs)
  }
  const trackDraftCommit = (id: string, group: PendingDraftGroup, entries: PendingDraftEntry[], pathsByID: Record<string, string[]>) => {
    const commit: DraftCommit = pendingCommitsRef.current.get(id) ?? { buckets: [] }
    const throughOrder = draftHistoryRef.current.undo.at(-1)?.order ?? 0
    commit.buckets.push({ group, entries, pathsByID, throughOrder })
    pendingCommitsRef.current.set(id, commit)
    setCommittingDrafts(true)
    return commit
  }
  const commitDraftFrames = (groups: readonly PendingDraftGroup[], options?: { signal?: AbortSignal }) => {
    if (activeDraftCommit.current || pendingCommitsRef.current.size) {
      return Promise.resolve<DraftCommitResult>({ ok: false, failedFrames: [], message: '此前的草稿仍在保存，请稍候' })
    }
    const job = saveDraftFrames(groups, options)
    activeDraftCommit.current = job
    const clear = () => { if (activeDraftCommit.current === job) activeDraftCommit.current = null }
    void job.then(clear, clear)
    return job
  }
  const saveDraftFrames = async (
    groups: readonly PendingDraftGroup[], options?: { signal?: AbortSignal },
  ): Promise<DraftCommitResult> => {
    const failed = (message: string, frames: readonly number[] = groups.map((group) => group.frame)): DraftCommitResult =>
      ({ ok: false, failedFrames: [...new Set(frames)], message })
    const review = groups.filter((group) => group.entries.some((entry) => entry.review))
    if (review.length) return failed(draftReviewReason, review.map((group) => group.frame))
    if (readOnly) return failed('当前场景为只读，无法记录关键帧')
    const tracked = new Set<DraftCommit>()
    let preparing: { frame: number; message: string } | undefined
    for (const group of [...groups].sort((a, b) => a.frame - b.frame)) {
      if (options?.signal?.aborted) break
      const state = ui.getState()
      const sc = storedScene()
      if (!sc || session.state.missing || session.state.trashed) {
        preparing = { frame: group.frame, message: '当前场景无法保存关键帧' }
        break
      }
      const bucket = state.stashedDrafts[group.bucketKey]
      const active = !bucket && !state.playing && activeBucketKey(state.frame) === group.bucketKey
      const bucketValues = bucket?.unkeyed ?? (active ? state.unkeyed : {})
      const baseline = bucket?.baseline ?? (active ? state.baseline : {})
      const entries = group.entries.filter(({ id, path }) => bucketValues[id]?.[path] !== undefined)
        .map((entry) => ({ ...entry, value: bucketValues[entry.id][entry.path] }))
      if (!entries.length) continue
      const pathsByID = draftPaths(entries)
      let unkeyed: PathValues = {}
      for (const { id, path, value } of entries) unkeyed = withDraftValue(unkeyed, id, path, value)
      const frame = group.frame
      const r = insertKeyTargets(sc, pathsByID, { frame, unkeyed, baseline })
      const ops = withoutNoops(r.ops, { scene: sc, title: '' })
      const intent = writeKeys(ops, `记录第 ${frame} 帧的未记录修改`)
      if (!intent) {
        preparing = { frame, message: '关键帧未写入，已保留草稿' }
        break
      }
      const consumed = consumedDraftEntries({ ...group, entries }, r.unkeyed, animationPaths(ops))
      const consumedPaths = draftPaths(consumed)
      tracked.add(trackDraftCommit(intent.id, { ...group, frame }, consumed, consumedPaths))
      ui.setState((st) => removeDraftPaths(st, group.bucketKey, consumedPaths))
      if (consumed.length !== entries.length) {
        preparing = { frame, message: '部分关键帧未写入，已保留草稿' }
        break
      }
    }
    await waitForDraftOutcomes([...tracked], commitWaitersRef.current, savedWaitMs, options?.signal)
    const unsettled: number[] = []
    const failures = new Map<number, string>()
    for (const { buckets, outcome } of tracked) {
      for (const { group: { frame } } of buckets) {
        if (!outcome) unsettled.push(frame)
        else if (!outcome.ok) failures.set(frame, outcome.message)
      }
    }
    if (preparing) failures.set(preparing.frame, preparing.message)
    if (options?.signal?.aborted) return failed('已取消等待关键帧保存', [...failures.keys(), ...unsettled])
    for (const frame of unsettled) failures.set(frame, '等待关键帧保存超时，请查看场景保存状态')
    if (failures.size) {
      const message = [...failures].map(([frame, reason]) => `第 ${frame} 帧：${reason}`).join('；')
      return failed(message, [...failures.keys()])
    }
    if (!(await whenSaved(session, savedWaitMs, options?.signal))) {
      return failed(options?.signal?.aborted ? '已取消等待关键帧保存' : '还有修改没有保存，请查看场景保存状态', [])
    }
    return { ok: true }
  }

  const commitCurrentFrameDrafts = async () => {
    stopPlayback()
    const sc = storedScene()
    if (!sc) return
    const currentFrame = ui.getState().frame
    const groups = collectPendingDrafts(ui.getState(), sc).filter((g) => g.frame === currentFrame)
    if (!groups.length) return
    const result = await commitDraftFrames(groups)
    notify(result.ok ? `已记录第 ${currentFrame} 帧的关键帧` : result.message, result.ok ? 'info' : 'error')
  }
  const commitAllDrafts = async () => {
    stopPlayback()
    const sc = storedScene()
    if (!sc) return
    const result = await commitDraftFrames(collectPendingDrafts(ui.getState(), sc))
    notify(result.ok ? '已记录全部未记录修改' : result.message, result.ok ? 'info' : 'error')
  }
  const discardAllLocalDrafts = () => {
    const before = ui.getState()
    ui.setState((st) => discardDrafts(st))
    recordDraftStep('放弃全部未记录修改', before, ui.getState())
  }
  const discardFrameDrafts = (bucketKeys: readonly string[], draftFrame: number) => {
    const before = ui.getState()
    let next = before
    for (const key of bucketKeys) next = { ...next, ...discardDrafts(next, key) }
    ui.setState({ ...next, ...noticePatch(next, `已放弃第 ${draftFrame} 帧的未记录修改`, 'info') })
    recordDraftStep(`放弃第 ${draftFrame} 帧未记录修改`, before, ui.getState())
  }
  const discardSingleLocalDraft = (id: string, path: string) => {
    const before = ui.getState()
    ui.setState((st) => ({ ...discardActiveDraftPath(st, id, path), ...noticePatch(st, '已放弃该属性的未记录修改', 'info') }))
    recordDraftStep('放弃未记录修改', before, ui.getState())
  }
  const jumpDraftFrame = (frame: number, _bucketKey: string) => {
    goToFrame(frame)
  }
  const historyTarget = (direction: 'undo' | 'redo', history: DraftHistory) => {
    const serverOrder = direction === 'undo' ? undo.latestUndoOrder() : undo.earliestRedoOrder()
    const local = history[direction].at(-1)
    const other =
      local?.coupledID && serverOrder === local.order
        ? 'server'
        : nextHistoryTarget(direction, serverOrder, local?.order)
    const state = work.store.getState()
    const hand = (direction === 'undo' ? state.past : state.future).at(-1)
    const order = other === 'server' ? serverOrder : (local?.order ?? null)
    return shared && hand && nextHistoryTarget(direction, order, hand.order) === 'draft' ? 'photo' : other
  }
  const canUndo = historyTarget('undo', draftHistory) !== null
  const canRedo = historyTarget('redo', draftHistory) !== null
  const performHistory = (direction: 'undo' | 'redo') => {
    stopPlayback()
    const history = draftHistoryRef.current
    const opposite = direction === 'undo' ? 'redo' : 'undo'
    const target = historyTarget(direction, history)
    if (target === 'photo') {
      work.step(direction)
      const frame = work.store.getState().active?.frame
      if (frame !== undefined && frame !== ui.getState().frame) goToFrame(frame)
      return
    }
    if (target === 'server' && undo[direction]() !== 'empty') return
    if (!target) return
    const top = history[direction].at(-1)
    if (!top || top.coupledID) return
    const patch = applyDraftDeltas(ui.getState(), top.deltas, direction, storedScene(), canKeyDraftBone)
    updateDraftHistory({
      ...history,
      [direction]: history[direction].slice(0, -1),
      [opposite]: Object.keys(patch).length ? [...history[opposite], top] : history[opposite],
    })
    if (Object.keys(patch).length) ui.setState((st) => ({ ...patch, ...noticePatch(st, `已${direction === 'undo' ? '撤销' : '重做'}「${top.label}」`, 'info') }))
    else notify('这一步的未记录修改已失效', 'warning')
  }
  const performUndo = () => performHistory('undo')
  const performRedo = () => performHistory('redo')

  /** The photographer's export: saved edits first, then the server's snapshot (E1). */
  const startExport = async (plan: ExportPlan, choice?: UnkeyedChoice) => {
    if (!canvasID || !sceneNodeID || exportAbort.current) return
    const sc = storedScene()
    if (!sc) return
    const commits = [...pendingCommitsRef.current.values()]
    const activeCommit = activeDraftCommit.current
    const controller = new AbortController()
    exportAbort.current = controller
    setExportRun({
      busy: true,
      progress: { stage: 'prepare', done: 0, total: 1, fraction: 0.01, currentLabel: commits.length || activeCommit ? '等待关键帧保存…' : '确认场景已保存…' },
      error: '',
      completed: null,
    })
    const prepare = async (): Promise<DraftOutcome> => {
      await waitForDraftOutcomes(commits, commitWaitersRef.current, savedWaitMs, controller.signal)
      if (controller.signal.aborted) return { ok: false, message: '' }
      const outcome = draftSaveOutcome(commits)
      if (!outcome.ok) return outcome
      if (activeCommit) {
        const result = await activeCommit
        if (!result.ok) return result
      }
      const current = storedScene()
      if (!current || controller.signal.aborted) return { ok: false, message: '当前场景无法导出' }
      if (choice === 'discard') discardAllLocalDrafts()
      if (choice === 'key') {
        const result = await commitDraftFrames(collectPendingDrafts(ui.getState(), current), { signal: controller.signal })
        if (!result.ok) return result
      }
      if (!(await whenSaved(session, savedWaitMs, controller.signal))) {
        return { ok: false, message: '还有修改没有保存，保存后再导出' }
      }
      const latest = storedScene()
      if (choice !== 'discard' && latest && collectPendingDrafts(ui.getState(), latest).length) {
        return { ok: false, message: '有关键帧保存未完成或存在未记录修改，请处理后再导出' }
      }
      return { ok: true }
    }
    const saved = await prepare()
    if (!saved.ok || controller.signal.aborted) {
      exportAbort.current = null
      setExportRun({ busy: false, progress: null, error: saved.ok || controller.signal.aborted ? '' : saved.message, completed: null })
      if (controller.signal.aborted) notify('已取消导出')
      return
    }
    const account = currentAccount() ?? ''
    const shooters: Shooter[] = []
    const out = await runManualExport(
      {
        read: () => readScene(journal),
        loadModels: (doc) => loadModels(doc.scene, doc.models),
        open: async (doc, look) => {
          const shooter = await openShooter(doc.scene, doc.models, look)
          shooters.push(shooter)
          return shooter
        },
        upload: (file, declared, signal, onProgress) =>
          uploadGenerated(file, declared, { kind: 'staged', scene_export: { canvas_id: canvasID, scene_node_id: sceneNodeID } }, signal, undefined, onProgress),
        discard: discardUpload,
        send: (operation, createdAt, payload) => exportScene(account, documentID, operation, createdAt, s.base?.shot_id ? {
          ...payload,shots:payload.shots.map(shot=>({...shot,shot:{shot_id:s.base!.shot_id!,generation:s.base!.generation,revision:payload.scene_revision}})),
        } : payload),
        wait: (ms) => new Promise((resolve) => window.setTimeout(resolve, ms)),
      },
      { documentID, canvasID, sceneNodeID, plan },
      controller.signal,
      (progress) => setExportRun((prev) => (prev.busy ? { ...prev, progress } : prev)),
    )
    if (exportAbort.current === controller) exportAbort.current = null
    if (out.ok) {
      ui.setState((prev) => ({
        shadowFallbackNote: nextShadowFallbackNote(prev.shadowFallbackNote, plan.passes, shooters),
        finalGatherFallbackNote: nextFinalGatherFallbackNote(prev.finalGatherFallbackNote, plan.passes, shooters),
        sharedTraceFallbackNote: plan.passes.includes('lit') ? shooters.some((s) => s.sharedTraceFallback) : prev.sharedTraceFallbackNote,
      }))
      const nodeIDs = out.result.nodes.map((n) => n.node_id)
      const exportedIDs = plan.markerIDs?.length ? plan.markerIDs : plan.cameraObjectIDs
      setExportRun({
        busy: false,
        progress: null,
        error: '',
        completed: {
          nodeIDs,
          previews: out.previews,
          exportedIDs,
        },
      })
      onExported?.(nodeIDs)
      notify(`已导出 ${out.result.nodes.length} 张图到画布`)
    } else if (out.cancelled) {
      setExportRun({ busy: false, progress: null, error: '', completed: null })
      notify('已取消导出')
    } else {
      setExportRun({ busy: false, progress: null, error: out.message, completed: null })
    }
  }
  /**
   * An asset's model dropped on the viewport, where it snapped. Its summary is
   * known at once, so the properties and the selection box are right before
   * the next read.
   */
  const placeModel = (asset: LibraryAsset, placed: Placed) => {
    const model = dragModel(asset)
    if (!model) return notify('这个模型不可用')
    modelCache.remember(model.revision, model.summary)
    const o = newModelInstance({ content_revision_id: model.revision }, asset.title, placed, objects, assetMaterials(asset))
    if (!edit([{ op: 'add_objects', objects: [o] }], `添加「${o.name}」`)) return
    select([o.id])
    setRecentAssets(pushRecent(storage(), currentAccount(), asset.id))
    // The pick was made in the asset panel: keys go back to the editor, so Cmd+Z undoes it at once.
    root.current?.focus({ preventScroll: true })
  }
  /**
   * Fetches full detail for one or more assembly assets, validates that every
   * referenced model is usable, unpacks into fresh scene objects under root
   * groups, and submits them in one `add_objects` edit (1-step Cmd+Z undo).
   */
  const placeAssemblies = async (entries: { asset: LibraryAsset; placed: Placed }[]) => {
    if (!entries.length) return
    assemblyPlaceAbort.current?.abort()
    const controller = new AbortController()
    assemblyPlaceAbort.current = controller
    const signal = controller.signal
    let details: LibraryAsset[]
    try {
      details = await Promise.all(
        entries.map(({ asset }) => {
          const payload = assemblyPayloadOf(asset.content)
          if (isFullAssemblyPayload(payload) && asset.assembly_models !== undefined) {
            return Promise.resolve(asset)
          }
          return read<LibraryAsset>(`/assets/${encodeURIComponent(asset.id)}`, signal)
        }),
      )
    } catch {
      if (signal.aborted) return
      notify('读取组合资产详情失败，请稍后重试')
      return
    }
    if (signal.aborted || session.state.trashed || ui.getState().preview) return

    const currentObjects = session.state.view?.scene.objects ?? []
    let order = nextOrder(currentObjects, null)
    const allAdded: SceneObject[] = []
    const rootIDs: string[] = []
    const modelsToRemember: Record<string, SceneModel> = {}
    const rootNames: string[] = []

    for (let i = 0; i < details.length; i++) {
      const full = details[i]!
      const placed = entries[i]!.placed
      const payload = assemblyPayloadOf(full.content)
      if (full.content_revision_id !== entries[i]!.asset.content_revision_id) {
        notify('组合已更新，请刷新资产库后重新放置。')
        return
      }
      if (full.unavailable || full.deleted_at || !isFullAssemblyPayload(payload)) {
        notify('这个组合不可用')
        return
      }
      const unpacked = unpackAssembly(payload, full.assembly_models, {
        name: full.title,
        transform: { position: placed.position, rotation: placed.rotation, scale: [1, 1, 1] },
        parentID: null,
        order: order++,
      })
      if ('error' in unpacked) {
        notify(unpacked.error)
        return
      }
      Object.assign(modelsToRemember, unpacked.modelsToRemember)
      rootIDs.push(unpacked.rootID)
      rootNames.push(unpacked.objects[0]?.name ?? full.title)
      allAdded.push(...unpacked.objects)
    }

    for (const [rev, summary] of Object.entries(modelsToRemember)) {
      modelCache.remember(rev, summary)
    }
    const label = rootIDs.length === 1 ? `放入组合「${rootNames[0]}」` : `放入 ${rootIDs.length} 个组合`
    if (!edit([{ op: 'add_objects', objects: allAdded }], label)) return
    select(rootIDs)
    root.current?.focus({ preventScroll: true })
  }
  /**
   * The asset panel's models or assemblies, in a row on the ground below the
   * view's centre (each by its mount, as with no pointer): one edit, all selected.
   */
  const placeModels = (assets: LibraryAsset[], at?:{x:number;y:number}) => {
    const view = commandSurface()
    if (!view) return
    if (assets.some((a) => a.kind === 'assembly')) {
      const assemblies = assets.flatMap((asset) => {
        const info = dragAssembly(asset)
        return info ? [{ asset, info }] : []
      })
      if (!assemblies.length) return notify('这个组合不可用')
      const offsets = rowOffsets(assemblies.map(({ info }) => (info.bounds.max[0] ?? 0) - (info.bounds.min[0] ?? 0)))
      const entries = assemblies.map(({ asset, info }, i) => {
        const placed = view.snapAt(at, info)
        const [x, y, z] = placed.position
        return { asset, placed: { ...placed, position: [x + (offsets[i] ?? 0), y, z] as [number, number, number] } }
      })
      void placeAssemblies(entries)
      return
    }
    const models = assets.flatMap((asset) => {
      const model = dragModel(asset)
      return model ? [{ asset, model }] : []
    })
    if (!models.length) return notify('这个模型不可用')
    const offsets = rowOffsets(models.map(({ model }) => (model.bounds.max[0] ?? 0) - (model.bounds.min[0] ?? 0)))
    const added: SceneObject[] = []
    models.forEach(({ asset, model }, i) => {
      const placed = view.snapAt(at, model)
      const [x, y, z] = placed.position
      modelCache.remember(model.revision, model.summary)
      added.push(newModelInstance({ content_revision_id: model.revision }, asset.title, { ...placed, position: [x + (offsets[i] ?? 0), y, z] }, [...objects, ...added], assetMaterials(asset)))
    })
    if (!edit([{ op: 'add_objects', objects: added }], objectsLabel('添加', added.length, added[0]?.name))) return
    select(added.map((o) => o.id))
    // Newest first: the first picked ends up first in 最近使用.
    for (const { asset } of [...models].reverse()) setRecentAssets(pushRecent(storage(), currentAccount(), asset.id))
    root.current?.focus({ preventScroll: true })
  }
  /**
   * A built-in model (添加 > 素体, the asset panel's 内置): where it was let
   * go, or snapped where the menu opened or below the view's centre, with
   * its entry's materials (design「内置模型」).
   */
  const placeBuiltin = (m: BuiltinModel, placed?: Placed, at?: { x: number; y: number }) => {
    const where = placed ?? commandSurface()?.snapAt(at, builtinDragModel(m))
    if (!where) return
    const o = newModelInstance({ builtin: m.id }, m.label, where, objects, m.materials)
    if (!edit([{ op: 'add_objects', objects: [o] }], `添加「${o.name}」`)) return
    select([o.id])
    root.current?.focus({ preventScroll: true })
  }
  /**
   * Swap within a built-in category: the other entry has its own materials, which
   * replace the slots (review item 6). An instance still named after its
   * entry takes the new one's name; one edit, undone whole.
   */
  const swapBuiltin = (o: SceneObject, to: BuiltinModel) => {
    const from = o.model?.builtin ? builtinModel(o.model.builtin) : undefined
    const ops: WireOp[] = [{ op: 'set_instance_model', object_id: o.id, model: { builtin: to.id }, material_slots: structuredClone(to.materials), scope: 'this', drop_incompatible_pose: true }]
    if (from && o.name === from.label) ops.push({ op: 'update_objects', updates: [{ object_id: o.id, name: to.label }] })
    if (edit(ops, `换成${to.label}（「${o.name || '物件'}」）`)) select([o.id])
  }
  /**
   * 替换模型 (scene-pose-mode design「换模型」): a skeleton's instance onto a
   * built-in body or a model asset, with that model's materials; the server
   * drops the pose keys and bone channels the new model cannot hold, and the
   * receipt says which (poses_cleared). An instance still named after its
   * model takes the new one's name. One edit, undone whole.
   */
  const replaceModel = (o: SceneObject, picked: PickedModel) => {
    let model: NonNullable<SceneObject['model']>
    let slots: NonNullable<SceneObject['material_slots']>
    let name: string
    if (picked.kind === 'builtin') {
      model = { builtin: picked.model.id }
      slots = structuredClone(picked.model.materials)
      name = picked.model.label
    } else {
      const m = dragModel(picked.asset)
      if (!m) return notify('这个模型不可用')
      modelCache.remember(m.revision, m.summary)
      model = { content_revision_id: m.revision }
      slots = assetMaterials(picked.asset)
      name = picked.asset.title
    }
    const from = o.model?.builtin ? builtinModel(o.model.builtin)?.label : modelOf(o)?.name_hint
    const ops: WireOp[] = [{ op: 'set_instance_model', object_id: o.id, model, material_slots: slots, scope: 'this', drop_incompatible_pose: true }]
    if (from && o.name === from && name !== o.name) ops.push({ op: 'update_objects', updates: [{ object_id: o.id, name }] })
    replacedTo.current.set(o.id, name)
    if (edit(ops, `替换模型为${name}（「${o.name || '物件'}」）`)) select([o.id])
  }
  /** Picks a GLB for 导入模型; place puts the imported asset into the scene as well. */
  const pickModel = (place: boolean, at?:{x:number;y:number}) => {
    importPoint.current=at
    if (place && readOnly) return notify('当前不能编辑场景')
    importPlace.current = place
    modelInput.current?.click()
  }
  /** After 「添加 > 导入模型…」: the new asset goes in as one dragged from the library would. */
  const placeImported = (assetID: string) => {
    void read<LibraryAsset>(`/assets/${encodeURIComponent(assetID)}`).then(
      (asset) => placeModels([asset],importPoint.current),
      () => notify('已导入资产库，但没能放进场景，可以从资产面板拖入'),
    )
  }
  const toggleSidebar = () => {
    if (!u.sidebar || workspaceLayout.leftAutoCollapsed) ui.setState((st) => ({ sidebar: true, ...prioritizePanel(st, 'left') }))
    else ui.setState({ sidebar: false })
  }
  const toggleAgent = () => {
    if (!agentOpen || workspaceLayout.agentParked) ui.setState((st) => prioritizePanel(st, 'agent'))
    if (!agentOpen) onToggleAgent?.(true)
    else if (!workspaceLayout.agentParked) onToggleAgent?.(false)
  }
  const closeHistory = () => {
    const preview = ui.getState().preview
    if (preview && !preview.compare) closePreview()
    else if (previewReqRef.current.request?.source === 'history' || previewError) cancelPendingPreview()
    ui.setState({ history: false })
  }
  const toggleHistory = () => {
    if (!u.history || workspaceLayout.drawerAutoHidden) {
      ui.setState((st) => ({ history: true, code: null, ...prioritizePanel(st, 'drawer') }))
    } else closeHistory()
  }
  const toggleBottom = () => ui.setState((state) => ({ bottomOpen: !state.bottomOpen }))
  /** Opens the asset browser and gives its search box the keys. */
  const showAssets = () => {
    setAssetsSeen(true)
    ui.setState({ bottomOpen: true, bottomTab: 'assets' })
    setAssetFocus((n) => n + 1)
  }
  const exitAssets = () => {
    ui.setState({ bottomTab: 'timeline' })
    root.current?.focus({ preventScroll: true })
  }
  const drag = useMemo<LibraryDrag | null>(
    () =>
      libraryDrag
        ? libraryDrag.kind === 'assembly'
          ? dragAssembly(libraryDrag)
          : dragModel(libraryDrag)
        : builtinModelDrag
          ? builtinDragModel(builtinModelDrag)
          : null,
    [libraryDrag, builtinModelDrag],
  )
  /** A material asset or a built-in material being dragged from the asset panel: its slot, copied to where it is let go. */
  const draggedMaterial = useMemo(() => {
    if (builtinDrag) return builtinDrag
    const m = libraryDrag?.kind === 'material' ? assetMaterial(libraryDrag.content) : null
    return libraryDrag && m ? { title: libraryDrag.title, slot: m } : null
  }, [libraryDrag, builtinDrag])
  /**
   * A material let go over the viewport: onto the slot of the surface under
   * it, or an object's only slot where the look does not split by slot.
   */
  const dropMaterial = (at: { x: number; y: number }) => {
    const dragged = draggedMaterial
    const hit = handle.current?.surfaceAt(at)
    const o = hit && byID.get(hit.objectID)
    if (!dragged || !hit || !o) return notify('把材质拖到物件上')
    const slots = slotNamesOf(o)
    const slot = hit.slot ?? (slots.length === 1 ? slots[0] : null)
    if (!slot || !slots.includes(slot)) return notify('这个物件有多个材质槽，请拖到属性栏的槽位上')
    const material_slots = { ...o.material_slots, [slot]: structuredClone(dragged.slot) }
    if (edit([{ op: 'update_objects', updates: [{ object_id: o.id, material_slots }] }], `用材质「${dragged.title}」（「${o.name || '物件'}」${slot}）`)) select([o.id])
    root.current?.focus({ preventScroll: true })
  }
  /** Adds where the menu was opened: Shift+A or a right click over the ground. */
  const addPrimitive = (builtin: string, at?: { x: number; y: number }) => {
    const point = commandSurface()?.groundPoint(at) ?? [0, 0, 0]
    const o = newPrimitive(builtin, point, objects)
    if (edit([{ op: 'add_objects', objects: [o] }], `添加「${o.name}」`)) select([o.id])
  }
  const openMenu = (menu: MenuKind, x?: number, y?: number, targetID?: string) => {
    const p = commandSurface()?.pointer() ?? { x: 200, y: 200 }
    ui.setState({ popup: { kind: 'menu', menu, x: x ?? p.x, y: y ?? p.y, targetID } })
  }
  /** Opens the code panel in the history panel's place. */
  const openCode = (target: { kind: 'new'; position: [number, number, number] } | { kind: 'object'; id: string }) => {
    closePreview()
    ui.setState((st) => {
      const same = st.code && st.code.kind === target.kind && (target.kind === 'new' || (st.code.kind === 'object' && st.code.id === target.id))
      return { code: { ...target, opened: same ? st.code!.opened : Date.now() }, history: false, ...prioritizePanel(st, 'drawer') }
    })
  }
  /** Regenerating gave up some face assignments (data: 模型内容「重新生成时」); undo brings them back. */
  const noticeDropped = (dropped: readonly SlotCount[]) => {
    const lost = dropped.filter((d) => d.triangles > 0)
    if (lost.length) notify(`网格变了，${lost.map((d) => `${d.slot} 的 ${d.triangles} 个三角形`).join('、')}的面分配已失效，撤销可以找回`)
  }
  const generate = async (code: string) => {
    const target = ui.getState().code
    if (!target) return
    if (target.kind === 'new') {
      const out = await modelEdits.create({ code, position: target.position })
      if (!out.ok) {
        if (!out.superseded && out.stage !== 'compile') notify(out.message)
        return
      }
      const add = out.intent.ops.find((op) => op.op === 'add_objects')
      const id = add?.op === 'add_objects' ? add.objects[0]?.id : undefined
      if (!id) return
      select([id])
      // The same panel goes on editing the model it just made.
      if (ui.getState().code?.opened === target.opened) ui.setState({ code: { kind: 'object', id, opened: target.opened } })
      return
    }
    const o = session.state.view?.scene.objects.find((x) => x.id === target.id)
    if (bakingIDs.has(target.id)) notify(agentNotice)
    const rev = o?.model?.content_revision_id
    const generator = rev ? await modelCache.generator(rev).catch(() => null) : null
    const out = await modelEdits.update({
      objectID: target.id,
      code,
      params: generator?.params ?? {},
      libVersion: generator?.lib_version ?? 1,
      applyToAll: false,
      label: `修改「${o?.name || '代码模型'}」代码`,
    })
    if (out.ok) {
      warnAgent(out.intent.ops)
      noticeDropped(out.dropped)
    }
    else if (!out.superseded && out.stage !== 'compile') notify(out.message)
  }
  /** A parameter change rebakes the model; false when it did not take. */
  const retune = async (object: SceneObject, params: Record<string, unknown>, applyToAll: boolean): Promise<boolean> => {
    const rev = object.model?.content_revision_id
    if (!rev) return false
    if (bakingIDs.has(object.id)) notify(agentNotice)
    let generator
    try {
      generator = await modelCache.generator(rev)
    } catch {
      notify('读不到这个模型的代码，参数没有生效')
      return false
    }
    const out = await modelEdits.update({ objectID: object.id, code: generator.code, params, libVersion: generator.lib_version, applyToAll, label: `调整「${object.name || '代码模型'}」参数` })
    if (out.ok) {
      warnAgent(out.intent.ops)
      noticeDropped(out.dropped)
    }
    if (out.ok || out.superseded) return true
    notify(out.stage === 'compile' ? `参数没有生效：${out.message}` : out.message)
    return false
  }
  const setDevice = (device: DevicePreference) => {
    writePreference(storage(), device)
    ui.setState({ device })
  }
  const close = () => {
    if (work.store.getState().active) {
      notify('请先在摄影师模式拍下或放弃手动调整。')
      return
    }
    if (session.blockedCount() > 0) ui.setState({ confirmClose: true })
    else onClose()
  }

  /** What 「存入资产库」 would save of these objects now, or why it cannot. */
  const saveCheck = (ids: readonly string[]) => {
    const st = session.state
    return saveTarget({
      selected: ids,
      objects: st.view?.scene.objects ?? [],
      base: st.base,
      models: modelSummaries(st.base?.models, modelCache.local.getState(), modelCache.known.getState()),
      previews: modelEdits.store.getState().previews,
      unsaved: [...st.queue, ...st.conflicts.flatMap((g) => g.intents)],
    })
  }
  const saveBlocked = !onSaveModel
    ? null
    : u.preview
      ? '退出历史预览后再存'
      : s.trashed
        ? '场景在回收站，请先恢复'
        : (() => {
            const check = saveCheck(selected)
            return 'error' in check ? check.error : null
          })()
  const saveModel = () => {
    const target = saveCheck(selected)
    if (!onSaveModel || 'error' in target) return
    onSaveModel({
      documentID,
      shot:s.base?.shot_id?{shot_id:s.base.shot_id,generation:s.base.generation!}:undefined,
      target,
      thumbnail: saveThumbnail,
      refresh: (conflicts, signal) => refreshSave(target.objectID, conflicts[0]?.current_rev ?? '0', signal),
    })
  }
  /** What 「存为组合资产」 would save of these objects now, or why it cannot. */
  const assemblyCheck = (ids: readonly string[]) => {
    const st = session.state
    const frame = ui.getState().frame
    const pending = work.store.getState().active
    if (pending?.frame === frame && ids.some((id) => affects(pending, id)))
      return { error: '所选物件有未拍下的手调，请先拍下或还原后再收藏。' }
    const result = assemblyTarget({
      selected: ids,
      frame,
      active: ui.getState().selection.active,
      objects: st.view ? evaluateAt(st.view.scene, frame).objects : [],
      base: st.base,
      models: modelSummaries(st.base?.models, modelCache.local.getState(), modelCache.known.getState()),
      previews: modelEdits.store.getState().previews,
      unsaved: [...st.queue, ...st.conflicts.flatMap((g) => g.intents)],
    })
    if (!('error' in result) && pending?.frame === frame && result.objects.some((o) => affects(pending, o.id))) {
      return { error: '组合内有未拍下的手调，请先拍下或还原后再收藏。' }
    }
    return result
  }
  const assemblyBlocked = !onSaveModel
    ? null
    : u.preview
      ? '退出历史预览后再存'
      : s.trashed
        ? '场景在回收站，请先恢复'
        : (() => {
            const check = assemblyCheck(selected)
            return 'error' in check ? check.error : null
          })()
  const saveAssemblyThumbnail = async (target: AssemblyTarget, signal: AbortSignal): Promise<string> => {
    const st = session.state
    const allObjects = st.view ? evaluateAt(st.view.scene, target.frame ?? 0).objects : target.objects
    const allModels = modelSummaries(st.base?.models, modelCache.local.getState(), modelCache.known.getState())
    const png = await renderAssemblyThumbnail(
      allObjects,
      target.objects,
      target.origin,
      target.bounds,
      allModels,
      (key, faces) => modelCache.load(key, faces),
    )
    signal.throwIfAborted()
    const upload = await uploadGenerated(new File([png], 'thumbnail.png', { type: 'image/png' }), { kind: 'image', mime: 'image/png' }, { kind: 'staged' }, signal)
    return upload.id
  }
  const refreshAssemblySave = async (
    ids: readonly string[],
    conflicts: readonly DocumentConflict[],
    signal: AbortSignal,
  ): Promise<AssemblyTarget | { error: string }> => {
    session.invalidate()
    return (await whenAssemblyShown(session.store, conflicts, signal)) ? assemblyCheck(ids) : { error: '已取消' }
  }
  const saveAssembly = (ids: readonly string[] = selected) => {
    const target = assemblyCheck(ids)
    if (!onSaveModel || 'error' in target) return 'error' in target ? target.error : '保存暂不可用'
    const frozenIDs = [...target.objectIDs]
    onSaveModel({
      kind: 'assembly',
      documentID,
      shot:s.base?.shot_id?{shot_id:s.base.shot_id,generation:s.base.generation!}:undefined,
      target,
      thumbnail: saveAssemblyThumbnail,
      refresh: (conflicts, signal) => refreshAssemblySave(frozenIDs, conflicts, signal),
    })
  }
  /** The card thumbnail of what a save keeps: the model with its materials, staged for the request. */
  const saveThumbnail = async (target: SaveTarget, signal: AbortSignal): Promise<string> => {
    const st = session.state
    const summary = modelSummaries(st.base?.models, modelCache.local.getState(), modelCache.known.getState())[target.contentRevisionID]
    const manifest = summary?.manifest
    if (!manifest) throw new Error('模型不可用')
    const parts = await modelCache.load(target.contentRevisionID, summary.faces)
    signal.throwIfAborted()
    const png = await renderMaterialThumbnail(parts, manifest, target.materials)
    signal.throwIfAborted()
    const upload = await uploadGenerated(new File([png], 'thumbnail.png', { type: 'image/png' }), { kind: 'image', mime: 'image/png' }, { kind: 'staged' }, signal)
    return upload.id
  }
  /** What a slot can save as a material asset, as the editor shows it now. */
  const materialCheck = (objectID: string, slotID: string) => {
    const st = session.state
    return materialTarget(
      { objects: st.view?.scene.objects ?? [], base: st.base, unsaved: [...st.queue, ...st.conflicts.flatMap((g) => g.intents)] },
      objectID,
      slotID,
      (preset) => materialEntry(preset)?.label ?? preset,
    )
  }
  const materialBlocked = (objectID: string, slotID: string): string | null => {
    if (u.preview) return '退出历史预览后再存'
    if (s.trashed) return '场景在回收站，请先恢复'
    const check = materialCheck(objectID, slotID)
    return 'error' in check ? check.error : null
  }
  /** 存为材质资产: the canvas page's dialog, as for a model; the ball is drawn and staged when it saves. */
  const saveMaterial = (objectID: string, slotID: string) => {
    const target = materialCheck(objectID, slotID)
    if (!onSaveModel || 'error' in target) return
    onSaveModel({
      kind: 'material',
      documentID,
      shot:s.base?.shot_id?{shot_id:s.base.shot_id,generation:s.base.generation!}:undefined,
      target,
      thumbnail: async (t: MaterialTarget, signal: AbortSignal) => {
        const png = await renderMaterialBall(t.slot)
        signal.throwIfAborted()
        const upload = await uploadGenerated(new File([png], 'thumbnail.png', { type: 'image/png' }), { kind: 'image', mime: 'image/png' }, { kind: 'staged' }, signal)
        return upload.id
      },
      refresh: async (conflicts, signal) => {
        session.invalidate()
        return (await whenShown(session.store, objectID, conflicts[0]?.current_rev ?? '0', signal)) ? materialCheck(objectID, slotID) : { error: '已取消' }
      },
    })
  }
  /** After a save conflict: re-read, and check the object again once the editor shows the new version. */
  const refreshSave = async (objectID: string, currentRev: string, signal: AbortSignal): Promise<SaveTarget | { error: string }> => {
    session.invalidate()
    return (await whenShown(session.store, objectID, currentRev, signal)) ? saveCheck([objectID]) : { error: '已取消' }
  }

  const run = (action: Action) => {
    if (contextOf(ui.getState()) === 'modal' && action !== 'save') {
      switch (action) {
        case 'confirm':
        case 'cancel':
        case 'grab':
        case 'rotate':
        case 'scale':
        case 'axis-x':
        case 'axis-y':
        case 'axis-z':
        case 'plane-x':
        case 'plane-y':
        case 'plane-z':
          handle.current?.modalAction(action)
      }
      return
    }
    const editing = !readOnly
    if (extension?.sceneCommands && selected.some(lockedOf) && ['rename','delete','delete-confirm','group','ungroup','parent','clear-parent'].includes(action))
      return notify('选中的物件已锁定，请先解锁。','warning')
    switch (action) {
      case 'add-menu':
        return editing && openMenu('add')
      case 'grab':
      case 'rotate':
      case 'scale':
        return editing && transform(action)
      case 'duplicate':
        return editing && duplicateAndMove()
      case 'delete-confirm': {
        const ids = topmost(selected, objects)
        if (!editing || !ids.length) return
        const p = commandSurface()?.pointer() ?? { x: 200, y: 200 }
        return ui.setState({ popup: { kind: 'delete', x: p.x, y: p.y, ids } })
      }
      case 'delete':
        return editing && remove(topmost(selected, objects))
      case 'hide':
      case 'hide-unselected':
      case 'reveal': {
        const op = editing ? visibilityOp(shownObjects, selected, action) : null
        if (op) edit([op], action === 'hide' ? label('隐藏', selected) : action === 'reveal' ? '全部显示' : '隐藏未选物件')
        return
      }
      case 'clear-location':
      case 'clear-rotation':
      case 'clear-scale': {
        if (u.poseMode) return editing && clearBones(action === 'clear-rotation')
        const what = action === 'clear-location' ? 'location' : action === 'clear-rotation' ? 'rotation' : 'scale'
        const op = editing ? clearOp(shownObjects, movable(), what) : null
        if (op?.op === 'update_objects')
          edit([op], label(what === 'location' ? '清除位置' : what === 'rotation' ? '清除旋转' : '清除缩放', op.updates.map((u) => u.object_id)))
        return
      }
      case 'parent':
      case 'clear-parent':
        if (editing && relations && active && (action === 'parent' ? selected.length === 1 || !!bonePair
          : selected.length === 1 && relations.byChild.has(active.id))) {
          return openMenu(action, pointer.current?.x, pointer.current?.y, active.id)
        }
        return editing && regroup(action)
      case 'group':
      case 'ungroup':
        return editing && regroup(action)
      case 'merge-models':
        return editing && openMerge()
      case 'select-parent':
        if (u.preview?.compare || u.faceEdit || u.poseMode) return
        if (selected.length === 1 && active) {
          const r = relations?.byChild.get(active.id)
          if (r?.link.driver) return openRelations(r.actor.id)
        }
        if(studioCommands) return commandView.current?.select(selectParent(objects,u.selection))
        return ui.setState({ selection: selectParent(objects, u.selection) })
      case 'rename': {
        if (!editing || !active) return
        const p = commandSurface()?.pointer() ?? { x: 200, y: 200 }
        return ui.setState({ popup: { kind: 'rename', x: p.x, y: p.y, id: active.id } })
      }
      case 'select-all':
        if (u.preview?.compare) return
        if (u.faceEdit) return selectFaces((_, meshes) => selectAllFaces(meshes))
        if (u.poseMode) return selectBones((sel, drawn) => selectAllBones(sel, drawn))
        return ui.setState({ selection: selectAll(shownObjects, u.selection) })
      case 'deselect-all':
        if (u.preview?.compare) return
        if (u.faceEdit) return selectFaces(() => ({}))
        if (u.poseMode) return selectBones(() => [])
        return ui.setState({ selection: emptySelection })
      case 'select-invert':
        if (u.preview?.compare) return
        if (u.faceEdit) return selectFaces(invertFaces)
        if (u.poseMode) return ui.setState({ poseMode: invertBones(u.poseMode, editableBones) })
        if(studioCommands) return commandView.current?.select(invertSelection(shownObjects,u.selection))
        return ui.setState({ selection: invertSelection(shownObjects, u.selection) })
      case 'select-linked-pick':
        return pickLinked()
      case 'select-linked':
        return selectFaces(selectLinked)
      case 'select-more':
        return selectFaces(growFaces)
      case 'select-less':
        return selectFaces(shrinkFaces)
      case 'toggle-tool':
        return ui.setState({ tool: u.tool === 'box' ? 'tweak' : 'box' })
      case 'toggle-toolbar':
        return ui.setState({ toolbar: !u.toolbar })
      case 'toggle-sidebar':
        return toggleSidebar()
      case 'toggle-npanel':
        return u.npanelOpen ? closeNPanel() : ui.setState({ npanelOpen: true })
      case 'toggle-assets':
        return u.bottomOpen && u.bottomTab === 'assets' ? exitAssets() : showAssets()
      case 'view-front':
      case 'view-back':
      case 'view-right':
      case 'view-left':
      case 'view-top':
      case 'view-bottom':
        return handle.current?.setView(viewDirections[action])
      case 'view-ortho':
        if (u.preview?.compare) return
        if (u.cameraView) ui.setState({ cameraView: null, viewBack: null })
        return handle.current?.toggleOrtho()
      case 'camera-view':
        return cameraView()
      case 'camera-to-view':
        return editing && cameraToView()
      case 'frame-selected':
        return selected.length && handle.current?.frame(selected)
      case 'frame-all': {
        const visible = shownObjects.filter((o) => shownOf(o.id))
        const withoutGround = visible.filter((o) => o.primitive?.builtin !== groundBuiltin)
        return handle.current?.frame((withoutGround.length ? withoutGround : visible).map((o) => o.id))
      }
      case 'view-menu':
        return openMenu('view')
      case 'display-menu':
        return openMenu('display')
      case 'toggle-wireframe':
        return ui.setState(toggleWireframe(u, display))
      case 'undo':
        if (editing) performUndo()
        return
      case 'redo':
        if (editing) performRedo()
        return
      case 'save':
        return notify('场景会自动保存，不需要手动保存')
      case 'insert-keyframe':
        return editing && insertContextKeys()
      case 'delete-keyframe':
        if (u.poseMode) return editing && deleteBoneKeys()
        return editing && deleteKeysHere()
      case 'pose-copy':
        return copyPose()
      case 'pose-paste':
      case 'pose-paste-mirror':
        return editing && pastePose(action === 'pose-paste-mirror')
      case 'mode-wheel': {
        const r = root.current?.getBoundingClientRect()
        const at = pointer.current ?? (r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : { x: 0, y: 0 })
        return stepWheel({ kind: 'tab-down', pointer: at, modes: modesHere(), now: performance.now() })
      }
      case 'face-transform':
        return notify('面编辑只给面分配材质，不移动、旋转、缩放；要改形状，请改模型代码或参数')
      case 'shortcuts':
        return ui.setState({ sheet: !u.sheet })
      case 'toggle-playback':
        return togglePlayback()
      case 'prev-frame':
      case 'next-frame':
        return goToFrame(ui.getState().frame + (action === 'prev-frame' ? -1 : 1))
      case 'escape': {
        const state = ui.getState()
        if (state.pickFocus) return ui.setState({ pickFocus: null })
        if (state.boxing) return handle.current?.cancelPointerGesture()
        if (u.exporting) return exportRun.busy || closeExport()
        if (confirmRestoreRevision) return setConfirmRestoreRevision(null)
        if (state.confirmClose) return ui.setState({ confirmClose: false })
        const target = escapeTarget({
          modal: false, playing: state.playing, menu: !!state.popup || state.sheet,
          preview: !!state.preview, npanel: state.npanelOpen, selection: selected.length > 0,
        })
        if (target === 'stop-playback') return stopPlayback()
        if (target === 'close-menu') {
          ui.setState({ popup: null, sheet: false })
          root.current?.focus({ preventScroll: true })
        } else if (target === 'exit-preview') closePreview()
        else if (target === 'close-npanel') closeNPanel()
        // In face edit and pose mode Esc clears the faces or bones, not the object: the wheel leaves.
        else if (u.faceEdit) ui.setState({ faceEdit: { ...u.faceEdit, selected: {} } })
        else if (u.poseMode) ui.setState({ poseMode: { ...u.poseMode, selected: [] } })
        else if (target === 'deselect') ui.setState({ selection: emptySelection })
        return
      }
    }
  }

  useEffect(() => {
    if (!u.preview?.compare) return
    const escapeCompare = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== 'Escape' || event.repeat || typing(event) ||
          (event.target instanceof Node && root.current?.contains(event.target)) || hasOpenDarkroomSelect()) return
      const state = ui.getState()
      if (!state.preview?.compare || state.modal || state.pickFocus || state.boxing || state.popup || state.sheet ||
          state.exporting || state.confirmClose || state.wheel.phase !== 'closed' || confirmRestoreRevision || screenshotOpen || mergeModal) return
      const layers = document.querySelectorAll('[role="dialog"], [role="alertdialog"], [role="menu"], [data-scrubbing="true"]')
      if (Array.from(layers).some((layer) => layer.getClientRects().length > 0)) return
      event.preventDefault()
      event.stopPropagation()
      closePreview()
    }
    window.addEventListener('keydown', escapeCompare)
    return () => window.removeEventListener('keydown', escapeCompare)
  }, [u.preview?.compare, ui, confirmRestoreRevision, screenshotOpen, mergeModal, closePreview])

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (screenshotOpen || poseSaveOpen || mergeModal || (e.target instanceof HTMLElement && e.target.closest('.cc-pose-dialog'))) return
    if (hasOpenDarkroomSelect()) return
    // Keys never reach the canvas behind the editor, matched or not.
    e.stopPropagation()
    const native = e.nativeEvent
    // Range controls accept timeline shortcuts while retaining focus. Text fields keep their editing keys.
    const scope = keyTabScope(ui.getState().propertiesTab)
    const sceneSlider = native.code === 'KeyI' && !native.isComposing && scope !== 'none'
      && native.target instanceof HTMLInputElement && native.target.type === 'range'
    const bindingHistory = bindings && native.code === 'KeyZ' && (native.ctrlKey || native.metaKey) && !native.altKey && !native.isComposing
      && (!typing(native) || (native.target instanceof HTMLInputElement && native.target.type === 'range'))
    if (bindingHistory && !ui.getState().modal) {
      e.preventDefault()
      if (!readOnly) performHistory(native.shiftKey ? 'redo' : 'undo')
      return
    }
    if (typing(native) && !sceneSlider) return
    // While the wheel is open it takes the keys: Tab again or Esc closes it, the rest do nothing.
    if (ui.getState().wheel.phase !== 'closed') {
      e.preventDefault()
      if (native.repeat) return
      if (native.code === 'Tab') stepWheel({ kind: 'tab-down', pointer: pointer.current ?? { x: 0, y: 0 }, modes: modesHere(), now: performance.now() })
      else if (native.code === 'Escape') stepWheel({ kind: 'escape' })
      return
    }
    // Tab on a panel's control still moves focus; over the viewport it is the mode wheel.
    if (native.code === 'Tab' && native.target !== root.current) return
    if (modifierKeys.has(native.code)) handle.current?.modifiers(native)
    const context = contextOf(ui.getState())
    // In pose mode the last selected bone is the intended parent. Give the
    // two-object path priority, otherwise open the child picker on that bone.
    if (relations && (context === 'pose' || context === 'idle') && native.code === 'KeyP'
      && (native.ctrlKey || native.metaKey) && !native.shiftKey && !native.altKey) {
      e.preventDefault()
      if (native.repeat || readOnly) return
      if (context === 'pose') return parentAtBone()
      return run('parent')
    }
    if (context === 'modal' && handle.current?.modalNumeric(native)) {
      e.preventDefault()
      return
    }
    dispatchSceneKey(sceneSlider ? {
      code: native.code,
      metaKey: native.metaKey,
      ctrlKey: native.ctrlKey,
      shiftKey: native.shiftKey,
      altKey: native.altKey,
      repeat: native.repeat,
      preventDefault: () => e.preventDefault(),
      stopPropagation: () => e.stopPropagation(),
    } : native, context, mac, run)
  }
  const onKeyUp = (e: ReactKeyboardEvent) => {
    if (screenshotOpen || poseSaveOpen || mergeModal || (e.target instanceof HTMLElement && e.target.closest('.cc-pose-dialog'))) return
    e.stopPropagation()
    if (e.nativeEvent.code === 'Tab') stepWheel({ kind: 'tab-up', now: performance.now() })
    if (modifierKeys.has(e.nativeEvent.code)) handle.current?.modifiers(e.nativeEvent)
  }
  // Enter in a field or a closed popup drops focus on the page body, where
  // shortcuts stop working; hand it back to the editor.
  const onBlur = (e: ReactFocusEvent) => {
    if (e.relatedTarget || e.target === root.current) return
    queueMicrotask(() => {
      if (document.activeElement === document.body) root.current?.focus({ preventScroll: true })
    })
  }
  const onPointerDown = (e: ReactPointerEvent) => {
    if (e.target instanceof HTMLCanvasElement) root.current?.focus({ preventScroll: true })
  }

  const poseSelected = u.poseMode
    ? (poseRig ? u.poseMode.selected.filter((bone) => editableBones.includes(bone)) : u.preview?.compare ? u.poseMode.selected : [])
    : []
  const hasSelectedBoneKeyHere = poseSelected.some((bone) => boneKeyState(bone) === 'key')
  const poseActions: PoseActions = {
    insert: () => insertBoneKeys(), copy: copyPose, paste: () => pastePose(false), mirror: () => pastePose(true),
    clearRotation: () => clearBones(true), clearHips: () => clearBones(false), exit: () => switchMode('object'),
  }
  const paste = poseRig && pasteBones(clipboard, poseSelected, { prepared: poseRig.prepared, fingerprint: poseRig.skeleton.fingerprint })
  const pasteReason = paste && 'pose' in paste ? undefined : paste && 'error' in paste ? paste.error
    : clipboard ? '选中的骨骼没有可粘贴姿态' : '剪贴板暂无姿态'
  const faceActions: FaceActions = {
    linked: () => selectFaces(selectLinked), grow: () => selectFaces(growFaces), shrink: () => selectFaces(shrinkFaces),
    invert: () => selectFaces(invertFaces), exit: () => switchMode('object'),
  }
  const faceReady = faceMeshes?.state === 'ready'
  const faceCount = u.faceEdit ? selectedCount(u.faceEdit.selected) : 0
  const allFaceSlots = faceObject && u.faceEdit
    ? [...slotsOf(faceObject, modelOf(faceObject)).map(({ slot }) => slot), ...u.faceEdit.added]
    : []
  const faceSlots = [...new Set(allFaceSlots)].slice(0, MAX_MATERIAL_SLOTS)
  const addSlotReason = allFaceSlots.length >= MAX_MATERIAL_SLOTS ? materialSlotLimitReason : undefined
  const canAddSlot = !!faceObject && !readOnly && faceReady && !addSlotReason
  const toolbar: ToolbarProps = u.poseMode ? {
    mode: 'pose', tool: u.poseTool, onTool: (poseTool) => ui.setState({ poseTool }),
    capabilities: poseCaps, selected: poseSelected, actions: poseActions, disabled: readOnly,
  } : u.faceEdit ? {
    mode: 'edit', tool: u.faceTool, onTool: (faceTool) => ui.setState({ faceTool }),
    selected: faceCount, ready: faceReady, actions: faceActions, disabled: readOnly,
  } : {
    mode: 'object', tool: u.tool, onTool: (tool) => ui.setState({ tool }), disabled: readOnly,
  }
  const poseFields: PoseFieldsProps | null = shownActive && {
    context: {
      documentID, objectID: shownActive.id, modelKey: shownModel ?? '',
      fingerprint: modelOf(shownActive)?.manifest?.skeleton?.fingerprint,
      frame: u.frame,
    },
    shown: shownActive, capabilities: poseCaps, keys: objectKeys,
    readOnly: readOnly || u.playing, isCurrent: isPoseEditCurrent, onEdit: commitPoseField,
  }

  // Ctrl+P offers the active rig as a bone parent. Ordinary object
  // parenting keeps its existing one-step behaviour for other selections.
  const bonePair = relations && selected.length === 2 && active && bindings?.hasRig?.(active)
    ? shownObjects.find((o) => selected.includes(o.id) && o.id !== active.id && !bindings?.hasRig?.(o)) : undefined

  const parentAtBone = () => {
    const bone = poseSelected.at(-1)
    if (!bone || !active) return notify('请先选中目标骨骼')
    if (bonePair) return openRelations(bonePair.id, { setup: true, actorID: active.id, bone })
    ui.setState((st) => ({ propertiesTab: 'pose', sidebar: true, ...prioritizePanel(st, 'left') }))
    requestAnimationFrame(() => root.current?.querySelector<HTMLButtonElement>('.cc-relations.is-pose .cc-darkroom-select')?.click())
  }

  const addRows = (at: {x:number;y:number}): CommandRow[] => {
    const rig = ['bare','reflector','octa','box','strip','dish','snoot','octa60','deep120'] as const
    const geometry = { label:'基础几何体', children:[...builtins].sort((a,b)=>Number(a.builtin===groundBuiltin)-Number(b.builtin===groundBuiltin))
      .map(b=>({label:b.label,run:()=>addPrimitive(b.builtin,at)})) }
    const people = {label:'人物',children:builtinBodies.map(m=>({label:m.label,run:()=>placeBuiltin(m,undefined,at)}))}
    const fixtures = {label:'摄影灯',children:rig.map(m=>({label:optics[m].label,run:()=>addLight('area',at,m)}))}
    const camera = {label:'摄像机',run:addCamera}
    return [
      ...(studioCommands ? [people,fixtures,camera,
        {label:'场地预设…',run:()=>commandView.current?.shelf('sets')},geometry] : [geometry,people,fixtures,camera]),
      ...(independent ? [{label:album.takeLabel,run:()=>takePhoto()}] : studioCommands ? [{label:'分镜',children:[
        {label:'从当前视角新建分镜',run:()=>commandView.current?.shot(false)},
        {label:'复制当前分镜',run:()=>commandView.current?.shot(true)},
      ]}] : []),
      {label:'通用灯光',children:(['directional','point','spot','area'] as const).map(t=>({label:lightLabels[t],run:()=>addLight(t,at)}))},
      {label:'空物体',run:addEmpty},
      {label:'体积',children:(['box','sphere'] as const).map(shape=>({label:'体积 · '+volumeLabels[shape],run:()=>addVolume(shape)}))},
      ...(studioCommands?[{label:'选择材质…',run:()=>commandView.current?.shelf('materials')}] : []),
      {label:'从资产库添加…',run:()=>studioCommands ? commandView.current?.shelf('items') : showAssets()},
      {label:'导入模型…',run:()=>pickModel(true,at)},
      {label:'代码模型…',run:()=>openCode({kind:'new',position:commandSurface()?.groundPoint(at)??[0,0,0]})},
      ...(PresetPicker ? [{label:'拍摄道具…',run:()=>setPickPreset(true)}] : []),
    ]
  }
  const insertKeyMenuItem = (): MenuItem => ({
    label: '插入关键帧',
    shortcut: shortcutFor('insert-keyframe', mac),
    run: () => run('insert-keyframe'),
  })

  // Menubar and both context menus consume the same command groups. Their
  // presentation order can differ without re-parsing labels or separators.
  const objectGroups = (at?: {x:number;y:number},targetID?:string) => {
      const none = !selected.length
      const k = (a:Action) => shortcutFor(a,mac)
      const target = (targetID ? byID.get(targetID) : undefined) ?? active
      const targetModel = modelOf(target ?? undefined)
      const staticModel = isStaticModel(targetModel?.generator)
      const mergedModel = isMerged(targetModel?.generator)
      const targetModes = modesFor(target ?? undefined, targetModel, target ? lockedOf(target.id) : false)
      const enter = (mode: EditorMode) => {
        if (!target) return
        // The context click has already made its target active.
        switchMode(mode)
      }
      return {
        main:[
        ...(!studioCommands && targetModes.includes('pose') ? [{ label: '进入姿态模式', run: () => enter('pose') }] : []),
        ...(!studioCommands && targetModes.includes('edit') ? [{ label: '进入面编辑', run: () => enter('edit') }] : []),
        ...(target && canCopyEquipment(target) && !readOnly ? [{
          label: '创建为场景道具',
          run: () => {
            if(studioCommands) return commandView.current?.prop(target.id)
            const source = shownObjects.find((o) => o.id === target.id)
            if (!source) return
            notify('正在制作器材道具…')
            void copyEquipment(source, shownObjects).then(
              () => notify('已在原器材旁创建独立道具，可移动并入镜。'),
              (err) => notify(errorMessage(err), 'warning'),
            )
          },
        }] : []),
        ...(extension?.sceneCommands ? [{label:'重命名',shortcut:k('rename'),run:()=>run('rename')}] : []),
        { label: '复制', shortcut: k('duplicate'), disabled: none, run: () => run('duplicate') },
        { label: '删除', shortcut: k('delete-confirm'), disabled: none, run: () => run(extension?.sceneCommands?'delete-confirm':'delete') },
        ] as MenuItem[],
        visibility:[
        { label: '隐藏', shortcut: k('hide'), disabled: none, run: () => run('hide') },
        { label: '隐藏未选', shortcut: k('hide-unselected'), run: () => run('hide-unselected') },
        { label: '全部显示', shortcut: k('reveal'), run: () => run('reveal') },
        ] as MenuItem[],
        reset:[
        { label: '清除位置', shortcut: k('clear-location'), disabled: none, run: () => run('clear-location') },
        { label: '清除旋转', shortcut: k('clear-rotation'), disabled: none, run: () => run('clear-rotation') },
        { label: '清除缩放', shortcut: k('clear-scale'), disabled: none, run: () => run('clear-scale') },
        ...(!extension?.sceneCommands ? [{ label: '重命名', shortcut: k('rename'), disabled: !target, run: () => {
          if (!target || readOnly) return
          const p = at ?? commandSurface()?.pointer() ?? { x: 200, y: 200 }
          ui.setState({ popup: { kind: 'rename', x: p.x, y: p.y, id: target.id } })
        } }] : []),
        { label: '复制材质到选中物件', disabled: !target || selected.length < 2 || !slotNamesOf(target).length, run: () => target && copyMaterialsToSelected(target.id) },
        ] as MenuItem[],
        hierarchy:[
        { label: '编组', shortcut: k('group'), disabled: none, run: () => run('group') },
        { label: '取消编组', shortcut: k('ungroup'), disabled: !selected.some((id) => byID.get(id)?.kind === 'group'), run: () => run('ungroup') },
        ...(relations && target ? [{ label: '物件关系…', run: () => openRelations(target.id) }] : []),
        { label: '设置父级', shortcut: k('parent'), disabled: !active || (!relations && selected.length < 2), run: () => run('parent') },
        { label: '清除父级', shortcut: k('clear-parent'), disabled: !selected.some((id) => byID.get(id)?.parent_id || (selected.length === 1 && relations?.byChild.has(id))), run: () => run('clear-parent') },
        { label: '选中父级', shortcut: k('select-parent'), disabled: !selected.some((id) => byID.get(id)?.parent_id || (selected.length === 1 && relations?.byChild.get(id)?.link.driver)), run: () => run('select-parent') },
        { label: '合并模型…', shortcut: k('merge-models'), disabled: readOnly || none, run: () => run('merge-models') },
        ] as MenuItem[],
        keys:[
        insertKeyMenuItem(),
        ] as MenuItem[],
        models:[
        { label: '编辑代码', disabled: target?.kind !== 'model_instance' || staticModel, hint: mergedModel ? '合并的模型没有代码' : staticModel ? '导入的模型没有代码' : undefined, run: () => target && openCode({ kind: 'object', id: target.id }) },
        ...(onSaveModel ? [{ label: '存入资产库…', disabled: !!saveBlocked, hint: saveBlocked ?? undefined, run: saveModel }] : []),
        ...(onSaveModel ? [{ label: '存为组合资产…', disabled: !!assemblyBlocked, hint: assemblyBlocked ?? undefined, run: () => saveAssembly() }] : []),
        ] as MenuItem[],
      }
  }
  const menuItems = (menu: MenuKind, at?: { x: number; y: number }, targetID?: string): MenuItem[] => {
    const none = !selected.length
    const k = (a: Action) => shortcutFor(a, mac)
    if (menu === 'parent' && active) {
      const child = bonePair ?? active
      const hasRig = bindings?.hasRig?.(child)
      return [
        { section: '设置父级 · ' + (child.name || '未命名物件') },
        ...(bonePair ? [{ label: '物件（保持变换）', run: () => regroup('parent') }] : []),
        ...(!hasRig ? [{ label: '骨骼父级…', run: () => openRelations(child.id, { setup: true, actorID: bonePair ? active.id : undefined }) }] : []),
        { label: '物件关系…', run: () => openRelations(child.id) },
      ]
    }
    if (menu === 'clear-parent' && active) {
      const r = relations?.byChild.get(active.id)
      const blocked = pendingRelation ? '请先记录本帧修改' : lockedOf(active.id) || (r && lockedOf(r.actor.id)) ? '请先解锁物件或骨架' : undefined
      return [
        { section: '清除关系 · ' + (active.name || '未命名物件') },
        ...(r ? [{ label: r.link.driver ? '清除骨骼父级（保持变换）' : '解除 IK 接触（保持变换）',
          disabled: !!blocked || playing || readOnly, hint: blocked, run: () => {
            if (!stored || !bindings?.release) return
            try {
              editRelation(bindings.release(stored, shownObjects, u.frame, r.actor, r.child,scope), '解除骨骼关系')
            } catch (e) { notify((e as Error).message, 'error') }
          } }] : []),
        ...(active.parent_id ? [{ label: '清除物件父级（保持变换）', disabled: !!blocked || playing || readOnly,
          hint: blocked, run: () => changeParent(active.id, null) }] : []),
      ]
    }
    if (menu === 'add') {
      // The ground comes last: a scene already has one, and a second is rare.
      const item = (b: (typeof builtins)[number]) => ({ label: b.label, run: () => addPrimitive(b.builtin, at) })
      return [
        ...(PresetPicker ? [{ label: '拍摄道具…', disabled: ['baking', 'uploading'].includes(baking.status.new?.state ?? ''), run: () => setPickPreset(true) }] : []),
        { section: '基础体' },
        ...builtins.filter((b) => b.builtin !== groundBuiltin).map(item),
        'separator',
        ...builtins.filter((b) => b.builtin === groundBuiltin).map(item),
        'separator',
        { label: '代码模型…', run: () => openCode({ kind: 'new', position: commandSurface()?.groundPoint(at) ?? [0, 0, 0] }) },
        { label: '从资产库添加…', shortcut: k('toggle-assets'), run: showAssets },
        { label: '导入模型…', run: () => pickModel(true) },
        { section: '素体' },
        ...builtinBodies.map((m) => ({ label: m.label, run: () => placeBuiltin(m, undefined, at) })),
        { section: '灯光' },
        ...(extension?.studioFixtures ? [{ label: '摄影灯', run: () => addLight('area', at, true) }] : []),
        ...(['directional', 'point', 'spot', 'area'] as const).map((t) => ({ label: lightLabels[t], run: () => addLight(t, at) })),
        { section: '其他' },
        { label: '摄像机', run: addCamera },
        { label: '空物体', run: addEmpty },
        ...(['box', 'sphere'] as const).map((shape) => ({ label: `体积（${volumeLabels[shape]}）`, run: () => addVolume(shape) })),
      ]
    }
    if (menu === 'select') {
      // In face edit the same commands work on faces (design「面编辑与指定」).
      const fe = !!u.faceEdit
      const f = (a: Action) => shortcutFor(a, mac, fe ? 'faceedit' : u.poseMode ? 'pose' : 'idle')
      return [
        { label: '全选', shortcut: f('select-all'), run: () => run('select-all') },
        { label: '取消全选', shortcut: f('deselect-all'), run: () => run('deselect-all') },
        { label: '反选', shortcut: f('select-invert'), run: () => run('select-invert') },
        ...(fe
          ? [
              'separator' as const,
              { label: '选择相连', shortcut: f('select-linked'), run: () => run('select-linked') },
              { label: '扩展选区', shortcut: f('select-more'), run: () => run('select-more') },
              { label: '缩减选区', shortcut: f('select-less'), run: () => run('select-less') },
            ]
          : []),
      ]
    }
    if (menu === 'pose') return [
      ...modeToolItems(toolbar),
      ...(relations ? [{ label: '绑定物件到活动骨骼…', shortcut: k('parent'), disabled: readOnly || !poseSelected.length, run: parentAtBone }] : []),
      { label: '存为姿态…', disabled: !!poseSaveReason, hint: poseSaveReason, run: openPoseSave },
      { label: '粘贴姿态', shortcut: shortcutFor('pose-paste', mac, 'pose'), disabled: readOnly || !!pasteReason, hint: pasteReason, run: poseActions.paste },
      { label: '插入关键帧', shortcut: shortcutFor('insert-keyframe', mac, 'pose'), disabled: readOnly || (!poseSelected.length && !pendingPosePaths(u.poseMode?.objectID ?? '', u).length), run: poseActions.insert },
      {
        label: '删除关键帧', shortcut: shortcutFor('delete-keyframe', mac, 'pose'),
        disabled: readOnly || !poseSelected.length || !hasSelectedBoneKeyHere,
        hint: !hasSelectedBoneKeyHere ? '当前帧没有选中骨骼的关键帧' : undefined,
        run: deleteBoneKeys,
      },
      'separator',
      { label: '退出姿态模式', run: poseActions.exit },
    ]
    if (menu === 'face') return [
      ...modeToolItems(toolbar),
      { label: '扩展到相连面', disabled: readOnly || !faceReady || !faceCount, run: faceActions.linked },
      'separator',
      { section: '指定到材质槽' },
      ...faceSlots.map((slot) => ({
        label: slot, disabled: readOnly || !faceReady || !faceCount,
        run: () => requestFaceAssignment(slot, 'menu'),
      })),
      { label: '+ 新建材质槽', disabled: !canAddSlot, hint: addSlotReason, run: addSlot },
      'separator',
      { label: '打开材质面板', run: () => ui.setState((st) => ({ propertiesTab: 'material', sidebar: true, ...prioritizePanel(st, 'left') })) },
      { label: '退出面编辑', run: faceActions.exit },
    ]
    if (menu === 'object') {
      const {main,visibility,reset,hierarchy,keys,models}=objectGroups(at,targetID)
      return [...main,'separator',...visibility,'separator',...reset,'separator',...hierarchy,
        'separator',...keys,'separator',...models]
    }
    if (menu === 'display')
      return [
        { section: '显示模式' },
        ...(workspace.stage
          ? looks.map((d) => ({ label: d.label, checked: lookOf(display, u.viewEngine ?? shown?.render.engine ?? 'workbench') === d.value, run: () => chooseLook(ui, d.value) }))
          : displayModes.map((d) => ({ label: d.label, checked: display === d.mode, run: () => ui.setState({ display: d.mode }) }))),
        'separator',
        { label: '切换线框', shortcut: k('toggle-wireframe'), run: () => run('toggle-wireframe') },
      ]
    const guessed = u.guessed === 'trackpad' ? '触控板' : '鼠标'
    return [
      { label: '前视', shortcut: k('view-front'), run: () => run('view-front') },
      { label: '后视', shortcut: k('view-back'), run: () => run('view-back') },
      { label: '右视', shortcut: k('view-right'), run: () => run('view-right') },
      { label: '左视', shortcut: k('view-left'), run: () => run('view-left') },
      { label: '顶视', shortcut: k('view-top'), run: () => run('view-top') },
      { label: '底视', shortcut: k('view-bottom'), run: () => run('view-bottom') },
      { label: u.ortho ? '切换为透视' : '切换为正交', shortcut: k('view-ortho'), run: () => run('view-ortho') },
      { label: '相机视图', shortcut: k('camera-view'), run: () => run('camera-view') },
      { label: '摄像机对齐当前视角', shortcut: k('camera-to-view'), disabled: readOnly || active?.kind !== 'camera', run: () => run('camera-to-view') },
      'separator',
      { label: '聚焦选中', shortcut: k('frame-selected'), disabled: none, run: () => run('frame-selected') },
      { label: '显示全部', shortcut: k('frame-all'), run: () => run('frame-all') },
      { section: '导航设备' },
      { label: `自动（当前推测：${guessed}）`, checked: u.device === 'auto', run: () => setDevice('auto') },
      { label: '鼠标', checked: u.device === 'mouse', run: () => setDevice('mouse') },
      { label: '触控板', checked: u.device === 'trackpad', run: () => setDevice('trackpad') },
      'separator',
      { label: '显示工具栏', shortcut: k('toggle-toolbar'), checked: u.toolbar, run: () => run('toggle-toolbar') },
      { label: '显示侧栏', checked: workspaceLayout.leftWidth > 0, run: toggleSidebar },
      ...(relations ? [{ label: '显示关系线', checked: relationLines && u.showOverlays, run: () => {
        setRelationLines(!relationLines || !u.showOverlays)
        if (!u.showOverlays) ui.setState({ showOverlays: true })
      } }] : []),
      { label: '显示精调浮条', shortcut: k('toggle-npanel'), checked: u.npanelOpen, run: () => run('toggle-npanel') },
      { label: '资产浏览器', shortcut: k('toggle-assets'), checked: u.bottomOpen && u.bottomTab === 'assets', run: () => run('toggle-assets') },
    ]
  }

  const contextItems = (objectID: string | null, at: { x: number; y: number }): MenuItem[] => {
    if (!objectID) return [...menuItems('add', at), 'separator', insertKeyMenuItem()]
    // A disabled entry that says why stays: 「存入资产库」 explains what to wait for.
    return menuItems('object', at, objectID).filter((i) => i === 'separator' || 'section' in i || !i.disabled || !!i.hint)
  }

  const hint = (() => {
    const m = mac ? '⌘' : 'Ctrl'
    if (u.modal) return `${u.modal}  ·  X/Y/Z 锁轴 · ${m} 吸附 · Shift 精细 · 输入数字 · 左键确认 · 右键取消`
    if (u.pickFocus) return '点选要对焦的物件（基础体、模型实例或空物体） · Esc 取消'
    if (u.preview) return `正在预览第 ${u.preview.revision} 版 · 只读`
    if (u.faceEdit) {
      if (faceMeshes?.state !== 'ready') return '正在准备面编辑…'
      const count = selectedCount(u.faceEdit.selected)
      const toolHint = { pick: '单击选面片 · 拖动框选', box: '拖动框选', linked: '单击选相连面' }[u.faceTool]
      return `${count ? `已选 ${count} 个三角形 · ` : ''}${toolHint} · Shift 加选 · L 选相连 · A 全选 · Tab 切换模式`
    }
    if (u.poseMode) {
      const count = u.poseMode.selected.length
      const toolHint = {
        select: '单击选骨骼 · 拖动选中的手脚启动 IK',
        fk: '拖动骨骼旋转',
        ik: '拖动手脚启动 IK',
        hips: '拖动骨盆位移',
      }[u.poseTool]
      return `${count ? `已选 ${count} 根骨骼 · ` : ''}${toolHint} · Shift 加选 · A 全选 · Tab 切换模式`
    }
    if (s.trashed) return '场景在回收站，请先恢复后再编辑'
    if (selected.length) return `G 移动 · R 旋转 · S 缩放 · Shift+D 复制 · X 删除${modesHere().length > 1 ? ' · Tab 模式轮盘' : ''}${relations ? ' · ' + m + '+P 设置父级' : ''}`
    return resolveDevice(u.device, u.guessed) === 'trackpad'
      ? '点按选择 · 拖动框选 · 双指环绕 · Shift+双指平移 · 捏合缩放 · Shift+A 添加'
      : '左键选择 · 拖动框选 · 中键环绕（Alt+左键） · 滚轮缩放 · Shift+A 添加'
  })()
  const deviceText = `导航：${u.device === 'auto' ? `${u.guessed === 'trackpad' ? '触控板' : '鼠标'}（自动）` : u.device === 'trackpad' ? '触控板' : '鼠标'}`
  const backendLabel = u.backend
    ? `${u.backend.kind === 'webgpu' ? 'WebGPU' : 'WebGL2'}${u.backend.compatibility ? ' · 兼容模式' : ''}`
    : undefined
  const bindShot = (id: string, camera: string) => {
    if (!camera) return
    changeShot(id, { camera_object_id: camera }, '分镜换摄像机')
    if (currentMarkerID === id) ui.setState({ cameraView: camera, lastCamera: camera })
  }
  const closeNPanel = () => {
    const popup = ui.getState().popup
    ui.setState({ npanelOpen: false, ...(popup?.kind === 'face-assign' && popup.source === 'npanel' ? { popup: null } : {}) })
    root.current?.focus({ preventScroll: true })
  }

  const restore = async () => {
    const preview = ui.getState().preview
    setConfirmRestoreRevision(null)
    if (!preview || preview.compare || preview.revision !== confirmRestoreRevision) return
    cancelPendingPreview()
    const result = await session.restoreWhole(confirmRestoreRevision)
    if (mountedInstance.current !== instanceID) return
    if (result === 'restored') {
      if (ui.getState().preview === preview) {
        if (previewReqRef.current.request) ui.setState({ preview: null })
        else ui.setState({ preview: null, history: false })
      }
      ui.setState((st) => noticePatch(st, `已恢复到第 ${confirmRestoreRevision} 版`, 'info'))
    } else
      notify(
        result === 'conflict' ? '场景刚被修改，请重新选择版本' : result === 'busy' ? '还有修改在保存，请稍后再恢复' : '恢复失败，请稍后再试',
        result === 'conflict' || result === 'busy' ? 'warning' : 'error',
      )
  }

  const request = relationRequest?.id === shownActive?.id ? relationRequest : undefined
  const relationPanel = BindingPanel && stored && shownActive && relations && (
    <BindingPanel
      grip={extension?.shareViewport ? {
        value: workspace.contact,
        change: (value) => {
          workspace.contact = value
          refreshContact((n) => n + 1)
        },
      } : undefined}
      scope={scope} key={`${shownActive.id}:${request?.seq ?? 0}`} source={stored} objects={shownObjects}
      object={shownActive} frame={u.frame} models={models} relations={relations} request={request?.frame === u.frame ? request.request : undefined}
      poseBone={u.propertiesTab === 'pose' ? poseSelected.at(-1) : undefined}
      disabled={readOnly || !!u.modal || playing} pending={pendingRelation}
      record={() => void commitCurrentFrameDrafts()} edit={editRelation}
      open={openRelations} select={selectRelation} setParent={(parent) => changeParent(shownActive.id, parent)} />
  )
  const ActiveTabIcon = u.propertiesTab === 'data' && shownActive
    ? dataIcons[shownActive.kind] ?? propertiesTabs.data.icon
    : propertiesTabs[u.propertiesTab].icon
  const propsSub = isSceneTab(u.propertiesTab)
    ? '全局'
    : shownActive ? (shownActive.name || '未命名') : '未选中'

  const trackingActive = extension?.tracking && shownObjects.some(hasTracking)
  function setTracked(next: SceneObject, key?: string | symbol) {
    const owner = shownObjects.find(o=>o.id===next.id)
    if(!owner || !stored || !shown || readOnly || lockedOf(owner.id))return
    if (continuingShot(u) || (activeWork?.frame===u.frame && affects(activeWork,next.id))) {
      const issue=frameConflict(stored,activeWork)
      if(issue)return notify(issue,'warning')
      const base=evaluateChannelsAt(stored,u.frame)
      const input=activeWork?projectedChannels(base,activeWork):base
      const state={...input,objects:input.objects.map(o=>o.id===next.id?next:o)}
      const patch=framePatch(u.frame,base,state)
      if(sameValue(patch,activeWork))return
      undo.clearRedo()
      clearDraftRedo()
      work.record(patch,undo.allocateOrder(),key)
      return
    }
    const prev=authoredObject(owner)
    const update:ObjectUpdate={object_id:owner.id,tracking:next.tracking??{}}
    if(!sameValue(prev.transform,next.transform))update.transform=next.transform
    if(next.camera&&!sameValue(prev.camera,next.camera)){
      update.camera={depth_of_field:next.camera.depth_of_field,focus:next.camera.focus,focus_object_id:next.camera.focus_object_id}
    }
    edit([{op:'update_objects',updates:[update]}],'调整物体约束',typeof key==='string'?{merge:owner.id+key}:undefined)
  }
  const trackEditor:TrackEdit|undefined=extension?.tracking && workspace.stage && shownActive && !u.preview ? {
    stage: workspace.stage, owner: shownActive, objects: shownObjects, frame: u.frame,
    disabled: readOnly || playing || lockedOf(shownActive.id),
    change: setTracked,
    preview(next) {
      if (!shown || !next) return showGripPreview(undefined)
      const input = rawStage(shown)?.scene ?? shown
      const objects = input.objects.map((o) => o.id === next.id ? next : o)
      showGripPreview(applyBindings({ ...input, objects }, u.frame))
    },
  } : undefined
  const guideOwner = trackEditor && gripPreview?.objects.find((o) => o.id === trackEditor.owner.id)
  const guideEditor = guideOwner && gripPreview && trackEditor
    ? { ...trackEditor, owner: guideOwner, objects: gripPreview.objects }
    : trackEditor
  const gripPivot =
    extension?.shareViewport && selected.length === 1
      ? contactPivot(shownObjects, selected[0], u.frame, workspace.contact)
      : undefined
  function placement(results: LocalTransform[], preview = false) {
    if (!extension?.shareViewport || !stored || !shown || !bindings?.rigOf || u.preview || u.playing) return false
    const ids = new Set(results.map((t) => t.id))
    const links = shownObjects.filter((o) => ids.has(o.id) && handSockets(atFrame(o.bone_links, u.frame)).length)
    const sharedTarget = activeWork?.frame === u.frame && results.some((t) => affects(activeWork, t.id))
    const tracked = trackingActive && shownObjects.some(o=>ids.has(o.id) && hasTracking(o))
    if (!links.length && !tracked && !(preview && trackingActive) && (preview || (!sharedTarget && !continuingShot(u)))) return false
    if (activeWork && activeWork.frame !== u.frame) return false
    if (Object.keys(u.unkeyed).length) {
      if (!preview) notify('请先记录本帧待确认的修改。')
      return true
    }
    const conflict = frameConflict(stored, activeWork)
    if (conflict) {
      if (!preview) notify(conflict, 'warning')
      return true
    }
    try {
      const input = rawStage(shown)?.scene ?? shown
      const change = moveLinked(input, shown, u.frame, results, bindings.rigOf, workspace.contact)
      const next = { ...input, objects: input.objects.map((o) => change.objects.get(o.id) ?? o) }
      if (preview) {
        showGripPreview(applyBindings(next, u.frame))
        return true
      }
      if (independent) {
        // The manipulation solver returns only this frame's grip sample. Merge
        // it into the authored track, preserving any later releases or swaps.
        const ops = photoEdits(stored, input, next, u.frame)
        if (ops.length) edit(ops, links.length ? '调整持握' : '调整受约束物件')
        if (change.warning) notify(change.warning, 'warning')
      } else if (tracked && !links.length && !sharedTarget && !continuingShot(u)) {
        const updates=[...change.objects.values()].map(o=>({object_id:o.id, transform:o.transform, tracking:o.tracking}))
        edit([{op:'update_objects',updates}],'调整受约束物件')
      } else if (!stored.timeline.markers.length && !activeWork) {
        const updates = [...change.objects.values()].map((o) => ({
          object_id: o.id,
          ...(ids.has(o.id) ? { transform: o.transform, bone_links: o.bone_links } : {}),
          ...(o.pose ? { pose: o.pose } : {}),
        }))
        edit([{ op: 'update_objects', updates }], '调整持握')
      } else {
        const base = evaluateChannelsAt(stored, u.frame)
        undo.clearRedo()
        clearDraftRedo()
        work.record(framePatch(u.frame, base, next), undo.allocateOrder(), Symbol('跨视口手调'))
        notify(change.warning ?? '已调整本镜 · 可在摄影师模式更新或另存')
      }
    } catch (e) {
      if (!preview) notify((e as Error).message, 'warning')
    }
    return true
  }
  function takeInput(cam?: string, frame=ui.getState().frame): PhotoTake {
    const camera = cam ?? ui.getState().cameraView ?? (active?.camera ? active.id : undefined)
    if (camera) return {frame, camera_object_id:camera}
    const pose = handle.current?.viewPose()
    const lens = handle.current?.captureViewLock()
    if(!pose || !lens) throw Error('请等待视口就绪')
    return {frame, view_camera:fromViewport(pose, lens)}
  }
  const album = useAlbum(target,{
    session,undo,workspace,stage:workspace.stage,thumbnail:extension?.shotPreview,
    frame:u.frame,camera:u.cameraView,fromView:!shooting && !u.cameraView && !active?.camera,
    compose:()=>takeInput(), saved:()=>whenSaved(session,savedWaitMs),
    check:()=>{
      const st=ui.getState()
      if(st.preview || st.modal || st.boxing || st.playing || st.code || mergeModal || modelImport || !!gripPreview || exportRun.busy)
        return '请先结束当前操作或预览'
      if (st.mutedChannels.size || pendingDrafts.length || committingDrafts) return '请先处理未记录的动画或静音通道'
      if(Object.values(baking.status).some(x=>x.state==='baking'||x.state==='uploading'))return '请等待模型保存完成'
      if(session.state.conflicts.length)return '请先处理保存冲突'
    },
    flushView:()=>view.saver.flush(),
    reveal:()=>ui.setState({bottomOpen:true,bottomTab:'shots'}),
    drafts:!!pendingDrafts.length,record:()=>void commitAllDrafts(),discard:discardAllLocalDrafts,
    cancelExport:exportRun.busy ? ()=>exportAbort.current?.abort() : undefined,
    exportShots:canvasID && sceneNodeID ? (shots,pass)=>{
      if(exportAbort.current || session.hasUnsaved() || album.port.check()) {
        album.announce({message:'请先完成当前操作并等待保存',error:true})
        return
      }
      const account=currentAccount()
      if(!account)return
      const ctrl=new AbortController()
      exportAbort.current=ctrl
      setExportRun({busy:true,progress:null,error:'',completed:null})
      void exportAlbum({documentID,canvasID,nodeID:sceneNodeID,shots,pass},{
        loadModels:doc=>loadModels(doc.scene,doc.models),
        open:(doc,look)=>openShooter(doc.scene,doc.models,look),
        upload:(file,declared,signal,onProgress)=>uploadGenerated(file,declared,{kind:'staged',scene_export:{canvas_id:canvasID,scene_node_id:sceneNodeID}},signal,undefined,onProgress),
        discard:discardUpload,
        send:(op,time,payload)=>exportScene(account,documentID,op,time,payload),
        wait:ms=>new Promise(resolve=>window.setTimeout(resolve,ms)),
      },ctrl.signal,message=>album.announce({message})).then(
        out=>album.announce({message:'已导出 '+out.nodes.length+' 张到画布'}),
        err=>album.announce(ctrl.signal.aborted?{message:'已取消导出'}:{message:errorMessage(err),error:true}),
      ).finally(()=>{
        exportAbort.current=null
        setExportRun({busy:false,progress:null,error:'',completed:null})
      })
    }:undefined,
    favorite:ShotAction ? (shot)=>{
      setShooting(false)
      setCollecting({documentID, revision:shot.revision, markerID:shot.id, name:shot.title,
        shot:{shot_id:shot.id,generation:shot.generation,revision:shot.revision}})
    }:undefined,
  })
  const requestedShot=useRef('')
  const openedDeepLink=useRef('')
  useLayoutEffect(()=>{
    if(!independent||!initialMarkerID||openedDeepLink.current===initialMarkerID||s.base?.shot_id!==initialMarkerID)return
    openedDeepLink.current=initialMarkerID
    setShooting(!!Photography)
  },[independent,initialMarkerID,s.base?.shot_id,Photography])
  useEffect(()=>{
    if (!independent || !initialMarkerID?.startsWith('cshot_') || !album.ready || !s.base || requestedShot.current===initialMarkerID) return
    requestedShot.current=initialMarkerID
    const targetShot=album.items.find(item=>item.id===initialMarkerID)
    if(targetShot) void album.open(targetShot)
    else setShooting(false)
    if(!targetShot) album.announce({error:true,message:'分镜已归档或找不到，请从目录重新选择'})

  },[independent,initialMarkerID,album,s.base])
  function takePhoto(cam?:string,frame?:number){
    if(studioCommands && !cam)return commandView.current?.shot(false)
    try{void album.capture(takeInput(cam,frame))}
    catch(e){album.announce({message:(e as Error).message,error:true})}
  }
  const openContext = (id:string|undefined, at:{x:number;y:number}, hits:string[], pose=false) => {
    // Studio floors may be unlocked for material editing. Right-click treats
    // them like the floor grid in both workspaces. Outliner edits stay available.
    if (!pose && id && byID.get(id)?.primitive?.builtin===groundBuiltin) id=undefined
    hits=hits.filter(hit=>byID.get(hit)?.primitive?.builtin!==groundBuiltin)
    if (id && !pose) ui.setState({selection:contextSelection(ui.getState().selection,id)})
    ui.setState({popup:{kind:'menu',menu:pose?'pose':id?'object':'add',...at,targetID:id,hits}})
  }
  const objectRows = (p:Extract<Popup,{kind:'menu'}>): CommandRow[] => {
    const id=p.targetID??active?.id
    const view=studioCommands ? commandView.current : null
    const extras=commands(view?.extras(id)??[])
    const frame={label:'聚焦所选',shortcut:shortcutFor('frame-selected',mac),run:()=>view?view.frame():run('frame-selected')}
    if(p.menu==='add')return [
      {label:'添加物件',shortcut:shortcutFor('add-menu',mac),run:()=>openMenu('add',p.x,p.y)},
      ...(independent?[{label:album.takeLabel,run:()=>takePhoto()}]:[]),
      frame,{label:'显示全部',shortcut:'Home',run:()=>view?view.home():run('frame-all')},
      {label:'全部显示',shortcut:shortcutFor('reveal',mac),run:()=>run('reveal')},
    ]
    if(p.menu==='pose')return [...extras,frame]
    const more=(p.hits??[]).filter(v=>v!==id&&byID.has(v)).map(v=>({
      label:byID.get(v)?.name||'未命名物件',run:()=>select([v])}))
    const groups=objectGroups(p,id)
    const row=(label:string,children:ReturnType<typeof commands>)=>children.length?[{label,children}]:[]
    const move=(a:'grab'|'rotate'|'scale',label:string)=>({label,shortcut:shortcutFor(a,mac),run:()=>view?view.transform(a):run(a)})
    return [
      ...extras,
      ...(independent && id && byID.get(id)?.camera ? [{label:'使用此机位拍摄分镜',run:()=>takePhoto(id)}] : []),
      ...row('选择其他物件',more),
      ...commands(groups.main),
      frame,
      ...row('变换',[move('grab','移动'),move('rotate','旋转'),move('scale','缩放'),...commands(groups.reset)]),
      ...row('可见性 · '+(scope==='shot'?'当前分镜':scope==='interval'?'区间':'整个场景'),commands(groups.visibility)),
      ...row('层级与绑定',commands(groups.hierarchy)),
      ...(!view?commands(groups.keys):[]),
      ...row('模型与资产',commands(groups.models).filter(item=>!item.disabled)),
    ]
  }
  const focusCommands = () => studioCommands ? commandView.current?.focus() : root.current?.focus()
  const closeCommands = () => { ui.setState({popup:null}); focusCommands() }
  const codeDrawer = u.code && !u.history && (
              <CodePanel
                key={u.code.opened}
                hidden={!studioCommands && workspaceLayout.drawerAutoHidden}
                title={u.code.kind === 'new' ? '新建代码模型' : `「${byID.get(u.code.id)?.name || '代码模型'}」的代码`}
                isNew={u.code.kind === 'new'}
                loadCode={() => {
                  const target = ui.getState().code
                  if (!target || target.kind === 'new') return Promise.resolve(defaultModuleCode)
                  const rev = byID.get(target.id)?.model?.content_revision_id
                  return rev ? modelCache.generator(rev).then((g) => g.code) : Promise.reject(new Error('这个物件不是代码模型'))
                }}
                status={baking.status[u.code.kind === 'new' ? 'new' : u.code.id]}
                readOnly={readOnly}
                onGenerate={(code) => void generate(code)}
                onClose={() => {ui.setState({ code: null });focusCommands()}}
              />
            )
  const modelActions = <>
      <input
        ref={modelInput}
        type="file"
        accept=".glb,.vrm"
        hidden
        aria-label="选择模型文件"
        onChange={(e) => {
          const file = e.currentTarget.files?.[0]
          e.currentTarget.value = ''
          if (file) setModelImport({ file, place: importPlace.current })
        }}
      />
      {pickPreset && PresetPicker && (
        <PresetPicker
          close={() => setPickPreset(false)}
          add={async (model) => {
            if (readOnly) throw new Error('场景当前只读')
            const actor = objects.find((o) => o.model?.builtin?.startsWith('body_') && !o.parent_id)
            const [x, y, z] = actor?.transform.position ?? commandSurface()?.groundPoint() ?? [0, 0, 0]
            const out = await modelEdits.create({ ...model, position: [x + (actor ? 0.48 : 0), y, z] })
            if (!out.ok) throw new Error(out.superseded ? '道具生成被中断' : out.message)
            const op = out.intent.ops.find((item) => item.op === 'add_objects')
            if (op?.op === 'add_objects' && op.objects[0]) select([op.objects[0].id])
            setPickPreset(false)
            notify('道具已放入场景。按分镜调整位置，再到姿态模式对齐手部。')
          }}
        />
      )}
  </>
  const commandPanels = u.popup && <div data-scene-commands="" style={{display:'contents'}} onKeyDown={e=>{
    if(e.key==='Escape' && !e.nativeEvent.isComposing) { e.preventDefault();e.stopPropagation();closeCommands() }
  }}>
      {u.popup?.kind === 'menu' && (extension?.sceneCommands &&
        (u.popup.menu==='object'||(u.popup.hits && (u.popup.menu==='add'||(studioCommands && u.popup.menu==='pose')))) ?
        <CommandMenu x={u.popup.x} y={u.popup.y}
          title={u.popup.menu==='add'?'场景':u.popup.menu==='pose'?'人物摆姿':(active?.name||'物件')+(selected.length>1?' · 已选 '+selected.length:'')}
          rows={objectRows(u.popup)} close={closeCommands}/> :
        extension?.sceneCommands && u.popup.menu==='add' ?
        <CommandMenu key="create" x={u.popup.x} y={u.popup.y} title="添加到场景" variant="add" rows={addRows(u.popup)} close={closeCommands}/> :
        <ContextMenu
          x={u.popup.x}
          y={u.popup.y}
          items={u.popup.menu === 'object' ? contextItems(u.popup.targetID ?? active?.id ?? null, u.popup) : menuItems(u.popup.menu, u.popup)}
          onClose={() => {
            ui.setState({ popup: null })
            focusCommands()
          }}
        />
      )}
      {u.popup?.kind === 'key' && (
        <ContextMenu
          x={u.popup.x}
          y={u.popup.y}
          items={(() => {
            const p = u.popup
            const track = p.id === SCENE_TARGET ? stored?.animation?.[p.path] : byID.get(p.id)?.animation?.[p.path]
            const hasUnkeyedDraft = u.unkeyed[p.id]?.[p.path] !== undefined
            return [
              { label: '插入关键帧', shortcut: shortcutFor('insert-keyframe', mac), disabled: readOnly, run: () => insertKeysOn([p.id], [p.path]) },
              ...(hasUnkeyedDraft ? [{
                label: '放弃未记录修改',
                disabled: readOnly || committingDrafts,
                run: () => discardSingleLocalDraft(p.id, p.path),
              }] : []),
              { label: '删除本帧关键帧', disabled: readOnly || !track?.keys.some((key) => key.frame === u.frame), run: () => {
                const sc = storedScene()
                if (sc) deleteKey(sc, p.id, p.path, ui.getState().frame)
              } },
              { label: '清除动画', disabled: readOnly || !track, run: () => clearAnimation(p.id, p.path) },
            ]
          })()}
          onClose={() => {
            ui.setState({ popup: null })
            focusCommands()
          }}
        />
      )}
      {u.popup?.kind === 'delete' && (
        <ContextMenu
          x={u.popup.x}
          y={u.popup.y}
          items={[{ label: `删除 ${u.popup.ids.length} 个物件`, run: () => u.popup?.kind === 'delete' && remove(u.popup.ids) }]}
          onClose={() => {
            ui.setState({ popup: null })
            focusCommands()
          }}
        />
      )}
      {u.popup?.kind === 'rename' && (
        <RenamePopup
          x={u.popup.x}
          y={u.popup.y}
          name={byID.get(u.popup.id)?.name ?? ''}
          onDone={(name) => {
            const p = ui.getState().popup
            ui.setState({ popup: null })
            focusCommands()
            if (name !== null && p?.kind === 'rename') edit([{ op: 'update_objects', updates: [{ object_id: p.id, name }] }], '重命名')
          }}
        />
      )}
  </div>
  const timelinePanel = s.view && (<TimelinePanel key={journal}
                          scene={s.view.scene}
                          cameras={objects.filter((o) => o.kind === 'camera')}
                          selectedObjectIDs={selected}
                          propertiesTab={u.propertiesTab}
                          frame={u.frame}
                          activeMarkerID={currentMarkerID}
                          playing={u.playing}
                          loop={u.loop}
                          followShotCamera={u.followShotCamera}
                          dopeMode={u.dopeMode}
                          scope={independent?undefined:scope} changeScope={setScope}
                          photograph={independent?{label:album.takeLabel,frame:s.base?.shot_frame?.frame, take:(f)=>takePhoto(shooting ? studio?.camera_id : undefined,f),convert:m=>void album.convert(m.id)}:undefined}
                          autoKey={u.autoKey}
                          readOnly={readOnly}
                          unkeyed={u.unkeyed}
                          stashedDrafts={u.stashedDrafts}
                          pendingDrafts={pendingDrafts}
                          mutedChannels={u.mutedChannels}
                          highlightedObjects={recentlyChangedObjects}
                          highlightedUnits={recentUnits}
                          focusTarget={u.dopeFocus}
                          mac={mac}
                          onFrame={goToFrame}
                          onShot={goToShot}
                          collect={ShotAction && !s.base?.shot_id && !u.preview ? {
                            blocked: readOnly || u.modal ? '当前无法收藏' : playing ? '请先暂停播放'
                              : s.queue.length || committingDrafts ? '正在保存场景，请稍后再试' : undefined,
                            open: (marker) => {
                              // Freeze the clicked marker and revision. Never scrub or use the playhead camera.
                              if (!s.base || !stored) return
                              setCollecting({ documentID, revision: s.base.revision, markerID: marker.id,
                                name: shotTitle(stored.timeline.markers, marker.id) })
                            },
                          } : undefined}
                          onInsertKey={insertContextKeys}
                          insertKeyReason={insertKeyReasonFor(u, stored)}
                          savingDrafts={committingDrafts}
                          onCommitCurrentFrame={u.preview || committingDrafts ? undefined : () => void commitCurrentFrameDrafts()}
                          onDiscardCurrentFrame={u.preview || committingDrafts ? undefined : discardFrameDrafts}
                          onJumpDraftFrame={u.preview ? undefined : jumpDraftFrame}
                          onCommitAllDrafts={u.preview || committingDrafts ? undefined : () => void commitAllDrafts()}
                          onDiscardAllDrafts={u.preview || committingDrafts ? undefined : discardAllLocalDrafts}
                          onTogglePlay={activatePlaybackButton}
                          onStopPlay={stopPlayback}
                          onLoopChange={(loop) => ui.setState({ loop })}
                          onFollowShotCameraChange={(followShotCamera) => ui.setState({ followShotCamera })}
                          onDopeModeChange={(dopeMode) => ui.setState({ dopeMode })}
                          onRangeChange={setTimelineRange}
                          onToggleMute={toggleMuteChannel}
                          onClearChannel={clearAnimation}
                          onKeyOps={(ops, label, notice) => {
                            unmuteEditedChannels(animationPaths(ops))
                            writeKeys(ops, label)
                            if (notice) notify(notice)
                          }}
                          onNotify={notify}
                          onGlobalEscape={() => run(ui.getState().modal ? 'cancel' : 'escape')}
                          onAdd={newShot}
                          onRemove={deleteShot}
                          onMove={moveShotTo}
                          onRename={(id, name) => changeShot(id, { name }, '重命名分镜')}
                          onBind={bindShot}
                          onAutoKey={(on) => {
                            writeAutoKey(on)
                            ui.setState({ autoKey: on })
                          }}
                        />)
  const sceneHeading = s.base?.shot_id ? opened?.sceneTitle : s.view?.title ?? s.base?.title
  const photoBlocked = readOnly || !!u.modal || committingDrafts || s.status !== 'saved' || !!s.conflicts.length ||
    !!Object.keys(u.unkeyed).length || !!u.mutedChannels.size
  return (
    <ViewSession key={documentID}>
    <section
      ref={root}
      tabIndex={-1}
      className="cc-scene-editor"
      inert={shooting && shared}
      data-mode={modeOf(u)}
      style={{ '--scene-agent-width': `${workspaceLayout.agentWidth}px` } as CSSProperties}
      aria-label="3D 场景编辑"
      onKeyDown={onKeyDown}
      onKeyUp={onKeyUp}
      onBlur={onBlur}
      onPointerDownCapture={onPointerDown}
      onPointerMove={(e) => {
        pointer.current = { x: e.clientX, y: e.clientY }
      }}
    >
      <header className="cc-scene-topbar">
        {Photography && (
          <WorkspaceModes photo={false} blocked={photoBlocked} change={() => {
            stopPlayback()
            if (activeWork && activeWork.frame !== u.frame) goToFrame(activeWork.frame)
            if (extension?.shareViewport) {
              const sight = handle.current?.captureViewLock()
              workspace.device = u.device
              workspace.guessed = u.guessed
              workspace.tool = u.tool
              workspace.selection = u.selection
              workspace.posing = !!u.poseMode
              workspace.bone = u.poseMode ? poseSelected.at(-1) : undefined
              if (u.poseMode) workspace.actor = u.poseMode.objectID
              if (sight && !sight.cameraView && shownObjects.some((o) => o.primitive?.builtin !== 'ground@1')) {
                workspace.camera = {
                  position: [...sight.position],
                  target: [...sight.target],
                  ortho: sight.ortho,
                  zoom: sight.zoom / sight.viewHeight,
                }
              }
            }
            if (extension?.sceneCommands) ui.setState({popup:null,poseMode:null,faceEdit:null})
            setShooting(true)
          }} />
        )}
        {independent && <ShotTarget album={album} take={()=>takePhoto()} blocked={!!u.modal||!!u.preview||!!u.playing} />}
        <div className="cc-scene-topbar-title">
          <button type="button" className="btn is-ghost" aria-label={returnLabel ?? '还原节点'} title={returnLabel ?? '还原节点'} onClick={close}>
            <Minimize2 size={15} /> <span>{returnLabel ?? '还原节点'}</span>
          </button>
          <span className="cc-scene-sep" aria-hidden="true" />
          <Box size={16} className="cc-scene-title-icon" />
          <h2 title={sceneHeading}>{sceneHeading ?? '3D 场景'}</h2>
          <SceneSavePill status={s.status} />
          {hostHolding && <span className="cc-scene-host-pill" role="status" title={hostHolding}>{hostHolding}</span>}
        </div>
        <div className="cc-scene-topbar-actions">
          <button type="button" className="btn is-ghost is-icon" aria-label="精调浮条" aria-pressed={u.npanelOpen} disabled={!!u.modal}
            title={`精调浮条 · ${shortcutFor('toggle-npanel', mac)}`} onClick={() => run('toggle-npanel')}>
            <SlidersHorizontal size={16} />
          </button>
          <button type="button" className="btn is-ghost is-icon" aria-label="切换侧栏" aria-pressed={workspaceLayout.leftWidth > 0} title="切换侧栏" onClick={toggleSidebar}>
            <PanelLeft size={16} />
          </button>
          <button type="button" className="btn is-ghost is-icon" aria-label="切换底部工作区" aria-pressed={u.bottomOpen} title="切换底部工作区" onClick={toggleBottom}>
            <PanelBottom size={16} />
          </button>
          <span className="cc-scene-sep" aria-hidden="true" />
          <button type="button" className="btn is-ghost is-icon" aria-label="撤销" title={`仅撤销你的修改 · ${shortcutFor('undo', mac)}`} disabled={readOnly || !canUndo} onClick={performUndo}>
            <Undo2 size={16} />
          </button>
          <button type="button" className="btn is-ghost is-icon" aria-label="重做" title={`仅重做你的修改 · ${shortcutFor('redo', mac)}`} disabled={readOnly || !canRedo} onClick={performRedo}>
            <Redo2 size={16} />
          </button>
          <span className="cc-scene-sep" aria-hidden="true" />
          <button type="button" className="btn is-ghost" aria-label="历史" aria-pressed={u.history && !workspaceLayout.drawerAutoHidden} title="历史版本" onClick={toggleHistory}>
            <History size={16} /> <span>历史</span>
          </button>
          <button type="button" className="btn is-ghost" aria-label="视口截图" disabled={!shown || !renderable || !!u.modal} title="截取当前视口，可下载或导出到画布" onClick={() => setScreenshotOpen(true)}>
            <Camera size={16} /> <span>视口截图</span>
          </button>
          {canvasID && sceneNodeID && (
            <button type="button" className="btn btn-primary" aria-label="导出" disabled={readOnly} title="导出分镜到画布" onClick={() => openExport()}>
              <ImageDown size={16} /> <span>导出</span>
            </button>
          )}
          <span className="cc-scene-sep" aria-hidden="true" />
          <button type="button" className="btn is-ghost is-icon" aria-label="快捷键速查" title={`快捷键速查 · ${shortcutFor('shortcuts', mac)}`} onClick={() => ui.setState({ sheet: !u.sheet })}>
            <CircleHelp size={16} />
          </button>
          {onToggleAgent && (
            <button type="button" className="btn cc-scene-agent-btn" aria-label="助手" aria-pressed={!!agentOpen && !workspaceLayout.agentParked} data-state={agentState} title="创作助手" onClick={toggleAgent}>
              <span aria-hidden="true">✦</span> 助手
            </button>
          )}
        </div>
      </header>
      <div ref={body} className="cc-scene-body">
        {renderable === false ? (
          <p role="alert" className="cc-scene-message">
            当前浏览器无法显示 3D 场景，请使用最新版 Chrome、Edge 或 Safari
          </p>
        ) : s.missing ? (
          <div role="alert" className="cc-scene-message">
            <p>场景已不存在，未保存的修改已丢失</p>
            <button className="btn" onClick={onClose}>
              回到画布
            </button>
          </div>
        ) : !s.base || !shown || renderable === null ? (
          <div role={s.readError ? 'alert' : 'status'} className="cc-scene-message">
            <p>{s.readError || '正在读取场景…'}</p>
            {s.readError && (
              <button className="btn" onClick={() => void session.start()}>
                重新读取
              </button>
            )}
          </div>
        ) : (
          <>
            {workspaceLayout.tpanelWidth > 0 && <Toolbar {...toolbar} compact={workspaceLayout.tier !== 'wide'} />}
            {workspaceLayout.leftWidth > 0 && (
              <aside className="cc-scene-sidebar" aria-label="侧栏" style={{ width: workspaceLayout.leftWidth }}>
                <div className="cc-scene-outliner-pane" style={{ flexBasis: `${panelSizes.outlinerRatio * 100}%` }}>
                  <WorkspacePanel covered={unified && shooting}><Outliner
                    objects={shown.objects}
                    relations={relations}
                    openRelations={openRelations}
                    selection={u.selection}
                    highlighted={u.preview ? noObjects : recentlyChangedObjects}
                    baking={u.preview ? noObjects : bakingIDs}
                    focusObject={u.outlinerFocus}
                    keyStatus={outlinerKeyStatus}
                    readOnly={readOnly}
                    onSelect={(id, mods, order) => {
                      if (!ui.getState().preview?.compare) ui.setState({ selection: listClick(u.selection, id, order, mods) })
                    }}
                    onToggle={(id, field, value) => edit([{ op: 'update_objects', updates: [{ object_id: id, [field]: value }] }], `${value ? (field === 'visible' ? '显示' : '锁定') : field === 'visible' ? '隐藏' : '解锁'}「${byID.get(id)?.name || '物件'}」`)}
                    onDrop={(moving, target, place) => drop(moving, target, place)}
                    onRename={(id, name) => edit([{ op: 'update_objects', updates: [{ object_id: id, name }] }], '重命名')}
                    onQuickAdd={(x, y) => openMenu('add', x, y)}
                    onContextMenu={(id, x, y) => {
                      if (!u.preview?.compare && !u.selection.selected.includes(id)) ui.setState({ selection: click(emptySelection, id, false) })
                      openMenu(readOnly ? 'view' : 'object', x, y, id)
                    }}
                  /></WorkspacePanel>
                </div>
                <SplitHandle
                  orientation="horizontal"
                  ariaLabel="调整大纲高度"
                  value={panelSizes.outlinerRatio * bodyHeight}
                  min={OUTLINER_RATIO_MIN * bodyHeight}
                  max={OUTLINER_RATIO_MAX * bodyHeight}
                  onChange={(height) => resizePanel('outlinerRatio', height / bodyHeight)}
                  onCommit={(height) => savePanel('outlinerRatio', height / bodyHeight)}
                />
                <div className="cc-scene-props-shell">
                  <div className="cc-scene-prop-rail" role="tablist" aria-label="属性" aria-orientation="vertical">
                    {propertyOrder.map((tab) => {
                      if(tab === 'constraints' && !extension?.tracking) return null
                      const { label, icon } = propertiesTabs[tab]
                      const Icon = tab === 'data' && shownActive ? dataIcons[shownActive.kind] ?? icon : icon
                      const reason = isSceneTab(tab) ? undefined : tabAvail[tab].reason
                      const highlighted = !u.preview && recentUnits.has(tab)
                      return (
                        <Fragment key={tab}>
                          {tab === 'object' && <div className="cc-scene-prop-sep" aria-hidden="true" />}
                          <button
                            type="button"
                            role="tab"
                            data-tab={tab}
                            aria-label={label}
                            aria-selected={u.propertiesTab === tab}
                            data-disabled={!!reason || undefined}
                            data-agent-highlighted={highlighted || undefined}
                            title={reason ? `${label} · ${reason}` : highlighted ? `${label} · 助手刚刚修改` : label}
                            aria-description={highlighted ? '助手刚刚修改' : undefined}
                            onClick={() => ui.setState(isSceneTab(tab) ? { propertiesTab: tab, sceneTab: tab } : { propertiesTab: tab })}
                          >
                            <Icon size={16} />
                          </button>
                        </Fragment>
                      )
                    })}
                  </div>
                  <div className="cc-scene-props-content">
                    <h3 className="cc-scene-props-title" aria-label={propertiesTabs[u.propertiesTab].label}>
                      <ActiveTabIcon size={13} aria-hidden="true" />
                      <span>{propertiesTabs[u.propertiesTab].label}</span>
                      <small className="cc-scene-props-sub" title={propsSub}>{propsSub}</small>
                    </h3>
                    {u.propertiesTab === 'render' && (
                      <RenderPanel
                        render={shown.render}
                        backend={u.backend}
                        trace={u.trace}
                        warming={u.probesWarming}
                        shadowFallbackNote={u.shadowFallbackNote}
                        finalGatherFallbackNote={u.finalGatherFallbackNote}
                        sharedTraceFallbackNote={u.sharedTraceFallbackNote}
                        readOnly={readOnly}
                        display={display}
                        physical={shown.environment.sky.kind === 'physical'}
                        keys={sceneKeys}
                        onRender={(render, text, merge) => edit([{ op: 'set_render', render }], text, merge ? { merge } : undefined)}
                      />
                    )}
                    {u.propertiesTab === 'output' && (
                      <OutputPanel
                        render={shown.render}
                        markers={stored?.timeline.markers ?? []}
                        cameras={shown.objects.filter((o) => o.kind === 'camera')}
                        frame={u.frame}
                        activeMarkerID={currentMarkerID}
                        readOnly={readOnly}
                        previewing={!!u.preview}
                        canExport={!!(canvasID && sceneNodeID)}
                        picked={outputPicked}
                        onPickedChange={setOutputPicked}
                        onRender={(render, text, merge) => edit([{ op: 'set_render', render }], text, merge ? { merge } : undefined)}
                        onSelectShot={goToShot}
                        onBindShot={bindShot}
                        onOpenExport={openExport}
                      />
                    )}
                    {u.propertiesTab === 'environment' && (
                      <EnvironmentPanel
                        hdris={s.base?.hdris}
                        environment={shown.environment}
                        readOnly={readOnly}
                        display={display}
                        keys={sceneKeys}
                        inspection={inspection}
                        onInspect={setInspection}
                        onPlace={(peak) => {
                          const light = panoramaLight(objects, shown.environment, commandSurface()?.centrePoint() ?? [0, 0, 0], peak, hdriGain(shown.environment.sky))
                          if (edit([{ op: 'add_objects', objects: [light] }], '按全景放置平行光')) {
                            select([light.id])
                            if (!light.light?.cast_shadow) notify('阴影贴图配额已满，已添加不投影的平行光')
                          }
                        }}
                        onEnvironment={(environment, text, merge) => edit([{ op: 'set_environment', environment }], text, merge ? { merge } : undefined)}
                      />
                    )}
                    {u.propertiesTab === 'constraints' && (trackEditor ?
                      <TrackingPanel key={trackEditor.owner.id} edit={trackEditor}/> :
                      <div className="cc-scene-props is-empty">请选择要添加跟踪的物件</div>)}
                    {(u.propertiesTab === 'object' || u.propertiesTab === 'data') && (
                      <Properties
                        section={u.propertiesTab}
                        relations={u.propertiesTab === 'object' ? <>
                          {trackEditor && <button type="button" className="btn ct-jump" onClick={()=>ui.setState({propertiesTab:'constraints'})}>
                            <LocateFixed size={14}/>物体约束<small>{hasTracking(trackEditor.owner)?trackEditor.owner.tracking?.disabled?'已暂停':'跟踪中':'添加'}</small>
                          </button>}
                          {relationPanel}</> : null}
                        object={shownActive}
                        count={selected.length}
                        readOnly={readOnly}
                        model={shownModel ? models[shownModel] : undefined}
                        modelFailed={!!shownModel && !!failedModels[shownModel]}
                        onUpdate={(update: ObjectUpdate, text, merge) => {
                          if (trackEditor && hasTracking(trackEditor.owner) && update.transform) {
                            setTracked(editTransform(trackEditor.owner,update.transform),merge)
                            return
                          }
                          const cleared = clearingFaces(update, byID.get(update.object_id))
                          if (edit([{ op: 'update_objects', updates: [cleared ?? update] }], text, merge ? { merge } : undefined) && cleared) notify('参数改变了面的划分，这个基础体的面分配已清空，撤销可以找回')
                        }}
                        objects={shown.objects}
                        physical={shown.environment.sky.kind === 'physical'}
                        focusDistance={shownActive?.kind === 'camera' ? focusOf(shown, shownActive.id) : undefined}
                        picking={!!u.pickFocus && u.pickFocus === shownActive?.id}
                        onPickFocus={() => {
                          if (!shownActive) return
                          stopPlayback()
                          ui.setState({ pickFocus: u.pickFocus ? null : shownActive.id })
                        }}
                        keys={objectKeys}
                        save={onSaveModel ? { blocked: saveBlocked, run: saveModel } : undefined}
                        saveAssembly={onSaveModel ? { blocked: assemblyBlocked, run: () => saveAssembly() } : undefined}
                      >
                        {u.propertiesTab === 'data' && (
                          <>
                            {shownActive?.light && (
                              <LightFields
                                key={`light:${shownActive.id}`}
                                fixtures={extension?.studioFixtures}
                                object={{ ...shownActive, light: shownActive.light }}
                                objects={shown.objects}
                                readOnly={readOnly}
                                display={display}
                                shadow={selectShadowCasters(shown).get(shownActive.id)}
                                onLight={(light, text, merge) => edit([{ op: 'update_objects', updates: [{ object_id: shownActive.id, light }] }], text, merge ? { merge } : undefined)}
                              />
                            )}
                            {shownActive?.volume && (
                              <VolumeFields
                                key={`volume:${shownActive.id}`}
                                object={{ ...shownActive, volume: shownActive.volume }}
                                readOnly={readOnly}
                                display={display}
                                onVolume={(volume, text, merge) => edit([{ op: 'update_objects', updates: [{ object_id: shownActive.id, volume }] }], text, merge ? { merge } : undefined)}
                              />
                            )}
                            {shownActive?.kind === 'model_instance' && shownModel && isImported(models[shownModel]?.generator) && <ImportedModelInfo source={models[shownModel]?.import} />}
                            {shownActive?.kind === 'model_instance' && shownBuiltin && (
                              <BuiltinModelInfo key={shownActive.id} entry={shownBuiltin} readOnly={readOnly} onSwap={(to) => swapBuiltin(shownActive, to)} />
                            )}
                            {shownActive?.kind === 'model_instance' && modesFor(shownActive, modelOf(shownActive), lockedOf(shownActive.id)).includes('pose') && (
                              <button type="button" className="btn cc-scene-replace-model" disabled={readOnly} title="换成内置素体或资产库里的模型；新模型接不住的姿态会去掉，撤销可以找回" onClick={() => setReplacing(shownActive.id)}>
                                替换模型…
                              </button>
                            )}
                            {shownActive?.kind === 'model_instance' && shownModel && builtinOf(shownModel) === null && !isStaticModel(models[shownModel]?.generator) && (
                              <ModelParams
                                key={shownActive.id}
                                generator={codeGenerator(models[shownModel]?.generator)}
                                sharedWith={u.preview ? 0 : sharingInstances(objects, shownActive.id).length}
                                readOnly={readOnly}
                                onCommit={(params, all) => retune(shownActive, params, all)}
                                onEditCode={() => openCode({ kind: 'object', id: shownActive.id })}
                              />
                            )}
                          </>
                        )}
                      </Properties>
                    )}
                    {u.propertiesTab === 'pose' && (
                      poseFields ? (
                        <PosePanel
                          fields={poseFields}
                          inPoseMode={u.poseMode?.objectID === poseFields.shown.id}
                          canEnterPose={tabAvail.pose.enabled}
                          selected={poseSelected}
                          actions={poseActions}
                          pasteReason={pasteReason}
                          humanoid={poseRig && !!poseRig.prepared}
                          onEnterPose={() => switchMode('pose')}
                          onSavePose={openPoseSave}
                          savePoseReason={poseSaveReason}
                          hasPendingPoseKeys={pendingPosePaths(poseFields.shown.id, u).length > 0}
                          onReplace={() => setReplacing(poseFields.shown.id)}
                          onActivate={(bone) => selectBones((selection) => [...selection.filter((key) => key !== bone), bone])}
                        />
                      ) : <div className="cc-scene-props is-empty">{tabAvail.pose.reason}</div>
                    )}
                    {u.propertiesTab === 'pose' && !!poseSelected.length && relationPanel}
                    {u.propertiesTab === 'material' && (
                      shownActive && tabAvail.material.enabled ? (
                        <div className="cc-scene-props">
                          <MaterialSlots
                            key={`slots:${shownActive.id}`}
                            object={shownActive}
                            model={shownModel ? models[shownModel] : undefined}
                            objects={shown.objects}
                            selected={selected}
                            models={models}
                            images={s.base?.images}
                            canvasID={canvasID}
                            readOnly={readOnly}
                            display={display}
                            storage={storage()}
                            onUpdates={(updates, text, merge) => edit([{ op: 'update_objects', updates }], text, merge ? { merge } : undefined)}
                            faces={
                              u.faceEdit?.objectID === shownActive.id && faceMeshes?.state === 'ready' && !u.preview
                                ? {
                                    selected: selectedCount(u.faceEdit.selected),
                                    added: u.faceEdit.added,
                                    assign: (slot) => requestFaceAssignment(slot, 'material'),
                                    confirmation: facePrompt?.source === 'material'
                                      ? { slot: facePrompt.slot, card: faceConfirmation } : undefined,
                                    select: (slot) => selectSlot(slot, true),
                                    deselect: (slot) => selectSlot(slot, false),
                                    add: addSlot,
                                    addDisabled: !canAddSlot,
                                    addReason: addSlotReason,
                                  }
                                : undefined
                            }
                            library={{
                              dragging: draggedMaterial,
                              save: onSaveModel ? { blocked: (slot) => materialBlocked(shownActive.id, slot), run: (slot) => saveMaterial(shownActive.id, slot) } : undefined,
                            }}
                          />
                        </div>
                      ) : <div className="cc-scene-props is-empty">{tabAvail.material.reason}</div>
                    )}
                  </div>
                </div>
                {workspaceLayout.tier !== 'narrow' && (
                  <SplitHandle
                    className="cc-scene-left-split"
                    orientation="vertical"
                    ariaLabel="调整侧栏宽度"
                    value={panelSizes.leftWidth}
                    min={LEFT_WIDTH_MIN}
                    max={LEFT_WIDTH_MAX}
                    onChange={(width) => resizePanel('leftWidth', width)}
                    onCommit={(width) => savePanel('leftWidth', width)}
                  />
                )}
              </aside>
            )}
            <div className="cc-scene-main">
              <div className="cc-scene-vp-header">
                <DarkroomSelect
                  size="sm"
                  className="cc-scene-modeselect"
                  ariaLabel="模式"
                  title={`模式 · ${shortcutFor('mode-wheel', mac)}`}
                  value={modeOf(u)}
                  options={modesHere().map((mode) => ({ value: mode, label: modeLabels[mode] }))}
                  onChange={switchMode}
                />
                <MenuBar
                  mode={modeOf(u)}
                  compact={workspaceLayout.compactHeader}
                  onOpen={openMenu}
                  disabled={(menu) => readOnly && menu !== 'view'}
                  toolbar={workspaceLayout.tpanelAutoCollapsed ? toolbar : undefined}
                />
                <div className="cc-scene-vp-actions">
                  {Viewfinder && (
                    <button type="button" className="btn is-icon" aria-label="分镜监看"
                      aria-pressed={monitorOpen} title={monitorOpen ? '收起分镜监看' : '显示分镜监看'}
                      onClick={() => toggleMonitor(!monitorOpen)}><Camera size={15} /></button>
                  )}
                  <button type="button" className="btn is-icon" aria-label="相机视图" aria-pressed={!!u.cameraView} title={`相机视图 · ${shortcutFor('camera-view', mac)}`} onClick={cameraView}>
                    <Video size={15} />
                  </button>
                  <button type="button" className="btn is-icon cc-scene-overlays" aria-label="显示叠加层" aria-pressed={u.showOverlays} title={u.showOverlays ? '隐藏叠加层' : '显示叠加层'} onClick={() => ui.setState((st) => ({ showOverlays: !st.showOverlays }))}>
                    <Layers size={15} />
                  </button>
                  {workspace.stage ? (
                    <ViewLooks ui={ui} compact={workspaceLayout.compactHeader} engine={shown?.render.engine ?? 'workbench'} />
                  ) : workspaceLayout.compactHeader ? (
                    <DarkroomSelect
                      size="sm"
                      className="cc-scene-display-select"
                      ariaLabel="显示模式"
                      title={`显示模式 · ${shortcutFor('display-menu', mac)}`}
                      value={display}
                      options={displayModes.map(({ mode, label }) => ({ value: mode, label }))}
                      onChange={(mode) => ui.setState({ display: mode })}
                    />
                  ) : (
                    <div className="cc-scene-shading" role="group" aria-label="显示模式">
                      {displayModes.map(({ mode, label }) => (
                        <button key={mode} type="button" className="btn" aria-pressed={display === mode} title={`${label} · ${shortcutFor('display-menu', mac)}`} onClick={() => ui.setState({ display: mode })}>
                          {label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
              {u.preview && !u.preview.compare && (
                <div className="cc-scene-banner" role="status">
                  正在预览第 {u.preview.revision} 版 · 只读
                  {independent && <HistoryShot key={u.preview.revision} album={album} revision={u.preview.revision} scene={u.preview.scene} leave={closePreview}/>}
                  <button className="btn" disabled={s.queue.length > 0 || target.locked} onClick={() => {
                    const preview = ui.getState().preview
                    if (preview && !preview.compare) setConfirmRestoreRevision(preview.revision)
                  }}>
                    恢复到此版本
                  </button>
                  <button className="btn" onClick={closePreview}>
                    退出预览
                  </button>
                </div>
              )}
              {s.trashed && (
                <div className="cc-scene-banner" role="status">
                  场景在回收站，请先在画布上恢复后再编辑
                </div>
              )}
              <div className="cc-scene-view-stage" ref={setPoseViewport}>
                {(u.preview?.compare || s.conflicts.length > 0) && (
                  <div className="cc-scene-view-notices">
                    {u.preview?.compare && (
                      <div className="cc-scene-banner is-compare">
                        <div role="status">
                          正在同机位对比改前画面（第 {u.preview.revision} 版 · 第 {u.frame} 帧 · 只读）
                          {u.preview.compare.viewLock.cameraMissingInBefore && <small>改前版本尚未创建此机位，已锁定当前视角</small>}
                        </div>
                        <button type="button" className="btn" onClick={closePreview}>切回改后画面</button>
                      </div>
                    )}
                    <ConflictPrompt groups={s.conflicts} trashed={s.trashed} preview={!!u.preview}
                      onReapply={(id) => {
                        if (ui.getState().preview) return
                        const group = session.state.conflicts.find((g) => g.id === id)
                        const skippedCoupled = !!group?.intents.some((intent) => intent.coupledID)
                        session.reapply(id)
                        if (skippedCoupled) notify('已跳过已回退的姿态套用，请从姿态架重新套用')
                      }}
                      onDiscard={(id) => session.discard(id)} />
                  </div>
                )}
                {!shooting && guideEditor && <TrackGuide key={guideEditor.owner.id} edit={guideEditor}
                  hidden={!u.showOverlays || !!u.cameraView || !!u.poseMode}/>}
                {monitorOpen && !shooting && Viewfinder && workspace.stage && s.base && !u.preview && (
                  <Viewfinder stage={workspace.stage} doc={s.base} marker={currentShot}
                    snapshot={inspectedView ?? gripPreview ?? shown}
                    moving={!!u.modal || u.playing || !!gripPreview}
                    close={() => toggleMonitor(false)} />
                )}
                <Viewport
                  stage={workspace.stage}
                  viewKey={journal}
                  suspended={shooting && extension?.pauseCoveredViewport}
                  capture={capture}
                  inspecting={inspection !== null}
                  hdris={s.base?.hdris}
                  scene={inspectedView ?? gripPreview ?? shown}
                  gripPivot={gripPivot}
                  onTransformPreview={gripPivot || trackingActive ? (results) => {
                    if (results) placement(results, true)
                    else showGripPreview(undefined)
                  } : undefined}
                  sourceScene={stored}
                  relations={relationLines ? relations : undefined}
                  models={models}
                  ghost={u.preview ? null : baking.ghost}
                  highlighted={u.preview ? noObjects : recentlyChangedObjects}
                  baking={u.preview ? noObjects : bakingIDs}
                  placeholders={u.preview ? undefined : placeholders}
                  readOnly={readOnly}
                  ui={ui}
                  mac={mac}
                  handle={handle}
                  sharedNavigation={extension?.shareViewport}
                  resume={resumeView}
                  camera={view.saved?.camera ?? null}
                  onCamera={(camera) => view.saver.camera(camera)}
                  onPick={(id, shift) => {
                    if (!ui.getState().preview?.compare && !pickFocus(id)) {
                      ui.setState({ selection: click(ui.getState().selection, id, shift) })
                    }
                  }}
                  onBox={(ids, mode) => {
                    if (!ui.getState().preview?.compare) ui.setState({ selection: boxSelect(ui.getState().selection, ids, mode) })
                  }}
                  onCommit={(results: LocalTransform[], text, held, mode) => {
                    showGripPreview(undefined)
                    if (
                      extension?.shareViewport &&
                      mode === 'rotate' &&
                      results.some((r) => {
                        const o = shownObjects.find((o) => o.id === r.id)
                        return o && !rigidParent(worldOf(shownObjects)(o.parent_id))
                      })
                    )
                      return notify('父级含非等比缩放，旋转会产生剪切。请先统一父级缩放。', 'warning')
                    if (!held && placement(results)) return
                    edit([transformOp(results)], text)
                    if (held) session.release(held)
                  }}
                  onCancelHeld={(held) => {
                    if (!extension?.sceneCommands || !session.cancel(held)) session.release(held)
                  }}
                  onContextMenu={(x, y, menu, objectID, hits) => {
                    if (extension?.sceneCommands && hits) return openContext(objectID,{x,y},hits)
                    if (objectID && !ui.getState().preview?.compare) {
                      const selection = ui.getState().selection
                      ui.setState({ selection: selection.selected.includes(objectID)
                        ? { ...selection, active: objectID } : click(emptySelection, objectID, false) })
                    }
                    openMenu(menu, x, y, objectID)
                  }}
                  onToolHint={notify}
                  onDragging={(dragging) => session.setDragging(dragging)}
                  libraryDrag={drag}
                  onDropModel={(placed) =>
                    libraryDrag
                      ? libraryDrag.kind === 'assembly'
                        ? void placeAssemblies([{ asset: libraryDrag, placed }])
                        : placeModel(libraryDrag, placed)
                      : builtinModelDrag && placeBuiltin(builtinModelDrag, placed)
                  }
                  materialDrag={!!draggedMaterial}
                  onDropMaterial={dropMaterial}
                  faceMeshes={faceMeshes?.state === 'ready' ? faceMeshes.meshes : null}
                  onFacePick={facePick}
                  onBonePick={(key, shift) => {
                    if (key === null && !shift && cancelPosePreviewRef.current?.()) return
                    selectBones((sel) => clickBone(sel, key, shift))
                  }}
                  onPoseCommit={(id, pose, text, ikEnd) => {
                    if (!applyPoseEdit(id, pose, text) || !ikEnd) return
                    // The bones this drag changed go along when the hand or foot is keyed (design「按 I 时带上 IK 链」).
                    const pm = ui.getState().poseMode
                    if (pm?.objectID === id) ui.setState({ poseMode: withIK(pm, ikEnd, Object.keys(pose)) })
                  }}
                  boneKeyState={boneKeyState}
                  onFaceBox={(caught, mode) => selectFaces((sel, meshes) => boxFaces(sel, caught, meshes, mode))}
                />
                {u.npanelOpen && <NPanel
                  showOverlays={u.showOverlays}
                  readOnly={readOnly}
                  panel={u.faceEdit ? {
                    kind: 'face', count: faceCount, slots: faceSlots, ready: faceReady, actions: faceActions,
                    add: addSlot, addDisabled: !canAddSlot, addReason: addSlotReason,
                    assign: (slot) => requestFaceAssignment(slot, 'npanel'),
                    confirmation: facePrompt?.source === 'npanel' ? faceConfirmation : undefined,
                  } : u.poseMode && poseFields ? {
                    kind: 'pose', fields: poseFields, bone: activeBone({ ...u.poseMode, selected: poseSelected }),
                    insert: () => { const bone = poseSelected.at(-1); if (bone) insertBoneKeys(bone) },
                    clear: () => { const bone = poseSelected.at(-1); if (bone) clearBones(true, bone) },
                  } : shownActive ? {
                    kind: 'object', properties: {
                      object: shownActive, count: selected.length, readOnly, keys: objectKeys,
                      onUpdate: (update, text, merge) => edit([{ op: 'update_objects', updates: [update] }], text, { merge }),
                    },
                  } : {
                    kind: 'empty', frame: u.frame,
                    camera: currentShot?.camera_object_id ? byID.get(currentShot.camera_object_id)?.name || '摄像机' : null,
                  }}
                  onClose={closeNPanel}
                />}
                {facePrompt?.source === 'menu' && <div className="cc-scene-view-assignment cc-surface">{faceConfirmation}</div>}
                {!u.modal && <FirstRunHint onShortcuts={() => ui.setState({ sheet: true })} />}
              </div>
              <div className="cc-scene-bottom-shell">
                {u.bottomOpen && (
                  <SplitHandle
                    orientation="horizontal"
                    invert
                    value={panelSizes.bottomHeight}
                    min={BOTTOM_HEIGHT_MIN}
                    max={BOTTOM_HEIGHT_MAX}
                    ariaLabel="调整底部工作区高度"
                    onChange={(height) => resizePanel('bottomHeight', height)}
                    onCommit={(height) => savePanel('bottomHeight', height)}
                  />
                )}
                <section className="cc-scene-bottom-dock" style={u.bottomOpen ? { height: panelSizes.bottomHeight } : undefined}>
                  <header className="cc-scene-bottom-header">
                    {shown && bindingProblem(shown) && <span role="alert" className="cc-rig-missing" title={bindingProblem(shown)}>骨骼未求解 · {bindingProblem(shown)}</span>}
                    <div className="cc-scene-bottom-tabs" role="tablist" aria-label="底部工作区">
                      {(independent ? [['timeline','时间轴'],['shots','分镜'],...bottomTabs.slice(1)] as readonly [BottomTab,string][] : bottomTabs).map(([tab, label]) => (
                        <button key={tab} type="button" role="tab" aria-selected={u.bottomTab === tab} title={tab === 'assets' ? `${label} · ${shortcutFor('toggle-assets', mac)}` : label} onClick={() => {
                          if (tab === 'assets') showAssets()
                          else ui.setState({ bottomTab: tab, bottomOpen: true })
                        }}>{label}</button>
                      ))}
                    </div>
                    {!u.bottomOpen && !u.preview && s.view && (
                      <div className="cc-scene-compact-playback">
                        {([-1, 0, 1] as const).map((direction) => {
                          if (direction === 0) return <PlaybackButton key={direction} playing={u.playing} onToggle={activatePlaybackButton} />
                          const targetFrame = stored ? adjacentKeyFrame(stored, u.frame, direction) : null
                          const label = direction < 0 ? '上一关键帧' : '下一关键帧'
                          const Icon = direction < 0 ? ChevronLeft : ChevronRight
                          return <button key={direction} type="button" className="btn cc-dope-icon" aria-label={label} title={label}
                            disabled={targetFrame === null} onClick={() => targetFrame !== null && goToFrame(targetFrame)}><Icon size={14} /></button>
                        })}
                        <span>第 {u.frame} 帧</span>
                      </div>
                    )}
                    <button type="button" className="btn" aria-label={u.bottomOpen ? '折叠底部工作区' : '展开底部工作区'} aria-expanded={u.bottomOpen} onClick={toggleBottom}>
                      {u.bottomOpen ? <ChevronDown size={16} /> : <ChevronUp size={16} />}
                    </button>
                  </header>
                  <div className="cc-scene-bottom-body" hidden={!u.bottomOpen}>
                    {independent && u.bottomTab==='shots' && !shooting && <ShotStrip album={album} blocked={!!u.modal||!!u.preview||u.playing} take={()=>takePhoto()}/>}
                    {u.bottomTab === 'timeline' && s.view && (
                      <div className="cc-scene-timeline-content" hidden={!!u.preview}>
                        <WorkspacePanel covered={unified && shooting}>{!independent||!shooting ? timelinePanel : null}</WorkspacePanel>
                      </div>
                    )}
                    {u.bottomTab === 'timeline' && u.preview && (
                      <div className="cc-scene-bottom-empty">{u.preview.compare ? '同机位对比改前画面中，时间线只读' : '历史预览模式下时间线只读'}</div>
                    )}
                    {assetsSeen && (
                      <AssetPanel
                        refresh={libraryTick + importTick}
                        hidden={u.bottomTab !== 'assets'}
                        recent={recentAssets}
                        readOnly={readOnly}
                        focus={assetFocus}
                        placeable={(asset) =>
                          asset.kind === 'material'
                            ? !asset.unavailable && !!assetMaterial(asset.content)
                            : asset.kind === 'assembly'
                              ? !!dragAssembly(asset)
                              : !!dragModel(asset)
                        }
                        onPlace={placeModels}
                        onDrag={setLibraryDrag}
                        onDragBuiltin={setBuiltinDrag}
                        onPlaceBuiltinModel={(m) => placeBuiltin(m)}
                        onDragBuiltinModel={setBuiltinModelDrag}
                        onToggleAssets={exitAssets}
                        onExit={() => root.current?.focus({ preventScroll: true })}
                        onImport={() => pickModel(false)}
                      />
                    )}
                    {posesSeen && (
                      <PoseShelfSlot
                        visible={poseShelfVisible}
                        objects={shown.objects}
                        poseMode={!!u.poseMode}
                        selectedBones={poseSelected}
                        captureObjectID={captureID}
                        readOnly={readOnly}
                        blocked={poseEditingBlocked}
                        refresh={poseRefresh}
                        onRefresh={refreshPoses}
                        saveReason={poseSaveReason}
                        onSave={openPoseSave}
                        capture={captureCurrentPose}
                        getTarget={livePoseTarget}
                        getBlendContext={blendContext}
                        apply={applyLibraryPose}
                        commitBlend={commitLibraryPose}
                        setDragging={(dragging) => session.setDragging(dragging, { allowReads: true })}
                        cancelPreviewRef={cancelPosePreviewRef}
                        pickDrop={pickPoseDrop}
                        notify={notify}
                        viewport={poseViewport}
                      />
                    )}
                  </div>
                </section>
              </div>
            </div>
            {!studioCommands && codeDrawer}
            {u.history && (
              <HistoryPanel
                hidden={workspaceLayout.drawerAutoHidden}
                key={journal} documentID={journal}
                revision={s.base.revision}
                previewing={u.preview?.compare ? null : u.preview?.revision ?? null}
                loadingRevision={pendingPreview?.instanceID === instanceID && pendingPreview.source === 'history' ? pendingPreview.revision : null}
                previewError={previewError}
                onSelectRevision={(revision) => void loadPreview({ source: 'history', runID: null }, revision)}
                onClose={closeHistory}
              />
            )}
          </>
        )}
      </div>
      <StatusBar
        modeKind={modeOf(u)}
        mode={u.faceEdit ? `面编辑：${faceObject?.name || '物件'}` : u.poseMode ? `姿态模式：${byID.get(u.poseMode.objectID)?.name || '角色'}` : ''}
        hint={hint}
        status={s.status}
        notice={u.notice}
        noticeLevel={u.noticeLevel}
        noticeSeq={u.noticeSeq}
        modal={!!u.modal}
        device={deviceText}
        devicePreference={u.device}
        guessedDevice={u.guessed}
        onDeviceChange={setDevice}
        backendLabel={backendLabel}
        activity={activity}
        playing={u.playing}
        scene={draftScene}
        pendingDrafts={pendingDrafts}
        readOnly={readOnly}
        savingDrafts={committingDrafts}
        onJumpDraftFrame={u.preview ? undefined : jumpDraftFrame}
        onCommitAllDrafts={() => void commitAllDrafts()}
        onDiscardDraftGroup={u.preview || committingDrafts ? undefined : (key, frame) => discardFrameDrafts([key], frame)}
        onDiscardAllDrafts={u.preview || committingDrafts ? undefined : discardAllLocalDrafts}
      />
      {poseSave && <SavePoseDialog capture={poseSave} open={poseSaveOpen} disabled={readOnly || u.playing}
        onClose={(keepAttempt) => {
          setPoseSaveOpen(false)
          if (!keepAttempt) setPoseSave(null)
        }} onSaved={() => {
          setPoseSaveOpen(false)
          setPoseSave(null)
          refreshPoses()
          notify('已存入「我的」姿态')
        }} />}
      {ShotAction && collecting && collecting.documentID === documentID && (
        <ShotAction input={collecting} close={() => setCollecting(null)}
          onDone={(message) => { setCollecting(null); notify(message) }} />
      )}
      {!studioCommands && modelActions}
      {!studioCommands && commandPanels}
      {u.sheet && <ShortcutSheet mac={mac} onClose={() => ui.setState({ sheet: false })} />}
      {screenshotOpen && (
        <ScreenshotDialog
          capture={captureViewport}
          title={s.view?.title ?? s.base?.title ?? '3D 场景'}
          onClose={() => setScreenshotOpen(false)}
          onPlace={!readOnly && onPlaceScreenshot ? (file) => {
            onPlaceScreenshot(file)
            setScreenshotOpen(false)
            close()
          } : undefined}
        />
      )}
      {u.exporting && (
        <ExportDialog
          frame={u.frame}
          initialSelectedIDs={exportInitialIDs}
          cameras={objects.filter((o) => o.kind === 'camera').map((c) => evaluateObject(c, u.frame))}
          shots={(s.view?.scene.timeline.markers ?? []).map((m, _i, all) => {
            const rawCam = byID.get(m.camera_object_id)
            const bound = rawCam?.kind === 'camera'
            const c = bound ? evaluateObject(rawCam, m.frame).camera : undefined
            const parts = bound && c ? [
              `${Math.round(c.focal_mm ?? 50)}mm`,
              ...(c.depth_of_field && c.f_stop ? [`f/${c.f_stop}`] : []),
              ...(c.aspect ? [c.aspect] : []),
            ] : []
            return { id: m.id, title: shotTitle(all, m.id), frame: m.frame, bound, ...(parts.length ? { lensText: parts.join(' · ') } : {}) }
          })}
          unkeyed={draftScene ? formatPendingDraftLines(pendingDrafts, draftScene, u.frame) : []}
          unkeyedBlockedReason={pendingDrafts.some((group) => group.entries.some((entry) => entry.review)) ? draftReviewReason : undefined}
          display={display}
          resolution={shown?.render.resolution ?? '2k'}
          transparentBackground={shown?.render.transparent_background === true}
          engine={shown?.render.engine ?? 'workbench'}
          busy={exportRun.busy}
          progress={exportRun.progress}
          error={exportRun.error}
          completed={exportRun.completed}
          onExport={(plan, choice) => void startExport(plan, choice)}
          onCancelExport={cancelExport}
          onContinueExport={continueExport}
          onFocusNodes={onFocusExportedNodes ? focusExportedNodes : undefined}
          onClose={closeExport}
        />
      )}
      {u.confirmClose && (
        <ConfirmDialog
          title="有修改因冲突没有保存"
          body={`有 ${session.blockedCount()} 处修改因冲突没有保存，关闭后会丢失。`}
          confirmLabel="仍然关闭"
          cancelLabel="返回处理"
          danger
          onConfirm={() => {
            session.discardConflicts()
            ui.setState({ confirmClose: false })
            onClose()
          }}
          onCancel={() => ui.setState({ confirmClose: false })}
        />
      )}
      {modelImport && (
        <ImportModelDialog
          file={modelImport.file}
          onImported={(result, title) => {
            setModelImport(null)
            setImportTick((n) => n + 1)
            notify(`已导入「${title}」`)
            if (modelImport.place) placeImported(result.asset_id)
          }}
          onClose={() => setModelImport(null)}
        />
      )}
      {mergeModal && (
        <MergeDialog
          plan={mergeModal.plan}
          busy={mergeModal.busy}
          error={mergeModal.error}
          onConfirm={(opts) => void confirmMerge(opts)}
          onClose={closeMerge}
        />
      )}
      {replacing && byID.get(replacing) && (
        <ModelPicker
          title={`替换「${byID.get(replacing)!.name || '物件'}」的模型`}
          onPick={(picked) => {
            const o = byID.get(replacing)
            setReplacing(null)
            if (o) replaceModel(o, picked)
            root.current?.focus({ preventScroll: true })
          }}
          onClose={() => setReplacing(null)}
        />
      )}
      {confirmRestoreRevision && u.preview?.revision === confirmRestoreRevision && !u.preview.compare && (
        <ConfirmDialog
          title={`恢复到第 ${confirmRestoreRevision} 版`}
          body="场景会整体回到这一版，产生一个新版本；之后仍可以在历史里恢复回来。撤销记录会清空。"
          confirmLabel="恢复"
          onConfirm={() => void restore()}
          onCancel={() => setConfirmRestoreRevision(null)}
        />
      )}
      <ModeWheel wheel={u.wheel} current={modeOf(u)} onMove={(p) => stepWheel({ kind: 'move', pointer: p })} onClick={(p) => stepWheel({ kind: 'click', pointer: p })} />
    </section>
    {Photography && shooting && s.base && (
      <Photography
        key={journal}
        album={independent?album:undefined}
        timeline={independent ? timelinePanel:undefined}
        changePhoto={independent?(ops,key)=>{
          if (photoBlocked || session.hasUnsaved()) throw Error('请等待当前保存完成')
          if (!ops.length) return
          const before = ui.getState().unkeyed
          if (!edit(ops,'调整摄影现场',typeof key==='string'?{merge:key}:undefined) && before===ui.getState().unkeyed)
            throw Error('未能保存，请检查当前编辑对象')
        }:undefined}
        doc={s.base}
        frame={u.frame}
        marker={independent ? 'view:' + (s.base.shot_frame?.camera_object_id ?? u.cameraView ?? (shownActive?.camera ? shownActive.id : u.lastCamera) ?? '') : u.activeMarkerID ?? initialMarkerID}
        selected={shownActive?.id}
        viewport={extension?.shareViewport ? workspace : undefined}
        blocked={photoBlocked || !!u.playing}
        commands={studioCommands ? { view:commandView, run, busy:photoBlocked,
          context:openContext } : undefined}
        commandPanels={studioCommands ? <>
          {commandPanels}
          <div data-scene-commands="" style={{display:'contents'}}
            onKeyDown={e=>{
              e.stopPropagation()
              if(e.key==='Escape' && !e.defaultPrevented && !e.nativeEvent.isComposing) {
                e.preventDefault()
                ui.setState({code:null})
                focusCommands()
              }
            }}>
            {modelActions}
            {codeDrawer}
          </div>
          {showBinding && request && relationPanel && <div className="sc-inspect" role="dialog" aria-label="物件关系"
            data-scene-commands="" onKeyDown={e=>{
              e.stopPropagation()
              if(e.key==='Escape'){e.preventDefault();setShowBinding(false);focusCommands()}
            }}>
            <header><strong>物件关系 · {shownActive?.name}</strong>
              <button autoFocus aria-label="关闭物件关系" onClick={()=>{setShowBinding(false);focusCommands()}}>×</button>
            </header>
            {relationPanel}
          </div>}
        </> : null}
        copyEquipment={shared && !readOnly ? copyEquipment : undefined}
        close={() => {
          setShowBinding(false)
          if (extension?.shareViewport) {
            workspace.shotFrame = u.frame
            const selection = prune(workspace.selection, shownObjects)
            const obj = shownObjects.find((o) => o.id === selection.active)
            const bone = workspace.bone
            const pm =
              obj && obj.id === workspace.actor && (workspace.posing || bone) && !lockedOf(obj.id) && modelOf(obj)?.manifest?.skeleton
                ? poseEntry(obj, modelOf(obj))
                : null
            ui.setState({
              selection,
              tool: workspace.tool,
              faceEdit: null,
              popup: null,
              poseMode: pm ? { ...pm.poseMode, selected: bone ? [bone] : [] } : null,
              propertiesTab: pm ? 'pose' : obj ? 'object' : u.sceneTab,
              cameraView: null,
              viewBack: null,
              ortho: workspace.camera?.ortho ?? false,
              guessed: workspace.guessed ?? null,
            })
            if (workspace.camera) resume({ ...workspace.camera })
            if (selection.active !== workspace.selection.active) notify('先前选择的物件已移除')
          }
          setShooting(false)
        }}
        leaveScene={canvasID && !returnLabel?.includes('策划') ? close : undefined}
        visit={goToShot}
        undo={!photoBlocked && canUndo ? performUndo : undefined}
        redo={!photoBlocked && canRedo ? performRedo : undefined}
        favorite={
          ShotAction
            ? (m) => {
                setShooting(false)
                setCollecting({ documentID, revision: s.base!.revision, markerID: m.id, name: m.name })
              }
            : undefined
        }
        library={
          onSaveModel
            ? {
                refresh: libraryTick + importTick,
                recent: recentAssets,
                saveAssembly,
                placed: (id) => setRecentAssets(pushRecent(storage(), currentAccount(), id)),
                save: (id, slot) => {
                  if (slot) {
                    const blocked = materialBlocked(id, slot)
                    if (blocked) return blocked
                    saveMaterial(id, slot)
                  } else {
                    const target = saveCheck([id])
                    if ('error' in target) return target.error
                    onSaveModel({
                      documentID,
                      target,
                      thumbnail: saveThumbnail,
                      refresh: (rev, signal) => refreshSave(id, rev[0]?.current_rev ?? '0', signal),
                    })
                  }
                },
              }
            : undefined
        }
        work={
          shared
            ? {
                open: !!agentOpen,
                publish: publishStudio,
                active: photoWork,
                epoch: projected.epoch,
                reset: work.clear,
                resolve: (keep) => work.resolve(s.base!.scene, keep),
                comparison: u.preview?.compare
                  ? {
                      revision: u.preview.revision,
                      scene: u.preview.scene,
                      models: u.preview.models,
                      close: closePreview,
                    }
                  : undefined,
                write: (patch, key) => {
                  if (readOnly || ui.getState().preview) return
                  undo.clearRedo()
                  clearDraftRedo()
                  work.record(patch, undo.allocateOrder(), key)
                },
                select: (id) => {
                  if (session.state.view?.scene.objects.some((o) => o.id === id)) select([id])
                },
              }
            : undefined
        }
        agent={
          onToggleAgent
            ? () => {
                if (shared) onToggleAgent(!agentOpen)
                else {
                  setShooting(false)
                  onToggleAgent(true)
                }
              }
            : undefined
        }
        capture={async (revision, ops, marker, label) => {
          if (photoBlocked || session.hasUnsaved() || session.state.base?.revision !== revision)
            throw Error('场景已变化，请重新核对镜头。')
          if (!(independent ? edit(ops,label) : writeKeys(ops, label))) throw Error('没有可记录的改动。')
          if (!(await whenSaved(session, savedWaitMs))) throw Error('这次操作仍在同步，请在通用模式查看保存状态。')
          const live = session.state.base
          if (
            !live ||
            (marker && !live.scene.timeline.markers.some((m) => m.id === marker.id)) ||
            live.revision === revision ||
            session.state.conflicts.length
          )
            throw Error('场景未保存，请在通用模式检查冲突。')
          if (marker) {
            work.clear()
            goToShot(marker)
          }
        }}
      />
    )}
    </ViewSession>
  )
}

function RenamePopup({ x, y, name, onDone }: { x: number; y: number; name: string; onDone: (name: string | null) => void }) {
  const [text, setText] = useState(name)
  return (
    <div className="cc-scene-menu cc-scene-rename" style={{ left: Math.max(8,Math.min(x, window.innerWidth - 260)), top: Math.max(8,Math.min(y,window.innerHeight-58)) }}>
      <input
        autoFocus
        value={text}
        maxLength={80}
        aria-label="物件名称"
        onChange={(e) => setText(e.target.value)}
        onBlur={() => onDone(null)}
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Enter') onDone(text === name ? null : text)
          if (e.key === 'Escape') onDone(null)
        }}
      />
    </div>
  )
}

/** Where a camera focuses, as the export resolves it. */
function focusOf(scene: EvaluatedScene, id: string): number | undefined {
  const framing = cameraFraming(scene, id)
  return 'error' in framing ? undefined : framing.optics?.focusM
}
