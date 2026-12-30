import {
  Box3, BoxGeometry, DoubleSide, Group, LineSegments, Mesh, MeshStandardMaterial, Vector3,
  type Matrix4, MeshBasicMaterial,
} from 'three'
import type { SceneObject } from '../api.ts'
import { writeGLB } from '../import/write.ts'
import { worldOf } from '../state/world.ts'
import { aperture, fitted } from './catalog.ts'
import { createEquipment, equipmentSize } from './equipment.ts'

export function canCopyEquipment(o?: SceneObject) {
  return !!(o?.camera || fitted(o?.light))
}

// Turn the visible hardware into a static, non-emissive model. Only the
// honeycomb lines become slats. Never export the beam, selection or frustum.
function slats(parent: Group, lines: LineSegments, material: MeshStandardMaterial) {
  const points = lines.geometry.getAttribute('position')
  const a = new Vector3(), b = new Vector3()
  for (let i = 0; i < points.count; i += 2) {
    a.fromBufferAttribute(points, i)
    b.fromBufferAttribute(points, i + 1)
    const slat = new Mesh(new BoxGeometry(Math.abs(b.x - a.x) || 0.002, Math.abs(b.y - a.y) || 0.002, 0.012), material)
    slat.position.lerpVectors(a, b, 0.5)
    parent.add(slat)
  }
}

export function buildEquipmentProp(o: SceneObject, matrix: Matrix4, ground: number) {
  if (!canCopyEquipment(o)) throw Error('请选择摄影灯或摄像机。')
  const face = o.light && aperture(o.light)
  const { w, h } = face ? equipmentSize(face.width, face.height, matrix) : { w: 0, h: 0 }
  const gear = createEquipment(o, w, h)
  const group = new Group()
  const slots = new Map<string, MeshStandardMaterial>()
  function surface(src: MeshStandardMaterial | MeshBasicMaterial) {
    // A diffuser reflects the light in the scene. The new copy has no power control.
    const cloth = src instanceof MeshBasicMaterial && src.side === DoubleSide
    const color = cloth ? 'eeeeee' : src.color.getHexString()
    const key = color + '_' + src.side
    let material = slots.get(key)
    if (!material) {
      material = new MeshStandardMaterial({
        name: 'slot:part_' + key, color: '#' + color, side: src.side,
        roughness: src instanceof MeshStandardMaterial ? src.roughness : 0.5,
        metalness: src instanceof MeshStandardMaterial ? src.metalness : 0,
      })
      slots.set(key, material)
    }
    return material
  }
  const cleanup = () => {
    group.traverse((m) => { if (m instanceof Mesh) m.geometry.dispose() })
    for (const m of slots.values()) m.dispose()
  }
  try {
    gear.update(matrix, o, true, ground)
    gear.rig.updateMatrixWorld(true)
    gear.rig.traverseVisible((part) => {
      if (part instanceof Mesh) {
        group.add(new Mesh(part.geometry.clone().applyMatrix4(part.matrixWorld), surface(part.material)))
      } else if (part instanceof LineSegments && part.name === 'honeycomb') {
        const lattice = new Group()
        slats(lattice, part, surface(part.material))
        lattice.applyMatrix4(part.matrixWorld)
        group.add(lattice)
      }
    })
    const box = new Box3().setFromObject(group, true)
    const origin = box.getCenter(new Vector3())
    origin.y = box.min.y
    for (const p of group.children) p.position.sub(origin)
    // Place beside the original, clear of the working lens and the softbox.
    const right = new Vector3().setFromMatrixColumn(matrix, 0).setY(0)
    if (right.lengthSq() < 1e-8) right.set(1, 0, 0)
    right.normalize()
    const span = box.getSize(new Vector3())
    const offset = Math.abs(right.x) * span.x + Math.abs(right.z) * span.z + 0.12
    const position = origin.addScaledVector(right, offset).toArray()
    return { group, position, cleanup }
  } catch (error) {
    cleanup()
    throw error
  } finally {
    gear.dispose()
  }
}

export async function bakeEquipmentProp(o: SceneObject, objects: SceneObject[]) {
  const world = worldOf(objects)
  const floor = objects.find((x) => x.visible && x.primitive?.builtin === 'ground@1')
  const prop = buildEquipmentProp(o, world(o.id), floor ? world(floor.id).elements[13] : 0)
  try {
    return { ...await writeGLB(prop.group), position: prop.position }
  } finally {
    prop.cleanup()
  }
}
