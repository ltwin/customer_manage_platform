import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { Bookmark, Box, ChevronsDownUp, ChevronsLeft, ChevronsUpDown, ChevronDown, ChevronLeft, ChevronRight, Circle, Eye, EyeOff, Globe, Pause, Play, Repeat, SkipBack, SkipForward, Trash2, TriangleAlert, PersonStanding, Video, X } from 'lucide-react'
import { DarkroomSelect, hasOpenDarkroomSelect } from '../components/DarkroomSelect.tsx'
import { OverflowMenu } from '../components/OverflowMenu.tsx'
import { ContextMenu, type MenuItem } from '../panels/ContextMenu.tsx'
import type { KeyInterp, Marker, Scene, SceneObject, SceneOperation } from '../api.ts'
import { resolveActiveMarkerID, type DopeFocusTarget, type DopeMode, type PendingDraftGroup, type PropertiesTab, type StashedDrafts } from '../state/sceneStore.ts'
import { SCENE_TARGET, sceneChannelUnit } from './channels.ts'
import { relationPath, adaptiveTicks, adjacentKeyFrame, adjacentShot, blocksTimelineShortcut, buildDopeTree, channelKey, deleteSelectedKeys, duplicateKeys, duplicatePreview, effectiveRange, gestureZoomFactor, groupMarkersByFrame, hitTestMarquee, keyID, MAX_TIMELINE_FRAME, moveKeys, setKeyInterp, zoomAroundFrame, type DopeChannelRow, type DopeGroupNode } from './dopeSheet.ts'
import type { PathValues } from './evaluate.ts'
import type { EditScope } from '../rig/editScope.ts'
import { shotTitle } from './keys.ts'

type Range = { start: number; end: number }
type Point = { x: number; y: number }
type LaneKey = { id: string; frame: number; interp: KeyInterp }
type Lane = {
  id: string
  label: string
  depth: number
  kind: 'summary' | DopeGroupNode['kind'] | 'channel'
  channel?: DopeChannelRow
  keys: LaneKey[]
  byFrame: Map<number, LaneKey[]>
}
type Menu = Point & (
  | { kind: 'shot' | 'rename' | 'bind'; marker: Marker }
  | { kind: 'shotGroup'; frame: number }
  | { kind: 'keys' | 'interp'; ids: string[]; channel?: DopeChannelRow; keyFrame?: number }
  | { kind: 'range' | 'zoom' | 'capture' }
)
type KeyMove = { kind: 'move' | 'duplicate'; ids: readonly string[]; origin: number; delta: number; pointer: boolean }
type LanePress =
  | { kind: 'key'; ids: readonly string[]; clickIDs?: readonly string[]; x: number; origin: number }
  | { kind: 'box'; from: Point; mode: 'replace' | 'add' | 'subtract' }
type Marquee = { x0: number; y0: number; x1: number; y1: number }

function relationLabel(link?: NonNullable<SceneObject['bone_links']>[number]) {
  if (!link) return ''
  if (link.mode === 'free') return '松开'
  if (link.mode === 'fixed') return '固定 · IK'
  const bone = link.driver?.bone
  const label = bone === 'rightHand' ? '右手' : bone === 'leftHand' ? '左手' : (bone ?? '')
  return label + (link.mode === 'parent' ? ' · 跟随' : ' · 主握')
}

const scopeHint: Record<EditScope, string> = {
  shot: '从本帧自动记录，保护前后分镜。物件父级、模型、删除等结构变更影响整个场景。',
  interval: '从本帧自动记录到下一枚对应关系或动画键，可跨镜。',
  scene: '常规时间轴。无动画的属性修改场景基础值，关系按帧生效。',
}

const rowHeight = 24
const dragSlop = 3
const interpOptions: readonly [KeyInterp, string][] = [
  ['constant', '阶跃 (Constant)'],
  ['linear', '线性 (Linear)'],
  ['ease_in', '缓入 (Ease In)'],
  ['ease_out', '缓出 (Ease Out)'],
  ['ease_in_out', '缓入缓出 (Ease In Out)'],
]
const clampFrame = (n: number) => Math.max(0, Math.min(MAX_TIMELINE_FRAME, Math.round(n)))
const signedFrames = (n: number) => `${n >= 0 ? '+' : ''}${n}f`

function buildLanes(groups: readonly DopeGroupNode[], collapsed: ReadonlySet<string>, summary: boolean) {
  const groupIDs: string[] = []
  const rows: Lane[] = []
  const lane = (id: string, label: string, depth: number, kind: Lane['kind'], keys: LaneKey[], channel?: DopeChannelRow): Lane => {
    const byFrame = new Map<number, LaneKey[]>()
    for (const key of keys) {
      const at = byFrame.get(key.frame)
      if (at) at.push(key)
      else byFrame.set(key.frame, [key])
    }
    return { id, label, depth, kind, channel, keys, byFrame }
  }
  const visit = (node: DopeGroupNode | DopeChannelRow, depth: number, visible: boolean): LaneKey[] => {
    if (node.kind === 'channel') {
      const keys: LaneKey[] = node.keys.map((key) => ({
        id: keyID(node.targetId, node.path, key.frame), frame: key.frame,
        interp: node.sample === 'discrete' ? 'constant' : (key.interp ?? 'linear'),
      }))
      if (visible) rows.push(lane(node.key, node.label, depth, node.kind, keys, node))
      return keys
    }
    groupIDs.push(node.id)
    const index = rows.length
    const keys = node.children.flatMap((child) => visit(child, depth + 1, visible && !collapsed.has(node.id)))
    if (visible) rows.splice(index, 0, lane(node.id, node.label, depth, node.kind, keys))
    return keys
  }
  const keys = groups.flatMap((group) => visit(group, 0, !summary))
  return { rows: [lane('summary', '汇总', 0, 'summary', keys), ...rows], groupIDs }
}

function FrameInput({ label, frame, onCommit, disabled, autoFocus, onDone }: {
  label: string
  frame: number
  onCommit: (frame: number) => void
  disabled?: boolean
  autoFocus?: boolean
  onDone?: () => void
}) {
  return (
    <input
      className="cc-dope-frame-input"
      type="number"
      min={0}
      max={MAX_TIMELINE_FRAME}
      aria-label={label}
      defaultValue={frame}
      disabled={disabled}
      autoFocus={autoFocus}
      onFocus={(e) => e.currentTarget.select()}
      onBlur={(e) => {
        const input = e.currentTarget
        if (Number.isFinite(input.valueAsNumber) && clampFrame(input.valueAsNumber) !== frame) onCommit(clampFrame(input.valueAsNumber))
        input.value = String(frame)
        onDone?.()
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.currentTarget.value = String(frame)
        } else if (e.key !== 'Enter') return
        e.preventDefault()
        e.stopPropagation()
        e.currentTarget.blur()
      }}
    />
  )
}

function ShotName({ marker, title, readOnly, onRename, autoFocus, onDone }: {
  marker: Marker; title: string; readOnly: boolean; onRename: (id: string, name: string) => void; autoFocus?: boolean; onDone?: () => void
}) {
  return (
    <input
      className="cc-scene-timeline-name"
      aria-label="分镜名称"
      defaultValue={marker.name}
      placeholder={title}
      maxLength={80}
      disabled={readOnly}
      autoFocus={autoFocus}
      onFocus={(e) => e.currentTarget.select()}
      onBlur={(e) => {
        if (e.currentTarget.value !== marker.name) onRename(marker.id, e.currentTarget.value)
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return
        if (e.key === 'Enter' || e.key === 'Escape') {
          if (e.key === 'Escape') e.currentTarget.value = marker.name
          e.preventDefault()
          e.stopPropagation()
          e.currentTarget.blur()
          onDone?.()
        }
      }}
    />
  )
}

export function PlaybackButton({ playing, onToggle, disabled }: { playing: boolean; onToggle: () => void; disabled?: boolean }) {
  return (
    <button
      className="btn cc-dope-icon cc-dope-play"
      type="button"
      data-playback-toggle="true"
      aria-label={playing ? '暂停播放' : '开始播放'}
      aria-pressed={playing}
      title={playing ? '暂停播放（Space）' : '开始播放（Space）'}
      disabled={disabled}
      onClick={onToggle}
      onKeyDown={(e) => {
        if (e.code !== 'Space') return
        e.preventDefault()
        e.stopPropagation()
        if (!e.repeat) onToggle()
      }}
    >
      {playing ? <Pause size={14} /> : <Play size={14} />}
    </button>
  )
}

export function TimelinePanel({
  scene, cameras, selectedObjectIDs, propertiesTab, frame, activeMarkerID = null, playing, loop, followShotCamera, dopeMode,
  photograph,scope,changeScope,autoKey, readOnly, unkeyed, stashedDrafts, pendingDrafts = [], mutedChannels, mac,
  onFrame, onShot, collect, onInsertKey, insertKeyReason, onTogglePlay, onStopPlay, onLoopChange, onFollowShotCameraChange,
  onDopeModeChange, onAutoKey, onRangeChange, onAdd, onRemove, onMove, onRename, onBind, onToggleMute,
  onClearChannel, onKeyOps, onNotify, onGlobalEscape,
  highlightedObjects, highlightedUnits, focusTarget,
  savingDrafts = false, onCommitCurrentFrame, onDiscardCurrentFrame, onJumpDraftFrame, onCommitAllDrafts, onDiscardAllDrafts,
}: {
  scene: Scene
  cameras: readonly SceneObject[]
  selectedObjectIDs: readonly string[]
  propertiesTab: PropertiesTab
  frame: number
  activeMarkerID?: string | null
  playing: boolean
  loop: boolean
  followShotCamera: boolean
  dopeMode: DopeMode
  photograph?: {label:string;frame?:number; take:(frame:number)=>void; convert:(marker:Marker)=>void}
  scope?: EditScope
  changeScope?: (scope: EditScope) => void
  autoKey: boolean
  readOnly: boolean
  unkeyed: PathValues
  stashedDrafts: StashedDrafts
  pendingDrafts?: readonly PendingDraftGroup[]
  mutedChannels: ReadonlySet<string>
  mac: boolean
  onFrame: (frame: number) => void
  onShot: (shot: Marker) => void
  collect?: { blocked?: string; open: (marker: Marker) => void }
  onInsertKey?: () => void
  insertKeyReason?: string
  onTogglePlay: () => void
  onStopPlay: () => void
  onLoopChange: (on: boolean) => void
  onFollowShotCameraChange: (on: boolean) => void
  onDopeModeChange: (mode: DopeMode) => void
  onAutoKey: (on: boolean) => void
  onRangeChange: (range: Range) => void
  onAdd: (frame?: number) => void
  onRemove: (id: string) => void
  onMove: (id: string, frame: number) => void
  onRename: (id: string, name: string) => void
  onBind: (id: string, camera: string) => void
  onToggleMute: (channelKey: string) => void
  onClearChannel: (targetId: string, path: string) => void
  onKeyOps: (ops: SceneOperation[], label: string, notice?: string) => void
  onNotify: (message: string) => void
  onGlobalEscape: () => void
  highlightedObjects?: ReadonlySet<string>
  highlightedUnits?: ReadonlySet<string>
  focusTarget?: DopeFocusTarget | null
  savingDrafts?: boolean
  onCommitCurrentFrame?: () => void
  onDiscardCurrentFrame?: (bucketKeys: readonly string[], frame: number) => void
  onJumpDraftFrame?: (frame: number, bucketKey: string) => void
  onCommitAllDrafts?: () => void
  onDiscardAllDrafts?: () => void
}) {
  const summary = dopeMode === 'summary'
  const { markers } = scene.timeline
  const bar = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const track = useRef<HTMLDivElement>(null)
  const lanes = useRef<HTMLDivElement>(null)
  const treeScroll = useRef<HTMLDivElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  const pointer = useRef<number | null>(null)
  const shotPress = useRef<{ x: number; moved: boolean } | null>(null)
  const search = useRef<HTMLInputElement>(null)
  const lanePress = useRef<LanePress | null>(null)
  const pan = useRef<{ x: number; y: number; left: number; top: number } | null>(null)
  const [barWidth, setBarWidth] = useState(0)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [scrollLeft, setScrollLeft] = useState(0)
  const [pxPerFrame, setPxPerFrame] = useState(8)
  const pxPerFrameRef = useRef(pxPerFrame)
  const gestureScaleRef = useRef(1)
  const gestureXRef = useRef(0)
  const autoFitted = useRef(false)
  const userZoomed = useRef(false)
  const pendingScroll = useRef<number | null>(null)
  const [selectedOnly, setSelectedOnly] = useState(!!scope)
  const [query, setQuery] = useState('')
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  const [selectedKeys, setSelectedKeys] = useState<ReadonlySet<string>>(() => new Set())
  const [keyMove, setKeyMove] = useState<KeyMove | null>(null)
  const keyMoveDelta = useRef<number | null>(null)
  const [shotDrag, setShotDrag] = useState<{ id: string; frame: number } | null>(null)
  const [marquee, setMarquee] = useState<Marquee | null>(null)
  const [menu, setMenu] = useState<Menu | null>(null)
  const [editingFrame, setEditingFrame] = useState(false)
  const [shotRefused, setShotRefused] = useState(0)
  const focusSeq = useRef(0)
  const [focus, setFocus] = useState<{ seq: number; id: string } | null>(null)
  useEffect(() => {
    if (!shotRefused) return
    const timer = window.setTimeout(() => setShotRefused(0), 420)
    return () => window.clearTimeout(timer)
  }, [shotRefused])
  const requestAddShot = (atFrame?: number) => {
    if (!cameras.length) setShotRefused((n) => n + 1)
    onAdd(atFrame)
  }
  const shotRefusedAttr = shotRefused ? (shotRefused % 2 === 1 ? 'a' : 'b') : undefined
  const [flash, setFlash] = useState<number | null>(null)

  const range = useMemo(() => effectiveRange(scene), [scene])
  const draftFrame = Object.keys(unkeyed).length ? frame : 0
  const tree = useMemo(() => buildDopeTree(scene, unkeyed, stashedDrafts, {
    selected: selectedObjectIDs, selectedOnly: !summary && selectedOnly, query: summary ? '' : query, propertiesTab, currentFrame: draftFrame,
  }), [scene, unkeyed, stashedDrafts, selectedObjectIDs, selectedOnly, query, propertiesTab, draftFrame, summary])
  const { rows, groupIDs } = useMemo(() => buildLanes(tree.groups, collapsed, summary), [tree, collapsed, summary])
  useLayoutEffect(() => {
    if (!focusTarget || focusTarget.seq <= focusSeq.current) return
    const { seq, targetId, path } = focusTarget
    if (targetId === 'timeline') {
      const viewport = lanes.current
      const marker = markers.find((marker) => marker.frame === focusTarget.frame)
      if (marker && viewport && viewport.clientWidth > 0) {
        const x = marker.frame * pxPerFrameRef.current
        if (x < viewport.scrollLeft || x >= viewport.scrollLeft + viewport.clientWidth) {
          viewport.scrollLeft = x - viewport.clientWidth / 2
        }
      }
      focusSeq.current = seq
      setFocus({ seq, id: targetId })
      setFlash(seq)
      return
    }
    const findRow = (groups: readonly DopeGroupNode[], id: string) => {
      const group = groups.find((node) => node.id === targetId)
      if (id === targetId) return !!group
      return group?.children.some((node) => node.kind === 'channel'
        ? node.key === id
        : node.children.some((child) => child.kind === 'channel' && child.key === id))
    }
    const options = { selected: selectedObjectIDs, propertiesTab, currentFrame: draftFrame }
    const unfiltered = buildDopeTree(scene, unkeyed, stashedDrafts, options)
    const pathID = path && channelKey(targetId, path)
    const id = pathID && findRow(unfiltered.groups, pathID) ? pathID : targetId
    if (!findRow(unfiltered.groups, id)) {
      focusSeq.current = seq
      setFocus(null)
      return
    }
    const filtered = (filters: { query?: string; selectedOnly?: boolean }) =>
      buildDopeTree(scene, unkeyed, stashedDrafts, { ...options, ...filters }).groups
    const clearQuery = !!query && !findRow(filtered({ query }), id)
    const clearSelected = selectedOnly && !findRow(filtered({ selectedOnly }), id)
    if (clearQuery) setQuery('')
    if (clearSelected) setSelectedOnly(false)
    if (summary) onDopeModeChange('dopesheet')
    const poseGroup = path?.startsWith('pose.') ? `${targetId}:pose` : null
    if (id !== targetId && (collapsed.has(targetId) || (poseGroup && collapsed.has(poseGroup)))) {
      const expanded = new Set(collapsed)
      expanded.delete(targetId)
      if (poseGroup) expanded.delete(poseGroup)
      setCollapsed(expanded)
    }
    if (clearQuery || clearSelected || summary) return
    const index = rows.findIndex((row) => row.id === id)
    const viewport = lanes.current
    if (index < 0 || !viewport) return
    focusSeq.current = seq
    const top = index * rowHeight
    if (top < viewport.scrollTop) viewport.scrollTop = top
    else if (top + rowHeight > viewport.scrollTop + viewport.clientHeight) {
      viewport.scrollTop = top + rowHeight - viewport.clientHeight
    }
    if (treeScroll.current) treeScroll.current.scrollTop = viewport.scrollTop
    setFocus({ seq, id })
    setFlash(seq)
  }, [focusTarget, markers, scene, unkeyed, stashedDrafts, draftFrame, selectedObjectIDs, propertiesTab,
    query, selectedOnly, summary, onDopeModeChange, collapsed, rows])
  useEffect(() => {
    if (flash === null) return
    const timer = window.setTimeout(() => setFlash(null), 1800)
    return () => window.clearTimeout(timer)
  }, [flash])
  const rowActivity = (row: Lane) => {
    const focused = focus?.id === row.id
    const channel = row.channel
    const unit = channel?.targetId === SCENE_TARGET ? sceneChannelUnit(channel.path) : undefined
    const channelActive = unit ? highlightedUnits?.has(unit) : channel && highlightedObjects?.has(channel.targetId)
    return {
      'data-agent-highlighted': (row.kind === 'object' && highlightedObjects?.has(row.id) ||
        row.kind === 'scene' && (highlightedUnits?.has('environment') || highlightedUnits?.has('render')) ||
        focused && channelActive) || undefined,
      'data-focus-target': focused || undefined,
      'data-focus-flash': focused && focus.seq === flash || undefined,
    }
  }
  const visibleKeys = useMemo(() => new Set(rows[0].keys.map((key) => key.id)), [rows])
  const selected = useMemo(() => [...selectedKeys].filter((id) => visibleKeys.has(id)), [selectedKeys, visibleKeys])
  const preview = useMemo(() => keyMove ? duplicatePreview(scene, keyMove.ids, keyMove.delta) : null, [scene, keyMove])
  const ghosts = useMemo(() => {
    const bySource = new Map<string, NonNullable<typeof preview>['targets'][number]>()
    for (const key of preview?.targets ?? []) bySource.set(keyID(key.targetId, key.path, key.fromFrame), key)
    return bySource
  }, [preview])

  const markerGroups = useMemo(() => groupMarkersByFrame(markers), [markers])
  const markersAtFrame = useMemo(() => markers.filter((m) => m.frame === frame), [markers, frame])
  const resolvedMarkerID = resolveActiveMarkerID(markers, frame, activeMarkerID)
  const current = resolvedMarkerID ? markers.find((m) => m.id === resolvedMarkerID) : undefined
  const prevShot = adjacentShot(markers, frame, -1)
  const nextShot = adjacentShot(markers, frame, 1)
  const prevKey = adjacentKeyFrame(scene, frame, -1)
  const nextKey = adjacentKeyFrame(scene, frame, 1)
  // An explicit playback range can end before the last marker or animation key.
  const lastContent = useMemo(() => {
    let last = 0
    for (const marker of markers) last = Math.max(last, marker.frame)
    for (const o of scene.objects) last = Math.max(last, o.bone_links?.at(-1)?.frame ?? 0)
    for (const animation of [scene.animation, ...scene.objects.map((object) => object.animation)]) {
      for (const channel of Object.values(animation ?? {})) {
        for (const key of channel.keys) last = Math.max(last, key.frame)
      }
    }
    for (const bucket of Object.values(stashedDrafts)) last = Math.max(last, bucket.frame)
    return last
  }, [scene, markers, stashedDrafts])
  const previewEnd = (preview?.targets ?? []).reduce((last, key) => Math.max(last, key.toFrame), 0)
  const visibleMaxFrame = Math.min(MAX_TIMELINE_FRAME, Math.max(60, range.end, frame, lastContent, previewEnd) + 20)
  const canvasWidth = Math.max(size.width, (visibleMaxFrame + 20) * pxPerFrame)
  const ticks = adaptiveTicks((scrollLeft - 80) / pxPerFrame, (scrollLeft + size.width + 80) / pxPerFrame, pxPerFrame)
  const isVisible = (f: number) => f * pxPerFrame >= scrollLeft - 16 && f * pxPerFrame <= scrollLeft + size.width + 16
  const wide = barWidth >= 1020
  const shotInline = barWidth >= 800
  const rangeInline = barWidth >= 900

  useLayoutEffect(() => {
    const transport = bar.current
    const viewport = lanes.current
    if (!transport || !viewport) return
    const measure = () => {
      setBarWidth(transport.clientWidth)
      setSize((old) => old.width === viewport.clientWidth && old.height === viewport.clientHeight ? old
        : { width: viewport.clientWidth, height: viewport.clientHeight })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(transport)
    observer.observe(viewport)
    return () => observer.disconnect()
  }, [])

  useLayoutEffect(() => {
    if (autoFitted.current || userZoomed.current || size.width <= 0) return
    autoFitted.current = true
    const span = Math.max(40, Math.min(120, lastContent + 16))
    const fit = Math.max(10, Math.min(16, Math.floor((size.width - 32) / span)))
    if (fit !== pxPerFrame) {
      pxPerFrameRef.current = fit
      setPxPerFrame(fit)
    }
  }, [size.width, lastContent, pxPerFrame])

  useLayoutEffect(() => {
    const viewport = lanes.current
    if (viewport && pendingScroll.current !== null) {
      viewport.scrollLeft = pendingScroll.current
      setScrollLeft(viewport.scrollLeft)
      pendingScroll.current = null
    }
  }, [pxPerFrame])

  const lastFrame = useRef<number | null>(null)
  useLayoutEffect(() => {
    // Auto-fit may have scheduled a new scale during this same layout pass.
    // Wait for its DOM width before marking the opening shot as revealed.
    if (!size.width || lastFrame.current === frame || pxPerFrameRef.current !== pxPerFrame) return
    const viewport = lanes.current
    if (!viewport || !viewport.clientWidth) return
    lastFrame.current = frame
    const x = frame * pxPerFrame
    if (x < viewport.scrollLeft || x > viewport.scrollLeft + viewport.clientWidth - 24) {
      viewport.scrollLeft = Math.max(0, x - viewport.clientWidth / 2)
      setScrollLeft(viewport.scrollLeft)
    }
  }, [frame, pxPerFrame, size.width])

  const zoom = useCallback((clientX: number, factor: number) => {
    const viewport = lanes.current
    if (!viewport) return
    userZoomed.current = true
    const offset = Math.min(viewport.clientWidth, Math.max(0, clientX - viewport.getBoundingClientRect().left))
    const left = pendingScroll.current ?? viewport.scrollLeft
    const pxPerFrame = pxPerFrameRef.current
    const next = zoomAroundFrame({ scrollLeft: left, pxPerFrame }, (left + offset) / pxPerFrame, offset, factor)
    if (next.pxPerFrame === pxPerFrame) return
    pendingScroll.current = next.scrollLeft
    pxPerFrameRef.current = next.pxPerFrame
    setPxPerFrame(next.pxPerFrame)
  }, [])

  useEffect(() => {
    const surface = body.current
    if (!surface) return
    const wheel = (e: WheelEvent) => {
      e.stopPropagation()
      e.preventDefault()
      const viewport = lanes.current
      if (!viewport) return
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? viewport.clientHeight : 1
      if (e.ctrlKey || e.metaKey) zoom(e.clientX, Math.exp(-e.deltaY * unit * 0.012))
      else if ((e.target instanceof Node && track.current?.contains(e.target)) || e.shiftKey) {
        viewport.scrollLeft += (e.deltaX || e.deltaY) * unit
      } else {
        viewport.scrollLeft += e.deltaX * unit
        viewport.scrollTop += e.deltaY * unit
      }
    }
    const gesture = (event: Event) => {
      event.stopPropagation()
      event.preventDefault()
      const e = event as Event & { scale?: number; clientX?: number }
      if (event.type === 'gesturestart') {
        gestureScaleRef.current = 1
        const ruler = track.current?.getBoundingClientRect()
        gestureXRef.current = e.clientX ?? (ruler ? ruler.left + ruler.width / 2 : 0)
      } else if (event.type === 'gesturechange' && e.scale !== undefined && Number.isFinite(e.scale) && e.scale > 0) {
        zoom(e.clientX ?? gestureXRef.current, gestureZoomFactor(gestureScaleRef.current, e.scale))
        gestureScaleRef.current = e.scale
      }
    }
    surface.addEventListener('wheel', wheel, { passive: false })
    const gestures = ['gesturestart', 'gesturechange', 'gestureend']
    for (const type of gestures) surface.addEventListener(type, gesture, { passive: false })
    return () => {
      surface.removeEventListener('wheel', wheel)
      for (const type of gestures) surface.removeEventListener(type, gesture)
    }
  }, [zoom])

  const closeMenu = useCallback(() => {
    setMenu(null)
    track.current?.focus({ preventScroll: true })
  }, [])
  useEffect(() => {
    if ((menu?.kind === 'shotGroup' && !markers.some((m) => m.frame === menu.frame)) ||
        (menu?.kind === 'shot' && !markers.some((m) => m.id === menu.marker.id))) {
      closeMenu()
    }
  }, [menu, markers, closeMenu])
  useEffect(() => {
    if (!menu || menu.kind === 'shot' || menu.kind === 'capture' || menu.kind === 'keys') return
    const popover = popup.current
    if (!popover) return
    ;(popover.querySelector<HTMLElement>('input, button:not(:disabled), [role="combobox"]') ?? popover).focus({ preventScroll: true })
    const outside = (e: globalThis.PointerEvent) => {
      if (e.target instanceof Element && !popover.contains(e.target) && !e.target.closest('.cc-scene-select-popup')) setMenu(null)
    }
    window.addEventListener('pointerdown', outside, true)
    return () => window.removeEventListener('pointerdown', outside, true)
  }, [menu])

  const xAt = (clientX: number) => {
    const ruler = track.current?.getBoundingClientRect()
    return clientX - (ruler?.left ?? 0) + (lanes.current?.scrollLeft ?? 0)
  }
  const scrubFrameAt = (clientX: number) => clampFrame(Math.round(xAt(clientX) / pxPerFrame))
  const shotFrameAt = (marker: Marker, x: number, startX: number) => clampFrame(marker.frame + (x - startX) / pxPerFrame)
  const pointAt = (e: PointerEvent) => ({
    x: xAt(e.clientX),
    y: e.clientY - (lanes.current?.getBoundingClientRect().top ?? 0) + (lanes.current?.scrollTop ?? 0),
  })
  const choose = (ids: readonly string[], mode: 'replace' | 'add' | 'subtract' | 'toggle') => {
    const next = new Set(mode === 'replace' ? [] : selected)
    for (const id of ids) {
      if (mode === 'subtract' || (mode === 'toggle' && next.has(id))) next.delete(id)
      else next.add(id)
    }
    setSelectedKeys(next)
    return next
  }
  const commitMove = (move: KeyMove, delta = keyMoveDelta.current ?? move.delta) => {
    keyMoveDelta.current = null
    const result = move.kind === 'duplicate' ? duplicateKeys(scene, move.ids, delta) : moveKeys(scene, move.ids, delta)
    setKeyMove(null)
    if (!result.ops.length || readOnly) return
    setSelectedKeys(new Set(result.nextSelected))
    onKeyOps(result.ops, move.kind === 'duplicate' ? '复制关键帧' : '移动关键帧')
  }
  const startMove = (kind: KeyMove['kind'], ids: readonly string[]) => {
    if (readOnly || !ids.length || keyMove) return
    const origin = pointer.current === null ? frame : xAt(pointer.current) / pxPerFrame
    keyMoveDelta.current = 0
    setKeyMove({ kind, ids, origin, delta: 0, pointer: false })
  }
  const cancelMove = () => {
    lanePress.current = null
    keyMoveDelta.current = null
    setKeyMove(null)
    setMarquee(null)
  }
  const removeKeys = (ids: readonly string[]) => {
    if (readOnly) return
    const { ops } = deleteSelectedKeys(scene, ids)
    if (!ops.length) return
    setSelectedKeys(new Set())
    onKeyOps(ops, '删除关键帧')
  }
  const applyInterp = (ids: readonly string[], interp: KeyInterp) => {
    if (readOnly) return
    const { ops, skippedDiscrete } = setKeyInterp(scene, ids, interp)
    const notice = skippedDiscrete ? `已跳过 ${skippedDiscrete} 枚仅支持阶跃的关键帧` : undefined
    if (ops.length) onKeyOps(ops, '设置关键帧插值', notice)
    else if (notice) onNotify(notice)
    closeMenu()
  }

  const keyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.defaultPrevented || e.nativeEvent.isComposing || hasOpenDarkroomSelect()) return
    const target = e.target instanceof Element ? e.target : null
    const field = target?.closest('input, textarea, [contenteditable="true"]')
    const button = target?.closest('button, a, [role="button"], [role="combobox"], [role="menuitem"]')
    const consume = (action: () => void, repeat = false) => {
      e.preventDefault()
      e.stopPropagation()
      if (repeat || !e.repeat) action()
    }
    const { code } = e
    if (code === 'Escape') {
      if (keyMove || marquee) return consume(cancelMove)
      if (shotPress.current?.moved) return consume(() => { shotPress.current = null; setShotDrag(null) })
      if (menu) return consume(closeMenu)
      if (field) return
      if (playing) return consume(onStopPlay)
      if (selectedKeys.size) return consume(() => setSelectedKeys(new Set()))
      // Bubble to SceneEditor. Its keymap claims the event when it handles Escape.
      if (!e.repeat) {
        const native = e.nativeEvent
        queueMicrotask(() => { if (!native.defaultPrevented) onGlobalEscape() })
      }
      return
    }
    if (menu?.kind === 'interp' && /^Digit[1-5]$/.test(code) && !e.metaKey && !e.ctrlKey && !e.altKey) {
      return consume(() => applyInterp(menu.ids, interpOptions[Number(code.at(-1)) - 1][0]))
    }
    if (e.metaKey || e.ctrlKey) return
    if (keyMove && ['Space', 'Enter', 'KeyG'].includes(code)) return consume(() => commitMove(keyMove))
    if (keyMove && (code === 'ArrowLeft' || code === 'ArrowRight')) {
      return consume(() => {
        const nextDelta = Math.round(keyMoveDelta.current ?? preview?.delta ?? 0) + (code === 'ArrowLeft' ? -1 : 1)
        keyMoveDelta.current = nextDelta
        setKeyMove({ ...keyMove, delta: nextDelta })
      }, true)
    }
    // Native text editing in a menu stays available while the editor's shortcuts are blocked.
    if (blocksTimelineShortcut(!!keyMove, !!shotDrag || !!shotPress.current?.moved, !!menu, code)) {
      if (keyMove || !field) e.preventDefault()
      e.stopPropagation()
      return
    }
    if (field || button || menu || (e.altKey && code !== 'KeyA')) return
    switch (code) {
      case 'KeyG': return consume(() => startMove('move', selected))
      case 'KeyD':
        if (e.shiftKey) return consume(() => startMove('duplicate', selected))
        return
      case 'KeyX':
      case 'Delete': return consume(() => removeKeys(selected))
      case 'Backspace':
        if (mac) return consume(() => removeKeys(selected))
        return
      case 'KeyT': return consume(() => {
        if (readOnly || !selected.length) return
        const rect = track.current?.getBoundingClientRect()
        if (rect) setMenu({ kind: 'interp', ids: selected, x: rect.left + 8, y: rect.top })
      })
      case 'KeyA': return consume(() => setSelectedKeys(e.altKey ? new Set() : visibleKeys))
      case 'ArrowLeft':
      case 'ArrowRight': return consume(() => onFrame(clampFrame(frame + (code === 'ArrowLeft' ? -1 : 1))), true)
      // Keep playback and modal confirmation in the editor's keymap.
      case 'Space': return
    }
  }

  const openShotMenu = (kind: 'rename' | 'bind') => (marker: Marker, at: Point) => setMenu({ kind, marker, x: at.x, y: at.y })
  const barAnchor = (): Point => {
    const rect = bar.current?.getBoundingClientRect()
    return { x: (rect?.right ?? 260) - 232, y: rect?.bottom ?? 0 }
  }
  const cameraPicker = (marker: Marker, onChosen?: () => void) => {
    const bound = cameras.some((c) => c.id === marker.camera_object_id)
    return (
      <DarkroomSelect
        size="sm"
        ariaLabel={photograph?'标记机位':'分镜摄像机'}
        value={marker.camera_object_id}
        options={[
          ...(!marker.camera_object_id
            ? [{ value: '', label: '未绑定摄像机（需换绑）', disabled: true }]
            : !bound ? [{ value: marker.camera_object_id, label: '机位已删（需换绑）', disabled: true }] : []),
          ...cameras.map((c) => ({ value: c.id, label: c.name || '摄像机' })),
        ]}
        disabled={readOnly}
        onChange={(id) => {
          if (!id) return
          onBind(marker.id, id)
          onChosen?.()
        }}
      />
    )
  }
  const rangeFields = (
    <div className="cc-dope-range">
      <label>Start<FrameInput key={`start-${range.start}`} label="起始帧" frame={range.start} disabled={readOnly}
        onCommit={(start) => onRangeChange({ start: Math.min(start, range.end - 1), end: range.end })} /></label>
      <label>End<FrameInput key={`end-${range.end}`} label="结束帧" frame={range.end} disabled={readOnly}
        onCommit={(end) => onRangeChange({ start: range.start, end: Math.max(end, range.start + 1) })} /></label>
    </div>
  )
  const zoomPct = Math.max(0, Math.min(100, ((pxPerFrame - 2) / (48 - 2)) * 100))
  const zoomField = <input type="range" className="cc-dope-zoom" min={2} max={48} step={0.25} value={pxPerFrame} aria-label="时间轴缩放"
    style={{ '--pct': `${zoomPct}%` } as CSSProperties}
    onChange={(e) => {
      const rect = track.current?.getBoundingClientRect()
      if (rect) zoom(rect.left + rect.width / 2, e.currentTarget.valueAsNumber / pxPerFrame)
    }} />
  const collectReason = (marker: Marker) => {
    if (!cameras.some((c) => c.id === marker.camera_object_id)) return '请先为此分镜绑定摄像机'
    if (pendingDrafts.some((d) => d.frame === marker.frame)) return '请先记录第 ' + marker.frame + ' 帧的修改'
    return collect?.blocked
  }
  const collectItem = (marker: Marker): MenuItem[] => {
    if (!collect) return []
    const hint = collectReason(marker)
    return [{ label: photograph?'收藏此帧':'收藏分镜', disabled: !!hint, hint, run: () => collect.open(marker) }]
  }
  const overflow: MenuItem[] = [
    ...(!shotInline ? [
      { label: '跳首帧', run: () => onFrame(range.start) },
      { label: '上一关键帧', disabled: prevKey === null, run: () => prevKey !== null && onFrame(prevKey) },
      { label: '下一关键帧', disabled: nextKey === null, run: () => nextKey !== null && onFrame(nextKey) },
      'separator' as const,
      ...(current ? collectItem(current) : []),
      { label: photograph?'删除时间标记':'删除分镜', disabled: readOnly || !current, run: () => { if (current) onRemove(current.id); track.current?.focus() } },
      { label: photograph?'重命名时间标记':'重命名分镜', disabled: readOnly || !current, run: () => current && openShotMenu('rename')(current, barAnchor()) },
      { label: photograph?'标记机位':'分镜摄像机', disabled: readOnly || !current, run: () => current && openShotMenu('bind')(current, barAnchor()) },
      { label: photograph?'随时间标记切相机':'随分镜切相机', checked: followShotCamera, run: () => onFollowShotCameraChange(!followShotCamera) },
    ] : []),
    ...(!rangeInline ? [{ label: '设置播放区间', run: () => setMenu({ kind: 'range', ...barAnchor() }) }] : []),
    { label: '循环播放', checked: loop, run: () => onLoopChange(!loop) },
    { label: '时间轴缩放', run: () => setMenu({ kind: 'zoom', ...barAnchor() }) },
  ]
  const iconButton = (label: string, icon: ReactNode, action: () => void, disabled = false, pressed?: boolean) => (
    <button type="button" className="btn cc-dope-icon" aria-label={label} title={label} aria-pressed={pressed} onClick={action} disabled={disabled}>{icon}</button>
  )

  const menuItems = (): MenuItem[] => {
    if (menu?.kind === 'capture' && photograph) return [
      {label:'从当前帧拍摄分镜',disabled:readOnly||playing,run:()=>photograph.take(frame)},
      {label:'新建时间标记',disabled:readOnly||!cameras.length,run:()=>requestAddShot()},
    ]
    if (menu?.kind === 'shot') {
      const marker = markers.find((m) => m.id === menu.marker.id)
      if (!marker) return []
      return [
        { label: photograph ? '跳转到时间标记' : '跳转到此分镜', run: () => onShot(marker) },
        ...(photograph ? [{label:'建立独立分镜',disabled:readOnly||!marker.camera_object_id,run:()=>photograph.convert(marker)}]:[]),
        ...collectItem(marker),
        { label: photograph?'重命名时间标记':'重命名分镜', disabled: readOnly, run: () => openShotMenu('rename')(marker, menu) },
        { label: '换绑摄像机', disabled: readOnly, run: () => openShotMenu('bind')(marker, menu) },
        'separator',
        { label: photograph?'删除时间标记':'删除分镜', disabled: readOnly, run: () => onRemove(marker.id) },
      ]
    }
    if (menu?.kind !== 'keys') return []
    const { ids, channel } = menu
    if (channel?.path === relationPath && menu.keyFrame !== undefined) {
      const clicked = menu.keyFrame
      const affected = ids.length === 1 ? '关系键' : '选中的 ' + ids.length + ' 枚键'
      return [
        { label: '跳转到关系键 · 第 ' + clicked + ' 帧', run: () => onFrame(clicked) },
        { label: '复制' + affected, shortcut: 'Shift+D', disabled: readOnly, run: () => startMove('duplicate', ids) },
        { label: '删除' + affected, shortcut: 'X', disabled: readOnly, run: () => removeKeys(ids) },
      ]
    }
    return [
      ...interpOptions.map(([interp, label]) => ({ label, disabled: readOnly, run: () => applyInterp(ids, interp) })),
      'separator',
      { label: '复制关键帧', shortcut: 'Shift+D', disabled: readOnly, run: () => startMove('duplicate', ids) },
      { label: '删除关键帧', shortcut: 'X', disabled: readOnly, run: () => removeKeys(ids) },
      { label: '清除此通道动画', disabled: readOnly || !channel?.keys.length, run: () => channel && onClearChannel(channel.targetId, channel.path) },
    ]
  }

  const paintLane = (row: Lane) => {
    const relationKeys = row.channel?.path === relationPath
      ? scene.objects.find((o) => o.id === row.channel?.targetId)?.bone_links
      : undefined
    const links = relationKeys && new Map(relationKeys.map((key, i) => [
      key.frame, { label: relationLabel(key), end: relationKeys[i + 1]?.frame ?? Infinity },
    ]))
    const shown = [...row.byFrame].filter(([f]) => isVisible(f))
    const rowGhosts = new Map<number, { interp: KeyInterp; overwrite: 'none' | 'source' | 'unselected' }>()
    if (preview?.delta) {
      for (const key of row.keys) {
        const ghost = ghosts.get(key.id)
        if (!ghost || !isVisible(ghost.toFrame)) continue
        const overwrite = keyMove?.kind === 'duplicate' ? ghost.overwrites : 'none'
        if (!rowGhosts.has(ghost.toFrame) || overwrite !== 'none') {
          rowGhosts.set(ghost.toFrame, { interp: key.interp, overwrite })
        }
      }
    }
    return (
      <div key={row.id} className={`cc-dope-lane is-${row.kind}`} data-channel-key={row.channel?.key} {...rowActivity(row)}>
        {row.channel && row.keys.slice(0, -1).map((k, i) => {
          const next = row.keys[i + 1]
          if ((next.frame * pxPerFrame < scrollLeft) || (k.frame * pxPerFrame > scrollLeft + size.width)) return null
          return <span key={k.id} className={`cc-dope-segment${k.interp === 'constant' ? ' is-step' : ''}`}
            style={{ left: k.frame * pxPerFrame, width: (next.frame - k.frame) * pxPerFrame }} />
        })}
        {row.channel?.draftFrames.filter(isVisible).map((f) => <span key={f} className="cc-dope-draft-dot" title={`第 ${f} 帧 · 未记录修改`} style={{ left: f * pxPerFrame }} />)}
        {shown.map(([f, keys]) => {
          const ids = keys.map((key) => key.id)
          const interp = row.channel ? keys[0].interp : 'linear'
          const on = ids.every((id) => selectedKeys.has(id))
          const link = links?.get(f)
          const bindingText = link?.label
          const showBinding = link && (link.end - f) * pxPerFrame > 86
          return (
            <span key={f} role="option" aria-selected={on} aria-label={`${row.label}，第 ${f} 帧`}
              className={`cc-dope-key is-${interp}${on ? ' is-selected' : ''}`} title={`第 ${f} 帧 · ${row.label}${bindingText ? ' · ' + bindingText : ''}`}
              data-relation-label={showBinding ? bindingText : undefined}
              onDoubleClick={() => { if (link) onFrame(f) }}
              data-key-id={row.channel ? ids[0] : undefined} data-at-start={f === 0} data-interp={interp} data-selected={on} style={{ left: f * pxPerFrame }}
              onPointerDown={(e) => {
                if (e.button !== 0 || (keyMove && !keyMove.pointer)) return
                e.stopPropagation()
                track.current?.focus({ preventScroll: true })
                const next = e.shiftKey ? choose(ids, 'toggle') : on ? new Set(selected) : choose(ids, 'replace')
                lanePress.current = {
                  kind: 'key', ids: ids.some((id) => next.has(id)) ? [...next] : [],
                  clickIDs: on && !e.shiftKey ? ids : undefined,
                  x: e.clientX, origin: xAt(e.clientX) / pxPerFrame,
                }
                lanes.current?.setPointerCapture(e.pointerId)
              }}
              onContextMenu={(e) => {
                if (keyMove) return
                e.preventDefault()
                e.stopPropagation()
                const targets = on ? selected : [...choose(ids, 'replace')]
                setMenu({ kind: 'keys', ids: targets, channel: row.channel, keyFrame: f, x: e.clientX, y: e.clientY })
              }}
            />
          )
        })}
        {[...rowGhosts].map(([f, ghost]) => (
          <span key={f} aria-hidden="true" className={`cc-dope-key is-preview is-${row.channel ? ghost.interp : 'linear'}${ghost.overwrite !== 'none' ? ' is-overwrite' : ''}`}
            data-at-start={f === 0} data-overwrite={ghost.overwrite} style={{ left: f * pxPerFrame }} />
        ))}
      </div>
    )
  }

  return (
    <section className={`cc-scene-timeline is-${dopeMode}`} aria-label="时间线" tabIndex={-1} onKeyDown={keyDown}>
      <div className="cc-scene-timeline-bar" ref={bar}>
        <div className="cc-dope-mode" role="group" aria-label="时间线视图">
          <button type="button" className="btn" aria-pressed={summary} onClick={() => onDopeModeChange('summary')}>汇总</button>
          <button type="button" className="btn" aria-pressed={!summary} onClick={() => onDopeModeChange('dopesheet')}>摄影表</button>
        </div>
        {scope && (
          <div className="cc-shot-scope">
            <DarkroomSelect size="sm" ariaLabel="编辑范围" value={scope} disabled={readOnly || playing}
              options={[{ value: 'shot', label: '当前分镜' }, { value: 'interval', label: '当前区间' }, { value: 'scene', label: '场景常规' }]}
              title={scopeHint[scope]}
              onChange={(value) => {
                if (value === 'shot' || value === 'interval' || value === 'scene') changeScope?.(value)
              }} />
          </div>
        )}
        {scope && scope !== 'scene' ? <span className="cc-shot-keys" title="修改可动画属性时自动保存关键帧">自动记录</span>
          : <label className="cc-scene-timeline-auto" data-active={autoKey || undefined} title="自动关键帧（改值自动打帧）">
          <input type="checkbox" checked={autoKey} onChange={(e) => onAutoKey(e.target.checked)} />
          <span className="cc-dope-rec-dot" aria-hidden="true" />
          <span>自动关键帧</span>
        </label>}
        {onInsertKey && (
          <button
            type="button"
            className="btn cc-dope-insert-key"
            disabled={readOnly || !!insertKeyReason}
            title={insertKeyReason ?? '插入关键帧（I）'}
            onClick={onInsertKey}
          >
            插入关键帧
          </button>
        )}
        <div className="cc-dope-transport">
          {shotInline && iconButton('跳首帧', <ChevronsLeft size={14} />, () => onFrame(range.start))}
          {iconButton(photograph?'上一个时间标记':'上一分镜', <SkipBack size={14} />, () => prevShot && onShot(prevShot), !prevShot)}
          {shotInline && iconButton('上一关键帧', <ChevronLeft size={14} />, () => prevKey !== null && onFrame(prevKey), prevKey === null)}
          <PlaybackButton playing={playing} onToggle={onTogglePlay} />
          {shotInline && iconButton('下一关键帧', <ChevronRight size={14} />, () => nextKey !== null && onFrame(nextKey), nextKey === null)}
          {iconButton(photograph?'下一个时间标记':'下一分镜', <SkipForward size={14} />, () => nextShot && onShot(nextShot), !nextShot)}
        </div>
        <span className="cc-scene-timeline-frame">
          {editingFrame ? <FrameInput autoFocus label="当前帧号" frame={frame} onCommit={onFrame} onDone={() => {
            setEditingFrame(false)
            track.current?.focus({ preventScroll: true })
          }} /> : <button type="button" className="btn" onClick={() => { if (playing) onStopPlay(); setEditingFrame(true) }}>第 {frame} 帧</button>}
        </span>
        <button
          className="btn cc-dope-add-shot"
          type="button"
          disabled={readOnly}
          data-refused={shotRefusedAttr}
          title={photograph ? '从当前帧拍摄分镜' : cameras.length ? '在当前帧新建分镜' : '场景里还没有摄像机，请先添加摄像机再创建分镜'}
          onClick={() => photograph ? photograph.take(frame) : requestAddShot()}
        >
          {photograph?.label ?? '新建分镜'}
        </button>
        {photograph?.frame!==undefined && <button className="btn sa-frame" type="button" onClick={()=>onFrame(photograph.frame!)}>取景帧 {photograph.frame}</button>}
        {shotInline && (
          <div className="cc-dope-shot-controls">
            {markersAtFrame.length > 1 && current && (
              <DarkroomSelect
                size="sm"
                ariaLabel={photograph?'当前帧时间标记':'当前帧分镜'}
                value={current.id}
                options={markersAtFrame.map((m) => {
                  const cam = cameras.find((c) => c.id === m.camera_object_id)
                  return { value: m.id, label: `${shotTitle(markers, m.id)} · ${cam ? (cam.name || '摄像机') : '机位已删'}` }
                })}
                onChange={(id) => {
                  const target = markersAtFrame.find((m) => m.id === id)
                  if (target) onShot(target)
                }}
              />
            )}
            {iconButton(photograph?'删除时间标记':'删除分镜', <Trash2 size={13} />, () => { if (current) onRemove(current.id); track.current?.focus() }, readOnly || !current)}
            {current && <ShotName key={`${current.id}:${current.name}`} marker={current} title={shotTitle(markers, current.id)} readOnly={readOnly} onRename={onRename} />}
            {current && cameraPicker(current)}
          </div>
        )}
        {shotInline && iconButton(photograph?'随时间标记切相机':'随分镜切相机', <Video size={14} />, () => onFollowShotCameraChange(!followShotCamera), false, followShotCamera)}
        {rangeInline && rangeFields}
        {wide ? (
          <>
            {iconButton('循环播放', <Repeat size={14} />, () => onLoopChange(!loop), false, loop)}
            {zoomField}
          </>
        ) : <OverflowMenu label="更多时间线操作" items={overflow} />}
      </div>
      <div
        ref={body} className="cc-scene-dope-body"
        onPointerMove={(e) => {
          pointer.current = e.clientX
          if (pan.current && lanes.current) {
            lanes.current.scrollLeft = pan.current.left + pan.current.x - e.clientX
            lanes.current.scrollTop = pan.current.top + pan.current.y - e.clientY
          }
          if (keyMove && !keyMove.pointer) {
            const delta = xAt(e.clientX) / pxPerFrame - keyMove.origin
            keyMoveDelta.current = delta
            setKeyMove({ ...keyMove, delta })
          }
        }}
        onPointerDownCapture={(e) => {
          if (keyMove && !keyMove.pointer && e.button === 0) {
            e.preventDefault()
            e.stopPropagation()
            commitMove(keyMove, xAt(e.clientX) / pxPerFrame - keyMove.origin)
            return
          }
          if (e.button !== 1 || !lanes.current) return
          e.preventDefault()
          e.stopPropagation()
          pan.current = { x: e.clientX, y: e.clientY, left: lanes.current.scrollLeft, top: lanes.current.scrollTop }
          e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onPointerUp={() => { pan.current = null }}
        onPointerCancel={() => { pan.current = null }}
        onContextMenu={(e)=>{
          if(!photograph||e.defaultPrevented)return
          e.preventDefault()
          e.stopPropagation()
          setMenu({kind:'capture',x:e.clientX,y:e.clientY})
        }}
        onContextMenuCapture={(e) => {
          if (!keyMove && !marquee) return
          e.preventDefault()
          e.stopPropagation()
          cancelMove()
        }}
      >
        {!summary && (
          <div className="cc-scene-dope-tree">
            <div className="cc-dope-tree-header">
              <button type="button" className="btn" aria-pressed={selectedOnly} onClick={() => setSelectedOnly(!selectedOnly)}>仅看选中</button>
              <span className="cc-dope-search">
                <input ref={search} type="search" aria-label="搜索通道" placeholder="筛选通道…" value={query} onChange={(e) => setQuery(e.target.value)} />
                {query && iconButton('清除通道搜索', <X size={12} />, () => {
                  setQuery('')
                  search.current?.focus()
                })}
              </span>
              {iconButton(groupIDs.every((id) => collapsed.has(id)) ? '展开全部通道' : '折叠全部通道',
                groupIDs.every((id) => collapsed.has(id)) ? <ChevronsUpDown size={13} /> : <ChevronsDownUp size={13} />,
                () => setCollapsed(groupIDs.every((id) => collapsed.has(id)) ? new Set() : new Set(groupIDs)), !groupIDs.length)}
            </div>
            <div className="cc-dope-tree-scroll" ref={treeScroll} style={{ maxHeight: size.height || undefined }}
              onScroll={(e) => {
                const viewport = lanes.current
                if (viewport && viewport.scrollTop !== e.currentTarget.scrollTop) viewport.scrollTop = e.currentTarget.scrollTop
              }}>
              {rows.map((row) => {
                const channel = row.channel
                const muted = !!channel && mutedChannels.has(channel.key)
                const isClosed = collapsed.has(row.id)
                const GroupIcon = row.kind === 'scene' ? Globe : row.kind === 'pose' ? PersonStanding : Box
                return (
                  <div key={row.id} className={`cc-dope-tree-row is-${row.kind}${muted ? ' is-muted' : ''}`} style={{ paddingLeft: 6 + row.depth * 14 }} {...rowActivity(row)}>
                    {channel ? (
                      <>
                        <Circle size={8} aria-hidden="true" />
                        <span title={row.label}>{row.label}</span>
                        {channel.path===relationPath?<small title="双击跳转 · 右键编辑关系键">{row.keys.length} 枚</small>:<>{iconButton(`静音 ${row.label}`, muted ? <EyeOff size={13} /> : <Eye size={13} />, () => onToggleMute(channel.key), false, muted)}
                        {iconButton(`清除 ${row.label} 动画`, <Trash2 size={12} />, () => onClearChannel(channel.targetId, channel.path), readOnly || !channel.keys.length)}</>}
                      </>
                    ) : row.kind === 'summary' ? (
                      <><span>汇总</span><small>{row.keys.length} 枚</small></>
                    ) : (
                      <button type="button" className="cc-dope-group" aria-expanded={!isClosed} onClick={() => {
                        const next = new Set(collapsed)
                        if (isClosed) next.delete(row.id)
                        else next.add(row.id)
                        setCollapsed(next)
                      }}>
                        {isClosed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}<GroupIcon size={13} /><span title={row.label}>{row.label}</span>
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        )}
        <div className="cc-scene-dope-right">
          <div
            ref={track} className="cc-scene-timeline-track" role="slider" aria-label="当前帧" aria-valuemin={0}
            aria-valuemax={MAX_TIMELINE_FRAME} aria-valuenow={frame} tabIndex={0}
            onPointerDown={(e) => {
              if (e.button !== 0) return
              e.currentTarget.focus({ preventScroll: true })
              e.currentTarget.setPointerCapture(e.pointerId)
              onFrame(scrubFrameAt(e.clientX))
            }}
            onPointerMove={(e) => { if (e.target === e.currentTarget && e.currentTarget.hasPointerCapture(e.pointerId)) onFrame(scrubFrameAt(e.clientX)) }}
          >
            <div className="cc-dope-ruler-content" style={{ width: canvasWidth, left: -scrollLeft }}>
              <span className="cc-dope-range-band" style={{ left: range.start * pxPerFrame, width: (range.end - range.start) * pxPerFrame }} />
              {ticks.minor.map((f) => <span key={f} className="cc-scene-timeline-tick is-minor" style={{ left: f * pxPerFrame }} />)}
              {ticks.major.map((f) => <span key={f} className="cc-scene-timeline-tick" style={{ left: f * pxPerFrame }}>{f}</span>)}
              <div className="cc-dope-shot-row" data-agent-highlighted={highlightedUnits?.has('timeline') || undefined}
                data-focus-target={focus?.id === 'timeline' || undefined}
                data-focus-flash={focus?.id === 'timeline' && focus.seq === flash || undefined}>
                {markerGroups.map((group) => {
                  if (group.markers.length === 1) {
                    const m = group.markers[0]
                    const f = shotDrag?.id === m.id ? shotDrag.frame : m.frame
                    const camera = cameras.find((c) => c.id === m.camera_object_id)
                    const title = shotTitle(markers, m.id)
                    return (
                      <button key={m.id} type="button" className="cc-scene-timeline-shot" style={{ left: f * pxPerFrame }}
                        data-shot-id={m.id} data-at-start={f === 0} data-unbound={!camera}
                        aria-pressed={resolvedMarkerID === m.id}
                        aria-haspopup="menu"
                        title={`${title} · 第 ${f} 帧 · ${camera ? (camera.name || '摄像机') : '机位已删，需换绑'}${collect ? ' · 右键收藏或编辑' : ''} · 拖动只移动取景标记`}
                        aria-description={camera?.name || (camera ? '已绑定摄像机' : '机位已删，需换绑')}
                        onClick={(e) => { if (e.detail === 0) onShot(m) }}
                        onPointerDown={(e) => {
                          if (e.button !== 0) return
                          e.stopPropagation()
                          shotPress.current = { x: e.clientX, moved: false }
                          e.currentTarget.setPointerCapture(e.pointerId)
                        }}
                        onPointerMove={(e) => {
                          const press = shotPress.current
                          if (!press || readOnly || (!press.moved && Math.abs(press.x - e.clientX) < dragSlop)) return
                          press.moved = true
                          setShotDrag({ id: m.id, frame: shotFrameAt(m, e.clientX, press.x) })
                        }}
                        onPointerUp={(e) => {
                          if (e.button !== 0) return
                          const press = shotPress.current
                          shotPress.current = null
                          setShotDrag(null)
                          if (!press) return
                          if (!press.moved) onShot(m)
                          else {
                            const dest = shotFrameAt(m, e.clientX, press.x)
                            if (dest !== m.frame) onMove(m.id, dest)
                          }
                        }}
                        onPointerCancel={() => { shotPress.current = null; setShotDrag(null) }}
                        onContextMenu={(e) => {
                          e.preventDefault()
                          e.stopPropagation()
                          setMenu({ kind: 'shot', marker: m, x: e.clientX, y: e.clientY })
                        }}>{shotDrag?.id===m.id ? `只移动标记 · ${f} 帧` : title}</button>
                    )
                  }
                  const first = group.markers[0]
                  const firstTitle = shotTitle(markers, first.id)
                  const count = group.markers.length
                  const activeInGroup = group.markers.some((m) => m.id === resolvedMarkerID)
                  const hasBroken = group.markers.some((m) => !cameras.some((c) => c.id === m.camera_object_id))
                  const openHere = menu?.kind === 'shotGroup' && menu.frame === group.frame
                  return (
                    <button key={`group:${group.frame}`} type="button" className="cc-scene-timeline-shot is-group"
                      style={{ left: group.frame * pxPerFrame }}
                      data-group-frame={group.frame} data-group-count={count}
                      data-at-start={group.frame === 0} data-unbound={hasBroken || undefined}
                      aria-pressed={activeInGroup} aria-expanded={openHere} aria-haspopup="dialog"
                      title={`第 ${group.frame} 帧 · ${count} 个${photograph?'时间标记':'分镜'} · ${group.markers.map((m) => shotTitle(markers, m.id)).join('、')}`}
                      onPointerDown={(e) => { if (e.button === 0) e.stopPropagation() }}
                      onContextMenu={(e) => {
                        e.preventDefault()
                        e.stopPropagation()
                        setMenu({ kind: 'shotGroup', frame: group.frame, x: e.clientX, y: e.clientY })
                      }}
                      onClick={(e) => {
                        e.stopPropagation()
                        const rect = e.currentTarget.getBoundingClientRect()
                        setMenu((prev) => prev?.kind === 'shotGroup' && prev.frame === group.frame
                          ? null
                          : { kind: 'shotGroup', frame: group.frame, x: rect.left, y: rect.top })
                      }}>
                      <span className="cc-shot-label">{firstTitle}</span>
                      <span className="cc-shot-count">+{count - 1}</span>
                    </button>
                  )
                })}
              </div>
              <span className="cc-scene-timeline-head" aria-hidden="true" style={{ left: frame * pxPerFrame }}><b>{frame}</b></span>
            </div>
          </div>
          <div
            ref={lanes} className="cc-scene-dope-lanes" role="listbox" aria-label="关键帧轨道" aria-multiselectable="true"
            onScroll={(e) => {
              const viewport = e.currentTarget
              setScrollLeft(viewport.scrollLeft)
              if (treeScroll.current && treeScroll.current.scrollTop !== viewport.scrollTop) treeScroll.current.scrollTop = viewport.scrollTop
            }}
            onPointerDown={(e) => {
              if (e.button !== 0) return
              const rect = e.currentTarget.getBoundingClientRect()
              if (e.clientX >= rect.left + e.currentTarget.clientWidth || e.clientY >= rect.top + e.currentTarget.clientHeight) return
              track.current?.focus({ preventScroll: true })
              lanePress.current = { kind: 'box', from: pointAt(e), mode: e.metaKey || e.ctrlKey ? 'subtract' : e.shiftKey ? 'add' : 'replace' }
              e.currentTarget.setPointerCapture(e.pointerId)
            }}
            onPointerMove={(e) => {
              const press = lanePress.current
              if (!press) return
              if (press.kind === 'box') {
                const point = pointAt(e)
                if (!marquee && Math.hypot(point.x - press.from.x, point.y - press.from.y) < dragSlop) return
                setMarquee({ x0: press.from.x, y0: press.from.y, x1: point.x, y1: point.y })
              } else if (!readOnly && press.ids.length && (keyMove || Math.abs(e.clientX - press.x) >= dragSlop)) {
                setKeyMove({ kind: 'move', ids: press.ids, origin: press.origin, delta: xAt(e.clientX) / pxPerFrame - press.origin, pointer: true })
              }
            }}
            onPointerUp={(e) => {
              if (e.button !== 0) return
              const press = lanePress.current
              lanePress.current = null
              if (keyMove?.pointer) commitMove(keyMove, xAt(e.clientX) / pxPerFrame - keyMove.origin)
              else if (press?.kind === 'key' && press.clickIDs) choose(press.clickIDs, 'replace')
              if (press?.kind !== 'box') return
              const { x, y } = pointAt(e)
              const hits = marquee ? hitTestMarquee(rows.flatMap((row, i) => row.keys.map((key) =>
                ({ keyId: key.id, x: key.frame * pxPerFrame, y: (i + 0.5) * rowHeight }))),
              { x0: press.from.x, y0: press.from.y, x1: x, y1: y }) : []
              choose([...new Set(hits)], press.mode)
              setMarquee(null)
            }}
            onPointerCancel={cancelMove}
          >
            <div className="cc-dope-lane-canvas" style={{ width: canvasWidth }}>
              {rows.map(paintLane)}
              <i className="cc-dope-lane-head" style={{ left: frame * pxPerFrame }} aria-hidden="true" />
              {marquee && <div className="cc-dope-marquee" style={{
                left: Math.min(marquee.x0, marquee.x1), top: Math.min(marquee.y0, marquee.y1),
                width: Math.abs(marquee.x1 - marquee.x0), height: Math.abs(marquee.y1 - marquee.y0),
              }} />}
            </div>
          </div>
          {keyMove && preview && (
            <div className="cc-dope-drag-hint" role="status">
              {keyMove.kind === 'duplicate' ? '复制 ' : '移动 '}{signedFrames(preview.delta)}
              {keyMove.kind === 'duplicate' && preview.overwriteCount > 0 && `（将覆盖 ${preview.overwriteCount} 枚已有关键帧）`}
              {' · Enter/单击确认，Esc/右键取消'}
            </div>
          )}
        </div>
      </div>
      {!playing && pendingDrafts.length > 0 && (() => {
        const hereGroups = pendingDrafts.filter((g) => g.frame === frame)
        const hereCount = hereGroups.reduce((count, group) => count + group.entries.length, 0)
        const others = pendingDrafts.filter((g) => g.frame !== frame)
        const otherFrames = new Set(others.map((g) => g.frame)).size
        const totalItems = pendingDrafts.reduce((n, g) => n + g.entries.length, 0)
        const blocked = (groups: readonly PendingDraftGroup[]) =>
          readOnly ? '当前无法记录关键帧'
            : savingDrafts ? '正在保存关键帧，请稍候'
              : groups.some((g) => g.entries.some((e) => e.review)) ? '灯型已变更，请前往对应帧重新设置强度'
                : undefined
        if (hereCount) {
          const reason = blocked(hereGroups)
          return (
            <div className="cc-dope-draft-banner" role="status">
              <TriangleAlert size={13} aria-hidden="true" />
              <span>
                第 {frame} 帧有 {hereCount} 项修改未写入关键帧（点「记录本帧」落盘，或按 {mac ? '⌘Z' : 'Ctrl+Z'} 撤销）
                {otherFrames > 0 ? ` · 另有 ${otherFrames} 帧暂存` : ''}
              </span>
              <span className="cc-dope-draft-banner-actions">
                <button type="button" className="btn cc-dope-draft-commit" disabled={!!reason || !onCommitCurrentFrame}
                  title={reason ?? '将当前帧修改写入关键帧'} onClick={onCommitCurrentFrame}>记录本帧</button>
                <button type="button" className="btn" disabled={readOnly || !onDiscardCurrentFrame}
                  onClick={() => onDiscardCurrentFrame?.(hereGroups.map((group) => group.bucketKey), frame)}>放弃本帧</button>
              </span>
            </div>
          )
        }
        const reason = blocked(pendingDrafts)
        const first = others[0]
        return (
          <div className="cc-dope-draft-banner" role="status">
            <TriangleAlert size={13} aria-hidden="true" />
            <span>另有 {otherFrames} 帧（共 {totalItems} 项）修改未写入关键帧</span>
            <span className="cc-dope-draft-banner-actions">
              {first && (
                <button type="button" className="btn" disabled={!onJumpDraftFrame}
                  onClick={() => onJumpDraftFrame?.(first.frame, first.bucketKey)}>前往第 {first.frame} 帧</button>
              )}
              <button type="button" className="btn cc-dope-draft-commit" disabled={!!reason || !onCommitAllDrafts}
                title={reason} onClick={onCommitAllDrafts}>记录暂存</button>
              <button type="button" className="btn" disabled={readOnly || !onDiscardAllDrafts}
                onClick={onDiscardAllDrafts}>放弃暂存</button>
            </span>
          </div>
        )
      })()}
      {(menu?.kind === 'shot' || menu?.kind === 'keys' || menu?.kind === 'capture') && <ContextMenu x={menu.x} y={menu.y} items={menuItems()} onClose={closeMenu} />}
      {menu && menu.kind !== 'shot' && menu.kind !== 'keys' && menu.kind !== 'capture' && (
        <div ref={popup} className={`cc-scene-menu cc-dope-popup${menu.kind === 'shotGroup' ? ' cc-dope-shot-group' : ''}`} tabIndex={-1}
          role={menu.kind === 'interp' ? 'menu' : 'dialog'}
          aria-label={menu.kind === 'interp' ? '关键帧插值' : menu.kind === 'range' ? '播放区间' : menu.kind === 'zoom' ? '时间轴缩放' : menu.kind === 'rename' ? (photograph?'重命名时间标记':'重命名分镜') : menu.kind === 'shotGroup' ? `第 ${menu.frame} 帧${photograph?'时间标记':'分镜'}` : '换绑摄像机'}
          style={menu.kind === 'shotGroup' ? {
            left: Math.max(8, Math.min(menu.x, window.innerWidth - 384)),
            ...(menu.y > 260
              ? { bottom: Math.max(8, window.innerHeight - menu.y + 6) }
              : { top: Math.max(8, menu.y + 24) }),
          } : {
            left: Math.max(8, Math.min(menu.x, window.innerWidth - 244)),
            top: Math.max(8, Math.min(menu.y, window.innerHeight - (menu.kind === 'interp' ? 168 : 56))),
          }}>
          {menu.kind === 'interp' && interpOptions.map(([interp, label], i) => (
            <button key={interp} type="button" role="menuitem" onClick={() => applyInterp(menu.ids, interp)}>{label}<kbd>{i + 1}</kbd></button>
          ))}
          {menu.kind === 'range' && rangeFields}
          {menu.kind === 'zoom' && zoomField}
          {menu.kind === 'bind' && cameraPicker(menu.marker, closeMenu)}
          {menu.kind === 'rename' && <ShotName key={menu.marker.id} marker={menu.marker} title={shotTitle(markers, menu.marker.id)} readOnly={readOnly}
            autoFocus onRename={onRename} onDone={closeMenu} />}
          {menu.kind === 'shotGroup' && (() => {
            const groupMarkers = markers.filter((m) => m.frame === menu.frame)
            return (
              <>
                <header className="cc-shot-group-header">
                  <strong>第 {menu.frame} 帧 · {groupMarkers.length} 个{photograph?'时间标记':'分镜'}</strong>
                  {iconButton('关闭分镜浮层', <X size={12} />, closeMenu)}
                </header>
                <div className="cc-shot-group-list">
                  {groupMarkers.map((m) => {
                    const title = shotTitle(markers, m.id)
                    const cam = cameras.find((c) => c.id === m.camera_object_id)
                    const active = resolvedMarkerID === m.id
                    return (
                      <div key={m.id} className="cc-shot-group-row" data-shot-id={m.id} data-active={active || undefined} data-broken={!cam || undefined}
                        onContextMenu={(e) => {
                          if ((e.target as HTMLElement).closest('input')) return
                          e.preventDefault()
                          e.stopPropagation()
                          setMenu({ kind: 'shot', marker: m, x: e.clientX, y: e.clientY })
                        }}>
                        <div className="cc-shot-group-top">
                          <button type="button" className="btn cc-shot-group-select" aria-current={active || undefined} onClick={() => onShot(m)}>
                            <span>{title}</span>
                            <small className={`cc-shot-group-cam${!cam ? ' is-broken' : ''}`}>
                              {cam ? (cam.name || '摄像机') : '机位已删'}
                            </small>
                          </button>
                          {collect && (
                            <button type="button" className="btn cc-dope-icon" aria-label={`收藏分镜 ${title}`}
                              disabled={!!collectReason(m)} title={collectReason(m) ?? '收藏分镜'}
                              onClick={() => { closeMenu(); collect.open(m) }}><Bookmark size={13} /></button>
                          )}
                          {iconButton(`删除 ${title}`, <Trash2 size={12} />, () => onRemove(m.id), readOnly)}
                        </div>
                        <div className="cc-shot-group-controls">
                          <ShotName key={`${m.id}:${m.name}`} marker={m} title={title} readOnly={readOnly} onRename={onRename} />
                          {cameraPicker(m)}
                          <label className="cc-shot-group-frame">
                            <span>帧</span>
                            <FrameInput key={`${m.id}:frame:${m.frame}`} label={`${title} 帧号`} frame={m.frame} disabled={readOnly}
                              onCommit={(dest) => onMove(m.id, dest)} />
                          </label>
                        </div>
                      </div>
                    )
                  })}
                </div>
                <footer className="cc-shot-group-footer">
                  <button
                    type="button"
                    className="btn cc-dope-add-shot"
                    disabled={readOnly}
                    data-refused={shotRefusedAttr}
                    title={cameras.length ? '在此帧新建分镜' : '场景里还没有摄像机，请先添加摄像机再创建分镜'}
                    onClick={() => requestAddShot(menu.frame)}
                  >
                    {photograph ? '在此帧新建时间标记' : '在此帧新建分镜'}
                  </button>
                </footer>
              </>
            )
          })()}
        </div>
      )}
    </section>
  )
}
