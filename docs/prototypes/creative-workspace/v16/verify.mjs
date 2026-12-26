// Run against the real V16 UI with a throwaway API, only local provider fixtures.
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

// Exercise the price-aware route and the mainline RunningHub route
// separately, without changing the user's running demo or its credentials.
const hubCases = ['hub', 'video']
const cases = process.argv.slice(2)
const hub = cases.length > 0 && cases.every((c) => hubCases.includes(c))
if (!hub && (!cases.length || cases.some((c) => hubCases.includes(c)))) {
  const wanted = cases.length
    ? cases
    : [
        'options',
        'conflict',
        'outfit',
        'flow',
        'whileGenerating',
        'correction',
        'manual',
        'lost',
        'reuse',
        'reject',
        'single',
        'hub',
        'video',
        ...(process.env.SHOOT_METAL === '1' ? ['render', 'changed'] : []),
      ]
  for (const pick of [false, true]) {
    execFileSync(
      process.execPath,
      [process.argv[1], ...wanted.filter((c) => hubCases.includes(c) === pick)],
      { stdio: 'inherit' },
    )
  }
  process.exit(0)
}
const root = fileURLToPath(new URL('../../../../', import.meta.url))
const check = await fetch('http://127.0.0.1:8796/v16.html')
assert.ok(check.ok && (await check.text()).includes('/src/shootpose/main.tsx'), '请先运行 V16 start.sh')
const socket = createServer().listen(18816, '127.0.0.1')
await once(socket, 'listening')
socket.close()
await once(socket, 'close')
const qa = join(root, 'var/v16/qa')
mkdirSync(qa, { recursive: true })
const tmp = mkdtempSync(join(qa, 'verify-'))
const label = 'eurika-shoot-v16-' + basename(tmp).toLowerCase()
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
const overlay = readFileSync(main, 'utf8').replace('127.0.0.1:18796', '127.0.0.1:18816')
assert.ok(overlay.includes('127.0.0.1:18816') && !overlay.includes('127.0.0.1:18796'))
writeFileSync(file('main.go'), overlay)
// Every path below exists only in this local test build. No real credentials.
const replacements = { [main]: file('main.go') }
const fixture = join(root, 'docs/prototypes/creative-workspace/v16/fixtures')
function patch(sub, replace) {
  const source = join(root, 'backend/internal', sub)
  const target = file(basename(source))
  const before = readFileSync(source, 'utf8')
  const after = replace(before)
  assert.notEqual(after, before, sub)
  writeFileSync(target, after)
  replacements[source] = target
}
const gateway = 'platform/llmgateway/'
replacements[join(root, 'backend/internal', gateway, 'verify_provider.go')] = join(fixture, 'vendor.go.txt')
// Reduce local fixture latency only. Production and the real demo keep the
// gateway and recovery policy configured by the application.
patch('creativegeneration/service.go', (s) =>
  s
    .replaceAll('jobs.Defer(30 * time.Second)', 'jobs.Defer(2*time.Second)')
    .replace('time.Now().Add(30 * time.Second)', 'time.Now().Add(2*time.Second)'),
)
patch(gateway + 'generation_runtime.go', (s) =>
  s.replace('const generationPoll = 15 * time.Second', 'const generationPoll = time.Second'),
)
patch(gateway + 'assemble.go', (s) => s.replace('NewOpenAICompatible(client)', 'localVendor{}'))
patch(gateway + 'generation_aicodewith.go', (s) =>
  s
    .replace(
      'status, raw, err := a.do(ctx, http.MethodPost, "/v1/images/generations", body)',
      'status, raw, err := localSubmit(body)',
    )
    .replace(
      'status, raw, err := a.do(ctx, http.MethodGet, "/v1/tasks/"+url.PathEscape(call.TaskID), nil)',
      'status, raw, err := localObserve(call.TaskID)',
    ),
)
patch(gateway + 'generation_runninghub.go', (s) =>
  s.replace(
    'key, ok := c.credential()',
    'if c!=nil {return localHub(path,body)};key, ok := c.credential()',
  ),
)
patch('creativemedia/generation_fetch.go', (s) =>
  s
    .replace('"context"', '"context";"os"')
    .replace(
      'location string) (io.ReadCloser, error) {',
      'location string) (io.ReadCloser, error) {\n if location=="https://fixture.invalid/local.png"||location=="https://rh-images.xiaoyaoyou.com/local.png"{return os.Open("sample.png")};return nil,ErrGenerationFetch;',
    ),
)
writeFileSync(file('overlay.json'), JSON.stringify({ Replace: replacements }))
writeFileSync(
  file('test.env'),
  [
    'AICODEWITH_API_KEY=offline-sample',
    'DEEPSEEK_API_KEY=offline-sample',
    ...(hub ? ['RUNNINGHUB_API_KEY=offline-sample'] : []),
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
    file('backend/bin/shootdemo-v16'),
    './cmd/shootdemo',
  ],
  { cwd: join(root, 'backend'), stdio: 'inherit', env: { ...process.env, GOMAXPROCS: '2' } },
)
child = spawn(process.execPath, [file(launcher), file('test.env'), 'v16'], {
  cwd: tmp,
  env,
  detached: true,
  stdio: ['ignore', 'ignore', 'inherit'],
})
let ready = false
for (let i = 0; i < 120; i++) {
  if (child.exitCode !== null) break
  const response = await fetch('http://127.0.0.1:18816/healthz', {
    signal: AbortSignal.timeout(1500),
  }).catch(() => null)
  if (response?.ok) {
    ready = true
    break
  }
  await pause(500)
}
assert.ok(ready, '临时 V16 演示服务未就绪')
const test = spawn(
  process.execPath,
  ['--experimental-transform-types', 'scripts/shoot16.e2e.mjs', ...process.argv.slice(2)],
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
