import type { Canvas, CanvasNode } from '../creative-canvas/editor/api.ts'
import type { Versions } from '../creative-canvas/editor/generation.ts'
import type { Approval } from './approval.ts'
import { visibleImage } from './role.ts'

// 提交时已冻结输入。出图后，画布布局和下一次生成的草稿都不再是这张图的依赖。
export function sheetSource(c: Canvas, a: Approval, picture: string, versions?: Versions) {
  const target = c.nodes.find((n) => n.id === a.output)
  if (c.archived) return { issue: '项目已归档。' }
  if (!a.role || !a.execution || a.output !== a.operation.payload.node_id)
    return { issue: '无法核对本次生成回执。' }
  if (
    !target ||
    target.status.active_execution_id ||
    target.status.generation_state !== 'succeeded' ||
    target.status.apply_state !== 'applied' ||
    target.status.latest_execution_id !== a.execution
  )
    return { issue: '生成任务已变更或结果未应用，请核对图片节点。' }
  if (
    !visibleImage([target], picture) ||
    !target.data.selected_version_id ||
    (a.review && a.review !== picture)
  )
    return { issue: '三视图已更换或不可用，请核对原图。' }

  const { card, research } = a.role
  // 固定主版本时，最新任务即使已完成，节点也可能仍在显示上一次的图片。
  if (versions) {
    const selected = versions.items.find((v) => v.id === versions.selected_version_id)
    if (
      !selected ||
      selected.id !== target.data.selected_version_id ||
      selected.node_id !== a.output ||
      selected.execution_id_snapshot !== a.execution ||
      selected.content_revision_id !== picture
    )
      return { issue: '当前主图不属于本次生成，请切回本次生成的版本。' }
    if (
      selected.inputs.length !== card.sources.length ||
      selected.inputs.some((v, i) => v.content_revision_id !== card.sources[i]?.content_revision_id)
    )
      return { issue: '生成时使用的参考图与确认记录不符，请核对。' }
  }
  const pictures: CanvasNode[] = []
  for (const source of card.sources) {
    const image = visibleImage(c.nodes, source.content_revision_id)
    if (!image) return { issue: '参考图已替换或移除，请恢复原图后再核对。' }
    pictures.push(image)
  }
  if (
    research.originalCard &&
    !c.nodes.some(
      (n) =>
        n.metadata.type_key === 'core.character' &&
        n.status.content_state !== 'unavailable' &&
        n.data.content_revision_id === research.originalCard,
    )
  )
    return { issue: '原角色卡已更改或移除，请重新核对造型。' }
  return { target, pictures }
}
