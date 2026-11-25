import type { MouseEvent } from 'react'
import { Euler, MathUtils, Quaternion } from 'three'
import type { SceneObject } from '../api.ts'
import { KeyDiamond } from '../components/KeyDiamond.tsx'
import type { KeyState } from '../timeline/keys.ts'
import { poseChannel } from '../timeline/channels.ts'
import { boneName } from './names.ts'

// Pose mode in the properties (design「姿态模式：骨骼的显示与拾取」「列表」):
// the selected bones, the active one last, each by its Chinese name with
// its rotation from rest as Euler angles in degrees, read only, coloured by
// its key state as the other fields are.

const degrees = (q: readonly number[]) => {
  const e = new Euler().setFromQuaternion(new Quaternion().fromArray(q), 'XYZ')
  return [e.x, e.y, e.z].map((r) => `${MathUtils.radToDeg(r).toFixed(1)}°`).join(' · ')
}

/** shown: the object as the viewport shows it at the frame (evaluated, changes not yet keyed over it). */
export function PosePanel({
  shown,
  selected,
  keyState,
  onKeyMenu,
  inPoseMode = true,
  canEnterPose,
  readOnly,
  onEnterPose,
  onExitPose,
  onKeyToggle,
}: {
  shown: SceneObject
  selected: readonly string[]
  keyState: (path: string) => KeyState | undefined
  onKeyMenu?: (path: string, x: number, y: number) => void
  inPoseMode?: boolean
  canEnterPose?: boolean
  readOnly?: boolean
  onEnterPose?: () => void
  onExitPose?: () => void
  onKeyToggle?: (path: string) => void
}) {
  if (!inPoseMode) {
    return (
      <div className="cc-scene-props cc-scene-bones-tab" aria-label="骨骼姿态">
        {canEnterPose ? (
          <>
            <p className="cc-scene-bones-empty">进入姿态模式后可选中骨骼并调整姿态。</p>
            <button type="button" className="btn" disabled={readOnly} onClick={onEnterPose}>进入姿态模式</button>
            <small>也可按 Tab 打开模式轮盘进入姿态模式</small>
          </>
        ) : <p className="cc-scene-bones-empty">选中带骨骼的角色可查看或编辑姿态</p>}
      </div>
    )
  }

  const openMenu = (path: string) => (e: MouseEvent) => {
    if (!onKeyMenu) return
    e.preventDefault()
    onKeyMenu(path, e.clientX, e.clientY)
  }
  const diamond = (path: string) => onKeyToggle && (
    <KeyDiamond
      state={keyState(path)}
      path={path}
      disabled={readOnly}
      onToggle={() => onKeyToggle(path)}
      onMenu={onKeyMenu ? (x, y) => onKeyMenu(path, x, y) : undefined}
    />
  )
  return (
    <section className="cc-scene-bones" aria-label="选中的骨骼">
      <div style={onExitPose ? { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 4 } : { display: 'contents' }}>
        <h3>骨骼</h3>
        {onExitPose && <button type="button" className="btn" onClick={onExitPose}>退出姿态模式</button>}
      </div>
      {selected.length === 0 ? (
        <p className="cc-scene-bones-empty">单击骨骼选中，Shift + 单击加选，A 全选</p>
      ) : (
        <ul>
          {[...selected].reverse().map((key, i) => {
            const b = shown.pose?.[key]
            const rotation = poseChannel(key)
            const position = poseChannel(key, true)
            return (
              <li key={key} data-active={i === 0 || undefined} style={onKeyToggle ? { gridTemplateColumns: 'minmax(0, 1fr) auto', alignItems: 'center' } : undefined}>
                <span className="cc-scene-bones-name" style={onKeyToggle ? { gridColumn: '1 / -1' } : undefined}>{boneName(key)}</span>
                <span
                  data-key={keyState(rotation)}
                  data-path={rotation}
                  title="旋转（相对静止姿势，XYZ 欧拉角；右键插入关键帧或清除动画）"
                  onContextMenu={openMenu(rotation)}
                >
                  {degrees(b?.rotation ?? [0, 0, 0, 1])}
                </span>
                {diamond(rotation)}
                {key === 'hips' && (
                  <span
                    data-key={keyState(position)}
                    data-path={position}
                    title="骨盆位移（m；右键插入关键帧或清除动画）"
                    onContextMenu={openMenu(position)}
                  >
                    {(b?.position ?? [0, 0, 0]).map((x) => x.toFixed(3)).join(' · ')} m
                  </span>
                )}
                {key === 'hips' && diamond(position)}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
