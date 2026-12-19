import type { Area } from '../../shot.ts'
import type { Silhouette } from '../subject/field.ts'
import { loadModel, type ModelAsset } from './model.ts'
import { fitModel } from './match.ts'

type Job = { file: Blob; name: string; kind: ModelAsset['source']; field: Silhouette; area: Area }
self.onmessage = async (event: MessageEvent<Job>) => {
  try {
    const { file, name, kind, field, area } = event.data
    const asset = await loadModel(file, name, kind)
    const part = fitModel(asset, field, area)
    self.postMessage({ part }, { transfer: [asset.points.buffer, asset.indices.buffer] })
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : '读取模型失败' })
  }
}
