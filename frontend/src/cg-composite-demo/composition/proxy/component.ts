import { Matrix4, Vector3, type BufferGeometry } from 'three'
import type { SceneObject, SceneTransform } from '../../../creative-scene/api.ts'
import { localMatrix } from '../../../creative-scene/state/world.ts'
import type { Entry, ElementImage } from '../document.ts'
import { elementGeometry } from '../geometry.ts'
import { buildMesh } from './geometry.ts'
import { binding } from './placement.ts'
import type { Part, Rig } from './model.ts'
import { setRig, checkPart } from './edit.ts'
import { mappedPoints } from './match.ts'

export const componentID = (owner: string, part: Part, i: number) => 'proxy:' + owner + ':' + (part.id ?? i)
export const componentName = (part: Part) => part.name ?? part.asset.label.replace(/\.glb$/i, '')
export function partMesh(o: SceneObject, image: ElementImage, rig: Rig, part: Part) {
  const card = elementGeometry(o, image)
  try {
    return buildMesh(image, { ...rig, parts: [part] }, card)
  } finally {
    card.dispose()
  }
}
type Rest = { pivot: Vector3; support: { anchor: number; seated: boolean } }
const rests = new WeakMap<Part, { image: ElementImage; object: SceneObject; rig: Rig; rest: Rest }>()
export function componentOrigin(o: SceneObject, image: ElementImage, rig: Rig, p: Part, g?: BufferGeometry) {
  const hit = rests.get(p)
  if (hit?.object === o && hit.image === image && hit.rig === rig) return hit.rest
  const mesh = g ?? partMesh(o, image, rig, p)
  const rest = { pivot: mesh.boundingBox!.getCenter(new Vector3()), support: mesh.userData.support }
  rests.set(p, { object: o, image, rig, rest })
  if (!g) mesh.dispose()
  return rest
}
// The named selectable node lives INSIDE docToView. Its local transform is
// already expressed in document axes. Never commit it to the parent object.
export function movedEntry(entry: Entry, owner: SceneObject, t: SceneTransform & { id: string }): Entry {
  const image = entry.image,
    rig = entry.subject?.rig
  if (!image || !rig) throw Error('代理已移除')
  const parts = rig.parts.slice()
  const index = parts.findIndex((p, i) => componentID(owner.id, p, i) === t.id)
  const p = parts[index]
  checkPart(p)
  if (
    !p.enabled ||
    t.scale.some((x) => !(x > 0)) ||
    ![...t.position, ...t.rotation, ...t.scale].every(Number.isFinite)
  )
    throw Error('变换无效')
  const { pivot, support } = componentOrigin(owner, image, rig, p)
  const m = localMatrix(t).multiply(new Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z))
  if (p.placement && !p.pins.length) m.multiply(new Matrix4().fromArray(p.placement.matrix))
  const card = elementGeometry(owner, image)
  try {
    const placement = binding(card, image.bounds, rig.eye, support, m)
    placement.prior = p.pins.length ? { placement: p.placement, pins: p.pins } : p.placement?.prior
    if (placement.prior?.placement) placement.seated = false
    placement.originalSeat = p.placement?.originalSeat ?? !!p.seatFrom
    const base = p.seatFrom ?? p
    parts[index] = { ...p, placement, pins: [], seatFrom: base }
    mappedPoints(parts[index], image.bounds)
    return setRig(entry, { parts })
  } finally {
    card.dispose()
  }
}
export function resetPlacement(p: Part): Part {
  const stage = p.placement
  if (!stage) return p
  const before = stage.prior
  return {
    ...p,
    placement: before?.placement,
    pins: [...(before?.pins ?? []), ...p.pins],
    seatFrom: before?.placement || stage.originalSeat ? p.seatFrom : undefined,
  }
}
export function removePart(e: Entry, i: number) {
  const s = e.subject!,
    rig = s.rig!
  checkPart(rig.parts[i])
  const parts = rig.parts.filter((_, j) => i !== j)
  if (!parts.length)
    return {
      ...e,
      subject: {
        ...s,
        rig: undefined,
        proxyMode: s.proxyMode === 'mesh' ? s.beforeModel : s.proxyMode,
        beforeModel: undefined,
        blendBySource: undefined,
      },
    }
  if (!parts.some((p) => p.enabled)) parts[0] = { ...parts[0], enabled: true }
  return setRig(e, { parts })
}
export function duplicatePart(e: Entry, i: number) {
  const rig = e.subject!.rig!,
    p = rig.parts[i]
  return setRig(e, {
    parts: [
      ...rig.parts,
      { ...p, id: crypto.randomUUID(), name: componentName(p) + ' 副本', locked: false, enabled: true },
    ],
  })
}
