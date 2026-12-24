import { applyBindings, rawStage } from "../rig/attachmentRuntime.ts";
import type { EvaluatedScene, Key, KeyInterp, Scene, SceneObject } from "../api.ts";
import {
  SCENE_TARGET,
  channelOf,
  sceneChannelOf,
  withBaseValue,
  withSceneBaseValue,
  type Sample,
} from "./channels.ts";

// patterns: 关键帧求值, the editor's copy. The server's is
// backend/internal/creativescene/evaluate.go; both pass
// keyframe_eval.gen.json, so change the vectors before the rule.

/** The value of keys at frame; undefined for an empty channel, which leaves the base value. */
export function sampleKeys(
  sample: Sample,
  keys: readonly Key[],
  frame: number,
): unknown {
  if (keys.length === 0) return undefined;
  let lo = 0;
  let hi = keys.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (keys[mid].frame < frame) lo = mid + 1;
    else hi = mid;
  }
  if (lo < keys.length && keys[lo].frame === frame) return keys[lo].value;
  if (lo === 0) return keys[0].value;
  if (lo === keys.length) return keys[lo - 1].value;
  const a = keys[lo - 1];
  const b = keys[lo];
  if (sample === "discrete" || a.interp === "constant") return a.value;
  const t = easedProgress(a.interp, (frame - a.frame) / (b.frame - a.frame));
  if (sample === "color") return interpolateColor(a.value, b.value, t);
  if (sample === "time_hhmm") return interpolateTime(a.value, b.value, t);
  if (sample === "number")
    return lerp([a.value as number], [b.value as number], t)[0];
  if (sample === "vector")
    return lerp(a.value as number[], b.value as number[], t);
  return slerp(a.value as number[], b.value as number[], t);
}

export function easedProgress(interp: KeyInterp | undefined, t: number): number {
  switch (interp) {
    case "constant":
      return 0;
    case "ease_in":
      return t * t * t;
    case "ease_out": {
      const u = 1 - t;
      return 1 - u * u * u;
    }
    case "ease_in_out": {
      if (t < 0.5) return 4 * (t * t * t);
      const u = -2 * t + 2;
      return 1 - (u * u * u) / 2;
    }
    default:
      return t;
  }
}

const rounded = (a: number, b: number, t: number, limit: number) =>
  Math.min(limit, Math.max(0, Math.floor(a + (b - a) * t + 0.5)));

function interpolateColor(a: unknown, b: unknown, t: number): string | undefined {
  const color = /^#[0-9a-fA-F]{6}$/;
  if (typeof a !== "string" || typeof b !== "string" || !color.test(a) || !color.test(b))
    return undefined;
  const ca = Number.parseInt(a.slice(1), 16);
  const cb = Number.parseInt(b.slice(1), 16);
  return "#" + [16, 8, 0].map((shift) =>
    rounded((ca >> shift) & 255, (cb >> shift) & 255, t, 255).toString(16).padStart(2, "0"),
  ).join("");
}

function interpolateTime(a: unknown, b: unknown, t: number): string | undefined {
  const clock = /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/;
  if (typeof a !== "string" || typeof b !== "string" || !clock.test(a) || !clock.test(b))
    return undefined;
  const minutes = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3));
  const m = rounded(minutes(a), minutes(b), t, 1439);
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

function lerp(a: readonly number[], b: readonly number[], t: number): number[] {
  return a.map((x, i) => x + (b[i] - x) * t);
}

// The shorter way round; below 1e-6 rad sin θ loses precision, so a
// normalized lerp instead.
function slerp(
  a: readonly number[],
  b: readonly number[],
  t: number,
): number[] {
  let dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  let to = b;
  if (dot < 0) {
    to = b.map((x) => -x);
    dot = -dot;
  }
  const theta = Math.acos(Math.min(dot, 1));
  let q: number[];
  if (theta < 1e-6) {
    q = lerp(a, to, t);
  } else {
    const s = Math.sin(theta);
    const wa = Math.sin((1 - t) * theta) / s;
    const wb = Math.sin(t * theta) / s;
    q = a.map((x, i) => wa * x + wb * to[i]);
  }
  const n = Math.sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]);
  return n === 0 ? [0, 0, 0, 1] : q.map((x) => x / n);
}

/**
 * o at frame: each channel's value written into its base field, animation
 * left out. Bone values land in the pose's stored form (withBaseValue), so
 * a bone keyed at rest reads as one without a pose, as the server's
 * EvaluateAt.
 */
export function evaluateObject(o: SceneObject, frame: number): SceneObject {
  if (!("animation" in o)) return o;
  const { animation, ...base } = o;
  let out: SceneObject = base;
  for (const [path, channel] of Object.entries(animation ?? {})) {
    const spec = channelOf(path, o.kind, o.light?.type);
    if (!spec || (spec.light_types && !o.light)) continue;
    const value = sampleKeys(spec.sample, channel.keys, frame);
    if (value !== undefined) out = withBaseValue(out, path, value);
  }
  return out;
}

/** Clamp independent fog channels after all values have been applied. */
function clampFog(scene: EvaluatedScene): EvaluatedScene {
  const { fog } = scene.environment;
  return fog && fog.far <= fog.near
    ? withSceneBaseValue(scene, "environment.fog.far", fog.near + 0.001)
    : scene;
}

/** The scene as it stands at frame, with animation data and timeline metadata stripped. */
export function evaluateAt(scene: Scene, frame: number): EvaluatedScene {
  return applyBindings(evaluateChannelsAt(scene, frame), frame);
}

/** Base channels only. Reading another frame to preserve its edits must not
 * pose the live working skeleton or bake solved contacts into those keys. */
export function evaluateChannelsAt(scene: Scene, frame: number): EvaluatedScene {
  const { timeline: _, animation, objects, ...base } = scene;
  const evaluatedObjects = objects.some((o) => "animation" in o)
    ? objects.map((o) => evaluateObject(o, frame))
    : objects;
  let out: EvaluatedScene = { ...base, objects: evaluatedObjects };
  for (const [path, channel] of Object.entries(animation ?? {})) {
    const spec = sceneChannelOf(path, scene);
    if (!spec) continue;
    const value = sampleKeys(spec.sample, channel.keys, frame);
    if (value !== undefined) out = withSceneBaseValue(out, path, value);
  }
  return clampFog(out);
}

/** 已改未记录 values (sceneStore unkeyed), by object and path. */
export type PathValues = Record<string, Record<string, unknown>>;

/** o as the editor shows it: values changed here without a key over the evaluated ones. */
export function withUnkeyed(
  o: SceneObject,
  values: Record<string, unknown> | undefined,
): SceneObject {
  if (!values) return o;
  let out = o;
  for (const [path, value] of Object.entries(values))
    out = withBaseValue(out, path, value);
  return out;
}

/** The scene with object and scene edits overlaid at the current frame. */
export function withUnkeyedScene(scene: EvaluatedScene, unkeyed: PathValues): EvaluatedScene {
  const original = rawStage(scene);
  if (original && !Object.keys(unkeyed).length) return scene;
  if (original) scene = original.scene;
  let out = Object.keys(unkeyed).some((id) => id !== SCENE_TARGET)
    ? { ...scene, objects: scene.objects.map((o) => withUnkeyed(o, unkeyed[o.id])) }
    : scene;
  for (const [path, value] of Object.entries(unkeyed[SCENE_TARGET] ?? {}))
    if (sceneChannelOf(path, out)) out = withSceneBaseValue(out, path, value);
  return original ? applyBindings(clampFog(out), original.frame) : clampFog(out);
}

/** The scene at frame as the editor shows it, the unkeyed values over it. */
export const shownAt = (scene: Scene, frame: number, unkeyed: PathValues): EvaluatedScene =>
  withUnkeyedScene(evaluateAt(scene, frame), unkeyed);
