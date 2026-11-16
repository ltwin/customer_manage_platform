import { Matrix3, Quaternion, Vector3, type Matrix4, type Object3D } from 'three'
import { humanBones, isHumanBone, standardParent } from './bones.ts'
import type { Posable, Posing } from './pose.ts'
import { quatIn } from './retarget.ts'

// The way back from a bone's new rotation to what the scene stores
// (scene-pose-mode design「FK」「反向换算」). Everything here is in the model
// root's space, as rig/retarget.ts is: a turn made in the world comes in
// through the instance root's world matrix (axisInRoot), so an instance
// turned, under a turned group or scaled unevenly turns its bones as drawn.
//
// A standard bone, from the forward rule W = F · G(b) · F⁻¹ · T(n):
//   G′(b) = F⁻¹ · W′ · T(n)⁻¹ · F,  q_b′ = G(parent)⁻¹ · G′(b),  p_b′ = r_b⁻¹ · q_b′.
// A node key, after the node's rest rotation:
//   rotation′ = rest⁻¹ · (parent in root⁻¹ · W′).
// Bones go parents first, each child reading its parent as already turned,
// so a parent and child turned together keep the child where it is on the
// parent, as Blender does.

/** What a bone edit starts from, taken before anything moves: the drawn pose's q_b and each node's local rotation, and each bone's rotation in root space. */
export type EditStart = {
  q: ReadonlyMap<string, Quaternion> | null
  locals: ReadonlyMap<Object3D, Quaternion>
  inRoot: ReadonlyMap<string, Quaternion>
}

/** The node a pose key names on p, or undefined. */
export function nodeOf(p: Posable, key: string): Object3D | undefined {
  if (key.startsWith('node:')) return p.instance.nodes.get(Number(key.slice(5)))
  return p.mapping[key]
}

/** The start of an edit of keys on p, posed in posing; p must stand in that pose now. */
export function editStart(p: Posable, posing: Posing | null, keys: readonly string[]): EditStart {
  const q = p.prepared ? new Map(humanBones.map((b) => [b, (posing?.bones?.[b] ?? p.prepared!.restQ.get(b)!).clone()])) : null
  const locals = new Map([...p.instance.nodes.values()].map((o) => [o, o.quaternion.clone()]))
  const inRoot = new Map(keys.flatMap((k) => {
    const n = nodeOf(p, k)
    return n ? [[k, quatIn(p.instance.root, n)] as const] : []
  }))
  return { q, locals, inRoot }
}

/** A world-space rotation axis in the root's space: an axis goes as a normal does, by the transpose of the root's linear part. */
export function axisInRoot(rootWorld: Matrix4, axis: Vector3): Vector3 {
  return axis.clone().applyMatrix3(new Matrix3().setFromMatrix4(rootWorld).transpose()).normalize()
}

/** A rotation as stored: [x, y, z, w], normalized. */
const stored = (q: Quaternion) => q.clone().normalize().toArray() as number[]

/**
 * The stored rotations of the bones turned to W′ (root space), parents
 * first in order; the other bones keep theirs.
 */
export function storedRotations(p: Posable, start: EditStart, order: readonly string[], turned: ReadonlyMap<string, Quaternion>): Record<string, number[]> {
  const out: Record<string, number[]> = {}
  const q = start.q && new Map([...start.q].map(([b, x]) => [b, x.clone()]))
  const g = (b: string | null): Quaternion => {
    let acc = new Quaternion()
    const chain: string[] = []
    for (let a = b; a; a = standardParent.get(a) ?? null) chain.unshift(a)
    for (const a of chain) acc = acc.multiply(q!.get(a)!)
    return acc
  }
  const locals = new Map(start.locals)
  const rootOf = (o: Object3D | null): Quaternion => {
    if (!o || o === p.instance.root) return new Quaternion()
    return rootOf(o.parent).multiply(locals.get(o) ?? o.quaternion)
  }
  for (const key of order) {
    const w = turned.get(key)
    const n = nodeOf(p, key)
    if (!w || !n) continue
    if (isHumanBone(key) && p.prepared && q) {
      const { facing, tPose, restQ } = p.prepared
      const facingInv = facing.clone().invert()
      const gb = facingInv.clone().multiply(w).multiply(tPose.get(key)!.clone().invert()).multiply(facing)
      const qb = g(standardParent.get(key) ?? null).invert().multiply(gb)
      q.set(key, qb)
      out[key] = stored(restQ.get(key)!.clone().invert().multiply(qb))
      // The node now stands as the standard bone puts it, for node keys below it.
      locals.set(n, rootOf(n.parent).invert().multiply(w))
    } else {
      const local = rootOf(n.parent).invert().multiply(w)
      locals.set(n, local)
      out[key] = stored(p.rest.get(n)!.quaternion.clone().invert().multiply(local))
    }
  }
  return out
}
