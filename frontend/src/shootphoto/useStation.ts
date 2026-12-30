import { useMeter } from './useMeter.ts'
import { groupAt, isGroup } from './sites.ts'
import { sharedStudio } from '../shootbinding/version.ts'
import { performer } from './actor.ts'
import { registerRig } from '../shootbinding/native.ts'
import { atFrame } from '../creative-scene/rig/relations.ts'
import { ContactSheet } from './ContactSheet.ts'
import { useRef, useState, useEffect, useMemo } from 'react'
import { applyBindings } from '../creative-scene/rig/attachmentRuntime.ts'
import { worldOf } from '../creative-scene/state/world.ts'
import { shownIn, lockedIn } from '../creative-scene/objects/shadowBudget.ts'
import type { EvaluatedScene, SceneObject } from '../creative-scene/api.ts'
import { female, loadBody, male, type BodyRig } from '../shootpose/body.ts'
import type { Handle } from '../shootpose/adjust.ts'
import { actorType } from './scene.ts'
import { withObject, type EditScene } from './spatial.ts'
import { isItem, type Section, type Station } from './session.ts'

export function useStation({
  b,
  edit,
  set,
  snapshot,
  quick,
  memory,
  lockSize,
  solo,
  isolate,
  message,
  showLights,
  showPeople,
  showPoses,
}: EditScene &
  Pick<
    Station,
    'memory' | 'solo' | 'isolate' | 'lockSize' | 'message' | 'showLights' | 'showPeople' | 'showPoses'
  > & {
    snapshot?: EvaluatedScene
    quick: boolean
  }): Station {
  const [proof] = useState(() => new ContactSheet())
  const fast = useRef<HTMLCanvasElement>(null)
  const scene = useMemo(() => applyBindings(snapshot ?? b.base.state, b.shot.frame), [snapshot, b])
  const world = useMemo(() => worldOf(scene.objects), [scene])
  const shown = shownIn(scene.objects),
    locked = lockedIn(scene.objects)
  const lamps = scene.objects.filter((o) => o.light && shown(o.id))
  const firstLight = lamps.find((o) => o.light?.type === 'area' && o.light.intensity !== 0) ?? lamps[0]
  const [picked, pick] = useState(() => memory.picked ?? '')
  const [character, focusOn] = useState(b.actor.id)
  const [tab, setTab] = useState<Section>(() =>
    memory.tab && (memory.tab !== 'prop' || !!memory.picked)
      ? memory.tab
      : quick || b.ready.length > 1 || !firstLight
        ? 'pose'
        : 'light',
  )
  useEffect(() => {
    memory.tab = tab
    memory.picked = picked
  }, [memory, tab, picked])
  const [handle, setHandle] = useState<Handle>('leftHand')
  const [bones, show] = useState(true)
  const [follow, track] = useState(false)
  const people = scene.objects.filter((o) => actorType(o) && shown(o.id))
  const focus =
    people.find((o) => o.id === character) ?? people.find((o) => o.id === b.actor.id) ?? people[0] ?? b.actor
  const subject = focus.model?.builtin === male ? male : female
  const [partner, assignPartner] = useState<BodyRig>()
  const rig = b.rigs.get(subject) ?? (partner?.id === subject ? partner : undefined)
  useEffect(() => {
    if (rig) return
    let live = true
    void loadBody(subject).then(
      (r) => {
        if (live) {
          registerRig('builtin:' + r.id, r.fresh())
          assignPartner(r)
        }
      },
      (e) => {
        if (live) message(e.message)
      },
    )
    return () => {
      live = false
    }
  }, [subject, rig, message])
  const obj = scene.objects.find((o) => o.id === picked && (shown(o.id) || isGroup(o)))
  const cam = scene.objects.find((o) => o.id === b.shot.camera_object_id)
  const current =
    tab === 'camera'
      ? cam
      : tab === 'light'
        ? (lamps.find((o) => o === obj) ?? firstLight)
        : tab === 'prop'
          ? obj
          : people.length
            ? focus
            : undefined
  function open(next: Section) {
    setTab(next)
    if (next !== 'light') isolate('')
    if (next === 'pose') show(true)
  }
  function select(id: string) {
    const o = scene.objects.find((o) => o.id === id)
    if (!o) return
    if (o.light) {
      pick(id)
      setTab('light')
      if (solo) isolate(id)
      return
    }
    if (o.camera) open('camera')
    else if (actorType(o) && !locked(o.id)) {
      focusOn(o.id)
      open('pose')
    } else if (o.bone_links?.length) {
      const link = atFrame(o.bone_links, b.shot.frame)
      const holder = people.find((x) => x.id === link?.actor_id)
      if (holder && link?.mode === 'follow' && !locked(holder.id)) {
        focusOn(holder.id)
        open('gear')
      } else {
        pick(id)
        open('prop')
      }
    } else if (isItem(o) || actorType(o) || isGroup(o)) {
      pick(sharedStudio && !quick ? (groupAt(scene.objects, id)?.id ?? id) : id)
      open('prop')
    }
  }
  const meter = useMeter(
    scene,
    b.shot.camera_object_id,
    people.length ? focus : undefined,
    rig,
    memory,
    b.hasMarker ? b.shot.id : 'scratch',
    lamps.some((o) => o.id === solo) ? solo : '',
  )
  const ready = !!people.length && !!rig && !locked(focus.id)
  const { take, update } = useMemo(
    () => performer(b, edit, snapshot ?? b.base.state, focus),
    [focus, b, edit, snapshot],
  )
  function remove(o: SceneObject) {
    const to = withObject(edit, { ...o, visible: false })
    if (!b.base.state.objects.some((base) => base.id === o.id)) {
      if (o.light) {
        to.lamps = to.lamps.filter((l) => l.id !== o.id)
        delete to.lighting[o.id]
      } else delete to.placed?.[o.id]
    }
    set(to)
    pick('')
    isolate('')
    if (tab !== 'light') {
      focusOn(b.actor.id)
      open('pose')
    }
  }
  return {
    meter,
    scene,
    world,
    b,
    edit,
    set,
    tab,
    current,
    select,
    open,
    memory,
    proof,
    fast,
    lockSize,
    solo: lamps.some((o) => o.id === solo) ? solo : '',
    isolate,
    follow,
    track,
    message,
    showLights,
    showPeople,
    showPoses,
    focus,
    ready,
    remove,
    inspect: (id, section) => {
      pick(id)
      if (section === 'pose' || section === 'gear') focusOn(id)
      isolate('')
      open(section)
    },
    toggle: () => {
      if (tab !== 'pose') open('pose')
      else show(!bones)
    },
    view: {
      rig: rig ?? b.rig,
      take,
      handle,
      setHandle,
      editJoints: ready && tab === 'pose' && bones,
      change: (t, k) => {
        if (ready && rig) set(update(t, rig), k)
      },
    },
  }
}
