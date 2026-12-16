import type {
  Canvas,
  CanvasNode,
  ChangeResult,
  Content,
  GraphAction,
  GraphRead,
} from './api.ts'
import type { Draft } from './journal.ts'
import { localCreatedAt, structuralPreview } from './structuralPreview.ts'
import { canvasHistory, graphActionReadSet, parentFirst } from './graph.ts'

// An intent is one local edit: pending in the outbox, sent as the immutable
// job, or confirmed by a receipt the snapshot has not caught up with yet.
// The projection below paints intents over the snapshot so the canvas answers
// immediately; the server remains the only authority on what committed.
export type Receipt = {
  change_id: string
  inverse_of: string | null
  result_revision: string
  result_topology_revision: string
  object_results: ChangeResult['object_results']
  created_ids: string[]
  omitted_reference_ids: string[]
  id_mapping?: ChangeResult['id_mapping']
}
export type Intent = {
  id: string
  canvasID: string
  kind: 'actions' | 'undo' | 'redo'
  actions?: GraphAction[]
  // Display-only content for nodes created from library assets.
  preview?: Record<string, Content>
  /** 填充空节点时沿用的资产名称，只用于本机投影。 */
  titles?: Record<string, string>
  draftKey?: string
  draftValue?: Draft
  /** 撤销组：拖入文件的建节点与随后的上传绑定同组，一次撤销整批。 */
  changeGroupID?: string
  /** 撤销一批导入时立刻在本机隐藏的节点，不等服务器回执。 */
  hides?: string[]
  /** 撤销单节点填充时立刻在本机清空的节点。 */
  empties?: string[]
  state: 'pending' | 'sent' | 'confirmed'
  /** 本机记下这次修改的时间（RFC 3339）；本次新建的节点在确认前都用它作创建时间。 */
  stagedAt?: string
  // Undo/redo target resolved when the request was built.
  changeID?: string
  receipt?: Receipt
}
export const intentKinds = ['actions', 'undo', 'redo'] as const
export const intentStates = ['pending', 'sent', 'confirmed'] as const

// Mirrors NodeDefinitions on the server; only paints a node before its snapshot.
const defaultActions: Record<string, string[]> = {
  'core.text': [
    'move',
    'resize',
    'rename',
    'duplicate',
    'remove',
    'edit',
    'reference',
    'save_to_library',
  ],
  'core.link': [
    'move',
    'resize',
    'rename',
    'duplicate',
    'remove',
    'edit',
    'reference',
    'save_to_library',
  ],
  'core.image': [
    'move',
    'resize',
    'rename',
    'duplicate',
    'remove',
    'edit',
    'reference',
    'maximize',
    'download',
    'replace',
    'save_to_library',
  ],
  'core.video': [
    'move',
    'resize',
    'rename',
    'duplicate',
    'remove',
    'edit',
    'reference',
    'maximize',
    'download',
    'replace',
    'save_to_library',
  ],
  'core.audio': [
    'move',
    'resize',
    'rename',
    'duplicate',
    'remove',
    'edit',
    'reference',
    'download',
    'replace',
    'save_to_library',
  ],
  'core.character': [
    'move',
    'resize',
    'rename',
    'duplicate',
    'remove',
    'reference',
    'update_character',
    'maximize',
  ],
  'core.group': ['move', 'rename', 'duplicate', 'remove', 'ungroup'],
  // Document nodes share one definition on the server (documentDefinition).
  'core.scene': ['move', 'resize', 'rename', 'duplicate', 'remove', 'maximize'],
  'core.layered_image': ['move', 'resize', 'rename', 'duplicate', 'remove', 'maximize'],
}
const defaultPromptModes: Record<
  string,
  CanvasNode['capabilities']['prompt_mode']
> = {
  'core.text': 'draft',
  'core.link': 'draft',
  'core.image': 'draft',
  'core.video': 'draft',
  'core.audio': 'draft',
  'core.group': 'unavailable',
  'core.character': 'unavailable',
  'core.scene': 'unavailable',
  'core.layered_image': 'unavailable',
}
// 新建节点的默认尺寸，与服务端 defaultNodeSize 一致（PRD CV-14 / CV-B0 / CV-C0）。
export function defaultNodeSize(typeKey: string): {
  width: number
  height: number
} {
  switch (typeKey) {
    case 'core.image':
    case 'core.video':
      return { width: 300, height: 300 }
    case 'core.link':
      return { width: 300, height: 140 }
    case 'core.audio':
      return { width: 300, height: 120 }
    default:
      return { width: 300, height: 220 }
  }
}
export const defaultNodeWidth = 300
// 手动缩放约束，与服务端 minNodeWidth/maxNodeWidth/minNodeHeight 一致（PRD CV-17）。
export const nodeSizeLimits = { minWidth: 160, maxWidth: 1200, minHeight: 100 }
// 同服务端：媒体按原始画幅占满卡片；其余类型取默认高度。
// 读不到原始宽高时返回 fallback：画布卡片传当前高度（保持原高），新建预览默认 1:1。
export function fitMediaHeight(
  content: Content | undefined,
  width = defaultNodeWidth,
  kind: string = content?.kind ?? 'image',
  fallback = width,
): number {
  if (kind !== 'image' && kind !== 'video')
    return defaultNodeSize(`core.${kind}`).height
  const original = content?.media?.find((m) => m.role === 'original')
  return original?.width && original.height
    ? (width * original.height) / original.width
    : fallback
}
const layoutOnly = (actions: GraphAction[] | undefined) =>
  !!actions?.length &&
  actions.every((a) => a.type === 'move_node' || a.type === 'resize_node')
export const isLayoutOnlyIntent = (
  intent: Pick<Intent, 'kind' | 'actions'>,
): boolean => intent.kind === 'actions' && layoutOnly(intent.actions)
const local = (id: string) => id.startsWith('pending:')

// A burst of moves/resizes merges into the still-pending tail: later values
// win per node, so one command reaches the server.
export function coalesce(
  outbox: Intent[],
  next: Intent,
): { outbox: Intent[]; id: string } {
  const last = outbox.at(-1)
  if (
    last &&
    last.state === 'pending' &&
    last.canvasID === next.canvasID &&
    next.kind === 'actions' &&
    last.kind === 'actions' &&
    layoutOnly(last.actions) &&
    layoutOnly(next.actions)
  ) {
    const merged = [...last.actions!]
    for (const action of next.actions!) {
      const index = merged.findIndex(
        (m) =>
          m.type === action.type &&
          'node_id' in m &&
          'node_id' in action &&
          m.node_id === action.node_id,
      )
      if (index >= 0) merged[index] = action
      else merged.push(action)
    }
    return {
      outbox: [...outbox.slice(0, -1), { ...last, actions: merged }],
      id: last.id,
    }
  }
  return { outbox: [...outbox, next], id: next.id }
}

// Node ids that exist only in the projection until their creation commits.
export function localNodeIDs(intents: Intent[]): Set<string> {
  const ids = new Set<string>()
  for (const intent of intents) {
    if (intent.state === 'confirmed') continue
    for (const action of intent.actions ?? [])
      if (action.type === 'add_node') ids.add(action.node_id)
  }
  return ids
}

export function objectRead(
  o: ChangeResult['object_results'][number],
): GraphRead {
  return o.kind === 'node'
    ? {
        kind: 'node',
        id: o.id,
        placement_revision: o.placement_revision,
        data_revision: o.data_revision,
      }
    : { kind: o.kind, id: o.id, revision: o.revision }
}
export function receiptSummary(
  r: Receipt,
  group?: string,
): Canvas['changes'][number] {
  return {
    id: r.change_id,
    inverse_of: r.inverse_of,
    change_group_id: group ?? null,
    result_revision: r.result_revision,
    read_set: r.object_results.map(objectRead),
  }
}

// Reads the server can verify: projected-only objects are left out.
export function serverReads(
  reads: GraphRead[],
  localIDs: Set<string>,
): GraphRead[] {
  return reads.filter((r) => !local(r.id) && !localIDs.has(r.id))
}
// Read set for one intent against the projected view (which already carries
// the newest confirmed revisions).
export function intentReadSet(
  view: Canvas,
  intent: Intent,
  changeID: string | undefined,
  localIDs: Set<string>,
  changeIDs?: string[],
): GraphRead[] {
  if (intent.kind === 'actions')
    return serverReads(graphActionReadSet(view, intent.actions ?? []), localIDs)
  // 按组撤销时读集是组内所有改动读集的并集。
  const ids = new Set(changeIDs ?? (changeID ? [changeID] : []))
  const reads = new Map<string, GraphRead>()
  for (const c of view.changes)
    if (ids.has(c.id)) for (const r of c.read_set) reads.set(r.id, r)
  const byID = new Map<string, GraphRead>([
    ...view.nodes.map((n): [string, GraphRead] => [
      n.id,
      {
        kind: 'node',
        id: n.id,
        placement_revision: n.placement_revision,
        data_revision: n.data_revision,
      },
    ]),
    ...view.edges.map((e): [string, GraphRead] => [
      e.id,
      { kind: 'edge', id: e.id, revision: e.revision },
    ]),
    ...view.node_inputs.map((i): [string, GraphRead] => [
      i.id,
      { kind: 'input', id: i.id, revision: i.revision },
    ]),
    ...view.object_states.map((o): [string, GraphRead] => [
      o.id,
      objectRead(o),
    ]),
  ])
  return [...reads.values()].map((r) => byID.get(r.id) ?? r)
}

// projectCanvas paints live intents and newer receipts over the snapshot.
// Untouched objects keep their identity so memoized cards do not repaint.
export function projectCanvas(canvas: Canvas, intents: Intent[]): Canvas {
  let nodes = canvas.nodes,
    edges = canvas.edges,
    inputs = canvas.node_inputs,
    states = canvas.object_states,
    changes = canvas.changes,
    topology = canvas.topology_revision,
    changed = false
  const setNode = (id: string, update: (n: CanvasNode) => CanvasNode) => {
    const index = nodes.findIndex((n) => n.id === id)
    if (index < 0) return
    const next = update(nodes[index]!)
    if (next === nodes[index]) return
    nodes = nodes.map((n, i) => (i === index ? next : n))
    changed = true
  }
  const live = intents.filter(
    (i) =>
      i.canvasID === canvas.id &&
      !(
        i.receipt &&
        BigInt(i.receipt.result_revision) <= BigInt(canvas.revision)
      ),
  )
  for (const intent of live) {
    // 撤销本身不在本机重放；知道效果的（撤销一批导入）先画出来，失败时意图被丢弃，节点自然回来。
    if (intent.hides?.length) {
      const hidden = new Set(intent.hides)
      if (nodes.some((n) => hidden.has(n.id))) {
        nodes = nodes.filter((n) => !hidden.has(n.id))
        edges = edges.filter(
          (e) => !hidden.has(e.source_node_id) && !hidden.has(e.target_node_id),
        )
        changed = true
      }
    }
    for (const id of intent.empties ?? [])
      setNode(id, (n) =>
        n.content
          ? {
              ...n,
              content: undefined,
              status: { ...n.status, content_state: 'empty' },
              data: { ...n.data, content_id: null, content_revision_id: null },
            }
          : n,
      )
    for (const [index, action] of (intent.actions ?? []).entries()) {
      switch (action.type) {
        case 'add_node': {
          if (nodes.some((n) => n.id === action.node_id)) break
          const preview = intent.preview?.[action.node_id]
          const content: Content | undefined =
            preview ??
            (action.content
              ? {
                  id: '',
                  content_id: '',
                  kind: action.content.kind,
                  sequence: '1',
                  payload: action.content.payload,
                  truncated: false,
                }
              : undefined)
          nodes = [
            ...nodes,
            {
              id: action.node_id,
              parent_id: action.parent_id ?? null,
              created_at: localCreatedAt(intent),
              metadata: {
                type_key: action.type_key,
                type_version: 1,
                title: action.title ?? '',
                intent: '',
                x: action.x,
                y: action.y,
                width: defaultNodeWidth,
                height: fitMediaHeight(
                  content,
                  defaultNodeWidth,
                  action.type_key.slice(5),
                ),
                z_order: 0,
              },
              data: {
                schema_version: 1,
                config: {},
                content_id: content?.content_id || null,
                content_revision_id: content?.id || null,
                selected_version_id: null,
                document_id: null,
              },
              status: {
                content_state: content ? 'ready' : 'empty',
                generation_state: 'idle',
                active_execution_id: null,
                latest_execution_id: null,
                apply_state: null,
                error: null,
                status_revision: '1',
              },
              prompt: null,
              capabilities: {
                actions: defaultActions[action.type_key] ?? [],
                prompt_mode:
                  defaultPromptModes[action.type_key] ?? 'unavailable',
                disabled_reason: null,
              },
              placement_revision: '1',
              data_revision: '1',
              ...(content ? { content } : {}),
            },
          ]
          changed = true
          break
        }
        case 'remove_nodes': {
          const closure = new Set(action.node_ids)
          for (const n of parentFirst(nodes))
            if (n.parent_id && closure.has(n.parent_id)) closure.add(n.id)
          if (!nodes.some((n) => closure.has(n.id))) break
          nodes = nodes.filter((n) => !closure.has(n.id))
          edges = edges.filter(
            (e) =>
              !closure.has(e.source_node_id) && !closure.has(e.target_node_id),
          )
          inputs = inputs.filter(
            (i) =>
              !closure.has(i.node_id) &&
              !(i.source_node_id && closure.has(i.source_node_id)),
          )
          changed = true
          break
        }
        case 'move_node':
          setNode(action.node_id, (n) =>
            n.metadata.x === action.x && n.metadata.y === action.y
              ? n
              : { ...n, metadata: { ...n.metadata, x: action.x, y: action.y } },
          )
          break
        case 'resize_node':
          setNode(action.node_id, (n) =>
            n.metadata.width === action.width &&
            n.metadata.height === action.height
              ? n
              : {
                  ...n,
                  metadata: {
                    ...n.metadata,
                    width: action.width,
                    height: action.height,
                  },
                },
          )
          break
        case 'update_metadata':
          setNode(action.node_id, (n) => ({
            ...n,
            metadata: {
              ...n.metadata,
              title: action.title,
              intent: action.intent ?? n.metadata.intent,
            },
          }))
          break
        case 'replace_content':
          setNode(action.node_id, (n) => ({
            ...n,
            status: { ...n.status, content_state: 'ready' },
            content: n.content
              ? { ...n.content, payload: action.payload, truncated: false }
              : {
                  id: '',
                  content_id: '',
                  kind: n.metadata.type_key.slice(5) as Content['kind'],
                  sequence: '1',
                  payload: action.payload,
                  truncated: false,
                },
          }))
          break
        case 'update_character':
          // The new card arrives with the next snapshot; the update hint
          // goes in the same frame so the click reads as done.
          setNode(action.node_id, (n) => ({
            ...n,
            data: { ...n.data, content_revision_id: action.content_revision_id },
            character: n.character && {
              ...n.character,
              latest_revision_id: undefined,
            },
          }))
          break
        case 'fill_from_asset': {
          const preview = intent.preview?.[action.node_id]
          setNode(action.node_id, (n) =>
            n.content
              ? n
              : {
                  ...n,
                  metadata: {
                    ...n.metadata,
                    title:
                      n.metadata.title || intent.titles?.[action.node_id] || '',
                  },
                  status: { ...n.status, content_state: 'ready' },
                  content: preview,
                },
          )
          break
        }
        case 'connect_reference': {
          if (
            edges.some(
              (e) =>
                e.source_node_id === action.source_node_id &&
                e.target_node_id === action.target_node_id,
            )
          )
            break
          // 与服务端 editGraph.connect 一致。删除首帧后余下的边可能从 1 开始。
          const ordinal = edges.reduce(
            (next, edge) =>
              edge.target_node_id === action.target_node_id
                ? Math.max(next, edge.ordinal + 1)
                : next,
            0,
          )
          edges = [
            ...edges,
            {
              id: `pending:${intent.id}:${index}`,
              source_node_id: action.source_node_id,
              target_node_id: action.target_node_id,
              source_port: 'output',
              target_port: 'reference',
              role: 'reference',
              ordinal,
              revision: '1',
            },
          ]
          changed = true
          break
        }
        case 'disconnect_reference':
          if (!edges.some((e) => e.id === action.edge_id)) break
          edges = edges.filter((e) => e.id !== action.edge_id)
          changed = true
          break
        case 'group_nodes':
        case 'ungroup_nodes':
        case 'duplicate_selection': {
          const preview = structuralPreview(nodes, edges, intent, index, action)
          changed ||= preview.nodes !== nodes || preview.edges !== edges
          nodes = preview.nodes
          edges = preview.edges
          break
        }
        default:
          // Versions and inputs wait for the snapshot.
          break
      }
    }
    const receipt = intent.receipt
    if (receipt) {
      changes = [receiptSummary(receipt, intent.changeGroupID), ...changes]
      if (BigInt(receipt.result_topology_revision) > BigInt(topology))
        topology = receipt.result_topology_revision
      changed = true
      for (const o of receipt.object_results) {
        if (o.kind === 'node') {
          if (!o.is_live) {
            if (nodes.some((n) => n.id === o.id)) {
              nodes = nodes.filter((n) => n.id !== o.id)
              changed = true
            }
            continue
          }
          setNode(o.id, (n) =>
            n.placement_revision === o.placement_revision &&
            n.data_revision === o.data_revision
              ? n
              : {
                  ...n,
                  placement_revision:
                    o.placement_revision ?? n.placement_revision,
                  data_revision: o.data_revision ?? n.data_revision,
                },
          )
        } else if (o.kind === 'edge') {
          if (!o.is_live) {
            if (edges.some((e) => e.id === o.id)) {
              edges = edges.filter((e) => e.id !== o.id)
              changed = true
            }
          } else if (o.revision)
            edges = edges.map((e) =>
              e.id === o.id && e.revision !== o.revision
                ? { ...e, revision: o.revision! }
                : e,
            )
        } else if (o.kind === 'input') {
          if (!o.is_live) inputs = inputs.filter((i) => i.id !== o.id)
          else if (o.revision)
            inputs = inputs.map((i) =>
              i.id === o.id && i.revision !== o.revision
                ? { ...i, revision: o.revision! }
                : i,
            )
        }
        states = states.some((s) => s.id === o.id)
          ? states.map((s) =>
              s.id === o.id
                ? {
                    ...s,
                    is_live: o.is_live,
                    ...(o.placement_revision !== undefined
                      ? { placement_revision: o.placement_revision }
                      : {}),
                    ...(o.data_revision !== undefined
                      ? { data_revision: o.data_revision }
                      : {}),
                    ...(o.revision !== undefined
                      ? { revision: o.revision }
                      : {}),
                    ...(o.node_id !== undefined ? { node_id: o.node_id } : {}),
                  }
                : s,
            )
          : o.is_live
            ? states
            : [...states, o]
      }
    }
  }
  return changed
    ? {
        ...canvas,
        nodes,
        edges,
        node_inputs: inputs,
        object_states: states,
        changes,
        topology_revision: topology,
      }
    : canvas
}

// Whether every effect of an intent is painted locally without server-derived
// side effects; anything else waits for the authoritative snapshot once its
// receipt arrives.
export function projected(
  canvas: Pick<Canvas, 'nodes'> & { node_inputs?: Canvas['node_inputs'] },
  intent: Pick<Intent, 'kind' | 'actions'>,
): boolean {
  if (intent.kind !== 'actions') return false
  const nodesByID = new Map(canvas.nodes.map((n) => [n.id, n]))
  const createdTopLevel = new Set<string>()
  for (const action of intent.actions ?? []) {
    switch (action.type) {
      case 'add_node':
        if (
          action.parent_id ||
          action.asset ||
          action.content ||
          action.content_revision_id ||
          action.document_id ||
          action.document_options ||
          action.type_key === 'core.scene' ||
          action.type_key === 'core.layered_image' ||
          action.type_key === 'internal.document' ||
          action.type_key === 'core.character'
        )
          return false
        createdTopLevel.add(action.node_id)
        break
      case 'move_node': {
        if (createdTopLevel.has(action.node_id)) break
        const node = nodesByID.get(action.node_id)
        if (!node || node.parent_id) return false
        break
      }
      case 'resize_node': {
        if (createdTopLevel.has(action.node_id)) break
        const node = nodesByID.get(action.node_id)
        if (!node || node.parent_id) return false
        const isContentMedia =
          (node.metadata.type_key === 'core.image' ||
            node.metadata.type_key === 'core.video') &&
          (!!node.data.content_revision_id || !!node.content)
        if (isContentMedia) return false
        break
      }
      case 'update_metadata':
      case 'disconnect_reference':
        break
      case 'remove_nodes': {
        const closure = new Set(action.node_ids)
        for (const n of parentFirst(canvas.nodes))
          if (n.parent_id && closure.has(n.parent_id)) closure.add(n.id)
        const referencedBySurvivorPrompt = canvas.nodes.some((n) => {
          if (closure.has(n.id) || !n.prompt) return false
          if (
            n.prompt.references.some(
              (r) => !!r.source_node_id && closure.has(r.source_node_id),
            )
          )
            return true
          for (const removedID of closure) {
            if (n.prompt.text.includes(`@[${removedID}]`)) return true
          }
          return false
        })
        if (referencedBySurvivorPrompt) return false
        const referencedBySurvivorDraftInput = (canvas.node_inputs ?? []).some(
          (i) =>
            !!i.draft_id &&
            !closure.has(i.node_id) &&
            !!i.source_node_id &&
            closure.has(i.source_node_id),
        )
        if (referencedBySurvivorDraftInput) return false
        break
      }
      default:
        return false
    }
  }
  return true
}

// 找出本画布已确认、尚未被权威快照吸收、且无法由本机完整投影的最高修订号。
// 供 sendNextIntent 与工作区集中收敛共用，按顺序推进投影上下文保持口径一致。
export function unabsorbedRevision(
  canvas: Canvas,
  outbox: Intent[],
): string | null {
  let view = canvas
  let highest: bigint | null = null
  for (const intent of outbox) {
    if (intent.canvasID !== canvas.id) continue
    if (
      intent.receipt &&
      BigInt(intent.receipt.result_revision) <= BigInt(canvas.revision)
    )
      continue
    if (intent.receipt && !projected(view, intent)) {
      const rev = BigInt(intent.receipt.result_revision)
      if (highest === null || rev > highest) highest = rev
    }
    view = projectCanvas(view, [intent])
  }
  return highest === null ? null : highest.toString()
}

// What undo/redo would do next: cancel the still-pending tail, or reverse the
// newest change the server knows about.
export function historyOf(view: Canvas, outbox: Intent[], redo: Intent[]) {
  const mine = outbox.filter((i) => i.canvasID === view.id)
  const tail = mine.at(-1)
  const server = canvasHistory(view.changes)
  const cancelUndo =
    !!tail && tail.state === 'pending' && tail.kind === 'actions'
  const cancelRedo = !!tail && tail.state === 'pending' && tail.kind === 'undo'
  const inFlight = mine.some((i) => i.state !== 'confirmed')
  return {
    canUndo: cancelUndo || inFlight || !!server.undo,
    canRedo:
      cancelRedo ||
      redo.some((i) => i.canvasID === view.id) ||
      (!inFlight && !!server.redo),
    undo: server.undo,
    undoStepGroup: inFlight ? undefined : server.undoStepGroup,
    redo: server.redo,
  }
}
