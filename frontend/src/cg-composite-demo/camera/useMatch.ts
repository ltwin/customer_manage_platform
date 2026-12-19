import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import type { EvaluatedScene, ObjectUpdate } from '../../creative-scene/api.ts'
import type { SceneModel } from '../../creative-scene/models/cache.ts'
import type { SceneCompositeBridge, Target } from '../vfxTypes.ts'
import {
  applyUnlocked,
  clamp,
  groundAt,
  initGuides,
  localEstimate,
  readLens,
  rulerHeight,
  solveVP,
  type Calibration,
  type Lens,
  type Line,
  type Pt,
} from './match.ts'
import { localSignals, previewPlate } from './estimate.ts'
import { draftScene, footOf } from './placement.ts'

type Tool = 'horizon' | 'scale' | 'lines' | 'place'
type Draft = Calibration & { lens: Lens; place?: Pt; tool: Tool; note: string }
type Props = {
  scene?: EvaluatedScene | null
  bridge?: SceneCompositeBridge
  models: Record<string, SceneModel>
  target?: Target
  cameraId: string | null
}
const initialRuler: Line = [
  { x: 0.45, y: 0.87 },
  { x: 0.45, y: 0.19 },
]
export function useMatch({ scene, bridge, models, target, cameraId }: Props) {
  const [draft, setDraft] = useState<Draft>()
  const [loading, setLoading] = useState('')
  const [cloud, setCloud] = useState(false)
  const [compare, setCompare] = useState(false)
  const [grid, setGrid] = useState(true)
  const [request, setRequest] = useState(bridge?.match.prompt ?? '')
  const [warning, setWarning] = useState('')
  const [previous, setPrevious] = useState<Draft>()
  const initialized = useRef(false)
  const pending = useRef<AbortController | null>(null)
  const cam = bridge ? scene?.objects.find((o) => o.id === bridge.initialCameraId) : undefined
  const targetId = target?.id
  const active = !!draft
  const enabled = !!bridge
  const foot = useMemo(
    () => (scene && targetId && active ? footOf(scene, models, targetId) : null),
    [scene, models, targetId, active],
  )
  const current = useMemo(() => {
    if (!draft || !scene || !bridge) return
    return draftScene(
      scene,
      bridge.initialCameraId,
      draft.lens,
      bridge.size,
      draft.place && targetId && foot ? { id: targetId, place: draft.place, foot } : undefined,
    )
  }, [draft, scene, bridge, targetId, foot])
  const cancel = () => {
    pending.current?.abort()
    setLoading('')
  }
  function close() {
    cancel()
    setDraft(undefined)
    setPrevious(undefined)
    setCompare(false)
    setWarning('')
  }
  function revise(patch: Partial<Draft>) {
    cancel()
    setWarning('')
    setCompare(false)
    setDraft((d) => d && { ...d, ...patch })
  }
  function editLens(patch: Partial<Lens>) {
    if (!draft || !bridge) return
    revise({
      lens: applyUnlocked(draft.lens, patch, bridge.match.locks),
      note: '手动调整 · 应用前请核对地面与落点',
    })
  }
  function propose(base: Draft, next: Draft) {
    setCompare(false)
    setWarning('')
    setPrevious(base)
    setDraft(next)
  }
  async function estimate(base: Draft, useCloud = false, first = false) {
    if (!bridge?.plateUrl) return
    const { match, size } = bridge
    const { locks } = match
    cancel()
    const req = new AbortController()
    pending.current = req
    setLoading(useCloud ? '正在分析构图…' : '本机正在估计地平线和尺度…')
    setWarning('')
    try {
      const { image, edge } = await previewPlate(bridge.plateUrl)
      req.signal.throwIfAborted()
      if (useCloud) {
        const res = await fetch('/__cg-demo/camera/agent', {
          method: 'POST',
          signal: req.signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            image,
            current: base.lens,
            locks,
            request: request.trim() || '匹配照片机位',
            subject: target?.name,
            confirm: true,
          }),
        })
        const { note, place, error, ...patch } = await res.json()
        if (!res.ok) throw Error(error || '视觉模型请求失败')
        if (req.signal.aborted) return
        const lens = applyUnlocked(base.lens, patch, locks)
        propose(base, {
          ...base,
          lens,
          place: target && place ? place : base.place,
          note: '视觉助手 · ' + note,
          tool: target && place ? 'place' : 'horizon',
        })
      } else {
        const signals = await localSignals(image, req.signal).catch(() => ({}))
        if (req.signal.aborted) return
        // A human-height prior only makes sense when a person is actually detected.
        const result = localEstimate(base.lens, size, match.exif, signals, edge, first ? undefined : base.meters)
        const meters = first && result.ruler ? 1.7 : base.meters
        const lens = applyUnlocked(base.lens, result.lens, locks)
        if (result.ruler && !locks.altitude)
          lens.altitude = rulerHeight(lens, size, ...result.ruler, meters) ?? base.lens.altitude
        let place = base.place
        if (first && target) {
          const area = match.area
          const dir = lens.anchor.x > 0.5 ? -1 : 1
          const dx = dir * Math.min(0.34, (0.5 * size.height) / size.width)
          const hint = area
            ? { x: (area.x + area.width / 2) / size.width, y: (area.y + area.height) / size.height }
            : {
                x: lens.anchor.x + dx,
                y: clamp(
                  lens.anchor.y + (dx * Math.tan((lens.roll * Math.PI) / 180) * size.width) / size.height,
                  0.12,
                  0.94,
                ),
              }
          if (groundAt(lens, size, hint)) place = hint
          else if (!area) place = lens.anchor
        }
        propose(base, {
          ...base,
          lens,
          place,
          ruler: result.ruler ?? base.ruler,
          meters,
          lines: initGuides(lens, size),
          note: result.notes.join(' · ') + (Object.values(locks).some(Boolean) ? ' · 保留锁定项' : ''),
        })
      }
    } catch (e) {
      if (!req.signal.aborted) setWarning(e instanceof Error ? e.message : '分析失败，可以手动匹配')
    } finally {
      if (!req.signal.aborted) setLoading('')
    }
  }
  function open(auto = false, tool: Tool = 'horizon') {
    if (!cam?.camera || !bridge) return
    const lens = readLens(cam, bridge.size)
    const saved = (cam.camera as { photoGuides?: Calibration }).photoGuides
    const base: Draft = {
      lens,
      tool,
      note: tool === 'place' ? '点照片地面摆放已选物件' : '当前机位 · 可手调或重新估计',
      lines: saved?.lines ?? initGuides(lens, bridge.size),
      ruler: saved?.ruler ?? initialRuler,
      meters: saved?.meters ?? 1,
    }
    setDraft(base)
    if (auto) void estimate(base, false, true)
  }
  useEffect(() => {
    if (!enabled) return
    void fetch('/__cg-demo/camera/status')
      .then((r) => r.json())
      .then((v) => setCloud(!!v.available))
      .catch(() => {})
    return () => pending.current?.abort()
  }, [enabled])
  const openFirst = useEffectEvent(() => open(true))
  useEffect(() => {
    if (!bridge?.match.auto || initialized.current || !cam?.camera || !targetId || cameraId !== cam.id) return
    initialized.current = true
    openFirst()
  }, [cam, cameraId, targetId, bridge?.match.auto])
  if (!draft || !bridge || !current) return { open, enabled: !!cam?.camera && !cam.locked && !cam.parent_id }
  const locks = bridge.match.locks
  const issue =
    current.error ||
    (cameraId !== cam?.id ? '请返回照片机位' : '') ||
    (draft.meters <= 0 || draft.meters > 500 ? '标尺高度应大于 0 且不超过 500 m' : '')
  const panel = {
    ...draft,
    loading,
    grid,
    setGrid,
    request,
    setRequest,
    cloud,
    compare,
    setCompare,
    warning,
    issue,
    size: bridge.size,
    exif: bridge.match.exif,
    target: foot ? target : undefined,
    locks,
    close,
    cancel,
    editLens,
    revise,
    toggle(k: keyof Lens) {
      cancel()
      bridge.match.setLocks({ ...locks, [k]: !locks[k] })
    },
    estimate: (remote = false) => estimate(draft, remote),
    undo: previous
      ? () => propose(draft, { ...previous, lens: applyUnlocked(draft.lens, previous.lens, locks) })
      : undefined,
    apply(commit: (updates: ObjectUpdate[]) => boolean) {
      if (!current.updates || issue || loading) return
      const { ruler, meters, lines } = draft
      const updates = current.updates.map((u) => {
        if (!u.camera) return u
        const camera = { ...u.camera, photoGuides: { ruler, meters, lines } }
        return { ...u, camera }
      })
      if (!commit(updates)) {
        setWarning('尚未写入场景，请检查是否已保存或取消预览')
        return
      }
      bridge.match.onApply()
      close()
    },
    solve() {
      cancel()
      const lens = solveVP(draft.lines, draft.lens, bridge.size, locks)
      if (lens) propose(draft, { ...draft, lens, note: '按两组正交边线求解 · 已保留锁定项', tool: 'horizon' })
      else setWarning('消失点约束不足。请沿两组互相垂直的地砖边线分别对齐同色线段。')
    },
    calibrate() {
      cancel()
      const altitude = rulerHeight(draft.lens, bridge.size, ...draft.ruler, draft.meters)
      if (!altitude) return setWarning('请让标尺下端接地，上端对齐正上方的已知高度。')
      const lens = applyUnlocked(draft.lens, { altitude, anchor: draft.ruler[0] }, locks)
      propose(draft, { ...draft, lens, tool: 'horizon', note: '已按 ' + draft.meters + ' m 标尺估算机高' })
    },
  }
  return { open, enabled: true, panel, preview: compare ? undefined : current.scene }
}
export type MatchPanelState = NonNullable<ReturnType<typeof useMatch>['panel']>
