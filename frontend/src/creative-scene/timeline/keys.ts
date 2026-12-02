import type {
  AnimationPatch,
  EvaluatedScene,
  Key,
  KeyInterp,
  Marker,
  ObjectUpdate,
  Scene,
  SceneObject,
  SceneOperation,
  SceneTransform,
} from "../api.ts";
import {
  SCENE_TARGET,
  baseValue,
  bonePath,
  channelOf,
  channelUnit,
  inContentUnit,
  incompatibleObjectChannels,
  incompatibleSceneChannels,
  objectPaths,
  poseChannel,
  sceneBaseValue,
  sceneChannelOf,
  sceneChannelPaths,
  sceneChannelUnit,
  withBaseValue,
  withSceneBaseValue,
  type Sample,
  type SceneUnit,
} from "./channels.ts";
import {
  canonicalQuaternion,
  restPosition,
  restRotation,
  roundedKey,
  type BonePose,
  type PosePatch,
} from "../pose/stored.ts";
import {
  evaluateObject,
  sampleKeys,
  shownAt,
  withUnkeyed,
  type PathValues,
} from "./evaluate.ts";
import {
  applyOps,
  completeKeyValue,
  contentKeys,
  placementKeys,
  unitChannels,
  sceneUnitChannels,
  convertedIntensity,
  emittingArea,
  mergeLight,
  objectOfUnit,
  sameValue,
  worldAreaScale,
  type WireOp,
} from "../state/apply.ts";
import type { Intent } from "../state/intents.ts";
import type { PropertiesTab } from "../state/sceneStore.ts";

// Shot keying preserves the samples of other named shots. Free-frame edits
// leave other frames to interpolation, as in backend/creativescene/agent_shots.go.

/** A shot's title: its name, or 「分镜 N」 by frame order, as the server's markerTitle. */
export function shotTitle(markers: readonly Marker[], id: string): string {
  const i = markers.findIndex((m) => m.id === id);
  if (i < 0) return "";
  return markers[i].name || `分镜 ${i + 1}`;
}

/** How far after the last shot a new one goes, leaving frames between for animation later. */
export const shotFrameStep = 10;

/** The frame a new shot takes by default: shotFrameStep after the last, or 0. */
export const nextShotFrame = (markers: readonly Marker[]) =>
  markers.length ? Math.max(...markers.map((m) => m.frame)) + shotFrameStep : 0;

type Patch = {
  clear: string[];
  delete: NonNullable<AnimationPatch["delete"]>;
  set: NonNullable<AnimationPatch["set"]>;
};
const emptyPatch = (): Patch => ({ clear: [], delete: [], set: [] });

const asPatch = (p: Patch): AnimationPatch => ({
  ...(p.clear.length ? { clear: p.clear } : {}),
  ...(p.delete.length ? { delete: p.delete } : {}),
  ...(p.set.length ? { set: p.set } : {}),
});

const updates = (items: ObjectUpdate[]): SceneOperation[] =>
  items.length ? [{ op: "update_objects", updates: items }] : [];

const sceneUnits = ["environment", "render"] as const;

const objectSpec = (o: SceneObject, path: string) => {
  const spec = channelOf(path, o.kind, o.light?.type);
  return spec?.light_types && !o.light ? undefined : spec;
};

type Track = { path: string; keys: readonly Key[]; sample: Sample; base: unknown };
type SceneSetting = Extract<SceneOperation, { op: "set_environment" | "set_render" }>;

function sceneSetting(unit: SceneUnit, animation: AnimationPatch): SceneSetting {
  return unit === "environment" ? { op: "set_environment", animation } : { op: "set_render", animation };
}

const nonempty = (p: Patch) => p.set.length || p.delete.length || p.clear.length;

/** Visit existing object and scene tracks in path order, batching each written unit. */
function eachChannel(scene: Scene, visit: (track: Track, patch: Patch) => void): SceneOperation[] {
  const items: ObjectUpdate[] = [];
  for (const o of scene.objects) {
    if (!o.animation) continue;
    const patch = emptyPatch();
    for (const path of Object.keys(o.animation).sort()) {
      const spec = objectSpec(o, path);
      if (spec) visit({ path, keys: o.animation[path].keys, sample: spec.sample, base: baseValue(o, path) }, patch);
    }
    if (nonempty(patch)) items.push({ object_id: o.id, animation: asPatch(patch) });
  }
  const out = updates(items);
  for (const unit of sceneUnits) {
    const patch = emptyPatch();
    for (const path of Object.keys(scene.animation ?? {}).sort()) {
      const spec = sceneChannelOf(path, scene);
      if (spec?.unit !== unit) continue;
      visit({ path, keys: scene.animation?.[path].keys ?? [], sample: spec.sample, base: sceneBaseValue(scene, path) }, patch);
    }
    if (nonempty(patch)) out.push(sceneSetting(unit, asPatch(patch)));
  }
  return out;
}

const withMarkers = (markers: Marker[]): SceneOperation => ({
  op: "set_timeline",
  timeline: { markers },
});

/** The base fields of next that differ from o's, as an update writes them. */
function baseFields(o: SceneObject, next: SceneObject): Partial<ObjectUpdate> {
  const out: Partial<ObjectUpdate> = {};
  if (JSON.stringify(next.transform) !== JSON.stringify(o.transform))
    out.transform = next.transform;
  if (next.visible !== o.visible) out.visible = next.visible;
  for (const part of ["camera", "light"] as const) {
    const previous: Record<string, unknown> = { ...o[part] };
    const fields = Object.fromEntries(Object.entries(next[part] ?? {}).filter(([k, v]) => !sameValue(v, previous[k])));
    if (Object.keys(fields).length) out[part] = fields;
  }
  const pose = posePatch(o, next);
  if (pose) out.pose = pose;
  return out;
}

/**
 * The bones of next's pose that differ from o's, as update_objects merges
 * them: a bone gone written null, a field gone written at rest.
 */
function posePatch(o: SceneObject, next: SceneObject): PosePatch | undefined {
  const out: PosePatch = {};
  const keys = new Set([
    ...Object.keys(o.pose ?? {}),
    ...Object.keys(next.pose ?? {}),
  ]);
  for (const key of [...keys].sort()) {
    const was = o.pose?.[key];
    const now = next.pose?.[key];
    if (JSON.stringify(was) === JSON.stringify(now)) continue;
    if (!now) {
      out[key] = null;
      continue;
    }
    const b: BonePose = { ...now };
    if (was?.rotation && !now.rotation) b.rotation = [...restRotation];
    if (was?.position && !now.position) b.position = [...restPosition];
    out[key] = b;
  }
  return Object.keys(out).length ? out : undefined;
}

/** A value written at frame, and the baseline for a property without a channel yet. */
export type KeyWrite = { path: string; value: unknown; before: unknown };
type ShotEntry = KeyWrite & { id: string; baseTransform?: SceneTransform };
export type ShotEdit = {
  markerID: string;
  kind: "key" | "only_in_shot";
  entries: ShotEntry[];
};

const interpAt = (sample: Sample, keys: readonly Key[], frame: number): KeyInterp =>
  sample === "discrete" ? "constant" : (keys.find((k) => k.frame === frame)?.interp ?? "linear");

export function isolateShotKeys(track: Track, markers: readonly Marker[], frame: number, value: unknown): Key[] {
  const before = new Map<number, unknown>();
  for (const m of markers) {
    if (m.frame !== frame) before.set(m.frame, sampleKeys(track.sample, track.keys, m.frame) ?? track.base);
  }
  const bone = !!bonePath(track.path);
  // Simulate stored keys and send raw values so bone keys are completed once.
  const stored = (key: Key): Key => ({ ...key, value: completeKeyValue(key.value, track.sample, bone) });
  const target = { frame, value, interp: interpAt(track.sample, track.keys, frame) };
  const writes: Key[] = [target];
  let after = upsertKey(track.keys, stored(target));
  for (const _ of markers) {
    const count = writes.length;
    for (const [at, want] of before) {
      const now = sampleKeys(track.sample, after, at);
      if (!sameValue(now, want)) {
        const anchor = { frame: at, value: want, interp: interpAt(track.sample, track.keys, at) };
        after = upsertKey(after, stored(anchor));
        writes.push(anchor);
        // A stored bone key can round the original sample. Anchor that frame only once.
        before.delete(at);
      }
    }
    if (writes.length === count) break;
  }
  return writes.sort((a, b) => a.frame - b.frame);
}

function upsertKey(keys: readonly Key[], key: Key): Key[] {
  return [...keys.filter((k) => k.frame !== key.frame), key].sort((a, b) => a.frame - b.frame);
}

function keysFor(scene: Scene, frame: number, sample: Sample, keys: readonly Key[], w: KeyWrite, shot?: Marker, preserveFirstSamples = false): Patch["set"] {
  const track = { path: w.path, keys, sample, base: w.before };
  const set = shot || (preserveFirstSamples && !keys.length)
    ? isolateShotKeys(track, scene.timeline.markers, frame, w.value)
    : [{ frame, value: w.value, interp: interpAt(sample, keys, frame) }];
  return set.map((k) => ({ path: w.path, ...k }));
}

function animationSet(previous: AnimationPatch | undefined, set: Patch["set"], shot?: Marker): AnimationPatch {
  return {
    ...previous,
    ...(shot ? { marker_id: shot.id } : {}),
    set: [...(previous?.set ?? []), ...set],
  };
}

function keyObject(scene: Scene, o: SceneObject, frame: number, writes: readonly KeyWrite[], shot?: Marker, preserveFirstSamples = false): ObjectUpdate | undefined {
  let base = o;
  const set: Patch["set"] = [];
  for (const w of writes) {
    const spec = objectSpec(o, w.path);
    if (!spec) continue;
    const keys = o.animation?.[w.path]?.keys ?? [];
    if (!keys.length && !sameValue(w.before, baseValue(o, w.path)))
      base = withBaseValue(base, w.path, w.before);
    set.push(...keysFor(scene, frame, spec.sample, keys, w, shot, preserveFirstSamples));
  }
  if (set.length) return { object_id: o.id, ...baseFields(o, base), animation: animationSet(undefined, set, shot) };
}

/** Key one object's fields at a free frame or isolate the shot at that frame. */
export function firstKey(scene: Scene, objectID: string, frame: number, writes: readonly KeyWrite[]): SceneOperation[] {
  const o = scene.objects.find((x) => x.id === objectID);
  const shot = scene.timeline.markers.find((m) => m.frame === frame);
  const update = o && keyObject(scene, o, frame, writes, shot);
  return update ? updates([update]) : [];
}

/** A new shot starts with the base value of every existing track. */
export function addShot(scene: Scene, shot: Marker): SceneOperation[] {
  return [
    withMarkers([...scene.timeline.markers, shot]),
    ...eachChannel(scene, (track, patch) => {
      const keys = isolateShotKeys(track, scene.timeline.markers, shot.frame, track.base);
      patch.set.push(...keys.map((key) => ({ path: track.path, ...key })));
    }),
  ];
}

/** A duplicate samples the source shot, including tracks with no direct key there. */
export function duplicateShot(scene: Scene, from: string, shot: Marker): SceneOperation[] {
  const source = scene.timeline.markers.find((m) => m.id === from);
  if (!source) return [];
  return [
    withMarkers([...scene.timeline.markers, shot]),
    ...eachChannel(scene, (track, patch) => {
      const value = sampleKeys(track.sample, track.keys, source.frame) ?? track.base;
      const keys = isolateShotKeys(track, scene.timeline.markers, shot.frame, value);
      patch.set.push(...keys.map((key) => ({ path: track.path, ...key })));
    }),
  ];
}

export function moveShot(scene: Scene, id: string, frame: number, linkKeys = true): SceneOperation[] {
  const shot = scene.timeline.markers.find((m) => m.id === id);
  if (!shot || shot.frame === frame) return [];
  return [
    withMarkers(scene.timeline.markers.map((m) => m.id === id ? { ...m, frame } : m)),
    ...(linkKeys ? eachChannel(scene, ({ path, keys }, patch) => {
      const k = keys.find((x) => x.frame === shot.frame);
      if (!k) return;
      patch.delete.push({ path, frame: shot.frame });
      patch.set.push({ path, frame, value: k.value, interp: k.interp });
    }) : []),
  ];
}

/** Compare the entire unit against the same projection as a linked shot move. */
export function unitChangedOnlyByShotMove(prevScene: Scene, nextScene: Scene, unit: string, oldFrame: number, newFrame: number): boolean {
  const marker = prevScene.timeline.markers.find((shot) => shot.frame === oldFrame);
  if (!marker || oldFrame === newFrame) return false;
  const projected = applyOps({ scene: prevScene, title: "" }, moveShot(prevScene, marker.id, newFrame, true)).scene;
  if (unit === "environment" || unit === "render") {
    const original = sceneUnitChannels(prevScene, unit);
    const moved = sceneUnitChannels(projected, unit);
    return !sameValue(original, moved) && sameValue(projected[unit], nextScene[unit]) &&
      sameValue(moved, sceneUnitChannels(nextScene, unit));
  }
  const target = objectOfUnit(unit);
  if (!target) return false;
  const original = prevScene.objects.find((o) => o.id === target.id);
  const before = projected.objects.find((o) => o.id === target.id);
  const after = nextScene.objects.find((o) => o.id === target.id);
  if (!original || !before || !after) return false;
  const fields = target.content ? contentKeys : placementKeys;
  const moved = unitChannels(before, target.content);
  return !sameValue(unitChannels(original, target.content), moved) &&
    fields.every((field) => sameValue(before[field], after[field])) &&
    sameValue(moved, unitChannels(after, target.content));
}

export function removeShot(scene: Scene, id: string): SceneOperation[] {
  const shot = scene.timeline.markers.find((m) => m.id === id);
  if (!shot) return [];
  return [
    withMarkers(scene.timeline.markers.filter((m) => m.id !== id)),
    ...eachChannel(scene, ({ path, keys }, patch) => {
      if (keys.some((k) => k.frame === shot.frame)) patch.delete.push({ path, frame: shot.frame });
    }),
  ];
}

function renderField(scene: EvaluatedScene, path: string): Partial<Scene["render"]> {
  return { [path.slice("render.".length)]: sceneBaseValue(scene, path) };
}

/** Clear a track and hold the displayed value as the base for all frames. */
export function clearChannel(scene: Scene, id: string, path: string, frame: number, value?: unknown): SceneOperation[] {
  const animation = { clear: [path] };
  if (id === SCENE_TARGET) {
    const spec = sceneChannelOf(path, scene);
    const ch = scene.animation?.[path];
    if (!spec || !ch) return [];
    const shown = withSceneBaseValue(scene, path, value ?? sceneBaseValue(shownAt(scene, frame, {}), path));
    return spec.unit === "environment"
      ? [{ op: "set_environment", environment: shown.environment, animation }]
      : [{ op: "set_render", render: renderField(shown, path), animation }];
  }
  const o = scene.objects.find((x) => x.id === id);
  if (!o || !o.animation?.[path] || !objectSpec(o, path)) return [];
  const shown = withBaseValue(o, path, value ?? baseValue(evaluateObject(o, frame), path));
  return updates([{ object_id: o.id, ...baseFields(o, shown), animation }]);
}

/** Hide the object by default, with visibility at just the selected shot. */
export function onlyInShot(scene: Scene, objectID: string, markerID: string): SceneOperation[] {
  const o = scene.objects.find((x) => x.id === objectID);
  if (!o || !scene.timeline.markers.some((m) => m.id === markerID)) return [];
  return updates([{
    object_id: o.id,
    visible: false,
    animation: {
      marker_id: markerID,
      ...(o.animation?.visible ? { clear: ["visible"] } : {}),
      set: scene.timeline.markers.map((m) => ({ path: "visible", frame: m.frame, value: m.id === markerID })),
    },
  }]);
}

export function onlyInShotEdit(scene: Scene, ids: readonly string[], markerID: string): ShotEdit {
  return {
    markerID,
    kind: "only_in_shot",
    entries: scene.objects.filter((o) => ids.includes(o.id)).map((o) => ({
      id: o.id, path: "visible", before: o.visible, value: true,
    })),
  };
}

// --- the editor's edits (design「编辑分流」) ------------------------------

/** What an edit or I needs from the editor besides the scene (sceneStore). */
export type TimelineEdit = {
  frame: number;
  autoKey: boolean;
  poseBaseWithoutChannel?: boolean;
  unkeyed: PathValues;
  baseline: PathValues;
};

const transformFields = ["position", "rotation", "scale"] as const;
const transformPaths = transformFields.map((field) => `transform.${field}`);

function shotEntry(id: string, write: KeyWrite, object?: SceneObject): ShotEntry {
  return {
    id, ...write,
    ...(object && transformPaths.includes(write.path) ? { baseTransform: object.transform } : {}),
  };
}

/** Equal as stored values, numbers within float noise: a gizmo hands back what it did not move recomputed. */
function same(a: unknown, b: unknown): boolean {
  if (typeof a === "number" && typeof b === "number")
    return Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((x, i) => same(x, b[i]));
  return JSON.stringify(a) === JSON.stringify(b);
}

const withValue = (
  values: PathValues,
  id: string,
  path: string,
  value: unknown,
): PathValues => ({
  ...values,
  [id]: { ...values[id], [path]: value },
});

function without(
  values: PathValues,
  id: string,
  paths: readonly string[],
): PathValues {
  const left = Object.fromEntries(
    Object.entries(values[id] ?? {}).filter(([p]) => !paths.includes(p)),
  );
  if (Object.keys(left).length === Object.keys(values[id] ?? {}).length)
    return values;
  const { [id]: _, ...rest } = values;
  return Object.keys(left).length ? { ...rest, [id]: left } : rest;
}

export { withValue as withDraftValue, without as withoutDraftPaths };

/** The bone values u's pose writes, by path: a null bone back at rest. */
function poseWrites(u: ObjectUpdate): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (const [key, b] of Object.entries(u.pose ?? {})) {
    if (b === null || b.rotation)
      out.set(poseChannel(key), b?.rotation ?? [...restRotation]);
    if (key === "hips" && (b === null || b.position))
      out.set(poseChannel(key, true), b?.position ?? [...restPosition]);
  }
  return out;
}

/** A bone value as the pose would store it, for comparing with what an object shows. */
function storedBoneValue(path: string, value: number[]): number[] {
  return bonePath(path)?.position
    ? roundedKey(value, true)
    : canonicalQuaternion(value);
}

/** The keyable values u writes that differ from what shown shows. */
function written(shown: SceneObject, u: ObjectUpdate): Map<string, unknown> {
  const out = new Map<string, unknown>();
  const bones = poseWrites(u);
  const paths = new Set([...objectPaths(shown), ...bones.keys()]);
  for (const path of paths) {
    if (!objectSpec(shown, path)) continue;
    const [head, field] = path.split(".");
    const bone = bones.get(path);
    let value: unknown;
    switch (head) {
      case "pose": value = bone; break;
      case "transform": value = u.transform?.[field as keyof SceneObject["transform"]]; break;
      case "visible": value = u.visible; break;
      case "light": value = u.light?.[field as keyof NonNullable<ObjectUpdate["light"]>]; break;
      case "camera": value = u.camera?.[field as keyof NonNullable<ObjectUpdate["camera"]>]; break;
    }
    if (value === undefined) continue;
    const shownValue = baseValue(shown, path);
    const now = bone ? storedBoneValue(path, bone) : value;
    if (!same(now, shownValue)) out.set(path, value);
  }
  return out;
}

/** u writing value as path's base value instead of what it wrote; a field left as it is goes. */
function withBase(
  u: ObjectUpdate,
  o: SceneObject,
  path: string,
  value: unknown,
): ObjectUpdate {
  const [head, field] = path.split(".");
  if (head === "visible") {
    const { visible: _, ...rest } = u;
    return same(value, o.visible)
      ? rest
      : { ...rest, visible: value as boolean };
  }
  if (head === "transform") {
    const transform = { ...(u.transform ?? o.transform), [field]: value };
    const { transform: _, ...rest } = u;
    return same(transform, o.transform) ? rest : { ...rest, transform };
  }
  const bone = bonePath(path);
  if (bone) return withBaseBone(u, o, bone.key, bone.position, value);
  const part = head === "light" ? "light" : "camera";
  const fields: Record<string, unknown> = { ...u[part] };
  delete fields[field];
  const { [part]: _, ...rest } = u;
  if (!same(value, baseValue(o, path))) fields[field] = value;
  return Object.keys(fields).length ? { ...rest, [part]: fields } : rest;
}

/**
 * withBase for one bone's field: a null bone is first spelled out at rest,
 * so its other field keeps what it wrote.
 */
function withBaseBone(
  u: ObjectUpdate,
  o: SceneObject,
  key: string,
  position: boolean,
  value: unknown,
): ObjectUpdate {
  const field = position ? "position" : "rotation";
  const written = u.pose?.[key];
  const b: BonePose =
    written === null
      ? {
          rotation: [...restRotation],
          ...(key === "hips" ? { position: [...restPosition] } : {}),
        }
      : { ...written };
  delete b[field];
  const path = poseChannel(key, position);
  if (!same(storedBoneValue(path, value as number[]), baseValue(o, path)))
    b[field] = value as number[];
  const { [key]: _, ...others } = u.pose ?? {};
  const pose: PosePatch =
    b.rotation || b.position ? { ...others, [key]: b } : others;
  const { pose: __, ...rest } = u;
  return Object.keys(pose).length ? { ...rest, pose } : rest;
}

type Routed = { ops: WireOp[]; unkeyed: PathValues; baseline: PathValues; shotEdit?: ShotEdit };

const editPaths = (id: string, unkeyed: PathValues, baseline: PathValues) =>
  [...new Set([...Object.keys(unkeyed[id] ?? {}), ...Object.keys(baseline[id] ?? {})])];

const withClear = (animation: AnimationPatch | undefined, paths: readonly string[]): AnimationPatch =>
  ({ ...animation, clear: [...new Set([...(animation?.clear ?? []), ...paths])] });

const writesPath = (animation: AnimationPatch | undefined, path: string) =>
  animation?.clear?.includes(path) ||
  animation?.delete?.some((key) => key.path === path) ||
  animation?.set?.some((key) => key.path === path);

type Light = NonNullable<SceneObject["light"]>;

export function canReliablyConvertLightIntensity(
  prevLight: Light, nextLight: Light, beforeScale: number, afterScale: number,
): boolean {
  if (prevLight.type === nextLight.type) return true;
  const punctual = (type: Light["type"]) => type === "point" || type === "spot";
  if (punctual(prevLight.type) && punctual(nextLight.type)) return true;
  const area = prevLight.type === "area" && punctual(nextLight.type) ? emittingArea(prevLight, beforeScale)
    : nextLight.type === "area" && punctual(prevLight.type) ? emittingArea(nextLight, afterScale) : 0;
  return area > 0 && Number.isFinite(area);
}

/** Route property edits against the stored scene and the values shown at the current frame. */
export function routeEdit(scene: Scene, ops: readonly WireOp[], t: TimelineEdit): Routed {
  const byID = new Map(scene.objects.map((o) => [o.id, o]));
  const markers = scene.timeline.markers;
  const shot = markers.find((m) => m.frame === t.frame);
  const entries: ShotEntry[] = [];
  let { unkeyed, baseline } = t;
  const out: WireOp[] = [];
  const forget = (id: string, paths: readonly string[]) => {
    unkeyed = without(unkeyed, id, paths);
    baseline = without(baseline, id, paths);
  };
  const routeValue = (id: string, track: Track, value: unknown, set: Patch["set"], restore: (value: unknown) => void) => {
    const { path, base, keys, sample } = track;
    const keyed = keys.length > 0;
    if (!keyed && !(t.autoKey && markers.length)) {
      if (markers.length && baseline[id]?.[path] === undefined)
        baseline = withValue(baseline, id, path, base);
      return;
    }
    if (!t.autoKey) {
      restore(base);
      unkeyed = withValue(unkeyed, id, path, value);
      return;
    }
    const before = keyed ? base : (baseline[id]?.[path] ?? base);
    restore(before);
    forget(id, [path]);
    const entry = shotEntry(id, { path, value, before }, byID.get(id));
    set.push(...keysFor(scene, t.frame, sample, keys, entry, shot));
    if (shot) entries.push(entry);
  };

  for (const op of ops) {
    if (op.op === "update_objects") {
      const items: ObjectUpdate[] = [];
      let afterObjects: SceneObject[] | undefined;
      for (const u of op.updates) {
        const o = byID.get(u.object_id);
        if (!o) {
          items.push(u);
          continue;
        }
        const shown = withUnkeyed(evaluateObject(o, t.frame), unkeyed[o.id]);
        let next = u;
        const newType = u.light?.type;
        const beforeLight = o.light;
        const retyped = beforeLight && newType !== undefined && newType !== beforeLight.type;
        if (retyped) {
          if (!afterObjects) {
            const transforms = new Map(op.updates.map((item) => [item.object_id, item.transform]));
            afterObjects = scene.objects.map((object) => {
              const transform = transforms.get(object.id);
              return transform ? { ...object, transform } : object;
            });
          }
          const beforeScale = worldAreaScale(scene.objects, o.id);
          const afterScale = worldAreaScale(afterObjects, o.id);
          const targetLight = mergeLight(beforeLight, { ...u.light, intensity: undefined }, beforeScale, afterScale)
            ?? { ...beforeLight, type: newType };
          const target = { ...o, light: targetLight };
          const clear = incompatibleObjectChannels(target);
          if (clear.length) next = { ...next, animation: withClear(next.animation, clear) };
          forget(o.id, editPaths(o.id, unkeyed, baseline).filter((path) => !objectSpec(target, path)));
          const path = "light.intensity";
          const convert = (intensity: number) =>
            convertedIntensity({ ...beforeLight, intensity }, { ...targetLight, intensity }, beforeScale, afterScale);
          const track = o.animation?.[path];
          if (track && !writesPath(u.animation, path)) {
            const set = track.keys.map((key) => ({ ...key, path, value: convert(key.value as number) }));
            next = { ...next, animation: animationSet(next.animation, set) };
          }
          if (!writesPath(u.animation, path) && u.light?.intensity !== undefined && shown.light) {
            const shownScale = worldAreaScale(shownAt(scene, t.frame, unkeyed).objects, o.id);
            const shownIntensity = mergeLight(shown.light, { ...u.light, intensity: undefined }, shownScale, shownScale)?.intensity;
            if (same(u.light.intensity, shownIntensity))
              next = { ...next, light: { ...u.light, intensity: targetLight.intensity } };
          }
          if (canReliablyConvertLightIntensity(beforeLight, targetLight, beforeScale, afterScale)) {
            const draft = unkeyed[o.id]?.[path];
            if (typeof draft === "number") unkeyed = withValue(unkeyed, o.id, path, convert(draft));
            const previous = baseline[o.id]?.[path];
            if (typeof previous === "number") baseline = withValue(baseline, o.id, path, convert(previous));
          } else {
            baseline = without(baseline, o.id, [path]);
          }
        }
        // Whole property updates can echo values evaluated from a channel.
        const echoes = [...(u.transform ? transformPaths : []), ...poseWrites(u).keys()];
        for (const part of ["light", "camera"] as const) {
          if (part === "light" && retyped) continue;
          for (const [field, value] of Object.entries(u[part] ?? {})) {
            const path = `${part}.${field}`;
            if (value !== undefined && objectSpec(o, path)) echoes.push(path);
          }
        }
        for (const path of echoes)
          if (o.animation?.[path] && !writesPath(u.animation, path))
            next = withBase(next, o, path, baseValue(o, path));
        const set: Patch["set"] = [];
        const writes = written(shown, u);
        if (t.poseBaseWithoutChannel) {
          for (const path of poseWrites(u).keys()) {
            if (!writes.has(path)) next = withBase(next, o, path, baseValue(o, path));
          }
        }
        for (const [path, value] of writes) {
          // Light type changes supply base settings, including unit conversion of intensity.
          if ((retyped && path.startsWith("light.")) || writesPath(u.animation, path)) continue;
          const spec = objectSpec(o, path);
          if (!spec) continue;
          routeValue(o.id, {
            path, base: baseValue(o, path), keys: o.animation?.[path]?.keys ?? [], sample: spec.sample,
          }, value, set, (before) => { next = withBase(next, o, path, before); });
        }
        if (set.length) next = { ...next, animation: animationSet(next.animation, set, shot) };
        if (Object.keys(next).length > 1) items.push(next);
      }
      if (items.length) out.push({ ...op, updates: items });
      continue;
    }

    if (op.op !== "set_environment" && op.op !== "set_render") {
      out.push(op);
      continue;
    }
    const unit = op.op === "set_environment" ? "environment" : "render";
    const shown = shownAt(scene, t.frame, unkeyed);
    let next = op.op === "set_environment"
      ? (op.environment ? { ...scene, environment: op.environment } : scene)
      : (op.render ? { ...scene, render: { ...scene.render, ...op.render } } : scene);
    let animation = op.animation;
    if (op.op === "set_environment" && op.environment) {
      const clear = incompatibleSceneChannels(next);
      if (clear.length) animation = withClear(animation, clear);
      forget(SCENE_TARGET, editPaths(SCENE_TARGET, unkeyed, baseline).filter((path) => !sceneChannelOf(path, next)));
    }
    const set: Patch["set"] = [];
    const render: Record<string, unknown> = op.op === "set_render" ? { ...op.render } : {};
    if (next !== scene) {
      for (const path of sceneChannelPaths(next)) {
        const spec = sceneChannelOf(path, scene);
        if (spec?.unit !== unit || writesPath(op.animation, path)) continue;
        const field = path.slice("render.".length);
        if (op.op === "set_render" && !(field in render)) continue;
        if (path.startsWith("environment.sky.") && next.environment.sky.kind !== scene.environment.sky.kind) continue;
        const value = sceneBaseValue(next, path);
        const base = sceneBaseValue(scene, path);
        if (value === undefined) continue;
        const restore = (before: unknown) => {
          next = withSceneBaseValue(next, path, before);
          if (unit !== "render") return;
          if (same(before, base)) delete render[field];
          else render[field] = before;
        };
        const keys = scene.animation?.[path]?.keys ?? [];
        if (!same(value, sceneBaseValue(shown, path)))
          routeValue(SCENE_TARGET, { path, base, keys, sample: spec.sample }, value, set, restore);
        else if (!same(value, base)) restore(base);
      }
    }
    if (set.length) animation = animationSet(animation, set, shot);
    if (op.op === "set_environment") {
      const environment = !sameValue(next.environment, scene.environment) ? next.environment : undefined;
      if (environment || animation) out.push({ op: "set_environment", ...(environment ? { environment } : {}), ...(animation ? { animation } : {}) });
    } else if (Object.keys(render).length || animation) {
      out.push({ op: "set_render", ...(Object.keys(render).length ? { render } : {}), ...(animation ? { animation } : {}) });
    }
  }
  return {
    ops: out, unkeyed, baseline,
    ...(shot && entries.length ? { shotEdit: { markerID: shot.id, kind: "key", entries } } : {}),
  };
}

/** I records the displayed values, restoring the baseline on newly keyed properties. */
export function insertKeys(
  scene: Scene,
  ids: readonly string[],
  t: Omit<TimelineEdit, "autoKey">,
  paths?: readonly string[],
  freeFrame = false,
): Routed & { adopted: boolean } {
  const targets = [...new Set(ids)].map((id): [string, readonly string[]] => {
    if (paths) return [id, paths];
    const changed = editPaths(id, t.unkeyed, t.baseline);
    return [id, changed.length ? changed : id === SCENE_TARGET ? sceneChannelPaths(scene) : transformPaths];
  });
  return recordKeyTargets(scene, targets, t, freeFrame ? undefined : scene.timeline.markers.find((m) => m.frame === t.frame));
}

/** Record only the explicitly requested paths, at an anchored shot or a free frame. */
export function insertKeyTargets(
  scene: Scene,
  targets: Readonly<Record<string, readonly string[]>>,
  t: Omit<TimelineEdit, "autoKey"> & { markerID?: string | null; freeFrame?: boolean },
): Routed & { adopted: boolean } {
  let shot: Marker | undefined;
  if (t.freeFrame || t.markerID === null) {
    shot = undefined;
  } else if (typeof t.markerID === "string") {
    shot = scene.timeline.markers.find((m) => m.id === t.markerID);
    if (!shot) return { ops: [], unkeyed: t.unkeyed, baseline: t.baseline, adopted: false };
  } else {
    shot = scene.timeline.markers.find((m) => m.frame === t.frame);
  }
  return recordKeyTargets(scene, Object.entries(targets), t, shot, t.freeFrame);
}

function recordKeyTargets(
  scene: Scene,
  targets: readonly [string, readonly string[]][],
  t: Omit<TimelineEdit, "autoKey">,
  shot: Marker | undefined,
  preserveFirstSamples = false,
): Routed & { adopted: boolean } {
  let { unkeyed, baseline } = t;
  let adopted = false;
  const items: ObjectUpdate[] = [];
  const settings: SceneSetting[] = [];
  const entries: ShotEntry[] = [];
  const frame = shot?.frame ?? t.frame;
  const others = !!shot && scene.timeline.markers.some((m) => m.frame !== frame);

  const record = (id: string, track: Track, value: unknown, object?: SceneObject): ShotEntry => {
    const before = preserveFirstSamples && !track.keys.length ? track.base : baseline[id]?.[track.path];
    if (!track.keys.length && before === undefined && others) adopted = true;
    const entry = shotEntry(id, { path: track.path, value, before: before ?? track.base }, object);
    if (shot) entries.push(entry);
    return entry;
  };
  for (const [id, paths] of targets) {
    const requested = new Set(paths);
    const keyed: string[] = [];
    if (id === SCENE_TARGET) {
      let base = scene;
      const shown = shownAt(scene, frame, unkeyed);
      let render: Partial<Scene["render"]> = {};
      for (const unit of sceneUnits) {
        const set: Patch["set"] = [];
        for (const path of requested) {
          const spec = sceneChannelOf(path, scene);
          if (spec?.unit !== unit) continue;
          const keys = scene.animation?.[path]?.keys ?? [];
          const value = sceneBaseValue(shown, path);
          if (value === undefined) continue;
          const track = { path, keys, base: sceneBaseValue(scene, path), sample: spec.sample };
          const entry = record(id, track, value);
          set.push(...keysFor(scene, frame, spec.sample, keys, entry, shot, preserveFirstSamples));
          if (!keys.length && !sameValue(entry.before, track.base)) {
            base = withSceneBaseValue(base, path, entry.before);
            if (unit === "render") render = { ...render, ...renderField(base, path) };
          }
          keyed.push(path);
        }
        if (!set.length) continue;
        const animation = animationSet(undefined, set, shot);
        if (unit === "environment") {
          settings.push({ op: "set_environment", animation, ...(base.environment !== scene.environment ? { environment: base.environment } : {}) });
        } else {
          settings.push({ op: "set_render", animation, ...(Object.keys(render).length ? { render } : {}) });
        }
      }
    } else {
      const o = scene.objects.find((x) => x.id === id);
      if (!o) continue;
      const shown = withUnkeyed(evaluateObject(o, frame), unkeyed[id]);
      const writes: KeyWrite[] = [];
      for (const path of requested) {
        const spec = objectSpec(o, path);
        const value = baseValue(shown, path);
        if (!spec || value === undefined) continue;
        writes.push(record(id, {
          path, keys: o.animation?.[path]?.keys ?? [], base: baseValue(o, path), sample: spec.sample,
        }, value, o));
        keyed.push(path);
      }
      const item = keyObject(scene, o, frame, writes, shot, preserveFirstSamples);
      if (item) items.push(item);
    }
    unkeyed = without(unkeyed, id, keyed);
    baseline = without(baseline, id, keyed);
  }
  return {
    ops: [...updates(items), ...settings], unkeyed, baseline, adopted,
    ...(shot && entries.length ? { shotEdit: { markerID: shot.id, kind: "key", entries } } : {}),
  };
}

export type KeyTabScope = "object" | SceneUnit | "none";

export function keyTabScope(tab: PropertiesTab): KeyTabScope {
  if (tab === "output") return "none";
  if (tab === "environment" || tab === "render") return tab;
  return "object";
}

export function resolveKeyTargets(
  scene: Scene,
  selected: readonly string[],
  propertiesTab: PropertiesTab,
  unkeyed: PathValues,
  baseline: PathValues,
): { ids: string[]; paths?: string[] } | null {
  const scope = keyTabScope(propertiesTab);
  if (scope === "none") return null;
  const changed = editPaths(SCENE_TARGET, unkeyed, baseline);
  if (scope === "object") {
    if (selected.length) return { ids: [...selected] };
    return changed.length ? { ids: [SCENE_TARGET], paths: changed } : null;
  }
  const paths = changed.filter((p) => sceneChannelUnit(p) === scope);
  if (paths.length) return { ids: [SCENE_TARGET], paths };
  if (scope === "environment") {
    return { ids: [SCENE_TARGET], paths: sceneChannelPaths(scene).filter((p) => sceneChannelUnit(p) === "environment") };
  }
  const exposure = scene.environment.sky.kind !== "physical" ? "render.exposure_ev"
    : scene.render.exposure_mode === "manual" ? "render.exposure_ev100" : "render.exposure_compensation";
  return { ids: [SCENE_TARGET], paths: [exposure] };
}

export function resolveDeleteKeyTargets(
  scene: Scene,
  selected: readonly string[],
  propertiesTab: PropertiesTab,
): { ids: string[]; paths?: string[] } | null {
  const scope = keyTabScope(propertiesTab);
  if (scope === "none") return null;
  if (scope === "object") return selected.length ? { ids: [...selected] } : null;
  const paths = Object.keys(scene.animation ?? {}).filter((path) => sceneChannelUnit(path) === scope);
  return paths.length ? { ids: [SCENE_TARGET], paths } : null;
}

/** Rebuild the guarded keys from the fresh timeline while keeping unrelated writes. */
export function rebaseShotEdit(
  scene: Scene,
  intent: Intent,
  options?: { latestBaseUnits?: ReadonlySet<string> },
): Intent | null {
  const edit = intent.shotEdit;
  if (!edit) return null;
  const shot = scene.timeline.markers.find((m) => m.id === edit.markerID);
  if (!shot) return null;
  const updatedEntries = new Map<ShotEntry, ShotEntry>();
  const rebuild = (id: string, animation: AnimationPatch, unit?: SceneUnit, o?: SceneObject) => {
    const paths = new Set(animation.set?.map((k) => k.path));
    const entries = edit.entries.filter((e) => e.id === id && paths.has(e.path) && (!unit || sceneChannelUnit(e.path) === unit));
    if (!entries.length) return undefined;
    const rebuilt = new Set(entries.map((e) => e.path));
    const set = (animation.set ?? []).filter((key) => !rebuilt.has(key.path));
    const latestPaths: string[] = [];
    let baseTransform: SceneTransform | undefined;
    for (const entry of entries) {
      const { path } = entry;
      const spec = o ? objectSpec(o, path) : sceneChannelOf(path, scene);
      if (!spec) return undefined;
      const keys = (o ? o.animation : scene.animation)?.[path]?.keys ?? [];
      const entryUnit = o ? channelUnit(id, path) : sceneChannelUnit(path);
      let updated = entry;
      if (entryUnit && options?.latestBaseUnits?.has(entryUnit)) {
        updated = { ...entry, before: o ? baseValue(o, path) : sceneBaseValue(scene, path) };
        if (o && entry.baseTransform) {
          baseTransform ??= entry.baseTransform;
          updated.baseTransform = o.transform;
        }
        updatedEntries.set(entry, updated);
        latestPaths.push(path);
      }
      set.push(...keysFor(scene, shot.frame, spec.sample, keys, updated, shot));
    }
    return { animation: { ...animation, set, marker_id: shot.id }, latestPaths, baseTransform };
  };

  const ops: WireOp[] = [];
  for (const op of intent.ops) {
    if (op.op === "update_objects") {
      const items: ObjectUpdate[] = [];
      for (const u of op.updates) {
        if (u.animation?.marker_id !== shot.id) {
          items.push(u);
          continue;
        }
        if (edit.kind === "only_in_shot") {
          const [write] = onlyInShot(scene, u.object_id, shot.id);
          if (write?.op !== "update_objects") return null;
          items.push(...write.updates);
          continue;
        }
        const o = scene.objects.find((x) => x.id === u.object_id);
        const rebuilt = o && rebuild(u.object_id, u.animation, undefined, o);
        if (!rebuilt) return null;
        let next = u;
        if (u.transform && rebuilt.baseTransform) {
          const transform = { ...u.transform };
          // The wire field is a full transform. Refresh sibling fields it only echoed.
          for (const field of transformFields)
            if (same(transform[field], rebuilt.baseTransform[field])) transform[field] = o.transform[field];
          next = { ...next, transform };
        }
        for (const path of rebuilt.latestPaths) next = withBase(next, o, path, baseValue(o, path));
        items.push({ ...next, animation: rebuilt.animation });
      }
      ops.push({ ...op, updates: items });
    } else if ((op.op === "set_environment" || op.op === "set_render") && op.animation?.marker_id === shot.id) {
      const rebuilt = rebuild(SCENE_TARGET, op.animation, op.op === "set_environment" ? "environment" : "render");
      if (!rebuilt) return null;
      const { animation, latestPaths } = rebuilt;
      if (!latestPaths.length) {
        ops.push({ ...op, animation });
      } else if (op.op === "set_environment") {
        ops.push({ op: "set_environment", animation });
      } else {
        const render = { ...op.render };
        for (const path of latestPaths) delete render[path.slice("render.".length) as keyof typeof render];
        ops.push({ op: "set_render", animation, ...(Object.keys(render).length ? { render } : {}) });
      }
    } else {
      ops.push(op);
    }
  }
  return { ...intent, ops, shotEdit: { ...edit, entries: edit.entries.map((entry) => updatedEntries.get(entry) ?? entry) } };
}

/**
 * The editor's values after the scene changed: unkeyed ones of objects or
 * channels gone go, and so does a baseline once the property has a channel
 * or its base value is back to it (an undo). The same objects when nothing
 * goes.
 */
export function pruneEdits(
  scene: Scene,
  unkeyed: PathValues,
  baseline: PathValues,
  preserveUnkeyedWithoutKeys = false,
  canKeyBone?: (object: SceneObject, bone: string) => boolean,
): { unkeyed: PathValues; baseline: PathValues } {
  const byID = new Map(scene.objects.map((o) => [o.id, o]));
  const prune = (values: PathValues, isBaseline: boolean) => {
    let out = values;
    for (const [id, paths] of Object.entries(values)) {
      const o = byID.get(id);
      const animation = id === SCENE_TARGET ? scene.animation : o?.animation;
      const drop = Object.entries(paths).filter(([path, value]) => {
        const spec = id === SCENE_TARGET ? sceneChannelOf(path, scene) : o && objectSpec(o, path);
        if (!spec) return true;
        const bone = o && bonePath(path);
        if (o && bone && canKeyBone && !canKeyBone(o, bone.key)) return true;
        const keyed = !!animation?.[path];
        const base = o ? baseValue(o, path) : sceneBaseValue(scene, path);
        return isBaseline ? keyed || same(base, value) : !keyed && !preserveUnkeyedWithoutKeys;
      }).map(([path]) => path);
      if (drop.length) out = without(out, id, drop);
    }
    return out;
  };
  return { unkeyed: prune(unkeyed, false), baseline: prune(baseline, true) };
}

/**
 * The baselines kept in these units dropped: another tab or the assistant
 * wrote them, so the value before is no longer what the base held. The same
 * object when none were kept.
 */
export function forgetUnits(
  values: PathValues,
  units: readonly string[],
): PathValues {
  let out = values;
  for (const u of units) {
    if (u === "environment" || u === "render") {
      out = without(out, SCENE_TARGET, Object.keys(out[SCENE_TARGET] ?? {}).filter((p) => sceneChannelUnit(p) === u));
      continue;
    }
    const unit = objectOfUnit(u);
    const paths = unit && out[unit.id];
    if (paths)
      out = without(
        out,
        unit.id,
        Object.keys(paths).filter((p) => inContentUnit(p) === unit.content),
      );
  }
  return out;
}

/** How the properties show path on o at frame (Blender's colours): keyed here, keyed elsewhere, or changed without a key. */
export type KeyState = "key" | "animated" | "changed";

/** Outliner status comes from the snapshot, before evaluation strips animation tracks. */
export function objectKeyStatusAt(stored: Scene, frame: number, unkeyed?: PathValues): ReadonlyMap<string, KeyState> {
  const status = new Map<string, KeyState>();
  for (const object of stored.objects) {
    if (Object.values(unkeyed?.[object.id] ?? {}).some((value) => value !== undefined)) {
      status.set(object.id, "changed");
      continue;
    }
    const channels = Object.values(object.animation ?? {});
    if (channels.some(({ keys }) => keys.some((key) => key.frame === frame))) status.set(object.id, "key");
    else if (channels.some(({ keys }) => keys.length > 0)) status.set(object.id, "animated");
  }
  return status;
}

export function keyStateOf(
  o: SceneObject,
  path: string,
  frame: number,
  unkeyed: PathValues,
): KeyState | undefined {
  return channelKeyState(o.id, o.animation, path, frame, unkeyed);
}

export function sceneKeyStateOf(scene: Scene, path: string, frame: number, unkeyed: PathValues): KeyState | undefined {
  return channelKeyState(SCENE_TARGET, scene.animation, path, frame, unkeyed);
}

function channelKeyState(
  id: string,
  animation: Scene["animation"],
  path: string,
  frame: number,
  unkeyed: PathValues,
): KeyState | undefined {
  if (unkeyed[id]?.[path] !== undefined) return "changed";
  const ch = animation?.[path];
  if (!ch) return undefined;
  return ch.keys.some((k) => k.frame === frame) ? "key" : "animated";
}

/** Alt+I removes direct keys at any frame. An empty track disappears. */
export function deleteKeysAt(
  scene: Scene,
  ids: readonly string[],
  frame: number,
  paths?: readonly string[],
): SceneOperation[] {
  const deletions = (animation: Scene["animation"]) =>
    Object.entries(animation ?? {})
      .filter(([path, ch]) => (!paths || paths.includes(path)) && ch.keys.some((k) => k.frame === frame))
      .map(([path]) => ({ path, frame }));

  const objectOps = updates(scene.objects.flatMap((o) => {
    if (!ids.includes(o.id)) return [];
    const del = deletions(o.animation);
    return del.length ? [{ object_id: o.id, animation: { delete: del } }] : [];
  }));
  if (!ids.includes(SCENE_TARGET)) return objectOps;
  const del = deletions(scene.animation);
  return [...objectOps, ...sceneUnits.flatMap((unit) => {
    const keys = del.filter(({ path }) => sceneChannelUnit(path) === unit);
    return keys.length ? [sceneSetting(unit, { delete: keys })] : [];
  })];
}
