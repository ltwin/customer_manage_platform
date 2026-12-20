import { Box3, InstancedMesh, Matrix4, Mesh, Vector3 } from 'three'
import { parseImport, type Decoders } from '../../../creative-scene/import/parse.ts'
import { MAX_GLB_BYTES } from '../../../creative-scene/sandbox/protocol.ts'
import type { Stroke } from '../document.ts'
import type { Area } from '../../shot.ts'

// The file and vertex buffers are immutable. Copies, alternate versions, undo
// and pass receipts must never serialize or duplicate them with scene ops.
export type ModelAsset = {
  label: string
  file?: Blob
  points: Float32Array
  indices: Uint32Array
  source: 'file' | 'tripo' | 'sample' | 'basic'
  // Original vertex/face identities survive compaction. Do not weld a
  // hard edge or give an already detached triangle to two parts.
  topology?: { root: ModelAsset; vertices: Uint32Array; faces: Uint32Array }
  provenance?: { taskId: string; credits?: number }
}
export type Handle = {
  x: number
  y: number
  dx: number
  dy: number
  dz: number
  radius: number
  fixed?: boolean
}
export type Pose = {
  x: number
  y: number
  z: number
  scale: number
  width: number
  height: number
  depth: number
  yaw: number
  pitch: number
  roll: number
}
export type Part = {
  id?: string
  // Local affine edit in the owner's physical frame. Binding data is kept
  // separately so mask edits don't change the gesture's pivot.
  placement?: import('./placement.ts').Placement
  name?: string
  cue?: boolean
  asset: ModelAsset
  enabled: boolean
  // Transform at fitting time. Bind in original-pixel coordinates so a
  // matte re-trim cannot drag a prop to a new place on the photograph.
  bounds: Area
  basis: number[]
  pose: Pose
  pins: Handle[]
  locked?: boolean
  cast?: boolean
  shade?: boolean
  block?: boolean
  original?: ModelAsset
  // Bind to the undivided support even when this piece no longer touches it.
  seatFrom?: Part
}
export const modes = {
  auto: '自适应',
  photo: '贴图优先',
  model: '模型结构',
  manual: '自定结构',
  mesh: '仅模型法线',
} as const
export type FusionMode = keyof typeof modes
export type Influence = Stroke & { prefer: 'photo' | 'model' | 'reset' }
export type Rig = {
  // These are independent of camera depth and the actual shadow caster.
  fusion?: FusionMode
  detail?: number
  scale?: number
  spatial?: boolean
  influence?: Influence[]
  protectPaint?: boolean
  parts: Part[]
  eye?: [number, number, number]
  grounded: boolean
  depth: boolean
  normals: number
  occlusion: number
  fringe: number
  transmission: number
}
export const identityPose: Pose = {
  x: 0,
  y: 0,
  z: 0,
  scale: 1,
  width: 1,
  height: 1,
  depth: 1,
  yaw: 0,
  pitch: 0,
  roll: 0,
}

export async function loadModel(
  file: Blob,
  label: string,
  source: ModelAsset['source'],
  decoders?: Decoders,
): Promise<ModelAsset> {
  if (!file.size || file.size > MAX_GLB_BYTES) throw Error('请选择内嵌资源的 GLB 文件，最大 200 MB')
  const { scene } = await parseImport(
    await file.arrayBuffer(),
    decoders ?? (await import('../../../creative-scene/import/decoders.ts')).bundledDecoders,
  )
  scene.updateMatrixWorld(true)
  const items: Mesh[] = []
  let vertices = 0,
    faces = 0
  try {
    scene.traverseVisible((node) => {
      if (!(node instanceof Mesh)) return
      const g = node.geometry
      const count = g.getAttribute('position')?.count
      const size = g.index?.count ?? count
      if (!count || !size || size % 3 !== 0) throw Error('模型三角面不完整')
      const n = node instanceof InstancedMesh ? node.count : 1
      vertices += count * n
      faces += size * n
      items.push(node)
    })
    if (!vertices || !faces) throw Error('模型没有可见的三角面')
    if (!Number.isSafeInteger(vertices) || !Number.isSafeInteger(faces) || vertices > 0xffffffff)
      throw Error('模型无法用 32 位顶点索引表示')
    const points = new Float32Array(vertices * 3),
      indices = new Uint32Array(faces)
    const p = new Vector3(),
      matrix = new Matrix4(),
      box = new Box3()
    let start = 0,
      k = 0
    for (const node of items) {
      const g = node.geometry,
        attr = g.getAttribute('position')
      const count = node instanceof InstancedMesh ? node.count : 1
      for (let j = 0; j < count; j++) {
        if (node instanceof InstancedMesh) {
          node.getMatrixAt(j, matrix)
          matrix.premultiply(node.matrixWorld)
        } else matrix.copy(node.matrixWorld)
        const reverse = matrix.determinant() < 0
        for (let i = 0; i < attr.count; i++) {
          node.getVertexPosition(i, p).applyMatrix4(matrix)
          if (!Number.isFinite(p.x + p.y + p.z)) throw Error('模型包含无效顶点')
          p.toArray(points, (start + i) * 3)
          box.expandByPoint(p)
        }
        for (let i = 0; i < (g.index?.count ?? attr.count); i++) {
          const at = reverse && i % 3 ? i + (i % 3 === 1 ? 1 : -1) : i
          const index = g.index ? g.index.getX(at) : at
          if (!Number.isInteger(index) || index < 0 || index >= attr.count) throw Error('模型索引越界')
          indices[k++] = start + index
        }
        start += attr.count
      }
    }
    if (box.getSize(p).length() < 1e-9) throw Error('模型没有有效尺寸')
    return { file, label, source, points, indices }
  } finally {
    for (const mesh of items) {
      mesh.geometry.dispose()
      for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) m.dispose()
    }
  }
}
