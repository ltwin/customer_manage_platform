import { linkTransform, quat, space, type Link } from '../creative-scene/rig/attachments.ts'
import { Quaternion, Vector3 } from 'three'
import type { HandSide } from '../creative-scene/pose/semantic.ts'
import type { SceneObject } from '../creative-scene/api.ts'
import { newObjectID } from '../creative-scene/ids.ts'
import { angles, type BodyRig, rad, up, v, type Vec, xyz } from './body.ts'

// Dimensions in m. A prop's local +Y follows the shaft through the palm;
// the origin is *always* the primary grip, not the bottom of the geometry.
export const implementsList = {
  武士刀: 1.04,
  大剑: 1.68,
  中世纪双手剑: 1.52,
  西洋刺剑: 1.13,
  直剑: 1.12,
  大锤: 1.4,
  单手斧: 0.54,
  双手斧: 1.4,
  长棍: 1.8,
  长枪: 2.1,
  法杖: 1.72,
  双截棍: 0.32,
  圆盾: 0.54,
  书: 0.25,
  折扇: 0.32,
  伞: 0.88,
  手提包: 0.36,
  玩偶: 0.3,
  握柄: 0.28,
}
export const supports = { 椅子: 0.44, 箱子: 0.46, 台阶: 0.21, 矮墙: 0.88 }
export type Item = keyof typeof implementsList
export type Support = keyof typeof supports
// Runtime identity only. Do not serialize scene IDs into portable pose assets.
export const gearSource = Symbol('scene object')
// Draft equipment may exist before the first timeline marker has been saved.
export const equipmentSlot = (actor: string, index: number, model: string) =>
  actor + '/' + index + '/' + model
export type Gear = {
  [gearSource]?: string
  link?: Link
  kind: Item
  side: HandSide
  two: boolean
  size: number
  roll: number
  slide: number
  reverse: boolean
  hinge: number
  width: number
}
export type Seat = { kind: Support; pos: Vec; yaw: number; height: number }
export const gear = (kind: Item, side: HandSide = 'right', two = false): Gear => ({
  kind,
  side,
  two,
  size: 1,
  roll: 0,
  slide: 0,
  reverse: false,
  hinge: 38,
  width: 1,
})
export const seat = (kind: Support, x = 0, z = -0.15, yaw = 0): Seat => ({
  kind,
  pos: [x, 0, z],
  yaw,
  height: supports[kind],
})
export const canShare = (kind: Item) =>
  ['武士刀', '大剑', '中世纪双手剑', '直剑', '大锤', '双手斧', '长棍', '长枪', '法杖', '握柄'].includes(kind)
export const swap = (s: HandSide): HandSide => (s === 'left' ? 'right' : 'left')
export const itemKinds = Object.keys(implementsList) as Item[]
export const seatKinds = Object.keys(supports) as Support[]
// These IDs also name the GLB entries in the native model catalog.
// Keep the grip-relative authoring geometry for interactive shape changes.
export const propIDs: Record<Item | Support, string> = {
  武士刀: 'cosplay_katana@1',
  大剑: 'cosplay_greatsword@1',
  中世纪双手剑: 'cosplay_longsword@1',
  西洋刺剑: 'cosplay_rapier@1',
  直剑: 'cosplay_jian@1',
  大锤: 'cosplay_hammer@1',
  单手斧: 'cosplay_hand_axe@1',
  双手斧: 'cosplay_battle_axe@1',
  长棍: 'cosplay_staff@1',
  长枪: 'cosplay_spear@1',
  法杖: 'cosplay_wand@1',
  双截棍: 'cosplay_nunchaku@1',
  圆盾: 'cosplay_shield@1',
  书: 'cosplay_book@1',
  折扇: 'cosplay_fan@1',
  伞: 'cosplay_umbrella@1',
  手提包: 'cosplay_bag@1',
  玩偶: 'cosplay_teddy@1',
  握柄: 'cosplay_grip@1',
  椅子: 'cosplay_chair@1',
  箱子: 'cosplay_box@1',
  台阶: 'cosplay_steps@1',
  矮墙: 'cosplay_wall@1',
}
export const materialInk = ['#203742', '#b96743', '#9eb2b7', '#96755c', '#dae0df', '#687d87']

export function finishIndex(name: string) {
  if (/护|箍|冠|剑格|剑首|刀镡|搭扣|晶|鼻尖|扇钉|盾心|书脊|锤面|链扣|枪缨|翻盖/.test(name)) return 1
  if (/手臂|耳朵|脚掌|包身|绒毛熊/.test(name)) return 3
  if (/书封|盾面|提手/.test(name)) return 0
  if (/内页|扇面/.test(name)) return 4
  if (/柄|杆|骨|撑|眼睛|把手|柱|链|椅腿/.test(name)) return 0
  if (/座|靠|椅面|箱子|墙|踏面|伞面/.test(name)) return 5
  return 2
}

class Parts {
  objects: SceneObject[] = []
  root: SceneObject
  constructor(name: string, pos: Vec, rotation: Quaternion, scale: Vec = [1, 1, 1]) {
    this.root = {
      id: newObjectID(),
      kind: 'group',
      name,
      parent_id: null,
      order: 1,
      visible: true,
      locked: false,
      transform: { position: pos, rotation: rotation.toArray(), scale },
    }
    this.objects.push(this.root)
  }
  // Primitive meshes in the native scene are bottom-mounted. The authoring
  // functions below use a centre so compound shapes turn about their centre.
  part(
    name: string,
    kind: string,
    params: Record<string, number>,
    pos: Vec,
    half: number,
    turn: Vec = [0, 0, 0],
    scale: Vec = [1, 1, 1],
  ) {
    const q = angles(turn)
    const base = v(pos).sub(new Vector3(0, half, 0).applyQuaternion(q))
    this.objects.push({
      id: newObjectID(),
      kind: 'primitive',
      name,
      parent_id: this.root.id,
      order: this.objects.length,
      visible: true,
      locked: false,
      primitive: { builtin: kind + '@1', params },
      transform: { position: xyz(base), rotation: q.toArray(), scale },
    })
  }
  box(name: string, position: Vec, w: number, h: number, d: number, turn?: Vec) {
    this.part(name, 'box', { width: w, height: h, depth: d }, position, h / 2, turn)
  }
  rod(name: string, position: Vec, h: number, r: number, top = r, turn?: Vec) {
    this.part(name, 'cylinder', { height: h, radius_top: top, radius_bottom: r }, position, h / 2, turn)
  }
  orb(name: string, pos: Vec, r: number, scale?: Vec) {
    this.part(name, 'sphere', { radius: r }, pos, r * (scale?.[1] ?? 1), undefined, scale)
  }
}

// Names identify visible components in the native outliner.
function shape(g: Gear, parts: Parts) {
  const { kind } = g,
    length = implementsList[kind]
  const box = parts.box.bind(parts),
    rod = parts.rod.bind(parts),
    orb = parts.orb.bind(parts)
  if (kind === '双截棍') {
    const a = rad(g.hinge)
    rod('主柄', [0, 0, 0], 0.32, 0.016)
    rod('链条', [0.035, 0.16, 0], 0.075, 0.006, 0.006, [0, 0, -90])
    rod('副柄', [0.07 + 0.16 * Math.sin(a), 0.16 - 0.16 * Math.cos(a), 0], 0.32, 0.016, 0.016, [
      0,
      0,
      g.hinge,
    ])
    for (const x of [0, 0.07]) orb('链扣', [x, 0.16, 0], 0.019)
  } else if (kind === '圆盾') {
    rod('把手', [0, 0, 0], 0.19, 0.014)
    for (const y of [-0.09, 0.09]) rod('把手连接', [0, y, 0.04], 0.08, 0.012, 0.012, [0, 90, 0])
    rod('盾边', [0, 0, 0.09], 0.035, 0.27, 0.27, [0, 90, 0])
    rod('盾面', [0, 0, 0.125], 0.04, 0.253, 0.2, [0, 90, 0])
    orb('盾心', [0, 0, 0.145], 0.075, [1, 1, 0.62])
  } else if (kind === '书') {
    box('内页', [0.078, 0, 0], 0.159, 0.238, 0.035)
    for (const z of [-0.021, 0.021]) box('书封', [0.08, 0, z], 0.176, 0.25, 0.01)
    box('书脊', [-0.005, 0, 0], 0.016, 0.25, 0.052)
  } else if (kind === '折扇') {
    rod('扇柄', [0, 0, 0], 0.14, 0.012)
    for (let i = -6; i <= 6; i++) {
      const a = i * 9,
        dir = (d: number): Vec => [Math.sin(rad(a)) * d, 0.015 + Math.cos(rad(a)) * d, 0]
      box('扇骨', dir(0.15), 0.011, 0.31, 0.012, [0, 0, -a])
      box('扇面', dir(0.222), 0.052, 0.17, 0.01, [0, 0, -a])
    }
    orb('扇钉', [0, 0.015, 0.014], 0.014)
  } else if (kind === '伞') {
    rod('伞柄', [0, 0, 0], 0.23, 0.016)
    rod('伞杆', [0, 0.4, 0], 0.74, 0.008)
    rod('伞面', [0, 0.625, 0], 0.18, 0.48, 0.045)
    rod('伞顶', [0, 0.734, 0], 0.049, 0.018)
    for (let i = 0; i < 8; i++) {
      const a = i * 45
      rod('伞骨', [Math.sin(rad(a)) * 0.222, 0.575, Math.cos(rad(a)) * 0.222], 0.464, 0.006, 0.006, [
        a,
        100,
        0,
      ])
    }
  } else if (kind === '手提包') {
    rod('提手', [0, 0, 0], 0.225, 0.012)
    for (const y of [-0.105, 0.105]) box('搭扣', [0, y, -0.068], 0.028, 0.022, 0.14)
    box('包身', [0, 0, -0.24], 0.12, 0.36, 0.244)
    box('翻盖', [0.06, 0, -0.195], 0.016, 0.36, 0.132)
  } else if (kind === '玩偶') {
    orb('绒毛熊 · 身体', [0, 0.005, 0.055], 0.084, [0.9, 1.14, 0.7])
    orb('绒毛熊 · 头', [0, 0.132, 0.06], 0.086)
    orb('鼻尖', [0, 0.116, 0.14], 0.029)
    for (const k of [-1, 1]) {
      orb('耳朵', [0.066 * k, 0.191, 0.06], 0.033)
      orb('手臂', [k * 0.082, 0.02, 0.062], 0.039, [0.8, 1.5, 0.85])
      orb('眼睛', [k * 0.038, 0.152, 0.133], 0.01)
      orb('脚掌', [k * 0.051, -0.081, 0.087], 0.045)
    }
  } else if (['长棍', '大锤', '单手斧', '双手斧', '长枪', '法杖'].includes(kind)) {
    const bottom = kind === '单手斧' ? -0.14 : kind === '长棍' ? -0.94 : -0.51
    const h = bottom + length
    const top =
      h -
      (kind === '长枪'
        ? 0.28
        : kind === '法杖'
          ? 0.21
          : kind === '大锤'
            ? 0.13
            : kind.endsWith('斧')
              ? 0.12
              : 0)
    rod('杆身', [0, (bottom + top) / 2, 0], top - bottom, 0.017)
    rod('尾箍', [0, bottom + 0.029, 0], 0.058, 0.023)
    rod('前箍', [0, top - 0.052, 0], 0.075, 0.023)
    if (kind === '长枪') {
      rod('枪尖', [0, h - 0.14, 0], 0.28, 0.047, 0)
      rod('枪缨', [0, h - 0.36, 0], 0.14, 0.062, 0.025)
    } else if (kind === '法杖') {
      orb('晶石', [0, h - 0.119, 0], 0.077, [0.94, 1.35, 0.94])
      rod('托座', [0, top - 0.025, 0], 0.073, 0.024, 0.082)
      for (const s of [-1, 1]) rod('托翼', [s * 0.087, top + 0.041, 0], 0.18, 0.025, 0, [0, 0, -s * 27])
    } else if (kind === '大锤') {
      box('锤体', [0, h - 0.13, 0], 0.44, 0.227, 0.215)
      for (const s of [-1, 1]) box('锤面', [s * 0.214, h - 0.13, 0], 0.05, 0.26, 0.239)
    } else if (kind.endsWith('斧')) {
      for (const s of kind === '单手斧' ? [1] : [-1, 1]) {
        box('斧首', [s * 0.06, top, 0], 0.18, 0.09, 0.051)
        box('斧面', [s * 0.158, top, 0], 0.086, 0.17, 0.032)
        box('斧刃', [s * 0.202, top - 0.021, 0], 0.047, 0.243, 0.012, [0, 0, -s * 9])
      }
    }
  } else {
    const wide = kind === '大剑',
      light = kind === '西洋刺剑',
      bent = kind === '武士刀'
    const handle = wide ? 0.43 : light ? 0.19 : kind === '中世纪双手剑' ? 0.36 : 0.28
    const grip = 0.08 - handle,
      top = grip + length
    rod('握柄', [0, 0.08 - handle / 2, 0], handle, 0.016)
    rod('柄首', [0, grip + 0.025, 0], 0.05, 0.027, 0.023)
    if (bent) rod('刀镡', [0, 0.079, 0], 0.024, 0.061)
    else if (light) rod('护碗', [0, 0.075, 0], 0.066, 0.09, 0.034)
    else {
      box('护手', [0, 0.084, 0], wide ? 0.39 : 0.29, 0.037, 0.041)
      for (const s of [-1, 1])
        box('护手端部', [(wide ? 0.18 : 0.139) * s, 0.091, 0], 0.086, 0.034, 0.042, [0, 0, s * 24])
      orb('剑格', [0, 0.082, 0], wide ? 0.061 : 0.041)
    }
    if (kind === '握柄') return
    const w = wide ? 0.158 : light ? 0.014 : bent ? 0.036 : 0.061
    const tip = wide ? 0.208 : light ? 0.061 : 0.117
    const len = top - tip - 0.09,
      thick = wide ? 0.043 : light ? 0.011 : 0.017
    if (bent) {
      box('刀身', [0, 0.09 + len * 0.31, 0], w, len * 0.62, thick)
      box('弧刃', [0.012, 0.09 + len * 0.81, 0], w, len * 0.39, thick, [0, 0, -5])
    } else box('剑身', [0, 0.09 + len / 2, 0], w, len, thick)
    const n = wide ? 10 : 6
    for (let i = 0; i < n; i++)
      box(
        '刃尖 ' + (i + 1),
        [bent ? 0.023 + i * 0.003 : 0, top - tip + ((i + 0.5) * tip) / n, 0],
        Math.max(0.01, w * (1 - i / n)),
        tip / n,
        thick,
      )
  }
}

export function propTemplate(kind: Item | Support) {
  if (kind in supports) return furnishing(seat(kind as Support, 0, 0))
  const parts = new Parts(kind, [0, 0, 0], new Quaternion())
  shape(gear(kind as Item), parts)
  return parts.objects
}

// Distances along local +Y, measured from the grip origin. Use the actual
// handle, including a shifted mounting point, for both hands.
export function gripRange(kind: Item): [number, number] {
  switch (kind) {
    case '长棍':
      return [-0.94, 0.86]
    case '长枪':
      return [-0.51, 1.26]
    case '大锤':
    case '双手斧':
      return [-0.51, 0.59]
    case '单手斧':
      return [-0.14, 0.18]
    case '法杖':
      return [-0.51, 0.83]
    case '大剑':
      return [-0.35, 0.08]
    case '中世纪双手剑':
      return [-0.28, 0.08]
    case '武士刀':
    case '直剑':
    case '握柄':
      return [-0.2, 0.08]
    case '西洋刺剑':
      return [-0.11, 0.08]
    case '双截棍':
      return [-0.16, 0.16]
    case '书':
    case '手提包':
      return [-0.11, 0.11]
    case '折扇':
      return [-0.07, 0.07]
    default:
      return [-0.09, 0.09]
  }
}
export function supported(g: Gear, gap: number) {
  const [start, end] = gripRange(g.kind)
  const inside = (p: number) => p - g.slide >= start * g.size + 0.026 && p - g.slide <= end * g.size - 0.026
  return inside(0) && (!g.two || (gap >= 0.085 && inside(g.reverse ? gap : -gap)))
}

export function mount(rig: BodyRig, g: Gear) {
  const a = rig.palm(g.side),
    b = rig.palm(swap(g.side))
  if (g.link) {
    const t = linkTransform(space(rig.rig), g.link, {
      position: [0, 0, 0],
      rotation: [0, 0, 0, 1],
      scale: [g.size * g.width, g.size, g.size],
    })
    const q = quat(t.rotation),
      axis = up.clone().applyQuaternion(q),
      origin = v(t.position)
    const parts = new Parts(g.kind, xyz(origin), q, xyz(v(t.scale)))
    shape(g, parts)
    const contacts = [...(g.link.driver ? [g.link.driver] : []), ...(g.link.targets ?? [])]
    const gap = contacts.length === 2 ? Math.abs(contacts[1].point[1] - contacts[0].point[1]) * g.size : 0
    return {
      objects: parts.objects,
      axis,
      origin,
      gap,
      aligned: Math.abs(a.across.dot(axis)),
      support: Math.abs(b.across.dot(axis)),
    }
  }
  const shared = g.two && canShare(g.kind)
  const axis = shared ? a.point.clone().sub(b.point) : a.across.clone()
  const gap = axis.length()
  if (gap < 0.001) axis.copy(a.across)
  axis.normalize()
  if (g.reverse) axis.negate()
  const q = new Quaternion().setFromUnitVectors(up, axis)
  q.multiply(new Quaternion().setFromAxisAngle(up, rad(g.roll)))
  const origin = a.point.clone().addScaledVector(axis, g.slide)
  const parts = new Parts(g.kind, xyz(origin), q, [g.size * g.width, g.size, g.size])
  shape(g, parts)
  return {
    objects: parts.objects,
    axis,
    origin,
    gap: shared ? gap : 0,
    aligned: Math.abs(a.across.dot(axis)),
    support: Math.abs(b.across.dot(axis)),
  }
}

export function furnishing(s: Seat) {
  const parts = new Parts(s.kind, s.pos, angles([s.yaw, 0, 0]))
  const h = s.height
  if (s.kind === '椅子') {
    parts.box('椅面', [0, h - 0.026, 0], 0.48, 0.052, 0.436)
    for (const k of [-1, 1]) {
      for (const f of [-1, 1]) parts.rod('椅腿', [k * 0.201, (h - 0.048) / 2, f * 0.171], h - 0.048, 0.021)
      parts.rod('椅背', [k * 0.201, h + 0.225, -0.197], 0.47, 0.021)
    }
    parts.box('靠背', [0, h + 0.37, -0.197], 0.438, 0.15, 0.032)
  } else if (s.kind === '台阶') {
    for (let i = 0; i < 3; i++) parts.box('踏面', [0, ((i + 1) * h) / 2, -i * 0.38], 1.38, (i + 1) * h, 0.38)
  } else parts.box(s.kind, [0, h / 2, 0], s.kind === '矮墙' ? 2.4 : 0.5, h, s.kind === '矮墙' ? 0.26 : 0.5)
  return parts.objects
}
