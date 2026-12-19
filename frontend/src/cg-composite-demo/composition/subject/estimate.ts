import type { Plan, Pin, Tool } from './contract.ts'
import { readSilhouette, type Silhouette } from './field.ts'
import type { SubjectReport } from './requests.ts'

const two = (n: number) => Math.round(n * 100) / 100

// Local maxima of the interior distance identify narrower lobes without any
// anatomy or material assumptions. Suppress candidates contained in a larger
// disc. A single view supplies no evidence for a signed depth offset.
export function suggestPins(mask: Silhouette, protectedPins: Pin[] = []): Pin[] {
  const { width: w, height: h, distance: d, radius } = mask
  const peaks: { x: number; y: number; r: number }[] = []
  const side = Math.max(w, h)
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x,
        r = d[i]
      if (r < Math.max(1.4, radius * 0.12)) continue
      if (
        d[i - w] > r ||
        d[i + w] > r ||
        d[i - 1] > r ||
        d[i + 1] > r ||
        d[i - w - 1] > r ||
        d[i + w - 1] > r ||
        d[i - w + 1] > r ||
        d[i + w + 1] > r
      )
        continue
      peaks.push({ x: x + 0.5, y: y + 0.5, r })
    }
  const anchors: typeof peaks = protectedPins.map((p) => ({ x: p.x * w, y: p.y * h, r: p.radius * side }))
  const pins: Pin[] = []
  for (const p of peaks.sort((a, b) => b.r - a.r)) {
    if (
      anchors.some((q) => Math.hypot(q.x - p.x, q.y - p.y) < Math.max(side * 0.12, q.r * 0.86 + p.r * 0.32))
    )
      continue
    anchors.push(p)
    const ratio = p.r / radius
    if (ratio > 0.82) continue
    // Reduce the default round profile at small inscribed discs. Detached
    // features get their own local control, never a bridge across a hole.
    pins.push({
      x: two(p.x / w),
      y: two(p.y / h),
      radius: two(Math.max(0.075, Math.min(0.31, (p.r * 2.35) / side))),
      depth: two(Math.max(0.4, Math.sqrt(ratio / (2 - ratio)))),
      shift: 0,
    })
    if (pins.length === 5) break
  }
  return pins
}

type SubjectLight = SubjectReport['context']['subjects'][number]['lights'][number]
export function chooseLamp(lights: SubjectLight[]) {
  let score = 0,
    selected: SubjectLight | undefined
  for (const light of lights) {
    const [x, y, z] = light.direction
    if (light.energy <= 0 || z < -0.45) continue
    // Prefer a lateral fill from above, avoid illuminating from behind.
    const value =
      Math.min(1, light.energy) * (0.12 + 0.61 * Math.abs(x) + 0.2 * Math.max(0, y) + 0.27 * Math.max(0, z))
    if (value > score) {
      selected = light
      score = value
    }
  }
  return selected
}
export type DraftOptions = { volume: boolean; relight: boolean }
export function localPlan(report: SubjectReport, options: DraftOptions): Plan {
  const tools: Tool[] = [],
    hints = new Set<string>()
  for (const [i, data] of report.context.subjects.entries()) {
    const subject = data.id
    const entry = report.scope.subjects[i].entry
    const image = entry.image!
    const mesh = data.shadow === 'mesh'
    if (options.volume && mesh) hints.add('保留已采用的模型代理。可在模型页对照局部轮廓和自身遮光。')
    if (options.volume && !mesh) {
      const pins = suggestPins(readSilhouette(image.pixels), data.shape?.pins)
      const depth = data.shape?.depth ?? data.estimatedDepth
      const roundness = data.shape?.roundness ?? (data.solidRatio > 0.84 ? 0.67 : 0.92)
      tools.push({ name: 'fit_volume', args: { subject, depth, roundness, pins } })
      if (data.solidRatio > 0.985) hints.add('轮廓接近整张矩形，建议先修蒙版。')
      if (!data.flags.cast) hints.add('保留了关闭投影的设置。')
      else if (!report.context.receivers.length) hints.add('尚无接影面，添加地面后可检查影子。')
      if (data.placement === 'plate' && data.flags.cast) {
        for (const surface of report.context.receivers) {
          if (surface.kind === 'ground@1' && !surface.visible && !data.skipReceivers?.includes(surface.id)) {
            tools.push({ name: 'set_receiver', args: { subject, receiver: surface.id, cast: false } })
            hints.add('原位素材建议跳过已有地面影。')
          }
        }
      }
    }
    if (options.relight) {
      const linked = data.lights.some((l) => l.lit && l.energy > 0)
      if (data.normal === 'flat' && !mesh)
        tools.push({ name: 'set_normals', args: { subject, source: data.hasMap ? 'map' : 'silhouette' } })
      if (!linked) {
        const lamp = chooseLamp(data.lights)
        if (lamp) {
          const weight = two(Math.min(1.4, Math.max(0.03, 1.1 / lamp.energy)))
          tools.push({ name: 'set_light', args: { subject, light: lamp.id, lit: true, weight } })
        } else hints.add('没有找到朝向合适的灯，请手动布光。')
      } else hints.add('沿用已关联的灯。')
      if (data.muted || data.gain === 0) hints.add('保留了原光保护，恢复补光后才能看到效果。')
    }
  }
  if (tools.some((tool) => tool.name === 'fit_volume')) hints.add('厚度由轮廓宽窄估计，前后位置需侧视核对。')
  if (!tools.length && !hints.size) hints.add('当前设置可继续使用。')
  return { tools, note: [...hints].join('') }
}
