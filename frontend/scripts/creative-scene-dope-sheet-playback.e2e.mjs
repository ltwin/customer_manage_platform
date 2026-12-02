// Run against this worktree's Vite server:
// node --experimental-transform-types scripts/creative-scene-dope-sheet-playback.e2e.mjs
// Optional DOPE_SHEET_CASE regex selects cases, e.g. '^AC-3' on a Metal host.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { open, unlink } from 'node:fs/promises'
import { chromium } from 'playwright'
import { applyOps, applyPatch, contentKeys, contentUnit, placementKeys, sceneUnitChannels, unitChannels } from '../src/creative-scene/state/apply.ts'
import { changedUnits } from '../src/creative-scene/state/intents.ts'
import { evaluateAt } from '../src/creative-scene/timeline/evaluate.ts'
import { addShot, moveShot, removeShot } from '../src/creative-scene/timeline/keys.ts'
import { adjacentKeyFrame } from '../src/creative-scene/timeline/dopeSheet.ts'
import { completeSky } from '../src/creative-scene/world/physicalSky.ts'

const base = process.env.CREATIVE_SCENE_URL || 'http://localhost:5179'
const fixture = new URL('../.dope-sheet-playback-qa.html', import.meta.url)
const DOC = 'cwdoc_dope_qa'
const REV = 'ccrv_xbot_qa'
const BOX = 'sobj_0123456789abcdefghijk'
const LAMP = 'sobj_1123456789abcdefghijk'
const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
const metal = ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-gpu']
const filter = new RegExp(process.env.DOPE_SHEET_CASE || '.')
const position = 'transform.position'
const scale = 'transform.scale'
const intensity = 'light.intensity'
const exposure = 'render.exposure_ev'
const limitMessage = '测试：第 38 帧关键帧数量超限'
const fixtureHtml = `<!doctype html><html><body style="margin:0;overflow:hidden"><div id="root" class="cc-workspace" style="position:relative;width:100vw;height:100vh"></div><script>window.__sceneTest = true;</script><script type="module">
import React from 'react';
import { Vector3 } from 'three';
import { createRoot } from 'react-dom/client';
import '/src/index.css';
import '/src/creative-canvas/editor/workspace.css';
import SceneEditor from '/src/creative-scene/SceneEditor.tsx';
import { setAuthenticated } from '/src/auth/session.ts';
import { notifyCanvasInvalidate } from '/src/creative-canvas/editor/canvasEvents.ts';
import { SceneRenderer } from '/src/creative-scene/render/sceneRenderer.ts';
import { TraceBase } from '/src/creative-scene/render/trace/base.ts';
import { ProbeVolume } from '/src/creative-scene/render/probes/volume.ts';
import { positionToView } from '/src/creative-scene/space.ts';
import { staticGeometries } from '/src/creative-scene/rig/skin.ts';

window.__invalidate = notifyCanvasInvalidate;
const metrics = window.__dope = {
  frames: null, camera: null, bytes: () => staticGeometries.bytes, trace: 0, probes: 0,
  wasPlaying: false, stoppedAt: null, retrace: null, project: null, pose: null, skinMaterials: null,
};
const sync = TraceBase.prototype.sync;
TraceBase.prototype.sync = function (...args) { metrics.trace++; return sync.apply(this, args); };
const step = ProbeVolume.prototype.step;
ProbeVolume.prototype.step = function (...args) { metrics.probes++; return step.apply(this, args); };

const render = SceneRenderer.prototype.render;
SceneRenderer.prototype.render = function (camera, frame) {
  const drawn = render.call(this, camera, frame);
  if (this.viewport && drawn) {
    if (metrics.wasPlaying && !frame.playing) metrics.stoppedAt = performance.now();
    metrics.wasPlaying = !!frame.playing;
    metrics.camera = [...camera.position.toArray(), ...camera.quaternion.toArray(), camera.zoom];
    metrics.project = (regions) => regions.map((points) => {
      const p = points.map((point) => new Vector3(...positionToView(point)).project(camera));
      return [Math.min(...p.map(({ x }) => x)), Math.max(...p.map(({ y }) => y)),
        Math.max(...p.map(({ x }) => x)), Math.min(...p.map(({ y }) => y))];
    });
    const timeline = document.querySelector('.cc-scene-timeline-track');
    const value = Number(timeline?.getAttribute('aria-valuenow'));
    const retrace = metrics.retrace = this.built?.gi?.retraceMax?.value;
    if (metrics.frames) {
      const skins = new Map();
      this.scene.traverseVisible((mesh) => {
        if (!mesh.isSkinnedMesh) return;
        let parent = mesh;
        while (parent && !parent.userData.objectID) parent = parent.parent;
        const id = parent?.userData.objectID;
        if (!id?.startsWith('xbot') || skins.has(id)) return;
        const { boneMatrices, bones } = mesh.skeleton;
        const finger = [];
        for (let i = 0; i < bones.length; i++) {
          if (!/(?:left|right)(?:upper)?(?:arm|leg)$/i.test(bones[i].name)) continue;
          for (let j = 0; j < 16; j++) finger.push(Math.round(1e5 * boneMatrices[i * 16 + j]));
        }
        skins.set(id, { finger, wire: mesh.material.wireframe === true, visible: mesh.material.visible });
      });
      const values = [...skins].sort(([a], [b]) => a.localeCompare(b));
      metrics.pose = { frame: value, playing: !!frame.playing, wire: !!frame.wireframe, skins: values.map(([id, { finger }]) => [id, finger]) };
      metrics.skinMaterials = values.map(([id, { wire, visible }]) => [id, wire, visible]);
    }
    if (metrics.frames && frame.playing && timeline) {
      if (metrics.frames.length === 0 || metrics.frames.at(-1).frame !== value) {
        const trace = window.__sceneGPU.traceStats;
        metrics.frames.push({
          frame: value, at: performance.now(), camera: metrics.camera, pose: metrics.pose?.skins, skinMaterials: metrics.skinMaterials,
          bytes: staticGeometries.bytes, geometry: trace?.geometryVersion, retrace, exposure: frame.exposure,
          trace: metrics.trace, probes: metrics.probes, compiles: window.__sceneGPU.compiles,
        });
      } else {
        metrics.frames.at(-1).pose = metrics.pose?.skins;
        metrics.frames.at(-1).skinMaterials = metrics.skinMaterials;
      }
    }
  }
  return drawn;
};

setAuthenticated({ access_token: 'local-test', expires_in: 3600, token_type: 'Bearer' }, { id: 'qa-account', username: 'qa' });
localStorage.setItem('creative-scene:first-run-seen', '1');
localStorage.setItem('scene.autoKey', 'off');
createRoot(document.getElementById('root')).render(React.createElement(SceneEditor, {
  documentID: '${DOC}', canvasID: 'ccv_qa', sceneNodeID: 'cwnode_qa', onClose: () => { window.__closed = true; },
}));
</script></body></html>`

const identity = () => ({ position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] })
const obj = (id, name, kind, fields = {}) => ({
  id, name, kind, parent_id: null, order: 0, transform: identity(), visible: true, locked: false, ...fields,
})
const shot = (id, name, frame, camera_object_id = '') => ({ id, name, frame, camera_object_id })
const track = (...pairs) => ({ keys: pairs.map(([frame, value]) => ({ frame, value, interp: typeof value === 'boolean' ? 'constant' : 'linear' })) })
const camera = (id, name, x, focal_mm) => obj(id, name, 'camera', {
  transform: { ...identity(), position: [x, 1.2, 5] }, camera: { focal_mm, aspect: '3:2' },
})
const cube = () => obj(BOX, '主体', 'primitive', { primitive: { builtin: 'box@1', params: {} } })
const defaultScene = (objects, markers, animation = {}) => ({
  environment: { sky: completeSky({ kind: 'procedural', sun_elevation_deg: 35, sun_azimuth_deg: 135, preset: 'clear' }), ambient: { color: '#ffffff', intensity: 0.4 }, fog: null },
  render: { mode: 'clay', engine: 'workbench', resolution: '2k', transparent_background: false, exposure_ev: 0, exposure_ev100: 15, exposure_mode: 'ambient', exposure_compensation: 0 },
  timeline: { fps: 24, markers }, animation, objects: objects.map((object, order) => ({ ...object, order })),
})
const patches = (ops) => ops.flatMap((op) => op.op === 'update_objects'
  ? op.updates.flatMap((update) => update.animation ? [update.animation] : [])
  : op.animation ? [op.animation] : [])

class MockServer {
  constructor(scene) {
    this.scene = structuredClone(scene)
    this.revision = '1'
    this.unitRevs = { meta: '1', environment: '1', render: '1', timeline: '1', objects: '1' }
    for (const { id } of scene.objects) {
      this.unitRevs[`object:${id}`] = '1'
      this.unitRevs[`object:${id}:content`] = '1'
    }
    this.commands = []
    this.exports = []
    this.reads = 0
    this.uploads = new Map()
    this.models = new Map()
    this.history = [this.record('初始版本', ['timeline'])]
    this.rejectFrame = null
    this.beforeCommand = null
  }

  object(id) { return this.scene.objects.find((object) => object.id === id) }

  record(title, changed_units) {
    return {
      title, changed_units, scene: structuredClone(this.scene), unit_revs: { ...this.unitRevs }, revision: this.revision,
      actor_kind: 'photographer', run_id: null, restored_from: null, annotated_units: [], removed_units: [],
      created_at: '2026-11-25T00:00:00Z',
    }
  }

  modelSummaries() {
    return Object.fromEntries([...this.models].map(([id, { glb: _bytes, ...model }]) => [id, model]))
  }

  doc() {
    return {
      id: DOC, title: '摄影棚', type_key: 'scene', content_revision_id: `ccrv_${this.revision}`,
      revision: this.revision, unit_revs: { ...this.unitRevs }, trashed_at: null,
      created_at: '2026-11-25T00:00:00Z', updated_at: '2026-11-25T00:00:00Z',
      scene: this.scene, models: this.modelSummaries(), images: {},
    }
  }

  restore(op) {
    const source = this.history.find((h) => h.revision === op.from_revision)?.scene
    assert.ok(source, `unknown restore revision ${op.from_revision}`)
    const patch = { fields: {}, put: [], removed: [], channels: {}, sceneChannels: {} }
    for (const unit of op.units) {
      if (unit === 'environment' || unit === 'render') {
        patch[unit] = source[unit]
        patch.sceneChannels[unit] = sceneUnitChannels(source, unit)
      } else if (unit === 'timeline') {
        patch.timeline = source.timeline
      } else if (unit.startsWith('object:')) {
        const [, id, content] = unit.split(':')
        const old = source.objects.find((object) => object.id === id)
        assert.ok(old, `expected existing object in batch-key undo: ${id}`)
        patch.fields[id] = { ...patch.fields[id], ...Object.fromEntries((content ? contentKeys : placementKeys).map((field) => [field, old[field]])) }
        patch.channels[id] = { ...patch.channels[id], [content ? 'content' : 'placement']: unitChannels(old, !!content) }
      }
    }
    return applyPatch({ title: '摄影棚', scene: this.scene }, patch).scene
  }

  apply(ops, label = '远端更新') {
    const before = { title: '摄影棚', scene: this.scene }
    const restore = ops[0]?.op === 'restore_units' ? ops[0] : null
    const changed = restore ? restore.units : changedUnits({ ops }, before)
    this.scene = restore ? this.restore(restore) : applyOps(before, ops).scene
    this.revision = String(Number(this.revision) + 1)
    for (const unit of changed) this.unitRevs[unit] = this.revision
    this.history.push(this.record(label, [...changed]))
    return { revision: this.revision, changed_units: [...changed], removed_units: [], annotated_units: [], reset_required: false, poses_cleared: [] }
  }

  async command(body) {
    const { operations: ops, expected = {}, label } = body.payload
    await this.beforeCommand?.(body)
    const conflicts = Object.entries(expected).filter(([unit, revision]) => (this.unitRevs[unit] ?? null) !== revision)
      .map(([unit, expected_rev]) => ({ unit, expected_rev, current_rev: this.unitRevs[unit] ?? null }))
    const animation = patches(ops)
    const sets = animation.flatMap((patch) => patch.set ?? [])
    let status = 200
    let error
    if (sets.some((key) => key.path === 'visible' && key.interp && key.interp !== 'constant')) {
      status = 400
      error = { code: 'invalid_keyframe', message: '离散通道只支持阶跃' }
    } else if (this.rejectFrame !== null && sets.some(({ frame }) => frame === this.rejectFrame)) {
      status = 413
      error = { code: 'creative_scene_animation_limit', message: limitMessage }
    } else if (conflicts.length) {
      status = 409
      error = { code: 'creative_document_conflict', message: '分镜已由远端移动', details: { conflicts } }
    }
    this.commands.push({ status, ops, expected, conflicts })
    return [status, error ? { error } : this.apply(ops, label)]
  }
}

async function routeAll(page, server, errors) {
  const mock = (url, handle) => page.route(url, async (route) => {
    try {
      await handle(route)
    } catch (error) {
      errors.push(`Mock API ${route.request().url()}: ${error.message}`)
      await route.abort().catch(() => {})
    }
  })
  const docPath = `/documents/${DOC}`
  await mock('**/api/v1/creative/**', async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname.replace('/api/v1/creative', '')
    const method = req.method()
    const json = (body, status = 200) => route.fulfill({ status, json: body })
    if (path === docPath && method === 'GET') {
      server.reads++
      return json(server.doc())
    }
    if (path === `${docPath}/commands` && method === 'POST') {
      const [status, body] = await server.command(req.postDataJSON())
      return json(body, status)
    }
    if (path === `${docPath}/revisions`) {
      return json({ items: [...server.history].reverse().map(({ scene: _scene, unit_revs: _units, ...meta }) => meta), next_cursor: null })
    }
    if (path.startsWith(`${docPath}/revisions/`)) {
      const { scene, ...meta } = server.history.find((h) => h.revision === path.split('/').at(-1))
      return json({ ...meta, view: { scene, models: server.modelSummaries(), images: {} } })
    }
    if (path === '/media-access-tickets' && method === 'POST') {
      const { content_revision_id: rev } = req.postDataJSON()
      const model = server.models.get(rev)
      if (model) return json({ url: `${base}/__dope_model/${rev}`, expires_at: '2100-01-01T00:00:00Z', mime: 'model/gltf-binary', byte_size: model.glb.length })
    }
    if (path === '/uploads' && method === 'POST') {
      const { payload } = req.postDataJSON()
      const id = `ccup_${server.uploads.size + 1}`
      const upload = {
        id, ...payload, state: 'uploading', io_phase: 'none', revision: '1', part_size: payload.size, part_count: 1,
        uploaded_parts: [], target_kind: payload.target.kind, expires_at: '2100-01-01T00:00:00Z',
      }
      server.uploads.set(id, upload)
      return json(upload, 201)
    }
    const uploadPath = /^\/uploads\/([^/]+)(\/part-authorizations|\/complete)?$/.exec(path)
    if (uploadPath) {
      const upload = server.uploads.get(uploadPath[1])
      if (uploadPath[2] === '/part-authorizations') {
        return json({ upload_id: upload.id, parts: [{ part_number: 1, method: 'PUT', url: `${base}/__dope_upload/${upload.id}`, headers: {}, expires_at: upload.expires_at }] })
      }
      if (uploadPath[2] === '/complete') {
        assert.equal(upload.uploaded_parts.length, 1, 'the PNG bytes were uploaded')
        Object.assign(upload, {
          state: 'ready', content_revision_id: `ccrv_${upload.id}`,
          publication: { kind: 'candidate', id: `ccuc_${upload.id}`, revision: '1' },
        })
      }
      return json(upload)
    }
    if (path === `${docPath}/scene-exports` && method === 'POST') {
      const { payload } = req.postDataJSON()
      const nodes = payload.shots.flatMap((entry) => entry.images.map(({ pass, upload_id }) => {
        assert.equal(server.uploads.get(upload_id).state, 'ready')
        const cameraID = entry.camera_object_id ?? server.scene.timeline.markers.find((m) => m.id === entry.marker_id)?.camera_object_id
        return { camera_object_id: cameraID, marker_id: entry.marker_id ?? null, pass, node_id: `cwnode_${upload_id}`, content_revision_id: `ccrv_${upload_id}` }
      }))
      server.exports.push(payload)
      return json({ change_id: 'cwch_qa', scene_revision: payload.scene_revision, nodes })
    }
    if (path === '/canvases/ccv_qa') return json({ nodes: [] })
    if (path === '/scene-jobs/claim') return route.fulfill({ status: 204 })
    return json({ items: [], next_cursor: null })
  })
  await mock('**/__dope_upload/**', async (route) => {
    const upload = server.uploads.get(new URL(route.request().url()).pathname.split('/').at(-1))
    const bytes = route.request().postDataBuffer()
    assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], 'real PNG payload')
    upload.uploaded_parts = [{ part_number: 1, etag: 'qa-upload', size: bytes.length }]
    await route.fulfill({ status: 200, headers: { etag: 'qa-upload' } })
  })
  await mock('**/__dope_model/**', (route) => {
    const rev = new URL(route.request().url()).pathname.split('/').at(-1)
    return route.fulfill({ status: 200, contentType: 'model/gltf-binary', body: server.models.get(rev).glb })
  })
}

async function waitFor(test, label, timeout = 8000) {
  const until = Date.now() + timeout
  do {
    if (await test()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  } while (Date.now() < until)
  assert.fail(`Timed out waiting for ${label}`)
}

async function withHarness(browser, server, run) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  try {
    const page = await context.newPage()
    const errors = []
    const dialogs = []
    page.setDefaultTimeout(8000)
    page.on('pageerror', (err) => errors.push(err.message))
    page.on('dialog', async (dialog) => { dialogs.push(dialog.type()); await dialog.dismiss() })
    await routeAll(page, server, errors)
    await page.goto(`${base}/.dope-sheet-playback-qa.html`)
    await page.locator('.cc-scene-editor canvas').waitFor({ timeout: 25_000 })
    await page.locator('.cc-scene-backend').waitFor({ timeout: 25_000 })
    try {
      await run(page)
    } catch (error) {
      if (errors.length) throw new Error(`${error.message}\n${errors.join('\n')}`, { cause: error })
      throw error
    }
    assert.deepEqual(dialogs, [], 'no native prompt or dialog')
    assert.deepEqual(errors, [], 'no browser exceptions')
  } finally {
    await context.close()
  }
}

const editor = (page) => page.locator('.cc-scene-editor')
const tree = (page) => page.locator('.cc-scene-dope-tree')
const bar = (page) => page.locator('.cc-scene-timeline-bar')
const ruler = (page) => page.getByRole('slider', { name: '当前帧', exact: true })
const lanes = (page) => page.getByRole('listbox', { name: '关键帧轨道' })
const play = (page) => page.getByRole('button', { name: '开始播放', exact: true })
const pause = (page) => page.getByRole('button', { name: '暂停播放', exact: true })
const draftPill = (page) => page.locator('.cc-scene-draft-pill')
const frame = async (page) => Number(await ruler(page).getAttribute('aria-valuenow'))
const saved = (page) => page.locator('.cc-scene-status .cc-scene-save.is-saved').waitFor()
const select = (page, name) => page.getByRole('treeitem', { name }).click()
const tab = (page, name) => page.getByRole('tablist', { name: '属性' }).getByRole('tab', { name, exact: true }).click()
const key = (page, id, path, at) => lanes(page).locator(`[data-key-id="${id}|${path}@${at}"]`)
const marker = (page, name) => page.locator('.cc-scene-timeline-shot').and(page.getByRole('button', { name, exact: true }))
const keyed = (page, path) => page.locator(`.cc-scene-props .cc-scene-keyed[data-path="${path}"]`)
const axis = (page, path, name = 'X') => keyed(page, path).getByRole('spinbutton', { name, exact: true })
const positions = (server) => server.object(BOX).animation?.[position]?.keys.map(({ frame, value }) => [frame, value[0]])

async function change(input, value) {
  await input.fill(String(value))
  await input.press('Enter')
}

async function goTo(page, at) {
  if (await frame(page) === at) return
  await bar(page).getByRole('button', { name: /^第 \d+ 帧$/ }).click()
  await change(page.getByRole('spinbutton', { name: '当前帧号' }), at)
  await waitFor(async () => await frame(page) === at, `playhead at ${at}f`)
}

async function clickOption(page, name) {
  const button = bar(page).getByRole('button', { name, exact: true })
  if (await button.isVisible()) return button.click()
  await bar(page).getByRole('button', { name: '更多时间线操作' }).click()
  await page.getByRole('menuitem', { name, exact: true }).or(page.getByRole('menuitemcheckbox', { name, exact: true })).click()
}

async function rangeInput(page, name) {
  const input = page.getByRole('spinbutton', { name, exact: true })
  await bar(page).waitFor()
  if (!(await input.isVisible())) await clickOption(page, '设置播放区间')
  return input
}

async function command(page, server, action, label) {
  const count = server.commands.length
  await action()
  await waitFor(() => server.commands.length > count, label)
  await saved(page)
  assert.equal(server.commands.length, count + 1, `${label}: one command`)
  const { ops, status } = server.commands.at(-1)
  assert.equal(status, 200, label)
  return ops
}

function keySpacing(page) {
  return page.locator('.cc-scene-timeline-head').evaluate((head) =>
    Number.parseFloat(head.style.left) / Number(head.textContent))
}

async function movePointer(page, locator, frames, { drag = false, shortcut } = {}) {
  const bounds = await locator.boundingBox()
  assert.ok(bounds)
  const spacing = await keySpacing(page)
  const x = bounds.x + bounds.width / 2
  const y = bounds.y + bounds.height / 2
  await page.mouse.move(x, y)
  if (shortcut) await page.keyboard.press(shortcut)
  if (drag) await page.mouse.down()
  await page.mouse.move(x + frames * spacing, y, { steps: 4 })
  if (drag) await page.mouse.up()
}

async function selectPositionPair(page) {
  await key(page, BOX, position, 10).click()
  await key(page, BOX, position, 20).click({ modifiers: ['Shift'] })
  for (const at of [10, 20]) assert.equal(await key(page, BOX, position, at).getAttribute('aria-selected'), 'true')
}

async function beginDraftExport(page) {
  const dialog = page.getByRole('dialog', { name: '导出分镜', exact: true })
  if (!(await dialog.isVisible())) await editor(page).getByRole('button', { name: '导出', exact: true }).click()
  await dialog.waitFor()
  const line = dialog.getByLabel('线稿', { exact: true })
  if (await line.isChecked()) await line.uncheck()
  await dialog.getByRole('button', { name: '导出', exact: true }).click()
  const ask = dialog.getByRole('alertdialog')
  await ask.waitFor()
  return { dialog, ask, submit: ask.getByRole('button', { name: '插入关键帧后导出' }) }
}

async function completeExport(dialog, server, expected) {
  await dialog.getByText(/已成功导出 \d+ 张分镜图到画布/).waitFor({ timeout: 90_000 })
  assert.equal(server.exports.length, expected)
  await dialog.getByRole('button', { name: '留在编辑器' }).click()
  await dialog.waitFor({ state: 'hidden' })
}

async function remote(page, server, ops) {
  server.apply(ops)
  const read = page.waitForResponse((res) => new URL(res.url()).pathname.endsWith(`/documents/${DOC}`) && res.request().method() === 'GET')
  await page.evaluate(() => window.__invalidate())
  assert.equal((await (await read).json()).revision, server.revision)
}

const cases = []
const check = (name, run) => cases.push({ name, run })

check('AC-1 channel filters, mute, batch edits, shot dragging, and range', async (browser) => {
  const box = cube()
  box.animation = { [position]: track([10, [1, 0, 0]], [20, [2, 0, 0]]), visible: track([10, true], [20, true]) }
  const other = obj('other', '布景', 'group', { animation: { visible: track([0, true]) } })
  const server = new MockServer(defaultScene([box, other], [shot('a', '起镜', 0), shot('b', '动作镜头', 20)], {
    [exposure]: track([0, 0], [20, 1]), 'environment.ambient.intensity': track([0, 0.4], [20, 0.8]),
  }))
  await withHarness(browser, server, async (page) => {
    await bar(page).getByRole('button', { name: '汇总', exact: true }).click()
    assert.equal(await tree(page).isVisible(), false)
    await bar(page).getByRole('button', { name: '摄影表', exact: true }).click()
    assert.deepEqual(await tree(page).locator('.cc-dope-group span').allTextContents(), ['场景', '主体', '布景'])
    await select(page, '主体')
    await tab(page, '物件属性')
    const selectedOnly = tree(page).getByRole('button', { name: '仅看选中' })
    await selectedOnly.click()
    assert.deepEqual(await tree(page).locator('.cc-dope-group span').allTextContents(), ['主体'])
    await selectedOnly.click()
    const search = tree(page).getByRole('searchbox', { name: '搜索通道' })
    await search.fill('transform.position')
    assert.deepEqual(await tree(page).locator('.cc-dope-group span').allTextContents(), ['主体'])
    assert.equal(await tree(page).locator('.cc-dope-tree-row.is-channel').count(), 1)

    await goTo(page, 10)
    const x = axis(page, position)
    assert.equal(await x.inputValue(), '1')
    const mute = tree(page).getByRole('button', { name: '静音 位置', exact: true })
    await mute.click()
    assert.equal(await mute.getAttribute('aria-pressed'), 'true')
    assert.equal(await x.inputValue(), '0', 'muting displays the base position')
    assert.equal(server.commands.length, 0, 'mute is local')
    await change(x, 7)
    assert.equal(await keyed(page, position).getAttribute('data-key'), 'changed')
    assert.equal(await mute.getAttribute('aria-pressed'), 'false')
    assert.equal(server.commands.length, 0)
    await draftPill(page).click()
    await page.getByRole('button', { name: '放弃全部', exact: true }).click()

    const pair = () => selectPositionPair(page)
    const ops = () => positions(server)
    const undo = () => command(page, server, () => page.keyboard.press(`${mod}+KeyZ`), 'one-step undo')
    const at10 = () => key(page, BOX, position, 10)
    await pair()
    const moved = await command(page, server, async () => {
      await movePointer(page, at10(), 10, { shortcut: 'KeyG' })
      await page.keyboard.press('Enter')
    }, 'G moves adjacent keys together')
    assert.deepEqual(ops(), [[20, 1], [30, 2]])
    assert.equal(patches(moved).length, 1)
    assert.equal(patches(moved)[0].marker_id, undefined)
    await undo()
    assert.deepEqual(ops(), [[10, 1], [20, 2]])

    const first = await at10().boundingBox()
    const second = await key(page, BOX, position, 20).boundingBox()
    assert.ok(first && second)
    await page.mouse.move(first.x - 5, first.y - 3)
    await page.mouse.down()
    await page.mouse.move(second.x + second.width + 5, second.y + second.height + 3, { steps: 5 })
    await page.mouse.up()
    assert.equal(await at10().getAttribute('aria-selected'), 'true')
    assert.equal(await key(page, BOX, position, 20).getAttribute('aria-selected'), 'true')
    await command(page, server, () => movePointer(page, at10(), 10, { drag: true }), 'drag marquee selection')
    assert.deepEqual(ops(), [[20, 1], [30, 2]])
    await undo()
    assert.deepEqual(ops(), [[10, 1], [20, 2]])

    const preview = async () => {
      await movePointer(page, at10(), 10, { shortcut: 'Shift+KeyD' })
      await lanes(page).locator('.is-preview.is-overwrite[data-overwrite="source"]').first().waitFor()
      assert.match(await page.locator('.cc-dope-drag-hint').textContent(), /将覆盖 1 枚/)
    }
    await pair()
    const beforeCancel = server.commands.length
    await preview()
    await page.keyboard.press('Escape')
    await page.locator('.is-preview.is-overwrite').first().waitFor({ state: 'hidden' })
    assert.equal(server.commands.length, beforeCancel)
    assert.deepEqual(ops(), [[10, 1], [20, 2]])
    await command(page, server, async () => {
      await preview()
      await page.keyboard.press('Enter')
    }, 'duplicate overwrites the source at destination')
    assert.deepEqual(ops(), [[10, 1], [20, 1], [30, 2]])
    await undo()
    assert.deepEqual(ops(), [[10, 1], [20, 2]])

    await search.fill('')
    await at10().click()
    await key(page, BOX, 'visible', 10).click({ modifiers: ['Shift'] })
    const interpolation = await command(page, server, async () => {
      await page.keyboard.press('KeyT')
      await page.getByRole('menuitem', { name: /缓入缓出/ }).click()
    }, 'T only sends valid interpolation')
    assert.deepEqual(patches(interpolation).flatMap((patch) => patch.set.map(({ path, interp }) => [path, interp])), [[position, 'ease_in_out']])
    assert.equal(server.object(BOX).animation.visible.keys[0].interp, 'constant')
    await page.locator('.cc-scene-hint').filter({ hasText: '已跳过 1 枚仅支持阶跃的关键帧' }).waitFor()
    assert.equal(server.commands.filter(({ status }) => status === 400).length, 0)

    await key(page, BOX, position, 20).click()
    await command(page, server, () => page.keyboard.press('KeyX'), 'X deletes the key at the shot')
    assert.ok(server.object(BOX))
    assert.equal(server.scene.timeline.markers[1].frame, 20)
    assert.deepEqual(ops(), [[10, 1]])
    await undo()

    await command(page, server, () => movePointer(page, marker(page, '动作镜头'), 10, { drag: true }), 'pure bookmark drag leaves keyframes untouched')
    assert.equal(server.scene.timeline.markers[1].frame, 30)
    assert.deepEqual(server.commands.at(-1).ops.map((o) => o.op), ['set_timeline'])
    assert.deepEqual(ops(), [[10, 1], [20, 2]])
    await marker(page, '动作镜头').click({ button: 'right' })
    await page.getByRole('menuitem', { name: '重命名分镜' }).click()
    const rename = page.getByRole('dialog', { name: '重命名分镜' }).getByRole('textbox', { name: '分镜名称' })
    await command(page, server, () => change(rename, '新镜头名'), 'inline rename')
    await marker(page, '新镜头名').waitFor()

    for (const [label, value] of [['起始帧', 5], ['结束帧', 75]]) {
      await command(page, server, async () => change(await rangeInput(page, label), value), label)
    }
    assert.deepEqual(server.scene.timeline.range, { start: 5, end: 75 })
    await page.reload()
    assert.equal(await (await rangeInput(page, '结束帧')).inputValue(), '75')
    assert.equal(await (await rangeInput(page, '起始帧')).inputValue(), '5')
    await page.keyboard.press('Escape')
    const automatic = defaultScene([box], [shot('edge', '最后分镜', 100_000)])
    await remote(page, server, [{ op: 'set_timeline', timeline: { markers: automatic.timeline.markers, range: null } }])
    const autoEnd = await rangeInput(page, '结束帧')
    await waitFor(async () => await autoEnd.inputValue() === '100000', 'automatic End clamps to 100000')
  })
})

function draftScene() {
  const subject = cube()
  subject.animation = { [position]: track([0, [0, 0, 0]], [30, [1, 0, 0]], [60, [2, 0, 0]]) }
  const lamp = obj(LAMP, '主灯', 'light', {
    light: { type: 'point', color: '#ffffff', intensity: 100 }, animation: { [intensity]: track([0, 100], [30, 300], [60, 100]) },
  })
  return defaultScene([subject, lamp, camera('cam-a', '机位甲', 0, 35), camera('cam-b', '机位乙', 0.5, 48), camera('cam-c', '机位丙', -0.5, 60)],
    [shot('m1', '分镜一', 0, 'cam-a'), shot('m2', '分镜二', 30, 'cam-b'), shot('m3', '无机位分镜', 48), shot('m4', '分镜四', 58, 'cam-c'), shot('m5', '分镜五', 72, 'cam-a')],
    { [exposure]: track([0, 0], [72, 0]) })
}

async function lightInput(page, name = '强度（cd）') {
  await select(page, '主灯')
  await tab(page, '物件数据')
  return keyed(page, intensity).getByRole('spinbutton', { name, exact: true })
}

async function exposureInput(page) {
  await tab(page, '渲染设置')
  return keyed(page, exposure).getByRole('spinbutton', { name: '曝光补偿（EV）', exact: true })
}

check('AC-2 24fps playback, camera follow, dual drafts, and history preview', async (browser) => {
  const scene = draftScene()
  scene.timeline.range = { start: 0, end: 62 }
  const server = new MockServer(scene)
  await withHarness(browser, server, async (page) => {
    assert.equal(await page.getByLabel('自动关键帧').isChecked(), false)
    await marker(page, '分镜二').click()
    await change(await lightInput(page), 620)
    assert.equal(await keyed(page, intensity).getAttribute('data-key'), 'changed')
    await clickOption(page, '循环播放')
    await page.evaluate(() => { window.__dope.frames = [] })
    await editor(page).focus()
    const playingSince = Date.now()
    await page.keyboard.press('Space')
    await pause(page).waitFor()
    const shownIntensity = keyed(page, intensity).getByRole('spinbutton', { name: '强度（cd）', exact: true })
    assert.notEqual(await shownIntensity.inputValue(), '620', 'playing reads the saved lighting channel')
    await play(page).waitFor()
    const playedFor = Date.now() - playingSince
    assert.equal(await frame(page), 62, 'one-shot playback pauses at the exact target frame')
    assert.ok(playedFor >= 1000 && playedFor < 4000, `32 frames at 24fps: ${playedFor}ms`)
    const rendered = await page.evaluate(() => window.__dope.frames)
    assert.ok(rendered.length >= 24, JSON.stringify(rendered))
    const cameraAt = (from, to) => rendered.find((sample) => sample.frame >= from && sample.frame <= to)?.camera[0]
    assert.equal(cameraAt(30, 47), 0.5, 'play start takes shot 2 camera')
    assert.equal(cameraAt(48, 57), 0.5, 'unbound shot keeps the current camera')
    assert.equal(cameraAt(58, 61), -0.5, 'crossing to the bound shot switches camera')
    assert.equal(server.commands.length, 0, 'no playback commands')

    await change(await exposureInput(page), 0.5)
    assert.equal(await keyed(page, exposure).getAttribute('data-key'), 'changed')
    for (let pass = 0; pass < 2; pass++) {
      await goTo(page, 30)
      assert.equal(await (await lightInput(page)).inputValue(), '620')
      assert.equal(await keyed(page, intensity).getAttribute('data-key'), 'changed')
      await goTo(page, 62)
      assert.equal(await (await exposureInput(page)).inputValue(), '0.5')
      assert.equal(await keyed(page, exposure).getAttribute('data-key'), 'changed')
    }
    assert.match(await draftPill(page).textContent(), /未记录：2 帧 · 2 项/)
    await clickOption(page, '循环播放')
    await page.getByRole('button', { name: '历史', exact: true }).click()
    await play(page).click()
    await pause(page).waitFor()
    await page.getByRole('button', { name: /第 1 版/ }).click()
    const exit = page.getByRole('button', { name: '退出预览', exact: true })
    await exit.waitFor()
    assert.equal(await page.locator('.cc-scene-playing-pill').isVisible(), false)
    await page.getByText('历史预览模式下时间线只读').waitFor()
    await editor(page).focus()
    await page.keyboard.press('Space')
    await page.keyboard.press('ArrowRight')
    assert.equal(await page.locator('.cc-scene-playing-pill').isVisible(), false)
    await exit.click()
    await ruler(page).waitFor()
    assert.match(await draftPill(page).textContent(), /未记录：2 帧 · 2 项/)
    await goTo(page, 30)
    assert.equal(await (await lightInput(page)).inputValue(), '620')
    await goTo(page, 62)
    assert.equal(await (await exposureInput(page)).inputValue(), '0.5')
    assert.equal(server.commands.length, 0)
  })
})

check('AC-2 exact export targets, partial 413 rollback, and failed-frame-only retry', async (browser) => {
  const server = new MockServer(draftScene())
  await withHarness(browser, server, async (page) => {
    await goTo(page, 30)
    await select(page, '主体')
    await tab(page, '物件属性')
    await change(axis(page, position), 7)
    await command(page, server, () => change(axis(page, scale), 2), 'record the unanimated scale base')
    assert.deepEqual(server.object(BOX).transform.scale, [2, 1, 1])

    let exporting = await beginDraftExport(page)
    assert.deepEqual(await exporting.ask.locator('li').allTextContents(), ['「主体」的位置'])
    let sent = server.commands.length
    await exporting.submit.click()
    await completeExport(exporting.dialog, server, 1)
    assert.equal(server.commands.length, sent + 1)
    assert.deepEqual([...new Set(patches(server.commands.at(-1).ops).flatMap((patch) => patch.set.map((key) => key.path)))], [position])
    assert.deepEqual(server.object(BOX).transform.scale, [2, 1, 1])
    assert.equal(server.object(BOX).animation[scale], undefined)
    assert.deepEqual(positions(server).find(([at]) => at === 30), [30, 7])

    await change(axis(page, position), 8)
    await goTo(page, 38)
    await change(await exposureInput(page), 0.5)
    assert.match(await draftPill(page).textContent(), /未记录：2 帧 · 2 项/)
    exporting = await beginDraftExport(page)
    assert.deepEqual((await exporting.ask.locator('li').allTextContents()).map((line) => line.match(/第 \d+ 帧/)?.[0]), ['第 30 帧', '第 38 帧'])
    server.rejectFrame = 38
    sent = server.commands.length
    await exporting.submit.click()
    await exporting.dialog.getByText(`第 38 帧：${limitMessage}`, { exact: false }).waitFor({ timeout: 20_000 })
    assert.deepEqual(server.commands.slice(sent).map(({ status }) => status), [200, 413])
    assert.equal(server.exports.length, 1, 'failed key commit aborts the export')
    assert.deepEqual(positions(server).find(([at]) => at === 30), [30, 8])
    assert.equal(server.scene.animation[exposure].keys.some((key) => key.frame === 38), false)
    assert.match(await draftPill(page).textContent(), /未记录：1 帧 · 1 项/)

    server.rejectFrame = null
    sent = server.commands.length
    if (await exporting.ask.isVisible()) {
      await exporting.ask.getByRole('button', { name: '取消', exact: true }).click()
    }
    exporting = await beginDraftExport(page)
    const retryList = await exporting.ask.locator('li').allTextContents()
    assert.equal(retryList.length, 1)
    assert.match(retryList[0], /曝光/)
    await exporting.submit.click()
    await completeExport(exporting.dialog, server, 2)
    assert.equal(server.commands.length, sent + 1)
    const retry = patches(server.commands.at(-1).ops)
    assert.deepEqual(retry.flatMap((patch) => patch.set.map(({ frame, path, value }) => [frame, path, value])), [[38, exposure, 0.5]])
    assert.equal(retry[0].marker_id, undefined)
    assert.equal(await draftPill(page).isVisible(), false)
  })
})

const retype = (type, light = {}) => [{ op: 'update_objects', updates: [{ object_id: LAMP, light: { type, ...light } }] }]

check('AC-2 remote shot moves, light retypes, review gate, and shot deletion keep frame drafts intact', async (browser) => {
  const server = new MockServer(draftScene())
  await withHarness(browser, server, async (page) => {
    await goTo(page, 30)
    await change(await lightInput(page), 620)
    await goTo(page, 38)
    await remote(page, server, [...moveShot(server.scene, 'm2', 40), ...retype('area', { width: 2, height: 2 })])
    // Draft stays anchored on frame 30 (decoupled from shot m2 moving to 40) and converts intensity to area units.
    await goTo(page, 30)
    assert.equal(await (await lightInput(page, '亮度（cd/m²）')).inputValue(), '155')
    await draftPill(page).click()
    await command(page, server, () => page.getByRole('button', { name: '记录全部', exact: true }).click(), 'record converted frame-30 draft')
    const savedPatch = patches(server.commands.at(-1).ops)[0]
    assert.equal('marker_id' in savedPatch, false)
    assert.equal(savedPatch.set.find(({ frame }) => frame === 30).value, 155)

    await remote(page, server, retype('point'))
    await change(await lightInput(page), 620)
    await remote(page, server, retype('directional'))
    const directional = await lightInput(page, '强度')
    assert.equal(await directional.inputValue(), '620', 'cross-unit draft unchanged')
    let exporting = await beginDraftExport(page)
    assert.match(await exporting.ask.textContent(), /强度待确认/)
    assert.equal(await exporting.submit.isDisabled(), true)
    assert.equal(server.exports.length, 0)
    await exporting.ask.getByRole('button', { name: '取消', exact: true }).click()
    await exporting.dialog.getByRole('button', { name: '取消', exact: true }).click()
    await exporting.dialog.waitFor({ state: 'hidden' })
    await change(await lightInput(page, '强度'), 500)
    assert.equal(await keyed(page, intensity).getAttribute('data-key'), 'changed')

    // Deleting a shot never detaches or blocks frame drafts.
    await remote(page, server, removeShot(server.scene, 'm2'))
    await marker(page, '分镜二').waitFor({ state: 'hidden' })
    exporting = await beginDraftExport(page)
    assert.equal(await exporting.submit.isEnabled(), true)
    const sent = server.commands.length
    await exporting.submit.click()
    await completeExport(exporting.dialog, server, 1)
    assert.equal(server.commands.length, sent + 1)
    const free = patches(server.commands.at(-1).ops)[0]
    assert.equal('marker_id' in free, false)
    assert.deepEqual(free.set.map(({ frame, path, value }) => [frame, path, value]), [[30, intensity, 500]])
  })
})

check('AC-7 concurrent remote shot move never conflicts with keyframe save', async (browser) => {
  const server = new MockServer(draftScene())
  await withHarness(browser, server, async (page) => {
    await goTo(page, 30)
    await change(await lightInput(page), 620)
    server.beforeCommand = () => {
      server.beforeCommand = null
      server.apply(moveShot(server.scene, 'm2', 40))
    }
    await draftPill(page).click()
    await page.getByRole('button', { name: '记录全部', exact: true }).click()
    await waitFor(() => server.commands.length >= 1, 'keyframe command completes without conflict')
    await saved(page)
    assert.equal(server.commands.length, 1)
    assert.equal(server.commands[0].status, 200)
    assert.equal(server.commands[0].expected.timeline, undefined)
    assert.equal(evaluateAt(server.scene, 30).objects.find((o) => o.id === LAMP).light.intensity, 620)
    assert.equal(await draftPill(page).isVisible(), false)
  })
})

check('AC-1/3/4/5/7 decoupling: 0-shot autoKey, camera guards, same-frame aggregate popover, dual export, markers 409', async (browser) => {
  const server = new MockServer(defaultScene([cube()], []))
  await withHarness(browser, server, async (page) => {
    // AC-1: 0-shot autoKey writes keyframe directly at frame 12 without mutating base.
    await goTo(page, 12)
    await select(page, '主体')
    await tab(page, '物件属性')
    await page.getByLabel('自动关键帧').check()
    await command(page, server, () => change(axis(page, position), 5), '0-shot autoKey writes frame 12')
    assert.deepEqual(server.object(BOX).transform.position, [0, 0, 0])
    assert.deepEqual(positions(server), [[12, 5]])

    // AC-1: 0-shot draft survives frame switch and toolbar 插入关键帧 records it.
    await page.getByLabel('自动关键帧').uncheck()
    await change(axis(page, position), 8)
    await draftPill(page).filter({ hasText: /未记录：1 帧 · 1 项/ }).waitFor()
    await goTo(page, 24)
    await goTo(page, 12)
    assert.equal(await axis(page, position).inputValue(), '8')
    await command(page, server, () => bar(page).getByRole('button', { name: '插入关键帧', exact: true }).click(), 'toolbar insert key')
    assert.deepEqual(positions(server), [[12, 8]])

    // AC-3: creating a shot with 0 cameras refuses with warning-level status notice + beacon and sends no command.
    const parseRGB = (css) => {
      const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(css ?? '')
      return m ? [+m[1], +m[2], +m[3]] : null
    }
    const sentBefore = server.commands.length
    const addShotBtn = bar(page).getByRole('button', { name: '新建分镜', exact: true })
    await addShotBtn.click()
    await page.locator('.cc-scene-hint[data-notice-level="warning"]').filter({ hasText: '场景里还没有摄像机，请先添加摄像机再创建分镜' }).waitFor()
    assert.equal(await page.locator('.cc-scene-status').getAttribute('data-notice-level'), 'warning')
    assert.equal(await page.locator('.cc-scene-status-beacon.is-warning').isVisible(), true)
    const warnColor = parseRGB(await page.locator('.cc-scene-notice-pill.is-warning').evaluate((el) => getComputedStyle(el).color))
    assert.ok(warnColor && warnColor[0] >= 230 && warnColor[1] >= 190 && warnColor[2] <= 130, `warning pill should be vivid yellow, got ${JSON.stringify(warnColor)}`)
    // Re-clicking immediately while the same warning is visible keeps warning active & retriggers refused button feedback.
    await addShotBtn.click()
    assert.equal(await page.locator('.cc-scene-status').getAttribute('data-notice-level'), 'warning')
    assert.ok(['a', 'b'].includes(await addShotBtn.getAttribute('data-refused') ?? ''), 'add-shot button should show local refusal feedback')
    assert.equal(server.commands.length, sentBefore)

    // Add 2 cameras remotely, then create 2 shots on the SAME current frame (12).
    await remote(page, server, [{
      op: 'add_objects',
      objects: [camera('cam-a', '机位甲', 0, 35), camera('cam-b', '机位乙', 0.5, 85)],
    }])
    await command(page, server, () => bar(page).getByRole('button', { name: '新建分镜', exact: true }).click(), 'shot 1 at frame 12')
    await command(page, server, () => bar(page).getByRole('button', { name: '新建分镜', exact: true }).click(), 'shot 2 at frame 12')
    assert.deepEqual(server.scene.timeline.markers.map((m) => m.frame), [12, 12])
    assert.deepEqual(positions(server), [[12, 8]], 'shot creation has zero keyframe side effects')

    // AC-4: single-row ruler aggregate bookmark (+1) with zero vertical overflow.
    const groupBtn = page.locator('.cc-scene-timeline-shot.is-group[data-group-frame="12"][data-group-count="2"]')
    await groupBtn.waitFor()
    assert.match(await groupBtn.textContent(), /\+1/)
    const rowBox = await page.locator('.cc-dope-shot-row').boundingBox()
    const btnBox = await groupBtn.boundingBox()
    assert.ok(rowBox && btnBox)
    assert.ok(rowBox.height <= 27, `single-row ruler height ${rowBox.height}px <= 27px`)
    assert.ok(btnBox.y >= rowBox.y - 1 && btnBox.y + btnBox.height <= rowBox.y + rowBox.height + 1, 'aggregate bookmark stays within single row')

    // Open in-place shotGroup popover: rebind shot 2 to 机位乙, rename to 特写, add 3rd shot, move 3rd shot inline to frame 30.
    await groupBtn.click()
    const popover = page.getByRole('dialog', { name: '第 12 帧分镜', exact: true })
    await popover.waitFor()
    const row2 = popover.locator('.cc-shot-group-row').nth(1)
    await command(page, server, async () => {
      await row2.getByRole('combobox', { name: '分镜摄像机' }).click()
      await page.getByRole('option', { name: '机位乙' }).click()
    }, 'rebind shot 2 in popover')
    await command(page, server, () => change(row2.getByRole('textbox', { name: '分镜名称' }), '特写'), 'rename shot 2 in popover')
    await row2.locator('.cc-shot-group-select').click()
    await waitFor(async () => /机位乙/.test((await page.locator('.cc-scene-camframe').textContent().catch(() => '')) ?? ''), 'switched to cam-b')

    await command(page, server, () => popover.getByRole('button', { name: '在此帧新建分镜', exact: true }).click(), 'add 3rd shot in popover')
    assert.equal(server.scene.timeline.markers.length, 3)
    const row3 = popover.locator('.cc-shot-group-row').nth(2)
    await command(page, server, () => change(row3.getByRole('spinbutton', { name: /帧号/ }), 30), 'move 3rd shot inline to 30')
    assert.deepEqual(server.scene.timeline.markers.map((m) => m.frame), [12, 12, 30])
    await popover.getByRole('button', { name: '关闭分镜浮层' }).click()
    await popover.waitFor({ state: 'hidden' })

    // AC-3: deleting 机位乙 notifies exact affected shot count (2: 特写@12 + 分镜3@30) and blocks viewing broken shot 特写.
    assert.equal(server.scene.timeline.markers.filter((m) => m.camera_object_id === 'cam-b').length, 2)
    await select(page, '机位乙')
    await editor(page).focus()
    await command(page, server, () => page.keyboard.press('Delete'), 'delete camera B')
    await page.locator('.cc-scene-hint[data-notice-level="warning"]').filter({ hasText: '已删除摄像机，有 2 个分镜需重新绑定机位' }).waitFor()
    await groupBtn.click()
    await popover.waitFor()
    await popover.locator('.cc-shot-group-row').nth(1).locator('.cc-shot-group-select').click()
    await page.locator('.cc-scene-hint[data-notice-level="error"]').filter({ hasText: '该分镜绑定的摄像机已删除或未绑定，请先换绑机位' }).waitFor()
    assert.equal(await page.locator('.cc-scene-status').getAttribute('data-notice-level'), 'error')
    const errColor = parseRGB(await page.locator('.cc-scene-notice-pill.is-error').evaluate((el) => getComputedStyle(el).color))
    assert.ok(errColor && errColor[0] >= 230 && errColor[1] <= 170 && errColor[2] <= 160, `error pill should be vivid red, got ${JSON.stringify(errColor)}`)
    assert.equal(await page.locator('.cc-scene-camframe').isVisible(), false, 'stale camera view cleared')
    await popover.getByRole('button', { name: '关闭分镜浮层' }).click()

    // AC-5: ExportDialog shows broken shot disabled without blocking valid shots, and supports currentFrame mode with frame=12.
    await editor(page).getByRole('button', { name: '导出', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '导出分镜', exact: true })
    await dialog.waitFor()
    assert.equal(await dialog.getByText('机位已删，需换绑').count(), 2)
    const currentFrameTab = dialog.getByRole('tab', { name: '当前帧（第 12 帧）', exact: true })
    await currentFrameTab.click()
    await dialog.getByLabel('线稿').uncheck()
    await dialog.getByRole('button', { name: '导出', exact: true }).click()
    await completeExport(dialog, server, 1)
    assert.deepEqual(server.exports.at(-1).shots.map((s) => [s.camera_object_id, s.frame]), [['cam-a', 12]])

    // AC-7: 409 conflict on set_timeline markers reloads latest shots and hides reapply button.
    const remoteShot = shot('m_remote', '远端镜头', 45, 'cam-a')
    server.beforeCommand = () => {
      server.beforeCommand = null
      server.apply(addShot(server.scene, remoteShot))
    }
    await bar(page).getByRole('button', { name: '新建分镜', exact: true }).click()
    const conflict = page.locator('.cc-scene-conflicts')
    await conflict.waitFor()
    assert.match(await conflict.textContent(), /分镜列表刚被其他人修改/)
    assert.equal(await conflict.getByRole('button', { name: '重新应用我的修改' }).count(), 0)
    await marker(page, '远端镜头').waitFor()
    await conflict.getByRole('button', { name: '放弃', exact: true }).click()
  })
})

async function importXbot(page) {
  const original = readFileSync(new URL('./fixtures/rig/characters/Xbot.glb', import.meta.url))
  const model = await page.evaluate(async (b64) => {
    const { parseImport } = await import('/src/creative-scene/import/parse.ts')
    const { convert } = await import('/src/creative-scene/import/convert.ts')
    const { writeGLB, writtenRig } = await import('/src/creative-scene/import/write.ts')
    const src = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer
    const parsed = await parseImport(src, { draco: () => { throw new Error('Xbot should load without Draco') } })
    const converted = convert(parsed, { centerToFloor: true })
    const { objects, skeleton, detection: { humanoid } } = parsed.rig
    const written = await writeGLB(parsed.scene, Object.values(humanoid).map((id) => objects.get(id)))
    const bytes = new Uint8Array(written.glb)
    let bin = ''
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    return {
      glb: btoa(bin), manifest: written.manifest, rig: writtenRig({ humanoid }, objects, written.nodes),
      joints: skeleton.joints.length, slots: [...converted.slots.keys()],
    }
  }, original.toString('base64'))
  assert.equal(model.manifest.triangles, 49_112)
  assert.equal(model.joints, 67)
  assert.ok(model.rig.humanoid.leftUpperArm)
  return { ...model, glb: Buffer.from(model.glb, 'base64') }
}

const floor = obj('floor', '地面', 'primitive', {
  transform: { ...identity(), position: [0, -0.02, 0] },
  primitive: { builtin: 'box@1', params: { width: 12, height: 0.04, depth: 12 } },
  material_slots: { main: { preset: 'principled@1', params: { color: '#b8b2a8', roughness: 0.7 } } },
})
const mirrorZ = -1.2
const characterZ = 0.45
const mirrorLeftX = -0.9
const mirrorRightX = mirrorLeftX + 2.2
const mirror = obj('mirror', '镜墙', 'primitive', {
  transform: { ...identity(), position: [0, 0, mirrorZ - 0.01] },
  primitive: { builtin: 'box@1', params: { width: 7, height: 2.7, depth: 0.02 } },
  material_slots: { main: { preset: 'principled@1', params: { color: '#ffffff', metalness: 1, roughness: 0.02 } } },
})
const quat = (angle) => [Math.sin(angle / 2), 0, 0, Math.cos(angle / 2)]

function giServer(count, model, moving) {
  const materials = (color) => Object.fromEntries(model.slots.map((slot) => [slot, {
    preset: 'principled@1', params: { color, roughness: 0.6, metalness: 0 },
  }]))
  const characters = Array.from({ length: count }, (_, i) => {
    const at = i - (count - 1) / 2
    const from = moving ? mirrorLeftX : at * 0.9
    const pose = Object.fromEntries([
      ['leftUpperArm', 1], ['rightUpperArm', -1], ['leftUpperLeg', -0.5], ['rightUpperLeg', 0.5],
    ].map(([joint, sign]) => [`pose.${joint}.rotation`, track(
      [0, quat(0.2 * (i + 1) * sign)], [36, quat((0.55 + 0.13 * i) * sign)], [72, quat((-0.4 - 0.07 * i) * sign)],
    )]))
    return obj(`xbot${i}`, `角色 ${i + 1}`, 'model_instance', {
      transform: { ...identity(), position: [from, 0, characterZ] },
      model: { content_revision_id: REV },
      material_slots: materials(moving ? '#e60000' : '#aa7662'),
      animation: moving ? { ...pose, [position]: track([0, [from, 0, characterZ]], [36, [mirrorRightX, 0, characterZ]]) } : pose,
    })
  })
  const view = camera('camera', '镜墙机位', 3.1, 30)
  const yaw = 0.47
  view.transform = { position: [3.1, 1.1, 5.2], rotation: [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)], scale: [1, 1, 1] }
  const scene = defaultScene([floor, mirror, ...characters, view], [shot('start', '镜墙', 0, 'camera')])
  Object.assign(scene.render, { mode: 'lit', engine: 'realtime_gi' })
  scene.timeline.range = { start: 0, end: 72 }
  const server = new MockServer(scene)
  server.models.set(REV, {
    content_id: 'ccnt_xbot_qa', usable: true, generator: { language: 'imported', mount: 'floor' },
    manifest: model.manifest, rig: model.rig, glb: model.glb, name_hint: 'Xbot',
  })
  return server
}

async function prepareGI(page) {
  const adapter = await page.evaluate(async () => {
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' })
    return adapter ? { vendor: adapter.info.vendor, fallback: adapter.info.isFallbackAdapter } : null
  })
  assert.ok(adapter, 'WebGPU adapter is required')
  assert.equal(adapter.fallback, false, 'the benchmark requires a hardware adapter')
  await marker(page, '镜墙').click()
  await page.getByRole('group', { name: '显示模式' }).getByRole('button', { name: '最终渲染', exact: true }).click()
  await clickOption(page, '循环播放')
  await page.waitForFunction(() => window.__sceneGPU?.traceStats?.state === 'ready' &&
    window.__sceneGPU?.probeStats?.drawn && window.__sceneGPU?.viewportSettle > 1 &&
    window.__dope.bytes() > 0 && window.__sceneGPU?.compiling === 0 &&
    window.__sceneGPU.viewportFrames >= window.__sceneGPU.viewportSettle, null, { timeout: 120_000 })
  assert.match(await page.locator('.cc-scene-backend').textContent(), /WebGPU/)
}

async function giMetrics(page) {
  return page.evaluate(() => {
    const { geometryVersion, pending } = window.__sceneGPU.traceStats
    const { bytes, trace, probes, frames, stoppedAt, retrace } = window.__dope
    return { geometry: geometryVersion, pending, bytes: bytes(), trace, probes, frames, stoppedAt, retrace, compiles: window.__sceneGPU.compiles }
  })
}

async function postStopGI(page, geometry) {
  const settledAt = await page.waitForFunction((previous) => {
    const g = window.__sceneGPU
    const s = g.traceStats
    return !!window.__dope.stoppedAt && g.compiling === 0 && s?.state === 'ready' && s.pending === 0 &&
      s.geometryVersion > previous && g.probeStats?.drawn && g.viewportFrames >= g.viewportSettle && performance.now()
  }, geometry, { timeout: 15_000 })
  const { stoppedAt } = await giMetrics(page)
  const elapsed = (await settledAt.jsonValue()) - stoppedAt
  assert.ok(elapsed >= 0 && elapsed < 5000, `stop → GI settled in ${Math.round(elapsed)}ms`)
  return elapsed
}

async function mirrorCapture(page) {
  const reflectedZ = 2 * mirrorZ - characterZ
  // Reflected torso and legs, projected through the actual viewport camera.
  // The oblique camera separates these narrow ROIs from the foreground body.
  const regions = [mirrorLeftX, mirrorRightX].map((x) => [
    [x - 0.19, 0.6, reflectedZ], [x + 0.19, 0.6, reflectedZ],
    [x - 0.19, 1.35, reflectedZ], [x + 0.19, 1.35, reflectedZ],
  ])
  const png = await page.locator('.cc-scene-viewport canvas').screenshot()
  return page.evaluate(async ({ dataUrl, regions }) => {
    const projected = window.__dope.project(regions)
    const img = new Image()
    img.src = dataUrl
    await img.decode()
    const canvas = new OffscreenCanvas(img.width, img.height)
    const ctx = canvas.getContext('2d')
    ctx.drawImage(img, 0, 0)
    return projected.map(([left, top, right, bottom]) => {
      const x0 = Math.max(0, Math.floor((1 + left) * img.width / 2))
      const y0 = Math.max(0, Math.floor((1 - top) * img.height / 2))
      const x1 = Math.min(img.width, Math.ceil((1 + right) * img.width / 2))
      const y1 = Math.min(img.height, Math.ceil((1 - bottom) * img.height / 2))
      if (x1 <= x0 || y1 <= y0) throw new Error('Projected mirror ROI is outside the viewport')
      const { data } = ctx.getImageData(x0, y0, x1 - x0, y1 - y0)
      let red = 0
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] >= 80 && data[i] > 1.35 * Math.max(data[i + 1], data[i + 2])) red++
      }
      return red
    })
  }, { dataUrl: `data:image/png;base64,${png.toString('base64')}`, regions })
}

let xbot
async function xbotFor(browser) {
  if (xbot) return xbot
  const server = new MockServer(defaultScene([cube()], [shot('m1', '起镜', 0)]))
  await withHarness(browser, server, async (page) => { xbot = await importXbot(page) })
  return xbot
}

async function pickRenderedBone(page) {
  await select(page, '角色 1')
  await editor(page).focus()
  await page.keyboard.press('Tab')
  const item = page.locator('.cc-scene-wheel-item[data-mode="pose"]')
  await item.waitFor()
  const { x, y, width, height } = await item.boundingBox()
  await page.mouse.click(x + width / 2, y + height / 2)
  await page.waitForFunction(() => window.__sceneGPU.poseBones?.()?.leftUpperArm)
  const { leftUpperArm, leftLowerArm } = await page.evaluate(() => window.__sceneGPU.poseBones())
  await page.mouse.click(
    leftUpperArm.screen[0] * 0.7 + leftLowerArm.screen[0] * 0.3,
    leftUpperArm.screen[1] * 0.7 + leftLowerArm.screen[1] * 0.3,
  )
  await page.locator('.cc-scene-bones-name').filter({ hasText: /^左上臂$/ }).waitFor()
}

for (const n of [1, 3, 5]) {
  check(`AC-3 Metal WebGPU GI with ${n} animated Xbot characters`, async (browser) => {
    assert.equal(process.platform, 'darwin', 'Metal WebGPU case must run on macOS')
    const server = giServer(n, await xbotFor(browser), false)
    await withHarness(browser, server, async (page) => {
      await prepareGI(page)
      await page.evaluate(() => { window.__dope.frames = [] })
      await play(page).click()
      await pause(page).waitFor()
      const cold = await giMetrics(page)
      assert.ok(cold.bytes > 0 && cold.pending === 0)
      await play(page).waitFor({ timeout: 9000 })
      assert.equal(await frame(page), 72)
      const { frames } = await giMetrics(page)
      const distinct = new Set(frames.map(({ frame }) => frame))
      assert.ok(distinct.size >= 68, `${n} characters: rendered ${distinct.size}/72 distinct frames`)
      const intervals = frames.slice(1).map((sample, i) => sample.at - frames[i].at).sort((a, b) => a - b)
      const p95 = intervals[Math.ceil(0.95 * intervals.length) - 1]
      assert.ok(p95 <= 70, `rendered timeline frame interval P95=${p95.toFixed(1)}ms`)
      for (const sample of frames) {
        assert.equal(sample.bytes, cold.bytes, `static geometry bytes at frame ${sample.frame}`)
        assert.equal(sample.geometry, cold.geometry, `BVH geometry version at frame ${sample.frame}`)
        assert.equal(sample.trace, cold.trace, 'no trace.sync during playback')
        assert.equal(sample.probes, cold.probes, 'no probe stepping during playback')
        assert.equal(sample.compiles, cold.compiles, 'no shader rebuild during playback')
        assert.equal(sample.retrace, 0, 'screen-space reflections during playback')
      }
      for (const sample of frames) {
        assert.equal(sample.pose.length, n, `frame ${sample.frame}: real rendered skins`)
        assert.ok(sample.pose.every(([, finger]) => finger.length >= 16))
      }
      for (let i = 0; i < n; i++) {
        const poses = new Set(frames.map(({ pose }) => JSON.stringify(pose[i][1])))
        assert.ok(poses.size >= 24, `character ${i + 1}: ${poses.size} distinct bone-matrix fingerprints`)
      }
      const elapsed = await postStopGI(page, cold.geometry)
      const settled = await giMetrics(page)
      assert.ok(settled.retrace > 0 && settled.trace > cold.trace && settled.probes > cold.probes)
      console.log(`  ${n} × Xbot: ${distinct.size} frames, P95 ${p95.toFixed(1)}ms, settled ${elapsed.toFixed(0)}ms`)
      await pickRenderedBone(page)
      for (const sample of [frames.find(({ frame }) => frame > 12), frames.find(({ frame }) => frame > 48)]) {
        await goTo(page, sample.frame)
        await page.waitForFunction(({ frame, pose }) => {
          const current = window.__dope.pose
          return current?.frame === frame && !current.playing && JSON.stringify(current.skins) === JSON.stringify(pose)
        }, sample)
      }
      assert.equal(server.commands.length, 0)
    })
  })
}

check('AC-3 Metal WebGPU mirror rejects stale pixels and restores the moved reflection', async (browser) => {
  assert.equal(process.platform, 'darwin', 'Metal mirror case must run on macOS')
  const server = giServer(1, await xbotFor(browser), true)
  await withHarness(browser, server, async (page) => {
    await prepareGI(page)
    const warm = await giMetrics(page)
    assert.ok(warm.retrace > 0)
    const [oldRed] = await mirrorCapture(page)
    assert.ok(oldRed >= 30, `warmed left ROI must detect the original reflected Xbot, got ${oldRed} pixels`)
    await page.evaluate(() => { window.__dope.frames = [] })
    await play(page).click()
    await waitFor(async () => {
      const f = await frame(page)
      return f >= 40 && f <= 66
    }, 'playback reached translated position (>=40f)')
    const mid = await giMetrics(page)
    assert.equal(mid.retrace, 0, 'screen-space reflections active during playback')
    assert.equal(mid.geometry, warm.geometry, 'BVH stayed frozen during playback')
    const [ghost] = await mirrorCapture(page)
    assert.equal(ghost, 0, `mirror-only left ROI has zero stale BVH red pixels during playback, got ${ghost}`)
    await play(page).waitFor({ timeout: 9000 })
    await postStopGI(page, warm.geometry)
    const [left, right] = await mirrorCapture(page)
    assert.equal(left, 0, 'the old reflection stays clear after convergence')
    assert.ok(right >= 30, `reflection restored at new position, got ${right} red pixels`)
    console.log(`  mirror ROI red px: warm=${oldRed}, playing_ghost=${ghost}, settled_old=${left}, settled_new=${right}`)
    assert.equal(server.commands.length, 0)
  })
})

check('AC-4 modal/native Space, layered Escape, gestures, and responsive transport', async (browser) => {
  const s = draftScene()
  s.objects.push(obj('prop', '测试物件', 'group'))
  // More channel rows than fit in the bottom workspace, so vertical wheel motion is observable.
  for (let i = 1; i <= 6; i++) {
    s.objects.push(obj(`channel${i}`, `通道布景 ${i}`, 'group', { animation: { visible: track([10, true]) } }))
  }
  s.timeline.markers.push(shot('far', '远分镜', 350))
  const server = new MockServer(s)
  await withHarness(browser, server, async (page) => {
    await select(page, '测试物件')
    const vpBox = await page.locator('.cc-scene-viewport canvas').boundingBox()
    assert.ok(vpBox)
    await page.mouse.move(vpBox.x + vpBox.width / 2, vpBox.y + vpBox.height / 2)
    await editor(page).focus()
    await page.keyboard.press('KeyG')
    await page.locator('.cc-scene-hint').filter({ hasText: '锁轴' }).waitFor()
    await page.keyboard.press('KeyX')
    await page.keyboard.type('2')
    await command(page, server, () => page.keyboard.press('Space'), 'Space confirms modal move')
    assert.equal(server.object('prop').transform.position[0], 2)
    assert.equal(await page.locator('.cc-scene-playing-pill').isVisible(), false)

    const newShot = bar(page).getByRole('button', { name: '新建分镜' })
    const count = server.scene.timeline.markers.length
    await newShot.focus()
    assert.equal(await newShot.evaluate((el) => el === document.activeElement), true)
    await command(page, server, () => page.keyboard.press('Space'), 'native Space creates a shot')
    assert.equal(server.scene.timeline.markers.length, count + 1)
    assert.equal(await page.locator('.cc-scene-playing-pill').isVisible(), false)

    await goTo(page, 30)
    await play(page).click()
    await pause(page).waitFor()
    await page.keyboard.press('Space')
    await play(page).waitFor()
    const halted = await frame(page)
    await page.waitForTimeout(120)
    assert.equal(await frame(page), halted, 'Space pauses once with the play button focused')

    const selected = key(page, BOX, position, 30)
    await selected.click()
    assert.equal(await selected.getAttribute('aria-selected'), 'true')
    await page.keyboard.press('Space')
    await pause(page).waitFor()
    await page.keyboard.press('Escape')
    await play(page).waitFor()
    assert.equal(await selected.getAttribute('aria-selected'), 'true')
    await page.keyboard.press('Escape')
    assert.equal(await selected.getAttribute('aria-selected'), 'false')
    assert.equal(await page.evaluate(() => window.__closed), undefined)

    await goTo(page, 30)
    if (await page.locator('.cc-scene-camframe').isVisible()) {
      await editor(page).focus()
      await page.keyboard.press('Digit0')
      await page.locator('.cc-scene-camframe').waitFor({ state: 'hidden' })
    }
    await page.waitForFunction(() => !!window.__dope.camera)
    let prevCam = null
    await waitFor(async () => {
      const cur = await page.evaluate(() => window.__dope.camera)
      const still = prevCam !== null && JSON.stringify(cur) === JSON.stringify(prevCam)
      prevCam = cur
      if (!still) await page.waitForTimeout(80)
      return still
    }, 'free camera settled after exiting camera view')
    await page.evaluate(() => {
      window.__dope.navigationEvents = 0
      const canvas = document.querySelector('.cc-scene-editor canvas')
      for (const name of ['wheel', 'gesturestart', 'gesturechange']) {
        canvas.addEventListener(name, () => { window.__dope.navigationEvents++ })
      }
    })
    const cameraBefore = await page.evaluate(() => window.__dope.camera)
    const exerciseGesture = (kind) => lanes(page).evaluate(async (el, kind) => {
      const bounds = el.getBoundingClientRect()
      const clientX = bounds.left + bounds.width / 3
      const size = () => Number.parseFloat(el.querySelector('.cc-dope-lane-canvas').style.width)
      const before = { left: el.scrollLeft, top: el.scrollTop, size: size() }
      const shared = { bubbles: true, cancelable: true, clientX }
      if (kind === 'scroll') {
        el.dispatchEvent(new WheelEvent('wheel', { ...shared, deltaX: 200, deltaY: 30 }))
      } else if (kind === 'pinch') {
        el.dispatchEvent(new WheelEvent('wheel', { ...shared, deltaY: -22, ctrlKey: true }))
      } else {
        const fire = (type, scale) => el.dispatchEvent(Object.assign(new Event(type, shared), { scale, clientX }))
        fire('gesturestart', 1)
        fire('gesturechange', 1.1)
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        fire('gesturechange', 1.2)
        fire('gestureend', 1.2)
      }
      // React commits the zoom and synchronizes ruler and lanes on layout.
      return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() =>
        resolve({ before, after: { left: el.scrollLeft, top: el.scrollTop, size: size() }, offset: clientX - bounds.left }))))
    }, kind)
    const scrolled = await exerciseGesture('scroll')
    assert.ok(scrolled.after.left > scrolled.before.left)
    assert.ok(scrolled.after.top > scrolled.before.top)
    for (const kind of ['pinch', 'Safari gesture']) {
      const { before, after, offset } = await exerciseGesture(kind)
      assert.ok(after.size > before.size, kind)
      if (kind === 'Safari gesture') assert.ok(Math.abs(after.size / before.size - 1.2) < 0.001)
      assert.ok(Math.abs((before.left + offset) * (after.size / before.size) - (after.left + offset)) <= 2, 'pinch keeps the frame under the pointer')
    }
    await page.evaluate(() => window.__sceneGPU.invalidateViewport?.())
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    assert.deepEqual(await page.evaluate(() => window.__dope.camera), cameraBefore, 'timeline gestures do not move the 3D camera')
    assert.equal(await page.evaluate(() => window.__dope.navigationEvents), 0)

    for (const [width, height] of [[1440, 900], [1280, 800], [1100, 800], [980, 768]]) {
      await page.setViewportSize({ width, height })
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      const b = await bar(page).evaluate((el) => ({ scroll: el.scrollWidth, width: el.clientWidth }))
      assert.ok(b.scroll <= b.width + 1, `${width}×${height}: bar ${b.width}px, scroll width ${b.scroll}px`)
      const transport = await bar(page).boundingBox()
      assert.ok(transport)
      for (const name of ['上一分镜', '开始播放', '下一分镜', '新建分镜']) {
        const button = await bar(page).getByRole('button', { name, exact: true }).boundingBox()
        assert.ok(button && button.x >= transport.x - 1 && button.x + button.width <= transport.x + transport.width + 1, `${width}px: ${name} fits`)
      }
    }
    await page.getByRole('button', { name: '折叠底部工作区' }).click()
    const compact = page.locator('.cc-scene-compact-playback')
    await compact.waitFor()
    assert.equal(await bar(page).isVisible(), false)
    const height = await compact.evaluate((el) => el.closest('.cc-scene-bottom-header').getBoundingClientRect().height)
    assert.ok(height >= 34 && height <= 36, `compact bar height ${height}px`)
    await compact.getByRole('button', { name: '开始播放' }).click()
    await compact.getByRole('button', { name: '暂停播放' }).waitFor()
    await compact.getByRole('button', { name: '暂停播放' }).click()
    await compact.getByRole('button', { name: '开始播放' }).waitFor()
    const compactFrame = compact.locator('span').last()
    const at = Number((await compactFrame.textContent()).match(/\d+/)?.[0])
    const next = adjacentKeyFrame(server.scene, at, 1)
    assert.ok(next !== null)
    await compact.getByRole('button', { name: '下一关键帧' }).click()
    assert.equal(await compactFrame.textContent(), `第 ${next} 帧`)
    assert.equal(server.commands.length, 2, 'only the modal move and shot creation save')
  })
})

check('Regression moving or duplicating keys captures Delete and Backspace', async (browser) => {
  const server = new MockServer(draftScene())
  await withHarness(browser, server, async (page) => {
    await select(page, '主体')
    await goTo(page, 30)
    const selected = key(page, BOX, position, 30)
    for (const shortcut of ['KeyG', 'Shift+KeyD']) {
      await selected.click()
      await movePointer(page, selected, 2, { shortcut })
      await page.locator('.cc-dope-drag-hint').waitFor()
      for (const destructive of ['Delete', 'Backspace', 'KeyX']) await page.keyboard.press(destructive)
      await page.locator('.cc-dope-drag-hint').waitFor()
      assert.ok(await page.getByRole('treeitem', { name: '主体' }).isVisible())
      await page.keyboard.press('Escape')
      await page.locator('.cc-dope-drag-hint').waitFor({ state: 'hidden' })
    }
    assert.deepEqual(server.commands, [])
    assert.ok(server.object(BOX))
  })
})

check('Regression export waits for an in-flight status-bar commit and aborts on 413', async (browser) => {
  const server = new MockServer(draftScene())
  await withHarness(browser, server, async (page) => {
    await goTo(page, 38)
    await change(await exposureInput(page), 0.5)
    server.rejectFrame = 38
    let release
    const held = new Promise((resolve) => { release = resolve })
    let arrived = false
    server.beforeCommand = () => { arrived = true; return held }
    try {
      await draftPill(page).click()
      await page.getByRole('button', { name: '记录全部', exact: true }).click()
      await waitFor(() => arrived, 'draft commit request is held')
      await draftPill(page).waitFor({ state: 'hidden' })
      await editor(page).getByRole('button', { name: '导出', exact: true }).click()
      const dialog = page.getByRole('dialog', { name: '导出分镜', exact: true })
      await dialog.getByRole('button', { name: '导出', exact: true }).click()
      await dialog.getByText('等待关键帧保存…', { exact: true }).waitFor()
      const reads = server.reads
      assert.equal(server.exports.length, 0)
      assert.equal(server.uploads.size, 0)
      release()
      await dialog.getByText(limitMessage, { exact: false }).waitFor()
      await draftPill(page).waitFor()
      assert.deepEqual(server.commands.map(({ status }) => status), [413])
      // SceneSession.reject() triggers at most one state refresh read; export must never run readScene/openShooter.
      assert.ok(server.reads <= reads + 1, `expected no export snapshot read beyond reject refresh (reads=${server.reads}, before=${reads})`)
      assert.equal(server.exports.length, 0)
      assert.equal(server.uploads.size, 0)
    } finally {
      release()
    }
  })
})

check('Regression I and the orange property diamond both recover their draft on 413', async (browser) => {
  const server = new MockServer(draftScene())
  await withHarness(browser, server, async (page) => {
    await goTo(page, 38)
    const input = await exposureInput(page)
    await change(input, 0.5)
    server.rejectFrame = 38
    for (const action of [
      async () => { await editor(page).focus(); await page.keyboard.press('KeyI') },
      () => keyed(page, exposure).locator('.cc-scene-key-diamond').click(),
    ]) {
      const sent = server.commands.length
      await action()
      await waitFor(() => server.commands.length === sent + 1, 'key command is rejected')
      assert.equal(server.commands.at(-1).status, 413)
      await saved(page)
      await draftPill(page).waitFor()
      assert.equal(await keyed(page, exposure).getAttribute('data-key'), 'changed')
      assert.equal(await input.inputValue(), '0.5')
    }
    assert.ok(!server.scene.animation[exposure].keys.some(({ frame }) => frame === 38))
  })
})

check('Regression real undo and redo shortcuts interleave drafts and stored edits in order', async (browser) => {
  const server = new MockServer(draftScene())
  await withHarness(browser, server, async (page) => {
    await select(page, '主体')
    await tab(page, '物件属性')
    await goTo(page, 38)
    await change(axis(page, position), 7)
    const undo = async () => { await editor(page).focus(); await page.keyboard.press(`${mod}+KeyZ`) }
    const redo = async () => { await editor(page).focus(); await page.keyboard.press(`${mod}+Shift+KeyZ`) }
    let release
    const held = new Promise((resolve) => { release = resolve })
    let arrived = false
    server.beforeCommand = () => { arrived = true; return held }
    try {
      await change(axis(page, scale), 2)
      await waitFor(() => arrived, 'base scale save is in flight')
      await undo()
      assert.match(await page.locator('.cc-scene-hint').textContent(), /正在保存，保存后撤销/)
      assert.equal(await axis(page, position).inputValue(), '7')
    } finally {
      server.beforeCommand = null
      release()
    }
    await waitFor(() => server.commands.length === 2, 'deferred restore request')
    await saved(page)
    assert.equal(server.object(BOX).transform.scale[0], 1)
    await undo()
    await draftPill(page).waitFor({ state: 'hidden' })
    assert.equal(server.commands.length, 2)
    await redo()
    await draftPill(page).waitFor()
    assert.equal(await axis(page, position).inputValue(), '7')
    await command(page, server, redo, 'redo of stored scale follows draft redo')
    assert.equal(server.object(BOX).transform.scale[0], 2)
    await command(page, server, undo, 'undo of stored scale')
    await change(axis(page, position), 9)
    await redo()
    assert.equal(server.commands.length, 4, 'new local edit clears server redo')
    assert.equal(await axis(page, position).inputValue(), '9')
  })
})

check('Regression current and stashed draft banners fit four widths and expose correct disabled reasons', async (browser) => {
  const server = new MockServer(draftScene())
  await withHarness(browser, server, async (page) => {
    await goTo(page, 30)
    await change(await lightInput(page), 620)
    await goTo(page, 38)
    await change(await exposureInput(page), 0.5)
    const banner = page.locator('.cc-dope-draft-banner')
    const measure = () => banner.evaluate((el) => {
      const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
      const rgba = (css) => {
        ctx.clearRect(0, 0, 1, 1)
        ctx.fillStyle = css
        ctx.fillRect(0, 0, 1, 1)
        return Array.from(ctx.getImageData(0, 0, 1, 1).data)
      }
      const luminance = (rgb) => rgb.slice(0, 3).map((channel) => channel / 255)
        .map((channel) => channel < 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
        .reduce((total, channel, i) => total + channel * [0.2126, 0.7152, 0.0722][i], 0)
      const contrast = (node) => {
        const style = getComputedStyle(node)
        const foreground = luminance(rgba(style.color))
        const background = luminance(rgba(style.backgroundColor === 'rgba(0, 0, 0, 0)' ? getComputedStyle(el).backgroundColor : style.backgroundColor))
        return (Math.max(foreground, background) + .05) / (Math.min(foreground, background) + .05)
      }
      const rect = el.getBoundingClientRect()
      const section = el.closest('.cc-scene-timeline').getBoundingClientRect()
      return {
        inside: rect.x >= section.x - 1 && rect.right <= section.right + 1 && el.scrollWidth <= el.clientWidth + 1,
        textContrast: contrast(el),
        buttons: [...el.querySelectorAll('button')].map((button) => {
          const bounds = button.getBoundingClientRect()
          return {
            inside: bounds.x >= rect.x && bounds.right <= rect.right && bounds.y >= rect.y && bounds.bottom <= rect.bottom,
            contrast: contrast(button), disabled: button.disabled, title: button.title,
          }
        }),
      }
    })
    for (const width of [1440, 1280, 1100, 980]) {
      await page.setViewportSize({ width, height: 900 })
      // A clean current-frame control and an unrelated stashed draft.
      await goTo(page, 38)
      assert.match(await banner.textContent(), /第 38 帧有 1 项.*记录本帧.*另有 1 帧暂存/)
      const fit = await measure()
      assert.ok(fit.inside && fit.textContrast >= 4.5, JSON.stringify({ width, fit }))
      assert.ok(fit.buttons.every(({ inside, contrast, disabled }) => inside && contrast >= 4.5 && !disabled))
      const commit = banner.getByRole('button', { name: '记录本帧', exact: true })
      await banner.getByRole('button', { name: '放弃本帧' }).focus()
      await page.keyboard.press('Shift+Tab')
      assert.equal(await commit.evaluate((el) => el === document.activeElement), true)
      await page.keyboard.press('Tab')
      assert.equal(await banner.getByRole('button', { name: '放弃本帧' }).evaluate((el) => el === document.activeElement), true)
    }
    await remote(page, server, retype('directional'))
    for (const width of [1440, 1280, 1100, 980]) {
      await page.setViewportSize({ width, height: 900 })
      await goTo(page, 30)
      const block = await measure()
      assert.ok(block.inside && block.buttons.every(({ inside }) => inside))
      assert.deepEqual(block.buttons.find(({ disabled }) => disabled)?.title, '灯型已变更，请前往对应帧重新设置强度')
      await goTo(page, 41)
      assert.equal(await banner.getByRole('button', { name: '记录暂存' }).getAttribute('title'), '灯型已变更，请前往对应帧重新设置强度')
    }
  })
})

check('AC-3 oversized wireframe skins animate on the GPU and restore static edges after stop', async (browser) => {
  const server = giServer(1, await xbotFor(browser), false)
  await withHarness(browser, server, async (page) => {
    await marker(page, '镜墙').click()
    await page.evaluate(() => {
      window.__sceneGPU.refitTriangles = 0
      window.__dope.frames = []
    })
    await page.getByRole('group', { name: '显示模式' }).getByRole('button', { name: '线框', exact: true }).click()
    await page.waitForFunction(() => window.__dope.skinMaterials?.length === 1 && window.__dope.skinMaterials[0][2] === false)
    await play(page).click()
    await pause(page).waitFor()
    await page.waitForFunction(() => new Set(
      window.__dope.frames.filter(({ skinMaterials }) => skinMaterials?.[0]?.[1]).map(({ pose }) => JSON.stringify(pose)),
    ).size >= 5)
    const samples = await page.evaluate(() => window.__dope.frames.filter(({ skinMaterials }) => skinMaterials?.[0]?.[1]))
    assert.ok(samples.every(({ skinMaterials }) => skinMaterials[0][2]))
    assert.ok(new Set(samples.map(({ pose }) => JSON.stringify(pose))).size >= 5)
    await pause(page).click()
    await page.waitForFunction(() => !window.__dope.pose?.playing && window.__dope.skinMaterials?.[0]?.[2] === false)
    await pickRenderedBone(page)
    assert.deepEqual(server.commands, [])
  })
})

let browser
let fixtureCreated = false
let passed = 0
const selectedCases = cases.filter(({ name }) => filter.test(name))
assert.ok(selectedCases.length, 'DOPE_SHEET_CASE matches at least one case')
try {
  const file = await open(fixture, 'wx')
  fixtureCreated = true
  try {
    await file.writeFile(fixtureHtml)
  } finally {
    await file.close()
  }
  browser = await chromium.launch({ headless: true, args: process.platform === 'darwin' ? metal : [] })
  for (const { name, run } of selectedCases) {
    try {
      await run(browser)
      passed++
      console.log(`PASS ${name}`)
    } catch (error) {
      console.error(`FAIL ${name}\n${error.stack ?? error}`)
    }
  }
} finally {
  try {
    await browser?.close()
  } finally {
    if (fixtureCreated) await unlink(fixture)
  }
}
console.log(`\nSUMMARY: ${passed}/${selectedCases.length} passed`)
if (passed !== selectedCases.length) process.exitCode = 1
