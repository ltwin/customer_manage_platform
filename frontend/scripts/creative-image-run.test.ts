import { imageWriteBlock, type AgentBlock } from '../src/creative-canvas/editor/agentBlocks.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { collectRunPages, decisionFor, runSummary, zoomComparison } from '../src/creative-image/state/runChanges.ts'
import type { ImageRunPage, ImageRunEntry } from '../src/creative-image/api.ts'

const entry = (key: string, status: ImageRunEntry['status']): ImageRunEntry => ({
  key, target: { kind: 'layer', layer_id: 'eye' }, name: '眼睛', change: 'modified', status,
  revision: key, units: ['layer:eye'], restore: null, blocked: null,
})
const first: ImageRunPage = {
  type_key: 'layered_image', document_id: 'd', run_id: 'r', plan_id: 'p', event_seq: '15',
  current_revision: '10', before_revision: '7', revisions: ['8', '10'], pending_count: 1,
  entries: [entry('8', 'applied')], truncated: false, next_cursor: 'next', sealed: false,
  undo_all: { keys: ['8', '10'], at_revision: '10', expected: {} },
}
const last: ImageRunPage = { ...first, next_cursor: undefined, entries: [entry('10', 'kept'), entry('brush', 'pending')] }

test('same layer retains both actions, only a full plan can revert the run', async () => {
  const plan = await collectRunPages(first, async cursor => { assert.equal(cursor, 'next'); return last })
  assert.deepEqual(decisionFor(plan, 'revert').keys, ['8', '10'])
  assert.deepEqual(decisionFor(plan, 'keep', '10').keys, ['10'])
  assert.deepEqual([...runSummary(plan).active], ['eye'])
  assert.throws(() => decisionFor(first, 'revert'))
  for (const page of [{...last, event_seq:'16'}, {...last, plan_id:'q'}, first, {...last, entries:first.entries}]) {
    await assert.rejects(collectRunPages(first, async () => page))
  }
})
test('empty pending can be sealed, conflicts cannot silently shrink a whole run', () => {
  const plan = { ...last, entries: [entry('brush', 'pending')], undo_all: null }
  assert.deepEqual(decisionFor(plan, 'revert').keys, [])
  assert.deepEqual(decisionFor({...plan, truncated: true}, 'seal').keys, [])
  assert.throws(() => decisionFor({...plan, entries:[entry('9', 'conflict')]}, 'revert'))
  assert.deepEqual(decisionFor({...plan, entries:[entry('8','reverted'),entry('10','applied')]},'reapply').keys,['8'])
})
test('both panes zoom about the same document coordinate', () => {
  const camera = { zoom: 1, panX: 8, panY: -12 }
  const left = zoomComparison(camera, 120, 90, 800, 400, true, 2)
  assert.deepEqual(left, zoomComparison(camera, 520, 90, 800, 400, true, 2))
  assert.deepEqual(left, zoomComparison(camera, 320, 90, 800, 400, false, 2))
  assert.deepEqual(left, {zoom:2,panX:96,panY:86})
})

test('整轮重做只允许同属本次重做集合的关联步骤', () => {
  const earlier = { ...entry('8', 'reverted'), blocked: { reason: 'later_action', revision: '10', actor_kind: 'agent' } as const }
  const plan = { ...last, entries: [earlier, entry('10', 'applied')] }
  assert.equal(runSummary(plan).redoConflicts, 1)
  assert.throws(() => decisionFor(plan, 'reapply'))
  const both = { ...plan, entries: [earlier, entry('10', 'reverted')] }
  assert.equal(runSummary(both).redoConflicts, 0)
  assert.deepEqual(decisionFor(both, 'reapply').keys, ['8','10'])
  assert.throws(() => decisionFor(both, 'reapply', '8'))
  assert.throws(() => decisionFor({ ...plan, entries: [earlier] }, 'reapply'))
})
test('运行只跟踪当前图像的写入块，不把其他图片或未知目标归入当前文档', () => {
  const target = { documentID: 'a', nodeID: 'na' }
  const write = (payload: AgentBlock['payload']): AgentBlock => ({
    run_id: 'run', id: 'block', type: 'tool', payload_version: 1, hidden: false, started_at: '',
    ordinal: '1', revision: '1', state: 'running', payload: { tool_key: 'paint_image', ...payload },
  })
  const a = write({ document_id: 'a' }), b = write({ document_id: 'b' })
  assert.equal([b, a].find(block => imageWriteBlock(block, target)), a)
  assert.ok(imageWriteBlock(write({ node_refs: [{ node_id: 'na' }] }), target))
  for (const block of [b, write({}), write({ document_id: 'b', node_refs: [{ node_id: 'na' }] }),
    write({ node_refs: [{ node_id: 'nb' }] }), write({ node_refs: [{ node_id: 'na' }, { node_id: 'nb' }] }),
    write({ document_id: 'a', tool_key: 'read_image_doc' }), { ...a, payload_version: 99 }])
    assert.equal(imageWriteBlock(block, target), false)
})

test('图像授权只接受同一运行的活动写入计划，不能从旧卡片重放', async () => {
  const { imageDecisionPlan } = await import('../src/creative-canvas/editor/agentBlocks.ts')
  const plan = { resolution_id: 'plan', at_revision: '8', run_id: 'r', targets: ['背景'], operations: ['删除图层'] }
  const block: AgentBlock = {
    run_id: 'r', id: 'b', type: 'tool', state: 'running', hidden: false,
    payload_version: 1, started_at: '', ordinal: '1', revision: '1',
    payload: { document_id: 'd', tool_key: 'edit_image_doc', image_plan: plan },
  }
  assert.deepEqual(imageDecisionPlan(block, 'r'), { documentID: 'd', plan })
  assert.equal(imageDecisionPlan(block, 'wrong'), undefined)
  assert.equal(imageDecisionPlan({ ...block, payload: { ...block.payload, image_plan: { ...plan, state: 'applied' } } }, 'r'), undefined)
  const task = { run_id: 'r', tool_key: 'export_image', mode: 'background', handle: 'cctask_test', revision: '3', state: 'running' }
  const late = { ...block, state: 'succeeded', payload: { ...block.payload, tool_key: task.tool_key, task } }
  assert.deepEqual(imageDecisionPlan(late, 'r', true), { documentID: 'd', plan })
  for (const state of ['failed', 'cancelled', 'succeeded', 'expired']) {
    assert.equal(imageDecisionPlan({ ...late, payload: { ...late.payload, task: { ...task, state } } }, 'r', true), undefined)
  }
  assert.equal(imageDecisionPlan(block, 'r', true), undefined)
  for (const other of [
    { ...block, hidden: true }, { ...block, payload_version: 99 }, { ...block, state: 'succeeded' },
    ...[{ tool_key: 'read_image_doc' }, { document_id: '' }, { image_plan: { ...plan, targets: [] } },
      { image_plan: { ...plan, run_id: 'other' } }].map(fields => ({ ...block, payload: { ...block.payload, ...fields } })),
  ]) assert.equal(imageDecisionPlan(other, 'r'), undefined)
})

test('comparisons keep A and B separate, inspect and discard are not delivered document edits', async () => {
  const { imageTrials } = await import('../src/creative-canvas/editor/agentBlocks.ts')
  const a = 'trial_' + crypto.randomUUID(), b = 'trial_' + crypto.randomUUID()
  const block = (action: string, id: string, backdrop = 'composite', base = '7'): AgentBlock => {
    const key = action === 'inspect' ? 'inspect_image' : 'edit_image_doc'
    const result = action === 'inspect'
      ? { rendered_revision: base, backdrop, content_revision_id: id + backdrop }
      : { base_revision: base, target_layer_ids: ['shape'] }
    return { run_id: 'r', id: 'block', type: 'tool', payload_version: 1, hidden: false, started_at: '',
      ordinal: '1', revision: '1', state: 'succeeded', payload: { document_id: 'd', tool_key: key, trial_action: action,
        trial_id: id, task: { tool_key: key, revision: '1', run_id: 'r', handle: 'cctask_1', state: 'succeeded',
          result: { document_id: 'd', trial_id: id, ...result } } } }
  }
  const list = [block('draw', a), block('draw', b), block('inspect', b), block('inspect', a, 'dark'),
    block('inspect', b, 'light', '6'), block('inspect', a, 'light')]
  assert.deepEqual(imageTrials(list, 'r').map(t => [t.id, t.views.map(v => v.backdrop)]),
    [[a, ['dark', 'light']], [b, ['composite']]])
  assert.equal(imageTrials(list, 'other').length, 0)
  list.push(block('discard', a))
  assert.deepEqual(imageTrials(list, 'r').map(t => t.ordinal), [2])
  const target = { documentID: 'd', nodeID: 'n' }
  assert.ok(list.every(b => !imageWriteBlock(b, target)))
  assert.ok(imageWriteBlock(block('apply', b), target))
})

test('只有明确选择才等待对应目标，对话、放弃和其他文档不等待',async()=>{
  const {selectedTrialTargets,trialChoice}=await import('../src/creative-canvas/editor/agentBlocks.ts')
  const trials=['a','b','c'].map((id,i)=>({ordinal:i+1,base:'4',document:'d',id,views:[],targets:i===2?[]:[id]}))
  const pick=(text:string,doc='d')=>selectedTrialTargets(trials,doc,[{type:'text',text}])
  assert.equal(pick('放弃全部试画'),undefined)
  assert.equal(pick('解释一下这两版的区别'),undefined)
  assert.equal(pick(trialChoice(1,'a'),'other'),undefined)
  assert.deepEqual(pick('保留底图\n'+trialChoice(2,'b')),['b'])
  assert.deepEqual(pick(trialChoice(3,'c')),[])
})
