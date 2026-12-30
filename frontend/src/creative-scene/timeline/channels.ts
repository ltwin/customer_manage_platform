import list from "./channels.gen.json" with { type: "json" };
import type { EvaluatedScene, Scene, SceneEnvironment, SceneObject, SceneRender } from "../api.ts";
import { physicalSkyDefaults } from "../world/physicalSky.ts";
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

export const SCENE_TARGET = "__scene__";
export type Sample = "number" | "vector" | "quaternion" | "discrete" | "color" | "time_hhmm";
export type SceneUnit = "environment" | "render";

type Light = NonNullable<SceneObject["light"]>;
type Sky = SceneEnvironment["sky"];
type Channel = { path: string; sample: Sample };

export type ChannelSpec = Channel & {
  scope?: "object";
  unit: "placement" | "content";
  camera_only: boolean;
  /** Set on bone channels: humanoid or skeleton. */
  rig?: "humanoid" | "skeleton";
  light_types?: readonly Light["type"][];
};

type SceneChannelSpec = Channel & {
  scope: "scene";
  unit: SceneUnit;
  sky_kinds?: readonly Sky["kind"][];
  requires_fog?: boolean;
};

const catalog = list as (ChannelSpec | SceneChannelSpec)[];
const rows = catalog.filter((c) => c.scope !== "scene");

/** The fixed object paths; bone rows are templates resolved by channelOf. */
export const channelSpecs: readonly ChannelSpec[] = rows.filter((c) => !c.rig);

const byPath = new Map(channelSpecs.map((c) => [c.path, c]));
const sceneByPath = new Map(
  catalog.filter((c) => c.scope === "scene").map((c) => [c.path, c]),
);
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
export function channelOf(
  path: string,
  kind: string,
  lightType?: Light["type"],
): ChannelSpec | undefined {
  const spec = lookupChannel(path);
  if (!spec || (spec.camera_only && kind !== "camera")) return undefined;
  if (spec.rig && kind !== "model_instance") return undefined;
  if (spec.light_types && (kind !== "light" || (lightType && !spec.light_types.includes(lightType))))
    return undefined;
  return spec;
}

/** The paths an object of kind can key, in the list's order. */
export function channelPaths(kind: string, lightType?: Light["type"]): string[] {
  return channelSpecs.filter((c) => channelOf(c.path, kind, lightType)).map((c) => c.path);
}

export const lookupSceneChannel = (path: string) => sceneByPath.get(path);

export function sceneChannelOf(path: string, scene: EvaluatedScene): SceneChannelSpec | undefined {
  const spec = lookupSceneChannel(path);
  if (spec?.sky_kinds && !spec.sky_kinds.includes(scene.environment.sky.kind)) return undefined;
  if (spec?.requires_fog && !scene.environment.fog) return undefined;
  return spec;
}

export const sceneChannelUnit = (path: string): SceneUnit | undefined => lookupSceneChannel(path)?.unit;

export const sceneChannelPaths = (scene: EvaluatedScene): string[] =>
  [...sceneByPath.keys()].filter((path) => sceneChannelOf(path, scene));

export const incompatibleObjectChannels = (o: SceneObject): string[] =>
  Object.keys(o.animation ?? {}).filter((path) => {
    const spec = channelOf(path, o.kind, o.light?.type);
    return !spec || (spec.light_types && !o.light);
  });

export const incompatibleSceneChannels = (scene: Scene): string[] =>
  Object.keys(scene.animation ?? {}).filter((path) => !sceneChannelOf(path, scene));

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
  return [...channelPaths(o.kind, o.light?.type), ...[...bones].sort()];
}

/** Whether path's channel lives in the content unit rather than the placement one. */
export const inContentUnit = (path: string) =>
  lookupChannel(path)?.unit === "content";

/** The unit holding path's channel on object id. */
export function channelUnit(id: string, path: string): string {
  return inContentUnit(path) ? `object:${id}:content` : `object:${id}`;
}

export const lightDefaults: Required<Omit<Light, "type" | "fixture">> = {
  color: "#ffffff",
  intensity: 1,
  cast_shadow: false,
  distance: 0,
  decay: 2,
  angle: Math.PI / 3,
  penumbra: 0,
  // data: 光源尺寸: a point or spot light"s radius, a directional light"s angular diameter (the sun"s).
  radius_m: 0.1,
  angular_diameter_deg: 0.545,
  // data: 面光源: a 0.25 m square.
  shape: "rectangle",
  width: 0.25,
  height: 0.25,
};
/** The defaults the server stores for a light of type: an area light"s intensity a luminance, 10000 cd/m² (data: 面光源). */
export const lightDefaultsOf = (type: Light["type"]): Required<Omit<Light, "type" | "fixture">> =>
  type === "area" ? { ...lightDefaults, intensity: 10000 } : lightDefaults;

/** o's base value of path; undefined when o has no such field. */
export function baseValue(o: SceneObject, path: string): unknown {
  const [head, field] = path.split(".");
  switch (head) {
    case "transform":
      return o.transform[field as keyof SceneObject["transform"]];
    case "tracking":
      return o.tracking ?? {};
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
    case "light":
      if (field === "fixture") return o.light?.type === "area" ? o.light.fixture ?? { head: "none", modifier: "none" } : undefined;
      return o.light
        ? o.light[field as keyof Light] ?? lightDefaultsOf(o.light.type)[field as keyof Omit<Light, "type" | "fixture">]
        : undefined;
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
    case "tracking":
      return { ...o, tracking: value as SceneObject["tracking"] };
    case "visible":
      return { ...o, visible: value as boolean };
    case "light":
      return o.light ? { ...o, light: { ...o.light, [field]: value } } : o;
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

/** The base field of a scene channel, including defaults used by the editor. */
export function sceneBaseValue(scene: EvaluatedScene, path: string): unknown {
  const [head, field, name] = path.split(".");
  if (head === "render") return scene.render[field as keyof SceneRender];
  if (head !== "environment") return undefined;
  const { sky, ambient, fog } = scene.environment;
  switch (field) {
    case "sky":
      return sky[name as keyof Sky] ?? (sky.kind === "physical" ? physicalSkyDefaults[name as keyof typeof physicalSkyDefaults] : undefined);
    case "ambient":
      return ambient[name as keyof typeof ambient];
    case "fog":
      return fog?.[name as keyof NonNullable<typeof fog>];
    default:
      return undefined;
  }
}

/** Replace just the base field and its containing structures. */
export function withSceneBaseValue<S extends EvaluatedScene>(scene: S, path: string, value: unknown): S {
  const [head, field, name] = path.split(".");
  if (head === "render") return { ...scene, render: { ...scene.render, [field]: value } };
  const { environment } = scene;
  if (head !== "environment" || (field !== "sky" && field !== "ambient" && field !== "fog"))
    return scene;
  const section = environment[field];
  if (!section) return scene;
  return { ...scene, environment: { ...environment, [field]: { ...section, [name]: value } } };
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
  tracking: "目标约束",
  "camera.focus": "对焦距离",
  "camera.exposure_compensation": "曝光补偿",
  "camera.iso": "ISO",
  "camera.shutter_s": "快门",
  "camera.sensor_mm": "传感器",
  "camera.aspect": "画幅",
  "camera.depth_of_field": "景深",
  "camera.focus_object_id": "对焦物件",
  "camera.exposure_mode": "曝光模式",
  "light.fixture": "灯头与控光附件",
  "light.intensity": "灯光强度",
  "light.color": "灯光颜色",
  "light.distance": "灯光截断距离",
  "light.angle": "光锥角",
  "light.penumbra": "光锥边缘柔化",
  "environment.sky.color": "背景色",
  "environment.sky.sun_elevation_deg": "太阳高度",
  "environment.sky.sun_azimuth_deg": "太阳方位",
  "environment.sky.local_time": "当地时刻",
  "environment.ambient.color": "环境光颜色",
  "environment.ambient.intensity": "环境光强度",
  "environment.fog.color": "雾颜色",
  "environment.fog.near": "雾起始距离",
  "environment.fog.far": "雾结束距离",
  "render.exposure_ev": "曝光补偿",
  "render.exposure_ev100": "手动曝光（EV100）",
  "render.exposure_compensation": "环境测光补偿",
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
