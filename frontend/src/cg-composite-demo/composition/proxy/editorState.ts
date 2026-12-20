import { inspections } from './fusion.ts'
import type { ProxyWork } from '../useComposition.ts'
export const previews = {
  ...inspections,
  composite: '合成',
  lights: '仅补光',
  shadows: '仅投影',
  guides: '叠加网格',
} as const
export const editors = {
  check: ['检查', '切换通道检查当前主体。只影响预览，完成后回到合成。'],
  warp: ['拖动', '按住画面上的模型拖动。拖动已有控制点可继续修改。'],
  fixed: ['固定', '点击放置锚点，周边保持未变形的形状。拖动锚点可移位。'],
  push: ['推拉', '在模型上向上拖动拉近局部，向下拖动推远。建议查看机位深度或侧面。'],
  trim: ['隐藏面', '沿绑定视角穿透选择，松手隐藏笔下的前后两侧三角面。仅作用于当前部件，不自动封口。'],
  split: ['拆成部件', '穿透选中前后两侧三角面并拆出部件。撤销可合回。两侧切口不自动封口。'],
  photo: ['用贴图', '刷过处优先使用贴图，逐渐撤去模型提供的受光位置与自身遮光。外投影不变。'],
  model: ['用模型', '刷过处以模型为基础，保留贴图细节。只在网格覆盖处生效。'],
  reset: ['擦除', '擦去手绘选择，恢复当前受光方式。'],
} as const

export function isBrush(tool: ProxyWork['tool']) {
  return tool === 'photo' || tool === 'model' || tool === 'reset'
}
