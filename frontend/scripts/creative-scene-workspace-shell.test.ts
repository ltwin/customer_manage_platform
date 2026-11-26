import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { join } from 'node:path'
import test from 'node:test'
import ts from 'typescript'
import type { Scene, SceneObject } from '../src/creative-scene/api.ts'
import type { FaceEdit } from '../src/creative-scene/faceEdit/state.ts'
import {
  clampLayout, defaultLayout, LAYOUT_STORAGE_KEY, LEFT_WIDTH_DEFAULT, MIN_VIEWPORT_WIDTH,
  promotePanel, readLayout, resolveWorkspaceLayout, WIDE_DEFAULT_VIEWPORT_MIN, writeLayout,
  type WorkspaceLayoutInput, type WidthTier,
} from '../src/creative-scene/layout.ts'
import { materialEntry, principledID } from '../src/creative-scene/materials/catalog.ts'
import type { SceneModel } from '../src/creative-scene/models/cache.ts'
import { filterOutlineRows, outlineRows } from '../src/creative-scene/outlineRows.ts'
import type { ExportShot } from '../src/creative-scene/panels/ExportDialog.tsx'
import { enqueue, type Intent } from '../src/creative-scene/state/intents.ts'
import { createEditorStore, frameNavigation, isCurrentScrub, isObjectTab, isSceneTab, isScrubCommit, runScrubCommit, tabAvailability, type ObjectTab } from '../src/creative-scene/state/sceneStore.ts'
import { SCENE_TARGET, sceneChannelPaths, sceneChannelUnit } from '../src/creative-scene/timeline/channels.ts'
import { evaluateAt } from '../src/creative-scene/timeline/evaluate.ts'
import { keyTabScope, objectKeyStatusAt, resolveDeleteKeyTargets, resolveKeyTargets } from '../src/creative-scene/timeline/keys.ts'

// Node's type transform handles .ts. Compile JSX for the panel modules that export these helpers.
const frontendSource = new URL('../src/', import.meta.url).href
const jsxHook = registerHooks({
  load(url, context, nextLoad) {
    if (url === new URL('../src/creative-scene/components/DarkroomSelect.css', import.meta.url).href) {
      return { format: 'module', source: '', shortCircuit: true }
    }
    if (!url.startsWith(frontendSource) || !url.endsWith('.tsx')) return nextLoad(url, context)
    const file = new URL(url)
    return {
      format: 'module',
      source: ts.transpileModule(readFileSync(file, 'utf8'), {
        fileName: file.pathname,
        compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ESNext },
      }).outputText,
      shortCircuit: true,
    }
  },
})
const [{ exportableTargetIDs, intersectExportSelection }, { PRINCIPLED_PARAM_GROUPS, isMaterialParamModified }] = await Promise.all([
  import('../src/creative-scene/panels/ExportDialog.tsx'),
  import('../src/creative-scene/panels/MaterialSlots.tsx'),
]).finally(() => jsxHook.deregister())

const defaults: WorkspaceLayoutInput = {
  windowWidth: 1440, toolbarWant: true, sidebarWant: true, leftWidthWant: LEFT_WIDTH_DEFAULT,
  agentWant: true, drawerKind: null, lastOpened: 'agent',
}
const layout = (changes: Partial<WorkspaceLayoutInput>) => resolveWorkspaceLayout({ ...defaults, ...changes })
const designCases: {
  label: string
  input: Partial<WorkspaceLayoutInput>
  tier: WidthTier
  widths: [agent: number, toolbar: number, left: number, drawer: number, viewport: number]
  yields?: { agent?: boolean; toolbar?: boolean; left?: boolean; drawer?: boolean }
}[] = [
  { label: '1440 agent', input: {}, tier: 'wide', widths: [392, 40, 312, 0, 696] },
  { label: '1440 agent + history', input: { drawerKind: 'history' }, tier: 'wide', widths: [392, 40, 0, 280, 728], yields: { left: true } },
  { label: '1440 agent + code', input: { drawerKind: 'code' }, tier: 'wide', widths: [392, 40, 0, 360, 648], yields: { left: true } },
  { label: '1440 code', input: { agentWant: false, drawerKind: 'code', lastOpened: 'drawer' }, tier: 'wide', widths: [0, 40, 312, 360, 728] },
  { label: '1280 agent', input: { windowWidth: 1280 }, tier: 'medium', widths: [368, 36, 256, 0, 620] },
  { label: '1280 agent + code', input: { windowWidth: 1280, drawerKind: 'code' }, tier: 'medium', widths: [368, 0, 0, 360, 552], yields: { left: true, toolbar: true } },
  { label: '1200 agent', input: { windowWidth: 1200 }, tier: 'medium', widths: [368, 36, 256, 0, 540] },
  { label: '1200 agent + history', input: { windowWidth: 1200, drawerKind: 'history' }, tier: 'medium', widths: [368, 0, 0, 280, 552], yields: { left: true, toolbar: true } },
  { label: '1200 drawer opens last', input: { windowWidth: 1200, drawerKind: 'code', lastOpened: 'drawer' }, tier: 'medium', widths: [0, 36, 256, 360, 548], yields: { agent: true } },
  { label: '1200 agent opens last', input: { windowWidth: 1200, drawerKind: 'code' }, tier: 'medium', widths: [368, 36, 256, 0, 540], yields: { drawer: true } },
  { label: '1024 agent', input: { windowWidth: 1024 }, tier: 'narrow', widths: [360, 0, 0, 0, 664], yields: { left: true, toolbar: true } },
  { label: '1024 left opens last', input: { windowWidth: 1024, lastOpened: 'left' }, tier: 'narrow', widths: [0, 0, 280, 0, 744], yields: { agent: true, toolbar: true } },
  { label: '1024 drawer opens last', input: { windowWidth: 1024, drawerKind: 'code', lastOpened: 'drawer' }, tier: 'narrow', widths: [0, 0, 0, 360, 664], yields: { agent: true, left: true, toolbar: true } },
  { label: '1024 agent opens last', input: { windowWidth: 1024, drawerKind: 'code' }, tier: 'narrow', widths: [360, 0, 0, 0, 664], yields: { left: true, drawer: true, toolbar: true } },
]

for (const { label, input, tier, widths, yields = {} } of designCases) {
  test(`workspace layout at ${label}`, () => {
    const [agentWidth, tpanelWidth, leftWidth, drawerWidth, viewportWidth] = widths
    assert.deepEqual(layout(input), {
      tier, agentWidth, tpanelWidth, leftWidth, drawerWidth, viewportWidth,
      agentParked: !!yields.agent,
      drawerAutoHidden: !!yields.drawer,
      leftAutoCollapsed: !!yields.left,
      tpanelAutoCollapsed: !!yields.toolbar,
      compactHeader: viewportWidth < 760,
    })
    assert.ok(viewportWidth >= MIN_VIEWPORT_WIDTH)
    const requestedWidth = { agent: agentWidth, drawer: drawerWidth, left: leftWidth }[input.lastOpened ?? defaults.lastOpened ?? 'left']
    assert.ok(requestedWidth > 0, 'the last-opened panel is visible')
  })
}

test('closing a temporary drawer restores the highest-priority requested panel at 1024 px', () => {
  let panelOrder = createEditorStore('auto').getState().panelOrder
  const narrow = (agentWant: boolean, drawerKind: WorkspaceLayoutInput['drawerKind'] = null) => {
    const { agentWidth, leftWidth, drawerWidth, viewportWidth, agentParked } = layout({ windowWidth: 1024, panelOrder, agentWant, drawerKind })
    return [agentWidth, leftWidth, drawerWidth, viewportWidth, agentParked]
  }
  assert.deepEqual(narrow(false), [0, 280, 0, 744, false])
  panelOrder = promotePanel(panelOrder, 'agent')
  assert.deepEqual(narrow(true), [360, 0, 0, 664, false])
  panelOrder = promotePanel(panelOrder, 'left')
  assert.deepEqual(narrow(true), [0, 280, 0, 744, true])
  panelOrder = promotePanel(panelOrder, 'drawer')
  assert.deepEqual(narrow(true, 'history'), [0, 0, 280, 744, true])
  assert.deepEqual(narrow(true), [0, 280, 0, 744, true])
})

test('the tiny layout gives the full width to the viewport', () => {
  const { leftWidth, tpanelWidth, drawerWidth, agentWidth, viewportWidth, leftAutoCollapsed } = layout({ windowWidth: 390, drawerKind: 'history' })
  assert.deepEqual({ leftWidth, tpanelWidth, drawerWidth, agentWidth, viewportWidth, leftAutoCollapsed }, {
    leftWidth: 0, tpanelWidth: 0, drawerWidth: 0, agentWidth: 0, viewportWidth: 390, leftAutoCollapsed: true,
  })
})

test('separate scrub commits stay separate behind a sent intent while typing still folds', () => {
  const sent: Intent = { id: 'sent', createdAt: '', state: 'sent', label: 'rename', expected: {}, ops: [{ op: 'update_objects', updates: [{ object_id: 'other', name: '布景' }] }] }
  const update = (queue: Intent[], x: number) => enqueue(queue, {
    id: `pos-${x}`, createdAt: '', state: 'pending', label: 'position', expected: {},
    merge: isScrubCommit() ? undefined : 'pos.0',
    ops: [{ op: 'update_objects', updates: [{ object_id: 'box', transform: { position: [x, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] } }] }],
  }).queue
  const scrubbed = runScrubCommit(() => update(runScrubCommit(() => update([sent], 1)), 2))
  assert.deepEqual(scrubbed.map((entry) => entry.id), ['sent', 'pos-1', 'pos-2'])
  assert.deepEqual(scrubbed.map((entry) => entry.merge), [undefined, undefined, undefined])
  assert.throws(() => runScrubCommit(() => { throw new Error('commit failed') }), /commit failed/)
  assert.equal(isScrubCommit(), false)
  const typed = update(update([sent], 1), 2)
  assert.deepEqual(typed.map((entry) => entry.id), ['sent', 'pos-1'])
  assert.deepEqual(typed[1].ops, scrubbed[2].ops)
})

test('a scrub can release against its start or a preview echo, but an external value invalidates it', () => {
  assert.equal(isCurrentScrub({ startValue: 0, lastPreview: null }, 0), true)
  assert.equal(isCurrentScrub({ startValue: 0, lastPreview: null }, 1), false)
  assert.equal(isCurrentScrub({ startValue: 0, lastPreview: 1 }, 0), true)
  assert.equal(isCurrentScrub({ startValue: 0, lastPreview: 1 }, 1), true)
  assert.equal(isCurrentScrub({ startValue: 0, lastPreview: 1 }, 5), false)
})

test('closing a competing panel or widening the window restores requested widths when there is room', () => {
  assert.ok(layout({}).viewportWidth >= WIDE_DEFAULT_VIEWPORT_MIN)
  for (const windowWidth of [1024, 1200]) {
    const withDrawer = { ...defaults, windowWidth, drawerKind: 'code', lastOpened: 'drawer' } as const
    const withAgent = { ...withDrawer, lastOpened: 'agent' } as const
    assert.equal(resolveWorkspaceLayout(withDrawer).agentParked, true)
    assert.equal(resolveWorkspaceLayout({ ...withDrawer, drawerKind: null }).agentParked, false)
    assert.equal(resolveWorkspaceLayout(withAgent).drawerAutoHidden, true)
    assert.ok(resolveWorkspaceLayout({ ...withAgent, agentWant: false }).drawerWidth > 0)
    assert.ok(resolveWorkspaceLayout({ ...withAgent, agentWant: false, drawerKind: null }).leftWidth > 0)
    const wide = resolveWorkspaceLayout({ ...withDrawer, windowWidth: 1440 })
    assert.deepEqual([wide.agentWidth, wide.tpanelWidth, wide.drawerWidth], [392, 40, 360])
    assert.equal(wide.agentParked, false)
    assert.equal(wide.drawerAutoHidden, false)
    assert.equal(wide.tpanelAutoCollapsed, false)
    assert.equal(resolveWorkspaceLayout({ ...withDrawer, windowWidth: 1440, drawerKind: null }).leftWidth, 312)
  }

  const drawerFirst = layout({ windowWidth: 1024, drawerKind: 'history', lastOpened: 'drawer' })
  assert.deepEqual([drawerFirst.agentWidth, drawerFirst.leftWidth, drawerFirst.drawerWidth], [0, 0, 280])
  const leftFirst = layout({ windowWidth: 1024, drawerKind: 'history', lastOpened: 'left' })
  assert.deepEqual([leftFirst.agentWidth, leftFirst.leftWidth, leftFirst.drawerWidth], [0, 280, 0])
  assert.equal(leftFirst.drawerAutoHidden, true)
  const leftFitsWithHistory = layout({ windowWidth: 1080, drawerKind: 'history', lastOpened: 'left' })
  assert.deepEqual([leftFitsWithHistory.leftWidth, leftFitsWithHistory.drawerWidth, leftFitsWithHistory.viewportWidth], [280, 280, 520])
  const mediumLeft = layout({ windowWidth: 1200, drawerKind: 'code', lastOpened: 'left' })
  assert.deepEqual([mediumLeft.agentWidth, mediumLeft.leftWidth, mediumLeft.drawerWidth], [368, 256, 0])
  assert.equal(mediumLeft.drawerAutoHidden, true)
  const wideLeftOverDrawer = layout({ windowWidth: 1440, drawerKind: 'code', lastOpened: 'left' })
  assert.deepEqual([wideLeftOverDrawer.agentWidth, wideLeftOverDrawer.leftWidth, wideLeftOverDrawer.drawerWidth], [392, 312, 0])
  assert.equal(wideLeftOverDrawer.drawerAutoHidden, true)
})

test('panel preferences stay intact while the viewport budget converges at each tier', () => {
  const input = Object.freeze({ ...defaults, windowWidth: 1544, leftWidthWant: 440, drawerKind: 'history' } as const)
  assert.equal(resolveWorkspaceLayout(input).leftWidth, 312, 'partially shrink a dock that can still fit')
  assert.equal(resolveWorkspaceLayout({ ...input, drawerKind: null }).leftWidth, 440)
  assert.equal(layout({ windowWidth: 760, sidebarWant: false }).agentWidth, 0)
  assert.equal(layout({ windowWidth: 760, sidebarWant: false }).compactHeader, false)
  assert.equal(layout({ windowWidth: 759, sidebarWant: false }).compactHeader, true)
  const closed = layout({ sidebarWant: false, agentWant: false, toolbarWant: false })
  assert.deepEqual([closed.leftAutoCollapsed, closed.agentParked, closed.tpanelAutoCollapsed], [false, false, false])

  for (const windowWidth of [1024, 1100, 1199, 1200, 1280, 1439, 1440, 1600]) {
    for (const drawerKind of [null, 'code', 'history'] as const) {
      for (const lastOpened of ['left', 'agent', 'drawer'] as const) {
        for (const leftWidthWant of [1, 312, 1000]) {
          const out = layout({ windowWidth, drawerKind, lastOpened, leftWidthWant })
          assert.ok(out.viewportWidth >= MIN_VIEWPORT_WIDTH, `${windowWidth}, ${drawerKind}, ${lastOpened}, ${leftWidthWant}`)
          if (lastOpened === 'left') assert.ok(out.leftWidth > 0, `left visible at ${windowWidth}, ${drawerKind}`)
          if (lastOpened === 'agent') assert.ok(out.agentWidth > 0, `agent visible at ${windowWidth}, ${drawerKind}`)
          if (lastOpened === 'drawer' && drawerKind) assert.ok(out.drawerWidth > 0, `drawer visible at ${windowWidth}, ${drawerKind}`)
        }
      }
    }
  }
})

test('stored layout sizes are clamped and missing, corrupt or blocked storage falls back', () => {
  const defaults = { leftWidth: 312, outlinerRatio: 0.36, bottomHeight: 248 }
  assert.deepEqual(defaultLayout(), defaults)
  assert.deepEqual(readLayout(), defaults)
  const data = new Map<string, string>()
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value) },
  }
  assert.deepEqual(readLayout(storage), defaults)
  storage.setItem(LAYOUT_STORAGE_KEY, '{bad')
  assert.deepEqual(readLayout(storage), defaults)
  storage.setItem(LAYOUT_STORAGE_KEY, 'null')
  assert.deepEqual(readLayout(storage), defaults)
  storage.setItem(LAYOUT_STORAGE_KEY, '{"leftWidth":350,"outlinerRatio":"0.22"}')
  assert.deepEqual(readLayout(storage), { ...defaults, leftWidth: 350 })
  assert.deepEqual(clampLayout({ leftWidth: NaN, outlinerRatio: Infinity, bottomHeight: -1 }), { ...defaults, bottomHeight: 150 })
  assert.deepEqual(clampLayout({ leftWidth: -50, outlinerRatio: 2, bottomHeight: 500 }), { leftWidth: 260, outlinerRatio: 0.68, bottomHeight: 440 })
  const clamped = { leftWidth: 440, outlinerRatio: 0.18, bottomHeight: 150 }
  writeLayout(storage, { leftWidth: 1000, outlinerRatio: -0.1, bottomHeight: 0 })
  assert.equal(storage.getItem(LAYOUT_STORAGE_KEY), JSON.stringify(clamped))
  assert.deepEqual(readLayout(storage), clamped)
  assert.deepEqual(readLayout({ getItem: () => { throw new Error('blocked') } }), defaults)
  assert.doesNotThrow(() => writeLayout({ setItem: () => { throw new Error('quota') } }, defaults))
  assert.doesNotThrow(() => writeLayout(undefined, defaults))
})

const object = (id: string, kind: SceneObject['kind'] = 'primitive'): SceneObject => ({
  id, kind, name: id, order: 0, parent_id: null,
  transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
  visible: true, locked: false,
})

test('outline search preserves row order, depth and every ancestor of a match', () => {
  const groupA = object('groupA', 'group')
  const groupB = { ...object('groupB', 'group'), parent_id: groupA.id }
  const lamp = { ...object('lamp', 'light'), parent_id: groupB.id }
  const box = { ...object('box'), parent_id: groupB.id, order: 1 }
  const unnamed = { ...object('unnamed_empty'), name: '', parent_id: groupA.id, order: 1 }
  const nullName = { ...object('unnamed_null'), name: null, order: 1 }
  const rows = outlineRows([box, nullName, unnamed, lamp, groupB, groupA])
  const [root, nested, leaf, sibling, empty, missing] = [
    { object: groupA, depth: 0 },
    { object: groupB, depth: 1 },
    { object: lamp, depth: 2 },
    { object: box, depth: 2 },
    { object: unnamed, depth: 1 },
    { object: nullName, depth: 0 },
  ]

  for (const query of ['', ' \t\n']) {
    assert.deepEqual(filterOutlineRows(rows, query), [root, nested, leaf, sibling, empty, missing])
  }
  assert.deepEqual(filterOutlineRows(rows, 'LAMP'), [root, nested, leaf])
  assert.deepEqual(filterOutlineRows(rows, 'groupA'), [root])
  assert.deepEqual(filterOutlineRows(rows, 'groupB'), [root, nested])
  assert.deepEqual(filterOutlineRows(rows, '未命名'), [root, empty, missing])
  assert.deepEqual(filterOutlineRows(rows, 'no match'), [])
})

test('creative scene source contains no native JSX select tags', () => {
  const root = new URL('../src/creative-scene/', import.meta.url)
  const nativeSelectFiles = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((file) => /<select(?:\s|>|\/)/.test(readFileSync(file, 'utf8')))

  assert.deepEqual(nativeSelectFiles.sort(), [])
})

test('export targets follow current shot bindings and fall back to cameras only without shots', () => {
  const cameras = [object('camera_1', 'camera'), object('camera_2', 'camera')]
  const shots: ExportShot[] = [1, 2, 3].map((n) => ({ id: `shot_${n}`, title: `镜头 ${n}`, bound: true }))
  const afterCameraDeletion = shots.map((s) => s.id === 'shot_2' ? { ...s, bound: false } : s)

  assert.deepEqual(exportableTargetIDs(afterCameraDeletion, cameras), ['shot_1', 'shot_3'])
  assert.deepEqual(intersectExportSelection(undefined, afterCameraDeletion, cameras), ['shot_1', 'shot_3'])
  assert.deepEqual(intersectExportSelection(['shot_2'], shots, cameras), ['shot_2'])
  assert.deepEqual(intersectExportSelection(['shot_2'], afterCameraDeletion, cameras), [])
  assert.deepEqual(intersectExportSelection(new Set(['shot_3', 'shot_1']), shots, cameras), ['shot_1', 'shot_3'])
  assert.deepEqual(intersectExportSelection([], shots, cameras), [])
  assert.deepEqual(exportableTargetIDs(shots.map((s) => ({ ...s, bound: false })), cameras), [])
  assert.deepEqual(exportableTargetIDs([], cameras), ['camera_1', 'camera_2'])
  assert.deepEqual(intersectExportSelection(undefined, [], cameras), ['camera_1', 'camera_2'])
})

test('seven Principled BSDF groups cover the catalog keys exactly once', () => {
  const keys = PRINCIPLED_PARAM_GROUPS.flatMap((g) => g.keys)
  assert.equal(PRINCIPLED_PARAM_GROUPS.length, 7)
  assert.equal(new Set(keys).size, 21)
  assert.deepEqual(keys, Object.keys(materialEntry(principledID)!.params))
})

test('material modification indicators compare numbers, colors and booleans to their defaults', () => {
  const { roughness, color, vertex_color } = materialEntry(principledID)!.params
  assert.equal(isMaterialParamModified(roughness, 0.5), false)
  assert.equal(isMaterialParamModified(roughness, 0.5000001), false)
  assert.equal(isMaterialParamModified(roughness, 0.50001), true)
  assert.equal(isMaterialParamModified(roughness, '0.7'), false)
  assert.equal(isMaterialParamModified(color, '#CCCCCC'), false)
  assert.equal(isMaterialParamModified(color, '#cc0000'), true)
  assert.equal(isMaterialParamModified(vertex_color, false), false)
  assert.equal(isMaterialParamModified(vertex_color, true), true)
})

const scene: Scene = {
  environment: { sky: { kind: 'procedural' }, ambient: { color: '#ffffff', intensity: 0.4 }, fog: null },
  render: {
    mode: 'clay', engine: 'workbench', resolution: '2k', transparent_background: false,
    exposure_ev: 0, exposure_ev100: 15, exposure_mode: 'ambient', exposure_compensation: 0,
  },
  timeline: { fps: 24, markers: [] },
  objects: [object('box')],
}
const objectTabs = ['object', 'data', 'pose', 'material'] as const
const ambientPath = 'environment.ambient.intensity'
const exposurePath = 'render.exposure_ev'

test('insert and delete use all seven properties tabs and output never targets exposure', () => {
  const selected = ['box']
  const animation = {
    [ambientPath]: { keys: [{ frame: 0, value: 0.4 }] },
    [exposurePath]: { keys: [{ frame: 0, value: 0 }] },
  }
  const stored = { ...scene, animation }
  const unkeyed = { [SCENE_TARGET]: { [ambientPath]: 0.8 } }
  const baseline = { [SCENE_TARGET]: { [exposurePath]: 0 } }
  const target = (...paths: string[]) => ({ ids: [SCENE_TARGET], paths })

  assert.equal(keyTabScope('output'), 'none')
  assert.equal(isSceneTab('output'), true)
  for (const ids of [selected, []]) {
    assert.equal(resolveKeyTargets(stored, ids, 'output', unkeyed, baseline), null)
    assert.equal(resolveKeyTargets(stored, ids, 'output', {}, {}), null)
    assert.equal(resolveDeleteKeyTargets(stored, ids, 'output'), null)
  }
  for (const tab of objectTabs) {
    assert.equal(keyTabScope(tab), 'object')
    assert.equal(isObjectTab(tab), true)
    assert.deepEqual(resolveKeyTargets(stored, selected, tab, unkeyed, baseline), { ids: selected })
    assert.deepEqual(resolveKeyTargets(stored, [], tab, unkeyed, baseline), target(ambientPath, exposurePath))
    assert.equal(resolveKeyTargets(stored, [], tab, {}, {}), null)
    assert.deepEqual(resolveDeleteKeyTargets(stored, selected, tab), { ids: selected })
    assert.equal(resolveDeleteKeyTargets(stored, [], tab), null)
  }
  for (const [tab, path] of [['environment', ambientPath], ['render', exposurePath]] as const) {
    assert.equal(keyTabScope(tab), tab)
    assert.equal(isSceneTab(tab), true)
    assert.deepEqual(resolveKeyTargets(stored, selected, tab, unkeyed, baseline), target(path))
    assert.deepEqual(resolveDeleteKeyTargets(stored, selected, tab), target(path))
    assert.equal(resolveDeleteKeyTargets(scene, selected, tab), null)
  }
  const environmentPaths = sceneChannelPaths(scene).filter((path) => sceneChannelUnit(path) === 'environment')
  assert.ok(environmentPaths.length > 1)
  assert.deepEqual(resolveKeyTargets(scene, selected, 'environment', {}, {}), target(...environmentPaths))
  assert.deepEqual(resolveKeyTargets(scene, selected, 'render', {}, {}), target(exposurePath))
})

test('history preview blocks frame and shot navigation without touching live edits or camera', () => {
  const ui = createEditorStore('auto')
  const live = { frame: 4, cameraView: 'cam-a', lastCamera: 'cam-a', unkeyed: { box: { visible: false } }, baseline: { box: { visible: true } } }
  ui.setState({ ...live, preview: { revision: '1', scene, models: {} } })
  const before = ui.getState()
  assert.equal(frameNavigation(before, 20), null)
  assert.equal(frameNavigation(before, 20, 'cam-b'), null)
  assert.equal(frameNavigation(before, 4, 'cam-b'), null)
  assert.strictEqual(ui.getState(), before)
  ui.setState({ preview: null })
  assert.deepEqual(frameNavigation(ui.getState(), 4, 'cam-b'), { cameraView: 'cam-b', lastCamera: 'cam-b' })
  const next = frameNavigation(ui.getState(), 20, 'cam-b')
  assert.deepEqual(next, {
    frame: 20, unkeyed: {}, baseline: {}, cameraView: 'cam-b', lastCamera: 'cam-b',
    activeDraftMeta: { markerID: null },
    stashedDrafts: {
      'frame:4': { key: 'frame:4', frame: 4, markerID: null, unkeyed: live.unkeyed, baseline: live.baseline },
    },
  })
  assert.ok(next)
  ui.setState(next)
  assert.deepEqual(frameNavigation(ui.getState(), 4), {
    frame: 4, unkeyed: live.unkeyed, baseline: live.baseline,
    activeDraftMeta: { markerID: null }, stashedDrafts: {},
  })
})

test('object key status uses the stored snapshot, with live unkeyed changes taking precedence', () => {
  const box = {
    ...object('box'),
    animation: {
      'transform.position': { keys: [{ frame: 0, value: [0, 0, 0] }, { frame: 20, value: [2, 0, 0] }] },
      visible: { keys: [{ frame: 10, value: true }] },
    },
  }
  const emptyTrack = { ...object('empty'), animation: { visible: { keys: [] } } }
  const stored = { ...scene, objects: [box, emptyTrack, object('plain')] }
  assert.deepEqual([...objectKeyStatusAt(stored, 10)], [['box', 'key']])
  assert.deepEqual([...objectKeyStatusAt(stored, 5)], [['box', 'animated']])
  assert.deepEqual(evaluateAt(stored, 5).objects[0].transform.position, [0.5, 0, 0])
  assert.equal('animation' in evaluateAt(stored, 5).objects[0], false)
  assert.deepEqual([...objectKeyStatusAt(stored, 10, {
    box: { visible: false }, empty: { visible: undefined }, plain: { visible: undefined },
  })], [['box', 'changed']])
  assert.deepEqual([...objectKeyStatusAt(stored, 20, { plain: { visible: false } })], [['box', 'key'], ['plain', 'changed']])

  const historical = { ...stored, objects: [{ ...box, animation: { visible: { keys: [{ frame: 5, value: false }] } } }] }
  assert.equal(objectKeyStatusAt(historical, 5).get('box'), 'key')
  assert.equal(objectKeyStatusAt(historical, 10).get('box'), 'animated')
  assert.equal(objectKeyStatusAt(historical, 10).get('plain'), undefined)
})

test('object tabs follow object type, skeleton, locking and face edit', () => {
  const model: SceneModel = {
    content_id: 'model', usable: true, generator: null, name_hint: null, faces: null,
    manifest: {
      bounds: { min: [0, 0, 0], max: [1, 1, 1] }, triangles: 1, slots: [], parts: [], anchors: [],
      skeleton: { fingerprint: 'skeleton', joints: [{ node: 0, parent: null, name: 'root' }] },
    },
  }
  const instance = object('model', 'model_instance')
  const cases: [SceneObject | undefined, SceneModel | undefined, readonly ObjectTab[]][] = [
    [undefined, undefined, []],
    [object('camera', 'camera'), undefined, ['object', 'data']],
    [object('light', 'light'), undefined, ['object', 'data']],
    [object('box'), undefined, ['object', 'data', 'material']],
    [object('volume', 'volume'), undefined, ['object', 'data']],
    [object('group', 'group'), undefined, ['object']],
    [instance, { ...model, manifest: null }, ['object', 'data', 'material']],
    [instance, model, ['object', 'data', 'pose', 'material']],
    [{ ...instance, locked: true }, model, ['object', 'data', 'material']],
    [{ ...instance, model: { builtin: 'body' } }, undefined, ['object', 'data', 'pose', 'material']],
  ]
  for (const [active, loaded, enabled] of cases) {
    const availability = tabAvailability(active, loaded)
    assert.deepEqual(objectTabs.filter((tab) => availability[tab].enabled), enabled, active?.id)
    for (const tab of objectTabs) {
      if (!availability[tab].enabled) assert.ok(availability[tab].reason)
    }
  }
  const faceEdit: FaceEdit = { objectID: 'box', source: 'box', selected: {}, added: [] }
  assert.equal(tabAvailability(undefined, undefined, faceEdit).material.enabled, true)
  assert.equal(tabAvailability(object('group', 'group'), undefined, faceEdit).material.enabled, true)
  assert.equal(tabAvailability(undefined, undefined, null).object.reason, '选中物件后在这里调整')
  assert.equal(tabAvailability(object('group', 'group'), undefined).data.reason, '空组不包含物件数据')
  assert.equal(tabAvailability(instance, undefined).pose.reason, '选中带骨骼的角色可查看或编辑姿态')
  assert.equal(tabAvailability(object('camera', 'camera'), undefined).material.reason, '此物件类型不包含材质槽')
})
