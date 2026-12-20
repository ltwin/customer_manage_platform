import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { request, type IncomingMessage, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { modelEnvironment } from './modelEnvironment.ts'

const prefix = '/__cg-demo/assistant'
const exec = promisify(execFile)
const backend = resolve(process.cwd(), '../backend')

/** Lazy: manual editing never boots a database or starts an Agent. The Go
 * process can only listen on our private Unix socket. No production API,
 * database DSN or browser cookies are forwarded. */
export function editorService(repoRoot: string) {
  let instance: Promise<string> | undefined
  let child: ChildProcess | undefined
  const abort = new AbortController()
  async function start() {
    const dir = await mkdtemp(join(tmpdir(), 'cg-'))
    const socket = join(dir, 'a.sock')
    const clean = () => rm(dir, { force: true, recursive: true }).catch(() => undefined)
    const signal = abort.signal
    const env: NodeJS.ProcessEnv = {}
    for (const name of [
      'PATH',
      'HOME',
      'USER',
      'TMPDIR',
      'GOPATH',
      'GOCACHE',
      'DOCKER_HOST',
      'DOCKER_CONFIG',
      'DOCKER_CONTEXT',
      'TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE',
      'TESTCONTAINERS_HOST_OVERRIDE',
    ]) {
      if (process.env[name]) env[name] = process.env[name]
    }
    const binary = join(dir, 'agent')
    try {
      await exec('go', ['build', '-p=4', '-tags', 'cgprototype', '-o', binary, './cmd/cg-assistant'], {
        cwd: backend,
        env,
        signal,
        timeout: 180000,
      })
    } catch {
      await clean()
      throw Error('本机助手编译失败，请检查 Go 环境。手动编辑不受影响。')
    }
    let models: NodeJS.ProcessEnv
    try {
      models = await modelEnvironment(repoRoot, async (options) => {
        const { stdout } = await exec(binary, ['--credential-names'], {
          cwd: backend,
          env: { ...env, ...options },
          signal,
          timeout: 15000,
        })
        return JSON.parse(stdout)
      })
      signal.throwIfAborted()
    } catch (error) {
      await clean()
      throw error
    }
    const worker = spawn(binary, [socket], {
      cwd: backend,
      env: { ...models, ...env, GIN_MODE: 'release' },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    child = worker
    worker.once('close', () => {
      if (child === worker) {
        child = undefined
        instance = undefined
      }
      void clean()
    })
    worker.stdin.on('error', () => {
      /* child already exited */
    })
    worker.stderr.resume()
    return new Promise<string>((ok, fail) => {
      const timeout = setTimeout(() => {
        worker.stdin.end()
        failed()
      }, 95000)
      function failed() {
        clearTimeout(timeout)
        fail(Error('无法启动临时工作区。请检查 Docker 是否运行，再重试。'))
      }
      worker.once('close', failed)
      worker.once('error', failed)
      let line = ''
      worker.stdout.on('data', (data) => {
        line = (line + String(data)).slice(-800)
        if (line.includes('CG_ASSISTANT_READY')) {
          clearTimeout(timeout)
          worker.off('close', failed)
          ok(socket)
        }
      })
    })
  }
  return {
    async connect() {
      if (!instance)
        instance = start().catch((error) => {
          instance = undefined
          throw error
        })
      return instance
    },
    dispose() {
      abort.abort()
      child?.stdin?.end()
    },
  }
}

// Restrict access to the page that owns the current in-memory shot. Forward
// only the creative Agent routes and the editor control channel.
export function assistantProxy(connect: () => Promise<string>, documentID: () => string) {
  const sessions = new Map<string, string>()
  return async function handle(req: IncomingMessage, res: ServerResponse, pathname: string) {
    if (!pathname.startsWith(prefix + '/')) return false
    const fail = (status: number, message: string) => {
      if (!res.headersSent)
        res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify({ error: { code: 'cg_assistant', message } }))
      return true
    }
    const host = req.headers.host
    const session = req.headers['x-cg-session']
    const origin = req.headers.origin
    const doc = req.headers['x-cg-document']
    if (
      !host ||
      !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host) ||
      !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '') ||
      !['POST', 'GET'].includes(req.method ?? '') ||
      ((req.method === 'POST' || origin) && origin !== 'http://' + host && origin !== 'https://' + host) ||
      (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') ||
      typeof session !== 'string' ||
      !/^[0-9a-f-]{36}$/.test(session)
    )
      return fail(403, '仅限本机工作台')
    const sub = pathname.slice(prefix.length)
    const init = sub === '/session' && req.method === 'POST'
    const closing = sub === '/close' && req.method === 'POST'
    if (typeof doc !== 'string' || (!closing && doc !== documentID()))
      return fail(409, '当前工程已经切换，请重新打开工作台')
    if (
      !init &&
      !closing &&
      !/^\/((take|reply|pending|forget)$|creative\/(agent\/|conversations\/|agent-runs\/|canvases\/|agent-tool-tasks\/|egress-consent(\/|$)))/.test(
        sub,
      )
    )
      return fail(404, '助手接口不存在')
    if (req.method === 'POST' && !req.headers['content-type']?.startsWith('application/json'))
      return fail(400, '请求格式无效')
    const id = doc + '@' + session
    if (init && !sessions.has(id)) sessions.set(id, randomUUID())
    const key = sessions.get(id)
    if (!key) return fail(410, '当前对话已结束，请重新打开助手')
    if (closing) sessions.delete(id)
    try {
      const socketPath = await connect()
      if (!closing && (doc !== documentID() || sessions.get(id) !== key)) return fail(409, '当前工程已经切换')
      if (res.destroyed && !closing) return true
      const upstream = request(
        {
          socketPath,
          method: req.method,
          path: sub + new URL(req.url!, 'http://localhost').search,
          headers: {
            'X-CG-Session': key,
            'Content-Type': 'application/json',
            Accept: req.headers.accept ?? 'application/json',
            ...(req.headers['idempotency-key'] ? { 'Idempotency-Key': req.headers['idempotency-key'] } : {}),
          },
        },
        (stream) => {
          res.writeHead(stream.statusCode ?? 500, {
            'Content-Type': stream.headers['content-type'] ?? 'application/json',
            'Cache-Control': 'no-store',
          })
          res.flushHeaders()
          stream.on('error', () => res.destroy())
          stream.pipe(res)
        },
      )
      if (!closing) res.once('close', () => upstream.destroy())
      upstream.on('error', () => {
        if (!res.destroyed) fail(503, '本机助手连接中断。请检查任务状态再继续。')
      })
      if (closing) upstream.end('{}')
      else req.pipe(upstream)
    } catch (error) {
      return fail(503, error instanceof Error ? error.message : '本机助手不可用')
    }
    return true
  }
}
