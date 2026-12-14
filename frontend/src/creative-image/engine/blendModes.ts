export type PixelBlendMode =
  | 'normal'
  | 'dissolve'
  | 'darken'
  | 'multiply'
  | 'color_burn'
  | 'linear_burn'
  | 'darker_color'
  | 'lighten'
  | 'screen'
  | 'color_dodge'
  | 'linear_dodge'
  | 'lighter_color'
  | 'overlay'
  | 'soft_light'
  | 'hard_light'
  | 'vivid_light'
  | 'linear_light'
  | 'pin_light'
  | 'hard_mix'
  | 'difference'
  | 'exclusion'
  | 'subtract'
  | 'divide'
  | 'hue'
  | 'saturation'
  | 'color'
  | 'luminosity'

export type BlendMode = PixelBlendMode | 'pass_through'

export type NeutralFillKind = 'gray50' | 'white' | 'black'

export type BlendModeMeta = {
  id: PixelBlendMode
  code: number
  label: string
  group: number
  dividerBefore?: boolean
  neutralFill?: {
    kind: NeutralFillKind
    label: string
    rgba: readonly [number, number, number, number]
  }
  specialFillOpacity?: boolean
}

const NEUTRAL_GRAY50 = { kind: 'gray50', label: '50% 灰', rgba: [128, 128, 128, 255] } as const
const NEUTRAL_WHITE = { kind: 'white', label: '白色', rgba: [255, 255, 255, 255] } as const
const NEUTRAL_BLACK = { kind: 'black', label: '黑色', rgba: [0, 0, 0, 255] } as const

export const PIXEL_BLEND_MODES: readonly BlendModeMeta[] = [
  { id: 'normal', code: 0, label: '正常', group: 0 },
  { id: 'dissolve', code: 1, label: '溶解', group: 0 },

  { id: 'darken', code: 2, label: '变暗', group: 1, dividerBefore: true, neutralFill: NEUTRAL_WHITE },
  { id: 'multiply', code: 3, label: '正片叠底', group: 1, neutralFill: NEUTRAL_WHITE },
  { id: 'color_burn', code: 4, label: '颜色加深', group: 1, neutralFill: NEUTRAL_WHITE, specialFillOpacity: true },
  { id: 'linear_burn', code: 5, label: '线性加深', group: 1, neutralFill: NEUTRAL_WHITE, specialFillOpacity: true },
  { id: 'darker_color', code: 6, label: '深色', group: 1 },

  { id: 'lighten', code: 7, label: '变亮', group: 2, dividerBefore: true, neutralFill: NEUTRAL_BLACK },
  { id: 'screen', code: 8, label: '滤色', group: 2, neutralFill: NEUTRAL_BLACK },
  { id: 'color_dodge', code: 9, label: '颜色减淡', group: 2, neutralFill: NEUTRAL_BLACK, specialFillOpacity: true },
  { id: 'linear_dodge', code: 10, label: '线性减淡（添加）', group: 2, neutralFill: NEUTRAL_BLACK, specialFillOpacity: true },
  { id: 'lighter_color', code: 11, label: '浅色', group: 2 },

  { id: 'overlay', code: 12, label: '叠加', group: 3, dividerBefore: true, neutralFill: NEUTRAL_GRAY50 },
  { id: 'soft_light', code: 13, label: '柔光', group: 3, neutralFill: NEUTRAL_GRAY50 },
  { id: 'hard_light', code: 14, label: '强光', group: 3, neutralFill: NEUTRAL_GRAY50 },
  { id: 'vivid_light', code: 15, label: '亮光', group: 3, neutralFill: NEUTRAL_GRAY50, specialFillOpacity: true },
  { id: 'linear_light', code: 16, label: '线性光', group: 3, neutralFill: NEUTRAL_GRAY50, specialFillOpacity: true },
  { id: 'pin_light', code: 17, label: '点光', group: 3, neutralFill: NEUTRAL_GRAY50 },
  { id: 'hard_mix', code: 18, label: '实色混合', group: 3, specialFillOpacity: true },

  { id: 'difference', code: 19, label: '差值', group: 4, dividerBefore: true, neutralFill: NEUTRAL_BLACK, specialFillOpacity: true },
  { id: 'exclusion', code: 20, label: '排除', group: 4, neutralFill: NEUTRAL_BLACK },
  { id: 'subtract', code: 21, label: '减去', group: 4, neutralFill: NEUTRAL_BLACK },
  { id: 'divide', code: 22, label: '划分', group: 4, neutralFill: NEUTRAL_WHITE },

  { id: 'hue', code: 23, label: '色相', group: 5, dividerBefore: true },
  { id: 'saturation', code: 24, label: '饱和度', group: 5 },
  { id: 'color', code: 25, label: '颜色', group: 5 },
  { id: 'luminosity', code: 26, label: '明度', group: 5 },
]

const META_BY_ID = new Map<string, BlendModeMeta>(PIXEL_BLEND_MODES.map((m) => [m.id, m]))

export function blendModeMeta(mode: string): BlendModeMeta | undefined {
  return META_BY_ID.get(mode)
}

export function blendModeCode(mode: string): number {
  return META_BY_ID.get(mode)?.code ?? 0
}

export function blendModeLabel(mode: string): string {
  if (mode === 'pass_through') return '穿透'
  return META_BY_ID.get(mode)?.label ?? mode
}

export function neutralFillForBlendMode(mode: string): BlendModeMeta['neutralFill'] | null {
  return META_BY_ID.get(mode)?.neutralFill ?? null
}

export const LAYER_COLOR_TAGS = [
  { id: 'none', label: '无色标', swatch: null },
  { id: 'red', label: '红', swatch: '#c7645c' },
  { id: 'orange', label: '橙', swatch: '#c98a4b' },
  { id: 'yellow', label: '黄', swatch: '#bfb054' },
  { id: 'green', label: '绿', swatch: '#64a67c' },
  { id: 'blue', label: '蓝', swatch: '#5f8fc2' },
  { id: 'gray', label: '灰', swatch: '#7e8188' },
] as const

export type LayerColorTag = (typeof LAYER_COLOR_TAGS)[number]['id']

export function colorTagSwatch(tag: string): string | null {
  return LAYER_COLOR_TAGS.find((t) => t.id === tag)?.swatch ?? null
}

/** Deterministic seed from layer ID so dissolve noise is invariant to pan/tile boundaries. */
export function dissolveSeedForLayer(layerID: string): number {
  let h = 2166136261 >>> 0
  for (let i = 0; i < layerID.length; i++) {
    h ^= layerID.charCodeAt(i)
    h = Math.imul(h, 16777619) >>> 0
  }
  return h >>> 0
}

/**
 * Clean-room CPU reference implementation matching composite.wgsl for
 * WebGL2 read-only preview fallback and unit tests.
 */
export function blendRgbCpu(
  b: readonly [number, number, number],
  s: readonly [number, number, number],
  mode: number,
): [number, number, number] {
  const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v)
  const lum = (v: readonly [number, number, number]) => v[0] * 0.3 + v[1] * 0.59 + v[2] * 0.11
  const lo = (v: readonly [number, number, number]) => Math.min(v[0], v[1], v[2])
  const hi = (v: readonly [number, number, number]) => Math.max(v[0], v[1], v[2])
  const sat = (v: readonly [number, number, number]) => hi(v) - lo(v)
  const setSat = (v: readonly [number, number, number], sv: number): [number, number, number] => {
    const l = lo(v)
    const d = Math.max(sat(v), 1e-6)
    return [(v[0] - l) * sv / d, (v[1] - l) * sv / d, (v[2] - l) * sv / d]
  }
  const setLum = (v: readonly [number, number, number], lv: number): [number, number, number] => {
    const d = lv - lum(v)
    let r = v[0] + d
    let g = v[1] + d
    let bl = v[2] + d
    const n = Math.min(r, g, bl)
    const x = Math.max(r, g, bl)
    if (n < 0) {
      const f = lv / Math.max(lv - n, 1e-6)
      r = lv + (r - lv) * f
      g = lv + (g - lv) * f
      bl = lv + (bl - lv) * f
    }
    if (x > 1) {
      const f = (1 - lv) / Math.max(x - lv, 1e-6)
      r = lv + (r - lv) * f
      g = lv + (g - lv) * f
      bl = lv + (bl - lv) * f
    }
    return [r, g, bl]
  }
  const dodgeC = (bc: number, sc: number) =>
    bc <= 0 ? 0 : sc >= 1 ? 1 : Math.min(1, bc / Math.max(1e-6, 1 - sc))
  const hardC = (bc: number, sc: number) =>
    sc <= 0.5 ? 2 * bc * sc : 1 - 2 * (1 - bc) * (1 - sc)
  const softC = (bc: number, sc: number) => {
    if (sc <= 0.5) return bc - (1 - 2 * sc) * bc * (1 - bc)
    const d = bc <= 0.25 ? ((16 * bc - 12) * bc + 4) * bc : Math.sqrt(bc)
    return bc + (2 * sc - 1) * (d - bc)
  }
  const vividC = (bc: number, sc: number) =>
    sc < 0.5 ? 1 - dodgeC(1 - bc, 1 - 2 * sc) : dodgeC(bc, 2 * sc - 1)
  const ch = (fn: (bc: number, sc: number) => number): [number, number, number] => [
    fn(b[0], s[0]),
    fn(b[1], s[1]),
    fn(b[2], s[2]),
  ]

  switch (mode) {
    case 2: return ch((bc, sc) => Math.min(bc, sc))
    case 3: return ch((bc, sc) => bc * sc)
    case 4: return ch((bc, sc) => 1 - dodgeC(1 - bc, 1 - sc))
    case 5: return ch((bc, sc) => Math.max(0, bc + sc - 1))
    case 6: return s[0] + s[1] + s[2] < b[0] + b[1] + b[2] ? [s[0], s[1], s[2]] : [b[0], b[1], b[2]]
    case 7: return ch((bc, sc) => Math.max(bc, sc))
    case 8: return ch((bc, sc) => 1 - (1 - bc) * (1 - sc))
    case 9: return ch(dodgeC)
    case 10: return ch((bc, sc) => Math.min(1, bc + sc))
    case 11: return s[0] + s[1] + s[2] > b[0] + b[1] + b[2] ? [s[0], s[1], s[2]] : [b[0], b[1], b[2]]
    case 12: return ch((bc, sc) => hardC(sc, bc))
    case 13: return ch(softC)
    case 14: return ch(hardC)
    case 15: return ch(vividC)
    case 16: return ch((bc, sc) => clamp01(bc + 2 * sc - 1))
    case 17: return ch((bc, sc) => (sc < 0.5 ? Math.min(bc, 2 * sc) : Math.max(bc, 2 * sc - 1)))
    case 18: return ch((bc, sc) => (vividC(bc, sc) >= 0.5 ? 1 : 0))
    case 19: return ch((bc, sc) => Math.abs(bc - sc))
    case 20: return ch((bc, sc) => bc + sc - 2 * bc * sc)
    case 21: return ch((bc, sc) => Math.max(0, bc - sc))
    case 22: return ch((bc, sc) => (sc === 0 ? 1 : Math.min(1, bc / Math.max(sc, 1e-6))))
    case 23: return setLum(setSat(s, sat(b)), lum(b))
    case 24: return setLum(setSat(b, sat(s)), lum(b))
    case 25: return setLum(s, lum(b))
    case 26: return setLum(b, lum(s))
    default: return [s[0], s[1], s[2]]
  }
}
