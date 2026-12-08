import assert from 'node:assert/strict'
import test from 'node:test'
import { ApiError } from '../src/api/transport.ts'
import type {
  CommandReceipt,
  ImageDocument,
  ImageLayer,
  ImageManifest,
  RevisionItem,
  RevisionPage,
  RevisionView,
} from '../src/creative-image/api.ts'
import { generateLayerID } from '../src/creative-image/api.ts'
import {
  applyImageOp,
  buildSolidFillTileGrid,
  evaluateWritebackTrust,
  touchedUnitsForOps,
  type ImageOperation,
} from '../src/creative-image/state/apply.ts'
import { groupImageRevisions } from '../src/creative-image/state/history.ts'
import { resolveImageShortcut } from '../src/creative-image/state/keymap.ts'
import {
  ImageSession,
  resolveTabSessionID,
  type ImageSessionTransport,
  type SessionClock,
} from '../src/creative-image/state/session.ts'
import { buildInverseOps } from '../src/creative-image/state/undo.ts'
import { createMemoryOpfsBackend } from '../src/creative-image/workers/opfs.ts'

function makeClock(): { clock: SessionClock; flushTimers: () => void } {
  let now = 1_700_000_000_000
  let nextID = 1
  const timers = new Map<number, () => void>()
  return {
    clock: {
      now: () => (now += 10),
      setTimeout: (fn) => {
        const id = nextID++
        timers.set(id, fn)
        return id
      },
      clearTimeout: (handle) => {
        timers.delete(handle as number)
      },
      online: () => true,
    },
    flushTimers: () => {
      for (const [id, fn] of [...timers.entries()]) {
        timers.delete(id)
        fn()
      }
    },
  }
}

function makeLayer(id: string, order: number, overrides: Partial<ImageLayer> = {}): ImageLayer {
  return {
    id,
    kind: 'pixel',
    name: `图层 ${order + 1}`,
    parent_id: null,
    order,
    visible: true,
    color_tag: 'none',
    blend_mode: 'normal',
    opacity: 1,
    fill_opacity: 1,
    locked_position: false,
    locked_all: false,
    offset_x: 0,
    offset_y: 0,
    pixel_bounds: { x: 0, y: 0, width: 512, height: 512 },
    manifest_root_id: `m2_${'a'.repeat(64)}`,
    ...overrides,
  }
}

function makeDoc(rev: string, layers: ImageLayer[], extraUnitRevs: Record<string, string> = {}): ImageDocument {
  const unit_revs: Record<string, string> = { canvas: '1', layers: rev, ...extraUnitRevs }
  for (const l of layers) {
    unit_revs[`layer:${l.id}`] ??= rev
    if (l.kind === 'pixel') unit_revs[`layer:${l.id}:pixels`] ??= rev
  }
  return {
    id: 'cwdoc_img_1',
    title: '棚拍人像精修',
    type_key: 'layered_image',
    content_revision_id: `ccrv_${rev}`,
    revision: rev,
    unit_revs,
    trashed_at: null,
    created_at: '2026-12-08T10:00:00Z',
    updated_at: '2026-12-08T10:00:00Z',
    image: {
      schema_version: 1,
      canvas: { width: 1024, height: 1024, ppi: 72, color_space: 'srgb8' },
      layers,
    },
  }
}

const sampleManifest = (id: string): ImageManifest => ({
  tile_edge: 512,
  pixel_format: 'rgba8',
  bounds: { x: 0, y: 0, width: 512, height: 512 },
  tiles: [{ tx: 0, ty: 0, tile_id: `cimgt_${id.slice(3, 15)}` }],
})

test('Idle heartbeat keeps exact base object identity and triggers zero re-reads or emissions', async () => {
  const l1 = makeLayer(generateLayerID(), 0)
  const doc = makeDoc('2', [l1])
  let fullReads = 0
  let manifestReads = 0

  const transport: ImageSessionTransport = {
    async readDocument() {
      fullReads++
      return doc
    },
    async readRevisions(): Promise<RevisionPage> {
      return { items: [], next_cursor: null }
    },
    async readRevision(): Promise<RevisionView> {
      throw new Error('should not read revision on empty heartbeat')
    },
    async batchGetManifests(ids) {
      manifestReads++
      return Object.fromEntries(ids.map((id) => [id, sampleManifest(id)]))
    },
    async command(): Promise<CommandReceipt> {
      throw new Error('unused')
    },
  }

  const { clock } = makeClock()
  const session = new ImageSession({ documentID: doc.id, accountID: 'acc_1', transport, clock })
  await session.start()
  const baseBefore = session.snapshot().base
  let emissions = 0
  session.subscribe(() => { emissions++ })

  const outcome = await session.syncFromServer()
  assert.equal(outcome, 'unchanged')
  assert.strictEqual(session.snapshot().base, baseBefore)
  assert.equal(emissions, 0)
  assert.equal(fullReads, 1)
  assert.equal(manifestReads, 1)
  session.dispose()
})

test('Multi-tab sync handles incremental removed_units + root-hash diff, whole restore "*", and >200 batch changes', async () => {
  const idA = generateLayerID()
  const idB = generateLayerID()
  const rootOld = `m2_${'a'.repeat(64)}`
  const rootNew = `m2_${'b'.repeat(64)}`
  let serverDoc = makeDoc('2', [
    makeLayer(idA, 0, { manifest_root_id: rootOld }),
    makeLayer(idB, 1, { manifest_root_id: rootOld }),
  ])
  let revisionItems: RevisionItem[] = []
  let unitFetchCalls: string[][] = []
  let manifestFetchCalls: string[][] = []
  let fullReads = 0

  const transport: ImageSessionTransport = {
    async readDocument() {
      fullReads++
      return serverDoc
    },
    async readRevisions(): Promise<RevisionPage> {
      return { items: revisionItems, next_cursor: null }
    },
    async readRevision(_id, rev, units): Promise<RevisionView> {
      unitFetchCalls.push([...(units ?? [])])
      return {
        revision: rev,
        title: serverDoc.title,
        actor_kind: 'photographer',
        run_id: null,
        restored_from: null,
        changed_units: [...(units ?? [])],
        annotated_units: [],
        removed_units: [],
        unit_revs: { canvas: '1', layers: rev, [`layer:${idA}`]: rev, [`layer:${idA}:pixels`]: rev },
        created_at: '2026-12-08T10:01:00Z',
        view: {
          image_units: {
            layers: [{ id: idA, kind: 'pixel', order: 0, parent_id: null }],
            [`layer:${idA}`]: { id: idA, name: '新名称', opacity: 0.5 },
            [`layer:${idA}:pixels`]: { pixel_bounds: { x: 0, y: 0, width: 512, height: 512 }, manifest_root_id: rootNew },
          },
        },
      }
    },
    async batchGetManifests(ids) {
      manifestFetchCalls.push([...ids])
      return Object.fromEntries(ids.map((id) => [id, sampleManifest(id)]))
    },
    async command(): Promise<CommandReceipt> {
      throw new Error('unused')
    },
  }

  const { clock } = makeClock()
  const session = new ImageSession({ documentID: serverDoc.id, accountID: 'acc_1', transport, clock })
  await session.start()
  assert.equal(fullReads, 1)
  assert.deepEqual(manifestFetchCalls, [[rootOld]])

  // Case 1: Incremental sync with removed layer B + updated layer A new manifest root
  revisionItems = [
    {
      revision: '3',
      title: serverDoc.title,
      actor_kind: 'photographer',
      run_id: null,
      restored_from: null,
      changed_units: ['layers', `layer:${idA}`, `layer:${idA}:pixels`],
      annotated_units: [],
      removed_units: [`layer:${idB}`, `layer:${idB}:pixels`],
      created_at: '2026-12-08T10:01:00Z',
    },
  ]
  const res1 = await session.syncFromServer()
  assert.equal(res1, 'incremental')
  assert.equal(session.snapshot().base?.layers?.length ?? session.snapshot().base?.image.layers.length, 1)
  assert.equal(session.snapshot().base?.image.layers[0]?.name, '新名称')
  assert.equal(session.snapshot().base?.image.layers[0]?.manifest_root_id, rootNew)
  // Manifest fetch only requested the NEW root hash (rootNew), not rootOld!
  assert.deepEqual(manifestFetchCalls[1], [rootNew])
  assert.equal(unitFetchCalls.length, 1)

  // Case 2: Whole restore "*" triggers ONE full document read
  serverDoc = makeDoc('4', [makeLayer(idA, 0, { name: '恢复版', manifest_root_id: rootOld })])
  revisionItems = [
    {
      revision: '4',
      title: serverDoc.title,
      actor_kind: 'photographer',
      run_id: null,
      restored_from: '2',
      changed_units: ['*'],
      annotated_units: [],
      removed_units: [],
      created_at: '2026-12-08T10:02:00Z',
    },
  ]
  const res2 = await session.syncFromServer()
  assert.equal(res2, 'full')
  assert.equal(fullReads, 2)
  assert.equal(session.snapshot().base?.image.layers[0]?.name, '恢复版')

  // Case 3: > 200 changed units triggers ONE full document read (not 200+ unit pulls)
  const manyUnits = Array.from({ length: 205 }, (_, i) => `layer:lyr_${String(i).padStart(21, 'a')}`)
  serverDoc = makeDoc('5', [makeLayer(idA, 0, { name: '批量后', manifest_root_id: rootOld })])
  revisionItems = [
    {
      revision: '5',
      title: serverDoc.title,
      actor_kind: 'photographer',
      run_id: null,
      restored_from: null,
      changed_units: manyUnits,
      annotated_units: [],
      removed_units: [],
      created_at: '2026-12-08T10:03:00Z',
    },
  ]
  const res3 = await session.syncFromServer()
  assert.equal(res3, 'full')
  assert.equal(fullReads, 3)
  assert.equal(session.snapshot().base?.revision, '5')
  session.dispose()
})

test('Own-undo skips units advanced by another tab/actor and swaps pixel manifest root with zero reupload', async () => {
  const idA = generateLayerID()
  const root1 = `m2_${'1'.repeat(64)}`
  const root2 = `m2_${'2'.repeat(64)}`
  let rev = 1
  const doc = makeDoc('1', [makeLayer(idA, 0, { manifest_root_id: root1, opacity: 1 })])
  const sentOps: unknown[] = []

  const transport: ImageSessionTransport = {
    async readDocument() { return doc },
    async readRevisions(): Promise<RevisionPage> { return { items: [], next_cursor: null } },
    async readRevision(): Promise<RevisionView> { throw new Error('unused') },
    async batchGetManifests(ids) {
      return Object.fromEntries(ids.map((id) => [id, sampleManifest(id)]))
    },
    async command(_id, _opID, _at, payload): Promise<CommandReceipt> {
      sentOps.push(payload)
      rev += 1
      assert.ok('operations' in payload, 'Wire payload must use operations, never ops')
      assert.equal('ops' in (payload as Record<string, unknown>), false)
      assert.equal('after' in (payload as Record<string, unknown>), false)
      const ops = payload.operations as unknown as ImageOperation[]
      const unit_revs: Record<string, string> = {}
      const changed_units: string[] = []
      for (const o of ops) {
        if (o.op === 'set_layer_pixels') {
          unit_revs[`layer:${o.id}:pixels`] = String(rev)
          changed_units.push(`layer:${o.id}:pixels`)
        } else if (o.op === 'update_layers') {
          for (const u of o.layers) {
            unit_revs[`layer:${u.id}`] = String(rev)
            changed_units.push(`layer:${u.id}`)
          }
        }
      }
      return {
        revision: String(rev),
        changed_units,
        annotated_units: [],
        removed_units: [],
        reset_required: false,
      }
    },
  }

  const { clock } = makeClock()
  const session = new ImageSession({ documentID: doc.id, accountID: 'acc_1', transport, clock })
  await session.start()

  // Step 1: Pixel change root1 -> root2 (own rev 2)
  await session.commitOps({
    label: '自由变换',
    ops: [{ op: 'set_layer_pixels', id: idA, manifest_root_id: root2, pixel_bounds: { x: 0, y: 0, width: 512, height: 512 } }],
  })
  // Step 2: Opacity change 1 -> 0.6 (own rev 3)
  await session.commitOps({
    label: '修改不透明度',
    ops: [{ op: 'update_layers', layers: [{ id: idA, opacity: 0.6 }] }],
  })
  assert.equal(session.snapshot().base?.image.layers[0]?.manifest_root_id, root2)
  assert.equal(session.snapshot().base?.image.layers[0]?.opacity, 0.6)

  // Simulate another tab advancing layer:<idA> (opacity unit) to rev 4 (NOT in this tab's ownRevisions!).
  const curBase = session.snapshot().base!
  curBase.unit_revs[`layer:${idA}`] = '4'

  // Pressing Cmd+Z must SKIP step 2 (advanced by other tab) and undo step 1 directly back to root1 with zero upload!
  const undoResult = await session.undo()
  assert.equal(undoResult.applied, true)
  assert.match(undoResult.notice ?? '', /已跳过/)
  assert.equal(session.snapshot().base?.image.layers[0]?.manifest_root_id, root1)
  const lastSent = sentOps.at(-1) as { operations: ImageOperation[] }
  assert.equal(lastSent.operations[0]?.op, 'set_layer_pixels')
  assert.equal((lastSent.operations[0] as Extract<ImageOperation, { op: 'set_layer_pixels' }>).manifest_root_id, root1)
  session.dispose()
})

test('Pixel 409 conflict preserves server layer and saves local pixels as "未合并的改动"; StrictMode detach waits for OPFS & commit', async () => {
  const idA = generateLayerID()
  const rootServer = `m2_${'9'.repeat(64)}`
  const rootLocal = `m2_${'7'.repeat(64)}`
  const initialDoc = makeDoc('1', [makeLayer(idA, 0, { name: '主体层', manifest_root_id: `m2_${'1'.repeat(64)}` })])
  const serverDocAfterOther = makeDoc('2', [makeLayer(idA, 0, { name: '主体层', manifest_root_id: rootServer })])
  const opfs = createMemoryOpfsBackend()
  let commandCalls = 0

  const transport: ImageSessionTransport = {
    async readDocument() {
      return commandCalls === 0 ? initialDoc : serverDocAfterOther
    },
    async readRevisions(): Promise<RevisionPage> { return { items: [], next_cursor: null } },
    async readRevision(): Promise<RevisionView> { throw new Error('unused') },
    async batchGetManifests(ids) {
      return Object.fromEntries(ids.map((id) => [id, sampleManifest(id)]))
    },
    async command(_id, _opID, _at, payload): Promise<CommandReceipt> {
      commandCalls++
      const ops = payload.operations as unknown as ImageOperation[]
      if (commandCalls === 1) {
        throw new ApiError(409, 'creative_document_conflict', '冲突')
      }
      const added = (ops[0] as Extract<ImageOperation, { op: 'add_layers' }>).layers[0]!
      return {
        revision: '3',
        changed_units: ['layers', `layer:${added.id}`, `layer:${added.id}:pixels`],
        annotated_units: [],
        removed_units: [],
        reset_required: false,
      }
    },
  }

  const { clock, flushTimers } = makeClock()
  const session = new ImageSession({
    documentID: initialDoc.id,
    accountID: 'acc_1',
    tabSessionID: 'tab_main',
    transport,
    clock,
    opfs,
  })
  session.attach()
  await session.start()

  const opID = 'op_pixel_conflict'
  await session.writeOpfsDirtyTiles(opID, [{ tileKey: '0_0', wire: new Uint8Array([1, 2, 3]) }])
  // Simulate StrictMode detach during save: session must NOT dispose while commit is in flight.
  const commitPromise = session.commitOps({
    label: '自由变换',
    ops: [{ op: 'set_layer_pixels', id: idA, manifest_root_id: rootLocal, pixel_bounds: { x: 0, y: 0, width: 512, height: 512 } }],
    opfsOperationID: opID,
    pixelFallback: {
      sourceLayerName: '主体层',
      manifestRootID: rootLocal,
      bounds: { x: 0, y: 0, width: 512, height: 512 },
      offsetX: 0,
      offsetY: 0,
    },
  })
  session.detach()
  flushTimers()
  assert.equal(session.isDisposed, false)

  await commitPromise
  const layers = session.snapshot().base?.image.layers ?? []
  assert.equal(layers.length, 2)
  assert.equal(layers[0]?.manifest_root_id, rootServer)
  assert.equal(layers[1]?.name, '未合并的改动')
  assert.equal(layers[1]?.manifest_root_id, rootLocal)
  assert.match(session.snapshot().conflictNotice ?? '', /未合并的改动/)
  // OPFS dirty tiles for this operation cleaned after ACK.
  assert.equal((await opfs.listDirty('acc_1', initialDoc.id, 'tab_main')).length, 0)
  // Now that queue is empty and detached, session cleans up cleanly.
  assert.equal(session.isDisposed, true)
})

test('Writeback trust evaluation, history grouping, solid neutral tile grid, and keymap resolve accurately', () => {
  const origin = { canvas_id: 'c1', node_id: 'n1', initial_content_revision_id: 'rev_init' }
  const makeNode = (revID: string, basedOn?: Record<string, unknown>, sourceType?: 'scene' | 'layered_image') => ({
    id: 'n1',
    metadata: { type_key: 'core.image', title: '原图', x: 0, y: 0, width: 300, height: 300 },
    data: { content_revision_id: revID, config: basedOn ? { based_on: basedOn } : {} },
    content: { id: revID, kind: 'image' },
    data_revision: '5',
    based_on_source_type: sourceType,
  }) as unknown as Parameters<typeof evaluateWritebackTrust>[0]['sourceNode']

  assert.equal(
    evaluateWritebackTrust({ origin, documentID: 'd1', sourceNode: makeNode('rev_init') }).trusted,
    true,
  )
  assert.equal(
    evaluateWritebackTrust({
      origin,
      documentID: 'd1',
      sourceNode: makeNode('rev_exp2', { source_type: 'layered_image', document_id: 'd1', content_revision_id: 'rev_exp2' }, 'layered_image'),
    }).trusted,
    true,
  )
  const untrusted = evaluateWritebackTrust({ origin, documentID: 'd1', sourceNode: makeNode('rev_external') })
  assert.equal(untrusted.trusted, false)

  const tiles = buildSolidFillTileGrid(600, 600, [128, 128, 128, 255], 512)
  assert.equal(tiles.length, 4)
  assert.deepEqual(tiles.map((t) => [t.width, t.height]), [[512, 512], [88, 512], [512, 88], [88, 88]])

  const groups = groupImageRevisions([
    { revision: '3', title: 't', actor_kind: 'photographer', run_id: null, restored_from: null, changed_units: ['layer:lyr_1'], annotated_units: [], removed_units: [], created_at: '2026-12-08T10:01:30Z' },
    { revision: '2', title: 't', actor_kind: 'photographer', run_id: null, restored_from: null, changed_units: ['layer:lyr_1'], annotated_units: [], removed_units: [], created_at: '2026-12-08T10:00:30Z' },
    { revision: '1', title: 't', actor_kind: 'photographer', run_id: null, restored_from: null, changed_units: ['*'], annotated_units: [], removed_units: [], created_at: '2026-12-08T10:00:00Z' },
  ])
  assert.equal(groups.length, 2)
  assert.deepEqual(groups[0]?.revisions, ['3', '2'])
  assert.equal(groups[1]?.label, '新建图像文档')

  assert.equal(resolveImageShortcut({ key: 'T', metaKey: false, ctrlKey: false, shiftKey: true, altKey: false }, { hasActiveModalMode: false }), 'tool:transform')
  assert.equal(resolveImageShortcut({ key: 'W', metaKey: false, ctrlKey: false, shiftKey: true, altKey: false }, { hasActiveModalMode: false }), 'doc:close')
  assert.equal(resolveImageShortcut({ key: 'z', metaKey: true, ctrlKey: false, shiftKey: false, altKey: false }, { hasActiveModalMode: false }), 'edit:undo')
  assert.equal(resolveImageShortcut({ key: 'Enter', metaKey: false, ctrlKey: false, shiftKey: false, altKey: false }, { hasActiveModalMode: true }), 'mode:commit')
})

test('B1: restoreWhole sends strict OpenAPI { expected_revision, operations: [{ op: "restore", revision }] } with zero unknown fields', async () => {
  const idA = generateLayerID()
  const doc1 = makeDoc('3', [makeLayer(idA, 0, { name: '最新' })])
  const docRestored = makeDoc('4', [makeLayer(idA, 0, { name: '历史版本' })])
  let readCount = 0
  const sentPayloads: Record<string, unknown>[] = []

  const transport: ImageSessionTransport = {
    async readDocument() {
      readCount++
      return readCount === 1 ? doc1 : docRestored
    },
    async readRevisions(): Promise<RevisionPage> { return { items: [], next_cursor: null } },
    async readRevision(): Promise<RevisionView> { throw new Error('unused') },
    async batchGetManifests(ids) { return Object.fromEntries(ids.map((id) => [id, sampleManifest(id)])) },
    async command(_id, _opID, _at, payload): Promise<CommandReceipt> {
      sentPayloads.push(payload as Record<string, unknown>)
      return { revision: '4', changed_units: ['*'], annotated_units: [], removed_units: [], reset_required: false }
    },
  }

  const { clock } = makeClock()
  const session = new ImageSession({ documentID: doc1.id, accountID: 'acc_1', transport, clock })
  await session.start()
  await session.restoreWhole('1')

  assert.equal(sentPayloads.length, 1)
  assert.deepEqual(Object.keys(sentPayloads[0]!).sort(), ['expected_revision', 'operations'])
  assert.equal(sentPayloads[0]!.expected_revision, '3')
  assert.deepEqual(sentPayloads[0]!.operations, [{ op: 'restore', revision: '1' }])
  assert.equal(session.snapshot().base?.revision, '4')
  assert.equal(session.snapshot().base?.image.layers[0]?.name, '历史版本')
  session.dispose()
})

test('B3: own-undo 409 before SSE skips without overwriting Tab B rename, and double-failure never hangs or stalls outbox', async () => {
  const idA = generateLayerID()
  let serverDoc = makeDoc('1', [makeLayer(idA, 0, { name: '原始名' })])
  let mode: 'ok' | 'undo_conflict' | 'double_fail_read' | 'double_fail_replay' = 'ok'
  const sentPayloads: Record<string, unknown>[] = []

  const transport: ImageSessionTransport = {
    async readDocument() {
      if (mode === 'double_fail_read') {
        throw new ApiError(503, 'service_unavailable', '刷新失败')
      }
      return serverDoc
    },
    async readRevisions(): Promise<RevisionPage> {
      return {
        items: [
          {
            revision: '3',
            title: serverDoc.title,
            actor_kind: 'photographer',
            run_id: null,
            restored_from: null,
            changed_units: [`layer:${idA}`],
            annotated_units: [],
            removed_units: [],
            created_at: '2026-12-08T10:02:00Z',
          },
        ],
        next_cursor: null,
      }
    },
    async readRevision(): Promise<RevisionView> { throw new Error('unused') },
    async batchGetManifests(ids) { return Object.fromEntries(ids.map((id) => [id, sampleManifest(id)])) },
    async command(_id, _opID, _at, payload): Promise<CommandReceipt> {
      sentPayloads.push(payload as Record<string, unknown>)
      if (mode === 'undo_conflict') {
        throw new ApiError(409, 'creative_document_conflict', 'version mismatch')
      }
      if (mode === 'double_fail_read') {
        throw new ApiError(409, 'creative_document_conflict', 'conflict before 503 read')
      }
      if (mode === 'double_fail_replay') {
        if (sentPayloads.length === 3) {
          throw new ApiError(409, 'creative_document_conflict', 'conflict before 503 replay')
        }
        throw new ApiError(503, 'service_unavailable', 'replay failed')
      }
      const ops = payload.operations as unknown as ImageOperation[]
      const nextRev = String(Number(serverDoc.revision) + 1)
      const nextState = applyImageOp(serverDoc.image, ops[0]!)
      serverDoc = makeDoc(nextRev, nextState.layers)
      return {
        revision: nextRev,
        changed_units: [`layer:${idA}`],
        annotated_units: [],
        removed_units: [],
        reset_required: false,
      }
    },
  }

  const { clock } = makeClock()
  const session = new ImageSession({ documentID: serverDoc.id, accountID: 'acc_1', transport, clock })
  await session.start()

  // Tab A renames layer -> rev 2
  await session.commitOps({
    label: '重命名图层',
    ops: [{ op: 'update_layers', layers: [{ id: idA, name: 'Tab A 命名' }] }],
  })
  assert.equal(session.snapshot().base?.revision, '2')

  // Tab B advances layer to rev 3 on server BEFORE SSE reaches Tab A!
  serverDoc = makeDoc('3', [makeLayer(idA, 0, { name: 'Tab B 新命名' })])
  mode = 'undo_conflict'

  // Tab A presses Cmd+Z -> gets 409 -> MUST skip without replaying, keep Tab B's name, and notify!
  const beforeCalls = sentPayloads.length
  const undoRes = await session.undo()
  assert.equal(undoRes.applied, false)
  assert.equal(undoRes.skipped, true)
  assert.match(undoRes.notice ?? '', /已跳过.*避免覆盖新改动/)
  // Exactly ONE command attempt (the rejected undo), ZERO replay command!
  assert.equal(sentPayloads.length, beforeCalls + 1)
  assert.equal(session.snapshot().base?.image.layers[0]?.name, 'Tab B 新命名')
  assert.equal(session.snapshot().status.kind, 'idle')

  // Double-failure case A: 409 + readDocument 503 -> must settle error, exit saving, keep outbox usable!
  mode = 'double_fail_read'
  await assert.rejects(
    session.commitOps({
      label: '触发双重失败（刷新）',
      ops: [{ op: 'update_layers', layers: [{ id: idA, opacity: 0.5 }] }],
    }),
    /刷新失败/,
  )
  assert.equal(session.snapshot().status.kind, 'error')
  assert.equal(session.snapshot().pendingCount, 0)

  // Double-failure case B: 409 + replay command 503 -> must settle error, exit saving!
  mode = 'double_fail_replay'
  const replayStartLen = sentPayloads.length
  sentPayloads.length = 2 // reset count so 3rd call throws 409, 4th throws 503
  await assert.rejects(
    session.commitOps({
      label: '触发双重失败（重放）',
      ops: [{ op: 'update_layers', layers: [{ id: idA, opacity: 0.4 }] }],
    }),
    /replay failed/,
  )
  assert.equal(session.snapshot().status.kind, 'error')
  assert.equal(session.snapshot().pendingCount, 0)
  assert.ok(replayStartLen >= 2)

  // Subsequent normal command succeeds cleanly (outbox NOT jammed!).
  mode = 'ok'
  const okReceipt = await session.commitOps({
    label: '恢复后继续保存',
    ops: [{ op: 'update_layers', layers: [{ id: idA, opacity: 0.8 }] }],
  })
  assert.equal(okReceipt?.revision, '4')
  assert.equal(session.snapshot().status.kind, 'idle')
  session.dispose()
})

test('B4: tabSessionID persists per tab in sessionStorage, start() auto-recovers same-tab OPFS dirty ops, isolates second tab, and cleans only on ACK', async () => {
  const idA = generateLayerID()
  const doc = makeDoc('1', [makeLayer(idA, 0, { name: '人像层' })])
  const opfs = createMemoryOpfsBackend()
  const makeStorage = () => {
    const map = new Map<string, string>()
    return {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => { map.set(k, v) },
    }
  }
  const tabAStorage = makeStorage()
  const tabBStorage = makeStorage()
  const tabA1 = resolveTabSessionID(tabAStorage)
  const tabA2 = resolveTabSessionID(tabAStorage)
  const tabB1 = resolveTabSessionID(tabBStorage)
  assert.equal(tabA1, tabA2, 'Same tab storage must reuse tabSessionID across reload')
  assert.notEqual(tabA1, tabB1, 'Distinct tabs must get isolated tabSessionIDs')

  let failCommands = true
  const transport: ImageSessionTransport = {
    async readDocument() { return doc },
    async readRevisions(): Promise<RevisionPage> { return { items: [], next_cursor: null } },
    async readRevision(): Promise<RevisionView> { throw new Error('unused') },
    async batchGetManifests(ids) { return Object.fromEntries(ids.map((id) => [id, sampleManifest(id)])) },
    async command(): Promise<CommandReceipt> {
      if (failCommands) throw new ApiError(503, 'network_down', '离线')
      return {
        revision: '2',
        changed_units: [`layer:${idA}:pixels`],
        annotated_units: [],
        removed_units: [],
        reset_required: false,
      }
    },
  }

  const { clock } = makeClock()
  const sessionA1 = new ImageSession({
    documentID: doc.id,
    accountID: 'acc_1',
    tabStorage: tabAStorage,
    transport,
    clock,
    opfs,
  })
  await sessionA1.start()
  const opID = 'op_dirty_reload_1'
  await sessionA1.writeOpfsDirtyTiles(
    opID,
    [{ tileKey: '0,0', wire: new Uint8Array([9, 8, 7]) }],
    {
      layerID: idA,
      layerName: '人像层',
      label: '自由变换',
      bounds: { x: 0, y: 0, width: 64, height: 64 },
      offsetX: 0,
      offsetY: 0,
      format: 'rgba8',
      tileEdge: 512,
    },
  )
  // Failed command must NOT delete OPFS entry!
  await assert.rejects(
    sessionA1.commitOps({
      label: '自由变换',
      ops: [{ op: 'set_layer_pixels', id: idA, manifest_root_id: `m2_${'c'.repeat(64)}`, pixel_bounds: { x: 0, y: 0, width: 64, height: 64 } }],
      operationID: opID,
      opfsOperationID: opID,
    }),
    /离线/,
  )
  assert.equal((await opfs.listDirty('acc_1', doc.id, tabA1)).length, 1)
  sessionA1.dispose()

  // Tab B opens same document -> MUST NOT see Tab A's uncommitted OPFS entry!
  const sessionB = new ImageSession({
    documentID: doc.id,
    accountID: 'acc_1',
    tabStorage: tabBStorage,
    transport,
    clock,
    opfs,
  })
  await sessionB.start()
  assert.equal(sessionB.snapshot().recoveredOpfsOps.length, 0)
  sessionB.dispose()

  // Same Tab A reloads -> start() AUTOMATICALLY recovers opID with metadata + tiles!
  const sessionA2 = new ImageSession({
    documentID: doc.id,
    accountID: 'acc_1',
    tabStorage: tabAStorage,
    transport,
    clock,
    opfs,
  })
  await sessionA2.start()
  const recovered = sessionA2.snapshot().recoveredOpfsOps
  assert.equal(recovered.length, 1)
  assert.equal(recovered[0]?.operationID, opID)
  assert.equal(recovered[0]?.meta?.layerID, idA)
  assert.equal(recovered[0]?.tiles.length, 1)

  // Once server ACK succeeds, OPFS entry is deleted and recoveredOpfsOps clears!
  failCommands = false
  await sessionA2.commitOps({
    label: '恢复：自由变换',
    ops: [{ op: 'set_layer_pixels', id: idA, manifest_root_id: `m2_${'c'.repeat(64)}`, pixel_bounds: { x: 0, y: 0, width: 64, height: 64 } }],
    operationID: opID,
    opfsOperationID: opID,
  })
  assert.equal((await opfs.listDirty('acc_1', doc.id, tabA1)).length, 0)
  assert.equal(sessionA2.snapshot().recoveredOpfsOps.length, 0)
  sessionA2.dispose()
})

test('B6: atomic resize_canvas(shift_x, shift_y) shifts locked_position & locked_all pixel layers, computes exact expected units, and inverts cleanly', () => {
  const baseID = generateLayerID()
  const lockedID = generateLayerID()
  const grpID = generateLayerID()
  const state = makeDoc('2', [
    makeLayer(baseID, 0, { name: '底图', locked_position: true, offset_x: 10, offset_y: 20 }),
    makeLayer(lockedID, 1, { name: '全锁层', locked_all: true, offset_x: 50, offset_y: 60 }),
    { ...makeLayer(grpID, 2, { name: '组', kind: 'group', offset_x: 0, offset_y: 0 }), manifest_root_id: undefined },
  ]).image

  const cropOp: ImageOperation = {
    op: 'resize_canvas',
    canvas: { width: 800, height: 600, ppi: 72, color_space: 'srgb8' },
    shift_x: -10,
    shift_y: -20,
  }
  const touched = touchedUnitsForOps(state, [cropOp])
  assert.deepEqual(touched, ['canvas', `layer:${baseID}`, `layer:${lockedID}`].sort())

  const afterCrop = applyImageOp(state, cropOp)
  assert.equal(afterCrop.canvas.width, 800)
  assert.equal(afterCrop.canvas.height, 600)
  assert.equal(afterCrop.layers[0]?.offset_x, 0)
  assert.equal(afterCrop.layers[0]?.offset_y, 0)
  assert.equal(afterCrop.layers[0]?.locked_position, true)
  assert.equal(afterCrop.layers[1]?.offset_x, 40)
  assert.equal(afterCrop.layers[1]?.offset_y, 40)
  assert.equal(afterCrop.layers[1]?.locked_all, true)

  // Destructive crop batch: resize_canvas + set_layer_pixels on base has ZERO duplicate units!
  const destructiveOps: ImageOperation[] = [
    cropOp,
    { op: 'set_layer_pixels', id: baseID, manifest_root_id: '', pixel_bounds: { x: 0, y: 0, width: 0, height: 0 } },
  ]
  const destructiveTouched = touchedUnitsForOps(state, destructiveOps)
  assert.deepEqual(
    destructiveTouched,
    ['canvas', `layer:${baseID}`, `layer:${baseID}:pixels`, `layer:${lockedID}`].sort(),
  )

  // Inverse op reverses shift_x / shift_y back to original offsets!
  const inv = buildInverseOps(state, [cropOp])
  assert.ok(inv !== null)
  const reverted = applyImageOp(afterCrop, inv.inverseOps[0]!)
  assert.equal(reverted.canvas.width, 1024)
  assert.equal(reverted.layers[0]?.offset_x, 10)
  assert.equal(reverted.layers[0]?.offset_y, 20)
  assert.equal(reverted.layers[1]?.offset_x, 50)
  assert.equal(reverted.layers[1]?.offset_y, 60)
})
