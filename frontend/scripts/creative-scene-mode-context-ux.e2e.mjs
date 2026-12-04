// Real SceneEditor and AgentPanel with an in-memory creative API.
// Run with this worktree's Vite server on CREATIVE_SCENE_URL (default http://localhost:5179):
//   node --experimental-transform-types scripts/creative-scene-mode-context-ux.e2e.mjs
// MODE_CONTEXT_UX_E2E_ONLY matches part of a check name.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { rm, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import { eulerDegToQuat } from '../src/creative-scene/pose/euler.ts'
import { pictureSize } from '../src/creative-scene/host/framing.ts'
import { canonicalQuaternion } from '../src/creative-scene/pose/stored.ts'
import { inspect } from '../src/creative-scene/sandbox/inspect.ts'
import { applyOps, applyPatch, clearPoses, contentKeys, objectOfUnit, placementKeys, sceneUnitChannels, unitChannels, withModelRevisions } from '../src/creative-scene/state/apply.ts'
import { changedUnits } from '../src/creative-scene/state/intents.ts'
import { evaluateAt } from '../src/creative-scene/timeline/evaluate.ts'
import { keyID } from '../src/creative-scene/timeline/dopeSheet.ts'
import { SCENE_TARGET } from '../src/creative-scene/timeline/channels.ts'
import { completeSky } from '../src/creative-scene/world/physicalSky.ts'
import { characterGLB, characters, glbOf } from './fixtures/rig/glb.ts'

const base = process.env.CREATIVE_SCENE_URL || 'http://localhost:5179'
const only = process.env.MODE_CONTEXT_UX_E2E_ONLY
const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
const fixture = new URL(`../.scene-mode-context-ux-${randomUUID()}-qa.html`, import.meta.url)
const doc = 'cwdoc_mode_qa'
const canvas = 'ccv_mode_qa'
const sceneNode = 'cwnode_mode_qa'
const title = '三镜棚拍'
const oid = (name) => `sobj_${name.padEnd(21, '0')}`
const [hero, fill, rim, box, shared, copy, robot] = ['hero', 'fill', 'rim', 'box', 'shared', 'copy', 'robot'].map(oid)
const markers = [0, 30, 60].map((frame, i) => ({
  id: `shot${i + 1}`, name: `分镜 ${i + 1}`, frame, camera_object_id: oid(`camera${i + 1}`),
}))
const arm = 'pose.leftUpperArm.rotation'
const lowerArm = 'pose.leftLowerArm.rotation'
const intensity = 'light.intensity'
const ambient = 'environment.ambient.intensity'
const exposure = 'render.exposure_ev'
const noticeVersion = /egressPolicyVersion = '([^']+)'/.exec(
  readFileSync(new URL('../src/creative-canvas/editor/agentState.ts', import.meta.url), 'utf8'),
)[1]
const rigVectors = JSON.parse(readFileSync(new URL('../src/creative-scene/rig/humanoid_rig.gen.json', import.meta.url), 'utf8'))
const rig = { humanoid: rigVectors.cases.find((c) => c.name.startsWith('ubc_male')).rig.humanoid }
const generator = { language: 'imported', mount: 'floor' }
const heroModel = Buffer.from(characterGLB(characters.ubc_male, rig.humanoid.leftHand, 0.08))
const robotModel = Buffer.from(characterGLB(characters.robot_expressive, rigVectors.skeletons.robot_expressive.joints[0].node, 0.15))
// The exported template is a rigid pillar. Use the existing skinned UBC fixture for pose.
const pillar = readFileSync(new URL('../../backend/internal/creativeglb/testdata/exported-template.glb', import.meta.url))

function sharedModel() {
  // A front-facing grid with 32 authored material slots. Separate GLB primitives
  // provide disconnected islands for Shift+linked selection.
  const materials = Array.from({ length: 32 }, (_, i) => ({
    name: `slot:slot_${String(i + 1).padStart(2, '0')}`, doubleSided: true,
  }))
  const accessors = materials.map((_, i) => {
    const x = (i % 8 - 4) * 0.24
    const y = Math.floor(i / 8) * 0.24
    return { array: new Float32Array([x, y, 0, x + 0.22, y, 0, x + 0.11, y + 0.22, 0]), type: 'VEC3' }
  })
  const primitives = materials.map((_, i) => ({ attributes: { POSITION: i }, material: i }))
  return Buffer.from(glbOf({ scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }], meshes: [{ primitives }], materials }, accessors))
}

const object = (id, name, kind, order, fields = {}, position = [0, 0, 0]) => ({
  id, name, kind, order, parent_id: null, visible: true, locked: false,
  transform: { position, rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, ...fields,
})
const model = (id, name, order, modelID, position) =>
  object(id, name, 'model_instance', order, { model: { content_revision_id: modelID }, material_slots: {} }, position)
const keyframe = (frame, value) => ({ frame, value, interp: typeof value === 'boolean' ? 'constant' : 'linear' })
const channel = (...keys) => ({ keys })
const update = (object_id, fields) => ({ op: 'update_objects', updates: [{ object_id, ...fields }] })
const setKeys = (path, value, frames) => frames.map((frame) => ({ path, ...keyframe(frame, value) }))
const lightObject = (id, name, order, color = '#ffffff') =>
  object(id, name, 'light', order, { light: { type: 'point', color, intensity: 20 } }, [2, 2, 1])

function scene({ keyed = true, faces = false } = {}) {
  const objects = [
    model(hero, '主角', 1, 'ccrv_body'),
    object(box, '方块', 'primitive', 2, { primitive: { builtin: 'box@1', params: {} }, material_slots: {} }, [-2, 0, 0]),
    lightObject(fill, '轮廓灯', 3),
    ...markers.map((m, i) => object(m.camera_object_id, `机位 ${i + 1}`, 'camera', 10 + i,
      { camera: { focal_mm: 35 + i * 5, depth_of_field: true, focus: 4 } }, [(i - 1) * 0.4, 1, 4])),
  ]
  if (keyed) objects[0].animation = { [arm]: channel(...[0, 30, 38, 60].map((frame) => keyframe(frame, canonicalQuaternion(eulerDegToQuat([10, 17, -5]))))) }
  if (faces) objects.push(
    model(shared, '共享网格 A', 4, 'ccrv_shared', [2, 0, 0]), model(copy, '共享网格 B', 5, 'ccrv_shared', [4, 0, 0]),
    model(robot, '机器人', 6, 'ccrv_robot', [-4, 0, 0]), model(oid('pillar'), '石柱', 7, 'ccrv_pillar', [6, 0, 0]),
  )
  return {
    objects, timeline: { fps: 24, markers: structuredClone(markers), range: { start: 0, end: 60 } },
    environment: { sky: completeSky({ kind: 'procedural', sun_elevation_deg: 35, sun_azimuth_deg: 135, preset: 'clear' }),
      ambient: { color: '#ffffff', intensity: 0.4 }, fog: null },
    render: { mode: 'clay', engine: 'workbench', resolution: '1k', transparent_background: false, exposure_ev: 0,
      exposure_ev100: 15, exposure_mode: 'ambient', exposure_compensation: 0 },
  }
}

const objectTarget = (object_id, name, change = 'modified', units = [`object:${object_id}:content`]) =>
  ({ target: { kind: 'object', object_id }, name, change, units })
const unitTarget = (unit, name) => ({ target: { kind: 'unit', unit }, name, change: 'modified', units: [unit] })
const stamp = () => new Date().toISOString()
const conflictBody = { error: { code: 'creative_document_conflict', message: '文档已被修改', details: { conflicts: [] } } }

function deferred() {
  let resolve
  const promise = new Promise((done) => { resolve = done })
  return { promise, resolve }
}

class CreativeAPI {
  constructor(initial = scene()) {
    this.scene = structuredClone(initial)
    this.revision = '1'
    this.units = { meta: '1', environment: '1', render: '1', timeline: '1', objects: '1' }
    this.initializeObjects()
    this.history = []
    this.commands = []
    this.changesReads = []
    this.unavailableChanges = new Set()
    this.detailReads = []
    this.revisionReads = []
    this.documentReads = 0
    this.requests = []
    this.streams = 0
    this.gates = []
    this.runs = new Map()
    this.uploads = new Map()
    this.exports = []
    this.errors = []
    this.models = new Map()
    this.seedModel('ccrv_body', '标准素体', heroModel, rig)
    this.seedModel('ccrv_robot', '机器人', robotModel)
    this.seedModel('ccrv_pillar', '石柱', pillar)
    this.seedModel('ccrv_shared', '共享网格', sharedModel())
    assert.equal(this.models.get('ccrv_shared').manifest.slots.length, 32)
    this.record('photographer', [], null, '初始布置')
  }

  seedModel(id, name_hint, glb, humanoid) {
    this.models.set(id, { glb, manifest: inspect(glb), name_hint, rig: humanoid, generator, content_id: id.replace('ccrv_', 'ccnt_'), usable: true, faces: null })
  }

  assets() {
    return ['ccrv_body', 'ccrv_robot'].map((id) => {
      const m = this.models.get(id)
      return {
        id: id.replace('ccrv_', 'ccas_'), kind: 'model', title: m.name_hint, description: '', revision: '1',
        content_revision_id: id, content_id: m.content_id, group_ids: [], tag_ids: [], unavailable: false,
        is_favorite: false, rating: null, palette: [], created_at: stamp(), deleted_at: null, purge_after: null,
        content: this.modelContent(id),
      }
    })
  }

  modelContent(id) {
    const { glb, ...model } = this.models.get(id)
    return { id, content_id: model.content_id, sequence: '1', kind: 'model', truncated: false,
      payload: { model: { ...model, format: 'glb' }, materials: {}, faces: model.faces },
      media: [{ role: 'original', blob_id: 'glb', mime: 'model/gltf-binary', byte_size: glb.length }],
    }
  }

  modelSummaries() {
    return Object.fromEntries([...this.models].map(([id, { glb: _glb, ...summary }]) => [id, summary]))
  }

  initializeObjects() {
    for (const { id } of this.scene.objects) {
      this.units[`object:${id}`] ??= this.revision
      this.units[`object:${id}:content`] ??= this.revision
    }
  }

  document() {
    return { id: doc, title, type_key: 'scene', content_revision_id: `ccrv_scene_${this.revision}`,
      revision: this.revision, unit_revs: { ...this.units }, trashed_at: null,
      created_at: this.history[0].created_at, updated_at: stamp(),
      scene: this.scene, models: this.modelSummaries(), images: {},
    }
  }

  record(actor_kind, changed_units, run_id, title, removed_units = [], restored_from = null) {
    this.history.push({
      revision: this.revision, title, actor_kind, changed_units, annotated_units: [], removed_units, run_id,
      restored_from, created_at: stamp(), unit_revs: { ...this.units }, scene: structuredClone(this.scene),
    })
  }

  restoreUnits({ units, from_revision }) {
    const source = this.history.find((item) => item.revision === from_revision).scene
    const patch = { put: [], fields: {}, channels: {}, removed: [], sceneChannels: {} }
    for (const unit of units) {
      if (unit === 'environment' || unit === 'render') {
        patch[unit] = source[unit]
        patch.sceneChannels[unit] = sceneUnitChannels(source, unit)
      } else if (unit === 'timeline') {
        patch.timeline = source.timeline
      } else {
        const target = objectOfUnit(unit)
        if (!target) continue
        const { id, content } = target
        const then = source.objects.find((o) => o.id === id)
        const now = this.scene.objects.find((o) => o.id === id)
        if (!then && now) patch.removed.push(id)
        else if (then && !now) {
          if (!patch.put.some((o) => o.id === id)) patch.put.push(then)
        } else if (then && now) {
          Object.assign(patch.fields[id] ??= {}, Object.fromEntries((content ? contentKeys : placementKeys).map((key) => [key, then[key]])))
          const channels = patch.channels[id] ??= {}
          channels[content ? 'content' : 'placement'] = unitChannels(then, content)
        }
      }
    }
    return applyPatch({ title, scene: this.scene }, patch).scene
  }

  apply(ops, { actor = 'photographer', run = null, label = '修改', intentID } = {}) {
    const old = { title, scene: this.scene }
    const first = ops[0]
    const restore = first.op === 'restore'
    const localRestore = first.op === 'restore_units'
    const nextRev = String(Number(this.revision) + 1)
    const models = {}
    for (const op of ops) {
      if (op.op !== 'derive_model') continue
      const current = this.models.get(op.from_revision_id)
      const rev = `ccrv_derived_${nextRev}`
      const content = op.base_content_id ?? `ccnt_derived_${nextRev}`
      this.models.set(rev, { ...current, faces: op.faces, content_id: content })
      models[op.ref] = { content_revision_id: rev, content_id: content }
    }
    const changed = restore ? Object.keys(this.units) : localRestore ? [...first.units] : changedUnits({ ops, id: intentID }, old)
    const committed = withModelRevisions(ops, (ref) => models[ref].content_revision_id)
    const applied = restore ? this.history.find((h) => h.revision === first.revision).scene
      : localRestore ? this.restoreUnits(first) : applyOps(old, committed).scene
    const cleared = committed.flatMap((op) => {
      if (op.op !== 'set_instance_model' || !op.drop_incompatible_pose || !op.object_id) return []
      const target = applied.objects.find((o) => o.id === op.object_id)
      const humanoid = this.models.get(op.model.content_revision_id)?.rig?.humanoid
      return [...Object.keys(target?.pose ?? {}), ...Object.keys(target?.animation ?? {}).filter((path) => path.startsWith('pose.'))]
        .filter((key) => (key.startsWith('pose.') ? key.split('.')[1] : key).startsWith('node:') === Boolean(humanoid))
        .map((key) => ({ object_id: op.object_id, key }))
    })
    this.scene = clearPoses({ title, scene: applied }, cleared).scene
    this.scene = { ...this.scene, objects: this.scene.objects.map((o) =>
      Object.fromEntries(Object.entries(o).filter(([, value]) => value !== undefined))) }
    this.revision = nextRev
    const gone = old.scene.objects.filter((o) => !this.scene.objects.some(({ id }) => id === o.id))
      .flatMap(({ id }) => [`object:${id}`, `object:${id}:content`])
    if (localRestore && (gone.length || this.scene.objects.some(({ id }) => !old.scene.objects.some((o) => o.id === id)))) changed.push('objects')
    for (const unit of changed) this.units[unit] = this.revision
    for (const unit of gone) delete this.units[unit]
    this.initializeObjects()
    this.record(actor, changed, run, label, gone, restore ? first.revision : null)
    return { revision: this.revision, changed_units: changed.filter((u) => !gone.includes(u)),
      annotated_units: [], removed_units: gone, reset_required: restore, poses_cleared: cleared, models,
    }
  }

  command({ payload, operation_id }) {
    const { operations: ops, expected = {}, expected_revision: whole } = payload
    this.commands.push({ ops, payload })
    if (ops[0].op === 'restore_units') {
      assert.ok(!ops[0].units.includes('objects'), 'Go rejects restoring the object list as a standalone unit')
    }
    if (this.rejectCommand?.(ops) || (whole && whole !== this.revision) ||
        Object.entries(expected).some(([unit, rev]) => (this.units[unit] ?? null) !== rev)) return [409, conflictBody]
    return [200, this.apply(ops, { label: payload.label || '修改', intentID: operation_id })]
  }

  run(id, entries, { live = false } = {}) {
    const run = { id, kind: 'chat', conversation_id: 'conv_mode', canvas_id: canvas,
      trigger_message_id: `msg_${id}`, egress_consent_id: 'consent_mode', model_key: 'qa_model',
      state: live ? 'running' : 'succeeded', settlement_state: 'settled', limits_version: '1',
      revision: '1', last_event_seq: '0', pruned_through_seq: '0', created_at: stamp(), deadline_at: new Date(Date.now() + 120_000).toISOString(),
    }
    const data = { run, entries, receipts: [], revisions: [], before: this.revision, stream: live ? deferred() : null }
    if (data.stream) this.gates.push(data.stream)
    this.runs.set(id, data)
    return data
  }

  write(data, ops, evidence = ops, { args = {}, receipt, tool = 'edit_scene', task } = {}) {
    let result = receipt
    if (ops.length) {
      const out = this.apply(ops, { actor: 'agent', run: data.run.id })
      data.revisions.push(out.revision)
      result ??= { written_revision: Number(out.revision) }
    }
    const id = `block_${data.run.id}_${data.receipts.length}`
    const block = { id, run_id: data.run.id, ordinal: String(data.receipts.length + 1), type: 'tool',
      state: 'succeeded', revision: '2', payload_version: 1, hidden: false, started_at: stamp(), finished_at: stamp(),
      payload: { tool_key: tool, title: tool === 'write_model' ? '写入模型' : '修改场景', ...(task ? { task } : {}) },
    }
    const detail = { block_id: id, step_id: id, tool_key: tool,
      arguments: { document_id: doc, operations: evidence, ...args }, result: JSON.stringify(result),
    }
    data.receipts.push({ block, detail })
    return block
  }

  snapshot(data) {
    return { ...data.run, snapshot_seq: data.run.last_event_seq, blocks: data.receipts.map(({ block }) =>
      data.run.state === 'running' ? { ...block, state: 'running', revision: '1', finished_at: undefined } : block) }
  }

  async events(data) {
    this.streams++
    await data.stream.promise
    const updates = data.receipts.map(({ block }) => ({
      type: 'block.updated', payload: { block_id: block.id, revision: block.revision, state: block.state, finished_at: block.finished_at },
    }))
    const events = [...updates, { type: 'run.state_changed', payload: { state: 'succeeded' } }]
    Object.assign(data.run, { state: 'succeeded', revision: '2', last_event_seq: String(events.length), finished_at: stamp() })
    return events.map((event, i) => {
      const seq = String(i + 1)
      return `id: ${seq}\nevent: ${event.type}\ndata: ${JSON.stringify({ ...event, seq, schema_version: 1, run_id: data.run.id, created_at: stamp() })}\n\n`
    }).join('')
  }

  runChanges(data) {
    const entries = (data.revisions.length ? data.entries : []).map(({ units, ...entry }) => {
      const after = Number(data.revisions.at(-1) ?? '0')
      // Existence changes restore both object units and check the object-list revision.
      const checkedUnits = entry.change === 'added' || entry.change === 'removed' ? [...units, 'objects'] : units
      const later = this.history.findLast((h) => Number(h.revision) > after &&
        checkedUnits.some((u) => h.changed_units.includes(u) || h.removed_units.includes(u)))
      const blocked = entry.target.unit === 'objects'
        ? { reason: 'hierarchy_not_restorable', actor_kind: 'agent', revision: data.revisions.at(-1) }
        : later ? { reason: 'changed_by_others', actor_kind: later.actor_kind, revision: later.revision } : null
      const restore = blocked ? null : { from_revision: data.before, units,
        expected: Object.fromEntries(checkedUnits.map((u) => [u, this.units[u] ?? null])),
      }
      return { ...entry, blocked, restore }
    })
    return { document_id: doc, run_id: data.run.id, revisions: [...data.revisions], entries,
      undo_all: entries.flatMap(({ restore }) => restore ? [restore] : []),
    }
  }

  hold(type, match = () => true) {
    const started = deferred()
    const released = deferred()
    const completed = deferred()
    const gate = { type, match, started, completed, ...released }
    this.gates.push(gate)
    return { started: () => within(started.promise, `${type} request`), release: released.resolve, done: () => within(completed.promise, `${type} response`) }
  }

  async pause(type, value, respond) {
    const gate = this.gates.find((g) => g.type === type && !g.taken && g.match(value))
    if (gate) {
      gate.taken = true
      gate.started.resolve()
      await gate.promise
    }
    try {
      return await respond()
    } catch (error) {
      if (!gate) throw error
      // The editor may have already aborted the held network request.
    } finally {
      gate?.completed.resolve()
    }
  }
}

const fixtureHtml = `<!doctype html><html><body style="margin:0;overflow:hidden">
<div id="root" class="cc-workspace" style="position:relative;width:100vw;height:100vh"></div>
<script>window.__sceneTest = true;</script><script type="module">
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Vector3 } from 'three';
import '/src/index.css';
import '/src/creative-canvas/editor/workspace.css';
import '/src/creative-canvas/editor/generation.css';
import '/src/creative-canvas/editor/agent.css';
import SceneEditor from '/src/creative-scene/SceneEditor.tsx';
import AgentPanel from '/src/creative-canvas/editor/AgentPanel.tsx';
import { setAuthenticated } from '/src/auth/session.ts';
import { notifyCanvasInvalidate } from '/src/creative-canvas/editor/canvasEvents.ts';
import { sceneAgentBridge } from '/src/creative-scene/agentBridge.ts';
import { sceneContext } from '/src/creative-scene/context.ts';
import { livePose } from '/src/creative-scene/pose/live.ts';
import { SceneRenderer } from '/src/creative-scene/render/sceneRenderer.ts';
import { positionToView } from '/src/creative-scene/space.ts';
import { axisWidget } from '/src/creative-scene/input/navigation.ts';
window.qa = {
  invalidate: notifyCanvasInvalidate, axisWidget,
  bridge: () => {
    const st = sceneAgentBridge.getState();
    return st && { revision: st.revision, compare: st.compare, loading: st.compareLoading };
  },
  live: () => livePose.getState(),
  sceneContext: () => sceneContext.getState(),
};
const render = SceneRenderer.prototype.render;
SceneRenderer.prototype.render = function(camera, frame) {
  const drawn = render.call(this, camera, frame);
  if (this.viewport && drawn) {
    window.qa.camera = [...camera.matrixWorld.elements, ...camera.projectionMatrix.elements];
    window.qa.viewProjection = [...camera.matrixWorldInverse.elements, ...camera.projectionMatrix.elements];
    window.qa.renderCount = (window.qa.renderCount || 0) + 1;
    window.qa.renderedCompare = Boolean(document.querySelector('.cc-scene-banner.is-compare'));
    window.qa.objectPosition = (id) => this.scene.getObjectByName(id)?.position.toArray();
    window.qa.playing = Boolean(frame.playing);
    window.qa.project = (p) => {
      const v = new Vector3(...positionToView(p)).project(camera);
      const r = document.querySelector('.cc-scene-viewport canvas').getBoundingClientRect();
      return [r.left + (v.x + 1) * r.width / 2, r.top + (1 - v.y) * r.height / 2];
    };
  }
  return drawn;
};
setAuthenticated({ access_token: 'local-test', expires_in: 3600, token_type: 'Bearer' }, { id: 'qa-account', username: 'qa' });
localStorage.setItem('creative-scene:first-run-seen', '1');
const sceneNode = { id: '${sceneNode}', metadata: { title: '${title}', type_key: 'core.scene' }, data: { document_id: '${doc}' } };
const canvas = { nodes: [sceneNode], edges: [], node_inputs: [] };
function App() {
  const [agentOpen, setAgentOpen] = useState(new URLSearchParams(location.search).get('agent') !== '0');
  const [parked, setParked] = useState(false);
  const [agentState, setAgentState] = useState();
  const [sceneOpen, setSceneOpen] = useState(true);
  window.qa.openScene = setSceneOpen;
  return React.createElement(React.Fragment, null,
    React.createElement(AgentPanel, { account: 'qa-account', canvasID: '${canvas}', canvas,
      open: agentOpen, onOpenChange: setAgentOpen, parked, onStateChange: setAgentState,
      editingSceneID: sceneOpen ? '${doc}' : undefined, canvasFocus: null }),
    sceneOpen && React.createElement(SceneEditor, { documentID: '${doc}', canvasID: '${canvas}', sceneNodeID: '${sceneNode}',
      agentOpen, onToggleAgent: (next) => setAgentOpen((prior) => typeof next === 'boolean' ? next : !prior),
      onAgentParkedChange: setParked, agentState, onClose: () => setSceneOpen(false) }));
}
createRoot(document.getElementById('root')).render(React.createElement(App));
</script></body></html>`

async function routes(context, server) {
  const docPath = `/documents/${doc}`
  await context.route('**/api/v1/creative/**', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname.replace('/api/v1/creative', '')
    const method = req.method()
    const json = (body, status = 200) => route.fulfill({ json: body, status })
    try {
      if (path === '/egress-consent') return await json({
        policy_version: noticeVersion, effective: true, revision: '1',
        consent: { id: 'consent_mode', policy_version: noticeVersion, library_access: false, granted_at: stamp() },
      })
      if (path === '/agent/catalog') return await json({
        limits: { attachments: 10, image_preview_count: 8 }, skills: [],
        models: [{ model_key: 'qa_model', display_name: '测试模型', available: true, capability: { image_input: true } }],
      })
      if (path.endsWith('/conversations')) return await json({ items: [{ id: 'conv_mode', title: '棚拍助手' }] })
      if (path.endsWith('/conversations/conv_mode/runs')) {
        if (method === 'POST') {
          server.requests.push(req.postDataJSON().payload)
          // End at the request boundary. The mock does not run read_scene or compute changes_since_last_write.
          return await json({ error: { code: 'creative_model_unavailable', message: '测试拦截续问' } }, 422)
        }
        return await json({ items: [...server.runs.values()].map(({ run }) => run) })
      }
      if (path.endsWith('/conversations/conv_mode/messages')) return await json({
        items: [...server.runs.values()].map(({ run }, index) => ({
          id: run.trigger_message_id, ordinal: String(index + 1), run_id: run.id, role: 'user',
          status: 'complete', schema_version: 2, revision: '1', created_at: run.created_at,
          body: { blocks: [{ type: 'text', text: `棚拍步骤 ${index + 1}` }] },
        })), prev_cursor: '', conversation_revision: '1',
      })
      const run = /^\/agent-runs\/([^/]+)(?:\/(events|blocks\/([^/]+)\/detail))?$/.exec(path)
      if (run && server.runs.has(run[1])) {
        const data = server.runs.get(run[1])
        if (!run[2]) return await json(server.snapshot(data))
        if (run[2] === 'events') {
          return await route.fulfill({ status: 200, contentType: 'text/event-stream', body: await server.events(data) })
        }
        server.detailReads.push(run[3])
        return await json(data.receipts.find(({ block }) => block.id === run[3]).detail)
      }
      if (path === docPath) {
        server.documentReads++
        return await server.pause('document', doc, () => json(server.document()))
      }
      if (path === `${docPath}/commands`) {
        const [status, body] = server.command(req.postDataJSON())
        return await json(body, status)
      }
      if (path === `${docPath}/run-changes`) {
        const runID = url.searchParams.get('run_id')
        const data = server.runs.get(runID)
        const body = server.runChanges(data)
        server.changesReads.push(runID)
        if (server.unavailableChanges.has(runID)) return await json({ error: { code: 'unavailable' } }, 503)
        return await server.pause('changes', runID, () => json(body))
      }
      if (path === `${docPath}/revisions`) {
        const since = Number(url.searchParams.get('since') ?? 0)
        const items = server.history.filter((h) => Number(h.revision) > since).reverse()
          .map(({ scene: _scene, unit_revs: _units, ...meta }) => meta)
        return await json({ items, next_cursor: null })
      }
      if (path.startsWith(`${docPath}/revisions/`)) {
        const rev = path.split('/').at(-1)
        server.revisionReads.push(rev)
        const { scene, ...meta } = server.history.find((h) => h.revision === rev)
        return await server.pause('revision', rev, () => json({ ...meta, view: { scene, models: server.modelSummaries(), images: {} } }))
      }
      if (path === `${docPath}/scene-jobs`) return await json({ items: [] })
      if (path === '/assets') return await json({
        items: server.assets().filter((a) => a.title.includes(url.searchParams.get('q') ?? '')),
        next_cursor: '', library_revision: '1', total_count: server.assets().length,
      })
      if (path === '/asset-groups' || path === '/tags' || path === '/tag-categories') return await json({ items: [], hierarchy_revision: '1', asset_counts: {} })
      if (path === `/canvases/${canvas}`) return await json({ nodes: [] })
      if (path === '/scene-jobs/claim' || path === `/canvases/${canvas}/events`) return await route.fulfill({ status: 204 })
      if (path === '/media-access-tickets' && method === 'POST') {
        const { content_revision_id: id } = req.postDataJSON()
        const model = server.models.get(id)
        if (!model) return await json({ error: { code: 'not_found', message: '资源不存在' } }, 404)
        return await json({ url: `${base}/__mode_model/${id}`, expires_at: '2100-01-01T00:00:00Z', mime: 'model/gltf-binary', byte_size: model.glb.length })
      }
      const content = /^\/content-revisions\/([^/]+)$/.exec(path)
      if (content && server.models.has(content[1])) return await json(server.modelContent(content[1]))
      if (path === '/uploads' && method === 'POST') {
        const { payload } = req.postDataJSON()
        const id = `ccup_${server.uploads.size + 1}`
        const upload = { id, ...payload, state: 'uploading', io_phase: 'none', revision: '1',
          part_size: payload.size, part_count: 1, uploaded_parts: [], target_kind: payload.target.kind,
          expires_at: '2100-01-01T00:00:00Z' }
        server.uploads.set(id, upload)
        return await json(upload, 201)
      }
      const uploadPath = /^\/uploads\/([^/]+)(\/part-authorizations|\/complete)?$/.exec(path)
      if (uploadPath) {
        const upload = server.uploads.get(uploadPath[1])
        if (uploadPath[2] === '/part-authorizations') return await json({ upload_id: upload.id, parts: [{
          part_number: 1, method: 'PUT', url: `${base}/__mode_upload/${upload.id}`, headers: {}, expires_at: upload.expires_at,
        }] })
        if (uploadPath[2] === '/complete') {
          assert.equal(upload.uploaded_parts.length, 1)
          Object.assign(upload, { state: 'ready', content_revision_id: `ccrv_${upload.id}`,
            publication: { kind: 'candidate', id: `ccuc_${upload.id}`, revision: '1' } })
        }
        return await json(upload)
      }
      if (path === `${docPath}/scene-exports` && method === 'POST') {
        const { payload } = req.postDataJSON()
        const nodes = payload.shots.flatMap((shot) => shot.images.map(({ pass, upload_id }) => {
          assert.equal(server.uploads.get(upload_id).state, 'ready')
          const camera_object_id = shot.camera_object_id ?? markers.find((m) => m.id === shot.marker_id)?.camera_object_id
          return { camera_object_id, marker_id: shot.marker_id ?? null, pass, node_id: `cwnode_${upload_id}`, content_revision_id: `ccrv_${upload_id}` }
        }))
        server.exports.push(payload)
        return await json({ change_id: 'cwch_export', scene_revision: payload.scene_revision, nodes })
      }
      return await json({ items: [], next_cursor: null })
    } catch (error) {
      if (!context.pages().length) return
      server.errors.push(`${method} ${path}: ${error.stack ?? error}`)
      await route.abort().catch(() => {})
    }
  })
  await context.route('**/__mode_model/**', (route) => {
    const id = new URL(route.request().url()).pathname.split('/').at(-1)
    return route.fulfill({ contentType: 'model/gltf-binary', body: server.models.get(id).glb })
  })
  await context.route('**/__mode_upload/**', async (route) => {
    const id = new URL(route.request().url()).pathname.split('/').at(-1)
    const bytes = route.request().postDataBuffer()
    try {
      assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], 'export uploads a real rendered PNG')
      server.uploads.get(id).uploaded_parts = [{ part_number: 1, etag: 'qa-upload', size: bytes.length }]
      await route.fulfill({ status: 200, headers: { etag: 'qa-upload' } })
    } catch (error) {
      server.errors.push(String(error))
      await route.abort()
    }
  })
}

async function within(promise, label, timeout = 10_000) {
  let timer
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Timed out: ${label}`)), timeout)
    })])
  } finally {
    clearTimeout(timer)
  }
}

const checks = []
function check(name, run) { checks.push({ name, run }) }
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function waitFor(query, label, timeout = 8000) {
  const deadline = Date.now() + timeout
  do {
    const value = await query()
    if (value) return value
    await sleep(25)
  } while (Date.now() < deadline)
  assert.fail(`Timed out: ${label}`)
}

async function withScene(browser, server, run, { agent = true, width = 1440, height = 900, clock = false } = {}) {
  const context = await browser.newContext({ viewport: { width, height } })
  const page = await context.newPage()
  page.setDefaultTimeout(8000)
  const errors = []
  const dialogs = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('dialog', (dialog) => { dialogs.push(dialog.type()); void dialog.dismiss() })
  const ready = async () => {
    await view(page).waitFor({ timeout: 25_000 })
    await page.waitForFunction(() => window.qa?.camera && window.qa.bridge(), undefined, { timeout: 25_000 })
  }
  try {
    await routes(context, server)
    if (clock) await page.clock.install()
    await page.goto(new URL(`${fixture.pathname.split('/').at(-1)}?agent=${Number(agent)}`, `${base}/`).href)
    await ready()
    await run(page, ready)
    assert.deepEqual(dialogs, [], 'no native dialogs')
    assert.deepEqual([...errors, ...server.errors], [])
  } catch (error) {
    if (errors.length || server.errors.length) throw new Error(`${error.message}\n${[...errors, ...server.errors].join('\n')}`, { cause: error })
    throw error
  } finally {
    for (const gate of server.gates) gate.resolve()
    await context.close()
  }
}

const editor = (p) => p.locator('.cc-scene-editor')
const view = (p) => editor(p).locator('.cc-scene-viewport canvas')
const hint = (p) => editor(p).locator('.cc-scene-hint')
const row = (p, name) => editor(p).getByRole('treeitem').filter({
  has: p.locator('.cc-scene-row-name').filter({ hasText: new RegExp(`^${name}$`) }),
})
const nPanel = (p) => editor(p).getByRole('complementary', { name: '精调浮条' })
const posePanel = (p) => editor(p).getByRole('region', { name: '选中的骨骼' })
const button = (scope, name) => scope.getByRole('button', { name, exact: true })
const prop = (p, name) => editor(p).getByRole('tablist', { name: '属性' }).getByRole('tab', { name, exact: true })
const bar = (p) => editor(p).locator('.cc-scene-timeline-bar')
const ruler = (p) => editor(p).getByRole('slider', { name: '当前帧', exact: true })
const draft = (p) => editor(p).locator('.cc-scene-draft-pill')
const compareBanner = (p) => editor(p).locator('.cc-scene-banner.is-compare')
const card = (p, run) => p.locator(`.cc-agent-turn[data-run="${run}"] .cc-agent-scene-changes`)
// Use the actual text element (button for L1–L3, span for none).
const changeName = (c, name) => c.locator('.cc-agent-scene-name').filter({ hasText: new RegExp(`^${name}$`) })
const changeRow = (c, name) => c.locator('li').filter({ has: changeName(c.page(), name) })
const compare = (c) => button(c, '对比改前画面')
const restoreOne = (c, name) => button(changeRow(c, name), '恢复这一处')
const timelineKey = (p, id, path, frame) => editor(p).getByRole('listbox', { name: '关键帧轨道' }).locator(`[data-key-id="${keyID(id, path, frame)}"]`)
const frameAt = async (p) => Number(await ruler(p).getAttribute('aria-valuenow'))
const objAt = (server, id, frame) => evaluateAt(server.scene, frame).objects.find((o) => o.id === id)
const otherShots = (server, id) => [0, 60].map((f) => objAt(server, id, f))
function assertRotation(actual, expected) {
  assert.ok(actual?.length === 4 && expected?.length === 4)
  const dot = actual.reduce((sum, v, i) => sum + v * expected[i], 0) / (Math.hypot(...actual) * Math.hypot(...expected))
  assert.ok(1 - Math.abs(dot) < 1e-10, `rotation ${actual} differs from ${expected}`)
}

function assertOtherShots(server, id, expected) {
  for (const [index, { pose, ...object }] of otherShots(server, id).entries()) {
    const { pose: before, ...fields } = expected[index]
    assert.deepEqual(object, fields)
    assert.deepEqual(Object.keys(pose ?? {}), Object.keys(before ?? {}))
    for (const [bone, field] of Object.entries(pose ?? {})) {
      assert.deepEqual(field.position, before[bone].position)
      if (field.rotation) assertRotation(field.rotation, before[bone].rotation)
      else assert.equal(before[bone].rotation, undefined)
    }
  }
}

const readBridge = (p) => p.evaluate(() => window.qa.bridge())
const invalidate = (p) => p.evaluate(() => window.qa.invalidate())
const camera = (p) => p.evaluate(() => window.qa.camera)
const viewProjection = (p) => p.evaluate(() => window.qa.viewProjection)
const renderCount = (p) => p.evaluate(() => window.qa.renderCount)
const afterRender = (p, count) => waitFor(async () => await renderCount(p) > count, 'viewport renders the new state')
const renderedProjection = (p, count, compare) => waitFor(
  () => p.evaluate(([count, compare]) => window.qa.renderCount > count && window.qa.renderedCompare === compare && window.qa.viewProjection,
    [count, compare]),
  'viewport renders the requested live or comparison projection',
)
const objectPosition = (p, id) => p.evaluate((id) => window.qa.objectPosition(id), id)
const viewportDimensions = (p) => p.evaluate(() => {
  const view = document.querySelector('.cc-scene-viewport')
  const canvas = view.querySelector('canvas')
  return [view, canvas].flatMap((el) => {
    const { width, height } = el.getBoundingClientRect()
    return [width, height]
  }).concat(canvas.width, canvas.height)
})
function assertSameProjection(actual, expected, label) {
  assert.equal(actual.length, 32)
  assert.equal(expected.length, 32)
  const max = Math.max(...actual.map((value, index) => Math.abs(value - expected[index])))
  assert.ok(max < 1e-12, `${label}: maximum view/projection drift ${max}`)
}
const live = (p) => p.evaluate(() => window.qa.live())
const boneWorld = (p, key) => p.evaluate((key) => window.__sceneGPU.poseBones?.()?.[key]?.world, key)

async function mode(p, value) {
  await editor(p).getByRole('combobox', { name: '模式', exact: true }).click()
  await p.locator(`.cc-scene-select-popup [role="option"][data-value="${value}"]`).click()
  await editor(p).locator(value === 'object' ? '.cc-scene-mode-object' : `.cc-scene-mode[data-mode="${value}"]`).waitFor()
}

async function setFrame(p, f) {
  if (await frameAt(p) === f) return
  await bar(p).getByRole('button', { name: /^第 \d+ 帧$/ }).click()
  await number(editor(p).getByRole('spinbutton', { name: '当前帧号' }), f)
  await waitFor(async () => await frameAt(p) === f, `playhead ${f}f`)
}

async function timeline(p) {
  if (await ruler(p).isVisible()) return
  await button(editor(p), '切换底部工作区').click()
  await ruler(p).waitFor()
}

async function number(input, value) {
  await input.fill(String(value))
  await input.press('Enter')
}

async function command(p, server, action, label) {
  const n = server.commands.length
  await action()
  await waitFor(() => server.commands.length > n, label)
  await waitFor(async () => (await readBridge(p))?.revision === server.revision, `${label} revision`)
  assert.equal(server.commands.length, n + 1, label)
  return server.commands[n].ops
}

async function reverse(p, server) {
  await editor(p).focus()
  return command(p, server, () => p.keyboard.press(`${mod}+KeyZ`), 'a single undo command')
}

function field(scope, bonePath, axis = 'X') {
  return scope.locator(`[data-path="${bonePath}"]`).getByRole('spinbutton', { name: axis, exact: true })
}

async function scrub(p, input, pixels) {
  await input.scrollIntoViewIfNeeded()
  const hit = await point(input)
  await p.mouse.move(...hit)
  await p.mouse.down()
  await p.mouse.move(hit[0] + pixels, hit[1], { steps: 4 })
}

async function point(locator) {
  const bounds = await locator.boundingBox()
  assert.ok(bounds, `Missing bounds for ${locator}`)
  return [bounds.x + bounds.width / 2, bounds.y + bounds.height / 2]
}

async function drag(p, from, to, mouseButton = 'left') {
  await p.mouse.move(...from)
  await p.mouse.down({ button: mouseButton })
  await p.mouse.move(...to, { steps: 4 })
  await p.mouse.up({ button: mouseButton })
}

async function rightClickDuringDrag(p) {
  await p.mouse.down({ button: 'right' })
  await p.mouse.up({ button: 'right' })
}

async function boneSpot(p, a, b) {
  return waitFor(() => p.evaluate(([name, child]) => {
    const bones = window.__sceneGPU.poseBones?.()
    const from = bones?.[name]?.screen
    const to = bones?.[child]?.screen
    if (!from || !to) return null
    const hit = from.map((value, i) => (value + to[i]) / 2)
    return document.elementFromPoint(...hit)?.tagName === 'CANVAS' ? hit : null
  }, [a, b]), `pickable ${a} bone projection`)
}

async function selectArm(p) {
  await p.mouse.click(...await boneSpot(p, 'leftUpperArm', 'leftLowerArm'))
  await posePanel(p).getByRole('button', { name: '左上臂', exact: true }).waitFor()
}

async function enterPose(p) {
  await row(p, '主角').click()
  await mode(p, 'pose')
  await editor(p).focus()
  await p.keyboard.press('Digit1')
  await p.keyboard.press('Period')
  await sleep(650) // Orbit framing uses CameraControls' animated transition.
  await selectArm(p)
}

async function autoKey(p, checked) {
  const toggle = bar(p).getByRole('checkbox', { name: '自动关键帧' })
  await toggle.setChecked(checked)
  await editor(p).focus()
}

async function focusKeyRow(p, path) {
  const focused = p.locator('.cc-dope-tree-row.is-channel[data-focus-target="true"]')
  await focused.waitFor()
  assert.ok(await timelineKey(p, hero, path, 30).count(), `key retained for ${path}`)
  assert.equal(await focused.evaluate((e) => {
    const row = e.getBoundingClientRect()
    const scroller = e.closest('.cc-dope-tree-scroll').getBoundingClientRect()
    return row.bottom > scroller.top && row.top < scroller.bottom
  }), true, 'focused channel is scrolled into view')
}

async function openHeader(p, name) {
  const nav = editor(p).getByRole('navigation', { name: '场景菜单' })
  if (await button(nav, name).isVisible()) await button(nav, name).click()
  else {
    await button(nav, '更多视口操作').click()
    await menuItem(p, name).click()
  }
}

function menuItem(p, name) {
  const menu = p.getByRole('menu')
  // ContextMenu can append a visible shortcut to the accessible name.
  const label = new RegExp(`^${name}(?:$| )`)
  return menu.getByRole('menuitem', { name: label }).or(menu.getByRole('menuitemcheckbox', { name: label }))
}

async function tool(p, name) {
  const toolbar = button(editor(p).getByRole('toolbar', { name: '工具' }), name)
  if (await toolbar.isVisible()) await toolbar.click()
  else {
    await button(editor(p), '更多视口操作').click()
    await menuItem(p, name).click()
  }
}

const facesPicked = async (p) => Number(/已选 (\d+) 个三角形/.exec(await hint(p).textContent())?.[1] ?? 0)
const bonesPicked = async (p) => Number(/已选 (\d+) 根骨骼/.exec(await hint(p).textContent())?.[1] ?? 0)
const picked = (p, query, total) => waitFor(async () => (await query(p)) === total, `selection count ${total}`)
const shotButton = (p, name) => editor(p).locator('.cc-scene-timeline-shot').and(button(editor(p), name))

async function shot(p, n) {
  await timeline(p)
  const shot = markers[n - 1]
  await shotButton(p, shot.name).click()
  await waitFor(async () => await frameAt(p) === shot.frame, shot.name)
}

async function frontFrame(p) {
  await editor(p).focus()
  await p.keyboard.press('Digit1')
  await p.keyboard.press('Period')
  await sleep(650)
}

async function project(p, position) {
  const projected = await p.evaluate((v) => window.qa.project(v), position)
  assert.equal(await p.evaluate(([x, y]) => document.elementFromPoint(x, y)?.tagName, projected), 'CANVAS',
    `3D point ${position} hits the canvas`)
  return projected
}

async function clickWith(p, where, modifier) {
  await p.keyboard.down(modifier)
  try { await p.mouse.click(...where) } finally { await p.keyboard.up(modifier) }
}

check('AC-1 modes, pointer dispatch and the 32-slot shared model menu', async (browser) => {
  const server = new CreativeAPI(scene({ faces: true }))
  await withScene(browser, server, async (p) => {
    await editor(p).locator('.cc-scene-mode-object').waitFor()
    await button(editor(p).getByRole('toolbar', { name: '工具' }), '框选').waitFor()
    await button(editor(p).getByRole('navigation', { name: '场景菜单' }), '物件').waitFor()
    await openHeader(p, '添加')
    const addPopup = p.locator('.cc-scene-menu[role="menu"]')
    await addPopup.waitFor()
    assert.deepEqual(
      await addPopup.locator('.cc-scene-menu-section').allTextContents(),
      ['基础体', '素体', '灯光', '其他'],
      'add menu exposes all object categories',
    )
    for (const label of ['平行光', '点光', '聚光', '面光源', '摄像机', '空物体', '体积（立方体）', '体积（球体）']) {
      await menuItem(p, label).waitFor()
    }
    assert.equal(await addPopup.evaluate((m) => {
      const r = m.getBoundingClientRect()
      const last = m.querySelector('button:last-of-type')?.getBoundingClientRect()
      return m.scrollHeight <= m.clientHeight && r.top >= 0 && r.bottom <= innerHeight && !!last && last.bottom <= r.bottom + 1
    }), true, 'add menu displays all categories without clipping on desktop viewports')
    await p.keyboard.press('Escape')
    assert.equal(await editor(p).locator('.cc-scene-mode').count(), 0)
    const sidebar = button(editor(p), '切换侧栏')
    assert.equal(await sidebar.getAttribute('title'), '切换侧栏')
    await button(editor(p), '快捷键速查').click()
    const sheet = editor(p).getByRole('dialog', { name: '快捷键速查' })
    await sheet.getByRole('heading', { name: '姿态模式' }).waitFor()
    assert.doesNotMatch(await sheet.textContent(), /切换侧栏/)
    await button(sheet, '关闭').click()

    await row(p, '主角').click()
    await clickWith(p, await point(row(p, '方块')), mod)
    assert.equal(await row(p, '主角').getAttribute('aria-selected'), 'true')
    assert.equal(await row(p, '方块').getAttribute('aria-selected'), 'true')
    await row(p, '主角').click()
    await frontFrame(p)
    const fine = button(editor(p), '精调浮条')
    await editor(p).focus()
    await p.keyboard.press('KeyG')
    assert.equal(await fine.isDisabled(), true)
    await fine.evaluate((el) => el.click())
    assert.equal(await nPanel(p).count(), 0)
    await p.keyboard.press('Escape')
    assert.equal(await fine.isEnabled(), true)
    await mode(p, 'pose')
    await openHeader(p, '姿态')
    await menuItem(p, '退出姿态模式').waitFor()
    const deleteKey = menuItem(p, '删除关键帧')
    assert.equal(await deleteKey.isDisabled(), true)
    assert.match(await deleteKey.textContent(), /当前帧没有选中骨骼的关键帧/)
    await p.keyboard.press('Escape')
    const upper = await boneSpot(p, 'leftUpperArm', 'leftLowerArm')
    await p.mouse.click(...upper, { button: 'right' })
    await menuItem(p, '插入关键帧').waitFor()
    assert.equal(await deleteKey.isEnabled(), true)
    await picked(p, bonesPicked, 1)
    await p.keyboard.press('Escape')
    await posePanel(p).getByRole('button', { name: '左上臂' }).waitFor()
    await openHeader(p, '姿态')
    assert.equal(await deleteKey.isEnabled(), true)
    await p.keyboard.press('Escape')
    await p.mouse.dblclick(...upper)
    await picked(p, bonesPicked, 1)
    const lower = await boneSpot(p, 'leftLowerArm', 'leftHand')
    await p.mouse.click(...lower, { button: 'right' })
    await deleteKey.waitFor()
    assert.equal(await deleteKey.isDisabled(), true, 'the selected lower arm has no key here')
    await p.keyboard.press('Escape')
    await p.mouse.click(...upper)
    await clickWith(p, lower, 'Shift')
    await picked(p, bonesPicked, 2)
    await tool(p, 'FK 旋转')
    await p.mouse.move(...upper)
    await p.mouse.down()
    await p.mouse.move(upper[0] + 32, upper[1] - 24, { steps: 4 })
    await waitFor(async () => (await live(p))?.owner === 'viewport:modal', 'FK drag live pose')
    assert.deepEqual(Object.keys((await live(p)).pose).sort(), ['leftLowerArm', 'leftUpperArm'])
    await p.keyboard.press('Escape')
    await p.mouse.up()
    await waitFor(async () => (await live(p)) === null, 'Esc cancels FK drag')
    await p.mouse.move(...upper)
    await p.mouse.down()
    await p.mouse.move(upper[0] + 32, upper[1] - 24, { steps: 4 })
    await waitFor(() => live(p), 'FK drag active before chord')
    await rightClickDuringDrag(p)
    await waitFor(async () => await live(p) === null, 'right click cancels FK before left release')
    await p.mouse.up()
    assert.equal(await p.locator('.cc-scene-menu[role="menu"]').count(), 0)
    assert.equal(server.commands.length, 0)
    await editor(p).focus()
    await p.keyboard.press('KeyR')
    await p.mouse.move(upper[0] + 55, upper[1] - 19)
    await waitFor(async () => (await live(p))?.owner === 'viewport:modal', 'R modal active')
    await p.mouse.click(...upper, { button: 'right' })
    await waitFor(async () => (await live(p)) === null, 'right click cancels R')
    assert.equal(await p.locator('.cc-scene-menu[role="menu"]').count(), 0)
    await picked(p, bonesPicked, 2)

    const modalDrag = async (at, validate) => {
      await p.mouse.move(...at)
      await p.mouse.down()
      await p.mouse.move(at[0] + 40, at[1] - 28, { steps: 4 })
      const current = await waitFor(() => live(p), 'viewport tool preview')
      validate(current.pose)
      await p.keyboard.press('Escape')
      await p.mouse.up()
      await waitFor(async () => await live(p) === null, 'tool drag cancels')
    }
    await tool(p, 'IK 拖动')
    await modalDrag(await boneSpot(p, 'leftHand', 'leftMiddleProximal'), (pose) => {
      assert.ok(pose.leftUpperArm || pose.leftLowerArm)
    })
    await editor(p).focus()
    await p.keyboard.press('KeyA')
    await tool(p, '骨盆位移')
    await modalDrag(await boneSpot(p, 'hips', 'spine'), (pose) => assert.ok(pose.hips.position))
    await tool(p, '选骨骼')
    const hand = await boneSpot(p, 'leftHand', 'leftMiddleProximal')
    await p.mouse.click(...hand)
    await p.mouse.down()
    await p.mouse.move(hand[0] - 35, hand[1] - 25, { steps: 4 })
    const ik = await waitFor(() => live(p), 'Auto-IK drag active before chord')
    assert.ok(ik.pose.leftUpperArm || ik.pose.leftLowerArm)
    await rightClickDuringDrag(p)
    await waitFor(async () => await live(p) === null, 'right click cancels Auto-IK before left release')
    await p.mouse.up()
    assert.equal(await p.locator('.cc-scene-menu[role="menu"]').count(), 0)
    assert.equal(server.commands.length, 0)
    await mode(p, 'object')
    await row(p, '机器人').click()
    await mode(p, 'pose')
    const toolbar = editor(p).getByRole('toolbar', { name: '工具' })
    assert.equal(await button(toolbar, 'IK 拖动').isDisabled(), true)
    assert.equal(await button(toolbar, '骨盆位移').isDisabled(), true)
    assert.match(await button(toolbar, '镜像粘贴').getAttribute('title'), /标准人形/)
    await mode(p, 'object')

    await row(p, '方块').click()
    await frontFrame(p)
    await tool(p, '调整')
    const boxHit = await project(p, objAt(server, box, 0).transform.position)
    const originalBox = await objectPosition(p, box)
    await p.mouse.move(...boxHit)
    await p.mouse.down()
    await p.mouse.move(boxHit[0] + 45, boxHit[1] + 25, { steps: 4 })
    await waitFor(() => fine.isDisabled(), 'object adjustment enters modal drag')
    await waitFor(async () => JSON.stringify(await objectPosition(p, box)) !== JSON.stringify(originalBox), 'object adjustment moves the mesh')
    await rightClickDuringDrag(p)
    await waitFor(() => fine.isEnabled(), 'object adjustment cancelled before left release')
    await p.mouse.up()
    assert.deepEqual(await objectPosition(p, box), originalBox)
    assert.equal(await p.locator('.cc-scene-menu[role="menu"]').count(), 0)
    assert.equal(server.commands.length, 0)
    await mode(p, 'edit')
    await waitFor(async () => /单击选面片/.test(await hint(p).textContent()), 'face picker ready')
    const [x, y] = await point(view(p))
    const hit = [x + 25, y + 4]
    await drag(p, hit, [hit[0] + 4, hit[1]])
    await picked(p, facesPicked, 2)
    await clickWith(p, hit, 'Shift')
    await picked(p, facesPicked, 0)
    await drag(p, [x - 100, y - 80], [x + 100, y + 80])
    const boxed = await waitFor(() => facesPicked(p), 'over-threshold box selects visible triangles')
    await tool(p, '框选面')
    await p.mouse.click(...hit)
    assert.equal(await facesPicked(p), boxed, 'box tool stationary click preserves selection')
    const from = [x - 100, y - 80]
    const to = [x + 100, y + 80]
    for (const [modifier, expected] of [[mod, 0], ['Shift', boxed]]) {
      await p.keyboard.down(modifier)
      try { await drag(p, from, to) } finally { await p.keyboard.up(modifier) }
      await picked(p, facesPicked, expected)
    }
    const beforeOrbit = await camera(p)
    await p.keyboard.down('Alt')
    try { await drag(p, hit, [hit[0] + 65, hit[1] + 25]) } finally { await p.keyboard.up('Alt') }
    await waitFor(async () => JSON.stringify(await camera(p)) !== JSON.stringify(beforeOrbit), 'Alt+left orbits')
    const beforeMiddle = await camera(p)
    await drag(p, hit, [hit[0] - 55, hit[1] - 20], 'middle')
    await waitFor(async () => JSON.stringify(await camera(p)) !== JSON.stringify(beforeMiddle), 'middle button orbits')
    assert.equal(await facesPicked(p), boxed)
    const overlays = button(editor(p), '显示叠加层')
    await overlays.click()
    assert.equal(await overlays.getAttribute('aria-pressed'), 'false')
    await overlays.click()

    await mode(p, 'object')
    await row(p, '共享网格 A').click()
    await frontFrame(p)
    await mode(p, 'edit')
    await tool(p, '选相连面')
    const a = await project(p, [2 - 0.85, 0.07, 0])
    const b = await project(p, [2 - 0.61, 0.07, 0])
    await p.mouse.click(...a)
    await picked(p, facesPicked, 1)
    await clickWith(p, b, 'Shift')
    await picked(p, facesPicked, 2)
    await p.mouse.click(...b)
    await picked(p, facesPicked, 1)
    await openHeader(p, '面')
    await menuItem(p, 'slot_32').waitFor()
    await p.keyboard.press('Escape')
    await prop(p, '材质面板').click()
    const addSidebar = button(editor(p), '+ 新槽位')
    assert.equal(await addSidebar.isDisabled(), true)
    assert.equal(await addSidebar.getAttribute('title'), '材质槽已达 32 个上限')
    await fine.click()
    const addFloating = button(nPanel(p), '+ 新槽位')
    assert.equal(await addFloating.isDisabled(), true)
    assert.equal(await addFloating.getAttribute('title'), '材质槽已达 32 个上限')
    await button(nPanel(p), '关闭精调浮条').click()
    await p.mouse.click(...b, { button: 'right' })
    const menu = p.locator('.cc-scene-menu[role="menu"]')
    await menu.waitFor()
    assert.equal(await menu.getByRole('menuitem', { name: /^slot_\d\d$/ }).count(), 32)
    const addMenu = menu.getByRole('menuitem').filter({ hasText: '+ 新建材质槽' })
    assert.equal(await addMenu.isDisabled(), true)
    assert.match(await addMenu.textContent(), /材质槽已达 32 个上限/)
    assert.equal(await menu.getByRole('menuitem', { name: /只改这个|所有实例/ }).count(), 0)
    assert.equal(await menu.evaluate((m) => {
      const r = m.getBoundingClientRect()
      return m.scrollHeight > m.clientHeight && r.top >= 0 && r.bottom <= innerHeight
    }), true, '32 items fit in a scrollable menu')
    await menuItem(p, 'slot_32').click()
    const fork = editor(p).getByRole('group', { name: '共用模型' })
    await fork.waitFor()
    assert.equal(await fork.count(), 1)
    assert.equal(await button(fork, '所有实例').isEnabled(), true)
    assert.equal(server.commands.length, 0)
    const ops = await command(p, server, () => button(fork, '只改这个').click(), 'one face assignment')
    assert.equal(ops[0].op, 'derive_model')
    assert.deepEqual(Object.keys(ops[0].faces.meshes[0].assign), ['slot_32'])
    assert.notEqual(objAt(server, shared, 0).model.content_revision_id, objAt(server, copy, 0).model.content_revision_id)
  }, { agent: false })
})

check('AC-1 geometry, compact tool routing, held N and one-layer Escape', async (browser) => {
  const server = new CreativeAPI()
  const run = server.run('run_layout', [objectTarget(hero, '主角')])
  server.write(run, [update(hero, { animation: { set: setKeys(arm, eulerDegToQuat([15, 17, -5]), [30]) } })], [update(hero, { pose: { leftUpperArm: { rotation: eulerDegToQuat([15, 17, -5]) } } })], { args: { shot: 'shot2' } })
  await withScene(browser, server, async (p) => {
    const changes = card(p, run.run.id)
    await changeName(changes, '主角').click()
    await timeline(p)
    await p.locator('.cc-scene-camframe-label').filter({ hasText: '机位 2' }).waitFor()
    await editor(p).focus()
    await p.keyboard.down('KeyN')
    await p.keyboard.down('KeyN')
    await p.keyboard.up('KeyN')
    await nPanel(p).waitFor()
    const panelField = field(nPanel(p), arm)
    await panelField.focus()
    await p.keyboard.press('KeyN')
    assert.equal(await nPanel(p).isVisible(), true, 'numeric input keeps N state')
    assert.equal(await panelField.evaluate((input) => document.activeElement === input), true)
    await p.keyboard.press('Escape')
    assert.equal(await nPanel(p).isVisible(), true, 'first Esc leaves numeric input')
    const prompt = p.locator('.cc-prompt-editor[contenteditable="true"]').or(p.locator('.cc-prompt-editor [contenteditable="true"]'))
    await prompt.focus()
    await p.keyboard.press('KeyN')
    await p.keyboard.press('Escape')
    assert.equal(await nPanel(p).isVisible(), true, 'assistant draft owns N and Esc')
    assert.match(await prompt.textContent(), /n/i)
    await editor(p).focus()
    await p.keyboard.press(`${mod}+KeyI`)
    await waitFor(async () => (await bonesPicked(p)) > 1, 'pose shortcut runs with N-Panel open')
    await p.keyboard.press(`${mod}+KeyI`)
    await picked(p, bonesPicked, 1)

    for (const [width, height] of [[1440, 900], [1280, 800], [1200, 800], [1024, 768]]) {
      await p.setViewportSize({ width, height })
      await waitFor(() => p.evaluate((w) => window.innerWidth === w, width), `window resized to ${width}`)
      await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
      if (width < 1200) {
        await waitFor(async () => !(await agentPanel(p).isVisible()), 'narrow viewport parks assistant until prioritized')
        await showAgent(p)
        await waitFor(async () => (await view(p).boundingBox()).width < 760, 'narrow viewport relayout')
      }
      const nav = editor(p).getByRole('navigation', { name: '场景菜单' })
      await waitFor(async () => {
        const { width } = await view(p).boundingBox()
        return (await nav.evaluate((el) => el.classList.contains('is-compact'))) === (width < 760)
      }, 'header switches at 760 px of viewport')
      const dimensions = await waitFor(async () => {
        const d = await viewportDimensions(p)
        return Math.abs(d[0] - d[2]) < 1 && Math.abs(d[1] - d[3]) < 1 && d
      }, `canvas matches viewport at ${width}px`)
      const count = await renderCount(p)
      await compare(changes).click()
      await compareBanner(p).waitFor()
      await afterRender(p, count)
      assert.deepEqual(await viewportDimensions(p), dimensions, `compare keeps viewport and canvas dimensions at ${width}px`)
      const rects = await p.evaluate(() => {
        const rect = (selector) => document.querySelector(selector).getBoundingClientRect()
        const stage = rect('.cc-scene-view-stage')
        const view = rect('.cc-scene-viewport')
        const panel = rect('.cc-scene-npanel')
        const banner = rect('.cc-scene-banner.is-compare')
        const bottom = rect('.cc-scene-bottom-dock')
        const { margin, radius, hit } = window.qa.axisWidget
        const axis = { x: view.right - margin, y: view.top + margin }
        const axisBottom = axis.y + radius + hit
        return { width: view.width, height: view.height, panelTop: panel.top - stage.top,
          axisGap: panel.top - axisBottom,
          axisClear: !document.elementFromPoint(axis.x, axis.y)?.closest('.cc-scene-view-notices'),
          axisLeftGap: axis.x - radius - hit - banner.right,
          bannerTop: banner.top - stage.top, bannerPanelGap: panel.left - banner.right,
          bottomGap: bottom.top - stage.bottom, panelBottom: stage.bottom - panel.bottom }
      })
      assert.ok(rects.width >= 520, JSON.stringify(rects))
      assert.ok(rects.panelTop >= 120 && rects.axisGap >= 0 && rects.panelBottom >= -1, JSON.stringify(rects))
      assert.ok(rects.height > 150 && rects.bannerTop >= 0 && rects.bottomGap >= -1, JSON.stringify(rects))
      assert.ok(rects.axisClear && rects.axisLeftGap >= 0 && rects.bannerPanelGap >= 0, JSON.stringify(rects))
      await hitTarget(button(editor(p), '构图辅助线'))
      await hitTarget(nPanel(p).getByRole('group', { name: '相对静止姿态 XYZ（°）' }).getByRole('spinbutton', { name: 'Z', exact: true }))
      if (width !== 1024) {
        await button(compareBanner(p), '切回改后画面').click()
        await compareBanner(p).waitFor({ state: 'detached' })
        assert.deepEqual(await viewportDimensions(p), dimensions, `return to live keeps viewport and canvas dimensions at ${width}px`)
      }
    }
    const overflow = button(editor(p), '更多视口操作')
    const narrowDimensions = await viewportDimensions(p)
    await overflow.click()
    await menuItem(p, '姿态').waitFor()
    await menuItem(p, 'FK 旋转').waitFor()
    // A menu is the only layer dismissed by this Esc.
    await p.keyboard.press('Escape')
    await p.getByRole('menu').waitFor({ state: 'detached' })
    await compareBanner(p).waitFor()
    assert.equal(await nPanel(p).isVisible(), true)
    await prompt.focus()
    await p.keyboard.press('Escape')
    assert.equal(await compareBanner(p).isVisible(), true, 'assistant input protects compare')
    await editor(p).focus()
    await p.keyboard.press('Escape')
    await compareBanner(p).waitFor({ state: 'detached' })
    assert.deepEqual(await viewportDimensions(p), narrowDimensions, 'return to live keeps viewport and canvas dimensions at 1024px')
    assert.equal(await nPanel(p).isVisible(), true)
    await p.keyboard.press('Escape')
    await nPanel(p).waitFor({ state: 'detached' })
    await picked(p, bonesPicked, 1)
    await p.keyboard.press('Escape')
    await picked(p, bonesPicked, 0)
    await tool(p, 'FK 旋转')
    assert.match(await hint(p).textContent(), /拖动骨骼旋转/)
    assert.equal(await p.locator('select').count(), 0)
    assert.equal(await p.evaluate(() => Array.from(document.querySelectorAll('*')).filter((el) =>
      [getComputedStyle(el), getComputedStyle(el, '::before'), getComputedStyle(el, '::after')].some((style) =>
        style.backdropFilter && style.backdropFilter !== 'none')).length), 0)
  })
})

async function hitTarget(target) {
  await target.scrollIntoViewIfNeeded()
  assert.equal(await target.evaluate((el) => {
    const r = el.getBoundingClientRect()
    return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
  }), true, `elementFromPoint hits ${target}`)
}

check('AC-2 drafts, typed context, live owners and one local undo', async (browser) => {
  const server = new CreativeAPI()
  await withScene(browser, server, async (p) => {
    await timeline(p)
    await setFrame(p, 30)
    await autoKey(p, false)
    await enterPose(p)
    const x = field(posePanel(p), arm, 'X')
    for (const auto of [false, true]) {
      await autoKey(p, auto)
      const remote = server.hold('document')
      await invalidate(p)
      await remote.started()
      // Serve the already pending document read during the 300 ms typing window.
      // Keep the page clock stopped so the field must resolve on unmount.
      await p.clock.pauseAt(await p.evaluate(() => Date.now() + 100))
      try {
        await x.fill('63.25')
        assert.equal(await x.inputValue(), '63.25')
        const at = await p.evaluate(() => performance.now())
        server.apply([update(hero, { locked: true })])
        remote.release()
        await remote.done()
        await waitFor(async () => await x.count() === 0, 'remote lock unmounts the pending pose input')
        assert.ok(await p.evaluate(() => performance.now()) - at < 300)
        await p.clock.runFor(350)
        assert.equal(await draft(p).count(), 0)
        assert.equal(server.commands.length, 0)
      } finally {
        await p.clock.resume()
      }
      server.apply([update(hero, { locked: false })])
      await invalidate(p)
      await waitFor(async () => (await readBridge(p))?.revision === server.revision, 'remote unlock reaches the editor')
      await enterPose(p)
    }
    await autoKey(p, false)
    await editor(p).focus()
    await p.keyboard.press('KeyN')
    const floatingX = field(nPanel(p), arm, 'X')
    await x.waitFor()
    await floatingX.waitFor()
    assert.equal(await posePanel(p).getByRole('group', { name: '相对静止姿态 XYZ（°）' }).count(), 1)
    const start = Number(await x.inputValue())
    const rigBefore = await boneWorld(p, 'leftLowerArm')
    await scrub(p, x, 78)
    await waitFor(async () => (await live(p))?.owner === 'pose-panel:leftUpperArm', 'property panel owns pose preview')
    await waitFor(async () => JSON.stringify(await boneWorld(p, 'leftLowerArm')) !== JSON.stringify(rigBefore), 'real bone moves during panel scrub')
    assert.equal(server.commands.length, 0)
    await p.keyboard.press('Escape')
    await p.mouse.up()
    assert.equal(await live(p), null)
    assert.equal(await nPanel(p).isVisible(), true)

    await scrub(p, floatingX, 78)
    await waitFor(async () => (await live(p))?.owner === 'npanel:leftUpperArm', 'floating panel owns pose preview')
    await p.mouse.up()
    await draft(p).waitFor()
    assert.equal(await draft(p).evaluate((pill) => {
      const sample = document.createElement('span')
      sample.style.color = 'var(--warning)'
      pill.append(sample)
      const warning = getComputedStyle(sample).color
      sample.remove()
      return getComputedStyle(pill).color === warning
    }), true, 'the queued draft carries the warning accent')
    assert.equal(server.commands.length, 0)
    assert.notEqual(Number(await x.inputValue()), start)
    await editor(p).focus()
    await p.keyboard.press(`${mod}+KeyZ`)
    await draft(p).waitFor({ state: 'detached' })
    assert.equal(Number(await x.inputValue()), start)
    assert.equal(server.commands.length, 0, 'one local undo issues zero commands')

    // 30f and 38f have the same evaluated quaternion. Change frame by clicking
    // the marker directly after filling the input, without waiting out its timer.
    await setFrame(p, 38)
    const before = structuredClone(server.scene)
    assert.equal(Number(await x.inputValue()), start)
    await x.fill('31.75')
    await shotButton(p, '分镜 2').click()
    await waitFor(async () => await frameAt(p) === 30, 'left 38f while editing')
    await sleep(350)
    assert.equal(Number(await x.inputValue()), start, 'same-valued new frame is untouched')
    assert.deepEqual(server.scene, before)
    // A successful old-frame flush or a cancelled edit are both safe.
    await setFrame(p, 38)
    const oldValue = Number(await x.inputValue())
    assert.ok(Math.abs(oldValue - start) < 0.1 || Math.abs(oldValue - 31.75) < 0.11)
    await setFrame(p, 30)

    // Switch to the adjacent bone immediately after starting typed input.
    await x.fill('24')
    await p.mouse.click(...await boneSpot(p, 'leftLowerArm', 'leftHand'))
    const lowerX = field(posePanel(p), lowerArm)
    await lowerX.waitFor()
    await sleep(350)
    assert.equal(Number(await lowerX.inputValue()), 0)
    assert.equal(server.commands.length, 0)

    // Keep parent and child selected and edit the parent row.
    await clickWith(p, await boneSpot(p, 'leftUpperArm', 'leftLowerArm'), 'Shift')
    await picked(p, bonesPicked, 2)
    await number(x, 45)
    assert.equal(Number(await lowerX.inputValue()), 0, 'parent row cannot edit its child')
    await editor(p).focus()
    await p.keyboard.press('KeyR')
    const [vx, vy] = await point(view(p))
    await p.mouse.move(vx + 35, vy - 26)
    await waitFor(async () => (await live(p))?.owner === 'viewport:modal', 'viewport R owns preview')
    await p.evaluate(() => document.querySelector('.cc-scene-npanel header button').click())
    await nPanel(p).waitFor({ state: 'detached' })
    assert.equal((await live(p))?.owner, 'viewport:modal', 'unmounting floating fields leaves R intact')
    await p.keyboard.press('Escape')
    await waitFor(async () => await live(p) === null, 'R cancels only its preview')

    await setFrame(p, 0) // A frame without the uncommitted drafts exercised above.
    await autoKey(p, true)
    await scrub(p, x, 100)
    await waitFor(async () => (await live(p))?.owner === 'pose-panel:leftUpperArm', 'property scrub in progress')
    const remoteQuat = eulerDegToQuat([10, 52, -5])
    server.apply([update(hero, { animation: { set: setKeys(arm, remoteQuat, [0]) } })])
    await invalidate(p)
    await waitFor(async () => (await readBridge(p))?.revision === server.revision, 'remote changes a different Euler axis')
    await waitFor(async () => await live(p) === null, 'stale scrub is cancelled')
    await p.mouse.up()
    assert.equal(server.commands.length, 0)
    const remote = objAt(server, hero, 0).pose.leftUpperArm.rotation
    assert.ok(Math.abs(remote.reduce((dot, value, i) => dot + value * remoteQuat[i], 0)) > 0.999999)
  }, { agent: false, clock: true })
})

check('AC-2 base pose, first-key baseline, auto keys, hips, Auto-IK and model replacement', async (browser) => {
  const server = new CreativeAPI(scene({ keyed: false }))
  await withScene(browser, server, async (p) => {
    await shot(p, 2)
    // Perspective looking from the front makes the multi-joint rig pickable.
    await enterPose(p)
    await autoKey(p, false)
    const x = field(posePanel(p), arm)
    const writeBase = () => command(p, server, () => number(x, 25), 'unkeyed channel writes base pose once')
    const base = await writeBase()
    assert.ok(base.some((op) => op.updates?.some((item) => item.object_id === hero &&
      item.pose?.leftUpperArm?.rotation && !item.animation)))
    await reverse(p, server)
    assert.equal(objAt(server, hero, 30).pose?.leftUpperArm, undefined)
    const storedHero = () => server.scene.objects.find((o) => o.id === hero)
    await writeBase()
    await editor(p).focus()
    await command(p, server, () => p.keyboard.press('KeyI'), 'first key writes single frame 30 and restores base')
    assert.equal(storedHero().pose?.leftUpperArm, undefined, 'base pose restored to rest')
    assert.deepEqual(storedHero().animation?.[arm]?.keys.map((k) => k.frame), [30])
    assert.ok(objAt(server, hero, 30).pose?.leftUpperArm?.rotation)

    await autoKey(p, true)
    const at30 = objAt(server, hero, 30).pose.leftUpperArm.rotation
    const ops = await command(p, server, () => number(x, 35), 'auto key writes one command')
    const patches = ops.flatMap((op) => op.updates?.filter((item) => item.object_id === hero).map((item) => item.animation) ?? [])
    assert.equal(patches.every((patch) => patch && !('marker_id' in patch)), true)
    assert.ok(patches[0].set.some(({ path, frame }) => path === arm && frame === 30))
    assert.equal(storedHero().pose?.leftUpperArm, undefined)
    await reverse(p, server)
    assertRotation(objAt(server, hero, 30).pose.leftUpperArm.rotation, at30)

    // A selects the rig; make hips active using the real row, then compare both surfaces.
    await p.keyboard.press('KeyA')
    const hips = posePanel(p).getByRole('button', { name: '骨盆', exact: true })
    await hips.click()
    await editor(p).focus()
    await p.keyboard.press('KeyN')
    const hipsPath = 'pose.hips.position'
    const hipsX = field(nPanel(p), hipsPath)
    const hipsY = field(posePanel(p), hipsPath, 'Y')
    await nPanel(p).getByRole('group', { name: '骨盆位移 XYZ（m）' }).waitFor()
    for (const [input, owner] of [[hipsX, 'npanel:hips'], [hipsY, 'pose-panel:hips']]) {
      await scrub(p, input, 55)
      await waitFor(async () => (await live(p))?.owner === owner, `${owner} previews hips displacement`)
      assert.ok((await live(p)).pose.hips.position.some((v) => v !== 0))
      await p.keyboard.press('Escape')
      await p.mouse.up()
      await waitFor(async () => await live(p) === null, `${owner} cleanup`)
    }
    await command(p, server, () => number(hipsX, 180), 'floating hips field clamps +100')
    assert.equal(objAt(server, hero, 30).pose.hips.position[0], 100)
    await command(p, server, () => number(hipsY, -190), 'property hips field clamps -100')
    assert.deepEqual(objAt(server, hero, 30).pose.hips.position.slice(0, 2), [100, -100])
    await reverse(p, server)
    await reverse(p, server)
    await editor(p).focus()
    await p.keyboard.press('KeyN')

    await autoKey(p, false)
    await frontFrame(p)
    await tool(p, '选骨骼')
    const hand = await boneSpot(p, 'leftHand', 'leftMiddleProximal')
    await p.mouse.click(...hand)
    await posePanel(p).getByRole('button', { name: '左手', exact: true }).waitFor()
    await drag(p, hand, [hand[0] - 35, hand[1] - 25])
    // The selected hand's drag records its pending upper/lower arm paths.
    await waitFor(async () => (await readBridge(p))?.revision === server.revision, 'IK command converges')
    await editor(p).focus()
    await command(p, server, () => p.keyboard.press('KeyI'), 'I includes the Auto-IK chain')
    const animation = storedHero().animation
    assert.deepEqual(animation[arm].keys.map((k) => k.frame), [30])
    assert.deepEqual(animation[lowerArm].keys.map((k) => k.frame), [30])
    assert.equal(storedHero().pose?.leftLowerArm, undefined)

    await mode(p, 'object')
    await prop(p, '骨骼姿态').click()
    await button(editor(p), '替换模型…').click()
    const picker = p.getByRole('dialog', { name: /替换「主角」的模型/ })
    await picker.getByRole('tab', { name: '我的', exact: true }).click()
    const swap = await command(p, server, () => picker.getByRole('option', { name: '机器人', exact: true }).click(), 'replace model from the pose tab')
    assert.ok(swap.some((op) => op.op === 'set_instance_model' && op.drop_incompatible_pose &&
      op.object_id === hero && op.model.content_revision_id === 'ccrv_robot'))
  }, { agent: false })
})

async function showDope(p) {
  await timeline(p)
  await button(bar(p), '摄影表').click()
}

async function expandChanges(c) {
  const more = c.getByRole('button', { name: /^展开其余/ })
  if (await more.isVisible()) await more.click()
}

const agentPanel = (p) => p.locator('.cc-agent-panel')
async function showAgent(p) {
  if (!(await agentPanel(p).isVisible())) await button(editor(p), '助手').click()
  await agentPanel(p).waitFor()
}

const envTab = '世界环境'
const renderTab = '渲染设置'
const focusedChannel = (p) => p.locator('.cc-dope-tree-row.is-channel[data-focus-target="true"]')
const focusSearch = (p) => p.getByRole('searchbox', { name: '搜索通道', exact: true })

check('AC-3 live SSE and reload: L1/L2/L3/none, highlights, exact channel focus and late bake', async (browser) => {
  const server = new CreativeAPI()
  const main = server.run('run_live', [
    objectTarget(hero, '主角'), objectTarget(fill, '轮廓灯'), unitTarget('environment', envTab),
    objectTarget(box, '无动画方块', 'modified', [`object:${box}`]), unitTarget('objects', '层级结构'),
    unitTarget('render', renderTab), unitTarget('timeline', '时间线'),
  ], { live: true })
  const raised = eulerDegToQuat([24, 17, -5])
  server.write(main, [update(hero, { animation: { set: setKeys(arm, raised, [30]) } })],
    [update(hero, { pose: { leftUpperArm: { rotation: raised } } })], { args: { shot: 'shot2' } })
  server.write(main, [
    update(fill, { animation: { set: setKeys(intensity, 45, [30, 60]) } }),
    update(box, { name: '无动画方块' }),
    { op: 'set_environment', environment: { ...server.scene.environment, ambient: { color: '#fff4e4', intensity: 0.8 } },
      animation: { set: setKeys(ambient, 0.8, [30, 60]) } },
    { op: 'set_render', animation: { set: setKeys(exposure, 0.7, [30, 60]) } },
    { op: 'set_timeline', timeline: { range: { start: 0, end: 60 } } },
  ])
  const truncated = server.run('run_truncated', [objectTarget(fill, '截断灯光')])
  server.write(truncated, [update(fill, { animation: { set: setKeys(intensity, 50, [30]) } })],
    [update(fill, { light: { intensity: 50 } })], { args: { shot: 'shot2' },
      receipt: { success: true, item_id: 'result_preview', byte_size: 72_000, read_tool: 'read_result', preview: '{…' } })
  const reverted = server.run('run_revert', [objectTarget(fill, '局部撤回')])
  server.write(reverted, [update(fill, { animation: { set: setKeys(intensity, 45, [30]) } })],
    [{ op: 'revert_run', run_id: truncated.run.id }], { receipt: {
      written_revision: Number(server.revision) + 1, restored: [{ object_id: fill }], restored_count: 1, skipped: [{ object_id: hero }],
    } })
  const bakedUnit = `object:${oid('baked')}`
  const bake = server.run('run_bake', [objectTarget(oid('baked'), '迟到模型', 'added', [bakedUnit, `${bakedUnit}:content`])])
  const task = {
    handle: 'cctask_mode_bake', revision: '1', state: 'running', mode: 'background', run_id: bake.run.id,
    tool_key: 'write_model', tool_step_id: 'step_bake',
  }
  const bakeBlock = server.write(bake, [], [], { tool: 'write_model', task,
    receipt: { task_handle: task.handle, state: 'running' } })

  await withScene(browser, server, async (p, ready) => {
    const changes = card(p, main.run.id)
    await showAgent(p)
    await waitFor(() => server.streams > 0, 'real run event stream opened')
    assert.equal(await changes.count(), 0)
    main.stream.resolve()
    await changes.waitFor()
    const firstStreamCount = server.streams
    const baking = card(p, bake.run.id)
    await baking.getByText('模型生成后将更新改动清单').waitFor()
    const modelWrite = server.apply([{ op: 'add_objects', objects: [
      model(oid('baked'), '迟到模型', 20, 'ccrv_pillar', [-5, 0, 0]),
    ] }], { actor: 'agent', run: bake.run.id })
    bake.revisions.push(modelWrite.revision)
    bakeBlock.payload.task = { ...task, revision: '2', state: 'succeeded',
      result: { written_revision: Number(modelWrite.revision), object_ids: [oid('baked')] } }
    server.unavailableChanges.add(bake.run.id)
    await invalidate(p)
    await waitFor(() => server.detailReads.filter((id) => id === bakeBlock.id).length === 2, 'late background bake re-reads detail')
    const failed = p.getByRole('status').filter({ hasText: '本轮改动暂时读不出来' })
    await failed.waitFor()
    assert.equal(await button(failed, '重试').isEnabled(), true)
    server.unavailableChanges.delete(bake.run.id)
    await button(failed, '重试').click()
    await changeName(baking, '迟到模型').waitFor()
    await failed.waitFor({ state: 'detached' })

    async function locations() {
      await expandChanges(changes)
      await showDope(p)
      await setFrame(p, 38)
      await changeName(changes, '主角').click()
      await waitFor(async () => await frameAt(p) === 30, 'L1 jumps to shot 2')
      await p.locator('.cc-scene-mode[data-mode="pose"]').waitFor()
      await p.locator('.cc-scene-camframe-label').filter({ hasText: '机位 2' }).waitFor()
      await posePanel(p).getByRole('button', { name: '左上臂', exact: true }).waitFor()
      assert.equal(await prop(p, '骨骼姿态').getAttribute('aria-selected'), 'true')
      assert.equal(await row(p, '主角').getAttribute('aria-selected'), 'true')
      await focusKeyRow(p, arm)
      const n = server.commands.length
      await ruler(p).focus()
      await p.keyboard.press('KeyX')
      assert.equal(await timelineKey(p, hero, arm, 30).getAttribute('aria-selected'), 'false')
      assert.equal(server.commands.length, n, 'a focus highlight is not a selected key')

      await setFrame(p, 38)
      await changeName(changes, envTab).click()
      assert.equal(await frameAt(p), 38, 'L3 with mixed/global evidence preserves playhead')
      assert.equal(await prop(p, envTab).getAttribute('aria-selected'), 'true')
      assert.equal(await row(p, '主角').getAttribute('aria-selected'), 'true')
      await p.locator('.cc-scene-mode[data-mode="pose"]').waitFor()

      await changeName(changes, '轮廓灯').click()
      assert.equal(await frameAt(p), 38, 'L2 with multiple frames preserves playhead')
      await button(changeRow(changes, '轮廓灯'), '60 帧').click()
      await waitFor(async () => await frameAt(p) === 60, 'clicking the explicit chip jumps to 60f')

      await focusSearch(p).fill('灯光强度')
      await button(p.locator('.cc-scene-dope-tree'), '仅看选中').click()
      await changeName(changes, '无动画方块').click()
      assert.equal(await row(p, '无动画方块').getAttribute('aria-selected'), 'true')
      assert.equal(await focusSearch(p).inputValue(), '灯光强度')
      assert.equal(await button(p.locator('.cc-scene-dope-tree'), '仅看选中').getAttribute('aria-pressed'), 'true')
      const hierarchy = changeRow(changes, '层级结构')
      assert.equal(await hierarchy.locator('button').count(), 0)
      assert.match(await hierarchy.textContent(), /层级调整不能单独恢复/)
      assert.equal(await frameAt(p), 60)

      const extra = [card(p, truncated.run.id), card(p, reverted.run.id), baking]
      for (const [target, name] of extra.map((c, i) => [c, ['截断灯光', '局部撤回', '迟到模型'][i]])) {
        await changeName(target, name).click()
        assert.equal(await frameAt(p), 60, `${name} preserves the playhead`)
      }
      return changes.locator('li').evaluateAll((entries) => entries.map((li) => ({
        name: li.querySelector('.cc-agent-scene-name').textContent,
        locate: li.querySelector('.cc-agent-scene-name').tagName,
        frames: [...li.querySelectorAll('.cc-agent-scene-frames button')].map((b) => b.textContent),
        scope: li.querySelector('.cc-agent-scene-scope, .cc-agent-scene-blocked')?.textContent,
      })))
    }

    const sse = await locations()
    await p.reload()
    await ready()
    await showAgent(p)
    await changes.waitFor()
    assert.deepEqual(await locations(), sse, 'complete entry shape and observed localization agree after reload')
    assert.equal(server.streams, firstStreamCount, 'reload uses persisted finished snapshots')
    // Exercise real amber signals and the two global edit paths before expiration.
    await changeName(changes, '主角').click()
    await p.locator('.cc-scene-row.is-agent-highlighted').filter({ hasText: '主角' }).waitFor()
    await p.locator('.cc-scene-row.is-agent-highlighted').filter({ hasText: '轮廓灯' }).waitFor()
    for (const label of [envTab, renderTab]) await waitFor(async () =>
      await prop(p, label).getAttribute('data-agent-highlighted') === 'true', `${label} highlight`)
    await focusKeyRow(p, arm)
    const tree = p.locator('.cc-scene-dope-tree')
    await tree.locator('.is-object[data-agent-highlighted="true"]').filter({ hasText: '主角' }).waitFor()
    assert.equal(await focusedChannel(p).getAttribute('data-agent-highlighted'), 'true')
    const selectedOnly = button(tree, '仅看选中')
    if (await selectedOnly.getAttribute('aria-pressed') === 'true') await selectedOnly.click()
    const lightChannel = tree.locator('.is-channel').filter({ hasText: '灯光强度' })
    assert.equal(await lightChannel.getAttribute('data-agent-highlighted'), null, 'a changed object does not tint every channel')
    await changeName(changes, envTab).click()
    await tree.locator('.is-scene[data-agent-highlighted="true"]').waitFor()
    await autoKey(p, false)
    const envInput = editor(p).locator(`[data-path="${ambient}"]`).getByRole('spinbutton', { name: '强度', exact: true })
    await number(envInput, 1.1)
    await hint(p).filter({ hasText: '改动已暂存为本地草稿' }).waitFor()
    const before = server.commands.length
    assert.equal(await draft(p).isVisible(), true)
    // A direct Dope Sheet write reaches the same notice for scene channels.
    await timelineKey(p, SCENE_TARGET, ambient, 30).click({ button: 'right' })
    await menuItem(p, '删除关键帧').click()
    await waitFor(() => server.commands.length === before + 1, 'one global key deletion')
    await hint(p).filter({ hasText: '改动已正常生效' }).waitFor()
    await changeName(changes, '主角').click()
    await focusKeyRow(p, arm)
    assert.equal(await focusedChannel(p).getAttribute('data-agent-highlighted'), 'true')
    await p.clock.fastForward(60_001)
    await waitFor(async () => await p.locator('.cc-scene-row.is-agent-highlighted').count() === 0, 'object amber expires')
    assert.equal(await prop(p, envTab).getAttribute('data-agent-highlighted'), null)
    assert.equal(await prop(p, renderTab).getAttribute('data-agent-highlighted'), null)
    assert.equal(await focusedChannel(p).getAttribute('data-agent-highlighted'), null)
    assert.equal(await focusedChannel(p).getAttribute('data-focus-target'), 'true')

    await p.setViewportSize({ width: 1150, height: 800 })
    await waitFor(async () => !(await agentPanel(p).isVisible()), 'narrow viewport parks assistant while left panel has priority')
    await showAgent(p)
    await changeName(changes, '主角').click()
    await p.locator('.cc-scene-mode[data-mode="pose"]').waitFor()
    assert.equal(await agentPanel(p).isVisible(), true, 'narrow L1 leaves assistant open')
  }, { clock: true })
})

check('AC-3 preview arbitration, frozen camera, missing-camera fallback and history confirmation', async (browser) => {
  const initial = scene()
  const camera2 = initial.objects.find((o) => o.id === markers[1].camera_object_id)
  initial.objects = initial.objects.filter((o) => o !== camera2)
  const server = new CreativeAPI(initial)
  const a = server.run('run_compare_a', [objectTarget(hero, '主角')])
  const raised = eulerDegToQuat([25, 17, -5])
  server.write(a, [
    { op: 'add_objects', objects: [camera2] }, update(hero, { animation: { set: setKeys(arm, raised, [30]) } }),
  ], [update(hero, { pose: { leftUpperArm: { rotation: raised } } })], { args: { shot: 'shot2' } })
  const b = server.run('run_compare_b', [unitTarget('render', renderTab)])
  server.write(b, [{ op: 'set_render', render: { exposure_ev: 0.7 } }])
  const first = server.run('run_first_revision', [unitTarget('environment', envTab)])
  first.revisions.push('1')
  server.write(first, [], [{ op: 'set_environment' }], { receipt: { written_revision: 1 } })

  await withScene(browser, server, async (p) => {
    const ca = card(p, a.run.id)
    const cb = card(p, b.run.id)
    const disabled = compare(card(p, first.run.id))
    await disabled.waitFor()
    assert.equal(await disabled.isDisabled(), true)
    assert.match(await disabled.getAttribute('title'), /首版/)
    await changeName(ca, '主角').click()
    await p.locator('.cc-scene-mode[data-mode="pose"]').waitFor()
    await autoKey(p, false)
    const x = field(posePanel(p), arm)
    await number(x, 50)
    await draft(p).waitFor()
    const drafted = await x.inputValue()
    await button(editor(p), '历史').click()
    const history = editor(p).getByRole('complementary', { name: '历史版本' })
    await history.waitFor()

    const h = server.hold('revision', (rev) => rev === '2')
    await history.getByRole('button', { name: /第 2 版/ }).click()
    await h.started()
    const before = await viewProjection(p)
    const beforeCompare = await renderCount(p)
    await compare(ca).click()
    await compareBanner(p).getByText(/第 1 版/).waitFor()
    await compareBanner(p).getByText('改前版本尚未创建此机位，已锁定当前视角').waitFor()
    assert.equal(await button(editor(p), '相机视图').getAttribute('aria-pressed'), 'true')
    assert.equal(await button(compareBanner(p), '恢复到此版本').count(), 0)
    h.release()
    await h.done()
    assert.equal((await readBridge(p)).compare.runID, a.run.id)
    await p.locator('.cc-scene-mode[data-mode="pose"]').waitFor()
    assert.equal(await row(p, '主角').getAttribute('aria-selected'), 'true')
    assert.equal(before[31], 0, 'perspective projection')
    const locked = await renderedProjection(p, beforeCompare, true)
    assertSameProjection(locked, before, 'enter perspective compare')
    const [vx, vy] = await point(view(p))
    await drag(p, [vx, vy], [vx + 80, vy + 40], 'middle')
    assertSameProjection(await viewProjection(p), locked, 'navigation during perspective compare')

    const perspectiveResize = await renderCount(p)
    await p.setViewportSize({ width: 1740, height: 1250 })
    const resizedPerspective = await waitFor(async () => {
      const matrices = await renderedProjection(p, perspectiveResize, true)
      const [width, height] = await viewportDimensions(p)
      return Math.abs(matrices[21] / matrices[16] - width / height) < 1e-12 && matrices
    }, 'camera view follows resized viewport aspect')
    const picture = pictureSize(3 / 2)
    const framingFill = (matrices) => Math.min(1, matrices[21] / matrices[16] / (picture.width / picture.height))
    assert.notEqual(framingFill(resizedPerspective), framingFill(locked), 'resize changes the fit of the 3:2 camera frame')
    assert.ok(Math.abs(resizedPerspective[21] - locked[21] * framingFill(resizedPerspective) / framingFill(locked)) < 1e-12,
      'resize keeps the camera picture fitted in the viewport')
    await p.setViewportSize({ width: 1740, height: 900 })
    await waitFor(async () => Math.abs((await viewProjection(p))[16] - locked[16]) < 1e-12 &&
      Math.abs((await viewProjection(p))[21] - locked[21]) < 1e-12, 'original camera projection returns at its original size')
    assertSameProjection(await viewProjection(p), locked, 'resize back to the captured perspective')

    const beforeLive = await renderCount(p)
    await button(ca, '切回改后画面').focus()
    await p.keyboard.press('Escape')
    await compareBanner(p).waitFor({ state: 'detached' })
    assertSameProjection(await renderedProjection(p, beforeLive, false), before, 'exit perspective compare')
    assert.equal(await x.inputValue(), drafted)
    assert.equal(await draft(p).isVisible(), true)
    await p.locator('.cc-scene-camframe-label').filter({ hasText: '机位 2' }).waitFor()

    await editor(p).focus()
    await p.keyboard.press('Digit5')
    const ortho = await waitFor(async () => {
      const matrices = await viewProjection(p)
      return matrices[31] === 1 && matrices
    }, 'orthographic viewport projection')
    const orthoRender = await renderCount(p)
    await compare(ca).click()
    await compareBanner(p).waitFor()
    assertSameProjection(await renderedProjection(p, orthoRender, true), ortho, 'enter orthographic compare')
    const beforeResize = await renderCount(p)
    await p.setViewportSize({ width: 1540, height: 1000 })
    const resized = await waitFor(async () => {
      const matrices = await renderedProjection(p, beforeResize, true)
      const [width, height] = await viewportDimensions(p)
      return Math.abs(matrices[21] / matrices[16] - width / height) < 1e-12 && matrices
    }, 'orthographic compare follows resized viewport aspect')
    assert.ok(Math.abs(resized[21] - ortho[21]) < 1e-12, 'resize keeps orthographic vertical field')
    const orthoExit = await renderCount(p)
    await button(compareBanner(p), '切回改后画面').click()
    assertSameProjection(await renderedProjection(p, orthoExit, false), resized, 'exit resized orthographic compare')
    await p.setViewportSize({ width: 1740, height: 900 })
    await editor(p).focus()
    await p.keyboard.press('Digit5')
    await waitFor(async () => (await viewProjection(p))[31] === 0, 'restore perspective viewport')

    for (const action of ['locate', 'cancel']) {
      const gate = server.hold('revision', (rev) => rev === '1')
      await compare(ca).click()
      await gate.started()
      await button(ca, '取消读取').waitFor()
      if (action === 'locate') await changeName(ca, '主角').click()
      else await button(ca, '取消读取').click()
      gate.release()
      await gate.done()
      assert.equal((await readBridge(p)).compare, null)
      assert.equal((await readBridge(p)).loading, null)
      assert.equal(await frameAt(p), 30)
    }

    // Active A has put its own lock in the editor. An in-flight B keeps its
    // request when restoring A releases that lock.
    await compare(ca).click()
    await compareBanner(p).waitFor()
    const next = server.hold('revision', (rev) => rev === '2')
    await compare(cb).click()
    await next.started()
    await restoreOne(ca, '主角').click()
    await changeRow(ca, '主角').getByText('已恢复', { exact: true }).waitFor()
    await compareBanner(p).waitFor({ state: 'detached' })
    next.release()
    await next.done()
    await compareBanner(p).getByText(/第 2 版/).waitFor()
    assert.equal((await readBridge(p)).compare.runID, b.run.id)
    await button(compareBanner(p), '切回改后画面').click()

    // Face selection also survives a compare, including its overlay count.
    await row(p, '方块').click()
    await mode(p, 'edit')
    await editor(p).focus()
    await p.keyboard.press('KeyA')
    const allFaces = await waitFor(() => facesPicked(p), 'face selection before compare')
    await compare(cb).click()
    await compareBanner(p).waitFor()
    await p.locator('.cc-scene-mode[data-mode="edit"]').waitFor()
    assert.equal(await row(p, '方块').getAttribute('aria-selected'), 'true')
    await button(compareBanner(p), '切回改后画面').click()
    await picked(p, facesPicked, allFaces)

    await mode(p, 'object')
    await frontFrame(p)
    const beforeGizmo = await renderCount(p)
    await tool(p, '移动')
    await afterRender(p, beforeGizmo)
    const pending = server.hold('revision', (rev) => rev === '2')
    await compare(cb).click()
    await pending.started()
    const original = await objectPosition(p, box)
    const [gx, gy] = await project(p, objAt(server, box, 30).transform.position)
    await p.mouse.move(gx - 3, gy + 2)
    await p.mouse.move(gx, gy)
    await p.mouse.down()
    await p.mouse.move(gx + 65, gy, { steps: 6 })
    await waitFor(async () => JSON.stringify(await objectPosition(p, box)) !== JSON.stringify(original), 'real transform handle is dragging')
    const writes = server.commands.length
    const reads = server.documentReads
    server.apply([update(box, { name: '远端改名方块' })])
    await invalidate(p)
    await sleep(550)
    assert.equal(server.documentReads, reads, 'external read waits for the held 3D handle')
    pending.release()
    await pending.done()
    await compareBanner(p).waitFor()
    await waitFor(async () => (await readBridge(p))?.revision === server.revision,
      'compare releases the held handle and refreshes the externally changed live head')
    await p.mouse.up()
    await button(compareBanner(p), '切回改后画面').click()
    await row(p, '远端改名方块').waitFor()
    assert.equal(server.commands.length, writes, 'unmounting a held handle sends no transform')

    server.rejectCommand = (ops) => ops[0].op === 'update_objects'
    await editor(p).focus()
    for (const key of ['KeyG', 'KeyX', 'Digit1', 'Enter']) await p.keyboard.press(key)
    const conflicts = p.locator('.cc-scene-conflicts')
    const reapply = button(conflicts, '重新应用我的修改')
    await reapply.waitFor()
    assert.equal(await reapply.isEnabled(), true)
    server.rejectCommand = undefined
    await compare(cb).click()
    await compareBanner(p).waitFor()
    await conflicts.getByText('请先切回实时画面后再处理冲突').waitFor()
    assert.equal(await reapply.isDisabled(), true)
    const beforeReapply = server.commands.length
    await reapply.evaluate((el) => el.click())
    assert.equal(server.commands.length, beforeReapply)
    assert.equal(await button(conflicts, '放弃').isEnabled(), true)
    await button(compareBanner(p), '切回改后画面').click()
    assert.equal(await reapply.isEnabled(), true)
    await button(conflicts, '放弃').click()
    await conflicts.waitFor({ state: 'detached' })

    await history.getByRole('button', { name: /第 1 版/ }).click()
    await button(editor(p), '恢复到此版本').click()
    const confirm = p.getByRole('alertdialog', { name: '恢复到第 1 版', exact: true })
    await confirm.waitFor()
    // A new live head while the dialog is open does not replace its source.
    server.apply([{ op: 'set_render', render: { exposure_ev: 0.2 } }])
    await invalidate(p)
    await waitFor(async () => (await readBridge(p))?.revision === server.revision, 'head advances behind history dialog')
    await confirm.waitFor()
    const n = server.commands.length
    await button(confirm, '恢复').click()
    await waitFor(() => server.commands.length === n + 1, 'whole-scene restore command')
    assert.deepEqual(server.commands[n].ops, [{ op: 'restore', revision: '1' }])
  }, { width: 1740 })
})

check('AC-4 scene A: one local restore refresh, durable draft, follow-up and single-shot export', async (browser) => {
  const server = new CreativeAPI()
  const priorHero = otherShots(server, hero)
  const initialArm = objAt(server, hero, 30).pose.leftUpperArm.rotation
  const run = server.run('run_creation', [
    objectTarget(rim, '暖色逆光灯', 'added', [`object:${rim}`, `object:${rim}:content`]),
    objectTarget(hero, '主角'),
  ])
  const warm = lightObject(rim, '暖色逆光灯', 6, '#ffbe80')
  warm.visible = false
  warm.animation = {
    visible: channel(...[0, 30, 60].map((f) => ({ ...keyframe(f, f === 30), interp: 'constant' }))),
    [intensity]: channel(...[0, 30, 60].map((f) => keyframe(f, f === 30 ? 60 : 20))),
  }
  const raised = eulerDegToQuat([54, 17, -5])
  server.write(run, [
    { op: 'add_objects', objects: [warm] },
    update(hero, { animation: { set: setKeys(arm, raised, [30]) } }),
  ], [
    { op: 'add_objects', objects: [{ ...warm, only_in_shot: true }] },
    update(hero, { pose: { leftUpperArm: { rotation: raised } } }),
  ], { args: { shot: 'shot2' }, receipt: { written_revision: 2, added_object_ids: [rim] } })
  const savedRim = structuredClone(objAt(server, rim, 30))
  const priorRim = otherShots(server, rim)
  assertOtherShots(server, hero, priorHero)
  assert.equal(objAt(server, rim, 0).visible, false)
  assert.equal(objAt(server, rim, 60).visible, false)
  const addition = server.runChanges(run).entries.find(({ target }) => target.object_id === rim).restore
  assert.deepEqual(addition.units, [`object:${rim}`, `object:${rim}:content`])
  assert.equal(addition.expected.objects, server.units.objects)

  await withScene(browser, server, async (p, ready) => {
    const changes = card(p, run.run.id)
    const warning = changeRow(changes, '暖色逆光灯').getByText('移除新增物件', { exact: true })
    await warning.waitFor()
    assert.equal(await warning.getAttribute('data-destructive'), 'true')
    assert.match(await warning.getAttribute('title'), /回退至第 1 版.*物件列表/)
    const scope = changeRow(changes, '主角').getByText('完整内容单元', { exact: true })
    assert.match(await scope.getAttribute('title'), /全部骨骼姿态\/动画.*第 1 版/)
    await changeName(changes, '主角').click()
    await compare(changes).click()
    await compareBanner(p).waitFor()

    const pending = server.hold('changes', (runID) => runID === run.run.id)
    server.apply([{ op: 'set_render', render: { exposure_ev: 0.05 } }])
    await invalidate(p)
    await pending.started()
    const during = server.changesReads.length
    server.apply([{ op: 'set_render', render: { exposure_ev: 0.075 } }])
    await invalidate(p)
    await invalidate(p)
    await waitFor(async () => (await readBridge(p))?.revision === server.revision, 'new head while one card GET is held')
    assert.equal(server.changesReads.length, during, 'card GET is single flight')
    pending.release()
    await pending.done()
    await waitFor(() => server.changesReads.length === during + 1, 'one pending card refresh runs')
    await sleep(550)
    assert.equal(server.changesReads.length, during + 1)

    // Hold a read containing the old restore buttons. Inject an unrelated
    // revision to start it, leaving both recoverable scopes unchanged.
    const stale = server.hold('changes', (runID) => runID === run.run.id)
    server.apply([{ op: 'set_render', render: { exposure_ev: 0.1 } }])
    await invalidate(p)
    await stale.started()
    await waitFor(async () => (await readBridge(p))?.revision === server.revision, 'unrelated revision loaded')
    const reads = server.documentReads
    const cardReads = server.changesReads.length
    const restores = server.commands.length
    await restoreOne(changes, '主角').click()
    await changeRow(changes, '主角').getByText('已恢复', { exact: true }).waitFor()
    await compareBanner(p).waitFor({ state: 'detached' })
    await waitFor(async () => (await readBridge(p))?.revision === server.revision, 'restored scene reached the viewport')
    const armX = field(posePanel(p), arm)
    await waitFor(async () => Math.abs(Number(await armX.inputValue()) - 10) < 0.11, 'restored arm in properties')
    stale.release()
    await stale.done()
    await sleep(550) // Let the real card's pending 500 ms reload window expire.
    assert.equal(await restoreOne(changes, '主角').count(), 0, 'old GET cannot put back the restore button')
    assert.equal(server.documentReads - reads, 1, 'one editor invalidation read')
    assert.equal(server.changesReads.length - cardReads, 1, 'one card reload')
    assert.equal(server.commands.length - restores, 1)
    assert.deepEqual(server.commands.at(-1).ops[0].units, [`object:${hero}:content`])
    assertRotation(objAt(server, hero, 30).pose.leftUpperArm.rotation, initialArm)
    assert.deepEqual(objAt(server, rim, 30), savedRim)
    assertOtherShots(server, hero, priorHero)

    await changeName(changes, '暖色逆光灯').click()
    await timeline(p)
    await autoKey(p, false)
    const lamp = editor(p).locator(`[data-path="${intensity}"]`).getByRole('spinbutton', { name: '强度（cd）', exact: true })
    const before = server.commands.length
    await number(lamp, 75)
    await draft(p).waitFor()
    assert.equal(server.commands.length, before)
    assert.equal(await restoreOne(changes, '暖色逆光灯').isEnabled(), true)
    await editor(p).focus()
    await p.keyboard.press('Space')
    await waitFor(() => p.evaluate(() => window.qa.playing), 'preview plays')
    await p.keyboard.press('Space')
    await waitFor(() => p.evaluate(() => window.qa.playing === false), 'preview pauses')
    await shot(p, 2)
    assert.equal(Number(await lamp.inputValue()), 75, 'draft comes back at 30f')
    assert.equal(await restoreOne(changes, '暖色逆光灯').isEnabled(), true)
    await editor(p).focus()
    await command(p, server, () => p.keyboard.press('KeyI'), 'commit warm-light draft')
    await changeRow(changes, '暖色逆光灯').getByText(/不可恢复：之后你又改过/).waitFor()
    assert.equal(objAt(server, rim, 30).light.intensity, 75)
    assert.deepEqual(otherShots(server, rim), priorRim)

    await button(editor(p), '还原节点').click()
    await editor(p).waitFor({ state: 'detached' })
    await p.evaluate(() => window.qa.openScene(true))
    await ready()
    await waitFor(() => p.evaluate(() => window.qa.sceneContext()?.documentID === 'cwdoc_mode_qa'), 'reopened scene reports selection context')
    await changeRow(changes, '主角').getByText('已恢复', { exact: true }).waitFor()
    // Reopening restores the saved selection (暖色逆光灯); pick another object first so selecting 暖色逆光灯 registers as a fresh pending reference.
    await row(p, '方块').click()
    await changeName(changes, '暖色逆光灯').click()
    const prompt = p.locator('.cc-prompt-editor')
    await prompt.locator('[data-pending]').waitFor()
    await prompt.focus()
    await p.keyboard.press('End')
    await p.keyboard.type('的色温继续偏暖一点')
    await prompt.locator('[data-ref]').waitFor()
    await button(agentPanel(p), '发送').click()
    await waitFor(() => server.requests.length === 1, 'follow-up leaves through the real composer')
    // Assert the two outbound reference forms. The mocked 422 stops before a second assistant run.
    const payload = server.requests[0]
    assert.equal(payload.scene_context.document_id, doc)
    assert.deepEqual(payload.scene_context.selected_object_ids, [])
    assert.ok(payload.instruction.instruction_segments.some((segment) =>
      segment.type === 'scene_ref' && segment.document_id === doc && segment.object_ids?.includes(rim)))

    await prop(p, '输出与导出').click()
    const output = editor(p).locator('.cc-scene-output')
    await button(output, '清空').click()
    await output.getByRole('checkbox', { name: '选择导出 分镜 2', exact: true }).check()
    await button(output, '导出「分镜 2」…').click()
    const dialog = p.getByRole('dialog', { name: '导出分镜', exact: true })
    await dialog.waitFor()
    for (const [i, m] of markers.entries()) assert.equal(await dialog.getByLabel(new RegExp(m.name)).isChecked(), i === 1)
    const lineArt = dialog.getByLabel('线稿', { exact: true })
    if (await lineArt.isChecked()) await lineArt.uncheck()
    await button(dialog, '导出').click()
    await dialog.getByText(/已成功导出 \d+ 张分镜图到画布/).waitFor({ timeout: 90_000 })
    assert.equal(server.exports.length, 1)
    assert.deepEqual(server.exports[0].shots.map(({ marker_id }) => marker_id), ['shot2'])
    assert.equal(server.exports[0].scene_revision, server.revision)
    assertOtherShots(server, hero, priorHero)
    assert.deepEqual(otherShots(server, rim), priorRim)
  })
})

check('AC-4 scene B: Dope Sheet conflict, another agent write and third batch skipped on 409', async (browser) => {
  const server = new CreativeAPI()
  const run = server.run('run_conflicts', [
    objectTarget(hero, '主角'), objectTarget(fill, '轮廓灯'), unitTarget('environment', envTab),
    unitTarget('render', renderTab), unitTarget('timeline', '时间线'),
  ])
  server.write(run, [
    update(hero, { animation: { set: setKeys(arm, eulerDegToQuat([35, 20, 12]), [30]) } }),
    update(fill, { animation: { set: setKeys(intensity, 42, [30, 60]) } }),
    { op: 'set_environment', environment: { ...server.scene.environment, ambient: { color: '#ffd0b8', intensity: 1.2 } } },
    { op: 'set_render', render: { exposure_ev: 0.7 } },
    { op: 'set_timeline', timeline: { range: { start: 0, end: 75 } } },
  ])
  await withScene(browser, server, async (p) => {
    const changes = card(p, run.run.id)
    await changeName(changes, '轮廓灯').click()
    await showDope(p)
    await setFrame(p, 30)
    const key = timelineKey(p, fill, intensity, 30)
    await key.scrollIntoViewIfNeeded()
    const spacing = await p.locator('.cc-scene-timeline-head').evaluate((head) =>
      Number.parseFloat(head.style.left) / Number(head.textContent))
    assert.ok(spacing > 0)
    const [kx, ky] = await point(key)
    await command(p, server, () => drag(p, [kx, ky], [kx + 4 * spacing, ky]), 'move a key through the Dope Sheet')
    await changeRow(changes, '轮廓灯').getByText(/不可恢复：之后你又改过/).waitFor()
    assert.ok(server.scene.objects.find((o) => o.id === fill).animation[intensity].keys.some(({ frame }) => frame === 34))
    await command(p, server, async () => {
      await timelineKey(p, fill, intensity, 34).click({ button: 'right' })
      await menuItem(p, '删除关键帧').click()
    }, 'delete a key through the Dope Sheet')
    await changeRow(changes, '轮廓灯').getByText(/不可恢复：之后你又改过/).waitFor()
    const next = server.run('run_other_agent', [unitTarget('render', renderTab)])
    server.write(next, [{ op: 'set_render', render: { exposure_ev: 1.2 } }])
    await invalidate(p)
    await changeRow(changes, renderTab).getByText(/不可恢复：之后助手的其他运行又改过/).waitFor()

    const batches = server.runChanges(run).undo_all
    assert.deepEqual(batches.map(({ units }) => units), [[`object:${hero}:content`], ['environment'], ['timeline']])
    // Inject a real racing edit to the second scope at POST time. The mock's
    // normal expected-unit validation must return the 409.
    server.rejectCommand = (ops) => {
      if (ops[0].op === 'restore_units' && ops[0].units[0] === 'environment') {
        server.apply([{ op: 'set_environment', environment: {
          ...server.scene.environment, ambient: { color: '#eaeaff', intensity: 3 },
        } }])
      }
      return false
    }
    const n = server.commands.length
    await button(changes, '撤销本轮').click()
    await changes.getByRole('status').filter({ hasText: '撤销了一部分：其余的地方刚被修改，没有覆盖，清单已重新读取' }).waitFor()
    assert.deepEqual(server.commands.slice(n).map(({ ops }) => ops[0].units), [[`object:${hero}:content`], ['environment']])
    await changeRow(changes, '主角').getByText('已恢复', { exact: true }).waitFor()
    await changeRow(changes, envTab).getByText(/不可恢复：之后你又改过/).waitFor()
    assert.equal(server.scene.environment.ambient.intensity, 3)
    assert.equal(server.scene.timeline.range.end, 75, 'third batch is untouched')
    assert.equal(server.scene.render.exposure_ev, 1.2)
  })
})

const selected = checks.filter(({ name }) => !only || name.includes(only))
assert.ok(selected.length, `No checks match MODE_CONTEXT_UX_E2E_ONLY=${only}`)
let browser
const failures = []
try {
  await writeFile(fixture, fixtureHtml, { flag: 'wx' })
  browser = await chromium.launch({ headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] })
  for (const { name, run } of selected) {
    const start = Date.now()
    try {
      await run(browser)
      console.log(`ok   ${name} (${Date.now() - start} ms)`)
    } catch (error) {
      failures.push(error)
      console.error(`FAIL ${name}\n${error.stack ?? error}`)
    }
  }
} finally {
  try { await browser?.close() } finally { await rm(fixture, { force: true }) }
}
console.log(`${selected.length - failures.length}/${selected.length} Chromium checks passed`)
if (failures.length) process.exitCode = 1
