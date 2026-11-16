import type { ObjectUpdate, SceneObject } from "../api.ts";

// data: 场景文档「姿态」, the stored form: the editor's copy of the server's
// normalizePose and mergePose (backend/internal/creativescene/pose.go), so
// the local projection is the snapshot the server writes.

export type Pose = NonNullable<SceneObject["pose"]>;
export type BonePose = Pose[string];
export type PosePatch = NonNullable<ObjectUpdate["pose"]>;

export const restRotation: readonly number[] = [0, 0, 0, 1];
export const restPosition: readonly number[] = [0, 0, 0];

// Stored decimals: about 1e-4° and 0.01 mm.
const rotationScale = 1e6;
const positionScale = 1e5;

/** As Go's math.Round(x*scale)/scale: halves away from zero, and no −0. */
function rounded(v: readonly number[], scale: number): number[] {
  return v.map((x) => {
    const r = (Math.sign(x) * Math.round(Math.abs(x) * scale)) / scale;
    return r === 0 ? 0 : r;
  });
}

/** A bone key as stored: 6 decimals for a quaternion, already normalized, 5 for an offset; the sign kept. */
export const roundedKey = (v: readonly number[], position: boolean) =>
  rounded(v, position ? positionScale : rotationScale);

/**
 * q normalized and rounded to the stored decimals, the half with w > 0 or,
 * when w is 0, the first non-zero of x, y, z positive.
 */
export function canonicalQuaternion(q: readonly number[]): number[] {
  const n = Math.hypot(q[0], q[1], q[2], q[3]);
  const out = rounded(
    q.map((x) => x / n),
    rotationScale,
  );
  const first = [out[3], out[0], out[1], out[2]].find((c) => c !== 0);
  return first !== undefined && first < 0
    ? out.map((x) => (x === 0 ? 0 : -x))
    : out;
}

const atRest = (v: readonly number[], rest: readonly number[]) =>
  v.every((x, i) => x === rest[i]);

/** One bone's stored entry, or undefined when it is at rest. */
export function normalizeBone(b: BonePose | undefined): BonePose | undefined {
  if (!b) return undefined;
  const out: BonePose = {};
  if (b.rotation) {
    const q = canonicalQuaternion(b.rotation);
    if (!atRest(q, restRotation)) out.rotation = q;
  }
  if (b.position) {
    const v = rounded(b.position, positionScale);
    if (!atRest(v, restPosition)) out.position = v;
  }
  return out.rotation || out.position ? out : undefined;
}

/** A pose's one stored form, keys sorted as Go writes them; undefined when nothing is left. */
export function normalizePose(p: Pose | undefined): Pose | undefined {
  if (!p) return undefined;
  const out: Pose = {};
  for (const key of Object.keys(p).sort()) {
    const b = normalizeBone(p[key]);
    if (b) out[key] = b;
  }
  return Object.keys(out).length ? out : undefined;
}

/** p with patch merged in by bone and field, a null bone back at rest; p is not changed. */
export function mergePose(
  p: Pose | undefined,
  patch: PosePatch,
): Pose | undefined {
  const out: Pose = { ...p };
  for (const [key, b] of Object.entries(patch)) {
    if (b === null) {
      delete out[key];
      continue;
    }
    out[key] = {
      ...out[key],
      ...(b.rotation ? { rotation: b.rotation } : {}),
      ...(b.position ? { position: b.position } : {}),
    };
  }
  return normalizePose(out);
}

/** o with pose as its base pose, the field left out when there is none. */
export function withPose(o: SceneObject, pose: Pose | undefined): SceneObject {
  const { pose: _, ...rest } = o;
  return pose ? { ...rest, pose } : rest;
}
