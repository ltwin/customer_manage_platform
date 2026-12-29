import { useState, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, ChevronDown, Check, Plus, Trash2, Undo2 } from 'lucide-react'
import { keep, saved, numberLabel, type Question, type ChoiceState } from './choices.ts'
import { compositionLabel, lensLabel, validFocal } from './optics.ts'
import { fromAnswer, shifted, newRow, neighbors, terms, type Brief, type IntentRow } from './intent.ts'
import { FrameFields, LensFields } from './LensFields.tsx'
import './intent.css'

type Props = {
  question: Question
  storage: string
  locked?: boolean
  confirmed?: ChoiceState
  online: boolean
  beforeAction?: ReactNode
  storeScript?: (text: string) => Promise<void>
  submit: (brief: Brief) => void
}
function scriptSize(r: IntentRow) {
  return r.shot.framing || (r.size_hint && '建议' + r.size_hint.replace(/^建议\s*/, ''))
}

export function IntentBoard({
  question: q,
  storage,
  locked,
  confirmed,
  beforeAction,
  online,
  storeScript,
  submit,
}: Props) {
  const key = storage + '.intent'
  const [brief, set] = useState(() => saved(key, fromAnswer(q, confirmed)))
  const { rows, mode, adopted } = brief
  const script = mode === 'story' && !adopted
  const [current, open] = useState(rows[0].id)
  const [sent, fold] = useState(() => !!confirmed || saved(key + '.sent', false))
  const [history, stack] = useState<Brief[]>([])
  const [error, fail] = useState('')
  const [saving, wait] = useState(false)
  const [snapshot, mark] = useState('')
  const draft = rows
    .map((r, i) =>
      [numberLabel(i), r.story, r.label, r.action, r.mood, scriptSize(r), r.shot.aspect, r.link]
        .filter(Boolean)
        .join(' · '),
    )
    .join('\n')
  async function publish() {
    if (!storeScript || saving || draft === snapshot) return
    wait(true)
    fail('')
    try {
      await storeScript(draft)
      mark(draft)
    } catch (e) {
      fail(e instanceof Error ? e.message : '未能保存，请重试')
    } finally {
      wait(false)
    }
  }
  const [confirm, ask] = useState<{ next: Brief; message: string }>()
  function apply(next: Brief, undo = false) {
    fail(keep(key, next) ? '' : '无法保存本地草稿')
    stack(undo ? history.slice(0, -1) : [...history.slice(-24), brief])
    set(next)
    ask(undefined)
  }
  function update(list: IntentRow[], warning?: string) {
    const next = { ...brief, rows: list }
    if (warning) {
      ask({ next, message: warning })
      return
    }
    apply(next)
  }
  function patch(i: number, change: Partial<IntentRow>, link = false) {
    const near = neighbors(rows, i)
    update(
      rows.map((r, j) => (i === j ? { ...r, ...change } : r)),
      link && near.length
        ? '第 ' +
            numberLabel(i) +
            ' 镜会影响 ' +
            near.map((n) => numberLabel(n)).join('、') +
            ' 的持物手与动作衔接。其他镜头保持原稿。'
        : undefined,
    )
  }
  function switchMode() {
    const next: Brief = {
      mode: mode === 'story' ? 'free' : 'story',
      adopted: mode === 'story',
      rows: rows.map((r) => ({ ...r, story: mode === 'story' ? '' : r.story || '连续组' })),
    }
    ask({
      next,
      message:
        mode === 'story'
          ? '解除镜间衔接，保留各镜的动作、参数和备注。'
          : '把现有镜头放进同一段脚本，可再单独解除关联。',
    })
  }
  const impossible = rows.findIndex(
    (r) => r.method === '实拍' && r.terms.some((v) => v === '后期添加' || v.includes('后期补剑')),
  )
  const ready = impossible < 0 && rows.every((r) => r.method && validFocal(r.shot.focal_mm))
  if (locked || sent)
    return (
      <div className="rs-summary">
        <span>
          {mode === 'story' ? '剧情组图' : '自由分镜'} · {rows.length} 镜
          {rows.map((r, i) => (
            <small key={r.id}>
              {[
                numberLabel(i),
                r.label === numberLabel(i) ? '' : r.label,
                r.method,
                compositionLabel(r.shot),
                r.terms.join('、'),
                r.action,
                r.note,
              ]
                .filter(Boolean)
                .join(' · ')}
            </small>
          ))}
        </span>
        {!locked && <button onClick={() => fold(false)}>修改</button>}
      </div>
    )
  return (
    <section className="rs-question iv-board" aria-label={script ? '分镜脚本' : '逐镜预填'}>
      <header>
        <strong>{script ? '分镜脚本' : mode === 'story' ? '剧情组图' : '自由分镜'}</strong>
        <small>{rows.length} 镜</small>
        <button className="iv-switch" onClick={switchMode}>
          {mode === 'story' ? '改为自由分镜' : '改为剧情组图'}
        </button>
        {!script && mode === 'story' && (
          <button onClick={() => apply({ ...brief, adopted: false })}>改脚本</button>
        )}
      </header>
      {!script && (
        <div className="iv-tools">
          <select
            aria-label="统一设置"
            value=""
            onChange={(e) => {
              if (e.target.value) update(rows.map((r) => ({ ...r, method: e.target.value })))
            }}
          >
            <option value="" disabled>
              统一制作方式
            </option>
            {q.options.map((v) => (
              <option key={v} value={v}>
                全部{v}
              </option>
            ))}
          </select>
          {rows.some((r) => !r.method && r.suggest) && (
            <button onClick={() => update(rows.map((r) => ({ ...r, method: r.method || r.suggest || '' })))}>
              采用建议补齐
            </button>
          )}
        </div>
      )}
      {rows.map((r, i) => {
        const active = current === r.id
        const { focal_mm, viewpoint, tilt } = r.shot
        const lens = { focal_mm, viewpoint, tilt }
        const frame = (
          <FrameFields
            shot={r.shot}
            hint={r.size_hint}
            auto="交给助手"
            change={(delta) => patch(i, { shot: { ...r.shot, ...delta } })}
          />
        )
        return (
          <article key={r.id} data-open={active}>
            <button aria-expanded={active} className="iv-head" onClick={() => open(active ? '' : r.id)}>
              <span>{numberLabel(i)}</span>
              <span>
                <b>
                  {[
                    script
                      ? /^\d+$/.test(r.label)
                        ? r.terms[0] || '新节拍'
                        : r.label || '新节拍'
                      : r.method || '选择制作方式',
                    r.shot.framing,
                    r.shot.aspect,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </b>
                <small>
                  {script
                    ? [r.action, r.mood, !r.shot.framing && scriptSize(r)].filter(Boolean).join(' · ') ||
                      '补充动作与衔接'
                    : [r.story ? r.label : '', ...r.terms.slice(0, 3), r.note].filter(Boolean).join(' · ') ||
                      r.action ||
                      '创作倾向可选'}
                </small>
              </span>
              <ChevronDown size={15} />
            </button>
            {active && (
              <div className="iv-body">
                {script ? (
                  <>
                    <Script row={r} edit={(change) => patch(i, change)} />
                    {frame}
                  </>
                ) : (
                  <>
                    {r.story && <p>{[r.action, r.mood, r.link].filter(Boolean).join(' · ')}</p>}
                    <div className="iv-method">
                      {q.options.map((v) => (
                        <button key={v} aria-pressed={r.method === v} onClick={() => patch(i, { method: v })}>
                          {v}
                          {!r.method && r.suggest === v && <small>建议</small>}
                        </button>
                      ))}
                    </div>
                    {frame}
                    <Preferences row={r} edit={(change, link) => patch(i, change, link)} />
                    <details>
                      <summary>
                        镜头与构图 <small>{lensLabel(lens) || '焦距、机位高度、荷兰角'}</small>
                      </summary>
                      <LensFields
                        lensOnly
                        shot={r.shot}
                        auto="交给助手"
                        change={(delta) => patch(i, { shot: { ...r.shot, ...delta } })}
                      />
                      <div className="iv-tools">
                        <button
                          onClick={() =>
                            patch(i, { shot: { aspect: r.shot.aspect, framing: r.shot.framing } })
                          }
                        >
                          清空镜头
                        </button>
                        {rows.length > 1 && (
                          <button
                            onClick={() =>
                              update(
                                rows.map((o) => ({ ...o, shot: { ...o.shot, ...lens } })),
                                '将本镜焦距、机位高度和荷兰角应用至整组？各镜景别和长宽比保持不变。',
                              )
                            }
                          >
                            应用至整组
                          </button>
                        )}
                      </div>
                    </details>
                  </>
                )}
                <div className="iv-order">
                  {[-1, 1].map((by) => (
                    <button
                      key={by}
                      disabled={!rows[i + by]}
                      aria-label={by < 0 ? '上移' : '下移'}
                      onClick={() =>
                        update(
                          shifted(rows, i, by),
                          r.story || rows[i + by]?.story
                            ? '顺序会改变相邻镜头的衔接，保留所有拍摄信息。'
                            : undefined,
                        )
                      }
                    >
                      {by < 0 ? <ArrowUp size={14} /> : <ArrowDown size={14} />}
                    </button>
                  ))}
                  <button
                    disabled={rows.length <= 1}
                    onClick={() =>
                      update(
                        rows.filter((o) => o.id !== r.id),
                        '移除第 ' + numberLabel(i) + ' 镜，保留画布素材。',
                      )
                    }
                  >
                    <Trash2 size={13} />
                    删镜
                  </button>
                  {rows[i + 1] && (
                    <button className="iv-next" onClick={() => open(rows[i + 1].id)}>
                      下一镜
                    </button>
                  )}
                </div>
              </div>
            )}
          </article>
        )
      })}
      {confirm && (
        <div className="iv-confirm" role="alert">
          <p>{confirm.message}</p>
          <button onClick={() => ask(undefined)}>保留原稿</button>
          <button onClick={() => apply(confirm.next)}>确认调整</button>
        </div>
      )}
      <div className="iv-tools">
        {rows.length < 8 && (
          <button
            onClick={() => {
              const next = newRow('u-' + crypto.randomUUID().slice(0, 12))
              if (mode === 'story') next.story = rows.at(-1)?.story || '连续组'
              update([...rows, next])
              open(next.id)
            }}
          >
            <Plus size={15} />
            加一镜
          </button>
        )}
        {script && storeScript && (
          <button disabled={saving || draft === snapshot || !!confirm} onClick={() => void publish()}>
            {saving ? '保存中' : draft === snapshot ? '已存为文本' : '脚本存到画布'}
          </button>
        )}
        {!!history.length && (
          <button onClick={() => apply(history.at(-1)!, true)}>
            <Undo2 size={14} />
            撤销
          </button>
        )}
      </div>
      {impossible >= 0 && !script && (
        <small role="alert">
          第 {numberLabel(impossible)} 镜选了实拍和后期添加。请改为合成或移除后期要求。
        </small>
      )}
      {!script && beforeAction}
      <footer>
        <small>
          {script
            ? '采用后逐镜设定参数'
            : ready
              ? '可随时修改'
              : '还有 ' + rows.filter((r) => !r.method).length + ' 镜待选'}
        </small>
        <button
          className="rs-primary"
          disabled={saving || !!confirm || (script ? rows.some((r) => !r.action?.trim()) : !ready)}
          onClick={() => {
            if (script) {
              apply({ ...brief, adopted: true })
              open(rows[0].id)
              return
            }
            try {
              submit(brief)
              keep(key + '.sent', true)
              fold(true)
            } catch (e) {
              fail((e as Error).message)
            }
          }}
        >
          {script ? '采用脚本' : online ? '开始视觉调研' : '用现有资料规划'}
          <Check size={15} />
        </button>
      </footer>
      {error && <small role="alert">{error}</small>}
    </section>
  )
}

function Script({ row: r, edit }: { row: IntentRow; edit: (change: Partial<IntentRow>) => void }) {
  return (
    <div className="iv-script">
      {(
        [
          ['label', '节拍'],
          ['action', '定格动作'],
          ['mood', '情绪'],
          ['link', '衔接'],
          ['story', '连续组'],
        ] as const
      ).map(([key, title]) => (
        <label key={key}>
          {title}
          {key === 'action' || key === 'link' ? (
            <textarea
              rows={3}
              maxLength={120}
              value={r[key] ?? ''}
              onChange={(e) => edit({ [key]: e.target.value.replace(/[\r\n]/g, ' ') })}
            />
          ) : (
            <input
              maxLength={key === 'label' ? 20 : 80}
              value={r[key] ?? ''}
              placeholder={key === 'story' ? '留空为独立镜头' : title}
              onChange={(e) => edit({ [key]: e.target.value })}
            />
          )}
        </label>
      ))}
    </div>
  )
}

const axes = [
  ['情绪', '安静', '可爱', '活泼', '忧郁', '坚定', '冷酷'],
  ['风格', '立绘感', '唯美', '电影感', '史诗感'],
  ['动作', '战斗', '回眸', '舞蹈', '大动态', '静态美姿'],
  ['姿态', '站姿', '坐姿', '跪姿', '蹲姿', '腾空'],
  ['道具', '无道具', '单手持握', '双手持握', '不持剑', '垂剑', '后期添加'],
  ['构图', '前手透视', '框架构图', '鱼眼', '留白'],
  ['光影', '亮调', '暗调', '轮廓光', '逆光'],
]
export function Preferences({
  row: r,
  edit,
}: {
  row: IntentRow
  edit: (change: Partial<IntentRow>, link?: boolean) => void
}) {
  const [input, type] = useState('')
  const choices = terms(
    [r.ideas, r.tags ? '立绘感、回眸、逆光' : '安静、可爱、唯美、战斗、忧郁、活泼']
      .filter(Boolean)
      .join('、'),
  )
    .filter((x) => !r.terms.some((t) => t !== x && t.includes(x)))
    .slice(0, 6)
  const toggle = (v: string) => {
    let next = r.terms.includes(v) ? r.terms.filter((k) => k !== v) : [...r.terms, v]
    if (next.includes(v)) {
      if (['无道具', '不持剑'].includes(v))
        next = next.filter((x) => x === v || !/剑|持握|道具|持刀|武器/.test(x))
      else if (/剑|持握|持刀|武器/.test(v)) next = next.filter((x) => x !== '不持剑' && x !== '无道具')
    }
    edit({ terms: next }, /剑|持握|道具|持刀|武器/.test(v))
  }
  const chip = (v: string) => (
    <button key={v} aria-pressed={r.terms.includes(v)} onClick={() => toggle(v)}>
      {v}
    </button>
  )
  const custom = () => {
    const extra = terms(input)
    if (extra.length === 1) toggle(extra[0])
    else if (extra.length) edit({ terms: Array.from(new Set([...r.terms, ...extra])) }, true)
    type('')
  }
  return (
    <>
      <div className="iv-caption">
        创作倾向 <small>可选 · 多选</small>
        {!!r.terms.length && (
          <button
            onClick={() =>
              edit(
                { terms: [] },
                r.terms.some((x) => /剑|持握|道具/.test(x)),
              )
            }
          >
            清空
          </button>
        )}
      </div>
      <div className="iv-chips">{Array.from(new Set([...r.terms, ...choices])).map(chip)}</div>
      <details>
        <summary>更多倾向</summary>
        {axes.map(([title, ...list]) => (
          <div key={title} className="iv-chips">
            <small>{title}</small>
            {list.map(chip)}
          </div>
        ))}
      </details>
      <div className="iv-custom">
        <input
          placeholder="自定义倾向"
          maxLength={48}
          value={input}
          onChange={(e) => type(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault()
              custom()
            }
          }}
        />
        <button onClick={custom} disabled={!input.trim()}>
          添加
        </button>
      </div>
      <input
        aria-label="本镜备注"
        placeholder="本镜备注（可选）"
        maxLength={100}
        value={r.note}
        onChange={(e) => edit({ note: e.target.value })}
      />
    </>
  )
}
