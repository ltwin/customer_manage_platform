import * as THREE from 'three'
import type { EvaluatedScene, SceneObject } from '../creative-scene/api.ts'
import { primitiveGeometry } from '../creative-scene/builtins/geometry.ts'
import { cameraFraming, type Framing } from '../creative-scene/host/framing.ts'
import { openShooter } from '../creative-scene/host/render.ts'
import type { SceneModel } from '../creative-scene/models/cache.ts'
import { docToView } from '../creative-scene/space.ts'
import {
  DEMO_SCENE_ID,
  DEMO_SCENE_OBJ,
  type Scene3DChannelAPayload,
  type Scene3DChannelBPayload,
} from './vfxTypes.ts'

const docToViewMat = new THREE.Matrix4().makeRotationFromQuaternion(docToView)

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('无法编码 3D 渲染图像'))
    reader.readAsDataURL(blob)
  })
}

function isObjectEffectivelyVisible(objects: ReadonlyMap<string, SceneObject>, id: string): boolean {
  let cur = objects.get(id)
  let guard = 0
  while (cur && guard++ <= objects.size) {
    if (!cur.visible) return false
    cur = cur.parent_id ? objects.get(cur.parent_id) : undefined
  }
  return true
}

function belongsToAncestor(objects: ReadonlyMap<string, SceneObject>, id: string, ancestorId: string): boolean {
  let cur = objects.get(id)
  let guard = 0
  while (cur && guard++ <= objects.size) {
    if (cur.id === ancestorId) return true
    cur = cur.parent_id ? objects.get(cur.parent_id) : undefined
  }
  return false
}

function filterSceneForPass(
  scene: EvaluatedScene,
  mode: 'channel-a' | 'channel-b-foreground' | 'channel-b-all',
): EvaluatedScene {
  const map = new Map(scene.objects.map((o) => [o.id, o]))
  const objects = scene.objects.map((o) => {
    if (o.kind === 'camera' || o.kind === 'light') return o
    // 人物站位标尺永远不参与导出
    if (o.id === DEMO_SCENE_OBJ.standin) return { ...o, visible: false }
    if (mode === 'channel-a') {
      // 通道 A：拍空间结构参考（排除前景虚焦反光锥）
      if (belongsToAncestor(map, o.id, DEMO_SCENE_OBJ.groupCone)) return { ...o, visible: false }
    } else if (mode === 'channel-b-foreground') {
      // 通道 B（仅前景/独立道具）：排除已送给 NB3 写实化的右侧粗模组，避免与 NB3 层重叠
      if (belongsToAncestor(map, o.id, DEMO_SCENE_OBJ.groupRight)) return { ...o, visible: false }
    }
    return o
  })
  return { ...scene, objects }
}

function objectViewMatrix(objects: ReadonlyMap<string, SceneObject>, o: SceneObject): THREE.Matrix4 {
  const chain: SceneObject[] = []
  for (
    let at: SceneObject | undefined = o;
    at && chain.length <= objects.size;
    at = at.parent_id ? objects.get(at.parent_id) : undefined
  ) {
    chain.unshift(at)
  }
  const m = docToViewMat.clone()
  for (const x of chain) {
    const t = x.transform
    m.multiply(
      new THREE.Matrix4().compose(
        new THREE.Vector3().fromArray(t.position),
        new THREE.Quaternion().fromArray(t.rotation),
        new THREE.Vector3().fromArray(t.scale),
      ),
    )
  }
  return m
}

/**
 * 基于真实 SceneObject 几何体 + 实时机位矩阵，快速输出：
 * - 真实相机空间深度图（Z-Depth，按可见物件景深范围归一化）
 * - 真实相机空间法线图（Normal）
 * - 真实 2D 轮廓投影蒙版（供 NB3 通道 A 自动贴合核心区）
 * - 真实 3D 轮廓校验线图（供 2D 核对 NB3 生成物透视贴合度）
 * - 可选 3D 地面接触投影图（供通道 B 影体分离独立正片叠底图层）
 */
function renderGeometrySidecars(
  scene: EvaluatedScene,
  framing: Framing,
  opts: { withShadow?: boolean } = {},
): {
  depthDataUrl: string
  normalDataUrl: string
  contourDataUrl: string
  silhouetteCanvas: HTMLCanvasElement
  shadowCanvas: HTMLCanvasElement | null
  meshCount: number
} {
  const { width, height } = framing
  const webglCanvas = document.createElement('canvas')
  webglCanvas.width = width
  webglCanvas.height = height
  const renderer = new THREE.WebGLRenderer({
    canvas: webglCanvas,
    alpha: true,
    antialias: true,
    preserveDrawingBuffer: true,
  })
  renderer.setPixelRatio(1)
  renderer.setSize(width, height, false)

  const threeScene = new THREE.Scene()
  const cam = new THREE.PerspectiveCamera(framing.fov, width / height, framing.near, framing.far)
  cam.up.set(0, 0, 1)
  cam.position.fromArray(framing.position)
  cam.quaternion.fromArray(framing.quaternion)
  cam.updateProjectionMatrix()
  cam.updateMatrixWorld()

  const map = new Map(scene.objects.map((o) => [o.id, o]))
  const camPos = new THREE.Vector3().fromArray(framing.position)
  const camFwd = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion).normalize()
  let minDepth = Infinity
  let maxDepth = 0
  const floorFootprints: { center: THREE.Vector3; radius: number }[] = []
  const disposables: THREE.BufferGeometry[] = []
  let meshCount = 0

  for (const o of scene.objects) {
    if (o.kind !== 'primitive' || !o.primitive) continue
    if (!isObjectEffectivelyVisible(map, o.id)) continue
    const geom = primitiveGeometry(o.primitive.builtin, o.primitive.params)
    if (!geom) continue
    disposables.push(geom)
    const mesh = new THREE.Mesh(geom, new THREE.MeshBasicMaterial({ color: 0xffffff }))
    const mat = objectViewMatrix(map, o)
    mesh.matrixAutoUpdate = false
    mesh.matrix.copy(mat)
    mesh.matrixWorld.copy(mat)
    threeScene.add(mesh)
    meshCount++

    geom.computeBoundingBox()
    if (geom.boundingBox) {
      const box = geom.boundingBox.clone().applyMatrix4(mat)
      const center = box.getCenter(new THREE.Vector3())
      const size = box.getSize(new THREE.Vector3())
      const corners = [
        new THREE.Vector3(box.min.x, box.min.y, box.min.z),
        new THREE.Vector3(box.max.x, box.max.y, box.max.z),
      ]
      for (const c of corners) {
        const dz = c.clone().sub(camPos).dot(camFwd)
        if (dz > 0.1) {
          minDepth = Math.min(minDepth, dz)
          maxDepth = Math.max(maxDepth, dz)
        }
      }
      // 收集触地物件底面投影点供通道 B 影体分离使用（视图空间 Z 为高度）
      if (box.min.z < 0.25) {
        floorFootprints.push({
          center: new THREE.Vector3(center.x, center.y, 0),
          radius: Math.max(0.18, Math.hypot(size.x, size.y) * 0.45),
        })
      }
    }
  }

  // 1. 2D 轮廓投影蒙版（白底透明）
  const silMat = new THREE.MeshBasicMaterial({ color: 0xffffff })
  threeScene.overrideMaterial = silMat
  renderer.setClearColor(0x000000, 0)
  renderer.render(threeScene, cam)
  const silhouetteCanvas = document.createElement('canvas')
  silhouetteCanvas.width = width
  silhouetteCanvas.height = height
  const sctx = silhouetteCanvas.getContext('2d')!
  sctx.drawImage(webglCanvas, 0, 0)
  silMat.dispose()

  // 2. 真实归一化相机空间 Z-Depth 深度图
  const zNear = Number.isFinite(minDepth) ? Math.max(0.2, minDepth - 0.6) : 1.0
  const zFar = maxDepth > zNear ? maxDepth + 0.9 : zNear + 6.0
  const depthMat = new THREE.ShaderMaterial({
    uniforms: {
      uNear: { value: zNear },
      uFar: { value: zFar },
    },
    vertexShader: `
      varying float vViewDist;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vViewDist = -mv.z;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      uniform float uNear;
      uniform float uFar;
      varying float vViewDist;
      void main() {
        float t = clamp(1.0 - (vViewDist - uNear) / max(0.001, uFar - uNear), 0.12, 0.98);
        gl_FragColor = vec4(vec3(t), 1.0);
      }
    `,
  })
  threeScene.overrideMaterial = depthMat
  renderer.setClearColor(0x0c0d11, 1)
  renderer.render(threeScene, cam)
  const depthCanvas = document.createElement('canvas')
  depthCanvas.width = width
  depthCanvas.height = height
  depthCanvas.getContext('2d')!.drawImage(webglCanvas, 0, 0)
  const depthDataUrl = depthCanvas.toDataURL('image/jpeg', 0.88)
  depthMat.dispose()

  // 3. 真实相机空间法线图（Normal）
  const normMat = new THREE.MeshNormalMaterial()
  threeScene.overrideMaterial = normMat
  renderer.setClearColor(0x7c82f4, 1)
  renderer.render(threeScene, cam)
  const normCanvas = document.createElement('canvas')
  normCanvas.width = width
  normCanvas.height = height
  normCanvas.getContext('2d')!.drawImage(webglCanvas, 0, 0)
  const normalDataUrl = normCanvas.toDataURL('image/jpeg', 0.88)
  normMat.dispose()

  threeScene.overrideMaterial = null

  // 4. 提取 3D 轮廓校验线（从轮廓蒙版做 2px 边界检测，清脆青白色，供 2D 核对 NB3 对位）
  const contourCanvas = document.createElement('canvas')
  contourCanvas.width = width
  contourCanvas.height = height
  const cctx = contourCanvas.getContext('2d')!
  const silData = sctx.getImageData(0, 0, width, height).data
  const outImg = cctx.createImageData(width, height)
  const out = outImg.data
  for (let y = 2; y < height - 2; y++) {
    for (let x = 2; x < width - 2; x++) {
      const idx = (y * width + x) * 4
      const a = silData[idx + 3]!
      if (a < 128) continue
      const edge =
        silData[((y - 2) * width + x) * 4 + 3]! < 128 ||
        silData[((y + 2) * width + x) * 4 + 3]! < 128 ||
        silData[(y * width + (x - 2)) * 4 + 3]! < 128 ||
        silData[(y * width + (x + 2)) * 4 + 3]! < 128
      if (edge) {
        out[idx] = 102
        out[idx + 1] = 217
        out[idx + 2] = 255
        out[idx + 3] = 235
      }
    }
  }
  cctx.putImageData(outImg, 0, 0)
  const contourDataUrl = contourCanvas.toDataURL('image/png')

  // 5. 可选独立地面接触影图层（按真实 3D 地面坐标投影至当前相机画面）
  let shadowCanvas: HTMLCanvasElement | null = null
  if (opts.withShadow && floorFootprints.length > 0) {
    shadowCanvas = document.createElement('canvas')
    shadowCanvas.width = width
    shadowCanvas.height = height
    const shctx = shadowCanvas.getContext('2d')!
    shctx.save()
    shctx.filter = 'blur(12px)'
    shctx.fillStyle = 'rgba(0, 0, 0, 0.56)'
    for (const fp of floorFootprints) {
      const p0 = fp.center.clone().project(cam)
      const pR = fp.center.clone().add(new THREE.Vector3(fp.radius, 0, 0)).project(cam)
      const cx = ((p0.x + 1) / 2) * width
      const cy = ((1 - p0.y) / 2) * height
      const rx = Math.max(24, Math.abs(((pR.x + 1) / 2) * width - cx) * 1.15)
      const ry = Math.max(10, rx * 0.28)
      shctx.beginPath()
      shctx.ellipse(cx + 6, cy + 4, rx, ry, 0, 0, Math.PI * 2)
      shctx.fill()
    }
    shctx.restore()
  }

  for (const g of disposables) g.dispose()
  renderer.dispose()

  return {
    depthDataUrl,
    normalDataUrl,
    contourDataUrl,
    silhouetteCanvas,
    shadowCanvas,
    meshCount,
  }
}

/** 通道 A：从真实 SceneEditor 拍出「3D 白模结构图 + Z-Depth 深度图 + 2D 投影选区 + 轮廓校验线」送入 NB3 */
export async function captureChannelAStructure(args: {
  scene: EvaluatedScene
  models: Readonly<Record<string, SceneModel>>
  cameraId: string
  strictLock: boolean
}): Promise<Scene3DChannelAPayload> {
  const { scene, models, cameraId, strictLock } = args
  const framing = cameraFraming(scene, cameraId, 1200)
  if ('error' in framing) throw new Error(framing.error)

  const filtered = filterSceneForPass(scene, 'channel-a')
  const sidecars = renderGeometrySidecars(filtered, framing)

  // 用 creative-scene 自己的真实 WebGPU openShooter 拍白模结构图
  const shooter = await openShooter(filtered, models, 'clay')
  let clayBlob: Blob
  try {
    clayBlob = await shooter.shoot(framing, {
      kind: 'clay',
      type: 'image/png',
      transparent: false,
      depthOfField: false,
      use: 'export',
    })
    await shooter.confirm()
  } finally {
    shooter.close()
  }

  const clayDataUrl = await blobToDataUrl(clayBlob)
  const camObj = scene.objects.find((o) => o.id === cameraId)
  const focal = camObj?.camera?.focal_mm ?? 50

  return {
    clayDataUrl,
    depthDataUrl: sidecars.depthDataUrl,
    contourDataUrl: sidecars.contourDataUrl,
    silhouetteCanvas: sidecars.silhouetteCanvas,
    cameraSummary: `${camObj?.name ?? '主合成机位'} · ${focal}mm`,
    objectCount: sidecars.meshCount,
    strictLock,
  }
}

/** 通道 B：从真实 SceneEditor 拍出「真透明 + 真物理浅景深 RGBA 图 + 独立接触影 + 真 Depth/Normal 随行通道」直落 2D 图层 */
export async function captureChannelBForeground(args: {
  scene: EvaluatedScene
  models: Readonly<Record<string, SceneModel>>
  cameraId: string
  scope: 'foreground' | 'all'
  dofEnabled: boolean
  separateShadow: boolean
  targetLayerId?: string | null
}): Promise<Scene3DChannelBPayload> {
  const { scene, models, cameraId, scope, dofEnabled, separateShadow, targetLayerId } = args
  const framing = cameraFraming(scene, cameraId, 1200)
  if ('error' in framing) throw new Error(framing.error)

  const filtered = filterSceneForPass(scene, scope === 'foreground' ? 'channel-b-foreground' : 'channel-b-all')
  const sidecars = renderGeometrySidecars(filtered, framing, { withShadow: separateShadow })

  const shooter = await openShooter(filtered, models, 'lit')
  let rgbaBlob: Blob
  try {
    rgbaBlob = await shooter.shoot(framing, {
      kind: 'lit',
      type: 'image/png',
      transparent: true,
      depthOfField: dofEnabled,
      use: 'export',
    })
    await shooter.confirm()
  } finally {
    shooter.close()
  }

  const camObj = scene.objects.find((o) => o.id === cameraId)
  const focalMm = camObj?.camera?.focal_mm ?? 50
  const fStop = camObj?.camera?.f_stop ?? 1.4
  const isTutorialCone =
    scope === 'foreground' && scene.objects.some((o) => o.id === DEMO_SCENE_OBJ.groupCone)
  const propName = isTutorialCone ? '3D 前景道具（物理虚焦）' : '3D 空间渲染物件'

  return {
    targetLayerId: targetLayerId ?? null,
    layerName: isTutorialCone ? '蓝白前景反光锥（3D 空间）' : '3D 空间渲染层',
    propName,
    focalMm,
    fStop,
    dofEnabled,
    scope,
    rgbaBlob,
    shadowCanvas: sidecars.shadowCanvas,
    depthDataUrl: sidecars.depthDataUrl,
    normalDataUrl: sidecars.normalDataUrl,
    sceneDocId: DEMO_SCENE_ID,
    cameraId,
  }
}
