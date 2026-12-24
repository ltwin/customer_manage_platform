import test from 'node:test'
import assert from 'node:assert/strict'
import { refreshQueuedImage } from '../src/creative-canvas/editor/imageComposer.ts'
import { defaultBrush } from '../src/creative-image/state/brush.ts'
import { isBrushHint, withBrushColor } from '../src/creative-canvas/editor/brushHints.ts'
import { reloadDraft } from '../src/creative-canvas/editor/agentState.ts'
import { paintedBrushes } from '../src/creative-canvas/editor/agentBlocks.ts'
import { currentBrush, borrowTip, UsedBrushes } from '../src/creative-image/state/borrow.ts'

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

test('宿主只给成功、同文档同工具的回执分组，程序色带和亚像素直径标记为部分可用', () => {
  const used = new UsedBrushes()
  const settings = borrowTip(blue).tip
  for(let i=0;i<4;i++) used.record({tool:'brush',settings,color:blue.color!,mask:false})
  used.record({tool:'eraser',settings,color:blue.color!,mask:true})
  used.record({tool:'brush',settings:{...settings, size:.5,dynamics:{colors:[[0,0],[1,21]]}},color:'#000000',mask:false})
  const palette=used.receipt()
  assert.equal(palette.brush_hints!.length,3)
  assert.equal(palette.brush_partial,true)
  assert.equal(palette.brush_hints![2].settings.size,1)
  assert.equal(palette.brush_hints![2].color,undefined)
  const result={...palette,document_id:'d',written_revision:'3'}
  const task={run_id:'r',handle:'cctask_a',revision:'1',tool_key:'paint_image',tool_step_id:'s',state:'succeeded',result}
  const block={type:'tool',run_id:'r',payload_version:1,payload:{tool_key:'paint_image',step_id:'s',task}}
  const list=(b:unknown)=>paintedBrushes([b,b] as never,'r','d')
  assert.deepEqual(list(block),{hints:palette.brush_hints,partial:true})
  for(const fake of [{state:'failed'}, {run_id:'old'}, {tool_step_id:'other'}, {result:{...result,document_id:'other'}}])
    assert.deepEqual(list({...block,payload:{...block.payload,task:{...task,...fake}}}).hints,[])
  for (let size=1;size<=100;size++) used.record({tool:'brush',settings:{...settings,size},color:'#999999',mask:false})
  assert.equal(used.receipt().brush_hints!.length,16)
  assert.equal(used.receipt().brush_hints!.at(-1)?.settings.size,100)
})
