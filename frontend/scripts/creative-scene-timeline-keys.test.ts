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
  deleteKeysAt,
  firstKey,
  moveShot,
  removeShot,
} from "../src/creative-scene/timeline/keys.ts";

const id = (n: number) => `sobj_${String(n).padStart(21, "0")}`;
const cam = id(1);
const camB = id(4);
const subject = id(2);
const shot = (n: number, frame: number, cameraID = cam): Marker => ({
  id: `smk_${String(n).padStart(21, "0")}`,
  name: `分镜 ${n}`,
  frame,
  camera_object_id: cameraID,
});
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
        object(4, "camera", { camera: { focal_mm: 85 } }),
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

test("AC-1 & AC-2: firstKey writes only the target frame with zero shot anchors and restores base", () => {
  for (const markers of [[], [one, two, three]]) {
    let s = scene(markers);
    const ops = firstKey(s.scene, subject, 10, [
      { path: "transform.position", value: at(0, 0, -2), before: at(0) },
    ]);
    assert.deepEqual(ops, [
      {
        op: "update_objects",
        updates: [
          {
            object_id: subject,
            animation: {
              set: [{ path: "transform.position", frame: 10, value: at(0, 0, -2), interp: "linear" }],
            },
          },
        ],
      },
    ]);
    s = write(s, ops);
    assert.deepEqual(base(s, subject).transform.position, at(0));
    assert.deepEqual(
      base(s, subject).animation?.["transform.position"].keys.map((k) => [k.frame, k.value]),
      [[10, at(0, 0, -2)]],
    );

    // Base property restoration when base was modified beforehand.
    const moved = applyOps(s, [
      { op: "update_objects", updates: [{ object_id: cam, camera: { focal_mm: 85 } }] },
    ]);
    const keyed = write(
      moved,
      firstKey(moved.scene, cam, 15, [
        { path: "camera.focal_mm", value: 85, before: 35 },
      ]),
    );
    assert.equal(base(keyed, cam).camera?.focal_mm, 35, "base value goes back to baseline");
    assert.deepEqual(
      base(keyed, cam).animation?.["camera.focal_mm"].keys.map((k) => [k.frame, k.value]),
      [[15, 85]],
    );

    // Adding a second key at frame 20 preserves frame 10 and emits no marker_id.
    const again = firstKey(keyed.scene, subject, 20, [
      { path: "transform.position", value: at(5), before: at(9) },
    ]);
    assert.deepEqual(again, [
      {
        op: "update_objects",
        updates: [
          {
            object_id: subject,
            animation: {
              set: [{ path: "transform.position", frame: 20, value: at(5), interp: "linear" }],
            },
          },
        ],
      },
    ]);
    const both = write(keyed, again);
    assert.deepEqual(shown(both, 10, subject).transform.position, at(0, 0, -2));
    assert.deepEqual(shown(both, 20, subject).transform.position, at(5));
  }
});

test("AC-2 & AC-4: addShot, moveShot, and removeShot emit pure set_timeline ops and support same-frame multi-shots", () => {
  let s = write(scene([one, two]), [
    {
      op: "update_objects",
      updates: [
        {
          object_id: subject,
          animation: {
            set: [
              { path: "transform.position", frame: 0, value: at(0) },
              { path: "transform.position", frame: 10, value: at(0, 0, -2) },
              { path: "transform.position", frame: 15, value: at(7) },
            ],
          },
        },
      ],
    },
    {
      op: "set_render",
      animation: {
        set: [
          { path: "render.exposure_ev", frame: 0, value: 0 },
          { path: "render.exposure_ev", frame: 100, value: 10 },
        ],
      },
    },
  ]);

  // Add a second shot on the same frame 10 with another camera.
  const sameFrame = shot(4, 10, camB);
  const addOps = addShot(s.scene, sameFrame);
  assert.deepEqual(addOps.map((o) => o.op), ["set_timeline"]);
  const afterAdd = write(s, addOps);
  assert.deepEqual(
    afterAdd.scene.timeline.markers.map((m) => [m.id, m.frame, m.camera_object_id]),
    [
      [one.id, 0, cam],
      [two.id, 10, cam],
      [sameFrame.id, 10, camB],
    ],
  );
  assert.deepEqual(base(afterAdd, subject).animation, base(s, subject).animation);
  assert.deepEqual(afterAdd.scene.animation, s.scene.animation);

  // Move shot 2 onto frame 15 (which already has a key) and then onto frame 0 (same frame as shot 1): zero animation edits.
  const moveOps = moveShot(afterAdd.scene, two.id, 15);
  assert.deepEqual(moveOps.map((o) => o.op), ["set_timeline"]);
  const afterMove = write(afterAdd, moveOps);
  assert.deepEqual(
    afterMove.scene.timeline.markers.map((m) => [m.id, m.frame]),
    [
      [one.id, 0],
      [sameFrame.id, 10],
      [two.id, 15],
    ],
  );
  assert.deepEqual(shown(afterMove, 10, subject).transform.position, at(0, 0, -2));
  assert.deepEqual(shown(afterMove, 15, subject).transform.position, at(7));
  assert.deepEqual(afterMove.scene.animation, s.scene.animation);

  // Removing shot 2 leaves every keyframe on frame 15 and 10 untouched.
  const removeOps = removeShot(afterMove.scene, two.id);
  assert.deepEqual(removeOps.map((o) => o.op), ["set_timeline"]);
  const afterRemove = write(afterMove, removeOps);
  assert.deepEqual(afterRemove.scene.timeline.markers.map((m) => m.id), [one.id, sameFrame.id]);
  assert.deepEqual(
    base(afterRemove, subject).animation?.["transform.position"].keys.map((k) => k.frame),
    [0, 10, 15],
  );
  assert.deepEqual(afterRemove.scene.animation, s.scene.animation);
});

test("clearChannel keeps what the frame shows for object and scene tracks", () => {
  const sun = "environment.sky.sun_elevation_deg";
  const exposure = "render.exposure_ev";
  const s = write(scene([one, two]), [
    {
      op: "update_objects",
      updates: [
        {
          object_id: subject,
          animation: {
            set: [
              { path: "transform.position", frame: 0, value: at(0) },
              { path: "transform.position", frame: 10, value: at(4) },
            ],
          },
        },
      ],
    },
    {
      op: "set_environment",
      animation: {
        set: [
          { path: sun, frame: 0, value: 20 },
          { path: sun, frame: 10, value: 40 },
        ],
      },
    },
    {
      op: "set_render",
      render: { exposure_ev: 0 },
      animation: { set: [{ path: exposure, frame: 5, value: 2 }] },
    },
  ]);

  const clearedObj = write(s, clearChannel(s.scene, subject, "transform.position", 5));
  assert.equal(base(clearedObj, subject).animation, undefined);
  assert.deepEqual(base(clearedObj, subject).transform.position, at(2));

  const clearedRender = write(clearedObj, clearChannel(clearedObj.scene, SCENE_TARGET, exposure, 10));
  assert.equal(clearedRender.scene.animation?.[exposure], undefined);
  assert.equal(clearedRender.scene.render.exposure_ev, 2);
  assert.deepEqual(clearedRender.scene.animation?.[sun], clearedObj.scene.animation?.[sun]);
});

test("deleteKeysAt removes object and scene keys on any frame without touching markers", () => {
  const sun = "environment.sky.sun_elevation_deg";
  const s = write(scene([one, two, three]), [
    {
      op: "set_environment",
      animation: {
        set: [
          { path: sun, frame: 0, value: 20 },
          { path: sun, frame: 10, value: 40 },
          { path: sun, frame: 20, value: 20 },
        ],
      },
    },
    ...firstKey(scene([one, two, three]).scene, subject, 10, [{ path: "visible", before: true, value: false }]),
  ]);
  const ops = deleteKeysAt(s.scene, [SCENE_TARGET, subject], 10);
  assert.deepEqual(ops.map((op) => op.op), ["update_objects", "set_environment"]);
  const deleted = write(s, ops);
  assert.equal(evaluateAt(deleted.scene, 10).environment.sky.sun_elevation_deg, 20);
  assert.equal(shown(deleted, 10, subject).visible, true);
  assert.deepEqual(deleted.scene.timeline.markers, [one, two, three]);
});
