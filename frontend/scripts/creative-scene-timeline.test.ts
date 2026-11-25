import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { EvaluatedScene, Key, Scene, SceneObject } from "../src/creative-scene/api.ts";
import {
  SCENE_TARGET,
  baseValue,
  channelOf,
  channelUnit,
  lookupSceneChannel,
  sceneChannelOf,
  sceneChannelPaths,
  sceneChannelUnit,
} from "../src/creative-scene/timeline/channels.ts";
import {
  evaluateAt,
  sampleKeys,
  withUnkeyedScene,
} from "../src/creative-scene/timeline/evaluate.ts";
import type { Sample } from "../src/creative-scene/timeline/channels.ts";

// patterns: 关键帧求值 — the vectors the Go evaluator passes too.
type Vectors = {
  tolerance: number;
  cases: {
    name: string;
    kind: Sample;
    keys: Key[];
    expect: { frame: number; value: unknown }[];
  }[];
  scene_cases: {
    name: string;
    scene: Scene;
    expect: { frame: number; scene: EvaluatedScene }[];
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

function compare(got: unknown, want: unknown, at: string): void {
  if (typeof want === "number") {
    assert.ok(typeof got === "number" && Math.abs(got - want) <= vectors.tolerance, `${at}: ${got} vs ${want}`);
  } else if (Array.isArray(want)) {
    assert.ok(Array.isArray(got), at);
    assert.equal(got.length, want.length, at);
    want.forEach((value, i) => compare(got[i], value, `${at}[${i}]`));
  } else if (want !== null && typeof want === "object") {
    assert.ok(got !== null && typeof got === "object" && !Array.isArray(got), at);
    assert.deepEqual(Object.keys(got).sort(), Object.keys(want).sort(), at);
    for (const [key, value] of Object.entries(want))
      compare((got as Record<string, unknown>)[key], value, `${at}.${key}`);
  } else {
    assert.equal(got, want, at);
  }
}

test("the evaluator passes all shared key vectors", () => {
  for (const c of vectors.cases)
    for (const e of c.expect)
      compare(sampleKeys(c.kind, c.keys, e.frame), e.value === null ? undefined : e.value, `${c.name} @${e.frame}`);
});

function assertStripped(scene: EvaluatedScene) {
  assert.ok(!("timeline" in scene));
  assert.ok(!("animation" in scene));
  assert.ok(scene.objects.every((o) => !("animation" in o)));
}

test("the evaluator passes all shared scene vectors and preserves the input", () => {
  assert.equal(vectors.tolerance, 1e-9);
  assert.ok(vectors.scene_cases.length > 0);
  for (const c of vectors.scene_cases) {
    const before = structuredClone(c.scene);
    for (const e of c.expect) {
      const got = evaluateAt(c.scene, e.frame);
      compare(got, e.scene, `${c.name} @${e.frame}`);
      assertStripped(got);
      assert.deepEqual(c.scene, before);
    }
  }
});

test("channels follow the server list", () => {
  assert.equal(channelOf("camera.focal_mm", "primitive"), undefined);
  assert.equal(channelOf("camera.focal_mm", "camera")?.sample, "number");
  assert.equal(channelOf("name", "primitive"), undefined);
  assert.equal(channelUnit("sobj_1", "transform.position"), "object:sobj_1");
  assert.equal(channelUnit("sobj_1", "camera.aspect"), "object:sobj_1:content");
  assert.equal(channelUnit("sobj_1", "light.angle"), "object:sobj_1:content");
  assert.equal(channelOf("light.angle", "light")?.sample, "number");
  assert.equal(channelOf("light.angle", "light", "point"), undefined);
  assert.equal(channelOf("light.angle", "light", "spot")?.sample, "number");
  assert.equal(channelOf("light.color", "primitive"), undefined);
  assert.equal(baseValue({ ...vectors.scene_cases[0].scene.objects[0], light: { type: "spot" } }, "light.angle"), Math.PI / 3);
  const scene = vectors.scene_cases[0].scene;
  assert.equal(sceneChannelPaths(scene).length, 10);
  assert.equal(lookupSceneChannel("environment.sky.local_time")?.sample, "time_hhmm");
  assert.equal(sceneChannelOf("environment.sky.local_time", scene), undefined);
  assert.equal(sceneChannelUnit("environment.fog.far"), "environment");
});

test("evaluateAt writes channels into base fields and keeps the rest", () => {
  const plain = {
    id: "sobj_b",
    kind: "primitive",
    visible: true,
    transform: {
      position: [0, 0, 0],
      rotation: [0, 0, 0, 1],
      scale: [1, 1, 1],
    },
  } as SceneObject;
  const cam = {
    id: "sobj_c",
    kind: "camera",
    visible: true,
    transform: {
      position: [0, 1, 5],
      rotation: [0, 0, 0, 1],
      scale: [1, 1, 1],
    },
    camera: { focal_mm: 35 },
    animation: {
      "transform.position": {
        keys: [
          { frame: 0, value: [0, 1, 5], interp: "linear" },
          { frame: 10, value: [10, 1, 5], interp: "linear" },
        ],
      },
      "camera.focal_mm": {
        keys: [
          { frame: 0, value: 35, interp: "constant" },
          { frame: 10, value: 85, interp: "linear" },
        ],
      },
    },
  } as unknown as SceneObject;
  const { animation: _, ...scene } = {
    ...vectors.scene_cases[0].scene,
    timeline: { fps: 24, markers: [] },
    objects: [cam, plain, { ...plain, animation: undefined }],
  };
  const at5 = evaluateAt(scene, 5);
  assert.deepEqual(at5.objects[0].transform.position, [5, 1, 5]);
  assert.equal(at5.objects[0].camera?.focal_mm, 35);
  assert.equal(at5.objects[0].animation, undefined);
  assert.equal(
    at5.objects[1],
    plain,
    "an object without channels is the same object",
  );
  assert.equal(evaluateAt(scene, 10).objects[0].camera?.focal_mm, 85);
  assert.deepEqual(
    cam.transform.position,
    [0, 1, 5],
    "the input is not changed",
  );
  assertStripped(at5);
  assert.notEqual(at5.objects[2], scene.objects[2], "an explicit animation field is stripped");
});

test("scene drafts overlay object drafts and clamp fog without changing the evaluated scene", () => {
  const before = evaluateAt(vectors.scene_cases[0].scene, 0);
  const snapshot = structuredClone(before);
  const got = withUnkeyedScene(before, {
    [SCENE_TARGET]: { "environment.fog.near": 100, "render.exposure_ev": 2 },
    [before.objects[0].id]: { "light.color": "#AABBCC" },
  });
  assert.equal(got.environment.fog?.far, 100.001);
  assert.equal(got.render.exposure_ev, 2);
  assert.equal(got.objects[0].light?.color, "#AABBCC");
  assert.deepEqual(before, snapshot);
  assertStripped(got);
});
