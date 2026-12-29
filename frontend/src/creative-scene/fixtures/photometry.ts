import { type Kit, opticOf } from './catalog.ts'
import { candela, horizontalCount, verticalCount, samplesPerLight } from './ies.ts'
import measured from './measured.gen.json' with { type: 'json' }

// The captured numbers are hundredths of a candela, in sixteen C planes.
// Keep the relative intensity of one head across all its accessories.
type Model = keyof typeof measured
export type Distribution = {
  readonly id: number
  readonly source: 'simulated' | 'measured' | 'imported'
  readonly reference: number
  readonly name: string
  // Multiplier of radiance after factoring out the projected area cosine.
  readonly lut: Float32Array
  readonly halfPeak: number
}
const profiles = new Map<string, Distribution>()
const files = new WeakMap<NonNullable<Kit['profile']>, Distribution>()
let serial = 0
const rad = Math.PI / 180
const vertical = Array.from({ length: 19 }, (_, i) => i * 5)
const horizontal = Array.from({ length: 17 }, (_, i) => i * 22.5)
function measuredWeb(key: Model) {
  const cd = measured[key].map((v) => v / 100)
  return { vertical, horizontal, cd: [...cd, ...cd.slice(0, 19)], label: key }
}
const powered = (beam: number) => Math.log(0.5) / Math.log(Math.cos((beam * rad) / 2))
function simulation(kit: Kit) {
  const m = opticOf(kit)!
  const cloth = kit.cloth ?? m.cloth[0] ?? 0
  const layers = (m.cloth[0] ?? 0) - cloth
  const width = Math.min(120, m.beam - layers * 18)
  const gain = m.gain * Math.pow(1.21, layers)
  const spread = powered(width)
  const grid = kit.grid ?? 0
  // Approximate fabric and honeycomb when no measured combination exists.
  // The grid blocks off-axis rays and loses some energy even on axis.
  const n = grid ? powered(grid) : 0
  return (angle: number) => {
    const c = Math.max(0, Math.cos(angle * rad))
    const shaped = kit.modifier === 'dish' && cloth === 0 ? 1 - 0.15 * Math.exp(-(angle * angle) / 81) : 1
    return gain * shaped * Math.pow(c, spread) * (grid ? (0.77 + grid * 0.0025) * Math.pow(c, n) : 1)
  }
}

export function distribution(kit: Kit): Distribution {
  const { modifier, profile } = kit
  const m = opticOf(kit)
  if (!m) throw Error('普通面光没有附件配光')
  const variant = modifier === 'nova_box' ? '_' + (kit.cloth ?? 1) : ''
  const key = modifier + variant + (kit.grid ? '_grid' : '')
  const source = profile ? 'imported' : m.profile ? 'measured' : 'simulated'
  const name =
    source === 'simulated' ? [modifier, kit.grid ?? 0, kit.cloth ?? m.cloth[0] ?? 0].join('/') : key
  const cached = profile ? files.get(profile) : profiles.get(name)
  if (cached) return cached
  const web = source === 'measured' ? measuredWeb(key as Model) : null
  const reference =
    profile?.peak_cd ?? (web ? measured[kit.head === 'nova' ? 'nova_diffuser' : 'storm_bare'][0] / 100 : 1)
  const simulate = simulation(kit)
  const lut = new Float32Array(samplesPerLight)
  const radial = new Float64Array(verticalCount)
  for (let t = 0; t < verticalCount; t++) {
    const cosine = Math.max(0.01, Math.cos(t * rad))
    const generic = simulate(t)
    for (let c = 0; c < horizontalCount; c++) {
      const i = c * verticalCount + t
      const value = profile ? profile.samples[i] / 65535 : web ? candela(web, t, c * 10) / reference : generic
      lut[i] = value / cosine
      if (c < horizontalCount - 1) radial[t] += value / (horizontalCount - 1)
    }
  }
  const threshold = Math.max(...radial) * 0.5
  let edge = 90
  while (edge > 0 && radial[edge] < threshold) edge--
  const result = {
    id: ++serial,
    source,
    reference,
    name,
    lut,
    halfPeak: Math.min(180, edge * 2),
  } satisfies Distribution
  if (profile) files.set(profile, result)
  else profiles.set(name, result)
  return result
}

// Relative intensity for the polar chart and acceptance measurements.
export function ordinate(d: Distribution, t: number, c = 0) {
  const angle = Math.max(0, Math.min(90, Math.round(t)))
  return d.lut[angle + Math.round((((c % 360) + 360) % 360) / 10) * verticalCount] * Math.cos(angle * rad)
}
