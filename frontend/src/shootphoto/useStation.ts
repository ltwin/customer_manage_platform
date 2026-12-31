import { authoredObject } from '../creative-scene/rig/tracking.ts'
import { limbFor } from './bodyMotion.ts'
import { jointFor, type Pins } from './limbArc.ts'
import { click, prune, emptySelection, type Selection } from '../creative-scene/input/selection.ts'
import { gearSource, itemKinds, propIDs } from '../shootpose/props.ts'
import { useMeter } from './useMeter.ts'
import { groupAt, isGroup } from './sites.ts'
import { poseViewport, sharedStudio, commandStudio } from '../shootbinding/version.ts'
import { authored, performer } from './actor.ts'
import { registerRig } from '../shootbinding/native.ts'
import { atFrame } from '../creative-scene/rig/relations.ts'
import { ContactSheet } from './ContactSheet.ts'
import { useRef, useState, useEffect, useMemo } from 'react'
import { applyBindings } from '../creative-scene/rig/attachmentRuntime.ts'
import { worldOf } from '../creative-scene/state/world.ts'
import { shownIn, lockedIn } from '../creative-scene/objects/shadowBudget.ts'
import type { EvaluatedScene, SceneObject } from '../creative-scene/api.ts'
import type { Take } from '../shootpose/frame.ts'
import { female, loadBody, male, type BodyRig } from '../shootpose/body.ts'
import { handles, type Handle } from '../shootpose/adjust.ts'
import { actorType } from './scene.ts'
import { withObject, type EditScene } from './spatial.ts'
import { isItem, type Section, type Station } from './session.ts'

const managed = (o: SceneObject) => itemKinds.some((k) => propIDs[k] === o.model?.builtin)
export function useStation({
  b,
  edit,
  set,
  snapshot,
  personTab,
  quick,
  memory,
  lockSize,
  solo,
  isolate,
  message,
  showLights,
  showPeople,
  showPoses,
  preview,
  confirm,
}: EditScene &
  Pick<
    Station,
    | 'preview'
    | 'confirm'
    | 'memory'
    | 'personTab'
    | 'solo'
    | 'isolate'
    | 'lockSize'
    | 'message'
    | 'showLights'
    | 'showPeople'
    | 'showPoses'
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
  const [pickingGrip, pickGrip] = useState<string>()
  const [contact, setContact] = useState(memory.viewport?.contact)
  useEffect(() => {
    if (memory.viewport) memory.viewport.contact = contact
  }, [contact, memory])
  const [multi, selectMany] = useState<Selection>(
    () => memory.selection ?? memory.viewport?.selection ?? emptySelection,
  )
  const [picked, pick] = useState(() => memory.picked ?? '')
  const initialObject = scene.objects.find((o) => o.id === memory.picked)
  const [character, focusOn] = useState(
    initialObject && actorType(initialObject) ? initialObject.id : (memory.character ?? b.actor.id),
  )
  const initialTab: Section | undefined =
    !memory.viewport || !initialObject
      ? undefined
      : actorType(initialObject)
        ? personTab
        : initialObject.light
          ? 'light'
          : initialObject.camera && (!commandStudio || initialObject.id === b.shot.camera_object_id)
            ? 'camera'
            : managed(initialObject) &&
                atFrame(initialObject.bone_links, b.shot.frame)?.actor_id === b.actor.id
              ? 'gear'
              : 'prop'
  const [tab, setTab] = useState<Section>(() =>
    memory.tab && (memory.tab !== 'prop' || !!memory.picked)
      ? memory.tab
      : (initialTab ??
        (quick || b.ready.length > 1 || !firstLight || (poseViewport && b.hasMarker && b.ready.length === 1)
          ? personTab
          : 'light')),
  )
  useEffect(() => {
    memory.tab = tab
    memory.picked = picked
  }, [memory, tab, picked])
  const [part, setPart] = useState(() => memory.part ?? memory.viewport?.bone ?? '')
  const [allPins, updatePins] = useState<Record<string, Pins>>(memory.pins ?? {})
  const [handle, setHandle] = useState<Handle>(
    () =>
      memory.handle ??
      jointFor(memory.viewport?.bone ?? '') ??
      (Object.keys(handles) as Handle[]).find((k) => memory.viewport?.bone === k) ??
      'leftHand',
  )
  useEffect(() => {
    if (poseViewport) Object.assign(memory, { handle, character, part, pins: allPins })
  }, [memory, handle, character, part, allPins])
  const [bones, show] = useState(true)
  const [follow, track] = useState(false)
  const people = scene.objects.filter((o) => actorType(o) && shown(o.id))
  const focus =
    people.find((o) => o.id === character) ?? people.find((o) => o.id === b.actor.id) ?? people[0] ?? b.actor
  const pinKey = b.shot.frame + '/' + focus.id
  const pins = allPins[pinKey] ?? {}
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
  const { take: raw, update } = useMemo(
    () => performer(b, edit, snapshot ?? b.base.state, focus),
    [focus, b, edit, snapshot],
  )
  const take = useMemo(
    () => (poseViewport && focus.pose && focus.pose !== raw.pose ? { ...raw, pose: focus.pose } : raw),
    [raw, focus],
  )
  const obj = scene.objects.find((o) => o.id === picked && (shown(o.id) || isGroup(o)))
  const cam = scene.objects.find((o) => o.id === b.shot.camera_object_id)
  function selectedObject() {
    if (tab === 'camera') return cam
    if (tab === 'light') return lamps.find((o) => o === obj) ?? firstLight
    if (tab === 'prop') return obj
    if (tab === 'gear' && poseViewport) {
      // Release changes the link, not the selection. G/R after release
      // should move the loose prop, never the person who held it.
      const owns = (o: SceneObject) =>
        managed(o) &&
        shown(o.id) &&
        (atFrame(o.bone_links, b.shot.frame)?.actor_id === focus.id ||
          take.gear.some((g) => g[gearSource] === o.id && g.link?.mode === 'free'))
      return obj && owns(obj) ? obj : scene.objects.find(owns)
    }
    return people.length ? focus : undefined
  }
  const current = selectedObject()
  const selection = useMemo(
    () =>
      !current
        ? emptySelection
        : multi.active === current.id
          ? prune(multi, scene.objects)
          : { active: current.id, selected: [current.id] },
    [current, multi, scene.objects],
  )
  useEffect(() => {
    memory.selection = selection
    const vp = memory.viewport
    if (!vp) return
    vp.selection = selection
    if (personTab === 'person') {
      vp.posing = tab === 'pose' && !!current
      vp.bone = vp.posing ? part || undefined : undefined
    }
    if ((tab === 'pose' || tab === 'person') && current) {
      vp.actor = current.id
      if (personTab === 'pose') vp.bone = part || undefined
    }
  }, [current, tab, personTab, memory, selection, part])
  function open(next: Section) {
    pickGrip(undefined)
    if (poseViewport && next === 'gear' && tab !== 'gear') {
      const first = scene.objects.find(
        (o) => shown(o.id) && managed(o) && atFrame(o.bone_links, b.shot.frame)?.actor_id === focus.id,
      )
      if (first) pick(first.id)
    }
    if (personTab === 'person') {
      if (next !== 'pose') setPart('')
      if (next === 'pose' && focus) selectMany({ active: focus.id, selected: [focus.id] })
    }
    setTab(next)
    if (next !== 'light') isolate('')
    if (next === 'pose') show(true)
  }
  function chooseSelection(next: Selection) {
    selectMany(next)
    if (next.active) activate(next.active)
    else {
      pick('')
      open('prop')
    }
  }
  function select(id: string, add = false) {
    if (!poseViewport) return activate(id)
    chooseSelection(click(selection, id, add))
  }
  function activate(id: string) {
    const o = scene.objects.find((o) => o.id === id)
    if (!o) return
    if (o.light) {
      pick(id)
      open('light')
      if (solo) isolate(id)
      return
    }
    if (o.camera && (!commandStudio || o.id === cam?.id)) open('camera')
    else if (actorType(o) && !locked(o.id)) {
      focusOn(o.id)
      pick(o.id)
      open(personTab)
    } else if (o.bone_links?.length) {
      const link = atFrame(o.bone_links, b.shot.frame)
      const holder = people.find((x) => x.id === link?.actor_id)
      if (
        holder &&
        (!poseViewport || managed(o)) &&
        (link?.mode === 'follow' || (poseViewport && link?.mode === 'fixed')) &&
        !locked(holder.id)
      ) {
        focusOn(holder.id)
        open('gear')
        if (poseViewport) pick(id)
      } else {
        pick(id)
        open('prop')
      }
    } else if (commandStudio || isItem(o) || actorType(o) || isGroup(o)) {
      pick(sharedStudio && !quick && !poseViewport ? (groupAt(scene.objects, id)?.id ?? id) : id)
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
  const poseDraft = (next: Take) => update(poseViewport ? authored(raw, take, next) : next, rig ?? b.rig)
  function remove(o: SceneObject) {
    const to = withObject(edit, { ...authoredObject(o), visible: false })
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
      open(personTab)
    }
  }
  return {
    meter,
    scene,
    world,
    b,
    edit,
    set,
    personTab,
    tab,
    current,
    pins,
    pin: (key, on) => updatePins({ ...allPins, [pinKey]: { ...pins, [key]: on } }),
    part,
    setPart: (key) => {
      if (personTab === 'person') setTab(key ? 'pose' : 'person')
      setPart(key)
      const end = limbFor(key)
      if (end) setHandle(end)
      if (key === 'hips') setHandle('hips')
    },
    selection,
    chooseSelection,
    poseDraft,
    preview,
    confirm,
    contact,
    setContact,
    pickingGrip,
    pickGrip,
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
      if (section === 'pose' || section === 'person' || section === 'gear') focusOn(id)
      isolate('')
      open(section === 'pose' && tab !== 'pose' ? personTab : section)
    },
    toggle: () => {
      if (tab !== 'pose') open('pose')
      else if (personTab === 'person') open('person')
      else show(!bones)
    },
    view: {
      rig: rig ?? b.rig,
      take,
      handle,
      setHandle: (h) => {
        setHandle(h)
        setPart(h)
      },
      editJoints: ready && tab === 'pose' && bones,
      change: (t, k) => {
        if (ready && rig) set(poseDraft(t), k)
      },
    },
  }
}
