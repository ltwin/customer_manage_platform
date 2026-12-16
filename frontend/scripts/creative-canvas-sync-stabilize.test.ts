import test from 'node:test'
import assert from 'node:assert/strict'
import type { Canvas, CanvasNode } from '../src/creative-canvas/editor/api.ts'
import type { Draft, Journal } from '../src/creative-canvas/editor/journal.ts'
import { emptyJournal } from '../src/creative-canvas/editor/journal.ts'
import { SaveQueue } from '../src/creative-canvas/editor/queue.ts'
import {
  coalesce,
  isLayoutOnlyIntent,
  nodeSizeLimits,
  projectCanvas,
  projected,
  unabsorbedRevision,
  type Intent,
  type Receipt,
} from '../src/creative-canvas/editor/outbox.ts'
import {
  effectiveNodePrompt,
  emptyNodePreviewSize,
  framesReferenceAnalysis,
  pendingNodeRatios,
  evaluatePromptDraft,
  promptFromNode,
  type Prompt,
} from '../src/creative-canvas/editor/generation.ts'
import { promptReferences } from '../src/creative-canvas/editor/promptReferences.ts'
import { jobCanvasID, saveStatus } from '../src/creative-canvas/editor/saveStatus.ts'
import {
  createCanvasRefresher,
  revisionFromResult,
} from '../src/creative-canvas/editor/snapshotRefresh.ts'
import {
  TAB_STORAGE_KEY,
  acquireTabLock,
  journalHasUnsavedData,
  type PageLifecycleTarget,
  type TabLockChannel,
  type TabLockConflictState,
  type TabStorage,
  type WebLock,
  type WebLockManager,
  type WebLockRequestOptions,
} from '../src/creative-canvas/editor/tabLock.ts'

const httpError = (status: number, code = 'internal', message = code) =>
  Object.assign(new Error(message), { status, code })

const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

function memoryStorage(initial: Journal = emptyJournal()) {
  let saved = structuredClone(initial)
  return {
    load: async () => structuredClone(saved),
    save: async (next: Journal) => {
      saved = structuredClone(next)
    },
    get: () => saved,
  }
}

function makeNode(over: Partial<CanvasNode> = {}): CanvasNode {
  return {
    id: 'n1',
    parent_id: null,
    placement_revision: '1',
    data_revision: '1',
    metadata: {
      type_key: 'core.image',
      type_version: 1,
      title: '空图',
      intent: '',
      x: 100,
      y: 100,
      width: 300,
      height: 300,
      z_order: 0,
    },
    data: {
      schema_version: 1,
      config: {},
      content_id: null,
      content_revision_id: null,
      selected_version_id: null,
      document_id: null,
    },
    status: {
      content_state: 'empty',
      generation_state: 'idle',
      active_execution_id: null,
      latest_execution_id: null,
      apply_state: null,
      error: null,
      status_revision: '1',
    },
    capabilities: { actions: ['edit', 'move', 'resize'], prompt_mode: 'draft', disabled_reason: null },
    prompt: null,
    ...over,
  }
}

function makeCanvas(over: Partial<Canvas> = {}): Canvas {
  return {
    id: 'c1',
    project_id: 'p1',
    project_name: '稳定化测试项目',
    project_revision: '1',
    archived: false,
    revision: '1',
    topology_revision: '1',
    nodes: [makeNode()],
    edges: [],
    node_inputs: [],
    changes: [],
    object_states: [],
    ...over,
  }
}

function makeReceipt(rev: string, extra: Partial<Receipt> = {}): Receipt {
  return {
    change_id: `ch_${rev}`,
    inverse_of: null,
    result_revision: rev,
    result_topology_revision: rev,
    object_results: [],
    created_ids: [],
    omitted_reference_ids: [],
    ...extra,
  }
}

function makePromptDraft(canvas: Canvas, node: CanvasNode, text: string, rev: string | null): Draft {
  const prompt: Prompt = {
    ...promptFromNode(canvas, node),
    expected_draft_revision: rev,
    text,
    model_key: 'img-v1',
  }
  return {
    kind: 'text',
    title: prompt.model_key,
    value: prompt.text,
    prompt,
  }
}

// ---------------------------------------------------------------------------
// 1. 零幽灵保存、撤回基线清理与保存 A 期间输入 AB 三时序
// ---------------------------------------------------------------------------

test('evaluatePromptDraft：无本地草稿浏览不判脏、撤回至基线识别可清理、陈旧草稿标记冲突', () => {
  const canvas = makeCanvas()
  const node = makeNode({
    prompt: {
      draft_id: 'd1',
      draft_revision: '3',
      action_key: 'gateway.generation',
      model_key: 'img-v1',
      text: '晨光人像 @[deleted-ref]',
      parameters: { aspect_ratio: '16:9' },
      references: [],
    },
  })
  const allowed = new Set<string>(['live-ref'])

  // 1) 无本地草稿：即使服务端原文含失效 @ 引用，浏览态也不判脏；仅标记 needsCleanupOnGenerate。
  const browse = evaluatePromptDraft(node, undefined, allowed)
  assert.equal(browse.dirty, false)
  assert.equal(browse.conflict, false)
  assert.equal(browse.equivalentToSaved, false)
  assert.equal(browse.needsCleanupOnGenerate, true)
  assert.equal(browse.displayText, '晨光人像 ')

  // 2) 输入后撤回至规范化基线且版本一致：不判脏且标记 equivalentToSaved 供清理无差异草稿。
  const reverted: Prompt = {
    ...promptFromNode(canvas, node),
    text: browse.displayText,
    expected_draft_revision: '3',
  }
  const revertEval = evaluatePromptDraft(node, reverted, allowed)
  assert.equal(revertEval.dirty, false)
  assert.equal(revertEval.conflict, false)
  assert.equal(revertEval.equivalentToSaved, true)
  assert.equal(revertEval.needsCleanupOnGenerate, false)

  // 3) 真实改动：判脏且不冲突。
  const edited = evaluatePromptDraft(
    node,
    { ...reverted, text: '逆光人像' },
    allowed,
  )
  assert.equal(edited.dirty, true)
  assert.equal(edited.conflict, false)
  assert.equal(edited.equivalentToSaved, false)

  // 4) 陈旧草稿（expected_draft_revision 滞后）：标记冲突，绝不自动清理或静默判脏发送。
  const stale = evaluatePromptDraft(
    node,
    { ...reverted, expected_draft_revision: '2', text: '旧会话未发内容' },
    allowed,
  )
  assert.equal(stale.conflict, true)
  assert.equal(stale.dirty, false)
  assert.equal(stale.equivalentToSaved, false)
})

test('保存提示词 A 期间继续输入 AB 三时序（等 claim、发出后、重启自查 200）均保留 AB 并推进基线', async () => {
  const canvas = makeCanvas()
  const node = canvas.nodes[0]!
  const key = `prompt:${canvas.id}:${node.id}`

  // 时序 1：保存 A 在 await claim() 等待发送槽期间，创作者继续输入为 AB。
  {
    const storage = memoryStorage()
    let releaseFirst!: () => void
    let firstDispatched!: () => void
    const firstStarted = new Promise<void>((r) => {
      firstDispatched = r
    })
    const sentPaths: string[] = []
    const q = new SaveQueue(
      storage,
      {
        lookup: async () => {
          throw httpError(404)
        },
        send: async (job) => {
          sentPaths.push(job.path)
          if (sentPaths.length === 1) {
            firstDispatched()
            await new Promise<void>((r) => {
              releaseFirst = r
            })
            return { ok: true }
          }
          return {
            draft_id: 'd1',
            draft_revision: '2',
            change: { result_revision: '6' },
          }
        },
      },
      () => {},
    )
    const draftA = makePromptDraft(canvas, node, 'A', '1')
    const draftAB = makePromptDraft(canvas, node, 'AB', '1')
    await q.update({ ...q.value, drafts: { [key]: draftA } })

    // 占住单通道发送槽。
    const blocker = q.enqueue('/assets/from-canvas-node', { title: 'x' })
    await firstStarted

    // 排队保存 A（在 await claim() 前即同步固定 draftA 副本），等待槽位期间输入 AB。
    const saveA = q.enqueue(
      `/canvases/${canvas.id}/commands`,
      draftA.prompt,
      key,
      undefined,
      draftA,
    )
    await q.update({ ...q.value, drafts: { [key]: draftAB } })

    releaseFirst()
    await blocker
    await saveA

    assert.equal(q.value.drafts[key]?.prompt?.text, 'AB')
    assert.equal(q.value.drafts[key]?.prompt?.expected_draft_revision, '2')
  }

  // 时序 2：保存 A 已发出在途期间，创作者继续输入为 AB。
  {
    const storage = memoryStorage()
    let releaseSend!: (res: unknown) => void
    let sendStarted!: () => void
    const dispatched = new Promise<void>((r) => {
      sendStarted = r
    })
    const q = new SaveQueue(
      storage,
      {
        lookup: async () => {
          throw httpError(404)
        },
        send: () => {
          sendStarted()
          return new Promise((resolve) => {
            releaseSend = resolve
          })
        },
      },
      () => {},
    )
    const draftA = makePromptDraft(canvas, node, 'A', '1')
    const draftAB = makePromptDraft(canvas, node, 'AB', '1')
    await q.update({ ...q.value, drafts: { [key]: draftA } })

    const saveA = q.enqueue(
      `/canvases/${canvas.id}/commands`,
      draftA.prompt,
      key,
      undefined,
      draftA,
    )
    await dispatched
    await q.update({ ...q.value, drafts: { [key]: draftAB } })
    releaseSend({
      draft_id: 'd1',
      draft_revision: '2',
      change: { result_revision: '7' },
    })
    await saveA

    assert.equal(q.value.drafts[key]?.prompt?.text, 'AB')
    assert.equal(q.value.drafts[key]?.prompt?.expected_draft_revision, '2')
  }

  // 时序 3：保存 A 回执丢失进入 unknown，期间已输入 AB，重启后 reconcileUnknown 命中 200。
  {
    const storage = memoryStorage()
    const draftA = makePromptDraft(canvas, node, 'A', '1')
    const draftAB = makePromptDraft(canvas, node, 'AB', '1')
    const q1 = new SaveQueue(
      storage,
      {
        lookup: async () => {
          throw httpError(404)
        },
        send: async () => {
          throw new TypeError('Failed to fetch')
        },
      },
      () => {},
    )
    await q1.update({ ...q1.value, drafts: { [key]: draftA } })
    await q1.enqueue(
      `/canvases/${canvas.id}/commands`,
      draftA.prompt,
      key,
      undefined,
      draftA,
    )
    assert.equal(q1.value.job?.state, 'unknown')
    await q1.update({ ...q1.value, drafts: { [key]: draftAB } })
    await q1.close()

    const q2 = new SaveQueue(
      storage,
      {
        lookup: async () => ({
          draft_id: 'd1',
          draft_revision: '2',
          change: { result_revision: '8' },
        }),
        send: async () => {
          assert.fail('reconcileUnknown 只能只读 lookup，不能重发 send')
        },
      },
      () => {},
    )
    await q2.load()
    const outcome = await q2.reconcileUnknown((j) => jobCanvasID(j) !== null)
    assert.equal(outcome.outcome, 'completed')
    assert.equal(q2.value.job, null)
    assert.equal(q2.value.drafts[key]?.prompt?.text, 'AB')
    assert.equal(q2.value.drafts[key]?.prompt?.expected_draft_revision, '2')
  }

  // 对照：未继续编辑时，完全匹配的草稿 A 完成即被清除。
  {
    const storage = memoryStorage()
    const draftA = makePromptDraft(canvas, node, 'A', '1')
    const q = new SaveQueue(
      storage,
      {
        lookup: async () => {
          throw httpError(404)
        },
        send: async () => ({
          draft_id: 'd1',
          draft_revision: '2',
          change: { result_revision: '9' },
        }),
      },
      () => {},
    )
    await q.update({ ...q.value, drafts: { [key]: draftA } })
    await q.enqueue(
      `/canvases/${canvas.id}/commands`,
      draftA.prompt,
      key,
      undefined,
      draftA,
    )
    assert.equal(q.value.drafts[key], undefined)
  }
})

// ---------------------------------------------------------------------------
// 2. 受控 reconcileUnknown：不吞 /projects、单槽互斥、并发 stage、404 与过期 409
// ---------------------------------------------------------------------------

test('reconcileUnknown：绝不误吞首页 /projects、遵守单槽互斥并保留并发 stage 意图', async () => {
  // (a) 首页 /projects unknown 任务：画布页 canConsume 返回 false，lookup 零调用。
  {
    let lookups = 0
    const initial: Journal = {
      version: 1,
      job: {
        path: '/projects',
        body: JSON.stringify({ operation_id: 'op-home', payload: { name: '新项目' } }),
        operation: 'op-home',
        state: 'unknown',
        message: '待确认',
      },
      drafts: {},
    }
    const q = new SaveQueue(
      memoryStorage(initial),
      {
        lookup: async () => {
          lookups++
          return { default_canvas_id: 'c-new' }
        },
        send: async () => ({}),
      },
      () => {},
    )
    await q.load()
    const outcome = await q.reconcileUnknown((j) => jobCanvasID(j) !== null)
    assert.equal(outcome.outcome, 'noop')
    assert.equal(lookups, 0)
    assert.equal(q.value.job?.operation, 'op-home')
    assert.equal(q.value.job?.state, 'unknown')
  }

  // (b) 查询期间并发 stageIntent 与并发 reconcileUnknown 互斥：
  // 第二次 reconcileUnknown 返回 noop；200 返回后合并基于最新 this.value，不丢新 stage 意图。
  {
    const intent1: Intent = {
      id: 'i1',
      canvasID: 'c1',
      kind: 'actions',
      actions: [{ type: 'move_node', node_id: 'n1', x: 10, y: 20 }],
      state: 'sent',
    }
    const initial: Journal = {
      version: 1,
      job: {
        path: '/canvases/c1/commands',
        body: JSON.stringify({ operation_id: 'op-c1', payload: {} }),
        operation: 'op-c1',
        state: 'unknown',
        message: '待确认',
        intent: 'i1',
      },
      drafts: {},
      outbox: [intent1],
    }
    let releaseLookup!: (v: unknown) => void
    let lookupCalls = 0
    const q = new SaveQueue(
      memoryStorage(initial),
      {
        lookup: () => {
          lookupCalls++
          return new Promise((resolve) => {
            releaseLookup = resolve
          })
        },
        send: async () => ({}),
      },
      () => {},
    )
    await q.load()
    const first = q.reconcileUnknown((j) => jobCanvasID(j) !== null)
    // 复用单槽 busy 互斥：并发调用必须直接 noop。
    const second = await q.reconcileUnknown((j) => jobCanvasID(j) !== null)
    assert.equal(second.outcome, 'noop')
    assert.equal(lookupCalls, 1)

    // lookup 在途期间本地新增一次编辑进入 outbox。
    q.stageIntent('c1', {
      kind: 'actions',
      actions: [{ type: 'update_metadata', node_id: 'n1', title: '新标题' }],
    })
    await tick()

    releaseLookup(makeReceipt('5'))
    const outcome = await first
    assert.equal(outcome.outcome, 'completed')
    assert.equal(q.value.job, null)
    assert.equal(q.outbox.length, 2, '查询期间新 stage 的意图必须完整保留')
    assert.equal(q.outbox[0]?.state, 'confirmed')
    assert.equal(q.outbox[1]?.state, 'pending')
    assert.equal(q.outbox[1]?.actions?.[0]?.type, 'update_metadata')
  }
})

test('reconcileUnknown：404 原封保留等待人工恢复；409 creative_operation_expired 转 rejected 并保留草稿', async () => {
  const makeUnknownJob = (op: string, canvasID = 'c1'): Journal => ({
    version: 1,
    job: {
      path: `/canvases/${canvasID}/commands`,
      body: JSON.stringify({ operation_id: op, payload: { type: 'batch' } }),
      operation: op,
      state: 'unknown',
      message: '待确认',
      draftKey: `prompt:${canvasID}:n1`,
      intent: 'i-unknown',
    },
    drafts: {
      [`prompt:${canvasID}:n1`]: { kind: 'text', title: 'm', value: '保留草稿' },
    },
    outbox: [
      {
        id: 'i-unknown',
        canvasID,
        kind: 'actions',
        actions: [{ type: 'update_metadata', node_id: 'n1', title: 'x' }],
        state: 'sent',
      },
      {
        id: 'i-other',
        canvasID: 'c2',
        kind: 'actions',
        actions: [{ type: 'update_metadata', node_id: 'n2', title: 'y' }],
        state: 'pending',
      },
    ],
  })

  // 404：仅表示当下无可见回执，job 的 operation/path/body/state 原封不动。
  {
    const initial = makeUnknownJob('op-404')
    const q = new SaveQueue(
      memoryStorage(initial),
      {
        lookup: async () => {
          throw httpError(404, 'not_found')
        },
        send: async () => ({}),
      },
      () => {},
    )
    await q.load()
    const outcome = await q.reconcileUnknown((j) => jobCanvasID(j) !== null)
    assert.equal(outcome.outcome, 'pending')
    assert.deepEqual(q.value.job, initial.job)
    assert.equal(q.outbox.length, 2)
  }

  // 409 creative_operation_expired：转 rejected + 明确过期提示 + 撤回同画布待发意图 + 保留本地草稿。
  {
    const initial = makeUnknownJob('op-exp')
    const q = new SaveQueue(
      memoryStorage(initial),
      {
        lookup: async () => {
          throw httpError(409, 'creative_operation_expired')
        },
        send: async () => ({}),
      },
      () => {},
    )
    await q.load()
    const outcome = await q.reconcileUnknown((j) => jobCanvasID(j) !== null)
    assert.equal(outcome.outcome, 'expired')
    assert.equal(q.value.job?.state, 'rejected')
    assert.equal(q.value.job?.code, 'creative_operation_expired')
    assert.match(q.value.job?.message ?? '', /恢复期限|草稿/)
    assert.equal(q.value.drafts['prompt:c1:n1']?.value, '保留草稿')
    // 仅撤回 c1 意图，c2 不受影响。
    assert.deepEqual(
      q.outbox.map((i) => i.canvasID),
      ['c2'],
    )
  }
})

// ---------------------------------------------------------------------------
// 3. 三事实权威快照协调器：水位提取、唯一终态、有界补读、离线/隐藏与 A→B→A 代次隔离
// ---------------------------------------------------------------------------

test('revisionFromResult：严格区分批命令/图片采用顶层水位与提示词 change.result_revision', () => {
  assert.equal(revisionFromResult({ result_revision: '12', result_revision_id: 'ccrv_99' }), '12')
  assert.equal(
    revisionFromResult({ draft_revision: '4', change: { result_revision: '18' } }),
    '18',
  )
  assert.equal(revisionFromResult({ draft_revision: '4' }), null)
  assert.equal(revisionFromResult({ result_revision_id: 'ccrv_99' }), null)
  assert.equal(revisionFromResult(undefined), null)
})

test('createCanvasRefresher：唯一终态（synced / stale / deferred / error）与有界补读', async () => {
  let online = true
  let hidden = false
  let fetchCount = 0
  const timers: Array<{ id: number; fn: () => void; ms: number }> = []
  let nextTimerId = 1

  const responses: Array<() => Promise<Canvas>> = []
  const refresher = createCanvasRefresher({
    fetchCanvas: async () => {
      fetchCount++
      const next = responses.shift()
      if (!next) return makeCanvas({ revision: '1' })
      return next()
    },
    isOnline: () => online,
    isHidden: () => hidden,
    catchUpDelaysMs: [150, 350],
    setTimer: (fn, ms) => {
      const id = nextTimerId++
      timers.push({ id, fn, ms })
      return id
    },
    clearTimer: (id) => {
      const idx = timers.findIndex((t) => t.id === id)
      if (idx >= 0) timers.splice(idx, 1)
    },
  })

  refresher.setTarget('c1', 'acc1:1')
  responses.push(async () => makeCanvas({ revision: '5' }))
  const initial = await refresher.refresh({ mode: 'explicit' })
  assert.equal(initial.status, 'synced')
  assert.equal(fetchCount, 1)

  // 同代次已接受快照 >= minRevision：零多余 GET，立即返回 synced。
  const hit = await refresher.refresh({ mode: 'explicit', minRevision: '5' })
  assert.equal(hit.status, 'synced')
  assert.equal(fetchCount, 1)

  // 有界补读：期望 rev 10，连续 3 次（首读 + 2 次退避 150ms / 350ms）都只回 rev 6 → 返回 stale，不死循环。
  responses.push(
    async () => makeCanvas({ revision: '6' }),
    async () => makeCanvas({ revision: '6' }),
    async () => makeCanvas({ revision: '6' }),
  )
  const stalePromise = refresher.refresh({ mode: 'explicit', minRevision: '10' })
  await tick()
  assert.equal(fetchCount, 2)
  assert.equal(timers[0]?.ms, 150)
  timers.shift()!.fn()
  await tick()
  assert.equal(fetchCount, 3)
  assert.equal(timers[0]?.ms, 350)
  timers.shift()!.fn()
  const staleResult = await stalePromise
  assert.equal(staleResult.status, 'stale')
  assert.equal(staleResult.canvas.revision, '6')
  assert.equal(fetchCount, 4)
  assert.equal(timers.length, 0)

  // 隐藏页：background 返回 deferred(hidden)，explicit 仍允许读取。
  hidden = true
  const bgHidden = await refresher.refresh({ mode: 'background' })
  assert.deepEqual(bgHidden, { status: 'deferred', reason: 'hidden' })
  assert.equal(refresher.hasDeferred(), true)
  responses.push(async () => makeCanvas({ revision: '7' }))
  const explicitWhileHidden = await refresher.refresh({ mode: 'explicit', minRevision: '7' })
  assert.equal(explicitWhileHidden.status, 'synced')

  // 离线：任意模式均 deferred(offline)，联网恢复后 resume() 补偿读取。
  hidden = false
  online = false
  const off = await refresher.refresh({ mode: 'explicit', minRevision: '8' })
  assert.deepEqual(off, { status: 'deferred', reason: 'offline' })
  assert.equal(refresher.hasDeferred(), true)

  online = true
  responses.push(async () => makeCanvas({ revision: '8' }))
  const resumed = await refresher.resume()
  assert.equal(resumed?.status, 'synced')
  assert.equal(resumed?.status === 'synced' ? resumed.canvas.revision : '', '8')

  // 错误：始终正常返回 error 终态不抛未捕获 rejection；403 等终态错误不安排退避定时器。
  responses.push(async () => {
    throw httpError(403, 'forbidden')
  })
  const errRes = await refresher.refresh({ mode: 'background' })
  assert.equal(errRes.status, 'error')
  assert.equal(timers.length, 0)
})

test('createCanvasRefresher：切画布 A→B→A 代次递增，旧代次晚到响应一律静默丢弃', async () => {
  const resolvers: Array<{ canvasID: string; resolve: (c: Canvas) => void }> = []
  const seenSnapshots: Array<string | null> = []

  const refresher = createCanvasRefresher({
    fetchCanvas: (canvasID) =>
      new Promise<Canvas>((resolve) => {
        resolvers.push({ canvasID, resolve })
      }),
    onSnapshot: (c) => seenSnapshots.push(c ? `${c.id}@${c.revision}` : null),
  })

  // 打开画布 A（epoch 1）并发起读取。
  refresher.setTarget('A', 'acc1:1')
  const epochA1 = refresher.getEpoch()
  const reqA1 = refresher.refresh({ mode: 'explicit' })
  await tick()
  assert.equal(resolvers.length, 1)

  // 切到画布 B（epoch 2）再立刻切回画布 A（epoch 3）。
  refresher.setTarget('B', 'acc1:1')
  const epochB = refresher.getEpoch()
  refresher.setTarget('A', 'acc1:1')
  const epochA2 = refresher.getEpoch()
  assert.ok(epochA1 < epochB && epochB < epochA2)
  assert.deepEqual(await reqA1, { status: 'aborted' })

  const reqA2 = refresher.refresh({ mode: 'explicit' })
  await tick()
  assert.equal(resolvers.length, 2)

  // epoch 3 先拿到权威新快照 rev 10；随后 epoch 1 晚到的旧快照 rev 2 到达。
  resolvers[1]!.resolve(makeCanvas({ id: 'A', revision: '10' }))
  const resA2 = await reqA2
  assert.equal(resA2.status, 'synced')
  assert.equal(resA2.canvas.revision, '10')

  resolvers[0]!.resolve(makeCanvas({ id: 'A', revision: '2' }))
  await tick()
  assert.equal(refresher.getAccepted()?.revision, '10')
  assert.equal(seenSnapshots.at(-1), 'A@10')
})

// ---------------------------------------------------------------------------
// 4. 上下文 projected()、object_states 保全 node_id、临时边门禁与 4:1 连切画幅
// ---------------------------------------------------------------------------

test('projected(canvas, intent)：仅对无服务端派生副作用的安全快路径返回 true', () => {
  const group = makeNode({
    id: 'g1',
    metadata: { ...makeNode().metadata, type_key: 'core.group' },
  })
  const child = makeNode({ id: 'child1', parent_id: 'g1' })
  const topEmptyImg = makeNode({ id: 'img-empty' })
  const topFilledImg = makeNode({
    id: 'img-filled',
    data: { ...makeNode().data, content_revision_id: 'ccrv_1' },
  })
  const refSource = makeNode({ id: 'ref-src' })
  const survivor = makeNode({
    id: 'survivor',
    prompt: {
      draft_id: 'd1',
      draft_revision: '1',
      action_key: 'gateway.generation',
      model_key: 'img-v1',
      text: '参考 @[ref-src]',
      parameters: {},
      references: [],
    },
  })
  const canvas = makeCanvas({
    nodes: [group, child, topEmptyImg, topFilledImg, refSource, survivor],
  })

  // 安全快路径 → true
  assert.equal(
    projected(canvas, {
      kind: 'actions',
      actions: [{ type: 'add_node', node_id: 'cwnode_new', type_key: 'core.image', x: 0, y: 0 }],
    }),
    true,
  )
  assert.equal(
    projected(canvas, {
      kind: 'actions',
      actions: [{ type: 'move_node', node_id: 'img-empty', x: 10, y: 20 }],
    }),
    true,
  )
  assert.equal(
    projected(canvas, {
      kind: 'actions',
      actions: [{ type: 'resize_node', node_id: 'img-empty', width: 300, height: 100 }],
    }),
    true,
  )
  assert.equal(
    projected(canvas, {
      kind: 'actions',
      actions: [{ type: 'update_metadata', node_id: 'img-empty', title: '改名' }],
    }),
    true,
  )
  assert.equal(
    projected(canvas, {
      kind: 'actions',
      actions: [{ type: 'disconnect_reference', edge_id: 'edge_1' }],
    }),
    true,
  )
  assert.equal(
    projected(canvas, {
      kind: 'actions',
      actions: [{ type: 'remove_nodes', node_ids: ['img-empty'], group_mode: 'subtree' }],
    }),
    true,
  )

  // 存在服务端派生副作用 → false
  assert.equal(
    projected(canvas, {
      kind: 'actions',
      actions: [
        {
          type: 'connect_reference',
          source_node_id: 'ref-src',
          target_node_id: 'img-empty',
          source_port: 'output',
          target_port: 'reference',
          role: 'reference',
        },
      ],
    }),
    false,
  )
  assert.equal(
    projected(canvas, {
      kind: 'actions',
      actions: [
        {
          type: 'replace_content',
          node_id: 'img-empty',
          payload: { body: 'hello' },
        },
      ],
    }),
    false,
  )
  assert.equal(
    projected(canvas, {
      kind: 'actions',
      actions: [
        {
          type: 'add_node',
          node_id: 'cwnode_scene',
          type_key: 'core.scene',
          x: 0,
          y: 0,
        },
      ],
    }),
    false,
  )
  assert.equal(
    projected(canvas, {
      kind: 'actions',
      actions: [
        {
          type: 'add_node',
          node_id: 'cwnode_rev',
          type_key: 'core.image',
          x: 0,
          y: 0,
          content_revision_id: 'ccrv_1',
        },
      ],
    }),
    false,
  )
  assert.equal(
    projected(canvas, {
      kind: 'actions',
      actions: [{ type: 'move_node', node_id: 'child1', x: 5, y: 5 }],
    }),
    false,
    '分组内移动会触发父组扩容和兄弟位移补偿',
  )
  assert.equal(
    projected(canvas, {
      kind: 'actions',
      actions: [{ type: 'resize_node', node_id: 'img-filled', width: 400, height: 200 }],
    }),
    false,
    '有内容媒体缩放会由后端按原图重算高度',
  )
  assert.equal(
    projected(canvas, {
      kind: 'actions',
      actions: [{ type: 'remove_nodes', node_ids: ['ref-src'], group_mode: 'subtree' }],
    }),
    false,
    '删除被幸存提示词引用的节点会推进幸存草稿修订',
  )
  assert.equal(projected(canvas, { kind: 'undo' }), false)
})

test('projectCanvas 合并真实回执形状不抹除 object_states.node_id；unabsorbedRevision 门控后续发送', async () => {
  const canvas = makeCanvas({
    revision: '1',
    object_states: [
      {
        kind: 'version',
        id: 'ver_1',
        node_id: 'n1',
        is_live: true,
        revision: '1',
      },
    ],
  })
  // 真实后端回执中 version 项不包含 node_id，合并后必须保留原 node_id。
  const confirmedIntent: Intent = {
    id: 'i-ver',
    canvasID: 'c1',
    kind: 'actions',
    actions: [{ type: 'select_version', node_id: 'n1', version_id: 'ver_1' }],
    state: 'confirmed',
    receipt: makeReceipt('3', {
      object_results: [
        {
          kind: 'version',
          id: 'ver_1',
          is_live: true,
          revision: '2',
        },
      ],
    }),
  }
  const view = projectCanvas(canvas, [confirmedIntent])
  const verState = view.object_states.find((s) => s.id === 'ver_1')
  assert.equal(verState?.node_id, 'n1')
  assert.equal(verState?.revision, '2')

  // unabsorbedRevision 识别出未吸收的 !projected 回执，阻止 sendNextIntent 抢跑。
  assert.equal(unabsorbedRevision(canvas, [confirmedIntent]), '3')
  assert.equal(unabsorbedRevision({ ...canvas, revision: '3' }, [confirmedIntent]), null)

  let sentCount = 0
  const q = new SaveQueue(
    memoryStorage({ version: 1, job: null, drafts: {}, outbox: [confirmedIntent] }),
    {
      lookup: async () => ({}),
      send: async () => {
        sentCount++
        return makeReceipt('4')
      },
    },
    () => {},
  )
  await q.load()
  q.stageIntent('c1', {
    kind: 'actions',
    actions: [{ type: 'move_node', node_id: 'n1', x: 50, y: 60 }],
  })
  await tick()
  // 快照仍在 rev 1，不能抢跑发送第二条意图。
  await q.sendNextIntent('c1', canvas)
  assert.equal(sentCount, 0)
  // 快照追到 rev 3 吸收后，立即放行第二条意图。
  const syncedCanvas = { ...canvas, revision: '3' }
  await q.pruneOutbox(syncedCanvas)
  await q.sendNextIntent('c1', syncedCanvas)
  assert.equal(sentCount, 1)
})

test('pending: 临时边在权威快照到达前不可断开，获得真实服务端 edge ID 后允许断开', () => {
  const src = makeNode({ id: 'src', metadata: { ...makeNode().metadata, title: '参考图' } })
  const dst = makeNode({ id: 'dst', metadata: { ...makeNode().metadata, title: '目标图' } })
  const canvas = makeCanvas({ nodes: [src, dst] })

  const connectIntent: Intent = {
    id: 'conn1',
    canvasID: 'c1',
    kind: 'actions',
    actions: [
      {
        type: 'connect_reference',
        source_node_id: 'src',
        target_node_id: 'dst',
        source_port: 'output',
        target_port: 'reference',
        role: 'reference',
      },
    ],
    state: 'confirmed',
    receipt: makeReceipt('2'),
  }
  const projectedView = projectCanvas(canvas, [connectIntent])
  const refsPending = promptReferences(
    projectedView,
    projectedView.nodes.find((n) => n.id === 'dst')!,
    promptFromNode(projectedView, dst),
    [],
  )
  assert.equal(refsPending.length, 1)
  assert.ok(refsPending[0]?.edgeID?.startsWith('pending:'))
  const canDisconnectPending =
    !!refsPending[0]?.edgeID && !refsPending[0].edgeID.startsWith('pending:')
  assert.equal(canDisconnectPending, false)

  // 权威快照到达后 edgeID 变为真实服务端 ID，允许断开。
  const syncedCanvas = makeCanvas({
    revision: '2',
    nodes: [src, dst],
    edges: [
      {
        id: 'cedge_real_1',
        source_node_id: 'src',
        target_node_id: 'dst',
        source_port: 'output',
        target_port: 'reference',
        role: 'reference',
        ordinal: 0,
        revision: '1',
      },
    ],
  })
  const refsReal = promptReferences(syncedCanvas, dst, promptFromNode(syncedCanvas, dst), [])
  assert.equal(refsReal[0]?.edgeID, 'cedge_real_1')
  assert.equal(
    !!refsReal[0]?.edgeID && !refsReal[0].edgeID.startsWith('pending:'),
    true,
  )
})

test('4:1 空图预览高度钳位 >= 100 且连续三次切画幅（第一笔在途时后两笔合并发送）', async () => {
  const emptyImg = makeNode({ id: 'img1', metadata: { ...makeNode().metadata, width: 300, height: 300 } })
  // 宽 300 选 4:1 原算 75 < minHeight(100)，必须钳位至 100。
  const wide = emptyNodePreviewSize(emptyImg, '4:1')
  assert.deepEqual(wide, { width: 300, height: nodeSizeLimits.minHeight })
  assert.equal(wide.height, 100)

  // 已有内容或非媒体节点返回 null。
  const filledImg = makeNode({
    id: 'img2',
    data: { ...makeNode().data, content_revision_id: 'ccrv_1' },
  })
  assert.equal(emptyNodePreviewSize(filledImg, '4:1'), null)
  const textNode = makeNode({
    id: 'txt1',
    metadata: { ...makeNode().metadata, type_key: 'core.text' },
  })
  assert.equal(emptyNodePreviewSize(textNode, '4:1'), null)

  // 连续 3 次切画幅：第 1 笔 16:9 已发出在途时，第 2 笔 4:1（高度 100）与第 3 笔 3:4（高度 400）合并为下一笔。
  const canvas = makeCanvas({ nodes: [emptyImg] })
  const sentActions: unknown[] = []
  let releaseFirst!: (r: Receipt) => void
  const q = new SaveQueue(
    memoryStorage(),
    {
      lookup: async () => ({}),
      send: (job) => {
        const actions = JSON.parse(job.body).payload.actions
        sentActions.push(actions)
        if (sentActions.length === 1) {
          return new Promise((resolve) => {
            releaseFirst = resolve
          })
        }
        return Promise.resolve(makeReceipt('3'))
      },
    },
    () => {},
  )

  const size1 = emptyNodePreviewSize(emptyImg, '16:9')!
  q.stageIntent('c1', {
    kind: 'actions',
    actions: [{ type: 'resize_node', node_id: 'img1', ...size1 }],
  })
  assert.equal(isLayoutOnlyIntent(q.outbox[0]!), true)
  const firstSend = q.sendNextIntent('c1', canvas)
  while (!releaseFirst) await tick()

  const size2 = emptyNodePreviewSize(emptyImg, '4:1')!
  assert.equal(size2.height, 100)
  const size3 = emptyNodePreviewSize(emptyImg, '3:4')!
  assert.equal(size3.height, 400)

  q.stageIntent('c1', {
    kind: 'actions',
    actions: [{ type: 'resize_node', node_id: 'img1', ...size2 }],
  })
  q.stageIntent('c1', {
    kind: 'actions',
    actions: [{ type: 'resize_node', node_id: 'img1', ...size3 }],
  })
  await tick()

  // 在途第 1 笔 + 合并后的第 2 笔 = 2 条 outbox，且均为纯布局意图。
  assert.equal(q.outbox.length, 2)
  assert.equal(q.outbox.every(isLayoutOnlyIntent), true)
  assert.deepEqual(q.outbox[1]?.actions, [
    { type: 'resize_node', node_id: 'img1', width: 300, height: 400 },
  ])

  releaseFirst(
    makeReceipt('2', {
      object_results: [
        { kind: 'node', id: 'img1', is_live: true, placement_revision: '2', data_revision: '1' },
      ],
    }),
  )
  await firstSend
  await q.sendNextIntent('c1', canvas)
  assert.equal(sentActions.length, 2)
  assert.deepEqual(sentActions[0], [
    { type: 'resize_node', node_id: 'img1', width: 300, height: 169 },
  ])
  assert.deepEqual(sentActions[1], [
    { type: 'resize_node', node_id: 'img1', width: 300, height: 400 },
  ])
  // 直接验证 coalesce 也保留单节点最终合法尺寸。
  const merged = coalesce(
    [
      {
        id: 'a',
        canvasID: 'c1',
        kind: 'actions',
        state: 'pending',
        actions: [{ type: 'resize_node', node_id: 'img1', width: 300, height: 100 }],
      },
    ],
    {
      id: 'b',
      canvasID: 'c1',
      kind: 'actions',
      state: 'pending',
      actions: [{ type: 'resize_node', node_id: 'img1', width: 300, height: 400 }],
    },
  )
  assert.equal(merged.outbox.length, 1)
})

// ---------------------------------------------------------------------------
// 5. tabLock：StrictMode、空草稿复制页秒开、含草稿非卡死选择与卸载摘除应答
// ---------------------------------------------------------------------------

function createFakeLockEnv() {
  type WaitEntry = {
    name: string
    signal?: AbortSignal
    resolve: () => void
    reject: (e: Error) => void
  }
  const held = new Set<string>()
  const queues = new Map<string, WaitEntry[]>()

  const wakeNext = (name: string) => {
    const q = queues.get(name)
    while (q && q.length > 0) {
      const next = q.shift()!
      if (next.signal?.aborted) continue
      held.add(name)
      next.resolve()
      return
    }
  }

  const locks: WebLockManager = {
    async request<T>(
      name: string,
      options: WebLockRequestOptions,
      callback: (lock: WebLock | null) => Promise<T> | T,
    ): Promise<T> {
      if (options.signal?.aborted) {
        throw Object.assign(new Error('Aborted'), { name: 'AbortError' })
      }
      if (options.ifAvailable) {
        if (held.has(name)) return callback(null)
        held.add(name)
        try {
          return await callback({ name })
        } finally {
          held.delete(name)
          wakeNext(name)
        }
      }
      if (held.has(name)) {
        await new Promise<void>((resolve, reject) => {
          const entry: WaitEntry = { name, signal: options.signal, resolve, reject }
          const list = queues.get(name) ?? []
          list.push(entry)
          queues.set(name, list)
          options.signal?.addEventListener(
            'abort',
            () => {
              const idx = list.indexOf(entry)
              if (idx >= 0) list.splice(idx, 1)
              reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }))
            },
            { once: true },
          )
        })
      } else {
        held.add(name)
      }
      try {
        return await callback({ name })
      } finally {
        held.delete(name)
        wakeNext(name)
      }
    },
  }

  // 内存 BroadcastChannel 总线
  const channels = new Map<string, Set<TabLockChannel>>()
  const createChannel = (name: string): TabLockChannel => {
    const set = channels.get(name) ?? new Set<TabLockChannel>()
    channels.set(name, set)
    let closed = false
    const ch: TabLockChannel = {
      onmessage: null,
      postMessage(message: unknown) {
        if (closed) return
        for (const peer of set) {
          if (peer !== ch) peer.onmessage?.({ data: message })
        }
      },
      close() {
        closed = true
        ch.onmessage = null
        set.delete(ch)
      },
    }
    set.add(ch)
    return ch
  }

  const createLifecycle = () => {
    const listeners: Record<'pagehide' | 'beforeunload', Set<() => void>> = {
      pagehide: new Set(),
      beforeunload: new Set(),
    }
    const target: PageLifecycleTarget = {
      addEventListener(type, fn) {
        listeners[type].add(fn)
      },
      removeEventListener(type, fn) {
        listeners[type].delete(fn)
      },
    }
    return {
      target,
      emit(type: 'pagehide' | 'beforeunload') {
        for (const fn of [...listeners[type]]) fn()
      },
    }
  }

  const createStorage = (initialTab?: string): TabStorage & { map: Map<string, string> } => {
    const map = new Map<string, string>()
    if (initialTab) map.set(TAB_STORAGE_KEY, initialTab)
    return {
      map,
      getItem: (k) => map.get(k) ?? null,
      setItem: (k, v) => void map.set(k, v),
    }
  }

  return { locks, createChannel, createLifecycle, createStorage }
}

test('tabLock：React StrictMode 成对释放屏障无缝复用同一 tabID，绝不孤立草稿', async () => {
  const env = createFakeLockEnv()
  const storage = env.createStorage('tab-strict')
  const localReleasing = new Map<string, Promise<void>>()

  const mount1 = await acquireTabLock({
    account: 'acc1',
    signal: new AbortController().signal,
    locks: env.locks,
    storage,
    createChannel: env.createChannel,
    lifecycle: env.createLifecycle().target,
    localReleasing,
    hasUnsavedData: async () => true,
  })
  assert.ok(mount1)
  assert.equal(mount1.tabID, 'tab-strict')
  assert.equal(mount1.forked, false)

  // StrictMode 卸载清理开始释放（包含异步 close 延迟），紧接着第二次挂载立刻到来。
  let finishClose!: () => void
  const releasing = mount1.release(
    () =>
      new Promise<void>((resolve) => {
        finishClose = resolve
      }),
  )
  const mount2Promise = acquireTabLock({
    account: 'acc1',
    signal: new AbortController().signal,
    locks: env.locks,
    storage,
    createChannel: env.createChannel,
    lifecycle: env.createLifecycle().target,
    localReleasing,
    hasUnsavedData: async () => true,
    graceMs: 20,
    pollMs: 5,
    onConflict: () => {
      assert.fail('StrictMode 二次挂载不得触发冲突选择面板')
    },
  })
  await tick()
  finishClose()
  await releasing
  const mount2 = await mount2Promise
  assert.ok(mount2)
  assert.equal(mount2.tabID, 'tab-strict')
  assert.equal(mount2.forked, false)
  await mount2.release()
})

test('tabLock：空草稿复制标签页自动派生新 tabID 秒开，无冲突提示', async () => {
  assert.equal(journalHasUnsavedData(emptyJournal()), false)
  assert.equal(
    journalHasUnsavedData({
      ...emptyJournal(),
      drafts: { k: { kind: 'text', title: '', value: 'x' } },
    }),
    true,
  )

  const env = createFakeLockEnv()
  const tab1Storage = env.createStorage('tab-orig')
  const tab1 = await acquireTabLock({
    account: 'acc1',
    signal: new AbortController().signal,
    locks: env.locks,
    storage: tab1Storage,
    createChannel: env.createChannel,
    lifecycle: env.createLifecycle().target,
    localReleasing: new Map(),
    hasUnsavedData: async () => false,
  })
  assert.ok(tab1)

  // 复制标签页继承相同 sessionStorage tabID，但原键无未保存数据 → 收到活跃页 pong 后静默分叉。
  const tab2Storage = env.createStorage('tab-orig')
  let conflictTriggered = false
  let nowMs = 0
  const tab2 = await acquireTabLock({
    account: 'acc1',
    signal: new AbortController().signal,
    locks: env.locks,
    storage: tab2Storage,
    createChannel: env.createChannel,
    lifecycle: env.createLifecycle().target,
    localReleasing: new Map(),
    hasUnsavedData: async () => false,
    generateTabID: () => 'tab-forked',
    graceMs: 600,
    pollMs: 50,
    now: () => nowMs,
    sleep: async (ms) => {
      nowMs += ms
    },
    onConflict: () => {
      conflictTriggered = true
    },
  })
  assert.ok(tab2)
  assert.equal(conflictTriggered, false)
  assert.equal(tab2.forked, true)
  assert.equal(tab2.tabID, 'tab-forked')
  assert.equal(tab2Storage.getItem(TAB_STORAGE_KEY), 'tab-forked')
  await tab2.release()
  await tab1.release()
})

test('tabLock：含未保存草稿时保留原键并提供非卡死选择（继续等待自动接管 / 独立新会话打开）', async () => {
  const env = createFakeLockEnv()

  // 路径 A：继续等待接管原草稿，旧页释放锁后自动无缝接管原 tabID。
  {
    const lifecycle1 = env.createLifecycle()
    const tab1 = await acquireTabLock({
      account: 'acc1',
      signal: new AbortController().signal,
      locks: env.locks,
      storage: env.createStorage('tab-draft'),
      createChannel: env.createChannel,
      lifecycle: lifecycle1.target,
      localReleasing: new Map(),
      hasUnsavedData: async () => true,
    })
    assert.ok(tab1)

    // 模拟慢 F5 刷新：旧页在卸载瞬间触发 pagehide 摘除 BroadcastChannel 应答，但锁晚于宽限窗释放。
    lifecycle1.emit('pagehide')

    const tab2Storage = env.createStorage('tab-draft')
    const conflicts: Array<TabLockConflictState | null> = []
    let nowMs = 0
    const tab2Promise = acquireTabLock({
      account: 'acc1',
      signal: new AbortController().signal,
      locks: env.locks,
      storage: tab2Storage,
      createChannel: env.createChannel,
      lifecycle: env.createLifecycle().target,
      localReleasing: new Map(),
      hasUnsavedData: async () => true,
      graceMs: 100,
      pollMs: 50,
      now: () => nowMs,
      sleep: async (ms) => {
        nowMs += ms
      },
      onConflict: (c) => conflicts.push(c),
    })

    while (!conflicts.some((c) => c !== null)) await tick()
    const activeConflict = conflicts.find((c) => c !== null)!
    assert.equal(activeConflict.tabID, 'tab-draft')
    assert.equal(activeConflict.waiting, false)
    // 原 sessionStorage 键不得被覆盖。
    assert.equal(tab2Storage.getItem(TAB_STORAGE_KEY), 'tab-draft')
    // 确认 pagehide 摘除了旧页 pong：宽限窗是走完轮询才进入冲突态，而不是被陈旧 pong 误判。
    assert.ok(nowMs >= 100)

    activeConflict.continueWaiting()
    assert.equal(conflicts.at(-1)?.waiting, true)

    // 旧页最终释放锁 → 新页自动无缝接管原 tabID。
    await tab1.release()
    const tab2 = await tab2Promise
    assert.ok(tab2)
    assert.equal(tab2.tabID, 'tab-draft')
    assert.equal(tab2.forked, false)
    assert.equal(conflicts.at(-1), null)
    await tab2.release()
  }

  // 路径 B：选择以独立新标签页打开，派生新 tabID 且不破坏原页持有与原草稿键；同时覆盖无 BroadcastChannel 纯轮询退化。
  {
    const tab1 = await acquireTabLock({
      account: 'acc1',
      signal: new AbortController().signal,
      locks: env.locks,
      storage: env.createStorage('tab-keep'),
      createChannel: null,
      lifecycle: env.createLifecycle().target,
      localReleasing: new Map(),
      hasUnsavedData: async () => true,
    })
    assert.ok(tab1)

    const tab2Storage = env.createStorage('tab-keep')
    let latestConflict: TabLockConflictState | null = null
    let nowMs = 0
    const tab2Promise = acquireTabLock({
      account: 'acc1',
      signal: new AbortController().signal,
      locks: env.locks,
      storage: tab2Storage,
      createChannel: null,
      lifecycle: env.createLifecycle().target,
      localReleasing: new Map(),
      hasUnsavedData: async () => true,
      generateTabID: () => 'tab-independent',
      graceMs: 100,
      pollMs: 50,
      now: () => nowMs,
      sleep: async (ms) => {
        nowMs += ms
      },
      onConflict: (c) => {
        latestConflict = c
      },
    })

    while (!latestConflict) await tick()
    ;(latestConflict as TabLockConflictState).openFreshSession()
    const tab2 = await tab2Promise
    assert.ok(tab2)
    assert.equal(tab2.tabID, 'tab-independent')
    assert.equal(tab2.forked, true)
    assert.equal(tab2Storage.getItem(TAB_STORAGE_KEY), 'tab-independent')
    await tab2.release()
    await tab1.release()
  }
})

// ---------------------------------------------------------------------------
// 7. 止血回归：本机确认桥、在途撤回不丢编辑、SSE/ACK 乱序零假红框、合并落盘与不泄漏
// ---------------------------------------------------------------------------

function makePrompt(
  nodeID: string,
  text: string,
  expectedDraftRevision: string | null,
): Prompt {
  return {
    type: 'save_prompt',
    node_id: nodeID,
    expected_draft_revision: expectedDraftRevision,
    expected_topology_revision: '1',
    read_set: [],
    action_key: 'gateway.generation',
    text,
    model_key: '',
    parameters: {},
    references: [],
  }
}

function makeDraft(prompt: Prompt): Draft {
  return {
    kind: 'text',
    title: prompt.model_key,
    value: prompt.text,
    prompt,
  }
}

test('P0 · 在途保存 A 期间删回空白绝不判等价删除，A 确认后自动以新基线补发清空', async () => {
  const storage = memoryStorage()
  const sentPayloads: Prompt[] = []
  let releaseFirstSend!: () => void
  const firstEntered = new Promise<void>((resolve) => {
    void resolve
  })
  void firstEntered
  let firstStarted!: () => void
  const firstSentPromise = new Promise<void>((resolve) => {
    firstStarted = resolve
  })
  let sendCount = 0
  const q = new SaveQueue(
    storage,
    {
      send: async (job) => {
        const body = JSON.parse(job.body) as { payload: Prompt }
        sentPayloads.push(body.payload)
        sendCount++
        if (sendCount === 1) {
          firstStarted()
          await new Promise<void>((resolve) => {
            releaseFirstSend = resolve
          })
          return {
            draft_id: 'd1',
            draft_revision: '1',
            change: { result_revision: '5' },
          }
        }
        return {
          draft_id: 'd1',
          draft_revision: '2',
          change: { result_revision: '6' },
        }
      },
      lookup: async () => {
        throw httpError(404)
      },
    },
    () => {},
    { draftPersistDelayMs: 0 },
  )

  const canvas = makeCanvas({ id: 'c1', revision: '4' })
  const emptyNode = canvas.nodes[0]!
  const key = 'prompt:c1:n1'
  const allowed = new Set<string>()

  const promptA = makePrompt(emptyNode.id, '啊a a a ', null)
  await q.updateDraft(key, makeDraft(promptA))

  // 自动保存 A 在途
  const firstSave = q.enqueue('/canvases/c1/commands', promptA, key, undefined, makeDraft(promptA))
  await firstSentPromise
  assert.equal(q.hasPendingPromptSave(key), true)

  // 在途期间创作者删回空白
  const promptBlank = makePrompt(emptyNode.id, '', null)
  await q.updateDraft(key, makeDraft(promptBlank))

  // 对照旧空快照：因本节点有在途保存，绝不能判 equivalentToSaved=true 清理草稿
  const duringFlight = evaluatePromptDraft(emptyNode, q.value.drafts[key]?.prompt, allowed, {
    confirmed: q.getConfirmedPrompt(key),
    inFlightSave: q.hasPendingPromptSave(key),
  })
  assert.equal(duringFlight.equivalentToSaved, false)
  assert.equal(duringFlight.conflict, false)
  assert.equal(duringFlight.dirty, true)
  assert.equal(duringFlight.displayText, '')

  // A 的回执到达（此时快照仍未返回，仍是空节点）
  releaseFirstSend()
  await firstSave

  // 确认桥已记录 A@rev1，且空白草稿被保留并推进到 expected_draft_revision='1'
  assert.equal(q.getConfirmedPrompt(key)?.draftRevision, '1')
  assert.equal(q.getConfirmedPrompt(key)?.prompt.text, '啊a a a ')
  assert.equal(q.value.drafts[key]?.prompt?.text, '')
  assert.equal(q.value.drafts[key]?.prompt?.expected_draft_revision, '1')

  const afterAckBeforeGet = evaluatePromptDraft(
    emptyNode,
    q.value.drafts[key]?.prompt,
    allowed,
    {
      confirmed: q.getConfirmedPrompt(key),
      inFlightSave: q.hasPendingPromptSave(key),
    },
  )
  assert.equal(afterAckBeforeGet.conflict, false)
  assert.equal(afterAckBeforeGet.dirty, true)
  assert.equal(afterAckBeforeGet.equivalentToSaved, false)
  assert.equal(afterAckBeforeGet.displayText, '')

  // 随后自动补发清空请求，服务端最终收到 "" 且 expected_draft_revision='1'
  const secondPayload = q.value.drafts[key]!.prompt!
  await q.enqueue('/canvases/c1/commands', secondPayload, key, undefined, makeDraft(secondPayload))
  assert.equal(sentPayloads.length, 2)
  assert.equal(sentPayloads[0]?.text, '啊a a a ')
  assert.equal(sentPayloads[1]?.text, '')
  assert.equal(sentPayloads[1]?.expected_draft_revision, '1')
  assert.equal(q.getConfirmedPrompt(key)?.prompt.text, '')
  assert.equal(q.getConfirmedPrompt(key)?.draftRevision, '2')
  await q.close()
})

test('P1 · 回执先于 GET 到达时不回退 DOM、立即续打 B 继承基线 1 零假冲突，且 A→AB 与 SSE 先到均零红框', async () => {
  const storage = memoryStorage()
  let releaseSend!: () => void
  let startedSend!: () => void
  let sendIdx = 0
  const q = new SaveQueue(
    storage,
    {
      send: async () => {
        sendIdx++
        if (sendIdx === 1) {
          return {
            draft_id: 'd1',
            draft_revision: '1',
            change: { result_revision: '5' },
          }
        }
        startedSend()
        await new Promise<void>((resolve) => {
          releaseSend = resolve
        })
        return {
          draft_id: 'd1',
          draft_revision: '2',
          change: { result_revision: '6' },
        }
      },
      lookup: async () => {
        throw httpError(404)
      },
    },
    () => {},
    { draftPersistDelayMs: 0 },
  )

  const staleCanvas = makeCanvas({ id: 'c1', revision: '4' })
  const staleNode = staleCanvas.nodes[0]!
  const key = 'prompt:c1:n1'
  const allowed = new Set<string>()

  // 1) A 保存成功，complete 删除 drafts[key]，但 GET 快照尚未到达
  const promptA = makePrompt('n1', '啊a a a ', null)
  await q.updateDraft(key, makeDraft(promptA))
  await q.enqueue('/canvases/c1/commands', promptA, key, undefined, makeDraft(promptA))
  assert.equal(q.value.drafts[key], undefined)

  // 仍用旧空快照评估：确认桥保证 displayText 仍是 '啊a a a '（绝不回退为空）
  const bridgedEval = evaluatePromptDraft(staleNode, q.value.drafts[key]?.prompt, allowed, {
    confirmed: q.getConfirmedPrompt(key),
    inFlightSave: q.hasPendingPromptSave(key),
  })
  assert.equal(bridgedEval.displayText, '啊a a a ')
  assert.equal(bridgedEval.conflict, false)
  assert.equal(bridgedEval.dirty, false)

  // 2) GET 未回前创作者立即续打 B：从 effectiveNodePrompt 继承 expected_draft_revision='1'
  const effectiveBeforeGet = effectiveNodePrompt(staleNode, q.getConfirmedPrompt(key))
  assert.equal(effectiveBeforeGet?.draft_revision, '1')
  const promptAB: Prompt = {
    ...promptFromNode(staleCanvas, { ...staleNode, prompt: effectiveBeforeGet }),
    text: '啊a a a 啊啊',
  }
  assert.equal(promptAB.expected_draft_revision, '1')
  await q.updateDraft(key, makeDraft(promptAB))

  // GET 到达带回 rev 1（正文 A）：零红框，仍保持 AB 且 dirty=true
  const canvasRev5 = makeCanvas({
    id: 'c1',
    revision: '5',
    nodes: [
      makeNode({
        id: 'n1',
        prompt: {
          draft_id: 'd1',
          draft_revision: '1',
          action_key: 'gateway.generation',
          model_key: '',
          text: '啊a a a ',
          parameters: {},
          references: [],
        },
      }),
    ],
  })
  await q.pruneOutbox(canvasRev5)
  assert.equal(q.getConfirmedPrompt(key), undefined, '快照覆盖后自动释放确认桥')
  const afterGetRev5 = evaluatePromptDraft(
    canvasRev5.nodes[0]!,
    q.value.drafts[key]?.prompt,
    allowed,
    { confirmed: q.getConfirmedPrompt(key), inFlightSave: q.hasPendingPromptSave(key) },
  )
  assert.equal(afterGetRev5.displayText, '啊a a a 啊啊')
  assert.equal(afterGetRev5.conflict, false)
  assert.equal(afterGetRev5.dirty, true)

  // 3) 发送 AB 期间继续打成 ABC，且自身 SSE 先触发 GET 把快照刷到 rev 2（HTTP 回执还未返回）
  const secondStarted = new Promise<void>((resolve) => {
    startedSend = resolve
  })
  const secondSave = q.enqueue('/canvases/c1/commands', promptAB, key, undefined, makeDraft(promptAB))
  await secondStarted
  const promptABC: Prompt = { ...promptAB, text: '啊a a a 啊啊aaa' }
  await q.updateDraft(key, makeDraft(promptABC))

  const sseNodeRev2 = makeNode({
    id: 'n1',
    prompt: {
      draft_id: 'd1',
      draft_revision: '2',
      action_key: 'gateway.generation',
      model_key: '',
      text: '啊a a a 啊啊',
      parameters: {},
      references: [],
    },
  })
  // SSE 抢跑导致快照已是 rev 2，而本地草稿基线仍是 rev 1，但在途期绝不误报冲突
  const sseRaceEval = evaluatePromptDraft(sseNodeRev2, q.value.drafts[key]?.prompt, allowed, {
    confirmed: q.getConfirmedPrompt(key),
    inFlightSave: q.hasPendingPromptSave(key),
  })
  assert.equal(sseRaceEval.conflict, false)
  assert.equal(sseRaceEval.displayText, '啊a a a 啊啊aaa')

  // HTTP 200 返回后，即便快照仍是旧 rev 1，也与确认桥 rev 2 对齐、零红框
  releaseSend()
  await secondSave
  assert.equal(q.value.drafts[key]?.prompt?.expected_draft_revision, '2')
  const ackBeforeGetEval = evaluatePromptDraft(
    canvasRev5.nodes[0]!,
    q.value.drafts[key]?.prompt,
    allowed,
    { confirmed: q.getConfirmedPrompt(key), inFlightSave: q.hasPendingPromptSave(key) },
  )
  assert.equal(ackBeforeGetEval.conflict, false)
  assert.equal(ackBeforeGetEval.dirty, true)
  assert.equal(ackBeforeGetEval.displayText, '啊a a a 啊啊aaa')
  // 手动“更新基线”读取的也是有效基线 '2'，绝不会倒退回旧快照 '1'
  assert.equal(
    effectiveNodePrompt(canvasRev5.nodes[0]!, q.getConfirmedPrompt(key))?.draft_revision,
    '2',
  )
  await q.close()
})

test('P1 · 真实远端 409 冲突在请求落地后准确提示红框，且 reconcileUnknown 200 同步写入确认桥', async () => {
  const storage = memoryStorage()
  let mode: 'conflict' | 'unknown' = 'conflict'
  const q = new SaveQueue(
    storage,
    {
      send: async () => {
        if (mode === 'conflict') throw httpError(409, 'creative_revision_conflict')
        throw new Error('network dropped')
      },
      lookup: async () => ({
        draft_id: 'd1',
        draft_revision: '3',
        change: { result_revision: '9' },
      }),
    },
    () => {},
    { draftPersistDelayMs: 0 },
  )

  const key = 'prompt:c1:n1'
  const p1 = makePrompt('n1', 'mine', '1')
  await q.updateDraft(key, makeDraft(p1))
  await q.enqueue('/canvases/c1/commands', p1, key, undefined, makeDraft(p1))
  assert.equal(q.value.job?.state, 'rejected')
  assert.equal(q.hasPendingPromptSave(key), false)

  const remoteNode = makeNode({
    id: 'n1',
    prompt: {
      draft_id: 'd1',
      draft_revision: '2',
      action_key: 'gateway.generation',
      model_key: '',
      text: 'remote',
      parameters: {},
      references: [],
    },
  })
  const conflictEval = evaluatePromptDraft(remoteNode, q.value.drafts[key]?.prompt, new Set(), {
    confirmed: q.getConfirmedPrompt(key),
    inFlightSave: q.hasPendingPromptSave(key),
  })
  assert.equal(conflictEval.conflict, true)
  await q.dismissRejected()

  // 断网 unknown 后通过 reconcileUnknown 200 恢复，确认桥原子落位
  mode = 'unknown'
  const p2 = makePrompt('n1', 'recovered', '2')
  await q.updateDraft(key, makeDraft(p2))
  await q.enqueue('/canvases/c1/commands', p2, key, undefined, makeDraft(p2))
  assert.equal(q.value.job?.state, 'unknown')
  const outcome = await q.reconcileUnknown((job) => jobCanvasID(job) !== null)
  assert.equal(outcome.outcome, 'completed')
  assert.equal(q.getConfirmedPrompt(key)?.draftRevision, '3')
  assert.equal(q.getConfirmedPrompt(key)?.prompt.text, 'recovered')
  await q.close()
})

test('P1 · 20 次连续按键合并落盘、不破坏 outbox 引用、回执落盘期无 busy=true/job=null 盲区且无 confirmations 泄漏', async () => {
  let saved = emptyJournal()
  let saveCalls = 0
  let blockCompleteSave = false
  let releaseCompleteSave: (() => void) | null = null
  let completeSavePaused!: () => void
  const completePausedPromise = new Promise<void>((resolve) => {
    completeSavePaused = resolve
  })
  const storage = {
    load: async () => structuredClone(saved),
    save: async (v: Journal) => {
      saveCalls++
      if (blockCompleteSave && v.job === null) {
        completeSavePaused()
        await new Promise<void>((resolve) => {
          releaseCompleteSave = resolve
        })
      }
      saved = structuredClone(v)
    },
  }
  const q = new SaveQueue(
    storage,
    {
      send: async (job) => {
        assert.equal(saved.job?.state, 'unknown', '发送前必先持久写入 unknown')
        const parsed = JSON.parse(job.body) as { payload: { type: string } }
        if (parsed.payload.type === 'save_prompt') {
          return {
            draft_id: 'd1',
            draft_revision: '1',
            change: { result_revision: '5' },
          }
        }
        return {
          change_id: 'ch_1',
          result_revision: '6',
          result_topology_revision: '1',
          object_results: [],
          created_ids: [],
          omitted_reference_ids: [],
        }
      },
      lookup: async () => {
        throw httpError(404)
      },
    },
    () => {},
    { draftPersistDelayMs: 120 },
  )

  // 先放一个 outbox 数组用于验证打字不换掉 outbox 引用
  await q.update({ ...q.value, outbox: [] })
  const outboxBeforeTyping = q.value.outbox
  saveCalls = 0

  const key = 'prompt:c1:n1'
  let lastPrompt = makePrompt('n1', '', null)
  for (let i = 1; i <= 20; i++) {
    lastPrompt = makePrompt('n1', '啊'.repeat(i), null)
    void q.updateDraft(key, makeDraft(lastPrompt))
    assert.equal(
      q.value.outbox,
      outboxBeforeTyping,
      '普通打字绝不重建 outbox 引用',
    )
  }
  assert.equal(saveCalls, 0, '节流窗内 20 次按键不触发 20 次同步/串行存储')

  // 挂起回执收尾的最后一次落盘，验证 busy=true 时 activeOperation 依然准确标识本节点保存且不进入空闲阻塞态
  blockCompleteSave = true
  const savePromise = q.enqueue('/canvases/c1/commands', lastPrompt, key, undefined, makeDraft(lastPrompt))
  await completePausedPromise
  assert.equal(q.busy, true)
  assert.equal(q.value.job, null)
  assert.equal(q.activeOperation?.isSavePrompt, true)
  assert.equal(q.activeOperation?.draftKey, key)
  assert.equal(q.hasPendingPromptSave(key), true)
  // 输入许可判定只看 idleBlockedJob = !!job && !busy，因此全程为 false
  assert.equal(!!q.value.job && !q.busy, false)

  releaseCompleteSave!()
  await savePromise
  blockCompleteSave = false
  assert.ok(saveCalls <= 3, `20 次按键 + 1 次保存应合并为 <=3 次落盘，实际 ${saveCalls}`)

  // 验证 50 次快速布局合并不会在 confirmations 留下泄漏条目
  const c = makeCanvas({ id: 'c1', revision: '5' })
  const movePromises: Promise<Receipt>[] = []
  for (let i = 1; i <= 50; i++) {
    const staged = q.stageIntent('c1', {
      kind: 'actions',
      actions: [{ type: 'move_node', node_id: 'n1', x: i * 10, y: 0 }],
    })
    movePromises.push(staged.done)
  }
  assert.equal(q.outbox.length, 1, '50 次布局应合并为 1 条尾意图')
  await q.sendNextIntent('c1', c)
  const receipts = await Promise.all(movePromises)
  assert.equal(receipts.length, 50)
  const internalConfirmations = (
    q as unknown as { confirmations: Map<string, unknown> }
  ).confirmations
  assert.equal(internalConfirmations.size, 0, '合并后的子意图不得在 confirmations 中泄漏')

  // 验证 saveStatus 能准确反映未保存提示词草稿与冲突态（不误亮 saved）
  assert.equal(
    saveStatus({
      canvasID: 'c1',
      outbox: [],
      job: null,
      busy: false,
      online: true,
      comparing: false,
      confirmedOnce: true,
      hasPendingDrafts: true,
    }),
    'saving',
  )
  assert.equal(
    saveStatus({
      canvasID: 'c1',
      outbox: [],
      job: null,
      busy: false,
      online: true,
      comparing: false,
      confirmedOnce: true,
      hasDraftConflict: true,
    }),
    'conflict',
  )
  assert.equal(
    saveStatus({
      canvasID: 'c1',
      outbox: [],
      job: null,
      busy: false,
      online: false,
      comparing: false,
      confirmedOnce: true,
      hasPendingDrafts: true,
    }),
    'offline',
  )
  await q.close()
})

test('H3 首尾帧回执先于快照时不回闪，新草稿覆盖回执，快照追平后释放', async () => {
  const q = new SaveQueue(memoryStorage(), {
    send: async () => ({ draft_id: 'd1', draft_revision: '2', change: { result_revision: '5' } }),
    lookup: async () => ({}),
  }, () => {}, { draftPersistDelayMs: 0 })
  const key = 'prompt:c1:n1'
  const prompt = {
    ...makePrompt('n1', '海边', '1'),
    model_key: 'minimax-h3',
    parameters: { generation_mode: 'frames' },
  }
  const node = makeNode({
    metadata: { ...makeNode().metadata, type_key: 'core.video' },
    prompt: { ...prompt, draft_id: 'd1', draft_revision: '1', parameters: { aspect_ratio: '16:9' }, references: [] },
  })
  const canvas = makeCanvas({ nodes: [node], revision: '4' })
  const catalog = {
    disabled_reason: '',
    models: [{
      key: 'minimax-h3', kind: 'video' as const, configuration_revision: '1', label: 'MiniMax H3',
      parameters: [
        { key: 'generation_mode', type: 'string' as const, label: '模式', options: ['reference', 'frames'], required: false, default: 'reference' },
        { key: 'aspect_ratio', type: 'string' as const, label: '比例', options: ['16:9', '9:16'], required: false, default: '16:9', modes: ['reference'] },
      ],
    }],
  }
  await q.updateDraft(key, makeDraft(prompt))
  await q.enqueue('/canvases/c1/commands', prompt, key, undefined, makeDraft(prompt))
  assert.equal(q.value.drafts[key], undefined)
  assert.deepEqual(pendingNodeRatios(canvas, q.value.drafts, q.confirmedPromptValues(), catalog), { n1: 'first_frame' })
  assert.deepEqual(pendingNodeRatios({ ...canvas, id: 'other' }, q.value.drafts, q.confirmedPromptValues(), catalog), {})
  await q.updateDraft(key, makeDraft({ ...prompt, parameters: { aspect_ratio: '9:16' } }))
  assert.deepEqual(pendingNodeRatios(canvas, q.value.drafts, q.confirmedPromptValues(), catalog), { n1: '9:16' })
  await q.updateDraft(key, undefined)
  const synced = { ...node, prompt: effectiveNodePrompt(node, q.getConfirmedPrompt(key)) }
  assert.deepEqual(pendingNodeRatios({ ...canvas, nodes: [synced] }, q.value.drafts, q.confirmedPromptValues(), catalog), {})
})

test('H3 删除首帧后追加尾帧，待确认连线按目标节点最大序号追加，不按临时 ID 排序', () => {
  const target = makeNode({ id: 'video', metadata: { ...makeNode().metadata, type_key: 'core.video' } })
  const source = (id: string) => makeNode({ id })
  const connect = (id: string) => ({
    source_node_id: id, target_node_id: target.id,
    source_port: 'output' as const, target_port: 'reference' as const, role: 'reference' as const,
  })
  const canvas = makeCanvas({
    nodes: [source('B'), source('C'), target],
    edges: [{ ...connect('B'), id: 'saved', ordinal: 1, revision: '1' }],
  })
  const intent = (id: string, src: string): Intent => ({
    id, canvasID: canvas.id, kind: 'actions', state: 'confirmed', receipt: makeReceipt('2'),
    actions: [{ type: 'connect_reference', ...connect(src) }],
  })
  for (const view of [
    projectCanvas(canvas, [intent('a', 'C')]),
    projectCanvas({ ...canvas, edges: [] }, [intent('z', 'B'), intent('a', 'C')]),
  ]) {
    const refs = promptReferences(view, target, promptFromNode(view, target))
    const { badges } = framesReferenceAnalysis(true, refs, view.nodes)
    assert.deepEqual(refs.map((r) => [r.sourceID, badges.get(r.key)]), [['B', '首帧'], ['C', '尾帧']])
  }
})
