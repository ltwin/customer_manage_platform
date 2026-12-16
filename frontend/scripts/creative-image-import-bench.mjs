// Opt-in loopback benchmark. All concurrent original/part bodies share one uplink.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { decodeLti1 } from '../src/creative-image/workers/lti1.ts'

const exec = promisify(execFile)

export function limitedImportUpload(bytesPerSecond) {
  let next = 0
  return async (req, url, token) => {
    const bytes = req.postDataBuffer() ?? Buffer.alloc(0)
    async function* stream() {
      for (let i = 0; i < bytes.length; i += 64 * 1024) {
        const chunk = bytes.subarray(i, i + 64 * 1024)
        next = Math.max(next, performance.now()) + chunk.length * 1000 / bytesPerSecond
        await delay(Math.ceil(next - performance.now()))
        yield chunk
      }
    }
    return fetch(url, { method: req.method(), duplex: 'half', redirect: 'error', body: bytes.length ? stream() : null,
      headers: { authorization: 'Bearer ' + token, 'content-type': req.headers()['content-type'] ?? 'application/octet-stream',
        'content-length': String(bytes.length) } })
  }
}

// Sample only the Go HTTP fixture (this process's parent) and its separate Chrome
// process tree. Summed RSS counts shared pages more than once; it is not VRAM.
export async function sampleImportMemory(browser) {
  const cdp = await browser.newBrowserCDPSession()
  const { processInfo } = await cdp.send('SystemInfo.getProcessInfo')
  await cdp.detach()
  const chrome = processInfo.find((p) => p.type === 'browser').id
  let running = true, count = 0
  const peak = { chromeKiB: 0, apiKiB: 0 }
  async function sample() {
    const { stdout } = await exec('ps', ['-axo', 'pid=,ppid=,rss='])
    const rows = stdout.trim().split('\n').map((row) => row.trim().split(/\s+/).map(Number))
    const parents = new Map(rows.map(([pid, parent]) => [pid, parent]))
    let sum = 0
    for (const [pid, , rss] of rows) {
      let ancestor = pid
      while (ancestor && ancestor !== chrome) ancestor = parents.get(ancestor)
      if (ancestor === chrome) sum += rss
    }
    const api = rows.find(([pid]) => pid === process.ppid)
    if (!api || !sum) throw new Error('Import benchmark process tree unavailable')
    peak.chromeKiB = Math.max(peak.chromeKiB, sum)
    peak.apiKiB = Math.max(peak.apiKiB, api[2])
    count++
  }
  await sample()
  const idle = { ...peak }
  const loop = (async () => {
    while (running && browser.isConnected()) {
      await delay(100)
      if (running && browser.isConnected()) await sample()
    }
  })()
  return async () => {
    running = false
    await loop
    return { idle, peak, samples: count }
  }
}

// Installed in the benchmark tab immediately before file selection. Measure the
// union of compressTile dispatch-to-reply intervals; parallel workers count once.
export function measureClientEncoding() {
  const post = Worker.prototype.postMessage
  let active = 0, start = 0, elapsed = 0, tiles = 0
  Worker.prototype.postMessage = function (request, ...args) {
    if (request?.op === 'compressTile') {
      if (active++ === 0) start = performance.now()
      tiles++
      const complete = (event) => {
        if (event.data.id !== request.id) return
        this.removeEventListener('message', complete)
        if (--active === 0) elapsed += performance.now() - start
      }
      this.addEventListener('message', complete)
    }
    return post.call(this, request, ...args)
  }
  window.readImportEncoding = () => ({ tiles, activeMs: Math.round(elapsed) })
}

// Read immutable source tiles after reopening. PNG export/compositing may discard
// RGB under zero alpha, so also compare the unassociated RGBA of every saved tile.
export async function verifyImportPixels(api, image, file, token) {
  const ref = JSON.parse(await readFile(file, 'utf8'))
  const post = async (path, body) => {
    const response = await fetch(api + '/api/v1/creative/' + path, {
      method: 'POST', redirect: 'error', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    assert.equal(response.status, 200, path)
    return response.json()
  }
  assert.deepEqual([image.canvas.width, image.canvas.height], [ref.width, ref.height])
  assert.equal(image.layers.length, 1)
  const id = image.layers[0].manifest_root_id
  const { manifests } = await post('image-manifests/batch-get', { manifest_ids: [id] })
  const { tiles, tile_edge, pixel_format, bounds } = manifests[id]
  assert.deepEqual(bounds, { x: 0, y: 0, width: ref.width, height: ref.height })
  assert.equal(tile_edge, 512)
  assert.equal(pixel_format, 'rgba8')
  const hashes = {}
  for (let i = 0; i < tiles.length; i += 256) {
    const batch = tiles.slice(i, i + 256)
    const ids = [...new Set(batch.map(t => t.tile_id))]
    const { items } = await post('image-tiles/read-tickets', { tile_ids: ids })
    const byID = new Map(items.map(t => [t.tile_id, t.url]))
    for (const { tile_id, tx, ty } of batch) {
      assert.ok(byID.has(tile_id), 'missing read ticket')
      const url = new URL(byID.get(tile_id), api)
      assert.equal(url.origin, api)
      const response = await fetch(url, { redirect: 'error' })
      assert.equal(response.status, 200)
      const decoded = await decodeLti1(new Uint8Array(await response.arrayBuffer()), {
        format: 'rgba8',
        width: Math.min(tile_edge, ref.width - tx * tile_edge),
        height: Math.min(tile_edge, ref.height - ty * tile_edge),
      })
      const key = tx + ',' + ty
      assert.ok(!Object.hasOwn(hashes, key), key)
      hashes[key] = decoded.sha256
    }
  }
  assert.deepEqual(hashes, ref.tiles, 'persisted RGBA including hidden RGB must equal the independent source')
  console.log('VERIFIED_RGBA', JSON.stringify({ tiles: tiles.length, hiddenRGB: ref.hiddenRGB, partial: ref.partial, alphaOne: ref.alphaOne }))
}
