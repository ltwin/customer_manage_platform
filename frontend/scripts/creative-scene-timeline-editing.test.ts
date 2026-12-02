import test from "node:test";
import assert from "node:assert/strict";
import { Vector3 } from "three";
import type {
  CommandReceipt,
  Marker,
  Scene,
  SceneDocument,
  SceneObject,
} from "../src/creative-scene/api.ts";
import { localPose } from "../src/creative-scene/editing.ts";
import { clearParent } from "../src/creative-scene/grouping.ts";
import { applyOps, mergeLight, worldAreaScale, type WireOp } from "../src/creative-scene/state/apply.ts";
import { atFrame, createEditorStore } from "../src/creative-scene/state/sceneStore.ts";
import {
  SceneSession,
  type Clock,
  type Transport,
} from "../src/creative-scene/state/sync.ts";
import { worldOf } from "../src/creative-scene/state/world.ts";
import { SCENE_TARGET } from "../src/creative-scene/timeline/channels.ts";
import {
  evaluateAt,
  shownAt,
} from "../src/creative-scene/timeline/evaluate.ts";
import {
  forgetUnits,
  insertKeys,
  pruneEdits,
  resolveKeyTargets,
  sceneKeyStateOf,
  routeEdit,
  type TimelineEdit,
} from "../src/creative-scene/timeline/keys.ts";

// The editor's edit routing and baselines (scene-timeline-shots task 4.1,
// design「编辑分流」), and the entries that compute from the current
// picture.

const id = (n: number) => `sobj_${String(n).padStart(21, "0")}`;
const shot = (n: number, frame: number): Marker => ({
  id: `smk_${String(n).padStart(21, "0")}`,
  name: "",
  frame,
  camera_object_id: "",
});
const subject = id(2);
const object = (
  n: number,
  kind: SceneObject["kind"],
  extra: Partial<SceneObject> = {},
): SceneObject => ({
  id: id(n),
  kind,
  name: "",
  parent_id: null,
  order: n,
  transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
  visible: true,
  locked: false,
  ...extra,
});
const at = (x: number, y = 0, z = 0) => [x, y, z];
const box = (n: number, extra: Partial<SceneObject> = {}) =>
  object(n, "primitive", {
    primitive: { builtin: "box@1", params: {} },
    ...extra,
  });

function sceneOf(objects: SceneObject[], markers: Marker[]): Scene {
  return {
    environment: {
      sky: {
        kind: "procedural",
        sun_elevation_deg: 35,
        sun_azimuth_deg: 135,
        turbidity: 3,
      },
      ambient: { color: "#ffffff", intensity: 0.4 },
      fog: null,
    },
    render: {
        mode: "clay", engine: "workbench", resolution: "2k", transparent_background: false,
        exposure_ev: 0, exposure_ev100: 15, exposure_mode: "ambient", exposure_compensation: 0,
      },
    timeline: { fps: 24, markers },
    objects,
  };
}
const shots = [shot(1, 0), shot(2, 10), shot(3, 20)];
const apply = (s: Scene, ops: WireOp[]) =>
  applyOps({ title: "场景", scene: s }, ops).scene;
const move = (x: number, z = 0): WireOp => ({
  op: "update_objects",
  updates: [
    {
      object_id: subject,
      transform: {
        position: at(x, 0, z),
        rotation: [0, 0, 0, 1],
        scale: [1, 1, 1],
      },
    },
  ],
});
const position = (s: Scene, frame: number) =>
  evaluateAt(s, frame).objects.find((o) => o.id === subject)!.transform
    .position;
const edit = (extra: Partial<TimelineEdit> = {}): TimelineEdit => ({
  frame: 10,
  autoKey: false,
  unkeyed: {},
  baseline: {},
  ...extra,
});

test("AC-1 & AC-2: moved then I or moved with auto keying writes a single key at current frame and restores base", () => {
  for (const markers of [[], shots]) {
    const s = sceneOf([box(2)], markers);
    // Off: the base value moves globally, the value before is kept in baseline.
    const off = routeEdit(s, [move(0, -2)], edit());
    assert.deepEqual(off.baseline, {
      [subject]: { "transform.position": at(0) },
    });
    const moved = apply(s, off.ops);
    assert.deepEqual(position(moved, 0), at(0, 0, -2), "base moved globally first");
    const i = insertKeys(moved, [subject], { ...edit(), baseline: off.baseline });
    assert.deepEqual(i.baseline, {}, "I uses the baseline up");
    const keyed = apply(moved, i.ops);
    assert.deepEqual(
      keyed.objects[0].animation?.["transform.position"].keys.map((k) => [k.frame, k.value]),
      [[10, at(0, 0, -2)]],
    );
    assert.deepEqual(
      keyed.objects[0].transform.position,
      at(0),
      "the default base value goes back",
    );

    // On: the same single-frame key at once, identically for 0 shots and N shots.
    const on = routeEdit(s, [move(0, -2)], edit({ autoKey: true }));
    assert.deepEqual(on.baseline, {});
    const direct = apply(s, on.ops);
    assert.deepEqual(direct.objects[0].animation, keyed.objects[0].animation);
    assert.deepEqual(direct.objects[0].transform.position, at(0));
  }
});

test("I without a baseline keys the current value at the current frame only", () => {
  const s = sceneOf(
    [
      box(2, {
        transform: {
          position: at(3),
          rotation: [0, 0, 0, 1],
          scale: [1, 1, 1],
        },
      }),
    ],
    shots,
  );
  const i = insertKeys(s, [subject], edit());
  const keyed = apply(s, i.ops);
  assert.deepEqual(
    Object.keys(keyed.objects[0].animation ?? {}).sort(),
    ["transform.position", "transform.rotation", "transform.scale"],
    "an object changed nowhere keys its transform",
  );
  assert.deepEqual(
    keyed.objects[0].animation?.["transform.position"].keys.map((k) => [k.frame, k.value]),
    [[10, at(3)]],
  );
});

test("a keyed property waits unkeyed with auto keying off and takes a single-frame key on", () => {
  let s = sceneOf([box(2)], shots);
  s = apply(s, insertKeys(s, [subject], edit()).ops);
  const off = routeEdit(s, [move(5)], edit());
  assert.deepEqual(off.ops, [], "nothing is sent");
  assert.deepEqual(off.unkeyed, { [subject]: { "transform.position": at(5) } });
  assert.deepEqual(
    shownAt(s, 10, off.unkeyed).objects[0].transform.position,
    at(5),
    "the editor shows it",
  );
  assert.deepEqual(
    atFrame(20),
    { frame: 20, unkeyed: {}, baseline: {} },
    "another frame drops it",
  );
  const i = insertKeys(s, [subject], { ...edit(), unkeyed: off.unkeyed });
  assert.deepEqual(i.unkeyed, {});
  assert.deepEqual(position(apply(s, i.ops), 10), at(5));

  const on = routeEdit(
    s,
    [move(6)],
    edit({ autoKey: true, unkeyed: off.unkeyed }),
  );
  assert.deepEqual(on.unkeyed, {});
  assert.deepEqual(on.ops, [
    {
      op: "update_objects",
      updates: [
        {
          object_id: subject,
          animation: {
            set: [{ path: "transform.position", frame: 10, value: at(6), interp: "linear" }],
          },
        },
      ],
    },
  ]);
});

test("a move of a keyed object writes no part of its stored transform", () => {
  let s = sceneOf([box(2)], shots);
  // Rotation keyed, position not: the gizmo hands back the shown rotation.
  s = apply(s, [
    {
      op: "update_objects",
      updates: [
        {
          object_id: subject,
          animation: {
            set: shots.map((m) => ({
              path: "transform.rotation",
              frame: m.frame,
              value:
                m.frame === 10
                  ? [0, 0.7071067811865476, 0, 0.7071067811865476]
                  : [0, 0, 0, 1],
            })),
          },
        },
      ],
    },
  ]);
  const shown = evaluateAt(s, 10).objects[0].transform;
  const r = routeEdit(
    s,
    [
      {
        op: "update_objects",
        updates: [
          { object_id: subject, transform: { ...shown, position: at(4) } },
        ],
      },
    ],
    edit(),
  );
  const moved = apply(s, r.ops);
  assert.deepEqual(
    moved.objects[0].transform.rotation,
    [0, 0, 0, 1],
    "the stored rotation stays",
  );
  assert.deepEqual(moved.objects[0].transform.position, at(4));
});

test("a baseline goes when its property is keyed elsewhere, undone, or its object changed elsewhere", () => {
  const s = sceneOf([box(2), box(3)], shots);
  const off = routeEdit(s, [move(7)], edit());
  const moved = apply(s, off.ops);
  assert.equal(
    pruneEdits(moved, {}, off.baseline).baseline,
    off.baseline,
    "nothing to drop",
  );

  // Keyed for another reason (the assistant, another tab).
  const keyed = apply(moved, insertKeys(moved, [subject], edit()).ops);
  assert.deepEqual(pruneEdits(keyed, {}, off.baseline).baseline, {});
  // An undo takes the base value back to it.
  assert.deepEqual(pruneEdits(s, {}, off.baseline).baseline, {});
  // Another tab or the assistant changed the object's placement unit; its content unit leaves it.
  assert.equal(
    forgetUnits(off.baseline, [`object:${subject}:content`]),
    off.baseline,
  );
  assert.deepEqual(forgetUnits(off.baseline, [`object:${subject}`]), {});
  // Unkeyed values of a channel gone go too.
  assert.deepEqual(
    pruneEdits(s, { [subject]: { "transform.position": at(1) } }, {}).unkeyed,
    {},
  );
});

// --- the session tells the editor which units a read moved -----------------

test("a read reports the units someone else moved", async () => {
  const s = sceneOf([box(2)], shots);
  const revs = (r: string) => ({
    meta: "1",
    environment: "1",
    render: "1",
    timeline: "3",
    objects: "3",
    [`object:${subject}`]: r,
    [`object:${subject}:content`]: "3",
  });
  let doc: SceneDocument = {
    id: "cwdoc_1",
    type_key: "scene",
    title: "场景",
    revision: "3",
    content_revision_id: "ccrv_1",
    unit_revs: revs("3"),
    trashed_at: null,
    created_at: "",
    updated_at: "",
    scene: s,
    models: {},
  };
  const transport: Transport = {
    read: () => Promise.resolve(structuredClone(doc)),
    command: () => new Promise<CommandReceipt>(() => {}),
  };
  // Reads go out at most every 500 ms.
  let now = 0;
  const clock: Clock = {
    now: () => now,
    setTimeout: () => 0,
    clearTimeout: () => {},
    online: () => true,
    hidden: () => false,
  };
  const session = new SceneSession("cwdoc_1", transport, clock);
  await session.start();
  const moved: string[][] = [];
  session.observe({ moved: (units) => moved.push(units) });
  doc = { ...doc, revision: "4", unit_revs: revs("4") };
  now = 1000;
  session.invalidate();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(moved, [[`object:${subject}`]]);
});

// --- entries computed from the current picture ----------------------------

const rig = () => {
  const parent = object(1, "group", {
    animation: {
      "transform.position": {
        keys: [
          { frame: 0, value: at(0), interp: "linear" },
          { frame: 10, value: at(10), interp: "linear" },
        ],
      },
    },
  });
  const child = box(2, {
    parent_id: id(1),
    transform: { position: at(1), rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
  });
  return sceneOf([parent, child], [shot(1, 0), shot(2, 10)]);
};
const worldPosition = (objects: readonly SceneObject[], objectID: string) =>
  new Vector3().setFromMatrixPosition(worldOf(objects)(objectID)).toArray();

test("cameraToView under an animated parent lands where the view is in this shot", () => {
  const s = rig();
  const shown = evaluateAt(s, 10).objects;
  const pose = { position: [12, 1, 0], rotation: [0, 0, 0, 1] };
  const local = localPose(shown, id(1), pose, [1, 1, 1]);
  assert.deepEqual(
    local.position.map((x) => Math.round(x * 1e6) / 1e6),
    [2, 1, 0],
  );
});

test("clearing the parent keeps the world position this shot shows", () => {
  const s = rig();
  const shown = evaluateAt(s, 10).objects;
  const r = clearParent(shown, { selected: [subject], active: subject });
  assert.ok(r && !("error" in r));
  const after = evaluateAt(apply(s, [r.op]), 10).objects;
  assert.deepEqual(
    worldPosition(after, subject),
    worldPosition(shown, subject),
  );
  assert.deepEqual(worldPosition(after, subject), at(11));
});

const threeShots = [shot(1, 0), shot(2, 30), shot(3, 60)];
const sun = "environment.sky.sun_elevation_deg";
const localTime = "environment.sky.local_time";
const fogNear = "environment.fog.near";
const exposure = "render.exposure_ev";
const lightID = id(4);
const degrees = (v: number) => v * (Math.PI / 180);
const spot = () => object(4, "light", { light: mergeLight({ type: "spot" }, { angle: degrees(42), color: "#AABBCC" }) ?? undefined });

test("frame 5 creates one key and restores the baseline with auto key or I", () => {
  const s = sceneOf([box(2)], shots.slice(0, 2));
  const t = edit({ frame: 5 });
  const off = routeEdit(s, [move(7)], t);
  const moved = apply(s, off.ops);
  const manual = insertKeys(moved, [subject], { ...t, baseline: off.baseline });
  const auto = routeEdit(s, [move(7)], { ...t, autoKey: true });
  const patch = manual.ops[0];
  assert.equal(patch.op, "update_objects");
  if (patch.op !== "update_objects") return;
  assert.deepEqual(patch.updates[0].animation, {
    set: [{ path: "transform.position", frame: 5, value: at(7), interp: "linear" }],
  });
  const saved = apply(moved, manual.ops);
  assert.deepEqual(saved, apply(s, auto.ops));
  assert.deepEqual(saved.objects[0].transform.position, at(0));
  assert.deepEqual([0, 10].map((f) => position(saved, f)), [at(7), at(7)]);
});

test("AC-1: auto key writes keyframes directly at current frame even with zero markers or tracks", () => {
  const s = sceneOf([box(2)], []);
  const routed = routeEdit(s, [
    move(7),
    { op: "set_environment", environment: { ...s.environment, ambient: { ...s.environment.ambient, intensity: 1 } } },
    { op: "set_render", render: { exposure_ev: 1, transparent_background: true } },
  ], edit({ autoKey: true }));
  const saved = apply(s, routed.ops);
  // Base values stay untouched; keys are written at frame 10; non-animatable field updates globally.
  assert.deepEqual(saved.objects[0].transform.position, at(0));
  assert.deepEqual(saved.objects[0].animation?.["transform.position"]?.keys.map((k) => [k.frame, k.value]), [[10, at(7)]]);
  assert.equal(saved.environment.ambient.intensity, 0.4);
  assert.deepEqual(saved.animation?.["environment.ambient.intensity"]?.keys.map((k) => [k.frame, k.value]), [[10, 1]]);
  assert.equal(saved.render.exposure_ev, 0);
  assert.equal(saved.render.transparent_background, true);
  assert.deepEqual(saved.animation?.["render.exposure_ev"]?.keys.map((k) => [k.frame, k.value]), [[10, 1]]);
});

test("auto key and I write identical single-frame keys preserving 42 degree base and historical color case", () => {
  const s = sceneOf([spot()], threeShots);
  const update: WireOp = { op: "update_objects", updates: [{ object_id: lightID, light: { angle: degrees(60), color: "#aabbcc" } }] };
  const t = edit({ frame: 30 });
  const off = routeEdit(s, [update], t);
  const moved = apply(s, off.ops);
  const manual = insertKeys(moved, [lightID], { ...t, baseline: off.baseline });
  const auto = routeEdit(s, [update], { ...t, autoKey: true });
  const saved = apply(s, auto.ops);
  assert.deepEqual(saved, apply(moved, manual.ops));
  assert.equal(saved.objects[0].light?.angle, degrees(42));
  assert.equal(saved.objects[0].light?.color, "#AABBCC");
  assert.deepEqual(saved.objects[0].animation?.["light.angle"]?.keys.map((k) => [k.frame, k.value]), [[30, degrees(60)]]);
  assert.deepEqual(saved.objects[0].animation?.["light.color"]?.keys.map((k) => [k.frame, k.value]), [[30, "#aabbcc"]]);
});

test("auto key on an existing track writes only the current frame without anchoring other shots", () => {
  const s = sceneOf([{
    ...spot(),
    animation: { "light.angle": { keys: [{ frame: 10, value: degrees(42), interp: "linear" }] } },
  }], threeShots);
  const r = routeEdit(s, [
    { op: "update_objects", updates: [{ object_id: lightID, light: { angle: degrees(60) } }] },
  ], edit({ frame: 30, autoKey: true }));
  const saved = apply(s, r.ops);
  assert.deepEqual(saved.objects[0].animation?.["light.angle"]?.keys.map((k) => k.frame), [10, 30]);
  assert.deepEqual([10, 30].map((frame) => evaluateAt(saved, frame).objects[0].light?.angle), [42, 60].map(degrees));
});

test("switching light and sky types and disabling fog clears incompatible tracks and drafts", () => {
  const initial = sceneOf([spot()], threeShots);
  const s = apply(initial, [
    { op: "update_objects", updates: [{ object_id: lightID, animation: { set: [
      { path: "light.angle", frame: 30, value: degrees(60) },
      { path: "light.color", frame: 30, value: "#AABBCC" },
    ] } }] },
    { op: "set_environment", environment: {
      ...initial.environment,
      sky: { kind: "physical", date: "2026-11-24" },
      fog: { color: "#AABBCC", near: 1, far: 50 },
    }, animation: { set: [
      { path: sun, frame: 30, value: 15 },
      { path: localTime, frame: 30, value: "09:00" },
      { path: fogNear, frame: 30, value: 10 },
    ] } },
  ]);
  const changed = routeEdit(s, [
    { op: "update_objects", updates: [{ object_id: lightID, light: { type: "point", cast_shadow: true } }] },
    { op: "set_environment", environment: { ...s.environment, sky: initial.environment.sky, fog: null } },
  ], edit({
    frame: 30,
    unkeyed: { [lightID]: { "light.angle": degrees(50), "light.color": "#bbccdd" }, [SCENE_TARGET]: { [localTime]: "13:00", [fogNear]: 5 } },
    baseline: { [lightID]: { "light.penumbra": 0 }, [SCENE_TARGET]: { "environment.fog.far": 50, [exposure]: 0 } },
  }));
  assert.deepEqual(changed.ops, [
    { op: "update_objects", updates: [{ object_id: lightID, light: { type: "point", cast_shadow: true }, animation: { clear: ["light.angle"] } }] },
    { op: "set_environment", environment: { ...s.environment, sky: initial.environment.sky, fog: null }, animation: { clear: [localTime, fogNear] } },
  ]);
  assert.deepEqual(changed.unkeyed, { [lightID]: { "light.color": "#bbccdd" } });
  assert.deepEqual(changed.baseline, { [SCENE_TARGET]: { [exposure]: 0 } });
  const saved = apply(s, changed.ops);
  assert.deepEqual(Object.keys(saved.animation ?? {}), [sun]);
  assert.deepEqual(Object.keys(saved.objects[0].animation ?? {}), ["light.color"]);
});

test("scene edits separate evaluated echoes, drafts and global fields", () => {
  const initial = sceneOf([], threeShots);
  const s = apply(initial, [
    { op: "set_environment", animation: { set: [{ path: sun, frame: 30, value: 12 }] } },
    { op: "set_render", render: { exposure_ev: 0 }, animation: { set: [{ path: exposure, frame: 30, value: 1 }] } },
  ]);
  const current = evaluateAt(s, 30);
  const r = routeEdit(s, [
    { op: "set_environment", environment: { ...current.environment, sky: { ...current.environment.sky, turbidity: 5 } } },
    { op: "set_render", render: { exposure_ev: 2, transparent_background: true } },
  ], edit({ frame: 30 }));
  const applied = apply(s, r.ops);
  assert.equal(applied.environment.sky.turbidity, 5);
  assert.equal(applied.environment.sky.sun_elevation_deg, 35, "evaluated echo doesn't replace the base");
  assert.equal(applied.render.exposure_ev, 0);
  assert.equal(applied.render.transparent_background, true);
  assert.equal(sceneKeyStateOf(applied, exposure, 30, r.unkeyed), "changed");
  assert.equal(shownAt(applied, 30, r.unkeyed).render.exposure_ev, 2);
  const keyed = insertKeys(applied, [SCENE_TARGET], { ...edit({ frame: 30 }), unkeyed: r.unkeyed });
  assert.deepEqual(keyed.ops.map((op) => op.op), ["set_render"]);
  assert.equal(evaluateAt(apply(applied, keyed.ops), 30).render.exposure_ev, 2);
});

test("editing the environment panel preserves the base fog range behind the shown clamp", () => {
  const initial = sceneOf([], threeShots);
  const s = apply(initial, [{
    op: "set_environment",
    environment: { ...initial.environment, fog: { color: "#ffffff", near: 5, far: 10 } },
    animation: { set: threeShots.map(({ frame }) => ({ path: fogNear, frame, value: frame === 30 ? 20 : 5 })) },
  }]);
  const expectedFar = [10, 20.001, 10];
  const farAtShots = (scene: Scene) => threeShots.map(({ frame }) => evaluateAt(scene, frame).environment.fog?.far);
  assert.deepEqual(farAtShots(s), expectedFar);
  const shown = shownAt(s, 30, {}).environment;

  for (const autoKey of [true, false]) {
    const routed = routeEdit(s, [{
      op: "set_environment",
      environment: { ...shown, ambient: { ...shown.ambient, intensity: 2 } },
    }], edit({ frame: 30, autoKey }));
    const [op] = routed.ops;
    assert.ok(op.op === "set_environment");
    if (autoKey) assert.equal(op.environment, undefined);
    const saved = apply(s, routed.ops);
    assert.equal(saved.environment.fog?.far, 10);
    assert.deepEqual(farAtShots(saved), expectedFar);
    assert.equal(saved.environment.ambient.intensity, autoKey ? 0.4 : 2);
    assert.equal(evaluateAt(saved, 30).environment.ambient.intensity, 2);
    if (autoKey) {
      assert.deepEqual(saved.animation?.["environment.ambient.intensity"]?.keys.map((k) => [k.frame, k.value]), [[30, 2]]);
    } else {
      assert.equal(saved.animation?.["environment.ambient.intensity"], undefined);
    }
  }

  const sky = routeEdit(s, [{
    op: "set_environment",
    environment: { ...shown, sky: { ...shown.sky, turbidity: 5 } },
  }], edit({ frame: 30, autoKey: true }));
  const saved = apply(s, sky.ops);
  assert.equal(saved.environment.sky.turbidity, 5);
  assert.equal(saved.environment.fog?.far, 10);
  assert.deepEqual(farAtShots(saved), expectedFar);
});

test("camera and light panels keep stored values when echoing animated fields", () => {
  const cam = object(1, "camera", {
    camera: { focal_mm: 35 },
    animation: { "camera.focal_mm": { keys: [{ frame: 30, value: 85, interp: "linear" }] } },
  });
  const light = spot();
  light.animation = { "light.intensity": { keys: [{ frame: 30, value: 8, interp: "linear" }] } };
  const s = sceneOf([cam, light], threeShots);
  const [shownCamera, shownLight] = evaluateAt(s, 30).objects;
  const routed = routeEdit(s, [{
    op: "update_objects",
    updates: [
      { object_id: cam.id, name: "机位 B", camera: shownCamera.camera },
      { object_id: light.id, light: { ...shownLight.light, cast_shadow: true } },
    ],
  }], edit({ frame: 30 }));
  const [savedCamera, savedLight] = apply(s, routed.ops).objects;
  assert.equal(savedCamera.name, "机位 B");
  assert.equal(savedCamera.camera?.focal_mm, 35);
  assert.equal(savedLight.light?.cast_shadow, true);
  assert.equal(savedLight.light?.intensity, light.light?.intensity);
});

test("switching light types converts the intensity track, the stored base and drafts", () => {
  const intensity = "light.intensity";
  const light = object(4, "light", {
    light: { type: "area", intensity: 10000, width: 0.25, height: 0.25 },
    animation: {
      [intensity]: { keys: [
        { frame: 0, value: 10000, interp: "linear" },
        { frame: 30, value: 20000, interp: "ease_in" },
      ] },
      "light.angle": { keys: [{ frame: 0, value: degrees(42), interp: "linear" }] },
    },
  });
  const area = sceneOf([light], threeShots);
  const retype = (s: Scene, type: NonNullable<SceneObject["light"]>["type"], t = edit({ frame: 30, autoKey: true })) => {
    const { objects } = shownAt(s, t.frame, t.unkeyed);
    const shown = objects[0].light;
    assert.ok(shown);
    const scale = worldAreaScale(objects, light.id);
    const converted = mergeLight(shown, { type }, scale, scale);
    assert.ok(converted);
    return routeEdit(s, [{ op: "update_objects", updates: [{ object_id: light.id, light: { type, intensity: converted.intensity } }] }], t);
  };
  const converted = retype(area, "point", edit({
    frame: 30, autoKey: true,
    unkeyed: { [light.id]: { [intensity]: 18000 } },
    baseline: { [light.id]: { [intensity]: 8000 } },
  }));
  const [op] = converted.ops;
  assert.ok(op.op === "update_objects");
  const patch = op.updates[0].animation;
  assert.ok(patch);
  assert.equal(Object.hasOwn(patch, "marker_id"), false);
  assert.deepEqual(patch.set, [
    { path: intensity, frame: 0, value: 625, interp: "linear" },
    { path: intensity, frame: 30, value: 1000, interp: "ease_in" },
  ]);
  assert.deepEqual(patch.clear, ["light.angle"]);
  assert.equal(converted.unkeyed[light.id]?.[intensity], 1000);
  assert.equal(converted.baseline[light.id]?.[intensity], 500);
  const point = apply(area, converted.ops);
  assert.equal(point.objects[0].light?.intensity, 625);
  assert.equal(point.objects[0].animation?.["light.angle"], undefined);

  const roundTrip = apply(point, retype(point, "area").ops);
  assert.equal(roundTrip.objects[0].light?.intensity, 10000);
  assert.deepEqual(roundTrip.objects[0].animation?.[intensity].keys.map((key) => key.value), [10000, 16000]);

  const scaled = routeEdit(point, [{
    op: "update_objects",
    updates: [{
      object_id: light.id,
      transform: { ...light.transform, scale: [2, 1, 1] },
      light: { type: "area" },
    }],
  }], edit({ frame: 30 }));
  const scaledArea = apply(point, scaled.ops).objects[0];
  assert.equal(scaledArea.light?.intensity, 5000);
  assert.deepEqual(scaledArea.animation?.[intensity].keys.map((key) => key.value), [5000, 8000]);

  const directional = apply(area, retype(area, "directional").ops);
  assert.equal(directional.objects[0].light?.intensity, 1000);
  assert.deepEqual(directional.objects[0].animation?.[intensity].keys.map((key) => key.value), [1000, 1000]);

  const animatedScale = sceneOf([{
    ...light,
    light: { ...light.light, type: "area", intensity: 4000 },
    animation: { "transform.scale": { keys: [{ frame: 30, value: [2, 1, 1], interp: "linear" }] } },
  }], threeShots);
  const pointFromAnimatedScale = apply(animatedScale, retype(animatedScale, "point").ops);
  assert.equal(pointFromAnimatedScale.objects[0].light?.intensity, 250);
});

test("I resolves selected objects, pending scene edits and the active exposure field", () => {
  const s = sceneOf([spot()], threeShots);
  const changed = { [SCENE_TARGET]: { [sun]: 35, [exposure]: 0 } };
  assert.deepEqual(resolveKeyTargets(s, [lightID], "object", {}, changed), { ids: [lightID] });
  assert.equal(resolveKeyTargets(s, [], "object", {}, {}), null);
  assert.deepEqual(resolveKeyTargets(s, [], "object", changed, {}), { ids: [SCENE_TARGET], paths: [sun, exposure] });
  assert.deepEqual(resolveKeyTargets(s, [lightID], "environment", {}, changed), { ids: [SCENE_TARGET], paths: [sun] });
  assert.deepEqual(resolveKeyTargets(s, [], "environment", {}, {})?.paths, [
    sun, "environment.sky.sun_azimuth_deg", "environment.ambient.color", "environment.ambient.intensity",
  ]);
  assert.deepEqual(resolveKeyTargets(s, [lightID], "render", {}, {})?.paths, [exposure]);
  const physical: Scene = { ...s, environment: { ...s.environment, sky: { kind: "physical", date: "2026-11-24" } } };
  assert.deepEqual(resolveKeyTargets(physical, [], "render", {}, {})?.paths, ["render.exposure_compensation"]);
  assert.deepEqual(resolveKeyTargets({ ...physical, render: { ...physical.render, exposure_mode: "manual" } }, [], "render", {}, {})?.paths, ["render.exposure_ev100"]);
  assert.deepEqual(resolveKeyTargets(physical, [], "render", changed, {})?.paths, [exposure]);
  assert.deepEqual(forgetUnits(changed, ["environment"]), { [SCENE_TARGET]: { [exposure]: 0 } });
  assert.deepEqual(forgetUnits(changed, ["render"]), { [SCENE_TARGET]: { [sun]: 35 } });
});

test("empty selection on the Environment tab keys the current frame through I, frame switches and reload", () => {
  const s = sceneOf([], threeShots);
  const editor = createEditorStore("auto");
  editor.setState({ ...atFrame(30), propertiesTab: "environment", autoKey: false });
  const t = editor.getState();
  assert.deepEqual(t.selection.selected, []);
  const off = routeEdit(s, [{ op: "set_environment", environment: {
    ...s.environment, sky: { ...s.environment.sky, sun_elevation_deg: 12 },
  } }], t);
  const editing = apply(s, off.ops);
  editor.setState({ unkeyed: off.unkeyed, baseline: off.baseline });
  const keyContext = editor.getState();
  const target = resolveKeyTargets(editing, keyContext.selection.selected, keyContext.propertiesTab, keyContext.unkeyed, keyContext.baseline);
  assert.deepEqual(target, { ids: [SCENE_TARGET], paths: [sun] });
  assert.ok(target);
  const keyed = insertKeys(editing, target.ids, keyContext, target.paths);
  assert.deepEqual(keyed.baseline, {});
  const saved = apply(editing, keyed.ops);
  assert.equal(saved.environment.sky.sun_elevation_deg, 35);
  assert.deepEqual(Object.keys(saved.animation ?? {}), [sun]);
  assert.deepEqual(saved.animation?.[sun]?.keys.map((k) => [k.frame, k.value]), [[30, 12]]);
  const reloaded = JSON.parse(JSON.stringify(saved)) as Scene;
  editor.setState(atFrame(30));
  assert.equal(shownAt(saved, editor.getState().frame, editor.getState().unkeyed).environment.sky.sun_elevation_deg, 12);
  assert.equal(shownAt(reloaded, editor.getState().frame, editor.getState().unkeyed).environment.sky.sun_elevation_deg, 12);
});
