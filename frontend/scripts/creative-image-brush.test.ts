import { averageColor, averageMask, sampleBounds } from '../src/creative-image/state/brushSample.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  BRUSH_PRESETS,
  BrushInput, fineSegments, maxBrushWidth, fineSegmentBudget,
  adjustTip,
  brushGesture,
  brushPercent,
  defaultBrush,
  resolveTip,
  stepBrushSize,
  stepHardness,
  type BrushTool,
} from '../src/creative-image/state/brush.ts'
import { resolveImageShortcut, type KeyEventLike } from '../src/creative-image/state/keymap.ts'

const tools: BrushTool[] = ['brush', 'eraser', 'dodge', 'burn']
const modifiers = { ctrlKey: false, altKey: false, metaKey: false, shiftKey: false }

test('内置预设按稳定标识与版本查找，不以显示名、顺序或最新版本替代旧定义', () => {
  const ref = { id: 'round-soft', version: 1 }
  const reordered = [...BRUSH_PRESETS].reverse().map((p) => ({ ...p, label: '重命名' }))
  const upgraded = { ...ref, kind: 'computed', label: '柔边圆', version: 2, hardness: 30 } as const
  assert.equal(resolveTip(ref, [upgraded, ...reordered]).hardness, 0)
  assert.equal(resolveTip({ id: 'round-hard', version: 1 }).hardness, 100)
  assert.equal(resolveTip({ ...ref, version: 2 }).hardness, 0)
  assert.throws(() => resolveTip({ ...ref, version: 3 }), /版本/)
  assert.throws(() => resolveTip({ ...ref, id: 'unknown' }), /笔尖/)
  assert.throws(() => resolveTip(ref, [{ ...ref, kind: 'sampled', label: '软圆' }]), /采样/)
  for (const tool of ['dodge', 'burn'] as const) {
    const s = defaultBrush(tool)
    assert.deepEqual([s.range, s.exposure, s.protectTones], ['midtones', 10, true])
  }
})

function point(x: number, time: number, pressure = 0.3) {
  return { x, y: x * 2, time, pressure }
}
test('立即同步使用平台主修饰键，不抢另存为或 AltGraph 组合', () => {
  const resolve = (patch: Partial<KeyEventLike>) =>
    resolveImageShortcut({ ...modifiers, key: 's', ...patch }, { hasActiveModalMode: false })
  for (const mod of [{ ctrlKey: true }, { metaKey: true }]) {
    assert.equal(resolve(mod), 'doc:save')
    assert.equal(resolve({ ...mod, shiftKey: true }), null)
    assert.equal(resolve({ ...mod, altKey: true }), null)
  }
  assert.equal(resolve({ ctrlKey: true, metaKey: true }), null)
})

const pressureOn = { ...defaultBrush('brush'), pressureSize: true, smoothing: 0 }

test('鼠标满压，笔压开关独立，零压抬笔沿用末段压感，原地停留不喷涂', () => {
  const mouse = new BrushInput(point(1, 0), 'mouse', pressureOn)
  assert.deepEqual(mouse.start, { x: 1, y: 2, pressure: 1 })
  assert.deepEqual(mouse.read([point(1, 8), point(1, 18, 0.6)], true), [])
  assert.equal(new BrushInput(point(0, 0), 'pen', defaultBrush('brush')).start.pressure, 1)
  for (const settings of [pressureOn, { ...pressureOn, pressureSize: false, pressureOpacity: true }]) {
    const pen = new BrushInput(point(1, 0), 'pen', settings)
    assert.equal(pen.start.pressure, 0.3)
    assert.deepEqual(pen.read([point(2, 8, 0.5), point(2, 9, 0.5), point(3, 16, 0)], true), [
      { x: 2, y: 4, pressure: 0.5 }, { x: 3, y: 6, pressure: 0.5 },
    ])
  }
})

test('真实采样跨帧分批一致，预测不污染折返，平滑以真实终点收笔', () => {
  const path = [point(8, 7), point(10, 15), point(10, 15), point(-2, 25), point(-2, 33, 0)]
  for (const smoothing of [0, 40, 100]) {
    const input = () => new BrushInput(point(0, 0), 'pen', { ...pressureOn, smoothing })
    const whole = input().read(path, true)
    assert.deepEqual(whole.at(-1), { x: -2, y: -4, pressure: 0.3 })
    if (smoothing) assert.ok(whole[0].x > 0 && whole[0].x < 8)
    else assert.deepEqual(whole.map((p) => p.x), [8, 10, -2])
    for (let i = 0; i < path.length; i++) {
      const pen = input()
      const before = pen.read(path.slice(0, i))
      assert.ok(pen.predict([point(90, 33)]).length)
      assert.deepEqual([...before, ...pen.read(path.slice(i), true)], whole)
    }
  }
})

test('系统中断只补齐平滑后的最后一个真实点，不写入预测或重复尾点', () => {
  const pen = new BrushInput(point(0, 0), 'pen', { ...pressureOn, smoothing: 100 })
  const samples = pen.read([point(12, 5, 0.4)])
  assert.ok(samples.at(-1).x < 12)
  assert.ok(pen.predict([point(15, 8, 0.8)]).length)
  assert.deepEqual(pen.read([], true), [{ x: 12, y: 24, pressure: 0.4 }])
  assert.deepEqual(pen.read([], true), [])
})

test('括号分档跨界先停在边界，下降取小步，Shift 每次调 25%', () => {
  for (const [n, smaller, larger] of [
    [1, 1, 2], [10, 9, 15], [11, 10, 16], [49, 44, 50], [50, 45, 60], [100, 90, 125],
    [240, 215, 250], [250, 225, 300], [500, 450, 600], [510, 500, 610], [1024, 924, 1124], [4901, 4801, 5000], [5000, 4900, 5000],
  ]) {
    assert.equal(stepBrushSize(n, -1), smaller)
    assert.equal(stepBrushSize(n, 1), larger)
  }
  assert.equal(stepHardness(10, -1), 0)
  assert.equal(stepHardness(50, 1), 75)
  assert.equal(stepHardness(90, 1), 100)
})

test('调笔以未裁剪的起点位移计算，双轴独立防抖，按文档像素缩放', () => {
  const initial = { size: 160, hardness: 25 }
  for (const zoom of [0.25, 1, 2]) {
    assert.deepEqual(adjustTip(initial, 3, -3, zoom), initial)
    assert.deepEqual(adjustTip(initial, 13, 13, zoom), { size: 160 + 20 / zoom, hardness: 30 })
    assert.deepEqual(adjustTip(initial, -13, -13, zoom), { size: 160 - 20 / zoom, hardness: 20 })
    assert.deepEqual(adjustTip(initial, -4000, 1000, zoom), { size: 1, hardness: 100 })
    assert.deepEqual(adjustTip(initial, 4000, -1000, zoom), { size: Math.min(5000, 160 + 7994 / zoom), hardness: 0 })
    assert.deepEqual(adjustTip(initial, 0, 0, zoom), initial)
  }
})

test('调笔在临时吸管、反向修图之前，普通右键只打开面板', () => {
  const alt = { ...modifiers, altKey: true, button: 0 }
  for (const tool of tools) {
    assert.equal(brushGesture(tool, { ...alt, button: 2 }, false), 'adjust')
    assert.equal(brushGesture(tool, { ...alt, button: 2 }, true), 'adjust')
    assert.equal(brushGesture(tool, { ...alt, ctrlKey: true }, true), 'adjust')
    assert.equal(brushGesture(tool, { ...alt, ctrlKey: true, button: 2 }, true), 'adjust')
    assert.equal(brushGesture(tool, { ...alt, ctrlKey: true }, false), null)
    assert.equal(brushGesture(tool, { ...modifiers, button: 2 }, false), 'panel')
    assert.equal(brushGesture(tool, { ...modifiers, button: 1 }, false), null)
    assert.equal(brushGesture(tool, alt, false), tool === 'burn' ? 'dodge' : tool === 'dodge' ? 'burn' : 'foreground')
  }
  assert.equal(brushGesture('eyedropper', alt, false), 'background')
  assert.equal(brushGesture('eyedropper', { ...alt, button: 2 }, false), null)
})

test('快捷键遵守工具上下文、平台组合键、输入法与变换状态', () => {
  const key = (key: string, more: Partial<KeyEventLike> = {}, modal = false) =>
    resolveImageShortcut({ ...modifiers, key, ...more }, { tool: 'brush', hasActiveModalMode: modal })
  for (const [value, action] of [['b', 'tool:brush'], ['e', 'tool:eraser'], ['i', 'tool:eyedropper'], ['o', 'tool:tone']]) {
    assert.equal(key(value), action)
    assert.equal(key(value, {}, true), null)
  }
  assert.equal(key('O', { shiftKey: true }), 'tool:next-tone')
  assert.equal(key('5'), 'brush:percent')
  assert.equal(key('['), 'brush:smaller')
  assert.equal(key('}', { shiftKey: true, code: 'BracketRight' }), 'brush:harder')
  assert.equal(key('【', { code: 'BracketLeft' }), 'brush:smaller')
  assert.equal(key(']', { getModifierState: (k) => k === 'AltGraph' }), null)
  assert.equal(key('[', { isComposing: true }), null)
  assert.equal(key('“', { altKey: true, code: 'BracketLeft' }), 'layer:previous')
  assert.equal(key('[', { ctrlKey: true }), 'layer:down')
  assert.equal(key('}', { metaKey: true, shiftKey: true }), 'layer:top')
  assert.equal(key('E', { shiftKey: true }), 'layer:merge')
  assert.equal(key('e', { ctrlKey: true }), 'layer:merge')
  for (const mod of [{ ctrlKey:true }, { metaKey:true }]) {
    assert.equal(key('E', { ...mod, shiftKey:true }), 'layer:merge-visible')
    assert.equal(key('E', { ...mod, shiftKey:true }, true), null)
    assert.equal(key('E', { ...mod, shiftKey:true, altKey:true }), null)
  }
  assert.equal(key('I', { shiftKey: true }), 'paint:invert')
  assert.equal(key('i', { metaKey: true }), 'paint:invert')
  assert.equal(key('@', { code: 'Digit2', shiftKey: true }), 'layer:image')
  assert.equal(key('[', {}, true), null)
  assert.equal(resolveImageShortcut({ ...modifiers, key: '4' }, { hasActiveModalMode: false, tool: 'move' }), 'layer:opacity')
  assert.equal(resolveImageShortcut({ ...modifiers, key: '[' }, { hasActiveModalMode: false, tool: 'eyedropper' }), null)
})

test('数字快捷键沿用移动工具的 700 ms 双位窗口与 0 规则', () => {
  assert.equal(brushPercent(0, 0, null).value, 100)
  const first = brushPercent(4, 5, null)
  assert.equal(first.value, 40)
  assert.deepEqual(brushPercent(2, 705, first.next), { value: 42, next: null })
  assert.equal(brushPercent(2, 706, first.next).value, 20)
  assert.equal(brushPercent(5, 100, { digit: 0, at: 0 }).value, 5)
})

test('吸管按文档像素裁边，半透明像素按覆盖度平均，全透明不改色', () => {
  const canvas = { width: 120, height: 90 }
  assert.deepEqual(sampleBounds(1.8, 4, 1, canvas), { x: 1, y: 4, width: 1, height: 1 })
  assert.deepEqual(sampleBounds(119.1, 0, 5, canvas), { x: 117, y: 0, width: 3, height: 3 })
  assert.equal(sampleBounds(-0.01, 0, 101, canvas), null)
  assert.equal(averageColor(Uint8Array.of(255,0,0,255, 0,255,0,128, 0,0,255,0)), '#aa5500')
  assert.equal(averageColor(Uint8Array.of(255,255,255,0)), null)
})

test('吸管跨蒙版块含边缘短行和缺省填充，每块最多读取一次', async () => {
  const seen: string[] = []
  const avg = await averageMask({ x: 1, y: 1, width: 3, height: 3 }, 255, 2, async (x,y) => {
    seen.push([x,y].join())
    if (x === y) return
    return { width: 1, height: 2, pixels: Uint8Array.of(0,0) }
  })
  assert.deepEqual(seen, ['0,0','1,0','0,1','1,1'])
  assert.equal(avg, '#e3e3e3')
})

test('程序压力接受显式零，拒绝错误点和时间倒退，设备释放仍留末压', () => {
  const dup = new BrushInput(point(0, 0), 'program', pressureOn)
  assert.deepEqual(dup.read([point(5, 1, 1), point(5, 2, 0)], true), [{x: 5, y: 10, pressure: 0}])
  const still = new BrushInput(point(0, 0), 'pen', pressureOn)
  assert.deepEqual(still.read([point(5, 1, .5), point(5, 2, 0)], true), [{x: 5, y: 10, pressure: .5}])
  const from = point(0, 10, .75)
  const program = new BrushInput(from, 'program', pressureOn)
  assert.equal(program.read([point(1, 10, 0)])[0].pressure, 0)
  assert.equal(program.read([{ x: 2, y: 1, time: 12 }])[0].pressure, 1)
  for (const bad of [NaN, Infinity, 1.01, -.01]) {
    assert.throws(() => new BrushInput(point(0, 0, bad), 'program', pressureOn))
    assert.throws(() => program.read([point(3, 13, bad)]))
  }
  assert.throws(() => program.read([point(3, 11)]))
  assert.equal(new BrushInput(from,'pen',pressureOn).read([point(1,11,0)])[0].pressure,.75)
})

test('短线按弧长等比收锋。轨迹优先，宽度中点可大于笔尖，点按不收尖', () => {
  const p = [{x:1,y:0,pressure:1},{x:11,y:0,pressure:0}]
  const brush = {...pressureOn, size:40, pressureOpacity:true, dynamics:{start_px:12,end_px:8}}
  const short = fineSegments(p,brush)
  assert.equal(short.length,2)
  assert.equal(short[0].b.x,7)
  assert.equal(short[0].b.width,16)
  assert.equal(short[1].b.width,0)
  assert.equal(fineSegments([p[0],p[0]],brush)[0].a.width,40)
  const tip = {...brush,size:1,opacity:60,dynamics:{min_width_px:1,
    width:[[0,0],[.5,40],[1,0]] as [number,number][],opacity:[[0,.2],[1,.4]] as [number,number][]}}
  assert.equal(maxBrushWidth(tip),40)
  const segments = fineSegments(p,tip)
  assert.ok(segments.length <= fineSegmentBudget(p.length,tip.dynamics))
  assert.equal(segments[0].a.width,0)
  assert.equal(segments[0].b.width,40)
  assert.equal(segments[1].b.opacity,.4)
  assert.equal(segments[1].b.width,0)
  const full = fineSegments(p,{...brush,dynamics:{min_width_px:3}})
  assert.equal(full[0].b.width,3)
  assert.equal(full[0].b.opacity,0)
})
