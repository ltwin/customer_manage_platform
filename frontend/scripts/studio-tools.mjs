// Local CPU geometry and photometry for the studio. No fetched files or generated code. The native
// scene command remains the only writer, with the same units and run receipts.
import {
  fitted,
  aperture,
  opticOf,
  optics,
  modifiers,
  plain,
  gels,
  kitFor,
  studioLamp,
} from '../src/creative-scene/fixtures/catalog.ts'
import {
  adjustAmbient,
  cameraKeys,
  fitMeter,
  keepReading,
  ratedReport,
  reportMeter,
  specifyPower,
  validatePhoto,
  venueKeys,
} from './studio-meter.mjs'
import { readFileSync } from 'node:fs'
import { Euler, Matrix4, PerspectiveCamera, Quaternion, Vector3 } from 'three'
import { cameraDefaults, lightDefaultsOf, maxLightIntensity } from '../src/creative-scene/state/apply.ts'
import { localUnder, worldOf } from '../src/creative-scene/state/world.ts'
import { newObjectID } from '../src/creative-scene/ids.ts'
import { lockedIn, shownIn } from '../src/creative-scene/objects/shadowBudget.ts'
import { aspectOf, verticalFov } from '../src/creative-scene/cameraOptics.ts'
import { atFrame, relationsAt } from '../src/creative-scene/rig/relations.ts'
import { evaluateChannelsAt } from '../src/creative-scene/timeline/evaluate.ts'
import { builtinModel } from '../src/creative-scene/models/catalog.ts'
import { frameEdges } from '../src/shootroom/geometry.ts'
import { BodyRig, female, male, v, rad } from '../src/shootpose/body.ts'
import { lightForShot } from '../src/shootphoto/shotScope.ts'
import { fixtureAt, position, toAngle } from '../src/shootphoto/spatial.ts'
import { skeleton } from './direct-frame.mjs'
import { mapped } from './scene-grip.mjs'
import { hasTracking } from '../src/creative-scene/rig/tracking.ts'
import { applyStudioTracking, trackingReport } from './studio-track.mjs'

const round = (n) => +n.toFixed(4)
const numbers = (p) => p.toArray().map(round)
const fail = (reason) => {
  throw Error(reason)
}
const axis = new Vector3(0, 1, 0)
const has = (a, fields) => fields.some((k) => a[k] != null)
const moving = ['azimuth_deg', 'distance_m', 'height_m']
const pointing = ['aim', 'aim_at']
const fitting = ['head', 'modifier', 'grid', 'cloth', 'gel']
const photometry = ['match_exposure', 'flash_thirds', 'change_ev', 'power', 'color', ...fitting]
const lensFields = [...cameraKeys, 'focal_mm', 'aspect', 'roll_deg']
function check(a, key, min, max) {
  const n = a[key]
  if (n !== undefined && (!Number.isFinite(n) || n < min || n > max))
    fail(key + ' 须在 ' + min + ' 到 ' + max + ' 之间')
}
function validate(a) {
  check(a, 'frame', 0, 100000)
  if (!Number.isInteger(a.frame)) fail('请指定整数帧')
  check(a, 'azimuth_deg', -180, 180)
  check(a, 'height_m', -20, 100)
  check(a, 'distance_m', 0.05, 500)
  check(a, 'headwear_m', 0, 2)
  check(a, 'roll_deg', -180, 180)
  check(a, 'iso', 25, 102400)
  check(a, 'shutter_s', 1 / 8000, 30)
  check(a, 'f_stop', 0.5, 64)
  check(a, 'focal_mm', 8, 800)
  check(a, 'power', 0, 100000)
  check(a, 'change_ev', -10, 10)
  if (a.color !== undefined && !/^#[\da-f]{6}$/i.test(a.color)) fail('颜色采用 #rrggbb')
  if (a.aspect !== undefined && !/^([1-9]|[12]\d|3[0-2]):([1-9]|[12]\d|3[0-2])$/.test(a.aspect))
    fail('画幅须为 2:3 这类整数比')
  if (
    a.aim_at &&
    (!Array.isArray(a.aim_at) ||
      a.aim_at.length !== 3 ||
      a.aim_at.some((x) => !Number.isFinite(x) || Math.abs(x) > 100000))
  )
    fail('aim_at 需要三个米制世界坐标')
  if (a.aim && a.aim_at) fail('aim 和 aim_at 二选一')
  if (
    a.aim &&
    !['head', 'chest', 'hips', 'leftHand', 'rightHand', 'prop_high', 'prop_low', 'center'].includes(a.aim)
  )
    fail('请指定有效瞄准点')
  if (a.fixture && !['soft', 'strip', 'box', 'point', 'spot', 'camera', 'lamp'].includes(a.fixture))
    fail('未知器材')
  if (a.fixture && a.object_id) fail('新增用 fixture，调整已有物件用 object_id')
  if (a.power !== undefined && a.change_ev !== undefined) fail('绝对功率与增减档二选一')
  if (a.scope && !['scene', 'frame'].includes(a.scope)) fail('请选择 frame 或 scene 范围')
  if (a.name && (!a.fixture || !a.name.trim() || Array.from(a.name).length > 80))
    fail('名称只用于新增的器材，限 80 字')
}
function cameraPose(context) {
  const at = v(context.eye),
    direction = v(context.direction).normalize()
  const rotation = new Quaternion().setFromRotationMatrix(
    new Matrix4().lookAt(at, at.clone().add(direction), v(context.up ?? [0, 1, 0])),
  )
  return {
    transform: { position: context.eye, rotation: rotation.toArray(), scale: [1, 1, 1] },
    camera: {
      ...cameraDefaults,
      ...(context.exposure_mode
        ? {
            exposure_mode: context.exposure_mode,
            iso: context.iso,
            f_stop: context.f_stop,
            shutter_s: context.shutter_s,
          }
        : {}),
      sensor_mm: context.sensor_mm ?? cameraDefaults.sensor_mm,
      aspect: context.aspect,
      focal_mm: context.focal_mm,
    },
  }
}

function targets(actor, state, world, frame, hand, headwear) {
  const result = {}
  if (!actor) return result
  const root = world(actor.id)
  const body = actor.model?.builtin
  if (body === female || body === male) {
    const rig = new BodyRig(body, skeleton(builtinModel(body)))
    rig.set(actor.pose ?? {})
    for (const k of ['head', 'chest', 'hips', 'leftHand', 'rightHand', 'leftFoot', 'rightFoot'])
      result[k] = rig.point(k).applyMatrix4(root)
    let n = 0
    const visible = shownIn(state.objects)
    for (const { child } of relationsAt(state.objects, frame).byActor.get(actor.id) ?? []) {
      const bounds = builtinModel(child.model?.builtin ?? '')?.manifest.bounds
      if (!bounds || !visible(child.id) || n >= 4) continue
      const suffix = ++n === 1 ? '' : n
      for (const [key, extreme] of [
        ['prop_low', 'min'],
        ['prop_high', 'max'],
      ]) {
        result[key + suffix] = new Vector3(0, bounds[extreme][1], 0).applyMatrix4(world(child.id))
      }
    }
    if (hand?.joints && actor.id === hand.actor_id && hand.draft) {
      for (const key of Object.keys(result)) if (key.startsWith('prop_')) delete result[key]
      for (const [key, point] of Object.entries(hand.joints)) result[key] = v(point)
    }
    result.crown = result.head.clone().addScaledVector(axis, 0.18 + headwear)
  }
  result.center = result.hips?.clone().lerp(result.head, 0.18) ?? position(root)
  return result
}

function framing(camera, points) {
  if (!camera) return
  const l = { ...cameraDefaults, ...camera.camera },
    ratio = aspectOf(l.aspect)
  const cam = new PerspectiveCamera(verticalFov(l.focal_mm, l.sensor_mm, ratio), ratio, l.near, l.far)
  cam.position.fromArray(camera.transform.position)
  cam.quaternion.fromArray(camera.transform.rotation)
  cam.updateMatrixWorld()
  const screen = {},
    outside = []
  for (const [key, p] of Object.entries(points)) {
    const { x, y, z } = p.clone().project(cam)
    if (!Number.isFinite(x + y + z) || z < -1 || z > 1) {
      screen[key] = 'behind'
      outside.push(key)
      continue
    }
    screen[key] = [round(50 + 50 * x), round(50 - 50 * y)]
    if (Math.abs(x) > 1 || Math.abs(y) > 1) outside.push(key)
  }
  return {
    aspect: l.aspect,
    focal_mm: l.focal_mm,
    eye_m: camera.transform.position.map(round),
    roll_deg: round(toAngle(new Euler().setFromQuaternion(cam.quaternion, 'YXZ').z)),
    screen_pct: screen,
    outside,
    edges: frameEdges(Object.values(screen)),
    estimate: '左上为 0,0。头顶与内置道具端点为估计，未检验遮挡。',
  }
}

function subjectView(source, a, context) {
  const frame = a.frame
  const markers = source.timeline?.markers ?? []
  const work = context?.frame === frame ? context : undefined
  // An empty or older scene can omit its environment. This fills in no
  // lighting and is used only for evaluating channels, never for writes.
  const saved = evaluateChannelsAt({ environment: { fog: null }, ...source }, frame)
  const linked = a.track || a.carry || saved.objects.some((o) => o.bone_links?.length || hasTracking(o))
  const solved = linked ? mapped({...saved,timeline:source.timeline},frame) : undefined
  const problem=solved && [...solved.stats.values()].find(s=>s.error)
  if(problem)fail(problem.error)
  const state = solved?.scene ?? saved
  const world = worldOf(state.objects),
    byID = new Map(state.objects.map((o) => [o.id, o])),
    visible = shownIn(state.objects)
  const main = a.subject_id || work?.actor_id
  const people = state.objects.filter((o) => [female, male].includes(o.model?.builtin) && visible(o.id))
  const actor = main ? byID.get(main) : people.length === 1 ? people[0] : undefined
  const needsActor = (!a.aim_at && (a.fixture || has(a, [...pointing, ...moving]))) || a.subject_id
  if (needsActor && (!actor || !visible(actor.id)))
    fail(people.length > 1 ? '多个人物，请明确 subject_id' : '请指定可见主体或给出 aim_at 世界坐标')
  const points = targets(actor, state, world, frame, work, a.headwear_m ?? 0)
  const marker =
    markers.find((m) => m.frame === frame && m.id === work?.marker_id) ??
    markers.find((m) => m.frame === frame)
  const cameraID = a.camera_id || marker?.camera_object_id || work?.camera_id
  const cameras = state.objects.filter((o) => o.camera)
  const stored = cameraID ? byID.get(cameraID) : cameras.length === 1 ? cameras[0] : undefined
  if (cameraID && !stored?.camera) fail('机位已变化，请重新读取')
  const fromHand =
    work && (!cameraID || cameraID === work.camera_id) && (!stored || work.pending_ids?.includes(cameraID))
  const view = fromHand
    ? cameraPose(work)
    : stored && { ...stored, transform: localUnder(new Matrix4(), world(stored.id)) }
  if (view && !view.transform) fail('当前机位的父级变换异常')
  const forward = view
    ? new Vector3(0, 0, 1).applyQuaternion(new Quaternion().fromArray(view.transform.rotation))
    : new Vector3(0, 0, 1)
  forward.y = 0
  if (forward.lengthSq() < 1e-7) forward.set(0, 0, 1)
  const origin = points.center ?? new Vector3()
  const report = {
    frame,
    marker_id: marker?.id,
    actor_id: actor?.id,
    camera_id: stored?.id,
    camera_tracking:trackingReport(stored),
    subject_m: numbers(origin),
    basis: view ? 'camera' : 'world +Z',
    manual: work?.pending_ids,
    view: framing(view, points),
  }
  return { byID, saved, state, points, world, report, view, forward: forward.normalize(), work, markers, origin }
}

function place(a, object, env) {
  const { points, world, forward } = env
  const head = object.camera ? 'center' : 'head'
  const aim = a.aim_at ? v(a.aim_at) : points[a.aim ?? (points[head] ? head : 'center')]
  if (!aim) fail('没有指定的瞄准点。可先检查持握或使用 aim_at')
  const at = object.id ? position(world(object.id)) : new Vector3()
  const delta = at.clone().sub(aim)
  const phi = rad(
    a.azimuth_deg ??
      (a.fixture ? 0 : toAngle(Math.atan2(delta.x, delta.z) - Math.atan2(forward.x, forward.z))),
  )
  const distance = a.distance_m ?? (a.fixture ? (object.camera ? 3 : 1.8) : Math.hypot(delta.x, delta.z))
  const loc = forward.clone().applyAxisAngle(axis, phi).multiplyScalar(distance).add(aim)
  loc.y = a.height_m ?? (a.fixture ? (object.camera ? 1.2 : 2.1) : at.y)
  if (a.azimuth_deg === undefined && a.distance_m === undefined && !a.fixture) {
    loc.x = at.x
    loc.z = at.z
  }
  if (loc.distanceTo(aim) < 0.02) fail('机位或灯位与瞄准点过近')
  return { loc, aim }
}

const defaultsForHead = {
  ad200: 'reflector',
  ad400pro: 'reflector',
  studio: 'octa',
  flash: 'octa',
  nova: 'nova_diffuser',
  storm80c: 'storm_bare',
}
function kitChange(a, light) {
  if (light.type !== 'area') fail('只有面光源和摄影灯可换装，请勿更改普通灯类型')
  const prev = fitted(light)
  if (a.modifier === 'none') {
    if (has(a, ['head', 'grid', 'cloth', 'gel'])) fail('卸下装配时不能同时设置附件')
    return plain
  }
  if (!prev && !a.modifier && !a.head) fail('此灯尚未装配，请指定 modifier')
  if (a.head && !Object.hasOwn(defaultsForHead, a.head)) fail('未知灯头')
  const head = a.head || prev?.head
  const keep = prev && optics[prev.modifier].heads.includes(head)
  const modifier = a.modifier || (keep ? prev.modifier : defaultsForHead[head])
  if (!modifiers.includes(modifier)) fail('未知附件')
  const spec = optics[modifier]
  if (head && !spec.heads.includes(head)) fail('灯头和附件不兼容。请先确认是否更换灯头')
  if (modifier === 'custom' && !prev?.profile) fail('自定义 IES 需要从场景中导入')
  const kit = prev?.modifier === modifier ? { ...prev } : kitFor(modifier, prev)
  if (a.head) kit.head = a.head
  if (a.grid !== undefined) {
    if (a.grid !== 0 && !spec.grids.includes(a.grid)) fail('栅格不适配，可用 ' + [0, ...spec.grids].join('/'))
    kit.grid = a.grid
  }
  if (a.cloth !== undefined) {
    if (!spec.cloth.includes(a.cloth)) fail('柔光布不适配，请查阅可选规格')
    kit.cloth = a.cloth
  }
  if (a.gel !== undefined) {
    if (!Object.hasOwn(gels, a.gel)) fail('未知色片')
    kit.gel = a.gel
  }
  return keepReading(kit)
}
// Imported file data and labels stay in the scene. Describe the evaluated
// fitting, including manual edits, without echoing thousands of samples.
function lampReport(l, world) {
  const { fixture, ...rest } = l
  if (!fixture || fixture.head === 'none') return rest
  const { head, modifier, grid, cloth, gel } = fixture
  const spec = opticOf(fixture)
  const { width, height } = aperture(l)
  const x = world.elements
  const measured = spec.profile && head !== 'custom'
  return {
    ...rest,
    ...ratedReport(fixture),
    fixture: { head, modifier, grid: grid ?? 0, cloth: cloth ?? spec.cloth[0], gel: gel ?? 'clear' },
    photometry: measured ? 'manufacturer_ies' : head === 'custom' ? 'imported_ies' : 'simulated',
    face_cm: [
      round(width * 100 * Math.hypot(x[0], x[1], x[2])),
      round(height * 100 * Math.hypot(x[4], x[5], x[6])),
    ],
    compatible: {
      modifiers: modifiers.filter((id) => optics[id].heads.includes(head)),
      grid: [0, ...spec.grids],
      cloth: spec.cloth,
    },
  }
}
function adjust(a, object, env, local, native, constraints) {
  const { world } = env
  const isCamera = !!object.camera
  const point = object.light?.type === 'point'
  const shift = has(a, moving) || has(a, pointing)
  if (point && a.aim && !has(a, moving) && !a.fixture) fail('裸灯没有方向')
  if (isCamera && has(a, photometry)) fail('功率与灯色只适用于灯具')
  const tracking = a.track || a.carry ||
    (object.tracking?.target && (shift || a.focal_mm != null || a.aspect || (object.tracking.mode && a.roll_deg != null)))
  if (!isCamera && has(a, tracking?lensFields.filter(k=>k!=='roll_deg'):lensFields)) fail('焦距、画幅与倾斜只适用于摄影机')
  if (!isCamera && object.light?.type === 'directional' && has(a, moving))
    fail('平行光不随距离变化，请使用局部灯具')
  const change = {}
  const subject = a.fixture || shift ? place(a, object, env) : undefined
  if (a.fixture) {
    if (a.fixture === 'camera') {
      const pose = env.view ?? { camera: { ...cameraDefaults } }
      object = {
        id: newObjectID(),
        kind: 'camera',
        name: '摄影机',
        parent_id: null,
        visible: true,
        locked: false,
        order: 0,
        camera: { ...cameraDefaults, ...pose.camera, focus_object_id: '' },
        transform: { position: subject.loc.toArray(), rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
      }
    } else {
      const kind = a.fixture === 'lamp' ? 'soft' : a.fixture
      object = fixtureAt(kind, subject.loc, subject.aim)
      if (native && object.light.type === 'area') {
        if (a.fixture === 'lamp') {
          object.name = '摄影灯'
          object.light = studioLamp()
          if (!a.modifier && !a.head) object.light.fixture = kitFor('octa')
        } else object.light.fixture = kitFor(kind === 'soft' ? 'octa' : kind)
      }
    }
    if (a.name) object.name = a.name.trim()
  }
  const prior = a.fixture ? new Matrix4().makeTranslation(...object.transform.position) : world(object.id)
  const turn = new Euler().setFromQuaternion(
    new Quaternion().setFromRotationMatrix(new Matrix4().extractRotation(prior)),
    'YXZ',
  )
  if (shift || a.fixture || a.roll_deg !== undefined) {
    const at = subject?.loc ?? position(prior)
    // V40 translates an existing fixed fixture without turning it unless
    // an explicit one-shot aim or persistent relation was requested.
    const direct = !constraints || a.fixture || has(a, pointing)
    if (subject && !point && direct) {
      const r = new Matrix4().lookAt(at, subject.aim, axis)
      const oldRoll = turn.z
      turn.setFromRotationMatrix(r, 'YXZ')
      turn.z = oldRoll
    }
    if (a.roll_deg !== undefined) turn.z = rad(a.roll_deg)
    const parent = world(object.parent_id)
    const scale = new Vector3().setFromMatrixScale(parent)
    if (Math.max(...scale.toArray()) - Math.min(...scale.toArray()) > 0.0001)
      fail('父级缩放不均匀，无法保证瞄准，请先整理层级')
    const conversion = localUnder(
      parent,
      new Matrix4().compose(at, new Quaternion().setFromEuler(turn), new Vector3(1, 1, 1)),
    )
    if (!conversion) fail('机位或灯位超出坐标范围')
    change.transform = {}
    if (subject) change.transform.position = conversion.position
    if (!point && (direct || a.roll_deg != null)) change.transform.rotation = conversion.rotation
  }
  if (isCamera) {
    const camera = {}
    if (has(a, cameraKeys)) {
      camera.exposure_mode = 'photo'
      for (const key of cameraKeys) if (a[key] != null) camera[key] = a[key]
    }
    if (a.focal_mm !== undefined) camera.focal_mm = a.focal_mm
    if (a.aspect) camera.aspect = a.aspect
    if (Object.keys(camera).length) change.camera = camera
  } else {
    const type = object.light.type
    const prior = object.light.intensity ?? lightDefaultsOf(type).intensity
    const light = {}
    if (a.color) light.color = a.color
    if (has(a, fitting)) light.fixture = kitChange(a, object.light)
    if (a.change_ev !== undefined && (!prior || a.change_ev === 0))
      fail('增减档需要非零原功率和非零档数，开关灯请指定 power')
    const measured = specifyPower(a, light, object.light)
    const power = measured ? undefined : a.change_ev !== undefined ? prior * 2 ** a.change_ev : a.power
    if (power !== undefined) {
      if (power > maxLightIntensity(type)) fail('超过灯具功率上限')
      light.intensity = power
    }
    if (Object.keys(light).length) change.light = light
  }
  const result = tracking ? applyStudioTracking(a,object,env,change) : {
    ...object,
    transform: { ...object.transform, ...change.transform },
    ...(isCamera
      ? { camera: { ...object.camera, ...change.camera } }
      : { light: { ...object.light, ...change.light } }),
  }
  if (a.match_exposure) fitMeter(env, a, change, result)
  if (!a.fixture && !Object.keys(change).length) fail('未提供调整参数')
  return { change, result: a.fixture && local ? lightForShot(result, env.markers, a.frame) : result, subject }
}

export function studioTool({
  args: a,
  source,
  studio,
  inspect = false,
  photometric = false,
  metering = false,
  constraints = false,
}) {
  validatePhoto(a, metering)
  if (!photometric && (a.fixture === 'lamp' || has(a, fitting))) fail('当前版本不支持装配')
  validate(a)
  const env = subjectView(source, a, studio)
  const { state, report, markers, work } = env
  if (inspect) {
    const shown = shownIn(state.objects)
    const lights = state.objects
      .filter((o) => o.light && shown(o.id))
      .sort((a, b) => Number(b.id === work?.selected_id) - Number(a.id === work?.selected_id))
      .slice(0, 10)
    report.lights = lights.map((o) => {
      const hand = work?.lights?.find((l) => o.id === l.id && work.pending_ids?.includes(o.id))
      return {
        id: o.id,
        name: o.name,
        tracking:trackingReport(o),
        at_m: hand?.position ?? numbers(position(env.world(o.id))),
        ...lampReport(hand?.fixture ? { ...o.light, fixture: hand.fixture } : o.light, env.world(o.id)),
        intensity: hand?.intensity ?? o.light.intensity,
      }
    })
    if (metering) report.meter = reportMeter(env, a)
    return { report }
  }
  if (metering && has(a, venueKeys))
    return adjustAmbient(env, a, source, a.scope === 'frame' || (!a.scope && !!markers.length))
  const id = a.fixture ? null : (a.object_id ?? work?.selected_id)
  const object = env.byID.get(id)
  if (!a.fixture && !object?.light && !object?.camera)
    fail('请指定已有灯具或摄影机 object_id，或用 fixture 新增')
  if (object && (lockedIn(state.objects)(id) || atFrame(object.bone_links, a.frame)?.actor_id))
    fail('器材被锁定或正在跟随骨骼，请先处理约束')
  if (object && work?.pending_ids?.includes(id))
    fail('此器材有未拍下的手动修改，请先拍下、还原或选择其他器材')
  const local = a.scope === 'frame' || (!a.scope && !!markers.length)
  if (local && !markers.some((m) => m.frame === a.frame))
    fail('frame 不是已有分镜。无分镜时请使用 scene 范围')
  if (local && a.fixture === 'camera')
    fail('保留分镜原机位，调整请用 object_id。新增机位用 scene 范围并单独绑定')
  const { change, result, subject } = adjust(
    a,
    object ?? { camera: a.fixture === 'camera' ? {} : undefined },
    env,
    local,
    photometric,
    constraints,
  )
  const before = source.objects.find((o) => o.id === id)
  const paths = Object.entries(change).flatMap(([root, fields]) =>
    root==='tracking' ? ['tracking'] : Object.keys(fields).map((k) => root + '.' + k),
  )
  if (!local && paths.some((k) => before?.animation?.[k]))
    fail('该参数已有动画，请指定 frame 范围，避免覆盖其他镜头')
  const actual = worldOf([...state.objects.filter((o) => o.id !== id), result])(result.id)
  report.scope = local ? 'frame' : 'scene'
  report.object_id = result.id
  report.paths = paths
  report.tracking = trackingReport(result)
  report.position_m = numbers(position(actual))
  if (subject) report.aim_at_m = numbers(subject.aim)
  if (result.light) report.light = lampReport(result.light, actual)
  if (result.camera) {
    report.camera_id = result.id
    report.view = framing({ ...result, transform: localUnder(new Matrix4(), actual) }, env.points)
  }
  if (metering) {
    const evaluated = a.fixture && local ? { ...result, visible: true } : result
    if (before?.light?.fixture?.calibration && !result.light?.fixture?.calibration)
      report.calibration_removed = true
    report.meter = reportMeter(env, a, evaluated)
  }
  if (local) report.shared_markers = markers.filter((m) => m.frame === a.frame).map((m) => m.id)
  const op = a.fixture
    ? {
        op: 'add_objects',
        objects: [
          {
            ...result,
            order: Math.max(-1, ...source.objects.filter((o) => !o.parent_id).map((o) => o.order)) + 1,
          },
        ],
      }
    : { op: 'update_objects', updates: [{ object_id: id, ...change }] }
  return { report, operations: [op] }
}
if (import.meta.main) {
  try {
    process.stdout.write(JSON.stringify(studioTool(JSON.parse(readFileSync(0, 'utf8')))))
  } catch (e) {
    process.stdout.write(JSON.stringify({ error: e.message }))
  }
}
