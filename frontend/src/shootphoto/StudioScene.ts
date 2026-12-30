import { hitRegion } from './skinPick.ts'
import {
  Color,
  DirectionalLight,
  FogExp2,
  GridHelper,
  Group,
  HemisphereLight,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  Raycaster,
  Scene,
  Vector2,
  Vector3,
  DoubleSide,
  type Matrix4,
  type Camera,
  type Material,
} from 'three'
import {
  resolveSlot,
  resolvePart,
  onGeometry,
  type SlotMaterial,
} from '../creative-scene/materials/resolve.ts'
import { keyOf, materialFor, retain, release } from '../creative-scene/materials/instances.ts'
import { sharedStudio, fixtureStudio } from '../shootbinding/version.ts'
import type { SceneGPU } from '../creative-scene/render/gpu.ts'
import type { EvaluatedScene, SceneDocument, SceneObject } from '../creative-scene/api.ts'
import { primitiveGeometry } from '../creative-scene/builtins/geometry.ts'
import { modelCache } from '../creative-scene/models/cache.ts'
import { modelKey } from '../creative-scene/models/key.ts'
import { summaryOf } from '../creative-scene/models/catalog.ts'
import { pose, posableOf, poseFromScene, type Posable } from '../creative-scene/rig/pose.ts'
import { rated, axialEnergy } from '../creative-scene/fixtures/flash.ts'
import { aperture } from '../creative-scene/fixtures/catalog.ts'
import { lightDefaultsOf } from '../creative-scene/timeline/channels.ts'
import { shownIn } from '../creative-scene/objects/shadowBudget.ts'
import { createEquipment } from '../creative-scene/fixtures/equipment.ts'
import { facing, position } from './spatial.ts'

export type Display = {
  helper: boolean
  grid: boolean
  ink: boolean
  solo: string
  camera: string
  actor: string
  active: string
  world: (id: string | null) => Matrix4
}
type Piece = {
  group: Group
  key: string
  move?: (matrix: Matrix4, object: SceneObject, on: boolean, ground: number, selected?: boolean) => void
  rig?: Posable
  pickPose?: SceneObject['pose'] | null
  needsBounds?: boolean
  destroy: () => void
}
const pale = '#f2eadc',
  cool = '#858f9c',
  graphite = '#434955'
function gridOf(steps: number, opacity: number) {
  const g = new GridHelper(60, steps, '#c1cada', '#9ca8bc')
  g.material.transparent = true
  g.material.opacity = opacity
  g.material.depthWrite = false
  g.renderOrder = 1
  return g
}
export async function loadSet(scene: EvaluatedScene, models: SceneDocument['models']) {
  const shown = shownIn(scene.objects)
  const items = new Map<string, SceneObject>()
  for (const o of scene.objects) {
    const key = modelKey(o.model)
    if (key && shown(o.id)) items.set(key, o)
  }
  await Promise.all(
    [...items].map(async ([key, o]) => {
      const info = summaryOf(models, o.model)
      if (info?.usable === false) throw Error('模型不可用 · ' + o.name)
      await modelCache.load(key, info?.faces)
    }),
  )
}

// A separate, interactive clay view of the same evaluated document. Use the
// application's GPU and GLB cache. Never write display proxies into scene data.
export class StudioScene {
  private canvas: HTMLCanvasElement
  private target: CanvasRenderingContext2D
  private scene = new Scene()
  private sky = new Color('#414855')
  private fog = new FogExp2('#39414f', 0.043)
  private ground = new Mesh(
    new PlaneGeometry(220, 220),
    new MeshStandardMaterial({ color: graphite, roughness: 0.95 }),
  )
  private major = gridOf(60, 0.32)
  private minor = gridOf(120, 0.1)
  private fill = new HemisphereLight(0xe4efff, 0xd1c2bd, 1.2)
  private key = new DirectionalLight(0xfff2db, 2.3)
  private bounce = [new DirectionalLight(), new DirectionalLight(), new DirectionalLight()]
  private pieces = new Map<string, Piece>()
  private mats = new Map<string, MeshStandardMaterial>()
  private ink = new MeshBasicMaterial({ color: '#16202b' })
  private paper = new Color('#f0eee9')
  private ray = new Raycaster()
  private models: SceneDocument['models']
  constructor(canvas: HTMLCanvasElement, models: SceneDocument['models']) {
    this.canvas = canvas
    this.models = models
    const t = canvas.getContext('2d', { alpha: false })
    if (!t) throw Error('无法创建影棚视口')
    this.target = t
    this.ground.rotation.x = -Math.PI / 2
    this.ground.receiveShadow = true
    this.key.castShadow = true
    Object.assign(this.key.shadow.camera, { left: -4, right: 4, bottom: -4, top: 4, near: 0.1, far: 22 })
    this.key.shadow.camera.updateProjectionMatrix()
    this.key.shadow.mapSize.set(1536, 1536)
    this.key.shadow.bias = -0.00036
    this.key.shadow.normalBias = 0.005
    this.key.shadow.radius = 2
    this.scene.add(this.fill, this.key, this.key.target, this.major, this.minor, this.ground)
    for (const l of this.bounce) this.scene.add(l, l.target)
  }
  private material(c: string): Material {
    const hit = this.mats.get(c)
    if (hit) return hit
    const m = new MeshStandardMaterial({ color: c, roughness: 0.8, side: DoubleSide })
    this.mats.set(c, m)
    return m
  }
  private piece(o: SceneObject, world: Matrix4, actor: string): Piece | undefined {
    const x = world.elements
    const face = o.light ? aperture(o.light) : undefined
    const width = (face?.width ?? 0.25) * Math.hypot(x[0], x[1], x[2])
    const height = (face?.height ?? 0.25) * Math.hypot(x[4], x[5], x[6])
    const model = modelKey(o.model)
    const shape = o.light
      ? [
          o.light.type,
          face?.shape,
          o.light.fixture?.head,
          o.light.fixture?.modifier,
          o.light.fixture?.grid,
          o.light.fixture?.cloth,
          width.toFixed(4),
          height.toFixed(4),
        ].join(':')
      : (model ?? (o.camera ? 'cam' : JSON.stringify([o.primitive?.builtin, o.primitive?.params])))
    const key = shape + JSON.stringify(o.material_slots)
    const last = this.pieces.get(o.id)
    if (last?.key === key) return last
    if (last) this.release(o.id, last)
    if (o.camera || o.light) {
      const fixture = createEquipment(o, width, height, fixtureStudio)
      return { key, group: fixture.rig, move: fixture.update, destroy: fixture.dispose }
    }
    const group = new Group()
    group.matrixAutoUpdate = false
    let rig: Posable | undefined
    const used: string[] = []
    const assigned = (slot: SlotMaterial, hasUV: boolean) => {
      const m = onGeometry(slot, hasUV)
      const id = keyOf(m, true)
      const result = materialFor(id, m, true)
      retain(id)
      used.push(id)
      return result
    }
    if (o.primitive) {
      const g = primitiveGeometry(o.primitive.builtin, o.primitive.params)
      if (!g) return
      const flat = o.primitive.builtin === 'ground@1'
      const mesh = new Mesh(
        g,
        sharedStudio && o.material_slots?.main
          ? assigned(resolveSlot('main', o.material_slots, null, null).material, !!g.attributes.uv)
          : this.material(flat ? graphite : cool),
      )
      mesh.receiveShadow = true
      mesh.castShadow = !flat
      group.add(mesh)
      return {
        key,
        group,
        destroy: () => {
          g.dispose()
          used.forEach(release)
        },
      }
    }
    if (!model) return
    const loaded = modelCache.peek(model)
    if (!loaded) return
    const info = summaryOf(this.models, o.model)
    const material = this.material(o.id === actor ? pale : info?.rig?.humanoid ? '#cfdae7' : '#9da9b6')
    const hints = new Map(info?.manifest?.slots.map((s) => [s.id, s.hint]))
    for (const piece of loaded.meshes) {
      if (sharedStudio && piece.slot && o.material_slots?.[piece.slot]) {
        const m = resolvePart(piece, o.material_slots, hints).material
        group.add(new Mesh(piece.geometry, assigned(m, !!piece.geometry.attributes.uv)))
        continue
      }
      const tint = piece.slot && o.material_slots?.[piece.slot]?.params?.color
      const color = typeof tint === 'string' && tint ? tint : piece.constants.color
      group.add(
        new Mesh(
          piece.geometry,
          color === '#ffffff' || color === '#cccccc' ? material : this.material(color),
        ),
      )
    }
    if (loaded.skeleton) {
      rig = posableOf(loaded.skeleton.template, info?.rig, info?.manifest?.skeleton)
      rig.instance.root.traverse((p) => {
        if (p instanceof Mesh) p.material = material
      })
      group.add(rig.instance.root)
    }
    group.traverse((p) => {
      if (p instanceof Mesh) {
        p.castShadow = true
        p.receiveShadow = true
        p.frustumCulled = false
      }
    })
    return {
      key,
      group,
      rig,
      destroy: () => {
        used.forEach(release)
        // Geometry and original materials belong to the native model cache.
        for (const s of new Set(rig?.instance.skinned.map((p) => p.mesh.skeleton))) s.dispose()
      },
    }
  }
  private release(id: string, item: Piece) {
    this.scene.remove(item.group)
    item.destroy()
    this.pieces.delete(id)
  }
  pick(c: Camera, ndc: Vector2, surfaces = false) {
    return this.hits(c, ndc, surfaces, true)[0]
  }
  hits(c: Camera, ndc: Vector2, surfaces = false, first = false) {
    this.ray.setFromCamera(ndc, c)
    const groups = [...this.pieces.values()]
      .filter((p) => p.group.visible && (surfaces ? p.group.userData.surface : p.group.userData.pick))
      .map((p) => {
        if (p.needsBounds && p.rig) {
          for (const { mesh } of p.rig.instance.skinned) {
            mesh.computeBoundingSphere()
            if (mesh.boundingBox) mesh.computeBoundingBox()
          }
          p.needsBounds = false
        }
        return p.group
      })
    const results: { id: string; point: Vector3; normal?: Vector3; part?: string }[] = []
    for (const hit of this.ray.intersectObjects(groups, true)) {
      let root = hit.object
      while (root.parent && root.parent !== this.scene) root = root.parent
      const id = root.userData.id as string
      const rig = this.pieces.get(id)?.rig
      const part = rig && hitRegion(rig, hit)
      if (results.some((v) => v.id === id && v.part === part)) continue
      const normal = hit.face?.normal.clone().transformDirection(hit.object.matrixWorld)
      if (normal && normal.dot(this.ray.ray.direction) > 0) normal.negate()
      results.push({ id, point: hit.point, normal, part })
      if (first) break
    }
    return results
  }
  // While GI is being evaluated, provide immediate compositional feedback.
  // No secondary imagery from the working view is saved or exported.
  quickFrame(
    gpu: SceneGPU,
    c: Camera,
    out: HTMLCanvasElement,
    w: number,
    h: number,
    only?: ReadonlySet<string>,
  ) {
    const t = out.getContext('2d', { alpha: false })
    if (!t) return
    const hidden = [
      this.major,
      this.minor,
      ...[...this.pieces.entries()]
        .filter(([id, p]) => p.move || (only && !only.has(id)))
        .map(([, p]) => p.group),
    ]
    const restore = hidden.map((h) => h.visible)
    try {
      hidden.forEach((h) => {
        h.visible = false
      })
      if (out.width !== w) out.width = w
      if (out.height !== h) out.height = h
      gpu.renderer.setSize(w, h, false)
      gpu.advanceFrame()
      gpu.renderer.render(this.scene, c)
      t.drawImage(gpu.renderer.domElement, 0, 0)
    } finally {
      hidden.forEach((h, i) => {
        h.visible = restore[i]
      })
    }
  }
  draw(gpu: SceneGPU, snapshot: EvaluatedScene, c: Camera, display: Display, w: number, h: number) {
    const { world, helper, ink, solo, actor } = display
    const { renderer } = gpu
    if (gpu.isLost()) throw Error('绘图设备已断开')
    if (renderer.domElement.width !== w || renderer.domElement.height !== h) renderer.setSize(w, h, false)
    if (this.canvas.width !== w) this.canvas.width = w
    if (this.canvas.height !== h) this.canvas.height = h
    const shown = shownIn(snapshot.objects),
      keep = new Set<string>()
    const origin = position(world(actor))
    const floor = snapshot.objects.find((o) => o.primitive?.builtin === 'ground@1' && shown(o.id))
    const ground = floor ? position(world(floor.id)).y : 0
    const lamps: SceneObject[] = []
    for (const o of snapshot.objects) {
      if (!shown(o.id) || (o.camera && o.id !== display.camera)) continue
      const matrix = world(o.id)
      const p = this.piece(o, matrix, actor)
      if (!p) continue
      if (!this.pieces.has(o.id)) {
        p.group.userData.id = o.id
        p.group.userData.surface = !o.light && !o.camera
        p.group.userData.pick = !o.primitive || (o.primitive.builtin !== 'ground@1' && !o.locked)
        this.pieces.set(o.id, p)
        this.scene.add(p.group)
      }
      keep.add(o.id)
      const powered = !solo || solo === o.id
      p.group.visible = p.move ? helper && !ink : !ink || !!o.model
      if (o.light && powered && o.light.intensity !== 0) lamps.push(o)
      if (p.move) p.move(matrix, o, powered, ground, display.active === o.id)
      else {
        if (p.rig) {
          pose(p.rig, poseFromScene(o.pose, p.rig.prepared))
          // SkinnedMesh caches its sphere at the first pick. A changed
          // wrist can be outside that old sphere the next time it is hit.
          if (p.pickPose !== (o.pose ?? null)) {
            p.pickPose = o.pose ?? null
            p.needsBounds = true
          }
        }
        p.group.matrix.copy(matrix)
        p.group.matrixWorldNeedsUpdate = true
      }
    }
    for (const [id, p] of this.pieces) if (!keep.has(id)) this.release(id, p)
    this.ground.position.set(origin.x, ground - 0.006, origin.z)
    this.ground.visible = !ink && !floor
    for (const g of [this.major, this.minor]) {
      g.position.set(Math.round(origin.x), ground + 0.003, Math.round(origin.z))
      g.visible = display.grid && !ink
    }
    this.scene.overrideMaterial = ink ? this.ink : null
    this.scene.background = ink ? this.paper : this.sky
    this.scene.fog = ink ? null : this.fog
    const center = origin.clone().add(new Vector3(0, 1, 0))
    this.key.target.position.copy(center)
    this.key.position.copy(center).add(new Vector3(-4.2, 7.8, 3.8))
    this.fill.intensity = 1.05 + Math.min(0.6, snapshot.environment.ambient.intensity * 0.5)
    // Fast directional proxies in the working view. Physical size, colour,
    // placement, spill and GI remain the camera monitor's responsibility.
    const chosen = lamps.findIndex((o) => o.id === display.active)
    if (chosen >= this.bounce.length) lamps.unshift(...lamps.splice(chosen, 1))
    this.bounce.forEach((l, i) => {
      const o = lamps[i]
      l.target.position.copy(center)
      if (!o?.light) {
        l.intensity = 0
        l.position.copy(center).y += 3
        return
      }
      const m = world(o.id),
        at = position(m)
      const spec = { ...lightDefaultsOf(o.light.type), ...o.light }
      const sun = spec.type === 'directional'
      const dir = sun ? facing(m) : center.clone().sub(at).normalize()
      const scale = sun
        ? 1
        : Math.max(0.04, Math.pow(Math.max(0, dir.dot(facing(m))), spec.type === 'point' ? 0 : 2)) /
          Math.max(1, at.distanceToSquared(center))
      l.position.copy(center).addScaledVector(dir, -5)
      l.color.set(spec.color)
      l.intensity = Math.min(
        4,
        Math.sqrt((rated(spec.fixture) ? axialEnergy(spec.fixture) / 12 : spec.intensity) * scale) * 0.68,
      )
    })
    gpu.advanceFrame()
    renderer.render(this.scene, c)
    this.target.drawImage(renderer.domElement, 0, 0)
  }
  dispose() {
    for (const [id, p] of this.pieces) this.release(id, p)
    this.ground.geometry.dispose()
    this.ground.material.dispose()
    this.major.dispose()
    this.minor.dispose()
    this.mats.forEach((m) => m.dispose())
    this.ink.dispose()
    this.key.shadow.dispose()
  }
}
