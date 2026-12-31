import { projectedChannels, type FramePatch } from '../creative-scene/state/workingFrame.ts'
import { modelCache, modelSummaries } from '../creative-scene/models/cache.ts'
import { groupedSite, venueEnvironment } from './sites.ts'
import { starterFlash } from '../creative-scene/fixtures/flash.ts'
import { kitFor } from '../creative-scene/fixtures/catalog.ts'
import { unifiedStudio, fixtureStudio, sharedStudio, meterStudio } from '../shootbinding/version.ts'
import { grounds, studioFloor } from './grounds.ts'
import { aimed, blocking, targetOf, type Aim } from './spatial.ts'
import { Quaternion, Vector3 } from 'three'
import type {
  SceneDocument,
  SceneObject,
  Marker,
  SceneOperation,
  EvaluatedScene,
} from '../creative-scene/api.ts'
import { newMarkerID, newObjectID } from '../creative-scene/ids.ts'
import { evaluateChannelsAt } from '../creative-scene/timeline/evaluate.ts'
import { atFrame } from '../creative-scene/rig/relations.ts'
import { shownIn, lockedIn } from '../creative-scene/objects/shadowBudget.ts'
import { worldOf, localMatrix, localUnder } from '../creative-scene/state/world.ts'
import { sameValue } from '../creative-scene/state/apply.ts'
import { cameraDefaults } from '../creative-scene/state/cameraDefaults.ts'
import { prepareAttached } from '../creative-scene/rig/attachmentRuntime.ts'
import { setup, stage, gearAt, type EditState } from '../shootcamera/session.ts'
import { blankTake, camera, relativeLens, type Take } from '../shootpose/frame.ts'
import { loadBody, female, male } from '../shootpose/body.ts'
import { prepareStudio } from '../shootpose/studio.ts'
import { equipmentSlot, gearSource } from '../shootpose/props.ts'
import { nativeEquipment, studioObjects, label } from '../shootpose/layout.ts'
import { lastUsed, writeTakes } from '../shootstudio/tracks.mjs'
import { registerRig } from '../shootbinding/native.ts'
import { syncGrip } from '../shootbinding/grip.ts'

type CameraFields = NonNullable<SceneObject['camera']>
export type Draft = EditState & {
  surfaces?: Record<string, NonNullable<SceneObject['material_slots']>>
  placement?: SceneObject['transform']
  offset?: number[]
  turn?: number
  placed?: Record<string, SceneObject>
  accessories?: Record<string, Pick<Take, 'gear' | 'seat'> & { local: SceneObject[] }>
  cameraTrack?: SceneObject['tracking']
  tracking?: Record<string, Aim | 'free'>
  recall?: Record<string, number>
  optics: Partial<CameraFields>
  lamps: SceneObject[]
  ambient?: number
  lighting: Record<string, SceneObject>
}
export type Base = Awaited<ReturnType<typeof enter>>
export const actorType = (o: SceneObject) => o.model?.builtin === female || o.model?.builtin === male
export const atShot = (doc: SceneDocument, id?: string, frame = 0) => {
  if(id?.startsWith('view:')) return undefined
  const ms = doc.scene.timeline.markers
  return (
    ms.find((m) => m.id === id) ??
    ms.filter((m) => m.frame <= frame).sort((a, b) => b.frame - a.frame)[0] ??
    ms[0]
  )
}

// A generated or missing camera is never attached to the actor. Convert only once,
// so the shot remains still if someone later animates the root.
export function cameraAt(objects: SceneObject[], actor: SceneObject, cam: SceneObject, take: Take) {
  const matrix = worldOf(objects)(actor.id).multiply(camera(take.lens).matrixWorld)
  const position = new Vector3(),
    q = new Quaternion(),
    s = new Vector3()
  matrix.decompose(position, q, s)
  if (
    Math.min(...s.toArray()) <= 0 ||
    Math.abs(s.x / s.y - 1) > 1e-5 ||
    Math.abs(s.z / s.y - 1) > 1e-5 ||
    Math.abs(q.lengthSq() - 1) > 1e-5
  )
    throw Error('人物或父级存在镜像、剪切或非等比缩放，请先在通用模式核对。')
  return {
    ...cam,
    parent_id: null,
    transform: { position: position.toArray(), rotation: q.normalize().toArray(), scale: [1, 1, 1] },
  }
}
function studioLights(rig: Awaited<ReturnType<typeof loadBody>>, lamps: SceneObject[]) {
  const objects: SceneObject[] = []
  rig.set({})
  const head = rig.point('head')
  for (const [i, o] of lamps.entries()) {
    const lamp: SceneObject = {
      ...o,
      name: fixtureStudio ? (i ? '轮廓光' : '主灯') : i ? '条形轮廓光' : '柔光主灯',
      transform: { ...o.transform, position: i ? [1.46, 1.82, -1.2] : [-1.44, 2.06, 1.12] },
      light: {
        type: 'area',
        ...(meterStudio
          ? { fixture: starterFlash(i === 1) }
          : fixtureStudio
            ? { fixture: kitFor(i ? 'strip' : 'octa') }
            : {}),
        color: meterStudio ? '#ffffff' : i ? '#ffe1c3' : '#f1f6ff',
        intensity: i ? 48 : 28,
        width: i ? (fixtureStudio ? 0.3 : 0.32) : 0.9,
        height: i ? 1.2 : 0.9,
        shape: i ? 'rectangle' : 'ellipse',
        cast_shadow: true,
      },
    }
    objects.push(aimed(lamp, head))
  }
  return objects
}

// Never mix a starter kit with a built set or an animated scene.
export function canSetUp({ scene }: SceneDocument) {
  return (
    !scene.timeline.markers.length &&
    !scene.timeline.range &&
    !scene.animation &&
    scene.objects.every((o) => o.primitive?.builtin === 'ground@1' && !o.animation)
  )
}

export async function studioSetup(doc: SceneDocument, equipment: boolean): Promise<SceneOperation[]> {
  if (!canSetUp(doc)) throw Error('场景已有布置，请保留现有场景。')
  const objects = sharedStudio ? groupedSite('studio_medium') : grounds('studio_medium')
  if (!doc.scene.objects.some((o) => o.primitive?.builtin === 'ground@1')) objects.unshift(studioFloor())
  if (equipment) {
    const rig = await loadBody(female)
    const [actor, , ...lamps] = studioObjects(blankTake(), rig).objects
    objects.push(actor, ...studioLights(rig, lamps))
  }
  let order = Math.max(-1, ...doc.scene.objects.map((o) => o.order))
  return [
    { op: 'add_objects', objects: objects.map((o) => ({ ...o, order: ++order })) },
    {
      op: 'set_environment',
      environment: venueEnvironment(true),
    },
    { op: 'set_render', render: { ...doc.scene.render, mode: 'lit', engine: 'realtime_gi' } },
  ]
}

export async function enter(
  doc: SceneDocument,
  frame: number,
  marker?: string,
  chosen?: string,
  addBody?: typeof female | typeof male,
  standalone = false,
  patch?: FramePatch,
) {
  await Promise.all([prepareAttached(doc), !unifiedStudio || standalone ? prepareStudio() : undefined])
  const m = atShot(doc, marker, frame),
    at = m?.frame ?? frame
  const recorded = evaluateChannelsAt(doc.scene, at)
  const draft = patch?.frame === at ? patch : undefined
  const state = draft ? projectedChannels(recorded, draft) : recorded
  const visible = shownIn(state.objects)
  const people = state.objects.filter(actorType)
  const locked = lockedIn(state.objects)
  const ready = people.filter((o) => visible(o.id) && !locked(o.id))
  const selected = ready.find((o) => o.id === chosen)
  // A locked/hidden cast can stay in shot while the photographer works on
  // the set, lens or lighting. Never force a duplicate actor into that scene.
  const passive = sharedStudio && !standalone && !ready.length
  if (!addBody && people.length && !selected && !passive && ready.length !== 1)
    throw Error(ready.length ? '请先选择人物' : '原人物已锁定或隐藏。可以新增素体。')
  const source = addBody
    ? undefined
    : (selected ?? ready[0] ?? (passive ? people.find((o) => visible(o.id)) : undefined))
  const body = addBody ?? (source?.model?.builtin === male ? male : female)
  const rig = await loadBody(body)
  registerRig('builtin:' + body, rig.fresh())
  const t = { ...blankTake(), body }
  const [blank, cam, ...lamps] = studioObjects(t, rig).objects
  const actor = source ?? blank
  const objects = [...(draft ? state.objects : doc.scene.objects)]
  // An empty set uses world space for its temporary viewfinder. Its origin
  // is only a coordinate reference, never a rendered or saved performer.
  if (!source && (addBody || standalone)) objects.push(blank)
  const specified = marker?.startsWith('view:') ? marker.slice(5) : m?.camera_object_id
  const first = state.objects.find((o) => o.camera && (!specified || o.id === specified))
  const site = first && relativeLens(state.objects, first, source)
  if (first && !site) throw Error('无法换算当前机位，检查相机和人物的父级缩放。')
  const use =
    first ??
    cameraAt(
      state.objects.some((o) => o.id === actor.id) ? state.objects : [...state.objects, actor],
      actor,
      {
        ...cam,
        camera: {
          ...cameraDefaults,
          ...cam.camera,
          ...(meterStudio
            ? { exposure_mode: 'photo' as const, f_stop: 5.6, iso: 100, shutter_s: 1 / 160 }
            : {}),
        },
      },
      t,
    )
  if (!first) objects.push(use)
  if (standalone) objects.push(...studioLights(rig, lamps))
  const shot: Marker = {
    ...m,
    id: m?.id ?? doc.shot_id ?? newMarkerID(),
    camera_object_id: use.id,
    name: m?.name ?? (marker?.startsWith('view:') ? doc.title : '新分镜'),
    frame: at,
  }
  const local = {
    ...doc,
    scene: { ...(draft ? state : doc.scene), objects, timeline: { ...doc.scene.timeline, markers: [shot] } },
  }
  const base = setup(local, shot.id, actor.id)
  const initial: Draft = {
    ...base.initial,
    optics: {
      exposure_mode: use.camera?.exposure_mode,
      f_stop: use.camera?.f_stop,
      shutter_s: use.camera?.shutter_s,
      iso: use.camera?.iso,
      depth_of_field: use.camera?.depth_of_field,
    },
    lamps: [],
    lighting: {},
  }
  return {
    doc,
    recorded,
    virtual: !m && !first ? use : undefined,
    models: modelSummaries(doc.models, modelCache.local.getState(), modelCache.known.getState()),
    base,
    rig,
    initial,
    shot,
    source,
    ready,
    actor: base.actor ?? blank,
    // Reference skeletons for subjects placed after opening an empty set.
    rigs: new Map([[rig.id, rig]]),
    // Draft IDs survive a pointer preview and a second pose adjustment.
    // Never share the table across documents or shots.
    equipmentIDs: new Map<string, string>(),
    added: !!base.actor && !source,
    hasMarker: !!m,
  }
}

function replaceEquipment(
  objects: SceneObject[],
  id: string,
  frame: number,
  items: SceneObject[],
  equipment: SceneObject[],
  gear: Take['gear'],
  ids?: Map<string, string>,
) {
  const matrix = worldOf(objects)
  const world = matrix(id)
  const held = items.filter((o) => atFrame(o.bone_links, frame)?.actor_id === id)
  const managed = new Set(
    gearAt(held, frame, world.getMaxScaleOnAxis(), world, matrix).map((g) => g[gearSource]),
  )
  const links = held.filter((o) => managed.has(o.id))
  const locked = lockedIn(objects)
  if (links.some((o) => locked(o.id))) throw Error('道具或父级已锁定，请先解锁。')
  const pending = new Set(links.map((o) => o.id))
  let index = 0
  const changed = equipment.map((o) => {
    if (o.parent_id) return o
    const source = gear[index++]?.[gearSource]
    const old =
      o.model?.builtin &&
      links.find(
        (i) => pending.has(i.id) && i.model?.builtin === o.model?.builtin && (!source || source === i.id),
      )
    if (old) pending.delete(old.id)
    const slot = equipmentSlot(id, index, o.model?.builtin ?? o.name)
    const pendingID = old ? old.id : (ids?.get(slot) ?? o.id)
    ids?.set(slot, pendingID)
    const transform = localUnder(
      matrix(old ? old.parent_id : null),
      world.clone().multiply(localMatrix(o.transform)),
    )
    if (!transform) throw Error('道具超出场景范围')
    return {
      ...o,
      id: pendingID,
      ...(old
        ? { parent_id: old.parent_id, order: old.order, name: old.name, material_slots: old.material_slots }
        : {}),
      transform,
      bone_links: o.bone_links?.map((k) => ({
        ...k,
        frame: frame,
        placement: k.placement && transform,
      })),
    }
  })
  objects = objects.filter((o) => !links.some((i) => i.id === o.id))
  for (const o of links)
    if (pending.has(o.id))
      objects.push({ ...o, visible: false, bone_links: [{ mode: 'free', frame: frame }] })
  return [...objects, ...changed]
}

export function materialize(b: Base, d: Draft) {
  const { base, rig, actor, shot } = b
  let state = stage(base, d)
  if (d.turn || d.offset?.some((n) => n !== 0)) {
    const world = worldOf(state.objects)
    const shift = blocking(world(actor.id), d)
    const affected = new Set([actor.id, shot.camera_object_id])
    state = {
      ...state,
      objects: state.objects.map((o) => {
        if (!affected.has(o.id)) return o
        if (o.locked) throw Error(o.name + ' 已锁定')
        let parent = o.parent_id
        while (parent) {
          if (affected.has(parent)) return o
          parent = state.objects.find((row) => row.id === parent)?.parent_id ?? null
        }
        const transform = localUnder(world(o.parent_id), shift.clone().multiply(world(o.id)))
        if (!transform) throw Error('站位超出可用范围')
        return { ...o, transform }
      }),
    }
  }
  const cam = state.objects.find((o) => o.id === shot.camera_object_id)!
  const lens = {
    ...cam,
    ...(d.cameraTrack && { tracking: d.cameraTrack }),
    camera: {
      ...cameraDefaults,
      ...cam.camera,
      ...d.optics,
      sensor_mm: d.take.lens.sensor ? [...d.take.lens.sensor] : cameraDefaults.sensor_mm,
    },
  }
  let objects = state.objects.map((o) => (o === cam ? lens : o))
  if (JSON.stringify(d.take.gear) !== JSON.stringify(base.initial.take.gear) || d.take.seat) {
    const contents = nativeEquipment(syncGrip(rig, d.take), rig, actor.id)
    objects = replaceEquipment(
      objects,
      actor.id,
      shot.frame,
      base.items,
      contents,
      d.take.gear,
      b.equipmentIDs,
    )
  }
  const added = Object.values(d.placed ?? {}).filter((o) => !objects.some((a) => a.id === o.id))
  let assembled = [...objects, ...added, ...d.lamps].map((o) => {
    const at = d.placed?.[o.id] ?? d.lighting[o.id] ?? o
    const aim = d.tracking?.[o.id]
    return at.light && aim && aim !== 'free'
      ? aimed(at, targetOf(b, d, aim), at.parent_id ? b.base.view.world(at.parent_id) : undefined)
      : at
  })
  if (d.placement) {
    assembled = assembled.map((o) => (o.id === actor.id ? { ...o, transform: d.placement! } : o))
    const world = worldOf(assembled)
    const pose = world(actor.id).multiply(camera(d.take.lens).matrixWorld)
    const transform = localUnder(world(cam.parent_id), pose)
    if (!transform) throw Error('无法保持摄影机位置，请检查父级缩放。')
    assembled = assembled.map((o) =>
      o.id === cam.id ? { ...o, transform: { ...transform, scale: cam.transform.scale } } : o,
    )
  }
  for (const [id, assets] of Object.entries(d.accessories ?? {})) {
    if (!assembled.some((o) => o.id === id && o.visible)) continue
    const shown = shownIn(base.state.objects)
    assembled = replaceEquipment(
      assembled,
      id,
      shot.frame,
      base.state.objects.filter((o) => shown(o.id)),
      assets.local,
      assets.gear,
      b.equipmentIDs,
    )
  }
  return {
    ...state,
    ...(d.ambient !== undefined
      ? {
          environment: {
            ...state.environment,
            ambient: { ...state.environment.ambient, intensity: d.ambient },
          },
        }
      : {}),
    objects: d.surfaces
      ? assembled.map((o) => (d.surfaces?.[o.id] ? { ...o, material_slots: d.surfaces[o.id] } : o))
      : assembled,
  } satisfies EvaluatedScene
}
export function freeze(b: Base, s: EvaluatedScene): SceneDocument {
  return {
    ...b.doc,
    models: b.models,
    scene: { ...s, timeline: { ...b.doc.scene.timeline, markers: [b.shot] } },
  }
}
export function capture(b: Base, state: EvaluatedScene, name: string, variant = false, fromView?: {position:number[];rotation:number[]}) {
  const target = b.doc.scene
  const hasKeys =
    target.timeline.markers.length ||
    target.timeline.range ||
    target.objects.some((o) => o.animation || o.bone_links?.length) ||
    target.animation
  const frame = hasKeys ? lastUsed(target) + (target.timeline.fps ?? 24) : 0
  if (frame > 100000) throw Error('时间线没有足够空间')
  const input = state.objects.find((o) => o.id === b.shot.camera_object_id)!
  // Compare authored channels. A solved rotation or a live focal distance
  // would classify a light-only variant as a new camera angle.
  const source = new Map((b.recorded ?? b.base.state).objects.map((o) => [o.id, o]))
  const previousCamera = source.get(input.id) ?? b.base.view.camera
  const cam: SceneObject = { ...input, id: newObjectID(), locked: false, name: label(name + ' · 机位') }
  if (fromView) {
    cam.parent_id=null
    cam.transform={...fromView,scale:[1,1,1]}
    delete cam.tracking
    delete cam.animation
    delete cam.bone_links
  }
  const marker: Marker = {
    id: newMarkerID(),
    name: label(name),
    frame,
    camera_object_id: cam.id,
    ...(b.shot.cast_refs?.length ? { cast_refs: b.shot.cast_refs } : {}),
    ...(variant && b.hasMarker
      ? {
          variant_of: b.shot.variant_of ?? b.shot.id,
          variant_kind: !sameValue((source.get(b.actor.id) ?? b.actor).pose, state.objects.find((o) => o.id === b.actor.id)?.pose)
            ? 'pose'
            : !sameValue(input.camera, { ...cameraDefaults, ...previousCamera.camera }) ||
                !sameValue(input.transform, previousCamera.transform) ||
                !sameValue(input.tracking ?? {}, previousCamera.tracking ?? {})
              ? 'camera'
              : 'light',
        }
      : {}),
  }
  const original = new Map(target.objects.map((o) => [o.id, o]))
  const values = new Map<string, SceneObject>()
  for (const o of state.objects) {
    const before = original.get(o.id)
    if (o.camera) continue
    if (
      !before ||
      before.animation ||
      before.bone_links?.length ||
      o === b.actor ||
      o.id === b.actor.id ||
      o.light ||
      o !== source.get(o.id)
    )
      values.set(o.id, o)
  }
  const ops = writeTakes(
    target,
    [{ frame, sampleAt: b.shot.frame, values, state }],
    [marker],
    [cam],
    undefined,
    !!hasKeys,
  )
  return { ops, marker }
}
