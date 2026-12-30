import { faceArea, projected } from './projected.ts'
import { Box3, Color, Matrix4, Ray, Vector3 } from 'three'
import { worldOf } from '../state/world.ts'
import { shownIn } from '../objects/shadowBudget.ts'
import { lightDefaultsOf, emittingArea } from '../state/apply.ts'
import { roomLux } from '../world/exposure.ts'
import { cameraDefaults } from '../state/cameraDefaults.ts'
import type { SceneObject, EvaluatedScene } from '../api.ts'
import { aperture, fitted, gels, heads, kitLabel, type Kit } from './catalog.ts'
import {
  meterConstant,
  rated,
  stepOf,
  godox,
  isFlash,
  pulseEnergy,
  flashSource,
  withinSync,
  type Strobe,
} from './flash.ts'
import { distribution } from './photometry.ts'
import { verticalCount } from './ies.ts'

const luminance = (c: Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b
const clip01 = (n: number) => Math.max(0, Math.min(1, n))
export const apertureAt = (h: number, iso: number) => Math.sqrt((h * iso) / meterConstant)
export const readingAt = (f: number, iso: number) => (f * f * meterConstant) / iso
export const fLabel = (f: number) => (f > 0 ? 'f/' + f.toFixed(1) : '—')
export const stops = (n: number) =>
  Number.isFinite(n) ? (n > 0.05 ? '+' : '') + (Math.abs(n) < 0.05 ? 0 : n).toFixed(1) + ' 档' : '—'

// Match the precompensated C-plane lookup in the surface and ray shaders.
function profileAt(kit: Kit, direction: Vector3, x: Vector3, y: Vector3, cosine: number) {
  const table = distribution(kit).lut
  const theta = (Math.acos(clip01(cosine)) * 180) / Math.PI
  const phi = ((Math.atan2(-direction.dot(y), -direction.dot(x)) * 18) / Math.PI + 36) % 36
  const row = Math.floor(phi),
    col = Math.min(89, Math.floor(theta)),
    k = row * verticalCount + col
  const h = theta - col,
    v = phi - row
  const linear = (i: number) => table[i] * (1 - h) + table[i + 1] * h
  return linear(k) * (1 - v) + linear(k + verticalCount) * v
}

type Eval = Pick<EvaluatedScene, 'objects' | 'environment'>
// A low-cost central shadow test for the opaque boxes used in sets and
// flags. Arbitrary mesh shadows, bounce and haze are judged in the GI image.
function blockers(objects: SceneObject[], world: ReturnType<typeof worldOf>, shown: (id: string) => boolean) {
  return objects.flatMap((o) => {
    if (o.primitive?.builtin !== 'box@1' || !shown(o.id)) return []
    const p = o.primitive.params
    const x = Number(p?.width ?? 1) / 2,
      y = Number(p?.height ?? 1),
      z = Number(p?.depth ?? 1) / 2
    if (
      o.primitive.faces ||
      Object.values(o.material_slots ?? {}).some(
        (s) => Number(s.params?.transmission) > 0 || Number(s.params?.opacity) < 0.99,
      )
    )
      return []
    return [{ inv: world(o.id).invert(), box: new Box3(new Vector3(-x, 0, -z), new Vector3(x, y, z)) }]
  })
}
function blocked(p: Vector3, toLamp: Vector3, d: number, volumes: ReturnType<typeof blockers>) {
  for (const { box, inv } of volumes) {
    const local = p.clone().addScaledVector(toLamp, 0.002).applyMatrix4(inv)
    const end = p
      .clone()
      .addScaledVector(toLamp, d - 0.002)
      .applyMatrix4(inv)
    const ray = new Ray(local, end.clone().sub(local).normalize())
    const hit = ray.intersectBox(box, new Vector3())
    if (hit && hit.distanceToSquared(local) < end.distanceToSquared(local)) return true
  }
  return false
}

function single(o: SceneObject, m: Matrix4, p: Vector3, n: Vector3, volumes: ReturnType<typeof blockers>) {
  const l = { ...lightDefaultsOf(o.light!.type), ...o.light! }
  const dir = new Vector3().setFromMatrixPosition(m).sub(p)
  const distance = dir.length()
  const x = new Vector3().setFromMatrixColumn(m, 0)
  const y = new Vector3().setFromMatrixColumn(m, 1)
  const axis =
    l.type === 'area'
      ? new Vector3().crossVectors(x, y).normalize()
      : new Vector3(0, 0, 1).transformDirection(m)
  if (l.type === 'directional') dir.copy(axis)
  else dir.normalize()
  const back = dir.dot(axis)
  const facing = Math.max(0, n.dot(dir))
  const kit = fitted(l)
  const tint = new Color(l.color)
  if (kit?.gel) tint.multiply(new Color(gels[kit.gel][1]))
  const value = luminance(tint)
  const occ = l.cast_shadow && blocked(p, dir, l.type === 'directional' ? 1000 : distance, volumes)
  const scale = x.length() * y.length()
  let amount = 0
  if (l.intensity > 0 && !occ && (distance > 1e-6 || l.type === 'directional')) {
    if (l.type === 'area' && back > 0) {
      const face = aperture(l)
      const energy = rated(kit) ? pulseEnergy(kit) : l.intensity * emittingArea(l, 1)
      const density = kit ? energy / faceArea(face) : l.intensity
      const factor = projected(face, new Vector3().setFromMatrixPosition(m).sub(p), x, y, n)
      amount = factor * density * (kit ? profileAt(kit, dir, x.normalize(), y.normalize(), back) : 1)
    } else if (l.type === 'directional') amount = facing * l.intensity
    else if (l.type === 'point' || l.type === 'spot') {
      const fall = l.distance ? clip01(1 - (distance / l.distance) ** 4) ** 2 : 1
      const edge = Math.cos(l.angle)
      const t = clip01((back - edge) / Math.max(1e-9, Math.cos(l.angle * (1 - l.penumbra)) - edge))
      amount =
        ((facing * l.intensity * fall) / Math.max(0.01, distance ** l.decay)) *
        (l.type === 'spot' ? t * t * (3 - 2 * t) : 1)
    }
  }
  return {
    id: o.id,
    name: o.name,
    model: kit ? heads[kit.head] : '',
    modifier: kit ? kitLabel(kit) : '',
    distance: l.type === 'directional' ? null : distance,
    step: rated(kit) ? stepOf(kit) : null,
    flash: isFlash(kit),
    on: l.intensity > 0,
    source: rated(kit) ? flashSource(kit) : '场景估算',
    occluded: occ,
    scaled: Math.abs(scale - 1) > 0.001,
    amount: Math.max(0, amount * value),
  }
}

export function incident(scene: Eval, cameraId: string, point: Vector3, aimId?: string) {
  const cam = scene.objects.find((o) => o.id === cameraId)?.camera
  if (!cam) throw Error('需要当前摄影机')
  const { iso, shutter_s: t, f_stop: f, exposure_mode: mode } = { ...cameraDefaults, ...cam }
  const world = worldOf(scene.objects)
  const shown = shownIn(scene.objects)
  const aim = scene.objects.find((o) => o.id === aimId && shown(o.id) && o.light)
  const normal = new Vector3()
    .setFromMatrixPosition(world(aim?.id ?? cameraId))
    .sub(point)
    .normalize()
  if (normal.lengthSq() < 0.5) normal.set(0, 0, 1)
  const volumes = blockers(scene.objects, world, shown)
  const rows = scene.objects
    .filter((o) => o.light && shown(o.id))
    .map((o) => {
      const reading = single(o, world(o.id), point, normal, volumes)
      const h = reading.amount * (reading.flash ? 1 : t)
      return { ...reading, h, aperture: apertureAt(h, iso) }
    })
  const { ambient, sky } = scene.environment
  const fill =
    sky.kind === 'physical' || luminance(new Color(ambient.color)) === 0 ? 0 : roomLux(ambient.intensity)
  const room = fill * t
  const flash = rows.reduce((sum, r) => sum + (r.flash ? r.h : 0), 0)
  const continuous = rows.reduce((sum, r) => sum + (r.flash ? 0 : r.h), room)
  const total = flash + continuous
  const sync = !rows.some((r) => r.on && r.flash) || withinSync(t)
  const reason =
    mode !== 'photo'
      ? '请启用摄影曝光'
      : !sync
        ? '快门超过普通同步 1/200 秒'
        : sky.kind !== 'color'
          ? '外部天空未标定，仅列直射灯'
          : null
  const strongest = rows.filter((o) => o.h > 0).sort((a, b) => b.h - a.h)
  const ratio = strongest.length >= 2 ? Math.log2(strongest[0].h / strongest[1].h) : null
  return {
    point: point.toArray(),
    toward: aim?.id ?? cameraId,
    iso,
    seconds: t,
    f,
    rows,
    room,
    fill,
    continuous,
    flash,
    total,
    ratio,
    reason,
    sync,
    aperture: apertureAt(total, iso),
    share: total > 0 ? flash / total : 0,
    offset: total > 0 ? Math.log2(total / readingAt(f, iso)) : null,
  }
}
export type Meter = ReturnType<typeof incident>

// Solve for the selected light with all other incident contributions held
// fixed. Report unreachable levels instead of silently saturating the lamp.
export function solvePower(m: Meter, id: string, kit: Strobe, targetF = m.f) {
  if (m.reason) return { error: m.reason }
  const source = m.rows.find((o) => o.id === id)
  if (!source?.on) return { error: '先开启这盏灯' }
  const goal = readingAt(targetF, m.iso)
  const others = m.total - source.h
  if (others >= goal) return { error: '其余光已足，先压低其他光源' }
  if (source.h < 1e-9)
    return { error: source.occluded ? '灯光受挡，请调整灯位' : '受光不足，检查灯位或测光方向' }
  const step = stepOf(kit) + 3 * Math.log2((goal - others) / source.h)
  const min = godox[kit.head].min
  if (step > 0.00001) return { error: '全光仍不足，可移近或开大光圈' }
  if (step < min - 0.00001) return { error: '低于最小档，可拉远或收小光圈' }
  const next = Math.max(min, Math.min(0, Math.round(step)))
  const after = others + source.h * 2 ** ((next - stepOf(kit)) / 3)
  return { step: next, offset: Math.log2(after / goal) }
}

export type AmbientReference = { iso: number; seconds: number; f: number }
export function ambientLevel(m: Meter, ref: AmbientReference) {
  const { iso, seconds, f } = ref
  if (
    !Number.isFinite(iso + seconds + f) ||
    iso < 25 ||
    iso > 102400 ||
    seconds < 1 / 8000 ||
    seconds > 30 ||
    f < 0.5 ||
    f > 128
  )
    return { error: '请核对测光表的 ISO、快门与光圈' }
  if (m.reason && m.sync) return { error: m.reason }
  const requested = readingAt(f, iso) / seconds
  const held = (m.continuous - m.room) / m.seconds
  const fill = requested - held
  if (fill < -0.0001) return { error: '已有常亮灯超过目标照度，请先调暗或关闭常亮灯' }
  if (fill > roomLux(10) + 0.0001) return { error: '场馆填充上限为 10,000 lx，建议改用物理天空或场景灯具' }
  const level = Math.max(0, Math.min(10, fill / roomLux(1)))
  return { level, requested, held, offset: Math.log2((requested * m.seconds) / readingAt(m.f, m.iso)) }
}
