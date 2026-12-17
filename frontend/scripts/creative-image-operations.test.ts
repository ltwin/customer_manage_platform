import assert from 'node:assert/strict'
import test from 'node:test'
import {
  editOperationForTool,
  executeSelection,
  resolveToolShortcut,
  selectionCommandForShape,
  toolOperations,
} from '../src/creative-image/state/editOperations.ts'
import { IMAGE_SHORTCUTS, resolveImageShortcut, type ImageToolID } from '../src/creative-image/state/keymap.ts'
import {
  applySelection,
  type Selection,
  type SelectionCommand,
  type SelectSize,
} from '../src/creative-image/state/selection.ts'

const defaults = { marquee: 'rect', paint: 'bucket', tone: 'dodge' } as const
const alternate = { marquee: 'ellipse', paint: 'gradient', tone: 'burn' } as const

test('工具轨、分组和快捷键都指向对应的编辑动作', () => {
  // 预期映射独立于注册表，新增工具时必须同时补充试例。
  const cases = [
    ['v', 'move', 'translate'],
    ['T', 'transform', 'transform'],
    ['m', 'rect', 'select'],
    ['M', 'ellipse', 'select'],
    ['l', 'lasso', 'select'],
    ['c', 'crop', 'crop'],
    ['i', 'eyedropper', 'sample'],
    ['b', 'brush', 'brush'],
    ['e', 'eraser', 'erase'],
    ['g', 'bucket', 'bucket'],
    ['G', 'gradient', 'gradient'],
    ['o', 'dodge', 'dodge'],
    ['O', 'burn', 'burn'],
    ['h', 'hand', 'set_context'],
    ['z', 'zoom', 'set_context'],
  ] as const
  const tools = new Set<ImageToolID>()
  const shortcuts = new Set<string>()
  for (const [key, tool, op] of cases) {
    const action = resolveImageShortcut(
      { key, shiftKey: key === key.toUpperCase(), ctrlKey: false, metaKey: false, altKey: false },
      { hasActiveModalMode: false },
    )
    assert.ok(action)
    assert.equal(resolveToolShortcut(action, defaults), tool)
    assert.equal(editOperationForTool(tool), op)
    tools.add(tool)
    shortcuts.add(action)
  }
  assert.equal(tools.size, cases.length)
  assert.deepEqual(tools, new Set(Object.keys(toolOperations)))
  for (const { action } of IMAGE_SHORTCUTS) {
    if (action.startsWith('tool:')) assert.ok(shortcuts.has(action), action)
  }
})

test('工具组跟随各自的上次选择，切换不污染别的上下文', () => {
  for (const group of ['marquee', 'paint', 'tone'] as const) {
    assert.equal(resolveToolShortcut(`tool:${group}`, alternate), alternate[group])
    assert.equal(resolveToolShortcut(`tool:next-${group}`, alternate), defaults[group])
    assert.equal(resolveToolShortcut(`tool:${group}`, defaults), defaults[group])
  }
  assert.equal(resolveToolShortcut('edit:undo', defaults), null)
  assert.equal(resolveToolShortcut('paint:fill', defaults), null)
  for (const tool of ['moveLayer', 'constructor', '__proto__', '', null, ['brush']]) {
    assert.throws(() => editOperationForTool(tool), /工具/)
  }
})

const size = { width: 520, height: 18 }
const rect = { x: 507, y: -1, width: 11, height: 14 }
const corners = [{ x: 507, y: -1 }, { x: 518, y: 13 }]
const path = [{ x: 510, y: 2 }, { x: 517, y: 4 }, { x: 516, y: 12 }, { x: 507, y: 10 }]
const worker = {
  async select(old: Selection | null, canvas: SelectSize, command: SelectionCommand) {
    return applySelection(old, canvas, command)
  },
}

test('跨块选框、套索与羽化，固定指令和手工手势得到相同覆盖度', async () => {
  const base = applySelection(null, size, {
    type: 'draw', op: 'replace', feather: 1, shape: { kind: 'rect', points: path.slice(0, 2) },
  })
  const original = structuredClone(base)
  for (const kind of ['rect', 'ellipse', 'lasso'] as const) {
    const points = kind === 'lasso' ? path : corners
    for (const mode of ['replace', 'add', 'subtract', 'intersect'] as const) {
      const manual: SelectionCommand = { type: 'draw', op: mode, shape: { kind, points }, feather: 2 }
      const fixed = selectionCommandForShape({
        op: 'select', shape: kind, mode, feather: 2,
        ...(kind === 'lasso' ? { points } : { rect }),
      })
      assert.deepEqual(fixed, manual)
      const expected = applySelection(base, size, manual)
      assert.deepEqual(await executeSelection(worker, base, size, fixed), expected)
      assert.deepEqual(await executeSelection(worker, base, size, manual), expected)
    }
  }
  const soften = { type: 'feather', radius: 3 } as const
  assert.deepEqual(await executeSelection(worker, base, size, soften), applySelection(base, size, soften))
  assert.deepEqual(base, original)
})

test('取消选区与零覆盖不同，旧画幅、非法输入和中断不能产生选区', async () => {
  const input = { op: 'select', shape: 'rect', rect, mode: 'replace' }
  const first = await executeSelection(worker, null, size, selectionCommandForShape(input))
  assert.equal(first.max, 255)
  assert.throws(() => selectionCommandForShape(Object.create(input)), /选区/)
  const empty = await executeSelection(worker, first, size, selectionCommandForShape({ ...input, mode: 'subtract' }))
  assert.equal(empty.max, 0)
  const calls: (Selection | null)[] = []
  const spy = { ...worker, async select(old: Selection | null) { calls.push(old); return first } }
  await executeSelection(spy, empty, size, { type: 'invert' })
  await executeSelection(spy, first, size, selectionCommandForShape(input))
  assert.deepEqual(calls, [empty, null])
  await assert.rejects(executeSelection(spy, null, size, { type: 'invert' }), /选区/)
  await assert.rejects(executeSelection(spy, first, { ...size, width: 519 }, { type: 'invert' }), /画幅/)
  await assert.rejects(executeSelection(spy, first, size, { type: 'all' }, AbortSignal.abort()), { name: 'AbortError' })
  assert.equal(calls.length, 2)
  const controller = new AbortController()
  const late = { async select() { controller.abort(); return first } }
  await assert.rejects(executeSelection(late, first, size, { type: 'all' }, controller.signal), { name: 'AbortError' })
  for (const patch of [
    { op: 'brush' }, { shape: 'circle' }, { mode: 'or' }, { mode: null }, { layer_id: 'other' },
    { feather: NaN }, { feather: null }, { feather: -1 }, { feather: 251 }, { points: path },
    { rect: { ...rect, width: 0 } }, { rect: { ...rect, y: Infinity } }, { rect: { ...rect, width: '1' } },
  ]) assert.throws(() => selectionCommandForShape({ ...input, ...patch }), /选区/)
  for (const points of [[], path.slice(0, 2), [{ x: NaN, y: 1 }, ...path], [null, ...path]]) {
    assert.throws(() => selectionCommandForShape({ op: 'select', shape: 'lasso', points, mode: 'add' }), /选区/)
  }
})
