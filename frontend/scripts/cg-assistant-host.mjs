// Test executable replaces only the model service. Vite uses the same
// restricted socket transport as the local prototype. No network model is registered.
import { execFile, spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import { once } from 'node:events'
import react from '@vitejs/plugin-react'
import { cgCompositeDemoApi } from '../src/cg-composite-demo/viteDemoApiPlugin.ts'
import { openDemo } from './cg-demo-browser.mjs'

export async function fixture(t, reply, { routing = false } = {}) {
  const tmp = await mkdtemp(join(tmpdir(), 'cgqa-'))
  const cwd = resolve(import.meta.dirname, '../../backend')
  const socket = join(tmp, 'qa.sock')
  const program = join(tmp, 'browser-test')
  t.after(async () => rm(tmp, { recursive: true, force: true }))
  await promisify(execFile)(
    'go',
    ['test', '-p=4', '-tags', 'cgprototype', '-c', '-o', program, './cmd/cg-assistant'],
    { cwd },
  )
  const proc = spawn(program, ['-test.run=TestEditorForBrowser'], {
    cwd,
    stdio: ['pipe', 'pipe', 'inherit'],
    env: {
      ...process.env,
      CG_TEST_SOCKET: socket,
      CG_TEST_ROUTING: routing ? '1' : '0',
      GIN_MODE: 'release',
      KRILL_AI_API_KEY: '',
      AICODEWITH_API_KEY: '',
      DEEPSEEK_API_KEY: '',
      FOUR_ROUTER_API_KEY: '',
      CREATIVE_LLM_CATALOG: '',
      RUNNINGHUB_API_KEY: '',
      TRIPO_API_KEY: '',
    },
  })
  const calls = []
  let fault
  t.after(async () => {
    if (proc.exitCode === null && !proc.signalCode) {
      const done = once(proc, 'exit')
      proc.stdin.end()
      proc.kill('SIGINT')
      await done
    }
    if (fault) throw fault
  })
  await new Promise((ok, fail) => {
    const timer = setTimeout(() => fail(Error('test server timed out')), 60000)
    proc.once('exit', (code) => {
      clearTimeout(timer)
      fail(Error('test server exited ' + code))
    })
    createInterface({ input: proc.stdout }).on('line', async (line) => {
      if (line === 'CG_ASSISTANT_READY') {
        clearTimeout(timer)
        ok()
        return
      }
      if (!line.startsWith('CG_TEST_REQUEST ')) {
        console.log(line)
        return
      }
      const request = JSON.parse(line.slice('CG_TEST_REQUEST '.length))
      calls.push(request)
      try {
        const output = await reply(request, calls.length)
        proc.stdin.write(JSON.stringify(output) + '\n')
      } catch (e) {
        fault = e
        proc.stdin.write('{"text":"test fixture failed"}\n')
      }
    })
  })
  const plugin = cgCompositeDemoApi({ connect: async () => socket, dispose() {} })
  const page = await openDemo(t, {
    configFile: false,
    plugins: [react(), plugin],
    optimizeDeps: { exclude: ['@jsquash/jpeg', '@jsquash/webp'] },
  })
  await page.route('**/__cg-demo/tripo/**', (r) => r.abort())
  await page.route('**/__cg-demo/tripo/status', (r) => r.fulfill({ json: { ready: true } }))
  await page.route('**/__cg-demo/nb3/**', (r) => r.abort())
  await page.route('**/__cg-demo/nb3/status', (r) =>
    r.fulfill({
      json: {
        ready: true,
        models: [{ id: 'nano-banana-3', label: 'NB3', supportsNativeMask: true }],
      },
    }),
  )
  await page.route('**/__cg-demo/camera/plan', (r) => r.abort())
  await page.route('**/__cg-demo/subject/plan', (r) => r.abort())
  return { page, calls }
}
