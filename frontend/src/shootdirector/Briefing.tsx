import { roleBrief } from '../shootgeneration/brief.ts'
import { generationDemo, studioDemo, roomDemo } from '../shootbinding/version.ts'
import { example } from '../shootroom/requests.ts'
import { useState } from 'react'
import { ArrowUpRight, Check, Clapperboard, MapPin, MessageCircle, PanelTop, Plus } from 'lucide-react'
import type { CanvasNode } from '../creative-canvas/editor/api.ts'
import { titleOf, textOf } from '../shootexpo/data.ts'
import { VenueArt } from '../shootexpo/VenueArt.tsx'
import { brief as swordExample } from './data.ts'
import { type Conditions, type Task, productions, realProps, stages } from './briefing.ts'
import './briefing.css'

function StageArt({ stage }: { stage: (typeof stages)[number] }) {
  if (stage.group === '展馆') return <VenueArt place={stage.key} />
  if (stage.group === '自定义')
    return (
      <div className="sd-space">{stage.key === 'custom' ? <MapPin size={36} /> : <PanelTop size={36} />}</div>
    )
  const i = ['studio_small', 'studio_medium', 'studio_large'].indexOf(stage.key)
  const w = 108 + i * 20,
    h = 66 + i * 5,
    d = 32 + i * 8
  return (
    <svg viewBox="0 0 220 126" className="sd-volume" aria-hidden>
      <rect width="220" height="126" fill="#c9d9db" />
      <g transform={'translate(' + (220 - w - d * 0.65) / 2 + ' ' + (122 - h - d * 0.65) / 2 + ')'}>
        <path d={`M 0 ${d * 0.65} L${d} 0h${w}v${h}l${-d} ${d * 0.65}H0Z`} fill="#91abaf" />
        <rect x={d} y={0} width={w} height={h} fill="#fafcfb" />
        <path
          d={`M${d} ${h - 14}q0 13 -12 19 L0 ${h + d * 0.65}h${w}l${d - 12} ${5 - d * 0.65}q12 -6 12 -19Z`}
          fill="#e7eff0"
        />
        <ellipse cx={w * 0.54 + d / 3} cy={h + 9} rx="11" ry="3" fill="#adc2c6" />
        <path
          d={`M${w * 0.54 + d / 3} ${h + 7}v-26`}
          stroke="#355a60"
          strokeWidth="7"
          strokeLinecap="round"
        />
        <circle cx={w * 0.54 + d / 3} cy={h - 28} r="4.5" fill="#355a60" />
        <path
          d={`M0 ${d * 0.65}h${w}l${d} ${-d * 0.65}M${w} ${d * 0.65}v${h}`}
          fill="none"
          stroke="#65858b"
          strokeDasharray="3 4"
        />
      </g>
    </svg>
  )
}
function Choices({
  label,
  values,
  selected,
  change,
}: {
  label: string
  values: string[]
  selected: string
  change: (v: string) => void
}) {
  return (
    <div className="sd-choices" role="group" aria-label={label}>
      <b>{label}</b>
      {values.map((v) => (
        <button type="button" key={v} aria-pressed={v === selected} onClick={() => change(v)}>
          {v}
        </button>
      ))}
    </div>
  )
}
type Props = {
  data: Conditions
  change: (patch: Partial<Conditions>) => void
  texts: CanvasNode[]
  source?: CanvasNode
  send: (task: Task) => void
  save: () => void
  canAsk: boolean
  restored?: boolean
}
export function Briefing({ data: b, change, texts, source, send, save, canAsk, restored }: Props) {
  const selected = stages.find((s) => s.key === b.venue)
  const [group, select] = useState(selected?.group ?? '展馆')
  const ready = !!b.theme.trim() || !!source
  return (
    <div className={'sd-brief' + (roomDemo ? ' sr-conditions' : '')}>
      <section>
        <div className="sd-brief-head">
          <h3>这次想拍什么</h3>
          <button
            className="sd-example"
            onClick={() =>
              change(
                roomDemo
                  ? { ...example, request: '' }
                  : { theme: swordExample, subjects: '单人', prop: '有实物' },
              )
            }
          >
            {roomDemo ? '近卫阿米娅示例' : '填入持剑示例'}
          </button>
        </div>
        {restored && <p className="sd-caption">已从本项目的对话沿用拍摄条件。请核对后再发送。</p>}
        <textarea
          aria-label="拍摄想法"
          value={b.theme}
          onChange={(e) => change({ theme: e.target.value })}
          placeholder="写下角色、情绪、一个动作，或你想一起解决的问题…"
        />
        {roomDemo && b.research && b.subjects !== '空镜' && (
          <details className="sr-brief-role">
            <summary>已采用 · {b.research.split('\n')[0]}</summary>
            <p>{b.research}</p>
            <button onClick={() => change({ research: '' })}>移除本次角色参考</button>
          </details>
        )}
        {!!texts.length && (
          <>
            <div className="sd-brief-head">
              <h3>沿用画布创意</h3>
              <small>可选一张</small>
            </div>
            <div className="sd-cards">
              {texts.map((n) => (
                <button
                  type="button"
                  key={n.id}
                  aria-pressed={source === n}
                  onClick={() => change({ card: source === n ? '-' : n.id })}
                >
                  <strong>{titleOf(n)}</strong>
                  <span>
                    {roomDemo && textOf(n).split('\n')[0]?.trim() === titleOf(n)
                      ? textOf(n).split('\n').slice(1).join(' ').trim()
                      : textOf(n)}
                  </span>
                </button>
              ))}
            </div>
          </>
        )}
        {roomDemo && (
          <Choices
            label="目标镜数"
            values={['待定', '1', '2', '3', '4', '5', '6']}
            selected={b.count || '待定'}
            change={(value) => change({ count: value === '待定' ? '' : value })}
          />
        )}
        <Choices
          label="主体"
          values={['未指定', '单人', '双人', '多人', '空镜']}
          selected={b.subjects}
          change={(subjects) => change({ subjects, ...(subjects === '空镜' ? { prop: '待确认' } : {}) })}
        />
        <Choices
          label="制作"
          values={productions}
          selected={b.method}
          change={(method) => change({ method })}
        />
        {b.subjects !== '空镜' && (
          <Choices label="实物" values={realProps} selected={b.prop} change={(prop) => change({ prop })} />
        )}
      </section>
      <section>
        <div className="sd-brief-head">
          <h3>实拍场地</h3>
          <small>{selected?.title || '可稍后决定'}</small>
        </div>
        <div className="sd-tabs">
          {['展馆', '无影棚', '自定义'].map((g) => (
            <button key={g} aria-pressed={g === group} onClick={() => select(g)}>
              {g}
            </button>
          ))}
        </div>
        <div className="sd-places">
          {stages
            .filter((s) => s.group === group)
            .map((s) => (
              <button
                key={s.key}
                type="button"
                aria-pressed={s === selected}
                onClick={() => change({ venue: s === selected ? '' : s.key })}
              >
                <StageArt stage={s} />
                <b>
                  {s.title}
                  {s === selected && <Check size={15} />}
                </b>
                <small>{s.note}</small>
              </button>
            ))}
        </div>
        <p className="sd-caption">{selected?.detail || '按可用空间选点位，现场尺寸优先。'}</p>
        <label>
          器材、退距和现场限制
          <textarea
            aria-label="现场限制"
            value={b.limits}
            onChange={(e) => change({ limits: e.target.value })}
            placeholder="例如，最多后退 2 米，不架灯，只有一根替代握柄…"
          />
        </label>
        {roomDemo && (
          <label>
            本次补充要求 · 仅这次委托
            <textarea
              aria-label="本次补充要求"
              value={b.request ?? ''}
              onChange={(e) => change({ request: e.target.value })}
              placeholder="例如，先给两个情绪方向，等我选定再搭景。"
            />
          </label>
        )}
      </section>
      <footer>
        <button disabled={!ready} onClick={save}>
          <Plus />
          存成画布卡
        </button>
        <span />
        <button disabled={!canAsk || !selected} onClick={() => send('scout')}>
          <MapPin />
          先看场地
        </button>
        <button
          className={studioDemo && !source ? 'ex-primary' : ''}
          disabled={!canAsk || !ready}
          onClick={() => send('idea')}
        >
          <MessageCircle />
          {generationDemo && roleBrief(b) && !source && !b.research
            ? '确认造型与创意'
            : studioDemo
              ? '先聊创意'
              : '带到对话'}
        </button>
        <button
          className={!studioDemo || source ? 'ex-primary' : ''}
          disabled={!canAsk || !ready}
          onClick={() => send('compose')}
        >
          <Clapperboard />
          委托设计分镜
          <ArrowUpRight />
        </button>
      </footer>
    </div>
  )
}
