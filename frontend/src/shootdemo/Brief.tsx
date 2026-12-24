import { useState, useRef, useEffect, type ReactNode } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ArrowRight,
  CalendarDays,
  Camera,
  Check,
  ChevronRight,
  Clock3,
  ImagePlus,
  Images,
  MapPin,
  Plus,
  Settings2,
  Trash2,
  Upload,
  ZoomIn,
} from 'lucide-react'
import { type Board, type Doc, type Plan, type Reference, newShot } from './data.ts'
import { categories, groups, starter, starts } from './board.ts'
import { Picture, Dialog, Note, Checklist } from './Elements.tsx'
import { read, type Asset, type Canvas, type AssetPage } from '../creative-canvas/editor/api.ts'
import { uploadFile, type MediaCapabilities } from '../creative-canvas/editor/media.ts'

type Props = {
  doc: Doc
  canvas: Canvas
  board: Board
  update: (patch: Partial<Plan>) => void
  go: (id: string) => void
  grid: () => void
  ask: (title: string, task: string) => ReactNode
  pending: (b: boolean) => void
  busy: boolean
}
export function Brief({ doc, canvas, board, update, go, grid, ask, pending, busy }: Props) {
  const { plan } = doc
  const { refs } = board
  const [modal, show] = useState('')
  const [status, say] = useState('')
  const [drag, setDrag] = useState('')
  const [over, setOver] = useState('')
  const [large, expand] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const focus = refs.find((r) => r.id === modal)
  const sample = doc.title === '潮汐守望者 · 策划'
  const set = (patch: Partial<Board>) => update({ board: { ...board, ...patch } })
  const patch = (r: Reference, changes: Partial<Reference>) =>
    set({ refs: refs.map((t) => (t.id === r.id ? { ...t, ...changes } : t)) })
  const current = useRef({ plan, board })
  useEffect(() => {
    current.current = { plan, board }
  }, [plan, board])
  const create = (ref?: Reference) => {
    const s = {
      ...newShot(ref?.note.trim().slice(0, 18) || '新镜头 ' + (plan.shots.length + 1)),
      reference: ref?.id ?? '',
      framing: ref?.note ?? '',
    }
    update({ shots: [...plan.shots, s], order: [...plan.order, s.id], board })
    go(s.id)
  }
  function place(source: string, target: string) {
    const list = [...refs],
      a = list.findIndex((r) => r.id === source),
      b = list.findIndex((r) => r.id === target)
    if (a < 0 || b < 0 || a === b) return
    list.splice(b, 0, ...list.splice(a, 1))
    set({ refs: list })
  }
  function drop(r: Reference) {
    const linked = plan.shots.filter((s) => s.reference === r.id)
    if (linked.length && !confirm('这张参考被 ' + linked.length + ' 个镜头使用，移除会解除引用。继续吗？'))
      return
    update({
      board: { ...board, refs: refs.filter((t) => t.id !== r.id) },
      shots: plan.shots.map((s) => (s.reference === r.id ? { ...s, reference: '' } : s)),
    })
    show('')
  }
  async function upload(files: File[]) {
    if (!files.length || busy) return
    show('')
    pending(true)
    const uploaded: Reference[] = []
    const failures: string[] = []
    try {
      say('正在准备参考图…')
      const cap = await read<MediaCapabilities>('/media-capabilities')
      for (const [i, file] of files.entries()) {
        say(`正在导入 ${i + 1} / ${files.length}`)
        try {
          if (!file.type.startsWith('image/')) throw Error('请选择图片文件')
          const name = file.name.replace(/\.[^.]*$/, '').slice(0, 60) || '构图参考'
          const r = await uploadFile(file, { kind: 'asset', asset: { title: name } }, cap, () => {})
          const published =
            r.publication?.kind === 'asset'
              ? await read<Asset>('/assets/' + encodeURIComponent(r.publication.id))
              : null
          const source = r.content_revision_id ?? published?.content_revision_id
          if (!source) throw Error('没有可用的图片版本')
          uploaded.push({ id: crypto.randomUUID(), label: '其他', note: '', source })
        } catch (e) {
          failures.push(file.name + ' · ' + (e as Error).message)
        }
      }
    } catch (e) {
      failures.push((e as Error).message)
    } finally {
      pending(false)
      const previous = current.current
      if (uploaded.length) {
        filterBy('')
        update({
          ...previous.plan,
          board: { ...previous.board, refs: [...previous.board.refs, ...uploaded] },
        })
        if (uploaded.length === 1 && !failures.length) show(uploaded[0].id)
      }
      say(failures.join('；'))
    }
  }

  const free = !plan.shots.length
  const pick = () => input.current?.click()
  const choose = (i: number) => {
    const t = starter(i)
    update({
      shots: t.shots,
      order: t.order,
      prep: plan.prep || t.prep,
      board: {
        ...board,
        category: t.category,
        minutes: board.minutes || t.minutes,
        target: board.target || '3',
      },
    })
    grid()
  }
  const [filter, filterBy] = useState('')
  const visible = refs.filter((r) => !filter || r.label === filter)
  const [holding, hold] = useState(false)
  useEffect(() => {
    function paste(e: ClipboardEvent) {
      if (
        document.querySelector('.cc-agent-panel')?.contains(e.target as Node) ||
        modal ||
        busy ||
        document.querySelector('dialog[open]')
      )
        return
      const files = Array.from(e.clipboardData?.files ?? []).filter((f) => f.type.startsWith('image/'))
      if (files.length) {
        e.stopImmediatePropagation()
        e.preventDefault()
        void upload(files)
      }
    }
    window.addEventListener('paste', paste, true)
    return () => window.removeEventListener('paste', paste, true)
  })
  function select(ref: Reference) {
    show(ref.id)
    expand(false)
  }
  return (
    <div
      className="v8-scroll sp-page"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault()
          e.stopPropagation()
          hold(true)
        }
      }}
      onDragLeave={(e) => {
        if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) hold(false)
      }}
      onDrop={(e) => {
        e.stopPropagation()
        e.preventDefault()
        hold(false)
        if (e.dataTransfer.files.length) void upload(Array.from(e.dataTransfer.files))
      }}
    >
      <input
        hidden
        ref={input}
        type="file"
        multiple
        accept="image/jpeg,image/png,image/webp"
        aria-label="从电脑导入参考图"
        onChange={(e) => {
          void upload(Array.from(e.target.files ?? []))
          e.target.value = ''
        }}
      />
      {holding && (
        <div className="sp-holding">
          <ImagePlus />
          松开添加参考图
        </div>
      )}
      <section className="sp-paper">
        <div className="sp-title">
          <div>
            <h1>{sample ? doc.title.replace(' · 策划', '') : canvas.project_name}</h1>
            <Note
              label="故事与节奏"
              value={plan.story}
              hint="写一句这组照片想表达的故事…"
              change={(story) => update({ story })}
            />
          </div>
          <button className="primary" onClick={free ? () => create() : grid}>
            {free ? (
              <>
                <Plus size={16} />
                添加第一镜
              </>
            ) : (
              <>
                查看 {plan.shots.length} 镜 <ArrowRight size={16} />
              </>
            )}
          </button>
        </div>
        {free && (
          <div className="sp-start">
            <span>快速起稿</span>
            {starts.map((t, i) => (
              <button key={t.name} title={'添加三镜 · ' + t.names.join(' / ')} onClick={() => choose(i)}>
                {t.name}
                <Plus size={13} />
              </button>
            ))}
            <small>添加 3 张可改的分镜</small>
          </div>
        )}
        <div className="sp-columns">
          <main>
            <div className="sp-heading">
              <h3>
                视觉参考 <small>{refs.length || ''}</small>
              </h3>
              <div>
                {refs.length > 1 && (
                  <select aria-label="筛选参考" value={filter} onChange={(e) => filterBy(e.target.value)}>
                    <option value="">全部</option>
                    {Array.from(new Set(refs.map((r) => r.label))).map((t) => (
                      <option key={t}>{t}</option>
                    ))}
                  </select>
                )}
                <button className="sp-text" onClick={pick}>
                  <ImagePlus size={16} />
                  添加图片
                </button>
                <button
                  aria-label="从画布或素材库选图"
                  title="从画布或素材库选图"
                  onClick={() => show('canvas')}
                >
                  <Images size={16} /> <span className="sp-source-name">选素材</span>
                </button>
              </div>
            </div>
            {status && (
              <div role="status" className="sp-status">
                {status}
              </div>
            )}
            {!visible.length ? (
              <div className="sp-drop">
                {filter ? (
                  <button onClick={() => filterBy('')}>没有匹配的参考，查看全部</button>
                ) : (
                  <>
                    <ImagePlus size={30} strokeWidth={1.4} />
                    <h3>把灵感放到这里</h3>
                    <p>拖入或粘贴角色、场地、姿态参考图</p>
                    <div>
                      <button className="v8-border" onClick={pick}>
                        <Upload size={15} />
                        从电脑选择
                      </button>
                      <button onClick={() => show('canvas')}>从画布或素材库选图</button>
                    </div>
                  </>
                )}
              </div>
            ) : (
              <div className="sp-mosaic" data-count={Math.min(6, visible.length)}>
                {visible.map((r, i) => (
                  <button
                    key={r.id}
                    className={'sp-art' + (over === r.id ? ' over' : '')}
                    draggable
                    onClick={() => select(r)}
                    aria-label={'查看参考 ' + (i + 1) + ' ' + r.label}
                    title={r.note || r.label}
                    onDragStart={(e) => {
                      setDrag(r.id)
                      e.dataTransfer.setData('text/plain', r.id)
                      e.dataTransfer.effectAllowed = 'move'
                    }}
                    onDragOver={(e) => {
                      if (drag) {
                        e.preventDefault()
                        setOver(r.id)
                      }
                    }}
                    onDragEnd={() => {
                      setDrag('')
                      setOver('')
                    }}
                    onDrop={(e) => {
                      if (drag) {
                        e.stopPropagation()
                        e.preventDefault()
                        place(drag, r.id)
                        setDrag('')
                        setOver('')
                      }
                    }}
                  >
                    <Picture item={r} />
                    <span className="sp-pic-label">{r.label === '其他' ? '参考' : r.label}</span>
                    <ZoomIn size={17} />
                  </button>
                ))}
              </div>
            )}
            <div className="sp-art-foot">
              <span>
                {refs.some((r) => r.source.startsWith('tide:'))
                  ? '含样片概念图 · 仅作视觉参考'
                  : '参考图保存在本机演示素材库'}
              </span>
              {refs.length > 0 && <span>拖动排序 · 点击批注或转分镜</span>}
            </div>
            <div className="sp-notes">
              {(
                [
                  ['character', '角色造型', '人物气质、服装或道具', '角色'],
                  ['place', '场地构想', '现场与目标环境有何差别？', '场景'],
                ] as const
              ).map(([key, label, hint, tag]) => (
                <section key={key}>
                  <div className="sp-heading">
                    <h3>{label}</h3>
                    {refs.some((r) => r.label === tag) && (
                      <button
                        className="sp-text"
                        onClick={() => select(refs.find((r) => r.label === tag)!)}
                      >
                        看参考 <ChevronRight size={13} />
                      </button>
                    )}
                  </div>
                  <Note label={label} value={plan[key]} hint={hint} change={(v) => update({ [key]: v })} />
                </section>
              ))}
            </div>
            <div className="sp-delegate">
              {ask(
                '起草一组分镜',
                '按故事与安排设计一组构图有变化的照片。用 write_plan 追加镜头，保留已有方案，补动作、用光和补拍。',
              )}
              {ask(
                '委托场景预演',
                '请读画布和已有场景，按故事给未关联镜头搭建共用的 3D 大型、人物姿态和机位。保留已有对象、机位和动作，再关联到策划。',
              )}
            </div>
          </main>
          <aside>
            <section className="sp-facts">
              <div className="sp-heading">
                <h3>拍摄安排</h3>
                <button className="sp-text" onClick={() => show('details')}>
                  <Settings2 size={15} />
                  调整
                </button>
              </div>
              <button className="sp-row" onClick={() => show('details')}>
                <Camera size={16} />
                <span>{board.category || '选择拍摄类型'}</span>
                <small>{board.target ? board.target + ' 张目标' : plan.shots.length + ' 镜'}</small>
              </button>
              <button className="sp-row" onClick={() => show('details')}>
                <MapPin size={16} />
                <span>{board.location || '添加实拍地点'}</span>
              </button>
              <button className="sp-row" onClick={() => show('details')}>
                <CalendarDays size={16} />
                <span>{[board.day, board.start].filter(Boolean).join(' ') || '选择拍摄时间'}</span>
              </button>
              <button className="sp-row" onClick={() => show('details')}>
                <Clock3 size={16} />
                <span>{board.minutes ? board.minutes + ' 分钟' : '预估时长'}</span>
              </button>
              <Note
                label="现场约束"
                value={plan.limits}
                hint="记录时间限制、动作禁忌…"
                change={(limits) => update({ limits })}
              />
            </section>
            <Checklist plan={plan} board={board} update={update} />
            {ask(
              '一起梳理',
              '根据我的创意与现场限制，整理准备事项，一行一项。保留已完成事项，只编辑 prep。',
            )}
          </aside>
        </div>
      </section>
      {modal === 'details' && <Arrangement board={board} save={set} close={() => show('')} />}
      {modal === 'canvas' && (
        <SourcePicker
          canvas={canvas}
          refs={refs}
          close={() => show('')}
          pick={pick}
          take={(r) => {
            set({ refs: [...refs, r] })
            filterBy('')
            select(r)
          }}
        />
      )}
      {focus && (
        <Dialog
          title={'视觉参考　' + (refs.indexOf(focus) + 1) + ' / ' + refs.length}
          close={() => show('')}
        >
          <button
            aria-label="放大或缩小参考"
            className={'sp-lightbox' + (large ? ' large' : '')}
            onClick={() => expand(!large)}
          >
            <Picture item={focus} />
          </button>
          <div className="sp-quick">
            {groups.map((t) => (
              <button
                key={t}
                aria-pressed={focus.label === t}
                onClick={() => {
                  patch(focus, { label: t })
                  filterBy('')
                }}
              >
                {t}
              </button>
            ))}
          </div>
          <label>
            想借鉴什么？
            <textarea
              aria-label="参考批注"
              rows={2}
              value={focus.note}
              placeholder="例如，借用逆光和衣摆的方向，动作另设计"
              onChange={(e) => patch(focus, { note: e.target.value })}
            />
          </label>
          {plan.shots.length > 0 && (
            <label>
              关联已有镜头
              <select
                aria-label="关联已有镜头"
                value=""
                onChange={(e) => {
                  const shot = plan.shots.find((s) => s.id === e.target.value)
                  if (!shot) return
                  if (
                    shot.reference &&
                    shot.reference !== focus.id &&
                    !confirm('更换「' + shot.name + '」的参考图？原图仍会留在创意板。')
                  )
                    return
                  update({
                    shots: plan.shots.map((s) => (s.id === shot.id ? { ...s, reference: focus.id } : s)),
                  })
                  go(shot.id)
                }}
              >
                <option value="">选择要使用这张图的分镜</option>
                {plan.shots.map((s, i) => (
                  <option key={s.id} value={s.id}>
                    {i + 1}　{s.name}
                    {s.reference === focus.id ? ' · 已关联' : ''}
                  </option>
                ))}
              </select>
            </label>
          )}
          <footer>
            {[-1, 1].map((by) => (
              <button
                key={by}
                aria-label={by < 0 ? '前移参考' : '后移参考'}
                disabled={!refs[refs.indexOf(focus) + by]}
                onClick={() => place(focus.id, refs[refs.indexOf(focus) + by].id)}
              >
                {by < 0 ? <ArrowUp size={16} /> : <ArrowDown size={16} />}
              </button>
            ))}
            <button
              title="从参考板移除"
              aria-label="移除参考"
              onClick={() => {
                drop(focus)
                filterBy('')
              }}
            >
              <Trash2 size={15} />
            </button>
            <button className="primary" onClick={() => create(focus)}>
              <Plus size={15} />
              用这张图建分镜
            </button>
          </footer>
        </Dialog>
      )}
    </div>
  )
}
function Arrangement({
  board,
  save,
  close,
}: {
  board: Board
  save: (patch: Partial<Board>) => void
  close: () => void
}) {
  const [draft, change] = useState(board)
  return (
    <Dialog title="拍摄安排" close={close}>
      <form
        className="sp-arrange"
        onSubmit={(e) => {
          e.preventDefault()
          const { category, location, day, start, minutes, target } = draft
          save({ category, location, day, start, minutes, target })
          close()
        }}
      >
        <div className="sp-quick">
          {categories.map((t) => (
            <button
              key={t}
              type="button"
              aria-pressed={draft.category === t}
              onClick={() => change({ ...draft, category: t })}
            >
              {t}
            </button>
          ))}
        </div>
        <label>
          实拍地点
          <input
            value={draft.location}
            onChange={(e) => change({ ...draft, location: e.target.value })}
            placeholder="例如，展馆北门外侧"
          />
        </label>
        <div className="sp-half">
          {(
            [
              ['day', '日期', 'date'],
              ['start', '开始时间', 'time'],
              ['minutes', '可用时间（分钟）', 'number'],
              ['target', '交付张数', 'number'],
            ] as const
          ).map(([key, title, type]) => (
            <label key={key}>
              {title}
              <input
                type={type}
                min={type === 'number' ? 1 : undefined}
                value={draft[key]}
                onChange={(e) => change({ ...draft, [key]: e.target.value })}
              />
            </label>
          ))}
        </div>
        <footer>
          <button type="button" onClick={close}>
            取消
          </button>
          <button className="primary">
            <Check size={16} />
            保存安排
          </button>
        </footer>
      </form>
    </Dialog>
  )
}

function SourcePicker({
  canvas,
  refs,
  close,
  pick,
  take,
}: {
  canvas: Canvas
  refs: Reference[]
  close: () => void
  pick: () => void
  take: (r: Reference) => void
}) {
  const local = canvas.nodes
    .filter((n) => n.metadata.type_key === 'core.image' && n.data.content_revision_id)
    .map((n) => ({ source: n.data.content_revision_id!, title: n.metadata.title || '图片' }))
  const [library, set] = useState(!local.length)
  const [q, type] = useState('')
  const [cursor, page] = useState('')
  const [assets, show] = useState<AssetPage>()
  const [error, fail] = useState('')
  useEffect(() => {
    if (!library) return
    const ac = new AbortController()
    const timer = setTimeout(() => {
      const params = new URLSearchParams({ kind: 'image', limit: '12' })
      if (q.trim()) params.set('q', q.trim())
      if (cursor) params.set('cursor', cursor)
      void read<AssetPage>('/assets?' + params.toString(), ac.signal)
        .then((data) => {
          if (!ac.signal.aborted) {
            show(data)
            fail('')
          }
        })
        .catch((e) => {
          if (!ac.signal.aborted) fail(e.message)
        })
    }, 150)
    return () => {
      clearTimeout(timer)
      ac.abort()
    }
  }, [q, cursor, library])
  const list = library
    ? (assets?.items ?? [])
        .filter((x) => !x.unavailable)
        .map((a) => ({ source: a.content_revision_id, title: a.title }))
    : local
  return (
    <Dialog title="选择视觉参考" close={close}>
      <div className="sp-quick">
        <button aria-pressed={!library} onClick={() => set(false)}>
          当前画布
        </button>
        <button aria-pressed={library} onClick={() => set(true)}>
          素材库
        </button>
      </div>
      {library && (
        <input
          aria-label="搜索素材"
          placeholder="按名称查找图片"
          value={q}
          onChange={(e) => {
            type(e.target.value)
            page('')
          }}
        />
      )}
      {library && error && <p role="alert">{error}</p>}
      {!list.length && (
        <p>{!library ? '当前画布还没有图片节点。' : !assets ? '正在读取素材…' : '没有匹配的图片。'}</p>
      )}
      <div className="sp-source-list">
        {list.map(({ source, title }, index) => {
          const r = { id: crypto.randomUUID(), source, label: '其他', note: title }
          const exists = refs.some((it) => it.source === source)
          return (
            <button key={source + index} disabled={exists} onClick={() => take(r)}>
              <Picture item={r} />
              <span>{exists ? '已添加' : title}</span>
            </button>
          )
        })}
      </div>
      <footer>
        {library && cursor && <button onClick={() => page('')}>回首页</button>}
        {library && assets?.next_cursor && (
          <button onClick={() => page(assets.next_cursor!)}>下一页</button>
        )}
        <button className="primary" onClick={pick}>
          从电脑选择
        </button>
      </footer>
    </Dialog>
  )
}
