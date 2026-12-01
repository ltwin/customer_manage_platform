// What the editor calls each pose key: the standard bones in Chinese, a
// node:<index> key as 「节点 N」.

const torso: Record<string, string> = {
  hips: "骨盆",
  spine: "脊柱",
  chest: "胸",
  upperChest: "上胸",
  neck: "颈",
  head: "头",
  leftEye: "左眼",
  rightEye: "右眼",
  jaw: "下颌",
};

const limbs: Record<string, string> = {
  UpperLeg: "大腿",
  LowerLeg: "小腿",
  Foot: "脚",
  Toes: "脚趾",
  Shoulder: "肩",
  UpperArm: "上臂",
  LowerArm: "前臂",
  Hand: "手",
};

const fingers: Record<string, string> = {
  Thumb: "拇指",
  Index: "食指",
  Middle: "中指",
  Ring: "无名指",
  Little: "小指",
};

const joints: Record<string, string> = {
  Metacarpal: "掌骨",
  Proximal: "近节",
  Intermediate: "中节",
  Distal: "远节",
};

/** The Chinese name of a pose key, for example 「左上臂」, 「右食指近节」 or 「节点 12」. */
export function boneName(key: string): string {
  if (torso[key]) return torso[key];
  if (key.startsWith("node:")) return `节点 ${key.slice(5)}`;
  const m = /^(left|right)([A-Z][a-z]+)([A-Z][a-z]+)?$/.exec(key);
  if (!m) return key;
  const side = m[1] === "left" ? "左" : "右";
  const [, , part, joint] = m;
  if (!joint) return limbs[part] ? side + limbs[part] : key;
  // UpperArm, LowerLeg: one limb in two words.
  if (limbs[part + joint]) return side + limbs[part + joint];
  return fingers[part] && joints[joint]
    ? side + fingers[part] + joints[joint]
    : key;
}

/** Coarse body coverage for a thumbnail crop and the shelf's local-pose badge. */
export function poseBodyChain(key: string): string {
  if (/^(head|neck|jaw|leftEye|rightEye)$/.test(key)) return 'head'
  const side = /^(left|right)(.*)$/.exec(key)
  if (!side) return 'torso'
  return side[1] + (/(Leg|Foot|Toes)$/.test(side[2]) ? 'Leg' : 'Arm')
}
