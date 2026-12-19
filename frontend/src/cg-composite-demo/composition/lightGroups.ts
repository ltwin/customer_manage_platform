import type { Composition, Entry, Split } from './document.ts'
import type { Emitter } from './light.ts'

export type LightGroup = { id: string; name: string; lights: string[]; gain: number }
export type LightChannel = { id: string; name: string; lights: string[]; grouped: boolean }
export type LightTarget = { channelId: string; objectId?: string }

// Exclusive membership keeps a grouped export additive. A group references
// lamps in document space; it never reparents or duplicates them.
export function assignGroup(
  groups: LightGroup[] = [],
  ids: string[],
  target: string,
  newName?: string,
): LightGroup[] {
  const name = newName?.trim()
  if (newName !== undefined && (!name || name.length > 40 || groups.some((g) => g.name === name)))
    throw Error('灯组名称须为 1 到 40 个字符，且不能重复')
  if (!ids.length) throw Error('请先选择灯光')
  const selected = new Set(ids)
  const all = name ? [...groups, { id: target, name, lights: [], gain: 1 }] : groups
  if (target && !all.some((g) => g.id === target)) throw Error('找不到灯组')
  return all
    .map((g) => ({
      ...g,
      lights:
        g.id === target ? [...new Set([...g.lights, ...ids])] : g.lights.filter((id) => !selected.has(id)),
    }))
    .filter((g) => g.lights.length)
}
export function effectiveLights(doc: Composition, lights: Emitter[]) {
  if (!doc.groups?.length) return lights
  const gains = new Map(doc.groups.flatMap((g) => g.lights.map((id) => [id, g.gain] as const)))
  return lights.map((l) => ({
    ...l,
    spec: { ...l.spec, intensity: l.spec.intensity * (gains.get(l.id) ?? 1) },
  }))
}
export function lightChannels(
  doc: Composition,
  lights: Pick<Emitter, 'id' | 'name'>[],
  split: Split,
): LightChannel[] {
  const result: LightChannel[] = []
  const seen = new Set<string>()
  const byId = new Set(lights.map((l) => l.id))
  for (const l of lights) {
    const g = split === 'group' && doc.groups?.find((g) => g.lights.includes(l.id))
    if (g) {
      if (!seen.has(g.id))
        result.push({ id: g.id, name: g.name, lights: g.lights.filter((id) => byId.has(id)), grouped: true })
      seen.add(g.id)
    } else result.push({ id: l.id, name: l.name, lights: [l.id], grouped: false })
  }
  return result
}
export function lampWeight(entry: Entry, id: string) {
  return (entry.image ? entry.subject?.weights : entry.geometryWeights)?.[id] ?? 1
}
