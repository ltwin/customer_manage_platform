import { aspectOf, fullFrame, verticalFov } from '../creative-scene/cameraOptics.ts'
import type { Lens as CameraLens } from '../shootpose/frame.ts'
export const ratios = ['2:3', '3:4', '4:5', '1:1', '3:2', '16:9', '9:16', '21:9']
export const viewpoints = ['高机位', '中机位', '低机位']
export const framings = ['大远景', '远景', '大景全身', '全身', '中景', '半身', '近景', '特写', '大特写']
export const tilts = ['保持水平', '荷兰角']

export type Lens = { focal_mm?: number; viewpoint?: string; tilt?: string }
export type Composition = Lens & { aspect?: string; framing?: string }

export function validFocal(mm?: number) {
  return mm === undefined || (Number.isInteger(mm) && mm >= 8 && mm <= 800)
}
export function lensLabel({ focal_mm, viewpoint, tilt }: Lens) {
  return [focal_mm != null ? focal_mm + 'mm' : '', viewpoint, tilt].filter(Boolean).join(' · ')
}
export function compositionLabel({ focal_mm, aspect, viewpoint, framing, tilt }: Composition) {
  return [focal_mm != null ? focal_mm + 'mm' : '', aspect, viewpoint, framing, tilt]
    .filter(Boolean)
    .join(' · ')
}
// The human-readable receipt is the source of truth, including cleared fields.
export function parseComposition(text: string): Composition | undefined {
  const c: Composition = {}
  if (!text) return c
  for (const token of text.split(' · ')) {
    if (/^\d+mm$/.test(token)) c.focal_mm = Number(token.slice(0, -2))
    else if (ratios.includes(token)) c.aspect = token
    else if (viewpoints.includes(token)) c.viewpoint = token
    else if (framings.includes(token)) c.framing = token
    else if (tilts.includes(token)) c.tilt = token
    else return
  }
  if (validFocal(c.focal_mm) && compositionLabel(c) === text) return c
}

export function referencePrompt(
  s: Composition & { prompt?: string; beat: string; mood: string; light?: string },
) {
  const body = s.prompt || [s.framing, s.beat, s.mood, s.light].filter(Boolean).join('。')
  const lens = [
    s.focal_mm && s.focal_mm + 'mm lens',
    s.viewpoint &&
      ({ 高机位: 'high angle', 中机位: 'eye-level angle', 低机位: 'low angle' } as Record<string, string>)[
        s.viewpoint
      ],
    s.tilt === '荷兰角' ? 'Dutch angle' : s.tilt === '保持水平' ? 'level horizon' : '',
  ]
    .filter(Boolean)
    .join(', ')
  return (lens ? lens + '. ' : '') + body.replace(/\b\d{1,2}:\d{1,2}\b/g, '').trim()
}

// Starting values for a new comparison scene, never overwrite a photographer's saved camera.
export function framingGuide(framing: string) {
  if (/大远景/.test(framing)) return [6, 0.92]
  if (/远景/.test(framing)) return [4.3, 0.92]
  if (/大景/.test(framing)) return [3.4, 0.92]
  if (/大特写/.test(framing)) return [0.28, 1.61]
  if (/特写/.test(framing)) return [0.5, 1.59]
  if (/近景|胸像/.test(framing)) return [0.78, 1.45]
  if (/半身/.test(framing)) return [1.12, 1.37]
  if (/中景/.test(framing)) return [1.55, 1.12]
  return [2.14, 0.92]
}

export function comparisonLens(
  s: Composition & { aspect: string; framing: string; camera?: string },
  base: CameraLens,
): CameraLens {
  const legacy = Number(s.camera?.match(/(\d+(?:\.\d+)?)\s*(?:mm|毫米)/i)?.[1] ?? base.mm)
  const mm = s.focal_mm ?? Math.min(200, Math.max(14, legacy))
  const [height, center] = framingGuide(s.framing)
  const fov = verticalFov(mm, fullFrame, aspectOf(s.aspect))
  const distance = Math.max(0.35, height / (2 * Math.tan((fov * Math.PI) / 360)))
  // A fixed pitch on a long lens can place the camera below the floor.
  const offset = s.viewpoint === '高机位' ? 1.1 : s.viewpoint === '低机位' ? 0.24 - center : 0
  const slope = Math.max(-0.42, Math.min(0.42, offset / distance))
  return {
    ...base,
    mm,
    aspect: s.aspect,
    target: [0, center, 0],
    distance,
    elevation: (Math.asin(slope) * 180) / Math.PI,
    roll: s.tilt === '荷兰角' ? 12 : 0,
  }
}
