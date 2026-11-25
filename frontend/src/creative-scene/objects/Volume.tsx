import { useLayoutEffect, useMemo, useRef } from 'react'
import { useThree } from '@react-three/fiber'
import { BoxGeometry, BufferGeometry, EdgesGeometry, Float32BufferAttribute, type Group } from 'three'
import type { SceneObject } from '../api.ts'
import { ASIDE_LAYER } from '../render/sceneRenderer.ts'
import type { Volume as Medium } from '../render/volumes/medium.ts'
import { volumeObjects } from '../render/volumes/state.ts'
import { volumeDefaults } from '../state/apply.ts'
import { pickLinesRaycast } from './pickLines.ts'

// A volume object (W5, data: 体积物件; scene-volumes design「登记与出图」「编辑与
// 拾取」): its medium is drawn by the lit looks' volume pass (render/volumes/),
// not here. Here it registers its document-space group and fields on the
// scene, which the pass reads live, and in the viewport draws its bounds as
// lines on the aside layer, picked within a few screen pixels of a line so a
// volume filling a room does not take the clicks meant for what is in it.

const boxEdges = new EdgesGeometry(new BoxGeometry(1, 1, 1))

/** Three great circles of the unit sphere (diameter 1). */
const sphereRings = (() => {
  const n = 64
  const points: number[] = []
  for (const axis of [0, 1, 2]) {
    for (let i = 0; i < n; i++) {
      for (const k of [i, i + 1]) {
        const a = (k / n) * Math.PI * 2
        const c = 0.5 * Math.cos(a)
        const s = 0.5 * Math.sin(a)
        points.push(...(axis === 0 ? [c, s, 0] : axis === 1 ? [0, c, s] : [c, 0, s]))
      }
    }
  }
  const g = new BufferGeometry()
  g.setAttribute('position', new Float32BufferAttribute(points, 3))
  return g
})()

type Props = { id: string; volume: NonNullable<SceneObject['volume']>; rank: number; edge: string | null; helpers: boolean }

export function Volume({ id, volume, rank, edge, helpers }: Props) {
  const scene = useThree((s) => s.scene)
  const invalidate = useThree((s) => s.invalidate)
  const group = useRef<Group>(null)
  const medium = useMemo<Medium>(() => ({ ...volumeDefaults, ...volume }), [volume])
  useLayoutEffect(() => {
    const object = group.current
    if (!object) return
    const registry = volumeObjects(scene)
    const entry = { object, volume: medium, rank }
    registry.set(id, entry)
    invalidate()
    return () => {
      if (registry.get(id) === entry) registry.delete(id)
      invalidate()
    }
  }, [scene, id, medium, rank, invalidate])
  return (
    <group ref={group}>
      {helpers && (
        <lineSegments layers={ASIDE_LAYER} geometry={medium.shape === 'sphere' ? sphereRings : boxEdges} raycast={pickLinesRaycast}>
          <lineBasicMaterial color={edge ?? '#7a8796'} />
        </lineSegments>
      )}
    </group>
  )
}
