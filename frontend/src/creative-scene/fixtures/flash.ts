import { Color, Vector3 } from 'three'
import { faceArea, projected } from './projected.ts'
import { optics, gels, opticOf, type Kit } from './catalog.ts'
import { distribution, ordinate } from './photometry.ts'

// ISO 100, guide numbers in metres. The ceilings are whole thirds, relative
// to 1/1. A bare tube, a softbox or a grid has no published guide number.
export const godox = {
  ad200: { ws: 200, min: -21, gn: 60 },
  ad400pro: { ws: 400, min: -24, gn: 72 },
} as const
export type Model = keyof typeof godox
export type Strobe = Kit & { head: Model }
export const rated = (kit?: Kit): kit is Strobe => kit?.head === 'ad200' || kit?.head === 'ad400pro'
export const isFlash = (kit?: Kit) => kit?.head === 'flash' || rated(kit)
export function starterFlash(rim: boolean): Strobe {
  return rim
    ? { head: 'ad200', modifier: 'strip', grid: 40, flash_thirds: -17 }
    : { head: 'ad400pro', modifier: 'octa', flash_thirds: -15 }
}
// The legacy ambient camera's 1/4000 s default did not control exposure
// indoors. Give that placeholder a usable sync speed on first opt-in only.
export function photoMode(camera: { exposure_mode?: string; shutter_s?: number }, physical = false) {
  const legacy = !physical && (!camera.exposure_mode || camera.exposure_mode === 'ambient')
  return {
    exposure_mode: 'photo' as const,
    ...(legacy && (camera.shutter_s ?? 1 / 4000) === 1 / 4000 ? { shutter_s: 1 / 160 } : {}),
  }
}
export const syncSpeed = 200
export const withinSync = (seconds: number, limit = syncSpeed) => seconds >= 1 / limit - 1e-10
export const stepOf = (kit: Strobe) => kit.flash_thirds ?? -15
export const scaleAt = (step: number) => 2 ** (step / 3)
export function powerLabel(step: number) {
  const whole = Math.floor(step / 3)
  return '1/' + 2 ** -whole + ['', ' +⅓', ' +⅔'][step - 3 * whole]
}
// Incident meters commonly show a nominal f-number and an extra 0..9
// tenths of a stop. f/4 +3 is 4 × 2^(0.3/2), not f/4.3.
export function apertureInput(text: string) {
  const m = /^(?:f\/)?([0-9]+(?:[.][0-9]+)?)(?:\s*\+\s*([0-9]))?$/i.exec(text.trim())
  if (!m) return null
  const value = Number(m[1]) * 2 ** (Number(m[2] ?? 0) / 20)
  return value >= 0.5 && value <= 128 ? value : null
}
export function referenceGN(kit: Strobe) {
  return kit.modifier === 'h200' ? 52 : godox[kit.head].gn
}
export function setupKey(kit: Kit) {
  return [
    kit.head,
    kit.modifier,
    kit.grid ?? 0,
    kit.cloth ?? opticOf(kit)?.cloth[0] ?? 0,
    kit.gel ?? 'clear',
  ].join('/')
}
export function matchingCalibration(kit: Kit) {
  if (!kit.calibration || kit.calibration.setup === setupKey(kit)) return kit
  const { calibration: _, ...rest } = kit
  return rest
}
export function flashSource(kit: Strobe) {
  if (kit.calibration && kit.calibration.setup === setupKey(kit)) return '个人校准 · 单点'
  return (kit.modifier === 'h200' || kit.modifier === 'reflector') &&
    !kit.grid &&
    (!kit.gel || kit.gel === 'clear')
    ? '标称 GN' + referenceGN(kit) + ' · 估算'
    : '附件配光估算'
}
// GN² = H * ISO / C at one metre in the point-source limit. The original
// web contains the optical gain. Divide out the reference ONCE, leaving
// it to the same distribution sampled in rasterisation, trace and meter.
export const meterConstant = 250
export function pulseEnergy(kit: Strobe) {
  const c = kit.calibration
  if (c && c.setup === setupKey(kit)) {
    const face = opticOf(kit)!
    const cosArea = projected(
      face,
      new Vector3(0, 0, c.distance_m),
      new Vector3(1, 0, 0),
      new Vector3(0, 1, 0),
      new Vector3(0, 0, 1),
    )
    const rgb = new Color(gels[kit.gel ?? 'clear'][1])
    const tint = 0.2126 * rgb.r + 0.7152 * rgb.g + 0.0722 * rgb.b
    const reference = ordinate(distribution(kit), 0) * tint * cosArea
    const h = (c.f_stop ** 2 * meterConstant) / c.iso
    return (h * faceArea(face) * scaleAt(stepOf(kit) - c.flash_thirds)) / reference
  }
  const reference = kit.modifier === 'h200' ? optics.h200.gain : optics.reflector.gain
  return (((referenceGN(kit) ** 2 * meterConstant) / 100) * scaleAt(stepOf(kit))) / reference
}
export function axialEnergy(kit: Strobe) {
  return pulseEnergy(kit) * ordinate(distribution(kit), 0)
}
