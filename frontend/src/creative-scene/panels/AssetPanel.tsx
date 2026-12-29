import { useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react'
import { ExternalLink, Grid2x2, Grid3x3, Search, Upload, X } from 'lucide-react'
import * as api from '../../creative-canvas/editor/api.ts'
import { MediaFigure } from '../../creative-canvas/editor/MediaView.tsx'
import { groupOptions } from '../../creative-canvas/editor/libraryState.ts'
import { blank, type LibraryQuery } from '../../creative-canvas/assets/query.ts'
import { boxSelection, clickSelection, type Box, type Selection } from '../../creative-canvas/assets/selection.ts'
import { useAssetList, useCatalog } from '../../creative-canvas/assets/useLibrary.ts'
import { assetMaterial, materialRows, modelInfo } from '../../creative-canvas/viewer/modelInfo.ts'
import { assemblyRows } from '../../creative-canvas/viewer/assemblyInfo.ts'
import { builtinModelCategories, builtinModelThumbnail, builtinSlot, filterBuiltin, filterBuiltinModels, type BuiltinMaterial } from '../../creative-canvas/assets/builtin.ts'
import type { BuiltinModel } from '../models/catalog.ts'
import { builtinKey } from '../models/key.ts'
import type { LibraryAsset } from '../saveModel.ts'
import { ContextMenu, type MenuItem } from './ContextMenu.tsx'
import { DarkroomSelect } from '../components/DarkroomSelect.tsx'
import { hideNativeDragPreview } from '../components/dragImage.ts'

type Size = 'small' | 'large'
type Kind = 'model' | 'assembly' | 'material'
type MaterialSlot = NonNullable<Parameters<typeof materialRows>[0]>
const kindName: Record<Kind, string> = { model: '模型', assembly: '组合', material: '材质' }
const sizeKey = 'creative-scene-assets:size'
const none: Selection = { ids: [], anchor: null }

function readSize(): Size {
  try {
    return localStorage.getItem(sizeKey) === 'large' ? 'large' : 'small'
  } catch {
    return 'small'
  }
}
function writeSize(size: Size) {
  try {
    localStorage.setItem(sizeKey, size)
  } catch {
    // Only a display preference.
  }
}

/** A model's: how it stands, its size, and what can be changed after placing; an assembly's: counts and size; a material's: what it is made of. */
function facts(a: LibraryAsset): string[] {
  const content = a.unavailable ? undefined : a.content
  if (a.kind === 'assembly') return assemblyRows(a).map(([label, value]) => `${label}：${value}`)
  const material = assetMaterial(content)
  if (material) return materialRows(material).map(([label, value]) => `${label}：${value}`)
  const info = modelInfo(content)
  return info ? [`参考点${info.origin} · ${info.size}`, `${info.params.length} 个可调参数 · ${info.slots.length} 个材质槽`] : []
}

/**
 * The editor's own asset panel: the account's model assets, to put into the
 * scene, and its material assets, dragged onto a slot (C5c1). A material
 * goes on the slot it is let go over, in the viewport or the properties; it
 * is not placed, so a double click or Enter leaves it be. Cards select as on the library page: a click, Cmd/Ctrl to add or
 * remove, Shift for a range, a drag over the blank to box them; a click on the
 * blank clears. A double click or Enter puts that card's model under the
 * view's centre, 「放入场景」 puts all selected ones in a row there, a drag
 * puts one where it is let go. The panel stays open, so more can follow.
 * Organizing the library is left to the library page. Both kinds have a
 * 内置 source beside the account's (我的): the built-in materials, dragged
 * like a material asset, and the built-in models (scene-pose-system), put in
 * like a model asset, one at a time.
 */
export function AssetPanel({
  refresh,
  hidden,
  recent,
  readOnly,
  focus,
  placeable,
  onPlace,
  onDrag,
  onDragBuiltin,
  onPlaceBuiltinModel,
  onDragBuiltinModel,
  onExit,
  onToggleAssets,
  onImport,
}: {
  /** Changes when the page wrote to the library (存入资产库); the lists are read again. */
  refresh: number
  /** Another bottom tab is showing. The lists, scroll and selection survive the switch. */
  hidden: boolean
  /** Ids of the models last put into a scene here, newest first. */
  recent: readonly string[]
  readOnly: boolean
  /** Changes when the search box should take the keys (Shift+A 从资产库添加…, the shortcut). */
  focus: number
  /** Whether an asset can go into a scene: a usable model with its generator, or a material. */
  placeable: (asset: LibraryAsset) => boolean
  /** Puts these models into the scene, as one edit. */
  onPlace: (assets: LibraryAsset[]) => void
  /** A drag towards the viewport or a slot begins (the asset) or ends (null). */
  onDrag: (asset: LibraryAsset | null) => void
  /** A built-in textured material (C5c2) is dragged towards the viewport or a slot (the slot it writes), or the drag ends (null). */
  onDragBuiltin: (material: { title: string; slot: MaterialSlot } | null) => void
  /** Puts a built-in model into the scene, under the view's centre. */
  onPlaceBuiltinModel: (model: BuiltinModel) => void
  /** A built-in model is dragged towards the viewport, or the drag ends (null). */
  onDragBuiltinModel: (model: BuiltinModel | null) => void
  /** Escape in an empty search box: keys go back to the editor. */
  onExit: () => void
  onToggleAssets?: () => void
  /** 「导入模型」: picks a GLB and imports it into the library (scene-glb-import); without it the button is hidden. */
  onImport?: () => void
}) {
  const [kind, setKind] = useState<Kind>('model')
  /** Which assets show: the account's (我的) or the built-in ones (内置), never mixed; one choice for both kinds. */
  const [source, setSource] = useState<'mine' | 'builtin'>('mine')
  const [builtinPick, setBuiltinPick] = useState<BuiltinMaterial | null>(null)
  const [builtinModelPick, setBuiltinModelPick] = useState<BuiltinModel | null>(null)
  const [text, setText] = useState('')
  const [q, setQ] = useState('')
  const [group, setGroup] = useState('')
  const [tag, setTag] = useState('')
  const [size, setSize] = useState(readSize)
  const [selection, setSelection] = useState<Selection>(none)
  const [menu, setMenu] = useState<{ x: number; y: number; assets: LibraryAsset[] } | null>(null)
  const [marquee, setMarquee] = useState<Box | null>(null)
  const dragBox = useRef<{ x: number; y: number; base: string[]; moved: boolean } | null>(null)
  const suppressClick = useRef(false)
  const search = useRef<HTMLInputElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const end = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const t = window.setTimeout(() => setQ(text.trim().slice(0, 200)), 250)
    return () => window.clearTimeout(t)
  }, [text])
  useEffect(() => {
    if (focus) search.current?.focus()
  }, [focus])

  const query = useMemo<LibraryQuery>(() => ({ ...blank(), kind, q, group, tags: tag ? [tag] : [] }), [kind, q, group, tag])
  const { catalog } = useCatalog(refresh)
  const list = useAssetList(query, refresh)
  const items = useMemo(() => (list.page?.items ?? []).filter((a) => !a.deleted_at), [list.page])
  const narrowed = !!(q || group || tag)

  // Recent models may be outside the current page, so those are read one by
  // one. What is known (read before, or on the page) is not read again: putting
  // a model in only reorders the list. Null marks one that is gone.
  const [recentAssets, setRecentAssets] = useState<LibraryAsset[]>([])
  const known = useRef({ refresh, assets: new Map<string, LibraryAsset | null>() })
  const recentKey = recent.join(',')
  useEffect(() => {
    if (known.current.refresh !== refresh) known.current = { refresh, assets: new Map() }
    const cache = known.current.assets
    for (const a of list.page?.items ?? []) cache.set(a.id, a)
    const ids = recentKey ? recentKey.split(',') : []
    const pick = () => ids.flatMap((id) => {
      const a = cache.get(id)
      return a && a.kind === 'model' && !a.deleted_at ? [a] : []
    })
    setRecentAssets(pick())
    const missing = ids.filter((id) => !cache.has(id))
    if (!missing.length) return
    const controller = new AbortController()
    void Promise.all(missing.map((id) => api.read<LibraryAsset>(`/assets/${encodeURIComponent(id)}`, controller.signal).catch(() => null))).then((found) => {
      if (controller.signal.aborted) return
      missing.forEach((id, i) => cache.set(id, found[i] ?? null))
      setRecentAssets(pick())
    })
    return () => controller.abort()
  }, [recentKey, refresh, list.page])

  const loadMore = list.loadMore
  useEffect(() => {
    const el = end.current
    if (!el) return
    const seen = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) loadMore()
    })
    seen.observe(el)
    return () => seen.disconnect()
  }, [loadMore])

  // 最近使用 is the models put in here; materials have none.
  const shownRecent = narrowed || kind !== 'model' ? [] : recentAssets
  // A model in 最近使用 and the list is one selection; the list's copy is newer.
  const byID = new Map([...shownRecent, ...items].map((a) => [a.id, a]))
  const selected = selection.ids.flatMap((id) => byID.get(id) ?? [])
  const canPlace = (a: LibraryAsset) => !readOnly && placeable(a)
  const place = (assets: LibraryAsset[]) => {
    const ok = assets.filter((a) => (a.kind === 'model' || a.kind === 'assembly') && canPlace(a))
    if (ok.length) onPlace(ok)
  }
  const openInLibrary = (a: LibraryAsset) =>
    window.open(`/creative/library?${new URLSearchParams({ kind: a.kind, q: a.title }).toString()}`, '_blank', 'noopener')

  /** The cards under a dragged box, joined to what Cmd/Ctrl kept. */
  const boxAt = (e: PointerEvent<HTMLDivElement>) => {
    const start = dragBox.current
    if (!start || Math.abs(e.clientX - start.x) + Math.abs(e.clientY - start.y) < 6) return
    start.moved = true
    const bounds = e.currentTarget.getBoundingClientRect()
    const rect = {
      left: Math.max(bounds.left, Math.min(start.x, e.clientX)),
      right: Math.min(bounds.right, Math.max(start.x, e.clientX)),
      top: Math.max(bounds.top, Math.min(start.y, e.clientY)),
      bottom: Math.min(bounds.bottom, Math.max(start.y, e.clientY)),
    }
    setMarquee(rect)
    const cards = Array.from(body.current?.querySelectorAll<HTMLElement>('[data-asset]') ?? []).map((el) => {
      const r = el.getBoundingClientRect()
      return { id: el.dataset.asset ?? '', left: r.left, right: r.right, top: r.top, bottom: r.bottom }
    })
    const ids = boxSelection(start.base, cards, rect)
    setSelection({ ids, anchor: ids.at(-1) ?? null })
  }

  const card = (a: LibraryAsset, order: string[]) => {
    const on = selection.ids.includes(a.id)
    return (
      <div
        key={a.id}
        data-asset={a.id}
        className={`cc-scene-asset${on ? ' is-selected' : ''}${placeable(a) ? '' : ' is-unusable'}`}
        role="option"
        aria-selected={on}
        aria-label={a.title}
        tabIndex={0}
        title={!placeable(a) ? `${a.title} · 这个${kindName[kind]}不可用` : a.kind === 'material' ? `${a.title} · 拖到物件或槽位上` : `${a.title} · 双击放入场景`}
        draggable={canPlace(a)}
        onClick={(e: MouseEvent<HTMLElement>) => {
          // Keys (Enter, Esc) go to this card, also when the click landed on the thumbnail's retry.
          e.currentTarget.focus()
          setSelection((s) => clickSelection(s, a.id, order, { additive: e.metaKey || e.ctrlKey, shift: e.shiftKey }))
        }}
        onDoubleClick={() => place([a])}
        onKeyDown={(e: KeyboardEvent) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            e.stopPropagation()
            setSelection({ ids: [a.id], anchor: a.id })
            place([a])
          } else if (e.key === 'Escape' && selection.ids.length) {
            // Esc clears the cards first; the next one goes to the editor.
            e.stopPropagation()
            setSelection(none)
          }
        }}
        onContextMenu={(e) => {
          e.preventDefault()
          // On a selected card the menu acts on the selection, as on the library page.
          if (!on) setSelection({ ids: [a.id], anchor: a.id })
          setMenu({ x: e.clientX, y: e.clientY, assets: on ? selected : [a] })
        }}
        onDragStart={(e: DragEvent) => {
          if (!canPlace(a)) return e.preventDefault()
          hideNativeDragPreview(e.dataTransfer)
          // One asset at a time: the viewport shows one ghost. It only checks the
          // id; which asset it is comes through onDrag, since the data cannot be
          // read during dragover.
          e.dataTransfer.setData('application/creative-asset', a.id)
          e.dataTransfer.setData('application/creative-asset+json', JSON.stringify([a]))
          e.dataTransfer.effectAllowed = 'copy'
          onDrag(a)
        }}
        onDragEnd={() => onDrag(null)}
      >
        <MediaFigure content={a.unavailable ? undefined : a.content} kind={a.kind} title={a.title} className="cc-scene-asset-thumb" />
        <span className="cc-scene-asset-name">{a.title}</span>
      </div>
    )
  }

  const menuItems = (assets: LibraryAsset[]): MenuItem[] => {
    const ok = assets.filter(canPlace)
    const first = assets[0]
    if (kind === 'material') return assets.length === 1 && first ? [{ label: '在资产库中查看', run: () => openInLibrary(first) }] : []
    return [
      {
        label: assets.length > 1 ? `放入 ${ok.length} 个${kindName[kind]}` : '放入场景',
        disabled: !ok.length,
        hint: readOnly ? '当前不能编辑场景' : ok.length < assets.length ? `${assets.length - ok.length} 个${kindName[kind]}不可用` : undefined,
        run: () => place(ok),
      },
      ...(assets.length === 1 && first ? [{ label: '在资产库中查看', run: () => openInLibrary(first) }] : []),
    ]
  }

  const builtinView = kind !== 'assembly' && source === 'builtin'
  const builtinItems = builtinView && kind === 'material' ? filterBuiltin(text) : []
  const builtinModelItems = builtinView && kind === 'model' ? filterBuiltinModels(text) : []
  const builtinModelCard = (m: BuiltinModel) => (
    <div
      key={m.id}
      data-builtin-model={m.id}
      className={`cc-scene-asset${builtinModelPick?.id === m.id ? ' is-selected' : ''}`}
      role="option"
      aria-selected={builtinModelPick?.id === m.id}
      aria-label={m.label}
      tabIndex={0}
      title={`${m.label} · 双击放入场景`}
      draggable={!readOnly}
      onClick={(e) => {
        e.currentTarget.focus()
        setBuiltinModelPick(m)
      }}
      onDoubleClick={() => !readOnly && onPlaceBuiltinModel(m)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          e.stopPropagation()
          setBuiltinModelPick(m)
          if (!readOnly) onPlaceBuiltinModel(m)
        } else if (e.key === 'Escape' && builtinModelPick) {
          e.stopPropagation()
          setBuiltinModelPick(null)
        }
      }}
      onDragStart={(e: DragEvent) => {
        if (readOnly) return e.preventDefault()
        hideNativeDragPreview(e.dataTransfer)
        // Like a model asset's drag: the viewport checks the id; the entry comes through onDragBuiltinModel.
        e.dataTransfer.setData('application/creative-asset+json', JSON.stringify([{ id: builtinKey(m.id) }]))
        e.dataTransfer.effectAllowed = 'copy'
        onDragBuiltinModel(m)
      }}
      onDragEnd={() => onDragBuiltinModel(null)}
    >
      <span className="cc-scene-asset-thumb">
        <img src={builtinModelThumbnail(m.id)} alt="" draggable={false} />
      </span>
      <span className="cc-scene-asset-name">{m.label}</span>
    </div>
  )
  const builtinCard = (m: BuiltinMaterial) => (
    <div
      key={m.id}
      data-builtin={m.id}
      className={`cc-scene-asset${builtinPick?.id === m.id ? ' is-selected' : ''}`}
      role="option"
      aria-selected={builtinPick?.id === m.id}
      aria-label={m.label}
      tabIndex={0}
      title={`${m.label} · 拖到物件或槽位上`}
      draggable={!readOnly}
      onClick={(e) => {
        e.currentTarget.focus()
        setBuiltinPick(m)
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !builtinPick) return
        e.stopPropagation()
        setBuiltinPick(null)
      }}
      onDragStart={(e: DragEvent) => {
        if (readOnly) return e.preventDefault()
        hideNativeDragPreview(e.dataTransfer)
        // Like a material asset's drag; the slot it writes comes through onDragBuiltin.
        e.dataTransfer.setData('application/creative-asset+json', JSON.stringify([{ builtin_id: m.id }]))
        e.dataTransfer.effectAllowed = 'copy'
        onDragBuiltin({ title: m.label, slot: builtinSlot(m.id) })
      }}
      onDragEnd={() => onDragBuiltin(null)}
    >
      <span className="cc-scene-asset-thumb">
        <img src={m.thumbnail} alt="" draggable={false} />
      </span>
      <span className="cc-scene-asset-name">{m.label}</span>
    </div>
  )

  const single = selected.length === 1 ? selected[0] : undefined
  const usable = selected.filter(canPlace)
  const recentOrder = shownRecent.map((a) => a.id)
  const listOrder = items.map((a) => a.id)
  return (
    <div className="cc-scene-assets" aria-label="资产" hidden={hidden}>
      <div className="cc-scene-assets-filters">
        <div className="cc-scene-assets-top">
          <div className="cc-scene-assets-search">
            <Search size={14} aria-hidden="true" />
            <input
              ref={search}
              type="search"
              placeholder={`搜索${kindName[kind]}`}
              aria-label={`搜索${kindName[kind]}`}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.code === 'F1' && e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  e.stopPropagation()
                  onToggleAssets?.()
                  return
                }
                if (e.key !== 'Escape' || e.nativeEvent.isComposing) return
                e.preventDefault()
                e.stopPropagation()
                if (text) setText('')
                else onExit()
              }}
            />
            {text && <button type="button" aria-label="清空资产搜索" onClick={() => {
              setText('')
              search.current?.focus()
            }}><X size={12} /></button>}
          </div>
          <div className="cc-scene-assets-kinds" role="tablist" aria-label="资产种类">
            {(['model', 'assembly', 'material'] as const).map((k) => (
              <button
                key={k}
                type="button"
                role="tab"
                aria-selected={kind === k}
                onClick={() => {
                  setKind(k)
                  if (k === 'assembly') setSource('mine')
                  setSelection(none)
                  setBuiltinPick(null)
                  setBuiltinModelPick(null)
                }}
              >
                {kindName[k]}
              </button>
            ))}
          </div>
        </div>
        <div className="cc-scene-assets-row">
          {kind === 'model' && onImport && !builtinView && (
            <button type="button" className="cc-scene-assets-import" title="导入 GLB 模型到资产库" onClick={onImport}>
              <Upload size={13} aria-hidden="true" />
              导入模型
            </button>
          )}
          {kind !== 'assembly' && (
            <div className="cc-scene-assets-kinds" role="tablist" aria-label={`${kindName[kind]}来源`}>
              {(['mine', 'builtin'] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  role="tab"
                  aria-selected={source === s}
                  onClick={() => {
                    setSource(s)
                    setSelection(none)
                    setBuiltinPick(null)
                    setBuiltinModelPick(null)
                  }}
                >
                  {s === 'mine' ? '我的' : '内置'}
                </button>
              ))}
            </div>
          )}
          {builtinView ? <span className="cc-scene-assets-fill" /> : <>
            <DarkroomSelect size="sm" ariaLabel="分组" value={group} onChange={setGroup} options={[
              { value: '', label: '全部分组' },
              ...groupOptions(catalog?.groups ?? []).map((g) => ({ value: g.value, label: g.label, indent: g.depth ?? 0 })),
            ]} />
            <DarkroomSelect size="sm" ariaLabel="标签" value={tag} onChange={setTag} options={[
              { value: '', label: '全部标签' },
              ...(catalog?.tags ?? []).map((t) => ({ value: t.id, label: t.name })),
            ]} />
          </>}
          <span className="cc-scene-assets-size" role="group" aria-label="卡片大小">
            {(['small', 'large'] as const).map((s) => (
              <button
                key={s}
                type="button"
                aria-pressed={size === s}
                aria-label={s === 'small' ? '小卡片' : '大卡片'}
                title={s === 'small' ? '小卡片' : '大卡片'}
                onClick={() => {
                  setSize(s)
                  writeSize(s)
                }}
              >
                {s === 'small' ? <Grid3x3 size={14} /> : <Grid2x2 size={14} />}
              </button>
            ))}
          </span>
        </div>
      </div>
      <div
        ref={body}
        className={`cc-scene-assets-body is-${size}`}
        onPointerDown={(e) => {
          if (e.button !== 0 || !(e.target instanceof Element) || e.target.closest('.cc-scene-asset, button')) return
          dragBox.current = { x: e.clientX, y: e.clientY, base: e.metaKey || e.ctrlKey ? selection.ids : [], moved: false }
          e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onPointerMove={boxAt}
        onPointerUp={(e) => {
          suppressClick.current = !!dragBox.current?.moved
          if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
          dragBox.current = null
          setMarquee(null)
        }}
        onPointerCancel={() => {
          dragBox.current = null
          setMarquee(null)
        }}
        onClick={(e) => {
          if (suppressClick.current) {
            suppressClick.current = false
            return
          }
          if (e.target instanceof Element && !e.target.closest('.cc-scene-asset, button')) setSelection(none)
        }}
      >
        {marquee && (
          <div
            className="cc-scene-assets-marquee"
            style={{ left: marquee.left, top: marquee.top, width: marquee.right - marquee.left, height: marquee.bottom - marquee.top }}
          />
        )}
        {builtinView && kind === 'model' ? (
          <section aria-label="内置模型">
            {builtinModelItems.length ? (
              <div className="cc-scene-assets-grid" role="listbox" aria-label="内置模型">
                {builtinModelItems.map(builtinModelCard)}
              </div>
            ) : (
              <p className="cc-scene-assets-note">没有符合条件的内置模型</p>
            )}
          </section>
        ) : builtinView ? (
          <section aria-label="内置材质">
            {builtinItems.length ? (
              <div className="cc-scene-assets-grid" role="listbox" aria-label="内置材质">
                {builtinItems.map(builtinCard)}
              </div>
            ) : (
              <p className="cc-scene-assets-note">没有符合条件的内置材质</p>
            )}
          </section>
        ) : <>
        {shownRecent.length > 0 && (
          <section aria-label="最近使用">
            <h3>最近使用</h3>
            <div className="cc-scene-assets-grid" role="listbox" aria-label="最近使用的模型" aria-multiselectable="true">
              {shownRecent.map((a) => card(a, recentOrder))}
            </div>
          </section>
        )}
        <section aria-label={kindName[kind]}>
          {shownRecent.length > 0 && <h3>全部模型</h3>}
          {list.error && !list.page ? (
            <p className="cc-scene-assets-note" role="alert">
              {list.error}
            </p>
          ) : list.loading ? (
            <p className="cc-scene-assets-note" role="status">
              正在读取资产库…
            </p>
          ) : !items.length ? (
            <p className="cc-scene-assets-note">
              {narrowed
                ? `没有符合条件的${kindName[kind]}`
                : kind === 'model'
                  ? `资产库里还没有模型。${onImport ? '点「导入模型」导入 GLB，或' : ''}选中场景里的代码模型，在属性栏点「存入资产库」`
                  : kind === 'assembly'
                    ? '资产库里还没有组合。在场景中选中多个物件或编组，点击「存为组合资产…」'
                    : '资产库里还没有材质。在属性栏的材质槽上点「存为材质资产…」'}
            </p>
          ) : (
            <div className="cc-scene-assets-grid" role="listbox" aria-label={kindName[kind]} aria-multiselectable="true">
              {items.map((a) => card(a, listOrder))}
            </div>
          )}
          <div ref={end} className="cc-scene-assets-end">
            {list.more === 'loading' && <span role="status">正在加载更多…</span>}
            {list.more === 'error' && (
              <button type="button" className="btn" onClick={list.loadMore}>
                加载失败，重试
              </button>
            )}
          </div>
        </section>
        </>}
      </div>
      <footer className="cc-scene-assets-detail">
        {builtinView && kind === 'model' ? (
          builtinModelPick ? (
            <>
              <strong>{builtinModelPick.label}</strong>
              <small>
                内置模型 · {builtinModelCategories[builtinModelPick.category] ?? builtinModelPick.category} · {builtinModelPick.source.author}，{builtinModelPick.source.license}
              </small>
              <small>{builtinModelPick.rig ? '带骨骼，放入后带上它自己的材质' : builtinModelPick.category === 'support' ? '静态模型，带底面与支撑点' : '静态模型，带握点与可握范围'}</small>
              <span className="cc-scene-assets-actions">
                <button type="button" className="btn btn-primary" disabled={readOnly} onClick={() => onPlaceBuiltinModel(builtinModelPick)}>
                  放入场景
                </button>
              </span>
            </>
          ) : (
            <small>{readOnly ? '当前不能编辑场景' : '双击放到视图中心，或将素体、武器和道具拖入场景'}</small>
          )
        ) : builtinView ? (
          builtinPick ? (
            <>
              <strong>{builtinPick.label}</strong>
              <small>
                内置材质 · {builtinPick.categoryLabel} · {builtinPick.sizeM} 米一块
              </small>
              <small>拖到视图里的物件或属性栏的材质槽上使用</small>
            </>
          ) : (
            <small>{readOnly ? '当前不能编辑场景' : '内置贴图材质，拖到视图里的物件或属性栏的材质槽上'}</small>
          )
        ) : single ? (
          <>
            <strong>{single.title}</strong>
            {facts(single).map((line) => (
              <small key={line}>{line}</small>
            ))}
            {!placeable(single) && <small>这个{kindName[kind]}不可用</small>}
            {single.kind === 'material' ? (
              <small>拖到视图里的物件或属性栏的材质槽上，复制一份用到那个槽位</small>
            ) : null}
            <span className="cc-scene-assets-actions">
              {(single.kind === 'model' || single.kind === 'assembly') && (
              <button type="button" className="btn btn-primary" disabled={!canPlace(single)} onClick={() => place([single])}>
                放入场景
              </button>
              )}
              <button type="button" className="btn" onClick={() => openInLibrary(single)} title="在资产库中查看（新标签页）">
                <ExternalLink size={14} />
                在资产库中查看
              </button>
            </span>
          </>
        ) : selected.length > 1 && (kind === 'model' || kind === 'assembly') ? (
          <>
            <strong>已选 {selected.length} 个{kindName[kind]}</strong>
            <small>{usable.length < selected.length ? `其中 ${selected.length - usable.length} 个不能放入` : '放入时在视图中心下方排成一行'}</small>
            <span className="cc-scene-assets-actions">
              <button type="button" className="btn btn-primary" disabled={!usable.length} onClick={() => place(usable)}>
                放入 {usable.length} 个{kindName[kind]}
              </button>
              <button type="button" className="btn" onClick={() => setSelection(none)}>
                取消选择
              </button>
            </span>
          </>
        ) : (
          <small>
            {readOnly
              ? '当前不能编辑场景'
              : kind === 'material'
                ? '把材质拖到视图里的物件或属性栏的材质槽上'
                : '双击放到视图中心，或拖到想放的位置；⌘/Ctrl、Shift 或在空白处拖动可多选'}
          </small>
        )}
      </footer>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems(menu.assets)} onClose={() => setMenu(null)} />}
    </div>
  )
}
