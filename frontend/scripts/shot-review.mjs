import { performance, comparePerformance } from '../src/shootstudio/performance.ts'
import { aspectOf } from '../src/creative-scene/cameraOptics.ts'
import { builtinModel } from '../src/creative-scene/models/catalog.ts'
import { shownIn } from '../src/creative-scene/objects/shadowBudget.ts'
import { evaluateChannelsAt } from '../src/creative-scene/timeline/evaluate.ts'
import { BodyRig, female, male } from '../src/shootpose/body.ts'
import { projection } from '../src/shootroom/geometry.ts'
import { skeleton } from './direct-frame.mjs'
import { resolveFrame } from './scene-grip.mjs'

// Re-evaluate the actual keys, attachment constraints and native camera.
// The isolated rig used to pose an actor cannot report the final composition.
export function review(scene, samples, limits = {}, studio = false) {
  const last = new Map()
  const rigs = new Map(),
    frames = new Map()
  for (const { report } of samples) {
    const { marker } = report
    const { frame } = marker
    if (!frames.has(frame)) {
      const state = evaluateChannelsAt(scene, frame)
      const { solved } = resolveFrame({ source: scene, resolve_frame: frame })
      const byID = new Map(solved.map((o) => [o.id, o]))
      frames.set(frame, { ...state, objects: state.objects.map((o) => ({ ...o, ...byID.get(o.id) })) })
    }
    const state = frames.get(frame)
    const visible = shownIn(state.objects)
    const people = state.objects.filter((o) => [female, male].includes(o.model?.builtin) && visible(o.id))
    const project = projection(state, marker.camera_object_id, frame)
    const details = report.actors ?? []
    const rows = details.length ? details : people.map((o) => ({ object_id: o.id, name: o.name }))
    report.actors = rows
    report.screen_percent = {}
    report.metres = {}
    for (const [index, person] of rows.entries()) {
      const actor = people.find((o) => o.id === person.object_id)
      if (!actor) continue
      const type = actor.model.builtin
      if (!rigs.has(type)) rigs.set(type, new BodyRig(type, skeleton(builtinModel(type))))
      const { distance, points, projected, outside } = project(rigs.get(type), actor, limits.headwear_m)
      if (studio) {
        const camera = state.objects.find((o) => o.id === marker.camera_object_id)
        const result = performance(project, rigs.get(type), actor, aspectOf(camera.camera.aspect))
        const previous = last.get(actor.id)
        const diff = previous && comparePerformance(previous, result)
        person.performance = { ...result.metrics, ...(diff ? { change: diff } : {}) }
        for (const s of result.cautions) report.warnings.push(person.name + ' · ' + s)
        if (diff?.similar && !marker.variant_kind)
          report.warnings.push(person.name + ' · 与上一组动作相近，确认是同一瞬间的连续机位还是不同表演')
        if (
          result.metrics.full_body &&
          person.study?.balance &&
          Math.abs(
            person.study.balance.bend - result.metrics.knees_deg[person.study.balance.left_pct >= 50 ? 0 : 1],
          ) > 8
        )
          report.warnings.push(person.name + ' · 为了双脚同时着地，支撑膝实际弯曲比目标更深，可缩小步幅')
        last.set(actor.id, result)
      }
      const prefix = index + 1 + '.'
      for (const [key, p] of Object.entries(points)) {
        const pixel = projected[key]
        report.screen_percent[prefix + key] = pixel === 'behind' ? pixel : pixel.map(Math.round)
        report.metres[prefix + key] = p.toArray().map((v) => +v.toFixed(3))
      }
      person.horizontal_m = +distance.toFixed(3)
      const message = person.name + ' · 机位至站位水平距离超过现场退距'
      if (limits.retreat_m != null && distance > limits.retreat_m && !report.warnings.includes(message))
        report.warnings.push(message)
      const edges = outside.filter((k) => /^(prop_|headwear$|crown$)/.test(k))
      if (studio) {
        for (const [key, name] of [
          ['leftFoot', '左脚'],
          ['rightFoot', '右脚'],
          ['leftHand', '左手'],
          ['rightHand', '右手'],
        ]) {
          if (outside.includes(key)) edges.push(name)
        }
      }
      if (edges.length)
        report.warnings.push(person.name + ' · ' + edges.join(' / ') + ' 在画面外，请确认是否有意裁切')
      const tip = points.prop_high
      if (tip && tip.y < -0.02)
        report.warnings.push(person.name + ' · 道具端点低于地面约 ' + Math.round(-100 * tip.y) + ' cm')
    }
  }
}
