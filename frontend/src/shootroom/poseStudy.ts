import type { SceneDocument } from '../creative-scene/api.ts'
import { builtinPose } from '../creative-scene/pose/builtin.ts'
import { solvePoseOnScene, type BonePose } from '../creative-scene/pose/solvePose.ts'
import { mergePose } from '../creative-scene/pose/stored.ts'
import { evaluateChannelsAt } from '../creative-scene/timeline/evaluate.ts'
import { loadBody, female, male } from '../shootpose/body.ts'
import { atMarker } from '../shootdemo/data.ts'
import type { Take } from './takes.ts'

// Rebuild the borrowed asset at THIS shot's position and heading. Strip only
// the pose curves on the copied actor. The real camera, lights and attachment
// solver are shared. Never expose this comparison document to write actions.
export async function referencePose(doc: SceneDocument, t: Take) {
  const marker = doc.scene.timeline.markers.find((m) => m.id === t.marker)
  if (!marker || !t.bases?.length) throw Error('这版没有可对照的底姿')
  const scene = evaluateChannelsAt(doc.scene, marker.frame)
  const objects = doc.scene.objects.slice()
  for (const ref of t.bases) {
    const asset = builtinPose(ref.asset)
    const index = objects.findIndex((o) => o.id === ref.object)
    const source = objects[index],
      id = source?.model?.builtin
    if (!source || !asset || (id !== female && id !== male)) throw Error('原资产或素体已不可用')
    const { template } = await loadBody(id)
    const empty = { ...source, pose: undefined }
    const bones: Record<string, BonePose> = {}
    for (const [name, bone] of Object.entries(asset.bones)) {
      if (!bone) continue
      bones[name] = {
        rotation: bone.rotation ? [...bone.rotation] : undefined,
        position: bone.position ? [...bone.position] : undefined,
      }
    }
    const result = solvePoseOnScene({
      template,
      scene: {
        ...scene,
        objects: scene.objects.map((o) => (o.id === source.id ? { ...o, pose: undefined } : o)),
      },
      models: doc.models ?? {},
      sceneRevision: doc.revision,
      request: {
        object_id: ref.object,
        frozen_scene_revision: Number(doc.revision),
        base_pose: { mode: 'asset', builtin_id: ref.asset, mirror: ref.mirror, reset_unlisted: true },
        resolved_asset: { bones, leg_length_m: asset.leg_length_m },
      },
    })
    const curves = Object.entries(source.animation ?? {}).filter(([key]) => !key.startsWith('pose.'))
    objects[index] = {
      ...empty,
      pose: mergePose({}, result.pose),
      animation: curves.length ? Object.fromEntries(curves) : undefined,
    }
  }
  const copy = { ...doc, scene: { ...doc.scene, objects } }
  const original = atMarker(copy, t.marker)
  const current = atMarker(doc, t.marker)
  if (!original || !current || current.problem || original.problem) throw Error('未能在同一机位还原绑定')
  const differences: string[] = []
  for (const ref of t.bases) {
    const a = original.frame.objects.find((x) => x.id === ref.object)
    const b = current.frame.objects.find((x) => x.id === ref.object)
    const id = a?.model?.builtin
    if (!a || !b || (id !== male && id !== female)) continue
    const rig = await loadBody(id)
    const points = ['hips', 'leftFoot', 'rightFoot', 'leftHand', 'rightHand']
    rig.set(a.pose ?? {})
    const start = points.map((key) => rig.point(key).applyMatrix4(original.world(ref.object)))
    rig.set(b.pose ?? {})
    const [hips, left, right, lh, rh] = points.map((key, i) => {
      const after = rig.point(key).applyMatrix4(current.world(ref.object))
      return Math.round(1000 * after.distanceTo(start[i])) / 10
    })
    differences.push(
      (t.bases.length > 1 ? a.name + ' · ' : '') +
        '髋 ' +
        hips +
        '  /  左右脚 ' +
        left +
        '、' +
        right +
        '  /  左右手 ' +
        lh +
        '、' +
        rh +
        ' cm',
    )
  }
  return { copy, differences }
}
