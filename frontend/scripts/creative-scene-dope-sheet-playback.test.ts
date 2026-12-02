import assert from 'node:assert/strict'
import test from 'node:test'
import type { CommandReceipt, Key, KeyInterp, Marker, Scene, SceneAnimation, SceneDocument, SceneObject } from '../src/creative-scene/api.ts'
import { bindings, escapeTarget, isNativeSpaceControl, lookup, type Context } from '../src/creative-scene/input/keymap.ts'
import { applyOps, contentUnit, placementUnit, type WireOp } from '../src/creative-scene/state/apply.ts'
import {
  applyDraftDeltas, changedDraftBaselines, diffDraftDeltas, collectPendingDrafts, contextOf, createEditorStore, discardActiveDraftPath, discardDrafts, emptyDraftHistory, inferNoticeLevel, pruneDraftHistoryPaths, invalidateStashedBaselines, navigateFrame, nextHistoryTarget, noticeDurationMs, noticePatch, OptimisticDraftPrunes, pushDraftHistory, reconcileDrafts,
  removeDraftPaths, resolveActiveMarkerID, restoreDraftEntries, stampActiveDraftMeta, startPlaybackState, stopPlaybackState,
  type EditorUI,
} from '../src/creative-scene/state/sceneStore.ts'
import { SCENE_TARGET } from '../src/creative-scene/timeline/channels.ts'
import {
  adaptiveTicks, adjacentKeyFrame, adjacentShot, advancePlaybackFrame, blocksTimelineShortcut, buildDopeTree, channelKey, deleteSelectedKeys,
  duplicateKeys, duplicatePreview, effectiveRange, evaluatePreviewAt, gestureZoomFactor, groupMarkersByFrame, hitTestMarquee, keyID, latestShotFrameAtOrBefore, moveKeys, parseKeyID,
  playbackCameraAt, setKeyInterp, stepPlaybackClock, zoomAroundFrame, type BuildDopeTreeOptions,
} from '../src/creative-scene/timeline/dopeSheet.ts'
import { evaluateAt, type PathValues } from '../src/creative-scene/timeline/evaluate.ts'
import { clearChannel, insertKeys, insertKeyTargets, moveShot, removeShot, routeEdit } from '../src/creative-scene/timeline/keys.ts'
import { consumedDraftEntries, draftPaths, draftSaveOutcome, waitForDraftOutcomes, type DraftCommit } from '../src/creative-scene/state/draftCommit.ts'
import { skinnedWirePlayback } from '../src/creative-scene/objects/wireframe.ts'
import { SceneSession, type FailureLike, type Transport } from '../src/creative-scene/state/sync.ts'
import { UndoStack } from '../src/creative-scene/state/undo.ts'
import { BoxGeometry, Group, Mesh, Scene as ThreeScene } from 'three'
import { makeMaterial } from '../src/creative-scene/materials/instances.ts'
import type { SceneGPU } from '../src/creative-scene/render/gpu.ts'
import { TraceBase } from '../src/creative-scene/render/trace/base.ts'
import { buildSegment } from '../src/creative-scene/render/trace/build.worker.ts'
import { geometryData, type Builds } from '../src/creative-scene/render/trace/pool.ts'
import { parseView } from '../src/creative-scene/viewState.ts'

const position = 'transform.position'
const scale = 'transform.scale'
const intensity = 'light.intensity'
const exposure = 'render.exposure_compensation'
const ambient = 'environment.ambient.intensity'
const positionDraft = { box: { [position]: [7, 0, 0] } }
const exposureDraft = { [SCENE_TARGET]: { [exposure]: 0.5 } }
const lightDraft = { lamp: { [intensity]: 620 } }

function track(...values: [number, Key['value']][]) {
  return { keys: values.map(([frame, value]): Key => ({ frame, value, interp: typeof value === 'boolean' ? 'constant' : 'linear' })) }
}

const object = (id: string, kind: SceneObject['kind'] = 'group', fields: Partial<SceneObject> = {}): SceneObject => ({
  id, name: id, kind, order: 0, parent_id: null, visible: true, locked: false,
  transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
  ...fields,
})
const shot = (id: string, frame: number, camera_object_id = ''): Marker => ({ id, name: id, frame, camera_object_id })
const markers = [shot('m1', 0, 'a'), shot('m2', 30, 'b'), shot('m3', 60)]

function scene(objects: SceneObject[] = [], animation?: SceneAnimation): Scene {
  return {
    objects, animation, timeline: { fps: 24, markers },
    environment: { sky: { kind: 'procedural', sun_elevation_deg: 35, sun_azimuth_deg: 135 }, ambient: { color: '#ffffff', intensity: 0.4 }, fog: null },
    render: { mode: 'clay', engine: 'workbench', resolution: '2k', transparent_background: false, exposure_ev: 0, exposure_ev100: 15, exposure_mode: 'ambient', exposure_compensation: 0 },
  }
}

const light = (type: NonNullable<SceneObject['light']>['type'], areaScale = 1) => object('lamp', 'light', {
  light: { type, intensity: 100, ...(type === 'area' ? { width: 2, height: 2 } : {}) },
  transform: { ...object('lamp').transform, scale: [areaScale, areaScale, areaScale] },
  animation: { [intensity]: track([0, 100], [30, 100]) },
})
const box = () => object('box', 'group', { animation: { [position]: track([0, [0, 0, 0]], [30, [1, 0, 0]], [60, [3, 0, 0]]) } })
const withOps = (s: Scene, ops: readonly WireOp[]) => applyOps({ scene: s, title: 'QA' }, ops).scene
const editor = () => createEditorStore('auto').getState()
const navigate = (s: Scene, u: EditorUI, frame: number): EditorUI => ({ ...u, ...navigateFrame(u, frame, { scene: s }) })
const reconcile = (before: Scene, after: Scene, u: EditorUI, movedUnits?: string[]): EditorUI => ({
  ...u, ...reconcileDrafts(before, after, u, { movedUnits }).patch,
})
function edit(s: Scene, u: EditorUI, unkeyed: PathValues, baseline: PathValues = u.baseline): EditorUI {
  return { ...u, unkeyed, baseline, activeDraftMeta: stampActiveDraftMeta(s, unkeyed, baseline, u.activeDraftMeta) }
}
const pending = (s: Scene, u: EditorUI) => collectPendingDrafts(u, s).map(({ frame, bucketKey, entries }) =>
  [frame, bucketKey, entries.map(({ id, path, value }) => [id, path, value])])

test('AC-1: frame drafts survive playback and repeated navigation identically with 0 or N shots', () => {
  for (const shotList of [[], markers]) {
    const s = { ...scene([light('point')], { [exposure]: track([0, 0], [60, 1]) }), timeline: { fps: 24, markers: shotList } }
    let u = edit(s, navigate(s, editor(), 30), lightDraft)
    u = { ...u, ...startPlaybackState(u, s, effectiveRange(s)) }
    assert.equal(u.playing, true)
    assert.deepEqual(u.unkeyed, {})
    assert.deepEqual(Object.keys(u.stashedDrafts), ['frame:30'])
    assert.deepEqual(u.stashedDrafts['frame:30'].unkeyed, lightDraft)
    const stoppedAtTheDraft = { ...u, ...stopPlaybackState(u, s, 30) }
    assert.deepEqual(stoppedAtTheDraft.unkeyed, lightDraft)
    assert.deepEqual(stoppedAtTheDraft.stashedDrafts, {})

    u = { ...u, ...stopPlaybackState(u, s, 38) }
    assert.equal(u.playing, false)
    assert.equal(u.frame, 38)
    assert.deepEqual(u.unkeyed, {})
    u = edit(s, u, exposureDraft)
    for (let round = 0; round < 2; round++) {
      u = navigate(s, u, 30)
      assert.deepEqual(u.unkeyed, lightDraft)
      assert.deepEqual(Object.keys(u.stashedDrafts), ['frame:38'])
      assert.deepEqual(u.stashedDrafts['frame:38'].unkeyed, exposureDraft)
      u = navigate(s, u, 38)
      assert.deepEqual(u.unkeyed, exposureDraft)
      assert.deepEqual(Object.keys(u.stashedDrafts), ['frame:30'])
      assert.deepEqual(u.stashedDrafts['frame:30'].unkeyed, lightDraft)
    }
    assert.deepEqual(pending(s, u), [[30, 'frame:30', [['lamp', intensity, 620]]], [38, 'frame:38', [[SCENE_TARGET, exposure, 0.5]]]])
    u = navigate(s, u, 90)
    u = navigate(s, u, 91)
    assert.deepEqual(Object.keys(u.stashedDrafts).sort(), ['frame:30', 'frame:38'])
  }
})

test('history preview blocks navigation and playback without touching either live draft', () => {
  const s = scene([box()], { [exposure]: track([0, 0]) })
  const shotDraft = edit(s, navigate(s, editor(), 30), positionDraft)
  const u = { ...edit(s, navigate(s, shotDraft, 38), exposureDraft), preview: { revision: '1', scene: s, models: {} } }
  const snapshot = structuredClone(u)
  assert.equal(navigateFrame(u, 30, { scene: s, camera: 'a' }), null)
  assert.equal(startPlaybackState(u, s, effectiveRange(s)), null)
  assert.deepEqual(u, snapshot)
})

test('discard all removes only unkeyed values and drops empty buckets', () => {
  const s = scene([box()], { [exposure]: track([0, 0]) })
  const baseline30 = { box: { [scale]: [1, 1, 1] } }
  const baseline45 = { box: { visible: true } }
  let u = edit(s, navigate(s, editor(), 30), positionDraft, baseline30)
  u = edit(s, navigate(s, u, 38), exposureDraft, {})
  u = edit(s, navigate(s, u, 45), positionDraft, baseline45)
  u = { ...u, ...discardDrafts(u) }
  assert.deepEqual(collectPendingDrafts(u, s), [])
  assert.deepEqual(u.unkeyed, {})
  assert.deepEqual(u.baseline, baseline45)
  assert.deepEqual(Object.keys(u.stashedDrafts), ['frame:30'])
  assert.deepEqual(u.stashedDrafts['frame:30'].baseline, baseline30)
  assert.deepEqual(u.stashedDrafts['frame:30'].unkeyed, {})
  assert.deepEqual(navigate(s, u, 30).baseline, baseline30)
})

test('P1-1 exact targets record position and preserve scale base and baseline for I', () => {
  const s = scene([box()])
  let u = navigate(s, editor(), 30)
  const routed = routeEdit(s, [{ op: 'update_objects', updates: [{
    object_id: 'box', transform: { ...s.objects[0].transform, position: [7, 0, 0], scale: [2, 2, 2] },
  }] }], { ...u, autoKey: false })
  const scaled = withOps(s, routed.ops)
  u = edit(scaled, u, routed.unkeyed, routed.baseline)
  const [group] = collectPendingDrafts(u, scaled)
  assert.deepEqual(group.entries.map(({ id, path }) => [id, path]), [['box', position]])
  const targets = { box: group.entries.map(({ path }) => path) }
  const result = insertKeyTargets(scaled, targets, u)
  assert.deepEqual(result.baseline, { box: { [scale]: [1, 1, 1] } })
  const recorded = withOps(scaled, result.ops)
  assert.deepEqual(recorded.objects[0].animation?.[position].keys.find((k) => k.frame === 30)?.value, [7, 0, 0])
  assert.deepEqual(recorded.objects[0].transform.scale, [2, 2, 2])
  assert.equal(recorded.objects[0].animation?.[scale], undefined)
  u = { ...u, ...removeDraftPaths(u, group.bucketKey, targets) }
  assert.deepEqual(u.unkeyed, {})
  assert.deepEqual(u.baseline, result.baseline)
  const later = withOps(recorded, insertKeys(recorded, ['box'], u).ops)
  assert.deepEqual(later.objects[0].animation?.[scale].keys.find((k) => k.frame === 30)?.value, [2, 2, 2])
  assert.deepEqual(later.objects[0].transform.scale, [1, 1, 1])
})

test('P1-2 rollback restores only the failed frame and merges newer edits', () => {
  const s = scene([box()], { [exposure]: track([0, 0]) })
  for (const active of [true, false]) {
    let u = edit(s, navigate(s, editor(), 30), positionDraft)
    u = edit(s, navigate(s, u, 38), exposureDraft)
    const [confirmed, rejected] = collectPendingDrafts(u, s)
    u = { ...u, ...removeDraftPaths(u, confirmed.bucketKey, { box: [position] }) }
    u = { ...u, ...removeDraftPaths(u, rejected.bucketKey, { [SCENE_TARGET]: [exposure] }) }
    assert.deepEqual(pending(s, u), [])
    u = edit(s, u, { [SCENE_TARGET]: { [ambient]: 0.9 } })
    if (!active) u = navigate(s, u, 45)
    u = { ...u, ...restoreDraftEntries(u, rejected) }
    assert.deepEqual(navigate(s, u, 30).unkeyed, {})
    u = navigate(s, u, 38)
    assert.deepEqual(u.unkeyed, { [SCENE_TARGET]: { [ambient]: 0.9, [exposure]: 0.5 } })
    assert.equal(collectPendingDrafts(u, s).length, 1)
    u = edit(s, u, { [SCENE_TARGET]: { [ambient]: 0.9, [exposure]: 1.25 } })
    assert.deepEqual(restoreDraftEntries(u, rejected), {}, 'retry rollback also preserves a newer edit on the same path')
  }
})

test('AC-2: moving or deleting a shot leaves active and stashed frame drafts untouched and directly recordable', () => {
  const before = scene([box()], { [exposure]: track([0, 0]) })
  const moved = withOps(before, moveShot(before, 'm2', 40))
  const deleted = withOps(before, removeShot(before, 'm2'))
  const at30 = edit(before, navigate(before, editor(), 30), positionDraft)
  const at40 = edit(before, navigate(before, at30, 40), exposureDraft)

  for (const after of [moved, deleted]) {
    // Active at frame 30 stays in frame:30 and records directly at frame 30.
    const reconciledActive = reconcile(before, after, at30)
    assert.deepEqual(reconciledActive.unkeyed, positionDraft)
    const [activeGroup] = collectPendingDrafts(reconciledActive, after)
    assert.deepEqual([activeGroup.bucketKey, activeGroup.frame], ['frame:30', 30])
    const saved = withOps(after, insertKeyTargets(after, { box: [position] }, reconciledActive).ops)
    assert.deepEqual([0, 30, 60].map((f) => evaluateAt(saved, f).objects[0].transform.position[0]), [0, 7, 3])

    // Both stashed frame:30 and active frame:40 keep their exact frame buckets without colliding.
    const reconciledBoth = reconcile(before, after, at40)
    assert.deepEqual(reconciledBoth.unkeyed, exposureDraft)
    assert.deepEqual(reconciledBoth.stashedDrafts['frame:30'].unkeyed, positionDraft)
    assert.deepEqual(pending(after, reconciledBoth), [
      [30, 'frame:30', [['box', position, [7, 0, 0]]]],
      [40, 'frame:40', [[SCENE_TARGET, exposure, 0.5]]],
    ])
  }
})

test('P1-4 compatible light retypes convert active and stashed drafts once', () => {
  const cases = [
    ['point', 'area', 2, 620, 38.75],
    ['area', 'point', 2, 50, 800],
    ['point', 'spot', 1, 620, 620],
  ] as const
  for (const [from, to, scale, input, expected] of cases) {
    const before = scene([light(from, scale)])
    const after = scene([light(to, scale)])
    const at30 = edit(before, navigate(before, editor(), 30), { lamp: { [intensity]: input } })
    const both = edit(before, navigate(before, at30, 38), { lamp: { [intensity]: input / 2 } })
    const u = reconcile(before, after, both)
    assert.equal(u.unkeyed.lamp[intensity], expected / 2, `${from} → ${to}, active`)
    assert.equal(u.stashedDrafts['frame:30'].unkeyed.lamp[intensity], expected, `${from} → ${to}, stashed`)
    assert.equal(u.activeDraftMeta.lightOrigins?.lamp.type, to)
    assert.equal(u.stashedDrafts['frame:30'].lightOrigins?.lamp.type, to)
    assert.equal(u.activeDraftMeta.reviewItems, undefined)
    assert.equal(u.stashedDrafts['frame:30'].reviewItems, undefined)
    assert.equal(reconcileDrafts(before, after, u).patch, null, 'recorded type prevents double conversion')
  }
})

test('P1-4 unreliable light retypes preserve the draft, clear intensity baselines and require review', () => {
  for (const next of [light('directional'), light('area', 0)]) {
    const before = scene([{ ...light('point'), transform: next.transform }])
    const after = scene([next])
    const baseline = { lamp: { [intensity]: 100, [scale]: [3, 3, 3] } }
    const at30 = edit(before, navigate(before, editor(), 30), lightDraft, baseline)
    const both = edit(before, navigate(before, at30, 38), lightDraft, baseline)
    const u = reconcile(before, after, both)
    const reason = { kind: 'light-type-changed', fromType: 'point', toType: next.light?.type }
    for (const draft of [{ ...u, ...u.activeDraftMeta }, u.stashedDrafts['frame:30']]) {
      assert.deepEqual(draft.unkeyed, lightDraft)
      assert.deepEqual(draft.baseline, { lamp: { [scale]: [3, 3, 3] } })
      assert.deepEqual(draft.reviewItems, { [channelKey('lamp', intensity)]: reason })
    }
    assert.ok(collectPendingDrafts(u, after).every(({ entries }) => entries[0].review?.kind === 'light-type-changed'))
    const reverted = reconcile(after, before, u)
    assert.equal(reverted.activeDraftMeta.reviewItems, undefined)
    assert.equal(reverted.stashedDrafts['frame:30'].reviewItems, undefined)
    assert.deepEqual(reverted.unkeyed, lightDraft)
    const fresh = { lamp: { [intensity]: 50 } }
    const stamped = stampActiveDraftMeta(after, fresh, u.baseline, u.activeDraftMeta, new Set(['lamp']))
    assert.equal(stamped.lightOrigins?.lamp.type, next.light?.type)
    assert.equal(stamped.reviewItems, undefined)

    const beforeWithoutTrack = scene([{ ...before.objects[0], animation: undefined }])
    const afterWithoutTrack = scene([{ ...next, animation: undefined }])
    const unanimated = edit(beforeWithoutTrack, navigate(beforeWithoutTrack, editor(), 30), {}, { lamp: { [intensity]: 80 } })
    const cleaned = reconcile(beforeWithoutTrack, afterWithoutTrack, unanimated)
    assert.deepEqual(cleaned.baseline, {}, 'the old intensity baseline is cleared even without a keyed track')
    assert.equal(cleaned.activeDraftMeta.reviewItems, undefined, 'no review is needed for a baseline alone')
  }
})

test('P1-4 moved units forget stale baselines across active and every stashed frame', () => {
  const s = scene([box(), object('wall')])
  const baseline = { box: { [scale]: [1, 1, 1] }, wall: { [scale]: [2, 2, 2] } }
  let u = editor()
  for (const frame of [30, 38, 51]) u = edit(s, navigate(s, u, frame), positionDraft, baseline)
  u = reconcile(s, s, u, ['object:box:transform'])
  for (const draft of [u, ...Object.values(u.stashedDrafts)]) {
    assert.deepEqual(draft.baseline, { wall: baseline.wall })
    assert.deepEqual(draft.unkeyed, positionDraft)
  }
  const pruned = reconcile(s, { ...s, objects: [] }, u)
  assert.deepEqual(pruned.unkeyed, {})
  assert.deepEqual(pruned.baseline, {})
  assert.deepEqual(pruned.stashedDrafts, {})
})

test('Dope Sheet reads stored tracks, pose groups, hint frames and drafts in outliner order', () => {
  const arm = 'pose.leftUpperArm.rotation'
  const leg = 'pose.leftUpperLeg.rotation'
  const s = scene([
    object('z', 'model_instance', { animation: { [position]: track([10, [1, 0, 0]]), [leg]: track([30, [0, 0, 0, 1]]), [arm]: track([60, [0, 0, 0, 1]]) } }),
    object('a', 'group', { order: 1, animation: { visible: track([0, true]) } }),
    object('draft-only', 'group', { order: 2 }),
  ], { [exposure]: track([10, 1]), [ambient]: track([0, 0.8]) })
  const drafts = { 'frame:38': { frame: 38, key: 'frame:38', baseline: {}, unkeyed: { z: { [position]: [9, 0, 0] } } } }
  const active = { z: { [position]: [6, 0, 0] }, 'draft-only': { visible: false } }
  const tree = (options: BuildDopeTreeOptions = {}) => buildDopeTree(s, active, drafts, { currentFrame: 30, ...options })
  const full = tree()
  assert.deepEqual(full.groups.map(({ label }) => label), ['场景', 'z', 'a', 'draft-only'])
  assert.deepEqual(full.groups[0].children.map((row) => row.kind === 'channel' && row.path), [ambient, exposure])
  const [posRow, pose] = full.groups[1].children
  assert.equal(posRow.kind, 'channel')
  assert.deepEqual(posRow.keys, s.objects[0].animation?.[position].keys)
  assert.deepEqual(posRow.draftFrames, [30, 38])
  assert.equal(pose.kind, 'pose')
  assert.equal(pose.label, '骨骼姿态 (2)')
  assert.deepEqual(pose.children.map((row) => row.kind === 'channel' && row.path).sort(), [arm, leg])
  assert.deepEqual(full.summaryFrames, [0, 10, 30, 60])
  assert.deepEqual(tree({ selectedOnly: true, selected: ['z'], propertiesTab: 'object' }).groups.map((g) => g.id), ['z'])
  for (const propertiesTab of ['environment', 'render'] as const) {
    assert.deepEqual(tree({ selectedOnly: true, selected: ['z'], propertiesTab }).groups.map((g) => g.id), [SCENE_TARGET, 'z'])
  }
  assert.equal(tree({ selectedOnly: true, selected: [] }).groups[0].label, '场景')
  assert.deepEqual(tree({ query: ' 骨骼姿态 ' }).groups.map((g) => g.children), [[pose]])
  assert.deepEqual(tree({ query: 'TRANSFORM.POSITION' }).groups.map((g) => g.children), [[posRow]])
  assert.deepEqual(tree({ query: '场景' }).groups, [full.groups[0]])
  assert.deepEqual(tree({ query: 'no match' }).groups, [])
})

test('muting is local to preview for object and scene tracks', () => {
  const s = scene([box()], { [exposure]: track([30, 2]), [ambient]: track([30, 0.9]) })
  const snapshot = structuredClone(s)
  const evaluated = evaluateAt(s, 30)
  const preview = evaluatePreviewAt(s, 30, new Set([channelKey('box', position), channelKey(SCENE_TARGET, exposure)]))
  assert.deepEqual(preview.objects[0].transform.position, [0, 0, 0])
  assert.equal(preview.render.exposure_compensation, 0)
  assert.equal(preview.environment.ambient?.intensity, 0.9)
  assert.deepEqual(s, snapshot)
  assert.deepEqual(evaluateAt(s, 30), evaluated)
  assert.deepEqual(evaluated.objects[0].transform.position, [1, 0, 0])
  assert.equal(evaluated.render.exposure_compensation, 2)
  assert.deepEqual(evaluatePreviewAt(s, 30, new Set()), evaluated)
})

test('P2-9 range clamps both ends, including automatic limits for shots and free keys', () => {
  const s = scene([box()])
  const range = (start: number, end: number) => effectiveRange({ ...s, timeline: { ...s.timeline, range: { start, end } } })
  assert.deepEqual(effectiveRange(s), { start: 0, end: 80 })
  assert.deepEqual(range(9, 51), { start: 9, end: 51 })
  assert.deepEqual(range(-20, 110_000), { start: 0, end: 100_000 })
  assert.deepEqual(range(102_000, 110_000), { start: 99_999, end: 100_000 })
  assert.deepEqual(range(30, 10), { start: 0, end: 80 })
  assert.equal(effectiveRange({ ...s, timeline: { fps: 24, markers: [shot('edge', 100_000)] } }).end, 100_000)
  assert.equal(effectiveRange(scene([object('edge', 'group', { animation: { [position]: track([100_000, [1, 0, 0]]) } })])).end, 100_000)
  assert.equal(effectiveRange(scene([], { [exposure]: track([100_000, 1]) })).end, 100_000)
  assert.equal(navigate(s, editor(), 100_001).frame, 100_000)
})

test('ticks, pointer-anchored zoom, reverse marquee, and strict adjacent navigation', () => {
  assert.deepEqual(adaptiveTicks(-2, 21, 8), { majorStep: 10, minorStep: 2, major: [0, 10, 20], minor: [2, 4, 6, 8, 12, 14, 16, 18] })
  assert.ok(adaptiveTicks(0, 100, 2).majorStep > adaptiveTicks(0, 100, 24).majorStep)
  assert.deepEqual(adaptiveTicks(99_998, 100_010, 48).major, [99_998, 100_000])
  const view = { pxPerFrame: 8, scrollLeft: 120 }
  const frame = 30
  const pointer = frame * view.pxPerFrame - view.scrollLeft
  const zoom = zoomAroundFrame(view, frame, pointer, 2)
  assert.equal(zoom.pxPerFrame, 16)
  assert.equal(frame * zoom.pxPerFrame - zoom.scrollLeft, pointer)
  assert.deepEqual(zoomAroundFrame(view, 0, 20, 0.001), { pxPerFrame: 2, scrollLeft: 0 })
  assert.equal(zoomAroundFrame(view, frame, pointer, 100).pxPerFrame, 48)
  const ids = [keyID('box', position, 10), keyID('box', position, 20), keyID('box', 'visible', 10)]
  const points = ids.map((keyId, i) => ({ keyId, x: i === 1 ? 20 : 10, y: i === 2 ? 26 : 14 }))
  assert.deepEqual(hitTestMarquee(points, { x0: 20, x1: 10, y0: 20, y1: 14 }), ids.slice(0, 2))
  assert.deepEqual(hitTestMarquee(points, { x0: 1, x1: 3, y0: 4, y1: 7 }), [])
  assert.deepEqual(parseKeyID(keyID('z', 'pose.node:12.rotation', 100_000)), { targetId: 'z', path: 'pose.node:12.rotation', frame: 100_000 })
  for (const id of ['box|visible@100001', 'box|visible@-1', 'box|visible@01', 'invalid']) assert.equal(parseKeyID(id), null)
  const s = scene([box()], { [exposure]: track([20, 1], [80, 0]) })
  assert.equal(adjacentKeyFrame(s, 30, -1), 20)
  assert.equal(adjacentKeyFrame(s, 60, 1), 80)
  assert.equal(adjacentKeyFrame(s, 80, 1), null)
  assert.equal(adjacentShot([...markers].reverse(), 30, -1)?.id, 'm1')
  assert.equal(adjacentShot(markers, 30, 1)?.id, 'm3')
  assert.equal(adjacentShot(markers, 60, 1), null)
})

const a = [1, 0, 0]
const b = [2, 0, 0]
const positionKeys = [10, 20].map((frame) => keyID('box', position, frame))
const pairs = (s: Scene) => s.objects[0].animation?.[position].keys.map(({ frame, value }) => [frame, value])
function batchScene() {
  return scene([object('box', 'group', { animation: { [position]: track([10, a], [20, b]), visible: track([10, false], [30, true]) } })], {
    [ambient]: track([10, 0.4]), [exposure]: track([10, 1], [20, 2]),
  })
}

test('move uses one delta for the entire selection at both limits and preserves chained keys', () => {
  const s = batchScene()
  const lo = moveKeys(s, positionKeys, -50)
  const hi = moveKeys(s, positionKeys, 100_000)
  assert.equal(lo.delta, -10)
  assert.deepEqual(pairs(withOps(s, lo.ops)), [[0, a], [10, b]])
  assert.equal(hi.delta, 99_980)
  assert.deepEqual(pairs(withOps(s, hi.ops)), [[99_990, a], [100_000, b]])
  const visible = keyID('box', 'visible', 10)
  const mixed = [...positionKeys, visible, keyID(SCENE_TARGET, ambient, 10), ...[10, 20].map((frame) => keyID(SCENE_TARGET, exposure, frame))]
  const chained = moveKeys(s, [...mixed, positionKeys[0], 'stale'], 10)
  assert.equal(chained.delta, 10)
  assert.deepEqual(chained.ops.map((op) => op.op), ['update_objects', 'set_environment', 'set_render'])
  const [objectOp, envOp, renderOp] = chained.ops
  assert.equal(objectOp.op, 'update_objects')
  assert.equal(objectOp.updates.length, 1)
  assert.equal('marker_id' in (objectOp.updates[0].animation ?? {}), false)
  assert.equal(envOp.op, 'set_environment')
  assert.equal('marker_id' in (envOp.animation ?? {}), false)
  assert.equal(renderOp.op, 'set_render')
  assert.equal('marker_id' in (renderOp.animation ?? {}), false)
  const after = withOps(s, chained.ops)
  assert.deepEqual(pairs(after), [[20, a], [30, b]])
  assert.deepEqual(after.animation?.[exposure].keys.map(({ frame, value }) => [frame, value]), [[20, 1], [30, 2]])
  assert.deepEqual(chained.nextSelected.slice(0, 2), [20, 30].map((frame) => keyID('box', position, frame)))
  assert.deepEqual(moveKeys(s, mixed, 0).ops, [])
})

test('P2-6 duplicate preview distinguishes source and unselected overwrites, and preserves uncovered sources', () => {
  const s = batchScene()
  const preview = duplicatePreview(s, positionKeys, 10)
  assert.deepEqual(preview.targets.map(({ fromFrame, toFrame, overwrites }) => [fromFrame, toFrame, overwrites]), [[10, 20, 'source'], [20, 30, 'none']])
  assert.deepEqual([preview.sourceOverwriteCount, preview.unselectedOverwriteCount, preview.overwriteCount], [1, 0, 1])
  const unselected = duplicatePreview(s, positionKeys.slice(0, 1), 10)
  assert.equal(unselected.targets[0].overwrites, 'unselected')
  assert.deepEqual([unselected.sourceOverwriteCount, unselected.unselectedOverwriteCount, unselected.overwriteCount], [0, 1, 1])
  const copy = duplicateKeys(s, positionKeys, 10)
  assert.equal(copy.overwriteCount, 1)
  assert.deepEqual(pairs(withOps(s, copy.ops)), [[10, a], [20, a], [30, b]])
  assert.deepEqual(pairs(withOps(s, duplicateKeys(s, positionKeys.slice(0, 1), 10).ops)), [[10, a], [20, a]])
  assert.deepEqual(duplicateKeys(s, positionKeys, 0).ops, [])
  assert.equal(duplicatePreview(s, positionKeys, 0).overwriteCount, 0)
  assert.deepEqual(pairs(s), [[10, a], [20, b]])
})

test('batch delete freely removes a shot-frame key and keeps the object', () => {
  const s = batchScene()
  assert.ok(s.timeline.markers.some((m) => m.frame === 30))
  const result = deleteSelectedKeys(s, [keyID('box', 'visible', 30), keyID('box', 'visible', 30)])
  assert.equal(result.count, 1)
  assert.deepEqual(result.ops, [{ op: 'update_objects', updates: [{ object_id: 'box', animation: { delete: [{ path: 'visible', frame: 30 }] } }] }])
  const saved = withOps(s, result.ops)
  assert.equal(saved.objects[0].id, 'box')
  assert.deepEqual(saved.objects[0].animation?.visible.keys.map((k) => k.frame), [10])
})

test('all five interpolation modes work and discrete channels accept only constant', () => {
  const s = batchScene()
  const visible = keyID('box', 'visible', 30)
  const modes: KeyInterp[] = ['constant', 'linear', 'ease_in', 'ease_out', 'ease_in_out']
  for (const mode of modes) {
    const result = setKeyInterp(s, [...positionKeys, visible], mode)
    const isConstant = mode === 'constant'
    assert.equal(result.changed, isConstant ? 3 : 2)
    assert.equal(result.skippedDiscrete, isConstant ? 0 : 1)
    const [op] = result.ops
    assert.equal(result.ops.length, 1)
    assert.equal(op.op, 'update_objects')
    assert.equal('marker_id' in (op.updates[0].animation ?? {}), false)
    assert.equal(op.updates[0].animation?.set?.some((k) => k.path === 'visible'), isConstant)
    const after = withOps(s, result.ops)
    assert.deepEqual(after.objects[0].animation?.[position].keys.map((k) => k.interp), [mode, mode])
    assert.deepEqual(after.objects[0].animation?.visible, s.objects[0].animation?.visible)
    const onlyDiscrete = setKeyInterp(s, [visible], mode)
    assert.equal(onlyDiscrete.skippedDiscrete, isConstant ? 0 : 1)
    assert.equal(onlyDiscrete.ops.length, isConstant ? 1 : 0)
  }
})

test('P2-8 24fps clock caps a stall at six steps and drops the remaining time', () => {
  let next = { lastNow: 0, carryMs: 0 }
  let count = 0
  for (let i = 1; i <= 60; i++) {
    const sample = stepPlaybackClock(next, (i * 1000) / 60, 24)
    next = sample.next
    count += sample.steps
    assert.ok(sample.steps <= 1)
  }
  assert.equal(count, 24)
  const stall = stepPlaybackClock({ ...next, carryMs: 35 }, 3000, 24)
  assert.equal(stall.steps, 6)
  assert.deepEqual(stall.next, { lastNow: 3000, carryMs: 0 })
  next = stall.next
  for (let i = 1; i <= 12; i++) {
    const sample = stepPlaybackClock(next, 3000 + i * 16.6, 24)
    assert.ok(sample.steps === 0 || sample.steps === 1, 'no catch-up on subsequent animation frames')
    next = sample.next
  }
  const afterVisibilityReset = stepPlaybackClock({ lastNow: 19_000, carryMs: 0 }, 19_016.6, 24)
  assert.equal(afterVisibilityReset.steps, 0)
})

test('playback includes end, wraps in loop mode and stops at end in one-shot mode', () => {
  const range = { start: 10, end: 20 }
  assert.deepEqual(advancePlaybackFrame(19, 1, range, true), { nextFrame: 20, stopped: false, wrapped: false })
  assert.deepEqual(advancePlaybackFrame(19, 3, range, true), { nextFrame: 11, stopped: false, wrapped: true })
  assert.deepEqual(advancePlaybackFrame(19, 3, range, false), { nextFrame: 20, stopped: true, wrapped: false })
  assert.deepEqual(advancePlaybackFrame(20, 0, range, false), { nextFrame: 20, stopped: false, wrapped: false })
  const s = scene()
  const oneShot = { ...navigate(s, editor(), 20), loop: false }
  assert.equal(startPlaybackState(oneShot, s, range)?.frame, 10)
  assert.equal(startPlaybackState({ ...oneShot, loop: true }, s, range)?.frame, 20)
})

test('AC-4: camera follow, same-frame multi-shot grouping, activeCamera stability, and activeMarkerID convergence', () => {
  const shots = [...markers, shot('m4', 70, 'deleted'), shot('m5', 80, 'box')].reverse()
  const objects = [object('a', 'camera'), object('b', 'camera'), box()]
  assert.equal(playbackCameraAt(shots, objects, null, 29), 'a')
  assert.equal(playbackCameraAt(shots, objects, null, 38), 'b')
  assert.equal(playbackCameraAt(shots, objects, 30, 38), null)
  assert.equal(playbackCameraAt(shots, objects, 29, 30), 'b')
  assert.equal(playbackCameraAt(shots, objects, 59, 60), null)
  assert.equal(playbackCameraAt(shots, objects, 69, 70), null)
  assert.equal(playbackCameraAt(shots, objects, 79, 80), null)
  assert.equal(playbackCameraAt(shots, objects, 90, 0), 'a')

  // Same-frame multi-shots: groupMarkersByFrame keeps stable order; playbackCameraAt avoids jitter when activeCamera matches one shot.
  const dual = [
    shot('m1', 0, 'a'),
    shot('m2_broken', 30, 'deleted'),
    shot('m2_a', 30, 'a'),
    shot('m2_b', 30, 'b'),
    shot('m3_dead1', 60, 'deleted'),
    shot('m3_dead2', 60, ''),
  ]
  const groups = groupMarkersByFrame(dual)
  assert.deepEqual(groups.map((g) => [g.frame, g.markers.map((m) => m.id)]), [
    [0, ['m1']],
    [30, ['m2_broken', 'm2_a', 'm2_b']],
    [60, ['m3_dead1', 'm3_dead2']],
  ])
  assert.equal(latestShotFrameAtOrBefore(dual, 29), 0)
  assert.equal(latestShotFrameAtOrBefore(dual, 30), 30)
  assert.equal(latestShotFrameAtOrBefore(dual, 90), 60)
  // Crossing into frame 30: skips broken m2_broken; keeps 'b' if already viewing 'b', else selects first valid ('a').
  assert.equal(playbackCameraAt(dual, objects, 29, 30, 'b'), 'b')
  assert.equal(playbackCameraAt(dual, objects, 29, 30, null), 'a')
  // Starting playback inside frame 60's all-broken-camera interval keeps the current viewport instead of stealing an earlier shot.
  assert.equal(playbackCameraAt(dual, objects, null, 60, 'b'), null)
  assert.equal(playbackCameraAt(dual, objects, null, 75, 'b'), null)
  assert.equal(playbackCameraAt(dual, objects, null, 75, null), null)
  // Wrapping back to frame 0 still picks frame 0's valid camera.
  assert.equal(playbackCameraAt(dual, objects, 75, 0, 'b'), 'a')

  // resolveActiveMarkerID aligns with the active viewport camera on same-frame multi-shots while preserving same-camera focus.
  assert.equal(resolveActiveMarkerID(dual, 30, 'm2_b'), 'm2_b')
  assert.equal(resolveActiveMarkerID(dual, 30, 'm1'), 'm2_broken')
  assert.equal(resolveActiveMarkerID(dual, 30, 'gone'), 'm2_broken')
  assert.equal(resolveActiveMarkerID(dual, 15, 'm2_b'), null)
  assert.equal(resolveActiveMarkerID(dual, 30, null, 'b'), 'm2_b')
  assert.equal(resolveActiveMarkerID(dual, 30, 'm2_a', 'b'), 'm2_b')
  const sameCamDual = [shot('m_a', 24, 'a'), shot('m_b1', 24, 'b'), shot('m_b2', 24, 'b')]
  assert.equal(resolveActiveMarkerID(sameCamDual, 24, 'm_b2', 'b'), 'm_b2')
  assert.equal(resolveActiveMarkerID(sameCamDual, 24, null, 'b'), 'm_b1')
  const multiScene = { ...scene(objects), timeline: { fps: 24, markers: sameCamDual } }
  const startedAt24 = startPlaybackState({ ...editor(), frame: 24, cameraView: 'b', activeMarkerID: null }, multiScene, { start: 0, end: 80 })
  assert.equal(startedAt24?.cameraView, 'b')
  assert.equal(startedAt24?.activeMarkerID, 'm_b1')
  const keepFocusState = { ...editor(), frame: 24, cameraView: 'b', activeMarkerID: 'm_b2' }
  const startedKeepFocus = startPlaybackState(keepFocusState, multiScene, { start: 0, end: 80 })
  assert.equal({ ...keepFocusState, ...startedKeepFocus }.activeMarkerID, 'm_b2')
  const stoppedAt24 = stopPlaybackState({ ...editor(), frame: 24, playing: true, cameraView: 'b', activeMarkerID: null }, multiScene, 24)
  assert.equal(stoppedAt24.activeMarkerID, 'm_b1')
  const scrubbedTo24 = navigateFrame({ ...editor(), frame: 20, cameraView: 'b', activeMarkerID: null }, 24, { scene: multiScene })
  assert.equal(scrubbedTo24?.activeMarkerID, 'm_b1')
})

test('P2-7 Space honors context, text entry and native activation', () => {
  const space = { code: 'Space', key: ' ', shiftKey: false, ctrlKey: false, altKey: false, metaKey: false }
  const editorRoot = { tagName: 'DIV' }
  assert.equal(lookup({ ...space, target: editorRoot }, 'modal', true)?.action, 'confirm')
  for (const context of ['idle', 'pose', 'faceedit'] satisfies Context[]) {
    assert.equal(lookup({ ...space, target: editorRoot }, context, true)?.action, 'toggle-playback')
    for (const target of [{ tagName: 'BUTTON', textContent: '新建分镜' }, { role: 'checkbox' }, { role: 'tab' }]) {
      assert.equal(isNativeSpaceControl(target), true)
      assert.equal(lookup({ ...space, target }, context, true), null)
    }
  }
  for (const context of ['preview', 'menu', 'boxselect'] satisfies Context[]) {
    assert.equal(lookup({ ...space, target: editorRoot }, context, true), null)
  }
  assert.equal(lookup({ ...space, target: { tagName: 'INPUT' } }, 'idle', true), null)
  const play = { tagName: 'BUTTON', dataset: { playbackToggle: 'true' } }
  assert.equal(isNativeSpaceControl(play), false)
  assert.equal(lookup({ ...space, target: play }, 'idle', true)?.action, 'toggle-playback')
  assert.equal(contextOf({ ...editor(), sheet: true }), 'menu')
  assert.equal(contextOf({ ...editor(), confirmClose: true }), 'menu')
  const labels = bindings.filter((b) => b.action === 'delete-keyframe').map((b) => b.label)
  assert.ok(labels.length > 0)
  for (const label of labels) assert.doesNotMatch(label, /分镜帧上用/)
})

test('Escape consumes one layer and legacy views keep their serializable shape', () => {
  const state = { modal: true, playing: true, menu: true, preview: true, selection: true }
  const order = ['cancel-modal', 'stop-playback', 'close-menu', 'exit-preview', 'deselect']
  Object.keys(state).forEach((key, i) => {
    assert.equal(escapeTarget(state), order[i])
    state[key as keyof typeof state] = false
  })
  assert.equal(escapeTarget(state), 'none')

  const legacy = {
    camera: null, selection: { selected: [], active: null }, tool: 'box', toolbar: true, sidebar: true,
    sidebarTab: 'outliner', bottomOpen: true, bottomTab: 'timeline', history: false, lastCamera: null,
    guides: [], showOverlays: true, display: null, wireBack: 'solid',
  }
  const parsed = parseView(legacy)
  assert.equal(parsed?.dopeMode, 'dopesheet')
  assert.deepEqual(parsed, legacy)
  assert.deepEqual(JSON.parse(JSON.stringify(parsed)), legacy)
  for (const dopeMode of ['summary', 'dopesheet']) {
    const saved = { ...legacy, dopeMode }
    assert.deepEqual(parseView(JSON.parse(JSON.stringify(parseView(saved)))), saved)
  }
  assert.equal(parseView({ ...legacy, dopeMode: 'invalid' })?.dopeMode, 'dopesheet')
})

test('re-keying an existing frame preserves its chosen interpolation mode', () => {
  const item = object('box', 'group', {
    animation: {
      [position]: {
        keys: [
          { frame: 0, value: [0, 0, 0], interp: 'ease_in_out' },
          { frame: 15, value: [2, 0, 0], interp: 'ease_out' },
          { frame: 30, value: [4, 0, 0], interp: 'linear' },
        ],
      },
    },
  })
  const s = scene([item])
  // Shot frame re-key via autoKey keeps ease_in_out.
  const autoShot = routeEdit(
    s,
    [{ op: 'update_objects', updates: [{ object_id: 'box', transform: { ...item.transform, position: [1, 0, 0] } }] }],
    { frame: 0, autoKey: true, unkeyed: {}, baseline: {} },
  )
  const afterShot = withOps(s, autoShot.ops)
  assert.equal(afterShot.objects[0].animation?.[position].keys[0].interp, 'ease_in_out')
  // Free frame re-key via I keeps ease_out.
  const freeI = insertKeys(
    afterShot,
    ['box'],
    { frame: 15, unkeyed: { box: { [position]: [3, 0, 0] } }, baseline: {} },
  )
  const afterFree = withOps(afterShot, freeI.ops)
  assert.equal(afterFree.objects[0].animation?.[position].keys[1].interp, 'ease_out')
})

test('per-frame and per-property draft discard keep sibling drafts and unrelated baselines intact', () => {
  const s = scene([box()], { [exposure]: track([0, 0], [30, 0.2]) })
  let u: EditorUI = {
    ...editor(),
    frame: 30,
    unkeyed: { box: { [position]: [7, 0, 0], [scale]: [2, 2, 2] } },
    baseline: { box: { 'transform.rotation': [0, 0, 0, 1] } },
    activeDraftMeta: {},
  }
  // Single-property discard drops only scale, preserving position and baseline.
  u = { ...u, ...discardActiveDraftPath(u, 'box', scale) }
  assert.deepEqual(u.unkeyed, { box: { [position]: [7, 0, 0] } })
  assert.deepEqual(u.baseline, { box: { 'transform.rotation': [0, 0, 0, 1] } })

  // Move to frame 38 and add a second draft bucket; discard only frame 30 via bucketKey.
  u = navigate(s, u, 38)
  u = { ...u, unkeyed: exposureDraft, activeDraftMeta: {} }
  const groupsBefore = collectPendingDrafts(u, s)
  assert.equal(groupsBefore.length, 2)
  u = { ...u, ...discardDrafts(u, groupsBefore[0].bucketKey) }
  const groupsAfter = collectPendingDrafts(u, s)
  assert.equal(groupsAfter.length, 1)
  assert.equal(groupsAfter[0].frame, 38)
  // Unrelated baseline on frame 30 survived per-frame unkeyed discard.
  assert.deepEqual(u.stashedDrafts['frame:30']?.baseline, { box: { 'transform.rotation': [0, 0, 0, 1] } })
})

test('local draft undo/redo restores unkeyed edits step by step while preserving live baselines', () => {
  const item = box()
  item.transform = { ...item.transform, scale: [2, 2, 2] }
  const s = scene([item])
  let history = emptyDraftHistory()
  let u: EditorUI = { ...editor(), frame: 30, activeDraftMeta: {} }

  // Step 1: edit position on frame 30 (keyed -> unkeyed draft).
  const before1 = u
  u = { ...u, unkeyed: { box: { [position]: [5, 0, 0] } }, activeDraftMeta: {} }
  history = pushDraftHistory(history, '移动方块', 1, diffDraftDeltas(before1, u))

  // Step 2: edit position again to [9, 0, 0], and also create an unrelated baseline on scale.
  const before2 = u
  u = { ...u, unkeyed: { box: { [position]: [9, 0, 0] } }, baseline: { box: { [scale]: [1, 1, 1] } } }
  history = pushDraftHistory(history, '再移方块', 2, diffDraftDeltas(before2, u))

  // Undo step 2 -> back to [5, 0, 0], scale baseline stays untouched.
  const step2 = history.undo.at(-1)!
  u = { ...u, ...applyDraftDeltas(u, step2.deltas, 'undo', s) }
  assert.deepEqual(u.unkeyed, { box: { [position]: [5, 0, 0] } })
  assert.deepEqual(u.baseline, { box: { [scale]: [1, 1, 1] } })

  // Undo step 1 -> back to clean unkeyed {}, scale baseline still untouched.
  const step1 = history.undo[0]
  u = { ...u, ...applyDraftDeltas(u, step1.deltas, 'undo', s) }
  assert.deepEqual(u.unkeyed, {})
  assert.deepEqual(u.baseline, { box: { [scale]: [1, 1, 1] } })

  // Redo step 1 -> [5, 0, 0] restored cleanly.
  u = { ...u, ...applyDraftDeltas(u, step1.deltas, 'redo', s) }
  assert.deepEqual(u.unkeyed, { box: { [position]: [5, 0, 0] } })
  assert.deepEqual(u.baseline, { box: { [scale]: [1, 1, 1] } })
})

test('frame drafts keep their pure frame buckets after a remote shot arrives and another edit', () => {
  const before = scene([box()], { [exposure]: track([0, 0]) })
  let u = edit(before, navigate(before, editor(), 30), positionDraft)
  u = edit(before, navigate(before, u, 40), exposureDraft)
  const after = withOps(before, moveShot(before, 'm2', 40))
  u = edit(after, reconcile(before, after, u), { [SCENE_TARGET]: { [exposure]: 1 } })
  u = navigate(after, u, 41)
  assert.deepEqual(u.stashedDrafts['frame:30'].unkeyed, positionDraft)
  assert.deepEqual(u.stashedDrafts['frame:40'].unkeyed, { [SCENE_TARGET]: { [exposure]: 1 } })
})

test('deleting a shot keeps channel keys and active frame drafts intact and directly recordable', () => {
  const before = scene([object('box', 'group', { animation: { [position]: track([30, [1, 0, 0]]) } })])
  const u = edit(before, navigate(before, editor(), 30), positionDraft)
  const after = withOps(before, removeShot(before, 'm2'))
  assert.deepEqual(after.objects[0].animation?.[position]?.keys.map((k) => k.frame), [30])
  const reconciled = reconcile(before, after, u)
  const [group] = collectPendingDrafts(reconciled, after)
  assert.equal(group.bucketKey, 'frame:30')
  const keys = insertKeyTargets(after, { box: [position] }, reconciled)
  const recorded = withOps(after, keys.ops)
  assert.deepEqual(recorded.objects[0].animation?.[position]?.keys.find((k) => k.frame === 30)?.value, [7, 0, 0])
})

test('a directional detour preserves the original area of an intensity draft', () => {
  const before = scene([light('area')])
  const directional = scene([light('directional')])
  const point = scene([light('point')])
  const u = edit(before, navigate(before, editor(), 30), { lamp: { [intensity]: 100 } })
  const reviewing = reconcile(before, directional, u)
  assert.ok(reviewing.activeDraftMeta.reviewItems)
  const converted = reconcile(directional, point, reviewing)
  assert.equal(converted.unkeyed.lamp[intensity], 400)
  assert.equal(converted.activeDraftMeta.reviewItems, undefined)
})

test('later base edits invalidate only the same stashed path before pressing I', () => {
  const initial = scene([box()])
  let s = initial
  let u = editor()
  const setScale = (frame: number, amount: number) => {
    u = navigate(s, u, frame)
    const routed = routeEdit(s, [{ op: 'update_objects', updates: [{
      object_id: 'box', transform: { ...s.objects[0].transform, scale: [amount, amount, amount] },
    }] }], { ...u, autoKey: false })
    u = edit(s, u, routed.unkeyed, routed.baseline)
    const next = withOps(s, routed.ops)
    const previous = s
    s = next
    return previous
  }
  setScale(30, 2)
  u = edit(s, u, positionDraft, { ...u.baseline, box: { ...u.baseline.box, visible: false } })
  const previous = setScale(60, 3)
  const oldBucket = u.stashedDrafts['frame:30']
  assert.equal(oldBucket.baseline.box[scale]?.[0], 1)
  const explicit = invalidateStashedBaselines(u.stashedDrafts, changedDraftBaselines(previous, s, oldBucket.baseline))
  assert.deepEqual(explicit['frame:30'].baseline, { box: { visible: false } })
  assert.strictEqual(explicit['frame:30'].unkeyed, oldBucket.unkeyed)
  u = reconcile(previous, s, u)
  assert.deepEqual(u.baseline.box[scale], [2, 2, 2], 'current edit keeps its active baseline')
  u = navigate(s, u, 30)
  assert.equal(u.baseline.box[scale], undefined)
  const recorded = withOps(s, insertKeys(s, ['box'], u, [scale]).ops)
  assert.deepEqual(recorded.objects[0].animation?.[scale]?.keys.map((k) => [k.frame, k.value[0]]), [[30, 3]])
})

const storedBoxID = 'sobj_0123456789abcdefghijk'
const placement = placementUnit(storedBoxID)
const storedBox = () => ({ ...box(), id: storedBoxID })
const receipt = (revision: number, changed: string[]): CommandReceipt => ({
  revision: String(revision), changed_units: changed, annotated_units: [], removed_units: [], reset_required: false,
})

async function controlledSession(s: Scene) {
  const requests: { payload: { expected: Record<string, string>; operations: WireOp[] }; resolve: (result: CommandReceipt) => void; reject: (reason: FailureLike) => void }[] = []
  let doc: SceneDocument = {
    id: 'scene_dope', type_key: 'scene', title: '摄影棚', scene: s, models: {}, images: {}, revision: '1',
    unit_revs: { timeline: '1', objects: '1', render: '1', ...Object.fromEntries(s.objects.flatMap(({ id }) => [[placementUnit(id), '1'], [contentUnit(id), '1']])) },
    content_revision_id: 'revision_1', trashed_at: null, created_at: '', updated_at: '',
  }
  const transport: Transport = {
    read: async () => doc,
    command: (_document, _intent, payload) => new Promise((resolve, reject) => requests.push({
      payload: payload as typeof requests[number]['payload'], resolve, reject,
    })),
  }
  const session = new SceneSession(doc.id, transport, {
    now: () => 0, setTimeout: () => null, clearTimeout: () => {}, online: () => true, hidden: () => false,
  })
  await session.start()
  return {
    session, requests,
    remote: (scene: Scene, units: string[]) => {
      const revision = String(Number(doc.revision) + 1)
      doc = { ...doc, scene, revision, unit_revs: { ...doc.unit_revs, ...Object.fromEntries(units.map((unit) => [unit, revision])) } }
    },
  }
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve))
const tooLarge = { status: 413, code: 'creative_scene_animation_limit', message: '关键帧过多' }

test('a rejected optimistic clear restores the stashed channel draft alongside a newer exposure edit', async () => {
  const s = scene([box()], { [exposure]: track([0, 0]) })
  const { session, requests } = await controlledSession(s)
  let ui = navigate(s, edit(s, navigate(s, editor(), 30), positionDraft), 38)
  const optimistic = new OptimisticDraftPrunes()
  const stop = session.store.subscribe((next, previous) => {
    const scene = next.view!.scene
    const before = ui
    ui = reconcile(previous.view!.scene, scene, ui)
    optimistic.capture(before, ui, scene, next.queue.map(({ id }) => id))
    const queue = new Set(next.queue.map(({ id }) => id))
    queueMicrotask(() => { ui = { ...ui, ...optimistic.restore(ui, scene, queue) } })
  })
  session.observe({ confirmed: (intent) => optimistic.confirm(intent.id) })
  assert.ok(session.edit(clearChannel(s, 'box', position, 38), '清除动画'))
  assert.equal(ui.stashedDrafts['frame:30'], undefined)
  ui = edit(session.state.view!.scene, ui, exposureDraft)
  requests[0].reject(tooLarge)
  await tick()
  stop()
  assert.deepEqual(ui.stashedDrafts['frame:30'].unkeyed, positionDraft)
  assert.deepEqual(ui.unkeyed, exposureDraft)
})

test('413 draft recovery stays intact through undo and redo of another path', () => {
  const s = scene([box()], { [exposure]: track([0, 0]) })
  let ui = edit(s, navigate(s, editor(), 30), positionDraft)
  const [group] = collectPendingDrafts(ui, s)
  ui = { ...ui, ...removeDraftPaths(ui, group.bucketKey, { box: [position] }) }
  ui = navigate(s, ui, 38)
  const beforeB = ui
  ui = edit(s, ui, exposureDraft)
  const deltas = diffDraftDeltas(beforeB, ui)
  ui = { ...ui, ...restoreDraftEntries(ui, group) }
  for (const direction of ['undo', 'redo'] as const) {
    ui = { ...ui, ...applyDraftDeltas(ui, deltas, direction, s) }
    assert.deepEqual(ui.unkeyed, direction === 'undo' ? {} : exposureDraft)
    assert.deepEqual(ui.stashedDrafts['frame:30'].unkeyed, positionDraft)
  }
})

test('a first sent edit outranks an older draft while preserving canUndo semantics', async () => {
  const { session, requests } = await controlledSession(scene([storedBox()]))
  const stack = new UndoStack(session)
  const draftOrder = stack.allocateOrder()
  session.edit([{ op: 'update_objects', updates: [{ object_id: storedBoxID, visible: false }] }], '隐藏')
  assert.equal(stack.canUndo, false)
  assert.equal(nextHistoryTarget('undo', stack.latestUndoOrder(), draftOrder), 'server')
  assert.equal(stack.undo(), 'busy')
  assert.match(stack.notice, /正在保存/)
  requests[0].resolve(receipt(2, [placement]))
  await tick()
  assert.equal(requests[1].payload.operations[0].op, 'restore_units')
  assert.equal(nextHistoryTarget('redo', stack.earliestRedoOrder()), 'server')
  assert.equal(stack.redo(), 'busy')
})

test('a rejected write cannot reuse its order and jump ahead of a newer confirmed edit', async () => {
  const { session, requests } = await controlledSession(scene([storedBox()]))
  const stack = new UndoStack(session)
  const write = (visible: boolean) => session.edit([{ op: 'update_objects', updates: [{ object_id: storedBoxID, visible }] }], '显示设置')
  write(false)
  const orderA = stack.latestUndoOrder()!
  const draftOrder = stack.allocateOrder()
  requests[0].reject(tooLarge)
  await tick()
  assert.equal(stack.latestUndoOrder(), null)
  write(false)
  const orderB = stack.latestUndoOrder()!
  assert.ok(orderB > draftOrder && draftOrder > orderA)
  requests[1].resolve(receipt(2, [placement]))
  await tick()
  assert.equal(nextHistoryTarget('undo', stack.latestUndoOrder(), draftOrder), 'server')
  assert.equal(stack.undo(), 'sent')
  assert.equal(nextHistoryTarget('undo', stack.latestUndoOrder(), draftOrder), 'draft')
  assert.equal(nextHistoryTarget('redo', stack.earliestRedoOrder(), draftOrder), 'draft')
  requests[2].resolve(receipt(3, [placement]))
  await tick()
  assert.equal(stack.earliestRedoOrder(), orderB)
  stack.allocateOrder()
  stack.clearRedo()
  assert.equal(stack.earliestRedoOrder(), null)
})

test('insertKeyTargets writes only placement unit without expecting timeline', async () => {
  const s = scene([storedBox()])
  const { session, requests } = await controlledSession(s)
  const keyed = insertKeyTargets(s, { [storedBoxID]: [position] }, { frame: 30, unkeyed: { [storedBoxID]: positionDraft.box }, baseline: {} })
  session.edit(keyed.ops, '记录关键帧')
  assert.equal(requests[0].payload.expected.timeline, undefined)
  assert.equal(requests[0].payload.expected[placement], '1')
  requests[0].resolve(receipt(2, [placement]))
  await tick()
  assert.deepEqual(evaluateAt(session.state.view!.scene, 30).objects[0].transform.position, [7, 0, 0])
})

test('discarding multiple frame draft buckets undoes cleanly in one draft history step', () => {
  const s = scene([box()], { [exposure]: track([0, 0]) })
  let u = edit(s, navigate(s, editor(), 30), positionDraft)
  u = edit(s, navigate(s, u, 40), exposureDraft)
  const moved = withOps(s, moveShot(s, 'm2', 40))
  u = reconcile(s, moved, u)
  u = { ...u, ...navigateFrame(u, 30, { scene: moved }) }
  assert.deepEqual(u.unkeyed, positionDraft)
  u = { ...u, ...navigateFrame(u, 40, { scene: moved }) }
  assert.deepEqual(u.unkeyed, exposureDraft)
  let discarded = u
  for (const group of collectPendingDrafts(u, moved)) discarded = { ...discarded, ...discardDrafts(discarded, group.bucketKey) }
  const deltas = diffDraftDeltas(u, discarded)
  assert.equal(deltas.length, 2)
  const restored = { ...discarded, ...applyDraftDeltas(discarded, deltas, 'undo', moved) }
  assert.equal(collectPendingDrafts(restored, moved).length, 2)
  assert.deepEqual(restored.unkeyed, exposureDraft)
  assert.deepEqual(restored.stashedDrafts['frame:30'].unkeyed, positionDraft)
})

test('Safari reports cumulative gesture scales even after rendering a new zoom', () => {
  let pxPerFrame = 10
  let lastScale = 1
  for (const scale of [1.1, 1.2]) {
    pxPerFrame = zoomAroundFrame({ scrollLeft: 0, pxPerFrame }, 0, 0, gestureZoomFactor(lastScale, scale)).pxPerFrame
    lastScale = scale
  }
  assert.equal(pxPerFrame, 12)
})

test('moving keys, dragging a shot and using an interpolation menu capture destructive shortcuts', () => {
  for (const code of ['Delete', 'Backspace', 'KeyX', 'KeyR', 'KeyS', 'KeyI']) {
    assert.equal(blocksTimelineShortcut(true, false, false, code), true)
    assert.equal(blocksTimelineShortcut(false, true, false, code), true)
    assert.equal(blocksTimelineShortcut(false, false, true, code), true)
    assert.equal(blocksTimelineShortcut(false, false, false, code), false)
  }
})

test('BVH worker completions stay staged during playback and the first stopped sync consumes them', async () => {
  const three = new ThreeScene()
  const root = new Group()
  root.userData.objectID = 'box'
  const geometry = new BoxGeometry()
  geometry.userData.traceKey = 'test:playback-box'
  const material = makeMaterial({ kind: 'pattern', id: 'paint@1', params: { color: '#ff0000', roughness: 0.5, metalness: 0 } }, false)
  root.add(new Mesh(geometry, material))
  three.add(root)
  three.updateMatrixWorld(true)
  const finish: (() => void)[] = []
  const builds: Builds = {
    build: (source, build, epsilon = 0) => new Promise((resolve) => finish.push(() =>
      resolve({ segment: buildSegment({ build, epsilon, geometry: geometryData(source.geometry, source.grouped) }), cached: false, ms: 0 }))),
  }
  const gpu = { trace: { supported: true, maxBinding: 2 ** 30, maxLayers: 32 }, release: () => {}, onError: () => () => {} }
  const tracer = new TraceBase(gpu as unknown as SceneGPU, three, { incremental: true, builds })
  const sync = tracer.sync.bind(tracer)
  let syncs = 0
  tracer.sync = () => { syncs++; sync() }
  try {
    tracer.sync()
    assert.equal(finish.length, 2)
    tracer.setPaused(true)
    for (const complete of finish) complete()
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.equal(syncs, 1)
    assert.equal(tracer.state.state, 'preparing')
    tracer.setPaused(false)
    tracer.sync()
    assert.equal(tracer.state.state, 'ready')
    assert.equal(tracer.state.pending, 0)
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.equal(syncs, 2)
  } finally {
    tracer.dispose()
    geometry.dispose()
    material.dispose()
  }
})

test('export keeps the outcome of a commit even after a rejected intent leaves the queue', async () => {
  const s = scene([box()])
  const initial = navigate(s, editor(), 38)
  const u = edit(s, initial, positionDraft)
  const [group] = collectPendingDrafts(u, s)
  const commit: DraftCommit = { buckets: [{ group, entries: group.entries, pathsByID: draftPaths(group.entries), throughOrder: 1 }] }
  const pending = new Map([['sent', commit]])
  const waiters = new Set<() => void>()
  const jobs = [...pending.values()]
  const exportResult = waitForDraftOutcomes(jobs, waiters, 1000).then(() => draftSaveOutcome(jobs))
  assert.equal(waiters.size, 1)
  pending.delete('sent')
  commit.outcome = { ok: false, message: '第 38 帧关键帧数量超限' }
  for (const wake of waiters) wake()
  assert.deepEqual(await exportResult, commit.outcome)
  assert.equal(waiters.size, 0)
})

test('I and the diamond track only keyed draft paths and preserve newer history after confirmation', () => {
  const s = scene([box()], { [exposure]: track([0, 0]) })
  const initial = navigate(s, editor(), 38)
  const u = edit(s, initial, { ...positionDraft, ...exposureDraft })
  const [group] = collectPendingDrafts(u, s)
  const result = insertKeys(s, ['box'], u, [position])
  const entries = consumedDraftEntries(group, result.unkeyed, new Set([channelKey('box', position)]))
  assert.deepEqual(draftPaths(entries), { box: [position] })
  const consumed = { ...u, ...removeDraftPaths(u, group.bucketKey, draftPaths(entries)) }
  assert.deepEqual(consumed.unkeyed, exposureDraft)
  const recovered = { ...consumed, ...restoreDraftEntries(consumed, group, entries, s) }
  assert.deepEqual(recovered.unkeyed, u.unkeyed)

  const history = pushDraftHistory(emptyDraftHistory(), '改位置和曝光', 1, diffDraftDeltas(initial, u))
  const newer = edit(s, consumed, { ...consumed.unkeyed, box: { [position]: [8, 0, 0] } })
  const updated = pushDraftHistory(history, '又改了位置', 3, diffDraftDeltas(consumed, newer))
  const pruned = pruneDraftHistoryPaths(updated, group.bucketKey, draftPaths(entries), 1)
  assert.deepEqual(pruned.undo.map((step) => step.deltas.map((d) => d.path)), [[exposure], [position]])
})

test('wire playback uses GPU skinning only when animated wire edges exceed the refit budget', () => {
  assert.equal(skinnedWirePlayback(true, true, false), 'gpu')
  assert.equal(skinnedWirePlayback(true, true, true), 'edges')
  assert.equal(skinnedWirePlayback(true, false, false), null)
  assert.equal(skinnedWirePlayback(false, true, false), null)
})

test('pending merged edits receive a fresh order and cancel removes that order', async () => {
  const { session, requests } = await controlledSession(scene([storedBox()]))
  const stack = new UndoStack(session)
  const revisions: Array<number | null> = []
  stack.subscribe(() => revisions.push(stack.latestUndoOrder()))
  session.edit([{ op: 'set_render', render: { exposure_compensation: 1 } }], '曝光')
  const positionUpdate = (x: number) => session.edit([{
    op: 'update_objects',
    updates: [{ object_id: storedBoxID, transform: { ...storedBox().transform, position: [x, 0, 0] } }],
  }], '移动', { merge: 'position' })
  const first = positionUpdate(1)!
  const firstOrder = stack.latestUndoOrder()!
  const draftOrder = stack.allocateOrder()
  const folded = positionUpdate(2)!
  assert.equal(folded.id, first.id)
  const foldedOrder = stack.latestUndoOrder()!
  assert.ok(foldedOrder > draftOrder && draftOrder > firstOrder)
  assert.ok(revisions.includes(foldedOrder))
  assert.equal(stack.undo(), 'cancelled')
  assert.ok(stack.latestUndoOrder()! < firstOrder)
  assert.equal(stack.canUndo, false)
  requests[0].resolve(receipt(2, ['render']))
  await tick()
})

test('an area origin without a measured area keeps its review flag on conversion to point', () => {
  const before = scene([light('area')])
  const after = scene([light('point')])
  const u = edit(before, navigate(before, editor(), 30), { lamp: { [intensity]: 100 } })
  const missingArea = { ...u, activeDraftMeta: { ...u.activeDraftMeta, lightOrigins: { lamp: { type: 'area' as const } } } }
  const result = reconcile(before, after, missingArea)
  assert.equal(result.unkeyed.lamp[intensity], 100)
  assert.equal(result.activeDraftMeta.reviewItems?.[channelKey('lamp', intensity)]?.toType, 'point')
})

test('shot deletion leaves frame drafts untouched regardless of confirmation', () => {
  const s = scene([object('box', 'group', { animation: { [position]: track([30, [1, 0, 0]]) } })])
  const u = edit(s, navigate(s, editor(), 30), positionDraft)
  const deleted = withOps(s, removeShot(s, 'm2'))
  for (const confirm of [false, true]) {
    const cache = new OptimisticDraftPrunes()
    const optimized = reconcile(s, deleted, u)
    cache.capture(u, optimized, deleted, ['delete'])
    if (confirm) cache.confirm('delete')
    const restored = { ...optimized, ...cache.restore(optimized, confirm ? deleted : s, new Set()) }
    assert.deepEqual(restored.unkeyed, positionDraft)
    assert.equal(collectPendingDrafts(restored, confirm ? deleted : s)[0].bucketKey, 'frame:30')
  }
})

test('a bone draft survives shot deletion and is pruned when the replacement model lacks its bone', () => {
  const arm = 'pose.leftUpperArm.rotation'
  const actor = object('actor', 'model_instance', {
    model: { content_revision_id: 'with-arm' },
    animation: { [arm]: track([30, [0, 0, 0, 1]]) },
  })
  const s = scene([actor])
  let u = edit(s, navigate(s, editor(), 30), { actor: { [arm]: [0, 0.6, 0, 0.8] } })
  const withoutShot = withOps(s, removeShot(s, 'm2'))
  u = reconcile(s, withoutShot, u)
  assert.equal(collectPendingDrafts(u, withoutShot)[0].entries[0].path, arm)
  const swapped = { ...withoutShot, objects: [{ ...actor, animation: undefined, model: { content_revision_id: 'without-arm' } }] }
  const result = reconcileDrafts(withoutShot, swapped, u, {
    canKeyBone: (actor, bone) => actor.model?.content_revision_id === 'with-arm' && bone === 'leftUpperArm',
  })
  u = { ...u, ...result.patch }
  assert.deepEqual(collectPendingDrafts(u, swapped), [])
})

test('status bar notice levels classify info/warning/error and increment noticeSeq on repeats', () => {
  assert.equal(inferNoticeLevel('场景里还没有摄像机，请先添加摄像机再创建分镜'), 'warning')
  assert.equal(inferNoticeLevel('已删除摄像机，有 2 个分镜需重新绑定机位'), 'warning')
  assert.equal(inferNoticeLevel('这一步之后物件已被修改，无法撤销'), 'warning')
  assert.equal(inferNoticeLevel('该分镜绑定的摄像机已删除或未绑定，请先换绑机位'), 'error')
  assert.equal(inferNoticeLevel('改前画面暂时读不出来 · 网络错误'), 'error')
  assert.equal(inferNoticeLevel('模型读取失败，面分配没有保存'), 'error')
  assert.equal(inferNoticeLevel('已导出 4 张图到画布'), 'info')
  assert.equal(inferNoticeLevel('助手刚刚修改了此物件'), 'info')
  assert.equal(inferNoticeLevel('场景会自动保存，不需要手动保存'), 'info')

  assert.equal(noticeDurationMs('info'), 4000)
  assert.equal(noticeDurationMs('warning'), 5500)
  assert.equal(noticeDurationMs('error'), 6500)

  const first = noticePatch({ noticeSeq: 0 }, '场景里还没有摄像机，请先添加摄像机再创建分镜')
  assert.deepEqual(first, {
    notice: '场景里还没有摄像机，请先添加摄像机再创建分镜',
    noticeLevel: 'warning',
    noticeSeq: 1,
  })
  const repeat = noticePatch(first, '场景里还没有摄像机，请先添加摄像机再创建分镜')
  assert.equal(repeat.noticeSeq, 2, 'repeated identical notices bump seq so animations and timer reset')
  const explicit = noticePatch(repeat, '自定义错误', 'error')
  assert.deepEqual(explicit, { notice: '自定义错误', noticeLevel: 'error', noticeSeq: 3 })
  const cleared = noticePatch(explicit, '')
  assert.deepEqual(cleared, { notice: '', noticeLevel: 'info', noticeSeq: 3 })
})
