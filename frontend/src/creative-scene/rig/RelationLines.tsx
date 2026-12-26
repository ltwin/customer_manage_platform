import { useEffect, useMemo } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { BufferAttribute, BufferGeometry, Color, LineBasicMaterial, LineSegments, Vector3 } from 'three'
import { OVERLAY_LAYER } from '../render/sceneRenderer.ts'
import { shownPosables } from './pose.ts'
import { nodeOf } from './poseEdit.ts'
import { relationEdges, type Relations, type Edge } from './relations.ts'

const boneColor = new Color('#f2b55d')
const ikColor = new Color('#69b7fe')
const parentColor = new Color('#a5a5b2')
const dashes = 96

/** Draw above the workbench with the view gizmos. Resolve the actual view
 * nodes on every redraw, including while a drag has not been committed. */
export function RelationLines({
  relations,
  active,
  bone,
  cameraID,
}: {
  relations: Relations
  active: string
  bone?: string
  cameraID: string | null
}) {
  const edges = useMemo(
    () => relationEdges(relations, active, bone).filter((e) => e.child !== cameraID && e.parent !== cameraID),
    [relations, active, bone, cameraID],
  )
  return edges.length ? <Lines edges={edges} /> : null
}

function Lines({ edges }: { edges: Edge[] }) {
  const invalidate = useThree((s) => s.invalidate)
  const count = edges.length
  const bundle = useMemo(() => {
    const geometry = new BufferGeometry()
    const capacity = count * dashes * 2
    const position = new BufferAttribute(new Float32Array(capacity * 3), 3)
    const color = new BufferAttribute(new Float32Array(capacity * 3), 3)
    geometry.setAttribute('position', position)
    geometry.setAttribute('color', color)
    const material = new LineBasicMaterial({
      vertexColors: true,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      opacity: 0.92,
    })
    const line = new LineSegments(geometry, material)
    line.layers.set(OVERLAY_LAYER)
    line.frustumCulled = false
    line.raycast = () => {}
    return { geometry, material, line, position, color, a: new Vector3(), b: new Vector3(), c: new Vector3() }
  }, [count])
  useEffect(() => {
    invalidate()
  }, [edges, invalidate])
  useEffect(
    () => () => {
      bundle.geometry.dispose()
      bundle.material.dispose()
    },
    [bundle],
  )
  useFrame(({ scene, camera, size }) => {
    let index = 0
    const { a, b, c, position, color, geometry } = bundle
    const poses = shownPosables.getState()
    for (const edge of edges) {
      const rig = poses[edge.parent]
      const parent = scene.getObjectByName(edge.parent)
      const from = edge.bone ? rig && nodeOf(rig, edge.bone) : parent
      const to = scene.getObjectByName(edge.child)
      if (!from || !to || !to.visible || !parent?.visible) continue
      from.getWorldPosition(a)
      to.getWorldPosition(b)
      const tint = edge.ik ? ikColor : edge.bone ? boneColor : parentColor
      c.copy(a).project(camera)
      const x = c.x,
        y = c.y
      c.copy(b).project(camera)
      const pixels = Math.hypot((c.x - x) * size.width, (c.y - y) * size.height) / 2
      if (!Number.isFinite(pixels) || pixels < 1) continue
      const n = Math.min(dashes, Math.max(1, Math.ceil(pixels / 7)))
      for (let j = 0; j < n; j++) {
        for (let k = 0; k < 2; k++) {
          c.copy(a).lerp(b, (j + k * 0.58) / n)
          position.setXYZ(index, c.x, c.y, c.z)
          color.setXYZ(index, tint.r, tint.g, tint.b)
          index++
        }
      }
    }
    geometry.setDrawRange(0, index)
    position.needsUpdate = true
    color.needsUpdate = true
  })
  return <primitive object={bundle.line} />
}
