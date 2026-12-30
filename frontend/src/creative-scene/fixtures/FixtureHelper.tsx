import { useLayoutEffect, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import { Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, type Group } from 'three'
import type { SceneObject } from '../api.ts'
import { docToView } from '../space.ts'
import { createEquipment, equipmentSize } from './equipment.ts'
import { aperture, fitted } from './catalog.ts'

const toDocument = new Matrix4().makeRotationFromQuaternion(docToView).invert()

// Keep one housing per visited fixture. Detach it completely when switching
// views: invisible three.js objects can still intercept picks or affect bounds.
export function FixtureHelper({ o, world, ground, layer, active, shown }: {
  o: SceneObject
  world: (id: string | null) => Matrix4
  ground: number
  layer: number
  active: boolean
  shown: boolean
}) {
  const root = useRef<Group>(null)
  const cached = useRef<ReturnType<typeof createEquipment> | null>(null)
  const local = useRef(new Matrix4())
  const { width, height } = o.light ? aperture(o.light) : { width: 0, height: 0 }
  const { w, h } = o.light ? equipmentSize(width, height, world(o.id)) : { w: 0, h: 0 }
  const { head, modifier, grid, cloth } = fitted(o.light) ?? {}
  const camera = !!o.camera
  useLayoutEffect(() => () => {
    cached.current?.rig.removeFromParent()
    cached.current?.dispose()
    cached.current = null
  }, [w, h, head, modifier, grid, cloth, camera, layer])

  useLayoutEffect(() => {
    if (!shown || !root.current) return
    if (!cached.current) {
      const gear = createEquipment(o, w, h)
      gear.rig.name = camera ? 'camera-body' : 'light-fixture'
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
      cached.current = gear
    }
    const { rig } = cached.current
    root.current.add(rig)
    return () => { rig.removeFromParent() }
    // Only shape changes rebuild the housing. Aim, gel and power change per frame.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, w, h, head, modifier, grid, cloth, camera, layer])
  useFrame(() => {
    const gear = cached.current
    const p = gear?.rig.parent
    if (!shown || !gear || !p) return
    p.updateWorldMatrix(true, false)
    local.current.multiplyMatrices(toDocument, p.matrixWorld)
    gear.rig.matrix.copy(local.current).invert()
    gear.rig.matrixWorldNeedsUpdate = true
    gear.update(local.current, o, true, ground, active)
  })
  return shown ? <group ref={root} dispose={null} /> : null
}
