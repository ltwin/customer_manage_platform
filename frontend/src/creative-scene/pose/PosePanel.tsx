import type { MouseEvent } from 'react'
import { Euler, MathUtils, Quaternion } from 'three'
import type { SceneObject } from '../api.ts'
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
}: {
  shown: SceneObject
  selected: readonly string[]
  keyState: (path: string) => KeyState | undefined
  onKeyMenu?: (path: string, x: number, y: number) => void
}) {
  const openMenu = (path: string) => (e: MouseEvent) => {
    if (!onKeyMenu) return
    e.preventDefault()
    onKeyMenu(path, e.clientX, e.clientY)
  }
  return (
    <section className="cc-scene-bones" aria-label="选中的骨骼">
      <h3>骨骼</h3>
      {selected.length === 0 ? (
        <p className="cc-scene-bones-empty">单击骨骼选中，Shift + 单击加选，A 全选</p>
      ) : (
        <ul>
          {[...selected].reverse().map((key, i) => {
            const b = shown.pose?.[key]
            const rotation = poseChannel(key)
            const position = poseChannel(key, true)
            return (
              <li key={key} data-active={i === 0 || undefined}>
                <span className="cc-scene-bones-name">{boneName(key)}</span>
                <span
                  data-key={keyState(rotation)}
                  data-path={rotation}
                  title="旋转（相对静止姿势，XYZ 欧拉角；右键插入关键帧或清除动画）"
                  onContextMenu={openMenu(rotation)}
                >
                  {degrees(b?.rotation ?? [0, 0, 0, 1])}
                </span>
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
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
