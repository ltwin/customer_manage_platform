import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type DragEvent } from 'react'
import type { VfxLayerCarrier, VfxSidecarPass } from '../../cg-composite-demo/vfxTypes.ts'
import {
  CornerDownRight,
  Grid2x2,
  Images,
  RectangleCircle,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  Ellipsis,
  Folder,
  FolderPlus,
  Lock,
  Move,
  Plus,
  Trash2,
} from 'lucide-react'
import { DarkroomSelect, type SelectOption } from '../../creative-canvas/components/DarkroomSelect.tsx'
import { LayerMenu, type LayerCommand, type MenuAnchor } from './LayerMenu'
import { operationForKeys, type SelectOp } from '../state/selection.ts'
import { ValueControl } from './ValueControl'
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
import { mac, shortcutLabel, type ImageToolID } from '../state/keymap.ts'
import { AdjustmentIcon, AdjustmentMenu, AdjustmentProperties, type AdjustmentControls } from './AdjustmentProperties'
import { adjustmentLabel, type AdjustmentType } from '../state/adjustment'
import { planLayerMerge, clipToggleError, planDrop, type LayerDrop } from '../state/layerStack.ts'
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
  hasSelection: boolean
  load: (id: string, op: SelectOp) => void
  apply: () => void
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

export type LayerPreview = { layer: ImageLayer; patch: Partial<ImageLayer> }

export function LayerValue({ layer, field, disabled, toolbar, delta = 0, preview, update }: {
  layer: ImageLayer | null
  field: 'opacity' | 'fill_opacity' | 'offset_x' | 'offset_y'
  disabled: boolean
  toolbar?: boolean
  delta?: number
  preview: (value: LayerPreview | null) => void
  update: (id: string, patch: Partial<ImageLayer>) => void
}) {
  const percent = field === 'opacity' || field === 'fill_opacity'
  const label = { opacity: '不透明度', fill_opacity: '填充不透明度', offset_x: '偏移 X', offset_y: '偏移 Y' }[field]
  const factor = percent ? 100 : 1
  return <ValueControl key={layer?.id} label={label} disabled={disabled || !layer}
    className={percent ? 'cc-image-mini-num' : toolbar ? 'cc-image-opt-field' : 'cc-image-field'}
    caption={toolbar ? label.slice(-1) : field === 'fill_opacity' ? '填充' : label}
    min={percent ? 0 : undefined} max={percent ? 100 : undefined} unit={percent ? '%' : undefined}
    value={Math.round((layer?.[field] ?? 1) * factor) + delta}
    onPreview={n => preview(layer && n !== null ? { layer, patch: { [field]: n / factor } } : null)}
    onChange={n => {
      const value = percent ? n / 100 : Math.round(n)
      if (layer && value !== layer[field]) update(layer.id, { [field]: value })
    }} />
}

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
  return (
    <div className="cc-image-form-stack">
      {(['density', 'feather'] as const).map(field => {
        const density = field === 'density', factor = density ? 100 : 1
        const caption = density ? '浓度' : '羽化'
        return <ValueControl key={field} layout="range" className="cc-image-mask-param"
          label={'蒙版' + caption} caption={caption} min={0} max={density ? 100 : 250} disabled={disabled}
          unit={density ? '%' : ' px'} value={Math.round(mask[field] * factor)}
          onPreview={n => controls.patch(layer, n === null ? {} : { [field]: n / factor }, true)}
          onChange={n => controls.patch(layer, { [field]: n / factor }, false)} />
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
  runningLayers,
  maskControls,
  adjustmentControls,
  onCreateAdjustment,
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
  onPreviewLayer,
  onQuickAddLayer,
  onOpenNewLayerDialog,
  onRepaint,
  onAddGroup,
  onUngroup,
  onInvert,
  hasSelection,
  emptySelection,
  onOpenPlaceImage,
  onDuplicateLayer,
  onMergeSelected,
  onMergeVisible,
  onRemoveLayer,
  onReorderLayer,
  onToggleClip,
  onChangeTransform,
  onCommitTransform,
  onCancelTransform,
  vfxMetaByLayer,
  editContent,
  linkControl,
  activeSidecarPass,
  onToggleSidecarPass,
  onRegenerateAiLayer,
  vfxInspector,
  onReedit3DLayer,
}: {
  runningLayers?: ReadonlySet<string>
  maskControls: MaskControls
  adjustmentControls: AdjustmentControls
  onCreateAdjustment: (type: AdjustmentType) => void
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
  onPreviewLayer: (preview: LayerPreview | null) => void
  onQuickAddLayer: () => void
  onOpenNewLayerDialog: () => void
  onRepaint?: (id: string, face: 'image' | 'mask') => void
  onAddGroup: (wrap?: boolean) => void
  onUngroup: () => void
  onInvert: () => void
  hasSelection: boolean
  emptySelection: boolean
  onOpenPlaceImage: () => void
  onDuplicateLayer: () => void
  onMergeSelected: () => void
  onMergeVisible: () => void
  onRemoveLayer: (ids: readonly string[]) => void
  onReorderLayer: (id: string, direction: 'up' | 'down' | LayerDrop) => void
  onToggleClip: (layer: ImageLayer) => void
  onChangeTransform: (next: AffineTransform) => void
  onCommitTransform: () => void
  onCancelTransform: () => void
  linkControl?: (id: string) => ReactNode
  editContent?: (id:string, action:'paint'|'copy'|'rasterize'|'reissue', showChoices?:boolean) => void
  vfxMetaByLayer?: Readonly<Record<string, VfxLayerCarrier>>
  activeSidecarPass?: VfxSidecarPass | null
  onToggleSidecarPass?: (pass: VfxSidecarPass | null) => void
  onRegenerateAiLayer?: (layerId: string) => void
  vfxInspector?: ReactNode
  onReedit3DLayer?: (layerId: string, layerName: string) => void
}) {
  const thumbnails = useMemo(
    () => ({ manifests, read: readThumbnail, cache: getThumbnailCache }),
    [manifests, readThumbnail, getThumbnailCache],
  )
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set())
  const [showProperties, setShowProperties] = useState(false)
  const [expanded3D, setExpanded3D] = useState<Set<string>>(() => new Set())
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
  // SplitHandle works in pixels. Only convert to a ratio at the layout boundary.
  const dockRef = useRef<HTMLElement>(null)
  const [dockHeight, setDockHeight] = useState(0)
  useLayoutEffect(() => {
    const dock = dockRef.current!
    const measure = () => setDockHeight(dock.clientHeight)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(dock)
    return () => observer.disconnect()
  }, [])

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
  // A property or pixel receipt also rebuilds rows. Only reveal the target
  // on a selection change or once its previously collapsed path is visible.
  const selectedVisible = rows.some(row => row.layer.id === selectedID)
  useLayoutEffect(() => {
    const list = listRef.current
    if (!list || !selectedID || !selectedVisible) return
    const row = Array.from(list.querySelectorAll<HTMLElement>('[data-layer-id]'))
      .find((el) => el.dataset.layerId === selectedID)
    row?.scrollIntoView({ block: 'nearest' })
  }, [selectedVisible, selectedID, selectedIDs])

  const selectedSet = useMemo(() => new Set(selectedIDs), [selectedIDs])
  const mergeError = useMemo(() => planLayerMerge(layers, selectedIDs).error, [layers, selectedIDs])
  const visibleError = useMemo(() => planLayerMerge(layers, null).error, [layers])
  const mergeLabel = selectedIDs.length > 1 ? '合并所选图层' : active?.kind === 'group' ? '合并组' : '向下合并'
  const canMerge = !readOnly && !mergeError

  const blendOptions = active?.kind === 'group' ? GROUP_BLEND_OPTIONS : PIXEL_BLEND_OPTIONS
  const editingMask=maskControls.editing&&active?.mask&&!cropDraft&&!transformDraft
  const adjustment = !cropDraft && !transformDraft && active?.adjustment
  const clipError = active ? clipToggleError(layers, active) : '请先选中图层'
  const activeLocked = Boolean(active?.locked_all || readOnly)
  const activePosLocked = Boolean(active?.locked_position || activeLocked)

  const [menu, setMenu] = useState<MenuAnchor | null>(null)
  const closeMenu = useCallback(() => setMenu(null), [])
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

  const multi = selectedIDs.length > 1
  const deleteLabel = multi ? '删除所选图层' : active?.kind === 'group' ? '删除组' : '删除图层'
  const deleteDisabled = readOnly || !active || layers.some(l => selectedSet.has(l.id) && l.locked_all)
  const remove = () => onRemoveLayer(selectedIDs)
  const menuActive = menu && !readOnly && !busy && !placing && !transformDraft && !cropDraft &&
    (menu.kind === 'panel' || (menu.kind === 'mask' ? editingMask && selectedID === menu.id :
      !editingMask && !!menu.id && selectedSet.has(menu.id)))
  useLayoutEffect(() => {
    if (menu && !menuActive) closeMenu()
  }, [menu, menuActive, closeMenu])

  function openRowMenu(layer: ImageLayer, target: HTMLElement, x: number, y: number) {
    if (readOnly || busy || dragID) return
    const mask = !!target.closest('.cc-image-mask-thumb')
    const trigger = target.closest<HTMLElement>('button, [data-layer-id]')
    if (!trigger) return
    if (mask) maskControls.select(layer.id)
    else if (!multi || !selectedSet.has(layer.id)) onSelectLayer(layer.id, false)
    setMenu({ kind: mask ? 'mask' : 'layer', id: layer.id, x, y, trigger })
  }

  const source = editingMask ? active?.mask?.paint_source : active?.paint_source
  const repaint = active && source && !multi ? {
    label: '绘画参数…', run: () => onRepaint?.(active.id, editingMask ? 'mask' : 'image'),
    disabled: readOnly || !onRepaint, reason: !onRepaint ? '完成当前操作并等候保存后即可调参' : undefined,
  } : null
  function menuItems(): LayerCommand[][] {
    const invert = {
      label: editingMask ? '反相蒙版' : '图像反相', shortcut: 'Ctrl+I', run: onInvert,
      disabled: activeLocked || !active || (!editingMask && (active.kind !== 'pixel' || active.locked_pixels)),
    }
    if (menu?.kind === 'mask' && active?.mask) {
      const enabled = active.mask.enabled
      return [
        [
          { label: enabled ? '停用图层蒙版' : '启用图层蒙版', disabled: activeLocked,
            run: () => maskControls.patch(active, { enabled: !enabled }, false) },
          { label: '删除图层蒙版', disabled: activeLocked, run: maskControls.remove },
          { label: '应用图层蒙版', disabled: activeLocked || active.kind !== 'pixel' || !enabled ||
              active.locked_pixels || active.locked_transparency, run: maskControls.apply,
            reason: '将已启用的蒙版应用到未锁定的像素图层' },
        ],
        [
          { label: '将蒙版载入选区', run: () => maskControls.load(active.id, 'replace') },
          { label: '将蒙版添加到选区', run: () => maskControls.load(active.id, 'add'), disabled: !maskControls.hasSelection },
          { label: '从选区减去蒙版', run: () => maskControls.load(active.id, 'subtract'), disabled: !maskControls.hasSelection },
          { label: '蒙版与选区相交', run: () => maskControls.load(active.id, 'intersect'), disabled: !maskControls.hasSelection },
        ],
        [...(repaint ? [repaint] : []), invert, { label: '蒙版属性', run: () => dockRef.current?.querySelector<HTMLInputElement>(
          '.cc-image-mask-param input')?.focus() }],
      ]
    }
    const edit: LayerCommand[] = repaint ? [repaint] : []
    const structure: LayerCommand[] = []
    const content: LayerCommand[] = []
    if (active && !multi && editContent && active.demo_node) {
      const disabled = activeLocked || active.locked_pixels || active.locked_transparency
      if (active.demo_node.type === 'renderPass') {
        content.push(
          { label: '在上方绘制…', disabled, run: () => editContent(active.id, 'paint', true) },
          { label: '复制并栅格化', disabled, run: () => editContent(active.id, 'copy') },
          { label: '原地栅格化…', disabled, run: () => editContent(active.id, 'rasterize') },
        )
      } else content.push({ label: '重新渲染到新图层…', run: () => editContent(active.id, 'reissue') })
    }
    if (active && !multi) {
      edit.push({ label: '重命名图层', disabled: activeLocked, run: () => {
        setEditingNameID(active.id)
        setDraftName(active.name)
      } })
      edit.push({ label: hasSelection ? '通过拷贝的图层' : '复制图层', shortcut: 'Ctrl+J',
        run: onDuplicateLayer, disabled: activeLocked || emptySelection })
      if (active.kind === 'pixel' || editingMask) edit.push(invert)
      if (active.adjustment) edit.push({ label: '编辑调整', run: () => onSelectLayer(active.id, false) })
      if (active.mask) structure.push({ label: '蒙版属性', run: () => maskControls.select(active.id) })
      else structure.push({ label: '添加图层蒙版', run: () => maskControls.create(false),
        disabled: activeLocked || !maskControls.allowCreate })
      structure.push({ label: active.clipped ? '释放剪贴蒙版' : '创建剪贴蒙版', shortcut: 'Ctrl+Alt+G',
        run: () => onToggleClip(active), disabled: !!clipError, reason: clipError ?? undefined })
      if (active.kind === 'group') structure.push({ label: '取消编组', shortcut: 'Ctrl+Shift+G',
        run: onUngroup, disabled: activePosLocked })
    }
    if (active) {
      edit.push({ label: deleteLabel, run: remove, disabled: deleteDisabled })
      structure.push({ label: '将所选图层编组', shortcut: 'Ctrl+G', run: () => onAddGroup(true), disabled: activePosLocked })
    }
    return [
      [
        { label: '新建图层…', shortcut: 'Ctrl+Shift+N', run: onOpenNewLayerDialog },
        { label: '置入图片…', run: onOpenPlaceImage },
      ],
      ...(content.length ? [content] : []), edit, structure,
      [
        { label: mergeLabel, shortcut: 'Ctrl+E', run: onMergeSelected, disabled: !canMerge, reason: mergeError ?? undefined },
        { label: '合并可见图层', shortcut: 'Ctrl+Shift+E', run: onMergeVisible, disabled: !!visibleError,
          reason: visibleError ?? '保留隐藏图层' },
      ],
    ]
  }

  return (
    <aside
      ref={dockRef}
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

      {vfxInspector && !transformDraft && !cropDraft && !editingMask && !adjustment && (
        <div className="vf vf-tabs">
          <button aria-pressed={!showProperties} onClick={() => setShowProperties(false)}>创作</button>
          <button aria-pressed={showProperties} onClick={() => setShowProperties(true)}>属性</button>
        </div>
      )}
      {vfxInspector && !showProperties && !transformDraft && !cropDraft && !editingMask && !adjustment ?
        <section className="vf vf-inspector" style={{ flexBasis: (propsRatio * 100 + 6) + '%' }}>{vfxInspector}</section>
      : <section
        className="cc-image-props"
        inert={busy}
        style={{ flexBasis: `${propsRatio * 100}%` }}
        aria-label="属性"
      >
        <header className="cc-image-section-head">
          <h3>
            {tool === 'crop' && cropDraft
              ? '裁切框'
              : tool === 'transform' && transformDraft
                ? '自由变换'
                : editingMask ? '图层蒙版' : adjustment ? adjustmentLabel(adjustment.type) : '属性'}
          </h3>
          {repaint && !cropDraft && !transformDraft ? (
            <button className="btn" type="button" onClick={repaint.run} disabled={repaint.disabled} title={repaint.reason}>
              {source?.clean ? '绘画参数…' : '已手修 · 绘画参数…'}
            </button>
          ) : adjustment && active.mask ? (
            <div className="cc-adjust-tabs">
              <button className="btn is-icon" type="button" title="调整属性" aria-label="调整属性"
                aria-pressed={!editingMask} onClick={() => onSelectLayer(active.id, false)}>
                <AdjustmentIcon type={adjustment.type} />
              </button>
              <button className="btn is-icon" type="button" title="蒙版属性" aria-label="蒙版属性"
                aria-pressed={!!editingMask} onClick={() => maskControls.select(active.id)}>
                <RectangleCircle size={15} />
              </button>
            </div>
          ) : <span className="cc-image-hint">
            {cropDraft ? `${cropDraft.width} × ${cropDraft.height} px`
              : pendingSize ? '尺寸待定' : `${canvas.width} × ${canvas.height}`}
          </span>}
        </header>

        <div className="cc-image-props-body"
          key={cropDraft ? 'crop' : transformDraft ? 'transform' : (editingMask ? 'mask:' : 'layer:') + selectedID}>
          {editingMask && active ? (
            <MaskProperties key={active.id} controls={maskControls} layer={active} disabled={activeLocked}/>
          ) : adjustment && active ? (
            <AdjustmentProperties key={active.id} value={adjustment} controls={adjustmentControls}
              disabled={activeLocked || busy || adjustmentControls.settling} clipped={!!active.clipped} clipError={clipError}
              toggleClip={() => onToggleClip(active)} />
          ) : tool === 'crop' && cropDraft ? (
            cropProperties
          ) : tool === 'transform' && transformDraft ? (
            <div className="cc-image-form-stack">
              <div className="cc-image-grid-2">
                <ValueControl className="cc-image-field" label="位移 X" value={Math.round(transformDraft.tx)}
                    onChange={(value) => onChangeTransform({ ...transformDraft, tx: Math.round(value) })} />
                <ValueControl className="cc-image-field" label="位移 Y" value={Math.round(transformDraft.ty)}
                    onChange={(value) => onChangeTransform({ ...transformDraft, ty: Math.round(value) })} />
                <ValueControl className="cc-image-field" label="缩放 X (%)" value={Number((transformDraft.scaleX * 100).toFixed(3))} min={0.005} max={2000} step="any"
                    onChange={(value) => onChangeTransform({ ...transformDraft, scaleX: value / 100 })} />
                <ValueControl className="cc-image-field" label="缩放 Y (%)" value={Number((transformDraft.scaleY * 100).toFixed(3))} min={0.005} max={2000} step="any"
                    onChange={(value) => onChangeTransform({ ...transformDraft, scaleY: value / 100 })} />
              </div>
              <ValueControl className="cc-image-field" label="旋转角度 (°)" value={Number((transformDraft.rotationRad * 180 / Math.PI).toFixed(2))} step="any" sliderLimit={360}
                  onChange={(value) => onChangeTransform({ ...transformDraft, rotationRad: (value % 360) * Math.PI / 180 })} />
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
                {(['offset_x','offset_y'] as const).map(field =>
                  <LayerValue key={field} layer={active} field={field} disabled={activePosLocked}
                    preview={onPreviewLayer} update={onUpdateLayer} />)}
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
      </section>}

      <SplitHandle
        orientation="horizontal"
        className="cc-image-props-split"
        value={Math.round(propsRatio * dockHeight)}
        min={Math.ceil(IMAGE_PROPS_RATIO_MIN * dockHeight)}
        max={Math.floor(IMAGE_PROPS_RATIO_MAX * dockHeight)}
        ariaLabel="调整属性与图层上下比例"
        onChange={(v) => dockHeight > 0 && onResizePropsRatio(v / dockHeight)}
        onCommit={(v) => dockHeight > 0 && onCommitPropsRatio(v / dockHeight)}
      />

      <section inert={placing || busy || !!transformDraft || !!cropDraft} className="cc-image-layers" aria-label="图层">
        <header className="cc-image-section-head">
          <h3>图层</h3>
          <div className="cc-image-layer-menu">
            <span className="cc-image-hint">{layers.length} 个图层</span>
            <button type="button" className="btn is-icon" aria-label="图层操作" aria-haspopup="menu"
              title="图层操作与快捷键" aria-expanded={menu?.kind === 'panel'} disabled={readOnly}
              onClick={e => {
                const trigger = e.currentTarget
                const rect = trigger.getBoundingClientRect()
                setMenu(menu?.kind === 'panel' ? null :
                  { kind: 'panel', id: null, x: rect.right, y: rect.bottom + 3, trigger })
              }}>
              <Ellipsis size={16} />
            </button>
          </div>
        </header>
        {menu && menuActive && <LayerMenu anchor={menu} sections={menuItems()} close={closeMenu} />}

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
            <LayerValue layer={active} field="opacity" disabled={activeLocked}
              preview={onPreviewLayer} update={onUpdateLayer} />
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
            <LayerValue layer={active} field="fill_opacity" disabled={activeLocked}
              preview={onPreviewLayer} update={onUpdateLayer} />
          </div>
        </div>

        {layers.length > 20 && (
          <div className="cc-image-capacity-note" role="status">
            图层较多，编辑时可能会变慢。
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
              const vfxMeta = vfxMetaByLayer?.[layer.id]
              const is3DOpen = expanded3D.has(layer.id)
              return (
                <Fragment key={layer.id}>
                <div
                  role="option"
                  aria-selected={isSelected}
                  data-layer-id={layer.id}
                  data-run-active={runningLayers?.has(layer.id) || undefined}
                  aria-description={runningLayers?.has(layer.id) ? '助手正在处理' : undefined}
                  tabIndex={layer.id === selectedID ? 0 : -1}
                  aria-haspopup="menu"
                  onContextMenu={e => {
                    const target = e.target as HTMLElement
                    if (target.closest('input')) return
                    e.preventDefault()
                    e.stopPropagation()
                    openRowMenu(layer, target, e.clientX, e.clientY)
                  }}
                  onKeyDown={e => {
                    if (e.key !== 'ContextMenu' && !(e.shiftKey && e.key === 'F10')) return
                    e.preventDefault()
                    e.stopPropagation()
                    const target = e.target as HTMLElement
                    const rect = target.getBoundingClientRect()
                    openRowMenu(layer, target, rect.left + 10, rect.bottom)
                  }}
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
                      title={clipToggleError(layers, above) ?? shortcutLabel(`Alt+点击${above.clipped ? '释放' : '创建'}剪贴蒙版`)}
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
                    className={`cc-image-layer-thumb ${layer.kind === 'pixel' ? 'is-pixels' : 'is-folder'}`}
                    aria-label={layer.adjustment ? adjustmentLabel(layer.adjustment.type) + '属性'
                      : layer.kind === 'group' ? '图层组缩略图' : '图像缩略图'}
                    title={
                      layer.adjustment ? '编辑' + adjustmentLabel(layer.adjustment.type) :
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
                    ) : layer.adjustment ? (
                      <AdjustmentIcon type={layer.adjustment.type} />
                    ) : (
                      <LayerThumb layer={layer} canvas={canvas} controls={thumbnails} />
                    )}
                  </button>
                  {layer.mask && (
                    <button
                      type="button"
                      className={`cc-image-layer-thumb cc-image-mask-thumb ${layer.mask.enabled ? '' : 'is-off'}`}
                      aria-label="图层蒙版缩略图"
                      title={shortcutLabel('编辑蒙版 · Ctrl+点击载入选区 · Shift+点击启用或停用 · 右键查看更多操作')}
                      aria-pressed={layer.id === selectedID && maskControls.editing}
                      onClick={(e) => {
                        e.stopPropagation()
                        if (mac ? e.metaKey : e.ctrlKey) {
                          maskControls.load(layer.id, operationForKeys('replace', e.shiftKey, e.altKey))
                        } else if (e.shiftKey) {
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
                      <div style={{ display: 'flex', alignItems: 'center', minWidth: 0 }}>
                        <strong style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{layer.name}</strong>
                        {vfxMeta?.kind === 'composite' && linkControl?.(layer.id)}
                        {layer.demo_node?.type === 'raster' && editContent && (
                          <button type="button" className="vfx-layer-chip lk-raster" title="已栅格化 · 重新渲染到新图层"
                            aria-label={'重新渲染到新图层 · ' + layer.name}
                            onClick={e => {e.stopPropagation(); editContent(layer.id, 'reissue')}}>像素</button>
                        )}
                        {layer.demo_node?.type === 'renderPass' && layer.demo_node.archived ? (
                          <span className="vfx-layer-chip is-dashed" title="已另存新版，此版本不再更新。右键可栅格化。">旧版</span>
                        ) : (vfxMeta?.kind === 'composite' || vfxMeta?.kind === '3d-shadow') && (
                          <button type="button" className="vfx-layer-chip is-3d" disabled={!onReedit3DLayer}
                            title="回到统一 3D 场景，定位关联物件并继续调整"
                            onClick={(e) => { e.stopPropagation(); onReedit3DLayer?.(layer.id, layer.name) }}>
                            回场景
                          </button>
                        )}
                        {vfxMeta?.kind === '3d-prop' && (
                          <button
                            type="button"
                            className="vfx-layer-chip is-3d"
                            title="展开 3D 随行深度/法线图，或回到 3D 空间原位重调"
                            onClick={(e) => {
                              e.stopPropagation()
                              setExpanded3D((prev) => {
                                const next = new Set(prev)
                                if (next.has(layer.id)) next.delete(layer.id)
                                else next.add(layer.id)
                                return next
                              })
                            }}
                          >
                            3D {is3DOpen ? '▴' : '▾'}
                          </button>
                        )}
                        {vfxMeta?.kind === 'ai-insert' && (
                          <button type="button" className="vfx-layer-chip is-ai-subject"
                            title="取回这一版的范围和设定，基于当前合成继续修改"
                            onClick={e => {e.stopPropagation(); setShowProperties(false); onRegenerateAiLayer?.(layer.id)}}>
                            再改
                          </button>
                        )}
                        {vfxMeta?.kind === 'ai-shadow' && (
                          <span className="vfx-layer-chip is-dashed" title="估计接触影，可单独调节">地面光影</span>
                        )}
                      </div>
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
                {vfxMeta?.kind === '3d-prop' && is3DOpen && (
                  <div className="vfx-sidecar-panel" onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      className={`vfx-sidecar-btn ${!activeSidecarPass ? 'is-active' : ''}`}
                      onClick={() => onToggleSidecarPass?.(null)}
                    >
                      <span>彩色渲染图</span>
                      <span>默认</span>
                    </button>
                    <button
                      type="button"
                      className={`vfx-sidecar-btn ${activeSidecarPass?.layerId === layer.id && activeSidecarPass.pass === 'depth' ? 'is-active' : ''}`}
                      onClick={() =>
                        onToggleSidecarPass?.({
                          layerId: layer.id,
                          layerName: layer.name,
                          pass: 'depth',
                          dataUrl: vfxMeta.depthDataUrl,
                        })
                      }
                    >
                      <span>远近深度图 (Depth)</span>
                      <span>点击查看</span>
                    </button>
                    <button
                      type="button"
                      className={`vfx-sidecar-btn ${activeSidecarPass?.layerId === layer.id && activeSidecarPass.pass === 'normal' ? 'is-active' : ''}`}
                      onClick={() =>
                        onToggleSidecarPass?.({
                          layerId: layer.id,
                          layerName: layer.name,
                          pass: 'normal',
                          dataUrl: vfxMeta.normalDataUrl,
                        })
                      }
                    >
                      <span>表面朝向图 (Normal)</span>
                      <span>点击查看</span>
                    </button>
                    {onReedit3DLayer && (
                      <button
                        type="button"
                        className="vfx-sidecar-btn is-action"
                        onClick={() => onReedit3DLayer(layer.id, layer.name)}
                      >
                        <span>回 3D 空间重调位置/虚化</span>
                        <span>→ 原位刷新</span>
                      </button>
                    )}
                  </div>
                )}
                </Fragment>
              )
            })
          )}
        </div>

        <footer className="cc-image-layer-foot">
          <button type="button" className="btn is-icon" aria-label="添加图层蒙版"
            title={active?.mask ? '此图层已有蒙版' : shortcutLabel('添加图层蒙版 · Alt 创建黑色或反向蒙版')}
            disabled={!active || activeLocked || !!active.mask || !maskControls.allowCreate}
            onClick={e => maskControls.create(e.altKey)}>
            <RectangleCircle size={16} />
          </button>
          <AdjustmentMenu disabled={readOnly || busy} create={onCreateAdjustment} />
          <button type="button" className="btn is-icon" aria-label="新建图层组"
            title={shortcutLabel('新建空组 · Ctrl+G 将所选图层编组')}
            disabled={readOnly} onClick={() => onAddGroup()}>
            <FolderPlus size={16} />
          </button>
          <button type="button" className="btn is-icon"
            aria-label={shortcutLabel('新建图层（按住 Alt 打开中性色参数弹窗）')}
            title={shortcutLabel('新建透明图层（Ctrl+N 或 N） · Alt+点击设置参数（Shift+N）')}
            disabled={readOnly} onClick={e => e.altKey ? onOpenNewLayerDialog() : onQuickAddLayer()}>
            <Plus size={16} />
          </button>
          <button type="button" className="btn is-icon"
            aria-label={editingMask ? '删除图层蒙版' : deleteLabel}
            title={editingMask ? '删除图层蒙版' : deleteLabel}
            disabled={editingMask ? activeLocked : deleteDisabled} onClick={editingMask ? maskControls.remove : remove}>
            <Trash2 size={15} />
          </button>
        </footer>
      </section>
    </aside>
  )
}
