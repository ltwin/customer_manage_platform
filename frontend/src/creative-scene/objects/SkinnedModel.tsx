import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal, useThree } from '@react-three/fiber'
import { useStore } from 'zustand'
import { Mesh, MeshBasicMaterial, SkinnedMesh, type BufferGeometry, type Material } from 'three'
import { meshPart, type ModelMeshPart, type ModelSkeleton, type SceneModel } from '../models/cache.ts'
import { onGeometry, resolvePart } from '../materials/resolve.ts'
import { useSlotMaterial } from '../materials/useSlotMaterial.ts'
import { renderPolicy } from '../materials/principled.ts'
import { raycastPieces, raycastPosed } from '../placement/raycast.ts'
import { posableOf, pose as applyPose, posedGeometries, poseFromScene, posingOf, rigKey, showPosable, testPoses, type Held } from '../rig/pose.ts'
import { liveGeometry, liveTraceKey, skinInto, type Posed, type SkinTarget } from '../rig/skin.ts'
import { disposePieceViews } from '../render/pieces.ts'
import { REFIT_TRIANGLES } from '../render/trace/capacity.ts'
import { endPoseDragFrame, gpuTestHooks, recordPoseSkin } from '../render/gpu.ts'
import type { SceneObject } from '../api.ts'
import { Outline } from './Outline.tsx'
import { livePose, withLive } from '../pose/live.ts'
import { pickLinesRaycast, surfaceOnlyRaycast } from './pickLines.ts'
import { disposeEdges, edgesOf, hiddenMaterial, liveEdgesOf, skinnedWirePlayback, wireColor, type LiveEdges } from './wireframe.ts'

// A skinned model's skeleton, drawn by one instance (design「带骨骼的模型怎样
// 加载和绘制」): a clone of the model's template with a skeleton of its own,
// in the object's pose at the frame shown (rig/pose.ts; a test pose over
// it under __sceneTest), its skinned meshes drawn by
// three's GPU skinning. What does not draw on the GPU reads the same pose's
// static geometry in the model root's space, held at its last committed pose
// during playback and set on each skinned mesh's
// userData.posed: the world-space layer (render/trace/collect.ts), picking
// (placement/raycast.ts raycastPosed) and the selection outline. The meshes
// riding joints are ordinary meshes moving with them.

type Slots = NonNullable<SceneObject['material_slots']>
type ScenePose = NonNullable<SceneObject['pose']>

/** How the instance draws: clay, a ghost being placed, wireframe, or its slots' materials. */
export type SkinLook = { kind: 'clay' | 'ghost' | 'wire' } | { kind: 'slots'; slots: Slots; hints: ReadonlyMap<string, string | undefined> }

type Drawn = { mesh: Mesh; part: ModelMeshPart; skinned: boolean; id: string | null }

const noRaycast = () => {}

/** Monotonic across drag sessions so back-to-back drags never reuse an earlier live version. */
let nextLiveVersion = 0

/** objectId: whose pose is drawn; interactive: false for offscreen shots/preview so livePose and shownPosables stay isolated. */
export function SkinnedModel({ modelKey, skeleton, summary, objectId, pose, interactive = true, playing = false, look, edge, clay, ghost }: { modelKey: string; skeleton: ModelSkeleton; summary: SceneModel | undefined; objectId?: string; pose?: ScenePose; interactive?: boolean; playing?: boolean; look: SkinLook; edge: string | null; clay: Material; ghost: Material }) {
  // A model's rig never changes, but a summary may come without it first (placed from an asset) and with it after.
  const rig = rigKey(summary?.rig)
  const p = useMemo(
    () => posableOf(skeleton.template, summary?.rig, summary?.manifest?.skeleton ?? undefined),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the summary's other fields do not bear on the pose
    [skeleton, rig],
  )
  // The meshes and what their GLB materials say, before the look replaces the materials.
  const drawn = useMemo(() => {
    const ids = new Map(p.instance.skinned.map((s) => [s.mesh as Mesh, s.id]))
    const out: Drawn[] = []
    p.instance.root.traverse((o) => {
      if (o instanceof Mesh) out.push({ mesh: o, part: meshPart(o.geometry, o.material as Material), skinned: o instanceof SkinnedMesh, id: ids.get(o) ?? null })
    })
    return out
  }, [p])
  const test = useStore(testPoses, (s) => (objectId ? (s[objectId] ?? null) : null))
  // A bone edit in progress shows over the pose only in the interactive viewport (pose/live.ts).
  const live = useStore(livePose, (s) => (interactive && objectId && s?.objectID === objectId ? s : null))
  // An evaluated pose is a new object each frame; its content is what counts.
  const basePoseKey = JSON.stringify(pose ?? null)
  const baseQ = useMemo(
    () => (test ? posingOf(test) : poseFromScene(pose, p.prepared)),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- pose by its content (basePoseKey)
    [test, basePoseKey, p],
  )
  const dragging = live !== null && !test && !!objectId
  const playingLive = !!playing && !test && !dragging
  const wire = look.kind === 'wire'
  const shown = dragging ? withLive(pose, objectId, live) : pose
  const livePoseKey = JSON.stringify(shown ?? null)
  const liveQ = useMemo(
    () => (dragging ? poseFromScene(shown, p.prepared) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- pose by its content (livePoseKey)
    [dragging, livePoseKey, p],
  )
  const skinnedTriangles = useMemo(
    () =>
      p.instance.skinned.reduce((n, s) => {
        const g = s.mesh.geometry
        return n + Math.floor((g.index ? g.index.count : g.attributes.position.count) / 3)
      }, 0),
    [p],
  )
  const refit = skinnedTriangles <= (gpuTestHooks.refitTriangles ?? REFIT_TRIANGLES)
  const wirePlayback = skinnedWirePlayback(wire, playingLive, refit)
  const liveWirePlayback = wirePlayback === 'edges'
  const wireMaterial = useMemo(() => new MeshBasicMaterial({ wireframe: true, toneMapped: false }), [])
  useLayoutEffect(() => { wireMaterial.color.set(edge ?? wireColor) }, [wireMaterial, edge])
  useEffect(() => () => wireMaterial.dispose(), [wireMaterial])
  // Pose mode draws and picks the bones of the interactive viewport instance on screen.
  useEffect(() => (interactive && objectId ? showPosable(objectId, p, modelKey) : undefined), [interactive, objectId, p, modelKey])
  const [geometries, setGeometries] = useState<ReadonlyMap<string, BufferGeometry>>(skeleton.rest)
  const [wireGeometries, setWireGeometries] = useState<ReadonlyMap<string, BufferGeometry> | null>(null)
  const baseHeldRef = useRef<Held | null>(null)
  const posedQRef = useRef<{ instance: typeof p; q: typeof baseQ | undefined } | null>(null)
  const liveGeometryRef = useRef<Map<string, { geometry: BufferGeometry; target: SkinTarget }> | null>(null)
  const wireRef = useRef<Map<string, LiveEdges> | null>(null)
  const wasPlaying = useRef(false)
  const invalidate = useThree((s) => s.invalidate)

  // Hold the last committed pose throughout playback. An instance first seen while playing uses its rest geometry.
  const committedQ = playingLive ? (posedQRef.current?.instance === p ? posedQRef.current.q : undefined) : baseQ
  useLayoutEffect(() => {
    const held = committedQ === undefined ? { geometries: skeleton.rest, release: () => {} } : posedGeometries(p, modelKey, skeleton.rest, committedQ)
    baseHeldRef.current = held
    posedQRef.current = { instance: p, q: committedQ }
    for (const s of p.instance.skinned) s.mesh.userData.posed = { geometry: held.geometries.get(s.id)!, root: p.instance.root } satisfies Posed
    if (committedQ !== undefined) {
      setGeometries(held.geometries)
      invalidate()
    }
    return () => {
      baseHeldRef.current = null
      for (const s of p.instance.skinned) delete s.mesh.userData.posed
      held.release()
    }
  }, [p, modelKey, skeleton, committedQ, invalidate])

  // Exclusive live buffers for bone dragging or wireframe playback, reused across frames.
  useLayoutEffect(() => {
    if (!dragging && !liveWirePlayback) return
    const held = baseHeldRef.current
    if (!held) return
    const session = refit || wire ? new Map(p.instance.skinned.map((s) => [s.id, liveGeometry(s, held.geometries.get(s.id)!)])) : null
    const wireSession = wire ? new Map(p.instance.skinned.map((s) => [s.id, liveEdgesOf(held.geometries.get(s.id)!)])) : null
    liveGeometryRef.current = session
    wireRef.current = wireSession
    if (wireSession) setWireGeometries(new Map([...wireSession].map(([id, w]) => [id, w.geometry])))
    return () => {
      liveGeometryRef.current = null
      wireRef.current = null
      if (wireSession) {
        setWireGeometries(null)
        for (const w of wireSession.values()) w.dispose()
      }
      if (session) {
        for (const { geometry } of session.values()) {
          disposePieceViews(geometry)
          geometry.dispose()
        }
      }
      if (!dragging) return
      endPoseDragFrame()
      // If the committed pose did not change (cancel or unchanged confirm), restore skeleton and posed geometries.
      const still = baseHeldRef.current
      if (still) {
        applyPose(p, committedQ ?? null)
        for (const s of p.instance.skinned) s.mesh.userData.posed = { geometry: still.geometries.get(s.id)!, root: p.instance.root } satisfies Posed
        invalidate()
      }
    }
  }, [dragging, liveWirePlayback, refit, wire, p, objectId, committedQ, modelKey, skeleton, invalidate])

  // Per-frame bone drag: pose the GPU skeleton, then CPU-skin into exclusive arrays (within budget or wireframe) or mark culled.
  useLayoutEffect(() => {
    if (!dragging || !objectId) return
    const held = baseHeldRef.current
    if (!held) return
    applyPose(p, liveQ)
    const session = liveGeometryRef.current
    const wireSession = wireRef.current
    if (refit && session) {
      const t0 = performance.now()
      const version = ++nextLiveVersion
      for (const s of p.instance.skinned) {
        const entry = session.get(s.id)
        if (!entry) continue
        skinInto(s, p.instance.root, entry.target)
        if (!entry.target.normal && entry.geometry.attributes.normal) entry.geometry.computeVertexNormals()
        entry.geometry.computeBoundingBox()
        wireSession?.get(s.id)?.update(entry.target.position)
        s.mesh.userData.posed = {
          geometry: entry.geometry,
          root: p.instance.root,
          live: { key: liveTraceKey(objectId, s.id), version, culled: false },
        } satisfies Posed
      }
      recordPoseSkin(performance.now() - t0)
    } else {
      if (wireSession && session) {
        for (const s of p.instance.skinned) {
          const entry = session.get(s.id)
          if (!entry) continue
          skinInto(s, p.instance.root, entry.target)
          wireSession.get(s.id)?.update(entry.target.position)
        }
      }
      for (const s of p.instance.skinned) {
        s.mesh.userData.posed = {
          geometry: held.geometries.get(s.id)!,
          root: p.instance.root,
          live: { key: liveTraceKey(objectId, s.id), version: 0, culled: true },
        } satisfies Posed
      }
    }
    invalidate()
  }, [dragging, refit, wire, p, liveQ, objectId, baseQ, modelKey, skeleton, invalidate])

  useLayoutEffect(() => {
    // Also restore the GPU pose on stop when the final pose matches the one held in the cache.
    if (playingLive || (wasPlaying.current && !dragging)) {
      applyPose(p, baseQ)
      if (liveWirePlayback) {
        for (const s of p.instance.skinned) {
          const entry = liveGeometryRef.current?.get(s.id)
          if (!entry) continue
          skinInto(s, p.instance.root, entry.target)
          wireRef.current?.get(s.id)?.update(entry.target.position)
        }
      }
      invalidate()
    }
    wasPlaying.current = playingLive
  }, [playingLive, dragging, liveWirePlayback, p, baseQ, invalidate])

  const root = p.instance.root
  const staticGeometries = committedQ === undefined ? skeleton.rest : geometries
  return (
    <>
      <primitive object={root} />
      {drawn.map((d, i) => {
        const geometry = d.id !== null ? staticGeometries.get(d.id) : undefined
        const liveWire = d.skinned && d.id !== null ? wireGeometries?.get(d.id) : undefined
        const gpuWire = d.skinned && wirePlayback === 'gpu'
        return (
          <Skin key={i} drawn={d} look={look} clay={clay} ghost={ghost} wireMaterial={gpuWire ? wireMaterial : undefined}>
            {!playingLive && edge && look.kind !== 'ghost' && look.kind !== 'wire' && (d.skinned ? createPortal(<Outline color={edge} geometry={geometry} />, root) : createPortal(<Outline color={edge} />, d.mesh))}
            {look.kind === 'wire' && !gpuWire && createPortal(<Edges geometry={d.skinned ? geometry! : d.mesh.geometry} live={liveWire} color={edge ?? wireColor} rest={!d.skinned || geometry === skeleton.rest.get(d.id!)} />, d.skinned ? root : d.mesh)}
          </Skin>
        )
      })}
    </>
  )
}

/** One of the instance's meshes, given its look's material; children go into the scene where they belong. */
function Skin({ drawn, look, clay, ghost, wireMaterial, children }: { drawn: Drawn; look: SkinLook; clay: Material; ghost: Material; wireMaterial?: Material; children?: ReactNode }) {
  if (look.kind === 'slots') return <SlotSkin drawn={drawn} slots={look.slots} hints={look.hints}>{children}</SlotSkin>
  const material = look.kind === 'clay' ? clay : look.kind === 'ghost' ? ghost : wireMaterial ?? hiddenMaterial
  return (
    <Dress drawn={drawn} material={material} shadows={look.kind === 'clay'} pick={look.kind === 'ghost' ? 'none' : look.kind === 'wire' ? 'surface' : 'full'}>
      {children}
    </Dress>
  )
}

function SlotSkin({ drawn, slots, hints, children }: { drawn: Drawn; slots: Slots; hints: ReadonlyMap<string, string | undefined>; children?: ReactNode }) {
  const resolved = resolvePart(drawn.part, slots, hints).material
  const material = useSlotMaterial(onGeometry(resolved, 'uv' in drawn.mesh.geometry.attributes), true)
  return (
    <Dress drawn={drawn} material={material} shadows={!renderPolicy(resolved).seeThrough} pick="full">
      {children}
    </Dress>
  )
}

/** Puts the material on the mesh, as SlotMesh and ModelMesh draw theirs. */
function Dress({ drawn: { mesh, part, skinned }, material, shadows, pick, children }: { drawn: Drawn; material: Material; shadows: boolean; pick: 'full' | 'surface' | 'none'; children?: ReactNode }) {
  useLayoutEffect(() => {
    mesh.material = material
    mesh.castShadow = shadows
    mesh.receiveShadow = shadows
    mesh.userData.slot = part.slot
    const raycast = skinned ? raycastPosed : raycastPieces
    mesh.raycast = pick === 'none' ? noRaycast : pick === 'surface' ? surfaceOnlyRaycast(raycast) : raycast
    // three's bounds are the rest skin's: a pose may leave them.
    if (skinned) mesh.frustumCulled = false
  }, [mesh, part, skinned, material, shadows, pick])
  return <>{children}</>
}

/** A mesh's edges in wireframe; live replaces them during a bone drag; rest edges are kept by the model. */
function Edges({ geometry, live, color, rest }: { geometry: BufferGeometry; live?: BufferGeometry; color: string; rest: boolean }) {
  const edges = useMemo(() => edgesOf(geometry), [geometry])
  useEffect(() => (rest ? undefined : () => disposeEdges(geometry)), [geometry, rest])
  return (
    <lineSegments geometry={live ?? edges} raycast={pickLinesRaycast} frustumCulled={!live}>
      <lineBasicMaterial color={color} />
    </lineSegments>
  )
}
