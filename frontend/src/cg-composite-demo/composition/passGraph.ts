import type { EvaluatedScene } from '../../creative-scene/api.ts'
import { activeRig } from './proxy/geometry.ts'
import { worldOf } from '../../creative-scene/state/world.ts'
import {
  entryFor,
  isLit,
  renderables,
  shadowSet,
  type Composition,
  type Entry,
  type Split,
} from './document.ts'
import type { PreviousPass } from './delivery.ts'
import { ambientOf, sceneLights } from './light.ts'
import { effectiveLights, lightChannels, lampWeight } from './lightGroups.ts'
import type { lensCamera } from './geometry.ts'

// These are references to immutable render inputs in the *current* shot. Never
// retain the full canvas, mesh or bitmap in a historical layer receipt.
const handles = new WeakMap<object, number>()
let seq = 0
function handle(value?: object) {
  if (!value) return 0
  let key = handles.get(value)
  if (!key) handles.set(value, (key = ++seq))
  return key
}

// Saving a scene may reorder keys (e.g. width/height). Only arrays carry
// meaningful order here; object insertion order is not a render input.
function signature(value: unknown) {
  return JSON.stringify(value, (_key, x: unknown) => {
    if (!x || typeof x !== 'object' || Array.isArray(x)) return x
    const v = x as Record<string, unknown>
    return Object.fromEntries(
      Object.keys(v)
        .sort()
        .map((key) => [key, v[key]]),
    )
  })
}
export type LinkMode = 'live' | 'frozen'
export type Inputs = Record<string, string>
export type PassReceipt = { inputs: Inputs; split: Split; digest: string; vacant?: boolean }
export type PassDescriptor = Pick<PreviousPass, 'key' | 'shadow' | 'objectId' | 'channelId'>
type Frame = ReturnType<typeof lensCamera>

// Refer to immutable mesh buffers by identity. Disabled alternate takes
// and the original GLB bytes do not participate in rendering.
function geometryKey(e: Entry, channel: 'cast' | 'shade' | 'block') {
  const rig = activeRig(e)
  return (
    rig && [
      rig.eye,
      rig.grounded,
      rig.parts
        .filter((p) => p.enabled && p[channel] !== false)
        .map(({ asset, bounds, basis, pose, pins, seatFrom, placement }) => [
          handle(asset),
          bounds,
          basis,
          pose,
          pins,
          handle(seatFrom),
          placement,
        ]),
    ]
  )
}
function cameraGeometry(e: Entry) {
  return activeRig(e)?.depth ? geometryKey(e, 'block') : undefined
}
function relief(e: Entry) {
  const rig = activeRig(e)
  const s = e.subject
  return [
    s?.normal,
    s?.relief,
    s?.flipX,
    s?.flipY,
    rig
      ? [
          geometryKey(e, 'shade'),
          rig.occlusion ? geometryKey(e, 'block') : null,
          rig.normals,
          rig.occlusion,
          rig.transmission,
          rig.fusion,
          rig.detail,
          rig.scale,
          rig.spatial,
          rig.influence,
        ]
      : s?.selfOcclusion,
    s?.normal === 'silhouette' || (!rig && s?.selfOcclusion) ? s?.shape : null,
    s?.normal === 'map' ? [handle(s.map?.pixels), s.map?.bounds, s.map?.sourceId] : null,
  ]
}

// One set of shared inputs per evaluated scene. A pass subscribes only to the
// branches it uses. Names, selection, solo, gizmos and 2D styling aren't inputs.
export function passGraph(scene: EvaluatedScene, doc: Composition, frame: Frame) {
  const world = worldOf(scene.objects)
  const lights = effectiveLights(doc, sceneLights(scene))
  const surfaces = renderables(scene.objects)
    .map((object) => ({ object, entry: entryFor(doc, object.id) }))
    .filter(({ entry }) => Object.values(entry.flags).some(Boolean))
  const byId = new Map(surfaces.map((s) => [s.object.id, s]))
  const view = signature([
    frame.width,
    frame.height,
    frame.camera.matrixWorld.elements,
    frame.camera.projectionMatrix.elements,
  ])
  const ambient = signature(ambientOf(scene).toArray())
  const shapes = new Map(
    surfaces.map(({ object: o, entry: e }) => {
      const im = e.image
      return [
        o.id,
        signature([
          o.id,
          world(o.id).elements,
          o.primitive,
          o.model,
          o.pose,
          im && [
            im.source.id,
            handle(im.pixels),
            im.bounds,
            handle(im.registration),
            handle(im.fitted),
            im.aligned,
            im.floating,
          ],
          e.fittedProxy,
          e.proxyFor,
        ]),
      ]
    }),
  )
  // Cutouts, including hidden blockers, can affect other objects at the
  // camera. Keep these dependencies separate from surface shading.
  function opacity(o: EvaluatedScene['objects'][number]) {
    return Object.entries(o.material_slots ?? {})
      .flatMap(([key, slot]) => {
        const alpha = slot.params?.opacity ?? 1
        return alpha === 1 ? [] : [[key, alpha]]
      })
      .sort(([a], [b]) => String(a).localeCompare(String(b)))
  }
  const coverage = surfaces
    .filter(({ entry: e }) => e.flags.block)
    .map(({ object: o, entry: e }) => [shapes.get(o.id), e.flags.visible, opacity(o), cameraGeometry(e)])
    .flat()
  const blockers = signature(coverage)
  const depth = signature(
    surfaces
      .filter(({ entry: e }) => e.flags.visible || e.flags.block || e.flags.receive)
      .map(({ object: o, entry: e }) => [
        shapes.get(o.id),
        e.flags.visible,
        e.flags.block,
        cameraGeometry(e),
      ]),
  )
  const radiance = new Map(
    lights.map((l) => {
      const { cast_shadow: _, ...params } = l.spec
      return [
        l.id,
        signature([
          l.id,
          params,
          l.at.toArray(),
          l.axis.toArray(),
          l.rotation.toArray(),
          l.color.toArray(),
          l.size,
        ]),
      ]
    }),
  )
  function contribution(e: Entry, lamp: string) {
    return [radiance.get(lamp), lampWeight(e, lamp), e.subject?.lampMasks?.[lamp]]
  }
  const groups = lightChannels(doc, lights, 'group')
  let shadowInputs: Inputs | undefined
  function shadows(): Inputs {
    if (shadowInputs) return shadowInputs
    // Every split shadow is normalized by the total received illumination.
    // Changes in another lamp can alter even an unchanged caster’s pass.
    const casting = lights
      .filter((l) => l.spec.cast_shadow)
      .map((l) => [
        l.id,
        [...shadowSet(surfaces, l.id)].map((id) => {
          const s = byId.get(id)!
          const owner = s.entry.proxyFor ?? id
          const subject = doc.entries[owner]?.subject
          return [
            shapes.get(id),
            opacity(s.object),
            shapes.get(owner),
            subject?.proxyMode,
            subject?.proxyMode === 'volume' || s.entry.fittedProxy ? subject?.shape : null,
            geometryKey(s.entry, 'cast'),
            activeRig(s.entry)?.fringe
              ? activeRig(s.entry)!
                  .parts.filter((p) => p.enabled)
                  .map((p) => [handle(p.asset), p.pose, p.pins, p.placement])
              : null,
            activeRig(s.entry)?.fringe,
            subject?.skipReceivers,
          ]
        }),
      ])
    const receiving = surfaces
      .filter(({ entry: e }) => e.flags.receive)
      .map(({ object: o, entry: e }) => {
        const passive = e.image && e.flags.receive && !lights.some((l) => isLit(e, l.id))
        return [
          o.id,
          e.flags.receive,
          opacity(o),
          relief(e),
          lights.map((l) => (passive ? radiance.get(l.id) : isLit(e, l.id) ? contribution(e, l.id) : null)),
        ]
      })
    shadowInputs = {
      机位: view,
      场景遮挡: depth,
      投影物件: signature(casting),
      接影与光照: signature([ambient, receiving]),
      阴影设置: signature([doc.strength, doc.tint, doc.protection]),
    }
    return shadowInputs
  }
  // A reflection or bounce can reach the camera from an object that is
  // outside its frustum. Keep this branch off of direct photo-light passes.
  let transport: string | undefined
  function transportScene() {
    return (transport ??= signature(
      surfaces.map(({ object: o, entry: e }) => [
        shapes.get(o.id),
        o.material_slots,
        e.flags.visible,
        e.flags.block,
        e.image && [relief(e), e.subject?.proxyMode, e.subject?.shape, geometryKey(e, 'shade')],
      ]),
    ))
  }
  const exposure = signature([
    scene.render.exposure_ev,
    scene.render.exposure_mode,
    scene.render.exposure_ev100,
    scene.render.exposure_compensation,
    scene.environment,
    frame.exposure,
  ])
  function inputs(pass: PassDescriptor, split: Split): Inputs {
    if (pass.key === 'backdrop')
      return { 背景: signature([doc.background, frame.width, frame.height, scene.environment.sky]) }
    const channel = pass.channelId
    const members = !channel
      ? undefined
      : split === 'group'
        ? (groups.find((g) => g.id === channel)?.lights ?? [])
        : lights.some((l) => l.id === channel)
          ? [channel]
          : []
    // A switched-off emitter is still a member. Only a change in group
    // membership needs manual re-splitting.
    const routing: Inputs = {}
    if (split === 'group' && channel) {
      const output = doc.groups?.find((g) => g.id === channel)
      const parent = doc.groups?.find((g) => g.lights.includes(channel))
      routing['灯组成员'] = signature(
        output ? [output.id, [...output.lights].sort()] : [parent?.id ?? null, channel],
      )
    }
    if (pass.shadow)
      return { ...shadows(), ...routing, 阴影分层: signature([split, channel, members, pass.objectId]) }
    const target = pass.objectId && byId.get(pass.objectId)
    if (!target) return { ...routing, 物件: '未启用' }
    const { object: o, entry: e } = target
    const result: Inputs = {
      ...routing,
      机位: view,
      物件与素材: shapes.get(o.id)!,
      遮挡: blockers,
      入镜: signature(e.flags.visible),
      ...(activeRig(e)?.depth ? { 代理深度: signature(cameraGeometry(e)) } : {}),
    }
    const indirect = pass.key.startsWith('indirect:') || pass.key.startsWith('reflection:')
    if (indirect || !e.image || pass.key.startsWith('illumination:')) result['渲染引擎'] = scene.render.engine
    if (indirect || !e.image) {
      result['环境与曝光'] = exposure
      if (scene.render.engine === 'realtime_gi') result['反弹与反射物件'] = transportScene()
    }
    if (pass.key.startsWith('illumination:') || (indirect && e.image)) {
      const s = e.subject
      result['深度'] = depth
      result['主体受光'] = signature([relief(e), s?.muted, s?.gain, s?.exclude, e.flags.block])
      result['关联灯光'] = signature(
        lights
          .filter((l) => (!members || members.includes(l.id)) && isLit(e, l.id))
          .map((l) => contribution(e, l.id)),
      )
    } else if (!e.image) {
      result['材质'] = signature(o.material_slots ?? null)
      result['环境光'] = ambient
      result['关联灯光'] = signature(lights.filter((l) => isLit(e, l.id)).map((l) => contribution(e, l.id)))
    }
    return result
  }
  return { inputs }
}
export type PassGraph = ReturnType<typeof passGraph>

export type Inspection = Record<string, Inputs>
// Identical passes can have different 2D versions and visibility, but share
// current scene inputs, including when a new copy is made after inspection.
export function inspectionKey(key: string, split: Split) {
  return JSON.stringify([key, split])
}
export function changedInputs(before: Inputs, inputs: Inputs) {
  return [...new Set([...Object.keys(inputs), ...Object.keys(before)])].filter((k) => inputs[k] !== before[k])
}
// Re-evaluate after undo, locking or detaching a layer. Never persist a UI warning as state.
export function layoutIssue(before: Inputs, changes: string[]) {
  if (changes.includes('渲染引擎') && before['渲染引擎']) return '引擎已改变，请重新分层'
  if (changes.includes('灯组成员')) return '灯组成员已变，请重新分层'
}

export type UpdateItem = { pass: PreviousPass; inputs: Inputs; changes: string[]; blocked?: string }
export function planUpdates(graph: PassGraph, previous: PreviousPass[]) {
  const items: UpdateItem[] = []
  for (const pass of previous) {
    if (!pass.receipt) continue
    const { split, inputs: before } = pass.receipt
    const inputs = graph.inputs(pass, split)
    const changes = changedInputs(before, inputs)
    const row = { ...pass, pending: changes, issue: layoutIssue(before, changes) }
    items.push({ pass: row, inputs, changes, blocked: blockedReason(row) })
  }
  return items
}
export type SyncScope = 'visible' | 'all' | { layer: string }

export function blockedReason(row: PreviousPass) {
  return row.issue ?? (row.locked ? '图层已锁定' : row.protection)
}

// A single explicit update may bypass freeze/visibility, never a write guard.
export function eligible(row: PreviousPass, scope: SyncScope) {
  if (!row.pending?.length || blockedReason(row)) return false
  if (typeof scope === 'object') return row.id === scope.layer
  return row.mode !== 'frozen' && (scope === 'all' || !row.hidden)
}
export const canSync = (item: UpdateItem) => eligible(item.pass, 'visible')

export function linkSummary(rows: PreviousPass[]) {
  const pending = rows.filter((p) => p.pending?.length)
  // Old hidden passes can belong to a different engine. Their own layout
  // guard still applies, without preventing updates of the visible stack.
  const needRebuild = pending.some(
    (p) => !p.hidden && p.pending!.includes('渲染引擎') && p.receipt?.inputs['渲染引擎'],
  )
  const all = needRebuild ? [] : pending.filter((p) => eligible(p, 'all'))
  return {
    changed: pending.length,
    hidden: pending.filter((p) => p.hidden).length,
    ready: all.filter((p) => !p.hidden).length,
    all: all.length,
    needRebuild,
  }
}
