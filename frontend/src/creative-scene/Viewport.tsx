import { ProxyHUD } from '../cg-composite-demo/composition/proxy/HUD.tsx'
import { componentID } from '../cg-composite-demo/composition/proxy/component.ts'
import { CompositionOverlay, type LiveTransform } from '../cg-composite-demo/composition/Overlay.tsx'
import type { CompositionTools } from '../cg-composite-demo/composition/useComposition.ts'
import { activeRig } from '../cg-composite-demo/composition/proxy/geometry.ts'
import { ElementMesh,FittedMesh } from '../cg-composite-demo/composition/ElementMesh.tsx'
import { MatchOverlay } from '../cg-composite-demo/camera/MatchOverlay.tsx'
import type { MatchPanelState } from '../cg-composite-demo/camera/useMatch.ts'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent, type MutableRefObject, type RefObject } from 'react'
import { Aperture, Grid3x3 } from 'lucide-react'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import {
  CameraControls,
  CameraControlsImpl,
  GizmoHelper,
  GizmoViewport,
  TransformControls,
} from '@react-three/drei'
import { useStore } from 'zustand'
import {
  Box3,
  Matrix3,
  Matrix4,
  Object3D,
  OrthographicCamera,
  PerspectiveCamera,
  Plane,
  Quaternion,
  Raycaster,
  Vector2,
  Vector3,
  type Camera,
  type Group,
  type Mesh,
  type MeshBasicMaterial,
} from 'three'
import { SelectionBox } from 'three/addons/interactive/SelectionBox.js'
import type { EvaluatedScene, Scene, SceneDocument } from './api.ts'
import { axisHeadAt, axisWidget, buttonActions, classifyWheel, orbitAngles, resolveDevice, wheelAction, type WheelSample } from './input/navigation.ts'
import { pickableIn, topmost } from './input/selection.ts'
import { lockedIn, shownIn } from './objects/shadowBudget.ts'
import { displayOf, modeOf, type CompareViewLock, type DisplayMode, type EditorStore, type MenuKind, type Tool } from './state/sceneStore.ts'
import { numericKey, numericText } from './transform/numeric.ts'
import {
  constraintAxes,
  cycleConstraint,
  evaluate,
  localFromWorld,
  setPrecision,
  startModal,
  switchMode,
  unchanged,
  type Axis,
  type Evaluation,
  type LocalTransform,
  type ModalState,
  type Mode,
  type Modifiers,
  type Target,
  type View,
} from './transform/modal.ts'
import { modelCache, type SceneModel } from './models/cache.ts'
import { snap, type Bounds, type Hit, type Mount, type Placed, type Ray } from './placement/snap.ts'
import { accelerateModels, ghostOf } from './placement/raycast.ts'
import { expandByPieces } from './render/pieces.ts'
import type { Ghost } from './modelEdits.ts'
import type { Placeholder } from './agentActivity.ts'
import { GhostModel, SceneObjects } from './objects/SceneObjects.tsx'
import type { PoseThumbnailInput } from './library/poseThumbnail.ts'
import { aimRaycaster, firstPickableObject } from './objects/pickLines.ts'
import { Lighting } from './objects/Lighting.tsx'
import { initialViewportTrace } from './render/capability.ts'
import { effectiveEngine, engineOf } from './render/engines.ts'
import { frameExposure } from './render/litLook.ts'
import { docToView, positionToDoc, positionToView, transformToDoc } from './space.ts'
import type { CameraView } from './viewState.ts'
import { setPhotoCenter } from './photoLens.ts'
import { aspectOf, cameraViewFov } from './cameraOptics.ts'
import { cameraExposure, cameraFraming } from './host/framing.ts'
import { sceneLowSun, sceneLux } from './world/exposure.ts'
import { ASIDE_LAYER, OVERLAY_LAYER, SceneRenderer, overlayColor, shouldInvalidateViewportHistory, type Frame, type ViewportHistoryKey } from './render/sceneRenderer.ts'
import type { TraceStatus } from './render/trace/base.ts'
import { InfiniteGrid } from './objects/InfiniteGrid.tsx'
import { createRenderer, gpuOf, gpuTestHooks, lossCounter, type SceneGPU } from './render/gpu.ts'
import { guides as allGuides, type Guide } from './state/sceneStore.ts'
import { cameraDefaults } from './state/apply.ts'
import { SceneAreaLight } from './render/lightModel/lights.ts'
import { FaceOverlay } from './faceEdit/FaceOverlay.tsx'
import { BoneOverlay, type BoneKeyState } from './pose/BoneOverlay.tsx'
import { boneSegments, bonesOf, pickBone } from './pose/pick.ts'
import { posingFor, shownPosables } from './rig/pose.ts'
import { beginBoneEdit, boneValues } from './pose/fk.ts'
import { beginHips, beginIK, hipsValue, ikChains, ikValues } from './pose/ik.ts'
import { boneName } from './pose/names.ts'
import { clearLivePose, setLivePose } from './pose/live.ts'
import { clampHipsPosition } from './pose/euler.ts'
import { canIKFor } from './pose/state.ts'
import { boxTriangles, meshWorld, pickTriangle, type EditMesh } from './faceEdit/meshes.ts'
import { FrameCapture, type CaptureViewport } from './screenshot.ts'
import { targetForScene } from '../cg-composite-demo/shot.ts'
import type { CompositePlateOverlay } from '../cg-composite-demo/vfxTypes.ts'

export type ModalAction =
  | 'axis-x' | 'axis-y' | 'axis-z'
  | 'plane-x' | 'plane-y' | 'plane-z'
  | 'grab' | 'rotate' | 'scale'
  | 'confirm' | 'cancel'

export type ViewportHandle = {
  objectNode(id: string): Object3D | null
  /** Starts G / R / S on these objects; false when there is nothing to move. */
  startTransform(mode: Mode, ids: string[], options?: { held?: string; label?: string }): boolean
  /**
   * Pose mode's bones of objectID: R turns them (pose/fk.ts); G drags the
   * last, a hand or foot by IK or the hips (pose/ik.ts). False when none can.
   */
  startBoneTransform(objectID: string, keys: readonly string[], mode: 'rotate' | 'grab'): boolean
  modalAction(action: ModalAction): void
  cancelPointerGesture(): void
  /** Typed digits during a transform; false when the key is not numeric input. */
  modalNumeric(e: { code: string; shiftKey: boolean }): boolean
  modifiers(e: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }): void
  /**
   * Where a screen point meets the ground, for placing new objects; a point
   * outside the viewport places at the view's centre.
   */
  groundPoint(at?: { x: number; y: number }): [number, number, number]
  pointer(): { x: number; y: number }
  setView(direction: readonly number[]): void
  toggleOrtho(): boolean
  frame(ids: readonly string[]): void
  /** Where the viewport looks from, in document space: a new camera stands there. */
  pickObjectForPoseDrop(clientX: number, clientY: number): string | null
  poseThumbnailView(id: string): Pick<PoseThumbnailInput, 'viewportCamera' | 'objectWorldMatrix'>
  captureViewLock(): CompareViewLock | null
  viewPose(): { position: number[]; rotation: number[] }
  /** What the view's centre hits, or 3 m ahead when nothing: where a new empty goes (document space). */
  centrePoint(): [number, number, number]
  /**
   * Where a model lands under a screen point, by its mount (design「吸附」),
   * in document space; without a point, on the ground below the view's centre.
   */
  snapAt(at: { x: number; y: number } | undefined, model: { mount: Mount; bounds: Bounds }): Placed
  /** In face edit, the triangle under the pointer (L picks its piece); null off the object or the viewport. */
  faceUnderPointer(): { key: string; triangle: number } | null
  /**
   * The visible primitive or model nearest under a screen point and the slot
   * of the mesh hit there (null where the look does not split by slot, as
   * clay); null off the viewport or over nothing.
   */
  surfaceAt(at: { x: number; y: number }): { objectID: string; slot: string | null } | null
}

/** A model dragged in from the asset drawer. */
export type DragModel = { assetID: string; revision: string; summary: SceneModel; mount: Mount; bounds: Bounds }

export type ViewportProps = {
  inspecting?: boolean
  hdris?: SceneDocument['hdris']
  scene: EvaluatedScene
  /** Unevaluated document/preview scene snapshot, used to distinguish playback evaluation from real scene edits. */
  sourceScene?: Scene
  /** Summaries of the models the scene names, by content revision. */
  models: Readonly<Record<string, SceneModel>>
  /** A new code model being baked, drawn translucent where it will land. */
  ghost?: Ghost | null
  /** Objects the assistant recently changed. */
  highlighted?: ReadonlySet<string>
  baking?: ReadonlySet<string>
  /** Models the assistant is adding. */
  placeholders?: readonly Placeholder[]
  readOnly: boolean
  ui: EditorStore
  mac: boolean
  handle: MutableRefObject<ViewportHandle | null>
  capture?: MutableRefObject<CaptureViewport | null>
  /** Where the camera was left last time, or null for the default view. */
  camera: CameraView | null
  onCamera(camera: CameraView): void
  onPick(id: string | null, shift: boolean): void
  onBox(ids: string[], mode: 'set' | 'add' | 'subtract'): void
  onCommit(results: LocalTransform[], label: string, held: string | null): void
  /** A bone edit confirmed: the stored values of objectID's bones, one scene edit; ikEnd the hand or foot an IK drag moved. */
  onPoseCommit?(objectID: string, pose: BoneValues, label: string, ikEnd?: string): void
  onCancelHeld(held: string): void
  onContextMenu(x: number, y: number, menu: MenuKind, objectID?: string): void
  onToolHint?(hint: string): void
  onDragging(dragging: boolean): void
  /** A model being dragged in from the asset drawer: its ghost follows the pointer. */
  libraryDrag?: DragModel | null
  /** It was let go over the viewport, placed where its ghost stood. */
  onDropModel?(placed: Placed): void
  /** A material asset is being dragged in from the asset drawer: it goes on the slot it is let go over. */
  materialDrag?: boolean
  /** A dragged material was let go over a screen point. */
  onDropMaterial?(at: { x: number; y: number }): void
  /** Face edit's meshes once loaded (faceEdit/useFaceMeshes.ts). */
  faceMeshes?: readonly EditMesh[] | null
  /** A click in face edit: the triangle under it, or nothing. */
  onFacePick?(hit: { key: string; triangle: number } | null, shift: boolean, linked: boolean): void
  /** A box drag in face edit: the triangles it caught, by mesh (faceEdit/meshes.ts boxTriangles). */
  onFaceBox?(caught: Record<string, number[]>, mode: 'set' | 'add' | 'subtract'): void
  /** A click in pose mode: the bone under it (pose/pick.ts), or nothing. */
  onBonePick?(key: string | null, shift: boolean): void
  /** Pose mode's bones as the timeline has them at the frame, for their outlines. */
  boneKeyState?(key: string): BoneKeyState
  /** 本机临时 2D 底图叠视口（P0 M0-A 轻度 3D 辅助，严禁写入共享场景快照）。 */
  composition?: CompositionTools
  matchPanel?: MatchPanelState
  compositePlate?: CompositePlateOverlay | null
}

const noneSelected: ReadonlySet<string> = new Set()
const noKeyState = (): BoneKeyState => undefined

const { ACTION } = CameraControlsImpl
/** The free view's field of view; the camera view widens it to frame a camera. */
const freeFov = 45
const viewToDoc = docToView.clone().invert()
const actionCode = { rotate: ACTION.ROTATE, truck: ACTION.TRUCK, dolly: ACTION.DOLLY, none: ACTION.NONE } as const
const modeName: Record<Mode, string> = { grab: '移动', rotate: '旋转', scale: '缩放' }
const axisName = ['X', 'Y', 'Z']
const dragThreshold = 4

type Rect = { x0: number; y0: number; x1: number; y1: number }

export function Viewport(props: ViewportProps) {
  const [box, setBox] = useState<Rect | null>(null)
  const selection = useStore(props.ui, (s) => s.selection)
  const tool = useStore(props.ui, (s) => s.tool)
  const viewLock = useStore(props.ui, (s) => s.preview?.compare?.viewLock)
  const ortho = useStore(props.ui, (s) => s.preview?.compare?.viewLock.ortho ?? s.ortho)
  const modal = useStore(props.ui, (s) => s.modal)
  const faceEdit = useStore(props.ui, (s) => s.faceEdit)
  const showOverlays = useStore(props.ui, (s) => s.showOverlays)
  const poseMode = useStore(props.ui, (s) => s.poseMode)
  const playing = useStore(props.ui, (s) => s.playing)
  // Face edit and pose mode work inside one object: no object outline, no gizmo.
  const inside = !!faceEdit || !!poseMode
  const selected = useMemo(() => new Set(selection.selected), [selection.selected])
  const wrap = useRef<HTMLDivElement>(null)
  const r = box && wrap.current ? wrap.current.getBoundingClientRect() : null
  const cameraView = useStore(props.ui, (s) => s.cameraView)
  const selectedDisplay = useStore(props.ui, (s) => s.display)
  const display = props.inspecting ? 'rendered' : displayOf({display:selectedDisplay},props.scene.render)
  const grid = useRef<Mesh>(null)
  // A lost device remounts the Canvas on a new one; edits, selection and the view live outside it.
  const [canvasEpoch, setCanvasEpoch] = useState(0)
  const [deviceGone, setDeviceGone] = useState(false)
  const [losses] = useState(lossCounter)
  // Only the renderer drawing now counts: one a remount left behind (StrictMode, an earlier loss) is given back.
  const current = useRef<SceneGPU | null>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  useEffect(() => {
    const el = wrap.current
    if (!el) return
    const observer = new ResizeObserver(() => setSize({ width: el.clientWidth, height: el.clientHeight }))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  // The 3D scene is in view space (Z up); everything outside it speaks the
  // document's space, so transforms convert on their way out.
  const onCommit: ViewportProps['onCommit'] = (results, label, held) =>
    results[0]?.id.startsWith('proxy:')?props.composition?.commitPart(results[0]):props.onCommit(results.map((t) => ({ id: t.id, ...transformToDoc(t) })), label, held)

  // Dragging a model in: the pointer is noted on dragover and snapped at most
  // once a frame; the ghost goes when the drag leaves or ends.
  const drag = props.readOnly ? null : (props.libraryDrag ?? null)
  const [dragAt, setDragAt] = useState<Placed | null>(null)
  const dragPointer = useRef<{ x: number; y: number } | null>(null)
  const dragFrame = useRef<number | null>(null)
  const latestDrag = useRef(drag)
  latestDrag.current = drag
  useEffect(() => {
    dragPointer.current = null
    setDragAt(null)
    if (drag) void modelCache.load(drag.revision, drag.summary.faces).catch(() => {})
  }, [drag])
  useEffect(() => () => {
    if (dragFrame.current !== null) cancelAnimationFrame(dragFrame.current)
  }, [])
  const follow = () => {
    dragFrame.current = null
    const at = dragPointer.current
    const model = latestDrag.current
    if (at && model) setDragAt(props.handle.current?.snapAt(at, model) ?? null)
  }
  const material = !props.readOnly && !!props.materialDrag
  const accepts = (e: ReactDragEvent) => (!!drag || material) && e.dataTransfer.types.includes('application/creative-asset+json')
  const viewedCameraObj = cameraView ? props.scene.objects.find((o) => o.id === cameraView) : undefined
  const viewedCameraAspect = viewedCameraObj?.camera?.aspect ? aspectOf(viewedCameraObj.camera.aspect) : 3 / 2
  const plateFrame = props.compositePlate && cameraView && size.width > 0 ? frameBox(size, viewedCameraAspect) : null
  const composition = props.composition
  const [observer,observe]=useState<PerspectiveCamera|OrthographicCamera>()
  const free = !!(!cameraView && composition?.preview && composition.mode !== 'guides' &&
    composition.mode !== 'plate' && size.width && size.height && !props.matchPanel && !inside && !viewLock)
  const composing = !!((composition?.activeView && plateFrame && !props.matchPanel && !inside && !viewLock) || (free && observer))
  const proxy = composition?.editing ? composition : undefined
  const component = proxy && (proxy.linked || !proxy.part?.locked) ? proxy.selectionID : undefined
  const gizmoSelection = proxy ? (component ? [component] : []) : topmost(selection.selected, props.scene.objects)
  const pip = !!(composition?.cameraID && !inside && !viewLock && !props.matchPanel &&
    !composition.work && !composition.draw && !composition.mask && (
      (!cameraView && (composition.pip || (composition.preview && composition.mode === 'plate'))) ||
      (proxy && composition.pip && !composing)
    ))
  const trackLive=composing||pip
  const partPick=(id:string|null)=>{
    const owner=proxy?.active
    if(!owner||!id)return
    if(proxy.links.some(o=>o.id===id))return proxy.chooseLink(id)
    const i=proxy.entry?.subject?.rig?.parts.findIndex((p,j)=>componentID(owner.id,p,j)===id)
    if(i!==undefined&&i>=0)proxy.choosePart(i)
  }
  const [live, setLive] = useState<LiveTransform[]>([])
  const showTransform = useCallback((results: LocalTransform[]) => {
    setLive(results.map(t => ({ id: t.id, transform: t.id.startsWith("proxy:")?t:transformToDoc(t) })))
  }, [])
  const surfaces = composition ? {
    content: (object: EvaluatedScene['objects'][number], edge: string | null, wire: boolean) => {
      const entry = (composition.reviewing?.document??composition.doc).entries[object.id]
      const editing=proxy?.active?.id===object.id?proxy:undefined
      const showProxy=!!(composition.preview && composition.mode==='guides'&&!composing)
      if(entry?.proxyFor&& !composing && !showProxy&&!entry.flags.visible)return <></>
      if(entry?.fittedProxy){
        const owner=composition.objects.find(o=>o.id===entry.proxyFor)
        const ref=owner&&composition.doc.entries[owner.id]
        if(!showProxy||!owner||!ref?.image||!ref.subject?.shape||ref.subject.proxyMode!=='volume')return <></>
        return <FittedMesh object={object} owner={owner} image={ref.image} shape={ref.subject.shape}
          dims={entry.fittedProxy} selected={!!edge} wire={wire}/>
      }
      const image = entry?.image
      const subject = entry?.subject
      const independent=image&&composition.objects.some(o=>o.visible&&composition.doc.entries[o.id]?.fittedProxy&&composition.doc.entries[o.id].proxyFor===object.id)
      return image ? <ElementMesh object={object} image={image} edge={edge} wire={wire}
        edit={entry.subject?.rig&&!editing?.linked ? editing:undefined} xray={composition.xray} reference={composition.reference}
        rig={editing&&!editing.linked?entry.subject?.rig:showProxy ? activeRig(entry) : undefined}
        shape={showProxy&&!independent&&!composing && subject?.proxyMode === 'volume' ? subject.shape : undefined} /> : null
    },
    wire: (id: string) => !composition.doc.entries[id]?.proxyFor && composition.doc.entries[id]?.flags.visible === false,
  } : undefined
  const viewportClasses = [
    'cc-scene-viewport',
    display === 'rendered' && props.scene.render.transparent_background === true ? 'is-transparent' : '',
    plateFrame ? 'has-composite-plate' : '',
  ]
    .filter(Boolean)
    .join(' ')
  return (
    <div
      ref={wrap}
      className={viewportClasses}
      onDragOver={(e) => {
        if (!accepts(e)) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
        if (!drag) return
        dragPointer.current = { x: e.clientX, y: e.clientY }
        dragFrame.current ??= requestAnimationFrame(follow)
      }}
      onDragLeave={(e) => {
        if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return
        dragPointer.current = null
        setDragAt(null)
      }}
      onDrop={(e) => {
        if (!accepts(e)) return
        if (!drag) {
          e.preventDefault()
          props.onDropMaterial?.({ x: e.clientX, y: e.clientY })
          return
        }
        e.preventDefault()
        dragPointer.current = null
        setDragAt(null)
        // The data only confirms it is the same asset; the page's drag state says which model.
        let dropped: { id?: string }[] = []
        try {
          dropped = JSON.parse(e.dataTransfer.getData('application/creative-asset+json')) as { id?: string }[]
        } catch {
          return
        }
        if (dropped[0]?.id !== drag.assetID) return
        const placed = props.handle.current?.snapAt({ x: e.clientX, y: e.clientY }, drag)
        if (placed) props.onDropModel?.(placed)
      }}
    >
      {composing && cameraView && composition && plateFrame && (
        <CompositionOverlay c={composition} scene={props.scene} cameraId={cameraView} box={plateFrame} live={live} showOverlays={showOverlays} />
      )}
      {free && observer && composition?.cameraID && (
        <CompositionOverlay c={composition} scene={props.scene} cameraId={composition.cameraID}
          observer={observer} box={{ left: 0, top: 0, ...size }} live={live} showOverlays={showOverlays} />
      )}
      {composition && !inside && !props.matchPanel && !viewLock && (
        <ProxyHUD c={composition} scene={props.scene} live={live} pip={pip} free={!cameraView} />
      )}
      {!composing && plateFrame && props.compositePlate && (
        <img
          src={props.compositePlate.url}
          alt="2D 合成底图参考"
          draggable={false}
          className={`cc-scene-plate-layer is-${props.compositePlate.placement}`}
          style={{
            left: plateFrame.left,
            top: plateFrame.top,
            width: plateFrame.width,
            height: plateFrame.height,
            opacity: props.compositePlate.opacity / 100,
          }}
        />
      )}
      {deviceGone ? (
        <p role="alert" className="cc-scene-message">
          渲染设备不可用，请刷新页面
        </p>
      ) : (
        <Canvas
          key={canvasEpoch}
          frameloop="demand"
          // Tone mapping and sRGB happen in the pipeline's output node (render/gpu.ts); R3F would set them back on the renderer.
          linear
          flat
          shadows="percentage"
          gl={({ canvas }) =>
            createRenderer({ canvas: canvas as HTMLCanvasElement, output: 'pipeline', role: 'viewport', alpha: true }).then((g) => {
              current.current?.dispose()
              current.current = g
              props.ui.setState({ backend: { kind: g.backend, compatibility: g.compatibility, maxTextureSize: g.maxTextureSize } })
              void g.lost.then(() => {
                if (current.current !== g) return
                props.ui.setState({ backend: null, trace: null })
                if (losses(performance.now()) === 'rebuild') setCanvasEpoch((n) => n + 1)
                else setDeviceGone(true)
              })
              return g.renderer
            })
          }
          dpr={[1, 2]}
          camera={{ position: positionToView([10, 8, 12]), up: [0, 0, 1], fov: 45, near: 0.05, far: 5000 }}
        >
          {free&&<ObserveView observe={observe}/>}
          {!composing && <Lighting hdris={props.hdris} onError={props.onToolHint} environment={props.scene.environment} display={display} engine={effectiveEngine(engineOf(props.scene.render), display, !ortho)} />}
          {showOverlays && !composing && !props.matchPanel && <InfiniteGrid ref={grid} position={[0, 0, 0.002]} rotation={[Math.PI / 2, 0, 0]} cellSize={1} sectionSize={5} cellColor="#9a968e" sectionColor="#77736c" fadeDistance={80} />}
          {/* Face edit draws its own lines and tint instead of the object's outline. */}
          <SceneObjects
            surfaces={surfaces}
            scene={props.scene}
            models={props.models}
            selected={inside ? noneSelected : selected}
            active={inside ? null : selection.active}
            highlighted={props.highlighted}
            baking={props.baking}
            placeholders={props.placeholders}
            helpers={showOverlays && !props.matchPanel}
            interactive={!props.readOnly}
            playing={playing}
            warmLights
            through={cameraView}
            display={composing ? 'solid' : display}
          />
          {props.ghost && <GhostModel revision={props.ghost.revision} position={props.ghost.position} summary={props.models[props.ghost.revision]} />}
          {drag && dragAt && <GhostModel revision={drag.revision} position={dragAt.position} rotation={dragAt.rotation} summary={drag.summary} outline />}
          <OrthoSwitch ortho={ortho} />
          <CameraControls makeDefault enabled={!viewLock && !(props.compositePlate && cameraView)} />
          <ViewKeeper initial={props.camera} onChange={(camera) => { if (!viewLock) props.onCamera(camera) }} />
          <CameraViewRig scene={props.scene} ui={props.ui} />
          {showOverlays && faceEdit && props.faceMeshes && <FaceOverlay objectID={faceEdit.objectID} meshes={props.faceMeshes} selected={faceEdit.selected} />}
          {showOverlays && poseMode && <BoneOverlay objectID={poseMode.objectID} selected={poseMode.selected} keyState={props.boneKeyState ?? noKeyState} />}
          {!playing && showOverlays && !props.readOnly && !modal && !inside && ['move', 'rotate', 'scale'].includes(tool) && (
            <Gizmo preview={trackLive ? showTransform : undefined} tool={tool} component={component} scene={props.scene} ui={props.ui} ids={gizmoSelection} mac={props.mac} onCommit={onCommit} onDragging={props.onDragging} />
          )}
          {showOverlays && !props.matchPanel && <AxisGizmo />}
          {composing ? <CompositionHelpers show={showOverlays && composition?.mode === 'guides'} /> : <LookView scene={props.scene} sourceScene={props.sourceScene} ui={props.ui} grid={grid} display={display} capture={props.capture} />}
          <Controller {...props} onPick={proxy?partPick:props.onPick} onBox={proxy?ids=>partPick(ids[0]):props.onBox} previewTransform={trackLive ? showTransform : undefined} onCommit={onCommit} setBox={setBox} tool={tool} />
        </Canvas>
      )}
      {plateFrame && props.matchPanel && <MatchOverlay state={props.matchPanel} frame={plateFrame} />}
      {cameraView && <CameraFrame scene={props.scene} ui={props.ui} id={cameraView} size={size} showOverlays={showOverlays} />}
      {ortho && engineOf(props.scene.render) === 'realtime_gi' && display === 'rendered' && (
        <div className="cc-scene-viewbadge" role="status">
          正交视图按工作台显示
        </div>
      )}
      {box && r && (
        <div
          className="cc-scene-box"
          style={{
            left: Math.min(box.x0, box.x1) - r.left,
            top: Math.min(box.y0, box.y1) - r.top,
            width: Math.abs(box.x1 - box.x0),
            height: Math.abs(box.y1 - box.y0),
          }}
        />
      )}
    </div>
  )
}

/**
 * The axis widget, display only. drei's own click animation rewrites
 * camera.up and leaves the top view turned; the controller hit-tests the
 * heads instead (axisHeadAt) and uses the number-row views' code.
 */
function AxisGizmo() {
  // The widget is drawn straight onto the canvas after the picture, where
  // nothing turns linear colour into sRGB (render/gpu.ts). Its heads and
  // labels are canvas textures, written as painted; its lines are material
  // colours, decoded to linear, so they go in encoded once over.
  const lines = useRef<Group>(null)
  useLayoutEffect(() => {
    lines.current?.traverse((o) => {
      const m = (o as Mesh).material as MeshBasicMaterial | undefined
      if (!m?.isMeshBasicMaterial || m.map || m.userData.overlay) return
      m.color.set(overlayColor(`#${m.color.getHexString()}`))
      m.userData.overlay = true
    })
  })
  return (
    // After the clay view's frame (priority 1), over it.
    <GizmoHelper alignment="top-right" margin={[axisWidget.margin, axisWidget.margin]} renderPriority={2}>
      <group ref={lines}>
        <GizmoViewport disabled axisColors={['#e5484d', '#46a758', '#3e63dd']} labelColor="#ffffff" />
      </group>
    </GizmoHelper>
  )
}

/** Swaps between perspective and orthographic, keeping where the view looks. */
function OrthoSwitch({ ortho }: { ortho: boolean }) {
  const { set, camera, size, invalidate } = useThree()
  const controls = useThree((s) => s.controls) as CameraControlsImpl | null
  const pending = useRef<{ position: Vector3; target: Vector3 } | null>(null)
  useEffect(() => {
    const isOrtho = (camera as OrthographicCamera).isOrthographicCamera === true
    if (isOrtho === ortho) return
    // Where a view change in progress ends, so 7 then 5 gives a top orthographic view.
    const target = controls ? controls.getTarget(new Vector3()) : new Vector3()
    const position = controls ? controls.getPosition(new Vector3()) : camera.position.clone()
    const distance = position.distanceTo(target)
    let next: Camera
    if (ortho) {
      const persp = camera as PerspectiveCamera
      const height = 2 * distance * Math.tan(((persp.fov ?? 45) * Math.PI) / 360)
      const o = new OrthographicCamera(-size.width / 2, size.width / 2, size.height / 2, -size.height / 2, -5000, 5000)
      o.zoom = size.height / height
      // The constructor projected at zoom 1; nothing else updates it until a resize.
      o.updateProjectionMatrix()
      next = o
    } else {
      next = new PerspectiveCamera(45, size.width / size.height, 0.05, 5000)
    }
    next.position.copy(position)
    next.up.set(0, 0, 1)
    pending.current = { position, target }
    set({ camera: next as PerspectiveCamera })
  }, [ortho, camera, controls, set, size])
  useEffect(() => {
    const p = pending.current
    if (!p || !controls) return
    pending.current = null
    void controls.setLookAt(p.position.x, p.position.y, p.position.z, p.target.x, p.target.y, p.target.z, false)
    invalidate()
  }, [controls, invalidate])
  return null
}

/**
 * Puts the camera back where it was left, then reports where it goes. It
 * runs after OrthoSwitch, so a saved orthographic view is applied to the
 * orthographic camera; nothing is reported before that, so the default view
 * never overwrites the saved one.
 */
function ViewKeeper({ initial, onChange }: { initial: CameraView | null; onChange(c: CameraView): void }) {
  const { camera, invalidate } = useThree()
  const controls = useThree((s) => s.controls) as CameraControlsImpl | null
  const restored = useRef(!initial)
  const report = useRef(onChange)
  report.current = onChange
  useEffect(() => {
    if (!controls || restored.current || !initial) return
    const isOrtho = (camera as OrthographicCamera).isOrthographicCamera === true
    // Right after a camera swap the controls still drive the old camera.
    if (isOrtho !== initial.ortho || controls.camera !== camera) return
    restored.current = true
    const [px, py, pz] = initial.position
    const [tx, ty, tz] = initial.target
    void controls.setLookAt(px, py, pz, tx, ty, tz, false)
    if (isOrtho) void controls.zoomTo(initial.zoom, false)
    invalidate()
  }, [controls, camera, initial, invalidate])
  useEffect(() => {
    if (!controls) return
    const changed = () => {
      if (!restored.current) return
      report.current(viewOf(controls, camera))
    }
    controls.addEventListener('update', changed)
    return () => controls.removeEventListener('update', changed)
  }, [controls, camera])
  return null
}

/** Where the controls look from and to, as a saved view holds it. */
function viewOf(controls: CameraControlsImpl, camera: Camera): CameraView {
  const p = controls.getPosition(new Vector3())
  const t = controls.getTarget(new Vector3())
  return {
    position: [p.x, p.y, p.z],
    target: [t.x, t.y, t.z],
    ortho: (camera as OrthographicCamera).isOrthographicCamera === true,
    zoom: (camera as OrthographicCamera).zoom,
  }
}

type ModalRun = {
  state: ModalState
  originals: Map<string, { position: Vector3; quaternion: Object3D['quaternion']; scale: Vector3 }>
  /** Tweak-tool drags confirm on release. */
  dragConfirm: boolean
  held: string | null
  label: string
  mods: Modifiers
  last: { results: LocalTransform[]; values: number[] } | null
  /** On bones: whose, the stored values the modal's evaluation gives them, the end an IK drag moves; and the values so far. */
  bones?: { objectID: string; values(e: Evaluation): BoneValues; ikEnd?: string }
  pose?: BoneValues
}

/** Bones' stored values by pose key, as a scene edit writes them. */
type BoneValues = Record<string, { rotation?: number[]; position?: number[] }>

const rotationsOf = (r: Record<string, number[]>): BoneValues => Object.fromEntries(Object.entries(r).map(([k, rotation]) => [k, { rotation }]))

function Controller(props: ViewportProps & { previewTransform?: (results: LocalTransform[]) => void; setBox(b: Rect | null): void; tool: Tool }) {
  const { camera, scene, gl, invalidate, get } = useThree()
  const controls = useThree((s) => s.controls) as CameraControlsImpl | null
  const latest = useRef(props)
  latest.current = props
  const pointer = useRef(new Vector2(0, 0))
  const modal = useRef<ModalRun | null>(null)
  const samples = useRef<WheelSample[]>([])

  useEffect(() => {
    if (!controls) return
    controls.mouseButtons.right = ACTION.NONE
    controls.mouseButtons.wheel = ACTION.NONE
    controls.mouseButtons.left = ACTION.NONE
    controls.mouseButtons.middle = ACTION.ROTATE
    controls.dollyToCursor = true
  }, [controls])

  useEffect(() => {
    const el = gl.domElement
    const raycaster = new Raycaster()
    // Light icons, camera frustums and empties are drawn on the aside layer (objects/SceneObjects.tsx).
    raycaster.layers.enable(ASIDE_LAYER)
    const rect = () => el.getBoundingClientRect()
    const ndc = (x: number, y: number, r = rect()) =>
      new Vector2(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1)
    const aimRay = (coords: Vector2, size: { width: number; height: number }, surfaceOnly: boolean) => {
      aimRaycaster(raycaster, camera, coords, size, surfaceOnly)
    }
    const aimAt = (x: number, y: number, surfaceOnly: boolean) => {
      const r = rect()
      aimRay(ndc(x, y, r), r, surfaceOnly)
    }
    const view: View = {
      ray: (p) => {
        raycaster.setFromCamera(ndc(p.x, p.y), camera)
        return raycaster.ray.clone()
      },
      toScreen: (w) => {
        const v = w.clone().project(camera)
        const r = rect()
        return new Vector2(r.left + ((v.x + 1) / 2) * r.width, r.top + ((1 - v.y) / 2) * r.height)
      },
      toViewer: () => camera.getWorldDirection(new Vector3()).negate(),
    }
    const objectsByID = () => new Map(latest.current.scene.objects.map((o) => [o.id, o]))
    const objectOf = (hit: Object3D): string | null => {
      for (let n: Object3D | null = hit; n; n = n.parent) {
        const id = n.userData?.objectID as string | undefined
        if (id) return id
      }
      return null
    }
    const objectAt = (x: number, y: number): string | null => {
      aimAt(x, y, false)
      const canPick = pickableIn(latest.current.scene.objects)
      const comp = latest.current.composition
      const hits = raycaster.intersectObjects(scene.children, true)
      if(comp?.editing){
        for(const hit of hits){const id=objectOf(hit.object);if(id?.startsWith("proxy:")||id&&comp.links.some(o=>o.id===id))return id}
        return null
      }
      if (!comp) return firstPickableObject(hits, objectOf, canPick)
      return firstPickableObject(hits.filter(hit => {
        const id = objectOf(hit.object)
        const e = id && comp.doc.entries[id]
        if (!e) return true
        if (comp.activeView && comp.mode !== 'guides' && !e.flags.visible) return false
        const source = e.image?.pixels
        if (!source || !hit.uv) return true
        const x = Math.max(0, Math.min(source.width - 1, Math.floor(hit.uv.x * source.width)))
        const y = Math.max(0, Math.min(source.height - 1, Math.floor((1 - hit.uv.y) * source.height)))
        return (source.getContext('2d')?.getImageData(x, y, 1, 1).data[3] ?? 0) > 12
      }), objectOf, canPick)
    }
    const node = (id: string) => scene.getObjectByName(id) ?? null
    /** Pose mode's bone under a point, on screen (pose/pick.ts). */
    const boneAt = (x: number, y: number): string | null => {
      const pm = latest.current.ui.getState().poseMode
      const posable = pm && shownPosables.getState()[pm.objectID]
      if (!posable) return null
      posable.instance.root.updateWorldMatrix(true, true)
      const segments = boneSegments(bonesOf(posable)).map((b) => ({ key: b.key, head: view.toScreen(b.head), tail: view.toScreen(b.tail) }))
      return pickBone(segments, { x, y })
    }
    if (sceneTest)
      gpuTestHooks.poseBones = () => {
        const pm = latest.current.ui.getState().poseMode
        const posable = pm && shownPosables.getState()[pm.objectID]
        if (!posable) return null
        posable.instance.root.updateWorldMatrix(true, true)
        return Object.fromEntries(boneSegments(bonesOf(posable)).map((b) => [b.key, { world: b.head.toArray(), screen: view.toScreen(b.head).toArray() }]))
      }
    /** The face-edit triangle under a point: the nearest hit over the object's meshes, other objects not in the way. */
    const faceAt = (x: number, y: number): { key: string; triangle: number } | null => {
      const p = latest.current
      const edit = p.ui.getState().faceEdit
      const n = edit && node(edit.objectID)
      if (!n || !p.faceMeshes) return null
      const world = meshWorld(n)
      raycaster.setFromCamera(ndc(x, y), camera)
      raycaster.near = 0
      raycaster.far = Infinity
      let best: { key: string; triangle: number; distance: number } | null = null
      for (const m of p.faceMeshes) {
        const hit = pickTriangle(raycaster, m, world)
        if (hit && (!best || hit.distance < best.distance)) best = { key: m.key, ...hit }
      }
      return best && { key: best.key, triangle: best.triangle }
    }
    const targetsOf = (ids: readonly string[]): Target[] => {
      scene.updateMatrixWorld(true)
      return ids
        .map((id) => node(id))
        .filter((n): n is Object3D => !!n)
        .map((n) => ({ id: n.name, world: n.matrixWorld.clone(), parentWorld: n.parent?.matrixWorld.clone() ?? new Matrix4() }))
    }

    const status = (m: ModalRun) => {
      const s = m.state
      const c = s.constraint
      const where = c.kind === 'axis' ? `${axisName[c.axis]} 轴${c.space === 'local' ? '（自身）' : ''}` : c.kind === 'plane' ? `排除 ${axisName[c.axis]} 轴${c.space === 'local' ? '（自身）' : ''}` : ''
      const values = m.last?.values ?? []
      const unit = s.mode === 'grab' ? ' m' : s.mode === 'rotate' ? '°' : ''
      const digits = s.mode === 'rotate' ? 1 : 3
      const typed = s.numeric.buffers.some((b) => b !== '')
      const shown = typed
        ? numericText(s.numeric, constraintAxes(c).map((a) => (s.mode === 'grab' ? axisName[a] : '')))
        : values.map((v) => `${v.toFixed(digits)}${unit}`).join('  ')
      return [modeName[s.mode], where, shown].filter(Boolean).join(' · ')
    }
    const run = () => {
      const m = modal.current
      if (!m) return
      const e = evaluate(m.state, pointer.current, m.mods)
      m.state = e.state
      m.last = { results: e.results, values: e.values }
      if (m.bones) {
        // The bones show their new values over the pose; the instance is posed again from them.
        m.pose = m.bones.values(e)
        setLivePose('viewport:modal', m.bones.objectID, m.pose)
        latest.current.ui.setState({ modal: status(m) })
        invalidate()
        return
      }
      for (const r of e.results) {
        const n = node(r.id)
        if (!n) continue
        n.position.set(...r.position)
        n.quaternion.set(...r.rotation)
        n.scale.set(...r.scale)
      }
      latest.current.previewTransform?.(e.results)
      invalidate()
      latest.current.ui.setState({ modal: status(m) })
    }
    const finish = (commit: boolean) => {
      const m = modal.current
      if (!m) return
      modal.current = null
      latest.current.previewTransform?.([])
      latest.current.ui.setState({ modal: null })
      latest.current.onDragging(false)
      const changed = m.last && !unchanged(m.state.targets, m.last.results)
      if (m.bones) {
        if (commit && changed && m.pose) latest.current.onPoseCommit?.(m.bones.objectID, m.pose, m.label, m.bones.ikEnd)
        clearLivePose('viewport:modal')
        invalidate()
        return
      }
      if (commit && m.last && (changed || m.held)) latest.current.onCommit(m.last.results, m.label, m.held)
      else {
        for (const [id, o] of m.originals) {
          const n = node(id)
          if (!n) continue
          n.position.copy(o.position)
          n.quaternion.copy(o.quaternion)
          n.scale.copy(o.scale)
        }
        if (m.held) latest.current.onCancelHeld(m.held)
      }
      invalidate()
    }
    const begin = (mode: Mode, ids: string[], options: { held?: string; label?: string; dragConfirm?: boolean } = {}) => {
      if (modal.current || !ids.length) return false
      const targets = targetsOf(ids)
      if (!targets.length) return false
      const originals = new Map(
        targets.map((t) => {
          const n = node(t.id)!
          return [t.id, { position: n.position.clone(), quaternion: n.quaternion.clone(), scale: n.scale.clone() }]
        }),
      )
      modal.current = {
        state: startModal(mode, targets, pointer.current.clone(), view),
        originals,
        dragConfirm: !!options.dragConfirm,
        held: options.held ?? null,
        label: options.label ?? `${modeName[mode]} ${targets.length} 个物件`,
        mods: { snap: false, shift: false },
        last: null,
      }
      latest.current.onDragging(true)
      run()
      return true
    }
    /**
     * Bones: R the modal over the selected bones' nodes, its turn mapped back
     * to stored values (pose/fk.ts); G over the last, a hand or foot solved by
     * IK or the hips moved (pose/ik.ts).
     */
    const beginBones = (objectID: string, keys: readonly string[], mode: 'rotate' | 'grab', dragConfirm = false) => {
      if (modal.current) return false
      const p = shownPosables.getState()[objectID]
      const o = latest.current.scene.objects.find((x) => x.id === objectID)
      if (!p || !o) return false
      scene.updateMatrixWorld(true)
      const posing = posingFor(objectID, o.pose, p.prepared)
      const end = keys.at(-1)
      let started: { targets: Target[]; label: string; bones: NonNullable<ModalRun['bones']> } | null = null
      if (mode === 'rotate') {
        const r = beginBoneEdit(objectID, p, posing, keys)
        if (r) started = { targets: r.targets, label: `旋转 ${r.targets.length} 根骨骼`, bones: { objectID, values: (e) => rotationsOf(boneValues(r.edit, e)) } }
      } else if (end === 'hips') {
        const r = beginHips(objectID, p, posing)
        if (r) started = { targets: r.targets, label: '移动骨盆', bones: { objectID, values: (e) => ({ hips: { position: clampHipsPosition(hipsValue(r.edit, e)) } }) } }
      } else if (end && ikChains[end]) {
        const r = beginIK(objectID, p, posing, end)
        if (r) started = { targets: r.targets, label: `拖动${boneName(end)}`, bones: { objectID, values: (e) => rotationsOf(ikValues(r.edit, e)), ikEnd: end } }
      }
      if (!started) return false
      modal.current = {
        state: startModal(mode, started.targets, pointer.current.clone(), view),
        originals: new Map(),
        dragConfirm,
        held: null,
        label: started.label,
        mods: { snap: false, shift: false },
        last: null,
        bones: started.bones,
      }
      latest.current.onDragging(true)
      run()
      return true
    }
    const lockedView = () => latest.current.ui.getState().preview?.compare?.viewLock
    /** Navigating by hand leaves the camera view, from where it looks now. */
    const leaveCameraView = () => {
      if (latest.current.compositePlate) return
      if (latest.current.ui.getState().cameraView) latest.current.ui.setState({ cameraView: null, viewBack: null })
    }
    const applyButtons = (e: { altKey: boolean; shiftKey: boolean; ctrlKey: boolean }) => {
      if (!controls) return
      if (lockedView() || (latest.current.compositePlate && latest.current.ui.getState().cameraView)) {
        controls.mouseButtons.left = ACTION.NONE
        controls.mouseButtons.middle = ACTION.NONE
        return
      }
      const a = buttonActions({ alt: e.altKey, shift: e.shiftKey, ctrl: e.ctrlKey })
      controls.mouseButtons.left = actionCode[a.left]
      controls.mouseButtons.middle = actionCode[a.middle]
    }

    let down: { x: number; y: number; button: number; shift: boolean; mod: boolean; objectID: string | null; dragging: boolean; bone: string | null } | null = null
    let gesturePointer: number | null = null
    let suppressedPointer: number | null = null
    const cancelGesture = () => {
      const id = gesturePointer
      gesturePointer = null
      down = null
      if (id !== null && el.hasPointerCapture(id)) el.releasePointerCapture(id)
      const p = latest.current
      if (p.ui.getState().boxing) p.ui.setState({ boxing: false })
      p.setBox(null)
      finish(false)
      clearLivePose('viewport:modal')
    }
    const hasLeftGesture = () => down?.button === 0 || modal.current?.dragConfirm === true
    const cancelByRightButton = (pointerID: number | null) => {
      suppressedPointer = pointerID
      cancelGesture()
    }

    const handle = latest.current.handle
    handle.current = {
      pickObjectForPoseDrop: (x, y) => {
        const r = rect()
        if (x < r.left || x >= r.right || y < r.top || y >= r.bottom) return null
        const shown = shownIn(latest.current.scene.objects)
        const nearest = (surfaceOnly: boolean) => {
          aimAt(x, y, surfaceOnly)
          for (const hit of raycaster.intersectObjects(scene.children, true)) {
            const id = objectOf(hit.object)
            if (id && shown(id)) return { id, distance: hit.distance }
          }
          return null
        }
        const hit = nearest(false)
        const { ui, scene: displayed } = latest.current
        if (displayOf(ui.getState(), displayed.render) !== 'wireframe') return hit?.id ?? null
        // The wire look draws edges, but its posed surfaces still occlude.
        const surface = nearest(true)
        return surface && (!hit || surface.distance < hit.distance) ? surface.id : hit?.id ?? null
      },
      poseThumbnailView: (id) => {
        const object = node(id)
        object?.updateWorldMatrix(true, false)
        const view = get().camera as PerspectiveCamera | OrthographicCamera
        view.updateWorldMatrix(true, false)
        const copy = view.clone()
        view.getWorldPosition(copy.position)
        view.getWorldQuaternion(copy.quaternion)
        copy.updateMatrixWorld(true)
        return { viewportCamera: copy, objectWorldMatrix: object?.matrixWorld.clone().multiply(new Matrix4().makeRotationFromQuaternion(docToView)) }
      },
      objectNode: node,
      cancelPointerGesture: cancelGesture,
      startTransform: (mode, ids, options) => begin(mode, ids, options),
      startBoneTransform: (objectID, keys, mode) => beginBones(objectID, keys, mode),
      modalAction: (action) => {
        const m = modal.current
        if (!m) return
        if (action === 'confirm') return finish(true)
        if (action === 'cancel') return cancelGesture()
        if (action === 'grab' || action === 'rotate' || action === 'scale') {
          // Bones keep the modal they began with: R turns, G is IK's or the hips'.
          if (m.bones) return
          if (m.state.mode !== action) m.state = switchMode(m.state, action, pointer.current)
        } else {
          const letter = action.slice(-1)
          const axis = ['x', 'y', 'z'].indexOf(letter)
          if (axis < 0) return
          const plane = action === `plane-${letter}`
          if (!plane && action !== `axis-${letter}`) return
          m.state = cycleConstraint(m.state, axis as Axis, plane)
        }
        run()
      },
      modalNumeric: (e) => {
        const m = modal.current
        if (!m) return false
        const next = numericKey(m.state.numeric, e)
        if (!next) return false
        m.state = { ...m.state, numeric: next }
        run()
        return true
      },
      modifiers: (e) => {
        applyButtons(e)
        const m = modal.current
        if (!m) return
        const snap = latest.current.mac ? e.metaKey : e.ctrlKey
        m.mods = { snap, shift: e.shiftKey }
        m.state = setPrecision(m.state, pointer.current, e.shiftKey && !snap)
        run()
      },
      groundPoint: (at) => {
        const r = rect()
        if (at && at.x >= r.left && at.x <= r.right && at.y >= r.top && at.y <= r.bottom) {
          raycaster.setFromCamera(ndc(at.x, at.y), camera)
          const hit = raycaster.ray.intersectPlane(new Plane(new Vector3(0, 0, 1), 0), new Vector3())
          if (hit && hit.length() < 5000) return positionToDoc([hit.x, hit.y, 0])
        }
        const t = controls ? controls.getTarget(new Vector3()) : new Vector3()
        return positionToDoc([t.x, t.y, 0])
      },
      pointer: () => ({ x: pointer.current.x, y: pointer.current.y }),
      faceUnderPointer: () => {
        const r = rect()
        const { x, y } = pointer.current
        return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom ? faceAt(x, y) : null
      },
      setView: (dir) => {
        if (!controls || lockedView()) return
        leaveCameraView()
        const target = controls.getTarget(new Vector3())
        const distance = Math.max(1, camera.position.distanceTo(target))
        // Looking straight down needs a tiny offset or the up vector flips;
        // from the front side, so +Y points up the screen as in Blender.
        const d = new Vector3(dir[0], dir[1] - (Math.abs(dir[2]) === 1 ? 1e-4 : 0), dir[2]).normalize()
        void controls.setLookAt(target.x + d.x * distance, target.y + d.y * distance, target.z + d.z * distance, target.x, target.y, target.z, true)
      },
      toggleOrtho: () => {
        const next = !latest.current.ui.getState().ortho
        if (!lockedView()) latest.current.ui.setState({ ortho: next })
        return lockedView()?.ortho ?? next
      },
      surfaceAt: (at) => {
        const r = rect()
        if (at.x < r.left || at.x > r.right || at.y < r.top || at.y > r.bottom) return null
        aimRay(ndc(at.x, at.y, r), r, true)
        const byID = objectsByID()
        const canPick = pickableIn(latest.current.scene.objects)
        accelerateModels(scene, (id) => byID.get(id)?.kind === 'model_instance')
        for (const hit of raycaster.intersectObjects(scene.children, true)) {
          if (ghostOf(hit.object)) continue
          const id = objectOf(hit.object)
          const o = id ? byID.get(id) : undefined
          if (!o || !canPick(o.id) || (o.kind !== 'primitive' && o.kind !== 'model_instance')) continue
          const slot: unknown = hit.object.userData.slot
          return { objectID: o.id, slot: typeof slot === 'string' ? slot : null }
        }
        return null
      },
      snapAt: (at, model) => {
        const r = rect()
        const hits: Hit[] = []
        let ray: Ray | null = null
        if (at && at.x >= r.left && at.x <= r.right && at.y >= r.top && at.y <= r.bottom) {
          aimRay(ndc(at.x, at.y, r), r, true)
          const byID = objectsByID()
          const shown = shownIn(latest.current.scene.objects)
          const surface = (id: string | null) => {
            const o = id ? byID.get(id) : undefined
            return !!o && shown(o.id) && (o.kind === 'primitive' || o.kind === 'model_instance')
          }
          accelerateModels(scene, (id) => byID.get(id)?.kind === 'model_instance')
          const normal = new Vector3()
          for (const hit of raycaster.intersectObjects(scene.children, true)) {
            if (!hit.face || ghostOf(hit.object) || !surface(objectOf(hit.object))) continue
            normal.copy(hit.face.normal).applyNormalMatrix(new Matrix3().getNormalMatrix(hit.object.matrixWorld)).normalize()
            if (normal.dot(raycaster.ray.direction) > 0) normal.negate()
            hits.push({ point: positionToDoc(hit.point.toArray()), normal: positionToDoc(normal.toArray()) })
          }
          ray = { origin: positionToDoc(raycaster.ray.origin.toArray()), direction: positionToDoc(raycaster.ray.direction.toArray()) }
        }
        const t = controls ? controls.getTarget(new Vector3()) : new Vector3()
        return snap({ hits, ray, mount: model.mount, bounds: model.bounds, fallback: positionToDoc([t.x, t.y, 0]) })
      },
      centrePoint: () => {
        aimRay(new Vector2(0, 0), rect(), true)
        const byID = objectsByID()
        const shown = shownIn(latest.current.scene.objects)
        for (const hit of raycaster.intersectObjects(scene.children, true)) {
          // A volume's bounds are lines in the air: a new object lands on what is behind them.
          const id = objectOf(hit.object)
          const o = id ? byID.get(id) : undefined
          if (o && shown(o.id) && o.kind !== 'volume') return positionToDoc(hit.point.toArray())
        }
        const ahead = camera.getWorldPosition(new Vector3()).addScaledVector(camera.getWorldDirection(new Vector3()), 3)
        return positionToDoc(ahead.toArray())
      },
      captureViewLock: () => {
        const locked = lockedView()
        if (locked) return locked
        if (!controls || controls.camera !== camera) return null
        const view = camera as PerspectiveCamera | OrthographicCamera
        const { width: viewWidth, height: viewHeight } = get().size
        if (!viewWidth || !viewHeight) return null
        const { cameraView } = latest.current.ui.getState()
        const base = {
          position: view.position.toArray(), quaternion: view.quaternion.toArray(),
          target: controls.getTarget(new Vector3(), false).toArray(),
          zoom: view.zoom, viewWidth, viewHeight, cameraView, cameraMissingInBefore: false,
        }
        if ('isOrthographicCamera' in view) {
          return { ...base, ortho: true, left: view.left, right: view.right, top: view.top, bottom: view.bottom }
        }
        const framing = cameraView ? cameraFraming(latest.current.scene, cameraView) : null
        return {
          ...base, ortho: false, fov: view.fov, aspect: view.aspect,
          ...(framing && !('error' in framing) ? { framingFov: framing.fov, framingAspect: framing.width / framing.height, photoCenter: framing.photoCenter } : {}),
        }
      },
      viewPose: () => {
        camera.updateMatrixWorld()
        const q = viewToDoc.clone().multiply(camera.getWorldQuaternion(new Quaternion()))
        return { position: positionToDoc(camera.getWorldPosition(new Vector3()).toArray()), rotation: [q.x, q.y, q.z, q.w] }
      },
      frame: (ids) => {
        if (!controls || lockedView()) return
        leaveCameraView()
        const bounds = new Box3()
        for (const id of ids) {
          const n = node(id)
          // A merged model geometry bounds as its parts did (render/pieces.ts).
          if (n) expandByPieces(bounds, n)
        }
        if (!bounds.isEmpty()) void controls.fitToBox(bounds, true, { paddingTop: 0.5, paddingBottom: 0.5, paddingLeft: 0.5, paddingRight: 0.5 })
      },
    }

    const onPointerDown = (e: PointerEvent) => {
      pointer.current.set(e.clientX, e.clientY)
      if (e.button === 2 && hasLeftGesture()) {
        e.preventDefault()
        e.stopImmediatePropagation()
        return cancelByRightButton(gesturePointer ?? e.pointerId)
      }
      // A fresh press may follow a release outside the canvas.
      if (suppressedPointer === e.pointerId) {
        if ((e.buttons & 3) === 3) return
        suppressedPointer = null
      }
      if (modal.current) {
        e.preventDefault()
        e.stopImmediatePropagation()
        if (e.button === 0) {
          finish(true)
          cancelGesture()
        }
        if (e.button === 2) {
          cancelByRightButton(e.pointerId)
        }
        return
      }
      const p = latest.current
      const state = p.ui.getState()
      if (e.button === 0 && state.showOverlays) {
        const r = rect()
        const q = camera.quaternion
        const head = axisHeadAt(
          { x: e.clientX, y: e.clientY },
          { x: r.right - axisWidget.margin, y: r.top + axisWidget.margin },
          { right: new Vector3(1, 0, 0).applyQuaternion(q), up: new Vector3(0, 1, 0).applyQuaternion(q), toViewer: new Vector3(0, 0, 1).applyQuaternion(q) },
        )
        if (head) {
          e.preventDefault()
          e.stopImmediatePropagation()
          p.handle.current?.setView(head)
          return
        }
      }
      applyButtons(e)
      if (e.button === 1 || (e.button === 0 && e.altKey) || gesturePointer !== null) return
      if (e.button === 0 && (gizmo.current?.axis || p.readOnly || state.preview)) return
      if (e.button !== 0 && e.button !== 2) return
      const inside = !!(state.faceEdit || state.poseMode)
      const hit = e.button === 0 && !inside ? objectAt(e.clientX, e.clientY) : null
      down = {
        x: e.clientX, y: e.clientY, button: e.button, shift: e.shiftKey, mod: p.mac ? e.metaKey : e.ctrlKey,
        objectID: !p.composition?.editing && p.compositePlate && !e.metaKey && !e.ctrlKey ? targetForScene(p.scene.objects,hit)?.id ?? hit : hit,
        bone: e.button === 0 && state.poseMode ? boneAt(e.clientX, e.clientY) : null,
        dragging: false,
      }
      gesturePointer = e.pointerId
      el.setPointerCapture(e.pointerId)
    }
    const onPointerMove = (e: PointerEvent) => {
      if (gesturePointer !== null && e.pointerId !== gesturePointer) return
      // Pointer Events reports additional mouse buttons through buttons on move.
      if (hasLeftGesture() && (e.buttons & 2) !== 0) return cancelByRightButton(gesturePointer ?? e.pointerId)
      pointer.current.set(e.clientX, e.clientY)
      const m = modal.current
      if (m) {
        const snap = latest.current.mac ? e.metaKey : e.ctrlKey
        if (snap !== m.mods.snap || e.shiftKey !== m.mods.shift) {
          m.mods = { snap, shift: e.shiftKey }
          m.state = setPrecision(m.state, pointer.current, e.shiftKey && !snap)
        }
        run()
        return
      }
      if (!down) return
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y) > dragThreshold
      if (down.button !== 0 || (!down.dragging && !moved)) {
        if (moved) down.dragging = true
        return
      }
      const p = latest.current
      const state = p.ui.getState()
      if (p.readOnly || state.preview) return cancelGesture()
      const pm = state.poseMode
      if (pm) {
        if (down.dragging) return
        down.dragging = true
        const { bone, x, y } = down
        const rig = shownPosables.getState()[pm.objectID]
        let targets: readonly string[] = []
        let mode: 'rotate' | 'grab' = 'grab'
        if (state.poseTool === 'fk' && bone) {
          mode = 'rotate'
          targets = pm.selected.includes(bone) ? pm.selected : [bone]
          if (!pm.selected.includes(bone)) p.onBonePick?.(bone, false)
        } else if (state.poseTool === 'hips' && (bone === 'hips' || pm.selected.includes('hips')) && rig?.prepared && rig.mapping.hips) {
          targets = ['hips']
          p.onBonePick?.('hips', false)
        } else if (bone && canIKFor(rig, bone) && (state.poseTool === 'ik' || (state.poseTool === 'select' && pm.selected.includes(bone)))) {
          targets = [bone]
          if (state.poseTool === 'ik') p.onBonePick?.(bone, false)
        } else if (state.poseTool === 'ik') {
          p.onToolHint?.('拖动具有完整 IK 链的手或脚')
        }
        if (targets.length) {
          pointer.current.set(x, y)
          beginBones(pm.objectID, targets, mode, true)
          pointer.current.set(e.clientX, e.clientY)
          run()
        }
        return
      }
      if (state.faceEdit && state.faceTool === 'linked') {
        down.dragging = true
        return
      }
      if (!down.dragging) {
        down.dragging = true
        if (!state.faceEdit && p.tool === 'tweak' && down.objectID) {
          const sel = state.selection
          const locked = lockedIn(p.scene.objects)
          const ids = (sel.selected.includes(down.objectID) ? topmost(sel.selected, p.scene.objects) : [down.objectID]).filter((id) => !locked(id))
          if (!sel.selected.includes(down.objectID)) p.onPick(down.objectID, false)
          if(p.composition?.editing){
            const owner=p.composition.active
            const picked=owner&&p.composition.entry?.subject?.rig?.parts.find((part,i)=>componentID(owner.id,part,i)===down?.objectID)
            if (picked?.locked || (!picked && !p.composition.links.some(o => o.id === down?.objectID))) return
          }
          if (!ids.length) return
          pointer.current.set(down.x, down.y)
          begin('grab', ids, { dragConfirm: true })
          pointer.current.set(e.clientX, e.clientY)
          run()
          return
        }
        p.ui.setState({ boxing: true })
      }
      p.setBox({ x0: down.x, y0: down.y, x1: e.clientX, y1: e.clientY })
    }
    const finishBox = (e: PointerEvent, d: NonNullable<typeof down>) => {
      const p = latest.current
      const a = ndc(d.x, d.y)
      const b = ndc(e.clientX, e.clientY)
      const mode = d.shift ? 'add' : d.mod ? 'subtract' : 'set'
      const edit = p.ui.getState().faceEdit
      if (edit) {
        const n = node(edit.objectID)
        if (n && p.faceMeshes) p.onFaceBox?.(boxTriangles(p.faceMeshes, meshWorld(n), camera, { x0: a.x, y0: a.y, x1: b.x, y1: b.y }), mode)
        p.ui.setState({ boxing: false })
        p.setBox(null)
        return
      }
      const selector = new SelectionBox(camera, scene)
      const canPick = pickableIn(p.scene.objects)
      const ids = new Set<string>()
      for (const hit of selector.select(new Vector3(a.x, a.y, 0.5), new Vector3(b.x, b.y, 0.5))) {
        const id = objectOf(hit)
        if (id && (p.composition?.editing ? id.startsWith('proxy:') || p.composition.links.some(o=>o.id===id) : canPick(id))) ids.add(id)
      }
      p.onBox([...ids], mode)
      p.ui.setState({ boxing: false })
      p.setBox(null)
    }
    const onPointerUp = (e: PointerEvent) => {
      if (suppressedPointer === e.pointerId) {
        if (e.buttons === 0) suppressedPointer = null
        return
      }
      const d = down
      if (!d || gesturePointer !== e.pointerId || d.button !== e.button) return
      gesturePointer = null
      down = null
      if (modal.current) {
        if (modal.current.dragConfirm) finish(true)
        return
      }
      const p = latest.current
      const state = p.ui.getState()
      const dragged = d.dragging || Math.hypot(e.clientX - d.x, e.clientY - d.y) > dragThreshold
      if (d.button === 0) {
        if (state.boxing) finishBox(e, d)
        else if (!dragged && !p.readOnly && !state.preview) {
          if (state.poseMode) p.onBonePick?.(d.bone, d.shift)
          else if (state.faceEdit) {
            if (state.faceTool !== 'box') p.onFacePick?.(faceAt(e.clientX, e.clientY), d.shift, state.faceTool === 'linked')
          } else p.onPick(d.objectID, d.shift)
        }
      } else if (!dragged) {
        const { clientX: x, clientY: y } = e
        if (p.readOnly || state.preview) return p.onContextMenu(x, y, 'view')
        if (state.poseMode) {
          const bone = boneAt(x, y)
          if (bone && !state.poseMode.selected.includes(bone)) p.onBonePick?.(bone, false)
          return p.onContextMenu(x, y, 'pose')
        }
        if (state.faceEdit) return p.onContextMenu(x, y, 'face')
        const id = objectAt(x, y)
        if(p.composition?.editing)p.onPick(id,false)
        p.onContextMenu(x, y, id ? 'object' : 'add', id ?? undefined)
      }
    }
    const onPointerCancel = (e: PointerEvent) => {
      if (e.pointerId === gesturePointer || (gesturePointer === null && modal.current && e.type === 'pointercancel')) cancelGesture()
    }
    const ui = latest.current.ui
    const unsubscribe = ui.subscribe((next, prev) => {
      if (modeOf(next) !== modeOf(prev) || next.faceEdit?.objectID !== prev.faceEdit?.objectID ||
          next.poseMode?.objectID !== prev.poseMode?.objectID || next.poseMode?.model !== prev.poseMode?.model ||
          next.poseTool !== prev.poseTool || next.faceTool !== prev.faceTool || (!prev.preview && next.preview)) {
        if (down || modal.current) cancelGesture()
      }
    })
    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault()
      if (e.button === 2 && hasLeftGesture()) cancelByRightButton(gesturePointer)
    }
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      if (!controls || modal.current || lockedView()) return
      leaveCameraView()
      const sample: WheelSample = { deltaX: e.deltaX, deltaY: e.deltaY, deltaMode: e.deltaMode, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey, t: e.timeStamp }
      samples.current = [...samples.current.filter((s) => sample.t - s.t < 400), sample].slice(-12)
      const ui = latest.current.ui
      const guess = classifyWheel(samples.current)
      if (guess && guess !== ui.getState().guessed) ui.setState({ guessed: guess })
      const device = resolveDevice(ui.getState().device, ui.getState().guessed)
      const a = wheelAction(sample, device)
      const isOrtho = (camera as OrthographicCamera).isOrthographicCamera === true
      if (a.kind === 'dolly') {
        const k = e.ctrlKey ? 0.01 : 0.0015
        if (isOrtho) void controls.zoom(-a.amount * k * (camera as OrthographicCamera).zoom, false)
        else void controls.dolly(-a.amount * k * Math.max(1, controls.distance), false)
      } else if (a.kind === 'orbit') {
        const [azimuth, polar] = orbitAngles(a.dx, a.dy)
        void controls.rotate(azimuth, polar, false)
      } else {
        const k = (isOrtho ? 1 / (camera as OrthographicCamera).zoom : controls.distance * 0.0015)
        void controls.truck(a.dx * k, a.dy * k, false)
      }
      // A move without transition raises no event, and the viewport only
      // renders on demand: without this the view waits for the next click.
      invalidate()
    }
    // Safari reports trackpad pinches as gesture events.
    let gestureScale = 1
    const onGestureStart = (e: Event) => {
      e.preventDefault()
      gestureScale = 1
    }
    const onGestureChange = (e: Event) => {
      e.preventDefault()
      const scale = (e as Event & { scale: number }).scale
      if (!controls || lockedView()) return
      const step = scale / gestureScale
      gestureScale = scale
      const isOrtho = (camera as OrthographicCamera).isOrthographicCamera === true
      if (isOrtho) void controls.zoom((step - 1) * (camera as OrthographicCamera).zoom, false)
      else void controls.dolly((step - 1) * Math.max(1, controls.distance), false)
      invalidate()
    }
    el.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('pointermove', onPointerMove)
    el.addEventListener('pointerup', onPointerUp)
    el.addEventListener('pointercancel', onPointerCancel)
    el.addEventListener('lostpointercapture', onPointerCancel)
    el.addEventListener('contextmenu', onContextMenu)
    el.addEventListener('wheel', onWheel, { passive: false })
    el.addEventListener('gesturestart', onGestureStart)
    el.addEventListener('gesturechange', onGestureChange)
    return () => {
      el.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('pointermove', onPointerMove)
      el.removeEventListener('pointerup', onPointerUp)
      el.removeEventListener('pointercancel', onPointerCancel)
      el.removeEventListener('lostpointercapture', onPointerCancel)
      unsubscribe()
      el.removeEventListener('contextmenu', onContextMenu)
      el.removeEventListener('wheel', onWheel)
      el.removeEventListener('gesturestart', onGestureStart)
      el.removeEventListener('gesturechange', onGestureChange)
      if (down || modal.current) cancelGesture()
      handle.current = null
    }
  }, [camera, scene, gl, controls, invalidate, get, props.readOnly])
  return null
}

/** The gizmo, read on pointer down: a press on its axes is not a selection click. */
const gizmo: { current: (Object3D & { axis: string | null }) | null } = { current: null }

/** Move / rotate / scale gizmo on a proxy at the selection's midpoint. */
function Gizmo({
  component,preview,
  tool,
  scene,
  ui,
  ids,
  mac,
  onCommit,
  onDragging,
}: {
  preview?: (results: LocalTransform[]) => void
  component?:string
  tool: Tool
  scene: EvaluatedScene
  ui: EditorStore
  ids: string[]
  mac: boolean
  onCommit: ViewportProps['onCommit']
  onDragging: ViewportProps['onDragging']
}) {
  const { scene: three, invalidate, get } = useThree()
  const proxy = useMemo(() => new Object3D(), [])
  const [snap, setSnap] = useState(false)
  const draggingRef = useRef<{ targets: Target[]; start: Matrix4 } | null>(null)
  const reportDragging = useRef(onDragging)
  reportDragging.current = onDragging
  const endDrag = useCallback(() => {
    const drag = draggingRef.current
    if (!drag) return null
    draggingRef.current = null
    reportDragging.current(false)
    return drag
  }, [])
  useEffect(() => () => {
    if (!endDrag()) return
    // Drei restores its default controls on pointerup. A detached handle
    // never gets that event, including when an ordinary history preview opens.
    const controls = get().controls
    if (controls instanceof CameraControlsImpl) controls.enabled = !ui.getState().preview?.compare
  }, [endDrag, get, ui])
  const byID = useMemo(() => new Map(scene.objects.map((o) => [o.id, o])), [scene.objects])
  const locked = useMemo(() => lockedIn(scene.objects), [scene.objects])
  const movable = ids.filter((id) => id===component||byID.has(id) && !locked(id))
  useEffect(() => {
    const key = (e: KeyboardEvent) => setSnap(mac ? e.metaKey : e.ctrlKey)
    window.addEventListener('keydown', key)
    window.addEventListener('keyup', key)
    return () => {
      window.removeEventListener('keydown', key)
      window.removeEventListener('keyup', key)
    }
  }, [mac])
  useEffect(() => {
    if (draggingRef.current) return
    three.updateMatrixWorld(true)
    const center = new Vector3()
    let n = 0
    for (const id of movable) {
      const o = three.getObjectByName(id)
      if (o) {
        center.add(new Vector3().setFromMatrixPosition(o.matrixWorld))
        n++
      }
    }
    if (n) proxy.position.copy(center.divideScalar(n))
    proxy.quaternion.identity()
    proxy.scale.set(1, 1, 1)
    proxy.updateMatrixWorld(true)
    invalidate()
  })
  if (!movable.length) return null
  const mode = tool === 'move' ? 'translate' : tool === 'rotate' ? 'rotate' : 'scale'
  return (
    <>
      <primitive object={proxy} />
      <TransformControls
        // React calls this with null on unmount, which clears it.
        ref={(c) => {
          gizmo.current = c as unknown as (Object3D & { axis: string | null }) | null
          // The gizmo is drawn by the overlay pass, on its own layer; its picking has to look there.
          ;(c as unknown as { raycaster: Raycaster } | null)?.raycaster.layers.enable(OVERLAY_LAYER)
        }}
        object={proxy}
        mode={mode}
        space="world"
        translationSnap={snap ? 1 : null}
        rotationSnap={snap ? (5 * Math.PI) / 180 : null}
        scaleSnap={snap ? 0.1 : null}
        onMouseDown={() => {
          if (draggingRef.current) return
          three.updateMatrixWorld(true)
          draggingRef.current = {
            start: proxy.matrixWorld.clone(),
            targets: movable
              .map((id) => three.getObjectByName(id))
              .filter((o): o is Object3D => !!o)
              .map((o) => ({ id: o.name, world: o.matrixWorld.clone(), parentWorld: o.parent?.matrixWorld.clone() ?? new Matrix4() })),
          }
          reportDragging.current(true)
        }}
        onObjectChange={() => {
          const d = draggingRef.current
          if (!d) return
          proxy.updateMatrixWorld(true)
          const delta = proxy.matrixWorld.clone().multiply(d.start.clone().invert())
          const changes = d.targets.map(t => localFromWorld(t, delta.clone().multiply(t.world)))
          for (const r of changes) {
            const o = three.getObjectByName(r.id)
            if (!o) continue
            o.position.set(...r.position)
            o.quaternion.set(...r.rotation)
            o.scale.set(...r.scale)
          }
          preview?.(changes)
          invalidate()
        }}
        onMouseUp={() => {
          preview?.([])
          const d = endDrag()
          if (!d) return
          proxy.updateMatrixWorld(true)
          const delta = proxy.matrixWorld.clone().multiply(d.start.clone().invert())
          const results = d.targets.map((t) => localFromWorld(t, delta.clone().multiply(t.world)))
          if (!unchanged(d.targets, results)) onCommit(results, `${tool === 'move' ? '移动' : tool === 'rotate' ? '旋转' : '缩放'} ${results.length} 个物件`, null)
        }}
      />
    </>
  )
}

/**
 * The camera view (0): the viewport stands where the camera stands and widens
 * its field of view so the camera's picture fills 90% of it. Navigating by
 * hand leaves it from where it looks; 0 again goes back to the view it was
 * entered from. Editing the camera moves the view along. Roll is not
 * followed: the view keeps Z up.
 */
function CameraViewRig({ scene, ui }: { scene: EvaluatedScene; ui: EditorStore }) {
  const id = useStore(ui, (s) => s.cameraView)
  const lock = useStore(ui, (s) => s.preview?.compare?.viewLock)
  const { camera, size, invalidate } = useThree()
  const controls = useThree((s) => s.controls) as CameraControlsImpl | null
  const framing = useMemo(() => (id ? cameraFraming(scene, id) : null), [scene, id])
  const zoomBack = useRef<number | null>(null)
  useLayoutEffect(() => {
    if (!lock || !controls || controls.camera !== camera || !size.width || !size.height) return
    const view = camera as PerspectiveCamera | OrthographicCamera
    const sameSize = size.width === lock.viewWidth && size.height === lock.viewHeight
    let zoom = lock.zoom
    if (lock.ortho && 'isOrthographicCamera' in view) {
      view.left = sameSize ? lock.left : -size.width / 2
      view.right = sameSize ? lock.right : size.width / 2
      view.top = sameSize ? lock.top : size.height / 2
      view.bottom = sameSize ? lock.bottom : -size.height / 2
      if (!sameSize) zoom *= size.height / lock.viewHeight
    } else if (!lock.ortho && 'isPerspectiveCamera' in view) {
      view.aspect = sameSize ? lock.aspect : size.width / size.height
      view.fov = !sameSize && lock.framingFov !== undefined && lock.framingAspect !== undefined
        ? cameraViewFov(lock.framingFov, lock.framingAspect, view.aspect) : lock.fov
    } else return
    controls.stop()
    void controls.setLookAt(...lock.position, ...lock.target, false)
    void controls.zoomTo(zoom, false)
    view.zoom = zoom
    if (!lock.ortho && 'isPerspectiveCamera' in view) {
      const frame = frameBox({ width: size.width, height: size.height }, lock.framingAspect ?? view.aspect)
      setPhotoCenter(view, lock.photoCenter, frame.width / size.width, frame.height / size.height)
    } else view.updateProjectionMatrix()
    controls.update(0)
    view.updateMatrixWorld()
    invalidate()
  }, [lock, camera, controls, invalidate, size.width, size.height])
  useFrame(() => {
    if (!lock) {
      // A look-at target alone cannot represent roll. Restore the authored
      // pose after orbit controls have updated, before picking and rendering.
      if (!framing || 'error' in framing || !id || ui.getState().cameraView !== id) return
      camera.position.fromArray(framing.position)
      camera.quaternion.fromArray(framing.quaternion)
      camera.updateMatrixWorld()
      return
    }
    // Controls convert the pose through spherical coordinates each frame.
    // Use the captured transform after their update so the matrices match.
    camera.position.fromArray(lock.position)
    camera.quaternion.fromArray(lock.quaternion)
    camera.updateMatrixWorld()
  }, -0.5)
  // Sync in the same commit as SceneObjects / SkinnedModel so playback never renders
  // an intermediate frame with new object transforms and the previous frame's camera,
  // and update(0) settles CameraControls outside useFrame so it does not trigger a
  // redundant redraw on the next vsync.
  useLayoutEffect(() => {
    if (lock || !id) return
    if (!framing || 'error' in framing) {
      ui.setState({ cameraView: null })
      return
    }
    // Before the switch to perspective, so an orthographic view comes back as one.
    if (controls && !ui.getState().viewBack) ui.setState({ viewBack: viewOf(controls, camera) })
    if (ui.getState().ortho) {
      ui.setState({ ortho: false })
      return
    }
    const persp = camera as PerspectiveCamera
    if (!controls || !persp.isPerspectiveCamera || controls.camera !== camera) return
    const position = new Vector3().fromArray(framing.position)
    const forward = new Vector3(0, 0, -1).applyQuaternion(new Quaternion().fromArray(framing.quaternion))
    const target = position.clone().addScaledVector(forward, Math.max(framing.optics?.focusM ?? 5, 1))
    void controls.setLookAt(position.x, position.y, position.z, target.x, target.y, target.z, false)
    persp.fov = cameraViewFov(framing.fov, framing.width / framing.height, size.width / Math.max(size.height, 1))
    const frame = frameBox({ width: size.width, height: size.height }, framing.width / framing.height)
    setPhotoCenter(persp, framing.photoCenter, frame.width / Math.max(1, size.width), frame.height / Math.max(1, size.height))
    controls.update(0)
    persp.position.copy(position)
    persp.quaternion.fromArray(framing.quaternion)
    persp.updateMatrixWorld()
    invalidate()
  }, [lock, id, framing, camera, controls, size.width, size.height, ui, invalidate])
  useEffect(() => {
    if (lock || !controls || !id) return
    const leave = () => ui.setState({ cameraView: null, viewBack: null })
    controls.addEventListener('controlstart', leave)
    return () => controls.removeEventListener('controlstart', leave)
  }, [lock, controls, id, ui])
  // Leaving by 0 (or the camera going away) eases back to the view it came from.
  useEffect(() => {
    const back = ui.getState().viewBack
    if (lock || id || !controls || !back) return
    ui.setState({ viewBack: null })
    const [px, py, pz] = back.position
    const [tx, ty, tz] = back.target
    if (back.ortho) {
      // OrthoSwitch carries where the view ends to the new camera; the zoom follows once the controls drive it.
      void controls.setLookAt(px, py, pz, tx, ty, tz, false)
      zoomBack.current = back.zoom
      ui.setState({ ortho: true })
    } else {
      void controls.setLookAt(px, py, pz, tx, ty, tz, true)
    }
    invalidate()
  }, [lock, id, controls, ui, invalidate])
  useEffect(() => {
    const zoom = zoomBack.current
    if (lock || zoom === null || !controls || controls.camera !== camera || !(camera as OrthographicCamera).isOrthographicCamera) return
    zoomBack.current = null
    void controls.zoomTo(zoom, false)
    invalidate()
  }, [lock, camera, controls, invalidate])
  useEffect(() => {
    const persp = camera as PerspectiveCamera
    if (lock || id || !persp.isPerspectiveCamera) return
    persp.fov = freeFov
    setPhotoCenter(persp)
    invalidate()
  }, [lock, id, camera, invalidate])
  return null
}

const guideNames: Record<Guide, string> = { thirds: '三分线', golden: '黄金分割', diagonals: '对角线', center: '中心十字' }

/** Lines of each guide in a 0–1 frame. */
const guideLines: Record<Guide, [number, number, number, number][]> = {
  thirds: [[1 / 3, 0, 1 / 3, 1], [2 / 3, 0, 2 / 3, 1], [0, 1 / 3, 1, 1 / 3], [0, 2 / 3, 1, 2 / 3]],
  golden: [[0.382, 0, 0.382, 1], [0.618, 0, 0.618, 1], [0, 0.382, 1, 0.382], [0, 0.618, 1, 0.618]],
  diagonals: [[0, 0, 1, 1], [1, 0, 0, 1]],
  center: [[0.47, 0.5, 0.53, 0.5], [0.5, 0.47, 0.5, 0.53]],
}

type Size = { width: number; height: number }

/** The camera view's frame: the camera's picture in 90% of the viewport (cameraViewFov's fill). */
function frameBox(size: Size, aspect: number) {
  const viewAspect = size.width / Math.max(size.height, 1)
  const height = viewAspect >= aspect ? size.height * 0.9 : (size.width * 0.9) / aspect
  const width = height * aspect
  return { left: (size.width - width) / 2, top: (size.height - height) / 2, width, height }
}

// While the photo passes fill the camera gate, keep the same interactive
// three scene, picking and transform gizmo. Only helpers draw over the gate.
function CompositionHelpers({ show }: { show: boolean }) {
  const invalidate = useThree(s => s.invalidate)
  useLayoutEffect(() => { invalidate() }, [invalidate, show])
  useFrame(({ gl, scene, camera, size, viewport }) => {
    const renderer = gpuOf(gl).renderer
    const saved = camera.layers.mask
    const background = scene.background
    const auto = renderer.autoClear
    try {
      gizmo.current?.traverse(o => o.layers.set(OVERLAY_LAYER))
      camera.layers.set(OVERLAY_LAYER)
      if (show) camera.layers.enable(ASIDE_LAYER)
      scene.background = null
      renderer.autoClear = true
      renderer.setClearColor(0x000000, 0)
      renderer.setPixelRatio(viewport.dpr)
      renderer.setSize(size.width, size.height, false)
      renderer.render(scene, camera)
    } finally {
      renderer.autoClear = auto
      scene.background = background
      camera.layers.mask = saved
    }
  }, 1)
  return null
}

/**
 * Draws the viewport through the renderer render_view and the exports use
 * (design「导出渲染」): AO always; in the camera view of a camera with depth
 * of field, its blur while 景深预览 is on, live as the scene changes; the
 * rendered shading at the scene's exposure. The grid stays out of the AO and
 * the gizmo is drawn on top, sharp. In wireframe there are no surfaces to
 * shade: the scene is drawn as it is.
 */
function LookView({ scene, sourceScene, ui, grid, display, capture }: { scene: EvaluatedScene; sourceScene?: Scene; ui: EditorStore; grid: RefObject<Object3D | null>; display: DisplayMode; capture?: MutableRefObject<CaptureViewport | null> }) {
  const wire = display === 'wireframe'
  const ortho = useStore(ui, (s) => s.preview?.compare?.viewLock.ortho ?? s.ortho)
  const playing = useStore(ui, (s) => s.playing)
  const engine = effectiveEngine(engineOf(scene.render), display, !ortho)
  const { gl, scene: three, camera, invalidate } = useThree()
  const screenshot = useRef<FrameCapture | null>(null)
  useEffect(() => {
    const next = new FrameCapture(invalidate)
    screenshot.current = next
    if (capture) capture.current = next.request
    return () => {
      next.cancel()
      screenshot.current = null
      if (capture) capture.current = null
    }
  }, [capture, invalidate])
  const id = useStore(ui, (s) => s.cameraView)
  const timelineFrame = useStore(ui, (s) => s.frame)
  const playbackTick = useStore(ui, (s) => s.playbackTick)
  const preview = useStore(ui, (s) => s.dofPreview)
  // The camera view at the camera's own exposure whether or not the depth of field is previewed (framing below is only then).
  const viewed = id ? scene.objects.find((o) => o.id === id)?.camera : undefined
  const viewer = viewed ? cameraExposure(viewed) : undefined
  const viewerKey = JSON.stringify(viewer)
  const lit = display === 'rendered'
  const renderer = useRef<SceneRenderer | null>(null)
  useEffect(() => {
    const r = new SceneRenderer(gpuOf(gl), three, camera, { aside: () => [grid.current], top: () => [gizmo.current] }, invalidate)
    renderer.current = r
    // The world-space layer's state for the render panel: off and why at once, the rest as the lit look syncs it.
    const base = r.trace()
    ui.setState({ trace: initialViewportTrace(base.state) })
    // Only when what the panel shows changes (RenderPanel traceNote: the state, why it is off, the tier): not the
    // counts a large scene's preparing moves through, each of which would draw the whole editor again.
    const shown = (t: TraceStatus | null) => t && `${t.state}/${t.state === 'off' ? t.reason : t.state === 'ready' ? `${t.tier}:${t.mapsOver ?? 0}` : ''}`
    const unsubscribe = base.subscribe((trace) => {
      if (shown(trace) !== shown(ui.getState().trace)) ui.setState({ trace })
    })
    invalidate()
    return () => {
      unsubscribe()
      if (renderer.current === r) renderer.current = null
      r.dispose()
    }
  }, [gl, three, camera, grid, invalidate, ui])
  const framing = useMemo(() => (id && preview ? cameraFraming(scene, id) : null), [scene, id, preview])
  const lens = framing && !('error' in framing) && framing.depthOfField && framing.optics ? { optics: framing.optics, aspect: framing.width / framing.height } : null
  // Turning the blur on or off, or a lens change, draws a frame of its own.
  const lensKey = lens ? JSON.stringify(lens) : ''
  // Convergence (R2 design「收敛」): once the view stops changing the real-time GI draws on by itself,
  // up to its frame count, and stops; any frame it did not ask for, a camera move or an edit starts the count again.
  // With the probes drawn, the count is theirs: their slowest level caught up and settled (S2 design「收敛与重绘」).
  const drawn = useRef({ count: 0, view: '', asked: false, changed: true })
  const historyKey = useRef<ViewportHistoryKey | null>(null)
  const pendingHistoryReset = useRef(false)
  useLayoutEffect(() => {
    const nextKey: ViewportHistoryKey = { cameraView: id, playing, timelineFrame, playbackTick, scene, sourceScene }
    if (shouldInvalidateViewportHistory(historyKey.current, nextKey)) {
      pendingHistoryReset.current = true
      drawn.current.changed = true
      invalidate()
    }
    historyKey.current = nextKey
  }, [id, playing, timelineFrame, playbackTick, scene, sourceScene, invalidate])
  useLayoutEffect(() => {
    drawn.current.changed = true
    invalidate()
  }, [scene, lensKey, wire, lit, viewerKey, engine, playing, invalidate])
  useFrame((state) => {
    const r = renderer.current
    if (!r) return
    const isPlaying = ui.getState().playing
    // R3F's own: the renderer's is set to what the last frame drew at.
    const ratio = state.viewport.dpr
    const box = lens && !wire && frameBox(state.size, lens.aspect)
    const d = drawn.current
    // CameraControls.update() ends in camera.lookAt(), which writes quaternion after
    // updating matrixWorld; refresh before reading matrixWorld or entering TRAA.
    state.camera.updateMatrixWorld()
    const view = `${state.camera.matrixWorld.elements.join()}|${state.camera.projectionMatrix.elements.join()}|${state.size.width}x${state.size.height}@${ratio}`
    if (!d.asked || d.changed || view !== d.view) d.count = 0
    d.asked = false
    d.changed = false
    d.view = view
    const invalidateHistory = pendingHistoryReset.current
    pendingHistoryReset.current = false
    gpuOf(state.gl).advanceFrame()
    // Exposed as it is drawn: ambient metering meters E, which PhysicalLighting writes after this component renders.
    const { exposure, preExposure, nightLook } = frameExposure(scene, lit, viewer, sceneLux(state.scene), sceneLowSun(state.scene))
    const frame: Frame = {
      width: state.size.width,
      height: state.size.height,
      // Option B (Q1 design「关键机制 3」): native DPR for prepass/lit/seen/aside/SharpTRAA/DOF/AgX/RCAS,
      // while heavy screen-space effects stay at 1× CSS (effectPixelRatio: 1) and VolumeNode stays at 0.5× CSS.
      pixelRatio: ratio,
      // On a 2× screen, AO at device pixels doubles the frame time for a difference only seen up close.
      aoPixelRatio: 1,
      effectPixelRatio: 1,
      dof: (!wire && lens?.optics) || null,
      pictureLongSide: box ? Math.max(box.width, box.height) * ratio : undefined,
      exposure,
      preExposure,
      nightLook,
      // Wireframe has no surfaces to shade: no AO, no blur.
      wireframe: wire,
      engine,
      quality: 'interactive',
      playing: isPlaying,
      transparent: lit && scene.render.transparent_background === true,
      invalidateHistory,
    }
    if (r.render(state.camera, frame)) screenshot.current?.afterFrame(state.gl.domElement)
    // The layer ready, its probes warming in the background: the render panel still says it prepares.
    const warming = engine === 'realtime_gi' && r.probeStats !== null && !r.probeStats.drawn
    if (warming !== ui.getState().probesWarming) ui.setState({ probesWarming: warming })
    d.count++
    gpuTestHooks.viewportFrames = d.count
    // The e2e's frame times (W5 performance): this frame drawn n times in a row, then waited for once.
    if (sceneTest) {
      gpuTestHooks.lastFrame = r.lastFrame
      gpuTestHooks.probeStats = r.probeStats
      gpuTestHooks.viewportSettle = r.settleFrames(engine)
      gpuTestHooks.invalidateViewport = state.invalidate
      gpuTestHooks.areaFaces = () => {
        const faces = { lights: [] as number[][], outlines: [] as number[][] }
        state.scene.updateMatrixWorld()
        state.scene.traverse((o) => {
          if (o instanceof SceneAreaLight) faces.lights.push([o.halfX.length(), o.halfY.length()])
          if (o.name === 'area-outline') {
            const e = o.matrixWorld.elements
            faces.outlines.push([Math.hypot(e[0], e[1], e[2]), Math.hypot(e[4], e[5], e[6])])
          }
        })
        return faces
      }
      gpuTestHooks.velocityAt = (u, v) => r.velocityAt(u, v)
      gpuTestHooks.probeMean = async () => (await r.world?.volume.means()) ?? null
      gpuTestHooks.probeView = async (width = 192) => {
        const w = r.world
        if (!w) return null
        const key = `${w.volume.serial}|${width}|${state.camera.matrixWorld.elements.join()}|${state.size.width}x${state.size.height}`
        if (probeViewOf?.key !== key) {
          probeViewOf?.view.dispose()
          const { probeView } = await import('./render/trace/checks.ts')
          probeViewOf = { key, view: probeView(gpu.renderer, state.scene, state.camera as PerspectiveCamera, w.handle, w.volume, width) }
        }
        const { view } = probeViewOf
        const pixels = await view.read()
        return { width: view.width, height: view.height, serial: w.volume.serial, lumas: Array.from({ length: view.width * view.height }, (_, i) => pixels[4 * i]) }
      }
      const gpu = gpuOf(state.gl)
      gpuTestHooks.redrawViewport = async (n) => {
        const steadyFrame: Frame = { ...frame, invalidateHistory: false }
        const started = performance.now()
        for (let i = 0; i < n; i++) {
          gpu.advanceFrame()
          r.render(state.camera, steadyFrame)
        }
        await gpu.settle()
        return performance.now() - started
      }
      gpuTestHooks.traceDepth = async (width, bias) => {
        const layer = engine === 'realtime_gi' ? r.trace().handle()?.reflect : undefined
        if (!layer) return null
        const { depthCheck } = await import('./render/trace/checks.ts')
        return depthCheck(gpu.renderer, state.scene, state.camera as PerspectiveCamera, layer, width, bias)
      }
      gpuTestHooks.traceHits = async (width, turn) => {
        const base = engine === 'realtime_gi' ? r.trace() : null
        const handle = base?.handle()
        if (!base || !handle) return null
        const { hitCheck } = await import('./render/trace/checks.ts')
        return hitCheck(gpu.renderer, state.scene, state.camera as PerspectiveCamera, handle, base.slots, width, turn)
      }
    }
    if (!isPlaying && d.count < r.settleFrames(engine) && !gpuTestHooks.viewportHold) {
      d.asked = true
      state.invalidate()
    }
  }, 1)
  return null
}

/** The e2e fixture page sets __sceneTest before the editor loads (render/gpu.ts). */
const sceneTest = (globalThis as { __sceneTest?: boolean }).__sceneTest === true

/** gpuTestHooks.probeView's pass, made again for another volume, width or view (e2e only). */
let probeViewOf: { key: string; view: import('./render/trace/checks.ts').ProbeView } | null = null

/**
 * The camera view's frame: the picture the camera takes, the rest dimmed,
 * named with its lens; composition guides inside it; and for a camera with
 * depth of field, the 景深预览 switch.
 */
function CameraFrame({ scene, ui, id, size, showOverlays }: { scene: EvaluatedScene; ui: EditorStore; id: string; size: Size; showOverlays: boolean }) {
  const object = scene.objects.find((o) => o.id === id)
  const camera = { ...cameraDefaults, ...object?.camera }
  const { left, top, width, height } = frameBox(size, aspectOf(camera.aspect))
  if (!object || size.width === 0) return null
  const lens = `${object.name || '摄像机'} · ${+camera.focal_mm.toFixed(2)} mm${camera.depth_of_field ? ` · f/${camera.f_stop}` : ''}`
  return (
    <div className="cc-scene-camframe" style={{ left, top, width, height }}>
      {showOverlays && <CameraFrameOverlays ui={ui} lens={lens} depthOfField={camera.depth_of_field} />}
    </div>
  )
}

function CameraFrameOverlays({ ui, lens, depthOfField }: { ui: EditorStore; lens: string; depthOfField: boolean }) {
  const chosen = useStore(ui, (s) => s.guides)
  const preview = useStore(ui, (s) => s.dofPreview)
  const [menu, setMenu] = useState(false)
  return (
    <>
      <svg viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
        {chosen.flatMap((g) => guideLines[g].map(([x1, y1, x2, y2], i) => <line key={`${g}${i}`} x1={x1} y1={y1} x2={x2} y2={y2} vectorEffect="non-scaling-stroke" />))}
      </svg>
      <span className="cc-scene-camframe-label">{lens}</span>
      <div className="cc-scene-camframe-tools">
        {depthOfField && (
          <button className="btn" aria-pressed={preview} title={preview ? '关闭景深预览' : '打开景深预览'} onClick={() => ui.setState({ dofPreview: !preview })}>
            <Aperture size={14} />
            景深预览
          </button>
        )}
        <button className="btn" aria-label="构图辅助线" aria-expanded={menu} onClick={() => setMenu(!menu)}>
          <Grid3x3 size={14} />
        </button>
        {menu && (
          <div className="cc-scene-menu cc-scene-guides" role="menu">
            {allGuides.map((g) => (
              <label key={g}>
                <input
                  type="checkbox"
                  checked={chosen.includes(g)}
                  onChange={(e) => {
                    ui.setState({ guides: e.target.checked ? allGuides.filter((x) => x === g || chosen.includes(x)) : chosen.filter((x) => x !== g) })
                    // Shortcuts are ignored while a field has focus; hand it back to the editor.
                    e.currentTarget.blur()
                  }}
                />
                {guideNames[g]}
              </label>
            ))}
          </div>
        )}
      </div>
    </>
  )
}

// Keep the observer independent of the shot. Pass a snapshot only when
// navigation has changed it, never publish it as a scene-camera edit.
function ObserveView({observe}:{observe:(view:PerspectiveCamera|OrthographicCamera)=>void}) {
  const key=useRef('')
  useFrame(({camera})=>{
    if(!(camera instanceof PerspectiveCamera||camera instanceof OrthographicCamera))return
    camera.updateMatrixWorld()
    const next=camera.matrixWorld.elements.join()+':'+camera.projectionMatrix.elements.join()
    if(next===key.current)return
    key.current=next
    const copy=camera.clone()
    const basis=docToView.clone().invert()
    copy.position.applyQuaternion(basis)
    copy.quaternion.premultiply(basis)
    copy.updateMatrixWorld()
    observe(copy)
  })
  return null
}
