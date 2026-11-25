import test from "node:test";
import assert from "node:assert/strict";
import type {
  AnimationPatch,
  CommandReceipt,
  Marker,
  SceneDocument,
  SceneObject,
} from "../src/creative-scene/api.ts";
import {
  applyOps,
  type WireOp,
  type SceneState,
} from "../src/creative-scene/state/apply.ts";
import {
  changedUnits,
  enqueue,
  expectedUnits,
  project,
  touchedUnits,
  type Intent,
} from "../src/creative-scene/state/intents.ts";
import {
  SceneSession,
  type Clock,
  type Transport,
} from "../src/creative-scene/state/sync.ts";
import { SCENE_TARGET } from "../src/creative-scene/timeline/channels.ts";
import { evaluateAt } from "../src/creative-scene/timeline/evaluate.ts";
import { insertKeys, moveShot, onlyInShot, onlyInShotEdit, removeShot, routeEdit } from "../src/creative-scene/timeline/keys.ts";
import { UndoStack } from "../src/creative-scene/state/undo.ts";

// The state layer with a timeline (scene-timeline-shots task 3.2): keys go
// to the units of the fields they key, folding keeps the server's order, and
// undo brings back each unit's channels.

const id = (n: number) => `sobj_${String(n).padStart(21, "0")}`;
const marker = (n: number, frame: number, cam = ""): Marker => ({
  id: `smk_${String(n).padStart(21, "0")}`,
  name: "",
  frame,
  camera_object_id: cam,
});
const identity = {
  position: [0, 0, 0],
  rotation: [0, 0, 0, 1],
  scale: [1, 1, 1],
};
const cam = id(1);
const camera = (animation?: SceneObject["animation"]): SceneObject => ({
  id: cam,
  kind: "camera",
  name: "A 机",
  parent_id: null,
  order: 1,
  transform: identity,
  visible: true,
  locked: false,
  camera: { focal_mm: 35 },
  ...(animation ? { animation } : {}),
});
const keys = (path: string, ...pairs: [number, unknown][]) => ({
  [path]: {
    keys: pairs.map(([frame, value]) => ({
      frame,
      value,
      interp: typeof value === "boolean" ? "constant" as const : "linear" as const,
    })),
  },
});
const shots = [marker(1, 0, cam), marker(2, 10, cam)];
const keyed = {
  ...keys("transform.position", [0, [0, 0, 0]], [10, [0, 0, -2]]),
  ...keys("camera.focal_mm", [0, 35], [10, 85]),
} as NonNullable<SceneObject["animation"]>;

function sceneState(objects: SceneObject[], markers: Marker[]): SceneState {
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
      objects,
    },
  };
}

const update = (animation: AnimationPatch) => ({
  op: "update_objects" as const,
  updates: [{ object_id: cam, animation }],
});
const channel = (s: SceneState, path: string) =>
  s.scene.objects[0].animation?.[path]?.keys.map((k) => [k.frame, k.value]);

let seq = 0;
const intent = (ops: Intent["ops"], merge?: string): Intent => ({
  id: `i${++seq}`,
  createdAt: "2026-11-08T00:00:00Z",
  ops,
  expected: {},
  state: "pending",
  label: "关键帧",
  ...(merge ? { merge } : {}),
});

test("keys count in the units of the fields they key", () => {
  const s = sceneState([camera(keyed)], shots);
  const units = touchedUnits(
    update({
      clear: ["camera.focal_mm"],
      set: [{ path: "visible", frame: 0, value: false }],
    }),
    s,
  );
  assert.deepEqual(units, [`object:${cam}`, `object:${cam}:content`]);
  assert.deepEqual(
    touchedUnits(
      update({ delete: [{ path: "camera.focal_mm", frame: 10 }] }),
      s,
    ),
    [`object:${cam}:content`],
  );
});

test("a set then a clear does not fold, and the channel ends cleared", () => {
  const base = sceneState([camera(keyed)], shots);
  const set = intent(
    [update({ set: [{ path: "camera.focal_mm", frame: 10, value: 50 }] })],
    "focal",
  );
  const clear = intent([update({ clear: ["camera.focal_mm"] })], "focal");
  let { queue } = enqueue([], set);
  ({ queue } = enqueue(queue, clear));
  assert.equal(queue.length, 2, "folding would run the clear first");
  const saved = applyOps(
    base,
    queue.flatMap((i) => i.ops),
  );
  assert.equal(channel(saved, "camera.focal_mm"), undefined);
  assert.deepEqual(channel(project(base, queue), "camera.focal_mm"), undefined);

  // Sets alone fold; the later write of a frame wins.
  const again = intent(
    [
      update({
        set: [
          { path: "camera.focal_mm", frame: 10, value: 70 },
          { path: "camera.focal_mm", frame: 0, value: 24 },
        ],
      }),
    ],
    "focal",
  );
  ({ queue } = enqueue([set], again));
  assert.equal(queue.length, 1);
  assert.deepEqual(channel(project(base, queue), "camera.focal_mm"), [
    [0, 24],
    [10, 70],
  ]);
});

test("applying keys completes them and drops emptied channels", () => {
  const base = sceneState([camera()], shots);
  const s = applyOps(base, [
    update({
      set: [
        { path: "transform.rotation", frame: 0, value: [0, 0, 0, 2] },
        { path: "visible", frame: 0, value: true },
      ],
    }),
  ]);
  const anim = s.scene.objects[0].animation!;
  assert.deepEqual(anim["transform.rotation"].keys[0], {
    frame: 0,
    value: [0, 0, 0, 1],
    interp: "linear",
  });
  assert.equal(anim.visible.keys[0].interp, "constant");
  const emptied = applyOps(s, [
    update({
      delete: [
        { path: "transform.rotation", frame: 0 },
        { path: "visible", frame: 0 },
      ],
    }),
  ]);
  assert.equal(emptied.scene.objects[0].animation, undefined);
});

// --- undo through a session ---------------------------------------------

const clock: Clock = {
  now: () => 0,
  setTimeout: () => 0,
  clearTimeout: () => {},
  online: () => true,
  hidden: () => false,
};

type Sent = {
  payload: { expected: Record<string, unknown>; operations: unknown[] };
  resolve(r: CommandReceipt): void;
};

async function started(objects: SceneObject[], markers: Marker[]) {
  const s = sceneState(objects, markers);
  const unit_revs: Record<string, string> = {
    meta: "1",
    environment: "1",
    render: "1",
    timeline: "3",
    objects: "3",
  };
  for (const o of objects) {
    unit_revs[`object:${o.id}`] = "3";
    unit_revs[`object:${o.id}:content`] = "3";
  }
  const doc: SceneDocument = {
    id: "cwdoc_1",
    type_key: "scene",
    title: s.title,
    revision: "3",
    content_revision_id: "ccrv_1",
    unit_revs,
    trashed_at: null,
    created_at: "",
    updated_at: "",
    scene: s.scene,
    models: {},
    images: {},
  };
  const sent: Sent[] = [];
  const transport: Transport = {
    read: () => Promise.resolve(structuredClone(doc)),
    command: (_doc, _intent, payload) =>
      new Promise<CommandReceipt>((resolve) => {
        sent.push({ payload: payload as Sent["payload"], resolve });
      }),
  };
  const session = new SceneSession("cwdoc_1", transport, clock);
  await session.start();
  const undo = new UndoStack(session);
  const confirm = async (revision: number, changed: string[]) => {
    sent.at(-1)!.resolve({
      revision: String(revision),
      changed_units: changed,
      annotated_units: [],
      removed_units: [],
      reset_required: false,
    });
    await new Promise((r) => setImmediate(r));
  };
  const view = () => session.state.view!;
  return { session, undo, sent, confirm, view };
}

test("undoing a removed shot brings its keys back", async () => {
  const { session, undo, sent, confirm, view } = await started(
    [camera(keyed)],
    shots,
  );
  session.edit(
    [
      { op: "set_timeline", timeline: { markers: [shots[0]] } },
      update({
        delete: [
          { path: "transform.position", frame: 10 },
          { path: "camera.focal_mm", frame: 10 },
        ],
      }),
    ],
    "删除分镜",
  );
  const units = ["timeline", `object:${cam}`, `object:${cam}:content`];
  assert.deepEqual(
    Object.keys(sent.at(-1)!.payload.expected).sort(),
    [...units].sort(),
  );
  await confirm(4, units);
  assert.equal(view().scene.timeline.markers.length, 1);
  assert.deepEqual(channel(view(), "camera.focal_mm"), [[0, 35]]);

  assert.equal(undo.undo(), "sent");
  const restore = sent.at(-1)!.payload.operations[0] as { units: string[] };
  assert.deepEqual([...restore.units].sort(), [...units].sort());
  assert.deepEqual(
    view().scene.timeline.markers,
    shots,
    "the shot shows at once",
  );
  assert.deepEqual(channel(view(), "camera.focal_mm"), [
    [0, 35],
    [10, 85],
  ]);
  assert.deepEqual(channel(view(), "transform.position"), [
    [0, [0, 0, 0]],
    [10, [0, 0, -2]],
  ]);
});

test("each unit's channels come back on their own", async () => {
  const { session, undo, confirm, view } = await started(
    [camera(keyed)],
    shots,
  );
  session.edit(
    [
      update({
        set: [{ path: "transform.position", frame: 10, value: [1, 0, 0] }],
      }),
    ],
    "关键帧",
  );
  await confirm(4, [`object:${cam}`]);
  session.edit(
    [update({ set: [{ path: "camera.focal_mm", frame: 10, value: 50 }] })],
    "关键帧",
  );
  await confirm(5, [`object:${cam}:content`]);

  assert.equal(undo.undo(), "sent");
  assert.deepEqual(channel(view(), "camera.focal_mm"), [
    [0, 35],
    [10, 85],
  ]);
  assert.deepEqual(
    channel(view(), "transform.position")?.[1],
    [10, [1, 0, 0]],
    "undoing the lens keeps the move",
  );
  await confirm(6, [`object:${cam}:content`]);
  assert.equal(undo.undo(), "sent");
  assert.deepEqual(channel(view(), "transform.position")?.[1], [
    10,
    [0, 0, -2],
  ]);
  assert.deepEqual(
    channel(view(), "camera.focal_mm")?.[1],
    [10, 85],
    "undoing the move keeps the lens",
  );
});

const sun = "environment.sky.sun_elevation_deg";
const ambient = "environment.ambient.color";
const ev = "render.exposure_ev";

test("timeline range is set or cleared independently of fps and markers", () => {
  const s = sceneState([camera()], shots);
  const withRange = applyOps(s, [{ op: "set_timeline", timeline: { range: { start: 0, end: 40 } } }]);
  const changedFPS = applyOps(withRange, [{ op: "set_timeline", timeline: { fps: 30 } }]);
  assert.deepEqual(changedFPS.scene.timeline.range, { start: 0, end: 40 });
  const cleared = applyOps(changedFPS, [{ op: "set_timeline", timeline: { range: null } }]);
  assert.deepEqual(cleared.scene.timeline, { fps: 30, markers: shots });
  assert.ok(!("range" in cleared.scene.timeline));
});

for (const [op, path] of [["set_environment", sun], ["set_render", ev]] as const) {
  test(`${op}: clear and delete stay ordered, compatible shot writes fold with their original baseline`, () => {
    const s = sceneState([camera()], shots);
    const markerID = shots[1].id;
    const a = { ...intent([{ op, animation: { marker_id: markerID, set: [{ path, frame: 10, value: 1 }] } }], "field"),
      expected: { timeline: "5" },
      shotEdit: { markerID, kind: "key" as const, entries: [{ id: SCENE_TARGET, path, before: 0, value: 1 }] },
    };
    const b = { ...intent([{ op, animation: { marker_id: markerID, set: [
      { path, frame: 0, value: 0 }, { path, frame: 10, value: 2, interp: "ease_out" },
    ] } }], "field"),
      expected: { timeline: "6" },
      shotEdit: { markerID, kind: "key" as const, entries: [{ id: SCENE_TARGET, path, before: 1, value: 2 }] },
    };
    const { queue } = enqueue([a], b);
    assert.equal(queue.length, 1);
    assert.equal(queue[0].expected.timeline, "5");
    assert.deepEqual(queue[0].shotEdit?.entries, [{ id: SCENE_TARGET, path, before: 0, value: 2 }]);
    assert.deepEqual(queue[0].ops, b.ops);
    const unit = op === "set_environment" ? "environment" : "render";
    assert.deepEqual(touchedUnits(a.ops[0], s), [unit]);
    assert.deepEqual(expectedUnits(a.ops[0], s), [unit, "timeline"]);
    assert.deepEqual(changedUnits(a, s), [unit]);

    const free = intent([{ op, animation: { set: [{ path, frame: 10, value: 2 }] } }], "field");
    for (const animation of [{ clear: [path] }, { delete: [{ path, frame: 10 }] }]) {
      const destructive = intent([{ op, animation }], "field");
      const ordered = enqueue([free], destructive).queue;
      assert.equal(ordered.length, 2);
      assert.equal(project(s, ordered).scene.animation?.[path], undefined);
    }
    const otherMarker = intent([{ op, animation: { marker_id: shots[0].id, set: [{ path, frame: 0, value: 1 }] } }], "field");
    assert.equal(enqueue([a], otherMarker).queue.length, 2);
    assert.equal(enqueue([a], free).queue.length, 2);
  });
}

test("environment undo restores just environment channels, keeping render tracks and original color", async () => {
  const { session, undo, sent, confirm, view } = await started([], shots);
  session.edit([{ op: "set_render", animation: { set: [{ path: ev, frame: 10, value: 2, interp: "ease_in_out" }] } }], "曝光");
  await confirm(4, ["render"]);
  session.edit([{ op: "set_environment", animation: { set: [{ path: ambient, frame: 0, value: "#AABBCC", interp: "ease_in" }] } }], "环境光");
  await confirm(5, ["environment"]);
  session.edit([{ op: "set_environment", animation: { clear: [ambient], set: [{ path: sun, frame: 10, value: 12 }] } }], "太阳高度");
  await confirm(6, ["environment"]);
  const exposure = view().scene.animation?.[ev];
  assert.equal(undo.undo(), "sent");
  assert.deepEqual(sent.at(-1)?.payload.operations, [{ op: "restore_units", from_revision: "5", units: ["environment"] }]);
  assert.deepEqual(view().scene.animation, {
    [ambient]: { keys: [{ frame: 0, value: "#AABBCC", interp: "ease_in" }] },
    [ev]: exposure,
  });
  assert.deepEqual(exposure, { keys: [{ frame: 10, value: 2, interp: "ease_in_out" }] });
});

type Command = { expected: Record<string, string | null>; operations: WireOp[] };
const lightID = id(2);
const lightUnit = `object:${lightID}:content`;
const threeShots = [marker(1, 0), marker(2, 30), marker(3, 60)];
const turnLight: WireOp = { op: "update_objects", updates: [{ object_id: lightID, light: { intensity: 7 } }] };
const tick = () => new Promise((r) => setImmediate(r));

async function sharedTabs() {
  const light: SceneObject = {
    ...camera(), id: lightID, kind: "light", camera: undefined, name: "轮廓灯", light: { type: "spot", intensity: 2 },
  };
  const s = sceneState([light], threeShots);
  s.scene.environment.ambient.intensity = 2;
  let doc: SceneDocument = {
    ...s, id: "cwdoc_1", revision: "5", type_key: "scene", content_revision_id: "ccrv_1",
    unit_revs: { timeline: "5", [lightUnit]: "5", [`object:${lightID}`]: "5", environment: "5", render: "5", objects: "5" },
    trashed_at: null, updated_at: "", created_at: "", models: {}, images: {},
  };
  let release: () => void = () => {};
  const firstA = new Promise<void>((resolve) => { release = resolve; });
  let beforeARead: (() => void) | undefined;
  let beforeACheck: ((number: number) => void) | undefined;
  const conflicts: string[][] = [];
  const commandsA: Command[] = [];
  const receiptsA: CommandReceipt[] = [];
  const transport = (isA: boolean): Transport => ({
    read: async () => {
      if (isA) beforeARead?.();
      return structuredClone(doc);
    },
    command: async (_documentID, request, payload) => {
      const command = payload as Command;
      if (isA) {
        commandsA.push(command);
        if (commandsA.length === 1) await firstA;
        beforeACheck?.(commandsA.length);
      }
      const checked = [...new Set(command.operations.flatMap((op) => expectedUnits(op, doc)))];
      assert.deepEqual(Object.keys(command.expected).sort(), checked.sort());
      const stale = checked.filter((unit) => command.expected[unit] !== (doc.unit_revs[unit] ?? null));
      if (stale.length) {
        conflicts.push(stale);
        throw { status: 409, code: "creative_document_conflict", message: "文档已被修改", details: { conflicts: stale.map((unit) => ({ unit })) } };
      }
      const written = changedUnits(request, doc);
      const revision = String(Number(doc.revision) + 1);
      doc = { ...doc, ...applyOps(doc, command.operations), revision,
        unit_revs: { ...doc.unit_revs, ...Object.fromEntries(written.map((unit) => [unit, revision])) },
      };
      const receipt = { revision, changed_units: written, annotated_units: [], removed_units: [], reset_required: false };
      if (isA) receiptsA.push(receipt);
      return receipt;
    },
  });
  const a = new SceneSession(doc.id, transport(true), clock);
  const b = new SceneSession(doc.id, transport(false), clock);
  await Promise.all([a.start(), b.start()]);
  return {
    a, b, release, conflicts, commandsA, receiptsA, snapshot: () => doc,
    onReadA: (fn: () => void) => { beforeARead = fn; },
    onCheckA: (fn: (number: number) => void) => { beforeACheck = fn; },
  };
}

const isolation = (session: SceneSession, frame = 30) => {
  const scene = session.state.view!.scene;
  const result = routeEdit(scene, [turnLight], { frame, autoKey: true, unkeyed: {}, baseline: {} });
  return session.edit(result.ops, "调整轮廓灯强度", { shotEdit: result.shotEdit });
};
const lightPatch = (command: Command) => {
  const op = command.operations[0];
  assert.equal(op.op, "update_objects");
  if (op.op === "update_objects") return op.updates[0].animation;
};
const readIntensity = (doc: SceneDocument, frames: number[]) => frames.map((f) => evaluateAt(doc.scene, f).objects[0].light?.intensity);

const ambientIntensity = "environment.ambient.intensity";
const readAmbient = (state: SceneState, frames: number[]) =>
  frames.map((frame) => evaluateAt(state.scene, frame).environment.ambient.intensity);

function changeAmbient(session: SceneSession, intensity: number, color?: string): WireOp {
  const environment = session.state.view!.scene.environment;
  return {
    op: "set_environment",
    environment: { ...environment, ambient: { color: color ?? environment.ambient.color, intensity } },
  };
}

async function keyAmbientAfterBaseEdit(tabs: Awaited<ReturnType<typeof sharedTabs>>) {
  const { a } = tabs;
  const t = { frame: 30, autoKey: false, baseline: {}, unkeyed: {} };
  const off = routeEdit(a.state.view!.scene, [changeAmbient(a, 7)], t);
  a.edit(off.ops, "调整环境光");
  tabs.release();
  await tick();
  assert.equal(tabs.snapshot().scene.environment.ambient.intensity, 7);

  const keyed = insertKeys(a.state.view!.scene, [SCENE_TARGET], {
    ...t, baseline: off.baseline,
  }, [ambientIntensity]);
  const [op] = keyed.ops;
  assert.ok(op.op === "set_environment" && op.environment);
  assert.equal(op.environment.ambient.intensity, 2);
  return keyed;
}

test("manual reapply protects shots with the latest ambient base, including a subsequent timeline retry", async () => {
  const tabs = await sharedTabs();
  const { a, b } = tabs;
  const routed = routeEdit(a.state.view!.scene, [changeAmbient(a, 7)], {
    frame: 30, autoKey: true, unkeyed: {}, baseline: {},
  });
  a.edit(routed.ops, "调整当前分镜环境光", { shotEdit: routed.shotEdit });
  b.edit([changeAmbient(b, 4)], "调整全局环境光");
  tabs.release();
  await tick();
  assert.deepEqual(tabs.conflicts, [["environment"]]);
  const conflict = a.state.conflicts[0];
  assert.equal(conflict?.kind, "conflict");

  tabs.onCheckA((attempt) => {
    if (attempt === 2) b.edit(moveShot(b.state.view!.scene, threeShots[1].id, 40), "挪动分镜");
  });
  a.reapply(conflict.id);
  assert.deepEqual(readAmbient(a.state.view!, [0, 30, 60]), [4, 7, 4]);
  await tick();
  assert.deepEqual(tabs.conflicts, [["environment"], ["timeline"]]);
  assert.equal(tabs.commandsA.length, 3);
  assert.deepEqual(readAmbient(tabs.snapshot(), [0, 40, 60]), [4, 7, 4]);
});

test("manual reapply of I drops stale environment restoration and keeps the latest ambient color", async () => {
  const tabs = await sharedTabs();
  const { a, b } = tabs;
  const keyed = await keyAmbientAfterBaseEdit(tabs);
  tabs.onCheckA((attempt) => {
    if (attempt === 2) b.edit([changeAmbient(b, 4, "#ff0000")], "调整全局环境光和颜色");
  });
  await b.start();
  a.edit(keyed.ops, "记录环境光关键帧", { shotEdit: keyed.shotEdit });
  await tick();
  assert.deepEqual(tabs.conflicts, [["environment"]]);
  const conflict = a.state.conflicts[0];
  assert.equal(conflict?.kind, "conflict");
  a.reapply(conflict.id);
  await tick();
  const saved = tabs.snapshot();
  const [op] = tabs.commandsA[2].operations;
  assert.ok(op.op === "set_environment");
  assert.equal(op.environment, undefined);
  assert.deepEqual(saved.scene.environment.ambient, { color: "#ff0000", intensity: 4 });
  assert.deepEqual(readAmbient(saved, [0, 30, 60]), [4, 7, 4]);
});

test("automatic timeline retry of I still restores the original ambient baseline", async () => {
  const tabs = await sharedTabs();
  const { a, b } = tabs;
  const keyed = await keyAmbientAfterBaseEdit(tabs);
  tabs.onCheckA((attempt) => {
    if (attempt === 2) b.edit(moveShot(b.state.view!.scene, threeShots[1].id, 40), "挪动分镜");
  });
  a.edit(keyed.ops, "记录环境光关键帧", { shotEdit: keyed.shotEdit });
  await tick();
  assert.deepEqual(tabs.conflicts, [["timeline"]]);
  assert.deepEqual(a.state.conflicts, []);
  const saved = tabs.snapshot();
  assert.equal(saved.scene.environment.ambient.intensity, 2);
  assert.deepEqual(readAmbient(saved, [0, 40, 60]), [2, 7, 2]);
});

test("reapplying I strips changed render and object baselines and keeps unrelated fields", async () => {
  const tabs = await sharedTabs();
  const { a, b } = tabs;
  const t = { frame: 30, autoKey: false, baseline: {}, unkeyed: {} };
  const off = routeEdit(a.state.view!.scene, [
    { op: "update_objects", updates: [{ object_id: lightID, light: { intensity: 7 }, transform: { ...identity, position: [1, 0, 0] } }] },
    { op: "set_render", render: { exposure_ev: 3 } },
  ], t);
  a.edit(off.ops, "调整灯光和曝光");
  tabs.release();
  await tick();
  await b.start();
  const keyed = insertKeys(a.state.view!.scene, [lightID, SCENE_TARGET], {
    ...t, baseline: off.baseline,
  });
  const ops = keyed.ops.map((op): WireOp => {
    if (op.op === "set_render") return { ...op, render: { ...op.render, transparent_background: true } };
    if (op.op === "update_objects") return {
      ...op, updates: op.updates.map((u) => ({ ...u, light: { ...u.light, cast_shadow: true } })),
    };
    return op;
  });
  tabs.onCheckA((attempt) => {
    if (attempt === 2) b.edit([
      { op: "set_render", render: { exposure_ev: 1 } },
      { op: "update_objects", updates: [{
        object_id: lightID, light: { intensity: 4 },
        transform: { ...b.state.view!.scene.objects[0].transform, scale: [2, 2, 2] },
      }] },
    ], "调整全局灯光和曝光");
  });
  a.edit(ops, "记录灯光和曝光关键帧", { shotEdit: keyed.shotEdit });
  await tick();
  const conflict = a.state.conflicts[0];
  assert.equal(conflict?.kind, "conflict");
  a.reapply(conflict.id);
  await tick();
  const saved = tabs.snapshot();
  assert.equal(saved.scene.render.exposure_ev, 1);
  assert.equal(saved.scene.render.transparent_background, true);
  assert.deepEqual([0, 30, 60].map((frame) => evaluateAt(saved.scene, frame).render.exposure_ev), [1, 3, 1]);
  assert.equal(saved.scene.objects[0].light?.intensity, 4);
  assert.equal(saved.scene.objects[0].light?.cast_shadow, true);
  assert.deepEqual(readIntensity(saved, [0, 30, 60]), [4, 7, 4]);
  assert.deepEqual(saved.scene.objects[0].transform.scale, [2, 2, 2]);
});

test("a timeline-only 409 rebuilds shot isolation at the moved marker and leaves timeline at rev 6", async () => {
  const tabs = await sharedTabs();
  const { a, b, commandsA, receiptsA } = tabs;
  isolation(a);
  assert.equal(commandsA[0].expected.timeline, "5");
  assert.equal(lightPatch(commandsA[0])?.marker_id, threeShots[1].id);
  assert.deepEqual(lightPatch(commandsA[0])?.set?.map((k) => k.frame), [0, 30, 60]);
  b.edit(moveShot(b.state.view!.scene, threeShots[1].id, 40), "挪动分镜");
  assert.equal(tabs.snapshot().revision, "6");
  tabs.release();
  await tick();
  assert.deepEqual(tabs.conflicts, [["timeline"]]);
  assert.equal(commandsA.length, 2);
  assert.equal(commandsA[1].expected.timeline, "6");
  assert.equal(lightPatch(commandsA[1])?.marker_id, threeShots[1].id);
  assert.deepEqual(lightPatch(commandsA[1])?.set?.map((k) => k.frame), [0, 40, 60]);
  assert.deepEqual(receiptsA[0].changed_units, [lightUnit]);
  assert.equal(tabs.snapshot().unit_revs.timeline, "6");
  assert.equal(a.state.base?.unit_revs.timeline, "6");
  assert.deepEqual(readIntensity(tabs.snapshot(), [0, 40, 60]), [2, 7, 2]);
});

test("a deleted shot rejects isolation and manual reapply cannot write the stale frame", async () => {
  const tabs = await sharedTabs();
  const { a, b } = tabs;
  isolation(a);
  b.edit(removeShot(b.state.view!.scene, threeShots[1].id), "删除分镜");
  tabs.release();
  await tick();
  assert.deepEqual(tabs.conflicts, [["timeline"]]);
  assert.equal(tabs.commandsA.length, 1);
  assert.equal(a.state.conflicts[0]?.kind, "conflict");
  assert.match(a.state.conflicts[0].message, /分镜刚被其他人修改/);
  assert.equal(tabs.snapshot().scene.objects[0].animation, undefined);
  a.reapply(a.state.conflicts[0].id);
  assert.equal(tabs.commandsA.length, 1);
});

test("a property changed after the timeline conflict blocks the retry", async () => {
  const tabs = await sharedTabs();
  const { a, b } = tabs;
  isolation(a);
  b.edit(moveShot(b.state.view!.scene, threeShots[1].id, 40), "挪动分镜");
  await tick();
  tabs.onReadA(() => {
    tabs.onReadA(() => {});
    b.edit([{ op: "update_objects", updates: [{ object_id: lightID, light: { intensity: 4 } }] }], "调灯强");
  });
  tabs.release();
  await tick();
  assert.deepEqual(tabs.conflicts, [["timeline"]]);
  assert.equal(tabs.commandsA.length, 1);
  assert.equal(a.state.conflicts[0]?.kind, "conflict");
  assert.match(a.state.conflicts[0].message, /轮廓灯/);
  assert.deepEqual(readIntensity(tabs.snapshot(), [0, 40, 60]), [4, 4, 4]);
});

test("a second timeline-only 409 surfaces a conflict without another retry", async () => {
  const tabs = await sharedTabs();
  const { a, b } = tabs;
  isolation(a);
  b.edit(moveShot(b.state.view!.scene, threeShots[1].id, 40), "挪动分镜");
  await tick();
  tabs.onCheckA((attempt) => {
    if (attempt === 2)
      b.edit(moveShot(b.state.view!.scene, threeShots[1].id, 45), "再次挪动分镜");
  });
  tabs.release();
  await tick();
  assert.deepEqual(tabs.conflicts, [["timeline"], ["timeline"]]);
  assert.equal(tabs.commandsA.length, 2);
  assert.equal(a.state.conflicts[0]?.kind, "conflict");
  assert.equal(tabs.snapshot().scene.objects[0].animation, undefined);
});

test("free frame writes ignore timeline changes", async () => {
  const tabs = await sharedTabs();
  isolation(tabs.a, 15);
  assert.equal(tabs.commandsA[0].expected.timeline, undefined);
  assert.equal(lightPatch(tabs.commandsA[0])?.marker_id, undefined);
  tabs.b.edit(moveShot(tabs.b.state.view!.scene, threeShots[1].id, 40), "挪动分镜");
  tabs.release();
  await tick();
  assert.deepEqual(tabs.conflicts, []);
  assert.deepEqual(lightPatch(tabs.commandsA[0])?.set?.map((k) => k.frame), [15]);
  assert.deepEqual(tabs.receiptsA[0].changed_units, [lightUnit]);
  assert.equal(tabs.snapshot().unit_revs.timeline, "6");
});

test("a second local shot edit depends on the first for the property only", async () => {
  const tabs = await sharedTabs();
  const first = isolation(tabs.a);
  const scene = tabs.a.state.view!.scene;
  const next = routeEdit(scene, [{ op: "update_objects", updates: [{ object_id: lightID, light: { intensity: 3 } }] }], {
    frame: 60, autoKey: true, baseline: {}, unkeyed: {},
  });
  const second = tabs.a.edit(next.ops, "调整下一镜的灯光", { shotEdit: next.shotEdit });
  assert.deepEqual(second?.expected[lightUnit], { after: first?.id });
  assert.equal(second?.expected.timeline, "5");
  tabs.release();
  await tick();
  assert.deepEqual(tabs.commandsA.map((c) => c.expected.timeline), ["5", "5"]);
  assert.deepEqual(readIntensity(tabs.snapshot(), [0, 30, 60]), [2, 7, 3]);
});

test("one retry also rebuilds scene keying and only-in-shot visibility on the new timeline", async () => {
  const tabs = await sharedTabs();
  const scene = tabs.a.state.view!.scene;
  const markerID = threeShots[1].id;
  const shotVisibility = onlyInShotEdit(scene, [lightID], markerID);
  const routed = insertKeys(scene, [SCENE_TARGET], {
    frame: 30, baseline: {}, unkeyed: { [SCENE_TARGET]: { [sun]: 12, [ev]: 1 } },
  });
  // The actual editor creates separate intents for the scene's keys and the visibility command.
  tabs.a.edit(routed.ops, "环境与曝光", { shotEdit: routed.shotEdit });
  tabs.a.edit(onlyInShot(scene, lightID, markerID), "只在当前分镜显示", { shotEdit: shotVisibility });
  tabs.b.edit(moveShot(tabs.b.state.view!.scene, markerID, 40, false), "挪动分镜");
  tabs.release();
  await tick();
  assert.deepEqual(tabs.conflicts, [["timeline"], ["timeline"]]);
  assert.equal(tabs.commandsA.length, 4);
  const saved = tabs.snapshot();
  assert.deepEqual([0, 40, 60].map((f) => evaluateAt(saved.scene, f).environment.sky.sun_elevation_deg), [35, 12, 35]);
  assert.deepEqual([0, 40, 60].map((f) => evaluateAt(saved.scene, f).render.exposure_ev), [0, 1, 0]);
  assert.deepEqual([0, 40, 60].map((f) => evaluateAt(saved.scene, f).objects[0].visible), [false, true, false]);
  assert.equal(saved.unit_revs.timeline, "6");
});
