// A visible saved take, with the exact same shot and capture loop as on the page.
// One batch uses one isolated device. No live view, page session or tokens.
import { openShooter, type Shooter } from '../creative-scene/host/render.ts'
import { loadModels } from '../creative-scene/host/loadModels.ts'
import { modelCache } from '../creative-scene/models/cache.ts'
import type { TileRequest } from './stripWorker.ts'

let shooter: Shooter | undefined
self.onmessage = async ({ data }: MessageEvent<TileRequest | null>) => {
  if (!data) {
    shooter?.close()
    self.close()
    return
  }
  try {
    const { scene, framing, models, files } = data
    for (const [key, model] of files) modelCache.register(key, model)
    await loadModels(scene, models)
    if (shooter) await shooter.setScene(scene)
    else shooter = await openShooter(scene, models, 'lit', new OffscreenCanvas(1, 1))
    const blob = await shooter.shoot(framing, {
      kind: 'lit',
      type: 'image/png',
      depthOfField: framing.depthOfField,
      use: 'view',
    })
    await shooter.confirm()
    self.postMessage({ blob })
  } catch (error) {
    self.postMessage({
      error: error instanceof Error ? error.message + ' ' + error.stack?.slice(0, 350) : String(error),
    })
  }
}
