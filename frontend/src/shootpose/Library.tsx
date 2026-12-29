import { Choice } from './Choice.tsx'
import { useEffect, useRef, useState, useMemo } from 'react'
import {
  Bookmark,
  Check,
  ChevronDown,
  Heart,
  Images,
  LayoutGrid,
  Search,
  Tags,
  Upload,
  X,
  SlidersHorizontal,
} from 'lucide-react'
import { type Asset } from '../creative-canvas/editor/api.ts'
import { pickRendition } from '../creative-canvas/editor/media.ts'
import { useMediaURL, useNearViewport } from '../creative-canvas/editor/MediaView.tsx'
import { useAssetList, useCatalog } from '../creative-canvas/assets/useLibrary.ts'
import { blank, groupTree, type LibraryQuery } from '../creative-canvas/assets/query.ts'
import { writeQuery } from '../creative-canvas/assets/query.ts'
import { FOLIO, setFavorite } from './assets.ts'
import { builtinCard, type Card } from './builtin.ts'
import { builtinPoseCategories } from '../creative-scene/pose/builtin.ts'
import { builtinPoseThumbnail, browseBuiltinPoses } from '../creative-canvas/assets/builtin.ts'

function CardPhoto({ asset, large = false }: { asset: Card; large?: boolean }) {
  return 'builtin' in asset ? (
    <span className="pr-visual">
      <img
        loading={large ? 'eager' : 'lazy'}
        src={builtinPoseThumbnail(asset.id)}
        alt={asset.title}
        draggable={false}
      />
    </span>
  ) : (
    <Photo asset={asset} large={large} />
  )
}

export function Photo({ asset, large = false }: { asset: Asset; large?: boolean }) {
  const { ref, near } = useNearViewport<HTMLSpanElement>()
  const media = asset.content?.media
  const prefer =
    (!large && pickRendition(media, 'thumbnail')) || !pickRendition(media, 'display')
      ? 'thumbnail'
      : 'display'
  const { url, error, retry } = useMediaURL(asset.content_revision_id, media, prefer, large || near)
  const [failed, fail] = useState(0)
  return (
    <span ref={ref} className="pr-visual">
      {error || failed > 1 || !pickRendition(media, prefer) ? (
        <span className="pr-unavailable">预览不可用</span>
      ) : url ? (
        <img
          draggable={false}
          alt={asset.title}
          src={url}
          onError={() => {
            if (!failed) retry()
            fail((n) => n + 1)
          }}
        />
      ) : (
        <span className="pr-skeleton" />
      )}
    </span>
  )
}

const initialFilter = (frames = false): LibraryQuery => ({
  ...blank(),
  kind: frames ? 'image' : 'pose',
  view: frames ? 'favorites' : 'all',
})
export function Library({
  active,
  dragCard,
  endDrag,
  builtin,
  showBuiltin,
  hidden,
  choose,
  error,
  openAssets,
  revision,
  refresh,
  importImage,
  showImages,
  changeTab,
  busy,
}: {
  active?: string
  dragCard?: (event: React.DragEvent, card: Card) => void
  endDrag?: () => void
  hidden: boolean
  builtin: boolean
  showBuiltin: (b: boolean) => void
  choose: (a: Card) => void
  error: (s: string) => void
  openAssets: (params: string) => void
  revision: number
  refresh: () => void
  importImage: () => void
  showImages: boolean
  changeTab: (v: boolean) => void
  busy: boolean
}) {
  const internal = builtin && !showImages
  const [builtins, pickBuiltins] = useState(() => initialFilter())
  const [poses, pickPoses] = useState(() => initialFilter())
  const [images, pickImages] = useState(() => initialFilter(true))
  const [defaultFolder, autoFolder] = useState(true)
  const set = showImages ? pickImages : internal ? pickBuiltins : pickPoses
  const [filter, filters] = useState(false)
  const [large, zoom] = useState(false)
  const { catalog, error: catalogError } = useCatalog(revision)
  const folio = catalog?.groups.find((g) => !g.parent_id && g.name === FOLIO)?.id ?? ''
  const q = useMemo(
    () => (internal ? builtins : !showImages ? poses : defaultFolder ? { ...images, group: folio } : images),
    [internal, builtins, showImages, poses, images, defaultFolder, folio],
  )
  const list = useAssetList(internal ? poses : q, revision, !hidden && !internal)
  const local = useMemo(() => browseBuiltinPoses(builtins), [builtins])
  const items: Card[] | undefined = internal ? local.items.map(builtinCard) : list.page?.items
  const availableTags = internal ? local.tags : catalog?.tags
  const container = useRef<HTMLDivElement>(null)
  const [saving, favoriting] = useState('')
  const clear = () => {
    if (showImages) autoFolder(true)
    set(initialFilter(showImages))
  }
  const currentTags = availableTags?.filter((t) => q.tags.includes(t.id)) ?? []
  const toggle = (id: string) =>
    set({ ...q, tags: q.tags.includes(id) ? q.tags.filter((x) => x !== id) : [...q.tags, id] })
  useEffect(() => {
    container.current?.scrollTo(0, 0)
  }, [q])
  const [preview, peek] = useState<{ asset: Card; x: number; y: number }>()
  const timer = useRef<number | undefined>(undefined)
  const dismiss = () => {
    window.clearTimeout(timer.current)
    peek(undefined)
  }
  const waitForHover = (asset: Card, el: HTMLElement) => {
    dismiss()
    if (
      dragCard ||
      asset.unavailable ||
      busy ||
      window.innerWidth < 960 ||
      window.innerHeight < 520 ||
      !matchMedia('(hover: hover)').matches
    )
      return
    const x = el.closest('aside')!.getBoundingClientRect().right + 10
    const y = Math.max(72, Math.min(innerHeight - 395, el.getBoundingClientRect().top - 96))
    timer.current = window.setTimeout(() => peek({ asset, x, y }), 420)
  }
  useEffect(() => () => window.clearTimeout(timer.current), [])
  useEffect(() => {
    dismiss()
  }, [q, hidden])
  const counts = internal ? local.frequency : new Map(list.facets?.tags.map((t) => [t.tag_id, t.count]))
  const byUsage = [...(availableTags ?? [])].sort((a, b) => (counts.get(b.id) ?? 0) - (counts.get(a.id) ?? 0))
  const count = internal ? local.items.length : list.page?.total_count
  const all = showImages && q.view === 'all'
  const narrowed = !!(
    q.q ||
    q.group !== (showImages ? folio : '') ||
    q.tags.length ||
    q.view !== (showImages ? 'favorites' : 'all')
  )
  async function favorite(a: Asset) {
    if (saving) return
    favoriting(a.id)
    try {
      await setFavorite(a, !a.is_favorite)
      refresh()
    } catch (e) {
      error((e as Error).message)
      refresh()
    } finally {
      favoriting('')
    }
  }
  return (
    <aside className="pr-library" aria-label="资产库" hidden={hidden}>
      <div className="pr-library-tools">
        <div className="pr-row">
          <div className="pr-switch">
            <button aria-pressed={!showImages} onClick={() => changeTab(false)}>
              姿态
            </button>
            <button aria-pressed={showImages} onClick={() => changeTab(true)}>
              分镜收藏
            </button>
          </div>
          {showImages && (
            <button className="pr-icon" aria-label="上传分镜图" title="上传分镜图" onClick={importImage}>
              <Upload />
            </button>
          )}
          <button
            className="pr-icon"
            aria-pressed={large}
            title="切换缩略图大小"
            aria-label="切换缩略图大小"
            onClick={() => zoom(!large)}
          >
            <LayoutGrid />
          </button>
        </div>
        <div className="pr-search">
          <Search />
          <input
            type="search"
            aria-label="搜索资产"
            placeholder="搜索名称、标签或描述"
            value={q.q}
            onChange={(e) => set({ ...q, q: e.target.value.slice(0, 200) })}
          />
          <button
            className="pr-icon"
            aria-label="分组与标签"
            title="分组与标签"
            aria-expanded={filter}
            aria-pressed={filter || !!q.group || !!q.tags.length}
            onClick={() => filters(!filter)}
          >
            <SlidersHorizontal />
          </button>
        </div>
        <div className="pr-row pr-controls">
          <label>
            <Choice
              name="资产分组"
              value={q.group}
              change={(group) => {
                if (showImages) autoFolder(false)
                set({ ...q, group })
              }}
              options={[
                { value: '', label: internal ? '全部品类' : '全部分组' },
                ...(internal
                  ? builtinPoseCategories.map((g) => ({ value: g.id, label: g.label }))
                  : groupTree(catalog?.groups ?? []).flatMap((g) => [
                      { value: g.group.id, label: g.group.name },
                      ...g.children.map((c) => ({ value: c.id, label: '　' + c.name })),
                    ])),
              ]}
            />
            {!dragCard && <ChevronDown />}
          </label>
          <button aria-pressed={filter || !!q.tags.length} onClick={() => filters(!filter)}>
            <Tags />
            标签{q.tags.length ? ' · ' + q.tags.length : ''}
          </button>
          {!internal && (
            <button
              aria-pressed={q.view === 'favorites'}
              onClick={() => set({ ...q, view: q.view === 'favorites' ? 'all' : 'favorites' })}
            >
              <Heart fill={q.view === 'favorites' ? 'currentColor' : 'none'} />
              最爱
            </button>
          )}
        </div>
        {filter && (
          <div className="pr-tags">
            <div className="pr-row">
              <span>资产标签</span>
              {q.tags.length > 1 && (
                <button onClick={() => set({ ...q, mode: q.mode === 'all' ? 'any' : 'all' })}>
                  {q.mode === 'all' ? '同时包含' : '任意一个'}
                </button>
              )}
              <button
                className="pr-icon"
                onClick={() => filters(false)}
                title="收起标签"
                aria-label="收起标签"
              >
                <X />
              </button>
            </div>
            <div>
              {byUsage.map((t) => (
                <button key={t.id} aria-pressed={q.tags.includes(t.id)} onClick={() => toggle(t.id)}>
                  {q.tags.includes(t.id) && <Check />}
                  {t.name}
                  {!!counts.get(t.id) && <small aria-hidden="true">{counts.get(t.id)}</small>}
                </button>
              ))}
              {availableTags && !availableTags.length && <small>还没有标签，可在资产库添加。</small>}
            </div>
          </div>
        )}
        {!filter && currentTags.length > 0 && (
          <div className="pr-chosen">
            {currentTags.map((t) => (
              <button key={t.id} onClick={() => toggle(t.id)}>
                {t.name}
                <X />
              </button>
            ))}
          </div>
        )}
        <div className="pr-row pr-count">
          {!showImages && (
            <div className="pr-switch small pr-source" role="group" aria-label="姿态来源">
              <button
                aria-pressed={builtin}
                onClick={() => {
                  filters(false)
                  showBuiltin(true)
                }}
              >
                内置
              </button>
              <button
                aria-pressed={!builtin}
                onClick={() => {
                  filters(false)
                  showBuiltin(false)
                }}
              >
                我的
              </button>
            </div>
          )}
          <span>
            {showImages
              ? all
                ? q.group
                  ? '组内图片'
                  : '全部图片'
                : q.group && q.group === folio
                  ? '收藏的分镜'
                  : '最爱的图片'
              : ''}
            {count !== undefined ? (showImages ? ' · ' : '') + count + ' 项' : ''}
          </span>
          {narrowed ? (
            <button onClick={clear}>清除条件</button>
          ) : (
            <Choice
              name="资产排序"
              value={q.sort}
              change={(v) => set({ ...q, sort: v as LibraryQuery['sort'] })}
              options={[
                { value: 'recent', label: internal ? '目录顺序' : '最近添加' },
                { value: 'name', label: '名称' },
                ...(!internal
                  ? [
                      { value: 'oldest', label: '最早添加' },
                      { value: 'rating', label: '评分' },
                    ]
                  : []),
              ]}
            />
          )}
        </div>
      </div>
      {preview && !hidden && (
        <div className="pr-peek" aria-hidden="true" style={{ top: preview.y, left: preview.x }}>
          <CardPhoto asset={preview.asset} large />
          <strong>{preview.asset.title}</strong>
          <p>{preview.asset.description.split('\n')[0]}</p>
        </div>
      )}
      <div className="pr-list" ref={container} onScroll={dismiss}>
        {!internal && (catalogError || list.error) && (
          <div className="pr-stub" role="alert">
            {catalogError || list.error}
            <button onClick={refresh}>重试</button>
          </div>
        )}
        {!internal && list.loading && !list.page && <div className="pr-stub">读取资产中…</div>}
        {items && !items.length && (
          <div className="pr-stub">
            {showImages && !narrowed ? (
              <>
                <Bookmark />
                <strong>留住喜欢的画面</strong>
                <p>收藏当前分镜，或从电脑上传一张参考图。</p>
                <button onClick={importImage}>
                  <Upload />
                  上传分镜图
                </button>
                <button
                  onClick={() => {
                    autoFolder(false)
                    set({ ...q, group: '', view: 'all' })
                  }}
                >
                  浏览全部图片
                </button>
              </>
            ) : narrowed ? (
              <>
                <span>没有符合条件的资产</span>
                <button onClick={clear}>清除条件</button>
              </>
            ) : (
              <span>还没有姿态。可以在右侧摆姿后另存。</span>
            )}
          </div>
        )}
        <div className={'pr-grid' + (large ? ' pr-large' : '')}>
          {items?.map((a) => (
            <article key={a.id} className={'pr-tile' + (a.id === active ? ' current' : '')}>
              <button
                draggable={!!dragCard}
                onDragStart={(e) => {
                  dismiss()
                  dragCard?.(e, a)
                }}
                onDragEnd={endDrag}
                title={dragCard ? a.title + ' · 单击预览，拖到人物套用' : undefined}
                onMouseEnter={(e) => waitForHover(a, e.currentTarget)}
                onMouseLeave={dismiss}
                onFocus={(e) => {
                  if (e.currentTarget.matches(':focus-visible')) waitForHover(a, e.currentTarget)
                }}
                onBlur={dismiss}
                aria-label={a.title}
                aria-pressed={a.id === active}
                onClick={() => {
                  dismiss()
                  choose(a)
                }}
                disabled={busy || a.unavailable}
              >
                <span className="pr-img">
                  {!a.unavailable ? (
                    <CardPhoto key={'builtin' in a ? a.id : a.content_revision_id} asset={a} />
                  ) : (
                    <span>不可用</span>
                  )}
                  {a.id === active && (
                    <i>
                      <Check />
                    </i>
                  )}
                </span>
                <span className="pr-name">{a.title}</span>
              </button>
              {!('builtin' in a) && (
                <button
                  className="pr-like"
                  disabled={!!saving}
                  aria-pressed={a.is_favorite}
                  title={a.is_favorite ? '取消最爱' : '标为最爱'}
                  aria-label={(a.is_favorite ? '取消最爱 · ' : '标为最爱 · ') + a.title}
                  onClick={() => void favorite(a)}
                >
                  <Heart fill={a.is_favorite ? 'currentColor' : 'none'} />
                </button>
              )}
            </article>
          ))}
        </div>
        {!internal && (list.stale || list.page?.next_cursor) && (
          <button
            className="pr-more"
            onClick={list.stale ? refresh : list.loadMore}
            disabled={list.more === 'loading'}
          >
            {list.stale ? '资产已更新，刷新' : list.more === 'error' ? '重新加载' : '加载更多'}
          </button>
        )}
      </div>
      <button
        className="pr-manage"
        onClick={() => openAssets(writeQuery(q).toString() + (internal ? '&source=builtin-poses' : ''))}
      >
        <Images />
        {internal ? '查看内置姿态' : '在资产库中管理'}
        <span aria-hidden="true">↗</span>
      </button>
    </aside>
  )
}
