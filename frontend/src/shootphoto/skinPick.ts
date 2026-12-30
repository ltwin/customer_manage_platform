import { SkinnedMesh, type Intersection, type Object3D, Vector3 } from 'three'
import type { Posable } from '../creative-scene/rig/pose.ts'
import { boneName } from '../creative-scene/pose/names.ts'
import { ends } from './limbArc.ts'
import { ikChains } from '../creative-scene/pose/ik.ts'

const segments: Record<string, string> = {
  hips: 'spine',
  spine: 'chest',
  chest: 'neck',
  neck: 'head',
  leftShoulder: 'leftUpperArm',
  rightShoulder: 'rightUpperArm',
  leftHand: 'leftMiddleProximal',
  rightHand: 'rightMiddleProximal',
  leftFoot: 'leftToes',
  rightFoot: 'rightToes',
}
for (const end of ends) {
  const [root, mid] = ikChains[end]
  segments[root] = mid
  segments[mid] = end
}
export function segmentEnd(k: string) {
  return segments[k]
}
export function region(key: string) {
  if (key === 'upperChest') return 'chest'
  if (/^(jaw|leftEye|rightEye)$/.test(key)) return 'head'
  if (/Thumb|Index|Middle|Ring|Little/.test(key)) return key.startsWith('right') ? 'rightHand' : 'leftHand'
  if (key.endsWith('Toes')) return key.replace('Toes', 'Foot')
  return key === 'head' || segments[key] ? key : undefined
}
const cache = new WeakMap<Posable, Map<Object3D, string>>()
function names(p: Posable) {
  let byNode = cache.get(p)
  if (!byNode) {
    byNode = new Map()
    for (const [k, b] of Object.entries(p.mapping)) {
      const part = region(k)
      if (b && part) byNode.set(b, part)
    }
    cache.set(p, byNode)
  }
  return byNode
}
export const bodyHint = (key: string) => {
  const action = key.endsWith('Shoulder')
    ? '上下抬沉 · 左右前后'
    : key === 'hips'
      ? '移动重心 · Shift 转胯'
      : /Upper(Arm|Leg)$/.test(key)
        ? '带动整肢'
        : /Lower(Arm|Leg)$/.test(key)
          ? '屈伸 · 菱形调弯向'
          : /Hand|Foot/.test(key)
            ? '移动 · Shift 旋转'
            : '转向 · Shift 侧倾'
  return boneName(key) + '   ' + action
}
// Work on visible deformed triangles. A hidden elbow may be even closer
// in screen space, so screen distance alone cannot decide what to move.
export function hitRegion(rig: Posable, hit: Intersection) {
  const byNode = names(rig)
  const mesh = hit.object,
    f = hit.face
  if (mesh instanceof SkinnedMesh && f) {
    const weight = mesh.geometry.getAttribute('skinWeight'),
      index = mesh.geometry.getAttribute('skinIndex')
    const scores = new Map<string, number>()
    if (weight && index)
      for (const [i, v] of [f.a, f.b, f.c].entries()) {
        for (let j = 0; j < Math.min(4, weight.itemSize); j++) {
          const amount = weight.getComponent(v, j) * (hit.barycoord?.getComponent(i) ?? 1 / 3)
          if (!amount) continue
          let bone: Object3D | null = mesh.skeleton.bones[index.getComponent(v, j)]
          while (bone && !byNode.has(bone)) bone = bone.parent
          const k = bone && byNode.get(bone)
          if (k) scores.set(k, (scores.get(k) ?? 0) + amount)
        }
      }
    const pick = [...scores].sort((a, b) => b[1] - a[1])[0]?.[0]
    if (pick) return pick
  }
  // Rigid pieces attached to a joint and models without skin attributes.
  for (let o: Object3D | null = hit.object; o; o = o.parent) if (byNode.has(o)) return byNode.get(o)
  let best: string | undefined,
    distance = Infinity
  for (const [node, k] of byNode) {
    const a = node.getWorldPosition(new Vector3())
    const dir = rig.mapping[segments[k]]?.getWorldPosition(new Vector3()).sub(a)
    if (dir)
      a.addScaledVector(
        dir,
        Math.min(1, Math.max(0, hit.point.clone().sub(a).dot(dir) / (dir.lengthSq() || 1))),
      )
    const gap = a.distanceToSquared(hit.point)
    if (gap < distance) {
      distance = gap
      best = k
    }
  }
  return best
}
