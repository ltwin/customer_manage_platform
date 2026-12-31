import { Matrix4, Quaternion, Vector3 } from 'three'
import {
  type SceneDocument,
  type Marker,
  type SceneObject,
  type SceneOperation,
  readScene,
  commandScene,
} from '../creative-scene/api.ts'
import { currentAccount, read, type Canvas } from '../creative-canvas/editor/api.ts'
import { expectedUnits } from '../creative-scene/state/intents.ts'
import { applyOps } from '../creative-scene/state/apply.ts'
import { newMarkerID } from '../creative-scene/ids.ts'
import { prepareAttached } from '../creative-scene/rig/attachmentRuntime.ts'
import { evaluateChannelsAt } from '../creative-scene/timeline/evaluate.ts'
import { atFrame } from '../creative-scene/rig/relations.ts'
import { shownIn } from '../creative-scene/objects/shadowBudget.ts'
import { localMatrix, localUnder, worldOf } from '../creative-scene/state/world.ts'
import { blankTake, camera, relativeLens, type Take } from '../shootpose/frame.ts'
import { builtinModel } from '../creative-scene/models/catalog.ts'
import { gear, gearSource, itemKinds, propIDs } from '../shootpose/props.ts'
import { type Socket } from '../creative-scene/rig/attachments.ts'
import { female, male } from '../shootpose/body.ts'
import { sameLens } from '../shootpose/history.ts'
import { atMarker } from '../shootdemo/data.ts'

import { lastUsed, writeTakes } from '../shootstudio/tracks.mjs'

export type Source = {
  doc: SceneDocument
  marker: string
  trial?: { base: SceneDocument; groups: string[][]; study: string }
  lit?: boolean
}
export type EditState = {
  take: Take
  power: Record<string, number>
  ev: number
  positions: Record<string, number[]>
}
export function gearAt(
  items: SceneObject[],
  frame: number,
  unit: number,
  actorWorld?: Matrix4,
  world?: (id: string | null) => Matrix4,
  released?: ReadonlyMap<string, Take['gear'][number]>,
) {
  const result: Take['gear'] = []
  // The GLB origin sits at its base. Rehearsal models use the grip as origin.
  for (const item of items) {
    const k = itemKinds.find((key) => propIDs[key] === item.model?.builtin)
    const link = atFrame(item.bone_links, frame)
    const primary = link?.driver ?? link?.targets?.[0]
    const hand = primary?.bone
    if (!k || !link) continue
    // Recover a free object's current placement only while the photographer
    // is editing that exact prop. Never assign loose scenery to a performer.
    const loose = link.mode === 'free' ? released?.get(item.id) : undefined
    if (
      !loose &&
      ((link.mode !== 'follow' && link.mode !== 'fixed') ||
        !primary ||
        (hand !== 'rightHand' && hand !== 'leftHand'))
    )
      continue
    const pivot = builtinModel(propIDs[k])?.manifest.anchors.find((a) => a.id === 'grip')
    if (!pivot) continue
    const shift = (s: Socket) => ({ ...s, point: s.point.map((n, i) => n - pivot.position[i]) })
    // The scene stores placement under the object's parent with the model origin
    // at its base. The handheld editor works in the actor's local grip space.
    const parent = world?.(item.parent_id) ?? new Matrix4()
    const root = actorWorld ?? new Matrix4().makeScale(unit, unit, unit)
    const placement = link.placement
      ? localUnder(
          root,
          parent
            .clone()
            .multiply(localMatrix(link.placement))
            .multiply(new Matrix4().makeTranslation(...new Vector3().fromArray(pivot.position).toArray())),
        )
      : undefined
    if (link.placement && !placement) continue
    const [x, y] = item.transform.scale
    const size = placement?.scale[1] ?? (y * parent.getMaxScaleOnAxis()) / unit
    if (loose) {
      if (placement)
        result.push({ ...loose, [gearSource]: item.id, size, width: x / y, link: { ...link, placement } })
      continue
    }
    const points = [...(link.driver ? [link.driver] : []), ...(link.targets ?? [])].map(shift)
    result.push({
      ...gear(k, hand === 'leftHand' ? 'left' : 'right', points.length > 1),
      [gearSource]: item.id,
      size,
      width: x / y,
      slide: -points[0].point[1] * size,
      reverse: !!points[1] && points[1].point[1] > points[0].point[1],
      link: {
        ...link,
        placement: placement ?? undefined,
        driver: link.driver && shift(link.driver),
        targets: link.targets?.map(shift),
      },
    })
  }
  return result
}
export function setup(doc: SceneDocument, id: string, actorID?: string) {
  const view = atMarker(doc, id)
  if (!view || view.problem) throw Error(view?.problem || '分镜机位已移除')
  const state = evaluateChannelsAt(doc.scene, view.m.frame)
  const shown = shownIn(state.objects)
  const actors = state.objects.filter(
    (o) => shown(o.id) && (o.model?.builtin === female || o.model?.builtin === male),
  )
  const actor = actorID ? actors.find((o) => o.id === actorID) : actors[0]
  // Keep orbit edits in the untracked frame. Only the preview reads the solved camera.
  const cam = state.objects.find(o => o.id === view.camera.id)
  const lens = cam?.tracking?.target ? relativeLens(state.objects, cam, actor)
    : relativeLens(view.frame.objects, view.camera, actor)
  const take = blankTake()
  if (actor) {
    take.body = actor.model?.builtin === male ? male : female
    take.pose = actor.pose ?? {}
  }
  if (lens) take.lens = lens
  const lamps = state.objects.filter((o) => shown(o.id) && o.light)
  const power = Object.fromEntries(
    lamps.map((o) => [o.id, o.light?.intensity ?? (o.light?.type === 'area' ? 10000 : 1)]),
  )
  const positions = Object.fromEntries(lamps.map((l) => [l.id, l.transform.position]))
  const items = state.objects.filter(
    (o) => shown(o.id) && actor && atFrame(o.bone_links, view.m.frame)?.actor_id === actor.id,
  )
  take.gear = gearAt(
    items,
    view.m.frame,
    actor ? view.world(actor.id).getMaxScaleOnAxis() : 1,
    actor && view.world(actor.id),
    view.world,
  )
  const local = actor ? view.world(actor.id).invert() : new Matrix4()
  const scenery = state.objects.flatMap((o) => {
    if (!shown(o.id) || !o.primitive) return []
    const t = local.clone().multiply(view.world(o.id))
    const p = new Vector3(),
      q = new Quaternion(),
      s = new Vector3()
    t.decompose(p, q, s)
    return [
      {
        ...o,
        parent_id: null,
        transform: { position: p.toArray(), rotation: q.toArray(), scale: s.toArray() },
      },
    ]
  })
  const supported = state.objects.every((o) => !shown(o.id) || !o.model || o === actor || items.includes(o))
  return {
    state,
    actor,
    actors,
    items,
    lamps,
    view,
    scenery,
    editable:
      !!lens &&
      actors.length === 1 &&
      !!actor &&
      !actor.locked &&
      supported &&
      items.length === take.gear.length,
    initial: { take, power, ev: state.render.exposure_ev, positions },
  }
}
export type Setup = ReturnType<typeof setup>
export function stage(base: Setup, edit: EditState) {
  const { state, view, actor, initial } = base
  const objects = state.objects.map((o) => {
    if (o === actor && edit.take.pose !== initial.take.pose) return { ...o, pose: edit.take.pose }
    if (
      o.light &&
      edit.power[o.id] !== undefined &&
      (edit.power[o.id] !== initial.power[o.id] || edit.positions[o.id] !== initial.positions[o.id])
    )
      return {
        ...o,
        transform: { ...o.transform, position: edit.positions[o.id] },
        light: { ...o.light, intensity: edit.power[o.id] },
      }
    if (o.id !== view.camera.id || !o.camera || sameLens(initial.take.lens, edit.take.lens)) return o
    const l = edit.take.lens
    const c = camera(l)
    const transform = worldOf(state.objects)
    const parent = transform(o.parent_id ?? null).invert()
    const origin = actor ? transform(actor.id) : new Matrix4()
    const local = parent.multiply(origin).multiply(c.matrixWorld)
    const p = new Vector3(),
      q = new Quaternion()
    local.decompose(p, q, new Vector3())
    return {
      ...o,
      transform: { ...o.transform, position: p.toArray(), rotation: q.normalize().toArray() },
      camera: {
        ...o.camera,
        focal_mm: l.mm,
        sensor_mm: l.sensor ? [...l.sensor] : o.camera.sensor_mm,
        aspect: l.aspect,
      },
    }
  })
  return { ...state, objects, render: { ...state.render, exposure_ev: edit.ev } }
}
export function monitor(doc: SceneDocument, base: Setup, edit: EditState): SceneDocument {
  return {
    ...doc,
    scene: { ...stage(base, edit), timeline: { ...doc.scene.timeline, markers: [base.view.m] } },
  }
}
export type Selection = { id: string; edit?: EditState }
// Sample before solving grips. Keep one set, one cast and only the cameras
// chosen by the photographer. Native revisions append a protected alternate.
export function develop(source: Source, picks: Selection[]) {
  const { doc, trial } = source,
    origin = trial?.base ?? doc,
    target = origin.scene
  if (
    trial
      ? picks.length !== trial.groups.length || picks.some((p, i) => !trial.groups[i].includes(p.id))
      : picks.length !== 1
  )
    throw Error('请为每一镜选择一个动作')
  const existing = new Set(target.objects.map((o) => o.id))
  const first = trial ? 0 : lastUsed(target) + (target.timeline.fps ?? 24)
  const markers: Marker[] = []
  const samples = picks.map(({ id, edit }, i) => {
    const b = setup(doc, id)
    const m = b.view.m,
      frame = first + i * (target.timeline.fps ?? 24)
    if (frame > 100000) throw Error('时间线没有足够空间')
    const state = edit ? stage(b, edit) : b.state
    const values = new Map<string, SceneObject>()
    for (const o of state.objects) {
      const original = doc.scene.objects.find((x) => x.id === o.id)!
      if (o.camera && trial && o.id !== m.camera_object_id) continue
      if (
        !existing.has(o.id) ||
        original.animation ||
        original.bone_links?.length ||
        o !== b.state.objects.find((x) => x.id === o.id)
      ) {
        values.set(o.id, o)
      }
    }
    const marker = { ...m, frame }
    if (!trial) {
      marker.id = newMarkerID()
      marker.variant_of = m.variant_of ?? m.id
      marker.variant_kind =
        edit && JSON.stringify(edit.take.pose) !== JSON.stringify(b.initial.take.pose)
          ? 'pose'
          : edit && !sameLens(edit.take.lens, b.initial.take.lens)
            ? 'camera'
            : 'light'
      marker.name =
        Array.from(m.name.replace(/ · 手调$/, ''))
          .slice(0, 42)
          .join('') + ' · 手调'
    }
    markers.push(marker)
    return { frame, sampleAt: m.frame, values, state }
  })
  // Static set geometry is shared across all shots. A different camera
  // per cut is fixed, not an object made invisible on all the other cuts.
  const fixed: SceneObject[] = []
  if (trial)
    for (const s of samples)
      for (const [id, obj] of s.values) {
        if (obj.camera && !existing.has(id)) {
          fixed.push(obj)
          s.values.delete(id)
        }
      }
  const operations = writeTakes(target, samples, markers, fixed, trial ? doc.scene.environment : undefined)
  if (trial && target.render.engine !== doc.scene.render.engine) {
    const op = operations.find((o) => o.op === 'set_render')
    if (op) op.render = { ...op.render, engine: doc.scene.render.engine }
    else operations.push({ op: 'set_render', render: { engine: doc.scene.render.engine } })
  }
  return { origin, operations, markers }
}
export function simulate(doc: SceneDocument, operations: SceneOperation[]) {
  return { ...doc, scene: applyOps({ scene: doc.scene, title: doc.title }, operations).scene }
}
export async function commit(canvas: string, draft: ReturnType<typeof develop>) {
  const { origin, operations, markers } = draft
  if (origin.shot_id) throw Error('请打开摄影分镜调整。在这里另存时间标记会改变原动画。')
  const account = currentAccount()
  if (!account) throw Error('请重新登录')
  const [live, board] = await Promise.all([readScene(origin.id), read<Canvas>('/canvases/' + canvas)])
  if (live.revision !== origin.revision || !board.nodes.some((n) => n.data.document_id === live.id))
    throw Error('这份场景已有改动或已移除，草稿保留。请重新打开当前分镜核对。')
  for (const m of markers)
    for (const ref of m.cast_refs ?? [])
      if (!board.nodes.some((n) => n.id === ref.node_id && n.data.content_revision_id === ref.revision_id))
        throw Error('造型已更换，请先核对当前角色卡。')
  const expected = Object.fromEntries(
    operations.flatMap((op) => expectedUnits(op, live)).map((k) => [k, live.unit_revs[k] ?? null]),
  )
  await commandScene(account, live.id, crypto.randomUUID(), new Date().toISOString(), {
    expected,
    operations,
  })
  return prepareAttached(await readScene(live.id))
}

export async function openCurrent(id: string, marker?: string) {
  const doc = await prepareAttached(await readScene(id))
  const m = marker
    ? doc.scene.timeline.markers.find((m) => m.id === marker)
    : doc.scene.timeline.markers.find((m) => m.camera_object_id)
  if (marker && !m) throw Error('这镜已移除，请从场景重新选择。')
  if (!m) return
  const source = { doc, marker: m.id, lit: m.variant_kind === 'light' }
  setup(doc, m.id)
  return source
}
