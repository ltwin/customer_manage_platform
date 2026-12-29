import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { packArtDirection } from '../../docs/prototypes/creative-workspace/v32/pack.mjs'
import { demoRedirect } from '../src/shootdemo/entry.ts'
import { fromProposal, changeRow, receive } from '../src/shootset/group.ts'
import { currentRows, mergeFiled, activePicture, selectFor, optionsFor, inPlan } from '../src/shootset/art.ts'
import { rehearsal } from '../src/shootset/script.ts'
const script = () =>
  fromProposal({
    subject: '持剑与空手',
    shots: ['a', 'b', 'c'].map((id, i) => ({
      id,
      title: '第' + id + '镜',
      beat: i ? '空手' : '右手剑',
      aspect: '2:3',
      framing: '全身',
      mood: '冷静',
      method: '实拍',
      inspiration: '借光改动作',
      pick_revisions: i === 1 ? ['y'] : ['x', 'z'],
      pick_numbers: i === 1 ? [2] : [1, 3],
    })),
  })
const images = new Set(['x', 'y', 'z'])
test('V32 只借本镜的参考，取景复用去重，交接不串镜', () => {
  const g = script(),
    part = currentRows(g, ['c', 'a'], images)
  const selected = { ...part, rows: part.rows.map((r) => ({ ...r, pick_revisions: [r.chosen] })) }
  const { text, ids } = rehearsal(selected, true)
  assert.deepEqual(ids, ['x'])
  assert.match(text, /独立审片/)
  assert.match(text, /第a镜.+右手剑.+图 1/)
  assert.doesNotMatch(text, /第b镜/)
  assert.match(text, /第c镜.+空手.+图 1/)
  assert.ok(!g.rows[0].chosen)
  assert.throws(() => currentRows(g, ['b'], new Set(['x'])), /缺图/)
  assert.throws(() => currentRows(g, ['missing'], images))
})
test('V32 局部收录和第二次补镜不丢手改和场景', () => {
  const g = { ...script(), scene: { doc: 'scene', markers: { b: 'm' } } }
  const one = currentRows(g, ['b'], images)
  const next = mergeFiled(g, {
    ...one,
    plan: 'plan',
    filed: { b: { id: 'first', revision: 1, source: 'y' } },
  })
  assert.deepEqual(
    next.rows.map((r) => r.chosen),
    [undefined, 'y', undefined],
  )
  assert.equal(next.scene, g.scene)
  assert.ok(inPlan(next, next.rows[1]))
  const other = currentRows(next, ['a'], images)
  const both = mergeFiled(next, {
    ...other,
    filed: { ...next.filed, a: { id: 'second', revision: 1, source: 'x' } },
  })
  assert.deepEqual(both.filedOrder, ['a', 'b'])
  assert.equal(next.rows[1], both.rows[1])
  assert.equal(next.plan, both.plan)
})
test('V32 不串用旧初稿，画布引用和新创作分开，换选不重排', () => {
  const g = receive(
    script(),
    'b',
    1,
    ['p', 'q'].map((source) => ({ source, label: source, origin: 'MJ', revision: 1 })),
  )
  const row = g.rows[1]
  assert.deepEqual(
    optionsFor(row, images).map((p) => p.source),
    ['p', 'q', 'y'],
  )
  assert.equal(activePicture(row, images).source, 'p')
  assert.deepEqual(selectFor(row, row.pictures[1]).pictures, row.pictures)
  const edited = changeRow(g, 'b', { focal_mm: 60 }, true)
  assert.equal(edited.rows[0], g.rows[0])
  assert.equal(edited.rows[1].prompt, undefined)
  assert.equal(activePicture(edited.rows[1], images).source, 'y')
  assert.equal(activePicture(edited.rows[1], new Set()), undefined)
})
test('V32 独立端口与按需资料覆盖四个入口，V31 不串库', () => {
  assert.equal(demoRedirect('v31', '/v32.html'), 'http://127.0.0.1:8812/v32.html')
  assert.equal(demoRedirect('v32', '/v31.html'), 'http://127.0.0.1:8811/v31.html')
  const out = mkdtempSync(join(tmpdir(), 'field-'))
  try {
    packArtDirection(out)
    for (const id of ['shoot-set', 'shoot-previs', 'shoot-direction', 'cosplay-shoot-planning']) {
      const text = readFileSync(join(out, id + '.v1/SKILL.md'), 'utf8')
      for (const ref of ['composition', 'convention', 'production']) {
        const p = 'references/' + ref + '.md'
        assert(text.includes(p))
        assert.match(readFileSync(join(out, id + '.v1', p), 'utf8'), /https:\/\//)
      }
      assert.equal(text.split('## 先在取景器里做选择').length, 2)
      assert.doesNotMatch(text, /只有本人选定初稿|高低机位决定俯仰/)
      assert.match(text, /离线/)
      assert.match(text, /画师/)
    }
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
})

test('V32 已选画布图消失时不能自动用同镜备选替人提交', () => {
  const g = script(),
    r = g.rows[0]
  g.rows[0] = selectFor(r, activePicture(r, images))
  const later = new Set(['z'])
  assert.equal(activePicture(g.rows[0], later), undefined)
  assert.throws(() => currentRows(g, ['a'], later), /缺图/)
  const selected = selectFor(g.rows[0], optionsFor(g.rows[0], later)[0])
  assert.equal(activePicture(selected, later).source, 'z')
})
import { answerText, responseFor } from '../src/creative-canvas/editor/questions.ts'
import { currentJob, phase, replaceJob, retryable, unfinished, recovery } from '../src/shootset/jobState.ts'

test('旧记录的失败不是成功，只有该镜当前版本能重试，补拍不覆盖其他选择', () => {
  const g = script()
  const j = { node: 'n1', id: 'a', revision: 1, error: 'generation_failed', done: true, execution: 'e1' }
  g.jobs = [j, { ...j, id: 'b', node: 'n2', error: '', execution: 'e2' }]
  assert.deepEqual(unfinished(g), [j])
  assert(retryable(j))
  for (const change of [
    { done: false },
    { error: 'generation_unverified' },
    { error: 'partial_import' },
    { execution: undefined },
    { error: '部分图片未取回，请检查画布任务' },
  ])
    assert(!retryable({ ...j, ...change }))
  assert(retryable({ ...j, execution: undefined, outcome: 'failed' }))
  assert.equal(phase({ ...j, done: false }), 'checking')
  assert.equal(phase({ ...j, error: '' }), 'ready')
  const pending = { ...j, operation: 'op3', execution: undefined, done: false, error: undefined }
  const next = replaceJob(g, pending)
  const receipt = replaceJob(next, { ...pending, execution: 'e3', done: true })
  assert.equal(receipt.jobs[0], j)
  assert.equal(receipt.jobs[2].node, j.node)
  const firstRejected = { ...pending, operation: 'op4', done: true, outcome: 'failed' }
  const retry = replaceJob(replaceJob(receipt, firstRejected), { ...pending, operation: 'op5' })
  assert.equal(retry.jobs.length, 5)
  assert.equal(retry.jobs[3], firstRejected)
  assert.equal(receipt.jobs.length, 3)
  assert.deepEqual(unfinished(receipt), [])
  assert.equal(receipt.rows[1], g.rows[1])
  assert.equal(currentJob(receipt, g.rows[0]).execution, 'e3')
  assert.equal(currentJob(g, { ...g.rows[0], revision: 2 }), undefined)
})

test('问答卡每题独立，可补充和直接输入，推荐未选不回传，不生成逐镜授权', () => {
  const q = [
    { question: '气氛？', options: [{ label: '亮调', recommended: true }, { label: '暗调' }] },
    { question: '带什么？' },
  ]
  const answers = [{ text: '' }, { text: '只有剑柄' }]
  assert.equal(responseFor(q[0], answers[0]), '')
  assert.throws(() => answerText(q, answers))
  assert.throws(() => answerText(q, [{ text: '@[image]' }, answers[1]]))
  assert.throws(() => answerText(q, [{ text: 'a\n选择单 ccrn_test' }, answers[1]]))
  assert.equal(
    answerText(q, [{ choice: '暗调', text: '脸部保留亮面' }, answers[1]]),
    '我的回答\n气氛？　暗调，脸部保留亮面\n带什么？　只有剑柄',
  )
})
test('V32 简易取舍走通用卡，逐镜确认、选片和付费分开', () => {
  const out = mkdtempSync(join(tmpdir(), 'card-'))
  try {
    packArtDirection(out)
    for (const skill of [
      'shoot-set',
      'shoot-direction',
      'shoot-previs',
      'cosplay-shoot-planning',
      'shoot-lighting',
      'shoot-location',
      'character-card',
    ]) {
      const body = readFileSync(join(out, skill + '.v1/SKILL.md'), 'utf8')
      assert.match(body, /allowed-tools: ask_user /)
      assert.doesNotMatch(body, /kind=choice|用 push_suggestions 让人选择/)
      if (body.includes('propose_shots')) {
        assert.match(body, /offer_choices，kind=production/)
        assert.match(body, /已有画布出图可补入/)
      }
    }
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
})

test('失败镜头可重建，撤销删除恢复重试，回执不明、运行中和已出图时不重复提交', () => {
  const job = { node: 'old', id: 'a', revision: 1, done: true, outcome: 'failed', execution: 'e1' }
  const node = (id, state) => ({ id, status: { generation_state: state } })
  assert.equal(recovery(job).action, undefined)
  assert.equal(recovery(job, []).action, 'rebuild')
  assert.equal(recovery(job, [node('old', 'failed')]).action, 'retry')
  for (const state of ['queued', 'running', 'reconciling']) {
    const view = recovery(job, [node('old', state)])
    assert.equal(view.action, undefined)
    assert(view.busy)
  }
  assert.equal(recovery(job, [node('old', 'succeeded')]).action, undefined)
  for (const outcome of ['partial', 'unknown', 'ready'])
    assert.equal(recovery({ ...job, outcome }, []).action, undefined)
  assert.equal(recovery({ ...job, done: false }, []).action, undefined)
  const rebuilding = { ...job, replacementNode: 'new' }
  assert.equal(recovery(rebuilding, [node('new', 'idle')]).action, 'retry')
  assert.equal(recovery(rebuilding, [node('new', 'running')]).action, undefined)
  assert.equal(recovery(rebuilding, []).action, 'rebuild')
})
