// V12's offline tool host uses the same solver and commands as the editor.
// Nothing supplied by the model is a file name, executable or URL.
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { direct, skeleton } from './direct-frame.mjs'
import { builtinModel, builtinBodies } from '../src/creative-scene/models/catalog.ts'
import { posableOf } from '../src/creative-scene/rig/pose.ts'
import { evaluateChannelsAt } from '../src/creative-scene/timeline/evaluate.ts'
import { atFrame, measure, space, setRig } from '../src/creative-scene/rig/attachments.ts'
import { applyOp } from '../src/creative-scene/state/apply.ts'
import { bindingCommand } from '../src/shootbinding/actions.ts'
import { registerRig, evaluateLinks, actorRig } from '../src/shootbinding/native.ts'

function check(ok, why) {
  if (!ok) throw Error(why)
}
function loadActors(scene) {
  for (const actor of scene.objects) {
    const m = builtinBodies.find((b) => b.id === actor.model?.builtin)
    if (m && !actorRig(actor))
      registerRig('builtin:' + m.id, posableOf(skeleton(m), m.rig, m.manifest.skeleton))
  }
}

function mapped(scene, frame) {
  loadActors(scene)
  return evaluateLinks(evaluateChannelsAt(scene, frame), frame)
}

function bindSword(actor, pivot, rig, sword) {
  setRig(rig, actor.pose)
  const s = space(rig)
  const driver = measure(s, pivot.transform, sword.hand + 'Hand', [0, 0, 0])
  const targets = sword.gap
    ? [measure(s, pivot.transform, sword.hand === 'left' ? 'rightHand' : 'leftHand', [0, -sword.gap, 0])]
    : []
  pivot.bone_links = [{ frame: 0, mode: 'follow', actor_id: actor.id, driver, targets }]
}

// Preserve only the chosen shot for lighting, including hand edits and
// grip switches made since that scene was first directed.
export function directWithGrips(input) {
  let { source, design } = input
  if (source) {
    const markers = source.timeline.markers
    const marker =
      markers.find((m) => m.id === design.marker) ??
      (!design.marker && markers.length === 1 ? markers[0] : null)
    check(marker, '请指定来源分镜')
    const { scene, stats } = mapped(source, marker.frame)
    const problem = [...stats.values()].find((x) => x.error)
    check(!problem, problem?.error)
    const objects = scene.objects.map((o) => {
      const key = atFrame(o.bone_links, marker.frame)
      return { ...o, bone_links: key && key.mode !== 'free' ? [{ ...key, frame: 0 }] : undefined }
    })
    source = { ...scene, objects, timeline: { fps: 24, markers: [{ ...marker, frame: 0 }] } }
  }
  return direct({ ...input, source }, bindSword)
}

function request(a, prop) {
  const { op, bone, degrees, axis, metres } = a
  const point = a.point ??
    builtinModel(prop.model?.builtin ?? '')?.manifest.anchors.find((x) => x.id === 'grip')?.position ?? [
      0, 0, 0,
    ]
  check(
    Array.isArray(point) &&
      point.length === 3 &&
      point.every((v) => Number.isFinite(v) && Math.abs(v) <= 100),
    '物件局部挂点需为三个坐标，单位米',
  )
  switch (op) {
    case 'attach':
    case 'contact':
      check(typeof bone === 'string' && bone, '请指定骨骼')
      check(
        !a.grip_axis || ['x', 'y', 'z', '-x', '-y', '-z'].includes(a.grip_axis),
        '请选择模型的 X、Y 或 Z 柄轴',
      )
      return {
        op,
        bone,
        point,
        snap: a.snap === true,
        positionOnly: a.position_only === true,
        gripAxis: a.grip_axis,
      }
    case 'support':
    case 'slide':
      check(a.point, '请指定副握点')
      return { op, point }
    case 'roll':
    case 'turn':
    case 'elbow':
      check(Number.isFinite(degrees) && Math.abs(degrees) <= 180, '单次角度不能超过 180°')
      return { op, degrees }
    case 'move':
      check(
        [0, 1, 2].includes(axis) && Number.isFinite(metres) && Math.abs(metres) <= 3,
        '位移需要 0/1/2 轴，单次不超过 3 米',
      )
      return { op, axis, metres }
    case 'transfer':
    case 'release':
    case 'fixed':
    case 'unpin':
    case 'dropSupport':
      return { op }
    default:
      throw Error('未识别的绑定操作')
  }
}

const mm = (v) => +(v * 1000).toFixed(3)
function describe(scene, frame, id) {
  const { scene: view, stats } = mapped(scene, frame)
  const o = view.objects.find((o) => o.id === id)
  const k = atFrame(o.bone_links, frame)
  const gauges = stats.get(id)
  check(!gauges?.error, gauges?.error)
  return {
    object_id: id,
    name: o.name,
    frame,
    visible: o.visible,
    active: k ?? null,
    anchors: builtinModel(o.model?.builtin ?? '')?.manifest.anchors ?? [],
    resolved: o.transform,
    contacts: (gauges?.contacts ?? []).map((r) => ({
      bone: r.bone,
      error_mm: mm(r.error),
      palm_gap_mm: r.palmGap !== undefined ? mm(r.palmGap) : undefined,
      target_m: r.socket.toArray(),
      within_3mm: r.error <= 0.003,
    })),
  }
}
export function gripAction({ source, args: a }) {
  const frame = a.frame
  check(Number.isInteger(frame) && frame >= 0 && frame <= 100000, '请指定有效帧')
  const { scene } = mapped(source, frame)
  const objects = scene.objects
  const prop = objects.find((o) => o.id === a.object_id)
  check(
    prop && !actorRig(prop) && !prop.camera && !prop.light && prop.primitive?.builtin !== 'ground@1',
    '请选取独立道具或组合根节点',
  )
  const before = describe(source, frame, a.object_id)
  if (a.op === 'inspect') return { report: before, operations: [] }
  const actor = objects.find((o) => o.id === (a.actor_id ?? before.active?.actor_id))
  check(actor && actorRig(actor), '助手目前可操作内置素体，请指定人物实例 ID。外部骨架可在 3D 面板调整')
  const blocked = (o) =>
    o.locked || !o.visible || (o.parent_id && blocked(objects.find((p) => p.id === o.parent_id)))
  check(!blocked(actor) && !blocked(prop), '人物或物件已锁定或隐藏，请先确认修改权限及选片')
  const act = request(a, prop)
  const updates = bindingCommand(source, objects, frame, actor, prop, act)
  const operation = { op: 'update_objects', updates }
  const out = applyOp({ title: '', scene: source }, operation)
  const after = describe(out.scene, frame, prop.id)
  if (after.contacts.some((r) => !r.within_3mm))
    throw Error(
      '此次调整未写入，' +
        after.contacts
          .filter((r) => !r.within_3mm)
          .map((r) => r.bone + ' 还差 ' + r.error_mm + ' mm')
          .join('，') +
        '。请先移近物件或调整姿态',
    )
  return { report: after, operations: [operation] }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const input = JSON.parse(readFileSync(0, 'utf8'))
    process.stdout.write(JSON.stringify(input.args ? gripAction(input) : directWithGrips(input)))
  } catch (e) {
    process.stdout.write(JSON.stringify({ error: e.message }))
  }
}
