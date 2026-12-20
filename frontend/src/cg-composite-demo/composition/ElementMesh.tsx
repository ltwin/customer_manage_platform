import { useMemo, useEffect } from 'react'
import { componentID, componentOrigin, partMesh } from './proxy/component.ts'
import type { CompositionTools } from './useComposition.ts'
import type { Part } from './proxy/model.ts'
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
  edit,
  reference,
  xray,
}: {
  edit?: CompositionTools
  reference?: boolean
  xray?: boolean
  rig?: Rig
  shape?: Volume
  object: SceneObject
  image: ElementImage
  edge: string | null
  wire: boolean
}) {
  const geometry = useMemo(() => elementGeometry(object, image), [object, image])
  const editing = !!edit
  const volume = useMemo(
    () =>
      editing
        ? undefined
        : rig
          ? meshGeometry(object, image, rig)
          : shape && volumeGeometry(object, image, shape).clone(),
    [object, image, shape, rig, editing],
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
      {((!rig && !volume) || reference) && (
        <mesh geometry={geometry} castShadow={false} receiveShadow={false}>
          <meshBasicMaterial
            opacity={rig || volume?.boundingBox ? 0.35 : 1}
            depthWrite={!rig && !volume}
            map={map}
            side={DoubleSide}
            alphaTest={0.005}
            transparent
            wireframe={wire}
            forceSinglePass
          />
          {edge && <EdgeLines threshold={20} lineWidth={2} color={edge} />}
        </mesh>
      )}
      {edit &&
        rig?.parts.map(
          (p, i) =>
            p.enabled &&
            (!edit.isolate || i === edit.partIndex) && (
              <Piece
                key={(p.id ?? i) + ':' + edit.componentRevision}
                o={object}
                image={image}
                rig={rig}
                part={p}
                index={i}
                active={i === edit.partIndex}
                wire={wire}
                xray={!!xray}
              />
            ),
        )}
      {volume && (
        <mesh geometry={volume}>
          <meshStandardMaterial
            color="#aebbc6"
            roughness={0.75}
            transparent={xray}
            opacity={xray ? 0.42 : 1}
            wireframe={wire}
            depthWrite={!xray}
            side={DoubleSide}
          />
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
      <meshStandardMaterial color={selected ? '#97d3e4' : '#aebbc6'} wireframe={wire} side={DoubleSide} />
    </mesh>
  )
}

function Piece({
  o,
  image,
  rig,
  part,
  index,
  wire,
  active,
  xray,
}: {
  o: SceneObject
  image: ElementImage
  rig: Rig
  part: Part
  index: number
  wire: boolean
  active: boolean
  xray: boolean
}) {
  const { mesh, pivot } = useMemo(() => {
    const mesh = partMesh(o, image, rig, part)
    const { pivot } = componentOrigin(o, image, rig, part, mesh)
    mesh.translate(-pivot.x, -pivot.y, -pivot.z)
    return { mesh, pivot: pivot.toArray() }
  }, [o, image, rig, part])
  useEffect(() => () => mesh.dispose(), [mesh])
  const id = componentID(o.id, part, index)
  return (
    <mesh
      key={mesh.uuid}
      geometry={mesh}
      name={id}
      position={pivot}
      userData={{ objectID: id, component: index }}
    >
      <meshStandardMaterial
        color={active ? '#8dcade' : '#b2bac2'}
        emissive={active ? '#17303b' : '#101214'}
        roughness={0.68}
        metalness={0}
        transparent={xray}
        opacity={xray ? 0.46 : 1}
        wireframe={wire}
        depthWrite={!xray}
        side={DoubleSide}
      />
    </mesh>
  )
}
