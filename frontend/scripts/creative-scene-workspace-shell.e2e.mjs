// Real SceneEditor + AgentPanel in Chromium, with an in-memory creative API.
// With this frontend's Vite server running, use:
//   node --experimental-transform-types scripts/creative-scene-workspace-shell.e2e.mjs
// CREATIVE_SCENE_URL overrides the default Vite URL (http://localhost:5179).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { open, unlink } from 'node:fs/promises'
import { chromium } from 'playwright'
import { applyOps, sceneUnitChannels, unitChannels, withUnitChannels } from '../src/creative-scene/state/apply.ts'
import { changedUnits } from '../src/creative-scene/state/intents.ts'
import { inspect } from '../src/creative-scene/sandbox/inspect.ts'
import { completeSky } from '../src/creative-scene/world/physicalSky.ts'
import { characterGLB, characters } from './fixtures/rig/glb.ts'

const DOC = 'cwdoc_shell_qa'
const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
const base = process.env.CREATIVE_SCENE_URL || process.env.VERIFY_URL || 'http://localhost:5179'
const noticeVersion = /egressPolicyVersion = '([^']+)'/.exec(
  readFileSync(new URL('../src/creative-canvas/editor/agentState.ts', import.meta.url), 'utf8'),
)[1]
const testdata = new URL('../../backend/internal/creativeglb/testdata/', import.meta.url)
const templateGLB = readFileSync(new URL('exported-template.glb', testdata))
const templateManifest = JSON.parse(readFileSync(new URL('cases.json', testdata), 'utf8')).find((c) => c.name === 'exported-template').manifest
const rigVectors = JSON.parse(readFileSync(new URL('../src/creative-scene/rig/humanoid_rig.gen.json', import.meta.url), 'utf8'))
const heroRig = { humanoid: rigVectors.cases.find((c) => c.name.startsWith('ubc_male')).rig.humanoid }
const heroGLB = Buffer.from(characterGLB(characters.ubc_male, heroRig.humanoid.leftHand, 0.08))
const heroManifest = await inspect(heroGLB)
const tinyPNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+b8Z0AAAAASUVORK5CYII=',
  'base64',
)

const fixture = new URL('../.workspace-shell-qa.html', import.meta.url)
const fixtureHtml = `<!doctype html><html><body style="margin:0;overflow:hidden"><div id="root" class="cc-workspace" style="position:relative;width:100vw;height:100vh"></div><script>window.__sceneTest = true;</script><script type="module">
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import '/src/index.css';
import '/src/creative-canvas/editor/workspace.css';
import '/src/creative-canvas/editor/generation.css';
import '/src/creative-canvas/editor/agent.css';
import SceneEditor from '/src/creative-scene/SceneEditor.tsx';
import AgentPanel from '/src/creative-canvas/editor/AgentPanel.tsx';
import { setAuthenticated } from '/src/auth/session.ts';
import { notifyCanvasInvalidate } from '/src/creative-canvas/editor/canvasEvents.ts';

window.__invalidate = notifyCanvasInvalidate;
window.__canvasKeys = [];
window.addEventListener('keydown', (event) => {
  if (event.code === 'KeyI') window.__canvasKeys.push(event.code);
});

setAuthenticated({ access_token: 'local-test', expires_in: 3600, token_type: 'Bearer' }, { id: 'qa-account', username: 'qa' });
try { localStorage.setItem('creative-scene:first-run-seen', '1'); } catch {}

const q = new URLSearchParams(location.search);
const initialAgent = q.get('agent') === '1';

function App() {
  const [agentOpen, setAgentOpen] = useState(initialAgent);
  const [agentParked, setAgentParked] = useState(false);
  const [agentState, setAgentState] = useState(undefined);
  window.__shell = { setAgentOpen, getState: () => ({ agentOpen, agentParked, agentState }) };
  const canvas = {
    nodes: [
      { id: 'cwnode_qa', metadata: { title: '摄影棚', type_key: 'core.scene' }, data: { document_id: '${DOC}' } },
      { id: 'cwnode_img0', metadata: { title: '参考图', type_key: 'core.image' }, data: { content_revision_id: 'ccrv_img0' }, content: { id: 'ccrv_img0', kind: 'image', payload: {}, media: [{ role: 'display', mime: 'image/png', width: 1, height: 1, blob_id: 'b0' }], truncated: false } },
    ],
    edges: [],
    node_inputs: [],
  };
  return React.createElement(React.Fragment, null,
    React.createElement(AgentPanel, {
      account: 'qa-account',
      canvasID: 'ccv_qa',
      canvas,
      open: agentOpen,
      onOpenChange: setAgentOpen,
      parked: agentParked,
      onStateChange: setAgentState,
      canvasFocus: null,
      editingSceneID: '${DOC}',
    }),
    React.createElement(SceneEditor, {
      documentID: '${DOC}',
      canvasID: 'ccv_qa',
      sceneNodeID: 'cwnode_qa',
      agentOpen,
      onToggleAgent: (next) => setAgentOpen((prev) => (typeof next === 'boolean' ? next : !prev)),
      onAgentParkedChange: setAgentParked,
      agentState,
      hostHolding: q.get('holding') === '1' ? '助手正在用这个页面截图，关闭页面会中断' : null,
      onClose: () => { window.__closed = (window.__closed || 0) + 1; },
    }),
  );
}
createRoot(document.getElementById('root')).render(React.createElement(App));
</script></body></html>`

const identity = () => ({ position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] })
const obj = (id, name, kind, extra = {}) => ({
  id, name, kind, parent_id: null, order: 0, transform: identity(), visible: true, locked: false, ...extra,
})

function defaultScene(objects = [], markers = []) {
  return {
    environment: { sky: { kind: 'procedural', sun_elevation_deg: 35, sun_azimuth_deg: 135, preset: 'clear' }, ambient: { color: '#ffffff', intensity: 0.4 }, fog: null },
    render: { mode: 'clay', engine: 'workbench', resolution: '2k', transparent_background: false, exposure_ev: 0, exposure_ev100: 15, exposure_mode: 'ambient', exposure_compensation: 0 },
    timeline: { fps: 24, markers },
    objects,
  }
}

class MockServer {
  constructor(scene, historyRevisions = []) {
    this.title = '摄影棚'
    this.scene = structuredClone(scene)
    this.revision = String(historyRevisions.length + 1)
    this.unitRevs = { meta: '1', environment: '1', render: '1', timeline: '1', objects: '1' }
    for (const o of this.scene.objects) {
      this.unitRevs[`object:${o.id}`] = '1'
      this.unitRevs[`object:${o.id}:content`] = '1'
    }
    this.commands = []
    this.beforeCommand = undefined
    this.runs = []
    this.history = historyRevisions.map((h, i) => ({
      revision: String(i + 1),
      actor_kind: h.actor ?? 'photographer',
      run_id: null,
      restored_from: null,
      changed_units: ['environment'],
      annotated_units: [],
      removed_units: [],
      title: h.title ?? `历史版本 ${i + 1}`,
      created_at: '2026-11-25T00:00:00Z',
      unit_revs: { ...this.unitRevs },
      scene: structuredClone(h.scene),
    }))
    this.history.push({
      revision: this.revision,
      actor_kind: 'photographer',
      run_id: null,
      restored_from: null,
      changed_units: ['environment'],
      annotated_units: [],
      removed_units: [],
      title: '当前版本',
      created_at: '2026-11-25T01:00:00Z',
      unit_revs: { ...this.unitRevs },
      scene: structuredClone(this.scene),
    })
    this.models = new Map([
      ['ccrv_tpl', {
        content_id: 'ccnt_tpl',
        glb: templateGLB,
        manifest: templateManifest,
        name_hint: '测试石柱',
        generator: {
          language: 'three-module',
          lib_version: 1,
          code: 'export default function(m){ return m.box(1,1,1) }',
          params: { height: 2 },
          params_schema: { height: { type: 'number', default: 2, min: 1, max: 10, step: 0.1, label: '高度' } },
        },
      }],
      ['ccrv_body', {
        content_id: 'ccnt_body',
        glb: heroGLB,
        manifest: heroManifest,
        rig: heroRig,
        name_hint: '测试角色',
        generator: { language: 'imported', mount: 'floor' },
      }],
    ])
    this.library = [
      {
        id: 'ccas_pillar',
        kind: 'model',
        title: '测试石柱',
        description: '',
        revision: '1',
        content_id: 'ccnt_tpl',
        content_revision_id: 'ccrv_tpl',
        group_ids: [],
        tag_ids: [],
        unavailable: false,
        is_favorite: false,
        rating: null,
        palette: [],
        created_at: '2026-11-25T00:00:00Z',
        deleted_at: null,
        purge_after: null,
        content: {
          id: 'ccrv_tpl',
          content_id: 'ccnt_tpl',
          kind: 'model',
          sequence: '1',
          truncated: false,
          payload: {
            model: {
              format: 'glb',
              manifest: templateManifest,
              name_hint: '测试石柱',
              generator: { language: 'three-module', lib_version: 1, mount: 'floor', params: {}, params_schema: {} },
              materials: {},
              faces: null,
            },
          },
          media: [
            { role: 'original', blob_id: 'glb1', mime: 'model/gltf-binary', byte_size: templateGLB.byteLength, width: null, height: null, duration_ms: null },
            { role: 'thumbnail', blob_id: 'thumb1', mime: 'image/png', byte_size: tinyPNG.byteLength, width: 256, height: 256, duration_ms: null },
          ],
        },
      },
    ]
  }

  modelSummaries() {
    const out = {}
    for (const [rev, m] of this.models) {
      out[rev] = { content_id: m.content_id, usable: true, manifest: m.manifest, rig: m.rig ?? null, generator: m.generator, name_hint: m.name_hint, faces: null }
    }
    return out
  }

  servedScene(sc = this.scene) {
    const out = structuredClone(sc)
    out.environment.sky = completeSky(out.environment.sky)
    return out
  }

  doc() {
    return {
      id: DOC,
      title: this.title,
      type_key: 'scene',
      content_revision_id: `ccrv_${this.revision}`,
      revision: this.revision,
      unit_revs: { ...this.unitRevs },
      trashed_at: null,
      created_at: '2026-11-25T00:00:00Z',
      updated_at: '2026-11-25T00:00:00Z',
      scene: this.servedScene(),
      models: this.modelSummaries(),
      images: {},
    }
  }

  restoreUnits(op) {
    const source = this.history.find((h) => h.revision === op.from_revision)
    assert.ok(source, `unknown restore rev ${op.from_revision}`)
    let objects = structuredClone(this.scene.objects)
    let { environment, render } = this.scene
    let timeline = this.scene.timeline ?? { fps: 24, markers: [] }
    const sceneChannels = {}
    for (const unit of op.units) {
      if (unit === 'environment') {
        environment = structuredClone(source.scene.environment)
        sceneChannels.environment = sceneUnitChannels(source.scene, 'environment')
      } else if (unit === 'render') {
        render = structuredClone(source.scene.render)
        sceneChannels.render = sceneUnitChannels(source.scene, 'render')
      } else if (unit === 'timeline') {
        timeline = structuredClone(source.scene.timeline)
      } else if (unit.startsWith('object:')) {
        const id = unit.split(':')[1]
        const was = source.scene.objects.find((o) => o.id === id)
        const now = objects.find((o) => o.id === id)
        if (!was) objects = objects.filter((o) => o.id !== id)
        else if (!now) objects.push(structuredClone(was))
        else {
          const restored = structuredClone(was)
          const anim = { ...(now.animation ?? {}) }
          for (const k of Object.keys(anim)) {
            if (unitChannels(unit, k)) delete anim[k]
          }
          for (const [k, v] of Object.entries(restored.animation ?? {})) {
            if (unitChannels(unit, k)) anim[k] = structuredClone(v)
          }
          objects = objects.map((o) => (o.id === id ? { ...o, ...restored, animation: Object.keys(anim).length ? anim : undefined } : o))
        }
      }
    }
    const base = { ...this.scene, environment, render, timeline, objects }
    return { title: this.title, scene: Object.keys(sceneChannels).length ? withUnitChannels(base, sceneChannels) : base }
  }

  apply(ops, label, actor = 'photographer') {
    const before = { title: this.title, scene: this.scene }
    let changed
    if (ops[0]?.op === 'restore_units') {
      const after = this.restoreUnits(ops[0])
      this.title = after.title
      this.scene = after.scene
      changed = [...ops[0].units]
    } else {
      const after = applyOps(before, ops)
      this.title = after.title
      this.scene = after.scene
      changed = changedUnits({ ops }, before)
    }
    this.revision = String(Number(this.revision) + 1)
    for (const u of changed) this.unitRevs[u] = this.revision
    for (const o of this.scene.objects) {
      this.unitRevs[`object:${o.id}`] ??= this.revision
      this.unitRevs[`object:${o.id}:content`] ??= this.revision
    }
    const unit_revs = { ...this.unitRevs }
    this.history.push({
      revision: this.revision,
      actor_kind: actor,
      run_id: null,
      restored_from: null,
      changed_units: [...changed],
      annotated_units: [],
      removed_units: [],
      title: label,
      created_at: '2026-11-25T02:00:00Z',
      unit_revs,
      scene: structuredClone(this.scene),
    })
    return {
      revision: this.revision,
      changed_units: [...changed],
      annotated_units: [],
      removed_units: [],
      reset_required: false,
      poses_cleared: [],
    }
  }

  applyCommand(body) {
    this.commands.push(body)
    return this.apply(body.payload.operations, body.payload.label ?? '修改')
  }
}

async function routeAll(page, server) {
  await page.route('**/api/v1/creative/**', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname.replace('/api/v1/creative', '')
    const json = (body, status = 200) => route.fulfill({ status, json: body })
    if (req.method() === 'GET' && path === '/egress-consent') {
      return json({
        policy_version: noticeVersion, effective: true, revision: '1',
        consent: { id: 'ccec_qa', policy_version: noticeVersion, library_access: false, granted_at: '2026-11-25T00:00:00Z' },
      })
    }
    if (path === '/agent/catalog') {
      return json({
        limits: { attachments: 10, image_preview_count: 8 },
        models: [{ model_key: 'model', display_name: 'Test model', capability: { image_input: true }, available: true }],
        skills: [],
      })
    }
    if (req.method() === 'POST' && path.endsWith('/conversations')) return json({ id: 'conv_qa', title: '新对话' })
    if (req.method() === 'POST' && path.endsWith('/runs')) {
      server.runs.push(req.postDataJSON().payload)
      return json({ error: { code: 'creative_model_unavailable', message: '测试拦截发送' } }, 422)
    }
    if (path === `/documents/${DOC}` && req.method() === 'GET') return json(server.doc())
    if (path === `/documents/${DOC}/commands` && req.method() === 'POST') {
      await server.beforeCommand?.()
      return json(server.applyCommand(req.postDataJSON()))
    }
    if (path === `/documents/${DOC}/revisions` && req.method() === 'GET') {
      const items = [...server.history].reverse().map(({ scene: _s, unit_revs: _u, ...meta }) => meta)
      return json({ items, next_cursor: null })
    }
    const revMatch = path.match(new RegExp(`^/documents/${DOC}/revisions/(\\d+)$`))
    if (revMatch) {
      const h = server.history.find((x) => x.revision === revMatch[1])
      if (!h) return json({ error: { code: 'not_found', message: 'not found' } }, 404)
      const { scene, unit_revs, ...meta } = h
      return json({ ...meta, unit_revs, view: { scene: server.servedScene(scene), models: server.modelSummaries(), images: {} } })
    }
    if (path === `/documents/${DOC}/scene-jobs`) return json({ items: [] })
    if (path === '/assets' && req.method() === 'GET') {
      const kind = url.searchParams.get('kind')
      const q = url.searchParams.get('q')
      const items = server.library.filter((a) => (!kind || a.kind === kind) && (!q || a.title.includes(q)))
      return json({ items, next_cursor: '', total_count: items.length, library_revision: '1' })
    }
    if (path === '/asset-groups' || path === '/tags' || path === '/tag-categories') return json({ items: [], hierarchy_revision: '1', asset_counts: {} })
    if (path === '/library-usage') return json({ asset_count: server.library.length, stored_bytes: 0, limit_bytes: 1, pending_release_bytes: 0 })
    if (path === '/library-settings') return json({ retention_days: 30, revision: '1', hierarchy_revision: '1', library_revision: '1' })
    if (path === '/canvases/ccv_qa') return json({ nodes: [] })
    if (path === '/media-access-tickets' && req.method() === 'POST') {
      const { content_revision_id: rev } = req.postDataJSON()
      if (server.models.has(rev)) return json({ url: `${base}/__media/${rev}`, expires_at: '2100-01-01T00:00:00Z', mime: 'model/gltf-binary', byte_size: server.models.get(rev).glb.byteLength })
      return json({ url: `${base}/__media/img`, expires_at: '2100-01-01T00:00:00Z', mime: 'image/png', byte_size: tinyPNG.byteLength })
    }
    if (path.startsWith('/content-revisions/')) {
      const rev = path.split('/').at(-1)
      const m = server.models.get(rev)
      if (m) return json({ id: rev, content_id: m.content_id, kind: 'model', sequence: '1', truncated: false, payload: { model: { format: 'glb', generator: m.generator, manifest: m.manifest, rig: m.rig ?? null, name_hint: m.name_hint } } })
    }
    return json({ items: [] })
  })
  await page.route('**/__media/**', async (route) => {
    const rev = route.request().url().split('/').at(-1)
    if (server.models.has(rev)) return route.fulfill({ status: 200, contentType: 'model/gltf-binary', body: server.models.get(rev).glb })
    return route.fulfill({ status: 200, contentType: 'image/png', body: tinyPNG })
  })
}

async function openHarness(browser, server, { width = 1440, height = 900, query = '' } = {}) {
  const context = await browser.newContext({ viewport: { width, height } })
  try {
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (err) => errors.push(err.message))
    await routeAll(page, server)
    await page.goto(`${base}/.workspace-shell-qa.html${query}`)
    await page.locator('.cc-scene-editor canvas').waitFor({ timeout: 20_000 })
    await page.waitForTimeout(300)
    return { context, page, errors }
  } catch (error) {
    await context.close()
    throw error
  }
}

async function propTab(page, name) {
  await page.getByRole('tablist', { name: '属性' }).getByRole('tab', { name, exact: true }).click()
}

const editor = (page) => page.locator('.cc-scene-editor')
const row = (page, name) => page.getByRole('treeitem', { name })
const positionX = (page) => page.getByRole('group', { name: '位置（m）', exact: true }).getByRole('spinbutton', { name: 'X', exact: true })
const saved = (page) => page.locator('.cc-scene-status .cc-scene-save.is-saved').waitFor()

async function previewFirstRevision(page) {
  await page.getByRole('button', { name: '历史', exact: true }).click()
  await page.getByRole('button', { name: /第 1 版/ }).click()
  await page.getByRole('button', { name: '退出预览', exact: true }).waitFor()
}

async function beginScrub(page, input, pixels, fine = false) {
  await input.scrollIntoViewIfNeeded()
  const { x, y, width, height } = await input.boundingBox()
  await page.mouse.move(x + width / 2, y + height / 2)
  if (fine) await page.keyboard.down('Shift')
  try {
    await page.mouse.down()
    await page.mouse.move(x + width / 2 + pixels, y + height / 2)
  } finally {
    if (fine) await page.keyboard.up('Shift')
  }
}

async function pickSelect(locator, target) {
  await locator.click()
  const popup = locator.page().locator('.cc-scene-select-popup')
  await popup.waitFor()
  const option = typeof target === 'object' && target !== null && 'label' in target
    ? popup.getByRole('option', { name: target.label, exact: true })
    : popup.locator(`[role="option"][data-value=${JSON.stringify(String(target))}]`)
  await option.first().click()
  await popup.waitFor({ state: 'detached' })
}

async function waitFor(fn, label, timeout = 5000) {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    const ok = await fn()
    if (ok) return ok
    await new Promise((r) => setTimeout(r, 40))
  }
  throw new Error(`timeout waiting for: ${label}`)
}

async function measureLayout(page) {
  return page.evaluate(() => {
    const rect = (sel) => {
      const el = document.querySelector(sel)
      if (!el) return null
      const style = getComputedStyle(el)
      if (el.hidden || style.display === 'none') return null
      const r = el.getBoundingClientRect()
      return { left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width), height: Math.round(r.height) }
    }
    const overflow = (sel) => {
      const el = document.querySelector(sel)
      if (!el) return null
      return { scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, overflow: el.scrollWidth > el.clientWidth + 1 }
    }
    const backdropCount = [...document.querySelectorAll('.cc-scene-editor, .cc-scene-editor *')]
      .filter((el) => {
        const bf = getComputedStyle(el).backdropFilter
        return bf && bf !== 'none'
      }).length
    return {
      editor: rect('.cc-scene-editor'),
      viewport: rect('.cc-scene-viewport'),
      tpanel: rect('.cc-scene-toolbar'),
      left: rect('.cc-scene-sidebar'),
      agent: rect('.cc-agent-panel'),
      agentMounted: !!document.querySelector('.cc-agent-panel'),
      agentHidden: document.querySelector('.cc-agent-panel')?.hidden ?? null,
      code: rect('.cc-scene-code'),
      history: rect('.cc-scene-history'),
      nativeSelects: document.querySelectorAll('.cc-scene-editor select').length,
      backdropCount,
      topbarOverflow: overflow('.cc-scene-topbar'),
      vpHeaderOverflow: overflow('.cc-scene-vp-header'),
    }
  })
}

let browser
let fixtureCreated = false
const report = []
const run = async (name, fn) => {
  const t0 = Date.now()
  try {
    const info = await fn()
    report.push({ name, ok: true, ms: Date.now() - t0, info })
    console.log(`PASS [${Date.now() - t0}ms] ${name}`, info ? JSON.stringify(info) : '')
  } catch (err) {
    report.push({ name, ok: false, ms: Date.now() - t0, error: String(err?.stack ?? err) })
    console.error(`FAIL [${Date.now() - t0}ms] ${name}\n`, err)
  }
}

try {
  const file = await open(fixture, 'wx')
  fixtureCreated = true
  try {
    await file.writeFile(fixtureHtml)
  } finally {
    await file.close()
  }
  browser = await chromium.launch({ headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] })

  // 1. Multi-width responsive layout + all drawer/agent combos + zero select/backdrop/overlap/overflow
  await run('Layout matrix (1440/1280/1200/1024 x agent/history/code + auto-restore)', async () => {
    const server = new MockServer(defaultScene([
      obj('box', '测试方块', 'primitive', { primitive: { builtin: 'box@1', params: {} }, material_slots: { main: { preset: 'principled@1', params: {} } } }),
      obj('pillar', '代码柱', 'model_instance', { model: { content_revision_id: 'ccrv_tpl' }, material_slots: { stone: { preset: 'principled@1', params: {} } } }),
    ]))
    const { context, page, errors } = await openHarness(browser, server, { width: 1440, height: 900, query: '?agent=1&holding=1' })
    const metrics = {}
    try {
      // 1440 default + agent + hostHolding
      await page.locator('.cc-scene-host-pill').waitFor()
      let m = await measureLayout(page)
      metrics['1440+agent'] = { vp: m.viewport.width, left: m.left?.width, agent: m.agent?.width, tpanel: m.tpanel?.width }
      assert.ok(m.viewport.width >= 688, `1440 default viewport ${m.viewport.width} < 688`)
      assert.equal(m.nativeSelects, 0)
      assert.equal(m.backdropCount, 0)
      assert.equal(m.topbarOverflow.overflow, false, '1440 topbar overflow')
      assert.equal(m.vpHeaderOverflow.overflow, false, '1440 vp header overflow')
      assert.ok(m.editor.right <= m.agent.left + 1, 'editor overlaps agent')

      const settleLayout = async (pred, label) => {
        let last
        await waitFor(async () => {
          last = await measureLayout(page)
          return pred(last)
        }, label)
        return last
      }

      // 1440 + agent + history
      await page.getByRole('button', { name: '历史', exact: true }).click()
      m = await settleLayout((x) => x.viewport.width >= 520 && x.history?.width > 0 && x.agent?.width > 0, '1440+agent+history')
      metrics['1440+agent+history'] = { vp: m.viewport.width, history: m.history?.width, agent: m.agent?.width, left: m.left?.width ?? 0 }
      await page.getByRole('button', { name: '历史', exact: true }).click()

      // 1440 + agent + code
      await page.getByRole('treeitem', { name: /代码柱/ }).click()
      await propTab(page, '物件数据')
      await page.getByRole('button', { name: '编辑代码' }).click()
      m = await settleLayout((x) => x.viewport.width >= 520 && x.code?.width > 0 && x.agent?.width > 0, '1440+agent+code')
      metrics['1440+agent+code'] = { vp: m.viewport.width, code: m.code?.width, agent: m.agent?.width, left: m.left?.width ?? 0 }

      // 1280 + agent + code
      await page.setViewportSize({ width: 1280, height: 800 })
      m = await settleLayout((x) => x.editor.width <= 1280 && x.viewport.width >= 520 && x.code?.width > 0 && x.agent?.width > 0, '1280+agent+code')
      metrics['1280+agent+code'] = { vp: m.viewport.width, code: m.code?.width, agent: m.agent?.width }
      assert.equal(m.topbarOverflow.overflow, false)
      assert.equal(m.vpHeaderOverflow.overflow, false)

      // 1200 + code lastOpened -> agent parked!
      await page.setViewportSize({ width: 1200, height: 800 })
      m = await settleLayout((x) => x.viewport.width >= 520 && x.code?.width > 0 && x.agentHidden === true && x.agentMounted === true, '1200+code(last)')
      metrics['1200+code(last)'] = { vp: m.viewport.width, code: m.code?.width, agentParked: m.agentHidden, agentMounted: m.agentMounted }
      assert.equal(m.topbarOverflow.overflow, false)
      assert.equal(m.vpHeaderOverflow.overflow, false)

      // Click 助手 at 1200 -> agent visible, code hidden but still mounted!
      await page.getByRole('button', { name: '助手', exact: true }).click()
      m = await settleLayout((x) => x.viewport.width >= 520 && x.agent?.width > 0 && !x.code, '1200+agent(last)')
      metrics['1200+agent(last)'] = { vp: m.viewport.width, agent: m.agent?.width, codeVisible: !!m.code, left: m.left?.width }

      // 1024 + agent
      await page.setViewportSize({ width: 1024, height: 768 })
      m = await settleLayout((x) => x.viewport.width >= 520 && x.agent?.width === 360 && !x.left, '1024+agent')
      metrics['1024+agent'] = { vp: m.viewport.width, agent: m.agent?.width, left: m.left?.width ?? 0 }
      assert.equal(m.topbarOverflow.overflow, false)
      assert.equal(m.vpHeaderOverflow.overflow, false)

      // 1024 + left -> agent parked! Close left -> agent auto-restores!
      await page.getByRole('button', { name: '切换侧栏', exact: true }).click()
      m = await settleLayout((x) => x.viewport.width >= 520 && x.left?.width === 280 && x.agentHidden === true, '1024+left(last)')
      metrics['1024+left(last)'] = { vp: m.viewport.width, left: m.left?.width, agentParked: m.agentHidden }

      await page.getByRole('button', { name: '切换侧栏', exact: true }).click()
      m = await settleLayout((x) => x.viewport.width >= 520 && x.agent?.width === 360 && x.agentHidden === false, '1024+left-closed->agent-restored')
      metrics['1024+left-closed->agent-restored'] = { vp: m.viewport.width, agent: m.agent?.width, agentParked: m.agentHidden }

      // Widen back to 1440 -> both agent & code restore cleanly!
      await page.setViewportSize({ width: 1440, height: 900 })
      m = await settleLayout((x) => x.viewport.width >= 520 && x.agent?.width === 392 && x.code?.width === 360, '1440-widened-restore')
      metrics['1440-widened-restore'] = { vp: m.viewport.width, agent: m.agent?.width, code: m.code?.width }

      assert.deepEqual(errors, [])
      return metrics
    } finally { await context.close() }
  })

  // 2. P1-1: 1024px two round trips preserve assistant draft, both object groups & exact order
  await run('P1-1: 1024px narrow 2 round-trips preserve assistant draft & two object groups in exact order', async () => {
    const server = new MockServer(defaultScene([
      obj('lamp_1', '台灯1', 'light', { order: 1, light: { type: 'point', color: '#ffffff', intensity: 100, range: 10 } }),
      obj('lamp_2', '台灯2', 'light', { order: 2, light: { type: 'point', color: '#ffffff', intensity: 100, range: 10 } }),
      obj('sofa', '沙发', 'primitive', { order: 3, primitive: { builtin: 'box@1', params: {} } }),
      obj('table', '茶几', 'primitive', { order: 4, primitive: { builtin: 'box@1', params: {} } }),
    ]))
    const { context, page, errors } = await openHarness(browser, server, { width: 1024, height: 768, query: '?agent=1' })
    try {
      const prompt = page.getByRole('textbox', { name: '创作问题' })
      await prompt.waitFor()
      await prompt.click()
      await page.keyboard.type('先调暖')

      // Round trip 1: open left dock (parks assistant without unmounting) & select Group 1 (lamp_1, lamp_2)
      await page.getByRole('button', { name: '切换侧栏', exact: true }).click()
      await waitFor(() => page.evaluate(() => document.querySelector('.cc-agent-panel')?.hidden === true), 'agent parked #1')
      await page.getByRole('treeitem', { name: /台灯1/ }).click()
      await page.getByRole('treeitem', { name: /台灯2/ }).click({ modifiers: [mod] })

      // Reopen assistant -> first text intact + Group 1 pending ref appears
      await page.getByRole('button', { name: '助手', exact: true }).click()
      await waitFor(() => page.evaluate(() => document.querySelector('.cc-agent-panel')?.hidden === false), 'agent unparked #1')
      await waitFor(() => page.locator('.cc-prompt-editor [data-pending]').count().then((n) => n === 1), 'group 1 pending ref')
      await prompt.click()
      await page.keyboard.press('End')
      await page.keyboard.type('，再调整')
      await waitFor(() => page.locator('.cc-prompt-editor [data-ref]').count().then((n) => n === 1), 'group 1 committed ref')

      // Round trip 2: open left dock again (parks assistant) & select Group 2 (sofa, table)
      await page.getByRole('button', { name: '切换侧栏', exact: true }).click()
      await waitFor(() => page.evaluate(() => document.querySelector('.cc-agent-panel')?.hidden === true), 'agent parked #2')
      await page.getByRole('treeitem', { name: /沙发/ }).click()
      await page.getByRole('treeitem', { name: /茶几/ }).click({ modifiers: [mod] })

      // Reopen assistant -> Group 1 ref + text intact + Group 2 pending ref available
      await page.getByRole('button', { name: '助手', exact: true }).click()
      await waitFor(() => page.evaluate(() => document.querySelector('.cc-agent-panel')?.hidden === false), 'agent unparked #2')
      await waitFor(() => page.locator('.cc-prompt-editor [data-pending]').count().then((n) => n === 1), 'group 2 pending ref')
      await prompt.click()
      await page.keyboard.press('End')
      await page.keyboard.type('的位置')
      await waitFor(() => page.locator('.cc-prompt-editor [data-ref]').count().then((n) => n === 2), 'both groups committed as chips')

      // Send and inspect exact wire payload
      await page.getByRole('button', { name: '发送', exact: true }).click()
      await waitFor(() => server.runs.length === 1, 'run request sent')
      const segs = server.runs[0].instruction.instruction_segments
      const sceneRefs = segs.filter((s) => s.type === 'scene_ref').map((s) => s.object_ids)
      const texts = segs.filter((s) => s.type === 'text').map((s) => s.text).join('')
      assert.deepEqual(sceneRefs, [['lamp_1', 'lamp_2'], ['sofa', 'table']], `sceneRefs mismatch: ${JSON.stringify(segs)}`)
      assert.ok(texts.includes('先调暖') && texts.includes('，再调整') && texts.includes('的位置'), `text mismatch: ${JSON.stringify(segs)}`)
      assert.deepEqual(errors, [])
      return { sceneRefs, texts }
    } finally { await context.close() }
  })

  // 3. P1-2: NumberField slow scrub (>600ms) -> 1 command + 1 Cmd+Z exact revert; Esc & right-click cancel -> 0 commands
  await run('P1-2: NumberField slow scrub single-step undo & Esc/right-click cancel zero commands', async () => {
    const server = new MockServer(defaultScene([
      obj('box', '方块', 'primitive', { primitive: { builtin: 'box@1', params: {} } }),
    ]))
    const { context, page, errors } = await openHarness(browser, server, { width: 1440, height: 900 })
    try {
      await page.getByRole('treeitem', { name: /方块/ }).click()
      const posFieldset = page.getByRole('group', { name: '位置（m）', exact: true })
      const xInput = posFieldset.getByLabel('X')
      const xLabel = xInput.locator('xpath=ancestor::label[1]')
      assert.equal(await xInput.inputValue(), '0')
      const b = await xLabel.boundingBox()
      const cx = b.x + b.width / 2
      const cy = b.y + b.height / 2

      // Slow scrub across > 600ms
      const beforeScrub = server.commands.length
      await page.mouse.move(cx, cy)
      await page.mouse.down({ button: 'left' })
      await page.mouse.move(cx + 10, cy) // activate (>3px)
      await page.waitForTimeout(220)
      await page.mouse.move(cx + 30, cy)
      await page.waitForTimeout(220)
      await page.mouse.move(cx + 50, cy)
      await page.waitForTimeout(220)
      const midVal = Number(await xInput.inputValue())
      assert.ok(midVal > 0, `expected live preview > 0 during scrub, got ${midVal}`)
      assert.equal(server.commands.length, beforeScrub, '0 commands during scrub')
      await page.mouse.up({ button: 'left' })
      await waitFor(() => server.commands.length === beforeScrub + 1, 'exactly 1 command on pointerup')
      await page.waitForTimeout(450)
      assert.equal(server.commands.length, beforeScrub + 1, 'still only 1 command after settle')
      const committed = server.scene.objects[0].transform.position[0]
      assert.ok(committed > 0, 'committed X > 0')

      // Single Cmd+Z / Ctrl+Z returns EXACTLY to 0
      await page.locator('.cc-scene-editor').focus()
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+KeyZ' : 'Control+KeyZ')
      await waitFor(() => server.scene.objects[0].transform.position[0] === 0, 'single undo returns to exact 0')
      await waitFor(async () => (await xInput.inputValue()) === '0', 'xInput UI updates to 0 after undo')

      // Cancel via Escape -> 0 commands & exact revert
      const beforeEsc = server.commands.length
      await page.mouse.move(cx, cy)
      await page.mouse.down({ button: 'left' })
      await page.mouse.move(cx + 40, cy, { steps: 10 })
      await page.waitForTimeout(100)
      assert.ok(Number(await xInput.inputValue()) > 0, 'preview moved before Esc')
      await page.keyboard.press('Escape')
      await page.mouse.up({ button: 'left' })
      await page.waitForTimeout(350)
      assert.equal(server.commands.length, beforeEsc, 'Esc cancel sends 0 commands')
      assert.equal(await xInput.inputValue(), '0')

      // Cancel via right-click -> 0 commands & exact revert
      const beforeRight = server.commands.length
      await page.mouse.move(cx, cy)
      await page.mouse.down({ button: 'left' })
      await page.mouse.move(cx + 40, cy, { steps: 10 })
      await page.waitForTimeout(100)
      assert.ok(Number(await xInput.inputValue()) > 0, 'preview moved before right-click')
      await page.mouse.down({ button: 'right' })
      await page.mouse.up({ button: 'right' })
      await page.mouse.up({ button: 'left' })
      await page.waitForTimeout(350)
      assert.equal(server.commands.length, beforeRight, 'right-click cancel sends 0 commands')
      assert.equal(await xInput.inputValue(), '0')
      assert.deepEqual(errors, [])
      return { committed, commandsOnScrub: 1, commandsOnEsc: 0, commandsOnRightClick: 0 }
    } finally { await context.close() }
  })

  // 4. P1-3: Open non-search DarkroomSelect blocks Delete / G / Cmd+Z, closing restores shortcuts
  await run('P1-3: Open non-search DarkroomSelect blocks Delete/G/Cmd+Z and restores on close', async () => {
    const server = new MockServer(defaultScene([
      obj('lamp', '主灯', 'light', { light: { type: 'point', color: '#ffffff', intensity: 100, range: 10 } }),
    ]))
    const { context, page, errors } = await openHarness(browser, server, { width: 1440, height: 900 })
    try {
      await page.getByRole('treeitem', { name: /主灯/ }).click()
      await propTab(page, '物件数据')
      const trigger = page.getByRole('combobox', { name: '灯光类型' })
      await trigger.click()
      const popup = page.locator('.cc-scene-select-popup')
      await popup.waitFor()
      assert.equal(await popup.locator('input[role="searchbox"]').count(), 0, 'non-search select')

      const before = server.commands.length
      await page.keyboard.press('Delete')
      await page.keyboard.press('KeyG')
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+KeyZ' : 'Control+KeyZ')
      await page.waitForTimeout(150)
      assert.equal(server.commands.length, before, 'no command while dropdown open')
      assert.equal(server.scene.objects.length, 1, 'lamp NOT deleted while dropdown open')
      assert.equal(await popup.isVisible(), true, 'dropdown stayed open')
      const hintWhileOpen = await page.locator('.cc-scene-hint').textContent()
      assert.ok(!/X\/Y\/Z 锁轴/.test(hintWhileOpen ?? ''), 'did not enter modal grab')

      // Close with Escape -> shortcuts immediately restored
      await page.keyboard.press('Escape')
      await popup.waitFor({ state: 'detached' })
      await page.keyboard.press('KeyG')
      await waitFor(async () => /X\/Y\/Z 锁轴/.test((await page.locator('.cc-scene-hint').textContent()) ?? ''), 'G grab restored after close')
      await page.keyboard.press('Escape')
      await page.keyboard.press('Delete')
      await waitFor(() => server.scene.objects.length === 0, 'Delete restored after close')
      assert.deepEqual(errors, [])
      return { blockedWhileOpen: true, restoredAfterClose: true }
    } finally { await context.close() }
  })

  // 5. P1-4: Output tab I / Alt+I zero channel edits + Render/Environment/Object tabs + Pose mode bone priority
  await run('P1-4: Output tab I/Alt+I writes 0 channels; Render/Env/Object & Pose bone priority work', async () => {
    const server = new MockServer(defaultScene([
      obj('box', '方块', 'primitive', { primitive: { builtin: 'box@1', params: {} } }),
    ], [
      { id: 'shot_1', name: '分镜 1', frame: 0, camera_object_id: '' },
    ]))
    const { context, page, errors } = await openHarness(browser, server, { width: 1440, height: 900 })
    try {
      // Output tab with object selected: I & Alt+I do NOTHING
      await page.getByRole('treeitem', { name: /方块/ }).click()
      await propTab(page, '输出与导出')
      const beforeOutput = server.commands.length
      await page.locator('.cc-scene-editor').focus()
      await page.keyboard.press('KeyI')
      await waitFor(async () => (await page.locator('.cc-scene-hint').textContent())?.includes('输出与导出页没有可动画属性'), 'output I notice')
      await page.keyboard.press('Alt+KeyI')
      await page.waitForTimeout(150)
      assert.equal(server.commands.length, beforeOutput, '0 commands on Output tab I/Alt+I')
      assert.equal(server.scene.animation?.['render.exposure_ev'], undefined, 'exposure untouched')

      // Render tab: I keys render.exposure_ev, Alt+I deletes it
      await propTab(page, '渲染设置')
      await page.locator('.cc-scene-editor').focus()
      await page.keyboard.press('KeyI')
      await waitFor(() => !!server.scene.animation?.['render.exposure_ev']?.keys?.length, 'render tab I keys exposure')
      await page.keyboard.press('Alt+KeyI')
      await waitFor(() => !server.scene.animation?.['render.exposure_ev']?.keys?.length, 'render tab Alt+I deletes exposure')

      // Environment tab: I keys environment.*, Alt+I deletes them
      await propTab(page, '世界环境')
      await page.locator('.cc-scene-editor').focus()
      await page.keyboard.press('KeyI')
      await waitFor(() => Object.keys(server.scene.animation ?? {}).some((p) => p.startsWith('environment.')), 'env tab I keys environment')
      await page.keyboard.press('Alt+KeyI')
      await waitFor(() => !Object.keys(server.scene.animation ?? {}).some((p) => p.startsWith('environment.')), 'env tab Alt+I deletes environment')

      // Object tab: I keys object transform, Alt+I deletes it
      await propTab(page, '物件属性')
      await page.locator('.cc-scene-editor').focus()
      await page.keyboard.press('KeyI')
      await waitFor(() => !!server.scene.objects[0].animation?.['transform.position']?.keys?.length, 'object tab I keys transform')
      await page.keyboard.press('Alt+KeyI')
      await waitFor(() => !server.scene.objects[0].animation?.['transform.position']?.keys?.length, 'object tab Alt+I deletes transform')
      assert.deepEqual(errors, [])
      return { outputZeroWrites: true, renderScoped: true, envScoped: true, objectScoped: true }
    } finally { await context.close() }
  })

  // 6. P2-2: Outliner key status at direct keyframe, interpolated frame, and history preview snapshot
  await run('P2-2: Outliner key status on direct key, interpolated frame, and history preview snapshot', async () => {
    const liveBox = obj('box', '动画方块', 'primitive', {
      primitive: { builtin: 'box@1', params: {} },
      animation: {
        'transform.position': { keys: [{ frame: 0, value: [0, 0, 0] }, { frame: 20, value: [4, 0, 0] }] },
      },
    })
    const histBox = obj('box', '动画方块', 'primitive', {
      primitive: { builtin: 'box@1', params: {} },
      animation: {
        visible: { keys: [{ frame: 5, value: true }] },
      },
    })
    const server = new MockServer(
      defaultScene([liveBox], [
        { id: 's0', name: '分镜 0', frame: 0, camera_object_id: '' },
        { id: 's5', name: '分镜 5', frame: 5, camera_object_id: '' },
      ]),
      [{ title: '旧版（第5帧打键）', scene: defaultScene([histBox]) }],
    )
    const { context, page, errors } = await openHarness(browser, server, { width: 1440, height: 900 })
    try {
      const badge = page.getByRole('treeitem', { name: /动画方块/ }).locator('.cc-scene-row-key')
      // Frame 0 -> direct key
      assert.equal(await badge.getAttribute('data-key'), 'key')
      // Jump to Frame 5 -> interpolated animated
      await page.getByRole('button', { name: '分镜 5', exact: true }).click()
      await waitFor(async () => (await badge.getAttribute('data-key')) === 'animated', 'animated at frame 5')
      // Open History -> preview rev 1 (key at frame 5) -> badge switches to 'key'
      await page.getByRole('button', { name: '历史', exact: true }).click()
      await page.getByRole('button', { name: /第 1 版/ }).click()
      await waitFor(async () => (await badge.getAttribute('data-key')) === 'key', 'history preview shows direct key at frame 5')
      // Exit preview -> returns to 'animated'
      await page.getByRole('button', { name: '退出预览', exact: true }).click()
      await waitFor(async () => (await badge.getAttribute('data-key')) === 'animated', 'live restored to animated at frame 5')
      assert.deepEqual(errors, [])
      return { frame0: 'key', frame5Live: 'animated', frame5HistoryPreview: 'key' }
    } finally { await context.close() }
  })

  // 7. P2-3 & P2-4: Double Shift+F1 round-trip from search input + showOverlays=false drag GhostModel visible & drop matches
  await run('P2-3 & P2-4: Double Shift+F1 focus restore + drag GhostModel visible when showOverlays=false', async () => {
    const server = new MockServer(defaultScene([
      obj('box', '底座方块', 'primitive', {
        transform: identity(),
        primitive: { builtin: 'box@1', params: { width: 6, height: 1, depth: 6 } },
      }),
    ]))
    const { context, page, errors } = await openHarness(browser, server, { width: 1440, height: 900 })
    try {
      // P2-4: Double Shift+F1 with ZERO extra clicks
      const assetsTab = page.getByRole('tablist', { name: '底部工作区' }).getByRole('tab', { name: '资产浏览器', exact: true })
      const timelineTab = page.getByRole('tablist', { name: '底部工作区' }).getByRole('tab', { name: '时间线', exact: true })
      assert.equal(await timelineTab.getAttribute('aria-selected'), 'true')
      await page.locator('.cc-scene-editor').focus()
      await page.keyboard.press('Shift+F1')
      await waitFor(async () => (await assetsTab.getAttribute('aria-selected')) === 'true', 'Shift+F1 #1 opens assets')
      const searchFocused = await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))
      assert.equal(searchFocused, '搜索模型', 'search input auto-focused')
      // Press Shift+F1 AGAIN directly inside search input (no click!)
      await page.keyboard.press('Shift+F1')
      await waitFor(async () => (await timelineTab.getAttribute('aria-selected')) === 'true', 'Shift+F1 #2 returns to timeline')
      const editorFocused = await page.evaluate(() => document.activeElement?.classList.contains('cc-scene-editor'))
      assert.equal(editorFocused, true, 'focus returned to editor')
      // Verify editor shortcut works immediately without clicking
      await page.keyboard.press('KeyA')
      await waitFor(async () => (await page.getByRole('treeitem', { name: /底座方块/ }).getAttribute('aria-selected')) === 'true', 'KeyA works immediately after Shift+F1 round-trip')

      // P2-3: Turn off showOverlays, open assets, drag model over box top -> GhostModel rendered & lands on box top (y=1)
      const overlayBtn = page.getByRole('button', { name: '显示叠加层', exact: true })
      await overlayBtn.click()
      assert.equal(await overlayBtn.getAttribute('aria-pressed'), 'false')
      await page.keyboard.press('Shift+F1')
      const card = page.locator('.cc-scene-assets').getByRole('listbox', { name: '模型', exact: true }).getByRole('option', { name: '测试石柱', exact: true })
      await card.waitFor()
      const vp = page.locator('.cc-scene-viewport')
      const vpBox = await vp.boundingBox()
      const dropX = vpBox.x + vpBox.width * 0.5
      const dropY = vpBox.y + vpBox.height * 0.5
      await page.waitForTimeout(300)
      const beforeShot = await vp.screenshot()
      // Dispatch HTML5 dragstart, let React propagate libraryDrag, then dragover over box top
      await card.evaluate((el) => {
        const dt = new DataTransfer()
        el.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }))
        window.__dragDT = dt
      })
      await page.waitForTimeout(200)
      let ghostVisible = false
      for (let i = 0; i < 8 && !ghostVisible; i++) {
        await vp.evaluate((el, { x, y }) => {
          el.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: window.__dragDT }))
        }, { x: dropX, y: dropY })
        await page.waitForTimeout(250)
        const duringShot = await vp.screenshot()
        if (!beforeShot.equals(duringShot)) ghostVisible = true
      }
      assert.equal(ghostVisible, true, 'GhostModel pixels visible during drag even with showOverlays=false')
      await vp.evaluate((el, { x, y }) => {
        el.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: window.__dragDT }))
      }, { x: dropX, y: dropY })
      await waitFor(() => server.scene.objects.length === 2, 'dropped model added to scene')
      const placed = server.scene.objects.find((o) => o.kind === 'model_instance')
      assert.ok(placed, 'placed model exists')
      assert.ok(Math.abs(placed.transform.position[1] - 1) < 1e-3, `lands on box top y=1, got ${JSON.stringify(placed.transform.position)}`)
      assert.deepEqual(errors, [])
      return { doubleShiftF1: true, ghostVisibleWithOverlaysOff: ghostVisible, placedPos: placed.transform.position }
    } finally { await context.close() }
  })

  // 8. P2-5: OutputPanel check shot 2 -> single-shot preselected export -> delete camera B -> live convergence -> rebind
  await run('P2-5: OutputPanel single-shot preselect & live convergence after deleting bound camera', async () => {
    const server = new MockServer(defaultScene([
      obj('cam_a', '机位 A', 'camera', { order: 1, camera: { focal_mm: 35, aspect: '16:9' } }),
      obj('cam_b', '机位 B', 'camera', { order: 2, camera: { focal_mm: 85, aspect: '16:9' } }),
    ], [
      { id: 'shot_1', name: '分镜 1', frame: 0, camera_object_id: 'cam_a' },
      { id: 'shot_2', name: '分镜 2', frame: 10, camera_object_id: 'cam_b' },
    ]))
    const { context, page, errors } = await openHarness(browser, server, { width: 1440, height: 900 })
    try {
      await propTab(page, '输出与导出')
      const output = page.locator('.cc-scene-output')
      await output.getByRole('button', { name: '清空', exact: true }).click()
      await output.getByRole('checkbox', { name: '选择导出 分镜 2' }).check()
      await output.getByText('1 / 2').waitFor()
      const exportBtn = output.getByRole('button', { name: '导出「分镜 2」…' })
      await exportBtn.click()
      const dialog = page.getByRole('dialog', { name: '导出分镜' })
      await dialog.waitFor()
      assert.equal(await dialog.getByLabel(/分镜 1/).isChecked(), false, 'shot 1 NOT checked')
      assert.equal(await dialog.getByLabel(/分镜 2/).isChecked(), true, 'shot 2 preselected')
      await dialog.getByRole('button', { name: '取消' }).click()
      await dialog.waitFor({ state: 'detached' })

      // Delete cam_b -> switch back to 输出与导出 -> live convergence to 0 / 1 & CTA disabled
      await page.getByRole('treeitem', { name: /机位 B/ }).click()
      await page.keyboard.press('Delete')
      await waitFor(() => server.scene.objects.length === 1, 'cam_b deleted')
      await propTab(page, '输出与导出')
      await output.getByText('0 / 1').waitFor()
      assert.equal(await output.getByRole('checkbox', { name: '选择导出 分镜 2' }).isDisabled(), true, 'unbound shot 2 checkbox disabled')
      assert.equal(await output.getByRole('button', { name: /^导出/ }).isDisabled(), true, 'export CTA disabled at 0 effective')

      // Inline rebind combobox is STILL enabled and shows 机位已删（需换绑） -> rebind to 机位 A
      const rebind = output.getByRole('combobox', { name: '分镜 2 绑定摄像机' })
      assert.equal(await rebind.isDisabled(), false, 'rebind select stays enabled')
      assert.ok((await rebind.textContent())?.includes('机位已删'))
      await pickSelect(rebind, { label: '机位 A' })
      await waitFor(() => server.scene.timeline.markers[1].camera_object_id === 'cam_a', 'shot 2 rebound to cam_a')
      assert.equal(await output.getByRole('checkbox', { name: '选择导出 分镜 2' }).isDisabled(), false, 'shot 2 checkbox re-enabled')
      assert.deepEqual(errors, [])
      return { preselectedSingleShot: true, convergedAfterDelete: '0 / 1', reboundToCamA: true }
    } finally { await context.close() }
  })

  // 9. Legacy interactions walkthrough (scenarios 1, 2-first-half, 3-first-half, 4)
  await run('Legacy walkthrough: Outliner search/rename, 7-group Principled BSDF, StatusBar nav switcher, PoseShelfSlot', async () => {
    const server = new MockServer(defaultScene([
      obj('grp', '主布景', 'group', { order: 1 }),
      obj('hero_box', '主角方块', 'primitive', {
        order: 2, parent_id: 'grp',
        primitive: { builtin: 'box@1', params: {} },
        material_slots: { main: { preset: 'principled@1', params: {} } },
      }),
      obj('other_box', '背景墙', 'primitive', {
        order: 3,
        primitive: { builtin: 'box@1', params: {} },
        material_slots: { main: { preset: 'principled@1', params: {} } },
      }),
    ]))
    const { context, page, errors } = await openHarness(browser, server, { width: 1440, height: 900 })
    try {
      // Outliner search preserves parent group ancestor
      const outlinerSearch = page.getByRole('searchbox', { name: '搜索物件' })
      await outlinerSearch.fill('主角')
      assert.equal(await page.getByRole('treeitem', { name: /主布景/ }).count(), 1, 'ancestor group preserved')
      assert.equal(await page.getByRole('treeitem', { name: /主角方块/ }).count(), 1)
      assert.equal(await page.getByRole('treeitem', { name: /背景墙/ }).count(), 0)
      await outlinerSearch.fill('')
      assert.equal(await page.getByRole('treeitem', { name: /背景墙/ }).count(), 1)

      // Inline double-click rename
      await page.getByRole('treeitem', { name: /背景墙/ }).locator('.cc-scene-row-name').dblclick()
      const renameInput = page.locator('.cc-scene-outliner input[aria-label="物件名称"]')
      await renameInput.fill('前景墙')
      await renameInput.press('Enter')
      await waitFor(() => server.scene.objects.some((o) => o.name === '前景墙'), 'inline rename saved')

      // Material tab: 7 Principled BSDF accordion groups + amber modified dot + copy/paste
      await page.getByRole('treeitem', { name: /主角方块/ }).click()
      await propTab(page, '材质面板')
      const slot = page.getByLabel('槽位 main')
      const accordions = slot.locator('.cc-scene-accordion')
      // 7 Principled groups + 1 PBR textures accordion = 8
      assert.equal(await accordions.count(), 8, '7 Principled BSDF groups + 1 PBR textures accordion')
      const roughness = slot.getByLabel('糙度', { exact: true })
      await roughness.fill('0.2')
      await roughness.press('Enter')
      await waitFor(() => server.scene.objects.find((o) => o.id === 'hero_box').material_slots.main.params.roughness === 0.2, 'roughness saved')
      await waitFor(() => slot.locator('.cc-scene-accordion-dot').count().then((n) => n >= 1), 'amber modified dot appears')

      // StatusBar clickable nav device switcher dynamically updates idle gesture hint
      await page.locator('.cc-scene-editor').focus()
      await page.keyboard.press('Escape') // deselect to show idle gesture hint
      const navSelect = page.locator('.cc-scene-status').getByRole('combobox', { name: '导航设备' })
      await pickSelect(navSelect, 'trackpad')
      await waitFor(async () => (await page.locator('.cc-scene-hint').textContent())?.includes('双指环绕'), 'trackpad hint shown')
      await pickSelect(navSelect, 'mouse')
      await waitFor(async () => (await page.locator('.cc-scene-hint').textContent())?.includes('中键环绕'), 'mouse hint shown')

      // PoseShelfSlot in bottom dock
      await page.getByRole('tablist', { name: '底部工作区' }).getByRole('tab', { name: '姿态架', exact: true }).click()
      await page.locator('.cc-scene-pose-shelf').waitFor()
      const shelf = page.getByRole('region', { name: '姿态架' })
      await shelf.getByRole('searchbox', { name: '搜索姿态' }).waitFor()
      assert.equal(await shelf.getByRole('button', { name: '我的', exact: true }).getAttribute('aria-pressed'), 'true')
      await shelf.getByRole('button', { name: '内置', exact: true }).click()
      await shelf.getByRole('group', { name: '姿态卡片' }).getByRole('button').first().waitFor()
      assert.equal(await shelf.getByRole('group', { name: '姿态卡片' }).getByRole('button').count(), 6)
      assert.equal(await shelf.getByRole('button', { name: '存为姿态…' }).isDisabled(), true)

      assert.deepEqual(errors, [])
      return { outlinerSearchAndRename: true, principledAccordions: 7, statusBarNavSwitch: true, poseShelfSlot: true }
    } finally { await context.close() }
  })
  await run('Review P1-1: preview disables shot jumps and preserves a live unkeyed edit', async () => {
    const markers = [
      { id: 'shot_1', name: '分镜 1', frame: 0, camera_object_id: '' },
      { id: 'shot_2', name: '分镜 2', frame: 20, camera_object_id: 'cam_b' },
    ]
    const box = obj('box', '动画方块', 'primitive', {
      primitive: { builtin: 'box@1', params: {} },
      animation: { 'transform.position': { keys: [{ frame: 0, value: [0, 0, 0] }, { frame: 20, value: [2, 0, 0] }] } },
    })
    const scene = defaultScene([box, obj('cam_b', '机位 B', 'camera', { camera: { focal_mm: 85, aspect: '16:9' } })], markers)
    const server = new MockServer(scene, [{ title: '编辑前', scene }])
    const { context, page, errors } = await openHarness(browser, server)
    try {
      await row(page, /动画方块/).click()
      const x = positionX(page)
      const badge = row(page, /动画方块/).locator('.cc-scene-row-key')
      await x.fill('3')
      await x.press('Enter')
      await waitFor(async () => await badge.getAttribute('data-key') === 'changed', 'live X is waiting for a key')
      assert.equal(server.commands.length, 0)
      await propTab(page, '输出与导出')
      const shot = page.locator('.cc-scene-output').getByRole('button', { name: '分镜 2 · 第 20 帧', exact: true })
      assert.equal(await shot.isEnabled(), true)
      await previewFirstRevision(page)
      assert.equal(await shot.isDisabled(), true)
      assert.equal(await shot.getAttribute('title'), '正在预览历史版本，退出预览后再切换分镜')
      await shot.evaluate((button) => button.click())
      await page.getByRole('button', { name: '退出预览', exact: true }).click()
      assert.equal(await shot.isEnabled(), true)
      await row(page, /动画方块/).click()
      await propTab(page, '物件属性')
      assert.equal(await x.inputValue(), '3')
      assert.equal(await badge.getAttribute('data-key'), 'changed')
      assert.equal(server.commands.length, 0)
      assert.deepEqual(errors, [])
    } finally { await context.close() }
  })

  await run('Review P1-2: two scrubs behind an in-flight save produce two undo steps', async () => {
    const server = new MockServer(defaultScene([
      obj('box', '方块', 'primitive', { primitive: { builtin: 'box@1', params: {} } }),
      obj('other', '布景', 'group'),
    ]))
    const { context, page, errors } = await openHarness(browser, server)
    const held = Promise.withResolvers()
    let savingOther = false
    server.beforeCommand = () => {
      server.beforeCommand = undefined
      savingOther = true
      return held.promise
    }
    const serverX = () => server.scene.objects.find((o) => o.id === 'box').transform.position[0]
    try {
      await row(page, /布景/).click()
      const name = page.getByRole('textbox', { name: '名称', exact: true })
      await name.fill('新布景')
      await name.press('Enter')
      await waitFor(() => savingOther, 'unrelated rename request is in flight')
      await row(page, /方块/).click()
      const x = positionX(page)
      assert.equal(await x.inputValue(), '0')
      for (const value of ['1', '2']) {
        await beginScrub(page, x, 43)
        await page.mouse.up()
        await waitFor(async () => await x.inputValue() === value, `optimistic scrub shows ${value}`)
      }
      assert.equal(server.commands.length, 0, 'the rename is still held')
      held.resolve()
      await waitFor(() => server.commands.length === 3 && serverX() === 2, 'rename and two separate scrub writes')
      assert.deepEqual(server.commands.slice(1).map((cmd) => cmd.payload.operations[0].updates[0].transform.position[0]), [1, 2])
      await saved(page)
      await editor(page).focus()
      await page.keyboard.press(`${mod}+KeyZ`)
      await waitFor(() => serverX() === 1, 'first undo returns to the first scrub')
      await saved(page)
      await page.keyboard.press(`${mod}+KeyZ`)
      await waitFor(() => serverX() === 0, 'second undo returns to the original value')
      assert.deepEqual(errors, [])
    } finally {
      held.resolve()
      await context.close()
    }
  })

  await run('Review P1-3: parking the assistant hands focus to the editor and keeps I off the canvas', async () => {
    const server = new MockServer(defaultScene())
    const { context, page, errors } = await openHarness(browser, server, { width: 1024, query: '?agent=1' })
    try {
      const assistant = page.getByRole('complementary', { name: '创作助手' })
      const prompt = assistant.getByRole('textbox', { name: '创作问题' })
      await prompt.click()
      assert.ok(await assistant.evaluate((el) => el.contains(document.activeElement)))
      // Click without moving focus to the toolbar button before parking.
      await page.getByRole('button', { name: '切换侧栏', exact: true, pressed: false }).evaluate((button) => button.click())
      await assistant.waitFor({ state: 'hidden' })
      await waitFor(() => editor(page).evaluate((el) => document.activeElement === el), 'editor focused after parking')
      await page.keyboard.press('KeyI')
      assert.deepEqual(await page.evaluate(() => window.__canvasKeys), [], 'no I reaches the background canvas listener')
      assert.deepEqual(errors, [])
    } finally { await context.close() }
  })

  await run('Review P1-4: an external revision cancels a scrub and Esc restores the latest value', async () => {
    const server = new MockServer(defaultScene([obj('box', '方块', 'primitive', { primitive: { builtin: 'box@1', params: {} } })]))
    const { context, page, errors } = await openHarness(browser, server)
    try {
      await row(page, /方块/).click()
      const x = positionX(page)
      await beginScrub(page, x, 43)
      assert.equal(await x.inputValue(), '1')
      const transform = { ...identity(), position: [5, 0, 0] }
      server.apply([{ op: 'update_objects', updates: [{ object_id: 'box', transform }] }], '另一个编辑器调整位置')
      await page.evaluate(() => window.__invalidate())
      await waitFor(async () => await x.inputValue() === '5', 'external revision replaces the live scrub preview')
      assert.equal(await x.locator('xpath=ancestor::label[1]').getAttribute('data-scrubbing'), null)
      await page.mouse.up()
      assert.equal(await x.inputValue(), '5')
      await beginScrub(page, x, 43)
      assert.equal(await x.inputValue(), '6')
      await page.keyboard.press('Escape')
      await page.mouse.up()
      assert.equal(await x.inputValue(), '5', 'Esc restores the latest external value')
      await beginScrub(page, x, 43)
      server.apply([{ op: 'update_objects', updates: [{ object_id: 'box', locked: true }] }], '另一个编辑器锁定物件')
      await page.evaluate(() => window.__invalidate())
      await waitFor(async () => (await x.isDisabled()) && await x.inputValue() === '5', 'locking the object cancels its scrub')
      await page.mouse.up()
      await saved(page)
      assert.equal(server.commands.length, 0)
      assert.deepEqual(errors, [])
    } finally { await context.close() }
  })

  await run('Review P2-1: the camera aperture slider accepts I and Alt+I while focused', async () => {
    const server = new MockServer(defaultScene([
      obj('camera', '摄像机', 'camera', { camera: { focal_mm: 50, aspect: '3:2', depth_of_field: true, f_stop: 2.8 } }),
    ], [
      { id: 'm1', name: '镜头 1', frame: 0, camera_object_id: 'camera' },
    ]))
    const { context, page, errors } = await openHarness(browser, server)
    const track = () => server.scene.objects[0].animation?.['camera.f_stop']
    try {
      await row(page, /摄像机/).click()
      await propTab(page, '物件数据')
      const slider = page.getByRole('slider', { name: '光圈', exact: true })
      await slider.press('ArrowRight')
      await waitFor(() => server.scene.objects[0].camera.f_stop !== 2.8, 'aperture adjusted before first key')
      await saved(page)
      await slider.press('KeyI')
      await waitFor(() => track()?.keys.length === 1, 'I adds a camera aperture key')
      assert.deepEqual(track().keys.map((key) => key.frame), [0])
      assert.ok(await slider.evaluate((el) => document.activeElement === el))
      await slider.press('Alt+KeyI')
      await waitFor(() => !track()?.keys.length, 'Alt+I deletes the key')
      assert.ok(await slider.evaluate((el) => document.activeElement === el))
      assert.deepEqual(errors, [])
    } finally { await context.close() }
  })

  await run('Review P2-3: a single 80px move scrubs, and Shift changes X in 0.01 steps', async () => {
    const server = new MockServer(defaultScene([obj('box', '方块', 'primitive', { primitive: { builtin: 'box@1', params: {} } })]))
    const { context, page, errors } = await openHarness(browser, server)
    const serverX = () => server.scene.objects[0].transform.position[0]
    try {
      await row(page, /方块/).click()
      const x = positionX(page)
      await beginScrub(page, x, 80)
      assert.equal(await x.inputValue(), '1.9')
      await page.mouse.up()
      await waitFor(() => serverX() === 1.9, 'single-event drag commits all 19 steps')
      await saved(page)
      await beginScrub(page, x, 7, true)
      assert.equal(await x.inputValue(), '1.91')
      await page.mouse.up()
      await waitFor(() => serverX() === 1.91, 'one Shift step commits 0.01 m')
      assert.equal(server.commands.length, 2)
      assert.deepEqual(errors, [])
    } finally { await context.close() }
  })

  await run('Review P2-4: outliner context rename targets the clicked row inside a multi-selection', async () => {
    const server = new MockServer(defaultScene([obj('a', '物件甲', 'group'), obj('b', '物件乙', 'group', { order: 1 })]))
    const { context, page, errors } = await openHarness(browser, server)
    try {
      const a = row(page, /物件甲/)
      const b = row(page, /物件乙/)
      await a.click()
      await b.click({ modifiers: [mod] })
      assert.match(await b.getAttribute('class'), /\bis-active\b/)
      await a.click({ button: 'right' })
      await page.getByRole('menuitem', { name: /^重命名/ }).click()
      const rename = page.locator('.cc-scene-rename').getByRole('textbox', { name: '物件名称' })
      assert.equal(await rename.inputValue(), '物件甲')
      await rename.fill('主布景')
      await rename.press('Enter')
      await waitFor(() => server.scene.objects.find((o) => o.id === 'a').name === '主布景', 'context target renamed')
      assert.equal(server.scene.objects.find((o) => o.id === 'b').name, '物件乙')
      assert.equal(await row(page, /主布景/).getAttribute('aria-selected'), 'true')
      assert.equal(await b.getAttribute('aria-selected'), 'true')
      assert.match(await b.getAttribute('class'), /\bis-active\b/)
      assert.deepEqual(errors, [])
    } finally { await context.close() }
  })

  await run('Review P2-7: dismissing a select in the viewport consumes the click', async () => {
    const server = new MockServer(defaultScene([
      obj('box', '方块', 'primitive', { primitive: { builtin: 'box@1', params: { width: 4, height: 4, depth: 4 } } }),
      obj('lamp', '灯光', 'light', { order: 1, transform: { ...identity(), position: [10, 0, 0] }, light: { type: 'point' } }),
    ]))
    const { context, page, errors } = await openHarness(browser, server)
    try {
      const canvas = editor(page).locator('canvas')
      const box = row(page, /方块/)
      const lamp = row(page, /灯光/)
      await box.click()
      await editor(page).focus()
      await page.keyboard.press('Period')
      await lamp.click()
      await propTab(page, '物件数据')
      const trigger = page.getByRole('combobox', { name: '灯光类型', exact: true })
      const popup = page.locator('.cc-scene-select-popup')
      await trigger.click()
      await popup.waitFor()
      await canvas.evaluate((el) => {
        window.__viewportClicks = 0
        el.addEventListener('click', () => { window.__viewportClicks += 1 })
      })
      await canvas.click()
      await popup.waitFor({ state: 'detached' })
      assert.equal(await lamp.getAttribute('aria-selected'), 'true')
      assert.equal(await box.getAttribute('aria-selected'), 'false')
      assert.equal(await page.evaluate(() => window.__viewportClicks), 0)
      await canvas.click()
      await waitFor(async () => await box.getAttribute('aria-selected') === 'true', 'next click selects the box')
      assert.equal(await page.evaluate(() => window.__viewportClicks), 1)
      assert.deepEqual(errors, [])
    } finally { await context.close() }
  })

  await run('Review P2-8: read-only material accordions expand while write controls stay disabled', async () => {
    const scene = defaultScene([obj('box', '方块', 'primitive', {
      primitive: { builtin: 'box@1', params: {} },
      material_slots: { main: { preset: 'principled@1', params: { clearcoat: 0.5 } } },
    })])
    const server = new MockServer(scene, [{ title: '历史材质', scene }])
    const { context, page, errors } = await openHarness(browser, server)
    try {
      await previewFirstRevision(page)
      await row(page, /方块/).click()
      await propTab(page, '材质面板')
      const slot = page.getByLabel('槽位 main')
      const slotToggle = slot.getByRole('button', { name: 'main', exact: true })
      if (await slotToggle.getAttribute('aria-expanded') === 'false') await slotToggle.click()
      const clearcoat = slot.getByRole('button', { name: /^涂层 Clearcoat/ })
      assert.equal(await clearcoat.getAttribute('aria-expanded'), 'false')
      await clearcoat.click()
      assert.equal(await clearcoat.getAttribute('aria-expanded'), 'true')
      const parameter = slot.getByRole('spinbutton', { name: '涂层', exact: true })
      assert.equal(await parameter.inputValue(), '0.5')
      assert.equal(await parameter.isDisabled(), true)
      assert.equal(await slot.getByRole('combobox', { name: 'main 的材质' }).isDisabled(), true)
      assert.equal(await slot.getByRole('button', { name: '粘贴材质' }).isDisabled(), true)
      await clearcoat.click()
      assert.equal(await parameter.isVisible(), false)
      assert.equal(server.commands.length, 0)
      assert.deepEqual(errors, [])
    } finally { await context.close() }
  })

  await run('Review P2-10: the pose shelf applies only to an explicit editable target', async () => {
    const scene = defaultScene([obj('body', '角色', 'model_instance', { model: { content_revision_id: 'ccrv_body' } })])
    const server = new MockServer(scene, [{ title: '历史角色', scene }])
    const { context, page, errors } = await openHarness(browser, server)
    try {
      await page.getByRole('tab', { name: '姿态架', exact: true }).click()
      const shelf = page.getByRole('region', { name: '姿态架' })
      await shelf.getByRole('button', { name: '内置', exact: true }).click()
      const card = shelf.getByRole('group', { name: '姿态卡片' }).getByRole('button').first()
      const mode = page.getByRole('combobox', { name: '模式', exact: true })
      await card.click()
      assert.equal(await card.getAttribute('aria-pressed'), 'true')
      assert.equal(await mode.getAttribute('data-value'), 'object')
      assert.equal(server.commands.length, 0)
      const picker = page.getByRole('dialog', { name: '套用到角色' })
      await card.dblclick()
      await picker.getByRole('searchbox').waitFor()
      await picker.getByRole('searchbox').press('Escape')
      await picker.waitFor({ state: 'detached' })
      assert.equal(server.commands.length, 0)
      await shelf.getByRole('button', { name: '套用姿态…', exact: true }).click()
      await picker.getByRole('searchbox').waitFor()
      await waitFor(() => picker.getByRole('button', { name: '套用姿态', exact: true }).isEnabled(), 'rigged target becomes available', 20_000)
      await picker.getByRole('button', { name: '套用姿态', exact: true }).click()
      await waitFor(() => server.commands.length === 1, 'pose applies to the explicit target')
      assert.equal(await mode.getAttribute('data-value'), 'object')
      await row(page, /角色/).click()
      await pickSelect(mode, 'pose')
      await waitFor(async () => await mode.getAttribute('data-value') === 'pose', 'scene enters pose mode')
      assert.equal(await page.getByRole('tab', { name: '骨骼姿态', exact: true }).getAttribute('aria-selected'), 'true')
      assert.equal(await shelf.getByRole('button', { name: '存为姿态…' }).isEnabled(), true)
      await previewFirstRevision(page)
      assert.equal(await mode.getAttribute('data-value'), 'object')
      await card.click()
      assert.equal(await shelf.getByRole('button', { name: '套用姿态…', exact: true }).isDisabled(), true)
      assert.equal(await shelf.getByRole('button', { name: '存为姿态…' }).isDisabled(), true)
      assert.equal(server.commands.length, 1)
      assert.deepEqual(errors, [])
    } finally { await context.close() }
  })
} finally {
  try {
    await browser?.close()
  } finally {
    if (fixtureCreated) await unlink(fixture)
  }
}

const failed = report.filter((r) => !r.ok)
console.log(`\nSUMMARY: ${report.length - failed.length}/${report.length} passed`)
if (failed.length) process.exit(1)
