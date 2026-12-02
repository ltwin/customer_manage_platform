import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type {
  Marker,
  ObjectUpdate,
  Scene,
  SceneObject,
  SceneOperation,
} from "../src/creative-scene/api.ts";
import {
  applyOps,
  withoutNoops,
  type Animation,
  type SceneState,
} from "../src/creative-scene/state/apply.ts";
import { mergeUpdate, touchedUnits } from "../src/creative-scene/state/intents.ts";
import {
  channelLabel,
  channelOf,
  channelUnit,
  objectPaths,
} from "../src/creative-scene/timeline/channels.ts";
import { evaluateAt } from "../src/creative-scene/timeline/evaluate.ts";
import {
  addShot,
  clearChannel,
  firstKey,
  moveShot,
  removeShot,
  routeEdit,
  type TimelineEdit,
} from "../src/creative-scene/timeline/keys.ts";
import { mergePose, type Pose } from "../src/creative-scene/pose/stored.ts";

// scene-pose-mode task 2.1: bone channels in the editor's timeline — the
// shared vectors, the stored form, and S1–S6 on a bone.

type Vectors = {
  tolerance: number;
  pose_cases: {
    name: string;
    pose: Pose;
    animation: Animation;
    expect: { frame: number; pose: Pose }[];
  }[];
  pose_store_cases: {
    name: string;
    pose: Pose;
    patch: NonNullable<ObjectUpdate["pose"]>;
    expect: Pose | null;
  }[];
};
const vectors = JSON.parse(
  readFileSync(
    new URL(
      "../src/creative-scene/timeline/keyframe_eval.gen.json",
      import.meta.url,
    ),
    "utf8",
  ),
) as Vectors;

const id = (n: number) => `sobj_${String(n).padStart(21, "0")}`;
const her = id(2);
const shot = (n: number, frame: number): Marker => ({
  id: `smk_${String(n).padStart(21, "0")}`,
  name: "",
  frame,
  camera_object_id: id(1),
});
const one = shot(1, 0);
const two = shot(2, 10);
const three = shot(3, 20);

const body = (extra: Partial<SceneObject> = {}): SceneObject => ({
  id: her,
  kind: "model_instance",
  name: "",
  parent_id: null,
  order: 2,
  transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
  visible: true,
  locked: false,
  model: { builtin: "body_female@1" },
  ...extra,
});

function scene(markers: Marker[], o: SceneObject = body()): SceneState {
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
      render: { mode: "clay" },
      timeline: { fps: 24, markers },
      objects: [o],
    },
  };
}

function write(s: SceneState, ops: SceneOperation[]): SceneState {
  assert.ok(ops.length, "the rule wrote nothing");
  return applyOps(s, ops);
}

const poseAt = (s: SceneState, frame: number) =>
  evaluateAt(s.scene, frame).objects[0].pose;
const stored = (s: Scene) => s.objects[0];

const raised = [0, 0, 0.5, 0.866025];
const tilted = [0.258819, 0, 0, 0.965926];
const arm = "pose.leftUpperArm.rotation";

test("the evaluator passes the shared pose vectors", () => {
  assert.ok(vectors.pose_cases.length);
  for (const c of vectors.pose_cases) {
    const o = body({ pose: c.pose, animation: c.animation });
    const before = JSON.stringify(o);
    for (const e of c.expect) {
      const got =
        evaluateAt({ ...scene([]).scene, objects: [o] }, e.frame).objects[0]
          .pose ?? {};
      assert.deepEqual(Object.keys(got).sort(), Object.keys(e.pose).sort(), `${c.name} @${e.frame}`);
      for (const [key, want] of Object.entries(e.pose))
        for (const field of ["rotation", "position"] as const) {
          const g = got[key][field];
          const w = want[field];
          assert.equal(!!g, !!w, `${c.name} @${e.frame} ${key}.${field}`);
          w?.forEach((x, i) =>
            assert.ok(
              Math.abs(g![i] - x) <= vectors.tolerance,
              `${c.name} @${e.frame} ${key}.${field}: ${g} vs ${w}`,
            ),
          );
        }
    }
    assert.equal(JSON.stringify(o), before, `${c.name}: the input changed`);
  }
});

test("a merged pose is the server's stored form, value for value and in key order", () => {
  assert.ok(vectors.pose_store_cases.length);
  for (const c of vectors.pose_store_cases)
    assert.equal(
      JSON.stringify(mergePose(c.pose, c.patch) ?? null),
      JSON.stringify(c.expect),
      c.name,
    );
  // Through the projection: an update merges the same way, an add is stored the same.
  const c = vectors.pose_store_cases[0];
  const s = applyOps(scene([], body({ pose: c.pose })), [
    { op: "update_objects", updates: [{ object_id: her, pose: c.patch }] },
  ]);
  assert.equal(JSON.stringify(stored(s.scene).pose), JSON.stringify(c.expect));
  const added = applyOps({ ...scene([]), scene: { ...scene([]).scene, objects: [] } }, [
    {
      op: "add_objects",
      objects: [body({ pose: { neck: { rotation: [0, 0, 0, -1] }, head: { rotation: [0, 0, -0.5, -0.866025] } } })],
    },
  ]);
  assert.deepEqual(stored(added.scene).pose, { head: { rotation: [0, 0, 0.5, 0.866025] } });

  // Boundary quaternion whose second normalize+round would drift w from 0.999549 to 0.999548:
  // must stay at the first-pass value when other bones or fields are merged later.
  const boundary = [0.00902564849544323, -0.025572670737089156, 0.012936762843468633, 0.9995485062505675];
  const want = [0.009026, -0.025573, 0.012937, 0.999549];
  const step1 = applyOps(scene([]), [
    { op: "update_objects", updates: [{ object_id: her, pose: { leftUpperArm: { rotation: boundary } } }] },
  ]);
  assert.deepEqual(stored(step1.scene).pose?.leftUpperArm?.rotation, want);
  const step2 = applyOps(step1, [
    { op: "update_objects", updates: [{ object_id: her, pose: { head: { rotation: tilted } } }] },
  ]);
  assert.deepEqual(stored(step2.scene).pose?.leftUpperArm?.rotation, want, "untouched bone never re-rounded on subsequent merge");
});

test("bone paths resolve on a model instance only, in its content unit", () => {
  for (const [path, sample] of [
    [arm, "quaternion"],
    ["pose.hips.position", "vector"],
    ["pose.node:0.rotation", "quaternion"],
    ["pose.node:41.rotation", "quaternion"],
  ] as const) {
    assert.equal(channelOf(path, "model_instance")?.sample, sample, path);
    assert.equal(channelOf(path, "primitive"), undefined, path);
    assert.equal(channelUnit(her, path), `object:${her}:content`, path);
  }
  for (const path of [
    "pose.leftArm.rotation",
    "pose.spine.position",
    "pose.node:01.rotation",
    "pose.node:+3.rotation",
    "pose.node:-0.rotation",
    "pose.node:+0.rotation",
    "pose.node:-1.rotation",
    "pose.node:3.position",
    "pose.node:.rotation",
    "pose.hips",
    "pose",
  ])
    assert.equal(channelOf(path, "model_instance"), undefined, path);
  assert.equal(channelLabel(arm), "左上臂旋转");
  assert.equal(channelLabel("pose.hips.position"), "骨盆位移");
  assert.equal(channelLabel("pose.rightIndexProximal.rotation"), "右食指近节旋转");
  assert.equal(channelLabel("pose.node:7.rotation"), "节点 7 旋转");
  const o = body({
    pose: { hips: { position: [0, 0.1, 0] }, head: { rotation: tilted } },
    animation: { [arm]: { keys: [{ frame: 0, value: raised, interp: "linear" }] } },
  });
  assert.deepEqual(objectPaths(o).filter((p) => p.startsWith("pose.")), [
    "pose.head.rotation",
    "pose.hips.position",
    arm,
  ]);
  const units = touchedUnits(
    { op: "update_objects", updates: [{ object_id: her, pose: { head: null } }] },
    scene([]),
  );
  assert.deepEqual(units, [`object:${her}:content`]);
});

test("AC-1 & AC-2: firstKey on bones keys only target frame and preserves base pose; shot CRUD has zero pose side effects", () => {
  let s = scene([one, two, three], body({ pose: { head: { rotation: tilted } } }));
  s = write(
    s,
    firstKey(s.scene, her, two.frame, [
      { path: arm, value: raised, before: [0, 0, 0, 1] },
      { path: "pose.head.rotation", value: [0, 0, 0, 1], before: tilted },
    ]),
  );
  assert.deepEqual(poseAt(s, two.frame), { leftUpperArm: { rotation: raised } });
  assert.deepEqual(stored(s.scene).animation?.[arm]?.keys.map((k) => k.frame), [10]);
  assert.deepEqual(stored(s.scene).animation?.["pose.head.rotation"]?.keys.map((k) => k.frame), [10]);
  assert.deepEqual(stored(s.scene).pose, { head: { rotation: tilted } }, "the base pose stays");

  // Adding a shot is pure set_timeline: zero bone keyframes inserted or altered.
  const addOps = addShot(s.scene, shot(4, 30));
  assert.deepEqual(addOps.map((o) => o.op), ["set_timeline"]);
  const fresh = write(s, addOps);
  assert.deepEqual(stored(fresh.scene).animation, stored(s.scene).animation);
});

test("moveShot and removeShot leave bone keyframes untouched; clearChannel bakes current frame into base pose", () => {
  let s = scene([one, two, three]);
  s = write(
    s,
    firstKey(s.scene, her, two.frame, [
      { path: "pose.hips.position", value: [0, -0.2, 0], before: [0, 0, 0] },
    ]),
  );
  const moveOps = moveShot(s.scene, two.id, 15);
  assert.deepEqual(moveOps.map((o) => o.op), ["set_timeline"]);
  const moved = write(s, moveOps);
  assert.deepEqual(stored(moved.scene).animation?.["pose.hips.position"].keys.map((k) => k.frame), [10]);
  const removeOps = removeShot(moved.scene, two.id);
  assert.deepEqual(removeOps.map((o) => o.op), ["set_timeline"]);
  const removed = write(moved, removeOps);
  assert.deepEqual(stored(removed.scene).animation?.["pose.hips.position"].keys.map((k) => k.frame), [10]);
  // Cleared at frame 10, the base pose is what frame 10 shows, so nothing jumps there.
  const cleared = write(s, clearChannel(s.scene, her, "pose.hips.position", two.frame));
  assert.equal(stored(cleared.scene).animation, undefined);
  assert.deepEqual(stored(cleared.scene).pose, { hips: { position: [0, -0.2, 0] } });
  // Cleared where it shows rest drops the bone from base pose.
  const back = write(cleared, firstKey(cleared.scene, her, one.frame, [
    { path: "pose.hips.position", value: [0, 0, 0], before: [0, -0.2, 0] },
  ]));
  const rest = write(back, clearChannel(back.scene, her, "pose.hips.position", one.frame));
  assert.equal(stored(rest.scene).pose, undefined);
});

const edit = (over: Partial<TimelineEdit> = {}): TimelineEdit => ({
  frame: two.frame,
  autoKey: false,
  unkeyed: {},
  baseline: {},
  ...over,
});
const poseOp = (pose: NonNullable<ObjectUpdate["pose"]>): SceneOperation => ({
  op: "update_objects",
  updates: [{ object_id: her, pose }],
});

test("pose auto-key writes only the current frame by bone, identically with 0 or N shots", () => {
  const s = scene([one, two, three], body({ pose: { head: { rotation: tilted } } }));
  const zero = scene([], body({ pose: { head: { rotation: tilted } } }));
  const r = routeEdit(s.scene, [poseOp({ leftUpperArm: { rotation: raised } })], edit({ autoKey: true }));
  const rZero = routeEdit(zero.scene, [poseOp({ leftUpperArm: { rotation: raised } })], edit({ autoKey: true }));
  assert.deepEqual(r.ops, rZero.ops);
  const next = write(s, r.ops as SceneOperation[]);
  assert.deepEqual(stored(next.scene).animation?.[arm]?.keys.map((k) => k.frame), [10]);
  assert.deepEqual(poseAt(next, two.frame), {
    head: { rotation: tilted },
    leftUpperArm: { rotation: raised },
  });
  assert.deepEqual(stored(next.scene).pose, { head: { rotation: tilted } });

  // A bone with a channel: its base value stays, even written as shown.
  const again = routeEdit(
    next.scene,
    [poseOp({ leftUpperArm: { rotation: raised }, head: null })],
    edit({ frame: three.frame }),
  );
  const op = again.ops[0] as Extract<SceneOperation, { op: "update_objects" }>;
  assert.deepEqual(op.updates[0].pose, { head: null });
  assert.equal(op.updates[0].animation, undefined);

  // Without auto keying the base pose changes globally, the value before kept for I.
  const off = routeEdit(s.scene, [poseOp({ head: null })], edit());
  assert.deepEqual(off.baseline, { [her]: { "pose.head.rotation": tilted } });
  const plain = applyOps(s, off.ops);
  assert.equal(poseAt(plain, two.frame), undefined);
});

test("no-op bones drop and pose writes fold by bone", () => {
  const s = scene([], body({ pose: { hips: { position: [0, 0.1, 0] }, head: { rotation: tilted } } }));
  const kept = withoutNoops(
    [poseOp({ head: { rotation: tilted }, hips: { position: [0, 0.2, 0] }, neck: null })],
    s,
  );
  assert.deepEqual(kept, [poseOp({ hips: { position: [0, 0.2, 0] } })]);
  assert.deepEqual(withoutNoops([poseOp({ head: { rotation: [-0.258819, 0, 0, -0.965926] } })], s), []);

  const a: ObjectUpdate = { object_id: her, pose: { hips: null, head: { rotation: raised } } };
  const b: ObjectUpdate = { object_id: her, pose: { hips: { rotation: tilted }, head: null } };
  const merged = mergeUpdate(a, b);
  assert.deepEqual(merged.pose, {
    hips: { rotation: tilted, position: [0, 0, 0] },
    head: null,
  });
  // Folded or one after the other, the same pose.
  assert.deepEqual(
    applyOps(s, [{ op: "update_objects", updates: [merged] }]).scene,
    applyOps(s, [{ op: "update_objects", updates: [a] }, { op: "update_objects", updates: [b] }]).scene,
  );
});
