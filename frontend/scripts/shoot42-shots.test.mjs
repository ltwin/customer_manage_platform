import test from 'node:test'
import assert from 'node:assert/strict'
import { address, assertTarget, sceneKey, fromDocument } from '../src/creative-scene/shots/address.ts'
import { photoEdits, fromViewport } from '../src/creative-scene/shots/photoEdits.ts'
import { rememberWorkspace, resumeWorkspace } from '../src/creative-scene/shots/workspace.ts'
import { viewKey } from '../src/creative-scene/viewState.ts'
import { routeEdit } from '../src/creative-scene/timeline/keys.ts'
import { SceneSession, sessionFor } from '../src/creative-scene/state/sync.ts'
import { UndoStack } from '../src/creative-scene/state/undo.ts'
import { applyOps } from '../src/creative-scene/state/apply.ts'

const id = 'cwdoc_shared'
const A = { id: 'cshot_01234567-89ab-cdef-0123-456789abcdef', generation: 1 }
const B = { ...A, id: 'cshot_12345678-89ab-cdef-0123-456789abcdef' }
const lamp = 'sobj_000000000000000000001'
const unit = 'object:' + lamp + ':content'
const identity = { position: [0, 1, 2], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }
function doc(shot, level = 50) {
  return {
    id,
    type_key: 'scene',
    title: '灯光',
    revision: '1',
    models: {},
    images: {},
    ...(shot ? { shot_id: shot.id, generation: shot.generation } : {}),
    unit_revs: {
      objects: '1',
      ['object:' + lamp]: '1',
      [unit]: '1',
      environment: '1',
      render: '1',
      timeline: '1',
      meta: '1',
    },
    scene: {
      objects: [
        {
          id: lamp,
          name: '主灯',
          order: 1,
          visible: true,
          kind: 'light',
          parent_id: null,
          locked: false,
          transform: structuredClone(identity),
          light: { type: 'point', intensity: level },
        },
      ],
      timeline: { markers: [], fps: 24 },
      environment: { ambient: { color: '#ffffff', intensity: 0 } },
      render: { mode: 'lit' },
    },
  }
}
const op = (intensity) => ({ op: 'update_objects', updates: [{ object_id: lamp, light: { intensity } }] })
const tick = () => new Promise((resolve) => setImmediate(resolve))

test('V42 · 相同文档 ID 的主世界、两镜和重新开放的镜头使用不同目标', () => {
  const keys = [undefined, A, B, { ...A, generation: 3 }].map((x) => sceneKey(id, x))
  assert.equal(new Set(keys).size, 4)
  assert.equal(new Set(keys.map((key) => viewKey('user', key))).size, 4)
  assert.notEqual(viewKey('user', keys[1]), viewKey('guest', keys[1]))
  assert.equal(address(keys[0]).command, '/documents/' + id + '/commands')
  assert.equal(
    address(keys[1]).command,
    '/documents/' + id + '/scene-shots/' + A.id + '/commands?generation=1',
  )
  assert.deepEqual(fromDocument(doc()), { shot_id: 'main', revision: '1' })
  assert.equal(fromDocument(doc(B)).shot_id, B.id)
  for (const key of [id + '~', id + '~main~1', id + '~' + A.id + '~0', keys[1] + '~1', keys[1] + '/foo', ''])
    assert.throws(() => address(key))
  assertTarget(keys[1], doc(A))
  assert.throws(() => assertTarget(keys[1], doc(B)))
  assert.throws(() => assertTarget(keys[0], doc(A)))
  assert.throws(() => assertTarget(keys[3], doc(A)))
  assert.throws(() => fromDocument({ ...doc(), generation: 1 }))
})

function local(initial, previous) {
  let server = structuredClone(initial),
    online = true
  const key = sceneKey(
    id,
    initial.shot_id ? { id: initial.shot_id, generation: initial.generation } : undefined,
  )
  const clock = {
    now: () => 0,
    setTimeout: () => 0,
    clearTimeout() {},
    online: () => online,
    hidden: () => false,
  }
  const sent = []
  const session = new SceneSession(
    key,
    {
      read: async (name) => {
        assert.equal(name, key)
        return structuredClone(server)
      },
      command: (target, intent, body) =>
        new Promise((resolve, reject) => sent.push({ target, intent, body, resolve, reject })),
    },
    clock,
  )
  void session.start(structuredClone(initial))
  const undo = new UndoStack(session, previous)
  const edit = (n) => session.edit([op(n)], '主灯')
  const commit = async (n, rev = '2', before = '1') => {
    const m = sent.at(-1)
    assert.equal(m.target, key)
    server.scene.objects[0].light.intensity = n
    server.revision = rev
    server.unit_revs[unit] = rev
    m.resolve({
      revision: rev,
      before_revision: before,
      shot_id: initial.shot_id,
      changed_units: [unit],
      annotated_units: [],
      removed_units: [],
      reset_required: false,
    })
    await tick()
  }
  const leave = () => {
    const history = undo.checkpoint()
    undo.dispose()
    session.dispose()
    return history
  }
  return {
    sent,
    session,
    undo,
    edit,
    commit,
    leave,
    server,
    online(v) {
      online = v
      if (v) session.pump()
    },
  }
}

test('V42 · A/B 同一盏灯乱序确认，切回 A 只撤回 A，再切 B 仍可重做', async () => {
  const a = local(doc(A)),
    b = local(doc(B, 80)),
    main = local(doc(undefined, 80))
  a.edit(90)
  b.edit(60)
  assert.throws(() => a.undo.checkpoint())
  await b.commit(60)
  assert.equal(a.session.hasUnsaved(), true)
  await a.commit(90)
  const ca = a.leave(),
    cb = b.leave()
  assert.throws(() => new UndoStack(main.session, ca))
  assert.equal(main.undo.undo(), 'empty')
  const again = local(a.server, ca)
  assert.equal(again.undo.undo(), 'sent')
  assert.equal(again.sent[0].body.operations[0].from_revision, '1')
  await again.commit(50, '3', '2')
  const levels = [main, again, b].map((r) => r.server.scene.objects[0].light.intensity)
  assert.deepEqual(levels, [80, 50, 60])
  const back = local(b.server, cb)
  assert.equal(back.undo.undo(), 'sent')
  await back.commit(80, '3', '2')
  const redo = local(back.server, back.leave())
  assert.equal(redo.undo.redo(), 'sent')
  assert.equal(redo.sent[0].body.operations[0].from_revision, '2')
  await redo.commit(60, '4', '3')
  for (const v of [main, again, redo]) v.leave()
})

test('V42 · 离线等待、重复请求、外部覆盖与登录隔离', async () => {
  const a = local(doc(A))
  a.online(false)
  a.edit(57)
  assert.equal(a.sent.length, 0)
  assert.ok(a.session.hasUnsaved())
  assert.throws(a.leave)
  a.online(true)
  assert.equal(a.sent.length, 1)
  const key = sceneKey(id, A)
  assert.equal(
    sessionFor('e1/' + key, () => a.session),
    sessionFor('e1/' + key, () => assert.fail()),
  )
  const fresh = local(doc(A))
  assert.notEqual(
    sessionFor('e2/' + key, () => fresh.session),
    a.session,
  )
  await a.commit(57)
  const memo = a.leave()
  const other = structuredClone(a.server)
  other.unit_revs[unit] = other.revision = '3'
  other.scene.objects[0].light.intensity = 15
  const newer = local(other, memo)
  assert.equal(newer.undo.undo(), 'empty')
  assert.equal(newer.sent.length, 0)
  assert.equal(fresh.undo.undo(), 'empty')
  fresh.leave()
  newer.leave()
})

test('V42 · 两工作区同一编辑指令，灯光和方块不产生隐形关键帧', () => {
  const { scene } = doc(A)
  scene.timeline.markers = [
    { id: 'smk_old', frame: 0, name: '旧标记' },
    { id: 'smk_next', frame: 60, name: '下一处' },
  ]
  const box = {
    ...scene.objects[0],
    kind: 'primitive',
    id: 'sobj_000000000000000000002',
    name: '台阶',
    primitive: { builtin: 'box@1' },
  }
  delete box.light
  scene.objects.push(structuredClone(box))
  const after = structuredClone(scene)
  after.objects[0].light.intensity = 88
  after.objects[1].transform.scale = [2, 2, 2]
  const ops = photoEdits(scene, scene, after, 36)
  const t = { frame: 36, autoKey: false, scope: 'scene', unkeyed: {}, baseline: {} }
  assert.equal(ops.length, 1)
  assert.equal(ops[0].updates.length, 2)
  const result = routeEdit(scene, ops, t)
  assert.deepEqual(result.unkeyed, {})
  const stored = applyOps({ title: 'A', scene }, result.ops).scene
  assert.equal(stored.objects[0].light.intensity, 88)
  assert.deepEqual(stored.objects[1].transform.scale, [2, 2, 2])
  assert.deepEqual(stored.timeline, scene.timeline)
  assert.ok(stored.objects.every((o) => !o.animation))
  assert.deepEqual(photoEdits(scene, after, structuredClone(after), 36), [])
  const keyed = structuredClone(scene)
  keyed.objects[0].animation = { 'light.intensity': { keys: [{ frame: 36, value: 50, interp: 'constant' }] } }
  const result2 = routeEdit(keyed, [op(55)], t)
  assert.equal(result2.unkeyed[lamp]['light.intensity'], 55)
  assert.equal(keyed.objects[0].animation['light.intensity'].keys[0].value, 50)
})

test('V42 · 临时取景不污染现场，正交视图不能悄悄换取景机', () => {
  const scene = doc().scene
  const temp = { ...scene.objects[0], kind: 'camera', camera: { focal_mm: 50 }, id: 'temp' }
  delete temp.light
  const frame = { ...scene, objects: [...scene.objects, temp] }
  assert.deepEqual(photoEdits(scene, frame, structuredClone(frame), 0, temp.id), [])
  const out = fromViewport(identity, { viewWidth: 2100, viewHeight: 900, zoom: 1, ortho: false, fov: 45 })
  assert.equal(out.camera.aspect, '21:9')
  assert.ok(Math.abs(out.camera.focal_mm - (18 * 3) / 7 / Math.tan(Math.PI / 8)) < 0.01)
  assert.throws(() => fromViewport(identity, { viewWidth: 2, viewHeight: 3, zoom: 1, ortho: true, fov: 45 }))
  assert.equal(scene.objects.length, 1)
})

test('V42 · 从策划或助手引用进入时目标固定，矛盾引用不落回主世界', async () => {
  const { targetForReferences } = await import('../src/creative-canvas/editor/agentRuns.ts')
  const { messageSteps } = await import('../src/creative-canvas/editor/agentState.ts')
  const ref = {
    documentID: id,
    title: '试拍',
    objectIDs: [lamp],
    names: ['主灯'],
    shot: fromDocument(doc(A)),
  }
  const scene = targetForReferences(null, { ref })
  assert.deepEqual(scene.shot, ref.shot)
  const [step] = messageSteps('c', { model: 'test', segments: [{ type: 'text', text: '移灯' }], scene })
  assert.deepEqual(step.payload.scene_context, {
    document_id: id,
    selected_object_ids: [lamp],
    shot: ref.shot,
  })
  assert.throws(() => targetForReferences({ ...scene, shot: fromDocument(doc(B)) }, { ref }))
  assert.throws(() => targetForReferences({ ...scene, shot: undefined }, { ref }))
  assert.throws(() => targetForReferences(null, { ref, b: { ...ref, shot: { ...ref.shot, revision: '2' } } }))
  assert.equal(targetForReferences(null, { ref: { ...ref, shot: undefined } }), null)
  assert.throws(() => targetForReferences({ ...scene, targetWarning: '当前分镜只读' }, {}), /只读/)
  const world = { ...ref, shot: undefined }
  assert.throws(() => targetForReferences(null, { world, ref }), /主世界/)
  assert.throws(() => targetForReferences(scene, { world }), /主世界/)
  assert.equal(targetForReferences(scene, { node: { ...world, objectIDs: [] } }).shot.shot_id, A.id)
})

test('V42 · 记住手部、接触点与侧面观察，不把渲染器或其他镜头的时间带回', () => {
  const scene = doc(A).scene
  const person = structuredClone(scene.objects[0])
  person.id = 'sobj_actor'
  person.model = { builtin: 'body_female@1' }
  delete person.light
  scene.objects.push(person)
  const stage = {
    frame: () => {
      throw Error('不应采集渲染器')
    },
  }
  const workspace = {
    stage,
    shotFrame: 42,
    camera: { position: [2, 3, 4], target: [0, 0, 1], zoom: 1, ortho: false },
    tool: 'rotate',
    device: 'mouse',
    actor: person.id,
    posing: true,
    bone: 'leftHand',
    selection: { selected: [lamp, person.id], active: person.id },
    contact: { id: lamp, frame: 0, center: 'tip' },
  }
  const memory = rememberWorkspace(workspace)
  workspace.selection.selected.pop()
  workspace.camera.position[0] = 99
  assert.ok(!('stage' in memory) && !('shotFrame' in memory))
  const back = resumeWorkspace(memory, scene)
  assert.equal(back.camera.position[0], 2)
  assert.deepEqual(back.selection.selected, [lamp, person.id])
  assert.equal(back.bone, 'leftHand')
  assert.equal(back.contact.center, 'tip')
  assert.equal(back.tool, 'rotate')
  // While away, the other session locked the actor and removed the prop.
  person.locked = true
  scene.objects.shift()
  const after = resumeWorkspace(memory, scene)
  assert.deepEqual(after.selection, { active: null, selected: [] })
  assert.equal(after.actor, undefined)
  assert.equal(after.bone, undefined)
  assert.equal(after.posing, false)
  assert.equal(after.contact, undefined)
})

test('V42 · 第 36 帧微调握点不清空前面的持剑或后面的松手', () => {
  const { scene } = doc(A)
  const [o] = scene.objects
  const before = {
    frame: 0,
    mode: 'follow',
    actor_id: 'actor',
    driver: { bone: 'leftHand', point: [0, 0, 0] },
  }
  const release = { frame: 72, mode: 'free' }
  o.bone_links = [before, release]
  scene.timeline.markers = [{ id: 'old', frame: 48 }]
  const next = structuredClone(scene)
  const changed = { ...before, frame: 36, driver: { bone: 'leftHand', point: [0, 0.04, 0] } }
  next.objects[0].bone_links = [changed]
  const ops = photoEdits(scene, scene, next, 36)
  assert.deepEqual(ops[0].updates[0].bone_links, [before, changed, release])
  assert.deepEqual(o.bone_links, [before, release])
  assert.deepEqual(applyOps({ scene, title: 'A' }, ops).scene.objects[0].bone_links, [
    before,
    changed,
    release,
  ])
})

test('V42 · 姿态架新镜采用实际世界机位，保留已有的插值及其他时间点', async () => {
  const { poseTransfer } = await import('../src/creative-scene/shots/poseTransfer.ts')
  const { evaluateChannelsAt } = await import('../src/creative-scene/timeline/evaluate.ts')
  const { scene } = doc(A)
  const [o] = scene.objects
  delete o.light
  o.kind = 'group'
  o.animation = {
    'transform.position': {
      keys: [
        { frame: 0, value: [0, 0, 0], interp: 'linear' },
        { frame: 36, value: [2, 0, 1], interp: 'ease_in_out' },
        { frame: 90, value: [3, 0, 1], interp: 'linear' },
      ],
    },
  }
  const old = structuredClone(o.animation)
  const root = {
    ...o,
    animation: undefined,
    id: 'root',
    order: 2,
    transform: { ...identity, position: [5, 2, 3] },
  }
  const lens = {
    ...root,
    kind: 'camera',
    order: 3,
    id: 'lens',
    parent_id: 'root',
    camera: { focal_mm: 50, aspect: '2:3' },
    transform: { ...identity, position: [0, 0, 2] },
  }
  scene.objects.push(root, lens)
  const before = evaluateChannelsAt(scene, 36)
  const preview = structuredClone(before)
  preview.objects[0].transform.position = [4, 0, 1]
  preview.objects[1].transform.scale = [2, 2, 2]
  preview.objects[2].camera.focal_mm = 85
  const request = poseTransfer(scene, before, preview, lens.id, 36)
  assert.deepEqual(request.view_camera.transform.position, [5, 2, 7])
  assert.deepEqual(request.view_camera.transform.scale, [1, 1, 1])
  assert.equal(request.view_camera.camera.focal_mm, 85)
  const next = applyOps({ title: 'A', scene }, request.initial_operations).scene
  assert.equal(next.objects[2].camera.focal_mm, 50)
  assert.deepEqual(
    next.objects[0].animation['transform.position'].keys,
    old['transform.position'].keys.map((k) => (k.frame === 36 ? { ...k, value: [4, 0, 1] } : k)),
  )
  assert.deepEqual(next.objects[1].transform.scale, [2, 2, 2])
  assert.ok(!next.objects[1].animation)
  assert.deepEqual(scene.objects[0].animation, old)
  assert.deepEqual(scene.timeline.markers, [])
  assert.throws(() => poseTransfer(scene, before, preview, 'missing', 36), /机位/)
})
