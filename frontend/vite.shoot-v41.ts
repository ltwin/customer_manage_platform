import { mergeConfig, type Plugin } from 'vite'
import shared from './vite.shoot-demo.ts'

// The development JSX runtime is imported by ShotScene in a module worker
// too. Give its refresh callback the local global object, without exposing a
// fake window to R3F or to the rest of the worker. No effect in built pages.
const refresh: Plugin = {
  name: 'scene-worker-refresh',
  apply: 'serve',
  transform(code, id) {
    if (id === '/@react-refresh') {
      return code.replace('window.__registerBeforePerformReactRefresh', 'globalThis.__registerBeforePerformReactRefresh')
    }
  },
}

// Avoid invalidating another demo's optimized browser modules when V41
// loads the offscreen worker. Keep its cache outside all Vite watch roots.
export default mergeConfig(shared, {
  plugins: [refresh],
  cacheDir: 'node_modules/.vite-shoot-v41',
  optimizeDeps: { entries: ['v41.html'] },
})
