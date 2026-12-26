import { version as studioVersion } from '../shootbinding/version.ts'
import { currentAccount, send, read, type CanvasNode } from '../creative-canvas/editor/api.ts'
import { uploadFile, type MediaCapabilities } from '../creative-canvas/editor/media.ts'
import { allViews, characterOf, type Character } from '../creative-canvas/assets/character.ts'
import { projectPlacement } from '../creative-canvas/assets/operations.ts'
import type { Asset } from '../creative-canvas/editor/api.ts'
import { post } from '../shootdemo/data.ts'
import { fetchCanvas } from '../shootexpo/data.ts'

export const usableCard = (c?: Character) =>
  !!(
    c?.name.trim() &&
    c.appearance.trim() &&
    allViews(c).some((v) => v.view !== 'detail' && v.content_revision_id)
  )
export const projectCards = (nodes: CanvasNode[]) =>
  nodes.filter(
    (n) =>
      n.metadata.type_key === 'core.character' &&
      n.status.content_state !== 'unavailable' &&
      usableCard(characterOf(n.content)),
  )
export const forNode = (n: CanvasNode) => ({
  node: n.id,
  base: n.data.content_revision_id,
  data_revision: n.data_revision,
})
type RecordResult = { node: string; revision: string; asset?: string; change?: string }
type CardCommand = {
  canvas: string
  proposal_run_id?: string
  card?: Character
  file?: boolean
  source?: { output: string; execution: string; picture: string }
} & Partial<ReturnType<typeof forNode>>

// Keep the same operation across connection loss or a refresh. The node and
// receipt must agree before resuming a conversation or filing in the library.
export function cardCommands(account: string, canvas: string) {
  const entries = new Map<string, { id: string; created: string; key: string }>()
  return async (payload: CardCommand, receipt?: { id: string; created: string }) => {
    if (currentAccount() !== account || payload.canvas !== canvas) throw Error('当前账号或画布已变化')
    const slot =
      studioVersion +
      '.role.op.' +
      account +
      '.' +
      canvas +
      '.' +
      (payload.node ?? 'create') +
      (payload.file ? '.library' : '')
    const key = JSON.stringify(payload)
    let op = entries.get(slot)
    try {
      if (!op) op = JSON.parse(sessionStorage.getItem(slot) ?? 'null')
    } catch {
      /* no storage */
    }
    if (receipt) op = { ...receipt, key }
    if (!op || op.key !== key) op = { id: crypto.randomUUID(), created: new Date().toISOString(), key }
    entries.set(slot, op)
    try {
      sessionStorage.setItem(slot, JSON.stringify(op))
    } catch {
      /* memory fallback */
    }
    const result = await send<RecordResult>(
      account,
      '/' + studioVersion + '/project-card',
      JSON.stringify({ created_at: op.created, payload }),
      op.id,
    )
    const n = (await fetchCanvas(canvas)).nodes.find(
      (n) =>
        n.id === result.node &&
        n.data.content_revision_id === result.revision &&
        n.metadata.type_key === 'core.character',
    )
    if (!n || !characterOf(n.content) || (payload.file && !result.asset))
      throw Error('保存后卡片已被移除或变更，请重新核对画布。')
    entries.delete(slot)
    try {
      sessionStorage.removeItem(slot)
    } catch {
      /* memory fallback */
    }
    return n
  }
}
export function reuseCard(account: string, canvas: string, asset: Asset) {
  const place = projectPlacement(account, [asset], { canvas })
  return async () => {
    const lookup = async () =>
      projectCards((await fetchCanvas(canvas)).nodes).find(
        (n) => n.data.content_revision_id === asset.content_revision_id,
      )
    const present = await lookup()
    if (present) return present
    await place()
    const n = await lookup()
    if (!n) throw Error('找不到可用的角色主图，请检查版本或补图。')
    return n
  }
}

// Staging and placing in one canvas change avoids publishing a personal asset
// and avoids a phantom blank node on a failed upload.
export async function addReference(canvas: string, file: File) {
  const account = currentAccount()
  const cap = await read<MediaCapabilities>('/media-capabilities')
  if (!account) throw Error('请先登录')
  const upload = await uploadFile(file, { kind: 'staged' }, cap, () => {})
  if (upload.state !== 'ready') throw Error('图片上传失败，请换图重试')
  const c = await fetchCanvas(canvas)
  if (currentAccount() !== account) throw Error('登录账号已变更')
  const id = 'cwnode_' + crypto.randomUUID()
  const x = Math.max(
    80,
    ...c.nodes.filter((n) => !n.parent_id).map((n) => n.metadata.x + n.metadata.width + 64),
  )
  await post('/canvases/' + canvas + '/commands', {
    type: 'batch',
    expected_topology_revision: c.topology_revision,
    read_set: [],
    actions: [
      { type: 'add_node', node_id: id, type_key: 'core.image', title: file.name.slice(0, 80), x, y: 80 },
      { type: 'fill_from_upload', node_id: id, upload_id: upload.id },
    ],
  })
  const placed = (await fetchCanvas(canvas)).nodes.find((n) => n.id === id)
  if (!placed?.data.content_revision_id) throw Error('未能确认画布图片，请核对画布。')
  return { id: placed.data.content_revision_id, title: placed.metadata.title || file.name }
}
