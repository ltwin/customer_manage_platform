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

test('图层快捷键兼容 Ctrl、Command、Option 产生的特殊字符和浏览器备用键', async () => {
  const { shortcutLabel } = await import('../src/creative-image/state/keymap.ts')
  const input = { key: 'n', shiftKey: false, altKey: false, metaKey: false, ctrlKey: false }
  const resolve = (args: Partial<typeof input> & { code?: string }, active = false) =>
    resolveImageShortcut({ ...input, ...args }, { hasActiveModalMode: active })
  for (const mod of [{ metaKey: true }, { ctrlKey: true }]) {
    assert.equal(resolve(mod), 'layer:new')
    assert.equal(resolve({ ...mod, shiftKey: true }), 'layer:new-dialog')
    assert.equal(resolve({ ...mod, key: 'i' }), 'paint:invert')
    assert.equal(resolve({ ...mod, key: '2' }), 'layer:image')
    assert.equal(resolve({ ...mod, key: '¥', code: 'Backslash' }), 'layer:mask')
    assert.equal(resolve({ ...mod, key: '¥', code: 'Backslash' }, true), null)
    assert.equal(resolve({ ...mod, key: 'I', shiftKey: true }), 'selection:invert')
    assert.equal(resolve({ ...mod, altKey: true, key: '©', code: 'KeyG' }), 'layer:clip')
    assert.equal(resolve({ ...mod, key: 'j' }), 'layer:duplicate')
    assert.equal(resolve({ ...mod, key: 'g' }), 'layer:group')
    assert.equal(resolve({ ...mod, key: 'g', shiftKey: true }), 'layer:ungroup')
    assert.equal(resolve({ ...mod, key: ']' }), 'layer:up')
    assert.equal(resolve({ ...mod, key: '{', shiftKey: true }), 'layer:bottom')
    assert.equal(resolve({ ...mod, key: 'i' }, true), null)
    assert.equal(resolve({ ...mod, shiftKey: true }, true), null)
  }
  assert.equal(resolve({ key: '@', code: 'Digit2', shiftKey: true }), 'layer:image')
  assert.equal(resolve({ key: '|', code: 'Backslash', shiftKey: true }), 'layer:mask')
  assert.equal(resolve({ key: '@', code: 'Digit2', shiftKey: true }, true), null)
  assert.equal(resolve({ key: '2' }), 'layer:opacity')
  assert.equal(resolve({}), 'layer:new')
  assert.equal(resolve({ shiftKey: true }), 'layer:new-dialog')
  assert.equal(resolve({ key: 'I', shiftKey: true }), 'paint:invert')
  assert.equal(resolve({ key: 'K', shiftKey: true }), 'layer:clip')
  assert.equal(resolve({ altKey: true, key: 'Backspace' }), 'paint:foreground')
  assert.equal(resolve({ ctrlKey: true, key: 'Backspace' }), 'paint:background')
  assert.equal(resolve({ ctrlKey: true, metaKey: true }), null)
  assert.equal(shortcutLabel('Ctrl+Alt+G', true), '⌘+Option+G')
  assert.equal(shortcutLabel('Ctrl+Alt+G', false), 'Ctrl+Alt+G')
})

test('图层小图按画布定位，保留透明缺块，边缘块实长和重复块各自正确', async () => {
  const { rasterThumbnail } = await import('../src/creative-image/state/layerThumbnail.ts')
  const manifest = {
    bounds: { x: -1, y: 0, width: 770, height: 1 },
    tile_edge: 256,
    pixel_format: 'rgba8',
    tiles: [
      { tx: 0, ty: 0, tile_id: 'red' },
      { tx: 2, ty: 0, tile_id: 'red' },
      { tx: 3, ty: 0, tile_id: 'edge' },
    ],
  } as const
  const calls: string[] = []
  const result = await rasterThumbnail(
    { width: 772, height: 1 },
    772,
    1,
    manifest,
    { a: 1, b: 0, c: 0, d: 1, tx: -2, ty: 0 },
    null,
    async (id) => {
      calls.push(id)
      return id === 'red'
        ? { width: 1, height: 1, pixels: Uint8Array.of(240, 23, 0, 128), format: 'rgba8' }
        : { width: 2, height: 1, pixels: Uint8Array.of(0, 0, 255, 255, 0, 255, 0, 255), format: 'rgba8' }
    },
    new AbortController().signal,
  )
  const pixel = (x: number) => [...result.slice(x * 4, x * 4 + 4)]
  assert.deepEqual(pixel(0), [0, 0, 0, 0])
  assert.deepEqual(pixel(1), [240, 23, 0, 128])
  assert.deepEqual(pixel(257), [0, 0, 0, 0])
  assert.deepEqual(pixel(513), pixel(1))
  assert.deepEqual(pixel(769), [0, 0, 255, 255])
  assert.deepEqual(pixel(770), [0, 255, 0, 255])
  assert.deepEqual(pixel(771), pixel(0))
  assert.deepEqual(calls, ['red', 'edge'])
})

test('图层小图按变换反向采样，蒙版按自己的缺省色和坐标显示', async () => {
  const { rasterThumbnail, thumbnailMatrix } = await import('../src/creative-image/state/layerThumbnail.ts')
  const manifest = {
    bounds: { x: 0, y: 0, width: 2, height: 1 },
    tile_edge: 512,
    pixel_format: 'rgba8',
    tiles: [{ tx: 0, ty: 0, tile_id: 'tile' }],
  } as const
  const matrix = thumbnailMatrix(0, 0, {
    sourceRoot: 'root',
    offset_x: 0,
    offset_y: 0,
    output: { x: 0, y: 0, width: 1, height: 2 },
    transform: { pivotX: 1, pivotY: 0.5, tx: -0.5, ty: 0.5, rotationRad: Math.PI / 2, scaleX: 1, scaleY: 1 },
  })
  const ctl = new AbortController()
  const preview = await rasterThumbnail(
    { width: 1, height: 2 },
    1,
    2,
    manifest,
    matrix,
    null,
    async () => ({
      width: 2,
      height: 1,
      pixels: Uint8Array.of(255, 0, 0, 255, 0, 0, 255, 128),
      format: 'rgba8',
    }),
    ctl.signal,
  )
  assert.deepEqual([...preview], [255, 0, 0, 255, 0, 0, 255, 128])
  const mask = await rasterThumbnail(
    { width: 3, height: 1 },
    3,
    1,
    { ...manifest, pixel_format: 'r8' },
    thumbnailMatrix(1, 0),
    255,
    async () => ({ width: 2, height: 1, pixels: Uint8Array.of(0, 129), format: 'r8' }),
    ctl.signal,
  )
  assert.deepEqual([...mask], [255, 255, 255, 255, 0, 0, 0, 255, 129, 129, 129, 255])
  ctl.abort()
  await assert.rejects(
    rasterThumbnail(
      { width: 1, height: 1 },
      1,
      1,
      manifest,
      matrix,
      null,
      async () => assert.fail(),
      ctl.signal,
    ),
    { name: 'AbortError' },
  )
})

test('thumbnail cache copies pixels, evicts least recently used and fits 20 layers of 8K tiles', async () => {
  const { ThumbnailTiles } = await import('../src/creative-image/state/layerThumbnail.ts')
  const cache = new ThumbnailTiles(8)
  const tile = { width: 1, height: 1, format: 'rgba8' as const, pixels: Uint8Array.of(0, 1, 2, 255) }
  cache.capture('a', tile)
  tile.pixels[0] = 255
  cache.capture('b', tile)
  assert.equal(cache.get('a')!.pixels[0], 0)
  cache.capture('c', tile)
  assert.equal(cache.get('b'), undefined)
  cache.clear()
  assert.equal(cache.get('c'), undefined)
  const large = new ThumbnailTiles()
  large.sizeForScene(5120 + 5120 / 4)
  const raw = { ...tile, width: 512, height: 512, pixels: new Uint8Array(512 * 512 * 4) }
  const thumb = large.capture('image', raw)
  assert.ok(thumb.width >= 8 && thumb.pixels.byteLength * 6400 <= 8 * 1024 * 1024)
  assert.notEqual(thumb.pixels.buffer, raw.pixels.buffer)
})
