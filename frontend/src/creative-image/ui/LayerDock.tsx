import { useMemo, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Copy,
  Eye,
  EyeOff,
  Folder,
  FolderPlus,
  ImagePlus,
  Layers,
  Lock,
  Merge,
  Move,
  Plus,
  Trash2,
} from 'lucide-react'
import { DarkroomSelect, type SelectOption } from '../../creative-canvas/components/DarkroomSelect.tsx'
import { SplitHandle } from '../../creative-canvas/components/SplitHandle.tsx'
import type { ImageCanvas, ImageLayer } from '../api.ts'
import {
  blendModeLabel,
  LAYER_COLOR_TAGS,
  PIXEL_BLEND_MODES,
  type BlendMode,
  type LayerColorTag,
} from '../engine/blendModes.ts'
import type { AffineTransform, IntRect } from '../engine/geometry.ts'
import type { ImageToolID } from '../state/keymap.ts'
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
    for (const l of list) {
      const kids = childrenByParent.get(l.id) ?? []
      rows.push({ layer: l, depth, hasChildren: kids.length > 0 })
      if (l.kind === 'group' && !collapsed.has(l.id)) {
        visit(l.id, depth + 1)
      }
    }
  }
  visit(null, 0)
  return rows
}

export function LayerDock({
  width,
  propsRatio,
  canvas,
  pendingSize,
  placing,
  busy,
  layers,
  selectedID,
  selectedIDs,
  tool,
  transformDraft,
  cropDraft,
  deleteCroppedPixels,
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
  onOpenPlaceImage,
  onDuplicateLayer,
  onMergeSelected,
  onRemoveLayer,
  onReorderLayer,
  onChangeTransform,
  onCommitTransform,
  onCancelTransform,
  onChangeCrop,
  onToggleDeleteCropped,
  onCommitCrop,
  onCancelCrop,
}: {
  width: number
  propsRatio: number
  canvas: ImageCanvas
  pendingSize: boolean
  placing: boolean
  busy: boolean
  layers: readonly ImageLayer[]
  selectedID: string | null
  selectedIDs: readonly string[]
  tool: ImageToolID
  transformDraft: AffineTransform | null
  cropDraft: IntRect | null
  deleteCroppedPixels: boolean
  readOnly: boolean
  onResizeDock: (w: number) => void
  onCommitDockWidth: (w: number) => void
  onResizePropsRatio: (ratio: number) => void
  onCommitPropsRatio: (ratio: number) => void
  onSelectLayer: (id: string, multi: boolean) => void
  onUpdateLayer: (id: string, patch: Partial<ImageLayer>) => void
  onQuickAddLayer: () => void
  onOpenNewLayerDialog: () => void
  onAddGroup: () => void
  onOpenPlaceImage: () => void
  onDuplicateLayer: (id: string) => void
  onMergeSelected: () => void
  onRemoveLayer: (id: string) => void
  onReorderLayer: (id: string, direction: 'up' | 'down') => void
  onChangeTransform: (next: AffineTransform) => void
  onCommitTransform: () => void
  onCancelTransform: () => void
  onChangeCrop: (next: IntRect) => void
  onToggleDeleteCropped: (next: boolean) => void
  onCommitCrop: () => void
  onCancelCrop: () => void
}) {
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
  const selectedSet = useMemo(() => new Set(selectedIDs), [selectedIDs])
  const canMerge =
    !readOnly &&
    selectedIDs.length >= 2 &&
    selectedIDs.every((id) => {
      const l = layers.find((x) => x.id === id)
      return l && l.kind === 'pixel' && !l.locked_all
    })

  const blendOptions = active?.kind === 'group' ? GROUP_BLEND_OPTIONS : PIXEL_BLEND_OPTIONS
  const activeLocked = Boolean(active?.locked_all || readOnly)
  const activePosLocked = Boolean(active?.locked_position || activeLocked)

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
              ? '裁切与画布尺寸'
              : tool === 'transform' && transformDraft
                ? '自由变换'
                : '属性'}
          </h3>
          <span className="cc-image-hint">
            {pendingSize ? '尺寸待定' : `${canvas.width} × ${canvas.height}`}
          </span>
        </header>

        <div className="cc-image-props-body">
          {tool === 'crop' && cropDraft ? (
            <div className="cc-image-form-stack">
              <div className="cc-image-grid-2">
                <label className="cc-image-field">
                  <span>X</span>
                  <input
                    type="number"
                    className="cc-image-input is-num"
                    value={cropDraft.x}
                    onChange={(e) => onChangeCrop({ ...cropDraft, x: Math.round(Number(e.target.value) || 0) })}
                  />
                </label>
                <label className="cc-image-field">
                  <span>Y</span>
                  <input
                    type="number"
                    className="cc-image-input is-num"
                    value={cropDraft.y}
                    onChange={(e) => onChangeCrop({ ...cropDraft, y: Math.round(Number(e.target.value) || 0) })}
                  />
                </label>
                <label className="cc-image-field">
                  <span>宽度</span>
                  <input
                    type="number"
                    className="cc-image-input is-num"
                    min={1}
                    max={20000}
                    value={cropDraft.width}
                    onChange={(e) =>
                      onChangeCrop({ ...cropDraft, width: Math.max(1, Math.min(20000, Math.round(Number(e.target.value) || 1))) })
                    }
                  />
                </label>
                <label className="cc-image-field">
                  <span>高度</span>
                  <input
                    type="number"
                    className="cc-image-input is-num"
                    min={1}
                    max={20000}
                    value={cropDraft.height}
                    onChange={(e) =>
                      onChangeCrop({ ...cropDraft, height: Math.max(1, Math.min(20000, Math.round(Number(e.target.value) || 1))) })
                    }
                  />
                </label>
              </div>
              <label className="cc-image-check">
                <input
                  type="checkbox"
                  checked={deleteCroppedPixels}
                  onChange={(e) => onToggleDeleteCropped(e.target.checked)}
                />
                <span>删除裁剪的像素</span>
              </label>
              <p className="cc-image-hint">
                {deleteCroppedPixels
                  ? '开启后将持久化清除画布裁切区域外的像素。'
                  : '关闭时保留负偏移与裁切外像素，后续扩大画布可完整显回。'}
              </p>
              <div className="cc-image-inline-actions">
                <button type="button" className="btn" onClick={onCancelCrop}>
                  取消
                </button>
                <button type="button" className="btn btn-primary" disabled={readOnly} onClick={onCommitCrop}>
                  应用裁切
                </button>
              </div>
            </div>
          ) : tool === 'transform' && transformDraft ? (
            <div className="cc-image-form-stack">
              <div className="cc-image-grid-2">
                <label className="cc-image-field">
                  <span>位移 X</span>
                  <input
                    type="number"
                    className="cc-image-input is-num"
                    value={Math.round(transformDraft.tx)}
                    onChange={(e) => onChangeTransform({ ...transformDraft, tx: Number(e.target.value) || 0 })}
                  />
                </label>
                <label className="cc-image-field">
                  <span>位移 Y</span>
                  <input
                    type="number"
                    className="cc-image-input is-num"
                    value={Math.round(transformDraft.ty)}
                    onChange={(e) => onChangeTransform({ ...transformDraft, ty: Number(e.target.value) || 0 })}
                  />
                </label>
                <label className="cc-image-field">
                  <span>缩放 X (%)</span>
                  <input
                    type="number"
                    className="cc-image-input is-num"
                    min={0.005}
                    step="any"
                    max={2000}
                    value={Number((transformDraft.scaleX * 100).toFixed(3))}
                    onChange={(e) =>
                      onChangeTransform({
                        ...transformDraft,
                        scaleX: Math.max(0.00005, Math.min(20, (Number(e.target.value) || 100) / 100)),
                      })
                    }
                  />
                </label>
                <label className="cc-image-field">
                  <span>缩放 Y (%)</span>
                  <input
                    type="number"
                    className="cc-image-input is-num"
                    min={0.005}
                    step="any"
                    max={2000}
                    value={Number((transformDraft.scaleY * 100).toFixed(3))}
                    onChange={(e) =>
                      onChangeTransform({
                        ...transformDraft,
                        scaleY: Math.max(0.00005, Math.min(20, (Number(e.target.value) || 100) / 100)),
                      })
                    }
                  />
                </label>
              </div>
              <label className="cc-image-field">
                <span>旋转角度 (°)</span>
                <input
                  type="number"
                  className="cc-image-input is-num"
                  step={1}
                  value={Math.round((transformDraft.rotationRad * 180) / Math.PI)}
                  onChange={(e) =>
                    onChangeTransform({
                      ...transformDraft,
                      rotationRad: ((Number(e.target.value) || 0) * Math.PI) / 180,
                    })
                  }
                />
              </label>
              <div className="cc-image-inline-actions">
                <button type="button" className="btn" onClick={onCancelTransform}>
                  取消
                </button>
                <button type="button" className="btn btn-primary" disabled={readOnly} onClick={onCommitTransform}>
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

      <section inert={placing || busy} className="cc-image-layers" aria-label="图层">
        <header className="cc-image-section-head">
          <h3>图层</h3>
          <span className="cc-image-hint">{layers.length} 个图层</span>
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

        <div className="cc-image-layer-list" role="listbox" aria-label="图层栈">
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
            rows.map(({ layer, depth, hasChildren }) => {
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
                  onClick={(e) => onSelectLayer(layer.id, e.metaKey || e.ctrlKey || e.shiftKey)}
                >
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
                        isCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />
                      ) : (
                        <ChevronRight size={12} style={{ opacity: 0.3 }} />
                      )}
                    </button>
                  )}

                  <span className="cc-image-layer-thumb" aria-hidden="true">
                    {layer.kind === 'group' ? <Folder size={13} /> : <Layers size={13} />}
                  </span>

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
                          {' · 原图 '}{layer.transform_source.pixel_bounds.width} × {layer.transform_source.pixel_bounds.height}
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
              aria-label="新建图层（按住 Alt 打开中性色参数弹窗）"
              title="点击新建透明图层 · Alt+点击打开参数弹窗"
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
              title="打开新建图层弹窗（可填充中性色）"
              onClick={onOpenNewLayerDialog}
            >
              中性灰
            </button>
          </div>
          <div className="cc-image-layer-foot-right">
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
              title="新建图层组"
              disabled={readOnly}
              onClick={onAddGroup}
            >
              <FolderPlus size={13} />
            </button>
            <button
              type="button"
              className="btn is-icon"
              aria-label="复制图层"
              title="复制当前图层"
              disabled={!active || readOnly}
              onClick={() => active && onDuplicateLayer(active.id)}
            >
              <Copy size={13} />
            </button>
            <button
              type="button"
              className="btn is-icon"
              aria-label="上移一层"
              title="上移一层"
              disabled={!active || activePosLocked}
              onClick={() => active && onReorderLayer(active.id, 'up')}
            >
              <ArrowUp size={13} />
            </button>
            <button
              type="button"
              className="btn is-icon"
              aria-label="下移一层"
              title="下移一层"
              disabled={!active || activePosLocked}
              onClick={() => active && onReorderLayer(active.id, 'down')}
            >
              <ArrowDown size={13} />
            </button>
            <button
              type="button"
              className="btn is-icon"
              aria-label="合并选中图层"
              title="合并选中的多个像素图层（按 Cmd/Shift 多选）"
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
