import { useContext, useEffect, useState } from 'react'
import type { ResultProps } from '../creative-canvas/editor/documentExtension.ts'
import { scopeKey } from './scope.ts'
import { RoomContext } from '../shootroom/host.ts'
import { roomRecord } from '../shootroom/records.ts'
import { completed, result } from '../shootroom/takes.ts'
import { ChoiceCard } from './ChoiceCard.tsx'
import { usePlatforms } from '../inspiration/usePlatforms.ts'
import {
  choiceMessage,
  researchLines,
  keep,
  saved,
  readChoices,
  type ChoiceState,
  type Question,
} from './choices.ts'
import { inspirationStudio, pickerStudio } from '../shootbinding/version.ts'
import { projectCards } from '../shootstudio/characters.ts'
import { sampleURL } from './replay.ts'

export function Offers(props: ResultProps) {
  const answer = props.request?.find((b) => b.type === 'text')?.text ?? ''
  const key = scopeKey(props)
  useEffect(() => {
    const receipt = readChoices(answer)
    if (receipt) {
      const slot = key + '.answer.' + receipt.source
      const old = saved(slot, { at: '' })
      if (!old.at || old.at < (props.sentAt ?? '')) {
        keep(slot, { at: props.sentAt, ...receipt })
        window.dispatchEvent(new Event(slot))
      }
    }
  }, [answer, key, props.sentAt])
  const b = completed(props.blocks, ['offer_choices']).at(-1)
  return b ? <Answer key={b.id} {...props} block={b} /> : null
}
function Answer(p: ResultProps & { block: ResultProps['blocks'][number] }) {
  const { block: b } = p
  const room = useContext(RoomContext)
  const slot = scopeKey(p) + '.answer.' + b.run_id
  const [answer, accepted] = useState(() => saved<ChoiceState | undefined>(slot, undefined))
  useEffect(() => {
    const refresh = () => accepted(saved(slot, undefined))
    refresh()
    window.addEventListener(slot, refresh)
    return () => window.removeEventListener(slot, refresh)
  }, [slot])
  const [online, allow] = useState(true)
  const [data, set] = useState<Question>()
  const [failed, error] = useState(false)
  const [attempt, retry] = useState(0)
  useEffect(() => {
    let live = true
    void roomRecord(b)
      .then((d) => {
        if (live) {
          set(result(d) as Question)
          error(false)
        }
      })
      .catch(() => {
        if (live) error(true)
      })
    return () => {
      live = false
    }
  }, [b, attempt])
  const platforms = usePlatforms(data?.kind === 'production' && !p.readOnly)
  const [source, pickSource] = useState<keyof typeof researchLines>()
  const pins = platforms.includes('pinterest')
  const xhs = platforms.includes('xiaohongshu')
  const mode =
    source ??
    ((inspirationStudio && !pins && !xhs) || !online
      ? 'offline'
      : pins
        ? xhs
          ? 'both'
          : 'pinterest'
        : 'xiaohongshu')
  const latest = scopeKey(p) + '.latest.' + data?.kind
  const stamp = p.sentAt ?? ''
  const [active, mark] = useState('')
  useEffect(() => {
    if (!data) return
    const refresh = () => mark(saved(latest, { run: '' }).run)
    window.addEventListener(latest, refresh)
    const previous = saved(latest, { stamp: '', run: '' })
    if (stamp > previous.stamp || !previous.run) {
      keep(latest, { stamp, run: b.run_id })
      window.dispatchEvent(new Event(latest))
    } else refresh()
    return () => window.removeEventListener(latest, refresh)
  }, [stamp, latest, b.run_id, data])
  if (failed) return <button onClick={() => retry(attempt + 1)}>重新读取选项</button>
  if (!data) return null
  const key = scopeKey(p)
  const production = data.kind === 'production'
  const sheet = production
    ? {
        ...data,
        title: '制作方式',
        examples: ['人物和环境都在现场拍', '保留场地，补数字效果', '实拍人物，替换环境'],
      }
    : data
  const locked = p.readOnly || p.running || (!!active && active !== b.run_id)
  return (
    <ChoiceCard
      confirmed={answer && { values: answer.values, shots: answer.shots ?? answer.values.map(() => ({})) }}
      key={JSON.stringify(answer) ?? 'open'}
      storage={key + '.' + b.id}
      question={sheet}
      beforeAction={
        pickerStudio &&
        production &&
        (pins ? (
          <label className="sp-research">
            <span>
              提案前调研<small>只搜公开词，按次计费。选图后再设计。</small>
            </span>
            <select
              aria-label="提案前调研来源"
              value={mode}
              onChange={(e) => pickSource(e.target.value as keyof typeof researchLines)}
            >
              {xhs && <option value="both">小红书 + Pinterest</option>}
              {xhs && <option value="xiaohongshu">小红书 · 实拍</option>}
              <option value="pinterest">Pinterest · 动作</option>
              <option value="offline">本次离线</option>
            </select>
          </label>
        ) : (
          <label className="sp-research">
            <input
              type="checkbox"
              checked={online && (!inspirationStudio || xhs)}
              disabled={inspirationStudio && !xhs}
              onChange={(e) => allow(e.target.checked)}
            />
            <span>
              提案前联网调研
              <small>
                {online && (!inspirationStudio || xhs)
                  ? '用公开关键词搜索小红书并看图，按次计费。选图后再设计。'
                  : '本次离线，仅使用现有资料。'}
              </small>
            </span>
          </label>
        ))
      }
      locked={locked}
      action={production ? '开始规划' : undefined}
      unit={production ? '镜' : undefined}
      images={production ? ['demoA3', 'demoB4', 'demoC3'].map(sampleURL) : undefined}
      submit={(values, shots) => {
        if (
          !room.current ||
          room.current.host.canvas.id !== p.canvas.id ||
          saved(latest, { run: '' }).run !== b.run_id
        )
          throw Error('请使用当前会话的新卡片')
        let msg = choiceMessage(sheet, b.run_id, values, shots)
        if (pickerStudio && production)
          msg = msg.replace('\n选择单 ', '\n' + researchLines[mode] + '\n选择单 ')
        if (production)
          keep(key + '.confirmed', {
            source: b.run_id,
            rows: sheet.rows.map((r, i) => ({ id: r.id, method: values[i], ...shots[i] })),
          })
        room.current.follow(
          msg,
          production && projectCards(p.canvas.nodes).length ? 'shoot-set' : 'cosplay-shoot-planning',
          true,
        )
      }}
    />
  )
}
