import { useRef } from 'react'
import type { SceneObject } from '../api.ts'
import { KeysContext, Keyed, NumberField, type FieldKeys } from '../panels/Properties.tsx'
import type { PoseActions } from '../panels/Toolbar.tsx'
import { poseChannel } from '../timeline/channels.ts'
import { clampHipsPosition, eulerDegToQuat, formatDeg, quatToEulerDeg } from './euler.ts'
import { clearLivePose, setLivePose } from './live.ts'
import { boneName } from './names.ts'
import type { PoseCapabilities } from './state.ts'
import { restPosition, restRotation, type PosePatch } from './stored.ts'

export type PoseEditContext = {
  documentID: string
  objectID: string
  modelKey: string
  fingerprint: string | undefined
  boneKey: string
  frame: number
  shotID: string | null
  startQuat: readonly number[]
  startHips: readonly number[]
}

export type PoseFieldsProps = {
  context: Omit<PoseEditContext, 'boneKey' | 'startQuat' | 'startHips'>
  shown: SceneObject
  capabilities: PoseCapabilities
  keys?: FieldKeys
  readOnly: boolean
  isCurrent: (context: PoseEditContext) => boolean
  onEdit: (context: PoseEditContext, patch: PosePatch) => boolean
}

const axes = ['x', 'y', 'z'] as const

// The same edit can be normalized again on its way through the pose store.
const sameStoredRotation = (a: readonly number[], b: readonly number[]) =>
  Math.min(Math.hypot(...a.map((v, i) => v - b[i])), Math.hypot(...a.map((v, i) => v + b[i]))) <= 2e-6

/** A single row edits only its own bone, even when more than one is selected. */
export function PoseBoneFields({ bone, surface, context, shown, capabilities, keys, readOnly, isCurrent, onEdit }: PoseFieldsProps & {
  bone: string; surface: 'pose-panel' | 'npanel'
}) {
  const startQuat = shown.pose?.[bone]?.rotation ?? restRotation
  const startHips = shown.pose?.[bone]?.position ?? restPosition
  const edit = { ...context, boneKey: bone, startQuat, startHips }
  const contextKey = `${context.documentID}:${context.objectID}:${context.modelKey}:${bone}:${context.frame}:${context.shotID ?? ''}:${context.fingerprint ?? ''}`
  const owner = `${surface}:${bone}`
  const localEuler = useRef<{ key: string; quaternion: readonly number[]; angles: readonly number[] } | null>(null)
  const local = localEuler.current
  const angles = local && local.key === contextKey && sameStoredRotation(local.quaternion, startQuat) ? local.angles : quatToEulerDeg(startQuat)

  const axisFields = (position: boolean) => {
    const title = position ? '骨盆位移 XYZ（m）' : '相对静止姿态 XYZ（°）'
    const path = poseChannel(bone, position)
    const values = position ? startHips : angles
    const change = (axis: number, value: number) => {
      const next = [...values]
      next[axis] = value
      return { next, patch: position ? { position: clampHipsPosition(next) } : { rotation: eulerDegToQuat(next) } }
    }
    return (
      <Keyed path={path} label={title} disabled={readOnly}>
        <fieldset className="cc-scene-transform-group" disabled={readOnly}>
          <legend>{title}</legend>
          {axes.map((axis, index) => (
            <NumberField key={axis} label={axis.toUpperCase()} axis={axis} value={values[index]}
              contextKey={contextKey} disabled={readOnly} canScrub={() => isCurrent(edit)}
              step={position ? 0.01 : 0.1} format={position ? undefined : formatDeg}
              min={position ? -100 : undefined} max={position ? 100 : undefined}
              onPreview={(value) => {
                if (value === null) clearLivePose(owner)
                else setLivePose(owner, shown.id, { [bone]: change(index, value).patch })
              }}
              onCommit={(value) => {
                const { next, patch } = change(index, value)
                if (onEdit(edit, { [bone]: patch }) && patch.rotation) {
                  localEuler.current = { key: contextKey, quaternion: patch.rotation, angles: next }
                }
              }}
            />
          ))}
        </fieldset>
      </Keyed>
    )
  }
  return (
    <KeysContext.Provider value={keys ?? null}>
      {axisFields(false)}
      {bone === 'hips' && capabilities.canHips && axisFields(true)}
    </KeysContext.Provider>
  )
}

export function PosePanel({ inPoseMode, canEnterPose, onEnterPose, onReplace, onSavePose, savePoseReason, hasPendingPoseKeys, fields, selected, actions, pasteReason, humanoid, onActivate }: {
  inPoseMode: boolean
  canEnterPose: boolean
  onEnterPose: () => void
  onReplace: () => void
  onSavePose: () => void
  savePoseReason?: string
  hasPendingPoseKeys: boolean
  fields: PoseFieldsProps
  selected: readonly string[]
  actions: PoseActions
  pasteReason?: string
  humanoid?: boolean
  onActivate: (key: string) => void
}) {
  const { readOnly, capabilities } = fields
  if (!inPoseMode) {
    return (
      <div className="cc-scene-props cc-scene-bones-tab" aria-label="骨骼姿态">
        {canEnterPose ? (
          <div className="cc-scene-pose-entry">
            <div className="cc-scene-mode-actions">
              <button type="button" className="btn btn-primary" disabled={readOnly} onClick={onEnterPose}>进入姿态模式</button>
              <button type="button" className="btn" disabled={readOnly} onClick={onReplace}>替换模型…</button>
              <button type="button" className="btn" title={savePoseReason} disabled={readOnly || !!savePoseReason} onClick={onSavePose}>存为姿态…</button>
            </div>
            <small className="cc-scene-note">也可按 Tab 打开模式轮盘进入姿态模式</small>
          </div>
        ) : <p className="cc-scene-bones-empty">选中带骨骼的角色可查看或编辑姿态</p>}
      </div>
    )
  }
  const noSelection = !capabilities.hasEditableBones ? '当前骨架没有可编辑的骨骼' : selected.length ? undefined : '先选中骨骼'
  const tools = [
    { label: '插帧 (I)', run: actions.insert, reason: hasPendingPoseKeys ? undefined : noSelection },
    { label: '存为姿态…', run: onSavePose, reason: savePoseReason },
    { label: '复制', run: actions.copy, reason: noSelection },
    { label: '粘贴', run: actions.paste, reason: pasteReason },
    { label: '镜像', run: actions.mirror, reason: capabilities.mirrorReason },
    { label: '清旋转', run: actions.clearRotation, reason: noSelection },
    { label: '清位移', run: actions.clearHips, reason: capabilities.hipsReason ?? (selected.includes('hips') ? undefined : '先选中骨盆') },
  ]
  return (
    <section className="cc-scene-bones" aria-label="选中的骨骼">
      {humanoid === false && <p className="cc-scene-pose-note cc-scene-note">此骨架使用局部 FK 旋转。IK、骨盆位移与镜像粘贴需要标准人形骨架。</p>}
      <div className="cc-scene-mode-actions" role="group" aria-label="姿态操作">
        {tools.map(({ label, run, reason }) => (
          <button key={label} type="button" className="btn is-sm" title={reason} disabled={readOnly || !!reason} onClick={run}>{label}</button>
        ))}
        <button type="button" className="btn is-sm is-exit" disabled={readOnly} onClick={actions.exit}>退出姿态模式</button>
      </div>
      {selected.length === 0 ? (
        <p className="cc-scene-bones-empty">单击骨骼选中，Shift + 单击加选，A 全选</p>
      ) : (
        <>
          {selected.length > 1 && (
            <small className="cc-scene-note">{selected.length > 8 ? `已选 ${selected.length} 根骨骼 · 展开活动骨骼编辑，点击列表项切换` : '拖拽或输入可编辑该行的骨骼'}</small>
          )}
          <ul>
            {[...selected].reverse().map((bone, i) => {
              const expanded = selected.length <= 8 || i === 0
              const deg = expanded ? null : quatToEulerDeg(fields.shown.pose?.[bone]?.rotation ?? restRotation)
              return (
                <li key={bone} className="cc-scene-bone-card" data-active={i === 0 || undefined}>
                  <div className="cc-scene-bones-head">
                    <button type="button" className="cc-scene-bones-name btn" aria-pressed={i === 0} onClick={() => onActivate(bone)}>{boneName(bone)}</button>
                    {i === 0 && <span className="cc-scene-bones-badge" aria-hidden="true">活动</span>}
                  </div>
                  {expanded ? (
                    <PoseBoneFields {...fields} bone={bone} surface="pose-panel" />
                  ) : (
                    <span className="cc-scene-bones-summary">{deg!.map((v) => `${formatDeg(v)}°`).join(' / ')}</span>
                  )}
                </li>
              )
            })}
          </ul>
        </>
      )}
    </section>
  )
}
