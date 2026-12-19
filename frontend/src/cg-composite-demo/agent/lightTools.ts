import { assignGroup, lightChannels, lampWeight } from '../composition/lightGroups.ts'
import { appliesToImage, entryFor, isLit, castsFor } from '../composition/document.ts'
import { editMask, setLamp } from '../composition/subject/tools.ts'
import type { CompositionTools } from '../composition/useComposition.ts'
import type { EditorHost } from './host.ts'
import { keys, number, string, point, choice, bool, type Args } from './args.ts'

export function lightTools(c: CompositionTools, host: EditorHost) {
  const alias = (id: string) => host.id('o', id)
  const groups = c.doc.groups ?? []
  const groupId = (id: string) => host.id('g', id)
  const group = (key: unknown) => groups.find((g) => groupId(g.id) === key)
  const light = (key: unknown) => {
    const l = c.emitters.find((l) => alias(l.id) === key)
    if (!l) throw Error('请选择当前启用的场景灯')
    return l
  }
  function subject(key: unknown, write = true) {
    const o = c.objects.find((o) => alias(o.id) === key && appliesToImage(o))
    if (!o || (write && c.locked(o.id))) throw Error('目标物件不存在或已锁定')
    return o
  }
  function channel(key: unknown) {
    const g = group(key)
    if (!g) return { id: light(key).id, lights: [light(key).id] }
    const ch = lightChannels(c.doc, c.emitters, 'group').find((s) => s.id === g.id)
    if (!ch) throw Error('灯组没有可用光源')
    return ch
  }
  function editGroup(a: Args) {
    const action = choice(a, 'action', ['create', 'assign', 'remove', 'update', 'dissolve'])
    const target = group(a.target)
    if (!['create', 'remove'].includes(action) && !target) throw Error('找不到要调整的灯组')
    const id = target?.id ?? 'group-' + crypto.randomUUID()
    let next = groups
    if (action === 'update' || action === 'dissolve') {
      if (action === 'update') keys(a, 'action', 'target', 'name', 'gain')
      else keys(a, 'action', 'target')
      if (target!.lights.some((l) => c.locked(l))) throw Error('组内灯具已锁定')
      if (action === 'update' && a.name === undefined && a.gain === undefined)
        throw Error('请指定灯组名称或增益')
      const name = a.name === undefined ? target!.name : string(a, 'name', 40)
      if (groups.some((g) => g.id !== id && g.name === name)) throw Error('灯组重名')
      const gain = a.gain === undefined ? target!.gain : number(a, 'gain', 0, 4)
      next =
        action === 'dissolve'
          ? groups.filter((g) => g.id !== id)
          : groups.map((g) => (g.id === id ? { ...g, name, gain } : g))
    } else {
      if (action === 'create') keys(a, 'action', 'lights', 'name')
      else if (action === 'remove') keys(a, 'action', 'lights')
      else keys(a, 'action', 'lights', 'target')
      if (!Array.isArray(a.lights) || !a.lights.length || a.lights.length > c.emitters.length)
        throw Error('请指定灯具列表')
      const ids = a.lights.map((key) => light(key).id)
      if (ids.some((l) => c.locked(l))) throw Error('选中灯具已锁定')
      next = assignGroup(
        groups,
        ids,
        action === 'remove' ? '' : id,
        action === 'create' ? string(a, 'name', 40) : undefined,
      )
    }
    c.modify({ groups: next }, '助手 · 编辑灯组')
    return { updated: true, group: next.some((g) => g.id === id) ? groupId(id) : undefined }
  }
  function link(a: Args) {
    keys(a, 'subject', 'light', 'lit', 'cast', 'weight')
    const o = subject(a.subject)
    const ids = channel(a.light).lights
    const lit = a.lit === undefined ? undefined : bool(a, 'lit'),
      cast = a.cast === undefined ? undefined : bool(a, 'cast'),
      weight = a.weight === undefined ? undefined : number(a, 'weight', 0, 4)
    if (lit === undefined && cast === undefined && weight === undefined) throw Error('缺少灯光关联设置')
    const before = entryFor(c.doc, o.id)
    const next = ids.reduce((e, l) => setLamp(e, l, { lit, cast, weight }), before)
    c.patch([o.id], () => next, '助手 · 灯光关联')
    c.choose([o.id])
    c.show()
    return { subject: a.subject, updated: true, lamps: ids.map(alias), castingEnabled: next.flags.cast }
  }
  function paint(a: Args) {
    keys(a, 'subject', 'light', 'action', 'points', 'radius', 'softness', 'opacity')
    const o = subject(a.subject)
    if (!c.doc.entries[o.id]?.image) throw Error('请选择图像元素')
    const l = a.light === undefined ? undefined : light(a.light).id
    const action = choice(a, 'action', ['protect', 'restore', 'clear'])
    if (action !== 'clear' && (!Array.isArray(a.points) || a.points.length < 1 || a.points.length > 128))
      throw Error('请传入 1 至 128 个主体位置')
    const mark =
      action === 'clear'
        ? undefined
        : {
            erase: action === 'restore',
            points: (a.points as unknown[]).map(point),
            radius: number(a, 'radius', 0.001, 0.5),
            softness: a.softness === undefined ? 0.6 : number(a, 'softness', 0, 1),
            opacity: a.opacity === undefined ? 1 : number(a, 'opacity', 0.01, 1),
          }
    c.patch([o.id], (e) => editMask(e, l, mark), '助手 · 局部补光保护')
    c.choose([o.id])
    c.show()
    return { subject: a.subject, updated: true, mask: a.light ?? 'all' }
  }
  function inspect(a: Args) {
    keys(a, 'target', 'isolated')
    c.inspectLight(
      a.target === undefined ? undefined : channel(a.target).id,
      a.isolated !== undefined && bool(a, 'isolated'),
    )
    return { updated: true, solo: a.target ?? 'all' }
  }
  function links(id: string) {
    const e = entryFor(c.doc, id)
    return c.emitters.map((l) => ({
      lamp: alias(l.id),
      lit: isLit(e, l.id),
      cast: castsFor(e, l.id),
      weight: lampWeight(e, l.id),
      protected: !!e.subject?.lampMasks?.[l.id]?.length,
    }))
  }
  function describe() {
    const channelAlias = (key: string) => (groups.some((g) => g.id === key) ? groupId(key) : alias(key))
    return {
      lightingGroups: groups.map((g) => ({
        id: groupId(g.id),
        name: g.name,
        lights: g.lights.map(alias),
        gain: g.gain,
      })),
      preview: { solo: c.solo && channelAlias(c.solo.id), isolated: c.mode === 'lights' },
      previousPasses: c.link?.previous
        ?.filter((p) => p.key.startsWith('illumination:'))
        .map((p) => ({
          layer: host.id('i', p.id),
          subject: p.objectId && alias(p.objectId),
          channel: p.channelId ? channelAlias(p.channelId) : 'combined',
          edited: p.edited,
          locked: p.locked,
        })),
    }
  }
  return { link, paint, inspect, editGroup, links, describe, subject, channel, group }
}
