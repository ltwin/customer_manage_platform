import { useCallback, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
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
export type BlendHUD = {
  cardID: string
  title: string
  rigKind: PoseSnapshot['rig_kind']
  factor: number
  mirror: boolean
  extrapolate: boolean
  comparing: boolean
  selectedCount: number
  reason: string | null
}
type DropHUD = { x: number; y: number; title: string; name?: string; reason: string | null; mirror: boolean }
type PreviewSession = {
  token: string
  card: ShelfPose
  context: BlendContext
  factor: number
  mirror: boolean
  extrapolate: boolean
  comparing: boolean
  selectedKey: string
}
type DropPress = {
  pointer: number
  button: HTMLButtonElement
  startX: number
  startY: number
  card: ShelfPose
  dropping?: boolean
}

type GestureOptions = {
  blocked: boolean
  poseMode: boolean
  selectedBones: readonly string[]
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

export function clampBlendFactor(factor: number, extrapolate: boolean): number {
  const min = extrapolate ? -2 : 0
  const max = extrapolate ? 2 : 1
  return Math.round(Math.max(min, Math.min(max, factor)) * 100) / 100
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
  options: { blocked: boolean; mirror: boolean; selectedBones?: readonly string[] },
): 'context' | 'drift' | null {
  if (options.blocked || !now || frozen.documentID !== now.documentID || frozen.objectID !== now.objectID ||
      frozen.modelKey !== now.modelKey || frozen.frame !== now.frame || frozen.shotID !== now.shotID ||
      frozen.autoKey !== now.autoKey || frozen.target.rig !== now.target.rig)
    return 'context'
  const selectedBones = options.selectedBones ?? now.selectedBones
  const { patch } = computePosePatch(pose, frozen.target, { t: 1, mirror: options.mirror, selectedBones })
  return poseFieldsDrifted(patch, frozen.target.pose, now.target.pose) ? 'drift' : null
}

const failureNotice = (reason: 'context' | 'drift') =>
  reason === 'drift' ? '目标骨骼姿态已变化，已取消预览' : '角色或当前帧已变化，已取消预览'

function isTextTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  if (target.tagName === 'TEXTAREA' || target.tagName === 'SELECT') return true
  if (target instanceof HTMLInputElement) return target.type !== 'range' && target.type !== 'checkbox' && target.type !== 'radio'
  return false
}

function hasOpenBlockingLayer(): boolean {
  return Array.from(document.querySelectorAll('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'))
    .some((layer) => layer.getClientRects().length > 0)
}

function bonesSignature(bones: readonly string[]): string {
  return bones.join('\0')
}

export function usePoseShelfGesture(options: GestureOptions) {
  const current = useRef(options)
  current.current = options
  const sessionRef = useRef<PreviewSession | null>(null)
  const press = useRef<DropPress | null>(null)
  const swallowClick = useRef(false)
  const [hud, setHUD] = useState<BlendHUD | null>(null)
  const [drop, setDrop] = useState<DropHUD | null>(null)
  const row = useRef<HTMLElement | undefined>(undefined)

  const highlight = useCallback((element?: HTMLElement, compatible?: boolean) => {
    if (row.current && row.current !== element) delete row.current.dataset.poseDrop
    row.current = element
    if (element) element.dataset.poseDrop = compatible ? 'compatible' : 'blocked'
  }, [])

  const stopDrop = useCallback((p: DropPress, update = true) => {
    if (press.current !== p) return
    press.current = null
    if (p.button.hasPointerCapture(p.pointer)) p.button.releasePointerCapture(p.pointer)
    highlight()
    if (update) setDrop(null)
  }, [highlight])

  const stopPreview = useCallback((update = true): boolean => {
    const session = sessionRef.current
    if (!session) return false
    sessionRef.current = null
    const owned = livePose.getState()?.owner === session.token
    clearLivePose(session.token)
    if (owned) current.current.setDragging(false)
    if (update) {
      current.current.onMirrorChange(false)
      setHUD(null)
    }
    return true
  }, [])

  const invalidReason = useCallback((session: PreviewSession, selectedBones = current.current.selectedBones) => {
    return blendSessionFailure(session.card.pose, session.context, current.current.getBlendContext(), {
      blocked: current.current.blocked,
      mirror: session.mirror,
      selectedBones,
    })
  }, [])

  const renderPreview = useCallback((session: PreviewSession, selectedBones = current.current.selectedBones) => {
    const owner = livePose.getState()?.owner
    if (owner && owner !== session.token) {
      stopPreview()
      return
    }
    session.selectedKey = bonesSignature(selectedBones)
    const compatibility = checkPoseCompatibility(session.card.pose, session.context.target, {
      mirror: session.mirror,
      selectedBones,
    })
    const factor = clampBlendFactor(session.factor, session.extrapolate)
    session.factor = factor
    const patch = compatibility.compatible
      ? computePosePatch(session.card.pose, session.context.target, {
        t: session.comparing ? 0 : factor,
        mirror: session.mirror,
        selectedBones,
      }).patch
      : {}
    const live: Pose = {}
    for (const [bone, fields] of Object.entries(patch)) if (fields) live[bone] = fields
    setLivePose(session.token, session.context.objectID, live)
    setHUD({
      cardID: session.card.id,
      title: session.card.title,
      rigKind: session.card.pose.rig_kind,
      factor,
      mirror: session.mirror,
      extrapolate: session.extrapolate,
      comparing: session.comparing,
      selectedCount: selectedBones.length,
      reason: compatibility.reason,
    })
  }, [stopPreview])

  const startPreview = useCallback((card: ShelfPose, initialMirror?: boolean) => {
    if (!current.current.poseMode || current.current.blocked) return
    const existing = sessionRef.current
    const selectedBones = current.current.selectedBones
    if (existing) {
      const now = current.current.getBlendContext()
      const contextBroken = !now || existing.context.documentID !== now.documentID || existing.context.objectID !== now.objectID ||
        existing.context.modelKey !== now.modelKey || existing.context.frame !== now.frame ||
        existing.context.shotID !== now.shotID || existing.context.autoKey !== now.autoKey ||
        existing.context.target.rig !== now.target.rig
      if (!contextBroken) {
        const sameCard = existing.card.id === card.id
        const cloned: ShelfPose = { ...card, pose: structuredClone(card.pose) }
        const humanoid = cloned.pose.rig_kind === 'humanoid'
        const nextMirror = humanoid ? (initialMirror ?? existing.mirror) : false
        existing.card = cloned
        existing.mirror = nextMirror
        if (!sameCard) {
          existing.factor = 1
          existing.comparing = false
          existing.extrapolate = false
        }
        const failed = invalidReason(existing, selectedBones)
        if (failed) {
          stopPreview()
          if (failed === 'drift') current.current.notify(failureNotice(failed))
          return
        }
        current.current.onMirrorChange(nextMirror)
        renderPreview(existing, selectedBones)
        return
      }
      stopPreview()
    }
    const context = current.current.getBlendContext()
    if (!context || livePose.getState()) return
    const cloned: ShelfPose = { ...card, pose: structuredClone(card.pose) }
    const mirror = cloned.pose.rig_kind === 'humanoid' && !!initialMirror
    const session: PreviewSession = {
      token: `pose-shelf-blend:${++sequence}`,
      card: cloned,
      context: {
        ...context,
        target: { ...context.target, pose: structuredClone(context.target.pose) },
        selectedBones: [...selectedBones],
      },
      factor: 1,
      mirror,
      extrapolate: false,
      comparing: false,
      selectedKey: bonesSignature(selectedBones),
    }
    sessionRef.current = session
    current.current.setDragging(true)
    current.current.onMirrorChange(mirror)
    renderPreview(session, selectedBones)
  }, [invalidReason, renderPreview, stopPreview])

  const setFactor = useCallback((factor: number) => {
    const session = sessionRef.current
    if (!session) return
    session.factor = clampBlendFactor(factor, session.extrapolate)
    if (session.comparing) session.comparing = false
    const failed = invalidReason(session)
    if (failed) {
      stopPreview()
      if (failed === 'drift') current.current.notify(failureNotice(failed))
      return
    }
    renderPreview(session)
  }, [invalidReason, renderPreview, stopPreview])

  const toggleMirror = useCallback(() => {
    const session = sessionRef.current
    if (!session || session.card.pose.rig_kind !== 'humanoid') return
    session.mirror = !session.mirror
    const failed = invalidReason(session)
    if (failed) {
      stopPreview()
      if (failed === 'drift') current.current.notify(failureNotice(failed))
      return
    }
    current.current.onMirrorChange(session.mirror)
    renderPreview(session)
  }, [invalidReason, renderPreview, stopPreview])

  const toggleComparing = useCallback(() => {
    const session = sessionRef.current
    if (!session) return
    session.comparing = !session.comparing
    renderPreview(session)
  }, [renderPreview])

  const toggleExtrapolate = useCallback(() => {
    const session = sessionRef.current
    if (!session) return
    session.extrapolate = !session.extrapolate
    session.factor = clampBlendFactor(session.factor, session.extrapolate)
    renderPreview(session)
  }, [renderPreview])

  const applyPreview = useCallback((): boolean => {
    const session = sessionRef.current
    if (!session) return false
    const selectedBones = current.current.selectedBones
    const failed = invalidReason(session, selectedBones)
    const t = session.comparing ? 0 : clampBlendFactor(session.factor, session.extrapolate)
    const comparing = session.comparing
    stopPreview()
    if (failed) {
      current.current.notify(failureNotice(failed))
      return true
    }
    if (!t) {
      current.current.notify(comparing ? '原姿态对比中，未改动骨骼' : '混合强度为 0%，未改动骨骼')
      return true
    }
    const compatibility = checkPoseCompatibility(session.card.pose, session.context.target, {
      mirror: session.mirror,
      selectedBones,
    })
    if (!compatibility.compatible) {
      current.current.notify(compatibility.reason ?? '无法套用此姿态')
      return true
    }
    const { patch, noEffectReason } = computePosePatch(session.card.pose, session.context.target, {
      t,
      mirror: session.mirror,
      selectedBones,
    })
    if (noEffectReason) current.current.notify(noEffectReason)
    else current.current.commitBlend(session.context.objectID, patch, session.card.title)
    return true
  }, [invalidReason, stopPreview])

  const quickApply = useCallback((card: ShelfPose, mirrorOverride?: boolean) => {
    if (!current.current.poseMode || current.current.blocked) return
    const existing = sessionRef.current
    const selectedBones = current.current.selectedBones
    if (existing && existing.card.id === card.id) {
      if (mirrorOverride !== undefined && existing.card.pose.rig_kind === 'humanoid') existing.mirror = mirrorOverride
      existing.comparing = false
      existing.factor = 1
      applyPreview()
      return
    }
    stopPreview()
    const context = current.current.getBlendContext()
    if (!context) return
    const mirror = card.pose.rig_kind === 'humanoid' && !!mirrorOverride
    const compatibility = checkPoseCompatibility(card.pose, context.target, { mirror, selectedBones })
    if (!compatibility.compatible) return current.current.notify(compatibility.reason ?? '无法套用此姿态')
    const { patch, noEffectReason } = computePosePatch(card.pose, context.target, { t: 1, mirror, selectedBones })
    if (noEffectReason) current.current.notify(noEffectReason)
    else current.current.commitBlend(context.objectID, patch, card.title)
  }, [applyPreview, stopPreview])

  function dropAt(p: DropPress, e: Pick<PointerEvent, 'clientX' | 'clientY' | 'altKey'>) {
    const { clientX: x, clientY: y } = e
    const target = current.current.pickDrop(x, y)
    const mirror = e.altKey
    const match = target && checkPoseCompatibility(p.card.pose, current.current.getTarget(target.id), { mirror })
    return { x, y, target, match, mirror }
  }

  useLayoutEffect(() => {
    const p = press.current
    if (p && (options.blocked || options.poseMode)) stopDrop(p)
    const session = sessionRef.current
    if (!session) return
    if (options.blocked || !options.poseMode) {
      stopPreview()
      return
    }
    const failed = invalidReason(session, options.selectedBones)
    if (failed) {
      stopPreview()
      if (failed === 'drift') current.current.notify(failureNotice(failed))
      return
    }
    if (session.selectedKey !== bonesSignature(options.selectedBones)) {
      renderPreview(session, options.selectedBones)
    }
  })

  useLayoutEffect(() => {
    return livePose.subscribe((state) => {
      const session = sessionRef.current
      if (session && state?.owner !== session.token) {
        sessionRef.current = null
        setHUD(null)
      }
    })
  }, [])

  useLayoutEffect(() => {
    const listeners = new AbortController()
    const capture = { capture: true, signal: listeners.signal }
    let lastPoint: PointerEvent | null = null
    let tabDown = false
    function updateDrop(p: DropPress, e: Pick<PointerEvent, 'clientX' | 'clientY' | 'altKey'>) {
      const { x, y, target, match, mirror } = dropAt(p, e)
      highlight(target?.row, match?.compatible)
      setDrop({ x, y, title: p.card.title, name: target?.name, mirror, reason: match?.reason ?? (target ? null : '拖到视口或大纲中的角色') })
    }
    function move(e: PointerEvent) {
      const p = press.current
      if (!p || e.pointerId !== p.pointer) return
      if (current.current.blocked || current.current.poseMode) return stopDrop(p)
      if (!p.dropping) {
        if (Math.hypot(e.clientX - p.startX, e.clientY - p.startY) <= 5) return
        swallowClick.current = true
        p.dropping = true
        if (p.button.isConnected) p.button.setPointerCapture(e.pointerId)
      }
      consume(e)
      lastPoint = e
      updateDrop(p, e)
    }
    function up(e: PointerEvent) {
      const p = press.current
      if (!p || e.pointerId !== p.pointer || e.button !== 0) return
      if (!p.dropping) return stopDrop(p)
      consume(e)
      const { target, match, mirror } = dropAt(p, e)
      stopDrop(p)
      if (current.current.blocked) return
      if (target && match?.compatible) current.current.applyDrop(p.card, target.id, mirror)
      else current.current.notify(match?.reason ?? '没有落在带骨骼的角色上')
    }
    function cancelDrop(e?: PointerEvent) {
      const p = press.current
      if (p && (!e || e.pointerId === p.pointer)) {
        swallowClick.current = true
        stopDrop(p)
      }
    }
    function keys(e: KeyboardEvent, down: boolean) {
      if (e.code === 'Tab' && !down) { tabDown = false; return }
      if (!sessionRef.current && (e.key === 'Control' || e.key === 'Alt')) {
        current.current.onMirrorChange(e.ctrlKey || e.altKey)
      }
      const p = press.current
      if (p) {
        if (e.code === 'Escape') {
          consume(e)
          if (down) cancelDrop()
          return
        }
        if (p.dropping && e.key === 'Alt' && lastPoint) {
          consume(e)
          updateDrop(p, { clientX: lastPoint.clientX, clientY: lastPoint.clientY, altKey: e.altKey })
        }
        return
      }
      const session = sessionRef.current
      if (!session || hasOpenBlockingLayer()) return
      if (e.code === 'Escape') {
        consume(e)
        if (down) stopPreview()
        return
      }
      if (isTextTyping(e.target)) return
      if (e.code === 'Tab') {
        consume(e)
        if (down && !e.repeat) {
          if (!tabDown) capturePoseCompareRelease()
          tabDown = true
          toggleComparing()
        }
        return
      }
      if (e.code === 'Enter') {
        const target = e.target
        if (target instanceof HTMLButtonElement && target.closest('.cc-pose-blend') && !target.dataset.poseApply) return
        consume(e)
        if (down && !e.repeat) applyPreview()
        return
      }
      if (e.code === 'KeyE' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        consume(e)
        if (down && !e.repeat) toggleExtrapolate()
      }
    }
    let rightCancelled = false
    window.addEventListener('pointerdown', (e) => {
      if (e.button === 0) swallowClick.current = false
      rightCancelled = e.button === 2 && !!press.current
      if (rightCancelled) { consume(e); cancelDrop() }
    }, capture)
    window.addEventListener('pointermove', move, capture)
    window.addEventListener('pointerup', up, capture)
    window.addEventListener('pointercancel', cancelDrop, capture)
    window.addEventListener('lostpointercapture', cancelDrop, capture)
    window.addEventListener('contextmenu', (e) => {
      if (rightCancelled || press.current?.dropping) {
        consume(e)
        if (press.current?.dropping) cancelDrop()
        rightCancelled = false
      }
    }, capture)
    window.addEventListener('blur', () => {
      tabDown = false
      if (!sessionRef.current) current.current.onMirrorChange(false)
      cancelDrop()
    }, { signal: listeners.signal })
    window.addEventListener('keydown', (e) => keys(e, true), capture)
    window.addEventListener('keyup', (e) => keys(e, false), capture)
    return () => {
      listeners.abort()
      if (press.current) stopDrop(press.current, false)
      stopPreview(false)
    }
  }, [applyPreview, highlight, stopDrop, stopPreview, toggleComparing, toggleExtrapolate])

  return {
    hud,
    drop,
    startDrop(e: ReactPointerEvent<HTMLButtonElement>, card: ShelfPose) {
      if (options.poseMode || !e.isPrimary || e.button !== 0 || options.blocked || press.current) return
      press.current = { pointer: e.pointerId, button: e.currentTarget, startX: e.clientX, startY: e.clientY, card }
    },
    consumeClick(detail: number) { return detail !== 0 && swallowClick.current },
    startPreview,
    quickApply,
    setFactor,
    toggleMirror,
    toggleComparing,
    toggleExtrapolate,
    applyPreview,
    cancelPreview: () => stopPreview(true),
  }
}
