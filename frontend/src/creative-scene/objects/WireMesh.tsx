import { Mesh, type BufferGeometry } from 'three'
import { pickLinesRaycast, surfaceOnlyRaycast } from './pickLines.ts'
import { edgesOf, hiddenMaterial, wireColor } from './wireframe.ts'

/** Wireframe edges handle selection. The hidden mesh provides bounds and surfaces for placement. */
export function WireMesh({ geometry, edge, slot, raycast }: { geometry: BufferGeometry; edge: string | null; slot?: string | null; raycast?: Mesh['raycast'] }) {
  return (
    <mesh geometry={geometry} material={hiddenMaterial} raycast={surfaceOnlyRaycast(raycast ?? Mesh.prototype.raycast)} {...(slot ? { userData: { slot } } : {})}>
      <lineSegments geometry={edgesOf(geometry)} raycast={pickLinesRaycast}>
        <lineBasicMaterial color={edge ?? wireColor} />
      </lineSegments>
    </mesh>
  )
}
