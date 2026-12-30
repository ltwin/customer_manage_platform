import {
  contactPoint,
  tipOf,
  handSockets,
  type ContactSettings,
} from '../creative-scene/rig/contactTransform.ts'
import { atFrame } from '../creative-scene/rig/relations.ts'
import type { SceneObject } from '../creative-scene/api.ts'
import './grip-center.css'
export function GripCenter({
  object: o,
  frame,
  settings,
  change,
  pick,
  picking,
}: {
  object: SceneObject
  frame: number
  settings?: ContactSettings
  change: (v: ContactSettings) => void
  pick?: () => void
  picking?: boolean
}) {
  const k = atFrame(o.bone_links, frame)
  const items = handSockets(k)
  if (!k || !items.length) return null
  const value: ContactSettings =
    settings?.id === o.id && settings.frame === frame ? settings : { id: o.id, frame, center: 'primary' }
  const center = contactPoint(o, frame, value)
  const tip = tipOf(o)
  return (
    <section className="gp-center">
      <header>
        旋转中心{' '}
        {k.mode === 'follow' && (
          <button
            type="button"
            aria-pressed={!!value.offset}
            onClick={() => change({ ...value, offset: !value.offset })}
          >
            调整握法
          </button>
        )}
      </header>
      <div role="group" aria-label="旋转中心">
        <button
          type="button"
          aria-pressed={center === items[0].point}
          onClick={() => change({ ...value, center: 'primary' })}
        >
          主握点
        </button>
        {items[1] && (
          <button
            type="button"
            aria-pressed={value.center === 'support'}
            onClick={() => change({ ...value, center: 'support' })}
          >
            副握点
          </button>
        )}
        {tip && (
          <button
            type="button"
            aria-pressed={value.center === 'tip'}
            onClick={() => change({ ...value, center: 'tip' })}
          >
            {/剑|刀/.test(o.name) ? '剑尖' : '末端'}
          </button>
        )}
        {pick && (
          <button type="button" aria-pressed={picking || value.center === 'custom'} onClick={pick}>
            {picking ? '取消拾取' : '拾取'}
          </button>
        )}
      </div>
      <small>
        {picking
          ? '点选物件表面作为转轴'
          : k.mode === 'fixed'
            ? '物件固定在场景中，手臂随物件移动。'
            : value.offset
              ? '手保持原位，可微调握柄与手掌的相对位置。'
              : (items[0].bone === 'rightHand' ? '右手' : '左手') +
                '随物件移动' +
                (items[1] ? '，副手跟随握柄。' : '。')}
      </small>
    </section>
  )
}
