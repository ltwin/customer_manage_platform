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
import { evaluateAt } from "../src/creative-scene/timeline/evaluate.ts";
import { addShot, moveShot, removeShot, routeEdit } from "../src/creative-scene/timeline/keys.ts";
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
  test(`${op}: clear and delete stay ordered, animation writes fold and never expect timeline`, () => {
    const s = sceneState([camera()], shots);
    const a = intent([{ op, animation: { set: [{ path, frame: 10, value: 1 }] } }], "field");
    const b = intent([{ op, animation: { set: [
      { path, frame: 0, value: 0 }, { path, frame: 10, value: 2, interp: "ease_out" },
    ] } }], "field");
    const { queue } = enqueue([a], b);
    assert.equal(queue.length, 1);
    assert.deepEqual(queue[0].ops, b.ops);
    const unit = op === "set_environment" ? "environment" : "render";
    assert.deepEqual(touchedUnits(a.ops[0], s), [unit]);
    assert.deepEqual(expectedUnits(a.ops[0], s), [unit]);
    assert.deepEqual(changedUnits(a, s), [unit]);

    const free = intent([{ op, animation: { set: [{ path, frame: 10, value: 2 }] } }], "field");
    for (const animation of [{ clear: [path] }, { delete: [{ path, frame: 10 }] }]) {
      const destructive = intent([{ op, animation }], "field");
      const ordered = enqueue([free], destructive).queue;
      assert.equal(ordered.length, 2);
      assert.equal(project(s, ordered).scene.animation?.[path], undefined);
    }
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

const keyLight = (session: SceneSession, frame = 30, intensity = 7) => {
  const scene = session.state.view!.scene;
  const result = routeEdit(scene, [{ op: "update_objects", updates: [{ object_id: lightID, light: { intensity } }] }], {
    frame, autoKey: true, unkeyed: {}, baseline: {},
  });
  return session.edit(result.ops, "调整轮廓灯强度");
};
const lightPatch = (command: Command) => {
  const op = command.operations[0];
  assert.equal(op.op, "update_objects");
  if (op.op === "update_objects") return op.updates[0].animation;
};

function changeAmbient(session: SceneSession, intensity: number, color?: string): WireOp {
  const environment = session.state.view!.scene.environment;
  return {
    op: "set_environment",
    environment: { ...environment, ambient: { color: color ?? environment.ambient.color, intensity } },
  };
}

test("AC-7: animation keyframe writes never depend on timeline and never 409 against concurrent shot moves or deletes", async () => {
  for (const opKind of ["move", "remove"] as const) {
    const tabs = await sharedTabs();
    const { a, b } = tabs;
    keyLight(a, 30, 7);
    assert.equal(tabs.commandsA[0].expected.timeline, undefined);
    assert.deepEqual(lightPatch(tabs.commandsA[0])?.set?.map((k) => [k.frame, k.value]), [[30, 7]]);
    const shotOps = opKind === "move"
      ? moveShot(b.state.view!.scene, threeShots[1].id, 40)
      : removeShot(b.state.view!.scene, threeShots[1].id);
    b.edit(shotOps, opKind === "move" ? "挪动分镜" : "删除分镜");
    tabs.release();
    await tick();
    assert.deepEqual(tabs.conflicts, []);
    assert.equal(tabs.commandsA.length, 1);
    assert.deepEqual(tabs.receiptsA[0].changed_units, [lightUnit]);
    assert.equal(evaluateAt(tabs.snapshot().scene, 30).objects[0].light?.intensity, 7);
    assert.equal(tabs.snapshot().unit_revs.timeline, "6");
  }
});

test("same-unit animation conflict still supports explicit manual reapply", async () => {
  const tabs = await sharedTabs();
  const { a, b } = tabs;
  const routed = routeEdit(a.state.view!.scene, [changeAmbient(a, 7)], {
    frame: 30, autoKey: true, unkeyed: {}, baseline: {},
  });
  a.edit(routed.ops, "调整环境光关键帧");
  b.edit([changeAmbient(b, 4)], "调整全局环境光");
  tabs.release();
  await tick();
  assert.deepEqual(tabs.conflicts, [["environment"]]);
  const conflict = a.state.conflicts[0];
  assert.equal(conflict?.kind, "conflict");
  a.reapply(conflict.id);
  await tick();
  assert.equal(tabs.commandsA.length, 2);
  assert.equal(tabs.snapshot().scene.environment.ambient.intensity, 4);
  assert.equal(evaluateAt(tabs.snapshot().scene, 30).environment.ambient.intensity, 7);
});

test("AC-7: 409 on set_timeline markers surfaces as invalid, loads latest markers, and blocks reapply overwrite", async () => {
  const tabs = await sharedTabs();
  const { a, b } = tabs;
  const shotA = marker(4, 15, cam);
  const shotB = marker(5, 45, cam);
  a.edit(addShot(a.state.view!.scene, shotA), "新建分镜 A");
  b.edit(addShot(b.state.view!.scene, shotB), "新建分镜 B");
  assert.equal(tabs.snapshot().revision, "6");
  tabs.release();
  await tick();
  assert.deepEqual(tabs.conflicts, [["timeline"]]);
  assert.equal(tabs.commandsA.length, 1);
  const conflict = a.state.conflicts[0];
  assert.equal(conflict?.kind, "invalid");
  assert.match(conflict?.message ?? "", /分镜列表刚被其他人修改/);
  // Latest server markers from Tab B are visible in Tab A; shot A was not blindly overwritten onto server.
  assert.equal(a.state.view?.scene.timeline.markers.some((m) => m.id === shotB.id), true);
  assert.equal(a.state.view?.scene.timeline.markers.some((m) => m.id === shotA.id), false);
  // Attempting reapply on a markers conflict is a hard no-op.
  a.reapply(conflict.id);
  await tick();
  assert.equal(tabs.commandsA.length, 1);
  assert.equal(tabs.snapshot().scene.timeline.markers.some((m) => m.id === shotB.id), true);
  assert.equal(tabs.snapshot().scene.timeline.markers.some((m) => m.id === shotA.id), false);
});

test("non-marker set_timeline (fps/range) keeps normal conflict reapply semantics", async () => {
  const tabs = await sharedTabs();
  const { a, b } = tabs;
  a.edit([{ op: "set_timeline", timeline: { range: { start: 10, end: 50 } } }], "设置区间");
  b.edit([{ op: "set_timeline", timeline: { fps: 30 } }], "修改帧率");
  tabs.release();
  await tick();
  assert.deepEqual(tabs.conflicts, [["timeline"]]);
  const conflict = a.state.conflicts[0];
  assert.equal(conflict?.kind, "conflict");
  a.reapply(conflict.id);
  await tick();
  assert.equal(tabs.commandsA.length, 2);
  assert.deepEqual(tabs.snapshot().scene.timeline.range, { start: 10, end: 50 });
  assert.equal(tabs.snapshot().scene.timeline.fps, 30);
});

test("a second local keyframe edit depends on the first for its own unit only, never timeline", async () => {
  const tabs = await sharedTabs();
  const first = keyLight(tabs.a, 30, 7);
  const second = keyLight(tabs.a, 60, 3);
  assert.deepEqual(second?.expected[lightUnit], { after: first?.id });
  assert.equal(second?.expected.timeline, undefined);
  tabs.release();
  await tick();
  assert.deepEqual(tabs.commandsA.map((c) => c.expected.timeline), [undefined, undefined]);
  assert.deepEqual([30, 60].map((f) => evaluateAt(tabs.snapshot().scene, f).objects[0].light?.intensity), [7, 3]);
});

test("AC-7: UndoStack restore_units(['timeline']) 409 blocks blind reapply overwrite of another tab's shot", async () => {
  const s = sceneState([camera()], threeShots);
  let doc: SceneDocument = {
    ...s, id: "cwdoc_undo_tl", revision: "5", type_key: "scene", content_revision_id: "ccrv_1",
    unit_revs: { timeline: "5", objects: "5" },
    trashed_at: null, updated_at: "", created_at: "", models: {}, images: {},
  };
  const history = new Map<string, SceneDocument>([[doc.revision, structuredClone(doc)]]);
  const commandsA: Command[] = [];
  const transport = (isA: boolean): Transport => ({
    read: async () => structuredClone(doc),
    command: async (_documentID, request, payload) => {
      const command = payload as Command;
      if (isA) commandsA.push(command);
      const checked = [...new Set(command.operations.flatMap((op) => expectedUnits(op, doc)))];
      const stale = checked.filter((unit) => command.expected[unit] !== (doc.unit_revs[unit] ?? null));
      if (stale.length) {
        throw { status: 409, code: "creative_document_conflict", message: "文档已被修改", details: { conflicts: stale.map((unit) => ({ unit })) } };
      }
      const next = { ...doc };
      for (const op of command.operations) {
        if (op.op === "restore_units") {
          const old = history.get(op.from_revision)!;
          if (op.units.includes("timeline")) next.scene = { ...next.scene, timeline: structuredClone(old.scene.timeline) };
        } else {
          Object.assign(next, applyOps(next, [op]));
        }
      }
      const written = changedUnits(request, doc);
      const revision = String(Number(doc.revision) + 1);
      doc = { ...next, revision, unit_revs: { ...doc.unit_revs, ...Object.fromEntries(written.map((u) => [u, revision])) } };
      history.set(revision, structuredClone(doc));
      return { revision, changed_units: written, annotated_units: [], removed_units: [], reset_required: false };
    },
  });
  const a = new SceneSession(doc.id, transport(true), clock);
  const b = new SceneSession(doc.id, transport(false), clock);
  const undoA = new UndoStack(a);
  await Promise.all([a.start(), b.start()]);

  const shotA = marker(4, 15, cam);
  const shotB = marker(5, 45, cam);
  a.edit(addShot(a.state.view!.scene, shotA), "新建分镜 A");
  await tick();
  assert.equal(doc.revision, "6");

  // Tab B adds shotB after syncing to rev 6.
  await b.read();
  b.edit(addShot(b.state.view!.scene, shotB), "新建分镜 B");
  await tick();
  assert.equal(doc.revision, "7");
  assert.equal(doc.scene.timeline.markers.some((m) => m.id === shotB.id), true);

  // Tab A presses Cmd+Z before receiving rev 7: sends restore_units(['timeline']) with stale expected.timeline="6".
  assert.equal(undoA.undo(), "sent");
  await tick();
  assert.equal(commandsA.length, 2);
  assert.deepEqual(commandsA[1].operations, [{ op: "restore_units", from_revision: "5", units: ["timeline"] }]);
  const conflict = a.state.conflicts[0];
  assert.equal(conflict?.kind, "invalid");
  assert.match(conflict?.message ?? "", /分镜列表刚被其他人修改/);
  assert.equal(a.state.view?.scene.timeline.markers.some((m) => m.id === shotB.id), true);

  // Calling reapply must be a no-op and must never erase Tab B's shotB.
  a.reapply(conflict.id);
  await tick();
  assert.equal(commandsA.length, 2);
  assert.equal(doc.scene.timeline.markers.some((m) => m.id === shotB.id), true);
  assert.equal(doc.scene.timeline.markers.some((m) => m.id === shotA.id), true);
});

test("trash restore reapply retries unsent shot when timeline did not change, and alerts without silent loss when timeline moved", async () => {
  for (const timelineMoved of [false, true]) {
    const s = sceneState([camera()], threeShots);
    let doc: SceneDocument = {
      ...s, id: `cwdoc_trash_${timelineMoved}`, revision: "5", type_key: "scene", content_revision_id: "ccrv_1",
      unit_revs: { timeline: "5", objects: "5" },
      trashed_at: null, updated_at: "", created_at: "", models: {}, images: {},
    };
    const commandsA: Command[] = [];
    const transport: Transport = {
      read: async () => structuredClone(doc),
      command: async (_documentID, request, payload) => {
        const command = payload as Command;
        commandsA.push(command);
        if (doc.trashed_at) {
          throw { status: 409, code: "creative_state_conflict", message: "场景在回收站" };
        }
        const checked = [...new Set(command.operations.flatMap((op) => expectedUnits(op, doc)))];
        const stale = checked.filter((unit) => command.expected[unit] !== (doc.unit_revs[unit] ?? null));
        if (stale.length) {
          throw { status: 409, code: "creative_document_conflict", message: "文档已被修改", details: { conflicts: stale.map((unit) => ({ unit })) } };
        }
        const written = changedUnits(request, doc);
        const revision = String(Number(doc.revision) + 1);
        doc = { ...doc, ...applyOps(doc, command.operations), revision,
          unit_revs: { ...doc.unit_revs, ...Object.fromEntries(written.map((u) => [u, revision])) },
        };
        return { revision, changed_units: written, annotated_units: [], removed_units: [], reset_required: false };
      },
    };
    const a = new SceneSession(doc.id, transport, clock);
    await a.start();

    // Another tab trashes the scene right before Tab A submits a new shot.
    const shotA = marker(4, 15, cam);
    doc = { ...doc, trashed_at: "2026-12-02T00:00:00Z" };
    a.edit(addShot(a.state.view!.scene, shotA), "新建分镜 A");
    await tick();
    assert.equal(a.state.trashed, true);
    assert.equal(a.state.conflicts[0]?.kind, "trash");
    assert.equal(commandsA.length, 1);

    // Restore from trash; optionally another tab also adds shotB.
    const shotB = marker(5, 45, cam);
    doc = { ...doc, trashed_at: null };
    if (timelineMoved) {
      doc = {
        ...doc,
        ...applyOps(doc, addShot(doc.scene, shotB)),
        revision: "6",
        unit_revs: { ...doc.unit_revs, timeline: "6" },
      };
    }
    await a.read();
    assert.equal(a.state.trashed, false);

    a.reapply("trash");
    await tick();
    if (!timelineMoved) {
      assert.equal(commandsA.length, 2);
      assert.equal(a.state.conflicts.length, 0);
      assert.equal(a.state.status, "saved");
      assert.equal(doc.scene.timeline.markers.some((m) => m.id === shotA.id), true);
    } else {
      // Must NOT silently drop shotA and claim saved; must surface an explicit invalid notice and keep shotB.
      assert.equal(commandsA.length, 1);
      assert.equal(a.state.conflicts.length, 1);
      assert.equal(a.state.conflicts[0]?.kind, "invalid");
      assert.match(a.state.conflicts[0]?.message ?? "", /分镜列表刚被其他人修改/);
      assert.equal(a.state.status, "conflict");
      assert.equal(doc.scene.timeline.markers.some((m) => m.id === shotB.id), true);
      assert.equal(doc.scene.timeline.markers.some((m) => m.id === shotA.id), false);
    }
  }
});
