import { atFrame } from '../creative-scene/rig/attachments.ts'
import type { SceneDocument, Marker } from '../creative-scene/api.ts'
import { evaluateAt } from '../creative-scene/timeline/evaluate.ts'

export const names: Record<string, string> = {
  leftHand: '左手',
  rightHand: '右手',
  head: '头部',
  neck: '颈部',
  hips: '骨盆',
  chest: '胸腔',
  spine: '腰部',
  upperChest: '上胸',
  leftShoulder: '左肩',
  rightShoulder: '右肩',
  leftFoot: '左脚',
  rightFoot: '右脚',
  leftUpperArm: '左上臂',
  rightUpperArm: '右上臂',
  leftLowerArm: '左前臂',
  rightLowerArm: '右前臂',
  leftUpperLeg: '左大腿',
  rightUpperLeg: '右大腿',
  leftLowerLeg: '左小腿',
  rightLowerLeg: '右小腿',
}
export const labelBone = (bone: string) =>
  names[bone] ??
  bone
    .replace(/^left/, '左')
    .replace(/^right/, '右')
    .replace('Thumb', '拇指')
    .replace('Index', '食指')
    .replace('Middle', '中指')
    .replace('Ring', '无名指')
    .replace('Little', '小指')
    .replace('Metacarpal', '掌')
    .replace('Proximal', '近节')
    .replace('Intermediate', '中节')
    .replace('Distal', '末节')
export const printDistance = (e: number) =>
  e < 0.001 ? '贴合' : e < 0.01 ? (e * 1000).toFixed(1) + ' mm' : (e * 100).toFixed(1) + ' cm'

export function gripCaption(links: Parameters<typeof atFrame>[0], frame: number) {
  const key = atFrame(links, frame)
  if (!key || key.mode === 'free') return '松开'
  if (key.mode === 'fixed') return '固定接触'
  const bone = key.driver?.bone
  if (!bone) return ''
  if (key.mode === 'parent') return '跟随' + labelBone(bone)
  return bone.endsWith('Hand')
    ? labelBone(bone) + (key.targets?.length ? '主握' : '持物')
    : '跟随' + labelBone(bone)
}

// Compute display text from the reviewed version. Editing a grip later
// should never leave a stale hand name embedded in the marker title.
export function shotCaption(doc: SceneDocument, m: Marker) {
  const current = evaluateAt(doc.scene, m.frame).objects
  const descriptions = current
    .filter((o) => o.visible && atFrame(o.bone_links, m.frame))
    .map((o) => gripCaption(o.bone_links, m.frame))
  return [...new Set(descriptions)].join('、')
}
export function adoptedTitle(doc: SceneDocument, m: Marker) {
  const caption = shotCaption(doc, m)
  const names = doc.scene.timeline.markers
  const numbered =
    names.length > 1 && names.every((s, i) => s.name.startsWith(String(i + 1).padStart(2, '0') + ' · '))
  const title = numbered ? m.name.slice(5) : m.name
  return Array.from([title || '分镜', caption].filter(Boolean).join(' · '))
    .slice(0, 80)
    .join('')
}
