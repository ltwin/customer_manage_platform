import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const worktreeRoot = path.resolve(__dirname, '../../..')
const researchDataDir = path.join(
  worktreeRoot,
  '.lti/features/2026-12-03-scene-render-quality/features/2026-12-08-scene-traced-lighting-spike/discovery/research/data',
)

const args = process.argv.slice(2)
const getArg = (name, fallback = null) => {
  const i = args.indexOf(name)
  return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback
}
const track = getArg('--track', 'smoke')
const baseUrl = getArg('--url', process.env.SPIKE_URL || 'http://localhost:5191')
const cold = args.includes('--cold')
const forceWebGL = args.includes('--webgl')
const reversedZ = args.includes('--reversed-z')
const outName = getArg('--out', `track-${track}${cold ? '-cold' : ''}${forceWebGL ? '-webgl2' : ''}${reversedZ ? '-revz' : ''}`)

const metalFlags = ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-gpu']

await mkdir(researchDataDir, { recursive: true })

const browser = await chromium.launch({ headless: true, args: metalFlags })
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 })
  const page = await context.newPage()
  const consoleErrors = []
  page.on('pageerror', (e) => {
    console.error('[pageerror]', e.message)
    consoleErrors.push(String(e))
  })
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      console.error('[console.error]', msg.text())
      consoleErrors.push(msg.text())
    } else if (msg.text().includes('[Q3-spike]') || msg.text().includes('scene renderer')) {
      console.log(msg.text())
    }
  })

  const qs = new URLSearchParams()
  if (cold) qs.set('cold', '1')
  if (forceWebGL) qs.set('forceWebGL', '1')
  if (reversedZ) qs.set('reversedZ', '1')
  const url = `${baseUrl}/spike-traced-lighting.html${qs.toString() ? `?${qs.toString()}` : ''}`
  console.log(`Navigating to ${url}`)
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => globalThis.__spikeReady === true, { timeout: 30_000 })

  const fnName = track === 'smoke' ? 'smoke' : `runTrack${track}`
  const extraOpts = {}
  const subArg = getArg('--sub', null)
  if (subArg) extraOpts.sub = subArg

  const t0 = performance.now()
  const output = await page.evaluate(
    async ([fn, opts]) => {
      const api = globalThis.__spike
      if (!api || typeof api[fn] !== 'function') throw new Error(`Missing spike runner: ${fn}`)
      return await api[fn](opts)
    },
    [fnName, extraOpts],
  )
  const elapsedSec = ((performance.now() - t0) / 1000).toFixed(1)
  console.log(`Finished ${fnName} in ${elapsedSec}s (consoleErrors=${consoleErrors.length})`)

  // Extract base64 PNG images into files so JSON stays clean and readable.
  if (output && typeof output === 'object' && output.images && typeof output.images === 'object') {
    const imgDir = path.join(researchDataDir, 'images')
    await mkdir(imgDir, { recursive: true })
    const saved = {}
    for (const [k, dataUrl] of Object.entries(output.images)) {
      if (typeof dataUrl === 'string' && dataUrl.startsWith('data:image/png;base64,')) {
        const b64 = dataUrl.slice('data:image/png;base64,'.length)
        const file = path.join(imgDir, `${k}.png`)
        await writeFile(file, Buffer.from(b64, 'base64'))
        saved[k] = `data/images/${k}.png`
      }
    }
    output.images = saved
  }

  const record = {
    track,
    outName,
    cold,
    forceWebGL,
    reversedZ,
    elapsedSec: Number(elapsedSec),
    chromium: browser.version(),
    consoleErrors,
    output,
  }
  const jsonPath = path.join(researchDataDir, `${outName}.json`)
  await writeFile(jsonPath, JSON.stringify(record, null, 2))
  console.log(`Wrote ${jsonPath}`)
  console.log(JSON.stringify(output?.results ?? output, null, 2).slice(0, 6000))
} finally {
  await browser.close()
}
