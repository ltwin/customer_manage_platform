import { venues } from '../shootexpo/data.ts'
import type { CanvasNode } from '../creative-canvas/editor/api.ts'

export const stages = [
  ...venues.map((v) => ({ key: v.id, title: v.title, note: v.hint, detail: v.note, group: '展馆' })),
  ...[
    ['small', 4, 4, 4],
    ['medium', 6, 5, 4],
    ['large', 8, 6, 5],
  ].map(([id, w, d, h], i) => ({
    key: 'studio_' + id,
    title: ['小型棚', '中型棚', '大型棚'][i],
    note: w + ' × ' + d + ' × ' + h + ' m',
    detail: '无影棚示意，宽 × 深 × 高 ' + w + ' × ' + d + ' × ' + h + ' m。核对可用退距和吊顶。',
    group: '无影棚',
  })),
  {
    key: 'custom',
    title: '自定实景',
    note: '参考图或现场尺寸',
    detail: '先从参考图和实测尺寸建立场景大型，未知尺度写明假设。',
    group: '自定义',
  },
  {
    key: 'empty',
    title: '自由搭景',
    note: '棚拍与合成空间分开',
    detail: '区分实拍场地和目标空间，按需自建几何体。',
    group: '自定义',
  },
]
export const realProps = ['待确认', '空手', '只有握柄', '有实物']
export const productions = ['待定', '纯实拍', 'CG 半合成', 'CG 全合成']
export const initialConditions = {
  theme: '',
  venue: '',
  prop: realProps[0],
  method: productions[0],
  limits: '',
  card: '',
  subjects: '未指定',
}
export type Conditions = typeof initialConditions & {
  request?: string
  count?: string
  research?: string
  character?: boolean
}
export type Task = 'idea' | 'scout' | 'compose' | 'light' | 'review' | 'render' | 'brief'
export const skillFor: Record<Task, string> = {
  idea: 'shoot-direction',
  scout: 'shoot-location',
  compose: 'shoot-previs',
  light: 'shoot-lighting',
  review: 'shoot-review',
  render: 'shoot-render',
  brief: 'shoot-handoff',
}
export function contextOf(b: Conditions, source?: CanvasNode) {
  const place = stages.find((v) => v.key === b.venue)
  return [
    source?.data.content_revision_id
      ? '参考画布卡 @[' + source.data.content_revision_id + '] ，以选定修订为准。'
      : '',
    b.theme.trim() ? '创意　' + b.theme.trim() : '',
    place ? '场地　' + place.title + '（' + place.key + '）　' + place.detail : '',
    b.subjects !== '未指定' ? '主体　' + b.subjects : '',
    b.method !== '待定' ? '制作　' + b.method : '',
    b.subjects === '空镜'
      ? '只做环境，不放人物或手持物。'
      : b.prop === '空手'
        ? '已确认空手，不添加手持物。'
        : b.prop === '只有握柄'
          ? '实拍只有握柄。完整数字道具仅作合成目标，分别标清。'
          : b.prop === '有实物'
            ? '携带实物，未说明的类型和规格先确认。'
            : '道具未确认。需要实物时先问实际带什么。',
    b.limits.trim() ? '现场限制　' + b.limits.trim() : '',
  ]
    .filter(Boolean)
    .join('\n')
}
export function requestOf(task: Task, b: Conditions, source?: CanvasNode) {
  const suffix: Record<Task, string> = {
    idea: '请先和我讨论拍摄动机与画面方向。只做我委托的部分，未确认的条件列为待确认。',
    scout: '先做现场可行性勘察，说明取景、退距与用灯。若我明确要求建空镜才建场景。',
    compose:
      '请按已确认的条件与数量在画布设计分镜。允许检索姿态资产，按情绪修改动作和构图。先核对角色与实物，再为每个候选建立可编辑 3D，保留原稿。不要擅自生成图片或收录。',
    light: '只讨论用光方向及现场可行性。',
    review: '只评审当前镜。',
    render: '只准备提示词。',
    brief: '整理已选分镜。',
  }
  return [contextOf(b, source), suffix[task]].filter(Boolean).join('\n')
}
