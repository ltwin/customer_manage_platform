import { useEffectEvent, useEffect, useRef, useState } from 'react'
import { contactPoint, tipOf, around, handSockets } from '../creative-scene/rig/contactTransform.ts'
import { atFrame } from '../creative-scene/rig/relations.ts'
import type { SceneObject } from '../creative-scene/api.ts'
import { worldOf } from '../creative-scene/state/world.ts'
import { evaluateObject } from '../creative-scene/timeline/evaluate.ts'
import { transformToDoc, transformToView } from '../creative-scene/space.ts'
import { Matrix4, Quaternion, Vector2, Vector3, type Camera } from 'three'
import type { Tool } from '../creative-scene/state/sceneStore.ts'
import { isMac, lookup } from '../creative-scene/input/keymap.ts'
import { numericKey, numericActive, numericText } from '../creative-scene/transform/numeric.ts'
import {
  constraintAxes,
  cycleConstraint,
  evaluate,
  setPrecision,
  startModal,
  switchMode,
  unchanged,
  type Axis,
  type ModalState,
  type Mode,
} from '../creative-scene/transform/modal.ts'
import { boxSelect, click, pickableIn, selectAll } from '../creative-scene/input/selection.ts'
import type { Station } from './session.ts'
import { poseViewport, commandStudio } from '../shootbinding/version.ts'
import { allowViewport } from './observe.ts'
import { jointIssue, jointTarget, jointLabel, transformJoint } from './jointTransform.ts'
import { transformDraft, transformTargets, transformView } from './transforms.ts'
import type { Draft } from './scene.ts'

type Modifiers = { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }
type Gesture = {
  base: Station
  at: Vector2
  start: Vector2
  mode: Mode | 'box'
  drag?: number
  aim?: { id: string; point: number[]; axis: Vector3; delta: (p: Vector2) => Matrix4 }
  joint?: ReturnType<typeof jointTarget>
  action?: ModalState
  draft?: Draft
  copy?: {
    originals: SceneObject[]
    commit: (objects:SceneObject[])=>void
    result?: SceneObject[]
  }
  warning?: string
  hideOnRelease?: boolean
  moved?: boolean
}
const label = { grab: '移动', rotate: '旋转', scale: '缩放' }
const axes = ['X', 'Y', 'Z']
const snap = (e: Modifiers) => (isMac() ? e.metaKey : e.ctrlKey)
const min = (a: number, b: number) => Math.min(a, b)
export function useTransform(s: Station, c: Camera, w: number, h: number, blocked: boolean) {
  const [tool, setTool] = useState<Tool>(s.memory.objectTool ?? s.memory.viewport?.tool ?? 'box')
  const noMenu = useRef(false)
  const [status, hint] = useState('')
  const [rectangle, box] = useState<{ left: number; top: number; width: number; height: number }>()
  const pointer = useRef(new Vector2())
  const current = useRef<Gesture | undefined>(undefined)
  const view = transformView(c, w, h)
  const changeTool = (t: Tool) => {
    setTool(t)
    s.memory.objectTool = t
    if (s.memory.viewport) s.memory.viewport.tool = t
  }
  function finish(apply: boolean) {
    const run = current.current
    if (!run) return
    current.current = undefined
    hint('')
    box(undefined)
    run.base.preview()
    if (run.mode === 'box' && apply && !run.moved && run.hideOnRelease)
      s.chooseSelection({ selected: [], active: null })
    if (run.copy) {
      if (apply && run.copy.result) run.copy.commit(run.copy.result)
      return
    }
    if (apply && run.draft) {
      run.base.confirm(run.draft, Symbol('物件变换'))
      if (run.warning) run.base.message(run.warning)
    }
  }
  function update(e: Modifiers) {
    const run = current.current
    if (!run?.action) return
    let m = run.action
    const p = pointer.current
    m = setPrecision(m, p, e.shiftKey && !snap(e))
    const r = evaluate(m, p, { snap: snap(e), shift: e.shiftKey })
    run.action = r.state
    const a = m.constraint
    const name =
      a.kind === 'none'
        ? ''
        : (a.kind === 'plane' ? '排除 ' : '') +
          axes[a.axis] +
          ' · ' +
          (a.space === 'global' ? '世界' : '局部')
    const unit = m.mode === 'grab' ? ' m' : m.mode === 'rotate' ? '°' : ' ×'
    const val = numericActive(m.numeric)
      ? numericText(
          m.numeric,
          constraintAxes(a).map((k) => (m.mode === 'grab' ? axes[k] : '')),
        )
      : r.values.map((n) => +n.toFixed(3)).join('  ')
    try {
      run.warning = undefined
      if (run.copy) {
        const moves=new Map(r.results.map(t=>[t.id,transformToDoc(t)]))
        run.copy.result=run.copy.originals.map(o=>{
          const transform=moves.get(o.id)
          return transform ? {...o,transform} : o
        })
        const placed={...run.base.edit.placed}
        for(const o of run.copy.result) placed[o.id]=evaluateObject(o,run.base.b.shot.frame)
        run.draft={...run.base.edit,placed}
      } else if (unchanged(m.targets, r.results)) run.draft = undefined
      else if (run.joint) {
        const next = transformJoint(run.base, run.joint, r)
        run.draft = next.take !== run.base.view.take ? run.base.poseDraft(next.take) : undefined
        run.warning = next.message || undefined
      } else
        run.draft = transformDraft(run.base, r.results, m.mode, (message) => {
          run.warning = message
        })
      run.base.preview(run.draft)
      hint(
        run.warning ??
          [jointLabel(run.joint) + label[m.mode], name, val + unit].filter(Boolean).join('  ·  '),
      )
    } catch (err) {
      run.draft = undefined
      if (run.copy) run.copy.result=undefined
      run.base.preview()
      hint((err as Error).message)
    }
  }
  function begin(mode: Mode, ids: string[], at: Vector2, drag?: number, axis?: Axis) {
    if (!poseViewport || blocked || current.current) return false
    const joint = ids.length === 1 && ids[0] === s.focus.id ? jointTarget(s) : undefined
    const issue = joint && jointIssue(s, mode)
    if (issue) {
      s.message(issue)
      return false
    }
    const targets = joint ? [joint] : transformTargets(s, ids)
    if (!targets.length) {
      s.message('请先选择可调整的物件。')
      return false
    }
    pointer.current.copy(at)
    let action = startModal(mode, targets, at, view)
    if (axis !== undefined) action = cycleConstraint(action, axis, false)
    current.current = { action, joint, base: s, start: at.clone(), at, mode, drag }
    update({ ctrlKey: false, metaKey: false, shiftKey: false })
    return true
  }
  // Preview the duplicate in the current shot without persisting it as an
  // alternative shot or changing the source. One add command on confirmation.
  function duplicate(originals:SceneObject[], roots:string[], at:Vector2, commit:(objects:SceneObject[])=>void){
    if(blocked || current.current) return false
    const objects=[...s.scene.objects,...originals.map(o=>evaluateObject(o,s.b.shot.frame))]
    const targets=transformTargets({...s,scene:{...s.scene,objects},world:worldOf(objects)},roots)
    if(!targets.length)return false
    pointer.current.copy(at)
    current.current={base:s,start:at.clone(),at,mode:'grab',action:startModal('grab',targets,at,view),
      copy:{originals,commit}}
    update({ctrlKey:false,metaKey:false,shiftKey:false})
    return true
  }
  function aim(at: Vector2, drag: number, roll: boolean) {
    const o = s.current
    if (!o || blocked || current.current) return false
    const tip = tipOf(o),
      main = contactPoint(o, s.b.shot.frame, s.contact)
    if (!main || !tip) return false
    const local = new Vector3().fromArray(main)
    const from = new Vector3().fromArray(tip)
    if (from.distanceTo(local) < 0.0001) from.fromArray(contactPoint(o, s.b.shot.frame)!)
    const pivot = local.applyMatrix4(s.world(o.id))
    const axis = from.applyMatrix4(s.world(o.id)).sub(pivot).normalize()
    const toLocal = new Quaternion()
      .setFromRotationMatrix(new Matrix4().extractRotation(s.world(o.parent_id)))
      .invert()
    const origin = pivot.clone().project(c)
    const delta = (p: Vector2) => {
      const d = p.clone().sub(at)
      const direction = new Vector3(origin.x + (d.x * 2) / w, origin.y - (d.y * 2) / h, origin.z)
        .unproject(c)
        .sub(pivot)
      const rotation = roll
        ? new Quaternion().setFromAxisAngle(axis, d.x * 0.012)
        : new Quaternion().setFromUnitVectors(axis, axis.clone().add(direction).normalize())
      return new Matrix4().makeRotationFromQuaternion(
        rotation.premultiply(toLocal).multiply(toLocal.clone().invert()),
      )
    }
    current.current = {
      mode: 'rotate',
      base: s,
      at,
      start: at.clone(),
      drag,
      aim: { id: o.id, point: main, axis, delta },
    }
    return true
  }
  function press(point: Vector2, id: string | undefined, e: Modifiers & { pointerId: number }) {
    const selected = s.selection
    pointer.current.copy(point)
    const obj = s.scene.objects.find((o) => o.id === id)
    const held = obj && handSockets(atFrame(obj.bone_links, s.b.shot.frame)).length
    if (id && !e.shiftKey && (tool === 'tweak' || (held && tool === 'box'))) {
      const ids = selected.selected.includes(id) ? selected.selected : [id]
      if (!selected.selected.includes(id)) s.select(id)
      return begin('grab', ids, point, e.pointerId)
    }
    current.current = {
      mode: 'box',
      drag: e.pointerId,
      base: s,
      at: point,
      start: point.clone(),
      hideOnRelease: !id && !e.shiftKey,
    }
    if (id) s.chooseSelection(click(selected, id, e.shiftKey))
    return true
  }
  function travel(p: Vector2, e: Modifiers) {
    const run = current.current
    pointer.current.copy(p)
    if (!run) return false
    run.at = p
    if (run.drag != null && !run.moved && p.distanceTo(run.start) < 3) return true
    run.moved = true
    if (run.aim) {
      const { id, point, delta } = run.aim
      const base = run.base
      const obj = base.scene.objects.find((o) => o.id === id)!
      const change = around(obj.transform, point, delta(p))
      try {
        run.warning = undefined
        run.draft = transformDraft(base, [{ id, ...transformToView(change) }], 'rotate', (v) => {
          run.warning = v
        })
        base.preview(run.draft)
        hint(run.warning ?? '调整道具朝向')
      } catch (e) {
        hint((e as Error).message)
      }
    } else if (run.mode === 'box') {
      const a = run.start
      box({
        left: min(a.x, p.x),
        top: min(a.y, p.y),
        width: Math.abs(a.x - p.x),
        height: Math.abs(a.y - p.y),
      })
    } else update(e)
    return true
  }
  function release(e: Modifiers & { pointerId: number }) {
    const run = current.current
    if (!run || run.drag !== e.pointerId) return false
    if (run.mode === 'box' && run.moved) {
      const { start, at, base } = run
      const picks = pickableIn(base.scene.objects)
      const ids = base.scene.objects.flatMap((o) => {
        if (!picks(o.id) || (o.camera && o.id !== base.b.shot.camera_object_id)) return []
        const pivot = base.world(o.id)
        const v = c.position.clone().setFromMatrixPosition(pivot).project(c)
        const x = ((v.x + 1) * w) / 2,
          y = ((1 - v.y) * h) / 2
        return Math.abs(v.z) <= 1 && (x - start.x) * (x - at.x) <= 0 && (y - start.y) * (y - at.y) <= 0
          ? [o.id]
          : []
      })
      s.chooseSelection(boxSelect(base.selection, ids, snap(e) ? 'subtract' : e.shiftKey ? 'add' : 'set'))
    }
    finish(true)
    return true
  }
  function key(e: KeyboardEvent) {
    if (!poseViewport || blocked || !allowViewport(e)) return false
    const run = current.current
    const posing = commandStudio && s.view.editJoints
    const action = lookup(e, run ? 'modal' : posing ? 'pose' : 'idle', isMac())?.action
    if (!run && posing && action !== 'grab' && action !== 'rotate' && action !== 'scale') return false
    if (run) {
      if (action === 'confirm') finish(true)
      else if (action === 'cancel' || ((e.metaKey || e.ctrlKey) && e.code === 'KeyZ')) finish(false)
      else if (run.action) {
        const m = run.action
        const val = numericKey(m.numeric, e)
        if (val) run.action = { ...m, numeric: val }
        else if (action === 'grab' || action === 'rotate' || action === 'scale')
          run.action = switchMode(m, action, pointer.current)
        else if (action?.startsWith('axis-') || action?.startsWith('plane-')) {
          const axis = 'xyz'.indexOf(action.slice(-1)) as Axis
          run.action = cycleConstraint(m, axis, action.startsWith('plane-'))
        }
        update(e)
      }
      return true
    }
    if (action === 'toggle-tool') changeTool(tool === 'box' ? 'tweak' : 'box')
    else if (action === 'select-all') s.chooseSelection(selectAll(s.scene.objects, s.selection))
    else if (action === 'deselect-all') s.chooseSelection({ selected: [], active: null })
    else if (action === 'grab' || action === 'rotate' || action === 'scale')
      begin(action, s.selection.selected, pointer.current)
    else return false
    return true
  }
  const cancel = useEffectEvent(() => finish(false))
  const cancelRight = useEffectEvent((e: MouseEvent) => {
    if (current.current && e.button === 2) {
      noMenu.current = true
      e.preventDefault()
      e.stopImmediatePropagation()
      finish(false)
    }
  })
  const liftKey = useEffectEvent((e: KeyboardEvent) => {
    if (current.current && ['Control', 'Shift', 'Meta'].includes(e.key)) update(e)
  })
  useEffect(() => {
    const blur = () => cancel()
    const down = (e: MouseEvent) => cancelRight(e)
    const up = (e: KeyboardEvent) => liftKey(e)
    window.addEventListener('blur', blur)
    window.addEventListener('mousedown', down, true)
    window.addEventListener('keyup', up, true)
    return () => {
      window.removeEventListener('blur', blur)
      window.removeEventListener('mousedown', down, true)
      window.removeEventListener('keyup', up, true)
    }
  }, [])
  return {
    tool,
    aim,
    noMenu,
    changeTool,
    duplicate,
    press,
    begin,
    travel,
    release,
    finish,
    active: () => !!current.current,
    key,
    view,
    status,
    rectangle,
  }
}
