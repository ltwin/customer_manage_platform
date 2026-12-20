import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import { Box, Camera, Cloud, Eye, EyeOff, Folder, Lightbulb, Lock, LockOpen, Plus, Shapes, X } from 'lucide-react'
import type { SceneObject } from '../api.ts'
import { canDrop, draggedObjects, type DropPlace } from '../grouping.ts'
import type { Selection } from '../input/selection.ts'
import { filterOutlineRows, outlineRows } from '../outlineRows.ts'
import { lockedAncestorOf, lockedIn, shownIn } from '../objects/shadowBudget.ts'
import type { KeyState } from '../timeline/keys.ts'

const icon = { primitive: Box, model_instance: Shapes, light: Lightbulb, camera: Camera, group: Folder, volume: Cloud } as const

/**
 * Where on a row a drop lands: the top and bottom quarter go before and
 * after it, and the middle half goes inside (any object may be a parent).
 */
function placeAt(e: DragEvent<HTMLElement>): DropPlace {
  const r = e.currentTarget.getBoundingClientRect()
  const y = (e.clientY - r.top) / Math.max(r.height, 1)
  return y < 0.25 ? 'before' : y > 0.75 ? 'after' : 'inside'
}

export function Outliner({
  objects,
  badge, componentRows, disclosure,
  selection,
  highlighted,
  baking,
  focusObject,
  readOnly,
  onSelect,
  onToggle,
  onDrop,
  keyStatus,
  onRename,
  onQuickAdd,
  onContextMenu,
}: {
  objects: readonly SceneObject[]
  componentRows?: (o: SceneObject,depth:number) => React.ReactNode
  disclosure?: (o: SceneObject) => React.ReactNode
  badge?: (o: SceneObject) => React.ReactNode
  selection: Selection
  /** Objects the assistant recently changed. */
  highlighted: ReadonlySet<string>
  baking?: ReadonlySet<string>
  focusObject?: { seq: number; objectID: string } | null
  readOnly: boolean
  onSelect: (id: string, mods: { mod: boolean; shift: boolean }, order: string[]) => void
  onToggle: (id: string, field: 'visible' | 'locked', value: boolean) => void
  /** Rows dropped before, after or inside another row: a reparent keeping world positions. */
  onDrop: (moving: string[], target: string, place: DropPlace) => void
  keyStatus?: ReadonlyMap<string, KeyState>
  onRename?: (id: string, name: string) => void
  onQuickAdd?: (x: number, y: number) => void
  onContextMenu?: (id: string, x: number, y: number) => void
}) {
  const list = useMemo(() => outlineRows(objects), [objects])
  const shown = useMemo(() => shownIn(objects), [objects])
  const locked = useMemo(() => lockedIn(objects), [objects])
  const [query, setQuery] = useState('')
  const search = useRef<HTMLInputElement>(null)
  const [rename, setRename] = useState<{ id: string; value: string } | null>(null)
  const rows = useMemo(() => filterOutlineRows(list, query), [list, query])
  const tree = useRef<HTMLDivElement>(null)
  const focusSeq = useRef(0)
  const [flash, setFlash] = useState<typeof focusObject>(null)
  useLayoutEffect(() => {
    if (!focusObject || focusObject.seq <= focusSeq.current) return
    const { objectID } = focusObject
    if (list.some((row) => row.object.id === objectID) &&
        !rows.some((row) => row.object.id === objectID)) {
      setQuery('')
      return
    }
    focusSeq.current = focusObject.seq
    const row = tree.current?.querySelector(`[data-object-id="${CSS.escape(objectID)}"]`)
    if (row) {
      row.scrollIntoView({ block: 'nearest' })
      setFlash(focusObject)
    }
  }, [focusObject, list, rows])
  useEffect(() => {
    if (!flash) return
    const timer = window.setTimeout(() => setFlash(null), 1800)
    return () => window.clearTimeout(timer)
  }, [flash])
  const order = rows.map((r) => r.object.id)
  const [moving, setMoving] = useState<string[] | null>(null)
  const [over, setOver] = useState<{ id: string; place: DropPlace } | null>(null)
  const end = () => {
    setMoving(null)
    setOver(null)
  }
  return (
    <div className="cc-scene-outliner-wrap">
      <header className="cc-scene-outliner-head">
        <h3>大纲</h3>
        <span title="物件总数">{objects.length}</span>
        <div className="cc-scene-outliner-search">
          <input
            ref={search}
            type="search"
            aria-label="搜索物件"
            placeholder="搜索物件…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation()
              if (e.key !== 'Escape' || e.nativeEvent.isComposing) return
              e.preventDefault()
              if (query) setQuery('')
              else e.currentTarget.blur()
            }}
          />
          {query && <button type="button" aria-label="清空物件搜索" onClick={() => {
            setQuery('')
            search.current?.focus()
          }}><X size={12} /></button>}
        </div>
        {onQuickAdd && <button type="button" className="btn" aria-label="添加物件" title="添加物件" disabled={readOnly} onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect()
          onQuickAdd(rect.right, rect.bottom + 4)
        }}><Plus size={14} /></button>}
      </header>
      <div ref={tree} className="cc-scene-outliner" role="tree" aria-label="物件列表">
        {rows.map(({ object: o, depth }) => {
          const Icon = icon[o.kind as keyof typeof icon] ?? Box
          const selected = selection.selected.includes(o.id)
          const ks = keyStatus?.get(o.id)
          const keyLabel = ks === 'key' ? '当前帧有关键帧' : ks === 'changed' ? '有未记录改动' : '有动画通道'
          const inheritedHidden = o.visible && !shown(o.id)
          const inheritedLocked = !o.locked && locked(o.id)
          const lockedBy = inheritedLocked ? lockedAncestorOf(objects, o.id) : null
          return (
            <Fragment key={o.id}>
            <div
              role="treeitem"
              aria-selected={selected}
              aria-level={depth + 1}
              data-object-id={o.id}
              data-pose-drop-object-id={o.id}
              data-focus-flash={flash?.objectID === o.id || undefined}
              className={`cc-scene-row ${selected ? 'is-selected' : ''} ${selection.active === o.id ? 'is-active' : ''} ${o.visible ? '' : 'is-hidden'} ${inheritedHidden ? 'is-hidden-inherited' : ''} ${o.locked ? 'is-locked' : ''} ${inheritedLocked ? 'is-locked-inherited' : ''} ${over?.id === o.id ? `is-drop-${over.place}` : ''} ${highlighted.has(o.id) ? 'is-agent-highlighted' : ''} ${baking?.has(o.id) ? 'is-agent-baking' : ''}`}
              style={{ paddingLeft: 8 + depth * 14 }}
              onClick={(e) => onSelect(o.id, { mod: e.metaKey || e.ctrlKey, shift: e.shiftKey }, order)}
              onContextMenu={(e) => {
                if (!onContextMenu) return
                e.preventDefault()
                onContextMenu(o.id, e.clientX, e.clientY)
              }}
              draggable={!readOnly && rename?.id !== o.id}
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = 'move'
                e.dataTransfer.setData('text/plain', o.id)
                setMoving(draggedObjects(objects, selection, o.id))
              }}
              onDragOver={(e) => {
                if (!moving) return
                const place = placeAt(e)
                if (!canDrop(objects, moving, o.id, place)) {
                  if (over?.id === o.id) setOver(null)
                  return
                }
                e.preventDefault()
                e.dataTransfer.dropEffect = 'move'
                if (over?.id !== o.id || over.place !== place) setOver({ id: o.id, place })
              }}
              onDragLeave={() => over?.id === o.id && setOver(null)}
              onDrop={(e) => {
                e.preventDefault()
                const place = placeAt(e)
                if (moving && canDrop(objects, moving, o.id, place)) onDrop(moving, o.id, place)
                end()
              }}
              onDragEnd={end}
            >
              {disclosure?.(o) ?? <Icon size={14} />}
              {rename?.id === o.id && !readOnly ? (
                <input
                  className="cc-scene-row-name"
                  aria-label="物件名称"
                  maxLength={80}
                  autoFocus
                  value={rename.value}
                  onFocus={(e) => e.currentTarget.select()}
                  onClick={(e) => e.stopPropagation()}
                  onContextMenu={(e) => e.stopPropagation()}
                  onChange={(e) => setRename({ id: o.id, value: e.target.value })}
                  onKeyDown={(e) => {
                    e.stopPropagation()
                    if (e.nativeEvent.isComposing) return
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      e.currentTarget.blur()
                    } else if (e.key === 'Escape') {
                      e.preventDefault()
                      setRename(null)
                    }
                  }}
                  onBlur={(e) => {
                    const next = e.currentTarget.value.trim()
                    setRename(null)
                    if (next !== (o.name || '')) onRename?.(o.id, next)
                  }}
                />
              ) : (
                <span className="cc-scene-row-name" onDoubleClick={!readOnly && onRename ? () => setRename({ id: o.id, value: o.name || '' }) : undefined}>
                  {o.name || '未命名'}
                </span>
              )}
              {!rename && badge?.(o)}
              {ks && <span className="cc-scene-row-key" role="img" data-key={ks} aria-label={keyLabel} title={ks === 'animated' ? '其他帧有关键帧' : keyLabel} />}
              {baking?.has(o.id) ? <span className="cc-scene-row-agent">助手正在生成</span> :
                highlighted.has(o.id) && <span className="cc-scene-row-agent">助手刚刚修改</span>}
              <button
                type="button"
                className="cc-scene-row-eye"
                data-off={!o.visible || undefined}
                data-inherited={inheritedHidden || undefined}
                aria-label={o.visible ? '隐藏' : '显示'}
                title={inheritedHidden ? '父级已隐藏' : o.visible ? '隐藏' : '显示'}
                disabled={readOnly}
                onClick={(e) => {
                  e.stopPropagation()
                  onToggle(o.id, 'visible', !o.visible)
                }}
              >
                {o.visible ? <Eye size={13} /> : <EyeOff size={13} />}
              </button>
              <button
                type="button"
                className="cc-scene-row-lock"
                data-locked={o.locked || undefined}
                data-inherited={inheritedLocked || undefined}
                aria-label={o.locked ? '解锁' : '锁定'}
                title={lockedBy ? `父级「${lockedBy.name || '未命名'}」已锁定` : o.locked ? '解锁' : '锁定'}
                disabled={readOnly}
                onClick={(e) => {
                  e.stopPropagation()
                  onToggle(o.id, 'locked', !o.locked)
                }}
              >
                {o.locked || inheritedLocked ? <Lock size={13} /> : <LockOpen size={13} />}
              </button>
            </div>
            {componentRows?.(o,depth)}
            </Fragment>
          )
        })}
        {query.trim() && !rows.length && <p className="cc-scene-outliner-empty" role="status">没有匹配的物件</p>}
      </div>
    </div>
  )
}
