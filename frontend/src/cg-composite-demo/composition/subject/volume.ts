import {
  BufferGeometry,
  Float32BufferAttribute,
  Vector3,
  type BufferAttribute,
  type InterleavedBufferAttribute,
} from 'three'
import type { SceneObject } from '../../../creative-scene/api.ts'
import type { ElementImage } from '../document.ts'
import { elementGeometry } from '../geometry.ts'
import { readSilhouette, reliefField, type Silhouette } from './field.ts'
import type { Volume } from './types.ts'

// Sample the actual registered card (also used after two-point fitting). Do not
// rebuild a billboard at the bounding box centre: roll, perspective, re-trimming
// and both contact rays would be lost there.
function sampleGrid(a: BufferAttribute | InterleavedBufferAttribute, x: number, y: number) {
  const n = Math.round(Math.sqrt(a.count)) - 1
  const u = x * n,
    v = y * n
  const col = Math.min(n - 1, Math.floor(u)),
    row = Math.min(n - 1, Math.floor(v))
  const point = (i: number) => new Vector3().fromBufferAttribute(a, i)
  const edge = (i: number) => point(i).lerp(point(i + 1), u - col)
  return edge(row * (n + 1) + col).lerp(edge((row + 1) * (n + 1) + col), v - row)
}

// Pair front/back vertices at covered cell corners. Only a boundary edge
// needs a wall; empty islands (handles, spokes, gaps between legs) stay open.
export function buildVolume(mask: Silhouette, shape: Volume, card: BufferGeometry) {
  const { width: w, height: h, solid } = mask
  const { front, back } = reliefField(mask, shape)
  const pos = card.getAttribute('position'),
    normals = card.getAttribute('normal')
  const left = sampleGrid(pos, 0, 0.5),
    top = sampleGrid(pos, 0.5, 0)
  const unit = Math.min(left.distanceTo(sampleGrid(pos, 1, 0.5)), top.distanceTo(sampleGrid(pos, 0.5, 1)))
  const uv: number[] = []
  const positions: number[] = [],
    indices: number[] = []
  const corners = new Int32Array((w + 1) * (h + 1)).fill(-1)
  function at(x: number, y: number) {
    const k = (w + 1) * y + x
    if (corners[k] >= 0) return corners[k]
    let f = 0,
      b = 0,
      n = 0
    for (let j = Math.max(0, y - 1); j <= Math.min(y, h - 1); j++)
      for (let i = Math.max(0, x - 1); i <= Math.min(x, w - 1); i++) {
        const a = j * w + i
        if (!solid[a]) continue
        f += front[a]
        b += back[a]
        n++
      }
    const p = sampleGrid(pos, x / w, y / h)
    const axis = sampleGrid(normals, x / w, y / h).normalize()
    const id = positions.length / 3
    p.clone()
      .addScaledVector(axis, (unit * f) / n)
      .toArray(positions, positions.length)
    p.addScaledVector(axis, (unit * b) / n).toArray(positions, positions.length)
    uv.push(x / w, 1 - y / h, x / w, 1 - y / h)
    corners[k] = id
    return id
  }
  function wall(a: number, b: number) {
    indices.push(b, a, a + 1, b, a + 1, b + 1)
  }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      if (!solid[i]) continue
      const a = at(x, y),
        b = at(x, y + 1),
        c = at(x + 1, y + 1),
        d = at(x + 1, y)
      indices.push(a, b, c, a, c, d, a + 1, c + 1, b + 1, a + 1, d + 1, c + 1)
      if (!x || !solid[i - 1]) wall(a, b)
      if (y + 1 === h || !solid[i + w]) wall(b, c)
      if (x + 1 === w || !solid[i + 1]) wall(c, d)
      if (!y || !solid[i - w]) wall(d, a)
    }
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3))
  geometry.setIndex(indices)
  geometry.setAttribute('uv', new Float32BufferAttribute(uv, 2))
  geometry.computeVertexNormals()
  geometry.computeBoundingBox()
  return geometry
}

type CachedShape = { image: ElementImage; width: number; height: number; geometry: BufferGeometry }
const meshes = new WeakMap<Volume, CachedShape>()
export function volumeGeometry(o: SceneObject, image: ElementImage, shape: Volume) {
  const width = Number(o.primitive?.params?.width),
    height = Number(o.primitive?.params?.height)
  const previous = meshes.get(shape)
  if (previous?.image === image && width === previous.width && height === previous.height)
    return previous.geometry
  const card = elementGeometry(o, image)
  try {
    const geometry = buildVolume(readSilhouette(image.pixels), shape, card)
    meshes.set(shape, { image, width, height, geometry })
    return geometry
  } finally {
    card.dispose()
  }
}

// Independent G/R/S and dimension controls act on the derived mesh. Mask,
// shape, support and registration edits always come from the original subject.
export function linkedVolume(
  o: SceneObject,
  owner: SceneObject,
  image: ElementImage,
  shape: Volume,
  dims: { width: number; height: number; depth: number },
) {
  const p = o.primitive?.params
  const g = volumeGeometry(owner, image, shape).clone()
  return g.scale(
    Number(p?.width ?? dims.width) / dims.width,
    Number(p?.height ?? dims.height) / dims.height,
    Number(p?.depth ?? dims.depth) / dims.depth,
  )
}
