import { Euler, Quaternion, Vector3 } from 'three'
import { convention } from './shoot37-set.mjs'
import { evaluateChannelsAt } from '../src/creative-scene/timeline/evaluate.ts'
import { worldOf } from '../src/creative-scene/state/world.ts'
import { female, loadBody } from '../src/shootpose/body.ts'
import { camera, relativeLens } from '../src/shootpose/frame.ts'

// Author only the demo. Existing and newly created documents stay free.
export async function trackingSet(overrides, fixtureRig) {
  const layout = await convention(overrides,fixtureRig)
  const rig = fixtureRig ?? await loadBody(female)
  const actor = layout.objects.find((o) => o.model?.builtin === female)
  const [main, rim] = layout.objects.filter((o) => o.light)
  const head = { object_id: actor.id, bone: 'head' }
  const keys = (values) => ({
    keys: layout.markers.map(({ frame }, i) => ({ frame, value: values[i], interp: 'constant' })),
  })
  main.animation.tracking = keys(
    [0, 0.12, -0.08].map((x) => ({
      mode: 'upright',
      target: { ...head, offset_m: [x, 0.06, 0.1] },
    })),
  )
  rim.animation.tracking = keys(
    [12, 0, -20].map((roll_deg, i) =>
      i === 1
        ? {}
        : {
            mode: 'upright',
            target: { object_id: actor.id, bone: 'rightShoulder', offset_m: [0, 0.12, -0.18] },
            roll_deg,
          },
    ),
  )
  for (const [i, marker] of layout.markers.entries()) {
    const raw = evaluateChannelsAt(layout, marker.frame)
    const cam = layout.objects.find((o) => o.id === marker.camera_object_id)
    const item = raw.objects.find((o) => o.id === actor.id)
    rig.set(item.pose ?? {})
    const at = rig.point('head').applyMatrix4(worldOf(raw.objects)(item.id))
    const viewed = camera(
      relativeLens(
        raw.objects,
        raw.objects.find((o) => o.id === cam.id),
      ),
    )
    const p = new Vector3().copy(at).project(viewed)
    const roll_deg =
      (new Euler().setFromQuaternion(new Quaternion().copy(viewed.quaternion), 'YXZ').z * 180) / Math.PI
    // Preserve vertical headroom and allow space on the sword side.
    const anchor =
      i === 2
        ? [0.45, 1 / 3]
        : [
            Math.max(0.24, Math.min(0.76, (1 + p.x) / 2 - 0.035)),
            Math.max(0.08, Math.min(0.85, (1 - p.y) / 2)),
          ]
    cam.tracking = { target: head, mode: 'upright', focus: head, anchor, roll_deg }
  }
  return layout
}
