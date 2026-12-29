import { useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import { fitted } from '../fixtures/catalog.ts'
import { LampDesk,Bone, Box, Camera, ChevronRight, Cloud, Link2, Eye, EyeOff, Folder, Lightbulb, Lock, LockOpen, Plus, Shapes, X } from 'lucide-react'
import type { SceneObject } from '../api.ts'
import { canDrop, draggedObjects, type DropPlace } from '../grouping.ts'
import { bindings, type RelationRequest } from '../rig/attachmentRuntime.ts'
import type { Relations } from '../rig/relations.ts'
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
  relations,
  openRelations,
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
  relations?: Relations
  openRelations?: (id: string, request?: RelationRequest) => void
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
  const list = useMemo(() => outlineRows(relations?.outline ?? objects), [objects, relations])
  const parents = useMemo(() => new Set(list.map((r) => r.object.parent_id)), [list])
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set())
  const shown = useMemo(() => shownIn(objects), [objects])
  const locked = useMemo(() => lockedIn(objects), [objects])
  const [query, setQuery] = useState('')
  const search = useRef<HTMLInputElement>(null)
  const [rename, setRename] = useState<{ id: string; value: string } | null>(null)
  const rows = useMemo(() => {
    if (query.trim() || !folded.size) return filterOutlineRows(list, query)
    let hideBelow = Infinity
    return list.filter(({ object, depth }) => {
      if (depth > hideBelow) return false
      hideBelow = folded.has(object.id) ? depth : Infinity
      return true
    })
  }, [list, query, folded])
  const tree = useRef<HTMLDivElement>(null)
  const focusSeq = useRef(0)
  const [flash, setFlash] = useState<typeof focusObject>(null)
  useLayoutEffect(() => {
    if (!focusObject || focusObject.seq <= focusSeq.current) return
    const { objectID } = focusObject
    if (list.some((row) => row.object.id === objectID) &&
        !rows.some((row) => row.object.id === objectID)) {
      if (query) setQuery('')
      if (folded.size) {
        const next = new Set(folded)
        const parentsByID = new Map(list.map((r) => [r.object.id, r.object.parent_id]))
        for (let p = parentsByID.get(objectID); p; p = parentsByID.get(p)) next.delete(p)
        if (next.size !== folded.size) setFolded(next)
      }
      return
    }
    focusSeq.current = focusObject.seq
    const row = tree.current?.querySelector(`[data-object-id="${CSS.escape(objectID)}"]`)
    if (row) {
      row.scrollIntoView({ block: 'nearest' })
      setFlash(focusObject)
    }
  }, [focusObject, list, rows, folded, query])
  useEffect(() => {
    if (!flash) return
    const timer = window.setTimeout(() => setFlash(null), 1800)
    return () => window.clearTimeout(timer)
  }, [flash])
  const order = rows.map((r) => r.object.id)
  const [moving, setMoving] = useState<string[] | null>(null)
  const [over, setOver] = useState<{ id: string; place: DropPlace | 'bone' } | null>(null)
  // On macOS holding Shift before pointer-down can suppress HTML dragstart.
  // Capture that gesture, leaving a Shift click to the ordinary range selector.
  const held = useRef<{ id: string; x: number; y: number; moved: boolean } | null>(null)
  const skipClick = useRef(false)
  const end = () => {
    held.current = null
    setMoving(null)
    setOver(null)
  }
  const canBind = (childID: string, target: SceneObject) => {
    if (!relations || readOnly || !bindings?.hasRig?.(target) || locked(target.id) || locked(childID)) return false
    const child = objects.find((item) => item.id === childID)
    return child && !bindings.hasRig(child) && canDrop(objects, [childID], target.id, 'inside')
  }
  const boneAt = (id: string, x: number, y: number) => {
    const row = document.elementFromPoint(x, y)?.closest<HTMLElement>('.cc-scene-row')
    if (!row || !tree.current?.contains(row)) return
    const target = objects.find((o) => o.id === row.dataset.objectId)
    return target && canBind(id, target) ? target.id : undefined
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
      <div ref={tree} className="cc-scene-outliner" role="tree" aria-label="物件列表"
        onPointerDownCapture={() => { skipClick.current = false }}
        onClickCapture={(e) => {
          if (!skipClick.current || !e.detail) return
          skipClick.current = false
          e.stopPropagation()
        }}
        onPointerMove={(e) => {
          const press = held.current
          if (!press || (!press.moved && Math.hypot(e.clientX - press.x, e.clientY - press.y) < 5)) return
          press.moved = true
          const id = boneAt(press.id, e.clientX, e.clientY)
          if (id !== over?.id) setOver(id ? { id, place: 'bone' } : null)
        }}
        onPointerUp={(e) => {
          const press = held.current
          if (!press) return
          end()
          if (!press.moved) return
          skipClick.current = true
          const actorID = boneAt(press.id, e.clientX, e.clientY)
          if (actorID) openRelations?.(press.id, { setup: true, actorID })
        }}
        onPointerCancel={() => { if (held.current) end() }}
        onLostPointerCapture={() => { if (held.current) end() }}>
        {rows.map(({ object: o, depth }) => {
          const Icon = fitted(o.light) ? LampDesk : (icon[o.kind as keyof typeof icon] ?? Box)
          const selected = selection.selected.includes(o.id)
          const ks = keyStatus?.get(o.id)
          const relation = relations?.byChild.get(o.id)
          const driver = relation?.link.driver
          const target = driver ? bindings?.label?.(driver.bone) ?? driver.bone : 'IK'
          const relationTitle = relation ? (driver ? '骨骼父级' : 'IK 接触') + ' · ' + (relation.actor.name || '未命名骨架') + ' / ' +
            (driver ? target : relation.link.targets?.map((s) => bindings?.label?.(s.bone) ?? s.bone).join('、')) : ''
          const branch = !!relations && parents.has(o.id)
          const expanded = !!query.trim() || !folded.has(o.id)
          const boneDrop = (e: DragEvent<HTMLElement>) => e.shiftKey && moving?.length === 1 && canBind(moving[0], o)
          const keyLabel = ks === 'key' ? '当前帧有关键帧' : ks === 'changed' ? '有未记录改动' : '有动画通道'
          const inheritedHidden = o.visible && !shown(o.id)
          const inheritedLocked = !o.locked && locked(o.id)
          const lockedBy = inheritedLocked ? lockedAncestorOf(objects, o.id) : null
          return (
            <div
              key={o.id}
              role="treeitem"
              aria-selected={selected}
              aria-level={depth + 1}
              aria-expanded={branch ? expanded : undefined}
              data-related={!!driver || undefined}
              data-object-id={o.id}
              data-pose-drop-object-id={o.id}
              data-focus-flash={flash?.objectID === o.id || undefined}
              className={`cc-scene-row ${selected ? 'is-selected' : ''} ${selection.active === o.id ? 'is-active' : ''} ${o.visible ? '' : 'is-hidden'} ${inheritedHidden ? 'is-hidden-inherited' : ''} ${o.locked ? 'is-locked' : ''} ${inheritedLocked ? 'is-locked-inherited' : ''} ${over?.id === o.id ? `is-drop-${over.place}` : ''} ${highlighted.has(o.id) ? 'is-agent-highlighted' : ''} ${baking?.has(o.id) ? 'is-agent-baking' : ''}`}
              style={{ paddingLeft: 8 + depth * 14 }}
              onPointerDown={(e) => {
                if (!relations || readOnly || !e.shiftKey || e.button !== 0 || locked(o.id) || bindings?.hasRig?.(o)
                  || (e.target as Element).closest('input,button')) return
                e.preventDefault()
                e.currentTarget.setPointerCapture(e.pointerId)
                held.current = { id: o.id, x: e.clientX, y: e.clientY, moved: false }
              }}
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
                const place = boneDrop(e) ? 'bone' : placeAt(e)
                if (place !== 'bone' && ((relations && e.shiftKey) || !canDrop(objects, moving, o.id, place))) {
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
                if (moving && canDrop(objects, moving, o.id, place)) {
                  if (boneDrop(e)) openRelations?.(moving[0], { setup: true, actorID: o.id })
                  else if (!relations || !e.shiftKey) onDrop(moving, o.id, place)
                }
                end()
              }}
              onDragEnd={end}
            >
              {relations && (branch ? (
                <button type="button" className="cc-row-fold" aria-label={(expanded ? '折叠' : '展开') + (o.name || '物件')}
                  disabled={!!query.trim()} onClick={(e) => {
                    e.stopPropagation()
                    const next = new Set(folded)
                    if (expanded) next.add(o.id)
                    else next.delete(o.id)
                    setFolded(next)
                  }}><ChevronRight size={12} /></button>
              ) : <span className="cc-row-indent" aria-hidden="true" />)}
              <Icon size={14} />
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
              {over?.id === o.id && over.place === 'bone' && <span className="cc-row-drop-hint">设置骨骼父级</span>}
              {relation && !rename && (
                <button type="button" className="cc-row-relation" data-kind={driver ? 'parent' : 'ik'}
                  aria-label={'查看关系 · ' + (o.name || '未命名物件') + ' · ' + target} title={relationTitle}
                  onClick={(e) => { e.stopPropagation(); openRelations?.(o.id) }}>
                  {driver ? <Bone size={12} /> : <Link2 size={12} />}<span>{target}</span>
                </button>
              )}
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
          )
        })}
        {query.trim() && !rows.length && <p className="cc-scene-outliner-empty" role="status">没有匹配的物件</p>}
      </div>
    </div>
  )
}
