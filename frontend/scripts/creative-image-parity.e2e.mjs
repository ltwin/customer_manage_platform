// 从 frontend 运行 node scripts/creative-image-parity.e2e.mjs。仅使用合成像素和本地 Worker。
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { createServer } from 'vite'

const server = await createServer({
  configFile: false,
  cacheDir: 'node_modules/.vite-image-parity',
  server: { host: '127.0.0.1', port: 0, hmr: false },
  optimizeDeps: { noDiscovery: true, include: ['lucide-react', 'fflate', 'react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime'] },
  plugins: [{
    name: 'selection-fixture',
    resolveId(id) { if (id === '/selection-mount.js') return id },
    load(id) {
      if (id === '/selection-mount.js') return `
        import React from 'react'
        import { createRoot } from 'react-dom/client'
        import { HistoryDrawer } from '/src/creative-image/ui/HistoryDrawer.tsx'
        import { BrushOptions } from '/src/creative-image/ui/BrushOptions.tsx'
        import { useBrush } from '/src/creative-image/ui/useBrush.ts'
        export function mountTip() {
          const events = []
          const host = document.createElement('div')
          host.className = 'cc-workspace'
          document.body.append(host)
          function Test() {
            const brush = useBrush({
              tool: 'brush', targetKey: 'test', zoom: 1, colors: {}, blocked:false,
              screenToDoc: (x,y)=>({x,y}), validAnchor:()=>true,
              begin: (tool, settings) => {events.push(settings); return true},
              append:()=>{}, end: reason=>{events.push(reason);return Promise.resolve(true)},
              cancel:()=>events.push('cancel'), error:msg=>events.push(msg),
            })
            React.useLayoutEffect(()=>{
              const key=e=>brush.intercept(e)
              window.addEventListener('keydown',key)
              return ()=>window.removeEventListener('keydown',key)
            })
            return React.createElement('div',{className:'cc-image-editor',
              style:{height:650,width:900,position:'relative',display:'block'}},
              React.createElement(BrushOptions,{brush}),
              React.createElement('div',{tabIndex:0,id:'stroke-input',style:{width:550,height:380},
                onPointerDown:brush.down,onPointerUp:brush.up,onPointerMove:brush.move}))
          }
          createRoot(host).render(React.createElement(Test))
          return events
        }
        export function history() {
          const host = document.createElement('div')
          document.body.append(host)
          const root = createRoot(host)
          root.render(React.createElement(HistoryDrawer, {
            currentRevision: '9', documentID: 'i5-test', width: 264,
            kept: [{ id: 'test', direction: 'undo', label: '蒙版笔迹', reason: '助手已更新该内容（第 9 版）' }],
            onClose() { root.unmount(); host.remove() },
          }))
        }
      `
    },
  }],
})
let browser
try {
  await server.listen()
  browser = await chromium.launch({
    ...(process.env.CHROME_EXECUTABLE_PATH ? { executablePath: process.env.CHROME_EXECUTABLE_PATH } : { channel: 'chrome' }),
    args: ['--enable-unsafe-webgpu', '--use-angle=metal'],
  })
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await page.route('**/image-parity', route => route.fulfill({
    contentType: 'text/html', body: '<canvas width="1024" height="32"></canvas>',
  }))
  await page.goto(new URL('image-parity', server.resolvedUrls.local[0]).href)
  const report = await page.evaluate(async () => {
    const { ImageGpuDevice } = await import('/src/creative-image/engine/device.ts')
    const { ImageCompositor } = await import('/src/creative-image/engine/compositor.ts')
    const { BrushEngine } = await import('/src/creative-image/engine/brush.ts')
    const { BrushInput, defaultBrush } = await import('/src/creative-image/state/brush.ts')
    const { applyImageOps } = await import('/src/creative-image/state/apply.ts')
    const { defaultAdjustment } = await import('/src/creative-image/state/adjustment.ts')
    const { RunEditContext } = await import('/src/creative-image/state/editContext.ts')
    const { selectionCommandForShape } = await import('/src/creative-image/state/editOperations.ts')
    const { coverageAt } = await import('/src/creative-image/state/selection.ts')
    const { TileWorkerPool } = await import('/src/creative-image/workers/pool.ts')
    const gpu = new ImageGpuDevice()
    const { device } = await gpu.initialize('low')
    const messages = []
    device.addEventListener('uncapturederror', e => messages.push(e.error.message))
    const engine = new BrushEngine(device)
    const pool = new TileWorkerPool(1)
    const view = new ImageCompositor({
      canvas: document.querySelector('canvas'), pool, gpu, accountID: 'image-parity',
      resolveTickets() { throw new Error('测试不应请求外部像素') },
    })
    const ctx = new RunEditContext({ account: 'local', document: 'doc', run: 'assistant' }, { writable: true })
    const width = 1024, height = 32, edge = 512
    const bounds = { x: 0, y: 0, width, height }
    const pixels = Uint8Array.from({ length: width * height * 4 }, (_, i) =>
      i % 4 === 3 ? 255 : (i * 17 + Math.floor(i / 4)) % 256)
    const base = {
      id: 'photo', kind: 'pixel', order: 0, offset_x: 0, offset_y: 0, parent_id: null, name: '底图',
      visible: true, opacity: 1, fill_opacity: 1, blend_mode: 'normal', locked_all: false,
      locked_position: false, color_tag: 'none', manifest_root_id: 'base', pixel_bounds: bounds,
    }
    const effect = { ...base, id: 'tone', order: 1, kind: 'adjustment', manifest_root_id: undefined,
      adjustment: defaultAdjustment('curves'), pixel_bounds: { x: 0, y: 0, width: 0, height: 0 } }
    const state = { schema_version: 1, canvas: { width, height, color_space: 'srgb8', ppi: 72 }, layers: [base, effect] }
    const same = (a, b, label) => {
      const pos = a.findIndex((v, i) => b[i] !== v)
      if (a.length !== b.length || pos !== -1) throw new Error(label + ' 字节差异 ' + pos)
      if (!a.some((v, i) => v !== pixels[i])) throw new Error(label + ' 未生效')
    }
    try {
      const tiles = []
      const inputs = []
      for (let tx = 0; tx < 2; tx++) {
        const tile_id = 'local-' + tx
        const tile = new Uint8Array(edge * height * 4)
        for (let y = 0; y < height; y++) {
          const start = (y * width + tx * edge) * 4
          tile.set(pixels.subarray(start, start + edge * 4), y * edge * 4)
        }
        inputs.push(tile)
        view.putLocalTilePixels(tile_id, tile, edge, height, 'rgba8')
        tiles.push({ tx, ty: 0, tile_id })
      }
      const manifests = new Map([['base', { bounds, tile_edge: edge, pixel_format: 'rgba8', tiles }]])
      let revisionEpoch = 0
      const render = layers => view.readbackCompositedBand({
        revisionEpoch: ++revisionEpoch, canvasWidth: width, canvasHeight: height, layers, manifests,
      }, 0, height, width, height)
      // The restricted paint path must create a separate top layer when
      // a neighborhood adjustment is active. Check the final composite,
      // including immediately adjacent pixels on both sides of a tile seam.
      const clarity = defaultAdjustment('clarity_dehaze')
      Object.assign(clarity.settings, { clarity: 95, sharpness: 75, masking: 0 })
      const adjusted = [base, { ...effect, adjustment: clarity }]
      const unpainted = await render(adjusted)
      const limitedTiles = tiles.map(({ tx }) => {
        const tile_id = 'limited-' + tx
        const tile = new Uint8Array(edge * height * 4)
        for (let y = 0; y < height; y++)
          tile.set([255, 80, 40, tx ? 128 : 255], (y * edge + (tx ? 0 : edge - 1)) * 4)
        view.putLocalTilePixels(tile_id, tile, edge, height, 'rgba8')
        return { tile_id, tx, ty: 0 }
      })
      manifests.set('limited', { bounds, tile_edge: edge, pixel_format: 'rgba8', tiles: limitedTiles })
      const restricted = await render([...adjusted, { ...base, id: 'isolated', order: 2, manifest_root_id: 'limited' }])
      let inside = 0
      for (let i = 0; i < restricted.length; i++) {
        if (restricted[i] === unpainted[i]) continue
        const x = Math.floor(i / 4) % width
        if (x !== edge - 1 && x !== edge) throw new Error('限定绘画越过边界 ' + x)
        inside++
      }
      if (!inside) throw new Error('限定绘画未生效')
      const curve = defaultAdjustment('curves')
      curve.settings.rgb = [[0, 0], [64, 42], [144, 187], [255, 255]]
      const manual = applyImageOps(state, [{ op: 'update_layers', layers: [{ id: 'tone', adjustment: curve }] }])
      const initial = ctx.update(ctx.token, state, { ids: ['tone'] })
      const fixed = ctx.adjust(initial, state, structuredClone(curve))
      const reference = await render(manual.layers)
      await render([base])
      same(await render(fixed.after.layers), reference, '曲线')
      // Run each setting through the shared agent preflight and the raw
      // manual command. Read back both frames, including clipped alpha and
      // an R8 ramp spanning the tile seam. Alternate with a distinct frame
      // so a stale compositor cache cannot make both paths look equal.
      const { PIXEL_BLEND_MODES } = await import('/src/creative-image/engine/blendModes.ts')
      const { colorCube } = await import('/src/creative-image/state/colorLookup.ts')
      const presets = {
        brightness_contrast: { brightness: 150, contrast: -50, temperature: 100, tint: -100, saturation: 100 },
        curves: { red: [[0,255],[255,0]] }, levels: { rgb: [30,150,220,5,249] },
        exposure: { exposure: 2000, offset: -5000, gamma: 999 },
        vibrance: { vibrance: -100, tint: 100 }, grain: { amount: 100 },
        clarity_dehaze: { clarity: 100, dehaze: -100, sharpness: 100, masking: 100 },
        color_balance: { midtones: [-100,100,0] }, hue_saturation: { master: [180,100,-50] },
        black_white: { weights: [-200,300,0,0,0,0] }, channel_mixer: { red: [200,0,-200,0] },
        photo_filter: { density: 100, color: 0x57ff33 },
        color_lookup: { cube: colorCube((r,g,b) => [g,b,r]) },
        selective_color: { reds: [100,-100,0,100], absolute: true },
        invert: {}, threshold: { level: 1 }, posterize: { levels: 2 },
        gradient_map: { stops: [[10,0xc44148],[50,0x000000],[84,0x21f329]], reverse: true },
      }
      const seed = (root, format, pixel) => {
        const seeded = []
        for (let tx = 0; tx < 2; tx++) {
          const tile_id = root + tx
          const tile = Uint8Array.from({ length: edge * height * (format === 'r8' ? 1 : 4) }, pixel)
          view.putLocalTilePixels(tile_id, tile, edge, height, format)
          seeded.push({ tx, ty: 0, tile_id })
        }
        manifests.set(root, { bounds, tile_edge: edge, pixel_format: format, tiles: seeded })
      }
      seed('alpha', 'rgba8', (_,i) => i % 4 === 3 ? (i >> 2) % 256 : i * 37 % 256)
      seed('ramp', 'r8', (_,i) => i % 256)
      const masked = { ...effect, clipped: true, mask: { enabled: true, density: 1, feather: 2,
        default_fill: 'black', manifest_root_id: 'ramp' } }
      const comparePlan = async (before, patch, label) => {
        const update = { op: 'update_layers', layers: [{ id: 'tone', ...patch }] }
        const human = applyImageOps(before, [update])
        const agent = ctx.plan(initial, before, structuredClone(update)).after
        if (JSON.stringify(agent) !== JSON.stringify(human)) throw new Error('参数不一致 ' + label)
        const expected = await render(human.layers)
        await render([base])
        const actual = await render(agent.layers)
        if (expected.length !== actual.length || actual.some((b,i) => b !== expected[i])) throw new Error('像素不一致 ' + label)
      }
      for (const [type, patch] of Object.entries(presets)) {
        const before = { ...state, layers: [{ ...base, manifest_root_id: 'alpha' }, { ...masked, adjustment: defaultAdjustment(type) }] }
        const adjustment = defaultAdjustment(type)
        await comparePlan(before, { adjustment }, type + ' 默认')
        Object.assign(adjustment.settings, patch)
        await comparePlan(before, { adjustment }, type + ' 极值')
      }
      for (const mode of PIXEL_BLEND_MODES) {
        const upper = { ...base, id: 'tone', order: 1, opacity: 0.78, manifest_root_id: 'alpha' }
        await comparePlan({ ...state, layers: [base, upper] }, { blend_mode: mode.id }, mode.id)
      }
      if (Object.keys(presets).length !== 18 || PIXEL_BLEND_MODES.length !== 27) throw new Error('工具目录数量发生变化')
      const settings = { ...defaultBrush('brush'), size: 24, hardness: 0, flow: 57, smoothing: 12, pressureSize: true }
      const samples = [
        { x: 486, y: 6, time: 0, pressure: 0.61 },
        { x: 512, y: 16, time: 15, pressure: 1 },
        { x: 538, y: 22, time: 30, pressure: 0.75 },
      ]
      const brush = ctx.update(initial, state, { ids: ['photo'], tool: 'brush', brush: settings, foreground: '#ff5700' })
      const shape = { op: 'select', shape: 'rect', rect: { x: 490, y: 3, width: 44, height: 24 }, mode: 'replace', feather: 3 }
      const token = await ctx.select(brush, state, selectionCommandForShape(shape), pool)
      const candidate = ctx.stroke(token, state, samples)
      const selection = await pool.select(null, state.canvas, { type: 'draw', op: 'replace', feather: 3,
        shape: { kind: 'rect', points: [{ x: 490, y: 3 }, { x: 534, y: 27 }] } })
      const draw = async (options, coverage, batches) => {
        const stroke = engine.start(options)
        try {
          for (const [tx, tile] of inputs.entries()) {
            stroke.addTile(String(tx), {
              x: tx * edge, y: 0, width: edge, height, pixels: tile,
              coverage: Uint8Array.from({ length: edge * height }, (_, i) =>
                coverageAt(coverage, tx * edge + i % edge, Math.floor(i / edge))),
            })
          }
          batches.forEach((batch, i) => stroke.draw(batch, i === batches.length - 1))
          const out = new Uint8Array(pixels.length)
          for (const tx of [0, 1]) {
            const tile = await stroke.read(String(tx))
            for (let y = 0; y < height; y++) {
              out.set(tile.subarray(y * edge * 4, (y + 1) * edge * 4), (y * width + tx * edge) * 4)
            }
          }
          return out
        } finally {
          stroke.dispose()
        }
      }
      const pen = new BrushInput(samples[0], 'pen', settings)
      const hand = await draw({ tool: 'brush', color: '#ff5700', settings, mask: false, lockAlpha: false }, selection,
        [[pen.start], pen.read(samples.slice(1, 2)), pen.read(samples.slice(2), true)])
      const result = await draw(candidate.options, candidate.selection, [candidate.points])
      same(result, hand, '跨块软笔')
      for (const x of [511, 512]) {
        const i = (16 * width + x) * 4
        if (result[i] === pixels[i]) throw new Error('软笔未跨过分界')
      }
      // 原图和画笔同色，即使 RGBA 不变，也能分辨真实覆盖、预测点和选区外。
      const footprint = async ({ settings: patch, options, mask, coverage, predict = false } = {}) => {
        const opts = { tool: 'brush', color: '#ffffff', mask: !!mask, lockAlpha: false, ...options,
          settings: { ...defaultBrush('brush'), size: 1, hardness: 100, ...patch } }
        const stroke = engine.start(opts)
        const pixels = new Uint8Array(35 * (mask ? 1 : 4)).fill(255)
        try {
          stroke.addTile('edge', { x: 0, y: 0, width: 35, height: 1, pixels, coverage })
          const tap = x => ({ x: x + 0.5, y: 0.5, pressure: 1 })
          stroke.draw([tap(31)], !predict, predict ? [tap(34)] : [])
          const { pixels: result, footprint } = await stroke.readWithCoverage('edge')
          if (pixels.some((v, i) => result[i] !== v)) throw new Error('同色重画改变原始样本')
          return Array.from(footprint)
        } finally {
          stroke.dispose()
        }
      }
      const checkBits = async (config, expected) => {
        const actual = await footprint(config)
        if (actual.length !== 2 || actual[0] !== expected[0] || actual[1] !== expected[1])
          throw new Error('笔迹覆盖有误 ' + JSON.stringify({ config, actual, expected }))
      }
      await checkBits({}, [2 ** 31, 0])
      await checkBits({ predict: true }, [2 ** 31, 0])
      await checkBits({ mask: true }, [2 ** 31, 0])
      await checkBits({ settings: { flow: 0 } }, [0, 0])
      await checkBits({ settings: { opacity: 0 } }, [0, 0])
      await checkBits({ coverage: new Uint8Array(35) }, [0, 0])
      const softEdge = new Uint8Array(35)
      softEdge[32] = 1
      softEdge[34] = 255
      await checkBits({ coverage: softEdge, settings: { size: 10, hardness: 0 } }, [0, 5])
      const big = engine.start({ tool: 'brush', mask: false, lockAlpha: false, color: '#ffffff',
        settings: { ...defaultBrush('brush'), size: 1, hardness: 100 } })
      try {
        big.addTile('last', { x: -512, y: -512, width: 512, height: 512, pixels: new Uint8Array(512 * 512 * 4).fill(255) })
        big.draw([{ x: -0.5, y: -0.5, pressure: 1 }], true)
        const cost = big.bytes
        const pending = big.readWithCoverage('last')
        if (big.bytes !== cost + 512 * 512 * 4 + 2 * 32768) throw new Error('未计算覆盖缓冲区占用')
        const { footprint } = await pending
        if (big.bytes !== cost || footprint.byteLength !== 32768 || footprint.at(-1) !== 2 ** 31 ||
            footprint.subarray(0, -1).some(Boolean)) throw new Error('负偏移分块末位或释放错误')
      } finally {
        big.dispose()
      }
      // Use the real editor path and OPFS, with no network or colour change.
      const { ImageSession } = await import('/src/creative-image/state/session.ts')
      const { BrushEditing, sampleBrushColor } = await import('/src/creative-image/engine/brushEditing.ts')
      const { pixelDraftStore } = await import('/src/creative-image/state/pixelDraft.ts')
      const layer = { ...base, manifest_root_id: undefined, pixel_bounds: { x: 0, y: 0, width: 0, height: 0 },
        mask: { enabled: true, density: 1, feather: 0, default_fill: 'white' } }
      const doc = { id: 'doc', revision: '1', image: { ...state, layers: [layer] },
        unit_revs: { canvas: '1', layers: '1', 'layer:photo': '1', 'layer:photo:pixels': '1', 'layer:photo:mask': '1' } }
      // Actual GPU under the low 192 MiB profile, with a local ticket so we
      // can inspect the full patch without uploading a 38 MP document.
      const wide = async () => {
        let resolve, result
        const settled = new Promise(done => { resolve = done })
        const ticket = { sequence: 99, settled, cancel: resolve, seal: async patch => {
          try { result = await patch } finally { resolve() }
        }}
        const editor = new BrushEditing({beginStroke:()=>ticket,recordStroke(){}},view,gpu,msg=>messages.push(msg))
        const start={x:4096,y:2310,pressure:1}
        const canvas={width:8306,height:4672}
        try {
          editor.begin({layer,canvas,mask:false,selection:null,tool:'brush',color:'#ff7700',
            settings:{...defaultBrush('brush'),size:5000,hardness:100,opacity:50}},start)
          view.beforePresent()
          await new Promise(done=>setTimeout(done,20))
          editor.append([{...start,x:4300}],[])
          view.beforePresent()
          await editor.end('up')
          if (!result || result.tiles.length<70) throw Error('大画笔写入不完整 '+JSON.stringify(messages))
          const alpha=(x,y)=>{
            const tile=result.tiles.find(t=>t.tx===Math.floor(x/512)&&t.ty===Math.floor(y/512))
            return tile?.pixels[4*((y%512)*512+x%512)+3]??0
          }
          for(const x of [1600,4095,4096,6790]) {
            const a=alpha(x,start.y)
            if(a<126||a>129) throw Error('大画笔丢失、叠色或边缘不连续 '+x+' '+a)
          }
          if (alpha(1500,start.y)||alpha(6900,start.y)) throw Error('大画笔越界')
          return result.tiles.length
        } finally { editor.detach(()=>{}) }
      }
      const wideTiles=await wide()
      const store = () => pixelDraftStore('image-parity', 'doc')
      const session = new ImageSession({
        accountID: 'image-parity', documentID: 'doc', tabSessionID: 'test', draftStore: store(),
        clock: { now: Date.now, online: () => false, setTimeout: (f, t) => setTimeout(f, t), clearTimeout: id => clearTimeout(id) },
        transport: { readDocument: async () => doc }, publishRaster: async () => { throw new Error('空笔不应上传分块') },
      })
      await session.start()
      session.attach()
      const controller = new BrushEditing(session, view, gpu, msg => messages.push(msg))
      const input = { layer, canvas: state.canvas, mask: true, selection: null, tool: 'brush', color: '#ffffff', settings }
      try {
        controller.begin(input, samples[0])
        controller.cancel()
        controller.begin(input, samples[0])
        for (const point of samples.slice(1)) controller.append([point], [])
        if (await controller.end('up')) throw new Error('同色笔迹不应改变像素版本')
        for (let i = 0; i < 150 && !session.snapshot().localSave?.durable; i++) await new Promise(r => setTimeout(r, 10))
        const draft = await store().read('test')
        if (draft?.commands.length !== 1 || draft.rasters.size || draft.commands[0].ops.length ||
            draft.commands[0].evidence?.face !== 'mask' || session.historyCursor() !== null)
          throw new Error('同色保护没有保存到 OPFS ' + JSON.stringify(session.snapshot().localSave))
        const raw = atob(draft.commands[0].evidence.encoded)
        if (!raw.length || raw.length % 6) throw new Error('游程无效')
        const spans = new DataView(Uint8Array.from(raw, c => c.charCodeAt(0)).buffer)
        let crossed = false
        for (let i = 0; i < raw.length; i += 6) {
          const x = spans.getUint32(i, true) % width
          if (x < edge && x + spans.getUint16(i + 4, true) > edge) crossed = true
        }
        if (!crossed) throw new Error('跨块笔迹的覆盖出现断点')
        const { toCompositorScene } = await import('/src/creative-image/engine/renderEdits.ts')
        const picked = await sampleBrushColor(session, gpu, toCompositorScene, layer.id, true,
          samples[0], 'current', 1, new AbortController().signal)
        if (picked !== '#ffffff' || session.historyCursor() !== null || session.snapshot().pendingCount !== 1)
          throw new Error('取色只应返回固定色值')
        for (const [i, color] of [picked, '#ffffff'].entries()) {
          controller.begin({ ...input, color, tool: 'eraser' }, samples[0])
          await controller.end('up')
          for (let i = 0; i < 150 && !session.snapshot().localSave?.durable; i++) await new Promise(r => setTimeout(r, 10))
          const next = await store().read('test')
          const proof = next?.commands.at(-1)?.evidence
          if (next?.commands.length !== i + 2 || proof?.face !== 'mask' || !proof.encoded || 'sampleRevision' in proof)
            throw new Error('蒙版同色笔迹只应保护实际覆盖')
        }

        // Delay delivery of A, not its GPU work. B must borrow its sealed
        // texture (including the taper) and may finish readback before A.
        const { BrushStroke } = await import('/src/creative-image/engine/brush.ts')
        const read = BrushStroke.prototype.readWithCoverage
        const image = { ...input, mask: false, settings: { ...defaultBrush('brush'),
          preset: { id:'round-hard',version:2 }, size: 18, hardness: 100, dynamics: {end_px:80} } }
        const p = x => ({ x: x+.5, y: 12.5, pressure:1 })
        let unlock, called = 0, second
        const hold = new Promise(done=>{unlock=done})
        const back = new Promise(done=>{second=done})
        BrushStroke.prototype.readWithCoverage = async function(key) {
          const n = ++called
          const data = await read.call(this,key)
          if (n===1) await hold
          if (n===2) second()
          return data
        }
        const root = () => session.snapshot().projected.layers[0].manifest_root_id
        let a,b
        try {
          if (!controller.begin(image, p(8))) throw Error('A blocked')
          controller.append([p(126)], [p(151)])
          view.beforePresent()
          controller.append([p(216)], [p(288)])
          view.beforePresent()
          a = controller.end('up')
          if (!controller.begin({...image,tool:'eraser', settings:{...image.settings,size:6,dynamics:undefined}},p(200)))
            throw Error('B blocked')
          b = controller.end('up')
          await Promise.race([back,new Promise((_,fail)=>setTimeout(()=>fail(Error('B read blocked '+messages)),3000))])
          if (root()) throw Error('B published before A')
        } finally {
          BrushStroke.prototype.readWithCoverage = read
          unlock()
        }
        if (!await a || !await b) throw Error('Two pens did not land '+messages)
        const inspect = async () => {
          const manifests = await session.pixelsForRead(session.snapshot().projected.layers,(id,t)=>view.adoptImportedTile(id,t))
          const m=manifests.get(root())
          const t=await view.readRawTile(m.tiles[0].tile_id)
          const alpha=(x,y)=> x<m.bounds.x || x>=m.bounds.x+t.width || y<m.bounds.y || y>=m.bounds.y+t.height
            ? 0 : t.pixels[4*((y-m.bounds.y)*t.width+x-m.bounds.x)+3]
          return [alpha(200,12),alpha(190,12),alpha(190,18),alpha(220,12)]
        }
        const erased = await inspect()
        if (String(erased)!=='0,255,0,0') throw Error('wrong tail '+erased)
        if (!(await session.undo()).applied || (await inspect())[0]!==255) throw Error('undo eraser')
        if (!(await session.undo()).applied || root()) throw Error('undo stroke')
        for (const expected of [[255,255,0,0],erased]) {
          const redo = await session.redo()
          const actual = root() && await inspect()
          if (!redo.applied || String(actual)!==String(expected)) throw Error('redo mismatch '+ JSON.stringify({redo,expected,actual,root:root(),messages,notice:session.snapshot().notice}))
        }

      } finally {
        controller.detach(() => {})
        session.dispose()
      }
      return { journal: 'OPFS', orderedFineStrokes: 2, wideTiles, messages, adjustments: 18, blends: 27, footprintCases: 8, curveBytes: reference.length, brushBytes: result.length }
    } finally {
      ctx.close()
      view.dispose()
      pool.dispose()
      gpu.dispose()
    }
  })
  await page.route('**/documents/i5-test/revisions?*', route => route.fulfill({ json: { items: [], next_cursor: null } }))
  await page.evaluate(async () => {
    await import('/src/creative-image/image.css')
    const { history } = await import('/selection-mount.js')
    history()
  })
  const drawer = page.getByRole('complementary', { name: '历史版本' })
  await drawer.getByText('本次已保留现状（1）').click()
  await drawer.getByText('未撤销「蒙版笔迹」').waitFor()
  assert.ok(await drawer.getByText('助手已更新该内容（第 9 版）').isVisible())
  assert.ok(await drawer.locator('ol').evaluate(el => el.scrollWidth <= el.clientWidth &&
    getComputedStyle(el).overflowY === 'auto' && el.getBoundingClientRect().height > 0))
  await drawer.getByRole('button', { name: '关闭历史版本' }).click()
  await drawer.waitFor({ state: 'detached' })
  await page.evaluate(async()=>{window.strokes=(await import('/selection-mount.js')).mountTip()})
  const target=page.locator('#stroke-input')
  await target.scrollIntoViewIfNeeded()
  const tryInput = async (cancel=false)=>{
    const rect=await target.boundingBox()
    await page.mouse.move(rect.x+40,rect.y+40)
    await page.mouse.down()
    await page.mouse.move(rect.x+400,rect.y+80,{steps:6})
    if(cancel)await page.keyboard.press('Escape')
    await page.mouse.up()
  }
  await tryInput()
  await page.getByRole('button',{name:'笔尖设置'}).click()
  const tipPanel=page.getByRole('dialog',{name:'笔尖设置'})
  const taper=tipPanel.getByRole('checkbox',{name:'收锋'})
  assert.ok(!await taper.isChecked())
  await taper.check()
  const tail=tipPanel.getByRole('spinbutton',{name:'收笔长度'})
  await tail.fill('48')
  await tail.press('Enter')
  assert.equal(await tail.inputValue(),'48')
  await taper.uncheck()
  assert.equal(await tail.count(),0)
  await taper.check()
  assert.equal(await tail.inputValue(),'48')
  assert.ok(await tipPanel.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().height>0))
  await page.keyboard.press('Escape')
  await tipPanel.waitFor({state:'detached'})
  await tryInput(true)
  await tryInput()
  const [old,up,current,cancel,next,done]=await page.evaluate(()=>window.strokes)
  assert.deepEqual([old.preset.version,up,current.preset.version,cancel,next.dynamics.end_px,done],
    [1,'up',2,'cancel',48,'up'])
  assert.deepEqual([...errors, ...report.messages], [])
  console.log(report)
} finally {
  await browser?.close()
  await server.close()
}
