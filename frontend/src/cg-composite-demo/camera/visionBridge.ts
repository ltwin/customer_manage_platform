import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { IncomingMessage, ServerResponse } from 'node:http'

const run = promisify(execFile)
const prefix = '/__cg-demo/camera/'

export function visionBridge(source: string) {
  let built: Promise<string> | undefined
  let temp = ''
  async function build() {
    temp = await mkdtemp(join(tmpdir(), 'eurika-vision-'))
    const out = join(temp, 'vision')
    try {
      await run('/usr/bin/swiftc', [source, '-o', out], { timeout: 100000 })
    } catch (error) {
      await rm(temp, { recursive: true, force: true })
      throw error
    }
    return out
  }
  async function local(bytes: Buffer) {
    if (process.platform !== 'darwin') return {}
    built ??= build().catch((err) => {
      built = undefined
      throw err
    })
    const bin = await built
    return new Promise((resolve, reject) => {
      const child = execFile(bin, [], { timeout: 16000, maxBuffer: 65536 }, (e, stdout) => {
        if (e) return reject(e)
        try {
          resolve(JSON.parse(stdout))
        } catch {
          reject(Error('Vision'))
        }
      })
      child.stdin?.on('error', reject)
      child.stdin?.end(bytes)
    })
  }
  return {
    dispose() {
      if (temp) void rm(temp, { recursive: true, force: true }).catch(() => {})
    },
    async handle(req: IncomingMessage, res: ServerResponse, path: string) {
      if (!path.startsWith(prefix)) return false
      const respond = (status: number, body: unknown) => {
        res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
        res.end(JSON.stringify(body))
        return true
      }
      const host = req.headers.host
      if (
        !host ||
        !/^(?:localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host) ||
        (req.headers.origin && req.headers.origin !== 'http://' + host && req.headers.origin !== 'https://' + host)
      ) {
        return respond(403, { error: '仅支持本机工作台' })
      }
      if (path === prefix + 'agent') return respond(410, { error: '请通过画布创作助手匹配机位' })
      if (
        path !== prefix + 'local' ||
        req.method !== 'POST' ||
        !req.headers['content-type']?.startsWith('application/json')
      )
        return respond(400, {})
      let size = 0
      const chunks: Buffer[] = []
      for await (const chunk of req) {
        size += chunk.length
        if (size > 2100000) return respond(413, { error: '缩略图过大' })
        chunks.push(chunk)
      }
      const body = JSON.parse(Buffer.concat(chunks).toString())
      const image = body?.image
      if (typeof image !== 'string' || !/^data:image\/jpeg;base64,\/9j\/[a-zA-Z0-9+/=]+$/.test(image))
        return respond(400, { error: '无效的照片预览' })
      try {
        return respond(200, await local(Buffer.from(image.split(',')[1], 'base64')))
      } catch {
        return respond(503, { error: '本机视觉暂不可用' })
      }
    },
  }
}
