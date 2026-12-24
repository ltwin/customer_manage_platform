import { skeleton } from '../direct-frame.mjs'
import { builtinModel } from '../../src/creative-scene/models/catalog.ts'
import { BodyRig, female } from '../../src/shootpose/body.ts'
import { studies } from './studies.ts'
import { make } from './compose.ts'
const rig = new BodyRig(female, skeleton(builtinModel(female)))
let ks = [
  'hips',
  'leftUpperArm',
  'rightUpperArm',
  'head',
  'leftHand',
  'rightHand',
  'leftLowerLeg',
  'rightLowerLeg',
  'leftFoot',
  'rightFoot',
]
for (const [i, d] of studies.entries()) {
  if (process.argv.length > 2 && !process.argv.slice(2).includes(String(i + 1))) continue
  const { errors } = make(rig, d)
  const p = (k) =>
    rig
      .point(k)
      .toArray()
      .map((n) => Math.round(n * 100))
      .join(',')
  console.log(i + 1, d.title, errors.join(' '), '|', ks.map(p).join('  '))
}
