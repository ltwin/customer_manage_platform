// Opt-in loopback benchmark. All concurrent original/part bodies share one uplink.
import { execFile } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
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
