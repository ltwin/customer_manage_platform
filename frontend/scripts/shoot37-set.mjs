// The example in the editor and the render trials share these scene objects.
// Only built-in models and sets. No project or photo is read by this module.
import { cameraDefaults } from '../src/creative-scene/state/cameraDefaults.ts'
import { female, loadBody, v, angles } from '../src/shootpose/body.ts'
import { tryPose, blankTake, whole, fit } from '../src/shootpose/frame.ts'
import { readBuiltin, poseCard } from '../src/shootpose/builtin.ts'
import { syncGrip } from '../src/shootbinding/grip.ts'
import { sequence } from '../src/shootbinding/sequence.ts'
import { lightingTest, matte } from '../src/shootphoto/lightingTest.ts'
import { studioFloor, temporary } from '../src/shootphoto/grounds.ts'
import { groupedSite } from '../src/shootphoto/sites.ts'
import { aimed } from '../src/shootphoto/spatial.ts'
import { sensorPosition } from '../src/shootphoto/sensorPosition.ts'
import { incident, solvePower } from '../src/creative-scene/fixtures/incident.ts'
import { powerLabel, setupKey } from '../src/creative-scene/fixtures/flash.ts'
import { studioLamp } from '../src/creative-scene/fixtures/catalog.ts'
import { worldOf } from '../src/creative-scene/state/world.ts'
import { evaluateAt } from '../src/creative-scene/timeline/evaluate.ts'
import { loadModels } from '../src/creative-scene/host/loadModels.ts'

const kit = (head, modifier, flash_thirds, changes) => ({ head, modifier, flash_thirds, ...changes })
const small = (modifier, step, overrides) => kit('ad200', modifier, step, overrides)
const big = (modifier, step, overrides) => kit('ad400pro', modifier, step, overrides)
const raw = () => temporary().scene
const level = (fill = 0) => ({
  sky: { kind: 'color', color: fill ? '#98b1d0' : '#000000' },
  ambient: { color: fill ? '#cfdeff' : '#ffffff', intensity: fill },
  fog: null,
})
const photo = (f_stop, iso = 100, den = 160) => ({ exposure_mode: 'photo', shutter_s: 1 / den, f_stop, iso })
const track = (values) => ({ keys: values.map((value, i) => ({ frame: i * 24, value, interp: 'constant' })) })

function meter(scene, cam, rig) {
  const actor = scene.objects.find((o) => o.model?.builtin === female)
  rig.set(actor.pose ?? {})
  const point = sensorPosition(rig, 'head').applyMatrix4(worldOf(scene.objects)(actor.id))
  return incident(scene, cam.id, point)
}
function series(lamp, rows) {
  const first = rows[0]
  return {
    ...lamp,
    transform: first.transform,
    light: first.light,
    animation: {
      'light.fixture': track(rows.map((l) => l.light.fixture)),
      'transform.position': track(rows.map((l) => l.transform.position)),
      'transform.rotation': track(rows.map((l) => l.transform.rotation)),
    },
  }
}
function hall() {
  const objects = groupedSite('hall', v([0, 0, 0]), 1, angles([-11, 0, 0]).toArray())
  for (const o of objects) {
    if (o.primitive)
      o.material_slots = {
        main: o.name === '承重柱' ? matte('#b4c5d8', 0.55, 0.12) : matte('#627893', 0.66, 0.1),
      }
  }
  const box = (name, position, width, height, depth, finish) => {
    objects.push({
      ...studioFloor(),
      name,
      parent_id: objects[0].id,
      primitive: { builtin: 'box@1', params: { width, height, depth } },
      transform: { position, rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
      material_slots: { main: finish },
    })
  }
  for (const z of [-1, -5, -9, -13]) {
    for (const x of [-1, 1]) {
      box('导视立牌', [3.75 * x, 0, z - 0.9], 1.1, 3.4, 0.08, matte('#214b78', 0.4))
      box('导视带', [3.75 * x, 2.9, z - 0.85], 1.1, 0.22, 0.03, matte('#ff9546'))
      box('通道标线', [2.03 * x, -0.006, z], 0.048, 0.01, 3.6, matte('#f5cb83'))
    }
  }
  const floor = { ...studioFloor(), material_slots: { main: matte('#838fa0', 0.55, 0.06) } }
  return [floor, ...objects]
}

const originalSetups = [
  {
    id: 'night',
    title: '暗调 · 截击',
    pose: 'breakthrough',
    aspect: '2:3',
    mm: 38,
    roll: -14,
    lux: 490,
    exp: photo(5.6),
    key: big('octa', -9, { grid: 40 }),
    edge: small('strip', -8, { gel: 'amber', grid: 40 }),
  },
  {
    id: 'day',
    title: '亮调 · 横扫',
    pose: 'wake',
    aspect: '16:9',
    mm: 32,
    roll: 6,
    lux: 490,
    exp: photo(4, 400, 160),
    key: big('deep120', -18),
    edge: small('octa60', -19),
  },
  {
    id: 'duo',
    title: '双色 · 蓄势',
    pose: 'anchor',
    aspect: '4:5',
    mm: 64,
    roll: -4,
    lux: 490,
    exp: photo(5.6, 160),
    key: big('dish', -11, { gel: 'amber', grid: 40 }),
    edge: small('strip', -11, { grid: 40, gel: 'cyan' }),
  },
]
export async function convention(overrides = [], fixtureRig) {
  const setups = originalSetups.map((setup,i)=>({...setup,...overrides[i]}))
  const rig = fixtureRig ?? await loadBody(female)
  const shots = setups.map(({ id, pose, title, aspect, mm, roll, lux }, i) => {
    const card = readBuiltin(poseCard('pose_cosplay_' + pose + '@1').builtin)
    const take = syncGrip(rig, tryPose(rig, blankTake(), card, whole))
    take.light.fill = lux / 1000
    if (i === 0) take.lens.yaw += 13
    if (i === 1) take.lens.yaw += 11
    take.lens = fit(rig, { ...take, lens: { ...take.lens, aspect, mm, roll } }, overrides[i]?.margin ?? 1.11)
    if (i === 2) {
      rig.set(take.pose)
      const head = rig.point('head')
      take.lens = {
        ...take.lens,
        target: [head.x, head.y - 0.101, head.z],
        distance: overrides[i]?.distance ?? 1.38,
        elevation: -5,
        roll: -7,
      }
    }
    return { id, take, name: title }
  })
  const layout = sequence(shots, { [female]: rig })
  layout.render = raw().render
  layout.environment = level(setups[0].lux / 1000)
  const existing = layout.objects.filter((o) => !o.light)
  const actor = existing.find((o) => o.model?.builtin === female)
  actor.name = '持剑试光 · 白模'
  actor.material_slots = {
    body: matte('#bec7d2', 0.53),
    eyes: matte('#383941', 0.21),
    brows: matte('#6a6664', 0.65),
  }
  const lights = layout.objects.filter((o) => o.light)
  const keys = [],
    edges = []
  for (const [i, shot] of setups.entries()) {
    const cam = existing.find((o) => o.id === layout.markers[i].camera_object_id)
    cam.camera = { ...cameraDefaults, ...cam.camera, ...shot.exp }
    rig.set(shots[i].take.pose)
    const face = sensorPosition(rig, 'head')
    const base = v(cam.transform.position).sub(face).setY(0).normalize()
    function at(lamp, kit, name, yaw, distance, rise) {
      const pos = base
        .clone()
        .applyQuaternion(angles([yaw, 0, 0]))
        .multiplyScalar(distance)
        .add(face)
      pos.y += rise
      return aimed(
        { ...lamp, name, light: studioLamp(kit), transform: { ...lamp.transform, position: pos.toArray() } },
        face,
      )
    }
    const key = at(
      lights[0],
      shot.key,
      '主灯',
      [-41, -49, -52][i],
      [1.85, 1.8, 1.48][i],
      [0.75, 0.56, 0.61][i],
    )
    const edge = at(
      lights[1],
      shot.edge,
      '轮廓光',
      [131, 136, 121][i],
      [1.55, 1.5, 1.22][i],
      [0.38, 0.52, 0.26][i],
    )
    const m = incident({ objects: [key, edge, cam], environment: level(shot.lux / 1000) }, cam.id, face)
    const fit = solvePower(m, key.id, shot.key)
    if (fit.error) throw Error(shot.id + ' ' + fit.error)
    key.light.fixture = { ...shot.key, flash_thirds: fit.step }
    keys.push(key)
    edges.push(edge)
  }
  layout.objects = [...existing, series(keys[0], keys), series(edges[0], edges), ...hall()].map((o, i) => ({
    ...o,
    order: i + 1,
  }))
  return layout
}

export function plate(scene, cam, rig, id, name) {
  const reading = meter(scene, cam, rig)
  if (reading.reason) throw Error(id + ' ' + reading.reason)
  const item = (o) => [o.name, ...o.transform.position.map((x) => +x.toFixed(3))]
  const info = {
    id,
    name,
    aperture: reading.aperture,
    offset: reading.offset,
    share: reading.share,
    point: reading.point.map((x) => +x.toFixed(3)),
    fill: reading.fill,
    camera: { ...cam.camera, at: item(cam).slice(1) },
    lamps: reading.rows
      .filter((r) => r.on)
      .map((r) => {
        const o = scene.objects.find((o) => o.id === r.id)
        return {
          name: r.name,
          model: r.model,
          modifier: r.modifier,
          power: powerLabel(r.step),
          distance: r.distance,
          source: r.source,
          at: item(o).slice(1),
          aperture: r.aperture,
          fixture: o.light.fixture,
        }
      }),
  }
  return [id, scene, info, cam.id]
}

export async function onLocation(engine) {
  const rig = await loadBody(female)
  const layout = await convention()
  const stage = {
    ...raw(),
    objects: layout.objects,
    environment: layout.environment,
    render: { ...layout.render, engine },
  }
  await loadModels(stage, {})
  return layout.markers.map((marker, i) => {
    const scene = evaluateAt(stage, marker.frame)
    return plate(
      scene,
      scene.objects.find((o) => o.id === marker.camera_object_id),
      rig,
      originalSetups[i].id,
      originalSetups[i].title,
    )
  })
}

const tiers = {
  // The face of the incident meter and the strobe share an axis. The
  // portrait is a visual aid; no data is extracted from its pixels.
  axis: [
    ['ax52', 'AD200 直管', small('h200', -15)],
    ['ax60', 'AD200 标准罩', small('reflector', -15)],
    ['ax72', 'AD400Pro 高效罩', big('reflector', -15)],
    ['proFar', '高效罩 · 4 m', big('reflector', -15), 4],
    ['proFarUp', '高效罩 · 4 m 补两档', big('reflector', -9), 4],
    ['proLess', '高效罩 · 降一档', big('reflector', -18)],
    ['proMore', '高效罩 · 升一档', big('reflector', -12)],
    ['far', '灯距加倍', small('reflector', -15), 4],
    ['farUp', '远灯补两档', small('reflector', -9), 4],
    ['less', '主灯降一档', small('reflector', -18)],
    ['more', '主灯升一档', small('reflector', -12)],
  ],
  shape: [
    ['hard', '高效标准罩', big('reflector', -15)],
    ['dish', '雷达罩 55 cm', big('dish', -15)],
    ['cloth', '八角箱 90 cm', big('octa', -15)],
    ['deep', '深抛 120 cm', big('deep120', -15)],
    ['mid', '八角箱 90 cm', big('octa', -9)],
    ['gate', '八角箱加 40° 栅格', big('octa', -9, { grid: 40 })],
    ['honey', '雷达罩加 25° 蜂巢', big('dish', -15, { grid: 25 })],
    ['short', 'AD200 八角箱 60 cm', small('octa60', -12)],
    ['large', 'AD200 八角箱 90 cm', small('octa', -12)],
  ],
  mix: [
    ['room200', '环境 · 1/200', null, 2, 490, 200],
    ['room50', '环境 · 1/50', null, 2, 490, 50],
    ['pulse200', '纯闪 · 1/200', big('octa', -14), 2, 0, 200],
    ['pulse50', '纯闪 · 1/50', big('octa', -14), 2, 0, 50],
    ['mix200', '混光 · 1/200', big('octa', -14), 2, 490, 200],
    ['mix50', '混光 · 1/50', big('octa', -14), 2, 490, 50],
    ['mix50Down', '混光 · 主灯减一档', big('octa', -17), 2, 490, 50],
  ],
}
const anchor = small('octa', -12)
const recorded = {
  ...anchor,
  calibration: { setup: setupKey(anchor), iso: 100, f_stop: 4, distance_m: 2, flash_thirds: -12 },
}
tiers.record = [
  ['before', '原始估算', anchor],
  ['recorded', '录入模拟 f/4', recorded],
  ['estimated3', '换到 3 m', anchor, 3],
  ['adjusted3', '换到 3 m · 已校正', recorded, 3],
  ['recordedUp', '增加一档', { ...recorded, flash_thirds: -9 }],
  ['recordedDown', '降低一档', { ...recorded, flash_thirds: -15 }],
]
export async function lampBench(mode, engine) {
  const { actor, camera, lamp, background } = await lightingTest()
  const rig = await loadBody(female)
  rig.set(actor.pose)
  const point = sensorPosition(rig, 'head').applyMatrix4(worldOf([actor])(actor.id))
  // A tighter frame and one diffuse wall make spill and shadow falloff visible.
  const cam = aimed(
    { ...camera, transform: { ...camera.transform, position: [0, 1.65, 1.38] } },
    point.clone().add(v([0, -0.025, 0])),
  )
  const direct = mode === 'axis' || mode === 'record'
  const axis = direct ? v(cam.transform.position).sub(point).normalize() : v([-0.83, 0.48, 0.7]).normalize()
  background.transform.position = [0, 0, -0.78]
  background.material_slots.main = matte('#bfc8d9', 0.86)
  actor.material_slots.body = matte('#c3c5cc', 0.48)
  const stage = { ...raw(), objects: [actor, background] }
  stage.render = { ...stage.render, engine }
  await loadModels(stage, {})
  return tiers[mode].map(([id, name, setup, d = 2, lux = 0, den = 160]) => {
    const camAt = {
      ...cam,
      camera: { ...cam.camera, ...photo(mode === 'mix' ? 4 : 5.6, 100, den), focal_mm: 100 },
    }
    const light = aimed(
      {
        ...lamp,
        transform: { ...lamp.transform, position: point.clone().addScaledVector(axis, d).toArray() },
        light: { ...studioLamp(setup ?? big('octa', -14)), intensity: setup ? 18 : 0 },
      },
      point,
    )
    const scene = { ...stage, environment: level(lux / 1000), objects: [...stage.objects, camAt, light] }
    const out = plate(scene, camAt, rig, id, name)
    if (setup?.calibration) {
      // Never claim the synthetic exercise is a personal measurement.
      out[2].simulated = true
      out[2].lamps[0].source = '模拟录入演练'
    }
    return out
  })
}
