import { canvasToPngBlob } from '../vfxCompositeMath.ts'
import { newCanvas } from '../shotImages.ts'
import type { CompositeResult, LayerPass, Split } from './document.ts'
import type { Frame } from './renderer.ts'
import type { Inputs, PassReceipt, UpdateItem } from './passGraph.ts'

export async function receipt(blob: Blob, inputs: Inputs, split: Split): Promise<PassReceipt> {
  const signature = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())
  return {
    split,
    inputs,
    digest: Array.from(new Uint8Array(signature), (n) => n.toString(16).padStart(2, '0')).join(''),
  }
}

// Camera depth and shadow normalization can cause conservative invalidation.
// Check the encoded pixels before staging tiles so unchanged passes cost no
// history steps. A vanished output must clear, not keep the previous light.
export async function refreshLayers(
  items: UpdateItem[],
  render: (split: Split, keys: Set<string>) => Frame | Promise<Frame>,
  check: () => void,
  reissue = false,
) {
  const layers: LayerPass[] = []
  const sync: NonNullable<CompositeResult['sync']> = { checked: items.length, skipped: 0, unchanged: [] }
  const batches = new Map<Split, UpdateItem[]>()
  for (const item of items) {
    const split = item.pass.receipt!.split
    const group = batches.get(split) ?? []
    group.push(item)
    batches.set(split, group)
  }
  let transparent: Blob | undefined
  for (const [split, group] of batches) {
    check()
    const out = await render(split, new Set(group.map((i) => i.pass.key)))
    const byKey = new Map(out.layers.map((l) => [l.key, l]))
    for (const { pass, inputs } of group) {
      check()
      const value = byKey.get(pass.key)
      const blob = value
        ? await canvasToPngBlob(value.canvas)
        : (transparent ??= await canvasToPngBlob(newCanvas(out.width, out.height)))
      const next = await receipt(blob, inputs, split)
      if (!value) next.vacant = true
      if (reissue && !value) throw Error('当前场景没有该通道的贡献，已保留原稿。请检查物件、灯光或分组。')
      if (!reissue && next.digest === pass.receipt?.digest && next.vacant === pass.receipt.vacant) {
        sync.unchanged.push({ id: pass.id, receipt: next })
      } else {
        layers.push({
          layerId: pass.id,
          key: pass.key,
          shadow: pass.shadow,
          name: pass.name,
          receipt: next,
          blob,
        })
      }
    }
    for (const layer of out.layers) layer.canvas.width = layer.canvas.height = 1
  }
  check()
  return { layers, sync }
}
