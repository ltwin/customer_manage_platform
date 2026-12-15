import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type DragEvent } from 'react'
import {
  ArrowDown,
  CornerDownRight,
  Grid2x2,
  Images,
  RectangleCircle,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Copy,
  Eye,
  EyeOff,
  Ellipsis,
  Folder,
  FolderPlus,
  ImagePlus,
  Lock,
  Merge,
  Move,
  Plus,
  Trash2,
} from 'lucide-react'
import { DarkroomSelect, type SelectOption } from '../../creative-canvas/components/DarkroomSelect.tsx'
import { GeometryInput } from './GeometryOptions.tsx'
import { SplitHandle } from '../../creative-canvas/components/SplitHandle.tsx'
import type { ImageCanvas, ImageLayer, ImageManifest, ImageMaskProperties } from '../api.ts'
import {
  blendModeLabel,
  LAYER_COLOR_TAGS,
  PIXEL_BLEND_MODES,
  type BlendMode,
  type LayerColorTag,
} from '../engine/blendModes.ts'
import type { AffineTransform, IntRect } from '../engine/geometry.ts'
import { rasterThumbnail, type ThumbnailReader } from '../state/layerThumbnail.ts'
import { thumbnailPlan, type LayerThumbnailCache } from '../state/thumbnailCache.ts'
import { layerPath } from '../state/layerPick.ts'
import { shortcutLabel, type ImageToolID } from '../state/keymap.ts'
import { canClip, neighbor, planDrop, type LayerDrop } from '../state/layerStack.ts'
import {
  IMAGE_DOCK_WIDTH_MAX,
  IMAGE_DOCK_WIDTH_MIN,
  IMAGE_PROPS_RATIO_MAX,
  IMAGE_PROPS_RATIO_MIN,
} from './layout.ts'

const PIXEL_BLEND_OPTIONS: SelectOption<BlendMode>[] = PIXEL_BLEND_MODES.map((m) => ({
  value: m.id,
  label: m.label,
  dividerBefore: m.dividerBefore,
}))

const GROUP_BLEND_OPTIONS: SelectOption<BlendMode>[] = [
  { value: 'pass_through', label: '穿透' },
  ...PIXEL_BLEND_OPTIONS.map((o, idx) => (idx === 0 ? { ...o, dividerBefore: true } : o)),
]

type LayerRow = {
  layer: ImageLayer
  depth: number
  hasChildren: boolean
  above?: ImageLayer
}

function buildDisplayRows(
  layers: readonly ImageLayer[],
  collapsed: ReadonlySet<string>,
): LayerRow[] {
  const childrenByParent = new Map<string | null, ImageLayer[]>()
  for (const l of layers) {
    const p = l.parent_id ?? null
    const list = childrenByParent.get(p) ?? []
    list.push(l)
    childrenByParent.set(p, list)
  }
  // Photoshop stack order: highest `order` is topmost visually.
  for (const list of childrenByParent.values()) {
    list.sort((a, b) => b.order - a.order)
  }
  const rows: LayerRow[] = []
  const visit = (parentID: string | null, depth: number) => {
    const list = childrenByParent.get(parentID) ?? []
    for (const [index, l] of list.entries()) {
      const kids = childrenByParent.get(l.id) ?? []
      rows.push({ layer: l, depth, hasChildren: kids.length > 0, above: list[index - 1] })
      if (l.kind === 'group' && !collapsed.has(l.id)) {
        visit(l.id, depth + 1)
      }
    }
  }
  visit(null, 0)
  return rows
}

type MaskControls = {
  editing: boolean
  allowCreate: boolean
  select: (id: string) => void
  create: (invert: boolean) => void
  remove: () => void
  patch: (layer: ImageLayer, props: ImageMaskProperties, preview: boolean) => void
}

type ThumbnailSource = {
  cache: () => LayerThumbnailCache | undefined
  manifests: ReadonlyMap<string, ImageManifest>
  read: ThumbnailReader | null
}

const LayerThumb = memo(function LayerThumb({
  layer,
  canvas,
  controls,
  mask = false,
}: {
  layer: ImageLayer
  canvas: ImageCanvas
  controls: ThumbnailSource
  mask?: boolean
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const { root, signature, matrix, background, width, height, w, h } = thumbnailPlan(layer, canvas, mask)
  const { a, b, c, d, tx, ty } = matrix
  const manifest = root ? controls.manifests.get(root) : undefined
  const { read, cache } = controls

  // Depend on the actual projection, not the layer object. Renaming,
  // reordering and changing visibility must not restart all the previews.
  useEffect(() => {
    const el = ref.current
    const ctx = el?.getContext('2d')
    if (!el || !ctx) return
    const keepPrevious = el.dataset.ready === 'true'
    el.dataset.ready = 'false'
    delete el.dataset.source
    const plan = { root, signature, width, height, w, h, matrix: { a, b, c, d, tx, ty }, background }
    let job: AbortController | undefined
    let timer: number | undefined
    const stop = () => {
      window.clearTimeout(timer)
      job?.abort()
      job = undefined
    }
    const start = async () => {
      if (job || el.dataset.ready === 'true') return
      job = new AbortController()
      const { signal } = job
      const thumbnails = cache()
      const hit = await thumbnails?.lookup(plan)
      if (signal.aborted) return
      if (hit) {
        ctx.putImageData(new ImageData(hit.pixels, w, h), 0, 0)
        el.dataset.source = hit.source
        el.dataset.ready = 'true'
        return
      }
      if (!read || (root && !manifest)) {
        ctx.clearRect(0, 0, w, h)
        return
      }
      const run = async () => {
        try {
          const rgba = await rasterThumbnail(
            plan,
            w,
            h,
            manifest,
            plan.matrix,
            background,
            read,
            signal,
            keepPrevious
              ? undefined
              : (partial) => {
                  ctx.putImageData(new ImageData(partial, w, h), 0, 0)
                  el.dataset.ready = 'partial'
                },
          )
          if (signal.aborted) return
          thumbnails?.save(plan, rgba)
          ctx.putImageData(new ImageData(rgba, w, h), 0, 0)
          el.dataset.source = 'render'
          el.dataset.ready = 'true'
        } catch {
          if (!signal.aborted) {
            job = undefined
            ctx.clearRect(0, 0, w, h)
            el.dataset.ready = 'error'
            window.addEventListener('online', retry, { once: true })
          }
        }
      }
      // Deliberately coalesce only misses. Cached thumbnails need no timer,
      // worker, tile ticket or GPU device, including during a cold open.
      if (!manifest?.tiles.length) void run()
      else timer = window.setTimeout(() => void run(), 60)
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) void start()
      else stop()
    })
    observer.observe(el)
    const retry = () => {
      if (el.dataset.ready === 'error') {
        observer.unobserve(el)
        observer.observe(el)
      }
    }
    return () => {
      observer.disconnect()
      window.removeEventListener('online', retry)
      stop()
    }
  }, [a, b, c, d, tx, ty, width, height, w, h, root, manifest, background, read, signature, cache])
  return <canvas ref={ref} width={w} height={h} aria-hidden="true" style={{ width: w / 2, height: h / 2 }} />
})

function MaskProperties({
  layer,
  controls,
  disabled,
}: {
  layer: ImageLayer
  controls: MaskControls
  disabled: boolean
}) {
  const mask = layer.mask!
  const [temp, setTemp] = useState<ImageMaskProperties>({})
  return (
    <div className="cc-image-form-stack">
      {(['density', 'feather'] as const).map((field) => {
        const density = field === 'density',
          max = density ? 100 : 250,
          label = density ? '浓度' : '羽化'
        const v = Math.round((temp[field] ?? mask[field]) * (density ? 100 : 1))
        const commit = (val: number) => {
          setTemp({})
          controls.patch(layer, { [field]: density ? val / 100 : val }, false)
        }
        return (
          <label key={field} className="cc-image-mask-param">
            <span>{label}</span>
            <input
              type="range"
              min={0}
              max={max}
              value={v}
              aria-label={'蒙版' + label}
              disabled={disabled}
              onChange={(e) => {
                const next = Number(e.target.value) / (density ? 100 : 1)
                setTemp({ [field]: next })
                controls.patch(layer, { [field]: next }, true)
              }}
              onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
              onPointerUp={(e) => commit(Number(e.currentTarget.value))}
              onKeyUp={(e) => {
                if (temp[field] !== undefined) commit(Number(e.currentTarget.value))
              }}
              onBlur={(e) => {
                if (temp[field] !== undefined) commit(Number(e.currentTarget.value))
              }}
              onPointerCancel={() => {
                setTemp({})
                controls.patch(layer, {}, true)
              }}
            />
            <span className="cc-image-num-chip">
              {v}
              {density ? '%' : ' px'}
            </span>
          </label>
        )
      })}
      <label className="cc-image-check">
        <input
          type="checkbox"
          checked={mask.enabled}
          disabled={disabled}
          onChange={() => controls.patch(layer, { enabled: !mask.enabled }, false)}
        />
        启用蒙版
      </label>
      <div className="cc-image-mask-summary">
        <span>默认填充 · {mask.default_fill === 'white' ? '白色' : '黑色'}</span>
        <button type="button" className="btn is-compact" disabled={disabled} onClick={controls.remove}>
          移除蒙版
        </button>
      </div>
    </div>
  )
}

export function LayerDock({
  maskControls,
  manifests,
  readThumbnail,
  getThumbnailCache,
  width,
  propsRatio,
  canvas,
  pendingSize,
  placing,
  waitingForOriginal,
  busy,
  layers,
  selectedID,
  selectedIDs,
  tool,
  transformDraft,
  cropDraft,
  cropProperties,
  readOnly,
  onResizeDock,
  onCommitDockWidth,
  onResizePropsRatio,
  onCommitPropsRatio,
  onSelectLayer,
  onUpdateLayer,
  onQuickAddLayer,
  onOpenNewLayerDialog,
  onAddGroup,
  onUngroup,
  onInvert,
  hasSelection,
  emptySelection,
  onOpenPlaceImage,
  onDuplicateLayer,
  onMergeSelected,
  onRemoveLayer,
  onReorderLayer,
  onToggleClip,
  onChangeTransform,
  onCommitTransform,
  onCancelTransform,
}: {
  maskControls: MaskControls
  manifests: ThumbnailSource['manifests']
  readThumbnail: ThumbnailReader | null
  getThumbnailCache: ThumbnailSource['cache']
  width: number
  propsRatio: number
  canvas: ImageCanvas
  pendingSize: boolean
  placing: boolean
  waitingForOriginal: boolean
  busy: boolean
  layers: readonly ImageLayer[]
  selectedID: string | null
  selectedIDs: readonly string[]
  tool: ImageToolID
  transformDraft: AffineTransform | null
  cropDraft: IntRect | null
  cropProperties: ReactNode
  readOnly: boolean
  onResizeDock: (w: number) => void
  onCommitDockWidth: (w: number) => void
  onResizePropsRatio: (ratio: number) => void
  onCommitPropsRatio: (ratio: number) => void
  onSelectLayer: (id: string, multi: boolean) => void
  onUpdateLayer: (id: string, patch: Partial<ImageLayer>) => void
  onQuickAddLayer: () => void
  onOpenNewLayerDialog: () => void
  onAddGroup: (wrap?: boolean) => void
  onUngroup: () => void
  onInvert: () => void
  hasSelection: boolean
  emptySelection: boolean
  onOpenPlaceImage: () => void
  onDuplicateLayer: () => void
  onMergeSelected: () => void
  onRemoveLayer: (id: string) => void
  onReorderLayer: (id: string, direction: 'up' | 'down' | LayerDrop) => void
  onToggleClip: (layer: ImageLayer) => void
  onChangeTransform: (next: AffineTransform) => void
  onCommitTransform: () => void
  onCancelTransform: () => void
}) {
  const thumbnails = useMemo(
    () => ({ manifests, read: readThumbnail, cache: getThumbnailCache }),
    [manifests, readThumbnail, getThumbnailCache],
  )
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set())
  const [editingNameID, setEditingNameID] = useState<string | null>(null)
  const [draftName, setDraftName] = useState('')

  const rows = useMemo(
    () => buildDisplayRows(layers, collapsedGroups),
    [layers, collapsedGroups],
  )
  const active = useMemo(
    () => layers.find((l) => l.id === selectedID) ?? null,
    [layers, selectedID],
  )
  const listRef = useRef<HTMLDivElement>(null)
  // A canvas click can select a layer inside a collapsed or off-screen group.
  useLayoutEffect(() => {
    if (!active) return
    const ancestors = layerPath(active, new Map(layers.map((l) => [l.id, l]))).slice(1)
    setCollapsedGroups((prev) => {
      if (!ancestors.some((l) => prev.has(l.id))) return prev
      const next = new Set(prev)
      for (const l of ancestors) next.delete(l.id)
      return next
    })
  }, [active, layers, selectedIDs])
  useLayoutEffect(() => {
    const list = listRef.current
    if (!list || !selectedID) return
    const row = Array.from(list.querySelectorAll<HTMLElement>('[data-layer-id]'))
      .find((el) => el.dataset.layerId === selectedID)
    row?.scrollIntoView({ block: 'nearest' })
  }, [rows, selectedID])

  const selectedSet = useMemo(() => new Set(selectedIDs), [selectedIDs])
  const below = active && neighbor(layers, active, false)
  const mergeIDs = selectedIDs.length === 1 && active && below ? [below.id, active.id] : selectedIDs
  const canMerge =
    !readOnly &&
    mergeIDs.length >= 2 &&
    mergeIDs.every((id) => {
      const l = layers.find((x) => x.id === id)
      return l && l.kind === 'pixel' && !l.locked_all && !l.locked_pixels
    })

  const blendOptions = active?.kind === 'group' ? GROUP_BLEND_OPTIONS : PIXEL_BLEND_OPTIONS
  const editingMask=maskControls.editing&&active?.mask&&!cropDraft&&!transformDraft
  const hasBase = active && canClip(layers, active)
  const activeLocked = Boolean(active?.locked_all || readOnly)
  const activePosLocked = Boolean(active?.locked_position || activeLocked)

  const [menu, setMenu] = useState(false)
  const menuButton = useRef<HTMLButtonElement>(null)
  const [alt, setAlt] = useState(false)
  const [dragID, setDragID] = useState<string | null>(null)
  const [drop, setDrop] = useState<LayerDrop | null>(null)
  const clearDrag = () => {
    setDragID(null)
    setDrop(null)
  }
  useEffect(() => {
    const key = (event: KeyboardEvent) => setAlt(event.altKey)
    const reset = () => {
      setAlt(false)
      clearDrag()
    }
    window.addEventListener('keydown', key, true)
    window.addEventListener('keyup', key, true)
    window.addEventListener('blur', reset)
    return () => {
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('keyup', key, true)
      window.removeEventListener('blur', reset)
    }
  }, [])

  const dragTarget = (event: DragEvent<HTMLDivElement>, commit: boolean) => {
    if (!dragID || readOnly || busy || placing || transformDraft || cropDraft) return
    event.preventDefault()
    event.stopPropagation()
    const list = event.currentTarget
    const y = event.clientY
    const elements = Array.from(list.querySelectorAll<HTMLElement>('[data-layer-id]'))
    const row = elements.find((el) => y <= el.getBoundingClientRect().bottom + 1)
    const target = row
      ? layers.find((l) => l.id === row.dataset.layerId)
      : rows.filter((r) => !r.depth).at(-1)?.layer
    if (!target) return
    const box = row?.getBoundingClientRect()
    const ratio = box ? (y - box.top) / box.height : 1
    const position =
      target.kind === 'group' && ratio >= 0.25 && ratio <= 0.75 ? 'inside' : ratio < 0.5 ? 'above' : 'below'
    const destination: LayerDrop = { id: target.id, position }
    if (commit) {
      onReorderLayer(dragID, destination)
      clearDrag()
      return
    }
    const ids = selectedSet.has(dragID) ? selectedIDs : [dragID]
    let allowed = false
    try {
      allowed = planDrop(layers, ids, destination).length > 0
    } catch {
      // No insertion marker for an illegal tree or locked slot.
    }
    event.dataTransfer.dropEffect = allowed ? 'move' : 'none'
    setDrop((prev) =>
      !allowed ? null : prev?.id === target.id && prev.position === position ? prev : destination,
    )
  }

  // When placing below an expanded group, draw the line after its last visible child.
  let marker = rows.findIndex((r) => r.layer.id === drop?.id)
  if (marker >= 0 && drop?.position === 'below') {
    const depth = rows[marker]!.depth
    while ((rows[marker + 1]?.depth ?? -1) > depth) marker++
  }

  const commands: [string, string, () => void, boolean?][] = [
    ['新建透明图层', 'N', onQuickAddLayer],
    ['新建图层…', 'Shift+N', onOpenNewLayerDialog],
    [
      editingMask ? '反相蒙版' : '图像反相',
      'Ctrl+I',
      onInvert,
      activeLocked || !active || (!editingMask && (active.kind !== 'pixel' || active.locked_pixels)),
    ],
    [
      active?.clipped ? '释放剪贴蒙版' : '创建剪贴蒙版',
      'Ctrl+Alt+G',
      () => active && onToggleClip(active),
      !hasBase,
    ],
    [hasSelection ? '通过拷贝的图层' : '复制图层', 'Ctrl+J', onDuplicateLayer, !active || activeLocked || emptySelection],
    [selectedIDs.length > 1 ? '合并所选图层' : '向下合并', 'Ctrl+E', onMergeSelected, !canMerge],
    ['将所选图层编组', 'Ctrl+G', () => onAddGroup(true), !active || activePosLocked],
    ['取消编组', 'Ctrl+Shift+G', onUngroup, active?.kind !== 'group' || activePosLocked],
  ]

  return (
    <aside
      className="cc-image-dock"
      style={{ width }}
      aria-label="属性与图层坞"
    >
      <SplitHandle
        orientation="vertical"
        invert
        value={width}
        min={IMAGE_DOCK_WIDTH_MIN}
        max={IMAGE_DOCK_WIDTH_MAX}
        ariaLabel="调整属性与图层面板宽度"
        className="cc-image-dock-split"
        onChange={onResizeDock}
        onCommit={onCommitDockWidth}
      />

      <section
        className="cc-image-props"
        inert={busy}
        style={{ flexBasis: `${Math.round(propsRatio * 100)}%` }}
        aria-label="属性"
      >
        <header className="cc-image-section-head">
          <h3>
            {tool === 'crop' && cropDraft
              ? '裁切框'
              : tool === 'transform' && transformDraft
                ? '自由变换'
                : editingMask?'图层蒙版':'属性'}
          </h3>
          <span className="cc-image-hint">
            {cropDraft ? `${cropDraft.width} × ${cropDraft.height} px`
              : pendingSize ? '尺寸待定' : `${canvas.width} × ${canvas.height}`}
          </span>
        </header>

        <div className="cc-image-props-body">
          {editingMask && active ? (
            <MaskProperties key={active.id} controls={maskControls} layer={active} disabled={activeLocked}/>
          ) : tool === 'crop' && cropDraft ? (
            cropProperties
          ) : tool === 'transform' && transformDraft ? (
            <div className="cc-image-form-stack">
              <div className="cc-image-grid-2">
                <label className="cc-image-field">
                  <span>位移 X</span>
                  <GeometryInput value={Math.round(transformDraft.tx)}
                    onChange={(value) => onChangeTransform({ ...transformDraft, tx: Math.round(value) })} />
                </label>
                <label className="cc-image-field">
                  <span>位移 Y</span>
                  <GeometryInput value={Math.round(transformDraft.ty)}
                    onChange={(value) => onChangeTransform({ ...transformDraft, ty: Math.round(value) })} />
                </label>
                <label className="cc-image-field">
                  <span>缩放 X (%)</span>
                  <GeometryInput value={Number((transformDraft.scaleX * 100).toFixed(3))} min={0.005} max={2000} step="any"
                    onChange={(value) => onChangeTransform({ ...transformDraft, scaleX: value / 100 })} />
                </label>
                <label className="cc-image-field">
                  <span>缩放 Y (%)</span>
                  <GeometryInput value={Number((transformDraft.scaleY * 100).toFixed(3))} min={0.005} max={2000} step="any"
                    onChange={(value) => onChangeTransform({ ...transformDraft, scaleY: value / 100 })} />
                </label>
              </div>
              <label className="cc-image-field">
                <span>旋转角度 (°)</span>
                <GeometryInput value={Number((transformDraft.rotationRad * 180 / Math.PI).toFixed(2))} step="any"
                  onChange={(value) => onChangeTransform({ ...transformDraft, rotationRad: (value % 360) * Math.PI / 180 })} />
              </label>
              <div className="cc-image-inline-actions">
                <button type="button" className="btn" onClick={onCancelTransform}>
                  取消
                </button>
                <button type="button" className="btn btn-primary" disabled={readOnly || waitingForOriginal} onClick={onCommitTransform}>
                  确认变换
                </button>
              </div>
            </div>
          ) : active ? (
            <div className="cc-image-form-stack">
              <div className="cc-image-grid-2">
                <label className="cc-image-field">
                  <span>偏移 X</span>
                  <input
                    type="number"
                    className="cc-image-input is-num"
                    disabled={activePosLocked}
                    value={active.offset_x}
                    onChange={(e) =>
                      onUpdateLayer(active.id, { offset_x: Math.round(Number(e.target.value) || 0) })
                    }
                  />
                </label>
                <label className="cc-image-field">
                  <span>偏移 Y</span>
                  <input
                    type="number"
                    className="cc-image-input is-num"
                    disabled={activePosLocked}
                    value={active.offset_y}
                    onChange={(e) =>
                      onUpdateLayer(active.id, { offset_y: Math.round(Number(e.target.value) || 0) })
                    }
                  />
                </label>
              </div>
              <div className="cc-image-prop-meta">
                <span>像素边界</span>
                <span className="cc-image-hint">
                  {active.pixel_bounds.width} × {active.pixel_bounds.height} px
                </span>
              </div>
              <div className="cc-image-form-stack">
                <span className="cc-image-hint">颜色标记</span>
                <div className="cc-image-color-tags" role="radiogroup" aria-label="当前图层颜色标记">
                  {LAYER_COLOR_TAGS.map((tag) => (
                    <button
                      key={tag.id}
                      type="button"
                      role="radio"
                      aria-checked={active.color_tag === tag.id}
                      aria-label={tag.label}
                      title={tag.label}
                      disabled={activeLocked}
                      data-tag={tag.id}
                      className={`cc-image-color-swatch ${active.color_tag === tag.id ? 'is-selected' : ''}`}
                      onClick={() => onUpdateLayer(active.id, { color_tag: tag.id as LayerColorTag })}
                    />
                  ))}
                </div>
              </div>
            </div>
          ) : (
            <p className="cc-image-hint">选中图层后在此调整偏移、色标与变换参数。</p>
          )}
        </div>
      </section>

      <SplitHandle
        orientation="horizontal"
        value={Math.round(propsRatio * 100)}
        min={Math.round(IMAGE_PROPS_RATIO_MIN * 100)}
        max={Math.round(IMAGE_PROPS_RATIO_MAX * 100)}
        ariaLabel="调整属性与图层上下比例"
        onChange={(v) => onResizePropsRatio(v / 100)}
        onCommit={(v) => onCommitPropsRatio(v / 100)}
      />

      <section inert={placing || busy || !!transformDraft || !!cropDraft} className="cc-image-layers" aria-label="图层">
        <header className="cc-image-section-head">
          <h3>图层</h3>
          <div className="cc-image-layer-menu" onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) setMenu(false)
          }}>
            <span className="cc-image-hint">{layers.length} 个图层</span>
            <button
              type="button" ref={menuButton} className="btn is-icon" aria-label="图层操作"
              title="图层操作与快捷键" aria-expanded={menu} disabled={readOnly}
              onClick={(e) => { e.currentTarget.focus(); setMenu(!menu) }}
              onKeyDown={(e) => { if (e.key === 'Escape') setMenu(false) }}
            >
              <Ellipsis size={16} />
            </button>
            {menu && !readOnly && (
              <div data-layer-menu="" role="group" aria-label="图层操作与快捷键" onKeyDown={(e) => {
                if (e.key === 'Escape') { setMenu(false); menuButton.current?.focus() }
              }}>
                {commands.map(([label, key, run, disabled]) => (
                  <button key={key} type="button" disabled={disabled} onMouseDown={(e) => e.preventDefault()}
                    onClick={() => { setMenu(false); run() }}>
                    <span>{label}</span><kbd>{shortcutLabel(key)}</kbd>
                  </button>
                ))}
              </div>
            )}
          </div>
        </header>

        <div className="cc-image-layer-controls">
          <div className="cc-image-layer-ctrl-row">
            <div className="cc-image-blend-select">
              <DarkroomSelect
                size="sm"
                ariaLabel="图层混合模式"
                disabled={!active || activeLocked}
                value={(active?.blend_mode ?? 'normal') as BlendMode}
                options={blendOptions}
                onChange={(mode) => active && onUpdateLayer(active.id, { blend_mode: mode })}
              />
            </div>
            <label className="cc-image-mini-num" title="不透明度">
              <span>不透明度</span>
              <input
                type="number"
                className="cc-image-input is-num"
                aria-label="不透明度"
                min={0}
                max={100}
                disabled={!active || activeLocked}
                value={Math.round((active?.opacity ?? 1) * 100)}
                onChange={(e) => {
                  if (!active) return
                  const pct = Math.max(0, Math.min(100, Number(e.target.value) || 0))
                  onUpdateLayer(active.id, { opacity: pct / 100 })
                }}
              />
              <span>%</span>
            </label>
          </div>

          <div className="cc-image-layer-ctrl-row">
            <div className="cc-image-lock-strip">
              <span className="cc-image-hint">锁定</span>
              {([['locked_transparency','锁定透明像素',Grid2x2],['locked_pixels','锁定图像像素',Images]] as const).map(([field,label,Icon])=>(
                <button type="button" key={field} className="btn is-icon" title={label} aria-label={label}
                  aria-pressed={Boolean(active?.[field])} disabled={active?.kind!=='pixel'||activeLocked}
                  onClick={()=>active&&onUpdateLayer(active.id,{[field]:!active[field]})}><Icon size={13}/></button>
              ))}
              <button
                type="button"
                className={`btn is-icon ${active?.locked_position ? 'is-active' : ''}`}
                aria-label="锁定位置"
                aria-pressed={Boolean(active?.locked_position)}
                title="锁定位置"
                disabled={!active || activeLocked}
                onClick={() => active && onUpdateLayer(active.id, { locked_position: !active.locked_position })}
              >
                <Move size={13} />
              </button>
              <button
                type="button"
                className={`btn is-icon ${active?.locked_all ? 'is-active' : ''}`}
                aria-label="全部锁定"
                aria-pressed={Boolean(active?.locked_all)}
                title="全部锁定"
                disabled={!active || readOnly}
                onClick={() => active && onUpdateLayer(active.id, { locked_all: !active.locked_all })}
              >
                <Lock size={13} />
              </button>
            </div>
            <label className="cc-image-mini-num" title="填充不透明度">
              <span>填充</span>
              <input
                type="number"
                className="cc-image-input is-num"
                aria-label="填充不透明度"
                min={0}
                max={100}
                disabled={!active || activeLocked}
                value={Math.round((active?.fill_opacity ?? 1) * 100)}
                onChange={(e) => {
                  if (!active) return
                  const pct = Math.max(0, Math.min(100, Number(e.target.value) || 0))
                  onUpdateLayer(active.id, { fill_opacity: pct / 100 })
                }}
              />
              <span>%</span>
            </label>
          </div>
        </div>

        {layers.length > 20 && (
          <div className="cc-image-capacity-note" role="status">
            当前已有 {layers.length} 个图层（首期性能基线面向 20 层；过多图层可能增加显存池换出）。
          </div>
        )}

        <div
          ref={listRef}
          className="cc-image-layer-list"
          role="listbox"
          aria-label="图层栈"
          aria-multiselectable="true"
          data-dragging={dragID ?? undefined}
          onPointerMove={(e) => { if (alt !== e.altKey) setAlt(e.altKey) }}
          onDragOver={(e) => dragTarget(e, false)}
          onDrop={(e) => dragTarget(e, true)}
          onDragEnd={clearDrag}
          onDragLeave={(e) => {
            if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setDrop(null)
          }}
        >
          {rows.length === 0 ? (
            <div className="cc-image-layer-empty">
              <p className="cc-image-hint">暂无像素图层</p>
              <button
                type="button"
                className="btn"
                disabled={readOnly}
                onClick={onOpenNewLayerDialog}
              >
                <Plus size={13} /> 新建图层
              </button>
            </div>
          ) : (
            rows.map(({ layer, depth, hasChildren, above }, index) => {
              const isSelected = selectedSet.has(layer.id)
              const isCollapsed = collapsedGroups.has(layer.id)
              return (
                <div
                  key={layer.id}
                  role="option"
                  aria-selected={isSelected}
                  data-layer-id={layer.id}
                  data-color-tag={layer.color_tag}
                  className={`cc-image-layer-row ${isSelected ? 'is-selected' : ''} ${!layer.visible ? 'is-hidden-layer' : ''}`}
                  style={{ paddingLeft: 6 + depth * 14 }}
                  draggable={!readOnly && !layer.locked_all && !layer.locked_position && !editingNameID}
                  data-drag-source={
                    dragID === layer.id || (dragID && selectedSet.has(dragID) && isSelected) || undefined
                  }
                  data-drop={index === marker ? drop?.position : undefined}
                  onDragStart={(e) => {
                    if (
                      (e.target as HTMLElement).closest(
                        '.cc-image-eye, .cc-image-twist, input, .cc-image-clip-edge',
                      )
                    ) {
                      e.preventDefault()
                      return
                    }
                    e.dataTransfer.effectAllowed = 'move'
                    e.dataTransfer.setData('application/x-image-layer', layer.id)
                    setDragID(layer.id)
                  }}
                  onClick={(e) => onSelectLayer(layer.id, e.metaKey || e.ctrlKey || e.shiftKey)}
                >
                  {alt && !readOnly && !dragID && above && !above.locked_all && (
                    <button
                      type="button"
                      tabIndex={-1}
                      className="cc-image-clip-edge"
                      aria-label={`${above.clipped ? '释放' : '创建'}「${above.name}」的剪贴蒙版`}
                      title={shortcutLabel(`Alt+点击${above.clipped ? '释放' : '创建'}剪贴蒙版`)}
                      onClick={(e) => {
                        e.stopPropagation()
                        if (e.altKey) onToggleClip(above)
                      }}
                    />
                  )}
                  <button
                    type="button"
                    className="cc-image-eye"
                    aria-label={layer.visible ? `隐藏 ${layer.name}` : `显示 ${layer.name}`}
                    disabled={layer.locked_all || readOnly}
                    onClick={(e) => {
                      e.stopPropagation()
                      onUpdateLayer(layer.id, { visible: !layer.visible })
                    }}
                  >
                    {layer.visible ? <Eye size={13} /> : <EyeOff size={13} />}
                  </button>

                  {layer.kind === 'group' && (
                    <button
                      type="button"
                      className="cc-image-twist"
                      aria-label={isCollapsed ? '展开图层组' : '折叠图层组'}
                      onClick={(e) => {
                        e.stopPropagation()
                        setCollapsedGroups((prev) => {
                          const next = new Set(prev)
                          if (next.has(layer.id)) next.delete(layer.id)
                          else next.add(layer.id)
                          return next
                        })
                      }}
                    >
                      {hasChildren ? (
                        isCollapsed ? (
                          <ChevronRight size={12} />
                        ) : (
                          <ChevronDown size={12} />
                        )
                      ) : (
                        <ChevronRight size={12} style={{ opacity: 0.3 }} />
                      )}
                    </button>
                  )}

                  {layer.clipped && (
                    <CornerDownRight className="cc-image-clipped" size={12} aria-label="已剪贴" />
                  )}
                  <button
                    type="button"
                    className={`cc-image-layer-thumb ${layer.kind === 'group' ? 'is-folder' : 'is-pixels'}`}
                    aria-label={layer.kind === 'group' ? '图层组缩略图' : '图像缩略图'}
                    title={
                      layer.kind === 'pixel' ? shortcutLabel('编辑图像 · Ctrl+I 或 Shift+I 反相') : '图层组'
                    }
                    aria-pressed={layer.id === selectedID && !editingMask}
                    onClick={(e) => {
                      e.stopPropagation()
                      onSelectLayer(layer.id, e.metaKey || e.ctrlKey || e.shiftKey)
                    }}
                  >
                    {layer.kind === 'group' ? (
                      <Folder size={15} />
                    ) : (
                      <LayerThumb layer={layer} canvas={canvas} controls={thumbnails} />
                    )}
                  </button>
                  {layer.mask && (
                    <button
                      type="button"
                      className={`cc-image-layer-thumb cc-image-mask-thumb ${layer.mask.enabled ? '' : 'is-off'}`}
                      aria-label="图层蒙版缩略图"
                      title={shortcutLabel('编辑蒙版 · Ctrl+I 反相 · Shift 点击启用或停用')}
                      aria-pressed={layer.id === selectedID && maskControls.editing}
                      onClick={(e) => {
                        e.stopPropagation()
                        if (e.shiftKey) {
                          if (!layer.locked_all && !readOnly)
                            maskControls.patch(layer, { enabled: !layer.mask!.enabled }, false)
                        } else maskControls.select(layer.id)
                      }}
                    >
                      <LayerThumb layer={layer} canvas={canvas} controls={thumbnails} mask />
                    </button>
                  )}
                  <div
                    className="cc-image-layer-text"
                    onDoubleClick={(e) => {
                      e.stopPropagation()
                      if (layer.locked_all || readOnly) return
                      setEditingNameID(layer.id)
                      setDraftName(layer.name)
                    }}
                  >
                    {editingNameID === layer.id ? (
                      <input
                        type="text"
                        className="cc-image-input is-inline"
                        value={draftName}
                        autoFocus
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => setDraftName(e.target.value)}
                        onBlur={() => {
                          const trimmed = draftName.trim()
                          if (trimmed && trimmed !== layer.name) {
                            onUpdateLayer(layer.id, { name: trimmed })
                          }
                          setEditingNameID(null)
                        }}
                        onKeyDown={(e) => {
                          e.stopPropagation()
                          if (e.key === 'Enter') {
                            const trimmed = draftName.trim()
                            if (trimmed && trimmed !== layer.name) {
                              onUpdateLayer(layer.id, { name: trimmed })
                            }
                            setEditingNameID(null)
                          } else if (e.key === 'Escape') {
                            setEditingNameID(null)
                          }
                        }}
                      />
                    ) : (
                      <strong>{layer.name}</strong>
                    )}
                    <span className="cc-image-hint">
                      {blendModeLabel(layer.blend_mode)} · {Math.round(layer.opacity * 100)}%
                      {layer.transform_source && (
                        <span title="在自由变换中选择「原始大小」可恢复原始像素">
                          {' · 原图 '}
                          {layer.transform_source.pixel_bounds.width} ×{' '}
                          {layer.transform_source.pixel_bounds.height}
                        </span>
                      )}
                    </span>
                  </div>

                  {(layer.locked_all || layer.locked_position) && (
                    <span
                      className="cc-image-layer-lock-badge"
                      title={layer.locked_all ? '全部锁定' : '位置锁定'}
                    >
                      {layer.locked_all ? <Lock size={11} /> : <Move size={11} />}
                    </span>
                  )}
                </div>
              )
            })
          )}
        </div>

        <footer className="cc-image-layer-foot">
          <div className="cc-image-layer-foot-left">
            <button
              type="button"
              className="btn is-icon"
              aria-label={shortcutLabel('新建图层（按住 Alt 打开中性色参数弹窗）')}
              title={shortcutLabel('新建透明图层（Ctrl+N 或 N） · Alt+点击设置参数（Shift+N）')}
              disabled={readOnly}
              onClick={(e) => {
                if (e.altKey) onOpenNewLayerDialog()
                else onQuickAddLayer()
              }}
            >
              <Plus size={14} />
            </button>
            <button
              type="button"
              className="btn is-compact"
              disabled={readOnly}
              title={shortcutLabel('新建图层并设置中性色（Ctrl+Shift+N 或 Shift+N）')}
              onClick={onOpenNewLayerDialog}
            >
              中性灰
            </button>
          </div>
          <div className="cc-image-layer-foot-right">
            <button type="button" className="btn is-icon" aria-label="添加图层蒙版"
              title={active?.mask?'此图层已有蒙版':shortcutLabel('添加图层蒙版 · Alt 创建黑色或反向蒙版')}
              disabled={!active||activeLocked||!!active.mask||!maskControls.allowCreate} onClick={e=>maskControls.create(e.altKey)}>
              <RectangleCircle size={14}/>
            </button>
            <button type="button" className="btn is-icon" aria-label={active?.clipped?'释放剪贴蒙版':'创建剪贴蒙版'}
              title={!hasBase ? '下方没有可用的同组基底' : shortcutLabel('Alt+点击图层分界线 · Ctrl+Alt+G 或 Shift+K')}
              disabled={!hasBase||activeLocked} aria-pressed={!!active?.clipped} onClick={() => active && onToggleClip(active)}>
              <CornerDownRight size={14}/>
            </button>
            <button
              type="button"
              className="btn is-icon"
              aria-label="置入图片"
              title="置入图片（本机 / 资产库 / 画布）"
              disabled={readOnly}
              onClick={onOpenPlaceImage}
            >
              <ImagePlus size={13} />
            </button>
            <button
              type="button"
              className="btn is-icon"
              aria-label="新建图层组"
              title={shortcutLabel('新建空组 · Ctrl+G 将所选图层编组')}
              disabled={readOnly}
              onClick={() => onAddGroup()}
            >
              <FolderPlus size={13} />
            </button>
            <button
              type="button"
              className="btn is-icon"
              aria-label="复制图层"
              title={shortcutLabel(hasSelection ? '通过拷贝的图层（Ctrl+J）' : '复制当前图层（Ctrl+J 或 Shift+J）')}
              disabled={!active || activeLocked || emptySelection}
              onClick={onDuplicateLayer}
            >
              <Copy size={13} />
            </button>
            <button
              type="button"
              className="btn is-icon"
              aria-label="上移一层"
              title={shortcutLabel('上移一层（Ctrl+]）')}
              disabled={!active || activePosLocked}
              onClick={() => active && onReorderLayer(active.id, 'up')}
            >
              <ArrowUp size={13} />
            </button>
            <button
              type="button"
              className="btn is-icon"
              aria-label="下移一层"
              title={shortcutLabel('下移一层（Ctrl+[）')}
              disabled={!active || activePosLocked}
              onClick={() => active && onReorderLayer(active.id, 'down')}
            >
              <ArrowDown size={13} />
            </button>
            <button
              type="button"
              className="btn is-icon"
              aria-label={selectedIDs.length > 1 ? '合并选中图层' : '向下合并'}
              title={shortcutLabel('合并所选（Ctrl+E 或 Shift+E） · Ctrl 或 Shift 多选')}
              disabled={!canMerge}
              onClick={onMergeSelected}
            >
              <Merge size={13} />
            </button>
            <button
              type="button"
              className="btn is-icon"
              aria-label="删除图层"
              title="删除当前图层"
              disabled={!active || activeLocked}
              onClick={() => active && onRemoveLayer(active.id)}
            >
              <Trash2 size={13} />
            </button>
          </div>
        </footer>
      </section>
    </aside>
  )
}
