import { coverage, views } from './artDirection.ts'
import type { Research } from '../shootroom/study.ts'
import { linkTo } from '../shootroom/study.ts'
import { useContext } from 'react'
import { RoomContext } from '../shootroom/host.ts'
import { styleNames } from '../creative-canvas/assets/character.ts'
import type { TargetStyle } from './role.ts'

export function OutfitEvidence({
  research: r,
  ids,
  style,
  locked,
}: {
  research: Research
  ids: string[]
  style: TargetStyle
  locked: boolean
}) {
  const room = useContext(RoomContext)
  const checked = coverage(r.inspection, ids)
  const missing = checked?.gaps.join('、')
  return (
    <div className="sg-inspection">
      <div className="sg-view-strip" aria-label="造型视角依据">
        {['正面', '侧面', '背面'].map((name) => {
          const ok = checked && !checked.gaps.includes(name)
          return (
            <span key={name} data-checked={!!ok}>
              {name} · {ok ? '有依据' : checked ? '需推演' : '待核'}
            </span>
          )
        })}
      </div>
      <details>
        <summary>
          {checked ? '身份与服装已复核' : '当前选图需自行核对'} · {ids.length} 张
        </summary>
        {checked?.items.map((v) => (
          <p key={v.revision}>
            <b>{views[v.view]}</b>　{v.seen}{' '}
            {linkTo(r.referenceURLs?.[v.revision]) && (
              <a target="_blank" rel="noreferrer" href={linkTo(r.referenceURLs?.[v.revision])}>
                出处
              </a>
            )}
          </p>
        ))}
        {checked?.supplement && <p>补查记录（核验前）　{checked.supplement}</p>}
        {checked && r.missing && <p>{r.missing}</p>}
        {checked && r.facts && <p>{r.facts}</p>}
        {!checked && <p>本次输入未匹配原核验记录。请确认人物、服装和提示词是否一致。</p>}
      </details>
      {(missing || !checked || r.missing) && (
        <div>
          <small>
            {checked
              ? r.missing?.split(/[。；]/)[0].slice(0, 56) || missing + '部分需推演。'
              : '请核对当前画布原图。'}
          </small>
          <button
            disabled={locked}
            onClick={() => {
              const s = room.current
              if (!s || s.host.agentState) return
              const pics = ids.flatMap((id) =>
                s.host.canvas.nodes.filter((n) => n.data.content_revision_id === id).slice(0, 1),
              )
              s.follow(
                [
                  `请为${r.ip} ${r.name} ${r.variant} 继续补查${missing || '被遮挡的视角'}，核对当前选图。保留原稿，准备新的${styleNames[style]}三视图选项，不执行生图。`,
                  r.missing,
                ]
                  .join('\n')
                  .replaceAll('@[', '＠['),
                'character-card',
                false,
                pics,
              )
            }}
          >
            继续补查
          </button>
        </div>
      )}
    </div>
  )
}
