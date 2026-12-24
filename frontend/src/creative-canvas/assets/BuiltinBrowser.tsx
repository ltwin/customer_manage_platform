import { blank, type LibraryQuery } from './query.ts'
import { Maximize2, Search, Check, X } from 'lucide-react'
import { useState } from 'react'
import { builtinPoseCategories, builtinPoses, type BuiltinPose } from '../../creative-scene/pose/builtin.ts'
import { AssetSourceSwitch } from './AssetBrowser.tsx'
import type { BuiltinModel } from '../../creative-scene/models/catalog.ts'
import {
  builtinCategories,
  builtinMaterials,
  builtinModelCategories,
  builtinModelThumbnail,
  builtinPoseThumbnail,
  type browseBuiltinPoses,
  filterBuiltin,
  filterBuiltinModels,
  groupBuiltin,
  type BuiltinMaterial,
} from './builtin.ts'

/**
 * 资产库的「内置材质」（C5c2）：只读网格，按品类分组，名称和品类在本地筛选。
 * 没有选择、整理、导入和拖到分组；双击或「查看」打开查看浮窗。
 */
export default function BuiltinBrowser({
  size,
  onOpen,
}: {
  size: number
  onOpen: (items: BuiltinMaterial[], id: string) => void
}) {
  const [q, setQ] = useState('')
  const [category, setCategory] = useState('')
  const found = filterBuiltin(q).filter((m) => !category || m.category === category)
  const groups = groupBuiltin(found)
  const open = (id: string) => onOpen(found, id)
  return (
    <section className="al-board" aria-label="内置材质" tabIndex={-1}>
      <header className="al-head">
        <div className="al-crumb">
          <h2>内置材质</h2>
          <small>{found.length} 项</small>
        </div>
        <label className="al-search">
          <Search size={14} />
          <input
            type="search"
            aria-label="搜索内置材质"
            placeholder="搜索名称、品类"
            maxLength={200}
            value={q}
            onChange={(e) => setQ(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Escape' || e.nativeEvent.isComposing || !q) return
              e.preventDefault()
              setQ('')
            }}
          />
        </label>
      </header>
      <div className="al-filters">
        <div className="al-seg" role="group" aria-label="品类">
          <button type="button" aria-pressed={!category} onClick={() => setCategory('')}>
            全部<small>{builtinMaterials.length}</small>
          </button>
          {builtinCategories.map((c) => (
            <button
              key={c.id}
              type="button"
              aria-pressed={category === c.id}
              onClick={() => setCategory(c.id)}
            >
              {c.label}
            </button>
          ))}
        </div>
      </div>
      <div className="al-scroll">
        <p className="al-builtin-note">
          内置材质包含 CC0 照片贴图和加工合成贴图。可拖到 3D 物件或材质槽上使用。
        </p>
        {groups.map((g) => (
          <section key={g.category} className="al-builtin-group" aria-label={g.label}>
            <h3>{g.label}</h3>
            <div className="al-tiles is-grid" style={{ '--al-size': `${size}px` } as React.CSSProperties}>
              {g.items.map((m) => (
                <BuiltinTile
                  key={m.id}
                  id={m.id}
                  kind="material"
                  label={m.label}
                  thumbnail={m.thumbnail}
                  caption={`${m.sizeM} m`}
                  onOpen={open}
                />
              ))}
            </div>
          </section>
        ))}
        {!found.length && (
          <div className="al-empty">
            <strong>没有符合条件的内置材质</strong>
            <span>换个名称或品类试试。</span>
          </div>
        )}
      </div>
    </section>
  )
}

function BuiltinTile({
  id,
  kind,
  label,
  thumbnail,
  caption,
  onOpen,
}: {
  id: string
  kind: 'material' | 'model' | 'pose'
  label: string
  thumbnail: string
  caption: string
  onOpen: (id: string) => void
}) {
  return (
    <div
      className="al-tile"
      data-builtin={id}
      data-kind={kind}
      role="button"
      tabIndex={0}
      aria-label={label}
      onClick={(e) => {
        const pointer = e.nativeEvent
        if (
          (pointer instanceof PointerEvent && pointer.pointerType === 'touch') ||
          matchMedia('(hover: none)').matches
        )
          onOpen(id)
      }}
      onDoubleClick={(e) => {
        if (!(e.target instanceof Element) || !e.target.closest('button')) onOpen(id)
      }}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget || !['Enter', ' '].includes(e.key)) return
        e.preventDefault()
        onOpen(id)
      }}
    >
      <button
        type="button"
        className="al-view"
        aria-label={`查看：${label}`}
        onClick={(e) => {
          e.stopPropagation()
          onOpen(id)
        }}
      >
        <Maximize2 size={13} />
      </button>
      <div className="al-thumb">
        <img src={thumbnail} alt="" loading="lazy" draggable={false} />
        {kind === 'pose' && <span className="cl-video-badge">姿态</span>}
      </div>
      <div className="al-cap">
        <span>{label}</span>
        <small>{caption}</small>
      </div>
    </div>
  )
}

/**
 * 资产库的「内置模型」（scene-pose-system）：只读网格，名称和品类在本地筛选；
 * 双击或「查看」打开查看浮窗。放进场景在 3D 场景的资产面板里做。
 */
export function BuiltinModelBrowser({
  size,
  onOpen,
  onMine,
}: {
  size: number
  onMine: () => void
  onOpen: (items: BuiltinModel[], id: string) => void
}) {
  const [q, setQ] = useState('')
  const [category, setCategory] = useState('')
  const models = filterBuiltinModels(q)
  const groups = Object.entries(builtinModelCategories).map(([id, label]) => ({
    id,
    label,
    items: models.filter((m) => m.category === id),
  }))
  const found = groups.filter((g) => !category || g.id === category).flatMap((g) => g.items)
  const open = (id: string) => onOpen(found, id)
  return (
    <section className="al-board" aria-label="内置模型" tabIndex={-1}>
      <header className="al-head">
        <div className="al-crumb">
          <h2>内置模型</h2>
          <small>{found.length} 项</small>
        </div>
        <label className="al-search">
          <Search size={14} />
          <input
            type="search"
            aria-label="搜索内置模型"
            placeholder="搜索名称、品类"
            maxLength={200}
            value={q}
            onChange={(e) => setQ(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Escape' || e.nativeEvent.isComposing || !q) return
              e.preventDefault()
              setQ('')
            }}
          />
        </label>
      </header>
      <div className="al-filters">
        <AssetSourceSwitch kind="model" builtin onChange={onMine} />
        <div className="al-seg" role="group" aria-label="模型品类">
          <button type="button" aria-pressed={!category} onClick={() => setCategory('')}>
            全部<small>{models.length}</small>
          </button>
          {groups.map(({ id, label, items }) => (
            <button type="button" key={id} aria-pressed={category === id} onClick={() => setCategory(id)}>
              {label}
              <small>{items.length}</small>
            </button>
          ))}
        </div>
      </div>
      <div className="al-scroll">
        <p className="al-builtin-note">
          打开模型可查看尺寸和材质。在 3D 场景里，从「资产 → 模型 → 内置」拖入使用。
        </p>
        {found.length ? (
          <div className="al-tiles is-grid" style={{ '--al-size': `${size}px` } as React.CSSProperties}>
            {found.map((m) => (
              <BuiltinTile
                key={m.id}
                id={m.id}
                kind="model"
                label={m.label}
                thumbnail={builtinModelThumbnail(m.id)}
                caption={builtinModelCategories[m.category] ?? m.category}
                onOpen={open}
              />
            ))}
          </div>
        ) : (
          <div className="al-empty">
            <strong>没有符合条件的内置模型</strong>
            <span>换个名称试试。</span>
          </div>
        )}
      </div>
    </section>
  )
}

type BuiltinFilter = {
  filter: LibraryQuery
  list: ReturnType<typeof browseBuiltinPoses>
  change: (q: LibraryQuery) => void
}
const toggle = (q: LibraryQuery, id: string) => ({
  ...q,
  tags: q.tags.includes(id) ? q.tags.filter((k) => k !== id) : [...q.tags, id],
})

export function BuiltinTags({ list, filter, change }: BuiltinFilter) {
  const tags = list.tags.filter((t) => list.frequency.has(t.id) || filter.tags.includes(t.id))
  tags.sort((a, b) => (list.frequency.get(b.id) ?? 0) - (list.frequency.get(a.id) ?? 0))
  return (
    <section className="al-sec al-native-tags" aria-label="内置姿态标签">
      <header>姿态标签</header>
      {tags.map((t) => (
        <button
          key={t.id}
          type="button"
          data-glide
          className="al-row"
          aria-pressed={filter.tags.includes(t.id)}
          onClick={() => change(toggle(filter, t.id))}
        >
          <span className="al-name">{t.name}</span>
          <small className="al-n" aria-hidden="true">
            {list.frequency.get(t.id) ?? 0}
          </small>
          {filter.tags.includes(t.id) && <Check size={12} />}
        </button>
      ))}
      {!tags.length && <p className="al-sec-empty">换个关键词或品类试试</p>}
    </section>
  )
}

export function BuiltinPoseBrowser({
  size,
  onMine,
  onOpen,
  list,
  filter,
  change,
}: BuiltinFilter & {
  size: number
  onMine: () => void
  onOpen: (items: BuiltinPose[], id: string) => void
}) {
  const found = list.items
  const open = (id: string) => onOpen(found, id)
  const setQ = (q: string) => change({ ...filter, q })
  const category = filter.group
  const setCategory = (group: string) => change({ ...filter, group })
  return (
    <section className="al-board" aria-label="内置姿态" tabIndex={-1}>
      <header className="al-head">
        <div className="al-crumb">
          <h2>内置姿态</h2>
          <small>{found.length} 项</small>
        </div>
        <label className="al-search">
          <Search size={14} />
          <input
            type="search"
            aria-label="搜索内置姿态"
            placeholder="搜索名称、品类、标签、描述"
            maxLength={200}
            value={filter.q}
            onChange={(e) => setQ(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && !e.nativeEvent.isComposing && filter.q) {
                e.preventDefault()
                setQ('')
              }
            }}
          />
        </label>
      </header>
      <div className="al-filters">
        <AssetSourceSwitch kind="pose" builtin onChange={onMine} />
        <div className="al-seg" role="group" aria-label="品类">
          <button type="button" aria-pressed={!category} onClick={() => setCategory('')}>
            全部<small>{builtinPoses.length}</small>
          </button>
          {builtinPoseCategories.map(({ id, label }) => (
            <button type="button" key={id} aria-pressed={category === id} onClick={() => setCategory(id)}>
              {label}
            </button>
          ))}
        </div>
        <details className="al-tag-mobile">
          <summary>标签</summary>
          <BuiltinTags list={list} filter={filter} change={change} />
        </details>
        {filter.tags.map((id) => (
          <button key={id} className="al-chip" onClick={() => change(toggle(filter, id))}>
            {id}
            <X size={12} />
          </button>
        ))}
        {filter.tags.length > 1 && (
          <button
            type="button"
            className="btn is-sm"
            onClick={() => change({ ...filter, mode: filter.mode === 'any' ? 'all' : 'any' })}
          >
            {filter.mode === 'any' ? '任意一个' : '同时包含'}
          </button>
        )}
        {(category || filter.tags.length > 0 || filter.q) && (
          <button type="button" className="btn is-sm" onClick={() => change(blank())}>
            清除条件
          </button>
        )}
      </div>
      <div className="al-scroll">
        <div className="al-tiles is-grid" style={{ '--al-size': size + 'px' } as React.CSSProperties}>
          {found.map((pose) => (
            <BuiltinTile
              key={pose.id}
              id={pose.id}
              kind="pose"
              label={pose.label}
              thumbnail={builtinPoseThumbnail(pose.id)}
              caption={builtinPoseCategories.find((c) => c.id === pose.category)?.label ?? pose.category}
              onOpen={open}
            />
          ))}
        </div>
        {!found.length && (
          <div className="al-empty">
            <strong>没有符合条件的内置姿态</strong>
          </div>
        )}
      </div>
    </section>
  )
}
