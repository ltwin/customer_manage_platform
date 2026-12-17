import type { ImageLayer, ImageState } from '../api.ts'
import type { BrushTool } from './brush.ts'
import { planLayerEdit, requireLayer, type LayerEdit } from './editPlan.ts'
import { brushBlockReason, paintBlockReason } from './fill.ts'
import { layerPath } from './layerPick.ts'
import { planLayerMerge } from './layerStack.ts'
import type { Selection } from './selection.ts'

export type Face = 'image' | 'mask'
type FaceEdit = 'brush' | 'erase' | 'dodge' | 'burn' | 'fill' | 'bucket' | 'gradient' | 'invert' | 'copy_selection'

// 规范化输入的目标部分，用于选择执行器、检查编辑条件和预估依赖。
// 参数和授权由具体执行器复核。这里的结果不能直接作为服务端写入凭据。
export type EditRequest =
  | LayerEdit
  | { op: FaceEdit; id: string; face: Face }
  | { op: 'load_mask' | 'apply_mask' | 'transform'; id: string }
  | { op: 'repaint'; id: string; face?: Face }
  | { op: 'merge'; ids: readonly string[] | null }
  | { op: 'sample' | 'inspect_image'; id: string; face: Face }
  | { op: 'sample' | 'inspect_image'; id?: never; face?: never }
  | { op: 'set_context' | 'select' | 'rename' | 'place' | 'resize_canvas' }
  | { op: 'crop'; discardPixels?: boolean }
  | { op: 'paint_image'; id?: string }
  | { op: 'export_image'; writeback?: boolean }

type Rule = {
  input: string
  target: 'document' | 'context' | 'layer' | 'stack' | 'face' | 'mask' | 'pixel'
  lock: 'read' | 'properties' | 'position' | 'paint' | 'destructive' | 'create'
  executor: 'context' | 'command' | 'page'
  output: 'context' | 'document' | 'preview' | 'canvas'
  background: boolean
}
const command = (input: string, target: Rule['target'], lock: Rule['lock']): Rule =>
  ({ input, target, lock, executor: 'command', output: 'document', background: false })
const page = (input: string, target: Rule['target'], lock: Rule['lock'], output: Rule['output'] = 'document', background = false): Rule =>
  ({ input, target, lock, executor: 'page', output, background })
const paint = (input: string) => page(input, 'face', 'paint')
export const editCatalog = {
  set_context: { input: '工具、颜色、目标、视口', target: 'context', lock: 'read', executor: 'context', output: 'context', background: false },
  select: page('形状、运算、羽化或已共享范围', 'context', 'read', 'context'),
  sample: page('取样点、来源、范围', 'face', 'read', 'context'),
  rename: command('文档名', 'document', 'properties'),
  place: page('获准素材和置入变换', 'stack', 'create'),
  crop: page('裁切框和裁外处理方式', 'document', 'destructive'),
  resize_canvas: command('画幅和原点', 'document', 'position'),
  translate: command('图层和位移', 'stack', 'position'),
  add_layers: command('图层定义和插入位置', 'stack', 'create'),
  update_layers: command('图层属性、调整参数或蒙版属性', 'layer', 'properties'),
  duplicate_layers: command('复制源', 'stack', 'create'),
  remove_layers: command('待删除子树', 'stack', 'destructive'),
  reparent_layers: command('图层、目标和方向', 'stack', 'position'),
  group: command('同级图层和组定义', 'stack', 'position'),
  ungroup: command('图层组', 'stack', 'position'),
  merge: page('向下、所选或可见范围', 'stack', 'destructive'),
  mask: command('图层和蒙版初值或移除', 'layer', 'properties'),
  apply_mask: page('启用的像素层蒙版', 'mask', 'destructive'),
  load_mask: page('蒙版和选区运算', 'mask', 'read', 'context'),
  copy_selection: page('拷贝源和选区', 'face', 'create'),
  brush: paint('笔尖、前景色和轨迹'),
  erase: paint('笔尖、背景色和轨迹'),
  dodge: paint('笔尖、明暗范围、曝光和轨迹'),
  burn: paint('笔尖、明暗范围、曝光和轨迹'),
  fill: paint('颜色和不透明度'),
  bucket: paint('起点、颜色、容差和连续性'),
  gradient: paint('线段、类型、色标和透明度'),
  invert: paint('编辑面和选区'),
  transform: page('绝对变换和采样源', 'pixel', 'position', 'document', true),
  repaint: page('初始来源、输出组和新参数', 'face', 'paint'),
  paint_image: page('绘画代码、参数、种子和目标', 'pixel', 'paint', 'document', true),
  inspect_image: page('回看来源、区域和大小', 'document', 'read', 'preview'),
  export_image: page('编码格式、铺底和落点', 'document', 'read', 'canvas', true),
} as const satisfies Record<EditRequest['op'], Rule>

type Options = { writable: boolean; selection: Selection | null; background: boolean }
const brushTools: Partial<Record<FaceEdit, BrushTool>> = {
  brush: 'brush', erase: 'eraser', burn: 'burn', dodge: 'dodge',
}

export function preflightEdit(state: ImageState, edit: EditRequest, options: Options, newID: () => string) {
  if (!Object.hasOwn(editCatalog, edit.op)) throw new Error('未知的图像操作')
  const rule = editCatalog[edit.op]
  if (options.background && !rule.background) throw new Error('此操作不能转入后台')
  if (!options.writable && (rule.output === 'document' || rule.output === 'canvas')) throw new Error('文档只读')
  const { selection } = options
  if (selection && (selection.width !== state.canvas.width || selection.height !== state.canvas.height))
    throw new Error('画幅已变化，请重新指定选区')

  const reads = new Set(['canvas'])
  const writes = new Set<string>()
  const index = new Map(state.layers.map(l => [l.id, l]))
  const read = (l: ImageLayer) => {
    reads.add('layer:' + l.id)
    if (l.kind === 'pixel') reads.add('layer:' + l.id + ':pixels')
    if (l.mask) reads.add('layer:' + l.id + ':mask')
  }
  const readAll = () => {
    reads.add('layers')
    state.layers.forEach(read)
  }
  const target = (id: string, writing: boolean) => {
    const l = requireLayer(state.layers, id)
    reads.add('layers')
    for (const node of layerPath(l, index)) {
      reads.add('layer:' + node.id)
      if (writing && node.locked_all) throw new Error('请先解除图层或所在组的全部锁定')
    }
    return l
  }
  let destructive = false
  const result = () => ({ rule, destructive, reads: [...reads].sort(), writes: [...writes].sort() })
  switch (edit.op) {
    case 'set_context':
    case 'select':
      break
    case 'rename':
      reads.add('meta')
      writes.add('meta')
      break
    case 'sample':
    case 'inspect_image':
      if (edit.id === undefined) readAll()
      else {
        const l = target(edit.id, false)
        if (edit.face === 'mask') {
          if (!l.mask) throw new Error('图层蒙版已移除')
          reads.add('layer:' + l.id + ':mask')
        } else if (l.kind === 'pixel') read(l)
        else readAll()
      }
      break
    case 'export_image':
      readAll()
      destructive = !!edit.writeback
      break
    case 'place':
      reads.add('layers')
      writes.add('layers')
      break
    case 'resize_canvas':
    case 'crop':
      destructive = edit.op === 'crop' && !!edit.discardPixels
      reads.add('layers')
      writes.add('canvas')
      for (const layer of state.layers) {
        const unit = 'layer:' + layer.id
        if (layer.kind === 'pixel' || layer.mask) {
          reads.add(unit)
          writes.add(unit)
        }
        if (destructive) {
          read(layer)
          if (layer.kind === 'pixel') writes.add(unit + ':pixels')
          if (layer.mask) writes.add(unit + ':mask')
        }
      }
      break
    case 'merge': {
      const plan = planLayerMerge(state.layers, edit.ids)
      if (plan.error !== null) throw new Error(plan.error)
      reads.add('layers')
      writes.add('layers')
      plan.render.forEach(read)
      for (const id of plan.ids) {
        const l = target(id, true)
        writes.add('layer:' + id)
        if (l.kind === 'pixel') writes.add('layer:' + id + ':pixels')
        if (l.mask) writes.add('layer:' + id + ':mask')
      }
      destructive = true
      return { ...result(), kind: 'merge' as const, merge: plan }
    }
    case 'load_mask':
    case 'apply_mask':
    case 'transform': {
      const layer = target(edit.id, edit.op !== 'load_mask')
      const key = 'layer:' + edit.id
      if (edit.op !== 'transform' && !layer.mask) throw new Error('请先添加图层蒙版')
      if (layer.mask) reads.add(key + ':mask')
      if (edit.op === 'load_mask') break
      if (layer.kind !== 'pixel' || layer.locked_pixels) throw new Error('请先选中未锁定的像素图层')
      if (edit.op === 'apply_mask') {
        if (!layer.mask?.enabled || layer.locked_transparency) throw new Error('请启用蒙版并解除透明像素锁定')
        writes.add('layers')
        destructive = true
      } else if (!layer.manifest_root_id || layerPath(layer, index).some(l => l.locked_position))
        throw new Error('请先选中有内容且位置未锁定的像素图层')
      reads.add(key + ':pixels')
      writes.add(key)
      writes.add(key + ':pixels')
      if (layer.mask) writes.add(key + ':mask')
      break
    }
    case 'paint_image':
    case 'repaint': {
      if (edit.id === undefined) {
        reads.add('layers')
        writes.add('layers')
        break
      }
      const l = target(edit.id, true)
      if (edit.op === 'repaint' && edit.face === 'mask') {
        if (!l.mask) throw new Error('图层蒙版已移除')
        reads.add('layer:' + l.id + ':mask')
        writes.add('layer:' + l.id + ':mask')
        break
      }
      if (l.kind !== 'pixel' || l.locked_pixels || l.transform_source) throw new Error('请选中可绘制的普通像素层')
      reads.add('layer:' + l.id + ':pixels')
      writes.add('layer:' + l.id + ':pixels')
      break
    }
    case 'brush': case 'erase': case 'burn': case 'dodge':
    case 'fill': case 'bucket': case 'gradient': case 'invert': case 'copy_selection': {
      const l = target(edit.id, true)
      const mask = edit.face === 'mask'
      if (!mask && edit.face !== 'image') throw new Error('编辑面无效')
      const tool = brushTools[edit.op]
      const copy = edit.op === 'copy_selection'
      const error = tool ? brushBlockReason(state, l, mask, selection, tool) : paintBlockReason(state.layers, l, mask, selection, copy)
      if (error) throw new Error(error)
      const key = 'layer:' + l.id + (mask ? ':mask' : ':pixels')
      reads.add(key)
      writes.add(copy ? 'layers' : key)
      destructive = !copy && !mask && !!l.transform_source
      break
    }
    default: {
      const plan = planLayerEdit(state, edit, newID)
      destructive = edit.op === 'remove_layers' || (edit.op === 'mask' && !edit.mask)
      return { ...plan, kind: 'layers' as const, rule, destructive }
    }
  }
  return { ...result(), kind: 'operation' as const }
}
