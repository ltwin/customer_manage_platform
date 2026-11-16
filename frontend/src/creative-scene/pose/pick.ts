import { Vector3, type Object3D } from 'three'
import { humanBones, standardParent } from '../rig/bones.ts'
import type { Posable } from '../rig/pose.ts'

// The bones pose mode draws and picks (design「姿态模式：骨骼的显示与拾取」):
// a humanoid's mapped bones by standard name, any other skeleton's joints
// as node:<index>; constrained helpers are left out. Each runs from its node
// to its child on the chain, or half its parent's length on. Picking is in
// screen space, the nearest bone within 12 px.

/** A drawn bone: its pose key, the node at its head, the one at its tail (null: none), its parent's key. */
export type DrawnBone = { key: string; head: Object3D; tail: Object3D | null; parent: string | null }

/** A bone in world space, from head to tail. */
export type BoneSegment = { key: string; head: Vector3; tail: Vector3 }

const drawn = new WeakMap<Posable, readonly DrawnBone[]>()

/** The bones of p, parents first; worked out once per instance. */
export function bonesOf(p: Posable): readonly DrawnBone[] {
  const hit = drawn.get(p)
  if (hit) return hit
  const out = p.prepared ? humanoidBones(p) : nodeBones(p)
  drawn.set(p, out)
  return out
}

/** The nearest mapped ancestor of standard bone b along the standard chain. */
function mappedAncestor(p: Posable, b: string): string | null {
  for (let a = standardParent.get(b) ?? null; a; a = standardParent.get(a) ?? null) if (p.mapping[a]) return a
  return null
}

function humanoidBones(p: Posable): DrawnBone[] {
  const mapped = humanBones.filter((b) => p.mapping[b] && !p.constrained.has(nodeIndex(p, p.mapping[b]!)))
  const childOf = (b: string): string | null => {
    // The eyes and jaw hang off the head: it points on as the neck does.
    if (b === 'head') return null
    const side = b.startsWith('left') ? 'left' : 'right'
    if (b.endsWith('Hand')) return ['MiddleProximal', 'RingProximal', 'IndexProximal', 'LittleProximal'].map((f) => side + f).find((c) => p.mapping[c]) ?? null
    return mapped.find((c) => mappedAncestor(p, c) === b) ?? null
  }
  return mapped.map((b) => {
    const tail = childOf(b)
    return { key: b, head: p.mapping[b]!, tail: tail ? p.mapping[tail]! : null, parent: mappedAncestor(p, b) }
  })
}

function nodeIndex(p: Posable, o: Object3D): number {
  for (const [i, n] of p.instance.nodes) if (n === o) return i
  return -1
}

function nodeBones(p: Posable): DrawnBone[] {
  const joints = p.skeleton.joints.filter((j) => p.instance.nodes.has(j.node) && !p.constrained.has(j.node))
  const kept = new Set(joints.map((j) => j.node))
  // Parents first, as the summary need not list them so.
  const depth = (n: number | null): number => (n === null ? 0 : 1 + depth(p.skeleton.joints.find((j) => j.node === n)?.parent ?? null))
  return [...joints]
    .sort((a, b) => depth(a.node) - depth(b.node) || a.node - b.node)
    .map((j) => {
      const child = joints.find((c) => c.parent === j.node)
      return {
        key: `node:${j.node}`,
        head: p.instance.nodes.get(j.node)!,
        tail: child ? p.instance.nodes.get(child.node)! : null,
        parent: j.parent !== null && kept.has(j.parent) ? `node:${j.parent}` : null,
      }
    })
}

/** Where the bones stand now, world space; the instance's world matrices must be up to date. */
export function boneSegments(bones: readonly DrawnBone[]): BoneSegment[] {
  const byKey = new Map<string, BoneSegment>()
  const out: BoneSegment[] = []
  for (const b of bones) {
    const head = b.head.getWorldPosition(new Vector3())
    let tail: Vector3
    if (b.tail) tail = b.tail.getWorldPosition(new Vector3())
    else {
      const parent = b.parent ? byKey.get(b.parent) : undefined
      // Half the parent's length on along it; a bone alone, 0.1 m along its node's Y, glTF's bone axis.
      tail = parent
        ? head.clone().addScaledVector(parent.tail.clone().sub(parent.head), 0.5)
        : head.clone().add(new Vector3(0, 1, 0).transformDirection(b.head.matrixWorld).multiplyScalar(0.1))
    }
    const s = { key: b.key, head, tail }
    byKey.set(b.key, s)
    out.push(s)
  }
  return out
}

type Point = { x: number; y: number }

/** Within this distance of a bone on screen, px, a click picks it. */
export const pickRadius = 12

function toSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const len2 = dx * dx + dy * dy
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2))
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy))
}

/** The bone nearest the pointer on screen within pickRadius, or null. */
export function pickBone(bones: readonly { key: string; head: Point; tail: Point }[], pointer: Point): string | null {
  let best: string | null = null
  let distance = pickRadius
  for (const b of bones) {
    const d = toSegment(pointer, b.head, b.tail)
    if (d <= distance) {
      best = b.key
      distance = d
    }
  }
  return best
}
