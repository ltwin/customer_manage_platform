import type { components } from '../../api/schema'
import type { ChatAttachment } from '../home/chatAttachments.ts'
import type { Canvas, Content } from './api.ts'
import type { PromptReference, SceneRefDraft } from './promptReferences.ts'

export type { SceneRefDraft }
// 一条消息最多引用几个不同的场景，与服务端 maxSceneRefs 一致；
// 每处引用最多 50 个物件。
export const maxSceneRefs = 5
export const maxSceneRefObjects = 50

export type AgentMaterialKind = 'text' | 'image' | 'character'

export function isAgentMaterialKind(value: unknown): value is AgentMaterialKind {
  return value === 'text' || value === 'image' || value === 'character'
}

export type AgentMaterial = {
  id: string
  // Distinct uses can share one immutable revision, but have different names.
  alias?: string
  title: string
  kind: AgentMaterialKind
  // 资产库选的带着内容，引用处能显示缩略图和预览。
  content?: Content
}
export const mentionKey = (item: AgentMaterial) => item.alias ?? item.id

// Draft identity is per named use. Only the real revision ID goes on the wire.
export function draftMaterials(items: readonly AgentMaterial[]) {
  const result = new Map<string, AgentMaterial>()
  for (const item of items) {
    const { id, title, kind, alias } = item
    result.set(mentionKey(item), { id, title, kind, ...(alias && { alias }) })
  }
  return [...result.values()]
}

export function agentReferences(
  canvas: Canvas | null | undefined,
  saved: AgentMaterial[],
): PromptReference[] {
  const materials = new Map<string, PromptReference>()
  for (const node of canvas?.nodes ?? []) {
    const id = node.data.content_revision_id
    const kind = node.content?.kind
    if (!id || !isAgentMaterialKind(kind)) continue
    materials.set(id, {
      key: id,
      sourceID: id,
      revisionID: id,
      title: node.metadata.title || '素材',
      ...(kind === 'image' && { removable: true }),
      kind,
      label: kind === 'image' ? '图片' : kind === 'character' ? '角色卡' : '文本',
      content: node.content,
      connected: false,
    })
  }
  for (const item of saved) {
    const previous = materials.get(item.id)
    const key = mentionKey(item)
    materials.set(key, {
      ...previous,
      key,
      sourceID: key,
      revisionID: item.id,
      title: item.title,
      kind: item.kind,
      label: item.kind === 'image' ? '图片' : item.kind === 'character' ? '角色卡' : '文本',
      content: item.content ?? previous?.content,
      ...(item.kind === 'image' && { removable: true }),
      connected: false,
    })
  }
  return [...materials.values()]
}
// 粘贴或上传的图片：输入框里按本机的 key 引用，上传完才有内容修订。
export function uploadReferences(
  items: readonly ChatAttachment[],
): PromptReference[] {
  return items.map((item) => ({
    key: item.key,
    sourceID: item.key,
    revisionID: item.state === 'ready' ? (item.revisionID ?? null) : null,
    title: item.title,
    kind: 'image',
    label: '图片',
    thumbnail: item.preview,
    ...(item.state === 'ready' ? {} : { state: item.state }),
    connected: false,
  }))
}
// 每插入一次场景引用生成一个本机键：同一个场景可以在一条消息里引用几次，
// 每次带不同的物件。键写进去就不再改，改引用是换一个新键。
export function sceneRefKey(): string {
  return `sref_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`
}
// 场景引用标签上的字：标题 · 名称1、名称2 +N；没有名称的物件显示「未命名」。
export function sceneRefTitle(ref: SceneRefDraft): string {
  const title = ref.title || (ref.image ? '未命名图像文档' : '未命名场景')
  if (!ref.objectIDs.length) return title
  const names = ref.objectIDs.map((_, i) => ref.names[i] || '未命名')
  const shown = names.slice(0, 2).join('、')
  return `${title}${ref.image ? '：' : ' · '}${shown}${ref.mask ? ' · 蒙版' : ''}${names.length > 2 ? ` +${names.length - 2}` : ''}`
}
export function sceneReferences(
  refs: Readonly<Record<string, SceneRefDraft>>,
): PromptReference[] {
  return Object.entries(refs).map(([key, scene]) => ({
    key,
    sourceID: key,
    revisionID: null,
    title: sceneRefTitle(scene),
    kind: scene.image ? 'layered_image' : 'scene',
    label: scene.image ? '图像文档' : '场景',
    scene,
    connected: false,
  }))
}
// 正文里实际用到的场景和图像文档引用：存草稿和发送只带这些，删掉的引用留在表里给撤销用。
export function usedSceneRefs(
  text: string,
  refs: Readonly<Record<string, SceneRefDraft>>,
): Record<string, SceneRefDraft> {
  const used: Record<string, SceneRefDraft> = {}
  for (const match of text.matchAll(/@\[([\w-]+)\]/g)) {
    const ref = refs[match[1]]
    if (ref) used[match[1]] = ref
  }
  return used
}
// 两种文档引用共用正文顺序，与 scene_ref、image_ref 片段一一对应。
export function sceneRefsInOrder(
  text: string,
  refs: Readonly<Record<string, SceneRefDraft>>,
): SceneRefDraft[] {
  return [...text.matchAll(/@\[([\w-]+)\]/g)].flatMap((match) => {
    const ref = refs[match[1]]
    return ref ? [ref] : []
  })
}
// 正文里引用了几个不同的场景。
export function sceneCount(
  text: string,
  refs: Readonly<Record<string, SceneRefDraft>>,
): number {
  return new Set(
    Object.values(usedSceneRefs(text, refs)).filter(ref => !ref.image).map((ref) => ref.documentID),
  ).size
}
// 草稿保留有独立名称的图片引用和文档引用。本机上传键换成正式修订号。
export function revisionText(
  text: string,
  references: PromptReference[],
): string {
  return text.replace(/@\[([\w-]+)\]/g, (token, id: string) => {
    if (id.startsWith('mref_')) return token
    const revision = references.find((item) => item.sourceID === id)?.revisionID
    return revision ? `@[${revision}]` : token
  })
}
export function agentSegments(
  text: string,
  references: PromptReference[],
  onContent?: (title: string) => void,
): components['schemas']['CreativeAgentInstructionSegment'][] {
  const segments: components['schemas']['CreativeAgentInstructionSegment'][] =
    []
  let offset = 0
  for (const match of text.matchAll(/@\[([\w-]+)\]/g)) {
    const item = references.find((r) => r.sourceID === match[1])
    if (item?.scene) {
      if (match.index! > offset)
        segments.push({ type: 'text', text: text.slice(offset, match.index) })
      segments.push(item.scene.image ? {
        type: 'image_ref',
        image_document_id: item.scene.documentID,
        ...(item.scene.objectIDs.length ? { layer_ids: item.scene.objectIDs } : {}),
        ...(item.scene.mask && { mask: true }),
      } : {
        type: 'scene_ref',
        document_id: item.scene.documentID,
        ...(item.scene.objectIDs.length
          ? { object_ids: item.scene.objectIDs }
          : {}),
      })
      offset = match.index! + match[0].length
      continue
    }
    if (!item?.revisionID)
      throw new Error(
        item?.state ? '参考图还没上传好' : '引用素材已不可用，请重新选择',
      )
    if (match.index! > offset)
      segments.push({ type: 'text', text: text.slice(offset, match.index) })
    onContent?.(item.title)
    segments.push({ type: 'content_ref', content_revision_id: item.revisionID })
    offset = match.index! + match[0].length
  }
  if (offset < text.length)
    segments.push({ type: 'text', text: text.slice(offset) })
  return segments
}
export function referencedMaterials(
  text: string,
  references: PromptReference[],
): AgentMaterial[] {
  const ids = new Set(
    [...text.matchAll(/@\[([\w-]+)\]/g)].map((match) => match[1]),
  )
  return references.flatMap((item) =>
    item.revisionID &&
    item.sourceID &&
    ids.has(item.sourceID) &&
    isAgentMaterialKind(item.kind)
      ? [
          {
            id: item.revisionID,
            ...(item.sourceID.startsWith('mref_') && { alias: item.sourceID }),
            title: item.title,
            kind: item.kind,
            ...(item.content ? { content: item.content } : {}),
          },
        ]
      : [],
  )
}
