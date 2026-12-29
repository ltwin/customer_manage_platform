import { useState, useMemo, useEffect, useRef, type ReactNode } from 'react'
import { Search, BookmarkPlus, RefreshCcw } from 'lucide-react'
import { useAssets, type AssetChoice } from './audition.ts'
import { useServices, useStudio } from './session.ts'
import { Choice } from '../shootpose/Choice.tsx'
import { itemKinds, propIDs } from '../shootpose/props.ts'
import {
  builtinModelThumbnail,
  builtinSlot,
  filterBuiltin,
  filterBuiltinModels,
} from '../creative-canvas/assets/builtin.ts'
import { useAssetList, useCatalog } from '../creative-canvas/assets/useLibrary.ts'
import { blank, type LibraryQuery } from '../creative-canvas/assets/query.ts'
import { groupOptions } from '../creative-canvas/editor/libraryState.ts'
import { MediaFigure } from '../creative-canvas/editor/MediaView.tsx'
import { assetMaterial } from '../creative-canvas/viewer/modelInfo.ts'
import { dragModel } from '../creative-scene/library/instances.ts'
import type { LibraryAsset } from '../creative-scene/saveModel.ts'
import { slotsOf } from '../creative-scene/materials/slotEdits.ts'
import { summaryOf } from '../creative-scene/models/catalog.ts'
import { read } from '../creative-canvas/editor/api.ts'
import { lightRigCounts } from './shotScope.ts'
import './resources.css'

export function Place({
  item,
  title,
  detail,
  disabled,
  target,
  children,
}: {
  item: AssetChoice
  title: string
  detail?: string
  disabled?: boolean
  target?: string
  children: ReactNode
}) {
  const { focus, ready } = useStudio()
  const a = useAssets()
  const hand = item.kind === 'hand'
  const id = target ?? focus.id
  const label =
    item.kind === 'modifier'
      ? '预览换装 '
      : hand
        ? '预览持握 '
        : item.kind === 'finish'
          ? '预览材质 '
          : '预览放置 '
  return (
    <button
      className="ph-place"
      data-kind={item.kind}
      draggable
      disabled={disabled || (hand && !ready)}
      data-picked={a.trial?.asset.kind === item.kind && a.trial.name === title}
      aria-label={label + title}
      title={
        title +
        (item.kind === 'modifier'
          ? ' · 单击试装，拖到灯上换装'
          : hand
            ? ' · 单击预览，拖到人物上持握'
            : ' · 单击预览，拖入影棚放置')
      }
      onDragStart={(e) => a.drag(e, item, title)}
      onDragEnd={a.end}
      onClick={(e) => (e.detail > 1 ? a.direct(item, title, id) : a.preview(item, title, id))}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          a.direct(item, title, id)
        }
      }}
    >
      <div>{children}</div>
      <span>{title}</span>
      {detail && <small>{detail}</small>}
    </button>
  )
}

type Category = 'people' | 'items' | 'materials' | 'assemblies'
const emptyFilters = { source: 'builtin', text: '', group: '', tag: '' }
function useFilters(category: string) {
  const { memory } = useStudio()
  const assets = useAssets()
  const [f, set] = useState(memory.filters?.[category] ?? emptyFilters)
  const [q, query] = useState(f.text)
  useEffect(() => {
    const t = setTimeout(() => query(f.text.trim()), 220)
    return () => clearTimeout(t)
  }, [f.text])
  const change = (patch: Partial<typeof f>) => {
    assets.dismiss()
    const next = { ...f, ...patch }
    memory.filters = { ...memory.filters, [category]: next }
    set(next)
  }
  return { f, change, q }
}

function Recent({ ids, render }: { ids: readonly string[]; render: (a: LibraryAsset) => ReactNode }) {
  const [list, set] = useState<LibraryAsset[]>()
  const [error, fail] = useState(false)
  useEffect(() => {
    const abort = new AbortController()
    void Promise.all(
      ids.map((id) =>
        read<LibraryAsset>('/assets/' + encodeURIComponent(id), abort.signal).catch(() => null),
      ),
    ).then((a) => {
      if (!abort.signal.aborted) {
        set(a.filter((x): x is LibraryAsset => !!x && !x.deleted_at && x.kind === 'model'))
        fail(a.some((x) => !x))
      }
    })
    return () => abort.abort()
  }, [ids])
  return (
    <>
      {list?.map(render)}
      {error ? (
        <small>部分最近使用的模型无法读取</small>
      ) : (
        !list?.length && <small>{list ? '暂无最近放置的个人模型' : '正在读取…'}</small>
      )}
    </>
  )
}

export function LightScope({ assemblies = false }: { assemblies?: boolean }) {
  const s = useStudio()
  const a = useAssets()
  if (!s.b.hasMarker) return null
  const ms = s.b.doc.scene.timeline.markers
  return (
    <div className="ph-small-options ph-light-range" role="group" aria-label="新增灯具范围">
      <span>{assemblies ? '纯灯组' : '新增灯具'}</span>
      <div className="ph-line">
        <button
          aria-pressed={!!a.options.localLight}
          disabled={a.loading}
          onClick={() => a.change({ ...a.options, localLight: true })}
        >
          仅本镜
        </button>
        <button
          aria-pressed={!a.options.localLight}
          disabled={a.loading}
          onClick={() => a.change({ ...a.options, localLight: false })}
        >
          整场
        </button>
      </div>
      <small>
        {assemblies
          ? '混合组合整场共享'
          : a.options.localLight
            ? ms.filter((m) => m.frame === s.b.shot.frame).length > 1
              ? '同帧机位共享'
              : '保留其他镜头'
            : '全部分镜可见'}
      </small>
    </div>
  )
}

export function ResourceRack({ category }: { category: Category }) {
  const { b, ready, current, message, scene } = useStudio()
  const services = useServices()!
  const assets = useAssets()
  const { f, change, q } = useFilters(category)
  const [tick, refresh] = useState(0)
  const refreshID = (services.library?.refresh ?? 0) + tick
  const material = category === 'materials'
  const people = category === 'people'
  const assembly = category === 'assemblies'
  const mine = assembly || f.source === 'mine'
  const { catalog, error } = useCatalog(refreshID)
  const query = useMemo<LibraryQuery>(
    () => ({
      ...blank(),
      q,
      kind: assembly ? 'assembly' : material ? 'material' : 'model',
      group: f.group,
      tags: f.tag ? [f.tag] : [],
    }),
    [q, assembly, material, f.group, f.tag],
  )
  const list = useAssetList(query, refreshID, mine)
  const next = useRef<HTMLSpanElement>(null)
  const load = list.loadMore
  useEffect(() => {
    const el = next.current
    if (!el || !mine || list.more !== 'idle') return
    const watcher = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) load()
    })
    watcher.observe(el)
    return () => watcher.disconnect()
  }, [mine, load, list.more])
  const [hand, hold] = useState<'floor' | 'left' | 'right'>('floor')
  const [key, choose] = useState('')
  const target =
    material && current && (current.model || current.primitive)
      ? scene.objects.find((o) => o.id === current.id)
      : undefined
  const slots = target ? slotsOf(target, summaryOf(b.models, target.model)) : []
  const slot = slots.find((x) => x.slot === key)?.slot ?? slots[0]?.slot
  const filters = (
    <>
      <Choice
        name="资产分组"
        value={f.group}
        change={(group) => change({ group })}
        options={[
          { value: '', label: '分组' },
          ...groupOptions(catalog?.groups ?? []).map((g) => ({
            value: g.value,
            label: g.label,
            indent: g.depth ?? 0,
          })),
        ]}
      />
      <Choice
        name="资产标签"
        value={f.tag}
        change={(tag) => change({ tag })}
        options={[
          { value: '', label: '标签' },
          ...(catalog?.tags ?? []).map((t) => ({ value: t.id, label: t.name })),
        ]}
      />
    </>
  )
  const modelCard = (a: LibraryAsset) => {
    const model = dragModel(a)
    if (people && !model?.summary.rig?.humanoid) return null
    const surface = assetMaterial(a.content)
    const bad = a.unavailable || !(assembly ? a.assembly : material ? surface : model)
    return (
      <Place
        key={a.id}
        title={a.title}
        disabled={bad}
        detail={
          bad
            ? '不可用'
            : a.assembly
              ? lightRigCounts(a.assembly.kind_counts)
                ? a.assembly.kind_counts.light + ' 灯'
                : a.assembly.object_count + ' 件'
              : undefined
        }
        item={
          assembly
            ? { kind: 'assembly', asset: a }
            : surface
              ? { kind: 'finish', slot: surface, key: slot }
              : { kind: 'library', asset: a }
        }
        target={material ? (target?.id ?? '') : undefined}
      >
        <MediaFigure
          interactiveRetry={false}
          content={a.unavailable ? undefined : a.content}
          kind={a.kind}
          title={a.title}
        />
      </Place>
    )
  }
  const builtin = material
    ? filterBuiltin(q).map((m) => (
        <Place
          key={m.id}
          title={m.label}
          item={{ kind: 'finish', slot: builtinSlot(m.id), key: slot }}
          target={target?.id ?? ''}
        >
          <img draggable={false} alt="" loading="lazy" src={m.thumbnail} />
        </Place>
      ))
    : filterBuiltinModels(q)
        .filter((m) => !people || m.category === 'humanoid')
        .sort((a, b) => Number(b.category === 'support') - Number(a.category === 'support'))
        .map((m) => {
          const kind = itemKinds.find((k) => propIDs[k] === m.id)
          const grip = !people && hand !== 'floor'
          if (grip && !kind) return null
          const item: AssetChoice =
            grip && kind
              ? { kind: 'hand', side: hand, item: kind }
              : { kind: m.category === 'humanoid' ? 'actor' : 'model', id: m.id }
          return (
            <Place key={m.id} title={m.label} item={item}>
              <img draggable={false} alt="" loading="lazy" src={builtinModelThumbnail(m.id)} />
            </Place>
          )
        })
        .filter(Boolean)
  const rows = list.page?.items
    .filter((a) => !a.deleted_at)
    .map(modelCard)
    .filter(Boolean)
  return (
    <>
      <div className="ph-small-options ph-sources">
        <div className="ph-line">
          {assembly ? (
            <strong>我的组合</strong>
          ) : (
            ['builtin', 'mine', ...(category === 'items' ? ['recent'] : [])].map((x, i) => (
              <button key={x} aria-pressed={f.source === x} onClick={() => change({ source: x })}>
                {['内置', '我的', '最近'][i]}
              </button>
            ))
          )}
          {mine && (
            <button aria-label="刷新资产库" onClick={() => refresh(tick + 1)}>
              <RefreshCcw />
            </button>
          )}
        </div>
        {f.source !== 'recent' && (
          <label className="ph-filter">
            <Search />
            <input
              type="search"
              maxLength={200}
              value={f.text}
              placeholder={assembly ? '搜索组合' : material ? '搜索材质' : '搜索模型'}
              aria-label={assembly ? '搜索组合' : material ? '搜索材质' : '搜索模型'}
              onChange={(e) => change({ text: e.target.value })}
            />
          </label>
        )}
        {mine ? (
          <div className="ph-line ph-filterline">{filters}</div>
        ) : (
          category === 'items' &&
          f.source === 'builtin' && (
            <Choice
              name="放置方式"
              value={hand}
              change={(v) => {
                assets.dismiss()
                hold(v)
              }}
              options={[
                { value: 'floor', label: '放到场地' },
                { value: 'right', label: '右手持握', disabled: !ready },
                { value: 'left', label: '左手持握', disabled: !ready },
              ]}
            />
          )
        )}
      </div>
      {assembly && list.page?.items.some((a) => !a.deleted_at && lightRigCounts(a.assembly?.kind_counts)) && (
        <LightScope assemblies />
      )}
      {material && (
        <div className="ph-small-options ph-target">
          <strong title={target?.name}>{target?.name || '拖到物件上'}</strong>
          {slot && (
            <Choice
              name="目标材质槽"
              value={slot}
              change={(v) => {
                assets.dismiss()
                choose(v)
              }}
              options={slots.map((s) => ({ label: s.slot, value: s.slot }))}
            />
          )}
          {slot && target?.material_slots?.[slot] && (
            <button
              disabled={assets.showing}
              onClick={() => {
                const warning = services.library?.save(target.id, slot)
                if (warning) message(warning)
              }}
            >
              <BookmarkPlus />
              收藏材质
            </button>
          )}
        </div>
      )}
      <div className="ph-rack" key={[f.source, q, f.group, f.tag].join('/')}>
        {mine ? (
          <>
            {rows}
            {list.loading ? (
              <small>正在读取…</small>
            ) : list.error || error || list.stale ? (
              <small>{list.error || error || '资产库已更新，请刷新'}</small>
            ) : (
              !rows?.length &&
              !list.page?.next_cursor && (
                <small>
                  暂无符合条件的{assembly ? '组合' : people ? '人物模型' : material ? '材质' : '模型'}
                </small>
              )
            )}
            <span ref={next} />
            {list.more === 'error' && <button onClick={load}>重试加载</button>}
          </>
        ) : f.source === 'recent' ? (
          <Recent ids={services.library?.recent ?? []} render={modelCard} />
        ) : builtin.length ? (
          builtin
        ) : (
          <small>没有符合条件的内置资产</small>
        )}
      </div>
    </>
  )
}
