import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'

const output = process.env.SCREENSHOT_DIR
const us = ms=>Math.round(ms*1000)
const p95 = values => [...values].sort((a,b) => a-b)[Math.ceil(values.length*.95)-1]

export function fixture(tag, { doc, uniqueTileCount }, manifests, canvasDoc) {
  const { canvas, layers } = doc.image
  const target = layers.at(-1)
  const nodeID = 'node_bench_' + tag
  const card = canvasDoc.nodes.find(node => node.id === nodeID).document_summary
  card.image.preview_revision = doc.revision
  const centerX = Math.floor(canvas.width / 1024) * 512 + 256
  const centerY = Math.floor(canvas.height / 1024) * 512 + 256
  const pending = [], results = [], writes = [], requests = [], scripts = new Set()
  const snapshots = new Map()
  function handle(path, req) {
    requests.push(path)
    if (path.endsWith('/agent/catalog')) return { skills:[], models:[],
      limits:{attachments:10,image_preview_count:8,auto_compact_percent:80} }
    if (path.endsWith('/i5-outbox-ack')) {
      const hashes = req.postDataJSON()
      assert.equal(new Set(hashes).size,5)
      assert.ok(hashes.every(v=>/^[a-f0-9]{64}$/.test(v)))
      return { accepted:hashes.length }
    }
    if (path.endsWith('/image-jobs')) return { jobs: [] }
    if (path.endsWith('/image-jobs/claim')) return { job: pending.shift() || null }
    if (path.endsWith('/image-inputs')) return { input_id: 'ev_' + req.postDataJSON().operation_id }
    if (path.includes('/image-jobs/') && path.endsWith('/complete')) {
      const { error, result } = req.postDataJSON()
      results.push(result || error)
      return { id:path.split('/').at(-2), state:error?'failed':'succeeded', result:{} }
    }
    if (path.includes(doc.id + '/revisions/')) {
      const revision = path.split('/').at(-1)
      return { revision, view: { image: snapshots.get(revision) } }
    }
    if (path.endsWith(doc.id + '/commands')) {
      const { operations, expected } = req.postDataJSON().payload
      const unit = 'layer:' + target.id + ':pixels'
      assert.equal(expected[unit], doc.unit_revs[unit])
      assert.equal(operations.length, 1)
      const [op] = operations
      assert.equal(op.op, 'set_layer_pixels')
      assert.equal(op.id, target.id)
      const old = manifests.get(target.manifest_root_id)
      const next = manifests.get(op.manifest_root_id)
      const previous = new Set(old.tiles.map(t => t.tile_id))
      assert.equal(old.tiles.length, next.tiles.length)
      const dirty = next.tiles.filter(t => !previous.has(t.tile_id))
      writes.push(dirty.map(t => [t.tx,t.ty]))
      target.manifest_root_id = op.manifest_root_id
      doc.revision = String(Number(doc.revision)+1)
      doc.unit_revs[unit] = doc.revision
      return { revision:doc.revision, changed_units:[unit], annotated_units:[], removed_units:[], reset_required:false }
    }
  }
  async function instrument(page) {
    page.on('request', request => {
      const path = new URL(request.url()).pathname
      if (path.startsWith('/assets/') && /\.(js|css|wasm)$/.test(path)) scripts.add(path)
      if (path.startsWith('/tiles/') || path.startsWith('/upload-part/')) requests.push(path)
    })
    await page.addInitScript(() => {
      window.trial = { traffic:{ decoded:0, hits:0, thumbReads:0, viewReads:0, otherReads:0, shaders:0 },
        heap:0, lifted:[], saved:[] }
      const t = window.trial
      const shader = GPUDevice.prototype.createShaderModule
      GPUDevice.prototype.createShaderModule = function(...args) {
        t.traffic.shaders++
        return shader.apply(this,args)
      }
      window.Worker = class extends window.Worker {
        requests = new Map()
        postMessage(message,...args) {
          if (message?.op==='fetchAndDecodeTile') {
            // Thumbnail reads explicitly ask for mip 3 without a required
            // source size. Viewport reads specify the tile dimensions.
            this.requests.set(message.id,message.expectedWidth ? 'viewReads' :
              message.downsampleMip===3 ? 'thumbReads' : 'otherReads')
          }
          super.postMessage(message,...args)
        }
        constructor(...args) {
          super(...args)
          this.addEventListener('message', ({data}) => {
            const source = this.requests.get(data?.id)
            if (source) this.requests.delete(data.id)
            if (data?.ok && ['decodeTile','fetchAndDecodeTile'].includes(data.op)) {
              t.traffic.decoded += data.pixels.byteLength
              if (data.fromCleanCache) t.traffic.hits++
              else if (source) t.traffic[source]++
            }
          })
        }
      }
      setInterval(() => { t.heap = Math.max(t.heap, performance.memory?.usedJSHeapSize ?? 0) }, 50)
      window.addEventListener('pointerup', e => {
        if (e.target.closest?.('.cc-image-viewport')) t.lifted.push(performance.now())
      }, true)
      const original = window.fetch
      window.fetch = async (input, init) => {
        const response = await original(input, init)
        if (/doc_bench_.*\/commands/.test(String(input))) t.saved.push(performance.now())
        return response
      }
    })
  }
  async function warmup(page, sample, data) {
    sample.serverPreview = card.image.preview_revision
    sample.startRevision = doc.revision
    const start = requests.length
    const bytes = await page.evaluate(() => {
      window.trial.heap = 0
      return window.trial.traffic
    })
    sample.open = await openEditor(page,nodeID)
    if (!sample.hot) data.viewport = await widths(page)
    await detail(page)
    sample.thumbnails = await thumbnails(page)
    await quiet(requests)
    sample.openIO = await io(page, requests.slice(start), bytes)
    const beforeIdle = await page.evaluate(()=>window.trial.traffic)
    const wait = requests.length
    await page.waitForTimeout(2400)
    sample.idle = await io(page,requests.slice(wait),beforeIdle)
    sample.storage = await page.evaluate(async ()=>(await navigator.storage.estimate()).usage)
    console.log('first paint', sample.open, sample.openIO, sample.idle)
  }
  async function run(page, brushBench, meta) {
    const data = { meta, tag, uniqueTileCount, rounds:[] }
    const log = () => writeFileSync(join(output,tag+'.json'),JSON.stringify(data,null,2))
    const baseline = new Set(scripts)
    for (const hot of [false,true]) {
      const sample = { hot }
      data.rounds.push(sample)
      console.log(tag, hot?'hot':'cold')
      try {
        await warmup(page, sample, data)
        sample.brush = await brushBench(page,nodeID)
        await thumbnails(page)
        await configure(page,canvas,centerX,centerY)
        await quiet(requests)
        const base = target.manifest_root_id
        const revision = doc.revision
        snapshots.set(revision,structuredClone(doc.image))
        const cursor = writes.length
        const jobsStart = results.length
        const decoded = await page.evaluate(() => {
          window.trial.lifted = []
          window.trial.saved = []
          return window.trial.traffic
        })
        const offset = requests.length
        const y = hot ? 1 : -1
        const jobs = Array.from({ length:10 }, (_,i) => ({
          id: 'trial_' + revision + '_' + i, kind:'edit_image_doc', document_id:doc.id, revision,
          generation:1, lease_token:'fixture', lease_until:'2035-01-01T00:00:00Z', deadline_at:'2035-01-01T00:03:00Z',
          input:{ history:[], operations: [i < 2 ? {
            op:'brush', id:target.id, color:'#d9475f', settings:{size:64},
            points:[{x:centerX-60,y:centerY+(i===0?y*41:640)},{x:centerX+480,y:centerY+(i===0?y*41:640)}],
          } : {op:'sample', id:target.id, x:centerX+i, y:centerY, size:3}] },
        }))
        // Each pointer down releases one frozen read or candidate. A tool that
        // has yielded may continue in the gap before the next stroke.
        for (const job of jobs) await stroke(page, jobs.indexOf(job), y, () => pending.push({...job, canvas_id:canvasDoc.id}))
        await page.waitForFunction(rev => {
          const state = window.__imageEditorDebug.getSessionSummary()
          return state.revision!==rev && !state.pendingStrokes && state.statusKind==='idle'
        },revision,{timeout:12000})
        const deadline = Date.now()+12000
        while (results.length < jobsStart+10 && Date.now()<deadline) await page.waitForTimeout(50)
        assert.equal(results.length,jobsStart+10)
        sample.changes = writes.slice(cursor)
        assert.ok(sample.changes.length && sample.changes.every(c=>c.length===5),JSON.stringify(sample.changes))
        const replies = results.slice(jobsStart)
        assert.ok(replies.slice(2).every(r=>r.sample),JSON.stringify(replies))
        const timing = await page.evaluate(()=>window.trial)
        assert.equal(timing.lifted.length,10)
        // The editor coalesces paint for 800 ms. Do not equate this end-to-end
        // duration with AC-7's five-block worker encode-to-receipt budget.
        assert.equal(timing.saved.length,sample.changes.length)
        sample.burst = { penUp:timing.lifted, received:timing.saved,
          afterLastPenUp:timing.saved.at(-1)-timing.lifted.at(-1) }
        sample.interleaved = await io(page, requests.slice(offset), decoded)
        sample.interleaved.jobs = jobs.map(job => job.input.operations[0].op)
        sample.peakHeap = timing.heap
        const tel = await page.evaluate(()=>window.__imageEditorDebug.getTelemetry())
        sample.gpu = { peak:tel.peakPoolBytes, limit:tel.poolLimitBytes }
        const detailInput = { document:doc.id, revision:doc.revision, layerID:target.id, canvas,
          base, head:target.manifest_root_id }
        if (!hot) await page.addScriptTag({type:'module',url:'/probe/entry.js'})
        await page.waitForFunction(()=>!!window.benchReview)
        const compare = (reply) => page.evaluate(input => window.benchReview(input), {
          ...detailInput, proposal:reply.operations[0].manifest_root_id,
        })
        const beforeReview = requests.length
        sample.disjoint = await compare(replies[1])
        sample.overlap = await compare(replies[0])
        sample.reviewIO = counts(requests.slice(beforeReview))
        assert.equal(sample.reviewIO.uploaded,0)
        assert.equal(sample.disjoint.previewExtraBytes,0)
        assert.equal(sample.overlap.previewExtraBytes,6*1024*1024)
        assert.equal(sample.overlap.previewBlocks,2)
        assert.equal(sample.disjoint.decoded,0)
        assert.equal(sample.overlap.compared,2)
        assert.equal(sample.overlap.decoded,6*1024*1024)
        assert.ok(sample.overlap.conflictPixels>0 && sample.overlap.peak<=8*1024*1024)
        const responsive = r => r.presented===60 && r.uploads===0 && r.belowHits>=59 && r.partial>=59 &&
          r.worst<20 && r.submitP95<=16.7 && r.gpuCompletionP95<=16.7
        // Preserve raw measurements and separate the original AC-7 targets
        // from I1's explicit headless 60 Hz quantization allowance.
        sample.gates = {
          firstVisible:sample.open.ms <= (hot?50:1000), idleTiles:sample.idle.tiles===0,
          brushAC7:sample.brush.every(r=>responsive(r) && us(r.intervalP95)<=16700 && r.fps>=60),
          brushI1:sample.brush.every(r=>responsive(r) && us(r.intervalP95)<=16800 && r.fps>=59.95),
          gpu:tel.peakPoolBytes<=tel.poolLimitBytes,
        }
        assert.ok(sample.interleaved.distinct<uniqueTileCount,'full document downloaded during burst')
        console.log('burst',sample.burst.afterLastPenUp,sample.interleaved,sample.overlap,sample.gates)
        await page.locator('.cc-image-topbar button[title*="返回画布"]').click()
        await page.locator('.cc-image-editor').waitFor({state:'detached'})
        await page.waitForTimeout(180)
        sample.dirtyIDs = sample.changes.at(-1).map(([x,y])=>
          manifests.get(target.manifest_root_id).tiles.find(t=>t.tx===x && t.ty===y).tile_id)
      } catch (error) {
        console.error('state',await page.evaluate(()=>[window.__imageEditorDebug?.getSessionSummary(),window.trial]),
          writes.length,results.length,results.find(v=>v.code),requests.slice(-8))
        throw error
      } finally { log() }
    }
    for (const sample of data.rounds) {
      const timing = await page.evaluate(ids=>window.benchOutbox(ids),sample.dirtyIDs)
      sample.outbox = { ...timing, p95:p95(timing.samples) }
      sample.gates.fiveTiles = sample.outbox.p95<=100
      console.log('outbox',sample.hot,sample.outbox.p95)
    }
    // Compare the quick reopen (pending preview) with a fresh canvas snapshot
    // at the exact saved revision. The same browser profile keeps the OPFS
    // cache. The thumbnail/preview itself is a test stub in both cases.
    card.image.preview_revision = doc.revision
    await page.reload({waitUntil:'domcontentloaded'})
    await page.locator('.react-flow__node[data-id="'+nodeID+'"]').waitFor()
    data.synced = { hot:true }
    await warmup(page,data.synced,data)
    await page.locator('.cc-image-topbar button[title*="返回画布"]').click()
    await page.locator('.cc-image-editor').waitFor({state:'detached'})
    data.lazyAssets = [...scripts].filter(name=>!baseline.has(name)).map(name=>{
      const body = readFileSync(join(output,'bundle',name))
      return { name, bytes:body.length, gzip:gzipSync(body).length }
    })
    data.lazyBytes = data.lazyAssets.reduce((n,v)=>n+v.bytes,0)
    data.lazyGzip = data.lazyAssets.reduce((n,v)=>n+v.gzip,0)
    log()
    assert.equal(data.synced.idle.tiles,0,'synchronized preview re-downloaded image tiles')
    assert.equal(data.synced.idle.tickets,0,'synchronized preview fetched tile tickets')
  }
  return { handle, instrument, run }
}

function counts(paths) {
  const tiles = paths.filter(p=>p.startsWith('/tiles/'))
  return { requests:paths.length, tiles:tiles.length, distinct:new Set(tiles).size,
    uploaded:paths.filter(p=>p.startsWith('/upload-part/')).length,
    claims:paths.filter(p=>p.endsWith('/image-jobs/claim')).length,
    tickets:paths.filter(p=>p.endsWith('/image-tiles/read-tickets')).length,
    completions:paths.filter(p=>p.includes('/image-jobs/') && p.endsWith('/complete')).length,
    manifests:paths.filter(p=>p.endsWith('/image-manifests/batch-get')).length }
}
async function io(page, paths, bytes) {
  const now = await page.evaluate(()=>window.trial.traffic)
  return { ...counts(paths), ...Object.fromEntries(Object.keys(now).map(k=>[k,now[k]-bytes[k]])) }
}
function openEditor(page,id) {
  return page.evaluate(async id=>{
    const node = document.querySelector('.react-flow__node[data-id="'+id+'"]')
    const start = performance.now()
    node.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))
    while (performance.now()-start<4000) {
      const tel = window.__imageEditorDebug?.getTelemetry()
      if (tel && tel.coldFirstVisibleMs!==null) return {ms:performance.now()-start,renderMs:tel.coldFirstVisibleMs,tier:tel.tier}
      await new Promise(requestAnimationFrame)
    }
    throw new Error('First paint timeout')
  },id)
}
async function widths(page) {
  const result = []
  for (const width of [1024,1280,1440]) {
    await page.setViewportSize({width, height:768})
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
    const size = await page.locator('.cc-image-viewport').boundingBox()
    const toggle = page.locator('.cc-image-topbar button[aria-label="切换助手面板"]')
    await toggle.click()
    const panel = page.locator('.cc-agent-panel:visible')
    await panel.waitFor({timeout:3000})
    await page.waitForFunction(()=>window.__imageEditorDebug.getLayout().agentWidth>0)
    const withAgent = await page.locator('.cc-image-viewport').boundingBox()
    const agent = await panel.boundingBox()
    result.push({width, viewport:size.width, height:size.height, withAgent:withAgent.width, panel:agent.width})
    assert.ok(Math.min(size.width,withAgent.width)>=520 && withAgent.x+withAgent.width<=agent.x+1,JSON.stringify(result))
    await toggle.click()
    await panel.waitFor({state:'hidden',timeout:3000})
  }
  return result
}
async function thumbnails(page) {
  const start = performance.now()
  const result = await page.waitForFunction(()=>{
    const list = document.querySelector('.cc-image-layer-list')
    const {top,bottom} = list.getBoundingClientRect()
    const visible = [...list.querySelectorAll('.cc-image-layer-thumb canvas')].filter(canvas=>{
      const r=canvas.getBoundingClientRect()
      return r.top<bottom && r.bottom>top
    })
    if (!visible.length || !visible.every(c=>c.dataset.ready==='true')) return false
    return visible.map(c=>c.dataset.source)
  },undefined,{timeout:45000,polling:100})
  return {waitMs:performance.now()-start,visible:await result.jsonValue()}
}
async function detail(page) {
  await page.evaluate(()=>window.__imageEditorDebug.setCamera({zoom:1,panX:0,panY:0}))
  await page.waitForFunction(()=>{
    const t = window.__imageEditorDebug.getTelemetry()
    return t.activeMip===0 && t.previewMode==='hd' && t.inFlightTiles===0 && t.residentTiles>0
  })
}
async function configure(page,canvas,x,y) {
  await page.keyboard.press('b')
  await page.locator('.cc-image-optionsbar').getByRole('button',{name:'笔尖设置'}).click()
  const panel=page.getByRole('dialog',{name:'笔尖设置'})
  await panel.getByRole('spinbutton',{name:'大小'}).fill('16')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
  await page.evaluate(camera=>window.__imageEditorDebug.setCamera(camera),{
    zoom:.5,panX:(canvas.width/2-x)*.5,panY:(canvas.height/2-y)*.5,
  })
  await page.waitForTimeout(1000)
}
async function quiet(requests) {
  let last = requests.length
  const start = Date.now()
  while (Date.now()-start<5000) {
    await new Promise(resolve=>setTimeout(resolve,400))
    if (last===requests.length) break
    last=requests.length
  }
}
async function stroke(page,i,direction,queue) {
  const box = await page.locator('.cc-image-viewport').boundingBox()
  const x = box.x + box.width/2
  const y = box.y + box.height/2 + direction*(10+i*11)
  await page.mouse.move(x-404,y)
  await page.mouse.down()
  queue()
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
  await page.mouse.move(x+404,y,{steps:9})
  await page.mouse.up()
}
