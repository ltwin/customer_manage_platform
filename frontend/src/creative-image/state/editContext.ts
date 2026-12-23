import type { ImageState } from '../api.ts'
import type { Adjustment } from './adjustment.ts'
import { MAX_BRUSH_DIAMETER, BrushInput, defaultBrush, isBrushTool, resolveTip, type BrushDynamics, type BrushSettings, type BrushTool } from './brush.ts'
import { editCatalog, preflightEdit, type EditRequest, type Face } from './editCatalog.ts'
import { editOperationForTool, executeSelection } from './editOperations.ts'
import { requireLayer } from './editPlan.ts'
import type { SharedSelection } from './editRegion.ts'
import type { ImageToolID } from './keymap.ts'
import type { Selection, SelectionCommand, SelectSize } from './selection.ts'
import { OwnUndoStack } from './undo.ts'

type Scope = Readonly<{ account: string; document: string; run: string }>
type Token = Scope & Readonly<{ version: number }>
type ToolState = {
  ids: string[]
  face: Face
  tool: ImageToolID
  foreground: string
  background: string
  viewport: { panX: number; panY: number; zoom: number }
  brushes: Record<BrushTool, BrushSettings>
}
type Update = Partial<Omit<ToolState, 'brushes' | 'ids'>> & { ids?: readonly string[]; brush?: BrushSettings }
export type StrokeSelections = WeakMap<Selection, Selection>
type Sample = ConstructorParameters<typeof BrushInput>[0]

function validateBrush(tip: BrushSettings) {
  if (tip.preset) resolveTip(tip.preset)
  if (tip.dynamics !== undefined) throw new Error('沿程轨迹只能用于当前笔迹')
  for (const key of ['size', 'spacing', 'hardness', 'opacity', 'flow', 'exposure', 'smoothing'] as const) {
    const value = tip[key]
    const min = key === 'size' || key === 'spacing' ? 1 : 0
    if (!Number.isInteger(value) || value < min || value > (key === 'size' ? MAX_BRUSH_DIAMETER : 100))
      throw new Error('笔尖参数超出范围')
  }
  if (typeof tip.pressureOpacity !== 'boolean' || typeof tip.pressureSize !== 'boolean' ||
      typeof tip.protectTones !== 'boolean' || !['shadows', 'midtones', 'highlights'].includes(tip.range))
    throw new Error('笔尖参数无效')
}

// 页面持有单个运行的临时副本，不引用编辑器的 ImageSession、相机或个人历史。
// 版本只防止本页旧任务覆盖新状态。服务端读取证明和采用权限仍需独立核验。
export class RunEditContext {
  private current: Token
  private readonly lifetime = new AbortController()
  private readonly history = new OwnUndoStack()
  private coverage: Selection | null = null
  private ceiling: Selection | null = null
  private limited = new WeakMap<Selection, Selection>()
  private readonly shared?: SharedSelection
  private readonly writable: boolean
  private size?: SelectSize
  private tools: ToolState = {
    ids: [], face: 'image', tool: 'move', foreground: '#000000', background: '#ffffff',
    viewport: { panX: 0, panY: 0, zoom: 1 },
    brushes: {
      brush: defaultBrush('brush'), eraser: defaultBrush('eraser'),
      dodge: defaultBrush('dodge'), burn: defaultBrush('burn'),
    },
  }

  constructor({ account, document, run }: Scope, options: { shared?: SharedSelection; writable?: boolean } = {}) {
    if (!account || !document || !run) throw new Error('缺少图像运行标识')
    this.current = Object.freeze({ account, document, run, version: 0 })
    this.writable = options.writable === true
    this.shared = options.shared
    if (this.shared) {
      const selection = this.shared.forRun(this.current)
      this.size = { width: selection.width, height: selection.height }
      this.coverage = selection
      if (this.shared.usage === 'limited') {
        this.ceiling = selection
        this.limited.set(selection, selection)
      }
    }
  }

  get token() { return this.current }

  private check(token: Token) {
    const { account, document, run, version } = this.current
    if (this.lifetime.signal.aborted || this.shared?.signal.aborted || account !== token.account || document !== token.document ||
        run !== token.run || version !== token.version) throw new Error('图像操作上下文已过期，请重新读取')
  }

  private advance() {
    this.current = Object.freeze({ ...this.current, version: this.current.version + 1 })
    return this.current
  }

  snapshot(token: Token) {
    this.check(token)
    return structuredClone(this.tools)
  }

  selection(token: Token) {
    this.check(token)
    return structuredClone(this.coverage)
  }

  update(token: Token, state: ImageState, patch: Update, mode: 'current' | 'replay' = 'current') {
    this.check(token)
    const old = this.tools
    let ids = patch.ids ? [...patch.ids] : old.ids
    let face = patch.face ?? (patch.ids ? 'image' : old.face)
    if (new Set(ids).size !== ids.length) throw new Error('目标图层重复')
    // 只丢弃失效的历史工具目标。保留笔尖和颜色，不替选其他层或将蒙版操作改写到图像面。
    if (mode === 'replay' && (ids.some(id => !state.layers.some(layer => layer.id === id)) ||
        (face === 'mask' && (ids.length !== 1 || !state.layers.find(layer => layer.id === ids[0])?.mask)))) {
      ids = []
      face = 'image'
    }
    const layers = ids.map(id => requireLayer(state.layers, id))
    if (face !== 'image' && (face !== 'mask' || layers.length !== 1 || !layers[0]?.mask))
      throw new Error('请选择唯一的蒙版')
    const tool = patch.tool ?? old.tool
    editOperationForTool(tool)
    const viewport = patch.viewport ?? old.viewport
    if (![viewport.panX, viewport.panY, viewport.zoom].every(Number.isFinite)
        || viewport.zoom < 0.001 || viewport.zoom > 16) throw new Error('视口参数无效')
    const foreground = patch.foreground ?? old.foreground
    const background = patch.background ?? old.background
    if (![foreground, background].every(c => /^#[a-f\d]{6}$/i.test(c))) throw new Error('颜色无效')
    let brushes = old.brushes
    if (patch.brush) {
      if (!isBrushTool(tool)) throw new Error('当前工具没有笔尖')
      validateBrush(patch.brush)
      brushes = { ...old.brushes, [tool]: structuredClone(patch.brush) }
    }
    this.tools = { ids, face, tool, foreground, background, viewport: { ...viewport }, brushes }
    return this.advance()
  }

  private checkSize({ width, height }: SelectSize) {
    if (this.size && (this.size.width !== width || this.size.height !== height))
      throw new Error('画幅变化，请重新读取选区')
  }

  async select(token: Token, state: ImageState, command: SelectionCommand | null,
    worker: Parameters<typeof executeSelection>[0], signal?: AbortSignal) {
    this.check(token)
    const { width, height } = state.canvas
    this.checkSize(state.canvas)
    const active = signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal
    active.throwIfAborted()
    const next = command && await executeSelection(worker, this.coverage, state.canvas, command, active)
    this.check(token)
    if (this.ceiling && next) {
      const clipped = await executeSelection(worker, next, state.canvas, { type: 'limit', ceiling: this.ceiling }, active)
      this.check(token)
      this.limited.set(next, clipped)
    }
    active.throwIfAborted()
    this.checkSize(state.canvas)
    if (width !== state.canvas.width || height !== state.canvas.height) throw new Error('画幅已变化')
    this.history.recordSelection(this.coverage, next)
    this.coverage = next
    this.size = { width, height }
    return this.advance()
  }

  stepSelection(token: Token, state: ImageState, redo: boolean) {
    this.check(token)
    this.checkSize(state.canvas)
    const next = this.history.stepSelection(redo)
    if (next === undefined) throw new Error('没有可恢复的选区步骤')
    this.coverage = next
    return this.advance()
  }

  plan(token: Token, state: ImageState, edit: EditRequest,
    options: { background?: boolean; newID?: () => string; selections?: StrokeSelections } = {}) {
    this.check(token)
    this.checkSize(state.canvas)
    if (!Object.hasOwn(editCatalog, edit.op)) throw new Error('未知的图像操作')
    const rule = editCatalog[edit.op]
    if (this.shared) {
      const { layerID, face } = this.shared.binding
      this.shared.checkTarget(state, layerID, face)
      if (this.ceiling && (rule.output === 'document' || rule.output === 'canvas')) {
        // 仅允许能够在最终混合时落实覆盖上限的操作。整组属性、重画或变换不能借道提交。
        switch (edit.op) {
          case 'brush': case 'erase': case 'dodge': case 'burn':
          case 'fill': case 'bucket': case 'gradient': case 'invert':
            this.shared.checkTarget(state, edit.id, edit.face)
            break
          default:
            throw new Error('操作超出共享范围，请使用带蒙版的独立效果')
        }
      }
    }
    const selection = this.ceiling && this.coverage ? this.limited.get(this.coverage) : this.ceiling ?? this.coverage
    if (selection === undefined) throw new Error('选区范围已失效，请重新选择')
    const plan = preflightEdit(state, edit, {
      writable: this.writable, background: !!options.background, selection,
    }, options.newID ?? noAllocation)
    if (this.ceiling && plan.destructive) throw new Error('操作会改变共享范围外的图像')
    if (rule.target !== 'face' || !selection) return { ...plan, selection: null }
    // At most one private copy per effective selection in this stroke group.
    // A changed selection can never reuse an earlier mask.
    let snapshot = options.selections?.get(selection)
    if (!snapshot) {
      snapshot = structuredClone(selection)
      options.selections?.set(selection, snapshot)
    }
    return { ...plan, selection: snapshot }
  }

  private target(token: Token, state: ImageState) {
    this.check(token)
    this.checkSize(state.canvas)
    if (this.tools.ids.length !== 1) throw new Error('请指定唯一的编辑目标')
    if (!this.writable) throw new Error('文档只读')
    this.shared?.checkTarget(state, this.tools.ids[0]!, this.tools.face)
    return requireLayer(state.layers, this.tools.ids[0]!)
  }

  adjust(token: Token, state: ImageState, adjustment: Adjustment) {
    const layer = this.target(token, state)
    if (this.ceiling) throw new Error('整层调整超出共享范围，请使用带蒙版的独立调整层')
    if (this.tools.face === 'mask') throw new Error('请切换到调整属性')
    const plan = this.plan(token, state, { op: 'update_layers', layers: [{ id: layer.id, adjustment }] })
    if (plan.kind !== 'layers') throw new Error('调整图层计划无效')
    return plan
  }

  stroke(token: Token, state: ImageState, samples: readonly Sample[], dynamics?: BrushDynamics, selections?: StrokeSelections) {
    const layer = this.target(token, state)
    const { tool, face, foreground, background, brushes } = this.tools
    if (!isBrushTool(tool)) throw new Error('请先选择笔尖工具')
    const plan = this.plan(token, state, { op: tool === 'eraser' ? 'erase' : tool, id: layer.id, face }, { selections })
    if (!samples.length) throw new Error('缺少笔迹')
    const settings = structuredClone(brushes[tool])
    const fine = settings.preset?.version === 2
    if (fine) {
      if (dynamics !== undefined) settings.dynamics = structuredClone(dynamics)
    } else {
      if (dynamics !== undefined) throw new Error('旧笔尖不支持沿程轨迹')
      let last = -Infinity
      for (const { x, y, time, pressure } of samples) {
        if (pressure === undefined || ![x, y, time, pressure].every(Number.isFinite) || pressure < 0 || pressure > 1 || time < last)
          throw new Error('笔迹采样无效')
        last = time
      }
    }
    const input = new BrushInput(samples[0]!, fine ? 'program' : 'pen', settings)
    const points = [input.start, ...input.read(samples.slice(1), true)]
    const mask = face === 'mask'
    return {
      ...plan, id: layer.id, points, limited: !!this.ceiling,
      options: { tool, settings, mask, lockAlpha: !mask && !!layer.locked_transparency,
        color: tool === 'eraser' ? background : foreground },
    }
  }

  close() {
    this.lifetime.abort()
    this.history.resetSelections()
    this.ceiling = null
    this.limited = new WeakMap()
    this.coverage = null
  }
}

function noAllocation(): never {
  throw new Error('当前操作不能创建图层')
}
