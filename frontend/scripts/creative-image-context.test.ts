import assert from 'node:assert/strict'
import test from 'node:test'
import type { ImageState } from '../src/creative-image/api.ts'
import { defaultAdjustment } from '../src/creative-image/state/adjustment.ts'
import { defaultBrush } from '../src/creative-image/state/brush.ts'
import { RunEditContext } from '../src/creative-image/state/editContext.ts'
import { SharedSelection } from '../src/creative-image/state/editRegion.ts'
import { coverageAt, applySelection, type SelectionCommand, type Selection, type SelectSize } from '../src/creative-image/state/selection.ts'

const canvas = { width: 80, height: 60, color_space: 'srgb8', ppi: 72 } as const
const base = {
  id: 'skin', order: 0, name: '人物', kind: 'pixel', visible: true, blend_mode: 'normal', parent_id: null,
  opacity: 1, fill_opacity: 1, locked_position: false, locked_all: false, color_tag: 'none',
  offset_x: 0, offset_y: 0, pixel_bounds: { x: 0, y: 0, width: 0, height: 0 },
} as const
const doc: ImageState = { schema_version: 1, canvas, layers: [
  base,
  { ...base, id: 'bg', order: 1, mask: { default_fill: 'white', enabled: true, density: 1, feather: 0 } },
  { ...base, id: 'effect', order: 2, kind: 'adjustment', adjustment: defaultAdjustment('curves') },
] }
const scope = { account: 'A', document: 'D', run: 'R' }
const worker = {
  async select(old: Selection | null, size: SelectSize, command: SelectionCommand) {
    return applySelection(old, size, command)
  },
}

test('不同账号、文档和运行不能交叉读写，状态脱离人工引用，过期重试不改变选择', () => {
  const a = new RunEditContext(scope, { writable: true })
  const b = new RunEditContext({ ...scope, run: 'other' })
  const start = a.token
  const manual = {
    ids: ['bg'], face: 'mask', tool: 'dodge', foreground: '#214262', background: '#aaddef',
    viewport: { panX: 4, panY: -3, zoom: 2 }, brush: defaultBrush('dodge'),
  } as const
  const before = b.snapshot(b.token)
  const next = a.update(start, doc, manual)
  manual.brush.size = 40
  const snapshot = a.snapshot(next)
  assert.equal(snapshot.face, 'mask')
  assert.deepEqual(snapshot.viewport, manual.viewport)
  assert.equal(snapshot.brushes.dodge.size, 160)
  assert.equal(snapshot.foreground, manual.foreground)
  snapshot.ids.length = 0
  assert.deepEqual(a.snapshot(next).ids, ['bg'])
  assert.deepEqual(b.snapshot(b.token), before)
  for (const bad of [start, { ...next, account: 'other' }, { ...next, document: 'other' }, { ...next, run: 'other' }]) {
    assert.throws(() => a.snapshot(bad))
    assert.throws(() => a.update(bad, doc, { ids: ['skin'] }))
  }
  for (const patch of [
    { ids: ['skin'], face: 'mask' as const }, { ids: ['missing'] }, { ids: ['skin', 'skin'] },
    { foreground: '#21' }, { viewport: { panX: 3, panY: 0, zoom: 0 } }, { brush: { ...manual.brush, size: -1 } },
  ]) assert.throws(() => a.update(next, doc, patch))
  assert.deepEqual(a.token, next)
  a.close()
  assert.throws(() => a.snapshot(next))
  assert.deepEqual(b.snapshot(b.token), before)
})

test('并发计算只采用当前版本。迟到、取消和撤销重做均不串入其他会话', async () => {
  const ctx = new RunEditContext(scope, { writable: true })
  const initial = ctx.token
  let finish!: (selection: Selection) => void
  const pending = new Promise<Selection>(resolve => { finish = resolve })
  const delayed = ctx.select(initial, doc, { type: 'all' }, { select: () => pending })
  const t1 = await ctx.select(initial, doc, { type: 'draw', shape: {
    kind: 'rect', points: [{ x: 3, y: 4 }, { x: 60, y: 14 }],
  }, op: 'replace', feather: 2 }, worker)
  finish(applySelection(null, canvas, { type: 'all' }))
  await assert.rejects(delayed, /过期/)
  const saved = ctx.selection(t1)!
  assert.ok(saved.tiles.size)
  const t2 = await ctx.select(t1, doc, null, worker)
  saved.tiles.clear()
  const t3 = ctx.stepSelection(t2, doc, false)
  assert.ok(ctx.selection(t3)!.tiles.size)
  const t4 = ctx.stepSelection(t3, doc, true)
  assert.equal(ctx.selection(t4), null)
  assert.throws(() => ctx.stepSelection(t4, { ...doc, canvas: { ...canvas, width: 100 } }, false), /画幅/)
  await assert.rejects(ctx.select(t4, doc, { type: 'all' }, worker, AbortSignal.abort()), { name: 'AbortError' })
  assert.deepEqual(ctx.token, t4)
  assert.ok(ctx.selection(ctx.stepSelection(t4, doc, false)))
})

test('固定曲线和笔迹只产生独立候选，针对错误面、无效笔尖和过时选层拒绝执行', () => {
  const ctx = new RunEditContext(scope, { writable: true })
  const token = ctx.update(ctx.token, doc, { ids: ['effect'] })
  const curve = defaultAdjustment('curves')
  curve.settings.rgb[1]![1] = 120
  const plan = ctx.adjust(token, doc, curve)
  curve.settings.rgb[1]![1] = 3
  assert.notDeepEqual(plan.after.layers[2], doc.layers[2])
  assert.deepEqual(doc.layers[2]?.adjustment, defaultAdjustment('curves'))
  assert.throws(() => ctx.adjust(token, doc, defaultAdjustment('levels')))
  const point = { x: 10, y: 2, time: 3, pressure: 0.5 }
  assert.throws(() => ctx.stroke(token, doc, [point]))
  const tip = { ...defaultBrush('brush'), hardness: 0, pressureOpacity: true }
  const ready = ctx.update(token, doc, { ids: ['skin'], tool: 'brush', brush: tip, foreground: '#fffabc' })
  const stroke = ctx.stroke(ready, doc, [point])
  assert.equal(stroke.options.color, '#fffabc')
  assert.equal(stroke.options.settings.hardness, 0)
  assert.equal(stroke.points[0]?.pressure, 0.5)
  assert.deepEqual(stroke.writes, ['layer:skin:pixels'])
  assert.throws(() => ctx.stroke(ready, doc, []))
  assert.throws(() => ctx.stroke(ready, doc, [{ ...point, pressure: NaN }]))
  assert.throws(() => ctx.stroke(ready, doc, [point, { ...point, time: 1 }]))
  assert.throws(() => ctx.stroke(ready, { ...doc, layers: [] }, [point]))
  assert.throws(() => ctx.stroke(ready, { ...doc, layers: [{ ...base, locked_pixels: true }] }, [point]))
  const mask = ctx.update(ready, doc, { ids: ['bg'], face: 'mask', tool: 'eraser' })
  assert.equal(ctx.stroke(mask, doc, [point]).options.mask, true)
  assert.throws(() => ctx.stroke(ready, doc, [point]))
})

test('分享的羽化选区独立冻结，重复选择不乘两遍，取消选区和切换目标不能扩权', async () => {
  const shape = { type: 'draw', shape: { kind: 'rect', points: [{ x: 8, y: 10 }, { x: 60, y: 42 }] },
    feather: 3, op: 'replace' } as const
  const command = { ...shape, shape: { ...shape.shape, points: [...shape.shape.points] } }
  const manual = applySelection(null, canvas, command)
  const original = structuredClone(manual)
  const share = new SharedSelection({ account: 'A', document: 'D', revision: '1', canvasID: 'canvas',
    nodeID: 'node', sessionID: 'sender', layerID: 'skin', face: 'image' }, doc, manual)
  const pen = [{ x: 18, y: 11, pressure: 1, time: 1 }]
  manual.tiles.clear()
  const ctx = new RunEditContext(scope, { writable: true, shared: share })
  const brush = ctx.update(ctx.token, doc, { ids: ['skin'], tool: 'brush' })
  const same = await ctx.select(brush, doc, command, worker)
  const full = await ctx.select(same, doc, { type: 'all' }, worker)
  assert.deepEqual(ctx.stroke(full, doc, pen).selection, original)
  const cleared = await ctx.select(full, doc, null, worker)
  assert.deepEqual(ctx.stroke(cleared, doc, pen).selection, original)
  const fill = ctx.plan(cleared, doc, { op: 'fill', id: 'skin', face: 'image' })
  assert.deepEqual(fill.selection, original)
  assert.throws(() => ctx.plan(cleared, doc, { op: 'fill', id: 'bg', face: 'image' }), /范围/)
  assert.throws(() => ctx.plan(cleared, doc, { op: 'update_layers', layers: [{ id: 'bg', opacity: 0 }] }), /范围/)
  assert.throws(() => ctx.plan(cleared, doc, { op: 'crop', discardPixels: true }), /范围/)
  assert.throws(() => ctx.plan(cleared, doc, { op: 'paint_image' }, { background: true }), /范围/)
  assert.throws(() => new RunEditContext({ ...scope, run: 'different' }, { shared: share }), /不匹配/)
  assert.throws(() => share.changeUsage('reference'), /不能更改/)
  const repeated = await ctx.select(ctx.token, doc, command, worker)
  assert.deepEqual(ctx.stroke(repeated, doc, pen).selection, original)
  const subtract = await ctx.select(repeated, doc, { type: 'invert' }, worker)
  const limited = ctx.stroke(subtract, doc, pen).selection
  for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
    const v = coverageAt(original, x, y)
    assert.equal(coverageAt(limited, x, y), Math.min(v, 255 - v))
  }
  const old = ctx.stepSelection(subtract, doc, false)
  assert.deepEqual(ctx.stroke(old, doc, pen).selection, original)
  const moved = { ...doc, layers: [{ ...base, offset_x: -10 }] }
  assert.throws(() => ctx.stroke(old, moved, pen), /位置/)
  const other = ctx.update(old, doc, { ids: ['bg'] })
  assert.throws(() => ctx.stroke(other, doc, pen), /范围/)
  const adj = ctx.update(other, doc, { ids: ['effect'] })
  assert.throws(() => ctx.adjust(adj, doc, defaultAdjustment('curves')), /范围/)
  assert.throws(() => new RunEditContext({ ...scope, document: 'bad' }, { shared: share }))
})

test('红膜和灰度表达原始覆盖，空范围不退化为整图，分享前可移除或指定参考用途', async () => {
  const selection = applySelection(null, canvas, { type: 'all' })
  const binding = { account: 'A', document: 'D', revision: '8', layerID: 'skin', face: 'image',
    canvasID: 'canvas', nodeID: 'node', sessionID: 'sender' } as const
  const empty = applySelection(selection, canvas, { type: 'invert' })
  const shared = new SharedSelection(binding, doc, empty)
  assert.deepEqual([...shared.preview('red', 1).pixels], [255, 0, 0, 128])
  assert.deepEqual([...shared.preview('gray', 1).pixels], [0, 0, 0, 255])
  const ctx = new RunEditContext(scope, { writable: true, shared })
  const point = [{ x: 1, y: 1, pressure: 1, time: 1 }]
  const token = ctx.update(ctx.token, doc, { ids: ['skin'], tool: 'brush' })
  assert.throws(() => ctx.stroke(token, doc, point), /选区为空/)
  const ref = new SharedSelection(binding, doc, empty, 'reference')
  const unrestricted = new RunEditContext(scope, { writable: true, shared: ref })
  const ready = unrestricted.update(unrestricted.token, doc, { ids: ['bg'], tool: 'brush' })
  const cleared = await unrestricted.select(ready, doc, null, worker)
  assert.equal(unrestricted.stroke(cleared, doc, point).selection, null)
  shared.remove()
  assert.throws(() => shared.preview('gray', 1), /移除/)
  assert.throws(() => new RunEditContext(scope, { writable: true, shared }))
})

test('关闭会话取消在途计算，已撤销写权限不再生成候选', async () => {
  const ctx = new RunEditContext(scope, { writable: false })
  const token = ctx.update(ctx.token, doc, { ids: ['skin'], tool: 'brush' })
  assert.throws(() => ctx.stroke(token, doc, [{ x: 1, y: 2, time: 0, pressure: 1 }]), /只读/)
  const pending = ctx.select(token, doc, { type: 'all' }, worker)
  ctx.close()
  await assert.rejects(pending)
})

test('回放时旧图层或蒙版已删除，保留工具和限定选区，允许重新指定目标', () => {
  const coverage = applySelection(null, canvas, { type: 'all' })
  for (const layers of [[base], [base, { ...base, id: 'bg', order: 1 }]]) {
    const current = { ...doc, layers }
    const shared = new SharedSelection({ ...scope, revision: '1', layerID: 'skin', face: 'image',
      canvasID: 'canvas', nodeID: 'node', sessionID: 'sender' }, doc, coverage)
    const ctx = new RunEditContext(scope, { writable: true, shared })
    const old = { ids: ['bg'], face: 'mask', foreground: '#223344', tool: 'brush' } as const
    assert.throws(() => ctx.update(ctx.token, current, old))
    for (let retry = 0; retry < 2; retry++) {
      const stale = ctx.update(ctx.token, current, old, 'replay')
      assert.deepEqual(ctx.snapshot(stale).ids, [])
      assert.equal(ctx.snapshot(stale).foreground, '#223344')
      assert.throws(() => ctx.stroke(stale, current, [{ x: 1, y: 1, time: 1, pressure: 1 }]), /唯一/)
      const next = ctx.update(stale, current, { ids: ['skin'] })
      assert.deepEqual(ctx.stroke(next, current, [{ x: 1, y: 1, time: 1, pressure: 1 }]).selection, coverage)
      assert.throws(() => ctx.plan(next, current, { op: 'fill', id: 'bg', face: 'image' }))
    }
    ctx.close()
  }
})

test('精细画擦保留程序零压和省略压力，按笔冻结轨迹，不污染下一笔和旧任务', () => {
  const ctx = new RunEditContext(scope, { writable: true })
  const tip = { ...defaultBrush('brush'), pressureSize: true, size: 40 }
  const path = [{ x: 1, y: 2, time: 5, pressure: 0.5 }, { x: 8, y: 2, time: 5, pressure: 0 }]
  const legacy = ctx.update(ctx.token, doc, { ids: ['skin'], tool: 'brush', brush: tip })
  assert.equal(ctx.stroke(legacy, doc, path).points.at(-1)?.pressure, 0.5)
  tip.preset.version = 2
  const fine = ctx.update(ctx.token, doc, { brush: tip })
  const profile = { start_px: 8, width: [[0, 0], [0.4, 100], [1, 0]] as [number, number][] }
  const step = ctx.stroke(fine, doc, [...path, { x: 9, y: 2, time: 7 }], profile)
  assert.deepEqual(step.points.map(p => p.pressure), [0.5, 0, 1])
  profile.width[1]![1] = 2
  assert.equal(step.options.settings.dynamics?.width?.[1]?.[1], 100)
  assert.equal(ctx.stroke(fine, doc, path).options.settings.dynamics, undefined)
  assert.equal(ctx.stroke(fine, doc, path).options.settings.size, 40)
  assert.throws(() => ctx.stroke(fine, doc, [{ ...path[0]!, pressure: -0.5 }]))
  assert.throws(() => ctx.stroke(fine, doc, [path[0]!, { ...path[1]!, time: 4 }]))
  assert.throws(() => ctx.stroke(fine, doc, [{ ...path[0]!, x: Infinity }]))
  ctx.close()
})

test('同面连续画擦只冻结一次选区，后续笔仍检查目标和锁', () => {
  const coverage = applySelection(null, canvas, { type: 'all' })
  const shared = new SharedSelection({ ...scope, revision: '1', layerID: 'skin', face: 'image',
    canvasID: 'canvas', nodeID: 'node', sessionID: 'sender' }, doc, coverage, 'limited')
  const ctx = new RunEditContext(scope, { writable: true, shared })
  const samples = [{ x: 4, y: 5, pressure: 1, time: 0 }]
  const token = ctx.update(ctx.token, doc, { tool: 'brush', ids: ['skin'] })
  const selections = new WeakMap<Selection, Selection>()
  const first = ctx.stroke(token, doc, samples, undefined, selections)
  assert.deepEqual(first.selection, coverage)
  assert.notEqual(first.selection, coverage)
  for (let i = 1; i < 40; i++) assert.equal(ctx.stroke(token, doc, samples, undefined, selections).selection, first.selection)
  const locked = { ...doc, layers: [{ ...base, locked_pixels: true }] }
  assert.throws(() => ctx.stroke(token, locked, samples, undefined, selections))
  ctx.close()
})
