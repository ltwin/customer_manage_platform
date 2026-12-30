import type { SceneObject } from '../api.ts'
import catalog from './optics.gen.json' with { type: 'json' }

export type AreaSpec = NonNullable<SceneObject['light']>
export type Kit = NonNullable<AreaSpec['fixture']>
export type Modifier = Exclude<Kit['modifier'], 'none'>
export type Optic = (typeof catalog)[Modifier]
export const optics = catalog
export const modifiers = Object.keys(optics) as Modifier[]
export const plain: Kit = { head: 'none', modifier: 'none' }
export const heads = {
  none: '普通面光源',
  studio: '常亮灯',
  flash: '闪光灯',
  ad200: '神牛 AD200',
  ad400pro: '神牛 AD400Pro',
  storm80c: 'STORM 80c',
  nova: 'NOVA II 1×1',
  custom: '自定义 IES',
} as const
export const gels = {
  clear: ['无', '#ffffff'],
  red: ['红', '#ff3f36'],
  blue: ['蓝', '#396cff'],
  cyan: ['青', '#52f4ff'],
  amber: ['琥珀', '#ffad59'],
  pink: ['粉', '#ff71ae'],
} as const
export function opticOf(kit?: Kit) {
  return kit && kit.modifier !== 'none' ? optics[kit.modifier] : undefined
}
export function fitted(light?: AreaSpec) {
  return light?.type === 'area' && opticOf(light.fixture) ? light.fixture : undefined
}
export function kitFor(modifier: Exclude<Modifier, 'custom'>, from?: Kit): Kit {
  if (modifier === from?.modifier) return { ...from }
  const m = optics[modifier]
  const head = from && (m.heads as string[]).includes(from.head) ? from.head : (m.heads[0] as Kit['head'])
  return {
    head,
    modifier,
    ...(head === from?.head && from?.flash_thirds != null ? { flash_thirds: from.flash_thirds } : {}),
    ...(from?.gel ? { gel: from.gel } : {}),
  }
}
export function studioLamp(fixture?: Kit): AreaSpec {
  return {
    type: 'area',
    shape: 'rectangle',
    width: 1,
    height: 1,
    fixture,
    intensity: 18,
    color: '#ffffff',
    cast_shadow: true,
  }
}
export function modifierName(head: Kit['head'], modifier: Modifier) {
  if (head === 'ad200' && modifier === 'reflector') return 'AD-S2 标准罩'
  if (head === 'ad400pro' && modifier === 'reflector') return '高效标准罩'
  if (head === 'ad200' && modifier === 'bare') return '裸管 H200J'
  if ((head === 'ad200' || head === 'ad400pro') && modifier === 'octa') return '八角柔光箱 90 cm'
  return optics[modifier].label
}
export function kitLabel(kit: Kit) {
  const m = opticOf(kit)
  if (!m) return heads.none
  return [
    kit.profile?.label ?? (kit.modifier === 'none' ? m.label : modifierName(kit.head, kit.modifier)),
    kit.grid
      ? kit.grid === 1
        ? '配套栅格'
        : kit.grid + (kit.modifier === 'dish' || kit.modifier === 'reflector' ? '° 蜂巢' : '° 栅格')
      : '',
    kit.gel && kit.gel !== 'clear' ? gels[kit.gel][0] + '色片' : '',
  ]
    .filter(Boolean)
    .join(' · ')
}
export function aperture(l: AreaSpec) {
  const m = opticOf(fitted(l))
  return {
    width: m?.width ?? l.width ?? 0.25,
    height: m?.height ?? l.height ?? 0.25,
    shape: m?.shape ?? l.shape ?? 'rectangle',
  }
}
export function dimensions(w: number, h: number) {
  const x = Math.round(w * 1000) / 10,
    y = Math.round(h * 1000) / 10
  return (x === y ? String(x) : x + ' × ' + y) + ' cm'
}
