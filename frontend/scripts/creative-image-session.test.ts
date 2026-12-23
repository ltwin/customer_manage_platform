import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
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
  pictureRevision,
  buildSolidFillTileGrid,
  evaluateWritebackTrust,
  touchedUnitsForOps,
  type ImageOperation,
} from '../src/creative-image/state/apply.ts'
import { groupImageRevisions } from '../src/creative-image/state/history.ts'
import { resolveImageShortcut } from '../src/creative-image/state/keymap.ts'
import {
  buildRecoveredOpfsCommitArgs,
  ImageSession,
  isCompleteOpfsOperation,
  resolveTabSessionID,
  type ImageSessionTransport,
  type SessionClock,
  type TabLockManagerLike,
  type TabWindowScope,
} from '../src/creative-image/state/session.ts'
import { reviewHistoryEntry } from '../src/creative-image/state/reviewHistory.ts'
import { buildInverseOps, OwnUndoStack } from '../src/creative-image/state/undo.ts'
import { createMemoryOpfsBackend } from '../src/creative-image/workers/opfs.ts'

function makeClock(): { clock: SessionClock; advance(ms: number): void; flushTimers(): void } {
  let now = 1_700_000_000_000
  let nextID = 1
  const timers = new Map<number, { fn: () => void; due: number }>()
  return {
    clock: {
      now: () => now,
      setTimeout: (fn, ms) => {
        const id = nextID++
        timers.set(id, { fn, due: now + ms })
        return id
      },
      clearTimeout: (handle) => {
        timers.delete(handle as number)
      },
      online: () => true,
    },
    advance(ms: number) {
      const end = now + ms
      for (;;) {
        const next = [...timers].sort((a, b) => a[1].due - b[1].due)[0]
        if (!next || next[1].due > end) break
        timers.delete(next[0])
        now = next[1].due
        next[1].fn()
      }
      now = end
    },
    flushTimers: () => {
      for (const [id, { fn }] of [...timers]) {
        if (timers.delete(id)) fn()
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

test('工程素材首次收录、清空、缺失增量和整版恢复均收敛，保留画面缓存', async () => {
  const layer = makeLayer(generateLayerID(),0)
  const initial = makeDoc('2',[layer])
  const key = 'cg:materials'
  const id = crypto.randomUUID()
  const v1 = { [id]: { name:'原版', description:'保留三环', content_revision_id:'ccrv_a' } }
  const docs = (revision: string, materials: typeof v1): ImageDocument => ({
    ...initial, revision, image_materials_enabled:true,
    unit_revs:{...initial.unit_revs,[key]:revision},
    image:{...structuredClone(initial.image),composition:{version:1,materials}},
  })
  let head = initial, missing = false, full = 0, tiles = 0, partial = 0
  const item = (): RevisionItem => ({
    title:head.title, revision:head.revision, actor_kind:'photographer', run_id:null,
    restored_from:head.revision==='6'?'2':null, changed_units:head.revision==='6'?['*']:[key],
    annotated_units:[], removed_units:[], created_at:head.updated_at,
  })
  const transport: ImageSessionTransport = {
    async readDocument(){ full++;return head },
    async batchGetManifests(ids){ tiles++;return Object.fromEntries(ids.map(id=>[id,sampleManifest(id)])) },
    async readRevisions(){ return {items:[item()],next_cursor:null} },
    async readRevision(_id,rev,units) {
      assert.equal(rev,head.revision)
      assert.deepEqual(units,[key])
      partial++
      return { ...item(),unit_revs:head.unit_revs,view:{image_units:missing?{}:{[key]:head.image.composition!.materials}} }
    },
    async command(){ throw new Error('同步不应写回') },
  }
  const { clock } = makeClock()
  const session = new ImageSession({documentID:head.id,accountID:'acc_1',transport,clock})
  await session.start()
  const before = session.snapshot()
  head = docs('3',v1)
  assert.equal(await session.syncFromServer(),'full')
  assert.deepEqual(session.snapshot().base?.image,head.image)
  assert.equal(pictureRevision(head),'2')
  const materialRevision=item()
  head = docs('4',{})
  assert.equal(await session.syncFromServer(),'incremental')
  assert.deepEqual(session.snapshot().base?.image.composition?.materials,{})
  head = docs('5',v1)
  missing=true
  assert.equal(await session.syncFromServer(),'full')
  assert.deepEqual(session.snapshot().base?.image,head.image)
  assert.strictEqual(session.snapshot().projected?.layers,before.projected?.layers)
  assert.equal(session.snapshot().revisionEpoch,before.revisionEpoch)
  assert.deepEqual([full,partial,tiles],[3,2,1])
  head=makeDoc('6',[layer])
  assert.equal(await session.syncFromServer(),'full')
  assert.equal(session.snapshot().base?.image.composition,undefined)
  assert.equal(pictureRevision(head),'6')
  assert.notEqual(session.snapshot().revisionEpoch,before.revisionEpoch)
  const groups=groupImageRevisions([materialRevision,{...materialRevision,revision:'2',changed_units:['layer:'+layer.id]}])
  assert.equal(groups.length,2)
  assert.match(groups[0]!.label,/工程素材/)
  session.dispose()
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
  assert.equal(session.snapshot().base?.image.layers.length, 1)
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

test('Own-undo stops on units advanced by another tab/actor and swaps pixel manifest root with zero reupload', async () => {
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

  const cursor = session.historyCursor()
  for (let i = 0; i < 2; i++) {
    const blocked = await session.undo()
    assert.equal(blocked.applied, false)
    assert.match(blocked.notice ?? '', /不透明度/)
    assert.equal(session.historyCursor(), cursor)
    assert.equal(sentOps.length, 2)
    assert.equal(session.snapshot().canRedo, false)
    if (!i) session.clearNotice()
  }
  const conflict = session.snapshot().blockedHistory!
  assert.equal(conflict.sourceRevision, '3')
  assert.equal(session.keepHistoryStep('undo', 'wrong'), false)
  assert.equal(session.keepHistoryStep('undo', conflict.id), true)
  assert.equal(session.keepHistoryStep('undo', conflict.id), false)
  assert.equal(session.snapshot().keptHistory[0]?.label, '修改不透明度')
  assert.equal((await session.undo()).applied, true)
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
  assert.equal(layers[1]?.visible, false)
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

  // Retain a reachable selection before the rejected document step.
  const originalSelection = { width: 2, height: 2, max: 255, background: 255, tiles: new Map(), outline: '' }
  session.recordSelection(null, originalSelection)
  // Tab A renames layer -> rev 2
  await session.commitOps({
    label: '重命名图层',
    ops: [{ op: 'update_layers', layers: [{ id: idA, name: 'Tab A 命名' }] }],
  })
  assert.equal(session.snapshot().base?.revision, '2')

  // A selection anchored to a rejected edit must stay at that step.
  session.recordSelection(originalSelection, null)
  // Tab B advances layer to rev 3 on server BEFORE SSE reaches Tab A!
  serverDoc = makeDoc('3', [makeLayer(idA, 0, { name: 'Tab B 新命名' })])
  mode = 'undo_conflict'

  // 409 keeps the local cursor and the remote name, without replaying.
  const beforeCalls = sentPayloads.length
  const undoRes = await session.undo()
  assert.equal(undoRes.applied, false)
  assert.equal(undoRes.skipped, true)
  assert.match(undoRes.notice ?? '', /未能撤销/)
  assert.equal(session.snapshot().canUndo, true)
  assert.equal(session.snapshot().canRedo, false)
  assert.equal(session.canStepSelection(false), true)
  assert.equal(session.stepSelection(false), originalSelection)
  assert.equal(session.stepSelection(true), null)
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

test('R2-1: OPFS writes tiles strictly before metadata, rejects half-written ops, freezes expected+commandID, and creates conflict layer on pixel 409', async () => {
  const idA = generateLayerID()
  const rootV1 = `m2_${'1'.repeat(64)}`
  const rootOtherV2 = `m2_${'2'.repeat(64)}`
  const rootLocal = `m2_${'3'.repeat(64)}`
  const docV1 = makeDoc('1', [makeLayer(idA, 0, { name: '人像层', manifest_root_id: rootV1 })])
  const docV2 = makeDoc('2', [makeLayer(idA, 0, { name: '人像层', manifest_root_id: rootOtherV2 })])

  // 1) Verify writeOpfsDirtyTiles flushes ALL tiles strictly BEFORE calling putOpMeta.
  const baseOpfs = createMemoryOpfsBackend()
  const writeOrder: string[] = []
  const orderedOpfs = {
    async putDirty(key: Parameters<typeof baseOpfs.putDirty>[0], wire: Uint8Array) {
      await new Promise((r) => setTimeout(r, key.tileKey === '0,0' ? 15 : 5))
      writeOrder.push(`tile:${key.tileKey}`)
      await baseOpfs.putDirty(key, wire)
    },
    async putOpMeta(
      acc: string,
      doc: string,
      tab: string,
      op: string,
      meta: Parameters<NonNullable<typeof baseOpfs.putOpMeta>>[4],
    ) {
      writeOrder.push('meta')
      await baseOpfs.putOpMeta!(acc, doc, tab, op, meta)
    },
    deleteOperation: baseOpfs.deleteOperation.bind(baseOpfs),
    listDirty: baseOpfs.listDirty.bind(baseOpfs),
  }

  let serverDoc = docV1
  const seenCommands: { opID: string; expected: Record<string, string | null> | undefined; ops: ImageOperation[] }[] = []
  let failAddLayers = false

  const transport: ImageSessionTransport = {
    async readDocument() {
      return serverDoc
    },
    async readRevisions(): Promise<RevisionPage> {
      return { items: [], next_cursor: null }
    },
    async readRevision(): Promise<RevisionView> {
      throw new Error('unused')
    },
    async batchGetManifests(ids) {
      return Object.fromEntries(ids.map((id) => [id, sampleManifest(id)]))
    },
    async command(_id, opID, _createdAt, payload): Promise<CommandReceipt> {
      seenCommands.push({ opID, expected: payload.expected, ops: payload.operations as ImageOperation[] })
      const firstOp = (payload.operations as ImageOperation[])[0]!
      if (firstOp.op === 'set_layer_pixels') {
        const key = `layer:${firstOp.id}:pixels`
        if (payload.expected?.[key] !== serverDoc.unit_revs[key]) {
          throw new ApiError(409, 'creative_document_conflict', 'pixel conflict')
        }
      }
      if (firstOp.op === 'add_layers') {
        if (failAddLayers) throw new ApiError(503, 'network_down', '临时离线')
        const nextRev = String(Number(serverDoc.revision) + 1)
        const added = firstOp.layers[0]!
        serverDoc = makeDoc(
          nextRev,
          [...serverDoc.image.layers, added],
          { ...serverDoc.unit_revs, layers: nextRev, [`layer:${added.id}`]: nextRev, [`layer:${added.id}:pixels`]: nextRev },
        )
        return {
          revision: nextRev,
          changed_units: ['layers', `layer:${added.id}`, `layer:${added.id}:pixels`],
          annotated_units: [],
          removed_units: [],
          reset_required: false,
        }
      }
      throw new Error('unexpected op')
    },
  }

  const { clock } = makeClock()
  const session1 = new ImageSession({
    documentID: docV1.id,
    accountID: 'acc_1',
    tabSessionID: 'tab_r21',
    transport,
    clock,
    opfs: orderedOpfs,
  })
  await session1.start()

  const frozenCmdID = 'cmd_r21_frozen_uuid'
  const frozenCreatedAt = '2026-12-09T04:00:00.123Z'
  await session1.writeOpfsDirtyTiles(
    frozenCmdID,
    [
      { tileKey: '0,0', wire: new Uint8Array([1, 2, 3]) },
      { tileKey: '1,0', wire: new Uint8Array([4, 5, 6]) },
    ],
    {
      layerID: idA,
      layerName: '人像层',
      label: '自由变换',
      bounds: { x: 0, y: 0, width: 1024, height: 512 },
      offsetX: 0,
      offsetY: 0,
      format: 'rgba8',
      tileEdge: 512,
      commandID: frozenCmdID,
      clientCreatedAt: frozenCreatedAt,
      expected: { [`layer:${idA}:pixels`]: '1' },
      expectedTileKeys: ['0,0', '1,0'],
      complete: true,
    },
  )
  assert.equal(writeOrder.at(-1), 'meta', 'meta.json MUST be written strictly AFTER all dirty tiles finish flushing')
  assert.equal(writeOrder.length, 3)

  // 2) Inject an interrupted partial op (2 expected tiles, only 1 tile written + meta) into OPFS.
  await baseOpfs.putDirty(
    { accountID: 'acc_1', documentID: docV1.id, tabSessionID: 'tab_r21', operationID: 'op_partial', tileKey: '0,0' },
    new Uint8Array([9, 9]),
  )
  await baseOpfs.putOpMeta!('acc_1', docV1.id, 'tab_r21', 'op_partial', {
    layerID: idA,
    layerName: '人像层',
    label: '半份中断操作',
    bounds: { x: 0, y: 0, width: 1024, height: 512 },
    offsetX: 0,
    offsetY: 0,
    format: 'rgba8',
    tileEdge: 512,
    commandID: 'op_partial',
    clientCreatedAt: frozenCreatedAt,
    expected: { [`layer:${idA}:pixels`]: '1' },
    expectedTileKeys: ['0,0', '1,0'],
    complete: true,
  })
  session1.dispose()

  // 3) Another tab has already advanced layer pixels to v2 (rootOtherV2)!
  serverDoc = docV2
  const session2 = new ImageSession({
    documentID: docV1.id,
    accountID: 'acc_1',
    tabSessionID: 'tab_r21',
    transport,
    clock,
    opfs: baseOpfs,
  })
  await session2.start()

  // Partial op MUST be filtered out; ONLY the complete frozenCmdID is eligible!
  const recovered = session2.snapshot().recoveredOpfsOps
  assert.equal(recovered.length, 1)
  assert.equal(recovered[0]!.operationID, frozenCmdID)
  assert.equal(isCompleteOpfsOperation(recovered[0]!), true)

  // 4) If conflict-layer fallback fails transiently, OPFS MUST NOT be deleted!
  failAddLayers = true
  await assert.rejects(
    session2.commitOps(buildRecoveredOpfsCommitArgs(recovered[0]!, rootLocal)),
    /临时离线/,
  )
  assert.equal(
    (await baseOpfs.listDirty('acc_1', docV1.id, 'tab_r21')).filter((e) => e.operationID === frozenCmdID).length,
    2,
    'OPFS dirty tiles must stay intact until server confirms fallback commit',
  )

  // 5) Retry recovery: sends frozen commandID & frozen expected rev "1" -> 409 -> preserves original layer (rootOtherV2)
  // and lands recovered local pixels as a 2nd layer "未合并的改动" (rootLocal), then deletes OPFS entry on ACK!
  failAddLayers = false
  seenCommands.length = 0
  const receipt = await session2.commitOps(buildRecoveredOpfsCommitArgs(recovered[0]!, rootLocal))
  assert.equal(receipt?.revision, '3')
  assert.equal(seenCommands[0]!.opID, frozenCmdID, 'Recovery must reuse frozen commandID')
  assert.deepEqual(
    seenCommands[0]!.expected,
    { [`layer:${idA}:pixels`]: '1' },
    'Recovery must preserve original frozen expected revision (never latest v2)',
  )
  const finalLayers = session2.snapshot().base!.image.layers
  assert.equal(finalLayers.length, 2, 'Original layer + conflict layer must both exist')
  assert.equal(finalLayers[0]!.manifest_root_id, rootOtherV2, 'Other tab pixels on original layer MUST NOT be overwritten')
  assert.equal(finalLayers[1]!.name, '未合并的改动')
  assert.equal(finalLayers[1]!.manifest_root_id, rootLocal)
  assert.equal(
    (await baseOpfs.listDirty('acc_1', docV1.id, 'tab_r21')).filter((e) => e.operationID === frozenCmdID).length,
    0,
    'OPFS entry must be deleted once fallback commit ACKs',
  )
  session2.dispose()
})

test('R2-1 (lost ACK & Go executor hash): freezes client_created_at for idempotent replay (v2, 1 layer) and never turns idempotency_conflict into conflict layer', async () => {
  // Mirrors Go backend/internal/platform/creativeops/executor.go:215-234 normalizeCommand exactly:
  // canonical JSON (sorted map keys) of { type, client_created_at (UTC RFC3339Nano), payload } -> SHA-256 hex.
  const canonicalizeGoValue = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(canonicalizeGoValue)
    if (v && typeof v === 'object') {
      const sorted: Record<string, unknown> = {}
      for (const k of Object.keys(v as Record<string, unknown>).sort()) {
        const val = (v as Record<string, unknown>)[k]
        if (val !== undefined) sorted[k] = canonicalizeGoValue(val)
      }
      return sorted
    }
    return v
  }
  const formatRfc3339NanoUtc = (iso: string): string => {
    const d = new Date(iso)
    assert.ok(Number.isFinite(d.getTime()), `invalid client_created_at: ${iso}`)
    return d.toISOString().replace(/\.000Z$/, 'Z').replace(/(\.\d*?[1-9])0+Z$/, '$1Z')
  }
  const goCreativeOpsHash = (typeKey: string, createdAt: string, payload: Record<string, unknown>): string => {
    const normalized = JSON.stringify({
      type: typeKey,
      client_created_at: formatRfc3339NanoUtc(createdAt),
      payload: canonicalizeGoValue(payload),
    })
    return createHash('sha256').update(normalized).digest('hex')
  }

  const idA = generateLayerID()
  const rootV1 = `m2_${'a'.repeat(64)}`
  const rootEdited = `m2_${'b'.repeat(64)}`
  let serverDoc = makeDoc('1', [makeLayer(idA, 0, { name: '人像层', manifest_root_id: rootV1 })])
  const receiptsByOpID = new Map<string, { requestHash: string; receipt: CommandReceipt }>()
  let dropNextAckAfterCommit = true
  let addLayersCalls = 0
  const seenCreatedAt: string[] = []

  const transport: ImageSessionTransport = {
    async readDocument() {
      return serverDoc
    },
    async readRevisions(): Promise<RevisionPage> {
      return { items: [], next_cursor: null }
    },
    async readRevision(): Promise<RevisionView> {
      throw new Error('unused')
    },
    async batchGetManifests(ids) {
      return Object.fromEntries(ids.map((id) => [id, sampleManifest(id)]))
    },
    async command(docID, opID, createdAt, payload): Promise<CommandReceipt> {
      seenCreatedAt.push(createdAt)
      // Go creative_documents.go:48 puts document_id into payload before creativeops hashing.
      const wirePayload = { ...payload, document_id: docID } as unknown as Record<string, unknown>
      const reqHash = goCreativeOpsHash('creative_document_command', createdAt, wirePayload)
      const existing = receiptsByOpID.get(opID)
      if (existing) {
        if (existing.requestHash !== reqHash) {
          throw new ApiError(409, 'idempotency_conflict', '操作标识已用于另一请求')
        }
        return existing.receipt
      }
      const firstOp = (payload.operations as ImageOperation[])[0]!
      if (firstOp.op === 'add_layers') {
        addLayersCalls += 1
        throw new Error('add_layers must NEVER be invoked on lost-ACK idempotent replay or idempotency_conflict')
      }
      if (firstOp.op === 'set_layer_pixels') {
        const key = `layer:${firstOp.id}:pixels`
        if (payload.expected?.[key] !== serverDoc.unit_revs[key]) {
          throw new ApiError(409, 'creative_document_conflict', 'pixel conflict')
        }
        const nextRev = String(Number(serverDoc.revision) + 1)
        serverDoc = makeDoc(
          nextRev,
          serverDoc.image.layers.map((l) =>
            l.id === firstOp.id
              ? { ...l, manifest_root_id: firstOp.manifest_root_id, pixel_bounds: { ...firstOp.pixel_bounds } }
              : l,
          ),
          { ...serverDoc.unit_revs, [key]: nextRev },
        )
        const receipt: CommandReceipt = {
          revision: nextRev,
          changed_units: [key],
          annotated_units: [],
          removed_units: [],
          reset_required: false,
        }
        receiptsByOpID.set(opID, { requestHash: reqHash, receipt })
        if (dropNextAckAfterCommit) {
          dropNextAckAfterCommit = false
          throw new TypeError('Failed to fetch (ACK dropped after server commit)')
        }
        return receipt
      }
      throw new Error(`unexpected op: ${firstOp.op}`)
    },
  }

  const opfs = createMemoryOpfsBackend()
  let fakeNowMs = Date.parse('2026-12-09T04:00:00.120Z')
  const clock: SessionClock = {
    now: () => fakeNowMs,
    setTimeout: () => 1,
    clearTimeout: () => {},
    online: () => true,
  }
  const session1 = new ImageSession({
    documentID: serverDoc.id,
    accountID: 'acc_1',
    tabSessionID: 'tab_lost_ack',
    transport,
    clock,
    opfs,
  })
  await session1.start()

  const frozenCmdID = 'cmd_lost_ack_001'
  const frozenCreatedAt = new Date(clock.now()).toISOString()
  const frozenExpected = { [`layer:${idA}:pixels`]: '1' }
  await session1.writeOpfsDirtyTiles(
    frozenCmdID,
    [{ tileKey: '0,0', wire: new Uint8Array([7, 8, 9]) }],
    {
      layerID: idA,
      layerName: '人像层',
      label: '自由变换',
      bounds: { x: 0, y: 0, width: 512, height: 512 },
      offsetX: 0,
      offsetY: 0,
      format: 'rgba8',
      tileEdge: 512,
      commandID: frozenCmdID,
      clientCreatedAt: frozenCreatedAt,
      expected: frozenExpected,
      expectedTileKeys: ['0,0'],
      complete: true,
    },
  )

  // First submit succeeds on server (v1 -> v2) and stores receipt, but ACK drops in transit!
  await assert.rejects(
    session1.commitOps({
      label: '自由变换',
      ops: [{ op: 'set_layer_pixels', id: idA, manifest_root_id: rootEdited, pixel_bounds: { x: 0, y: 0, width: 512, height: 512 } }],
      operationID: frozenCmdID,
      clientCreatedAt: frozenCreatedAt,
      opfsOperationID: frozenCmdID,
      explicitExpected: frozenExpected,
      pixelFallback: {
        sourceLayerName: '人像层',
        manifestRootID: rootEdited,
        bounds: { x: 0, y: 0, width: 512, height: 512 },
        offsetX: 0,
        offsetY: 0,
      },
    }),
    /ACK dropped/,
  )
  assert.equal(serverDoc.revision, '2', 'Server committed v2 before ACK dropped')
  assert.equal((await opfs.listDirty('acc_1', serverDoc.id, 'tab_lost_ack')).length, 1, 'OPFS remains intact when ACK dropped')
  session1.dispose()

  // Advance clock by 60 seconds and reload the tab!
  fakeNowMs += 60_000
  const session2 = new ImageSession({
    documentID: serverDoc.id,
    accountID: 'acc_1',
    tabSessionID: 'tab_lost_ack',
    transport,
    clock,
    opfs,
  })
  await session2.start()
  const recovered = session2.snapshot().recoveredOpfsOps
  assert.equal(recovered.length, 1)
  assert.equal(recovered[0]!.meta?.clientCreatedAt, frozenCreatedAt)

  // Replay using buildRecoveredOpfsCommitArgs -> MUST send exact frozen client_created_at -> exact Go hash match -> returns original v2 receipt!
  const replayReceipt = await session2.commitOps(buildRecoveredOpfsCommitArgs(recovered[0]!, rootEdited))
  assert.equal(replayReceipt?.revision, '2', 'Lost-ACK replay must retrieve original v2 receipt')
  assert.equal(seenCreatedAt[0], frozenCreatedAt)
  assert.equal(seenCreatedAt[1], frozenCreatedAt, 'Recovery replay must reuse exact frozen client_created_at')
  assert.equal(serverDoc.revision, '2', 'Server revision must stay at v2 (NOT advance to v3)')
  assert.equal(session2.snapshot().base?.revision, '2')
  assert.equal(session2.snapshot().base?.image.layers.length, 1, 'Must remain 1 layer (NO extra "未合并的改动" layer)')
  assert.equal(session2.snapshot().base?.image.layers[0]?.manifest_root_id, rootEdited)
  assert.equal(session2.snapshot().conflictNotice, null)
  assert.equal(addLayersCalls, 0)
  assert.equal((await opfs.listDirty('acc_1', serverDoc.id, 'tab_lost_ack')).length, 0, 'OPFS cleaned after idempotent ACK')

  // Defensive check: an explicit HTTP 409 idempotency_conflict or creative_operation_expired MUST NOT trigger fallback layer creation!
  await assert.rejects(
    session2.commitOps({
      label: '错误复用ID',
      ops: [{ op: 'set_layer_pixels', id: idA, manifest_root_id: rootEdited, pixel_bounds: { x: 0, y: 0, width: 512, height: 512 } }],
      operationID: frozenCmdID,
      clientCreatedAt: '2026-12-09T05:00:00.999Z', // Deliberately mismatched timestamp -> Go hash mismatch -> HTTP 409 idempotency_conflict!
      explicitExpected: frozenExpected,
      pixelFallback: {
        sourceLayerName: '人像层',
        manifestRootID: rootEdited,
        bounds: { x: 0, y: 0, width: 512, height: 512 },
        offsetX: 0,
        offsetY: 0,
      },
    }),
    (err: unknown) => err instanceof ApiError && err.status === 409 && err.code === 'idempotency_conflict',
  )
  assert.equal(addLayersCalls, 0, 'idempotency_conflict must NEVER trigger fallback add_layers')
  assert.equal(session2.snapshot().base?.image.layers.length, 1)
  assert.equal(session2.snapshot().conflictNotice, null)
  session2.dispose()
})

test('R2-2: same-origin opener window and Duplicate Tab Web Locks isolate OPFS tabSessionID while preserving same-tab reload recovery', async () => {
  const makeStorage = (initial?: Map<string, string>) => {
    const map = new Map<string, string>(initial)
    return {
      map,
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v)
      },
    }
  }

  // 1) Synchronous window.open with opener: child inherits cloned sessionStorage, MUST derive a new tabSessionID!
  const win1: TabWindowScope = {}
  const storage1 = makeStorage()
  const tab1ID = resolveTabSessionID(storage1, win1)
  assert.equal(resolveTabSessionID(storage1, win1), tab1ID, 'Same window realm reuses its own tabSessionID')

  const win2: TabWindowScope = { opener: win1 }
  const storage2 = makeStorage(storage1.map) // Chrome clones opener sessionStorage!
  const tab2ID = resolveTabSessionID(storage2, win2)
  assert.notEqual(tab2ID, tab1ID, 'Same-origin window.open child MUST NOT reuse opener tabSessionID')
  assert.equal(storage2.getItem('creative-image-tab-session-id:v1'), tab2ID)

  // Reloading child window keeps tab2ID (opener has tab1ID !== tab2ID).
  const win2Reloaded: TabWindowScope = { opener: win1 }
  assert.equal(resolveTabSessionID(storage2, win2Reloaded), tab2ID)

  // 2) Duplicate Tab (NO opener, cloned sessionStorage) backed by exclusive Web Locks lease!
  const heldLocks = new Set<string>()
  const sharedLocks: TabLockManagerLike = {
    async request(name, options, callback) {
      if (options.ifAvailable && heldLocks.has(name)) {
        return callback(null)
      }
      heldLocks.add(name)
      try {
        return await callback({ name })
      } finally {
        heldLocks.delete(name)
      }
    },
  }

  const idA = generateLayerID()
  const doc = makeDoc('1', [makeLayer(idA, 0)])
  const opfs = createMemoryOpfsBackend()
  const transport: ImageSessionTransport = {
    async readDocument() {
      return doc
    },
    async readRevisions(): Promise<RevisionPage> {
      return { items: [], next_cursor: null }
    },
    async readRevision(): Promise<RevisionView> {
      throw new Error('unused')
    },
    async batchGetManifests(ids) {
      return Object.fromEntries(ids.map((id) => [id, sampleManifest(id)]))
    },
    async command(): Promise<CommandReceipt> {
      throw new Error('unused')
    },
  }

  const { clock } = makeClock()
  const dupStorageA = makeStorage()
  const sessA = new ImageSession({
    documentID: doc.id,
    accountID: 'acc_1',
    tabStorage: dupStorageA,
    tabLocks: sharedLocks,
    transport,
    clock,
    opfs,
  })
  await sessA.start()
  const tabA = sessA.tabSessionID
  await sessA.writeOpfsDirtyTiles(
    'op_live_a',
    [{ tileKey: '0,0', wire: new Uint8Array([7, 7]) }],
    {
      layerID: idA,
      layerName: '图层 1',
      label: '自由变换',
      bounds: { x: 0, y: 0, width: 64, height: 64 },
      offsetX: 0,
      offsetY: 0,
      format: 'rgba8',
      tileEdge: 512,
      commandID: 'op_live_a',
      expected: { [`layer:${idA}:pixels`]: '1' },
      expectedTileKeys: ['0,0'],
      complete: true,
    },
  )

  // Duplicate tab opens with cloned sessionStorage (no opener!) while sessA is STILL alive!
  const dupStorageB = makeStorage(dupStorageA.map)
  const sessB = new ImageSession({
    documentID: doc.id,
    accountID: 'acc_1',
    tabStorage: dupStorageB,
    tabLocks: sharedLocks,
    transport,
    clock,
    opfs,
  })
  try {
    await sessB.start()
    assert.notEqual(sessB.tabSessionID, tabA, 'Duplicate tab MUST rotate away from live tab Web Lock')
    assert.equal(sessB.snapshot().recoveredOpfsOps.length, 0, 'Duplicate tab MUST NOT claim Tab A OPFS dirty ops')
  } finally {
    sessB.dispose()
  }

  // Tab A unloads (releases its lock) and reloads with dupStorageA -> recovers its exact tabSessionID & OPFS op!
  sessA.dispose()
  await Promise.resolve() // allow async lock release microtask to settle (simulating page unload before reload)
  const sessAReloaded = new ImageSession({
    documentID: doc.id,
    accountID: 'acc_1',
    tabStorage: dupStorageA,
    tabLocks: sharedLocks,
    transport,
    clock,
    opfs,
  })
  try {
    await sessAReloaded.start()
    assert.equal(sessAReloaded.tabSessionID, tabA, 'Reloaded same tab MUST keep its tabSessionID')
    assert.equal(sessAReloaded.snapshot().recoveredOpfsOps.length, 1, 'Reloaded same tab MUST recover its OPFS op')
  } finally {
    sessAReloaded.dispose()
  }
})

test('R2-3: skipped-revision ACK pulls intermediate revisions before advancing cursor, and reset_required triggers authoritative re-read', async () => {
  const idA = generateLayerID()
  const rootV1 = `m2_${'a'.repeat(64)}`
  const rootV2 = `m2_${'b'.repeat(64)}`
  const docV1 = makeDoc('1', [makeLayer(idA, 0, { name: '人像', manifest_root_id: rootV1 })])
  const docV3 = makeDoc(
    '3',
    [makeLayer(idA, 0, { name: '精修人像', manifest_root_id: rootV2 })],
    { [`layer:${idA}:pixels`]: '2', [`layer:${idA}`]: '3', layers: '1' },
  )

  const revisions: RevisionItem[] = [
    {
      revision: '2',
      title: docV1.title,
      actor_kind: 'photographer',
      run_id: null,
      restored_from: null,
      changed_units: [`layer:${idA}:pixels`],
      annotated_units: [],
      removed_units: [],
      created_at: '2026-12-08T10:01:00Z',
    },
    {
      revision: '3',
      title: docV1.title,
      actor_kind: 'photographer',
      run_id: null,
      restored_from: null,
      changed_units: [`layer:${idA}`],
      annotated_units: [],
      removed_units: [],
      created_at: '2026-12-08T10:02:00Z',
    },
  ]

  let fullReads = 0
  let revisionReads = 0
  let currentServerDoc = docV1
  let nextReceiptReset = false

  const transport: ImageSessionTransport = {
    async readDocument() {
      fullReads += 1
      return currentServerDoc
    },
    async readRevisions(_id, _cursor, _sig, filter): Promise<RevisionPage> {
      const since = Number(filter?.since ?? '0')
      return {
        items: revisions.filter((r) => Number(r.revision) > since),
        next_cursor: null,
      }
    },
    async readRevision(_id, rev, units): Promise<RevisionView> {
      revisionReads += 1
      const image_units: Record<string, unknown> = {}
      for (const u of units ?? []) {
        if (u === `layer:${idA}:pixels`) {
          image_units[u] = {
            manifest_root_id: rootV2,
            pixel_bounds: { x: 0, y: 0, width: 512, height: 512 },
          }
        } else if (u === `layer:${idA}`) {
          image_units[u] = { name: '精修人像' }
        }
      }
      return {
        ...revisions.find(item => item.revision === rev)!,
        revision: rev,
        title: docV3.title,
        unit_revs: docV3.unit_revs,
        view: { image_units },
      }
    },
    async batchGetManifests(ids) {
      return Object.fromEntries(ids.map((id) => [id, sampleManifest(id)]))
    },
    async command(): Promise<CommandReceipt> {
      if (nextReceiptReset) {
        const docV4 = makeDoc(
          '4',
          [makeLayer(idA, 0, { name: '最终人像', manifest_root_id: rootV2 })],
          { [`layer:${idA}:pixels`]: '2', [`layer:${idA}`]: '4', layers: '1' },
        )
        currentServerDoc = docV4
        return {
          revision: '4',
          changed_units: [`layer:${idA}`],
          annotated_units: [],
          removed_units: [],
          reset_required: true,
        }
      }
      // Another tab already committed v2 (pixels); our disjoint rename gets v3!
      currentServerDoc = docV3
      return {
        revision: '3',
        changed_units: [`layer:${idA}`],
        annotated_units: [],
        removed_units: [],
        reset_required: false,
      }
    },
  }

  const { clock } = makeClock()
  const session = new ImageSession({
    documentID: docV1.id,
    accountID: 'acc_1',
    transport,
    clock,
  })
  await session.start()
  assert.equal(session.snapshot().base!.image.layers[0]!.manifest_root_id, rootV1)

  // Local rename at v1 receives skipped ACK v3 -> MUST converge v2's new pixels BEFORE settling at v3!
  await session.commitOps({
    label: '重命名',
    ops: [{ op: 'update_layers', layers: [{ id: idA, name: '精修人像' }] }],
  })
  assert.equal(session.snapshot().base!.revision, '3')
  assert.equal(session.snapshot().base!.image.layers[0]!.name, '精修人像')
  assert.equal(
    session.snapshot().base!.image.layers[0]!.manifest_root_id,
    rootV2,
    'Skipped ACK v3 MUST pull intermediate v2 pixel root instead of keeping stale v1 pixels',
  )
  assert.equal(session.snapshot().manifests.has(rootV2), true, 'New v2 manifest must be fetched')
  assert.equal(revisionReads, 1)
  assert.equal(await session.syncFromServer(), 'unchanged')

  // Command ACK with reset_required=true MUST trigger authoritative full readDocument!
  nextReceiptReset = true
  const fullReadsBefore = fullReads
  await session.commitOps({
    label: '大回执重命名',
    ops: [{ op: 'update_layers', layers: [{ id: idA, name: '最终人像' }] }],
  })
  assert.equal(fullReads, fullReadsBefore + 1, 'reset_required ACK must trigger authoritative readDocument')
  assert.equal(session.snapshot().base!.revision, '4')
  assert.equal(session.snapshot().base!.image.layers[0]!.name, '最终人像')
  session.dispose()
})

function localTransport(doc: ImageDocument, command: ImageSessionTransport['command']): ImageSessionTransport {
  return {
    readDocument: async () => doc,
    readRevisions: async () => ({ items: [], next_cursor: null }),
    readRevision: async () => assert.fail('unexpected revision fetch'),
    batchGetManifests: async (ids) => Object.fromEntries(ids.map((id) => [id, sampleManifest(id)])),
    command,
  }
}

async function untilSession(session: ImageSession, done: () => boolean) {
  if (done()) return
  await new Promise<void>((resolve) => {
    const unsubscribe = session.subscribe(() => {
      if (done()) {
        unsubscribe()
        resolve()
      }
    })
  })
}

async function flushSave(session: ImageSession) {
  session.flushPending()
  await untilSession(session, () => !session.snapshot().pendingCount || !!session.snapshot().localSave?.error)
  assert.equal(session.snapshot().pendingCount, 0, session.snapshot().localSave?.error ?? undefined)
}

async function addLocalLayer(session: ImageSession, id: string) {
  const layer = makeLayer(id, 1)
  layer.manifest_root_id = await session.stagePixels(layer.pixel_bounds, [
    { tx: 0, ty: 0, width: 512, height: 512, pixels: new Uint8Array(512 * 512 * 4) },
  ])
  return session.commitOps({ label: '置入', ops: [{ op: 'add_layers', layers: [layer] }] })
}

test('undo while PUT is blocked aborts the local upload, ignores late results and permits redo', async () => {
  const doc = makeDoc('1', [])
  const gate = Promise.withResolvers<void>()
  let uploads = 0, sends = 0
  const session = new ImageSession({
    documentID: doc.id, accountID: 'a', clock: makeClock().clock,
    publishRaster: async (_, signal) => {
      if (++uploads === 1) {
        await gate.promise
        assert.equal(signal.aborted, true)
      }
      return { id: 'ready', manifest: sampleManifest('ready') }
    },
    transport: localTransport(doc, async (_, __, ___, body) => {
      sends++
      assert.doesNotMatch(JSON.stringify(body), /local-/)
      return { revision: '2', changed_units: ['layers'], removed_units: [], annotated_units: [], reset_required: false }
    }),
  })
  await session.start()
  await addLocalLayer(session, 'photo')
  assert.equal(session.snapshot().projected!.layers.length, 1)
  assert.ok((await session.undo()).applied)
  assert.equal(session.snapshot().projected!.layers.length, 0)
  assert.ok((await session.redo()).applied)
  gate.resolve()
  await untilSession(session, () => !session.snapshot().pendingCount)
  assert.equal(uploads, 2)
  assert.equal(sends, 1)
  assert.equal(session.snapshot().base!.image.layers[0]!.manifest_root_id, 'ready')
  session.dispose()
})

test('a lost command receipt reloads once and retries the frozen request without republishing pixels', async () => {
  const initial = makeDoc('1', [])
  const layer = makeLayer('photo', 1, { manifest_root_id: 'ready' })
  const confirmed = makeDoc('2', [layer])
  const commands: unknown[] = []
  let draft: import('../src/creative-image/state/localPixels.ts').PixelDraft | null = null
  const store = {
    async read() { return structuredClone(draft) },
    async write(tab: string, value: import('../src/creative-image/state/localPixels.ts').PixelDraft) {
      assert.equal(tab, 'tab')
      draft = structuredClone(value)
    },
  }
  const options = { documentID: initial.id, accountID: 'a', tabSessionID: 'tab', clock: makeClock().clock, draftStore: store }
  const first = new ImageSession({
    ...options,
    publishRaster: async () => ({ id: 'ready', manifest: sampleManifest('ready') }),
    transport: localTransport(initial, async (...args) => {
      commands.push(args.slice(0, 4))
      throw new Error('lost response')
    }),
  })
  await first.start()
  await addLocalLayer(first, 'photo')
  await untilSession(first, () => !!first.snapshot().localSave?.error)
  assert.ok(first.snapshot().localSave?.durable)
  first.dispose()
  const gate = Promise.withResolvers<void>()
  const second = new ImageSession({
    ...options,
    publishRaster: async () => assert.fail('frozen command should reuse manifest'),
    transport: localTransport(confirmed, async (...args) => {
      commands.push(args.slice(0, 4))
      await gate.promise
      return { revision: '2', changed_units: ['layers'], removed_units: [], annotated_units: [], reset_required: false }
    }),
  })
  await second.start()
  assert.equal(second.snapshot().projected!.layers.length, 1)
  gate.resolve()
  await untilSession(second, () => !second.snapshot().pendingCount)
  assert.deepEqual(commands[0], commands[1])
  assert.equal(second.snapshot().base!.image.layers.length, 1)
  assert.ok(second.snapshot().manifests.has('ready'))
  second.dispose()
})

test('undo after sending preserves the inverse projection until compensation is acknowledged', async () => {
  const doc = makeDoc('1', [])
  const sent = Promise.withResolvers<void>(), ack = Promise.withResolvers<void>()
  let count = 0
  const session = new ImageSession({
    documentID: doc.id, accountID: 'a', clock: makeClock().clock,
    publishRaster: async () => ({ id: 'ready', manifest: sampleManifest('ready') }),
    transport: localTransport(doc, async (_, __, ___, body) => {
      if (++count === 1) {
        sent.resolve()
        await ack.promise
      } else {
        assert.deepEqual(body.operations, [{ op: 'remove_layers', ids: ['photo'] }])
        assert.equal(body.expected?.layers, '2')
      }
      return { revision: String(count + 1), changed_units: ['layers'], removed_units: [], annotated_units: [], reset_required: false }
    }),
  })
  await session.start()
  await addLocalLayer(session, 'photo')
  await sent.promise
  await session.undo()
  const counts: number[] = []
  session.subscribe((s) => counts.push(s.projected!.layers.length))
  ack.resolve()
  await untilSession(session, () => !session.snapshot().pendingCount)
  assert.equal(count, 2)
  assert.ok(counts.length && counts.every((n) => n === 0))
  assert.equal(session.snapshot().canUndo, false)
  session.dispose()
})

test('quota errors do not report durable storage, conflict retains dependent edits without blind replay', async () => {
  const doc = makeDoc('1', [])
  let sends = 0
  const session = new ImageSession({
    documentID: doc.id, accountID: 'a', clock: makeClock().clock,
    draftStore: { read: async () => null, write: async () => { throw new Error('quota') } },
    publishRaster: async () => ({ id: 'ready', manifest: sampleManifest('ready') }),
    transport: localTransport(doc, async () => {
      sends++
      throw { code: 'creative_document_conflict' }
    }),
  })
  await session.start()
  await addLocalLayer(session, 'photo')
  await session.commitOps({ label: '移动', ops: [{ op: 'update_layers', layers: [{ id: 'photo', offset_x: 93 }] }] })
  await untilSession(session, () => !!session.snapshot().localSave?.error)
  assert.equal(sends, 1)
  assert.equal(session.snapshot().localSave?.durable, false)
  assert.equal(session.snapshot().localSave?.diskFailed, true)
  assert.equal(session.snapshot().projected!.layers[0]?.offset_x, 93)
  assert.equal(session.snapshot().pendingCount, 2)
  session.dispose()
})

test('a concurrent independent edit merges one face and personal undo restores the remote root', async () => {
  const original = makeLayer('photo', 1)
  const initial = makeDoc('8', [original], { 'layer:photo:pixels': '5' })
  const other = makeDoc('9', [{ ...original, manifest_root_id: 'remote' }], { layers: '1', 'layer:photo': '1' })
  const sent: { root: string; seq?: string; expected?: string }[] = []
  let reads = 0
  const session = new ImageSession({
    documentID: initial.id, accountID: 'a', clock: makeClock().clock,
    draftStore: { read: async () => null, write: async () => {} },
    publishRaster: async () => ({ id: 'ours', manifest: sampleManifest('ours') }),
    transport: {
      ...localTransport(initial, async (_, __, ___, payload) => {
        const op = payload.operations[0] as Extract<ImageOperation, { op: 'set_layer_pixels' }>
        sent.push({ root: op.manifest_root_id, seq: payload.rebase_event_seq, expected: payload.expected?.['layer:photo:pixels'] ?? undefined })
        if (sent.length === 1) throw new ApiError(409, 'creative_document_conflict', '冲突')
        return ack(sent.length + 8, 'layer:photo:pixels')
      }),
      mergeFace: async (_, revision, layer, face, root) => {
        assert.deepEqual([revision, layer, face, root], ['8', 'photo', 'image', 'ours'])
        return { revision: '9', event_seq: '15', manifest_root_id: 'merged' }
      },
      readDocument: async () => ++reads === 1 ? initial : other,
    },
  })
  await session.start()
  const root = await session.stagePixels(original.pixel_bounds, [])
  await session.commitOps({ label: '绘制', ops: [
    { op: 'set_layer_pixels', id: 'photo', manifest_root_id: root, pixel_bounds: original.pixel_bounds },
  ] })
  await flushSave(session)
  assert.deepEqual(session.snapshot().base!.image.layers.map(l => l.manifest_root_id), ['merged'])
  assert.deepEqual(sent[1], { root: 'merged', seq: '15', expected: '9' })
  assert.ok((await session.undo()).applied)
  await flushSave(session)
  assert.deepEqual(sent[2], { root: 'remote', seq: undefined, expected: '10' })
  session.dispose()
})

test('a lone local transform conflicting with another tab is published separately, never over the remote pixels', async () => {
  const original = makeLayer('photo', 1)
  const initial = makeDoc('1', [original])
  const other = makeDoc('2', [{ ...original, manifest_root_id: 'remote' }])
  let reads = 0, sends = 0, publishes = 0
  const session = new ImageSession({
    documentID: initial.id, accountID: 'a', clock: makeClock().clock,
    publishRaster: async () => {
      publishes++
      return { id: 'ours', manifest: sampleManifest('ours') }
    },
    transport: {
      ...localTransport(initial, async (_, __, ___, payload) => {
        if (++sends === 1) throw { code: 'creative_document_conflict' }
        assert.equal(payload.expected?.layers, '2')
        assert.equal(payload.operations[0]?.op, 'add_layers')
        return { revision: '3', changed_units: ['layers'], removed_units: [], annotated_units: [], reset_required: false }
      }),
      readDocument: async () => ++reads === 1 ? initial : other,
    },
  })
  await session.start()
  const root = await session.stagePixels(original.pixel_bounds, [])
  await session.commitOps({ label: '变换', ops: [
    { op: 'set_layer_pixels', id: 'photo', manifest_root_id: root, pixel_bounds: original.pixel_bounds },
  ] })
  await untilSession(session, () => !session.snapshot().pendingCount)
  assert.equal(publishes, 1)
  assert.deepEqual(session.snapshot().base!.image.layers.map((l) => l.manifest_root_id), ['remote', 'ours'])
  assert.equal(session.snapshot().base!.image.layers[1]?.name, '未合并的改动')
  assert.equal(session.snapshot().base!.image.layers[1]?.visible, false)
  session.dispose()
})

test('branching from an unacknowledged transform retains the shared original and rewrites both roots', async () => {
  const doc = makeDoc('1', [])
  const gate = Promise.withResolvers<void>()
  let publishes = 0
  const sent: ImageOperation[][] = []
  const session = new ImageSession({
    documentID: doc.id, accountID: 'a', clock: makeClock().clock,
    publishRaster: async () => {
      const id = 'remote-' + ++publishes
      await gate.promise
      return { id, manifest: sampleManifest(id) }
    },
    transport: localTransport(doc, async (_, __, ___, body) => {
      sent.push(body.operations as ImageOperation[])
      return { revision: String(sent.length + 1), changed_units: ['layer:photo:pixels'], removed_units: [], annotated_units: [], reset_required: false }
    }),
  })
  await session.start()
  await addLocalLayer(session, 'photo')
  const original = session.snapshot().projected!.layers[0]!
  const apply = async (scale: number) => {
    const root = await session.stagePixels(original.pixel_bounds, [])
    await session.commitOps({ label: '变换', ops: [{ op: 'set_layer_pixels', id: 'photo', manifest_root_id: root,
      pixel_bounds: original.pixel_bounds, transform_source: { manifest_root_id: original.manifest_root_id!,
        pixel_bounds: original.pixel_bounds, scale_x: scale, scale_y: scale, rotation_rad: 0 } }] })
  }
  await apply(0.75)
  await session.undo()
  await apply(0.5)
  await apply(0.25)
  gate.resolve()
  await untilSession(session, () => !session.snapshot().pendingCount || !!session.snapshot().localSave?.error)
  assert.equal(sent.length, 2)
  assert.equal(publishes, 2)
  assert.doesNotMatch(JSON.stringify(sent), /local-/)
  assert.equal(session.snapshot().base!.image.layers[0]!.transform_source?.manifest_root_id, 'remote-1')
  assert.equal(session.snapshot().base!.image.layers[0]!.transform_source?.scale_x, 0.25)
  assert.ok((await session.undo()).applied)
  assert.equal(session.snapshot().projected!.layers[0]!.transform_source?.scale_x, 0.5)
  await untilSession(session, () => !session.snapshot().pendingCount)
  assert.equal(session.snapshot().base!.image.layers[0]!.transform_source?.scale_x, 0.5)
  assert.equal(publishes, 3, 'publish the skipped result only when it becomes current')
  assert.ok((await session.undo()).applied)
  assert.equal(session.snapshot().base!.image.layers[0]!.manifest_root_id, 'remote-1')
  for (const scale of [0.5, 0.25]) {
    assert.ok((await session.redo()).applied)
    await untilSession(session, () => !session.snapshot().pendingCount)
    assert.equal(session.snapshot().base!.image.layers[0]!.transform_source?.scale_x, scale)
  }
  assert.equal(publishes, 3, 'redo must reuse every confirmed manifest')
  assert.doesNotMatch(JSON.stringify(sent), /local-/)
  session.dispose()
})

const ack = (n: number, ...units: string[]): CommandReceipt =>
  ({ revision: String(n), changed_units: units, removed_units: [], annotated_units: [], reset_required: false })

test('a lost layer ACK is journaled, backoff blocks followers and retries only the exact frozen request', async () => {
  const doc = makeDoc('1', [makeLayer('photo', 1)])
  const { clock, flushTimers } = makeClock()
  const requests: string[] = []
  const session = new ImageSession({
    documentID: doc.id, accountID: 'a', clock,
    draftStore: { read: async () => null, write: async () => {} },
    transport: localTransport(doc, async (...args) => {
      requests.push(JSON.stringify(args.slice(0, 4)))
      if (requests.length === 1) throw new TypeError('Failed to fetch')
      if (requests.length === 2) throw new ApiError(503, 'busy', '稍后再试')
      if (requests.length === 4) assert.deepEqual(args[3].expected, { 'layer:photo': '2' })
      return ack(requests.length - 1, 'layer:photo')
    }),
  })
  await session.start()
  const move = (x: number) => session.commitOps({ label: '移动', ops: [
    { op: 'update_layers', layers: [{ id: 'photo', offset_x: x }] },
  ] })
  await move(20)
  flushTimers()
  await untilSession(session, () => session.snapshot().localSave?.retryIn === 1)
  await move(30)
  await untilSession(session, () => !!session.snapshot().localSave?.durable)
  assert.equal(requests.length, 1)
  assert.equal(session.snapshot().localSave?.retryIn, 1)
  flushTimers()
  await untilSession(session, () => session.snapshot().localSave?.retryIn === 3)
  flushTimers()
  await untilSession(session, () => session.snapshot().pendingCount === 0)
  assert.equal(requests.length, 4)
  assert.equal(requests[0], requests[1])
  assert.equal(requests[1], requests[2])
  assert.equal(session.snapshot().base?.image.layers[0]?.offset_x, 30)
  session.dispose()
})

test('offline edits persist, reconnect resumes once and never retries a permanent error on network events', async () => {
  const doc = makeDoc('1', [makeLayer('photo', 1)])
  const { clock, flushTimers } = makeClock()
  let online = false, sends = 0
  clock.online = () => online
  const session = new ImageSession({
    documentID: doc.id, accountID: 'a', clock,
    draftStore: { read: async () => null, write: async () => {} },
    transport: localTransport(doc, async () => {
      sends++
      throw new ApiError(409, 'idempotency_conflict', '幂等冲突')
    }),
  })
  await session.start()
  await session.commitOps({ label: '移动', ops: [{ op: 'update_layers', layers: [{ id: 'photo', offset_x: 12 }] }] })
  await untilSession(session, () => !!session.snapshot().localSave?.durable)
  assert.equal(session.snapshot().localSave?.offline, true)
  assert.equal(sends, 0)
  online = true
  session.networkChanged()
  await untilSession(session, () => !!session.snapshot().localSave?.error)
  session.networkChanged()
  flushTimers()
  assert.equal(sends, 1)
  assert.equal(session.snapshot().localSave?.error, '幂等冲突')
  assert.equal(session.snapshot().pendingCount, 1)
  session.dispose()
})

test('transient failures have a finite budget, manual retry starts a new budget and undo cancels it', async () => {
  const doc = makeDoc('1', [])
  const { clock, flushTimers } = makeClock()
  let attempts = 0
  const session = new ImageSession({
    documentID: doc.id, accountID: 'a', clock,
    publishRaster: async () => { attempts++; throw new ApiError(503, 'busy', '繁忙') },
    transport: localTransport(doc, async () => assert.fail('no command before publication')),
  })
  await session.start()
  await addLocalLayer(session, 'photo')
  for (const delay of [1, 3, 10]) {
    await untilSession(session, () => session.snapshot().localSave?.retryIn === delay)
    flushTimers()
  }
  await untilSession(session, () => !!session.snapshot().localSave?.error)
  flushTimers()
  assert.equal(attempts, 4)
  session.retryLocal()
  await untilSession(session, () => session.snapshot().localSave?.retryIn === 1)
  assert.ok((await session.undo()).applied)
  flushTimers()
  assert.equal(attempts, 5)
  assert.equal(session.snapshot().pendingCount, 0)
  session.dispose()
})

test('reloaded multi-step conflict preserves its original tree and saves only a hidden copy, even across a second 409', async () => {
  const group = makeLayer('group', 1, { kind: 'group', manifest_root_id: undefined })
  const photo = makeLayer('photo', 1, { parent_id: 'group' })
  const initial = makeDoc('1', [photo, group])
  let server = initial
  let draft: import('../src/creative-image/state/localPixels.ts').PixelDraft | null = null
  const clock = makeClock().clock
  let online = false, sends = 0, publishes = 0
  clock.online = () => online
  const open = () => new ImageSession({
    documentID: initial.id, accountID: 'a', tabSessionID: 'tab', clock,
    draftStore: {
      read: async () => structuredClone(draft),
      write: async (_, data) => { draft = structuredClone(data) },
    },
    publishRaster: async () => {
      publishes++
      return { id: 'ours', manifest: sampleManifest('ours') }
    },
    transport: {
      ...localTransport(initial, async (_, __, ___, payload) => {
        sends++
        if (sends === 1) {
          assert.deepEqual(payload.expected, { 'layer:photo': '1' })
          throw new ApiError(409, 'creative_document_conflict', '已修改')
        }
        assert.deepEqual(payload.expected, { layers: server.revision })
        const ops = payload.operations as ImageOperation[]
        assert.equal(ops.length, 1)
        const op = ops[0]!
        if (op.op !== 'add_layers') return assert.fail('must never reapply crop, movement or removal')
        assert.equal(op.layers.length, 3)
        const [root, copy, subgroup] = op.layers
        assert.equal(root!.visible, false)
        assert.equal(root!.name, '未合并的改动')
        assert.equal(copy!.parent_id, subgroup!.id)
        assert.equal(subgroup!.parent_id, root!.id)
        assert.notEqual(copy!.id, photo.id)
        assert.equal(copy!.offset_x, 18)
        assert.equal(copy!.manifest_root_id, 'ours')
        assert.equal(copy!.transform_source?.manifest_root_id, photo.manifest_root_id)
        assert.doesNotMatch(JSON.stringify(payload), /local-/)
        if (sends === 2) {
          server = makeDoc('3', [...server.image.layers, makeLayer('another', 3)])
          throw new ApiError(409, 'creative_document_conflict', '又有新图层')
        }
        assert.equal(root!.order, 4)
        return ack(4, 'layers')
      }),
      readDocument: async () => server,
    },
  })
  const session = open()
  await session.start()
  await session.commitOps({ label: '移动', ops: [{ op: 'update_layers', layers: [{ id: photo.id, offset_x: 18 }] }] })
  const root = await session.stagePixels(photo.pixel_bounds, [])
  await session.commitOps({ label: '变换', ops: [{ op: 'set_layer_pixels', id: photo.id, manifest_root_id: root,
    pixel_bounds: photo.pixel_bounds, transform_source: { manifest_root_id: photo.manifest_root_id!,
      pixel_bounds: photo.pixel_bounds, scale_x: 1, scale_y: 1, rotation_rad: 1 } }] })
  await untilSession(session, () => !!session.snapshot().localSave?.durable)
  session.dispose()
  server = makeDoc('2', [makeLayer('cloud', 2)])
  online = true
  const recovered = open()
  await recovered.start()
  const conflict = (s: ImageSession) => !!s.snapshot().localSave?.conflict && !!s.snapshot().localSave?.durable
  await untilSession(recovered, () => conflict(recovered))
  assert.equal(recovered.snapshot().projected!.layers[0]?.manifest_root_id, root)
  recovered.dispose()
  const again = open()
  await again.start()
  assert.ok(conflict(again))
  assert.equal(sends, 1)
  await again.resolveLocalConflict('copy')
  await untilSession(again, () => conflict(again))
  await again.resolveLocalConflict('copy')
  await untilSession(again, () => !again.snapshot().pendingCount || !!again.snapshot().localSave?.error)
  assert.equal(again.snapshot().localSave, undefined)
  assert.equal(sends, 3)
  assert.equal(publishes, 1)
  assert.equal(JSON.stringify(again.snapshot().base?.image.layers.slice(0, 2)), JSON.stringify(server.image.layers))
  again.dispose()
})

test('discarding conflicts requires a successful fresh read and clearing the journal before switching to cloud', async () => {
  const doc = makeDoc('1', [])
  let failRead = false, failDisk = false, count = 0
  const session = new ImageSession({
    documentID: doc.id, accountID: 'a', clock: makeClock().clock,
    draftStore: {
      read: async () => null,
      write: async (_, data) => {
        if (failDisk) throw new Error('disk')
        count = data.commands.length
      },
    },
    transport: {
      ...localTransport(doc, async () => { throw new ApiError(409, 'creative_document_conflict', '冲突') }),
      readDocument: async () => { if (failRead) throw new Error('network'); return doc },
    },
  })
  await session.start()
  await session.commitOps({ label: '添加', localEdit: true, ops: [{ op: 'add_layers', layers: [makeLayer('new', 1)] }] })
  await untilSession(session, () => !!session.snapshot().localSave?.conflict && !!session.snapshot().localSave?.durable)
  failRead = true
  await assert.rejects(session.resolveLocalConflict('discard'), /network/)
  failRead = false
  failDisk = true
  await assert.rejects(session.resolveLocalConflict('discard'), /disk/)
  assert.equal(count, 1)
  assert.equal(session.snapshot().projected?.layers.length, 1)
  failDisk = false
  await session.resolveLocalConflict('discard')
  assert.equal(count, 0)
  assert.equal(session.snapshot().pendingCount, 0)
  assert.equal(session.snapshot().projected?.layers.length, 0)
  session.dispose()
})

test('failed initial reads surface a retryable state and reconnect reads the head before touching drafts', async () => {
  const doc = makeDoc('1', [])
  const { clock } = makeClock()
  let reads = 0, drafts = 0
  const session = new ImageSession({
    documentID: doc.id, tabSessionID: 'tab', accountID: 'a', clock,
    draftStore: { read: async () => { drafts++; return null }, write: async () => assert.fail() },
    transport: {
      ...localTransport(doc, async () => assert.fail()),
      readDocument: async () => {
        if (++reads === 1) throw new TypeError('Failed to fetch')
        return doc
      },
    },
  })
  session.open()
  await untilSession(session, () => session.snapshot().status.kind === 'unavailable')
  assert.equal(drafts, 0)
  assert.equal(session.snapshot().projected, null)
  session.networkChanged()
  session.networkChanged()
  await untilSession(session, () => session.snapshot().status.kind === 'idle')
  assert.equal(reads, 2)
  assert.equal(drafts, 1)
  session.dispose()
})

test('a connected tab can replay disjoint fields once but cannot overwrite a remote edit to the same field', async () => {
  const layer = makeLayer('photo', 1)
  const doc = makeDoc('1', [layer])
  for (const offset of [0, 7]) {
    let sends = 0, reads = 0
    const session = new ImageSession({
      documentID: doc.id, accountID: 'a', clock: makeClock().clock,
      draftStore: { read: async () => null, write: async () => {} },
      transport: {
        ...localTransport(doc, async (_, __, ___, body) => {
          if (++sends === 1) throw new ApiError(409, 'creative_document_conflict', '已更新')
          assert.deepEqual(body.expected, { 'layer:photo': '2' })
          return ack(3, 'layer:photo')
        }),
        readDocument: async () => ++reads === 1 ? doc : makeDoc('2', [{ ...layer, name: '他方', offset_x: offset }]),
      },
    })
    await session.start()
    await session.commitOps({ label: '移动', ops: [{ op: 'update_layers', layers: [{ id: 'photo', offset_x: 9 }] }] })
    session.flushPending()
    await untilSession(session, () => !!session.snapshot().localSave?.error || !session.snapshot().pendingCount)
    assert.equal(sends, offset ? 1 : 2)
    if (offset) assert.equal(session.snapshot().localSave?.conflict, true)
    else assert.equal(session.snapshot().base?.image.layers[0]?.name, '他方')
    assert.equal(session.snapshot().projected?.layers[0]?.offset_x, 9)
    session.dispose()
  }
})

test('disconnect stops an in-flight transfer, reconnect republishes missing blocks before a single command', async () => {
  const doc = makeDoc('1', [])
  const { clock } = makeClock()
  let online = true, transfers = 0, sends = 0
  clock.online = () => online
  const started = Promise.withResolvers<void>()
  const session = new ImageSession({
    documentID: doc.id, accountID: 'a', clock,
    draftStore: { read: async () => null, write: async () => {} },
    publishRaster: async (_, signal) => {
      if (++transfers === 1) {
        started.resolve()
        await new Promise<void>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
      }
      return { id: 'remote', manifest: sampleManifest('remote') }
    },
    transport: localTransport(doc, async () => { sends++; return ack(2, 'layers') }),
  })
  await session.start()
  await addLocalLayer(session, 'photo')
  await started.promise
  online = false
  session.networkChanged()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(session.snapshot().localSave?.error, null)
  assert.ok(session.snapshot().localSave?.offline)
  assert.equal(sends, 0)
  online = true
  session.networkChanged()
  await untilSession(session, () => session.snapshot().pendingCount === 0)
  assert.equal(transfers, 2)
  assert.equal(sends, 1)
  session.dispose()
})

test('a heartbeat already reading a replacement document cannot swap out a new offline draft', async () => {
  const initial = makeDoc('1', [makeLayer('photo', 1)])
  const { clock } = makeClock()
  const reading = Promise.withResolvers<void>()
  const incoming = Promise.withResolvers<ImageDocument>()
  let reads = 0
  const session = new ImageSession({
    documentID: initial.id, accountID: 'a', clock,
    draftStore: { read: async () => null, write: async () => {} },
    transport: {
      ...localTransport(initial, async () => assert.fail()),
      readRevisions: async () => ({ items: [], next_cursor: null, reset_required: true }),
      readDocument: async () => {
        if (++reads === 1) return initial
        reading.resolve()
        return incoming.promise
      },
    },
  })
  await session.start()
  const sync = session.syncFromServer()
  await reading.promise
  clock.online = () => false
  session.networkChanged()
  await session.commitOps({ label: '移动', ops: [{ op: 'update_layers', layers: [{ id: 'photo', offset_x: 27 }] }] })
  incoming.resolve(makeDoc('2', []))
  assert.equal(await sync, 'unchanged')
  assert.equal(session.snapshot().base?.revision, '1')
  assert.equal(session.snapshot().projected?.layers[0]?.offset_x, 27)
  session.dispose()
})

test('an acknowledged edit with a gap waits for missing revisions without sending the command again', async () => {
  const initial = makeDoc('1', [])
  const confirmed = makeDoc('3', [makeLayer('photo', 1, { manifest_root_id: 'ready' })])
  const { clock, flushTimers } = makeClock()
  let reads = 0, sends = 0, attempts = 0
  const session = new ImageSession({
    documentID: initial.id, accountID: 'a', clock,
    draftStore: { read: async () => null, write: async () => {} },
    publishRaster: async () => ({ id: 'ready', manifest: sampleManifest('ready') }),
    transport: {
      ...localTransport(initial, async () => { sends++; return ack(3, 'layers') }),
      readDocument: async () => ++reads === 1 ? initial : confirmed,
      readRevisions: async () => {
        if (++attempts === 1) throw new ApiError(503, 'busy', 'temporarily unavailable')
        return { items: [], next_cursor: null }
      },
    },
  })
  await session.start()
  const counts: number[] = []
  session.subscribe((snap) => counts.push(snap.projected!.layers.length))
  await addLocalLayer(session, 'photo')
  await untilSession(session, () => !!session.snapshot().localSave?.retryIn)
  assert.equal(session.snapshot().base?.revision, '1')
  assert.equal(session.snapshot().pendingCount, 1)
  flushTimers()
  await untilSession(session, () => !session.snapshot().pendingCount)
  assert.equal(sends, 1)
  assert.equal(session.snapshot().base?.revision, '3')
  assert.ok(counts.every((n) => n === 1))
  session.dispose()
})

const movePhoto = (session: ImageSession, x: number, id = 'photo') => session.commitOps({
  label: '移动', ops: [{ op: 'update_layers', layers: [{ id, offset_x: x }] }],
})

test('100 moves during placement share one attribute request but undo and redo remain per gesture', async () => {
  const doc = makeDoc('1', [])
  const gate = Promise.withResolvers<void>()
  const writes = Promise.withResolvers<void>()
  let sends = 0, checkpoints = 0, largest = 0
  const session = new ImageSession({
    documentID: doc.id, accountID: 'a', clock: makeClock().clock,
    draftStore: { read: async () => null, write: async (_, draft) => {
      checkpoints++
      largest = Math.max(largest, draft.commands.length)
      await writes.promise
    } },
    publishRaster: async () => {
      await gate.promise
      return { id: 'ready', manifest: sampleManifest('ready') }
    },
    transport: localTransport(doc, async (_, __, ___, body) => {
      sends++
      if (sends === 1) return ack(2, 'layers', 'layer:photo', 'layer:photo:pixels')
      assert.deepEqual(body.expected, { 'layer:photo': String(sends) })
      if (sends === 2) assert.deepEqual(body.operations, [{ op: 'update_layers', layers: [{ id: 'photo', offset_x: 100 }] }])
      return ack(sends + 1, 'layer:photo')
    }),
  })
  await session.start()
  await addLocalLayer(session, 'photo')
  for (let x = 1; x <= 100; x++) await movePhoto(session, x)
  assert.equal(session.snapshot().pendingCount, 2)
  assert.equal(sends, 0)
  assert.ok((await session.undo()).applied)
  assert.equal(session.snapshot().projected!.layers[0]!.offset_x, 99)
  assert.ok((await session.redo()).applied)
  assert.equal(session.snapshot().projected!.layers[0]!.offset_x, 100)
  session.flushPending()
  writes.resolve()
  gate.resolve()
  await untilSession(session, () => !session.snapshot().pendingCount || !!session.snapshot().localSave?.error)
  assert.equal(session.snapshot().localSave?.error, undefined)
  assert.equal(sends, 2)
  assert.equal(largest, 2)
  assert.ok(checkpoints <= 6)
  for (let x = 99; x >= 0; x--) {
    assert.ok((await session.undo()).applied)
    assert.equal(session.snapshot().projected!.layers[0]!.offset_x, x)
  }
  assert.equal(sends, 2)
  assert.equal(session.snapshot().canUndo, false)
  for (let x = 1; x <= 100; x++) {
    assert.ok((await session.redo()).applied)
    assert.equal(session.snapshot().projected!.layers[0]!.offset_x, x)
  }
  assert.equal(session.snapshot().pendingCount, 0)
  assert.equal(sends, 2)
  assert.equal(session.snapshot().base!.image.layers[0]!.offset_x, 100)
  session.dispose()
})

test('reopening a compact draft restores the result, never the previous undo or redo stack', async () => {
  const doc = makeDoc('1', [makeLayer('photo', 1)])
  let draft: import('../src/creative-image/state/localPixels.ts').PixelDraft | null = null
  let online = false, sends = 0
  const clock = makeClock().clock
  clock.online = () => online
  const open = () => new ImageSession({
    documentID: doc.id, accountID: 'a', clock,
    draftStore: { read: async () => structuredClone(draft), write: async (_, data) => { draft = structuredClone(data) } },
    transport: localTransport(doc, async () => ack(++sends + 1, 'layer:photo')),
  })
  const first = open()
  await first.start()
  for (let x = 1; x <= 100; x++) await movePhoto(first, x)
  await first.undo()
  await untilSession(first, () => !!first.snapshot().localSave?.durable)
  assert.equal(first.snapshot().canRedo, true)
  assert.equal(first.snapshot().pendingCount, 1)
  assert.doesNotMatch(JSON.stringify(draft), /"offset_x":(53|100)\b/)
  first.dispose()
  const second = open()
  await second.start()
  assert.equal(second.snapshot().projected!.layers[0]!.offset_x, 99)
  assert.equal(second.snapshot().canUndo, false)
  assert.equal(second.snapshot().canRedo, false)
  online = true
  second.networkChanged()
  await untilSession(second, () => !second.snapshot().pendingCount)
  assert.equal(sends, 1)
  assert.equal(second.snapshot().canUndo, false)
  await movePhoto(second, 123)
  assert.ok((await second.undo()).applied)
  assert.equal(second.snapshot().base!.image.layers[0]!.offset_x, 99)
  assert.equal(second.snapshot().canUndo, false)
  second.dispose()
})

test('net-zero edits create no revision, while interleaved layers share a save without crossing a lock', async () => {
  const doc = makeDoc('1', [makeLayer('photo', 1), makeLayer('other', 2)])
  const clock = makeClock().clock
  let online = false
  clock.online = () => online
  const writes: ImageOperation[][] = []
  const session = new ImageSession({
    documentID: doc.id, accountID: 'a', clock,
    draftStore: { read: async () => null, write: async () => {} },
    transport: localTransport(doc, async (_, __, ___, body) => {
      const ops = body.operations as ImageOperation[]
      writes.push(ops)
      const op = ops[0]!
      if (op.op !== 'update_layers') throw new Error('unexpected op')
      return ack(writes.length + 1, ...op.layers.map((p) => 'layer:' + p.id))
    }),
  })
  await session.start()
  await movePhoto(session, 12)
  await movePhoto(session, 0)
  online = true
  session.networkChanged()
  assert.equal(writes.length, 0)
  assert.ok((await session.undo()).applied)
  await flushSave(session)
  assert.equal(session.snapshot().base!.image.layers[0]!.offset_x, 12)
  assert.ok((await session.undo()).applied)
  await flushSave(session)
  assert.equal(session.snapshot().base!.image.layers[0]!.offset_x, 0)
  online = false
  await movePhoto(session, 5)
  await movePhoto(session, 6, 'other')
  await session.commitOps({ label: '透明度', ops: [{ op: 'update_layers', layers: [{ id: 'photo', opacity: 0.5 }] }] })
  await movePhoto(session, 0)
  await session.commitOps({ label: '锁定位置', ops: [{ op: 'update_layers', layers: [{ id: 'photo', locked_position: true }] }] })
  await movePhoto(session, 9, 'other')
  assert.equal(session.snapshot().pendingCount, 3)
  online = true
  session.networkChanged()
  await untilSession(session, () => !session.snapshot().pendingCount)
  assert.equal(writes.length, 5)
  assert.deepEqual(writes[2], [{ op: 'update_layers', layers: [{ id: 'other', offset_x: 6 }, { id: 'photo', opacity: 0.5 }] }])
  assert.ok((await session.undo()).applied)
  assert.ok((await session.undo()).applied)
  assert.ok((await session.undo()).applied)
  await flushSave(session)
  assert.equal(session.snapshot().base!.image.layers[0]!.offset_x, 5)
  assert.equal(session.snapshot().base!.image.layers[1]!.offset_x, 6)
  session.dispose()
})

test('an intervening tab revision breaks the undo chain even after another own edit', async () => {
  const doc = makeDoc('1', [makeLayer('photo', 1)])
  let rev = 1
  const session = new ImageSession({
    documentID: doc.id, accountID: 'a', clock: makeClock().clock,
    transport: localTransport(doc, async () => ack(++rev, 'layer:photo')),
  })
  await session.start()
  await movePhoto(session, 10)
  const base = session.snapshot().base!
  base.revision = base.unit_revs['layer:photo'] = String(++rev)
  base.image.layers[0]!.offset_x = 41
  await movePhoto(session, 50)
  assert.ok((await session.undo()).applied)
  assert.equal(session.snapshot().base!.image.layers[0]!.offset_x, 41)
  assert.ok((await session.undo()).skipped)
  assert.equal(rev, 5)
  session.dispose()
})

test('a frozen batch survives response loss and a later undo compensates just the last gesture', async () => {
  const doc = makeDoc('1', [makeLayer('photo', 1)])
  const { clock, flushTimers } = makeClock()
  let online = false
  clock.online = () => online
  const requests: string[] = []
  const session = new ImageSession({
    documentID: doc.id, accountID: 'a', clock,
    draftStore: { read: async () => null, write: async () => {} },
    transport: localTransport(doc, async (...args) => {
      requests.push(JSON.stringify(args.slice(0, 4)))
      if (requests.length === 1) throw new TypeError('Failed to fetch')
      return ack(requests.length, 'layer:photo')
    }),
  })
  await session.start()
  await movePhoto(session, 10)
  await movePhoto(session, 20)
  online = true
  session.networkChanged()
  await untilSession(session, () => !!session.snapshot().localSave?.retryIn)
  assert.ok((await session.undo()).applied)
  assert.equal(session.snapshot().projected!.layers[0]!.offset_x, 10)
  flushTimers()
  await untilSession(session, () => !session.snapshot().pendingCount)
  assert.equal(requests.length, 3)
  assert.equal(requests[0], requests[1])
  assert.equal(session.snapshot().base!.image.layers[0]!.offset_x, 10)
  assert.ok((await session.undo()).applied)
  await flushSave(session)
  assert.equal(session.snapshot().base!.image.layers[0]!.offset_x, 0)
  session.dispose()
})

test('the editor grace period preserves StrictMode history but a later reopen drops it while still offline', async () => {
  const doc = makeDoc('1', [makeLayer('photo', 1)])
  const { clock, flushTimers } = makeClock()
  clock.online = () => false
  const session = new ImageSession({
    documentID: doc.id, accountID: 'a', clock,
    draftStore: { read: async () => null, write: async () => {} },
    transport: localTransport(doc, async () => assert.fail('offline')),
  })
  session.attach()
  await session.start()
  await movePhoto(session, 10)
  await movePhoto(session, 20)
  await session.undo()
  session.detach()
  session.attach()
  flushTimers()
  assert.ok(session.snapshot().canUndo && session.snapshot().canRedo)
  session.detach()
  flushTimers()
  session.attach()
  assert.equal(session.snapshot().projected!.layers[0]!.offset_x, 10)
  assert.equal(session.snapshot().canUndo, false)
  assert.equal(session.snapshot().canRedo, false)
  assert.equal(session.snapshot().pendingCount, 1)
  session.dispose()
})

test('undoing placement removes its units and redo restores the later move on the recreated layer', async () => {
  const doc = makeDoc('1', [])
  const units = ['layers', 'layer:photo', 'layer:photo:pixels']
  let rev = 1
  const session = new ImageSession({
    documentID: doc.id, accountID: 'a', clock: makeClock().clock,
    transport: localTransport(doc, async (_, __, ___, body) => {
      const op = body.operations[0]!.op
      if (op === 'add_layers') return ack(++rev, ...units)
      if (op === 'remove_layers') return { ...ack(++rev, 'layers'), removed_units: units.slice(1) }
      return ack(++rev, 'layer:photo')
    }),
  })
  await session.start()
  await session.commitOps({ label: '置入', ops: [{ op: 'add_layers', layers: [makeLayer('photo', 1)] }] })
  await movePhoto(session, 50)
  assert.ok((await session.undo()).applied)
  assert.ok((await session.undo()).applied)
  assert.equal(session.snapshot().base!.image.layers.length, 0)
  assert.ok((await session.redo()).applied)
  assert.ok((await session.redo()).applied)
  assert.equal(session.snapshot().base!.image.layers[0]!.offset_x, 50)
  session.dispose()
})

test('redo follows gesture order when one undo precedes synchronization and another follows it', async () => {
  const doc = makeDoc('1', [makeLayer('photo', 1)])
  const clock = makeClock().clock
  let online = false, rev = 1
  clock.online = () => online
  const session = new ImageSession({
    documentID: doc.id, accountID: 'a', clock,
    draftStore: { read: async () => null, write: async () => {} },
    transport: localTransport(doc, async () => ack(++rev, 'layer:photo')),
  })
  await session.start()
  await movePhoto(session, 10)
  await movePhoto(session, 20)
  assert.ok((await session.undo()).applied)
  online = true
  session.networkChanged()
  await untilSession(session, () => !session.snapshot().pendingCount)
  assert.ok((await session.undo()).applied)
  await flushSave(session)
  assert.equal(session.snapshot().base!.image.layers[0]!.offset_x, 0)
  for (const expected of [10, 20]) {
    assert.ok((await session.redo()).applied)
    await flushSave(session)
    assert.equal(session.snapshot().base!.image.layers[0]!.offset_x, expected)
  }
  session.dispose()
})

async function replacePixels(session: ImageSession, value: number, id = 'photo', expected?: string) {
  const bounds = { x: 0, y: 0, width: 1, height: 1 }
  const root = await session.stagePixels(bounds, [
    { tx: 0, ty: 0, width: 1, height: 1, pixels: Uint8Array.of(value, 0, 0, 255) },
  ])
  await session.commitOps({
    label: '变换', localEdit: true, operationID: crypto.randomUUID(),
    explicitExpected: expected ? { ['layer:' + id + ':pixels']: expected } : undefined,
    ops: [{ op: 'set_layer_pixels', id, manifest_root_id: root, pixel_bounds: bounds }],
  })
  return root
}

test('replacing the current upload aborts stale transfers, including an undo before publication', async () => {
  const doc = makeDoc('1', [makeLayer('photo', 1)])
  const starts: number[] = [], aborted: number[] = [], writes: string[] = []
  const second = Promise.withResolvers<void>()
  const session = new ImageSession({
    documentID: doc.id, accountID: 'a', clock: makeClock().clock,
    publishRaster: async (raster, signal) => {
      const value = raster.tiles[0]!.block.pixels![0]!
      starts.push(value)
      if (starts.length <= 2) {
        if (starts.length === 2) second.resolve()
        await new Promise<void>((_, reject) => signal.addEventListener('abort', () => {
          aborted.push(value)
          reject(signal.reason)
        }))
      }
      return { id: 'ready-' + value, manifest: sampleManifest('ready') }
    },
    transport: localTransport(doc, async (_, __, ___, body) => {
      writes.push(JSON.stringify(body.operations))
      return ack(writes.length + 1, 'layer:photo:pixels')
    }),
  })
  await session.start()
  await replacePixels(session, 10)
  await replacePixels(session, 20)
  await second.promise
  assert.ok((await session.undo()).applied)
  await untilSession(session, () => !session.snapshot().pendingCount)
  assert.deepEqual(aborted, [10, 20])
  assert.deepEqual(starts, [10, 20, 10])
  assert.equal(writes.length, 1)
  assert.match(writes[0]!, /ready-10/)
  assert.ok((await session.redo()).applied)
  await untilSession(session, () => !session.snapshot().pendingCount)
  assert.match(writes[1]!, /ready-20/)
  session.dispose()
})

test('reopen retains only the final pixels, preserving layer, structure and explicit expectation boundaries', async () => {
  const doc = makeDoc('1', [makeLayer('photo', 1), makeLayer('other', 2)])
  let online = false
  const clock = makeClock().clock
  clock.online = () => online
  let draft: import('../src/creative-image/state/localPixels.ts').PixelDraft | null = null
  const publishes: number[] = []
  let revision = 1
  const open = () => new ImageSession({
    documentID: doc.id, accountID: 'a', clock,
    draftStore: { read: async () => structuredClone(draft), write: async (_, data) => {
      draft = structuredClone({ ...data, retained: undefined })
    } },
    publishRaster: async (raster) => {
      const n = raster.tiles[0]!.block.pixels![0]!
      publishes.push(n)
      return { id: 'ready-' + n, manifest: sampleManifest('ready') }
    },
    transport: localTransport(doc, async (_, __, ___, body) => {
      const op = body.operations[0] as ImageOperation
      if (op.op === 'set_layer_pixels') return ack(++revision, 'layer:' + op.id + ':pixels')
      return ack(++revision, 'canvas')
    }),
  })
  const first = open()
  await first.start()
  const skipped = await replacePixels(first, 1)
  await replacePixels(first, 2)
  await replacePixels(first, 3, 'other')
  await replacePixels(first, 4, 'other', '1')
  await first.commitOps({ label: '裁切', ops: [{ op: 'resize_canvas', canvas: { ...doc.image.canvas, width: 512 } }] })
  await replacePixels(first, 5)
  await untilSession(first, () => !!first.snapshot().localSave?.durable)
  assert.equal(first.snapshot().pendingCount, 5)
  assert.doesNotMatch(JSON.stringify(draft), new RegExp(skipped))
  first.dispose()
  const next = open()
  await next.start()
  assert.equal(next.snapshot().canUndo, false)
  assert.equal(next.snapshot().pixelUsage.unique, 16)
  online = true
  next.networkChanged()
  await untilSession(next, () => !next.snapshot().pendingCount)
  assert.deepEqual(publishes, [2, 3, 4, 5])
  assert.equal(next.snapshot().base!.image.layers[0]!.manifest_root_id, 'ready-5')
  assert.equal(next.snapshot().canUndo, false)
  next.dispose()
})

test('pixel coalescing never rewrites a frozen command after a lost receipt', async () => {
  const doc = makeDoc('1', [makeLayer('photo', 1)])
  const { clock, flushTimers } = makeClock()
  const requests: string[] = []
  const uploads: number[] = []
  const session = new ImageSession({
    documentID: doc.id, accountID: 'a', clock,
    publishRaster: async (raster) => {
      const n = raster.tiles[0]!.block.pixels![0]!
      uploads.push(n)
      return { id: 'ready-' + n, manifest: sampleManifest('ready') }
    },
    transport: localTransport(doc, async (...args) => {
      requests.push(JSON.stringify(args.slice(0, 4)))
      if (requests.length === 1) throw new TypeError('Failed to fetch')
      return ack(requests.length, 'layer:photo:pixels')
    }),
  })
  await session.start()
  await replacePixels(session, 10)
  await untilSession(session, () => !!session.snapshot().localSave?.retryIn)
  await replacePixels(session, 20)
  await replacePixels(session, 30)
  flushTimers()
  await untilSession(session, () => !session.snapshot().pendingCount)
  assert.deepEqual(uploads, [10, 30])
  assert.equal(requests[0], requests[1])
  assert.equal(requests.length, 3)
  assert.doesNotMatch(requests.join(''), /local-/)
  assert.match(requests[2]!, /ready-30/)
  session.dispose()
})

test('a deduplicated return to the initial pixels skips a zero-diff command, retaining the middle step', async () => {
  const doc = makeDoc('1', [makeLayer('photo', 1, { manifest_root_id: 'ready-1',
    pixel_bounds: { x: 0, y: 0, width: 1, height: 1 } })])
  const clock = makeClock().clock
  let online = false, sends = 0
  clock.online = () => online
  const session = new ImageSession({
    documentID: doc.id, accountID: 'a', clock,
    draftStore: { read: async () => null, write: async () => {} },
    publishRaster: async (raster) => ({
      id: 'ready-' + raster.tiles[0]!.block.pixels![0], manifest: sampleManifest('ready'),
    }),
    transport: localTransport(doc, async () => ack(++sends + 1, 'layer:photo:pixels')),
  })
  await session.start()
  await replacePixels(session, 2)
  await replacePixels(session, 1)
  online = true
  session.networkChanged()
  await untilSession(session, () => !session.snapshot().pendingCount)
  assert.equal(sends, 0)
  assert.equal(session.snapshot().projected!.layers[0]!.manifest_root_id, 'ready-1')
  assert.ok((await session.undo()).applied)
  await flushSave(session)
  assert.equal(session.snapshot().base!.image.layers[0]!.manifest_root_id, 'ready-2')
  assert.equal(sends, 1)
  session.dispose()
})

test('the original of a later transform remains a required upload even if its standalone save is folded', async () => {
  const doc = makeDoc('1', [makeLayer('photo', 1)])
  const clock = makeClock().clock
  let online = false
  clock.online = () => online
  const uploads: number[] = [], sent: ImageOperation[][] = []
  const session = new ImageSession({
    documentID: doc.id, accountID: 'a', clock,
    draftStore: { read: async () => null, write: async () => {} },
    publishRaster: async (raster) => {
      const n = raster.tiles[0]!.block.pixels![0]!
      uploads.push(n)
      return { id: 'ready-' + n, manifest: sampleManifest('ready') }
    },
    transport: localTransport(doc, async (_, __, ___, body) => {
      sent.push(body.operations as ImageOperation[])
      return ack(sent.length + 1, 'layer:photo:pixels')
    }),
  })
  await session.start()
  const source = await replacePixels(session, 2)
  const bounds = { x: 0, y: 0, width: 1, height: 1 }
  const root = await session.stagePixels(bounds, [
    { tx: 0, ty: 0, width: 1, height: 1, pixels: Uint8Array.of(3, 0, 0, 255) },
  ])
  await session.commitOps({ label: '变换', ops: [{ op: 'set_layer_pixels', id: 'photo', manifest_root_id: root,
    pixel_bounds: bounds, transform_source: { manifest_root_id: source, pixel_bounds: bounds,
      scale_x: 0.6, scale_y: 0.6, rotation_rad: 0 } }] })
  online = true
  session.networkChanged()
  await untilSession(session, () => !session.snapshot().pendingCount)
  assert.equal(sent.length, 1)
  assert.deepEqual(uploads, [2, 3])
  assert.equal(session.snapshot().base!.image.layers[0]!.transform_source?.manifest_root_id, 'ready-2')
  assert.ok((await session.undo()).applied)
  assert.equal(session.snapshot().projected!.layers[0]!.manifest_root_id, 'ready-2')
  await flushSave(session)
  assert.equal(session.snapshot().base!.image.layers[0]!.manifest_root_id, 'ready-2')
  assert.equal(uploads.length, 2)
  assert.doesNotMatch(JSON.stringify(sent), /local-/)
  session.dispose()
})

test('online autosave journals immediately, waits 800ms from the last edit and caps a continuous burst at 10s', async () => {
  const doc = makeDoc('1', [makeLayer('photo', 1)])
  const { clock, advance } = makeClock()
  const writes: number[] = []
  let journal = ''
  const session = new ImageSession({
    documentID: doc.id, accountID: 'a', clock,
    draftStore: { read: async () => null, write: async (_, draft) => { journal = JSON.stringify(draft.commands) } },
    transport: localTransport(doc, async (_, __, ___, payload) => {
      assert.deepEqual(payload.expected, { 'layer:photo': String(writes.length + 1) })
      const op = payload.operations[0] as ImageOperation
      if (op.op !== 'update_layers') return assert.fail()
      writes.push(op.layers[0]!.offset_x!)
      return ack(writes.length + 1, 'layer:photo')
    }),
  })
  await session.start()
  await movePhoto(session, 10)
  advance(799)
  await movePhoto(session, 20)
  await untilSession(session, () => !!session.snapshot().localSave?.durable)
  assert.match(journal, /"offset_x":20/)
  assert.doesNotMatch(journal, /pending:|"offset_x":10/)
  assert.equal(session.snapshot().status.kind, 'saving')
  advance(799)
  assert.deepEqual(writes, [])
  advance(1)
  await untilSession(session, () => !session.hasUnsaved)
  assert.deepEqual(writes, [20])
  for (let x = 21; x <= 40; x++) {
    await movePhoto(session, x)
    advance(x === 40 ? 499 : 500)
  }
  assert.deepEqual(writes, [20])
  advance(1)
  await untilSession(session, () => !session.hasUnsaved)
  assert.deepEqual(writes, [20, 40])
  await movePhoto(session, 50)
  await movePhoto(session, 40)
  assert.equal(session.snapshot().status.kind, 'idle')
  advance(60_000)
  await untilSession(session, () => !session.hasUnsaved)
  assert.deepEqual(writes, [20, 40])
  assert.equal(journal, '[]')
  session.dispose()
})

test('delayed edits flush before structural changes and on detach, never overtaking an in-flight save', async () => {
  const doc = makeDoc('1', [makeLayer('photo', 1)])
  const { clock, advance } = makeClock()
  const sent = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const ops: string[] = []
  const session = new ImageSession({
    documentID: doc.id, accountID: 'a', clock,
    draftStore: { read: async () => null, write: async () => {} },
    transport: localTransport(doc, async (_, __, ___, body, keepalive) => {
      ops.push(body.operations[0]!.op)
      if (ops.length === 1) { sent.resolve(); await release.promise }
      if (ops.length === 2) return ack(3, 'layers', 'layer:new', 'layer:new:pixels')
      if (ops.length === 3) assert.equal(keepalive, true)
      return ack(ops.length + 1, 'layer:photo')
    }),
  })
  session.attach()
  await session.start()
  await movePhoto(session, 10)
  await session.commitOps({ label: '新建', ops: [{ op: 'add_layers', layers: [makeLayer('new', 2)] }] })
  await sent.promise
  await movePhoto(session, 20)
  await movePhoto(session, 30)
  assert.deepEqual(ops, ['update_layers'])
  release.resolve()
  await untilSession(session, () => session.snapshot().base?.revision === '3')
  assert.equal(session.snapshot().status.kind, 'saving')
  assert.equal(session.snapshot().projected!.layers[0]!.offset_x, 30)
  assert.deepEqual(ops, ['update_layers', 'add_layers'])
  session.detach()
  await untilSession(session, () => !session.hasUnsaved)
  advance(60_000)
  assert.deepEqual(ops, ['update_layers', 'add_layers', 'update_layers'])
  assert.equal(session.snapshot().base!.image.layers[0]!.offset_x, 30)
  assert.ok(session.isDisposed)
})

test('cold pixel history can undo and redo through a blocked receipt, then branch without publishing skipped results', async () => {
  const doc = makeDoc('1', [makeLayer('photo', 1)])
  const { clock, advance } = makeClock()
  const sent = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const uploads: number[] = [], saved: string[] = []
  const session = new ImageSession({
    documentID: doc.id, accountID: 'a', clock,
    draftStore: { read: async () => null, write: async (_, draft) => {
      assert.doesNotMatch(JSON.stringify(draft.commands), /pending:/)
    } },
    publishRaster: async (raster) => {
      const n = raster.tiles[0]!.block.pixels![0]!
      uploads.push(n)
      return { id: 'ready-' + n, manifest: sampleManifest('ready-' + n) }
    },
    transport: localTransport(doc, async (_, __, ___, body) => {
      const op = body.operations[0] as ImageOperation
      if (op.op !== 'set_layer_pixels') return assert.fail()
      assert.deepEqual(body.expected, { canvas: '1', 'layer:photo': '1', 'layer:photo:pixels': String(saved.length + 1) })
      saved.push(op.manifest_root_id)
      if (saved.length === 2) { sent.resolve(); await release.promise }
      return ack(saved.length + 1, 'layer:photo:pixels')
    }),
  })
  await session.start()
  const current = () => session.snapshot().projected!.layers[0]!.manifest_root_id
  const one = await replacePixels(session, 1)
  const two = await replacePixels(session, 2)
  const three = await replacePixels(session, 3)
  await replacePixels(session, 4)
  assert.deepEqual(uploads, [])
  advance(800)
  await untilSession(session, () => !session.hasUnsaved)
  assert.ok((await session.undo()).applied)
  assert.equal(current(), three)
  advance(800)
  await sent.promise
  assert.ok((await session.undo()).applied)
  assert.equal(current(), two)
  assert.ok((await session.undo()).applied)
  assert.equal(current(), one)
  assert.ok((await session.redo()).applied)
  assert.equal(current(), two)
  assert.ok((await session.undo()).applied)
  advance(800)
  assert.deepEqual(uploads, [4, 3])
  release.resolve()
  await untilSession(session, () => !session.hasUnsaved)
  assert.deepEqual(uploads, [4, 3, 1])
  assert.deepEqual(saved, ['ready-4', 'ready-3', 'ready-1'])
  assert.equal(current(), 'ready-1')
  assert.ok((await session.redo()).applied)
  assert.equal(current(), two)
  await replacePixels(session, 5)
  assert.equal(session.snapshot().canRedo, false)
  await flushSave(session)
  assert.deepEqual(uploads, [4, 3, 1, 5])
  assert.ok((await session.undo()).applied)
  assert.equal(current(), two)
  assert.ok((await session.undo()).applied)
  assert.equal(current(), 'ready-1')
  await flushSave(session)
  assert.deepEqual(uploads, [4, 3, 1, 5])
  session.dispose()
})

test('a rejected optimistic undo restores the blocked step before independent history', async () => {
  const doc = makeDoc('1', [makeLayer('photo', 1), makeLayer('other', 2)])
  let server = doc, sends = 0
  const session = new ImageSession({
    documentID: doc.id, accountID: 'a', clock: makeClock().clock,
    draftStore: { read: async () => null, write: async () => {} },
    transport: {
      ...localTransport(doc, async (_, __, ___, body) => {
        switch (++sends) {
          case 1: return ack(2, 'layer:other')
          case 2: return ack(3, 'layer:photo')
          case 3:
            assert.deepEqual(body.expected, { 'layer:photo': '3' })
            throw new ApiError(409, 'creative_document_conflict', '另一标签页已更新')
          default:
            assert.deepEqual(body.expected, { 'layer:other': '2' })
            return ack(5, 'layer:other')
        }
      }),
      readDocument: async () => server,
    },
  })
  await session.start()
  await movePhoto(session, 8, 'other')
  await flushSave(session)
  await movePhoto(session, 25)
  await flushSave(session)
  server = makeDoc('4', [makeLayer('photo', 1, { offset_x: 41 }), makeLayer('other', 2, { offset_x: 8 })],
    { 'layer:other': '2' })
  assert.ok((await session.undo()).applied)
  assert.equal(session.snapshot().projected!.layers[0]!.offset_x, 0)
  await flushSave(session)
  assert.match(session.snapshot().notice!, /未能撤销/)
  assert.equal(session.snapshot().canUndo, true)
  assert.deepEqual((await session.undo()).applied, false)
  assert.equal(sends, 3)
  assert.equal(session.keepHistoryStep('undo', session.snapshot().blockedHistory!.id), true)
  assert.equal(session.snapshot().canRedo, false)
  assert.equal(session.snapshot().projected!.layers[0]!.offset_x, 41)
  assert.ok((await session.undo()).applied)
  await flushSave(session)
  assert.deepEqual(session.snapshot().base!.image.layers.map((l) => l.offset_x), [41, 0])
  assert.equal(sends, 4)
  session.dispose()
})

test('undo through a frozen insertion, then redo the layer and its position without waiting for an ACK', async () => {
  const doc = makeDoc('1', [])
  const sent = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const requests: string[] = []
  const session = new ImageSession({
    documentID: doc.id, accountID: 'a', clock: makeClock().clock,
    draftStore: { read: async () => null, write: async () => {} },
    transport: localTransport(doc, async (_, __, ___, payload) => {
      requests.push(payload.operations[0]!.op)
      if (requests.length === 1) {
        sent.resolve()
        await release.promise
        return ack(2, 'layers', 'layer:photo', 'layer:photo:pixels')
      }
      assert.deepEqual(payload.expected, { 'layer:photo': '2' })
      return ack(3, 'layer:photo')
    }),
  })
  await session.start()
  await session.commitOps({ label: '置入', ops: [{ op: 'add_layers', layers: [makeLayer('photo', 1)] }] })
  await sent.promise
  await movePhoto(session, 12)
  assert.ok((await session.undo()).applied)
  assert.ok((await session.undo()).applied)
  assert.equal(session.snapshot().projected!.layers.length, 0)
  assert.ok((await session.redo()).applied)
  assert.ok((await session.redo()).applied)
  assert.equal(session.snapshot().projected!.layers[0]!.offset_x, 12)
  release.resolve()
  await flushSave(session)
  assert.deepEqual(requests, ['add_layers', 'update_layers'])
  assert.equal(session.snapshot().base!.image.layers[0]!.offset_x, 12)
  session.dispose()
})

test('a changed then restored local field is not automatically replayed', async () => {
  const doc = makeDoc('1', [makeLayer('photo', 1)])
  const restored = makeDoc('3', [makeLayer('photo', 1)])
  let calls = 0, reads = 0
  const session = new ImageSession({
    documentID: doc.id, accountID: 'a', clock: makeClock().clock,
    draftStore: { read: async () => null, write: async () => {} },
    transport: {
      ...localTransport(doc, async () => {
        calls++
        throw new ApiError(409, 'creative_document_conflict', '已更新')
      }),
      readDocument: async () => calls ? restored : doc,
      readRevisions: async () => ({ items: ['3', '2'].map(revision => ({
        revision, title: doc.title, changed_units: ['layer:photo'], removed_units: [], annotated_units: [],
        actor_kind: 'agent' as const, run_id: 'other', restored_from: null, created_at: doc.created_at,
      })), next_cursor: null }),
      readRevision: async (_, revision) => {
        reads++
        return { revision, view: { image_units: { 'layer:photo': { opacity: 0.25 } } } } as RevisionView
      },
    },
  })
  await session.start()
  await session.commitOps({ label: '透明度', ops: [{ op: 'update_layers', layers: [{ id: 'photo', opacity: 0.3 }] }] })
  session.flushPending()
  await untilSession(session, () => !!session.snapshot().localSave?.conflict)
  assert.equal(calls, 1)
  assert.equal(reads, 1)
  assert.equal(session.snapshot().projected?.layers[0]?.opacity, 0.3)
  session.dispose()
})

test('a successful disjoint rebase still breaks the undo chain across another tab’s change', async () => {
  const doc = makeDoc('1', [makeLayer('photo', 1)])
  let server = doc, sends = 0
  const session = new ImageSession({
    documentID: doc.id, accountID: 'a', clock: makeClock().clock,
    draftStore: { read: async () => null, write: async () => {} },
    transport: {
      ...localTransport(doc, async (_, __, ___, payload) => {
        sends++
        if (sends === 2) throw new ApiError(409, 'creative_document_conflict', '已更新')
        assert.deepEqual(payload.expected, { 'layer:photo': String(sends) })
        return ack(sends + 1, 'layer:photo')
      }),
      readDocument: async () => server,
    },
  })
  await session.start()
  await movePhoto(session, 10)
  await flushSave(session)
  server = makeDoc('3', [makeLayer('photo', 1, { offset_x: 41 })])
  await session.commitOps({ label: '透明度', ops: [{ op: 'update_layers', layers: [{ id: 'photo', opacity: 0.3 }] }] })
  await flushSave(session)
  assert.ok((await session.undo()).applied)
  assert.ok((await session.undo()).skipped)
  await flushSave(session)
  assert.equal(sends, 4)
  assert.equal(session.snapshot().base!.image.layers[0]!.offset_x, 41)
  assert.equal(session.snapshot().base!.image.layers[0]!.opacity, 1)
  session.dispose()
})

test('canceling a debounced change resumes a deferred remote invalidation even without a save receipt', async () => {
  const doc = makeDoc('1', [makeLayer('photo', 1)])
  const { clock, advance } = makeClock()
  let reads = 0
  const session = new ImageSession({
    documentID: doc.id, accountID: 'a', clock,
    draftStore: { read: async () => null, write: async () => {} },
    transport: {
      ...localTransport(doc, async () => assert.fail('no write after undo')),
      readRevisions: async () => { reads++; return { items: [], next_cursor: null } },
    },
  })
  await session.start()
  await movePhoto(session, 20)
  await session.syncFromServer()
  assert.equal(reads, 0)
  assert.ok((await session.undo()).applied)
  assert.equal(session.snapshot().pendingCount, 0)
  advance(800)
  assert.equal(reads, 1)
  session.dispose()
})

test('a recovered v3 draft shares one exact render with a concurrent pixel reader on reconnect', async () => {
  const photo = makeLayer('photo', 1)
  const doc = makeDoc('1', [photo])
  const { clock } = makeClock()
  let online = false
  clock.online = () => online
  const output = { x: 4, y: -3, width: 3, height: 1 }
  const root = 'local-v3', sourceRoot = photo.manifest_root_id!
  const scale = 3 / 512
  const draft: import('../src/creative-image/state/localPixels.ts').PixelDraft = {
    commands: [{ operationID: crypto.randomUUID(), createdAt: new Date().toISOString(), local: true, label: '变换',
      ops: [{ op: 'set_layer_pixels', id: photo.id, manifest_root_id: root, pixel_bounds: output, transform_source: {
        manifest_root_id: sourceRoot, pixel_bounds: photo.pixel_bounds, scale_x: scale, scale_y: scale, rotation_rad: 0 } }],
      isPixel: true, expected: { 'layer:photo:pixels': '1' }, beforeState: doc.image, state: 'pending' }],
    rasters: new Map([[root, { tiles: [], manifest: { ...sampleManifest(root), bounds: output, tiles: [] },
      deferred: { sourceRoot, offset_x: 0, offset_y: 0, output,
        transform: { tx: 1, ty: 0, pivotX: 0, pivotY: 0, scaleX: scale, scaleY: scale, rotationRad: 0 } } }]]),
  }
  const started = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>()
  const reads: number[] = [], published: number[] = []
  const session = new ImageSession({
    documentID: doc.id, accountID: 'a', clock,
    draftStore: { read: async () => draft, write: async () => {} },
    renderTransform: async (recipe) => {
      reads.push(recipe.output.width)
      started.resolve()
      await finish.promise
      return [{ tx: 0, ty: 0, ...recipe.output, pixels: new Uint8Array(4 * recipe.output.width) }]
    },
    publishRaster: async (raster) => {
      assert.ok(!raster.deferred)
      assert.equal(raster.tiles.length, 1)
      published.push(raster.manifest.bounds.width)
      return { id: 'remote-result', manifest: raster.manifest }
    },
    transport: localTransport(doc, async () => ack(2, 'layer:photo:pixels')),
  })
  await session.start()
  assert.deepEqual(reads, [])
  const layer = session.snapshot().projected!.layers[0]!
  const bound: string[] = []
  const strict = session.pixelsForRead([layer], (id) => bound.push(id))
  await started.promise
  online = true
  session.networkChanged()
  assert.deepEqual(reads, [3])
  assert.deepEqual(published, [])
  finish.resolve()
  const manifests = await strict
  await untilSession(session, () => !session.snapshot().pendingCount)
  assert.deepEqual(bound, manifests.get(layer.manifest_root_id!)!.tiles.map((slot) => slot.tile_id))
  assert.deepEqual(published, [3])
  assert.equal(session.renderedTransformCount, 1)
  session.dispose()
})

test('idle detach keeps the document through remount grace, then releases it without polling', async () => {
  const doc = makeDoc('1', [makeLayer('photo', 1)])
  const { clock, advance } = makeClock()
  const session = new ImageSession({
    accountID: 'a', documentID: doc.id, clock,
    transport: localTransport(doc, async () => assert.fail('no write')),
  })
  session.attach()
  await session.start()
  session.detach()
  advance(80)
  assert.equal(session.isDisposed, false)
  session.attach()
  advance(2000)
  assert.equal(session.isDisposed, false, 'cancel prior disposal when reopened')
  session.detach()
  advance(1201)
  assert.equal(session.isDisposed, true)
})

test('a confirmed edit retains its history position while the inverse is being saved, even after a lost response', async () => {
  const doc = makeDoc('1', [makeLayer('photo', 1)])
  const { clock, flushTimers } = makeClock()
  const commands: string[] = []
  const session = new ImageSession({
    documentID: doc.id, accountID: 'a', clock,
    draftStore: { read: async () => null, write: async () => {} },
    transport: localTransport(doc, async (...args) => {
      commands.push(JSON.stringify(args.slice(0, 4)))
      if (commands.length === 2) throw new TypeError('Failed to fetch')
      return ack(commands.length === 1 ? 2 : 3, 'layer:photo')
    }),
  })
  await session.start()
  await movePhoto(session, 25)
  await flushSave(session)
  const cursor = session.historyCursor()
  assert.ok(cursor)
  assert.ok((await session.undo()).applied)
  assert.equal(session.snapshot().projected!.layers[0]!.offset_x, 0)
  assert.equal(session.historyCursor(), cursor)
  session.flushPending()
  await untilSession(session, () => !!session.snapshot().localSave?.retryIn)
  assert.equal(session.historyCursor(), cursor)
  flushTimers()
  await untilSession(session, () => !session.hasUnsaved)
  assert.equal(commands.length, 3)
  assert.equal(commands[1], commands[2])
  assert.equal(session.historyCursor(), null)
  assert.equal(session.snapshot().canRedo, true)
  session.dispose()
})

test('rejected local mask undo/redo restores its selection or anchors a newer selection above the rejected step', async () => {
  for (const redo of [false, true]) for (const newer of [false, true]) {
    const doc = makeDoc('1', [makeLayer('photo', 1)])
    const mask = { enabled: true, density: 1, feather: 0, default_fill: 'white' as const }
    let server = doc, calls = 0
    const gate = Promise.withResolvers<void>()
    const session = new ImageSession({
      documentID: doc.id, accountID: 'a', clock: makeClock().clock,
      draftStore: { read: async () => null, write: async () => {} },
      transport: {
        ...localTransport(doc, async () => {
          if (++calls === 1) return ack(2, 'layers', 'layer:photo', 'layer:photo:mask')
          if (redo && calls === 2) return { ...ack(3, 'layers', 'layer:photo'), removed_units: ['layer:photo:mask'] }
          await gate.promise
          throw new ApiError(409, 'creative_document_conflict', '另一标签页已更新')
        }),
        readDocument: async () => server,
      },
    })
    await session.start()
    const sel = { width: 1024, height: 1024, tiles: new Map(), max: 255, background: 255, outline: '' }
    const rollbacks: unknown[] = []
    const stop = session.onSelectionRollback(s => rollbacks.push(s))
    session.recordSelection(null, sel)
    await session.commitOps({ label: '添加图层蒙版', ops: [{ op: 'set_layer_mask', id: 'photo', mask }], localEdit: true })
    session.pairSelection(sel, null)
    await flushSave(session)
    server = makeDoc('3', [makeLayer('photo', 1, { mask: { ...mask, density: 0.5 } })],
      { 'layer:photo:mask': '2', layers: '2', 'layer:photo:pixels': '1' })
    assert.equal((await session.stepHistory(false)).selection, sel)
    if (redo) {
      await flushSave(session)
      server = makeDoc('4', [makeLayer('photo', 1, { name: '用户改名' })], { layers: '3', 'layer:photo:pixels': '1' })
      assert.equal((await session.stepHistory(true)).selection, null)
    }
    const actual = redo ? sel : null
    const next = { ...sel, outline: 'new' }
    if (newer) session.recordSelection(redo ? null : sel, next)
    gate.resolve()
    await flushSave(session)
    assert.deepEqual(rollbacks, newer ? [] : [actual])
    assert.equal(session.canStepSelection(false), newer || redo)
    if (newer) {
      assert.equal((await session.stepHistory(false)).selection, actual)
      assert.equal((await session.stepHistory(true)).selection, next)
      assert.equal((await session.stepHistory(false)).selection, actual)
    }
    if (redo && newer) assert.equal((await session.stepHistory(true)).selection, next)
    assert.equal((await session.stepHistory(redo)).applied, false)
    assert.equal(calls, redo ? 3 : 2)
    stop()
    session.dispose()
  }
})

test('手动合并以真实相邻版本为准，回执重放不重复入栈，个人撤销仅还原合并前的 80%', async () => {
  const id = generateLayerID()
  const action = makeDoc('2', [makeLayer(id, 0, { opacity: .6 })])
  const before = makeDoc('3', [makeLayer(id, 0, { opacity: .8 })])
  const merged = makeDoc('4', [makeLayer(id, 0)])
  const ops: ImageOperation[][] = []
  let doc = action
  const transport: ImageSessionTransport = {
    async readDocument() { return doc },
    async readRevisions() { return { items: [], next_cursor: null } },
    async readRevision(_, revision) {
      assert.equal(revision, '3')
      return { ...before, view: { image: before.image }, changed_units: ['layer:' + id], annotated_units: [],
        removed_units: [], restored_from: null, actor_kind: 'photographer', run_id: null }
    },
    async batchGetManifests(ids) { return Object.fromEntries(ids.map(key => [key, sampleManifest(key)])) },
    async command(_id, _key, _date, payload) {
      ops.push(payload.operations as unknown as ImageOperation[])
      return { revision: String(4 + ops.length), changed_units: ['layer:' + id],
        annotated_units: [], removed_units: [], reset_required: false }
    },
  }
  const session = new ImageSession({ documentID: doc.id, accountID: 'acc_1', transport, clock: makeClock().clock })
  await session.start()
  doc = merged
  const receipt = { resolution_id: 'res', state: 'applied', at_revision: '2',
    previous_revision: '3', written_revision: '4', layer_id: id }
  await session.finishResolution(receipt)
  await session.finishResolution(receipt)
  assert.equal(session.snapshot().base?.image.layers[0]?.opacity, 1)
  assert.equal((await session.undo()).applied, true)
  assert.deepEqual(ops[0], [{ op: 'update_layers', layers: [{ id, opacity: .8 }] }])
  assert.equal((await session.undo()).applied, false)
  assert.equal((await session.redo()).applied, true)
  assert.deepEqual(ops[1], [{ op: 'update_layers', layers: [{ id, opacity: 1 }] }])
  session.dispose()
})

test('个人历史的重做指向原动作；合批内单手势不得指向整次修订', () => {
  const id = generateLayerID(), key = 'layer:' + id
  const entry = reviewHistoryEntry({ resolution_id: 'r', state: 'applied', at_revision: '1',
    layer_id: id, previous_revision: '1', written_revision: '2' },
  makeDoc('1', [makeLayer(id, 0, { opacity: .6 })]), makeDoc('2', [makeLayer(id, 0)]))
  const steps = new OwnUndoStack()
  steps.push(entry)
  steps.recordUndone(entry, 3, { [key]: '3' })
  const blocked = steps.plan('redo', { [key]: '4' })
  assert.ok(blocked.kind === 'blocked' && blocked.block.sourceRevision === '2')
  steps.clear()
  for (const gesture of ['a', 'b']) steps.push({ ...entry, id: gesture, sourceRevision: undefined,
    confirmedRevision: 0, localOnly: true, unitRevsAfter: { [key]: 'pending:a' } })
  steps.markSharedBatch('pending:a')
  steps.settleBatch('pending:a', { [key]: '5' }, '5')
  const batch = steps.plan('undo', { [key]: '6' })
  assert.ok(batch.kind === 'blocked' && batch.block.sourceRevision === undefined)
})

test('局部合并与另存分别恢复原像素、移除副本，不回退其他手绘', () => {
  const id = generateLayerID()
  const a = makeLayer(id, 0), b = makeLayer(id, 0, { manifest_root_id: 'replacement' })
  const result = { resolution_id: 'r', state: 'applied', at_revision: '1', layer_id: id,
    previous_revision: '1', written_revision: '2' }
  const pixel = reviewHistoryEntry(result, makeDoc('1', [a]), makeDoc('2', [b]))
  assert.deepEqual(pixel.unitRevsAfter, { ['layer:' + id + ':pixels']: '2' })
  const undo = pixel.inverseOps[0]!
  assert.ok(undo.op === 'set_layer_pixels' && undo.manifest_root_id === a.manifest_root_id)
  const other = makeLayer(generateLayerID(), 1, { visible: false })
  const copy = reviewHistoryEntry({ ...result, layer_id: other.id, state: 'copied' },
    makeDoc('1', [a]), makeDoc('2', [a, other]))
  assert.deepEqual(copy.inverseOps, [{ op: 'remove_layers', ids: [other.id] }])
  assert.deepEqual(Object.keys(copy.unitRevsAfter).sort(), ['layer:' + other.id, 'layer:' + other.id + ':pixels', 'layers'])
})

test('助手等待目标保存回执，独立图层可先发，等待能取消且不影响保存', async () => {
  const { confirmedImageContext, refreshQueuedImage } = await import('../src/creative-canvas/editor/imageComposer.ts')
  const { messageSteps } = await import('../src/creative-canvas/editor/agentState.ts')
  const a = generateLayerID(), b = generateLayerID()
  const doc = makeDoc('2', [makeLayer(a, 0), makeLayer(b, 1)])
  let acknowledge!: () => void
  const receipt = new Promise<void>(ok => { acknowledge = ok })
  const transport: ImageSessionTransport = {
    async readDocument() { return doc },
    async readRevisions() { return { items: [], next_cursor: null } },
    async readRevision() { throw new Error('unused') },
    async batchGetManifests(ids) { return Object.fromEntries(ids.map(id => [id, sampleManifest(id)])) },
    async command() {
      await receipt
      return { revision: '3', changed_units: ['layer:' + a], removed_units: [], annotated_units: [], reset_required: false }
    },
  }
  const session = new ImageSession({ accountID: 'acc_1', documentID: doc.id, transport, clock: makeClock().clock })
  await session.start()
  const update = session.commitOps({ label: '描光', ops: [{ op: 'update_layers', layers: [{ id: a, opacity: 0.5 }] }] })
  const signal = new AbortController().signal
  const targets = [a, a]
  let ready = false
  const pending = confirmedImageContext(session, targets, 'image', signal).then(context => {
    ready = true
    return context
  })
  targets.splice(0, 2, b)
  const early = await confirmedImageContext(session, [b], 'image', signal)
  assert.deepEqual(early, { document_id: doc.id, revision: '2', layer_ids: [b], target: 'image' })
  const cancelled = new AbortController()
  const aborted = confirmedImageContext(session, [a], 'image', cancelled.signal)
  cancelled.abort()
  await assert.rejects(aborted, { name: 'AbortError' })
  assert.equal(ready, false)
  acknowledge()
  await update
  const image = await pending
  assert.deepEqual(image, { document_id: doc.id, revision: '3', layer_ids: [a], target: 'image' })
  await assert.rejects(confirmedImageContext(session, [a], 'mask', signal))
  await assert.rejects(confirmedImageContext(session, ['gone'], 'image', signal))
  const queued = { ...image, revision: '2' }
  assert.deepEqual(await refreshQueuedImage(session, queued, signal), image)
  const selection_bounds = { x: 4, y: 5, width: 10, height: 12 }
  await assert.rejects(refreshQueuedImage(session, { ...queued, selection_bounds, selection_snapshot: 'expired' }, signal))
  const hinted = { ...image, selection_bounds }
  assert.deepEqual(await refreshQueuedImage(session, hinted, signal), hinted)
  assert.deepEqual(await refreshQueuedImage(session, { ...queued, selection_bounds }, signal), image)
  for (const binding of [{ selection_input_id: 'sel' }, { resolution_id: 'res' }]) {
    await assert.rejects(refreshQueuedImage(session, { ...queued, ...binding }, signal))
    assert.deepEqual(await refreshQueuedImage(session, { ...image, ...binding }, signal), { ...image, ...binding })
  }
  await assert.rejects(refreshQueuedImage(session, { ...queued, document_id: 'other' }, signal))
  await assert.rejects(refreshQueuedImage(session, { ...queued, layer_ids: ['gone'] }, signal))
  const send = { model: 'text', segments: [], scene: null, image: { ...image, selection_input_id: 'input_id' } }
  const request = messageSteps('c', send)[0]!
  assert.deepEqual(request.payload, {
    model_key: 'text', instruction: { schema_version: 1, instruction_segments: [] }, image_context: send.image,
  })
  session.dispose()
})

test('冲突副本重做只恢复已发布的结构，不重新提交绘画来源', async () => {
  const a = makeLayer(generateLayerID(), 0)
  const b = makeLayer(generateLayerID(), 1, { visible: false,
    paint_source: { source_id: 'original', params: {}, clean: true } })
  let doc = makeDoc('1', [a])
  const sent: unknown[] = []
  const session = new ImageSession({ documentID: doc.id, accountID: 'acc_1', clock: makeClock().clock, transport: {
    async readDocument() { return doc },
    async readRevisions() { return { items: [], next_cursor: null } },
    async readRevision() { throw new Error('unexpected read') },
    async batchGetManifests(ids) { return Object.fromEntries(ids.map(key => [key, sampleManifest(key)])) },
    async command(_id, _key, _date, payload) {
      sent.push(payload.operations)
      const removed = sent.length % 2 === 1
      const units = ['layer:' + b.id, 'layer:' + b.id + ':pixels']
      doc = makeDoc(String(2 + sent.length), removed ? [a] : [a, b])
      return { revision: doc.revision, changed_units: removed ? ['layers'] : ['layers', ...units],
        removed_units: removed ? units : [], annotated_units: [], reset_required: false }
    },
  } })
  await session.start()
  doc = makeDoc('2', [a, b])
  await session.finishResolution({ resolution_id: 'res', state: 'copied', at_revision: '1',
    previous_revision: '1', written_revision: '2', layer_id: b.id })
  for (let i = 0; i < 2; i++) {
    assert.ok((await session.undo()).applied)
    assert.ok((await session.redo()).applied)
    assert.deepEqual(sent.at(-1), [{ op: 'restore_units', from_revision: '2', units: ['layers'] }])
    assert.deepEqual(session.snapshot().projected?.layers.at(-1)?.paint_source, b.paint_source)
  }
  session.dispose()
})

test('取消尚未发出的撤销时，保留在途来源并忽略相邻操作的版本', () => {
  const id = generateLayerID(), key = 'layer:' + id
  const entry = reviewHistoryEntry({ resolution_id: 'r', state: 'applied', at_revision: '1',
    layer_id: id, previous_revision: '1', written_revision: '2' },
  makeDoc('1', [makeLayer(id, 0, { opacity: .6 })]), makeDoc('2', [makeLayer(id, 0)]))
  const steps = new OwnUndoStack()
  steps.push(entry)
  steps.recordUndone(entry, 0, { [key]: 'pending:undo' })
  const redo = steps.plan('redo', { [key]: 'pending:undo' })
  assert.ok(redo.kind === 'apply')
  steps.recordRedone(redo.entry, 0, { [key]: 'pending:redo' })
  steps.settleBatch('pending:redo', { [key]: 'pending:undo' })
  steps.recordOwnRevision(5)
  steps.settleBatch('pending:undo', { [key]: '5' }, '5')
  const restored = steps.plan('undo', { [key]: '5' })
  assert.ok(restored.kind === 'apply')
  assert.equal(restored.entry.historyRevision, '5')
})

test('保存回执前撤销再重做，净变化为零仍保留上一笔的历史来源', async () => {
  const doc = makeDoc('1', [makeLayer('photo', 1)])
  const { clock, advance } = makeClock()
  const sent = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const sources: (string | undefined)[] = []
  const session = new ImageSession({
    documentID: doc.id, accountID: 'a', clock,
    draftStore: { read: async () => null, write: async () => {} },
    publishRaster: async () => ({ id: 'ready-1', manifest: sampleManifest('ready-1') }),
    transport: localTransport(doc, async (_, __, ___, body) => {
      sources.push(body.history_source_revision)
      if (sources.length === 1) { sent.resolve(); await release.promise }
      return ack(sources.length + 1, 'layer:photo:pixels')
    }),
  })
  await session.start()
  await replacePixels(session, 1)
  advance(800)
  await sent.promise
  assert.ok((await session.undo()).applied)
  assert.ok((await session.redo()).applied)
  release.resolve()
  await flushSave(session)
  assert.ok((await session.undo()).applied)
  await flushSave(session)
  assert.deepEqual(sources, [undefined, '2'])
  session.dispose()
})

test('核对丢失的素材回执不会越过较新的移动或丢掉重做', async () => {
  for (const timing of ['lost', 'lostThenUndo', 'pending', 'delayedSuccess']) {
    const undoMove = timing === 'lostThenUndo'
    const pending = timing === 'pending' || timing === 'delayedSuccess'
    const reply = Promise.withResolvers<void>()
    const layer = makeLayer(generateLayerID(), 0)
    const initial = { ...makeDoc('2', [layer]), image_materials_enabled: true }
    const key = 'cg:materials', id = crypto.randomUUID()
    const item = { name: '剑柄', description: '', content_revision_id: 'ccrv_a' }
    const material: ImageDocument = {
      ...initial, revision: '3', unit_revs: { ...initial.unit_revs, [key]: '3' },
      image: { ...initial.image, composition: { version: 1, materials: { [id]: item } } },
    }
    let first = '', stage = 2
    const transport = localTransport(initial, async (_doc, operation, _time, body) => {
      if (!first) {
        first = operation
        stage = 3
        if (pending) await reply.promise
        if (timing !== 'delayedSuccess') throw new TypeError('Failed to fetch')
      }
      const retry = first === operation
      if (retry) assert.equal(body.operations[0]?.op, 'put_image_material')
      return { revision: retry ? '3' : String(++stage),
        changed_units: [retry ? key : 'layer:' + layer.id], annotated_units: [], removed_units: [], reset_required: false }
    })
    transport.readDocument = async () => stage === 2 ? initial : material
    transport.readRevisions = async () => ({
      items: stage === 3 ? [{ title: initial.title, actor_kind: 'photographer', run_id: null, revision: '3',
        restored_from: null, changed_units: [key], removed_units: [], annotated_units: [], created_at: initial.created_at }] : [],
      next_cursor: null,
    })
    const session = new ImageSession({ documentID: initial.id, accountID: 'acc', transport, clock: makeClock().clock })
    await session.start()
    const saving = session.commitMaterials({ op: 'put_image_material',
      entries: [{ ...item, entry_id: id, intent: 'add' }] }, '收录', undefined)
    if (!pending) await assert.rejects(saving, /核对/)
    await session.syncFromServer()
    assert.equal(session.snapshot().base?.revision, '3')
    await session.commitOps({ label: '移动', localEdit: pending, ops: [{ op: 'update_layers', layers: [{ id: layer.id, offset_x: 12 }] }] })
    const movement = session.historyCursor()
    if (pending) {
      reply.resolve()
      if (timing === 'delayedSuccess') await saving
      else await assert.rejects(saving, /核对/)
      session.flushPending()
      await untilSession(session, () => session.snapshot().base?.revision === '4')
    }
    if (undoMove) assert.ok((await session.undo()).applied)
    await session.retryMaterialReceipt()
    assert.equal(session.snapshot().base?.revision, String(stage))
    if (undoMove) assert.ok((await session.redo()).applied)
    assert.equal(session.historyCursor(), movement)
    assert.ok((await session.undo()).applied)
    assert.equal(session.historyCursor(), first)
    session.dispose()
  }
})

test('素材撤销和重做回执迟到时只结算原位置', () => {
  const units = { 'cg:materials': '3' }
  const material = { material: true, id: 'keep', label: '收录', confirmedRevision: 3,
    unitRevsAfter: units, unitRevsBefore: {}, inverseOps: [], forwardOps: [], isPixelUndo: false }
  const later = { ...material, material: false, id: 'move', confirmedRevision: 6, unitRevsAfter: { layer: '6' } }
  for (const undo of [true, false]) {
    const stack = new OwnUndoStack()
    stack.push({ ...material })
    const step = stack.plan('undo', units)
    assert.ok(step.kind === 'apply')
    if (!undo) stack.recordUndone(step.entry, 4, { 'cg:materials': '4' })
    const target = stack.plan(undo ? 'undo' : 'redo', units)
    assert.ok(target.kind === 'apply')
    stack.holdMaterialPosition()
    stack.push(later)
    stack.settleMaterial(target.entry, 5, { 'cg:materials': '5' }, undo)
    assert.equal(stack.cursor, 'move')
    stack.recordUndone(later, 7, { layer: '7' })
    assert.equal(stack.cursor, undo ? null : 'keep')
    assert.equal(stack.canRedo, true)
  }
})

for (const loss of ['回读失败', '连续丢失回执'] as const) {
  test('导入图层组' + loss + '后核对同一操作，撤销和重做各一次', async () => {
    const group = makeLayer(generateLayerID(), 0, {
      kind: 'group', manifest_root_id: undefined, pixel_bounds: { x: 0, y: 0, width: 0, height: 0 },
    })
    const layers = [group, makeLayer(generateLayerID(), 0, { parent_id: group.id })]
    let head = makeDoc('1', [])
    let failRead = false
    const writes = new Map<string, { body: string; receipt: CommandReceipt }>()
    const attempts: string[] = []
    const transport: ImageSessionTransport = {
      async readDocument() {
        if (failRead) {
          failRead = false
          throw new TypeError('Failed to fetch')
        }
        return head
      },
      async readRevisions() { return { items: [], next_cursor: null, reset_required: true } },
      async readRevision() { throw new Error('不需要历史快照') },
      async batchGetManifests(ids) { return Object.fromEntries(ids.map(id => [id, sampleManifest(id)])) },
      async command(_doc, id, created, payload) {
        attempts.push(id)
        const body = JSON.stringify([created, payload])
        const prior = writes.get(id)
        if (prior) assert.equal(prior.body, body)
        else {
          const revision = String(writes.size + 2)
          const operation = payload.operations[0]!
          if (!writes.size) assert.equal(operation.op, 'import_layered_asset')
          else {
            assert.equal(operation.op, 'restore_units')
            assert.equal(payload.history_source_revision, head.revision)
            assert.equal(operation.from_revision, String(Number(head.revision) - 1))
          }
          head = makeDoc(revision, revision === '3' ? [] : layers)
          const receipt = { revision, reset_required: true, changed_units: [], removed_units: [], annotated_units: [] }
          writes.set(id, { body, receipt })
          failRead = loss === '回读失败'
        }
        if (loss === '连续丢失回执' && attempts.filter(key => key === id).length <= 2)
          throw new TypeError('Failed to fetch')
        return writes.get(id)!.receipt
      },
    }
    const { clock } = makeClock()
    const session = new ImageSession({ documentID: head.id, accountID: 'acc_1', transport, clock })
    const asset = { id: 'ccas_1', title: '光效', revision: '1', content_revision_id: 'ccrv_1', kind: 'layered_image' } as Parameters<ImageSession['importLayeredAsset']>[0]
    try {
      await session.start()
      await session.importLayeredAsset(asset)
      assert.ok(session.snapshot().layerGroupPending)
      await assert.rejects(session.importLayeredAsset(asset))
      await session.syncFromServer()
      assert.equal(session.snapshot().base?.revision, '2')
      assert.equal(session.snapshot().canUndo, true)
      assert.equal(session.snapshot().layerGroupPending, undefined)
      await session.undo()
      await session.syncFromServer()
      assert.equal(session.snapshot().base?.image.layers.length, 0)
      assert.equal(session.snapshot().canRedo, true)
      await session.redo()
      await session.syncFromServer()
      assert.equal(session.snapshot().base?.image.layers.length, 2)
      assert.equal(session.snapshot().canUndo, true)
      assert.equal(writes.size, 3)
      assert.equal(attempts.length, loss === '回读失败' ? 3 : 9)
    } finally {
      session.dispose()
    }
  })
}
