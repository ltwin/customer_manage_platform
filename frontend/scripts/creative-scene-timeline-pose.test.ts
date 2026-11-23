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
  duplicateShot,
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

/** Applies ops and checks every channel is keyed at every shot (P8). */
function write(s: SceneState, ops: SceneOperation[]): SceneState {
  assert.ok(ops.length, "the rule wrote nothing");
  const next = applyOps(s, ops);
  for (const o of next.scene.objects)
    for (const [path, ch] of Object.entries(o.animation ?? {}))
      for (const m of next.scene.timeline.markers)
        assert.ok(
          ch.keys.some((k) => k.frame === m.frame),
          `${path} @${m.frame}`,
        );
  return next;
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

test("S1: a bone's first key changes its shot only; a new shot takes the pose from before", () => {
  let s = scene([one, two, three], body({ pose: { head: { rotation: tilted } } }));
  s = write(
    s,
    firstKey(s.scene, her, two.frame, [
      { path: arm, value: raised, before: [0, 0, 0, 1] },
      { path: "pose.head.rotation", value: [0, 0, 0, 1], before: tilted },
    ]),
  );
  assert.deepEqual(poseAt(s, one.frame), { head: { rotation: tilted } });
  assert.deepEqual(poseAt(s, two.frame), { leftUpperArm: { rotation: raised } });
  assert.deepEqual(poseAt(s, three.frame), { head: { rotation: tilted } });
  assert.deepEqual(stored(s.scene).pose, { head: { rotation: tilted } }, "the base pose stays");

  const fresh = write(s, addShot(s.scene, shot(4, 30)));
  assert.deepEqual(poseAt(fresh, 30), { head: { rotation: tilted } });
  const copy = write(s, duplicateShot(s.scene, two.id, shot(4, 30)));
  assert.deepEqual(poseAt(copy, 30), { leftUpperArm: { rotation: raised } });
});

test("S3, S4 and S5 on a bone channel", () => {
  let s = scene([one, two, three]);
  s = write(
    s,
    firstKey(s.scene, her, two.frame, [
      { path: "pose.hips.position", value: [0, -0.2, 0], before: [0, 0, 0] },
    ]),
  );
  const moved = write(s, moveShot(s.scene, two.id, 15));
  assert.deepEqual(poseAt(moved, 15), { hips: { position: [0, -0.2, 0] } });
  const removed = write(moved, removeShot(moved.scene, two.id));
  assert.deepEqual(
    stored(removed.scene).animation?.["pose.hips.position"].keys.map((k) => k.frame),
    [0, 20],
  );
  // Cleared at shot 2, the base pose is what shot 2 shows, so nothing jumps there.
  const cleared = write(s, clearChannel(s.scene, her, "pose.hips.position", two.frame));
  assert.equal(stored(cleared.scene).animation, undefined);
  assert.deepEqual(stored(cleared.scene).pose, { hips: { position: [0, -0.2, 0] } });
  // And cleared where it shows rest, the bone goes from the base pose.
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

test("a pose edit in shot 2 with auto keying keys that shot only, by bone", () => {
  const s = scene([one, two, three], body({ pose: { head: { rotation: tilted } } }));
  const r = routeEdit(s.scene, [poseOp({ leftUpperArm: { rotation: raised } })], edit({ autoKey: true }));
  const next = write(s, r.ops as SceneOperation[]);
  assert.deepEqual(poseAt(next, one.frame), { head: { rotation: tilted } });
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

  // Without auto keying the base pose changes in every shot, the value before kept for I.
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
