import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { Object3D, Quaternion, Vector3 } from 'three'
import { ApiError } from '../src/api/transport.ts'
import { applyEvent, fromSnapshot, mergeSnapshot, newerTask, type AgentBlock, type ToolTask } from '../src/creative-canvas/editor/agentBlocks.ts'
import { forgetRuns, useAgentRuns } from '../src/creative-canvas/editor/agentRuns.ts'
import {
  extractRunEvidence, finishedDetail, getRestoredRevisions, outcomeText, recordRestoredRevisions,
  resolveEntryLocation, restoreScopeInfo, submitBatches, subscribeRestoredRevisions, type Detail,
} from '../src/creative-canvas/editor/agentScene.ts'
import type { AgentRun } from '../src/creative-canvas/editor/agentState.ts'
import { AgentActivity, editedGlobalUnits, editedTargetsFromKeys, highlightedUnits, recentMs, revisionUnits } from '../src/creative-scene/agentActivity.ts'
import { clearSceneAgentBridge, sceneAgentBridge, setSceneAgentBridge, type OpenSceneBridge } from '../src/creative-scene/agentBridge.ts'
import type { RestoreBatch, RevisionItem, RunChange } from '../src/creative-scene/api.ts'
import { escapeTarget, handleKey, lookup, type KeyLike } from '../src/creative-scene/input/keymap.ts'
import { resolveWorkspaceLayout } from '../src/creative-scene/layout.ts'
import { clampHipsPosition, eulerDegToQuat, formatDeg, quatToEulerDeg } from '../src/creative-scene/pose/euler.ts'
import { clearLivePose, livePose, setLivePose, withLive } from '../src/creative-scene/pose/live.ts'
import { activeBone, canIKFor, invertBones, poseCapabilities } from '../src/creative-scene/pose/state.ts'
import type { Posable } from '../src/creative-scene/rig/pose.ts'
import { SCENE_TARGET } from '../src/creative-scene/timeline/channels.ts'

const doc = 'cwdoc_mode'
const otherDoc = 'cwdoc_other'
const hero = 'sobj_hero'
const light = 'sobj_light'
const arm = 'pose.leftUpperArm.rotation'
const intensity = 'light.intensity'
const at = '2026-11-26T00:00:00Z'
const markers = [
  { id: 'shot1', frame: 0, name: '分镜 1', cameraID: 'cam1' },
  { id: 'shot2', frame: 30, name: '分镜 2', cameraID: 'cam2' },
  { id: 'shot3', frame: 60, name: '分镜 3', cameraID: 'cam3' },
]

function sameRotation(actual: readonly number[], expected: readonly number[], tolerance = 1e-9) {
  // q and -q are the same rotation. Compare components after aligning signs
  // so the tolerance still has meaning very close to the singularity.
  const sign = actual.reduce((dot, v, i) => dot + v * expected[i], 0) < 0 ? -1 : 1
  assert.ok(Math.hypot(...actual.map((v, i) => sign * v - expected[i])) < tolerance,
    `rotation ${actual} differs from ${expected}`)
}

test('relative XYZ survives large angles; one decimal is display precision only', () => {
  for (const xyz of [[12.345678, -23.456789, 37.891234], [530.15, 124.125, -487.5], [-181, -270, 359.9], [28, 90, -16], [28, -90, -16]]) {
    const q = eulerDegToQuat(xyz)
    sameRotation(eulerDegToQuat(quatToEulerDeg(q)), q)
    sameRotation(eulerDegToQuat(quatToEulerDeg(q.map((v) => -v))), q)
  }
  assert.equal(formatDeg(-0), '0.0')
  assert.equal(formatDeg(-0.031), '0.0')
  assert.equal(formatDeg(12.345678), '12.3')
  const q = eulerDegToQuat([12.345678, 0, 0])
  assert.ok(Math.abs(quatToEulerDeg(q)[0] - 12.345678) < 1e-10)
  assert.notDeepEqual(q, eulerDegToQuat([12.3, 0, 0]))
  assert.deepEqual(clampHipsPosition([-101, 100.01, 0.123456]), [-100, 100, 0.123456])
  assert.deepEqual(clampHipsPosition([100, -100, 0]), [100, -100, 0])
})

for (const sign of [-1, 1]) {
  test(`single-axis edits close to ${sign * 90}° preserve the other axes`, () => {
    for (const y of [89.9, 89.9999, 89.999999]) {
      const xyz = [27.654321, sign * y, -38.125678]
      const q = new Quaternion().fromArray(eulerDegToQuat(xyz))
      const baseline = quatToEulerDeg(q.toArray())
      assert.ok(q.angleTo(new Quaternion().fromArray(eulerDegToQuat(baseline))) < 1e-5)
      for (const axis of [0, 1, 2]) {
        // Use the locally held Euler triple through the crossing, as PosePanel does.
        let previous = eulerDegToQuat(baseline)
        for (const delta of [0.002, 0.005, 0.01]) {
          const next = baseline.map((value, i) => value + (i === axis ? sign * delta : 0))
          const q = eulerDegToQuat(next)
          sameRotation(q, eulerDegToQuat(xyz.map((value, i) => value + (i === axis ? sign * delta : 0))), 3e-8)
          assert.ok(new Quaternion().fromArray(q).angleTo(new Quaternion().fromArray(previous)) < 0.0001)
          previous = q
        }
      }
    }
  })
}

test('extreme XYZ singularities round-trip within 1e-5 radians', () => {
  for (const xyz of [[-110, 89.9999999999999, -115], [110, -89.9999999999999, 115]]) {
    const q = eulerDegToQuat(xyz)
    const roundTrip = eulerDegToQuat(quatToEulerDeg(q))
    assert.ok(new Quaternion().fromArray(q).angleTo(new Quaternion().fromArray(roundTrip)) < 1e-5, `XYZ ${xyz}`)
  }
})

test('live pose replacement and cleanup are scoped to the current owner and object', (t) => {
  const owners = ['pose-panel:hips', 'npanel:hips', 'viewport:modal']
  t.after(() => owners.forEach(clearLivePose))
  const base = { hips: { rotation: [0, 0, 0, 1], position: [0, 0, 0] } }
  for (const [i, owner] of owners.entries()) {
    const pose = { hips: { position: [i + 1, 0, 0] } }
    setLivePose(owner, hero, pose)
    for (const stale of owners.filter((other) => other !== owner)) clearLivePose(stale)
    const live = livePose.getState()
    assert.deepEqual(live, { owner, objectID: hero, pose })
    assert.deepEqual(withLive(base, hero, live), { hips: { ...base.hips, ...pose.hips } })
    assert.equal(withLive(base, light, live), base)
  }
  clearLivePose('viewport:modal')
  assert.equal(livePose.getState(), null)
})

test('invert bones complements eligible keys, keeps mode metadata and chooses the last remaining key', () => {
  const keys = ['hips', 'leftUpperArm', 'leftHand']
  const pm = { objectID: hero, selected: [] as string[], model: 'model', ik: { leftHand: ['leftUpperArm'] } }
  assert.deepEqual(invertBones(pm, keys), { ...pm, selected: keys })
  const partial = invertBones({ ...pm, selected: ['leftUpperArm'] }, keys)
  assert.deepEqual(partial, { ...pm, selected: ['hips', 'leftHand'] })
  assert.equal(activeBone(partial), 'leftHand')
  assert.equal(activeBone(invertBones({ ...pm, selected: keys }, keys)), null)
  assert.deepEqual(invertBones({ ...pm, selected: ['other'] }, keys).selected, keys)
})

function rig(keys: readonly string[], humanoid = true, constrained: number[] = []): Posable {
  const root = new Object3D()
  const nodes = new Map(keys.map((_, index) => [index, new Object3D()]))
  root.add(...nodes.values())
  return {
    instance: { root, nodes, skinned: [] },
    skeleton: { fingerprint: 'test', joints: keys.map((name, node) => ({ name, node, parent: null })) },
    mapping: humanoid ? Object.fromEntries(keys.map((key, index) => [key, nodes.get(index)])) : {},
    prepared: humanoid ? { facing: new Quaternion(), tPose: new Map(), corrected: {}, restQ: new Map(), hipsRest: new Vector3(), legLengthM: null } : null,
    constraints: [], constrained: new Set(constrained), rest: new Map(),
  }
}

test('pose capabilities distinguish missing limbs, hips, node rigs and clipboard compatibility', () => {
  const bones = ['hips', ...['left', 'right'].flatMap((side) => ['UpperArm', 'LowerArm', 'Hand', 'UpperLeg', 'LowerLeg', 'Foot'].map((part) => side + part))]
  const complete = rig(bones)
  assert.deepEqual(poseCapabilities(complete, true), {
    hasEditableBones: true, canIK: true, canHips: true, canMirror: true,
    ikReason: undefined, hipsReason: undefined, mirrorReason: undefined,
  })
  assert.match(poseCapabilities(complete, false).mirrorReason ?? '', /剪贴板/)
  const missingArm = rig(bones.filter((key) => key !== 'leftLowerArm'))
  assert.equal(canIKFor(missingArm, 'leftHand'), false)
  assert.equal(canIKFor(missingArm, 'rightHand'), true)
  assert.equal(poseCapabilities(missingArm, true).canIK, true)
  const noHips = poseCapabilities(rig(bones.slice(1)), true)
  assert.equal(noHips.canIK, true)
  assert.equal(noHips.canHips, false)
  assert.match(noHips.hipsReason ?? '', /骨盆/)
  const robot = poseCapabilities(rig(['joint'], false), true)
  assert.deepEqual([robot.hasEditableBones, robot.canIK, robot.canHips, robot.canMirror], [true, false, false, false])
  assert.match(robot.ikReason ?? '', /IK 链/)
  assert.match(robot.mirrorReason ?? '', /标准人形/)
  assert.equal(poseCapabilities(rig(['helper'], false, [0]), false).hasEditableBones, false)
  assert.equal(poseCapabilities(undefined, false).hasEditableBones, false)
})

const key = (code: string, extra: Partial<KeyLike> = {}): KeyLike => ({
  code, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...extra,
})

test('N has one action per hold and respects typing; Mod+I inverts in pose on both platforms', () => {
  const actions: string[] = []
  const consumed: string[] = []
  for (const repeat of [false, true, true]) {
    assert.equal(handleKey({
      ...key('KeyN', { repeat }), preventDefault: () => consumed.push('default'),
      stopPropagation: () => consumed.push('propagation'),
    }, 'pose', true, (action) => actions.push(action)), true)
  }
  assert.deepEqual(actions, ['toggle-npanel'])
  assert.equal(consumed.length, 6)
  for (const target of [{ tagName: 'INPUT' }, { tagName: 'TEXTAREA' }, { isContentEditable: true }]) {
    assert.equal(lookup(key('KeyN', { target }), 'pose', true), null)
  }
  assert.equal(lookup(key('KeyN', { isComposing: true }), 'idle', false), null)
  assert.equal(lookup(key('KeyI', { metaKey: true }), 'pose', true)?.action, 'select-invert')
  assert.equal(lookup(key('KeyI', { ctrlKey: true }), 'pose', false)?.action, 'select-invert')
  assert.equal(lookup(key('KeyI'), 'pose', false)?.action, 'insert-keyframe')
})

test('Esc consumes one layer and the shortcut sheet places pose between face and timeline', () => {
  const state = { modal: true, playing: true, menu: true, preview: true, npanel: true, selection: true }
  const layers = [
    ['modal', 'cancel-modal'], ['playing', 'stop-playback'], ['menu', 'close-menu'],
    ['preview', 'exit-preview'], ['npanel', 'close-npanel'], ['selection', 'deselect'],
  ] as const
  for (const [layer, action] of layers) {
    assert.equal(escapeTarget(state), action)
    state[layer] = false
  }
  assert.equal(escapeTarget(state), 'none')
  assert.equal(lookup(key('Escape', { target: { tagName: 'TEXTAREA' } }), 'preview', false), null)
  const sheet = readFileSync(new URL('../src/creative-scene/panels/ShortcutSheet.tsx', import.meta.url), 'utf8')
  assert.match(sheet, /const order[^\n]*'面编辑', '姿态模式', '时间线'/)
  assert.match(sheet, /order\.map\(\(group\)/)
})

test('the narrow layout moves an enabled toolbar to the overflow and respects a manually hidden toolbar', () => {
  const narrow = { windowWidth: 1024, sidebarWant: true, leftWidthWant: 280, agentWant: true, drawerKind: null } as const
  const layout = resolveWorkspaceLayout({ ...narrow, toolbarWant: true })
  assert.equal(layout.tpanelWidth, 0)
  assert.equal(layout.tpanelAutoCollapsed, true)
  assert.equal(resolveWorkspaceLayout({ ...narrow, toolbarWant: false }).tpanelAutoCollapsed, false)
})

test('assistant global unit highlights include annotations and expire at 60 seconds', async (t) => {
  const revision: RevisionItem = {
    revision: '2', actor_kind: 'agent', run_id: 'run', restored_from: null, title: '', created_at: at,
    changed_units: ['environment', 'objects', `object:${hero}:content`],
    annotated_units: ['render', 'timeline', 'environment', `object:${light}`], removed_units: [],
  }
  assert.deepEqual(revisionUnits(revision), ['environment', 'render', 'timeline'])
  let now = Date.parse(at)
  const timers = new Map<() => void, number>()
  const activity = new AgentActivity(doc, {
    now: () => now, listJobs: async () => [], readRevisions: async () => [revision],
    subscribe: () => () => {},
    after: (ms, fn) => {
      timers.set(fn, now + ms)
      return () => { timers.delete(fn) }
    },
  })
  t.after(activity.start())
  await new Promise<void>((resolve) => setImmediate(resolve))
  function advance(ms: number) {
    now += ms
    for (const [fn, due] of [...timers]) {
      if (due > now) continue
      timers.delete(fn)
      fn()
    }
  }
  advance(recentMs - 1)
  assert.deepEqual([...highlightedUnits(activity.store.getState())], ['environment', 'render', 'timeline'])
  advance(1)
  assert.equal(highlightedUnits(activity.store.getState()).size, 0)
})

test('edit operations and writeKeys targets identify the global units that need a soft notice', () => {
  assert.deepEqual(editedGlobalUnits([
    { op: 'set_environment' }, { op: 'set_render' }, { op: 'set_timeline' },
    { op: 'restore_units', units: ['environment', 'timeline', `object:${hero}`, 'objects'] },
    { op: 'update_objects', updates: [{ object_id: hero }] },
  ]), ['environment', 'render', 'timeline'])
  assert.deepEqual(editedGlobalUnits([{ op: 'restore_units', units: ['render', 'objects'] }]), ['render'])
  assert.deepEqual(editedTargetsFromKeys([hero, SCENE_TARGET, hero], ['environment.ambient.intensity', 'render.exposure_ev', arm, 'unknown']), {
    objects: [hero], units: ['environment', 'render'],
  })
  assert.deepEqual(editedTargetsFromKeys([hero], ['environment.ambient.intensity']), { objects: [hero], units: [] })
})

type Receipt = { block: AgentBlock; detail: Detail }
function receipt(id: string, args: Detail['arguments'], result: unknown, options: { tool?: string; state?: string; task?: ToolTask } = {}): Receipt {
  const tool = options.tool ?? 'edit_scene'
  return {
    block: {
      id, run_id: 'mode_run', ordinal: '1', revision: '2', payload_version: 1, hidden: false, type: 'tool',
      state: options.state ?? 'succeeded', started_at: at, finished_at: at,
      payload: { tool_key: tool, ...(options.task ? { task: options.task } : {}) },
    },
    detail: { block_id: id, step_id: `step_${id}`, tool_key: tool, arguments: args, result: JSON.stringify(result) },
  }
}

function snapshot(blocks: AgentBlock[], seq: number, state: AgentRun['state']): AgentRun {
  return {
    id: 'mode_run', kind: 'chat', conversation_id: 'conv', canvas_id: 'canvas',
    trigger_message_id: 'message', egress_consent_id: 'consent', model_key: 'model',
    state, settlement_state: 'settled', limits_version: '1', revision: '2',
    last_event_seq: String(seq), snapshot_seq: String(seq), pruned_through_seq: '0',
    deadline_at: at, created_at: at, blocks,
  }
}

function evidenceFor(receipts: Receipt[], revisions: string[], documentID = doc) {
  const final = receipts.map(({ block }, index) => ({ ...block, ordinal: String(index + 1) }))
  const details = new Map(receipts.map(({ block, detail }) => [block.id, detail]))
  let view = fromSnapshot(snapshot([], 0, 'running'))
  let seq = 0
  const event = (type: string, payload: Record<string, unknown>) => {
    const next = applyEvent(view, { type, payload, schema_version: 1, run_id: 'mode_run', seq: String(++seq), created_at: at })
    assert.notEqual(typeof next, 'string')
    if (typeof next === 'string') throw new Error(next)
    view = next
  }
  for (const block of final) {
    const running = { ...block, state: 'running', revision: '1' }
    delete running.finished_at
    event('block.created', running)
    event('block.updated', { block_id: block.id, revision: block.revision, state: block.state, finished_at: at })
  }
  event('run.state_changed', { state: 'succeeded' })
  assert.equal(view.run.state, 'succeeded')
  const reloaded = fromSnapshot(JSON.parse(JSON.stringify(snapshot(final, seq, 'succeeded'))))
  assert.deepEqual(view.blocks, reloaded.blocks)
  const live = extractRunEvidence(view.blocks, details, documentID, revisions)
  assert.deepEqual(live, extractRunEvidence(reloaded.blocks, details, documentID, revisions))
  return live
}

const entry = (target: RunChange['target'], extra: Partial<RunChange> = {}): RunChange =>
  ({ target, name: '主角', change: 'modified', restore: null, blocked: null, ...extra })
const objectEntry = (id = hero) => entry({ kind: 'object', object_id: id })
const unitEntry = (unit: string) => entry({ kind: 'unit', unit })
const update = (id: string, fields: Record<string, unknown>) => ({ op: 'update_objects', updates: [{ object_id: id, ...fields }] })
const armShot = update(hero, { pose: { leftUpperArm: { rotation: [0, 0, 0, 1] } } })
const lightShot = update(light, { light: { intensity: 6 } })
const keys = (path: string, ...frames: number[]) => frames.map((frame) => ({ path, frame, value: 1 }))
const edit = (id: string, operations: unknown[], args: Detail['arguments'] = {}, result: unknown = { written_revision: 5 }) =>
  receipt(id, { document_id: doc, operations, ...args }, result)

const cases = [
  { name: 'single-frame bone (new args.frame)', receipts: [edit('arm-f', [armShot], { frame: 30 })], id: hero, level: 'L1', auto: 30, frames: [30], paths: [arm] },
  { name: 'single-frame light (new args.frame)', receipts: [edit('light-f', [lightShot], { frame: 30 })], id: light, level: 'L1', auto: 30, frames: [30], paths: [intensity] },
  { name: 'single-shot bone (legacy args.shot)', receipts: [edit('arm', [armShot], { shot: 'shot2' })], id: hero, level: 'L1', auto: 30, frames: [30], paths: [arm], shot: 'shot2' },
  { name: 'single-shot light (legacy args.shot)', receipts: [edit('light', [lightShot], { shot: 'shot2' })], id: light, level: 'L1', auto: 30, frames: [30], paths: [intensity], shot: 'shot2' },
  { name: 'multi-frame light', receipts: [edit('light-many', [update(light, { animation: { set: keys(intensity, 60, 30) } })])], id: light, level: 'L2', auto: null, frames: [30, 60], paths: [intensity] },
  { name: 'global rename plus bone key', receipts: [edit('renamed', [update(hero, { name: '改名', animation: { set: keys(arm, 30) } })])], id: hero, level: 'L2', auto: null, frames: [30], paths: [arm] },
  { name: 'channel clear plus bone key', receipts: [edit('clear', [update(hero, { animation: { clear: [arm], set: keys(arm, 30) } })])], id: hero, level: 'L2', auto: null, frames: [30], paths: [arm] },
  { name: 'deleted shot', receipts: [edit('deleted-shot', [armShot], { shot: 'gone' })], id: hero, level: 'L2', auto: null, frames: [], paths: [arm] },
  { name: 'conflict then retry', receipts: [
    receipt('failed', { document_id: doc, operations: [armShot], shot: 'shot3' }, { written_revision: 5 }, { state: 'failed' }),
    edit('conflict', [update(hero, { name: '不应采信' })], {}, { status: 'conflict', written_revision: 5 }),
    edit('retry', [armShot], { shot: 'shot2' }),
  ], id: hero, level: 'L1', auto: 30, frames: [30], paths: [arm], shot: 'shot2' },
]

for (const c of cases) {
  test(`SSE and reload agree on ${c.name}`, () => {
    const evidence = evidenceFor(c.receipts, ['5'])
    assert.equal(evidence.get(c.id)?.incomplete, false)
    const resolved = resolveEntryLocation(objectEntry(c.id), evidence, markers)
    assert.deepEqual([resolved.level, resolved.autoFrame, resolved.autoShotID, resolved.frames, resolved.paths],
      [c.level, c.auto, c.shot ?? null, c.frames, c.paths])
    assert.deepEqual(resolved.bones, c.id === hero ? ['leftUpperArm'] : [])
  })
}

test('a truncated result keeps the authoritative list and makes all location evidence provisional', () => {
  const truncated = edit('long', [armShot], { shot: 'shot2' }, {
    success: true, item_id: 'tool_result', byte_size: 64000, read_tool: 'read_result', preview: '{…',
  })
  const evidence = evidenceFor([truncated], ['5'])
  assert.equal(evidence.get(hero)?.incomplete, true)
  const entries = [objectEntry(), objectEntry(light)] // The server can list a target missing from the preview.
  assert.deepEqual(entries.map((item) => resolveEntryLocation(item, evidence, markers).level), ['L2', 'L2'])
  assert.deepEqual(resolveEntryLocation(entries[0], evidence, markers).frames, [30])
  assert.equal(resolveEntryLocation(entries[0], evidence, markers).autoFrame, null)
})

test('foreground write_model requires succeeded with a numeric written_revision', () => {
  function model(id: string, result: unknown) {
    return receipt(id, { document_id: doc, target: { replace: { object_id: hero } } }, result, { tool: 'write_model' })
  }
  const ok = evidenceFor([model('front-ok', { status: 'succeeded', written_revision: 5 })], ['5'])
  assert.deepEqual(ok.get(hero), { ops: [{ scope: 'global', touchedData: true }], incomplete: false })
  assert.equal(resolveEntryLocation(objectEntry(), ok, markers).level, 'L2')
  for (const [i, result] of [
    { status: 'succeeded', revision: 5 }, { status: 'succeeded', written_revision: '5' },
    { status: 'running', written_revision: 5 }, { status: 'conflict', written_revision: 5 },
    { written_revision: 5 }, { status: 'succeeded', written_revision: 6 },
  ].entries()) {
    assert.equal(evidenceFor([model(`front-invalid-${i}`, result)], ['5']).size, 0)
  }
})

test('a late background write upgrades the task projection and detail cache, including after reload', async () => {
  const running: ToolTask = {
    handle: 'cctask_bake', revision: '1', state: 'running', mode: 'background', run_id: 'mode_run',
    tool_key: 'write_model', tool_step_id: 'bake',
  }
  const original = receipt('bake', { document_id: doc }, { task_handle: running.handle, state: 'running' }, { tool: 'write_model', task: running })
  const success: ToolTask = {
    ...running, revision: '2', state: 'succeeded', finished_at: at,
    result: { written_revision: 5, object_ids: [hero] },
  }
  const done = { ...original.block, payload: { ...original.block.payload, task: success } }
  let reads = 0
  let release!: (detail: Detail) => void
  const firstRead = new Promise<Detail>((resolve) => { release = resolve })
  const read = async <T,>(path: string): Promise<T> => {
    assert.equal(path, '/agent-runs/mode_run/blocks/bake/detail')
    return (reads++ === 0 ? await firstRead : original.detail) as T
  }
  const pending = finishedDetail(original.block, read)
  assert.equal(finishedDetail(original.block, read), pending)
  const finished = finishedDetail(done, read)
  assert.notEqual(finished, pending)
  assert.equal(finishedDetail(done, read), finished)
  const detail = await finished
  release(original.detail)
  assert.equal(await pending, detail)
  assert.equal(reads, 2)
  assert.equal(newerTask(success, running), success)
  const live = mergeSnapshot(fromSnapshot(snapshot([original.block], 4, 'succeeded')), snapshot([done], 4, 'succeeded'))
  const stale = mergeSnapshot(live, snapshot([original.block], 4, 'succeeded'))
  assert.deepEqual(stale.blocks, [done])
  const expected = evidenceFor([{ block: done, detail }], ['5'])
  assert.deepEqual(expected.get(hero), { ops: [{ scope: 'global', touchedData: true }], incomplete: false })
  assert.deepEqual(extractRunEvidence(stale.blocks, new Map([['bake', detail]]), doc, ['5']), expected)
  for (const state of ['running', 'failed', 'cancelled', 'expired'] as const) {
    const block = { ...done, payload: { ...done.payload, task: { ...success, state } } }
    assert.equal(evidenceFor([{ block, detail }], ['5']).size, 0, state)
  }
})

test('revert_run uses restored targets only, and cannot auto-jump a partially reverted target', () => {
  const revert = [{ op: 'revert_run', run_id: 'prior_run' }]
  assert.equal(evidenceFor([edit('zero', revert, {}, { restored_count: 0, restored: [] })], []).size, 0)
  const evidence = evidenceFor([
    edit('wrote-arm', [armShot], { shot: 'shot2' }, { written_revision: 4 }),
    edit('partial', revert, {}, {
      written_revision: 5, restored_count: 2, restored: [{ object_id: hero }, { unit: 'render' }], skipped: [{ object_id: light }],
    }),
  ], ['4', '5'])
  assert.deepEqual(evidence.get(hero)?.ops.map(({ scope }) => scope), ['shot', 'revert'])
  assert.deepEqual(evidence.get('render')?.ops, [{ scope: 'revert' }])
  assert.equal(evidence.has(light), false)
  assert.equal(resolveEntryLocation(objectEntry(), evidence, markers).autoFrame, null)
})

test('one run can write the same object ID in two documents with independent evidence', () => {
  const writes = [
    edit('doc-a', [armShot], { shot: 'shot2' }),
    edit('doc-b', [update(hero, { animation: { set: keys(intensity, 60) } })], { document_id: otherDoc }),
  ]
  const a = resolveEntryLocation(objectEntry(), evidenceFor(writes, ['5']), markers)
  const b = resolveEntryLocation(objectEntry(), evidenceFor(writes, ['5'], otherDoc), markers)
  assert.deepEqual([a.level, a.autoFrame, a.paths], ['L1', 30, [arm]])
  assert.deepEqual([b.level, b.autoFrame, b.paths], ['L1', 60, [intensity]])
})

test('missing detail in another document does not downgrade a fully covered document', () => {
  const a = edit('doc-a', [armShot], { shot: 'shot2' })
  const b = edit('doc-b', [lightShot], { document_id: otherDoc, shot: 'shot3' }, { written_revision: 6 })
  const details = new Map([[a.block.id, a.detail]])
  const extract = (revisions: string[]) => extractRunEvidence([a.block, b.block], details, doc, revisions)
  const covered = resolveEntryLocation(objectEntry(), extract(['5']), markers)
  assert.deepEqual([covered.level, covered.autoFrame], ['L1', 30])
  for (const revisions of [['5', '6'], []]) {
    const uncovered = resolveEntryLocation(objectEntry(), extract(revisions), markers)
    assert.deepEqual([uncovered.level, uncovered.autoFrame], ['L2', null])
  }
  details.set(b.block.id, { ...b.detail, arguments: { ...b.detail.arguments, document_id: doc }, result: '' })
  assert.equal(extract(['5']).get(hero)?.incomplete, true, 'unreadable receipt in the current document')
})

test('pure bookmark shot ops only attribute to timeline without polluting object or global frame locating', () => {
  const environment = { op: 'set_environment', animation: { set: keys('environment.ambient.intensity', 30) } }
  const render = { op: 'set_render', animation: { set: keys('render.exposure_ev', 30) } }
  const direct = edit('direct', [update(hero, { animation: { set: keys(arm, 30) } }),
    update(light, { animation: { set: keys(intensity, 30) } }), environment, render], {}, { written_revision: 4 })
  for (const op of [
    { op: 'remove_shot', id: 'shot3' },
    { op: 'update_shot', id: 'shot3', frame: 72 },
    { op: 'add_shot', frame: 72, camera_object_id: 'cam1' },
  ]) {
    const writes = (receipt: Record<string, unknown>) => evidenceFor([direct, edit('shot', [op], {}, {
      written_revision: 5, ...receipt,
    })], ['4', '5'])
    const pure = writes({})
    const resolve = (entry: RunChange, evidence = pure) => resolveEntryLocation(entry, evidence, markers)
    // Pure bookmark writes never touch objects, environment, or render: all keep L1/L3 autoFrame=30.
    assert.deepEqual([resolve(objectEntry()).level, resolve(objectEntry()).autoFrame], ['L1', 30])
    assert.deepEqual([resolve(objectEntry(light)).level, resolve(objectEntry(light)).autoFrame], ['L1', 30])
    for (const unit of ['environment', 'render']) assert.equal(resolve(unitEntry(unit)).autoFrame, 30)
    // Legacy historical receipts that still report changed_objects continue to degrade those targets safely.
    const legacy = writes({ changed_objects: [hero], changed_count: 1 })
    assert.deepEqual([resolve(objectEntry(), legacy).level, resolve(objectEntry(), legacy).autoFrame], ['L2', null])
    assert.equal(resolve(objectEntry(light), legacy).level, 'L1')
    const truncated = writes({ changed_objects: [hero], changed_count: 2 })
    assert.deepEqual([resolve(objectEntry(light), truncated).level, resolve(objectEntry(light), truncated).autoFrame], ['L2', null])
  }
  // Top-level numeric frame on edit_scene also enables L3 single-frame auto-jump for environment and render.
  const framedGlobals = evidenceFor([edit('framed-globals', [
    { op: 'set_environment', environment: { ambient: { intensity: 0.9 } } },
    { op: 'set_render', render: { exposure_ev: 1.5 } },
  ], { frame: 30 })], ['5'])
  assert.deepEqual([resolveEntryLocation(unitEntry('environment'), framedGlobals, markers).level, resolveEntryLocation(unitEntry('environment'), framedGlobals, markers).autoFrame], ['L3', 30])
  assert.deepEqual([resolveEntryLocation(unitEntry('render'), framedGlobals, markers).level, resolveEntryLocation(unitEntry('render'), framedGlobals, markers).autoFrame], ['L3', 30])
})

test('set_timeline does not mark sibling targets incomplete, and only_in_shot add_objects marks touchedData', () => {
  const rim = 'sobj_rim'
  const writes = [
    edit('arm', [armShot], { shot: 'shot2' }, { written_revision: 4 }),
    edit('add-and-range', [
      { op: 'add_objects', objects: [{ id: rim, kind: 'light', only_in_shot: true }] },
      { op: 'set_timeline', timeline: { range: { start: 0, end: 60 } } },
    ], { shot: 'shot2' }, { written_revision: 5, added_object_ids: [rim] }),
  ]
  const ev = evidenceFor(writes, ['4', '5'])
  assert.equal(ev.get(hero)?.incomplete, false)
  const heroLoc = resolveEntryLocation(objectEntry(hero), ev, markers)
  assert.deepEqual([heroLoc.level, heroLoc.autoFrame], ['L1', 30])
  const rimLoc = resolveEntryLocation(objectEntry(rim, 'added'), ev, markers)
  assert.deepEqual([rimLoc.level, rimLoc.autoFrame, rimLoc.touchedData], ['L1', 30, true])
  const tlLoc = resolveEntryLocation({ target: { kind: 'unit', unit: 'timeline' }, name: '时间线', change: 'modified', restore: null, blocked: null }, ev, markers)
  assert.deepEqual([tlLoc.level, tlLoc.autoFrame], ['L3', null])
})

test('global entries resolve to L3 with only exact single-frame evidence eligible for a jump', () => {
  const ambient = 'environment.ambient.intensity'
  const exposure = 'render.exposure_ev'
  const evidence = evidenceFor([edit('globals', [
    { op: 'set_environment', animation: { set: keys(ambient, 30) } },
    { op: 'set_render', animation: { set: keys(exposure, 30, 60) } },
    { op: 'update_shot', id: 'shot2' },
  ])], ['5'])
  const resolve = (unit: string, source = evidence) => resolveEntryLocation(unitEntry(unit), source, markers)
  assert.deepEqual([resolve('environment').level, resolve('environment').autoFrame, resolve('environment').paths], ['L3', 30, [ambient]])
  assert.deepEqual([resolve('render').level, resolve('render').autoFrame, resolve('render').frames], ['L3', null, [30, 60]])
  assert.deepEqual([resolve('timeline').level, resolve('timeline').autoFrame, resolve('timeline').autoShotID], ['L3', 30, 'shot2'])
  const mixed = evidenceFor([edit('mixed-global', [{ op: 'set_environment', environment: { sky: {} }, animation: { set: keys(ambient, 30) } }])], ['5'])
  assert.deepEqual([resolve('environment', mixed).level, resolve('environment', mixed).autoFrame], ['L3', null])
  for (const unit of ['objects', 'future_unit']) {
    assert.deepEqual([resolve(unit).level, resolve(unit).autoFrame, resolve(unit).frames], ['none', null, []])
  }
})

test('restore scope reflects the actual unit, operation and source revision', () => {
  const placement = `object:${hero}`
  const content = `${placement}:content`
  const restore = (units: string[]): RestoreBatch => ({ units, from_revision: '7', expected: {} })
  const objectCases = [
    ['added', [placement, content], '移除新增物件', /移除本轮新增.*第 7 版.*物件列表/, true],
    ['removed', [placement, content], '加回被删物件', /加回本轮删除.*第 7 版/, false],
    ['modified', [placement], '摆放与名称/变换动画', /名称、显隐\/锁定与变换\/可见性动画.*第 7 版/, false],
    ['modified', [content], '完整内容单元', /全部骨骼姿态\/动画.*第 7 版/, false],
    ['modified', [placement, content], '摆放与名称/变换动画、完整内容单元', /摆放.*全部骨骼姿态.*第 7 版/, false],
  ] as const
  for (const [change, units, label, detail, destructive] of objectCases) {
    const scope = restoreScopeInfo({ ...objectEntry(), change, restore: restore([...units]) })
    assert.deepEqual([scope.shortLabel, scope.destructive], [label, destructive])
    assert.match(scope.detail, detail)
  }
  for (const [unit, label] of [['environment', '世界环境与动画'], ['render', '渲染设置与动画'], ['timeline', '整个时间线']]) {
    const scope = restoreScopeInfo({ ...unitEntry(unit), restore: restore([unit]) })
    assert.equal(scope.shortLabel, label)
    assert.match(scope.detail, /第 7 版/)
    if (unit === 'timeline') assert.match(scope.detail, /分镜、帧率与播放区间/)
  }
  assert.match(restoreScopeInfo(unitEntry('objects')).detail, /层级调整暂不支持逐项恢复/)
  assert.deepEqual(restoreScopeInfo({
    ...objectEntry(), blocked: { reason: 'changed_by_others', actor_kind: 'photographer', revision: '9' },
  }), { shortLabel: '', detail: '之后你又改过（第 9 版）', destructive: false })
})

test('restoration receipts survive subscriber remount and clear with the workspace run store', (t) => {
  t.after(forgetRuns)
  const view = fromSnapshot(snapshot([], 0, 'succeeded'))
  useAgentRuns.setState({ runs: { [view.run.id]: view } })
  let firstNotifications = 0
  const unmount = subscribeRestoredRevisions(() => firstNotifications++)
  recordRestoredRevisions(doc, view.run.id, ['8'])
  unmount()
  let remountNotifications = 0
  t.after(subscribeRestoredRevisions(() => remountNotifications++))
  assert.deepEqual([...getRestoredRevisions(doc, view.run.id)], ['8'])
  recordRestoredRevisions(doc, view.run.id, ['8', '9'])
  recordRestoredRevisions(otherDoc, view.run.id, ['10'])
  assert.deepEqual([...getRestoredRevisions(doc, view.run.id)], ['8', '9'])
  assert.deepEqual([...getRestoredRevisions(otherDoc, view.run.id)], ['10'])
  assert.equal(getRestoredRevisions(doc, 'other_run').size, 0)
  forgetRuns()
  assert.equal(firstNotifications, 1)
  assert.equal(remountNotifications, 3)
  assert.equal(getRestoredRevisions(doc, view.run.id).size, 0)
  assert.equal(getRestoredRevisions(otherDoc, view.run.id).size, 0)
})

test('sequential restore reports the first write and stops after the second batch conflicts', async () => {
  const batches = ['1', '2', '3'].map((from_revision) => ({ from_revision, units: [`object:${hero}`], expected: {} }))
  let releaseFirst!: (value: { revision: string }) => void
  const first = new Promise<{ revision: string }>((resolve) => { releaseFirst = resolve })
  const sent: RestoreBatch[] = []
  const result = submitBatches(batches, async (batch) => {
    sent.push(batch)
    if (sent.length === 1) return first
    throw new ApiError(409, 'creative_document_conflict', '文档已被修改')
  })
  assert.deepEqual(sent, batches.slice(0, 1))
  releaseFirst({ revision: '11' })
  const outcome = await result
  assert.deepEqual(sent, batches.slice(0, 2))
  assert.deepEqual(outcome, { written: ['11'], total: 3, conflict: true, error: null })
  assert.equal(outcomeText(outcome), '撤销了一部分：其余的地方刚被修改，没有覆盖，清单已重新读取')
})

test('late bridge cleanup cannot clear a newer instance of the same or a different document', (t) => {
  const bridge = (documentID: string, instanceID: string): OpenSceneBridge => ({
    instanceID, documentID, markers, revision: '5', compare: null, compareLoading: null,
    locate() {}, toggleCompare() {}, afterRestore() {},
  })
  const first = bridge(doc, 'old')
  const next = bridge(doc, 'new')
  const other = bridge(otherDoc, 'new')
  t.after(() => { for (const item of [first, next, other]) clearSceneAgentBridge(item.documentID, item.instanceID) })
  setSceneAgentBridge(first)
  setSceneAgentBridge(next)
  clearSceneAgentBridge(doc, first.instanceID)
  clearSceneAgentBridge(otherDoc, next.instanceID)
  assert.equal(sceneAgentBridge.getState(), next)
  setSceneAgentBridge(other)
  clearSceneAgentBridge(doc, next.instanceID)
  assert.equal(sceneAgentBridge.getState(), other)
  clearSceneAgentBridge(otherDoc, other.instanceID)
  assert.equal(sceneAgentBridge.getState(), null)
})
