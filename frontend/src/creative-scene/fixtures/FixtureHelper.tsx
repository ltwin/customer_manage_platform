import { useEffect, useMemo } from 'react'
import { useFrame } from '@react-three/fiber'
import { Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial } from 'three'
import type { SceneObject } from '../api.ts'
import { docToView } from '../space.ts'
import { worldOf } from '../state/world.ts'
import { createEquipment } from './equipment.ts'
import { aperture } from './catalog.ts'

// The model root already includes the local transform and the editor's
// Z-up basis. Keep the stand plumb in document space even when the light
// is parented or aimed at the floor. Only the face follows scale.
const toDocument = new Matrix4().makeRotationFromQuaternion(docToView).invert()
export function FixtureHelper({
  o,
  objects,
  layer,
  active,
}: {
  o: SceneObject
  objects: SceneObject[]
  layer: number
  active: boolean
}) {
  const { width, height } = aperture(o.light!)
  const world = useMemo(() => worldOf(objects), [objects])
  const base = world(o.id).elements
  const w = width * Math.hypot(base[0], base[1], base[2]),
    h = height * Math.hypot(base[4], base[5], base[6])
  const floor = objects.find((x) => x.primitive?.builtin === 'ground@1' && x.visible)
  const ground = floor ? world(floor.id).elements[13] : 0
  const { head, modifier, grid, cloth } = o.light!.fixture!
  // Only geometry changes require reconstructing the housing. Power,
  // position, light colour, and aim are read from the current frame below.
  const model = useMemo(() => {
    const gear = createEquipment({ light: { type: 'area', fixture: { head, modifier, grid, cloth } } }, w, h)
    const local = new Matrix4()
    gear.rig.matrixAutoUpdate = false
    gear.rig.traverse((child) => {
      child.layers.set(layer)
      child.castShadow = false
      child.receiveShadow = false
      if (child instanceof Mesh && child.material instanceof MeshStandardMaterial) {
        const prev = child.material
        child.material = new MeshBasicMaterial({ color: prev.color, side: prev.side, toneMapped: false })
        prev.dispose()
      }
    })
    return { ...gear, local }
  }, [w, h, head, modifier, grid, cloth, layer])
  useEffect(() => () => model.dispose(), [model])
  useFrame(() => {
    const p = model.rig.parent
    if (!p) return
    p.updateWorldMatrix(true, false)
    model.local.multiplyMatrices(toDocument, p.matrixWorld)
    model.rig.matrix.copy(model.local).invert()
    model.rig.matrixWorldNeedsUpdate = true
    model.update(model.local, o, true, ground, active)
  })
  return <primitive object={model.rig} dispose={null} />
}
