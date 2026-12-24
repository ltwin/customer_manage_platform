import { readFileSync } from 'node:fs'
import { mergeConfig, type UserConfig } from 'vite'
import base from './vite.config.ts'
import { demoPage, demoPorts, demoRedirect } from './src/shootdemo/entry.ts'

const version = demoPage('/' + process.env.EXPO_DEMO) ?? 'v8'
const port = demoPorts[version]
const config: UserConfig = mergeConfig(base, {
  server: { host: '127.0.0.1', port, strictPort: true },
})
// Cookies are shared across ports. Never forward or replace a regular workspace session.
config.plugins?.push({
  name: 'shoot-demo-home',
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      if (req.url === '/v8-tide.png') {
        res.setHeader('Content-Type', 'image/png')
        res.setHeader('Cache-Control', 'private, max-age=3600')
        res.end(readFileSync(new URL('../docs/prototypes/creative-workspace/v7/tide.png', import.meta.url)))
        return
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return next()
      const location = demoRedirect(version, req.url ?? '')
      if (!location) return next()
      res.writeHead(302, { Location: location, 'Cache-Control': 'no-store' })
      res.end()
    })
  },
})
config.server!.proxy = {
  '/api': {
    target: `http://127.0.0.1:${port + 10000}`,
    configure(proxy) {
      const cookie = '__Host-crm_refresh'
      const demo = `__Host-${version}_refresh`
      proxy.on('proxyReq', (out, req) => {
        const value = req.headers.cookie
          ?.split(';')
          .map((x) => x.trim())
          .find((x) => x.startsWith(demo + '='))
        if (value) out.setHeader('Cookie', cookie + value.slice(demo.length))
        else out.removeHeader('Cookie')
      })
      proxy.on('proxyRes', (res) => {
        const cookies = res.headers['set-cookie']
        if (cookies) res.headers['set-cookie'] = cookies.map((x) => x.replace(cookie + '=', demo + '='))
      })
    },
  },
}
export default config
