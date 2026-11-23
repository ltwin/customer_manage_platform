import test from 'node:test'
import assert from 'node:assert/strict'
import type { CommandReceipt, SceneDocument, SceneObject } from '../src/creative-scene/api.ts'
import { clearPoses, type SceneState } from '../src/creative-scene/state/apply.ts'
import { SceneSession, type Clock, type Transport } from '../src/creative-scene/state/sync.ts'
import { UndoStack } from '../src/creative-scene/state/undo.ts'

// scene-pose-mode task 5.1: a model change's receipt clears poses
// (poses_cleared, Epic 修订 v11) in the confirmed projection, and the undo
// and redo steps are made from it: Cmd+Z brings back the model and its pose,
// redo takes them off again (AC-9).

const her = `sobj_${'2'.padStart(21, '0')}`
const tilted = [0.258819, 0, 0, 0.965926]
const keysOf = (...frames: number[]) => ({ keys: frames.map((frame) => ({ frame, value: tilted, interp: 'linear' as const })) })
const body: SceneObject = {
  id: her,
  kind: 'model_instance',
  name: '角色',
  parent_id: null,
  order: 1,
  transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
  visible: true,
  locked: false,
  model: { content_revision_id: 'ccrv_mixamo' },
  pose: { head: { rotation: tilted }, 'node:7': { rotation: tilted } },
  animation: { 'pose.node:7.rotation': keysOf(0, 10), 'transform.position': { keys: [{ frame: 0, value: [0, 0, 0], interp: 'linear' }, { frame: 10, value: [1, 0, 0], interp: 'linear' }] } },
} as SceneObject

const clock: Clock = { now: () => 0, setTimeout: () => 0, clearTimeout: () => {}, online: () => true, hidden: () => false }

async function started() {
  const doc: SceneDocument = {
    id: 'cwdoc_1',
    type_key: 'scene',
    title: '场景',
    revision: '3',
    content_revision_id: 'ccrv_1',
    unit_revs: { meta: '1', environment: '1', render: '1', timeline: '1', objects: '3', [`object:${her}`]: '3', [`object:${her}:content`]: '3' },
    trashed_at: null,
    created_at: '',
    updated_at: '',
    scene: {
      environment: { sky: { kind: 'procedural', sun_elevation_deg: 35, sun_azimuth_deg: 135, turbidity: 3 }, ambient: { color: '#ffffff', intensity: 0.4 }, fog: null },
      render: { mode: 'clay' },
      timeline: { fps: 24, markers: [] },
      objects: [body],
    },
    models: {},
  }
  const sent: { payload: { operations: { op: string; units?: string[]; drop_incompatible_pose?: boolean }[] }; resolve(r: CommandReceipt): void }[] = []
  const transport: Transport = {
    read: () => Promise.resolve(structuredClone(doc)),
    command: (_doc, _intent, payload) => new Promise<CommandReceipt>((resolve) => void sent.push({ payload: payload as (typeof sent)[number]['payload'], resolve })),
  }
  const session = new SceneSession('cwdoc_1', transport, clock)
  await session.start()
  const undo = new UndoStack(session)
  const confirm = async (revision: number, extra: Partial<CommandReceipt> = {}) => {
    sent.at(-1)!.resolve({ revision: String(revision), changed_units: [`object:${her}:content`], annotated_units: [], removed_units: [], reset_required: false, ...extra })
    await new Promise((r) => setImmediate(r))
  }
  const object = () => session.state.view!.scene.objects[0]
  const base = () => session.state.base!.scene.objects[0]
  return { session, undo, sent, confirm, object, base }
}

const cleared = [
  { object_id: her, key: 'node:7' },
  { object_id: her, key: 'pose.node:7.rotation' },
]

test('the receipt’s poses_cleared comes off the confirmed projection; Cmd+Z brings the model and pose back, redo takes them off again', async () => {
  const { session, undo, sent, confirm, object, base } = await started()
  session.edit([{ op: 'set_instance_model', object_id: her, model: { builtin: 'body_female@1' }, scope: 'this', drop_incompatible_pose: true }], '替换模型')
  assert.equal(sent.at(-1)!.payload.operations[0].drop_incompatible_pose, true)
  // Until the receipt the projection keeps what the server may take off.
  assert.ok(object().pose?.['node:7'])
  await confirm(4, { poses_cleared: cleared })
  for (const [what, o] of [['view', object()], ['base', base()]] as const) {
    assert.deepEqual(o.model, { builtin: 'body_female@1' }, what)
    assert.deepEqual(o.pose, { head: { rotation: tilted } }, `${what}: the node key gone, the head kept`)
    assert.deepEqual(Object.keys(o.animation ?? {}), ['transform.position'], `${what}: the bone channel gone, the move kept`)
  }

  assert.equal(undo.undo(), 'sent')
  assert.equal(sent.at(-1)!.payload.operations[0].op, 'restore_units')
  assert.deepEqual(object().model, body.model, 'the old model at once')
  assert.deepEqual(object().pose, body.pose, 'and its pose')
  assert.deepEqual(object().animation, body.animation, 'and its channels')
  await confirm(5)

  assert.equal(undo.redo(), 'sent')
  assert.deepEqual(object().model, { builtin: 'body_female@1' })
  assert.deepEqual(object().pose, { head: { rotation: tilted } }, 'redo takes the node key off at once, as the server holds it')
  assert.equal(object().animation?.['pose.node:7.rotation'], undefined)
})

test('clearing poses: a pose key or a bone channel by its path; a pose or animation left empty goes', () => {
  const s: SceneState = { title: '', scene: { environment: {} as SceneState['scene']['environment'], render: { mode: 'clay' }, timeline: { fps: 24, markers: [] }, objects: [{ ...body, animation: { 'pose.node:7.rotation': keysOf(0) } }] } }
  const o = clearPoses(s, [...cleared, { object_id: her, key: 'head' }]).scene.objects[0]
  assert.equal(o.pose, undefined)
  assert.equal(o.animation, undefined)
  assert.equal(clearPoses(s, []), s)
})
