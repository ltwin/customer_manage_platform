import type { EditorStore, DisplayMode } from './state/sceneStore.ts'
import type { Engine } from './render/engines.ts'

export const looks = [
  { value: 'solid', label: '白模', subtitle: '观察轮廓与姿态' },
  { value: 'workbench', label: '工作台', subtitle: '现场灯光与材质' },
  { value: 'realtime_gi', label: '实时 GI', subtitle: '含间接光与反射' },
  { value: 'preview', label: '材质预览', subtitle: '固定环境光' },
  { value: 'wireframe', label: '线框', subtitle: '查看几何结构' },
] as const
export type Look = (typeof looks)[number]['value']
export const lookOf = (mode: DisplayMode, engine: Engine): Look => (mode === 'rendered' ? engine : mode)
export function chooseLook(ui: EditorStore, value: Look) {
  if (value === 'workbench' || value === 'realtime_gi') ui.setState({ display: 'rendered', viewEngine: value })
  else ui.setState({ display: value })
}
