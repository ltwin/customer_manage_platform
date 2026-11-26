import { X } from 'lucide-react'
import type { ComponentProps, ReactNode } from 'react'
import { DarkroomSelect } from '../components/DarkroomSelect.tsx'
import { PoseBoneFields, type PoseFieldsProps } from '../pose/PosePanel.tsx'
import { boneName } from '../pose/names.ts'
import { Properties } from './Properties.tsx'
import type { FaceActions } from './Toolbar.tsx'

type Panel =
  | { kind: 'object'; properties: ComponentProps<typeof Properties> }
  | { kind: 'pose'; fields: PoseFieldsProps; bone: string | null; insert: () => void; clear: () => void }
  | { kind: 'face'; count: number; slots: readonly string[]; ready: boolean; assign: (slot: string) => void; actions: FaceActions; confirmation?: ReactNode
      add: () => void; addDisabled: boolean; addReason?: string }
  | { kind: 'empty'; frame: number; camera: string | null }

const kindLabels: Record<Panel['kind'], string> = {
  object: '物体变换',
  pose: '姿态精调',
  face: '面材质',
  empty: '场景状态',
}

export function NPanel({ panel, showOverlays, readOnly, onClose }: {
  panel: Panel
  showOverlays: boolean
  readOnly: boolean
  onClose: () => void
}) {
  return (
    <aside className="cc-scene-npanel cc-surface" data-kind={panel.kind} data-overlays={showOverlays} aria-label="精调浮条">
      <header>
        <div className="cc-scene-npanel-title">
          <strong>精调浮条</strong>
          <small className="cc-scene-npanel-kind">{kindLabels[panel.kind]}</small>
        </div>
        <button type="button" className="btn is-ghost is-icon" title="关闭精调浮条" aria-label="关闭精调浮条" onClick={onClose}><X size={14} /></button>
      </header>
      {panel.kind === 'object' && <Properties {...panel.properties} section="transform" />}
      {panel.kind === 'pose' && (panel.bone ? (
        <div className="cc-scene-bones">
          <strong>{boneName(panel.bone)}</strong>
          <PoseBoneFields key={panel.bone} {...panel.fields} bone={panel.bone} surface="npanel" />
          <div className="cc-scene-mode-actions">
            <button type="button" className="btn" disabled={readOnly} onClick={panel.insert}>插帧 (I)</button>
            <button type="button" className="btn" disabled={readOnly} onClick={panel.clear}>清旋转</button>
          </div>
        </div>
      ) : <p>选中骨骼后即可精调</p>)}
      {panel.kind === 'face' && (
        <>
          <p aria-live="polite">已选 {panel.count} 个三角面</p>
          <DarkroomSelect
            ariaLabel="指定材质槽"
            value=""
            options={[{ value: '', label: '指定材质槽…', disabled: true }, ...panel.slots.map((slot) => ({ value: slot, label: slot }))]}
            disabled={readOnly || !panel.ready || !panel.count || !panel.slots.length}
            onChange={panel.assign}
          />
          {panel.confirmation}
          <div className="cc-scene-mode-actions">
            <button type="button" className="btn" disabled={panel.addDisabled} title={panel.addReason} onClick={panel.add}>+ 新槽位</button>
            <button type="button" className="btn" disabled={readOnly || !panel.ready || !panel.count} onClick={panel.actions.linked}>选相连</button>
            <button type="button" className="btn" disabled={readOnly || !panel.ready || !panel.count} onClick={panel.actions.grow}>扩展选区</button>
            <button type="button" className="btn" disabled={readOnly || !panel.ready || !panel.count} onClick={panel.actions.shrink}>缩减选区</button>
          </div>
        </>
      )}
      {panel.kind === 'empty' && (
        <>
          <p>第 {panel.frame} 帧</p>
          <p>{panel.camera ? `绑定机位：${panel.camera}` : '当前帧无绑定机位'}</p>
        </>
      )}
    </aside>
  )
}
