import type { OrderKey, Plan, Shot, ShotPriority, ShotStatus } from '../shootdemo/data.ts'
import { atMarker, type Board } from '../shootdemo/data.ts'
import type { Sources } from './sources.ts'
import { sourceKey } from './sources.ts'

export const orderLabels: Record<OrderKey, string> = {
  story: '叙事',
  delivery: '交付',
  field: '现场',
}
export const orderHints: Record<OrderKey, string> = {
  story: '按故事的起承转合排，先立住世界，再给情绪落点。',
  delivery: '按交片与后期难度排，先拍最难补的画面。',
  field: '按当天实际拍摄顺序排，拖动调整；相邻两镜的换灯、换景会提示成本。',
}

export const priorityOf = (s: Shot): ShotPriority =>
  s.priority ?? (s.adopted || s.still ? 'must' : 'plus')
export const statusOf = (s: Shot): ShotStatus =>
  s.status ?? (s.done ? 'done' : s.extra ? 'redo' : 'todo')
export const durationOf = (s: Shot): number =>
  typeof s.duration === 'number' && Number.isFinite(s.duration) && s.duration > 0 ? s.duration : 10

/** Patches that keep V16's done/extra flags in sync with V17's status. */
export function statusPatch(status: ShotStatus): Partial<Shot> {
  return { status, done: status === 'done', extra: status === 'redo' }
}

export function ordersOf(plan: Plan): Record<OrderKey, string[]> {
  const ids = plan.shots.map((s) => s.id)
  const known = new Set(ids)
  const clean = (list?: string[]) => {
    const out = (list ?? []).filter((id) => known.has(id))
    const seen = new Set(out)
    return [...out, ...ids.filter((id) => !seen.has(id))]
  }
  const fieldSource = plan.order.length ? plan.order : plan.orders?.field
  return {
    story: clean(plan.orders?.story),
    delivery: clean(plan.orders?.delivery),
    field: clean(fieldSource),
  }
}

export function orderedShots(plan: Plan, key: OrderKey): Shot[] {
  const byId = new Map(plan.shots.map((s) => [s.id, s]))
  return ordersOf(plan)[key].flatMap((id) => {
    const shot = byId.get(id)
    return shot ? [shot] : []
  })
}

export function withOrder(plan: Plan, key: OrderKey, ids: string[]): Partial<Plan> {
  const orders = { ...ordersOf(plan), [key]: ids }
  return key === 'field' ? { order: ids, orders } : { orders }
}

export function moveItem<T>(items: T[], from: number, to: number): T[] {
  const next = [...items]
  const [item] = next.splice(from, 1)
  next.splice(to, 0, item)
  return next
}

export type Risk = { id: string; text: string; tone: 'warn' | 'danger'; shot?: string }

function factsOf(shot: Shot, sources: Sources) {
  return shot.facts ?? atMarker(sources[sourceKey(shot)], shot.marker)?.facts
}

function distanceOf(shot: Shot, sources: Sources) {
  const f = factsOf(shot, sources)
  if (!f || !f.people.length) return
  let min = Infinity
  for (const p of f.people) {
    const d = Math.hypot(f.camera[0] - p.at[0], f.camera[1] - p.at[1], f.camera[2] - p.at[2])
    if (d < min) min = d
  }
  return { distance: min, mm: f.mm, aspect: f.aspect, props: f.props, lamps: f.lamps }
}

export function summaryOf(plan: Plan, sources: Sources, board: Board) {
  const shots = plan.shots
  const totalMinutes = shots.reduce((sum, s) => sum + durationOf(s), 0)
  const must = shots.filter((s) => priorityOf(s) === 'must')
  const mustDone = must.filter((s) => statusOf(s) === 'done').length
  const gear = new Set<string>()
  for (const s of shots) {
    const d = distanceOf(s, sources)
    if (!d) continue
    for (const p of d.props) gear.add(p)
    for (const l of d.lamps) gear.add(l.name || '灯')
  }
  const risks = risksOf(plan, sources, board)
  const available = Number(board.minutes)
  return {
    count: shots.length,
    totalMinutes,
    available: Number.isFinite(available) && available > 0 ? available : 0,
    mustTotal: must.length,
    mustDone,
    gear: Array.from(gear),
    risks,
  }
}

export function risksOf(plan: Plan, sources: Sources, board: Board): Risk[] {
  const risks: Risk[] = []
  const field = orderedShots(plan, 'field')
  for (const s of field) {
    if (!s.cue.trim()) risks.push({ id: s.id + ':cue', tone: 'warn', shot: s.id, text: `「${s.name}」还没写口令` })
    if (!s.marker && !s.still && !s.reference && !s.guide)
      risks.push({ id: s.id + ':picture', tone: 'warn', shot: s.id, text: `「${s.name}」还没有画面或参考` })
    const d = distanceOf(s, sources)
    if (!s.light.trim() && !d?.lamps.length)
      risks.push({ id: s.id + ':light', tone: 'warn', shot: s.id, text: `「${s.name}」还没写用光` })
    if (d && d.distance < 1.2)
      risks.push({
        id: s.id + ':distance',
        tone: 'danger',
        shot: s.id,
        text: `「${s.name}」退距 ${d.distance.toFixed(1)} m，容易裁切或透视变形`,
      })
    else if (d && d.mm >= 85 && d.distance > 6)
      risks.push({
        id: s.id + ':distance',
        tone: 'warn',
        shot: s.id,
        text: `「${s.name}」${d.mm} mm 距人物 ${d.distance.toFixed(1)} m，注意遮挡与沟通`,
      })
    if (s.performer?.trim())
      risks.push({
        id: s.id + ':performer',
        tone: 'danger',
        shot: s.id,
        text: `「${s.name}」出镜者反馈：${s.performer.trim()}`,
      })
    if (d?.props.length && !s.practical)
      risks.push({
        id: s.id + ':props',
        tone: 'warn',
        shot: s.id,
        text: `「${s.name}」有道具 ${d.props.join('、')}，现场实物待确认`,
      })
  }
  const total = plan.shots.reduce((sum, s) => sum + durationOf(s), 0)
  const available = Number(board.minutes)
  if (Number.isFinite(available) && available > 0 && total > available)
    risks.push({
      id: 'time',
      tone: 'danger',
      text: `总时长 ${total} 分钟，超出可用 ${available} 分钟`,
    })
  for (let i = 1; i < field.length; i++) {
    const a = field[i - 1],
      b = field[i]
    const da = distanceOf(a, sources),
      db = distanceOf(b, sources)
    if (da && db && Math.abs(da.mm - db.mm) <= 5 && da.aspect === db.aspect)
      risks.push({
        id: a.id + ':' + b.id + ':repeat',
        tone: 'warn',
        text: `「${a.name}」与「${b.name}」焦段 ${db.mm} mm、画幅 ${db.aspect} 相同，考虑拉开景别`,
      })
  }
  return risks
}

export type FieldCost = { kind: 'light' | 'place' | 'outfit'; text: string }

/** Cost hint shown between two adjacent shots in the field order. */
export function costBetween(a: Shot | undefined, b: Shot | undefined, board: Board): FieldCost[] {
  if (!a || !b) return []
  const costs: FieldCost[] = []
  const lightOf = (s: Shot) => s.light.trim()
  const placeOf = (s: Shot) => (s.place ?? board.location ?? '').trim()
  const outfitOf = (s: Shot) => (s.outfit ?? '').trim()
  if (lightOf(a) && lightOf(b) && lightOf(a) !== lightOf(b))
    costs.push({ kind: 'light', text: '换灯位' })
  if (placeOf(a) !== placeOf(b)) costs.push({ kind: 'place', text: '换景' })
  if (outfitOf(a) && outfitOf(b) && outfitOf(a) !== outfitOf(b))
    costs.push({ kind: 'outfit', text: '换装' })
  return costs
}

/** Where a shot's picture comes from, in plain words. */
export function pictureSourceOf(shot: Shot): 'still' | 'lit' | 'clay' | 'marker' | 'reference' | 'guide' | 'none' {
  if (shot.still) return 'still'
  if (shot.lit) return 'lit'
  if (shot.clay) return 'clay'
  if (shot.marker) return 'marker'
  if (shot.reference) return 'reference'
  if (shot.guide) return 'guide'
  return 'none'
}

export function formatMinutes(minutes: number) {
  if (minutes < 60) return `${minutes} 分钟`
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return m ? `${h} 小时 ${m} 分` : `${h} 小时`
}

/** Clock time for a shot's start when the field order has a start time. */
export function startTimeAt(board: Board, offset: number) {
  if (!board.start) return ''
  const [h, m] = board.start.split(':').map(Number)
  if (!Number.isFinite(h) || !Number.isFinite(m)) return ''
  const total = h * 60 + m + offset
  const hh = Math.floor(total / 60) % 24
  const mm = total % 60
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`
}
