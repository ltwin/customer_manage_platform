import type { Board, Plan, Shot } from '../shootdemo/data.ts'
import { atMarker } from '../shootdemo/data.ts'
import { risksOf } from './plan.ts'
import { sourceKey, type Sources } from './sources.ts'

export type SuggestionField = 'cue' | 'light' | 'practical'
export type SuggestionAction = 'previs' | 'field' | 'order'

export type Suggestion = {
  id: string
  shotId?: string
  tone: 'warn' | 'danger'
  text: string
  /** An editable starting point for one shot field; the photographer rewrites it before applying. */
  draft?: { field: SuggestionField; label: string; text: string }
  /** Where to go when the next step is a view rather than a text field. */
  action?: { kind: SuggestionAction; label: string }
}

function factsOf(shot: Shot, sources: Sources) {
  return shot.facts ?? atMarker(sources[sourceKey(shot)], shot.marker)?.facts
}

function suggestionOf(
  risk: { id: string; text: string; tone: 'warn' | 'danger'; shot?: string },
  plan: Plan,
  sources: Sources,
): Suggestion | null {
  const suffix = risk.id.slice(risk.id.lastIndexOf(':') + 1)
  if (suffix === 'repeat') {
    const ids = risk.id.split(':')
    const second = plan.shots.find((s) => s.id === ids[1])
    return {
      id: risk.id,
      shotId: second?.id,
      tone: risk.tone,
      text: risk.text,
      action: { kind: 'previs', label: '换机位' },
    }
  }
  if (suffix === 'time') {
    return { id: risk.id, tone: risk.tone, text: risk.text, action: { kind: 'order', label: '看现场顺序' } }
  }
  const shot = plan.shots.find((s) => s.id === risk.shot)
  if (!shot) return { id: risk.id, tone: risk.tone, text: risk.text }
  const base = { id: risk.id, shotId: shot.id, tone: risk.tone, text: risk.text }
  switch (suffix) {
    case 'cue':
      return {
        ...base,
        draft: { field: 'cue', label: '口令草稿', text: '先站定，看向镜头，数到三再动。' },
      }
    case 'light': {
      const lamps = factsOf(shot, sources)?.lamps ?? []
      const text = lamps.length
        ? `${lamps.map((l) => l.name || '灯').join('、')}，按预演灯位摆灯`
        : '自然光，人物面向光源，暗部用白板补光'
      return { ...base, draft: { field: 'light', label: '用光草稿', text } }
    }
    case 'props': {
      const props = factsOf(shot, sources)?.props ?? []
      return {
        ...base,
        draft: { field: 'practical', label: '依赖草稿', text: `现场确认实物：${props.join('、')}` },
      }
    }
    case 'picture':
      return { ...base, action: { kind: 'previs', label: '去搭画面' } }
    case 'distance':
      return { ...base, action: { kind: 'previs', label: '调机位' } }
    case 'performer':
      return { ...base, action: { kind: 'field', label: '看现场单' } }
    default:
      return base
  }
}

/** Photography-director suggestions derived from the plan itself; nothing is sent anywhere. */
export function suggestionsOf(plan: Plan, sources: Sources, board: Board, onlyShot?: string): Suggestion[] {
  return risksOf(plan, sources, board)
    .map((risk) => suggestionOf(risk, plan, sources))
    .filter((s): s is Suggestion => !!s)
    .filter((s) => !onlyShot || s.shotId === onlyShot)
}
