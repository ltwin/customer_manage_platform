import type { AnimationPatch, EvaluatedScene, Key, KeyInterp, Marker, ObjectUpdate, Scene, SceneAnimation, SceneObject, SceneOperation } from '../api.ts'
import type { PropertiesTab, StashedDrafts } from '../state/sceneStore.ts'
import { SCENE_TARGET, channelLabel, channelOf, channelPaths, sceneChannelOf, sceneChannelPaths, sceneChannelUnit, type Sample, type SceneUnit } from './channels.ts'
import { evaluateAt, type PathValues } from './evaluate.ts'

export const MAX_TIMELINE_FRAME = 100000

export type ChannelKey = string
export type KeyID = string

export const channelKey = (targetId: string, path: string): ChannelKey => `${targetId}|${path}`
export const keyID = (targetId: string, path: string, frame: number): KeyID => `${channelKey(targetId, path)}@${frame}`

export function parseKeyID(id: KeyID): { targetId: string; path: string; frame: number } | null {
  const match = /^([^|]+)\|([^|]+)@(0|[1-9][0-9]*)$/.exec(id)
  if (!match) return null
  const frame = Number(match[3])
  return frame <= MAX_TIMELINE_FRAME ? { targetId: match[1], path: match[2], frame } : null
}

export type DopeChannelRow = {
  kind: 'channel'
  key: ChannelKey
  targetId: string
  path: string
  label: string
  sample: Sample
  keys: readonly Key[]
  draftFrames: readonly number[]
}

export type DopeGroupNode = {
  id: string
  kind: 'scene' | 'object' | 'pose'
  label: string
  children: (DopeGroupNode | DopeChannelRow)[]
}

export type DopeTree = { groups: DopeGroupNode[]; summaryFrames: number[] }

export type BuildDopeTreeOptions = {
  selected?: readonly string[]
  selectedOnly?: boolean
  query?: string
  propertiesTab?: PropertiesTab
  currentFrame?: number
}

export const relationPath = 'bone_links'

// Project step-only keys into the editor. IDs are the source frame numbers.
// Changes are always written back as placement data, never as animation.
function tracks(o: SceneObject): SceneAnimation | undefined {
  if (!o.bone_links?.length) return o.animation
  const keys: Key[] = o.bone_links.map((k) => ({ frame: k.frame, interp: 'constant', value: k.frame }))
  return { ...o.animation, [relationPath]: { keys } }
}

const sortedFrames = (frames: Iterable<number>) => [...new Set(frames)].sort((a, b) => a - b)

export function buildDopeTree(
  scene: Scene,
  unkeyed: PathValues,
  stashedDrafts: StashedDrafts,
  options: BuildDopeTreeOptions = {},
): DopeTree {
  const drafts = new Map<string, Map<string, Set<number>>>()
  const addDrafts = (frame: number, values: PathValues) => {
    for (const [id, paths] of Object.entries(values)) {
      for (const [path, value] of Object.entries(paths)) {
        if (value === undefined) continue
        let channels = drafts.get(id)
        if (!channels) drafts.set(id, channels = new Map())
        let frames = channels.get(path)
        if (!frames) channels.set(path, frames = new Set())
        frames.add(frame)
      }
    }
  }
  addDrafts(options.currentFrame ?? 0, unkeyed)
  for (const bucket of Object.values(stashedDrafts)) addDrafts(bucket.frame, bucket.unkeyed)

  const groups: DopeGroupNode[] = []
  const summary = new Set<number>()
  const query = options.query?.trim().toLowerCase() ?? ''
  const matches = (label: string) => label.toLowerCase().includes(query)
  const selected = new Set(options.selected)
  const filterSelection = options.selectedOnly && selected.size > 0

  const addGroup = (
    id: string, kind: 'scene' | 'object', label: string, animation: SceneAnimation | undefined,
    orderedPaths: string[], sampleOf: (path: string) => Sample | undefined,
  ) => {
    const draftPaths = drafts.get(id)
    const paths = new Set([...Object.keys(animation ?? {}), ...(draftPaths?.keys() ?? [])])
    if (!paths.size) return

    const rows: DopeChannelRow[] = []
    for (const path of new Set([...orderedPaths, ...[...paths].sort()])) {
      if (!paths.has(path)) continue
      const sample = sampleOf(path)
      if (!sample) continue
      const keys = animation?.[path]?.keys ?? []
      rows.push({
        kind: 'channel', key: channelKey(id, path), targetId: id, path, label: path === relationPath ? '骨骼关系' : channelLabel(path), sample, keys,
        draftFrames: sortedFrames(draftPaths?.get(path) ?? []),
      })
    }

    const matchesGroup = matches(label)
    const visible = (row: DopeChannelRow) => matchesGroup || matches(row.label) || matches(row.path)
    const poseRows = kind === 'object' ? rows.filter((row) => row.path.startsWith('pose.')) : []
    const groupedPose = poseRows.length > 0 && rows.length > 1
    const children: DopeGroupNode['children'] = []
    const addRow = (list: DopeGroupNode['children'], row: DopeChannelRow) => {
      list.push(row)
      for (const key of row.keys) summary.add(key.frame)
    }
    for (const row of rows) {
      if ((!groupedPose || !row.path.startsWith('pose.')) && visible(row)) addRow(children, row)
    }
    if (groupedPose) {
      const poseLabel = `骨骼姿态 (${poseRows.length})`
      const pose: DopeGroupNode = { id: `${id}:pose`, kind: 'pose', label: poseLabel, children: [] }
      for (const row of poseRows) {
        if (matches(poseLabel) || visible(row)) addRow(pose.children, row)
      }
      if (pose.children.length) children.push(pose)
    }
    if (children.length) groups.push({ id, kind, label, children })
  }

  if (!filterSelection || options.propertiesTab === 'environment' || options.propertiesTab === 'render') {
    const paths = sceneChannelPaths(scene)
    const ordered = [...paths.filter((path) => path.startsWith('environment.')), ...paths.filter((path) => path.startsWith('render.'))]
    addGroup(SCENE_TARGET, 'scene', '场景', scene.animation, ordered, (path) => sceneChannelOf(path, scene)?.sample)
  }
  for (const object of scene.objects) {
    if (filterSelection && !selected.has(object.id)) continue
    addGroup(object.id, 'object', object.name || '物件', tracks(object), [relationPath, ...channelPaths(object.kind, object.light?.type)],
      (path) => path === relationPath ? 'discrete' : channelOf(path, object.kind, object.light?.type)?.sample)
  }
  return { groups, summaryFrames: sortedFrames(summary) }
}

export function evaluatePreviewAt(scene: Scene, frame: number, mutedChannels: ReadonlySet<string>): EvaluatedScene {
  if (!mutedChannels.size) return evaluateAt(scene, frame)
  const omitMuted = (id: string, animation: SceneAnimation | undefined) => {
    let next = animation
    for (const path of Object.keys(animation ?? {})) {
      if (!mutedChannels.has(channelKey(id, path))) continue
      if (next === animation) next = { ...animation }
      delete next![path]
    }
    return next
  }
  const animation = omitMuted(SCENE_TARGET, scene.animation)
  let objects = scene.objects
  for (const [index, object] of scene.objects.entries()) {
    const next = omitMuted(object.id, object.animation)
    if (next === object.animation) continue
    if (objects === scene.objects) objects = scene.objects.slice()
    objects[index] = { ...object, animation: next }
  }
  return evaluateAt(animation === scene.animation && objects === scene.objects ? scene : { ...scene, animation, objects }, frame)
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

function* allKeys(scene: Scene) {
  for(const o of scene.objects)yield* o.bone_links??[]
  for (const animation of [scene.animation, ...scene.objects.map((object) => object.animation)]) {
    for (const channel of Object.values(animation ?? {})) yield* channel.keys
  }
}

export function effectiveRange(scene: Scene): { start: number; end: number } {
  const r = scene.timeline.range
  if (r && Number.isFinite(r.start) && Number.isFinite(r.end) && r.start < r.end) {
    const start = clamp(Math.round(r.start), 0, MAX_TIMELINE_FRAME - 1)
    return { start, end: clamp(Math.round(r.end), start + 1, MAX_TIMELINE_FRAME) }
  }
  let end = 80
  for (const marker of scene.timeline.markers) end = Math.max(end, marker.frame + 20)
  for (const key of allKeys(scene)) end = Math.max(end, key.frame + 10)
  return { start: 0, end: Math.min(end, MAX_TIMELINE_FRAME) }
}

const tickSteps = [1, 2, 5, 10, 20, 25, 50, 100, 200, 500, 1000, 2000, 5000, 10000]

export function adaptiveTicks(startFrame: number, endFrame: number, pxPerFrame: number): {
  majorStep: number; minorStep: number; major: number[]; minor: number[]
} {
  const majorStep = tickSteps.find((step) => step * pxPerFrame >= 64) ?? 10000
  const minorStep = majorStep % 5 === 0 ? majorStep / 5 : majorStep % 2 === 0 ? majorStep / 2 : 1
  const major: number[] = []
  const minor: number[] = []
  const start = Math.max(0, startFrame)
  const end = Math.min(endFrame, MAX_TIMELINE_FRAME)
  for (let frame = Math.ceil(start / minorStep) * minorStep; frame <= end; frame += minorStep) {
    (frame % majorStep === 0 ? major : minor).push(frame)
  }
  return { majorStep, minorStep, major, minor }
}

export function gestureZoomFactor(previousScale: number, scale: number): number {
  return Number.isFinite(scale) && scale > 0 ? scale / previousScale : 1
}

export function blocksTimelineShortcut(keyMove: boolean, shotDrag: boolean, menu: boolean, code: string): boolean {
  return keyMove || ((shotDrag || menu) && /^(Delete|Backspace|Key[XGDTAIRS])$/.test(code))
}

export function zoomAroundFrame(
  view: { scrollLeft: number; pxPerFrame: number }, anchorFrame: number, anchorOffsetX: number,
  factor: number, minPx = 2, maxPx = 48,
): { pxPerFrame: number; scrollLeft: number } {
  const pxPerFrame = clamp(view.pxPerFrame * factor, minPx, maxPx)
  return { pxPerFrame, scrollLeft: Math.max(0, anchorFrame * pxPerFrame - anchorOffsetX) }
}

export function hitTestMarquee(
  items: readonly { keyId: KeyID; x: number; y: number }[],
  rect: { x0: number; y0: number; x1: number; y1: number },
): KeyID[] {
  const minX = Math.min(rect.x0, rect.x1)
  const maxX = Math.max(rect.x0, rect.x1)
  const minY = Math.min(rect.y0, rect.y1)
  const maxY = Math.max(rect.y0, rect.y1)
  return items.filter(({ x, y }) => x >= minX && x <= maxX && y >= minY && y <= maxY).map(({ keyId }) => keyId)
}

type KeyHit = {
  id: KeyID
  targetId: string
  path: string
  key: Key
  frames: ReadonlyMap<number, Key>
  sample: Sample
  sceneUnit?: SceneUnit
}

function selectedHits(scene: Scene, selection: Iterable<KeyID>): KeyHit[] {
  const objects = new Map(scene.objects.map((object) => [object.id, object]))
  const hits: KeyHit[] = []
  const channels = new Map<ChannelKey, ReadonlyMap<number, Key>>()
  for (const id of new Set(selection)) {
    const parsed = parseKeyID(id)
    if (!parsed) continue
    const { targetId, path, frame } = parsed
    const object = objects.get(targetId)
    const isScene = targetId === SCENE_TARGET
    const spec = isScene ? sceneChannelOf(path, scene)
      : path === relationPath ? { sample: 'discrete' as const }
        : object && channelOf(path, object.kind, object.light?.type)
    if (!spec) continue
    const sceneUnit = isScene ? sceneChannelUnit(path) : undefined
    const channel = channelKey(targetId, path)
    let frames = channels.get(channel)
    if (!frames) {
      const animation = isScene ? scene.animation : object && (path === relationPath ? tracks(object) : object.animation)
      if (!animation?.[path]) continue
      frames = new Map(animation[path].keys.map((key) => [key.frame, key]))
      channels.set(channel, frames)
    }
    const key = frames.get(frame)
    if (key) hits.push({ id, targetId, path, key, frames, sample: spec.sample, sceneUnit })
  }
  return hits
}

function clampedDelta(hits: readonly KeyHit[], delta: number): number {
  if (!hits.length || Number.isNaN(delta)) return 0
  let min = MAX_TIMELINE_FRAME
  let max = 0
  for (const { key } of hits) {
    min = Math.min(min, key.frame)
    max = Math.max(max, key.frame)
  }
  return clamp(Math.round(delta), -min, MAX_TIMELINE_FRAME - max) || 0
}

function keyOperations(
  scene: Scene, hits: readonly KeyHit[], write: (patch: AnimationPatch, hit: KeyHit) => void,
): SceneOperation[] {
  const objects = new Map<string, AnimationPatch>()
  const settings = new Map<SceneUnit, AnimationPatch>()
  const relations = new Map<string, AnimationPatch>()
  for (const hit of hits) {
    if (hit.path === relationPath) {
      const changes = relations.get(hit.targetId) ?? {}
      write(changes, hit)
      relations.set(hit.targetId, changes)
      continue
    }
    const patch = hit.sceneUnit ? settings.get(hit.sceneUnit) ?? {} : objects.get(hit.targetId) ?? {}
    write(patch, hit)
    if (hit.sceneUnit) settings.set(hit.sceneUnit, patch)
    else objects.set(hit.targetId, patch)
  }
  const ops: SceneOperation[] = []
  const updates = new Map<string, ObjectUpdate>()
  for (const [object_id, animation] of objects) updates.set(object_id, { object_id, animation })
  // Read all moved keys from the original track even if their source was
  // deleted or overwritten by a preceding move in this same operation.
  for (const [id, patch] of relations) {
    const links = scene.objects.find((o) => o.id === id)?.bone_links ?? []
    const original = new Map(links.map((k) => [k.frame, k]))
    const byFrame = new Map(original)
    for (const key of patch.delete ?? []) byFrame.delete(key.frame)
    for (const key of patch.set ?? []) {
      const link = typeof key.value === 'number' ? original.get(key.value) : undefined
      if (link) byFrame.set(key.frame, { ...link, frame: key.frame })
    }
    const bone_links = [...byFrame.values()].sort((a, b) => a.frame - b.frame)
    updates.set(id, { ...updates.get(id), object_id: id, bone_links })
  }
  if (updates.size) ops.push({ op: 'update_objects', updates: [...updates.values()] })
  for (const [unit, animation] of settings) {
    ops.push(unit === 'environment' ? { op: 'set_environment', animation } : { op: 'set_render', animation })
  }
  return ops
}

function movedSelection(hits: readonly KeyHit[], delta: number): KeyID[] {
  return hits.map(({ targetId, path, key }) => keyID(targetId, path, key.frame + delta))
}

export function moveKeys(scene: Scene, selectedKeys: Iterable<KeyID>, rawDelta: number): {
  ops: SceneOperation[]; delta: number; nextSelected: KeyID[]
} {
  const hits = selectedHits(scene, selectedKeys)
  const delta = clampedDelta(hits, rawDelta)
  const ops = delta ? keyOperations(scene, hits, (patch, { path, key }) => {
    patch.delete ??= []
    patch.set ??= []
    patch.delete.push({ path, frame: key.frame })
    patch.set.push({ ...key, path, frame: key.frame + delta })
  }) : []
  return { ops, delta, nextSelected: movedSelection(hits, delta) }
}

export type DuplicateTarget = {
  targetId: string
  path: string
  fromFrame: number
  toFrame: number
  interp: Key['interp']
  overwrites: 'none' | 'source' | 'unselected'
}

function duplicateTargets(hits: readonly KeyHit[], delta: number) {
  const selection = new Set(hits.map(({ id }) => id))
  const targets: DuplicateTarget[] = []
  let sourceOverwriteCount = 0
  let unselectedOverwriteCount = 0
  for (const { targetId, path, key, frames } of hits) {
    const toFrame = key.frame + delta
    let overwrites: DuplicateTarget['overwrites'] = 'none'
    if (delta && frames.has(toFrame)) {
      if (selection.has(keyID(targetId, path, toFrame))) {
        overwrites = 'source'
        sourceOverwriteCount++
      } else {
        overwrites = 'unselected'
        unselectedOverwriteCount++
      }
    }
    targets.push({ targetId, path, fromFrame: key.frame, toFrame, interp: key.interp, overwrites })
  }
  return { targets, overwriteCount: sourceOverwriteCount + unselectedOverwriteCount, sourceOverwriteCount, unselectedOverwriteCount }
}

export function duplicatePreview(scene: Scene, selectedKeys: Iterable<KeyID>, rawDelta: number) {
  const hits = selectedHits(scene, selectedKeys)
  const delta = clampedDelta(hits, rawDelta)
  return { delta, ...duplicateTargets(hits, delta) }
}

export function duplicateKeys(scene: Scene, selectedKeys: Iterable<KeyID>, rawDelta: number): {
  ops: SceneOperation[]; delta: number; nextSelected: KeyID[]; overwriteCount: number
} {
  const hits = selectedHits(scene, selectedKeys)
  const delta = clampedDelta(hits, rawDelta)
  const ops = delta ? keyOperations(scene, hits, (patch, { path, key }) => {
    (patch.set ??= []).push({ ...key, path, frame: key.frame + delta })
  }) : []
  return { ops, delta, nextSelected: movedSelection(hits, delta), overwriteCount: delta ? duplicateTargets(hits, delta).overwriteCount : 0 }
}

export function deleteSelectedKeys(scene: Scene, selectedKeys: Iterable<KeyID>): { ops: SceneOperation[]; count: number } {
  const hits = selectedHits(scene, selectedKeys)
  const ops = keyOperations(scene, hits, (patch, { path, key }) => {
    (patch.delete ??= []).push({ path, frame: key.frame })
  })
  return { ops, count: hits.length }
}

export function setKeyInterp(scene: Scene, selectedKeys: Iterable<KeyID>, interp: KeyInterp): {
  ops: SceneOperation[]; changed: number; skippedDiscrete: number
} {
  const hits = selectedHits(scene, selectedKeys)
  const writable = hits.filter(({ path, sample }) => path !== relationPath && (interp === 'constant' || sample !== 'discrete'))
  const ops = keyOperations(scene, writable, (patch, { path, key }) => {
    (patch.set ??= []).push({ ...key, path, interp })
  })
  return { ops, changed: writable.length, skippedDiscrete: hits.length - writable.length }
}

export type PlaybackClock = { lastNow: number; carryMs: number }

export function stepPlaybackClock(clock: PlaybackClock, now: number, fps: number, maxDtMs = 250): {
  steps: number; next: PlaybackClock
} {
  const frameMs = 1000 / Math.max(1, fps)
  const rawDt = Math.max(0, now - clock.lastNow)
  const clampedDt = Math.min(rawDt, maxDtMs)
  const total = (rawDt > maxDtMs ? 0 : clock.carryMs) + clampedDt
  const steps = Math.floor(total / frameMs)
  return { steps, next: { lastNow: now, carryMs: total - steps * frameMs } }
}

export function advancePlaybackFrame(frame: number, steps: number, range: { start: number; end: number }, loop: boolean): {
  nextFrame: number; stopped: boolean; wrapped: boolean
} {
  const start = clamp(range.start, 0, MAX_TIMELINE_FRAME)
  const end = clamp(range.end, 0, MAX_TIMELINE_FRAME)
  const span = Math.max(1, end - start + 1)
  if (steps <= 0) return { nextFrame: clamp(frame, 0, MAX_TIMELINE_FRAME), stopped: false, wrapped: false }
  if (loop) {
    const offset = frame < start || frame > end ? 0 : frame - start
    const raw = offset + steps
    return { nextFrame: start + (raw % span), stopped: false, wrapped: raw >= span }
  }
  const raw = frame + steps
  return { nextFrame: Math.min(raw, end), stopped: raw >= end, wrapped: false }
}

export type MarkerGroup = { frame: number; markers: Marker[] }

export function groupMarkersByFrame(markers: readonly Marker[]): MarkerGroup[] {
  const sorted = [...markers].sort((a, b) => a.frame - b.frame)
  const groups: MarkerGroup[] = []
  for (const marker of sorted) {
    const last = groups.at(-1)
    if (last && last.frame === marker.frame) last.markers.push(marker)
    else groups.push({ frame: marker.frame, markers: [marker] })
  }
  return groups
}

export function latestShotFrameAtOrBefore(markers: readonly Marker[], frame: number): number | null {
  let latest: number | null = null
  for (const marker of markers) {
    if (marker.frame <= frame && (latest === null || marker.frame > latest)) latest = marker.frame
  }
  return latest
}

export function latestShotAtOrBefore(markers: readonly Marker[], frame: number): Marker | null {
  let latest: Marker | null = null
  for (const marker of markers) {
    if (marker.frame <= frame && (!latest || marker.frame > latest.frame)) latest = marker
  }
  return latest
}

export function playbackCameraAt(
  markers: readonly Marker[],
  objects: readonly SceneObject[],
  prevFrame: number | null,
  nextFrame: number,
  activeCamera?: string | null,
): string | null {
  const nextGroupFrame = latestShotFrameAtOrBefore(markers, nextFrame)
  if (nextGroupFrame === null) return null
  if (prevFrame !== null && prevFrame <= nextFrame && latestShotFrameAtOrBefore(markers, prevFrame) === nextGroupFrame) return null
  const validCameras = new Set(objects.filter((o) => o.kind === 'camera').map((o) => o.id))
  const cameras = markers
    .filter((m) => m.frame === nextGroupFrame && Boolean(m.camera_object_id) && validCameras.has(m.camera_object_id))
    .map((m) => m.camera_object_id)
  if (!cameras.length) return null
  if (activeCamera && cameras.includes(activeCamera)) return activeCamera
  return cameras[0]
}

const nearer = (candidate: number, nearest: number, dir: -1 | 1) => dir * (candidate - nearest) < 0

export function adjacentKeyFrame(scene: Scene, currentFrame: number, dir: -1 | 1): number | null {
  let next: number | null = null
  for (const { frame } of allKeys(scene)) {
    if (dir * (frame - currentFrame) > 0 && (next === null || nearer(frame, next, dir))) next = frame
  }
  return next
}

export function adjacentShot(markers: readonly Marker[], currentFrame: number, dir: -1 | 1): Marker | null {
  let next: Marker | null = null
  for (const marker of markers) {
    if (dir * (marker.frame - currentFrame) > 0 && (!next || nearer(marker.frame, next.frame, dir))) next = marker
  }
  return next
}
