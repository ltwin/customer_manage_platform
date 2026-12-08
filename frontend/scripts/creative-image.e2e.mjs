// Production-bundle & real-GPU E2E acceptance suite for I1 (image-document-shell).
// Serves built assets from the real Go `webui-sync` server (`CREATIVE_EDITOR_URL`,
// e.g. http://127.0.0.1:<port>) so JS chunks, ES Module Workers, and WASM codecs
// are verified end-to-end with zero dev-server shortcuts.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright'

const baseURL = process.env.CREATIVE_EDITOR_URL ?? 'http://127.0.0.1:18080'
const screenshotDir = process.env.SCREENSHOT_DIR ?? ''
if (screenshotDir) mkdirSync(screenshotDir, { recursive: true })

async function shot(page, name) {
  if (!screenshotDir) return
  await page.screenshot({ path: join(screenshotDir, name), fullPage: false })
}

const browser = await chromium.launch({
  channel: 'chromium',
  headless: true,
  args: ['--enable-unsafe-webgpu', '--use-angle=metal'],
})

const pageErrors = []
const consoleErrors = []
const report = {
  browserVersion: browser.version(),
  userAgent: '',
  gpuAdapter: null,
  checks: {},
}

try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  page.setDefaultTimeout(15_000)
  page.on('pageerror', (err) => pageErrors.push(err.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })

  // Track all static asset requests to verify lazy-loading & real WASM MIME types.
  const coldAssetUrls = []
  const allWasmResponses = []
  let editorOpened = false
  page.on('request', (req) => {
    if (!editorOpened) coldAssetUrls.push(req.url())
  })
  page.on('response', (res) => {
    const url = res.url()
    if (url.includes('.wasm')) {
      allWasmResponses.push({
        url,
        status: res.status(),
        contentType: res.headers()['content-type'] ?? '',
      })
    }
  })

  // In-memory API state for deterministic document/tile/manifest operations while
  // EVERY HTML/JS/CSS/Worker/WASM file is served verbatim by the real Go binary.
  const canvasDoc = {
    id: 'qa',
    project_id: 'qa-proj',
    project_name: '图像工作台验收',
    project_revision: '1',
    revision: '1',
    topology_revision: '1',
    archived: false,
    nodes: [
      {
        id: 'node_img_doc',
        parent_id: null,
        created_at: '2026-12-08T10:00:00Z',
        metadata: {
          type_key: 'core.layered_image',
          type_version: 1,
          title: '暗房精修样片',
          intent: '',
          x: 240,
          y: 160,
          width: 300,
          height: 220,
          z_order: 0,
        },
        data: {
          schema_version: 1,
          config: {},
          content_id: null,
          content_revision_id: null,
          selected_version_id: null,
          document_id: 'doc_img_1',
        },
        status: {
          content_state: 'ready',
          generation_state: 'idle',
          active_execution_id: null,
          latest_execution_id: null,
          apply_state: null,
          error: null,
          status_revision: '1',
        },
        prompt: null,
        capabilities: {
          actions: ['move', 'resize', 'rename', 'duplicate', 'remove', 'maximize'],
          prompt_mode: 'unavailable',
          disabled_reason: null,
        },
        document_summary: { image: { width: 1920, height: 1080, layer_count: 0 } },
        placement_revision: '1',
        data_revision: '1',
      },
    ],
    edges: [],
    node_inputs: [],
    changes: [],
    object_states: [],
  }

  let docRevision = 1
  const docState = {
    schema_version: 1,
    canvas: { width: 1920, height: 1080, ppi: 72, color_space: 'srgb8' },
    layers: [],
  }
  const unitRevs = { canvas: '1', layers: '1' }
  const tileStore = new Map()
  const manifestStore = new Map()
  const canvasCommandPosts = []
  let tileSeq = 1
  let manifestSeq = 1

  await page.addInitScript(() => {
    const origFetch = window.fetch.bind(window)
    window.fetch = async (input, init) => {
      const url = String(input)
      if (url.endsWith('/canvases/qa/events')) {
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(': heartbeat\n\n'))
              init?.signal?.addEventListener(
                'abort',
                () => controller.error(new DOMException('Aborted', 'AbortError')),
                { once: true },
              )
            },
          }),
          { headers: { 'Content-Type': 'text/event-stream' } },
        )
      }
      return origFetch(input, init)
    }
  })

  await page.route('**/api/v1/**', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname
    const json = (value, status = 200) => route.fulfill({ status, json: value })

    if (path.endsWith('/auth/refresh')) {
      return json({ access_token: 'qa-e2e', token_type: 'Bearer', expires_in: 600 })
    }
    if (path.endsWith('/me')) {
      return json({
        id: 'acc_e2e_1',
        email: 'photographer@example.test',
        created_at: '2026-01-01T00:00:00Z',
        timezone: 'Asia/Shanghai',
      })
    }
    if (path.endsWith('/generation/catalog')) {
      return json({ models: [], disabled_reason: '' })
    }
    if (path.endsWith('/agent/catalog') || path.includes('/agent/')) {
      return json({ items: [], models: [], skills: [], conversations: [], limits: { image_preview_count: 8 } })
    }
    if (path.endsWith('/library-settings')) {
      return json({ revision: '1', view_mode: 'grid', sort: 'updated_desc', thumbnail_size: 'medium' })
    }
    if (path.endsWith('/media-capabilities')) {
      return json({
        formats: [
          { kind: 'image', mime: 'image/png', extensions: ['.png'] },
          { kind: 'image', mime: 'image/jpeg', extensions: ['.jpg', '.jpeg'] },
          { kind: 'image', mime: 'image/webp', extensions: ['.webp'] },
        ],
        image_max_bytes: 50 * 1024 * 1024,
        image_export_max_bytes: 320 * 1024 * 1024,
        av_max_bytes: 100 * 1024 * 1024,
        batch_limit: 10,
      })
    }
    if (path.endsWith('/canvases/qa')) {
      return json(canvasDoc)
    }
    if (path.endsWith('/canvases/qa/commands')) {
      canvasCommandPosts.push(req.postDataJSON())
      return json({
        change_id: 'ch_canvas_1',
        result_revision: canvasDoc.revision,
        result_topology_revision: canvasDoc.topology_revision,
        object_results: [],
        created_ids: [],
      })
    }
    if (path.endsWith('/documents/doc_img_1')) {
      return json({
        id: 'doc_img_1',
        title: '暗房精修样片',
        type_key: 'layered_image',
        content_revision_id: `rev_${docRevision}`,
        revision: String(docRevision),
        unit_revs: unitRevs,
        trashed_at: null,
        created_at: '2026-12-08T10:00:00Z',
        updated_at: '2026-12-08T10:00:00Z',
        image: docState,
      })
    }
    if (path.endsWith('/documents/doc_img_1/commands')) {
      const body = req.postDataJSON()
      const ops = body?.payload?.ops ?? []
      docRevision += 1
      const revStr = String(docRevision)
      const changed = []
      const removed = []
      for (const op of ops) {
        if (op.op === 'add_layers') {
          docState.layers.push(...op.layers)
          changed.push('layers', ...op.layers.map((l) => `layer:${l.id}`))
        } else if (op.op === 'update_layers') {
          for (const patch of op.layers) {
            const target = docState.layers.find((l) => l.id === patch.id)
            if (target) Object.assign(target, patch)
            changed.push(`layer:${patch.id}`)
          }
        } else if (op.op === 'remove_layers') {
          const gone = new Set(op.ids)
          docState.layers = docState.layers.filter((l) => !gone.has(l.id))
          changed.push('layers')
          removed.push(...op.ids.map((id) => `layer:${id}`))
        } else if (op.op === 'resize_canvas') {
          docState.canvas = op.canvas
          changed.push('canvas')
        }
      }
      for (const u of changed) unitRevs[u] = revStr
      for (const u of removed) delete unitRevs[u]
      return json({
        revision: revStr,
        changed_units: [...new Set(changed)],
        annotated_units: [],
        removed_units: removed,
        reset_required: false,
      })
    }
    if (path.endsWith('/documents/doc_img_1/revisions')) {
      return json({
        items: [
          {
            revision: String(docRevision),
            title: '暗房精修样片',
            actor_kind: 'photographer',
            run_id: null,
            restored_from: null,
            changed_units: ['layers'],
            annotated_units: [],
            removed_units: [],
            created_at: '2026-12-08T10:01:00Z',
          },
        ],
        next_cursor: null,
      })
    }
    if (path.endsWith('/image-tiles/lookup')) {
      const items = req.postDataJSON()?.items ?? []
      return json({
        items: items.map((it) => {
          const key = `${it.tile_hash}:${it.pixel_format}:${it.width}x${it.height}`
          const id = tileStore.get(key)
          return id ? { status: 'ready', tile_id: id } : { status: 'missing' }
        }),
      })
    }
    if (path.endsWith('/image-tiles/uploads')) {
      const items = req.postDataJSON()?.payload?.items ?? []
      return json({
        items: items.map((it) => {
          const key = `${it.tile_hash}:${it.pixel_format}:${it.width}x${it.height}`
          const id = `tile_${tileSeq++}`
          tileStore.set(key, id)
          return {
            status: 'ready',
            tile_id: id,
          }
        }),
      })
    }
    if (path.endsWith('/image-manifests')) {
      const body = req.postDataJSON()
      const manifestID = `m2_${String(manifestSeq++).padStart(64, '0')}`
      manifestStore.set(manifestID, {
        tile_edge: body.tile_edge ?? 512,
        pixel_format: body.pixel_format ?? 'rgba8',
        bounds: body.bounds,
        tiles: body.put ?? [],
      })
      return json({ manifest_id: manifestID })
    }
    if (path.endsWith('/image-manifests/batch-get')) {
      const ids = req.postDataJSON()?.manifest_ids ?? []
      const manifests = {}
      for (const id of ids) {
        if (manifestStore.has(id)) manifests[id] = manifestStore.get(id)
      }
      return json({ manifests })
    }
    return json({ items: [], next_cursor: '', total_count: 0, library_revision: '1', hierarchy_revision: '1' })
  })

  // ── 1. Cold canvas navigation: assert ZERO creative-image engine/Worker/WASM loaded ──
  await page.goto(`${baseURL}/creative/canvases/qa`, { waitUntil: 'networkidle' })
  await page.locator('.react-flow__node[data-id="node_img_doc"]').waitFor()
  await page.waitForTimeout(300)

  const leakedCold = coldAssetUrls.filter((u) =>
    /ImageEditor|creative-image|tileWorker|exportWorker|mozjpeg|webp_enc|\.wasm/i.test(u),
  )
  assert.equal(leakedCold.length, 0, `Idle canvas leaked creative-image assets: ${leakedCold.join(', ')}`)
  report.checks.coldCanvasZeroImageAssets = { passed: true, requestCount: coldAssetUrls.length, leaked: 0 }

  // ── 2. Open Layered Image Editor lazily ──
  editorOpened = true
  await page.locator('.react-flow__node[data-id="node_img_doc"]').dblclick()
  await page.locator('.cc-image-editor').waitFor()
  await page.waitForFunction(() => Boolean(window.__imageEditorDebug && window.__imageEditorDebug.getGpuMode() !== 'initializing'))

  const envInfo = await page.evaluate(async () => {
    const adapter = navigator.gpu ? await navigator.gpu.requestAdapter() : null
    return {
      ua: navigator.userAgent,
      gpuMode: window.__imageEditorDebug.getGpuMode(),
      adapter: adapter
        ? {
            vendor: adapter.info?.vendor ?? '',
            architecture: adapter.info?.architecture ?? '',
            maxTextureDimension2D: adapter.limits.maxTextureDimension2D,
            maxSampledTexturesPerShaderStage: adapter.limits.maxSampledTexturesPerShaderStage,
            maxBufferSize: adapter.limits.maxBufferSize,
          }
        : null,
    }
  })
  report.userAgent = envInfo.ua
  report.gpuAdapter = envInfo.adapter
  assert.equal(envInfo.gpuMode, 'webgpu', 'Expected real WebGPU adapter on macOS Chrome Metal')

  // Verify State A: 0-layer empty guide + disabled primary export button + no I5 agent button
  const emptyCheck = await page.evaluate(() => {
    const exportBtn = document.querySelector('.cc-image-topbar .btn-primary')
    const emptyCard = document.querySelector('.cc-image-empty-card')
    const railButtons = [...document.querySelectorAll('.cc-image-toolrail .cc-image-tool-btn')].map((el) =>
      el.getAttribute('aria-label'),
    )
    const nativeSelects = document.querySelectorAll('.cc-image-editor select').length
    return {
      exportDisabled: Boolean(exportBtn?.hasAttribute('disabled')),
      emptyText: emptyCard?.textContent ?? '',
      railButtons,
      nativeSelects,
    }
  })
  assert.equal(emptyCheck.exportDisabled, true, 'Export CTA must be disabled when 0 layers exist')
  assert.match(emptyCheck.emptyText, /置入图片/)
  assert.match(emptyCheck.emptyText, /新建空白图层/)
  assert.doesNotMatch(emptyCheck.emptyText, /起草底图/, 'I1 empty state must not expose I5 agent button')
  assert.deepEqual(emptyCheck.railButtons, [
    '移动图层',
    '自由变换',
    '裁切 / 画布尺寸',
    '抓手（空格临时平移）',
    '缩放视图',
  ])
  assert.equal(emptyCheck.nativeSelects, 0, 'Must have zero native <select> elements')
  await shot(page, '04-empty-guide.png')

  // Verify computed v6 tokens & zero backdrop-filter across entire editor DOM
  const styleAudit = await page.evaluate(() => {
    const editor = document.querySelector('.cc-image-editor')
    const topbar = document.querySelector('.cc-image-topbar')
    const primaryBtn = document.querySelector('.cc-image-empty-card .btn-primary')
    const all = [editor, ...editor.querySelectorAll('*')]
    let backdropHits = 0
    for (const el of all) {
      const cs = getComputedStyle(el)
      if (cs.backdropFilter && cs.backdropFilter !== 'none') backdropHits += 1
    }
    return {
      editorBg: getComputedStyle(editor).backgroundColor,
      topbarBg: getComputedStyle(topbar).backgroundColor,
      primaryBg: getComputedStyle(primaryBtn).backgroundColor,
      backdropHits,
    }
  })
  assert.equal(styleAudit.editorBg, 'rgb(11, 11, 12)')
  assert.equal(styleAudit.topbarBg, 'rgb(21, 21, 22)')
  assert.equal(styleAudit.primaryBg, 'rgb(244, 244, 245)')
  assert.equal(styleAudit.backdropHits, 0)
  report.checks.visualComputedTokens = styleAudit

  // Verify shortcut isolation: pressing canvas keys (t, i, o, h, v, c) never emits canvas add_node
  const beforeCanvasPosts = canvasCommandPosts.length
  await page.locator('.cc-image-editor').click({ position: { x: 120, y: 120 } })
  await page.keyboard.press('h')
  await page.keyboard.press('t')
  await page.keyboard.press('i')
  await page.keyboard.press('v')
  assert.equal(canvasCommandPosts.length, beforeCanvasPosts, 'Canvas shortcuts leaked while ImageEditor was active')
  report.checks.shortcutIsolation = { passed: true }

  // Add a neutral 50% gray soft-light layer via NewLayerDialog to exercise UI + enable Export
  await page.getByRole('button', { name: '新建空白图层' }).click()
  await page.waitForTimeout(150)
  // Open New Layer Dialog via Alt+click '+' in LayerDock footer
  await page.locator('.cc-image-layer-foot button[aria-label="新建图层（按住 Alt 打开中性色参数弹窗）"]').click({ modifiers: ['Alt'] })
  await page.locator('[role="dialog"][aria-label="新建图层"]').waitFor()
  await page.locator('[role="dialog"][aria-label="新建图层"] button[role="combobox"]').click()
  await page.locator('.cc-darkroom-select-option[data-value="soft_light"]').click()
  await page.locator('[role="dialog"][aria-label="新建图层"] input[type="checkbox"]').check()
  await page.getByRole('button', { name: '创建图层' }).click()
  await page.waitForTimeout(250)

  // ── 3. Responsive Locked Layout 01 verification (1440 / 1280 / 1024px) ──
  // Open AgentPanel from topbar to test real coexistence across all 3 desktop widths
  const agentToggle = page.locator('.cc-image-topbar button[aria-label="切换助手面板"]')
  await agentToggle.click()
  await page.waitForTimeout(150)

  const layout1440 = await page.evaluate(() => window.__imageEditorDebug.getLayout())
  assert.equal(layout1440.tier, 'wide')
  assert.equal(layout1440.toolRailWidth, 40)
  assert.equal(layout1440.dockWidth, 312)
  assert.equal(layout1440.agentWidth, 392)
  assert.ok(layout1440.viewportWidth >= 520)
  await shot(page, '01-editor-1440.png')

  await page.setViewportSize({ width: 1280, height: 800 })
  await page.waitForTimeout(150)
  const layout1280 = await page.evaluate(() => window.__imageEditorDebug.getLayout())
  assert.equal(layout1280.tier, 'medium')
  assert.equal(layout1280.toolRailWidth, 36)
  assert.equal(layout1280.dockWidth, 256)
  assert.equal(layout1280.agentWidth, 368)
  assert.ok(layout1280.viewportWidth >= 520)
  await shot(page, '02-editor-1280-agent.png')

  await page.setViewportSize({ width: 1024, height: 768 })
  await page.waitForTimeout(150)
  const layout1024 = await page.evaluate(() => window.__imageEditorDebug.getLayout())
  assert.equal(layout1024.tier, 'narrow')
  assert.equal(layout1024.toolRailWidth, 36, 'Narrow <1200px must keep 36px tool rail visible')
  assert.equal(layout1024.dockAutoCollapsed, true)
  assert.ok(layout1024.viewportWidth >= 520)
  const capsuleStyle = await page.evaluate(() => {
    const cap = document.querySelector('.cc-image-collapsed-capsule')
    return {
      text: cap?.textContent ?? '',
      bg: cap ? getComputedStyle(cap).backgroundColor : '',
      color: cap ? getComputedStyle(cap).color : '',
    }
  })
  assert.match(capsuleStyle.text, /图层与属性 · 已收纳/)
  assert.equal(capsuleStyle.bg, 'rgb(27, 27, 29)', 'Collapsed capsule must be neutral darkroom --s2, not amber')
  await shot(page, '03-editor-1024-narrow.png')

  // Clicking collapsed capsule switches back to dock and parks AgentPanel
  await page.locator('.cc-image-collapsed-capsule').click()
  await page.waitForTimeout(120)
  const layout1024Switched = await page.evaluate(() => window.__imageEditorDebug.getLayout())
  assert.equal(layout1024Switched.dockWidth, 280)
  assert.equal(layout1024Switched.agentParked, true)
  assert.equal(layout1024Switched.toolRailWidth, 36)
  assert.ok(layout1024Switched.viewportWidth >= 520)
  report.checks.responsiveLayouts = { layout1440, layout1280, layout1024, layout1024Switched }

  // Restore 1440×900 and close AgentPanel for GPU benchmarks
  await page.setViewportSize({ width: 1440, height: 900 })
  await agentToggle.click()
  await page.waitForTimeout(150)

  // ── 4. Real GPU Benchmarks: 60MP / 10L (9504×6336) & 67MP / 20L (8192×8192) ──
  const bench60MP = await page.evaluate(async () => {
    const load = await window.__imageEditorDebug.loadSyntheticScene({
      canvasWidth: 9504,
      canvasHeight: 6336,
      layerCount: 10,
    })
    const pan = await window.__imageEditorDebug.benchmarkPanZoom(40)
    const tel = window.__imageEditorDebug.getTelemetry()
    return { load, pan, tel }
  })
  assert.ok(bench60MP.load.loadMs <= 1000, `60MP cold visible exceeded 1s: ${bench60MP.load.loadMs}`)
  assert.ok(bench60MP.tel.p95FrameMs <= 16.7, `60MP GPU frame p95 exceeded 16.7ms: ${bench60MP.tel.p95FrameMs}`)
  assert.ok(bench60MP.pan.steadyFps >= 60, `60MP steady pan/zoom FPS below 60: ${bench60MP.pan.steadyFps}`)
  assert.ok(bench60MP.tel.poolBytes <= bench60MP.tel.poolLimitBytes)

  const bench67MP = await page.evaluate(async () => {
    const load = await window.__imageEditorDebug.loadSyntheticScene({
      canvasWidth: 8192,
      canvasHeight: 8192,
      layerCount: 20,
    })
    const hotStart = performance.now()
    window.__imageEditorDebug.setCamera({ zoom: 0.5, panX: 0, panY: 0 })
    await new Promise((r) => requestAnimationFrame(r))
    const hotReopenMs = performance.now() - hotStart
    const pan = await window.__imageEditorDebug.benchmarkPanZoom(40)
    const tel = window.__imageEditorDebug.getTelemetry()
    return { load, hotReopenMs, pan, tel }
  })
  assert.ok(bench67MP.load.loadMs <= 1000, `67MP cold visible exceeded 1s: ${bench67MP.load.loadMs}`)
  assert.ok(bench67MP.hotReopenMs <= 50, `67MP hot reopen exceeded 50ms: ${bench67MP.hotReopenMs}`)
  assert.ok(bench67MP.tel.p95FrameMs <= 16.7, `67MP GPU frame p95 exceeded 16.7ms: ${bench67MP.tel.p95FrameMs}`)
  assert.ok(bench67MP.pan.steadyFps >= 60, `67MP steady pan/zoom FPS below 60: ${bench67MP.pan.steadyFps}`)
  assert.ok(bench67MP.tel.poolBytes <= bench67MP.tel.poolLimitBytes)
  report.checks.benchmarks = { bench60MP, bench67MP }

  // ── 5. Three-tier real pool byte budgets & manual switching ──
  const tierSwitch = await page.evaluate(() => {
    window.__imageEditorDebug.setPreference('low')
    const low = window.__imageEditorDebug.getTelemetry()
    window.__imageEditorDebug.setPreference('high')
    const high = window.__imageEditorDebug.getTelemetry()
    window.__imageEditorDebug.setPreference('auto')
    const auto = window.__imageEditorDebug.getTelemetry()
    return { low, high, auto }
  })
  assert.equal(tierSwitch.low.tier, 'low')
  assert.equal(tierSwitch.low.poolLimitBytes, 192 * 1024 * 1024)
  assert.equal(tierSwitch.high.tier, 'high')
  assert.ok(tierSwitch.high.poolLimitBytes >= 768 * 1024 * 1024)
  report.checks.tierSwitch = {
    lowLimitMiB: tierSwitch.low.poolLimitBytes / (1024 * 1024),
    highLimitMiB: tierSwitch.high.poolLimitBytes / (1024 * 1024),
    autoTier: tierSwitch.auto.tier,
  }

  // ── 6. Cross-tile Free Transform & Cross-mip Old∪New invalidation (maxAbsDiff === 0) ──
  const xform = await page.evaluate(() => window.__imageEditorDebug.verifyCrossTileTransform())
  assert.equal(xform.maxAbsDiff, 0, `Cross-tile transform maxAbsDiff must be 0, got ${xform.maxAbsDiff}`)
  const crossMip = await page.evaluate(() => window.__imageEditorDebug.verifyCrossMipInvalidation())
  assert.equal(crossMip.maxAbsDiff, 0, `Cross-mip invalidation maxAbsDiff must be 0, got ${crossMip.maxAbsDiff}`)
  report.checks.gpuZeroDiff = { crossTileTransform: xform.maxAbsDiff, crossMipInvalidation: crossMip.maxAbsDiff }

  // ── 7. device.lost automatic step-down + stale epoch discard + OPFS dirty tile zero-diff rebuild ──
  const lossRebuild = await page.evaluate(() => window.__imageEditorDebug.verifyOpfsDeviceLossRebuild())
  assert.equal(lossRebuild.maxAbsDiff, 0)
  assert.equal(lossRebuild.staleEpochRejected, true, 'Stale deviceEpoch task must be discarded')
  assert.ok(lossRebuild.opfsRecovered >= 1)
  report.checks.deviceLossOpfsRebuild = lossRebuild

  // ── 8. Real Production WASM Codecs (PNG lossless zero-diff, JPEG matte, WebP SIMD & non-SIMD) + 104MP early-abort & Worker recovery ──
  const codecResults = await page.evaluate(async () => {
    const run = (opts) => window.__imageEditorDebug.runExport(opts)
    // Deterministic 256×256 scene band reader for fast exact codec verification.
    const W = 256
    const H = 256
    const makeBand = (y, rows) => {
      const out = new Uint8Array(W * rows * 4)
      for (let r = 0; r < rows; r++) {
        for (let x = 0; x < W; x++) {
          const i = (r * W + x) * 4
          out[i] = (x * 7) & 255
          out[i + 1] = ((y + r) * 5) & 255
          out[i + 2] = ((x ^ (y + r)) * 3) & 255
          out[i + 3] = x < 64 ? 128 : 255
        }
      }
      return Promise.resolve(out)
    }

    const png1 = await run({ outputWidth: W, outputHeight: H, format: 'png', quality: 100, readBand: makeBand })
    const png2 = await run({ outputWidth: W, outputHeight: H, format: 'png', quality: 100, readBand: makeBand })
    let pngMaxDiff = 0
    if (png1.bytes.length !== png2.bytes.length) pngMaxDiff = 255
    else {
      for (let i = 0; i < png1.bytes.length; i++) {
        const d = Math.abs(png1.bytes[i] - png2.bytes[i])
        if (d > pngMaxDiff) pngMaxDiff = d
      }
    }

    const jpg = await run({
      outputWidth: W,
      outputHeight: H,
      format: 'jpeg',
      quality: 90,
      matteColor: '#ffffff',
      readBand: makeBand,
    })

    const webpSimd = await run({
      outputWidth: W,
      outputHeight: H,
      format: 'webp',
      quality: 88,
      readBand: makeBand,
    })

    const webpNoSimd = await run({
      outputWidth: W,
      outputHeight: H,
      format: 'webp',
      quality: 88,
      forceNoSimd: true,
      readBand: makeBand,
    })

    // 104MP (10240×10240) high-entropy PNG early-abort under size cap (proves incremental abort inside Zlib callback).
    let abort104Code = null
    let abort104Bands = 0
    const noiseBand = new Uint8Array(10240 * 64 * 4)
    let seed = 0x12345678
    for (let i = 0; i < noiseBand.length; i += 4) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      noiseBand[i] = seed & 255
      noiseBand[i + 1] = (seed >>> 8) & 255
      noiseBand[i + 2] = (seed >>> 16) & 255
      noiseBand[i + 3] = 255
    }
    try {
      await run({
        outputWidth: 10240,
        outputHeight: 10240,
        format: 'png',
        quality: 100,
        maxBytes: 4 * 1024 * 1024, // fast deterministic ceiling exercising exact StreamingPngEncoder early-abort path
        readBand: async (_y, rows) => {
          abort104Bands += 1
          return new Uint8Array(noiseBand.subarray(0, 10240 * rows * 4))
        },
      })
    } catch (err) {
      abort104Code = err?.code ?? err?.message ?? 'unknown'
    }

    // Whole-image encoder failure recovery (ensures temporary Worker terminates cleanly and editor stays responsive).
    let workerRecoveryCode = null
    try {
      await run({
        outputWidth: 256,
        outputHeight: 256,
        format: 'jpeg',
        quality: 90,
        readBand: async () => {
          throw new Error('simulated encoder OOM')
        },
      })
    } catch (err) {
      workerRecoveryCode = err?.message ?? 'caught'
    }

    const headHex = (bytes, n = 12) =>
      [...bytes.slice(0, n)].map((b) => b.toString(16).padStart(2, '0')).join('')

    return {
      png1Bytes: png1.bytes.length,
      pngMaxDiff,
      pngHead: headHex(png1.bytes, 8),
      jpgBytes: jpg.bytes.length,
      jpgHead: headHex(jpg.bytes, 3),
      webpSimdBytes: webpSimd.bytes.length,
      webpSimdHead: headHex(webpSimd.bytes, 12),
      webpSimdUsed: webpSimd.usedSimd,
      webpNoSimdBytes: webpNoSimd.bytes.length,
      webpNoSimdHead: headHex(webpNoSimd.bytes, 12),
      webpNoSimdUsed: webpNoSimd.usedSimd,
      abort104Code,
      abort104Bands,
      workerRecoveryCode,
    }
  })

  assert.equal(codecResults.pngMaxDiff, 0)
  assert.equal(codecResults.pngHead, '89504e470d0a1a0a')
  assert.equal(codecResults.jpgHead, 'ffd8ff')
  assert.equal(codecResults.webpSimdHead.slice(0, 8), '52494646') // RIFF
  assert.equal(codecResults.webpSimdHead.slice(16, 24), '57454250') // WEBP
  assert.equal(codecResults.webpNoSimdHead.slice(0, 8), '52494646')
  assert.equal(codecResults.webpNoSimdHead.slice(16, 24), '57454250')
  assert.equal(codecResults.webpNoSimdUsed, false, 'Non-SIMD WebP fallback must run cleanly')
  assert.equal(codecResults.abort104Code, 'size_limit', '104MP high-entropy PNG must early-abort with size_limit')
  assert.ok(codecResults.abort104Bands < 160, '104MP early-abort must stop far before full 160 bands')
  assert.match(codecResults.workerRecoveryCode, /simulated encoder OOM/)

  // Verify real Go server served all 3 WASM codecs as application/wasm (never text/html SPA fallback)
  assert.ok(allWasmResponses.length >= 3, `Expected >= 3 real WASM requests, got ${allWasmResponses.length}`)
  for (const w of allWasmResponses) {
    assert.equal(w.status, 200, `WASM fetch failed: ${w.url}`)
    assert.match(w.contentType, /application\/wasm/i, `WASM MIME must be application/wasm, got ${w.contentType} for ${w.url}`)
  }
  report.checks.productionWasmCodecs = {
    ...codecResults,
    wasmResponses: allWasmResponses.map((w) => ({ path: new URL(w.url).pathname, status: w.status, contentType: w.contentType })),
  }

  // Open Export Modal screenshot capture
  await page.locator('.cc-image-topbar .btn-primary').click()
  await page.locator('[role="dialog"][aria-label="导出图像文档"]').waitFor()
  await shot(page, '05-export-modal.png')
  await page.locator('[role="dialog"][aria-label="导出图像文档"] button[aria-label="关闭"]').click()

  // ── 9. No-WebGPU Diagnostic Card + WebGL2 Read-Only Preview ──
  await page.evaluate(() => {
    window.__imageEditorDebug.setCamera({ zoom: 0.45, panX: 0, panY: 0 })
    window.__imageEditorDebug.forceWebGpuUnavailable()
  })
  await page.waitForTimeout(200)
  const diagText = await page.locator('.cc-image-diag-card').textContent()
  assert.match(diagText ?? '', /当前浏览器未启用 WebGPU 编辑能力/)
  const exportDisabledNoGpu = await page.locator('.cc-image-topbar .btn-primary').isDisabled()
  assert.equal(exportDisabledNoGpu, true)
  await shot(page, '06-no-webgpu-webgl2.png')
  report.checks.noWebGpuFallback = { passed: true, exportDisabled: exportDisabledNoGpu }

  // ── 10. Page reload OPFS dirty-tile persistence recovery ──
  await page.evaluate(() => window.__imageEditorDebug.seedOpfsDirtyForReload())
  await page.reload({ waitUntil: 'networkidle' })
  await page.locator('.react-flow__node[data-id="node_img_doc"]').dblclick()
  await page.locator('.cc-image-editor').waitFor()
  await page.waitForFunction(() => Boolean(window.__imageEditorDebug && window.__imageEditorDebug.getGpuMode() !== 'initializing'))
  const reloadOpfs = await page.evaluate(() => window.__imageEditorDebug.listOpfsDirtyAfterReload())
  assert.ok(reloadOpfs.count >= 1, 'OPFS dirty tiles must survive page reload')
  report.checks.pageReloadOpfsRecovery = reloadOpfs

  assert.equal(pageErrors.length, 0, `Uncaught page errors: ${pageErrors.join(' | ')}`)
  assert.equal(consoleErrors.length, 0, `Console errors: ${consoleErrors.join(' | ')}`)

  if (screenshotDir) {
    writeFileSync(join(screenshotDir, 'e2e-report.json'), JSON.stringify(report, null, 2))
  }
  console.log(JSON.stringify(report, null, 2))
} finally {
  await browser.close()
}
