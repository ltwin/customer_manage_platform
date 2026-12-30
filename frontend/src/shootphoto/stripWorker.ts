import type { EvaluatedScene, SceneDocument } from '../creative-scene/api.ts'
import type { Framing } from '../creative-scene/host/framing.ts'
import { sceneTextureKeys } from '../creative-scene/materials/images.ts'
import { modelCache, type LocalModel } from '../creative-scene/models/cache.ts'
import { summaryOf } from '../creative-scene/models/catalog.ts'
import { modelKey } from '../creative-scene/models/key.ts'

export type TileRequest = {
  scene: EvaluatedScene
  models: SceneDocument['models']
  framing: Framing
  files: [string, LocalModel][]
}

// Missing strips must never force a whole export pipeline onto an interaction
// frame. Post one saved snapshot at a time. No access token goes to the worker.
export class TileBatch {
  private worker?: Worker
  private loaded = new Set<string>()
  private unavailable = false
  private signal: AbortSignal
  constructor(signal: AbortSignal) {
    this.signal = signal
  }
  static supports(scene: EvaluatedScene) {
    // Images and environment maps belong to the page's managed pixel budget.
    return (
      typeof Worker !== 'undefined' &&
      typeof OffscreenCanvas !== 'undefined' &&
      !!navigator.gpu &&
      scene.environment.sky.kind !== 'hdri' &&
      !sceneTextureKeys(scene).length
    )
  }
  async take(scene: EvaluatedScene, models: SceneDocument['models'], framing: Framing) {
    const signal = this.signal
    if (this.unavailable || signal.aborted || !TileBatch.supports(scene)) return
    try {
      const files: TileRequest['files'] = []
      for (const { model } of scene.objects) {
        const key = modelKey(model)
        if (!key || this.loaded.has(key)) continue
        const summary = summaryOf(models, model)
        if (!summary?.usable) throw Error('模型文件暂不可用')
        files.push([key, { summary, glb: await modelCache.bytes(key) }])
        if (signal.aborted) return
        this.loaded.add(key)
      }
      const worker = (this.worker ??= new Worker(new URL('./strip.worker.ts', import.meta.url), {
        type: 'module',
        name: '分镜条',
      }))
      return await new Promise<Blob>((resolve, reject) => {
        const cancel = () => {
          finish()
          reject(new DOMException('已离开分镜条', 'AbortError'))
        }
        const timeout = setTimeout(() => {
          finish()
          reject(Error('分镜条后台绘制超时'))
        }, 45000)
        const finish = () => {
          clearTimeout(timeout)
          signal.removeEventListener('abort', cancel)
          worker.onerror = null
          worker.onmessage = null
          worker.onmessageerror = null
        }
        signal.addEventListener('abort', cancel, { once: true })
        worker.onerror = (e) => {
          e.preventDefault()
          finish()
          reject(Error(e.message || '无法创建离屏画布'))
        }
        worker.onmessageerror = () => {
          finish()
          reject(Error('无法读取缩略图'))
        }
        worker.onmessage = ({ data }) => {
          finish()
          if (data.blob instanceof Blob) resolve(data.blob)
          else reject(Error(data.error || '缩略图为空'))
        }
        try {
          worker.postMessage({ scene, models, framing, files } satisfies TileRequest)
        } catch (e) {
          finish()
          reject(e)
        }
      })
    } catch (e) {
      this.unavailable = true
      this.worker?.terminate()
      this.worker = undefined
      if (!signal.aborted) console.warn('分镜条使用页面渲染', e)
    }
  }
  close() {
    if (this.signal.aborted) this.worker?.terminate()
    else this.worker?.postMessage(null)
    this.worker = undefined
  }
}
