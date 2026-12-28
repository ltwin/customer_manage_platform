import { inspirationKey } from '../shootbinding/version.ts'
import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowDownWideNarrow,
  ArrowRight,
  Bookmark,
  Check,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Heart,
  Images,
  LoaderCircle,
  Search,
  X,
} from 'lucide-react'
import { currentAccount, send } from '../creative-canvas/editor/api.ts'
import type { ResultProps } from '../creative-canvas/editor/documentExtension.ts'
import { useThumbnails } from '../creative-canvas/editor/MediaView.tsx'
import { RoomContext } from '../shootroom/host.ts'
import { completed } from '../shootroom/takes.ts'
import { useStudies } from '../shootstudio/useStudies.ts'
import type { Topic, TopicGroup, SocialPage } from '../shootstudio/social.ts'
import { keep, saved, researchLines, readChoices } from '../shootset/choices.ts'
import {
  chosen,
  collect,
  handle,
  keyOf,
  locator,
  maxPicks,
  message,
  orders,
  shapes,
  sorted,
  type Draft,
  type Photo,
  type Shape,
  type Order,
} from './picker.ts'
import { fetchCanvas } from '../shootexpo/data.ts'
import './picker.css'
import { inspirationStudio } from '../shootbinding/version.ts'
import { Inspiration } from '../inspiration/Inspiration.tsx'

const api = '/v28/social/'
const skip = '本次跳过视觉调研，使用现有资料继续规划'
const empty: Photo[] = []
export type Input = {
  channels?: Topic[]
  plan?: TopicGroup[]
  shots?: TopicGroup[]
  canvas: string
  close: () => void
  record?: string
  pages?: SocialPage[]
  initial?: Photo[]
  locked?: boolean
  conversation?: string
  standalone?: boolean
}
export function SharedPictures({ canvas, request }: ResultProps) {
  const room = useContext(RoomContext)
  const ids = request?.some(
    (b) => b.type === 'text' && b.text?.trimStart().startsWith('我选择了以下搜索结果'),
  )
    ? request.flatMap((b) => (b.type === 'content_ref' && b.ref_id ? [b.ref_id] : []))
    : []
  const nodes = ids.map((id) =>
    canvas.nodes.find((n) => n.data.content_revision_id === id && n.content?.kind === 'image'),
  )
  const thumbs = useThumbnails(nodes.map((n) => n?.content))
  if (!ids.length) return null
  return (
    <div className="sp-shared" aria-label="已发送的画布引用">
      {nodes.map((node, i) => (
        <button
          type="button"
          key={i}
          disabled={!node}
          title={node?.metadata.title ?? '图片已变更'}
          onClick={() => node && room.current?.host.focus?.([node.id], true)}
        >
          {thumbs[ids[i]] ? <img src={thumbs[ids[i]]} alt={'图片 ' + (i + 1)} /> : <Images size={15} />}
          <span>{i + 1}</span>
        </button>
      ))}
    </div>
  )
}
export function PickerTurn(p: ResultProps) {
  const room = useContext(RoomContext)
  const social = completed(p.blocks, ['search_social'])
  const invites = inspirationStudio ? completed(p.blocks, ['present_search_results']) : []
  const rows = [...social, ...invites, ...completed(p.blocks, ['preview_web_images', 'select_references'])]
  const { groups, shots, channels, pages, items, selections, failed, retry } = useStudies(
    rows,
    !p.running && !!(social.length || invites.length),
  )
  const [open, show] = useState(false)
  const run = p.blocks[0]?.run_id
  const record = [
    inspirationStudio ? inspirationKey : 'social28',
    currentAccount(),
    p.canvas.id,
    p.conversation,
    run,
  ].join('.')
  const active = !!p.latest && !p.readOnly && !p.running
  const presented = completed(p.blocks, ['present_search_results']).length > 0
  const auto =
    active &&
    (!!p.succeeded || (inspirationStudio && selections.length > 0)) &&
    (pages.length > 0 || channels.length > 0) &&
    (presented || selections.length > 0) &&
    !failed
  const requested = p.request?.some(
    (b) =>
      b.type === 'text' &&
      [researchLines.xiaohongshu, researchLines.pinterest, researchLines.both].some((line) =>
        b.text?.includes(line),
      ),
  )
  const standalone = p.request?.some(
    (b) => b.type === 'skill_ref' && b.skill?.display_name?.includes('视觉调研'),
  )
  useEffect(() => {
    if (!auto || !run || saved(record + '.shown', false)) return
    if (!p.sentAt || Math.abs(Date.now() - Date.parse(p.sentAt)) > 15 * 60 * 1000) return
    keep(record + '.shown', true)
    show(true)
  }, [auto, run, record, p.sentAt])
  if (
    p.running ||
    !run ||
    (!social.length &&
      !invites.length &&
      !(active && requested && p.canvas.nodes.some((n) => n.metadata.type_key === 'core.character')))
  )
    return null
  const order = readChoices(p.request?.find((b) => b.type === 'text')?.text ?? '')?.order
  const confirmed = shots.length
    ? shots
    : order?.map(({ id }, i) => ({ id, label: groups.find((g) => g.id === id)?.label ?? String(i + 1) }))
  const initial = collect(pages, items, selections)
  const n = initial.filter((x) => x.use).length
  return (
    <section className="sp-event">
      <div>
        <Images size={17} />
        <strong>{inspirationStudio ? '灵感搜索' : '社媒搜索'}</strong>
        <span>
          {initial.length
            ? initial.length + ' 张 · 推荐 ' + n + ' 张'
            : failed
              ? '记录未就绪'
              : social.length
                ? '正在读取'
                : channels.length
                  ? channels.length + ' 个方向'
                  : '未取得参考'}
        </span>
      </div>
      <div>
        {failed && (
          <button type="button" onClick={retry}>
            重读
          </button>
        )}
        {active && !standalone && (
          <button
            type="button"
            onClick={() => room.current?.follow(skip, 'shoot-set', true, undefined, p.conversation)}
          >
            本次跳过
          </button>
        )}
        <button
          type="button"
          className="sp-main"
          disabled={!!social.length && !pages.length && !failed}
          onClick={() => show(true)}
        >
          {active ? '选择参考' : '查看结果'}
        </button>
      </div>
      {open && (
        <Picker
          key={record}
          channels={channels}
          plan={groups}
          shots={standalone ? undefined : confirmed}
          canvas={p.canvas.id}
          initial={initial}
          pages={pages}
          record={record}
          conversation={p.conversation}
          locked={!active}
          standalone={standalone}
          close={() => show(false)}
        />
      )}
    </section>
  )
}

const cache = new Map<string, string>()
function Preview({ photo: p, canvas, large = false }: { photo: Photo; canvas: string; large?: boolean }) {
  const ref = useRef<HTMLSpanElement>(null)
  const key = [currentAccount(), canvas, p.id].join('.')
  const [src, set] = useState(cache.get(key))
  const [error, fail] = useState(false)
  useEffect(() => {
    const node = ref.current
    if (!node || src) return
    const ctl = new AbortController()
    const obs = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return
        obs.disconnect()
        const account = currentAccount()
        if (!account) return
        const hit = cache.get(key)
        if (hit) {
          set(hit)
          return
        }
        void send<{ image: string }>(
          account,
          api + 'image',
          JSON.stringify({ canvas, items: [locator(p)] }),
          crypto.randomUUID(),
          ctl.signal,
        )
          .then((result) => {
            if (ctl.signal.aborted) return
            const data = 'data:image/jpeg;base64,' + result.image
            if (cache.size >= 100) cache.delete(cache.keys().next().value!)
            cache.set(key, data)
            set(data)
          })
          .catch(() => {
            if (!ctl.signal.aborted) fail(true)
          })
      },
      { rootMargin: '60px' },
    )
    obs.observe(node)
    return () => {
      ctl.abort()
      obs.disconnect()
    }
  }, [key, canvas, p, src])
  const sample = p.sample
  return (
    <span ref={ref} className={'sp-preview' + (large ? ' big' : '')}>
      {src ? (
        <img src={src} alt={p.title} />
      ) : sample?.image ? (
        <span
          style={{
            backgroundImage: 'url(' + sample.image + ')',
            backgroundPosition: sample.position,
            backgroundSize: sample.size,
          }}
        />
      ) : error ? (
        '暂无预览'
      ) : (
        <LoaderCircle className="sp-spin" size={16} />
      )}
    </span>
  )
}

const allTabs = { rec: '助手推荐', all: '全部图片', chosen: '已选' }
type Tab = keyof typeof allTabs
export function Picker(props: Input) {
  return inspirationStudio ? <Inspiration {...props} /> : <LegacyPicker {...props} />
}
function LegacyPicker({
  canvas,
  record,
  initial = empty,
  pages = [],
  close,
  locked,
  conversation,
  standalone,
}: Input) {
  const dialog = useRef<HTMLDialogElement>(null)
  const room = useContext(RoomContext)
  const account = currentAccount()
  const storage = record ?? ['social28', account, canvas, 'manual'].join('.')
  const suggestions = useMemo(() => initial.filter((p) => p.use), [initial])
  const recommended = locked ? [] : suggestions.slice(0, maxPicks).map((x) => x.id)
  const [tab, switchTab] = useState<Tab>(suggestions.length ? 'rec' : 'all')
  const [extra, add] = useState<SocialPage[]>(() => saved(storage + '.extra', []))
  const [draft, update] = useState<Draft>(() => saved(storage, { ids: recommended, note: '', notes: {} }))
  const [text, type] = useState('')
  const [query, filter] = useState('')
  const [order, sort] = useState<Order>('default')
  const [shape, crop] = useState<Shape>('any')
  const [active, focus] = useState('')
  const [busy, wait] = useState('')
  const [error, say] = useState('')
  const [notify, tell] = useState(!!record)
  const [refresh, requestRefresh] = useState('')
  const [failed, report] = useState<string[]>([])
  const [fallback, allowFallback] = useState<string[]>([])
  const [usePreview, substitute] = useState<string[]>([])
  const [operation, renew] = useState(() => crypto.randomUUID())
  const hold = useRef(false)
  const grid = useRef<HTMLDivElement>(null)
  const pool = useMemo(() => {
    const unique = new Map(initial.map((x) => [x.id, x]))
    for (const item of collect([...extra].reverse(), [], [])) {
      const old = unique.get(item.id)
      unique.set(item.id, old ? { ...item, use: old.use } : item)
    }
    return [...unique.values()]
  }, [initial, extra])
  const all = [...pages, ...extra]
  const queries = [...new Set(all.map((p) => p.query))]
  const batch = all.filter((p) => !query || p.query === query)
  const last = batch.at(-1)
  const indices = new Set(batch.flatMap((p) => p.items.map((i) => i.image_id)))
  const filtered = pool.filter((i) => !query || indices.has(i.id))
  const selected = chosen(pool, draft.ids)
  const visible = tab === 'rec' ? suggestions : tab === 'chosen' ? selected : sorted(filtered, order, shape)
  const metric = order === 'likes' || order === 'favorites' ? order : null
  const detail = pool.find((i) => i.id === active)
  const change = (d: Partial<Draft>) => {
    const next = { ...draft, ...d }
    update(next)
    keep(storage, next)
    if (d.ids) {
      say('')
      renew(crypto.randomUUID())
      report([])
    }
  }
  const toggle = (id: string) => {
    if (draft.ids.includes(id)) change({ ids: draft.ids.filter((i) => i !== id) })
    else if (draft.ids.length >= maxPicks) say('一次最多选择 8 张，请先取消一张。')
    else change({ ids: [...draft.ids, id] })
  }
  const move = (by: number) => {
    const i = visible.findIndex((x) => x.id === active)
    if (visible.length) focus(visible[(i + by + visible.length) % visible.length].id)
  }
  const done = () => {
    if (!hold.current) close()
  }
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  function choose(q: string) {
    requestRefresh('')
    type(q)
    filter(q)
    switchTab('all')
    grid.current?.scrollTo(0, 0)
  }
  async function search(more = false) {
    const q = keyOf(more ? query : text)
    if (locked || hold.current || !account || !q) return
    if (!more && queries.includes(q) && refresh !== q) {
      choose(q)
      requestRefresh(q)
      say('已打开当前记录。如需重新检索，请再次点击搜索，将按次计费。')
      return
    }
    hold.current = true
    requestRefresh('')
    wait('搜索中')
    say('')
    try {
      const data = await send<SocialPage>(
        account,
        api + 'search',
        JSON.stringify({
          canvas,
          query: { platform: 'xiaohongshu', query: q },
          previous: more && last ? handle(last) : undefined,
        }),
        crypto.randomUUID(),
      )
      const next = [...extra, data]
      add(next)
      keep(storage + '.extra', next)
      if (!more) {
        choose(q)
        sort('default')
        crop('any')
      }
      if (!data.items.length) say('没有更多结果，试试换一个关键词。')
    } catch (e) {
      say(e instanceof Error ? e.message : '搜索失败，请稍后重试')
    } finally {
      hold.current = false
      wait('')
    }
  }
  async function commit(previews = usePreview) {
    if (!account || locked || hold.current || !selected.length) return
    if (selected.length !== draft.ids.length) {
      say('部分选择已过期，请清空后重新选择。')
      return
    }
    const host = room.current?.host
    if (!host || host.canvas.id !== canvas || host.agentState) {
      say('请等原画布上的任务完成后再导入。')
      return
    }
    hold.current = true
    wait('正在加入画布')
    say('')
    try {
      const r = await send<{
        items: {
          node_id?: string
          content_revision_id?: string
          status: string
          reason?: string
          fallback?: boolean
        }[]
      }>(
        account,
        api + 'import',
        JSON.stringify({
          canvas,
          items: selected.map((p) => ({ ...locator(p), use_preview: previews.includes(p.id) })),
        }),
        operation,
      )
      const same = () => room.current?.host.canvas.id === canvas && currentAccount() === account
      if (!same()) return
      const ids = r.items.flatMap((x) => (x.node_id ? [x.node_id] : []))
      host.refresh(ids)
      const missing = selected.filter((_, i) => !r.items[i]?.node_id)
      if (missing.length) {
        report(missing.map((x) => x.id))
        renew(crypto.randomUUID())
        allowFallback(selected.filter((_, i) => r.items[i]?.fallback).map((i) => i.id))
        const reasons = selected.flatMap((_, i) =>
          !r.items[i]?.node_id
            ? ['图 ' + (i + 1) + (r.items[i]?.reason === 'too_large' ? ' 原图过大' : ' 导入失败')]
            : [],
        )
        say(reasons.join('、') + '。' + (ids.length ? '已保留成功项。' : '') + '可重试或移除，尚未发送。')
        return
      }
      if (notify) {
        const doc = await fetchCanvas(canvas)
        const nodes = r.items.map((v) =>
          doc.nodes.find(
            (n) =>
              n.id === v.node_id &&
              n.data.content_revision_id === v.content_revision_id &&
              n.content?.kind === 'image',
          ),
        )
        if (!same() || room.current?.host.agentState || nodes.some((n) => !n))
          throw Error('已加入画布，部分引用已变动，请核对后重试。')
        room.current?.follow(
          message(selected, draft),
          record && !standalone ? 'shoot-set' : 'visual-research',
          true,
          nodes.filter((n) => !!n),
          conversation,
        )
      }
      if (!record) {
        keep(storage, { ids: [], note: '', notes: {} })
      }
      close()
    } catch (e) {
      say(e instanceof Error ? e.message : '导入失败，请检查原图并重试。')
    } finally {
      hold.current = false
      wait('')
    }
  }
  const counts = { rec: suggestions.length, all: pool.length, chosen: draft.ids.length }
  return createPortal(
    <dialog
      className="sp-window"
      ref={dialog}
      aria-label="社媒搜索"
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (detail && !(e.target instanceof HTMLTextAreaElement)) {
          if (e.key === 'ArrowLeft') move(-1)
          if (e.key === 'ArrowRight') move(1)
        }
      }}
      onCancel={(e) => {
        e.preventDefault()
        if (detail) focus('')
        else done()
      }}
    >
      <header>
        <h2>社媒搜索</h2>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void search()
          }}
        >
          <span>小红书</span>
          <input
            value={text}
            maxLength={100}
            onChange={(e) => {
              requestRefresh('')
              type(e.target.value)
            }}
            placeholder="输入公开关键词 · 按次计费"
            aria-label="搜索公开图片"
            disabled={!!busy || locked}
          />
          <button disabled={!text.trim() || !!busy || locked} aria-label="搜索">
            <Search size={18} />
          </button>
        </form>
        <button type="button" aria-label="收起并保留选择" disabled={!!busy} onClick={done}>
          <X size={19} />
        </button>
      </header>
      <nav>
        {(Object.keys(allTabs) as Tab[]).map((t) =>
          !counts.rec && t === 'rec' ? null : (
            <button
              key={t}
              aria-pressed={tab === t}
              onClick={() => {
                switchTab(t)
                grid.current?.scrollTo(0, 0)
              }}
            >
              {allTabs[t]} <span>{counts[t]}</span>
            </button>
          ),
        )}
      </nav>
      <div className="sp-scroll" ref={grid}>
        {tab === 'all' && !!pool.length && (
          <>
            <div className="sp-queries">
              {['', ...queries].map((q) => (
                <button
                  key={q}
                  aria-pressed={query === q}
                  onClick={() => {
                    choose(q)
                    sort('default')
                    crop('any')
                  }}
                >
                  {q || '全部'}
                </button>
              ))}
            </div>
            <div className="sp-filter">
              <label>
                <ArrowDownWideNarrow size={15} />
                <select aria-label="排序" value={order} onChange={(e) => sort(e.target.value as Order)}>
                  {(Object.keys(orders) as Order[]).map((k) => (
                    <option
                      key={k}
                      value={k}
                      disabled={
                        k === 'recommended'
                          ? !suggestions.length
                          : (k === 'likes' || k === 'favorites') && !filtered.some((x) => x[k] != null)
                      }
                    >
                      {orders[k]}
                    </option>
                  ))}
                </select>
              </label>
              <select aria-label="画幅" value={shape} onChange={(e) => crop(e.target.value as Shape)}>
                {(Object.keys(shapes) as Shape[]).map((k) => (
                  <option key={k} value={k}>
                    {shapes[k]}
                  </option>
                ))}
              </select>
              <small>
                {visible.length} 张 · {metric ? '按原帖统计，缺数据置后' : '仅排列已加载的结果'}
              </small>
            </div>
          </>
        )}
        <div className="sp-grid">
          {visible.map((p) => {
            const i = draft.ids.indexOf(p.id)
            return (
              <article
                key={p.id}
                style={{
                  flexGrow: Math.min(2.1, Math.max(0.52, p.aspect)),
                  flexBasis: 'calc(var(--row) * ' + Math.min(2.1, Math.max(0.52, p.aspect)) + ')',
                }}
                data-picked={i >= 0}
                data-id={p.id}
              >
                <button
                  className="sp-view"
                  aria-label={'放大 · ' + p.title}
                  type="button"
                  onClick={() => focus(p.id)}
                  style={{ aspectRatio: Math.min(2.1, Math.max(0.52, p.aspect)) }}
                >
                  <Preview canvas={canvas} photo={p} />
                  {tab === 'all' && metric ? (
                    <small>
                      {metric === 'likes' ? <Heart size={13} /> : <Bookmark size={13} />}
                      {p[metric]?.toLocaleString() ?? '—'}
                    </small>
                  ) : p.use && tab === 'all' ? (
                    <small>推荐</small>
                  ) : null}
                </button>
                <button
                  disabled={locked || !!busy}
                  className="sp-tick"
                  aria-label={(i >= 0 ? '取消选择' : '选中') + ' · ' + p.title}
                  aria-pressed={i >= 0}
                  onClick={() => toggle(p.id)}
                >
                  {i >= 0 ? i + 1 : ''}
                </button>
                <p title={p.use || p.title}>{failed.includes(p.id) ? '导入失败' : p.use || p.title}</p>
              </article>
            )
          })}
        </div>
        {!visible.length && (
          <section className="sp-empty">
            <Images size={34} />
            <strong>
              {!pool.length ? '找一些创作参考' : tab === 'chosen' ? '还没有选图' : '没有符合条件的图片'}
            </strong>
            <small>
              {!pool.length
                ? '输入公开关键词搜索小红书，按次计费。'
                : tab === 'chosen'
                  ? '点击图片右上角即可选择。'
                  : '试试其他画幅或换个关键词。'}
            </small>
          </section>
        )}
        {tab === 'all' && last?.next_cursor && (!query ? queries.length === 1 : true) && !locked && (
          <button type="button" className="sp-more" disabled={!!busy} onClick={() => void search(true)}>
            加载更多 · 按次计费
          </button>
        )}
      </div>
      {error && (
        <div className="sp-error" role="alert">
          {error}
          {fallback.length > 0 && failed.length > 0 && (
            <button
              type="button"
              disabled={!!busy}
              onClick={() => {
                const ids = [...usePreview, ...fallback]
                substitute(ids)
                void commit(ids)
              }}
            >
              失败项改用预览图并{notify ? '发送' : '导入'}
            </button>
          )}
        </div>
      )}
      {!locked && (
        <footer>
          <span>
            已选 {draft.ids.length} / {maxPicks}
          </span>
          <div className="sp-tray">
            {selected.map((p, i) => (
              <button
                key={p.id}
                type="button"
                title={'移除图片 ' + (i + 1)}
                disabled={!!busy}
                onClick={() => toggle(p.id)}
              >
                <Preview canvas={canvas} photo={p} />
                <small>{i + 1}</small>
              </button>
            ))}
          </div>
          <button
            type="button"
            disabled={!!busy}
            onClick={() => change({ ids: draft.ids.length ? [] : recommended })}
          >
            {draft.ids.length ? '清空' : suggestions.length ? '恢复推荐' : ''}
          </button>
          {!record && (
            <label>
              <input
                type="checkbox"
                checked={notify}
                disabled={!!busy}
                onChange={(e) => tell(e.target.checked)}
              />{' '}
              同时发送给助手
            </label>
          )}
          {notify && (
            <input
              className="sp-note"
              disabled={!!busy}
              value={draft.note}
              maxLength={400}
              onChange={(e) => change({ note: e.target.value })}
              placeholder="补充要求（可选）"
              aria-label="整组备注"
            />
          )}
          <button className="sp-main" disabled={!!busy || !selected.length} onClick={() => void commit()}>
            {busy || (notify ? '加入画布并发送' : '加入画布')}
            <ArrowRight size={16} />
          </button>
        </footer>
      )}
      {detail && (
        <div className="sp-detail">
          <div className="sp-stage">
            <Preview key={detail.id} photo={detail} canvas={canvas} large />
            <button aria-label="上一张" onClick={() => move(-1)}>
              <ChevronLeft />
            </button>
            <button aria-label="下一张" onClick={() => move(1)}>
              <ChevronRight />
            </button>
          </div>
          <aside>
            <button className="sp-back" onClick={() => focus('')} aria-label="返回选图">
              <X />
            </button>
            <a href={detail.link} target="_blank" rel="noreferrer">
              小红书原帖 <ExternalLink size={13} />
            </a>
            <h3>{detail.title}</h3>
            <small>
              {detail.author} · 点赞 {detail.likes ?? '—'} · 收藏 {detail.favorites ?? '—'}
            </small>
            {detail.use && <p>{detail.use}</p>}
            {!locked && (
              <>
                {notify && (
                  <textarea
                    value={draft.notes[detail.id] || ''}
                    placeholder="想借鉴什么？（可选）"
                    aria-label="图片备注"
                    maxLength={180}
                    onChange={(e) => change({ notes: { ...draft.notes, [detail.id]: e.target.value } })}
                  />
                )}
                <button
                  className="sp-main"
                  disabled={!!busy || (!draft.ids.includes(detail.id) && draft.ids.length >= maxPicks)}
                  onClick={() => toggle(detail.id)}
                >
                  {draft.ids.includes(detail.id) ? (
                    <>
                      <Check size={15} />
                      已选中 · 移除
                    </>
                  ) : draft.ids.length >= maxPicks ? (
                    '已选满 8 张'
                  ) : (
                    '选为参考'
                  )}
                </button>
              </>
            )}
          </aside>
        </div>
      )}
    </dialog>,
    document.body,
  )
}
