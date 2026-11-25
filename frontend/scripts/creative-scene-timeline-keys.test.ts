import test from "node:test";
import assert from "node:assert/strict";
import type {
  Marker,
  SceneObject,
  SceneOperation,
} from "../src/creative-scene/api.ts";
import {
  applyOps,
  type SceneState,
} from "../src/creative-scene/state/apply.ts";
import { SCENE_TARGET } from "../src/creative-scene/timeline/channels.ts";
import { evaluateAt } from "../src/creative-scene/timeline/evaluate.ts";
import {
  addShot,
  clearChannel,
  duplicateShot,
  deleteKeysAt,
  firstKey,
  isolateShotKeys,
  moveShot,
  nextShotFrame,
  onlyInShot,
  removeShot,
} from "../src/creative-scene/timeline/keys.ts";

const id = (n: number) => `sobj_${String(n).padStart(21, "0")}`;
const shot = (n: number, frame: number): Marker => ({
  id: `smk_${String(n).padStart(21, "0")}`,
  name: "",
  frame,
  camera_object_id: cam,
});
const cam = id(1);
const subject = id(2);
const card = id(3);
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

function scene(markers: Marker[]): SceneState {
  return {
    title: "场景",
    scene: {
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
      objects: [
        object(1, "camera", { camera: { focal_mm: 35 } }),
        object(2, "primitive", {
          primitive: { builtin: "box@1", params: {} },
        }),
        object(3, "primitive", {
          primitive: { builtin: "box@1", params: {} },
        }),
      ],
    },
  };
}

function write(s: SceneState, ops: SceneOperation[]): SceneState {
  assert.ok(ops.length, "the rule wrote nothing");
  return applyOps(s, ops);
}

const shown = (s: SceneState, frame: number, objectID: string) =>
  evaluateAt(s.scene, frame).objects.find((o) => o.id === objectID)!;
const base = (s: SceneState, objectID: string) =>
  s.scene.objects.find((o) => o.id === objectID)!;

const one = shot(1, 0);
const two = shot(2, 10);
const three = shot(3, 20);

test("S1: the first key changes its shot only and keeps the default state", () => {
  let s = scene([one, two, three]);
  s = write(
    s,
    firstKey(s.scene, subject, two.frame, [
      { path: "transform.position", value: at(0, 0, -2), before: at(0) },
    ]),
  );
  assert.deepEqual(shown(s, one.frame, subject).transform.position, at(0));
  assert.deepEqual(
    shown(s, two.frame, subject).transform.position,
    at(0, 0, -2),
  );
  assert.deepEqual(shown(s, three.frame, subject).transform.position, at(0));

  // Off a shot frame the new channel has a single key and the base goes back to its baseline.
  const moved = applyOps(s, [
    {
      op: "update_objects",
      updates: [{ object_id: cam, camera: { focal_mm: 85 } }],
    },
  ]);
  const keyed = write(
    moved,
    firstKey(moved.scene, cam, 15, [
      { path: "camera.focal_mm", value: 85, before: 35 },
    ]),
  );
  assert.equal(
    base(keyed, cam).camera?.focal_mm,
    35,
    "the base value goes back",
  );
  assert.deepEqual(
    base(keyed, cam).animation?.["camera.focal_mm"].keys.map((k) => [
      k.frame,
      k.value,
    ]),
    [[15, 85]],
  );

  assert.deepEqual([0, 10, 20].map((f) => shown(keyed, f, cam).camera?.focal_mm), [85, 85, 85]);

  // Existing anchors already protect the other shots.
  const again = firstKey(keyed.scene, subject, three.frame, [
    { path: "transform.position", value: at(5), before: at(9) },
  ]);
  assert.deepEqual(again, [
    {
      op: "update_objects",
      updates: [
        {
          object_id: subject,
          animation: {
            marker_id: three.id,
            set: [{ path: "transform.position", frame: 20, value: at(5), interp: "linear" }],
          },
        },
      ],
    },
  ]);
});

test("S2a and S2b: a new shot takes the default state, a copy its shot", () => {
  let s = scene([one, two]);
  s = write(
    s,
    firstKey(s.scene, subject, two.frame, [
      { path: "transform.position", value: at(0, 0, -2), before: at(0) },
    ]),
  );
  assert.equal(nextShotFrame(s.scene.timeline.markers), 20);
  const fresh = write(s, addShot(s.scene, three));
  assert.deepEqual(
    shown(fresh, three.frame, subject).transform.position,
    at(0),
  );
  const copy = write(s, duplicateShot(s.scene, two.id, three));
  assert.deepEqual(
    copy.scene.timeline.markers.map((m) => m.frame),
    [0, 10, 20],
  );
  assert.deepEqual(
    shown(copy, three.frame, subject).transform.position,
    at(0, 0, -2),
  );
});

test("new and duplicate shots preserve interpolated exposure at existing shots", () => {
  const source = shot(1, 15);
  const other = shot(2, 50);
  const added = shot(3, 25);
  const exposure = (s: SceneState, frame: number) =>
    evaluateAt(s.scene, frame).render.exposure_ev;

  for (const markers of [[source], [source, other]]) {
    const state = write(scene(markers), [{
      op: "set_render",
      animation: { set: [
        { path: "render.exposure_ev", frame: 0, value: 0 },
        { path: "render.exposure_ev", frame: 100, value: 10 },
      ] },
    }]);
    assert.equal(exposure(state, 15), 1.5);
    for (const [ops, target] of [
      [duplicateShot(state.scene, source.id, added), 1.5],
      [addShot(state.scene, added), 0],
    ] as const) {
      assert.equal(ops[0].op, "set_timeline");
      const render = ops[1];
      assert.ok(render.op === "set_render" && render.animation);
      assert.equal(Object.hasOwn(render.animation, "marker_id"), false);
      const saved = write(state, ops);
      assert.equal(exposure(saved, 15), 1.5);
      assert.equal(exposure(saved, 25), target);
      if (markers.includes(other)) assert.equal(exposure(saved, 50), 5);
    }
  }
});

test("a stored quaternion anchor preserves each component of an interpolated shot", () => {
  const before = write(scene([shot(1, 19), shot(2, 55)]), [{
    op: "update_objects",
    updates: [{
      object_id: subject,
      animation: { set: [
        { path: "transform.rotation", frame: 0, value: [0, 0, 0, 1] },
        { path: "transform.rotation", frame: 60, value: [0, 0.7826081568524138, 0, 0.6225146366376196] },
      ] },
    }],
  }]);
  const want = shown(before, 19, subject).transform.rotation;
  const rotation = [1, 0, 0, 0];
  const after = write(before, firstKey(before.scene, subject, 55, [{
    path: "transform.rotation",
    value: rotation,
    before: base(before, subject).transform.rotation,
  }]));
  assert.deepEqual(shown(after, 55, subject).transform.rotation, rotation);
  assert.ok(shown(after, 19, subject).transform.rotation.every((value, i) => value === want[i]));
});

test("S3 and S4: moving a direct key replaces a free key and removal deletes it", () => {
  let s = scene([one, two, three]);
  s = write(
    s,
    firstKey(s.scene, subject, two.frame, [
      { path: "transform.position", value: at(0, 0, -2), before: at(0) },
    ]),
  );
  // Frame 15 had a key of its own: the moved shot's replaces it.
  s = applyOps(s, [
    {
      op: "update_objects",
      updates: [
        {
          object_id: subject,
          animation: {
            set: [{ path: "transform.position", frame: 15, value: at(7) }],
          },
        },
      ],
    },
  ]);
  const moved = write(s, moveShot(s.scene, two.id, 15));
  assert.deepEqual(shown(moved, 15, subject).transform.position, at(0, 0, -2));
  assert.deepEqual(
    base(moved, subject).animation?.["transform.position"].keys.map(
      (k) => k.frame,
    ),
    [0, 15, 20],
  );
  const removed = write(moved, removeShot(moved.scene, two.id));
  assert.deepEqual(
    base(removed, subject).animation?.["transform.position"].keys.map(
      (k) => k.frame,
    ),
    [0, 20],
  );
  assert.equal(removed.scene.timeline.markers.length, 2);
});

test("S5: clearing a channel keeps what the frame shows", () => {
  let s = scene([one, two]);
  s = write(
    s,
    firstKey(s.scene, subject, two.frame, [
      { path: "transform.position", value: at(4), before: at(0) },
    ]),
  );
  const cleared = write(
    s,
    clearChannel(s.scene, subject, "transform.position", 5),
  );
  assert.equal(base(cleared, subject).animation, undefined);
  assert.deepEqual(base(cleared, subject).transform.position, at(2));
});

test("S6: an object only in a shot stays out of new shots and goes with a copy", () => {
  let s = scene([one, two]);
  s = write(s, onlyInShot(s.scene, card, two.id));
  assert.equal(base(s, card).visible, false);
  assert.equal(shown(s, one.frame, card).visible, false);
  assert.equal(shown(s, two.frame, card).visible, true);
  const fresh = write(s, addShot(s.scene, three));
  assert.equal(shown(fresh, three.frame, card).visible, false);
  const copy = write(s, duplicateShot(s.scene, two.id, three));
  assert.equal(shown(copy, three.frame, card).visible, true);
  // Again on another shot: the old channel is replaced.
  const moved = write(copy, onlyInShot(copy.scene, card, one.id));
  assert.deepEqual(
    [one, two, three].map((m) => shown(moved, m.frame, card).visible),
    [true, false, false],
  );
});

test("shot isolation revisits earlier shots when a later anchor changes their color", () => {
  const markers = [0, 10, 20, 30, 40].map((frame, i) => shot(i + 1, frame));
  const keys = [
    { frame: 3, value: "#141414", interp: "linear" as const },
    { frame: 33, value: "#010101", interp: "linear" as const },
  ];
  // Frame 10 initially agrees. Anchoring 20 changes the rounded red, green and blue at 10.
  const writes = isolateShotKeys({ path: "light.color", sample: "color", base: "#ffffff", keys }, markers, 30, "#040404");
  assert.deepEqual(writes, [
    { frame: 10, value: "#101010", interp: "linear" },
    { frame: 20, value: "#090909", interp: "linear" },
    { frame: 30, value: "#040404", interp: "linear" },
  ]);
});

test("linking a move preserves destination free keys for interpolated object and scene tracks", () => {
  const sun = "environment.sky.sun_elevation_deg";
  const exposure = "render.exposure_ev";
  const intensity = "light.intensity";
  const light = object(4, "light", { light: { type: "point", intensity: 1 } });
  const baseState = scene([one, two, three]);
  const s = write({ ...baseState, scene: { ...baseState.scene, objects: [...baseState.scene.objects, light] } }, [
    { op: "update_objects", updates: [{ object_id: light.id, animation: { set: [
      { path: intensity, frame: 0, value: 0 }, { path: intensity, frame: 20, value: 20 },
    ] } }] },
    { op: "set_environment", animation: { set: [
      { path: sun, frame: 0, value: 0 }, { path: sun, frame: 15, value: 17 }, { path: sun, frame: 20, value: 20 },
    ] } },
    { op: "set_render", animation: { set: [
      { path: exposure, frame: 10, value: 1, interp: "ease_out" }, { path: exposure, frame: 15, value: -1 },
    ] } },
  ]);
  const unlinked = moveShot(s.scene, two.id, 15, false);
  assert.deepEqual(unlinked.map((op) => op.op), ["set_timeline"]);
  assert.deepEqual(write(s, unlinked).scene.animation, s.scene.animation);

  const linked = write(s, moveShot(s.scene, two.id, 15));
  assert.equal(shown(linked, 15, light.id).light?.intensity, 15);
  assert.deepEqual(base(linked, light.id).animation, base(s, light.id).animation);
  assert.deepEqual(linked.scene.animation?.[sun], s.scene.animation?.[sun]);
  assert.deepEqual(linked.scene.animation?.[exposure]?.keys, [{ frame: 15, value: 1, interp: "ease_out" }]);
  const removed = write(linked, removeShot(linked.scene, two.id));
  assert.deepEqual(removed.scene.animation?.[sun]?.keys.map((k) => k.frame), [0, 20]);
  assert.equal(removed.scene.animation?.[exposure], undefined);
});

test("scene tracks take base values on add, samples on duplicate, and allow deletion on shot frames", () => {
  const sun = "environment.sky.sun_elevation_deg";
  const exposure = "render.exposure_ev";
  const s = write(scene([one, two]), [
    { op: "set_environment", animation: { set: [
      { path: sun, frame: 0, value: 20 }, { path: sun, frame: 10, value: 40 },
    ] } },
    { op: "set_render", render: { exposure_ev: 0 }, animation: { set: [{ path: exposure, frame: 5, value: 2 }] } },
  ]);
  const fresh = write(s, addShot(s.scene, three));
  const copy = write(s, duplicateShot(s.scene, two.id, three));
  assert.equal(evaluateAt(fresh.scene, 20).environment.sky.sun_elevation_deg, 35);
  assert.equal(evaluateAt(fresh.scene, 20).render.exposure_ev, 0);
  assert.equal(evaluateAt(copy.scene, 20).environment.sky.sun_elevation_deg, 40);
  assert.equal(evaluateAt(copy.scene, 20).render.exposure_ev, 2);

  const withObject = write(copy, firstKey(copy.scene, subject, 10, [{ path: "visible", before: true, value: false }]));
  const ops = deleteKeysAt(withObject.scene, [SCENE_TARGET, subject], 10);
  assert.deepEqual(ops.map((op) => op.op), ["update_objects", "set_environment"]);
  const deleted = write(withObject, ops);
  assert.equal(evaluateAt(deleted.scene, 10).environment.sky.sun_elevation_deg, 30);
  assert.equal(shown(deleted, 10, subject).visible, true);
  const cleared = write(deleted, clearChannel(deleted.scene, SCENE_TARGET, exposure, 10));
  assert.equal(cleared.scene.animation?.[exposure], undefined);
  assert.equal(cleared.scene.render.exposure_ev, 2);
  assert.deepEqual(cleared.scene.animation?.[sun], deleted.scene.animation?.[sun]);
});
