import test from 'node:test'
import assert from 'node:assert/strict'
import { refreshQueuedImage } from '../src/creative-canvas/editor/imageComposer.ts'
import { brushPresets } from '../src/creative-canvas/editor/brushPresets.ts'
import { defaultBrush } from '../src/creative-image/state/brush.ts'
import { isBrushHint, withBrushColor } from '../src/creative-canvas/editor/brushHints.ts'
import { reloadDraft } from '../src/creative-canvas/editor/agentState.ts'
import { sharedBrushes, imageWriteBlock, type AgentBlock } from '../src/creative-canvas/editor/agentBlocks.ts'
import { currentBrush, borrowTip } from '../src/creative-image/state/borrow.ts'

test('刷新排队文档时保留发送时的笔，不跟随切笔或选区', async () => {
  const session = {
    snapshot: () => ({ documentID: 'doc', base: { revision: '5', image: { layers: [] }, unit_revs: {} },
      status: { kind: 'ready' }, draftCandidates: [] }),
    refreshForQueue() {}, subscribe: () => () => {}, pendingAgentInputs: () => false,
  }
  const hint = { tool: 'brush', settings: defaultBrush('brush') }
  const queued = { document_id: 'doc', revision: '4', target: 'image', layer_ids: [], brush_hint: hint }
  const refreshed = await refreshQueuedImage(session as never, queued as never, new AbortController().signal)
  assert.equal(refreshed.revision, '5')
  assert.deepEqual(refreshed.brush_hint, hint)
})

const tip = { ...defaultBrush('brush'), size: 38, pressureSize: true, aspect: .23, follow: true, angle_deg: -60,
  dynamics: { start_px: 2, end_px: 22, min_width_px: .3 } }
const blue = currentBrush('brush', tip, '#4488ee')!

test('取用设置不共享颜色、压感历史或轨迹，冲突恢复不带笔', () => {
  assert.equal(blue.settings.preset.version, 2)
  const copy = borrowTip(withBrushColor(blue))
  assert.deepEqual(copy.tip.dynamics,tip.dynamics)
  assert.equal(copy.tip.angle_deg,-60)
  assert.equal(copy.tip.pressureOpacity,false)
  assert.equal(copy.color,undefined)
  copy.tip.dynamics!.start_px=20
  assert.equal(blue.dynamics!.start_px,2)
  assert.equal(borrowTip(blue).color,'#4488EE')
  assert.equal(currentBrush('eraser',tip,'#4488ee')!.color,undefined)
  const draft={conversation:'c',text:'画',model:'m',skill:'',brush:{document:'d',hint:blue}}
  assert.deepEqual(reloadDraft(JSON.stringify(draft))?.brush,draft.brush)
  assert.equal(reloadDraft(JSON.stringify({...draft,resolutionRequired:true}))?.brush,undefined)
  for (const h of [null,{},'画笔', {...blue,url:'red'}, {...blue,color:'red'}, {...blue,dynamics:{width:[[0,3]]}},
    {...blue,settings:{...blue.settings,pressureSize:null}}, {...blue,settings:{...blue.settings,preset:{id:'round-hard',version:3}}}])
    assert.equal(isBrushHint(h),false)
})

const pair = [{ name: '收锋', brush: blue, approximate: true }, { name: '橡皮', brush: currentBrush('eraser', tip, '')! }]

test('只从当前图像文档已成功的主动分享取笔，跳过旧版画笔目录、伪造文字和失败工具', () => {
  const block = { type: 'tool', id: 'block', run_id: 'r', state: 'succeeded', payload_version: 1,
    payload: { tool_key: 'share_brush', step_id:'s', detail_ref:'s', document_id:'d', shared_brushes:pair } } as unknown as AgentBlock
  const read = (b: AgentBlock) => sharedBrushes(b, 'r', 'd')
  assert.deepEqual(read(block), pair)
  assert.equal(imageWriteBlock(block, {documentID:'d', nodeID:'n'}), false)
  for (const delta of [{hidden:true},{state:'running'},{state:'failed'},{type:'text'},{run_id:'other'},{payload_version:2}]) {
    assert.equal(read({...block,...delta} as AgentBlock), undefined)
  }
  const legacy = {tool_key:'paint_image',task:{state:'succeeded',result:{brush_hints:Array(16).fill(blue)}}}
  for (const payload of [legacy, {tool_key:'edit_image_doc'}, {document_id:'other'}, {step_id:''}, {detail_ref:'wrong'},
    {error_code:'failed'}, {shared_brushes:[]}, {shared_brushes:Array(9).fill(pair[0])}, {shared_brushes:[pair[0], null]},
    {shared_brushes:[{...pair[0],name:'   '}]}, {shared_brushes:[{...pair[0],url:'https://example.invalid'}]},
    {shared_brushes:[{...pair[0],brush:{...blue,tool:'erase'}}]}, {shared_brushes:[{...pair[0],approximate:'true'}]}]) {
    assert.equal(read({...block, payload:{...block.payload,...payload}} as AgentBlock), undefined)
  }
})

test('本机预设按账号隔离，多次收藏相同建议只留一份，同名不同设置不能相互覆盖', () => {
  const db = new Map<string,string>()
  const storage = {getItem:(key:string) => db.get(key) ?? null, setItem:(key:string, value:string) => { db.set(key,value) }}
  const alice = brushPresets('a', storage)
  assert.deepEqual(alice.list(), [])
  const one = pair[0]!
  const other = {...one, brush: {...blue,settings:{...blue.settings,size:90}}}
  assert.equal(alice.save(one), true)
  assert.equal(alice.save(structuredClone(one)), false)
  assert.equal(alice.save(other), true)
  assert.deepEqual(brushPresets('a',storage).list(),[other,one])
  assert.deepEqual(brushPresets('b',storage).list(),[])
  const copy = alice.list()[0]!
  copy.brush.settings.size = 80
  assert.deepEqual(alice.list()[0],other)
  alice.remove(one)
  assert.deepEqual(alice.list(),[other])
  assert.throws(()=>alice.save({...one,brush:{...blue,tool:'erase'}}))
  assert.throws(()=>brushPresets('',storage).save(one))
  const broken={getItem:()=>'{',setItem:()=>{ throw Error('full') }}
  assert.throws(()=>brushPresets('a',broken).save(other))
})
