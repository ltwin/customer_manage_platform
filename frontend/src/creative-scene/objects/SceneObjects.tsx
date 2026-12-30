import { equipmentView, type EquipmentView } from '../fixtures/equipmentView.ts'
import { worldOf } from '../state/world.ts'
import { FixtureHelper } from '../fixtures/FixtureHelper.tsx'
import { aperture, fitted } from '../fixtures/catalog.ts'
import { useEffect, useMemo } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { EdgeLines } from './EdgeLines.tsx'
import { Outline } from './Outline.tsx'
import { BufferGeometry, Float32BufferAttribute, Line, LineBasicMaterial, MeshStandardMaterial, Vector3 } from 'three'
import type { Placeholder } from '../agentActivity.ts'
import type { EvaluatedScene, SceneObject } from '../api.ts'
import { primitiveGeometry } from '../builtins/geometry.ts'
import { aspectOf, sharpRange, verticalFov } from '../cameraOptics.ts'
import { cameraFraming } from '../host/framing.ts'
import type { SceneModel } from '../models/cache.ts'
import { summaryOf } from '../models/catalog.ts'
import { modelKey } from '../models/key.ts'
import { applyBuiltinFaces, type Faces } from '../models/faces.ts'
import { cameraDefaults, lightDefaults, lightSize, volumeDefaults } from '../state/apply.ts'
import { docToView, transformToView } from '../space.ts'
import type { DisplayMode } from '../state/sceneStore.ts'
import { activeEdge, agentEdge, clay, recentAgentEdge, selectedEdge } from './look.ts'
import { BoundsBox, ModelMesh } from './ModelMesh.tsx'
import { SceneLight, VolumesCastLight } from './SceneLights.tsx'
import { selectShadowCasters, type ShadowState } from './shadowBudget.ts'
import { SlotMesh } from './SlotMesh.tsx'
import { Volume } from './Volume.tsx'
import { onImageShown } from '../materials/images.ts'
import { resolvePart, resolveSlot } from '../materials/resolve.ts'
import { ASIDE_LAYER } from '../render/sceneRenderer.ts'
import { disposeEdges, spotConeGeometry } from './wireframe.ts'
import { WireMesh } from './WireMesh.tsx'
import { pickLinesRaycast } from './pickLines.ts'

// Draws the scene tree. Every object is a group named by its ID (picking and
// transforms find it by name); hiding an object hides its entire subtree
// uniformly across raster, trace, volume, and shadow passes. In wireframe,
// meshes show their edges only and stay pickable.
//
// Object groups carry view-space transforms (Z up, see space.ts), so moving,
// rotating and the object's own axes read as in Blender. What an object
// draws is authored in document space (Y up) and turns once inside it.


type Props = {
  scene: EvaluatedScene
  /** Summaries of the models the scene names, by content revision. */
  models: Readonly<Record<string, SceneModel>>
  selected: ReadonlySet<string>
  active: string | null
  /** Objects the assistant recently changed. */
  highlighted?: ReadonlySet<string>
  baking?: ReadonlySet<string>
  /** Models the assistant is adding, as translucent blocks where they will appear. */
  placeholders?: readonly Placeholder[]
  /** Viewport-only markers, outlines and placeholders. */
  helpers?: boolean
  /** Interactive viewport tree: false for offscreen export / render_view so live drag poses and skeleton registry stay isolated. */
  interactive?: boolean
  /** Timeline playback in the interactive viewport. */
  playing?: boolean
  /** The interactive viewport warms new lights before drawing them. */
  warmLights?: boolean
  /** A photographer edits the current shot's camera, not the other shots' stands. */
  studioCamera?: string
  /** Through any lens, keep all equipment out of frame. */
  through?: string | null
  /** The viewport's shading; a screenshot is solid. */
  display?: DisplayMode
}

type Tree = Required<Omit<Props, 'scene' | 'placeholders' | 'through' | 'display' | 'studioCamera'>> & {
  equipment: EquipmentView
  studioCamera?: string
  world: ReturnType<typeof worldOf>
  ground: number
  wire: boolean
  /** Light objects shine only in the lit look. */
  lit: boolean
  /** Which lights cast shadows on surfaces (objects/shadowBudget.ts). */
  shadows: ReadonlyMap<string, ShadowState>
  /** Material preview and rendered draw slots' materials; the rest is clay. */
  materials: boolean
  scene: EvaluatedScene
  childrenOf: Map<string, SceneObject[]>
  placeholdersOf: Map<string, Placeholder[]>
}

const none: ReadonlySet<string> = new Set()
const noPlaceholders: readonly Placeholder[] = []

function grouped<T>(items: readonly T[], key: (item: T) => string | null): Map<string, T[]> {
  const out = new Map<string, T[]>()
  for (const item of items) {
    const k = key(item) ?? ''
    const list = out.get(k) ?? []
    list.push(item)
    out.set(k, list)
  }
  return out
}

export function SceneObjects({ scene, models, selected, active, highlighted = none, baking = none, placeholders = noPlaceholders, helpers = true, interactive = true, playing = false, warmLights = false, through = null, studioCamera, display = 'solid' }: Props) {
  const childrenOf = useMemo(() => {
    const byParent = grouped(scene.objects, (o) => o.parent_id)
    for (const list of byParent.values()) list.sort((a, b) => a.order - b.order)
    return byParent
  }, [scene.objects])
  const placeholdersOf = useMemo(() => {
    // One whose parent went away waits at the top level.
    const ids = new Set(scene.objects.map((o) => o.id))
    return grouped(helpers ? placeholders : noPlaceholders, (p) => (p.parentID && ids.has(p.parentID) ? p.parentID : null))
  }, [helpers, placeholders, scene.objects])
  const shadows = useMemo(() => selectShadowCasters(scene), [scene])
  const world = useMemo(() => worldOf(scene.objects), [scene.objects])
  const floor = scene.objects.find((o) => o.visible && o.primitive?.builtin === 'ground@1')
  const ground = floor ? world(floor.id).elements[13] : 0
  const equipment = equipmentView(helpers, through, !!studioCamera)
  const tree: Tree = { scene, equipment, studioCamera, world, ground, childrenOf, placeholdersOf, models, selected, active, highlighted, baking, helpers, interactive, playing: interactive && playing, warmLights, wire: display === 'wireframe', lit: display === 'rendered', materials: display === 'preview' || display === 'rendered', shadows }
  // A texture's image arrives after its material draws with the placeholder (materials/images.ts): draw again.
  const invalidate = useThree((s) => s.invalidate)
  useEffect(() => onImageShown(invalidate), [invalidate])
  // Hidden ones too: hiding a volume compiles nothing.
  const volumesCast = scene.objects.some((o) => o.kind === 'volume' && (o.volume?.cast_shadow ?? volumeDefaults.cast_shadow))
  return (
    <>
      {tree.lit && volumesCast && <VolumesCastLight warm={warmLights} />}
      {(childrenOf.get('') ?? []).map((o) => (
        <ObjectNode key={o.id} object={o} tree={tree} />
      ))}
      {(placeholdersOf.get('') ?? []).map((p) => (
        <PlaceholderBlock key={p.id} placeholder={p} />
      ))}
    </>
  )
}

function ObjectNode({ object: o, tree }: { object: SceneObject; tree: Tree }) {
  const { models, selected, active, highlighted, baking, helpers } = tree
  const t = useMemo(() => transformToView(o.transform), [o.transform])
  const edge = helpers ? (o.id === active ? activeEdge : selected.has(o.id) ? selectedEdge :
    baking.has(o.id) ? agentEdge : highlighted.has(o.id) ? recentAgentEdge : null) : null
  return (
    <group name={o.id} visible={o.visible} userData={{ objectID: o.id }} position={t.position} quaternion={t.rotation} scale={t.scale}>
      {o.kind === 'group' && (helpers && !tree.childrenOf.get(o.id)?.length ? <EmptyMarker edge={edge} /> : edge && <GroupMarker />)}
      <group quaternion={docToView}>
        {o.kind === 'primitive' && o.primitive && (
          <PrimitiveMesh builtin={o.primitive.builtin} params={o.primitive.params} faces={o.primitive.faces ?? null} edge={edge} wire={tree.wire} slots={tree.materials ? (o.material_slots ?? {}) : null} />
        )}
        {o.kind === 'model_instance' && modelKey(o.model) && (
          <ModelMesh revision={modelKey(o.model)!} summary={summaryOf(models, o.model)} edge={edge} objectId={o.id} pose={o.pose} interactive={tree.interactive} playing={tree.playing} wire={tree.wire} slots={tree.materials ? (o.material_slots ?? {}) : null} />
        )}
        {tree.lit && o.kind === 'light' && o.light && <SceneLight light={o.light} warm={tree.warmLights} casts={tree.shadows.get(o.id) === 'on'} />}
        {tree.interactive && (o.camera || fitted(o.light)) && (
          <FixtureHelper o={o} world={tree.world} ground={tree.ground} layer={ASIDE_LAYER}
            shown={tree.equipment === 'physical' && (!o.camera || o.id === tree.studioCamera)}
            active={o.id === active} />
        )}
        {tree.equipment !== 'hidden' && o.kind === 'light' &&
          (tree.equipment === 'wire' || !fitted(o.light)) && <LightIcon light={o.light} edge={edge} />}
        {o.camera && (tree.equipment === 'wire' ||
          (tree.equipment === 'physical' && o.id === tree.studioCamera && o.id === active)) &&
          <CameraFrustum scene={tree.scene} object={o} edge={edge} />}
        {/* Registered in every look and shot; the lit looks draw its medium (render/volumes/). */}
        {o.kind === 'volume' && o.volume && <Volume id={o.id} volume={o.volume} rank={tree.scene.objects.indexOf(o)} edge={edge} helpers={helpers} />}
      </group>
      {(tree.childrenOf.get(o.id) ?? []).map((c) => (
        <ObjectNode key={c.id} object={c} tree={tree} />
      ))}
      {(tree.placeholdersOf.get(o.id) ?? []).map((p) => (
        <PlaceholderBlock key={p.id} placeholder={p} />
      ))}
    </group>
  )
}

// Tinted the assistant's colour: clay on a clay ground would hardly show.
const placeholderMaterial = new MeshStandardMaterial({ color: agentEdge, roughness: 0.92, metalness: 0, transparent: true, opacity: 0.2, depthWrite: false })
const noRaycast = () => {}

/** A model the assistant is still baking: a translucent metre block standing where it will appear; it cannot be picked. */
function PlaceholderBlock({ placeholder }: { placeholder: Placeholder }) {
  const t = useMemo(() => transformToView(placeholder.transform), [placeholder.transform])
  return (
    <group name={`placeholder:${placeholder.id}`} position={t.position} quaternion={t.rotation} scale={t.scale}>
      <group quaternion={docToView}>
        <mesh position={[0, 0.5, 0]} material={placeholderMaterial} raycast={noRaycast}>
          <boxGeometry args={[1, 1, 1]} />
          <EdgeLines color={agentEdge} />
        </mesh>
      </group>
    </group>
  )
}

type Slots = NonNullable<SceneObject['material_slots']>

const noHints: ReadonlyMap<string, string | undefined> = new Map()

function PrimitiveMesh({ builtin, params, faces, edge, wire, slots }: { builtin: string; params?: Record<string, unknown>; faces: Faces | null; edge: string | null; wire: boolean; slots: Slots | null }) {
  const key = JSON.stringify(params ?? {})
  // eslint-disable-next-line react-hooks/exhaustive-deps -- key stands for params
  const geometry = useMemo(() => primitiveGeometry(builtin, params), [builtin, key])
  useEffect(
    () => () => {
      if (!geometry) return
      disposeEdges(geometry)
      geometry.dispose()
    },
    [geometry],
  )
  const facesKey = JSON.stringify(faces)
  // eslint-disable-next-line react-hooks/exhaustive-deps -- facesKey stands for faces
  const pieces = useMemo(() => (geometry ? applyBuiltinFaces(geometry, faces).pieces : null), [geometry, facesKey])
  useEffect(
    () => () => {
      for (const p of pieces ?? []) {
        disposeEdges(p.geometry)
        p.geometry.dispose()
      }
    },
    [pieces],
  )
  if (!geometry) return null
  if (wire) return <WireMesh geometry={geometry} edge={edge} />
  const flat = builtin === 'ground@1' || builtin === 'plane@1'
  // Split by its face assignment in the material looks, piece by piece as a
  // model's slots are; outlined whole, so the assignment draws no edges.
  if (slots && pieces)
    return (
      <group>
        {pieces.map((p, i) => (
          <SlotMesh key={i} geometry={p.geometry} slot={p.slot} material={resolvePart({ slot: p.slot, hint: p.assigned ? (faces?.hints?.[p.slot] ?? null) : null, constants: null, ...(p.assigned ? { origin: { slot: 'main', hint: null } } : {}) }, slots, noHints).material} doubleSided={flat} castShadow={!flat} />
        ))}
        {edge && (flat ? <EdgeLines geometry={geometry} threshold={20} lineWidth={2} color={edge} /> : <Outline geometry={geometry} color={edge} />)}
      </group>
    )
  if (slots)
    return (
      <SlotMesh geometry={geometry} material={resolveSlot('main', slots, null, null).material} slot="main" doubleSided={flat} castShadow={!flat}>
        {edge && (flat ? <EdgeLines threshold={20} lineWidth={2} color={edge} /> : <Outline color={edge} />)}
      </SlotMesh>
    )
  return (
    <mesh geometry={geometry} castShadow={!flat} receiveShadow>
      <meshStandardMaterial name="slot:main" color={clay} roughness={0.92} metalness={0} side={flat ? 2 : 0} shadowSide={2} />
      {/* A hull outline reads on curved shapes; flat ones have no hull. */}
      {edge && (flat ? <EdgeLines threshold={20} lineWidth={2} color={edge} /> : <Outline color={edge} />)}
    </mesh>
  )
}

/** Slant length of a spot's cone icon: wide cones stay short instead of reaching out. */
const coneSlant = 0.6

// The helpers below (light icons, camera frustums, empties, a group's axes) are
// drawn in the picture but are not part of the scene: on the aside layer, out of
// the prepasses, they neither shade, occlude nor bounce light in the AO or the
// real-time GI (R2 tasks 7.4). Picking looks on that layer too (Viewport.tsx).

// Small pickable wire marker. An area light's interior stays open so a
// photographer can select the subject behind a large softbox.
function LightIcon({ light, edge }: { light: SceneObject['light']; edge: string | null }) {
  const color = edge ?? light?.color ?? '#ffffff'
  const directional = light?.type === 'directional'
  return (
    <group name="light-wire">
      <lineSegments layers={ASIDE_LAYER} geometry={directional ? sun : centre} raycast={pickLinesRaycast}>
        <lineBasicMaterial color={color} />
      </lineSegments>
      {light?.type === 'spot' && <SpotCone angle={light.angle ?? lightDefaults.angle} color={color} />}
      {light && light.type !== 'directional' && lightSize(light) > 0 && <RadiusRing radius={lightSize(light)} color={color} />}
      {light?.type === 'area' && <AreaOutline light={light} color={color} />}
    </group>
  )
}

/** The spot's cone outline, from the tip at the light to the rim along local −Z. */
function SpotCone({ angle, color }: { angle: number; color: string }) {
  const geometry = useMemo(() => spotConeGeometry(angle, coneSlant), [angle])
  useEffect(() => () => geometry.dispose(), [geometry])
  return (
    <lineSegments layers={ASIDE_LAYER} geometry={geometry} raycast={pickLinesRaycast}>
      <lineBasicMaterial color={color} />
    </lineSegments>
  )
}

function segments(points: number[]) {
  return new BufferGeometry().setAttribute('position', new Float32BufferAttribute(points, 3))
}
const cross = [-0.065, 0, 0, 0.065, 0, 0, 0, -0.065, 0, 0, 0.065, 0, 0, 0, -0.065, 0, 0, 0.065]
const centre = segments(cross)
const sun = segments([...cross, ...[-0.09, 0, 0.09].flatMap((x) =>
  [x, 0, 0, x, 0, -0.6, x, 0, -0.6, x + 0.04, 0, -0.5, x, 0, -0.6, x - 0.04, 0, -0.5])])
const direction = segments([0, 0, 0, 0, 0, -0.4])

function perimeter(n: number) {
  const vertices: number[] = []
  const scale = n === 64 ? 1 : 1 / Math.cos(Math.PI / n)
  for (let i = 0; i < n; i++) {
    for (const j of [i, i + 1]) {
      const a = ((j + 0.5) * 2 * Math.PI) / n
      vertices.push(Math.cos(a) * scale, Math.sin(a) * scale, 0)
    }
  }
  return segments(vertices)
}
const faces = { rectangle: perimeter(4), octagon: perimeter(8), ellipse: perimeter(64) }

function AreaOutline({ light, color }: { light: NonNullable<SceneObject['light']>; color: string }) {
  const face = aperture(light)
  const shape = face.shape === 'octagon' || face.shape === 'rectangle' ? face.shape : 'ellipse'
  return (
    <>
      <lineSegments name="area-outline" layers={ASIDE_LAYER} geometry={faces[shape]}
        scale={[face.width / 2, face.height / 2, 1]} raycast={pickLinesRaycast}>
        <lineBasicMaterial color={color} />
      </lineSegments>
      <lineSegments layers={ASIDE_LAYER} geometry={direction} raycast={pickLinesRaycast}>
        <lineBasicMaterial color={color} />
      </lineSegments>
    </>
  )
}

/** A unit circle in its xy plane, 64 segments, its last point its first: WebGPU draws no LineLoop. */
const unitCircle = /*@__PURE__*/ (() => {
  const points: number[] = []
  for (let i = 0; i <= 64; i++) points.push(Math.cos((i / 64) * Math.PI * 2), Math.sin((i / 64) * Math.PI * 2), 0)
  const g = new BufferGeometry()
  g.setAttribute('position', new Float32BufferAttribute(points, 3))
  return g
})()
const ringAt = /*@__PURE__*/ new Vector3()
const ringScale = /*@__PURE__*/ new Vector3()

/**
 * A point or spot light's radius, as Blender draws it: a circle facing the camera, its radius the light's in the
 * world whatever its object's or groups' scales (the light does not scale with them, Epic U8). Its world matrix is
 * written every frame, from the light's world position, the camera's turn and the radius; never picked.
 */
function RadiusRing({ radius, color }: { radius: number; color: string }) {
  const ring = useMemo(() => {
    const line = new Line(unitCircle, new LineBasicMaterial({ depthTest: false }))
    line.layers.set(ASIDE_LAYER)
    line.matrixAutoUpdate = false
    line.matrixWorldAutoUpdate = false
    line.renderOrder = 10
    line.raycast = () => {}
    return line
  }, [])
  useEffect(() => () => ring.material.dispose(), [ring])
  ring.material.color.set(color)
  useFrame(({ camera }) => {
    if (!ring.parent) return
    ring.parent.getWorldPosition(ringAt)
    ring.matrixWorld.compose(ringAt, camera.quaternion, ringScale.setScalar(radius))
  })
  return <primitive object={ring} />
}

/**
 * A frustum outline looking down -Z with the export's field of view, a small
 * cross where it focuses and, with depth of field on, ticks where the sharp
 * range starts and ends.
 */
function CameraFrustum({ scene, object, edge }: { scene: EvaluatedScene; object: SceneObject; edge: string | null }) {
  const camera = { ...cameraDefaults, ...object.camera }
  const { aspect, focal_mm: focal, sensor_mm: sensor, depth_of_field: dof, f_stop: fStop } = camera
  // Where it focuses depends on where the focus object is: the same answer the export gets.
  const framing = useMemo(() => cameraFraming(scene, object.id), [scene, object.id])
  const focus = 'error' in framing ? camera.focus : (framing.optics?.focusM ?? camera.focus)
  const sensorKey = sensor.join(',')
  const geometry = useMemo(() => {
    const ratio = aspectOf(aspect)
    const length = 0.6
    const halfH = Math.tan((verticalFov(focal, sensorKey.split(',').map(Number), ratio) * Math.PI) / 360) * length
    const halfW = halfH * ratio
    const corners = [
      [-halfW, -halfH, -length],
      [halfW, -halfH, -length],
      [halfW, halfH, -length],
      [-halfW, halfH, -length],
    ]
    const lines: number[] = []
    for (const c of corners) lines.push(0, 0, 0, ...c)
    for (let i = 0; i < 4; i++) lines.push(...corners[i], ...corners[(i + 1) % 4])
    // A small triangle marks the camera's up side.
    lines.push(-halfW * 0.4, halfH * 1.1, -length, 0, halfH * 1.5, -length, 0, halfH * 1.5, -length, halfW * 0.4, halfH * 1.1, -length)
    const g = new BufferGeometry()
    g.setAttribute('position', new Float32BufferAttribute(lines, 3))
    return g
  }, [aspect, focal, sensorKey])
  useEffect(() => () => geometry.dispose(), [geometry])
  const marks = useMemo(() => {
    const cross = 0.08
    const lines = [-cross, 0, -focus, cross, 0, -focus, 0, -cross, -focus, 0, cross, -focus]
    if (dof) {
      const range = sharpRange(focal, fStop, focus, sensorKey.split(',').map(Number))
      for (const d of [range.near, Math.min(range.far, camera.far)]) lines.push(-cross * 1.5, 0, -d, cross * 1.5, 0, -d)
      lines.push(0, 0, -range.near, 0, 0, -Math.min(range.far, camera.far))
    }
    const g = new BufferGeometry()
    g.setAttribute('position', new Float32BufferAttribute(lines, 3))
    return g
  }, [focus, dof, focal, fStop, sensorKey, camera.far])
  useEffect(() => () => marks.dispose(), [marks])
  return (
    <group>
      <lineSegments name="camera-frustum" layers={ASIDE_LAYER} geometry={geometry} raycast={pickLinesRaycast}>
        <lineBasicMaterial color={edge ?? '#627688'} />
      </lineSegments>
      <lineSegments layers={ASIDE_LAYER} geometry={marks} raycast={noRaycast}>
        <lineBasicMaterial color={edge ?? (dof ? '#c2410c' : '#3b3b3b')} />
      </lineSegments>
      {/* Keeps narrow box-select centered on the frustum body without blocking click rays. */}
      <mesh layers={ASIDE_LAYER} position={[0, 0, -0.3]} raycast={noRaycast}>
        <boxGeometry args={[0.3, 0.3, 0.6]} />
        <meshBasicMaterial visible={false} />
      </mesh>
    </group>
  )
}

/** A new code model being baked, translucent at its drop point; it cannot be picked. */
const upright = [0, 0, 0, 1]

/**
 * A model drawn translucent where it will land: a bake on its way, or one
 * dragged in from the asset drawer (its bounds outlined until the GLB is in).
 * Snapping and picking look through it.
 */
export function GhostModel({ revision, position, rotation = upright, summary, outline = false }: { revision: string; position: number[]; rotation?: number[]; summary: SceneModel | undefined; outline?: boolean }) {
  const t = useMemo(() => transformToView({ position, rotation, scale: [1, 1, 1] }), [position, rotation])
  return (
    <group position={t.position} quaternion={t.rotation} userData={{ ghost: true }}>
      <group quaternion={docToView}>
        <ModelMesh revision={revision} summary={summary} edge={null} ghost boundsWhileLoading={outline} />
      </group>
    </group>
  )
}

/** An assembly dragged in from the asset panel: a snapped bounds wireframe without loading GLBs. */
export function GhostBounds({ bounds, position, rotation = upright }: { bounds: { min: readonly number[]; max: readonly number[] }; position: number[]; rotation?: number[] }) {
  const t = useMemo(() => transformToView({ position, rotation, scale: [1, 1, 1] }), [position, rotation])
  return (
    <group position={t.position} quaternion={t.rotation} userData={{ ghost: true }}>
      <group quaternion={docToView}>
        <BoundsBox bounds={bounds} edge={null} ghost />
      </group>
    </group>
  )
}

/** Groups draw nothing; while selected they show their axes. */
function GroupMarker() {
  return <axesHelper layers={ASIDE_LAYER} args={[0.5]} raycast={noRaycast} />
}

const emptyCross = (() => {
  const g = new BufferGeometry()
  const r = 0.25
  g.setAttribute('position', new Float32BufferAttribute([-r, 0, 0, r, 0, 0, 0, -r, 0, 0, r, 0, 0, 0, -r, 0, 0, r], 3))
  return g
})()

const emptyMarkerData = { preferOnTie: true }

/**
 * A group without children is an empty (空物体): an always-shown, pickable
 * cross, as Blender's plain axes. With children it is an ordinary group again.
 */
function EmptyMarker({ edge }: { edge: string | null }) {
  return (
    <lineSegments layers={ASIDE_LAYER} geometry={emptyCross} raycast={pickLinesRaycast} userData={emptyMarkerData}>
      <lineBasicMaterial color={edge ?? '#5b5b5b'} />
    </lineSegments>
  )
}
