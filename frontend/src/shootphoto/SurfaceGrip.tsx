import type { SceneObject } from '../creative-scene/api.ts'
import {
  atFrame,
  gripPose,
  palmSocket,
  setRig,
  report,
  contactNote,
  type Link,
} from '../creative-scene/rig/attachments.ts'
import { handSockets } from '../creative-scene/rig/contactTransform.ts'
import { relationCycle } from '../creative-scene/rig/relations.ts'
import { summaryOf } from '../creative-scene/models/catalog.ts'
import { rawStage } from '../creative-scene/rig/attachmentRuntime.ts'
import { context } from '../shootbinding/native.ts'
import { GripCenter } from '../shootbinding/GripCenter.tsx'
import { canMove, useStudio } from './session.ts'
import { applyChanges } from './actor.ts'
import { actorType } from './scene.ts'
export function SurfaceGrip({ object: o }: { object: SceneObject }) {
  const s = useStudio()
  const { b, current, contact, setContact, pickGrip, pickingGrip, scene, focus, ready } = s
  const frame = b.shot.frame
  const k = atFrame(o.bone_links, frame)
  if (
    !ready ||
    !canMove(s, o) ||
    current !== o ||
    actorType(o) ||
    k?.mode === 'parent' ||
    (k?.actor_id && k.actor_id !== focus.id) ||
    (!o.model && !o.primitive)
  )
    return null
  const pick = () => pickGrip(pickingGrip ? undefined : o.id)
  const socket = handSockets(k)[0]
  const point =
    (contact?.id === o.id && contact.frame === frame ? contact.point : undefined) ??
    summaryOf(b.models, o.model)?.manifest?.anchors.find((a) => a.id === 'grip')?.position
  const apply = (link: Link, pose = focus.pose) => {
    const raw = rawStage(scene)?.scene ?? scene
    const actor = raw.objects.find((x) => x.id === focus.id)!
    const item = raw.objects.find((x) => x.id === o.id)!
    const changes = new Map([
      [o.id, { ...item, bone_links: [link] }],
      [actor.id, { ...actor, pose }],
    ])
    s.set(applyChanges(b, s.edit, changes))
    setContact()
    pickGrip()
  }
  function pickUp(side: 'left' | 'right') {
    if (!point) return
    try {
      const issue = relationCycle(scene.objects, o.id, focus.id)
      if (issue) throw Error(issue)
      const other = scene.objects.find((x) => {
        const link = atFrame(x.bone_links, frame)
        return (
          x.id !== o.id &&
          link?.actor_id === focus.id &&
          handSockets(link).some((p) => p.bone === side + 'Hand')
        )
      })
      if (other) throw Error('这只手已握住「' + other.name + '」，请先松开。')
      const p = context(scene.objects, focus, o)
      const pose = gripPose(focus.pose ?? {}, side)
      setRig(p.rig, pose)
      apply({ frame, mode: 'follow', actor_id: focus.id, driver: palmSocket(p.rig, side, point) }, pose)
    } catch (e) {
      s.message((e as Error).message)
    }
  }
  if (k && socket) {
    const v = report(context(scene.objects, focus, o), socket, o.transform)
    return (
      <>
        <GripCenter
          object={o}
          frame={frame}
          settings={contact}
          change={setContact}
          pick={pick}
          picking={!!pickingGrip}
        />
        <div className="ph-line">
          <small>
            {focus.name} · {socket.bone === 'rightHand' ? '右手' : '左手'} · {contactNote(v)}
          </small>
          <button onClick={() => apply({ mode: 'free', frame, placement: o.transform })}>松开</button>
        </div>
      </>
    )
  }
  return (
    <details className="pv-surface-grip">
      <summary>握住这个物件</summary>
      <p>选择握点后将物件放到{focus.name}手上。</p>
      <div className="ph-line">
        <button aria-pressed={!!pickingGrip} onClick={pick}>
          {pickingGrip ? '取消拾取' : point ? '重选握点' : '拾取握点'}
        </button>
        <button disabled={!point} onClick={() => pickUp('left')}>
          左手握住
        </button>
        <button disabled={!point} onClick={() => pickUp('right')}>
          右手握住
        </button>
      </div>
    </details>
  )
}
