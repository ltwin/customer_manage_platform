// Shared photometry. The model never supplies a meter result or calibration.
import { Vector3 } from 'three'
import { ambientLevel, incident, solvePower } from '../src/creative-scene/fixtures/incident.ts'
import {
  flashSource,
  matchingCalibration,
  powerLabel,
  rated,
  godox,
  stepOf,
} from '../src/creative-scene/fixtures/flash.ts'
import { worldOf } from '../src/creative-scene/state/world.ts'
import { shownIn } from '../src/creative-scene/objects/shadowBudget.ts'
import { sensorPosition } from '../src/shootphoto/sensorPosition.ts'
import { BodyRig, female, male } from '../src/shootpose/body.ts'
import { builtinModel } from '../src/creative-scene/models/catalog.ts'
import { skeleton } from './direct-frame.mjs'
const fail = (reason) => {
  throw Error(reason)
}
const num = (n) => (n == null ? null : +n.toFixed(3))
export const venueKeys = ['ambient_iso', 'ambient_shutter_s', 'ambient_f_stop']
export const cameraKeys = ['iso', 'shutter_s', 'f_stop']

export function validatePhoto(args, enabled) {
  const present = (names) => names.some((n) => args[n] !== undefined)
  if (
    !enabled &&
    (present([
      ...venueKeys,
      ...cameraKeys,
      'match_exposure',
      'flash_thirds',
      'meter_at',
      'meter_target',
      'meter_toward',
    ]) ||
      ['ad200', 'ad400pro'].includes(args.head) ||
      ['octa60', 'deep120', 'h200'].includes(args.modifier))
  )
    fail('当前版本不支持实机测光')
  if (!enabled) return
  if (
    args.meter_at &&
    (args.meter_target ||
      args.meter_at.length !== 3 ||
      !Array.isArray(args.meter_at) ||
      args.meter_at.some((n) => !Number.isFinite(n) || Math.abs(n) > 100000))
  )
    fail('请使用有效测光点或 meter_target')
  if (args.meter_target && !['head', 'chest', 'knees', 'background'].includes(args.meter_target))
    fail('未知测光位置')
  if (
    [args.power, args.change_ev, args.flash_thirds, args.match_exposure || undefined].filter(
      (v) => v !== undefined,
    ).length > 1
  )
    fail('仅指定一种功率调整方式')
  if (present(venueKeys)) {
    if (!venueKeys.every((k) => args[k] !== undefined)) fail('请同时给出关闪时的 ISO、光圈、快门')
    const allowed = [
      'frame',
      'document_id',
      'based_on_revision',
      'scope',
      'camera_id',
      'subject_id',
      'meter_at',
      'meter_target',
      'meter_toward',
      ...venueKeys,
    ]
    if (Object.keys(args).some((k) => !allowed.includes(k))) fail('现场匹配应与灯具和相机写入分开')
  }
}

export function specifyPower(args, light, prior) {
  const kit = light.fixture ?? prior.fixture
  if (!rated(kit)) {
    if (args.match_exposure || args.flash_thirds !== undefined) fail('请先指定神牛 AD200 或 AD400Pro')
    return false
  }
  const third = args.change_ev != null ? Math.round(args.change_ev * 3) : undefined
  if (third !== undefined && Math.abs(third / 3 - args.change_ev) > 0.001) fail('神牛功率使用三分之一档')
  if (args.power != null && args.power !== 0) fail('神牛闪光灯请用 flash_thirds 指定相对全光档位')
  const step = args.flash_thirds ?? stepOf(kit) + (third ?? 0)
  if (!Number.isInteger(step) || step > 0 || step < godox[kit.head].min) fail('超出该灯可用的功率档位')
  if (args.flash_thirds != null || third !== undefined) {
    light.fixture = { ...kit, flash_thirds: step }
    if (prior.intensity === 0) light.intensity = 18
  }
  if (args.power === 0) light.intensity = 0
  return true
}

function context(env, args, edited, environment) {
  // A frozen pending edit is incomplete by design. It cannot act as an
  // authorisation to overwrite a draft or provide an authoritative solve.
  if (env.work?.draft) return { error: '先拍下或还原本镜手调，再按已保存的灯光解算' }
  const objects = edited
    ? [...env.state.objects.filter((o) => o.id !== edited.id), edited]
    : [...env.state.objects]
  let camera = env.report.camera_id
  if (!camera && env.view?.camera && env.work?.exposure_mode) {
    camera = 'virtual'
    objects.push({ ...env.view, id: camera, kind: 'camera', visible: true, parent_id: null })
  }
  if (!camera) return { error: '需要一个明确机位' }
  const scene = { ...env.state, objects, ...(environment ? { environment } : {}) }
  const world = worldOf(objects),
    shown = shownIn(objects)
  if (
    args.meter_toward &&
    !objects.some(
      (o) => o.id === args.meter_toward && o.light && o.light.type !== 'directional' && shown(o.id),
    )
  )
    return { error: '测光朝向需要当前可见的局部灯 ID' }
  let point
  if (args.meter_at) point = new Vector3().fromArray(args.meter_at)
  else {
    const subject = objects.find((o) => o.id === env.report.actor_id && shown(o.id))
    const id = subject?.model?.builtin
    if (id !== female && id !== male) return { error: '请明确主体或提供 meter_at 世界坐标' }
    const rig = new BodyRig(id, skeleton(builtinModel(id)))
    rig.set(subject.pose ?? {})
    const key = args.meter_target ?? 'head'
    point = sensorPosition(rig, key).applyMatrix4(world(subject.id))
    if (key === 'background')
      point.addScaledVector(
        point
          .clone()
          .sub(new Vector3().setFromMatrixPosition(world(camera)))
          .setY(0)
          .normalize(),
        1.5,
      )
  }
  if (!scene.environment?.ambient || !scene.environment.sky) return { error: '场景未配置环境' }
  const reading = incident(scene, camera, point, args.meter_toward)
  return { reading, scene }
}
export function reportMeter(env, args, edited, environment) {
  const { reading: m, error, scene } = context(env, args, edited, environment)
  if (error) return { unavailable: error }
  const focus = edited?.id ?? env.work?.selected_id
  const lamps = new Map(scene.objects.filter((o) => o.light).map((o) => [o.id, o.light.fixture]))
  const rows = m.rows
    .sort((a, b) => Number(b.id === focus) - Number(a.id === focus))
    .slice(0, 10)
    .map((r) => {
      const kit = lamps.get(r.id)
      const match = rated(kit) ? solvePower(m, r.id, kit) : null
      return {
        id: r.id,
        distance_m: num(r.distance),
        source: r.source,
        scaled: r.scaled || undefined,
        center_blocked: r.occluded || undefined,
        flash: r.flash,
        aperture: r.h > 0 ? num(r.aperture) : null,
        step: r.step,
        match_thirds: match?.step,
        limit: match?.error,
      }
    })
  return {
    point_m: m.point.map(num),
    toward: m.toward,
    at: args.meter_at ? 'custom' : (args.meter_target ?? 'head'),
    method: '平面 C250 直射估算，含基本盒体中心遮挡，GI 反射、人体遮挡和雾须回看',
    iso: m.iso,
    shutter_s: m.seconds,
    f_stop: m.f,
    unavailable: m.reason ?? undefined,
    ambient_lux: num(m.continuous / m.seconds),
    flash_percent: !m.reason && m.total > 0 ? num(100 * m.share) : null,
    aperture: !m.reason && m.total > 0 ? num(m.aperture) : null,
    offset_ev: m.reason ? null : num(m.offset),
    strongest_two_ev: m.reason ? null : num(m.ratio),
    light_count: m.rows.length,
    rows,
  }
}
// Only solve after the requested movement and modifier change have been
// applied in memory. One native write, with the original lamp ID.
export function fitMeter(env, args, change, result) {
  const kit = result.light?.fixture
  if (!rated(kit)) fail('只有神牛外拍闪灯可自动匹配')
  const { reading, error } = context(env, args, result)
  if (error) fail(error)
  const solved = solvePower(reading, result.id, kit)
  if (solved.error) fail(solved.error)
  const fixture = { ...kit, flash_thirds: solved.step }
  change.light = { ...change.light, fixture }
  result.light = { ...result.light, fixture }
}
export function adjustAmbient(env, args, source, local) {
  if (local && !env.markers.some((m) => m.frame === args.frame)) fail('请指定已有分镜')
  if (!local && Object.keys(source.animation ?? {}).some((k) => k.startsWith('environment.')))
    fail('环境已有动画，按镜调整')
  const { reading, error } = context(env, args)
  if (error) fail(error)
  if (
    env.state.environment.sky.kind !== 'color' ||
    env.state.environment.ambient.color.toLowerCase() === '#000000'
  )
    fail('只支持纯色场地与非黑环境填充')
  const fit = ambientLevel(reading, {
    iso: args.ambient_iso,
    f: args.ambient_f_stop,
    seconds: args.ambient_shutter_s,
  })
  if (fit.error) fail(fit.error)
  const active = env.state.environment
  const environment = { ...active, ambient: { ...active.ambient, intensity: fit.level } }
  return {
    report: {
      ...env.report,
      scope: local ? 'frame' : 'scene',
      paths: ['environment.ambient.intensity'],
      meter: reportMeter(env, args, null, environment),
    },
    operations: [
      { op: 'set_environment', environment: local ? { ambient: { intensity: fit.level } } : environment },
    ],
  }
}
export function ratedReport(kit) {
  if (!rated(kit)) return {}
  return { power: powerLabel(stepOf(kit)), flash_thirds: stepOf(kit), output_source: flashSource(kit) }
}
export function keepReading(kit) {
  const clean = matchingCalibration(kit)
  if (!rated(clean)) delete clean.flash_thirds
  return clean
}
