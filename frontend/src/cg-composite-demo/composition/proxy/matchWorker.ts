import type { Area } from '../../shot.ts'
import type { Silhouette } from '../subject/field.ts'
import { loadModel, type ModelAsset } from './model.ts'
import { fitModel } from './match.ts'

import { workPart } from './repair.ts'
type Job = {
  working?: boolean
  file: Blob
  name: string
  kind: ModelAsset['source']
  cue?: Float32Array
  field: Silhouette
  area: Area
}
self.onmessage = async (event: MessageEvent<Job>) => {
  try {
    const { file, name, kind, field, area } = event.data
    const asset = await loadModel(file, name, kind)
    const part = event.data.working ? workPart(asset, area) : fitModel(asset, field, area, event.data.cue)
    self.postMessage({ part }, { transfer: [asset.points.buffer, asset.indices.buffer] })
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : '读取模型失败' })
  }
}
