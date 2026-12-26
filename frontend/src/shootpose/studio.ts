import {
  ACESFilmicToneMapping,
  CanvasTexture,
  Color,
  DirectionalLight,
  Group,
  HemisphereLight,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PCFShadowMap,
  PlaneGeometry,
  Scene,
  ShadowMaterial,
  Vector3,
} from 'three'
import type { SceneGPU } from '../creative-scene/render/gpu.ts'
import { primitiveGeometry } from '../creative-scene/builtins/geometry.ts'
import { pose, poseFromScene, type Posable } from '../creative-scene/rig/pose.ts'
import { type BodyRig, rad } from './body.ts'
import { camera, equipment, fit, type Take } from './frame.ts'
import { finishIndex, materialInk } from './props.ts'

const palette = ['#eee9df', '#d7d9da', '#d6ded9', '#eae2df']
function gradient() {
  const img = document.createElement('canvas')
  img.width = 32
  img.height = 512
  const ctx = img.getContext('2d')!
  const g = ctx.createLinearGradient(0, 0, 0, 512)
  g.addColorStop(0, '#acb5ba')
  g.addColorStop(0.44, '#cbd0d1')
  g.addColorStop(0.77, '#e4e3dd')
  g.addColorStop(1, '#c1c3bf')
  ctx.fillStyle = g
  ctx.fillRect(0, 0, img.width, img.height)
  const texture = new CanvasTexture(img)
  texture.colorSpace = 'srgb'
  return texture
}

export function lightAt(azimuth: number, height: number) {
  const a = rad(azimuth),
    h = rad(height)
  return new Vector3(Math.sin(a) * Math.cos(h), Math.sin(h), Math.cos(a) * Math.cos(h))
}

// One device serves the main frame, contact sheets and palm details. Copy each
// finished frame immediately, while this canvas still contains that shot.
let pending: Promise<SceneGPU> | undefined
let shared: SceneGPU | undefined
export async function prepareStudio() {
  if (shared && !shared.isLost()) return shared
  if (!pending)
    pending = import('../creative-scene/render/gpu.ts')
      .then(async ({ createRenderer }) => {
        const next = await createRenderer({
          canvas: document.createElement('canvas'),
          alpha: false,
          antialias: true,
          output: 'direct',
          role: 'preview',
        })
        const { renderer } = next
        renderer.toneMapping = ACESFilmicToneMapping
        renderer.toneMappingExposure = 1.08
        renderer.shadowMap.enabled = true
        renderer.shadowMap.type = PCFShadowMap
        shared = next
        return next
      })
      .finally(() => {
        pending = undefined
      })
  return pending
}
function device() {
  if (!shared || shared.isLost()) throw Error('绘图设备暂不可用，请重试')
  return shared
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', (e) => {
    if (!e.persisted) {
      shared?.dispose()
      shared = undefined
    }
  })
}

// The rehearsal and the 256px contact sheets share exactly the same
// skeleton, native primitives, optics and studio lighting. Only draw on input.
export class Studio {
  readonly canvas: HTMLCanvasElement
  private target: CanvasRenderingContext2D
  private scene = new Scene()
  private background = gradient()
  private floor = new Mesh(
    new PlaneGeometry(120, 120),
    new ShadowMaterial({ opacity: 0.26, color: 0x20292d }),
  )
  private fill = new HemisphereLight(0xe4eefb, 0xd0bfb3)
  private key = new DirectionalLight(0xfff5e8)
  private rim = new DirectionalLight(0xe8f8ff)
  private actor?: Posable
  private rig?: BodyRig
  private tools = new Group()
  private set = new Group()
  private shape = ''
  private skin = [...palette, ...materialInk].map(
    (color, i) =>
      new MeshStandardMaterial({ color, roughness: i >= 4 ? 0.54 : 0.79, metalness: i >= 4 ? 0.2 : 0 }),
  )
  private silhouette = new MeshBasicMaterial({ color: '#142426' })
  private mode = ''
  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas
    const target = canvas.getContext('2d', { alpha: false })
    if (!target) throw Error('无法建立分镜画面')
    this.target = target
    this.floor.rotation.x = -Math.PI / 2
    this.floor.receiveShadow = true
    this.key.castShadow = true
    this.key.shadow.mapSize.set(1536, 1536)
    Object.assign(this.key.shadow.camera, { left: -2, right: 2, bottom: -2, top: 2, near: 0.05, far: 12 })
    this.key.shadow.camera.updateProjectionMatrix()
    this.key.shadow.normalBias = 0.007
    this.key.shadow.bias = -0.00045
    this.key.shadow.radius = 2.1
    this.key.target.position.set(0, 0.84, 0)
    this.rim.target.position.set(0, 1, 0)
    this.scene.add(
      this.key,
      this.key.target,
      this.fill,
      this.rim,
      this.rim.target,
      this.floor,
      this.tools,
      this.set,
    )
  }
  private release(group: Group) {
    group.traverse((obj) => {
      if (obj instanceof Mesh) obj.geometry.dispose()
    })
    group.clear()
  }
  private removeBody() {
    if (!this.actor) return
    this.scene.remove(this.actor.instance.root)
    new Set(this.actor.instance.skinned.map((p) => p.mesh.skeleton)).forEach((s) => s.dispose())
    this.actor = undefined
  }
  private setting?: import('../creative-scene/api.ts').SceneObject[]
  draw(
    rig: BodyRig,
    t: Take,
    w: number,
    h: number,
    mode: 'studio' | 'ink' | 'thumb' = 'studio',
    scenery?: import('../creative-scene/api.ts').SceneObject[],
  ) {
    const gpu = device(),
      renderer = gpu.renderer
    if (renderer.domElement.width !== w || renderer.domElement.height !== h) renderer.setSize(w, h, false)
    if (this.canvas.width !== w) this.canvas.width = w
    if (this.canvas.height !== h) this.canvas.height = h
    if (this.rig !== rig || !this.actor) {
      this.removeBody()
      this.rig = rig
      this.actor = rig.fresh()
      const root = this.actor.instance.root
      root.traverse((o) => {
        if (o instanceof Mesh) {
          const name = o.material.name ?? ''
          o.material = name.includes('eyes')
            ? this.skin[2]
            : name.includes('brows')
              ? this.skin[1]
              : this.skin[0]
          o.castShadow = true
          o.receiveShadow = true
          o.frustumCulled = false
        }
      })
      this.scene.add(root)
    }
    pose(this.actor, poseFromScene(t.pose, this.actor.prepared))
    const shape = JSON.stringify([rig.id, t.pose, t.gear, t.seat])
    if (this.setting !== scenery) {
      // Static set geometry survives all joint edits and camera drags.
      this.release(this.set)
      this.setting = scenery
      for (const o of scenery ?? []) {
        if (!o.primitive) continue
        const g = primitiveGeometry(o.primitive.builtin, o.primitive.params)
        if (!g) continue
        const mesh = new Mesh(g, this.skin[1])
        mesh.castShadow = true
        mesh.receiveShadow = true
        mesh.position.fromArray(o.transform.position)
        mesh.quaternion.fromArray(o.transform.rotation)
        mesh.scale.fromArray(o.transform.scale)
        this.set.add(mesh)
      }
    }
    this.set.visible = mode !== 'ink'
    if (shape !== this.shape) {
      this.release(this.tools)
      const parents = new Map<string, Group>()
      for (const o of equipment(rig, t)) {
        const prim = o.primitive
        const geometry = prim ? primitiveGeometry(prim.builtin, prim.params) : null
        const index = palette.length + finishIndex(o.name)
        const mesh = geometry ? new Mesh(geometry, this.skin[index]) : new Group()
        if (mesh instanceof Group) parents.set(o.id, mesh)
        mesh.castShadow = true
        mesh.receiveShadow = true
        mesh.position.fromArray(o.transform.position)
        mesh.quaternion.fromArray(o.transform.rotation)
        mesh.scale.fromArray(o.transform.scale)
        const parent = parents.get(o.parent_id ?? '') ?? this.tools
        parent.add(mesh)
      }
      this.shape = shape
    }
    const l = t.light
    this.key.position.copy(lightAt(l.azimuth, l.height)).multiplyScalar(4).add(this.key.target.position)
    this.key.intensity = l.intensity
    this.rim.position
      .copy(lightAt(l.azimuth + 178, 25))
      .multiplyScalar(3)
      .add(this.rim.target.position)
    this.rim.intensity = l.rim
    this.fill.intensity = l.fill
    if (this.mode !== mode) {
      this.scene.background = mode === 'ink' ? new Color('#e9edea') : this.background
      this.scene.overrideMaterial = mode === 'ink' ? this.silhouette : null
      this.floor.visible = mode !== 'ink'
      this.mode = mode
    }
    gpu.advanceFrame()
    renderer.render(this.scene, camera(t.lens))
    this.target.drawImage(renderer.domElement, 0, 0)
  }
  capture(rig: BodyRig, t: Take, thumbnail = false) {
    if (thumbnail) {
      const preview = { ...t, lens: { ...t.lens, aspect: '1:1' } }
      preview.lens = fit(rig, preview, 1.045)
      this.draw(rig, preview, 256, 256, 'thumb')
    } else {
      const aspect = camera(t.lens).aspect
      this.draw(rig, t, Math.round(1536 * Math.min(aspect, 1)), Math.round(1536 * Math.min(1 / aspect, 1)))
    }
    return new Promise<Blob>((resolve, reject) =>
      this.canvas.toBlob(
        (b) => (b ? resolve(b) : reject(Error('保存预览失败'))),
        thumbnail ? 'image/png' : 'image/jpeg',
        0.96,
      ),
    )
  }
  dispose() {
    this.removeBody()
    this.release(this.tools)
    this.release(this.set)
    this.skin.forEach((m) => m.dispose())
    this.silhouette.dispose()
    this.floor.geometry.dispose()
    this.floor.material.dispose()
    this.background.dispose()
    this.key.shadow.dispose()
    this.rim.shadow.dispose()
  }
}
