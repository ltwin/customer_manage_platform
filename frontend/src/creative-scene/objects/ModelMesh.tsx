import { useEffect, useMemo, useState } from 'react'
import { EdgeLines } from './EdgeLines.tsx'
import { Outline } from './Outline.tsx'
import { BoxGeometry, DoubleSide, EdgesGeometry, LineBasicMaterial, MeshStandardMaterial } from 'three'
import { modelCache, type ModelParts, type SceneModel } from '../models/cache.ts'
import { clay, unavailableGrey } from './look.ts'
import { WireMesh } from './WireMesh.tsx'
import { SlotMesh } from './SlotMesh.tsx'
import { resolvePart } from '../materials/resolve.ts'
import { drawnGeometries } from '../materials/instances.ts'
import { raycastPieces } from '../placement/raycast.ts'
import { pieceViews } from '../render/pieces.ts'
import { SkinnedModel, type SkinLook } from './SkinnedModel.tsx'
import type { SceneObject } from '../api.ts'
import { pickLinesRaycast } from './pickLines.ts'

// A model instance. Every instance of a revision draws the same cached
// geometries in clay; the module's own materials only name slots. Until the
// GLB is in, an outline of the manifest's bounds stands in; a model that
// cannot be shown is a grey block of the same size.
//
// A part is the model's parts of one slot merged (models/merge.ts), one draw.
// What must draw as before the merge draws its pieces' range views instead: a
// see-through slot and a ghost, which three sorts mesh by mesh. Picking goes
// piece by piece (placement/raycast.ts). A skinned model's skeleton draws
// beside its parts, posed by its object (objects/SkinnedModel.tsx).

// Code-built models are often open (a lathe without caps), so both sides draw.
const clayMaterial = new MeshStandardMaterial({ color: clay, roughness: 0.92, metalness: 0, side: DoubleSide })
const unavailableMaterial = new MeshStandardMaterial({ color: unavailableGrey, roughness: 1, metalness: 0 })
// A model still being baked and saved, at the point it will land.
const ghostMaterial = new MeshStandardMaterial({ color: clay, roughness: 0.92, metalness: 0, side: DoubleSide, transparent: true, opacity: 0.45, depthWrite: false })
const noRaycast = () => {}

type Loaded = { revision: string; parts: ModelParts | null }

type Slots = NonNullable<SceneObject['material_slots']>

/** slots: the instance's material slots in the material looks, null for clay. */
/** boundsWhileLoading: a ghost outlines the manifest's bounds until its GLB is in, instead of drawing nothing. */
/** objectId, pose: the scene object it draws and its pose at the frame shown, which a skinned model takes. */
export function ModelMesh({ revision, summary, edge, objectId, pose, interactive = true, playing = false, ghost = false, wire = false, slots = null, boundsWhileLoading = false }: { revision: string; summary: SceneModel | undefined; edge: string | null; objectId?: string; pose?: SceneObject['pose']; interactive?: boolean; playing?: boolean; ghost?: boolean; wire?: boolean; slots?: Slots | null; boundsWhileLoading?: boolean }) {
  const usable = summary?.usable !== false
  // A model already in the cache draws from the first frame (an offscreen
  // screenshot renders exactly once).
  const [loaded, setLoaded] = useState<Loaded | null>(() => {
    const parts = usable ? modelCache.peek(revision) : undefined
    return parts === undefined ? null : { revision, parts }
  })
  useEffect(() => {
    if (!usable) return
    let live = true
    modelCache.load(revision, summary?.faces).then(
      (parts) => live && setLoaded({ revision, parts }),
      () => live && setLoaded({ revision, parts: null }),
    )
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a revision's faces never change
  }, [revision, usable])
  const bounds = summary?.manifest?.bounds
  if (!usable || (loaded?.revision === revision && !loaded.parts)) return <BoundsBox bounds={bounds} edge={edge} unavailable />
  // While a new revision loads, the previous one stays on screen.
  if (!loaded?.parts) return ghost && !boundsWhileLoading ? null : <BoundsBox bounds={bounds} edge={edge} ghost={ghost} />
  const hints = new Map((summary?.manifest?.slots ?? []).map((x) => [x.id, x.hint]))
  const look: SkinLook = ghost ? { kind: 'ghost' } : wire ? { kind: 'wire' } : slots ? { kind: 'slots', slots, hints } : { kind: 'clay' }
  const skeleton = loaded.parts.skeleton && (
    <SkinnedModel key={loaded.revision} modelKey={loaded.revision} skeleton={loaded.parts.skeleton} summary={summary} objectId={ghost ? undefined : objectId} pose={ghost ? undefined : pose} interactive={interactive && !ghost} playing={playing && !ghost} look={look} edge={edge} clay={clayMaterial} ghost={ghostMaterial} />
  )
  if (wire && !ghost)
    return (
      <group>
        {loaded.parts.meshes.map((m, i) => (
          <WireMesh key={i} geometry={m.geometry} edge={edge} slot={m.slot} raycast={raycastPieces} />
        ))}
        {skeleton}
      </group>
    )
  if (slots && !ghost) {
    return (
      <group>
        {loaded.parts.meshes.map((m, i) => {
          const material = resolvePart(m, slots, hints).material
          return drawnGeometries(m.geometry, material).map((g, j) => (
            <SlotMesh key={`${i}:${j}`} geometry={g} material={material} slot={m.slot} doubleSided castShadow raycast={raycastPieces}>
              {edge && <Outline color={edge} />}
            </SlotMesh>
          ))
        })}
        {skeleton}
      </group>
    )
  }
  return (
    <group>
      {loaded.parts.meshes.map((m, i) =>
        (ghost ? pieceViews(m.geometry) : [m.geometry]).map((g, j) => (
          <mesh key={`${i}:${j}`} geometry={g} material={ghost ? ghostMaterial : clayMaterial} castShadow={!ghost} receiveShadow={!ghost} userData={{ slot: m.slot }} raycast={ghost ? noRaycast : raycastPieces}>
            {edge && <Outline color={edge} />}
          </mesh>
        )),
      )}
      {skeleton}
    </group>
  )
}

const fallback = { min: [-0.5, 0, -0.5], max: [0.5, 1, 0.5] }
const unitBoxEdges = new EdgesGeometry(new BoxGeometry(1, 1, 1))
const hiddenLineMaterial = new LineBasicMaterial({ visible: false })

type Bounds = { min: readonly number[]; max: readonly number[] }

export function BoundsBox({ bounds = fallback, edge, unavailable = false, ghost = false }: { bounds?: Bounds; edge: string | null; unavailable?: boolean; ghost?: boolean }) {
  const { center, size } = useMemo(() => {
    const size = [0, 1, 2].map((i) => Math.max(bounds.max[i] - bounds.min[i], 0.01)) as [number, number, number]
    const center = [0, 1, 2].map((i) => (bounds.max[i] + bounds.min[i]) / 2) as [number, number, number]
    return { center, size }
  }, [bounds])
  return (
    <mesh position={center} material={unavailable ? unavailableMaterial : undefined} {...(!unavailable || ghost ? { raycast: noRaycast, userData: { noAccelerate: true } } : {})}>
      <boxGeometry args={size} />
      {!unavailable && <meshBasicMaterial visible={false} />}
      {unavailable ? edge && <Outline color={edge} /> : <EdgeLines color={edge ?? '#8a8780'} />}
      {!unavailable && !ghost && (
        <lineSegments geometry={unitBoxEdges} scale={size} material={hiddenLineMaterial} raycast={pickLinesRaycast} />
      )}
    </mesh>
  )
}
