import type { Marker } from '../creative-scene/api.ts'

export function family(markers: Marker[], id: string) {
  return markers.find((m) => m.id === id)?.variant_of || id
}
export function primaryShots(markers: Marker[], selected?: Marker) {
  const rows = markers.filter((m) => !m.variant_of)
  // Make a chosen alternate the representative of its original, not an
  // extra narrative beat. An orphan stays a visible separate choice.
  return selected?.variant_of ? rows.map((m) => (m.id === selected.variant_of ? selected : m)) : rows
}
export function variantLabel(markers: Marker[], m: Marker) {
  if (!m.variant_of) return ''
  const index = primaryShots(markers).findIndex((item) => item.id === m.variant_of)
  const title = m.variant_kind === 'camera' ? '机位' : m.variant_kind === 'pose' ? '动作' : '试灯'
  return (index < 0 ? '原镜已移除' : String(index + 1).padStart(2, '0')) + ' · ' + title + '备选'
}
