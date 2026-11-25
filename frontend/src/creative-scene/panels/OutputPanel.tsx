import { useState } from 'react'
import type { Marker, SceneObject, SceneRender } from '../api.ts'
import { DarkroomSelect } from '../components/DarkroomSelect.tsx'
import { longSideOf, resolutions } from '../render/engines.ts'
import { shotTitle } from '../timeline/keys.ts'
import { exportableTargetIDs, intersectExportSelection, type ExportShot } from './ExportDialog.tsx'

export type OutputPanelProps = {
  render: SceneRender
  markers: readonly Marker[]
  cameras: readonly SceneObject[]
  frame: number
  readOnly: boolean
  previewing?: boolean
  canExport: boolean
  picked?: ReadonlySet<string> | null
  onPickedChange?: (picked: ReadonlySet<string> | null) => void
  onRender: (patch: Partial<SceneRender>, label: string, merge?: string) => void
  onSelectShot: (shot: Marker) => void
  onBindShot: (id: string, cameraID: string) => void
  onOpenExport: (selectedIDs: string[]) => void
}

export function OutputPanel({ render, markers, cameras, frame, readOnly, previewing, canExport, picked: pickedProp, onPickedChange, onRender, onSelectShot, onBindShot, onOpenExport }: OutputPanelProps) {
  const [localPicked, setLocalPicked] = useState<ReadonlySet<string> | null>(null)
  const isControlled = pickedProp !== undefined
  const picked = isControlled ? pickedProp : localPicked
  const setPicked = (next: ReadonlySet<string> | null | ((previous: ReadonlySet<string> | null) => ReadonlySet<string> | null)) => {
    const value = typeof next === 'function' ? next(picked) : next
    if (!isControlled) setLocalPicked(value)
    onPickedChange?.(value)
  }
  const exportShots: ExportShot[] = markers.map((m) => {
    const cam = cameras.find((c) => c.id === m.camera_object_id)
    return { id: m.id, title: shotTitle(markers, m.id), bound: !!cam }
  })
  const byShot = exportShots.length > 0
  const eligible = exportableTargetIDs(exportShots, cameras)
  const effective = intersectExportSelection(picked ?? eligible, exportShots, cameras)
  const effectiveSet = new Set(effective)
  const cameraOptions = cameras.map((c) => ({ value: c.id, label: c.name || '摄像机' }))
  const titleOf = (id: string) => byShot
    ? exportShots.find((s) => s.id === id)?.title
    : cameraOptions.find((c) => c.value === id)?.label
  const unit = byShot ? '分镜' : '摄像机'
  let exportLabel = '导出分镜'
  if (effective.length === 1) exportLabel = `导出「${titleOf(effective[0])}」…`
  else if (effective.length > 1) exportLabel = `导出${effective.length === eligible.length ? '全部' : '已选'} ${effective.length} 个${unit}…`

  const selectTarget = (id: string, checked: boolean) => {
    setPicked((previous) => {
      const next = new Set(previous ?? eligible)
      if (checked) next.add(id)
      else next.delete(id)
      return next
    })
  }

  return (
    <div className="cc-scene-props cc-scene-output" aria-label="输出与导出" role="tabpanel">
      <fieldset disabled={readOnly} style={{ gridTemplateColumns: 'minmax(0, 1fr)' }}>
        <legend>输出分辨率</legend>
        <div className="cc-scene-segmented" role="group" aria-label="输出分辨率">
          {resolutions.map((r) => (
            <button key={r} type="button" aria-pressed={render.resolution === r} onClick={() => render.resolution !== r && onRender({ resolution: r }, `输出分辨率改为 ${r.toUpperCase()}`)}>
              {r.toUpperCase()}
            </button>
          ))}
        </div>
        <small>导出图长边 {longSideOf(render.resolution)} px</small>
        {render.resolution === '8k' && render.engine === 'realtime_gi' && <small>8K 实时 GI 的材质光照每张约需一分钟以上，需要较大显存，设备画不了时导出会失败。</small>}
      </fieldset>
      <fieldset disabled={readOnly} style={{ gridTemplateColumns: 'minmax(0, 1fr)' }}>
        <legend>透明背景</legend>
        <label className="cc-scene-field">
          <span>透明背景</span>
          <input
            type="checkbox"
            aria-label="透明背景"
            checked={render.transparent_background === true}
            onChange={(e) => onRender({ transparent_background: e.target.checked }, e.target.checked ? '开启透明背景' : '关闭透明背景')}
          />
        </label>
        <small>白模和材质光照导出不带天空背景，最终渲染视口显示棋盘格；线稿不受影响</small>
      </fieldset>
      <fieldset>
        <legend>分镜与导出</legend>
        <div className="cc-scene-segmented" role="group" aria-label="导出目标选择">
          <button type="button" onClick={() => setPicked(new Set(eligible))}>全选</button>
          <button type="button" onClick={() => setPicked(new Set())}>清空</button>
        </div>
        <small aria-live="polite">{effective.length} / {eligible.length}</small>
        {byShot ? markers.map((m, i) => {
          const { title, bound } = exportShots[i]
          const active = m.frame === frame
          return (
            <div key={m.id} className="cc-scene-output-shot" style={{ display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr)', gap: 4, alignItems: 'center' }}>
              <input
                type="checkbox"
                disabled={!bound}
                checked={bound && effectiveSet.has(m.id)}
                aria-label={`选择导出 ${title}`}
                title={bound ? title : '先绑定摄像机'}
                onChange={(e) => selectTarget(m.id, e.target.checked)}
              />
              <button
                type="button"
                className="btn"
                aria-current={active || undefined}
                disabled={previewing}
                title={previewing ? '正在预览历史版本，退出预览后再切换分镜' : undefined}
                style={{ whiteSpace: 'normal', overflowWrap: 'anywhere', boxShadow: active ? 'inset 0 0 0 1px var(--primary)' : undefined }}
                onClick={() => onSelectShot(m)}
              >
                {title} · 第 {m.frame} 帧
              </button>
              <div className="cc-scene-field" style={{ gridColumn: 2 }}>
                <DarkroomSelect
                  size="sm"
                  ariaLabel={`${title} 绑定摄像机`}
                  value={m.camera_object_id}
                  disabled={readOnly}
                  options={[
                    { value: '', label: '未绑定摄像机' },
                    ...(m.camera_object_id && !bound ? [{ value: m.camera_object_id, label: '（已删除）', disabled: true }] : []),
                    ...cameraOptions,
                  ]}
                  onChange={(cameraID) => onBindShot(m.id, cameraID)}
                />
              </div>
            </div>
          )
        }) : cameraOptions.length > 0 ? cameraOptions.map(({ value: id, label }) => (
          <label key={id}>
            <input type="checkbox" checked={effectiveSet.has(id)} aria-label={`选择导出 ${label}`} onChange={(e) => selectTarget(id, e.target.checked)} />
            {label}
          </label>
        )) : <small>场景里还没有摄像机：在「添加」菜单里添加摄像机后再导出。</small>}
        <button type="button" className="btn btn-primary" disabled={!canExport || readOnly || effective.length === 0} onClick={() => onOpenExport(effective)}>
          {exportLabel}
        </button>
      </fieldset>
    </div>
  )
}
