// A new, disposable demo canvas. All three exposures share one camera ID
// at frame zero. Nothing in the editor knows the poses or these titles.
import { trackingSet } from './shoot40-set.mjs'
import { currentAccount } from '../src/creative-canvas/editor/api.ts'
import { commandScene, readScene } from '../src/creative-scene/api.ts'
import { expectedFor, expectedUnits } from '../src/creative-scene/state/intents.ts'
import { evaluateChannelsAt } from '../src/creative-scene/timeline/evaluate.ts'
import { atFrame } from '../src/creative-scene/rig/relations.ts'
import { trackRefs } from '../src/creative-scene/rig/tracking.ts'
import { listShots, shotOperation, shotVersion } from '../src/creative-scene/shots/api.ts'
import { photoEdits } from '../src/creative-scene/shots/photoEdits.ts'
import { studioFloor } from '../src/shootphoto/grounds.ts'
import { matte } from '../src/shootphoto/lightingTest.ts'

const titles = ['破阵 · 高台', '借剑起身', '归于静默']
export const stepName = '摄影台阶'
const hold = (row, frame) => {
  const o = structuredClone(row)
  if (o.model?.builtin === 'body_female@1') o.name = '近卫 · 动作白模'
  if (o.bone_links) {
    const k = atFrame(o.bone_links, frame)
    o.bone_links = k && k.mode !== 'free' ? [{ ...k, frame: 0 }] : []
  }
  return o
}

export async function samples(rig) {
  const layout = await trackingSet(
    [
      { pose: 'breakthrough', aspect: '21:9', mm: 29, roll: -10 },
      { pose: 'rise', aspect: '2:3', mm: 48, roll: 5, margin: 1.23 },
      { pose: 'anchor', aspect: '4:5', mm: 64, roll: -7, distance: 1.78 },
    ],
    rig,
  )
  const body = layout.objects.filter((o) => !o.camera)
  const shots = layout.markers.map((m, i) => {
    const evaluated = evaluateChannelsAt(layout, m.frame)
    const camera = evaluated.objects.find((o) => o.id === m.camera_object_id)
    const objects = evaluated.objects.filter((o) => !o.camera).map((o) => hold(o, m.frame))
    objects.push({
      ...camera,
      id: layout.markers[0].camera_object_id,
      order: body.length + 1,
      name: '主机位',
    })
    objects.forEach((o, index) => {
      o.order = index + 1
      if (!i && !o.parent_id && (o.camera || o.light || o.model || o.bone_links)) {
        const [x, y, z] = o.transform.position
        o.transform = { ...o.transform, position: [x, y + 0.24, z] }
      }
    })
    if (!i)
      objects.push({
        ...studioFloor(),
        name: stepName,
        order: objects.length + 1,
        primitive: { builtin: 'box@1', params: { width: 2.15, height: 0.24, depth: 1.7 } },
        material_slots: { main: matte('#4b6678', 0.48) },
      })
    return { objects, render: layout.render, environment: evaluated.environment, markers: [] }
  })
  return shots
}

export function changes(main, rows, ids) {
  const objects = rows.objects.map((row) => {
    const o = structuredClone(row)
    o.id = ids.get(o.id)
    if (!o.id) throw Error('布景物件缺失')
    if (o.parent_id) o.parent_id = ids.get(o.parent_id)
    if (o.camera?.focus_object_id) o.camera.focus_object_id = ids.get(o.camera.focus_object_id)
    for (const p of trackRefs(o)) p.object_id = ids.get(p.object_id) ?? p.object_id
    for (const link of o.bone_links ?? []) if (link.actor_id) link.actor_id = ids.get(link.actor_id)
    return o
  })
  const before = evaluateChannelsAt(main.scene, 0)
  const operations = photoEdits(main.scene, before, { ...before, objects }, 0)
  const platform = before.objects.find((o) => o.name === stepName)
  if (platform) operations.push({ op: 'remove_objects', object_ids: [platform.id] })
  if (!operations.length) throw Error('示例没有改变姿态')
  const expected = expectedFor(
    operations.flatMap((op) => expectedUnits(op, main)),
    main.unit_revs,
    main,
    [],
  )
  return { operations, expected }
}
async function resetSet(main, rows, ids) {
  await commandScene(
    currentAccount(),
    main.id,
    crypto.randomUUID(),
    new Date().toISOString(),
    changes(main, rows, ids),
  )
  return readScene(main.id)
}

export async function buildSample(canvas, rig) {
  const { createScene } = await import('../src/shootpose/bridge.ts')
  if (!location.pathname.endsWith('/v42.html')) throw Error('只允许在 V42 的新画布创建样例')
  const rows = await samples(rig)
  const node = await createScene(canvas, '展馆长廊 · 近卫阿米娅', rows[0])()
  const id = node.data.document_id
  let main = await readScene(id)
  const ids = new Map(
    rows[0].objects.map((o) => [o.id, main.scene.objects.find((m) => m.order === o.order)?.id]),
  )
  const camera = main.scene.objects.find((o) => o.camera)
  if (ids.size !== main.scene.objects.length || !camera) throw Error('布景写入不完整')
  for (const [i, source] of rows.entries()) {
    if (i) main = await resetSet(main, source, ids)
    const { revision } = await listShots(id)
    await shotOperation(id, {
      action: 'capture',
      source: { shot_id: 'main', revision: main.revision },
      catalog_revision: revision,
      camera_object_id: camera.id,
      title: titles[i],
      frame: 0,
    })()
  }
  const list = await listShots(id)
  if (list.items.length !== 3 || main.revision !== (await readScene(id)).revision) throw Error('目录异常')
  const shots = []
  for (const [i, s] of list.items.entries()) {
    const doc = await shotVersion(id, s, s.revision)
    const stage = doc.scene.objects.some((o) => o.name === stepName)
    const cam = doc.scene.objects.find((o) => o.id === camera.id)
    if (
      stage !== (i === 0) ||
      s.frame !== 0 ||
      s.camera_object_id !== camera.id ||
      !cam ||
      doc.scene.timeline.markers.length ||
      doc.scene.objects.some((o) => o.animation)
    )
      throw Error('分镜与预期不符')
    shots.push({
      id: s.id,
      title: s.title,
      source: s.source,
      frame: s.frame,
      camera: s.camera_object_id,
      aspect: s.aspect,
      mm: s.focal_mm,
      stage,
    })
  }
  return { id, shots }
}
