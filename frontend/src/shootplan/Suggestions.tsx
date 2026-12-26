import { useState } from 'react'
import { Check, Sparkles, X } from 'lucide-react'
import type { Shot } from '../shootdemo/data.ts'
import type { Suggestion, SuggestionAction, SuggestionField } from './suggestions.ts'
import { Button, Chip, cx } from './ui/components.tsx'

type Props = {
  suggestions: Suggestion[]
  onApply: (shotId: string, patch: Partial<Shot>) => void
  onAction: (kind: SuggestionAction, shotId?: string) => void
  onAsk?: () => void
  limit?: number
  empty?: string
}

/**
 * Assistant suggestions beside the plan. Each one can be rewritten before it
 * is applied, dismissed, or handed to the assistant; none of them blocks the
 * photographer's own edits.
 */
export function SuggestionList({ suggestions, onApply, onAction, onAsk, limit = 4, empty }: Props) {
  const [dismissed, setDismissed] = useState<Set<string>>(() => new Set())
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const visible = suggestions.filter((s) => !dismissed.has(s.id)).slice(0, limit)
  const dismiss = (id: string) => setDismissed((old) => new Set(old).add(id))
  if (!visible.length)
    return (
      <>
        <p className="sp-hint">{empty ?? '目前没有需要改的地方。'}</p>
        {onAsk && (
          <Button size="sm" variant="ghost" icon={<Sparkles size={14} />} onClick={onAsk}>
            让助手全程策划
          </Button>
        )}
      </>
    )
  return (
    <>
      <ul className="sp-suggest" aria-label="助手建议">
        {visible.map((s) => {
          const draft = s.draft && s.shotId ? (drafts[s.id] ?? s.draft.text) : ''
          return (
            <li key={s.id} className={cx('sp-suggest__item', s.tone === 'danger' && 'is-danger')}>
              <div className="sp-suggest__head">
                <Chip tone={s.tone === 'danger' ? 'danger' : 'warn'}>{s.tone === 'danger' ? '风险' : '建议'}</Chip>
                <span>{s.text}</span>
                <button
                  type="button"
                  className="sp-suggest__dismiss"
                  aria-label={'忽略建议：' + s.text}
                  title="忽略这条建议"
                  onClick={() => dismiss(s.id)}
                >
                  <X size={13} />
                </button>
              </div>
              {s.draft && s.shotId && (
                <div className="sp-suggest__draft">
                  <input
                    className="sp-input"
                    aria-label={s.draft.label}
                    value={draft}
                    onChange={(e) => setDrafts((old) => ({ ...old, [s.id]: e.target.value }))}
                  />
                  <Button
                    size="sm"
                    icon={<Check size={14} />}
                    disabled={!draft.trim()}
                    onClick={() => {
                      onApply(s.shotId!, { [s.draft!.field]: draft.trim() } as Partial<Shot>)
                      dismiss(s.id)
                    }}
                  >
                    填入这一镜
                  </Button>
                </div>
              )}
              {s.action && (
                <Button size="sm" variant="ghost" onClick={() => onAction(s.action!.kind, s.shotId)}>
                  {s.action.label}
                </Button>
              )}
            </li>
          )
        })}
      </ul>
      {onAsk && (
        <Button size="sm" variant="ghost" icon={<Sparkles size={14} />} onClick={onAsk}>
          让助手补口令或出方案
        </Button>
      )}
    </>
  )
}

export type { SuggestionField }
