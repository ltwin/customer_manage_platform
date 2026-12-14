import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  clampImageLayout,
  defaultImageLayout,
  IMAGE_MIN_VIEWPORT_WIDTH,
  promoteImagePanel,
  readImageLayout,
  resolveImageLayout,
  writeImageLayout,
} from '../src/creative-image/ui/layout.ts'
import {
  IMAGE_SHORTCUTS,
  resolveImageShortcut,
} from '../src/creative-image/state/keymap.ts'

const frontendRoot = fileURLToPath(new URL('..', import.meta.url))
const imageRoot = join(frontendRoot, 'src', 'creative-image')

function walk(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(p))
    else out.push(p)
  }
  return out
}

test('Locked Layout 01 holds viewportWidth >= 520 at 1440 / 1280 / 1024px and preserves 36px tool rail under 1200px', () => {
  // Wide (1440px): 40px rail + 312px dock + 392px AgentPanel -> 696px viewport
  const wide = resolveImageLayout({
    windowWidth: 1440,
    dockWant: true,
    dockWidthWant: 312,
    agentWant: true,
    drawerKind: null,
  })
  assert.equal(wide.tier, 'wide')
  assert.equal(wide.toolRailWidth, 40)
  assert.equal(wide.dockWidth, 312)
  assert.equal(wide.agentWidth, 392)
  assert.equal(wide.viewportWidth, 696)
  assert.ok(wide.viewportWidth >= IMAGE_MIN_VIEWPORT_WIDTH)
  assert.equal(wide.dockAutoCollapsed, false)
  assert.equal(wide.agentParked, false)

  // Medium (1280px): 36px rail + 256px compact dock + 368px AgentPanel -> 620px viewport
  const med = resolveImageLayout({
    windowWidth: 1280,
    dockWant: true,
    dockWidthWant: 312,
    agentWant: true,
    drawerKind: null,
  })
  assert.equal(med.tier, 'medium')
  assert.equal(med.toolRailWidth, 36)
  assert.equal(med.dockWidth, 256)
  assert.equal(med.agentWidth, 368)
  assert.equal(med.viewportWidth, 620)
  assert.ok(med.viewportWidth >= IMAGE_MIN_VIEWPORT_WIDTH)

  // Narrow (1024px) with Agent promoted: 36px rail stays visible, dock auto-collapses, Agent gets 360px -> 628px viewport
  const narrowAgent = resolveImageLayout({
    windowWidth: 1024,
    dockWant: true,
    dockWidthWant: 312,
    agentWant: true,
    drawerKind: null,
    panelOrder: promoteImagePanel(['dock', 'agent', 'drawer'], 'agent'),
  })
  assert.equal(narrowAgent.tier, 'narrow')
  assert.equal(narrowAgent.toolRailWidth, 36)
  assert.equal(narrowAgent.dockWidth, 0)
  assert.equal(narrowAgent.dockAutoCollapsed, true)
  assert.equal(narrowAgent.agentWidth, 360)
  assert.equal(narrowAgent.agentParked, false)
  assert.equal(narrowAgent.viewportWidth, 628)
  assert.ok(narrowAgent.viewportWidth >= IMAGE_MIN_VIEWPORT_WIDTH)

  // Narrow (1024px) clicking collapsed dock capsule promotes dock -> Agent parks cleanly, 36px rail persists
  const narrowDock = resolveImageLayout({
    windowWidth: 1024,
    dockWant: true,
    dockWidthWant: 312,
    agentWant: true,
    drawerKind: null,
    panelOrder: promoteImagePanel(['agent', 'dock', 'drawer'], 'dock'),
  })
  assert.equal(narrowDock.toolRailWidth, 36)
  assert.equal(narrowDock.dockWidth, 280)
  assert.equal(narrowDock.dockAutoCollapsed, false)
  assert.equal(narrowDock.agentWidth, 0)
  assert.equal(narrowDock.agentParked, true)
  assert.equal(narrowDock.viewportWidth, 708)
  assert.ok(narrowDock.viewportWidth >= IMAGE_MIN_VIEWPORT_WIDTH)
})

test('Layout persistence clamps corrupt or out-of-range split handle values cleanly', () => {
  const mem = new Map<string, string>()
  const storage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => {
      mem.set(k, v)
    },
  }
  assert.deepEqual(readImageLayout(storage), defaultImageLayout())
  writeImageLayout(storage, { dockWidth: 9999, propsRatio: -5 })
  assert.deepEqual(readImageLayout(storage), { dockWidth: 440, propsRatio: 0.18 })
  mem.set('creative-image-layout:v1', '{not valid json')
  assert.deepEqual(readImageLayout(storage), defaultImageLayout())
  assert.deepEqual(clampImageLayout({ dockWidth: NaN, propsRatio: Infinity }), defaultImageLayout())
})

test('Shortcut table covers all I1 tools, ordinary-tab alternatives, and modal commit/cancel', () => {
  const keys = new Set(IMAGE_SHORTCUTS.map((s) => s.action))
  for (const required of [
    'tool:move',
    'tool:transform',
    'tool:crop',
    'tool:hand',
    'tool:zoom',
    'edit:undo',
    'edit:redo',
    'layer:new-dialog',
    'view:fit',
    'view:actual',
    'doc:close',
  ] as const) {
    assert.ok(keys.has(required), `missing shortcut ${required}`)
  }

  const base = { metaKey: false, ctrlKey: false, shiftKey: false, altKey: false }
  assert.equal(resolveImageShortcut({ ...base, key: 'v' }, { hasActiveModalMode: false }), 'tool:move')
  assert.equal(resolveImageShortcut({ ...base, key: 'T', shiftKey: true }, { hasActiveModalMode: false }), 'tool:transform')
  assert.equal(resolveImageShortcut({ ...base, key: 't', metaKey: true }, { hasActiveModalMode: false }), 'tool:transform')
  assert.equal(resolveImageShortcut({ ...base, key: 'c' }, { hasActiveModalMode: false }), 'tool:crop')
  assert.equal(resolveImageShortcut({ ...base, key: 'h' }, { hasActiveModalMode: false }), 'tool:hand')
  assert.equal(resolveImageShortcut({ ...base, key: 'z' }, { hasActiveModalMode: false }), 'tool:zoom')
  assert.equal(resolveImageShortcut({ ...base, key: 'z', metaKey: true }, { hasActiveModalMode: false }), 'edit:undo')
  assert.equal(resolveImageShortcut({ ...base, key: 'z', metaKey: true, shiftKey: true }, { hasActiveModalMode: false }), 'edit:redo')
  assert.equal(resolveImageShortcut({ ...base, key: 'W', shiftKey: true }, { hasActiveModalMode: false }), 'doc:close')
  assert.equal(resolveImageShortcut({ ...base, key: '1', shiftKey: true }, { hasActiveModalMode: false }), 'view:fit')
  assert.equal(resolveImageShortcut({ ...base, key: '0', shiftKey: true }, { hasActiveModalMode: false }), 'view:actual')
  assert.equal(resolveImageShortcut({ ...base, key: 'Enter' }, { hasActiveModalMode: true }), 'mode:commit')
  assert.equal(resolveImageShortcut({ ...base, key: 'Escape' }, { hasActiveModalMode: true }), 'mode:cancel')
  assert.equal(resolveImageShortcut({ ...base, key: 'Enter' }, { hasActiveModalMode: false }), null)
  assert.equal(resolveImageShortcut({ ...base, key: 'v', isComposing: true }, { hasActiveModalMode: false }), null)
})

test('creative-image UI obeys zero native <select>, zero backdrop-filter, and lazy WorkspacePage isolation', () => {
  const files = walk(imageRoot)
  for (const file of files) {
    const rel = relative(frontendRoot, file)
    const src = readFileSync(file, 'utf8')
    if (file.endsWith('.tsx')) {
      assert.doesNotMatch(src, /<select[\s>]/i, `${rel} must use DarkroomSelect, never native <select>`)
    }
    if (file.endsWith('.css')) {
      const stripped = src.replace(/\/\*[\s\S]*?\*\//g, '')
      assert.doesNotMatch(stripped, /backdrop-filter/i, `${rel} must not use backdrop-filter (DESIGN.md v6)`)
    }
  }

  const workspace = readFileSync(join(frontendRoot, 'src', 'creative-canvas', 'editor', 'WorkspacePage.tsx'), 'utf8')
  // Only type-only import + dynamic import() are allowed for creative-image in WorkspacePage.
  const staticRuntimeImports = [...workspace.matchAll(/^\s*import\s+(?!type\b)[^;\n]*from\s+['"][^'"]*creative-image/gm)]
  assert.equal(staticRuntimeImports.length, 0, 'WorkspacePage must lazy-load creative-image with zero static runtime imports')
  assert.match(workspace, /import\(['"]\.\.\/\.\.\/creative-image\/ImageEditor\.tsx['"]\)/)
})
