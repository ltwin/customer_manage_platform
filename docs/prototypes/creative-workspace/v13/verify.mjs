// Run against the real V13 UI with a throwaway API, model credentials omitted.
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
const check = await fetch('http://127.0.0.1:8793/v13.html')
assert.ok(check.ok && (await check.text()).includes('/src/shootpose/main.tsx'), '请先运行 V13 start.sh')
const socket = createServer().listen(18813, '127.0.0.1')
await once(socket, 'listening')
socket.close()
await once(socket, 'close')
const qa = join(root, 'var/v13/qa')
mkdirSync(qa, { recursive: true })
const tmp = mkdtempSync(join(qa, 'binding-'))
const label = 'eurika-shoot-v13-' + basename(tmp).toLowerCase()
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
  'docs/prototypes/creative-workspace/v13',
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
const overlay = readFileSync(main, 'utf8').replace('127.0.0.1:18793', '127.0.0.1:18813')
assert.ok(overlay.includes('127.0.0.1:18813') && !overlay.includes('127.0.0.1:18793'))
writeFileSync(file('main.go'), overlay)
writeFileSync(file('overlay.json'), JSON.stringify({ Replace: { [main]: file('main.go') } }))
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
    file('backend/bin/shootdemo-v13'),
    './cmd/shootdemo',
  ],
  { cwd: join(root, 'backend'), stdio: 'inherit', env: { ...process.env, GOMAXPROCS: '2' } },
)
child = spawn(process.execPath, [file(launcher), '/dev/null', 'v13'], {
  cwd: tmp,
  env,
  detached: true,
  stdio: ['ignore', 'ignore', 'inherit'],
})
let ready = false
for (let i = 0; i < 120; i++) {
  if (child.exitCode !== null) break
  const response = await fetch('http://127.0.0.1:18813/healthz', { signal: AbortSignal.timeout(1500) }).catch(
    () => null,
  )
  if (response?.ok) {
    ready = true
    break
  }
  await pause(500)
}
assert.ok(ready, '临时 V13 演示服务未就绪')
const test = spawn(
  process.execPath,
  ['--experimental-transform-types', 'scripts/shoot13.e2e.mjs', ...process.argv.slice(2)],
  { cwd: join(root, 'frontend'), env: { ...env, SHOOT_PREVIEWS: qa }, stdio: 'inherit' },
)
const [result] = await once(test, 'exit')
process.exitCode = result ?? 1
stop()
if (child.exitCode === null && child.signalCode === null) await once(child, 'exit')
