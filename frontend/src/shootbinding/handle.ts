import type { SceneObject } from '../creative-scene/api.ts'
import { builtinModel } from '../creative-scene/models/catalog.ts'
import type { Link, Socket } from '../creative-scene/rig/attachments.ts'
import { type Item, propIDs, gripRange, itemKinds, canShare } from '../shootpose/props.ts'

// Contact error measures distance from a mathematical point. A zero error
// outside a real handle still leaves the hand grasping empty space.
export function handleProblem(kind: Item, scale: number, hands: Socket[], origin = 0) {
  const [lo, hi] = gripRange(kind)
  const at = hands.map((h) => (h.point[1] - origin) * scale)
  const beyond = at.findIndex((v) => v < lo * scale + 0.026 - 1e-6 || v > hi * scale - 0.026 + 1e-6)
  if (beyond >= 0) {
    const d = Math.max(lo * scale + 0.026 - at[beyond], at[beyond] - hi * scale + 0.026)
    return (
      (beyond ? '副手' : '主手') +
      '超出可握范围 ' +
      (d * 100).toFixed(1) +
      ' cm，请调整握点、换用单手或修改姿态'
    )
  }
  if (at.length > 1 && Math.abs(at[1] - at[0]) < 0.085 - 1e-6) return '握柄上两手间距不足 8.5 cm，请调整握点'
}
export function builtInGripProblem(object: SceneObject, k?: Link) {
  if (!k || k.mode === 'parent' || k.mode === 'free') return
  const kind = itemKinds.find((item) => propIDs[item] === object.model?.builtin)
  if (!kind || !canShare(kind)) return
  const model = builtinModel(propIDs[kind])
  const anchor = model?.manifest.anchors.find((a) => a.id === 'grip')
  if (!anchor) return
  const hands = [...(k.driver ? [k.driver] : []), ...(k.targets ?? [])].filter((h) => h.bone.endsWith('Hand'))
  if (
    hands.some(
      (h) =>
        Math.abs(h.point[0] - anchor.position[0]) > 0.04 || Math.abs(h.point[2] - anchor.position[2]) > 0.04,
    )
  )
    return '握点偏离握柄轴线，请核对实际抓握位置'
  return handleProblem(kind, object.transform.scale[1], hands, anchor.position[1])
}
