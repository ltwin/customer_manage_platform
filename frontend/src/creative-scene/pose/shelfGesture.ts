import { useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { capturePoseCompareRelease } from '../input/keymap.ts'
import { sameValue } from '../state/apply.ts'
import { checkPoseCompatibility, computePosePatch, type PoseSnapshot, type PoseTarget } from './library.ts'
import { clearLivePose, livePose, setLivePose } from './live.ts'
import { restPosition, restRotation, type Pose, type PosePatch } from './stored.ts'

export type ShelfPose = { id: string; title: string; pose: PoseSnapshot }
export type BlendContext = {
  documentID: string
  objectID: string
  modelKey: string
  frame: number
  shotID: string | null
  selectedBones: readonly string[]
  autoKey: boolean
  target: PoseTarget
}
export type BlendHUD = { title: string; factor: number; mirror: boolean; extrapolate: boolean; comparing: boolean; reason: string | null }
type DropHUD = { x: number; y: number; title: string; name?: string; reason: string | null; mirror: boolean }
type Blend = {
  token: string; context: BlendContext; dx: number; mirror: boolean; comparing: boolean; extrapolate: boolean
}
type Press = {
  pointer: number; button: HTMLButtonElement; startX: number; startY: number; card: ShelfPose; poseMode: boolean;
  blend?: Blend; dropping?: boolean
}

type GestureOptions = {
  blocked: boolean
  poseMode: boolean
  getBlendContext(): BlendContext | null
  pickDrop(x: number, y: number): { id: string; name: string; row?: HTMLElement } | null
  getTarget(id: string): PoseTarget
  setDragging(dragging: boolean): void
  commitBlend(id: string, patch: PosePatch, title: string): void
  applyDrop(card: ShelfPose, id: string, mirror: boolean): void
  notify(message: string): void
  onMirrorChange(mirror: boolean): void
}
let sequence = 0

const consume = (event: Event) => { event.preventDefault(); event.stopImmediatePropagation() }

export function blendFactorForDrag(dx: number, extrapolate: boolean) {
  const min = extrapolate ? -2 : 0
  const max = extrapolate ? 2 : 1
  return Math.round(Math.max(min, Math.min(max, dx / 160)) * 100) / 100
}

function mix(blend: Blend) {
  return blendFactorForDrag(blend.dx, blend.extrapolate)
}

export function poseFieldsDrifted(patch: PosePatch, frozen: Pose | undefined, live: Pose | undefined): boolean {
  for (const [bone, fields] of Object.entries(patch)) {
    if (!fields) continue
    if (fields.rotation !== undefined && !sameValue(frozen?.[bone]?.rotation ?? restRotation, live?.[bone]?.rotation ?? restRotation))
      return true
    if (fields.position !== undefined && !sameValue(frozen?.[bone]?.position ?? restPosition, live?.[bone]?.position ?? restPosition))
      return true
  }
  return false
}

export function blendSessionFailure(
  pose: PoseSnapshot,
  frozen: BlendContext,
  now: BlendContext | null,
  options: { blocked: boolean; mirror: boolean },
): 'context' | 'drift' | null {
  if (options.blocked || !now || frozen.documentID !== now.documentID || frozen.objectID !== now.objectID ||
      frozen.modelKey !== now.modelKey || frozen.frame !== now.frame || frozen.shotID !== now.shotID ||
      frozen.autoKey !== now.autoKey || frozen.target.rig !== now.target.rig)
    return 'context'
  const { patch } = computePosePatch(pose, frozen.target, { t: 1, mirror: options.mirror, selectedBones: frozen.selectedBones })
  return poseFieldsDrifted(patch, frozen.target.pose, now.target.pose) ? 'drift' : null
}

const failureNotice = (reason: 'context' | 'drift') =>
  reason === 'drift' ? '目标骨骼姿态已变化，已取消混合' : '角色或当前帧已变化，已取消混合'

export function usePoseShelfGesture(options: GestureOptions) {
  const current = useRef(options)
  current.current = options
  const press = useRef<Press | null>(null)
  const swallowClick = useRef(false)
  const [hud, setHUD] = useState<BlendHUD | null>(null)
  const [drop, setDrop] = useState<DropHUD | null>(null)
  const row = useRef<HTMLElement | undefined>(undefined)

  function highlight(element?: HTMLElement, compatible?: boolean) {
    if (row.current && row.current !== element) delete row.current.dataset.poseDrop
    row.current = element
    if (element) element.dataset.poseDrop = compatible ? 'compatible' : 'blocked'
  }

  function invalidReason(p: Press, blend: Blend) {
    return blendSessionFailure(p.card.pose, blend.context, current.current.getBlendContext(), {
      blocked: current.current.blocked,
      mirror: blend.mirror,
    })
  }

  function stop(p: Press, update = true) {
    if (press.current !== p) return
    press.current = null
    if (p.button.hasPointerCapture(p.pointer)) p.button.releasePointerCapture(p.pointer)
    if (p.blend) {
      clearLivePose(p.blend.token)
      current.current.setDragging(false)
    }
    highlight()
    if (update) {
      setHUD(null)
      setDrop(null)
    }
  }

  function preview(p: Press, blend: Blend) {
    const owner = livePose.getState()?.owner
    if (owner && owner !== blend.token) return stop(p)
    const { context, mirror } = blend
    const factor = mix(blend)
    const compatibility = checkPoseCompatibility(p.card.pose, context.target, { mirror, selectedBones: context.selectedBones })
    const patch = computePosePatch(p.card.pose, context.target, { t: blend.comparing ? 0 : factor, mirror, selectedBones: context.selectedBones }).patch
    const live: Pose = {}
    for (const [bone, fields] of Object.entries(patch)) if (fields) live[bone] = fields
    setLivePose(blend.token, context.objectID, live)
    setHUD({ title: p.card.title, factor, mirror, extrapolate: blend.extrapolate, comparing: blend.comparing, reason: compatibility.reason })
  }

  function finishBlend(p: Press, blend: Blend) {
    const t = blend.comparing ? 0 : mix(blend)
    const failed = invalidReason(p, blend)
    stop(p)
    if (!t) return
    if (failed) return current.current.notify(failureNotice(failed))
    const { patch, noEffectReason } = computePosePatch(p.card.pose, blend.context.target, {
      t, mirror: blend.mirror, selectedBones: blend.context.selectedBones,
    })
    if (noEffectReason) current.current.notify(noEffectReason)
    else current.current.commitBlend(blend.context.objectID, patch, p.card.title)
  }

  function dropAt(p: Press, e: Pick<PointerEvent, 'clientX' | 'clientY' | 'altKey'>) {
    const { clientX: x, clientY: y } = e
    const target = current.current.pickDrop(x, y)
    const mirror = e.altKey
    const match = target && checkPoseCompatibility(p.card.pose, current.current.getTarget(target.id), { mirror })
    return { x, y, target, match, mirror }
  }

  useLayoutEffect(() => {
    const p = press.current
    if (!p) return
    if (options.blocked || p.poseMode !== options.poseMode) return stop(p)
    if (p.blend) {
      const failed = invalidReason(p, p.blend)
      if (failed) {
        stop(p)
        if (failed === 'drift') current.current.notify(failureNotice(failed))
      }
    }
  })

  useLayoutEffect(() => {
    const listeners = new AbortController()
    const capture = { capture: true, signal: listeners.signal }
    let lastPoint: PointerEvent | null = null
    let tabDown = false
    function updateDrop(p: Press, e: Pick<PointerEvent, 'clientX' | 'clientY' | 'altKey'>) {
      const { x, y, target, match, mirror } = dropAt(p, e)
      highlight(target?.row, match?.compatible)
      setDrop({ x, y, title: p.card.title, name: target?.name, mirror, reason: match?.reason ?? (target ? null : '拖到视口或大纲中的角色') })
    }
    function move(e: PointerEvent) {
      const p = press.current
      if (!p || e.pointerId !== p.pointer) return
      if (current.current.blocked || p.poseMode !== current.current.poseMode) return stop(p)
      const dx = e.clientX - p.startX
      if (!p.blend && !p.dropping) {
        if (p.poseMode ? Math.abs(dx) <= 5 : Math.hypot(dx, e.clientY - p.startY) <= 5) return
        swallowClick.current = true
        if (p.poseMode) {
          const context = current.current.getBlendContext()
          if (!context || livePose.getState()) return stop(p)
          p.card = { ...p.card, pose: structuredClone(p.card.pose) }
          p.blend = {
            token: `pose-shelf-blend:${++sequence}`,
            context: { ...context, target: { ...context.target, pose: structuredClone(context.target.pose) }, selectedBones: [...context.selectedBones] },
            dx, mirror: e.ctrlKey || e.altKey, comparing: false, extrapolate: false,
          }
          current.current.setDragging(true)
        } else p.dropping = true
        if (p.button.isConnected) p.button.setPointerCapture(e.pointerId)
      }
      consume(e)
      lastPoint = e
      if (p.blend) {
        p.blend.dx = dx
        p.blend.mirror = e.ctrlKey || e.altKey
        const failed = invalidReason(p, p.blend)
        if (failed) {
          stop(p)
          if (failed === 'drift') current.current.notify(failureNotice(failed))
          return
        }
        preview(p, p.blend)
      } else updateDrop(p, e)
    }
    function up(e: PointerEvent) {
      const p = press.current
      if (!p || e.pointerId !== p.pointer || e.button !== 0) return
      if (!p.blend && !p.dropping) return stop(p)
      consume(e)
      if (p.blend) return finishBlend(p, p.blend)
      const { target, match, mirror } = dropAt(p, e)
      stop(p)
      if (current.current.blocked) return
      if (target && match?.compatible) current.current.applyDrop(p.card, target.id, mirror)
      else current.current.notify(match?.reason ?? '没有落在带骨骼的角色上')
    }
    function cancel(e?: PointerEvent) {
      const p = press.current
      if (p && (!e || e.pointerId === p.pointer)) {
        swallowClick.current = true
        stop(p)
      }
    }
    function keys(e: KeyboardEvent, down: boolean) {
      if (e.code === 'Tab' && !down) { tabDown = false; return }
      if (e.key === 'Control' || e.key === 'Alt')
        current.current.onMirrorChange(e.ctrlKey || e.altKey)
      const p = press.current
      if (!p) return
      const b = p.blend
      if (e.code === 'Escape') {
        consume(e)
        if (down) cancel()
        return
      }
      if (b && e.code === 'Tab') {
        consume(e)
        if (down && !e.repeat) {
          if (!tabDown) capturePoseCompareRelease()
          tabDown = true
          b.comparing = !b.comparing
          preview(p, b)
        }
        return
      }
      if (b && e.code === 'Enter') {
        consume(e)
        if (down && !e.repeat) finishBlend(p, b)
        return
      }
      if (b && (e.code === 'KeyE' || e.key === 'Control' || e.key === 'Alt')) {
        consume(e)
        if (e.code === 'KeyE' && down && !e.repeat) b.extrapolate = !b.extrapolate
        b.mirror = e.ctrlKey || e.altKey
        const failed = invalidReason(p, b)
        if (failed) {
          stop(p)
          if (failed === 'drift') current.current.notify(failureNotice(failed))
          return
        }
        preview(p, b)
      } else if (b && !['Meta', 'Shift'].includes(e.key)) consume(e)
      if (p.dropping && e.key === 'Alt' && lastPoint) {
        consume(e)
        updateDrop(p, { clientX: lastPoint.clientX, clientY: lastPoint.clientY, altKey: e.altKey })
      }
    }
    let rightCancelled = false
    window.addEventListener('pointerdown', (e) => {
      if (e.button === 0) swallowClick.current = false
      rightCancelled = e.button === 2 && !!press.current
      if (rightCancelled) { consume(e); cancel() }
    }, capture)
    window.addEventListener('pointermove', move, capture)
    window.addEventListener('pointerup', up, capture)
    window.addEventListener('pointercancel', cancel, capture)
    window.addEventListener('lostpointercapture', cancel, capture)
    window.addEventListener('contextmenu', (e) => {
      if (rightCancelled || press.current?.blend || press.current?.dropping || (press.current?.poseMode && e.ctrlKey)) {
        consume(e)
        if (press.current?.blend || press.current?.dropping) cancel()
        rightCancelled = false
      }
    }, capture)
    window.addEventListener('blur', () => { tabDown = false; current.current.onMirrorChange(false); cancel() }, { signal: listeners.signal })
    window.addEventListener('keydown', (e) => keys(e, true), capture)
    window.addEventListener('keyup', (e) => keys(e, false), capture)
    return () => { listeners.abort(); if (press.current) stop(press.current, false) }
  }, [])

  return {
    hud, drop,
    start(e: ReactPointerEvent<HTMLButtonElement>, card: ShelfPose) {
      if (!e.isPrimary || e.button !== 0 || options.blocked || press.current) return
      press.current = { pointer: e.pointerId, button: e.currentTarget, startX: e.clientX, startY: e.clientY, card, poseMode: options.poseMode }
    },
    consumeClick(detail: number) { return detail !== 0 && swallowClick.current },
  }
}
