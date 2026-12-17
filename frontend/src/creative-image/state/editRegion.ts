import type { ImageLayer, ImageState, ImageInputPayload } from '../api.ts'
import type { Face } from './editCatalog.ts'
import { requireLayer } from './editPlan.ts'
import { coverageAt, maskTiles, type Selection } from './selection.ts'

export type ShareBinding = Readonly<{
  account: string
  document: string
  canvasID: string
  nodeID: string
  revision: string
  canvasRevision?: string
  documentTitle?: string
  layerName?: string
  sessionID: string
  layerID: string
  face: Face
}>

function placement(layer: ImageLayer) {
  return JSON.stringify([layer.offset_x, layer.offset_y, layer.parent_id, layer.transform_source ?? null])
}

export type RegionPreview = 'red' | 'gray'

// 共享时才复制。待发草稿持有自己的覆盖度，删除草稿不接触人工选区。
export class SharedSelection {
  readonly binding: ShareBinding
  private purpose: ImageInputPayload['usage']
  private readonly position: string
  private frozen: Selection | null
  private run?: string
  private lifetime = new AbortController()

  constructor(binding: ShareBinding, state: ImageState, selection: Selection, usage: ImageInputPayload['usage'] = 'limited') {
    if (usage !== 'limited' && usage !== 'reference') throw new Error('选区用途无效')
    const layer = requireLayer(state.layers, binding.layerID)
    if (binding.face === 'mask' && !layer.mask) throw new Error('图层蒙版不存在')
    if (selection.width !== state.canvas.width || selection.height !== state.canvas.height)
      throw new Error('画幅已变化，请重新选择')
    this.binding = Object.freeze({ ...binding })
    this.position = placement(layer)
    this.purpose = usage
    this.frozen = structuredClone(selection)
  }

  private current() {
    if (!this.frozen) throw new Error('共享选区已移除')
    return this.frozen
  }

  remove() {
    this.lifetime.abort()
    this.frozen = null
  }

  get usage() { return this.purpose }

  changeUsage(usage: ImageInputPayload['usage']) {
    this.current()
    if (this.run || (usage !== 'limited' && usage !== 'reference')) throw new Error('不能更改共享选区用途')
    if (this.purpose !== usage) {
      const previous = this.lifetime
      this.lifetime = new AbortController()
      this.purpose = usage
      previous.abort()
    }
  }

  get signal() { return this.lifetime.signal }

  forRun(scope: { account: string; document: string; run: string }) {
    if (scope.account !== this.binding.account || scope.document !== this.binding.document ||
        !scope.run || (this.run && this.run !== scope.run)) throw new Error('共享选区与当前运行不匹配')
    const selection = this.current()
    this.run = scope.run
    return structuredClone(selection)
  }

  checkTarget(state: ImageState, id: string, face: Face) {
    const s = this.current()
    const layer = requireLayer(state.layers, this.binding.layerID)
    if (s.width !== state.canvas.width || s.height !== state.canvas.height ||
        this.position !== placement(layer) || (this.binding.face === 'mask' && !layer.mask))
      throw new Error('画幅或图层位置已变化，请重新指定选区')
    if (this.usage === 'limited' && (id !== layer.id || face !== this.binding.face))
      throw new Error('操作超出共享范围')
  }

  preview(mode: RegionPreview, edge = 160) {
    if (!Number.isInteger(edge) || edge < 1 || edge > 1024) throw new Error('选区预览尺寸无效')
    const s = this.current()
    const scale = Math.min(1, edge / Math.max(s.width, s.height))
    const width = Math.max(1, Math.round(s.width * scale))
    const height = Math.max(1, Math.round(s.height * scale))
    const pixels = new Uint8ClampedArray(width * height * 4)
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const v = coverageAt(s, Math.floor((x + 0.5) * s.width / width), Math.floor((y + 0.5) * s.height / height))
      const i = 4 * (y * width + x)
      pixels[i] = mode === 'red' ? 255 : v
      pixels[i + 1] = pixels[i + 2] = mode === 'red' ? 0 : v
      pixels[i + 3] = mode === 'red' ? Math.round((255 - v) / 2) : 255
    }
    return { width, height, pixels }
  }

  // 上传的是完整 R8 数据。缩略图只用于人工检查，不能反推授权范围。
  raster() {
    const s = this.current()
    return { width: s.width, height: s.height, tiles: maskTiles(s, false) }
  }
}
