import { useContext, useEffect, useRef, useState } from 'react'
import type { components } from '../api/schema'
import { currentAccount, read, send, type Canvas, type CanvasNode } from '../creative-canvas/editor/api.ts'
import {
  assertGenerationSnapshot,
  isPromptDraftDirty,
  promptFromNode,
  type Prompt,
} from '../creative-canvas/editor/generation.ts'
import { modelsForNode, useGenerationCatalog } from '../creative-canvas/editor/generationCatalog.ts'
import { graphReadSet } from '../creative-canvas/editor/graph.ts'
import { RoomContext } from '../shootroom/host.ts'
import { fetchCanvas } from '../shootexpo/data.ts'
import { post } from '../shootdemo/data.ts'
import { executionInput, inputIssue, type Quote, type Model } from './parameters.ts'

type Pending = {
  draft: Prompt
  base: string
  identity: ReturnType<typeof crypto.randomUUID>
  stamp: string
}
function pending(draft: Prompt, base: string): Pending {
  return { draft, base, identity: crypto.randomUUID(), stamp: new Date().toISOString() }
}
const rev = (n: CanvasNode) => n.prompt?.draft_revision ?? '0'
export async function checkedDraft(c: Canvas, n: CanvasNode, visible: Prompt) {
  const current = await fetchCanvas(c.id)
  const live = assertGenerationSnapshot(c, current, n.id, rev(n))
  if (
    isPromptDraftDirty(live, visible) ||
    live.status.latest_execution_id !== n.status.latest_execution_id ||
    live.status.active_execution_id
  )
    throw Error('节点或生成状态已变化，已保留手改。请先核对。')
  return { current, live }
}
async function writeDraft(owner: string, c: Canvas, n: CanvasNode, edit: Pending) {
  const { current } = await checkedDraft(c, n, promptFromNode(c, n))
  if (currentAccount() !== owner) throw Error('会话已变更')
  const result = await post<components['schemas']['CreativePromptResult']>(
    '/canvases/' + c.id + '/commands',
    {
      ...edit.draft,
      expected_draft_revision: edit.base,
      expected_topology_revision: current.topology_revision,
      read_set: graphReadSet(current),
    },
    edit.identity,
    edit.stamp,
  )
  const fresh = await fetchCanvas(c.id)
  const saved = fresh.nodes.find((t) => t.id === n.id)
  if (!saved || rev(saved) !== result.draft_revision || isPromptDraftDirty(saved, edit.draft))
    throw Error('画布已有较新草稿，请先核对。')
  return fresh
}
export function estimate(owner: string, c: Canvas, n: CanvasNode, m: Model, signal?: AbortSignal) {
  return send<Quote>(
    owner,
    '/v16/estimate',
    JSON.stringify({ canvas_id: c.id, ...executionInput(c, n, m) }),
    crypto.randomUUID(),
    signal,
  )
}

// The server's ordinary node prompt is authoritative. A local edit has a
// specific base and stays recoverable if the canvas editor wins a race.
export function useDraft(c: Canvas, node: CanvasNode, locked: boolean) {
  const room = useContext(RoomContext)
  const owner = currentAccount() ?? ''
  const { catalog, error } = useGenerationCatalog()
  const [ack, setAck] = useState<Canvas>()
  const advanced = ack?.nodes.find((t) => t.id === node.id)
  const preferAck = !!advanced && BigInt(rev(advanced)) > BigInt(rev(node))
  const canvas = preferAck ? ack! : c
  const item = preferAck ? advanced! : node
  const [local, set] = useState<Pending>()
  const [saving, busy] = useState(false)
  const [failure, fail] = useState('')
  const [retry, again] = useState(0)
  const inFlight = useRef(false)
  const prompt = local?.draft ?? promptFromNode(canvas, item)
  const all = modelsForNode(catalog, item)
  const needsImage = item.metadata.type_key === 'core.image' && prompt.references.length > 0
  const [refreshInputs, recheck] = useState(0)
  const [localInputs, enable] = useState<{ owner: string; keys: string[] }>()
  useEffect(() => {
    if (!needsImage) return
    let live = true
    void read<{ image_references: string[] }>('/v16/estimate')
      .then((allowed) => {
        if (live) enable({ owner, keys: allowed.image_references })
      })
      .catch(() => {
        if (live) enable({ owner, keys: [] })
      })
    return () => {
      live = false
    }
  }, [needsImage, owner, refreshInputs])
  const supported = localInputs?.owner === owner ? localInputs.keys : undefined
  const models = needsImage ? all.filter((m) => supported?.includes(m.key)) : all
  const model = models.find((v) => v.key === prompt.model_key)
  const conflict = !!local && local.base !== rev(item) && isPromptDraftDirty(item, local.draft) && !saving
  const dirty = !!local && isPromptDraftDirty(item, local.draft)
  const change = (draft: Prompt) => {
    if (locked) return
    fail('')
    set(pending(draft, local?.base ?? rev(item)))
  }
  const latest = useRef({ canvas, item })
  latest.current = { canvas, item }
  useEffect(() => {
    if (!local || saving || locked || failure || conflict) return
    if (!dirty) {
      set(undefined)
      return
    }
    const delay = setTimeout(() => {
      if (inFlight.current) return
      const { canvas: source, item: base } = latest.current
      if (rev(base) !== local.base) return
      inFlight.current = true
      busy(true)
      void writeDraft(owner, source, base, local)
        .then((saved) => {
          setAck(saved)
          const current = saved.nodes.find((n) => n.id === base.id)!
          set((next) =>
            !next || next.identity === local.identity ? undefined : pending(next.draft, rev(current)),
          )
          if (room.current?.host.canvas.id === saved.id) room.current.host.refresh()
        })
        .catch((e) => {
          fail(e instanceof Error ? e.message : '未确认保存结果。请重读画布。')
          room.current?.host.refresh()
        })
        .finally(() => {
          inFlight.current = false
          busy(false)
        })
    }, 350)
    return () => clearTimeout(delay)
  }, [local, saving, locked, failure, conflict, dirty, owner, room])
  const issue =
    error ||
    (catalog && needsImage && supported && !model
      ? models.length
        ? '当前模型只支持文字输入，请换用支持参考图的模型。'
        : '本机没有可接收参考图的图片模型。'
      : catalog && (!needsImage || supported)
        ? inputIssue(canvas, item, prompt, model)
        : '')
  const priceKey =
    model && !saving && !dirty && !failure && !issue && !locked
      ? JSON.stringify([owner, canvas.id, executionInput(canvas, item, model), retry])
      : ''
  const [quote, priced] = useState<{ key: string; value?: Quote; warning?: string }>()
  const inputs = useRef({ canvas, item, model })
  inputs.current = { canvas, item, model }
  useEffect(() => {
    if (!priceKey) return
    const { canvas: snapshot, item: target, model: option } = inputs.current
    if (!option) return
    const controller = new AbortController()
    void estimate(owner, snapshot, target, option, controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) priced({ key: priceKey, value })
      })
      .catch((e) => {
        if (!controller.signal.aborted)
          priced({ key: priceKey, warning: e instanceof Error ? e.message : '暂时无法核算。' })
      })
    return () => controller.abort()
  }, [priceKey, owner])
  const current = priceKey && quote?.key === priceKey ? quote : undefined
  return {
    canvas,
    node: item,
    prompt,
    change,
    models,
    model,
    quote: current?.value,
    conflict,
    alert: failure || issue || current?.warning || '',
    syncing: saving || dirty,
    retry: () => {
      fail('')
      recheck((n) => n + 1)
      again((n) => n + 1)
      room.current?.host.refresh()
    },
    discard: () => {
      fail('')
      set(undefined)
      setAck(undefined)
      room.current?.host.refresh()
    },
    keepText: () => {
      const p = promptFromNode(canvas, item)
      fail('')
      set(pending({ ...p, text: prompt.text }, rev(item)))
    },
  }
}
