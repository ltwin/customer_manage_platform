import type { SceneDocument, Marker, SceneObject } from '../creative-scene/api.ts'
import { newMarkerID } from '../creative-scene/ids.ts'
import { evaluateChannelsAt } from '../creative-scene/timeline/evaluate.ts'
import { applyOps } from '../creative-scene/state/apply.ts'
import { lastUsed, writeTakes } from './tracks.mjs'

// Branch off the raw channel samples. Solving hand attachments before
// keying would apply the grip offset twice. Static set geometry is shared.
export function exposureTake(doc: SceneDocument, source: Marker, ev: number) {
  const { scene } = doc
  if (scene.environment.sky.kind === 'physical') throw Error('物理天空有单独的曝光设置，请在 3D 场景中调整。')
  const original = scene.timeline.markers.find((m) => m.id === source.id)
  if (
    !original?.camera_object_id ||
    original.frame !== source.frame ||
    original.camera_object_id !== source.camera_object_id
  )
    throw Error('请重新选择这版机位')
  if (!Number.isFinite(ev) || Math.abs(ev) > 10) throw Error('曝光补偿超出范围')
  const frame = lastUsed(scene) + (scene.timeline.fps ?? 24)
  if (frame > 100000) throw Error('时间线末尾没有足够空间')
  const value = evaluateChannelsAt(scene, original.frame)
  const moving = new Set(scene.objects.filter((o) => o.animation || o.bone_links?.length).map((o) => o.id))
  const values = new Map<string, SceneObject>()
  for (const o of value.objects) if (moving.has(o.id)) values.set(o.id, o)
  const state = { ...value, render: { ...value.render, exposure_ev: ev } }
  const change = ev - value.render.exposure_ev
  const step = (change >= 0 ? '+' : '') + change.toFixed(1)
  const suffix = ' · 曝光 ' + ev.toFixed(1) + ' EV（调整 ' + step + ' EV）'
  const label = original.name.replace(/ · 曝光 [+-]?[0-9.]+ EV（调整 [+-][0-9.]+ EV）$/, '')
  const name =
    Array.from(label)
      .slice(0, 48 - suffix.length)
      .join('') + suffix
  const marker: Marker = {
    ...original,
    id: newMarkerID(),
    name,
    frame,
    variant_of: original.variant_of ?? original.id,
    variant_kind: 'light',
  }
  const operations = writeTakes(scene, [{ frame, sampleAt: original.frame, values, state }], [marker], [])
  const preview = { ...doc, scene: applyOps({ scene, title: doc.title }, operations).scene }
  return { operations, preview, marker }
}
