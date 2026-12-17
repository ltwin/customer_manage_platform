// Run in frontend with node scripts/creative-image-collaboration.e2e.mjs [60mp|67mp].
// Both I0 RGBA files must already exist. No network downloads or credentials.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { rmSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { build, preview } from 'vite'

const samples = process.argv.slice(2)
if (!samples.length) samples.push('60mp', '67mp')
const evidence = resolve(process.env.SCREENSHOT_DIR || '../var/qa/i5/phase6')
const outDir = resolve(evidence, 'bundle')
if (!process.env.I5_SKIP_BUILD) await build({ build: { outDir, emptyOutDir: false } })
// Compile the comparison probe separately so it can't warm or affect the app chunks.
await build({ configFile: false, publicDir: false, base: '/probe/', build: {
  outDir: resolve(outDir, 'probe'), emptyOutDir: false,
  rollupOptions: { input: 'scripts/creative-image-collaboration-probe.mjs', output: { entryFileNames: 'entry.js' } },
} })
const server = await preview({ configFile: false, build: { outDir }, preview: { host: '127.0.0.1', port: 0 } })
try {
  for (const sample of samples) {
    assert.ok(['60mp', '67mp'].includes(sample))
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^I[1-5]_/.test(k)))
    rmSync(resolve(evidence,sample+'.ok'),{force:true})
    const child = spawn(process.execPath, ['--experimental-transform-types', 'scripts/creative-image.e2e.mjs'], {
      stdio: 'inherit',
      env: { ...env, CREATIVE_EDITOR_URL: server.resolvedUrls.local[0].replace(/\/$/, ''),
        I5_BENCH: sample, SCREENSHOT_DIR: evidence },
    })
    const status = await new Promise((resolve, reject) => child.once('exit', resolve).once('error', reject))
    assert.equal(status, 0)
    writeFileSync(resolve(evidence, sample + '.ok'), 'Browser assertions passed\n')
  }
} finally { await server.close() }
