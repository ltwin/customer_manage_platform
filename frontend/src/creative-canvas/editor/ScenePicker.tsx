import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { ChevronLeft } from 'lucide-react'
import { readScene } from '../../creative-scene/api.ts'
import { listClick, type Selection } from '../../creative-scene/input/selection.ts'
import type { SceneRefDraft } from './promptReferences.ts'
import {
  dragSelection,
  edgeScroll,
  pickedObjects,
  pickerObjectLabel,
  pickerRows,
  type PickerObject,
} from './scenePickerModel.ts'

const maxObjects = 50
const kindIcon: Record<string, string> = {
  group: '▤',
  light: '✦',
  camera: '◉',
  model_instance: '◆',
  volume: '☁',
}

export type SceneObjects = { title: string; objects: PickerObject[] }
// 同一次打开菜单里展开过的场景不再重读。
export type SceneObjectCache = Map<string, Promise<SceneObjects>>

async function imageObjects(documentID: string): Promise<SceneObjects> {
  const { readImageDocument } = await import('../../creative-image/api.ts')
  const doc = await readImageDocument(documentID)
  if (doc.trashed_at) throw new Error('图像文档已不可用')
  return {
    title: doc.title,
    objects: doc.image.layers.map(({ id, name, kind, parent_id, order, mask }) =>
      ({ id, name, kind, parent_id, order: -order, hasMask: !!mask })),
  }
}

function loadObjects(cache: SceneObjectCache, documentID: string, image?: boolean, current?: () => SceneObjects) {
  let load = cache.get(documentID)
  if (!load) {
    load = image ? (current ? Promise.resolve(current()) : imageObjects(documentID)) : readScene(documentID).then((doc) => ({
      title: doc.title,
      objects: doc.scene.objects.map((o) => ({
        id: o.id,
        name: o.name,
        kind: o.kind,
        parent_id: o.parent_id,
        order: o.order,
      })),
    }))
    // 读失败不留在缓存里，点「重试」能重新读。
    load.catch(() => cache.delete(documentID))
    cache.set(documentID, load)
  }
  return load
}

// 场景的物件列表：单击、Cmd/Ctrl 增减、Shift 范围，按住在列表里拖过连续多行。
// 一个都不选（或选「整个场景」）就是引用整个场景。
export function ScenePicker({
  documentID,
  title,
  image, initialMask, current,
  initial = [],
  cache,
  onBack,
  onCancel,
  onConfirm,
}: {
  documentID: string
  title: string
  image?: boolean
  initialMask?: boolean
  current?: () => SceneObjects
  initial?: string[]
  cache: SceneObjectCache
  onBack?: () => void
  onCancel: () => void
  onConfirm: (ref: SceneRefDraft) => void
}) {
  const noun = image ? '图层' : '物件'
  const whole = image ? '整份图像文档' : '整个场景'
  const [maskID, setMaskID] = useState(initialMask ? initial[0] : undefined)
  const [scene, setScene] = useState<SceneObjects | null>(null)
  const [failed, setFailed] = useState('')
  const [attempt, setAttempt] = useState(0)
  const pendingSearch = useRef(false)
  const [query, setQuery] = useState('')
  const [keyboardRow, setKeyboardRow] = useState<string | null | undefined>(undefined)
  const listID = useId()
  const [selection, setSelection] = useState<Selection>({
    selected: initial,
    active: initial.at(-1) ?? null,
  })
  const list = useRef<HTMLDivElement>(null)
  const drag = useRef<{
    anchor: string
    base: Selection
    additive: boolean
    moved: boolean
    y: number
    x: number
    frame: number
  } | null>(null)

  useEffect(() => {
    let live = true
    setFailed('')
    loadObjects(cache, documentID, image, current).then(
      (value) => {
        if (live) setScene(value)
      },
      (e: unknown) => {
        if (!live) return
        pendingSearch.current = false
        setFailed(e instanceof Error ? e.message : `${noun}列表没有读出来`)
      },
    )
    return () => {
      live = false
    }
  }, [cache, documentID, attempt, image, current, noun])
  useEffect(() => () => cancelAnimationFrame(drag.current?.frame ?? 0), [])

  const rows = scene ? pickerRows(scene.objects, query) : []
  // 重新编辑时，原来引用的物件可能已经不在场景里：照样列出、保持选中，
  // 摄影师可以取消它；不取消就原样带上，不会悄悄变成整个场景。
  const known = new Set(scene?.objects.map((o) => o.id))
  const missing = scene ? initial.filter((id) => !known.has(id)) : []
  const order = [
    ...missing,
    ...rows.filter((row) => row.matched).map((row) => row.object.id),
  ]
  // undefined: no keyboard highlight; null: the whole-scene row.
  // Search navigation starts at a matching object and skips its disabled parents.
  const keyboardOrder = query.trim() ? (order.length ? order : [null]) : [null, ...order]
  const activeRow = keyboardRow !== undefined && keyboardOrder.includes(keyboardRow)
    ? keyboardRow : undefined
  const rowID = (id: string | null) => id === null ? `${listID}-whole` : `${listID}-object-${id}`
  const count = selection.selected.length

  const single = image && count === 1 ? scene?.objects.find(o => o.id === selection.selected[0]) : undefined
  const unavailable = image && (missing.some(id => selection.selected.includes(id)) ||
    (single && single.id === maskID && !single.hasMask))

  function confirm(selected = selection) {
    if (!scene || selected.selected.length > maxObjects) return
    const picked = pickedObjects(selected, scene.objects)
    const gone = missing.filter((id) => selected.selected.includes(id))
    const mask = image && !!maskID && picked.length === 1 && picked[0]?.id === maskID
    if (image && (gone.length || (mask && !picked[0]?.hasMask))) return
    onConfirm({
      ...(image && { image: true as const }),
      ...(mask && { mask: true as const }),
      documentID,
      title: scene.title || title,
      objectIDs: [...picked.map((o) => o.id), ...gone],
      names: [...picked.map(pickerObjectLabel), ...gone.map(() => '')],
    })
  }
  // The document can still be loading when a keyboard user confirms a
  // search. Only consume that Enter for the same, still active query.
  useEffect(() => {
    if (!scene || !pendingSearch.current) return
    pendingSearch.current = false
    const id = order[0]
    if (id && query.trim() && !count) confirm({ selected: [id], active: id })
  })
  function onSearchKey(e: KeyboardEvent<HTMLInputElement>) {
    e.stopPropagation()
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Escape') {
      e.preventDefault()
      onCancel()
    } else if (e.key === 'ArrowLeft' && !query && onBack) {
      e.preventDefault()
      onBack()
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (!scene) return
      const current = activeRow === undefined ? -1 : keyboardOrder.indexOf(activeRow)
      const step = e.key === 'ArrowDown' ? 1 : -1
      const next = current < 0
        ? (step === 1 ? 0 : keyboardOrder.length - 1)
        : (current + step + keyboardOrder.length) % keyboardOrder.length
      const id = keyboardOrder[next]!
      setKeyboardRow(id)
      document.getElementById(rowID(id))?.scrollIntoView({ block: 'nearest' })
    } else if ((e.ctrlKey || e.metaKey) && e.key === ' ' && activeRow !== undefined) {
      e.preventDefault()
      const id = activeRow
      setSelection((old) => id === null
        ? { selected: [], active: null }
        : listClick(old, id, order, { mod: true, shift: false }))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (!scene) {
        pendingSearch.current = !!image && !failed && !!query.trim() && !count
        return
      }
      const target = activeRow === undefined && query.trim() && count === 0 ? order[0] : activeRow
      if (target === undefined && query.trim() && count === 0) return
      if (target === null) confirm({ selected: [], active: null })
      else if (target === undefined || selection.selected.includes(target)) confirm()
      else confirm({ selected: [target], active: target })
    }
  }

  function rowAt(x: number, y: number): string | null {
    const el = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-object]')
    return el && list.current?.contains(el) && el.dataset.matched === 'true'
      ? (el.dataset.object ?? null)
      : null
  }
  function dragTo(x: number, y: number) {
    const d = drag.current
    if (!d) return
    const id = rowAt(x, y)
    if (!id) return
    if (id !== d.anchor) d.moved = true
    if (d.moved) setSelection(dragSelection(d.base, d.anchor, id, order, d.additive))
  }
  // 拖到上下边缘时自动滚，滚的同时按指针所在的行继续扩选。
  function scrollLoop() {
    const d = drag.current
    const el = list.current
    if (!d || !el) return
    const rect = el.getBoundingClientRect()
    const step = edgeScroll(d.y, rect.top, rect.bottom)
    if (step) {
      el.scrollTop += step
      dragTo(d.x, Math.min(Math.max(d.y, rect.top + 1), rect.bottom - 1))
    }
    d.frame = requestAnimationFrame(scrollLoop)
  }
  function onPointerDown(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || e.shiftKey) return
    const id = rowAt(e.clientX, e.clientY)
    if (!id) return
    setKeyboardRow(undefined)
    const additive = e.metaKey || e.ctrlKey
    drag.current = {
      anchor: id,
      base: additive ? selection : { selected: [], active: null },
      additive,
      moved: false,
      x: e.clientX,
      y: e.clientY,
      frame: requestAnimationFrame(scrollLoop),
    }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  function onPointerMove(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current
    if (!d) return
    d.x = e.clientX
    d.y = e.clientY
    dragTo(e.clientX, e.clientY)
  }
  function onPointerUp(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current
    drag.current = null
    if (d) cancelAnimationFrame(d.frame)
    if (d?.moved) return
    const id = rowAt(e.clientX, e.clientY)
    if (!id) return
    setKeyboardRow(undefined)
    setSelection((old) =>
      listClick(old, id, order, { mod: e.metaKey || e.ctrlKey, shift: e.shiftKey }),
    )
  }

  return (
    <div className="cc-scene-picker">
      <header>
        {onBack && (
          <button type="button" aria-label="返回" title="返回" onClick={onBack}>
            <ChevronLeft size={14} />
          </button>
        )}
        <b>{scene?.title || title || (image ? '未命名图像文档' : '未命名场景')}</b>
      </header>
      <input
        type="search"
        className="cc-prompt-search"
        aria-label={`搜索${noun}`}
        placeholder={`搜索${noun}`}
        value={query}
        autoFocus
        aria-controls={scene ? listID : undefined}
        aria-activedescendant={scene && activeRow !== undefined ? rowID(activeRow) : undefined}
        onBlur={() => { pendingSearch.current = false }}
        onChange={(e) => {
          pendingSearch.current = false
          setQuery(e.target.value)
          setKeyboardRow(undefined)
        }}
        onKeyDown={onSearchKey}
      />
      {failed ? (
        <p role="alert">
          {failed}
          <button type="button" onClick={() => setAttempt((n) => n + 1)}>
            重试
          </button>
        </p>
      ) : !scene ? (
        <p role="status">正在读取{noun}…</p>
      ) : (
        <div
          ref={list}
          id={listID}
          className="cc-scene-picker-list"
          role="listbox"
          aria-label={image ? '文档里的图层' : '场景里的物件'}
          aria-multiselectable="true"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={() => {
            cancelAnimationFrame(drag.current?.frame ?? 0)
            drag.current = null
          }}
        >
          <button
            type="button"
            role="option"
            className="cc-scene-picker-whole"
            id={rowID(null)}
            data-keyboard-active={activeRow === null || undefined}
            aria-selected={count === 0}
            onClick={() => {
              setKeyboardRow(undefined)
              setSelection({ selected: [], active: null })
            }}
          >
            {whole}
          </button>
          {missing.map((id) => (
            <div
              key={id}
              role="option"
              id={rowID(id)}
              data-keyboard-active={activeRow === id || undefined}
              data-object={id}
              data-matched="true"
              data-missing="true"
              aria-selected={selection.selected.includes(id)}
              title={id}
              style={{ paddingLeft: 8 }}
            >
              <span className="cc-mention-icon">⊘</span>
              <span>{image ? '已删除的图层' : '已不在场景里的物件'}</span>
            </div>
          ))}
          {rows.map(({ object, depth, matched }) => (
            <div
              key={object.id}
              role="option"
              id={rowID(object.id)}
              data-keyboard-active={activeRow === object.id || undefined}
              data-object={object.id}
              data-matched={matched}
              aria-selected={selection.selected.includes(object.id)}
              aria-disabled={!matched || undefined}
              style={{ paddingLeft: 8 + depth * 14 }}
            >
              <span className="cc-mention-icon">{kindIcon[object.kind] ?? '▣'}</span>
              <span>{pickerObjectLabel(object)}</span>
            </div>
          ))}
          {!rows.length && <p>没有匹配的{noun}</p>}
        </div>
      )}
      {single && (single.hasMask || single.id === maskID) && (
        <label className="cc-picker-mask">
          <input type="checkbox" checked={maskID === single.id}
            onChange={event => setMaskID(event.target.checked ? single.id : undefined)} />
          {single.hasMask ? '引用图层蒙版' : '蒙版已删除，请取消勾选'}
        </label>
      )}
      <footer>
        <span role="status">
          {count === 0
            ? whole
            : unavailable ? '请重新选择图层' : count > maxObjects
              ? `一次最多引用 ${maxObjects} 个${noun}`
              : `已选 ${count} 个${noun}`}
        </span>
        <button
          type="button"
          disabled={!scene || count > maxObjects || !!unavailable}
          onClick={() => confirm()}
        >
          插入
        </button>
      </footer>
    </div>
  )
}
