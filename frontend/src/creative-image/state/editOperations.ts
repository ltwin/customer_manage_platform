import type { ImageShortcutAction, ImageToolID } from './keymap.ts'
import type { Selection, SelectionCommand, SelectPoint, SelectSize } from './selection.ts'
import type { TileWorkerPool } from '../workers/pool.ts'

// 工具的主要动作只用于分发。移动工具点选图层时仅切换上下文，实际写入另行预检。
export const toolOperations = Object.freeze({
  move: 'translate',
  transform: 'transform',
  crop: 'crop',
  rect: 'select',
  ellipse: 'select',
  lasso: 'select',
  eyedropper: 'sample',
  brush: 'brush',
  eraser: 'erase',
  dodge: 'dodge',
  burn: 'burn',
  bucket: 'bucket',
  gradient: 'gradient',
  hand: 'set_context',
  zoom: 'set_context',
} as const satisfies Record<ImageToolID, string>)

export function editOperationForTool(tool: unknown) {
  if (typeof tool !== 'string' || !Object.hasOwn(toolOperations, tool)) {
    throw new Error('未知的图像工具')
  }
  return toolOperations[tool as ImageToolID]
}

type ToolGroups = {
  marquee: 'rect' | 'ellipse'
  paint: 'bucket' | 'gradient'
  tone: 'dodge' | 'burn'
}
type ToolShortcut = Extract<ImageShortcutAction, `tool:${string}`>
const toolShortcuts: Record<ToolShortcut, (groups: ToolGroups) => ImageToolID> = {
  'tool:move': () => 'move',
  'tool:transform': () => 'transform',
  'tool:crop': () => 'crop',
  'tool:marquee': ({ marquee }) => marquee,
  'tool:next-marquee': ({ marquee }) => marquee === 'rect' ? 'ellipse' : 'rect',
  'tool:lasso': () => 'lasso',
  'tool:eyedropper': () => 'eyedropper',
  'tool:brush': () => 'brush',
  'tool:eraser': () => 'eraser',
  'tool:tone': ({ tone }) => tone,
  'tool:next-tone': ({ tone }) => tone === 'dodge' ? 'burn' : 'dodge',
  'tool:paint': ({ paint }) => paint,
  'tool:next-paint': ({ paint }) => paint === 'bucket' ? 'gradient' : 'bucket',
  'tool:hand': () => 'hand',
  'tool:zoom': () => 'zoom',
}

export function resolveToolShortcut(action: ImageShortcutAction, groups: ToolGroups): ImageToolID | null {
  if (!Object.hasOwn(toolShortcuts, action)) return null
  return toolShortcuts[action as ToolShortcut](groups)
}

function requireSelection(valid: boolean): asserts valid {
  if (!valid) throw new Error('选区参数无效')
}

function checkFields(value: unknown, allowed: readonly string[]): asserts value is Record<string, unknown> {
  requireSelection(typeof value === 'object' && value !== null && !Array.isArray(value))
  const proto = Object.getPrototypeOf(value)
  requireSelection((proto === null || proto === Object.prototype) && Object.keys(value).every(key => allowed.includes(key)))
}

function coordinate(value: unknown): value is number {
  return typeof value === 'number' && Math.abs(value) <= Number.MAX_SAFE_INTEGER
}

// 只接收形状指令。已分享的蒙版须由宿主核验来源，不能从这里传入像素或清单根。
export function selectionCommandForShape(input: unknown): Extract<SelectionCommand, { type: 'draw' }> {
  checkFields(input, ['op', 'shape', 'rect', 'points', 'mode', 'feather'])
  const { shape: kind, mode: op, feather = 0 } = input
  requireSelection(input.op === 'select' && (kind === 'rect' || kind === 'ellipse' || kind === 'lasso'))
  requireSelection(op === 'replace' || op === 'add' || op === 'subtract' || op === 'intersect')
  requireSelection(typeof feather === 'number' && feather >= 0 && feather <= 250)
  const points: SelectPoint[] = []
  if (kind === 'lasso') {
    requireSelection(!('rect' in input) && Array.isArray(input.points) && input.points.length >= 3)
    for (const p of input.points) {
      checkFields(p, ['x', 'y'])
      requireSelection(coordinate(p.x) && coordinate(p.y))
      points.push({ x: p.x, y: p.y })
    }
  } else {
    requireSelection(!('points' in input))
    checkFields(input.rect, ['x', 'y', 'width', 'height'])
    const { x, y, width, height } = input.rect
    requireSelection(coordinate(x) && coordinate(y) && coordinate(width) && coordinate(height))
    requireSelection(coordinate(x + width) && coordinate(y + height) && x + width > x && y + height > y)
    points.push({ x, y }, { x: x + width, y: y + height })
  }
  return { type: 'draw', shape: { kind, points }, op, feather }
}

// 只传入本次计算的选区和尺寸。历史、选层以及是否采用结果均由各自会话决定。
export async function executeSelection(
  worker: Pick<TileWorkerPool, 'select'>,
  current: Selection | null,
  { width, height }: SelectSize,
  command: SelectionCommand,
  signal?: AbortSignal,
): Promise<Selection> {
  signal?.throwIfAborted()
  if (current && (width !== current.width || height !== current.height)) {
    throw new Error('画幅已变化，请重新指定选区')
  }
  if (!current && (command.type === 'invert' || command.type === 'move' || command.type === 'feather')) {
    throw new Error('请先创建选区')
  }
  // 替换时避免向 Worker 复制旧选区。全零覆盖仍然是一个真实的选区。
  const replace = command.type === 'all'
    || ((command.type === 'draw' || command.type === 'mask') && command.op === 'replace')
  const result = await worker.select(replace ? null : current, { width, height }, command, signal)
  signal?.throwIfAborted()
  return result
}
