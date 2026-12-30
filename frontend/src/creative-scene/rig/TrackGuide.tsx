import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react'
import { useStore } from 'zustand'
import { Crosshair, Scan } from 'lucide-react'
import { Quaternion, Vector2, Vector3 } from 'three'
import { WorkplacePicker } from '../../shootphoto/WorkplacePicker.ts'
import { docToView } from '../space.ts'
import { worldOf } from '../state/world.ts'
import { type TrackEdit, aimAt, editable, setFocusPoint, writeTrack } from './trackEdit.ts'
import { canTarget, trackingOf, type TrackPoint } from './tracking.ts'
import { boneMatrix, setRig, rotation } from './attachments.ts'
import { bindings } from './attachmentRuntime.ts'

type Gesture = { move: (e: PointerEvent) => void; finish: (cancel: boolean) => void }

// A single pointer capture and a stable undo identity for a drag. Escape
// restores the initial value; cancelling never switches to another object.
function useCapture() {
  const current = useRef<Gesture | undefined>(undefined)
  const end = (cancel: boolean) => {
    const last = current.current
    current.current = undefined
    last?.finish(cancel)
  }
  useEffect(() => {
    const abort = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && current.current) {
        e.preventDefault()
        e.stopPropagation()
        end(true)
      }
    }
    window.addEventListener('keydown', abort, true)
    return () => window.removeEventListener('keydown', abort, true)
  }, [])
  return {
    start(e: PointerEvent, gesture: Gesture) {
      e.preventDefault()
      e.stopPropagation()
      e.currentTarget.setPointerCapture(e.pointerId)
      current.current = gesture
    },
    events: {
      onPointerMove: (e: PointerEvent) => {
        if (current.current) {
          e.stopPropagation()
          current.current.move(e)
        }
      },
      onPointerUp: (e: PointerEvent) => {
        if (current.current) {
          e.stopPropagation()
          end(false)
        }
      },
      onPointerCancel: () => end(true),
      onLostPointerCapture: () => end(true),
      onDoubleClick: (e: MouseEvent) => e.stopPropagation(),
    },
  }
}

export function TrackGuide({ edit, hidden = false }: { edit: TrackEdit; hidden?: boolean }) {
  const { stage, owner, objects } = edit
  const picker = stage.targetPick
  const picking = useStore(picker, (p) => (p?.owner === owner.id ? p.field : undefined))
  const [note, tell] = useState('')
  const ref = useRef<HTMLDivElement>(null)
  const dot = useRef<HTMLButtonElement>(null)
  const line = useRef<SVGLineElement>(null)
  const gesture = useCapture()
  const report = trackingOf(owner)
  const target = owner.tracking?.target
  const at = report?.point
  const active = !!(at && target && owner.tracking?.mode && !owner.tracking.disabled && !hidden)
  useEffect(() => {
    if (!picking) return
    const cancel = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopImmediatePropagation()
      picker.setState(null, true)
    }
    window.addEventListener('keydown', cancel, true)
    return () => {
      window.removeEventListener('keydown', cancel, true)
      if (picker.getState()?.owner === owner.id) picker.setState(null, true)
    }
  }, [owner.id, picker, picking])
  useLayoutEffect(() => {
    if (!active || !at) return
    const from = new Vector3().setFromMatrixPosition(worldOf(objects)(owner.id)).applyQuaternion(docToView)
    const to = at.clone().applyQuaternion(docToView)
    const a = new Vector3(),
      b = new Vector3()
    const redraw = () => {
      const root = ref.current,
        handle = dot.current,
        path = line.current
      const camera = stage.device.getState()?.camera
      if (!camera || !root || !handle || !path) return
      a.copy(from).project(camera)
      b.copy(to).project(camera)
      handle.hidden = b.z < -1 || b.z > 1
      const w = root.clientWidth / 2,
        h = root.clientHeight / 2
      handle.style.transform = 'translate(' + (1 + b.x) * w + 'px,' + (1 - b.y) * h + 'px)'
      path.style.visibility = handle.hidden || a.z < -1 || a.z > 1 ? 'hidden' : 'visible'
      path.setAttribute('x1', String((1 + a.x) * w))
      path.setAttribute('y1', String((1 - a.y) * h))
      path.setAttribute('x2', String((1 + b.x) * w))
      path.setAttribute('y2', String((1 - b.y) * h))
    }
    redraw()
    stage.afterDraw.add(redraw)
    return () => {
      stage.afterDraw.delete(redraw)
    }
  }, [active, at, stage, objects, owner.id])
  if (!active && !picking) return null
  const pick = (e: PointerEvent) => {
    if (!picking) return
    e.preventDefault()
    e.stopPropagation()
    if (e.button !== 0) {
      picker.setState(null, true)
      return
    }
    const camera = stage.device.getState()?.camera
    const slot = ref.current
    if (!camera || !slot) return
    const r = slot.getBoundingClientRect()
    const ndc = new Vector2(
      ((e.clientX - r.left) * 2) / r.width - 1,
      1 - ((e.clientY - r.top) * 2) / r.height,
    )
    const hit = new WorkplacePicker(stage)
      .hits(camera, ndc, true, false, { objects, slot })
      .find((h) => canTarget(objects, owner.id, h.id, edit.frame))
    if (!hit) return tell('这里没有可用目标，请点选表面')
    const other = objects.find((x) => x.id === hit.id)!
    const root = worldOf(objects)(other.id)
    const start = new Vector3()
    const p: TrackPoint = { object_id: other.id }
    const rig = bindings?.rigOf?.(other)
    if (rig && hit.part) {
      setRig(rig, other.pose ?? {})
      start.setFromMatrixPosition(boneMatrix(rig, hit.part))
      p.bone = hit.part
    }
    p.offset_m = hit.point
      .clone()
      .sub(start.applyMatrix4(root))
      .applyQuaternion(rotation(root).invert())
      .toArray()
    if (picking === 'focus') setFocusPoint(edit, p)
    else aimAt(edit, p)
    tell('')
    picker.setState(null, true)
  }
  function begin(e: PointerEvent) {
    const camera = stage.device.getState()?.camera
    if (!camera || !at || !target || !ref.current || !editable(edit) || e.button !== 0) return
    const view = camera.clone()
    const ndc = at.clone().applyQuaternion(docToView).project(view)
    const inv = new Quaternion().copy(docToView).invert()
    const local = rotation(worldOf(objects)(target.object_id)).invert()
    const rect = ref.current.getBoundingClientRect()
    const x = e.clientX,
      y = e.clientY
    const key = Symbol('调整目标偏移')
    let latest: TrackEdit['owner'] | undefined
    const during = edit.preview
      ? {
          ...edit,
          change: (next: TrackEdit['owner']) => {
            latest = next
            edit.preview?.(next)
          },
        }
      : edit
    gesture.start(e, {
      move: (evt) => {
        const p = ndc.clone()
        p.x += ((evt.clientX - x) * 2) / rect.width
        p.y -= ((evt.clientY - y) * 2) / rect.height
        p.unproject(view).applyQuaternion(inv).sub(at).applyQuaternion(local)
        if (target.offset_m) p.add(new Vector3().fromArray(target.offset_m))
        writeTrack(during, { target: { ...target, offset_m: p.toArray() } }, key)
      },
      finish: (cancel) => {
        if (edit.preview) {
          edit.preview()
          if (!cancel && latest) edit.change(latest, key)
        } else if (cancel) writeTrack(edit, { target }, key)
      },
    })
  }
  return (
    <div
      className="ct-guide"
      ref={ref}
      data-pick={!!picking}
      onPointerDown={pick}
      onContextMenu={(e) => {
        e.preventDefault()
        e.stopPropagation()
      }}
    >
      {active && (
        <>
          <svg aria-hidden="true">
            <line ref={line} />
          </svg>
          <button
            type="button"
            className="ct-dot"
            ref={dot}
            aria-label="拖动跟踪目标"
            title="拖动调整目标偏移 · Esc 取消"
            disabled={!editable(edit)}
            onPointerDown={begin}
            {...gesture.events}
          >
            <Crosshair size={20} />
          </button>
        </>
      )}
      {picking && (
        <div className="ct-notice">
          {note || (picking === 'focus' ? '点选对焦表面' : '点选物件或身体部位')}
          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => picker.setState(null, true)}
          >
            取消
          </button>
        </div>
      )}
    </div>
  )
}

export function CompositionHandle({ edit }: { edit: TrackEdit }) {
  const { owner: o } = edit,
    t = o.tracking
  const gesture = useCapture()
  const [moving, drag] = useState(false)
  if (!o.camera || !t?.mode || t.disabled || !editable(edit) || !trackingOf(o)?.point || trackingOf(o)?.error)
    return null
  // A partial or manually redirected aim no longer puts the subject at the
  // requested pixel. A handle there would misrepresent the image.
  if (t.rotation_offset || (t.influence ?? 1) < 1) return null
  const pt = t.anchor ?? [0.5, 0.5]
  const start = (e: PointerEvent) => {
    if (e.button !== 0) return
    const rect = e.currentTarget.parentElement!.getBoundingClientRect()
    const key = Symbol('移动取景锚点')
    drag(true)
    const clamp = (n: number) => Math.max(0, Math.min(1, n))
    gesture.start(e, {
      move: (ev) => {
        const anchor = [
          clamp((ev.clientX - rect.left) / rect.width),
          clamp((ev.clientY - rect.top) / rect.height),
        ]
        writeTrack(edit, { anchor, rotation_offset: undefined }, key)
      },
      finish: (cancel) => {
        drag(false)
        if (cancel) writeTrack(edit, { anchor: t.anchor, rotation_offset: t.rotation_offset }, key)
      },
    })
  }
  return (
    <div className="ct-composer" data-drag={moving}>
      <button
        type="button"
        className="ct-dot"
        title="拖动改变目标在画面中的位置"
        aria-label="拖动构图锚点"
        style={{ left: pt[0] * 100 + '%', top: pt[1] * 100 + '%' }}
        onPointerDown={start}
        {...gesture.events}
      >
        <Scan size={21} />
      </button>
    </div>
  )
}
