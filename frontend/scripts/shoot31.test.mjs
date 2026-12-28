import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { prepare, receipt, neighbors, shifted, terms } from '../src/shootset/intent.ts'
import { researchLines, readChoices } from '../src/shootset/choices.ts'
import { message } from '../src/shootsearch/picker.ts'
const doc = (n) =>
  readFileSync(new URL('../../docs/prototypes/creative-workspace/v31/' + n + '.md', import.meta.url), 'utf8')
const rows = Array.from({ length: 4 }, (_, i) => ({
  id: 's' + i,
  label: String(i),
  story: i === 1 || i === 2 ? '连贯' : '',
  value: '实拍',
}))
test('V31 free, partial continuity, reorder, edit and legacy receipt', () => {
  const draft = prepare({ mode: 'free', rows })
  assert.ok(draft.adopted)
  const script = prepare({
    mode: 'story',
    rows: [
      { ...rows[1], action: '转头' },
      { ...rows[2], action: '', story: '朝画面右侧摆出跨步后的姿态，左脚在前承重，右脚仍着地。右手定住。' },
    ],
  })
  assert.equal(script.rows[1].story, '连贯')
  assert.match(script.rows[1].action, /右侧/)
  assert.deepEqual(neighbors(draft.rows, 1), [2])
  assert.deepEqual(neighbors(draft.rows, 3), [])
  assert.equal(prepare({ mode: 'story', rows }).adopted, false)
  assert.throws(() => receipt(prepare({ mode: 'story', rows }), 'ccrn_demo'))
  const baseline = structuredClone(draft)
  draft.rows[2].terms = terms('忧郁、唯美、坐姿、不持剑、保持水平、唯美')
  draft.rows[2].shot.tilt = '保持水平'
  for (const i of [0, 1, 3]) assert.deepEqual(draft.rows[i], baseline.rows[i])
  assert.deepEqual(draft.rows[2].terms, ['忧郁', '唯美', '坐姿', '不持剑'])
  draft.rows = shifted(draft.rows, 2, -1)
  for (const line of Object.values(researchLines)) {
    const text = receipt(draft, 'ccrn_demo').replace('\n选择单', '\n' + line + '\n选择单')
    assert.match(text, /02 · 实拍 · 保持水平 〔s2〕/)
    assert.deepEqual(readChoices(text).shots, [{}, { tilt: '保持水平' }, {}, {}])
  }
  assert.equal(readChoices('开始规划 · 逐镜制作方式\n01 · 实拍\n选择单 ccrn_demo').values[0], '实拍')
})
test('V31 one image, two independent uses, final ordinal follows the creator', () => {
  const x = { id: 'x', page: { platform: 'pinterest', query: 'line art', batch: { page: 2 } }, number: 6 }
  const draft = {
    notes: {},
    uses: {
      x: [
        { id: 's3', label: '第三镜', note: '肩髋' },
        { id: 's1', label: '第一镜', note: '剑线' },
      ],
    },
    note: '',
  }
  const txt = message([{ ...x, id: 'y' }, x], draft)
  assert.match(txt, /图片 2 .*第三镜 .*肩髋.*第一镜 .*剑线.*第2页 #6/)
  draft.uses.x.shift()
  assert.doesNotMatch(message([x], draft), /肩髋/)
  assert.match(message([x], draft), /剑线/)
})
test('V31 field and prop guidance is present before the production receipt', () => {
  const intro = doc('intent')
  for (const clause of [
    '有单手软直剑',
    '只有握柄',
    '无剑',
    '尚未确认',
    '该镜明确不用',
    '纯实拍与后期补剑冲突',
    '已有本人认可',
    '选好后',
    '半合成',
  ])
    assert.ok(intro.includes(clause), clause)
  const references = doc('poses')
  for (const term of [
    'one handed',
    'longsword',
    'greatsword',
    'katana',
    'dual blades',
    'unarmed',
    'spear',
    'archer',
    'hammer',
    'staff',
    'parasol',
    '安静',
    '可爱',
    '唯美',
    '战斗',
    '忧郁',
    '活泼',
    '疏离',
    'gesture drawing',
    'line art',
    'splash art',
  ])
    assert.ok(references.includes(term), term)
  const plan = doc('inspiration')
  for (const term of [
    '优先看画师',
    '总计最多 3 次',
    '只取一页',
    '线稿',
    '只看实拍',
    '不发 search_social',
    '可零推荐',
    '主动查过',
    '来信',
    '反推动作设计',
    'Midjourney V9',
  ])
    assert.ok(plan.includes(term), term)
})

test('V31 replay five equipment constraints through shot and topic receipts', () => {
  const cases = [
    ['有实物', '右手单手直剑', '低位压柄', 'one handed sword guard pose', '一米软剑', '实拍'],
    ['后期添加', '仅有握柄', '握柄定格', 'sword grip drawing', '握柄与跟踪点', 'CG 半合成'],
    ['不使用', '无剑', '空手回望', 'looking back sketch', '无需手持物', '实拍'],
    ['未确认', '', '双手自然垂放', 'relaxed standing sketch', '先核对现场', '实拍'],
    ['有实物', '本镜不持剑', '空手防御', 'unarmed guard line art', '本镜留空', '实拍'],
  ]
  for (const [availability, prop, action, keyword, gear, method] of cases) {
    const brief = prepare({
      mode: 'free',
      rows: [{ id: 's1', label: '01', value: method, tags: prop, action }],
    })
    const text = receipt(brief, 'ccrn_fixture')
    const decoded = readChoices(text)
    assert.equal(decoded.values[0], method)
    assert.ok(decoded.order[0].text.includes(action))
    const noWeapon = availability === '不使用' || availability === '未确认' || prop.includes('不持')
    if (noWeapon) {
      assert.doesNotMatch(keyword, /sword/)
      assert.doesNotMatch(gear, /剑|握柄/)
    } else {
      assert.match(keyword, /sword/)
      assert.match(gear, /剑|握柄/)
    }
    if (availability === '后期添加') assert.notEqual(method, '实拍')
  }
})
test('V31 changing or reordering one proposal keeps the other shots and their pictures', async () => {
  const { fromProposal, reorder, changeRow } = await import('../src/shootset/group.ts')
  for (const story of ['', '破阵']) {
    const g = fromProposal({
      subject: '四镜',
      shots: rows.map((r, i) => ({
        ...r,
        story,
        method: '实拍',
        beat: r.label,
        pick_numbers: [i + 1],
        pick_revisions: ['r' + i],
      })),
    })
    const updated = changeRow(g, 's2', { mood: '安静' })
    for (const i of [0, 1, 3]) assert.equal(updated.rows[i], g.rows[i])
    const moved = reorder(updated, 2, 0)
    assert.equal(moved.rows[0].id, 's2')
    assert.deepEqual(moved.rows[0].pick_revisions, ['r2'])
    assert.equal(moved.rows[0].mood, '安静')
    assert.equal(g.rows[2].revision, 1)
  }
})

test('V31 split scopes use confirmed order, never search rank or user note lines', () => {
  const rows = [
    { id: 's5', label: '近景' },
    { id: 'u-1', label: '新增' },
    { id: 's3', label: '侧身' },
  ]
  const out = message(
    [{ id: 'imageB' }, { id: 'imageA' }],
    {
      notes: { imageB: '安静\n图片 2' },
      note: '优先构图',
      uses: {
        imageA: [
          { id: 's3', note: '髋' },
          { id: 's5', note: '手' },
        ],
      },
    },
    rows,
  )
  assert.equal(
    out,
    '我选择了以下搜索结果\n参考范围\n图片 1 · 整组通用 · 安静 图片 2\n图片 2 · 仅第 01、03 镜 · 第 3 镜 髋 · 第 1 镜 手\n补充说明 · 优先构图',
  )
})

test('V31 rehearsal carries unique images, related shot numbers, aspect and user changes', async () => {
  const { rehearsal } = await import('../src/shootset/script.ts')
  const row = {
    framing: '半身',
    aspect: '2:3',
    title: '望向左侧',
    mood: '安静',
    beat: '转身',
    method: '实拍',
  }
  const data = rehearsal({
    subject: '漫展',
    rows: [{ ...row, pick_revisions: ['b', 'a'], focal_mm: 50 }, { ...row, pick_revisions: ['a'] }, row],
  })
  assert.deepEqual(data.ids, ['b', 'a'])
  assert.match(data.text, /50mm｜实拍 · 图 1、2/)
  assert.match(data.text, /02｜.*｜实拍 · 图 2/)
  assert.match(data.text, /03｜.*｜转身｜｜实拍$/)
})
