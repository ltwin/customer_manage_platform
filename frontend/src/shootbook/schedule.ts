import type { Plan, Shot, OrderKey } from '../shootdemo/data.ts'
import type { ShotFacts } from '../shootdemo/facts.ts'
import { moveItem, statusOf } from '../shootplan/plan.ts'

export const num = (i: number) => String(i + 1).padStart(2, '0')
export const minute = (s: Shot) => {
  if (s.duration && Number.isInteger(s.duration) && s.duration > 0) return s.duration
  const range = s.time
    ?.trim()
    .match(/^(?:第\s*)?(\d+)\s*(?:分(?:钟)?)?\s*[–—\-~～至到]\s*(\d+)\s*分(?:钟)?$/)
  if (range && +range[2] > +range[1]) return +range[2] - +range[1]
  const length = s.time?.trim().match(/^(\d+)\s*分钟$/)
  return length && +length[1] > 0 ? +length[1] : undefined
}
export function windowMinutes(plan: Plan) {
  const mins = plan.board?.minutes?.trim()
  if (mins) return Number(mins) > 0 ? Number(mins) : undefined
  const m = plan.limits.match(
    /(?:整组|总计|共计|合计|限时|总时长|拍摄时间|可用时间|全程|只有)\s*(?:为|约|共|[:：])?\s*(\d+)\s*分钟/,
  )
  return m && +m[1] > 0 ? +m[1] : undefined
}
export function horizontal(f?: ShotFacts) {
  if (!f?.people.length) return
  const mean = (i: number) => f.people.reduce((n, p) => n + p.at[i], 0) / f.people.length
  return Math.round(100 * Math.hypot(f.camera[0] - mean(0), f.camera[2] - mean(2))) / 100
}
export function sequence(p: Plan, k: OrderKey) {
  const byId = new Map(p.shots.map((s) => [s.id, s]))
  const order = k === 'field' ? p.order : (p.orders?.[k] ?? [])
  return Array.from(new Set([...order, ...byId.keys()])).flatMap((id) => byId.get(id) ?? [])
}
export function arrange(p: Plan, k: OrderKey, from: number, to: number): Plan {
  const shots = sequence(p, k)
  if (from === to || to < 0 || to >= shots.length || !shots[from]) return p
  const ids = moveItem(shots, from, to).map((s) => s.id)
  return { ...p, order: k === 'field' ? ids : p.order, orders: { ...p.orders, [k]: ids } }
}
export function removeShot(p: Plan, id: string): Plan {
  const keep = (s: Shot) => s.id !== id
  const ids = (k: OrderKey) =>
    sequence(p, k)
      .filter(keep)
      .map((s) => s.id)
  return {
    ...p,
    shots: p.shots.filter(keep),
    order: ids('field'),
    orders: { field: ids('field'), delivery: ids('delivery'), story: ids('story') },
  }
}
export function timing(p: Plan) {
  const total = p.shots.reduce((n, s) => n + (minute(s) ?? 0), 0)
  const pending = p.shots.filter((s) => !minute(s)).length
  const limit = windowMinutes(p)
  const must = p.shots.filter((s) => s.priority === 'must')
  const left = must.filter((s) => statusOf(s) !== 'done')
  const maxLights = Math.max(0, ...p.shots.map((s) => s.facts?.lamps.length ?? 0))
  const remaining = limit != null && !pending ? limit - total : undefined
  return { total, pending, limit, remaining, must, left, maxLights }
}
export function changeover(a: Shot, b: Shot) {
  const changes = []
  if (a.place && b.place && a.place !== b.place) changes.push('换景')
  if (a.outfit && b.outfit && a.outfit !== b.outfit) changes.push('换装')
  const lights = (s: Shot) =>
    s.facts?.lamps
      .map((l) => JSON.stringify([l.kind, l.at, l.size]))
      .sort()
      .join('/')
  if (a.facts && b.facts && lights(a) !== lights(b)) changes.push('调整灯位')
  return changes.join(' · ')
}
