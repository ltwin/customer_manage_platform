// Each Vite instance owns a single demo document. Never replace a running user's plate.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { createServer } from 'vite'

export async function openDemo(t, config = {}) {
  const cacheDir = await mkdtemp(join(tmpdir(), 'cg-composite-'))
  const server = await createServer({
    ...config,
    cacheDir,
    server: { host: '127.0.0.1', port: 0, strictPort: true },
  })
  t.after(async () => {
    await server.close()
    await rm(cacheDir, { recursive: true, force: true })
  })
  await server.listen()
  const browser = await chromium.launch({
    channel: 'chromium',
    args: [
      '--enable-unsafe-webgpu',
      '--enable-gpu',
      ...(process.platform === 'darwin' ? ['--use-angle=metal'] : []),
    ],
  })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  await page.goto(new URL('/prototype/cg-composite', server.resolvedUrls.local[0]).href)
  return page
}
