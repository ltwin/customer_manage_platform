import test from 'node:test'
import assert from 'node:assert/strict'
import {
  applySelection,
  coverageAt,
  combineCoverage,
  operationForKeys,
  selectionBox,
  type Selection,
  type SelectShape,
} from '../src/creative-image/state/selection.ts'

const canvas = { width: 1025, height: 510 }
const shape: SelectShape = {
  kind: 'rect',
  points: [
    { x: 510, y: -50 },
    { x: 1026, y: 300 },
  ],
}
const select = (
  previous: Selection | null = null,
  op: 'add' | 'subtract' | 'intersect' | 'replace' = 'replace',
) => applySelection(previous, canvas, { type: 'draw', shape, op, feather: 0 })

test('未设选区、全选、反选与相减至空互不混淆', () => {
  const a = select()
  assert.equal(coverageAt(null, 5, 1), 255)
  assert.deepEqual(
    [509, 510, 511, 512, 1024, 1025].map((x) => coverageAt(a, x, 0)),
    [0, 255, 255, 255, 255, 0],
  )
  assert.equal(coverageAt(a, 512, 300), 0)
  const empty = select(a, 'subtract')
  assert.equal(empty.max, 0)
  assert.equal(coverageAt(empty, 512, 100), 0)
  const full = applySelection(empty, canvas, { type: 'invert' })
  assert.equal(full.tiles.size, 0)
  assert.equal(coverageAt(full, 512, 100), 255)
  assert.equal(applySelection(null, { width: 8192, height: 8192 }, { type: 'all' }).tiles.size, 0)
  assert.deepEqual(
    ['add', 'subtract', 'intersect'].map((op) =>
      combineCoverage(128, 128, op as 'add' | 'subtract' | 'intersect'),
    ),
    [192, 64, 64],
  )
})
test('椭圆、闭合套索、轮廓孔洞与跨块边界', () => {
  const e = applySelection(null, canvas, {
    type: 'draw',
    shape: {
      kind: 'ellipse',
      points: [
        { x: 508, y: 4 },
        { x: 516, y: 12 },
      ],
    },
    op: 'replace',
    feather: 0,
  })
  assert.equal(coverageAt(e, 512, 7), 255)
  assert.equal(coverageAt(e, 508, 4), 0)
  const cut = applySelection(select(), canvas, {
    type: 'draw',
    shape: {
      kind: 'lasso',
      points: [
        { x: 511, y: 3 },
        { x: 515, y: 3 },
        { x: 515, y: 6 },
        { x: 511, y: 6 },
      ],
    },
    op: 'subtract',
    feather: 0,
  })
  assert.equal(coverageAt(cut, 512, 3), 0)
  assert.equal(coverageAt(cut, 512, 6), 255)
  assert.equal(cut.outline.split('M').length - 1, 2, 'one continuous stroke per contour, including the hole')
  assert.equal(
    e.outline.split('M').length - 1,
    1,
    'ellipse dashes continue around corners and across tile boundaries',
  )
})
test('羽化跨块对称，移动轮廓不改变原选区', () => {
  const a = applySelection(null, canvas, {
    type: 'draw',
    shape: {
      kind: 'rect',
      points: [
        { x: 504, y: 8 },
        { x: 520, y: 24 },
      ],
    },
    op: 'replace',
    feather: 3,
  })
  for (let i = 0; i < 16; i++) assert.equal(coverageAt(a, 511 - i, 16), coverageAt(a, 512 + i, 16))
  assert.ok(coverageAt(a, 503, 16) > 0 && coverageAt(a, 503, 16) < 128)
  const b = applySelection(a, canvas, { type: 'move', dx: -512, dy: 3 })
  assert.equal(coverageAt(a, 512, 16), coverageAt(b, 0, 19))
  assert.equal(coverageAt(b, 512, 16), 0)
})
test('按下前按键选择布尔运算，按下后约束比例和中心', () => {
  assert.equal(operationForKeys('replace', true, false), 'add')
  assert.equal(operationForKeys('add', true, true), 'intersect')
  assert.deepEqual(selectionBox({ x: 8, y: 8 }, { x: 6, y: 13 }, true, true), [
    { x: 13, y: 3 },
    { x: 3, y: 13 },
  ])
})

test('从选区建立独立黑底和白底 R8 面，保留边缘实长', async () => {
  const { maskTiles } = await import('../src/creative-image/state/selection.ts')
  const s = select()
  const black = maskTiles(s, false),
    white = maskTiles(s, true)
  assert.equal(black.length, 3)
  assert.equal(white[2].width, 1)
  assert.equal(white[2].pixels.length, 510)
  assert.equal(white[2].pixels[300], 255)
  assert.equal(black[2].pixels[299], 255)
  black[0].pixels.fill(7)
  assert.equal(coverageAt(s, 511, 6), 255)
})

test('重开旋转后的图层，非等比缩放与图像使用同一原始坐标系', async () => {
  const { relativeTransform, applyMatrix, forwardAffineMatrix } = await import(
    '../src/creative-image/engine/geometry.ts'
  )
  const prev = { pivotX: 32, pivotY: 64, tx: -20, ty: 10, rotationRad: Math.PI / 2, scaleX: 2, scaleY: 1 }
  const next = { ...prev, scaleX: 4, tx: 3, ty: -4 }
  for (const angle of [Math.PI / 2, -0.4, 0]) {
    next.rotationRad = angle
    const t = relativeTransform(prev, next)
    const point = applyMatrix(forwardAffineMatrix(prev), 35, 70)
    const expected = applyMatrix(forwardAffineMatrix(next), 35, 70)
    const actual = applyMatrix(forwardAffineMatrix(t), ...point)
    assert.ok(Math.hypot(actual[0] - expected[0], actual[1] - expected[1]) < 1e-9)
  }
})

test('停止计算能释放单个占用中的 Worker，取消排队项不干扰活动任务', async () => {
  const { TileWorkerPool } = await import('../src/creative-image/workers/pool.ts')
  let terminated = 0
  const workers: {
    onmessage: ((e: MessageEvent) => void) | null
    postMessage: (input: { id: number }) => void
    terminate: () => void
  }[] = []
  const calls: number[] = []
  const pool = new TileWorkerPool(1, () => {
    const w = {
      onmessage: null,
      postMessage: ({ id }: { id: number }) => {
        calls.push(id)
      },
      terminate: () => {
        terminated++
      },
    }
    workers.push(w)
    return w as unknown as Worker
  })
  const first = new AbortController(),
    second = new AbortController()
  const a = pool.select(null, canvas, { type: 'all' }, first.signal)
  const b = pool.select(null, canvas, { type: 'all' }, second.signal)
  second.abort()
  await assert.rejects(b)
  assert.equal(terminated, 0)
  const c = pool.select(null, canvas, { type: 'all' })
  first.abort()
  await assert.rejects(a)
  assert.equal(terminated, 1)
  assert.equal(calls.length, 2)
  workers[1]!.onmessage!(
    new MessageEvent('message', {
      data: { id: calls[1], ok: true, op: 'select', result: applySelection(null, canvas, { type: 'all' }) },
    }),
  )
  assert.equal((await c).max, 255)
  pool.dispose()
})

test('8K 快速选框与逐点合成的结果在边界上完全一致', () => {
  const empty = applySelection(applySelection(null, canvas, { type: 'all' }), canvas, { type: 'invert' })
  for (const kind of ['rect', 'ellipse'] as const) {
    const shape = {
      kind,
      points: [
        { x: -6.75, y: 3.25 },
        { x: 1028.01, y: 409.7 },
      ],
    }
    const fast = applySelection(null, canvas, { type: 'draw', shape, op: 'replace', feather: 0 })
    const full = applySelection(empty, canvas, { type: 'draw', shape, op: 'add', feather: 0 })
    assert.equal(fast.outline, full.outline)
    for (let y = 0; y < canvas.height; y++)
      for (let x = 0; x < canvas.width; x++) assert.equal(coverageAt(fast, x, y), coverageAt(full, x, y))
  }
})

test('羽化现有选区保留缺省覆盖度，跨块、反选和画布边缘与整图算法逐字节相同', async () => {
  const { createHash } = await import('node:crypto')
  // SHA-256 of every coverage byte from the original dense three-pass box filter.
  const fixtures = [
    [
      4127,
      33,
      2.5,
      '12b1bf91a5ba5131d2127d0f77002e3f012ff85a05269a232cd0f49c78ecfb3a',
      '05e75cf90c939be3025e115ad5395bbf9fcebc5aa870eb154ab0b482acd80307',
    ],
    [
      31,
      4127,
      249,
      '2ff3dfb701f502321686a3399fae83d4b172643916e143a43de2a72f10e19b01',
      'bd400993b05c197db82ae0ee4c746532bfb3c4566d59dee564c95a7d07fe59a2',
    ],
    [
      1545,
      1033,
      13,
      'e3d8d55b8d80616e3fe59a69ca4888bf9d33b5bdfdc418567a3ebf9b123dbd85',
      'dd5cbdb6e97bf01d9c4181d1aa6c9343570996fa0a5b9e2735700c8ddebe7007',
    ],
  ] as const
  for (const [width, height, radius, normal, inverse] of fixtures) {
    const size = { width, height }
    const source = applySelection(null, size, {
      type: 'draw',
      op: 'replace',
      feather: 0,
      shape: {
        kind: 'ellipse',
        points: [
          { x: -7.6, y: -2.8 },
          { x: Math.min(1111, width), y: Math.min(height, 1024.7) },
        ],
      },
    })
    for (const input of [source, applySelection(source, size, { type: 'invert' })]) {
      const original = structuredClone(input)
      const result = applySelection(input, size, { type: 'feather', radius })
      const flat = new Uint8Array(width * height)
      let i = 0
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) flat[i++] = coverageAt(result, x, y)
      assert.equal(createHash('sha256').update(flat).digest('hex'), input.background ? inverse : normal)
      assert.deepEqual(input, original)
      assert.equal(result.background, input.background)
    }
  }
})

test('全选和稀疏反选羽化保留常量块，不把选区外的覆盖度转存成逐块副本', () => {
  const size = { width: 2048, height: 2048 }
  const input = applySelection(null, size, { type: 'all' })
  const full = applySelection(input, size, { type: 'feather', radius: 42 })
  assert.equal(full.tiles.size, 0)
  assert.equal(full.max, 255)
  const hole = applySelection(input, size, {
    type: 'draw',
    op: 'subtract',
    feather: 0,
    shape: {
      kind: 'rect',
      points: [
        { x: 490, y: 490 },
        { x: 590, y: 590 },
      ],
    },
  })
  const result = applySelection(hole, size, { type: 'feather', radius: 4 })
  assert.equal(result.tiles.size, 4)
  assert.equal(coverageAt(result, 490, 530), coverageAt(result, 589, 530))
  assert.equal(coverageAt(result, 2047, 2047), 255)
})

test('选区和文档任一方的新编辑都截断双方重做分支，保留仍有效的配对', async () => {
  const { OwnUndoStack } = await import('../src/creative-image/state/undo.ts')
  const stack = new OwnUndoStack()
  const doc = (id: string) =>
    stack.push({
      id,
      label: id,
      confirmedRevision: 1,
      unitRevsAfter: { layers: '1' },
      unitRevsBefore: { layers: '0' },
      inverseOps: [],
      forwardOps: [],
      isPixelUndo: false,
    })
  const undoDocument = () => {
    const decision = stack.plan('undo', { layers: '1' })
    assert.equal(decision.kind, 'apply')
    stack.recordUndone(decision.entry, 2, { layers: '2' })
  }
  const a = select()
  const b = applySelection(a, canvas, { type: 'invert' })
  stack.recordSelection(null, a)
  stack.recordSelection(a, b)
  assert.equal(stack.stepSelection(false), a)
  doc('fill')
  undoDocument()
  assert.equal(
    stack.stepSelection(true),
    undefined,
    'the abandoned selection must not intercept document redo',
  )
  assert.equal(stack.canRedo, true)
  stack.recordSelection(a, b)
  assert.equal(stack.canRedo, false, 'a new selection abandons the fill redo branch')
  doc('mask')
  stack.pairSelection(b, null)
  undoDocument()
  assert.equal(stack.pairedSelection('mask', false), b)
  const redo = stack.plan('redo', { layers: '2' })
  assert.equal(redo.kind, 'apply')
  stack.recordRedone(redo.entry, 1, { layers: '1' })
  assert.equal(stack.pairedSelection('mask', true), null, 'redoing the mask clears the selection')
  undoDocument()
  stack.recordSelection(b, a)
  assert.equal(stack.canRedo, false)
  assert.equal(stack.pairedSelection('mask', true), undefined, 'abandoned pair must not survive')
  assert.equal(stack.stepSelection(false), b)
  stack.clear()
  assert.equal(stack.stepSelection(true), undefined)
  assert.equal(stack.stepSelection(false), undefined)

  stack.recordSelection(null, a)
  doc('remote-conflict')
  stack.pairSelection(a, b)
  stack.recordSelection(b, null)
  assert.equal(stack.plan('undo', { layers: '3' }).kind, 'blocked')
  assert.equal(stack.cursor, 'remote-conflict')
  assert.equal(stack.pairedSelection('remote-conflict', false), a)
  assert.equal(stack.stepSelection(false), b)
  assert.equal(stack.keep('undo', 'remote-conflict'), true)
  assert.equal(stack.pairedSelection('remote-conflict', false), undefined)
  assert.equal(stack.stepSelection(false), null, 'an unreachable entry must not hide an earlier selection')
})

test('载入蒙版使用文档坐标，保留灰度、缺省填充与跨块的短行', () => {
  const size = { width: 515, height: 2 }
  const tiles = [
    { x: -1, y: -1, width: 2, height: 2, pixels: Uint8Array.of(44, 55, 66, 77) },
    { x: 511, y: 1, width: 5, height: 1, pixels: Uint8Array.of(0, 128, 200, 32, 255) },
  ]
  const source = applySelection(null, size, { type:'mask', op:'replace', background:255, tiles })
  assert.equal(coverageAt(source, 0, 0), 77)
  assert.equal(coverageAt(source, 1, 0), 255)
  assert.equal(coverageAt(source, 511, 1), 0)
  assert.equal(coverageAt(source, 512, 1), 128)
  assert.equal(coverageAt(source, 514, 1), 32)
  for (const op of ['add', 'subtract', 'intersect'] as const) {
    const result = applySelection(source, size, { type:'mask', op, background:0, tiles })
    assert.equal(coverageAt(result, 512, 1), combineCoverage(128,128,op))
    assert.equal(coverageAt(result, 1, 0), combineCoverage(255,0,op))
  }
  assert.equal(coverageAt(source, 512, 1), 128)
  assert.equal(applySelection(null, size, { type:'mask', op:'replace', background:0, tiles:[] }).max, 0)
  assert.equal(applySelection(null, size, { type:'mask', op:'replace', background:255, tiles:[] }).max, 255)
})
