import { ExternalLink } from 'lucide-react'
import { linkTo, type Research } from '../shootroom/study.ts'
import { Photo } from '../shootgeneration/RoleDetails.tsx'
import './visual.css'

export function Evidence({
  r,
  ids = r.referenceIds ?? [],
  compact = false,
}: {
  r: Research
  ids?: string[]
  compact?: boolean
}) {
  const evidence = ids.map((id, i) => ({
    id,
    title: r.referenceUses?.[id] || '参考图 ' + (i + 1),
    url: linkTo(r.referenceURLs?.[id]),
  }))
  if (!evidence.length && !r.missing && !r.facts) return null
  return (
    <div className="sv-proof" aria-label="造型考据">
      {r.missing &&
        (r.missing.length > 68 ? (
          <details className="sv-gaps">
            <summary>待核实　{r.missing.split(/[。；：:]/)[0].slice(0, 34)}…</summary>
            <p>{r.missing}</p>
          </details>
        ) : (
          <p>
            <b>待核实</b>
            {r.missing}
          </p>
        ))}
      {evidence.length > 0 ? (
        <details open={!compact && evidence.length <= 3}>
          <summary>造型依据 · {evidence.length} 张</summary>
          {evidence.map(({ id, title, url }) => (
            <div className="sv-proof-item" key={id}>
              <Photo id={id} label={title} />
              <div>
                {title}
                {url ? (
                  <a href={url} rel="noreferrer" target="_blank">
                    {new URL(url).hostname} <ExternalLink size={11} />
                  </a>
                ) : (
                  <small>画布参考</small>
                )}
              </div>
            </div>
          ))}
        </details>
      ) : null}
      {r.facts && compact && (
        <details>
          <summary>考据笔记</summary>
          <p>{r.facts}</p>
        </details>
      )}
    </div>
  )
}
