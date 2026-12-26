// Run against the real V19 UI with a throwaway API, no provider keys or paid calls.
// Only the freshly created temporary directory and uniquely named container
// belong to this run. Do not reuse the demo account for write-path checks.
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, symlinkSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { fileURLToPath } from 'node:url'
import { basename, join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import assert from 'node:assert/strict'

const root = fileURLToPath(new URL('../../../../', import.meta.url))
const check = await fetch('http://127.0.0.1:8799/v19.html')
assert.ok(check.ok && (await check.text()).includes('/src/shootbook/main.tsx'), '请先运行 V19 start.sh')
const socket = createServer().listen(18819, '127.0.0.1')
await once(socket, 'listening')
socket.close()
await once(socket, 'close')
const qa = join(root, 'var/v19/qa/offline')
mkdirSync(qa, { recursive: true })
const tmp = mkdtempSync(join(qa, 'verify-'))
const label = 'eurika-shoot-v19-' + basename(tmp).toLowerCase()
const file = (path) => join(tmp, path)
const env = { PATH: process.env.PATH, HOME: process.env.HOME }
let child
const stop = () => {
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    try {
      process.kill(-child.pid, 'SIGTERM')
    } catch (e) {
      if (e.code !== 'ESRCH') throw e
    }
  }
}
function cleanup() {
  stop()
  const docker = (args) =>
    execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  let owned = ''
  try {
    owned = docker(['inspect', label, '--format', '{{index .Config.Labels "eurika.verify"}}'])
  } catch {
    /* not created */
  }
  if (owned === basename(tmp)) docker(['stop', '-t', '8', label])
  rmSync(tmp, { recursive: true, force: true })
}
for (const event of ['SIGINT', 'SIGTERM']) process.once(event, () => process.exit(1))
process.once('exit', cleanup)
for (const sub of ['backend/bin', 'var/v9', 'docs/prototypes/creative-workspace/v8'])
  mkdirSync(file(sub), { recursive: true })
for (const sub of [
  'frontend',
  'deploy',
  'var/v9/builtin',
  'docs/prototypes/creative-workspace/v10',
  'docs/prototypes/creative-workspace/v12',
  'docs/prototypes/creative-workspace/v16',
  'docs/prototypes/creative-workspace/v18',
  'docs/prototypes/creative-workspace/v19',
]) {
  symlinkSync(join(root, sub), file(sub), 'dir')
}
// Keep both database selection and all writable paths isolated. Fail closed
// if either of the known launch addresses changes.
const launcher = 'docs/prototypes/creative-workspace/v8/serve.mjs'
const server = readFileSync(join(root, launcher), 'utf8')
  .replace("'eurika-shoot-' + version + '-postgres'", JSON.stringify(label))
  .replace(
    "'run',",
    "'run','--rm','--tmpfs','/var/lib/postgresql/data','--label','eurika.verify=" + basename(tmp) + "',",
  )
assert.ok(server.includes(JSON.stringify(label)) && server.includes('eurika.verify='))
writeFileSync(file(launcher), server)
const main = join(root, 'backend/cmd/shootdemo/main.go')
const overlay = readFileSync(main, 'utf8').replace('127.0.0.1:18799', '127.0.0.1:18819')
assert.ok(overlay.includes('127.0.0.1:18819') && !overlay.includes('127.0.0.1:18799'))
writeFileSync(file('main.go'), overlay)
// Every path below exists only in this local test build. No real credentials.
const replacements = { [main]: file('main.go') }
const gateway = join(root, 'backend/internal/platform/llmgateway')
const assemble = join(gateway, 'assemble.go')
const mock = readFileSync(assemble, 'utf8').replace('NewOpenAICompatible(client)', 'localVendor{}')
assert.ok(mock.includes('localVendor{}'))
writeFileSync(file('assemble.go'), mock)
replacements[assemble] = file('assemble.go')
replacements[join(gateway, 'verify_provider.go')] = join(
  root,
  'docs/prototypes/creative-workspace/v19/vendor.go.txt',
)
writeFileSync(file('overlay.json'), JSON.stringify({ Replace: replacements }))
writeFileSync(
  file('test.env'),
  [
    'DEEPSEEK_API_KEY=offline-qa',
    'CREATIVE_GENERATION_PROTECTION_KEY=' + Buffer.alloc(32, 8).toString('base64'),
  ].join('\n'),
  { mode: 0o600 },
)
execFileSync(
  'go',
  [
    'build',
    '-p',
    '1',
    '-ldflags=-s -w',
    '-overlay',
    file('overlay.json'),
    '-tags',
    'shootdemo',
    '-o',
    file('backend/bin/shootdemo-v19'),
    './cmd/shootdemo',
  ],
  { cwd: join(root, 'backend'), stdio: 'inherit', env: { ...process.env, GOMAXPROCS: '2' } },
)
child = spawn(process.execPath, [file(launcher), file('test.env'), 'v19'], {
  cwd: tmp,
  env,
  detached: true,
  stdio: ['ignore', 'inherit', 'inherit'],
})
let ready = false
for (let i = 0; i < 120; i++) {
  if (child.exitCode !== null) break
  const response = await fetch('http://127.0.0.1:18819/healthz', {
    signal: AbortSignal.timeout(1500),
  }).catch(() => null)
  if (response?.ok) {
    ready = true
    break
  }
  await pause(500)
}
assert.ok(ready, '临时 V19 演示服务未就绪')
const test = spawn(
  process.execPath,
  ['--experimental-transform-types', 'scripts/shoot19.e2e.mjs', ...process.argv.slice(2)],
  {
    cwd: join(root, 'frontend'),
    env: {
      ...env,
      SHOOT_METAL: process.env.SHOOT_METAL,
      SHOOT_PREVIEWS: qa,
      SHOOT_FAKE_OUTPUT: file('sample.png'),
    },
    stdio: 'inherit',
  },
)
const [result] = await once(test, 'exit')
process.exitCode = result ?? 1
stop()
if (child.exitCode === null && child.signalCode === null) await once(child, 'exit')
