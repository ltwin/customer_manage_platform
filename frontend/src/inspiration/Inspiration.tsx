import { inspirationKey } from '../shootbinding/version.ts'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowRight,
  Check,
  Compass,
  Images,
  LoaderCircle,
  Search,
  Sparkles,
  X,
  ChevronRight,
  ChevronLeft,
  ExternalLink,
  Layers,
} from 'lucide-react'
import { currentAccount } from '../creative-canvas/editor/api.ts'
import type { Input } from '../shootsearch/Picker.tsx'
import { chosen, maxPicks, shapes, type Draft, type Shape, type Photo } from '../shootsearch/picker.ts'
import { saved, keep } from '../shootset/choices.ts'
import { brand, ranks, type Rank } from './session.ts'
import { useBrowser } from './useBrowser.ts'
import { usePlacement } from './usePlacement.ts'
import { Waterfall } from './Waterfall.tsx'
import { Media } from './Media.tsx'
import { aiLabel, metadata } from './similar.ts'
import { openSource } from './source.ts'
import './inspiration.css'
const none: never[] = []
export function Inspiration(props: Input) {
  const { canvas, initial = none, record, pages = none, channels = none, locked = false, close } = props
  const scope = record ?? [inspirationKey, currentAccount(), canvas, 'manual'].join('.')
  const feed = useBrowser(scope, canvas, pages, initial, channels, locked)
  const { view, switchTo, rank, shape, choose, current } = feed
  const rec = initial.filter((p) => p.use)
  const [draft, update] = useState<Draft>(() =>
    saved(scope, { ids: locked ? [] : rec.slice(0, maxPicks).map((p) => p.id), notes: {}, note: '' }),
  )
  const selected = chosen([...feed.pool.values()], draft.ids).map(
    (p) => feed.variants.get(p.id)?.find((x) => x.page.search_id === draft.origins?.[p.id]) ?? p,
  )
  const place = usePlacement(props, selected, draft, scope)
  const root = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [text, type] = useState('')
  const [active, focus] = useState('')
  useEffect(() => {
    if (active) root.current?.querySelector<HTMLButtonElement>('.in-close')?.focus({ preventScroll: true })
  }, [active])
  const [sourceID, showOrigin] = useState('')
  const options = feed.variants.get(active) ?? []
  const detail =
    options.find((p) => p.page.search_id === sourceID) ??
    (view === 'browse'
      ? feed.activePool.get(active)
      : view === 'picks'
        ? selected.find((p) => p.id === active)
        : undefined) ??
    feed.pool.get(active)
  const related = feed.similar.groups.get(active)
  const [err, alert] = useState('')
  const list =
    view === 'picks'
      ? selected
      : view === 'explore'
        ? [...rec, ...initial.filter((x) => !x.use)]
        : view === 'rec'
          ? rec
          : feed.cards
  const siblings = related ?? (detail ? (feed.groups.get(detail.post || detail.id) ?? [detail]) : [])
  const si = siblings.findIndex((x) => x.id === active)
  const busy = !!place.busy || feed.loading || !feed.ready
  const advance = (by: number) => {
    const index = list.findIndex((x) => x.id === active)
    const i = index >= 0 ? index : list.findIndex((x) => x.post && x.post === detail?.post)
    if (list.length) focus(list[(Math.max(0, i) + by + list.length) % list.length].id)
  }
  function change(d: Partial<Draft>) {
    const next = { ...draft, ...d }
    update(next)
    keep(scope, next)
    if (d.ids) {
      place.reset()
      alert('')
    }
  }
  function toggle(id: string) {
    if (locked || place.busy) return
    if (draft.ids.includes(id)) change({ ids: draft.ids.filter((i) => i !== id) })
    else if (draft.ids.length >= maxPicks) place.say('每批最多 8 张，请先取消一张。')
    else {
      const item = active === id ? detail : view === 'browse' ? feed.activePool.get(id) : feed.pool.get(id)
      change({ ids: [...draft.ids, id], origins: { ...draft.origins, [id]: item?.page.search_id ?? '' } })
    }
  }
  const source = (p: Photo, k: 'profile' | 'source') => {
    void openSource(canvas, p, k).catch((e) => alert(e instanceof Error ? e.message : '原帖暂不可用'))
  }
  useEffect(() => {
    const el = root.current!
    el.showModal()
    return () => el.close()
  }, [])
  const browse = view === 'browse'
  const { info, isBatch, available } = feed
  const [confirm, ask] = useState('')
  const batchEnd = info && browse && !feed.problem && (
    <div className="in-batch-end">
      <span>{info.partial ? '本批提前结束，已保留可用结果' : '本批已看完'}</span>
      {info.limit < 80 &&
        !locked &&
        feed.online &&
        (confirm === info.id ? (
          <>
            <span>从头采集，可能与本批重复。另计最多 $0.162。</span>
            <button onClick={() => ask('')}>取消</button>
            <button
              onClick={() => {
                ask('')
                void feed.expandBatch()
              }}
            >
              确认采集 80 张
            </button>
          </>
        ) : (
          <button onClick={() => ask(info.id)}>扩大到 80 张…</button>
        ))}
    </div>
  )
  const more =
    feed.online && browse && feed.last?.next_cursor && !locked && !feed.problem ? feed.more : undefined
  function go(q: string, r?: Rank, site?: string) {
    choose(q, r, site)
    type('')
    focus('')
  }
  function back() {
    focus('')
    alert('')
    showOrigin('')
  }
  const itemSelected = draft.ids.includes(active)
  const searchError = browse && !detail && !locked && feed.problem
  const retrySearch = searchError && (
    <div className="in-recovery" role="alert">
      <span>{searchError.message}</span>
      <div>
        {feed.switchLabel && (
          <button className="in-primary" disabled={busy} onClick={() => go(current, 'image')}>
            {feed.switchLabel}
          </button>
        )}
        {feed.canRetry && (
          <button disabled={busy} onClick={feed.retry}>
            {feed.retryLabel}
          </button>
        )}
      </div>
    </div>
  )
  return createPortal(
    <dialog
      ref={root}
      className="in-window"
      aria-label="灵感搜索"
      onCancel={(e) => {
        e.preventDefault()
        if (detail) back()
        else if (!place.busy) close()
      }}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Escape') {
          e.preventDefault()
          if (detail) back()
          else if (!place.busy) close()
          return
        }
        if (!detail || /INPUT|TEXTAREA|SELECT/.test((e.target as HTMLElement).tagName)) return
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault()
          advance(e.key === 'ArrowLeft' ? -1 : 1)
        }
        if (e.key === ' ') {
          e.preventDefault()
          if (!e.repeat) toggle(active)
        }
      }}
    >
      <div className="in-content" data-view={view} inert={!!detail}>
        <header>
          <h2>
            <Compass size={22} />
            灵感搜索
          </h2>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              go(text || current)
            }}
          >
            {feed.platforms.length > 1 ? (
              <select
                className="in-brand"
                aria-label="搜索平台"
                disabled={busy || locked}
                value={feed.platform}
                onChange={(e) => {
                  type('')
                  feed.changePlatform(e.target.value)
                }}
              >
                {feed.platforms.map((site) => (
                  <option key={site} value={site}>
                    {brand(site)}
                  </option>
                ))}
              </select>
            ) : (
              <span className="in-brand">{brand(feed.platform)}</span>
            )}
            <input
              ref={input}
              aria-label="搜索关键词"
              disabled={locked}
              placeholder={current || (feed.pins ? '搜索动作、姿态或构图' : '搜索角色、拍摄类型或风格')}
              value={text}
              maxLength={100}
              onChange={(e) => type(e.target.value)}
            />
            <button disabled={locked || busy || !available || !(text.trim() || current)} aria-label="搜索">
              <Search size={18} />
            </button>
          </form>
          <span
            className="in-fee"
            title={isBatch ? '新词按批采集，浏览本批不另收费' : '按成功页计费，图片预览不另计搜索费'}
          >
            {!available
              ? '未启用在线搜索'
              : isBatch
                ? '新词 40 张 · ≤ $0.082'
                : feed.pins
                  ? 'SerpApi · 1 次 / 页'
                  : '约 ¥0.10 / 页 · 已用 ' + feed.points + ' 积分'}
          </span>
          <button aria-label="关闭灵感搜索" onClick={close} disabled={!!place.busy}>
            <X size={21} />
          </button>
        </header>
        {(!!feed.queries.length || !!rec.length) && (
          <nav>
            {!!initial.length && (
              <button aria-pressed={view === 'explore'} onClick={() => switchTo('explore')}>
                全部候选 {initial.length}
              </button>
            )}
            {!!rec.length && (
              <button aria-pressed={view === 'rec'} onClick={() => switchTo('rec')}>
                <Sparkles size={14} />
                助手推荐 {rec.length}
              </button>
            )}
            {feed.queries.map(({ query: q, platform: site }) => {
              const loaded = feed.all.some((p) => p.platform === site && p.query === q)
              return (
                <button
                  key={site + ':' + q}
                  disabled={busy || ((locked || !feed.configured.includes(site)) && !loaded)}
                  aria-pressed={browse && current === q && feed.platform === site}
                  onClick={() => go(q, undefined, site)}
                >
                  {feed.platforms.length > 1 && <small>{brand(site)}</small>}
                  {q}
                  {!loaded && <small>待搜</small>}
                </button>
              )
            })}
          </nav>
        )}
        {view === 'explore' && (
          <div className="in-caption">
            {rec.length ? '已将推荐放在前面 · ' : ''}切换关键词可单独浏览、排序和续页。
          </div>
        )}
        {browse && current && (
          <div className="in-filters">
            {feed.pins ? (
              <span className="in-tally">
                {info ? (
                  <>
                    已浏览 {info.seen} / {info.total} 张 ·{' '}
                    {feed.amount
                      ? '本批 $' + (feed.amount / 1e6).toFixed(5)
                      : '待结算 ≤ $' + info.reserved / 1e6}
                  </>
                ) : (
                  'Pinterest · 相关性'
                )}
              </span>
            ) : (
              <div className="in-ranks">
                {(Object.keys(ranks) as Rank[]).map((r) => (
                  <button
                    key={r}
                    disabled={busy || locked}
                    aria-pressed={rank === r}
                    onClick={() => go(current, r)}
                    title={r === 'image' ? '小红书图片搜索' : '图文笔记 · 平台排序'}
                  >
                    {ranks[r]}
                  </button>
                ))}
              </div>
            )}
            {(!info || feed.feed.length !== info.seen) && (
              <span>
                {rank === 'image'
                  ? feed.feed.length + ' 张'
                  : new Set(feed.feed.map((x) => x.post)).size + ' 篇 · ' + feed.feed.length + ' 张'}
              </span>
            )}
            {rank !== 'image' && (
              <button
                className="in-expand"
                aria-pressed={feed.expand}
                onClick={() => feed.expandAll(!feed.expand)}
              >
                <Layers size={14} />
                {feed.expand ? '按笔记' : '展开组图'}
              </button>
            )}
            {info && (
              <label title="仅隐藏本批中有平台标记的图，未标记也可能由 AI 生成。">
                <input type="checkbox" checked={feed.hideAI} onChange={(e) => feed.hide(e.target.checked)} />
                隐藏 AI 标记图
              </label>
            )}
            {info && feed.similar.hidden > 0 && (
              <button className="in-expand" aria-pressed={feed.showSimilar} onClick={feed.reveal}>
                {feed.showSimilar ? '收起近似图' : '展开近似图 +' + feed.similar.hidden}
              </button>
            )}
            <select
              aria-label="画幅"
              value={shape}
              onChange={(e) => feed.changeShape(e.target.value as Shape)}
            >
              {(Object.keys(shapes) as Shape[]).map((k) => (
                <option key={k} value={k}>
                  {shapes[k]}
                </option>
              ))}
            </select>
            {!locked && (
              <label
                title={
                  isBatch
                    ? '只加载本批已采集的结果'
                    : feed.pins
                      ? '滚到页尾时请求下一页，每页一次搜索'
                      : '滚到页尾时按次请求，每页约 0.10 元'
                }
              >
                <input
                  type="checkbox"
                  checked={feed.auto}
                  onChange={(e) => feed.automatic(e.target.checked)}
                />
                {isBatch ? '自动翻页' : '自动续页'}
              </label>
            )}
          </div>
        )}
        {view === 'picks' && (
          <div className="in-filters">
            <button onClick={() => switchTo(current ? 'browse' : 'rec')}>
              <ChevronLeft size={15} />
              返回浏览
            </button>
            <span>按选择顺序发送</span>
            <button onClick={() => change({ ids: [] })}>全部取消</button>
            {!!rec.length && (
              <button onClick={() => change({ ids: rec.slice(0, maxPicks).map((x) => x.id) })}>
                恢复推荐
              </button>
            )}
          </div>
        )}
        {browse && feed.job && !feed.problem && (
          <div className="in-recovery in-job" role="status">
            {feed.loading ? (
              <>
                <LoaderCircle className="in-spin" size={15} />
                {feed.stopping
                  ? '正在停止，核对已采集结果'
                  : '正在采集最多 ' + feed.job.limit + ' 张 · 关闭窗口仍会继续'}
                {!feed.stopping && <button onClick={() => void feed.cancelJob()}>停止采集</button>}
              </>
            ) : (
              <>
                上次采集尚未确认
                <button disabled={busy} onClick={feed.resume}>
                  查看原任务
                </button>
              </>
            )}
          </div>
        )}
        <Waterfall
          key={feed.cursorKey}
          store={scope + feed.cursorKey}
          pins={feed.pins}
          canvas={canvas}
          photos={list}
          collecting={!!feed.job}
          batch={!!info}
          loaded={feed.loaded}
          similar={browse ? feed.similar.groups : undefined}
          end={batchEnd}
          locked={locked}
          auto={feed.auto}
          more={more}
          busy={feed.loading || !feed.ready}
          groups={feed.groups}
          ids={draft.ids}
          toggle={toggle}
          focus={focus}
          favorites={rank === 'collect_count_descending'}
          failed={place.failed}
          empty={
            <section className="in-empty">
              <Images size={35} />
              {retrySearch || (
                <>
                  <h3>
                    {view === 'picks'
                      ? '还没有选图'
                      : current
                        ? '暂无匹配的作品'
                        : !available
                          ? '本机未配置搜索来源'
                          : '从一个关键词开始'}
                  </h3>
                  {view !== 'picks' && (
                    <p>
                      {!available
                        ? '仍可查看已加载的参考图。'
                        : current
                          ? '试试其他画幅或换个关键词'
                          : feed.pins
                            ? '用简短英文词搜索动作或构图参考'
                            : '搜索小红书图文，点开作品查看组图。'}
                    </p>
                  )}
                  {view === 'picks' && <button onClick={() => change({ ids: [] })}>清除失效选择</button>}
                  {!current && !locked && available && (
                    <div>
                      {(feed.pins
                        ? ['dynamic pose', 'idol dance pose', 'low angle illustration']
                        : ['漫展场照', '电影感人像', '光影构图', '建筑摄影']
                      ).map((q) => (
                        <button key={q} onClick={() => go(q)}>
                          {q}
                        </button>
                      ))}
                    </div>
                  )}
                </>
              )}
            </section>
          }
        />
        {list.length > 0 && retrySearch}
      </div>
      {detail && (
        <section className="in-detail">
          <div className="in-stage">
            <button className="in-close" aria-label="返回浏览" onClick={back}>
              <ChevronLeft size={17} />
              返回
            </button>
            <button aria-label="上一张" onClick={() => advance(-1)}>
              <ChevronLeft />
            </button>
            <Media p={detail} canvas={canvas} large />
            <button aria-label="下一张" onClick={() => advance(1)}>
              <ChevronRight />
            </button>
          </div>
          <aside>
            <button
              className="in-author"
              disabled={!detail.page.kind || detail.page.kind === 'image'}
              onClick={() => source(detail, 'profile')}
            >
              {detail.page.batch && detail.author ? '收藏者 · ' : ''}
              {detail.author || brand(detail.page.platform)}{' '}
              {detail.page.kind === 'note' && <ExternalLink size={13} />}
            </button>
            <h3>{detail.title}</h3>
            {detail.page.batch && (
              <div className="in-facts">
                {aiLabel(detail)} · 来源第 {metadata(detail)?.rank ?? detail.number} 张
              </div>
            )}
            {options.length > 1 && (
              <select
                aria-label="查看其他来源"
                value={detail.page.search_id}
                onChange={(e) => showOrigin(e.target.value)}
              >
                {options.map((x) => (
                  <option key={x.page.search_id} value={x.page.search_id}>
                    {brand(x.page.platform)} · {x.page.query} ·{' '}
                    {x.page.batch ? x.page.batch.limit + ' 张批次 · ' + aiLabel(x) : x.number}
                  </option>
                ))}
              </select>
            )}
            <p>{detail.use || siblings.find((x) => x.summary)?.summary}</p>
            <div className="in-facts">
              {[
                detail.likes != null ? detail.likes + ' 赞' : '',
                detail.favorites != null ? detail.favorites + ' 收藏' : '',
                detail.published ? new Date(detail.published * 1000).toLocaleDateString() : '',
              ]
                .filter(Boolean)
                .join('　·　')}
            </div>
            {siblings.length > 1 && (
              <>
                <small>
                  {related ? '近似图' : '组图'} {si + 1} / {siblings.length}
                </small>
                <div className="in-strip">
                  {siblings.map((x, i) => (
                    <button
                      key={x.id}
                      aria-pressed={x.id === active}
                      aria-label={'组图 ' + (i + 1)}
                      onClick={() => focus(x.id)}
                    >
                      <Media p={x} canvas={canvas} />
                    </button>
                  ))}
                </div>
              </>
            )}
            {metadata(detail)?.missing_source ? (
              <span className="in-facts">来源未提供链接</span>
            ) : (
              <button onClick={() => source(detail, 'source')}>
                {detail.page.items[detail.number - 1]?.board_only
                  ? '查看来源画板'
                  : detail.page.batch
                    ? '查看 Pin'
                    : '查看原帖'}{' '}
                <ExternalLink size={14} />
              </button>
            )}
            {!locked && (
              <>
                <textarea
                  rows={2}
                  aria-label="单图备注"
                  maxLength={180}
                  placeholder="这张图想借鉴什么？（选填）"
                  value={draft.notes[active] ?? ''}
                  onChange={(e) => change({ notes: { ...draft.notes, [active]: e.target.value } })}
                />
                {itemSelected && draft.ids.length > 1 && (
                  <div className="in-order">
                    <span>
                      发送顺序 {draft.ids.indexOf(active) + 1} / {draft.ids.length}
                    </span>
                    {[-1, 1].map((by) => (
                      <button
                        key={by}
                        disabled={!draft.ids[draft.ids.indexOf(active) + by]}
                        onClick={() => {
                          const ids = draft.ids.slice(),
                            index = ids.indexOf(active)
                          ids.splice(index, 1)
                          ids.splice(index + by, 0, active)
                          change({ ids })
                        }}
                      >
                        {by < 0 ? '前移' : '后移'}
                      </button>
                    ))}
                  </div>
                )}
                <button className="in-select" aria-pressed={itemSelected} onClick={() => toggle(active)}>
                  {itemSelected ? (
                    <>
                      <Check size={16} />
                      已选择 · 点击取消
                    </>
                  ) : (
                    '选择此图'
                  )}
                  <kbd>空格</kbd>
                </button>
              </>
            )}
            {err && <p role="alert">{err}</p>}
          </aside>
        </section>
      )}
      {(place.error || feed.storageNote) && (
        <div className="in-error" role="alert">
          {place.error || feed.storageNote}
          {place.fallback.length > 0 && (
            <button disabled={busy} onClick={() => void place.commit(place.fallback)}>
              改用预览图重试
            </button>
          )}
        </div>
      )}
      {!locked && (
        <footer>
          <button
            className="in-picked"
            onClick={() => {
              back()
              switchTo(view === 'picks' ? (current ? 'browse' : 'rec') : 'picks')
            }}
            aria-pressed={view === 'picks'}
          >
            已选 {draft.ids.length} / 8
          </button>
          <div className="in-strip">
            {selected.map((p, i) => (
              <button
                key={p.id}
                title={p.title}
                aria-label={'已选图 ' + (i + 1)}
                onClick={() => {
                  showOrigin(p.page.search_id)
                  focus(p.id)
                }}
              >
                <Media p={p} canvas={canvas} />
              </button>
            ))}
          </div>
          <input
            className="in-note"
            aria-label="整体备注"
            placeholder="补充说明（选填）"
            value={draft.note}
            maxLength={400}
            onChange={(e) => change({ note: e.target.value })}
          />
          <label>
            <input
              type="checkbox"
              checked={place.notify}
              disabled={!!place.busy}
              onChange={(e) => place.tell(e.target.checked)}
            />
            发送给助手
          </label>
          <button
            className="in-primary"
            disabled={busy || !selected.length || selected.length !== draft.ids.length}
            onClick={() => void place.commit()}
          >
            {place.busy ? (
              <>
                <LoaderCircle size={16} className="in-spin" />
                {place.busy}
              </>
            ) : (
              <>
                {place.notify ? '加入画布并发送' : '加入画布'}
                <ArrowRight size={16} />
              </>
            )}
          </button>
        </footer>
      )}
    </dialog>,
    document.body,
  )
}
