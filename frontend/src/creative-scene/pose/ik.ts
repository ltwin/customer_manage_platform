import { Matrix3, Matrix4, Quaternion, Vector3 } from 'three'
import type { Evaluation, Target } from '../transform/modal.ts'
import type { Posable, Posing } from '../rig/pose.ts'
import { editStart, storedRotations, type EditStart } from '../rig/poseEdit.ts'
import { inRoot, quatIn } from '../rig/retarget.ts'

// G in pose mode (design「四肢 IK」): a hand or foot drags its limb, Blender's
// Auto IK with a chain of two; the hips move. Both go through the instance
// root as FK does: the limb is solved in the root's space, where the bones
// are rigid however the instance is turned or scaled, and the hips' move
// comes in by the inverse of the root's linear part.

/** Each end the IK drags, and the two bones it turns, upper first. */
export const ikChains: Readonly<Record<string, readonly [string, string]>> = {
  leftHand: ['leftUpperArm', 'leftLowerArm'],
  rightHand: ['rightUpperArm', 'rightLowerArm'],
  leftFoot: ['leftUpperLeg', 'leftLowerLeg'],
  rightFoot: ['rightUpperLeg', 'rightLowerLeg'],
}

/** A limb when the drag starts: shoulder (hip), elbow (knee), wrist (ankle), its two lengths and its bend plane's normal. */
export type TwoBone = { root: Vector3; mid: Vector3; end: Vector3; upper: number; lower: number; normal: Vector3 }

/** Some unit vector across v. */
const across = (v: Vector3) => new Vector3(Math.abs(v.x) < 0.9 ? 1 : 0, Math.abs(v.x) < 0.9 ? 0 : 1, 0).cross(v).normalize()

/** v's part across the unit vector d, normalized; null when there is none. */
function acrossOf(v: Vector3, d: Vector3): Vector3 | null {
  const out = v.clone().addScaledVector(d, -v.dot(d))
  return out.length() < 1e-6 ? null : out.normalize()
}

/**
 * The limb from root through mid to end. Its bend plane is fixed here for
 * the whole drag; a straight limb takes fallback (the upper bone's local X)
 * for the plane's normal.
 */
export function twoBone(root: Vector3, mid: Vector3, end: Vector3, fallback: Vector3): TwoBone {
  const u = mid.clone().sub(root)
  const v = end.clone().sub(mid)
  const bend = u.clone().cross(v)
  const dir = u.clone().normalize()
  const normal = bend.length() >= 1e-6 ? bend.normalize() : (acrossOf(fallback, dir) ?? across(dir))
  return { root: root.clone(), mid: mid.clone(), end: end.clone(), upper: u.length(), lower: v.length(), normal }
}

/** The rotation that takes the frame (x, n) to (x′, n′). */
function frameTurn(x: Vector3, n: Vector3, x2: Vector3, n2: Vector3): Quaternion {
  const basis = (a: Vector3, b: Vector3) => {
    const xa = a.clone().normalize()
    // Nearly straight, the normal is only nearly across: square it up.
    const nb = acrossOf(b, xa) ?? across(xa)
    return new Matrix4().makeBasis(xa, nb, xa.clone().cross(nb))
  }
  const from = basis(x, n)
  return new Quaternion().setFromRotationMatrix(basis(x2, n2).multiply(from.transpose()))
}

/**
 * The two-bone solution for the end at target: the turns of the upper and
 * lower bones (to put on their rotations in the limb's space) and where the
 * mid and end joints land. Out of reach the limb stretches toward the
 * target, just short of straight so it never flips; the bend plane normal is
 * swing-transported from the initial reach direction to the target direction
 * so crossing ±c.normal stays smooth instead of flipping 180°.
 */
export function solveTwoBone(c: TwoBone, target: Vector3, poleDir?: Vector3): { upper: Quaternion; lower: Quaternion; mid: Vector3; end: Vector3 } {
  const a = c.upper
  const b = c.lower
  const span0 = c.end.clone().sub(c.root)
  const dir0 = span0.length() > 1e-6 ? span0.normalize() : c.mid.clone().sub(c.root).normalize()
  const toTarget = target.clone().sub(c.root)
  const reach = toTarget.length()
  // The target on the shoulder points nowhere: keep the way the limb pointed.
  const dir = reach > 1e-9 ? toTarget.divideScalar(reach) : dir0.clone()
  const d = Math.min(Math.max(reach, Math.abs(a - b) + 1e-4), a + b - 1e-4)
  // Explicit poleDir places the mid joint in the poleDir half-space (dir × normal = side);
  // otherwise swing-transport c.normal from dir0 to dir so interactive drags stay smooth.
  const poleSide = poleDir ? acrossOf(poleDir, dir) : null
  let normal: Vector3
  if (poleSide) {
    normal = poleSide.clone().cross(dir).normalize()
  } else if (dir0.dot(dir) > -1 + 1e-6) {
    const transported = c.normal.clone().applyQuaternion(new Quaternion().setFromUnitVectors(dir0, dir))
    normal = acrossOf(transported, dir) ?? across(dir)
  } else {
    normal = acrossOf(c.normal, dir) ?? across(dir)
  }
  const side = dir.clone().cross(normal)
  const cos = Math.min(1, Math.max(-1, (a * a + d * d - b * b) / (2 * a * d)))
  const sin = Math.sqrt(1 - cos * cos)
  const mid = c.root.clone().addScaledVector(dir, a * cos).addScaledVector(side, a * sin)
  const end = c.root.clone().addScaledVector(dir, d)
  return {
    upper: frameTurn(c.mid.clone().sub(c.root), c.normal, mid.clone().sub(c.root), normal),
    lower: frameTurn(c.end.clone().sub(c.mid), c.normal, end.clone().sub(mid), normal),
    mid,
    end,
  }
}

const positionIn = (p: Posable, key: string) => new Vector3().setFromMatrixPosition(inRoot(p.instance.root, p.mapping[key]!))

/** An IK drag under way: its instance, the end dragged, the two bones it turns, the limb in root space. */
export type IKEdit = { objectID: string; posable: Posable; end: string; keys: readonly [string, string]; start: EditStart; limb: TwoBone; endWorld: Vector3; rootInverse: Matrix4 }

/** The IK drag of end on p, posed in posing, and the modal's target (the end, in world space); null when p's limb is not all there. */
export function beginIK(objectID: string, p: Posable, posing: Posing | null, end: string): { edit: IKEdit; targets: Target[] } | null {
  const keys = ikChains[end]
  if (!p.prepared || !keys || ![...keys, end].every((k) => p.mapping[k])) return null
  const root = p.instance.root
  root.updateWorldMatrix(true, true)
  const node = p.mapping[end]!
  const fallback = new Vector3(1, 0, 0).applyQuaternion(quatIn(root, p.mapping[keys[0]]!))
  const limb = twoBone(positionIn(p, keys[0]), positionIn(p, keys[1]), positionIn(p, end), fallback)
  return {
    edit: { objectID, posable: p, end, keys, start: editStart(p, posing, keys), limb, endWorld: node.getWorldPosition(new Vector3()), rootInverse: root.matrixWorld.clone().invert() },
    targets: [{ id: end, world: node.matrixWorld.clone(), parentWorld: new Matrix4() }],
  }
}

/** The stored rotations of the limb's two bones for the modal's move of the end. */
export function ikValues(edit: IKEdit, e: Evaluation): Record<string, number[]> {
  const move = e.moves?.[0] ?? new Vector3()
  const target = edit.endWorld.clone().add(move).applyMatrix4(edit.rootInverse)
  const s = solveTwoBone(edit.limb, target)
  const [upper, lower] = edit.keys
  const turned = new Map([
    [upper, s.upper.clone().multiply(edit.start.inRoot.get(upper)!)],
    [lower, s.lower.clone().multiply(edit.start.inRoot.get(lower)!)],
  ])
  return storedRotations(edit.posable, edit.start, edit.keys, turned)
}

/** A hips move under way: its instance, the offset it starts from (standard space), and what takes a world move to standard space. */
export type HipsEdit = { objectID: string; posable: Posable; offset: Vector3; toStandard: Matrix3 }

/** The hips move on p, posed in posing, and the modal's target (the hips, in world space); null when p is no humanoid. */
export function beginHips(objectID: string, p: Posable, posing: Posing | null): { edit: HipsEdit; targets: Target[] } | null {
  const node = p.mapping.hips
  if (!p.prepared || !node) return null
  const root = p.instance.root
  root.updateWorldMatrix(true, true)
  // p = F⁻¹ · L⁻¹ · Δ: the world move into root space by the inverse of the root's linear part (its scale per axis too), then out of the model's facing.
  const facing = new Matrix3().setFromMatrix4(new Matrix4().makeRotationFromQuaternion(p.prepared.facing.clone().invert()))
  const toStandard = facing.multiply(new Matrix3().setFromMatrix4(root.matrixWorld).invert())
  return {
    edit: { objectID, posable: p, offset: posing?.hips?.clone() ?? new Vector3(), toStandard },
    targets: [{ id: 'hips', world: node.matrixWorld.clone(), parentWorld: new Matrix4() }],
  }
}

/** The stored hips offset for the modal's move. */
export function hipsValue(edit: HipsEdit, e: Evaluation): number[] {
  const move = e.moves?.[0] ?? new Vector3()
  return edit.offset.clone().add(move.clone().applyMatrix3(edit.toStandard)).toArray()
}
