// Build the same reusable sets for the canvas and the Agent at demo startup.
// Geometry is in metres, y up. No project, scene or camera IDs survive instantiation.
import { PerspectiveCamera } from 'three'
import directions from '../../docs/prototypes/creative-workspace/v9/poses.json' with { type: 'json' }
import { writeFileSync } from 'node:fs'

import { venueGeometry } from './expo-geometry.mjs'

function assemble(place, beat) {
  const { objects, markers, add } = venueGeometry(place)
  const shoot = (name, position, target, focal_mm, aspect, frame) => {
    const c = new PerspectiveCamera()
    c.position.set(...position)
    c.lookAt(...target)
    const cam = add('camera', name, position, { camera: { focal_mm, aspect } }, c.quaternion.toArray())
    markers.push({ id: '%marker' + markers.length + '%', camera_object_id: cam.id, frame, name })
  }
  if (beat === 'empty') shoot('场地勘察', [1.6, 1.55, 5], [0, 1.65, -1], 24, '3:2', 0)
  else {
    const action = beat === 'guard'
    // Six stepped poses saved from solvePose with the studio humanoid.
    const poses = action ? directions.slice(3) : directions.slice(0, 3)
    const animation = {}
    const channel = (values) => ({
      keys: values.map((value, i) => ({ value, frame: i * 30, interp: 'constant' })),
    })
    for (const bone of new Set(poses.flatMap((p) => Object.keys(p))))
      animation['pose.' + bone + '.rotation'] = channel(poses.map((p) => p[bone]?.rotation ?? [0, 0, 0, 1]))
    animation['pose.hips.position'] = channel(poses.map((p) => p.hips?.position ?? [0, 0, 0]))
    add('model_instance', '信使 · 姿态', [0, 0, 0], { model: { builtin: 'body_female@1' }, animation })
    shoot(action ? '警觉' : '入场', [-0.45, 0.84, 3.84], [0.34, 0.98, 0], 31, '3:2', 0)
    shoot(action ? '突围' : '回望', [1.06, 1.14, 2.36], [0.06, 1.246, 0], action ? 49 : 64, '4:5', 30)
    shoot(
      action ? '确认目标' : '认出你',
      [-0.24, 1.5, 1.88],
      [-0.045, 1.552, 0],
      action ? 73 : 102,
      '4:5',
      60,
    )
  }
  return { objects, markers }
}
const data = {}
for (const place of ['glass', 'hall', 'booth'])
  for (const beat of ['meet', 'guard', 'empty']) data[place + '-' + beat] = assemble(place, beat)
writeFileSync(process.argv[2], JSON.stringify(data))
