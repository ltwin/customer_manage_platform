import type { Kit } from './catalog.ts'

export type ImportedProfile = NonNullable<Kit['profile']>
export type Web = { label: string; vertical: number[]; horizontal: number[]; cd: number[] }
export const verticalCount = 91,
  horizontalCount = 37
export const samplesPerLight = verticalCount * horizontalCount
export const maxIesBytes = 4 * 1024 * 1024

// LM-63, Type C. A single-sided area emitter uses the forward half-web.
// Unsupported tilt tables and photometric frames must not become a bare light.
export function readIes(text: string, name = '本地 IES'): Web {
  if (text.length > maxIesBytes) throw Error('IES 文件超过 4 MB')
  const tilt = /^\s*TILT\s*=\s*([^\r\n]+)$/im.exec(text)
  if (!tilt) throw Error('没有找到 IES 的 TILT 声明')
  if (tilt[1].trim().toUpperCase() !== 'NONE') throw Error('此版本仅支持 TILT=NONE，不读取外部倾角表')
  const header = text.slice(0, tilt.index)
  const label =
    Array.from(
      (/^\s*\[LUMCAT\][ \t]*([^\r\n]+)/im.exec(header)?.[1].trim() || name).replace(/\p{Cc}/gu, ' ').trim(),
    )
      .slice(0, 80)
      .join('') || '本地 IES'
  const values = text
    .slice(tilt.index + tilt[0].length)
    .trim()
    .split(/[\s,]+/)
    .map((n) => (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(n) ? Number(n) : NaN))
  const [lamps, , mult, v, h, type, units] = values
  if (
    values.length < 13 ||
    !values.every(Number.isFinite) ||
    ![lamps, v, h].every(Number.isSafeInteger) ||
    lamps < 1 ||
    v < 2 ||
    h < 1 ||
    mult <= 0 ||
    (units !== 1 && units !== 2) ||
    values.length !== 13 + v + h + v * h
  )
    throw Error('IES 表头、角度或光强数量不正确')
  if (type !== 1) throw Error('只支持 C 型灯具配光')
  const vertical = values.slice(13, 13 + v),
    horizontal = values.slice(13 + v, 13 + v + h)
  const ordered = (a: number[]) => a.every((n, i) => !i || n > a[i - 1])
  const end = horizontal[h - 1]
  if (
    !ordered(vertical) ||
    !ordered(horizontal) ||
    vertical[0] !== 0 ||
    ![90, 180].includes(vertical[v - 1]) ||
    !((horizontal[0] === 0 && [0, 90, 180, 360].includes(end)) || (horizontal[0] === 90 && end === 270))
  )
    throw Error('IES 需有向前发光的完整、递增 C 型角度表')
  const cd = values.slice(13 + v + h).map((x) => x * mult)
  if (cd.some((n) => n < 0 || n > 1e10)) throw Error('光强须为有效的非负坎德拉值')
  return { vertical, horizontal, cd, label }
}

function lower(a: number[], x: number) {
  let lo = 0,
    hi = a.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >>> 1
    if (a[mid] > x) hi = mid
    else lo = mid
  }
  return lo
}
const mix = (a: number, b: number, t: number) => a + (b - a) * t

// θ from local −Z, C0 toward +X, C90 toward +Y. Close C360 on C0.
// Reflect half/quadrant webs before bilinear interpolation on nonuniform axes.
export function candela(w: Web, theta: number, phi: number) {
  const { horizontal: h, vertical: v, cd } = w
  if (theta < 0 || theta > v[v.length - 1]) return 0
  let c = ((phi % 360) + 360) % 360
  const end = h[h.length - 1]
  if (h[0] === 90) c = c < 90 ? 180 - c : c > 270 ? 540 - c : c
  else if (end <= 180) {
    c = Math.min(c, 360 - c)
    if (end === 90) c = Math.min(c, 180 - c)
  }
  const i = lower(v, theta),
    t = (theta - v[i]) / (v[i + 1] - v[i])
  const at = (p: number) => mix(cd[p * v.length + i], cd[p * v.length + i + 1], t)
  if (h.length === 1) return at(0)
  const j = lower(h, c)
  return mix(at(j), at(end === 360 && j === h.length - 2 ? 0 : j + 1), (c - h[j]) / (h[j + 1] - h[j]))
}

export function importIes(text: string, name?: string): ImportedProfile {
  const w = readIes(text, name)
  const values = Array.from({ length: samplesPerLight }, (_, i) =>
    candela(w, i % verticalCount, Math.floor(i / verticalCount) * 10),
  )
  const peak_cd = Math.max(...values)
  if (!(peak_cd > 0)) throw Error('此前半球没有可采样的光强')
  return { label: w.label, peak_cd, samples: values.map((x) => Math.round((65535 * x) / peak_cd)) }
}
