import {
  BoxGeometry,
  BufferGeometry,
  Color,
  CylinderGeometry,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  SphereGeometry,
  Vector3,
  type Material,
  type Matrix4,
  type Object3D,
} from 'three'
import type { SceneObject } from '../creative-scene/api.ts'
import { lightDefaultsOf } from '../creative-scene/timeline/channels.ts'

// A fixture's optical centre and emitting face remain at the native world
// transform. The stand, housing, clamps and camera never enter the photograph.
const axis = new Vector3(0, 1, 0)
const black = '#20232b',
  edge = '#414856',
  metal = '#9da4ae',
  trim = '#ffa844'
function finish(color: string) {
  return new MeshStandardMaterial({
    color,
    roughness: color === metal ? 0.35 : 0.64,
    metalness: color === metal ? 0.35 : 0.12,
  })
}
function part(parent: Object3D, geo: BufferGeometry, color: string | Material, x = 0, y = 0, z = 0) {
  const m = new Mesh(geo, typeof color === 'string' ? finish(color) : color)
  m.position.set(x, y, z)
  m.castShadow = true
  m.receiveShadow = true
  parent.add(m)
  return m
}
function pole(parent: Object3D, a: Vector3, b: Vector3, r: number, color: string, r2 = r) {
  const m = part(parent, new CylinderGeometry(r2, r, a.distanceTo(b), 10), color)
  m.position.copy(a).lerp(b, 0.5)
  m.quaternion.setFromUnitVectors(axis, b.clone().sub(a).normalize())
  return m
}
function stand(camera: boolean) {
  const base = new Group()
  const h = camera ? 0.91 : 0.27
  for (let i = 0; i < 3; i++) {
    const angle = (i * 2 * Math.PI) / 3 + 0.5,
      radius = camera ? 0.41 : 0.32
    const foot = new Vector3(Math.sin(angle) * radius, 0.018, Math.cos(angle) * radius)
    const top = new Vector3(0, h, 0)
    pole(base, foot, top, camera ? 0.011 : 0.009, edge, camera ? 0.022 : 0.014)
    pole(
      base,
      new Vector3(0, camera ? 0.61 : 0.095, 0),
      foot.clone().lerp(top, camera ? 0.28 : 0.4),
      0.006,
      metal,
    )
    part(base, new CylinderGeometry(0.016, 0.019, 0.04, 10), black, foot.x, 0.019, foot.z)
    const join = foot.clone().lerp(top, 0.53)
    pole(base, join, join.clone().lerp(top, 0.1), camera ? 0.022 : 0.015, black)
  }
  for (const [y, r, d, c] of [
    [h, 0.036, 0.068, black],
    [h + 0.024, 0.038, 0.011, trim],
    [h - 0.09, 0.021, 0.14, edge],
  ] as const)
    part(base, new CylinderGeometry(r, r, d, 16), c, 0, y, 0)
  return base
}
function cameraBody(group: Group) {
  part(group, new BoxGeometry(0.235, 0.156, 0.117), black, 0, 0, 0.028)
  part(group, new BoxGeometry(0.066, 0.164, 0.125), edge, 0.095, -0.004, -0.011)
  part(group, new BoxGeometry(0.088, 0.043, 0.092), edge, 0, 0.093, 0.046)
  part(group, new BoxGeometry(0.055, 0.02, 0.063), black, 0, 0.117, 0.046)
  part(
    group,
    new BoxGeometry(0.126, 0.088, 0.009),
    new MeshBasicMaterial({ color: '#476679' }),
    -0.029,
    0,
    0.088,
  )
  for (let i = 0; i < 3; i++)
    part(group, new SphereGeometry(0.007, 8, 6), i === 0 ? trim : metal, 0.069, 0.025 - i * 0.023, 0.088)
  for (const [z, r, d, c] of [
    [-0.08, 0.076, 0.118, edge],
    [-0.134, 0.076, 0.04, black],
    [-0.161, 0.072, 0.01, trim],
    [-0.2, 0.081, 0.068, black],
    [-0.24, 0.085, 0.026, edge],
    [-0.254, 0.07, 0.004, '#273d51'],
  ] as const) {
    part(group, new CylinderGeometry(r, r, d, 32), c, 0, 0, z).rotation.x = Math.PI / 2
  }
}

// Build a tapered cloth shell with stitched ribs. The front edge is z=0
// and the diffuser points along local -Z, as in the scene renderer.
function diffuser(group: Group, w: number, h: number, ellipse: boolean, front: Material) {
  const n = ellipse ? 8 : 4
  const depth = Math.min(0.42, Math.max(0.12, Math.max(w, h) * 0.4))
  const vertex = (i: number, back = false) => {
    const a = ((i + 0.5) * 2 * Math.PI) / n
    const s = ellipse ? 1 / Math.cos(Math.PI / n) : Math.SQRT2
    const x = back ? Math.min(0.11, w * 0.44) : w / 2,
      y = back ? Math.min(0.11, h * 0.44) : h / 2
    return new Vector3(Math.cos(a) * s * x, Math.sin(a) * s * y, back ? depth : 0)
  }
  const shape = new BufferGeometry(),
    sides: number[] = [],
    panel: number[] = []
  for (let i = 0; i < n; i++) {
    const a = vertex(i),
      b = vertex(i + 1),
      c = vertex(i, true),
      d = vertex(i + 1, true)
    for (const p of [a, b, c, b, d, c]) sides.push(...p.toArray())
    panel.push(...a.toArray(), ...b.toArray(), 0, 0, 0)
    pole(group, a, b, 0.009, edge)
    pole(group, a, c, 0.004, metal)
  }
  shape.setAttribute('position', new Float32BufferAttribute(sides, 3))
  shape.computeVertexNormals()
  const casing = finish('#262933')
  casing.side = DoubleSide
  part(group, shape, casing)
  const geo = new BufferGeometry()
  geo.setAttribute('position', new Float32BufferAttribute(panel, 3))
  geo.computeVertexNormals()
  part(group, geo, front, 0, 0, -0.003)
  part(group, new CylinderGeometry(0.113, 0.113, 0.04, 16), black, 0, 0, depth).rotation.x = Math.PI / 2
  return depth
}
export function createEquipment(o: SceneObject, width: number, height: number) {
  const isCamera = !!o.camera,
    rig = new Group(),
    head = new Group(),
    feet = stand(isCamera)
  const extension = part(rig, new CylinderGeometry(0.012, 0.02, 1, 12), edge)
  const collar = part(rig, new CylinderGeometry(0.023, 0.024, 0.058, 16), black)
  const band = part(rig, new CylinderGeometry(0.024, 0.024, 0.008, 16), trim)
  const stem = part(rig, new CylinderGeometry(0.029, 0.028, 0.085, 12), black)
  const glow = new MeshBasicMaterial({ color: '#fafafa', side: DoubleSide, toneMapped: false })
  let offset = 0
  const source = o.light
  if (isCamera) cameraBody(head)
  else if (source) {
    if (source.type === 'area') offset = diffuser(head, width, height, source.shape === 'ellipse', glow)
    else if (source.type === 'point') part(head, new SphereGeometry(0.105, 16, 12), glow)
    else {
      part(head, new CylinderGeometry(0.161, 0.08, 0.17, 24), edge, 0, 0, 0.085).rotation.x = -Math.PI / 2
      part(head, new CylinderGeometry(0.155, 0.155, 0.004, 24), glow).rotation.x = Math.PI / 2
      offset = 0.17
    }
    const center = offset + 0.105
    part(head, new CylinderGeometry(0.088, 0.092, 0.23, 20), black, 0, 0, center).rotation.x = Math.PI / 2
    part(head, new CylinderGeometry(0.094, 0.094, 0.016, 20), trim, 0, 0, center - 0.065).rotation.x =
      Math.PI / 2
    part(head, new CylinderGeometry(0.094, 0.094, 0.032, 20), edge, 0, 0, center + 0.093).rotation.x =
      Math.PI / 2
    part(
      head,
      new BoxGeometry(0.095, 0.046, 0.015),
      new MeshBasicMaterial({ color: '#7694a1' }),
      0,
      0,
      center + 0.112,
    )
    part(head, new BoxGeometry(0.06, 0.092, 0.1), black, 0, -0.091, center)
    offset = center
  }
  rig.add(head, feet)
  const pivot = new Vector3(0, isCamera ? -0.094 : -0.132, offset)
  return {
    rig,
    update(matrix: Matrix4, object: SceneObject, active: boolean, ground: number) {
      const light = object.light
      if (light) {
        const l = { ...lightDefaultsOf(light.type), ...light }
        glow.color.copy(
          active && l.intensity > 0
            ? new Color(l.color).lerp(new Color('#ffffff'), 0.22)
            : new Color('#686e74'),
        )
      }
      matrix.decompose(head.position, head.quaternion, new Vector3())
      head.quaternion.normalize()
      const at = pivot.clone().applyQuaternion(head.quaternion).add(head.position)
      const h = Math.max(0.01, at.y - ground)
      const ratio = Math.min(1, h / (isCamera ? 1.08 : 0.48))
      feet.position.set(at.x, ground, at.z)
      feet.scale.set(Math.max(0.46, ratio), ratio, Math.max(0.46, ratio))
      const base = ratio * (isCamera ? 0.88 : 0.22)
      extension.position.set(at.x, ground + (h + base) / 2, at.z)
      extension.scale.y = Math.max(0.01, h - base)
      collar.position.set(at.x, ground + h * 0.57, at.z)
      band.position.copy(collar.position).y += 0.024
      stem.position.set(at.x, at.y - 0.032, at.z)
      for (const part of [feet, extension, collar, band, stem]) part.visible = at.y > ground + 0.03
    },
    dispose() {
      rig.traverse((x) => {
        if (x instanceof Mesh) {
          x.geometry.dispose()
          x.material.dispose()
        }
      })
      glow.dispose()
    },
  }
}
