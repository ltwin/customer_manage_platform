import { useMemo, useEffect } from 'react'
import { CanvasTexture, DoubleSide, SRGBColorSpace } from 'three'
import type { SceneObject } from '../../creative-scene/api.ts'
import { elementGeometry } from './geometry.ts'
import type { ElementImage, Entry } from './document.ts'
import type { Volume } from './subject/types.ts'
import { linkedVolume, volumeGeometry } from './subject/volume.ts'
import { meshGeometry } from './proxy/geometry.ts'
import type { Rig } from './proxy/model.ts'
import { EdgeLines } from '../../creative-scene/objects/EdgeLines.tsx'

// The same object-local surface is used by the native camera, free view,
// pointer picking, the lighting pass and the layer export.
export function ElementMesh({
  object,
  image,
  edge,
  wire,
  shape,
  rig,
}: {
  rig?: Rig
  shape?: Volume
  object: SceneObject
  image: ElementImage
  edge: string | null
  wire: boolean
}) {
  const geometry = useMemo(() => elementGeometry(object, image), [object, image])
  const volume = useMemo(
    () => (rig ? meshGeometry(object, image, rig) : shape && volumeGeometry(object, image, shape).clone()),
    [object, image, shape, rig],
  )
  useEffect(() => () => volume?.dispose(), [volume])
  const map = useMemo(() => {
    const value = new CanvasTexture(image.pixels)
    value.colorSpace = SRGBColorSpace
    return value
  }, [image.pixels])
  useEffect(() => () => geometry.dispose(), [geometry])
  useEffect(() => () => map.dispose(), [map])
  return (
    <>
      <mesh geometry={geometry} castShadow={false} receiveShadow={false}>
        <meshBasicMaterial
          map={map}
          side={DoubleSide}
          alphaTest={0.005}
          transparent
          wireframe={wire}
          forceSinglePass
        />
        {edge && <EdgeLines threshold={20} lineWidth={2} color={edge} />}
      </mesh>
      {volume && (
        <mesh geometry={volume} raycast={() => {}}>
          <meshNormalMaterial transparent opacity={wire ? 0.68 : 0.42} depthWrite={false} />
        </mesh>
      )}
    </>
  )
}

export function FittedMesh({
  object,
  owner,
  image,
  shape,
  dims,
  selected,
  wire,
}: {
  object: SceneObject
  owner: SceneObject
  image: ElementImage
  shape: Volume
  dims: NonNullable<Entry['fittedProxy']>
  selected: boolean
  wire: boolean
}) {
  const geometry = useMemo(
    () => linkedVolume(object, owner, image, shape, dims),
    [object, owner, image, shape, dims],
  )
  useEffect(() => () => geometry.dispose(), [geometry])
  return (
    <mesh geometry={geometry} castShadow={false} receiveShadow={false}>
      <meshNormalMaterial transparent opacity={selected ? 0.9 : 0.56} wireframe={wire} depthWrite={false} />
    </mesh>
  )
}
