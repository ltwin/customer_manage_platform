// CPU only. A design comes from one tool call. No database, API credentials or agent code here.
import { readFileSync } from 'node:fs'
import { Matrix4, Object3D, PerspectiveCamera, Quaternion, Vector3 } from 'three'
import { builtinModel } from '../src/creative-scene/models/catalog.ts'
import { pose, posableOf, poseFromScene } from '../src/creative-scene/rig/pose.ts'
import { editStart, storedRotations } from '../src/creative-scene/rig/poseEdit.ts'
import { solvePoseOnScene } from '../src/creative-scene/pose/solvePose.ts'
import { ratios } from '../src/shootset/optics.ts'
import { aspectOf, verticalFov, fullFrame } from '../src/creative-scene/cameraOptics.ts'
import { localMatrix, localUnder, worldOf } from '../src/creative-scene/state/world.ts'
import { newObjectID, newMarkerID } from '../src/creative-scene/ids.ts'
import { buildStage, stagePeople } from './shoot-stage.mjs'
import { venueGeometry } from './expo-geometry.mjs'

function check(ok, why) {
  if (!ok) throw Error(why)
}
function number(n, lo, hi) {
  check(Number.isFinite(n) && n >= lo && n <= hi, '数值需在 ' + lo + ' 至 ' + hi + ' 之间，收到 ' + n)
  return n
}
function vec(a) {
  check(Array.isArray(a) && a.length === 3, '请给三维坐标 [x,y,z]')
  return new Vector3(...a.map((x) => number(x, -100, 100)))
}
function unit(v) {
  check(v.length() > 1e-4, '方向不能为零')
  return v.normalize()
}
function label(name) {
  check(typeof name === 'string' && name.trim() && name.length <= 48, '名称需为 1–48 字')
  return name
}
function color(s) {
  check(/^#[a-f0-9]{6}$/i.test(s), '颜色用 #rrggbb')
  return s
}
const round = (n) => Math.round(n * 1000) / 1000
const xyz = (p) => p.toArray().map(round)

// Load just the joint hierarchy from the same local GLB used by the editor.
// Skip mesh decoding and all texture IO, never open a path from the prompt.
export function skeleton(model) {
  const file = readFileSync(new URL('../../var/v9/builtin/models/' + model.glb.name, import.meta.url))
  const gltf = JSON.parse(file.toString('utf8', 20, 20 + file.readUInt32LE(12)))
  const root = new Object3D()
  const nodes = new Map(
    gltf.nodes.map((n, i) => {
      const o = new Object3D()
      if (n.matrix) new Matrix4().fromArray(n.matrix).decompose(o.position, o.quaternion, o.scale)
      else {
        if (n.translation) o.position.fromArray(n.translation)
        if (n.rotation) o.quaternion.fromArray(n.rotation)
        if (n.scale) o.scale.fromArray(n.scale)
      }
      return [i, o]
    }),
  )
  gltf.nodes.forEach((n, i) => n.children?.forEach((c) => nodes.get(i).add(nodes.get(c))))
  for (const i of gltf.scenes[gltf.scene ?? 0].nodes) root.add(nodes.get(i))
  root.updateMatrixWorld(true)
  return { root, nodes, skinned: [], taken: new Set() }
}

function aim(at, to, roll = 0) {
  const c = new PerspectiveCamera()
  c.position.copy(vec(at))
  check(c.position.distanceTo(vec(to)) > 0.001, '位置和目标点重合')
  c.lookAt(vec(to))
  c.rotateZ((number(roll, -180, 180) * Math.PI) / 180)
  return c
}

function figure(actor, body, sword, report) {
  const model = builtinModel(actor.model.builtin)
  const template = skeleton(model)
  const rig = posableOf(template, model.rig, model.manifest.skeleton)
  const point = (k) => rig.mapping[k].getWorldPosition(new Vector3())
  const feet = ['leftFoot', 'rightFoot']
  const hands = ['leftHand', 'rightHand']
  const footRest = feet.map((k) => rig.mapping[k].getWorldQuaternion(new Quaternion()))
  const ankles = feet.map((k) => point(k).y)
  const axis = unit(vec(sword.direction))
  check(['left', 'right'].includes(sword.hand), 'hand 是 left 或 right')
  const main = sword.hand + 'Hand',
    support = main === hands[0] ? hands[1] : hands[0]
  const gap = number(sword.gap, 0, 0.26)
  check(!gap || gap >= 0.085, '双手需要至少 8.5 cm 间距')
  const targets = {
    [main]: vec(sword.grip),
    [support]: gap ? vec(sword.grip).addScaledVector(axis, -gap) : vec(body.free),
  }
  const posing = () => poseFromScene(actor.pose, rig.prepared)
  function align(key, rotation) {
    const start = editStart(rig, posing(), [key])
    actor.pose[key] = { rotation: storedRotations(rig, start, [key], new Map([[key, rotation]]))[key] }
    pose(rig, posing())
  }
  function center(k) {
    const s = k.startsWith('left') ? 'left' : 'right'
    const pts = ['IndexProximal', 'LittleProximal', 'MiddleDistal', 'RingDistal'].map((t) => point(s + t))
    return pts.reduce((v, x) => v.add(x), new Vector3()).multiplyScalar(0.25)
  }
  const wrists = Object.fromEntries(hands.map((k) => [k, targets[k].clone()]))
  let result
  for (let iter = 0; iter < 4; iter++) {
    delete actor.pose
    const joints = {}
    for (const k of ['hips', 'spine', 'chest']) {
      const [yaw, pitch, roll] = vec(body[k]).toArray()
      joints[k] = { yaw, pitch, roll }
    }
    const request = {
      object_id: actor.id,
      frozen_scene_revision: 1,
      base_pose: { mode: 'reset' },
      joints,
      hips_position: vec(body.offset).toArray(),
      head_look_at: { position: vec(body.gaze).toArray() },
      left_hand_pose: { preset: main === 'leftHand' || gap ? 'grip' : body.fingers },
      right_hand_pose: { preset: main === 'rightHand' || gap ? 'grip' : body.fingers },
      ik: [
        ...hands.map((end, i) => ({
          end,
          position: wrists[end].toArray(),
          pole_hint: vec(body.elbows[i]).toArray(),
        })),
        ...feet.map((end, i) => {
          const [x, z] = body.feet[i]
          return { end, position: vec([x, ankles[i], z]).toArray(), pole_hint: 'forward' }
        }),
      ],
    }
    check(gap || ['relax', 'open', 'fist', 'point', 'pinch'].includes(body.fingers), '给出空手手势 fingers')
    result = solvePoseOnScene({
      template,
      scene: { objects: [actor] },
      models: {},
      sceneRevision: '1',
      request,
    })
    actor.pose = Object.fromEntries(Object.entries(result.pose).filter(([, v]) => v))
    pose(rig, posing())
    feet.forEach((k, i) => align(k, footRest[i]))
    for (const k of hands) {
      if (k === support && !gap) continue
      const side = k.slice(0, -4)
      // Orient the curled fist along the shaft, then iterate from palm centre to wrist IK.
      const line = unit(point(side + 'IndexProximal').sub(point(side + 'LittleProximal')))
      const q = new Quaternion().setFromUnitVectors(line, axis)
      align(k, q.multiply(rig.mapping[k].getWorldQuaternion(new Quaternion())))
      wrists[k] = targets[k].clone().sub(center(k).sub(point(k)))
    }
  }
  const grip = center(main)
  const tip = grip.clone().addScaledVector(axis, sword.length)
  const supportError = gap ? center(support).distanceTo(grip.clone().addScaledVector(axis, -gap)) : 0
  report.grip_error_cm = round(supportError * 100)
  report.ik = result.ik_results?.map((r) => [r.end, r.reached])
  report.clamps = result.clamped.map((r) => r.bone + '.' + r.axis)
  report.feet_above_floor_cm = feet.map((k, i) => round((point(k).y - ankles[i]) * 100))
  const points = {
    head: point('head'),
    crown: point('head').add(new Vector3(0, 0.18, 0)),
    hips: point('hips'),
    leftFoot: point('leftFoot'),
    rightFoot: point('rightFoot'),
    grip,
    tip,
    other: gap ? center(support) : point(support),
  }
  report.metres = Object.fromEntries(Object.entries(points).map(([k, p]) => [k, xyz(p)]))
  return { points, grip, axis, rig }
}

// Each part remains individually editable under a single grip pivot.
function blade(add, sword, grip, axis) {
  const q = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), axis)
  q.multiply(
    new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), (number(sword.roll, -180, 180) * Math.PI) / 180),
  )
  const pivot = add('group', label(sword.name), grip.toArray(), {}, q.toArray())
  const length = number(sword.length, 0.4, 2.4),
    w = number(sword.width, 0.018, 0.25),
    guard = number(sword.guard, 0.05, 0.65)
  function part(name, y, width, height, depth, x = 0, rot = 0) {
    add(
      'primitive',
      name,
      [x, y, 0],
      { parent_id: pivot.id, primitive: { builtin: 'box@1', params: { width, height, depth } } },
      new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), rot).toArray(),
    )
  }
  const hilt = sword.gap + 0.105
  part('握柄', -hilt, 0.033, hilt + 0.11, 0.034)
  part('柄首', -hilt - 0.02, 0.055, 0.045, 0.048)
  part('护手', 0.087, guard, 0.03, 0.05)
  const point = Math.min(length * 0.17, w * 2)
  const depth = Math.max(0.012, w * 0.24)
  part('刃身', 0.11, w, length - 0.11 - point, depth)
  part('剑脊', 0.11, w * 0.28, length - 0.11 - point, depth * 1.4)
  for (let i = 0; i < 6; i++)
    part(
      '剑锋 ' + (i + 1),
      length - point + (i * point) / 6,
      Math.max(0.01, (w * (6 - i)) / 7),
      point / 6,
      depth,
    )
  return pivot
}

export function direct({ design: d, source, target, performance }, bind) {
  const name = label(d.name)
  const report = { warnings: [] }
  let objects = [],
    camera,
    operations = []
  function add(kind, name, position, properties = {}, rotation = [0, 0, 0, 1]) {
    const o = {
      id: newObjectID(),
      kind,
      name,
      order: objects.length + 1,
      locked: false,
      visible: true,
      parent_id: null,
      transform: { position, rotation, scale: [1, 1, 1] },
      ...properties,
    }
    objects.push(o)
    return o
  }
  let points
  if (!source) {
    if (['hall', 'glass', 'booth'].includes(d.place))
      objects = venueGeometry(d.place).objects.map((o) => ({ ...o, id: newObjectID() }))
    buildStage(add, d, report)
    if (d.actors !== undefined) {
      points = stagePeople(add, d, skeleton, report, performance)
    } else {
      check(
        !['none', 'grip'].includes(d.limits?.props),
        '本次实物条件不允许完整武器，请使用 actors 的空手或握柄方案',
      )
      check(['female', 'male'].includes(d.body?.model) && d.sword, '需要 body.model 和 sword')
      const actor = add('model_instance', label(d.body.name), [0, 0, 0], {
        model: { builtin: 'body_' + d.body.model + '@1' },
      })
      const f = figure(actor, d.body, d.sword, report)
      points = f.points
      const pivot = blade(add, d.sword, f.grip, f.axis)
      if (bind) bind(actor, pivot, f.rig, d.sword, report)
    }
    check(d.camera, '缺 camera')
  } else {
    check(!d.body && !d.sword && !d.place && !d.actors && !d.blocks, '派生只传新相机或灯光，保留原结构')
    const marker =
      source.timeline.markers.find((m) => m.id === d.marker) ??
      (!d.marker && source.timeline.markers.length === 1 ? source.timeline.markers[0] : null)
    check(marker, '请用 marker 指定来源机位')
    check(!source.objects.some((o) => o.animation), '请先求值取景帧，再从该快照派生')
    // New scene documents already contain a floor at order zero. Copying
    // that object twice would collide and also cause coplanar surfaces.
    const floor = target?.objects.find((o) => o.primitive?.builtin === 'ground@1')
    const original = source.objects.find((o) => o.primitive?.builtin === 'ground@1')
    if (floor && original) {
      const state = ({ id: _id, order: _order, ...rest }) => JSON.stringify(rest)
      check(state(floor) === state(original), '手改地面请保留原场景，直接试灯')
    }
    objects = source.objects
      .filter(
        (o) =>
          !(floor && o === original) &&
          !o.light &&
          (!o.camera || (!d.camera && o.id === marker.camera_object_id)),
      )
      .map((o, i) => ({
        ...o,
        order: i + 1,
        parent_id: original && floor && o.parent_id === original.id ? floor.id : o.parent_id,
      }))
    // Preserve the world projection when removing a light/camera that
    // parented a kept object. A sheared transform cannot be safely baked.
    const retained = new Set(objects.map((o) => o.id))
    const world = worldOf(source.objects)
    for (const o of objects) {
      if (!o.parent_id || retained.has(o.parent_id) || o.parent_id === floor?.id) continue
      const m = world(o.id)
      const transform = localUnder(new Matrix4(), m)
      check(
        transform && localMatrix(transform).elements.every((v, i) => Math.abs(v - m.elements[i]) < 1e-5),
        '父级导致剪切，保留原场景并手动试灯',
      )
      o.parent_id = null
      o.transform = transform
      if (o.bone_links)
        o.bone_links = o.bone_links.map((k) => (k.placement ? { ...k, placement: transform } : k))
    }
    camera = objects.find((o) => o.id === marker.camera_object_id)
    check(d.light || d.camera, '请提供 light 或 camera')
  }
  if (d.camera) {
    const { at, to, mm, aspect, roll } = d.camera
    check(ratios.includes(aspect), '画幅暂不支持')
    const c = aim(at, to, roll)
    camera = add(
      'camera',
      name,
      at,
      { camera: { focal_mm: number(mm, 8, 800), aspect } },
      c.quaternion.toArray(),
    )
    c.aspect = aspectOf(aspect)
    c.fov = verticalFov(mm, fullFrame, c.aspect)
    c.updateProjectionMatrix()
    c.updateMatrixWorld()
    if (points)
      report.screen_percent = Object.fromEntries(
        Object.entries(points).map(([k, p]) => {
          const { x, y, z } = p.clone().project(c)
          return [k, z > 1 || z < -1 ? 'behind' : [Math.round((1 + x) * 50), Math.round((1 - y) * 50)]]
        }),
      )
  }
  check(camera, '来源镜头缺少相机')
  if (d.light) {
    const { sky, ambient, ev, lamps } = d.light
    check(Array.isArray(lamps) && lamps.length <= 8, 'light.lamps 须为面光数组，每项用 name、at、to、width、height、tint (#RRGGBB)、power (cd/m²)')
    if (d.limits?.lights !== undefined)
      check(lamps.length <= number(d.limits.lights, 0, 8), '灯数超出可用设备，请精简布光')
    for (const { name, at, to, width, height, power, tint, roll } of lamps) {
      add(
        'light',
        label(name),
        at,
        {
          light: {
            type: 'area',
            color: color(tint),
            width: number(width, 0.01, 20),
            height: number(height, 0.01, 20),
            intensity: number(power, 0, 100000),
            cast_shadow: true,
          },
        },
        aim(at, to, roll).quaternion.toArray(),
      )
    }
    // A rough, per-aim-point guide for an agent that has not seen the
    // pixels. Never clamp an artist's choice or present this as metering.
    report.area_guide = lamps.map(({ name, at, to, power, width, height }) => {
      const d2 = new Vector3().fromArray(at).distanceToSquared(new Vector3().fromArray(to))
      const relative = (power * width * height * 2 ** number(ev, -10, 10)) / Math.max(0.0001, d2)
      if (relative > 35)
        report.warnings.push(
          name + ' 瞄准点亮度估算偏高，请核对试灯图的高光与面部层次。可降低面光亮度或曝光。',
        )
      return { name, relative: Math.round(relative * 100) / 100 }
    })
    operations.push(
      {
        op: 'set_environment',
        environment: {
          // Explicitly unlit sky. Ambient fill remains a separate authoring control.
          sky: { kind: 'color', color: sky===false?'#000000':color(sky) },
          ambient: { color: '#ffffff', intensity: number(ambient, 0, 10) },
          fog: null,
        },
      },
      { op: 'set_render', render: { mode: 'lit', exposure_ev: number(ev, -10, 10) } },
    )
  }
  if (source && target?.objects.length === 0 && objects.some((o) => o.primitive?.builtin === 'ground@1')) {
    // Restore the cloned floor's original order in a truly empty destination.
    objects.forEach((o, i) => {
      o.order = i
    })
  }
  const marker = { id: newMarkerID(), name, frame: 0, camera_object_id: camera.id }
  operations.unshift(
    { op: 'add_objects', objects },
    { op: 'set_timeline', timeline: { fps: 24, markers: [marker] } },
  )
  return { operations, report: { ...report, marker, lights: d.light?.lamps.length ?? 0 } }
}
if (import.meta.main) {
  try {
    process.stdout.write(JSON.stringify(direct(JSON.parse(readFileSync(0, 'utf8')))))
  } catch (e) {
    process.stdout.write(JSON.stringify({ error: e.message }))
  }
}
