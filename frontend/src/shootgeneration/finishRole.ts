import {
  currentAccount,
  read,
  type Asset,
  type Canvas,
  type CanvasNode,
  type Content,
} from '../creative-canvas/editor/api.ts'
import { characterOf, type View, type Character } from '../creative-canvas/assets/character.ts'
import { fetchCanvas } from '../shootexpo/data.ts'
import { cardCommands, forNode, reuseCard } from '../shootstudio/characters.ts'
import { visibleImage, withSheet, type TargetStyle } from './role.ts'
import type { Research } from '../shootroom/study.ts'

export async function checkedAsset(r: Research) {
  if (!r.reuse) throw Error('请重新选择库中的角色卡。')
  const item = await read<Asset>('/assets/' + encodeURIComponent(r.reuse.asset))
  if (
    item.kind !== 'character' ||
    item.content_revision_id !== r.reuse.revision ||
    item.unavailable ||
    item.deleted_at
  )
    throw Error('库中卡片已更新或失效，请重新选卡。')
  return item
}
export function reuseSelected(c: Canvas, r: Research) {
  return checkedAsset(r).then((item) => reuseCard(currentAccount()!, c.id, item)())
}

// The new view and the source pictures stay on their exact revisions. A
// change to any chosen base requires a new review, not a silent fork.
export async function finishRole(
  c: Canvas,
  r: Research,
  role: Character,
  picture: string,
  style: TargetStyle,
  generated = false,
  operation?: { id: string; created: string },
  source?: { output: string; execution: string },
  angle?: View['view'],
): Promise<CanvasNode> {
  const owner = currentAccount()
  if (!owner) throw Error('请重新登录')
  const fresh = await fetchCanvas(c.id)
  // 同一张图可以在画布上有多个副本。生成回执只认原输出节点。
  const image = visibleImage(
    source ? fresh.nodes.filter((n) => n.id === source.output) : fresh.nodes,
    picture,
  )
  if (!image || role.sources.some((s) => !visibleImage(fresh.nodes, s.content_revision_id)))
    throw Error('设定图或选定的参考已变化，请重新核对。')
  if (
    source &&
    (image.status.latest_execution_id !== source.execution ||
      image.status.active_execution_id ||
      image.status.generation_state !== 'succeeded' ||
      image.status.apply_state !== 'applied')
  )
    throw Error('当前显示图不是刚才的生成结果，请先核对。')
  let base: CanvasNode | undefined, existing: Character | undefined
  if (r.originalCard) {
    base = fresh.nodes.find(
      (n) => n.metadata.type_key === 'core.character' && n.data.content_revision_id === r.originalCard,
    )
    if (!base) throw Error('原卡有改动，未覆盖手改。请先核对画布卡。')
    const content = await read<Content>('/content-revisions/' + encodeURIComponent(r.originalCard))
    existing = characterOf(content)
    if (!existing || existing.name !== role.name || (existing.variant && role.variant !== existing.variant))
      throw Error('请核对原卡的角色名与服装。')
  }
  const card = withSheet(role, picture, style, generated, r.missing, existing, angle)
  const save = cardCommands(owner, c.id)
  return save(
    {
      canvas: c.id,
      proposal_run_id: r.turn,
      ...(base ? forNode(base) : {}),
      card,
      ...(source ? { source: { ...source, picture } } : {}),
    },
    operation,
  )
}
