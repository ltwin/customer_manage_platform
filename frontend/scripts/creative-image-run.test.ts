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
