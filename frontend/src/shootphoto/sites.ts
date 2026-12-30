import { trackRefs } from '../creative-scene/rig/tracking.ts'
import { meterStudio } from '../shootbinding/version.ts'
import { starterFlash } from '../creative-scene/fixtures/flash.ts'
import { Vector3 } from 'three'
import type {
  SceneObject,
  SceneOperation,
  SceneEnvironment,
  EvaluatedScene,
  Scene,
} from '../creative-scene/api.ts'
import { newObjectID } from '../creative-scene/ids.ts'
import { subtree } from '../creative-scene/state/apply.ts'
import { worldOf } from '../creative-scene/state/world.ts'
import { grounds, studioFloor } from './grounds.ts'
import { studioSizes } from './sets.mjs'
import { addFixture, aimed, position, targetOf } from './spatial.ts'
import type { Draft, Base } from './scene.ts'
import type { SetChange } from './session.ts'

export const sites = [
  ['studio_small', '小型无影棚', '静物与半身'],
  ['studio_medium', '中型无影棚', '单人全身'],
  ['studio_large', '大型无影棚', '多人和大动态'],
  ['hall', '展馆长廊', '纵深柱列'],
  ['glass', '玻璃幕墙', '转角窗格'],
  ['booth', '漫展展位', '展位通道'],
] as const
export type SiteID = (typeof sites)[number][0]
export type SiteChoice = {
  kind: 'site'
  id: SiteID
  anchor: 'origin' | 'actor' | 'same'
  replace?: string
  environment: boolean
  lights: boolean
}
export const dimensions = (id: string, hint: string) =>
  studioSizes[id]?.join(' × ') ? studioSizes[id].join(' × ') + ' m' : hint
export const isGroup = (o: SceneObject) => o.kind === 'group' && !o.parent_id
export function groupAt(objects: readonly SceneObject[], id: string) {
  let item = objects.find((o) => o.id === id)
  for (let i = 0; item?.parent_id && i < objects.length; i++) {
    const parent: string = item.parent_id
    item = objects.find((o) => o.id === parent)
  }
  return item && isGroup(item) ? item : undefined
}
export const siteName = (id: string) => sites.find((x) => x[0] === id)?.[1] ?? '自建场地'
export function groupedSite(
  id: string,
  at = new Vector3(),
  order = 0,
  rotation = [0, 0, 0, 1],
): SceneObject[] {
  if (id === 'empty') return []
  const root: SceneObject = {
    kind: 'group',
    id: newObjectID(),
    name: '场地 · ' + siteName(id),
    parent_id: null,
    visible: true,
    locked: false,
    order,
    transform: { position: at.toArray(), rotation, scale: [1, 1, 1] },
  }
  return [root, ...grounds(id).map((o, i) => ({ ...o, parent_id: root.id, order: i }))]
}

export function removableSet(objects: readonly SceneObject[], root: string, remove?: Scene) {
  if (!objects.some((o) => isGroup(o) && o.id === root)) return '原组合已发生变化，请重新选择。'
  const cut = subtree(objects, [root])
  for (const node of objects) {
    if (!cut.has(node.id)) {
      if (trackRefs(node).some((point) => cut.has(point.object_id)))
        return '仍有物件在跟踪组内目标，请先检查物体约束。'
      if (node.camera?.focus_object_id && cut.has(node.camera.focus_object_id))
        return '摄影机正在对焦组内物件，请先解除对焦。'
      if (node.bone_links?.some((k) => k.actor_id && cut.has(k.actor_id)))
        return '场地与外部物件有绑定，请先检查层级。'
      continue
    }
    if (node.locked || node.animation || node.bone_links?.length)
      return '组内含已锁定、已绑定或有动画的物件，请先在通用模式检查。'
    if (!remove && (node.light || node.camera || node.model || node.kind === 'volume'))
      return '组内含其他模型、灯具或机位，请先在通用模式拆出后再换景。'
    if (
      remove?.timeline.markers.some(
        (m) => m.camera_object_id === node.id || m.cast_refs?.some((c) => c.actor_id === node.id),
      )
    )
      return '有分镜正在使用组内的机位或人物，请先解除关联。'
  }
  return ''
}
export function venueEnvironment(studio: boolean): SceneEnvironment {
  return studio
    ? { sky: { kind: 'color', color: '#000000' }, ambient: { color: '#ffffff', intensity: 0 }, fog: null }
    : { sky: { kind: 'color', color: '#a1b6d2' }, ambient: { color: '#e6f1ff', intensity: 0.38 }, fog: null }
}
export function placeSite(
  b: Base,
  d: Draft,
  s: EvaluatedScene,
  choice: SiteChoice,
  actor?: string,
  point?: Vector3,
): SetChange & { id: string } {
  const ops: SceneOperation[] = []
  const old = choice.replace && s.objects.find((o) => o.id === choice.replace)
  if (choice.replace) {
    const error = removableSet(b.doc.scene.objects, choice.replace)
    if (error) throw Error(error)
  }
  const actorID = actor && s.objects.some((o) => o.id === actor) ? actor : undefined
  const at =
    point?.clone() ??
    (choice.anchor === 'same' && old
      ? new Vector3().fromArray(old.transform.position)
      : choice.anchor === 'actor' && actorID
        ? position(worldOf(s.objects)(actorID))
        : new Vector3())
  if (choice.anchor !== 'same' || point) at.y = 0
  const firstOrder = Math.max(-1, ...s.objects.map((o) => o.order)) + 1
  const objects = groupedSite(
    choice.id,
    at,
    firstOrder,
    old && choice.anchor === 'same' ? old.transform.rotation : undefined,
  )
  const id = objects[0].id
  if (!s.objects.some((o) => o.primitive?.builtin === 'ground@1'))
    objects.push({ ...studioFloor(), order: firstOrder + 1 })
  if (choice.lights) {
    const head = actorID ? targetOf(b, d, 'head') : at.clone().add(new Vector3(0, 1.5, 0))
    for (const [i, type] of (['soft', 'strip'] as const).entries()) {
      const lamp = addFixture(
        b,
        d,
        type,
        undefined,
        meterStudio ? starterFlash(i === 1) : undefined,
      ).draft.lamps.at(-1)!
      if (meterStudio) lamp.name = i ? '轮廓光' : '主灯'
      lamp.order = firstOrder + 2 + i
      lamp.transform.position = at
        .clone()
        .add(i ? new Vector3(1.46, 1.82, -1.2) : new Vector3(-1.44, 2.06, 1.12))
        .toArray()
      objects.push(aimed(lamp, head))
    }
  }
  // The scene protocol permits one object-list mutation per transaction.
  ops.push(
    choice.replace
      ? {
          op: 'replace_objects',
          remove_object_ids: [...subtree(b.doc.scene.objects, [choice.replace])],
          add_objects: objects,
        }
      : { op: 'add_objects', objects },
  )
  if (choice.environment) {
    if (Object.keys(b.doc.scene.animation ?? {}).some((k) => k.startsWith('environment.')))
      throw Error('世界环境有动画，请取消推荐环境后再放置。')
    ops.push({ op: 'set_environment', environment: venueEnvironment(!!studioSizes[choice.id]) })
  }
  return { ops, id, label: (old ? '替换为' : '搭建') + siteName(choice.id), tab: 'prop' }
}
