import list from "./channels.gen.json" with { type: "json" };
import type { SceneObject } from "../api.ts";
import { cameraDefaults } from "../state/cameraDefaults.ts";
import { isHumanBone } from "../rig/bones.ts";
import {
  normalizeBoneField,
  restPosition,
  restRotation,
  type BonePose,
  type Pose,
} from "../pose/stored.ts";
import { boneName } from "../pose/names.ts";

// The keyframe channels (data: 场景时间线), generated from
// backend/internal/creativescene/channels.json; the server validates against
// the same file. A channel lives in the unit of the base field it keys.

export type Sample = "number" | "vector" | "quaternion" | "discrete";

export type ChannelSpec = {
  path: string;
  unit: "placement" | "content";
  camera_only: boolean;
  /** Set on bone channels: humanoid or skeleton. */
  rig?: "humanoid" | "skeleton";
  sample: Sample;
};

const rows = list as unknown as ChannelSpec[];

/** The fixed paths; bone channel rows are templates, resolved by channelOf. */
export const channelSpecs: readonly ChannelSpec[] = rows.filter((c) => !c.rig);

const byPath = new Map(channelSpecs.map((c) => [c.path, c]));
const templates = new Map(
  rows.filter((c) => c.rig).map((c) => [c.path, c]),
);

/** The bone and field of a bone channel's path: pose.<key>.rotation or pose.hips.position. */
export type BonePath = { key: string; position: boolean };

/** As Go's poseNode: node:<index>, the index without leading zeros. */
const nodeKey = /^node:(0|[1-9][0-9]{0,5})$/;

/** A pose key the server takes: a standard bone or node:<index>. */
export const validPoseKey = (key: string) =>
  isHumanBone(key) || nodeKey.test(key);

/** The bone a path keys, or undefined when it is not a bone channel's (Go's boneChannel). */
export function bonePath(path: string): BonePath | undefined {
  const [head, key, field, ...more] = path.split(".");
  if (head !== "pose" || more.length) return undefined;
  if (field === "position")
    return key === "hips" ? { key, position: true } : undefined;
  return field === "rotation" && validPoseKey(key)
    ? { key, position: false }
    : undefined;
}

/** The path of a bone's field. */
export const poseChannel = (key: string, position = false) =>
  `pose.${key}.${position ? "position" : "rotation"}`;

/** The spec of any channel path, bone channels included, whatever the object. */
function lookupChannel(path: string): ChannelSpec | undefined {
  const spec = byPath.get(path);
  if (spec) return spec;
  const bone = bonePath(path);
  if (!bone) return undefined;
  const row = templates.get(
    bone.position
      ? "pose.hips.position"
      : isHumanBone(bone.key)
        ? "pose.<bone>.rotation"
        : "pose.node:<index>.rotation",
  );
  return row && { ...row, path };
}

/** The spec of path on an object of kind, or undefined when it cannot be keyed there. */
export function channelOf(path: string, kind: string): ChannelSpec | undefined {
  const spec = lookupChannel(path);
  if (!spec || (spec.camera_only && kind !== "camera")) return undefined;
  return spec.rig && kind !== "model_instance" ? undefined : spec;
}

/** The paths an object of kind can key, in the list's order. */
export function channelPaths(kind: string): string[] {
  return channelSpecs
    .filter((c) => !c.camera_only || kind === "camera")
    .map((c) => c.path);
}

/**
 * The paths o can key or has: the fixed ones, then its bone channels and
 * the bones its pose holds, sorted.
 */
export function objectPaths(o: SceneObject): string[] {
  const bones = new Set(
    Object.keys(o.animation ?? {}).filter((p) => bonePath(p)),
  );
  for (const [key, b] of Object.entries(o.pose ?? {})) {
    if (b.rotation) bones.add(poseChannel(key));
    if (b.position) bones.add(poseChannel(key, true));
  }
  return [...channelPaths(o.kind), ...[...bones].sort()];
}

/** Whether path's channel lives in the content unit rather than the placement one. */
export const inContentUnit = (path: string) =>
  lookupChannel(path)?.unit === "content";

/** The unit holding path's channel on object id. */
export function channelUnit(id: string, path: string): string {
  return inContentUnit(path) ? `object:${id}:content` : `object:${id}`;
}

/** o's base value of path; undefined when o has no such field. */
export function baseValue(o: SceneObject, path: string): unknown {
  const [head, field] = path.split(".");
  switch (head) {
    case "transform":
      return o.transform[field as keyof SceneObject["transform"]];
    case "visible":
      return o.visible;
    case "pose": {
      const bone = bonePath(path);
      if (!bone) return undefined;
      const b = o.pose?.[bone.key];
      return bone.position
        ? (b?.position ?? restPosition)
        : (b?.rotation ?? restRotation);
    }
    case "camera":
      // A camera stores its fields complete; one just added here may not yet.
      return o.camera
        ? { ...cameraDefaults, ...o.camera }[
            field as keyof typeof cameraDefaults
          ]
        : undefined;
  }
  return undefined;
}

/** o with the base value of path replaced; o itself is not changed. */
export function withBaseValue(
  o: SceneObject,
  path: string,
  value: unknown,
): SceneObject {
  const [head, field] = path.split(".");
  switch (head) {
    case "transform":
      return { ...o, transform: { ...o.transform, [field]: value } };
    case "visible":
      return { ...o, visible: value as boolean };
    case "camera":
      return o.camera ? { ...o, camera: { ...o.camera, [field]: value } } : o;
    case "pose": {
      const bone = bonePath(path);
      if (!bone) return o;
      const cur: BonePose = { ...o.pose?.[bone.key] };
      const field = bone.position ? "position" : "rotation";
      const normalized = normalizeBoneField(value as number[], bone.position);
      if (normalized) cur[field] = normalized;
      else delete cur[field];
      return withBone(
        o,
        bone.key,
        cur.rotation || cur.position ? cur : undefined,
      );
    }
  }
  return o;
}

/**
 * o with one bone's stored entry, already normalized (undefined at rest);
 * the pose's keys stay sorted, as the server writes them.
 */
function withBone(
  o: SceneObject,
  key: string,
  b: BonePose | undefined,
): SceneObject {
  const { pose: _, ...rest } = o;
  const pose: Pose = { ...o.pose };
  if (b) pose[key] = b;
  else delete pose[key];
  const keys = Object.keys(pose);
  if (!keys.length) return rest;
  const known = o.pose && key in o.pose;
  return {
    ...rest,
    pose: known
      ? pose
      : Object.fromEntries(keys.sort().map((k) => [k, pose[k]])),
  };
}

const labels: Record<string, string> = {
  "transform.position": "位置",
  "transform.rotation": "旋转",
  "transform.scale": "缩放",
  visible: "显示",
  "camera.focal_mm": "焦距",
  "camera.f_stop": "光圈",
  "camera.focus": "对焦距离",
  "camera.exposure_compensation": "曝光补偿",
  "camera.iso": "ISO",
  "camera.shutter_s": "快门",
  "camera.sensor_mm": "传感器",
  "camera.aspect": "画幅",
  "camera.depth_of_field": "景深",
  "camera.focus_object_id": "对焦物件",
  "camera.exposure_mode": "曝光模式",
};

/** How the editor names a channel's property, for example 「焦距」 or 「左上臂旋转」. */
export function channelLabel(path: string): string {
  const bone = bonePath(path);
  if (!bone) return labels[path] ?? path;
  const name = boneName(bone.key);
  // 「节点 7 旋转」: a space after the number.
  const gap = /\d$/.test(name) ? " " : "";
  return `${name}${gap}${bone.position ? "位移" : "旋转"}`;
}
