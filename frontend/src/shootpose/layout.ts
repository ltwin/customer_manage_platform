import { trackRefs } from '../creative-scene/rig/tracking.ts'
import { atFrame, type Socket } from '../creative-scene/rig/attachments.ts'
import { Quaternion, Vector3 } from 'three'
import type {
  SceneDocument,
  SceneObject,
  SceneOperation,
  EvaluatedScene,
  Marker,
  AnimationPatch,
} from '../creative-scene/api.ts'
import { newMarkerID, newObjectID } from '../creative-scene/ids.ts'
import { type BodyRig, xyz } from './body.ts'
import { camera, type Take } from './frame.ts'
import { builtinModel } from '../creative-scene/models/catalog.ts'
import { furnishing, gear, mount, propIDs, supports, type Item, type Support } from './props.ts'
import { lightAt } from './studio.ts'
import type { SourceFrame } from './bridge.ts'

export const label = (text: string) => Array.from(text.trim()).slice(0, 50).join('') || '分镜'

function lamp(name: string, direction: Vector3, intensity: number, color: string): SceneObject {
  const q = new Quaternion().setFromUnitVectors(new Vector3(0, 0, 1), direction)
  return {
    id: newObjectID(),
    kind: 'light',
    name,
    parent_id: null,
    order: 0,
    visible: true,
    locked: false,
    transform: {
      position: xyz(
        direction
          .clone()
          .multiplyScalar(4)
          .add(new Vector3(0, 0.84, 0)),
      ),
      rotation: q.toArray(),
      scale: [1, 1, 1],
    },
    light: { type: 'directional', intensity, color, cast_shadow: true },
  }
}
// The catalog places objects on the floor, whereas the rehearsal places
// a prop by its grip. Transform the GLB anchor with the complete scale
// before rotating, so a wider blade or reversed grip stays in the hand.
function propInstance(
  root: SceneObject,
  kind: Item | Support,
  anchorID: 'grip' | 'base',
  height = 1,
): SceneObject {
  const m = builtinModel(propIDs[kind])
  const anchor = m?.manifest.anchors.find((a) => a.id === anchorID)
  if (!m || !anchor) throw Error('内置模型缺少定位信息：' + kind)
  const { position, rotation, scale: input } = root.transform
  const scale = new Vector3().fromArray(input)
  scale.y *= height
  const offset = new Vector3()
    .fromArray(anchor.position)
    .multiply(scale)
    .applyQuaternion(new Quaternion().fromArray(rotation))
  return {
    ...root,
    kind: 'model_instance',
    model: { builtin: m.id },
    material_slots: structuredClone(m.materials),
    transform: { position: xyz(new Vector3().fromArray(position).sub(offset)), rotation, scale: xyz(scale) },
  }
}
export function nativeEquipment(t: Take, rig: BodyRig, actorID?: string) {
  rig.set(t.pose)
  const output: SceneObject[] = []
  for (const g of t.gear) {
    const { objects } = mount(rig, g)
    // An articulated edit cannot be represented by scaling a static mesh.
    const articulated = g.kind === '双截棍' && g.hinge !== gear(g.kind).hinge
    const prop = articulated ? objects[0] : propInstance(objects[0], g.kind, 'grip')
    if (g.link && actorID) {
      // Convert each pivot from the preview's grip-relative coordinates
      // into the GLB's bottom-origin space. Rotation stays bone relative.
      const anchor = articulated
        ? [0, 0, 0]
        : builtinModel(propIDs[g.kind])!.manifest.anchors.find((a) => a.id === 'grip')!.position
      const shifted = (s: Socket) => ({ ...s, point: s.point.map((v, i) => v + anchor[i]) })
      prop.bone_links = [
        {
          ...g.link,
          frame: 0,
          actor_id: g.link.mode === 'free' ? undefined : actorID,
          driver: g.link.driver && shifted(g.link.driver),
          targets: g.link.targets?.map(shifted),
          placement: g.link.placement && prop.transform,
        },
      ]
    }
    output.push(prop)
    if (articulated) output.push(...objects.slice(1))
  }
  const s = t.seat
  if (s) {
    const objects = furnishing(s)
    const scale = s.height / supports[s.kind]
    if (s.kind === '椅子' && scale !== 1) output.push(...objects)
    else output.push(propInstance(objects[0], s.kind, 'base', scale))
  }
  return output
}
export function studioObjects(t: Take, rig: BodyRig) {
  const c = camera(t.lens),
    l = t.light
  const cam: SceneObject = {
    id: newObjectID(),
    kind: 'camera',
    name: '分镜机位',
    parent_id: null,
    order: 2,
    visible: true,
    locked: false,
    transform: { position: c.position.toArray(), rotation: c.quaternion.toArray(), scale: [1, 1, 1] },
    camera: {
      ...(t.lens.sensor && { sensor_mm: [...t.lens.sensor] }),
      aspect: t.lens.aspect,
      focal_mm: t.lens.mm,
      near: c.near,
      far: c.far,
    },
  }
  const performer = rig.actor(t.pose, newObjectID())
  const objects = [
    performer,
    cam,
    ...nativeEquipment(t, rig, performer.id),
    lamp('预演主光', lightAt(l.azimuth, l.height), l.intensity, '#fff5e8'),
    lamp('预演轮廓光', lightAt(l.azimuth + 178, 25), l.rim, '#e8f8ff'),
  ]
  const environment: EvaluatedScene['environment'] = {
    sky: { kind: 'color', color: '#cbd0d1' },
    ambient: { color: '#e4eefb', intensity: l.fill },
    fog: null,
  }
  return { objects, cameraID: cam.id, environment }
}

export type Layout = {
  objects: SceneObject[]
  cameraID: string
  environment: EvaluatedScene['environment']
  render?: EvaluatedScene['render']
  realtime?: boolean
  markers?: Marker[]
  environmentKeys?: AnimationPatch
}
export function nativeLayout({ frame, cam, frameNumber }: SourceFrame): Layout {
  const objects = frame.objects.map((o) => {
    if (!o.bone_links) return o
    const active = atFrame(o.bone_links, frameNumber)
    return { ...o, bone_links: active && active.mode !== 'free' ? [{ ...active, frame: 0 }] : undefined }
  })
  return { objects, cameraID: cam.id, environment: frame.environment, render: frame.render }
}

// Only write a new scene. A copied frame is frozen. An explicitly authored
// sequence keeps its channels, with fresh object and shot identities.
export function placement(d: SceneDocument, name: string, layout: Layout) {
  if (
    d.revision !== '1' ||
    d.scene.timeline.markers.length ||
    d.scene.objects.some((o) => o.primitive?.builtin !== 'ground@1')
  )
    throw Error('新场景已被改动，停止写入')
  const defaultFloor = d.scene.objects.find((o) => o.primitive?.builtin === 'ground@1')
  const ids = new Map(layout.objects.map((o) => [o.id, newObjectID()]))
  const operations: SceneOperation[] = []
  const expected: Record<string, string | null> = {
    objects: d.unit_revs.objects,
    timeline: d.unit_revs.timeline,
    environment: d.unit_revs.environment,
  }
  const objects = layout.objects.map((o, i) => {
    const base = structuredClone(o)
    for (const p of trackRefs(base)) p.object_id = ids.get(p.object_id) ?? p.object_id
    if (!layout.markers) delete base.animation
    const focus = base.camera?.focus_object_id
    // Remap the focus target along with the parent. A deleted soft target
    // falls back to the camera's stored distance, as in the original frame.
    if (base.bone_links)
      base.bone_links = base.bone_links.map((k) =>
        k.actor_id ? { ...k, actor_id: ids.get(k.actor_id)! } : k,
      )
    if (focus) base.camera = { ...base.camera, focus_object_id: ids.get(focus) ?? '' }
    return {
      ...base,
      order: layout.render ? o.order : i + 1,
      id: ids.get(o.id)!,
      parent_id: o.parent_id ? (ids.get(o.parent_id) ?? null) : null,
    }
  })
  if (layout.render && defaultFloor) {
    // A native frame is a complete snapshot, including the absence of a
    // floor. Replace only the newly allocated document's initial objects.
    for (const k of ['object:' + defaultFloor.id, 'object:' + defaultFloor.id + ':content']) {
      expected[k] = d.unit_revs[k]
    }
    operations.push({ op: 'replace_objects', add_objects: objects, remove_object_ids: [defaultFloor.id] })
  } else {
    operations.push({ op: 'add_objects', objects })
  }
  const marker = {
    id: newMarkerID(),
    camera_object_id: ids.get(layout.cameraID)!,
    name: label(name),
    frame: 0,
  }
  const markers = layout.markers?.map((m) => ({
    ...m,
    id: newMarkerID(),
    camera_object_id: ids.get(m.camera_object_id)!,
    ...(m.cast_refs?.length && {
      cast_refs: m.cast_refs.map((ref) => ({ ...ref, actor_id: ids.get(ref.actor_id)! })),
    }),
  })) ?? [marker]
  operations.push(
    { op: 'set_timeline', timeline: { ...d.scene.timeline, markers } },
    {
      op: 'set_environment',
      environment: layout.environment,
      ...(layout.environmentKeys && { animation: layout.environmentKeys }),
    },
  )

  if (layout.realtime && !layout.render) {
    expected.render = d.unit_revs.render
    operations.push({ op: 'set_render', render: { engine: 'realtime_gi' } })
  }
  if (layout.render) {
    expected.render = d.unit_revs.render
    operations.push({ op: 'set_render', render: layout.render })
  }
  return { operations, expected }
}
