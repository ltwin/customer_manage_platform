import * as T from 'three'
import type { Area } from '../../shot.ts'
import type { ElementImage, Entry } from '../document.ts'
import { checkPart, setRig } from './edit.ts'
import { mappedPoints } from './match.ts'
import { identityPose, type Part, type ModelAsset } from './model.ts'

export const solids = { box: '方块', sphere: '球体', cylinder: '圆柱', cone: '圆锥' } as const
export type Solid = keyof typeof solids
export function solidPart(kind: Solid, area: Area, whole: boolean): Part {
  const geometry =
    kind === 'sphere'
      ? new T.SphereGeometry(0.5, 48, 32)
      : kind === 'cylinder'
        ? new T.CylinderGeometry(0.5, 0.5, 1, 48, 16)
        : kind === 'cone'
          ? new T.ConeGeometry(0.5, 1, 48, 16)
          : new T.BoxGeometry(1, 1, 1, 16, 16, 16)
  const asset: ModelAsset = {
    source: 'basic',
    label: solids[kind],
    points: new Float32Array(geometry.getAttribute('position').array),
    indices: new Uint32Array(geometry.index!.array),
  }
  geometry.dispose()
  const d = 0.42 * Math.min(area.width, area.height)
  const basis = new T.Matrix4()
    .makeScale(whole ? 1 : d / area.width, whole ? -1 : -d / area.height, whole ? 0.6 : 0.42)
    .setPosition(0.5, 0.5, 0)
  return { asset, enabled: true, bounds: area, pose: { ...identityPose }, basis: basis.toArray(), pins: [] }
}

// Work coordinates before binding-eye correction and ground seating. The
// short edge of the crop is one unit; Y up, +Z towards the camera.
export function workPart(asset: ModelAsset, area: Area): Part {
  const u = Math.min(area.width, area.height)
  const basis = new T.Matrix4().makeScale(u / area.width, -u / area.height, 1).setPosition(0.5, 0.5, 0)
  return { asset, enabled: true, bounds: area, pose: { ...identityPose }, basis: basis.toArray(), pins: [] }
}
export function workGeometry(part: Part, area: Area) {
  const values = mappedPoints(part, area).slice()
  const unit = Math.min(area.width, area.height)
  for (let i = 0; i < values.length; i += 3) {
    values[i] = ((values[i] - 0.5) * area.width) / unit
    values[i + 1] = ((0.5 - values[i + 1]) * area.height) / unit
  }
  const geometry = new T.BufferGeometry()
  geometry.setAttribute('position', new T.BufferAttribute(values, 3))
  geometry.setIndex(new T.BufferAttribute(part.asset.indices, 1))
  geometry.computeVertexNormals()
  return geometry
}
export async function exportPart(part: Part, image: ElementImage) {
  const { writeGLB } = await import('../../../creative-scene/import/write.ts')
  const group = new T.Group()
  const geometry = workGeometry(part, image.bounds)
  const material = new T.MeshStandardMaterial()
  const mesh = new T.Mesh(geometry, material)
  mesh.name = 'Proxy'
  group.add(mesh)
  try {
    const { glb } = await writeGLB(group)
    return new Blob([glb], { type: 'model/gltf-binary' })
  } finally {
    geometry.dispose()
    material.dispose()
  }
}
export function replacePart(entry: Entry, index: number, part: Part): Entry {
  const r = entry.subject?.rig
  if (!r || !r.parts[index]?.enabled) throw Error('请选择要回装的已启用部件')
  checkPart(r.parts[index])
  const parts = r.parts.map((p, i) =>
    i === index ? { ...part, cast: p.cast, shade: p.shade, block: p.block } : p,
  )
  parts.push({ ...r.parts[index], enabled: false })
  return setRig(entry, { parts })
}

// Cut through the selected part along the binding view, including back
// faces. Compact the surviving vertices so removed geometry cannot keep a
// false contact point or enlarge the shadow camera's bounds.
export function trimPart(
  part: Part,
  area: Area,
  region: (x: number, y: number) => boolean,
  split = false,
): Part[] {
  checkPart(part)
  const src = part.asset
  const pos = mappedPoints(part, area)
  const selected = new Uint8Array(src.indices.length / 3)
  let count = 0
  for (let i = 0; i < src.indices.length; i += 3) {
    const a = 3 * src.indices[i],
      b = 3 * src.indices[i + 1],
      c = 3 * src.indices[i + 2]
    if (region((pos[a] + pos[b] + pos[c]) / 3, (pos[a + 1] + pos[b + 1] + pos[c + 1]) / 3)) {
      count++
      selected[i / 3] = 1
    }
  }
  if (!count) throw Error('没有刷到当前部件的三角面，请检查部件或增大笔刷')
  if (count === selected.length) throw Error('选中了整个部件。请缩小范围，或直接关闭部件。')
  function build(detach: boolean): Part {
    const indices = new Uint32Array((detach ? count : selected.length - count) * 3)
    const lookup = new Int32Array(src.points.length / 3).fill(-1)
    let used = 0,
      at = 0
    for (let i = 0; i < selected.length; i++) {
      if (!!selected[i] !== detach) continue
      for (let k = 0; k < 3; k++) {
        const v = src.indices[i * 3 + k]
        if (lookup[v] < 0) lookup[v] = used++
        indices[at++] = lookup[v]
      }
    }
    const points = new Float32Array(used * 3)
    for (let i = 0; i < lookup.length; i++) {
      const j = lookup[i] * 3
      if (j < 0) continue
      for (let k = 0; k < 3; k++) points[j + k] = src.points[i * 3 + k]
    }
    const label = detach ? src.label + ' · 分件' : src.label
    return {
      ...part,
      asset: { ...src, points, indices, label },
      original: split ? undefined : (part.original ?? src),
    }
  }
  return split ? [build(false), build(true)] : [build(false)]
}

// Use one raster footprint per gesture; testing each mesh triangle against
// every pointer sample scales poorly on high-resolution imported models.
export function cutRegion(
  e: Entry,
  index: number,
  action: 'trim' | 'split' | 'restore',
  points: { x: number; y: number }[] = [],
  radius = 0,
) {
  const image = e.image,
    r = e.subject?.rig
  if (!image || !r?.parts[index]?.enabled) throw Error('请指定一个已启用的部件')
  const part = r.parts[index]
  checkPart(part)
  const parts = r.parts.slice()
  if (action === 'restore') {
    if (!part.original) throw Error('没有可恢复的隐藏面')
    parts[index] = { ...part, asset: part.original, original: undefined }
  } else {
    if (!points.length || !radius) throw Error('请刷出需要修正的区域')
    const width = image.pixels.width,
      height = image.pixels.height
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')!
    ctx.lineJoin = ctx.lineCap = 'round'
    ctx.lineWidth = radius * 2 * width
    ctx.beginPath()
    ctx.moveTo(points[0].x * width, points[0].y * height)
    for (const pt of points) ctx.lineTo(pt.x * width + 0.001, pt.y * height)
    ctx.stroke()
    const mask = ctx.getImageData(0, 0, width, height).data
    const [base, piece] = trimPart(
      part,
      image.bounds,
      (x, y) =>
        x >= 0 &&
        y >= 0 &&
        x < 1 &&
        y < 1 &&
        mask[4 * (Math.floor(x * width) + Math.floor(y * height) * width) + 3] > 127,
      action === 'split',
    )
    parts[index] = base
    if (piece) parts.push(piece)
  }
  return setRig(e, { parts })
}
