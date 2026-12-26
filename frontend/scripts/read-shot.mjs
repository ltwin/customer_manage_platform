// Lightweight, evaluated camera notes. No code, raw tracks or embedded media.
import { readFileSync } from 'node:fs'
import { Vector3 } from 'three'
import { evaluateChannelsAt } from '../src/creative-scene/timeline/evaluate.ts'
import { worldOf } from '../src/creative-scene/state/world.ts'
import { shownIn } from '../src/creative-scene/objects/shadowBudget.ts'
import { review } from './shot-review.mjs'

const tuple = (v) => v.toArray().map((n) => Math.round(n * 1000) / 1000)
export function readShot({ target, shot, frame }) {
  const list = target.timeline?.markers ?? []
  const selected = shot
    ? list.find((m) => m.id === shot)
    : frame == null
      ? undefined
      : list.find((m) => m.frame === frame)
  if (shot && !selected) throw Error('分镜标记不存在，请先省略 shot 读取目录。')
  if (selected && frame != null && selected.frame !== frame) throw Error('帧号与标记不符，请先核对来源。')
  const timeline = list
    .slice(0, 24)
    .map(({ id, name, frame, variant_of }) => ({ id, name, frame, variant_of }))
  const out = { shots: timeline, total: list.length, engine: target.render.engine }
  if (!selected && frame == null) return out
  const time = selected?.frame ?? frame
  const actual = evaluateChannelsAt(target, time)
  const shown = shownIn(actual.objects)
  const world = worldOf(actual.objects)
  const at = (o) => tuple(new Vector3().setFromMatrixPosition(world(o.id)))
  const axis = (o) => tuple(new Vector3(0, 0, -1).transformDirection(world(o.id)))
  const visible = actual.objects.filter((o) => shown(o.id))
  const camera = actual.objects.find((o) => o.id === selected?.camera_object_id && o.camera)
  out.frame = time
  out.ambient = actual.environment.ambient
  out.sky =
    actual.environment.sky.kind === 'color' ? actual.environment.sky.color : actual.environment.sky.kind
  out.exposure_ev = actual.render.exposure_ev
  out.lights = visible
    .filter((o) => o.light)
    .slice(0, 12)
    .map((o) => ({ name: o.name, at: at(o), direction: axis(o), ...o.light }))
  const set = visible.filter((o) => o.primitive && o.primitive.builtin !== 'ground@1')
  out.layout = set
    .slice(0, 24)
    .map((o) => ({
      name: o.name,
      at: at(o),
      shape: o.primitive.builtin,
      size: o.primitive.params,
      scale: tuple(new Vector3().setFromMatrixScale(world(o.id))),
      forward: axis(o),
    }))
  if (set.length > 24) out.more_layout = set.length - 24
  if (!camera) return out
  out.camera = {
    at: at(camera),
    direction: axis(camera),
    mm: camera.camera.focal_mm,
    aspect: camera.camera.aspect,
  }
  out.shot = selected.id
  const entry = { marker: selected, warnings: [] }
  review(target, [{ report: entry }], {}, true)
  out.actors = entry.actors.map((person, i) => {
    const point = (key) => entry.metres[i + 1 + '.' + key]
    return {
      id: person.object_id,
      name: person.name,
      head: point('head'),
      hips: point('hips'),
      left: point('leftHand'),
      right: point('rightHand'),
      prop_high: point('prop_high'),
      prop_low: point('prop_low'),
      horizontal_m: person.horizontal_m,
      card: selected.cast_refs?.find((c) => c.actor_id === person.object_id)?.revision_id,
      performance: person.performance,
    }
  })
  out.warnings = entry.warnings
  return out
}
if (import.meta.main) {
  try {
    process.stdout.write(JSON.stringify({ report: readShot(JSON.parse(readFileSync(0, 'utf8'))) }))
  } catch (e) {
    process.stdout.write(JSON.stringify({ error: e.message }))
  }
}
