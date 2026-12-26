// Six independent briefs for the browser regression. These are test inputs,
// not application presets or paths available to the agent.
import { directWithGrips } from './scene-grip.mjs'
import assert from 'node:assert/strict'
const actor = (name, pose, at = [0, 0, 0], extra = {}) => ({
  name,
  model: 'female',
  pose_id: 'pose_cosplay_' + pose + '@1',
  at,
  ...extra,
})
const camera = (mm, at, to, aspect = '4:5') => ({ mm, at, to, aspect })
const soft = (at, ambient, power, side = '#ffe4cb', width = 0.6) => ({
  sky: '#273340',
  ambient,
  ev: 0,
  lamps: [{ name: '柔光', at, to: [0, 1.32, 0], tint: side, width, height: width, power }],
})
const steps = [0, 1, 2].map((i) => ({
  name: '石阶 ' + i,
  at: [0, 0, -1.25 - i * 0.38],
  size: [3.5, 0.16 * (i + 1), 0.38],
}))
export const briefs = [
  {
    name: '迎锋',
    place: 'hall',
    actors: [
      actor('近卫阿米娅', 'guard', [0, 0, 0], { prop: { kind: '中世纪双手剑', hand: 'right', two: true } }),
    ],
    camera: camera(39, [-0.78, 0.6, 3.45], [0, 0.97, 0]),
    light: soft([-1.2, 1.7, 1.4], 0.4, 60),
  },
  {
    name: '一起笑',
    place: 'glass',
    actors: [
      actor('遥', 'laugh', [-0.31, 0, 0], { yaw: 21 }),
      actor('林', 'starlight', [0.34, 0, 0.05], { yaw: -18, mirror: true }),
    ],
    limits: { retreat_m: 2, props: 'none' },
    camera: camera(31, [0, 1.48, 1.87], [0, 1.32, 0], '3:2'),
    light: soft([0.96, 1.82, 1.16], 1.7, 28),
  },
  {
    name: '雨后',
    place: 'custom',
    actors: [actor('游子', 'after_rain')],
    blocks: steps,
    limits: { props: 'none', lights: 0 },
    camera: camera(49, [1.1, 1.35, 3.3], [-0.16, 1.04, 0]),
    light: { sky: '#92a2ac', ambient: 2.2, ev: 0, lamps: [] },
  },
  {
    name: '蝶影',
    place: 'studio_medium',
    actors: [actor('舞者', 'butterfly', [0, 0, -0.47], { yaw: 20 })],
    camera: camera(35, [-0.35, 1.0, 2.17], [0, 1.04, -0.47]),
    light: soft([1.4, 2.2, 1.2], 0.35, 43, '#c5daff', 1.1),
  },
  {
    name: '握柄试拍',
    place: 'booth',
    actors: [actor('守望者', 'guard', [0, 0, 0], { prop: { kind: '握柄', two: true, hand: 'right' } })],
    limits: { props: 'grip' },
    camera: camera(52, [-1.03, 1.26, 3.5], [0, 0.95, 0]),
    light: soft([-1.6, 1.45, 0.8], 0.62, 70),
  },
  {
    name: '雨后 · 侧面备选',
    place: 'custom',
    actors: [actor('游子', 'distance', [0, 0, 0], { yaw: 28 })],
    blocks: steps,
    limits: { props: 'none', lights: 0 },
    camera: camera(68, [-1.02, 1.39, 3.2], [0.09, 1.16, 0]),
    light: { sky: '#737e91', ambient: 1.7, ev: 0, lamps: [] },
  },
]
// 06 is an upload, constructed in the browser. The last 3D input is 03B.
export function fixtures() {
  const cards = briefs.map((design) => directWithGrips({ design }))
  for (const { report } of cards) {
    assert.deepEqual(report.warnings, [], report.marker.name)
    assert.ok(report.actors.every((a) => !a.prop || a.prop.estimated_palm_gap_mm.every((n) => n <= 3)))
  }
  return cards
}

// Runs in the isolated Chrome context. Its route forbids runs and executions.
export async function seedGroup(cards) {
  const { fetchCanvas, add, makePlan, freeze, publish } = await import('/src/shootexpo/data.ts')
  const { newShot, readPlan, writePlan, atMarker, snapshot } = await import('/src/shootdemo/data.ts')
  const { currentAccount } = await import('/src/creative-canvas/editor/api.ts')
  const { commandScene, readScene } = await import('/src/creative-scene/api.ts')
  const { expectedUnits } = await import('/src/creative-scene/state/intents.ts')
  const { emptyBoard } = await import('/src/shootdemo/board.ts')
  const c = location.hash.split('/')[3],
    canvas = await fetchCanvas(c)
  if (canvas.nodes.length || canvas.project_name !== '六镜验收 · 分镜交接')
    throw Error('仅在空白验收项目运行')
  const nodes = await add(
    canvas,
    cards.map(({ report }) => ({ type: 'core.scene', title: report.marker.name })),
    true,
  )
  const shots = [],
    facts = []
  let alternate
  for (const [i, node] of nodes.entries()) {
    const id = node.data.document_id
    const doc = await readScene(id)
    const { operations, report } = cards[i]
    const keys = operations.flatMap((op) => expectedUnits(op, doc))
    const expected = Object.fromEntries(keys.map((k) => [k, doc.unit_revs[k] ?? null]))
    await commandScene(currentAccount(), id, crypto.randomUUID(), new Date().toISOString(), {
      expected,
      operations,
    })
    const live = await snapshot(id, (await readScene(id)).revision)
    const mk = report.marker.id
    const frame = atMarker(live, mk)
    if (!frame?.facts) throw Error(report.marker.name + ' · ' + frame?.problem)
    facts.push(frame.facts)
    if (i === 5) {
      alternate = live.id + '@' + mk
      break
    }
    const s = {
      ...newShot(node.metadata.title, id, mk),
      adopted: live.revision,
      facts: frame.facts,
      cue: [
        '右手压低，视线越过剑尖。',
        '一人抬手到耳边，另一人向外挥手，一起笑。',
        '看向石阶，再慢慢转身。',
        '双腕交叠，慢慢展开。',
        '握住替身，手腕别动。',
      ][i],
      practical: ['双手剑道具', '两人空手', '实景石阶', '中型无影棚', '只有握柄'][i],
      method: i === 4 ? 'CG 半合成' : '纯实拍',
      framing: i === 2 ? '让石阶留在人物身后。' : '',
      clay: await freeze(live, mk),
      lit: await freeze(live, mk, 'lit'),
    }
    if (i === 4) Object.assign(s, { composite: '补出剑身，以两手遮挡为准', need: '无人物空镜，保留接触阴影' })
    shots.push(s)
  }
  const sheet = document.createElement('canvas')
  sheet.width = 880
  sheet.height = 550
  const ctx = sheet.getContext('2d')
  ctx.fillStyle = '#162332'
  ctx.fillRect(0, 0, 880, 550)
  for (let i = 0; i < 5; i++) {
    ctx.strokeStyle = '#65809a'
    ctx.lineWidth = 12 - i * 1.8
    ctx.strokeRect(32 + i * 63, 28 + i * 45, 816 - i * 121, 530 - i * 65)
  }
  ctx.fillStyle = '#d9eaff'
  ctx.beginPath()
  ctx.arc(612, 156, 50, 0, 2 * Math.PI)
  ctx.fill()
  ctx.fillStyle = '#f1be82'
  ctx.beginPath()
  ctx.arc(344, 259, 30, 0, 2 * Math.PI)
  ctx.fill()
  ctx.beginPath()
  ctx.moveTo(343, 278)
  ctx.lineTo(246, 499)
  ctx.lineTo(418, 499)
  ctx.fill()
  const file = new File([await new Promise((resolve) => sheet.toBlob(resolve, 'image/jpeg'))], 'sketch.jpg', {
    type: 'image/jpeg',
  })
  const still = await publish(file, '透视草图')
  await add(await fetchCanvas(c), [{ type: 'core.image', title: '透视草图', source: still }], true)
  shots.push({
    ...newShot('夜廊 · 上传草图'),
    still,
    method: 'CG 全合成',
    cue: '向右上方看，肩膀下沉。',
    framing: '走廊在左，月亮在右上。',
    composite: '最终空间为月下长廊',
    practical: '棚内灰背景，地面标记',
    need: '灰球与焦距记录',
  })
  const { doc } = await makePlan(await fetchCanvas(c))
  await writePlan(doc, {
    ...doc.plan,
    story: '六份委托的小样，按讲述顺序编号。',
    board: { ...emptyBoard(), category: '混合任务', day: '2027-01-03' },
    prep: '整理服装',
    shots,
    order: shots.map((s) => s.id),
  })
  return { before: await readPlan(doc.id), facts, alternate, c }
}
