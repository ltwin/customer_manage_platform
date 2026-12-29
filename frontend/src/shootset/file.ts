import { readPlan, writePlan, newShot, type Plan, type Shot } from '../shootdemo/data.ts'
import { emptyBoard } from '../shootdemo/board.ts'
import { makePlan } from '../shootexpo/data.ts'
import { visibleSelection } from './materials.ts'
import { lensLabel } from './optics.ts'
import { chosen, type SetDraft, type Row } from './group.ts'

export function filed(g: SetDraft) {
  return (
    !!g.plan &&
    (!g.filedOrder || g.filedOrder.join('/') === g.rows.map((r) => r.id).join('/')) &&
    g.rows.every((r) => {
      const old = g.filed?.[r.id]
      return !!old && old.source === r.chosen && old.revision === r.revision && old.borrow === r.borrow
    })
  )
}
function direction(r: Row) {
  const settings = [lensLabel(r), r.camera].filter(Boolean).join(' · ')
  return {
    name: r.title,
    method: r.method === '实拍' ? '纯实拍' : r.method,
    cue: r.beat,
    framing: [r.framing, r.aspect].join(' · '),
    settings: settings ? '建议 · ' + settings : '现场待测',
    light: r.light ? '建议 · ' + r.light : '待试灯',
    practical: r.practical ?? '',
    composite: r.post ?? '',
    need:
      r.method === 'CG 半合成'
        ? '补拍锁定机位空景与遮挡参照'
        : r.method === 'CG 全合成'
          ? '人物底片、轮廓和接地阴影参照'
          : '',
    reshoot: r.borrow ?? '',
  }
}
export async function fileGroup(
  canvas: string,
  g: SetDraft,
  save: (g: SetDraft) => void,
  groupOrder?: string[],
) {
  const live = await visibleSelection(canvas, g)
  let node = g.plan ? live.nodes.find((n) => n.data.document_id === g.plan) : undefined
  if (g.plan && !node) throw Error('原策划已移除，请检查画布。')
  if (node && filed(g) && !groupOrder) return node
  if (!node) {
    node = (await makePlan(live)).node
    g = { ...g, plan: node.data.document_id! }
    save(g)
  }
  const doc = await readPlan(node.data.document_id!)
  const map = { ...g.filed }
  const board = doc.plan.board ?? emptyBoard()
  const refs = board.refs.slice()
  const shots: Shot[] = doc.plan.shots.slice()
  const delivery: string[] = []
  for (const row of g.rows) {
    const pic = chosen(row)
    if (!pic) throw Error('请先逐镜选好一张')
    const old = map[row.id]
    const item = old ? shots.find((s) => s.id === old.id) : undefined
    if (old && !item) throw Error('已收录的镜头已从策划中移除，请核对后再改。')
    const s = item ?? newShot(row.title)
    delivery.push(s.id)
    if (old && old.source === pic.source && old.revision === row.revision && old.borrow === row.borrow)
      continue
    if (old && (s.still !== old.source || s.protected))
      throw Error('原分镜图已被替换或保护，保留策划里的修改。')
    const ref = old?.ref ?? crypto.randomUUID()
    const reference = {
      id: ref,
      label: '构图',
      source: pic.source,
      note: [pic.label, pic.origin, pic.note, row.borrow].filter(Boolean).join(' · '),
    }
    const at = refs.findIndex((t) => t.id === ref)
    if (at < 0) refs.push(reference)
    else refs[at] = reference
    const shot = {
      ...s,
      ...(!old || row.revision !== old.revision ? direction(row) : {}),
      still: pic.source,
      reference: ref,
    }
    if (!item) shots.push(shot)
    else shots[shots.indexOf(item)] = shot
    map[row.id] = { id: s.id, ref, source: pic.source, revision: row.revision, borrow: row.borrow }
  }
  const order = [...doc.plan.order, ...delivery.filter((id) => !doc.plan.order.includes(id))]
  if (groupOrder) {
    const sorted = groupOrder.flatMap((id) => (map[id] && order.includes(map[id].id) ? [map[id].id] : []))
    delivery.splice(0, delivery.length, ...sorted)
  }
  const extras = order.filter((id) => !delivery.includes(id))
  const plan: Plan = {
    ...doc.plan,
    character: doc.plan.character || g.subject,
    shots,
    order,
    board: { ...board, refs },
    orders: { ...doc.plan.orders, delivery: [...delivery, ...extras], field: order },
  }
  await writePlan(doc, plan)
  save({ ...g, filed: map, filedOrder: g.rows.map((r) => r.id) })
  return node
}
