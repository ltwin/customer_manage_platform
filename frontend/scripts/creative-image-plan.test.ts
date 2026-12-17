import assert from 'node:assert/strict'
import test from 'node:test'
import type { ImageLayer, ImageState } from '../src/creative-image/api.ts'
import { PIXEL_BLEND_MODES } from '../src/creative-image/engine/blendModes.ts'
import { defaultAdjustment, type AdjustmentType } from '../src/creative-image/state/adjustment.ts'
import { applyImageOps } from '../src/creative-image/state/apply.ts'
import { planLayerEdit, type LayerEdit } from '../src/creative-image/state/editPlan.ts'
import { applySelection } from '../src/creative-image/state/selection.ts'

import { editCatalog, preflightEdit, type EditRequest } from '../src/creative-image/state/editCatalog.ts'
import { toolOperations } from '../src/creative-image/state/editOperations.ts'

const canvas = { width: 32, height: 18, color_space: 'srgb8', ppi: 72 } as const
const mask = { default_fill: 'white', enabled: true, feather: 0, density: 1 } as const
const layer = (id: string, order: number, patch: Partial<ImageLayer> = {}): ImageLayer => ({
  id, order, name: id, kind: 'pixel', visible: true, blend_mode: 'normal', parent_id: null,
  opacity: 1, fill_opacity: 1, locked_position: false, locked_all: false, color_tag: 'none',
  offset_x: 0, offset_y: 0, pixel_bounds: { x: 0, y: 0, width: 0, height: 0 }, ...patch,
})
const group = layer('g', 3, { kind: 'group', blend_mode: 'pass_through' })
const doc: ImageState = {
  schema_version: 1, canvas, layers: [
    layer('a', 0, { mask }), layer('b', 1), group, layer('c', 0, { parent_id: 'g' }),
  ],
}
const plan = (input: LayerEdit, state = doc) => {
  let id = 0
  return planLayerEdit(state, input, () => 'new' + id++)
}

test('手工图层操作与固定指令复用插入、拖放、编组、解组和递归复制删除', () => {
  const before = structuredClone(doc)
  const positive: LayerEdit[] = [
    { op: 'add_layers', layer: layer('p', 0), anchor: 'b' },
    { op: 'update_layers', layers: [{ id: 'b', name: '新名字', clipped: true }] },
    { op: 'translate', ids: ['a'], dx: -4, dy: 3 },
    { op: 'reparent_layers', ids: ['b'], destination: { id: 'g', position: 'inside' } },
    { op: 'group', ids: ['a', 'b'], group: { ...group, id: 'new' } },
    { op: 'ungroup', id: 'g' },
    { op: 'duplicate_layers', id: 'g' },
    { op: 'remove_layers', ids: ['g'] },
    { op: 'mask', id: 'b', mask },
    { op: 'mask', id: 'a', mask: null },
  ]
  for (const action of positive) {
    const p = plan(action)
    assert.ok(p.ops.length > 0)
    assert.notDeepEqual(p.after, before)
    assert.deepEqual(p.after, applyImageOps(doc, p.ops))
    assert.ok(p.writes.length)
    assert.throws(() => plan(action, { ...doc, layers: [] }), /图层|目标/)
  }
  const copy = plan({ op: 'duplicate_layers', id: 'g' })
  assert.equal(copy.after.layers.at(-1)?.parent_id, 'new0')
  assert.ok(copy.reads.includes('layer:c:pixels'))
  assert.ok(!copy.writes.includes('layer:c:pixels'))
  assert.ok(copy.writes.includes('layer:new1:pixels'))
  const remove = plan({ op: 'remove_layers', ids: ['g'] })
  assert.deepEqual(remove.after.layers.map(l => l.id), ['a', 'b'])
  assert.ok(remove.writes.includes('layer:c:pixels'))
  assert.equal(plan({ op: 'translate', ids: ['g'], dx: 2, dy: 0 }).after.layers.at(-1)?.offset_x, 2)
  assert.equal(plan({ op: 'reparent_layers', ids: ['a'], destination: 'bottom' }).ops.length, 0)
  assert.deepEqual(doc, before)
})

test('属性、蒙版、锁、剪贴和祖先检查先于投影，不允许半成功', () => {
  for (const patch of [
    { opacity: -1 }, { fill_opacity: NaN }, { color_tag: 'violet' }, { blend_mode: 'pass_through' },
    { locked_all: 1 }, { mask_properties: { density: 2 } }, { mask_properties: { feather: 251 } },
    { mask_properties: { manifest_root_id: 'unsafe' } }, { transform_source: {} }, { clipped: true },
    { adjustment: defaultAdjustment('curves') }, { name: ' ' }, {},
  ]) {
    assert.throws(() => plan({ op: 'update_layers', layers: [{ id: 'a', ...patch }] } as LayerEdit))
  }
  for (const { id } of PIXEL_BLEND_MODES) {
    assert.equal(plan({ op: 'update_layers', layers: [{ id: 'a', blend_mode: id }] }).after.layers[0]?.blend_mode, id)
  }
  const params = plan({ op: 'update_layers', layers: [{ id: 'a', mask_properties: { feather: 250, enabled: false } }] })
  assert.deepEqual(params.writes, ['layer:a'])
  const locked = { ...doc, layers: doc.layers.map(l => l.id === 'g' ? { ...l, locked_all: true } : l) }
  assert.throws(() => plan({ op: 'update_layers', layers: [{ id: 'a', opacity: 0.2 }, { id: 'c', name: 'locked' }] }, locked), /锁/)
  assert.throws(() => plan({ op: 'translate', ids: ['g'], dx: 2, dy: 3 }, locked), /锁/)
  assert.throws(() => plan({ op: 'update_layers', layers: [{ id: 'g', locked_all: false, name: 'x' }] }, locked))
  assert.equal(plan({ op: 'update_layers', layers: [{ id: 'g', locked_all: false }] }, locked).after.layers[2]?.locked_all, false)
  const clipped = plan({ op: 'update_layers', layers: [{ id: 'b', clipped: true }] }).after
  assert.throws(() => plan({ op: 'remove_layers', ids: ['a'] }, clipped), /剪贴/)
  assert.throws(() => plan({ op: 'duplicate_layers', id: 'g' }, { ...doc, layers: [...doc.layers, layer('lock', 1, { parent_id: 'g', locked_all: true })] }), /锁/)
  assert.throws(() => plan({ op: 'add_layers', layer: group, anchor: null }))
  assert.throws(() => plan({ op: 'mask', id: 'a', mask }), /蒙版/)
  assert.throws(() => plan({ op: 'mask', id: 'b', mask: null }), /蒙版/)
  assert.throws(() => plan({ op: 'reparent_layers', ids: ['g'], destination: { id: 'c', position: 'inside' } }))
  assert.equal(doc.layers[0]?.opacity, 1)
})

const adjustments = [
  'curves', 'levels', 'hue_saturation', 'brightness_contrast', 'color_balance', 'exposure', 'vibrance',
  'clarity_dehaze', 'grain', 'black_white', 'photo_filter', 'channel_mixer', 'color_lookup',
  'selective_color', 'invert', 'posterize', 'threshold', 'gradient_map',
] as const satisfies readonly AdjustmentType[]

test('全部调整只接受目标类型及有效参数，蒙版保留', () => {
  for (const type of adjustments) {
    const adjustment = defaultAdjustment(type)
    const target = layer('effect', 1, { kind: 'adjustment', adjustment, mask })
    const state = { ...doc, layers: [doc.layers[0]!, target] }
    const update = (value: typeof adjustment) =>
      plan({ op: 'update_layers', layers: [{ id: 'effect', adjustment: value }] }, state)
    assert.deepEqual(update(adjustment).after.layers[1], target)
    assert.throws(() => update(defaultAdjustment(type === 'curves' ? 'invert' : 'curves')))
    assert.throws(() => update({ ...adjustment, version: 0 } as unknown as typeof adjustment))
  }
})

const source = {
  ...doc, layers: [{ ...doc.layers[0]!, manifest_root_id: 'source' }, doc.layers[1]!, group, doc.layers[3]!],
}
const allowed = { writable: true, selection: null, background: false }
const examples: EditRequest[] = [
  { op: 'set_context' }, { op: 'select' }, { op: 'sample', id: 'a', face: 'image' },
  { op: 'rename' }, { op: 'place' }, { op: 'crop' }, { op: 'resize_canvas' },
  { op: 'translate', ids: ['a'], dx: 3, dy: -2 },
  { op: 'add_layers', layer: layer('d', 0), anchor: 'b' },
  { op: 'update_layers', layers: [{ id: 'a', opacity: 0.5 }] },
  { op: 'duplicate_layers', id: 'a' }, { op: 'remove_layers', ids: ['g'] },
  { op: 'reparent_layers', ids: ['a'], destination: 'top' },
  { op: 'group', group: { ...group, id: 'fresh' }, ids: ['a', 'b'] }, { op: 'ungroup', id: 'g' },
  { op: 'merge', ids: ['b'] }, { op: 'mask', id: 'b', mask },
  { op: 'apply_mask', id: 'a' }, { op: 'load_mask', id: 'a' },
  { op: 'transform', id: 'a' }, { op: 'copy_selection', id: 'a', face: 'image' },
  ...(['brush', 'erase', 'dodge', 'burn', 'fill', 'bucket', 'gradient', 'invert'] as const)
    .map(op => ({ op, id: 'a', face: 'image' as const })),
  { op: 'repaint', id: 'a' }, { op: 'paint_image' }, { op: 'inspect_image' }, { op: 'export_image' },
]

test('助手入口逐项核对操作、作用面、背景运行和只读限制', () => {
  const covered = new Set(examples.map(x => x.op))
  assert.deepEqual(new Set(Object.keys(editCatalog)), covered)
  for (const op of Object.values(toolOperations)) assert.ok(covered.has(op))
  for (const req of examples) {
    const check = (opts = allowed) => preflightEdit(source, req,
      req.op === 'copy_selection' ? { ...opts, selection: applySelection(null, canvas, { type: 'all' }) } : opts, () => 'fresh-id')
    const result = check()
    const rule = editCatalog[req.op]
    assert.ok(rule.input && rule.target && rule.output && rule.lock && rule.executor)
    assert.ok(result.reads.length, req.op)
    if (rule.output === 'document') {
      assert.ok(result.writes.length, req.op)
      assert.throws(() => check({ ...allowed, writable: false }), /只读/)
    }
    if (!rule.background) assert.throws(() => check({ ...allowed, background: true }), /后台/)
    else assert.doesNotThrow(() => check({ ...allowed, background: true }))
  }
  assert.throws(() => preflightEdit(source, { op: 'edit:undo' } as unknown as EditRequest, allowed, () => ''), /操作/)
})

test('像素、蒙版分开检查，软笔只写目标面，隐藏和被锁定的祖先阻断写入', () => {
  const empty = applySelection(applySelection(null, canvas, { type: 'all' }), canvas, { type: 'invert' })
  const locked = { ...source, layers: source.layers.map(l => ({ ...l, locked_pixels: l.kind === 'pixel' })) }
  const run = (req: EditRequest, state: ImageState = source, selection: typeof empty | null = null) =>
    preflightEdit(state, req, { ...allowed, selection }, () => 'new')
  for (const op of ['brush', 'erase', 'dodge', 'burn', 'fill', 'bucket', 'gradient', 'invert'] as const) {
    const req = { op, id: 'a', face: 'image' as const }
    assert.deepEqual(run(req).writes, ['layer:a:pixels'])
    assert.throws(() => run(req, locked), /锁定/)
    assert.throws(() => run(req, doc, empty), /选区/)
    assert.throws(() => run({ ...req, id: 'g' }), /像素/)
    assert.throws(() => run({ ...req, id: 'b', face: 'mask' }), /蒙版/)
    assert.deepEqual(run({ ...req, face: 'mask' }, locked).writes, ['layer:a:mask'])
  }
  const copy = { op: 'copy_selection', id: 'a', face: 'image' } as const
  const all = applySelection(null, canvas, { type: 'all' })
  assert.throws(() => run(copy), /选区/)
  assert.throws(() => run(copy, source, empty), /选区/)
  assert.throws(() => run({ ...copy, face: 'mask' }, source, all), /选区/)
  assert.deepEqual(run(copy, locked, all).writes, ['layers'])
  const lockedGroup = { ...doc, layers: doc.layers.map(l => l.id === 'g' ? { ...l, locked_all: true } : l) }
  for (const op of ['fill', 'bucket', 'gradient', 'invert', 'copy_selection'] as const)
    assert.throws(() => run({ op, id: 'c', face: 'image' }, lockedGroup, all), /锁定/)
  const stroke = { op: 'brush', id: 'c', face: 'image' } as const
  assert.ok(run(stroke).reads.includes('layer:g'))
  for (const patch of [{ locked_all: true }, { visible: false }]) {
    assert.throws(() => run(stroke, { ...doc, layers: doc.layers.map(l => l.id === 'g' ? { ...l, ...patch } : l) }))
  }
  assert.throws(() => run({ op: 'merge', ids: ['a'] }))
  assert.throws(() => run({ op: 'transform', id: 'b' }))
  assert.throws(() => run({ op: 'apply_mask', id: 'b' }))
  assert.equal(run({ op: 'merge', ids: ['b'] }).destructive, true)
  assert.equal(run({ op: 'mask', id: 'a', mask: null }).destructive, true)
  assert.deepEqual(run({ op: 'transform', id: 'a' }).writes.sort(), ['layer:a', 'layer:a:mask', 'layer:a:pixels'])
})

// 独立于执行器的人工入口清单。工具分组由 operations 用例遍历，以下覆盖其余快捷键。
type Shortcut = import('../src/creative-image/state/keymap.ts').ImageShortcutAction
const shortcuts = {
  'selection:all': 'select', 'selection:none': 'select', 'selection:invert': 'select',
  'paint:swap': 'set_context', 'paint:reset': 'set_context', 'paint:fill': 'fill',
  'brush:smaller': 'set_context', 'brush:larger': 'set_context', 'brush:softer': 'set_context',
  'brush:harder': 'set_context', 'brush:percent': 'set_context',
  'layer:nudge': 'translate', 'layer:opacity': 'update_layers', 'layer:new': 'add_layers',
  'layer:new-dialog': 'add_layers', 'layer:clip': 'update_layers', 'layer:duplicate': 'duplicate_layers',
  'layer:merge': 'merge', 'layer:merge-visible': 'merge', 'layer:group': 'group', 'layer:ungroup': 'ungroup',
  'layer:up': 'reparent_layers', 'layer:down': 'reparent_layers', 'layer:top': 'reparent_layers',
  'layer:bottom': 'reparent_layers', 'layer:previous': 'set_context', 'layer:next': 'set_context',
  'layer:mask': 'set_context', 'layer:image': 'set_context',
  'paint:invert': 'invert', 'paint:foreground': 'fill', 'paint:background': 'fill',
  'view:fit': 'set_context', 'view:actual': 'set_context', 'view:zoom-in': 'set_context', 'view:zoom-out': 'set_context',
  'edit:undo': null, 'edit:redo': null, 'doc:save': null, 'doc:close': null, 'mode:commit': null, 'mode:cancel': null,
} as const satisfies Record<Exclude<Shortcut, `tool:${string}`>, EditRequest['op'] | null>

test('快捷键、图层菜单与蒙版菜单均有固定指令，私人历史和窗口命令不向助手开放', () => {
  const menu = {
    layer: ['add_layers', 'place', 'duplicate_layers', 'copy_selection', 'invert', 'remove_layers', 'update_layers',
      'set_context', 'mask', 'group', 'ungroup', 'merge'],
    mask: ['update_layers', 'mask', 'apply_mask', 'load_mask', 'invert', 'set_context'],
    properties: ['translate', 'transform', 'crop', 'resize_canvas', 'repaint', 'update_layers'],
  } as const
  const exercised = new Set<string>(examples.map(x => x.op))
  for (const op of [...Object.values(shortcuts), ...Object.values(menu).flat()]) {
    if (op !== null) assert.ok(exercised.has(op), op)
  }
  for (const [key, op] of Object.entries(shortcuts)) if (op === null) assert.ok(!Object.hasOwn(editCatalog, key))
})
