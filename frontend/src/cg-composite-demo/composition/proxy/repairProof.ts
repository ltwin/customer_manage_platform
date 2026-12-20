import type { SceneObject } from '../../../creative-scene/api.ts'
import { newCanvas } from '../../shotImages.ts'
import type { Entry } from '../document.ts'
import { meshGeometry } from './geometry.ts'
import { footprint, mappedPoints } from './match.ts'
import type { ModelAsset } from './model.ts'
import { comparisonBounds } from './requests.ts'

// The combined silhouette is identical before and after splitting. Show
// the actual affected triangles through both sides, including internal cuts.
function changedFaces(source: ModelAsset, remaining: ModelAsset) {
  const ids = source.topology?.faces
  const kept = new Uint8Array((source.topology?.root ?? source).indices.length / 3)
  for (const i of remaining.topology!.faces) kept[i] = 1
  const changed = new Uint32Array(source.indices.length - remaining.indices.length)
  let at = 0
  for (let i = 0; i < source.indices.length; i += 3) {
    if (kept[ids?.[i / 3] ?? i / 3]) continue
    for (let j = 0; j < 3; j++) changed[at++] = source.indices[i + j]
  }
  return changed
}
export function repairProof(
  o: SceneObject,
  before: Entry,
  after: Entry,
  index: number,
  action: 'trim' | 'split' | 'restore',
) {
  const [full, rest] = action === 'restore' ? [after, before] : [before, after]
  const image = full.image!,
    rig = full.subject!.rig!,
    part = rig.parts[index]
  const selected = changedFaces(part.asset, rest.subject!.rig!.parts[index].asset)
  const box = comparisonBounds([part], image.bounds)
  const front = mappedPoints(part, box)
  const g = meshGeometry(o, image, { ...rig, parts: [part] })
  const { min, max } = g.boundingBox!
  const side = new Float32Array(g.getAttribute('position').array)
  g.dispose()
  const pad = Math.max(max.z - min.z, max.y - min.y, 1e-6) * 0.04
  const width = max.z - min.z + 2 * pad,
    height = max.y - min.y + 2 * pad
  for (let i = 0; i < side.length; i += 3) {
    side[i] = (side[i + 2] - min.z + pad) / width
    side[i + 1] = (max.y - side[i + 1] + pad) / height
  }
  function preview(points: Float32Array, aspect: number, label: string) {
    const w = Math.max(1, Math.round(512 * Math.min(1, aspect)))
    const h = Math.max(1, Math.round(512 * Math.min(1, 1 / aspect)))
    const canvas = newCanvas(w, h),
      ctx = canvas.getContext('2d')!
    const all = footprint(points, part.asset.indices, w, h)
    const mark = footprint(points, selected, w, h)
    const a = image.bounds
    if (points === front)
      ctx.drawImage(
        image.pixels,
        ((a.x - box.x) * w) / box.width,
        ((a.y - box.y) * h) / box.height,
        (a.width * w) / box.width,
        (a.height * h) / box.height,
      )
    const pixels = ctx.getImageData(0, 0, w, h),
      data = pixels.data
    for (let i = 0; i < all.length; i++) {
      const j = i * 4
      if (mark[i]) data.set([255, 133, 48, 255], j)
      else if (all[i] || data[j + 3]) {
        const gray = all[i] ? 85 : 20
        data[j] = data[j + 1] = data[j + 2] = gray + 0.45 * data[j + 1]
        data[j + 3] = 255
      }
    }
    ctx.putImageData(pixels, 0, 0)
    return { src: canvas.toDataURL(), label }
  }
  return {
    count: selected.length / 3,
    images: [
      preview(front, box.width / box.height, '正面 · 变更范围'),
      preview(side, width / height, '侧面 · 穿透范围'),
    ],
  }
}
