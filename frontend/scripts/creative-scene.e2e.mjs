// C1 scene editor in a real browser, against an in-memory scene server.
// Run with the frontend Vite server on CREATIVE_SCENE_URL (default :5179):
//   node scripts/creative-scene.e2e.mjs
// The server applies operations with the client's own copy of the semantics
// (state/apply.ts); the Go tests own the real ones. Every check gets a fresh
// browser context.
import assert from 'node:assert/strict'
import { execSync, spawn } from 'node:child_process'
import { crc32, deflateSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { Box3, Euler, Matrix4, PerspectiveCamera, Quaternion, Ray, Vector3 } from 'three'
import { applyOps, clearPoses, unitChannels, withUnitChannels } from '../src/creative-scene/state/apply.ts'
import { evaluateAt } from '../src/creative-scene/timeline/evaluate.ts'
import { completeSky } from '../src/creative-scene/world/physicalSky.ts'
import { documentAzimuth, sunVector } from '../src/creative-scene/world/astro.ts'
import { positionToDoc, positionToView } from '../src/creative-scene/space.ts'
import { Refraction } from 'astronomy-engine'
import { changedUnits } from '../src/creative-scene/state/intents.ts'
import { worldOf } from '../src/creative-scene/state/world.ts'
import { defaultModuleCode } from '../src/creative-scene/sandbox/template.ts'
import { inspect } from '../src/creative-scene/sandbox/inspect.ts'
import { capModel, equivalence, hallScene, multiPart, primitives, scaleScene } from './scene-stress.mjs'

const DOC = 'cwdoc_scene'
const fixture = new URL('../.scene-editor-qa.html', import.meta.url)
const canvasFixture = new URL('../.scene-canvas-qa.html', import.meta.url)
await writeFile(
  fixture,
  `<html><body style="margin:0"><div id="root" class="cc-workspace" style="width:100vw;height:100vh"></div><script>window.__sceneTest = true; const q = new URLSearchParams(location.search); if (q.has('nomerge')) window.__sceneNoMerge = true; if (q.has('gpu')) window.__sceneGPUHooks = Object.fromEntries(q.get('gpu').split(',').map((k) => k.split(':')).map(([k, v]) => [k, v === undefined ? true : Number.isNaN(Number(v)) ? v : Number(v)]))</script><script type="module">
import React, {StrictMode, useState} from 'react';
import {createRoot} from 'react-dom/client';
import '/src/index.css';
import '/src/creative-canvas/editor/workspace.css';
import SceneEditor from '/src/creative-scene/SceneEditor.tsx';
import {SceneRenderer} from '/src/creative-scene/render/sceneRenderer.ts';
import SSRTraceNode from '/src/creative-scene/render/nodes/SSRTraceNode.js';
if (new URLSearchParams(location.search).has('startup')) {
  window.__startup = {tasks: [], builds: {}, last: null};
  const render = SceneRenderer.prototype.render;
  SceneRenderer.prototype.render = function(...args) { window.__startup.last = this; return render.apply(this, args) };
  const build = SSRTraceNode.prototype._buildSSRMaterial;
  SSRTraceNode.prototype._buildSSRMaterial = function(...args) {
    const counts = window.__startup.builds;
    counts[this.id] = (counts[this.id] || 0) + 1;
    return build.apply(this, args);
  };
  new PerformanceObserver(list => window.__startup.tasks.push(...list.getEntries().map(e => ({at: e.startTime, ms: e.duration})))).observe({type: 'longtask'});
}

import SaveModelDialog from '/src/creative-canvas/editor/SaveModelDialog.tsx';
import {useSceneHost} from '/src/creative-scene/host/launcher.ts';
import {sceneContext} from '/src/creative-scene/context.ts';
import {notifyCanvasInvalidate} from '/src/creative-canvas/editor/canvasEvents.ts';
import {setAuthenticated} from '/src/auth/session.ts';
setAuthenticated({access_token:'local-test',expires_in:3600,token_type:'Bearer'},{id:'qa-account',username:'qa'});
try { localStorage.setItem('creative-scene:first-run-seen', '1') } catch {}
window.__invalidate = notifyCanvasInvalidate;
window.__context = () => sceneContext.getState();
window.__closed = 0;
window.__screenshots = [];
const placeScreenshot = (file) => { if (window.__screenshotReject) throw new Error('画布暂不可编辑'); window.__screenshots.push(file); };
// Like main.tsx: StrictMode mounts, unmounts and mounts again in development.
// 「还原节点」 closes the editor; window.__reopen() opens it again in the same page.
// ?host=1 mounts the page's job launcher too, as WorkspacePage does, and hands it to the editor.
// ?library=1 hands the editor the canvas page's 「存入资产库」 dialog; a save makes the asset panel read again.
// ?nomerge=1 draws every model part on its own, as before scene-performance P1 (models/merge.ts).
// ?gpu=forceWebGL,traceBudget:4096,traceShade:albedo,… sets those gpuTestHooks (on, to the number, or to the word) before the viewport's device is made (render/gpu.ts).
function Editor({host}) {
  const [open, setOpen] = useState(true);
  const [saving, setSaving] = useState(null);
  const [tick, setTick] = useState(0);
  const [notice, setNotice] = useState('');
  window.__reopen = () => setOpen(true);
  const query = new URLSearchParams(location.search);
  const group = React.createElement('select', {name:'group'}, React.createElement('option', {value:''}, '不归类'), React.createElement('option', {value:'cgrp_qa'}, '柱子'));
  return open
    ? React.createElement(React.Fragment, null,
        React.createElement(SceneEditor, {documentID:'${DOC}', host, onClose:()=>{window.__closed++; setOpen(false)}, ...(query.has('export') ? {canvasID:'ccv_qa', sceneNodeID:'cwnode_qa'} : {}), ...(query.has('library') ? {onSaveModel: setSaving, libraryTick: tick} : {}), ...(query.has('screenshot') ? {onPlaceScreenshot: placeScreenshot} : {})}),
        saving && React.createElement(SaveModelDialog, {key: saving.target.objectID, request: saving, groupField: group, groupName: () => '柱子', onSaved: (n) => { setNotice(n); setTick((t) => t + 1) }, onClose: () => setSaving(null)}),
        notice && React.createElement('p', {id:'notice'}, notice))
    : React.createElement('p', {id:'closed'}, 'closed');
}
function WithHost() {
  const launcher = useSceneHost('qa-account').launcher;
  window.__launcher = launcher;
  return React.createElement(Editor, {host: launcher});
}
const App = new URLSearchParams(location.search).has('host') ? WithHost : Editor;
createRoot(document.getElementById('root')).render(React.createElement(StrictMode, null, React.createElement(App)));
</script></body></html>`,
)
// The canvas page module graph, without the editor: three must not load.
await writeFile(
  canvasFixture,
  `<html><body><script type="module">
import '/src/creative-canvas/editor/WorkspacePage.tsx';
window.__loaded = true;
</script></body></html>`,
)
const base = process.env.CREATIVE_SCENE_URL || 'http://localhost:5179'
const browser = await chromium.launch({ headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const close = (a, b, eps = 1e-6) => Math.abs(a - b) < eps

const identity = () => ({ position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] })

// The editor's default template as the sandbox exports it (the shared fixture).
const testdata = new URL('../../backend/internal/creativeglb/testdata/', import.meta.url)
const templateGLB = readFileSync(new URL('exported-template.glb', testdata))
const templateManifest = JSON.parse(readFileSync(new URL('cases.json', testdata), 'utf8')).find((c) => c.name === 'exported-template').manifest
const templateSchema = {
  height: { type: 'number', default: 3, min: 1, max: 12, step: 0.1, unit: 'm', label: '高度' },
  radius: { type: 'number', default: 0.25, min: 0.1, max: 1, step: 0.01, unit: 'm', label: '半径' },
  style: { type: 'enum', default: 'round', options: ['round', 'square'], label: '柱身' },
  broken: { type: 'boolean', default: false, label: '断裂' },
}
const templateParams = { height: 3, radius: 0.25, style: 'round', broken: false }
const placement = (id) => `object:${id}`
const content = (id) => `object:${id}:content`
/** JSON with object keys sorted, for comparing material assignments. */
const canonical = (v) => JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x))

/**
 * A scene as the server reads it out: a physical sky completed with the fields it left out (backend sky.go completeSky), the night sky among
 * them, and the timeline of a scene without one (backend completeTimeline).
 */
const served = (scene) => {
  const out = structuredClone(scene)
  out.environment.sky = completeSky(out.environment.sky)
  out.render = { ...out.render, transparent_background: out.render.transparent_background ?? false }
  out.timeline ??= { fps: 24, markers: [] }
  return out
}

/** P8 (backend checkShotKeys): every channel keyed at every shot; the gaps as details.missing lists them. */
const shotKeyGaps = (scene) =>
  (scene.timeline?.markers ?? []).flatMap((m) =>
    scene.objects.flatMap((o) =>
      Object.entries(o.animation ?? {})
        .filter(([, ch]) => !ch.keys.some((k) => k.frame === m.frame))
        .map(([path]) => ({ object_id: o.id, path, marker_id: m.id, frame: m.frame })),
    ),
  )

/** One scene document with revisions, conflict checks and trash. */
class SceneServer {
  constructor() {
    this.title = '棚拍布景'
    this.scene = {
      environment: {
        sky: { kind: 'procedural', sun_elevation_deg: 35, sun_azimuth_deg: 135, turbidity: 3 },
        ambient: { color: '#ffffff', intensity: 0.4 },
        fog: null,
      },
      render: { mode: 'clay', exposure_ev: 0, engine: 'workbench', resolution: '2k' },
      objects: [
        {
          id: 'sobj_ground',
          kind: 'primitive',
          name: '地面',
          parent_id: null,
          order: 0,
          transform: identity(),
          visible: true,
          locked: true,
          primitive: { builtin: 'ground@1', params: { size: 40 } },
        },
      ],
    }
    this.revision = 1
    this.unitRevs = { meta: '1', environment: '1', render: '1', objects: '1', [placement('sobj_ground')]: '1', [content('sobj_ground')]: '1' }
    this.trashedAt = null
    this.receipts = new Map()
    this.commands = []
    this.history = [this.record(['*'], [], null)]
    this.reads = 0
    this.hold = null
    // Code models: staged uploads, committed revisions and their GLBs.
    this.uploads = new Map()
    this.uploadBytes = new Map()
    this.models = new Map()
    // Images material slots texture with, as PNG bytes by revision (C5c1).
    this.images = new Map()
    // Built-in texture files read (C5c2), and whether the library is imported: if not, each read is a 503.
    this.textureReads = []
    this.texturesImported = true
    // Built-in model files read (scene-pose-system), and whether they are imported: if not, each read is a 503.
    this.modelReads = []
    this.modelsImported = true
    // A directory of the real files (<sha256>.jpg, or a local store's <sha256>.jpg/content, or convert.mjs's
    // textures/ and models/): served instead of the checker. Without it a built-in model is not there (503).
    this.builtinDir = null
    // Milliseconds an image takes to arrive: later than a picture would be drawn without waiting for it.
    this.imageDelayMs = 0
    this.discarded = []
    this.rejectUploadAfter = null
    this.mediaMissing = new Set()
    this.modelSeq = 0
    // Set to a promise to keep uploads from completing until it settles.
    this.uploadHold = null
    // The assistant's client jobs: what the editor lists, and what a page claims.
    this.jobs = []
    this.claimable = []
    this.claims = []
    this.completes = []
    // Exports the editor submitted.
    this.exports = []
    // Models saved into the asset library, by source revision and materials; every save request.
    this.assets = new Map()
    this.saves = []
    // Set to make the next new library copy find its thumbnail upload expired.
    this.expireThumbnail = false
    // The asset panel's list, the queries it sent, and the single assets it read.
    this.library = []
    /** [content revision, title] of the images on the canvas a ?export=1 scene sits on. */
    this.canvasImages = []
    this.assetQueries = []
    this.assetReads = []
    // POST /assets/from-glb (scene-glb-import): every request, and the result of each operation, replayed.
    this.importRequests = []
    this.imports = new Map()
  }
  /** An image asset on the library list (CreativeLibraryAsset), its content the image the server holds under rev. */
  imageAsset(rev, title) {
    const id = `ccas_img_${rev}`
    return {
      id, title, description: '', kind: 'image', revision: '1', content_id: `cc_${rev}`, content_revision_id: rev, unavailable: false, is_favorite: false,
      created_at: '2026-10-16T09:00:00Z', deleted_at: null, purge_after: null, group_ids: [], tag_ids: [], rating: 0, palette: [],
      content: { id: rev, content_id: `cc_${rev}`, kind: 'image', sequence: '1', payload: {}, truncated: false, media: [{ role: 'thumbnail', mime: 'image/png', width: 64, height: 64, byte_size: 1 }] },
    }
  }
  /** A model asset in the library: a library copy of the seeded revision with these materials, without its code. Returns the copy's revision. */
  libraryAsset(rev, title, materials = {}) {
    return this.listAsset(this.libraryCopy(rev, materials), title)
  }
  /** A library copy on the asset list, with the materials and faces it was saved with. Returns the copy's revision. */
  listAsset(copy, title) {
    const m = this.models.get(copy)
    const { content_id, materials } = m
    const { code: _code, ...generator } = m.generator
    this.library.push({
      id: `ccas_${this.library.length + 1}`, title, description: '', kind: 'model', revision: '1', content_id, content_revision_id: copy,
      content: { id: copy, content_id, kind: 'model', sequence: '1', truncated: false, payload: { model: { format: 'glb', manifest: m.manifest, generator, name_hint: m.name_hint, materials, faces: m.faces ?? null, source_revision_id: m.source } },
        media: [{ role: 'original', blob_id: 'glb', mime: 'model/gltf-binary', byte_size: m.glb.byteLength, width: null, height: null, duration_ms: null }, { role: 'thumbnail', blob_id: 'png', mime: 'image/png', byte_size: 64, width: 256, height: 256, duration_ms: null }] },
      unavailable: false, is_favorite: false, rating: null, palette: [], created_at: '2026-10-20T00:00:00Z', deleted_at: null, purge_after: null, group_ids: [], tag_ids: [],
    })
    return copy
  }
  /** New content copying a model revision with materials, as saving into the library writes it. */
  libraryCopy(rev, materials, thumbnail = null) {
    const m = this.models.get(rev)
    const copy = `ccrv_copy${++this.modelSeq}`
    this.models.set(copy, { ...m, content_id: `ccnt_copy${this.modelSeq}`, materials, source: m.source ?? rev, thumbnail })
    return copy
  }
  /** Whether a content is a library copy, which commit_model never continues. */
  isCopy(contentID) {
    return [...this.models.values()].some((m) => m.content_id === contentID && m.source)
  }
  /** POST /assets/from-scene-model: a copy of the instance's model and materials, if the editor saw its current version. */
  saveModel(body) {
    const p = body.payload
    this.saves.push(body)
    const unit = content(p.object_id)
    const current = this.unitRevs[unit] ?? null
    if (current !== p.expected_object_rev)
      return [409, { error: { code: 'creative_document_conflict', message: '文档已被修改', details: { conflicts: [{ unit, expected_rev: p.expected_object_rev, current_rev: current }] } } }]
    const object = this.object(p.object_id)
    const rev = object.model.content_revision_id
    const src = this.models.get(rev)
    // The effective slots: the GLB's and those its face assignment made (backend library.go assignedSlots).
    const slots = new Set([...src.manifest.slots.map((x) => x.id), ...(src.faces?.meshes ?? []).flatMap((m) => Object.keys(m.assign))])
    const materials = Object.fromEntries(Object.entries(object.material_slots ?? {}).filter(([k]) => slots.has(k)))
    const key = `${src.source ?? rev} ${canonical(materials)}`
    const existing = this.assets.get(key)
    if (existing) return [200, { ...existing, reused: true }]
    const u = this.uploads.get(p.thumbnail_upload_id)
    if (this.expireThumbnail || !u || u.state !== 'ready' || u.consumed || u.kind !== 'image') {
      this.expireThumbnail = false
      return [409, { error: { code: 'creative_upload_unavailable', message: '暂存上传已失效' } }]
    }
    u.consumed = true
    const copy = this.libraryCopy(rev, materials, this.uploadBytes.get(p.thumbnail_upload_id))
    const asset = { asset_id: `ccas_${this.assets.size + 1}`, revision: '1', title: p.target.title, description: '', content_revision_id: copy, library_revision: '1', tag_mapping: {}, tags_created: [], tags_reused: [], reused: false }
    this.assets.set(key, asset)
    return [201, asset]
  }
  /** POST /assets/from-scene-material: a copy of the slot's assignment, if the editor saw its current version (Epic api: 材质存入资产库). */
  saveMaterial(body) {
    const p = body.payload
    this.saves.push(body)
    const unit = content(p.object_id)
    const current = this.unitRevs[unit] ?? null
    if (current !== p.expected_object_rev)
      return [409, { error: { code: 'creative_document_conflict', message: '文档已被修改', details: { conflicts: [{ unit, expected_rev: p.expected_object_rev, current_rev: current }] } } }]
    const slot = this.object(p.object_id)?.material_slots?.[p.slot_id]
    if (!slot) return [400, { error: { code: 'creative_material_slot_empty', message: '这个槽位还没有指定材质', details: { object_id: p.object_id, slot_id: p.slot_id } } }]
    const result = (a, reused) => ({ asset_id: a.id, revision: reused ? '2' : '1', content_revision_id: a.content_revision_id, library_revision: '1', tag_mapping: {}, reused, title: a.title, description: '' })
    const existing = this.library.find((a) => a.kind === 'material' && canonical(a.content.payload.material.slot) === canonical(slot))
    if (existing) return [200, result(existing, true)]
    const u = this.uploads.get(p.thumbnail_upload_id)
    if (!u || u.state !== 'ready' || u.consumed || u.kind !== 'image') return [409, { error: { code: 'creative_upload_unavailable', message: '暂存上传已失效' } }]
    u.consumed = true
    // The ball thumbnail is served by revision, as an image's media is.
    const rev = `ccrv_mat${this.library.length + 1}`
    this.images.set(rev, this.uploadBytes.get(p.thumbnail_upload_id))
    const asset = {
      ...this.imageAsset(rev, p.target.title), kind: 'material',
      content: { id: rev, content_id: `cc_${rev}`, kind: 'material', sequence: '1', truncated: false, media: [{ role: 'thumbnail', mime: 'image/png', width: 256, height: 256, byte_size: 1 }],
        payload: { material: { slot: structuredClone(slot), source: { document_id: p.document_id, object_id: p.object_id, slot_id: p.slot_id, revision: current } } } },
    }
    this.library.push(asset)
    return [201, result(asset, false)]
  }
  /**
   * POST /assets/from-glb: the staged GLB, its thumbnail and images taken, a model revision of the imported kind with
   * the slots and the source, and an asset on the list. The same operation again is answered as before (creativeops).
   */
  importModel(body) {
    this.importRequests.push(body)
    const done = this.imports.get(body.operation_id)
    if (done) return [201, done]
    const p = body.payload
    for (const id of [p.glb_upload_id, p.thumbnail_upload_id, ...p.texture_upload_ids]) {
      const u = this.uploads.get(id)
      if (!u || u.state !== 'ready' || u.consumed) return [409, { error: { code: 'creative_upload_unavailable', message: '暂存上传已失效', details: { upload_id: id } } }]
      u.consumed = true
    }
    const glb = this.uploadBytes.get(p.glb_upload_id)
    const rev = `ccrv_imp${++this.modelSeq}`
    const content_id = `ccnt_imp${this.modelSeq}`
    const model = { format: 'glb', manifest: inspect(glb), generator: { language: 'imported', mount: p.mount ?? 'floor' }, name_hint: [...p.target.title].slice(0, 80).join(''), materials: p.materials, import: p.import }
    this.models.set(rev, { content_id, glb, generator: model.generator, manifest: model.manifest, name_hint: model.name_hint, materials: p.materials, import: p.import, thumbnail: this.uploadBytes.get(p.thumbnail_upload_id), ...(p.rig ? { rig: p.rig } : {}) })
    const id = `ccas_imp${this.modelSeq}`
    this.library.push({
      id, title: p.target.title, description: '', kind: 'model', revision: '1', content_id, content_revision_id: rev,
      content: { id: rev, content_id, kind: 'model', sequence: '1', truncated: false, payload: { model },
        media: [{ role: 'original', blob_id: 'glb', mime: 'model/gltf-binary', byte_size: glb.byteLength, width: null, height: null, duration_ms: null }, { role: 'thumbnail', blob_id: 'png', mime: 'image/png', byte_size: 64, width: 256, height: 256, duration_ms: null }] },
      unavailable: false, is_favorite: false, rating: null, palette: [], created_at: '2026-11-09T00:00:00Z', deleted_at: null, purge_after: null, group_ids: p.target.group_ids ?? [], tag_ids: [],
    })
    const result = { asset_id: id, revision: '1', title: p.target.title, description: '', content_revision_id: rev, library_revision: '1', tag_mapping: {}, tags_created: [], tags_reused: [], reused: false }
    this.imports.set(body.operation_id, result)
    return [201, result]
  }
  /** A committed model revision, as if made earlier; returns its revision ID (rev, when given). */
  seedModel({ code = defaultModuleCode, params = templateParams, schema = templateSchema, glb = templateGLB, manifest = templateManifest, content, mount = 'floor', rev = `ccrv_seed${++this.modelSeq}` } = {}) {
    const generator = { language: 'three-module', contract_version: 1, lib_version: 1, code, code_sha256: `sha256-${createHash('sha256').update(code).digest('hex')}`, params_schema: schema, params, mount }
    this.models.set(rev, { content_id: content ?? `ccnt_seed${this.modelSeq}`, glb, generator, manifest, name_hint: '柱' })
    return rev
  }
  /** A model instance placed earlier, at revision 1 like the ground. */
  seedInstance(id, rev, x = 0, name = '柱', slots = {}) {
    this.scene.objects.push({
      id, kind: 'model_instance', name, parent_id: null, order: this.scene.objects.length,
      transform: { ...identity(), position: [x, 0, 0] }, visible: true, locked: false,
      model: { content_revision_id: rev }, material_slots: slots,
    })
    this.unitRevs[placement(id)] = '1'
    this.unitRevs[content(id)] = '1'
    this.history[0] = this.record(['*'], [], null)
  }
  modelSummaries(scene) {
    const out = {}
    for (const o of scene.objects) {
      const rev = o.model?.content_revision_id
      if (!rev || out[rev]) continue
      const m = this.models.get(rev)
      if (!m) {
        out[rev] = { content_id: '', usable: false, manifest: null, generator: null, name_hint: null }
        continue
      }
      const { code: _code, ...generator } = m.generator
      out[rev] = { content_id: m.content_id, usable: true, manifest: m.manifest, generator, name_hint: m.name_hint ?? null, faces: m.faces ?? null, ...(m.import ? { import: m.import } : {}), ...(m.rig ? { rig: m.rig } : {}) }
    }
    return out
  }
  /**
   * commit_model the way the server does it here: both uploads ready and
   * unused, then a new revision under base_content_id (unless it names a
   * library copy) or a new content, and every {ref} in the batch becomes that
   * revision.
   */
  commitModels(ops) {
    const commits = ops.filter((op) => op.op === 'commit_model')
    for (const op of commits) {
      for (const id of [op.glb_upload_id, op.thumbnail_upload_id]) {
        const u = this.uploads.get(id)
        if (!u || u.state !== 'ready' || u.consumed) return { error: [409, { error: { code: 'creative_upload_unavailable', message: '暂存上传已失效' } }] }
      }
      assert.ok(!op.base_content_id || [...this.models.values()].some((m) => m.content_id === op.base_content_id), `base content ${op.base_content_id} is real`)
    }
    const derives = ops.filter((op) => op.op === 'derive_model')
    for (const op of derives) assert.ok(this.models.has(op.from_revision_id), `derived from a real revision: ${op.from_revision_id}`)
    const models = {}
    // derive_model: the source's GLB and generator under a new revision, with the faces sent.
    for (const op of derives) {
      const { source: _source, materials: _materials, thumbnail: _thumbnail, ...from } = this.models.get(op.from_revision_id)
      const rev = `ccrv_m${++this.modelSeq}`
      const content_id = op.base_content_id && !this.isCopy(op.base_content_id) ? op.base_content_id : `ccnt_m${this.modelSeq}`
      this.models.set(rev, { ...from, content_id, faces: op.faces })
      models[op.ref] = { content_id, content_revision_id: rev }
    }
    for (const op of commits) {
      for (const id of [op.glb_upload_id, op.thumbnail_upload_id]) this.uploads.get(id).consumed = true
      const rev = `ccrv_m${++this.modelSeq}`
      const content_id = op.base_content_id && !this.isCopy(op.base_content_id) ? op.base_content_id : `ccnt_m${this.modelSeq}`
      this.models.set(rev, { content_id, glb: this.uploadBytes.get(op.glb_upload_id), generator: op.generator, manifest: op.manifest, name_hint: op.name_hint, faces: op.faces ?? null })
      models[op.ref] = { content_id, content_revision_id: rev }
    }
    const real = (m) => {
      if (m?.ref !== undefined) return { content_revision_id: models[m.ref].content_revision_id }
      if (m?.builtin !== undefined) return m
      if (m) assert.ok(this.models.has(m.content_revision_id) || m.content_revision_id.startsWith('ccrv_gone'), `a model sent is real: ${m.content_revision_id}`)
      return m
    }
    const resolved = ops.map((op) =>
      op.op === 'add_objects'
        ? { ...op, objects: op.objects.map((o) => (o.model ? { ...o, model: real(o.model) } : o)) }
        : op.op === 'set_instance_model'
          ? { ...op, model: real(op.model) }
          : op,
    )
    return { ops: resolved, models }
  }
  uploadView(u) {
    const { consumed: _consumed, asset_title: _title, ...view } = u
    return view
  }
  record(changed, removed, restoredFrom, actor = 'photographer', at = null) {
    return {
      actor,
      revision: String(this.revision),
      title: this.title,
      scene: served(this.scene),
      unit_revs: { ...this.unitRevs },
      changed_units: changed,
      removed_units: removed,
      restored_from: restoredFrom,
      created_at: new Date(at ?? Date.UTC(2026, 9, 16, 9, 0, this.revision)).toISOString(),
    }
  }
  doc() {
    return {
      id: DOC,
      title: this.title,
      type_key: 'scene',
      content_revision_id: `ccrv_${this.revision}`,
      revision: String(this.revision),
      unit_revs: { ...this.unitRevs },
      trashed_at: this.trashedAt,
      created_at: '2026-10-16T09:00:00Z',
      updated_at: '2026-10-16T09:00:00Z',
      scene: served(this.scene),
      models: this.modelSummaries(this.scene),
      images: this.imageSummaries(this.scene),
    }
  }
  /** The images the scene's slots name, as read_scene describes them (backend view.go): usable while the server has them. */
  imageSummaries(scene) {
    const out = {}
    for (const o of scene.objects)
      for (const slot of Object.values(o.material_slots ?? {}))
        for (const m of Object.values(slot.maps ?? {})) {
          const usable = this.images.has(m.content_revision_id) && !this.mediaMissing.has(m.content_revision_id)
          out[m.content_revision_id] = usable ? { usable, width: 64, height: 64, mime: 'image/png' } : { usable, width: null, height: null, mime: null }
        }
    return out
  }
  object(id) {
    return this.scene.objects.find((o) => o.id === id)
  }
  objectUnits() {
    return new Set(this.scene.objects.flatMap((o) => [placement(o.id), content(o.id)]))
  }
  /** Applies one command body; returns [status, body]. */
  command(body) {
    const seen = this.receipts.get(body.operation_id)
    if (seen) return [200, seen]
    if (this.trashedAt) return [409, { error: { code: 'creative_state_conflict', message: '文档在回收站' } }]
    const { payload } = body
    const ops = payload.operations
    if (ops[0]?.op === 'restore') return this.restoreWhole(body, payload.expected_revision, ops[0].revision)
    const conflicts = []
    for (const [unit, rev] of Object.entries(payload.expected)) {
      const current = this.unitRevs[unit] ?? null
      if (current !== rev) conflicts.push({ unit, expected_rev: rev, current_rev: current })
    }
    if (conflicts.length && process.env.SCENE_E2E_DEBUG) console.log('CONFLICT', JSON.stringify(payload), JSON.stringify(conflicts))
    if (conflicts.length)
      return [409, { error: { code: 'creative_document_conflict', message: '文档已被修改', details: { conflicts } } }]
    const committed = this.commitModels(ops)
    if (committed.error) return committed.error
    const before = { title: this.title, scene: this.scene }
    const beforeUnits = this.objectUnits()
    let changed
    let restoredFrom = null
    let posesCleared = []
    if (ops[0]?.op === 'restore_units') {
      restoredFrom = ops[0].from_revision
      const after = this.restoreUnits(ops[0])
      this.title = after.title
      this.scene = after.scene
      changed = [...ops[0].units]
    } else {
      let after = applyOps({ ...before, scene: { ...before.scene, timeline: before.scene.timeline ?? { fps: 24, markers: [] } } }, committed.ops)
      // set_instance_model with drop_incompatible_pose (scene-pose-mode, Epic 修订 v11), as checkPoses has it for these
      // fixtures: onto a humanoid the standard bones stay and node: keys go; onto a model without one the standard bones go.
      for (const op of committed.ops.filter((o) => o.op === 'set_instance_model' && o.drop_incompatible_pose)) {
        const humanoid = !!op.model.builtin || !!this.models.get(op.model.content_revision_id)?.rig?.humanoid
        const o = after.scene.objects.find((x) => x.id === op.object_id)
        const goes = (key) => (humanoid ? key.startsWith('node:') : !key.startsWith('node:'))
        for (const key of Object.keys(o?.pose ?? {})) if (goes(key)) posesCleared.push({ object_id: op.object_id, key })
        for (const path of Object.keys(o?.animation ?? {})) if (path.startsWith('pose.') && goes(path.split('.')[1])) posesCleared.push({ object_id: op.object_id, key: path })
      }
      posesCleared.sort((a, b) => a.object_id.localeCompare(b.object_id) || a.key.localeCompare(b.key))
      after = clearPoses(after, posesCleared)
      const missing = shotKeyGaps(after.scene)
      if (missing.length) return [400, { error: { code: 'validation_failed', message: '分镜帧上缺关键帧', details: { missing } } }]
      this.title = after.title
      this.scene = after.scene
      changed = changedUnits({ ops: committed.ops }, before)
    }
    const afterUnits = this.objectUnits()
    const removed = [...beforeUnits].filter((u) => !afterUnits.has(u))
    const existenceChanged = removed.length || [...afterUnits].some((u) => !beforeUnits.has(u))
    if (existenceChanged && !changed.includes('objects')) changed.push('objects')
    changed = changed.filter((u) => !removed.includes(u) && (!u.startsWith('object:') || afterUnits.has(u)))
    this.revision++
    for (const u of changed) this.unitRevs[u] = String(this.revision)
    for (const u of removed) delete this.unitRevs[u]
    this.history.push(this.record(changed, removed, restoredFrom))
    const receipt = { revision: String(this.revision), changed_units: changed, annotated_units: [], removed_units: removed, reset_required: false }
    if (Object.keys(committed.models).length) receipt.models = committed.models
    if (posesCleared.length) receipt.poses_cleared = posesCleared
    this.receipts.set(body.operation_id, receipt)
    this.commands.push({ ...body, receipt })
    return [200, receipt]
  }
  restoreUnits(op) {
    const source = this.history.find((h) => h.revision === op.from_revision)
    assert.ok(source, `restore from unknown revision ${op.from_revision}`)
    let objects = structuredClone(this.scene.objects)
    let { environment, render } = this.scene
    let timeline = this.scene.timeline ?? { fps: 24, markers: [] }
    let title = this.title
    for (const unit of op.units) {
      if (unit === 'meta') title = source.title
      else if (unit === 'environment') environment = source.scene.environment
      else if (unit === 'render') render = source.scene.render
      else if (unit === 'timeline') timeline = source.scene.timeline
      else if (unit.startsWith('object:')) {
        const id = unit.split(':')[1]
        const was = source.scene.objects.find((o) => o.id === id)
        const now = objects.find((o) => o.id === id)
        if (!was) objects = objects.filter((o) => o.id !== id)
        else if (!now) objects.push(structuredClone(was))
        else {
          // An object unit is its fields and the channels it holds (backend restore.go).
          const inContent = unit.endsWith(':content')
          if (inContent) Object.assign(now, { primitive: was.primitive, model: was.model, material_slots: was.material_slots, light: was.light, camera: was.camera, volume: was.volume, pose: was.pose })
          else Object.assign(now, { name: was.name, transform: was.transform, visible: was.visible, locked: was.locked })
          objects = objects.map((o) => (o.id === id ? withUnitChannels(o, inContent, unitChannels(was, inContent)) : o))
        }
      }
    }
    return { title, scene: { ...this.scene, environment, render, timeline, objects } }
  }
  restoreWhole(body, expected, revision) {
    if (expected !== String(this.revision))
      return [409, { error: { code: 'creative_document_conflict', message: '文档已被修改', details: { conflicts: [{ unit: '*', expected_rev: expected, current_rev: String(this.revision) }] } } }]
    const source = this.history.find((h) => h.revision === revision)
    this.revision++
    this.title = source.title
    this.scene = structuredClone(source.scene)
    this.unitRevs = Object.fromEntries(Object.keys(source.unit_revs).map((u) => [u, String(this.revision)]))
    this.history.push(this.record(['*'], [], revision))
    const receipt = { revision: String(this.revision), changed_units: [], annotated_units: [], removed_units: [], reset_required: true }
    this.receipts.set(body.operation_id, receipt)
    this.commands.push({ ...body, receipt })
    return [200, receipt]
  }
  /** Someone else's edit, straight on the server; the assistant's with `actor: 'agent'`, dated `at`. */
  external(ops, { actor = 'photographer', at = null } = {}) {
    const before = { title: this.title, scene: this.scene }
    const after = applyOps(before, ops)
    const changed = changedUnits({ ops }, before)
    if (ops.some((op) => op.op === 'add_objects')) changed.push('objects')
    this.title = after.title
    this.scene = after.scene
    this.revision++
    for (const u of changed) this.unitRevs[u] = String(this.revision)
    this.history.push(this.record(changed, [], null, actor, at))
  }
  revisionItem(h) {
    return {
      revision: h.revision,
      actor_kind: h.actor,
      run_id: h.actor === 'agent' ? 'car_qa' : null,
      restored_from: h.restored_from,
      changed_units: h.changed_units,
      annotated_units: [],
      removed_units: h.removed_units,
      title: h.title,
      created_at: h.created_at,
    }
  }
}

async function route(page, server) {
  await page.route('**/api/v1/creative/**', async (r) => {
    const request = r.request()
    const url = new URL(request.url())
    const path = url.pathname.replace('/api/v1/creative', '')
    const json = (status, body) => r.fulfill({ status, json: body })
    if (path === `/documents/${DOC}` && request.method() === 'GET') {
      server.reads++
      return json(200, server.doc())
    }
    if (path === `/documents/${DOC}/commands` && request.method() === 'POST') {
      if (server.hold) await server.hold
      const [status, body] = server.command(request.postDataJSON())
      return json(status, body)
    }
    if (path === `/documents/${DOC}/revisions`) {
      const since = Number(url.searchParams.get('since_revision') ?? 0)
      const limit = Number(url.searchParams.get('limit') ?? 50)
      const items = [...server.history].reverse().filter((h) => Number(h.revision) > since).slice(0, limit).map((h) => server.revisionItem(h))
      return json(200, { items, next_cursor: null })
    }
    if (path === '/assets' && request.method() === 'GET') {
      server.assetQueries.push(url.searchParams.toString())
      const kind = url.searchParams.get('kind')
      const q = url.searchParams.get('q')
      const items = server.library.filter((a) => (!kind || a.kind === kind) && (!q || a.title.includes(q)))
      return json(200, { items, next_cursor: '', total_count: items.length, library_revision: '1' })
    }
    if (path.startsWith('/assets/ccas_') && request.method() === 'GET') {
      server.assetReads.push(path)
      const asset = server.library.find((a) => a.id === path.slice('/assets/'.length))
      return asset ? json(200, asset) : json(404, { error: { code: 'not_found', message: '资产不存在' } })
    }
    if (path === '/asset-groups') return json(200, { items: [], hierarchy_revision: '1', asset_counts: {} })
    if (path === '/tags' || path === '/tag-categories') return json(200, { items: [], hierarchy_revision: '1' })
    if (path === '/library-usage') return json(200, { asset_count: server.library.length, stored_bytes: 0, limit_bytes: 1, pending_release_bytes: 0 })
    if (path === '/library-settings') return json(200, { retention_days: 30, revision: '1', hierarchy_revision: '1', library_revision: '1' })
    if (path === '/assets/from-scene-material' && request.method() === 'POST') {
      const [status, body] = server.saveMaterial(request.postDataJSON())
      return json(status, body)
    }
    if (path === '/assets/from-glb' && request.method() === 'POST') {
      const [status, body] = server.importModel(request.postDataJSON())
      return json(status, body)
    }
    if (path === '/assets/from-scene-model' && request.method() === 'POST') {
      const [status, body] = server.saveModel(request.postDataJSON())
      return json(status, body)
    }
    if (path === `/documents/${DOC}/scene-jobs`) return json(200, { items: server.jobs })
    if (path === `/documents/${DOC}/scene-exports` && request.method() === 'POST') {
      const body = request.postDataJSON()
      server.exports.push(body)
      // A shot's images are its camera's, at its frame (backend exports.go resolveShot).
      const cameraOf = (s) => s.camera_object_id ?? server.scene.timeline?.markers.find((m) => m.id === s.marker_id)?.camera_object_id
      const nodes = body.payload.shots.flatMap((s) => s.images.map((img, i) => ({ camera_object_id: cameraOf(s), marker_id: s.marker_id ?? null, pass: img.pass, node_id: `cwnode_${s.marker_id ?? s.camera_object_id}_${i}`, content_revision_id: `ccrv_${img.upload_id}` })))
      return json(200, { change_id: 'cwch_qa', scene_revision: body.payload.scene_revision, nodes })
    }
    if (path === '/scene-jobs/claim' && request.method() === 'POST') {
      const body = request.postDataJSON()
      server.claims.push(body)
      const i = server.claimable.findIndex((j) => !body.document_id || j.document_id === body.document_id)
      if (i < 0) return r.fulfill({ status: 204, body: '' })
      const [job] = server.claimable.splice(i, 1)
      return json(200, { job })
    }
    const jobAction = path.match(/^\/scene-jobs\/([^/]+)\/(lease|complete)$/)
    if (jobAction) {
      if (jobAction[2] === 'lease') return json(200, { job_id: jobAction[1], lease_until: '2100-01-01T00:00:00Z' })
      const { payload } = request.postDataJSON()
      server.completes.push({ id: jobAction[1], payload })
      return json(200, { job_id: jobAction[1], state: payload.outcome === 'failed' ? 'failed' : 'succeeded', result: {} })
    }
    const one = path.match(new RegExp(`^/documents/${DOC}/revisions/(\\d+)$`))
    if (one) {
      const h = server.history.find((x) => x.revision === one[1])
      if (!h) return json(404, { error: { code: 'not_found', message: '修订不存在' } })
      return json(200, { ...server.revisionItem(h), unit_revs: h.unit_revs, view: { scene: h.scene, models: server.modelSummaries(h.scene) } })
    }
    if (path === '/uploads' && request.method() === 'POST') {
      if (server.rejectUploadAfter) {
        if (server.rejectUploadAfter.after > 0) server.rejectUploadAfter.after--
        else {
          const { status, body } = server.rejectUploadAfter
          server.rejectUploadAfter = null
          return json(status, body)
        }
      }
      const { payload } = request.postDataJSON()
      const id = `ccup_${server.uploads.size + 1}`
      const upload = {
        id, state: 'uploading', io_phase: 'none', revision: '1', kind: payload.kind, mime: payload.mime, size: payload.size,
        file_name: payload.file_name, part_size: payload.size, part_count: 1, uploaded_parts: [], target_kind: payload.target.kind,
        expires_at: '2100-01-01T00:00:00Z', error_code: '', publication: null, binding: null, content_revision_id: null, created_at: '2026-10-17T00:00:00Z',
      }
      // An upload into the library is filed under the title it asks for.
      if (payload.target.kind === 'asset') upload.asset_title = payload.target.asset.title
      server.uploads.set(id, upload)
      return json(201, server.uploadView(upload))
    }
    const upload = path.match(/^\/uploads\/([^/]+)(\/part-authorizations|\/complete)?$/)
    if (upload) {
      const u = server.uploads.get(upload[1])
      if (upload[2] === '/part-authorizations')
        return json(200, { upload_id: u.id, parts: [{ part_number: 1, method: 'PUT', url: `${base}/__upload/${u.id}`, headers: {}, expires_at: '2100-01-01T00:00:00Z' }] })
      if (upload[2] === '/complete') {
        if (server.uploadHold) await server.uploadHold
        if (u.target_kind === 'asset') {
          // Into the asset library: an image content of its own, its bytes served as media.
          const rev = `ccrv_up_${u.id.slice('ccup_'.length)}`
          server.images.set(rev, server.uploadBytes.get(u.id))
          Object.assign(u, { state: 'ready', content_revision_id: rev, publication: { kind: 'asset', id: `ccas_up${u.id}`, revision: '1' } })
          u.binding = { status: 'bound', target_kind: 'asset', target_id: `ccas_up${u.id}`, candidate_id: null, expires_at: '2100-01-01T00:00:00Z' }
          server.library.push(server.imageAsset(rev, u.asset_title))
        } else {
          // A staged upload's content is its candidate's, an image's served as media (an import's textures).
          const rev = `ccrv_st_${u.id.slice('ccup_'.length)}`
          if (u.kind === 'image') server.images.set(rev, server.uploadBytes.get(u.id))
          Object.assign(u, { state: 'ready', content_revision_id: rev, publication: { kind: 'candidate', id: `ccuc_${u.id}`, revision: '1' } })
          u.binding = { status: 'staged', target_kind: null, target_id: null, candidate_id: `ccuc_${u.id}`, expires_at: '2100-01-01T00:00:00Z' }
        }
      }
      return json(200, server.uploadView(u))
    }
    const discard = path.match(/^\/upload-candidates\/([^/]+)\/discard$/)
    if (discard) {
      server.discarded.push(discard[1])
      return json(200, { id: discard[1], state: 'discarded' })
    }
    // The canvas a ?export=1 scene sits on: its image nodes, for the texture picker.
    if (path === '/canvases/ccv_qa' && request.method() === 'GET')
      return json(200, { nodes: server.canvasImages.map(([rev, title], i) => ({ id: `cwnode_img${i}`, metadata: { title }, content: server.imageAsset(rev, title).content })) })
    // A built-in texture file (C5c2 api: 读取内置贴图): any file is the checker.
    const builtinFile = path.match(/^\/scene-textures\/([^/]+)$/)
    if (builtinFile) {
      server.textureReads.push(builtinFile[1])
      if (!server.texturesImported) return json(503, { error: { code: 'creative_texture_unavailable', message: '内置贴图还没有导入', details: { file: builtinFile[1] } } })
      if (server.builtinDir) {
        // Downloaded files, or a local store's root: as render-texture-thumbnails.mjs reads them.
        const at = [join(server.builtinDir, builtinFile[1]), join(server.builtinDir, 'scene-textures', builtinFile[1], 'content'), join(server.builtinDir, 'textures', builtinFile[1])].find((p) => existsSync(p))
        if (!at) return json(503, { error: { code: 'creative_texture_unavailable', message: '内置贴图还没有导入', details: { file: builtinFile[1] } } })
        return r.fulfill({ status: 200, contentType: builtinFile[1].endsWith('.png') ? 'image/png' : 'image/jpeg', body: readFileSync(at) })
      }
      return r.fulfill({ status: 200, contentType: 'image/png', body: textures.ccr_checker })
    }
    // A built-in model's GLB (api: 读取内置模型文件), from builtinDir as the textures are.
    const builtinModelFile = path.match(/^\/scene-models\/([^/]+)$/)
    if (builtinModelFile) {
      const name = builtinModelFile[1]
      server.modelReads.push(name)
      const at = server.modelsImported && server.builtinDir ? [join(server.builtinDir, name), join(server.builtinDir, 'scene-models', name, 'content'), join(server.builtinDir, 'models', name)].find((p) => existsSync(p)) : undefined
      if (!at) return json(503, { error: { code: 'creative_model_file_unavailable', message: '内置模型的文件还没有导入', details: { file: name } } })
      return r.fulfill({ status: 200, contentType: 'model/gltf-binary', body: readFileSync(at) })
    }
    if (path === '/media-capabilities')
      return json(200, { schema_version: 1, formats: [{ kind: 'image', mime: 'image/png', extensions: ['.png'] }], image_max_bytes: 50 * 2 ** 20, av_max_bytes: 2 ** 30, part_size: 8 * 2 ** 20, batch_limit: 20 })
    if (path === '/media-access-tickets' && request.method() === 'POST') {
      const { content_revision_id: rev } = request.postDataJSON()
      const image = server.images.get(rev)
      if (image) return json(200, { url: `${base}/__media/${rev}`, expires_at: '2100-01-01T00:00:00Z', mime: 'image/png', byte_size: image.byteLength })
      const m = server.models.get(rev)
      if (!m) return json(404, { error: { code: 'not_found', message: '内容不存在' } })
      return json(200, { url: `${base}/__media/${rev}`, expires_at: '2100-01-01T00:00:00Z', mime: 'model/gltf-binary', byte_size: m.glb.byteLength })
    }
    const revision = path.match(/^\/content-revisions\/([^/]+)$/)
    if (revision && server.models.has(revision[1])) {
      const m = server.models.get(revision[1])
      return json(200, { truncated: false, id: revision[1], content_id: m.content_id, kind: 'model', sequence: '1', payload: { model: { format: 'glb', generator: m.generator, manifest: m.manifest, name_hint: m.name_hint } } })
    }
    return json(404, { error: { code: 'not_found', message: `unmocked ${path}` } })
  })
}

async function routeFiles(page, server) {
  await page.route('**/__upload/**', async (r) => {
    server.uploadBytes.set(r.request().url().split('/').at(-1), r.request().postDataBuffer())
    return r.fulfill({ status: 200, body: '' })
  })
  await page.route('**/__media/**', async (r) => {
    const rev = r.request().url().split('/').at(-1)
    const image = server.images.get(rev)
    if (image && !server.mediaMissing.has(rev)) {
      await sleep(server.imageDelayMs)
      return r.fulfill({ status: 200, contentType: 'image/png', body: image })
    }
    const m = server.models.get(rev)
    if (!m || server.mediaMissing.has(rev)) return r.fulfill({ status: 404, body: '' })
    return r.fulfill({ status: 200, contentType: 'model/gltf-binary', body: m.glb })
  })
}

async function open(server, options = {}) {
  const context = options.context ?? (await browser.newContext({ viewport: { width: 1280, height: 820 } }))
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && errors.push(m.text()))
  // SCENE_E2E_CONSOLE=1 prints every console message, warnings (WGSL compile errors among them) included.
  if (process.env.SCENE_E2E_CONSOLE) {
    page.on('console', (m) => console.log(`[console ${m.type()}] ${m.text().slice(0, 2000)}`))
    page.on('pageerror', (e) => console.log(`[pageerror] ${e.stack?.slice(0, 2000)}`))
  }
  await route(page, server)
  await routeFiles(page, server)
  await page.goto(`${base}/.scene-editor-qa.html${options.query ?? ''}`)
  // viewport: false for a browser that cannot draw, where there is no canvas to wait for.
  if (options.viewport === false) return { context, page, errors }
  await viewportReady(page)
  await page.getByRole('treeitem').first().waitFor()
  // Let R3F mount the scene and the camera settle.
  await sleep(400)
  return { context, page, errors }
}

/** The renderer is made asynchronously (render/gpu.ts): the viewport takes keys and has its size once it is. */
async function viewportReady(page) {
  const canvas = page.locator('.cc-scene-editor canvas')
  await canvas.waitFor({ timeout: 20_000 })
  await canvas.evaluate((c) => new Promise((resolve) => {
    const sized = () => (c.clientWidth === c.parentElement.clientWidth && c.clientHeight === c.parentElement.clientHeight ? resolve() : requestAnimationFrame(sized))
    sized()
  }))
}

async function viewportCenter(page) {
  const box = await page.locator('.cc-scene-editor canvas').boundingBox()
  return { x: box.x + box.width / 2, y: box.y + box.height / 2, box }
}

/** The share of pixels that differ visibly (summed RGB difference over min) between two screenshots of one size. */
async function pixelDiff(page, a, b, min = 48) {
  return page.evaluate(async ([a, b, min]) => {
    const load = (src) => new Promise((resolve) => { const i = new Image(); i.onload = () => resolve(i); i.src = src })
    const [x, y] = await Promise.all([load(a), load(b)])
    const c = document.createElement('canvas')
    c.width = x.width
    c.height = x.height
    const g = c.getContext('2d')
    g.drawImage(x, 0, 0)
    const p = g.getImageData(0, 0, c.width, c.height).data
    g.clearRect(0, 0, c.width, c.height)
    g.drawImage(y, 0, 0)
    const q = g.getImageData(0, 0, c.width, c.height).data
    let n = 0
    for (let i = 0; i < p.length; i += 4) if (Math.abs(p[i] - q[i]) + Math.abs(p[i + 1] - q[i + 1]) + Math.abs(p[i + 2] - q[i + 2]) > min) n++
    return n / (p.length / 4)
  }, [`data:image/png;base64,${a.toString('base64')}`, `data:image/png;base64,${b.toString('base64')}`, min])
}

/** Two pictures of one size, decoded in the page: the largest channel difference and the share of pixels off by more than 8 (R2 AC-R2-5). */
async function imageApart(page, a, b) {
  return page.evaluate(async ([a, b]) => {
    const pixels = async (src) => {
      const bitmap = await createImageBitmap(await (await fetch(src)).blob())
      const c = new OffscreenCanvas(bitmap.width, bitmap.height)
      const g = c.getContext('2d')
      g.drawImage(bitmap, 0, 0)
      return g.getImageData(0, 0, c.width, c.height).data
    }
    const [p, q] = await Promise.all([pixels(a), pixels(b)])
    let max = 0
    let over = 0
    for (let k = 0; k < p.length; k += 4) {
      const d = Math.max(Math.abs(p[k] - q[k]), Math.abs(p[k + 1] - q[k + 1]), Math.abs(p[k + 2] - q[k + 2]))
      if (d > max) max = d
      if (d > 8) over++
    }
    return { max, over: over / (p.length / 4) }
  }, [`data:image/png;base64,${a.toString('base64')}`, `data:image/png;base64,${b.toString('base64')}`])
}

async function waitFor(check, message, timeout = 5000) {
  const start = Date.now()
  for (;;) {
    if (await check()) return
    if (Date.now() - start > timeout) throw new Error(`timed out: ${message}`)
    await sleep(25)
  }
}

const saveText = (page) => page.locator('.cc-scene-save').textContent()
const saved = (page) => waitFor(async () => (await saveText(page)) === '已保存', 'saved')

async function addBox(page, server) {
  const before = server.commands.length
  const { x, y } = await viewportCenter(page)
  await page.mouse.move(x, y)
  await page.keyboard.press('Shift+KeyA')
  await page.getByRole('menuitem', { name: '方块' }).click()
  await waitFor(() => server.commands.length === before + 1, 'add command')
  await saved(page)
  const add = server.commands.at(-1).payload.operations[0]
  assert.equal(add.op, 'add_objects')
  return add.objects[0].id
}

// SCENE_E2E_SHOTS=<dir> saves screenshots at the main steps for a look.
const shot = (page, name) => process.env.SCENE_E2E_SHOTS && page.screenshot({ path: `${process.env.SCENE_E2E_SHOTS}/${name}.png` })

/**
 * Into mode by Tab's wheel (scene-pose-mode): a tap keeps it lit, then a click
 * on the item. The wheel's layer takes the pointer, so the click goes by
 * position rather than to the item.
 */
async function chooseMode(page, mode) {
  await page.keyboard.press('Tab')
  const item = page.locator(`.cc-scene-wheel-item[data-mode="${mode}"]`)
  await item.waitFor()
  const b = await item.boundingBox()
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2)
  await page.locator('.cc-scene-wheel').waitFor({ state: 'detached' })
}

const results = []
const only = process.env.SCENE_E2E_ONLY
async function check(name, fn) {
  if (only && !name.includes(only)) return
  const started = Date.now()
  try {
    await fn()
    results.push(`ok   ${name} (${Date.now() - started} ms)`)
  } catch (error) {
    results.push(`FAIL ${name}\n     ${error.stack?.split('\n').slice(0, 4).join('\n     ')}`)
  }
}

/** The bake's clay thumbnail of the template model, rendered in the page. */
async function clayThumbnail(page) {
  const url = await page.evaluate(async ([glb, manifest]) => {
    const { renderThumbnail } = await import('/src/creative-scene/sandbox/thumbnail.ts')
    const bytes = Uint8Array.from(atob(glb), (c) => c.charCodeAt(0))
    const blob = await renderThumbnail(bytes.buffer, manifest)
    return new Promise((resolve) => {
      const r = new FileReader()
      r.onload = () => resolve(r.result)
      r.readAsDataURL(blob)
    })
  }, [templateGLB.toString('base64'), templateManifest])
  return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64')
}

const pngSize = (bytes) => ({ width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) })

for (const gpu of ['', '&gpu=forceWebGL']) await check(`viewport screenshot: PNG preview, download, retry, focus and canvas handoff ${gpu || 'default'}`, async () => {
  const server = new SceneServer()
  const { context, page, errors } = await open(server, { query: `?screenshot=1${gpu}` })
  try {
    await addBox(page, server)
    await saved(page)
    const count = server.commands.length
    const trigger = page.getByRole('button', { name: '视口截图', exact: true })
    await trigger.click()
    const dialog = page.getByRole('dialog', { name: '视口截图', exact: true })
    const preview = dialog.getByRole('img', { name: '当前 3D 视口截图' })
    await preview.waitFor()
    const picture = await preview.evaluate(async (img) => {
      await img.decode()
      const bytes = await (await fetch(img.src)).arrayBuffer()
      const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight
      const ctx = c.getContext('2d'); ctx.drawImage(img, 0, 0)
      const pixels = ctx.getImageData(0, 0, c.width, c.height).data
      const colors = new Set()
      for (let i = 0; i < pixels.length; i += 64) colors.add(`${pixels[i]},${pixels[i+1]},${pixels[i+2]}`)
      return { bytes: Array.from(new Uint8Array(bytes)), width: c.width, height: c.height, colors: colors.size }
    })
    assert.ok(picture.colors > 20, `real rendered picture, not blank: ${picture.colors} colors`)
    const canvasSize = await page.locator('.cc-scene-editor canvas').evaluate(c => ({ width: c.width, height: c.height }))
    assert.deepEqual(pngSize(Buffer.from(picture.bytes)), canvasSize)
    const downloading = page.waitForEvent('download')
    await dialog.getByRole('link', { name: '下载 PNG' }).click()
    const download = await downloading
    assert.equal(download.suggestedFilename(), '棚拍布景-视口截图.png')
    assert.deepEqual(readFileSync(await download.path()), Buffer.from(picture.bytes))
    await page.keyboard.press('KeyG')
    assert.equal(server.commands.length, count, 'dialog keys do not edit the scene')
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(await trigger.evaluate(el => el === document.activeElement), true)
    // Hold the old PNG callback, close, change the viewport, and reopen before it arrives.
    await page.locator('.cc-scene-editor canvas').evaluate(canvas => {
      const original = canvas.toBlob.bind(canvas)
      canvas.toBlob = (done, type) => {
        canvas.toBlob = original
        original(blob => { window.__releaseScreenshot = () => done(blob) }, type)
      }
    })
    await trigger.click()
    await page.waitForFunction(() => !!window.__releaseScreenshot)
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    await page.setViewportSize({ width: 390, height: 820 })
    await trigger.click()
    await page.evaluate(() => window.__releaseScreenshot())
    await preview.waitFor()
    const reopenedSize = await preview.evaluate(async img => { await img.decode(); return { width: img.naturalWidth, height: img.naturalHeight } })
    assert.deepEqual(reopenedSize, await page.locator('.cc-scene-editor canvas').evaluate(c => ({ width: c.width, height: c.height })), 'reopening captures the new viewport, not the old delayed PNG')
    const box = await dialog.boundingBox()
    assert.ok(box.x >= 0 && box.x + box.width <= 390)
    await page.waitForTimeout(300)
    await shot(page, `viewport-screenshot${gpu ? '-webgl' : ''}`)
    await page.evaluate(() => { window.__screenshotReject = true })
    await dialog.getByRole('button', { name: '导出到画布' }).click()
    await dialog.getByRole('alert').waitFor()
    assert.equal(await preview.count(), 1, 'failure retains the PNG')
    await page.evaluate(() => { window.__screenshotReject = false })
    await dialog.getByRole('button', { name: '导出到画布' }).click()
    await page.locator('#closed').waitFor()
    assert.deepEqual(await page.evaluate(() => window.__screenshots.map(f => ({ name: f.name, type: f.type, nonempty: f.size > 100 }))), [{ name: '棚拍布景-视口截图.png', type: 'image/png', nonempty: true }])
    assert.deepEqual(errors, [])
  } finally { await context.close() }
})

await check('viewport screenshot: actual workspace import uploads and fills a new image beside the scene', async () => {
  const server = new SceneServer()
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  const node = (id, type, title, x, y) => ({
    id, parent_id: null,
    metadata: { type_key: type, type_version: 1, title, intent: '', x, y, width: 300, height: 240, z_order: 0 },
    prompt: null, capabilities: { actions: ['move', 'resize', 'rename', 'remove', 'edit', 'maximize', 'reference'], prompt_mode: 'draft', disabled_reason: null },
    status: { content_state: 'empty', generation_state: 'idle', active_execution_id: null, latest_execution_id: null, apply_state: null, error: null, status_revision: '1' },
    placement_revision: '1', data_revision: '1', data: { schema_version: 1, config: {}, content_id: null, content_revision_id: null, selected_version_id: null, document_id: null },
  })
  const source = node('cwnode_scene', 'core.scene', '棚拍布景', 100, 100)
  source.data.document_id = DOC
  source.status.content_state = 'ready'
  source.document_summary = { type_key: 'scene', title: '棚拍布景', summary: '布景', revision: '1' }
  const canvas = { id: 'qa', project_id: 'qa-project', project_name: '截图验收', project_revision: '1', revision: '1', topology_revision: '1', archived: false, nodes: [source], edges: [], node_inputs: [], changes: [], object_states: [] }
  const actions = []
  let failUpload = true
  await page.addInitScript(() => {
    window.__sceneTest = true
    localStorage.setItem('creative-scene:first-run-seen', '1')
    const fetch = window.fetch.bind(window)
    window.fetch = (input, init) => String(input).endsWith('/canvases/qa/events')
      ? Promise.resolve(new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('event: invalidate\ndata: {}\n\n')) } }), { headers: { 'Content-Type': 'text/event-stream' } }))
      : fetch(input, init)
  })
  await route(page, server)
  await routeFiles(page, server)
  await page.route('**/api/v1/**', async r => {
    const path = new URL(r.request().url()).pathname
    const json = body => r.fulfill({ json: body })
    if (path.endsWith('/auth/refresh')) return json({ access_token: 'qa-token', token_type: 'Bearer', expires_in: 600 })
    if (path.endsWith('/me')) return json({ id: 'qa-screenshot', email: 'qa@example.test', created_at: '2026-01-01T00:00:00Z', timezone: 'Asia/Shanghai' })
    if (path.endsWith('/canvases/qa')) return json(canvas)
    if (path.endsWith('/uploads') && r.request().method() === 'POST' && failUpload) {
      failUpload = false
      return r.fulfill({ status: 422, json: { error: { code: 'qa_upload', message: '截图上传失败，请重试' } } })
    }
    if (path.endsWith('/canvases/qa/commands')) {
      const body = r.request().postDataJSON()
      const created = []
      for (const action of body.payload.actions ?? []) {
        actions.push(action)
        if (action.type === 'add_node') {
          created.push(action.node_id)
          canvas.nodes.push(node(action.node_id, action.type_key, action.title, action.x, action.y))
        }
        if (action.type === 'fill_from_upload') {
          const upload = server.uploads.get(action.upload_id)
          const target = canvas.nodes.find(n => n.id === action.node_id)
          const rev = upload.content_revision_id
          target.content = server.imageAsset(rev, target.metadata.title).content
          target.content.media[0].role = 'original'
          Object.assign(target.content.media[0], pngSize(server.uploadBytes.get(upload.id)))
          target.data.content_id = target.content.content_id
          target.data.content_revision_id = rev
          target.data_revision = '2'
          target.status.content_state = 'ready'
        }
      }
      canvas.revision = String(Number(canvas.revision) + 1)
      canvas.topology_revision = canvas.revision
      return json({ operation_id: body.operation_id, change_id: `change_${canvas.revision}`, result_revision: canvas.revision, result_topology_revision: canvas.topology_revision, object_results: [], created_ids: created, omitted_reference_ids: [], replayed: false })
    }
    if (/\/(documents|uploads|upload-candidates|media-access-tickets|media-capabilities)\//.test(path) || /\/(uploads|media-access-tickets|media-capabilities)$/.test(path)) return r.fallback()
    if (path.endsWith('/generation/catalog')) return json({ models: [], disabled_reason: '未配置' })
    if (path.endsWith('/versions')) return json({ items: [], selected_version_id: null, data_revision: '1' })
    return json({ items: [], next_cursor: '', total_count: 0, library_revision: '1', revision: '1', hierarchy_revision: '1', asset_counts: {} })
  })
  try {
    await page.goto(`${base}/creative/canvases/qa`)
    await page.locator('[data-id="cwnode_scene"]').dblclick()
    await viewportReady(page)
    await page.getByRole('button', { name: '视口截图', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '视口截图', exact: true })
    const preview = dialog.getByRole('img')
    await preview.waitFor()
    const png = await preview.evaluate(async img => Array.from(new Uint8Array(await (await fetch(img.src)).arrayBuffer())))
    await page.waitForTimeout(350)
    await shot(page, 'viewport-screenshot-workspace')
    await dialog.getByRole('button', { name: '导出到画布' }).click()
    await page.locator('.cc-scene-editor').waitFor({ state: 'hidden' })
    await page.getByText('截图上传失败，请重试', { exact: true }).waitFor()
    await page.getByRole('button', { name: '重试上传：棚拍布景-视口截图.png', exact: true }).click()
    await waitFor(() => actions.some(a => a.type === 'fill_from_upload'), 'image filled from uploaded screenshot', 15_000)
    assert.deepEqual(actions.map(a => a.type), ['add_node', 'fill_from_upload'])
    assert.equal(canvas.nodes.length, 2)
    const added = canvas.nodes[1]
    assert.equal(added.metadata.type_key, 'core.image')
    assert.equal(added.metadata.x, 440)
    assert.equal(added.metadata.y, 100)
    assert.equal(added.metadata.title, '棚拍布景-视口截图')
    assert.deepEqual(server.uploadBytes.values().next().value, Buffer.from(png))
    const placedImage = page.locator(`[data-id="${added.id}"]`).getByRole('img', { name: '棚拍布景-视口截图', exact: true })
    await placedImage.waitFor()
    await placedImage.evaluate(img => img.decode())
    await page.locator(`[data-id="${added.id}"] .cc-local-media`).waitFor({ state: 'hidden' })
    assert.deepEqual(errors, [])
  } finally { await context.close() }
})

await check('C6 save to library: the model with its materials, the card thumbnail in them; the same materials are filed, others a new asset; materials changed meanwhile are confirmed first', async () => {
  const server = new SceneServer()
  const first = server.seedModel()
  const pillar = 'sobj_P00000000000000000001'
  const marble = { stone: { preset: 'marble@1', params: {} } }
  server.seedInstance(pillar, first, 0, '柱', marble)
  const { context, page, errors } = await open(server, { query: '?library=1' })
  await page.getByRole('treeitem', { name: /柱/ }).click()
  const save = page.getByRole('button', { name: '存入资产库…' })
  const dialog = page.getByRole('dialog', { name: '存入个人资产库' })
  const title = dialog.getByRole('textbox', { name: '资产名称' })
  const store = dialog.getByRole('button', { name: '存入', exact: true })
  // The dialog closes on success; the notice may still show the last save's text.
  const notice = async (text) => {
    await dialog.waitFor({ state: 'detached' })
    await page.locator('#notice').filter({ hasText: text }).waitFor()
  }
  const copyOf = (body) => server.models.get([...server.assets.values()].find((a) => a.asset_id === body.asset_id)?.content_revision_id)
  const thumbnailOf = (n) => server.uploadBytes.get(server.saves[n].payload.thumbnail_upload_id)

  await save.click()
  assert.equal(await title.inputValue(), '柱', 'the model name by default')
  await dialog.getByText('保存模型、参数和材质；位置、旋转和缩放不随资产保存', { exact: false }).waitFor()
  await title.fill('大理石柱')
  await store.click()
  await notice('已存入资产库')
  const { thumbnail_upload_id: thumb, ...sent } = server.saves[0].payload
  assert.deepEqual(sent, { document_id: DOC, object_id: pillar, expected_object_rev: '1', target: { title: '大理石柱', group_ids: [] } })
  assert.equal(server.uploads.get(thumb).kind, 'image')
  const marbled = copyOf([...server.assets.values()][0])
  assert.deepEqual(marbled.materials, marble, 'the asset keeps the instance\'s materials')
  assert.equal(marbled.source, first)
  assert.deepEqual(pngSize(marbled.thumbnail), { width: 256, height: 256 })
  assert.ok((await pixelDiff(page, await clayThumbnail(page), marbled.thumbnail)) > 0.02, 'the card shows the materials, not clay')

  await save.click()
  await dialog.locator('select[name="group"]').selectOption('cgrp_qa')
  await store.click()
  await notice('这个模型已在资产库中，已归入「柱子」')
  assert.equal(server.assets.size, 1, 'the same model with the same materials is not saved twice')

  // Another material is another asset, its thumbnail in that material.
  await page.getByLabel('stone 的材质').selectOption('wood@1')
  await waitFor(() => server.object(pillar).material_slots.stone?.preset === 'wood@1', 'material')
  await saved(page)
  await save.click()
  await store.click()
  await notice('已存入资产库')
  assert.equal(server.assets.size, 2, 'other materials, a new asset')
  const wooden = copyOf([...server.assets.values()][1])
  assert.equal(wooden.materials.stone.preset, 'wood@1')
  assert.ok((await pixelDiff(page, marbled.thumbnail, wooden.thumbnail)) > 0.02, 'the new card shows the new material')

  // The assistant paints the pillar while the dialog is open.
  await save.click()
  server.external([{ op: 'update_objects', updates: [{ object_id: pillar, material_slots: { stone: { preset: 'paint@1', params: {} } } }] }], { actor: 'agent' })
  await store.click()
  await dialog.getByText('模型已更新为最新版本，确认后再存').waitFor()
  const conflicted = server.saves.at(-1)
  assert.equal(server.assets.size, 2, 'nothing saved on the conflict')
  await store.click()
  await notice('已存入资产库')
  const last = server.saves.at(-1)
  assert.equal(last.payload.expected_object_rev, server.unitRevs[content(pillar)])
  assert.notEqual(last.operation_id, conflicted.operation_id, 'a new request after the refresh')
  assert.notEqual(last.payload.thumbnail_upload_id, conflicted.payload.thumbnail_upload_id, 'a thumbnail of the new version')
  assert.equal(copyOf([...server.assets.values()][2]).materials.stone.preset, 'paint@1', 'the new materials are what was saved')

  // A thumbnail upload that expired is rendered and sent again, once, unasked.
  await page.getByLabel('stone 的材质').selectOption('metal@1')
  await waitFor(() => server.object(pillar).material_slots.stone?.preset === 'metal@1', 'metal')
  await saved(page)
  await save.click()
  server.expireThumbnail = true
  const before = server.saves.length
  await store.click()
  await notice('已存入资产库')
  assert.equal(server.saves.length, before + 2, 'refused once, then saved')
  assert.notEqual(server.saves.at(-1).payload.thumbnail_upload_id, server.saves.at(-2).payload.thumbnail_upload_id)
  assert.equal(server.assets.size, 4)
  assert.ok(thumbnailOf(server.saves.length - 1))
  assert.deepEqual(errors, [])
  await context.close()
})

await check('asset panel: Shift+A 从资产库添加… opens the 资产 tab; search narrows; a click selects, a double click puts the model with its materials in, selected, one undo; the panel stays; Enter and 最近使用; Shift+F1', async () => {
  const server = new SceneServer()
  const marble = { stone: { preset: 'marble@1', params: { scale: 1 } } }
  const rev = server.libraryAsset(server.seedModel(), '哥特束柱', marble)
  server.libraryAsset(server.seedModel(), '石凳')
  const { context, page, errors } = await open(server, { query: '?library=1' })
  const { x, y } = await viewportCenter(page)
  await page.mouse.move(x + 120, y + 60)
  await page.keyboard.press('Shift+KeyA')
  await page.getByRole('menuitem', { name: '从资产库添加…' }).click()
  const panel = page.locator('.cc-scene-assets')
  await panel.waitFor()
  assert.equal(await page.getByRole('tab', { name: '资产' }).getAttribute('aria-selected'), 'true', 'the sidebar shows the asset tab')
  const search = panel.getByRole('searchbox', { name: '搜索模型' })
  await waitFor(() => search.evaluate((el) => el === document.activeElement), 'the search box takes the keys')
  await waitFor(() => server.assetQueries.some((q) => new URLSearchParams(q).get('kind') === 'model'), 'only models are listed')
  const tile = (title, list = '模型') => panel.getByRole('listbox', { name: list, exact: true }).getByRole('option', { name: title, exact: true })
  await tile('石凳').waitFor()
  await search.fill('束柱')
  await tile('石凳').waitFor({ state: 'detached' })
  assert.ok(server.assetQueries.some((q) => new URLSearchParams(q).get('q') === '束柱'), 'the search goes to the server')

  const before = server.commands.length
  await tile('哥特束柱').click()
  const detail = panel.locator('.cc-scene-assets-detail')
  await detail.getByText('哥特束柱').waitFor()
  await detail.getByText(/参考点底部中心 · .* 米/).waitFor()
  await shot(page, 'asset-panel')
  await sleep(300)
  assert.equal(server.commands.length, before, 'a click only selects')
  await tile('哥特束柱').dblclick()
  await waitFor(() => server.commands.length === before + 1, 'place command')
  const [add] = server.commands.at(-1).payload.operations
  assert.equal(add.op, 'add_objects')
  const placed = add.objects[0]
  assert.equal(placed.kind, 'model_instance')
  assert.equal(placed.name, '哥特束柱')
  assert.deepEqual(placed.model, { content_revision_id: rev })
  assert.deepEqual(placed.material_slots, marble, 'the asset\'s materials come with it')
  assert.ok(close(placed.transform.position[1], 0, 1e-3), 'on the ground')
  assert(await panel.isVisible(), 'the panel stays open')
  await page.locator('.cc-scene-model-info').filter({ hasText: '代码模型：柱' }).waitFor()
  await saved(page)
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  await page.keyboard.press(`${mod}+KeyZ`)
  await waitFor(() => !server.scene.objects.some((o) => o.id === placed.id), 'keys went back to the editor: one undo removes it')

  // With no search the model is under 最近使用; Enter on a card puts it in too.
  await search.fill('')
  const recent = tile('哥特束柱', '最近使用的模型')
  await recent.waitFor()
  const n = server.commands.length
  await recent.focus()
  await page.keyboard.press('Enter')
  await waitFor(() => server.commands.length === n + 1, 'Enter places')
  await saved(page)

  assert.deepEqual(server.assetReads, [], 'a model already on the list is not read again for 最近使用')

  // The object list shows it selected; Shift+F1 goes back to the assets.
  await search.fill('石')
  await tile('哥特束柱').waitFor({ state: 'detached' })
  const queries = server.assetQueries.length
  await page.getByRole('tab', { name: '大纲' }).click()
  const row = page.getByRole('treeitem', { name: /哥特束柱/ })
  await row.waitFor()
  assert.equal(await row.getAttribute('aria-selected'), 'true', 'the placed model is selected')
  await page.keyboard.press('Shift+F1')
  await panel.waitFor()
  await tile('石凳').waitFor()
  assert.equal(await search.inputValue(), '石', 'the search is kept')
  await sleep(300)
  assert.equal(server.assetQueries.length, queries, 'switching tabs back does not read the library again')
  assert.deepEqual(server.assetReads, [])
  await page.keyboard.press('Escape') // clears the search
  await page.keyboard.press('Escape') // keys go back to the editor
  await page.keyboard.press('Shift+F1')
  await panel.waitFor({ state: 'hidden' })
  assert.deepEqual(errors, [])
  await context.close()
})

await check('asset panel selection: a click on the blank clears; Cmd/Ctrl adds; a drag over the blank boxes; 放入 N 个模型 puts them in a row, all selected, one undo', async () => {
  const server = new SceneServer()
  for (const title of ['哥特束柱', '石凳', '方凳']) server.libraryAsset(server.seedModel(), title)
  const { context, page, errors } = await open(server)
  await page.keyboard.press('Shift+F1')
  const panel = page.locator('.cc-scene-assets')
  const body = panel.locator('.cc-scene-assets-body')
  const tile = (title) => panel.getByRole('listbox', { name: '模型', exact: true }).getByRole('option', { name: title, exact: true })
  const chosen = () => panel.getByRole('listbox', { name: '模型', exact: true }).getByRole('option', { selected: true }).count()
  await tile('方凳').waitFor()
  const area = await body.boundingBox()
  const last = await tile('方凳').boundingBox()
  // Just below the cards, inside the panel.
  const blank = { x: area.x + area.width - 6, y: last.y + last.height + 16 }
  assert.ok(blank.y < area.y + area.height, `room below the cards: ${JSON.stringify({ area, last })}`)

  await tile('石凳').click()
  assert.equal(await chosen(), 1)
  await page.mouse.click(blank.x, blank.y)
  assert.equal(await chosen(), 0, 'a click on the blank clears')

  await tile('哥特束柱').click()
  await tile('石凳').click({ modifiers: ['ControlOrMeta'] })
  assert.equal(await chosen(), 2, 'Cmd/Ctrl adds')
  await panel.getByText('已选 2 个模型').waitFor()
  await tile('石凳').click({ modifiers: ['ControlOrMeta'] })
  assert.equal(await chosen(), 1, 'and takes away')
  await page.keyboard.press('Escape')
  assert.equal(await chosen(), 0, 'Esc on a card clears')

  await page.mouse.move(blank.x, blank.y)
  await page.mouse.down()
  await page.mouse.move(area.x + 4, area.y + 4, { steps: 8 })
  await panel.locator('.cc-scene-assets-marquee').waitFor()
  await page.mouse.up()
  assert.equal(await chosen(), 3, 'the box takes every card it touches')
  await panel.locator('.cc-scene-assets-marquee').waitFor({ state: 'detached' })
  assert.equal(await chosen(), 3, 'letting go of the box does not clear it')
  await shot(page, 'asset-panel-multi')

  const before = server.commands.length
  await panel.getByRole('button', { name: '放入 3 个模型' }).click()
  await waitFor(() => server.commands.length === before + 1, 'one command')
  const ops = server.commands.at(-1).payload.operations
  assert.equal(ops.length, 1)
  assert.deepEqual(ops[0].objects.map((o) => o.name), ['哥特束柱', '石凳', '方凳'])
  const xs = ops[0].objects.map((o) => o.transform.position[0])
  assert.ok(xs[0] < xs[1] && xs[1] < xs[2], `in a row: ${xs}`)
  assert.ok(Math.abs(xs[0] + xs[2]) < 1e-6, 'centred')
  assert.ok(ops[0].objects.every((o) => close(o.transform.position[1], 0, 1e-3)), 'on the ground')
  await page.getByRole('tab', { name: '大纲' }).click()
  for (const title of ['哥特束柱', '石凳', '方凳']) assert.equal(await page.getByRole('treeitem', { name: new RegExp(title) }).getAttribute('aria-selected'), 'true', `${title} selected`)
  await saved(page)
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  await page.keyboard.press(`${mod}+KeyZ`)
  await waitFor(() => !server.scene.objects.some((o) => o.kind === 'model_instance'), 'one undo takes all three')
  assert.deepEqual(errors, [])
  await context.close()
})

await check('C6 drag in: a floor model lands on a box top, the asset panel stays open; a ceiling model with no ceiling stands on what is below; let go elsewhere and nothing changes', async () => {
  const server = new SceneServer()
  const block = 'sobj_B00000000000000000001'
  server.scene.objects.push({ id: block, kind: 'primitive', name: '台子', parent_id: null, order: 1, transform: identity(), visible: true, locked: false, primitive: { builtin: 'box@1', params: { width: 6, height: 1, depth: 6 } } })
  server.unitRevs[placement(block)] = '1'
  server.unitRevs[content(block)] = '1'
  server.history[0] = server.record(['*'], [], null)
  const wood = { stone: { preset: 'wood@1', params: {} } }
  const stool = server.libraryAsset(server.seedModel(), '石凳', wood)
  server.libraryAsset(server.seedModel({ mount: 'ceiling' }), '吊灯')
  const { context, page, errors } = await open(server, { query: '?library=1' })
  const canvas = page.locator('.cc-scene-editor canvas')
  await canvas.click({ position: { x: 20, y: 20 } })
  await page.keyboard.press('Shift+KeyA')
  await page.getByRole('menuitem', { name: '从资产库添加…' }).click()
  const panel = page.locator('.cc-scene-assets')
  const tile = (title) => panel.getByRole('listbox', { name: '模型', exact: true }).getByRole('option', { name: title, exact: true })
  await tile('石凳').waitFor()
  const { box } = await viewportCenter(page)
  const centre = { x: box.width / 2, y: box.height / 2 }

  const dropAt = async (title, at) => {
    const before = server.commands.length
    await tile(title).dragTo(canvas, { targetPosition: at })
    await waitFor(() => server.commands.length === before + 1, `${title} placed`)
    const [add] = server.commands.at(-1).payload.operations
    assert.equal(add.op, 'add_objects')
    return add.objects[0]
  }
  const first = await dropAt('石凳', centre)
  assert.equal(first.model.content_revision_id, stool)
  assert.deepEqual(first.material_slots, wood, 'dragged in with the asset\'s materials')
  assert.ok(close(first.transform.position[1], 1, 1e-3), `stands on the block's top: ${first.transform.position}`)
  assert.deepEqual(first.transform.rotation, [0, 0, 0, 1], 'upright')
  assert(await panel.isVisible(), 'the panel stays open after a drag')
  const second = await dropAt('石凳', { x: centre.x + 60, y: centre.y + 20 })
  assert.ok(close(second.transform.position[1], 1, 1e-3))
  assert.notDeepEqual(second.transform.position, first.transform.position, 'each lands where it was let go')
  assert.equal(server.commands.length, 2, 'one revision each')
  assert.ok(close(server.object(first.id).transform.position[1], 1, 1e-3))

  // No ceiling here: the lamp's bounds stand on the block's top, never buried in it.
  const hung = await dropAt('吊灯', { x: centre.x - 40, y: centre.y + 10 })
  assert.ok(close(hung.transform.position[1], 1 - templateManifest.bounds.min[1], 1e-3), `on the block: ${hung.transform.position}`)

  // A drag over the viewport shows the ghost; let go over the panel and nothing is placed.
  const still = await canvas.screenshot()
  const from = await tile('石凳').boundingBox()
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + centre.x - 80, box.y + centre.y + 40, { steps: 8 })
  await page.mouse.move(box.x + centre.x - 90, box.y + centre.y + 40, { steps: 2 })
  await sleep(300)
  assert.ok((await pixelDiff(page, still, await canvas.screenshot())) > 0.002, 'the ghost follows the pointer')
  await shot(page, 'c6-drag-ghost')
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2, { steps: 8 })
  await page.mouse.up()
  await sleep(300)
  assert.equal(server.commands.length, 3, 'letting go elsewhere places nothing')
  assert.ok((await pixelDiff(page, still, await canvas.screenshot())) < 0.002, 'and the ghost is gone')
  assert.deepEqual(errors, [])
  await context.close()
})

await check('C6 copy semantics: a placed model changes only in this scene; editing it, before or after a reload, forks a model of its own; the asset places as saved', async () => {
  const server = new SceneServer()
  const marble = { stone: { preset: 'marble@1', params: { scale: 1 } } }
  const rev = server.libraryAsset(server.seedModel(), '哥特束柱', marble)
  const copy = server.models.get(rev).content_id
  let { context, page, errors } = await open(server, { query: '?library=1' })
  const canvas = () => page.locator('.cc-scene-editor canvas')
  const place = async () => {
    const before = server.commands.length
    await canvas().click({ position: { x: 20, y: 20 } })
    await page.keyboard.press('Shift+KeyA')
    await page.getByRole('menuitem', { name: '从资产库添加…' }).click()
    await page.locator('.cc-scene-assets').getByRole('option', { name: '哥特束柱', exact: true }).first().dblclick()
    await waitFor(() => server.commands.length === before + 1, 'placed')
    await saved(page)
    return server.commands.at(-1).payload.operations[0].objects[0]
  }
  /** Retunes the selected instance's height; returns the commit it sent and the content it got. */
  const retune = async (id, value) => {
    const before = server.commands.length
    const height = page.getByLabel('高度（m）', { exact: true })
    await height.fill(value)
    await height.press('Enter')
    await waitFor(() => server.commands.length === before + 1, 'retune command', 20_000)
    await saved(page)
    const [commit, set] = server.commands.at(-1).payload.operations
    assert.equal(commit.op, 'commit_model')
    assert.deepEqual(set, { op: 'set_instance_model', object_id: id, model: { ref: commit.ref }, scope: 'this', drop_incompatible_pose: true })
    const forked = server.object(id).model.content_revision_id
    assert.notEqual(forked, rev)
    return { commit, content: server.models.get(forked).content_id }
  }
  const first = await place()

  // A slot's material: the instance only.
  await page.getByLabel('stone 的材质').selectOption('wood@1')
  await waitFor(() => server.object(first.id).material_slots.stone?.preset === 'wood@1', 'material')
  await saved(page)

  // A parameter: the editor names the copy as R4 says, the server forks.
  const one = await retune(first.id, '5')
  assert.equal(one.commit.base_content_id, copy, 'the editor follows R4; it needs to know nothing of copies')
  assert.equal(one.commit.generator.params.height, 5)
  assert.notEqual(one.content, copy, 'a content of its own')
  assert.equal(server.library[0].content_revision_id, rev, 'the asset keeps its revision')
  assert.equal(server.models.get(rev).generator.params.height, 3, 'and that revision is as saved')
  assert.equal([...server.models.values()].filter((m) => m.content_id === copy).length, 1, 'the copy has its one revision')

  const second = await place()
  assert.deepEqual(second.model, { content_revision_id: rev }, 'placing again gives the model as saved')
  assert.deepEqual(second.material_slots, marble, 'with the asset\'s materials, not this scene\'s')
  assert.deepEqual(errors, [])

  // After a reload the editor has no memory of where the model came from: the same result.
  await context.close()
  ;({ context, page, errors } = await open(server, { query: '?library=1' }))
  await page.getByRole('treeitem', { name: '哥特束柱' }).nth(1).click()
  const two = await retune(second.id, '4')
  assert.notEqual(two.content, copy)
  assert.notEqual(two.content, one.content)
  assert.equal([...server.models.values()].filter((m) => m.content_id === copy).length, 1)
  assert.deepEqual(errors, [])
  await context.close()
})

// scene-face-materials 5.1: Tab enters face edit on the active object; a click picks a flat patch.
await check('face edit: the wheel’s edit mode on a box, a click selects one side (two triangles), Shift+click takes it out, G says why not, object mode leaves', async () => {
  const server = new SceneServer()
  const { context, page, errors } = await open(server)
  await addBox(page, server)
  // Framed, the box fills the middle of the view.
  await page.keyboard.press('Period')
  await sleep(800)
  const { x, y } = await viewportCenter(page)
  const onBox = { x: x + 30, y }
  const hint = () => page.locator('.cc-scene-hint').textContent()
  await chooseMode(page, 'edit')
  await waitFor(async () => /^面编辑：方块/.test((await page.locator('.cc-scene-mode').textContent()) ?? ''), 'the status bar shows face edit')
  await waitFor(async () => /单击选面片/.test(await hint()), 'face edit ready')
  const commands = server.commands.length

  await page.mouse.click(onBox.x, onBox.y)
  await waitFor(async () => /已选 2 个三角形/.test(await hint()), 'one side of the box, two triangles')
  await shot(page, 'face-edit-side')
  // From the top-front-right the lines show where the sides meet.
  await page.keyboard.press('KeyN')
  await page.mouse.move(x + 200, y)
  await page.mouse.down({ button: 'middle' })
  await page.mouse.move(x + 120, y + 60, { steps: 5 })
  await page.mouse.up({ button: 'middle' })
  await sleep(300)
  await shot(page, 'face-edit-angled')
  await page.keyboard.press('KeyN')
  await page.keyboard.press('Period')
  await sleep(800)
  await page.keyboard.down('Shift')
  await page.mouse.click(onBox.x, onBox.y)
  await page.keyboard.up('Shift')
  await waitFor(async () => !/已选/.test(await hint()), 'Shift+click on a selected side takes it out')
  await page.mouse.click(onBox.x, onBox.y)
  await waitFor(async () => /已选 2 个三角形/.test(await hint()), 'selected again')
  await page.mouse.click(x, y - 330)
  await waitFor(async () => !/已选/.test(await hint()), 'a click on nothing clears')
  assert.equal(await page.getByRole('treeitem', { name: /方块/ }).getAttribute('aria-selected'), 'true', 'the object stays selected')

  await page.keyboard.press('KeyG')
  await waitFor(async () => /不移动、旋转、缩放/.test(await hint()), 'G says faces are not moved')
  assert.equal(server.commands.length, commands, 'face edit selection sends nothing')
  await chooseMode(page, 'object')
  await waitFor(async () => (await page.locator('.cc-scene-mode').count()) === 0, 'Tab leaves face edit')

  assert.deepEqual(errors, [])
  await context.close()
})

// scene-face-materials 5.2: the other ways to select faces.
await check('face edit: a box drag selects only the sides in sight; A, Ctrl+I, L and the 选择 menu', async () => {
  const server = new SceneServer()
  const { context, page, errors } = await open(server)
  await addBox(page, server)
  const { x, y } = await viewportCenter(page)
  // Framed, then turned to look from the top-front-right: three sides face the camera.
  await page.keyboard.press('Period')
  await sleep(800)
  await page.mouse.move(x + 200, y)
  await page.mouse.down({ button: 'middle' })
  await page.mouse.move(x + 120, y + 60, { steps: 5 })
  await page.mouse.up({ button: 'middle' })
  await sleep(500)
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  const hint = () => page.locator('.cc-scene-hint').textContent()
  const count = async () => Number(/已选 (\d+) 个三角形/.exec((await hint()) ?? '')?.[1] ?? 0)
  await chooseMode(page, 'edit')
  await waitFor(async () => /单击选面片/.test(await hint()), 'face edit ready')
  const commands = server.commands.length

  // The three sides behind are inside the box too, but hidden: not caught.
  const drag = async (mods = []) => {
    for (const m of mods) await page.keyboard.down(m)
    await page.mouse.move(x - 260, y - 230)
    await page.mouse.down()
    await page.mouse.move(x + 260, y + 230, { steps: 8 })
    await page.mouse.up()
    for (const m of mods) await page.keyboard.up(m)
  }
  await drag()
  await waitFor(async () => (await count()) === 6, 'three sides in sight, two triangles each')
  await shot(page, 'face-edit-box-select')
  await drag([mod])
  await waitFor(async () => (await count()) === 0, 'Ctrl+drag takes them out')

  await page.keyboard.press('KeyA')
  await waitFor(async () => (await count()) === 12, 'A selects every triangle')
  await page.keyboard.press(`${mod}+KeyI`)
  await waitFor(async () => (await count()) === 0, 'Ctrl+I inverts to nothing')
  await page.mouse.move(x + 30, y)
  await page.keyboard.press('KeyL')
  await waitFor(async () => (await count()) === 12, 'L picks the piece under the pointer: the whole box')
  await page.keyboard.press('Alt+KeyA')
  await waitFor(async () => (await count()) === 0, 'Alt+A clears')
  await page.mouse.click(x + 30, y)
  await waitFor(async () => (await count()) === 2, 'a click picks a side')
  await page.getByRole('navigation', { name: '场景菜单' }).getByRole('button', { name: '选择' }).click()
  await page.getByRole('menuitem', { name: /反选/ }).click()
  await waitFor(async () => (await count()) === 10, 'the 选择 menu inverts as Ctrl+I does')
  assert.equal(server.commands.length, commands, 'selecting faces sends nothing')

  // A builtin keeps its faces on the object: one update_objects.
  await page.getByRole('button', { name: '+ 新槽位' }).click()
  await page.getByLabel('槽位 face_1').getByRole('button', { name: '指定' }).click()
  await waitFor(() => server.commands.length === commands + 1, 'the assignment is sent')
  const [op] = server.commands.at(-1).payload.operations
  assert.equal(op.op, 'update_objects')
  const faces = op.updates[0].primitive.faces
  assert.deepEqual(faces.meshes[0].path, [['', 0]])
  assert.equal(Object.values(faces.meshes[0].assign.face_1).reduce((n, [s, e]) => n + e - s, 0), 10)
  assert.equal(await count(), 10, 'the selection stays')
  assert.deepEqual(errors, [])
  await context.close()
})

// scene-face-materials 5.3 (Epic AC-3): faces to a new slot, then a material for it.
await check('face edit: + 新槽位 and 指定 is one revision, its material another; two undos go back in turn; the other instance stays; reopened the same', async () => {
  const server = new SceneServer()
  const rev = server.seedModel()
  const a = `sobj_${'pillar_a'.padEnd(21, '0')}`
  const b = `sobj_${'pillar_b'.padEnd(21, '0')}`
  server.seedInstance(a, rev, 0, '柱 A')
  server.seedInstance(b, rev, 3, '柱 B')
  let { context, page, errors } = await open(server)
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  const hint = () => page.locator('.cc-scene-hint').textContent()
  await page.getByRole('treeitem', { name: /柱 A/ }).click()
  await page.keyboard.press('Period')
  await sleep(800)
  const { x, y } = await viewportCenter(page)
  await page.mouse.click(x, y)
  await chooseMode(page, 'edit')
  await waitFor(async () => /单击选面片/.test(await hint()), 'face edit ready')
  await page.mouse.click(x, y)
  await waitFor(async () => /已选 \d+ 个三角形/.test(await hint()), 'a patch of the pillar')
  const picked = /已选 (\d+) 个三角形/.exec(await hint())[1]

  await page.getByRole('button', { name: '+ 新槽位' }).click()
  const slot = page.getByLabel('槽位 face_1')
  await slot.getByRole('button', { name: '指定' }).click()
  // Shared with 柱 B: asked first.
  await page.getByRole('group', { name: '共用模型' }).getByRole('button', { name: '只改这个' }).click()
  await waitFor(() => server.commands.length === 1, 'one command for the assignment')
  const [derive, set] = server.commands[0].payload.operations
  assert.equal(derive.op, 'derive_model')
  assert.equal(derive.from_revision_id, rev)
  assert.equal(derive.base_content_id, undefined, 'this one only: a model of its own')
  assert.deepEqual(Object.keys(derive.faces.meshes[0].assign), ['face_1'])
  assert.deepEqual(set, { op: 'set_instance_model', object_id: a, model: { ref: derive.ref }, scope: 'this', drop_incompatible_pose: true })
  const assigned = server.object(a).model.content_revision_id
  assert.notEqual(assigned, rev)
  assert.equal(server.object(b).model.content_revision_id, rev, '柱 B keeps its model')
  await saved(page)
  assert.match(await hint(), new RegExp(`已选 ${picked} 个三角形`), 'the selection stays for the next slot')
  await waitFor(async () => (await page.getByLabel('槽位 face_1').getByText('新槽位，指定后保存').count()) === 0, 'face_1 is a slot of the model now')
  await shot(page, 'face-edit-assigned')

  const material = page.getByLabel('face_1 的材质')
  const preset = await material.locator('option').nth(3).getAttribute('value')
  await material.selectOption(preset)
  await waitFor(() => server.commands.length === 2, 'a second command for the material')
  assert.equal(server.object(a).material_slots.face_1.preset, preset)
  await saved(page)

  await page.locator('.cc-scene-editor canvas').click({ position: { x: 20, y: 20 } })
  await page.keyboard.press(`${mod}+KeyZ`)
  await waitFor(() => server.commands.length === 3, 'undo the material')
  assert.equal(server.object(a).material_slots.face_1, undefined)
  assert.equal(server.object(a).model.content_revision_id, assigned)
  await saved(page)
  await page.keyboard.press(`${mod}+KeyZ`)
  await waitFor(() => server.commands.length === 4, 'undo the assignment')
  assert.equal(server.object(a).model.content_revision_id, rev, 'back on the shared model')
  await saved(page)
  await page.keyboard.press(`${mod}+Shift+KeyZ`)
  await page.keyboard.press(`${mod}+Shift+KeyZ`)
  await waitFor(() => server.commands.length === 6, 'both redone')
  assert.equal(server.object(a).model.content_revision_id, assigned)
  assert.equal(server.object(a).material_slots.face_1.preset, preset)
  await saved(page)
  assert.deepEqual(errors, [])
  await context.close()

  // Reopened: the slot is there with its material, 柱 B as it was.
  ;({ context, page, errors } = await open(server))
  await page.getByRole('treeitem', { name: /柱 A/ }).click()
  assert.equal(await page.getByLabel('face_1 的材质').inputValue(), preset)
  await page.getByRole('treeitem', { name: /柱 B/ }).click()
  assert.equal(await page.getByLabel('槽位 face_1').count(), 0)
  assert.deepEqual(errors, [])
  await context.close()
})

await check('keyboard flow: Shift+A, G Z 2 Enter, R cancelled, A G confirmed', async () => {
  const server = new SceneServer()
  const { context, page, errors } = await open(server)
  assert.equal(server.reads, 1)
  const id = await addBox(page, server)
  const added = server.object(id)
  assert.equal(added.primitive.builtin, 'box@1')
  assert.equal(added.parent_id, null)
  assert.equal(added.order, 1, 'after the ground')
  assert.ok(close(added.transform.position[1], 0), 'placed on the ground')
  await page.getByRole('treeitem', { name: /方块/ }).waitFor()
  assert.equal(await page.getByRole('treeitem', { name: /方块/ }).getAttribute('aria-selected'), 'true', 'a new object is selected')

  await shot(page, '1-added')
  const start = [...added.transform.position]
  await page.keyboard.press('KeyG')
  await waitFor(async () => /移动/.test(await page.locator('.cc-scene-hint').textContent()), 'grab running')
  await page.keyboard.press('KeyZ')
  await page.keyboard.press('Digit2')
  assert.match(await page.locator('.cc-scene-hint').textContent(), /^移动 · Z 轴 · .*2/, 'the status bar shows mode, axis and the typed value')
  await page.keyboard.press('Enter')
  await waitFor(() => server.commands.length === 2, 'move command')
  await saved(page)
  const move = server.commands[1].payload
  assert.deepEqual(Object.keys(move.expected), [placement(id)], 'a move names only the placement unit')
  const moved = server.object(id).transform.position
  // The editor's Z is up (Blender); the document stores Y up.
  assert.ok(close(moved[0], start[0]) && close(moved[1], start[1] + 2) && close(moved[2], start[2]), `G Z 2 raises it: ${moved} from ${start}`)

  const { x, y } = await viewportCenter(page)
  await page.mouse.move(x, y)
  await page.keyboard.press('KeyR')
  await page.mouse.move(x + 90, y + 30, { steps: 4 })
  await shot(page, '2-rotating')
  await page.mouse.click(x + 90, y + 30, { button: 'right' })
  await sleep(300)
  assert.equal(server.commands.length, 2, 'a cancelled rotate sends nothing')
  assert.match(await page.locator('.cc-scene-hint').textContent(), /G 移动/, 'back to idle')
  assert.deepEqual(server.object(id).transform.rotation, [0, 0, 0, 1])

  await page.keyboard.press('KeyA')
  await page.mouse.move(x, y)
  await page.keyboard.press('KeyG')
  await page.mouse.move(x + 120, y, { steps: 6 })
  await page.mouse.click(x + 120, y)
  await waitFor(() => server.commands.length === 3, 'select-all move command')
  await saved(page)
  const all = server.commands[2].payload.operations[0]
  assert.equal(all.op, 'update_objects')
  assert.deepEqual(all.updates.map((u) => u.object_id), [id], 'the locked ground stays put')
  const final = server.object(id).transform.position
  assert.ok(!close(final[0], moved[0], 1e-3), 'moved along the view')
  assert.ok(close(final[1], moved[1], 1e-6), 'a sideways drag moves parallel to the screen, without vertical drift')
  assert.deepEqual(server.object('sobj_ground').transform, identity())
  await shot(page, '3-final')
  assert.equal(server.commands.length, 3)
  assert.deepEqual(errors, [])
  await context.close()
})

await check('new objects go where the menu opened, not where its item is', async () => {
  const server = new SceneServer()
  const { context, page, errors } = await open(server)
  const { x, y } = await viewportCenter(page)
  await page.mouse.move(x, y)
  await page.keyboard.press('Shift+KeyA')
  await page.getByRole('menuitem', { name: '方块' }).waitFor()
  assert.equal(await page.getByRole('menuitem').first().textContent(), '方块', 'the first item is a box, not a second ground')
  await page.keyboard.press('Enter')
  await waitFor(() => server.commands.length === 1, 'keyboard add')
  const viaKeyboard = server.commands[0].payload.operations[0].objects[0].transform.position
  await page.mouse.move(x, y)
  await page.keyboard.press('Shift+KeyA')
  await page.getByRole('menuitem', { name: '方块' }).click()
  await waitFor(() => server.commands.length === 2, 'mouse add')
  const viaMouse = server.commands[1].payload.operations[0].objects[0].transform.position
  assert.deepEqual(viaMouse, viaKeyboard, 'the pointer travelling to the item does not move the spot')

  await page.mouse.click(x + 160, y + 90, { button: 'right' })
  await page.getByRole('menuitem', { name: '球体' }).click()
  await waitFor(() => server.commands.length === 3, 'context-menu add')
  const sphere = server.commands[2].payload.operations[0].objects[0].transform.position
  assert.ok(Math.hypot(sphere[0] - viaMouse[0], sphere[2] - viaMouse[2]) > 0.5, 'a right click elsewhere adds elsewhere')

  await page.getByRole('button', { name: '添加' }).click()
  await page.getByRole('menuitem', { name: '圆柱' }).click()
  await waitFor(() => server.commands.length === 4, 'menu-bar add')
  const cylinder = server.commands[3].payload.operations[0].objects[0].transform.position
  assert.ok(cylinder.every(Number.isFinite) && cylinder[1] === 0, 'the menu bar adds at the view centre on the ground')
  await saved(page)
  await shot(page, '0-placed')
  assert.deepEqual(errors, [])
  await context.close()
})

await check('closing the editor right after adding and opening it again keeps the box', async () => {
  const server = new SceneServer()
  const { context, page, errors } = await open(server)
  const { x, y } = await viewportCenter(page)
  await page.mouse.move(x, y)
  await page.keyboard.press('Shift+KeyA')
  await page.getByRole('menuitem', { name: '方块' }).click()
  // Close at once, as a photographer would, without waiting for 「已保存」.
  await page.getByRole('button', { name: '还原节点' }).click()
  await page.locator('#closed').waitFor()
  await waitFor(() => server.commands.length === 1, 'the add is saved after the editor closed')
  await page.evaluate(() => window.__reopen())
  await page.getByRole('treeitem', { name: /方块/ }).waitFor()
  assert.equal(server.scene.objects.length, 2)
  // Undo still follows the session after StrictMode's remount.
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  await page.locator('.cc-scene-editor canvas').click({ position: { x: 20, y: 20 } })
  await page.keyboard.press('Shift+KeyA')
  await page.getByRole('menuitem', { name: '球体' }).click()
  await waitFor(() => server.commands.length === 2, 'second add')
  await saved(page)
  await page.keyboard.press(`${mod}+KeyZ`)
  await waitFor(() => server.commands.length === 3, 'undo')
  assert.equal(server.commands[2].payload.operations[0].op, 'restore_units')
  assert.equal(server.scene.objects.length, 2, 'the sphere is undone, the box stays')
  assert.deepEqual(errors, [])
  await context.close()
})

await check('reopening shows exactly what the server has', async () => {
  const server = new SceneServer()
  const first = await open(server)
  const id = await addBox(first.page, server)
  await first.page.keyboard.press('KeyG')
  await first.page.keyboard.press('KeyX')
  await first.page.keyboard.press('Minus')
  await first.page.keyboard.press('Digit3')
  await first.page.keyboard.press('Enter')
  await waitFor(() => server.commands.length === 2, 'move')
  await saved(first.page)
  await first.context.close()

  const again = await open(server)
  await again.page.getByRole('treeitem', { name: /方块/ }).click()
  const fields = again.page.locator('.cc-scene-props input[type=number]')
  const [px, py, pz] = server.object(id).transform.position
  const value = async (i) => Number(await fields.nth(i).inputValue())
  const shown = (v) => Math.round(v * 1000) / 1000 || 0
  // Fields read in Blender's axes: Y is depth (document -Z), Z is up (document Y).
  assert.ok(close(await value(0), shown(px)), 'x')
  assert.ok(close(await value(1), shown(-pz)), 'y')
  assert.ok(close(await value(2), shown(py)), 'z')
  assert.equal(server.reads, 2)
  assert.deepEqual([...first.errors, ...again.errors], [])
  await again.context.close()
})

await check('fog written as three.js Fog {color, near, far} shows in the rendered view', async () => {
  // Both open rendered, as the scene suggests: clay has the studio light and no fog.
  const plain = new SceneServer()
  plain.scene.render.mode = 'lit'
  const clear = await open(plain)
  const before = await clear.page.locator('.cc-scene-editor canvas').screenshot()
  await clear.context.close()
  const server = new SceneServer()
  server.scene.render.mode = 'lit'
  server.scene.environment.fog = { color: '#ff00ff', near: 1, far: 8 }
  const foggy = await open(server)
  const after = await foggy.page.locator('.cc-scene-editor canvas').screenshot()
  const diff = await pixelDiff(foggy.page, before, after)
  assert.ok(diff > 0.2, `fog changes ${diff} of the picture`)
  assert.deepEqual([...clear.errors, ...foggy.errors], [])
  await foggy.context.close()
})

await check('undo and redo go through restore_units', async () => {
  const server = new SceneServer()
  const { context, page, errors } = await open(server)
  const id = await addBox(page, server)
  const start = [...server.object(id).transform.position]
  await page.keyboard.press('KeyG')
  await page.keyboard.press('KeyX')
  await page.keyboard.press('Digit4')
  await page.keyboard.press('Enter')
  await waitFor(() => server.commands.length === 2, 'move')
  await saved(page)
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  await page.keyboard.press(`${mod}+KeyZ`)
  await waitFor(() => server.commands.length === 3, 'undo')
  const undo = server.commands[2].payload.operations[0]
  assert.equal(undo.op, 'restore_units')
  assert.ok(close(server.object(id).transform.position[0], start[0]), 'back where it was')
  await saved(page)
  await page.keyboard.press(`${mod}+KeyZ`)
  await waitFor(() => server.commands.length === 4, 'undo the add')
  assert.equal(server.object(id), undefined, 'undoing the add removes the box')
  await saved(page)
  await page.keyboard.press(`${mod}+Shift+KeyZ`)
  await waitFor(() => server.commands.length === 5, 'redo the add')
  assert.ok(server.object(id), 'redo brings the same object back')
  await saved(page)
  await page.keyboard.press(`${mod}+Shift+KeyZ`)
  await waitFor(() => server.commands.length === 6, 'redo the move')
  assert.ok(close(server.object(id).transform.position[0], start[0] + 4))
  await saved(page)
  assert.equal(await page.getByRole('treeitem', { name: /方块/ }).count(), 1)
  assert.deepEqual(errors, [])
  await context.close()
})

await check('slow saves: add then S stays two steps, and Cmd+Z waits for the save instead of failing', async () => {
  const server = new SceneServer()
  const { context, page, errors } = await open(server)
  const { x, y } = await viewportCenter(page)
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  let release
  server.hold = new Promise((resolve) => (release = resolve))
  const add = async (dx) => {
    await page.mouse.move(x + dx, y)
    await page.keyboard.press('Shift+KeyA')
    await page.getByRole('menuitem', { name: '方块' }).click()
  }
  const boxes = () => page.getByRole('treeitem', { name: /方块/ }).count()
  const scaleX = () => page.getByRole('group', { name: '缩放' }).getByLabel('X').inputValue()
  await add(-160) // goes out and waits on the server
  await add(160) // waits behind it
  await page.mouse.move(x + 200, y + 20)
  await page.keyboard.press('KeyS')
  await page.mouse.move(x + 320, y + 80, { steps: 5 })
  await page.mouse.down()
  await page.mouse.up()
  await waitFor(async () => (await scaleX()) !== '1', 'scaled')
  await page.keyboard.press(`${mod}+KeyZ`)
  await waitFor(async () => (await scaleX()) === '1', 'the first Cmd+Z drops the scale')
  assert.equal(await boxes(), 2, 'and keeps the box')
  await page.keyboard.press(`${mod}+KeyZ`)
  await waitFor(async () => (await boxes()) === 1, 'the second drops the unsent box')
  await page.keyboard.press(`${mod}+KeyZ`)
  await waitFor(async () => (await page.locator('.cc-scene-hint').textContent()) === '正在保存，保存后撤销', 'waiting notice')
  assert.equal(await boxes(), 1, 'the box being saved waits for its receipt')
  await page.keyboard.press(`${mod}+KeyZ`)
  assert.equal(await page.locator('.cc-scene-save').count(), 1, 'the same notice again keeps the editor up')
  server.hold = null
  release()
  await waitFor(() => server.commands.length === 2, 'saved, then undone')
  assert.deepEqual(server.commands.map((c) => c.payload.operations[0].op), ['add_objects', 'restore_units'])
  assert.equal(server.scene.objects.length, 1, 'only the ground is left')
  await saved(page)
  assert.equal(await boxes(), 0)
  assert.deepEqual(errors, [])
  await context.close()
})

await check('7 then 5 at once gives a top orthographic view framed like the perspective one', async () => {
  const server = new SceneServer()
  const { context, page, errors } = await open(server)
  await addBox(page, server)
  const { box } = await viewportCenter(page)
  await page.keyboard.press('Digit7')
  await page.keyboard.press('Digit5')
  await sleep(1200)
  const ortho = await page.screenshot({ clip: box })
  await shot(page, 'c4-ortho-top')
  await page.keyboard.press('Digit5')
  await sleep(800)
  const persp = await page.screenshot({ clip: box })
  // A view still turning, or an orthographic camera left at zoom 1, differs wholesale.
  const diff = await pixelDiff(page, ortho, persp)
  assert.ok(diff < 0.05, `top orthographic vs perspective differ on ${(diff * 100).toFixed(1)}% of pixels`)
  assert.deepEqual(errors, [])
  await context.close()
})

await check('leaving and coming back, even after a reload, shows the editor as it was left', async () => {
  const server = new SceneServer()
  const { context, page, errors } = await open(server)
  const id = await addBox(page, server)
  await page.getByRole('button', { name: '移动', exact: true }).click()
  await page.keyboard.press('Digit7')
  await page.keyboard.press('Digit5')
  await sleep(1200)
  const { box } = await viewportCenter(page)
  const left = await page.screenshot({ clip: box })
  await page.getByRole('button', { name: '还原节点' }).click()
  await page.locator('#closed').waitFor()
  await page.evaluate(() => window.__reopen())
  await page.locator('.cc-scene-editor canvas').waitFor()
  await page.getByRole('treeitem', { name: /方块/ }).waitFor()
  const restored = async (when) => {
    assert.equal(await page.getByRole('button', { name: '移动', exact: true }).getAttribute('aria-pressed'), 'true', `${when}: the tool`)
    assert.equal(await page.getByRole('treeitem', { name: /方块/ }).getAttribute('aria-selected'), 'true', `${when}: the selection`)
    await sleep(1200)
    const diff = await pixelDiff(page, await page.screenshot({ clip: box }), left)
    assert.ok(diff < 0.005, `${when}: the same top orthographic view (${(diff * 100).toFixed(2)}% of pixels differ)`)
  }
  await restored('reopened')
  await page.reload()
  await page.locator('.cc-scene-editor canvas').waitFor({ timeout: 20_000 })
  await page.getByRole('treeitem', { name: /方块/ }).waitFor()
  await restored('reloaded')
  // A perspective view comes back too, from an angle no number key gives.
  await page.keyboard.press('Digit5')
  await sleep(600)
  const { x, y } = await viewportCenter(page)
  await page.keyboard.down('Alt')
  await page.mouse.move(x + 200, y + 150)
  await page.mouse.down()
  await page.mouse.move(x + 120, y + 60, { steps: 8 })
  await page.mouse.up()
  await page.keyboard.up('Alt')
  await sleep(1200)
  const turned = await page.screenshot({ clip: box })
  assert.ok((await pixelDiff(page, turned, left)) > 0.02, 'the turned view is a different picture')
  await page.reload()
  await page.locator('.cc-scene-editor canvas').waitFor({ timeout: 20_000 })
  await page.getByRole('treeitem', { name: /方块/ }).waitFor()
  // The first frames after a reload can come late under load: compare until it settles.
  let back = 1
  for (const started = Date.now(); back >= 0.005 && Date.now() - started < 5000; await sleep(200))
    back = await pixelDiff(page, await page.screenshot({ clip: box }), turned)
  assert.ok(back < 0.005, `the turned perspective view comes back (${(back * 100).toFixed(2)}% of pixels differ)`)
  assert.equal(server.commands.length, 1, 'the view is not an edit')
  assert.ok(server.object(id))
  assert.deepEqual(errors, [])
  await context.close()
})

await check("someone else's edit: a re-read shows it, a stale edit asks first", async () => {
  const server = new SceneServer()
  const a = await open(server)
  const id = await addBox(a.page, server)
  const b = await open(server, { context: await browser.newContext({ viewport: { width: 1280, height: 820 } }) })
  await b.page.getByRole('treeitem', { name: /方块/ }).click()

  // A moves the box; B learns of it from the canvas page's notification.
  await a.page.keyboard.press('KeyG')
  await a.page.keyboard.press('KeyX')
  await a.page.keyboard.press('Digit1')
  await a.page.keyboard.press('Enter')
  await waitFor(() => server.commands.length === 2, 'A moves')
  await b.page.evaluate(() => window.__invalidate())
  const bx = b.page.locator('.cc-scene-props input[type=number]').first()
  await waitFor(async () => close(Number(await bx.inputValue()), Math.round(server.object(id).transform.position[0] * 1000) / 1000), 'B shows the move')

  // A moves again; B, not yet told, moves the same box and is asked.
  server.external([{ op: 'update_objects', updates: [{ object_id: id, transform: { ...server.object(id).transform, position: [5, 0, 5] } }] }])
  await b.page.keyboard.press('KeyG')
  await b.page.keyboard.press('KeyZ')
  await b.page.keyboard.press('Digit1')
  await b.page.keyboard.press('Enter')
  await b.page.getByRole('alert').filter({ hasText: '重新应用' }).waitFor()
  await shot(b.page, '5-conflict')
  assert.equal(await saveText(b.page), '有冲突待处理')
  assert.deepEqual(server.object(id).transform.position, [5, 0, 5], 'the conflicting edit did not land')
  await b.page.getByRole('button', { name: '还原节点' }).click()
  await b.page.getByText('有修改因冲突没有保存').waitFor()
  await b.page.getByRole('button', { name: '返回处理' }).click()
  assert.equal(await b.page.evaluate(() => window.__closed), 0, 'closing waits for a decision')
  await b.page.getByRole('button', { name: '重新应用我的修改' }).click()
  await waitFor(() => close(server.object(id).transform.position[1], 1, 1e-6), 'reapplied on top of the latest')
  await saved(b.page)
  assert.deepEqual([...a.errors, ...b.errors], [])
  await a.context.close()
  await b.context.close()
})

await check('a trashed scene turns read-only and keeps the edit for after untrash', async () => {
  const server = new SceneServer()
  const { context, page, errors } = await open(server)
  const id = await addBox(page, server)
  server.trashedAt = '2026-10-16T10:00:00Z'
  await page.keyboard.press('KeyG')
  await page.keyboard.press('KeyX')
  await page.keyboard.press('Digit2')
  await page.keyboard.press('Enter')
  await page.getByText('场景在回收站，请先在画布上恢复后再编辑').waitFor()
  assert.equal(await saveText(page), '只读')
  await page.keyboard.press('Shift+KeyA')
  assert.equal(await page.getByRole('menu').count(), 0, 'no add menu while trashed')
  await page.getByRole('alert').filter({ hasText: '回收站' }).waitFor()
  server.trashedAt = null
  await page.evaluate(() => window.__invalidate())
  await waitFor(async () => (await page.getByText('场景在回收站，请先在画布上恢复后再编辑').count()) === 0, 'untrashed')
  await page.getByRole('button', { name: '重新应用我的修改' }).click()
  await waitFor(() => server.commands.length === 2, 'kept edit saved')
  assert.ok(close(server.object(id).transform.position[0], 2, 1e-6) || server.object(id).transform.position[0] > 1.5)
  await saved(page)
  assert.deepEqual(errors, [])
  await context.close()
})

await check('history lists revisions and restores one as a new revision', async () => {
  const server = new SceneServer()
  const { context, page, errors } = await open(server)
  await addBox(page, server)
  await page.getByRole('button', { name: '历史' }).click()
  const panel = page.getByRole('complementary', { name: '历史版本' })
  await panel.waitFor()
  await waitFor(async () => (await panel.locator('li').count()) >= 1, 'history items')
  assert.match(await panel.locator('li').last().textContent(), /新建场景/, 'the creation lists on its own')
  await panel.locator('li button').last().click()
  await page.getByText(/正在预览第 1 版/).first().waitFor()
  await shot(page, '4-history-preview')
  assert.equal(await page.getByRole('treeitem', { name: /方块/ }).count(), 0, 'revision 1 has only the ground')
  await page.getByRole('button', { name: '恢复到此版本' }).click()
  await page.getByRole('button', { name: '恢复', exact: true }).click()
  await waitFor(() => server.commands.length === 2, 'whole restore')
  assert.equal(server.history.at(-1).restored_from, '1')
  await waitFor(async () => (await page.getByRole('treeitem', { name: /方块/ }).count()) === 0, 'box gone after restore')
  assert.equal(server.scene.objects.length, 1)
  assert.deepEqual(errors, [])
  await context.close()
})

await check('selection edits: box select, H / Alt+H, Shift+D, X', async () => {
  const server = new SceneServer()
  const { context, page, errors } = await open(server)
  const { x, y, box } = await viewportCenter(page)
  const first = await addBox(page, server)
  const second = await addBox(page, server)

  // Box select from empty ground around both; the locked ground stays out.
  await page.keyboard.press('Alt+KeyA')
  await page.mouse.move(box.x + 40, box.y + 40)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width - 40, box.y + box.height - 40, { steps: 8 })
  await page.mouse.up()
  const selectedRows = async () => page.locator('[role=treeitem][aria-selected=true]').allTextContents()
  assert.deepEqual(await selectedRows(), ['方块', '方块'], 'box select takes both boxes, not the locked ground')

  await page.keyboard.press('KeyH')
  await waitFor(() => server.commands.length === 3, 'hide')
  assert.deepEqual([server.object(first).visible, server.object(second).visible], [false, false])
  await page.keyboard.press('Alt+KeyH')
  await waitFor(() => server.commands.length === 4, 'reveal')
  assert.deepEqual([server.object(first).visible, server.object(second).visible], [true, true])
  await saved(page)

  // Shift+D copies and moves in one go: one add, nothing in between.
  await page.getByRole('treeitem').nth(1).click()
  await page.mouse.move(x, y)
  await page.keyboard.press('Shift+KeyD')
  await page.mouse.move(x + 60, y + 20, { steps: 5 })
  await sleep(150)
  assert.equal(server.commands.length, 4, 'the copy waits until the move ends')
  await page.mouse.click(x + 60, y + 20)
  await waitFor(() => server.commands.length === 5, 'duplicate')
  const dup = server.commands[4].payload.operations
  assert.equal(dup.length, 1)
  assert.equal(dup[0].op, 'add_objects')
  const copy = dup[0].objects[0]
  assert.notEqual(copy.id, first)
  assert.notDeepEqual(copy.transform.position, server.object(first).transform.position, 'the copy lands where it was moved')
  await saved(page)

  // X asks first; the menu's single item deletes.
  await page.keyboard.press('KeyX')
  await page.getByRole('menuitem', { name: '删除 1 个物件' }).click()
  await waitFor(() => server.commands.length === 6, 'delete')
  assert.equal(server.object(copy.id), undefined)
  await saved(page)
  assert.deepEqual(errors, [])
  await context.close()
})

await check('a held key acts once, and clearing what is already clear saves nothing', async () => {
  const server = new SceneServer()
  const { context, page, errors } = await open(server)
  const id = await addBox(page, server)
  await page.keyboard.press('KeyG')
  await page.keyboard.press('KeyX')
  await page.keyboard.press('Digit2')
  await page.keyboard.press('Enter')
  await waitFor(() => server.commands.length === 2, 'move off the origin')
  await saved(page)

  // Keydowns after the first are repeats while the key stays down.
  const hold = async (code, modifier) => {
    if (modifier) await page.keyboard.down(modifier)
    for (let i = 0; i < 4; i++) await page.keyboard.down(code)
    await page.keyboard.up(code)
    if (modifier) await page.keyboard.up(modifier)
  }
  await hold('KeyG', 'Alt')
  await waitFor(() => server.commands.length === 3, 'clear location')
  await saved(page)
  assert.deepEqual(server.object(id).transform.position, [0, 0, 0])
  await page.keyboard.press('Alt+KeyG')
  await page.keyboard.press('Alt+KeyS')
  await sleep(300)
  assert.equal(server.commands.length, 3, 'a held Alt+G clears once; clearing again changes nothing and saves nothing')

  assert.ok(await page.getByRole('treeitem').count() > 0)
  await hold('KeyN')
  assert.equal(await page.getByRole('treeitem').count(), 0, 'a held N hides the sidebar once instead of flickering')
  assert.deepEqual(errors, [])
  await context.close()
})

await check('the move tool drags the selection with its handle: one update', async () => {
  const server = new SceneServer()
  const { context, page, errors } = await open(server)
  const id = await addBox(page, server)
  const before = [...server.object(id).transform.position]
  await page.getByRole('button', { name: '移动', exact: true }).click()
  const { x, y } = await viewportCenter(page)
  // The handle's centre sits on the box's origin, the middle of the view.
  await page.mouse.move(x - 3, y + 2)
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 90, y, { steps: 10 })
  await sleep(100)
  assert.equal(server.commands.length, 1, 'nothing goes out mid-drag')
  await page.mouse.up()
  await waitFor(() => server.commands.length === 2, 'gizmo move')
  const op = server.commands[1].payload.operations[0]
  assert.equal(op.op, 'update_objects')
  assert.deepEqual(op.updates.map((u) => u.object_id), [id])
  assert.ok(Math.hypot(...server.object(id).transform.position.map((v, i) => v - before[i])) > 0.2, 'it moved')
  await saved(page)
  await shot(page, '6-gizmo')
  assert.deepEqual(errors, [])
  await context.close()
})

await check('properties commit 300 ms after typing stops; focusing alone writes nothing', async () => {
  const server = new SceneServer()
  const { context, page, errors } = await open(server)
  const id = await addBox(page, server)
  const width = page.getByLabel('宽（m）')
  await width.click()
  await width.fill('3')
  const typed = Date.now()
  await waitFor(() => server.commands.length === 2, 'debounced commit')
  assert.ok(Date.now() - typed >= 250, 'not before the pause')
  assert.equal(server.object(id).primitive.params.width, 3)
  assert.deepEqual(server.commands[1].payload.expected, { [content(id)]: '2' }, 'a parameter is a content edit')
  await page.keyboard.press('Enter')
  await sleep(400)
  assert.equal(server.commands.length, 2, 'Enter after the commit sends nothing more')
  // Rotation shows rounded degrees; focusing and leaving must not write them back.
  const rx = page.locator('.cc-scene-props fieldset').nth(1).locator('input').first()
  await rx.click()
  await page.getByLabel('名称').click()
  await sleep(400)
  assert.equal(server.commands.length, 2)
  await saved(page)
  assert.deepEqual(errors, [])
  await context.close()
})

await check('key boundaries: fields, Esc, Cmd/Ctrl+S, ?, nothing leaks to the page', async () => {
  const server = new SceneServer()
  const { context, page, errors } = await open(server)
  await addBox(page, server)
  await page.evaluate(() => {
    window.__leaked = 0
    window.addEventListener('keydown', () => window.__leaked++)
  })
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  assert.match(await page.locator('.cc-scene-hint').textContent(), /G 移动 · R 旋转/)
  await page.getByRole('button', { name: '物件' }).click()
  assert.equal(await page.getByRole('menuitem', { name: /复制/ }).locator('kbd').textContent(), process.platform === 'darwin' ? '⇧D' : 'Shift+D')
  await page.keyboard.press('Escape')

  const name = page.getByLabel('名称')
  await name.click()
  await name.fill('grsx 方块')
  await page.keyboard.press('Enter')
  await waitFor(() => server.commands.length === 2, 'rename')
  assert.deepEqual(Object.keys(server.commands[1].payload.operations[0].updates[0]), ['object_id', 'name'], 'letters typed in a field are text, not shortcuts')

  for (let i = 0; i < 3; i++) await page.keyboard.press('Escape')
  assert.equal(await page.evaluate(() => window.__closed), 0, 'Esc never closes the view')
  assert.equal(await page.locator('[role=treeitem][aria-selected=true]').count(), 0, 'Esc clears the selection')

  await page.keyboard.press(`${mod}+KeyS`)
  await waitFor(async () => (await page.locator('.cc-scene-hint').textContent()) === '场景会自动保存，不需要手动保存', 'save notice')
  await page.keyboard.press('Shift+Slash')
  await page.getByRole('dialog', { name: /快捷键/ }).waitFor()
  await page.keyboard.press('Escape')
  // From a field, a click in the viewport gives the keys back to the editor.
  await page.getByRole('treeitem', { name: /方块/ }).click()
  await page.getByLabel('名称').click()
  const { box } = await viewportCenter(page)
  await page.mouse.click(box.x + 30, box.y + 30)
  await page.keyboard.press('KeyA')
  assert.equal(await page.locator('[role=treeitem][aria-selected=true]').count(), 1, 'A selects the box after a viewport click')
  await page.keyboard.press('KeyG')
  await page.keyboard.press('KeyA')
  assert.equal(await page.evaluate(() => window.__leaked), 0, 'no key reaches listeners behind the editor')
  assert.deepEqual(errors, [])
  await context.close()
})

await check('leaving with unsaved edits is intercepted; saved, it is not', async () => {
  const server = new SceneServer()
  const { context, page, errors } = await open(server)
  const id = await addBox(page, server)
  let release
  server.hold = new Promise((r) => (release = r))
  await page.keyboard.press('KeyG')
  await page.keyboard.press('KeyX')
  await page.keyboard.press('Digit1')
  await page.keyboard.press('Enter')
  await waitFor(async () => (await saveText(page)) === '保存中', 'saving')
  const dialogs = []
  page.on('dialog', (d) => {
    dialogs.push(d.type())
    void d.dismiss()
  })
  await page.close({ runBeforeUnload: true })
  await waitFor(() => dialogs.length === 1, 'beforeunload prompt')
  assert.deepEqual(dialogs, ['beforeunload'])
  assert.equal(page.isClosed(), false, 'dismissing keeps the page')
  release()
  server.hold = null
  await waitFor(() => server.commands.length === 2, 'saved after all')
  await saved(page)
  assert.ok(server.object(id).transform.position[0] > 0.5)
  await page.close({ runBeforeUnload: true })
  await waitFor(() => page.isClosed(), 'closes without asking once saved')
  assert.equal(dialogs.length, 1)
  assert.deepEqual(errors, [])
  await context.close()
})

await check('without WebGL2 the view explains instead of going blank', async () => {
  const server = new SceneServer()
  const context = await browser.newContext({ viewport: { width: 1280, height: 820 } })
  await context.addInitScript(() => {
    const real = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
      return type === 'webgl2' ? null : real.call(this, type, ...rest)
    }
  })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await route(page, server)
  await page.goto(`${base}/.scene-editor-qa.html`)
  await page.getByText('当前浏览器无法显示 3D 场景，请使用最新版 Chrome、Edge 或 Safari').waitFor()
  assert.equal(await page.locator('.cc-scene-editor canvas').count(), 0)
  assert.deepEqual(errors, [])
  await context.close()
})

await check('trackpad swipes and pinches move the view at once, without a click', async () => {
  const server = new SceneServer()
  const { context, page, errors } = await open(server)
  await addBox(page, server)
  await page.getByRole('button', { name: '视图' }).click()
  await page.getByRole('menuitem', { name: '触控板' }).click()
  const { x, y, box } = await viewportCenter(page)
  const view = () => page.screenshot({ clip: box })
  await page.mouse.move(x, y)
  // The first wheel settles the device guess, a re-render that would hide the bug.
  await page.mouse.wheel(1, 0)
  await sleep(300)
  let before = await view()
  // Two-finger swipe orbits; the frame must change with no click after it.
  for (let i = 0; i < 5; i++) await page.mouse.wheel(40, 0)
  await sleep(300)
  let after = await view()
  assert.ok(!before.equals(after), 'a two-finger swipe redraws the view by itself')
  before = after
  // A pinch arrives as a wheel with ctrlKey.
  await page.keyboard.down('Control')
  for (let i = 0; i < 5; i++) await page.mouse.wheel(0, -30)
  await page.keyboard.up('Control')
  await sleep(300)
  after = await view()
  assert.ok(!before.equals(after), 'a pinch redraws the view by itself')
  assert.equal(server.commands.length, 1, 'moving the view saves nothing')
  assert.deepEqual(errors, [])
  await context.close()
})

await check('number keys and the axis widget turn the view as in Blender', async () => {
  const server = new SceneServer()
  const { context, page, errors } = await open(server)
  const id = await addBox(page, server)
  const { x, y, box } = await viewportCenter(page)
  await page.mouse.move(x, y)
  await page.keyboard.press('Digit1')
  await sleep(900)
  // Front view: the widget's Z head sits straight above its centre.
  await page.mouse.click(box.x + box.width - 64, box.y + 64 - 40)
  await sleep(900)
  assert.equal(await page.getByRole('treeitem', { name: /方块/ }).getAttribute('aria-selected'), 'true', 'a press on the widget is not a selection click')
  // Top view: right on screen is +X, up on screen is +Y (document -Z).
  const at = () => [...server.object(id).transform.position]
  let before = at()
  await page.mouse.move(x, y)
  await page.keyboard.press('KeyG')
  await page.mouse.move(x + 100, y, { steps: 5 })
  await page.mouse.click(x + 100, y)
  await waitFor(() => server.commands.length === 2, 'move right')
  let after = at()
  assert.ok(after[0] - before[0] > 0.3 && close(after[1], before[1], 1e-6) && close(after[2], before[2], 1e-3), `right is +X: ${before} → ${after}`)
  await saved(page)
  before = after
  await page.mouse.move(x, y)
  await page.keyboard.press('KeyG')
  await page.mouse.move(x, y - 100, { steps: 5 })
  await page.mouse.click(x, y - 100)
  await waitFor(() => server.commands.length === 3, 'move up')
  after = at()
  assert.ok(before[2] - after[2] > 0.3 && close(after[0], before[0], 1e-3), `up is +Y, document -Z: ${before} → ${after}`)
  await saved(page)
  assert.deepEqual(errors, [])
  await context.close()
})

await check('the editor makes room for the open assistant panel', async () => {
  const server = new SceneServer()
  const { context, page, errors } = await open(server)
  const editor = page.locator('.cc-scene-editor')
  const before = await editor.boundingBox()
  await page.evaluate(() => {
    const panel = document.createElement('aside')
    panel.className = 'cc-agent-panel'
    document.getElementById('root').appendChild(panel)
  })
  await sleep(100)
  const after = await editor.boundingBox()
  assert.ok(after.x + after.width <= 1280 - 380 - 24 + 1, `editor ends at ${after.x + after.width}`)
  assert.ok(after.width < before.width)
  await page.setViewportSize({ width: 700, height: 820 })
  await sleep(100)
  const narrow = await editor.boundingBox()
  assert.ok(narrow.x + narrow.width >= 700 - 12 - 1, 'a bottom-sheet panel takes no width from the editor')
  assert.deepEqual(errors, [])
  await context.close()
})

await check('opening the canvas page loads no three.js', async () => {
  const context = await browser.newContext()
  const page = await context.newPage()
  const requested = []
  page.on('request', (r) => requested.push(r.url()))
  await page.goto(`${base}/.scene-canvas-qa.html`)
  await page.waitForFunction(() => window.__loaded === true, null, { timeout: 20_000 })
  await sleep(300)
  const three = requested.filter((u) => /\/(three|@react-three)[/_.]/.test(u) || /deps\/(three|@react-three)/.test(u))
  assert.deepEqual(three, [], 'the editor and three load only when a scene opens')
  assert.ok(requested.some((u) => u.includes('WorkspacePage')), 'the canvas page itself loaded')
  await context.close()
})

// --- code models (C2): the real sandbox, mocked uploads and tickets -------

const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
const objectID = (tag) => `sobj_${tag.padEnd(21, '0')}`
const codePanel = (page) => page.getByRole('complementary', { name: '代码' })

/** Replaces the whole text in the code panel's editor. */
async function replaceCode(page, code) {
  await page.locator('.cc-scene-code .cm-content').click()
  await page.keyboard.press(`${mod}+KeyA`)
  await page.keyboard.insertText(code)
}

async function generateButton(page, name) {
  const button = codePanel(page).getByRole('button', { name, exact: true })
  await waitFor(() => button.isEnabled(), `${name} ready`, 15_000)
  return button
}

await check('a code model: 代码模型… then 生成 is one command at the menu point, and it is there after reopening', async () => {
  const server = new SceneServer()
  const { context, page, errors } = await open(server)
  const boxAt = server.object(await addBox(page, server)).transform.position
  const { x, y } = await viewportCenter(page)
  await page.mouse.move(x, y)
  await page.keyboard.press('Shift+KeyA')
  await page.getByRole('menuitem', { name: '代码模型…' }).click()
  const generate = await generateButton(page, '生成')
  assert.match(await codePanel(page).locator('.cm-content').textContent(), /export const params/, 'a new model starts from the template')
  await generate.click()
  await waitFor(() => server.commands.length === 2, 'create command', 20_000)
  await saved(page)
  const { operations, expected } = server.commands[1].payload
  assert.deepEqual(operations.map((op) => op.op), ['commit_model', 'add_objects'], 'one command: the model and its instance')
  const [commit, add] = operations
  assert.equal(commit.generator.code, defaultModuleCode)
  assert.equal(commit.base_content_id, undefined)
  assert.deepEqual(commit.manifest, templateManifest, 'the host computed the manifest')
  assert.equal(server.uploads.get(commit.glb_upload_id).kind, 'model')
  assert.equal(server.uploads.get(commit.thumbnail_upload_id).mime, 'image/png')
  assert.ok(server.uploadBytes.get(commit.glb_upload_id).equals(templateGLB), 'the uploaded GLB is the template baked by the real sandbox')
  assert.deepEqual(add.objects[0].transform.position, boxAt, 'it lands where the menu opened, like a box')
  assert.deepEqual(add.objects[0].model, { ref: commit.ref })
  assert.deepEqual(Object.keys(expected), ['objects'])
  const item = page.getByRole('treeitem', { name: /代码模型/ })
  await item.waitFor()
  assert.equal(await item.getAttribute('aria-selected'), 'true', 'the new model is selected')
  await generateButton(page, '重新生成')
  assert.match(server.object(add.objects[0].id).model.content_revision_id, /^ccrv_m/)
  await sleep(500)
  await shot(page, 'model-created')
  assert.deepEqual(errors, [])
  await context.close()

  const again = await open(server)
  await again.page.getByRole('treeitem', { name: /代码模型/ }).click()
  await again.page.getByLabel('高度（m）', { exact: true }).waitFor()
  await sleep(500)
  assert.equal(await again.page.getByText('模型不可用').count(), 0, 'the saved model loads by ticket')
  assert.deepEqual(again.errors, [])
  await again.context.close()
})

await check('a parameter change rebakes into a new revision; Cmd+Z and redo switch the model back and forth', async () => {
  const server = new SceneServer()
  const rev = server.seedModel()
  const pillar = objectID('pillar')
  server.seedInstance(pillar, rev)
  const { context, page, errors } = await open(server)
  await page.getByRole('treeitem', { name: /柱/ }).click()
  const height = page.getByLabel('高度（m）', { exact: true })
  await height.fill('5')
  await height.press('Enter')
  await waitFor(() => server.commands.length === 1, 'retune command', 20_000)
  await saved(page)
  const [commit, set] = server.commands[0].payload.operations
  assert.equal(commit.base_content_id, server.models.get(rev).content_id, 'an unshared model gets a new revision of the same content')
  assert.equal(commit.generator.params.height, 5)
  assert.equal(commit.manifest.bounds.max[1], 5, 'the bake used the new height')
  assert.deepEqual(set, { op: 'set_instance_model', object_id: pillar, model: { ref: commit.ref }, scope: 'this', drop_incompatible_pose: true })
  assert.deepEqual(Object.keys(server.commands[0].payload.expected), [content(pillar)])
  const next = server.object(pillar).model.content_revision_id
  assert.notEqual(next, rev)

  await page.locator('.cc-scene-editor canvas').click({ position: { x: 20, y: 20 } })
  await page.keyboard.press(`${mod}+KeyZ`)
  await waitFor(() => server.commands.length === 2, 'undo')
  assert.deepEqual(server.commands[1].payload.operations, [{ op: 'restore_units', from_revision: '1', units: [content(pillar)] }])
  assert.equal(server.object(pillar).model.content_revision_id, rev, 'undo brings the old model back')
  await saved(page)
  await page.keyboard.press(`${mod}+Shift+KeyZ`)
  await waitFor(() => server.commands.length === 3, 'redo')
  assert.equal(server.object(pillar).model.content_revision_id, next)
  await saved(page)
  await page.getByRole('treeitem', { name: /柱/ }).click()
  await waitFor(async () => (await page.getByLabel('高度（m）', { exact: true }).inputValue()) === '5', 'the panel shows the redone value')

  // Past the definition's max, the field sends the max.
  await height.fill('99')
  await height.press('Enter')
  await waitFor(() => server.commands.length === 4, 'clamped retune', 20_000)
  await saved(page)
  assert.equal(server.commands[3].payload.operations[0].generator.params.height, 12, 'clamped to max')
  assert.deepEqual(errors, [])
  await context.close()
})

await check('a shared model forks by default; 应用到全部 switches every instance', async () => {
  const server = new SceneServer()
  const rev = server.seedModel()
  const [a, b, c] = ['a', 'b', 'c'].map((t) => objectID(`pillar${t}`))
  server.seedInstance(a, rev, -2, '柱 A')
  server.seedInstance(b, rev, 0, '柱 B')
  server.seedInstance(c, rev, 2, '柱 C')
  const { context, page, errors } = await open(server)
  await page.getByRole('treeitem', { name: /柱 A/ }).click()
  await page.getByText('与 2 个实例共用').waitFor()
  const height = page.getByLabel('高度（m）', { exact: true })
  await height.fill('4')
  await height.press('Enter')
  await waitFor(() => server.commands.length === 1, 'fork command', 20_000)
  await saved(page)
  const [fork, forkSet] = server.commands[0].payload.operations
  assert.equal(fork.base_content_id, undefined, 'only this one: a new model')
  assert.equal(forkSet.scope, 'this')
  assert.equal(server.object(b).model.content_revision_id, rev, 'the others keep theirs')
  assert.equal(server.object(c).model.content_revision_id, rev)
  await sleep(500)
  await shot(page, 'model-forked')

  await page.getByRole('treeitem', { name: /柱 B/ }).click()
  await page.getByText('与 1 个实例共用').waitFor()
  await page.getByLabel('应用到全部').check()
  const heightB = page.getByLabel('高度（m）', { exact: true })
  await heightB.fill('6')
  await heightB.press('Enter')
  await waitFor(() => server.commands.length === 2, 'all-instances command', 20_000)
  await saved(page)
  const [all, allSet] = server.commands[1].payload.operations
  assert.equal(all.base_content_id, server.models.get(rev).content_id)
  assert.equal(allSet.scope, 'all_instances')
  assert.deepEqual(allSet.object_ids, [b, c])
  assert.deepEqual(Object.keys(server.commands[1].payload.expected).sort(), [content(b), content(c)].sort())
  assert.equal(server.object(b).model.content_revision_id, server.object(c).model.content_revision_id)
  assert.notEqual(server.object(b).model.content_revision_id, rev)
  assert.deepEqual(errors, [])
  await context.close()
})

await check('someone else changing the model while it bakes and uploads: the save asks first', async () => {
  const server = new SceneServer()
  const rev = server.seedModel()
  const theirs = server.seedModel({ params: { ...templateParams, height: 2 } })
  const pillar = objectID('pillar')
  server.seedInstance(pillar, rev)
  const { context, page, errors } = await open(server)
  await page.getByRole('treeitem', { name: /柱/ }).click()
  let release
  server.uploadHold = new Promise((resolve) => (release = resolve))
  const height = page.getByLabel('高度（m）', { exact: true })
  await height.fill('5')
  await height.press('Enter')
  await waitFor(() => server.uploads.size === 2, 'both uploads started', 20_000)

  // While the uploads wait, another tab switches the same instance's model,
  // and this tab reads it.
  server.external([{ op: 'set_instance_model', object_id: pillar, model: { content_revision_id: theirs }, scope: 'this' }])
  const reads = server.reads
  await page.evaluate(() => window.__invalidate())
  await waitFor(() => server.reads > reads, 're-read')
  await sleep(300)
  server.uploadHold = null
  release()

  await page.getByRole('alert').filter({ hasText: '重新应用' }).waitFor({ timeout: 20_000 })
  assert.equal(await saveText(page), '有冲突待处理')
  assert.equal(server.commands.length, 0, 'nothing was saved over theirs')
  assert.equal(server.object(pillar).model.content_revision_id, theirs)
  assert.deepEqual(errors, [])
  await context.close()
})

await check('a syntax error shows its line and changes nothing; new parameter definitions come through on 重新生成', async () => {
  const server = new SceneServer()
  const rev = server.seedModel()
  const pillar = objectID('pillar')
  server.seedInstance(pillar, rev)
  const { context, page, errors } = await open(server)
  await page.getByRole('treeitem', { name: /柱/ }).click()
  await page.getByRole('button', { name: '编辑代码' }).click()
  let regenerate = await generateButton(page, '重新生成')
  assert.match(await codePanel(page).locator('.cm-content').textContent(), /export const params/, 'the model\'s own code is loaded')
  await replaceCode(page, 'export const mount = "floor"\nexport default function build({ THREE }) {\n  return new THREE.Group(\n}\n')
  await regenerate.click()
  await codePanel(page).getByText(/^第 4 行：/).waitFor({ timeout: 10_000 })
  assert.equal(await page.locator('.cc-code-error-line').count(), 1, 'the line is marked')
  assert.equal(server.commands.length, 0, 'the scene is unchanged')
  assert.equal(server.uploads.size, 0, 'nothing was uploaded')

  await replaceCode(page, defaultModuleCode.replace('  broken: {', "  width: { type: 'number', default: 1, min: 0.5, max: 3, unit: 'm', label: '宽度' },\n  broken: {"))
  regenerate = await generateButton(page, '重新生成')
  await regenerate.click()
  await waitFor(() => server.commands.length === 1, 'regenerate command', 20_000)
  await saved(page)
  const [commit] = server.commands[0].payload.operations
  assert.deepEqual(commit.generator.params_schema.width, { type: 'number', default: 1, min: 0.5, max: 3, unit: 'm', label: '宽度' })
  assert.equal(commit.generator.params.width, 1, 'a new parameter starts at its default')
  assert.equal(await page.locator('.cc-code-error-line').count(), 0)
  await page.getByLabel('宽度（m）', { exact: true }).waitFor({ timeout: 10_000 })
  assert.deepEqual(errors, [])
  await context.close()
})

await check('a model over the limit is refused before anything is uploaded', async () => {
  const server = new SceneServer()
  const { context, page, errors } = await open(server)
  const { x, y } = await viewportCenter(page)
  await page.mouse.move(x, y)
  await page.keyboard.press('Shift+KeyA')
  await page.getByRole('menuitem', { name: '代码模型…' }).click()
  await generateButton(page, '生成')
  await replaceCode(page, `export const mount = 'free'
export default function build({ THREE, lib }) {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3))
  g.setIndex(new THREE.BufferAttribute(new Uint32Array(300001 * 3).map((_, i) => i % 3), 1))
  return new THREE.Mesh(g, lib.material('a'))
}
`)
  await (await generateButton(page, '生成')).click()
  await codePanel(page).getByText(/模型超出上限/).waitFor({ timeout: 15_000 })
  assert.equal(server.uploads.size, 0)
  assert.equal(server.commands.length, 0)
  assert.deepEqual(errors, [])
  await context.close()
})

await check('with the focus in the code panel, Cmd+Z undoes text and leaves the scene alone', async () => {
  const server = new SceneServer()
  const { context, page, errors } = await open(server)
  await addBox(page, server)
  const { x, y } = await viewportCenter(page)
  await page.mouse.move(x, y)
  await page.keyboard.press('Shift+KeyA')
  await page.getByRole('menuitem', { name: '代码模型…' }).click()
  await generateButton(page, '生成')
  const text = codePanel(page).locator('.cm-content')
  await text.click()
  await page.keyboard.press(`${mod}+End`)
  await page.keyboard.type('// 草稿')
  await waitFor(async () => (await text.textContent()).includes('// 草稿'), 'typed')
  await page.keyboard.press(`${mod}+KeyZ`)
  await waitFor(async () => !(await text.textContent()).includes('// 草稿'), 'text undone')
  await sleep(300)
  assert.equal(server.commands.length, 1, 'no restore_units went out')
  assert.equal(server.scene.objects.length, 2, 'the box is still there')
  assert.deepEqual(errors, [])
  await context.close()
})

await check('a model that cannot be shown is a grey block and says so', async () => {
  const server = new SceneServer()
  const missing = server.seedModel()
  server.mediaMissing.add(missing)
  server.seedInstance(objectID('gone'), 'ccrv_gone1', -1, '已删模型')
  server.seedInstance(objectID('broken'), missing, 1, '坏模型')
  const { context, page, errors } = await open(server)
  await page.getByRole('treeitem', { name: /已删模型/ }).click()
  await page.getByText('模型不可用').waitFor()
  await page.getByRole('treeitem', { name: /坏模型/ }).click()
  await page.getByText('模型不可用').waitFor({ timeout: 10_000 })
  assert.deepEqual(errors, [])
  await context.close()
})

// --- the assistant's work, as the editor shows it ---------------------------

/** Pixels in the assistant's outline colour (look.ts agentEdge, #17a397). */
async function agentPixels(page, png) {
  return page.evaluate(async (src) => {
    const i = await new Promise((resolve) => { const x = new Image(); x.onload = () => resolve(x); x.src = src })
    const c = document.createElement('canvas')
    c.width = i.width
    c.height = i.height
    const g = c.getContext('2d')
    g.drawImage(i, 0, 0)
    const p = g.getImageData(0, 0, c.width, c.height).data
    let n = 0
    for (let k = 0; k < p.length; k += 4) if (Math.abs(p[k] - 23) < 30 && Math.abs(p[k + 1] - 163) < 30 && Math.abs(p[k + 2] - 151) < 30) n++
    return n
  }, `data:image/png;base64,${png.toString('base64')}`)
}
const boxObject = (id, name, x, order) => ({ id, kind: 'primitive', name, parent_id: null, order, transform: { ...identity(), position: [x, 0, 0] }, visible: true, locked: false, primitive: { builtin: 'box@1' } })
const agentBadge = (page, name) => page.getByRole('treeitem', { name: new RegExp(name) }).locator('.cc-scene-row-agent')
const bakeSummary = (id, target) => ({ id, kind: 'bake_model', state: 'queued', run_id: 'car_qa', created_at: '2026-10-18T00:00:00Z', target })

await check('the assistant’s changes are outlined and labelled for a minute; touching them warns without blocking', async () => {
  const server = new SceneServer()
  const chair = objectID('chair')
  const table = objectID('table')
  server.external([{ op: 'add_objects', objects: [boxObject(table, '桌子', 2.5, 1)] }])
  // The assistant added the chair 48 seconds ago: its outline has about 12 seconds left.
  server.external([{ op: 'add_objects', objects: [boxObject(chair, '椅子', -2.5, 2)] }], { actor: 'agent', at: Date.now() - 48_000 })
  const { context, page, errors } = await open(server)
  await agentBadge(page, '椅子').waitFor()
  assert.equal(await agentBadge(page, '桌子').count(), 0)
  const { box: clip } = await viewportCenter(page)
  assert.ok((await agentPixels(page, await page.screenshot({ clip }))) > 50, 'the chair is outlined in the assistant’s colour')
  // Selecting it says so; hiding it still saves.
  await page.getByRole('treeitem', { name: /椅子/ }).click()
  await waitFor(async () => (await page.locator('.cc-scene-hint').textContent()) === '助手正在修改此物件，你的修改可能让它重做', 'soft notice on select')
  await page.locator('.cc-scene-hint').filter({ hasNotText: '助手' }).waitFor({ timeout: 6000 })
  const before = server.commands.length
  await page.getByRole('treeitem', { name: /椅子/ }).getByRole('button', { name: '隐藏' }).click()
  await waitFor(() => server.commands.length === before + 1, 'the edit went out')
  await saved(page)
  assert.equal(await page.locator('.cc-scene-hint').textContent(), '助手正在修改此物件，你的修改可能让它重做', 'soft notice on edit')
  assert.equal(server.object(chair).visible, false)
  // The assistant moves the table now: its outline comes with the notification.
  server.external([{ op: 'update_objects', updates: [{ object_id: table, transform: { ...identity(), position: [3, 0, 0] } }] }], { actor: 'agent' })
  await page.evaluate(() => window.__invalidate())
  await agentBadge(page, '桌子').waitFor({ timeout: 4000 })
  // The chair's minute runs out; the table's has just begun.
  await agentBadge(page, '椅子').waitFor({ state: 'detached', timeout: 20_000 })
  assert.equal(await agentBadge(page, '桌子').count(), 1)
  assert.deepEqual(errors, [])
  await context.close()
})

await check('a model the assistant is adding stands as a placeholder with the status line until its job ends', async () => {
  const server = new SceneServer()
  // The chair goes under the shelf, 3 m along from it: at the origin, in the middle of the view.
  const shelf = objectID('shelf')
  server.external([{ op: 'add_objects', objects: [boxObject(shelf, '架子', -3, 1)] }])
  server.jobs = [bakeSummary('csj_add', { op: 'add', object: { name: '椅子', parent_id: shelf, transform: { ...identity(), position: [3, 0, 0] } } })]
  const { context, page, errors } = await open(server)
  const activity = page.locator('.cc-scene-activity')
  await waitFor(async () => (await activity.count()) > 0 && (await activity.textContent()) === '助手正在生成「椅子」…', 'status line')
  await sleep(300)
  const { box: clip, x, y } = await viewportCenter(page)
  const drawn = await agentPixels(page, await page.screenshot({ clip }))
  assert.ok(drawn > 30, `the placeholder is drawn (${drawn} px)`)
  const middle = await agentPixels(page, await page.screenshot({ clip: { x: x - 70, y: y - 70, width: 140, height: 140 } }))
  assert.ok(middle > 10, `it stands where its parent puts it (${middle} px in the middle)`)
  // It cannot be picked: a click on it selects neither it nor the shelf it hangs from.
  await page.mouse.click(x, y)
  await sleep(200)
  assert.equal(await page.locator('[role=treeitem][aria-selected=true]').count(), 0)
  server.jobs = []
  await page.evaluate(() => window.__invalidate())
  await activity.waitFor({ state: 'detached', timeout: 4000 })
  await sleep(300)
  assert.ok((await agentPixels(page, await page.screenshot({ clip }))) < drawn / 10, 'the placeholder is gone with its job')
  // A bake replacing an object outlines it; two bakes say how many.
  server.jobs = [bakeSummary('csj_add', { op: 'add', object: { name: '椅子' } }), bakeSummary('csj_rep', { op: 'replace', object_ids: ['sobj_ground'] })]
  await page.evaluate(() => window.__invalidate())
  await agentBadge(page, '地面').waitFor({ timeout: 4000 })
  assert.equal(await activity.textContent(), '助手正在生成「椅子」等 2 个模型…')
  assert.equal(server.commands.length, 0)
  assert.deepEqual(errors, [])
  await context.close()
})

await check('the editor view claims its own scene’s jobs before the account’s older ones', async () => {
  const server = new SceneServer()
  const { context, page, errors } = await open(server, { query: '?host=1' })
  await waitFor(() => server.claims.some((c) => c.document_id === DOC), 'the editor asks for its scene', 10_000)
  const job = (id, doc) => ({ id, document_id: doc, kind: 'render_view', request: { preset: 'overview' }, attempt: 0, claim_token: `tok_${id}`, lease_until: '2100-01-01T00:00:00Z', deadline: '2100-01-01T00:00:00Z' })
  server.claimable = [job('csj_other', 'cwdoc_other'), job('csj_this', DOC)]
  await page.evaluate(() => window.__invalidate())
  await waitFor(() => server.completes.length === 2, 'both jobs reported', 30_000)
  assert.deepEqual(server.completes.map((c) => c.id), ['csj_this', 'csj_other'])
  assert.equal(server.completes[0].payload.outcome, 'succeeded')
  assert.equal(server.completes[0].payload.render.scene_revision, '1')
  assert.deepEqual(errors, [])
  await context.close()
})

await check('the editor hands its scene and selection to the assistant panel, and takes them back when trashed or closed', async () => {
  const server = new SceneServer()
  const chair = objectID('chair')
  server.external([{ op: 'add_objects', objects: [boxObject(chair, '椅子', 1, 1)] }])
  const { context, page, errors } = await open(server)
  const shared = async () => JSON.stringify(await page.evaluate(() => window.__context()))
  await waitFor(async () => (await shared()) === JSON.stringify({ documentID: DOC, selected: [], names: {} }), 'the scene, nothing selected')
  await page.getByRole('treeitem', { name: /椅子/ }).click()
  await waitFor(async () => (await shared()) === JSON.stringify({ documentID: DOC, selected: [chair], names: { [chair]: '椅子' } }), 'the selection')
  // A trashed scene cannot be worked on: a run that named it would be refused.
  server.trashedAt = '2026-10-18T10:00:00Z'
  await page.evaluate(() => window.__invalidate())
  await waitFor(async () => (await shared()) === 'null', 'nothing while trashed')
  server.trashedAt = null
  await page.evaluate(() => window.__invalidate())
  await waitFor(async () => (await shared()) !== 'null', 'back after untrash')
  await page.getByRole('button', { name: '还原节点' }).click()
  await page.locator('#closed').waitFor()
  assert.equal(await shared(), 'null')
  assert.deepEqual(errors, [])
  await context.close()
})


// --- cameras and export (C4) ------------------------------------------------

/** Gradient energy of a PNG inside a rectangle given as fractions [x0, y0, x1, y1]: blur lowers it. */
async function sharpness(page, png, rect) {
  return page.evaluate(async ([src, rect]) => {
    const img = await new Promise((resolve) => { const i = new Image(); i.onload = () => resolve(i); i.src = src })
    const [x0, y0, x1, y1] = rect
    const w = Math.round(img.width * (x1 - x0)), h = Math.round(img.height * (y1 - y0))
    const c = document.createElement('canvas')
    c.width = w
    c.height = h
    const g = c.getContext('2d')
    g.drawImage(img, img.width * x0, img.height * y0, w, h, 0, 0, w, h)
    const d = g.getImageData(0, 0, w, h).data
    const lum = (i) => d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114
    let e = 0
    for (let y = 0; y < h - 1; y++) for (let x = 0; x < w - 1; x++) {
      const i = (y * w + x) * 4
      // Squared: blurring an edge keeps its summed gradient but spreads it thin.
      e += (lum(i) - lum(i + 4)) ** 2 + (lum(i) - lum(i + w * 4)) ** 2
    }
    return e / (w * h)
  }, [`data:image/png;base64,${png.toString('base64')}`, rect])
}

const cameraObject = (id, name, order, camera, position = [0, 1.6, 8]) => ({ id, kind: 'camera', name, parent_id: null, order, transform: { ...identity(), position }, visible: true, locked: false, camera })
const emptyObject = (id, name, order, position) => ({ id, kind: 'group', name, parent_id: null, order, transform: { ...identity(), position }, visible: true, locked: false })

await check('viewport overlays: toggle helpers, capture the clean view and restore the preference', async () => {
  const server = new SceneServer()
  server.external([{ op: 'add_objects', objects: [
    cameraObject(objectID('cam'), '机位', 1, {}),
    emptyObject(objectID('empty'), '空物件', 2, [-2, 1, 0]),
    { ...emptyObject(objectID('light'), '面光源', 3, [2, 3, 0]), kind: 'light', light: { type: 'area' } },
  ] }])
  const { context, page, errors } = await open(server)
  try {
    const toggle = page.getByRole('button', { name: '显示叠加层', exact: true })
    assert.equal(await toggle.getAttribute('aria-pressed'), 'true')
    await addBox(page, server)
    await page.getByRole('button', { name: '移动', exact: true }).click()
    await page.getByRole('button', { name: '最终渲染', exact: true }).click()
    const final = page.getByRole('button', { name: '最终渲染', exact: true })
    const area = () => page.evaluate(() => window.__sceneGPU.areaFaces())
    await waitFor(async () => (await area()).lights.length === 1 && (await area()).outlines.length === 1, 'light and its helper are drawn')
    const canvas = page.locator('.cc-scene-viewport canvas')
    const clip = await canvas.boundingBox()
    const before = await settledShot(page, clip)
    const count = server.commands.length
    await toggle.focus()
    await page.keyboard.press('Space')
    assert.equal(await toggle.getAttribute('aria-pressed'), 'false')
    assert.equal(await final.getAttribute('aria-pressed'), 'true')
    await waitFor(async () => (await area()).outlines.length === 0, 'light helper gone')
    assert.equal((await area()).lights.length, 1, 'the light still illuminates the scene')
    const clean = await settledShot(page, clip)
    assert.ok(await pixelDiff(page, before, clean, 12) > 0.005, 'viewport pixels change')
    await page.getByRole('button', { name: '视口截图', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '视口截图', exact: true })
    const preview = dialog.getByRole('img', { name: '当前 3D 视口截图' })
    const bytes = await preview.evaluate(async (img) => Array.from(new Uint8Array(await (await fetch(img.src)).arrayBuffer())))
    assert.ok(await pixelDiff(page, clean, Buffer.from(bytes), 12) < 0.001, 'PNG matches the clean viewport')
    await page.keyboard.press('Escape')

    await page.getByRole('treeitem', { name: /机位/ }).click()
    await page.keyboard.press('Digit0')
    const guides = page.getByRole('button', { name: '构图辅助线' })
    const frame = page.locator('.cc-scene-camframe')
    await frame.waitFor()
    assert.equal(await guides.count(), 0)
    await toggle.click()
    await guides.click()
    await page.getByRole('menu').getByLabel('三分线').check()
    assert.equal(await frame.locator('line').count(), 4)
    await toggle.click()
    assert.equal(await frame.locator('line').count(), 0)
    await toggle.click()
    assert.equal(await frame.locator('line').count(), 4, 'the chosen guides come back')
    await toggle.click()
    await page.getByRole('button', { name: '还原节点' }).click()
    await page.locator('#closed').waitFor()
    await page.evaluate(() => window.__reopen())
    await viewportReady(page)
    assert.equal(await toggle.getAttribute('aria-pressed'), 'false')
    assert.equal(server.commands.length, count, 'display preferences are not scene edits')
    await page.setViewportSize({ width: 390, height: 820 })
    const button = await toggle.boundingBox()
    assert.ok(button.x >= 0 && button.x + button.width <= 390)
    await toggle.click()
    assert.equal(await toggle.getAttribute('aria-pressed'), 'true')
    await page.setViewportSize({ width: 1024, height: 820 })
    await page.evaluate(() => {
      const panel = document.createElement('aside')
      panel.className = 'cc-agent-panel'
      document.getElementById('root').appendChild(panel)
    })
    const header = page.locator('.cc-scene-editor > header')
    assert.ok(await header.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), 'the toolbar fits beside the assistant')
    assert.deepEqual(errors, [])
  } finally { await context.close() }
})

await check('Add > 摄像机 stands at the view; 0 looks through it in a frame with guides; 1 leaves', async () => {
  const server = new SceneServer()
  const { context, page, errors } = await open(server)
  const { x, y } = await viewportCenter(page)
  await page.mouse.move(x, y)
  await page.keyboard.press('Shift+KeyA')
  await page.getByRole('menuitem', { name: '摄像机' }).click()
  await waitFor(() => server.commands.length === 1, 'add camera')
  const cam = server.commands[0].payload.operations[0].objects[0]
  assert.deepEqual([cam.kind, cam.name, cam.camera], ['camera', '摄像机 1', {}])
  assert.ok(Math.hypot(...cam.transform.position) > 5, `stands where the view looks from: ${cam.transform.position}`)
  await page.keyboard.press('Digit0')
  const frame = page.locator('.cc-scene-camframe')
  await frame.waitFor()
  assert.match(await frame.textContent(), /摄像机 1 · 35 mm/)
  const box = await frame.boundingBox()
  const view = await viewportCenter(page)
  assert.ok(Math.abs(box.width / box.height - 1.5) < 0.02, `3:2 frame: ${box.width}×${box.height}`)
  assert.ok(Math.abs(Math.max(box.width / view.box.width, box.height / view.box.height) - 0.9) < 0.02, 'fills 90% of the viewport')
  await page.getByRole('button', { name: '构图辅助线' }).click()
  await page.getByRole('menu').getByLabel('三分线').check()
  await page.getByRole('menu').getByLabel('对角线').check()
  assert.equal(await frame.locator('line').count(), 6)
  await shot(page, 'c4-camera-view')
  await page.keyboard.press('Digit1')
  await frame.waitFor({ state: 'detached' })
  assert.deepEqual(errors, [])
  await context.close()
})

await check('0 again leaves the camera view for the view it came from, orthographic too', async () => {
  const server = new SceneServer()
  server.external([{ op: 'add_objects', objects: [cameraObject(objectID('cam'), '机位', 1, {})] }])
  const { context, page, errors } = await open(server)
  const { box } = await viewportCenter(page)
  const frame = page.locator('.cc-scene-camframe')
  const roundTrip = async (view) => {
    await sleep(1200)
    const before = await page.screenshot({ clip: box })
    await page.keyboard.press('Digit0')
    await frame.waitFor()
    await sleep(1200)
    assert.ok((await pixelDiff(page, await page.screenshot({ clip: box }), before)) > 0.02, `${view}: the camera view is a different picture`)
    await page.keyboard.press('Digit0')
    await frame.waitFor({ state: 'detached' })
    let back = 1
    for (const started = Date.now(); back >= 0.005 && Date.now() - started < 5000; await sleep(200))
      back = await pixelDiff(page, await page.screenshot({ clip: box }), before)
    assert.ok(back < 0.005, `${view}: back to the view it came from (${(back * 100).toFixed(2)}% of pixels differ)`)
  }
  await roundTrip('perspective')
  await page.keyboard.press('Digit7')
  await page.keyboard.press('Digit5')
  await roundTrip('top orthographic')
  assert.deepEqual(errors, [])
  await context.close()
})

await check('Add > 空物体 shows a marker; the camera focuses on it by 拾取, its sharp range shows', async () => {
  const server = new SceneServer()
  const cam = objectID('cam')
  server.external([{ op: 'add_objects', objects: [cameraObject(cam, '机位', 1, { depth_of_field: true, f_stop: 2.8, focal_mm: 50 })] }])
  const { context, page, errors } = await open(server)
  const { x, y } = await viewportCenter(page)
  await page.mouse.move(x, y)
  await page.keyboard.press('Shift+KeyA')
  await page.getByRole('menuitem', { name: '空物体' }).click()
  await waitFor(() => server.commands.length === 1, 'add empty')
  const empty = server.commands[0].payload.operations[0].objects[0]
  assert.deepEqual([empty.kind, empty.name], ['group', '空物体 1'])
  await saved(page)
  await page.getByRole('treeitem', { name: /机位/ }).click()
  const props = page.getByRole('group', { name: '摄像机' })
  await props.getByLabel('物件').check()
  await waitFor(() => server.commands.length === 2, 'focus by object')
  await saved(page)
  await props.getByRole('button', { name: '拾取' }).click()
  // The empty sits where the view's centre hit; a click there picks it.
  await page.mouse.click(x, y)
  await waitFor(() => server.commands.length === 3, 'picked')
  const update = server.commands[2].payload.operations[0].updates[0]
  assert.deepEqual([update.object_id, update.camera], [cam, { focus_object_id: empty.id }])
  await saved(page)
  assert.match(await props.textContent(), /清晰范围 [\d.]+ m – [\d.]+ m/)
  assert.deepEqual(errors, [])
  await context.close()
})

await check('a sensor preset changes only sensor_mm and the equivalent focal length', async () => {
  const server = new SceneServer()
  const cam = objectID('cam')
  server.external([{ op: 'add_objects', objects: [cameraObject(cam, '机位', 1, { focal_mm: 35 })] }])
  const { context, page, errors } = await open(server)
  await page.getByRole('treeitem', { name: /机位/ }).click()
  const props = page.getByRole('group', { name: '摄像机' })
  await props.getByRole('button', { name: '更多' }).click()
  await props.getByLabel('传感器预设').selectOption('APS-C')
  await waitFor(() => server.commands.length === 1, 'preset')
  assert.deepEqual(server.commands[0].payload.operations[0].updates[0].camera, { sensor_mm: [23.5, 15.6] })
  await saved(page)
  assert.match(await props.textContent(), /等效全画幅 53\.6 mm/)
  assert.deepEqual(errors, [])
  await context.close()
})

/** A scene to export: a box in focus 8 m ahead, a far tower, two cameras. */
function exportScene(dof) {
  const server = new SceneServer()
  const near = objectID('near'), far = objectID('far'), aim = objectID('aim'), a = objectID('cama'), b = objectID('camb')
  server.external([{ op: 'add_objects', objects: [
    { ...boxObject(near, '近处方块', 0, 1), transform: { ...identity(), position: [0, 0, 0] } },
    { ...boxObject(far, '远处塔', 0, 2), transform: { position: [4, 0, -40], rotation: [0, 0, 0, 1], scale: [3, 8, 3] } },
    emptyObject(aim, '空物体 1', 3, [0, 0.5, 0]),
    cameraObject(a, '机位 A', 4, { focal_mm: 50, depth_of_field: dof, f_stop: 1.4, focus_object_id: aim }, [0, 0.5, 8]),
    cameraObject(b, '机位 B', 5, { focal_mm: 35, aspect: '2:3' }, [6, 1.6, 6]),
  ] }])
  return { server, a, b }
}

async function runExport(page, server) {
  await page.getByRole('button', { name: '导出' }).first().click()
  const dialog = page.getByRole('dialog', { name: '导出分镜' })
  await dialog.waitFor()
  assert.match(await dialog.textContent(), /共 4 张/)
  await dialog.getByRole('button', { name: '导出' }).click()
  await waitFor(() => server.exports.length === 1, 'export submitted', 180_000)
  await dialog.getByText('已成功导出 4 张分镜图到画布').waitFor()
  assert.equal(await dialog.locator('.cc-export-thumb img').count(), 4)
  await dialog.getByRole('button', { name: '留在编辑器' }).click()
  await dialog.waitFor({ state: 'detached' })
  const body = server.exports[0]
  return body.payload.shots.map((s) => ({ camera: s.camera_object_id, images: s.images.map((img) => ({ pass: img.pass, png: server.uploadBytes.get(img.upload_id) })) }))
}

await check('export: two cameras × clay and line, 2048 PNGs at each camera’s shape; depth of field blurs clay out of focus only', async () => {
  const started = Date.now()
  const off = exportScene(false)
  const first = await open(off.server, { query: '?export=1' })
  const sharp = await runExport(first.page, off.server)
  const ms = Date.now() - started
  const body = off.server.exports[0]
  assert.equal(body.operation_id.length, 36)
  assert.equal(body.payload.canvas_id, 'ccv_qa')
  assert.equal(body.payload.scene_node_id, 'cwnode_qa')
  assert.deepEqual(sharp.map((s) => [s.camera, s.images.map((i) => i.pass)]), [[off.a, ['clay', 'line']], [off.b, ['clay', 'line']]])
  assert.deepEqual(pngSize(sharp[0].images[0].png), { width: 2048, height: 1365 })
  assert.deepEqual(pngSize(sharp[1].images[1].png), { width: 1365, height: 2048 }, 'portrait camera, long side 2048')
  await first.page.locator('.cc-scene-hint').filter({ hasText: '已导出 4 张图到画布' }).waitFor()
  assert.deepEqual(first.errors, [])
  await first.context.close()

  const on = exportScene(true)
  const second = await open(on.server, { query: '?export=1' })
  const blurred = await runExport(second.page, on.server)
  const page = second.page
  const [sClay, bClay] = [sharp[0].images[0].png, blurred[0].images[0].png]
  if (process.env.SCENE_E2E_SHOTS) {
    for (const [name, png] of [['clay', sClay], ['clay-dof', bClay], ['line', sharp[0].images[1].png], ['portrait', sharp[1].images[0].png]]) await writeFile(`${process.env.SCENE_E2E_SHOTS}/c4-export-${name}.png`, png)
  }
  // The far tower's right edge (40 m, out of focus) and the near box's left edge (8 m, in focus),
  // above the horizon: the horizon is out of focus, and in the studio light it is the strongest edge there.
  const tower = [0.62, 0.15, 0.7, 0.5]
  const box = [0.38, 0.38, 0.44, 0.5]
  const whole = [await sharpness(page, sClay, tower), await sharpness(page, bClay, tower)]
  const centre = [await sharpness(page, sClay, box), await sharpness(page, bClay, box)]
  assert.ok(whole[1] < whole[0] * 0.6, `out of focus is softer: ${whole.map((v) => v.toFixed(3))}`)
  // The blurred background spreads a pixel over the in-focus edge: against the studio's grey that
  // is a good share of what the region has, so in focus is told by keeping far more than out of focus.
  assert.ok(centre[1] / centre[0] > (whole[1] / whole[0]) * 4, `in focus stays sharp: ${centre.map((v) => v.toFixed(3))}, out of focus ${whole.map((v) => v.toFixed(3))}`)
  const lineDiff = await pixelDiff(page, sharp[0].images[1].png, blurred[0].images[1].png)
  assert.ok(lineDiff < 0.002, `line art is not blurred: ${lineDiff}`)
  console.log(`export 4 images ${ms} ms; sharpness out of focus ${whole.map((v) => v.toFixed(3))} centre ${centre.map((v) => v.toFixed(3))}`)
  assert.deepEqual(second.errors, [])
  await second.context.close()
})

await check('guides stay in the editor: an export with guides on matches one without', async () => {
  const one = exportScene(false)
  const a = await open(one.server, { query: '?export=1' })
  await a.page.getByRole('treeitem', { name: /机位 A/ }).click()
  await a.page.keyboard.press('Digit0')
  await a.page.getByRole('button', { name: '构图辅助线' }).click()
  for (const name of ['三分线', '黄金分割', '对角线', '中心十字']) await a.page.getByRole('menu').getByLabel(name).check()
  const withGuides = await runExport(a.page, one.server)
  await a.context.close()
  const two = exportScene(false)
  const b = await open(two.server, { query: '?export=1' })
  const without = await runExport(b.page, two.server)
  const diff = await pixelDiff(b.page, withGuides[0].images[0].png, without[0].images[0].png)
  assert.ok(diff < 0.001, `the guides are not in the export: ${diff}`)
  await b.context.close()
})

await check('景深预览 is a switch: the camera view blurs live, keeps blurring through scene changes, and off leaves the same AO picture', async () => {
  const { server, a } = exportScene(true)
  const { context, page, errors } = await open(server)
  await page.getByRole('treeitem', { name: /机位 A/ }).click()
  await page.keyboard.press('Digit0')
  const frame = page.locator('.cc-scene-camframe')
  await frame.waitFor()
  await page.mouse.move(5, 5)
  await sleep(400)
  const box = await frame.boundingBox()
  // The picture without the switch and guides button at its top right.
  const clip = { x: box.x, y: box.y + 40, width: Math.round(box.width * 0.75), height: Math.round(box.height - 40) }
  const picture = () => page.screenshot({ clip })
  // The far tower (out of focus) as a share of the clip.
  const tower = [(0.62 * box.width) / clip.width, (0.15 * box.height - 40) / clip.height, (0.7 * box.width) / clip.width, (0.5 * box.height - 40) / clip.height]
  const before = await picture()
  const sharp = await sharpness(page, before, tower)
  const toggle = page.getByRole('button', { name: '景深预览' })
  assert.equal(await toggle.getAttribute('aria-pressed'), 'false')
  await toggle.click()
  await page.mouse.move(5, 5)
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true')
  let blurred = 0
  await waitFor(async () => (blurred = await sharpness(page, await picture(), tower)) < sharp * 0.6, 'the camera view blurs', 30_000)
  await shot(page, 'c4-dof-preview')
  // A change from elsewhere: the switch stays on and the blur follows the new aperture.
  server.external([{ op: 'update_objects', updates: [{ object_id: a, camera: { f_stop: 8 } }] }])
  await page.evaluate(() => window.__invalidate())
  await frame.filter({ hasText: 'f/8' }).waitFor()
  let stopped = 0
  await waitFor(async () => (stopped = await sharpness(page, await picture(), tower)) > blurred * 1.5, 'f/8 blurs less', 30_000)
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true', 'a scene change keeps the switch on')
  await toggle.click()
  await page.mouse.move(5, 5)
  assert.equal(await toggle.getAttribute('aria-pressed'), 'false')
  let diff = 1
  await waitFor(async () => (diff = await pixelDiff(page, before, await picture())) < 0.002, 'off is the picture before the switch', 30_000)
  console.log(`camera view sharpness: off ${sharp.toFixed(3)}, f/1.4 ${blurred.toFixed(3)}, f/8 ${stopped.toFixed(3)}; off again differs ${diff}`)
  assert.deepEqual(errors, [])
  await context.close()
})

// --- AC-7 grouping -------------------------------------------------------------

/** Objects placed earlier, at revision 1 like the ground. */
function seed(server, objects) {
  for (const o of objects) {
    server.scene.objects.push({ parent_id: null, visible: true, locked: false, transform: identity(), ...o })
    server.unitRevs[placement(o.id)] = '1'
    server.unitRevs[content(o.id)] = '1'
  }
  server.history[0] = server.record(['*'], [], null)
}

const gid = (name) => `sobj_${name.padEnd(21, '0')}`
// A group turned by Euler(0, 0.8, 0) and scaled 2, a child tilted and stretched.
const turned = { position: [2, 0, -3], rotation: [0, 0.3894183423086505, 0, 0.9210609940028851], scale: [2, 2, 2] }
const tilted = { position: [1, 0.5, 2], rotation: [0.06407134770607115, 0.09115754934299071, 0.15343930202422257, 0.9818561728660807], scale: [1, 1.5, 1] }

function groupingScene(server) {
  seed(server, [
    { id: gid('p'), kind: 'group', name: '支架', order: 1, transform: turned },
    { id: gid('a'), kind: 'primitive', name: '箱 A', parent_id: gid('p'), order: 0, transform: tilted, primitive: { builtin: 'box@1', params: { width: 1, height: 1, depth: 1 } } },
    { id: gid('q'), kind: 'group', name: '台', order: 2, transform: { ...identity(), position: [-3, 0, 0] } },
    { id: gid('b'), kind: 'primitive', name: '箱 B', parent_id: gid('q'), order: 0, transform: { ...identity(), position: [0, 0, 2] }, primitive: { builtin: 'box@1', params: { width: 1, height: 1, depth: 1 } } },
    { id: gid('c'), kind: 'primitive', name: '箱 C', order: 3, transform: { ...identity(), position: [4, 0, 4] }, primitive: { builtin: 'box@1', params: { width: 1, height: 1, depth: 1 } } },
  ])
}

const worlds = (server) => {
  const world = worldOf(server.scene.objects)
  return new Map(server.scene.objects.map((o) => [o.id, world(o.id).elements]))
}
function sameWorlds(before, after, ids) {
  for (const id of ids) {
    const a = before.get(id)
    const b = after.get(id)
    assert.ok(a && b && a.every((v, i) => Math.abs(v - b[i]) < 1e-6), `${id} moved: ${a} → ${b}`)
  }
}
const treeOf = (server) => Object.fromEntries(server.scene.objects.map((o) => [o.id, `${o.parent_id ?? '-'}#${o.order}`]))
/** Parents are groups and siblings never share an order, as the real server checks. */
function validTree(server) {
  const kinds = new Map(server.scene.objects.map((o) => [o.id, o.kind]))
  const taken = new Set()
  for (const o of server.scene.objects) {
    if (o.parent_id) assert.equal(kinds.get(o.parent_id), 'group', `${o.name} under a ${kinds.get(o.parent_id)}`)
    const key = `${o.parent_id}#${o.order}`
    assert.ok(!taken.has(key), `order clash ${key}`)
    taken.add(key)
  }
}
const modKey = process.platform === 'darwin' ? 'Meta' : 'Control'
async function pick(page, names) {
  for (const [i, name] of names.entries()) await page.getByRole('treeitem', { name: new RegExp(name) }).click({ modifiers: i ? [modKey] : [] })
}

await check('AC-7: Ctrl+G groups objects of three parents in place, one revision; Cmd+Z puts them back; Ctrl+Alt+G ungroups in place', async () => {
  const server = new SceneServer()
  groupingScene(server)
  const { context, page, errors } = await open(server)
  const start = worlds(server)
  const startTree = treeOf(server)
  const startTransforms = new Map(server.scene.objects.map((o) => [o.id, o.transform]))
  const moved = [gid('a'), gid('b'), gid('c')]

  await pick(page, ['箱 A', '箱 B', '箱 C'])
  await page.keyboard.press(`${modKey}+KeyG`)
  await waitFor(() => server.commands.length === 1, 'group')
  await saved(page)
  const op = server.commands[0].payload.operations
  assert.equal(op.length, 1)
  assert.equal(op[0].op, 'reparent_objects')
  assert.equal(server.revision, 2, 'one revision')
  const g = op[0].create_groups[0].id
  assert.deepEqual(moved.map((id) => server.object(id).parent_id), [g, g, g])
  assert.equal(server.object(g).parent_id, null, 'parents differ: the group goes to the root')
  validTree(server)
  sameWorlds(start, worlds(server), moved)
  await page.getByRole('treeitem', { name: /分组 1/ }).waitFor()

  await page.keyboard.press(`${modKey}+KeyZ`)
  await waitFor(() => server.commands.length === 2, 'undo')
  await saved(page)
  assert.equal(server.commands[1].payload.operations[0].op, 'reparent_objects')
  assert.deepEqual(treeOf(server), startTree, 'back under their old parents, in their old order')
  for (const id of moved) {
    const [t, u] = [server.object(id).transform, startTransforms.get(id)]
    assert.ok([...t.position, ...t.scale].every((v, i) => Math.abs(v - [...u.position, ...u.scale][i]) < 1e-6), `${id} transform restored`)
  }

  // Redo, then ungroup with Ctrl+Alt+G.
  await page.keyboard.press(`${modKey}+Shift+KeyZ`)
  await waitFor(() => server.commands.length === 3, 'redo')
  await saved(page)
  await page.getByRole('treeitem', { name: /分组 1/ }).click()
  await page.keyboard.press(`${modKey}+Alt+KeyG`)
  await waitFor(() => server.commands.length === 4, 'ungroup')
  await saved(page)
  assert.equal(server.object(g), undefined, 'the group is gone')
  assert.deepEqual(moved.map((id) => server.object(id).parent_id), [null, null, null])
  validTree(server)
  sameWorlds(start, worlds(server), moved)
  assert.deepEqual(errors, [])
  await context.close()
})

await check('AC-7: Ctrl+P onto a primitive says why and changes nothing; dragging into a turned, scaled group keeps the object in place', async () => {
  const server = new SceneServer()
  groupingScene(server)
  const { context, page, errors } = await open(server)
  await pick(page, ['台', '箱 C'])
  await page.keyboard.press(`${modKey}+KeyP`)
  await page.locator('.cc-scene-hint').filter({ hasText: '只能挂到分组或空物体下' }).waitFor()
  await sleep(300)
  assert.equal(server.commands.length, 0, 'the scene is unchanged')

  const start = worlds(server)
  const row = page.getByRole('treeitem', { name: /箱 C/ })
  // Dragging a selected row takes the whole selection; this one goes alone.
  await row.click()
  const target = page.getByRole('treeitem', { name: /支架/ })
  const box = await target.boundingBox()
  await row.dragTo(target, { targetPosition: { x: 60, y: box.height / 2 } })
  await waitFor(() => server.commands.length === 1, 'drop')
  await saved(page)
  assert.equal(server.object(gid('c')).parent_id, gid('p'))
  validTree(server)
  sameWorlds(start, worlds(server), [gid('c')])
  // The list shows it inside 支架, indented under it.
  let names = []
  await waitFor(async () => {
    names = await page.getByRole('treeitem').allTextContents()
    return names.findIndex((n) => n.includes('箱 C')) === names.findIndex((n) => n.includes('箱 A')) + 1
  }, 'the list shows the new hierarchy').catch(() => assert.fail(`list order ${names}`))
  const pad = async (name) => parseFloat(await page.getByRole('treeitem', { name: new RegExp(name) }).evaluate((e) => e.style.paddingLeft))
  assert.ok((await pad('箱 C')) > (await pad('支架')))
  assert.deepEqual(errors, [])
  await context.close()
})

await check('AC-7: grouping while the assistant moves one of the objects asks first, and 重新应用 keeps it where the assistant put it', async () => {
  const server = new SceneServer()
  groupingScene(server)
  const { context, page, errors } = await open(server)
  await pick(page, ['箱 B', '箱 C'])
  // The assistant moves C; the editor has not heard yet.
  server.external([{ op: 'update_objects', updates: [{ object_id: gid('c'), transform: { ...identity(), position: [6, 1, -2] } }] }], { actor: 'agent' })
  const moved = worlds(server)
  await page.keyboard.press(`${modKey}+KeyG`)
  await page.getByRole('alert').filter({ hasText: '重新应用' }).waitFor()
  assert.equal(server.scene.objects.some((o) => o.kind === 'group' && o.name.startsWith('分组')), false, 'the grouping did not land')
  assert.deepEqual(server.object(gid('c')).transform.position, [6, 1, -2], 'nothing jumped or went missing')
  await page.getByRole('button', { name: '重新应用我的修改' }).click()
  await waitFor(() => server.scene.objects.some((o) => o.name === '分组 1'), 'grouped on the latest')
  await saved(page)
  validTree(server)
  sameWorlds(moved, worlds(server), [gid('b'), gid('c')])
  assert.deepEqual(errors, [])
  await context.close()
})

// --- AC-1 display modes --------------------------------------------------------

/** The share of pixels within a small distance of one colour. */
async function colorShare(page, png, [r, g, b]) {
  return page.evaluate(async ([src, r, g, b]) => {
    const img = await new Promise((resolve) => { const i = new Image(); i.onload = () => resolve(i); i.src = src })
    const c = document.createElement('canvas')
    c.width = img.width
    c.height = img.height
    const x = c.getContext('2d')
    x.drawImage(img, 0, 0)
    const p = x.getImageData(0, 0, c.width, c.height).data
    let n = 0
    for (let i = 0; i < p.length; i += 4) if (Math.abs(p[i] - r) + Math.abs(p[i + 1] - g) + Math.abs(p[i + 2] - b) < 12) n++
    return n / (p.length / 4)
  }, [`data:image/png;base64,${png.toString('base64')}`, r, g, b])
}
const wireGrey = [0x3d, 0x3f, 0x43]
const pressed = (page, name) => page.getByRole('group', { name: '显示模式' }).getByRole('button', { name, exact: true }).getAttribute('aria-pressed')

await check('AC-1: Z switches the shading, Shift+Z goes to wireframe and back; it is kept here, never an edit', async () => {
  const server = new SceneServer()
  const { context, page, errors } = await open(server)
  await addBox(page, server)
  const { box } = await viewportCenter(page)
  assert.equal(await pressed(page, '白模'), 'true', 'a clay scene opens solid')
  await page.mouse.move(box.x + 300, box.y + 200)
  await page.keyboard.press('KeyZ')
  await page.getByRole('menuitem', { name: '线框', exact: true }).click()
  await waitFor(async () => (await colorShare(page, await page.screenshot({ clip: box }), wireGrey)) > 0.5, 'a wireframe view')
  assert.equal(await pressed(page, '线框'), 'true')
  await page.keyboard.press('Shift+KeyZ')
  await waitFor(async () => (await pressed(page, '白模')) === 'true', 'Shift+Z goes back')
  assert.ok((await colorShare(page, await page.screenshot({ clip: box }), wireGrey)) < 0.05, 'solid again')
  await page.getByRole('group', { name: '显示模式' }).getByRole('button', { name: '最终渲染' }).click()
  await page.keyboard.press('Shift+KeyZ')
  await page.keyboard.press('Shift+KeyZ')
  assert.equal(await pressed(page, '最终渲染'), 'true', 'Shift+Z comes back to the mode before wireframe')

  // Cmd+Z undoes the add, not the shading.
  await page.keyboard.press(`${modKey}+KeyZ`)
  await waitFor(() => server.commands.length === 2, 'undo the add')
  await saved(page)
  assert.equal(await pressed(page, '最终渲染'), 'true', 'undo leaves the shading alone')
  assert.ok(server.commands.every((c) => c.payload.operations.every((op) => op.op !== 'set_render')), 'never written to the scene')
  assert.equal(server.scene.render.mode, 'clay')

  await page.reload()
  await page.locator('.cc-scene-editor canvas').waitFor({ timeout: 20_000 })
  assert.equal(await pressed(page, '最终渲染'), 'true', 'kept in this browser')
  assert.deepEqual(errors, [])
  await context.close()

  // Another browser has no choice yet: the scene's suggestion decides.
  const lit = new SceneServer()
  lit.scene.render.mode = 'lit'
  const other = await open(lit)
  assert.equal(await pressed(other.page, '最终渲染'), 'true', 'a lit scene opens rendered')
  await other.context.close()
})

/** A screenshot once two in a row agree: the view has stopped changing. */
async function settledShot(page, clip) {
  let png = await page.screenshot({ clip })
  for (let i = 0; i < 30; i++) {
    await sleep(250)
    const next = await page.screenshot({ clip })
    const still = (await pixelDiff(page, png, next)) < 0.0005
    png = next
    if (still) return png
  }
  return png
}

await check('AC-1: lights light the rendered view; material preview ignores lights and the sun', async () => {
  const server = new SceneServer()
  groupingScene(server)
  const lamp = gid('lamp')
  seed(server, [{ id: lamp, kind: 'light', name: '灯', order: 9, transform: { ...identity(), position: [-1, 2.5, 1] }, light: { type: 'point', color: '#ffb070', intensity: 60, cast_shadow: true, distance: 0, decay: 2 } }])
  const { context, page, errors } = await open(server)
  const { box } = await viewportCenter(page)
  const shading = (name) => page.getByRole('group', { name: '显示模式' }).getByRole('button', { name }).click()
  const change = async (ops) => {
    server.external(ops)
    await page.evaluate(() => window.__invalidate())
    await sleep(600)
  }
  const dim = [{ op: 'update_objects', updates: [{ object_id: lamp, light: { intensity: 0 } }] }]
  const bright = [{ op: 'update_objects', updates: [{ object_id: lamp, light: { intensity: 60 } }] }]
  const sunset = (deg) => [{ op: 'set_environment', environment: { ...server.scene.environment, sky: { ...server.scene.environment.sky, sun_azimuth_deg: deg } } }]

  await shading('最终渲染')
  const lit = await settledShot(page, box)
  await change(dim)
  const dark = await settledShot(page, box)
  const byLight = await pixelDiff(page, lit, dark)
  assert.ok(byLight > 0.01, `the lamp lights the rendered view (${(byLight * 100).toFixed(2)}% differ)`)
  await change(bright)

  await shading('材质预览')
  const before = await settledShot(page, box)
  await change(dim)
  await change(sunset(300))
  const after = await settledShot(page, box)
  const preview = await pixelDiff(page, before, after)
  assert.ok(preview < 0.002, `material preview does not change (${(preview * 100).toFixed(3)}% differ)`)

  await shading('白模')
  const clay = await settledShot(page, box)
  await change(bright)
  await change([{ op: 'update_objects', updates: [{ object_id: gid('c'), material_slots: { main: { preset: 'stone_brick@1', params: {} } } }] }])
  const clayAfter = await settledShot(page, box)
  const byClay = await pixelDiff(page, clay, clayAfter)
  assert.ok(byClay < 0.002, `clay ignores lights and materials (${(byClay * 100).toFixed(3)}% differ)`)
  assert.deepEqual(errors, [])
  await context.close()
})

// --- AC-2 materials ------------------------------------------------------------

const boxOf = (name, order, transform, params, slot) => ({
  id: gid(name), kind: 'primitive', name, order, transform: { ...identity(), ...transform },
  primitive: { builtin: 'box@1', params }, material_slots: slot ? { main: slot } : {},
})
const shading = (page, name) => page.getByRole('group', { name: '显示模式' }).getByRole('button', { name }).click()

/** Blobs of pixels brighter than a level in all channels, 4-connected, at least min pixels. */
async function brightBlobs(page, png, level, min) {
  return page.evaluate(async ([src, level, min]) => {
    const img = await new Promise((resolve) => { const i = new Image(); i.onload = () => resolve(i); i.src = src })
    const c = document.createElement('canvas')
    c.width = img.width
    c.height = img.height
    const x = c.getContext('2d')
    x.drawImage(img, 0, 0)
    const p = x.getImageData(0, 0, c.width, c.height).data
    const w = c.width
    const h = c.height
    const seen = new Uint8Array(w * h)
    const bright = (i) => p[i * 4] >= level && p[i * 4 + 1] >= level && p[i * 4 + 2] >= level
    let blobs = 0
    for (let i = 0; i < w * h; i++) {
      if (seen[i] || !bright(i)) continue
      let size = 0
      const stack = [i]
      seen[i] = 1
      while (stack.length) {
        const j = stack.pop()
        size++
        const jx = j % w
        for (const k of [j - 1, j + 1, j - w, j + w]) {
          if (k < 0 || k >= w * h || seen[k] || (Math.abs((k % w) - jx) > 1) || !bright(k)) continue
          seen[k] = 1
          stack.push(k)
        }
      }
      if (size >= min) blobs++
    }
    return blobs
  }, [`data:image/png;base64,${png.toString('base64')}`, level, min])
}

await check('AC-2: every preset compiles and draws in both material looks', async () => {
  const server = new SceneServer()
  const ids = JSON.parse(readFileSync(new URL('../src/creative-scene/materials.gen.json', import.meta.url), 'utf8')).materials.map((m) => m.id)
  seed(server, ids.map((id, i) => boxOf(`m${String.fromCharCode(97 + i)}`, 10 + i, { position: [(i % 5) * 1.6 - 3.2, 0, Math.floor(i / 5) * 1.6 - 1.6] }, { width: 1.2, height: 1.2, depth: 1.2 }, { preset: id, params: {} })))
  // Looking down 35.5° from 5 m up and 7 m back: all fifteen in the frame.
  seed(server, [{ id: gid('cam'), kind: 'camera', name: '样张', order: 40, transform: { position: [0, 5, 7], rotation: [-0.30508, 0, 0, 0.95233], scale: [1, 1, 1] }, camera: {} }])
  const { context, page, errors } = await open(server)
  await page.getByRole('treeitem', { name: /样张/ }).click()
  await page.keyboard.press('Digit0')
  await page.locator('.cc-scene-camframe').waitFor()
  await page.mouse.move(5, 5)
  const box = await page.locator('.cc-scene-camframe').boundingBox()
  const solid = await settledShot(page, box)
  for (const name of ['材质预览', '最终渲染']) {
    await shading(page, name)
    const png = await settledShot(page, box)
    assert.ok((await pixelDiff(page, solid, png)) > 0.05, `${name} draws the materials`)
    if (process.env.SCENE_E2E_SHOTS) (await import('node:fs')).writeFileSync(`${process.env.SCENE_E2E_SHOTS}/c5-materials-${name}.png`, png)
  }
  assert.deepEqual(errors, [], 'no shader failed to compile')
  await context.close()
})

await check('AC-2: a brick wall scaled 2× along X looks like one built twice as wide: no stretching', async () => {
  const look = async (params, scale) => {
    const server = new SceneServer()
    seed(server, [boxOf('wall', 5, { position: [0, 0, 0], scale }, params, { preset: 'stone_brick@1', params: {} })])
    const { context, page, errors } = await open(server)
    await page.keyboard.press('Digit1')
    await shading(page, '材质预览')
    const { box } = await viewportCenter(page)
    const png = await settledShot(page, box)
    assert.deepEqual(errors, [])
    return { png, page, context }
  }
  const wide = await look({ width: 4, height: 1.5, depth: 0.3 }, [1, 1, 1])
  const scaled = await look({ width: 2, height: 1.5, depth: 0.3 }, [2, 1, 1])
  const diff = await pixelDiff(wide.page, wide.png, scaled.png)
  assert.ok(diff < 0.003, `the same bricks (${(diff * 100).toFixed(3)}% of pixels differ)`)
  await wide.context.close()
  await scaled.context.close()
})

// --- C5c1 textures --------------------------------------------------------------

/** An RGBA PNG of w × h, each pixel f(x, y) → [r, g, b, a]. */
function pngOf(w, h, f) {
  const row = w * 4 + 1
  const raw = Buffer.alloc(row * h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set(f(x, y), y * row + 1 + x * 4)
  const chunk = (type, data) => {
    const head = Buffer.alloc(4)
    head.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(body))
    return Buffer.concat([head, body, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr.set([8, 6, 0, 0, 0], 8)
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}
const textures = {
  // Red and blue squares, 8 a side.
  ccr_checker: pngOf(64, 64, (x, y) => ((x >> 3) + (y >> 3)) % 2 ? [220, 40, 40, 255] : [40, 60, 220, 255]),
  // Ridges across x: a tangent-space normal leaning left and right, 4 a tile.
  ccr_ridges: pngOf(64, 64, (x) => {
    const nx = 0.8 * Math.sin((x / 64) * 8 * Math.PI)
    return [Math.round(((nx + 1) / 2) * 255), 128, Math.round(((Math.sqrt(1 - nx * nx) + 1) / 2) * 255), 255]
  }),
  // Grey stripes, dark and light, for roughness, metalness and AO alike.
  ccr_stripes: pngOf(64, 64, (x) => ((x >> 3) % 2 ? [40, 40, 40, 255] : [255, 255, 255, 255])),
  // A leaf card's alpha, a black card with 16 holes: the columns mirror about the middle, as box projection
  // mirrors a thin box's underside (Cycles), so the two faces' holes line up.
  ccr_holes: pngOf(64, 64, (x, y) => [0, 0, 0, [1, 2, 5, 6].includes(x >> 3) && [1, 2, 5, 6].includes(y >> 3) ? 0 : 255]),
  // A veil: transparent on the left half, opaque on the right.
  ccr_veil: pngOf(64, 64, (x) => [255, 255, 255, x < 32 ? 40 : 255]),
}
const stock = (server) => {
  for (const [rev, bytes] of Object.entries(textures)) server.images.set(rev, bytes)
}
const principledSlot = (params, rest = {}) => ({ preset: 'principled@1', params, ...rest })
const map = (rev) => ({ content_revision_id: rev })
const change = async (page, server, ops) => {
  server.external(ops)
  await page.evaluate(() => window.__invalidate())
  await sleep(600)
}
const setSlot = (id, slot) => [{ op: 'update_objects', updates: [{ object_id: id, material_slots: { main: slot } }] }]

await check('C5c1: the six maps draw in material preview and final render', async () => {
  const server = new SceneServer()
  stock(server)
  const ball = gid('ball')
  seed(server, [{ id: ball, kind: 'primitive', name: '球', order: 5, transform: { ...identity(), position: [0, 1, 0] }, primitive: { builtin: 'sphere@1', params: { radius: 1 } }, material_slots: { main: principledSlot({}) } }])
  const { context, page, errors } = await open(server)
  await page.getByRole('treeitem', { name: /球/ }).click()
  await page.keyboard.press('Period')
  await page.keyboard.press('Escape')
  const { box } = await viewportCenter(page)
  // Each map against the same slot without it; metalness is the parameter times the map, so it starts at 1.
  const cases = [
    ['base_color', {}, { base_color: map('ccr_checker') }],
    ['normal', {}, { normal: map('ccr_ridges') }],
    // On metal, where roughness shows most: mirror-smooth stripes against rough ones.
    ['roughness', { metalness: 1, roughness: 1 }, { roughness: map('ccr_stripes') }],
    ['metalness', { metalness: 1, roughness: 0.3 }, { metalness: map('ccr_stripes') }],
    ['ao', {}, { ao: map('ccr_stripes') }],
    // scene-glb-import: the emission map times a white glow, red and blue squares against a white one.
    ['emissive', { emissive: '#ffffff', emissive_intensity: 1 }, { emissive: map('ccr_checker') }],
  ]
  for (const look of ['材质预览', '最终渲染']) {
    await shading(page, look)
    for (const [name, params, maps] of cases) {
      await change(page, server, setSlot(ball, principledSlot(params)))
      const without = await settledShot(page, box)
      await change(page, server, setSlot(ball, principledSlot(params, { maps, mapping: { kind: 'triplanar', size_m: 0.5, rotation_deg: 0, normal_strength: 1 } })))
      const withMap = await settledShot(page, box)
      const diff = await pixelDiff(page, without, withMap, 24)
      assert.ok(diff > 0.01, `${look}: ${name} changes the ball (${(diff * 100).toFixed(2)}% of pixels)`)
      if (process.env.SCENE_E2E_SHOTS) await writeFile(`${process.env.SCENE_E2E_SHOTS}/c5c1-${look}-${name}.png`, withMap)
    }
  }
  assert.deepEqual(errors, [], 'no shader failed to compile')
  await context.close()
})

await check('C5c1: box projection keeps a texture its size when the object is scaled', async () => {
  const look = async (params, scale) => {
    const server = new SceneServer()
    stock(server)
    seed(server, [boxOf('wall', 5, { position: [0, 0, 0], scale }, params, principledSlot({}, { maps: { base_color: map('ccr_checker') }, mapping: { kind: 'triplanar', size_m: 0.5, rotation_deg: 0, normal_strength: 1 } }))])
    const { context, page, errors } = await open(server)
    await page.keyboard.press('Digit1')
    await shading(page, '材质预览')
    const { box } = await viewportCenter(page)
    const png = await settledShot(page, box)
    assert.deepEqual(errors, [])
    return { png, page, context }
  }
  const wide = await look({ width: 4, height: 1.5, depth: 0.3 }, [1, 1, 1])
  const scaled = await look({ width: 2, height: 1.5, depth: 0.3 }, [2, 1, 1])
  const diff = await pixelDiff(wide.page, wide.png, scaled.png)
  assert.ok(diff < 0.003, `the same squares (${(diff * 100).toFixed(3)}% of pixels differ)`)
  await wide.context.close()
  await scaled.context.close()
})

/** The share of pixels in the middle of a picture brighter than level in every channel. */
async function brightShare(page, png, level, inset = 0.3) {
  return page.evaluate(async ([src, level, inset]) => {
    const bitmap = await createImageBitmap(await (await fetch(src)).blob())
    const c = new OffscreenCanvas(bitmap.width, bitmap.height)
    const g = c.getContext('2d')
    g.drawImage(bitmap, 0, 0)
    const [x0, y0] = [Math.round(c.width * inset), Math.round(c.height * inset)]
    const p = g.getImageData(x0, y0, c.width - 2 * x0, c.height - 2 * y0).data
    let n = 0
    for (let i = 0; i < p.length; i += 4) if (p[i] >= level && p[i + 1] >= level && p[i + 2] >= level) n++
    return n / (p.length / 4)
  }, [`data:image/png;base64,${png.toString('base64')}`, level, inset])
}

await check('C5c1: a leaf card cut by clip shows the ground through its holes, its shadow cut alike; blend fades with the texture', async () => {
  const server = new SceneServer()
  stock(server)
  // The sun nearly overhead (its shadow 5 cm off the card); a black card 0.3 m above white ground, a camera 10 m above looking down at it.
  server.scene.environment.sky = { kind: 'procedural', sun_elevation_deg: 80, sun_azimuth_deg: 0, turbidity: 3 }
  const card = gid('card')
  const cut = principledSlot({ color: '#000000' }, { maps: { base_color: map('ccr_holes') }, mapping: { kind: 'triplanar', size_m: 2, rotation_deg: 0, normal_strength: 1 }, alpha_mode: 'clip' })
  seed(server, [
    boxOf('card', 5, { position: [0, 0.3, 0] }, { width: 2, height: 0.002, depth: 2 }, cut),
    { id: gid('ground2'), kind: 'primitive', name: '白地', order: 6, transform: identity(), primitive: { builtin: 'box@1', params: { width: 12, height: 0.01, depth: 12 } }, material_slots: { main: principledSlot({ color: '#ffffff', roughness: 1 }) } },
    // Document space, Y up: a quarter turn about X looks down.
    { id: gid('top'), kind: 'camera', name: '俯视', order: 7, transform: { position: [0, 10, 0], rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2], scale: [1, 1, 1] }, camera: { focal_mm: 135 } },
  ])
  const { context, page, errors } = await open(server)
  await page.getByRole('treeitem', { name: /俯视/ }).click()
  await page.keyboard.press('Digit0')
  await page.locator('.cc-scene-camframe').waitFor()
  await page.mouse.move(5, 5)
  const frame = await page.locator('.cc-scene-camframe').boundingBox()
  await shading(page, '最终渲染')
  const holed = await settledShot(page, frame)
  // Through the holes, sunlit ground, as bright as the ground beside the card: the shadow has the holes too. Opaque, the card is dark all over.
  await change(page, server, setSlot(card, { ...cut, alpha_mode: 'opaque' }))
  const solid = await settledShot(page, frame)
  if (process.env.SCENE_E2E_SHOTS) for (const [name, png] of [['holed', holed], ['solid', solid]]) await writeFile(`${process.env.SCENE_E2E_SHOTS}/c5c1-card-${name}.png`, png)
  // Only sunlit white ground is this bright; the middle of the picture holds 4 of the 16 holes, in part.
  const [lit, dark] = [await brightShare(page, holed, 200), await brightShare(page, solid, 200)]
  assert.ok(lit > 0.05 && dark < 0.02, `sunlit ground through the holes: ${(lit * 100).toFixed(1)}% bright cut, ${(dark * 100).toFixed(1)}% opaque`)
  // blend: the veil's left half lets the ground through, its right half does not.
  const veil = principledSlot({ color: '#000000' }, { maps: { base_color: map('ccr_veil') }, mapping: { kind: 'triplanar', size_m: 2, rotation_deg: 0, normal_strength: 1 }, alpha_mode: 'blend' })
  await change(page, server, setSlot(card, veil))
  const veiled = await settledShot(page, frame)
  await change(page, server, setSlot(card, { ...veil, maps: { base_color: map('ccr_checker') } }))
  const even = await settledShot(page, frame)
  const diff = await pixelDiff(page, veiled, even, 24)
  assert.ok(diff > 0.05, `blend follows the texture's alpha (${(diff * 100).toFixed(1)}% of pixels differ)`)
  if (process.env.SCENE_E2E_SHOTS) await writeFile(`${process.env.SCENE_E2E_SHOTS}/c5c1-card-veiled.png`, veiled)
  assert.deepEqual(errors, [])
  await context.close()
})

await check('C5c1: clay and line art take no notice of textures: the same pixels as without them', async () => {
  const shots = async (textured) => {
    const { server } = exportScene(false)
    stock(server)
    const slot = textured ? principledSlot({}, { maps: { base_color: map('ccr_holes'), normal: map('ccr_ridges') }, mapping: { kind: 'triplanar', size_m: 0.5, rotation_deg: 0, normal_strength: 1 }, alpha_mode: 'clip' }) : principledSlot({})
    server.external(setSlot(objectID('near'), slot))
    const { context, page, errors } = await open(server, { query: '?export=1' })
    const out = await runExport(page, server)
    assert.deepEqual(errors, [])
    return { out, page, context }
  }
  const plain = await shots(false)
  const textured = await shots(true)
  for (const [i, s] of plain.out.entries()) {
    for (const [j, img] of s.images.entries()) {
      const apart = await imageApart(plain.page, img.png, textured.out[i].images[j].png)
      assert.equal(apart.max, 0, `${s.camera} ${img.pass}: identical (largest difference ${apart.max})`)
    }
  }
  await plain.context.close()
  await textured.context.close()
})

await check('C5c1: render_view and the lit export wait for the five maps; an image that does not load fails the picture, saying which', async () => {
  const server = new SceneServer()
  stock(server)
  server.imageDelayMs = 8000
  const ball = gid('ball')
  const cam = gid('cam')
  seed(server, [
    { id: ball, kind: 'primitive', name: '球', order: 5, transform: { ...identity(), position: [0, 1, 0] }, primitive: { builtin: 'sphere@1', params: { radius: 1 } }, material_slots: { main: principledSlot({}) } },
    cameraObject(cam, '机位', 6, { focal_mm: 50 }, [0, 1, 5]),
  ])
  const { context, page, errors } = await open(server, { query: '?host=1' })
  await waitFor(() => server.claims.length > 0, 'the page claims', 10_000)
  let n = 0
  // One job of each kind, as the assistant asks: the picture's bytes, or the failure.
  const run = async (kind) => {
    const id = `csj_maps${n++}`
    const request = kind === 'render_view' ? { camera_object_id: cam, mode: 'lit' } : { camera_object_ids: [cam], passes: ['lit'], canvas_id: 'ccv_qa', scene_node_id: 'cwnode_qa' }
    server.claimable = [{ id, document_id: DOC, kind, request, attempt: 0, claim_token: `tok_${id}`, lease_until: '2100-01-01T00:00:00Z', deadline: '2100-01-01T00:00:00Z' }]
    await page.evaluate(() => window.__invalidate())
    await waitFor(() => server.completes.some((c) => c.id === id), `${kind} done`, 180_000)
    const done = server.completes.find((c) => c.id === id).payload
    if (done.outcome === 'failed') return { error: done.error }
    assert.equal(done.outcome, 'succeeded')
    return { bytes: server.uploadBytes.get(kind === 'render_view' ? done.render.image_upload_id : done.export.shots[0].images[0].upload_id) }
  }
  const cases = [
    ['base_color', {}, { base_color: map('ccr_checker') }],
    ['normal', {}, { normal: map('ccr_ridges') }],
    ['roughness', { metalness: 1, roughness: 1 }, { roughness: map('ccr_stripes') }],
    ['metalness', { metalness: 1, roughness: 0.3 }, { metalness: map('ccr_stripes') }],
    ['ao', {}, { ao: map('ccr_stripes') }],
  ]
  const mapping = { kind: 'triplanar', size_m: 0.5, rotation_deg: 0, normal_strength: 1 }
  for (const kind of ['render_view', 'export_shots']) {
    for (const [name, params, maps] of cases) {
      server.external(setSlot(ball, principledSlot(params)))
      const without = await run(kind)
      server.external(setSlot(ball, principledSlot(params, { maps, mapping })))
      const withMap = await run(kind)
      const diff = await pixelDiff(page, without.bytes, withMap.bytes, 24)
      console.log(`  ${kind} ${name}: ${(diff * 100).toFixed(2)}% of pixels change`)
      assert.ok(diff > 0.01, `${kind}: ${name} changes the ball (${(diff * 100).toFixed(2)}% of pixels)`)
      if (process.env.SCENE_E2E_SHOTS) await writeFile(`${process.env.SCENE_E2E_SHOTS}/c5c1-${kind}-${name}.${kind === 'render_view' ? 'jpg' : 'png'}`, withMap.bytes)
    }
  }
  // An image the server does not have: no picture without it, and the reason names it.
  server.external(setSlot(ball, principledSlot({}, { maps: { base_color: map('ccr_gone') }, mapping })))
  const uploads = server.uploads.size
  for (const kind of ['render_view', 'export_shots']) {
    const { error } = await run(kind)
    assert.equal(error?.code, 'host_error', `${kind} fails`)
    assert.match(error.message, /场景贴图不可用：图片 ccr_gone 加载失败/, `${kind} says which image`)
  }
  assert.equal(server.uploads.size, uploads, 'nothing went up')
  assert.deepEqual(errors.filter((e) => !/404/.test(e)), [])
  await context.close()
})

await check('AC-2: polished metal mirrors the sky with one sun highlight, not two', async () => {
  const server = new SceneServer()
  server.scene.render.exposure_ev = -2
  seed(server, [{
    id: gid('ball'), kind: 'primitive', name: '球', order: 5, transform: { ...identity(), position: [0, 0, 0] },
    primitive: { builtin: 'sphere@1', params: { radius: 2 } }, material_slots: { main: { preset: 'principled@1', params: { metalness: 1, roughness: 0.2 } } },
  }])
  const { context, page, errors } = await open(server)
  await shading(page, '最终渲染')
  await page.getByRole('treeitem', { name: /球/ }).click()
  await page.keyboard.press('Period')
  await page.keyboard.press('Escape')
  const { box } = await viewportCenter(page)
  const png = await settledShot(page, box)
  await shot(page, 'c5-metal')
  const blobs = await brightBlobs(page, png, 250, 4)
  assert.equal(blobs, 1, `sun highlights on the ball: ${blobs}`)
  assert.deepEqual(errors, [])
  await context.close()
})

await check('AC-2: a far brick wall barely changes when the camera moves half a pixel', async () => {
  const server = new SceneServer()
  const cam = gid('cam')
  seed(server, [
    boxOf('wall', 5, { position: [0, 0, -60] }, { width: 60, height: 20, depth: 0.5 }, { preset: 'stone_brick@1', params: {} }),
    { id: cam, kind: 'camera', name: '机位', order: 6, transform: { ...identity(), position: [0, 6, 0] }, camera: {} },
  ])
  const { context, page, errors } = await open(server)
  await shading(page, '最终渲染')
  await page.getByRole('treeitem', { name: /机位/ }).click()
  await page.keyboard.press('Digit0')
  const frame = page.locator('.cc-scene-camframe')
  await frame.waitFor()
  await page.mouse.move(5, 5)
  const fb = await frame.boundingBox()
  const clip = { x: Math.round(fb.x + 10), y: Math.round(fb.y + 40), width: Math.round(fb.width * 0.7), height: Math.round(fb.height * 0.5) }
  const before = await settledShot(page, clip)
  // 35 mm on a 36 mm sensor: the frame is 2 × 60 × 18/35 m wide at the wall.
  const halfPixel = (0.5 * 2 * 60 * (18 / 35)) / fb.width
  server.external([{ op: 'update_objects', updates: [{ object_id: cam, transform: { ...identity(), position: [halfPixel, 6, 0] } }] }])
  await page.evaluate(() => window.__invalidate())
  await sleep(800)
  const after = await settledShot(page, clip)
  const diff = await pixelDiff(page, before, after)
  console.log(`far brick wall, half a pixel over: ${(diff * 100).toFixed(2)}% of pixels differ visibly`)
  assert.ok(diff < 0.02, `the far wall shimmers (${(diff * 100).toFixed(2)}% differ)`)
  assert.deepEqual(errors, [])
  await context.close()
})

await check('AC-2: a see-through box shows what is behind it', async () => {
  const look = async (opacity) => {
    const server = new SceneServer()
    seed(server, [
      boxOf('back', 5, { position: [0, 0, -2] }, { width: 3, height: 3, depth: 0.2 }, { preset: 'principled@1', params: { color: '#c02020' } }),
      boxOf('glass', 6, { position: [0, 0, 0] }, { width: 1.5, height: 1.5, depth: 1.5 }, { preset: 'principled@1', params: { color: '#ffffff', opacity } }),
    ])
    const { context, page, errors } = await open(server)
    await page.keyboard.press('Digit1')
    await shading(page, '材质预览')
    const { x, y } = await viewportCenter(page)
    await shot(page, `c5-see-through-${opacity}`)
    // Inside the front box, seen straight on.
    const png = await settledShot(page, { x: x - 20, y: y - 55, width: 40, height: 30 })
    assert.deepEqual(errors, [])
    await context.close()
    return png
  }
  const opaque = await look(1)
  const clear = await look(0.25)
  const page = (await open(new SceneServer())).page
  const diff = await pixelDiff(page, opaque, clear)
  assert.ok(diff > 0.5, `the red wall shows through (${(diff * 100).toFixed(1)}% differ)`)
  await page.context().close()
})

// --- AC-2 / AC-3 material editing ----------------------------------------------

/** Two pillars of the template model (slots stone and trim) and a box. */
function materialScene(server) {
  const rev = server.seedModel()
  server.seedInstance(gid('pa'), rev, -2, '柱 A')
  server.seedInstance(gid('pb'), rev, 2, '柱 B')
  server.object(gid('pa')).material_slots = { stone: { preset: 'marble@1', params: { scale: 2 } }, trim: { preset: 'paint@1', params: { color: '#203040' } } }
  seed(server, [{ ...boxOf('box', 9, { position: [0, 0, 3] }, { width: 1, height: 1, depth: 1 }, { preset: 'wood@1', params: {} }), name: '箱' }])
}
const objectMenu = async (page, item) => {
  await page.locator('.cc-scene-menubar').getByRole('button', { name: '物件' }).click()
  await page.getByRole('menuitem', { name: item }).click()
}

await check('C5c1 panel: a base colour map from the library is one revision, UV mapping another, two Cmd+Z take them back; canvas and upload pick too; the hints show', async () => {
  const server = new SceneServer()
  stock(server)
  server.library.push(server.imageAsset('ccr_checker', '棋盘格'), server.imageAsset('ccr_stripes', '条纹'))
  server.canvasImages = [['ccr_ridges', '起伏']]
  const cube = gid('方块')
  seed(server, [boxOf('方块', 5, { position: [0, 0.5, 0] }, { width: 1, height: 1, depth: 1 }, principledSlot({}))])
  const { context, page, errors } = await open(server, { query: '?export=1' })
  await page.getByRole('treeitem', { name: /方块/ }).click()
  // The only slot opens by itself.
  assert.equal(await page.getByLabel('槽位 main').locator('.cc-scene-slot-name').getAttribute('aria-expanded'), 'true')
  const fields = page.getByLabel('main 的贴图')
  const base = fields.getByLabel('基础色贴图')
  const slot = () => server.object(cube).material_slots.main

  await base.getByRole('button', { name: '选择' }).click()
  const dialog = page.getByRole('dialog', { name: '选择基础色贴图' })
  await dialog.getByRole('option', { name: '棋盘格' }).click()
  await waitFor(() => server.commands.length === 1, 'the map')
  await saved(page)
  assert.equal(server.commands[0].payload.operations.length, 1)
  assert.equal(server.commands[0].payload.operations[0].op, 'update_objects')
  assert.deepEqual(slot().maps, { base_color: { content_revision_id: 'ccr_checker' } })
  assert.deepEqual(slot().mapping, { kind: 'triplanar', size_m: 1, rotation_deg: 0, normal_strength: 1 }, 'the first map brings the default mapping')
  assert.equal(await dialog.count(), 0, 'the picker closes')

  await fields.getByLabel('映射方式').selectOption('uv')
  await waitFor(() => server.commands.length === 2, 'UV')
  await saved(page)
  assert.deepEqual(slot().mapping, { kind: 'uv', repeat: [1, 1], rotation_deg: 0, normal_strength: 1 })
  await fields.getByLabel('重复 U').waitFor()

  // Out of the select, where Cmd+Z is the field's own.
  await page.locator('.cc-scene-editor').focus()
  await page.keyboard.press(`${modKey}+KeyZ`)
  await waitFor(() => server.commands.length === 3, 'undo UV')
  await saved(page)
  assert.equal(slot().mapping.kind, 'triplanar')
  await page.keyboard.press(`${modKey}+KeyZ`)
  await waitFor(() => server.commands.length === 4, 'undo the map')
  await saved(page)
  assert.equal(slot().maps, undefined)
  assert.equal(slot().mapping, undefined)
  await base.getByRole('button', { name: '选择' }).waitFor()

  // Clip without a base colour map: only the opacity cuts.
  await fields.getByLabel('透明方式').selectOption('clip')
  await waitFor(() => server.commands.length === 5, 'clip')
  assert.equal(slot().alpha_mode, 'clip')
  await fields.getByText('没有透明贴图，裁切只看不透明度').waitFor()

  // The picker keeps its keys: Cmd+Z in it is not the scene's undo, Tab goes round it, Escape gives focus back.
  await base.getByRole('button', { name: '选择' }).click()
  await dialog.getByRole('button', { name: '取消' }).focus()
  await page.keyboard.press(`${modKey}+KeyZ`)
  await page.waitForTimeout(500)
  assert.equal(server.commands.length, 5, 'no undo from inside the picker')
  await page.keyboard.press('Tab')
  assert.ok(await dialog.evaluate((d) => d.contains(document.activeElement)), 'Tab stays in the picker')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  assert.equal(await base.getByRole('button', { name: '选择' }).evaluate((b) => b === document.activeElement), true, 'focus back on 选择')

  // From the canvas the scene sits on.
  await base.getByRole('button', { name: '选择' }).click()
  await dialog.getByRole('tab', { name: '画布' }).click()
  await dialog.getByRole('option', { name: '起伏' }).click()
  await waitFor(() => server.commands.length === 6, 'canvas image')
  assert.equal(slot().maps.base_color.content_revision_id, 'ccr_ridges')
  await fields.getByText('没有透明贴图，裁切只看不透明度').waitFor({ state: 'detached' })

  // Uploaded: into the library, then on the slot.
  await base.getByRole('button', { name: '替换' }).click()
  await dialog.getByRole('tab', { name: '上传' }).click()
  await dialog.getByLabel('选择图片文件').setInputFiles({ name: '砖墙.png', mimeType: 'image/png', buffer: textures.ccr_veil })
  await waitFor(() => server.commands.length === 7, 'uploaded image')
  const uploaded = slot().maps.base_color.content_revision_id
  assert.match(uploaded, /^ccrv_up_/)
  assert.equal(slot().mapping.kind, 'triplanar', 'replacing keeps the mapping')
  assert.ok(server.library.some((a) => a.content_revision_id === uploaded && a.title === '砖墙'), 'the upload is in the library, titled as canvas imports are')
  await saved(page)

  // An image that went away.
  server.mediaMissing.add(uploaded)
  await page.evaluate(() => window.__invalidate())
  await base.getByText('图片不可用').waitFor()
  assert.deepEqual(errors, [])
  await context.close()
})

await check('glb-import AC-7: an emission map picked on a box is one revision, one Cmd+Z takes it back', async () => {
  const server = new SceneServer()
  stock(server)
  server.library.push(server.imageAsset('ccr_checker', '棋盘格'))
  const cube = gid('方块')
  seed(server, [boxOf('方块', 5, { position: [0, 0.5, 0] }, { width: 1, height: 1, depth: 1 }, principledSlot({ emissive: '#ffffff' }))])
  const { context, page, errors } = await open(server)
  await page.getByRole('treeitem', { name: /方块/ }).click()
  const glow = page.getByLabel('main 的贴图').getByLabel('自发光贴图')
  const slot = () => server.object(cube).material_slots.main
  await glow.getByRole('button', { name: '选择' }).click()
  await page.getByRole('dialog', { name: '选择自发光贴图' }).getByRole('option', { name: '棋盘格' }).click()
  await waitFor(() => server.commands.length === 1, 'the map')
  await saved(page)
  assert.deepEqual(slot().maps, { emissive: { content_revision_id: 'ccr_checker' } })
  assert.equal(await glow.getByLabel('自发光通道').count(), 0, 'an emission map reads RGB: no channel')
  await page.locator('.cc-scene-editor').focus()
  await page.keyboard.press(`${modKey}+KeyZ`)
  await waitFor(() => server.commands.length === 2, 'undo the map')
  await saved(page)
  assert.equal(slot().maps, undefined)
  assert.equal(slot().params.emissive, '#ffffff', 'the constant glow stays')
  assert.deepEqual(errors, [])
  await context.close()
})

await check('C5c1 panel: a model without UVs set to UV mapping says it draws triplanar; a box does not', async () => {
  const server = new SceneServer()
  stock(server)
  const cases = JSON.parse(readFileSync(new URL('cases.json', testdata), 'utf8'))
  const plain = server.seedModel({ glb: readFileSync(new URL('basic.glb', testdata)), manifest: cases.find((c) => c.name === 'basic').manifest })
  const uv = principledSlot({}, { maps: { base_color: map('ccr_checker') }, mapping: { kind: 'uv', repeat: [1, 1], rotation_deg: 0, normal_strength: 1 } })
  server.seedInstance('sobj_P00000000000000000001', plain, 0, '无 UV 块', { stone: uv })
  server.scene.objects.push(boxOf('方块', 9, { position: [3, 0.5, 0] }, { width: 1, height: 1, depth: 1 }, uv))
  server.unitRevs[placement(gid('方块'))] = '1'
  server.unitRevs[content(gid('方块'))] = '1'
  server.history[0] = server.record(['*'], [], null)
  const { context, page, errors } = await open(server)
  const hint = page.getByText('这个模型没有 UV，按三平面显示')
  await page.getByRole('treeitem', { name: /无 UV 块/ }).click()
  await hint.waitFor()
  await page.getByRole('treeitem', { name: /方块/ }).click()
  await page.getByLabel('main 的贴图').waitFor()
  assert.equal(await hint.count(), 0, 'a builtin has UVs')
  assert.deepEqual(errors, [])
  await context.close()
})

await check('C5c1 material asset: 存为材质资产 saves the slot with its ball, again reuses it; on another scene’s slot it draws the same; editing the original leaves the asset be', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 820 } })
  const slot = principledSlot({ roughness: 0.6 }, { maps: { base_color: map('ccr_checker') }, mapping: { kind: 'triplanar', size_m: 0.5, rotation_deg: 0, normal_strength: 1 } })
  const box = (s) => boxOf('方块', 5, { position: [0, 0.5, 0] }, { width: 1, height: 1, depth: 1 }, s)
  const id = gid('方块')
  /** The box framed in material preview, settled: the same in both scenes once their slots are. */
  const look = async (page) => {
    await page.getByRole('treeitem', { name: /方块/ }).click()
    await page.locator('.cc-scene-editor').focus()
    await page.keyboard.press('Period')
    await shading(page, '材质预览')
    const { box: clip } = await viewportCenter(page)
    return settledShot(page, clip)
  }

  const one = new SceneServer()
  stock(one)
  seed(one, [box(slot)])
  const a = await open(one, { context, query: '?library=1' })
  const original = await look(a.page)
  const save = a.page.getByLabel('槽位 main').getByRole('button', { name: '存为材质资产…' })
  const dialog = a.page.getByRole('dialog', { name: '存入个人资产库' })
  await save.click()
  assert.equal(await dialog.getByRole('textbox', { name: '资产名称' }).inputValue(), '方块 · 原理化 BSDF')
  await dialog.getByText('保存这个槽位的材质参数、贴图和映射', { exact: false }).waitFor()
  await dialog.getByRole('button', { name: '存入', exact: true }).click()
  await dialog.waitFor({ state: 'detached' })
  await a.page.locator('#notice').filter({ hasText: '已存入资产库' }).waitFor()
  const { thumbnail_upload_id: thumb, ...sent } = one.saves[0].payload
  assert.deepEqual(sent, { document_id: DOC, object_id: id, slot_id: 'main', expected_object_rev: '1', target: { title: '方块 · 原理化 BSDF', group_ids: [] } })
  assert.deepEqual(pngSize(one.uploadBytes.get(thumb)), { width: 256, height: 256 }, 'the ball, 256 px')
  if (process.env.SCENE_E2E_EVIDENCE) await writeFile(`${process.env.SCENE_E2E_EVIDENCE}/material-ball.png`, one.uploadBytes.get(thumb))
  const asset = one.library.find((x) => x.kind === 'material')
  assert.deepEqual(asset.content.payload.material.slot, slot)
  await save.click()
  await dialog.getByRole('button', { name: '存入', exact: true }).click()
  await a.page.locator('#notice').filter({ hasText: '这个材质已在资产库中' }).waitFor()
  assert.equal(one.library.filter((x) => x.kind === 'material').length, 1, 'the same slot is the same asset')
  assert.equal(one.uploads.get(one.saves[1].payload.thumbnail_upload_id).consumed, undefined, 'a reuse does not take the thumbnail')

  // Another scene of the account: the same box with a plain slot.
  const two = new SceneServer()
  // The account's library and media, the ball thumbnails among them.
  two.library = one.library
  two.images = one.images
  seed(two, [box(principledSlot({}))])
  const b = await open(two, { context })
  await look(b.page)
  await b.page.getByRole('tab', { name: '资产' }).click()
  const panel = b.page.locator('.cc-scene-assets')
  await panel.getByRole('tab', { name: '材质' }).click()
  const card = panel.getByRole('listbox', { name: '材质', exact: true }).getByRole('option', { name: '方块 · 原理化 BSDF' })
  await card.click()
  await panel.getByText('贴图：基础色').waitFor()
  await card.locator('.cc-media.is-ready img').waitFor()
  if (process.env.SCENE_E2E_EVIDENCE) await panel.screenshot({ path: `${process.env.SCENE_E2E_EVIDENCE}/material-panel.png` })
  // Let go over the box in the viewport: its slot.
  const { box: clip } = await viewportCenter(b.page)
  await card.dragTo(b.page.locator('.cc-scene-editor canvas'), { targetPosition: { x: clip.width / 2, y: clip.height / 2 } })
  await waitFor(() => two.commands.length === 1, 'dropped on the box')
  await saved(b.page)
  assert.deepEqual(two.object(id).material_slots.main, slot)
  await b.page.locator('.cc-scene-editor').focus()
  await b.page.keyboard.press(`${modKey}+KeyZ`)
  await waitFor(() => two.commands.length === 2, 'undo')
  await saved(b.page)
  assert.deepEqual(two.object(id).material_slots.main, principledSlot({}))
  // Let go on the slot in the properties.
  await card.dragTo(b.page.getByLabel('槽位 main'))
  await waitFor(() => two.commands.length === 3, 'dropped on the slot')
  await saved(b.page)
  assert.deepEqual(two.object(id).material_slots.main, slot)
  const copied = await settledShot(b.page, clip)
  if (process.env.SCENE_E2E_EVIDENCE) for (const [name, png] of [['material-original', original], ['material-copied', copied]]) await writeFile(`${process.env.SCENE_E2E_EVIDENCE}/${name}.png`, png)
  const off = await pixelDiff(b.page, original, copied)
  assert.ok(off < 0.002, `draws as the original slot: ${(off * 100).toFixed(3)}% differ`)

  // The original changes; the asset and the copy do not.
  await change(a.page, one, setSlot(id, principledSlot({ roughness: 0.1 })))
  assert.deepEqual(asset.content.payload.material.slot, slot)
  assert.deepEqual(two.object(id).material_slots.main, slot)
  assert.deepEqual([...a.errors, ...b.errors], [])
  await context.close()
})

await check('C5c2 built-in: 内置 in the asset panel; dropped on the box it writes the preset alone and draws with its textures; 尺寸 edits the mapping, one Cmd+Z; 材质资产… picks from 内置 too', async () => {
  const server = new SceneServer()
  const id = gid('方块')
  seed(server, [boxOf('方块', 5, { position: [0, 0.5, 0] }, { width: 1, height: 1, depth: 1 }, principledSlot({}))])
  const { context, page, errors } = await open(server)
  await page.getByRole('treeitem', { name: /方块/ }).click()
  await page.locator('.cc-scene-editor').focus()
  await page.keyboard.press('Period')
  await shading(page, '材质预览')
  const { box: clip } = await viewportCenter(page)
  const plain = await settledShot(page, clip)

  await page.getByRole('tab', { name: '资产' }).click()
  const panel = page.locator('.cc-scene-assets')
  await panel.getByRole('tab', { name: '材质', exact: true }).click()
  await panel.getByRole('tablist', { name: '材质来源' }).getByRole('tab', { name: '内置' }).click()
  assert.equal(await panel.getByRole('listbox', { name: '内置材质' }).getByRole('option').count(), 24)
  assert.equal(await panel.getByRole('combobox', { name: '分组' }).count(), 0, 'built-ins have no groups or tags')
  await panel.getByRole('searchbox', { name: '搜索材质' }).fill('砖墙')
  assert.equal(await panel.getByRole('listbox', { name: '内置材质' }).getByRole('option').count(), 3)
  const card = panel.getByRole('option', { name: '红砖' })
  await card.click()
  await panel.getByText('内置材质 · 砖墙', { exact: false }).waitFor()
  await card.locator('img').evaluate((img) => img.complete || new Promise((r) => (img.onload = r)))
  await card.dragTo(page.locator('.cc-scene-editor canvas'), { targetPosition: { x: clip.width / 2, y: clip.height / 2 } })
  await waitFor(() => server.commands.length === 1, 'dropped on the box')
  await saved(page)
  assert.deepEqual(server.object(id).material_slots.main, { preset: 'red_brick@1', params: {} }, 'the preset alone: no maps')
  await waitFor(() => server.textureReads.length >= 3, 'the built-in textures are read', 10_000)
  assert.ok(server.textureReads.every((f) => /^[0-9a-f]{64}\.jpg$/.test(f)), server.textureReads.join('|'))
  const brick = await settledShot(page, clip)
  const changed = await pixelDiff(page, plain, brick, 24)
  assert.ok(changed > 0.05, `the box shows the brick textures: ${(changed * 100).toFixed(2)}% differ`)
  if (process.env.SCENE_E2E_SHOTS) for (const [name, png] of [['plain', plain], ['brick', brick]]) await writeFile(`${process.env.SCENE_E2E_SHOTS}/c5c2-${name}.png`, png)

  // The properties: the built-in's name and ball over the list, which lists no built-ins; mapping and alpha below, no texture inputs.
  const slot = page.getByLabel('槽位 main')
  await slot.getByLabel('main 的内置材质').getByText('红砖', { exact: true }).waitFor()
  const select = slot.getByRole('combobox', { name: 'main 的材质' })
  assert.equal(await select.inputValue(), 'red_brick@1')
  const options = await select.locator('option').allInnerTexts()
  assert.ok(options.includes('内置材质') && !options.includes('红砖') && !options.includes('复合地板') && options.includes('原理化 BSDF'), options.join('|'))
  assert.equal(await slot.getByRole('group', { name: '基础色贴图' }).count(), 0, 'no texture inputs')
  const size = slot.getByRole('group', { name: '映射' }).getByLabel('尺寸（米）')
  assert.equal(await size.inputValue(), '1.4', 'the material’s own size')
  await size.fill('0.7')
  await size.press('Enter')
  await waitFor(() => server.commands.length === 2, 'size')
  await saved(page)
  assert.deepEqual(server.object(id).material_slots.main, { preset: 'red_brick@1', params: {}, mapping: { kind: 'triplanar', size_m: 0.7, rotation_deg: 0, normal_strength: 1 } })
  await page.locator('.cc-scene-editor').focus()
  await page.keyboard.press(`${modKey}+KeyZ`)
  await waitFor(() => server.commands.length === 3, 'undo')
  await saved(page)
  assert.deepEqual(server.object(id).material_slots.main, { preset: 'red_brick@1', params: {} })

  // 材质资产… with its own 内置 tab.
  await slot.getByRole('button', { name: '材质资产…' }).click()
  const picker = page.getByRole('dialog', { name: '选择用到 main 的材质' })
  await picker.getByRole('tab', { name: '内置' }).click()
  await picker.getByRole('searchbox', { name: '搜索内置材质' }).fill('大理石')
  await picker.getByRole('option', { name: '大理石' }).click()
  await picker.waitFor({ state: 'detached' })
  await waitFor(() => server.commands.length === 4, 'picked')
  await saved(page)
  assert.deepEqual(server.object(id).material_slots.main, { preset: 'marble_01@1', params: {} })
  assert.deepEqual(errors, [])
  await context.close()
})

await check('C5c2 built-in: not imported (503), the slot draws by its parameters and says so; render_view fails naming the material', async () => {
  const server = new SceneServer()
  server.texturesImported = false
  const cam = gid('cam')
  seed(server, [
    boxOf('方块', 5, { position: [0, 0.5, 0] }, { width: 1, height: 1, depth: 1 }, { preset: 'red_brick@1', params: {} }),
    cameraObject(cam, '机位', 6, { focal_mm: 50 }, [0, 1, 5]),
  ])
  const { context, page, errors } = await open(server, { query: '?host=1' })
  await page.getByRole('treeitem', { name: /方块/ }).click()
  await shading(page, '材质预览')
  await waitFor(() => server.textureReads.length > 0, 'a read', 10_000)
  await page.getByLabel('槽位 main').getByText('内置贴图加载失败，暂按材质参数显示').waitFor({ timeout: 10_000 })
  await waitFor(() => server.claims.length > 0, 'the page claims', 10_000)
  server.claimable = [{ id: 'csj_builtin', document_id: DOC, kind: 'render_view', request: { camera_object_id: cam, mode: 'lit' }, attempt: 0, claim_token: 'tok_builtin', lease_until: '2100-01-01T00:00:00Z', deadline: '2100-01-01T00:00:00Z' }]
  await page.evaluate(() => window.__invalidate())
  await waitFor(() => server.completes.some((c) => c.id === 'csj_builtin'), 'render_view done', 120_000)
  const done = server.completes.find((c) => c.id === 'csj_builtin').payload
  assert.equal(done.outcome, 'failed')
  assert.match(done.error.message, /内置贴图「红砖」加载失败/)
  assert.doesNotMatch(done.error.message, /503/, 'no status code')
  assert.deepEqual(errors.filter((e) => !/503/.test(e)), [])
  await context.close()
})

// C5c2 task 5.2, evidence for the owner: the real built-in textures, each on a 2 m cube in
// material preview and final render, and a five-material scene's first open. Only with
// SCENE_E2E_BUILTIN_DIR (the files) and SCENE_E2E_SHOTS (where the pictures go).
// The instance the editor loaded: after an edit Vite serves it as images.ts?t=…, and a bare import would be another module.
const imagesModule = (page) => page.evaluate(() => performance.getEntriesByType('resource').map((e) => e.name).find((n) => /\/materials\/images\.ts(\?|$)/.test(n)))
const builtinIDs = () => JSON.parse(readFileSync(new URL('../src/creative-scene/materials.gen.json', import.meta.url), 'utf8')).materials.filter((m) => m.kind === 'textured')
await check('C5c2 evidence: every built-in on a 2 m cube in material preview and final render', async () => {
  if (!process.env.SCENE_E2E_BUILTIN_DIR || !process.env.SCENE_E2E_SHOTS) return
  const server = new SceneServer()
  server.builtinDir = process.env.SCENE_E2E_BUILTIN_DIR
  const entries = builtinIDs()
  seed(server, entries.map((m, i) => boxOf(m.id.replace('@', '_'), 10 + i, { position: [(i % 6) * 4 - 10, 1, Math.floor(i / 6) * 4 - 6] }, { width: 2, height: 2, depth: 2 }, { preset: m.id, params: {} })))
  const { context, page, errors } = await open(server, { context: await browser.newContext({ viewport: { width: 1280, height: 820 } }) })
  for (const look of ['材质预览', '最终渲染']) {
    await shading(page, look)
    for (const m of entries) {
      await page.getByRole('treeitem', { name: new RegExp(`^${m.id.replace('@', '_')}`) }).click()
      await page.locator('.cc-scene-editor').focus()
      await page.keyboard.press('Period')
      const { box: clip } = await viewportCenter(page)
      const png = await settledShot(page, clip)
      await writeFile(`${process.env.SCENE_E2E_SHOTS}/c5c2-${look === '材质预览' ? 'preview' : 'rendered'}-${m.id.replace('@', '_')}.png`, png)
    }
  }
  const failed = await page.evaluate(async (url) => Object.keys((await import(url)).imageStatus.getState().failed), await imagesModule(page))
  assert.deepEqual(failed, [], 'every built-in texture loaded')
  assert.deepEqual(errors, [])
  await context.close()
})

await check('C5c2 evidence: a scene of five built-ins opened for the first time: bytes, time to drawn, texture memory', async () => {
  if (!process.env.SCENE_E2E_BUILTIN_DIR) return
  const server = new SceneServer()
  server.builtinDir = process.env.SCENE_E2E_BUILTIN_DIR
  const five = ['wood_floor@1', 'red_brick@1', 'marble_01@1', 'leafy_grass@1', 'rusty_metal_02@1']
  const sizes = Object.fromEntries(builtinIDs().flatMap((m) => m.files.map((f) => [f.name, f.bytes])))
  seed(server, five.map((id, i) => boxOf(id.replace('@', '_'), 10 + i, { position: [i * 3 - 6, 1, 0] }, { width: 2, height: 2, depth: 2 }, { preset: id, params: {} })))
  // From opening the page to the five drawn in material preview, where the textures are first read.
  const context = await browser.newContext({ viewport: { width: 1280, height: 820 } })
  const started = Date.now()
  const { page, errors } = await open(server, { context })
  await shading(page, '材质预览')
  const wanted = new Set(builtinIDs().filter((m) => five.includes(m.id)).flatMap((m) => m.files.map((f) => f.name)))
  await waitFor(() => [...wanted].every((f) => server.textureReads.includes(f)), 'every file read', 60_000)
  // Every texture in: the budget stops growing (one texture per map kind, nothing failed or over).
  const url = await imagesModule(page)
  const images = () => page.evaluate(async (u) => { const m = await import(u); return { used: m.budgetUsed(), ...m.imageStatus.getState() } }, url)
  let last = -1
  for (;;) {
    const now = await images()
    assert.deepEqual([Object.keys(now.failed), now.over], [[], []], 'every built-in texture loaded and fits')
    if (now.used > 0 && now.used === last) break
    last = now.used
    await page.waitForTimeout(500)
  }
  const { box: clip } = await viewportCenter(page)
  await settledShot(page, clip)
  const drawn = Date.now() - started
  const budget = last
  const bytes = [...wanted].reduce((n, f) => n + sizes[f], 0)
  console.log(`  five built-ins: ${wanted.size} files, ${(bytes / 2 ** 20).toFixed(1)} MiB downloaded, drawn ${(drawn / 1000).toFixed(1)} s after opening (files from local disk), texture budget ${(budget / 2 ** 20).toFixed(1)} MiB`)
  assert.equal(new Set(server.textureReads).size, server.textureReads.length, 'each file read once')
  assert.deepEqual(errors, [])
  await context.close()
})

await check('AC-3: 复制材质到选中物件 copies by slot name in one revision, one Cmd+Z; a one-slot box fills every slot', async () => {
  const server = new SceneServer()
  materialScene(server)
  const { context, page, errors } = await open(server)
  await pick(page, ['柱 B', '箱', '柱 A'])
  await objectMenu(page, '复制材质到选中物件')
  await waitFor(() => server.commands.length === 1, 'copy')
  await saved(page)
  const ops = server.commands[0].payload.operations
  assert.equal(ops.length, 1)
  assert.deepEqual(ops[0].updates.map((u) => u.object_id), [gid('pb')], 'the box has no stone or trim slot: left alone')
  assert.deepEqual(server.object(gid('pb')).material_slots, server.object(gid('pa')).material_slots)
  await page.keyboard.press(`${modKey}+KeyZ`)
  await waitFor(() => server.commands.length === 2, 'undo')
  await saved(page)
  assert.deepEqual(server.object(gid('pb')).material_slots, {}, 'one Cmd+Z takes it back')

  await pick(page, ['柱 A', '柱 B', '箱'])
  await objectMenu(page, '复制材质到选中物件')
  await waitFor(() => server.commands.length === 3, 'copy from the box')
  await saved(page)
  for (const id of [gid('pa'), gid('pb')]) assert.deepEqual(server.object(id).material_slots, { stone: { preset: 'wood@1', params: {} }, trim: { preset: 'wood@1', params: {} } })
  assert.deepEqual(errors, [])
  await context.close()
})

await check('AC-2: a material chosen with two boxes selected goes to both in one update', async () => {
  const server = new SceneServer()
  seed(server, [boxOf('b1', 5, { position: [-1, 0, 0] }, { width: 1, height: 1, depth: 1 }), boxOf('b2', 6, { position: [1, 0, 0] }, { width: 1, height: 1, depth: 1 })])
  const { context, page, errors } = await open(server)
  await pick(page, ['b1', 'b2'])
  await page.getByLabel('main 的材质').selectOption('stone_brick@1')
  await waitFor(() => server.commands.length === 1, 'set')
  await saved(page)
  const op = server.commands[0].payload.operations[0]
  assert.deepEqual(op.updates.map((u) => u.object_id), [gid('b1'), gid('b2')])
  for (const id of [gid('b1'), gid('b2')]) assert.equal(server.object(id).material_slots.main.preset, 'stone_brick@1')
  // One field edit goes to both too.
  await page.getByLabel('砖块尺寸（m）').fill('0.5')
  await page.getByLabel('砖块尺寸（m）').press('Enter')
  await waitFor(() => server.commands.length === 2, 'param')
  assert.ok([gid('b1'), gid('b2')].every((id) => server.object(id).material_slots.main.params.brick_size === 0.5))
  assert.deepEqual(errors, [])
  await context.close()
})

await check('AC-3: 复制材质 in one scene, 粘贴材质 on an object of another', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 820 } })
  const one = new SceneServer()
  materialScene(one)
  const a = await open(one, { context })
  await a.page.getByRole('treeitem', { name: /柱 A/ }).click()
  await a.page.getByLabel('槽位 stone').getByRole('button', { name: '复制材质' }).click()
  await a.page.close()
  const two = new SceneServer()
  seed(two, [boxOf('other', 5, { position: [0, 0, 0] }, { width: 1, height: 1, depth: 1 })])
  const b = await open(two, { context })
  await b.page.getByRole('treeitem', { name: /other/ }).click()
  await b.page.getByLabel('槽位 main').getByRole('button', { name: '粘贴材质' }).click()
  await waitFor(() => two.commands.length === 1, 'paste')
  await saved(b.page)
  assert.deepEqual(two.object(gid('other')).material_slots.main, { preset: 'marble@1', params: { scale: 2 } })
  assert.deepEqual([...a.errors, ...b.errors], [])
  await context.close()
})

// --- AC-4 / AC-5 lights and environment ---------------------------------------

/**
 * Mean luma and colour of a screenshot, the share of pixels brighter than
 * a level, and the share darker than ratio × the median: shadow, relative
 * to how lit the picture is overall.
 */
async function lumaStats(page, png, { level = 60, ratio = 0.6 } = {}) {
  return page.evaluate(async ([src, level, ratio]) => {
    const img = await new Promise((resolve) => { const i = new Image(); i.onload = () => resolve(i); i.src = src })
    const c = document.createElement('canvas')
    c.width = img.width
    c.height = img.height
    const x = c.getContext('2d')
    x.drawImage(img, 0, 0)
    const p = x.getImageData(0, 0, c.width, c.height).data
    const n = p.length / 4
    const luma = new Float32Array(n)
    let r = 0, g = 0, b = 0
    for (let i = 0; i < n; i++) {
      r += p[i * 4]
      g += p[i * 4 + 1]
      b += p[i * 4 + 2]
      luma[i] = 0.2126 * p[i * 4] + 0.7152 * p[i * 4 + 1] + 0.0722 * p[i * 4 + 2]
    }
    const sorted = Float32Array.from(luma).sort()
    const median = sorted[n >> 1]
    let bright = 0, dark = 0, sum = 0
    for (const v of luma) {
      sum += v
      if (v > level) bright++
      if (v < ratio * median) dark++
    }
    return { mean: sum / n, bright: bright / n, dark: dark / n, r: r / n, g: g / n, b: b / n }
  }, [`data:image/png;base64,${png.toString('base64')}`, level, ratio])
}
/** Like pixelDiff, counting only solid areas: a pixel whose neighbours 2 px away differ too, so thin lines do not count. */
async function solidDiff(page, a, b, min) {
  return page.evaluate(async ([a, b, min]) => {
    const load = (src) => new Promise((resolve) => { const i = new Image(); i.onload = () => resolve(i); i.src = src })
    const [x, y] = await Promise.all([load(a), load(b)])
    const c = document.createElement('canvas')
    c.width = x.width
    c.height = x.height
    const g = c.getContext('2d')
    g.drawImage(x, 0, 0)
    const p = g.getImageData(0, 0, c.width, c.height).data
    g.clearRect(0, 0, c.width, c.height)
    g.drawImage(y, 0, 0)
    const q = g.getImageData(0, 0, c.width, c.height).data
    const w = c.width
    const h = c.height
    const differs = new Uint8Array(w * h)
    for (let i = 0; i < w * h; i++) differs[i] = Math.abs(p[i * 4] - q[i * 4]) + Math.abs(p[i * 4 + 1] - q[i * 4 + 1]) + Math.abs(p[i * 4 + 2] - q[i * 4 + 2]) > min ? 1 : 0
    let n = 0
    for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) {
      const i = y * w + x
      if (differs[i] && differs[i - 2] && differs[i + 2] && differs[i - 2 * w] && differs[i + 2 * w]) n++
    }
    return n / (w * h)
  }, [`data:image/png;base64,${a.toString('base64')}`, `data:image/png;base64,${b.toString('base64')}`, min])
}
const night = { sky: { kind: 'color', color: '#0b0c0e' }, ambient: { color: '#ffffff', intensity: 0 }, fog: null }
const lightAt = (server, id) => server.object(id).light
const focusEditor = (page) => page.locator('.cc-scene-editor').focus()

/** The bounding box's width in pixels of where two screenshots differ by more than min, or 0. */
async function differingWidth(page, a, b, min = 40) {
  return page.evaluate(async ([a, b, min]) => {
    const pixels = async (src) => {
      const bitmap = await createImageBitmap(await (await fetch(src)).blob())
      const c = new OffscreenCanvas(bitmap.width, bitmap.height)
      const g = c.getContext('2d')
      g.drawImage(bitmap, 0, 0)
      return { w: c.width, p: g.getImageData(0, 0, c.width, c.height).data }
    }
    const [{ w, p }, { p: q }] = await Promise.all([pixels(a), pixels(b)])
    let lo = Infinity
    let hi = -Infinity
    for (let k = 0; k < p.length; k += 4) {
      if (Math.abs(p[k] - q[k]) + Math.abs(p[k + 1] - q[k + 1]) + Math.abs(p[k + 2] - q[k + 2]) <= min) continue
      const x = (k / 4) % w
      lo = Math.min(lo, x)
      hi = Math.max(hi, x)
    }
    return hi >= lo ? hi - lo + 1 : 0
  }, [`data:image/png;base64,${a.toString('base64')}`, `data:image/png;base64,${b.toString('base64')}`, min])
}

// scene-light-radius AC-S1-8: the properties edit a point light's radius and a parallel light's angular diameter
// (0.545, on no step's grid, taken as typed), each undone; the point light's icon draws its radius as a circle the
// same size on screen whether its object is scaled by 1 or by 3 (the light does not scale with it, Epic U8).
await check('light size: the radius and the angular diameter in the properties, undo; the icon\'s circle ignores scale (AC-S1-8)', async () => {
  const server = new SceneServer()
  server.scene.environment = structuredClone(night)
  const lamp = { id: gid('sizedlamp'), kind: 'light', name: '台灯', parent_id: null, order: 5, transform: { ...identity(), position: [0, 1, 0] }, visible: true, locked: false, light: { type: 'point', color: '#ffffff', intensity: 30, cast_shadow: true, distance: 0, decay: 2, radius_m: 0.1 } }
  const sun = { id: gid('sizedsun'), kind: 'light', name: '主光', parent_id: null, order: 6, transform: { ...identity(), position: [3, 4, 3] }, visible: true, locked: false, light: { type: 'directional', color: '#ffffff', intensity: 2, cast_shadow: true, angular_diameter_deg: 0.545 } }
  seed(server, [lamp, sun])
  const { context, page, errors } = await open(server)
  const { box } = await viewportCenter(page)
  await page.getByRole('treeitem', { name: /台灯/ }).click()
  const radius = page.getByLabel('半径（m，0 为硬影子）')
  assert.equal(await radius.inputValue(), '0.1')
  // The circle: where the picture with a 1 m radius differs from the one without, as wide at scale 1 and 3.
  const circleWidth = async (scale) => {
    server.external([{ op: 'update_objects', updates: [{ object_id: lamp.id, transform: { ...lamp.transform, scale: [scale, scale, scale] }, light: { radius_m: 0 } }] }])
    await page.evaluate(() => window.__invalidate())
    const without = await settledShot(page, box)
    server.external([{ op: 'update_objects', updates: [{ object_id: lamp.id, light: { radius_m: 1 } }] }])
    await page.evaluate(() => window.__invalidate())
    return differingWidth(page, await settledShot(page, box), without)
  }
  const [one, three] = [await circleWidth(1), await circleWidth(3)]
  console.log(`AC-S1-8 the radius circle: ${one} px wide at scale 1, ${three} px at scale 3`)
  assert.ok(one > 20 && Math.abs(one - three) <= 2, `the circle as wide at either scale: ${one} and ${three} px`)
  server.external([{ op: 'update_objects', updates: [{ object_id: lamp.id, transform: lamp.transform, light: { radius_m: 0.1 } }] }])
  await page.evaluate(() => window.__invalidate())
  await waitFor(async () => (await radius.inputValue()) === '0.1', 'the field follows the server')
  await saved(page)
  await radius.fill('0.4')
  await radius.press('Enter')
  await waitFor(() => lightAt(server, lamp.id).radius_m === 0.4, 'the radius saved')
  await saved(page)
  await focusEditor(page)
  await page.keyboard.press(`${modKey}+KeyZ`)
  await waitFor(() => lightAt(server, lamp.id).radius_m === 0.1, 'undo the radius')
  await saved(page)
  await page.getByRole('treeitem', { name: /主光/ }).click()
  const angular = page.getByLabel('角径（°，0 为硬影子）')
  assert.equal(await angular.inputValue(), '0.545')
  assert.equal(await angular.evaluate((e) => e.validity.valid), true, '0.545 is a valid value')
  await angular.fill('2.5')
  await angular.press('Enter')
  await waitFor(() => lightAt(server, sun.id).angular_diameter_deg === 2.5, 'the angular diameter saved')
  await saved(page)
  await focusEditor(page)
  await page.keyboard.press(`${modKey}+KeyZ`)
  await waitFor(() => lightAt(server, sun.id).angular_diameter_deg === 0.545, 'undo the angular diameter')
  await saved(page)
  assert.deepEqual(errors, [])
  await context.close()
})

await check('AC-4: Shift+A adds a spot above the pointer; a 30° cone stores π/12 and narrows the light; shadows show; spot → point keeps the rest; Cmd+Z', async () => {
  const server = new SceneServer()
  server.scene.environment = structuredClone(night)
  seed(server, [boxOf('post', 5, { position: [0, 0, 0] }, { width: 0.4, height: 1, depth: 0.4 })])
  const { context, page, errors } = await open(server)
  const { x, y, box } = await viewportCenter(page)
  await shading(page, '最终渲染')
  await page.mouse.move(x, y)
  await page.keyboard.press('Shift+KeyA')
  await page.getByRole('menuitem', { name: '聚光', exact: true }).click()
  await waitFor(() => server.commands.length === 1, 'add a spot')
  const spot = server.commands[0].payload.operations[0].objects[0]
  assert.deepEqual([spot.kind, spot.name, spot.light.type], ['light', '聚光 1', 'spot'])
  assert.ok(Math.abs(spot.transform.position[1] - 2) < 1e-9, `above the pointed ground: ${spot.transform.position}`)
  await saved(page)
  // From the left, 30° down at the post, so its shadow falls in the light.
  server.external([{ op: 'update_objects', updates: [{ object_id: spot.id, transform: { ...spot.transform, position: [-1.5, 1.2, 0], rotation: [-0.1830127018922193, -0.6830127018922193, -0.18301270189221933, 0.6830127018922194] } }] }])
  await page.evaluate(() => window.__invalidate())
  await sleep(600)
  // Brighter than the grid lines: only what the spot lights. 177 is where AgX shows the light
  // ACES Filmic showed as 200 (linear 0.53; W1 discovery/research/agx-vs-aces.md).
  const lit = { level: 177 }
  const wide = await lumaStats(page, await settledShot(page, box), lit)
  assert.ok(wide.bright > 0.01, `the spot lights the ground (${(wide.bright * 100).toFixed(2)}% lit)`)

  const cone = page.getByLabel('光锥角（°）')
  await cone.fill('30')
  await cone.press('Enter')
  await waitFor(() => Math.abs(lightAt(server, spot.id).angle - Math.PI / 12) < 1e-9, 'a 30° cone is a π/12 half angle')
  const narrow = await lumaStats(page, await settledShot(page, box), lit)
  await shot(page, 'c5-spot-30')
  assert.ok(narrow.bright < wide.bright * 0.6, `a narrower cone lights less (${(wide.bright * 100).toFixed(2)}% → ${(narrow.bright * 100).toFixed(2)}%)`)

  await page.getByLabel('投射阴影').check()
  await waitFor(() => lightAt(server, spot.id).cast_shadow === true, 'shadows on')
  const shadow = await lumaStats(page, await settledShot(page, box), lit)
  await shot(page, 'c5-spot-shadow')
  assert.ok(shadow.bright < narrow.bright * 0.8, `the post casts a shadow in the light (${(narrow.bright * 100).toFixed(2)}% → ${(shadow.bright * 100).toFixed(2)}% lit)`)

  await page.getByLabel('灯光类型').selectOption('point')
  await waitFor(() => lightAt(server, spot.id).type === 'point', 'to a point light')
  assert.deepEqual(lightAt(server, spot.id), { type: 'point', color: '#ffffff', intensity: spot.light.intensity, cast_shadow: true, distance: 0, decay: 2, radius_m: 0.1 })
  assert.equal(await page.getByLabel('光锥角（°）').count(), 0, 'the cone fields go')
  await saved(page)
  await focusEditor(page)
  await page.keyboard.press(`${modKey}+KeyZ`)
  await waitFor(() => lightAt(server, spot.id).type === 'spot', 'undo')
  assert.ok(Math.abs(lightAt(server, spot.id).angle - Math.PI / 12) < 1e-9, 'the spot comes back with its cone')
  await saved(page)
  assert.deepEqual(errors, [])
  await context.close()
})

// scene-area-light AC-S2-5 and AC-S2-1's outline: Shift+A adds an area light, 0.25 m square at 10000 cd/m²; the
// panel turns it to an ellipse and widens it, its equivalent luminous intensity beside; Cmd+Z; scaled 2× along X, the
// viewport's outline and the light's face are 0.25 × 0.125 m (half each way) alike; turned to a point light, the panel
// writes the luminous intensity it had, L × A at its world scale, as the server converts.
await check('area light: Shift+A adds one; shape, width, undo; scaled, its outline is its face; to a point light at its luminous intensity (AC-S2-5)', async () => {
  const server = new SceneServer()
  server.scene.environment = structuredClone(night)
  const { context, page, errors } = await open(server)
  const { x, y } = await viewportCenter(page)
  await shading(page, '最终渲染')
  await page.mouse.move(x, y)
  await page.keyboard.press('Shift+KeyA')
  await page.getByRole('menuitem', { name: '面光源', exact: true }).click()
  await waitFor(() => server.commands.length === 1, 'add an area light')
  const area = server.commands[0].payload.operations[0].objects[0]
  assert.deepEqual([area.kind, area.name, area.light.type, area.light.intensity], ['light', '面光源 1', 'area', 10000])
  await saved(page)
  await page.getByLabel('面光源形状').selectOption('ellipse')
  await waitFor(() => lightAt(server, area.id).shape === 'ellipse', 'an ellipse')
  const width = page.getByLabel('宽（m）')
  await width.fill('1')
  await width.press('Enter')
  await waitFor(() => lightAt(server, area.id).width === 1, 'a metre wide')
  // 10000 cd/m² over π/4 × 1 × 0.25 m².
  await waitFor(async () => (await page.getByLabel('等效发光强度').textContent()) === '≈ 1963 cd', 'its luminous intensity beside')
  await saved(page)
  await focusEditor(page)
  await page.keyboard.press(`${modKey}+KeyZ`)
  await waitFor(() => lightAt(server, area.id).width === 0.25, 'undo the width')
  await saved(page)
  server.external([{ op: 'update_objects', updates: [{ object_id: area.id, transform: { ...area.transform, scale: [2, 1, 1] } }] }])
  await page.evaluate(() => window.__invalidate())
  await waitFor(async () => {
    const { lights, outlines } = await page.evaluate(() => window.__sceneGPU.areaFaces())
    const near = (a, b) => a.length === 1 && b.length === 1 && a[0].every((v, i) => Math.abs(v - b[0][i]) < 1e-6)
    return near(lights, [[0.25, 0.125]]) && near(outlines, [[0.25, 0.125]])
  }, 'the outline and the face 0.5 × 0.25 m alike')
  await page.getByLabel('灯光类型').selectOption('point')
  await waitFor(() => lightAt(server, area.id).type === 'point', 'to a point light')
  // 10000 cd/m² over the ellipse π/4 × 0.5 × 0.25 m² as the world has it.
  const want = 10000 * (Math.PI / 4) * 0.25 * 0.25 * 2
  assert.ok(Math.abs(lightAt(server, area.id).intensity - want) < 1e-6, `${lightAt(server, area.id).intensity} cd, want ${want}`)
  assert.equal(await page.getByLabel('面光源形状').count(), 0, 'the area fields go')
  await saved(page)
  assert.deepEqual(errors, [])
  await context.close()
})

await check('lights: the rendered view warms its lights in one compile; adding, undoing and switching away and back leave nothing behind', async () => {
  const server = new SceneServer()
  const down = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2]
  const lamp = (name, order, position, light) => ({ id: gid(name), kind: 'light', name, order, transform: { position, rotation: down, scale: [1, 1, 1] }, light })
  seed(server, [
    boxOf('crate', 5, { position: [-1, 0, 0] }, { width: 1, height: 1, depth: 1 }, { preset: 'wood@1', params: {} }),
    boxOf('post', 6, { position: [1, 0, 0] }, { width: 0.4, height: 1.5, depth: 0.4 }),
    lamp('spota', 10, [0, 3, 0], { type: 'spot', color: '#ffffff', intensity: 60, cast_shadow: true, distance: 0, decay: 2, angle: Math.PI / 6, penumbra: 0.2 }),
    lamp('pointa', 11, [-2, 2, 2], { type: 'point', color: '#ffd9b0', intensity: 20, cast_shadow: false, distance: 0, decay: 2 }),
    lamp('pointb', 12, [2, 2, 2], { type: 'point', color: '#ffd9b0', intensity: 20, cast_shadow: false, distance: 0, decay: 2 }),
  ])
  const { context, page, errors } = await open(server)
  const { x, y, box } = await viewportCenter(page)
  const compiles = () => page.evaluate(() => window.__sceneGPU.compiles)
  const compiled = () => waitFor(async () => (await page.evaluate(() => window.__sceneGPU.compiling)) === 0, 'compiled', 60_000)
  const before = await compiles()
  await shading(page, '最终渲染')
  await compiled()
  assert.equal((await compiles()) - before, 1, 'the three lights compile together')
  /** What the viewport's renderer holds on the device. */
  const memory = () =>
    page.evaluate(() => {
      const { textures, renderTargets, uniformBuffers, programs } = [...window.__sceneGPU.live].filter((h) => h.role === 'viewport').at(-1).info.memory
      return { textures, renderTargets, uniformBuffers, programs }
    })
  const round = async (n) => {
    await page.mouse.move(x, y)
    await page.keyboard.press('Shift+KeyA')
    await page.getByRole('menuitem', { name: '点光', exact: true }).click()
    await waitFor(() => server.commands.length === 2 * n - 1, 'add a point light')
    await compiled()
    await saved(page)
    await focusEditor(page)
    await page.keyboard.press(`${modKey}+KeyZ`)
    await waitFor(() => server.commands.length === 2 * n, 'undo')
    await saved(page)
    await shading(page, '白模')
    // Past the second after which an unused material is freed (materials/instances.ts).
    await sleep(1500)
    await shading(page, '最终渲染')
    await compiled()
    await settledShot(page, box)
  }
  await round(1)
  const settled = await memory()
  await round(2)
  await round(3)
  assert.deepEqual(await memory(), settled, 'the same resources after two more rounds')
  assert.deepEqual(errors, [])
  await context.close()
})

// scene-area-light AC-S2-6: an area light added, made to cast and taken out again (undone) leaves the viewport's
// device as it was: its cube map and its filter's pipelines go with it (lesson three-info-memory-leak-trace).
await check('area light: adding one, making it cast and undoing both leave nothing behind (AC-S2-6)', async () => {
  const server = new SceneServer()
  seed(server, [boxOf('post', 6, { position: [0, 0, 0] }, { width: 0.4, height: 1.5, depth: 0.4 })])
  const { context, page, errors } = await open(server)
  const { x, y, box } = await viewportCenter(page)
  const compiled = () => waitFor(async () => (await page.evaluate(() => window.__sceneGPU.compiling)) === 0, 'compiled', 60_000)
  await shading(page, '最终渲染')
  await compiled()
  const memory = () =>
    page.evaluate(() => {
      const { textures, renderTargets, uniformBuffers, programs } = [...window.__sceneGPU.live].filter((h) => h.role === 'viewport').at(-1).info.memory
      return { textures, renderTargets, uniformBuffers, programs }
    })
  const round = async (n) => {
    await page.mouse.move(x, y)
    await page.keyboard.press('Shift+KeyA')
    await page.getByRole('menuitem', { name: '面光源', exact: true }).click()
    await waitFor(() => server.commands.length === 4 * n - 3, 'add an area light')
    await compiled()
    await saved(page)
    await page.getByLabel('投射阴影').check()
    await waitFor(() => server.commands.length === 4 * n - 2, 'make it cast')
    await compiled()
    await settledShot(page, box)
    await saved(page)
    await focusEditor(page)
    await page.keyboard.press(`${modKey}+KeyZ`)
    await waitFor(() => server.commands.length === 4 * n - 1, 'undo the shadow')
    await saved(page)
    await page.keyboard.press(`${modKey}+KeyZ`)
    await waitFor(() => server.commands.length === 4 * n && !server.scene.objects.some((o) => o.light), 'undo the light')
    await saved(page)
    await shading(page, '白模')
    // Past the second after which an unused material is freed (materials/instances.ts).
    await sleep(1500)
    await shading(page, '最终渲染')
    await compiled()
    await settledShot(page, box)
  }
  await round(1)
  const settled = await memory()
  await round(2)
  await round(3)
  const now = await memory()
  console.log(`AC-S2-6 an area light added and undone three times: ${JSON.stringify(settled)} → ${JSON.stringify(now)}`)
  assert.deepEqual(now, settled, 'the same resources after two more rounds')
  assert.deepEqual(errors, [])
  await context.close()
})

await check('AC-5: with nothing selected the environment shows; the sun at 5° lengthens rendered shadows and turns the sky to dusk, clay stays; Cmd+Z', async () => {
  const server = new SceneServer()
  const post = gid('post')
  seed(server, [boxOf('post', 5, { position: [0, 0, 0] }, { width: 0.4, height: 1.5, depth: 0.4 })])
  const { context, page, errors } = await open(server)
  const { box } = await viewportCenter(page)
  await page.getByLabel('环境', { exact: true }).waitFor()
  const show = async (visible) => {
    server.external([{ op: 'update_objects', updates: [{ object_id: post, visible }] }])
    await page.evaluate(() => window.__invalidate())
    await sleep(600)
  }
  /** The post and its shadow: what hiding the post changes. */
  const footprint = async (name) => {
    const standing = await settledShot(page, box)
    await shot(page, `c5-sun-${name}`)
    await show(false)
    const gone = await settledShot(page, box)
    await show(true)
    return solidDiff(page, standing, gone, 12)
  }
  const skyBand = { x: box.x, y: box.y + 4, width: box.width, height: 30 }
  const warmth = async () => {
    const band = await lumaStats(page, await settledShot(page, skyBand))
    return band.r / Math.max(1, band.b)
  }
  const clayNoon = await settledShot(page, box)
  await shading(page, '最终渲染')
  const noonLit = await footprint('35-lit')
  const noonSky = await warmth()
  // Set in clay, where the environment tab still edits it.
  await shading(page, '白模')
  const elevation = page.getByRole('spinbutton', { name: '太阳高度（°）' })
  await elevation.fill('5')
  await elevation.press('Enter')
  await waitFor(() => server.scene.environment.sky.sun_elevation_deg === 5, 'the sun goes down')
  assert.deepEqual(server.scene.environment, { sky: { kind: 'procedural', sun_elevation_deg: 5, sun_azimuth_deg: 135, turbidity: 3 }, ambient: { color: '#ffffff', intensity: 0.4 }, fog: null }, 'only the elevation changes')
  assert.deepEqual(server.commands.at(-1).payload.operations.map((o) => o.op), ['set_environment'])
  // Solid areas only: the grid's thin lines are a helper and may differ once the view has been rendered.
  const clayDusk = await solidDiff(page, clayNoon, await settledShot(page, box), 6)
  assert.equal(clayDusk, 0, `clay stays: the studio light does not follow the sun (${(clayDusk * 100).toFixed(3)}% off)`)
  await shading(page, '最终渲染')
  const duskLit = await footprint('5-lit')
  assert.ok(duskLit > noonLit * 1.5, `a longer rendered shadow (${(noonLit * 100).toFixed(2)}% → ${(duskLit * 100).toFixed(2)}% of the view)`)
  const duskSky = await warmth()
  assert.ok(duskSky > noonSky * 1.3, `a dusk sky (red/blue ${noonSky.toFixed(2)} → ${duskSky.toFixed(2)})`)
  await shading(page, '白模')
  await saved(page)
  await focusEditor(page)
  await page.keyboard.press(`${modKey}+KeyZ`)
  await waitFor(() => server.scene.environment.sky.sun_elevation_deg === 35, 'undo')
  await saved(page)
  assert.deepEqual(errors, [])
  await context.close()
})

await check('AC-5: a colour sky and fog show as set', async () => {
  const server = new SceneServer()
  seed(server, [boxOf('post', 5, { position: [0, 0, 0] }, { width: 0.4, height: 1.5, depth: 0.4 })])
  const { context, page, errors } = await open(server)
  const { box } = await viewportCenter(page)
  await page.getByLabel('天空类型').selectOption('color')
  await waitFor(() => server.scene.environment.sky.kind === 'color', 'a colour sky')
  assert.deepEqual(server.scene.environment.sky, { kind: 'color', color: '#a7b6c6' }, 'only the colour sky\'s fields')
  await page.getByLabel('天空颜色').fill('#2050c0')
  await waitFor(() => server.scene.environment.sky.color === '#2050c0', 'sky colour')
  await shading(page, '最终渲染')
  const clear = await settledShot(page, box)
  await page.getByLabel('雾', { exact: true }).check()
  await waitFor(() => !!server.scene.environment.fog, 'fog on')
  const near = page.getByRole('spinbutton', { name: '起始（m）' })
  await near.fill('1')
  await near.press('Enter')
  const far = page.getByRole('spinbutton', { name: '结束（m）' })
  await far.fill('12')
  await far.press('Enter')
  await waitFor(() => server.scene.environment.fog?.far === 12 && server.scene.environment.fog.near === 1, 'fog range')
  const foggy = await settledShot(page, box)
  await shot(page, 'c5-fog')
  const diff = await pixelDiff(page, clear, foggy)
  assert.ok(diff > 0.2, `the ground fades into fog (${(diff * 100).toFixed(1)}% differ)`)
  // Level with the horizon, the sky fills the top of the view; fog leaves the background alone.
  await page.keyboard.press('Digit1')
  const sky = { x: box.x, y: box.y + 10, width: box.width, height: 40 }
  const top = await lumaStats(page, await settledShot(page, sky))
  assert.ok(top.b > top.r + 60, `the sky is the colour set (rgb ${top.r.toFixed(0)}, ${top.g.toFixed(0)}, ${top.b.toFixed(0)})`)
  // Clay draws the studio's neutral background instead.
  await shading(page, '白模')
  const studio = await lumaStats(page, await settledShot(page, sky))
  assert.ok(Math.abs(studio.r - studio.b) < 20, `clay: a neutral background, not the sky (rgb ${studio.r.toFixed(0)}, ${studio.g.toFixed(0)}, ${studio.b.toFixed(0)})`)
  assert.deepEqual(errors, [])
  await context.close()
})

await check('AC-5: pulled far back, the procedural sky still fills the view', async () => {
  // Over 2 km out, and an orthographic view some 25 km across: the sky's box
  // used to stay 1000 across at the origin, and outside it only its far side
  // showed, a square in the dark.
  const views = { perspective: { position: [1500, -1500, 400], target: [0, 0, 0], ortho: false, zoom: 1 }, ortho: { position: [7, -9, 7], target: [0, 0, 0.5], ortho: true, zoom: 0.05 } }
  for (const [name, camera] of Object.entries(views)) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 820 } })
    await context.addInitScript(([key, view]) => localStorage.setItem(key, JSON.stringify(view)), [`creative-scene-view:qa-account:${DOC}`, { camera, selection: { selected: [], active: null }, tool: 'box', toolbar: true, sidebar: true, history: false }])
    const server = new SceneServer()
    seed(server, [boxOf('post', 5, { position: [0, 0, 0] }, { width: 0.4, height: 1.5, depth: 0.4 })])
    const { page, errors } = await open(server, { context })
    const { box } = await viewportCenter(page)
    const corners = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([u, v]) => ({ x: box.x + 4 + u * (box.width - 48), y: box.y + 4 + v * (box.height - 48), width: 40, height: 40 }))
    // Clay has the studio's background and no sky.
    for (const mode of ['最终渲染']) {
      await shading(page, mode)
      await shot(page, `c5-far-sky-${name}-${mode}`)
      for (const corner of corners) {
        const { r, g, b } = await lumaStats(page, await settledShot(page, corner))
        assert.ok(r + g + b > 60, `${name} ${mode}: sky at (${corner.x - box.x}, ${corner.y - box.y}), not the dark backdrop (rgb ${r.toFixed(0)}, ${g.toFixed(0)}, ${b.toFixed(0)})`)
      }
    }
    assert.deepEqual(errors, [])
    await context.close()
  }
})

await check('AC-5: exposure +2 brightens the rendered view of a room lit by two wall lights, not the clay', async () => {
  const server = new SceneServer()
  server.scene.environment = structuredClone(night)
  server.scene.render.exposure_ev = 0
  seed(server, [
    boxOf('wall', 5, { position: [0, 0, -1.5] }, { width: 6, height: 3, depth: 0.2 }),
    { id: gid('lampa'), kind: 'light', name: '壁灯 A', order: 6, transform: { ...identity(), position: [-1.5, 2, -1.2] }, light: { type: 'point', color: '#ffd2a0', intensity: 40, cast_shadow: false, distance: 0, decay: 2 } },
    { id: gid('lampb'), kind: 'light', name: '壁灯 B', order: 7, transform: { ...identity(), position: [1.5, 2, -1.2] }, light: { type: 'point', color: '#ffd2a0', intensity: 40, cast_shadow: false, distance: 0, decay: 2 } },
  ])
  const { context, page, errors } = await open(server)
  const { box } = await viewportCenter(page)
  const clayBefore = await settledShot(page, box)
  await shot(page, 'c5-room-clay')
  await shading(page, '最终渲染')
  const before = await lumaStats(page, await settledShot(page, box))
  // The exposure is on the render tab (R2).
  await page.getByRole('tablist', { name: '属性' }).getByRole('tab', { name: '渲染' }).click()
  const ev = page.getByRole('spinbutton', { name: '曝光补偿（EV）' })
  await ev.fill('2')
  await ev.press('Enter')
  await waitFor(() => server.scene.render.exposure_ev === 2, 'exposure')
  assert.deepEqual(server.commands.at(-1).payload.operations, [{ op: 'set_render', render: { exposure_ev: 2 } }], 'only the exposure is written')
  assert.equal(server.scene.render.mode, 'clay', 'the mode stays')
  const after = await lumaStats(page, await settledShot(page, box))
  assert.ok(after.mean > before.mean * 1.3, `brighter (${before.mean.toFixed(1)} → ${after.mean.toFixed(1)})`)
  await shading(page, '白模')
  const clayAfter = await settledShot(page, box)
  await shot(page, 'c5-room-clay-after')
  const clay = await pixelDiff(page, clayBefore, clayAfter)
  // An exposure leaking into the clay would change nearly every pixel; far grid lines flicker a little.
  assert.ok(clay < 0.005, `the clay does not change (${(clay * 100).toFixed(3)}% differ)`)
  assert.deepEqual(errors, [])
  await context.close()
})

// --- R2 AC-R2-1: the render tab ------------------------------------------------------

await check('render tab: renderer, output resolution, exposure and backend; path tracing planned; selecting shows the object and clearing goes back', async () => {
  const server = new SceneServer()
  seed(server, [boxOf('post', 5, { position: [0, 0, 0] }, { width: 0.4, height: 1.5, depth: 0.4 })])
  const { context, page, errors } = await open(server)
  const tabs = page.getByRole('tablist', { name: '属性' })
  const tab = (name) => tabs.getByRole('tab', { name, exact: true })
  const selectedTab = async () => (await tabs.getByRole('tab', { selected: true }).textContent())?.trim()
  assert.deepEqual(await tabs.getByRole('tab').allTextContents(), ['渲染', '环境', '物件'], 'Blender’s order')
  assert.equal(await selectedTab(), '环境', 'nothing selected: the environment, as before')
  assert.equal(await page.getByRole('spinbutton', { name: '曝光补偿（EV）' }).count(), 0, 'the exposure left the environment tab')

  await tab('渲染').click()
  const engine = page.getByRole('combobox', { name: '渲染器' })
  assert.equal(await engine.inputValue(), 'workbench')
  const planned = engine.locator('option', { hasText: '路径追踪 · 规划中' })
  assert.equal(await planned.count(), 1)
  assert.ok(await planned.evaluate((o) => o.disabled), 'path tracing is shown, not selectable')
  const resolution = page.getByRole('group', { name: '输出分辨率' })
  assert.deepEqual(await resolution.getByRole('button').allTextContents(), ['1K', '2K', '4K', '8K'])
  assert.equal(await resolution.getByRole('button', { name: '2K' }).getAttribute('aria-pressed'), 'true')
  await page.getByText('导出图长边 2048 px').waitFor()
  // SwiftShader has no WebGPU adapter: the WebGL2 backend.
  await waitFor(async () => (await page.locator('output[aria-label="渲染后端"]').textContent()) === '兼容模式', 'the backend shown')

  await engine.selectOption('realtime_gi')
  await waitFor(() => server.scene.render.engine === 'realtime_gi', 'renderer written')
  assert.deepEqual(server.commands.at(-1).payload.operations, [{ op: 'set_render', render: { engine: 'realtime_gi' } }], 'only the renderer is written')
  await page.getByText(/只计算画面里可见的表面/).waitFor()
  await resolution.getByRole('button', { name: '8K' }).click()
  await waitFor(() => server.scene.render.resolution === '8k', 'resolution written')
  assert.deepEqual(server.commands.at(-1).payload.operations, [{ op: 'set_render', render: { resolution: '8k' } }])
  await page.getByText('导出图长边 8192 px').waitFor()
  await page.getByText(/8K 实时 GI 的材质光照每张约需一分钟以上/).waitFor()
  await shot(page, 'r2-render-tab')
  await saved(page)
  await focusEditor(page)
  await page.keyboard.press(`${modKey}+KeyZ`)
  await waitFor(() => server.scene.render.resolution === '2k', 'undo the resolution')
  assert.equal(server.scene.render.engine, 'realtime_gi', 'one step at a time')
  await saved(page)

  // Selecting shows the object; clearing goes back to the render tab stayed on.
  await page.getByRole('treeitem', { name: /post/ }).click()
  await waitFor(async () => (await selectedTab()) === '物件', 'the object tab on selecting')
  await focusEditor(page)
  await page.keyboard.press('Alt+KeyA')
  await waitFor(async () => (await selectedTab()) === '渲染', 'back to the render tab')
  // A tab picked by hand stays while the selection holds, and clearing from it leaves it.
  await page.getByRole('treeitem', { name: /post/ }).click()
  await waitFor(async () => (await selectedTab()) === '物件', 'the object tab again')
  await tab('环境').click()
  await focusEditor(page)
  await page.keyboard.press('Alt+KeyA')
  await sleep(200)
  assert.equal(await selectedTab(), '环境')
  await tab('物件').click()
  await page.getByText('选中物件后在这里调整').waitFor()

  // A revision from the history: every tab shows, read only.
  await page.getByRole('button', { name: '历史' }).click()
  const panel = page.getByRole('complementary', { name: '历史版本' })
  await waitFor(async () => (await panel.locator('li').count()) >= 1, 'history items')
  await panel.locator('li button').last().click()
  await page.getByText(/正在预览第 1 版/).first().waitFor()
  await tab('渲染').click()
  assert.ok(await page.getByRole('combobox', { name: '渲染器' }).isDisabled(), 'read only in a preview')
  assert.ok(await page.getByRole('group', { name: '输出分辨率' }).getByRole('button', { name: '4K' }).isDisabled())
  assert.deepEqual(errors, [])
  await context.close()
})

// --- AC-6 lit export ------------------------------------------------------------

/** A picture as a grid of block means (RGB, 0–255), cols × rows; clip insets each side by a share. */
async function blocks(page, png, cols, rows, inset = 0) {
  return page.evaluate(async ([src, cols, rows, inset]) => {
    const img = await new Promise((resolve) => { const i = new Image(); i.onload = () => resolve(i); i.src = src })
    const c = document.createElement('canvas')
    c.width = img.width
    c.height = img.height
    const x = c.getContext('2d')
    x.drawImage(img, 0, 0)
    const p = x.getImageData(0, 0, c.width, c.height).data
    const x0 = Math.round(c.width * inset), y0 = Math.round(c.height * inset)
    const w = c.width - 2 * x0, h = c.height - 2 * y0
    const out = new Float64Array(cols * rows * 3)
    const n = new Float64Array(cols * rows)
    for (let y = 0; y < h; y++) for (let xx = 0; xx < w; xx++) {
      const b = Math.min(rows - 1, Math.floor((y * rows) / h)) * cols + Math.min(cols - 1, Math.floor((xx * cols) / w))
      const i = ((y + y0) * c.width + xx + x0) * 4
      out[b * 3] += p[i]
      out[b * 3 + 1] += p[i + 1]
      out[b * 3 + 2] += p[i + 2]
      n[b]++
    }
    return Array.from(out, (v, i) => v / n[Math.floor(i / 3)])
  }, [`data:image/png;base64,${png.toString('base64')}`, cols, rows, inset])
}
const meanAbs = (a, b) => a.reduce((sum, v, i) => sum + Math.abs(v - b[i]), 0) / a.length

await check('AC-6: in the rendered view the dialog ticks all three passes; 3 cameras give 9 images, and lit matches the camera view', async () => {
  const { server, a, b } = exportScene(false)
  const c = objectID('camc')
  const lamp = objectID('lamp')
  server.scene.render.exposure_ev = 1
  server.external([
    { op: 'add_objects', objects: [
      cameraObject(c, '机位 C', 6, { focal_mm: 28 }, [-5, 2, 7]),
      { id: lamp, kind: 'light', name: '灯', parent_id: null, order: 7, transform: { ...identity(), position: [1.5, 2, 1.5] }, visible: true, locked: false, light: { type: 'point', color: '#ffb070', intensity: 30, cast_shadow: true } },
    ] },
    { op: 'update_objects', updates: [
      { object_id: objectID('near'), material_slots: { main: { preset: 'stone_brick@1', params: {} } } },
      { object_id: objectID('far'), material_slots: { main: { preset: 'paint@1', params: { color: '#3060a0' } } } },
    ] },
  ])
  const { context, page, errors } = await open(server, { query: '?export=1' })
  await shading(page, '最终渲染')
  await page.getByRole('button', { name: '导出' }).first().click()
  const dialog = page.getByRole('dialog', { name: '导出分镜' })
  await dialog.waitFor()
  for (const name of ['白模（clay）', '线稿', '材质光照']) assert.ok(await dialog.getByLabel(name).isChecked(), `${name} ticked`)
  assert.match(await dialog.textContent(), /共 9 张/)
  await dialog.getByRole('button', { name: '导出' }).click()
  await waitFor(() => server.exports.length === 1, 'export submitted', 180_000)
  await dialog.getByText('已成功导出 9 张分镜图到画布').waitFor()
  await dialog.getByRole('button', { name: '留在编辑器' }).click()
  await dialog.waitFor({ state: 'detached' })
  const shots = server.exports[0].payload.shots.map((s) => ({ camera: s.camera_object_id, images: s.images.map((img) => ({ pass: img.pass, png: server.uploadBytes.get(img.upload_id) })) }))
  assert.deepEqual(shots.map((s) => [s.camera, s.images.map((i) => i.pass)]), [a, b, c].map((id) => [id, ['clay', 'line', 'lit']]))
  const [clay, , lit] = shots[0].images.map((i) => i.png)
  assert.deepEqual(pngSize(lit), { width: 2048, height: 1365 })
  if (process.env.SCENE_E2E_SHOTS) for (const [name, png] of [['clay', clay], ['lit', lit]]) await writeFile(`${process.env.SCENE_E2E_SHOTS}/c5-export-${name}.png`, png)

  // Through camera A in the rendered view: the same picture, smaller.
  await page.getByRole('treeitem', { name: /机位 A/ }).click()
  await page.keyboard.press('Digit0')
  const frame = page.locator('.cc-scene-camframe')
  await frame.waitFor()
  const fb = await frame.boundingBox()
  const view = await settledShot(page, fb)
  await shot(page, 'c5-camera-view-lit')
  const [cols, rows] = [24, 16]
  const want = await blocks(page, view, cols, rows, 0.03)
  const fromLit = meanAbs(await blocks(page, lit, cols, rows, 0.03), want)
  const fromClay = meanAbs(await blocks(page, clay, cols, rows, 0.03), want)
  console.log(`lit export vs camera view: ${fromLit.toFixed(1)}; clay export vs camera view: ${fromClay.toFixed(1)}`)
  assert.ok(fromLit < 8, `the lit export looks like the rendered camera view (mean difference ${fromLit.toFixed(1)})`)
  assert.ok(fromClay > fromLit * 2, `and unlike the clay export (${fromClay.toFixed(1)})`)
  assert.deepEqual(errors, [])
  await context.close()
})

// --- scene-face-materials 6.1: face assignments end to end ------------------

// scene-face-materials 6.1 (Epic AC-5): what a parameter change keeps. The fingerprints are the template GLB's and arch@1's at its defaults.
const archDefaults = { width: 2, height: 3, depth: 0.5, opening_width: 1.2, opening_height: 2.2 }
const templateMeshes = {
  base: { path: [['', 0], ['part:base', 0]], primitive: 0, topology: 't1-e690ec2cb6f45eb6' },
  shaft: { path: [['', 0], ['part:shaft', 0]], primitive: 0, topology: 't1-a3d71383dd3c20c1' },
}

await check('AC-5 faces: an arch keeps them on 厚 and loses them on 门洞宽; a model keeps them on 高度, and on 柱身 loses only the shaft’s, saying how many', async () => {
  const server = new SceneServer()
  const arch = objectID('arch')
  server.external([{ op: 'add_objects', objects: [{ ...boxObject(arch, '拱门', -3, 1), primitive: { builtin: 'arch@1', params: archDefaults,
    faces: { meshes: [{ path: [['', 0]], primitive: 0, topology: 't1-8e37bb2ca4ae4e34', assign: { face_1: [[0, 6]] } }] } } }] }])
  const rev = server.seedModel()
  server.models.get(rev).faces = { meshes: [
    { ...templateMeshes.base, assign: { face_1: [[0, 4]] } },
    { ...templateMeshes.shaft, assign: { face_1: [[0, 8]] } },
  ] }
  const pillar = objectID('pillar')
  server.seedInstance(pillar, rev, 0, '柱')
  const { context, page, errors } = await open(server)
  const status = (text) => page.getByText(text).waitFor({ timeout: 20_000 })
  const field = async (label, value) => {
    const input = page.getByLabel(label, { exact: true })
    await input.fill(value)
    await input.press('Enter')
  }

  // The arch: 厚 is not in its topology rule, 门洞宽 is.
  await page.getByRole('treeitem', { name: /拱门/ }).click()
  await field('厚（m）', '0.8')
  await waitFor(() => server.commands.length === 1, 'the depth change')
  assert.equal(server.commands[0].payload.operations[0].updates[0].primitive.faces, undefined, '厚 leaves the faces alone')
  assert.deepEqual(server.object(arch).primitive.faces.meshes[0].assign, { face_1: [[0, 6]] })
  await saved(page)
  await field('门洞宽（m）', '1.4')
  await waitFor(() => server.commands.length === 2, 'the opening change')
  assert.equal(server.commands[1].payload.operations[0].updates[0].primitive.faces, null, 'in the same update')
  assert.equal(server.object(arch).primitive.faces ?? null, null)
  await status('参数改变了面的划分，这个基础体的面分配已清空，撤销可以找回')
  await saved(page)

  // The model: 高度 moves the vertices only; a square shaft is another mesh, the base the same.
  await page.getByRole('treeitem', { name: /^柱/ }).click()
  await field('高度（m）', '4')
  await waitFor(() => server.commands.length === 3, 'the height rebake', 30_000)
  const tall = server.commands[2].payload.operations[0]
  assert.equal(tall.op, 'commit_model')
  assert.deepEqual(tall.faces.meshes.map((m) => m.path[1][0]), ['part:base', 'part:shaft'], '高度 keeps both')
  await saved(page)
  await page.getByRole('combobox', { name: /^柱身/ }).selectOption('square')
  await waitFor(() => server.commands.length === 4, 'the shaft rebake', 30_000)
  const square = server.commands[3].payload.operations[0]
  assert.deepEqual(square.faces.meshes, [{ ...templateMeshes.base, assign: { face_1: [[0, 4]] } }], 'the base kept, the shaft dropped')
  await status('网格变了，face_1 的 8 个三角形的面分配已失效，撤销可以找回')
  await saved(page)
  assert.deepEqual(errors, [])
  await context.close()
})

/** The share of an image's pixels in red paint (PNG or JPEG), inside the fractions [x0, y0, x1, y1]. */
async function redShare(page, bytes, rect = [0, 0, 1, 1]) {
  return page.evaluate(async ([src, rect]) => {
    const bitmap = await createImageBitmap(await (await fetch(src)).blob())
    const c = new OffscreenCanvas(bitmap.width, bitmap.height)
    const g = c.getContext('2d')
    g.drawImage(bitmap, 0, 0)
    const [x0, y0, x1, y1] = [rect[0] * c.width, rect[1] * c.height, rect[2] * c.width, rect[3] * c.height].map(Math.round)
    const p = g.getImageData(x0, y0, x1 - x0, y1 - y0).data
    let n = 0
    for (let k = 0; k < p.length; k += 4) if (p[k] > p[k + 1] + 50 && p[k] > p[k + 2] + 50) n++
    return n / (p.length / 4)
  }, [`data:image/png;base64,${bytes.toString('base64')}`, rect])
}

const greyPaint = { preset: 'paint@1', params: { color: '#808080', roughness: 0.6, metalness: 0 } }
const redPaint = { preset: 'paint@1', params: { color: '#c03030', roughness: 0.6, metalness: 0 } }

/** Each block's share of pixels in red paint, cols × rows over the whole picture (PNG or JPEG). */
async function redBlocks(page, bytes, cols, rows) {
  return page.evaluate(async ([src, cols, rows]) => {
    const bitmap = await createImageBitmap(await (await fetch(src)).blob())
    const c = new OffscreenCanvas(bitmap.width, bitmap.height)
    const g = c.getContext('2d')
    g.drawImage(bitmap, 0, 0)
    const p = g.getImageData(0, 0, c.width, c.height).data
    const red = new Float64Array(cols * rows)
    const n = new Float64Array(cols * rows)
    for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
      const b = Math.floor((y * rows) / c.height) * cols + Math.floor((x * cols) / c.width)
      const i = (y * c.width + x) * 4
      if (p[i] > p[i + 1] + 50 && p[i] > p[i + 2] + 50) red[b]++
      n[b]++
    }
    return Array.from(red, (v, b) => v / n[b])
  }, [`data:image/png;base64,${bytes.toString('base64')}`, cols, rows])
}
/** How far two pictures agree on where red is: blocks red in both over blocks red in either. */
const redOverlap = (a, b, at = 0.3) => {
  let both = 0
  let either = 0
  for (let i = 0; i < a.length; i++) {
    if (a[i] > at && b[i] > at) both++
    if (a[i] > at || b[i] > at) either++
  }
  return either ? both / either : 0
}

await check('AC-4 faces: the same split in material preview, the rendered view, render_view lit, the lit export and the asset thumbnail', async () => {
  const server = new SceneServer()
  const box = objectID('fbox')
  const cam = objectID('fcam')
  // The box's +X and +Z sides, the pillar's shaft: face_1 in red; the rest grey or stone.
  server.external([{ op: 'add_objects', objects: [
    { ...boxObject(box, '分面方块', -1.2, 1), transform: { ...identity(), position: [-1.2, 0, 0], rotation: [0, 0.2588190451, 0, 0.9659258263] },
      primitive: { builtin: 'box@1', faces: { meshes: [{ path: [['', 0]], primitive: 0, topology: 't1-e690ec2cb6f45eb6', assign: { face_1: [[0, 2], [8, 10]] } }] } },
      material_slots: { main: greyPaint, face_1: redPaint } },
    cameraObject(cam, '机位 F', 2, { focal_mm: 35 }, [0, 1.5, 6]),
  ] }])
  const rev = server.seedModel()
  server.models.get(rev).faces = { meshes: [{ ...templateMeshes.shaft, assign: { face_1: [[0, 128]] } }] }
  const pillar = objectID('fpillar')
  server.seedInstance(pillar, rev, 1.2, '分面柱', { stone: greyPaint, face_1: redPaint })
  const { context, page, errors } = await open(server, { query: '?host=1&export=1&library=1' })
  const [cols, rows] = [30, 20]
  const pictures = {}

  // Through the camera in the viewport, both looks with materials.
  await page.getByRole('treeitem', { name: /机位 F/ }).click()
  await page.keyboard.press('Digit0')
  const frame = page.locator('.cc-scene-camframe')
  await frame.waitFor()
  for (const look of ['材质预览', '最终渲染']) {
    await shading(page, look)
    await sleep(800)
    pictures[look] = await settledShot(page, await frame.boundingBox())
  }

  // The lit export of that camera.
  await page.getByRole('button', { name: '导出' }).first().click()
  const dialog = page.getByRole('dialog', { name: '导出分镜' })
  await dialog.waitFor()
  for (const name of ['白模（clay）', '线稿']) if (await dialog.getByLabel(name).isChecked()) await dialog.getByLabel(name).uncheck()
  await dialog.getByLabel('材质光照').check()
  await dialog.getByRole('button', { name: '导出' }).click()
  await waitFor(() => server.exports.length === 1, 'export submitted', 180_000)
  await dialog.getByRole('button', { name: '留在编辑器' }).click()
  await dialog.waitFor({ state: 'detached' })
  const lit = server.exports[0].payload.shots.find((x) => x.camera_object_id === cam).images.find((i) => i.pass === 'lit')
  pictures.export = server.uploadBytes.get(lit.upload_id)

  // render_view lit from the same camera, as the assistant asks for it.
  await waitFor(() => server.claims.length > 0, 'the page claims', 10_000)
  server.claimable = [{ id: 'csj_faces', document_id: DOC, kind: 'render_view', request: { camera_object_id: cam, mode: 'lit' }, attempt: 0, claim_token: 'tok_faces', lease_until: '2100-01-01T00:00:00Z', deadline: '2100-01-01T00:00:00Z' }]
  await page.evaluate(() => window.__invalidate())
  await waitFor(() => server.completes.some((c) => c.id === 'csj_faces'), 'render_view done', 120_000)
  const done = server.completes.find((c) => c.id === 'csj_faces').payload
  assert.equal(done.outcome, 'succeeded')
  pictures.render_view = server.uploadBytes.get(done.render.image_upload_id)

  if (process.env.SCENE_E2E_SHOTS) for (const [name, bytes] of Object.entries(pictures)) await writeFile(`${process.env.SCENE_E2E_SHOTS}/faces-ac4-${name}.png`, bytes)
  const want = await redBlocks(page, pictures['材质预览'], cols, rows)
  assert.ok(want.filter((v) => v > 0.3).length >= 12, 'face_1 shows in material preview')
  // The box's left side and the pillar's top and foot are not face_1.
  for (const [name, bytes] of Object.entries(pictures)) {
    const overlap = redOverlap(want, await redBlocks(page, bytes, cols, rows))
    console.log(`  red where material preview has it, ${name}: ${overlap.toFixed(2)}`)
    if (name !== '材质预览') assert.ok(overlap > 0.7, `${name} splits the slots as material preview does (${overlap.toFixed(2)})`)
  }

  // The asset thumbnail of the pillar.
  await page.getByRole('treeitem', { name: /分面柱/ }).click()
  await page.getByRole('button', { name: '存入资产库…' }).click()
  const save = page.getByRole('dialog', { name: '存入个人资产库' })
  await save.getByRole('button', { name: '存入', exact: true }).click()
  await save.waitFor({ state: 'detached', timeout: 60_000 })
  const thumbnail = server.uploadBytes.get(server.saves[0].payload.thumbnail_upload_id)
  if (process.env.SCENE_E2E_SHOTS) await writeFile(`${process.env.SCENE_E2E_SHOTS}/faces-ac4-thumbnail.png`, thumbnail)
  assert.ok((await redShare(page, thumbnail)) > 0.01, 'the thumbnail draws the shaft in face_1\'s paint')
  assert.ok((await redShare(page, thumbnail, [0, 0, 1, 0.12])) < 0.002 && (await redShare(page, thumbnail, [0, 0.88, 1, 1])) < 0.002, 'and its capital and base not')
  assert.deepEqual(errors, [])
  await context.close()
})

await check('AC-8 faces: saved to the library with its faces, the thumbnail split as the scene; put in another scene the same; assigning there leaves the asset and the first scene alone', async () => {
  const server = new SceneServer()
  const rev = server.seedModel()
  const faces = { meshes: [{ ...templateMeshes.shaft, assign: { face_1: [[0, 128]] } }] }
  server.models.get(rev).faces = faces
  const materials = { stone: greyPaint, face_1: redPaint }
  const pillar = objectID('pillar')
  server.seedInstance(pillar, rev, 0, '柱', materials)
  let { context, page, errors } = await open(server, { query: '?library=1' })
  await page.getByRole('treeitem', { name: /柱/ }).click()
  await page.getByRole('button', { name: '存入资产库…' }).click()
  const dialog = page.getByRole('dialog', { name: '存入个人资产库' })
  await dialog.getByRole('button', { name: '存入', exact: true }).click()
  await dialog.waitFor({ state: 'detached', timeout: 60_000 })
  await page.locator('#notice').filter({ hasText: '已存入资产库' }).waitFor()
  const copy = [...server.assets.values()][0].content_revision_id
  assert.deepEqual(server.models.get(copy).faces, faces, 'the copy keeps the faces')
  assert.deepEqual(server.models.get(copy).materials, materials, 'and face_1\'s material, a slot of the model')
  const thumbnail = server.uploadBytes.get(server.saves[0].payload.thumbnail_upload_id)
  if (process.env.SCENE_E2E_SHOTS) await writeFile(`${process.env.SCENE_E2E_SHOTS}/faces-asset-thumbnail.png`, thumbnail)
  assert.ok((await redShare(page, thumbnail)) > 0.01, 'the thumbnail draws the shaft in face_1\'s paint')
  assert.ok((await redShare(page, thumbnail, [0, 0, 1, 0.12])) < 0.002 && (await redShare(page, thumbnail, [0, 0.88, 1, 1])) < 0.002, 'and the capital and base in stone\'s')
  assert.deepEqual(errors, [])
  await context.close()

  // Another scene: the asset from the list, its faces and materials with it.
  const other = new SceneServer()
  other.models.set(copy, { ...server.models.get(copy), faces: structuredClone(faces) })
  other.listAsset(copy, '分面束柱')
  ;({ context, page, errors } = await open(other, { query: '?library=1' }))
  await page.keyboard.press('Shift+KeyA')
  await page.getByRole('menuitem', { name: '从资产库添加…' }).click()
  const card = page.locator('.cc-scene-assets').getByRole('option', { name: '分面束柱', exact: true }).first()
  await card.dblclick()
  await waitFor(() => other.commands.length === 1, 'place command')
  const placed = other.commands[0].payload.operations[0].objects[0]
  assert.deepEqual(placed.model, { content_revision_id: copy })
  assert.deepEqual(placed.material_slots, materials)
  await saved(page)
  // Placed, it is selected; the keys go back to the viewport.
  await page.locator('.cc-scene-editor canvas').hover()
  await page.keyboard.press('Period')
  await shading(page, '材质预览')
  await sleep(1500)
  const { x, y, box } = await viewportCenter(page)
  const view = await settledShot(page, box)
  await shot(page, 'faces-other-scene')
  assert.ok((await redShare(page, view)) > 0.01, 'the scene draws the shaft in face_1\'s paint')

  // Face edit there: the shaft back to stone is a revision of new content, not the asset's.
  await page.mouse.click(x, y)
  await chooseMode(page, 'edit')
  const hint = () => page.locator('.cc-scene-hint').textContent()
  await waitFor(async () => /单击选面片/.test(await hint()), 'face edit ready')
  await page.mouse.click(x, y)
  await waitFor(async () => /已选 \d+ 个三角形/.test(await hint()), 'a patch of the shaft')
  await page.getByLabel('槽位 stone').getByRole('button', { name: '指定' }).click()
  await waitFor(() => other.commands.length === 2, 'the assignment')
  const [derive] = other.commands[1].payload.operations
  assert.equal(derive.op, 'derive_model')
  assert.equal(derive.from_revision_id, copy)
  const derived = other.object(placed.id).model.content_revision_id
  assert.notEqual(other.models.get(derived).content_id, other.models.get(copy).content_id, 'a library copy is never continued')
  assert.deepEqual(other.models.get(copy).faces, faces, 'the asset keeps its faces')
  assert.deepEqual(server.models.get(rev).faces, faces, 'the first scene\'s model too')
  assert.equal(server.object(pillar).model.content_revision_id, rev)
  await saved(page)
  assert.deepEqual(errors, [])
  await context.close()
})

// --- W1 AC-W1-1: clay is the studio light, whatever the environment ------------

await check('W1 clay: the sun, the sky, fog, ambient and a shadowing lamp change neither the clay view nor clay exports; every camera is lit from the front', async () => {
  const server = new SceneServer()
  const front = objectID('front'), back = objectID('back'), lamp = objectID('lamp')
  server.external([{ op: 'add_objects', objects: [
    { ...boxObject(objectID('box'), '方块', 0, 1), primitive: { builtin: 'box@1', params: { width: 1.2, height: 1.2, depth: 1.2 } } },
    cameraObject(front, '前', 2, { focal_mm: 50 }, [0, 0.6, 6]),
    // Turned to look back along +Z, at the box's other side.
    { ...cameraObject(back, '后', 3, { focal_mm: 50 }, [0, 0.6, -6]), transform: { position: [0, 0.6, -6], rotation: [0, 1, 0, 0], scale: [1, 1, 1] } },
  ] }])
  const { context, page, errors } = await open(server, { query: '?export=1' })
  const { box } = await viewportCenter(page)
  await shading(page, '白模')
  const change = async (ops) => {
    server.external(ops)
    await page.evaluate(() => window.__invalidate())
    await sleep(600)
  }
  const environment = (patch) => [{ op: 'set_environment', environment: { ...server.scene.environment, ...patch } }]
  const exportClay = async () => {
    const n = server.exports.length
    await page.getByRole('button', { name: '导出' }).first().click()
    const dialog = page.getByRole('dialog', { name: '导出分镜' })
    await dialog.waitFor()
    await dialog.getByRole('button', { name: '导出' }).click()
    await waitFor(() => server.exports.length === n + 1, 'export submitted', 180_000)
    await dialog.getByRole('button', { name: '留在编辑器' }).click()
    await dialog.waitFor({ state: 'detached' })
    return server.exports.at(-1).payload.shots.map((s) => server.uploadBytes.get(s.images.find((i) => i.pass === 'clay').upload_id))
  }
  /** Pixels off by more than 2 in a channel; 0 is the same picture. */
  const off = async (a, b) => (await compareShots(page, a, b, 2)).over

  const view = await settledShot(page, box)
  const shots = await exportClay()
  const steps = [
    ['a low sun', environment({ sky: { kind: 'procedural', sun_elevation_deg: 5, sun_azimuth_deg: 250, turbidity: 3 } })],
    ['a solid sky', environment({ sky: { kind: 'color', color: '#3355ff' } })],
    ['fog', environment({ fog: { color: '#c0c8d0', near: 2, far: 12 } })],
    ['ambient', environment({ ambient: { color: '#ffb070', intensity: 1.5 } })],
  ]
  for (const [step, ops] of steps) {
    await change(ops)
    assert.equal(await off(view, await settledShot(page, box)), 0, `${step}: the clay view is the same`)
  }
  // Not compared in the viewport, which draws the lamp's icon.
  await change([{ op: 'add_objects', objects: [{ id: lamp, kind: 'light', name: '灯', parent_id: null, order: 4, transform: { ...identity(), position: [1.5, 2, 1.5] }, visible: true, locked: false, light: { type: 'point', color: '#ffb070', intensity: 60, cast_shadow: true } }] }])
  const after = await exportClay()
  for (const [i, png] of after.entries()) assert.equal(await off(shots[i], png), 0, `camera ${i}: the clay export is the same after all of it`)

  // Both cameras see the face towards them lit: the light turns with the view.
  const [a, b] = await Promise.all(after.map((png) => lumaStats(page, png)))
  const centre = await Promise.all(after.map((png) => page.evaluate(async (src) => {
    const i = new Image()
    await new Promise((resolve) => { i.onload = resolve; i.src = src })
    const c = document.createElement('canvas')
    c.width = i.width
    c.height = i.height
    const g = c.getContext('2d')
    g.drawImage(i, 0, 0)
    const p = g.getImageData(i.width >> 1, i.height >> 1, 1, 1).data
    return 0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2]
  }, `data:image/png;base64,${png.toString('base64')}`)))
  console.log(`clay box face, front ${centre[0].toFixed(0)}, back ${centre[1].toFixed(0)}; pictures ${a.mean.toFixed(0)}, ${b.mean.toFixed(0)}`)
  assert.ok(Math.abs(centre[0] - centre[1]) < 6, `the box faces both cameras alike: ${centre.map((v) => v.toFixed(0))}`)
  assert.ok(centre[0] > a.mean, 'the face towards the camera is lit')
  assert.deepEqual(errors, [])
  await context.close()
})

await check('W1 environment tab: outside the rendered view it says the environment shows there, and still edits', async () => {
  const server = new SceneServer()
  const { context, page, errors } = await open(server)
  await page.getByRole('tablist', { name: '属性' }).getByRole('tab', { name: '环境' }).click()
  const tab = page.getByRole('tabpanel', { name: '环境' })
  const hint = tab.getByText('环境在「最终渲染」里生效', { exact: true })
  for (const mode of ['白模', '材质预览', '线框']) {
    await shading(page, mode)
    await hint.waitFor()
  }
  await shading(page, '最终渲染')
  await hint.waitFor({ state: 'detached' })
  await shading(page, '白模')
  const elevation = tab.getByRole('spinbutton', { name: '太阳高度（°）' })
  await elevation.fill('20')
  await elevation.press('Enter')
  await waitFor(() => server.scene.environment.sky.sun_elevation_deg === 20, 'edited in clay')
  await saved(page)
  assert.deepEqual(errors, [])
  await context.close()
})

// --- 3.4 calibration: the reference scenes ----------------------------------

/** A yard: a white box, a concrete wall, a wooden crate and a metal ball on the ground. */
const yard = (server, sky) => {
  server.scene.environment = { sky, ambient: { color: '#ffffff', intensity: 0.4 }, fog: null }
  seed(server, [
    boxOf('white', 5, { position: [-1.5, 0, 0] }, { width: 1, height: 1, depth: 1 }),
    boxOf('wall', 6, { position: [0.5, 0, -2] }, { width: 4, height: 2.5, depth: 0.2 }, { preset: 'concrete@1', params: {} }),
    boxOf('crate', 7, { position: [1.2, 0, 0.5] }, { width: 0.8, height: 0.8, depth: 0.8 }, { preset: 'wood@1', params: {} }),
    { id: gid('ball'), kind: 'primitive', name: 'ball', order: 8, transform: { ...identity(), position: [0, 0, 1.5] }, primitive: { builtin: 'sphere@1', params: { radius: 0.4 } }, material_slots: { main: { preset: 'metal@1', params: { rust: 0 } } } },
  ])
}
/** A room 6 × 4 m, 3 m high, open towards the view, lit by two wall lights. */
const room = (server, intensity) => {
  server.scene.environment = { sky: { kind: 'color', color: '#0b0c0e' }, ambient: { color: '#ffffff', intensity: 0.4 }, fog: null }
  const wall = (name, order, position, size) => boxOf(name, order, { position }, { width: size[0], height: size[1], depth: size[2] }, { preset: 'plaster@1', params: {} })
  const lamp = (name, order, x) => ({ id: gid(name), kind: 'light', name, order, transform: { ...identity(), position: [x, 2, -1.75] }, light: { type: 'point', color: '#ffd9b0', intensity, cast_shadow: true, distance: 0, decay: 2 } })
  seed(server, [
    wall('back', 5, [0, 0, -2], [6, 3, 0.2]),
    wall('left', 6, [-3, 0, 0], [0.2, 3, 4]),
    wall('right', 7, [3, 0, 0], [0.2, 3, 4]),
    boxOf('sofa', 8, { position: [0, 0, -1] }, { width: 2, height: 0.8, depth: 0.9 }, { preset: 'fabric@1', params: {} }),
    boxOf('table', 9, { position: [0, 0, 0.5] }, { width: 1, height: 0.45, depth: 0.6 }, { preset: 'wood@1', params: {} }),
    lamp('lampa', 10, -1.8),
    lamp('lampb', 11, 1.8),
  ])
}

/** The calibration scenes' mean brightness before W1 (ACES Filmic, develop f48841a3, SwiftShader): AgX keeps each within 10% (AC-W1-3). */
const calibrationBeforeW1 = { noon: { all: 195, ground: 199 }, dusk: { all: 150, ground: 165 }, room: { all: 64, ground: 58 }, materials: { all: 183, ground: 191 } }

await check('calibration: noon at EV 0, dusk at +2, a room lit by two 40 cd lamps at 0 and the material board render in range', async () => {
  const cases = [
    { name: 'noon', ev: 0, setup: (s) => yard(s, { kind: 'procedural', sun_elevation_deg: 55, sun_azimuth_deg: 135, turbidity: 3 }) },
    { name: 'dusk', ev: 2, setup: (s) => yard(s, { kind: 'procedural', sun_elevation_deg: 5, sun_azimuth_deg: 135, turbidity: 3 }) },
    { name: 'room', ev: 0, setup: (s) => room(s, 40) },
    // R0's material board: 15 presets under a 45° procedural sky (scripts/fixtures/scene-reference).
    { name: 'materials', ev: 0, setup: (s) => referenceScene(s, 'materials') },
  ]
  const seen = {}
  for (const c of cases) {
    const server = new SceneServer()
    c.setup(server)
    server.scene.render.exposure_ev = c.ev
    const { context, page, errors } = await open(server)
    const { box } = await viewportCenter(page)
    await shading(page, '最终渲染')
    const all = await lumaStats(page, await settledShot(page, box), { level: 250 })
    await shot(page, `c5-calibration-${c.name}`)
    // The lower quarter is ground in the yard and the floor before the room.
    const ground = await lumaStats(page, await settledShot(page, { x: box.x, y: box.y + box.height * 0.75, width: box.width, height: box.height * 0.25 }))
    seen[c.name] = { all, ground }
    console.log(`${c.name} at EV ${c.ev}: mean ${all.mean.toFixed(0)}, clipped ${(all.bright * 100).toFixed(1)}%, ground ${ground.mean.toFixed(0)} (rgb ${[ground.r, ground.g, ground.b].map((v) => v.toFixed(0))})`)
    assert.deepEqual(errors, [])
    await context.close()
  }
  const { noon, dusk, room: lamps, materials } = seen
  for (const [name, before] of Object.entries(calibrationBeforeW1)) {
    for (const part of ['all', 'ground']) {
      const change = seen[name][part].mean / before[part] - 1
      assert.ok(Math.abs(change) <= 0.1, `${name} ${part}: ${seen[name][part].mean.toFixed(0)} against ${before[part]} before W1 (${(change * 100).toFixed(1)}%)`)
    }
  }
  assert.ok(noon.ground.mean > 175 && noon.ground.mean < 220, 'sunlit light ground is bright, not blown')
  assert.ok(Math.abs(noon.ground.r - noon.ground.b) < 12, 'daylight is neutral')
  assert.ok(noon.all.bright < 0.01 && dusk.all.bright < 0.01, 'nothing clips outdoors')
  assert.ok(dusk.ground.mean > 130 && dusk.ground.mean < 200, 'dusk at +2 is a little darker than noon')
  assert.ok(dusk.ground.r - dusk.ground.b > 15, 'dusk light is warm')
  assert.ok(lamps.all.mean > 40 && lamps.all.mean < 110 && lamps.all.bright < 0.02, 'the lamps light the room without blowing it out')
  assert.ok(materials.all.bright < 0.01, 'the material board does not clip')
})

// --- WebGPU renderer R0: the reference scenes and their WebGL baseline -----------

const referenceNames = ['noon', 'dusk', 'room', 'materials', 'dof', 'cornell']

/**
 * scene-world-space-gi S0's reference scenes, what lies off-screen: a room lit from behind the camera, a
 * room of thin boards, mirrors with things behind the camera. Apart from referenceNames, which the W1 and
 * R1 cases compare against their stored baselines.
 */
const traceReferenceNames = ['backlit-room', 'thin-wall', 'mirror-board']

/**
 * scene-light-size S0's reference scenes: the owner's reactor bay with its hard
 * light bands (2026-10-26), and boards at three distances from a wall. Apart
 * from referenceNames, like traceReferenceNames.
 */
const lightReferenceNames = ['frame-two-lights', 'occluder-wall', 'area-studio']

/** The editor's saved view (viewState.ts), orthographic from front right above, in view space (Z up). */
const obliqueOrtho = {
  camera: { position: [7, -9, 7], target: [0, 0, 0.5], ortho: true, zoom: 80 },
  selection: { selected: [], active: null }, tool: 'box', toolbar: true, sidebar: true, history: false,
}

/**
 * A reference scene (scripts/fixtures/scene-reference) in place of the server's scene, at revision 1; edit changes it first.
 * Its models, if any, are in the folder of the same name: <revision>.json (manifest, generator, name hint) and <revision>.glb.
 */
function referenceScene(server, name, edit) {
  server.scene = JSON.parse(readFileSync(new URL(`fixtures/scene-reference/${name}.json`, import.meta.url), 'utf8'))
  const models = new URL(`fixtures/scene-reference/${name}/`, import.meta.url)
  if (existsSync(models)) {
    for (const file of readdirSync(models).filter((f) => f.endsWith('.json'))) {
      const rev = file.slice(0, -'.json'.length)
      const { manifest, generator } = JSON.parse(readFileSync(new URL(file, models), 'utf8'))
      server.seedModel({ rev, manifest, glb: readFileSync(new URL(`${rev}.glb`, models)), code: generator.code, params: generator.params, schema: generator.params_schema, mount: generator.mount })
    }
  }
  // The exposure the server reads documents from before W2 and W3 with (backend model.go): the default camera at 15 and
  // ambient metering, a stored camera by hand (Epic revision v5).
  server.scene.render.exposure_ev100 ??= 15
  server.scene.render.exposure_mode ??= 'ambient'
  server.scene.render.exposure_compensation ??= 0
  for (const o of server.scene.objects) if (o.camera) Object.assign(o.camera, { exposure_mode: 'manual', exposure_compensation: 0, ...o.camera })
  // Lights stored before they had a size read back at the defaults (data: 光源尺寸); an area light has its own (data: 面光源).
  for (const o of server.scene.objects) {
    if (o.light?.type === 'directional') o.light.angular_diameter_deg ??= 0.545
    else if (o.light?.type === 'point' || o.light?.type === 'spot') o.light.radius_m ??= 0.1
  }
  edit?.(server.scene)
  server.unitRevs = { meta: '1', environment: '1', render: '1', objects: '1' }
  for (const o of server.scene.objects) {
    server.unitRevs[placement(o.id)] = '1'
    server.unitRevs[content(o.id)] = '1'
  }
  server.history[0] = server.record(['*'], [], null)
}

await check('reference scenes: each opens and draws in clay and rendered without errors', async () => {
  for (const name of [...referenceNames, ...traceReferenceNames, ...lightReferenceNames]) {
    const server = new SceneServer()
    referenceScene(server, name)
    const { context, page, errors } = await open(server)
    const { box } = await viewportCenter(page)
    await shading(page, '白模')
    const clay = await settledShot(page, box)
    await shading(page, '最终渲染')
    const lit = await settledShot(page, box)
    assert.ok((await pixelDiff(page, clay, lit)) > 0.05, `${name}: the rendered view differs from clay`)
    assert.deepEqual(errors, [], `${name}: ${errors.join('\n')}`)
    await context.close()
  }
})

const metal = ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-gpu']

/**
 * A reference scene exported in all three passes from the rendered view,
 * then the saved orthographic view in clay, on gpu (a Chromium on this
 * machine's GPU); forceWebGL draws the export through the WebGL2 backend,
 * litOnly exports the lit pass alone, hooks are gpuTestHooks for the page's query (?gpu=…).
 */
async function exportReference(gpu, name, { forceWebGL = false, forceCompatibility = false, edit, litOnly = false, hooks, tolerate } = {}) {
  const context = await gpu.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 })
  await context.addInitScript(([key, view]) => localStorage.setItem(key, JSON.stringify(view)), [`creative-scene-view:qa-account:${DOC}`, obliqueOrtho])
  const server = new SceneServer()
  referenceScene(server, name, edit)
  const backends = []
  context.on('console', (m) => m.text().startsWith('scene renderer') && backends.push(m.text()))
  const { page, errors } = await open(server, { context, query: hooks ? `?export=1&gpu=${hooks}` : '?export=1' })
  if (forceWebGL) await page.evaluate(() => { window.__sceneGPU.forceWebGL = true })
  if (forceCompatibility) await page.evaluate(() => { window.__sceneGPU.forceCompatibility = true })
  const renderer = await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2')
    return gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL)
  })
  await shading(page, '最终渲染')
  await page.getByRole('button', { name: '导出' }).first().click()
  const dialog = page.getByRole('dialog', { name: '导出分镜' })
  await dialog.waitFor()
  for (const pass of ['白模（clay）', '线稿', '材质光照']) assert.ok(await dialog.getByLabel(pass).isChecked(), `${name}: ${pass} ticked`)
  if (litOnly) for (const pass of ['白模（clay）', '线稿']) await dialog.getByLabel(pass).uncheck()
  const started = Date.now()
  await dialog.getByRole('button', { name: '导出' }).click()
  await waitFor(() => server.exports.length === 1, `${name}: export submitted`, 600_000)
  const exportMs = Date.now() - started
  await dialog.getByRole('button', { name: '留在编辑器' }).click()
  await dialog.waitFor({ state: 'detached' })
  const cameras = new Map(server.scene.objects.map((o) => [o.id, o.name]))
  const images = []
  for (const s of server.exports[0].payload.shots) {
    for (const img of s.images) images.push({ file: `${name}-${cameras.get(s.camera_object_id)}-${img.pass}.png`, pass: img.pass, png: server.uploadBytes.get(img.upload_id) })
  }
  // The saved orthographic view from front right above, in clay: the AO the orthographic GTAO must keep.
  await shading(page, '白模')
  const { x, y, box } = await viewportCenter(page)
  await page.mouse.move(x, y)
  await sleep(600)
  const ortho = { file: `${name}-ortho-clay.png`, pass: 'clay', png: await settledShot(page, box) }
  const counted = tolerate ? errors.filter((e) => !tolerate.test(e)) : errors
  assert.deepEqual(counted, [], `${name}: ${counted.join('\n')}`)
  await context.close()
  return { renderer, exportMs, images, ortho, backends }
}

// SCENE_E2E_BASELINE=<dir>: every reference scene exported in all three passes
// on this machine's GPU, an orthographic clay view of each, and baseline.json
// with the machine, the versions and the export times. The AC-9 case below
// adds perf.json to the same directory. Run it before the renderer changes.
if (process.env.SCENE_E2E_BASELINE) await check('baseline: the reference scenes exported on this machine’s GPU', async () => {
  const dir = process.env.SCENE_E2E_BASELINE
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const record = { machine: machineInfo(), chromium: gpu.version(), viewport: '1600 × 1000, 2× pixels', scenes: {} }
    for (const name of referenceNames) {
      const out = await exportReference(gpu, name)
      record.renderer ??= out.renderer
      const images = []
      for (const img of [...out.images, out.ortho]) {
        await writeFile(`${dir}/${img.file}`, img.png)
        if (img !== out.ortho) images.push({ file: img.file, ...pngSize(img.png), bytes: img.png.length })
      }
      record.scenes[name] = { export_ms: out.exportMs, images }
      console.log(`baseline ${name}: ${images.length} images in ${out.exportMs} ms`)
    }
    await writeFile(`${dir}/baseline.json`, `${JSON.stringify(record, null, 2)}\n`)
  } finally {
    await gpu.close()
  }
})

// SCENE_E2E_LIGHT_BASELINE=<dir>: scene-light-size S0's reference scenes, the
// lit export under each renderer before lights had sizes, and light-baseline.json
// with the machine, the versions and the export times; every light of size 0, as
// AC-S1-2 compares (sizeless), or as stored with SCENE_E2E_LIGHT_SIZES=keep (the
// defaults: AC-S1-11's after, for the owner). SCENE_E2E_LIGHT_HOOKS sets
// gpuTestHooks for it (stripeFixed: scene-light-radius's other stripe fix, for the owner).
if (process.env.SCENE_E2E_LIGHT_BASELINE) await check('light baseline: the light reference scenes before lights had sizes', async () => {
  const dir = process.env.SCENE_E2E_LIGHT_BASELINE
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const record = { machine: machineInfo(), chromium: gpu.version(), viewport: '1600 × 1000, 2× pixels', scenes: {} }
    for (const name of lightReferenceNames) {
      for (const engine of ['workbench', 'realtime_gi']) {
        const out = await exportReference(gpu, name, { litOnly: true, hooks: process.env.SCENE_E2E_LIGHT_HOOKS, edit: (s) => { s.render.engine = engine; if (process.env.SCENE_E2E_LIGHT_SIZES !== 'keep') sizeless(s) } })
        record.renderer ??= out.renderer
        const images = []
        for (const img of out.images) {
          const file = img.file.replace(/\.png$/, `-${engine}.png`)
          await writeFile(`${dir}/${file}`, img.png)
          images.push({ file, ...pngSize(img.png), bytes: img.png.length })
        }
        record.scenes[`${name}-${engine}`] = { export_ms: out.exportMs, images }
        console.log(`light baseline ${name} ${engine}: ${images.length} images in ${out.exportMs} ms`)
      }
    }
    await writeFile(`${dir}/light-baseline.json`, `${JSON.stringify(record, null, 2)}\n`)
  } finally {
    await gpu.close()
  }
})

/** A scene's lights all of size 0: points and parallel light, as before lights had sizes (scene-light-radius AC-S1-2). */
function sizeless(scene) {
  for (const o of scene.objects) {
    if (o.light?.type === 'directional') o.light.angular_diameter_deg = 0
    else if (o.light?.type === 'point' || o.light?.type === 'spot') o.light.radius_m = 0
  }
}

// SCENE_E2E_LIGHT_SIZE0=<dir>: scene-light-radius AC-S1-2. The light reference
// scenes with every light of size 0 export, under each renderer, what <dir>
// holds as SCENE_E2E_LIGHT_BASELINE wrote it, a channel at most 1 apart.
if (process.env.SCENE_E2E_LIGHT_SIZE0) await check('light size 0: the light reference scenes export as their baseline', async () => {
  const dir = process.env.SCENE_E2E_LIGHT_SIZE0
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const page = await (await gpu.newContext()).newPage()
    // S1's scenes; area-studio's area light has no size 0 (data: 面光源).
    for (const name of lightReferenceNames.filter((n) => n !== 'area-studio')) {
      for (const engine of ['workbench', 'realtime_gi']) {
        const out = await exportReference(gpu, name, { litOnly: true, edit: (s) => { s.render.engine = engine; sizeless(s) } })
        for (const img of out.images) {
          const file = img.file.replace(/\.png$/, `-${engine}.png`)
          const apart = await imageApart(page, img.png, readFileSync(`${dir}/${file}`))
          console.log(`light size 0 ${file}: largest channel difference ${apart.max}, ${(apart.over * 100).toFixed(3)}% over 8`)
          assert.ok(apart.max <= 1, `${file}: a channel ${apart.max} apart from the baseline`)
        }
      }
    }
  } finally {
    await gpu.close()
  }
})

// --- scene-light-radius: lights with a size, against the reference ------------

/**
 * The light size measurement page (scripts/light-check) with query, on gpu: the raster's direct light against the
 * reference traced on the lights' surfaces (scene-light-size S0's way). Its report, and the comparison's panels.
 */
async function lightCheck(gpu, query) {
  const page = await gpu.newPage({ viewport: { width: 2000, height: 1400 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e)))
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  try {
    await page.goto(`${base}/scripts/light-check/index.html?${query}`)
    await page.waitForFunction(() => window.__lightCheck?.done || window.__lightCheck?.error, null, { timeout: 300_000 })
    const { error, report } = await page.evaluate(() => window.__lightCheck)
    assert.equal(error, null, `${query}: ${error}`)
    assert.deepEqual(errors, [], `${query}: ${errors.join('\n')}`)
    return { report, panels: await page.locator('#panels').screenshot() }
  } finally {
    await page.close()
  }
}

/** Where a measurement run keeps its panels (SCENE_E2E_LIGHT_OUT=<dir>), for the owner to see. */
async function keepPanels(name, png) {
  if (process.env.SCENE_E2E_LIGHT_OUT) await writeFile(`${process.env.SCENE_E2E_LIGHT_OUT}/${name}.png`, png)
}

const within = (ratio, tolerance) => Math.abs(ratio - 1) <= tolerance

// Face edit on WebGPU (SwiftShader's WebGL2 backend never says), lit, both engines (2026-10-29):
//  - entered twice with no frame failing to submit: made in render and freed by StrictMode's second
//    mount, the lines were drawn freed ("used in submit while destroyed" every frame of the workbench);
//  - the tint seen: the real-time GI lays the aside layer over its picture by depth, and the tint,
//    on the surface and writing none, never showed (faceEdit/FaceOverlay.tsx towardEye).
await check('face edit on the GPU: in and out twice, a click tints a side you can see, no frame fails (workbench and real-time GI, lit)', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    for (const engine of ['workbench', 'realtime_gi']) {
      const server = new SceneServer()
      server.scene.render.engine = engine
      server.seedInstance('sobj_pillar', server.seedModel())
      const context = await gpu.newContext({ viewport: { width: 1280, height: 820 } })
      const { page, errors } = await open(server, { context })
      const hint = () => page.locator('.cc-scene-hint').textContent()
      await page.getByRole('treeitem', { name: /柱/ }).click()
      await shading(page, '最终渲染')
      await page.keyboard.press('Period')
      await sleep(800)
      const { x, y, box } = await viewportCenter(page)
      const onPillar = { x: x + 30, y }
      // A click in the viewport hands it the keys.
      await page.mouse.click(onPillar.x, onPillar.y)
      for (const round of [1, 2]) {
        await chooseMode(page, 'edit')
        await waitFor(async () => /单击选面片/.test(await hint()), `${engine}: face edit ready (${round})`)
        const bare = round === 1 && (await settledShot(page, box))
        await page.mouse.click(onPillar.x, onPillar.y)
        await waitFor(async () => /已选 \d+ 个三角形/.test(await hint()), `${engine}: a side selected (${round})`)
        if (bare) {
          // One facet of the pillar's shaft: a thin strip of the view.
          const tinted = await pixelDiff(page, bare, await settledShot(page, box))
          assert.ok(tinted > 0.001, `${engine}: the selected side is tinted (${(tinted * 100).toFixed(2)}% differ)`)
          await shot(page, `face-edit-gpu-${engine}`)
        }
        await page.mouse.click(onPillar.x, onPillar.y + 40)
        await sleep(800)
        await chooseMode(page, 'object')
        await waitFor(async () => (await page.locator('.cc-scene-mode').count()) === 0, `${engine}: Tab leaves (${round})`)
      }
      await sleep(500)
      assert.deepEqual(errors, [], `${engine}: no GPU errors`)
      await context.close()
    }
  } finally {
    await gpu.close()
  }
})

// AC-S1-3 (Epic AC-3): a sphere light lights the wall far off as I/d² does, wraps past the terminator as the
// reference does, and stays finite with a surface inside it.
await check('light size: sphere lights light by I/d² far off, wrap past the terminator and stay finite near a surface (AC-S1-3)', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    for (const light of ['spot', 'point']) {
      // The wall is 7 m and more from the light: d ≥ 10 r at r = 0.1 m.
      const { report } = await lightCheck(gpu, `light=${light}&size=0.1&refFrames=4096&rasterFrames=1`)
      console.log(`AC-S1-3 ${light} 0.1 m: the wall's light ${report.highlight.wall.toFixed(4)} of the reference's`)
      assert.ok(within(report.highlight.wall, 0.02), `${light}: the wall's light ${report.highlight.wall} of the reference's`)
    }
    for (const size of [0.3, 0.5, 1]) {
      const { report, panels } = await lightCheck(gpu, `light=point&layout=near&size=${size}&refFrames=4096&rasterFrames=1`)
      await keepPanels(`terminator-point-${size}`, panels)
      const { reference, raster } = report.terminator
      console.log(`AC-S1-3 terminator at r ${size} m: reference ${reference}°, raster ${raster}°`)
      assert.ok(Math.abs(raster - reference) <= 2, `r ${size} m: the terminator at ${raster}°, the reference's at ${reference}°`)
    }
    const { report } = await lightCheck(gpu, 'light=point&layout=close&size=0.1&refFrames=4096&rasterFrames=1')
    console.log(`AC-S1-3 a point light 5 cm off the wall: brightest ${report.raster.brightest.toFixed(1)}, the reference's ${report.reference.brightest.toFixed(1)}`)
    assert.equal(report.raster.notFinite, 0, 'the light near the wall leaves no pixel infinite or NaN')
    assert.ok(report.raster.brightest <= report.reference.brightest * 1.25, `the brightest ${report.raster.brightest}, the reference's ${report.reference.brightest}`)
  } finally {
    await gpu.close()
  }
})

// scene-area-light AC-S2-1's energy (Epic AC-5): area-studio's area light, unshadowed, lights the wall and the gloss
// panel within 5% of the reference, rectangle and ellipse, square, long and large. AC-S2-2 (Epic AC-3): on its normal
// ten edges off, the wall's irradiance is L · A / d² within 2%; a light closer than its edge gives at most π · L and
// nothing infinite (measure.ts axisIrradiance, nearIrradiance).
await check('area light: energy as the reference has it, L · A / d² far off and at most π · L close (AC-S2-1, AC-S2-2)', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  const failed = []
  try {
    for (const [name, query] of [
      ['rectangle 1×1', ''],
      ['ellipse 1×1', '&shape=ellipse'],
      ['rectangle 2×0.5', '&areaW=2&areaH=0.5'],
      ['ellipse 2×0.5', '&shape=ellipse&areaW=2&areaH=0.5'],
      ['rectangle 2×2', '&areaW=2&areaH=2'],
    ]) {
      const { report } = await lightCheck(gpu, `scene=area-studio${query}&refFrames=2048&rasterFrames=1`)
      const { wall, energy } = report.highlight
      console.log(`AC-S2-1 ${name}: the wall's light ${wall.toFixed(4)}, the gloss panel's ${energy.ratio.toFixed(4)} of the reference's`)
      if (!within(wall, 0.05) || !within(energy.ratio, 0.05)) failed.push(`${name}: wall ${wall}, panel ${energy.ratio}`)
    }
    for (const shape of ['rectangle', 'ellipse']) {
      const far = (await lightCheck(gpu, `scene=area-studio&layout=far&shape=${shape}&refFrames=4096&rasterFrames=1`)).report.axis
      console.log(`AC-S2-2 ${shape} ${far.distance} m off, ${far.edge} m across: the irradiance ${far.raster.toFixed(4)} of L · A / d², the reference's ${far.reference.toFixed(4)}`)
      if (!within(far.raster, 0.02)) failed.push(`${shape} far off: ${far.raster} of L · A / d²`)
      const { near, raster } = (await lightCheck(gpu, `scene=area-studio&layout=close&shape=${shape}&refFrames=1024&rasterFrames=1`)).report
      console.log(`AC-S2-2 ${shape} 5 cm off the wall: the most irradiance ${near.raster.toFixed(4)} of π · L, the reference's ${near.reference.toFixed(4)}`)
      if (near.raster > 1.01 || near.notFinite > 0 || raster.notFinite > 0) failed.push(`${shape} close: ${near.raster} of π · L, ${near.notFinite + raster.notFinite} not finite`)
    }
  } finally {
    await gpu.close()
  }
  assert.deepEqual(failed, [], 'the area light off the reference')
})

// scene-area-light AC-S2-1's shadows (Epic AC-5): area-studio's casting area light against the reference, its export's
// samples averaged over the workbench's frames: over the picture at most 0.005 off, each board's profile at most 0.02
// for a 1 m light and 0.05 for a long or a 2 m one (S0 thresholds.md).
await check('area light: soft shadows as the reference has them, rectangle and ellipse (AC-S2-1)', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  const failed = []
  try {
    for (const [name, query, board] of [
      ['rectangle 1×1', '', 0.02],
      ['ellipse 1×1', '&shape=ellipse', 0.02],
      ['rectangle 2×0.5', '&areaW=2&areaH=0.5', 0.05],
      ['rectangle 2×2', '&areaW=2&areaH=2', 0.05],
    ]) {
      const { report, panels } = await lightCheck(gpu, `scene=area-studio${query}&refFrames=4096&rasterFrames=64`)
      await keepPanels(`area-shadow-${name.replace(/[ ×]/g, '-')}`, panels)
      const boards = Object.entries(report.penumbrae).map(([b, p]) => [b, p.profile.averaged.mean])
      console.log(`AC-S2-1 ${name}: |Δ shadow| ${report.averaged.mean.toFixed(4)}; boards ${boards.map(([b, m]) => `${b} ${m.toFixed(4)}`).join(', ')}`)
      if (report.averaged.mean > 0.005) failed.push(`${name}: |Δ shadow| ${report.averaged.mean}`)
      failed.push(...boards.filter(([, m]) => m > board).map(([b, m]) => `${name} board ${b}: ${m}`))
    }
  } finally {
    await gpu.close()
  }
  assert.deepEqual(failed, [], 'the area light\'s shadows off the reference')
})

// AC-S1-4 (Epic AC-4): highlights grow and dim with the light's size as the reference's do, on the gloss panel at two
// roughnesses, under a clearcoat, and from the sun turned so its glint is on the panel. Energy is held both ways: the
// panel's light, as S0 measured it, and the highlight alone once the panel's diffuse (its dimmest 5%) is taken off, as
// the AC words it; area is the pixels over half that highlight's peak (S0 integration.md「高光模型」).
await check('light size: highlights grow with the light as the reference has them (AC-S1-4)', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  const cases = [
    ...[0.15, 0.4].flatMap((gloss) => [0.1, 0.3, 1].map((size) => ({ name: `spot-${size}-gloss-${gloss}`, query: `light=spot&size=${size}&gloss=${gloss}` }))),
    ...[0.1, 0.3].map((size) => ({ name: `spot-${size}-clearcoat`, query: `light=spot&size=${size}&coat=1` })),
    // Measured, not held to the thresholds: a 1 m light's mirror image in a near-mirror coat (0.05) fills the panel,
    // so the highlight over its dimmest 5% and its area mean little; its peak is low. Left to the owner (tasks 2.2).
    { name: 'spot-1-clearcoat', query: 'light=spot&size=1&coat=1', measured: true },
    ...[0.545, 2, 5].map((size) => ({ name: `sun-${size}`, query: `light=sun&size=${size}&layout=glint` })),
  ]
  const failed = []
  try {
    for (const c of cases) {
      const { report, panels } = await lightCheck(gpu, `${c.query}&refFrames=4096&rasterFrames=1`)
      await keepPanels(`highlight-${c.name}`, panels)
      const h = report.highlight
      const peak = h.peak.raster / h.peak.reference
      console.log(`AC-S1-4 ${c.name}: energy ${h.energy.ratio.toFixed(3)} (highlight ${h.lobe.ratio.toFixed(3)}), area ${h.area.ratio.toFixed(3)}, peak ${peak.toFixed(3)}`)
      const off = !within(h.energy.ratio, 0.1) || !within(h.lobe.ratio, 0.1) || !within(h.area.ratio, 0.2) || !within(peak, 0.25)
      if (!c.measured && off) failed.push(c.name)
    }
  } finally {
    await gpu.close()
  }
  assert.deepEqual(failed, [], `highlights off the reference: ${failed.join(', ')}`)
})

/** The width bins the measurement page profiles by (scripts/light-check/measure.ts BIN): a width is known to one. */
const PROFILE_BIN = 0.005

/**
 * One soft shadow's boards against the reference, as S0 measured them (soft-shadow-candidates.md): the 0.05 m board's
 * shadow is mostly hidden behind the board, so it is logged only; an edge the reference has a 10%–90% width for is
 * held to 20% when the reference's is 5 cm or wider and to texels when narrower, give or take two bins (a width is
 * the bins between its 10% and its 90% crossing, each crossing known to a bin, so two widths of one edge may stand two
 * bins apart with nothing between them; scene-light-radius tasks 3.3); the 3 m board's profiles
 * to a mean of 0.02 and a largest of 0.12 (the 0.5 m board's edges are a pixel or two wide, where the 1 cm pixels and
 * the map's texels make the largest difference mean nothing). What is off, as lines.
 */
function penumbraOff(name, report, narrowTexels) {
  const off = []
  const widths = {}
  for (const [board, w] of Object.entries(report.penumbrae)) {
    const texel = report.texels?.[board] ?? null
    const sides = []
    for (const side of ['left', 'right', 'lower', 'upper']) {
      const ref = w.reference[side].width
      const got = w.averaged[side].width
      sides.push(`${side} ${ref == null ? '–' : (ref * 100).toFixed(1)}→${got == null ? '–' : (got * 100).toFixed(1)}`)
      if (board === '0.05 m' || ref == null) continue
      if (got == null) off.push(`${name} ${board} ${side}: no width, the reference's ${ref}`)
      else if (ref >= 0.05 ? Math.abs(got - ref) > 0.2 * ref : Math.abs(got - ref) > narrowTexels * texel + 2 * PROFILE_BIN) off.push(`${name} ${board} ${side}: ${got} m, the reference's ${ref} m (a texel ${texel?.toFixed(4)} m)`)
    }
    const p = w.profile.averaged
    widths[board] = ['left', 'right', 'lower', 'upper'].map((k) => w.averaged[k].width).filter((v) => v != null)
    console.log(`${name} ${board}: ${sides.join(' · ')} cm; profile ${p.mean.toFixed(3)} · ${p.max.toFixed(3)}; texel ${texel == null ? '–' : (texel * 1000).toFixed(1)} mm`)
    if (board === '3 m' && (p.mean > 0.02 || p.max > 0.12)) off.push(`${name} ${board}: profile ${p.mean.toFixed(3)} · ${p.max.toFixed(3)}`)
  }
  // Wider the further the board from the wall.
  const mean = (a) => (a?.length ? a.reduce((x, y) => x + y, 0) / a.length : null)
  if (mean(widths['0.5 m']) != null && mean(widths['3 m']) != null && !(mean(widths['3 m']) > mean(widths['0.5 m']))) off.push(`${name}: the 3 m board's penumbra no wider than the 0.5 m board's`)
  return off
}

// AC-S1-1 (Epic AC-1): penumbrae widen with the distance from blocker to wall as the reference's do, for a spot, a
// point and a parallel light with sizes; the raster averaged over 16 frames, as the workbench's export accumulates.
await check('light size: soft shadows widen with distance as the reference has them (AC-S1-1)', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  const off = []
  try {
    for (const [light, sizes] of [['spot', [0.1, 0.3]], ['point', [0.1, 0.3]], ['sun', [2, 5]]]) {
      for (const size of sizes) {
        const { report, panels } = await lightCheck(gpu, `light=${light}&size=${size}&refFrames=2048&rasterFrames=16`)
        await keepPanels(`penumbra-${light}-${size}`, panels)
        off.push(...penumbraOff(`AC-S1-1 ${light} ${size}`, report, 2))
      }
    }
  } finally {
    await gpu.close()
  }
  assert.deepEqual(off, [], 'penumbrae off the reference')
})

// AC-S1-5 (Epic AC-6): the skies' sun throws its shadow, in the nearest cascade, as wide as its disc does, a texel
// apart at most: the procedural sky's 0.545°, the physical sky's sun_size_deg at 0.545° and at 5°, softer at 5°. And
// AC-S1-10: the physical sky drawn at 0.545° and then set to 5° gives 5°'s penumbrae, the shader kept.
await check('light size: the skies’ sun softens its shadows by its size (AC-S1-5)', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  const off = []
  const wide = {}
  try {
    for (const [name, query] of [['procedural', 'sky=procedural'], ['physical 0.545', 'sky=physical&size=0.545'], ['physical 5', 'sky=physical&size=5'], ['physical 0.545 then 5', 'sky=physical&size=0.545&resize=5']]) {
      const { report, panels } = await lightCheck(gpu, `${query}&refFrames=2048&rasterFrames=16`)
      await keepPanels(`sky-${name.replaceAll(' ', '-')}`, panels)
      off.push(...penumbraOff(`AC-S1-5 ${name}`, report, 1))
      const w = report.penumbrae['3 m'].averaged
      wide[name] = ['left', 'right', 'lower', 'upper'].map((k) => w[k].width ?? 0).reduce((a, b) => a + b, 0) / 4
    }
  } finally {
    await gpu.close()
  }
  console.log(`AC-S1-5 the 3 m board's penumbra: ${Object.entries(wide).map(([k, v]) => `${k} ${(v * 100).toFixed(1)} cm`).join(', ')}`)
  assert.ok(wide['physical 5'] > 2 * wide['physical 0.545'], 'the physical sky at 5° softer than at 0.545°')
  assert.ok(Math.abs(wide['physical 0.545 then 5'] - wide['physical 5']) <= 0.01, 'set to 5° after drawing: as wide as loaded at 5°')
  assert.deepEqual(off, [], 'the sky sun\'s penumbrae off the reference')
})

/** A picture's mean luma in an n × n grid of tiles, row by row. */
async function tileLuma(page, png, n) {
  return page.evaluate(async ([src, n]) => {
    const bitmap = await createImageBitmap(await (await fetch(src)).blob())
    const c = new OffscreenCanvas(bitmap.width, bitmap.height)
    const g = c.getContext('2d')
    g.drawImage(bitmap, 0, 0)
    const p = g.getImageData(0, 0, c.width, c.height).data
    const sum = new Float64Array(n * n)
    const count = new Uint32Array(n * n)
    for (let y = 0; y < c.height; y++) {
      for (let x = 0; x < c.width; x++) {
        const k = (y * c.width + x) * 4
        const t = Math.min(n - 1, Math.floor((y * n) / c.height)) * n + Math.min(n - 1, Math.floor((x * n) / c.width))
        sum[t] += 0.2126 * p[k] + 0.7152 * p[k + 1] + 0.0722 * p[k + 2]
        count[t]++
      }
    }
    return Array.from(sum, (s, t) => s / count[t])
  }, [`data:image/png;base64,${png.toString('base64')}`, n])
}

/**
 * Tiles where a sized picture's shading is missing or its shadow gone, against the same picture without sizes: a
 * lit tile (luma over 12) gone below 60% of itself, or a shadowed one lit past 160% and 12 more. Soft shadows move a
 * tile's luma a little; a light whose shader did not build takes its light away, a filter hoisted out of its branch
 * its shadow (U7, the Loop's hoisting).
 */
function tilesOff(sized, sizeless) {
  const off = []
  sizeless.forEach((was, t) => {
    const now = sized[t]
    if ((was > 12 && now < 0.6 * was) || now > 1.6 * was + 12) off.push(`tile ${t}: ${was.toFixed(0)} → ${now.toFixed(0)}`)
  })
  return off
}

// AC-S1-10: lights with sizes shade where they should on WebGPU and through the WebGL2 backend (U7's two three
// defects: a map read compared or linear, a cube read with no level); the sun's cascades 1–3 keep their shadows with
// the filter in each (the Loop hoisted out of its branch). Each lit export against the same scene without sizes,
// tile by tile: occluder-wall with its spot, point and parallel light all on, and noon, whose shadows reach far.
await check('light size: sized lights shade and shadow on WebGPU and WebGL2, the sun in every cascade (AC-S1-10)', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  const off = []
  try {
    const page = await (await gpu.newContext()).newPage()
    const allOn = (sized) => (scene) => {
      for (const o of scene.objects) if (o.light) o.visible = true
      if (sized) for (const o of scene.objects) {
        if (o.light?.type === 'directional') o.light.angular_diameter_deg = 2
        else if (o.light) o.light.radius_m = 0.3
      } else sizeless(scene)
    }
    for (const forceWebGL of [false, true]) {
      const backend = forceWebGL ? 'webgl2' : 'webgpu'
      for (const [name, sized, plain] of [
        ['occluder-wall', { edit: allOn(true) }, { edit: allOn(false) }],
        ['noon', {}, { hooks: 'skySunDeg:0' }],
      ]) {
        const a = await exportReference(gpu, name, { litOnly: true, forceWebGL, ...sized })
        const b = await exportReference(gpu, name, { litOnly: true, forceWebGL, ...plain })
        if (forceWebGL) assert.ok(a.backends.some((x) => x === 'scene renderer (offscreen): webgl2'), `${name}: ${a.backends}`)
        for (const img of a.images) {
          await keepPanels(`backends-${img.file.replace('.png', '')}-${backend}`, img.png)
          const tiles = tilesOff(await tileLuma(page, img.png, 16), await tileLuma(page, b.images.find((i) => i.file === img.file).png, 16))
          console.log(`AC-S1-10 ${backend} ${img.file}: ${tiles.length} tiles off`)
          off.push(...tiles.map((t) => `${backend} ${img.file} ${t}`))
        }
      }
    }
  } finally {
    await gpu.close()
  }
  assert.deepEqual(off, [], 'sized lights missing their shading or shadows')
})

// scene-area-light AC-S2-6: area-studio's softbox lights the wall it faces on WebGPU and through the WebGL2 backend,
// and nothing from its back: turned round, the tiles it lit are as dark as with it hidden. Its lit export against the
// same scene with the light hidden, tile by tile.
await check('area light: lights what it faces and nothing behind it, rectangle and ellipse, on WebGPU and WebGL2 (AC-S2-6)', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  const problems = []
  try {
    const page = await (await gpu.newContext()).newPage()
    const softbox = (scene) => scene.objects.find((o) => o.light?.type === 'area')
    const hidden = (scene) => { softbox(scene).visible = false }
    const shaped = (shape, then) => (scene) => {
      softbox(scene).light.shape = shape
      then?.(scene)
    }
    // Half a turn about Y, after the softbox's own: its −Z away from the wall.
    const turned = (scene) => {
      const t = softbox(scene).transform
      t.rotation = new Quaternion().fromArray(t.rotation).multiply(new Quaternion(0, 1, 0, 0)).toArray()
    }
    for (const forceWebGL of [false, true]) {
      const backend = forceWebGL ? 'webgl2' : 'webgpu'
      const tiles = async (k, edit) => {
        const r = await exportReference(gpu, 'area-studio', { litOnly: true, forceWebGL, edit })
        if (forceWebGL) assert.ok(r.backends.some((x) => x === 'scene renderer (offscreen): webgl2'), `${k}: ${r.backends}`)
        await keepPanels(`area-${k}-${backend}`, r.images[0].png)
        return tileLuma(page, r.images[0].png, 16)
      }
      const off = await tiles('off', hidden)
      for (const shape of ['rectangle', 'ellipse']) {
        const on = await tiles(shape, shaped(shape))
        const back = await tiles(`${shape}-back`, shaped(shape, turned))
        const lit = on.map((v, t) => t).filter((t) => on[t] > off[t] + 12)
        const behind = lit.filter((t) => back[t] - off[t] > 0.1 * (on[t] - off[t]) + 2)
        console.log(`AC-S2-6 ${backend} ${shape}: ${lit.length} tiles lit; turned round, ${behind.length} of them still lit`)
        if (lit.length < 40) problems.push(`${backend} ${shape}: only ${lit.length} tiles lit by the softbox`)
        problems.push(...behind.map((t) => `${backend} ${shape} tile ${t}: lit ${on[t].toFixed(0)}, hidden ${off[t].toFixed(0)}, turned round ${back[t].toFixed(0)}`))
      }
    }
  } finally {
    await gpu.close()
  }
  assert.deepEqual(problems, [], 'the area light shades where it should not, or not where it should')
})

// SCENE_E2E_AREA_SAMPLES=<dir> (scene-area-light AC-S2-7): area-studio's casting area light, a 1 m rectangle and a
// 1 m ellipse, exported in the workbench and the real-time GI, for the owner to judge.
if (process.env.SCENE_E2E_AREA_SAMPLES) await check('area light: AC-S2-7, area-studio\'s rectangle and ellipse in both engines, for the owner', async () => {
  const dir = process.env.SCENE_E2E_AREA_SAMPLES
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    for (const shape of ['rectangle', 'ellipse'])
      for (const engine of ['workbench', 'realtime_gi']) {
        const edit = (scene) => {
          scene.render.engine = engine
          for (const o of scene.objects) if (o.light?.type === 'area') o.light.shape = shape
        }
        const { images } = await exportReference(gpu, 'area-studio', { litOnly: true, edit })
        for (const img of images) await writeFile(`${dir}/area-studio-${shape}-${engine}.png`, img.png)
      }
  } finally {
    await gpu.close()
  }
})

/**
 * scene-light-radius AC-S1-7's scene: frame-two-lights (a parallel and a point light) with a spot over its middle and
 * the procedural sky, four lights that cast, at their default sizes or all of size 0 (the sky's sun by the
 * skySunDeg hook); scripts/light-check/perf.tsx draws the same for the viewport's numbers.
 */
function fourLights(sized, { engine, resolution, volume = false }) {
  return (scene) => {
    scene.render.engine = engine
    scene.render.resolution = resolution
    scene.environment.sky = { kind: 'procedural', sun_elevation_deg: 35, sun_azimuth_deg: 135, turbidity: 3 }
    scene.objects.push({ id: gid('perfspot'), kind: 'light', name: '顶部聚光', parent_id: null, order: 99, transform: { position: [0, 6, 2], rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2], scale: [1, 1, 1] }, visible: true, locked: false, light: { type: 'spot', color: '#ffffff', intensity: 120, cast_shadow: true, distance: 0, decay: 2, angle: 0.7, penumbra: 0.3 } })
    if (volume) scene.objects.push({ id: gid('perffog'), kind: 'volume', name: '雾', parent_id: null, order: 98, transform: { ...identity(), position: [0, 1.5, 0], scale: [6, 3, 6] }, visible: true, locked: false, volume: { scatter_density: 0.1, cast_shadow: true } })
    for (const o of scene.objects) {
      if (o.light?.type === 'directional') o.light.angular_diameter_deg = sized ? 0.545 : 0
      else if (o.light) o.light.radius_m = sized ? 0.1 : 0
    }
  }
}

// SCENE_E2E_LIGHT_PERF=<dir> (scene-light-radius AC-S1-7, tasks 7.1): the lit export of AC-S1-7's scene, sized and
// all of size 0, its shaders compiled cold (gpuTestHooks.cold), on this machine's GPU: 1K in both engines; the
// workbench also at 4K, 8K and with a casting volume. Epic AC-8: at most 50% longer. light-perf.json in <dir>.
if (process.env.SCENE_E2E_LIGHT_PERF) await check('light size: AC-S1-7, the lit export with sized lights no more than half as long again', async () => {
  const dir = process.env.SCENE_E2E_LIGHT_PERF
  const gpu = await chromium.launch({ headless: true, args: metal })
  const rows = []
  try {
    const cases = [
      { engine: 'workbench', resolution: '1k' },
      { engine: 'realtime_gi', resolution: '1k' },
      { engine: 'workbench', resolution: '4k' },
      { engine: 'workbench', resolution: '8k' },
      { engine: 'workbench', resolution: '1k', volume: true },
    ]
    for (const c of cases) {
      const time = async (sized) => (await exportReference(gpu, 'frame-two-lights', { litOnly: true, hooks: sized ? 'cold' : 'cold,skySunDeg:0', edit: fourLights(sized, c) })).exportMs
      const before = await time(false)
      const after = await time(true)
      const row = { ...c, sizeless_ms: before, sized_ms: after, more: Number((after / before - 1).toFixed(3)) }
      rows.push(row)
      console.log(`AC-S1-7 export ${c.engine} ${c.resolution}${c.volume ? ' with a volume' : ''}: ${before} → ${after} ms (${(row.more * 100).toFixed(0)}%)`)
    }
    await writeFile(`${dir}/light-perf.json`, `${JSON.stringify({ machine: machineInfo(), chromium: gpu.version(), rows }, null, 2)}\n`)
  } finally {
    await gpu.close()
  }
  const over = rows.filter((r) => r.more > 0.5)
  assert.deepEqual(over, [], 'exports more than half as long again')
})

// SCENE_E2E_LIGHT_PERF=<dir> (scene-area-light AC-S2-4): AC-S1-7's scene with its parallel light a casting 1 × 1 m
// area light (the others at their default sizes) against the same scene of size 0 (S1's), cold: the real-time GI's
// export at most half as long again; the workbench's as measured. area-perf.json in <dir>. The cold hook's real-time
// GI build logs a TSL error on develop already (38b4a4e0, before this change; both sides alike): let through here.
if (process.env.SCENE_E2E_LIGHT_PERF) await check('area light: AC-S2-4, the lit export with an area light in place of the parallel one', async () => {
  const dir = process.env.SCENE_E2E_LIGHT_PERF
  const gpu = await chromium.launch({ headless: true, args: metal })
  const rows = []
  try {
    for (const c of [{ engine: 'realtime_gi', resolution: '1k' }, { engine: 'workbench', resolution: '1k' }]) {
      const area = (scene) => {
        fourLights(true, c)(scene)
        for (const o of scene.objects) if (o.light?.type === 'directional') o.light = { type: 'area', color: o.light.color, intensity: 50, cast_shadow: true, shape: 'rectangle', width: 1, height: 1 }
      }
      const tolerate = /reading 'addToStack'/
      const before = (await exportReference(gpu, 'frame-two-lights', { litOnly: true, hooks: 'cold,skySunDeg:0', edit: fourLights(false, c), tolerate })).exportMs
      const after = (await exportReference(gpu, 'frame-two-lights', { litOnly: true, hooks: 'cold', edit: area, tolerate })).exportMs
      const row = { ...c, sizeless_ms: before, area_ms: after, more: Number((after / before - 1).toFixed(3)) }
      rows.push(row)
      console.log(`AC-S2-4 export ${c.engine} ${c.resolution}: ${before} → ${after} ms (${(row.more * 100).toFixed(0)}%)`)
    }
    await writeFile(`${dir}/area-perf.json`, `${JSON.stringify({ machine: machineInfo(), chromium: gpu.version(), rows }, null, 2)}\n`)
  } finally {
    await gpu.close()
  }
  const over = rows.filter((r) => r.engine === 'realtime_gi' && r.more > 0.5)
  assert.deepEqual(over, [], 'the real-time GI export more than half as long again')
})

// scene-light-radius tasks 4.2 (AC-S1-10): the workbench's lit export of a scene with soft shadows averages 16
// frames, their kernels turning by frame, and is the same twice pixel for pixel: the turn goes by the frame and the
// pixel only, and every export starts at frame 0.
await check('light size: the workbench\'s lit export with soft shadows is the same twice (AC-S1-10)', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const page = await (await gpu.newContext()).newPage()
    const edit = (scene) => {
      for (const o of scene.objects) if (o.light) o.visible = true
    }
    // And area-studio's casting area light, an export's samples (scene-area-light AC-S2-6).
    for (const name of ['occluder-wall', 'area-studio']) {
      const [a, b] = [await exportReference(gpu, name, { litOnly: true, edit }), await exportReference(gpu, name, { litOnly: true, edit })]
      for (const img of a.images) {
        const apart = await imageApart(page, img.png, b.images.find((i) => i.file === img.file).png)
        console.log(`AC-S1-10 workbench twice ${img.file}: largest channel difference ${apart.max}`)
        assert.equal(apart.max, 0, `${img.file}: the two exports differ`)
      }
    }
  } finally {
    await gpu.close()
  }
})

// --- scene-world-space-gi S0: the real-time GI before its world-space layer -----

/** The scenes the world-space layer is judged on: S0's own, and the earlier ones it should keep. */
const giBaselineNames = [...traceReferenceNames, 'noon', 'room', 'materials', 'cornell']

/** Regions of a scene's lit export, [x0, y0, x1, y1] in fractions of its size, whose brightness S1 and S2 compare. */
const giRegions = JSON.parse(readFileSync(new URL('fixtures/scene-reference/gi-regions.json', import.meta.url), 'utf8'))

const realtimeGI = (scene) => {
  scene.render.engine = 'realtime_gi'
}

/** png cut to a region [x0, y0, x1, y1] in fractions of its size, as a PNG. */
async function cropPNG(page, png, [x0, y0, x1, y1]) {
  const url = await page.evaluate(async ([src, x0, y0, x1, y1]) => {
    const img = await new Promise((resolve) => { const i = new Image(); i.onload = () => resolve(i); i.src = src })
    const c = document.createElement('canvas')
    c.width = Math.round((x1 - x0) * img.width)
    c.height = Math.round((y1 - y0) * img.height)
    c.getContext('2d').drawImage(img, -Math.round(x0 * img.width), -Math.round(y0 * img.height))
    return c.toDataURL('image/png')
  }, [`data:image/png;base64,${png.toString('base64')}`, x0, y0, x1, y1])
  return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64')
}

/** A reference scene as the server reads it out (referenceScene), for the page's shooter: the sky completed, the stored camera exposed by hand. */
function shooterScene(name, edit) {
  const scene = JSON.parse(readFileSync(new URL(`fixtures/scene-reference/${name}.json`, import.meta.url), 'utf8'))
  scene.environment.sky = completeSky(scene.environment.sky)
  for (const o of scene.objects) if (o.camera) Object.assign(o.camera, { exposure_mode: 'manual', exposure_compensation: 0, ...o.camera })
  edit?.(scene)
  return scene
}

/**
 * A point of a scene (document space) seen by its camera turned in place to each yaw (degrees about the
 * vertical, from where it looks): the brightness of a small box about the point in each lit picture, 1024
 * wide, drawn by the page's shooter. A surface the sun does not reach is lit by the sky and by what bounces; the
 * real-time GI before the world-space layer only by what bounces on screen, so it brightens when a lit surface
 * comes into view. The world-space layer should keep it (Epic AC-2).
 */
async function pointAcrossViews(page, name, point, yaws) {
  const scene = shooterScene(name, realtimeGI)
  const shot = scene.objects.find((o) => o.kind === 'camera')
  const facing = new Quaternion(...shot.transform.rotation)
  const out = []
  for (const yaw of yaws) {
    const box = turnedBox(shot, facing, yaw, point)
    assert.ok(box, `${name}: the point in view at ${yaw}°`)
    const { means } = await page.evaluate(([s, b]) => window.__regions(s, 'lit', 1024, [b]), [scene, box])
    out.push({ yaw_deg: yaw, box: box.map((c) => Number(c.toFixed(4))), luma: luma(means[0]) })
  }
  return out
}

/**
 * Points of a scene seen as pointAcrossViews does, one picture per yaw: the brightness about each point in
 * view at that yaw (null where it is out of the frame) and their mean. S2's AC-S2-1 sweeps the left wall of
 * backlit-room with it, from 30° to 120°.
 */
async function pointsAcrossViews(page, name, points, yaws) {
  const scene = shooterScene(name, realtimeGI)
  const shot = scene.objects.find((o) => o.kind === 'camera')
  const facing = new Quaternion(...shot.transform.rotation)
  const out = []
  for (const yaw of yaws) {
    const boxes = points.map((p) => turnedBox(shot, facing, yaw, p))
    const shown = boxes.filter(Boolean)
    const { means } = await page.evaluate(([s, b]) => window.__regions(s, 'lit', 1024, b), [scene, shown])
    const lumas = means.map(luma)
    let i = 0
    out.push({ yaw_deg: yaw, lumas: boxes.map((b) => (b ? lumas[i++] : null)), mean: lumas.reduce((a, l) => a + l, 0) / lumas.length })
  }
  return { points, views: out }
}

/** The small box about a point (document space) in the picture of shot turned in place by yaw degrees from facing; null out of the frame. Sets the shot's rotation. */
function turnedBox(shot, facing, yaw, point) {
  const q = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), (yaw * Math.PI) / 180).multiply(facing)
  shot.transform.rotation = [q.x, q.y, q.z, q.w]
  const v = new Vector3(...point).sub(new Vector3(...shot.transform.position)).applyQuaternion(q.clone().invert())
  // Full frame at 3:2: the long side spans the sensor's 36 mm (cameraOptics.ts verticalFov).
  const across = 18 / shot.camera.focal_mm
  const u = 0.5 + (0.5 * v.x) / (-v.z * across)
  const w = 0.5 - (0.5 * v.y) / ((-v.z * across * 2) / 3)
  if (!(v.z < 0 && u > 0.05 && u < 0.95 && w > 0.05 && w < 0.95)) return null
  return [u - 0.015, w - 0.0225, u + 0.015, w + 0.0225]
}

/** Rec. 709 luma of a region's mean [r, g, b]. */
const luma = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b

/** Frame times while the viewport turns, in a scene's rendered view in real-time GI. */
async function giFrameTimes(gpu, name) {
  const context = await gpu.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 })
  const server = new SceneServer()
  referenceScene(server, name, realtimeGI)
  const { page, errors } = await open(server, { context })
  await shading(page, '最终渲染')
  await waitFor(async () => (await page.evaluate(() => window.__sceneGPU.compiling)) === 0, `${name}: compiled`, 60_000)
  const { x, y } = await viewportCenter(page)
  await page.mouse.move(x, y)
  await orbitFrames(page, 1000)
  const stats = frameStats(await orbitFrames(page, 3000))
  assert.deepEqual(errors, [], `${name}: ${errors.join('\n')}`)
  await context.close()
  return stats
}

// --- W1 scene-display-look: the looks it changes and the ones it keeps ----------

const displayModes = [['线框', 'wireframe'], ['白模', 'clay'], ['材质预览', 'preview'], ['最终渲染', 'lit']]

/** A reference scene's viewport from the editor's default view in each of modes ([label, file name]), on gpu at 1600 × 1000, 2× pixels. */
async function viewportLooks(gpu, name, modes = displayModes, edit) {
  const context = await gpu.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 })
  const server = new SceneServer()
  referenceScene(server, name, edit)
  const { page, errors } = await open(server, { context })
  const { box } = await viewportCenter(page)
  const ground = { x: box.x, y: box.y + box.height * 0.75, width: box.width, height: box.height * 0.25 }
  await page.mouse.move(1, 1)
  const out = []
  for (const [mode, label] of modes) {
    await shading(page, mode)
    // New lights stay dark until compiled for the viewport's passes (objects/SceneLights.tsx).
    await waitFor(async () => (await page.evaluate(() => window.__sceneGPU.compiling)) === 0, `${name} ${mode}: compiled`, 60_000)
    const png = await settledShot(page, box)
    out.push({ label, file: `${name}-view-${label}.png`, png, all: await lumaStats(page, png, { level: 250 }), ground: await lumaStats(page, await settledShot(page, ground), { level: 250 }) })
  }
  assert.deepEqual(errors, [], `${name}: ${errors.join('\n')}`)
  await context.close()
  return out
}

const w1Baseline = new URL('../../.lti/features/2026-10-22-scene-world-environment/features/2026-10-22-scene-display-look/discovery/research/baseline/', import.meta.url)

// SCENE_E2E_LOOKS=<dir>: every reference scene's viewport in the four display
// modes on this machine's GPU, with looks.json measuring each picture and its
// lower quarter (ground). Run once before W1's renderer changes for the
// baseline (w1Baseline) and again after them.
if (process.env.SCENE_E2E_LOOKS) await check('looks: the reference scenes in every display mode on this machine’s GPU', async () => {
  const dir = process.env.SCENE_E2E_LOOKS
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const record = { machine: machineInfo(), chromium: gpu.version(), viewport: '1600 × 1000, 2× pixels', scenes: {} }
    const round = (s) => Object.fromEntries(Object.entries(s).map(([k, v]) => [k, Number(v.toFixed(4))]))
    for (const name of referenceNames) {
      record.scenes[name] = {}
      for (const look of await viewportLooks(gpu, name)) {
        await writeFile(`${dir}/${look.file}`, look.png)
        record.scenes[name][look.label] = { all: round(look.all), ground: round(look.ground) }
        console.log(`looks ${name} ${look.label}: mean ${look.all.mean.toFixed(1)}, clipped ${(look.all.bright * 100).toFixed(2)}%, ground ${look.ground.mean.toFixed(1)} (R−B ${(look.ground.r - look.ground.b).toFixed(1)})`)
      }
    }
    await writeFile(`${dir}/looks.json`, `${JSON.stringify(record, null, 2)}\n`)
  } finally {
    await gpu.close()
  }
})

// SCENE_E2E_W1=<dir> (AC-W1-3): wireframe and line art are what they were
// before W1, pixel for pixel, on this machine's GPU; sheets of any image
// that is not go to the directory.
if (process.env.SCENE_E2E_W1) await check('W1: wireframe and line art are unchanged on this machine’s GPU', async () => {
  const dir = process.env.SCENE_E2E_W1
  const gpu = await chromium.launch({ headless: true, args: metal })
  const off = []
  try {
    const page = await (await gpu.newContext()).newPage()
    const same = async (file, png) => {
      const m = await compareShots(page, readFileSync(new URL(file, w1Baseline)), png, 2)
      if (m.error || m.over > 0) {
        off.push(`${file}: ${m.error ?? `${m.over.toFixed(4)}% of pixels off by more than 2`}`)
        if (m.sheet) await writeFile(`${dir}/${file.replace('.png', '')}.jpg`, m.sheet)
      }
    }
    for (const name of referenceNames) {
      for (const look of await viewportLooks(gpu, name, [['线框', 'wireframe']])) await same(look.file, look.png)
      for (const img of (await exportReference(gpu, name)).images) if (img.pass === 'line') await same(img.file, img.png)
    }
  } finally {
    await gpu.close()
  }
  assert.deepEqual(off, [])
})

// --- R1 AC-R1-1 / AC-R1-4: the same pictures as the WebGL baseline --------------

const r0Baseline = new URL('../../.lti/features/2026-10-20-scene-webgpu-renderer/features/2026-10-21-scene-webgpu-spike/discovery/research/baseline/', import.meta.url)
// W1 (scene-display-look) changed clay (the studio light) and lit (AgX): their references since are W1's
// exports on WebGPU; line art did not change and stays against R0's.
const w1After = new URL('../../.lti/features/2026-10-22-scene-world-environment/features/2026-10-22-scene-display-look/discovery/research/after/', import.meta.url)
const referenceOf = (img) => (img.pass === 'line' ? { dir: r0Baseline, against: 'r0-webgl' } : { dir: w1After, against: 'w1-webgpu' })

/**
 * The thresholds of AC-R1-1, tightened after the first full run to 1.5× the
 * largest difference measured among the images within the Epic's limits
 * (line ≤ 0.1 / 0.05 %, clay and lit ≤ 1.5 / 1 %), never above them. An
 * image over its threshold goes to the owner; the threshold is not raised.
 */
const parityLimits = { line: { mean: 0.0016, over: 0.0026 }, clay: { mean: 1.5, over: 0.62 }, lit: { mean: 0.63, over: 0.18 } }

/** Mean difference per channel (0–255), the share of pixels with a channel off by more than limit (%), and a + b + difference (×8) side by side as a JPEG. */
async function compareShots(page, a, b, limit = 8) {
  const out = await page.evaluate(async ([a, b, limit]) => {
    const load = (src) => new Promise((resolve) => { const i = new Image(); i.onload = () => resolve(i); i.src = src })
    const [x, y] = await Promise.all([load(a), load(b)])
    const w = x.width
    const h = x.height
    if (y.width !== w || y.height !== h) return { error: `${w}×${h} against ${y.width}×${y.height}` }
    const pixels = (img) => {
      const c = document.createElement('canvas')
      c.width = w
      c.height = h
      const g = c.getContext('2d')
      g.drawImage(img, 0, 0)
      return g.getImageData(0, 0, w, h)
    }
    const p = pixels(x).data
    const q = pixels(y).data
    const diff = new ImageData(w, h)
    let sum = 0
    let over = 0
    for (let k = 0; k < p.length; k += 4) {
      let most = 0
      for (let c = 0; c < 3; c++) {
        const d = Math.abs(p[k + c] - q[k + c])
        sum += d
        most = Math.max(most, d)
        diff.data[k + c] = Math.min(255, d * 8)
      }
      diff.data[k + 3] = 255
      if (most > limit) over++
    }
    const sheet = document.createElement('canvas')
    const scale = 0.5
    sheet.width = Math.round(w * scale) * 3
    sheet.height = Math.round(h * scale)
    const g = sheet.getContext('2d')
    const d = document.createElement('canvas')
    d.width = w
    d.height = h
    d.getContext('2d').putImageData(diff, 0, 0)
    for (const [i, img] of [x, y, d].entries()) g.drawImage(img, i * Math.round(w * scale), 0, Math.round(w * scale), Math.round(h * scale))
    return { mean: sum / ((p.length / 4) * 3), over: (over / (p.length / 4)) * 100, sheet: sheet.toDataURL('image/jpeg', 0.85).split(',')[1] }
  }, [`data:image/png;base64,${a.toString('base64')}`, `data:image/png;base64,${b.toString('base64')}`, limit])
  return out.error ? out : { ...out, sheet: Buffer.from(out.sheet, 'base64') }
}

// SCENE_E2E_GPU=<dir>: the reference scenes on this machine's GPU against the
// R0 baseline (AC-R1-1), then the export once more through the WebGL2 backend
// against the WebGPU one (AC-R1-4); side-by-side sheets and parity.json go to
// the directory, and every image must be within its threshold.
if (process.env.SCENE_E2E_GPU) await check('parity: the reference scenes match the WebGL baseline, and the WebGL2 backend matches WebGPU', async () => {
  const dir = process.env.SCENE_E2E_GPU
  const gpu = await chromium.launch({ headless: true, args: metal })
  const rows = []
  const over = []
  const exports = {}
  const record = (against, file, pass, m) => {
    const limit = parityLimits[pass]
    const ok = !m.error && m.mean <= limit.mean && m.over <= limit.over
    rows.push({ against, file, mean: m.error ? null : Number(m.mean.toFixed(4)), over_percent: m.error ? null : Number(m.over.toFixed(4)), ok, ...(m.error ? { error: m.error } : {}) })
    if (!ok) over.push(`${against} ${file}: ${m.error ?? `mean ${m.mean.toFixed(3)}, > 8 ${m.over.toFixed(3)}% (limit ${limit.mean} / ${limit.over}%)`}`)
  }
  try {
    let page = null
    for (const name of referenceNames) {
      const webgpu = await exportReference(gpu, name)
      assert.ok(webgpu.backends.some((b) => b === 'scene renderer (viewport): webgpu'), `${name}: the viewport on WebGPU: ${webgpu.backends}`)
      assert.ok(webgpu.backends.some((b) => b === 'scene renderer (offscreen): webgpu'), `${name}: the export on WebGPU: ${webgpu.backends}`)
      page ??= await (await gpu.newContext()).newPage()
      for (const img of [...webgpu.images, webgpu.ortho]) {
        const reference = referenceOf(img)
        const m = await compareShots(page, readFileSync(new URL(img.file, reference.dir)), img.png)
        if (m.sheet) await writeFile(`${dir}/${img.file.replace('.png', '')}.jpg`, m.sheet)
        record(reference.against, img.file, img.pass, m)
      }
      const webgl = await exportReference(gpu, name, { forceWebGL: true })
      exports[name] = { webgpu_ms: webgpu.exportMs, webgl2_ms: webgl.exportMs }
      assert.ok(webgl.backends.some((b) => b === 'scene renderer (offscreen): webgl2'), `${name}: the export on WebGL2: ${webgl.backends}`)
      for (const img of webgl.images) {
        const m = await compareShots(page, webgpu.images.find((i) => i.file === img.file).png, img.png)
        if (m.sheet) await writeFile(`${dir}/${img.file.replace('.png', '')}-webgl2.jpg`, m.sheet)
        record('webgpu', img.file, img.pass, m)
      }
      console.log(`parity ${name}: ${rows.filter((r) => r.file.startsWith(`${name}-`) && r.ok).length}/${rows.filter((r) => r.file.startsWith(`${name}-`)).length} within`)
    }
    // AC-R1-8: no compatibility-mode device here; the workbench's branch for one (no MSAA, SMAA) against the MSAA picture, for the record.
    const compatibility = []
    for (const name of ['noon', 'materials']) {
      const msaa = await exportReference(gpu, name)
      const smaa = await exportReference(gpu, name, { forceCompatibility: true })
      for (const img of smaa.images) {
        if (img.pass === 'line') continue
        const m = await compareShots(page, msaa.images.find((i) => i.file === img.file).png, img.png)
        if (m.sheet) await writeFile(`${dir}/${img.file.replace('.png', '')}-smaa.jpg`, m.sheet)
        compatibility.push({ file: img.file, mean: Number(m.mean.toFixed(4)), over_percent: Number(m.over.toFixed(4)) })
      }
    }
    await writeFile(`${dir}/parity.json`, `${JSON.stringify({ machine: machineInfo(), chromium: gpu.version(), limits: parityLimits, exports, rows, compatibility }, null, 2)}\n`)
  } finally {
    await gpu.close()
  }
  assert.deepEqual(over, [], 'over the threshold: for the owner to look at')
})

// SCENE_E2E_WORKBENCH=<dir> (R2 AC-R2-3, last part): with the scenes' renderer the workbench, the reference scenes
// export as R1 drew them, within the frozen threshold (Epic AC-1: mean ≤ 0.05, no pixel off by more than 8).
// R1 kept no pictures, so its references are drawn first by R1's code on the same machine and browser:
// SCENE_E2E_WORKBENCH_WRITE=1 against a Vite server of develop writes them to <dir>; without it, this branch's
// exports are compared with them, and a sheet of each image over the threshold goes to <dir>/over.
if (process.env.SCENE_E2E_WORKBENCH) await check('workbench: the reference scenes export as R1 drew them', async () => {
  const dir = process.env.SCENE_E2E_WORKBENCH
  const gpu = await chromium.launch({ headless: true, args: metal })
  const rows = []
  try {
    let page = null
    for (const name of referenceNames) {
      const out = await exportReference(gpu, name)
      for (const img of [...out.images, out.ortho]) {
        if (process.env.SCENE_E2E_WORKBENCH_WRITE) {
          await writeFile(`${dir}/${img.file}`, img.png)
          continue
        }
        page ??= await (await gpu.newContext()).newPage()
        const m = await compareShots(page, readFileSync(`${dir}/${img.file}`), img.png)
        const ok = !m.error && m.mean <= 0.05 && m.over === 0
        if (!ok && m.sheet) await writeFile(`${dir}/over/${img.file.replace('.png', '')}.jpg`, m.sheet)
        rows.push({ file: img.file, mean: m.error ? null : Number(m.mean.toFixed(4)), over_percent: m.error ? null : Number(m.over.toFixed(4)), ok, ...(m.error ? { error: m.error } : {}) })
      }
      console.log(`workbench ${name}: ${out.images.length + 1} images`)
    }
    if (!process.env.SCENE_E2E_WORKBENCH_WRITE) await writeFile(`${dir}/workbench.json`, `${JSON.stringify({ machine: machineInfo(), chromium: gpu.version(), rows }, null, 2)}\n`)
  } finally {
    await gpu.close()
  }
  assert.deepEqual(rows.filter((r) => !r.ok), [])
})

// SCENE_E2E_LOOK=<dir>: the four display modes and an orthographic clay view
// of three reference scenes on this machine's GPU, the ball and the ground
// selected and the move gizmo up, the grid and the axis widget showing. Run
// on both sides of the WebGPU migration and compared by eye (R1 AC-R1-6).
const lookView = (ortho) => ({
  camera: ortho ? { position: [7, -9, 7], target: [0, 0, 0.5], ortho: true, zoom: 80 } : { position: [6, -8, 4], target: [0, 0, 0.6], ortho: false },
  selection: { selected: ['sobj_ball00000000000000000', 'sobj_ground'], active: 'sobj_ball00000000000000000' },
  tool: 'move', toolbar: true, sidebar: true, history: false,
})
if (process.env.SCENE_E2E_LOOK) await check('look: display modes and editor helpers on this machine’s GPU', async () => {
  const dir = process.env.SCENE_E2E_LOOK
  const gpu = await chromium.launch({ headless: true, args: ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-gpu'] })
  try {
    for (const name of ['noon', 'materials', 'room']) {
      for (const ortho of [false, true]) {
        const context = await gpu.newContext({ viewport: { width: 1280, height: 820 }, deviceScaleFactor: 2 })
        await context.addInitScript(([key, view]) => localStorage.setItem(key, JSON.stringify(view)), [`creative-scene-view:qa-account:${DOC}`, lookView(ortho)])
        const server = new SceneServer()
        referenceScene(server, name)
        // The ball of the noon yard; the other scenes get one in front.
        if (!server.scene.objects.some((o) => o.id === 'sobj_ball00000000000000000'))
          seed(server, [{ id: 'sobj_ball00000000000000000', kind: 'primitive', name: 'ball', order: 99, transform: { ...identity(), position: [0, 0, 1.5] }, primitive: { builtin: 'sphere@1', params: { radius: 0.4 } } }])
        const { page, errors } = await open(server, { context })
        const { box } = await viewportCenter(page)
        for (const mode of ortho ? ['白模'] : ['线框', '白模', '材质预览', '最终渲染']) {
          await shading(page, mode)
          // New lights stay dark until compiled for the viewport's passes (objects/SceneLights.tsx).
          await waitFor(async () => (await page.evaluate(() => window.__sceneGPU.compiling)) === 0, `${name} ${mode}: compiled`, 60_000)
          await writeFile(`${dir}/${name}-${ortho ? 'ortho' : 'persp'}-${mode}.png`, await settledShot(page, box))
        }
        assert.deepEqual(errors, [], `${name}: ${errors.join('\n')}`)
        await context.close()
      }
    }
  } finally {
    await gpu.close()
  }
})

// --- W2 scene-physical-sky: the other skies stay as they were ---------------------

const w2Baseline = new URL('../../.lti/features/2026-10-22-scene-world-environment/features/2026-10-22-scene-physical-sky/discovery/research/baseline/', import.meta.url)

/**
 * What W1's pictures (w1After) leave out, made from reference scenes: global
 * fog under the procedural and the solid sky, and a camera looking into the
 * procedural sun through depth of field, which the material output clamp must
 * leave alone.
 */
const w2Variants = {
  'noon-fog': {
    from: 'noon',
    edit(scene) {
      scene.environment.fog = { color: '#c8d0d8', near: 4, far: 40 }
    },
  },
  // Without fog: the fog covers the sky, sun and all.
  'noon-sun': {
    from: 'noon',
    edit(scene) {
      const sky = scene.environment.sky
      const facing = new Quaternion().setFromEuler(new Euler((sky.sun_elevation_deg * Math.PI) / 180, (sky.sun_azimuth_deg * Math.PI) / 180 + Math.PI, 0, 'YXZ'))
      scene.objects.push({
        parent_id: null, visible: true, locked: false,
        transform: { position: [0, 1.6, 4], rotation: facing.toArray(), scale: [1, 1, 1] },
        id: 'sobj_sun000000000000000000', kind: 'camera', name: 'sun', order: scene.objects.length,
        camera: { focal_mm: 35, depth_of_field: true, f_stop: 1.4, focus: 2 },
      })
    },
  },
  'room-fog': {
    from: 'room',
    edit(scene) {
      scene.environment.fog = { color: '#202428', near: 1, far: 12 }
    },
  },
}

/** The lit pictures of a scene that W2 must not change: its exports' lit images and the rendered viewport. */
async function litPictures(gpu, name, edit) {
  const pictures = (await exportReference(gpu, name, { edit })).images.filter((img) => img.pass === 'lit')
  const [view] = await viewportLooks(gpu, name, [['最终渲染', 'lit']], edit)
  return [...pictures, view]
}

// SCENE_E2E_W2_BASELINE=<dir>: the variants' lit pictures on this machine's
// GPU, taken before W2 changes the renderer (w2Baseline).
if (process.env.SCENE_E2E_W2_BASELINE) await check('W2 baseline: the variants’ lit pictures on this machine’s GPU', async () => {
  const dir = process.env.SCENE_E2E_W2_BASELINE
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const record = { machine: machineInfo(), chromium: gpu.version(), viewport: '1600 × 1000, 2× pixels', variants: {} }
    for (const [name, { from, edit }] of Object.entries(w2Variants)) {
      const files = []
      for (const img of await litPictures(gpu, from, edit)) {
        const file = img.file.replace(from, name)
        await writeFile(`${dir}/${file}`, img.png)
        files.push(file)
      }
      record.variants[name] = { from, files }
      console.log(`W2 baseline ${name}: ${files.join(', ')}`)
    }
    await writeFile(`${dir}/baseline.json`, `${JSON.stringify(record, null, 2)}\n`)
  } finally {
    await gpu.close()
  }
})

// SCENE_E2E_W2_SKIES=<dir> (AC-W2-6): under the procedural and the solid sky,
// lit exports (render_view draws through the same shoot) and the rendered
// viewport are what they were before W2, pixel for pixel, on this machine's
// GPU: the reference scenes against W1's pictures, the variants against
// w2Baseline. Sheets of any image that is not go to the directory.
if (process.env.SCENE_E2E_W2_SKIES) await check('W2 other skies: lit pictures are unchanged on this machine’s GPU', async () => {
  const dir = process.env.SCENE_E2E_W2_SKIES
  const gpu = await chromium.launch({ headless: true, args: metal })
  const off = []
  try {
    const page = await (await gpu.newContext()).newPage()
    const same = async (base, file, png) => {
      const m = await compareShots(page, readFileSync(new URL(file, base)), png, 2)
      if (m.error || m.over > 0) {
        off.push(`${file}: ${m.error ?? `${m.over.toFixed(4)}% of pixels off by more than 2`}`)
        if (m.sheet) await writeFile(`${dir}/${file.replace('.png', '')}.jpg`, m.sheet)
      }
    }
    for (const name of referenceNames) for (const img of await litPictures(gpu, name)) await same(w1After, img.file, img.png)
    for (const [name, { from, edit }] of Object.entries(w2Variants)) {
      for (const img of await litPictures(gpu, from, edit)) await same(w2Baseline, img.file.replace(from, name), img.png)
    }
  } finally {
    await gpu.close()
  }
  assert.deepEqual(off, [])
})

/**
 * The physical sky's LUTs drawn on the GPU against cpu.ts at the same
 * texels, in the page: two implementations of one atmosphere that share
 * only constants.ts. Errors are relative, over the channels whose value is
 * above floor; WebGL2 reads rows back flipped, so both orders are tried.
 */
async function atmosphereDrift(page, preset, sunElevationDeg) {
  return page.evaluate(async ([preset, sunElevationDeg]) => {
    const { createRenderer } = await import('/src/creative-scene/render/gpu.ts')
    const { atmosphereLuts } = await import('/src/creative-scene/world/atmosphere/luts.ts')
    const { CpuAtmosphere, transmittanceParams, skyViewParams } = await import('/src/creative-scene/world/atmosphere/cpu.ts')
    const { PRESETS } = await import('/src/creative-scene/world/atmosphere/constants.ts')
    const half = (h) => {
      const e = (h & 0x7c00) >> 10
      const f = h & 0x03ff
      const sign = h & 0x8000 ? -1 : 1
      if (e === 0) return sign * 2 ** -14 * (f / 1024)
      if (e === 0x1f) return f ? NaN : sign * Infinity
      return sign * 2 ** (e - 15) * (1 + f / 1024)
    }
    const gpu = await createRenderer({ canvas: document.createElement('canvas'), output: 'direct', role: 'offscreen' })
    const params = PRESETS[preset]
    const luts = atmosphereLuts()
    const sunMu = Math.sin((sunElevationDeg * Math.PI) / 180)
    luts.setAtmosphere(params)
    luts.setSun(sunMu, [1, 1, 1])
    luts.renderAtmosphere(gpu.renderer)
    luts.renderSkyView(gpu.renderer)
    const read = async (target) => {
      const raw = await gpu.renderer.readRenderTargetPixelsAsync(target, 0, 0, target.width, target.height)
      return raw instanceof Uint16Array ? Float32Array.from(raw, half) : Float32Array.from(raw)
    }
    const cpu = new CpuAtmosphere(params)
    /** Errors at an n × n grid of texels: cpuAt(u, v, out) is the CPU's value at a texel centre. */
    const compare = (data, target, n, floor, cpuAt) => {
      const { width: w, height: h } = target
      const out = new Float64Array(3)
      const stats = (flip) => {
        let sum = 0, count = 0, max = 0, nonFinite = 0
        for (let j = 0; j < n; j++) {
          for (let i = 0; i < n; i++) {
            const x = Math.floor(((i + 0.5) / n) * w)
            const y = Math.floor(((j + 0.5) / n) * h)
            cpuAt((x + 0.5) / w, (y + 0.5) / h, out)
            const row = flip ? h - 1 - y : y
            for (let c = 0; c < 3; c++) {
              const g = data[(row * w + x) * 4 + c]
              if (!Number.isFinite(g)) nonFinite++
              else if (Math.abs(out[c]) > floor) {
                const rel = Math.abs(g - out[c]) / Math.abs(out[c])
                sum += rel
                count++
                max = Math.max(max, rel)
              }
            }
          }
        }
        return { mean: sum / Math.max(1, count), max, count, nonFinite }
      }
      const a = stats(false)
      const b = stats(true)
      return a.mean <= b.mean ? { ...a, flipped: false } : { ...b, flipped: true }
    }
    const sun = [Math.sqrt(1 - sunMu * sunMu), sunMu, 0]
    const result = {
      backend: gpu.backend,
      transmittance: compare(await read(luts.transmittance), luts.transmittance, 12, 1e-4, (u, v, out) => {
        const { r, mu } = transmittanceParams(u, v)
        cpu.transmittance(r, mu, out)
      }),
      multiScattering: compare(await read(luts.multiScattering), luts.multiScattering, 6, 1e-6, (u, v, out) => cpu.multiScatteringTexel(u, v, out)),
      skyView: compare(await read(luts.skyView), luts.skyView, 10, 1e-6, (u, v, out) => {
        const { viewMu, lightCos } = skyViewParams(u, v, cpu.view, cpu.ground)
        const s = Math.sqrt(Math.max(0, 1 - viewMu * viewMu))
        cpu.skyRadiance([s * lightCos, viewMu, s * Math.sqrt(Math.max(0, 1 - lightCos * lightCos))], sun, out)
      }),
    }
    // The sky view as the sky draws it (sampleSkyView), toward directions across the sky and the ground:
    // elevation from −10° to 60° down the rows, azimuth from the sun's side to the far one across.
    // three as the app has it: the page cannot import a bare name, and a second copy would not share its renderer's classes.
    const lutsSource = await (await fetch('/src/creative-scene/world/atmosphere/luts.ts')).text()
    const dep = (name) => import(lutsSource.match(new RegExp(`from "(/node_modules/\\.vite/deps/${name}\\.js[^"]*)"`))[1])
    const { FloatType } = await dep('three')
    const tsl = await dep('three_tsl')
    const { QuadMesh, NodeMaterial, RenderTarget } = await dep('three_webgpu')
    const cols = 8, rows = 16
    const elevation = (j) => -10 + (70 * j) / (rows - 1)
    const azimuth = (i) => (180 * i) / (cols - 1)
    const target = new RenderTarget(cols, rows, { type: FloatType, depthBuffer: false })
    const material = new NodeMaterial()
    material.fragmentNode = tsl.Fn(() => {
      const p = tsl.uv()
      const el = tsl.floor(p.y.mul(rows)).mul(70 / (rows - 1)).sub(10).mul(Math.PI / 180)
      const az = tsl.floor(p.x.mul(cols)).mul(180 / (cols - 1)).mul(Math.PI / 180)
      const d = tsl.vec3(tsl.cos(el).mul(tsl.cos(az)), tsl.sin(el), tsl.cos(el).mul(tsl.sin(az)))
      return tsl.vec4(luts.sampleSkyView(d, tsl.vec3(...sun)), 1)
    })()
    const quad = new QuadMesh(material)
    gpu.renderer.setRenderTarget(target)
    quad.render(gpu.renderer)
    gpu.renderer.setRenderTarget(null)
    {
      const data = await read(target)
      const out = new Float64Array(3)
      const stats = (flip) => {
        let sum = 0, count = 0, max = 0, nonFinite = 0
        for (let j = 0; j < rows; j++) {
          for (let i = 0; i < cols; i++) {
            const el = (elevation(j) * Math.PI) / 180
            const az = (azimuth(i) * Math.PI) / 180
            cpu.skyRadiance([Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az)], sun, out)
            const row = flip ? rows - 1 - j : j
            for (let c = 0; c < 3; c++) {
              const g = data[(row * cols + i) * 4 + c]
              if (!Number.isFinite(g)) nonFinite++
              else if (Math.abs(out[c]) > 1e-6) {
                const rel = Math.abs(g - out[c]) / Math.abs(out[c])
                sum += rel
                count++
                max = Math.max(max, rel)
              }
            }
          }
        }
        return { mean: sum / Math.max(1, count), max, count, nonFinite }
      }
      const a = stats(false)
      const b = stats(true)
      result.skyDirections = a.mean <= b.mean ? { ...a, flipped: false } : { ...b, flipped: true }
    }
    target.dispose()
    material.dispose()
    luts.dispose()
    gpu.dispose()
    return result
  }, [preset, sunElevationDeg])
}

// W2 (design「大气 LUT 与重算」): the GPU's LUTs and the CPU's tables are two
// implementations of one atmosphere; a constant or a formula changed on one
// side only shows here. With tables of one size the two agree to about
// 0.2 % (half floats, the GPU's filtering); the thresholds leave room for
// that and no more.
await check('W2 atmosphere drift: the GPU LUTs agree with the CPU at their texels', async () => {
  const server = new SceneServer()
  // SCENE_E2E_W2_METAL: on this machine's GPU (the WebGPU backend) rather than SwiftShader's WebGL2.
  const gpu = process.env.SCENE_E2E_W2_METAL ? await chromium.launch({ headless: true, args: metal }) : null
  const { context, page, errors } = await open(server, gpu ? { context: await gpu.newContext() } : {})
  // The multiple scattering's largest relative errors are on texels near 0 (the sun below the horizon), a few 1e-5 off.
  const limits = { transmittance: [0.002, 0.01], multiScattering: [0.005, 0.05], skyView: [0.005, 0.03], skyDirections: [0.02, 0.1] }
  for (const [preset, elevation] of [['clear', 30], ['dust', 8], ['highland', -3]]) {
    const out = await atmosphereDrift(page, preset, elevation)
    console.log(`W2 drift ${preset} at ${elevation}° (${out.backend}): ${['transmittance', 'multiScattering', 'skyView', 'skyDirections'].map((k) => `${k} mean ${(out[k].mean * 100).toFixed(2)}% max ${(out[k].max * 100).toFixed(2)}% (${out[k].count}${out[k].flipped ? ', rows flipped' : ''})`).join(', ')}`)
    for (const [lut, [mean, max]] of Object.entries(limits)) {
      const r = out[lut]
      assert.equal(r.nonFinite, 0, `${preset} ${lut}: no Inf or NaN`)
      assert.ok(r.count > 20, `${preset} ${lut}: compared ${r.count}`)
      assert.ok(r.mean <= mean && r.max <= max, `${preset} at ${elevation}°, ${lut}: mean ${(r.mean * 100).toFixed(2)}%, max ${(r.max * 100).toFixed(2)}%`)
    }
  }
  assert.deepEqual(errors, [])
  await context.close()
  await gpu?.close()
})

// --- W2 physical sky: exposure, the sun and lamps (AC-W2-3, AC-W2-4, AC-W2-5) -------

/** The physical yard (scripts/fixtures/scene-reference): Shanghai on 2026-09-23 at noon, in the golden hour (17:30) and 20 minutes after sunset (18:10); its camera exposed by sunny 16 and its kin. */
const physicalNames = ['physical-noon', 'physical-golden', 'physical-dusk']

/** The yard opened in the rendered view at the editor's default view; change(ops) writes as another session would and waits for the picture. */
async function physicalYard(name, edit) {
  const server = new SceneServer()
  // W2's checks expose the free view by hand at render.exposure_ev100; W3's that want ambient metering say so.
  referenceScene(server, name, (scene) => {
    scene.render.exposure_mode = 'manual'
    edit?.(scene)
  })
  const { context, page, errors } = await open(server, { query: '?export=1' })
  const { box } = await viewportCenter(page)
  await page.mouse.move(1, 1)
  await shading(page, '最终渲染')
  const settle = async () => {
    await waitFor(async () => (await page.evaluate(() => window.__sceneGPU.compiling)) === 0, `${name}: compiled`, 60_000)
    // The sky light is made at most every 200 ms.
    await sleep(400)
    return settledShot(page, box)
  }
  const change = async (ops) => {
    server.external(ops)
    await page.evaluate(() => window.__invalidate())
    return settle()
  }
  const sky = (patch) => [{ op: 'set_environment', environment: { ...server.scene.environment, sky: { ...server.scene.environment.sky, ...patch } } }]
  return { server, context, page, errors, box, settle, change, sky }
}

/** The metered EV of a physical sky: incident light on level ground (world/exposure.ts environmentEV), worked out in the page as PhysicalLighting does. */
async function meteredEV(page, sky) {
  return page.evaluate(async (sky) => {
    const { physicalSun, sunVector } = await import('/src/creative-scene/world/astro.ts')
    const { sunAbove } = await import('/src/creative-scene/world/atmosphere/constants.ts')
    const { CpuAtmosphere } = await import('/src/creative-scene/world/atmosphere/cpu.ts')
    const { environmentEV } = await import('/src/creative-scene/world/exposure.ts')
    const where = physicalSun(sky)
    const day = new CpuAtmosphere(sky).daylight(sunVector(where.elevationDeg, where.azimuthDeg).y, sunAbove(sky.sun_strength, sky.sun_temperature_k))
    return environmentEV(day.horizontal)
  }, sky)
}

// SCENE_E2E_W2_PICTURES=<dir>: the physical yard's exports (each camera at its
// own exposure) for a look, on this machine's GPU when SCENE_E2E_W2_METAL is set.
if (process.env.SCENE_E2E_W2_PICTURES) await check('W2 pictures: the physical yard exported at noon, in the golden hour and after sunset', async () => {
  const dir = process.env.SCENE_E2E_W2_PICTURES
  const gpu = await chromium.launch({ headless: true, args: process.env.SCENE_E2E_W2_METAL ? metal : [] })
  try {
    for (const name of physicalNames) {
      const out = await exportReference(gpu, name)
      for (const img of out.images.filter((i) => i.pass === 'lit')) await writeFile(`${dir}/${img.file}`, img.png)
      const [view] = await viewportLooks(gpu, name, [['最终渲染', 'lit']])
      await writeFile(`${dir}/${view.file}`, view.png)
      console.log(`W2 pictures ${name}: viewport mean ${view.all.mean.toFixed(0)}`)
    }
  } finally {
    await gpu.close()
  }
})

await check('W2 sunny 16: noon at EV100 15 exposes the yard; 20 minutes after sunset meters 5 stops lower and comes out dark at the same exposure', async () => {
  const { server, context, page, errors, settle, change, sky } = await physicalYard('physical-noon')
  const noon = await lumaStats(page, await settle(), { level: 250 })
  await shot(page, 'w2-noon-ev15')
  const noonEV = await meteredEV(page, server.scene.environment.sky)
  const dusk = await lumaStats(page, await change(sky({ local_time: '18:10' })), { level: 250 })
  await shot(page, 'w2-dusk-ev15')
  const duskEV = await meteredEV(page, server.scene.environment.sky)
  console.log(`W2 sunny 16: noon meters EV ${noonEV.toFixed(1)}, mean ${noon.mean.toFixed(0)} (rgb ${[noon.r, noon.g, noon.b].map((v) => v.toFixed(0))}), clipped ${(noon.bright * 100).toFixed(2)}%; dusk meters EV ${duskEV.toFixed(1)}, mean ${dusk.mean.toFixed(1)}`)
  assert.ok(Math.abs(noonEV - 15) < 1, 'a clear noon meters about sunny 16')
  assert.ok(noon.mean > 120 && noon.mean < 220 && noon.bright < 0.01, 'exposed: neither dark nor blown')
  assert.ok(Math.abs(noon.r - noon.b) < 15, 'daylight is about neutral')
  assert.ok(noonEV - duskEV >= 5, 'after sunset the light is 5 stops down or more')
  assert.ok(dusk.mean < noon.mean / 4, 'and at noon’s exposure the yard is dark')
  assert.deepEqual(errors, [])
  await context.close()
})

await check('W2 exposure and the sun: the camera view at the camera’s EV100, equal exposures alike, the sun’s strength in stops and its colour temperature', async () => {
  const { server, context, page, errors, settle, change, sky } = await physicalYard('physical-noon')
  const camera = server.scene.objects.find((o) => o.kind === 'camera')
  const lens = (patch) => [{ op: 'update_objects', updates: [{ object_id: camera.id, camera: patch }] }]
  const off = async (a, b) => (await compareShots(page, a, b, 2)).over
  const free = await settle()
  // 0 looks through the scene's camera, at f/16, 1/125 s, ISO 100: EV100 15 like the default exposure.
  await focusEditor(page)
  await page.keyboard.press('0')
  const base = await settle()
  await shot(page, 'w2-camera-f16')
  assert.ok((await pixelDiff(page, free, base)) > 0.05, 'the camera view is the camera’s picture')
  // The free view follows the default exposure; the camera view does not.
  await change([{ op: 'set_render', render: { exposure_ev100: 12 } }])
  assert.ok((await off(base, await settle())) < 0.05, 'the camera view keeps its own exposure')
  const sameEV = await change(lens({ f_stop: 8, shutter_s: 1 / 500 }))
  const two = await change(lens({ shutter_s: 1 / 125 }))
  await shot(page, 'w2-camera-f8')
  const strong = await change([...lens({ f_stop: 16 }), ...sky({ sun_strength: 4 })])
  const warm = await change(sky({ sun_strength: 1, sun_temperature_k: 3000 }))
  await shot(page, 'w2-camera-3000k')
  // Left out, the colour temperature and strength are filled in (state/apply.ts completeSky): 6500 K, 1.
  const { sun_temperature_k: _k, sun_strength: _s, ...unset } = server.scene.environment.sky
  const plain = await change([{ op: 'set_environment', environment: { ...server.scene.environment, sky: unset } }])
  const [b, t, w] = [await lumaStats(page, base), await lumaStats(page, two), await lumaStats(page, warm)]
  const measured = { sameEV: await off(base, sameEV), strongVsTwo: await off(two, strong), unset: await off(base, plain) }
  console.log(`W2 exposure: f/16 mean ${b.mean.toFixed(0)}, f/8 ${t.mean.toFixed(0)}; off by more than 2: same EV ${measured.sameEV.toFixed(3)}%, strength 4 against f/8 ${measured.strongVsTwo.toFixed(3)}%, unset against 6500 K ${measured.unset.toFixed(3)}%; R/B ${(b.r / b.b).toFixed(2)} → ${(w.r / w.b).toFixed(2)} at 3000 K`)
  assert.ok(measured.sameEV < 0.05, 'f/8 at 1/500 s is f/16 at 1/125 s')
  assert.ok(t.mean > b.mean * 1.3, 'two stops more is brighter')
  assert.ok(measured.strongVsTwo < 1, 'a sun 4 × as strong is two stops more light, sky and all')
  assert.equal(measured.unset, 0, 'the colour temperature and strength left out are 6500 K and 1')
  assert.ok(w.r / w.b > (b.r / b.b) * 1.1, 'a lower colour temperature is warmer')
  assert.deepEqual(errors, [])
  await context.close()
})

await check('W2 lamps, emission and fog: invisible at noon, they show after sunset; fog is as bright as the lit ground', async () => {
  // The lamp and the sign stand in the yard throughout (the editor draws the lamp's icon); only their light is turned up.
  const bulb = (intensity) => ({ type: 'point', color: '#ffd9b0', intensity, cast_shadow: false, distance: 0, decay: 2 })
  const lamp = { id: gid('lamp'), kind: 'light', name: 'lamp', order: 30, transform: { ...identity(), position: [-0.5, 1.2, 1] }, light: bulb(0) }
  // A grey sign. (On a near-black board, 2 % of the sun's light, 50 cd/m² is about a tenth more: that shows, as it would.)
  const glow = (intensity) => ({ preset: 'principled@1', params: { color: '#808080', emissive: '#ffffff', emissive_intensity: intensity } })
  const sign = boxOf('sign', 31, { position: [1.8, 0, 1.5] }, { width: 0.5, height: 0.5, depth: 0.05 }, glow(0))
  const { server, context, page, errors, settle, change, sky } = await physicalYard('physical-noon', (scene) => {
    for (const o of [lamp, sign]) scene.objects.push({ parent_id: null, visible: true, locked: false, ...o })
  })
  const off = async (a, b) => (await compareShots(page, a, b, 2)).over
  const bare = await settle()
  const addLamp = [{ op: 'update_objects', updates: [{ object_id: lamp.id, light: bulb(40) }] }]
  const turnUp = [{ op: 'update_objects', updates: [{ object_id: sign.id, material_slots: { main: glow(50) } }] }]
  const add = [...addLamp, ...turnUp]
  const remove = [{ op: 'update_objects', updates: [{ object_id: lamp.id, light: bulb(0) }, { object_id: sign.id, material_slots: { main: glow(0) } }] }]
  const withLamp = await change(addLamp)
  const lampOff = await off(bare, withLamp)
  const signOff = await off(withLamp, await change(turnUp))
  // After sunset at the dusk camera's exposure (EV100 about 6).
  await change([...remove, ...sky({ local_time: '18:10' }), { op: 'set_render', render: { exposure_ev100: 6 } }])
  const night = await settle()
  const lit = await change(add)
  await shot(page, 'w2-dusk-lamp')
  const nightOff = await off(night, lit)
  const [n, l] = [await lumaStats(page, night), await lumaStats(page, lit)]
  console.log(`W2 lamps: at noon the lamp changes ${lampOff.toFixed(4)}% of pixels, the sign's emission ${signOff.toFixed(4)}%; after sunset both ${nightOff.toFixed(2)}%, mean ${n.mean.toFixed(1)} → ${l.mean.toFixed(1)}`)
  assert.ok(lampOff <= 0.01, 'a 40 cd lamp does not show at noon')
  assert.ok(signOff <= 0.01, 'nor 50 cd/m² of emission on a grey sign')
  assert.ok(nightOff > 1 && l.mean > n.mean, 'after sunset they light the yard')

  // Fog at noon over grey ground: the fogged distance against the lit ground near by.
  await change([...remove, ...sky({ local_time: '12:00' }), { op: 'set_render', render: { exposure_ev100: 15 } }])
  const fogged = await change([{ op: 'set_environment', environment: { ...server.scene.environment, fog: { color: '#b4b4b4', near: 3, far: 25 } } }])
  await shot(page, 'w2-noon-fog')
  const { box } = await viewportCenter(page)
  const far = await lumaStats(page, await settledShot(page, { x: box.x, y: box.y, width: box.width, height: box.height * 0.15 }))
  const near = await lumaStats(page, await settledShot(page, { x: box.x, y: box.y + box.height * 0.85, width: box.width, height: box.height * 0.15 }))
  console.log(`W2 fog: the fogged distance ${far.mean.toFixed(0)}, the ground near by ${near.mean.toFixed(0)}`)
  assert.ok(fogged && far.mean > near.mean * 0.75 && far.mean < near.mean * 1.35, 'the fog is lit like the ground under it')
  assert.deepEqual(errors, [])
  await context.close()
})

await check('W2 back to another sky: switching the physical sky off leaves the lit view as it was, fog and all', async () => {
  const fog = { color: '#c8d0d8', near: 4, far: 40 }
  const { server, context, page, errors, settle, change } = await physicalYard('noon', (scene) => {
    scene.environment.fog = fog
  })
  const before = await settle()
  const procedural = server.scene.environment
  const physical = JSON.parse(readFileSync(new URL('fixtures/scene-reference/physical-noon.json', import.meta.url), 'utf8')).environment.sky
  await change([{ op: 'set_environment', environment: { ...procedural, sky: physical } }])
  const back = await change([{ op: 'set_environment', environment: procedural }])
  const m = await compareShots(page, before, back, 0)
  assert.ok(!m.error && m.over === 0, `the procedural sky as before (${m.error ?? `${m.over.toFixed(4)}% differ`})`)
  assert.deepEqual(errors, [])
  await context.close()
})

// SCENE_E2E_W2_GPU=<dir> (AC-W2-8): the physical yard on this machine's GPU,
// exported on WebGPU and again on the WebGL2 backend. Pictures with the scene
// in them are held to R1's lit threshold; a camera looking up at the sky
// alone to a mean of 0.5 and 0.05 % of pixels off by more than 8. Sheets and
// w2-parity.json go to the directory.
const skyOnly = { mean: 0.5, over: 0.05 }
const lookingUp = (scene) => {
  const up = (35 * Math.PI) / 180
  scene.objects.push({
    parent_id: null, visible: true, locked: false, id: 'sobj_skyup00000000000000000', kind: 'camera', name: 'sky', order: scene.objects.length + 20,
    transform: { position: [0, 1.6, 4], rotation: [Math.sin(up / 2), 0, 0, Math.cos(up / 2)], scale: [1, 1, 1] },
    camera: { focal_mm: 35, f_stop: 2.8, shutter_s: scene.objects.find((o) => o.kind === 'camera').camera.shutter_s, iso: scene.objects.find((o) => o.kind === 'camera').camera.iso },
  })
  // The scene's camera's EV100 for the sky camera too: same ISO and shutter, its aperture matched.
  scene.objects.at(-1).camera.f_stop = scene.objects.find((o) => o.kind === 'camera').camera.f_stop
}
if (process.env.SCENE_E2E_W2_GPU) await check('W2 parity: the physical yard on WebGPU and on the WebGL2 backend', async () => {
  const dir = process.env.SCENE_E2E_W2_GPU
  const gpu = await chromium.launch({ headless: true, args: metal })
  const rows = []
  const over = []
  try {
    const page = await (await gpu.newContext()).newPage()
    for (const name of physicalNames) {
      const webgpu = await exportReference(gpu, name, { edit: lookingUp })
      const webgl = await exportReference(gpu, name, { edit: lookingUp, forceWebGL: true })
      assert.ok(webgpu.backends.some((b) => b === 'scene renderer (offscreen): webgpu'), `${name}: ${webgpu.backends}`)
      assert.ok(webgl.backends.some((b) => b === 'scene renderer (offscreen): webgl2'), `${name}: ${webgl.backends}`)
      for (const img of webgl.images.filter((i) => i.pass === 'lit')) {
        const m = await compareShots(page, webgpu.images.find((i) => i.file === img.file).png, img.png)
        const limit = img.file.includes('-sky-') ? skyOnly : parityLimits.lit
        const ok = !m.error && m.mean <= limit.mean && m.over <= limit.over
        if (m.sheet) await writeFile(`${dir}/${img.file.replace('.png', '')}-webgl2.jpg`, m.sheet)
        rows.push({ file: img.file, mean: m.error ? null : Number(m.mean.toFixed(4)), over_percent: m.error ? null : Number(m.over.toFixed(4)), limit, ok })
        if (!ok) over.push(`${img.file}: ${m.error ?? `mean ${m.mean.toFixed(3)}, > 8 ${m.over.toFixed(3)}%`}`)
        console.log(`W2 parity ${img.file}: mean ${m.mean?.toFixed(3)}, > 8 ${m.over?.toFixed(4)}%${ok ? '' : ' (over)'}`)
      }
    }
    await writeFile(`${dir}/w2-parity.json`, `${JSON.stringify({ machine: machineInfo(), chromium: gpu.version(), limits: { scene: parityLimits.lit, sky: skyOnly }, rows }, null, 2)}\n`)
  } finally {
    await gpu.close()
  }
  assert.deepEqual(over, [], 'over the threshold: for the owner to look at')
})

// SCENE_E2E_W2_EVIDENCE=<dir> (W2 tasks 8.2, for the owner), this machine's GPU: the physical yard's lit
// exports, each camera exposed at the EV its light meters (environmentEV), so the pictures compare by
// colour and air rather than by brightness. The four presets at noon and in the golden hour; the plateau
// at a low sun looking level at the horizon; a clear sunset with the sun in the picture at 8K; the sun at
// −6° to −9° (twilight); and noon under the physical sky at EV100 15 against the procedural noon at EV 0.
if (process.env.SCENE_E2E_W2_EVIDENCE) await check('W2 evidence: presets, the plateau’s horizon, the sunset at 8K, twilight, and noon against the procedural sky', async () => {
  const dir = process.env.SCENE_E2E_W2_EVIDENCE
  const gpu = await chromium.launch({ headless: true, args: metal })
  const notes = {}
  try {
    const meter = await (await gpu.newContext()).newPage()
    await meter.goto(`${base}/`)
    const baseSky = JSON.parse(readFileSync(new URL('fixtures/scene-reference/physical-noon.json', import.meta.url), 'utf8')).environment.sky
    const presets = { clear: {}, haze: { dust_density: 12 }, highland: { altitude_m: 4000, dust_density: 0.2 }, dust: { dust_density: 40 } }
    /** The yard with this sky, every camera exposed at f/8 and ISO 100 for the metered EV; only the cameras kept. */
    const shoot = async (file, sky, { cameras, resolution } = {}) => {
      const ev = await meteredEV(meter, sky)
      const edit = (scene) => {
        scene.environment.sky = sky
        if (resolution) scene.render.resolution = resolution
        if (cameras) scene.objects = [...scene.objects.filter((o) => o.kind !== 'camera'), ...cameras]
        for (const o of scene.objects) if (o.kind === 'camera') o.camera = { ...o.camera, f_stop: 8, iso: 100, shutter_s: 64 / 2 ** ev }
      }
      const out = await exportReference(gpu, 'physical-noon', { edit })
      for (const img of out.images.filter((i) => i.pass === 'lit')) await writeFile(`${dir}/${file}-${img.file.split('-').at(-2)}.png`, img.png)
      notes[file] = { metered_ev100: Number(ev.toFixed(2)), sky: { local_time: sky.local_time, altitude_m: sky.altitude_m, dust_density: sky.dust_density } }
      console.log(`W2 evidence ${file}: metered EV100 ${ev.toFixed(1)}`)
      return out
    }
    const level = (name, yawDeg, position = [0, 1.6, 4]) => ({
      parent_id: null, visible: true, locked: false, id: gid(`ev${name}`), kind: 'camera', name, order: 50,
      transform: { position, rotation: [0, Math.sin((yawDeg * Math.PI) / 360), 0, Math.cos((yawDeg * Math.PI) / 360)], scale: [1, 1, 1] },
      camera: { focal_mm: 35 },
    })
    for (const [name, patch] of Object.entries(presets)) {
      await shoot(`preset-${name}-noon`, { ...baseSky, ...patch, local_time: '12:00' })
      await shoot(`preset-${name}-golden`, { ...baseSky, ...patch, local_time: '17:30' })
    }
    // The plateau at a low sun, level with the horizon: no sea-level band between the ground and the sky.
    await shoot('highland-horizon', { ...baseSky, ...presets.highland, local_time: '17:40' }, { cameras: [level('horizon', 0)] })
    // A clear sunset with the sun in the picture (it sets in the west, the scene's −X with north at 180°), at 8K.
    await shoot('sunset-8k', { ...baseSky, local_time: '17:45' }, { cameras: [level('sunset', 90)], resolution: '8k' })
    // Twilight: Shanghai on 2026-09-23 has the sun at about −6° at 18:16 and −9° at 18:30.
    for (const t of ['18:16', '18:23', '18:30']) await shoot(`twilight-${t.replace(':', '')}`, { ...baseSky, local_time: t })
    // Noon: the physical sky at EV100 15 (sunny 16) against the procedural noon at EV 0.
    const physicalNoon = await exportReference(gpu, 'physical-noon')
    const proceduralNoon = await exportReference(gpu, 'noon')
    const lit = (out) => out.images.find((i) => i.pass === 'lit' && i.file.includes('-shot-')).png
    const [p, q] = [await lumaStats(meter, lit(physicalNoon)), await lumaStats(meter, lit(proceduralNoon))]
    await writeFile(`${dir}/noon-physical-ev15.png`, lit(physicalNoon))
    await writeFile(`${dir}/noon-procedural-ev0.png`, lit(proceduralNoon))
    notes.noon = { physical_mean: Number(p.mean.toFixed(1)), procedural_mean: Number(q.mean.toFixed(1)) }
    console.log(`W2 evidence noon: physical at EV100 15 mean ${p.mean.toFixed(1)}, procedural at EV 0 mean ${q.mean.toFixed(1)}`)
    await writeFile(`${dir}/evidence.json`, `${JSON.stringify({ machine: machineInfo(), chromium: gpu.version(), notes }, null, 2)}\n`)
  } finally {
    await gpu.close()
  }
})

// --- W2 the environment tab under a physical sky (AC-W2-1, AC-W2-2, AC-W2-12) ----------

/** The noon yard in the rendered view, its sky switched to physical from the environment tab. */
async function physicalTab(edit) {
  const server = new SceneServer()
  referenceScene(server, 'noon', edit)
  const { context, page, errors } = await open(server)
  const { box } = await viewportCenter(page)
  await page.mouse.move(1, 1)
  await shading(page, '最终渲染')
  await page.getByRole('combobox', { name: '天空类型' }).selectOption('physical')
  await waitFor(() => server.scene.environment.sky.kind === 'physical', 'the physical sky written')
  await saved(page)
  const settle = async () => {
    await waitFor(async () => (await page.evaluate(() => window.__sceneGPU.compiling)) === 0, 'compiled', 60_000)
    await sleep(400)
    return settledShot(page, box)
  }
  const sky = () => server.scene.environment.sky
  /** Sets the local time slider to hh:mm and waits for it to be written. */
  const time = async (hhmm) => {
    const [h, m] = hhmm.split(':').map(Number)
    await page.getByRole('slider', { name: '当地时刻' }).fill(String(h * 60 + m))
    await waitFor(() => sky().local_time === hhmm, `local time ${hhmm}`)
  }
  return { server, context, page, errors, box, settle, sky, time }
}

await check('W2 environment tab: the physical sky with its defaults and today’s date, a city from the search with GeoNames credited, the ambient light off', async () => {
  const { server, context, page, errors, sky } = await physicalTab()
  const today = await page.evaluate(() => {
    const d = new Date()
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  })
  assert.deepEqual(server.commands.at(-1).payload.operations.map((o) => o.op), ['set_environment'])
  assert.deepEqual(
    { ...sky(), date: undefined },
    { kind: 'physical', sun_mode: 'location', latitude_deg: 31.2304, longitude_deg: 121.4737, timezone: 'Asia/Shanghai', place: '', date: undefined, local_time: '12:00', north_azimuth_deg: 180, sun_elevation_deg: 35, sun_azimuth_deg: 135, altitude_m: 0, air_density: 1, dust_density: 1, ozone_density: 1, sun_disc: true, sun_size_deg: 0.545, sun_strength: 1, sun_temperature_k: 6500, night: { moon: true, stars: true, milky_way: true, moon_strength: 1, moon_temperature_k: 6500, stars_strength: 1, stars_temperature_k: 6500, night_look: 1 }, aerial_perspective: { enabled: true, distance_scale: 1 } },
  )
  assert.equal(sky().date, today, 'today, on this machine')
  assert.deepEqual(server.scene.environment.ambient, { color: '#ffffff', intensity: 0.4 }, 'the rest of the environment stays')
  const ambient = page.locator('fieldset', { has: page.locator('legend', { hasText: '环境光' }) })
  assert.ok(await ambient.evaluate((f) => f.disabled), 'the ambient light is greyed out')
  await page.getByText('物理天空下天空光由大气算出，环境光不生效').waitFor()

  // The city table is fetched when the search box is first used, not with the editor (gzip about 160 KB).
  const asked = []
  page.on('request', (r) => r.url().includes('cities.json') && asked.push(r.url()))
  assert.equal(await page.evaluate(() => performance.getEntriesByType('resource').some((e) => e.name.includes('cities.json'))), false, 'not loaded with the editor')
  const search = page.getByRole('combobox', { name: '城市' })
  await search.focus()
  await waitFor(() => asked.length > 0, 'loaded on first focus')
  await search.fill('伦敦')
  const list = page.getByRole('listbox', { name: '城市' })
  await waitFor(async () => (await list.getByRole('option').count()) >= 2, 'results')
  assert.deepEqual((await list.getByRole('option').allTextContents()).slice(0, 2), ['伦敦 · 英国', '伦敦 · 加拿大'])
  const credit = page.getByRole('link', { name: 'GeoNames（CC BY 4.0），已修改' })
  assert.equal(await credit.getAttribute('href'), 'https://www.geonames.org/')
  await shot(page, 'w2-city-search')
  await search.fill('成都')
  await list.getByRole('option', { name: '成都 · 中国' }).click()
  await waitFor(() => sky().place === '成都', 'the city written')
  assert.deepEqual([sky().latitude_deg, sky().longitude_deg, sky().timezone], [30.67, 104.07, 'Asia/Shanghai'])
  assert.equal(server.commands.at(-1).payload.operations.length, 1, 'in one write')
  await saved(page)
  // A latitude typed in is no longer that city.
  const latitude = page.getByRole('spinbutton', { name: '纬度（°）' })
  await latitude.fill('30.5')
  await latitude.press('Enter')
  await waitFor(() => sky().latitude_deg === 30.5, 'latitude written')
  assert.equal(sky().place, '', 'the place is cleared')
  await page.getByRole('combobox', { name: '时区' }).selectOption('Asia/Tokyo')
  await waitFor(() => sky().timezone === 'Asia/Tokyo', 'time zone written')
  assert.deepEqual(errors, [])
  await context.close()
})

await check('W2 environment tab: the time of day moves the sun and shows the day’s hours; north turns the shadows; in Sydney the noon sun is in the north', async () => {
  const { context, page, errors, settle, sky, time } = await physicalTab()
  await page.getByLabel('日期').fill('2026-06-21')
  await waitFor(() => sky().date === '2026-06-21', 'date written')
  const evidence = process.env.SCENE_E2E_W2_EVIDENCE
  const elevations = []
  for (const hhmm of ['05:00', '06:00', '08:00', '10:00', '12:00', '14:00', '16:00', '18:00', '19:00', '20:00']) {
    await time(hhmm)
    const png = await settle()
    elevations.push(Number((await page.getByRole('status', { name: '太阳高度' }).textContent()).replace(/[^\d.−-]/g, '').replace('−', '-')))
    if (evidence) await writeFile(`${evidence}/shanghai-solstice-${hhmm.replace(':', '')}.png`, png)
  }
  console.log(`W2 Shanghai on the solstice: elevation ${elevations.join(', ')}`)
  assert.ok(elevations[0] < 2 && elevations[4] > 80 && elevations.at(-1) < 0, 'below the horizon at 05:00 and 20:00, about 82° at noon')
  const day = await page.getByRole('region', { name: '太阳的一天' }).textContent()
  assert.match(day, /日出 04:5\d/)
  assert.match(day, /日落 19:0\d/)
  assert.match(day, /黄金时刻/)
  assert.match(day, /蓝调时刻/)
  // A day's dragging folds into one step per pause (merge key environment.local_time).

  await time('16:00')
  const before = await settle()
  await page.getByRole('slider', { name: '正北方向（°）' }).fill('90')
  await waitFor(() => sky().north_azimuth_deg === 90, 'north written')
  const turned = await settle()
  const turn = await pixelDiff(page, before, turned)
  if (process.env.SCENE_E2E_SHOTS) for (const [n, png] of [['before', before], ['turned', turned]]) await writeFile(`${process.env.SCENE_E2E_SHOTS}/w2-north-${n}.png`, png)
  assert.ok(turn > 0.01, `the shadows turn with north (${(turn * 100).toFixed(2)}% of pixels)`)

  await page.getByRole('combobox', { name: '城市' }).fill('悉尼')
  await page.getByRole('listbox', { name: '城市' }).getByRole('option', { name: '悉尼 · 澳大利亚' }).click()
  await waitFor(() => sky().timezone === 'Australia/Sydney', 'Sydney')
  await time('12:00')
  const bearing = Number((await page.getByRole('status', { name: '太阳方位' }).textContent()).replace(/[^\d.]/g, ''))
  assert.ok(bearing < 20 || bearing > 340, `the noon sun is in the north in Sydney (${bearing}°)`)
  assert.deepEqual(errors, [])
  await context.close()
})

await check('W2 environment tab: manual angles keep the picture, undo goes back to the place; at night they stop at −10°; presets write the atmosphere', async () => {
  const { server, context, page, errors, settle, sky, time } = await physicalTab()
  await time('16:30')
  const located = await settle()
  await saved(page)
  const position = page.getByRole('group', { name: '太阳位置' })
  await position.getByRole('button', { name: '手动角度' }).click()
  await waitFor(() => sky().sun_mode === 'manual', 'manual')
  assert.deepEqual(server.commands.at(-1).payload.operations.length, 1, 'mode and angles in one write')
  assert.ok(sky().sun_elevation_deg > 0 && sky().sun_elevation_deg < 40, `the sun’s angle written (${sky().sun_elevation_deg})`)
  const manual = await settle()
  const m = await compareShots(page, located, manual, 2)
  assert.ok(m.over < 0.01, `the picture stays (${m.over.toFixed(4)}% off)`)
  await page.getByRole('slider', { name: '太阳高度（°）' }).waitFor()
  await saved(page)
  await focusEditor(page)
  await page.keyboard.press(`${modKey}+KeyZ`)
  await waitFor(() => sky().sun_mode === 'location', 'undo goes back to the place')
  await saved(page)
  await time('23:00')
  await position.getByRole('button', { name: '手动角度' }).click()
  await waitFor(() => sky().sun_mode === 'manual', 'manual at night')
  assert.equal(sky().sun_elevation_deg, -10, 'stops at −10°')
  await position.getByRole('button', { name: '地点和时间' }).click()
  await waitFor(() => sky().sun_mode === 'location', 'back')

  const preset = page.getByRole('combobox', { name: '大气预设' })
  assert.equal(await preset.inputValue(), 'clear')
  await preset.selectOption('haze')
  await waitFor(() => sky().dust_density === 12, 'haze written')
  assert.deepEqual([sky().altitude_m, sky().air_density, sky().ozone_density, sky().sun_strength], [0, 1, 1, 1], 'the four fields, not the sun')
  await preset.selectOption('highland')
  await waitFor(() => sky().altitude_m === 4000 && sky().dust_density === 0.2, 'highland written')
  const dust = page.getByRole('spinbutton', { name: '尘埃密度' })
  await dust.fill('3')
  await dust.press('Enter')
  await waitFor(() => sky().dust_density === 3, 'dust written')
  assert.equal(await preset.inputValue(), 'custom', 'custom once a field is changed')
  assert.deepEqual(errors, [])
  await context.close()
})

// --- W2 the exposure's controls (AC-W2-3) --------------------------------------------

const ev100Of = (c) => Math.log2((c.f_stop * c.f_stop) / c.shutter_s) - Math.log2(c.iso / 100)

await check('W2 exposure controls: the default exposure moves the free view only; a camera added takes it, within a third of a stop, at 12 and at −5', async () => {
  const { server, context, page, errors, settle } = await physicalYard('physical-golden')
  const tabs = page.getByRole('tablist', { name: '属性' })
  await tabs.getByRole('tab', { name: '渲染', exact: true }).click()
  assert.equal(await page.getByRole('spinbutton', { name: '曝光补偿（EV）' }).count(), 0, 'no compensation under a physical sky')
  await page.getByText(/晴天 15/).waitFor()
  const free = await settle()
  // Through the scene's camera, before and after the default exposure changes.
  await focusEditor(page)
  await page.keyboard.press('Digit0')
  const through = await settle()
  await page.keyboard.press('Digit0')
  const setDefault = async (ev) => {
    // Adding a camera selects it, which shows the object tab.
    await tabs.getByRole('tab', { name: '渲染', exact: true }).click()
    const field = page.getByRole('spinbutton', { name: '默认曝光（EV100）' })
    await field.fill(String(ev))
    await field.press('Enter')
    await waitFor(() => Math.abs(server.scene.render.exposure_ev100 - ev) < 1e-9, `default exposure ${ev}`)
    assert.deepEqual(server.commands.at(-1).payload.operations, [{ op: 'set_render', render: { exposure_ev100: ev } }])
  }
  await setDefault(11)
  const brighter = await settle()
  assert.ok((await pixelDiff(page, free, brighter)) > 0.05, 'the free view follows the default exposure')
  await focusEditor(page)
  await page.keyboard.press('Digit0')
  assert.ok((await compareShots(page, through, await settle(), 2)).over < 0.05, 'the camera view keeps its own')
  await page.keyboard.press('Digit0')

  for (const ev of [12, -5]) {
    await setDefault(ev)
    const before = await lumaStats(page, await settle())
    const { x, y } = await viewportCenter(page)
    await page.mouse.move(x, y)
    await page.keyboard.press('Shift+KeyA')
    await page.getByRole('menuitem', { name: '摄像机' }).click()
    await waitFor(() => server.commands.at(-1).payload.operations[0].op === 'add_objects', 'camera added')
    const camera = server.commands.at(-1).payload.operations[0].objects[0].camera
    const written = ev100Of({ f_stop: 2.8, ...camera })
    console.log(`W2 new camera at EV100 ${ev}: ISO ${camera.iso}, ${camera.shutter_s} s → EV100 ${written.toFixed(2)}`)
    assert.ok(Math.abs(written - ev) <= 1 / 3, `as bright as the view, within a third of a stop (${written.toFixed(2)})`)
    if (ev === -5) assert.deepEqual([camera.shutter_s, camera.iso > 100], [30, true], 'the shutter at 30 s, the ISO makes up the rest')
    if (ev === 12) {
      await page.mouse.move(1, 1)
      await focusEditor(page)
      await page.keyboard.press('Digit0')
      const after = await lumaStats(page, await settle())
      await page.keyboard.press('Digit0')
      console.log(`W2 new camera at 12: the view ${before.mean.toFixed(0)}, through it ${after.mean.toFixed(0)}`)
      assert.ok(Math.abs(after.mean / before.mean - 1) < 0.15, 'its picture is about as bright')
    }
  }
  assert.deepEqual(errors, [])
  await context.close()
})

await check('W2 exposure controls: a camera’s ISO, shutter and aperture with its EV100; greyed under another sky, like the default exposure', async () => {
  const { server, context, page, errors } = await physicalYard('physical-noon')
  const camera = server.scene.objects.find((o) => o.kind === 'camera')
  await page.getByRole('treeitem', { name: /shot/ }).click()
  const exposure = page.getByRole('group', { name: '曝光', exact: true })
  assert.match(await exposure.getByRole('status', { name: 'EV100' }).textContent(), /15\.0/)
  await exposure.getByRole('combobox', { name: 'ISO' }).selectOption('400')
  await waitFor(() => server.object(camera.id).camera.iso === 400, 'ISO written')
  await exposure.getByRole('combobox', { name: '快门' }).selectOption({ label: '1/500 s' })
  await waitFor(() => server.object(camera.id).camera.shutter_s === 1 / 500, 'shutter written')
  await exposure.getByRole('combobox', { name: '光圈' }).selectOption('8')
  await waitFor(() => server.object(camera.id).camera.f_stop === 8, 'aperture written with the depth of field off')
  // f/8 at 1/500 s, ISO 400: log₂(64 × 500) − 2 = 13.0.
  assert.match(await exposure.getByRole('status', { name: 'EV100' }).textContent(), /13\.0/)
  assert.ok(!(await exposure.evaluate((f) => f.disabled)))

  // Back to the procedural sky: the camera's exposure and the default exposure are greyed.
  server.external([{ op: 'set_environment', environment: { ...server.scene.environment, sky: { kind: 'procedural', sun_elevation_deg: 35, sun_azimuth_deg: 135, turbidity: 3 } } }])
  await page.evaluate(() => window.__invalidate())
  await waitFor(async () => await exposure.evaluate((f) => f.disabled), 'the exposure group greyed')
  await exposure.getByText('只在物理天空下生效').waitFor()
  await page.getByRole('tablist', { name: '属性' }).getByRole('tab', { name: '渲染', exact: true }).click()
  assert.ok(await page.getByRole('spinbutton', { name: '默认曝光（EV100）' }).isDisabled(), 'the default exposure greyed')
  assert.ok(await page.getByRole('spinbutton', { name: '曝光补偿（EV）' }).isEnabled(), 'the compensation as before')
  assert.deepEqual(errors, [])
  await context.close()
})

// --- R1 AC-R1-3: the same pictures in a hidden tab ------------------------------

// The export as the assistant's page draws it, without the editor or the network.
const hiddenFixture = new URL('../.scene-hidden-qa.html', import.meta.url)
await writeFile(
  hiddenFixture,
  `<html><body><script>window.__sceneTest = true</script><script type="module">
import { renderShots } from '/src/creative-scene/host/exportShots.ts';
import { loadModels } from '/src/creative-scene/host/loadModels.ts';
import { openShooter } from '/src/creative-scene/host/render.ts';
window.__kept = {};
// keep: a name to keep the images under, for __differ.
window.__export = async (doc, plan, keep) => {
  const out = await renderShots({ read: async () => doc, loadModels: (d) => loadModels(d.scene, d.models), open: (d, look) => openShooter(d.scene, d.models, look) }, 'doc', plan);
  if (!out.ok) throw new Error(out.message);
  if (keep) window.__kept[keep] = out.images.map((i) => i.blob);
  const hex = async (blob) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))].map((b) => b.toString(16).padStart(2, '0')).join('');
  return Promise.all(out.images.map(async (i) => ({ camera: i.camera, pass: i.pass, hash: await hex(i.blob) })));
};
// Per image of two kept exports: the largest channel difference and the share of pixels off by more than 8.
window.__differ = async (a, b) => {
  const pixels = async (blob) => {
    const bitmap = await createImageBitmap(blob);
    const c = new OffscreenCanvas(bitmap.width, bitmap.height);
    const g = c.getContext('2d');
    g.drawImage(bitmap, 0, 0);
    return g.getImageData(0, 0, c.width, c.height).data;
  };
  const out = [];
  for (let i = 0; i < window.__kept[a].length; i++) {
    const [p, q] = await Promise.all([pixels(window.__kept[a][i]), pixels(window.__kept[b][i])]);
    let max = 0, over = 0;
    for (let k = 0; k < p.length; k += 4) {
      const d = Math.max(Math.abs(p[k] - q[k]), Math.abs(p[k + 1] - q[k + 1]), Math.abs(p[k + 2] - q[k + 2]));
      if (d > max) max = d;
      if (d > 8) over++;
    }
    out.push({ max, over: over / (p.length / 4) });
  }
  return out;
};
window.__ready = true;
</script></body></html>`,
)

// SCENE_E2E_HIDDEN=1 (needs Google Chrome): Playwright keeps the pages it
// drives visible, so Chrome is started off screen and spoken to over the
// DevTools protocol, as creative-scene-agent-background.e2e.mjs does. The
// material board with glass and two more cameras, clay, line and lit: once in
// front, twice behind a blank tab, then once behind it on the WebGL2 backend.
// R2 AC-R2-5: the real-time GI's exports too, averaged over K frames with the page yielding between them.
if (process.env.SCENE_E2E_HIDDEN) await check('determinism: exports in a hidden tab are the foreground’s on WebGPU and WebGL2, the workbench’s pixel for pixel, the real-time GI’s within a level', async () => {
  const chromePath = process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  const port = 9334
  const profile = mkdtempSync(join(tmpdir(), 'scene-hidden-'))
  const chrome = spawn(chromePath, [`--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--window-position=-2400,-2400', '--window-size=1200,800', `${base}/.scene-hidden-qa.html`], { stdio: 'ignore' })
  const devtools = `http://127.0.0.1:${port}`
  try {
    let target
    for (let i = 0; i < 100 && !target; i++) {
      await sleep(200)
      target = await fetch(`${devtools}/json`).then((r) => r.json()).then((list) => list.find((t) => t.type === 'page' && t.url.includes('.scene-hidden-qa.html'))).catch(() => null)
    }
    assert.ok(target, 'the fixture tab')
    const ws = new WebSocket(target.webSocketDebuggerUrl)
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
    let id = 0
    const pending = new Map()
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data)
      if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id) }
    }
    const evaluate = (expression, timeoutMs = 300_000) => new Promise((resolve, reject) => {
      const n = ++id
      const timer = setTimeout(() => { pending.delete(n); reject(new Error(`timed out after ${timeoutMs} ms: ${expression.slice(0, 60)}`)) }, timeoutMs)
      pending.set(n, (msg) => {
        clearTimeout(timer)
        if (msg.error) reject(new Error(`CDP: ${msg.error.message}`))
        else if (msg.result?.exceptionDetails) reject(new Error(msg.result.exceptionDetails.exception?.description ?? 'evaluate failed'))
        else resolve(msg.result?.result?.value)
      })
      ws.send(JSON.stringify({ id: n, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }))
    })
    await waitFor(async () => (await evaluate('!!window.__ready')) === true, 'the fixture loaded', 30_000)
    const scene = JSON.parse(readFileSync(new URL('fixtures/scene-reference/materials.json', import.meta.url), 'utf8'))
    const board = scene.objects.find((o) => o.kind === 'camera')
    for (const [i, dx] of [[1, -1.5], [2, 1.5]]) scene.objects.push({ ...structuredClone(board), id: `sobj_cam${String(i).padStart(18, '0')}`, name: `cam${i}`, order: 100 + i, transform: { ...board.transform, position: [board.transform.position[0] + dx, board.transform.position[1], board.transform.position[2]] } })
    const doc = { scene, models: {}, revision: '1' }
    const plan = { cameraObjectIDs: scene.objects.filter((o) => o.kind === 'camera').map((o) => o.id), passes: ['clay', 'line', 'lit'] }
    const run = () => evaluate(`window.__export(${JSON.stringify(doc)}, ${JSON.stringify(plan)})`)
    const gi = { ...doc, scene: { ...scene, render: { ...scene.render, engine: 'realtime_gi' } } }
    const runGI = (keep) => evaluate(`window.__export(${JSON.stringify(gi)}, ${JSON.stringify(plan)}, ${JSON.stringify(keep)})`, 900_000)
    /** AC-R2-5: the real-time GI within one level per channel, and next to no pixel off by more than 8. */
    const near = async (a, b, what) => {
      const diffs = await evaluate(`window.__differ(${JSON.stringify(a)}, ${JSON.stringify(b)})`)
      diffs.forEach((d, i) => assert.ok(d.max <= 1 || d.over <= 0.0001, `${what}, image ${i}: largest difference ${d.max}, ${(d.over * 100).toFixed(4)}% of pixels off by more than 8`))
      return diffs
    }
    assert.equal(await evaluate('document.visibilityState'), 'visible')
    const front = await run()
    assert.equal(front.length, 9)
    assert.equal(new Set(front.map((i) => i.hash)).size, 9, 'every camera and pass its own picture')
    await fetch(`${devtools}/json/new?about:blank`, { method: 'PUT' })
    await waitFor(async () => (await evaluate('document.visibilityState')) === 'hidden', 'the tab went into the background', 10_000)
    const raf = await evaluate('new Promise((res) => { let n = 0; const t = () => { n++; requestAnimationFrame(t) }; requestAnimationFrame(t); setTimeout(() => res(n), 1000) })')
    const first = await run()
    const second = await run()
    assert.equal(await evaluate('document.visibilityState'), 'hidden', 'still in the background')
    assert.deepEqual(first, front, 'hidden as in front')
    assert.deepEqual(second, first, 'twice the same')
    await evaluate('window.__sceneGPU.forceWebGL = true')
    const webgl = await run()
    const again = await run()
    assert.deepEqual(again, webgl, 'the WebGL2 backend, twice the same in the background')
    // W2 AC-W2-9: the physical sky in the background, twice the same on each backend (its LUTs and sky light are made before the first frame).
    const sky = JSON.parse(readFileSync(new URL('fixtures/scene-reference/physical-golden.json', import.meta.url), 'utf8'))
    const skyDoc = { scene: sky, models: {}, revision: '1' }
    const skyPlan = { cameraObjectIDs: sky.objects.filter((o) => o.kind === 'camera').map((o) => o.id), passes: ['clay', 'lit'] }
    const runSky = () => evaluate(`window.__export(${JSON.stringify(skyDoc)}, ${JSON.stringify(skyPlan)})`)
    const skyWebGL = [await runSky(), await runSky()]
    assert.deepEqual(skyWebGL[1], skyWebGL[0], 'the physical sky on WebGL2, twice the same in the background')
    await evaluate('window.__sceneGPU.forceWebGL = false')
    const skyWebGPU = [await runSky(), await runSky()]
    assert.deepEqual(skyWebGPU[1], skyWebGPU[0], 'the physical sky on WebGPU, twice the same in the background')
    console.log(`W2 determinism: the physical sky's lit export ${skyWebGPU[0].find((i) => i.pass === 'lit').hash.slice(0, 12)} on WebGPU, ${skyWebGL[0].find((i) => i.pass === 'lit').hash.slice(0, 12)} on WebGL2`)
    // The real-time GI after the workbench's whole run, so its long export frees no material the workbench reuses:
    // in front again, then twice behind the blank tab, then twice on the WebGL2 backend.
    await evaluate('window.__sceneGPU.forceWebGL = false')
    const blank = await fetch(`${devtools}/json`).then((r) => r.json()).then((list) => list.find((t) => t.type === 'page' && t.url === 'about:blank'))
    await fetch(`${devtools}/json/close/${blank.id}`)
    await waitFor(async () => (await evaluate('document.visibilityState')) === 'visible', 'the tab in front again', 10_000)
    const startedGI = Date.now()
    const frontGI = await runGI('front')
    const giMs = Date.now() - startedGI
    // Clay and line art are the workbench's whatever the renderer (R2 tasks 7.4, engines.ts effectiveEngine).
    assert.deepEqual(frontGI.filter((i) => i.pass !== 'lit'), front.filter((i) => i.pass !== 'lit'), 'clay and line art are the workbench’s')
    assert.ok(frontGI.filter((i) => i.pass === 'lit').every((i) => !front.some((w) => w.hash === i.hash)), 'lit is the real-time GI’s')
    await fetch(`${devtools}/json/new?about:blank`, { method: 'PUT' })
    await waitFor(async () => (await evaluate('document.visibilityState')) === 'hidden', 'the tab in the background again', 10_000)
    await runGI('first')
    await runGI('second')
    assert.equal(await evaluate('document.visibilityState'), 'hidden', 'still in the background')
    const hiddenVsFront = await near('first', 'front', 'real-time GI: hidden as in front')
    const twice = await near('second', 'first', 'real-time GI: twice the same')
    await evaluate('window.__sceneGPU.forceWebGL = true')
    await runGI('webgl1')
    await runGI('webgl2')
    await near('webgl2', 'webgl1', 'real-time GI on the WebGL2 backend, twice the same in the background')
    const largest = (diffs) => Math.max(...diffs.map((d) => d.max))
    console.log(`determinism: the real-time GI export (9 images, K frames each) took ${giMs} ms in front; largest difference hidden/front ${largest(hiddenVsFront)}, twice ${largest(twice)}`)
    console.log(`determinism: hidden (rAF ${raf}/s) = front on WebGPU; WebGL2 in the background repeats itself (${webgl.filter((w, i) => w.hash === front[i].hash).length}/9 equal to WebGPU)`)
  } finally {
    chrome.kill()
    await sleep(500)
    await rm(profile, { recursive: true, force: true })
  }
})

// --- R1 AC-R1-4: without WebGPU ------------------------------------------------

await check('fallback: with no WebGPU adapter (SwiftShader) the editor draws, edits and exports on the WebGL2 backend', async () => {
  const server = new SceneServer()
  referenceScene(server, 'noon')
  const context = await browser.newContext({ viewport: { width: 1280, height: 820 } })
  const backends = []
  context.on('console', (m) => m.text().startsWith('scene renderer') && backends.push(m.text()))
  const { page, errors } = await open(server, { context, query: '?export=1' })
  assert.equal(await page.evaluate(async () => (await navigator.gpu?.requestAdapter()) ?? null), null, 'this browser has no adapter')
  await addBox(page, server)
  await page.getByRole('button', { name: '导出' }).first().click()
  const dialog = page.getByRole('dialog', { name: '导出分镜' })
  await dialog.waitFor()
  await dialog.getByRole('button', { name: '导出' }).click()
  await waitFor(() => server.exports.length === 1, 'export submitted', 120_000)
  assert.ok(backends.includes('scene renderer (viewport): webgl2'), backends.join(', '))
  assert.ok(backends.includes('scene renderer (offscreen): webgl2'), backends.join(', '))
  assert.deepEqual(errors, [])
  await context.close()
})

await check('fallback: a browser with neither WebGPU nor WebGL2 says so and claims no jobs', async () => {
  const bare = await chromium.launch({ headless: true })
  try {
    const server = new SceneServer()
    const context = await bare.newContext({ viewport: { width: 1280, height: 820 } })
    const { page } = await open(server, { context, query: '?host=1', viewport: false })
    assert.equal(await page.evaluate(async () => !!document.createElement('canvas').getContext('webgl2') || (await navigator.gpu?.requestAdapter()) != null), false, 'this browser has neither')
    await page.getByRole('alert').filter({ hasText: '当前浏览器无法显示 3D 场景' }).waitFor()
    await page.evaluate(() => window.__invalidate?.())
    await sleep(1500)
    assert.equal(server.claims.length, 0, 'no claims')
    await context.close()
  } finally {
    await bare.close()
  }
})

// --- R1 AC-R1-5: a lost device (render/gpu.ts test hooks) -------------------------

/** host/launcher.ts recoverEveryMs: after a device loss the page tries for a device again no sooner. */
const recoverWaitMs = 10_000

await check('device loss: the viewport draws again on a new device; the selection, the view and the edits stay', async () => {
  const server = new SceneServer()
  const { context, page, errors } = await open(server)
  const id = await addBox(page, server)
  await saved(page)
  // A second box on its way to the server when the device goes: the edit is outside the Canvas and still goes out.
  let release
  server.hold = new Promise((resolve) => (release = resolve))
  const sent = server.commands.length
  const { x, y, box } = await viewportCenter(page)
  await page.mouse.move(x + 140, y)
  await page.keyboard.press('Shift+KeyA')
  await page.getByRole('menuitem', { name: '方块' }).click()
  await waitFor(async () => (await page.getByRole('treeitem', { name: /方块/ }).count()) === 2, 'the second box shows')
  const before = await settledShot(page, box)
  const view = await page.evaluate(() => localStorage.getItem(Object.keys(localStorage).find((k) => k.startsWith('creative-scene-view:'))))
  const old = await page.locator('.cc-scene-editor canvas').elementHandle()
  assert.equal(await page.evaluate(() => window.__sceneGPU.loseDevice('viewport')), 1, 'one viewport renderer is live')
  await waitFor(async () => !(await old.evaluate((c) => c.isConnected)), 'a new canvas')
  await viewportReady(page)
  const { box: again } = await viewportCenter(page)
  const after = await settledShot(page, again)
  assert.ok((await pixelDiff(page, before, after)) < 0.003, 'the same picture on the new device')
  assert.equal(await page.getByRole('treeitem', { selected: true }).count(), 1, 'still selected')
  assert.equal(await page.evaluate(() => localStorage.getItem(Object.keys(localStorage).find((k) => k.startsWith('creative-scene-view:')))), view, 'the same view')
  assert.ok(server.object(id), 'the box is in the scene')
  server.hold = null
  release()
  await waitFor(() => server.commands.length === sent + 1, 'the held edit went out')
  await saved(page)
  assert.equal(server.scene.objects.filter((o) => o.primitive?.builtin?.startsWith('box')).length, 2, 'both boxes saved')
  assert.deepEqual(errors.filter((e) => !/lost|Lost/.test(e)), [])
  // A device that keeps failing: the third loss within 10 seconds stops trying.
  for (let i = 0; i < 2; i++) {
    await viewportReady(page)
    const canvas = await page.locator('.cc-scene-editor canvas').elementHandle()
    await page.evaluate(() => window.__sceneGPU.loseDevice('viewport'))
    await waitFor(async () => !(await canvas.evaluate((c) => c.isConnected)), 'gone')
  }
  await page.getByRole('alert').filter({ hasText: '渲染设备不可用，请刷新页面' }).waitFor()
  await context.close()
})

await check('device loss: render_view and export_shots lost mid-way upload nothing, go back to the queue and finish on a later try', async () => {
  const server = new SceneServer()
  referenceScene(server, 'noon')
  const { context, page, errors } = await open(server, { query: '?host=1' })
  await waitFor(() => server.claims.length > 0, 'the page claims', 10_000)
  const cam = 'sobj_shot00000000000000000'
  const jobs = [
    { kind: 'render_view', request: { preset: 'overview', mode: 'clay' }, after: 0 },
    // Lost after the second of three images: none of them may go up.
    { kind: 'export_shots', request: { camera_object_ids: [cam], passes: ['clay', 'line', 'lit'], canvas_id: 'ccv_qa', scene_node_id: 'cwnode_qa' }, after: 2 },
  ]
  for (const [n, j] of jobs.entries()) {
    const id = `csj_lost${n}`
    const job = (attempt) => ({ id, document_id: DOC, kind: j.kind, request: j.request, attempt, claim_token: `tok_${id}_${attempt}`, lease_until: '2100-01-01T00:00:00Z', deadline: '2100-01-01T00:00:00Z' })
    await page.evaluate((after) => window.__sceneGPU.loseNext('offscreen', after), j.after)
    const uploads = server.uploads.size
    server.claimable = [job(0)]
    await page.evaluate(() => window.__invalidate())
    await waitFor(() => server.claimable.length === 0, `${j.kind}: claimed`, 10_000)
    await waitFor(async () => (await page.evaluate(() => window.__launcher.store.getState().holding)) === null, `${j.kind}: given back`, 120_000)
    assert.equal(await page.evaluate(() => window.__sceneGPU.armed.size), 0, `${j.kind}: the device was lost`)
    assert.equal(server.completes.filter((c) => c.id === id).length, 0, `${j.kind}: not reported, the lease runs out`)
    assert.equal(server.uploads.size, uploads, `${j.kind}: nothing went up`)
    // The lease has run out: the job is queued again. The page waits 10 seconds from the loss before it tries for a device.
    server.claimable = [job(1)]
    await page.evaluate(() => window.__invalidate())
    await sleep(1500)
    assert.equal(server.claimable.length, 1, `${j.kind}: not claimed again at once`)
    await sleep(recoverWaitMs)
    await page.evaluate(() => window.__invalidate())
    await waitFor(() => server.completes.some((c) => c.id === id), `${j.kind}: finished on the next try`, 120_000)
    assert.equal(server.completes.find((c) => c.id === id).payload.outcome, 'succeeded')
  }
  assert.deepEqual(errors.filter((e) => !/lost|Lost/.test(e)), [])
  await context.close()
})

await check('device loss: a manual export lost while drawing says so, places nothing, and goes through on a retry', async () => {
  const server = new SceneServer()
  referenceScene(server, 'noon')
  const { context, page, errors } = await open(server, { query: '?export=1' })
  await page.evaluate(() => window.__sceneGPU.loseNext('offscreen', 1))
  await page.getByRole('button', { name: '导出' }).first().click()
  const dialog = page.getByRole('dialog', { name: '导出分镜' })
  await dialog.waitFor()
  await dialog.getByRole('button', { name: '导出' }).click()
  // The editor's notice line, the dialog kept open for the retry.
  await page.getByText('渲染设备暂时不可用，请重试').waitFor({ timeout: 120_000 })
  assert.equal(server.exports.length, 0, 'nothing placed')
  assert.equal(server.uploads.size, 0, 'nothing uploaded')
  await dialog.getByRole('button', { name: '导出' }).click()
  await waitFor(() => server.exports.length === 1, 'the retry goes through', 120_000)
  assert.deepEqual(errors.filter((e) => !/lost|Lost/.test(e)), [])
  await context.close()
})

await check('device loss: the asset card thumbnail drawn on a device that is lost is drawn again on a new one', async () => {
  const server = new SceneServer()
  const model = server.seedModel()
  const pillar = 'sobj_P00000000000000000001'
  server.seedInstance(pillar, model, 0, '柱', { stone: { preset: 'marble@1', params: {} } })
  const { context, page, errors } = await open(server, { query: '?library=1' })
  await page.evaluate(() => window.__sceneGPU.loseNext('thumbnail', 0))
  await page.getByRole('treeitem', { name: /柱/ }).click()
  await page.getByRole('button', { name: '存入资产库…' }).click()
  const dialog = page.getByRole('dialog', { name: '存入个人资产库' })
  await dialog.getByRole('button', { name: '存入', exact: true }).click()
  await dialog.waitFor({ state: 'detached', timeout: 60_000 })
  await page.locator('#notice').filter({ hasText: '已存入资产库' }).waitFor()
  assert.equal(await page.evaluate(() => window.__sceneGPU.armed.size), 0, 'the first device was lost')
  const thumbnail = server.uploadBytes.get(server.saves[0].payload.thumbnail_upload_id)
  assert.deepEqual(pngSize(thumbnail), { width: 256, height: 256 })
  assert.ok((await pixelDiff(page, await clayThumbnail(page), thumbnail)) > 0.02, 'the materials drawn, not an empty card')
  assert.deepEqual(errors.filter((e) => !/lost|Lost/.test(e)), [])
  await context.close()
})

/** The machine the baseline ran on: model, chip and OS, for the record. */
function machineInfo() {
  const run = (cmd) => { try { return execSync(cmd, { encoding: 'utf8' }).trim() } catch { return '' } }
  return { model: run('sysctl -n hw.model'), chip: run('sysctl -n machdep.cpu.brand_string'), os: `${process.platform} ${run('sw_vers -productVersion') || run('uname -r')}` }
}

// --- AC-9 performance (opt-in: SCENE_E2E_PERF=1, needs the machine's GPU) ------

/** About 200 objects in 8 materials, the sun and 4 lights of which 2 spots cast shadows (AC-9). */
function perfScene(server) {
  const presets = [
    { preset: 'stone_brick@1', params: {} }, { preset: 'wood@1', params: {} }, { preset: 'metal@1', params: {} }, { preset: 'fabric@1', params: {} },
    { preset: 'marble@1', params: {} }, { preset: 'tile@1', params: {} }, { preset: 'plaster@1', params: {} }, { preset: 'principled@1', params: { color: '#c04040', roughness: 0.3 } },
  ]
  const builtins = [['box@1', { width: 0.8, height: 0.8, depth: 0.8 }], ['cylinder@1', { radius_top: 0.35, radius_bottom: 0.35, height: 1.2, radial_segments: 24 }], ['sphere@1', { radius: 0.45, segments: 32 }]]
  const objects = []
  for (let i = 0; i < 196; i++) {
    const [builtin, params] = builtins[i % 3]
    // Zero-padded and closed with x: gid pads with zeros, so p1 and p10 would collide.
    objects.push({ id: gid(`p${String(i).padStart(3, '0')}x`), kind: 'primitive', name: `件 ${i}`, order: 10 + i, transform: { ...identity(), position: [(i % 14) * 1.3 - 8.5, 0, Math.floor(i / 14) * 1.3 - 8.5] }, primitive: { builtin, params }, material_slots: { main: presets[i % 8] } })
  }
  const light = (name, order, position, rotation, light) => ({ id: gid(name), kind: 'light', name, order, transform: { position, rotation, scale: [1, 1, 1] }, light })
  const down = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2]
  objects.push(
    light('spota', 300, [-3, 5, 0], down, { type: 'spot', color: '#ffffff', intensity: 150, cast_shadow: true, distance: 0, decay: 2, angle: Math.PI / 6, penumbra: 0.2 }),
    light('spotb', 301, [3, 5, 0], down, { type: 'spot', color: '#ffe0c0', intensity: 150, cast_shadow: true, distance: 0, decay: 2, angle: Math.PI / 6, penumbra: 0.2 }),
    light('pointa', 302, [-5, 2, 4], identity().rotation, { type: 'point', color: '#ffd9b0', intensity: 40, cast_shadow: false, distance: 0, decay: 2 }),
    light('pointb', 303, [5, 2, 4], identity().rotation, { type: 'point', color: '#ffd9b0', intensity: 40, cast_shadow: false, distance: 0, decay: 2 }),
  )
  seed(server, objects)
}

/** rAF timestamps for ms while a two-finger swipe turns the view a little every frame, so every frame renders. */
const orbitFrames = (page, ms) =>
  page.evaluate((ms) => new Promise((resolve) => {
    const el = document.querySelector('.cc-scene-editor canvas')
    const times = []
    let sign = 1
    const start = performance.now()
    const tick = (t) => {
      times.push(t)
      sign = -sign
      el.dispatchEvent(new WheelEvent('wheel', { deltaX: 4 * sign, deltaY: 0, deltaMode: 0, bubbles: true, cancelable: true }))
      if (t - start < ms) requestAnimationFrame(tick)
      else resolve(times)
    }
    requestAnimationFrame(tick)
  }), ms)
const gaps = (times) => times.slice(1).map((t, i) => t - times[i])
const frameStats = (times) => {
  const g = gaps(times).sort((a, b) => a - b)
  return { mean: g.reduce((a, b) => a + b, 0) / g.length, p95: g[Math.floor(g.length * 0.95)], max: g.at(-1), frames: g.length }
}

if (process.env.SCENE_E2E_PERF) await check('AC-9: frame times of the reference scene at 1600 × 1000, 2× pixels, on this machine’s GPU', async () => {
  const gpu = await chromium.launch({ headless: true, args: ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-gpu'] })
  try {
    const context = await gpu.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 })
    const server = new SceneServer()
    perfScene(server)
    const { page, errors } = await open(server, { context })
    const renderer = await page.evaluate(() => {
      const gl = document.createElement('canvas').getContext('webgl2')
      return gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL)
    })
    const canvas = await page.locator('.cc-scene-editor canvas').evaluate((c) => [c.width, c.height])
    console.log(`AC-9 on ${renderer}, canvas ${canvas.join(' × ')} device pixels`)
    const { x, y } = await viewportCenter(page)
    await page.mouse.move(x, y)
    const results = {}
    for (const [mode, label] of [['线框', 'wireframe'], ['白模', 'solid'], ['材质预览', 'preview'], ['最终渲染', 'rendered']]) {
      await shading(page, mode)
      await settledShot(page, { x: x - 50, y: y - 50, width: 100, height: 100 })
      await orbitFrames(page, 1000) // shaders compiled, caches warm
      results[label] = frameStats(await orbitFrames(page, 4000))
      console.log(`  ${label}: mean ${results[label].mean.toFixed(1)} ms, p95 ${results[label].p95.toFixed(1)} ms, max ${results[label].max.toFixed(1)} ms over ${results[label].frames} frames`)
    }
    // A light added and taken away in the rendered view: the longest frame while three recompiles.
    const hitch = async (act) => {
      const measuring = orbitFrames(page, 3000)
      await sleep(800)
      const at = await page.evaluate(() => performance.now())
      await act()
      const times = await measuring
      const after = times.filter((t) => t >= at)
      return Math.max(...gaps([at, ...after]))
    }
    const add = await hitch(async () => {
      await page.keyboard.press('Shift+KeyA')
      await page.getByRole('menuitem', { name: '点光', exact: true }).click()
    })
    await page.locator('.cc-scene-editor').focus()
    const remove = await hitch(() => page.keyboard.press(`${modKey}+KeyZ`))
    console.log(`  adding a light: longest frame ${add.toFixed(0)} ms; removing it: ${remove.toFixed(0)} ms`)
    // SCENE_E2E_PERF_OUT=<dir> keeps the numbers next to the migration's evidence (R1 AC-R1-7).
    const out = process.env.SCENE_E2E_BASELINE ?? process.env.SCENE_E2E_PERF_OUT
    if (out) {
      const perf = { machine: machineInfo(), chromium: gpu.version(), renderer, canvas, modes: results, light_add_ms: add, light_remove_ms: remove }
      await writeFile(`${out}/perf.json`, `${JSON.stringify(perf, null, 2)}\n`)
    }
    assert.ok(results.rendered.mean <= 33, `rendered mean frame ${results.rendered.mean.toFixed(1)} ms`)
    // Both can sit at the display's refresh rate, where they differ only by noise.
    assert.ok(results.preview.mean <= results.rendered.mean + 0.5, 'material preview is no slower')
    assert.ok(add < 1000 && remove < 1000, 'adding or removing a light hitches under a second')
    assert.deepEqual(errors, [], errors.join('\n'))
    await context.close()
  } finally {
    await gpu.close()
  }
})

/** rAF timestamps, each with the compiles under way (SceneGPU.compile), for ms while a swipe turns the view every frame. */
const compileFrames = (page, ms) =>
  page.evaluate((ms) => new Promise((resolve) => {
    const el = document.querySelector('.cc-scene-editor canvas')
    const frames = []
    let sign = 1
    const start = performance.now()
    const tick = (t) => {
      frames.push([t, window.__sceneGPU.compiling])
      sign = -sign
      el.dispatchEvent(new WheelEvent('wheel', { deltaX: 4 * sign, deltaY: 0, deltaMode: 0, bubbles: true, cancelable: true }))
      if (t - start < ms) requestAnimationFrame(tick)
      else resolve(frames)
    }
    requestAnimationFrame(tick)
  }), ms)

if (process.env.SCENE_E2E_PERF) await check('AC-9: switching to the rendered view of the reference scene, on this machine’s GPU', async () => {
  const gpu = await chromium.launch({ headless: true, args: ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-gpu'] })
  try {
    const context = await gpu.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 })
    const server = new SceneServer()
    perfScene(server)
    const { page, errors } = await open(server, { context })
    const { x, y } = await viewportCenter(page)
    await page.mouse.move(x, y)
    // The longest frame from the click on, and when the scene's lights came on (their compile done).
    const measure = async (from) => {
      await shading(page, from)
      await settledShot(page, { x: x - 50, y: y - 50, width: 100, height: 100 })
      // Past the second after which an unused material is freed (materials/instances.ts).
      await sleep(1500)
      const measuring = compileFrames(page, 6000)
      await sleep(500)
      const [at, before] = await page.evaluate(() => [performance.now(), window.__sceneGPU.compiles])
      await shading(page, '最终渲染')
      const after = (await measuring).filter(([t]) => t >= at)
      const longest = Math.max(...gaps([at, ...after.map(([t]) => t)]))
      const last = after.findLastIndex(([, compiling]) => compiling > 0)
      const lightsOn = (after[last + 1] ?? after[0])[0] - at
      const compiles = (await page.evaluate(() => window.__sceneGPU.compiles)) - before
      return { longest_frame_ms: Math.round(longest), lights_on_ms: Math.round(lightsOn), compiles }
    }
    const switches = {
      'solid → rendered, first': await measure('白模'),
      'solid → rendered, again': await measure('白模'),
      'preview → rendered': await measure('材质预览'),
      'wireframe → rendered': await measure('线框'),
    }
    for (const [name, m] of Object.entries(switches)) console.log(`  ${name}: longest frame ${m.longest_frame_ms} ms, lights on after ${m.lights_on_ms} ms, ${m.compiles} compile(s)`)
    const out = process.env.SCENE_E2E_PERF_OUT
    if (out) await writeFile(`${out}/switch.json`, `${JSON.stringify({ machine: machineInfo(), chromium: gpu.version(), switches }, null, 2)}\n`)
    // The browser keeps compiled shaders between runs: with none kept the first switch's first frame took 1.7 s
    // and its lights 3.7 s; compiling light by light, every switch took 7 to 10 s with stalls of 2.5 s.
    for (const [name, m] of Object.entries(switches)) {
      assert.equal(m.compiles, 1, `${name}: the four lights compile together`)
      assert.ok(m.longest_frame_ms < 2000 && m.lights_on_ms < 5000, `${name}: longest frame ${m.longest_frame_ms} ms, lights on after ${m.lights_on_ms} ms`)
    }
    assert.deepEqual(errors, [], errors.join('\n'))
    await context.close()
  } finally {
    await gpu.close()
  }
})

// SCENE_E2E_W2_PERF=<dir> (AC-W2-11), this machine's GPU at 1600 × 1000, 2× pixels: AC-9's scene under the
// physical sky at noon. The first switch to the rendered view in a fresh browser (shader cache cold) and
// again (warm); frame times against the procedural sky in the same page; dragging the time of day, the
// frame times while dragging and how long after the last move the sky light caught up; the CPU part's
// time (an atmosphere change, a time change). Written to w2-perf.json in the directory.
if (process.env.SCENE_E2E_W2_PERF) await check('W2 performance: the physical sky on this machine’s GPU', async () => {
  const dir = process.env.SCENE_E2E_W2_PERF
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const context = await gpu.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 })
    const server = new SceneServer()
    perfScene(server)
    const physical = JSON.parse(readFileSync(new URL('fixtures/scene-reference/physical-noon.json', import.meta.url), 'utf8')).environment.sky
    const procedural = server.scene.environment.sky
    server.scene.environment.sky = physical
    server.scene.render.exposure_ev100 = 15
    const { page, errors } = await open(server, { context })
    const { x, y } = await viewportCenter(page)
    await page.mouse.move(x, y)
    const record = { machine: machineInfo(), chromium: gpu.version(), viewport: '1600 × 1000, 2× pixels', scene: 'AC-9 (about 200 objects, 4 lights) under the physical sky, Shanghai at noon' }

    // Switching to the rendered view: until the first frame with the sky light made.
    const switchTo = async () => {
      await shading(page, '白模')
      await settledShot(page, { x: x - 50, y: y - 50, width: 100, height: 100 })
      await sleep(1500)
      const measuring = orbitFrames(page, 6000)
      await sleep(300)
      const at = await page.evaluate(() => performance.now())
      await shading(page, '最终渲染')
      const after = (await measuring).filter((t) => t >= at)
      const lit = await page.evaluate(() => window.__sceneGPU.skyLightAt)
      return { longest_frame_ms: Math.round(Math.max(...gaps([at, ...after]))), sky_light_ms: Math.round(lit - at) }
    }
    record.switch = { cold: await switchTo(), warm: await switchTo() }

    // Standing still (the view turned a little each frame so every frame renders), physical then procedural.
    await orbitFrames(page, 1000)
    record.frames = { physical: frameStats(await orbitFrames(page, 4000)) }
    server.external([{ op: 'set_environment', environment: { ...server.scene.environment, sky: procedural } }])
    await page.evaluate(() => window.__invalidate())
    await sleep(1000)
    await orbitFrames(page, 1000)
    record.frames.procedural = frameStats(await orbitFrames(page, 4000))
    server.external([{ op: 'set_environment', environment: { ...server.scene.environment, sky: physical } }])
    await page.evaluate(() => window.__invalidate())
    await sleep(1000)

    // Dragging the time of day: a minute further each frame for 3 s, from 06:00.
    const drag = await page.evaluate(() => new Promise((resolve) => {
      const slider = document.querySelector('input[type=range][aria-label="当地时刻"]')
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      const times = []
      let minute = 360
      const start = performance.now()
      const tick = (t) => {
        times.push(t)
        set.call(slider, String(minute++))
        slider.dispatchEvent(new Event('input', { bubbles: true }))
        if (t - start < 3000) requestAnimationFrame(tick)
        else resolve({ times, last: performance.now() })
      }
      requestAnimationFrame(tick)
    }))
    await sleep(1500)
    const caughtUp = await page.evaluate(() => window.__sceneGPU.skyLightAt)
    record.drag = { ...frameStats(drag.times), sky_light_after_last_ms: Math.round(caughtUp - drag.last) }

    // The CPU part (world/atmosphere/cpu.ts), as PhysicalLighting runs it: tables on an atmosphere change, the day's light on a time change.
    record.cpu = await page.evaluate(async () => {
      const { CpuAtmosphere } = await import('/src/creative-scene/world/atmosphere/cpu.ts')
      const { PRESETS, sunAbove } = await import('/src/creative-scene/world/atmosphere/constants.ts')
      const time = (fn, n) => {
        fn()
        const t0 = performance.now()
        for (let i = 0; i < n; i++) fn()
        return (performance.now() - t0) / n
      }
      let a = new CpuAtmosphere(PRESETS.clear)
      const top = sunAbove(1, 6500)
      return {
        atmosphere_change_ms: Number(time(() => { a = new CpuAtmosphere(PRESETS.haze) }, 10).toFixed(2)),
        time_change_ms: Number(time(() => a.daylight(0.5, top), 50).toFixed(2)),
      }
    })
    record.baseline = JSON.parse(readFileSync(new URL('../../.lti/features/2026-10-22-scene-world-environment/features/2026-10-22-scene-physical-sky/discovery/research/baseline/perf.json', import.meta.url), 'utf8')).modes.rendered
    console.log(`W2 performance: ${JSON.stringify(record, null, 1)}`)
    await writeFile(`${dir}/w2-perf.json`, `${JSON.stringify(record, null, 2)}\n`)
    assert.deepEqual(errors, [])
    await context.close()
  } finally {
    await gpu.close()
  }
})

// --- W3 scene-night-sky: the day stays as it was ----------------------------------

const w3Baseline = new URL('../../.lti/features/2026-10-22-scene-world-environment/features/2026-10-22-scene-night-sky/discovery/research/baseline/', import.meta.url)

/**
 * Physical skies W3 must leave alone (AC-W3-6): the yard at noon (the moon is
 * 49° below the horizon) and the same with the sun at manual angles after
 * sunset, where no night sky is drawn.
 */
// The free view exposed by hand as the baseline was (Epic revision v5 meters it from the ambient light, an intended change of its
// own), and the manual sky's twilight without the night look (it works under manual angles too): what is left is
// what the night sky itself does by day.
const w3Variants = {
  'physical-noon': {
    from: 'physical-noon',
    edit(scene) {
      scene.render.exposure_mode = 'manual'
    },
  },
  'physical-manual': {
    from: 'physical-noon',
    edit(scene) {
      scene.render.exposure_mode = 'manual'
      Object.assign(scene.environment.sky, { sun_mode: 'manual', sun_elevation_deg: -8, sun_azimuth_deg: 250, night: { night_look: 0 } })
    },
  },
}

// SCENE_E2E_W3_BASELINE=<dir>: the variants' lit pictures on this machine's GPU, taken before W3 changes the renderer (w3Baseline).
if (process.env.SCENE_E2E_W3_BASELINE) await check('W3 baseline: the day’s and the manual sky’s lit pictures on this machine’s GPU', async () => {
  const dir = process.env.SCENE_E2E_W3_BASELINE
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const record = { machine: machineInfo(), chromium: gpu.version(), viewport: '1600 × 1000, 2× pixels', variants: {} }
    for (const [name, { from, edit }] of Object.entries(w3Variants)) {
      const files = []
      for (const img of await litPictures(gpu, from, edit)) {
        const file = img.file.replace(from, name)
        await writeFile(`${dir}/${file}`, img.png)
        files.push(file)
      }
      record.variants[name] = { from, files }
      console.log(`W3 baseline ${name}: ${files.join(', ')}`)
    }
    await writeFile(`${dir}/baseline.json`, `${JSON.stringify(record, null, 2)}\n`)
  } finally {
    await gpu.close()
  }
})

// SCENE_E2E_W3_DAY=<dir> (AC-W3-6): the variants' lit exports and rendered viewport are what they were before
// W3, pixel for pixel, on this machine's GPU. Sheets of any image that is not go to the directory.
if (process.env.SCENE_E2E_W3_DAY) await check('W3 day unchanged: noon and the manual sky draw as before W3 on this machine’s GPU', async () => {
  const dir = process.env.SCENE_E2E_W3_DAY
  const gpu = await chromium.launch({ headless: true, args: metal })
  const off = []
  try {
    const page = await (await gpu.newContext()).newPage()
    for (const [name, { from, edit }] of Object.entries(w3Variants)) {
      for (const img of await litPictures(gpu, from, edit)) {
        const file = img.file.replace(from, name)
        const m = await compareShots(page, readFileSync(new URL(file, w3Baseline)), img.png, 2)
        if (m.error || m.over > 0) {
          off.push(`${file}: ${m.error ?? `${m.over.toFixed(4)}% of pixels off by more than 2`}`)
          if (m.sheet) await writeFile(`${dir}/${file.replace('.png', '')}.jpg`, m.sheet)
        }
      }
    }
  } finally {
    await gpu.close()
  }
  assert.deepEqual(off, [])
})

// W3 (design「程序化银河」): the Milky Way's map baked on the GPU against milkyWayAt on the CPU at a grid of
// texels; the two are one model written twice. SCENE_E2E_W3_MILKY_WAY=<dir> also saves the baked map
// (sRGB, its brightest at white) as milky-way-<backend>.png; SCENE_E2E_W2_METAL runs it on this machine's GPU.
await check('W3 milky way drift: the baked map agrees with the CPU model', async () => {
  const gpu = process.env.SCENE_E2E_W2_METAL ? await chromium.launch({ headless: true, args: metal }) : null
  const context = gpu ? await gpu.newContext() : null
  const { page, errors, context: own } = await open(new SceneServer(), context ? { context } : {})
  try {
    const out = await page.evaluate(async () => {
      const { createRenderer } = await import('/src/creative-scene/render/gpu.ts')
      const { bakeMilkyWay, milkyWayAt, MILKY_WAY_SIZE } = await import('/src/creative-scene/world/nightSky/milkyWay.ts')
      const half = (h) => {
        const e = (h & 0x7c00) >> 10
        const f = h & 0x03ff
        const sign = h & 0x8000 ? -1 : 1
        if (e === 0) return sign * 2 ** -14 * (f / 1024)
        if (e === 0x1f) return f ? NaN : sign * Infinity
        return sign * 2 ** (e - 15) * (1 + f / 1024)
      }
      const gpu = await createRenderer({ canvas: document.createElement('canvas'), output: 'direct', role: 'offscreen' })
      const started = performance.now()
      const map = bakeMilkyWay(gpu.renderer)
      const raw = await gpu.renderer.readRenderTargetPixelsAsync(map, 0, 0, map.width, map.height)
      const bakeMs = performance.now() - started
      const data = raw instanceof Uint16Array ? Float32Array.from(raw, half) : Float32Array.from(raw)
      const { w, h } = MILKY_WAY_SIZE
      const lum = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b
      const stats = (flip) => {
        let sum = 0, count = 0, max = 0, nonFinite = 0
        for (let j = 0; j < 64; j++) {
          for (let i = 0; i < 128; i++) {
            const x = Math.floor(((i + 0.5) / 128) * w)
            const y = Math.floor(((j + 0.5) / 64) * h)
            const c = milkyWayAt(((x + 0.5) / w) * 360 - 180, ((y + 0.5) / h) * 180 - 90)
            const row = flip ? h - 1 - y : y
            const k = (row * w + x) * 4
            const g = lum(data[k], data[k + 1], data[k + 2])
            if (!Number.isFinite(g)) nonFinite++
            const want = lum(...c)
            // Relative where it shows, absolute against 1 % of the peak where it is dark.
            const err = Math.abs(g - want) / Math.max(want, 0.01)
            sum += err
            count++
            max = Math.max(max, err)
          }
        }
        return { mean: sum / count, max, nonFinite, flipped: flip }
      }
      const a = stats(false)
      const b = stats(true)
      // The picture, l increasing to the left as on sky charts, north up.
      const canvas = document.createElement('canvas')
      canvas.width = w / 2
      canvas.height = h / 2
      const ctx = canvas.getContext('2d')
      const img = ctx.createImageData(w / 2, h / 2)
      const flip = b.mean < a.mean
      for (let y = 0; y < h / 2; y++) {
        for (let x = 0; x < w / 2; x++) {
          const sx = w - 1 - x * 2
          const sy = flip ? y * 2 : h - 1 - y * 2
          for (let c = 0; c < 3; c++) img.data[(y * (w / 2) + x) * 4 + c] = Math.round(255 * Math.min(1, Math.max(0, data[(sy * w + sx) * 4 + c]) ** (1 / 2.2)))
          img.data[(y * (w / 2) + x) * 4 + 3] = 255
        }
      }
      ctx.putImageData(img, 0, 0)
      const result = { backend: gpu.backend, bakeMs, ...(a.mean <= b.mean ? a : b), png: canvas.toDataURL('image/png') }
      map.dispose()
      gpu.dispose()
      return result
    })
    console.log(`W3 milky way drift (${out.backend}): mean ${(out.mean * 100).toFixed(3)}%, max ${(out.max * 100).toFixed(2)}%, baked and read in ${out.bakeMs.toFixed(0)} ms${out.flipped ? ', rows flipped' : ''}`)
    if (process.env.SCENE_E2E_W3_MILKY_WAY) await writeFile(`${process.env.SCENE_E2E_W3_MILKY_WAY}/milky-way-${out.backend}.png`, Buffer.from(out.png.split(',')[1], 'base64'))
    assert.equal(out.nonFinite, 0)
    // On average they agree to about 0.05 %; at the dust lanes' edges float32 noise through exp(−τ) reaches about 12 % (both backends).
    assert.ok(out.mean < 0.005 && out.max < 0.15, `mean ${out.mean}, max ${out.max}`)
    assert.deepEqual(errors, [])
  } finally {
    await (context ?? own).close()
    await gpu?.close()
  }
})

// W3 (design「星星」): Beijing at 22:00 on 2026-10-26, the free view at Polaris where Skyfield puts it
// (scripts/fixtures/astro, refracted as astronomy-engine does): the star is the brightest point by the
// view's centre, within 0.2°. SwiftShader (WebGL2), and this machine's GPU (WebGPU) with SCENE_E2E_W2_METAL;
// SCENE_E2E_W3_STARS=<dir> saves the pictures.
await check('W3 stars: Polaris drawn where the sky puts it, at the view’s centre', async () => {
  const polaris = JSON.parse(readFileSync(new URL('fixtures/astro/skyfield-stars.json', import.meta.url), 'utf8')).points.find((p) => p.star === 'Polaris' && p.location === 'Beijing')
  assert.equal(polaris.utc, '2026-10-26T14:00:00Z')
  const elevation = polaris.elevation + Refraction('normal', polaris.elevation)
  const d = sunVector(elevation, documentAzimuth(polaris.azimuth, 180))
  // View space (Z up): document (x, y, z) is (x, −z, y). The camera stands where the yard's does.
  const position = [0, -4, 1.6]
  const target = [position[0] + d.x * 50, position[1] - d.z * 50, position[2] + d.y * 50]
  const view = { camera: { position, target, ortho: false, zoom: 1 }, selection: { selected: [], active: null }, tool: 'box', toolbar: true, sidebar: true, history: false }
  const gpu = process.env.SCENE_E2E_W2_METAL ? await chromium.launch({ headless: true, args: metal }) : null
  try {
    for (const [backend, b] of [['webgl2', browser], ...(gpu ? [['webgpu', gpu]] : [])]) {
      const context = await b.newContext({ viewport: { width: 1280, height: 820 } })
      await context.addInitScript(([key, v]) => localStorage.setItem(key, JSON.stringify(v)), [`creative-scene-view:qa-account:${DOC}`, view])
      const server = new SceneServer()
      referenceScene(server, 'physical-noon', (scene) => {
        Object.assign(scene.environment.sky, { latitude_deg: 39.9042, longitude_deg: 116.4074, timezone: 'Asia/Shanghai', place: '北京', date: '2026-10-26', local_time: '22:00' })
        scene.environment.sky.night = { moon: false, stars: true, milky_way: true, moon_strength: 1, moon_temperature_k: 6500, stars_strength: 1, stars_temperature_k: 6500, night_look: 1 }
        Object.assign(scene.render, { exposure_mode: 'manual', exposure_ev100: -2 })
      })
      const { page, errors } = await open(server, { context })
      await shading(page, '最终渲染')
      const { box } = await viewportCenter(page)
      let star = null
      await waitFor(async () => {
        const png = await settledShot(page, box)
        star = await page.evaluate(async (src) => {
          const img = await new Promise((resolve) => { const i = new Image(); i.onload = () => resolve(i); i.src = src })
          const c = document.createElement('canvas')
          c.width = img.width
          c.height = img.height
          const g = c.getContext('2d')
          g.drawImage(img, 0, 0)
          const p = g.getImageData(0, 0, c.width, c.height).data
          const at = (x, y) => p[(y * c.width + x) * 4] + p[(y * c.width + x) * 4 + 1] + p[(y * c.width + x) * 4 + 2]
          const [cx, cy] = [c.width / 2, c.height / 2]
          // The brightest pixel within 40 px of the centre, then the light-weighted centre about it over the background.
          let best = { x: 0, y: 0, v: -1 }
          for (let y = Math.floor(cy - 40); y <= cy + 40; y++) for (let x = Math.floor(cx - 40); x <= cx + 40; x++) if (at(x, y) > best.v) best = { x, y, v: at(x, y) }
          let background = 0
          for (let x = -40; x <= 40; x++) background += at(Math.floor(cx) + x, Math.floor(cy) - 40)
          background /= 81
          let [w, sx, sy] = [0, 0, 0]
          for (let y = best.y - 4; y <= best.y + 4; y++) for (let x = best.x - 4; x <= best.x + 4; x++) {
            const v = Math.max(0, at(x, y) - background)
            w += v
            sx += v * x
            sy += v * y
          }
          // Pixel x covers x to x + 1.
          return { x: sx / w + 0.5, y: sy / w + 0.5, cx, cy, peak: best.v, background, height: c.height, png: src }
        }, `data:image/png;base64,${png.toString('base64')}`)
        return star.peak - star.background > 60
      }, `${backend}: a star by the centre`, 30_000)
      if (process.env.SCENE_E2E_W3_STARS) await writeFile(`${process.env.SCENE_E2E_W3_STARS}/polaris-${backend}.png`, Buffer.from(star.png.split(',')[1], 'base64'))
      // The free view's vertical field of view is 45°.
      const pxPerDeg = star.height / (2 * Math.tan((22.5 * Math.PI) / 180)) * (Math.PI / 180)
      const offDeg = Math.hypot(star.x - star.cx, star.y - star.cy) / pxPerDeg
      console.log(`W3 stars ${backend}: Polaris at (${star.x.toFixed(1)}, ${star.y.toFixed(1)}), the centre (${star.cx}, ${star.cy}): ${offDeg.toFixed(3)}° off; peak ${star.peak} over ${star.background.toFixed(0)}`)
      assert.ok(offDeg <= 0.2, `${backend}: ${offDeg.toFixed(3)}° off`)
      assert.deepEqual(errors, [])
      await context.close()
    }
  } finally {
    await gpu?.close()
  }
})

// W3 (design「光照」): Beijing on 2026-10-26, the full moon. From 17:40 (the sun just down, still the shadowing
// light) to 18:40 (the moon takes it) and 22:00 (the moon 54° up): no shader program is built, so nightfall
// compiles nothing; at 22:00 the yard at EV100 −3 is seen, about as noon at sunny 16 (0.22 lux of moonlight).
await check('W3 dusk: by default the picture dims steadily from late afternoon to night, without going dark and jumping back', async () => {
  // The meter and the drawn sky once disagreed by up to 6 stops with the sun 7–11° down: dark at 18:10, bright again at 18:20 (owner 2026-10-23).
  // The low sun's darkening holds from about 4° up until the night's takes over, so the afterglow may lift the picture a little (up to about 4).
  const beijing = { latitude_deg: 39.9042, longitude_deg: 116.4074, timezone: 'Asia/Shanghai', place: '北京', date: '2026-10-26' }
  const { context, page, errors, settle, change, sky } = await physicalYard('physical-noon', (scene) => {
    Object.assign(scene.environment.sky, beijing, { local_time: '17:00' })
    Object.assign(scene.render, { exposure_mode: 'ambient', exposure_compensation: 0 })
  })
  const rows = [[ '17:00', (await lumaStats(page, await settle(), { level: 250 })).mean ]]
  for (let m = 17 * 60 + 5; m <= 19 * 60; m += 5) {
    const t = `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
    rows.push([t, (await lumaStats(page, await change(sky({ local_time: t })), { level: 250 })).mean])
  }
  console.log(`W3 dusk: ${rows.map(([t, v]) => `${t} ${v.toFixed(0)}`).join(', ')}`)
  for (let i = 1; i < rows.length; i++) {
    const step = rows[i][1] - rows[i - 1][1]
    assert.ok(step > -20 && step < 5, `${rows[i - 1][0]} → ${rows[i][0]}: ${step.toFixed(1)}`)
  }
  assert.ok(Math.min(...rows.map(([, v]) => v)) > 70, 'never dark')
  assert.deepEqual(errors, [])
  await context.close()
})

await check('W3 moonlight: by default the full moon’s yard is seen, darker than noon; by hand at EV100 −3 too; nightfall builds no shader', async () => {
  const beijing = { latitude_deg: 39.9042, longitude_deg: 116.4074, timezone: 'Asia/Shanghai', place: '北京', date: '2026-10-26' }
  // The default camera as a new scene has it (Epic revision v5): ambient metering, no compensation.
  const { context, page, errors, settle, change, sky } = await physicalYard('physical-noon', (scene) => {
    Object.assign(scene.environment.sky, beijing, { local_time: '12:00' })
    Object.assign(scene.render, { exposure_mode: 'ambient', exposure_compensation: 0 })
  })
  const programs = () => page.evaluate(() => [...window.__sceneGPU.live].filter((h) => h.role === 'viewport').reduce((n, h) => n + h.programs, 0))
  const noon = await lumaStats(page, await settle(), { level: 250 })
  await change(sky({ local_time: '17:40' }))
  const before = await programs()
  await change(sky({ local_time: '18:40' }))
  const night = await lumaStats(page, await change(sky({ local_time: '22:00' })), { level: 250 })
  const after = await programs()
  await shot(page, 'w3-full-moon-auto')
  const manual = await lumaStats(page, await change([{ op: 'set_render', render: { exposure_mode: 'manual', exposure_ev100: -3 } }]), { level: 250 })
  await shot(page, 'w3-full-moon-ev-3')
  const rgb = (l) => [l.r, l.g, l.b].map((v) => v.toFixed(0))
  console.log(`W3 moonlight: noon mean ${noon.mean.toFixed(0)}; 22:00 ambient ${night.mean.toFixed(0)} (rgb ${rgb(night)}), clipped ${(night.bright * 100).toFixed(2)}%; by hand at −3 ${manual.mean.toFixed(0)} (rgb ${rgb(manual)}); programs ${before} → ${after}`)
  assert.equal(after, before, 'no shader program built from dusk to night')
  assert.ok(night.mean > 40 && night.mean < noon.mean - 20 && night.bright < 0.02, 'metered from the ambient light the yard is seen, darker than at noon')
  assert.ok(manual.mean > 60 && manual.mean < 220 && manual.bright < 0.02, 'by hand at −3 the yard is seen: neither dark nor blown')
  assert.deepEqual(errors, [])
  await context.close()
})

await check('W3 night look: by a full moon it turns the yard blue at the same brightness; at noon it does nothing', async () => {
  const beijing = { latitude_deg: 39.9042, longitude_deg: 116.4074, timezone: 'Asia/Shanghai', place: '北京', date: '2026-10-26' }
  const { context, page, errors, settle, change, sky, server } = await physicalYard('physical-noon', (scene) => {
    Object.assign(scene.environment.sky, beijing, { local_time: '22:00' })
    Object.assign(scene.render, { exposure_mode: 'ambient', exposure_compensation: 0 })
  })
  const look = (v) => sky({ night: { ...server.scene.environment.sky.night, night_look: v } })
  const on = await lumaStats(page, await settle(), { level: 250 })
  await shot(page, 'w3-night-look-1')
  const off = await lumaStats(page, await change(look(0)), { level: 250 })
  await shot(page, 'w3-night-look-0')
  const noonOff = await change([...sky({ local_time: '12:00' })])
  const noonOn = await change(look(1))
  const noon = await compareShots(page, noonOff, noonOn, 0)
  const rgb = (l) => [l.r, l.g, l.b].map((v) => v.toFixed(0))
  console.log(`W3 night look: 22:00 at 1 mean ${on.mean.toFixed(1)} (rgb ${rgb(on)}), at 0 ${off.mean.toFixed(1)} (rgb ${rgb(off)}); noon off by ${noon.error ?? `${noon.over}%`}`)
  assert.ok(Math.abs(on.mean / off.mean - 1) < 0.03, 'the same brightness')
  assert.ok(on.b / on.r > (off.b / off.r) * 1.1, 'bluer')
  assert.ok(!noon.error && noon.over === 0, 'nothing at noon')
  assert.deepEqual(errors, [])
  await context.close()
})

await check('W3 new moon: by default the moonless yard is darker than the full moon’s yet not black; the same night draws alike twice', async () => {
  const beijing = { latitude_deg: 39.9042, longitude_deg: 116.4074, timezone: 'Asia/Shanghai', place: '北京', local_time: '22:00' }
  const { context, page, errors, settle, change, sky } = await physicalYard('physical-noon', (scene) => {
    Object.assign(scene.environment.sky, beijing, { date: '2026-10-26' })
    Object.assign(scene.render, { exposure_mode: 'ambient', exposure_compensation: 0 })
  })
  const full = await lumaStats(page, await settle(), { level: 250 })
  const first = await change(sky({ date: '2026-11-09' }))
  await shot(page, 'w3-new-moon-auto')
  const again = await change(sky({ local_time: '22:00' }))
  const moonless = await lumaStats(page, first, { level: 250 })
  const twice = await compareShots(page, first, again, 0)
  console.log(`W3 new moon: full moon mean ${full.mean.toFixed(0)}, new moon ${moonless.mean.toFixed(0)}; drawn twice off by ${twice.error ?? `${twice.over}%`}`)
  assert.ok(moonless.mean < full.mean && moonless.mean > 20, 'darker than the full moon, yet not black')
  assert.ok(!twice.error && twice.over === 0, 'the same night draws alike')
  assert.deepEqual(errors, [])
  await context.close()
})

await check('W3 environment tab: the night sky’s switches, strengths and look; the moon’s day with a jump to a new moon and back; the exposure modes of a camera and of the default camera', async () => {
  const { server, context, page, errors, sky, time } = await physicalTab()
  const city = page.getByRole('combobox', { name: '城市' })
  await city.fill('北京')
  await page.getByRole('option', { name: /北京/ }).first().click()
  await waitFor(() => sky().place === '北京', 'Beijing')
  await page.getByLabel('日期').fill('2026-10-26')
  await waitFor(() => sky().date === '2026-10-26', 'the date')
  await time('22:00')
  const moonDay = page.getByRole('region', { name: '月亮的一天' })
  assert.equal(await moonDay.getByRole('status', { name: '月相' }).textContent(), '满月')
  assert.match(await moonDay.getByRole('status', { name: '月亮照亮比例' }).textContent(), /^(9[5-9]|100)%$/)
  await saved(page)
  await moonDay.getByRole('button', { name: /^下一个新月/ }).click()
  await waitFor(() => sky().date === '2026-11-09', 'the next new moon')
  assert.equal(await moonDay.getByRole('status', { name: '月相' }).textContent(), '新月')
  await saved(page)
  await focusEditor(page)
  await page.keyboard.press(`${modKey}+KeyZ`)
  await waitFor(() => sky().date === '2026-10-26', 'undo goes back to the full moon')

  const night = page.getByRole('group', { name: '夜空' })
  await night.getByRole('checkbox', { name: '月亮' }).uncheck()
  await waitFor(() => sky().night.moon === false, 'the moon off')
  await night.getByRole('checkbox', { name: '月亮' }).check()
  await waitFor(() => sky().night.moon === true, 'the moon on')
  for (const [label, key, value] of [['月亮亮度', 'moon_strength', 2], ['星空亮度', 'stars_strength', 0.5], ['夜色', 'night_look', 0.5]]) {
    const field = night.getByRole('spinbutton', { name: label })
    await field.fill(String(value))
    await field.press('Enter')
    await waitFor(() => sky().night[key] === value, `${key} written`)
  }
  await page.getByRole('group', { name: '太阳位置' }).getByRole('button', { name: '手动角度' }).click()
  await waitFor(() => sky().sun_mode === 'manual', 'manual angles')
  assert.ok(await night.getByRole('checkbox', { name: '银河' }).isDisabled(), 'the night sky greyed under manual angles')
  assert.ok(await night.getByRole('spinbutton', { name: '夜色' }).isEnabled(), 'the night look still works')
  await night.getByText('只在「地点和时间」下生效').waitFor()

  // A camera stored before the exposure modes reads as manual; switched to ambient metering it shows the compensation.
  await page.getByRole('treeitem', { name: /shot/ }).click()
  const exposure = page.getByRole('group', { name: '曝光', exact: true })
  const camera = server.scene.objects.find((o) => o.kind === 'camera')
  assert.equal(await exposure.getByRole('combobox', { name: 'ISO' }).count(), 1, 'manual: ISO and shutter')
  await exposure.getByRole('group', { name: '曝光模式' }).getByRole('button', { name: '环境测光' }).click()
  await waitFor(() => server.object(camera.id).camera.exposure_mode === 'ambient', 'the camera metered from the ambient light')
  assert.equal(await exposure.getByRole('combobox', { name: 'ISO' }).count(), 0, 'ambient metering: no ISO')
  const compensation = exposure.getByRole('spinbutton', { name: '曝光补偿（档）' })
  await compensation.fill('1')
  await compensation.press('Enter')
  await waitFor(() => server.object(camera.id).camera.exposure_compensation === 1, 'the compensation written')
  await page.keyboard.press('Escape')
  await page.getByRole('tablist', { name: '属性' }).getByRole('tab', { name: '渲染', exact: true }).click()
  const modes = page.getByRole('group', { name: '默认摄像机曝光' })
  assert.equal(await modes.getByRole('button', { name: '环境测光' }).getAttribute('aria-pressed'), 'true', 'the default camera on ambient metering')
  const fill = async (label, value) => {
    const f = page.getByRole('spinbutton', { name: label })
    await f.fill(String(value))
    await f.press('Enter')
  }
  await fill('环境测光补偿（档）', -1)
  await waitFor(() => server.scene.render.exposure_compensation === -1, 'the default compensation written')
  await modes.getByRole('button', { name: '手动' }).click()
  await waitFor(() => server.scene.render.exposure_mode === 'manual', 'the default camera by hand')
  await page.getByText(/银河 −7/).waitFor()
  assert.ok(await page.getByRole('spinbutton', { name: '默认曝光（EV100）' }).isEnabled())
  assert.deepEqual(errors, [])
  await context.close()
})

// SCENE_E2E_W3_PERF=<dir> (AC-W3-10), this machine's GPU at 1600 × 1000, 2× pixels: AC-9's scene under the
// physical sky at night (Shanghai, 2026-09-23 at 21:00, a gibbous moon up). Frame times standing still, and
// dragging the time of day a minute a frame from 19:00 for 3 s. Written to w3-perf-<SCENE_E2E_W3_PERF_LABEL>.json.
/** Per pixel between two pictures of one view, from the row at share `from` of its height down: how many changed (by more than 2), the changed pixels' mean colour in each, and the top row's largest change. */
async function pixelChange(page, a, b, from = 0) {
  return page.evaluate(async ([a, b, from]) => {
    const load = (src) => new Promise((resolve) => { const i = new Image(); i.onload = () => resolve(i); i.src = src })
    const [x, y] = await Promise.all([load(a), load(b)])
    const pixels = (img) => {
      const c = document.createElement('canvas')
      c.width = img.width
      c.height = img.height
      const g = c.getContext('2d')
      g.drawImage(img, 0, 0)
      return g.getImageData(0, 0, img.width, img.height).data
    }
    const p = pixels(x)
    const q = pixels(y)
    const before = [0, 0, 0]
    const after = [0, 0, 0]
    let changed = 0
    let top = 0
    const start = Math.floor(x.height * from) * x.width * 4
    for (let k = start; k < p.length; k += 4) {
      const most = Math.max(Math.abs(p[k] - q[k]), Math.abs(p[k + 1] - q[k + 1]), Math.abs(p[k + 2] - q[k + 2]))
      if (k < x.width * 4) top = Math.max(top, most)
      if (most <= 2) continue
      changed++
      for (let c = 0; c < 3; c++) {
        before[c] += p[k + c]
        after[c] += q[k + c]
      }
    }
    const n = Math.max(changed, 1)
    return { changed: changed / ((p.length - start) / 4), before: before.map((v) => v / n), after: after.map((v) => v / n), top }
  }, [`data:image/png;base64,${a.toString('base64')}`, `data:image/png;base64,${b.toString('base64')}`, from])
}

// W4 (design「关键机制」): the yard at noon, its surfaces a few metres to some tens away. At the true distance the air
// between does next to nothing; × 1000 they stand kilometres off and go blue, grey in haze, warm at dusk; off, the
// picture is W3's. The sky's background is the same throughout.
await check('W4 far: the aerial perspective blues and pales the yard as the distance scale grows; off it is gone; the sky is left alone', async () => {
  const { context, page, errors, settle, change, sky, server } = await physicalYard('physical-noon', (scene) => {
    Object.assign(scene.render, { exposure_mode: 'ambient', exposure_compensation: 0 })
  })
  const aerial = (patch) => sky({ aerial_perspective: { ...server.scene.environment.sky.aerial_perspective, ...patch } })
  const on1 = await settle()
  const off = await change(aerial({ enabled: false }))
  await shot(page, 'w4-off')
  const on100 = await change(aerial({ enabled: true, distance_scale: 100 }))
  const on1000 = await change(aerial({ distance_scale: 1000 }))
  await shot(page, 'w4-1000')
  // AC-W4-8: the same picture drawn again is the same, pixel for pixel.
  const again = await compareShots(page, on1000, await settle(), 0)
  assert.ok(!again.error && again.over === 0, `drawn again: ${again.error ?? `${again.over}% off`}`)
  const hazy = await change(sky({ dust_density: 12 }))
  const hazyOff = await change(aerial({ enabled: false }))
  const duskOff = await change(sky({ dust_density: 1, local_time: '17:45' }))
  const dusk = await change(aerial({ enabled: true }))
  const at1 = await pixelChange(page, off, on1)
  const at100 = await pixelChange(page, off, on100)
  const at1000 = await pixelChange(page, off, on1000)
  const atHaze = await pixelChange(page, hazyOff, hazy)
  const atDusk = await pixelChange(page, duskOff, dusk)
  const fmt = (c) => `${(c.changed * 100).toFixed(1)}% changed, rgb ${c.before.map((v) => v.toFixed(0))} → ${c.after.map((v) => v.toFixed(0))}, top row ${c.top}`
  console.log(`W4 far: ×1 ${fmt(at1)}; ×100 ${fmt(at100)}; ×1000 ${fmt(at1000)}; hazy ×1000 ${fmt(atHaze)}; dusk ×1000 ${fmt(atDusk)}`)
  const blue = (rgb) => rgb[2] / rgb[0]
  assert.ok(at1.changed < 0.005, 'at the true distance a yard shows next to nothing')
  assert.ok(at100.changed > 0.1 && at1000.changed > 0.6, 'more of the yard changes as the scale grows')
  assert.ok(blue(at1000.after) > blue(at1000.before) * 1.05, 'bluer at noon')
  // Haze scatters little sideways and away from the sun but takes much out: greyer, not bluer (not brighter unless facing the sun).
  assert.ok(blue(atHaze.after) < blue(at1000.after), 'greyer in haze than in clear air')
  assert.ok(blue(atDusk.after) < blue(atDusk.before), 'warmer at dusk')
  for (const c of [at1, at100, at1000, atHaze, atDusk]) assert.equal(c.top, 0, 'the sky at the top is left alone')
  assert.deepEqual(errors, [])
  await context.close()
})

await check('W4 real-time GI: the aerial perspective blues the yard there too, after the GI and the fog', async () => {
  const { context, page, errors, settle, change, sky, server } = await physicalYard('physical-noon', (scene) => {
    Object.assign(scene.render, { exposure_mode: 'ambient', exposure_compensation: 0, engine: 'realtime_gi' })
    scene.environment.sky.aerial_perspective = { enabled: true, distance_scale: 1000 }
  })
  const on = await lumaStats(page, await settle(), { level: 250 })
  await shot(page, 'w4-gi-1000')
  const off = await lumaStats(page, await change(sky({ aerial_perspective: { ...server.scene.environment.sky.aerial_perspective, enabled: false } })), { level: 250 })
  console.log(`W4 real-time GI: ×1000 rgb ${[on.r, on.g, on.b].map((v) => v.toFixed(0))}, off ${[off.r, off.g, off.b].map((v) => v.toFixed(0))}`)
  assert.ok(on.b / on.r > (off.b / off.r) * 1.03, 'bluer with the aerial perspective')
  assert.deepEqual(errors, [])
  await context.close()
})

await check('W4 environment tab: the aerial perspective’s switch and distance scale, the scale greyed while off, undo', async () => {
  const { context, page, errors, sky } = await physicalTab()
  const group = page.getByRole('group', { name: '空气透视' })
  const scale = group.getByRole('spinbutton', { name: '距离倍率' })
  assert.equal(await scale.inputValue(), '1')
  await scale.fill('100')
  await scale.press('Enter')
  await waitFor(() => sky().aerial_perspective.distance_scale === 100, 'the scale written')
  // The slider is on a log scale: its middle, 10^1, is ×10.
  const slider = group.getByRole('slider', { name: '距离倍率' })
  await slider.fill('1')
  await waitFor(() => sky().aerial_perspective.distance_scale === 10, 'the slider writes ×10 at its 10^1')
  await group.getByRole('checkbox', { name: '空气透视' }).uncheck()
  await waitFor(() => sky().aerial_perspective.enabled === false, 'off')
  assert.ok(await scale.isDisabled(), 'the scale greyed while off')
  await saved(page)
  await focusEditor(page)
  await page.keyboard.press(`${modKey}+KeyZ`)
  await waitFor(() => sky().aerial_perspective.enabled === true, 'undo turns it back on')
  assert.deepEqual(errors, [])
  await context.close()
})

// fix/scene-sun-cascaded-shadows: one shadow map over every caster spent its texels on a big box far off, and the
// shadows in the yard went jagged and came off their casters. In cascades, the map by the camera covers the yard
// alone: the box 200 m off changes nothing in the lower half of the view, where the yard's shadows are.
await check('sun shadows: a big box 200 m off leaves the yard’s shadows as they were', async () => {
  const { context, page, errors, settle, change } = await physicalYard('physical-noon', (scene) => {
    Object.assign(scene.render, { exposure_mode: 'ambient', exposure_compensation: 0 })
  })
  const before = await settle()
  await shot(page, 'sun-shadow-yard')
  const tower = { id: gid('tower'), kind: 'primitive', name: '远处大楼', parent_id: null, order: 90, transform: { ...identity(), position: [-150, 0, -180] }, visible: true, locked: false, primitive: { builtin: 'box@1', params: { width: 40, height: 40, depth: 40 } } }
  const after = await change([{ op: 'add_objects', objects: [tower] }])
  await shot(page, 'sun-shadow-tower')
  const lower = await pixelChange(page, before, after, 0.5)
  console.log(`sun shadows: the tower changes ${(lower.changed * 100).toFixed(3)}% of the lower half`)
  assert.ok(lower.changed < 0.001, `the yard's shadows as they were (${(lower.changed * 100).toFixed(3)}% changed)`)
  assert.deepEqual(errors, [])
  await context.close()
})

// AC-W4-5, this machine's GPU: the yard looking up at × 1000 exported on WebGPU and through the WebGL2 backend. W2's
// limits, or where W2's own picture is already over them (physical-noon-shot, accepted in W2), no further off than
// the same picture without the aerial perspective.
if (process.env.SCENE_E2E_W4_GPU) await check('W4 parity: the aerial perspective on WebGPU and on the WebGL2 backend', async () => {
  const dir = process.env.SCENE_E2E_W4_GPU
  const gpu = await chromium.launch({ headless: true, args: metal })
  const rows = []
  const over = []
  const edit = (enabled) => (scene) => {
    lookingUp(scene)
    scene.environment.sky.aerial_perspective = { enabled, distance_scale: 1000 }
  }
  try {
    const page = await (await gpu.newContext()).newPage()
    for (const name of ['physical-noon', 'physical-dusk']) {
      const pair = async (enabled) => {
        const webgpu = await exportReference(gpu, name, { edit: edit(enabled) })
        const webgl = await exportReference(gpu, name, { edit: edit(enabled), forceWebGL: true })
        assert.ok(webgl.backends.some((b) => b === 'scene renderer (offscreen): webgl2'), `${name}: ${webgl.backends}`)
        const out = {}
        for (const img of webgl.images.filter((i) => i.pass === 'lit')) out[img.file] = { m: await compareShots(page, webgpu.images.find((i) => i.file === img.file).png, img.png), file: img.file }
        return out
      }
      const on = await pair(true)
      const off = await pair(false)
      for (const [file, { m }] of Object.entries(on)) {
        const without = off[file].m
        const within = !m.error && m.mean <= parityLimits.lit.mean && m.over <= parityLimits.lit.over
        const noWorse = !m.error && !without.error && m.mean <= without.mean + 0.1 && m.over <= without.over + 0.05
        const ok = within || noWorse
        if (m.sheet) await writeFile(`${dir}/${file.replace('.png', '')}-w4-webgl2.jpg`, m.sheet)
        rows.push({ file, mean: m.error ? null : Number(m.mean.toFixed(4)), over_percent: m.error ? null : Number(m.over.toFixed(4)), without: without.error ? null : { mean: Number(without.mean.toFixed(4)), over_percent: Number(without.over.toFixed(4)) }, ok })
        if (!ok) over.push(`${file}: ${m.error ?? `mean ${m.mean.toFixed(3)}, > 8 ${m.over.toFixed(3)}%`}`)
        console.log(`W4 parity ${file}: mean ${m.mean?.toFixed(3)}, > 8 ${m.over?.toFixed(4)}%; without ${without.mean?.toFixed(3)}, ${without.over?.toFixed(4)}%${ok ? '' : ' (over)'}`)
      }
    }
    await writeFile(`${dir}/w4-parity.json`, `${JSON.stringify({ machine: machineInfo(), chromium: gpu.version(), limits: parityLimits.lit, rows }, null, 2)}\n`)
  } finally {
    await gpu.close()
  }
  assert.deepEqual(over, [], 'over the threshold: for the owner to look at')
})

if (process.env.SCENE_E2E_W3_PERF) await check('W3 performance: the physical sky at night on this machine’s GPU', async () => {
  const dir = process.env.SCENE_E2E_W3_PERF
  const label = process.env.SCENE_E2E_W3_PERF_LABEL ?? 'after'
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const context = await gpu.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 })
    const server = new SceneServer()
    perfScene(server)
    const physical = JSON.parse(readFileSync(new URL('fixtures/scene-reference/physical-noon.json', import.meta.url), 'utf8')).environment.sky
    server.scene.environment.sky = { ...physical, local_time: '21:00' }
    // W4: SCENE_E2E_W3_PERF_AERIAL=off measures without the aerial perspective (AC-W4-9 against it on, the default).
    if (process.env.SCENE_E2E_W3_PERF_AERIAL === 'off') server.scene.environment.sky.aerial_perspective = { enabled: false, distance_scale: 1 }
    server.scene.render.exposure_ev100 = -3
    const { page, errors } = await open(server, { context })
    const { x, y } = await viewportCenter(page)
    await page.mouse.move(x, y)
    await shading(page, '最终渲染')
    await waitFor(async () => (await page.evaluate(() => window.__sceneGPU.compiling)) === 0, 'compiled', 60_000)
    await sleep(1500)
    const record = { machine: machineInfo(), chromium: gpu.version(), viewport: '1600 × 1000, 2× pixels', scene: 'AC-9 (about 200 objects, 4 lights) under the physical sky, Shanghai 2026-09-23 at 21:00, EV100 −3', label }
    await orbitFrames(page, 1000)
    record.frames = frameStats(await orbitFrames(page, 4000))
    const drag = await page.evaluate(() => new Promise((resolve) => {
      const slider = document.querySelector('input[type=range][aria-label="当地时刻"]')
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      const times = []
      let minute = 19 * 60
      const start = performance.now()
      const tick = (t) => {
        times.push(t)
        set.call(slider, String(minute++))
        slider.dispatchEvent(new Event('input', { bubbles: true }))
        if (t - start < 3000) requestAnimationFrame(tick)
        else resolve({ times })
      }
      requestAnimationFrame(tick)
    }))
    record.drag = frameStats(drag.times)
    record.requests = await page.evaluate(() => performance.getEntriesByType('resource').map((r) => r.name).filter((n) => /nightSky|stars|moon/.test(n)))
    console.log(`W3 performance: ${JSON.stringify(record, null, 1)}`)
    await writeFile(`${dir}/w3-perf-${label}.json`, `${JSON.stringify(record, null, 2)}\n`)
    assert.deepEqual(errors, [])
    await context.close()
  } finally {
    await gpu.close()
  }
})

// --- R2: the real-time GI ---------------------------------------------------------

// The offscreen shooter on its own: shots in a row, and what its renderer holds after each.
const giFixture = new URL('../.scene-gi-qa.html', import.meta.url)
await writeFile(
  giFixture,
  `<html><body><script>window.__sceneTest = true</script><script type="module">
import * as THREE from 'three';
import { openShooter } from '/src/creative-scene/host/render.ts';
import { cameraFraming } from '/src/creative-scene/host/framing.ts';
window.__THREE = THREE;
window.__shots = async (scene, n, side) => {
  const shooter = await openShooter(scene, {}, 'lit');
  const framing = cameraFraming(scene, scene.objects.find((o) => o.kind === 'camera').id, side);
  const held = [];
  try {
    for (let i = 0; i < n; i++) {
      // render_view's frame count: the pipeline is the same, a quarter of the frames on SwiftShader.
      await shooter.shoot(framing, { kind: 'lit', type: 'image/png', use: 'view' });
      const { textures, renderTargets, uniformBuffers, programs } = [...window.__sceneGPU.live].filter((h) => h.role === 'offscreen').at(-1).info.memory;
      held.push({ textures, renderTargets, uniformBuffers, programs });
    }
  } finally {
    shooter.close();
  }
  return held;
};
// One picture drawn while a background-ticker heartbeat beats every second (the executor's lease renewal is
// one): the beats and the longest gap between them.
window.__heartbeat = async (scene, kind, side) => {
  const { backgroundTicker } = await import('/src/creative-scene/host/ticker.ts');
  const shooter = await openShooter(scene, {}, kind === 'lit' ? 'lit' : 'clay');
  const beats = [performance.now()];
  const stop = backgroundTicker().every(1000, () => beats.push(performance.now()));
  try {
    const framing = cameraFraming(scene, scene.objects.find((o) => o.kind === 'camera').id, side);
    const started = performance.now();
    const blob = await shooter.shoot(framing, { kind, type: 'image/png' });
    const ms = performance.now() - started;
    beats.push(performance.now());
    const gaps = beats.slice(1).map((t, i) => t - beats[i]);
    return { ms, beats: beats.length - 2, longest: Math.max(...gaps), width: framing.width, height: framing.height, bytes: blob.size };
  } finally {
    stop();
    shooter.close();
  }
};
// An export's images as drawn (host/exportShots.ts renderShots): each one's encoding and size.
window.__sizes = async (doc, plan) => {
  const { renderShots } = await import('/src/creative-scene/host/exportShots.ts');
  const { loadModels } = await import('/src/creative-scene/host/loadModels.ts');
  const out = await renderShots({ read: async () => doc, loadModels: (d) => loadModels(d.scene, d.models), open: (d, look) => openShooter(d.scene, d.models, look) }, 'doc', plan);
  if (!out.ok) return out;
  return Promise.all(out.images.map(async (i) => {
    const bitmap = await createImageBitmap(i.blob);
    return { camera: i.camera, pass: i.pass, type: i.blob.type, width: bitmap.width, height: bitmap.height };
  }));
};
// One picture's SHA-256: what the renderer in effect draws for a pass.
window.__hash = async (scene, kind, side) => {
  const shooter = await openShooter(scene, {}, kind === 'lit' ? 'lit' : 'clay');
  try {
    const framing = cameraFraming(scene, scene.objects.find((o) => o.kind === 'camera').id, side);
    const blob = await shooter.shoot(framing, { kind, type: 'image/png', use: 'view' });
    return [...new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))].map((b) => b.toString(16).padStart(2, '0')).join('');
  } finally {
    shooter.close();
  }
};
// One export picture's residual noise (R0's measure, R2 tasks 5.1): mean |grey − its Gaussian blur, σ 6 px at
// 2048| over a box given as fractions of the picture; and how long the picture took.
window.__noise = async (scene, kind, side, box) => {
  const shooter = await openShooter(scene, {}, kind === 'lit' ? 'lit' : 'clay');
  try {
    const framing = cameraFraming(scene, scene.objects.find((o) => o.kind === 'camera').id, side);
    const started = performance.now();
    const blob = await shooter.shoot(framing, { kind, type: 'image/png' });
    const ms = performance.now() - started;
    const bitmap = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const c2d = canvas.getContext('2d');
    c2d.drawImage(bitmap, 0, 0);
    const [x0, y0, x1, y1] = [box[0] * bitmap.width, box[1] * bitmap.height, box[2] * bitmap.width, box[3] * bitmap.height].map(Math.round);
    const w = x1 - x0, h = y1 - y0;
    const rgba = c2d.getImageData(x0, y0, w, h).data;
    const grey = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) grey[i] = Math.round(0.299 * rgba[4 * i] + 0.587 * rgba[4 * i + 1] + 0.114 * rgba[4 * i + 2]);
    const sigma = (6 * bitmap.width) / 2048, r = Math.ceil(3 * sigma);
    const kernel = Array.from({ length: 2 * r + 1 }, (_, i) => Math.exp(-((i - r) ** 2) / (2 * sigma * sigma)));
    const sum = kernel.reduce((a, b) => a + b);
    const blur = (src, step, n, count, stride) => {
      const out = new Float32Array(src.length);
      for (let line = 0; line < count; line++) for (let i = 0; i < n; i++) {
        let v = 0;
        for (let k = -r; k <= r; k++) v += kernel[k + r] * src[line * stride + Math.min(n - 1, Math.max(0, i + k)) * step];
        out[line * stride + i * step] = v / sum;
      }
      return out;
    };
    const blurred = blur(blur(grey, 1, w, h, w), w, h, w, 1);
    let total = 0;
    for (let i = 0; i < w * h; i++) total += Math.abs(grey[i] - blurred[i]);
    return { noise: total / (w * h), ms, width: framing.width, height: framing.height };
  } finally {
    shooter.close();
  }
};
// One export picture (R2 AC-R2-3): the mean colour of boxes given as fractions of it, and the picture as a JPEG.
window.__regions = async (scene, kind, side, boxes) => {
  const shooter = await openShooter(scene, {}, kind === 'lit' ? 'lit' : 'clay');
  try {
    const framing = cameraFraming(scene, scene.objects.find((o) => o.kind === 'camera').id, side);
    const blob = await shooter.shoot(framing, { kind, type: 'image/png' });
    const bitmap = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const c2d = canvas.getContext('2d');
    c2d.drawImage(bitmap, 0, 0);
    const means = boxes.map((box) => {
      const [x0, y0, x1, y1] = [box[0] * bitmap.width, box[1] * bitmap.height, box[2] * bitmap.width, box[3] * bitmap.height].map(Math.round);
      const d = c2d.getImageData(x0, y0, x1 - x0, y1 - y0).data;
      const sum = [0, 0, 0];
      for (let i = 0; i < d.length; i += 4) for (let c = 0; c < 3; c++) sum[c] += d[i + c];
      return sum.map((v) => v / (d.length / 4));
    });
    const jpeg = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
    const bytes = new Uint8Array(await jpeg.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { means, jpeg: btoa(binary), width: bitmap.width, height: bitmap.height };
  } finally {
    shooter.close();
  }
};
// S2's AC-S2-2: one lit picture at side, and the indirect irradiance its probes give each region against a
// per-pixel reference (gpuTestHooks.probeRegions, render/trace/checks.ts probeCheck), the two as grey pictures
// at one exposure (twice the reference's mean white; nothing hit dark purple).
window.__probeRegions = async (scene, side, request) => {
  const b64 = (bytes) => {
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(binary);
  };
  window.__sceneGPU.probeRegions = { ...request };
  const shooter = await openShooter(scene, {}, 'lit');
  try {
    const framing = cameraFraming(scene, scene.objects.find((o) => o.kind === 'camera').id, side);
    const blob = await shooter.shoot(framing, { kind: 'lit', type: 'image/png' });
    const result = window.__sceneGPU.probeRegions.result;
    if (!result) return { error: 'the picture drew no probes' };
    const { drawn, reference, ...numbers } = result;
    const known = reference.filter((v) => v !== null);
    const white = (2 * known.reduce((a, v) => a + v, 0)) / Math.max(known.length, 1);
    const srgb = (v) => 255 * Math.min(1, Math.max(0, v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055));
    const grey = async (values) => {
      const canvas = new OffscreenCanvas(numbers.width, numbers.height);
      const c2d = canvas.getContext('2d');
      const img = c2d.createImageData(numbers.width, numbers.height);
      values.forEach((v, i) => img.data.set(v === null ? [40, 0, 40, 255] : [srgb(v / white), srgb(v / white), srgb(v / white), 255], 4 * i));
      c2d.putImageData(img, 0, 0);
      return b64(new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer()));
    };
    return { ...numbers, white, png: b64(new Uint8Array(await blob.arrayBuffer())), drawnPng: await grey(drawn), referencePng: await grey(reference), raw: request.raw ? { drawn, reference } : undefined };
  } finally {
    window.__sceneGPU.probeRegions = null;
    shooter.close();
  }
};
// One picture as a PNG, base64, through the backend asked for (forceWebGL: the WebGL2 one).
window.__png = async (scene, kind, side, use, forceWebGL) => {
  window.__sceneGPU.forceWebGL = forceWebGL;
  const shooter = await openShooter(scene, {}, kind === 'lit' ? 'lit' : 'clay');
  try {
    const framing = cameraFraming(scene, scene.objects.find((o) => o.kind === 'camera').id, side);
    const bytes = new Uint8Array(await (await shooter.shoot(framing, { kind, type: 'image/png', use })).arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(binary);
  } finally {
    shooter.close();
    window.__sceneGPU.forceWebGL = false;
  }
};
// One export image timed as the export draws and encodes it (exportShots.ts), on a shooter of its own; or why not.
window.__timed = async (scene, kind, resolution) => {
  const { imageTypeOf, longSideOf } = await import('/src/creative-scene/render/engines.ts');
  const encoding = imageTypeOf(kind, resolution);
  const shooter = await openShooter(scene, {}, kind === 'lit' ? 'lit' : 'clay');
  try {
    const framing = cameraFraming(scene, scene.objects.find((o) => o.kind === 'camera').id, longSideOf(resolution));
    const started = performance.now();
    const blob = await shooter.shoot(framing, { kind, type: encoding.type, quality: encoding.quality });
    await shooter.confirm();
    return { ms: Math.round(performance.now() - started), bytes: blob.size, type: blob.type, width: framing.width, height: framing.height };
  } catch (e) {
    return { error: String(e?.message ?? e) };
  } finally {
    shooter.close();
  }
};
// W5: one picture through the scene's camera as RGBA (base64), and where document-space points land in it.
window.__picture = async (scene, kind, side, points = []) => {
  const THREE = await import('three');
  const { positionToView } = await import('/src/creative-scene/space.ts');
  const shooter = await openShooter(scene, {}, kind === 'lit' ? 'lit' : 'clay');
  try {
    const framing = cameraFraming(scene, scene.objects.find((o) => o.kind === 'camera').id, side);
    const blob = await shooter.shoot(framing, { kind, type: 'image/png' });
    const bitmap = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const c2d = canvas.getContext('2d');
    c2d.drawImage(bitmap, 0, 0);
    const bytes = c2d.getImageData(0, 0, bitmap.width, bitmap.height).data;
    const camera = new THREE.PerspectiveCamera(framing.fov, framing.width / framing.height, framing.near, framing.far);
    camera.position.fromArray(framing.position);
    camera.quaternion.fromArray(framing.quaternion);
    camera.updateMatrixWorld();
    const at = points.map((p) => {
      const v = new THREE.Vector3(...positionToView(p)).project(camera);
      return [((v.x + 1) / 2) * bitmap.width, ((1 - v.y) / 2) * bitmap.height];
    });
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { width: bitmap.width, height: bitmap.height, rgba: btoa(binary), at, framing };
  } finally {
    shooter.close();
  }
};
// scene-skinned-humanoid AC-6: a skinned model, given as a local model, in a test pose. Each camera's lit picture:
// its red blobs (connected, at least 6 pixels: the model's mark and what mirrors it) and where the mark and its
// image in a mirror at document height mirrorY should be, from the pose's static geometry (null off the picture).
window.__posed = async (scene, rev, glb64, summary, objectID, pose, cameras, side, mirrorY) => {
  const THREE = await import('three');
  const { positionToView } = await import('/src/creative-scene/space.ts');
  const { modelCache } = await import('/src/creative-scene/models/cache.ts');
  const { setPose, posingFor, posableOf, posedGeometries, skeletonBounds } = await import('/src/creative-scene/rig/pose.ts');
  modelCache.register(rev, { glb: Uint8Array.from(atob(glb64), (c) => c.charCodeAt(0)).buffer, summary });
  const parts = await modelCache.load(rev, null);
  setPose(objectID, pose);
  const p = posableOf(parts.skeleton.template, summary.rig, summary.manifest.skeleton);
  const held = posedGeometries(p, rev, parts.skeleton.rest, posingFor(objectID, undefined, p.prepared));
  const mark = skeletonBounds(p, held.geometries).getCenter(new THREE.Vector3()).toArray();
  held.release();
  const image = [mark[0], 2 * mirrorY - mark[1], mark[2]];
  const shooter = await openShooter(scene, { [rev]: summary }, 'lit');
  try {
    const out = [];
    for (const id of cameras) {
      const framing = cameraFraming(scene, id, side);
      const blob = await shooter.shoot(framing, { kind: 'lit', type: 'image/png' });
      const bitmap = await createImageBitmap(blob);
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const c2d = canvas.getContext('2d');
      c2d.drawImage(bitmap, 0, 0);
      const w = bitmap.width, h = bitmap.height;
      const d = c2d.getImageData(0, 0, w, h).data;
      const camera = new THREE.PerspectiveCamera(framing.fov, framing.width / framing.height, framing.near, framing.far);
      camera.position.fromArray(framing.position);
      camera.quaternion.fromArray(framing.quaternion);
      camera.updateMatrixWorld();
      const at = (q) => {
        const v = new THREE.Vector3(...positionToView(q)).project(camera);
        const xy = [((v.x + 1) / 2) * w, ((1 - v.y) / 2) * h];
        return v.z < 1 && xy[0] >= 0 && xy[0] < w && xy[1] >= 0 && xy[1] < h ? xy : null;
      };
      const jpeg = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
      const bytes = new Uint8Array(await jpeg.arrayBuffer());
      let binary = '';
      for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      out.push({ camera: id, width: w, height: h, blobs: window.__redBlobs(d, w, h), mark: at(mark), image: at(image), jpeg: btoa(binary) });
    }
    return { mark, out };
  } finally {
    shooter.close();
    setPose(objectID, null);
  }
};
// Red blobs in RGBA pixels: connected, at least 6 pixels each, their centres and sizes.
window.__redBlobs = (d, w, h) => {
  const red = (i) => d[4 * i] >= 90 && d[4 * i] > 2 * d[4 * i + 1] && d[4 * i] > 2 * d[4 * i + 2];
  const seen = new Uint8Array(w * h);
  const blobs = [];
  for (let i = 0; i < w * h; i++) {
    if (seen[i] || !red(i)) continue;
    const stack = [i];
    seen[i] = 1;
    let n = 0, sx = 0, sy = 0;
    while (stack.length) {
      const j = stack.pop();
      n++; sx += j % w; sy += Math.floor(j / w);
      for (const k of [j - 1, j + 1, j - w, j + w]) if (k >= 0 && k < w * h && !seen[k] && Math.abs((k % w) - (j % w)) <= 1 && red(k)) { seen[k] = 1; stack.push(k); }
    }
    if (n >= 6) blobs.push({ x: sx / n, y: sy / n, n });
  }
  return blobs;
};
window.__ready = true;
</script></body></html>`,
)

// SCENE_E2E_GI_BASELINE=<dir>: the reference scenes in real-time GI as they are before the world-space layer,
// on this machine's GPU: each lit export through WebGPU and through the WebGL2 backend (AC-6 keeps the latter
// as it is), the brightness of the regions in gi-regions.json, the viewport's frame times, and the room lit
// from behind: a wall out of the sun, with the sunlit wall off screen and on (pointAcrossViews). SCENE_E2E_GI_SCENES=<a,b> draws these reference scenes instead.
// SCENE_E2E_GI_COMPAT=1 adds a third export, WebGPU taken for a compatibility device (forceCompatibility): S1's
// AC-S1-6 holds that one as it is too. SCENE_E2E_GI_OFF=1 adds two more, a device the e2e calls unsupported
// (traceUnsupported) and the developer switch (traceOff), and sweeps the room's left wall from 30° to 120°: S2's
// AC-S2-5 and AC-S2-1 hold these against the archive taken before S2.
if (process.env.SCENE_E2E_GI_BASELINE) await check('gi-baseline: the reference scenes in real-time GI before the world-space layer, on this machine’s GPU', async () => {
  const dir = process.env.SCENE_E2E_GI_BASELINE
  const only = process.env.SCENE_E2E_GI_SCENES?.split(',')
  /** [file label, the backend the renderer reports, exportReference's options]. */
  const backends = [['webgpu', 'webgpu', {}], ['webgl2', 'webgl2', { forceWebGL: true }]]
  if (process.env.SCENE_E2E_GI_COMPAT) backends.push(['webgpu-compat', 'webgpu', { forceCompatibility: true }])
  if (process.env.SCENE_E2E_GI_OFF) backends.push(['webgpu-unsupported', 'webgpu', { hooks: 'traceUnsupported' }], ['webgpu-off', 'webgpu', { hooks: 'traceOff' }])
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const record = { machine: machineInfo(), chromium: gpu.version(), viewport: '1600 × 1000, 2× pixels', scenes: {} }
    const context = await gpu.newContext()
    const page = await context.newPage()
    await page.goto(`${base}/.scene-gi-qa.html`)
    await page.waitForFunction(() => window.__ready === true)
    for (const name of only ?? giBaselineNames) {
      const entry = (record.scenes[name] = { exports: {} })
      for (const [backend, reported, force] of backends) {
        const out = await exportReference(gpu, name, { ...force, edit: realtimeGI, litOnly: true })
        assert.ok(out.backends.some((b) => b === `scene renderer (offscreen): ${reported}`), `${name}: the export on ${backend}: ${out.backends}`)
        record.renderer ??= out.renderer
        const [img] = out.images
        const file = img.file.replace('-lit.png', `-${backend}-lit.png`)
        await writeFile(`${dir}/${file}`, img.png)
        const regions = {}
        for (const [region, rect] of Object.entries(giRegions[name] ?? {})) regions[region] = await lumaStats(page, await cropPNG(page, img.png, rect))
        entry.exports[backend] = { file, ...pngSize(img.png), export_ms: out.exportMs, all: await lumaStats(page, img.png), regions }
      }
      entry.viewport = await giFrameTimes(gpu, name)
      console.log(`gi-baseline ${name}: ${JSON.stringify(entry.viewport)}`)
    }
    if (!only || only.includes('backlit-room')) {
      // The room's left wall, out of the sun, with the sunlit wall behind the camera off screen (45°) and partly on (100°).
      const views = await pointAcrossViews(page, 'backlit-room', [-2.49, 1.2, 1.4], [45, 100])
      record.lit_wall_in_view = { scene: 'backlit-room', point: [-2.49, 1.2, 1.4], views, ratio: views[1].luma / views[0].luma }
      if (process.env.SCENE_E2E_GI_OFF) {
        const wall = [-2.4, -1.2, 0, 1.2, 2.4].flatMap((z) => [0.9, 1.8].map((y) => [-2.49, y, z]))
        record.left_wall_sweep = await pointsAcrossViews(page, 'backlit-room', wall, [30, 45, 60, 75, 90, 105, 120])
      }
    }
    await context.close()
    await writeFile(`${dir}/gi-baseline.json`, `${JSON.stringify(record, null, 2)}\n`)
  } finally {
    await gpu.close()
  }
})

// SCENE_E2E_WGSL=<dir> (S1 AC-S1-3): the WGSL each material draws with stays as it was when the presets take
// their antialiasing width as an input. Each material of the material board is built alone, its box and the
// ground on a page of their own (the node builder numbers what it meets in order), lit in the workbench and in
// real-time GI; every shader module the page makes is hashed. SCENE_E2E_WGSL_WRITE=1 writes the hashes to
// <dir>/wgsl.json and the shaders to <dir>/wgsl/; without it, this checkout's are compared with them, and the
// shaders not among them go to <dir>/wgsl-now/.
if (process.env.SCENE_E2E_WGSL) await check('wgsl: each material draws with the shaders it did', async () => {
  const dir = process.env.SCENE_E2E_WGSL
  const write = Boolean(process.env.SCENE_E2E_WGSL_WRITE)
  const board = JSON.parse(readFileSync(new URL('fixtures/scene-reference/materials.json', import.meta.url), 'utf8'))
  // The glass is principled again, as the first box is.
  const boxes = board.objects.filter((o) => o.material_slots && o.name !== 'glass')
  const sha = (code) => createHash('sha256').update(code).digest('hex').slice(0, 16)
  const materials = {}
  const shaders = new Map()
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    for (const box of boxes) {
      const preset = box.material_slots.main.preset
      materials[preset] = {}
      for (const engine of ['workbench', 'realtime_gi']) {
        const context = await gpu.newContext()
        await context.addInitScript(() => {
          window.__wgsl = []
          const create = GPUDevice.prototype.createShaderModule
          GPUDevice.prototype.createShaderModule = function (descriptor) {
            window.__wgsl.push(descriptor.code)
            return create.call(this, descriptor)
          }
        })
        const page = await context.newPage()
        await page.goto(`${base}/.scene-gi-qa.html`)
        await page.waitForFunction(() => window.__ready === true)
        const scene = { ...board, render: { ...board.render, engine }, objects: board.objects.filter((o) => !o.material_slots || o === box) }
        await page.evaluate(([s]) => window.__png(s, 'lit', 256, undefined, false), [scene])
        const codes = await page.evaluate(() => window.__wgsl)
        assert.ok(codes.length > 0, `${preset} ${engine}: drawn through WebGPU`)
        for (const code of codes) shaders.set(sha(code), code)
        materials[preset][engine] = [...new Set(codes.map(sha))].sort()
        await context.close()
      }
      console.log(`wgsl ${preset}: ${materials[preset].workbench.length} + ${materials[preset].realtime_gi.length} modules`)
    }
  } finally {
    await gpu.close()
  }
  const record = { machine: machineInfo(), materials }
  if (write) {
    await mkdir(`${dir}/wgsl`, { recursive: true })
    await writeFile(`${dir}/wgsl.json`, `${JSON.stringify(record, null, 2)}\n`)
    for (const [hash, code] of shaders) await writeFile(`${dir}/wgsl/${hash}.wgsl`, code)
    return
  }
  const before = JSON.parse(readFileSync(`${dir}/wgsl.json`, 'utf8'))
  const known = new Set(Object.values(before.materials).flatMap((m) => Object.values(m).flat()))
  await mkdir(`${dir}/wgsl-now`, { recursive: true })
  for (const [hash, code] of shaders) if (!known.has(hash)) await writeFile(`${dir}/wgsl-now/${hash}.wgsl`, code)
  assert.deepEqual(materials, before.materials)
})

// --- C5c1 the surface shadow budget ----------------------------------------------------------------------------

/** Records every WGSL module the page makes, in window.__wgsl. */
const recordWGSL = (context) =>
  context.addInitScript(() => {
    window.__wgsl = []
    const create = GPUDevice.prototype.createShaderModule
    GPUDevice.prototype.createShaderModule = function (descriptor) {
      window.__wgsl.push(descriptor.code)
      return create.call(this, descriptor)
    }
  })

/** The most textures a fragment stage declares, across the modules the page made: WebGPU allows 16. */
const mostFragmentTextures = (codes) => Math.max(0, ...codes.filter((c) => c.includes('@fragment')).map((c) => (c.match(/var\s+\w+\s*:\s*texture_/g) ?? []).length))

/** The mean of a picture's RGB, 0–255. */
const meanOf = (page, png) =>
  page.evaluate(async (src) => {
    const bitmap = await createImageBitmap(await (await fetch(src)).blob())
    const c = new OffscreenCanvas(bitmap.width, bitmap.height)
    const g = c.getContext('2d')
    g.drawImage(bitmap, 0, 0)
    const p = g.getImageData(0, 0, c.width, c.height).data
    let sum = 0
    for (let i = 0; i < p.length; i += 4) sum += p[i] + p[i + 1] + p[i + 2]
    return sum / (p.length / 4) / 3
  }, `data:image/png;base64,${png.toString('base64')}`)

/** Waits till the lights' and materials' compiles are done (render/gpu.ts gpuTestHooks.compiling): a new light shows after its compile. */
const compiled = (page) => waitFor(async () => (await page.evaluate(() => window.__sceneGPU.compiling)) === 0 && (await page.evaluate(() => window.__sceneGPU.compiles)) > 0, 'compiled', 60_000)

const caster = (name, order, light, position) => ({ id: gid(name), kind: 'light', name, order, transform: { position, rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2], scale: [1, 1, 1] }, light: { cast_shadow: true, ...light } })

await check('C5c1: shadow budget, the worst case: sun, a full set of casters, an area light, glass and three maps stay within 16 textures and draw', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const context = await gpu.newContext({ viewport: { width: 1280, height: 820 } })
    await recordWGSL(context)
    const server = new SceneServer()
    stock(server)
    realtimeGI(server.scene)
    seed(server, [
      boxOf('tex', 5, { position: [-1.2, 0, 0] }, { width: 1.5, height: 1.5, depth: 1.5 }, principledSlot({ metalness: 0.5 }, { maps: { base_color: map('ccr_checker'), normal: map('ccr_ridges'), roughness: map('ccr_stripes'), metalness: map('ccr_stripes'), ao: map('ccr_stripes') }, mapping: { kind: 'triplanar', size_m: 0.5, rotation_deg: 0, normal_strength: 1 } })),
      { id: gid('glass'), kind: 'primitive', name: '玻璃', order: 6, transform: { ...identity(), position: [1.2, 0.8, 0] }, primitive: { builtin: 'sphere@1', params: { radius: 0.8 } }, material_slots: { main: principledSlot({ transmission: 1, roughness: 0 }) } },
      // The sun's four and these four fill the eight: three spots and an area light; the directional and the point after them do not fit.
      caster('s1', 7, { type: 'spot', intensity: 80, angle: 0.6 }, [-2, 4, 2]),
      caster('s2', 8, { type: 'spot', intensity: 80, angle: 0.6 }, [0, 4, 2]),
      caster('s3', 9, { type: 'spot', intensity: 80, angle: 0.6 }, [2, 4, 2]),
      caster('area', 10, { type: 'area', intensity: 2000, shape: 'rectangle', width: 1, height: 1 }, [0, 3.5, -1]),
      caster('dir', 11, { type: 'directional', intensity: 2 }, [0, 5, 0]),
      caster('bulb', 12, { type: 'point', intensity: 40 }, [0, 2.5, 2.5]),
    ])
    const { page, errors } = await open(server, { context })
    await shading(page, '最终渲染')
    await compiled(page)
    const { box } = await viewportCenter(page)
    const png = await settledShot(page, box)
    if (process.env.SCENE_E2E_SHOTS) await writeFile(`${process.env.SCENE_E2E_SHOTS}/c5c1-worst.png`, png)
    // The textured box's: eight shadow maps, its three textures, the DFG, the environment and LTC's two. Without the budget, 17 or more.
    const most = mostFragmentTextures(await page.evaluate(() => window.__wgsl))
    assert.equal(most, 15, `a fragment stage declares ${most} textures`)
    const mean = await meanOf(page, png)
    assert.ok(mean > 30, `not black (mean ${mean.toFixed(1)})`)
    for (const [name, over] of [['s3', false], ['area', false], ['dir', true], ['bulb', true]]) {
      await page.getByRole('treeitem', { name: new RegExp(name) }).click()
      const notice = page.getByRole('group', { name: '灯光' }).getByText('阴影超出上限')
      assert.equal(await notice.count(), over ? 1 : 0, `${name}: ${over ? '' : 'not '}over the budget`)
    }
    assert.deepEqual(errors, [], 'no pipeline failed')
    await context.close()
  } finally {
    await gpu.close()
  }
})

await check('C5c1: shadow budget, the fourth directional light casting is left out, not a black screen', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const context = await gpu.newContext({ viewport: { width: 1280, height: 820 } })
    await recordWGSL(context)
    const server = new SceneServer()
    realtimeGI(server.scene)
    seed(server, [
      boxOf('box', 5, { position: [0, 0, 0] }, { width: 1.5, height: 1.5, depth: 1.5 }, principledSlot({})),
      // With the sky's sun, four directional lights casting: the first of these fits, the others do not.
      caster('d1', 6, { type: 'directional', intensity: 1 }, [0, 5, 0]),
      caster('d2', 7, { type: 'directional', intensity: 1 }, [1, 5, 0]),
      caster('d3', 8, { type: 'directional', intensity: 1 }, [-1, 5, 0]),
    ])
    const { page, errors } = await open(server, { context })
    await shading(page, '最终渲染')
    await compiled(page)
    const { box } = await viewportCenter(page)
    const png = await settledShot(page, box)
    const mean = await meanOf(page, png)
    assert.ok(mean > 30, `not black (mean ${mean.toFixed(1)})`)
    assert.ok(mostFragmentTextures(await page.evaluate(() => window.__wgsl)) <= 16)
    for (const [name, over] of [['d1', false], ['d2', true], ['d3', true]]) {
      await page.getByRole('treeitem', { name: new RegExp(name) }).click()
      assert.equal(await page.getByRole('group', { name: '灯光' }).getByText('阴影超出上限').count(), over ? 1 : 0, name)
    }
    assert.deepEqual(errors, [])
    await context.close()
  } finally {
    await gpu.close()
  }
})

// --- scene-offscreen-reflections S1: the world-space layer ----------------------------------------------------

/** Waits for the viewport's layer to be ready (render/trace/base.ts traceStats). */
const traceReady = (page, what, timeout = 120_000) => waitFor(async () => (await page.evaluate(() => window.__sceneGPU.traceStats?.state)) === 'ready', `${what}: the layer ready`, timeout)

/** The viewport's layer against its raster, a primary ray a pixel (render/trace/depthCheck.ts). */
const traceDepth = (page, bias = 0) => page.evaluate((bias) => window.__sceneGPU.traceDepth?.(320, bias), bias)

/** No more than 0.01 % of the pixels apart (S1 tasks 3.4). */
const depthAgrees = (d) => d !== null && d.hits > 1000 && d.mismatched <= d.width * d.height * 1e-4

/** Waits till the check sees the scene as want says and agrees; its last result. */
async function depthAfter(page, what, want, timeout = 30_000) {
  let last = null
  try {
    await waitFor(async () => {
      last = await traceDepth(page)
      return last !== null && want(last) && depthAgrees(last)
    }, what, timeout)
  } catch (e) {
    e.message += ` ${JSON.stringify(last)}`
    throw e
  }
  return last
}

// SCENE_E2E_TRACE=1: a reference scene opened cold and again warm in the
// same browser: the second time every segment comes from the local cache
// (S1 tasks 3.3).
if (process.env.SCENE_E2E_TRACE) await check('trace: 3.3, a scene opened again takes every segment from the local cache', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const context = await gpu.newContext({ viewport: { width: 1280, height: 820 } })
    const server = new SceneServer()
    referenceScene(server, 'mirror-board', realtimeGI)
    const { page, errors } = await open(server, { context })
    await shading(page, '最终渲染')
    await traceReady(page, 'cold')
    const cold = await page.evaluate(() => window.__sceneGPU.traceStats)
    assert.ok(cold.built > 0 && cold.cached === 0, `cold: built ${cold.built}, cached ${cold.cached}`)
    // The workers write the cache after they answer.
    await sleep(2000)
    await page.reload()
    await viewportReady(page)
    await shading(page, '最终渲染')
    await traceReady(page, 'warm')
    const warm = await page.evaluate(() => window.__sceneGPU.traceStats)
    assert.deepEqual([warm.built, warm.cached], [0, cold.built], `warm: built ${warm.built}, cached ${warm.cached}`)
    console.log(`  mirror-board: ${cold.built} segments built cold, ${warm.cached} from the cache warm`)
    assert.deepEqual(errors, [], errors.join('\n'))
    await context.close()
  } finally {
    await gpu.close()
  }
})

// SCENE_E2E_TRACE=1: tier 1 traces the original layer. The budget pressed
// below its size, the proxies take over, the original serving till they are
// in (design A4); pressed far down before the layer is made, neither fits
// and the scene is too large (S1 tasks 3.5, AC-S1-9).
if (process.env.SCENE_E2E_TRACE) await check('trace: 3.5, the budget pressed down takes the layer to the proxies, then too large', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  const stats = (page) => page.evaluate(() => window.__sceneGPU.traceStats)
  const mirrorBoard = async (query) => {
    const context = await gpu.newContext({ viewport: { width: 1280, height: 820 } })
    const server = new SceneServer()
    referenceScene(server, 'mirror-board', realtimeGI)
    return { context, ...(await open(server, { context, query })) }
  }
  try {
    const { context, page, errors } = await mirrorBoard()
    await shading(page, '最终渲染')
    await traceReady(page, 'tier 1')
    const full = await stats(page)
    assert.deepEqual([full.tier, full.layer], ['full', 'original'], 'tier 1 traces the original')
    await page.evaluate((bytes) => { window.__sceneGPU.traceBudget = bytes }, full.original.bytes)
    const seen = new Set()
    await page.evaluate(() => window.__sceneGPU.redrawViewport(1))
    await waitFor(async () => {
      const s = await stats(page)
      seen.add(`${s.state}/${s.tier}/${s.layer}`)
      return s.tier === 'proxy' && s.layer === 'proxy'
    }, 'tier 2', 60_000)
    const proxy = await stats(page)
    assert.ok([...seen].every((s) => s.startsWith('ready/')), `ready all along: ${[...seen]}`)
    assert.equal(proxy.original, null, 'the original let go')
    console.log(`  mirror-board: original ${full.original.bytes} bytes, proxies ${proxy.proxy.bytes}; on the way ${[...seen].join(', ')}`)
    assert.deepEqual(errors, [], errors.join('\n'))
    await context.close()
    const small = await mirrorBoard('?gpu=traceBudget:4096')
    await shading(small.page, '最终渲染')
    let last = null
    await waitFor(async () => (last = await stats(small.page))?.state === 'tooLarge', 'too large', 60_000).catch((e) => {
      e.message += ` ${JSON.stringify(last)} ${small.errors.join('\n')}`
      throw e
    })
    assert.equal(await traceDepth(small.page), null, 'nothing traced')
    assert.deepEqual(small.errors, [], small.errors.join('\n'))
    await small.context.close()
  } finally {
    await gpu.close()
  }
})

/** Waits till the viewport has stopped drawing: its convergence count at the real-time GI's 12 and still there a moment later. */
// Stopped at its own count: the real-time GI's 12, or with the probes drawn theirs (SceneRenderer.settleFrames, S2 design「收敛与重绘」).
async function viewportStill(page, what, timeout = 60_000) {
  const at = () => page.evaluate(() => ({ frames: window.__sceneGPU.viewportFrames, settle: window.__sceneGPU.viewportSettle }))
  await waitFor(async () => {
    const a = await at()
    await sleep(400)
    const b = await at()
    return a.frames === a.settle && b.frames === a.frames && b.settle === a.settle
  }, `${what}: the viewport stopped`, timeout)
}

// SCENE_E2E_TRACE=1: the viewport before the layer is ready draws as before
// it (L1): the shaders it builds while the builds are held back are those it
// builds with the layer off, every one. And, left alone, it takes the layer
// up once it is ready: it draws again, the mirror shows more, then it
// converges and stops as before, with as many draws a frame (S1 tasks 5.2).
if (process.env.SCENE_E2E_TRACE) await check('trace: 5.2, the viewport draws as before till the layer is ready, then takes it up by itself and stops again', async () => {
  const sha = (code) => createHash('sha256').update(code).digest('hex').slice(0, 16)
  const gpu = await chromium.launch({ headless: true, args: metal })
  const viewport = async (query) => {
    const context = await gpu.newContext({ viewport: { width: 1280, height: 820 } })
    await context.addInitScript(() => {
      window.__wgsl = []
      const create = GPUDevice.prototype.createShaderModule
      GPUDevice.prototype.createShaderModule = function (descriptor) {
        window.__wgsl.push(descriptor.code)
        return create.call(this, descriptor)
      }
      window.__longTasks = []
      new PerformanceObserver((list) => window.__longTasks.push(...list.getEntries().map((e) => ({ at: e.startTime, ms: e.duration })))).observe({ type: 'longtask', buffered: true })
    })
    const server = new SceneServer()
    referenceScene(server, 'mirror-board', realtimeGI)
    const opened = await open(server, { context, query })
    await shading(opened.page, '最终渲染')
    await waitFor(async () => (await opened.page.evaluate(() => window.__sceneGPU.compiling)) === 0, 'compiled', 60_000)
    await viewportStill(opened.page, query)
    return { context, ...opened }
  }
  try {
    const shaders = {}
    for (const query of ['?gpu=traceOff', '?gpu=traceDelayMs:120000']) {
      const v = await viewport(query)
      const state = await v.page.evaluate(() => window.__sceneGPU.traceStats.state)
      assert.equal(state, query.includes('Off') ? 'off' : 'preparing', `${query}: the layer ${state}`)
      shaders[query] = new Set((await v.page.evaluate(() => window.__wgsl)).map(sha))
      assert.deepEqual(v.errors, [], v.errors.join('\n'))
      await v.context.close()
    }
    const [off, held] = Object.values(shaders)
    console.log(`  the viewport's shaders: ${off.size} with the layer off, ${held.size} with it preparing, ${[...held].filter((h) => !off.has(h)).length} not among the first`)
    assert.deepEqual([...held].sort(), [...off].sort(), 'the same shaders, every one')
    // Builds held 3 s: the viewport stops first, then takes the layer up on its own. Twice in one browser: the
    // switch's long tasks, the second time with what the browser keeps of the first's shaders (S1-U2).
    for (const run of ['first', 'again']) {
    const v = await viewport('?gpu=traceDelayMs:3000')
    const { box } = await viewportCenter(v.page)
    const clip = { x: box.x + box.width * 0.3, y: box.y + box.height * 0.2, width: box.width * 0.4, height: box.height * 0.5 }
    assert.equal(await v.page.evaluate(() => window.__sceneGPU.traceStats.state), 'preparing', 'still preparing when the viewport stopped')
    const before = await v.page.screenshot({ clip })
    const drawsBefore = await v.page.evaluate(() => window.__sceneGPU.lastFrame.draws)
    const held = await v.page.evaluate(() => performance.now())
    await traceReady(v.page, 'held 3 s', 60_000)
    await waitFor(async () => (await v.page.evaluate(() => window.__sceneGPU.compiling)) === 0, 'compiled', 60_000)
    await viewportStill(v.page, 'after ready')
    const after = await v.page.screenshot({ clip })
    const drawsAfter = await v.page.evaluate(() => window.__sceneGPU.lastFrame.draws)
    const switching = (await v.page.evaluate(() => window.__longTasks)).filter((t) => t.at > held)
    console.log(`  ${run}: long tasks while taking the layer up ${switching.map((t) => Math.round(t.ms)).join(', ') || 'none'} ms`)
    if (process.env.SCENE_E2E_SHOTS) for (const [n, png] of [['before', before], ['after', after]]) await writeFile(`${process.env.SCENE_E2E_SHOTS}/trace-taken-up-${n}.png`, png)
    const changed = await pixelDiff(v.page, before, after)
    console.log(`  taken up by itself: ${(changed * 100).toFixed(1)} % of the middle changed, ${drawsBefore} draws a frame before, ${drawsAfter} after`)
    // The mirror is small from the editor's view: a few per cent of the middle, where nothing else changes.
    assert.ok(changed > 0.005, `the viewport drew the layer once it was ready: ${(changed * 100).toFixed(1)} %`)
    // The probes too, warmed in the background (S2): the SSGI's light goes unused, its reprojection and denoiser
    // (two draws) go and the probes' screen pass (one) comes; with the layer, what the reflections' screen-space hits
    // show is a pass of its own (one, S2 tasks 5.2b; realtimeGI.ts).
    assert.equal(await v.page.evaluate(() => window.__sceneGPU.probeStats?.drawn), true, 'the probes drawn too')
    assert.equal(drawsAfter, drawsBefore, 'as many draws a frame: less the denoiser, the probes and what the hits show more')
    // S2-U2: the reflections' fragment shaders (those tracing the layer) with the probes' three textures, against
    // WebGPU's 16 sampled textures a stage.
    const sampled = (await v.page.evaluate(() => window.__wgsl))
      .filter((code) => code.includes('@fragment') && /_first\(/.test(code))
      .map((code) => (code.match(/var\s+\w+\s*:\s*texture_(?!storage)\w+/g) ?? []).length)
    console.log(`  the reflections' fragment shaders bind ${sampled.join(', ')} sampled textures`)
    assert.ok(sampled.length > 0 && Math.max(...sampled) <= 16, `at most 16 sampled textures: ${sampled.join(', ')}`)
    assert.deepEqual(v.errors, [], v.errors.join('\n'))
    await v.context.close()
    }
  } finally {
    await gpu.close()
  }
})

// A still viewport moves nowhere after the GI's pipelines have changed (gi-jitter
// diagnosis, 2026-11-09): the prepass's shaders outlive the pipeline that built
// them, and each TRAA handed the velocity a projection of its own: the layer's
// pipeline, its shaders' cache keys the GI's alone, read the first pipeline's
// TRAA, no longer updated. With the view's aspect changed after, every still
// surface was on the move (some 90 px a frame here), and TRAA and the
// denoisers kept no history. The probes build their own and hide it.
if (process.env.SCENE_E2E_TRACE) await check('gi-jitter: a still viewport has no motion after the layer comes on and a resize', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const context = await gpu.newContext({ viewport: { width: 1280, height: 820 } })
    const server = new SceneServer()
    referenceScene(server, 'cornell', realtimeGI)
    const { page, errors } = await open(server, { context })
    // The probes kept out of the drawing: the layer's pipeline is the last, drawing with the shaders the GI's alone built.
    await page.evaluate(() => (window.__sceneGPU.probesOff = true))
    await shading(page, '最终渲染')
    await traceReady(page, 'cornell', 60_000)
    await viewportStill(page, 'cornell with the layer')
    await page.setViewportSize({ width: 960, height: 820 })
    await viewportStill(page, 'cornell narrower')
    // Frames drawn with nothing moving, then the last one's motion all over the view.
    await page.evaluate(() => window.__sceneGPU.redrawViewport(4))
    const samples = await page.evaluate(async () => {
      const out = []
      for (let i = 0; i < 10; i++) for (let j = 0; j < 10; j++) out.push(await window.__sceneGPU.velocityAt(0.05 + 0.1 * i, 0.05 + 0.1 * j))
      return out
    })
    const most = Math.max(...samples.map(([x, y]) => Math.hypot(x, y)))
    console.log(`  the most a still pixel moved: ${most.toFixed(3)} px a frame`)
    assert.ok(most < 0.5, `still, the view moves nowhere: ${JSON.stringify(samples)}`)
    assert.deepEqual(errors, [], errors.join('\n'))
    await context.close()
  } finally {
    await gpu.close()
  }
})

// The viewport pulled back past the scene (S2 task 5.2a): its probes take more
// levels, as the camera's distance needs (volume.ts levelsAt), warmed in the
// background while the ones it has keep drawing: no frame without probes.
if (process.env.SCENE_E2E_TRACE) await check('probes: the viewport pulled back past cornell takes more levels, drawing with probes all along', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const context = await gpu.newContext({ viewport: { width: 1280, height: 820 } })
    const server = new SceneServer()
    referenceScene(server, 'cornell', realtimeGI)
    const { page, errors } = await open(server, { context })
    await shading(page, '最终渲染')
    await traceReady(page, 'cornell', 60_000)
    const stats = () => page.evaluate(() => window.__sceneGPU.probeStats)
    await waitFor(async () => (await stats())?.drawn === true, 'the probes taken up', 60_000)
    const first = await stats()
    const { x, y } = await viewportCenter(page)
    await page.mouse.move(x, y)
    const seen = []
    for (let i = 0; i < 80; i++) {
      await page.mouse.wheel(0, 120)
      await sleep(50)
      const s = await stats()
      seen.push(s)
      if (s.serial !== first.serial && s.allocated > first.allocated && s.drawn) break
    }
    const last = seen.at(-1)
    console.log(`  levels allocated ${first.allocated} → ${last.allocated} (volume ${first.serial} → ${last.serial}), drawn ${last.levels}; ${seen.length} wheels`)
    assert.ok(last.allocated > first.allocated && last.serial !== first.serial, `more levels pulled back: ${JSON.stringify(last)}`)
    assert.deepEqual(seen.filter((s) => !s.drawn).length, 0, 'drawn with probes at every look, the old ones till the new are warm')
    assert.deepEqual(errors, [], errors.join('\n'))
    await context.close()
  } finally {
    await gpu.close()
  }
})

// The viewport's probes kept (code review of S2, 2026-10-26): a level coming on
// within those allocated, the camera pulled back inside the scene's diagonal,
// fades in by its maturity, the probes drawn all along and the volume the
// same (volume.ts warm, once warm for good); the clay view and back keeps
// the volume, drawn again at once (sceneRenderer.ts: another display mode
// lets the probes go no more).
if (process.env.SCENE_E2E_TRACE) await check('probes: a level coming on, and the clay view and back, keep the viewport’s probes drawn', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const context = await gpu.newContext({ viewport: { width: 1280, height: 820 } })
    const server = new SceneServer()
    // A box 8 m off the room stretches the scene's diagonal past what three levels cover (11.6 m to 10.5 m): four
    // allocated, three on from inside the room near a corner.
    referenceScene(server, 'thin-wall', (scene) => {
      realtimeGI(scene)
      scene.objects.push(boxObject('sobj_farbox00000000000000', 'farbox', 8, 50))
    })
    await context.addInitScript(([key, view]) => localStorage.setItem(key, JSON.stringify(view)), [`creative-scene-view:qa-account:${DOC}`, { camera: { position: [1.6, -1.6, 1.4], target: [0, 0, 1.2], ortho: false, zoom: 1 }, selection: { selected: [], active: null }, tool: 'box', toolbar: true, sidebar: true, history: false, display: 'rendered' }])
    const { page, errors } = await open(server, { context })
    await shading(page, '最终渲染')
    await traceReady(page, 'thin-wall', 60_000)
    const stats = () => page.evaluate(() => window.__sceneGPU.probeStats)
    await waitFor(async () => (await stats())?.drawn === true, 'the probes taken up', 60_000)
    const first = await stats()
    console.log(`  inside: ${first.levels} of ${first.allocated} levels on`)
    assert.ok(first.levels < first.allocated, `fewer levels on than allocated, to come on: ${JSON.stringify(first)}`)
    const { x, y } = await viewportCenter(page)
    await page.mouse.move(x, y)
    const seen = []
    for (let i = 0; i < 60; i++) {
      await page.mouse.wheel(0, 120)
      await sleep(60)
      const s = await stats()
      seen.push(s)
      if (s.levels > first.levels) break
    }
    for (let i = 0; i < 20; i++) {
      await page.evaluate(() => window.__sceneGPU.redrawViewport(1))
      seen.push(await stats())
    }
    const last = seen.at(-1)
    console.log(`  pulled back: ${first.levels} → ${last.levels} levels on, volume ${first.serial} → ${last.serial}; ${seen.filter((s) => !s.drawn).length} looks without the probes`)
    assert.ok(last.levels > first.levels, `a level came on: ${JSON.stringify(last)}`)
    assert.equal(last.serial, first.serial, 'the same volume')
    assert.equal(seen.filter((s) => !s.drawn).length, 0, 'drawn with the probes at every look')
    // The clay view and back.
    await shading(page, '白模')
    await sleep(500)
    await shading(page, '最终渲染')
    await waitFor(async () => (await stats())?.drawn === true, 'drawn again', 10_000)
    const back = await stats()
    assert.equal(back.serial, first.serial, `the clay view and back keep the volume: ${JSON.stringify(back)}`)
    assert.ok(back.updates.slice(0, back.levels).every((u, l) => u >= last.updates[l]), `no level cleared: ${JSON.stringify(back.updates)} after ${JSON.stringify(last.updates)}`)
    assert.deepEqual(errors, [], errors.join('\n'))
    await context.close()
  } finally {
    await gpu.close()
  }
})

// SCENE_E2E_TRACE=1 (or a directory for the pictures): mirror-board's lit
// export in real-time GI, the layer off and on: the mirror cabinet shows the
// red, green and yellow blocks behind the camera only with it (AC-S1-1, the
// side by side for the owner against evidence/before). Then the camera
// pitched down step by step till the metal ball leaves the top of the
// picture: the floor's reflection of it, 11 × 11 pixels where the ball's
// centre mirrored in the floor lands, changes by no more than 2 %.
if (process.env.SCENE_E2E_TRACE) await check('trace: AC-S1-1, the mirror shows what is behind the camera; the floor keeps the ball’s reflection as it leaves the picture', async () => {
  const dir = process.env.SCENE_E2E_TRACE === '1' ? null : process.env.SCENE_E2E_TRACE
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const { page, errors } = await shooterPage(gpu)
    const server = new SceneServer()
    referenceScene(server, 'mirror-board', realtimeGI)
    const scene = server.scene
    const mirror = giRegions['mirror-board'].mirror
    // The mirror region of a picture: its pixels, and how many lean red. The scene's light is blue: everything
    // else has less red than green, the red block behind the camera (dark in its shade) more.
    const region = (pic) => {
      const rgba = Buffer.from(pic.rgba, 'base64')
      const [x0, y0, x1, y1] = [mirror[0] * pic.width, mirror[1] * pic.height, mirror[2] * pic.width, mirror[3] * pic.height].map(Math.round)
      const px = []
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) px.push((y * pic.width + x) * 4)
      return { rgba, px, red: px.filter((i) => rgba[i] > rgba[i + 1] + 3).length }
    }
    const pics = {}
    for (const off of [true, false]) {
      await page.evaluate((off) => { window.__sceneGPU.traceOff = off }, off)
      pics[off ? 'off' : 'on'] = region(await page.evaluate(([s]) => window.__picture(s, 'lit', 1024), [scene]))
      if (dir) {
        const shot = await page.evaluate(([s, box]) => window.__regions(s, 'lit', 2048, [box]), [scene, mirror])
        await writeFile(`${dir}/mirror-board-shot-webgpu-lit${off ? '-off' : ''}.jpg`, Buffer.from(shot.jpeg, 'base64'))
      }
    }
    const { off, on } = pics
    const changed = on.px.filter((i) => Math.max(...[0, 1, 2].map((c) => Math.abs(on.rgba[i + c] - off.rgba[i + c]))) > 16).length / on.px.length
    console.log(`  mirror-board: the layer changes ${(changed * 100).toFixed(1)} % of the mirror by more than 16 levels; red-leaning pixels off ${off.red}, on ${on.red}`)
    assert.ok(changed > 0.05, `the mirror shows more with the layer: ${(changed * 100).toFixed(1)} %`)
    assert.ok(on.red > 1000 && off.red < on.red / 20, `the red block behind the camera in the mirror: off ${off.red}, on ${on.red}`)
    // The pitch sequence: the camera's rotation about x (6° down as the scene has it), from where the reflection is in the picture.
    const ball = scene.objects.find((o) => o.name === 'ball')
    const centre = [ball.transform.position[0], ball.transform.position[1] + ball.primitive.params.radius, ball.transform.position[2]]
    const floorTop = 0.02
    const mirrored = [centre[0], 2 * floorTop - centre[1], centre[2]]
    // The ball has left the picture once the lowest point of it is above the top edge.
    const bottom = [centre[0], floorTop, centre[2]]
    const camera = scene.objects.find((o) => o.kind === 'camera')
    /** The picture pitched down deg: the reflection's brightness, 11 × 11 pixels where the mirrored centre lands. */
    const pitched = async (deg, off) => {
      const half = (-deg * Math.PI) / 360
      camera.transform.rotation = [Math.sin(half), 0, 0, Math.cos(half)]
      await page.evaluate((off) => { window.__sceneGPU.traceOff = off }, off)
      const pic = await page.evaluate(([s, points]) => window.__picture(s, 'lit', 1024, points), [scene, [mirrored, bottom]])
      const rgba = Buffer.from(pic.rgba, 'base64')
      const [[mx, my], [, by]] = pic.at
      let sum = 0
      for (let y = Math.round(my) - 5; y <= Math.round(my) + 5; y++)
        for (let x = Math.round(mx) - 5; x <= Math.round(mx) + 5; x++) {
          const i = (y * pic.width + x) * 4
          sum += (0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2]) / 255
        }
      if (dir) await writeFile(`${dir}/mirror-board-pitch-${deg}${off ? '-off' : ''}.png`, await encodePicture(page, pic))
      return { deg, luma: sum / 121, ballInPicture: by > 0, at: [Math.round(mx), Math.round(my)] }
    }
    const rows = []
    for (const deg of [12, 18, 24, 30, 36, 42]) rows.push(await pitched(deg, false))
    // The control: three's SSR alone, which loses the ball's reflection with the ball.
    const alone = [await pitched(12, true), await pitched(42, true)]
    camera.transform.rotation = [Math.sin((-6 * Math.PI) / 360), 0, 0, Math.cos((-6 * Math.PI) / 360)]
    const change = (r, from) => r.luma / from.luma - 1
    for (const r of rows) console.log(`    pitched ${r.deg}°: ${r.luma.toFixed(4)} (${(change(r, rows[0]) * 100).toFixed(1)} %) at ${r.at}, the ball ${r.ballInPicture ? 'in' : 'out of'} the picture`)
    console.log(`    the SSR alone: ${alone[0].luma.toFixed(4)} at 12°, ${alone[1].luma.toFixed(4)} at 42° (${(change(alone[1], alone[0]) * 100).toFixed(1)} %)`)
    assert.ok(rows.at(-1).ballInPicture === false && rows[0].ballInPicture, 'the ball leaves the picture on the way')
    for (const r of rows) assert.ok(Math.abs(change(r, rows[0])) <= 0.02, `pitched ${r.deg}°: the reflection ${(change(r, rows[0]) * 100).toFixed(1)} % off`)
    assert.ok(Math.abs(change(alone[1], alone[0])) > 0.02, 'the measure sees the SSR alone lose it')
    await page.evaluate(() => { window.__sceneGPU.traceOff = false })
    assert.deepEqual(errors, [], errors.join('\n'))
    await page.close()
  } finally {
    await gpu.close()
  }
})

// SCENE_E2E_TRACE=1 (or a directory for the pictures): a red ball close to
// mirror-board's mirror, a box scaled thin (the owner's report, 2026-10-25),
// seen from three places. The ball's reflection is its back, which the screen
// does not show: with the layer it is red all over, where the screen-space
// march once went behind the ball and took the floor beyond it, or the ball's
// front, for it (SSRTraceNode's march, S1 tasks 8.5). Without the layer the
// reflection is cut, as it always was.
if (process.env.SCENE_E2E_TRACE) await check('trace: a ball close to the mirror reflected whole', async () => {
  const dir = process.env.SCENE_E2E_TRACE === '1' ? null : process.env.SCENE_E2E_TRACE
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const { page, errors } = await shooterPage(gpu)
    const radius = 0.4
    const front = -2 + 0.025
    // [the gap to the mirror, the camera's place, its pitch down, whether the screen alone cuts the image there]: 0.05 m
    // from the mirror the screen puts the ball's front for its back, red too.
    for (const [gap, cam, pitch, cut] of [[0.3, [-0.5, 1.5, 0.5], 12, true], [0.2, [-0.6, 2.2, 0.8], 34, true], [0.05, [-0.4, 1.8, 0.4], 28, false]]) {
      const centre = [0.2, 0.02 + radius, front + gap + radius]
      const scene = shooterScene('mirror-board', (s) => {
        realtimeGI(s)
        const mirror = s.objects.find((o) => o.name === 'mirror')
        mirror.primitive.params = { width: 1, height: 1, depth: 1 }
        mirror.transform.scale = [1.2, 1.6, 0.05]
        const ball = s.objects.find((o) => o.name === 'ball')
        ball.primitive.params.radius = radius
        ball.transform.position = [centre[0], 0.02, centre[2]]
        ball.material_slots.main = { preset: 'paint@1', params: { color: '#b0201c' } }
        const camera = s.objects.find((o) => o.kind === 'camera')
        camera.transform.position = cam
        const half = (-pitch * Math.PI) / 360
        camera.transform.rotation = [Math.sin(half), 0, 0, Math.cos(half)]
      })
      // The ball and its mirror image, each a centre and a point on its rim, where they land.
      const image = [centre[0], centre[1], 2 * front - centre[2]]
      const points = [centre, [centre[0] + radius, centre[1], centre[2]], image, [image[0] + radius, image[1], image[2]]]
      const shares = {}
      for (const off of [true, false]) {
        await page.evaluate((off) => { window.__sceneGPU.traceOff = off }, off)
        const pic = await page.evaluate(([s, p]) => window.__picture(s, 'lit', 1024, p), [scene, points])
        if (dir) await writeFile(`${dir}/ball-near-mirror-${gap}${off ? '-off' : ''}.png`, await encodePicture(page, pic))
        // The image's disc, 80 % of it, less the ball's own disc a little larger: the share of it red.
        const [[bx, by], [brx], [ix, iy], [irx]] = pic.at
        const [ballR, imageR] = [Math.abs(brx - bx) * 1.1, Math.abs(irx - ix) * 0.8]
        const rgba = Buffer.from(pic.rgba, 'base64')
        let [all, red] = [0, 0]
        for (let y = Math.floor(iy - imageR); y <= iy + imageR; y++)
          for (let x = Math.floor(ix - imageR); x <= ix + imageR; x++) {
            if (Math.hypot(x - ix, y - iy) > imageR || Math.hypot(x - bx, y - by) < ballR) continue
            const i = (y * pic.width + x) * 4
            all++
            if (rgba[i] > rgba[i + 1] + 15 && rgba[i] > rgba[i + 2] + 15) red++
            else rgba.set([255, 0, 255], i)
          }
        shares[off ? 'off' : 'on'] = red / all
        // The judged pixels not red, magenta.
        if (dir) await writeFile(`${dir}/ball-near-mirror-${gap}${off ? '-off' : ''}-judged.png`, await encodePicture(page, { ...pic, rgba: rgba.toString('base64') }))
        assert.ok(all > 2000, `${gap} m: ${all} pixels of the image to judge`)
      }
      console.log(`  ${gap} m from the mirror: the image red over ${(shares.on * 100).toFixed(1)} % with the layer, ${(shares.off * 100).toFixed(1)} % without`)
      assert.ok(shares.on >= 0.98, `${gap} m: the image red over ${(shares.on * 100).toFixed(1)} %`)
      if (cut) assert.ok(shares.off < 0.9, `${gap} m: the measure sees the screen alone cut it (${(shares.off * 100).toFixed(1)} %)`)
    }
    await page.evaluate(() => { window.__sceneGPU.traceOff = false })
    assert.deepEqual(errors, [], errors.join('\n'))
    await page.close()
  } finally {
    await gpu.close()
  }
})

// SCENE_E2E_TRACE_GRAZING=<dir>: a glossy tiled floor seen from just above it, with the layer and without, for the
// eye (S1 design A13): the normal buffer has the tiles' bump, and at a grazing view a bumped normal can send the
// reflection below the floor's own face, where the retrace would find the floor itself.
if (process.env.SCENE_E2E_TRACE_GRAZING) await check('trace diag: a glossy tiled floor at a grazing view, with the layer and without', async () => {
  const dir = process.env.SCENE_E2E_TRACE_GRAZING
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const { page, errors } = await shooterPage(gpu)
    for (const [name, preset, height, pitch] of [['tile', 'tile@1', 0.25, 2], ['tile-low', 'tile@1', 0.08, 0.5], ['plank', 'wood_plank@1', 0.15, 1.5]]) {
      const scene = shooterScene('mirror-board', (s) => {
        realtimeGI(s)
        const floor = s.objects.find((o) => o.name === 'floor')
        floor.material_slots.main = { preset, params: { roughness: 0.08 } }
        const camera = s.objects.find((o) => o.kind === 'camera')
        camera.transform.position = [0.3, height, 3.4]
        const half = (-pitch * Math.PI) / 360
        camera.transform.rotation = [Math.sin(half), 0, 0, Math.cos(half)]
      })
      for (const off of [true, false]) {
        await page.evaluate((off) => { window.__sceneGPU.traceOff = off }, off)
        const pic = await page.evaluate((s) => window.__picture(s, 'lit', 1024, []), scene)
        await writeFile(`${dir}/grazing-${name}${off ? '-off' : ''}.png`, await encodePicture(page, pic))
      }
    }
    await page.evaluate(() => { window.__sceneGPU.traceOff = false })
    assert.deepEqual(errors, [], errors.join('\n'))
    await page.close()
  } finally {
    await gpu.close()
  }
})

// scene-light-radius AC-S1-6 (Epic AC-7), SCENE_E2E_TRACE=1: the materials scene under its sun (0.545°) and with a
// point light and a spot of radius 0.3 m besides, a primary ray a pixel shaded at its hit against the raster mesh by
// mesh, as GI-S1 AC-S1-2 holds them: the light without shadows within a level, shadow or not the same on 99 % of the
// pixels the raster has wholly lit or wholly in shadow (the rays to random points of the lights).
if (process.env.SCENE_E2E_TRACE) await check('light size: AC-S1-6, hits lit by sized lights as the raster lights them', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const context = await gpu.newContext({ viewport: { width: 1280, height: 820 } })
    const server = new SceneServer()
    const down = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2]
    referenceScene(server, 'materials', (scene) => {
      realtimeGI(scene)
      scene.objects.push(
        { id: gid('sizedpoint'), kind: 'light', name: '点光', parent_id: null, order: 91, transform: { ...identity(), position: [-1.6, 2.2, 0] }, visible: true, locked: false, light: { type: 'point', color: '#ffd2a0', intensity: 60, cast_shadow: true, distance: 0, decay: 2, radius_m: 0.3 } },
        { id: gid('sizedspot'), kind: 'light', name: '聚光', parent_id: null, order: 92, transform: { position: [1.6, 3, 0], rotation: down, scale: [1, 1, 1] }, visible: true, locked: false, light: { type: 'spot', color: '#e0ecff', intensity: 120, cast_shadow: true, distance: 0, decay: 2, angle: 0.8, penumbra: 0.3, radius_m: 0.3 } },
      )
    })
    const { page, errors } = await open(server, { context })
    await shading(page, '最终渲染')
    await traceReady(page, 'materials')
    const report = await page.evaluate(() => window.__sceneGPU.traceHits(640))
    console.log(`  AC-S1-6 materials with sized lights: exposure ${report.exposure.toFixed(3)}, shadow ${report.shadow.agree} of ${report.shadow.compared}`)
    for (const m of report.meshes) console.log(`    ${m.material.padEnd(16)} ${String(m.pixels).padStart(6)} px  lit ${m.lit.toFixed(2)}`)
    const judged = report.meshes.filter((m) => m.pixels >= 50)
    assert.ok(judged.length >= 10, `${judged.length} meshes large enough to judge`)
    for (const m of judged) assert.ok(m.lit <= 1, `${m.material} lit ${m.lit.toFixed(2)} levels apart`)
    assert.ok(report.shadow.compared > 1000 && report.shadow.agree >= 0.99 * report.shadow.compared, `shadows agree on ${report.shadow.agree} of ${report.shadow.compared}`)
    assert.deepEqual(errors, [], errors.join('\n'))
    await context.close()
  } finally {
    await gpu.close()
  }
})

// scene-area-light AC-S2-3 (Epic AC-7): as AC-S1-6, with area lights in place of the sized ones, a rectangle and an
// ellipse that cast: hits shaded with the raster's LTC, their shadow rays toward a uniform point of the face.
if (process.env.SCENE_E2E_TRACE) await check('area light: AC-S2-3, hits lit by area lights as the raster lights them', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const context = await gpu.newContext({ viewport: { width: 1280, height: 820 } })
    const server = new SceneServer()
    const down = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2]
    referenceScene(server, 'materials', (scene) => {
      realtimeGI(scene)
      scene.objects.push(
        { id: gid('arearect'), kind: 'light', name: '面光源', parent_id: null, order: 91, transform: { position: [-1.6, 2.2, 0], rotation: down, scale: [1, 1, 1] }, visible: true, locked: false, light: { type: 'area', color: '#ffd2a0', intensity: 120, cast_shadow: true, shape: 'rectangle', width: 1, height: 0.5 } },
        { id: gid('areadisc'), kind: 'light', name: '圆形面光源', parent_id: null, order: 92, transform: { position: [1.6, 3, 0], rotation: down, scale: [1, 1, 1] }, visible: true, locked: false, light: { type: 'area', color: '#e0ecff', intensity: 240, cast_shadow: true, shape: 'ellipse', width: 0.8, height: 0.8 } },
      )
    })
    const { page, errors } = await open(server, { context })
    await shading(page, '最终渲染')
    await traceReady(page, 'materials')
    const report = await page.evaluate(() => window.__sceneGPU.traceHits(640))
    console.log(`  AC-S2-3 materials with area lights: exposure ${report.exposure.toFixed(3)}, shadow ${report.shadow.agree} of ${report.shadow.compared}`)
    for (const m of report.meshes) console.log(`    ${m.material.padEnd(16)} ${String(m.pixels).padStart(6)} px  lit ${m.lit.toFixed(2)}`)
    const judged = report.meshes.filter((m) => m.pixels >= 50)
    assert.ok(judged.length >= 10, `${judged.length} meshes large enough to judge`)
    for (const m of judged) assert.ok(m.lit <= 1, `${m.material} lit ${m.lit.toFixed(2)} levels apart`)
    assert.ok(report.shadow.compared > 1000 && report.shadow.agree >= 0.99 * report.shadow.compared, `shadows agree on ${report.shadow.agree} of ${report.shadow.compared}`)
    assert.deepEqual(errors, [], errors.join('\n'))
    await context.close()
  } finally {
    await gpu.close()
  }
})

/** SCENE_E2E_TRACE_DUMP: the hit check's pictures (set window.__traceCheckImages = null before it runs) as 8-bit PNGs in dir: colours times the report's exposure in sRGB, distances and ids as they are over their range. */
async function dumpTraceCheck(page, report, dir, prefix) {
  const pngs = await page.evaluate((exposure) => {
    const { size, raster, hits } = window.__traceCheckImages
    const out = {}
    const encode = (x) => 255 * (x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055)
    for (const [side, set] of [['raster', raster], ['hit', hits]])
      for (const [name, a] of Object.entries(set)) {
        const c = document.createElement('canvas')
        c.width = size.width
        c.height = size.height
        const g = c.getContext('2d')
        const img = g.createImageData(size.width, size.height)
        const scale = name === 'distance' || name === 'id' ? 1 / 20 : name === 'albedo' || name === 'outputs' ? 1 : exposure
        for (let i = 0; i < size.width * size.height; i++)
          for (let k = 0; k < 3; k++) img.data[i * 4 + k] = Math.max(0, Math.min(255, encode(Math.max(0, a[i * 4 + k] * scale))))
        for (let i = 0; i < size.width * size.height; i++) img.data[i * 4 + 3] = 255
        g.putImageData(img, 0, 0)
        out[`${side}-${name}`] = c.toDataURL('image/png')
      }
    return out
  }, report.exposure)
  await mkdir(dir, { recursive: true })
  for (const [name, url] of Object.entries(pngs)) await writeFile(`${dir}/${prefix}${name}.png`, Buffer.from(url.split(',')[1], 'base64'))
}

// SCENE_E2E_TRACE=1: the materials scene, a primary ray a pixel shaded at
// its hit (render/trace/hit.ts) against the raster mesh by mesh, inside each
// (render/trace/checks.ts hitCheck): the material's outputs and the light
// without shadows within a level on average, shadow or not the same on 99 %
// of the pixels the raster has wholly lit or wholly in shadow (AC-S1-2).
// Again with the environment turned: S1-U1, a hit samples it as the raster.
if (process.env.SCENE_E2E_TRACE) await check('trace: AC-S1-2, hits shaded as the raster shades them, mesh by mesh', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const context = await gpu.newContext({ viewport: { width: 1280, height: 820 } })
    const server = new SceneServer()
    referenceScene(server, 'materials', realtimeGI)
    const { page, errors } = await open(server, { context })
    await shading(page, '最终渲染')
    await traceReady(page, 'materials')
    for (const turn of [undefined, [0.5, 1.0, 0.3]]) {
      const dump = process.env.SCENE_E2E_TRACE_DUMP
      if (dump) await page.evaluate(() => { window.__traceCheckImages = null })
      const report = await page.evaluate((turn) => window.__sceneGPU.traceHits(640, turn), turn)
      const what = turn ? 'turned' : 'as it is'
      if (dump) await dumpTraceCheck(page, report, dump, turn ? 'turned-' : '')
      console.log(`  materials ${what}: exposure ${report.exposure.toFixed(3)}, shadow ${report.shadow.agree} of ${report.shadow.compared}`)
      for (const m of report.meshes) {
        const sh = report.shadow.rows[m.row]
        console.log(`    ${m.material.padEnd(16)} ${String(m.pixels).padStart(6)} px  albedo ${m.albedo.toFixed(2)}  outputs ${m.outputs.toFixed(2)}  lit ${m.lit.toFixed(2)}  shadow ${sh ? `${sh.agree}/${sh.compared} (raster lit ${sh.rasterLit}, rays lit ${sh.hitLit})` : '-'}`)
      }
      const judged = report.meshes.filter((m) => m.pixels >= 50)
      assert.ok(judged.length >= 10, `${what}: ${judged.length} meshes large enough to judge`)
      for (const m of judged) {
        assert.ok(m.albedo <= 1 && m.outputs <= 1, `${what}: ${m.material}'s outputs ${m.albedo.toFixed(2)} / ${m.outputs.toFixed(2)} levels apart`)
        assert.ok(m.lit <= 1, `${what}: ${m.material} lit ${m.lit.toFixed(2)} levels apart`)
      }
      assert.ok(report.shadow.compared > 1000 && report.shadow.agree >= 0.99 * report.shadow.compared, `${what}: shadows agree on ${report.shadow.agree} of ${report.shadow.compared}`)
      assert.ok(report.surfaces.mismatched <= report.width * report.height * 1e-4, `${what}: ${report.surfaces.mismatched} pixels see another surface`)
    }
    assert.deepEqual(errors, [], errors.join('\n'))
    await context.close()
    // D8: inside a box (one-sided, as a closed builtin is), the raster culls its walls and sees the scene and the
    // sky beyond; a ray goes past a wall's back face to the same.
    const inside = await gpu.newContext({ viewport: { width: 1280, height: 820 } })
    const boxed = new SceneServer()
    referenceScene(boxed, 'materials', (scene) => {
      realtimeGI(scene)
      scene.objects.push({ ...boxObject(objectID('enclosure'), '罩子', 0, 90), transform: { ...identity(), position: [0, -30, 0] }, primitive: { builtin: 'box@1', params: { width: 120, height: 80, depth: 120 } }, material_slots: { main: { preset: 'paint@1', params: {} } } })
    })
    const b = await open(boxed, { context: inside })
    await shading(b.page, '最终渲染')
    await traceReady(b.page, 'inside a box')
    const report = await b.page.evaluate(() => window.__sceneGPU.traceHits(640))
    console.log(`  materials inside a box: ${report.surfaces.drawn} of ${report.width * report.height} pixels drawn, ${report.surfaces.mismatched} see another surface`)
    assert.ok(report.surfaces.drawn < report.width * report.height * 0.95, 'the sky seen past the walls')
    assert.ok(report.surfaces.mismatched <= report.width * report.height * 1e-4, `inside a box: ${report.surfaces.mismatched} pixels see another surface`)
    assert.deepEqual(b.errors, [], b.errors.join('\n'))
    await inside.close()
  } finally {
    await gpu.close()
  }
})

// --- C5c1: the world-space layer's textures ----------------------------------------------------------------------

/** The materials scene with eight of its boxes textured, each another way (C5c1 tasks 4.3), lit by the real-time GI. */
function texturedMaterials(server, edit) {
  stock(server)
  const box = (size_m, more = {}) => ({ kind: 'triplanar', size_m, rotation_deg: 0, normal_strength: 1, ...more })
  const slots = {
    ma: principledSlot({}, { maps: { base_color: map('ccr_checker') }, mapping: box(0.3) }),
    mb: principledSlot({}, { maps: { base_color: map('ccr_checker') }, mapping: { kind: 'uv', repeat: [2, 2], rotation_deg: 0, normal_strength: 1 } }),
    mc: principledSlot({ roughness: 0.4 }, { maps: { normal: map('ccr_ridges') }, mapping: box(0.4) }),
    md: principledSlot({ roughness: 0.4 }, { maps: { normal: map('ccr_ridges') }, mapping: { kind: 'uv', repeat: [1, 1], rotation_deg: 30, normal_strength: 1 } }),
    me: principledSlot({ metalness: 1, roughness: 1 }, { maps: { roughness: map('ccr_stripes'), metalness: map('ccr_stripes') }, mapping: box(0.4) }),
    mf: principledSlot({}, { maps: { ao: map('ccr_stripes'), base_color: map('ccr_checker') }, mapping: box(0.6, { rotation_deg: 30 }) }),
    mg: principledSlot({ color: '#e0c060' }, { maps: { base_color: map('ccr_holes') }, mapping: box(1.2), alpha_mode: 'clip' }),
    mh: principledSlot({}, { maps: { base_color: map('ccr_veil') }, mapping: box(0.5), alpha_mode: 'clip', alpha_cutoff: 0.3 }),
  }
  referenceScene(server, 'materials', (scene) => {
    realtimeGI(scene)
    for (const o of scene.objects) if (slots[o.name]) o.material_slots = { main: slots[o.name] }
    edit?.(scene)
  })
}

/** The viewport's layer ready with every texture written into its arrays. */
const mapsReady = (page, what) => waitFor(async () => (await page.evaluate(() => window.__sceneGPU.traceStats?.maps?.pending)) === 0, `${what}: the textures written`, 60_000)

if (process.env.SCENE_E2E_TRACE) await check('C5c1: hits sample the slots’ textures as the raster does, mesh by mesh: triplanar and UV, normal, ORM, clip', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const context = await gpu.newContext({ viewport: { width: 1280, height: 820 } })
    const server = new SceneServer()
    texturedMaterials(server)
    const { page, errors } = await open(server, { context })
    await shading(page, '最终渲染')
    await traceReady(page, 'textured')
    await mapsReady(page, 'textured')
    const dump = process.env.SCENE_E2E_TRACE_DUMP
    if (dump) await page.evaluate(() => { window.__traceCheckImages = null })
    const report = await page.evaluate(() => window.__sceneGPU.traceHits(640))
    if (dump) await dumpTraceCheck(page, report, dump, 'textured-')
    console.log(`  textured: exposure ${report.exposure.toFixed(3)}, shadow ${report.shadow.agree} of ${report.shadow.compared}, ${report.surfaces.mismatched} pixels see another surface`)
    for (const m of report.meshes) console.log(`    ${String(m.row).padStart(3)} ${m.material.padEnd(16)} ${String(m.pixels).padStart(6)} px  albedo ${m.albedo.toFixed(2)}  outputs ${m.outputs.toFixed(2)}  lit ${m.lit.toFixed(2)}`)
    const judged = report.meshes.filter((m) => m.pixels >= 50)
    assert.equal(judged.filter((m) => m.material === 'principled+maps').length, 8, 'the eight textured boxes judged')
    for (const m of judged) {
      // A textured box: its 64-pixel test image is magnified onto a 512 layer and filtered down again, a little softer
      // than the raster's mips of the image itself, at a texel or two a pixel. Its textures missed at the hits are tens of levels.
      const [outputs, lit] = m.material === 'principled+maps' ? [4, 1.5] : [1, 1]
      assert.ok(m.albedo <= outputs && m.outputs <= outputs, `row ${m.row} ${m.material}'s outputs ${m.albedo.toFixed(2)} / ${m.outputs.toFixed(2)} levels apart`)
      assert.ok(m.lit <= lit, `row ${m.row} ${m.material} lit ${m.lit.toFixed(2)} levels apart`)
    }
    assert.ok(report.shadow.compared > 1000 && report.shadow.agree >= 0.99 * report.shadow.compared, `shadows agree on ${report.shadow.agree} of ${report.shadow.compared}`)
    assert.ok(report.surfaces.mismatched <= report.width * report.height * 1e-3, `${report.surfaces.mismatched} pixels see another surface`)
    assert.deepEqual(errors, [], errors.join('\n'))
    await context.close()
  } finally {
    await gpu.close()
  }
})

// SCENE_E2E_TRACE=1 (SCENE_E2E_SHOTS=<dir> keeps the pictures for the
// owner): lit exports through the world-space layer with textures, as the
// assistant asks for them. mirror-board with a mirror floor before a textured
// wall and the blocks behind the camera textured, seen in the mirror alone;
// cornell's walls textured in colour, lit by the probes. Each exported twice:
// the layer's buffers, the material rows' texture layers among them, the
// same byte for byte (layers given out in the keys' order), the pictures
// apart by no more than the probes' own noise between two exports, which
// cornell untextured has on develop as well (AC-S1-4 fails there, on
// c4407a6a: a known defect, owner 2026-11-03). The blocks plain change the mirror: the
// export's hits sampled their arrays.
if (process.env.SCENE_E2E_TRACE) await check('C5c1: lit exports through the layer with textures, laid out alike twice; the mirror shows the textures behind the camera', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  const shots = process.env.SCENE_E2E_SHOTS
  try {
    const box = (size_m) => ({ kind: 'triplanar', size_m, rotation_deg: 0, normal_strength: 1 })
    const uv = (repeat) => ({ kind: 'uv', repeat: [repeat, repeat], rotation_deg: 0, normal_strength: 1 })
    const scenes = {
      mirror: { name: 'mirror-board', slots: {
        floor: principledSlot({ color: '#e0e0e0', metalness: 1, roughness: 0.03 }),
        texwall: principledSlot({ roughness: 0.6 }, { maps: { base_color: map('ccr_checker'), normal: map('ccr_ridges') }, mapping: box(0.5) }),
        redblock: principledSlot({ roughness: 0.5 }, { maps: { base_color: map('ccr_checker') }, mapping: uv(2) }),
        greenblock: principledSlot({ color: '#40b040', metalness: 1, roughness: 1 }, { maps: { roughness: map('ccr_stripes'), metalness: map('ccr_stripes') }, mapping: box(0.3) }),
        yellowblock: principledSlot({ color: '#e0c040' }, { maps: { normal: map('ccr_ridges'), ao: map('ccr_stripes') }, mapping: box(0.3) }),
        column: principledSlot({}, { maps: { base_color: map('ccr_checker') }, mapping: box(0.4) }),
      } },
      room: { name: 'cornell', slots: {
        left: principledSlot({ roughness: 0.8 }, { maps: { base_color: map('ccr_checker') }, mapping: box(0.6) }),
        right: principledSlot({ color: '#40c040', roughness: 0.7 }, { maps: { normal: map('ccr_ridges') }, mapping: box(0.5) }),
        back: principledSlot({ roughness: 0.8 }, { maps: { base_color: map('ccr_checker') }, mapping: box(1) }),
        cube: principledSlot({ roughness: 0.6 }, { maps: { base_color: map('ccr_checker') }, mapping: uv(1) }),
        floora: principledSlot({ roughness: 0.8 }, { maps: { ao: map('ccr_stripes'), roughness: map('ccr_stripes') }, mapping: box(0.5) }),
      } },
    }
    const behind = ['redblock', 'greenblock', 'yellowblock', 'column']
    // One scene's lit pictures, each as the assistant's export_shots gives them: textured, the slots named in skip as the fixture has them.
    const pictures = async (which, runs) => {
      const { name, slots } = scenes[which]
      const context = await gpu.newContext({ viewport: { width: 1280, height: 820 } })
      const server = new SceneServer()
      referenceScene(server, name, (scene) => {
        realtimeGI(scene)
        if (which === 'mirror') scene.objects.push(boxOf('texwall', 30, { position: [0, 0, -3.6] }, { width: 6, height: 2.6, depth: 0.1 }, principledSlot({})))
      })
      stock(server)
      const { page, errors } = await open(server, { context, query: '?host=1' })
      await waitFor(() => server.claims.length > 0, 'the page claims', 10_000)
      const cam = server.scene.objects.find((o) => o.kind === 'camera').id
      const byName = (n) => server.scene.objects.find((o) => o.name === n)
      const plain = Object.fromEntries(Object.keys(slots).map((n) => [n, structuredClone(byName(n).material_slots.main)]))
      const out = []
      const digests = []
      for (const [i, skip] of runs.entries()) {
        const ops = Object.entries(slots).map(([n, slot]) => ({ object_id: byName(n).id, material_slots: { main: skip.includes(n) ? plain[n] : slot } }))
        server.external([{ op: 'update_objects', updates: ops }])
        const id = `csj_${which}${i}`
        server.claimable = [{ id, document_id: DOC, kind: 'export_shots', request: { camera_object_ids: [cam], passes: ['lit'], canvas_id: 'ccv_qa', scene_node_id: 'cwnode_qa' }, attempt: 0, claim_token: `tok_${id}`, lease_until: '2100-01-01T00:00:00Z', deadline: '2100-01-01T00:00:00Z' }]
        await page.evaluate(() => { window.__sceneGPU.traceDigests = [] })
        await page.evaluate(() => window.__invalidate())
        await waitFor(() => server.completes.some((c) => c.id === id), `${which} ${i}: exported`, 300_000)
        digests.push(await page.evaluate(() => window.__sceneGPU.traceDigests))
        const done = server.completes.find((c) => c.id === id).payload
        assert.equal(done.outcome, 'succeeded', `${which} ${i}: ${JSON.stringify(done.error)}`)
        const bytes = server.uploadBytes.get(done.export.shots[0].images[0].upload_id)
        if (shots) await writeFile(`${shots}/c5c1-layer-${which}-${i}.png`, bytes)
        out.push(bytes)
      }
      assert.deepEqual(errors, [], errors.join('\n'))
      assert.ok(digests[0].length > 0, `${which}: the export's layer digested`)
      assert.deepEqual(digests[1], digests[0], `${which}: the second export's layer is the first's, byte for byte`)
      const twice = await imageApart(page, out[0], out[1])
      console.log(`  ${name}: twice ${out[1].equals(out[0]) ? 'the same pixel for pixel' : `apart by at most ${twice.max}, ${(twice.over * 100).toFixed(4)}% by more than 8`}`)
      assert.ok(twice.over <= 1e-4, `${which}: twice apart by more than the probes' noise (${(twice.over * 100).toFixed(4)}% by more than 8)`)
      return { page, context, out }
    }
    const mirror = await pictures('mirror', [[], [], behind])
    const apart = await pixelDiff(mirror.page, mirror.out[0], mirror.out[2], 24)
    console.log(`  mirror-board: the blocks behind the camera plain change ${(apart * 100).toFixed(2)}% of the pixels`)
    assert.ok(apart > 0.002, `the mirror shows the blocks' textures (${(apart * 100).toFixed(2)}% apart)`)
    await mirror.context.close()
    const room = await pictures('room', [[], [], Object.keys(scenes.room.slots)])
    await room.context.close()
  } finally {
    await gpu.close()
  }
})

// SCENE_E2E_TRACE=1 (scene-glb-import 3.3): a block behind the camera, seen
// only in the mirror, glows white, then through an emission map's red and
// blue squares: the lit export through the layer shows the difference.
if (process.env.SCENE_E2E_TRACE) await check('glb-import: the mirror shows an emission map behind the camera (real-time GI)', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const context = await gpu.newContext({ viewport: { width: 1280, height: 820 } })
    const server = new SceneServer()
    // Under the procedural sky emission is unscaled (world/exposure.ts preExposure 1): a physical noon's EV 15 would hide any glow.
    referenceScene(server, 'mirror-board', (scene) => {
      realtimeGI(scene)
      scene.environment.sky = { kind: 'procedural', sun_elevation_deg: 45, sun_azimuth_deg: 135, turbidity: 3 }
    })
    stock(server)
    const { page, errors } = await open(server, { context, query: '?host=1' })
    await waitFor(() => server.claims.length > 0, 'the page claims', 10_000)
    const cam = server.scene.objects.find((o) => o.kind === 'camera').id
    const block = server.scene.objects.find((o) => o.name === 'redblock').id
    const glow = { color: '#000000', emissive: '#ffffff', emissive_intensity: 2 }
    const out = []
    for (const [i, slot] of [principledSlot(glow), principledSlot(glow, { maps: { emissive: map('ccr_checker') }, mapping: { kind: 'triplanar', size_m: 0.3, rotation_deg: 0, normal_strength: 1 } })].entries()) {
      server.external(setSlot(block, slot))
      const id = `csj_glow${i}`
      server.claimable = [{ id, document_id: DOC, kind: 'export_shots', request: { camera_object_ids: [cam], passes: ['lit'], canvas_id: 'ccv_qa', scene_node_id: 'cwnode_qa' }, attempt: 0, claim_token: `tok_${id}`, lease_until: '2100-01-01T00:00:00Z', deadline: '2100-01-01T00:00:00Z' }]
      await page.evaluate(() => window.__invalidate())
      await waitFor(() => server.completes.some((c) => c.id === id), `export ${i}`, 300_000).catch((e) => {
        throw new Error(`${e.message}\n${errors.join('\n')}`)
      })
      const done = server.completes.find((c) => c.id === id).payload
      assert.equal(done.outcome, 'succeeded', JSON.stringify(done.error))
      out.push(server.uploadBytes.get(done.export.shots[0].images[0].upload_id))
      if (process.env.SCENE_E2E_SHOTS) await writeFile(`${process.env.SCENE_E2E_SHOTS}/glb-import-glow-${i}.png`, out[i])
    }
    const apart = await pixelDiff(page, out[0], out[1], 24)
    console.log(`  mirror-board: the emission map behind the camera changes ${(apart * 100).toFixed(2)}% of the pixels`)
    assert.ok(apart > 0.002, `the mirror shows the emission map (${(apart * 100).toFixed(2)}% apart)`)
    assert.deepEqual(errors, [], errors.join('\n'))
    await context.close()
  } finally {
    await gpu.close()
  }
})

/** A GLB of json and these bytes as its bufferViews, in order. */
function glbOf(json, views) {
  let offset = 0
  const parts = []
  json.bufferViews = views.map((v) => {
    const at = offset
    const pad = (4 - (v.length % 4)) % 4
    parts.push(Buffer.from(v), Buffer.alloc(pad))
    offset += v.length + pad
    return { buffer: 0, byteOffset: at, byteLength: v.length }
  })
  const bin = Buffer.concat(parts)
  json.buffers = [{ byteLength: bin.length }]
  const raw = Buffer.from(JSON.stringify(json))
  const text = Buffer.concat([raw, Buffer.alloc((4 - (raw.length % 4)) % 4, 0x20)])
  const chunk = (type, body) => {
    const h = Buffer.alloc(8)
    h.writeUInt32LE(body.length, 0)
    h.writeUInt32LE(type, 4)
    return Buffer.concat([h, body])
  }
  const header = Buffer.alloc(12)
  header.writeUInt32LE(0x46546c67, 0)
  header.writeUInt32LE(2, 4)
  header.writeUInt32LE(12 + 8 + text.length + 8 + bin.length, 8)
  return Buffer.concat([header, chunk(0x4e4f534a, text), chunk(0x004e4942, bin)])
}

/**
 * scene-glb-import 4.5: two 1 m cards standing side by side, as a file from
 * Blender would have them: a panel glowing through an emission map, with a
 * normal map and an ORM, and a white leaf with holes cut by alpha (MASK).
 */
function lanternGLB() {
  const f32 = (a) => Buffer.from(new Float32Array(a).buffer)
  const card = (x0) => [x0, 0, 0, x0 + 1, 0, 0, x0 + 1, 1, 0, x0, 1, 0]
  const attributes = (position) => ({ POSITION: position, NORMAL: 2, TEXCOORD_0: 3 })
  const leaf = pngOf(64, 64, (x, y) => [255, 255, 255, [1, 2, 5, 6].includes(x >> 3) && [1, 2, 5, 6].includes(y >> 3) ? 0 : 255])
  return glbOf(
    {
      asset: { version: '2.0', generator: 'qa', copyright: 'Lantern by QA, CC0' },
      extensionsUsed: ['KHR_materials_emissive_strength'],
      scene: 0,
      scenes: [{ nodes: [0, 1] }],
      nodes: [{ name: 'Lamp', mesh: 0 }, { name: 'Leaf', mesh: 1 }],
      meshes: [
        { primitives: [{ attributes: attributes(0), indices: 4, material: 0 }] },
        { primitives: [{ attributes: attributes(1), indices: 4, material: 1 }] },
      ],
      materials: [
        {
          name: 'Lamp',
          pbrMetallicRoughness: { baseColorFactor: [0, 0, 0, 1], metallicFactor: 0, metallicRoughnessTexture: { index: 3 } },
          normalTexture: { index: 2 },
          emissiveTexture: { index: 0 },
          emissiveFactor: [1, 1, 1],
          extensions: { KHR_materials_emissive_strength: { emissiveStrength: 2 } },
        },
        { name: 'Leaf', pbrMetallicRoughness: { baseColorTexture: { index: 1 }, metallicFactor: 0 }, alphaMode: 'MASK', alphaCutoff: 0.5 },
      ],
      textures: [0, 1, 2, 3].map((source) => ({ source })),
      images: [5, 6, 7, 8].map((bufferView) => ({ bufferView, mimeType: 'image/png' })),
      accessors: [
        { bufferView: 0, componentType: 5126, count: 4, type: 'VEC3', min: [-1, 0, 0], max: [0, 1, 0] },
        { bufferView: 1, componentType: 5126, count: 4, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
        { bufferView: 2, componentType: 5126, count: 4, type: 'VEC3' },
        { bufferView: 3, componentType: 5126, count: 4, type: 'VEC2' },
        { bufferView: 4, componentType: 5123, count: 6, type: 'SCALAR' },
      ],
    },
    [f32(card(-1)), f32(card(0)), f32([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]), f32([0, 1, 1, 1, 1, 0, 0, 0]), Buffer.from(new Uint16Array([0, 1, 2, 0, 2, 3]).buffer), textures.ccr_checker, leaf, textures.ccr_ridges, textures.ccr_stripes],
  )
}

// SCENE_E2E_TRACE=1 (scene-glb-import 4.5, AC-1's automatic part and AC-9):
// a GLB through 「添加 > 导入模型…」, its copyright in the dialog, the asset
// in the library with a thumbnail, the model in the scene with its source in
// the property panel and undone in one step; its emission and holes then show
// in the material preview and, behind the camera, in the mirror of the lit
// export through the world-space layer. Whether they look right is the
// owner's, against Blender (AC-1).
await check('glb-import: with the origin moved, a double click on 导入 imports once', async () => {
  const server = new SceneServer()
  stock(server)
  const { context, page, errors } = await open(server)
  const { x, y } = await viewportCenter(page)
  await page.mouse.move(x, y)
  await page.keyboard.press('Shift+KeyA')
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('menuitem', { name: '导入模型…' }).click()
  await (await chooser).setFiles({ name: 'lantern.glb', mimeType: 'model/gltf-binary', buffer: lanternGLB() })
  const dialog = page.getByRole('dialog', { name: '导入模型' })
  await dialog.getByText('2 个材质槽位').waitFor({ timeout: 20_000 })
  await dialog.getByRole('checkbox', { name: '原点移到底面中心' }).check()
  await dialog.getByRole('button', { name: '导入', exact: true }).dblclick()
  await dialog.waitFor({ state: 'detached', timeout: 60_000 })
  await saved(page)
  await sleep(1500)
  assert.equal(server.importRequests.length, 1, 'one import request')
  assert.equal(server.imports.size, 1, 'one asset')
  assert.deepEqual(errors, [])
  await context.close()
})

// scene-skinned-humanoid AC-2: pixiv's VRM 1.0 twist sample (three-vrm examples, VRM Public License 1.0), committed
// with the other characters in fixtures/rig/characters.
const vrmSample = () => readFileSync(new URL('./fixtures/rig/characters/VRM1_Constraint_Twist_Sample.vrm', import.meta.url))

/** The share of a PNG's pixels (in the box, as fractions) with colour, as clay never has: their channels spread by more than 30. */
async function colourful(page, png, box = [0, 0, 1, 1]) {
  return page.evaluate(async ([src, box]) => {
    const img = await new Promise((resolve) => { const i = new Image(); i.onload = () => resolve(i); i.src = src })
    const c = document.createElement('canvas')
    c.width = img.width
    c.height = img.height
    const x = c.getContext('2d')
    x.drawImage(img, 0, 0)
    const [x0, y0, x1, y1] = [box[0] * c.width, box[1] * c.height, box[2] * c.width, box[3] * c.height].map(Math.round)
    const d = x.getImageData(x0, y0, x1 - x0, y1 - y0).data
    let n = 0
    for (let i = 0; i < d.length; i += 4) if (Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]) > 30) n++
    return n / (d.length / 4)
  }, [`data:image/png;base64,${Buffer.from(png).toString('base64')}`, box])
}

await check('skinned AC-2: the VRM 1.0 sample imports with its mapping and constraints, its thumbnail textured; in the scene it stands on the ground, textured', async () => {
  const vrm = vrmSample()
  const server = new SceneServer()
  const { context, page, errors } = await open(server)
  const { x, y } = await viewportCenter(page)
  await page.mouse.move(x, y)
  await page.keyboard.press('Shift+KeyA')
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('menuitem', { name: '导入模型…' }).click()
  await (await chooser).setFiles({ name: 'VRM1_Constraint_Twist_Sample.vrm', mimeType: 'model/gltf-binary', buffer: vrm })
  const dialog = page.getByRole('dialog', { name: '导入模型' })
  const rig = dialog.getByLabel('骨骼')
  await rig.waitFor({ timeout: 60_000 })
  const said = await rig.textContent()
  console.log(`  ${said}`)
  assert.match(said, /条节点约束/, 'the constraints are counted')
  assert.match(said, /人形映射（VRM 1\.0）：\d+ 根标准骨骼/, 'the mapping comes from the VRM extension')
  await dialog.getByRole('checkbox', { name: '原点移到底面中心' }).check()
  await dialog.getByRole('button', { name: '导入', exact: true }).click()
  await dialog.waitFor({ state: 'detached', timeout: 120_000 })
  await saved(page)
  const [sent] = server.importRequests
  const { humanoid, constraints } = sent.payload.rig
  assert.ok(humanoid.hips !== undefined && humanoid.leftHand !== undefined && humanoid.rightFoot !== undefined, 'mapped')
  assert.ok(constraints.length > 0, 'its constraints go with it')
  assert.ok(sent.payload.texture_upload_ids.length > 0, 'its textures go with it')
  console.log(`  ${Object.keys(humanoid).length} bones, ${constraints.length} constraints, ${sent.payload.texture_upload_ids.length} textures; alpha: ${JSON.stringify(Object.fromEntries(Object.entries(sent.payload.materials).map(([k, m]) => [k, m.alpha_mode ?? 'opaque'])))}`)
  const thumb = server.uploadBytes.get(sent.payload.thumbnail_upload_id)
  if (process.env.SCENE_E2E_EVIDENCE) await writeFile(`${process.env.SCENE_E2E_EVIDENCE}/vrm1-thumbnail.png`, thumb)
  const tinted = await colourful(page, thumb)
  console.log(`  thumbnail: ${(tinted * 100).toFixed(1)}% of it has colour`)
  assert.ok(tinted > 0.005, 'the thumbnail has its textures')

  // In the scene: the stored model's rest bounds and the skin drawn at rest both stand on the ground.
  const rev = server.imports.values().next().value.content_revision_id
  await waitFor(() => server.scene.objects.some((o) => o.model?.content_revision_id === rev), 'placed')
  const stored = server.models.get(rev).manifest.bounds
  assert.ok(Math.abs(stored.min[1]) < 1e-3, `the stored bounds stand on the ground: ${stored.min[1]}`)
  assert.ok(server.models.get(rev).rig?.constraints?.length === constraints.length, 'the model keeps its rig')
  const drawn = await page.evaluate(async (rev) => {
    const { modelCache } = await import('/src/creative-scene/models/cache.ts')
    const parts = await modelCache.load(rev, null)
    let low = Infinity
    for (const g of [...parts.skeleton.rest.values(), ...parts.meshes.map((m) => m.geometry)]) {
      g.computeBoundingBox()
      low = Math.min(low, g.boundingBox.min.y)
    }
    return { low, skinned: parts.skeleton.template.skinned.length }
  }, rev)
  assert.ok(drawn.skinned > 0 && Math.abs(drawn.low) < 1e-3, `the skin at rest stands on the ground: ${JSON.stringify(drawn)}`)
  await shading(page, '材质预览')
  await page.getByRole('treeitem', { name: /VRM1_Constraint_Twist_Sample/ }).click()
  await page.keyboard.press('Period')
  await page.keyboard.press('Escape')
  const { box } = await viewportCenter(page)
  const png = await settledShot(page, box)
  if (process.env.SCENE_E2E_EVIDENCE) await writeFile(`${process.env.SCENE_E2E_EVIDENCE}/vrm1-material-preview.png`, png)
  const share = await colourful(page, png, [0.3, 0.1, 0.7, 0.9])
  console.log(`  material preview: ${(share * 100).toFixed(1)}% of the model's area has colour`)
  assert.ok(share > 0.005, 'the material preview draws its textures')
  // Picked on its skin (placement/raycast.ts raycastPosed): a click on the shorts selects it; outlined in clay and
  // in wireframe.
  const item = page.getByRole('treeitem', { name: /VRM1_Constraint_Twist_Sample/ })
  assert.equal(await item.getAttribute('aria-selected'), 'false')
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await waitFor(async () => (await item.getAttribute('aria-selected')) === 'true', 'picked')
  for (const look of ['白模', '线框']) {
    await shading(page, look)
    const shown = await settledShot(page, box)
    if (process.env.SCENE_E2E_EVIDENCE) await writeFile(`${process.env.SCENE_E2E_EVIDENCE}/vrm1-${look}.png`, shown)
  }
  assert.deepEqual(errors, [])
  await context.close()
})

// The built-in bodies' files (scene-skinned-humanoid 6.2): SCENE_E2E_BUILTIN_DIR, or convert.mjs's output
// (models/ and textures/) copied to <tmp>/creative-scene-e2e/bodies. They are made from a pack downloaded by
// hand (docs/dev/builtin-models.md), so without them the checks that draw a body are skipped.
const bodyCatalog = () => JSON.parse(readFileSync(new URL('../src/creative-scene/builtinModels.gen.json', import.meta.url), 'utf8')).models
function bodyFiles() {
  const dir = process.env.SCENE_E2E_BUILTIN_DIR ?? join(tmpdir(), 'creative-scene-e2e', 'bodies')
  return bodyCatalog().every((m) => existsSync(join(dir, 'models', m.glb.name)) || existsSync(join(dir, m.glb.name))) ? dir : null
}
const bodyObject = (name, order, builtin, materials, position = [0, 0, 0]) => ({ id: gid(name), kind: 'model_instance', name, parent_id: null, order, transform: { ...identity(), position }, visible: true, locked: false, model: { builtin }, material_slots: materials })

await check('skinned AC-1: a body from 内置 in the asset panel and from 添加 > 素体, drawn with its textures; no face edit or save; 换成男素体 brings its materials, Cmd+Z back', async () => {
  const dir = bodyFiles()
  if (!dir) {
    console.log('  skipped: no built-in body files (SCENE_E2E_BUILTIN_DIR, or convert.mjs output in <tmp>/creative-scene-e2e/bodies)')
    return
  }
  const [female, male] = ['body_female@1', 'body_male@1'].map((id) => bodyCatalog().find((m) => m.id === id))
  const server = new SceneServer()
  server.builtinDir = dir
  const { context, page, errors } = await open(server)
  await shading(page, '材质预览')
  const { box: clip } = await viewportCenter(page)

  // 内置 in the asset panel's models: the two bodies, dragged in where let go.
  await page.getByRole('tab', { name: '资产' }).click()
  const panel = page.locator('.cc-scene-assets')
  // 我的 has the import button and the filters beside the switch: the row wraps in a narrow sidebar.
  if (process.env.SCENE_E2E_EVIDENCE) await panel.screenshot({ path: `${process.env.SCENE_E2E_EVIDENCE}/body-asset-panel-mine.png` })
  await panel.getByRole('tablist', { name: '模型来源' }).getByRole('tab', { name: '内置' }).click()
  const cards = panel.getByRole('listbox', { name: '内置模型' }).getByRole('option')
  assert.deepEqual(await cards.allInnerTexts(), ['女素体', '男素体'])
  const card = panel.getByRole('option', { name: '女素体' })
  await card.click()
  await panel.getByText('内置模型 · 人形 · Quaternius，CC0').waitFor()
  await card.locator('img').evaluate((img) => img.complete || new Promise((r) => (img.onload = r)))
  if (process.env.SCENE_E2E_EVIDENCE) await panel.screenshot({ path: `${process.env.SCENE_E2E_EVIDENCE}/body-asset-panel.png` })
  await card.dragTo(page.locator('.cc-scene-editor canvas'), { targetPosition: { x: clip.width / 2, y: clip.height / 2 } })
  await waitFor(() => server.commands.length === 1, 'dropped')
  await saved(page)
  const placed = server.scene.objects.find((o) => o.model?.builtin)
  assert.deepEqual(placed.model, { builtin: 'body_female@1' })
  assert.equal(placed.name, '女素体')
  assert.deepEqual(placed.material_slots, female.materials, 'the entry’s materials')
  assert.ok(Math.abs(placed.transform.position[1]) < 1e-6, `on the ground: ${placed.transform.position}`)
  await waitFor(() => server.modelReads.includes(female.glb.name), 'its GLB is read', 30_000)

  // Drawn with its own textures: skin, not clay.
  const textures = new Set(JSON.parse(readFileSync(new URL('../src/creative-scene/materials.gen.json', import.meta.url), 'utf8')).materials.filter((m) => Object.values(female.materials).some((s) => s.preset === m.id)).flatMap((m) => m.files.map((f) => f.name)))
  await waitFor(() => [...textures].every((f) => server.textureReads.includes(f)), 'its textures are read', 30_000)
  await page.getByRole('tab', { name: '大纲' }).click()
  await page.getByRole('treeitem', { name: /女素体/ }).click()
  await page.locator('.cc-scene-editor').focus()
  await page.keyboard.press('Period')
  const body = await settledShot(page, clip)
  if (process.env.SCENE_E2E_EVIDENCE) await writeFile(`${process.env.SCENE_E2E_EVIDENCE}/body-female-material-preview.png`, body)
  const skin = await colourful(page, body, [0.3, 0.1, 0.7, 0.9])
  console.log(`  material preview: ${(skin * 100).toFixed(1)}% of the body’s area has colour`)
  assert.ok(skin > 0.05, 'drawn with its textures')

  // The properties: what it is and where from; no parameters, no face edit, no 存入资产库.
  const info = page.getByRole('group', { name: '内置模型' })
  await info.getByText('Quaternius · Universal Base Characters').waitFor()
  await page.locator('.cc-scene-model-info').filter({ hasText: '内置模型：女素体' }).waitFor()
  const save = page.getByRole('button', { name: '存入资产库…' })
  if (await save.count()) assert.ok(await save.isDisabled(), 'not saved to the library')
  await page.locator('.cc-scene-editor').focus()
  await page.keyboard.press('Tab')
  // The wheel offers no edit mode on a body, only object and pose mode.
  await page.locator('.cc-scene-wheel').waitFor({ state: 'attached' })
  assert.deepEqual(await page.locator('.cc-scene-wheel-item').evaluateAll((items) => items.map((i) => i.dataset.mode)), ['object', 'pose'], 'no edit mode on a body')
  await page.keyboard.press('Escape')

  // Its body slot changed, then 换成男素体: the male body with his materials, renamed; one Cmd+Z back to hers as changed.
  const slot = page.getByLabel('槽位 body')
  await slot.getByRole('combobox', { name: 'body 的材质' }).selectOption({ label: '原理化 BSDF' })
  await waitFor(() => server.commands.length === 2, 'material changed')
  await saved(page)
  const changed = structuredClone(server.object(placed.id).material_slots)
  assert.notEqual(changed.body.preset, female.materials.body.preset)
  await info.getByRole('button', { name: '换成男素体' }).click()
  await waitFor(() => server.commands.length === 3, 'swapped')
  await saved(page)
  const swapped = server.object(placed.id)
  assert.deepEqual([swapped.model, swapped.name], [{ builtin: 'body_male@1' }, '男素体'])
  assert.deepEqual(swapped.material_slots, male.materials, 'his materials replace the changed slots')
  await waitFor(() => server.modelReads.includes(male.glb.name), 'his GLB is read', 30_000)
  const him = await settledShot(page, clip)
  if (process.env.SCENE_E2E_EVIDENCE) await writeFile(`${process.env.SCENE_E2E_EVIDENCE}/body-male-material-preview.png`, him)
  await page.locator('.cc-scene-editor').focus()
  await page.keyboard.press(`${modKey}+KeyZ`)
  await waitFor(() => server.commands.length === 4, 'undo')
  await saved(page)
  const back = server.object(placed.id)
  assert.deepEqual([back.model, back.name, back.material_slots], [{ builtin: 'body_female@1' }, '女素体', changed])

  // 添加 > 素体 > 男素体, where the menu opened.
  await page.mouse.move(clip.x + clip.width * 0.75, clip.y + clip.height * 0.7)
  await page.keyboard.press('Shift+KeyA')
  await page.getByRole('menuitem', { name: '男素体' }).click()
  await waitFor(() => server.commands.length === 5, 'added')
  await saved(page)
  const added = server.scene.objects.filter((o) => o.model?.builtin === 'body_male@1')
  assert.equal(added.length, 1)
  assert.deepEqual(added[0].material_slots, male.materials)
  assert.ok(added[0].transform.position[0] > 0.1, `right of the centre: ${added[0].transform.position}`)
  assert.deepEqual(errors, [])
  await context.close()
})

await check('skinned AC-12: a body whose GLB is not imported is a grey block with a notice, the box beside it unaffected; the export fails naming it', async () => {
  const female = bodyCatalog().find((m) => m.id === 'body_female@1')
  const server = new SceneServer()
  server.modelsImported = false
  const cam = gid('cam')
  seed(server, [
    bodyObject('女素体', 5, 'body_female@1', female.materials),
    boxOf('方块', 6, { position: [1.5, 0.5, 0] }, { width: 1, height: 1, depth: 1 }, principledSlot({})),
    cameraObject(cam, '机位', 7, { focal_mm: 50 }, [0, 1, 5]),
  ])
  const { context, page, errors } = await open(server, { query: '?host=1' })
  await waitFor(() => server.modelReads.length > 0, 'a read', 10_000)
  await page.getByRole('treeitem', { name: /女素体/ }).click()
  await page.getByRole('group', { name: '内置模型' }).getByRole('alert').filter({ hasText: '文件暂时读不到' }).waitFor({ timeout: 10_000 })
  // The grey block stands in at the body's size; the box draws as ever.
  const { box: clip } = await viewportCenter(page)
  const shown = await settledShot(page, clip)
  if (process.env.SCENE_E2E_EVIDENCE) await writeFile(`${process.env.SCENE_E2E_EVIDENCE}/body-not-imported.png`, shown)
  await waitFor(() => server.claims.length > 0, 'the page claims', 10_000)
  server.claimable = [{ id: 'csj_body', document_id: DOC, kind: 'render_view', request: { camera_object_id: cam, mode: 'clay' }, attempt: 0, claim_token: 'tok_body', lease_until: '2100-01-01T00:00:00Z', deadline: '2100-01-01T00:00:00Z' }]
  await page.evaluate(() => window.__invalidate())
  await waitFor(() => server.completes.some((c) => c.id === 'csj_body'), 'render_view done', 120_000)
  const done = server.completes.find((c) => c.id === 'csj_body').payload
  assert.equal(done.outcome, 'failed')
  assert.match(done.error.message, /内置模型「女素体」的文件暂时读不到/)
  assert.doesNotMatch(done.error.message, /503/, 'no status code')
  assert.deepEqual(errors.filter((e) => !/503/.test(e)), [])
  await context.close()
})

// scene-skinned-humanoid 6.3, for the owner: the two bodies before a mirror wall in material preview, in the
// real-time GI and in the lit export, at rest and posed; AC-8's timings of a pose change under the real-time GI;
// and a near-limit imported character (the female body copied up to ~1.9 M triangles) loaded and posed. Only with
// the body files and SCENE_E2E_EVIDENCE; the numbers go to the console and <evidence>/skinned-timings.json.
const armsDown = { leftUpperArm: [0, 0, Math.sin(-Math.PI * 7 / 36), Math.cos(Math.PI * 7 / 36)], rightUpperArm: [0, 0, Math.sin(Math.PI * 7 / 36), Math.cos(Math.PI * 7 / 36)] }
// The left arm reaching forward, the right one down.
const reach = { leftUpperArm: [0, Math.sin(-Math.PI / 4), 0, Math.cos(Math.PI / 4)], rightUpperArm: armsDown.rightUpperArm }
await check('skinned 6.3 evidence: the bodies in the real-time GI and the lit export; AC-8 timings; a near-limit character', async () => {
  const dir = bodyFiles()
  if (!dir || !process.env.SCENE_E2E_EVIDENCE) return
  const out = process.env.SCENE_E2E_EVIDENCE
  const [female, male] = ['body_female@1', 'body_male@1'].map((id) => bodyCatalog().find((m) => m.id === id))
  const her = gid('her')
  const cam = gid('cam')
  const server = new SceneServer()
  server.builtinDir = dir
  server.scene = {
    environment: { sky: { kind: 'procedural', sun_elevation_deg: 35, sun_azimuth_deg: 135, turbidity: 3 }, ambient: { color: '#ffffff', intensity: 0.4 }, fog: null },
    render: { mode: 'lit', exposure_ev: 0, engine: 'realtime_gi', resolution: '2k', exposure_ev100: 15, exposure_mode: 'ambient', exposure_compensation: 0 },
    objects: [
      { id: gid('floor'), kind: 'primitive', name: '地面', parent_id: null, order: 1, transform: { ...identity(), position: [0, -0.01, 0] }, visible: true, locked: false, primitive: { builtin: 'box@1', params: { width: 8, height: 0.02, depth: 8 } }, material_slots: { main: { preset: 'principled@1', params: { color: '#b8b2a8', roughness: 0.7 } } } },
      { id: gid('mirror'), kind: 'primitive', name: '镜墙', parent_id: null, order: 2, transform: { ...identity(), position: [0, 1.2, -1.2] }, visible: true, locked: false, primitive: { builtin: 'box@1', params: { width: 3.6, height: 2.4, depth: 0.02 } }, material_slots: { main: { preset: 'principled@1', params: { color: '#ffffff', metalness: 1, roughness: 0.02 } } } },
      bodyObject('女素体', 3, 'body_female@1', female.materials, [-0.9, 0, 0]),
      bodyObject('男素体', 4, 'body_male@1', male.materials, [0.9, 0, 0]),
      cameraObject(cam, '机位', 5, { focal_mm: 28, exposure_mode: 'manual', exposure_compensation: 0 }, [0, 1.0, 4.6]),
    ],
  }
  server.scene.objects[2].id = her
  server.history[0] = server.record(['*'], [], null)
  const gpu = await chromium.launch({ headless: true, args: metal })
  const timings = { machine: machineInfo(), chromium: gpu.version() }
  try {
    const { context, page, errors } = await open(server, { context: await gpu.newContext({ viewport: { width: 1280, height: 820 } }), query: '?host=1' })
    await page.getByRole('treeitem', { name: /机位/ }).click()
    await page.keyboard.press('Digit0')
    const frame = page.locator('.cc-scene-camframe')
    await frame.waitFor()
    await page.mouse.move(5, 5)
    const fb = await frame.boundingBox()
    const clip = { x: Math.round(fb.x), y: Math.round(fb.y), width: Math.round(fb.width), height: Math.round(fb.height) }
    await shading(page, '材质预览')
    await waitFor(() => [female, male].every((m) => server.modelReads.includes(m.glb.name)), 'both GLBs read', 30_000)
    await sleep(2000)
    await writeFile(`${out}/body-preview.png`, await settledShot(page, clip))

    await shading(page, '最终渲染')
    // The switch reaches the renderer a few frames on: before then the preview's counts still read as settled.
    await sleep(3000)
    const ready = (v) => page.evaluate((v) => {
      const g = window.__sceneGPU
      const s = g.traceStats
      return g.compiling === 0 && s?.state === 'ready' && s.pending === 0 && s.geometryVersion > v && g.viewportFrames >= g.viewportSettle
    }, v)
    await waitFor(async () => (await ready(-1)) || (await page.evaluate(() => window.__sceneGPU.invalidateViewport?.()), false), 'the real-time GI converges', 120_000)
    await writeFile(`${out}/body-rendered-rest.png`, await settledShot(page, clip))

    // AC-8: from the pose set to the layer packing it, and on to the viewport converged again (frames counted
    // from the reset the new layer brings). The live path: React's effect skins on the CPU, the worker builds.
    const exportLit = async (name) => {
      const id = `csj_${name}`
      const started = Date.now()
      server.claimable = [{ id, document_id: DOC, kind: 'render_view', request: { camera_object_id: cam, mode: 'lit' }, attempt: 0, claim_token: `tok_${name}`, lease_until: '2100-01-01T00:00:00Z', deadline: '2100-01-01T00:00:00Z' }]
      await page.evaluate(() => window.__invalidate())
      await waitFor(() => server.completes.some((c) => c.id === id), `${name}: render_view done`, 180_000)
      const done = server.completes.find((c) => c.id === id).payload
      assert.equal(done.outcome, 'succeeded', JSON.stringify(done.error))
      await writeFile(`${out}/body-lit-${name}.jpg`, server.uploadBytes.get(done.render.image_upload_id))
      return Date.now() - started
    }
    await waitFor(() => server.claims.length > 0, 'the page claims', 10_000)
    timings.export_rest_ms = await exportLit('rest')
    timings.pose_changes = []
    for (const [name, q] of [['arms-down', armsDown], ['reach', reach], ['arms-down-again', armsDown]]) {
      const before = await page.evaluate(() => window.__sceneGPU.traceStats?.geometryVersion ?? -1)
      const t = await page.evaluate(([id, q, before]) => new Promise((resolve) => {
        const g = window.__sceneGPU
        const start = performance.now()
        let packed = null
        // The viewport starts over once the packed layer reaches it; settled again, it has converged.
        let restarted = false
        window.__scenePose.set(id, q)
        const tick = () => {
          const s = g.traceStats
          const now = performance.now() - start
          if (packed === null && s && s.state === 'ready' && s.geometryVersion > before && s.pending === 0) packed = now
          if (packed !== null && g.viewportFrames < g.viewportSettle) restarted = true
          if (packed !== null && restarted && g.compiling === 0 && g.viewportFrames >= g.viewportSettle)
            return resolve({ packed_ms: Math.round(packed), converged_ms: Math.round(now), commit_ms: Math.round(s.commitMs), settle_frames: g.viewportSettle })
          // Settled at the packing and never starting over: the layer came in with frames already counted.
          if (packed !== null && !restarted && now - packed > 5000)
            return resolve({ packed_ms: Math.round(packed), converged_ms: null, note: 'no restart after packing', settle_frames: g.viewportSettle })
          if (now > 120_000) return resolve({ packed_ms: packed && Math.round(packed), converged_ms: null })
          requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
      }), [her, q, before])
      console.log(`  ${name}: packed ${t.packed_ms} ms, converged ${t.converged_ms} ms (${t.settle_frames} frames)`)
      timings.pose_changes.push({ pose: name, ...t })
      if (name !== 'arms-down-again') await writeFile(`${out}/body-rendered-${name}.png`, await settledShot(page, clip))
      if (name === 'reach') timings.export_posed_ms = await exportLit('reach')
    }

    // The CPU's part, on its own: the skeleton posed (bones, constraints), each skinned part skinned into its static
    // geometry, and the picking BVH a first click builds; median of 9 poses each, none of them cached.
    const bvhURL = await page.evaluate(() => performance.getEntriesByType('resource').map((e) => e.name).find((n) => /three-mesh-bvh\.js/.test(n)))
    const cpu = async (key, glbB64, summary, n = 9) => page.evaluate(async ([key, glbB64, summary, bvhURL, n]) => {
      const { ModelCache } = await import('/src/creative-scene/models/cache.ts')
      const { posableOf, pose, posingFor, setPose } = await import('/src/creative-scene/rig/pose.ts')
      const { staticGeometry } = await import('/src/creative-scene/rig/skin.ts')
      const { MeshBVH } = await import(bvhURL)
      // The near-limit file stays in the page (window.__nearLimit): too big to pass about.
      const bytes = glbB64 === null ? window.__nearLimit : Uint8Array.from(atob(glbB64), (c) => c.charCodeAt(0)).buffer
      const cache = new ModelCache(async () => bytes)
      let t = performance.now()
      const parts = await cache.load(key, null)
      const load = performance.now() - t
      const p = posableOf(parts.skeleton.template, summary.rig, summary.manifest.skeleton)
      const runs = { pose: [], skin: [], bvh: [] }
      let triangles = 0
      for (let i = 0; i < n; i++) {
        const a = (i + 1) * 0.07
        // As __scenePose.set takes it: the arrays made rotations.
        setPose('timing', { leftUpperArm: [0, 0, Math.sin(-a), Math.cos(a)], rightLowerArm: [0, Math.sin(a), 0, Math.cos(a)] })
        const q = posingFor('timing', undefined, p.prepared)
        t = performance.now()
        pose(p, q)
        runs.pose.push(performance.now() - t)
        t = performance.now()
        const gs = p.instance.skinned.map((part) => staticGeometry(part, p.instance.root))
        runs.skin.push(performance.now() - t)
        t = performance.now()
        for (const g of gs) new MeshBVH(g, { indirect: true })
        runs.bvh.push(performance.now() - t)
        triangles = gs.reduce((n, g) => n + (g.index ? g.index.count : g.getAttribute('position').count) / 3, 0)
        for (const g of gs) g.dispose()
      }
      const med = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]
      const vertices = p.instance.skinned.reduce((n, part) => n + part.mesh.geometry.getAttribute('position').count, 0)
      return { vertices, load_ms: Math.round(load), pose_ms: +med(runs.pose).toFixed(2), skin_ms: +med(runs.skin).toFixed(2), bvh_ms: +med(runs.bvh).toFixed(2), skinned_triangles: triangles, joints: summary.manifest.skeleton.joints.length }
    }, [key, glbB64, summary, bvhURL, n])
    const herGLB = readFileSync(existsSync(join(dir, 'models', female.glb.name)) ? join(dir, 'models', female.glb.name) : join(dir, female.glb.name))
    timings.body_cpu = await cpu('ccrv_bodytiming', herGLB.toString('base64'), { manifest: female.manifest, rig: female.rig })
    console.log(`  body CPU: ${JSON.stringify(timings.body_cpu)}`)

    // Near the import budget (200 MiB, 2 M triangles): her body mesh copied, slightly apart, to ~1.9 M triangles,
    // written as the import writes, with her mapping followed onto the written nodes.
    const big = await page.evaluate(async ([glbB64, humanoid]) => {
      const { parseModelGLB } = await import('/src/creative-scene/sandbox/gltf.ts')
      const { writeGLB } = await import('/src/creative-scene/import/write.ts')
      const parsed = await parseModelGLB(Uint8Array.from(atob(glbB64), (c) => c.charCodeAt(0)).buffer)
      const meshes = []
      parsed.scene.traverse((o) => o.isSkinnedMesh && meshes.push(o))
      const body = meshes.reduce((a, b) => (b.geometry.index.count > a.geometry.index.count ? b : a))
      for (const m of meshes) if (m !== body) m.removeFromParent()
      const src = body.geometry
      const copies = Math.floor(1_900_000 / (src.index.count / 3))
      const n = src.getAttribute('position').count
      const BufferAttribute = src.index.constructor
      const g = new src.constructor()
      for (const [name, a] of Object.entries(src.attributes)) {
        const arr = new a.array.constructor(a.array.length * copies)
        for (let k = 0; k < copies; k++) arr.set(a.array, k * a.array.length)
        if (name === 'position') for (let k = 1; k < copies; k++) for (let i = 0; i < n; i++) arr[(k * n + i) * 3 + 2] += k * 1e-4
        g.setAttribute(name, new BufferAttribute(arr, a.itemSize, a.normalized))
      }
      const index = new Uint32Array(src.index.count * copies)
      for (let k = 0; k < copies; k++) for (let i = 0; i < src.index.count; i++) index[k * src.index.count + i] = src.index.array[i] + k * n
      g.setIndex(new BufferAttribute(index, 1))
      body.geometry = g
      // Its textures left out: what is timed is the mesh.
      body.material = body.material.clone()
      for (const k of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap', 'alphaMap']) body.material[k] = null
      const byNode = new Map([...parsed.nodes].map(([o, i]) => [i, o]))
      const bones = Object.entries(humanoid).map(([b, i]) => [b, byNode.get(i)])
      const t = performance.now()
      const written = await writeGLB(parsed.scene, bones.map(([, o]) => o))
      const write = performance.now() - t
      const mapped = Object.fromEntries(bones.map(([b, o]) => [b, written.nodes.get(o)]))
      window.__nearLimit = written.glb
      return { manifest: written.manifest, rig: { humanoid: mapped }, write_ms: Math.round(write), bytes: written.glb.byteLength, copies }
    }, [herGLB.toString('base64'), female.rig.humanoid])
    console.log(`  near-limit written: ${JSON.stringify({ bytes: big.bytes, triangles: big.manifest.triangles, write_ms: big.write_ms })}`)
    const near = await cpu('ccrv_nearlimit', null, { manifest: big.manifest, rig: big.rig }, 3)
    timings.near_limit = { bytes: big.bytes, triangles: big.manifest.triangles, copies: big.copies, write_ms: big.write_ms, ...near }
    console.log(`  near-limit: ${JSON.stringify(timings.near_limit)}`)
    await writeFile(`${out}/skinned-timings.json`, `${JSON.stringify(timings, null, 2)}\n`)
    assert.deepEqual(errors, [], errors.join('\n').slice(0, 2000))
    await context.close()
  } finally {
    await gpu.close()
  }
})

if (process.env.SCENE_E2E_TRACE) await check('glb-import AC-1/AC-9: an imported GLB glows and is cut in the preview and the mirror of the lit export; its source shows; one undo', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const server = new SceneServer()
    referenceScene(server, 'mirror-board', (scene) => {
      realtimeGI(scene)
      scene.environment.sky = { kind: 'procedural', sun_elevation_deg: 45, sun_azimuth_deg: 135, turbidity: 3 }
      // The lantern takes the red block's place behind the camera.
      scene.objects = scene.objects.filter((o) => o.name !== 'redblock')
    })
    stock(server)
    // The editor in the usual browser, whose viewport screenshots show; the lit exports below in the GPU's.
    const { context, page, errors } = await open(server)

    // Import, and in it goes.
    const { x, y } = await viewportCenter(page)
    await page.mouse.move(x, y)
    await page.keyboard.press('Shift+KeyA')
    const chooser = page.waitForEvent('filechooser')
    await page.getByRole('menuitem', { name: '导入模型…' }).click()
    await (await chooser).setFiles({ name: 'lantern.glb', mimeType: 'model/gltf-binary', buffer: lanternGLB() })
    const dialog = page.getByRole('dialog', { name: '导入模型' })
    await dialog.getByText('2 个材质槽位 · 4 张贴图 · 4 个三角形').waitFor({ timeout: 20_000 })
    assert.equal(await dialog.getByRole('textbox', { name: '授权说明' }).inputValue(), 'Lantern by QA, CC0', 'AC-9: the copyright is filled in')
    assert.equal(await dialog.getByRole('textbox', { name: '资产名称' }).inputValue(), 'lantern')
    await dialog.getByRole('textbox', { name: '来源页面' }).fill('https://example.com/lantern')
    await dialog.getByRole('button', { name: '导入', exact: true }).click()
    await dialog.waitFor({ state: 'detached', timeout: 60_000 })
    const [sent] = server.importRequests
    assert.equal(server.importRequests.length, 1)
    assert.deepEqual(sent.payload.import, { file_name: 'lantern.glb', attribution: 'Lantern by QA, CC0', source_url: 'https://example.com/lantern' })
    assert.equal(sent.payload.texture_upload_ids.length, 4)
    const lamp = sent.payload.materials.Lamp
    assert.deepEqual(Object.keys(lamp.maps).sort(), ['emissive', 'metalness', 'normal', 'roughness'])
    assert.equal(lamp.params.emissive_intensity, 2)
    assert.equal(sent.payload.materials.Leaf.alpha_mode, 'clip')
    const thumb = server.uploadBytes.get(sent.payload.thumbnail_upload_id)
    assert.deepEqual(pngSize(thumb), { width: 256, height: 256 })
    const stats = await lumaStats(page, thumb)
    assert.ok(stats.bright > 0.01 && stats.bright < 0.99, `the thumbnail shows the model (${(stats.bright * 100).toFixed(1)}% bright)`)
    if (process.env.SCENE_E2E_SHOTS) await writeFile(`${process.env.SCENE_E2E_SHOTS}/glb-import-thumbnail.png`, thumb)
    const rev = server.imports.get(sent.operation_id).content_revision_id
    await waitFor(() => server.scene.objects.some((o) => o.model?.content_revision_id === rev), 'the lantern goes in')
    await saved(page)
    const lantern = server.scene.objects.find((o) => o.model?.content_revision_id === rev)
    assert.deepEqual(lantern.material_slots, sent.payload.materials, 'it goes in with its materials')

    // AC-9: the property panel says where it came from, and has no parameters or code.
    await page.getByRole('treeitem', { name: /lantern/ }).click()
    const source = page.locator('.cc-scene-import-source')
    await source.getByText('lantern.glb').waitFor()
    await source.getByText('Lantern by QA, CC0').waitFor()
    assert.equal(await source.getByRole('link', { name: 'https://example.com/lantern' }).count(), 1)
    assert.equal(await page.getByRole('button', { name: '编辑代码' }).count(), 0)

    // One undo takes it out; redo puts it back.
    const before = server.commands.length
    await focusEditor(page)
    await page.keyboard.press(`${modKey}+KeyZ`)
    await waitFor(() => !server.scene.objects.some((o) => o.id === lantern.id), 'undo the import')
    await saved(page)
    await page.keyboard.press(`${modKey}+Shift+KeyZ`)
    await waitFor(() => server.scene.objects.some((o) => o.id === lantern.id), 'redo it')
    assert.equal(server.commands.length, before + 2)
    await saved(page)

    // The material preview: the glow and the holes each change the picture.
    const slotsWith = (edit) => {
      const slots = structuredClone(sent.payload.materials)
      edit(slots)
      return [{ op: 'update_objects', updates: [{ object_id: lantern.id, material_slots: slots }] }]
    }
    const unlit = (s) => delete s.Lamp.maps.emissive
    const whole = (s) => {
      s.Leaf.alpha_mode = 'opaque'
      delete s.Leaf.alpha_cutoff
    }
    await page.getByRole('treeitem', { name: /lantern/ }).click()
    await focusEditor(page)
    await page.keyboard.press('Period')
    await shading(page, '材质预览')
    const { box } = await viewportCenter(page)
    const preview = {}
    for (const [name, edit] of [['imported', () => {}], ['no-glow', unlit], ['no-holes', whole], ['back', () => {}]]) {
      await change(page, server, slotsWith(edit))
      preview[name] = await settledShot(page, box)
      if (process.env.SCENE_E2E_SHOTS) await writeFile(`${process.env.SCENE_E2E_SHOTS}/glb-import-preview-${name}.png`, preview[name])
    }
    for (const name of ['no-glow', 'no-holes']) {
      const diff = await pixelDiff(page, preview.imported, preview[name], 24)
      assert.ok(diff > 0.002, `material preview: ${name} differs (${(diff * 100).toFixed(2)}%)`)
    }
    assert.ok((await pixelDiff(page, preview.imported, preview.back, 24)) < 0.002, 'material preview: the same slots draw the same')
    assert.deepEqual(errors, [], errors.join('\n'))
    await context.close()

    // Behind the camera, facing the mirror: the lit export shows it only there.
    const exporter = await open(server, { context: await gpu.newContext({ viewport: { width: 1280, height: 820 } }), query: '?host=1' })
    await waitFor(() => server.claims.length > 0, 'the page claims', 10_000)
    server.external([{ op: 'update_objects', updates: [{ object_id: lantern.id, transform: { position: [-0.6, 0.02, 3.2], rotation: [0, 1, 0, 0], scale: [1, 1, 1] } }] }])
    const cam = server.scene.objects.find((o) => o.kind === 'camera').id
    const lit = {}
    for (const [i, [name, edit]] of [['imported', () => {}], ['no-glow', unlit], ['no-holes', whole]].entries()) {
      server.external(slotsWith(edit))
      const id = `csj_lantern${i}`
      server.claimable = [{ id, document_id: DOC, kind: 'export_shots', request: { camera_object_ids: [cam], passes: ['lit'], canvas_id: 'ccv_qa', scene_node_id: 'cwnode_qa' }, attempt: 0, claim_token: `tok_${id}`, lease_until: '2100-01-01T00:00:00Z', deadline: '2100-01-01T00:00:00Z' }]
      await exporter.page.evaluate(() => window.__invalidate())
      await waitFor(() => server.completes.some((c) => c.id === id), `export ${name}`, 300_000).catch((e) => {
        throw new Error(`${e.message}\n${exporter.errors.join('\n')}`)
      })
      const done = server.completes.find((c) => c.id === id).payload
      assert.equal(done.outcome, 'succeeded', JSON.stringify(done.error))
      lit[name] = server.uploadBytes.get(done.export.shots[0].images[0].upload_id)
      if (process.env.SCENE_E2E_SHOTS) await writeFile(`${process.env.SCENE_E2E_SHOTS}/glb-import-lit-${name}.png`, lit[name])
    }
    for (const name of ['no-glow', 'no-holes']) {
      const apart = await pixelDiff(exporter.page, lit.imported, lit[name], 24)
      console.log(`  mirror-board: the lantern's ${name} changes ${(apart * 100).toFixed(2)}% of the lit export`)
      assert.ok(apart > 0.002, `the mirror of the lit export: ${name} differs (${(apart * 100).toFixed(2)}%)`)
    }
    assert.deepEqual(exporter.errors, [], exporter.errors.join('\n'))
    await exporter.context.close()
  } finally {
    await gpu.close()
  }
})

// SCENE_E2E_TRACE=1: what renderPolicy puts in the world-space layer, a
// box's slot changed in turn: blend at opacity 1 stays out, as glass does;
// clip at opacity 0.5 goes in, cut but opaque.
if (process.env.SCENE_E2E_TRACE) await check('C5c1: blend at opacity 1 stays out of the world-space layer; clip at opacity 0.5 goes in', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const context = await gpu.newContext({ viewport: { width: 1280, height: 820 } })
    const server = new SceneServer()
    stock(server)
    realtimeGI(server.scene)
    const box = gid('box')
    seed(server, [
      boxOf('box', 5, { position: [0, 0, 0] }, { width: 1, height: 1, depth: 1 }, principledSlot({})),
      boxOf('other', 6, { position: [2, 0, 0] }, { width: 1, height: 1, depth: 1 }, principledSlot({})),
    ])
    const { page, errors } = await open(server, { context })
    await shading(page, '最终渲染')
    await traceReady(page, 'two boxes')
    const meshes = () => page.evaluate(() => window.__sceneGPU.traceStats?.meshes)
    const opaque = await meshes()
    const veil = { maps: { base_color: map('ccr_veil') }, mapping: { kind: 'triplanar', size_m: 1, rotation_deg: 0, normal_strength: 1 } }
    const turn = async (what, slot, want) => {
      server.external(setSlot(box, slot))
      await page.evaluate(() => window.__invalidate())
      await waitFor(async () => (await meshes()) === want, `${what}: ${want} meshes traced`, 30_000)
    }
    await turn('blend at opacity 1', principledSlot({ opacity: 1 }, { ...veil, alpha_mode: 'blend' }), opaque - 1)
    await turn('clip at opacity 0.5', principledSlot({ opacity: 0.5 }, { ...veil, alpha_mode: 'clip' }), opaque)
    await turn('opaque glass', principledSlot({ transmission: 1 }), opaque - 1)
    await turn('opaque again', principledSlot({}), opaque)
    assert.deepEqual(errors, [], errors.join('\n'))
    await context.close()
  } finally {
    await gpu.close()
  }
})

// SCENE_E2E_TRACE=1: thin-wall's window shut by a solid board outside, six
// black clip cards with lined-up holes inside it: a ray through the holes
// runs out of its goes past the cut faces (CUT_RETRIES) and takes the last
// card it hit as solid, a shadow ray as blocked. The probes' light, and the
// picture with the floor polished to show its reflections, are no brighter
// than with the board alone; with the goes run out taken as no hit (gpu.ts
// traceCutsLeak) the sky shows through.
if (process.env.SCENE_E2E_TRACE) await check('C5c1: six clip cards before a solid board: reflections, probes and shadow rays do not leak past them', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const holes = principledSlot({ color: '#c8b070' }, { maps: { base_color: map('ccr_holes') }, mapping: { kind: 'triplanar', size_m: 1.2, rotation_deg: 0, normal_strength: 1 }, alpha_mode: 'clip' })
    const look = async (cards, leak) => {
      const context = await gpu.newContext({ viewport: { width: 1280, height: 820 } })
      if (leak) await context.addInitScript(() => { window.__sceneGPUHooks = { ...window.__sceneGPUHooks, traceCutsLeak: true } })
      const server = new SceneServer()
      stock(server)
      referenceScene(server, 'thin-wall', (scene) => {
        realtimeGI(scene)
        scene.objects.find((o) => o.name === 'floor').material_slots = { main: principledSlot({ color: '#c8c8c4', roughness: 0.05 }) }
        scene.objects.push(boxOf('board', 40, { position: [-2.04, 0.7, 0] }, { width: 0.02, height: 1.8, depth: 1.8 }, principledSlot({ color: '#f0f0ec' })))
        if (cards) for (let i = 0; i < 6; i++) scene.objects.push(boxOf(`card${i}`, 41 + i, { position: [-1.96 + i * 0.05, 1.0, 0] }, { width: 0.01, height: 1.2, depth: 1.2 }, holes))
      })
      const { page, errors } = await open(server, { context })
      await shading(page, '最终渲染')
      await traceReady(page, 'thin-wall', 60_000)
      if (cards) await mapsReady(page, 'thin-wall')
      await waitFor(async () => (await page.evaluate(() => window.__sceneGPU.probeStats))?.drawn === true, 'the probes taken up', 60_000)
      await page.getByRole('treeitem', { name: 'shot' }).click()
      await page.keyboard.press('Digit0')
      await viewportStill(page, 'thin-wall through its camera')
      // The debug count: rays through the camera that ran out of goes (with the leak hook those hit nothing, and are not counted).
      const { exhausted } = await page.evaluate(() => window.__sceneGPU.traceHits(320))
      const view = await page.evaluate(() => window.__sceneGPU.probeView(384))
      const lumas = view.lumas.filter((l) => l >= 0)
      const probes = lumas.reduce((a, b) => a + b, 0) / lumas.length
      const { box } = await viewportCenter(page)
      const png = await settledShot(page, box)
      const picture = await meanOf(page, png)
      if (process.env.SCENE_E2E_SHOTS) await writeFile(`${process.env.SCENE_E2E_SHOTS}/c5c1-cards-${cards ? (leak ? 'leak' : 'cards') : 'board'}.png`, png)
      assert.deepEqual(errors, [], errors.join('\n'))
      await context.close()
      return { probes, picture, exhausted }
    }
    const board = await look(false, false)
    const cards = await look(true, false)
    const leak = await look(true, true)
    for (const [name, r] of Object.entries({ board, cards, leak })) console.log(`  ${name}: probes ${r.probes.toFixed(4)}, picture ${r.picture.toFixed(2)}, ${r.exhausted} camera rays out of goes`)
    assert.equal(board.exhausted, 0, 'no cards, no ray out of goes')
    assert.ok(cards.exhausted > 100, `rays through the lined-up holes run out of goes: ${cards.exhausted}`)
    // Black cards inside the shut window can only take light away.
    assert.ok(cards.probes <= board.probes && cards.picture <= board.picture + 1, 'the cards let in no light past the board')
    assert.ok(leak.probes >= cards.probes * 1.3 && leak.picture >= cards.picture + 5, 'with the goes run out taken as no hit, the sky shows through: the check sees a leak')
  } finally {
    await gpu.close()
  }
})

// SCENE_E2E_TRACE=1: S1's checks on this machine's GPU. The layer is off,
// and says why, in compatibility mode (the WebGL2 backend), on a device
// short of what it needs (a compatibility-level one, or one the e2e calls
// unsupported) and with the developer switch (S1 tasks 3.1).
if (process.env.SCENE_E2E_TRACE) await check('trace: AC-S1-6, the layer is off, and says why, where it cannot or should not be built', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    for (const [hooks, reason] of [['forceWebGL', 'compatibility'], ['forceCompatibility', 'device'], ['traceUnsupported', 'device'], ['traceOff', 'disabled']]) {
      const context = await gpu.newContext({ viewport: { width: 1280, height: 820 } })
      const server = new SceneServer()
      referenceScene(server, 'mirror-board', realtimeGI)
      const { page, errors } = await open(server, { context, query: `?gpu=${hooks}` })
      await shading(page, '最终渲染')
      await waitFor(async () => (await page.evaluate(() => window.__sceneGPU.traceStats?.state)) === 'off', `${hooks}: off`, 30_000)
      assert.equal(await page.evaluate(() => window.__sceneGPU.traceStats.reason), reason, `${hooks}: why`)
      assert.equal(await traceDepth(page), null, `${hooks}: nothing to trace`)
      assert.deepEqual(errors, [], `${hooks}: ${errors.join('\n')}`)
      await context.close()
    }
  } finally {
    await gpu.close()
  }
})

// SCENE_E2E_TRACE=1: S1's checks on this machine's GPU. AC-S1-5 (run whenever
// three-mesh-bvh is upgraded): in each scene the layer is judged on, a
// primary ray a pixel hits where the raster draws a traced surface, at the
// same distance; in the mirror board again after a move, an addition, a
// removal and two material changes.
if (process.env.SCENE_E2E_TRACE) await check('trace: AC-S1-5, primary rays through the layer hit what the raster draws, before and after edits', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    for (const name of giBaselineNames) {
      const context = await gpu.newContext({ viewport: { width: 1280, height: 820 } })
      const server = new SceneServer()
      referenceScene(server, name, realtimeGI)
      const { page, errors } = await open(server, { context })
      await shading(page, '最终渲染')
      await traceReady(page, name)
      const first = await depthAfter(page, `${name}: as opened`, () => true)
      console.log(`  ${name}: ${first.meshes} meshes, ${first.hits} pixels drawn, ${first.mismatched} apart, at most ${first.worst.toExponential(2)} m`)
      // The control: a centimetre added to every ray is seen nearly everywhere.
      const control = await traceDepth(page, 0.01)
      assert.ok(control.mismatched > control.hits * 0.9, `${name}: the check sees a centimetre (${control.mismatched} of ${control.hits})`)
      if (name === 'mirror-board') {
        const edit = async (what, ops, want) => {
          server.external(ops)
          await page.evaluate(() => window.__invalidate())
          const d = await depthAfter(page, `${name}: ${what}`, want)
          console.log(`  ${name} ${what}: ${d.meshes} meshes, ${d.hits} pixels drawn, ${d.mismatched} apart, at most ${d.worst.toExponential(2)} m`)
          return d
        }
        const red = 'sobj_redblock0000000000000'
        const moved = await edit('moved', [{ op: 'update_objects', updates: [{ object_id: red, transform: { ...server.object(red).transform, position: [-0.3, 0.02, 1.4] } }] }], (d) => d.sum !== first.sum)
        const box = objectID('tracebox')
        const added = await edit('added', [{ op: 'add_objects', objects: [{ ...boxObject(box, '加的方块', 0.6, 20), transform: { ...identity(), position: [0.6, 0.5, 0.8] } }] }], (d) => d.meshes === moved.meshes + 1)
        const removed = await edit('removed', [{ op: 'remove_objects', object_ids: ['sobj_ball00000000000000000'] }], (d) => d.meshes === added.meshes - 1)
        await edit('restyled', [{ op: 'update_objects', updates: [{ object_id: 'sobj_greenblock00000000000', material_slots: { main: { preset: 'wood@1', params: {} } } }] }], (d) => d.meshes === removed.meshes)
        // Glass is drawn as see-through: out of the layer and out of the raster's half alike.
        await edit('made glass', [{ op: 'update_objects', updates: [{ object_id: 'sobj_column000000000000000', material_slots: { main: { preset: 'principled@1', params: { color: '#ffffff', transmission: 1, roughness: 0 } } } }] }], (d) => d.meshes === removed.meshes - 1)
      }
      assert.deepEqual(errors, [], `${name}: ${errors.join('\n')}`)
      await context.close()
    }
  } finally {
    await gpu.close()
  }
})

/**
 * The hidden fixture in Google Chrome started off screen and spoken to over the DevTools protocol, as the R1 check
 * does: evaluate runs an expression in it, background puts a blank tab in front of it, errors collects what its
 * console reports as errors and what it throws.
 */
async function hiddenTab(port) {
  const chromePath = process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  const profile = mkdtempSync(join(tmpdir(), 'scene-hidden-'))
  const chrome = spawn(chromePath, [`--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--window-position=-2400,-2400', '--window-size=1200,800', `${base}/.scene-hidden-qa.html`], { stdio: 'ignore' })
  const devtools = `http://127.0.0.1:${port}`
  const close = async () => {
    chrome.kill()
    await sleep(500)
    await rm(profile, { recursive: true, force: true })
  }
  try {
    let target
    for (let i = 0; i < 100 && !target; i++) {
      await sleep(200)
      target = await fetch(`${devtools}/json`).then((r) => r.json()).then((list) => list.find((t) => t.type === 'page' && t.url.includes('.scene-hidden-qa.html'))).catch(() => null)
    }
    assert.ok(target, 'the fixture tab')
    const ws = new WebSocket(target.webSocketDebuggerUrl)
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
    let id = 0
    const pending = new Map()
    const errors = []
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data)
      if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id) }
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') errors.push(msg.params.args.map((a) => a.value ?? a.description ?? '').join(' '))
      if (msg.method === 'Runtime.exceptionThrown') errors.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text)
    }
    ws.send(JSON.stringify({ id: ++id, method: 'Runtime.enable' }))
    const evaluate = (expression, timeoutMs = 300_000) => new Promise((resolve, reject) => {
      const n = ++id
      const timer = setTimeout(() => { pending.delete(n); reject(new Error(`timed out after ${timeoutMs} ms: ${expression.slice(0, 60)}`)) }, timeoutMs)
      pending.set(n, (msg) => {
        clearTimeout(timer)
        if (msg.error) reject(new Error(`CDP: ${msg.error.message}`))
        else if (msg.result?.exceptionDetails) reject(new Error(msg.result.exceptionDetails.exception?.description ?? 'evaluate failed'))
        else resolve(msg.result?.result?.value)
      })
      ws.send(JSON.stringify({ id: n, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }))
    })
    await waitFor(async () => (await evaluate('!!window.__ready')) === true, 'the fixture loaded', 30_000)
    const background = async () => {
      await fetch(`${devtools}/json/new?about:blank`, { method: 'PUT' })
      await waitFor(async () => (await evaluate('document.visibilityState')) === 'hidden', 'the tab went into the background', 10_000)
    }
    return { evaluate, background, close, errors }
  } catch (e) {
    await close()
    throw e
  }
}

// SCENE_E2E_TRACE=1 (needs Google Chrome, as SCENE_E2E_HIDDEN does): AC-S1-4.
// mirror-board in real-time GI with two more cameras, exported twice in a row
// in a hidden tab as the default export takes them: clay and line art, then
// lit, which waits for the layer. Then twice with the layer off, for the
// pipeline's own repeatability (R2 AC-R2-5).
if (process.env.SCENE_E2E_TRACE) await check('trace: AC-S1-4, two exports in a hidden tab with the layer are the same pixel for pixel', async () => {
  const tab = await hiddenTab(9335)
  try {
    const server = new SceneServer()
    referenceScene(server, 'mirror-board', realtimeGI)
    const scene = server.scene
    const shot = scene.objects.find((o) => o.kind === 'camera')
    for (const [i, dx] of [[1, -1], [2, 1]]) scene.objects.push({ ...structuredClone(shot), id: `sobj_cam${String(i).padStart(18, '0')}`, name: `cam${i}`, order: 100 + i, transform: { ...shot.transform, position: [shot.transform.position[0] + dx, shot.transform.position[1], shot.transform.position[2]] } })
    const doc = { scene, models: {}, revision: '1' }
    const plan = { cameraObjectIDs: scene.objects.filter((o) => o.kind === 'camera').map((o) => o.id), passes: ['clay', 'line', 'lit'] }
    await tab.background()
    const runs = {}
    let probed = 0
    for (const off of [false, true]) {
      await tab.evaluate(`window.__sceneGPU.traceOff = ${off}`)
      for (const n of [1, 2]) {
        const keep = `${off ? 'off' : 'on'}${n}`
        const started = Date.now()
        const was = await tab.evaluate('window.__sceneGPU.picturesWithProbes')
        runs[keep] = await tab.evaluate(`window.__export(${JSON.stringify(doc)}, ${JSON.stringify(plan)}, ${JSON.stringify(keep)})`, 900_000)
        if (!off) probed += (await tab.evaluate('window.__sceneGPU.picturesWithProbes')) - was
        console.log(`  ${keep}: ${runs[keep].length} images in ${Date.now() - started} ms`)
      }
    }
    assert.equal(await tab.evaluate('document.visibilityState'), 'hidden', 'still in the background')
    const lit = (r) => r.filter((i) => i.pass === 'lit')
    const differ = async (a, b) => {
      const diffs = await tab.evaluate(`window.__differ(${JSON.stringify(a)}, ${JSON.stringify(b)})`)
      const apart = diffs.map((d, i) => ({ ...runs[a][i], ...d })).filter((d) => d.max > 0)
      console.log(`  ${a} / ${b}: ${apart.length} of ${diffs.length} images apart${apart.map((d) => `; ${d.pass} ${d.camera.slice(-4)} at most ${d.max}, ${(d.over * 100).toFixed(4)}% by more than 8`).join('')}`)
      return diffs
    }
    const [on, off] = [await differ('on1', 'on2'), await differ('off1', 'off2')]
    // Clay and line art are the workbench's, the layer or not (R2 tasks 7.4).
    for (const r of ['on2', 'off1', 'off2']) assert.deepEqual(runs[r].filter((i) => i.pass !== 'lit'), runs.on1.filter((i) => i.pass !== 'lit'), `${r}: clay and line art as the first time`)
    // The mirror shows the blocks behind the camera only with the layer: it was in the pictures.
    assert.ok(lit(runs.on1).every((i, k) => i.hash !== lit(runs.off1)[k].hash), 'lit with the layer is not lit without it')
    off.forEach((d, i) => assert.ok(d.max <= 1 || d.over <= 0.0001, `without the layer, image ${i}: largest difference ${d.max}`))
    assert.deepEqual(runs.on2, runs.on1, `with the layer, twice the same pixel for pixel (largest difference ${Math.max(...on.map((d) => d.max))})`)
    // AC-S2-4: the probes in those lit pictures, and cornell's three cameras likewise, lit alone.
    assert.equal(probed, lit(runs.on1).length * 2, `every lit picture with the layer drew the probes: ${probed}`)
    const cornell = new SceneServer()
    referenceScene(cornell, 'cornell', realtimeGI)
    const cshot = cornell.scene.objects.find((o) => o.kind === 'camera')
    for (const [i, dx] of [[1, -0.8], [2, 0.8]]) cornell.scene.objects.push({ ...structuredClone(cshot), id: `sobj_cam${String(i).padStart(18, '0')}`, name: `cam${i}`, order: 100 + i, transform: { ...cshot.transform, position: [cshot.transform.position[0] + dx, cshot.transform.position[1], cshot.transform.position[2]] } })
    const cdoc = { scene: cornell.scene, models: {}, revision: '1' }
    const cplan = { cameraObjectIDs: cornell.scene.objects.filter((o) => o.kind === 'camera').map((o) => o.id), passes: ['lit'] }
    await tab.evaluate('window.__sceneGPU.traceOff = false')
    const before = await tab.evaluate('window.__sceneGPU.picturesWithProbes')
    for (const n of [1, 2]) runs[`cornell${n}`] = await tab.evaluate(`window.__export(${JSON.stringify(cdoc)}, ${JSON.stringify(cplan)}, "cornell${n}")`, 900_000)
    const cdiff = await differ('cornell1', 'cornell2')
    assert.equal(await tab.evaluate('window.__sceneGPU.picturesWithProbes') - before, 6, 'cornell: every picture drew the probes')
    assert.deepEqual(runs.cornell2, runs.cornell1, `cornell, twice the same pixel for pixel (largest difference ${Math.max(...cdiff.map((d) => d.max))})`)
    assert.equal(await tab.evaluate('document.visibilityState'), 'hidden', 'still in the background')
    assert.deepEqual(tab.errors, [], tab.errors.join('\n'))
  } finally {
    await tab.close()
  }
})

// SCENE_E2E_TRACE=1: builds held 30 s, past the 15 s an export waits for the
// layer: the editor's lit export fails with the reason and places and
// uploads nothing (S1 tasks 6.1).
if (process.env.SCENE_E2E_TRACE) await check('trace: 6.1, an export the layer is not ready for in time says so and places nothing', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const context = await gpu.newContext({ viewport: { width: 1280, height: 820 } })
    const server = new SceneServer()
    referenceScene(server, 'mirror-board', realtimeGI)
    const { page, errors } = await open(server, { context, query: '?export=1&gpu=traceDelayMs:30000' })
    // The rendered view, so the export takes lit too (exportShots.ts defaultPasses).
    await shading(page, '最终渲染')
    await page.getByRole('button', { name: '导出' }).first().click()
    const dialog = page.getByRole('dialog', { name: '导出分镜' })
    await dialog.waitFor()
    const started = Date.now()
    await dialog.getByRole('button', { name: '导出' }).click()
    await page.getByText('屏幕外的光照与反射还在准备，请稍后重试').waitFor({ timeout: 120_000 })
    console.log(`  failed after ${Date.now() - started} ms`)
    assert.equal(server.exports.length, 0, 'nothing placed')
    assert.equal(server.uploads.size, 0, 'nothing uploaded')
    assert.deepEqual(errors, [], errors.join('\n'))
    await context.close()
  } finally {
    await gpu.close()
  }
})

// SCENE_E2E_TRACE=1: the render tab's note beside the backend follows the
// viewport's layer (S1 design「降级与提示」, tasks 7.1, AC-S1-6). Ready in
// full: no note, and the renderer's description says what is outside the
// picture shows in the reflections. Where it is not, each of the five notes.
// Every time an edit and a lit export go through, save while the layer is
// preparing, where the export waits for it and fails (6.1).
if (process.env.SCENE_E2E_TRACE) await check('trace: 7.1, the render tab says what the layer does; edits and exports go on', async () => {
  // S2's words (S2 design「提示文字」): the light as well as the reflections, but the proxies the reflections' alone.
  const notes = ['兼容模式：未绘制屏幕外的光照与反射', '当前设备不支持屏幕外的光照与反射', '正在准备屏幕外的光照与反射', '场景较大：屏幕外的反射使用简化几何', '场景过大：未绘制屏幕外的光照与反射']
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    for (const [hooks, note] of [['full', null], ['forceWebGL', notes[0]], ['forceCompatibility', notes[1]], ['traceUnsupported', notes[1]], ['traceDelayMs:120000', notes[2]], ['proxy', notes[3]], ['traceBudget:4096', notes[4]]]) {
      const context = await gpu.newContext({ viewport: { width: 1280, height: 820 } })
      const server = new SceneServer()
      referenceScene(server, 'mirror-board', realtimeGI)
      const { page, errors } = await open(server, { context, query: hooks === 'full' || hooks === 'proxy' ? '?export=1' : `?export=1&gpu=${hooks}` })
      await shading(page, '最终渲染')
      await page.getByRole('tablist', { name: '属性' }).getByRole('tab', { name: '渲染', exact: true }).click()
      const panel = page.getByRole('tabpanel', { name: '渲染' })
      if (hooks === 'full' || hooks === 'proxy') {
        await traceReady(page, hooks)
        // Ready, the probes warm in the background, the note saying it prepares meanwhile; then none.
        await waitFor(async () => (await page.evaluate(() => window.__sceneGPU.probeStats))?.drawn === true, `${hooks}: the probes taken up`, 60_000)
        await panel.getByText(notes[2]).waitFor({ state: 'detached', timeout: 10_000 })
      }
      if (hooks === 'full') await panel.getByText('画面外的物体也会出现在反射里，也会把光反弹进画面', { exact: false }).waitFor({ timeout: 10_000 })
      if (hooks === 'proxy') {
        // As 3.5: the budget pressed to the original's size takes the layer to the proxies.
        await page.evaluate(() => { window.__sceneGPU.traceBudget = window.__sceneGPU.traceStats.original.bytes })
        await page.evaluate(() => window.__sceneGPU.redrawViewport(1))
      }
      if (note) await panel.getByText(note).waitFor({ timeout: 60_000 })
      for (const other of notes.filter((n) => n !== note)) assert.equal(await panel.getByText(other).count(), 0, `${hooks}: not 「${other}」`)
      await addBox(page, server)
      if (note !== notes[2]) {
        await page.getByRole('button', { name: '导出' }).first().click()
        const dialog = page.getByRole('dialog', { name: '导出分镜' })
        await dialog.waitFor()
        await dialog.getByRole('button', { name: '导出' }).click()
        await waitFor(() => server.exports.length === 1, `${hooks}: export submitted`, 180_000)
        assert.ok(server.exports[0].payload.shots[0].images.some((i) => i.pass === 'lit'), `${hooks}: lit exported`)
      }
      console.log(`  ${hooks}: ${note ?? 'no note'}`)
      assert.deepEqual(errors, [], `${hooks}: ${errors.join('\n')}`)
      await context.close()
    }
  } finally {
    await gpu.close()
  }
})

/**
 * In every page of the context: each stats the viewport's layer writes, with when (base.ts sync), in
 * window.__traceLog, and the long tasks in window.__longTasks.
 */
const traceLogging = (context) => context.addInitScript(() => {
  window.__traceLog = []
  window.__longTasks = []
  new PerformanceObserver((list) => window.__longTasks.push(...list.getEntries().map((e) => ({ at: e.startTime, ms: e.duration })))).observe({ type: 'longtask', buffered: true })
  // gpu.ts puts its hooks on the page as it loads: their traceStats from then on through a setter.
  let hooks
  Object.defineProperty(window, '__sceneGPU', {
    configurable: true,
    get: () => hooks,
    set(h) {
      hooks = h
      let stats = null
      Object.defineProperty(h, 'traceStats', { configurable: true, get: () => stats, set: (v) => { stats = v; window.__traceLog.push({ at: performance.now(), ...v }) } })
    },
  })
})

/** The editor's view of the hall from its camera, in a display (the rendered view unless said), with selected selected (editor space is Z up). */
const hallView = (selected, display = 'rendered') => ({ camera: { position: [0, -9, 1.6], target: [0, 0, 0.6], ortho: false, zoom: 1 }, selection: { selected, active: selected[0] ?? null }, tool: 'box', toolbar: true, sidebar: true, history: false, display })

/** The mirror in the hall camera's 2K lit picture (2048 × 1365), with some wall about it. */
const hallMirror = { x: 1000, y: 120, width: 680, height: 400 }

/** The layer's log from the page: entries since `from`, the long tasks too. */
const traceLog = (page, from = 0) => page.evaluate((from) => ({ log: window.__traceLog.slice(from), longTasks: window.__longTasks, now: performance.now() }), from)

/** Waits till every model is in, where nothing says so but the drawing: the viewport's triangles a frame still for 3 s. */
async function trianglesStill(page, what) {
  let last = -1
  let since = Date.now()
  await waitFor(async () => {
    const t = (await page.evaluate(() => window.__sceneGPU.lastFrame))?.triangles ?? -1
    if (t !== last) [last, since] = [t, Date.now()]
    return Date.now() - since > 3000
  }, `${what}: every model in`, 300_000)
}

/** Waits till the layer is ready with meshes meshes and nothing pending. */
async function hallReady(page, meshes, what, timeout = 300_000) {
  let last = null
  await waitFor(async () => {
    last = await page.evaluate(() => window.__sceneGPU.traceStats)
    return last?.state === 'ready' && last.meshes === meshes && last.pending === 0 && last.layer === last.target
  }, `${what}: ready with ${meshes} meshes`, timeout).catch((e) => {
    e.message += ` ${JSON.stringify(last)}`
    throw e
  })
}

/** S0's hall (scene-stress.mjs hallScene) on the mock server in the real-time GI, its floor in place of the ground. */
function hallSeed(server, hall) {
  stressSeed(server, hall)
  server.scene.objects = server.scene.objects.filter((o) => o.id !== 'sobj_ground')
  server.scene.render = { ...server.scene.render, engine: 'realtime_gi' }
}

// SCENE_E2E_TRACE=1: S0's hall in the editor (S1 tasks 8.1): 20 million
// triangles in 67 models under 2000 instances, a mirror turned to the knot.
// It opens from its camera in the rendered view, and its layer gets ready
// in the real-time GI with every mesh in it. Primary rays against the raster
// at 640 pixels across: the knots' tubes, a few centimetres thick, are under
// a pixel across the hall, where a ray and the raster's sample can part, so
// the share apart is kept for the record and only held to 0.1%.
if (process.env.SCENE_E2E_TRACE) await check('trace: 8.1, S0’s hall opens in the editor and its layer gets ready', async () => {
  const hall = await hallScene()
  const meshes = hall.objects.filter((o) => o.kind === 'model_instance' || o.kind === 'primitive').length
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const context = await gpu.newContext({ viewport: { width: 1280, height: 820 } })
    await context.addInitScript(([key, view]) => localStorage.setItem(key, JSON.stringify(view)), [`creative-scene-view:qa-account:${DOC}`, hallView([])])
    const server = new SceneServer()
    hallSeed(server, hall)
    const started = Date.now()
    const { page, errors } = await open(server, { context })
    await hallReady(page, meshes, 'the hall')
    const readyMs = Date.now() - started
    const stats = await page.evaluate(() => window.__sceneGPU.traceStats)
    const d = await page.evaluate(() => window.__sceneGPU.traceDepth(640))
    console.log(`  the hall: ${meshes} meshes ready ${readyMs} ms from opening, tier ${stats.tier}, ${(stats.bytes / 2 ** 20).toFixed(0)} MiB, ${stats.built} segments built; ${d.mismatched} of ${d.hits} pixels apart (${((d.mismatched / (d.width * d.height)) * 100).toFixed(3)}%)`)
    await viewportStill(page, 'the hall', 300_000)
    await shot(page, 'trace-hall')
    assert.equal(d.meshes, meshes, 'every mesh traced')
    assert.deepEqual([stats.tier, stats.layer], ['full', 'original'], 'tier 1: the reflections trace the original (AC-S1-9)')
    assert.ok(d.mismatched <= d.width * d.height * 1e-3, `${d.mismatched} pixels apart`)
    assert.deepEqual(errors, [], errors.join('\n'))
    await context.close()
  } finally {
    await gpu.close()
  }
})

// SCENE_E2E_TRACE_DIAG=lit,unshadowed,albedo,… with SCENE_E2E_SHOTS: S0's
// hall from its camera, the reflections' hits shaded each way asked
// (gpuTestHooks.traceShade, the export's device too): a picture of the
// viewport and the 2K lit export each, the mirror cut out of the export
// (hallMirror). Where a defect in the mirror comes from.
if (process.env.SCENE_E2E_TRACE_DIAG) await check('trace diag: the hall’s mirror, its hits shaded each way asked', async () => {
  const hall = await hallScene()
  const meshes = hall.objects.filter((o) => o.kind === 'model_instance' || o.kind === 'primitive').length
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    for (const mode of process.env.SCENE_E2E_TRACE_DIAG.split(',')) {
      const context = await gpu.newContext({ viewport: { width: 1280, height: 820 } })
      await context.addInitScript(([key, view]) => localStorage.setItem(key, JSON.stringify(view)), [`creative-scene-view:qa-account:${DOC}`, hallView([])])
      const server = new SceneServer()
      hallSeed(server, hall)
      const { page, errors } = await open(server, { context, query: `?export=1&gpu=traceShade:${mode}` })
      await hallReady(page, meshes, mode)
      await viewportStill(page, mode, 300_000)
      await shot(page, `trace-diag-${mode}`)
      await page.getByRole('button', { name: '导出' }).first().click()
      const dialog = page.getByRole('dialog', { name: '导出分镜' })
      await dialog.waitFor()
      await dialog.getByRole('button', { name: '导出' }).click()
      await waitFor(() => server.exports.length === 1, `${mode}: exported`, 600_000)
      const lit = server.uploadBytes.get(server.exports[0].payload.shots[0].images.find((i) => i.pass === 'lit').upload_id)
      const side = await sideBySide(page, lit, lit, hallMirror)
      if (process.env.SCENE_E2E_SHOTS) await writeFile(`${process.env.SCENE_E2E_SHOTS}/trace-diag-${mode}-mirror.png`, side.png)
      assert.deepEqual(errors, [], errors.join('\n'))
      await context.close()
    }
  } finally {
    await gpu.close()
  }
})

// SCENE_E2E_TRACE_PERF=1 (or a directory for trace-hall.json), this
// machine's GPU: AC-S1-8 in S0's hall, and S1-U3.
//  1. Opened in the rendered view, without the layer and then with it, each
//     in a browser context of its own, the layer built as the models come:
//     when the editor takes a click; the long tasks; the layer's longest
//     sync till it is ready; the switch's long tasks after it (S1-U2).
//  2. The layer from the whole scene: a fresh context opened in clay till
//     every model is in, then the rendered view, ready from scratch; then
//     reloaded and the same, ready from the cache in at most 3 s and in half
//     the time.
//  3. A surface grabbed and moved for a second and a half: each frame
//     uploads at most 1 MB and syncs in at most 10 ms; the longest frame at
//     most 1.5 times the median of frames orbiting with nothing moved.
//  4. A model of 300 000 triangles the hall has not got, added and removed:
//     each sync at most 50 ms; at most 64 bytes uploaded a new triangle.
//  5. Exported twice from the editor, the layer waited for: the pictures
//     the same, with the layer and without; the JS
//     heap with the viewport alone, at its peak while an export draws beside
//     it, and once the export's layer let its arrays go (S1-U3, design A5).
if (process.env.SCENE_E2E_TRACE_PERF) await check('trace perf: AC-S1-8, S0’s hall opened, opened again, a drag, an addition and a removal, two exports', async () => {
  const dir = process.env.SCENE_E2E_TRACE_PERF === '1' ? null : process.env.SCENE_E2E_TRACE_PERF
  const hall = await hallScene()
  const meshes = hall.objects.filter((o) => o.kind === 'model_instance' || o.kind === 'primitive').length
  const grabbed = hall.objects.find((o) => o.name === 'h0100x')
  const extra = await capModel()
  const gpu = await chromium.launch({ headless: true, args: metal })
  const record = { machine: machineInfo(), meshes }
  const longest = (tasks) => Math.round(Math.max(0, ...tasks.map((t) => t.ms)))
  /** The hall in a fresh browser context, in a display, the grabbed surface selected. */
  const openIn = async (display, query) => {
    const context = await gpu.newContext({ viewport: { width: 1280, height: 820 } })
    await traceLogging(context)
    await context.addInitScript(([key, view]) => localStorage.setItem(key, JSON.stringify(view)), [`creative-scene-view:qa-account:${DOC}`, hallView([grabbed.id], display)])
    const server = new SceneServer()
    hallSeed(server, hall)
    return { context, server, ...(await open(server, { context, query })) }
  }
  /** A page's numbers from the log: when every mesh was in, when ready, the longest sync and tasks before, the switch's tasks. */
  const readiness = async (page) => {
    const { log, longTasks } = await traceLog(page)
    const full = log.find((e) => e.meshes === meshes)
    const ready = log.find((e) => e.at >= full.at && e.state === 'ready' && e.meshes === meshes && e.pending === 0 && e.layer === e.target)
    const upTo = log.filter((e) => e.at <= ready.at)
    const before = longTasks.filter((t) => t.at < ready.at)
    return {
      fullAt: Math.round(full.at), readyAt: Math.round(ready.at), readyMs: Math.round(ready.at - full.at),
      // Every segment back, built or from the cache: what is left to ready is the fill.
      arrivedMs: Math.round(log.find((e) => e.built + e.cached >= ready.built + ready.cached).at - full.at),
      longestSync: Number(Math.max(...upTo.map((e) => e.syncMs)).toFixed(1)),
      longTasks: before.filter((t) => t.ms > 100).length, longestTask: longest(before),
      switchTasks: longTasks.filter((t) => t.at >= ready.at && t.at < ready.at + 3000).map((t) => Math.round(t.ms)),
      built: ready.built, cached: ready.cached, tier: ready.tier, bytes: ready.bytes,
      // The layer's buffers laid out again on the way (each a copy of what they held), and its longest syncs.
      layouts: new Set(upTo.map((e) => e.bytes)).size,
      syncs: upTo.sort((a, b) => b.syncMs - a.syncMs).slice(0, 4).map((e) => ({ at: Math.round(e.at), syncMs: Number(e.syncMs.toFixed(1)), commitMs: Number(e.commitMs.toFixed(1)) })),
    }
  }
  try {
    // 1. Opened in the rendered view, without the layer and with it.
    for (const which of ['off', 'on']) {
      const o = await openIn('rendered', which === 'off' ? '?gpu=traceOff' : '')
      const item = o.page.getByRole('treeitem').first()
      await item.click()
      await waitFor(async () => (await item.getAttribute('aria-selected')) === 'true', `${which}: a click taken`)
      const operable = Math.round(await o.page.evaluate(() => performance.now()))
      if (which === 'off') {
        await trianglesStill(o.page, 'off')
        const { longTasks, now } = await traceLog(o.page)
        record.off = { operable, loadedMs: Math.round(now - 3000), longTasks: longTasks.filter((t) => t.ms > 100).length, longestTask: longest(longTasks) }
        console.log(`  opened without the layer: a click taken at ${operable} ms, every model in by ${record.off.loadedMs} ms; ${record.off.longTasks} tasks over 100 ms, the longest ${record.off.longestTask} ms`)
      } else {
        await hallReady(o.page, meshes, 'opened')
        record.open = { operable, ...(await readiness(o.page)) }
        const r = record.open
        console.log(`  opened with the layer: a click taken at ${operable} ms; every mesh in at ${r.fullAt} ms, ready ${r.readyMs} ms later; ${r.layouts} layouts, longest sync ${r.longestSync} ms; ${r.longTasks} tasks over 100 ms, the longest ${r.longestTask} ms; the switch ${r.switchTasks.join(', ') || 'none'} ms`)
      }
      assert.deepEqual(o.errors, [], o.errors.join('\n'))
      await o.context.close()
    }

    // 2. The layer from the whole scene, from scratch and then from the cache (the workers write it after they answer).
    const { context, server, page, errors } = await openIn('solid', '?export=1')
    const fromClay = async (what) => {
      await trianglesStill(page, what)
      await shading(page, '最终渲染')
      await hallReady(page, meshes, what)
      const r = await readiness(page)
      console.log(`  ${what}: every segment back ${r.arrivedMs} ms after the rendered view, ready ${r.readyMs} ms after (tier ${r.tier}, ${(r.bytes / 2 ** 20).toFixed(0)} MiB, ${r.built} built, ${r.cached} from the cache); ${r.layouts} layouts, longest syncs ${JSON.stringify(r.syncs)}; the switch ${r.switchTasks.join(', ') || 'none'} ms`)
      return r
    }
    record.cold = await fromClay('cold')
    // Where an error came, if one did: the page's errors so far after each step.
    record.errorsAfter = { cold: errors.length }
    await sleep(3000)
    await page.reload()
    await viewportReady(page)
    record.warm = await fromClay('warm')
    record.errorsAfter.warm = errors.length
    await waitFor(async () => (await page.evaluate(() => window.__sceneGPU.compiling)) === 0, 'compiled', 120_000)
    await viewportStill(page, 'warm', 300_000)

    // 3. The selected surface grabbed and moved, against frames orbiting with nothing moved.
    const still = gaps(await orbitFrames(page, 2000)).sort((a, b) => a - b)
    const stillMedian = still[still.length >> 1]
    const { x, y } = await viewportCenter(page)
    await page.mouse.move(x, y)
    const mark = (await traceLog(page)).log.length
    await page.keyboard.press('KeyG')
    await waitFor(async () => /移动/.test(await page.locator('.cc-scene-hint').textContent()), 'grab running')
    const framing = page.evaluate(() => new Promise((resolve) => {
      const times = []
      const start = performance.now()
      const tick = (t) => {
        times.push(t)
        if (t - start < 1500) requestAnimationFrame(tick)
        else resolve(times)
      }
      requestAnimationFrame(tick)
    }))
    for (let i = 1; i <= 45; i++) await page.mouse.move(x + i * 4, y + i * 2)
    const dragGaps = gaps(await framing)
    await page.keyboard.press('Escape')
    const dragLog = (await traceLog(page, mark)).log
    record.drag = {
      frames: dragGaps.length, stillMedian: Number(stillMedian.toFixed(1)), longest: Number(Math.max(...dragGaps).toFixed(1)),
      maxUpload: Math.max(...dragLog.map((e) => e.uploaded)), longestSync: Number(Math.max(...dragLog.map((e) => e.syncMs)).toFixed(1)),
    }
    record.errorsAfter.drag = errors.length
    console.log(`  drag: ${record.drag.frames} frames, the longest ${record.drag.longest} ms against ${record.drag.stillMedian} ms still; at most ${(record.drag.maxUpload / 1024).toFixed(0)} KiB uploaded and ${record.drag.longestSync} ms syncing a frame`)

    // 4. A model the hall has not got, added and removed.
    const rev = server.seedModel({ glb: extra.glb, manifest: extra.manifest })
    const id = objectID('traceextra')
    const change = async (what, ops, want) => {
      const from = (await traceLog(page)).log.length
      server.external(ops)
      await page.evaluate(() => window.__invalidate())
      await hallReady(page, want, what)
      const { log } = await traceLog(page, from)
      return { uploaded: log.reduce((n, e) => n + e.uploaded, 0), longestSync: Number(Math.max(...log.map((e) => e.syncMs)).toFixed(1)), bytes: [log[0].bytes, log.at(-1).bytes] }
    }
    record.added = await change('added', [{ op: 'add_objects', objects: [{ id, kind: 'model_instance', name: 'extra', parent_id: null, order: 9000, transform: { ...identity(), position: [0, 0, 6] }, visible: true, locked: false, model: { content_revision_id: rev }, material_slots: {} }] }], meshes + 2)
    record.added.perTriangle = Number((record.added.uploaded / extra.manifest.triangles).toFixed(1))
    record.errorsAfter.added = errors.length
    record.removed = await change('removed', [{ op: 'remove_objects', object_ids: [id] }], meshes)
    record.errorsAfter.removed = errors.length
    console.log(`  added ${extra.manifest.triangles} triangles: ${(record.added.uploaded / 2 ** 20).toFixed(1)} MiB uploaded, ${record.added.perTriangle} B a triangle, longest sync ${record.added.longestSync} ms; removed: ${(record.removed.uploaded / 1024).toFixed(0)} KiB, longest sync ${record.removed.longestSync} ms`)

    // 5. Two exports beside the viewport, the JS heap read as they draw: its objects and the typed arrays' stores
    // (backingStorageSize, outside usedSize), where the layers' copies are.
    const cdp = await context.newCDPSession(page)
    const heap = async () => {
      const h = await cdp.send('Runtime.getHeapUsage')
      return h.usedSize + (h.backingStorageSize ?? 0)
    }
    // Garbage collected first, as the reading once an export's layer let its arrays go: the two compare.
    await cdp.send('HeapProfiler.collectGarbage')
    record.heap = { viewport: await heap(), peak: 0, drawing: 0 }
    // Then twice more without the layer, the control: each export makes its own device, the switch read as it does.
    const lit = []
    for (let n = 1; n <= 4; n++) {
      if (n === 3) await page.evaluate(() => { window.__sceneGPU.traceOff = true })
      let sampling = n <= 2
      const dropped = await page.evaluate(() => window.__sceneGPU.traceDropped)
      const sampled = (async () => {
        while (sampling) {
          record.heap.peak = Math.max(record.heap.peak, await heap())
          // Once the export's layer let its arrays go (design A5): what stays while its frames draw, garbage collected.
          if (record.heap.drawing === 0 && (await page.evaluate(() => window.__sceneGPU.traceDropped)) > dropped) {
            await cdp.send('HeapProfiler.collectGarbage')
            record.heap.drawing = await heap()
          }
          await sleep(250)
        }
      })()
      const started = Date.now()
      await page.getByRole('button', { name: '导出' }).first().click()
      const dialog = page.getByRole('dialog', { name: '导出分镜' })
      await dialog.waitFor()
      await dialog.getByRole('button', { name: '导出' }).click()
      await waitFor(() => server.exports.length === n, `export ${n} submitted`, 600_000).catch(async (e) => {
        sampling = false
        e.message += ` — the dialog: ${(await dialog.textContent().catch(() => '')).slice(-400)}; errors: ${errors.join('\n').slice(0, 1500)}`
        throw e
      })
      sampling = false
      await sampled
      const image = server.exports[n - 1].payload.shots[0].images.find((i) => i.pass === 'lit')
      lit.push(server.uploadBytes.get(image.upload_id))
      if (dir) await writeFile(`${dir}/hall-export-${n}.png`, lit.at(-1))
      console.log(`  export ${n}${n > 2 ? ' without the layer' : ''}: ${Date.now() - started} ms`)
      await dialog.getByRole('button', { name: '留在编辑器' }).click().catch(() => {})
      await dialog.waitFor({ state: 'hidden' }).catch(() => {})
    }
    record.heap = { viewport: Math.round(record.heap.viewport / 2 ** 20), peak: Math.round(record.heap.peak / 2 ** 20), drawing: Math.round(record.heap.drawing / 2 ** 20) }
    const apart = async (a, b) => ({ identical: a.equals(b), ...(await imageApart(page, a, b)) })
    record.exports = await apart(lit[0], lit[1])
    record.exportsWithout = await apart(lit[2], lit[3])
    const said = (e) => (e.identical ? 'the same bytes' : `largest difference ${e.max}, ${(e.over * 100).toFixed(4)}% of pixels off by more than 8`)
    console.log(`  two exports' lit pictures: ${said(record.exports)}; without the layer ${said(record.exportsWithout)}`)
    record.errorsAfter.exports = errors.length
    console.log(`  errors after each step: ${JSON.stringify(record.errorsAfter)}${errors.length ? `; the first: ${errors[0].slice(0, 200)}` : ''}`)
    console.log(`  JS heap and array stores: ${record.heap.viewport} MiB with the viewport alone, ${record.heap.peak} MiB at the peak of an export beside it, ${record.heap.drawing} MiB once its layer let its arrays go; the layer ${(record.cold.bytes / 2 ** 20).toFixed(0)} MiB on each device`)
    await context.close()
    if (dir) await writeFile(`${dir}/trace-hall.json`, `${JSON.stringify(record, null, 2)}\n`)
    assert.deepEqual(errors, [], errors.join('\n'))

    assert.ok(record.open.operable <= record.off.operable * 1.2 + 500, `a click taken at ${record.open.operable} ms with the layer, ${record.off.operable} ms without`)
    for (const r of [record.open, record.cold, record.warm]) assert.ok(r.longestSync <= 100, `the layer's longest sync before ready ${r.longestSync} ms`)
    assert.ok(record.warm.readyMs <= 3000 && record.warm.readyMs <= record.cold.readyMs / 2, `ready again in ${record.warm.readyMs} ms, the first time ${record.cold.readyMs} ms`)
    assert.ok(record.drag.maxUpload <= 2 ** 20 && record.drag.longestSync <= 10, `drag: ${record.drag.maxUpload} B, ${record.drag.longestSync} ms a frame`)
    assert.ok(record.drag.longest <= 1.5 * record.drag.stillMedian, `drag: the longest frame ${record.drag.longest} ms, still ${record.drag.stillMedian} ms`)
    assert.ok(record.added.longestSync <= 50 && record.removed.longestSync <= 50, `add ${record.added.longestSync} ms, remove ${record.removed.longestSync} ms`)
    assert.ok(record.added.perTriangle <= 64, `${record.added.perTriangle} B a new triangle`)
    // AC-S1-8: the same pixels, with the layer and without (the hall's mirror differed till design A11).
    assert.ok(record.exports.identical, `two exports: ${JSON.stringify(record.exports)}`)
    assert.ok(record.exportsWithout.identical, `two exports without the layer: ${JSON.stringify(record.exportsWithout)}`)
  } finally {
    await gpu.close()
  }
})

// SCENE_E2E_TRACE_PERF=1, this machine's GPU: S0's hall exported twice from
// the editor: the export's layer laid out the same both times (each
// buffer's digest as it turns ready, gpuTestHooks.traceDigests), and the
// same lit picture (AC-S1-8's last item on its own). At 2K: the hall's frame
// is its geometry's more than its pixels', and at 1K a lit picture runs past
// the 30 s an image is given at least.
// SCENE_E2E_TRACE_SCENES=mirror-board takes that reference scene instead.
if (process.env.SCENE_E2E_TRACE_PERF) await check('trace perf: S0’s hall exported twice from the editor, its layer laid out alike', async () => {
  const name = process.env.SCENE_E2E_TRACE_SCENES ?? 'hall'
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const context = await gpu.newContext({ viewport: { width: 1280, height: 820 } })
    const server = new SceneServer()
    let page
    let errors
    if (name === 'hall') {
      const hall = await hallScene()
      await context.addInitScript(([key, view]) => localStorage.setItem(key, JSON.stringify(view)), [`creative-scene-view:qa-account:${DOC}`, hallView([])])
      hallSeed(server, hall)
      ;({ page, errors } = await open(server, { context, query: '?export=1' }))
      await hallReady(page, hall.objects.filter((o) => o.kind === 'model_instance' || o.kind === 'primitive').length, 'the hall')
    } else {
      referenceScene(server, name, realtimeGI)
      ;({ page, errors } = await open(server, { context, query: '?export=1' }))
      await shading(page, '最终渲染')
      await traceReady(page, name)
    }
    await page.evaluate(() => { window.__sceneGPU.traceDigests = [] })
    const lit = []
    for (let n = 1; n <= 2; n++) {
      await page.getByRole('button', { name: '导出' }).first().click()
      const dialog = page.getByRole('dialog', { name: '导出分镜' })
      await dialog.waitFor()
      await dialog.getByRole('button', { name: '导出' }).click()
      await waitFor(() => server.exports.length === n, `export ${n} submitted`, 300_000).catch(async (e) => {
        if (process.env.SCENE_E2E_SHOTS) await page.screenshot({ path: `${process.env.SCENE_E2E_SHOTS}/trace-hall-export-${n}.png` })
        e.message += ` — the page: ${(await page.locator('.cc-scene-editor').textContent()).slice(-300)}; errors: ${errors.join('\n').slice(0, 1500)}`
        throw e
      })
      lit.push(server.uploadBytes.get(server.exports[n - 1].payload.shots[0].images.find((i) => i.pass === 'lit').upload_id))
      await dialog.getByRole('button', { name: '留在编辑器' }).click().catch(() => {})
      await dialog.waitFor({ state: 'hidden' }).catch(() => {})
    }
    const digests = await page.evaluate(() => window.__sceneGPU.traceDigests)
    const apart = { identical: lit[0].equals(lit[1]), ...(await imageApart(page, lit[0], lit[1])) }
    console.log(`  the layers: ${JSON.stringify(digests)}`)
    console.log(`  the lit pictures: ${apart.identical ? 'the same bytes' : `largest difference ${apart.max}, ${(apart.over * 100).toFixed(4)}% of pixels off by more than 8`}`)
    assert.equal(digests.length, 2, 'two exports, two layers')
    assert.deepEqual(digests[1], digests[0], 'laid out alike')
    assert.ok(apart.identical, 'the same lit picture')
    assert.deepEqual(errors, [], errors.join('\n'))
    await context.close()
  } finally {
    await gpu.close()
  }
})

/**
 * Two pictures of one size side by side in a region of them: a, b and their difference four times over (PNG); and
 * how far apart they are there, as imageApart says, with the mean channel difference.
 */
async function sideBySide(page, a, b, r) {
  const { apart, png } = await page.evaluate(async ([a, b, r]) => {
    const bitmaps = await Promise.all([a, b].map(async (src) => createImageBitmap(await (await fetch(src)).blob())))
    const [p, q] = bitmaps.map((bm) => {
      const g = new OffscreenCanvas(r.width, r.height).getContext('2d')
      g.drawImage(bm, r.x, r.y, r.width, r.height, 0, 0, r.width, r.height)
      return g.getImageData(0, 0, r.width, r.height).data
    })
    const out = new OffscreenCanvas(r.width * 3, r.height)
    const g = out.getContext('2d')
    g.drawImage(bitmaps[0], r.x, r.y, r.width, r.height, 0, 0, r.width, r.height)
    g.drawImage(bitmaps[1], r.x, r.y, r.width, r.height, r.width, 0, r.width, r.height)
    const diff = g.createImageData(r.width, r.height)
    let max = 0
    let over = 0
    let sum = 0
    for (let k = 0; k < p.length; k += 4) {
      let d = 0
      for (let c = 0; c < 3; c++) {
        const e = Math.abs(p[k + c] - q[k + c])
        diff.data[k + c] = Math.min(255, 4 * e)
        d = Math.max(d, e)
        sum += e
      }
      diff.data[k + 3] = 255
      if (d > max) max = d
      if (d > 8) over++
    }
    g.putImageData(diff, r.width * 2, 0)
    const bytes = new Uint8Array(await (await out.convertToBlob({ type: 'image/png' })).arrayBuffer())
    let s = ''
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    const pixels = p.length / 4
    return { apart: { max, over: over / pixels, mean: sum / (3 * pixels) }, png: btoa(s) }
  }, [`data:image/png;base64,${a.toString('base64')}`, `data:image/png;base64,${b.toString('base64')}`, r])
  return { apart, png: Buffer.from(png, 'base64') }
}

// SCENE_E2E_TRACE_PERF=1 (or a directory for trace-proxy.json and the side
// by side), this machine's GPU: the hall's mirror through the proxies
// (S1 tasks 8.3, AC-S1-9). Exported from the editor twice through the
// original (tier 1; the two differ already about the mirror, issue
// scene-trace-export-repeat), then with the budget pressed under the
// original's bytes and over the proxies', the viewport gone to tier 2
// first, once through the proxies. The export's own layer says which it
// traced (gpuTestHooks.traceDigests). For the owner to judge (Epic
// 「精度分档」: only where the original does not fit).
if (process.env.SCENE_E2E_TRACE_PERF) await check('trace perf: AC-S1-9, the hall’s mirror through the original and through the proxies', async () => {
  const dir = process.env.SCENE_E2E_TRACE_PERF === '1' ? null : process.env.SCENE_E2E_TRACE_PERF
  const hall = await hallScene()
  const meshes = hall.objects.filter((o) => o.kind === 'model_instance' || o.kind === 'primitive').length
  const gpu = await chromium.launch({ headless: true, args: metal })
  const stats = (page) => page.evaluate(() => window.__sceneGPU.traceStats)
  try {
    const context = await gpu.newContext({ viewport: { width: 1280, height: 820 } })
    await context.addInitScript(([key, view]) => localStorage.setItem(key, JSON.stringify(view)), [`creative-scene-view:qa-account:${DOC}`, hallView([])])
    const server = new SceneServer()
    hallSeed(server, hall)
    const { page, errors } = await open(server, { context, query: '?export=1' })
    await hallReady(page, meshes, 'the hall')
    const full = await stats(page)
    assert.deepEqual([full.tier, full.layer], ['full', 'original'], 'tier 1 traces the original')
    await page.evaluate(() => { window.__sceneGPU.traceDigests = [] })
    const lit = []
    const exportLit = async (what) => {
      const n = server.exports.length + 1
      const started = Date.now()
      await page.getByRole('button', { name: '导出' }).first().click()
      const dialog = page.getByRole('dialog', { name: '导出分镜' })
      await dialog.waitFor()
      await dialog.getByRole('button', { name: '导出' }).click()
      await waitFor(() => server.exports.length === n, `${what}: export ${n} submitted`, 600_000)
      lit.push(server.uploadBytes.get(server.exports[n - 1].payload.shots[0].images.find((i) => i.pass === 'lit').upload_id))
      await dialog.getByRole('button', { name: '留在编辑器' }).click().catch(() => {})
      await dialog.waitFor({ state: 'hidden' }).catch(() => {})
      console.log(`  ${what}: ${Date.now() - started} ms`)
    }
    await exportLit('through the original')
    await exportLit('through the original again')
    // Under the original, over the proxies: the viewport to tier 2 first, its proxies built and cached for the export's.
    await page.evaluate((bytes) => { window.__sceneGPU.traceBudget = bytes }, full.original.bytes - 1)
    await page.evaluate(() => window.__sceneGPU.redrawViewport(1))
    let last = null
    await waitFor(async () => (last = await stats(page))?.tier === 'proxy' && last.layer === 'proxy' && last.pending === 0, 'the viewport at tier 2', 600_000).catch((e) => {
      e.message += ` ${JSON.stringify(last)}`
      throw e
    })
    const proxy = last.proxy
    await exportLit('through the proxies')
    const digests = await page.evaluate(() => window.__sceneGPU.traceDigests)
    assert.deepEqual(digests.map((d) => d.layer), ['original', 'original', 'proxy'], 'each export traced as asked')
    const apart = async (a, b) => ({ identical: a.equals(b), ...(await imageApart(page, a, b)) })
    const twice = await sideBySide(page, lit[0], lit[1], hallMirror)
    const side = await sideBySide(page, lit[0], lit[2], hallMirror)
    const record = {
      machine: machineInfo(),
      bytes: { original: full.original.bytes, proxy: proxy.bytes },
      whole: { originalTwice: await apart(lit[0], lit[1]), proxyAgainstOriginal: await apart(lit[0], lit[2]) },
      mirror: { region: hallMirror, originalTwice: twice.apart, proxyAgainstOriginal: side.apart },
    }
    const said = (e) => (e.identical ? 'the same bytes' : `largest difference ${e.max}, ${(e.over * 100).toFixed(4)}% of pixels off by more than 8`)
    console.log(`  original ${(full.original.bytes / 2 ** 20).toFixed(0)} MiB, proxies ${(proxy.bytes / 2 ** 20).toFixed(0)} MiB; the original twice: ${said(record.whole.originalTwice)}, in the mirror ${said(record.mirror.originalTwice)}; the proxies against the original: ${said(record.whole.proxyAgainstOriginal)}, in the mirror ${said(record.mirror.proxyAgainstOriginal)}`)
    if (dir) {
      await writeFile(`${dir}/trace-proxy.json`, `${JSON.stringify(record, null, 2)}\n`)
      await writeFile(`${dir}/hall-proxy-mirror.png`, side.png)
      await writeFile(`${dir}/hall-original-twice-mirror.png`, twice.png)
      for (const [i, name] of ['original', 'original-again', 'proxy'].entries()) await writeFile(`${dir}/hall-proxy-${name}.png`, lit[i])
    }
    assert.ok(proxy.bytes < full.original.bytes, 'the proxies smaller')
    assert.deepEqual(errors, [], errors.join('\n'))
    await context.close()
  } finally {
    await gpu.close()
  }
})

/** The viewport's frame drawn alone and waited for, n times: the median, in ms (gpu.ts redrawViewport). */
async function frameMedian(page, n = 30) {
  const times = []
  for (let i = 0; i < n; i++) times.push(await page.evaluate(() => window.__sceneGPU.redrawViewport(1)))
  return times.sort((a, b) => a - b)[n >> 1]
}

// SCENE_E2E_TRACE_PERF=1 (or a directory for trace-frames.json), this
// machine's GPU: what the retrace adds to a viewport frame at 1536 × 1024
// (AC-S1-7, S1-U4). Each scene the layer is judged on, then S0's hall, in a
// page with the layer and a page without it in one browser: frameMedian
// three times on each, taken in turn, the median of each three. As many
// draws a frame either way. SCENE_E2E_TRACE_SCENES=hall,cornell takes just
// those.
if (process.env.SCENE_E2E_TRACE_PERF) await check('trace perf: AC-S1-7, what the retrace adds to a viewport frame', async () => {
  const dir = process.env.SCENE_E2E_TRACE_PERF === '1' ? null : process.env.SCENE_E2E_TRACE_PERF
  const hall = await hallScene()
  const gpu = await chromium.launch({ headless: true, args: metal })
  const rows = []
  try {
    // The window that gives the viewport 1536 × 1024 pixels: the panels around it keep their size.
    const probe = await open(new SceneServer(), { context: await gpu.newContext({ viewport: { width: 1280, height: 820 } }) })
    const css = await probe.page.evaluate(() => { const c = document.querySelector('.cc-scene-editor canvas'); return [c.clientWidth, c.clientHeight] })
    const size = { width: 1536 + 1280 - css[0], height: 1024 + 820 - css[1] }
    await probe.context.close()
    const scenes = process.env.SCENE_E2E_TRACE_SCENES?.split(',') ?? [...giBaselineNames, 'hall']
    for (const name of scenes) {
      const pages = {}
      for (const which of ['on', 'off']) {
        const context = await gpu.newContext({ viewport: size })
        const server = new SceneServer()
        if (name === 'hall') {
          hallSeed(server, hall)
          await context.addInitScript(([key, view]) => localStorage.setItem(key, JSON.stringify(view)), [`creative-scene-view:qa-account:${DOC}`, hallView([])])
        } else referenceScene(server, name, realtimeGI)
        pages[which] = { context, ...(await open(server, { context, query: which === 'off' ? '?gpu=traceOff' : '' })) }
        await shading(pages[which].page, '最终渲染')
      }
      const { on, off } = pages
      if (name === 'hall') await hallReady(on.page, hall.objects.filter((o) => o.kind === 'model_instance' || o.kind === 'primitive').length, 'the hall')
      else await traceReady(on.page, name)
      for (const p of [on, off]) {
        await waitFor(async () => (await p.page.evaluate(() => window.__sceneGPU.compiling)) === 0, `${name}: compiled`, 120_000)
        await viewportStill(p.page, name, 300_000)
      }
      // The hall's page without the layer has every model in too.
      if (name === 'hall') await trianglesStill(off.page, 'the hall without the layer')
      const drawn = (p) => p.page.evaluate(() => window.__sceneGPU.lastFrame)
      const pixels = await on.page.evaluate(() => { const c = document.querySelector('.cc-scene-editor canvas'); return [c.width, c.height] })
      const runs = { on: [], off: [] }
      for (let k = 0; k < 3; k++) for (const which of ['on', 'off']) runs[which].push(await frameMedian(pages[which].page))
      const [msOn, msOff] = [runs.on, runs.off].map((r) => r.sort((a, b) => a - b)[1])
      const [a, b] = [await drawn(on), await drawn(off)]
      const row = { name, pixels, on: Number(msOn.toFixed(2)), off: Number(msOff.toFixed(2)), added: Number((msOn - msOff).toFixed(2)), runs, draws: [a.draws, b.draws] }
      rows.push(row)
      console.log(`  ${name}: ${pixels.join(' × ')}, ${row.on} ms a frame with the layer, ${row.off} without: ${row.added} ms more; ${a.draws} / ${b.draws} draws`)
      assert.equal(a.draws, b.draws, `${name}: as many draws`)
      for (const p of [on, off]) {
        assert.deepEqual(p.errors, [], `${name}: ${p.errors.join('\n')}`)
        await p.context.close()
      }
    }
    if (dir) await writeFile(`${dir}/trace-frames.json`, `${JSON.stringify({ machine: machineInfo(), rows }, null, 2)}\n`)
    // The hall's 8 ms: 6 ms at first, 7.5 ms measured, the owner took it (2026-10-25, design S1-U4).
    for (const r of rows) assert.ok(r.added <= (r.name === 'hall' ? 8 : 2), `${r.name}: ${r.added} ms more a frame`)
  } finally {
    await gpu.close()
  }
})

// SCENE_E2E_TRACE_PERF=1 (or a directory for trace-export.json), this
// machine's GPU: what the layer adds to an export, for engines.ts's time
// limits (S1 tasks 6.2). Each scene the layer is judged on: the lit look
// opened first (its shaders compiled, the layer built), within lookBudgetMs;
// render_view, within viewBudgetMs; then lit at 2K from its camera,
// exported twice with the layer and twice without, the second of each timed,
// with the layer within the reference device's own estimate.
if (process.env.SCENE_E2E_TRACE_PERF) await check('trace perf: 6.2, what the layer adds to a lit export, per pixel and frame drawn; within the time limits', async () => {
  const dir = process.env.SCENE_E2E_TRACE_PERF === '1' ? null : process.env.SCENE_E2E_TRACE_PERF
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const page = await (await gpu.newContext()).newPage()
    await page.goto(`${base}/.scene-hidden-qa.html`)
    await page.waitForFunction(() => window.__ready === true)
    const { frames, lookBudgetMs, viewBudgetMs, estimate } = await page.evaluate(async () => {
      const e = await import('/src/creative-scene/render/engines.ts')
      const frames = e.drawnFrames('realtime_gi', 'export')
      return { frames, lookBudgetMs: e.lookBudgetMs, viewBudgetMs: e.viewBudgetMs, estimate: e.estimateMs('realtime_gi', 2048, 1365, frames, 'image/png', true) }
    })
    const opened = (doc) => page.evaluate(async (doc) => {
      window.__sceneGPU.traceOff = false
      const { openShooter } = await import('/src/creative-scene/host/render.ts')
      const started = performance.now()
      const shooter = await openShooter(doc.scene, {}, 'lit')
      const world = shooter.world
      shooter.close()
      return { ms: performance.now() - started, world }
    }, doc)
    const view = (doc) => page.evaluate(async (doc) => {
      const { renderView } = await import('/src/creative-scene/host/render.ts')
      const started = performance.now()
      const shot = await renderView('doc', { camera_object_id: doc.scene.objects.find((o) => o.kind === 'camera').id, mode: 'lit' }, async () => doc)
      if (!shot.ok) throw new Error(shot.message)
      return performance.now() - started
    }, doc)
    const timed = (doc, plan, off) => page.evaluate(async ([doc, plan, off]) => {
      window.__sceneGPU.traceOff = off
      const started = performance.now()
      await window.__export(doc, plan, 'timed')
      const ms = performance.now() - started
      const { width, height } = await createImageBitmap(window.__kept.timed[0])
      return { ms, pixels: width * height }
    }, [doc, plan, off])
    const rows = []
    for (const name of giBaselineNames) {
      const server = new SceneServer()
      referenceScene(server, name, realtimeGI)
      server.scene.render.resolution = '2k'
      const doc = { scene: server.scene, models: {}, revision: '1' }
      const plan = { cameraObjectIDs: [server.scene.objects.find((o) => o.kind === 'camera').id], passes: ['lit'] }
      const first = await opened(doc)
      assert.ok(first.world, `${name}: the layer drawn`)
      const viewMs = await view(doc)
      const [, on] = [await timed(doc, plan, false), await timed(doc, plan, false)]
      const [, off] = [await timed(doc, plan, true), await timed(doc, plan, true)]
      const ns = ((on.ms - off.ms) * 1e6) / (on.pixels * frames)
      rows.push({ name, openMs: Math.round(first.ms), viewMs: Math.round(viewMs), pixels: on.pixels, frames, onMs: Math.round(on.ms), offMs: Math.round(off.ms), addedNs: Number(ns.toFixed(2)) })
      console.log(`  ${name}: lit opened in ${Math.round(first.ms)} ms, render_view ${Math.round(viewMs)} ms; ${on.pixels} pixels × ${frames} frames, ${Math.round(on.ms)} ms with the layer, ${Math.round(off.ms)} ms without: ${ns.toFixed(2)} ns more a pixel and frame`)
      assert.ok(first.ms <= lookBudgetMs, `${name}: lit opened in ${Math.round(first.ms)} ms, over ${lookBudgetMs}`)
      assert.ok(viewMs <= viewBudgetMs, `${name}: render_view ${Math.round(viewMs)} ms, over ${viewBudgetMs}`)
      assert.ok(on.pixels <= 2048 * 1365 && on.ms <= estimate, `${name}: ${Math.round(on.ms)} ms with the layer, over the estimate ${Math.round(estimate)}`)
    }
    if (dir) await writeFile(`${dir}/trace-export.json`, `${JSON.stringify({ machine: machineInfo(), rows }, null, 2)}\n`)
  } finally {
    await gpu.close()
  }
})

// W5 scene-volumes ---------------------------------------------------------------------------------------------

/** A volume object as add_objects takes it, its fields left out taking their defaults. */
const volumeObject = (name, position, scale, volume = {}, order = 80) => ({ id: gid(name), kind: 'volume', name, parent_id: null, order, transform: { ...identity(), position, scale }, visible: true, locked: false, volume })

/** A document-space camera at eye looking at target, as the scene stores it (three's camera lookAt, Y up). */
function cameraAt(name, eye, target, order = 90) {
  const m = new Matrix4().lookAt(new Vector3(...eye), new Vector3(...target), new Vector3(0, 1, 0))
  const q = new Quaternion().setFromRotationMatrix(m)
  return { id: gid(name), kind: 'camera', name, parent_id: null, order, transform: { position: eye, rotation: [q.x, q.y, q.z, q.w], scale: [1, 1, 1] }, visible: true, locked: false, camera: {} }
}

const roomBox = (name, position, [width, height, depth], order) => ({ id: gid(name), kind: 'primitive', name, parent_id: null, order, transform: { ...identity(), position }, visible: true, locked: false, primitive: { builtin: 'box@1', params: { width, height, depth } } })

/**
 * AC-W5-1's room: 6 m square, 3 m high, a window 2 m wide and 1.4 m high in the +X wall with a bar 0.24 m wide
 * down its middle; the sun 35° up from +X, the camera inside on the bar's plane (z = 0) looking at the window, so
 * the bar's shadow in the beam is a band down the middle of the picture.
 */
function windowRoom(volume) {
  const scene = JSON.parse(readFileSync(new URL('fixtures/scene-reference/physical-noon.json', import.meta.url), 'utf8'))
  scene.environment.sky = completeSky({ ...scene.environment.sky, sun_mode: 'manual', sun_elevation_deg: 35, sun_azimuth_deg: 90 })
  Object.assign(scene.render, { exposure_mode: 'ambient', exposure_compensation: 0, exposure_ev100: 15 })
  scene.objects = [
    scene.objects.find((o) => o.primitive?.builtin === 'ground@1'),
    roomBox('back', [0, 0, -3], [6.4, 3, 0.2], 1),
    roomBox('front', [0, 0, 3], [6.4, 3, 0.2], 2),
    roomBox('left', [-3, 0, 0], [0.2, 3, 6], 3),
    roomBox('sill', [3, 0, 0], [0.2, 1, 6], 4),
    roomBox('lintel', [3, 2.4, 0], [0.2, 0.6, 6], 5),
    roomBox('jamba', [3, 1, -2], [0.2, 1.4, 2], 6),
    roomBox('jambb', [3, 1, 2], [0.2, 1.4, 2], 7),
    roomBox('bar', [3, 1, 0], [0.2, 1.4, 0.24], 8),
    roomBox('ceiling', [0, 3, 0], [6.4, 0.2, 6.4], 9),
    cameraAt('inside', [-2.6, 1.5, 0], [3, 0.9, 0]),
    ...(volume ? [volumeObject('room', [0, 1.5, 0], [5.8, 2.9, 5.8], volume)] : []),
  ]
  return scene
}

/** A picture's mean sRGB luma in a 7 × 7 patch at (x, y). */
function lumaAt(p, [x, y]) {
  const data = Buffer.from(p.rgba, 'base64')
  let sum = 0
  let n = 0
  for (let dy = -3; dy <= 3; dy++)
    for (let dx = -3; dx <= 3; dx++) {
      const px = Math.min(Math.max(Math.round(x) + dx, 0), p.width - 1)
      const py = Math.min(Math.max(Math.round(y) + dy, 0), p.height - 1)
      const k = (py * p.width + px) * 4
      sum += 0.2126 * data[k] + 0.7152 * data[k + 1] + 0.0722 * data[k + 2]
      n++
    }
  return sum / n
}

/** The GI fixture page on gpu (or SwiftShader), for pictures through the export's path. */
async function shooterPage(gpu) {
  const page = await (gpu ?? browser).newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e)))
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  await page.goto(`${base}/.scene-gi-qa.html`)
  await page.waitForFunction(() => window.__ready === true)
  return { page, errors }
}

/** A picture of window.__picture encoded, as the page encodes it. */
async function encodePicture(page, picture, type = 'image/png') {
  const bytes = await page.evaluate(([w, h, rgba, t]) => {
    const c = new OffscreenCanvas(w, h)
    c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(Uint8Array.from(atob(rgba), (ch) => ch.charCodeAt(0))), w, h), 0, 0)
    return c.convertToBlob({ type: t, quality: 0.9 }).then((b) => b.arrayBuffer()).then((a) => [...new Uint8Array(a)])
  }, [picture.width, picture.height, picture.rgba, type])
  return Buffer.from(bytes)
}

/** SCENE_E2E_SHOTS: a picture of window.__picture as a PNG. */
async function savePicture(page, name, picture) {
  if (process.env.SCENE_E2E_SHOTS) await writeFile(`${process.env.SCENE_E2E_SHOTS}/${name}.png`, await encodePicture(page, picture))
}

const w5Metal = () => (process.env.SCENE_E2E_W5_METAL ? chromium.launch({ headless: true, args: metal }) : null)

// AC-W5-1: the sun through the window makes a beam in the room's air, and the window's bar a dark band in it.
// Through the export's path (one workbench frame): what the volume adds where the beam is, against beside it in
// the same air, and in the bar's shadow.
await check('W5 window: a beam through the window, and the bar’s band in it', async () => {
  const gpu = await w5Metal()
  try {
    const { page, errors } = await shooterPage(gpu)
    // In the beam half a metre off the bar's plane, in the bar's shadow, and above the beam: all 1.2 m in from the window.
    const points = [[1.8, 0.84, 0.55], [1.8, 0.84, 0], [1.8, 2.3, 0.55]]
    const picture = (scene) => page.evaluate(([s, p]) => window.__picture(s, 'lit', 1024, p), [scene, points])
    const empty = await picture(windowRoom(null))
    const fogged = await picture(windowRoom({ scatter_density: 0.1, anisotropy: 0.6 }))
    await savePicture(page, `w5-window${gpu ? '-metal' : ''}`, fogged)
    const added = fogged.at.map((at) => lumaAt(fogged, at) - lumaAt(empty, at))
    const [beam, band, beside] = added
    console.log(`W5 window: luma added in the beam ${beam.toFixed(1)}, in the bar's band ${band.toFixed(1)}, beside the beam ${beside.toFixed(1)} (points at ${fogged.at.map(([x, y]) => `${x.toFixed(0)},${y.toFixed(0)}`).join(' ')})`)
    // The room's air takes the sky light too, unshadowed (Epic design 局限), so the beam stands out by about 2.5×.
    assert.ok(beam > 2 * Math.max(beside, 1), 'the beam is brighter than the air beside it')
    assert.ok(band < 0.6 * beam, 'the bar leaves a dark band in the beam')
    assert.deepEqual(errors, [])

    // The viewport through the same eye: the bar's plane is the middle column, the beam on either side of it.
    const context = await (gpu ?? browser).newContext({ viewport: { width: 1280, height: 820 } })
    const eye = [-2.6, 1.5, 0]
    const view = { camera: { position: positionToView(eye), target: positionToView([3, 0.9, 0]), ortho: false, zoom: 1 }, selection: { selected: [], active: null }, tool: 'box', toolbar: true, sidebar: true, history: false }
    await context.addInitScript(([key, v]) => localStorage.setItem(key, JSON.stringify(v)), [`creative-scene-view:qa-account:${DOC}`, view])
    const server = new SceneServer()
    referenceScene(server, 'physical-noon', (scene) => Object.assign(scene, windowRoom(null)))
    const editor = await open(server, { context })
    const { box: area } = await viewportCenter(editor.page)
    await shading(editor.page, '最终渲染')
    const settle = async () => {
      await waitFor(async () => (await editor.page.evaluate(() => window.__sceneGPU.compiling)) === 0, 'compiled', 60_000)
      await sleep(400)
      return settledShot(editor.page, area)
    }
    const before = await settle()
    server.external([{ op: 'add_objects', objects: [volumeObject('room', [0, 1.5, 0], [5.8, 2.9, 5.8], { scatter_density: 0.1, anisotropy: 0.6 })] }])
    await editor.page.evaluate(() => window.__invalidate())
    const after = await settle()
    await shot(editor.page, `w5-window-viewport${gpu ? '-metal' : ''}`)
    if (process.env.SCENE_E2E_SHOTS) for (const [n, png] of [['before', before], ['after', after]]) await writeFile(`${process.env.SCENE_E2E_SHOTS}/w5-window-viewport-${n}.png`, png)
    const rows = await editor.page.evaluate(async ([a, b]) => {
      const load = (src) => new Promise((resolve) => { const i = new Image(); i.onload = () => resolve(i); i.src = src })
      const pixels = (img) => {
        const c = document.createElement('canvas')
        c.width = img.width
        c.height = img.height
        const g = c.getContext('2d')
        g.drawImage(img, 0, 0)
        return g.getImageData(0, 0, img.width, img.height).data
      }
      const [x, y] = await Promise.all([load(a), load(b)])
      const p = pixels(x)
      const q = pixels(y)
      const w = x.width
      const luma = (d, k) => 0.2126 * d[k] + 0.7152 * d[k + 1] + 0.0722 * d[k + 2]
      // What the volume adds, averaged over 7 columns at the middle and a twentieth of the width to each side.
      const added = (row, col) => {
        let sum = 0
        for (let c = col - 3; c <= col + 3; c++) sum += luma(q, (row * w + c) * 4) - luma(p, (row * w + c) * 4)
        return sum / 7
      }
      const mid = Math.round(w / 2)
      const off = Math.round(w / 20)
      return Array.from({ length: x.height }, (_, r) => ({ band: added(r, mid), side: (added(r, mid - off) + added(r, mid + off)) / 2 }))
    }, [`data:image/png;base64,${before.toString('base64')}`, `data:image/png;base64,${after.toString('base64')}`])
    // Below the window and above the floor (half to two thirds of the way down), and the air at the top of the room
    // (the lintel and the ceiling). Medians: the volume's outline and the grid are lines a pixel thin.
    const median = (list) => [...list].sort((m, n) => m - n)[Math.floor(list.length / 2)]
    const span = (from, to) => rows.slice(Math.round(rows.length * from), Math.round(rows.length * to))
    const beamRows = span(0.5, 0.65)
    const brightest = { side: median(beamRows.map((r) => r.side)), band: median(beamRows.map((r) => r.band)) }
    const air = median(span(0, 0.15).map((r) => r.side))
    console.log(`W5 window viewport: luma added in the beam ${brightest.side.toFixed(1)}, in the bar's band there ${brightest.band.toFixed(1)}, in the air at the top ${air.toFixed(1)}`)
    assert.ok(brightest.side > 2 * Math.max(air, 1), 'the viewport: the beam is brighter than the air above it')
    assert.ok(brightest.band < 0.6 * brightest.side, 'the viewport: the bar leaves a dark band in the beam')
    assert.deepEqual(editor.errors, [])
    await context.close()
  } finally {
    await gpu?.close()
  }
})

/** A reference scene (scripts/fixtures/scene-reference) as JSON, with objects added. */
const fixtureScene = (name, ...objects) => {
  const scene = JSON.parse(readFileSync(new URL(`fixtures/scene-reference/${name}.json`, import.meta.url), 'utf8'))
  scene.objects.push(...objects)
  return scene
}

// AC-W5-2: a spot into the volume lights a cone of it; outside the cone the spot adds nothing.
await check('W5 spot: the spot lights a cone of the volume, none outside it', async () => {
  const gpu = await w5Metal()
  try {
    const { page, errors } = await shooterPage(gpu)
    // On the spot's axis, and up by the ceiling outside its 60° cone (the ray there stays outside it all the way).
    const points = [[0, 2.0, -1.0], [-1.6, 2.75, -1.5]]
    const picture = (scene) => page.evaluate(([sc, p]) => window.__picture(sc, 'lit', 1024, p), [scene, points])
    const empty = await picture(fixtureScene('cornell'))
    const fogged = await picture(fixtureScene('cornell', volumeObject('fog', [0, 1.5, -1.5], [4, 3, 3], { scatter_density: 0.15, anisotropy: 0.3 })))
    await savePicture(page, `w5-spot${gpu ? '-metal' : ''}`, fogged)
    const [inside, outside] = fogged.at.map((at) => lumaAt(fogged, at) - lumaAt(empty, at))
    console.log(`W5 spot: luma added in the cone ${inside.toFixed(1)}, outside it ${outside.toFixed(1)} (at ${fogged.at.map(([x, y]) => `${x.toFixed(0)},${y.toFixed(0)}`).join(' ')})`)
    assert.ok(inside > 10, 'the cone shows')
    assert.ok(outside < 0.2 * inside, 'outside the cone the spot adds next to nothing')
    // The real-time GI's composite draws them too, after the lighting pass that draws the spot's shadow map.
    const gi = (scene) => {
      scene.render = { ...scene.render, engine: 'realtime_gi' }
      return page.evaluate(([sc, p]) => window.__picture(sc, 'lit', 512, p), [scene, points])
    }
    const giEmpty = await gi(fixtureScene('cornell'))
    const giFogged = await gi(fixtureScene('cornell', volumeObject('fog', [0, 1.5, -1.5], [4, 3, 3], { scatter_density: 0.15, anisotropy: 0.3 })))
    await savePicture(page, `w5-spot-gi${gpu ? '-metal' : ''}`, giFogged)
    const [giInside, giOutside] = giFogged.at.map((at) => lumaAt(giFogged, at) - lumaAt(giEmpty, at))
    console.log(`W5 spot, real-time GI: luma added in the cone ${giInside.toFixed(1)}, outside it ${giOutside.toFixed(1)}`)
    assert.ok(giInside > 10 && giOutside < 0.2 * giInside, 'the real-time GI: the cone, none outside it')
    assert.deepEqual(errors, [])
  } finally {
    await gpu?.close()
  }
})

// scene-light-radius tasks 4.1 (AC-S1-10): the volumes under a casting spot whose size goes from 0 to 0.3 m and
// back, beside a volume that casts: the spot's cone in the fog shows each time, about as bright, on WebGPU and
// through the WebGL2 backend (a sized spot's map is read raw and compared by hand, its march built anew).
await check('light size: a volume lit by a spot going sized and back keeps its cone, both backends (AC-S1-10)', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const { page, errors } = await shooterPage(gpu)
    const points = [[0, 2.0, -1.0]]
    const fog = () => volumeObject('fog', [0, 1.5, -1.5], [4, 3, 3], { scatter_density: 0.15, anisotropy: 0.3, cast_shadow: true })
    const sized = (r, ...objects) => {
      const scene = fixtureScene('cornell', ...objects)
      for (const o of scene.objects) if (o.light?.type === 'spot') o.light.radius_m = r
      return scene
    }
    const off = []
    for (const webgl of [false, true]) {
      const picture = (scene) =>
        page.evaluate(async ([sc, p, gl]) => {
          window.__sceneGPU.forceWebGL = gl
          try {
            return await window.__picture(sc, 'lit', 768, p)
          } finally {
            window.__sceneGPU.forceWebGL = false
          }
        }, [scene, points, webgl])
      const backend = webgl ? 'webgl2' : 'webgpu'
      const cone = []
      for (const r of [0, 0.3, 0, 0.3]) {
        const empty = await picture(sized(r))
        const fogged = await picture(sized(r, fog()))
        cone.push(lumaAt(fogged, fogged.at[0]) - lumaAt(empty, empty.at[0]))
        if (r > 0) await savePicture(page, `light-size-volume-${backend}`, fogged)
      }
      console.log(`AC-S1-10 volume ${backend}: the cone's luma at 0, 0.3, 0, 0.3 m: ${cone.map((v) => v.toFixed(1)).join(', ')}`)
      if (!(cone.every((v) => v > 10) && cone[1] > 0.6 * cone[0] && cone[1] < 1.6 * cone[0] && Math.abs(cone[2] - cone[0]) <= 1 && Math.abs(cone[3] - cone[1]) <= 1)) off.push(`${backend}: ${cone.join(', ')}`)
    }
    assert.deepEqual(errors, [])
    assert.deepEqual(off, [], 'the cone missing, or not the same each time')
  } finally {
    await gpu.close()
  }
})

// scene-area-light AC-S2-6: a casting area light in place of the cornell box's spot (0.5 m square at the ceiling,
// facing down, of the spot's luminous intensity along its axis) lights the casting fog below it, on both backends,
// and nothing of it turned round (it lights its front alone). Its wide lobe lights the walls behind the fog too, so
// the fog's own light is told from what it hides by a fog that only absorbs, of the same extinction: the scattering
// fog less it is the light scattered toward the camera; less again the same with the light hidden (the ambient
// light's), it is the area light's.
await check('area light: a casting area light lights a casting volume in front of it, not behind, both backends (AC-S2-6)', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const { page, errors } = await shooterPage(gpu)
    const points = [[0, 2.0, -1.0]]
    const fog = (scatters) =>
      volumeObject('fog', [0, 1.5, -1.5], [4, 3, 3], scatters ? { scatter_color: '#ffffff', scatter_density: 0.15, anisotropy: 0.3, cast_shadow: true } : { scatter_density: 0, absorption_color: '#000000', absorption_density: 0.15, cast_shadow: true })
    const area = (how, ...objects) => {
      const scene = fixtureScene('cornell', ...objects)
      for (const o of scene.objects) {
        if (o.light?.type !== 'spot') continue
        o.light = { type: 'area', color: o.light.color, intensity: o.light.intensity / 0.25, cast_shadow: true, shape: 'rectangle', width: 0.5, height: 0.5 }
        if (how === 'turned') o.transform.rotation = new Quaternion().fromArray(o.transform.rotation).multiply(new Quaternion(0, 1, 0, 0)).toArray()
        if (how === 'hidden') o.visible = false
      }
      return scene
    }
    const off = []
    for (const webgl of [false, true]) {
      const picture = (scene) =>
        page.evaluate(async ([sc, p, gl]) => {
          window.__sceneGPU.forceWebGL = gl
          try {
            return await window.__picture(sc, 'lit', 768, p)
          } finally {
            window.__sceneGPU.forceWebGL = false
          }
        }, [scene, points, webgl])
      const backend = webgl ? 'webgl2' : 'webgpu'
      const scattered = {}
      for (const how of ['facing', 'turned', 'hidden']) {
        const absorbing = await picture(area(how, fog(false)))
        const scattering = await picture(area(how, fog(true)))
        scattered[how] = lumaAt(scattering, scattering.at[0]) - lumaAt(absorbing, absorbing.at[0])
        if (how === 'facing') await savePicture(page, `area-volume-${backend}`, scattering)
      }
      const [facing, turned] = [scattered.facing - scattered.hidden, scattered.turned - scattered.hidden]
      console.log(`AC-S2-6 volume ${backend}: the area light's light scattered by the fog below it ${facing.toFixed(1)}, turned round ${turned.toFixed(1)} (the ambient's ${scattered.hidden.toFixed(1)})`)
      if (!(facing > 5 && turned < 0.2 * facing)) off.push(`${backend}: facing ${facing}, turned round ${turned}`)
    }
    assert.deepEqual(errors, [])
    assert.deepEqual(off, [], 'the fog unlit by the area light, or lit from its back')
  } finally {
    await gpu.close()
  }
})

/**
 * Which pixels of a picture the camera's rays could see the box volume v through, grown by `grow` pixels: the
 * rest must be the picture without it, pixel for pixel (AC-W5-3).
 */
function volumeCoverage(picture, v, grow = 2) {
  const { width, height, framing } = picture
  const camera = new PerspectiveCamera(framing.fov, width / height, framing.near, framing.far)
  camera.position.fromArray(framing.position)
  camera.quaternion.fromArray(framing.quaternion)
  camera.updateMatrixWorld()
  const local = new Matrix4().compose(new Vector3(...v.transform.position), new Quaternion(...v.transform.rotation), new Vector3(...v.transform.scale)).invert()
  const hit = new Uint8Array(width * height)
  const o = new Vector3()
  const d = new Vector3()
  const ray = new Ray()
  const unit = new Box3(new Vector3(-0.5, -0.5, -0.5), new Vector3(0.5, 0.5, 0.5))
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const at = new Vector3(((x + 0.5) / width) * 2 - 1, 1 - ((y + 0.5) / height) * 2, 0.5).unproject(camera)
      o.fromArray(positionToDoc(camera.position.toArray())).applyMatrix4(local)
      d.fromArray(positionToDoc(at.toArray())).applyMatrix4(local).sub(o)
      ray.set(o, d.normalize())
      if (ray.intersectsBox(unit)) hit[y * width + x] = 1
    }
  const grown = new Uint8Array(width * height)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      if (!hit[y * width + x]) continue
      for (let dy = -grow; dy <= grow; dy++)
        for (let dx = -grow; dx <= grow; dx++) {
          const px = x + dx
          const py = y + dy
          if (px >= 0 && py >= 0 && px < width && py < height) grown[py * width + px] = 1
        }
    }
  return grown
}

/** Pixels of b unlike a: outside the mask and inside it. */
function changedPixels(a, b, mask) {
  const p = Buffer.from(a.rgba, 'base64')
  const q = Buffer.from(b.rgba, 'base64')
  let outside = 0
  let inside = 0
  for (let i = 0; i < mask.length; i++) {
    const k = i * 4
    if (p[k] === q[k] && p[k + 1] === q[k + 1] && p[k + 2] === q[k + 2]) continue
    if (mask[i]) inside++
    else outside++
  }
  return { outside, inside }
}

// AC-W5-3: moved and scaled, a volume changes only what it covers; beyond its outline the picture is the one
// without it, pixel for pixel. Through the export's path, and the same in the clay and line art picture (AC-W5-6).
await check('W5 range: a volume changes only the pixels it covers; clay and line art never show it', async () => {
  const gpu = await w5Metal()
  try {
    const { page, errors } = await shooterPage(gpu)
    const picture = (scene) => page.evaluate(([sc]) => window.__picture(sc, 'lit', 768), [scene])
    const empty = await picture(fixtureScene('physical-noon'))
    for (const v of [
      volumeObject('haze', [0, 1, 0], [2, 2, 2], { scatter_density: 0.5 }),
      volumeObject('haze', [1.2, 1.5, 1], [1, 3, 1.5], { scatter_density: 0.5, edge_falloff: 0 }),
    ]) {
      const fogged = await picture(fixtureScene('physical-noon', v))
      const c = changedPixels(empty, fogged, volumeCoverage(fogged, v))
      console.log(`W5 range at ${v.transform.position} × ${v.transform.scale}: ${c.inside} pixels changed within the outline, ${c.outside} beyond it`)
      assert.ok(c.inside > 1000, 'the volume shows')
      assert.equal(c.outside, 0, 'beyond the outline the picture is the one without the volume')
    }
    const hash = (scene, kind) => page.evaluate(([sc, k]) => window.__hash(sc, k, 512), [scene, kind])
    const withVolume = fixtureScene('physical-noon', volumeObject('haze', [0, 1, 0], [2, 2, 2], { scatter_density: 2 }))
    for (const kind of ['clay', 'line']) assert.equal(await hash(withVolume, kind), await hash(fixtureScene('physical-noon'), kind), `${kind}: the same as without the volume`)
    // AC-W5-9: the same lit picture twice is the same, pixel for pixel.
    assert.equal(await hash(withVolume, 'lit'), await hash(withVolume, 'lit'), 'lit twice alike')
    assert.deepEqual(errors, [])
  } finally {
    await gpu?.close()
  }
})

// AC-W5-12: under the physical sky with the aerial perspective × 100, dense smoke across the horizon: the air
// behind it is not laid over it, so it reads the same above the horizon (the sky behind) and below (far ground),
// darker than the hazed ground beside it.
await check('W5 aerial: smoke across the horizon has no seam and no haze from behind laid over it', async () => {
  const gpu = await w5Metal()
  try {
    const { page, errors } = await shooterPage(gpu)
    const scene = fixtureScene('physical-noon')
    scene.environment.sky = completeSky({ ...scene.environment.sky, aerial_perspective: { enabled: true, distance_scale: 100 } })
    scene.objects = [
      { ...scene.objects.find((o) => o.primitive?.builtin === 'ground@1'), primitive: { builtin: 'ground@1', params: { size: 1000 } } },
      cameraAt('far', [0, 1.5, 0], [0, 1.5, -100]),
      volumeObject('smoke', [0, 1.5, -40], [12, 8, 4], { scatter_color: '#808080', scatter_density: 1, absorption_color: '#202020', absorption_density: 4, edge_falloff: 0 }),
    ]
    // In the smoke a little above and below the ground's far edge, and the ground beside the smoke.
    const points = [[0, 2.5, -38], [0, 0.6, -38], [-12, 0.3, -30]]
    const fogged = await page.evaluate(([sc, p]) => window.__picture(sc, 'lit', 1024, p), [scene, points])
    const [above, below, ground] = fogged.at.map((at) => lumaAt(fogged, at))
    console.log(`W5 aerial: smoke above the horizon ${above.toFixed(1)}, below ${below.toFixed(1)}; the hazed ground beside ${ground.toFixed(1)}`)
    assert.ok(Math.abs(above - below) < 6, 'no seam at the horizon')
    assert.ok(below < ground - 10, 'the haze behind the smoke is not laid over it')
    assert.deepEqual(errors, [])
  } finally {
    await gpu?.close()
  }
})

// scene-volumes design「选灯与编译」: a scene without volumes builds no march; the first volume builds it, ahead
// of the frame in the viewport. Past the cap of 6 lights and 12 shadow maps the march still builds (WebGPU allows
// 16 textures a stage) and the rest light the surfaces only.
// On this machine's GPU (SCENE_E2E_W5_METAL): nine casting lights are too slow for SwiftShader.
if (process.env.SCENE_E2E_W5_METAL) await check('W5 many lights: no march without volumes; over the light cap the march still builds and draws', async () => {
  const gpu = await w5Metal()
  const context = await (gpu ?? browser).newContext({ viewport: { width: 1280, height: 820 } })
  try {
    const server = new SceneServer()
    referenceScene(server, 'cornell', (scene) => {
      for (let i = 0; i < 8; i++)
        scene.objects.push({ id: gid(`lamp${i}`), kind: 'light', name: `lamp${i}`, parent_id: null, order: 40 + i, transform: { position: [-1.6 + (i % 4) * 1.05, 2.8, i < 4 ? -2.4 : -0.6], rotation: [-0.707107, 0, 0, 0.707107], scale: [1, 1, 1] }, visible: true, locked: false, light: { type: 'spot', color: '#ffffff', intensity: 30, cast_shadow: true, distance: 0, decay: 2, angle: 0.5, penumbra: 0.2 } })
    })
    const { page, errors } = await open(server, { context })
    const { box: area } = await viewportCenter(page)
    await shading(page, '最终渲染')
    const settle = async () => {
      await waitFor(async () => (await page.evaluate(() => window.__sceneGPU.compiling)) === 0, 'compiled', 60_000)
      await sleep(400)
      return settledShot(page, area)
    }
    const before = await settle()
    assert.equal(await page.evaluate(() => window.__sceneGPU.marches), 0, 'no march without volumes')
    server.external([{ op: 'add_objects', objects: [volumeObject('fog', [0, 1.5, -1.5], [4, 3, 3], { scatter_density: 0.15 })] }])
    await page.evaluate(() => window.__invalidate())
    const after = await settle()
    await shot(page, `w5-many-lights${gpu ? '-metal' : ''}`)
    const c = await pixelChange(page, before, after)
    const marches = await page.evaluate(() => window.__sceneGPU.marches)
    console.log(`W5 many lights: ${marches} march built, ${(c.changed * 100).toFixed(1)}% changed`)
    assert.ok(marches >= 1, 'the first volume builds the march')
    assert.ok(c.changed > 0.01, 'the volume draws')
    assert.deepEqual(errors, [])
  } finally {
    await context.close()
    await gpu?.close()
  }
})

// The cap's other end: three casting directional lights (12 maps, the sun's and two more) under a sky, the march
// at 14 of WebGPU's 16 textures a stage. The surfaces' material has three lights in cascades: three's
// CSMShadowNode named their uniforms alike and the material did not compile (render/sunShadow.ts ownNames).
if (process.env.SCENE_E2E_W5_METAL) await check('W5 many lights under a sky: the sun and two casting directional lights, the march builds and draws', async () => {
  const gpu = await w5Metal()
  const context = await (gpu ?? browser).newContext({ viewport: { width: 1280, height: 820 } })
  try {
    const server = new SceneServer()
    referenceScene(server, 'physical-noon', (scene) => {
      for (const [i, x] of [[0, -4], [1, 4]])
        scene.objects.push({ id: gid(`key${i}`), kind: 'light', name: `key${i}`, parent_id: null, order: 40 + i, transform: { position: [x, 5, 2], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, visible: true, locked: false, light: { type: 'directional', color: '#ffffff', intensity: 1, cast_shadow: true } })
    })
    const { page, errors } = await open(server, { context })
    const { box: area } = await viewportCenter(page)
    await shading(page, '最终渲染')
    const settle = async () => {
      await waitFor(async () => (await page.evaluate(() => window.__sceneGPU.compiling)) === 0, 'compiled', 60_000)
      await sleep(400)
      return settledShot(page, area)
    }
    const before = await settle()
    server.external([{ op: 'add_objects', objects: [volumeObject('fog', [0, 1.5, 0], [6, 3, 6], { scatter_density: 0.15, cast_shadow: true })] }])
    await page.evaluate(() => window.__invalidate())
    const after = await settle()
    await shot(page, `w5-many-lights-sky${gpu ? '-metal' : ''}`)
    const c = await pixelChange(page, before, after)
    console.log(`W5 many lights under a sky: ${(c.changed * 100).toFixed(1)}% changed`)
    assert.ok(c.changed > 0.01, 'the volume draws')
    assert.deepEqual(errors, [])
  } finally {
    await context.close()
    await gpu?.close()
  }
})

// AC-W5-5: dense smoke casting a shadow darkens the sunlit ground behind it; with cast_shadow off the picture
// beyond the smoke's outline is the one without it (the sun 45° up from +X, the shadow 1.5 m toward −X).
await check('W5 cast shadow: a casting volume darkens the sunlit ground; off, the ground is as without it', async () => {
  const gpu = await w5Metal()
  try {
    const { page, errors } = await shooterPage(gpu)
    const yard = (...objects) => {
      const scene = fixtureScene('physical-noon', ...objects)
      scene.environment.sky = completeSky({ ...scene.environment.sky, sun_mode: 'manual', sun_elevation_deg: 45, sun_azimuth_deg: 90 })
      return scene
    }
    const smoke = (cast) => volumeObject('smoke', [2, 1.5, 3], [1, 1, 1], { scatter_density: 0.5, absorption_density: 8, edge_falloff: 0, cast_shadow: cast })
    // On the ground in the smoke's shadow, and in the sun beyond it (clear of the ball's shadow).
    const points = [[0.5, 0, 3], [0.6, 0, 1.9]]
    const picture = (scene) => page.evaluate(([sc, p]) => window.__picture(sc, 'lit', 768, p), [scene, points])
    const empty = await picture(yard())
    const casting = await picture(yard(smoke(true)))
    const notCasting = await picture(yard(smoke(false)))
    await savePicture(page, `w5-cast-shadow${gpu ? '-metal' : ''}`, casting)
    const [shaded, lit] = casting.at.map((at) => [lumaAt(empty, at), lumaAt(casting, at)])
    console.log(`W5 cast shadow: the ground in the smoke's shadow ${shaded[0].toFixed(0)} → ${shaded[1].toFixed(0)}, in the sun beside it ${lit[0].toFixed(0)} → ${lit[1].toFixed(0)}`)
    assert.ok(shaded[1] < shaded[0] * 0.7, 'the ground behind the smoke darkens')
    assert.ok(Math.abs(lit[1] - lit[0]) < 2, 'the ground beside the shadow stays')
    const c = changedPixels(empty, notCasting, volumeCoverage(notCasting, smoke(false)))
    assert.equal(c.outside, 0, 'with cast_shadow off nothing beyond the outline changes')
    assert.deepEqual(errors, [])
  } finally {
    await gpu?.close()
  }
})

// owner 2026-10-26 (工业科幻大厅): a casting point light with a distance, by the floor of a volume seen from
// behind its reach. The march sampled the cube shadow map in the branch three makes of a select; a lane that
// had not taken it held a zero direction, the quad's derivatives came out NaN, and the volume white across the
// light's reach. A slab over the light shades the air above it; beside the slab the shadow changes nothing.
// On this machine's GPU: SwiftShader's derivatives never came out NaN.
await check('W5 point shadow: a casting point light with a distance shades the volume above a slab, and is the same beside it', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const { page, errors } = await shooterPage(gpu)
    const hall = (cast, lit = true) => {
      const scene = fixtureScene('physical-noon')
      scene.environment = { sky: { kind: 'color', color: '#1c1a24' }, ambient: { color: '#c0bce0', intensity: 0.05 } }
      scene.objects = [
        scene.objects.find((o) => o.primitive?.builtin === 'ground@1'),
        ...(lit ? [{ id: gid('fire'), kind: 'light', name: 'fire', parent_id: null, order: 5, transform: { ...identity(), position: [1.5, 0.2, 1.2] }, visible: true, locked: false, light: { type: 'point', color: '#ff6a1a', intensity: 40, distance: 3, decay: 2, cast_shadow: cast } }] : []),
        roomBox('slab', [1.5, 0.75, 1.2], [1.2, 0.1, 1.2], 6),
        volumeObject('haze', [0, 5, -2], [14, 10, 10], { scatter_density: 0.15, anisotropy: 0.5, edge_falloff: 0.3 }),
        cameraAt('back', [0.5, 3, 15], [0, 2, 0]),
      ]
      return scene
    }
    // In the air over the slab, and beside the light clear of the slab's shadow, both within its reach.
    const points = [[1.5, 1.6, 1.2], [3.4, 0.5, 1.2]]
    const picture = (scene) => page.evaluate(([sc, p]) => window.__picture(sc, 'lit', 768, p), [scene, points])
    const casting = await picture(hall(true))
    const plain = await picture(hall(false))
    const dark = await picture(hall(false, false))
    await savePicture(page, 'w5-point-shadow', casting)
    // White casting where it is not without the shadow: the ground under the light is white either way.
    const a = Buffer.from(casting.rgba, 'base64')
    const b = Buffer.from(plain.rgba, 'base64')
    const white = (d, k) => d[k] === 255 && d[k + 1] === 255 && d[k + 2] === 255
    let whiter = 0
    for (let k = 0; k < a.length; k += 4) if (white(a, k) && !white(b, k)) whiter++
    const [over, beside] = casting.at.map((at) => [lumaAt(dark, at), lumaAt(plain, at), lumaAt(casting, at)])
    const fmt = (l) => l.map((v) => v.toFixed(1)).join(', ')
    console.log(`W5 point shadow: ${whiter} pixels white only casting; luma without the light, lit, lit casting: over the slab ${fmt(over)}, beside it ${fmt(beside)}`)
    assert.equal(whiter, 0, 'no white across the light’s reach')
    assert.ok(over[2] - over[0] < 0.3 * (over[1] - over[0]), 'the slab shades the air above it')
    assert.ok(Math.abs(beside[2] - beside[1]) < 1, 'beside the slab the shadow changes nothing')
    assert.deepEqual(errors, [])
  } finally {
    await gpu.close()
  }
})

// scene-volumes design「选灯与编译」「表面阴影系数」: a new casting light changes the march's lights, and the march
// compiles ahead of the frame; the frames after it build no more shader than in the same scene without volumes
// (develop's materials compile again on a new light's frames whatever the volumes: three numbers a stand-in's
// shader apart from the real one's). A light whose shadow is turned off frees its map as the scene pass builds:
// the march, rebuilt first, never reads it.
await check('W5 no recompile: a new casting light compiles no more on its frames with volumes than without; a shadow turned off draws on', async () => {
  const gpu = await w5Metal()
  try {
    const run = async (volume) => {
      const server = new SceneServer()
      referenceScene(server, 'cornell', (scene) => volume && scene.objects.push(volumeObject('fog', [0, 1.5, -1.5], [4, 3, 3], { scatter_density: 0.15, cast_shadow: true })))
      const { context, page, errors } = await open(server, gpu ? { context: await gpu.newContext({ viewport: { width: 1280, height: 820 } }) } : {})
      const { box: area } = await viewportCenter(page)
      await shading(page, '最终渲染')
      const settle = async () => {
        await waitFor(async () => (await page.evaluate(() => window.__sceneGPU.compiling)) === 0, 'compiled', 60_000)
        await sleep(600)
        return settledShot(page, area)
      }
      const change = async (ops) => {
        server.external(ops)
        await page.evaluate(() => window.__invalidate())
        return settle()
      }
      await settle()
      // The programs the viewport's frames build themselves, outside any compile ahead.
      await page.evaluate(() => {
        window.__built = []
        for (const h of window.__sceneGPU.live) {
          if (h.role !== 'viewport') continue
          const create = h.info.createProgram.bind(h.info)
          h.info.createProgram = (program) => {
            if (window.__sceneGPU.compiling === 0) window.__built.push(program.name || '-')
            create(program)
          }
        }
      })
      const built = () => page.evaluate(() => window.__built.splice(0))
      const light = (name, type, position, order) => ({ id: gid(name), kind: 'light', name, parent_id: null, order, transform: { position, rotation: [-0.707107, 0, 0, 0.707107], scale: [1, 1, 1] }, visible: true, locked: false, light: { type, intensity: type === 'spot' ? 40 : 2, cast_shadow: true } })
      await change([{ op: 'add_objects', objects: [light('lamp', 'spot', [0.8, 2.8, -1], 50)] }])
      const spot = await built()
      await change([{ op: 'add_objects', objects: [light('key', 'directional', [0, 5, 0], 51)] }])
      const directional = await built()
      const off = await change([{ op: 'update_objects', updates: [{ object_id: gid('lamp'), light: { cast_shadow: false } }, { object_id: 'sobj_spot00000000000000000', light: { cast_shadow: false } }] }])
      if (volume) await shot(page, `w5-shadow-off${gpu ? '-metal' : ''}`)
      const lit = await lumaStats(page, off, { level: 250 })
      await context.close()
      return { spot, directional, lit, errors }
    }
    const without = await run(false)
    const withVolume = await run(true)
    const fmt = (r) => `a spot ${r.spot.length} (${r.spot.join(' ')}), a directional light ${r.directional.length}`
    console.log(`W5 no recompile: programs built on the frames without volumes: ${fmt(without)}; with: ${fmt(withVolume)}`)
    assert.ok(![...withVolume.spot, ...withVolume.directional].includes('Volumes'), 'the march compiles ahead, not on a frame')
    assert.ok(withVolume.spot.length <= without.spot.length && withVolume.directional.length <= without.directional.length, 'no more than without volumes')
    assert.ok(withVolume.lit.mean > 5, 'the picture draws on with the shadows off')
    const errors = [...without.errors, ...withVolume.errors]
    assert.deepEqual(errors, [], JSON.stringify(errors).slice(0, 1500))
  } finally {
    await gpu?.close()
  }
})

// AC-W5-11, owner 2026-10-23: the lit materials carry the volumes' shadow only while a volume casts. The first to
// cast compiles them again, ahead, as a new light (objects/SceneLights.tsx VolumesCastLight); then the shadow shows.
await check('W5 first casting volume: the materials compile again ahead of the frames, then the shadow shows', async () => {
  const gpu = await w5Metal()
  try {
    const server = new SceneServer()
    // The yard of「W5 cast shadow」: the sun 45° up from +X.
    referenceScene(server, 'physical-noon', (scene) => {
      scene.environment.sky = completeSky({ ...scene.environment.sky, sun_mode: 'manual', sun_elevation_deg: 45, sun_azimuth_deg: 90 })
      scene.objects.push(volumeObject('smoke', [2, 1.5, 3], [1, 1, 1], { scatter_density: 0.5, absorption_density: 8, edge_falloff: 0, cast_shadow: false }))
    })
    const { context, page, errors } = await open(server, gpu ? { context: await gpu.newContext({ viewport: { width: 1280, height: 820 } }) } : {})
    const { box: area } = await viewportCenter(page)
    await shading(page, '最终渲染')
    const settle = async () => {
      await waitFor(async () => (await page.evaluate(() => window.__sceneGPU.compiling)) === 0, 'compiled', 60_000)
      await sleep(600)
      return settledShot(page, area)
    }
    const before = await settle()
    await shot(page, `w5-first-cast-before${gpu ? '-metal' : ''}`)
    await page.evaluate(() => {
      window.__built = []
      for (const h of window.__sceneGPU.live) {
        if (h.role !== 'viewport') continue
        const create = h.info.createProgram.bind(h.info)
        h.info.createProgram = (program) => {
          if (window.__sceneGPU.compiling === 0) window.__built.push(program.name || '-')
          create(program)
        }
      }
    })
    const compiles = await page.evaluate(() => window.__sceneGPU.compiles)
    server.external([{ op: 'update_objects', updates: [{ object_id: gid('smoke'), volume: { cast_shadow: true } }] }])
    await page.evaluate(() => window.__invalidate())
    // The materials compile again for the mark, longer than a frame or two: done once that compile is.
    await waitFor(async () => (await page.evaluate(() => window.__sceneGPU.compiles)) > compiles, 'the compile ahead starts', 10_000)
    const after = await settle()
    await shot(page, `w5-first-cast${gpu ? '-metal' : ''}`)
    const built = await page.evaluate(() => window.__built.splice(0))
    const c = await pixelChange(page, before, after)
    // Programs the frames still build are three's, as for a new light (「W5 no recompile」, design「表面阴影系数」).
    console.log(`W5 first casting volume: programs built on the frames ${built.length} (${built.join(' ')}), ${(c.changed * 100).toFixed(2)}% changed`)
    assert.ok(!built.includes('Volumes'), 'the march does not compile again')
    assert.ok(c.changed > 0.003, 'the shadow shows')
    assert.deepEqual(errors, [])
    await context.close()
  } finally {
    await gpu?.close()
  }
})

// scene-volumes design「编辑与拾取」: the add menu puts a 2 m volume on what the view's centre looks at; its bounds
// are picked only near a line, so a click inside it goes to what is behind; the properties write by key; Cmd+Z.
await check('W5 editing: add a volume, a click inside it picks what is behind, its density by number and slider, undo', async () => {
  const server = new SceneServer()
  seed(server, [boxOf('post', 5, { position: [0, 0, 0] }, { width: 0.4, height: 1, depth: 0.4 })])
  const { context, page, errors } = await open(server)
  const { x, y } = await viewportCenter(page)
  await page.mouse.move(x, y)
  await page.keyboard.press('Shift+KeyA')
  await page.getByRole('menuitem', { name: '体积（立方体）' }).click()
  await waitFor(() => server.commands.length === 1, 'add a volume')
  const added = server.commands[0].payload.operations[0].objects[0]
  assert.deepEqual([added.kind, added.name, added.transform.scale, added.volume], ['volume', '体积 1', [2, 2, 2], { shape: 'box' }])
  // Its base on what the centre looks at, the post or the ground by it (a metre below its centre).
  const base = added.transform.position[1] - 1
  assert.ok(base >= -1e-6 && base <= 1 + 1e-6, `on what the centre looks at: ${added.transform.position}`)
  assert.equal(await page.getByRole('treeitem', { name: /体积 1/ }).getAttribute('aria-selected'), 'true', 'the new volume is selected')
  await saved(page)

  const volumeAt = () => server.object(added.id).volume
  const group = page.getByRole('group', { name: '体积' })
  const density = group.getByRole('spinbutton', { name: '散射密度' })
  await density.fill('0.5')
  await density.press('Enter')
  await waitFor(() => volumeAt().scatter_density === 0.5, 'the density by number')
  assert.equal(volumeAt().anisotropy, 0, 'the rest as it was')
  await group.getByRole('slider', { name: '散射密度' }).fill('-3.5')
  await waitFor(() => volumeAt().scatter_density === 0, 'the slider’s leftmost step is 0')
  await group.getByRole('slider', { name: '散射密度' }).fill('0')
  await waitFor(() => volumeAt().scatter_density === 1, 'the slider writes 10^0')
  await group.getByLabel('投射阴影').check()
  await waitFor(() => volumeAt().cast_shadow === true, 'cast shadow on')
  await saved(page)
  await focusEditor(page)
  await page.keyboard.press(`${modKey}+KeyZ`)
  await waitFor(() => volumeAt().cast_shadow === false, 'undo')

  // Inside the bounds, away from their lines: the click picks the post, not the volume around it.
  await page.mouse.click(x, y + 10)
  await waitFor(async () => (await page.getByRole('treeitem', { name: /体积 1/ }).getAttribute('aria-selected')) !== 'true', 'a click inside does not pick the volume')
  assert.deepEqual(errors, [])
  await context.close()
})

/** A picture's mean sRGB colour in a 7 × 7 patch at (x, y). */
function rgbAt(p, [x, y]) {
  const data = Buffer.from(p.rgba, 'base64')
  const sum = [0, 0, 0]
  for (let dy = -3; dy <= 3; dy++)
    for (let dx = -3; dx <= 3; dx++) {
      const k = (Math.min(Math.max(Math.round(y) + dy, 0), p.height - 1) * p.width + Math.min(Math.max(Math.round(x) + dx, 0), p.width - 1)) * 4
      for (let c = 0; c < 3; c++) sum[c] += data[k + c]
    }
  return sum.map((v) => v / 49)
}

// AC-W5-4: the fields move the picture as Blender's Volume Scatter and Volume Absorption do: denser is brighter,
// what shows through takes the absorption colour, and forward scattering is brighter looking into the light.
await check('W5 params: density, absorption colour and anisotropy move the picture as in Blender', async () => {
  const gpu = await w5Metal()
  try {
    const { page, errors } = await shooterPage(gpu)
    const beamAt = [[1.8, 0.84, 0.55]]
    const room = (volume) => page.evaluate(([sc, p]) => window.__picture(sc, 'lit', 768, p), [windowRoom(volume), beamAt])
    const empty = await room(null)
    const added = async (volume) => {
      const p = await room(volume)
      return lumaAt(p, p.at[0]) - lumaAt(empty, p.at[0])
    }
    // The camera looks into the window, the sun's light coming toward it.
    const thin = await added({ scatter_density: 0.1, anisotropy: 0 })
    const dense = await added({ scatter_density: 0.3, anisotropy: 0 })
    const forward = await added({ scatter_density: 0.1, anisotropy: 0.6 })
    // The white box seen through an absorber that keeps red, and one that keeps blue. AgX mixes the channels before its
    // curve, so the kept channel dims a little too: the hue is what moves (red over blue up, then down).
    const face = [[-1.5, 0.5, 0.5]]
    const yard = (...objects) => page.evaluate(([sc, p]) => window.__picture(sc, 'lit', 768, p), [fixtureScene('physical-noon', ...objects), face])
    const through = async (color) => {
      const p = color ? await yard(volumeObject('glass', [-1.5, 0.6, 1.2], [1.2, 1.2, 0.6], { scatter_density: 0, absorption_color: color, absorption_density: 3, edge_falloff: 0 })) : await yard()
      const [r, , b] = rgbAt(p, p.at[0])
      return r / b
    }
    const [clear, red, blue] = [await through(null), await through('#ff4040'), await through('#4040ff')]
    console.log(`W5 params: added in the beam at 0.1 ${thin.toFixed(1)}, at 0.3 ${dense.toFixed(1)}, at 0.1 forward (g 0.6) ${forward.toFixed(1)}; the white box's red over blue ${clear.toFixed(2)}, through red ${red.toFixed(2)}, through blue ${blue.toFixed(2)}`)
    assert.ok(dense > thin * 1.3, 'denser is brighter')
    assert.ok(forward > thin * 1.2, 'forward scattering is brighter looking into the light')
    assert.ok(red > clear * 1.1 && blue < clear * 0.9, 'what shows through takes the absorption colour')
    assert.deepEqual(errors, [])
  } finally {
    await gpu?.close()
  }
})

/** Two RGBA pictures apart: the mean difference per channel (0–255) and the share of pixels a channel off by more than 8 (%). */
function pictureDiff(a, b) {
  const p = Buffer.from(a.rgba, 'base64')
  const q = Buffer.from(b.rgba, 'base64')
  let sum = 0
  let over = 0
  for (let k = 0; k < p.length; k += 4) {
    let most = 0
    for (let c = 0; c < 3; c++) {
      const d = Math.abs(p[k + c] - q[k + c])
      sum += d
      most = Math.max(most, d)
    }
    if (most > 8) over++
  }
  return { mean: sum / ((p.length / 4) * 3), over: (over / (p.length / 4)) * 100 }
}

// AC-W5-7 (SCENE_E2E_W5_METAL): the same volumes on WebGPU (this machine's GPU) and on the WebGL2 backend under
// SwiftShader differ by no more than the Epic's lit threshold (W2 parity), or no more than the same pictures
// without the volumes do. SCENE_E2E_W5_EVIDENCE=<dir> keeps the numbers.
if (process.env.SCENE_E2E_W5_METAL) await check('W5 backends: the volumes on WebGPU and on WebGL2 under SwiftShader alike', async () => {
  const gpu = await w5Metal()
  try {
    const metalPage = await shooterPage(gpu)
    const swiftPage = await shooterPage(null)
    const backends = []
    for (const p of [metalPage.page, swiftPage.page]) p.on('console', (m) => m.text().startsWith('scene renderer') && backends.push(m.text()))
    const shoot = (p, scene) => p.evaluate(([sc]) => window.__picture(sc, 'lit', 1024), [scene])
    const scenes = {
      window: [windowRoom({ scatter_density: 0.1, anisotropy: 0.6 }), windowRoom(null)],
      spot: [fixtureScene('cornell', volumeObject('fog', [0, 1.5, -1.5], [4, 3, 3], { scatter_density: 0.15, anisotropy: 0.3 })), fixtureScene('cornell')],
    }
    const rows = {}
    for (const [name, [withVolume, without]] of Object.entries(scenes)) {
      const m = pictureDiff(await shoot(metalPage.page, withVolume), await shoot(swiftPage.page, withVolume))
      const o = pictureDiff(await shoot(metalPage.page, without), await shoot(swiftPage.page, without))
      const within = m.mean <= parityLimits.lit.mean && m.over <= parityLimits.lit.over
      const noWorse = m.mean <= o.mean + 0.1 && m.over <= o.over + 0.05
      rows[name] = { mean: Number(m.mean.toFixed(4)), over_percent: Number(m.over.toFixed(4)), without: { mean: Number(o.mean.toFixed(4)), over_percent: Number(o.over.toFixed(4)) }, ok: within || noWorse }
      console.log(`W5 backends ${name}: mean ${m.mean.toFixed(3)}, > 8 ${m.over.toFixed(4)}%; without the volume ${o.mean.toFixed(3)}, ${o.over.toFixed(4)}%`)
    }
    console.log(`W5 backends: ${[...new Set(backends)].join('; ')}`)
    if (process.env.SCENE_E2E_W5_EVIDENCE) await writeFile(`${process.env.SCENE_E2E_W5_EVIDENCE}/w5-parity.json`, `${JSON.stringify({ machine: machineInfo(), chromium: gpu.version(), limits: parityLimits.lit, backends: [...new Set(backends)], rows }, null, 2)}\n`)
    assert.ok(backends.includes('scene renderer (offscreen): webgpu') && backends.some((b) => b.includes('webgl2')), `both backends drew: ${backends}`)
    for (const [name, r] of Object.entries(rows)) assert.ok(r.ok, `${name}: mean ${r.mean}, > 8 ${r.over_percent}%`)
    assert.deepEqual([...metalPage.errors, ...swiftPage.errors], [])
  } finally {
    await gpu?.close()
  }
})

// SCENE_E2E_W5_SAMPLES=<dir> (scene-volumes design「验证与交付」): the owner's four samples at 2K on this machine's
// GPU, through the export's path: the beam through the window, the spot's cone, dense smoke shadowing the yard, and
// the room's two point lights in its air (the uniform steps' 1/d² near a point light: look for bright spots or bands).
if (process.env.SCENE_E2E_W5_SAMPLES) await check('W5 samples: the window, the spot, the smoke’s shadow and point lights in the air, for the owner', async () => {
  const dir = process.env.SCENE_E2E_W5_SAMPLES
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const { page, errors } = await shooterPage(gpu)
    const window = windowRoom({ scatter_density: 0.1, anisotropy: 0.6 })
    window.objects = window.objects.map((o) => (o.kind === 'camera' ? cameraAt('inside', [-2.6, 1.4, 1.6], [3, 1.0, -0.4]) : o))
    const smoke = fixtureScene('physical-noon', volumeObject('smoke', [2, 1.5, 3], [1.4, 1.2, 1.4], { scatter_color: '#9a9a9a', scatter_density: 1.5, absorption_density: 1, edge_falloff: 0.4, cast_shadow: true }))
    smoke.environment.sky = completeSky({ ...smoke.environment.sky, sun_mode: 'manual', sun_elevation_deg: 45, sun_azimuth_deg: 90 })
    smoke.objects = smoke.objects.map((o) => (o.kind === 'camera' ? cameraAt('side', [3.5, 2.2, 8], [1, 0.7, 2.6]) : o))
    const samples = {
      'w5-sample-window': window,
      'w5-sample-spot': fixtureScene('cornell', volumeObject('fog', [0, 1.5, -1.5], [4, 3, 3], { scatter_density: 0.15, anisotropy: 0.3 })),
      'w5-sample-smoke-shadow': smoke,
      'w5-sample-point-lights': fixtureScene('room', volumeObject('air', [0, 1.5, 0], [6, 3, 4], { scatter_density: 0.15, anisotropy: 0.2 })),
      ...(process.env.SCENE_E2E_W5_DEBUG ? { 'w5-sample-point-lights-empty': fixtureScene('room') } : {}),
    }
    for (const [name, scene] of Object.entries(samples)) {
      const picture = await page.evaluate(([sc]) => window.__picture(sc, 'lit', 2048), [scene])
      await writeFile(`${dir}/${name}.jpg`, await encodePicture(page, picture, 'image/jpeg'))
      console.log(`W5 samples: ${name}.jpg ${picture.width} × ${picture.height}`)
    }
    assert.deepEqual(errors, [])
  } finally {
    await gpu.close()
  }
})

// SCENE_E2E_W5_PERF=<dir> (AC-W5-11), this machine's GPU: the viewport at 1280 × 720 CSS pixels, 2× pixels, WebGPU,
// the window room under the sun with two casting spots (three casting lights). Throughput as the spike measured it
// (scene-volumes discovery/research/volume-lighting.md 第 2 节): the frame drawn 30 times in a row and waited for once,
// the least of three medians of 9 rounds, without volumes, with 1, 8 and 8 all casting; and how long a new casting spot takes from
// the edit to its compile being done. SCENE_E2E_W5_PERF_NOVOLUME=1 measures the scene without volumes only (and runs
// on develop with the same hook, for the comparison). Written to w5-perf-<SCENE_E2E_W5_PERF_LABEL>.json.
if (process.env.SCENE_E2E_W5_PERF) await check('W5 performance: the volumes’ frame time in the viewport on this machine’s GPU', async () => {
  const dir = process.env.SCENE_E2E_W5_PERF
  const label = process.env.SCENE_E2E_W5_PERF_LABEL ?? 'after'
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const context = await gpu.newContext({ viewport: { width: 1356, height: 874 }, deviceScaleFactor: 2 })
    await context.addInitScript(([key, v]) => localStorage.setItem(key, JSON.stringify(v)), [`creative-scene-view:qa-account:${DOC}`, { camera: { position: positionToView([-2.6, 1.5, 0]), target: positionToView([3, 0.9, 0]), ortho: false, zoom: 1 }, selection: { selected: [], active: null }, tool: 'box', toolbar: false, sidebar: false, history: false }])
    const server = new SceneServer()
    const spot = (name, position, order) => ({ id: gid(name), kind: 'light', name, parent_id: null, order, transform: { position, rotation: [-0.707107, 0, 0, 0.707107], scale: [1, 1, 1] }, visible: true, locked: false, light: { type: 'spot', intensity: 40, cast_shadow: true, angle: 0.6, penumbra: 0.3 } })
    referenceScene(server, 'physical-noon', (scene) => {
      Object.assign(scene, windowRoom(null))
      scene.objects.push(spot('spota', [-1.5, 2.8, -1.5], 30), spot('spotb', [-1.5, 2.8, 1.5], 31))
    })
    const { page, errors } = await open(server, { context, viewport: false })
    await viewportReady(page)
    await sleep(400)
    await shading(page, '最终渲染')
    const compiled = () => waitFor(async () => (await page.evaluate(() => window.__sceneGPU.compiling)) === 0, 'compiled', 60_000)
    const measure = async () => {
      await compiled()
      await sleep(800)
      await page.evaluate(() => window.__sceneGPU.redrawViewport(30))
      // The least of three medians: other work on the machine only ever slows a round down.
      const medians = []
      for (let k = 0; k < 3; k++) {
        const rounds = []
        for (let i = 0; i < 9; i++) rounds.push((await page.evaluate(() => window.__sceneGPU.redrawViewport(30))) / 30)
        rounds.sort((a, b) => a - b)
        medians.push(rounds[4])
      }
      return Number(Math.min(...medians).toFixed(2))
    }
    const change = async (ops) => {
      server.external(ops)
      await page.evaluate(() => window.__invalidate())
    }
    const canvas = await page.evaluate(() => { const r = document.querySelector('.cc-scene-editor canvas').getBoundingClientRect(); return `${Math.round(r.width)} × ${Math.round(r.height)}` })
    const record = { machine: machineInfo(), chromium: gpu.version(), viewport: `${canvas} CSS pixels, 2× pixels, WebGPU`, scene: 'AC-W5-1 window room, the sun and two spots casting', label, ms: {} }
    record.ms.none = await measure()
    // A new casting spot: from the edit to its compile done (warm shader cache: the same scene has run before).
    const newLight = async () => {
      const started = await page.evaluate(() => performance.now())
      await change([{ op: 'add_objects', objects: [spot('spotc', [1.5, 2.8, 0], 32)] }])
      await sleep(50)
      await compiled()
      const ms = Math.round((await page.evaluate(() => performance.now())) - started)
      await change([{ op: 'remove_objects', object_ids: [gid('spotc')] }])
      await compiled()
      return ms
    }
    record.new_light_compile_ms = await newLight()
    if (!process.env.SCENE_E2E_W5_PERF_NOVOLUME) {
      await change([{ op: 'add_objects', objects: [volumeObject('room', [0, 1.5, 0], [5.8, 2.9, 5.8], { scatter_density: 0.1, anisotropy: 0.6 })] }])
      record.ms.one = await measure()
      const eight = Array.from({ length: 7 }, (_, i) => volumeObject(`v${i}`, [-2 + (i % 4) * 1.3, 0.8 + Math.floor(i / 4) * 1.2, -1.5 + (i % 3) * 1.4], [1.2, 1, 1.2], { scatter_density: 0.3 }, 81 + i))
      await change([{ op: 'add_objects', objects: eight }])
      record.ms.eight = await measure()
      await change([{ op: 'update_objects', updates: [gid('room'), ...eight.map((v) => v.id)].map((id) => ({ object_id: id, volume: { cast_shadow: true } })) }])
      record.ms.eight_casting = await measure()
      // With volumes casting the materials carry their shadow (AC-W5-11, owner 2026-10-23): what a new light costs then.
      record.new_light_compile_casting_ms = await newLight()
      record.added_ms = { one: Number((record.ms.one - record.ms.none).toFixed(2)), eight: Number((record.ms.eight - record.ms.none).toFixed(2)), eight_casting_over_eight: Number((record.ms.eight_casting - record.ms.eight).toFixed(2)) }
    }
    console.log(`W5 performance: ${JSON.stringify(record, null, 1)}`)
    await writeFile(`${dir}/w5-perf-${label}.json`, `${JSON.stringify(record, null, 2)}\n`)
    assert.deepEqual(errors, [], errors.join('\n'))
    await context.close()
  } finally {
    await gpu.close()
  }
})

// The orthographic views draw lit with the workbench (render/engines.ts): rays from the near plane, the volume
// where it stands, nothing beyond its outline.
await check('W5 ortho: a volume draws in an orthographic view', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 820 } })
  await context.addInitScript(([key, view]) => localStorage.setItem(key, JSON.stringify(view)), [`creative-scene-view:qa-account:${DOC}`, obliqueOrtho])
  const server = new SceneServer()
  referenceScene(server, 'physical-noon', (scene) => Object.assign(scene.render, { exposure_mode: 'ambient', exposure_compensation: 0 }))
  const { page, errors } = await open(server, { context })
  const { box: area } = await viewportCenter(page)
  await shading(page, '最终渲染')
  const settle = async () => {
    await waitFor(async () => (await page.evaluate(() => window.__sceneGPU.compiling)) === 0, 'compiled', 60_000)
    await sleep(400)
    return settledShot(page, area)
  }
  const before = await settle()
  assert.equal(await page.evaluate(() => window.__sceneGPU.marches), 0, 'no march without volumes')
  server.external([{ op: 'add_objects', objects: [volumeObject('haze', [0, 1, 0], [2, 2, 2], { scatter_density: 0.8 })] }])
  await page.evaluate(() => window.__invalidate())
  const after = await settle()
  await shot(page, 'w5-ortho')
  const c = await pixelChange(page, before, after)
  console.log(`W5 ortho: ${(c.changed * 100).toFixed(1)}% changed`)
  assert.ok(c.changed > 0.01 && c.changed < 0.3, 'the volume shows, and only where it stands')
  assert.deepEqual(errors, [])
  await context.close()
})

// The real-time GI's viewport composites the helpers' pass over the picture too: with the volumes' textures in the
// same pass it sampled 17, over WebGPU's 16 a stage, and drew black (realtimeGI.ts). SwiftShader allows more.
await check('W5 real-time GI viewport: the rendered view draws, with and without a volume, the helpers over it', async () => {
  const gpu = await w5Metal()
  try {
    for (const volume of [false, true]) {
      const server = new SceneServer()
      referenceScene(server, 'cornell', (scene) => {
        scene.render = { ...scene.render, engine: 'realtime_gi' }
        if (volume) scene.objects.push(volumeObject('fog', [0, 1.5, -1.5], [4, 3, 3], { scatter_density: 0.15, cast_shadow: true }))
      })
      const { context, page, errors } = await open(server, gpu ? { context: await gpu.newContext({ viewport: { width: 1280, height: 820 } }) } : {})
      const { box: area } = await viewportCenter(page)
      await shading(page, '最终渲染')
      await waitFor(async () => (await page.evaluate(() => window.__sceneGPU.compiling)) === 0, 'compiled', 60_000)
      await sleep(1000)
      const lit = await lumaStats(page, await settledShot(page, area), { level: 250 })
      console.log(`W5 real-time GI viewport${volume ? ' with a volume' : ''}: mean ${lit.mean.toFixed(1)}`)
      assert.ok(lit.mean > 10, `the picture draws${volume ? ' with a volume' : ''}: mean ${lit.mean.toFixed(1)}`)
      assert.deepEqual(errors, [])
      await context.close()
    }
  } finally {
    await gpu?.close()
  }
})

// R2 tasks 1.2: every picture builds and frees a whole GI pipeline (prepass, lighting pass, SSGI, SSR, contact
// shadows, denoisers, TRAA). Freed whole, the renderer holds as much after the 48th picture as after the first.
await check('real-time GI: 48 pictures in a row leave nothing behind on the device', async () => {
  const context = await browser.newContext()
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  await page.goto(`${base}/.scene-gi-qa.html`)
  await page.waitForFunction(() => window.__ready === true)
  const scene = JSON.parse(readFileSync(new URL('fixtures/scene-reference/materials.json', import.meta.url), 'utf8'))
  scene.render = { ...scene.render, engine: 'realtime_gi' }
  const held = await page.evaluate(([s]) => window.__shots(s, 48, 128), [scene])
  assert.equal(held.length, 48)
  assert.deepEqual(held.at(-1), held[0], `after the first: ${JSON.stringify(held[0])}, after the 48th: ${JSON.stringify(held.at(-1))}`)
  assert.deepEqual(errors, [], errors.join('\n'))
  await context.close()
})

// The sky is the picture's (render/sceneRenderer.ts SKY_LAYER), drawn behind the scene by the real-time GI's lighting
// pass as by the workbench. On the helpers' layer it had gone with them into the viewport's own pass, which a picture to
// keep has not: the procedural and the physical sky were black behind every real-time GI export (R2 c5b302eb).
await check('real-time GI: a lit picture draws the sky behind the scene, procedural and physical, as the workbench does', async () => {
  const context = await browser.newContext()
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  await page.goto(`${base}/.scene-gi-qa.html`)
  await page.waitForFunction(() => window.__ready === true)
  // The top left of both yards is sky (scripts/fixtures/scene-reference).
  const sky = [0.02, 0.02, 0.2, 0.15]
  for (const name of ['noon', 'physical-noon']) {
    const scene = JSON.parse(readFileSync(new URL(`fixtures/scene-reference/${name}.json`, import.meta.url), 'utf8'))
    // As the server reads it out (referenceScene): the sky completed, the stored camera exposed by hand.
    scene.environment.sky = completeSky(scene.environment.sky)
    for (const o of scene.objects) if (o.camera) Object.assign(o.camera, { exposure_mode: 'manual', exposure_compensation: 0, ...o.camera })
    const seen = {}
    for (const engine of ['workbench', 'realtime_gi']) {
      scene.render = { ...scene.render, engine }
      const { means } = await page.evaluate(([s, box]) => window.__regions(s, 'lit', 256, [box]), [scene, sky])
      seen[engine] = means[0]
    }
    const [r, , b] = seen.realtime_gi
    assert.ok(b > 60 && b >= r, `${name}: the real-time GI's sky is a sky: ${seen.realtime_gi.map(Math.round)}`)
    for (let c = 0; c < 3; c++) assert.ok(Math.abs(seen.realtime_gi[c] - seen.workbench[c]) < 12, `${name}: the same sky as the workbench's: ${seen.realtime_gi.map(Math.round)} against ${seen.workbench.map(Math.round)}`)
  }
  assert.deepEqual(errors, [], errors.join('\n'))
  await context.close()
})

// R2 AC-R2-2 and AC-R2-4: the renderer in effect (render/engines.ts effectiveEngine). The staleness of exports is
// the server's fingerprint (creativescene TestEngineFingerprintsOnlyClayAndLit); the in-memory server has none.
await check('renderer in effect: real-time GI converges in the rendered view and stops; clay, wireframe, material preview, line art and orthographic views stay the workbench’s', async () => {
  const server = new SceneServer()
  seed(server, [
    boxOf('post', 5, { position: [0, 0, 0] }, { width: 0.6, height: 1.5, depth: 0.6 }),
    boxOf('wall', 6, { position: [1.2, 0, -1] }, { width: 3, height: 2, depth: 0.2 }, { preset: 'paint@1', params: { color: '#c03020' } }),
  ])
  const { context, page, errors } = await open(server)
  const { box } = await viewportCenter(page)
  const frames = () => page.evaluate(() => window.__sceneGPU.viewportFrames)
  const settledFrames = async (n, what) => {
    await waitFor(async () => (await frames()) === n, what, 60_000)
    await sleep(500)
    assert.equal(await frames(), n, `${what}: stays at ${n}`)
  }
  const engine = (value) => page.getByRole('combobox', { name: '渲染器' }).selectOption(value)
  await page.getByRole('tablist', { name: '属性' }).getByRole('tab', { name: '渲染' }).click()
  const look = {}
  for (const mode of ['线框', '材质预览', '白模', '最终渲染']) {
    await shading(page, mode)
    await settledFrames(1, `${mode}, workbench`)
    look[mode] = await settledShot(page, box)
  }
  await engine('realtime_gi')
  await waitFor(() => server.scene.render.engine === 'realtime_gi', 'renderer written')
  // The rendered view with the real-time GI draws on by itself, to its frame count (engines.ts convergeFrames; with
  // the probes drawn, theirs: SceneRenderer.settleFrames), then stops.
  await waitFor(async () => (await frames()) > 0 && (await frames()) === (await page.evaluate(() => window.__sceneGPU.viewportSettle)), 'rendered, real-time GI', 60_000)
  const giFrames = await frames()
  assert.ok(giFrames >= 12, `at least the GI's 12 frames: ${giFrames}`)
  await settledFrames(giFrames, 'rendered, real-time GI')
  // By more than 24 levels: the GI's bounce on a post and a wall is gentle. More than 48 once held only because the sky
  // was drawn with the helpers, and the grid laid over it took its colour (2.3% of pixels past 24, 0.8% past 48).
  assert.ok((await pixelDiff(page, look['最终渲染'], await settledShot(page, box), 24)) > 0.01, 'the real-time GI changes the rendered view')
  for (const mode of ['白模', '线框', '材质预览']) {
    await shading(page, mode)
    await settledFrames(1, `${mode}, real-time GI chosen`)
    assert.equal(await pixelDiff(page, look[mode], await settledShot(page, box), 0), 0, `${mode} is the workbench’s, pixel for pixel`)
  }
  // An orthographic view is drawn by the workbench and says so.
  await shading(page, '最终渲染')
  await focusEditor(page)
  await page.keyboard.press('Digit5')
  await page.getByRole('status').filter({ hasText: '正交视图按工作台显示' }).waitFor()
  await settledFrames(1, 'orthographic')
  await page.keyboard.press('Digit5')
  await waitFor(async () => (await page.getByRole('status').filter({ hasText: '正交视图按工作台显示' }).count()) === 0, 'the badge goes in perspective')

  // Another tab of the same scene follows; Cmd+Z takes the renderer back.
  const other = await open(server)
  await other.page.getByRole('tablist', { name: '属性' }).getByRole('tab', { name: '渲染' }).click()
  assert.equal(await other.page.getByRole('combobox', { name: '渲染器' }).inputValue(), 'realtime_gi', 'the other tab reads the renderer')
  await saved(page)
  await focusEditor(page)
  await page.keyboard.press(`${modKey}+KeyZ`)
  await waitFor(() => server.scene.render.engine === 'workbench', 'undo')
  await other.page.evaluate(() => window.__invalidate())
  await waitFor(async () => (await other.page.getByRole('combobox', { name: '渲染器' }).inputValue()) === 'workbench', 'the other tab follows the undo')
  assert.deepEqual(other.errors, [])
  await other.context.close()
  assert.deepEqual(errors, [])
  await context.close()

  // Exports: lit is drawn by the scene's renderer, clay and line art by the workbench whatever it says.
  const shots = await browser.newContext()
  const shooter = await shots.newPage()
  await shooter.goto(`${base}/.scene-gi-qa.html`)
  await shooter.waitForFunction(() => window.__ready === true)
  const scene = JSON.parse(readFileSync(new URL('fixtures/scene-reference/cornell.json', import.meta.url), 'utf8'))
  const hashes = {}
  for (const engineName of ['workbench', 'realtime_gi']) {
    scene.render = { ...scene.render, engine: engineName }
    for (const kind of ['clay', 'line', 'lit']) hashes[`${engineName}:${kind}`] = await shooter.evaluate(([s, k]) => window.__hash(s, k, 256), [scene, kind])
  }
  assert.equal(hashes['realtime_gi:line'], hashes['workbench:line'], 'line art is the workbench’s')
  assert.equal(hashes['realtime_gi:clay'], hashes['workbench:clay'], 'clay is the workbench’s')
  assert.notEqual(hashes['realtime_gi:lit'], hashes['workbench:lit'], 'lit follows the renderer')
  await shots.close()
})

/** A JPEG's size, from its start-of-frame marker. */
function jpegSize(bytes) {
  for (let i = 2; i < bytes.length;) {
    const marker = bytes[i + 1]
    const length = bytes.readUInt16BE(i + 2)
    if (marker >= 0xc0 && marker <= 0xc3) return { width: bytes.readUInt16BE(i + 7), height: bytes.readUInt16BE(i + 5) }
    i += 2 + length
  }
  return null
}

// R2 AC-R2-6: the output resolution. Every level and three shapes through the export's own drawing; then the
// editor's export at 8K, a device too small for 4K, and a device lost at 4K. 8K on this machine's GPU (the
// reference device): SwiftShader loses its context drawing 8K, which is the failure checked at 4K below.
await check('output resolution: 1K to 8K long sides at 1:1, 3:2 and portrait, 4K and 8K clay as JPEG; a device too small or lost at 4K fails and says so', async () => {
  const gpu = await chromium.launch({ headless: true, args: ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-gpu'] })
  try {
  const shapes = { sq: '1:1', wide: '3:2', tall: '2:3' }
  const cameras = Object.entries(shapes).map(([name, aspect], i) => cameraObject(objectID(`cam${name}`), name, 10 + i, { aspect }, [i * 2 - 2, 1.6, 8]))
  const model = new SceneServer()
  model.external([{ op: 'add_objects', objects: [{ ...boxObject(objectID('box'), '方块', 0, 1), transform: { ...identity(), position: [0, 0, 0] } }, ...cameras] }])
  const shots = await gpu.newContext()
  const shooter = await shots.newPage()
  await shooter.goto(`${base}/.scene-gi-qa.html`)
  await shooter.waitForFunction(() => window.__ready === true)
  const plan = { cameraObjectIDs: cameras.map((c) => c.id), passes: ['clay', 'line'] }
  for (const [resolution, side] of [['1k', 1024], ['2k', 2048], ['4k', 4096], ['8k', 8192]]) {
    const doc = { scene: { ...structuredClone(model.scene), render: { ...model.scene.render, resolution } }, models: {}, revision: '1' }
    const images = await shooter.evaluate(([d, p]) => window.__sizes(d, p), [doc, plan])
    assert.ok(Array.isArray(images), `${resolution}: ${JSON.stringify(images)}`)
    for (const img of images) {
      const aspect = shapes[cameras.find((c) => c.id === img.camera).name]
      const [w, h] = aspect.split(':').map(Number)
      const want = w >= h ? { width: side, height: Math.round((side * h) / w) } : { width: Math.round((side * w) / h), height: side }
      assert.deepEqual({ width: img.width, height: img.height }, want, `${resolution} ${aspect} ${img.pass}`)
      const jpeg = img.pass === 'clay' && (resolution === '4k' || resolution === '8k')
      assert.equal(img.type, jpeg ? 'image/jpeg' : 'image/png', `${resolution} ${img.pass}`)
    }
  }
  await shots.close()

  // The editor at 8K: the dialog says so, and an 8K square goes up as JPEG with line art as PNG.
  const server = new SceneServer()
  server.external([{ op: 'add_objects', objects: [{ ...boxObject(objectID('box'), '方块', 0, 1), transform: { ...identity(), position: [0, 0, 0] } }, cameraObject(objectID('camsq'), 'sq', 10, { aspect: '1:1' }, [0, 1.6, 8])] }])
  server.scene.render.resolution = '8k'
  const metal = await open(server, { query: '?export=1', context: await gpu.newContext({ viewport: { width: 1280, height: 820 } }) })
  await metal.page.getByRole('button', { name: '导出' }).first().click()
  const big = metal.page.getByRole('dialog', { name: '导出分镜' })
  await big.waitFor()
  assert.match(await big.textContent(), /长边 8192（8K）/)
  await big.getByRole('button', { name: '导出' }).click()
  await waitFor(() => server.exports.length === 1, 'the 8K export submitted', 600_000)
  const [shot] = server.exports[0].payload.shots
  const bytes = Object.fromEntries(shot.images.map((img) => [img.pass, server.uploadBytes.get(img.upload_id)]))
  assert.deepEqual(jpegSize(bytes.clay), { width: 8192, height: 8192 }, 'clay: an 8K JPEG')
  assert.deepEqual(pngSize(bytes.line), { width: 8192, height: 8192 }, 'line art: an 8K PNG')
  console.log(`8K square: clay JPEG ${(bytes.clay.length / 1e6).toFixed(1)} MB, line PNG ${(bytes.line.length / 1e6).toFixed(1)} MB`)
  assert.deepEqual(metal.errors, [])
  await metal.context.close()

  // A device too small for 4K fails before drawing; a device lost at 4K is not retried.
  server.scene.render.resolution = '4k'
  const { context, page, errors } = await open(server, { query: '?export=1' })
  const dialog = page.getByRole('dialog', { name: '导出分镜' })
  await page.evaluate(() => { window.__sceneGPU.textureLimit = 2048 })
  await page.getByRole('button', { name: '导出' }).first().click()
  await dialog.waitFor()
  await dialog.getByRole('button', { name: '导出' }).click()
  await page.getByText('当前设备最大只能导出长边 2048 px 的图，请选更低的输出分辨率').waitFor({ timeout: 120_000 })
  await page.evaluate(() => { window.__sceneGPU.textureLimit = null; window.__sceneGPU.loseNext('offscreen', 1) })
  await dialog.getByRole('button', { name: '导出' }).click()
  await page.getByText('渲染设备在按 4K 出图时丢失，当前设备可能画不了这个分辨率，可以换低一档再导出').waitFor({ timeout: 300_000 })
  assert.equal(server.exports.length, 1, 'nothing more placed')
  assert.deepEqual(errors.filter((e) => !/lost|Lost/.test(e)), [])
  await context.close()
  } finally {
    await gpu.close()
  }
})

// R2 AC-R2-5 (tasks 5.1): an export's residual noise in the box room, where only bounced light reaches the upper
// back wall, the hardest of the reference scenes. This machine's GPU: SwiftShader takes minutes for K frames at 2K.
await check('real-time GI: a 2K export of the box room is within its residual noise, K frames averaged after the warm-up', async () => {
  const gpu = await chromium.launch({ headless: true, args: ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-gpu'] })
  try {
    const page = await gpu.newPage()
    await page.goto(`${base}/.scene-gi-qa.html`)
    await page.waitForFunction(() => window.__ready === true)
    const scene = JSON.parse(readFileSync(new URL('fixtures/scene-reference/cornell.json', import.meta.url), 'utf8'))
    scene.render = { ...scene.render, engine: 'realtime_gi' }
    // The upper back wall, R0's box.
    const wall = [0.22, 0.183, 0.781, 0.513]
    const out = await page.evaluate(([s, b]) => window.__noise(s, 'lit', 2048, b), [scene, wall])
    console.log(`residual noise, box room lit ${out.width}×${out.height}: ${out.noise.toFixed(3)} (limit 1.5), ${(out.ms / 1000).toFixed(1)} s`)
    assert.ok(out.noise <= 1.5, `lit: ${out.noise}`)
  } finally {
    await gpu.close()
  }
})

// The real-time GI's ambient fill (litLook.ts AMBIENT_FILL_GI), again under AgX (W1 tasks 5.1): how much
// brighter or darker each reference's lit export is with the real-time GI than with the workbench stays what
// it was before W1, within 5 points. Measured the same way before W1 on develop f48841a3 (ACES Filmic), this
// machine's GPU. Opt-in, SCENE_E2E_GI_FILL=1: about a minute.
const giAgainstWorkbenchBeforeW1 = { room: 0.068, noon: -0.191, cornell: 0.329 }
if (process.env.SCENE_E2E_GI_FILL) await check('real-time GI: against the workbench, the reference lit exports are as much brighter or darker as before W1', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const page = await gpu.newPage()
    await page.goto(`${base}/.scene-gi-qa.html`)
    await page.waitForFunction(() => window.__ready === true)
    const grey = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b
    const off = []
    for (const [name, before] of Object.entries(giAgainstWorkbenchBeforeW1)) {
      const reference = JSON.parse(readFileSync(new URL(`fixtures/scene-reference/${name}.json`, import.meta.url), 'utf8'))
      const mean = {}
      for (const engine of ['workbench', 'realtime_gi']) {
        const r = await page.evaluate(([s]) => window.__regions(s, 'lit', 2048, [[0, 0, 1, 1]]), [{ ...reference, render: { ...reference.render, engine } }])
        mean[engine] = grey(r.means[0])
      }
      const now = mean.realtime_gi / mean.workbench - 1
      console.log(`${name}: workbench ${mean.workbench.toFixed(1)}, real-time GI ${mean.realtime_gi.toFixed(1)} (${(now * 100).toFixed(1)}%, before W1 ${(before * 100).toFixed(1)}%)`)
      if (Math.abs(now - before) > 0.05) off.push(`${name} ${(now * 100).toFixed(1)}% against ${(before * 100).toFixed(1)}%`)
    }
    assert.deepEqual(off, [])
  } finally {
    await gpu.close()
  }
})

// R2 AC-R2-3 (tasks 7.1): what the real-time GI adds to the box room, measured in boxes of its 2K export against the
// workbench's: the floor by the red wall and the cube's face towards it turn red, the metal ball and the glossy
// floor show the walls, the cube's front takes the floor's bounce. The contact is recorded, not compared: the spot
// light clips the floor at the cube's foot to white in both, and the workbench's shadows are already black. Clay
// is the workbench's whatever the renderer (engines.ts effectiveEngine). SCENE_E2E_EVIDENCE=<dir> keeps the two
// pictures and the numbers for the owner. This machine's GPU.
await check('real-time GI: the box room bleeds red beside the red wall, mirrors the walls in the ball and darkens contacts, against the workbench', async () => {
  const gpu = await chromium.launch({ headless: true, args: ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-gpu'] })
  try {
    const page = await gpu.newPage()
    await page.goto(`${base}/.scene-gi-qa.html`)
    await page.waitForFunction(() => window.__ready === true)
    const cornell = JSON.parse(readFileSync(new URL('fixtures/scene-reference/cornell.json', import.meta.url), 'utf8'))
    const boxes = {
      floor_by_red_wall: [0.11, 0.94, 0.22, 0.99],
      cube_face_to_red_wall: [0.243, 0.7, 0.257, 0.88],
      ball: [0.61, 0.7, 0.77, 0.9],
      floor_by_green_wall: [0.8, 0.94, 0.88, 0.99],
      cube_front_foot: [0.3, 0.9, 0.42, 0.925],
      cube_contact: [0.3, 0.955, 0.42, 0.975],
    }
    const names = Object.keys(boxes)
    const out = {}
    for (const engine of ['workbench', 'realtime_gi']) {
      const scene = { ...cornell, render: { ...cornell.render, engine } }
      const r = await page.evaluate(([s, b]) => window.__regions(s, 'lit', 2048, b), [scene, Object.values(boxes)])
      out[`${engine}-lit`] = Object.fromEntries(names.map((n, i) => [n, r.means[i].map((v) => Number(v.toFixed(2)))]))
      if (process.env.SCENE_E2E_EVIDENCE) await writeFile(`${process.env.SCENE_E2E_EVIDENCE}/cornell-${engine}-lit.jpg`, Buffer.from(r.jpeg, 'base64'))
    }
    const redGreen = ([r, g]) => r / g
    const grey = ([r, g, b]) => 0.299 * r + 0.587 * g + 0.114 * b
    const meanDiff = (a, b) => (Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2])) / 3
    const wb = out['workbench-lit']
    const gi = out['realtime_gi-lit']
    const measured = {
      lit_floor_by_red_wall_red_green: [redGreen(wb.floor_by_red_wall), redGreen(gi.floor_by_red_wall)],
      lit_cube_face_red_green: [redGreen(wb.cube_face_to_red_wall), redGreen(gi.cube_face_to_red_wall)],
      lit_ball_difference: meanDiff(wb.ball, gi.ball),
      lit_floor_by_green_wall_green_red: [1 / redGreen(wb.floor_by_green_wall), 1 / redGreen(gi.floor_by_green_wall)],
      lit_cube_front_foot_grey: [grey(wb.cube_front_foot), grey(gi.cube_front_foot)],
      lit_cube_contact_grey: [grey(wb.cube_contact), grey(gi.cube_contact)],
    }
    console.log(JSON.stringify(measured, (_, v) => (typeof v === 'number' ? Number(v.toFixed(3)) : v)))
    if (process.env.SCENE_E2E_EVIDENCE) await writeFile(`${process.env.SCENE_E2E_EVIDENCE}/cornell-regions.json`, `${JSON.stringify({ machine: machineInfo(), chromium: gpu.version(), boxes, means: out, measured }, null, 2)}\n`)
    // 2026-10-21, M4 Pro: 1.005 → 1.105, 0.951 → 1.606, 22.2; the floor's red was 1.21 with the recurrent denoiser (tasks 1.1).
    assert.ok(measured.lit_floor_by_red_wall_red_green[1] >= measured.lit_floor_by_red_wall_red_green[0] + 0.07, 'the floor by the red wall turns red')
    assert.ok(measured.lit_cube_face_red_green[1] >= measured.lit_cube_face_red_green[0] + 0.3, 'the cube’s face to the red wall turns red')
    assert.ok(measured.lit_ball_difference >= 10, 'the ball mirrors more than the workbench’s environment')
    assert.ok(measured.lit_floor_by_green_wall_green_red[1] > measured.lit_floor_by_green_wall_green_red[0], 'the glossy floor mirrors the green wall')
    assert.ok(measured.lit_cube_front_foot_grey[1] > measured.lit_cube_front_foot_grey[0], 'the cube’s front takes the floor’s bounce')
  } finally {
    await gpu.close()
  }
})

// --- scene-skinned-humanoid: skinned rendering -----------------------------------------------------------------

// UBC's male body's skeleton (CC0) with a red glowing cube on its left hand, mapped as the shared vectors map it.
// Camera A looks at the cube; camera B looks down at a mirror floor, the cube above its picture: what it sees of
// the cube is only the world-space layer's reflection of it.
const { characterGLB, characters } = await import('./fixtures/rig/glb.ts')
const rigVectors = JSON.parse(readFileSync(new URL('../src/creative-scene/rig/humanoid_rig.gen.json', import.meta.url), 'utf8'))
const ubcRig = { humanoid: rigVectors.cases.find((c) => c.name.startsWith('ubc_male')).rig.humanoid }
const markGLB = Buffer.from(characterGLB(characters.ubc_male, ubcRig.humanoid.leftHand, 0.15, { name: 'slot:mark', pbrMetallicRoughness: { baseColorFactor: [1, 0.1, 0.1, 1], metallicFactor: 0, roughnessFactor: 0.8 }, emissiveFactor: [1, 0, 0] }))
const markRev = 'ccrv_posedmark'
const markModel = { content_id: 'ccnt_posedmark', glb: markGLB, generator: { language: 'imported', mount: 'floor' }, manifest: inspect(markGLB), name_hint: '素体', rig: ubcRig }
const markSummary = { content_id: markModel.content_id, usable: true, manifest: markModel.manifest, generator: markModel.generator, name_hint: markModel.name_hint, faces: null, rig: ubcRig }
// RobotExpressive's skeleton with no humanoid mapping: what 替换模型 takes a body's pose off for (scene-pose-mode AC-9).
const robotGLB = Buffer.from(characterGLB(characters.robot_expressive, rigVectors.skeletons.robot_expressive.joints[0].node, 0.15))
const robotRev = 'ccrv_robot'
const robotModel = { content_id: 'ccnt_robot', glb: robotGLB, generator: { language: 'imported', mount: 'floor' }, manifest: inspect(robotGLB), name_hint: '机器人' }
// The left arm turned forward.
const raisedArm = { leftUpperArm: [0, Math.sin(-Math.PI / 4), 0, Math.cos(Math.PI / 4)] }
const posedBody = gid('body')
const posedCamA = gid('cama')
const posedCamB = gid('camb')
const mirrorTop = 0.02
const posedScene = () => ({
  environment: { sky: { kind: 'color', color: '#0b0c0e' }, ambient: { color: '#ffffff', intensity: 0.05 }, fog: null },
  render: { mode: 'lit', exposure_ev: 0, engine: 'realtime_gi', resolution: '2k', exposure_ev100: 15, exposure_mode: 'ambient', exposure_compensation: 0 },
  objects: [
    { id: posedBody, kind: 'model_instance', name: '素体', parent_id: null, order: 1, transform: identity(), visible: true, locked: false, model: { content_revision_id: markRev }, material_slots: {} },
    { id: gid('mirror'), kind: 'primitive', name: '镜面', parent_id: null, order: 2, transform: { ...identity(), position: [0, 0, 0.5] }, visible: true, locked: false, primitive: { builtin: 'box@1', params: { width: 6, height: mirrorTop, depth: 6 } }, material_slots: { main: { preset: 'principled@1', params: { color: '#ffffff', metalness: 1, roughness: 0.02 } } } },
    { ...cameraObject(posedCamA, '平视', 3, { focal_mm: 24, exposure_mode: 'manual', exposure_compensation: 0 }, [0.45, 1.45, 3]) },
    { ...cameraObject(posedCamB, '俯视镜面', 4, { focal_mm: 24, exposure_mode: 'manual', exposure_compensation: 0 }, [0.45, 1, 2.6]), transform: { position: [0.45, 1, 2.6], rotation: [Math.sin(-Math.PI / 8), 0, 0, Math.cos(Math.PI / 8)], scale: [1, 1, 1] } },
  ],
})
const nearest = (blobs, at) => blobs.reduce((best, b) => (!best || Math.hypot(b.x - at[0], b.y - at[1]) < Math.hypot(best.x - at[0], best.y - at[1]) ? b : best), null)
const apart = (b, at) => (b ? Math.hypot(b.x - at[0], b.y - at[1]) : Infinity)

await check('skinned AC-6: a test pose moves the hand alike in the lit export, in the real-time GI’s mirror and in the viewport’s', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const { page, errors } = await shooterPage(gpu)
    const scene = posedScene()
    const shots = {}
    for (const [name, pose] of [['rest', null], ['raised', raisedArm]]) {
      const r = await page.evaluate(([s, rev, glb, summary, id, q, cams, y]) => window.__posed(s, rev, glb, summary, id, q, cams, 1024, y), [scene, markRev, markGLB.toString('base64'), markSummary, posedBody, pose, [posedCamA, posedCamB], mirrorTop])
      shots[name] = r
      for (const o of r.out) {
        if (process.env.SCENE_E2E_EVIDENCE) await writeFile(`${process.env.SCENE_E2E_EVIDENCE}/skinned-${name}-${o.camera === posedCamA ? 'a' : 'b'}.jpg`, Buffer.from(o.jpeg, 'base64'))
        console.log(`skinned ${name} ${o.camera === posedCamA ? 'A' : 'B'}: mark ${JSON.stringify(o.mark?.map(Math.round))} image ${JSON.stringify(o.image?.map(Math.round))} blobs ${JSON.stringify(o.blobs.map((b) => [Math.round(b.x), Math.round(b.y), b.n]))}`)
      }
      const [a, b] = r.out
      assert.ok(a.mark && !b.mark && b.image, `${name}: A sees the cube, B only its image in the mirror`)
      assert.ok(apart(nearest(a.blobs, a.mark), a.mark) < 4, `${name}: the export draws the cube where the pose puts it`)
      assert.ok(apart(nearest(b.blobs, b.image), b.image) < 5, `${name}: the mirror shows the cube where the pose puts it`)
    }
    const moved = (k) => Math.hypot(shots.raised.out[k].image?.[0] - shots.rest.out[k].image?.[0], shots.raised.out[k].image?.[1] - shots.rest.out[k].image?.[1])
    assert.ok(moved(1) > 40, `the pose moves the hand’s image by ${moved(1).toFixed(0)} px`)
    assert.deepEqual(errors, [])
    await page.close()

    // Every part drawn on its own (?nomerge, models/merge.ts): the skin is never merged, the pictures alike.
    const unmerged = await gpu.newPage()
    await unmerged.addInitScript(() => { window.__sceneNoMerge = true })
    await unmerged.goto(`${base}/.scene-gi-qa.html`)
    await unmerged.waitForFunction(() => window.__ready === true)
    const apartRun = await unmerged.evaluate(([s, rev, glb, summary, id, q, cams, y]) => window.__posed(s, rev, glb, summary, id, q, cams, 1024, y), [scene, markRev, markGLB.toString('base64'), markSummary, posedBody, raisedArm, [posedCamA, posedCamB], mirrorTop])
    for (const [i, o] of apartRun.out.entries()) {
      const merged = shots.raised.out[i]
      const at = o.mark ?? o.image
      assert.ok(apart(nearest(o.blobs, at), [nearest(merged.blobs, at).x, nearest(merged.blobs, at).y]) < 1, `unmerged: camera ${i ? 'B' : 'A'} draws the hand where the merged scene does`)
    }
    await unmerged.close()

    // The viewport in the rendered view through camera B, the same pose set while it draws.
    const server = new SceneServer()
    server.scene = posedScene()
    server.models.set(markRev, markModel)
    server.history[0] = server.record(['*'], [], null)
    const { context, page: editor, errors: editorErrors } = await open(server, { context: await gpu.newContext({ viewport: { width: 1280, height: 820 } }) })
    await shading(editor, '最终渲染')
    await editor.getByRole('treeitem', { name: /俯视镜面/ }).click()
    await editor.keyboard.press('Digit0')
    const frame = editor.locator('.cc-scene-camframe')
    await frame.waitFor()
    await editor.mouse.move(5, 5)
    const fb = await frame.boundingBox()
    const clip = { x: Math.round(fb.x), y: Math.round(fb.y), width: Math.round(fb.width), height: Math.round(fb.height) }
    // Ready and converged: the layer packed, the viewport drawn its frames. (Opened straight into the rendered view,
    // the viewport can stop short of its frames while the layer is first built; that is not what this checks.)
    const converged = (v) => editor.evaluate((v) => {
      const g = window.__sceneGPU
      const s = g.traceStats
      return g.compiling === 0 && s?.state === 'ready' && s.pending === 0 && s.meshes === 2 && s.geometryVersion > v && g.viewportFrames >= g.viewportSettle
    }, v)
    await waitFor(async () => (await converged(-1)) || (await editor.evaluate(() => window.__sceneGPU.invalidateViewport?.()), false), 'the viewport’s layer packs the scene', 60_000)
    for (const [name, pose] of [['raised', raisedArm], ['rest', null]]) {
      // The layer has packed the new pose: its geometry changed and nothing waits to be built or committed.
      const before = await editor.evaluate(() => window.__sceneGPU.traceStats?.geometryVersion ?? -1)
      await editor.evaluate(([id, q]) => window.__scenePose.set(id, q), [posedBody, pose])
      await waitFor(() => converged(before), `${name}: the viewport’s layer packs the pose and the viewport draws it`, 60_000)
      const png = await settledShot(editor, clip)
      if (process.env.SCENE_E2E_EVIDENCE) await writeFile(`${process.env.SCENE_E2E_EVIDENCE}/skinned-${name}-viewport.png`, png)
      const blobs = await editor.evaluate(async (src) => {
        const img = await new Promise((resolve) => { const i = new Image(); i.onload = () => resolve(i); i.src = src })
        const c = document.createElement('canvas')
        c.width = img.width
        c.height = img.height
        const x = c.getContext('2d')
        x.drawImage(img, 0, 0)
        const d = x.getImageData(0, 0, c.width, c.height).data
        // As the shooter page finds them.
        const red = (i) => d[4 * i] >= 90 && d[4 * i] > 2 * d[4 * i + 1] && d[4 * i] > 2 * d[4 * i + 2]
        const w = c.width, h = c.height, seen = new Uint8Array(w * h), out = []
        for (let i = 0; i < w * h; i++) {
          if (seen[i] || !red(i)) continue
          const stack = [i]
          seen[i] = 1
          let n = 0, sx = 0, sy = 0
          while (stack.length) {
            const j = stack.pop()
            n++; sx += j % w; sy += Math.floor(j / w)
            for (const k of [j - 1, j + 1, j - w, j + w]) if (k >= 0 && k < w * h && !seen[k] && Math.abs((k % w) - (j % w)) <= 1 && red(k)) { seen[k] = 1; stack.push(k) }
          }
          if (n >= 6) out.push({ x: sx / n, y: sy / n, n })
        }
        return { blobs: out, width: w, height: h }
      }, `data:image/png;base64,${png.toString('base64')}`)
      const b = shots[name].out[1]
      const at = [(b.image[0] / b.width) * blobs.width, (b.image[1] / b.height) * blobs.height]
      const found = nearest(blobs.blobs, at)
      console.log(`skinned ${name} viewport: expected ${at.map(Math.round)} found ${found && [Math.round(found.x), Math.round(found.y), found.n]} of ${blobs.width}×${blobs.height}`)
      assert.ok(apart(found, at) < 0.01 * blobs.width + 3, `${name}: the viewport’s mirror shows the cube where the export does`)
    }
    assert.deepEqual(editorErrors, [])
    await context.close()
  } finally {
    await gpu.close()
  }
})

// R2 AC-R2-8: the real-time GI on the WebGL2 backend. On SwiftShader (no WebGPU there) the box room's lit draws
// without an error, at render_view's frames; on this machine's GPU, forced onto WebGL2, its 2K export is within
// AC-R1-1's limits of the WebGPU one (Epic: mean ≤ 1.5, pixels off by more than 8 ≤ 1 %). Clay is the workbench's.
async function giOnWebGL2(target, side, use, forceWebGL) {
  const page = await target.newPage()
  const errors = []
  const backends = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
    if (m.text().startsWith('scene renderer')) backends.push(m.text())
  })
  await page.goto(`${base}/.scene-gi-qa.html`)
  await page.waitForFunction(() => window.__ready === true)
  const cornell = JSON.parse(readFileSync(new URL('fixtures/scene-reference/cornell.json', import.meta.url), 'utf8'))
  const scene = { ...cornell, render: { ...cornell.render, engine: 'realtime_gi' } }
  const pictures = {}
  for (const force of forceWebGL) pictures[force] = Buffer.from(await page.evaluate(([s, n, u, f]) => window.__png(s, 'lit', n, u, f), [scene, side, use, force]), 'base64')
  return { page, errors, backends, pictures }
}

await check('real-time GI on WebGL2: SwiftShader draws the box room’s lit without an error', async () => {
  const context = await browser.newContext()
  const { errors, backends, pictures } = await giOnWebGL2(context, 512, 'view', [false])
  assert.ok(backends.length > 0 && backends.every((b) => b === 'scene renderer (offscreen): webgl2'), backends.join(', '))
  assert.ok(pictures.false.length > 10_000)
  assert.deepEqual(errors, [])
  await context.close()
})

await check('real-time GI on WebGL2: the box room’s 2K export forced onto WebGL2 is within AC-R1-1 of WebGPU’s', async () => {
  const gpu = await chromium.launch({ headless: true, args: ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-gpu'] })
  try {
    const { page, errors, backends, pictures } = await giOnWebGL2(gpu, 2048, 'export', [false, true])
    assert.ok(backends.includes('scene renderer (offscreen): webgpu') && backends.includes('scene renderer (offscreen): webgl2'), backends.join(', '))
    const m = await compareShots(page, pictures.false, pictures.true)
    const measured = { lit: { mean: Number(m.mean.toFixed(3)), over_percent: Number(m.over.toFixed(3)) } }
    if (process.env.SCENE_E2E_EVIDENCE) await writeFile(`${process.env.SCENE_E2E_EVIDENCE}/cornell-gi-lit-webgpu-webgl2.jpg`, m.sheet)
    console.log(`real-time GI, WebGPU against WebGL2: ${JSON.stringify(measured)}`)
    if (process.env.SCENE_E2E_EVIDENCE) await writeFile(`${process.env.SCENE_E2E_EVIDENCE}/cornell-gi-webgpu-webgl2.json`, `${JSON.stringify({ machine: machineInfo(), chromium: gpu.version(), measured }, null, 2)}\n`)
    assert.ok(measured.lit.mean <= 1.5 && measured.lit.over_percent <= 1, JSON.stringify(measured.lit))
    assert.deepEqual(errors, [])
  } finally {
    await gpu.close()
  }
})

// R2 tasks 7.4: a camera's frustum and an empty's cross are drawn in the real-time GI's rendered view, but are not
// in the scene it lights: they once stood in its prepass, and the contact shadows and the SSGI darkened the ground
// around them in grain. With and without them, the view differs by little more than their lines.
await check('real-time GI: camera frustums and empties are drawn in the rendered view but neither shade nor occlude', async () => {
  const gpu = await chromium.launch({ headless: true, args: ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-gpu'] })
  try {
    const shots = []
    for (const helpers of [false, true]) {
      const server = new SceneServer()
      server.scene.render = { ...server.scene.render, engine: 'realtime_gi' }
      if (helpers) seed(server, [cameraObject(objectID('cam'), '机位', 5, {}, [0, 0.15, 0]), emptyObject(objectID('empty'), '空物体', 6, [0.8, 0.1, 0.4])])
      const { page, errors } = await open(server, { context: await gpu.newContext() })
      const { box } = await viewportCenter(page)
      await shading(page, '最终渲染')
      shots.push(await settledShot(page, box))
      assert.deepEqual(errors, [])
      if (helpers) {
        if (process.env.SCENE_E2E_EVIDENCE) for (const [i, png] of shots.entries()) await writeFile(`${process.env.SCENE_E2E_EVIDENCE}/helpers-${i}.png`, png)
        const diff = await pixelDiff(page, shots[0], shots[1])
        console.log(`real-time GI with a camera and an empty: ${(diff * 100).toFixed(2)}% of the view differs`)
        assert.ok(diff < 0.01, `${(diff * 100).toFixed(2)}% of the view differs`)
      }
    }
  } finally {
    await gpu.close()
  }
})

// R2 tasks 7.5: the fog is laid over the real-time GI's composite, the indirect light and the reflections with
// the rest. With every surface past the fog's far end, nothing of a box's colour shows; the materials' own fog
// once left the GI and the AO it took apart and put back unfogged, and a red box showed through.
await check('real-time GI: the fog covers the indirect light as it covers the rest', async () => {
  const gpu = await chromium.launch({ headless: true, args: ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-gpu'] })
  try {
    const shots = []
    for (const color of ['#ffffff', '#ff2020']) {
      const server = new SceneServer()
      server.scene.render = { ...server.scene.render, engine: 'realtime_gi' }
      server.scene.environment.fog = { color: '#808080', near: 0.01, far: 0.02 }
      seed(server, [{ id: objectID('box'), kind: 'primitive', name: '盒子', order: 5, transform: { ...identity(), scale: [4, 4, 4] }, primitive: { builtin: 'box@1' }, material_slots: { main: { preset: 'paint@1', params: { color } } } }])
      const { page, errors } = await open(server, { context: await gpu.newContext() })
      const { box } = await viewportCenter(page)
      await shading(page, '最终渲染')
      shots.push(await settledShot(page, box))
      assert.deepEqual(errors, [])
      if (shots.length === 2) {
        if (process.env.SCENE_E2E_EVIDENCE) for (const [i, png] of shots.entries()) await writeFile(`${process.env.SCENE_E2E_EVIDENCE}/fog-${i}.png`, png)
        const diff = await pixelDiff(page, shots[0], shots[1])
        console.log(`real-time GI in full fog, a white box against a red one: ${(diff * 100).toFixed(2)}% of the view differs`)
        assert.ok(diff < 0.005, `${(diff * 100).toFixed(2)}% of the view differs`)
      }
    }
  } finally {
    await gpu.close()
  }
})

// R2 tasks 7.2: a light added in the real-time GI's rendered view is compiled first for both its passes, as the
// workbench's is (R1): no pipeline refused (the prepass and the lighting pass once shared a stand-in's material),
// no frame held while the lighting pass compiles (5 s before). R0's performance scene, this machine's GPU.
await check('real-time GI: a light added in the rendered view compiles first, without an error or a held frame', async () => {
  const gpu = await chromium.launch({ headless: true, args: ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-gpu'] })
  try {
    const context = await gpu.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 })
    const server = new SceneServer()
    perfScene(server)
    server.scene.render = { ...server.scene.render, engine: 'realtime_gi' }
    const { page, errors } = await open(server, { context })
    const { x, y } = await viewportCenter(page)
    await page.mouse.move(x, y)
    await shading(page, '最终渲染')
    await settledShot(page, { x: x - 50, y: y - 50, width: 100, height: 100 })
    await orbitFrames(page, 1000)
    const measuring = orbitFrames(page, 3000)
    await sleep(800)
    const at = await page.evaluate(() => performance.now())
    await page.keyboard.press('Shift+KeyA')
    await page.getByRole('menuitem', { name: '点光', exact: true }).click()
    const longest = Math.max(...gaps([at, ...(await measuring).filter((t) => t >= at)]))
    console.log(`real-time GI: adding a light, longest frame ${longest.toFixed(0)} ms`)
    assert.ok(longest < 1000, `longest frame ${longest} ms`)
    assert.deepEqual(errors, [], errors.join('\n'))
    await context.close()
  } finally {
    await gpu.close()
  }
})

// SCENE_E2E_PERF_R2=<dir> (R2 AC-R2-9, tasks 7.2), this machine's GPU, 1600 × 1000 at 2× pixels as R1's AC-9:
// the viewport's frame times with the real-time GI (its 1× pixels) in the box room and R0's performance scene, and
// the workbench's in the latter against R1's perf.json; how long the viewport goes on drawing after the last
// input; the longest frame when a light is added in the real-time GI's rendered view; each resolution's export
// image time for both renderers (the box room, clay and lit, each on a fresh shooter after a warm one). perf.json
// goes to <dir>; the limits are judged in the record, not here, except that nothing errs.
if (process.env.SCENE_E2E_PERF_R2) await check('R2 performance: viewport frames, settling and export times on this machine’s GPU', async () => {
  const dir = process.env.SCENE_E2E_PERF_R2
  const gpu = await chromium.launch({ headless: true, args: ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-gpu'] })
  const record = { machine: machineInfo(), chromium: gpu.version(), viewport: '1600 × 1000, 2× pixels', viewport_frames: {}, settle: {}, exports: {} }
  // rAF times and the viewport's frame count after the last of the input, until the count has not moved for 1.5 s.
  const settle = (page) => page.evaluate(() => new Promise((resolve) => {
    const el = document.querySelector('.cc-scene-editor canvas')
    el.dispatchEvent(new WheelEvent('wheel', { deltaX: 4, deltaY: 0, deltaMode: 0, bubbles: true, cancelable: true }))
    const start = performance.now()
    let count = window.__sceneGPU.viewportFrames
    let changed = start
    const tick = (t) => {
      const now = window.__sceneGPU.viewportFrames
      if (now !== count) {
        count = now
        changed = t
      }
      if (t - changed < 1500) requestAnimationFrame(tick)
      else resolve({ ms: Math.round(changed - start), frames: count })
    }
    requestAnimationFrame(tick)
  }))
  try {
    for (const [name, engine] of [['perf', 'realtime_gi'], ['cornell', 'realtime_gi'], ['perf', 'workbench']]) {
      const context = await gpu.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 })
      const server = new SceneServer()
      if (name === 'perf') perfScene(server)
      else referenceScene(server, name)
      server.scene.render = { ...server.scene.render, engine }
      const { page, errors } = await open(server, { context })
      const { x, y } = await viewportCenter(page)
      await page.mouse.move(x, y)
      const label = `${name}-${engine}`
      record.viewport_frames[label] = {}
      record.settle[label] = {}
      const modes = engine === 'workbench' ? [['线框', 'wireframe'], ['白模', 'solid'], ['材质预览', 'preview'], ['最终渲染', 'rendered']] : [['最终渲染', 'rendered']]
      for (const [mode, key] of modes) {
        await shading(page, mode)
        await settledShot(page, { x: x - 50, y: y - 50, width: 100, height: 100 })
        await orbitFrames(page, 1000)
        const stats = frameStats(await orbitFrames(page, 4000))
        record.viewport_frames[label][key] = Object.fromEntries(Object.entries(stats).map(([k, v]) => [k, Number(v.toFixed(1))]))
        record.settle[label][key] = await settle(page)
        console.log(`  ${label} ${key}: mean ${stats.mean.toFixed(1)} ms, p95 ${stats.p95.toFixed(1)} ms; settles in ${record.settle[label][key].ms} ms after ${record.settle[label][key].frames} frames`)
      }
      if (name === 'perf' && engine === 'realtime_gi') {
        // The rendered view is up: a point light added, the longest frame after it.
        const measuring = orbitFrames(page, 3000)
        await sleep(800)
        const at = await page.evaluate(() => performance.now())
        await page.keyboard.press('Shift+KeyA')
        await page.getByRole('menuitem', { name: '点光', exact: true }).click()
        const times = await measuring
        record.gi_light_add_ms = Math.round(Math.max(...gaps([at, ...times.filter((t) => t >= at)])))
        console.log(`  ${label}: adding a light, longest frame ${record.gi_light_add_ms} ms`)
      }
      assert.deepEqual(errors, [], `${label}: ${errors.join('\n')}`)
      await context.close()
    }
    const page = await gpu.newPage()
    await page.goto(`${base}/.scene-gi-qa.html`)
    await page.waitForFunction(() => window.__ready === true)
    const cornell = JSON.parse(readFileSync(new URL('fixtures/scene-reference/cornell.json', import.meta.url), 'utf8'))
    for (const engine of ['workbench', 'realtime_gi']) {
      const scene = { ...cornell, render: { ...cornell.render, engine } }
      // Clay is the workbench's whatever the renderer.
      for (const kind of engine === 'workbench' ? ['clay', 'lit'] : ['lit']) {
        await page.evaluate(([s, k]) => window.__timed(s, k, '1k'), [scene, kind]) // compiled, caches warm
        for (const resolution of ['1k', '2k', '4k', '8k']) {
          const out = await page.evaluate(([s, k, r]) => window.__timed(s, k, r), [scene, kind, resolution])
          record.exports[`${engine}-${kind}-${resolution}`] = out
          console.log(`  export ${engine} ${kind} ${resolution}: ${out.error ?? `${out.width}×${out.height} ${out.type} in ${(out.ms / 1000).toFixed(1)} s, ${(out.bytes / 1e6).toFixed(2)} MB`}`)
        }
      }
    }
  } finally {
    await writeFile(`${dir}/perf.json`, `${JSON.stringify(record, null, 2)}\n`)
    await gpu.close()
  }
})

// SCENE_E2E_GPU_8K=1 (this machine's GPU): R2 tasks 4.1, an 8K real-time GI export does not starve the page.
// The frames yield between them (SceneGPU.settle); only the last frame and its encoding run in one task.
if (process.env.SCENE_E2E_GPU_8K) await check('real-time GI: the page keeps its heartbeat through an 8K picture, as the lease renewal needs', async () => {
  const gpu = await chromium.launch({ headless: true, args: ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-gpu'] })
  try {
    const page = await gpu.newPage()
    await page.goto(`${base}/.scene-gi-qa.html`)
    await page.waitForFunction(() => window.__ready === true)
    const scene = JSON.parse(readFileSync(new URL('fixtures/scene-reference/cornell.json', import.meta.url), 'utf8'))
    scene.render = { ...scene.render, engine: 'realtime_gi' }
    const out = await page.evaluate(([s]) => window.__heartbeat(s, 'lit', 8192), [scene])
    console.log(`8K real-time GI: ${out.width}×${out.height} in ${(out.ms / 1000).toFixed(1)} s, ${out.beats} beats, longest gap ${(out.longest / 1000).toFixed(1)} s, ${(out.bytes / 1e6).toFixed(1)} MB`)
    // The lease runs 30 s and is renewed every 10 s (host/jobs.ts).
    assert.ok(out.longest < 10_000, `longest gap ${out.longest} ms`)
  } finally {
    await gpu.close()
  }
})

// --- scene-performance P1 (scene-batch-merge): model parts merged by slot ------------
// ?nomerge=1 draws the same scene with every part on its own, as before the merge, in the same build.

/** A stress scene (scripts/scene-stress.mjs) in place of the server's: its models seeded, its environment, its objects naming them. */
function stressSeed(server, { models, objects, environment }) {
  const revs = Object.fromEntries(Object.entries(models).map(([name, m]) => [name, server.seedModel({ glb: m.glb, manifest: m.manifest })]))
  if (environment) server.scene.environment = { ...server.scene.environment, ...environment }
  seed(server, objects.map((o) => (o.model ? { ...o, model: { content_revision_id: revs[o.model.name] } } : o)))
}

/** The equivalence scene exported in all three passes by its two cameras: '<camera>-<pass>' → PNG or JPEG bytes. */
async function exportEquivalence(gpu, { nomerge = false, engine = 'workbench', hide = [] } = {}) {
  const context = await gpu.newContext({ viewport: { width: 1280, height: 820 } })
  const server = new SceneServer()
  stressSeed(server, await equivalence())
  server.scene.render = { ...server.scene.render, engine, resolution: '1k' }
  for (const o of server.scene.objects) if (hide.includes(o.name)) o.visible = false
  const { page, errors } = await open(server, { context, query: `?export=1${nomerge ? '&nomerge=1' : ''}` })
  await page.getByRole('button', { name: '导出' }).first().click()
  const dialog = page.getByRole('dialog', { name: '导出分镜' })
  await dialog.waitFor()
  for (const pass of ['白模（clay）', '线稿', '材质光照']) await dialog.getByLabel(pass).check()
  await dialog.getByRole('button', { name: '导出' }).click()
  await waitFor(() => server.exports.length === 1, 'export submitted', 600_000)
  await dialog.getByRole('button', { name: '留在编辑器' }).click()
  await dialog.waitFor({ state: 'detached' })
  const cameras = new Map(server.scene.objects.map((o) => [o.id, o.name]))
  const images = {}
  for (const s of server.exports[0].payload.shots) for (const img of s.images) images[`${cameras.get(s.camera_object_id)}-${img.pass}`] = server.uploadBytes.get(img.upload_id)
  assert.deepEqual(errors, [], errors.join('\n'))
  await context.close()
  return images
}

/** Saved views (view space, Z up) on set A, the glass model selected, and on set B. */
const equivalenceViews = {
  a: { camera: { position: [3.5, -6.5, 3.2], target: [0.2, 0.6, 0.7], ortho: false, zoom: 1 }, selection: { selected: [gid('glassx'), gid('stonex')], active: gid('glassx') }, tool: 'box', toolbar: true, sidebar: true, history: false },
  b: { camera: { position: [32.5, -3.2, 2.2], target: [30.6, 0, 0.5], ortho: false, zoom: 1 }, selection: { selected: [gid('stackedx')], active: gid('stackedx') }, tool: 'box', toolbar: true, sidebar: true, history: false },
}

/** The viewport on a set, selection outlined, in clay and in wireframe. */
async function equivalenceViewport({ nomerge = false, view }) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 820 } })
  await context.addInitScript(([key, v]) => localStorage.setItem(key, JSON.stringify(v)), [`creative-scene-view:qa-account:${DOC}`, equivalenceViews[view]])
  const server = new SceneServer()
  stressSeed(server, await equivalence())
  const { page, errors } = await open(server, { context, query: nomerge ? '?nomerge=1' : '' })
  const { box } = await viewportCenter(page)
  await page.mouse.move(1, 1)
  await shading(page, '白模')
  const clay = await settledShot(page, box)
  await shading(page, '线框')
  const wire = await settledShot(page, box)
  assert.deepEqual(errors, [], errors.join('\n'))
  await context.close()
  return { clay, wire }
}

/** The differences of one comparison, rounded for the record. */
const rounded = (m) => (m.error ? { error: m.error } : { mean: Number(m.mean.toFixed(4)), over_percent: Number(m.over.toFixed(4)) })

// SCENE_E2E_P1_EVIDENCE=<dir> keeps the side-by-side sheets (before, after, difference ×8) and p1-parity.json.
await check('P1 AC-2: merged parts draw what each part on its own drew: exports pixel for pixel where no surfaces meet, the selection outline and wireframe alike; exported twice alike', async () => {
  const dir = process.env.SCENE_E2E_P1_EVIDENCE
  const before = await exportEquivalence(browser, { nomerge: true })
  const after = await exportEquivalence(browser)
  if (dir) for (const [name, png] of Object.entries(after)) await Promise.all([writeFile(`${dir}/p1-${name}-before.png`, before[name]), writeFile(`${dir}/p1-${name}-after.png`, png)])
  const page = await (await browser.newContext()).newPage()
  const rows = []
  const keep = async (name, m) => {
    if (dir && m.sheet) await writeFile(`${dir}/p1-${name}.jpg`, m.sheet)
  }
  for (const [name, png] of Object.entries(after)) {
    const [camera, pass] = name.split('-')
    if (camera === 'shota') {
      // A: no two surfaces ever at one depth; the same triangles and shaders give the same pixels.
      const m = await compareShots(page, before[name], png, 0)
      rows.push({ name, set: 'A', criterion: 'pixel for pixel', ...rounded(m) })
      await keep(name, m)
      assert.ok(!m.error && m.mean === 0 && m.over === 0, `${name}: ${m.error ?? `mean ${m.mean}, ${m.over}% of pixels differ`}`)
    } else {
      // B: where two surfaces are at one depth, which shows was the objects' sort and is the parts' order now.
      const limit = parityLimits[pass]
      const m = await compareShots(page, before[name], png)
      rows.push({ name, set: 'B', criterion: limit, ...rounded(m) })
      await keep(name, m)
      assert.ok(!m.error && m.mean <= limit.mean && m.over <= limit.over, `${name}: ${m.error ?? `mean ${m.mean.toFixed(4)}, > 8 ${m.over.toFixed(4)}% (limit ${limit.mean} / ${limit.over}%)`}`)
    }
  }
  assert.equal(rows.length, 6, 'both cameras, all three passes')
  // AC-4: the merged scene exported again is the same, pixel for pixel.
  const again = await exportEquivalence(browser)
  for (const [name, png] of Object.entries(again)) {
    const m = await compareShots(page, after[name], png, 0)
    rows.push({ name: `${name}-again`, criterion: 'merged, exported twice: pixel for pixel', ...rounded(m) })
    assert.ok(!m.error && m.mean === 0 && m.over === 0, `${name} exported again: ${m.error ?? `mean ${m.mean}`}`)
  }
  for (const view of ['a', 'b']) {
    const was = await equivalenceViewport({ nomerge: true, view })
    const now = await equivalenceViewport({ view })
    for (const look of ['clay', 'wire']) {
      const name = `viewport-${view}-${look}`
      const m = await compareShots(page, was[look], now[look])
      rows.push({ name, criterion: parityLimits.line, ...rounded(m) })
      await keep(name, m)
      assert.ok(!m.error && m.mean <= parityLimits.line.mean && m.over <= parityLimits.line.over, `${name}: ${m.error ?? `mean ${m.mean.toFixed(4)}, > 8 ${m.over.toFixed(4)}%`}`)
    }
  }
  if (dir) await writeFile(`${dir}/p1-parity.json`, `${JSON.stringify({ chromium: browser.version(), backend: 'swiftshader', rows }, null, 2)}\n`)
  await page.context().close()
})

/** Mean and p95 frame times while the view turns, and what the last frame drew (SceneRenderer.lastFrame). */
async function stressFrames(page, warm = 1000, ms = 4000) {
  await orbitFrames(page, warm)
  const stats = frameStats(await orbitFrames(page, ms))
  const last = await page.evaluate(() => window.__sceneGPU.lastFrame)
  return { mean: Number(stats.mean.toFixed(2)), p95: Number(stats.p95.toFixed(2)), frames: stats.frames, draws: last.draws, triangles: last.triangles, cpu_ms: Number(last.cpuMs.toFixed(2)) }
}

/**
 * A stress scene on this machine's GPU in each look, merged or each part on
 * its own: a page each, opened in its look (the saved view's display), so a
 * scene that takes seconds a frame needs no click; slow skips waiting for
 * the picture to settle.
 */
async function stressRun(gpu, scene, { nomerge = false, slow = false } = {}) {
  const out = {}
  const looks = [
    ['clay', 'solid', 'workbench'],
    ['preview', 'preview', 'workbench'],
    ['workbench', 'rendered', 'workbench'],
    ['realtime_gi', 'rendered', 'realtime_gi'],
  ]
  for (const [label, display, engine] of looks) {
    const context = await gpu.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 })
    const view = { camera: null, selection: { selected: [], active: null }, tool: 'box', toolbar: true, sidebar: true, history: false, display }
    await context.addInitScript(([key, v]) => localStorage.setItem(key, JSON.stringify(v)), [`creative-scene-view:qa-account:${DOC}`, view])
    context.setDefaultTimeout(slow ? 600_000 : 30_000)
    const server = new SceneServer()
    stressSeed(server, scene)
    server.scene.render = { ...server.scene.render, engine }
    const { page, errors } = await open(server, { context, query: nomerge ? '?nomerge=1' : '' })
    const { x, y } = await viewportCenter(page)
    await page.mouse.move(x, y)
    if (slow) await sleep(5000)
    else await settledShot(page, { x: x - 50, y: y - 50, width: 100, height: 100 })
    out[label] = await stressFrames(page, slow ? 500 : 1000, slow ? 3000 : 4000)
    assert.deepEqual(errors, [], errors.join('\n'))
    await context.close()
  }
  return out
}

// SCENE_E2E_PERF (this machine's GPU), with SCENE_E2E_PERF_OUT=<dir> for p1-perf.json:
// the stress scenes merged and each part on its own (AC-1, AC-5 baseline), the GI picture against it (AC-2),
// and the limit model's merge and a click, merged and not.
if (process.env.SCENE_E2E_PERF) await check('P1 AC-1: a model of a thousand parts turns at 60 fps in every look, its draws independent of its parts', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const record = { machine: machineInfo(), chromium: gpu.version(), viewport: '1600 × 1000, 2× pixels', shader_cache: 'warm (one second of frames before measuring)', scenes: {} }
    const scenes = { multi_part: await multiPart(), primitives: primitives(), scale: await scaleScene() }
    for (const [name, scene] of Object.entries(scenes)) {
      // Each part on its own, the scale scene draws some 200 000 meshes a frame: seconds a frame.
      record.scenes[name] = { before: await stressRun(gpu, scene, { nomerge: true, slow: name === 'scale' }), after: await stressRun(gpu, scene) }
      console.log(`P1 ${name}: ${JSON.stringify(record.scenes[name])}`)
    }
    const multi = record.scenes.multi_part.after
    for (const [look, r] of Object.entries(multi)) assert.ok(r.mean <= 16.7, `${look}: mean frame ${r.mean} ms`)
    assert.ok(multi.clay.draws <= 40, `clay draws ${multi.clay.draws} a frame`)

    // AC-2 on this GPU: the real-time GI picture, the glass by itself where hiding it changes the picture.
    const gi = { before: await exportEquivalence(gpu, { nomerge: true, engine: 'realtime_gi' }), after: await exportEquivalence(gpu, { engine: 'realtime_gi' }), bare: await exportEquivalence(gpu, { engine: 'realtime_gi', hide: ['glassx'] }) }
    const page = await (await gpu.newContext()).newPage()
    record.gi = {}
    for (const name of ['shota-lit', 'shotb-lit']) {
      const m = await compareShots(page, gi.before[name], gi.after[name])
      record.gi[name] = rounded(m)
      if (process.env.SCENE_E2E_PERF_OUT && m.sheet) await writeFile(`${process.env.SCENE_E2E_PERF_OUT}/p1-gi-${name}.jpg`, m.sheet)
      assert.ok(!m.error && m.mean <= parityLimits.lit.mean && m.over <= parityLimits.lit.over, `GI ${name}: ${m.error ?? `mean ${m.mean.toFixed(4)}, > 8 ${m.over.toFixed(4)}%`}`)
    }
    const glass = await maskedCompare(page, gi.before['shota-lit'], gi.after['shota-lit'], gi.bare['shota-lit'])
    record.gi.glass = glass
    assert.ok(glass.pixels > 1000, `the glass covers ${glass.pixels} pixels`)
    assert.ok(glass.mean <= parityLimits.lit.mean && glass.over <= parityLimits.lit.over, `GI glass: mean ${glass.mean}, > 8 ${glass.over}%`)
    await page.context().close()

    record.limit_model = await limitModelTimes()
    console.log(`P1 limit model: ${JSON.stringify(record.limit_model)}`)
    if (process.env.SCENE_E2E_PERF_OUT) await writeFile(`${process.env.SCENE_E2E_PERF_OUT}/p1-perf.json`, `${JSON.stringify(record, null, 2)}\n`)
  } finally {
    await gpu.close()
  }
})

/** Differences between a and b where bare (the picture without the glass) differs from b: the glass and what it changes. */
async function maskedCompare(page, a, b, bare) {
  return page.evaluate(async (srcs) => {
    const load = (src) => new Promise((resolve) => { const i = new Image(); i.onload = () => resolve(i); i.src = src })
    const imgs = await Promise.all(srcs.map(load))
    const data = imgs.map((img) => {
      const c = document.createElement('canvas')
      c.width = img.width
      c.height = img.height
      const g = c.getContext('2d')
      g.drawImage(img, 0, 0)
      return g.getImageData(0, 0, img.width, img.height).data
    })
    const [p, q, r] = data
    let pixels = 0
    let sum = 0
    let over = 0
    for (let k = 0; k < p.length; k += 4) {
      let glass = 0
      for (let c = 0; c < 3; c++) glass = Math.max(glass, Math.abs(q[k + c] - r[k + c]))
      if (glass <= 8) continue
      pixels++
      let most = 0
      for (let c = 0; c < 3; c++) {
        const d = Math.abs(p[k + c] - q[k + c])
        sum += d
        most = Math.max(most, d)
      }
      if (most > 8) over++
    }
    return { pixels, mean: Number((sum / Math.max(pixels * 3, 1)).toFixed(4)), over: Number(((over / Math.max(pixels, 1)) * 100).toFixed(4)) }
  }, [a, b, bare].map((png) => `data:image/png;base64,${png.toString('base64')}`))
}

/**
 * The model at the triangle limit in 2000 parts, in Node (V8, as the page's
 * main thread): partsOf with and without the merge, and a click's pick
 * through an instance of it before snapping has made a BVH.
 */
async function limitModelTimes() {
  const { partsOf } = await import('../src/creative-scene/models/cache.ts')
  const { parseGLB } = await import('../src/creative-scene/sandbox/gltf.ts')
  const { raycastPieces } = await import('../src/creative-scene/placement/raycast.ts')
  const { Mesh, Group, Raycaster, MeshBasicMaterial, DoubleSide } = await import('three')
  const { glb } = await capModel()
  const bytes = () => glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength)
  const timed = async (nomerge) => {
    globalThis.__sceneNoMerge = nomerge
    try {
      const root = await parseGLB(bytes())
      const started = performance.now()
      const parts = partsOf(root)
      return { parts, ms: performance.now() - started }
    } finally {
      delete globalThis.__sceneNoMerge
    }
  }
  const click = (parts, pick) => {
    const group = new Group()
    const material = new MeshBasicMaterial({ side: DoubleSide })
    for (const p of parts.meshes) {
      const m = new Mesh(p.geometry, material)
      if (pick) m.raycast = pick
      group.add(m)
    }
    group.scale.setScalar(4)
    group.updateMatrixWorld(true)
    const raycaster = new Raycaster()
    const times = []
    for (let i = 0; i < 20; i++) {
      raycaster.ray.origin.set(-2 + i * 0.2, 6, 3)
      raycaster.ray.direction.set(0, -1, -0.5).normalize()
      const started = performance.now()
      raycaster.intersectObject(group, true)
      times.push(performance.now() - started)
    }
    times.sort((a, b) => a - b)
    return Number(times[10].toFixed(2))
  }
  const before = await timed(true)
  const after = await timed(false)
  return {
    triangles: 2000 * 144,
    parts: { before: before.parts.meshes.length, after: after.parts.meshes.length },
    merge_ms: { before: Number(before.ms.toFixed(1)), after: Number(after.ms.toFixed(1)) },
    click_median_ms: { before: click(before.parts), after_by_piece: click(after.parts, raycastPieces), after_whole_geometry: click(after.parts) },
  }
}

// --- S2 scene-probe-gi ---------------------------------------------------------

// A page of the probes' own: a small scene built in three on its own device, a base made for it as an export's,
// and a picture's probe volume stepped (render/probes/volume.ts), its data read back.
const probesFixture = new URL('../.scene-probes-qa.html', import.meta.url)
await writeFile(
  probesFixture,
  `<html><body><script>window.__sceneTest = true</script><script type="module">
import * as THREE from 'three';
import { createRenderer } from '/src/creative-scene/render/gpu.ts';
import { TraceBase } from '/src/creative-scene/render/trace/base.ts';
import { ProbeVolume } from '/src/creative-scene/render/probes/volume.ts';
import { makeMaterial } from '/src/creative-scene/materials/instances.ts';
import { PROBES, spacingOf } from '/src/creative-scene/render/probes/cascade.ts';
// A floor, a wall the sun lights from +x, a solid block; no environment (a miss is black). Z up, as the editor's
// world is (space.ts): the probes' boxes reach ahead horizontally.
window.__probeSmoke = async (frames) => {
  const gpu = await createRenderer({ canvas: document.createElement('canvas'), output: 'direct', role: 'offscreen' });
  const scene = new THREE.Scene();
  const paint = (c) => makeMaterial({ kind: 'pattern', id: 'paint@1', params: { color: c, roughness: 0.5, metalness: 0 } }, false);
  const add = (id, size, at, color) => {
    const g = new THREE.Group();
    g.userData = { objectID: id };
    const geometry = new THREE.BoxGeometry(...size);
    geometry.userData.traceKey = 'qa:' + id;
    const m = new THREE.Mesh(geometry, paint(color));
    m.position.set(...at);
    g.add(m);
    scene.add(g);
  };
  add('floor', [8, 8, 0.1], [0, 0, -0.05], '#ffffff');
  add('wall', [0.1, 8, 3], [-2, 0, 1.5], '#ffffff');
  add('block', [1, 1, 1], [1, -1, 0.5], '#ff0000');
  const sun = new THREE.DirectionalLight(0xffffff, 3);
  sun.position.set(5, -1, 4);
  sun.castShadow = true;
  scene.add(sun, sun.target);
  scene.updateMatrixWorld();
  const base = new TraceBase(gpu, scene, { incremental: false });
  if (!(await base.ready(30000))) return { error: 'not ready', state: base.state };
  const camera = new THREE.PerspectiveCamera(50, 1.5, 0.1, 100);
  camera.up.set(0, 0, 1);
  camera.position.set(0, -3, 1.4);
  camera.lookAt(0, 0, 1);
  camera.updateMatrixWorld();
  const volume = new ProbeVolume(gpu.renderer, base.handle(), scene, base, camera, 'picture', (a) => gpu.release(a));
  // The kernels build in the background; a step before then does nothing.
  await volume.compiled();
  const started = performance.now();
  for (let f = 0; f < frames; f++) {
    base.sync();
    volume.step(f, camera);
  }
  await gpu.settle();
  const ms = performance.now() - started;
  const d = await volume.inspect();
  const s = spacingOf(0);
  const at = (p) => [0, 1, 2].map((k) => (d.cells[4 * p + k] + 0.5) * s);
  const lum = (p) => {
    let sum = 0;
    for (let t = 0; t < 64; t++) sum += 0.2126 * d.irradiance[4 * (p * 64 + t)] + 0.7152 * d.irradiance[4 * (p * 64 + t) + 1] + 0.0722 * d.irradiance[4 * (p * 64 + t) + 2];
    return sum / 64;
  };
  const level0 = Array.from({ length: PROBES }, (_, p) => p);
  const finite = d.irradiance.every(Number.isFinite) && d.offsets.every(Number.isFinite);
  // The block's whole inside (0.5–1.5, −1.5–−0.5, 0–1): 4 × 4 × 4 probe centres.
  const inBlock = level0.filter((p) => { const [x, y, z] = at(p); return Math.abs(x - 1) < 0.5 && Math.abs(y + 1) < 0.5 && z > 0 && z < 1; });
  const byWall = level0.filter((p) => { const [x, y, z] = at(p); return x > -1.9 && x < -1.4 && z > 1 && z < 2 && Math.abs(y) < 1; });
  const open = level0.filter((p) => { const [x, y, z] = at(p); return x > -1 && x < 0 && z > 1 && z < 2 && Math.abs(y) < 1; });
  const mean = (list, f) => list.reduce((n, p) => n + f(p), 0) / Math.max(list.length, 1);
  const out = {
    ms, allocated: volume.allocated, levels: volume.levels, finite, origins: d.origins.slice(0, volume.levels),
    ages: [Math.min(...level0.map((p) => d.ages[4 * p])), Math.max(...level0.map((p) => d.ages[4 * p]))],
    off: level0.filter((p) => d.offsets[4 * p + 3] < 0.5).length,
    block: { probes: inBlock.length, off: inBlock.filter((p) => d.offsets[4 * p + 3] < 0.5).length },
    wall: { probes: byWall.length, luma: mean(byWall, lum) },
    open: { probes: open.length, luma: mean(open, lum) },
    computeFailed: gpu.computeFailed(),
  };
  volume.dispose();
  base.dispose();
  gpu.dispose();
  return out;
};
window.__ready = true;
</script></body></html>`,
)

// SCENE_E2E_PROBES: the probes' functions on the GPU against JS (S2 design「验证与交付」): each slot's world cell and
// back, negative cells included; the octahedral map.
if (process.env.SCENE_E2E_PROBES) await check('probes: the grid and the octahedral map compute on the GPU as in JS, negative cells included', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const page = await (await gpu.newContext()).newPage()
    await page.goto(`${base}/.scene-gi-qa.html`)
    await page.waitForFunction(() => window.__ready === true)
    const out = await page.evaluate(async () => {
      const { createRenderer } = await import('/src/creative-scene/render/gpu.ts')
      const { probeGridCheck } = await import('/src/creative-scene/render/trace/checks.ts')
      const gpu = await createRenderer({ canvas: document.createElement('canvas'), output: 'direct', role: 'offscreen' })
      try {
        return await probeGridCheck(gpu.renderer)
      } finally {
        gpu.dispose()
      }
    })
    console.log(`  ${JSON.stringify(out)}`)
    assert.equal(out.cells, out.tried, 'every slot’s world cell')
    assert.equal(out.slots, out.tried, 'every cell’s slot')
    assert.equal(out.encoded, out.directions, 'every direction encoded')
    assert.equal(out.decoded, out.directions, 'and decoded back')
  } finally {
    await gpu.close()
  }
})

// SCENE_E2E_PROBES: a picture's volume on a small scene (S2 tasks 4.2): the kernels build and run on this device,
// what they gather is finite, lit where the sun's wall bounces, the probes inside a block switch off once their
// relocation window closes, every probe updated every frame.
if (process.env.SCENE_E2E_PROBES) await check('probes: a picture’s volume gathers on this device: finite, lit by the bounce, off inside a block', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const page = await (await gpu.newContext()).newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
    await page.goto(`${base}/.scene-probes-qa.html`)
    await page.waitForFunction(() => window.__ready === true)
    const out = await page.evaluate((frames) => window.__probeSmoke(frames), 64)
    console.log(`  ${JSON.stringify(out)}`)
    assert.deepEqual(errors, [], errors.join('\n').slice(0, 3000))
    assert.ok(!out.error, out.error)
    assert.equal(out.computeFailed, false)
    assert.ok(out.finite, 'no NaN or infinity')
    assert.deepEqual(out.ages, [64, 64], 'every probe of level 0 updated each of 64 frames')
    assert.ok(out.block.probes === 64 && out.block.off === out.block.probes, `inside the block: ${out.block.off} of ${out.block.probes} off`)
    assert.equal(out.off, out.block.probes, 'none off outside it')
    assert.ok(out.wall.luma > 0 && out.open.luma > 0, 'light gathered')
  } finally {
    await gpu.close()
  }
})

// SCENE_E2E_PROBES=<dir>: S2's checks on this machine's GPU. S2-U1 first: a compute pass writes an RGBA16F
// storage texture, the next loads it back and samples it at an explicit level (render/trace/checks.ts atlasCheck).
if (process.env.SCENE_E2E_PROBES) await check('probes: S2-U1, compute writes an RGBA16F storage texture, then loads and samples it at an explicit level', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const page = await (await gpu.newContext()).newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
    await page.goto(`${base}/.scene-gi-qa.html`)
    await page.waitForFunction(() => window.__ready === true)
    const out = await page.evaluate(async () => {
      const { createRenderer } = await import('/src/creative-scene/render/gpu.ts')
      const { atlasCheck } = await import('/src/creative-scene/render/trace/checks.ts')
      const gpu = await createRenderer({ canvas: document.createElement('canvas'), output: 'direct', role: 'offscreen' })
      try {
        return { backend: gpu.backend, ...(await atlasCheck(gpu.renderer)) }
      } finally {
        gpu.dispose()
      }
    })
    console.log(`  ${JSON.stringify(out)}`)
    assert.deepEqual(errors, [])
    assert.equal(out.backend, 'webgpu')
    assert.equal(out.stored, out.texels, 'every texel loads back as written')
    assert.equal(out.sampled, out.samples, `every sample bilinear within tolerance (worst ${out.worst})`)
  } finally {
    await gpu.close()
  }
})

/**
 * The views AC-S2-2 compares with the per-pixel reference (S2 design「验证与交付」): the three scenes from their
 * cameras, and thin-wall twice more from farther, its walls in level 1 alone (from a corner across the room,
 * 5.5 m: past level 0's 3 m ahead) and in level 2 alone (from outside, 5.5 m off the window at 85 mm, the room
 * 6–9.5 m away: past level 1's 6 m, two cells inside level 2's 12 m; the room is wholly in level 1's box from
 * anywhere inside it). gi-regions.json names each view's regions.
 */
const probeViews = [
  { view: 'cornell', scene: 'cornell' },
  { view: 'thin-wall', scene: 'thin-wall' },
  { view: 'thin-wall@level1', scene: 'thin-wall', camera: { position: [1.9, 1.5, 1.9], rotation: [0, 0.382683, 0, 0.92388] } },
  { view: 'thin-wall@level2', scene: 'thin-wall', camera: { position: [-7.5, 1.6, 0], rotation: [0, -0.707107, 0, 0.707107], focal_mm: 85 } },
  { view: 'physical-noon', scene: 'physical-noon' },
  // Pulled back past the scene (S2 task 5.2a): the levels follow the camera, and the coarsest fades out softly.
  { view: 'cornell@mid', scene: 'cornell', camera: { position: [0, 1.5, 10], rotation: [0, 0, 0, 1], focal_mm: 50 } },
  { view: 'cornell@far', scene: 'cornell', camera: { position: [0, 1.5, 18], rotation: [0, 0, 0, 1], focal_mm: 85 } },
  { view: 'thin-wall@far', scene: 'thin-wall', camera: { position: [-16, 1.6, 0], rotation: [0, -0.707107, 0, 0.707107], focal_mm: 85 } },
  { view: 'physical-noon@far', scene: 'physical-noon', camera: { position: [0, 3, 20], rotation: [-0.049742, 0, 0, 0.998762] } },
]

// SCENE_E2E_PROBES (=<dir>: the pictures and probes.json there): the numbers S2's AC-S2-1 and AC-S2-2 are
// judged by (S2 tasks 5.1, judged in 5.2). AC-S2-2: each view's lit picture, its regions' indirect irradiance
// from the probes against the per-pixel reference (256 paths a pixel, 3 hits, the probes read at the last), and
// the two irradiances as pictures. AC-S2-1: backlit-room's left wall, out of the sun, at 45° and 100° and swept
// from 30° to 120° (pointAcrossViews, pointsAcrossViews), as gi-baseline took it before S2. SCENE_E2E_PROBE_VIEWS=<a,b>
// takes those views alone and skips AC-S2-1; SCENE_E2E_PROBE_RAW=1 writes the two irradiances as numbers too.
if (process.env.SCENE_E2E_PROBES) await check('probes: AC-S2-1 and AC-S2-2, the numbers: the left wall across views, each region against a per-pixel reference', async () => {
  const dir = process.env.SCENE_E2E_PROBES === '1' ? null : process.env.SCENE_E2E_PROBES
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const page = await (await gpu.newContext()).newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
    await page.goto(`${base}/.scene-gi-qa.html`)
    await page.waitForFunction(() => window.__ready === true)
    const record = { machine: machineInfo(), chromium: gpu.version(), views: {} }
    for (const v of probeViews.filter((p) => !process.env.SCENE_E2E_PROBE_VIEWS || process.env.SCENE_E2E_PROBE_VIEWS.split(',').includes(p.view))) {
      const scene = shooterScene(v.scene, (s) => {
        realtimeGI(s)
        const shot = s.objects.find((o) => o.kind === 'camera')
        if (v.camera) Object.assign(shot.transform, { position: v.camera.position, rotation: v.camera.rotation })
        if (v.camera?.focal_mm) shot.camera.focal_mm = v.camera.focal_mm
      })
      const out = await page.evaluate(([s, r]) => window.__probeRegions(s, 1024, r), [scene, { regions: giRegions[v.view] ?? {}, width: Number(process.env.SCENE_E2E_PROBE_WIDTH ?? 384), passes: 32, bounces: Number(process.env.SCENE_E2E_PROBE_BOUNCES ?? 3), raw: Boolean(process.env.SCENE_E2E_PROBE_RAW) }])
      assert.ok(!out.error, `${v.view}: ${out.error}`)
      const { png, drawnPng, referencePng, raw, ...numbers } = out
      record.views[v.view] = numbers
      const regions = Object.entries(numbers.regions).map(([n, r]) => `${n} ${r.error >= 0 ? '+' : ''}${(r.error * 100).toFixed(0)} % (cover ${r.coverage.toFixed(2)})`)
      console.log(`  ${v.view}: ${numbers.pathsPerPixel} paths a pixel in ${numbers.ms} ms, levels ${JSON.stringify(numbers.levels)}; mean difference ${(numbers.meanDifference * 100).toFixed(1)} %; ${regions.join(', ') || 'no regions yet'}`)
      if (dir) for (const [kind, data] of [['lit', png], ['probes', drawnPng], ['reference', referencePng]]) await writeFile(`${dir}/${v.view}-${kind}.png`, Buffer.from(data, 'base64'))
      if (dir && raw) await writeFile(`${dir}/${v.view}-irradiance.json`, JSON.stringify({ width: numbers.width, height: numbers.height, ...raw }))
      for (const [n, r] of Object.entries(numbers.regions)) assert.ok(r.pixels > 0 && Number.isFinite(r.error), `${v.view} ${n}: ${JSON.stringify(r)}`)
      assert.ok(Number.isFinite(numbers.meanDifference), `${v.view}: the mean difference ${numbers.meanDifference}`)
    }
    if (process.env.SCENE_E2E_PROBE_VIEWS) return
    const views = await pointAcrossViews(page, 'backlit-room', [-2.49, 1.2, 1.4], [45, 100])
    record.lit_wall_in_view = { scene: 'backlit-room', point: [-2.49, 1.2, 1.4], views, ratio: views[1].luma / views[0].luma }
    const wall = [-2.4, -1.2, 0, 1.2, 2.4].flatMap((z) => [0.9, 1.8].map((y) => [-2.49, y, z]))
    const sweep = await pointsAcrossViews(page, 'backlit-room', wall, [30, 45, 60, 75, 90, 105, 120])
    const mean = sweep.views.reduce((a, s) => a + s.mean, 0) / sweep.views.length
    // Two readings (evidence/README.md): each view's mean over all views'; and each point at each yaw it is in view
    // at over its own mean there, which leaves out which part of the wall a view shows.
    const perPoint = wall.map((_, k) => {
      const seen = sweep.views.map((s) => s.lumas[k]).filter((l) => l !== null)
      const own = seen.reduce((a, l) => a + l, 0) / seen.length
      return sweep.views.map((s) => (s.lumas[k] === null ? null : s.lumas[k] / own))
    })
    const pointRatios = perPoint.flat().filter((r) => r !== null)
    record.left_wall_sweep = { ...sweep, ratios: sweep.views.map((s) => s.mean / mean), perPoint, perPointRange: [Math.min(...pointRatios), Math.max(...pointRatios)] }
    console.log(`  AC-S2-1: the left wall at 100° over 45° ${record.lit_wall_in_view.ratio.toFixed(3)}; swept, each view over their mean ${record.left_wall_sweep.ratios.map((r) => r.toFixed(3)).join(', ')}; each point over its own mean ${record.left_wall_sweep.perPointRange.map((r) => r.toFixed(3)).join('–')}`)
    if (dir) await writeFile(`${dir}/probes.json`, `${JSON.stringify(record, null, 2)}\n`)
    assert.deepEqual(errors, [], errors.join('\n'))
  } finally {
    await gpu.close()
  }
})

// SCENE_E2E_PROBE_EXPORT (=<dir>: export.json and the pictures there): S2-U9 and the time limit's probes (S2 task
// 5.4). Each reference scene's 2K lit export with the probes updated every frame after the warm-up (as shipped) and
// frozen as it left them (gpu.ts probeAfterWarm): the times, the warm-up's (gpu.ts lastWarm), and how far the two
// pictures are apart. Each first exported once more, its shaders compiled. Within the estimate engines.ts gives.
if (process.env.SCENE_E2E_PROBE_EXPORT) await check('probes: 5.4, a picture’s probes updated or frozen after the warm-up: times and pictures, within the estimate', async () => {
  const dir = process.env.SCENE_E2E_PROBE_EXPORT === '1' ? null : process.env.SCENE_E2E_PROBE_EXPORT
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const page = await (await gpu.newContext()).newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.goto(`${base}/.scene-hidden-qa.html`)
    await page.waitForFunction(() => window.__ready === true)
    const { frames, estimate } = await page.evaluate(async () => {
      const e = await import('/src/creative-scene/render/engines.ts')
      const frames = e.drawnFrames('realtime_gi', 'export')
      return { frames, estimate: e.estimateMs('realtime_gi', 2048, 1365, frames, 'image/png', true) }
    })
    const timed = (doc, plan, keep, after) => page.evaluate(async ([doc, plan, keep, after, off]) => {
      window.__sceneGPU.probeAfterWarm = after
      window.__sceneGPU.traceOff = off
      const drawn = window.__sceneGPU.picturesWithProbes
      const started = performance.now()
      await window.__export(doc, plan, keep)
      return { ms: performance.now() - started, warm: window.__sceneGPU.lastWarm, withProbes: window.__sceneGPU.picturesWithProbes - drawn }
    }, [doc, plan, keep, after, process.env.SCENE_E2E_PROBE_EXPORT_TRACE_OFF === '1'])
    const rows = []
    // Every scene measured before the estimate is judged.
    const over = []
    // SCENE_E2E_PROBE_EXPORT_SCENES=<a,b>: those scenes alone; none with an empty list.
    for (const name of (process.env.SCENE_E2E_PROBE_EXPORT_SCENES ?? 'cornell,thin-wall,physical-noon').split(',').filter(Boolean)) {
      const server = new SceneServer()
      referenceScene(server, name, realtimeGI)
      server.scene.render.resolution = '2k'
      const doc = { scene: server.scene, models: {}, revision: '1' }
      const plan = { cameraObjectIDs: [server.scene.objects.find((o) => o.kind === 'camera').id], passes: ['lit'] }
      await timed(doc, plan, `${name}-first`, 'update')
      const update = await timed(doc, plan, `${name}-update`, 'update')
      const freeze = await timed(doc, plan, `${name}-freeze`, 'freeze')
      const [d] = await page.evaluate(([a, b]) => window.__differ(a, b), [`${name}-update`, `${name}-freeze`])
      const perFrame = (update.ms - freeze.ms) / (frames - 1)
      const row = { name, frames, updateMs: Math.round(update.ms), freezeMs: Math.round(freeze.ms), warm: update.warm, probeMsPerFrame: Number(perFrame.toFixed(2)), apart: d, estimateMs: Math.round(estimate) }
      rows.push(row)
      console.log(`  ${name}: updated ${row.updateMs} ms, frozen ${row.freezeMs} ms (${perFrame.toFixed(1)} ms a frame drawn); the warm-up ${Math.round(update.warm.ms)} ms over ${update.warm.levels} levels; apart at most ${d.max}, ${(d.over * 100).toFixed(3)} % by more than 8; the estimate ${row.estimateMs} ms`)
      assert.equal(update.withProbes, 1, `${name}: the picture drew the probes`)
      if (update.ms > estimate) over.push(`${name}: ${row.updateMs} ms, over the estimate ${row.estimateMs}`)
      if (dir) {
        for (const k of ['update', 'freeze']) {
          const b64 = await page.evaluate(async (key) => {
            const bytes = new Uint8Array(await window.__kept[key][0].arrayBuffer())
            let s = ''
            for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
            return btoa(s)
          }, `${name}-${k}`)
          await writeFile(`${dir}/export-${name}-${k}.png`, Buffer.from(b64, 'base64'))
        }
      }
    }
    if (dir) await writeFile(`${dir}/export.json`, `${JSON.stringify({ machine: machineInfo(), rows }, null, 2)}\n`)
    // SCENE_E2E_PROBE_EXPORT_REPEAT=n: cornell's camera exported n times, each against the one before (AC-S2-4).
    if (process.env.SCENE_E2E_PROBE_EXPORT_REPEAT) await page.evaluate(([off]) => { window.__sceneGPU.probeDigest = true; window.__sceneGPU.probesOff = off }, [process.env.SCENE_E2E_PROBE_EXPORT_UNDRAWN === '1'])
    for (let n = 0; n < Number(process.env.SCENE_E2E_PROBE_EXPORT_REPEAT ?? 0); n++) {
      const server = new SceneServer()
      referenceScene(server, 'cornell', realtimeGI)
      const doc = { scene: server.scene, models: {}, revision: '1' }
      const plan = { cameraObjectIDs: [server.scene.objects.find((o) => o.kind === 'camera').id], passes: ['lit'] }
      const r = await timed(doc, plan, `repeat${n}`, 'update')
      const [d] = n === 0 ? [{ max: 0, over: 0 }] : await page.evaluate(async ([a, b]) => {
        const pixels = async (blob) => {
          const bitmap = await createImageBitmap(blob)
          const c = new OffscreenCanvas(bitmap.width, bitmap.height)
          const g = c.getContext('2d')
          g.drawImage(bitmap, 0, 0)
          return { data: g.getImageData(0, 0, c.width, c.height).data, width: c.width, height: c.height }
        }
        const [p, q] = await Promise.all([pixels(window.__kept[a][0]), pixels(window.__kept[b][0])])
        let max = 0
        let count = 0
        const box = [Infinity, Infinity, -1, -1]
        for (let k = 0; k < p.data.length; k += 4) {
          const v = Math.max(Math.abs(p.data[k] - q.data[k]), Math.abs(p.data[k + 1] - q.data[k + 1]), Math.abs(p.data[k + 2] - q.data[k + 2]))
          if (v === 0) continue
          max = Math.max(max, v)
          count++
          const x = (k / 4) % p.width
          const y = Math.floor(k / 4 / p.width)
          box[0] = Math.min(box[0], x / p.width); box[1] = Math.min(box[1], y / p.height); box[2] = Math.max(box[2], x / p.width); box[3] = Math.max(box[3], y / p.height)
        }
        return [{ max, count, box: box.map((v) => Number(v.toFixed(3))) }]
      }, [`repeat${n - 1}`, `repeat${n}`])
      console.log(`  repeat ${n}: apart from the one before at most ${d.max}, ${d.count ?? 0} pixels within ${JSON.stringify(d.box ?? null)} of the picture; the probes' digests after the warm-up and the last frame ${JSON.stringify(r.warm?.digests)}`)
    }
    assert.deepEqual(over, [], over.join('\n'))
    assert.deepEqual(errors, [], errors.join('\n'))
  } finally {
    await gpu.close()
  }
})

// SCENE_E2E_PROBE_EDITS (=<dir>: edits.json there): AC-S2-3 in the viewport (S2 task 5.3). cornell's cube grabbed
// and dragged along x, cornell's spot turned off, physical-noon's sun lowered (its clock from 12:00 to 15:30). Measured as S0 measured
// it (trace-spike research probes.md「闪烁」): through the scene's camera, the viewport's picture as the probes light
// it (gpu.ts probeView), gi-regions.json's regions' means, read as the viewport draws on by itself, by the frames since the edit (each level's least
// edit age times its period, the slowest's: gpu.ts probeMean). Every region within 10 % of where it settles by 24
// frames; while dragging, the volume drawn kept and no probe's data age back under A0, so their coverage stays;
// still, the viewport stops at its own count (SceneRenderer settleFrames), within 64, and over eight frames more a
// pixel moves by under 1 % of the mean a frame. SCENE_E2E_PROBE_FOLLOW_VIDEO=1 records the drag twice more into
// <dir>, A0 = 12 with α = 0 (as shipped) and with α = 0.5 (gpu.ts probeFollow), for S2-U5. SCENE_E2E_PROBE_EDITS_HALL=1
// records S0's hall too, judged by nothing but errors (owner 2026-10-26): an instance moved, the sun turned; its
// picture's 3 × 3 regions from the hall's view, 480 frames stepped.
if (process.env.SCENE_E2E_PROBE_EDITS) await check('probes: AC-S2-3, an edit caught up within 24 frames, coverage kept while dragging; still, the viewport settles within 64 and stops', async () => {
  const dir = process.env.SCENE_E2E_PROBE_EDITS === '1' ? null : process.env.SCENE_E2E_PROBE_EDITS
  const gpu = await chromium.launch({ headless: true, args: metal })
  const A0 = 12
  const record = { machine: machineInfo(), edits: {} }
  const viewport = async (scene, { video, follow } = {}) => {
    const context = await gpu.newContext({ viewport: { width: 1280, height: 820 }, ...(video ? { recordVideo: { dir: video, size: { width: 1280, height: 820 } } } : {}) })
    if (follow !== undefined) await context.addInitScript((f) => { window.__sceneGPUHooks = { ...window.__sceneGPUHooks, probeFollow: f } }, follow)
    const server = new SceneServer()
    referenceScene(server, scene, realtimeGI)
    const opened = await open(server, { context })
    await shading(opened.page, '最终渲染')
    await traceReady(opened.page, scene, 60_000)
    await waitFor(async () => (await opened.page.evaluate(() => window.__sceneGPU.probeStats))?.drawn === true, `${scene}: the probes taken up`, 60_000)
    // Through the scene's camera, its regions where its picture's frame is in the viewport's.
    await opened.page.getByRole('treeitem', { name: 'shot' }).click()
    await opened.page.keyboard.press('Digit0')
    const frame = opened.page.locator('.cc-scene-camframe')
    await frame.waitFor()
    const fb = await frame.boundingBox()
    const { box } = await viewportCenter(opened.page)
    const rects = Object.values(giRegions[scene]).map(([x0, y0, x1, y1]) => [
      (fb.x - box.x + x0 * fb.width) / box.width, (fb.y - box.y + y0 * fb.height) / box.height,
      (fb.x - box.x + x1 * fb.width) / box.width, (fb.y - box.y + y1 * fb.height) / box.height,
    ])
    await viewportStill(opened.page, `${scene} through its camera`)
    return { context, server, rects, ...opened }
  }
  let rects = []
  // A reading's regions' means over the pixels hit, null where none is.
  const regionsOf = (v) => rects.map(([x0, y0, x1, y1]) => {
    let sum = 0
    let n = 0
    for (let y = Math.floor(y0 * v.height); y < Math.ceil(y1 * v.height); y++) {
      for (let x = Math.floor(x0 * v.width); x < Math.ceil(x1 * v.width); x++) {
        const l = v.lumas[y * v.width + x]
        if (l >= 0) {
          sum += l
          n++
        }
      }
    }
    return n > 0 ? sum / n : null
  })
  const read = (page) => page.evaluate(async () => {
    const [view, mean] = [await window.__sceneGPU.probeView(384), await window.__sceneGPU.probeMean()]
    return view && mean && view.serial === mean.serial ? { ...view, ages: mean.ages } : null
  })
  // Read back while editing, the viewport drawing as the edit asks; then a frame at a time, each read, 64 of them.
  const follow = async (page, edit, steps = 64) => {
    const before = await read(page)
    const stats = await page.evaluate(() => window.__sceneGPU.probeStats)
    await page.evaluate(() => { window.__sceneGPU.viewportHold = true })
    let editing = true
    // Settled either way, so a reading that throws does not leave the edit's rejection unhandled.
    const edited = edit().finally(() => (editing = false))
    edited.catch(() => {})
    const samples = []
    // Volumes other than the one drawn before the edit: a cold start, its coverage from 0 (S2 design B2).
    const volumes = new Set()
    // Before the edit lands every level's least edit age is past the warm-up's; after, it counts from 0 again.
    const landed = (m) => m.ages.every((a, l) => a.edit < before.ages[l].edit)
    const sample = (m, during) => {
      if (m.serial !== before.serial) volumes.add(m.serial)
      else if (landed(m)) samples.push({ during, frames: Math.max(...m.ages.map((a, l) => a.edit * stats.periods[l])), regions: regionsOf(m), data: Math.min(...m.ages.map((a) => a.data)) })
    }
    while (editing) {
      const m = await read(page)
      if (m) sample(m, editing)
    }
    await edited
    // Landed: an external edit comes through the server's next answer; a frame drawn each wait, for what takes more
    // than one (a physical sky's light is made again a frame after its change: objects/Lighting.tsx).
    const started = Date.now()
    while (!landed(await read(page))) {
      if (Date.now() - started > 30_000) throw new Error('the edit never reached the probes')
      await sleep(50)
      await page.evaluate(() => window.__sceneGPU.redrawViewport(1))
    }
    for (let i = 0; i < steps && volumes.size === 0; i++) {
      sample(await read(page), false)
      await page.evaluate(() => window.__sceneGPU.redrawViewport(1))
    }
    assert.deepEqual([...volumes], [], `the probes drawn before the edit kept through it: volume ${before.serial} (${JSON.stringify(stats)}), then ${[...volumes].join(', ')}`)
    await page.evaluate(() => {
      window.__sceneGPU.viewportHold = false
      window.__sceneGPU.invalidateViewport()
    })
    await viewportStill(page, 'after the edit', 300_000)
    const stopped = await page.evaluate(() => ({ count: window.__sceneGPU.viewportFrames, settle: window.__sceneGPU.viewportSettle }))
    // Eight frames more: where it settles is their mean; the flicker each pixel's change a frame over the mean.
    const more = [await read(page)]
    for (let i = 0; i < 8; i++) {
      await page.evaluate(() => window.__sceneGPU.redrawViewport(1))
      more.push(await read(page))
    }
    const target = regionsOf(more[0]).map((_, k) => {
      const at = more.map((m) => regionsOf(m)[k])
      return at[0] === null ? null : at.reduce((a, v) => a + v, 0) / at.length
    })
    const flicker = more.slice(1).map((m, i) => {
      let d = 0
      let sum = 0
      let n = 0
      for (let p = 0; p < m.lumas.length; p++) {
        if (m.lumas[p] < 0 || more[i].lumas[p] < 0) continue
        d += Math.abs(m.lumas[p] - more[i].lumas[p])
        sum += m.lumas[p]
        n++
      }
      return d / Math.max(sum, 1e-12)
    })
    const was = regionsOf(before)
    // Two readings: off the settled value over it (the AC's words), and over the change too where that is larger
    // (what is left of the change: a light turned off settles near 0, where the first is ill-conditioned).
    const off = (s, change = false) => Math.max(...s.regions.map((v, k) => (v === null || target[k] === null ? 0 : Math.abs(v - target[k]) / Math.max(target[k], change && was[k] !== null ? Math.abs(was[k] - target[k]) : 0, 1e-6))))
    // Caught up: the frames after the edit from which every later reading is within 10 %.
    const after = samples.filter((s) => !s.during)
    const by = (change) => {
      const late = after.findIndex((_, i) => after.slice(i).every((s) => off(s, change) <= 0.1))
      return late < 0 ? null : after[late].frames
    }
    return {
      before: was, settled: target, periods: stats.periods,
      caughtUp: by(false), caughtUpOfChange: by(true), samples: samples.map((s) => ({ during: s.during, frames: s.frames, data: s.data, off: Number(off(s).toFixed(4)), offOfChange: Number(off(s, true).toFixed(4)) })),
      leastData: Math.min(...samples.map((s) => s.data)), stoppedAt: stopped.count, settleFrames: stopped.settle, flicker: flicker.map((f) => Number(f.toFixed(5))),
    }
  }
  const grab = async (page, steps = 30) => {
    await page.getByRole('treeitem', { name: 'cube' }).click()
    const { x, y } = await viewportCenter(page)
    await page.mouse.move(x, y)
    await page.keyboard.press('KeyG')
    await waitFor(async () => /移动/.test(await page.locator('.cc-scene-hint').textContent()), 'grab running')
    // Along x, within the room: past its walls the scene's bounds, and so its levels, would grow (volume.ts outgrown),
    // a volume of its own warming in the background (S2 task 5.2a), not what this follows.
    await page.keyboard.press('KeyX')
    // Over and back for a longer drag (the videos), 45 pixels at most.
    for (let i = 1; i <= steps; i++) {
      await page.mouse.move(x + 1.5 * (30 - Math.abs(30 - (i % 60))), y)
      await sleep(30)
    }
    await page.keyboard.press('Enter')
  }
  const failed = []
  try {
    // SCENE_E2E_PROBE_EDITS_HALL=only: the hall alone.
    for (const [name, scene, edit] of process.env.SCENE_E2E_PROBE_EDITS_HALL === 'only' ? [] : [
      // The camera view's picture is where the cube is: grabbed in it, along x.
      ['cube dragged', 'cornell', async (v) => {
        await grab(v.page)
        await waitFor(() => v.server.object('sobj_cube00000000000000000').transform.position[0] !== -0.9, 'the drag saved')
      }],
      ['spot off', 'cornell', async (v) => {
        const spot = v.server.object('sobj_spot00000000000000000')
        v.server.external([{ op: 'update_objects', updates: [{ object_id: spot.id, light: { ...spot.light, intensity: 0 } }] }])
        await v.page.evaluate(() => window.__invalidate())
      }],
      // Its sun from the place and the time: lowered by the clock, 12:00 to 15:30.
      ['sun lowered', 'physical-noon', async (v) => {
        const env = v.server.scene.environment
        v.server.external([{ op: 'set_environment', environment: { ...env, sky: { ...env.sky, local_time: '15:30' } } }])
        await v.page.evaluate(() => window.__invalidate())
      }],
    ]) {
      const v = await viewport(scene)
      rects = v.rects
      const levels = (await v.page.evaluate(() => window.__sceneGPU.probeStats)).levels
      const r = await follow(v.page, () => edit(v))
      const moved = Math.max(...r.before.map((b, k) => (b === null || r.settled[k] === null ? 0 : Math.abs(b - r.settled[k]) / Math.max(r.settled[k], 1e-6))))
      record.edits[name] = { scene, levels, moved, ...r }
      console.log(`  ${name} (${scene}, ${levels} levels, periods ${r.periods.join('/')}): regions ${r.before.map((b) => b?.toFixed(3)).join('/')} → ${r.settled.map((b) => b?.toFixed(3)).join('/')}; within 10 % by ${r.caughtUp} frames, of the change by ${r.caughtUpOfChange} (${r.samples.filter((s) => !s.during).length} readings after, ${r.samples.filter((s) => s.during).length} during); least data age ${r.leastData}; stopped at ${r.stoppedAt} of ${r.settleFrames}; flicker ${r.flicker.map((f) => (f * 100).toFixed(2)).join(', ')} %`)
      // Every edit measured before any is judged.
      if (!(r.caughtUp !== null && r.caughtUp <= 24)) failed.push(`${name}: within 10 % by 24 frames: ${r.caughtUp}`)
      if (!(r.leastData >= A0)) failed.push(`${name}: no probe's data cleared by the edit, the coverage kept: least data age ${r.leastData}`)
      if (!(r.stoppedAt === r.settleFrames && r.settleFrames <= 64)) failed.push(`${name}: stopped at its count, within 64: ${r.stoppedAt} of ${r.settleFrames}`)
      if (!(Math.max(...r.flicker) < 0.01)) failed.push(`${name}: under 1 % a frame once settled: ${r.flicker.join(', ')}`)
      assert.deepEqual(v.errors, [], v.errors.join('\n'))
      await v.context.close()
    }
    if (dir && process.env.SCENE_E2E_PROBE_FOLLOW_VIDEO) {
      for (const [name, f] of [['follow-alpha-0', 0], ['follow-alpha-0.5', 0.5]]) {
        const video = `${dir}/${name}`
        await mkdir(video, { recursive: true })
        const v = await viewport('cornell', { video, follow: f })
        await grab(v.page, 150)
        await viewportStill(v.page, `${name}: after the drag`)
        await v.context.close()
        console.log(`  ${name}: ${await v.page.video().path()}`)
      }
    }
    if (process.env.SCENE_E2E_PROBE_EDITS_HALL) {
      const hall = await hallScene()
      const context = await gpu.newContext({ viewport: { width: 1280, height: 820 } })
      await context.addInitScript(([key, view]) => localStorage.setItem(key, JSON.stringify(view)), [`creative-scene-view:qa-account:${DOC}`, hallView([])])
      const server = new SceneServer()
      hallSeed(server, hall)
      const { page, errors } = await open(server, { context })
      await hallReady(page, hall.objects.filter((o) => o.kind === 'model_instance' || o.kind === 'primitive').length, 'the hall')
      await waitFor(async () => (await page.evaluate(() => window.__sceneGPU.probeStats))?.drawn === true, 'the hall: the probes taken up', 300_000)
      await viewportStill(page, 'the hall', 300_000)
      rects = [0, 1, 2].flatMap((y) => [0, 1, 2].map((x) => [x / 3, y / 3, (x + 1) / 3, (y + 1) / 3]))
      const moved = hall.objects.find((o) => o.kind === 'model_instance')
      for (const [name, ops] of [
        ['hall: an instance moved', [{ op: 'update_objects', updates: [{ object_id: moved.id, transform: { ...moved.transform, position: [moved.transform.position[0] + 0.5, ...moved.transform.position.slice(1)] } }] }]],
        ['hall: the sun turned', [{ op: 'set_environment', environment: { ...server.scene.environment, sky: { ...server.scene.environment.sky, sun_azimuth_deg: 225 } } }]],
      ]) {
        const levels = (await page.evaluate(() => window.__sceneGPU.probeStats)).levels
        const r = await follow(page, async () => {
          server.external(ops)
          await page.evaluate(() => window.__invalidate())
        }, 480)
        record.edits[name] = { scene: 'hall', levels, ...r }
        console.log(`  ${name} (${levels} levels, periods ${r.periods.join('/')}): within 10 % by ${r.caughtUp} frames, of the change by ${r.caughtUpOfChange}; stopped at ${r.stoppedAt} of ${r.settleFrames}; flicker ${r.flicker.map((f) => (f * 100).toFixed(2)).join(', ')} %`)
      }
      assert.deepEqual(errors, [], errors.join('\n'))
      await context.close()
    }
    assert.deepEqual(failed, [], failed.join('\n'))
  } finally {
    if (dir) await writeFile(`${dir}/edits.json`, `${JSON.stringify(record, null, 2)}\n`)
    await gpu.close()
  }
})

// SCENE_E2E_PROBE_MIRROR=<dir>: a mirror in thin-wall's room and a red ball by its right wall (the owner's report,
// 2026-10-26: the ball's bounce on the wall brighter in the mirror than out of it, blue in the mirror where nothing
// blue is). A white metal at roughness 0 gives back what it sees: each point of the wall where the picture shows it
// and where the mirror shows it should be alike. The pictures, and those points' two colours.
if (process.env.SCENE_E2E_PROBE_MIRROR) await check('probes diag: a wall seen in a mirror and out of it', async () => {
  const dir = process.env.SCENE_E2E_PROBE_MIRROR
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const { page, errors } = await shooterPage(gpu)
    // The mirror's face, z = face, x across [mx0, mx1], y up to top; the ball by the right wall (x = 2).
    const [face, mx0, mx1, top] = [-1.875, -0.4, 1.6, 1.62]
    const ball = { centre: new Vector3(1.4, 0.42, -0.6), radius: 0.4 }
    const scene = shooterScene('thin-wall', (s) => {
      realtimeGI(s)
      const like = s.objects.find((o) => o.name === 'cabinet')
      s.objects = s.objects.filter((o) => o.name !== 'cabinet')
      s.objects.push(
        { ...structuredClone(like), id: 'sobj_mirror000000000000000', name: 'mirror', transform: { position: [(mx0 + mx1) / 2, 0.02, face - 0.025], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, primitive: { builtin: 'box@1', params: { width: mx1 - mx0, height: top - 0.02, depth: 0.05 } }, material_slots: { main: { preset: 'principled@1', params: { color: '#ffffff', metalness: 1, roughness: 0 } } } },
        { ...structuredClone(like), id: 'sobj_redball00000000000000', name: 'ball', transform: { position: [ball.centre.x, 0.02, ball.centre.z], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, primitive: { builtin: 'sphere@1', params: { radius: ball.radius, segments: 64 } }, material_slots: { main: { preset: 'paint@1', params: { color: '#b0201c' } } } },
      )
      const shot = s.objects.find((o) => o.kind === 'camera')
      const cam = new PerspectiveCamera()
      cam.position.set(-1.3, 1.4, 1.6)
      cam.lookAt(1.0, 0.7, -1.2)
      shot.transform.position = cam.position.toArray()
      shot.transform.rotation = cam.quaternion.toArray()
      shot.camera.focal_mm = 20
    })
    const eye = new Vector3(...scene.objects.find((o) => o.kind === 'camera').transform.position)
    /** Whether the segment a → b passes clear of the ball. */
    const clear = (a, b) => {
      const d = b.clone().sub(a)
      const t = Math.min(1, Math.max(0, ball.centre.clone().sub(a).dot(d) / d.lengthSq()))
      return a.clone().addScaledVector(d, t).distanceTo(ball.centre) > ball.radius + 0.03
    }
    // The right wall's points and their images behind the mirror, kept where the camera sees both.
    const wall = []
    for (const y of [0.2, 0.4, 0.6, 0.8, 1.1]) for (const z of [-0.1, -0.4, -0.7, -1.0, -1.3]) {
      const w = new Vector3(1.995, y, z)
      const image = new Vector3(w.x, w.y, 2 * face - w.z)
      const t = (face - eye.z) / (image.z - eye.z)
      const on = eye.clone().lerp(image, t)
      if (on.x < mx0 + 0.05 || on.x > mx1 - 0.05 || on.y < 0.08 || on.y > top - 0.05) continue
      if (!clear(eye, w) || !clear(eye, on) || !clear(on, w)) continue
      wall.push([w, image])
    }
    // SCENE_E2E_PROBE_MIRROR_SHADE=<mode>: the hits shaded so too (render/trace/hit.ts ShadeMode), what a defect comes from.
    for (const mode of (process.env.SCENE_E2E_PROBE_MIRROR_SHADE ?? '').split(',').filter(Boolean)) {
      await page.evaluate((m) => { window.__sceneGPU.traceShade = m }, mode)
      await writeFile(`${dir}/mirror-${mode}.png`, await encodePicture(page, await page.evaluate((s) => window.__picture(s, 'lit', 1024), scene)))
      await page.evaluate(() => { window.__sceneGPU.traceShade = null })
    }
    const pic = await page.evaluate(([s, p]) => window.__picture(s, 'lit', 1024, p), [scene, wall.flatMap(([w, i]) => [w.toArray(), i.toArray()])])
    await writeFile(`${dir}/mirror.png`, await encodePicture(page, pic))
    const rgba = Buffer.from(pic.rgba, 'base64')
    const mean = ([x, y]) => {
      const sum = [0, 0, 0]
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) for (let c = 0; c < 3; c++) sum[c] += rgba[((Math.round(y) + dy) * pic.width + Math.round(x) + dx) * 4 + c]
      return sum.map((v) => Math.round(v / 25))
    }
    const rows = wall.map(([w], k) => ({ point: w.toArray(), direct: mean(pic.at[2 * k]), mirrored: mean(pic.at[2 * k + 1]), at: pic.at.slice(2 * k, 2 * k + 2).map((p) => p.map(Math.round)) }))
    for (const r of rows) console.log(`  wall ${r.point.map((v) => v.toFixed(2)).join(',')}: direct ${r.direct.join(',')} mirrored ${r.mirrored.join(',')}  at ${JSON.stringify(r.at)}`)
    await writeFile(`${dir}/mirror.json`, `${JSON.stringify(rows, null, 2)}\n`)
    assert.ok(rows.length > 3, `${rows.length} wall points seen both ways`)
    assert.deepEqual(errors, [], errors.join('\n'))
  } finally {
    await gpu.close()
  }
})

// SCENE_E2E_PROBES=<dir> with SCENE_E2E_PROBE_AO=<metres>: S2-U7's pictures for the owner, each scene's lit export
// as shipped and with the probes' light times the SSGI's AO at that radius (gpuTestHooks.probeAO): whether
// contact shadows smaller than a probe cell want it (S2 design; shipped without unless the owner says).
if (process.env.SCENE_E2E_PROBES && process.env.SCENE_E2E_PROBE_AO) await check('probes: S2-U7, the lit exports with and without a short-radius AO on the probes’ light', async () => {
  const dir = process.env.SCENE_E2E_PROBES
  const radius = Number(process.env.SCENE_E2E_PROBE_AO)
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const page = await (await gpu.newContext()).newPage()
    await page.goto(`${base}/.scene-gi-qa.html`)
    await page.waitForFunction(() => window.__ready === true)
    for (const name of ['backlit-room', 'cornell', 'thin-wall', 'physical-noon']) {
      const scene = shooterScene(name, realtimeGI)
      const shots = {}
      for (const ao of [null, radius]) {
        const png = await page.evaluate(async ([s, a]) => {
          window.__sceneGPU.probeAO = a
          try {
            return await window.__png(s, 'lit', 1536, 'export', false)
          } finally {
            window.__sceneGPU.probeAO = null
          }
        }, [scene, ao])
        shots[ao ?? 'off'] = Buffer.from(png, 'base64')
        await writeFile(`${dir}/${name}-ao-${ao ?? 'off'}.png`, shots[ao ?? 'off'])
      }
      console.log(`  ${name}: ${(await lumaStats(page, shots.off)).mean.toFixed(1)} without, ${(await lumaStats(page, shots[radius])).mean.toFixed(1)} with the AO at ${radius} m`)
    }
  } finally {
    await gpu.close()
  }
})

// Opt-in hardware performance regression: includes world-space reflections, probes and glass.
if (process.env.SCENE_E2E_PERF) await check('real-time GI startup: repeated switches remain responsive and compile each SSR material once', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const context = await gpu.newContext({ viewport: { width: 1280, height: 820 } })
    const server = new SceneServer()
    referenceScene(server, 'frame-two-lights', scene => { scene.render.engine = 'realtime_gi' })
    const { page, errors } = await open(server, { context, query: '?startup=1' })
    await shading(page, '材质预览')
    const settled = () => waitFor(async () => page.evaluate(() => {
      const r = window.__startup.last
      return r && !r.next && window.__sceneGPU.compiling === 0
    }), 'pipeline ready', 120_000)
    await settled()
    const intervals = []
    for (let i = 0; i < 3; i++) {
      const start = await page.evaluate(() => performance.now())
      await shading(page, '最终渲染')
      await waitFor(async () => page.evaluate(() => window.__sceneGPU.probeStats?.drawn === true), 'probes drawn', 120_000)
      await settled()
      intervals.push([start, await page.evaluate(() => performance.now())])
      await orbitFrames(page, 300)
      const { box: area } = await viewportCenter(page)
      const light = await lumaStats(page, await settledShot(page, area), { level: 250 })
      console.log(`GI startup picture ${i}: mean ${light.mean.toFixed(1)}`)
      await shot(page, `gi-startup-${i}`)
      assert.ok(light.mean > 10, `the complete picture is visible: mean ${light.mean}, errors ${errors.join('; ')}`)
      const previewStart = await page.evaluate(() => performance.now())
      await shading(page, '材质预览')
      await settled()
      intervals.push([previewStart, await page.evaluate(() => performance.now())])
    }
    // Exclude the screenshot's image decoding and pixel readback from the UI responsiveness measurement.
    const result = await page.evaluate(intervals => ({
      tasks: window.__startup.tasks.filter(t => intervals.some(([a, b]) => t.at >= a && t.at < b)).map(t => t.ms),
      builds: Object.values(window.__startup.builds),
    }), intervals)
    console.log('GI startup', JSON.stringify(result))
    assert.ok(result.builds.length > 0, 'world-space reflections compiled')
    assert.ok(result.builds.every(n => n === 1), 'each SSR material built only once across consumers')
    assert.ok(Math.max(0, ...result.tasks) < 250, 'no main-thread task exceeds 250 ms on this hardware fixture')
    assert.deepEqual(errors, [])
    // Closing while a new pipeline is queued must cancel without publishing to a disposed renderer.
    await shading(page, '最终渲染')
    await page.getByRole('button', { name: '还原节点', exact: true }).click()
    await sleep(500)
    assert.deepEqual(errors, [])
    await context.close()
  } finally {
    await gpu.close()
  }
})

// Three resolves a failed asynchronous compile; the viewport must still reach its existing SSR fallback.
if (process.env.SCENE_E2E_PERF) await check('real-time GI startup: a refused pipeline exits waiting and draws the fallback', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const context = await gpu.newContext({ viewport: { width: 1280, height: 820 } })
    const server = new SceneServer()
    referenceScene(server, 'frame-two-lights', scene => { scene.render.engine = 'realtime_gi' })
    const { page, errors } = await open(server, { context, query: '?startup=1' })
    await shading(page, '材质预览')
    await waitFor(async () => page.evaluate(() => window.__startup.last?.built && !window.__startup.last.next), 'preview ready', 60_000)
    await page.evaluate(() => {
      const backend = window.__startup.last.gpu.renderer.backend
      const create = backend.createRenderPipeline.bind(backend)
      backend.createRenderPipeline = (object, promises) => {
        if (!window.__startup.rejected && object.material.userData.watchPipeline) {
          window.__startup.rejected = true
          const device = backend.device
          const compile = device.createRenderPipelineAsync
          device.createRenderPipelineAsync = () => Promise.reject(new Error('injected startup pipeline failure'))
          try { return create(object, promises) } finally { device.createRenderPipelineAsync = compile }
        }
        return create(object, promises)
      }
    })
    await shading(page, '最终渲染')
    await waitFor(async () => page.evaluate(() => {
      const r = window.__startup.last
      return window.__startup.rejected && r.trace().state.state === 'failed' && r.built?.key === 'gi-interactive' && !r.next
    }), 'screen-space fallback drawn', 60_000)
    await orbitFrames(page, 300)
    const { box: area } = await viewportCenter(page)
    const light = await lumaStats(page, await settledShot(page, area), { level: 250 })
    assert.ok(light.mean > 10, `fallback picture visible: ${light.mean}`)
    assert.ok(errors.some(e => e.includes('injected startup pipeline failure')), 'the driver refusal was observed')
    assert.deepEqual(errors.filter(e => !e.includes('injected startup pipeline failure')), [])
    await context.close()
  } finally {
    await gpu.close()
  }
})

/**
 * scene-glb-import 6.3: a sphere of 2 · lat · lon triangles with a UV map and
 * a 2048² noise base colour, as a large scanned or generated model comes.
 */
function sphereGLB(lat, lon) {
  const n = (lat + 1) * (lon + 1)
  const pos = new Float32Array(n * 3)
  const nor = new Float32Array(n * 3)
  const uv = new Float32Array(n * 2)
  for (let j = 0; j <= lat; j++) {
    const t = (j / lat) * Math.PI
    for (let i = 0; i <= lon; i++) {
      const p = (i / lon) * 2 * Math.PI
      const k = j * (lon + 1) + i
      const d = [Math.sin(t) * Math.cos(p), Math.cos(t), Math.sin(t) * Math.sin(p)]
      nor.set(d, k * 3)
      pos.set([d[0] * 0.8, d[1] * 0.8 + 0.8, d[2] * 0.8], k * 3)
      uv.set([i / lon, j / lat], k * 2)
    }
  }
  const idx = new Uint32Array(lat * lon * 6)
  for (let j = 0, at = 0; j < lat; j++) {
    for (let i = 0; i < lon; i++, at += 6) {
      const a = j * (lon + 1) + i
      idx.set([a, a + 1, a + lon + 1, a + 1, a + lon + 2, a + lon + 1], at)
    }
  }
  const noise = pngOf(2048, 2048, (x, y) => [((x * 7919) ^ (y * 104729)) & 255, (x * y) & 255, (x + y) & 255, 255])
  const view = (a) => Buffer.from(a.buffer)
  return glbOf(
    {
      asset: { version: '2.0', generator: 'qa' },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ name: 'Sphere', mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3, material: 0 }] }],
      materials: [{ name: 'Skin', pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 0.6 } }],
      textures: [{ source: 0 }],
      images: [{ bufferView: 4, mimeType: 'image/png' }],
      accessors: [
        { bufferView: 0, componentType: 5126, count: n, type: 'VEC3', min: [-0.8, 0, -0.8], max: [0.8, 1.6, 0.8] },
        { bufferView: 1, componentType: 5126, count: n, type: 'VEC3' },
        { bufferView: 2, componentType: 5126, count: n, type: 'VEC2' },
        { bufferView: 3, componentType: 5125, count: idx.length, type: 'SCALAR' },
      ],
    },
    [view(pos), view(nor), view(uv), view(idx), noise],
  )
}

// SCENE_E2E_BIG_IMPORT=1 (scene-glb-import 6.3, Epic revision v5): a model
// near the budget (1.96 million triangles) through the import dialog onto
// the stage in the real-time GI's rendered view, on this machine's GPU. The
// times are for the record: how long the dialog takes and the longest task
// in it, how long till the layer is ready with it, and the frame times while
// orbiting. Only errors fail it.
if (process.env.SCENE_E2E_BIG_IMPORT) await check('glb-import 6.3: a model near the budget, imported and in the rendered view', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const context = await gpu.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 })
    await traceLogging(context)
    const server = new SceneServer()
    stock(server)
    server.scene.render = { ...server.scene.render, engine: 'realtime_gi' }
    const { page, errors } = await open(server, { context })
    await shading(page, '最终渲染')
    const glb = sphereGLB(700, 1400)
    const { x, y } = await viewportCenter(page)
    await page.mouse.move(x, y)
    await page.keyboard.press('Shift+KeyA')
    const chooser = page.waitForEvent('filechooser')
    await page.getByRole('menuitem', { name: '导入模型…' }).click()
    const from = await page.evaluate(() => performance.now())
    const started = Date.now()
    // Over Playwright's 50 MB for a buffer: through a file.
    const file = join(tmpdir(), 'scene-e2e-sphere.glb')
    await writeFile(file, glb)
    await (await chooser).setFiles(file)
    const dialog = page.getByRole('dialog', { name: '导入模型' })
    await dialog.getByText(/个三角形/).waitFor({ timeout: 120_000 })
    const readMs = Date.now() - started
    const summary = await dialog.locator('p').nth(1).textContent()
    const clicked = Date.now()
    await dialog.getByRole('button', { name: '导入', exact: true }).click()
    await dialog.waitFor({ state: 'detached', timeout: 300_000 })
    const importMs = Date.now() - clicked
    await waitFor(() => server.scene.objects.some((o) => o.name?.startsWith('sphere') || o.model?.content_revision_id === [...server.imports.values()][0]?.content_revision_id), 'the sphere goes in', 120_000)
    const placed = Date.now()
    await trianglesStill(page, 'the sphere')
    const drawnMs = Date.now() - placed
    let stats = null
    await waitFor(async () => {
      stats = await page.evaluate(() => window.__sceneGPU.traceStats)
      return stats?.state === 'ready' && stats.pending === 0 && stats.layer === stats.target
    }, 'the layer ready', 300_000)
    const layerMs = Date.now() - placed
    const { log, longTasks } = await traceLog(page)
    const tasks = longTasks.filter((t) => t.at >= from)
    const longest = (after, before = Infinity) => Math.round(Math.max(0, ...tasks.filter((t) => t.at >= after && t.at < before).map((t) => t.ms)))
    await page.mouse.move(x, y)
    await orbitFrames(page, 1000)
    const frames = frameStats(await orbitFrames(page, 4000))
    const sent = server.importRequests[0]
    const bytes = server.uploadBytes.get(sent.payload.glb_upload_id)?.length ?? 0
    console.log(`  file ${(glb.length / 2 ** 20).toFixed(1)} MiB; ${summary}; stored GLB ${(bytes / 2 ** 20).toFixed(1)} MiB`)
    console.log(`  dialog: read and converted in ${readMs} ms, uploaded and saved in ${importMs} ms; longest task ${longest(from)} ms`)
    console.log(`  stage: drawn ${drawnMs} ms after it went in, layer ready ${layerMs} ms after (tier ${stats.tier}, ${(stats.bytes / 2 ** 20).toFixed(0)} MiB, ${log.length} layer updates); longest task after the dialog ${longest(from + readMs + importMs)} ms`)
    if (process.env.SCENE_E2E_BIG_IMPORT_TASKS) console.log(`  long tasks (ms from choosing the file: length): ${tasks.filter((t) => t.ms > 200).map((t) => `${Math.round(t.at - from)}: ${Math.round(t.ms)}`).join(', ')}; dialog closed at ${readMs + importMs}`)
    // Selected as it went in: its outline in the rendered view, for the record.
    await shot(page, 'glb-import-big-selected')
    console.log(`  orbiting in the rendered view: mean ${frames.mean.toFixed(1)} ms, p95 ${frames.p95.toFixed(1)} ms, max ${frames.max.toFixed(1)} ms over ${frames.frames} frames`)
    assert.deepEqual(errors, [], errors.join('\n'))
    await context.close()
  } finally {
    await gpu.close()
  }
})

// --- the timeline (scene-timeline-shots): SCENE_E2E_ONLY='timeline AC-2' runs one --------------------------------------------

const camA = gid('cama')
const camB = gid('camb')
const subject = gid('subj')
const wall = gid('wall')
const card = gid('card')
const markerOf = (n, frame, camera = camA, name = '') => ({ id: `smk_${String(n).padStart(21, '0')}`, name, frame, camera_object_id: camera })
const boxAt = (id, name, order, position, extra = {}) => ({ id, kind: 'primitive', name, order, transform: { ...identity(), position }, primitive: { builtin: 'box@1', params: { width: 1, height: 1, depth: 1 } }, ...extra })
/** Keys of path at these frames, as the server stores them. */
const keyed = (path, pairs) => ({ [path]: { keys: pairs.map(([frame, value]) => ({ frame, value, interp: typeof value === 'boolean' ? 'constant' : 'linear' })) } })

/** Two cameras, the subject and a wall; markers, when given, with the subject's animation. */
function timelineScene(server, markers = [], animation = undefined) {
  seed(server, [
    cameraObject(camA, '机位 A', 1, {}, [0, 1.6, 8]),
    cameraObject(camB, '机位 B', 2, {}, [6, 1.6, 6]),
    boxAt(subject, '主体', 3, [0, 0.5, 0], animation ? { animation } : {}),
    boxAt(wall, '墙', 4, [0, 0.5, -4]),
  ])
  server.scene.timeline = { fps: 24, markers }
  server.unitRevs.timeline = '1'
  server.history[0] = server.record(['*'], [], null)
}
const track = (page) => page.locator('.cc-scene-timeline-track')
const shotButton = (page, name) => track(page).getByRole('button', { name, exact: true })
/** The object as the server's scene shows it at frame. */
const shownAt = (server, id, frame) => evaluateAt(served(server.scene), frame).objects.find((o) => o.id === id)
const xAt = (server, id, frame) => shownAt(server, id, frame).transform.position[0]
async function command(page, server, act, what) {
  const before = server.commands.length
  await act()
  await waitFor(() => server.commands.length === before + 1, what)
  await saved(page)
  assert.equal(server.commands.at(-1).receipt?.revision !== undefined, true, `${what} was accepted`)
}
async function goTo(page, name) {
  await shotButton(page, name).click()
  await waitFor(async () => (await shotButton(page, name).getAttribute('aria-pressed')) === 'true', `at ${name}`)
}
/** G X n Enter on the selection, the pointer over the viewport. */
async function moveX(page, n) {
  const { x, y } = await viewportCenter(page)
  await page.mouse.move(x, y)
  for (const key of ['KeyG', 'KeyX', `Digit${n}`, 'Enter']) await page.keyboard.press(key)
}

await check('timeline AC-1: three shots in frame order; a click goes to the shot through its camera; reopened the same', async () => {
  const server = new SceneServer()
  timelineScene(server)
  const { context, page, errors } = await open(server)
  for (let i = 0; i < 3; i++) await command(page, server, () => page.getByRole('button', { name: '新建分镜' }).click(), `new shot ${i + 1}`)
  assert.deepEqual(server.scene.timeline.markers.map((m) => [m.frame, m.camera_object_id]), [[0, camA], [10, camA], [20, camA]])
  assert.deepEqual(await track(page).getByRole('button').allTextContents(), ['分镜 1', '分镜 2', '分镜 3'])
  await goTo(page, '分镜 2')
  await command(page, server, () => page.getByLabel('分镜摄像机').selectOption({ label: '机位 B' }), 'bind shot 2 to camera B')
  const frame = page.locator('.cc-scene-camframe')
  await goTo(page, '分镜 1')
  await waitFor(async () => /机位 A/.test((await frame.textContent().catch(() => '')) ?? ''), 'through camera A')
  assert.match(await page.locator('.cc-scene-timeline-frame').textContent(), /第 0 帧/)
  await goTo(page, '分镜 2')
  await waitFor(async () => /机位 B/.test((await frame.textContent().catch(() => '')) ?? ''), 'through camera B')
  assert.match(await page.locator('.cc-scene-timeline-frame').textContent(), /第 10 帧/)
  await shot(page, 'timeline-shots')
  await page.reload()
  await viewportReady(page)
  await shotButton(page, '分镜 3').waitFor()
  assert.deepEqual(await track(page).getByRole('button').allTextContents(), ['分镜 1', '分镜 2', '分镜 3'])
  assert.deepEqual(errors, [])
  await context.close()
})

await check('timeline AC-2: moved in shot 2 then I, or moved with 自动关键帧 on, changes shot 2 only', async () => {
  for (const auto of [false, true]) {
    const server = new SceneServer()
    timelineScene(server, [markerOf(1, 0), markerOf(2, 10), markerOf(3, 20)])
    const { context, page, errors } = await open(server)
    if (auto) await page.getByLabel('自动关键帧').check()
    await goTo(page, '分镜 2')
    await page.getByRole('treeitem', { name: /主体/ }).click()
    await command(page, server, () => moveX(page, 2), 'move')
    if (!auto) {
      assert.deepEqual([0, 10, 20].map((f) => xAt(server, subject, f)), [2, 2, 2], 'without a key the base value moves in every shot')
      await command(page, server, () => page.keyboard.press('KeyI'), 'I')
    }
    assert.deepEqual([0, 10, 20].map((f) => xAt(server, subject, f)), [0, 2, 0], `auto ${auto}: only shot 2 moved`)
    assert.equal(server.object(subject).transform.position[0], 0, 'the default state is where it was')
    assert.deepEqual(errors, [])
    await context.close()
  }
})

await check('timeline AC-2b: I between two shots is accepted and leaves both shots as they were', async () => {
  const server = new SceneServer()
  timelineScene(server, [markerOf(1, 0), markerOf(2, 10)])
  const { context, page, errors } = await open(server)
  const box = await track(page).boundingBox()
  await page.mouse.click(box.x + 1, box.y + box.height - 4)
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight')
  assert.match(await page.locator('.cc-scene-timeline-frame').textContent(), /第 5 帧/)
  await page.getByRole('treeitem', { name: /主体/ }).click()
  await command(page, server, () => page.keyboard.press('KeyI'), 'I at frame 5')
  assert.deepEqual(server.object(subject).animation['transform.position'].keys.map((k) => k.frame), [0, 5, 10])
  assert.deepEqual([0, 10].map((f) => xAt(server, subject, f)), [0, 0])
  assert.match(await page.locator('.cc-scene-status').textContent(), /其他分镜也采用了这个值/)
  assert.deepEqual(errors, [])
  await context.close()
})

await check('timeline AC-3: a copy of shot 2 is shot 2 and changes on its own; a new shot takes the default state without another shot\'s card', async () => {
  const server = new SceneServer()
  const position = keyed('transform.position', [[0, [0, 0.5, 0]], [10, [0, 0.5, -2]], [20, [0, 0.5, 0]]])
  timelineScene(server, [markerOf(1, 0), markerOf(2, 10), markerOf(3, 20)], position)
  seed(server, [boxAt(card, '人片', 5, [1, 0.5, 0], { visible: false, animation: keyed('visible', [[0, false], [10, false], [20, true]]) })])
  const { context, page, errors } = await open(server)
  await goTo(page, '分镜 2')
  await command(page, server, () => page.getByRole('button', { name: '复制分镜' }).click(), 'duplicate shot 2')
  assert.deepEqual(shownAt(server, subject, 30).transform.position, [0, 0.5, -2])
  await waitFor(async () => (await shotButton(page, '分镜 4').getAttribute('aria-pressed')) === 'true', 'at the copy')
  await page.getByRole('treeitem', { name: /主体/ }).click()
  await moveX(page, 3)
  await command(page, server, () => page.keyboard.press('KeyI'), 'key the copy')
  assert.deepEqual(shownAt(server, subject, 30).transform.position, [3, 0.5, -2])
  assert.deepEqual(shownAt(server, subject, 10).transform.position, [0, 0.5, -2], 'shot 2 stays')
  await command(page, server, () => page.getByRole('button', { name: '新建分镜' }).click(), 'new shot')
  assert.deepEqual(shownAt(server, subject, 40).transform.position, [0, 0.5, 0], 'the default state')
  assert.equal(shownAt(server, card, 40).visible, false, 'shot 3\'s card stays out')
  assert.deepEqual(errors, [])
  await context.close()
})

await check('timeline AC-5: 只在当前分镜显示 keeps an object in shot 3 through new, removed and copied shots', async () => {
  const server = new SceneServer()
  timelineScene(server, [markerOf(1, 0), markerOf(2, 10), markerOf(3, 20)])
  const { context, page, errors } = await open(server)
  await goTo(page, '分镜 3')
  await page.getByRole('treeitem', { name: /墙/ }).click()
  await page.locator('.cc-scene-menubar').getByRole('button', { name: '物件' }).click()
  await command(page, server, () => page.getByRole('menuitem', { name: '只在当前分镜显示' }).click(), 'only in shot 3')
  assert.deepEqual([0, 10, 20].map((f) => shownAt(server, wall, f).visible), [false, false, true])
  await command(page, server, () => page.getByRole('button', { name: '新建分镜' }).click(), 'new shot')
  assert.equal(shownAt(server, wall, 30).visible, false)
  await goTo(page, '分镜 1')
  await command(page, server, () => page.getByRole('button', { name: '删除分镜' }).click(), 'remove shot 1')
  assert.equal(shownAt(server, wall, 20).visible, true, 'still in shot 3')
  await goTo(page, '分镜 2')
  assert.equal(await shotButton(page, '分镜 2').getAttribute('title'), '第 20 帧', 'the old shot 3 is now 分镜 2')
  await command(page, server, () => page.getByRole('button', { name: '复制分镜' }).click(), 'copy it')
  assert.equal(shownAt(server, wall, 40).visible, true, 'the copy takes it along')
  assert.deepEqual(errors, [])
  await context.close()
})

await check('timeline AC-6: 85 mm keyed in shot 1 leaves shot 2 at its focal length', async () => {
  const server = new SceneServer()
  timelineScene(server, [markerOf(1, 0), markerOf(2, 10)])
  const { context, page, errors } = await open(server)
  await goTo(page, '分镜 1')
  await page.getByRole('treeitem', { name: /机位 A/ }).click()
  const focal = page.getByLabel('焦距（mm）')
  await command(page, server, async () => {
    await focal.fill('85')
    await focal.press('Enter')
  }, 'focal 85')
  await command(page, server, () => page.keyboard.press('KeyI'), 'I')
  assert.deepEqual([0, 10].map((f) => shownAt(server, camA, f).camera.focal_mm), [85, 35], JSON.stringify(server.commands.slice(-2).map((c) => c.payload.operations)))
  await goTo(page, '分镜 2')
  await waitFor(async () => /35 mm/.test((await page.locator('.cc-scene-camframe').textContent().catch(() => '')) ?? ''), 'shot 2 at 35 mm')
  assert.deepEqual(errors, [])
  await context.close()
})

await check('timeline AC-7: a move of a keyed object waits unkeyed in orange and goes with the shot; a set piece moves in every shot', async () => {
  const server = new SceneServer()
  timelineScene(server, [markerOf(1, 0), markerOf(2, 10)], keyed('transform.position', [[0, [0, 0.5, 0]], [10, [0, 0.5, 0]]]))
  const { context, page, errors } = await open(server)
  await goTo(page, '分镜 1')
  await page.getByRole('treeitem', { name: /主体/ }).click()
  const field = page.locator('.cc-scene-keyed[data-path="transform.position"]').first()
  assert.equal(await field.getAttribute('data-key'), 'key')
  const sent = server.commands.length
  await moveX(page, 2)
  await waitFor(async () => (await field.getAttribute('data-key')) === 'changed', 'shown as changed without a key')
  assert.equal(server.commands.length, sent, 'nothing is saved')
  await goTo(page, '分镜 2')
  await goTo(page, '分镜 1')
  assert.equal(await field.getAttribute('data-key'), 'key', 'the move is dropped')
  assert.equal(await page.locator('.cc-scene-props fieldset').first().getByLabel('X').inputValue(), '0')
  await page.getByRole('treeitem', { name: /墙/ }).click()
  await command(page, server, () => moveX(page, 3), 'move the wall')
  assert.deepEqual([0, 10].map((f) => xAt(server, wall, f)), [3, 3])
  assert.deepEqual(errors, [])
  await context.close()
})

await check('timeline AC-9: undoing a removed shot, a new shot and a key goes back each time', async () => {
  const server = new SceneServer()
  timelineScene(server, [markerOf(1, 0), markerOf(2, 10)], keyed('transform.position', [[0, [0, 0.5, 0]], [10, [0, 0.5, -2]]]))
  const { context, page, errors } = await open(server)
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  await goTo(page, '分镜 2')
  await command(page, server, () => page.getByRole('button', { name: '删除分镜' }).click(), 'remove shot 2')
  assert.deepEqual(server.object(subject).animation['transform.position'].keys.map((k) => k.frame), [0])
  await command(page, server, () => page.keyboard.press(`${mod}+KeyZ`), 'undo the removal')
  assert.deepEqual(server.scene.timeline.markers.map((m) => m.frame), [0, 10])
  assert.deepEqual(shownAt(server, subject, 10).transform.position, [0, 0.5, -2], 'its keys are back')
  await command(page, server, () => page.getByRole('button', { name: '新建分镜' }).click(), 'new shot')
  await command(page, server, () => page.keyboard.press(`${mod}+KeyZ`), 'undo the new shot')
  assert.equal(server.scene.timeline.markers.length, 2)
  assert.deepEqual(server.object(subject).animation['transform.position'].keys.map((k) => k.frame), [0, 10])
  await goTo(page, '分镜 1')
  await page.getByRole('treeitem', { name: /墙/ }).click()
  await command(page, server, () => page.keyboard.press('KeyI'), 'key the wall')
  assert.ok(server.object(wall).animation)
  await command(page, server, () => page.keyboard.press(`${mod}+KeyZ`), 'undo the key')
  assert.equal(server.object(wall).animation, undefined)
  assert.deepEqual(errors, [])
  await context.close()
})

await check('timeline AC-10 and AC-8b: an export by shot draws each shot at its frame; changes waiting for a key are keyed or dropped first', async () => {
  const server = new SceneServer()
  timelineScene(server, [markerOf(1, 0, camA, '回头'), markerOf(2, 10), markerOf(3, 20, camB)])
  const { context, page, errors } = await open(server, { query: '?export=1' })
  await goTo(page, '分镜 2')
  await page.getByRole('treeitem', { name: /主体/ }).click()
  await command(page, server, () => moveX(page, 2), 'move in shot 2')
  await command(page, server, () => page.keyboard.press('KeyI'), 'key it')
  const dialog = page.getByRole('dialog', { name: '导出分镜' })
  const exportOnce = async (passes, answer) => {
    const before = server.exports.length
    await page.getByRole('button', { name: '导出' }).first().click()
    await dialog.waitFor()
    if (passes) await dialog.getByLabel('线稿').uncheck()
    await dialog.getByRole('button', { name: '导出' }).click()
    if (answer) {
      const ask = dialog.getByRole('alertdialog')
      assert.match(await ask.textContent(), /「主体」的位置/)
      await ask.getByRole('button', { name: answer }).click()
    }
    await waitFor(() => server.exports.length === before + 1, 'export submitted', 180_000)
    await dialog.getByRole('button', { name: '留在编辑器' }).click()
    await dialog.waitFor({ state: 'detached' })
    return server.exports.at(-1).payload.shots.map((s) => ({ marker: s.marker_id, camera: s.camera_object_id, images: s.images.map((img) => ({ pass: img.pass, png: server.uploadBytes.get(img.upload_id) })) }))
  }
  // AC-10: every shot, in frame order, each with its own picture.
  const all = await exportOnce(false)
  assert.deepEqual(all.map((s) => [s.marker, s.camera, s.images.map((i) => i.pass)]), [[markerOf(1, 0).id, undefined, ['clay', 'line']], [markerOf(2, 0).id, undefined, ['clay', 'line']], [markerOf(3, 0).id, undefined, ['clay', 'line']]])
  assert.ok((await pixelDiff(page, all[0].images[0].png, all[1].images[0].png)) > 0.002, 'shot 2 shows the subject moved')
  await page.locator('.cc-scene-hint').filter({ hasText: '已导出 6 张图到画布' }).waitFor()

  // AC-8b: a change waiting for a key is keyed before the export draws. The closed dialog gives the keys back.
  assert.ok(await page.locator('.cc-scene-editor').evaluate((el) => el === document.activeElement), 'the editor has the focus again')
  await moveX(page, 4)
  const keyed = await exportOnce(true, '插入关键帧后导出')
  assert.equal(shownAt(server, subject, 10).transform.position[0], 6, 'the key went in first: 4 more from 2')
  assert.ok((await pixelDiff(page, all[1].images[0].png, keyed[1].images[0].png)) > 0.002, 'the export shows it')
  // Or dropped: the export is the saved shot.
  const sent = server.commands.length
  await moveX(page, 7)
  const dropped = await exportOnce(true, '放弃这些改动后导出')
  assert.equal(server.commands.length, sent, 'nothing was saved')
  assert.ok((await pixelDiff(page, keyed[1].images[0].png, dropped[1].images[0].png)) < 0.001, 'the same picture as the saved shot')
  assert.equal(await page.locator('.cc-scene-keyed[data-path="transform.position"]').first().getAttribute('data-key'), 'key')
  assert.deepEqual(errors, [])
  await context.close()
})

// --- scene-transparent-background (design「验证与交付」) ----------------------

await check('transparent background: UI toggle, undo, multi-tab sync, dialog line-only note and viewport modes', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const modKey = process.platform === 'darwin' ? 'Meta' : 'Control'
    const physNoon = JSON.parse(readFileSync(new URL('fixtures/scene-reference/physical-noon.json', import.meta.url), 'utf8'))
    const makeServer = () => {
      const s = new SceneServer()
      s.scene.environment = structuredClone(physNoon.environment)
      s.scene.render.mode = 'lit'
      s.scene.render.exposure_mode = 'manual'
      s.scene.render.exposure_ev100 = 15
      s.external([
        {
          op: 'add_objects',
          objects: [
            {
              id: objectID('tbbox'),
              kind: 'primitive',
              name: '白方块',
              parent_id: null,
              order: 1,
              transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1.6, 1.6, 1.6] },
              visible: true,
              locked: false,
              primitive: { builtin: 'box@1' },
              material_slots: { main: { preset: 'principled@1', params: { color: '#e6e8ec', roughness: 0.45 } } },
            },
            cameraObject(objectID('tbcam'), '主机位', 2, { aspect: '3:2', focal_mm: 35 }, [0, 1.6, 7]),
          ],
        },
      ])
      return s
    }
    const server = makeServer()
    assert.equal('transparent_background' in server.scene.render, false, 'legacy scene snapshot has no key')

    const tabA = await open(server, { query: '?export=1', context: await gpu.newContext({ viewport: { width: 1280, height: 820 } }) })
    const tabB = await open(server, { context: await gpu.newContext({ viewport: { width: 1280, height: 820 } }) })
    const renderTab = (p) => p.getByRole('tablist', { name: '属性' }).getByRole('tab', { name: '渲染', exact: true }).click()
    await renderTab(tabA.page)
    await renderTab(tabB.page)
    const toggleA = tabA.page.getByRole('checkbox', { name: '透明背景' })
    const toggleB = tabB.page.getByRole('checkbox', { name: '透明背景' })
    assert.equal(await toggleA.isChecked(), false, 'old scene opens with toggle off')

    await toggleA.click()
    await waitFor(() => server.scene.render.transparent_background === true, 'set_render transparent true')
    await saved(tabA.page)
    await tabB.page.evaluate(() => window.__invalidate())
    await waitFor(async () => await toggleB.isChecked(), 'tab B syncs true')

    await focusEditor(tabA.page)
    await tabA.page.keyboard.press(`${modKey}+KeyZ`)
    await waitFor(() => server.scene.render.transparent_background === false, 'undo sets false')
    await tabB.page.evaluate(() => window.__invalidate())
    await waitFor(async () => !(await toggleB.isChecked()), 'tab B syncs undo false')

    // Compare solid/preview/rendered viewport with transparent off vs on.
    const { box } = await viewportCenter(tabA.page)
    const skyClip = { x: box.x + 8, y: box.y + 8, width: 64, height: 64 }
    const objClip = { x: Math.round(box.x + box.width * 0.48), y: Math.round(box.y + box.height * 0.56), width: 24, height: 24 }
    const patchStats = (page, png) => page.evaluate(async (src) => {
      const bm = await createImageBitmap(await (await fetch(src)).blob())
      const c = new OffscreenCanvas(bm.width, bm.height)
      const g = c.getContext('2d')
      g.drawImage(bm, 0, 0)
      const d = g.getImageData(0, 0, bm.width, bm.height).data
      let minL = 255, maxL = 0, sumL = 0
      for (let i = 0; i < d.length; i += 4) {
        const l = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]
        if (l < minL) minL = l
        if (l > maxL) maxL = l
        sumL += l
      }
      return { minL, maxL, meanL: sumL / (d.length / 4) }
    }, `data:image/png;base64,${png.toString('base64')}`)

    await shading(tabA.page, '白模')
    const offSolidSky = await settledShot(tabA.page, skyClip)
    await shading(tabA.page, '材质预览')
    const offPreviewSky = await settledShot(tabA.page, skyClip)
    await shading(tabA.page, '最终渲染')
    await sleep(300)
    const offRenderedObj = await settledShot(tabA.page, objClip)

    // Turn toggle back on and check ExportDialog conditional note + viewport modes.
    await toggleA.click()
    await waitFor(() => server.scene.render.transparent_background === true, 'toggle back true')
    await saved(tabA.page)

    await tabA.page.getByRole('button', { name: '导出' }).first().click()
    const dialog = tabA.page.getByRole('dialog', { name: '导出分镜' })
    await dialog.waitFor()
    assert.match(await dialog.getByRole('status').textContent(), /· 白模、材质光照使用透明背景/)
    await dialog.getByLabel('白模（clay）').uncheck()
    await dialog.getByLabel('材质光照').uncheck()
    assert.doesNotMatch(await dialog.getByRole('status').textContent(), /透明背景/)
    await dialog.getByLabel('材质光照').check()
    assert.match(await dialog.getByRole('status').textContent(), /· 白模、材质光照使用透明背景/)
    await dialog.getByRole('button', { name: '取消' }).click()
    await dialog.waitFor({ state: 'detached' })

    const vp = tabA.page.locator('.cc-scene-viewport')
    await waitFor(async () => /is-transparent/.test((await vp.getAttribute('class')) ?? ''), 'rendered viewport has is-transparent')
    const bgImg = await vp.evaluate((el) => getComputedStyle(el).backgroundImage)
    assert.match(bgImg, /repeating-conic-gradient/, 'checkerboard gradient applied')
    const onRenderedSky = await patchStats(tabA.page, await settledShot(tabA.page, skyClip))
    assert.ok(onRenderedSky.maxL - onRenderedSky.minL >= 5 && onRenderedSky.meanL < 50, `rendered sky shows dark checkerboard: ${JSON.stringify(onRenderedSky)}`)
    const onRenderedObj = await settledShot(tabA.page, objClip)
    const [offS, onS, objDiff] = await Promise.all([
      patchStats(tabA.page, offRenderedObj),
      patchStats(tabA.page, onRenderedObj),
      pixelDiff(tabA.page, offRenderedObj, onRenderedObj, 6),
    ])
    assert.ok(objDiff < 0.02, `lit center object unchanged between off and on: diff=${objDiff} off=${JSON.stringify(offS)} on=${JSON.stringify(onS)}`)

    await shading(tabA.page, '白模')
    assert.doesNotMatch((await vp.getAttribute('class')) ?? '', /is-transparent/)
    const onSolidSky = await settledShot(tabA.page, skyClip)
    assert.ok((await pixelDiff(tabA.page, offSolidSky, onSolidSky, 4)) < 0.001, 'solid keeps neutral grey bg')

    await shading(tabA.page, '材质预览')
    assert.doesNotMatch((await vp.getAttribute('class')) ?? '', /is-transparent/)
    const onPreviewSky = await settledShot(tabA.page, skyClip)
    assert.ok((await pixelDiff(tabA.page, offPreviewSky, onPreviewSky, 4)) < 0.001, 'preview keeps neutral grey bg')

    await shading(tabA.page, '线框')
    assert.doesNotMatch((await vp.getAttribute('class')) ?? '', /is-transparent/)

    assert.deepEqual(tabA.errors, [])
    assert.deepEqual(tabB.errors, [])
    await tabB.context.close()
    await tabA.context.close()
  } finally {
    await gpu.close()
  }
})

await check('transparent background: 2K physical sky courtyard clay, workbench/GI lit, line art and off-mode blend', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const physNoon = JSON.parse(readFileSync(new URL('fixtures/scene-reference/physical-noon.json', import.meta.url), 'utf8'))
    const courtyard = (engine, transparent) => ({
      environment: structuredClone(physNoon.environment),
      render: { mode: 'lit', exposure_ev: 0, engine, resolution: '2k', exposure_mode: 'manual', exposure_ev100: 15, exposure_compensation: 0, transparent_background: transparent },
      timeline: { fps: 24, markers: [] },
      objects: [
        { id: 'sobj_ground', kind: 'primitive', name: '地面', parent_id: null, order: 0, transform: identity(), visible: true, locked: true, primitive: { builtin: 'ground@1', params: { size: 40 } } },
        { id: 'sobj_cube', kind: 'primitive', name: '白立方', parent_id: null, order: 1, transform: { position: [-1.3, 0, 0], rotation: [0, 0.2, 0, Math.cos(0.2)], scale: [1.8, 2.2, 1.8] }, visible: true, locked: false, primitive: { builtin: 'box@1' }, material_slots: { main: { preset: 'principled@1', params: { color: '#ececec', roughness: 0.4 } } } },
        { id: 'sobj_ball', kind: 'primitive', name: '金属球', parent_id: null, order: 2, transform: { position: [1.3, 0, 0], rotation: [0, 0, 0, 1], scale: [2.2, 2.2, 2.2] }, visible: true, locked: false, primitive: { builtin: 'sphere@1' }, material_slots: { main: { preset: 'principled@1', params: { color: '#ffffff', metalness: 1, roughness: 0.05 } } } },
        { id: 'sobj_cam', kind: 'camera', name: '相机', parent_id: null, order: 3, transform: { position: [0, 1.6, 6.2], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, visible: true, locked: false, camera: { focal_mm: 35, sensor_mm: [36, 24], aspect: '3:2', near: 0.1, far: 200, label: '', depth_of_field: false, f_stop: 2.8, focus: 6.2, focus_object_id: '', exposure_mode: 'manual', iso: 100, shutter_s: 1 / 125, exposure_compensation: 0 } },
      ],
    })
    const ctx = await gpu.newContext()
    const page = await ctx.newPage()
    const server = new SceneServer()
    stock(server)
    await route(page, server)
    await routeFiles(page, server)
    await page.goto(`${base}/.scene-gi-qa.html`)
    await page.waitForFunction(() => window.__ready === true)

    const compare = await page.evaluate(async ([wbOff, wbOn, giOff, giOn]) => {
      const { openShooter } = await import('/src/creative-scene/host/render.ts')
      const { cameraFraming } = await import('/src/creative-scene/host/framing.ts')
      const decode = async (blob) => {
        const bm = await createImageBitmap(blob)
        const c = new OffscreenCanvas(bm.width, bm.height)
        const g = c.getContext('2d')
        g.drawImage(bm, 0, 0)
        const d = g.getImageData(0, 0, bm.width, bm.height).data
        bm.close()
        return { w: c.width, h: c.height, type: blob.type, data: d }
      }
      const shootOne = async (scene, kind, transparent) => {
        const s = await openShooter(scene, {}, kind === 'lit' ? 'lit' : 'clay')
        try {
          const framing = cameraFraming(scene, 'sobj_cam', 2048)
          const blob = await s.shoot(framing, { kind, type: 'image/png', transparent })
          return await decode(blob)
        } finally {
          s.close()
        }
      }
      const analyzePair = (off, on) => {
        const { w, h, data: p } = off
        const q = on.data
        let skyMaxA = 0
        for (let y = Math.floor(h * 0.04); y < Math.floor(h * 0.16); y++) {
          for (let x = Math.floor(w * 0.05); x < Math.floor(w * 0.30); x++) {
            const a = q[(y * w + x) * 4 + 3]
            if (a > skyMaxA) skyMaxA = a
          }
        }
        // 3 px eroded opaque core mask where transparent image has solid objects/ground away from silhouette edges.
        let minCoreA = 255, maxDiff = 0, sumDiff = 0, count = 0
        const diffs = []
        let ballSumB = 0, ballN = 0
        const isSolid = (x, y) => q[(y * w + x) * 4 + 3] === 255
        for (let y = 3; y < h - 3; y++) {
          for (let x = 3; x < w - 3; x++) {
            const k = (y * w + x) * 4
            if (q[k + 3] !== 255) continue
            let eroded = true
            for (let dy = -3; dy <= 3 && eroded; dy++) {
              if (!isSolid(x, y + dy) || !isSolid(x + dy, y)) eroded = false
            }
            if (!eroded) continue
            if (q[k + 3] < minCoreA) minCoreA = q[k + 3]
            const d = Math.max(Math.abs(p[k] - q[k]), Math.abs(p[k + 1] - q[k + 1]), Math.abs(p[k + 2] - q[k + 2]))
            if (d > maxDiff) maxDiff = d
            sumDiff += d
            diffs.push(d)
            count++
            if (x > Math.floor(w * 0.52) && y < Math.floor(h * 0.50)) {
              ballSumB += q[k + 2]
              ballN++
            }
          }
        }
        diffs.sort((a, b) => a - b)
        const p99 = diffs.length ? diffs[Math.floor(diffs.length * 0.99)] : 0
        return { w, h, type: on.type, skyMaxA, minCoreA, coreCount: count, maxDiff, meanDiff: sumDiff / Math.max(1, count), p99Diff: p99, ballN, ballMeanB: ballSumB / Math.max(1, ballN) }
      }

      const clayOff = await shootOne(wbOff, 'clay', false)
      const clayOn = await shootOne(wbOn, 'clay', true)
      const litOff = await shootOne(wbOff, 'lit', false)
      const litOn = await shootOne(wbOn, 'lit', true)
      const lineOff = await shootOne(wbOff, 'line', false)
      const lineOn = await shootOne(wbOn, 'line', true)
      let lineMaxDiff = 0
      for (let i = 0; i < lineOff.data.length; i++) lineMaxDiff = Math.max(lineMaxDiff, Math.abs(lineOff.data[i] - lineOn.data[i]))
      const giLitOff = await shootOne(giOff, 'lit', false)
      const giLitOn = await shootOne(giOn, 'lit', true)
      return {
        wbClay: analyzePair(clayOff, clayOn),
        wbLit: analyzePair(litOff, litOn),
        giLit: analyzePair(giLitOff, giLitOn),
        line: { type: lineOn.type, corner: Array.from(lineOn.data.slice(0, 4)), maxDiff: lineMaxDiff },
      }
    }, [courtyard('workbench', false), courtyard('workbench', true), courtyard('realtime_gi', false), courtyard('realtime_gi', true)])

    assert.equal(compare.wbClay.type, 'image/png')
    assert.equal(compare.wbClay.skyMaxA, 0, `wbClay skyMaxA: ${JSON.stringify(compare.wbClay)}`)
    assert.equal(compare.wbClay.minCoreA, 255, `wbClay minCoreA: ${JSON.stringify(compare.wbClay)}`)
    assert.ok(compare.wbClay.maxDiff <= 1 && compare.wbClay.meanDiff < 0.2, `wbClay diff: ${JSON.stringify(compare.wbClay)}`)

    assert.equal(compare.wbLit.type, 'image/png')
    assert.equal(compare.wbLit.skyMaxA, 0, `wbLit skyMaxA: ${JSON.stringify(compare.wbLit)}`)
    assert.equal(compare.wbLit.minCoreA, 255, `wbLit minCoreA: ${JSON.stringify(compare.wbLit)}`)
    assert.ok(compare.wbLit.maxDiff <= 1 && compare.wbLit.meanDiff < 0.2, `wbLit diff: ${JSON.stringify(compare.wbLit)}`)
    assert.ok(compare.wbLit.ballN > 500 && compare.wbLit.ballMeanB > 25, `metallic ball still reflects sky: ${JSON.stringify(compare.wbLit)}`)

    assert.equal(compare.giLit.type, 'image/png')
    assert.equal(compare.giLit.skyMaxA, 0, `giLit skyMaxA: ${JSON.stringify(compare.giLit)}`)
    assert.equal(compare.giLit.minCoreA, 255, `giLit minCoreA: ${JSON.stringify(compare.giLit)}`)
    assert.ok(compare.giLit.meanDiff < 1.0 && compare.giLit.p99Diff <= 4, `giLit diff: ${JSON.stringify(compare.giLit)}`)

    assert.equal(compare.line.type, 'image/png')
    assert.deepEqual(compare.line.corner, [255, 255, 255, 255])
    assert.equal(compare.line.maxDiff, 0, `line maxDiff: ${JSON.stringify(compare.line)}`)

    // Off-mode regression with alpha_mode: 'blend' under RealtimeGI (opaque export stays alpha=255 and blend object draws).
    const blendDoc = {
      scene: {
        ...courtyard('realtime_gi', false),
        objects: [
          ...courtyard('realtime_gi', false).objects.filter((o) => o.kind !== 'cube'),
          {
            id: 'sobj_veil',
            kind: 'primitive',
            name: '透明卡',
            parent_id: null,
            order: 4,
            transform: { position: [0, 0.4, 2.2], rotation: [0, 0, 0, 1], scale: [1.8, 1.4, 0.05] },
            visible: true,
            locked: false,
            primitive: { builtin: 'box@1' },
            material_slots: {
              main: {
                preset: 'principled@1',
                params: { color: '#cc3333', roughness: 0.4 },
                alpha_mode: 'blend',
                mapping: { kind: 'triplanar', size_m: 2, rotation_deg: 0, normal_strength: 1 },
                maps: { base_color: { content_revision_id: 'ccr_veil' } },
              },
            },
          },
        ],
      },
      models: {},
      revision: '1',
    }
    const blendCheck = await page.evaluate(async (doc) => {
      const { openShooter } = await import('/src/creative-scene/host/render.ts')
      const { loadSceneImages } = await import('/src/creative-scene/materials/images.ts')
      const { cameraFraming } = await import('/src/creative-scene/host/framing.ts')
      await loadSceneImages(doc.scene)
      const s = await openShooter(doc.scene, {}, 'lit')
      try {
        const blob = await s.shoot(cameraFraming(doc.scene, 'sobj_cam', 512), { kind: 'lit', type: 'image/png', transparent: false })
        const bm = await createImageBitmap(blob)
        const c = new OffscreenCanvas(bm.width, bm.height)
        const g = c.getContext('2d')
        g.drawImage(bm, 0, 0)
        const d = g.getImageData(0, 0, bm.width, bm.height).data
        let minA = 255
        let leftR = 0, rightR = 0, n = 0
        for (let y = Math.floor(bm.height * 0.45); y < Math.floor(bm.height * 0.55); y++) {
          for (let dx = 0; dx < 20; dx++) {
            const lk = (y * bm.width + Math.floor(bm.width * 0.43) + dx) * 4
            const rk = (y * bm.width + Math.floor(bm.width * 0.55) + dx) * 4
            leftR += d[lk]; rightR += d[rk]; n++
          }
        }
        for (let i = 3; i < d.length; i += 4) if (d[i] < minA) minA = d[i]
        return { minA, diffSides: Math.abs(leftR - rightR) / Math.max(1, n) }
      } finally {
        s.close()
      }
    }, blendDoc)
    assert.equal(blendCheck.minA, 255, 'off-mode export stays fully opaque')
    assert.ok(blendCheck.diffSides > 5, `alpha_mode: blend renders under RealtimeGI: ${JSON.stringify(blendCheck)}`)
    await ctx.close()
  } finally {
    await gpu.close()
  }
})

await check('transparent background: AA, WebGL2 <0.1 dark diagonal, DoF over white/black, fog/aerial and GI moving foreground', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const physNoon = JSON.parse(readFileSync(new URL('fixtures/scene-reference/physical-noon.json', import.meta.url), 'utf8'))
    const ctx = await gpu.newContext()
    const page = await ctx.newPage()
    await page.goto(`${base}/.scene-gi-qa.html`)
    await page.waitForFunction(() => window.__ready === true)

    const out = await page.evaluate(async (baseEnv) => {
      const { openShooter } = await import('/src/creative-scene/host/render.ts')
      const { cameraFraming } = await import('/src/creative-scene/host/framing.ts')
      const { gpuTestHooks } = await import('/src/creative-scene/render/gpu.ts')
      const { createRenderer } = await import('/src/creative-scene/render/gpu.ts')
      const { SceneRenderer } = await import('/src/creative-scene/render/sceneRenderer.ts')
      const THREE = window.__THREE

      const decode = async (blob) => {
        const bm = await createImageBitmap(blob)
        const c = new OffscreenCanvas(bm.width, bm.height)
        const g = c.getContext('2d')
        g.drawImage(bm, 0, 0)
        const d = g.getImageData(0, 0, bm.width, bm.height).data
        bm.close()
        return { w: c.width, h: c.height, d }
      }
      const checkEdges = (img) => {
        const { w, h, d } = img
        let skyMaxA = 0, skyMaxRGB = 0
        for (let y = Math.floor(h * 0.04); y < Math.floor(h * 0.14); y++) {
          for (let x = Math.floor(w * 0.78); x < Math.floor(w * 0.96); x++) {
            const k = (y * w + x) * 4
            if (d[k + 3] > skyMaxA) skyMaxA = d[k + 3]
            skyMaxRGB = Math.max(skyMaxRGB, d[k], d[k + 1], d[k + 2])
          }
        }
        // Interior brightness reference from solid box pixels (y in 0.25..0.55)
        let intMinL = 255, intMaxL = 0, intMaxBR = -255
        for (let y = Math.floor(h * 0.25); y < Math.floor(h * 0.55); y++) {
          for (let x = Math.floor(w * 0.3); x < Math.floor(w * 0.7); x++) {
            const k = (y * w + x) * 4
            if (d[k + 3] === 255) {
              const l = 0.2126 * d[k] + 0.7152 * d[k + 1] + 0.0722 * d[k + 2]
              if (l < intMinL) intMinL = l
              if (l > intMaxL) intMaxL = l
              intMaxBR = Math.max(intMaxBR, d[k + 2] - d[k])
            }
          }
        }
        let transCount = 0, badBlackHaloWhite = 0, badSkyHaloBlack = 0, worstBlueDiff = -255
        for (let y = 0; y < Math.floor(h * 0.58); y++) {
          for (let x = 0; x < w; x++) {
            const k = (y * w + x) * 4
            const a = d[k + 3]
            if (a > 0 && a < 255) {
              transCount++
              const af = a / 255
              // Straight-alpha composite onto white (#ffffff) and black (#000000)
              const lW = 0.2126 * (d[k] * af + 255 * (1 - af)) + 0.7152 * (d[k + 1] * af + 255 * (1 - af)) + 0.0722 * (d[k + 2] * af + 255 * (1 - af))
              const lB = 0.2126 * (d[k] * af) + 0.7152 * (d[k + 1] * af) + 0.0722 * (d[k + 2] * af)
              if (lW < intMinL - 4) badBlackHaloWhite++
              if (lB > intMaxL + 4) badSkyHaloBlack++
              const br = d[k + 2] - d[k]
              if (a > 24 && br > worstBlueDiff) worstBlueDiff = br
            }
          }
        }
        return { skyMaxA, skyMaxRGB, transCount, badBlackHaloWhite, badSkyHaloBlack, worstBlueDiff, intMaxBR }
      }

      const makeEdgeScene = (dof, color, ev100) => ({
        environment: {
          sky: structuredClone(baseEnv.sky),
          ambient: structuredClone(baseEnv.ambient),
          fog: { color: '#b8d0eb', near: 2, far: 40 },
        },
        render: { mode: 'lit', exposure_ev: 0, engine: 'workbench', resolution: '1k', exposure_mode: 'manual', exposure_ev100: ev100, exposure_compensation: 0, transparent_background: true },
        timeline: { fps: 24, markers: [] },
        objects: [
          { id: 'sobj_ground', kind: 'primitive', name: '地', parent_id: null, order: 0, transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, visible: true, locked: true, primitive: { builtin: 'ground@1', params: { size: 12 } } },
          { id: 'sobj_diag', kind: 'primitive', name: '斜柱', parent_id: null, order: 1, transform: { position: [0, 0.4, 0], rotation: [0, 0, Math.sin(0.22), Math.cos(0.22)], scale: [1.2, 2.8, 1.2] }, visible: true, locked: false, primitive: { builtin: 'box@1' }, material_slots: { main: { preset: 'principled@1', params: { color, roughness: 0.85 } } } },
          { id: 'sobj_cam', kind: 'camera', name: '相机', parent_id: null, order: 2, transform: { position: [0, 1.4, 7], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, visible: true, locked: false, camera: { focal_mm: 50, sensor_mm: [36, 24], aspect: '3:2', near: 0.1, far: 200, label: '', depth_of_field: dof, f_stop: 1.4, focus: 2.0, focus_object_id: '', exposure_mode: 'manual', iso: 100, shutter_s: 1 / 125, exposure_compensation: 0 } },
        ],
      })

      const shoot = async (scene, side = 1024) => {
        const s = await openShooter(scene, {}, 'lit')
        try {
          return await decode(await s.shoot(cameraFraming(scene, 'sobj_cam', side), { kind: 'lit', type: 'image/png', depthOfField: scene.objects[2].camera.depth_of_field, transparent: true }))
        } finally {
          s.close()
        }
      }

      const regular = checkEdges(await shoot(makeEdgeScene(false, '#c8c8c8', 15), 1024))
      const dof = checkEdges(await shoot(makeEdgeScene(true, '#c8c8c8', 15), 1024))

      // Compatibility mode (WebGL2, no MSAA, 4-ch SMAA) on <0.1 dark sRGB tilted box silhouette.
      gpuTestHooks.forceWebGL = true
      gpuTestHooks.forceCompatibility = true
      let darkCompat
      try {
        const darkScene = makeEdgeScene(false, '#040404', 20)
        darkScene.environment.fog = null
        darkScene.objects[1].material_slots.main.params.roughness = 1
        const darkImg = await shoot(darkScene, 512)
        const { w, h, d } = darkImg
        let darkMaxInt = 0, trans = 0, smoothRows = new Set()
        for (let y = Math.floor(h * 0.18); y < Math.floor(h * 0.45); y++) {
          for (let x = Math.floor(w * 0.25); x < Math.floor(w * 0.75); x++) {
            const k = (y * w + x) * 4
            const a = d[k + 3]
            if (a === 255) darkMaxInt = Math.max(darkMaxInt, d[k], d[k + 1], d[k + 2])
            else if (a > 0 && a < 255) {
              trans++
              const af = a / 255
              const lW = 0.2126 * (d[k] * af + 255 * (1 - af)) + 0.7152 * (d[k + 1] * af + 255 * (1 - af)) + 0.0722 * (d[k + 2] * af + 255 * (1 - af))
              if (lW > 26 && lW < 245) smoothRows.add(y)
            }
          }
        }
        darkCompat = { darkMaxInt, trans, smoothRowCount: smoothRows.size }
      } finally {
        gpuTestHooks.forceWebGL = false
        gpuTestHooks.forceCompatibility = false
      }

      // RealtimeGI moving foreground uncovering empty sky (TransparentTRAANode 4D clipAABB).
      const canvas = document.createElement('canvas')
      canvas.width = 512
      canvas.height = 512
      const gpu = await createRenderer({ canvas, output: 'pipeline', role: 'offscreen', alpha: true })
      const threeScene = new THREE.Scene()
      const cam = new THREE.PerspectiveCamera(45, 1, 0.1, 100)
      cam.position.set(0, 0, 5)
      cam.lookAt(0, 0, 0)
      threeScene.add(new THREE.DirectionalLight('#ffffff', 2))
      const mover = new THREE.Mesh(new THREE.BoxGeometry(2.2, 2.2, 1), new THREE.MeshStandardMaterial({ color: '#404040' }))
      threeScene.add(mover)
      const sr = new SceneRenderer(gpu, threeScene, cam)
      const frame = { width: 512, height: 512, pixelRatio: 1, aoPixelRatio: 1, dof: null, exposure: 1, wireframe: false, engine: 'realtime_gi', quality: 'interactive', transparent: true }
      let giUncoveredMaxA = 255, giBlockedMinA = 0
      try {
        for (let i = 0; i < 16; i++) {
          gpu.advanceFrame()
          sr.render(cam, frame)
          await gpu.settle()
        }
        const blocked = await decode(await gpu.capture(() => { gpu.advanceFrame(); sr.render(cam, frame) }, 'image/png'))
        giBlockedMinA = blocked.d[(256 * 512 + 256) * 4 + 3]
        // Move foreground far offscreen so center exposes empty sky.
        mover.position.set(16, 0, 0)
        for (let i = 0; i < 4; i++) {
          gpu.advanceFrame()
          sr.render(cam, frame)
          await gpu.settle()
        }
        const uncovered = await decode(await gpu.capture(() => { gpu.advanceFrame(); sr.render(cam, frame) }, 'image/png'))
        giUncoveredMaxA = 0
        for (let y = 220; y < 292; y++) {
          for (let x = 220; x < 292; x++) {
            const a = uncovered.d[(y * 512 + x) * 4 + 3]
            if (a > giUncoveredMaxA) giUncoveredMaxA = a
          }
        }
      } finally {
        sr.dispose()
        gpu.dispose()
      }

      return { regular, dof, darkCompat, giBlockedMinA, giUncoveredMaxA }
    }, physNoon.environment)

    assert.equal(out.regular.skyMaxA, 0, `regular.skyMaxA: ${JSON.stringify(out)}`)
    assert.equal(out.regular.skyMaxRGB, 0, `fog leaves empty sky transparent and black: ${JSON.stringify(out.regular)}`)
    assert.ok(out.regular.transCount > 20 && out.regular.badBlackHaloWhite === 0 && out.regular.badSkyHaloBlack === 0 && out.regular.worstBlueDiff <= out.regular.intMaxBR + 10, `regular AA: ${JSON.stringify(out.regular)}`)
    assert.equal(out.dof.skyMaxA, 0, `dof.skyMaxA: ${JSON.stringify(out.dof)}`)
    assert.ok(out.dof.transCount > 50 && out.dof.badBlackHaloWhite === 0 && out.dof.badSkyHaloBlack === 0 && out.dof.worstBlueDiff <= out.dof.intMaxBR + 10, `DoF edges: ${JSON.stringify(out.dof)}`)
    assert.ok(out.darkCompat.darkMaxInt < 26 && out.darkCompat.trans >= 15 && out.darkCompat.smoothRowCount >= 10, `WebGL2 <0.1 dark diagonal SMAA: ${JSON.stringify(out.darkCompat)}`)
    assert.equal(out.giBlockedMinA, 255, `giBlockedMinA: ${JSON.stringify(out)}`)
    assert.equal(out.giUncoveredMaxA, 0, `TransparentTRAANode leaves zero ghosting when foreground moves away: ${JSON.stringify(out)}`)

    await ctx.close()
  } finally {
    await gpu.close()
  }
})

await check('transparent background: clear glass, frosted glass silhouette, colored volume and night sky', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const physNoon = JSON.parse(readFileSync(new URL('fixtures/scene-reference/physical-noon.json', import.meta.url), 'utf8'))
    const ctx = await gpu.newContext()
    const page = await ctx.newPage()
    await page.goto(`${base}/.scene-gi-qa.html`)
    await page.waitForFunction(() => window.__ready === true)

    const out = await page.evaluate(async (baseEnv) => {
      const { openShooter } = await import('/src/creative-scene/host/render.ts')
      const { cameraFraming } = await import('/src/creative-scene/host/framing.ts')
      const { physicalMoon, sunVector } = await import('/src/creative-scene/world/astro.ts')
      const { SceneRenderer } = await import('/src/creative-scene/render/sceneRenderer.ts')
      const { completeSky } = await import('/src/creative-scene/world/physicalSky.ts')
      const THREE = window.__THREE

      const decode = async (blob) => {
        const bm = await createImageBitmap(blob)
        const c = new OffscreenCanvas(bm.width, bm.height)
        const g = c.getContext('2d')
        g.drawImage(bm, 0, 0)
        const d = g.getImageData(0, 0, bm.width, bm.height).data
        bm.close()
        return { w: c.width, h: c.height, d }
      }
      const shoot = async (scene, camId, side = 512) => {
        const s = await openShooter(scene, {}, 'lit')
        try {
          return await decode(await s.shoot(cameraFraming(scene, camId, side), { kind: 'lit', type: 'image/png', transparent: scene.render.transparent_background }))
        } finally {
          s.close()
        }
      }

      const lookQuat = (eye, target) => {
        const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(new THREE.Vector3(...eye), new THREE.Vector3(...target), new THREE.Vector3(0, 1, 0)))
        return [q.x, q.y, q.z, q.w]
      }

      // 1. Clear & frosted glass straddling opaque warm box (left) and open physical sky (right).
      const glassScene = (roughness, transparent) => ({
        environment: structuredClone(baseEnv),
        render: { mode: 'lit', exposure_ev: 0, engine: 'workbench', resolution: '1k', exposure_mode: 'manual', exposure_ev100: 15, exposure_compensation: 0, transparent_background: transparent },
        timeline: { fps: 24, markers: [] },
        objects: [
          { id: 'sobj_ground', kind: 'primitive', name: '地', parent_id: null, order: 0, transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, visible: true, locked: true, primitive: { builtin: 'ground@1', params: { size: 12 } } },
          { id: 'sobj_back', kind: 'primitive', name: '背箱', parent_id: null, order: 1, transform: { position: [-1.1, 0, -2.0], rotation: [0, 0, 0, 1], scale: [2.2, 2.2, 1.0] }, visible: true, locked: false, primitive: { builtin: 'box@1' }, material_slots: { main: { preset: 'principled@1', params: { color: '#d8a878', roughness: 0.6 } } } },
          { id: 'sobj_glass', kind: 'primitive', name: '玻璃板', parent_id: null, order: 2, transform: { position: [0, 0.2, 0], rotation: [0, 0, 0, 1], scale: [3.6, 2.2, 0.12] }, visible: true, locked: false, primitive: { builtin: 'box@1' }, material_slots: { main: { preset: 'principled@1', params: { color: '#ffffff', transmission: 1, roughness, ior: 1.5, thickness: 0.1 } } } },
          { id: 'sobj_cam', kind: 'camera', name: '相机', parent_id: null, order: 3, transform: { position: [0, 1.2, 5.8], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, visible: true, locked: false, camera: { focal_mm: 35, sensor_mm: [36, 24], aspect: '3:2', near: 0.1, far: 200, label: '', depth_of_field: false, f_stop: 2.8, focus: 5.8, focus_object_id: '', exposure_mode: 'manual', iso: 100, shutter_s: 1 / 125, exposure_compensation: 0 } },
        ],
      })
      const clearOff = await shoot(glassScene(0, false), 'sobj_cam', 512)
      const clearOn = await shoot(glassScene(0, true), 'sobj_cam', 512)
      const highlight = async (blend, opacity) => {
        const scene = glassScene(0.16, true)
        const [, , glass, camera] = scene.objects
        scene.environment.sky = { kind: 'color', color: '#000000' }
        const material = glass.material_slots.main
        material.params.opacity = opacity
        if (blend) material.alpha_mode = 'blend'
        scene.objects = [glass, camera, {
          id: 'sobj_point', kind: 'light', name: '高光', parent_id: null, order: 4, visible: true, locked: false,
          transform: { position: [0.3, 1.2, 3], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
          light: { type: 'point', color: '#ff0000', intensity: 200, cast_shadow: false, distance: 0, decay: 2 },
        }]
        const image = await shoot(scene, 'sobj_cam', 512)
        let red = 0
        let n = 0
        for (let y = Math.floor(image.h * 0.42); y < image.h * 0.55; y++) {
          for (let x = Math.floor(image.w * 0.43); x < image.w * 0.57; x++) {
            const i = (y * image.w + x) * 4
            red += image.d[i] * image.d[i + 3] / 255
            n++
          }
        }
        return red / n
      }
      const reflection = { solid: await highlight(false, 1), blended: await highlight(true, 1), halfOpacity: await highlight(true, 0.5) }
      // Right-upper pure sky through clear glass: x in 0.60..0.72, y in 0.25..0.38
      let clearSkyMinA = 255, clearSkyMaxA = 0
      for (let y = Math.floor(clearOn.h * 0.25); y < Math.floor(clearOn.h * 0.38); y++) {
        for (let x = Math.floor(clearOn.w * 0.60); x < Math.floor(clearOn.w * 0.72); x++) {
          const a = clearOn.d[(y * clearOn.w + x) * 4 + 3]
          if (a < clearSkyMinA) clearSkyMinA = a
          if (a > clearSkyMaxA) clearSkyMaxA = a
        }
      }
      // Left opaque backing through clear glass: x in 0.28..0.40, y in 0.35..0.48
      let clearBackMinA = 255, clearBackSumDiff = 0, clearBackN = 0
      for (let y = Math.floor(clearOn.h * 0.35); y < Math.floor(clearOn.h * 0.48); y++) {
        for (let x = Math.floor(clearOn.w * 0.28); x < Math.floor(clearOn.w * 0.40); x++) {
          const k = (y * clearOn.w + x) * 4
          if (clearOn.d[k + 3] < clearBackMinA) clearBackMinA = clearOn.d[k + 3]
          clearBackSumDiff += Math.max(Math.abs(clearOff.d[k] - clearOn.d[k]), Math.abs(clearOff.d[k + 1] - clearOn.d[k + 1]), Math.abs(clearOff.d[k + 2] - clearOn.d[k + 2]))
          clearBackN++
        }
      }
      // Frosted glass straddling the right silhouette edge of back box (y ~ 0.40..0.54, x ~ 0.44..0.56).
      // Change only the visible background. The glass's environment map and
      // the backing object's lighting stay fixed, including colored reflections.
      const frost = async (transparent, color) => {
        const originalRender = SceneRenderer.prototype.render
        const background = new THREE.Color(color)
        SceneRenderer.prototype.render = function (camera, frame) {
          const previous = this.scene.background
          this.scene.background = background
          try {
            return originalRender.call(this, camera, frame)
          } finally {
            this.scene.background = previous
          }
        }
        try {
          const scene = glassScene(0.35, transparent)
          scene.environment.sky = { kind: 'color', color: '#8a8f98' }
          return await shoot(scene, 'sobj_cam', 512)
        } finally {
          SceneRenderer.prototype.render = originalRender
        }
      }
      const redOn = await frost(true, '#e40019')
      const blueOn = await frost(true, '#244bfc')
      const redOff = await frost(false, '#e40019')
      const blueOff = await frost(false, '#244bfc')
      let frostOnDiff = 0, frostOffDiff = 0
      const transitionAlphas = new Set()
      for (let y = Math.floor(redOn.h * 0.40); y < Math.floor(redOn.h * 0.54); y++) {
        for (let x = Math.floor(redOn.w * 0.44); x < Math.floor(redOn.w * 0.56); x++) {
          const k = (y * redOn.w + x) * 4
          const alpha = redOn.d[k + 3]
          if (alpha >= 30 && alpha < 250) {
            transitionAlphas.add(alpha)
            for (let c = 0; c < 4; c++) {
              frostOnDiff = Math.max(frostOnDiff, Math.abs(redOn.d[k + c] - blueOn.d[k + c]))
              frostOffDiff = Math.max(frostOffDiff, Math.abs(redOff.d[k + c] - blueOff.d[k + c]))
            }
          }
        }
      }

      // 2. Colored volume in front of empty sky.
      const volEye = [0, 1.5, 6.5]
      const volScene = (transparent) => ({
        environment: structuredClone(baseEnv),
        render: { mode: 'lit', exposure_ev: 0, engine: 'workbench', resolution: '1k', exposure_mode: 'manual', exposure_ev100: 15, exposure_compensation: 0, transparent_background: transparent },
        timeline: { fps: 24, markers: [] },
        objects: [
          { id: 'sobj_ground', kind: 'primitive', name: '地', parent_id: null, order: 0, transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, visible: true, locked: true, primitive: { builtin: 'ground@1', params: { size: 12 } } },
          { id: 'sobj_vol', kind: 'volume', name: '彩雾', parent_id: null, order: 1, transform: { position: [0, 2.4, 0], rotation: [0, 0, 0, 1], scale: [2.4, 1.8, 2.4] }, visible: true, locked: false, volume: { shape: 'sphere', scatter_color: '#ff4411', scatter_density: 1.5, anisotropy: 0, absorption_color: '#ff4411', absorption_density: 0.6, edge_falloff: 0.3, cast_shadow: false } },
          { id: 'sobj_cam', kind: 'camera', name: '相机', parent_id: null, order: 2, transform: { position: volEye, rotation: lookQuat(volEye, [0, 2.4, 0]), scale: [1, 1, 1] }, visible: true, locked: false, camera: { focal_mm: 35, sensor_mm: [36, 24], aspect: '3:2', near: 0.1, far: 200, label: '', depth_of_field: false, f_stop: 2.8, focus: 6.5, focus_object_id: '', exposure_mode: 'manual', iso: 100, shutter_s: 1 / 125, exposure_compensation: 0 } },
        ],
      })
      const volImg = await shoot(volScene(true), 'sobj_cam', 512)
      const neutralVolume = volScene(true)
      neutralVolume.objects.find((obj) => obj.kind === 'volume').volume.scatter_color = '#ffffff'
      const neutralImg = await shoot(neutralVolume, 'sobj_cam', 512)
      let volCornerMaxA = 0, volMidMinA = 255, volMidMaxA = 0, volRedBias = 0, neutralRedBias = 0, volN = 0
      for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) volCornerMaxA = Math.max(volCornerMaxA, volImg.d[(y * volImg.w + x) * 4 + 3])
      for (let y = Math.floor(volImg.h * 0.45); y < Math.floor(volImg.h * 0.55); y++) {
        for (let x = Math.floor(volImg.w * 0.45); x < Math.floor(volImg.w * 0.55); x++) {
          const k = (y * volImg.w + x) * 4
          const a = volImg.d[k + 3]
          volMidMinA = Math.min(volMidMinA, a)
          volMidMaxA = Math.max(volMidMaxA, a)
          volRedBias += volImg.d[k] - volImg.d[k + 2]
          neutralRedBias += neutralImg.d[k] - neutralImg.d[k + 2]
          volN++
        }
      }

      // 3. Night sky (stars + moon up at Beijing 2026-10-26 19:15): aim toward moon azimuth slightly upward.
      const nightSky = completeSky({
        ...baseEnv.sky,
        sun_mode: 'location',
        latitude_deg: 39.9042,
        longitude_deg: 116.4074,
        timezone: 'Asia/Shanghai',
        place: '北京',
        date: '2026-10-26',
        local_time: '19:15',
        night: { moon: true, stars: true, milky_way: true, moon_strength: 1, moon_temperature_k: 6500, stars_strength: 1, stars_temperature_k: 6500, night_look: 1 },
      })
      const moonWhere = physicalMoon(nightSky)
      const mVec = sunVector(moonWhere.elevationDeg, moonWhere.azimuthDeg)
      const hLen = Math.hypot(mVec.x, mVec.z) || 1
      const horiz = [mVec.x / hLen, 0, mVec.z / hLen]
      const nEye = [-horiz[0] * 6, 1.5, -horiz[2] * 6]
      const nTarget = [horiz[0] * 10, 1.5 + 16 * Math.tan((((moonWhere.elevationDeg ?? 20) * 0.45) * Math.PI) / 180), horiz[2] * 10]
      const nightDoc = (transparent) => ({
        environment: { sky: structuredClone(nightSky), ambient: structuredClone(baseEnv.ambient), fog: null },
        render: { mode: 'lit', exposure_ev: 0, engine: 'workbench', resolution: '1k', exposure_mode: 'ambient', exposure_ev100: -3, exposure_compensation: 0, transparent_background: transparent },
        timeline: { fps: 24, markers: [] },
        objects: [
          { id: 'sobj_ground', kind: 'primitive', name: '地', parent_id: null, order: 0, transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, visible: true, locked: true, primitive: { builtin: 'ground@1', params: { size: 40 } } },
          { id: 'sobj_cube', kind: 'primitive', name: '白箱', parent_id: null, order: 1, transform: { position: [horiz[0] * 1.5, 0, horiz[2] * 1.5], rotation: [0, 0, 0, 1], scale: [1.8, 1.0, 1.8] }, visible: true, locked: false, primitive: { builtin: 'box@1' }, material_slots: { main: { preset: 'principled@1', params: { color: '#e8e8e8', roughness: 0.7 } } } },
          { id: 'sobj_cam', kind: 'camera', name: '夜空相机', parent_id: null, order: 2, transform: { position: nEye, rotation: lookQuat(nEye, nTarget), scale: [1, 1, 1] }, visible: true, locked: false, camera: { focal_mm: 24, sensor_mm: [36, 24], aspect: '3:2', near: 0.1, far: 200, label: '', depth_of_field: false, f_stop: 2.8, focus: 6, focus_object_id: '', exposure_mode: 'ambient', iso: 100, shutter_s: 1 / 125, exposure_compensation: 0 } },
        ],
      })
      const nightOff = await shoot(nightDoc(false), 'sobj_cam', 512)
      const nightOn = await shoot(nightDoc(true), 'sobj_cam', 512)
      let skyMaxOffLum = 0
      for (let y = 0; y < Math.floor(nightOn.h * 0.40); y++) {
        for (let x = 0; x < nightOn.w; x++) {
          const k = (y * nightOn.w + x) * 4
          if (nightOn.d[k + 3] > 0) continue
          const l = 0.2126 * nightOff.d[k] + 0.7152 * nightOff.d[k + 1] + 0.0722 * nightOff.d[k + 2]
          if (l > skyMaxOffLum) skyMaxOffLum = l
        }
      }
      // Also verify every pixel in top sky strip y < 0.35*h has alpha === 0 in transparent output and baseline saw stars/moon.
      let topStripMaxA = 0
      for (let y = 0; y < Math.floor(nightOn.h * 0.35); y++) {
        for (let x = 0; x < nightOn.w; x++) topStripMaxA = Math.max(topStripMaxA, nightOn.d[(y * nightOn.w + x) * 4 + 3])
      }
      let litSumL = 0, litDiffSum = 0, litN = 0
      for (let y = Math.floor(nightOn.h * 0.72); y < nightOn.h - 4; y++) {
        for (let x = Math.floor(nightOn.w * 0.3); x < Math.floor(nightOn.w * 0.7); x++) {
          const k = (y * nightOn.w + x) * 4
          if (nightOn.d[k + 3] === 255) {
            litSumL += 0.2126 * nightOn.d[k] + 0.7152 * nightOn.d[k + 1] + 0.0722 * nightOn.d[k + 2]
            litDiffSum += Math.max(Math.abs(nightOff.d[k] - nightOn.d[k]), Math.abs(nightOff.d[k + 1] - nightOn.d[k + 1]), Math.abs(nightOff.d[k + 2] - nightOn.d[k + 2]))
            litN++
          }
        }
      }

      return {
        reflection,
        clear: { skyMinA: clearSkyMinA, skyMaxA: clearSkyMaxA, backMinA: clearBackMinA, backMeanDiff: clearBackSumDiff / Math.max(1, clearBackN) },
        frost: { transitionSteps: transitionAlphas.size, onDiff: frostOnDiff, offDiff: frostOffDiff },
        vol: { cornerMaxA: volCornerMaxA, midMinA: volMidMinA, midMaxA: volMidMaxA, redShift: (volRedBias - neutralRedBias) / volN },
        night: { topStripMaxA, skyMaxOffLum, litMeanL: litSumL / Math.max(1, litN), litMeanDiff: litDiffSum / Math.max(1, litN), litN, moonElev: moonWhere?.elevationDeg },
      }
    }, physNoon.environment)

    assert.ok(out.clear.skyMinA >= 8 && out.clear.skyMaxA < 255, `clear glass over sky: ${JSON.stringify(out.clear)}`)
    assert.ok(out.reflection.solid > 10 && Math.abs(out.reflection.blended - out.reflection.solid) <= 2 &&
      out.reflection.halfOpacity < out.reflection.blended * 0.8 && out.reflection.halfOpacity > out.reflection.blended * 0.2,
    `glass highlights composited over black: ${JSON.stringify(out.reflection)}`)
    assert.ok(out.clear.backMinA === 255 && out.clear.backMeanDiff < 1.0, `clear glass over opaque object: ${JSON.stringify(out.clear)}`)
    assert.ok(out.frost.transitionSteps >= 10 && out.frost.onDiff <= 1 && out.frost.offDiff > 20, `frosted glass keeps a smooth silhouette and excludes only the visible background: ${JSON.stringify(out.frost)}`)
    assert.ok(out.vol.cornerMaxA === 0 && out.vol.midMinA > 0 && out.vol.midMaxA < 255 && out.vol.redShift > 5, `colored volume: ${JSON.stringify(out.vol)}`)
    assert.ok(out.night.topStripMaxA === 0 && out.night.skyMaxOffLum > 15 && out.night.litN > 100 && out.night.litMeanL > 5 && out.night.litMeanDiff < 1.0, `night sky: ${JSON.stringify(out.night)}`)

    await ctx.close()
  } finally {
    await gpu.close()
  }
})

await check('transparent background: 4K and 8K lossless PNG with depth of field and size-rejection cleanup', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  try {
    const physNoon = JSON.parse(readFileSync(new URL('fixtures/scene-reference/physical-noon.json', import.meta.url), 'utf8'))
    const server = new SceneServer()
    server.scene.environment = structuredClone(physNoon.environment)
    server.scene.render = { mode: 'lit', exposure_ev: 0, engine: 'workbench', resolution: '4k', exposure_mode: 'manual', exposure_ev100: 15, exposure_compensation: 0, transparent_background: true }
    server.external([
      {
        op: 'add_objects',
        objects: [
          { id: objectID('box4k'), kind: 'primitive', name: '箱', parent_id: null, order: 1, transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1.5, 1.5, 1.5] }, visible: true, locked: false, primitive: { builtin: 'box@1' }, material_slots: { main: { preset: 'principled@1', params: { color: '#dce0e6' } } } },
          cameraObject(objectID('cam4k'), '方形相机', 2, { aspect: '1:1', focal_mm: 35, depth_of_field: true, f_stop: 1.4, focus: 2 }, [0, 1.6, 6.5]),
        ],
      },
    ])
    const { context, page, errors } = await open(server, { query: '?export=1', context: await gpu.newContext({ viewport: { width: 1280, height: 820 } }) })
    await shading(page, '最终渲染')
    await page.getByRole('button', { name: '导出' }).first().click()
    const dialog = page.getByRole('dialog', { name: '导出分镜' })
    await dialog.waitFor()
    await dialog.getByRole('button', { name: '导出' }).click()
    await waitFor(() => server.exports.length === 1, '4K transparent export submitted', 120_000)
    await dialog.getByRole('button', { name: '留在编辑器' }).click()
    await dialog.waitFor({ state: 'detached' })

    const exported = server.exports[0].payload
    assert.equal(exported.effective_transparent_background, true)
    const images = Object.fromEntries(exported.shots[0].images.map((i) => [i.pass, { mime: server.uploads.get(i.upload_id).mime, bytes: server.uploadBytes.get(i.upload_id) }]))
    assert.equal(images.clay.mime, 'image/png')
    assert.equal(images.lit.mime, 'image/png')
    assert.equal(images.line.mime, 'image/png')
    assert.deepEqual(pngSize(images.clay.bytes), { width: 4096, height: 4096 })
    const decodedInfo = await page.evaluate(async ([b64Clay, b64Lit]) => {
      const checkPNG = async (b64) => {
        const bm = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob())
        const c = new OffscreenCanvas(bm.width, bm.height)
        const g = c.getContext('2d')
        g.drawImage(bm, 0, 0)
        const d = g.getImageData(0, 0, 32, 32).data
        let skyMaxA = 0
        for (let i = 3; i < d.length; i += 4) if (d[i] > skyMaxA) skyMaxA = d[i]
        return { w: bm.width, h: bm.height, skyMaxA }
      }
      return { clay: await checkPNG(b64Clay), lit: await checkPNG(b64Lit) }
    }, [images.clay.bytes.toString('base64'), images.lit.bytes.toString('base64')])
    assert.deepEqual(decodedInfo, { clay: { w: 4096, h: 4096, skyMaxA: 0 }, lit: { w: 4096, h: 4096, skyMaxA: 0 } })

    await page.getByRole('tab', { name: '渲染', exact: true }).click()
    const resolutions = page.getByRole('group', { name: '输出分辨率' })
    await resolutions.getByRole('button', { name: '8K', exact: true }).click()
    await waitFor(() => server.scene.render.resolution === '8k', '8K settings saved')
    await page.getByRole('button', { name: '导出' }).first().click()
    await dialog.getByRole('checkbox', { name: '线稿', exact: true }).uncheck()
    await dialog.getByRole('checkbox', { name: '材质光照', exact: true }).check()
    const start8k = performance.now()
    console.log('8K square DOF export started')
    await dialog.getByRole('button', { name: '导出' }).click()
    await waitFor(() => server.exports.length === 2, '8K transparent export submitted', 120_000)
    await dialog.getByRole('button', { name: '留在编辑器' }).click()
    await dialog.waitFor({ state: 'detached' })
    console.log(`8K square DOF export completed in ${Math.round(performance.now() - start8k)} ms`)
    const [shot8k] = server.exports[1].payload.shots
    assert.deepEqual(shot8k.images.map((image) => image.pass), ['clay', 'lit'])
    for (const { upload_id } of shot8k.images) {
      assert.equal(server.uploads.get(upload_id).mime, 'image/png')
      const png8k = server.uploadBytes.get(upload_id)
      assert.deepEqual(pngSize(png8k), { width: 8192, height: 8192 })
      const skyAlpha = await page.evaluate(async (src) => {
        const bm = await createImageBitmap(await (await fetch(src)).blob())
        const c = new OffscreenCanvas(1, 1)
        const ctx = c.getContext('2d')
        ctx.drawImage(bm, 0, 0, 1, 1, 0, 0, 1, 1)
        bm.close()
        return ctx.getImageData(0, 0, 1, 1).data[3]
      }, `data:image/png;base64,${png8k.toString('base64')}`)
      assert.equal(skyAlpha, 0)
    }

    // A backend size rejection keeps the dialog open and cleans the successful partial uploads.
    await resolutions.getByRole('button', { name: '4K', exact: true }).click()
    await waitFor(() => server.scene.render.resolution === '4k', '4K settings restored')
    server.rejectUploadAfter = { after: 1, status: 413, body: { error: { code: 'creative_size_limit', message: '单张图片超过上限' } } }
    await page.getByRole('button', { name: '导出' }).first().click()
    await dialog.getByRole('button', { name: '导出' }).click()
    await dialog.getByRole('alert').filter({ hasText: '导出原图超过分镜上传大小上限' }).waitFor({ timeout: 120_000 })
    await waitFor(() => server.discarded.length >= 1, 'partial staged uploads discarded on size limit')
    assert.equal(server.exports.length, 2, 'size limit stops before submit')

    assert.deepEqual(errors, [])
    await context.close()
  } finally {
    await gpu.close()
  }
})

// --- pose mode (scene-pose-mode): SCENE_E2E_ONLY='pose-mode-wheel' runs one ------------------------------------------

await check('pose-mode-wheel: held Tab pointed at 姿态模式 enters it, bones drawn; let go at the centre or tapped and Tab again changes nothing; a click picks a bone; other objects are not picked', async () => {
  const server = new SceneServer()
  const box = gid('posebox')
  server.scene = {
    ...posedScene(),
    render: { mode: 'clay' },
    objects: [
      posedScene().objects[0],
      { id: box, kind: 'primitive', name: '方块', parent_id: null, order: 2, transform: { ...identity(), position: [1.2, 0, 0] }, visible: true, locked: false, primitive: { builtin: 'box@1', params: {} }, material_slots: {} },
    ],
  }
  server.models.set(markRev, markModel)
  server.history[0] = server.record(['*'], [], null)
  const { context, page, errors } = await open(server)
  const mode = () => page.locator('.cc-scene-mode').textContent().catch(() => null)
  const hint = () => page.locator('.cc-scene-hint').textContent()
  await page.getByRole('treeitem', { name: /素体/ }).click()
  await page.keyboard.press('Period')
  await sleep(800)
  const { x, y } = await viewportCenter(page)

  // Held, pointed up, let go: pose mode, and the wheel had no edit mode.
  await page.mouse.move(x, y)
  await page.locator('.cc-scene-editor').focus()
  await page.keyboard.down('Tab')
  await page.locator('.cc-scene-wheel').waitFor({ state: 'attached' })
  assert.deepEqual(await page.locator('.cc-scene-wheel-item').evaluateAll((items) => items.map((i) => i.dataset.mode)), ['object', 'pose'])
  await page.mouse.move(x, y - 90, { steps: 4 })
  assert.equal(await page.locator('.cc-scene-wheel-item[data-hover]').getAttribute('data-mode'), 'pose', 'pointing lights it')
  await sleep(300)
  await page.keyboard.up('Tab')
  await waitFor(async () => /^姿态模式：素体/.test((await mode()) ?? ''), 'the status bar shows pose mode')
  assert.equal(await page.locator('.cc-scene-wheel').count(), 0)
  assert.equal(await page.getByRole('combobox', { name: '模式' }).inputValue(), 'pose', 'the header says so too')

  // Held and let go at the centre: no switch. Tapped, it stays lit; Tab again closes it.
  await page.mouse.move(x, y)
  await page.keyboard.down('Tab')
  await sleep(300)
  await page.keyboard.up('Tab')
  assert.equal(await page.locator('.cc-scene-wheel').count(), 0)
  assert.match((await mode()) ?? '', /^姿态模式/)
  await page.keyboard.press('Tab')
  await page.locator('.cc-scene-wheel[data-phase="lit"]').waitFor({ state: 'attached' })
  await page.keyboard.press('KeyA')
  assert.ok(!/已选/.test(await hint()), 'an open wheel takes the other keys')
  await page.keyboard.press('Tab')
  await page.locator('.cc-scene-wheel').waitFor({ state: 'detached' })
  assert.match((await mode()) ?? '', /^姿态模式/)

  // A selects every bone, drawn light blue; a click on one picks it alone.
  await page.keyboard.press('KeyA')
  await waitFor(async () => /已选 \d+ 根骨骼/.test(await hint()), 'A selects the bones')
  const all = Number(/已选 (\d+) 根骨骼/.exec(await hint())[1])
  assert.ok(all >= 15, `${all} bones drawn`)
  await sleep(300)
  const canvas = await page.locator('.cc-scene-viewport canvas').boundingBox()
  const png = await page.screenshot({ clip: canvas })
  if (process.env.SCENE_E2E_SHOTS) await writeFile(`${process.env.SCENE_E2E_SHOTS}/pose-mode-bones.png`, png)
  const blue = await page.evaluate(async (src) => {
    const img = await new Promise((resolve) => { const i = new Image(); i.onload = () => resolve(i); i.src = src })
    const c = document.createElement('canvas')
    c.width = img.width
    c.height = img.height
    const g = c.getContext('2d')
    g.drawImage(img, 0, 0)
    const d = g.getImageData(0, 0, c.width, c.height).data
    // The selected bones' light blue (lines a pixel wide, blended with what is behind), away from the edges and
    // the axis widget's blue at the top right.
    for (let py = 40; py < c.height - 40; py++)
      for (let px = 40; px < c.width - 40; px++) {
        if (px > c.width - 160 && py < 160) continue
        const i = 4 * (py * c.width + px)
        if (d[i + 2] > 175 && d[i + 2] - d[i] > 40 && d[i + 1] > d[i]) return { x: px * img.width / c.width, y: py * img.height / c.height }
      }
    return null
  }, `data:image/png;base64,${png.toString('base64')}`)
  assert.ok(blue, 'selected bones are drawn light blue')
  await page.mouse.click(canvas.x + blue.x, canvas.y + blue.y)
  await waitFor(async () => /已选 1 根骨骼/.test(await hint()), 'a click on a bone selects it alone')
  assert.equal(await page.locator('.cc-scene-bones li').count(), 1, 'the properties list it')
  await page.keyboard.press('KeyA')
  await page.keyboard.press('Alt+KeyA')
  await waitFor(async () => !/已选/.test(await hint()), 'Alt+A selects none')

  // The box is not picked in pose mode.
  const sent = server.commands.length
  await page.getByRole('treeitem', { name: /素体/ }).waitFor()
  await page.mouse.click(x + Math.min(240, canvas.width / 2 - 20), y)
  assert.equal(await page.getByRole('treeitem', { name: /方块/ }).getAttribute('aria-selected'), 'false', 'the box stays unselected')
  assert.match((await mode()) ?? '', /^姿态模式/)
  assert.equal(server.commands.length, sent, 'selecting bones saves nothing')

  // Out by the wheel; the box's wheel has edit mode, no pose mode.
  await chooseMode(page, 'object')
  await waitFor(async () => (await page.locator('.cc-scene-mode').count()) === 0, 'back in object mode')
  await page.getByRole('treeitem', { name: /方块/ }).click()
  await page.locator('.cc-scene-editor').focus()
  await page.keyboard.press('Tab')
  await page.locator('.cc-scene-wheel').waitFor({ state: 'attached' })
  assert.deepEqual(await page.locator('.cc-scene-wheel-item').evaluateAll((items) => items.map((i) => i.dataset.mode)), ['object', 'edit'])
  await page.keyboard.press('Escape')
  await page.locator('.cc-scene-wheel').waitFor({ state: 'detached' })
  assert.deepEqual(errors, [])
  await context.close()
})

await check('pose-fk: R on the selected bones, 30 typed and Enter, is one scene edit of their pose; one Cmd+Z takes it back; Alt+R clears in one edit (AC-2, AC-5, AC-7)', async () => {
  const server = new SceneServer()
  server.scene = { ...posedScene(), render: { mode: 'clay' }, objects: [posedScene().objects[0]] }
  server.models.set(markRev, markModel)
  server.history[0] = server.record(['*'], [], null)
  const { context, page, errors } = await open(server)
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  const hint = () => page.locator('.cc-scene-hint').textContent()
  await page.getByRole('treeitem', { name: /素体/ }).click()
  await page.keyboard.press('Period')
  await sleep(800)
  const { x, y } = await viewportCenter(page)
  await page.mouse.move(x, y)
  await chooseMode(page, 'pose')
  await waitFor(async () => /^姿态模式/.test((await page.locator('.cc-scene-mode').textContent()) ?? ''), 'pose mode')
  await page.keyboard.press('KeyR')
  await waitFor(async () => /先选中骨骼/.test(await hint()), 'R without bones says so')
  await page.keyboard.press('KeyS')
  await waitFor(async () => /骨骼不能缩放/.test(await hint()), 'S says bones do not scale')
  await page.keyboard.press('KeyA')
  await waitFor(async () => /已选 \d+ 根骨骼/.test(await hint()), 'A selects the bones')
  const sent = server.commands.length
  await page.mouse.move(x + 80, y)
  await page.keyboard.press('KeyR')
  await waitFor(async () => /^旋转/.test((await page.locator('.cc-scene-mode, .cc-scene-hint').allTextContents()).join(' ').trim()) || (await hint()).includes('旋转'), 'the modal runs')
  await page.keyboard.type('30')
  await page.keyboard.press('Enter')
  await waitFor(() => server.commands.length === sent + 1, 'one command')
  const ops = server.commands.at(-1).payload.operations
  assert.equal(ops.length, 1)
  assert.equal(ops[0].op, 'update_objects')
  // Every bone turned together: the children keep their place on their parents, as in Blender, so only the hips change.
  const written = ops[0].updates[0].pose
  assert.deepEqual(Object.keys(written ?? {}), ['hips'], `the bones' pose written: ${JSON.stringify(written)}`)
  assert.ok(written.hips.rotation?.length === 4 && !written.hips.position)
  const body = () => server.scene.objects.find((o) => o.id === posedBody)
  await waitFor(() => !!body().pose, 'stored')
  assert.ok(/^姿态模式/.test((await page.locator('.cc-scene-mode').textContent()) ?? ''), 'still in pose mode')
  await page.keyboard.press(`${mod}+KeyZ`)
  await waitFor(() => !body().pose, 'one Cmd+Z takes the whole turn back')
  assert.equal(server.commands.length, sent + 2)

  // Alt+R (AC-5): turned again, the selected bones' rotations go back to rest in one edit, one Cmd+Z away.
  await page.keyboard.press(`${mod}+Shift+KeyZ`)
  await waitFor(() => !!body().pose?.hips, 'redone')
  await page.keyboard.press('Alt+KeyR')
  await waitFor(() => server.commands.length === sent + 4, 'Alt+R is one command')
  const cleared = server.commands.at(-1).payload.operations[0].updates[0].pose
  assert.equal(cleared.hips, null, JSON.stringify(cleared))
  await waitFor(() => !body().pose, 'the pose at rest')
  await page.keyboard.press(`${mod}+KeyZ`)
  await waitFor(() => !!body().pose?.hips, 'one Cmd+Z brings it back')
  assert.deepEqual(errors, [])
  await context.close()
})

await check('pose-ik: dragging the selected left hand bends the arm by IK; the shoulder stays, the elbow keeps its bend plane, the hand follows the pointer; reloaded the same (AC-3)', async () => {
  const server = new SceneServer()
  // The forearm bent a little, so the arm has a bend plane (the left hand is the one the mark sits on, framed by Period).
  const bent = [0, Math.sin(-0.3), 0, Math.cos(-0.3)]
  server.scene = { ...posedScene(), render: { mode: 'clay' }, objects: [{ ...posedScene().objects[0], pose: { leftLowerArm: { rotation: bent } } }] }
  server.models.set(markRev, markModel)
  server.history[0] = server.record(['*'], [], null)
  const { context, page, errors } = await open(server)
  const hint = () => page.locator('.cc-scene-hint').textContent()
  const bones = () => page.evaluate(() => window.__sceneGPU.poseBones?.())
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
  const unit = (a) => { const l = Math.hypot(...a); return a.map((x) => x / l) }
  const enter = async () => {
    await page.getByRole('treeitem', { name: /素体/ }).click()
    await page.keyboard.press('Period')
    await sleep(800)
    const { x, y } = await viewportCenter(page)
    await page.mouse.move(x, y)
    await chooseMode(page, 'pose')
    // Drawn, posed and the view come to rest: the hand stays put a while.
    let last = null
    await waitFor(async () => {
      const b = await bones()
      const still = !!(b && last && Math.hypot(b.leftHand.screen[0] - last[0], b.leftHand.screen[1] - last[1]) < 0.1)
      last = b?.leftHand.screen ?? null
      await sleep(200)
      return still
    }, 'the bones are drawn and still')
  }
  await enter()
  const before = await bones()
  const S = before.leftUpperArm.world
  const E0 = before.leftLowerArm.world
  const W0 = before.leftHand.world
  const n = unit(cross(sub(E0, S), sub(W0, E0)))
  // Clicked a little along a bone, not on the joint its parent shares.
  const along = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
  const [hx, hy] = along(before.leftHand.screen, before.leftMiddleProximal.screen, 0.3)
  await page.mouse.click(hx, hy)
  await waitFor(async () => /已选 1 根骨骼/.test(await hint()), 'a click picks the hand')
  assert.equal(await page.locator('.cc-scene-bones li .cc-scene-bones-name').textContent(), '左手')

  // G on a bone that is no hand or foot says so.
  const sent = server.commands.length
  await page.mouse.click(...along(before.leftLowerArm.screen, before.leftHand.screen, 0.5))
  await waitFor(async () => (await page.locator('.cc-scene-bones li .cc-scene-bones-name').textContent()) === '左前臂', 'the forearm picked')
  await page.keyboard.press('KeyG')
  await waitFor(async () => /只能旋转/.test(await hint()), 'G on the forearm: rotate only')
  await page.mouse.click(hx, hy)
  await waitFor(async () => (await page.locator('.cc-scene-bones li .cc-scene-bones-name').textContent()) === '左手', 'the hand picked again')

  // Dragged: one command, the upper arm and forearm only, confirmed on release.
  const to = [hx - 40, hy - 30]
  await page.mouse.move(hx, hy)
  await page.mouse.down()
  await page.mouse.move(to[0], to[1], { steps: 8 })
  await page.mouse.up()
  await waitFor(() => server.commands.length === sent + 1, 'one command')
  const op = server.commands.at(-1).payload.operations[0]
  assert.equal(op.op, 'update_objects')
  assert.deepEqual(Object.keys(op.updates[0].pose).sort(), ['leftLowerArm', 'leftUpperArm'], JSON.stringify(op.updates[0].pose))
  const check = async (when) => {
    const after = await bones()
    const d = (a, b) => Math.hypot(...sub(a, b))
    assert.ok(d(after.leftUpperArm.world, S) < 1e-4, `${when}: the shoulder stays`)
    assert.ok(d(after.leftHand.world, W0) > 0.01, `${when}: the hand moved`)
    const want = [before.leftHand.screen[0] + to[0] - hx, before.leftHand.screen[1] + to[1] - hy]
    assert.ok(Math.hypot(after.leftHand.screen[0] - want[0], after.leftHand.screen[1] - want[1]) < 3, `${when}: the hand moved with the pointer: ${after.leftHand.screen} vs ${want}`)
    // The new bend plane is the old one turned to take the new reach: its normal is the old normal's part across it.
    const E = after.leftLowerArm.world
    const W = after.leftHand.world
    const dir = unit(sub(W, S))
    const kept = unit(sub(n, dir.map((x) => x * dot(n, dir))))
    const m = unit(cross(sub(E, S), sub(W, E)))
    assert.ok(dot(m, kept) > 0.999, `${when}: the elbow keeps its bend plane and side (${dot(m, kept)})`)
  }
  await check('dragged')
  await waitFor(() => !!server.scene.objects[0].pose?.leftUpperArm, 'stored')

  await page.reload()
  await page.locator('.cc-scene-editor canvas').waitFor({ timeout: 20_000 })
  await enter()
  await check('reloaded')
  assert.deepEqual(errors, [])
  await context.close()
})

await check('pose-mirror: the left upper arm turned, copied and pasted mirrored lands on the right, pointing as the left does in a mirror (AC-4)', async () => {
  const server = new SceneServer()
  server.scene = { ...posedScene(), render: { mode: 'clay' }, objects: [posedScene().objects[0]] }
  server.models.set(markRev, markModel)
  server.history[0] = server.record(['*'], [], null)
  const { context, page, errors } = await open(server)
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  const hint = () => page.locator('.cc-scene-hint').textContent()
  const bones = () => page.evaluate(() => window.__sceneGPU.poseBones?.())
  const body = () => server.scene.objects.find((o) => o.id === posedBody)
  await page.getByRole('treeitem', { name: /素体/ }).click()
  await page.keyboard.press('Digit1')
  await page.keyboard.press('Period')
  await sleep(800)
  const { x, y } = await viewportCenter(page)
  await page.mouse.move(x, y)
  await chooseMode(page, 'pose')
  let last = null
  await waitFor(async () => {
    const b = await bones()
    const still = !!(b && last && Math.hypot(b.leftUpperArm.screen[0] - last[0], b.leftUpperArm.screen[1] - last[1]) < 0.1)
    last = b?.leftUpperArm.screen ?? null
    await sleep(200)
    return still
  }, 'the bones are drawn and still')
  const before = await bones()
  const along = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
  await page.mouse.click(...along(before.leftUpperArm.screen, before.leftLowerArm.screen, 0.5))
  await waitFor(async () => (await page.locator('.cc-scene-bones li .cc-scene-bones-name').textContent().catch(() => '')) === '左上臂', 'the left upper arm picked')
  // Paste with nothing copied says so.
  await page.keyboard.press(`${mod}+KeyV`)
  await waitFor(async () => /剪贴板里没有姿态/.test(await hint()), 'nothing to paste')
  const sent = server.commands.length
  await page.keyboard.press('KeyR')
  await page.keyboard.type('40')
  await page.keyboard.press('Enter')
  await waitFor(() => !!body().pose?.leftUpperArm, 'the arm turned')
  await page.keyboard.press(`${mod}+KeyC`)
  await waitFor(async () => /已复制 1 根骨骼/.test(await hint()), 'copied')
  await page.keyboard.press(`${mod}+Shift+KeyV`)
  await waitFor(() => server.commands.length === sent + 2, 'the mirrored paste is one command')
  assert.deepEqual(Object.keys(server.commands.at(-1).payload.operations[0].updates[0].pose), ['rightUpperArm'])
  await waitFor(() => !!body().pose?.rightUpperArm, 'stored')
  await sleep(300)
  const after = await bones()
  const dir = (a, b) => { const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]; const l = Math.hypot(...d); return d.map((v) => v / l) }
  const left = dir(after.leftUpperArm.world, after.leftLowerArm.world)
  const right = dir(after.rightUpperArm.world, after.rightLowerArm.world)
  assert.ok(Math.hypot(left[0] - dir(before.leftUpperArm.world, before.leftLowerArm.world)[0], left[1] - dir(before.leftUpperArm.world, before.leftLowerArm.world)[1]) > 0.1, 'the left arm turned')
  assert.ok(Math.hypot(right[0] + left[0], right[1] - left[1], right[2] - left[2]) < 0.01, `mirrored: ${right} vs ${left}`)
  assert.deepEqual(errors, [])
  await context.close()
})

await check('pose-swap: 替换模型 onto a robot takes the body’s pose off and says so; Cmd+Z brings it back, redo takes it off again; reloaded as the server has it (AC-9)', async () => {
  const server = new SceneServer()
  const bent = [0, Math.sin(-0.3), 0, Math.cos(-0.3)]
  server.scene = { ...posedScene(), render: { mode: 'clay' }, objects: [{ ...posedScene().objects[0], pose: { leftLowerArm: { rotation: bent } } }] }
  server.models.set(markRev, markModel)
  server.models.set(robotRev, robotModel)
  server.listAsset(robotRev, '机器人')
  server.history[0] = server.record(['*'], [], null)
  const { context, page, errors } = await open(server)
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  const hint = () => page.locator('.cc-scene-hint').textContent()
  const body = () => server.scene.objects.find((o) => o.id === posedBody)
  await page.getByRole('treeitem', { name: /素体/ }).click()
  await page.getByRole('button', { name: '替换模型…' }).click()
  const dialog = page.getByRole('dialog', { name: /替换「素体」的模型/ })
  await dialog.getByRole('tab', { name: '我的' }).click()
  const sent = server.commands.length
  await dialog.getByRole('option', { name: '机器人' }).click()
  await waitFor(() => server.commands.length === sent + 1, 'one command')
  const op = server.commands.at(-1).payload.operations[0]
  assert.equal(op.op, 'set_instance_model')
  assert.equal(op.drop_incompatible_pose, true)
  assert.deepEqual(op.model, { content_revision_id: robotRev })
  assert.deepEqual(server.commands.at(-1).receipt.poses_cleared, [{ object_id: posedBody, key: 'leftLowerArm' }])
  await waitFor(async () => /换成机器人后去掉了1 根骨骼的姿态，撤销可以找回/.test(await hint()), 'the notice')
  assert.equal(body().pose, undefined)

  await page.locator('.cc-scene-editor').focus()
  await page.keyboard.press(`${mod}+KeyZ`)
  await waitFor(() => body().model.content_revision_id === markRev && !!body().pose?.leftLowerArm, 'Cmd+Z: the body and its pose back')
  await saved(page)
  await page.keyboard.press(`${mod}+Shift+KeyZ`)
  await waitFor(() => body().model.content_revision_id === robotRev && !body().pose, 'redo: the robot, no pose')

  await page.reload()
  await page.locator('.cc-scene-editor canvas').waitFor({ timeout: 20_000 })
  await page.getByRole('treeitem', { name: /素体|机器人/ }).click()
  // As the server has it: a robot has no humanoid pose to show in pose mode's list.
  await page.getByRole('button', { name: '替换模型…' }).waitFor()
  assert.equal(body().pose, undefined)
  assert.deepEqual(errors, [])
  await context.close()
})

// --- scene-pose-mode AC-8: drag refit budget benchmark & trace correctness (wall, mirror, self-occlusion, 300k cull) ---

const xbotPath = new URL('./fixtures/rig/characters/Xbot.glb', import.meta.url)

/** Converts Xbot.glb into a validated imported model at a target triangle tier: 20k, 50k, 80k, or 300k. */
async function buildXbotVariant(page, tier) {
  const b64 = readFileSync(xbotPath).toString('base64')
  const res = await page.evaluate(async ([glbB64, tier]) => {
    const { parseImport } = await import('/src/creative-scene/import/parse.ts')
    const { convert } = await import('/src/creative-scene/import/convert.ts')
    const { writeGLB, writtenRig } = await import('/src/creative-scene/import/write.ts')
    const bytes = Uint8Array.from(atob(glbB64), (c) => c.charCodeAt(0)).buffer
    const parsed = await parseImport(bytes, { draco: () => { throw new Error('unexpected draco') } })
    const conv = convert(parsed, { centerToFloor: true })
    const meshes = []
    parsed.scene.traverse((o) => { if (o.isSkinnedMesh) meshes.push(o) })
    meshes.sort((a, b) => a.geometry.index.count - b.geometry.index.count)
    const [, large] = meshes
    const cloneTris = (mesh, copies) => {
      const src = mesh.geometry
      const n = src.getAttribute('position').count
      const BufferAttribute = src.index.constructor
      const g = new src.constructor()
      for (const [name, a] of Object.entries(src.attributes)) {
        const arr = new a.array.constructor(a.array.length * copies)
        for (let k = 0; k < copies; k++) arr.set(a.array, k * a.array.length)
        if (name === 'position') for (let k = 1; k < copies; k++) for (let i = 0; i < n; i++) arr[(k * n + i) * 3 + 2] += k * 1e-4
        g.setAttribute(name, new BufferAttribute(arr, a.itemSize, a.normalized))
      }
      const index = new Uint32Array(src.index.count * copies)
      for (let k = 0; k < copies; k++) for (let i = 0; i < src.index.count; i++) index[k * src.index.count + i] = src.index.array[i] + k * n
      g.setIndex(new BufferAttribute(index, 1))
      mesh.geometry = g
    }
    if (tier === '20k') large.removeFromParent()
    else if (tier === '80k') cloneTris(large, 2)
    else if (tier === '300k') cloneTris(large, 10)
    const rig = parsed.rig
    const humanoid = rig.detection.humanoid
    const tracked = Object.values(humanoid).map((i) => rig.objects.get(i))
    const written = await writeGLB(parsed.scene, tracked)
    const outRig = writtenRig({ humanoid }, rig.objects, written.nodes)
    const u8 = new Uint8Array(written.glb)
    let bin = ''
    for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode(...u8.subarray(i, i + 0x8000))
    const vertices = meshes.filter((m) => m.parent).reduce((s, m) => s + m.geometry.getAttribute('position').count, 0)
    return {
      b64: btoa(bin),
      manifest: written.manifest,
      rig: outRig,
      slots: [...conv.slots.keys()],
      triangles: written.manifest.triangles,
      vertices,
    }
  }, [b64, tier])
  return {
    glb: Buffer.from(res.b64, 'base64'),
    manifest: res.manifest,
    rig: res.rig,
    slots: res.slots,
    triangles: res.triangles,
    vertices: res.vertices,
  }
}

/** Measures mean per-channel RGB difference and fraction of pixels differing by > threshold between two encoded images. */
async function compareImages(page, bufA, mimeA, bufB, mimeB, region = [0, 0, 1, 1], threshold = 16) {
  return page.evaluate(async ([a, b, region, threshold]) => {
    const load = (src) => new Promise((resolve, reject) => {
      const i = new Image()
      i.onload = () => resolve(i)
      i.onerror = reject
      i.src = src
    })
    const [ia, ib] = await Promise.all([load(a), load(b)])
    const w = Math.min(ia.width, ib.width, 640)
    const h = Math.round((w * ia.height) / ia.width)
    const draw = (img) => {
      const c = document.createElement('canvas')
      c.width = w
      c.height = h
      c.getContext('2d').drawImage(img, 0, 0, w, h)
      return c.getContext('2d').getImageData(0, 0, w, h).data
    }
    const da = draw(ia)
    const db = draw(ib)
    const x0 = Math.floor(region[0] * w), y0 = Math.floor(region[1] * h)
    const x1 = Math.ceil(region[2] * w), y1 = Math.ceil(region[3] * h)
    let sum = 0, over = 0, count = 0
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = 4 * (y * w + x)
        const d = (Math.abs(da[i] - db[i]) + Math.abs(da[i + 1] - db[i + 1]) + Math.abs(da[i + 2] - db[i + 2])) / 3
        sum += d
        if (d > threshold) over++
        count++
      }
    }
    return { mean: sum / Math.max(1, count), overShare: over / Math.max(1, count), w, h }
  }, [`data:${mimeA};base64,${bufA.toString('base64')}`, `data:${mimeB};base64,${bufB.toString('base64')}`, region, threshold])
}

await check('pose-drag-budget: AC-8 real browser poseDrag timings at 20k, 50k, 80k triangles under real-time GI', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  const out = process.env.SCENE_E2E_EVIDENCE
  const resultsTable = []
  try {
    // Convert all three tiers once on a blank helper page.
    const builderCtx = await gpu.newContext()
    const builderPage = await builderCtx.newPage()
    await builderPage.goto(`${base}/.scene-editor-qa.html`)
    const variants = {}
    for (const tier of ['20k', '50k', '80k']) variants[tier] = await buildXbotVariant(builderPage, tier)
    await builderCtx.close()

    for (const tier of ['20k', '50k', '80k']) {
      const v = variants[tier]
      const rev = `ccrv_xbot_${tier}`
      const charID = gid(`xbot${tier}`)
      const camID = gid(`cam${tier}`)
      const slots = Object.fromEntries(v.slots.map((s) => [s, { preset: 'principled@1', params: { color: '#d45a3c', roughness: 0.55, metalness: 0 } }]))
      const server = new SceneServer()
      server.models.set(rev, { content_id: `ccnt_xbot_${tier}`, glb: v.glb, generator: { language: 'imported', mount: 'floor' }, manifest: v.manifest, name_hint: `角色${tier}`, rig: v.rig })
      server.scene = {
        environment: { sky: { kind: 'procedural', sun_elevation_deg: 35, sun_azimuth_deg: 135, turbidity: 3 }, ambient: { color: '#ffffff', intensity: 0.35 }, fog: null },
        render: { mode: 'lit', exposure_ev: 0, engine: 'realtime_gi', resolution: '2k', exposure_ev100: 15, exposure_mode: 'ambient', exposure_compensation: 0 },
        objects: [
          { id: gid('floor'), kind: 'primitive', name: '地面', parent_id: null, order: 1, transform: { ...identity(), position: [0, -0.01, 0] }, visible: true, locked: false, primitive: { builtin: 'box@1', params: { width: 8, height: 0.02, depth: 8 } }, material_slots: { main: { preset: 'principled@1', params: { color: '#b8b2a8', roughness: 0.7 } } } },
          { id: gid('mirror'), kind: 'primitive', name: '镜墙', parent_id: null, order: 2, transform: { ...identity(), position: [0, 1.2, -1.0] }, visible: true, locked: false, primitive: { builtin: 'box@1', params: { width: 3.6, height: 2.4, depth: 0.02 } }, material_slots: { main: { preset: 'principled@1', params: { color: '#ffffff', metalness: 1, roughness: 0.02 } } } },
          { id: charID, kind: 'model_instance', name: '角色', parent_id: null, order: 3, transform: identity(), visible: true, locked: false, model: { content_revision_id: rev }, material_slots: slots },
          cameraObject(camID, '机位', 4, { focal_mm: 32, exposure_mode: 'manual', exposure_compensation: 0 }, [0.3, 1.15, 3.2]),
        ],
      }
      server.history[0] = server.record(['*'], [], null)
      const { context, page, errors } = await open(server, {
        context: await gpu.newContext({ viewport: { width: 1280, height: 820 } }),
        query: '?gpu=refitTriangles:120000',
      })
      await page.getByRole('treeitem', { name: /机位/ }).click()
      await page.keyboard.press('Digit0')
      await shading(page, '最终渲染')
      await sleep(1500)
      await waitFor(async () => page.evaluate(() => {
        const g = window.__sceneGPU
        const s = g.traceStats
        return g.compiling === 0 && s?.state === 'ready' && s.pending === 0 && g.viewportFrames >= g.viewportSettle
      }), `${tier}: GI converged`, 120_000)

      await page.getByRole('treeitem', { name: /角色/ }).click()
      const { x, y } = await viewportCenter(page)
      await page.mouse.move(x, y)
      await chooseMode(page, 'pose')
      const bones = () => page.evaluate(() => window.__sceneGPU.poseBones?.())
      await waitFor(async () => !!(await bones())?.leftUpperArm, `${tier}: bones ready`)
      const b = await bones()
      const clickAt = [
        (b.leftUpperArm.screen[0] + b.leftLowerArm.screen[0]) / 2,
        (b.leftUpperArm.screen[1] + b.leftLowerArm.screen[1]) / 2,
      ]
      await page.mouse.click(clickAt[0], clickAt[1])
      await waitFor(async () => (await page.locator('.cc-scene-bones li .cc-scene-bones-name').textContent().catch(() => '')) === '左上臂', `${tier}: arm picked`)

      // Start R drag, warm up 2 frames (cloneSegment on frame 1), reset stats, then drag across 32 animation frames.
      await page.mouse.move(x + 80, y)
      await page.keyboard.press('KeyR')
      await page.mouse.move(x + 90, y - 10)
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
      await page.evaluate(() => { window.__sceneGPU.poseDrag = { frames: 0, skinMs: 0, refitMs: 0, uploadMs: 0 } })
      for (let i = 0; i < 32; i++) {
        const angle = (i / 32) * Math.PI * 0.7
        await page.mouse.move(x + 90 * Math.cos(angle), y - 90 * Math.sin(angle))
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)))
      }
      const d = await page.evaluate(() => ({ ...window.__sceneGPU.poseDrag }))
      await page.keyboard.press('Escape')
      assert.ok(d.frames >= 10, `${tier}: expected >=10 refit frames, got ${d.frames}`)
      const row = {
        tier,
        triangles: v.triangles,
        vertices: v.vertices,
        frames: d.frames,
        skinMs: +(d.skinMs / d.frames).toFixed(2),
        refitMs: +(d.refitMs / d.frames).toFixed(2),
        uploadMs: +(d.uploadMs / d.frames).toFixed(2),
        totalMs: +((d.skinMs + d.refitMs + d.uploadMs) / d.frames).toFixed(2),
      }
      resultsTable.push(row)
      console.log(`  poseDrag ${tier} (${v.triangles} tris, ${v.vertices} verts): ${row.frames} frames | skin ${row.skinMs} ms | refit ${row.refitMs} ms | upload ${row.uploadMs} ms | total ${row.totalMs} ms`)
      assert.deepEqual(errors, [], errors.join('\n').slice(0, 1000))
      await context.close()
    }
    if (out) {
      await mkdir(out, { recursive: true })
      await writeFile(`${out}/pose-drag-budget.json`, `${JSON.stringify({ machine: machineInfo(), chromium: gpu.version(), rows: resultsTable }, null, 2)}\n`)
    }
  } finally {
    await gpu.close()
  }
})

await check('pose-drag-trace: AC-8 drag refit in mirror, wall, self-occlusion scenes (viewport vs export) and 300k over-budget culling', async () => {
  const gpu = await chromium.launch({ headless: true, args: metal })
  const out = process.env.SCENE_E2E_EVIDENCE
  if (out) await mkdir(out, { recursive: true })
  try {
    const builderCtx = await gpu.newContext()
    const builderPage = await builderCtx.newPage()
    await builderPage.goto(`${base}/.scene-editor-qa.html`)
    const char50k = await buildXbotVariant(builderPage, '50k')
    const char300k = await buildXbotVariant(builderPage, '300k')
    await builderCtx.close()

    const roiCompare = async (page, restBuf, dragBuf, settledBuf, box) =>
      page.evaluate(async ([rUrl, dUrl, sUrl, [bx0, by0, bx1, by1]]) => {
        const load = (src) => new Promise((resolve, reject) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = reject; i.src = src })
        const [ri, di, si] = await Promise.all([load(rUrl), load(dUrl), load(sUrl)])
        const w = ri.width, h = ri.height
        const pixels = (img) => {
          const c = document.createElement('canvas')
          c.width = w; c.height = h
          const ctx = c.getContext('2d')
          ctx.drawImage(img, 0, 0, w, h)
          return ctx.getImageData(0, 0, w, h).data
        }
        const [r, d, s] = [pixels(ri), pixels(di), pixels(si)]
        const x0 = Math.floor(bx0 * w), y0 = Math.floor(by0 * h), x1 = Math.floor(bx1 * w), y1 = Math.floor(by1 * h)
        let redR = 0, redD = 0, redS = 0, diffRD = 0, diffDS = 0, rgR = 0, rgD = 0, rgS = 0, n = 0
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            const i = (y * w + x) * 4
            const rr = r[i], rg = r[i + 1], rb = r[i + 2]
            const dr = d[i], dg = d[i + 1], db = d[i + 2]
            const sr = s[i], sg = s[i + 1], sb = s[i + 2]
            if (rr > 100 && rr > rg * 1.4 && rr > rb * 1.4) redR++
            if (dr > 100 && dr > dg * 1.4 && dr > db * 1.4) redD++
            if (sr > 100 && sr > sg * 1.4 && sr > sb * 1.4) redS++
            diffRD += (Math.abs(rr - dr) + Math.abs(rg - dg) + Math.abs(rb - db)) / 3
            diffDS += (Math.abs(sr - dr) + Math.abs(sg - dg) + Math.abs(sb - db)) / 3
            rgR += rr - rg; rgD += dr - dg; rgS += sr - sg
            n++
          }
        }
        return { redR, redD, redS, diffRD: diffRD / n, diffDS: diffDS / n, rgR: rgR / n, rgD: rgD / n, rgS: rgS / n }
      }, [
        `data:image/png;base64,${restBuf.toString('base64')}`,
        `data:image/png;base64,${dragBuf.toString('base64')}`,
        `data:image/png;base64,${settledBuf.toString('base64')}`,
        box,
      ])

    const runScene = async ({ name, variant, color, objects, camPos, camRot, boneName, dragDelta, expectCull, runExport, checkDrag }) => {
      const rev = `ccrv_ac8_${name}`
      const charID = gid(`char_${name}`)
      const camID = gid(`cam_${name}`)
      const slots = Object.fromEntries(variant.slots.map((s) => [s, { preset: 'principled@1', params: { color, roughness: 0.6, metalness: 0 } }]))
      const server = new SceneServer()
      server.models.set(rev, { content_id: `ccnt_ac8_${name}`, glb: variant.glb, generator: { language: 'imported', mount: 'floor' }, manifest: variant.manifest, name_hint: '角色', rig: variant.rig })
      server.scene = {
        environment: { sky: { kind: 'procedural', sun_elevation_deg: 32, sun_azimuth_deg: 125, turbidity: 3 }, ambient: { color: '#ffffff', intensity: 0.25 }, fog: null },
        render: { mode: 'lit', exposure_ev: 0, engine: 'realtime_gi', resolution: '2k', exposure_ev100: 15, exposure_mode: 'ambient', exposure_compensation: 0 },
        objects: [
          { id: gid('floor'), kind: 'primitive', name: '地面', parent_id: null, order: 1, transform: { ...identity(), position: [0, -0.01, 0] }, visible: true, locked: false, primitive: { builtin: 'box@1', params: { width: 10, height: 0.02, depth: 10 } }, material_slots: { main: { preset: 'principled@1', params: { color: '#c8c3ba', roughness: 0.75 } } } },
          ...objects,
          { id: charID, kind: 'model_instance', name: '角色', parent_id: null, order: 10, transform: identity(), visible: true, locked: false, model: { content_revision_id: rev }, material_slots: slots },
          { ...cameraObject(camID, '机位', 11, { focal_mm: 32, exposure_mode: 'manual', exposure_compensation: 0 }, camPos), ...(camRot ? { transform: { position: camPos, rotation: camRot, scale: [1, 1, 1] } } : {}) },
        ],
      }
      server.history[0] = server.record(['*'], [], null)
      const { context, page, errors } = await open(server, {
        context: await gpu.newContext({ viewport: { width: 1280, height: 820 } }),
        query: '?host=1',
      })
      await page.getByRole('treeitem', { name: /机位/ }).click()
      await page.keyboard.press('Digit0')
      const frame = page.locator('.cc-scene-camframe')
      await frame.waitFor()
      const fb = await frame.boundingBox()
      const clip = { x: Math.round(fb.x), y: Math.round(fb.y), width: Math.round(fb.width), height: Math.round(fb.height) }
      await shading(page, '最终渲染')
      await sleep(1500)
      const converged = (v) => page.evaluate((v) => {
        const g = window.__sceneGPU
        const s = g.traceStats
        return g.compiling === 0 && s?.state === 'ready' && s.pending === 0 && s.geometryVersion > v && g.viewportFrames >= g.viewportSettle
      }, v)
      await waitFor(async () => (await converged(-1)) || (await page.evaluate(() => window.__sceneGPU.invalidateViewport?.()), false), `${name}: initial GI converged`, 120_000)
      await page.keyboard.press('Escape')
      await sleep(200)
      const restPng = await settledShot(page, clip)
      if (out) await writeFile(`${out}/pose-drag-${name}-rest.png`, restPng)

      // Enter pose mode, select bone, start R drag, hold mid-drag!
      await page.getByRole('treeitem', { name: /角色/ }).click()
      const { x, y } = await viewportCenter(page)
      await page.mouse.move(x, y)
      await chooseMode(page, 'pose')
      const bones = () => page.evaluate(() => window.__sceneGPU.poseBones?.())
      await waitFor(async () => !!(await bones())?.[boneName], `${name}: bone ${boneName} visible`)
      const b = await bones()
      const childMap = { leftUpperArm: 'leftLowerArm', rightUpperArm: 'rightLowerArm', leftLowerArm: 'leftHand' }
      const child = childMap[boneName]
      const pick = [(b[boneName].screen[0] + b[child].screen[0]) / 2, (b[boneName].screen[1] + b[child].screen[1]) / 2]
      await page.mouse.click(pick[0], pick[1])
      await waitFor(async () => /已选 1 根骨骼/.test(await page.locator('.cc-scene-hint').textContent()), `${name}: bone selected`)

      const builtBefore = await page.evaluate(() => window.__sceneGPU.traceStats?.built ?? 0)
      const gvBeforeDrag = await page.evaluate(() => window.__sceneGPU.traceStats?.geometryVersion ?? 0)
      await page.evaluate(() => { window.__sceneGPU.poseDrag = { frames: 0, skinMs: 0, refitMs: 0, uploadMs: 0 } })
      await page.mouse.move(x + 90, y)
      await page.keyboard.press('KeyR')
      for (let i = 1; i <= 12; i++) {
        await page.mouse.move(x + 90 + (dragDelta[0] * i) / 12, y + (dragDelta[1] * i) / 12)
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)))
      }
      // Hold mid-drag for several GI frames so mirror & probes reflect the dragged state!
      for (let i = 0; i < 12; i++) {
        await page.evaluate(() => { window.__sceneGPU.invalidateViewport?.() })
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)))
      }
      const dragStats = await page.evaluate(() => ({
        poseDrag: { ...window.__sceneGPU.poseDrag },
        trace: window.__sceneGPU.traceStats,
      }))
      const dragPng = await page.screenshot({ clip })
      if (out) await writeFile(`${out}/pose-drag-${name}-dragging.png`, dragPng)
      if (expectCull) {
        assert.equal(dragStats.poseDrag.frames, 0, `${name}: over-budget character must NOT refit during drag`)
      } else {
        assert.ok(dragStats.poseDrag.frames >= 4, `${name}: expected refit frames during drag, got ${dragStats.poseDrag.frames}`)
      }
      assert.equal(dragStats.trace.built, builtBefore, `${name}: no worker rebuild while dragging`)
      assert.ok(dragStats.trace.geometryVersion > gvBeforeDrag, `${name}: geometryVersion advanced during drag`)

      // Confirm drag, exit pose mode, deselect, wait for worker rebuild + GI settle!
      const gvBeforeConfirm = dragStats.trace.geometryVersion
      await page.keyboard.press('Enter')
      await chooseMode(page, 'object')
      await page.keyboard.press('Escape')
      await waitFor(async () => (await converged(gvBeforeConfirm - 1)) || (await page.evaluate(() => window.__sceneGPU.invalidateViewport?.()), false), `${name}: post-release GI settled`, 120_000)
      const settledPng = await settledShot(page, clip)
      if (out) await writeFile(`${out}/pose-drag-${name}-settled.png`, settledPng)

      // Compare rest vs settled, AND verify mid-drag pixels directly in scene-specific ROIs (AC-8: no old-pose ghosting).
      const restVsSettled = await compareImages(page, restPng, 'image/png', settledPng, 'image/png')
      assert.ok(restVsSettled.mean > 0.3, `${name}: pose change must visibly change image (mean ${restVsSettled.mean.toFixed(2)})`)
      if (checkDrag) await checkDrag(page, restPng, dragPng, settledPng)

      let exportDiff = null
      if (runExport) {
        await waitFor(() => server.claims.length > 0, `${name}: host claims`, 15_000)
        const id = `csj_ac8_${name}`
        server.claimable = [{ id, document_id: DOC, kind: 'render_view', request: { camera_object_id: camID, mode: 'lit' }, attempt: 0, claim_token: `tok_${name}`, lease_until: '2100-01-01T00:00:00Z', deadline: '2100-01-01T00:00:00Z' }]
        await page.evaluate(() => window.__invalidate())
        await waitFor(() => server.completes.some((c) => c.id === id), `${name}: lit export done`, 180_000)
        const done = server.completes.find((c) => c.id === id).payload
        assert.equal(done.outcome, 'succeeded', JSON.stringify(done.error))
        const exportJpg = server.uploadBytes.get(done.render.image_upload_id)
        if (out) await writeFile(`${out}/pose-drag-${name}-export.jpg`, exportJpg)
        exportDiff = await compareImages(page, settledPng, 'image/png', exportJpg, 'image/jpeg')
        assert.ok(exportDiff.mean < 14, `${name}: settled viewport should match lit export (mean diff ${exportDiff.mean.toFixed(2)})`)
      }
      console.log(`  AC-8 ${name}: tris=${variant.triangles} dragFrames=${dragStats.poseDrag.frames} restVsSettled=${restVsSettled.mean.toFixed(2)}${exportDiff ? ` settledVsExport=${exportDiff.mean.toFixed(2)}` : ''}`)
      assert.deepEqual(errors, [], errors.join('\n').slice(0, 1000))
      await context.close()
    }

    // 1. Mirror reflection: character standing before a floor-to-ceiling mirror wall, raising left arm high.
    await runScene({
      name: 'mirror',
      variant: char50k,
      color: '#d94832',
      objects: [
        { id: gid('mirrorwall'), kind: 'primitive', name: '镜墙', parent_id: null, order: 2, transform: { ...identity(), position: [0, 0, -0.75] }, visible: true, locked: false, primitive: { builtin: 'box@1', params: { width: 3.4, height: 2.6, depth: 0.04 } }, material_slots: { main: { preset: 'principled@1', params: { color: '#ffffff', metalness: 1, roughness: 0.02 } } } },
      ],
      camPos: [0.55, 1.15, 2.8],
      boneName: 'leftUpperArm',
      dragDelta: [-90, -140],
      expectCull: false,
      runExport: true,
      checkDrag: async (page, restPng, dragPng, settledPng) => {
        // Reflected raised arm region (pure mirror, clear of foreground character & bone overlay): must appear mid-drag!
        const raised = await roiCompare(page, restPng, dragPng, settledPng, [0.43, 0.21, 0.52, 0.36])
        assert.ok(raised.redD > raised.redR * 1.8 && raised.redD > 800, `mirror mid-drag reflected raised arm missing: ${JSON.stringify(raised)}`)
        assert.ok(raised.diffDS < 9 && raised.diffDS < raised.diffRD * 0.4, `mirror mid-drag reflected raised arm lags settled: ${JSON.stringify(raised)}`)
        // Old horizontal T-pose arm ghost region: zero red ghost mid-drag!
        const ghost = await roiCompare(page, restPng, dragPng, settledPng, [0.47, 0.36, 0.60, 0.44])
        assert.ok(ghost.redR > 800 && ghost.redD < 50 && ghost.diffDS < 4, `mirror mid-drag left old T-pose ghost: ${JSON.stringify(ghost)}`)
      },
    })

    // 2. Wall bounce: bright vermilion character close in front of a floor-to-ceiling matte white wall.
    await runScene({
      name: 'wall',
      variant: char50k,
      color: '#e02818',
      objects: [
        { id: gid('whitewall'), kind: 'primitive', name: '白墙', parent_id: null, order: 2, transform: { ...identity(), position: [0, 0, -0.38] }, visible: true, locked: false, primitive: { builtin: 'box@1', params: { width: 4.5, height: 2.6, depth: 0.06 } }, material_slots: { main: { preset: 'principled@1', params: { color: '#f5f5f5', roughness: 0.9 } } } },
      ],
      camPos: [0.45, 1.15, 2.6],
      boneName: 'leftUpperArm',
      dragDelta: [-90, -140],
      expectCull: false,
      runExport: true,
      checkDrag: async (page, restPng, dragPng, settledPng) => {
        // Pure white wall beside raised arm (zero character pixels): indirect red bounce must already shift mid-drag!
        const bounce = await roiCompare(page, restPng, dragPng, settledPng, [0.49, 0.14, 0.62, 0.32])
        assert.ok(bounce.redD === 0 && bounce.diffRD > 0.35 && bounce.diffDS < bounce.diffRD * 0.55, `wall mid-drag indirect bounce did not update: ${JSON.stringify(bounce)}`)
        assert.ok(bounce.rgD > bounce.rgR + 0.25, `wall mid-drag warm bounce shift missing: ${JSON.stringify(bounce)}`)
        // Old T-pose arm wall region: cleared mid-drag with no old shadow/red ghost.
        const oldWall = await roiCompare(page, restPng, dragPng, settledPng, [0.50, 0.36, 0.68, 0.46])
        assert.ok(oldWall.redR > 300 && oldWall.redD < 30 && oldWall.diffDS < 2, `wall mid-drag left old-arm ghost: ${JSON.stringify(oldWall)}`)
      },
    })

    // 3. Self-occlusion: close-up of upper body & face, arm raised close to head/face.
    await runScene({
      name: 'selfocc',
      variant: char50k,
      color: '#e0c4b0',
      objects: [],
      camPos: [0.15, 1.38, 1.65],
      boneName: 'leftUpperArm',
      dragDelta: [-110, -130],
      expectCull: false,
      runExport: true,
      checkDrag: async (page, restPng, dragPng, settledPng) => {
        const oldArm = await roiCompare(page, restPng, dragPng, settledPng, [0.52, 0.33, 0.82, 0.48])
        assert.ok(oldArm.diffRD > 10 && oldArm.diffDS < 3, `selfocc mid-drag old-arm zone did not update: ${JSON.stringify(oldArm)}`)
        const headZone = await roiCompare(page, restPng, dragPng, settledPng, [0.30, 0.05, 0.52, 0.32])
        assert.ok(headZone.diffRD > 1.2 && headZone.diffDS < headZone.diffRD * 0.7, `selfocc mid-drag head occlusion did not update: ${JSON.stringify(headZone)}`)
      },
    })

    // 4. Over-budget culling (~300k triangles): culled from mirror during drag, returns after release.
    await runScene({
      name: 'cull-300k',
      variant: char300k,
      color: '#d94832',
      objects: [
        { id: gid('mirrorwall300'), kind: 'primitive', name: '镜墙', parent_id: null, order: 2, transform: { ...identity(), position: [0, 0, -0.75] }, visible: true, locked: false, primitive: { builtin: 'box@1', params: { width: 3.4, height: 2.6, depth: 0.04 } }, material_slots: { main: { preset: 'principled@1', params: { color: '#ffffff', metalness: 1, roughness: 0.02 } } } },
      ],
      camPos: [0.55, 1.15, 2.8],
      boneName: 'leftUpperArm',
      dragDelta: [-90, -140],
      expectCull: true,
      runExport: false,
      checkDrag: async (page, restPng, dragPng, settledPng) => {
        // Pure mirror torso/legs region: present at rest, culled (>85% gone) mid-drag, restored after release!
        const torso = await roiCompare(page, restPng, dragPng, settledPng, [0.39, 0.52, 0.44, 0.82])
        assert.ok(torso.redR > 1500 && torso.redD < torso.redR * 0.15 && torso.redS > 1500, `cull-300k mirror torso must cull mid-drag and return: ${JSON.stringify(torso)}`)
        // Old horizontal T-pose arm ghost region: zero red ghost mid-drag!
        const ghost = await roiCompare(page, restPng, dragPng, settledPng, [0.47, 0.36, 0.60, 0.44])
        assert.ok(ghost.redR > 800 && ghost.redD < 50, `cull-300k left old T-pose ghost mid-drag: ${JSON.stringify(ghost)}`)
      },
    })
  } finally {
    await gpu.close()
  }
})

await check('pose-shots: AC-6 bone keyframes per shot, new/duplicate shot, unkeyed discard, IK+I chain, per-shot export', async () => {
  const server = new SceneServer()
  const cam = gid('pscam')
  const m1 = markerOf(1, 0, cam, '分镜 1')
  const m2 = markerOf(2, 10, cam, '分镜 2')
  const m3 = markerOf(3, 20, cam, '分镜 3')
  server.scene = {
    ...posedScene(),
    render: { mode: 'clay' },
    timeline: { markers: [m1, m2, m3] },
    objects: [
      { ...posedScene().objects[0], pose: { leftLowerArm: { rotation: [0, -0.247404, 0, 0.968912] } } },
      cameraObject(cam, '机位', 2, { focal_mm: 24, exposure_mode: 'manual', exposure_compensation: 0 }, [0.45, 1.45, 3.0]),
    ],
  }
  server.models.set(markRev, markModel)
  server.history[0] = server.record(['*'], [], null)
  const { context, page, errors } = await open(server, { query: '?export=1' })
  const hint = () => page.locator('.cc-scene-hint').textContent()
  const bones = () => page.evaluate(() => window.__sceneGPU.poseBones?.())
  const along = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
  const evalPose = (frame) => evaluateAt(server.scene, frame).objects.find((o) => o.id === posedBody)?.pose

  await goTo(page, '分镜 2')
  await page.getByRole('treeitem', { name: /素体/ }).click()
  await page.keyboard.press('Digit1')
  await page.keyboard.press('Period')
  await sleep(600)
  const { x, y } = await viewportCenter(page)
  await page.mouse.move(x, y)
  await chooseMode(page, 'pose')
  let last = null
  await waitFor(async () => {
    const b = await bones()
    const still = !!(b && last && Math.hypot(b.leftUpperArm.screen[0] - last[0], b.leftUpperArm.screen[1] - last[1]) < 0.2)
    last = b?.leftUpperArm.screen ?? null
    await sleep(150)
    return still
  }, 'bones ready')

  // Rotate leftUpperArm in shot 2, then press I (S1 fills shots 1 and 3 with pre-edit rest).
  const b0 = await bones()
  await page.mouse.click(...along(b0.leftUpperArm.screen, b0.leftLowerArm.screen, 0.5))
  await waitFor(async () => (await page.locator('.cc-scene-bones li .cc-scene-bones-name').textContent().catch(() => '')) === '左上臂', 'leftUpperArm picked')
  await command(page, server, async () => {
    await page.keyboard.press('KeyR')
    await page.keyboard.type('45')
    await page.keyboard.press('Enter')
  }, 'rotate arm in shot 2')
  await command(page, server, () => page.keyboard.press('KeyI'), 'key leftUpperArm')
  assert.equal(evalPose(0)?.leftUpperArm, undefined, 'shot 1 keeps rest leftUpperArm')
  assert.ok(evalPose(10)?.leftUpperArm?.rotation, 'shot 2 has raised leftUpperArm')
  assert.equal(evalPose(20)?.leftUpperArm, undefined, 'shot 3 keeps rest leftUpperArm')

  // New shot takes default state (rest); duplicate shot 2 keeps raised arm.
  await command(page, server, () => page.getByRole('button', { name: '新建分镜' }).click(), 'new shot 4')
  assert.equal(evalPose(30)?.leftUpperArm, undefined, 'new shot 4 takes default rest arm')
  await goTo(page, '分镜 2')
  await command(page, server, () => page.getByRole('button', { name: '复制分镜' }).click(), 'duplicate shot 2')
  assert.deepEqual(evalPose(40)?.leftUpperArm, evalPose(10)?.leftUpperArm, 'duplicated shot 5 keeps shot 2 pose')

  // Unkeyed edit on keyed bone in shot 2 is not saved and discarded on shot switch.
  await goTo(page, '分镜 2')
  await sleep(300)
  const sentBefore = server.commands.length
  const armShot2Before = structuredClone(evalPose(10).leftUpperArm)
  await page.locator('.cc-scene-editor').focus()
  await page.keyboard.press('KeyR')
  await page.keyboard.type('20')
  await page.keyboard.press('Enter')
  await sleep(200)
  assert.equal(server.commands.length, sentBefore, 'unkeyed edit on keyed bone does not save')
  await goTo(page, '分镜 1')
  await goTo(page, '分镜 2')
  assert.deepEqual(evalPose(10).leftUpperArm, armShot2Before, 'unkeyed edit discarded after shot switch')

  // IK drag leftHand in shot 2 + I keys both leftUpperArm (existing channel) and leftLowerArm (new channel via S1), leaving shots 1 & 3 unchanged.
  await page.locator('.cc-scene-editor').focus()
  await page.keyboard.press('Period')
  let lastHand = null
  await waitFor(async () => {
    const b = await bones()
    const still = !!(b && lastHand && Math.hypot(b.leftHand.screen[0] - lastHand[0], b.leftHand.screen[1] - lastHand[1]) < 0.2)
    lastHand = b?.leftHand.screen ?? null
    await sleep(150)
    return still
  }, 'hand framed')
  const b1 = await bones()
  const [hx, hy] = along(b1.leftHand.screen, b1.leftMiddleProximal.screen, 0.3)
  await page.mouse.click(hx, hy)
  await waitFor(async () => (await page.locator('.cc-scene-bones li .cc-scene-bones-name').textContent().catch(() => '')) === '左手', 'leftHand picked')
  const lowerBefore1 = structuredClone(evalPose(0).leftLowerArm)
  const lowerBefore3 = structuredClone(evalPose(20).leftLowerArm)
  await page.mouse.move(hx, hy)
  await page.mouse.down()
  await page.mouse.move(hx - 35, hy - 25, { steps: 6 })
  await page.mouse.up()
  await sleep(200)
  await command(page, server, () => page.keyboard.press('KeyI'), 'key IK chain with I')
  const anim = server.scene.objects.find((o) => o.id === posedBody).animation
  assert.ok(anim['pose.leftUpperArm.rotation'], 'leftUpperArm channel present')
  assert.ok(anim['pose.leftLowerArm.rotation'], 'leftLowerArm channel added by IK+I')
  assert.deepEqual(evalPose(0).leftLowerArm, lowerBefore1, 'shot 1 forearm unchanged after IK+I')
  assert.deepEqual(evalPose(20).leftLowerArm, lowerBefore3, 'shot 3 forearm unchanged after IK+I')

  // Audit #1: with autoKey OFF and BOTH leftUpperArm & leftLowerArm already keyed, dragging leftHand and pressing I
  // must save both upper & lower arm rotations (not only leftHand) so switching shots and returning preserves the pose.
  const upperBefore2nd = structuredClone(evalPose(10).leftUpperArm.rotation)
  const lowerBefore2nd = structuredClone(evalPose(10).leftLowerArm.rotation)
  const b2 = await bones()
  const [hx2, hy2] = along(b2.leftHand.screen, b2.leftMiddleProximal.screen, 0.3)
  await page.mouse.move(hx2, hy2)
  await page.mouse.down()
  await page.mouse.move(hx2 - 30, hy2 - 35, { steps: 6 })
  await page.mouse.up()
  await sleep(200)
  await command(page, server, () => page.keyboard.press('KeyI'), 'key IK chain when both arm bones already have channels')
  const upperAfter2nd = structuredClone(evalPose(10).leftUpperArm.rotation)
  const lowerAfter2nd = structuredClone(evalPose(10).leftLowerArm.rotation)
  assert.notDeepEqual(upperAfter2nd, upperBefore2nd, 'leftUpperArm key updated by IK+I when already keyed')
  assert.notDeepEqual(lowerAfter2nd, lowerBefore2nd, 'leftLowerArm key updated by IK+I when already keyed')
  await goTo(page, '分镜 1')
  await goTo(page, '分镜 2')
  assert.deepEqual(evalPose(10).leftUpperArm.rotation, upperAfter2nd, 'leftUpperArm preserved after shot round-trip')
  assert.deepEqual(evalPose(10).leftLowerArm.rotation, lowerAfter2nd, 'leftLowerArm preserved after shot round-trip')

  // Per-shot export: shot 2 picture differs from shot 1 and shot 3.
  await page.locator('.cc-scene-editor').focus()
  await chooseMode(page, 'object')
  await page.keyboard.press('Escape')
  const dialog = page.getByRole('dialog', { name: '导出分镜' })
  const expBefore = server.exports.length
  await page.getByRole('button', { name: '导出' }).first().click()
  await dialog.waitFor()
  await dialog.getByLabel('线稿').uncheck()
  await dialog.getByRole('button', { name: '导出' }).click()
  await waitFor(() => server.exports.length === expBefore + 1, 'pose shots exported', 180_000)
  const imgs = server.exports.at(-1).payload.shots.map((s) => server.uploadBytes.get(s.images[0].upload_id))
  assert.equal(imgs.length, 5)
  const d12 = await pixelDiff(page, imgs[0], imgs[1])
  const d13 = await pixelDiff(page, imgs[0], imgs[2])
  assert.ok(d12 > 0.0002, `shot 2 differs from shot 1 (${d12})`)
  assert.ok(d13 < 0.0002, `shot 1 and shot 3 match (${d13})`)
  await dialog.getByRole('button', { name: '留在编辑器' }).click()
  await waitFor(async () => /已导出/.test(await hint()), 'export notice')

  // Audit #3: staying in the editor after export must keep the viewport skeleton registered so pose mode works again.
  await page.getByRole('treeitem', { name: /素体/ }).click()
  await page.locator('.cc-scene-editor').focus()
  await page.mouse.move(x, y)
  await chooseMode(page, 'pose')
  await waitFor(async () => Object.keys((await bones()) ?? {}).length > 10, 'bones still available after export')

  // Audit #8: right-clicking a keyed bone rotation in PosePanel offers 「清除动画」 and clears the channel cleanly.
  await page.locator('.cc-scene-editor').focus()
  await page.keyboard.press('KeyA')
  const rotField = page.locator('.cc-scene-bones [data-path="pose.leftUpperArm.rotation"]')
  await rotField.waitFor()
  await rotField.scrollIntoViewIfNeeded()
  await rotField.click({ button: 'right' })
  const clearItem = page.getByRole('menuitem', { name: '清除动画' })
  await clearItem.waitFor()
  assert.equal(await clearItem.isDisabled(), false, '清除动画 enabled for keyed bone')
  await command(page, server, () => clearItem.click(), 'clear bone animation from PosePanel context menu')
  assert.equal(server.scene.objects.find((o) => o.id === posedBody).animation?.['pose.leftUpperArm.rotation'], undefined, 'bone channel cleared')
  assert.deepEqual(server.scene.objects.find((o) => o.id === posedBody).pose?.leftUpperArm?.rotation, upperAfter2nd, 'base pose keeps shot 2 rotation after clear')

  assert.deepEqual(errors, [])
  await context.close()
})

await check('pose-base: AC-7 base pose without shots silent-saves, syncs to second tab, survives reload, and Cmd+Z undoes only own edit', async () => {
  const server = new SceneServer()
  const box = gid('pbbox')
  server.scene = {
    ...posedScene(),
    render: { mode: 'clay' },
    objects: [
      posedScene().objects[0],
      { id: box, kind: 'primitive', name: '布景箱', parent_id: null, order: 2, transform: { ...identity(), position: [1.5, 0, 0] }, visible: true, locked: false, primitive: { builtin: 'box@1', params: {} }, material_slots: {} },
    ],
  }
  server.models.set(markRev, markModel)
  server.history[0] = server.record(['*'], [], null)
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  const tabA = await open(server)
  const tabB = await open(server)
  const body = () => server.scene.objects.find((o) => o.id === posedBody)

  const enterPose = async (p) => {
    await p.getByRole('treeitem', { name: /素体/ }).click()
    await p.keyboard.press('Digit1')
    await p.keyboard.press('Period')
    await sleep(600)
    const { x, y } = await viewportCenter(p)
    await p.mouse.move(x, y)
    await chooseMode(p, 'pose')
    await waitFor(async () => !!(await p.evaluate(() => window.__sceneGPU.poseBones?.()))?.leftUpperArm, 'bones ready')
  }
  await enterPose(tabA.page)
  await enterPose(tabB.page)
  const beforeB = await tabB.page.evaluate(() => window.__sceneGPU.poseBones?.().leftHand.world)

  // Pose leftUpperArm in tab A: silent save + sync to tab B.
  const bA = await tabA.page.evaluate(() => window.__sceneGPU.poseBones?.())
  await tabA.page.mouse.click((bA.leftUpperArm.screen[0] + bA.leftLowerArm.screen[0]) / 2, (bA.leftUpperArm.screen[1] + bA.leftLowerArm.screen[1]) / 2)
  await waitFor(async () => (await tabA.page.locator('.cc-scene-bones li .cc-scene-bones-name').textContent().catch(() => '')) === '左上臂', 'tab A picked arm')
  await command(tabA.page, server, async () => {
    await tabA.page.keyboard.press('KeyR')
    await tabA.page.keyboard.type('50')
    await tabA.page.keyboard.press('Enter')
  }, 'tab A poses arm')
  await saved(tabA.page)
  assert.ok(body().pose?.leftUpperArm?.rotation, 'saved to server')

  await tabB.page.evaluate(() => window.__invalidate())
  await waitFor(async () => {
    const afterB = await tabB.page.evaluate(() => window.__sceneGPU.poseBones?.()?.leftHand?.world)
    return !!(afterB && Math.hypot(afterB[0] - beforeB[0], afterB[1] - beforeB[1], afterB[2] - beforeB[2]) > 0.05)
  }, 'tab B syncs the new pose')

  // Tab B makes an independent edit on the box; Tab A Cmd+Z undoes ONLY Tab A's pose edit.
  await chooseMode(tabB.page, 'object')
  await tabB.page.getByRole('treeitem', { name: /布景箱/ }).click()
  await command(tabB.page, server, async () => {
    await tabB.page.locator('.cc-scene-editor').focus()
    await tabB.page.keyboard.press('KeyG')
    await tabB.page.keyboard.press('KeyX')
    await tabB.page.keyboard.type('1')
    await tabB.page.keyboard.press('Enter')
  }, 'tab B moves box')
  await saved(tabB.page)
  const boxX = server.scene.objects.find((o) => o.id === box).transform.position[0]
  assert.ok(Math.abs(boxX - 2.5) < 0.01, `box moved to ${boxX}`)

  await tabA.page.evaluate(() => window.__invalidate())
  await sleep(200)
  await tabA.page.locator('.cc-scene-editor').focus()
  await command(tabA.page, server, () => tabA.page.keyboard.press(`${mod}+KeyZ`), 'tab A undo own pose')
  assert.equal(body().pose, undefined, 'tab A pose undone')
  assert.ok(Math.abs(server.scene.objects.find((o) => o.id === box).transform.position[0] - 2.5) < 0.01, 'tab B box move kept')

  // Redo, reload tab A, verify pose persists.
  await command(tabA.page, server, () => tabA.page.keyboard.press(`${mod}+Shift+KeyZ`), 'tab A redo pose')
  await saved(tabA.page)
  await tabA.page.reload()
  await tabA.page.locator('.cc-scene-editor canvas').waitFor({ timeout: 20_000 })
  await enterPose(tabA.page)
  const reloadedHand = await tabA.page.evaluate(() => window.__sceneGPU.poseBones?.().leftHand.world)
  assert.ok(Math.hypot(reloadedHand[0] - beforeB[0], reloadedHand[1] - beforeB[1], reloadedHand[2] - beforeB[2]) > 0.05, 'pose persists after reload')

  assert.deepEqual(tabA.errors, [])
  assert.deepEqual(tabB.errors, [])
  await tabA.context.close()
  await tabB.context.close()
})

await check('pose-node: AC-11 non-humanoid robot skeleton rotates into node:<idx> key; G and mirror paste report unsupported', async () => {
  const server = new SceneServer()
  const botID = gid('nodebot')
  server.scene = {
    ...posedScene(),
    render: { mode: 'clay' },
    objects: [
      { id: botID, kind: 'model_instance', name: '机器人', parent_id: null, order: 1, transform: identity(), visible: true, locked: false, model: { content_revision_id: robotRev }, material_slots: {} },
    ],
  }
  server.models.set(robotRev, robotModel)
  server.history[0] = server.record(['*'], [], null)
  const { context, page, errors } = await open(server)
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  const hint = () => page.locator('.cc-scene-hint').textContent()
  const bot = () => server.scene.objects.find((o) => o.id === botID)

  await page.getByRole('treeitem', { name: /机器人/ }).click()
  await page.keyboard.press('Period')
  await sleep(600)
  const { x, y } = await viewportCenter(page)
  await page.mouse.move(x, y)
  await chooseMode(page, 'pose')
  await waitFor(async () => /^姿态模式：机器人/.test((await page.locator('.cc-scene-mode').textContent()) ?? ''), 'robot pose mode')
  const bones = await page.evaluate(() => window.__sceneGPU.poseBones?.())
  const keys = Object.keys(bones ?? {})
  assert.ok(keys.length > 0 && keys.every((k) => /^node:\d+$/.test(k)), `non-humanoid keys: ${keys.slice(0, 5)}`)

  // Select all, then rotate 30°: stored under node:<idx> keys.
  await page.keyboard.press('KeyA')
  await waitFor(async () => /已选 \d+ 根骨骼/.test(await hint()), 'all robot bones selected')
  await command(page, server, async () => {
    await page.keyboard.press('KeyR')
    await page.keyboard.type('30')
    await page.keyboard.press('Enter')
  }, 'rotate robot bone')
  const storedKeys = Object.keys(bot().pose ?? {})
  assert.ok(storedKeys.length > 0 && storedKeys.every((k) => /^node:\d+$/.test(k)), `stored node keys: ${JSON.stringify(storedKeys)}`)

  // G reports rotate-only; Ctrl+Shift+V reports humanoid-only.
  await page.keyboard.press('KeyG')
  await waitFor(async () => /只能旋转/.test(await hint()), 'G unsupported on non-humanoid')
  await page.keyboard.press(`${mod}+KeyC`)
  await waitFor(async () => /已复制/.test(await hint()), 'copied node pose')
  await page.keyboard.press(`${mod}+Shift+KeyV`)
  await waitFor(async () => /镜像粘贴只用于人形角色/.test(await hint()), 'mirror paste unsupported on non-humanoid')

  await command(page, server, () => page.keyboard.press(`${mod}+KeyZ`), 'undo robot rotate')
  assert.equal(bot().pose, undefined, 'reverted cleanly')
  assert.deepEqual(errors, [])
  await context.close()
})

await check('pose-audit-fixes: render_view ignores uncommitted live pose, wireframe updates mid-drag, model swap clears stale bone selection', async () => {
  const camID = gid('auditcam')
  const server = new SceneServer()
  server.scene = {
    ...posedScene(),
    render: { mode: 'clay' },
    objects: [
      posedScene().objects[0],
      cameraObject(camID, '机位', 2, { focal_mm: 32, exposure_mode: 'manual', exposure_compensation: 0 }, [0.3, 1.15, 2.7]),
    ],
  }
  server.models.set(markRev, markModel)
  server.models.set(robotRev, robotModel)
  server.listAsset(robotRev, '机器人')
  server.history[0] = server.record(['*'], [], null)
  const { context, page, errors } = await open(server, { query: '?host=1' })
  const hint = () => page.locator('.cc-scene-hint').textContent()
  const bones = () => page.evaluate(() => window.__sceneGPU.poseBones?.())

  await page.getByRole('treeitem', { name: /素体/ }).click()
  await page.keyboard.press('Digit1')
  await page.keyboard.press('Period')
  await sleep(600)
  const { x, y } = await viewportCenter(page)
  await page.mouse.move(x, y)
  await chooseMode(page, 'pose')
  await waitFor(async () => !!(await bones())?.leftUpperArm, 'humanoid bones visible')

  // Audit #2: background render_view during an uncommitted R drag must match post-Escape render_view (zero live-pose leak).
  const b0 = await bones()
  await page.mouse.click((b0.leftUpperArm.screen[0] + b0.leftLowerArm.screen[0]) / 2, (b0.leftUpperArm.screen[1] + b0.leftLowerArm.screen[1]) / 2)
  await waitFor(async () => (await page.locator('.cc-scene-bones li .cc-scene-bones-name').textContent().catch(() => '')) === '左上臂', 'leftUpperArm selected')
  await page.keyboard.press('KeyR')
  await page.keyboard.type('75')
  await sleep(250)
  await waitFor(() => server.claims.length > 0, 'host claims active', 15_000)
  const shootView = async (id) => {
    server.claimable = [{ id, document_id: DOC, kind: 'render_view', request: { camera_object_id: camID, mode: 'clay' }, attempt: 0, claim_token: `tok_${id}`, lease_until: '2100-01-01T00:00:00Z', deadline: '2100-01-01T00:00:00Z' }]
    await page.evaluate(() => window.__invalidate())
    await waitFor(() => server.completes.some((c) => c.id === id), `render_view ${id}`, 60_000)
    const done = server.completes.find((c) => c.id === id).payload
    assert.equal(done.outcome, 'succeeded', JSON.stringify(done.error))
    return server.uploadBytes.get(done.render.image_upload_id)
  }
  const duringDragJpg = await shootView('csj_audit_live_1')
  await page.keyboard.press('Escape')
  await sleep(250)
  const afterEscJpg = await shootView('csj_audit_live_2')
  const leakDiff = await compareImages(page, duringDragJpg, 'image/jpeg', afterEscJpg, 'image/jpeg')
  assert.ok(leakDiff.mean < 0.5, `render_view leaked uncommitted drag pose (mean diff ${leakDiff.mean.toFixed(2)})`)

  // Audit #6: wireframe shading updates character silhouette live during an uncommitted bone drag.
  await shading(page, '线框')
  await sleep(300)
  const canvasBox = await page.locator('.cc-scene-viewport canvas').boundingBox()
  const wireClip = { x: Math.round(canvasBox.x), y: Math.round(canvasBox.y), width: Math.round(canvasBox.width), height: Math.round(canvasBox.height) }
  const wireBefore = await page.screenshot({ clip: wireClip })
  await page.locator('.cc-scene-editor').focus()
  await page.keyboard.press('KeyR')
  await page.keyboard.type('60')
  for (let i = 0; i < 4; i++) await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)))
  const wireDuring = await page.screenshot({ clip: wireClip })
  await page.keyboard.press('Escape')
  const wireDiff = await compareImages(page, wireBefore, 'image/png', wireDuring, 'image/png')
  assert.ok(wireDiff.mean > 0.25, `wireframe silhouette did not update during drag (mean diff ${wireDiff.mean.toFixed(2)})`)

  // Audit #7: selecting all humanoid bones and swapping to a non-humanoid robot clears stale selection and blocks old-channel I writes.
  await shading(page, '白模')
  await page.locator('.cc-scene-editor').focus()
  await page.keyboard.press('KeyA')
  await waitFor(async () => (await page.locator('.cc-scene-bones li').count()) > 10, 'all humanoid bones selected')
  await page.getByRole('button', { name: '替换模型…' }).click()
  const dialog = page.getByRole('dialog', { name: /替换「素体」的模型/ })
  await dialog.getByRole('tab', { name: '我的' }).click()
  await dialog.getByRole('option', { name: '机器人' }).click()
  await waitFor(async () => (await page.locator('.cc-scene-bones li').count()) === 0, 'stale humanoid bones cleared after swapping to robot')
  const sentBeforeI = server.commands.length
  await page.locator('.cc-scene-editor').focus()
  await page.keyboard.press('KeyI')
  await waitFor(async () => /先选中骨骼/.test(await hint()), 'I reports no bones selected instead of sending stale humanoid channels')
  assert.equal(server.commands.length, sentBeforeI, 'no invalid pose.hips.rotation command sent')

  assert.deepEqual(errors, [])
  await context.close()
})

await browser.close()
await rm(fixture, { force: true })
await rm(canvasFixture, { force: true })
await rm(hiddenFixture, { force: true })
await rm(giFixture, { force: true })
await rm(probesFixture, { force: true })
console.log(results.join('\n'))
if (results.some((r) => r.startsWith('FAIL'))) process.exit(1)

