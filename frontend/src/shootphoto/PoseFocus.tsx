import { PersonStanding, LockKeyhole, LockKeyholeOpen, RotateCcw } from 'lucide-react'
import { boneAxesOf, resolvePoseParts } from '../creative-scene/pose/semantic.ts'
import { boneName } from '../creative-scene/pose/names.ts'
import { ikChains } from '../creative-scene/pose/ik.ts'
import { handles } from '../shootpose/adjust.ts'
import { gearSource } from '../shootpose/props.ts'
import { atFrame } from '../creative-scene/rig/relations.ts'
import { holdEnd, limbFor } from './bodyMotion.ts'
import { ends, attachment, jointFor, knuckles } from './limbArc.ts'
import { useStudio } from './session.ts'
const titles: Record<string, string> = {
  roll: '侧倾',
  pitch: '俯仰',
  yaw: '转向',
  shrug: '抬肩',
  protract: '前伸',
  raise: '抬起',
  abduct: '外展',
  twist: '内外旋',
  flex: '屈伸',
  deviate: '侧偏',
  bend: '屈曲',
}
export function PoseFocus() {
  const {
    view: { take, rig, change },
    part,
    setPart,
    pins,
    pin,
    b,
    focus,
  } = useStudio()
  const end = limbFor(part)
  const hinge = jointFor(part)
  const active = end && holdEnd(take, pins, end)
  const tied = end && take.gear.some((g) => g.link?.targets?.some((s) => s.bone === end))
  const label = hinge ? knuckles[hinge] : part ? boneName(part) : '全身'
  const limits = part && boneAxesOf(part)
  // Use the recorded frame even after switching modes. A support elbow
  // also has a pole on the prop link; restoring the pose alone cannot move it.
  const source = b.recorded.objects.find((o) => o.id === focus.id)
  const restoreParts = (keys: string[]) => {
    const pose = { ...take.pose }
    for (const key of keys) {
      if (source?.pose?.[key]) pose[key] = source.pose[key]
      else delete pose[key]
    }
    let gear = take.gear
    for (const [index, g] of take.gear.entries()) {
      const link = g.link
      if (!link?.targets?.some((slot) => keys.includes(ikChains[slot.bone]?.[1]))) continue
      const previous = b.recorded.objects.find((o) => o.id === g[gearSource])
      const original = atFrame(previous?.bone_links, b.shot.frame)
      const targets = link.targets.map((slot) => {
        if (!keys.includes(ikChains[slot.bone]?.[1])) return slot
        const reference =
          original?.actor_id === focus.id ? original.targets?.find((k) => k.bone === slot.bone) : undefined
        return { ...slot, pole: reference?.pole }
      })
      if (gear === take.gear) gear = [...gear]
      gear[index] = { ...g, link: { ...link, targets } }
    }
    change({ ...take, pose, gear })
  }
  const reset = () => restoreParts(hinge ? [...ikChains[hinge], hinge] : [part])
  const restore = (scope: 'upper' | 'lower') =>
    restoreParts([...resolvePoseParts([scope]).bones].filter((k) => scope === 'lower' || k !== 'hips'))
  const ref = end && attachment(take, end)
  const held = ends.filter((k) => holdEnd(take, pins, k))
  const list = held.map((k) => handles[k]).join('、')
  return (
    <section className="pv-focus">
      <header>
        <b>{label}</b>
        {part && (
          <div className="ph-line">
            <button
              type="button"
              onClick={() => setPart('')}
              aria-label="选择整个人物"
              title="切回整个人物 · 可移动站位"
            >
              <PersonStanding />
            </button>
            <button onClick={reset} aria-label="还原当前部位" title={'还原本镜' + label}>
              <RotateCcw />
            </button>
          </div>
        )}
      </header>
      {part && !rig.rig.mapping[part] && <p role="status">缺少{label}映射，可选择其他关节。</p>}
      {end ? (
        <div className="pv-pin">
          <button
            disabled={tied}
            aria-pressed={active}
            onClick={() => pin(end, !active)}
            title="转肩、转胸和移动重心时保持落点"
          >
            {active ? <LockKeyhole /> : <LockKeyholeOpen />}
            {handles[end]} · {tied ? '跟随握点' : active ? '固定在此处' : '随身体'}
          </button>
          <span>{ref ?? (active ? '保持落点' : '可随动')}</span>
        </div>
      ) : (
        <p>{list ? '保持 ' + list : '四肢随身体移动'}</p>
      )}
      {limits && (
        <div className="pv-limits" aria-label="参考活动范围">
          {Object.entries(limits)
            .slice(0, 3)
            .map(([k, range]) => (
              <span key={k}>
                {titles[k] ?? k}{' '}
                <strong>
                  {range[0]} ~ {range[1]}°
                </strong>
              </span>
            ))}
        </div>
      )}
      <details className="pv-reset">
        <summary>局部还原</summary>
        <div className="ph-line">
          <button onClick={() => restore('upper')}>还原上半身</button>
          <button onClick={() => restore('lower')}>还原下半身</button>
        </div>
      </details>
    </section>
  )
}
