import { address, sceneKey } from '../../creative-scene/shots/address.ts'
import { useCallback, useContext, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { ChevronDown, ChevronUp, X } from 'lucide-react'
import { useStore } from 'zustand'
import { sceneContext } from '../../creative-scene/context.ts'
import { sceneAgentBridge } from '../../creative-scene/agentBridge.ts'
import {
  commandScene,
  readRunChanges,
  type RestoreBatch,
  type RunChanges,
} from '../../creative-scene/api.ts'
import { blockTask, text, type AgentBlock } from './agentBlocks.ts'
import { AgentTurnContext, useAgentRuns } from './agentRuns.ts'
import { notifyCanvasInvalidate, onCanvasInvalidate } from './canvasEvents.ts'
import {
  blockedText,
  changeLabels,
  documentOf,
  extractRunEvidence,
  finishedDetail,
  getRestoredRevisions,
  outcomeText,
  recordRestoredRevisions,
  resolveEntryLocation,
  restorePayload,
  restoreScopeInfo,
  sceneWriteTools,
  screenshotRevision,
  submitBatches,
  subscribeRestoredRevisions,
  type Detail,
} from './agentScene.ts'
import { mediaTicket } from './media.ts'

// A render_view screenshot under its tool row. Screenshots stay staged and
// have a 1024 long side, under the display rendition's threshold: the
// original is what there is to show.
export function SceneShot({ block }: { block: AgentBlock }) {
  return <ObservationShot block={block} />
}

export function ObservationShot({ block, revision, title = '截图' }: { block?: AgentBlock; revision?: string; title?: string }) {
  const [url, setURL] = useState<string | null>(null)
  const [missing, setMissing] = useState(false)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    let live = true
    const source = block ? finishedDetail(block).then(screenshotRevision) : Promise.resolve(revision)
    source
      .then(id => {
        if (!id) throw new Error('没有截图')
        return mediaTicket(id, 'original', 'display')
      })
      .then(
        (ticket) => live && setURL(ticket.url),
        () => live && setMissing(true),
      )
    return () => {
      live = false
    }
  }, [block, revision])
  useEffect(() => {
    if (!open) return
    const close = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [open])
  if (missing) return <p className="cc-agent-peek">{title}已不可用</p>
  if (!url) return null
  return (
    <>
      <button
        type="button"
        className="cc-agent-shot"
        aria-label={'查看' + title}
        onClick={() => setOpen(true)}
      >
        <img src={url} alt={'助手的' + title} onError={() => setMissing(true)} />
      </button>
      {open && (
        <div
          className="cc-agent-shot-view"
          role="dialog"
          aria-label={title}
          onClick={() => setOpen(false)}
        >
          <img src={url} alt={'助手的' + title} />
          <button
            type="button"
            aria-label="关闭"
            onClick={() => setOpen(false)}
          >
            <X size={18} />
          </button>
        </div>
      )}
    </>
  )
}

// What a finished run changed in each scene it wrote, with 「恢复这一处」
// and 「撤销本轮」. The scenes come from the write tools' arguments.
export function SceneRunChanges({
  runID,
  blocks,
}: {
  runID: string
  blocks: readonly AgentBlock[]
}) {
  const writes = blocks.filter(
    (b) =>
      b.type === 'tool' &&
      b.state !== 'running' &&
      sceneWriteTools.has(text(b.payload.tool_key)),
  )
  const taskVersion = writes.map((block) => {
    const task = blockTask(block)
    return `${block.id}:${block.state}:${task?.state ?? ''}:${task?.revision ?? ''}`
  }).join(',')
  const [discovery, setDiscovery] = useState<{
    runID: string
    taskVersion: string
    documents: string[]
    details: Map<string, Detail>
    failed: boolean
  } | null>(null)
  const [retry, setRetry] = useState(0)
  const retryDetails = useCallback(() => setRetry((count) => count + 1), [])
  useEffect(() => {
    let live = true
    void Promise.allSettled(writes.map((b) => finishedDetail(b))).then(
      (results) => {
        if (!live) return
        const details = new Map<string, Detail>()
        const documents = new Set<string>()
        results.forEach((result, index) => {
          if (result.status !== 'fulfilled') return
          details.set(writes[index].id, result.value)
          const id = documentOf(result.value)
          if (id) documents.add(id)
        })
        setDiscovery((prior) => ({
          runID,
          taskVersion,
          documents: [...new Set([...(prior?.runID === runID ? prior.documents : []), ...documents])],
          details,
          failed: results.some((result) => result.status === 'rejected'),
        }))
      },
    )
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- taskVersion stands for the write blocks
  }, [runID, taskVersion, retry])
  const failed = discovery?.runID === runID && discovery.failed
  useEffect(() => {
    if (!failed) return
    const onVisible = () => { if (!document.hidden) retryDetails() }
    const unsubscribe = onCanvasInvalidate(retryDetails)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      unsubscribe()
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [failed, retryDetails])
  const documents = discovery?.runID === runID ? discovery.documents : []
  const detailsByBlockID = discovery?.runID === runID && discovery.taskVersion === taskVersion
    ? discovery.details : noDetails
  return (
    <>
      {documents.map((id) => (
        <SceneChangeList key={`${runID}:${id}`} runID={runID} documentID={id}
          writes={writes} detailsByBlockID={detailsByBlockID} taskVersion={taskVersion}
          retryDetails={failed ? retryDetails : undefined} />
      ))}
      {failed && !documents.length && (
        <button type="button" className="cc-agent-fold" onClick={retryDetails}>重试读取场景改动</button>
      )}
    </>
  )
}

const sceneChangePreviewLimit = 5
const noDetails = new Map<string, Detail>()
const noMarkers = [] as const
const refreshMs = 500
const openBridge = (documentID: string) => {
  const bridge = sceneAgentBridge.getState()
  return bridge?.documentID === documentID ? bridge : null
}

function SceneChangeList({
  runID,
  documentID,
  writes,
  detailsByBlockID,
  taskVersion,
  retryDetails, shotName,
}: {
  runID: string
  documentID: string
  writes: readonly AgentBlock[]
  detailsByBlockID: ReadonlyMap<string, Detail>
  taskVersion: string
  retryDetails?: () => void
  shotName?: string
}) {
  const { canvas, account } = useContext(AgentTurnContext)
  const rootID=address(documentID).id
  const listID = useId()
  const [changes, setChanges] = useState<RunChanges | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const restored = useSyncExternalStore(subscribeRestoredRevisions,
    useCallback(() => getRestoredRevisions(documentID, runID), [documentID, runID]))
  const studio = useStore(sceneContext, (s) => s?.documentID === documentID && !!s.studio)
  const isOpen = useStore(sceneAgentBridge, (bridge) => bridge?.documentID === documentID)
  const revision = useStore(sceneAgentBridge, (bridge) => bridge?.documentID === documentID ? bridge.revision : null)
  const markers = useStore(sceneAgentBridge, (bridge) => bridge?.documentID === documentID ? bridge.markers : noMarkers)
  const compareActive = useStore(sceneAgentBridge, (bridge) => bridge?.documentID === documentID && bridge.compare?.runID === runID)
  const compareLoading = useStore(sceneAgentBridge, (bridge) => bridge?.documentID === documentID && bridge.compareLoading === runID)
  const refresh = useRef({
    mounted: false, busy: false, inFlight: null as AbortController | null,
    pendingReload: false, pendingForce: false, generation: 0, lastLoadedRev: null as string | null,
    selfInvalidating: false, lastStarted: -Infinity, timer: undefined as number | undefined,
    writtenRevision: null as string | null,
  })
  const load = useCallback(
    async function reload(force = false, immediate = force): Promise<boolean> {
      const state = refresh.current
      if (!state.mounted) return false
      if (state.inFlight || state.busy) {
        state.pendingReload = true
        state.pendingForce ||= force
        return false
      }
      force ||= state.pendingForce
      state.pendingReload = false
      state.pendingForce = false
      if (state.timer !== undefined) window.clearTimeout(state.timer)
      state.timer = undefined
      const revision = openBridge(documentID)?.revision ?? null
      if (!force && revision !== null && revision === state.lastLoadedRev) return false
      const wait = state.lastStarted + refreshMs - performance.now()
      if (!immediate && wait > 0) {
        state.timer = window.setTimeout(() => void reload(force), wait)
        state.pendingForce = force
        return false
      }
      const controller = new AbortController()
      const generation = ++state.generation
      const written = state.writtenRevision
      const loadedRev = written && (!revision || BigInt(written) > BigInt(revision)) ? written : revision
      state.inFlight = controller
      state.lastStarted = performance.now()
      try {
        const next = await readRunChanges(documentID, runID, controller.signal)
        if (generation !== state.generation || controller.signal.aborted) return false
        state.lastLoadedRev = loadedRev
        setChanges(next)
        setFailed(false)
        return true
      } catch {
        if (generation === state.generation && !controller.signal.aborted) {
          state.lastLoadedRev = null
          setFailed(true)
        }
        return false
      } finally {
        if (state.inFlight === controller) {
          state.inFlight = null
          if (state.pendingReload) void reload(state.pendingForce, false)
        }
      }
    },
    [documentID, runID],
  )
  useEffect(() => {
    const state = refresh.current
    state.mounted = true
    void load(true)
    const unsubscribe = onCanvasInvalidate(() => {
      // The scene bridge may still be catching up to a remote write.
      if (!state.selfInvalidating) void load(state.inFlight !== null, false)
    })
    const onVisible = () => { if (!document.hidden) void load() }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      unsubscribe()
      document.removeEventListener('visibilitychange', onVisible)
      state.mounted = false
      state.generation++
      state.inFlight?.abort()
      state.inFlight = null
      state.pendingReload = false
      state.pendingForce = false
      if (state.timer !== undefined) window.clearTimeout(state.timer)
      state.timer = undefined
    }
  }, [load])
  const lastTaskVersion = useRef(taskVersion)
  useEffect(() => {
    if (lastTaskVersion.current === taskVersion) return
    lastTaskVersion.current = taskVersion
    void load(true, false)
  }, [load, taskVersion])
  const lastBridge = useRef({ isOpen, revision })
  useEffect(() => {
    const prior = lastBridge.current
    lastBridge.current = { isOpen, revision }
    if (isOpen && (!prior.isOpen || prior.revision !== revision)) void load()
  }, [load, isOpen, revision])
  const evidence = useMemo(() => extractRunEvidence(writes, detailsByBlockID, rootID, changes?.revisions ?? []),
    [writes, detailsByBlockID, rootID, changes])
  const title = shotName ?? (canvas?.nodes.find((n) => n.data.document_id === rootID)?.metadata.title || '场景')
  const linked = changes?.shot_targets?.map(shot => shot.archived
    ? <p className="cc-agent-note" key={shot.id}>{shot.title} · 已归档，恢复后可查看本轮改动</p>
    : <SceneChangeList key={shot.id + ':' + shot.generation} documentID={sceneKey(rootID, shot)} shotName={shot.title}
        runID={runID} writes={writes} detailsByBlockID={detailsByBlockID} taskVersion={taskVersion} retryDetails={retryDetails}/>)
  if (linked?.length && !changes?.revisions.length) return <>{linked}</>
  if (!changes?.revisions.length || !changes.entries.length) {
    if (failed) return (
      <p className="cc-agent-note" role="status">「{title}」的本轮改动暂时读不出来
        <button type="button" className="cc-agent-fold" onClick={() => { retryDetails?.(); void load(true) }}>重试</button>
      </p>
    )
    if (notice) return <p className="cc-agent-note" role="status">{notice}</p>
    const baking = writes.some((block) => {
      const task = blockTask(block)
      const detail = detailsByBlockID.get(block.id)
      return task?.mode === 'background' && task.state === 'running' &&
        block.payload.tool_key === 'write_model' && detail && documentOf(detail) === documentID
    })
    if (baking) return (
      <section className="cc-agent-scene-changes" aria-label={`本轮对「${title}」的改动`}>
        <header><span>本轮改动 · {title}</span></header>
        <p className="cc-agent-note" role="status">模型生成后将更新改动清单</p>
      </section>
    )
    return retryDetails ? (
      <button type="button" className="cc-agent-fold" onClick={() => { retryDetails(); void load(true) }}>重试读取「{title}」的改动</button>
    ) : null
  }
  const remainingCount = changes.entries.length - sceneChangePreviewLimit
  const visibleEntries = expanded
    ? changes.entries
    : changes.entries.slice(0, sceneChangePreviewLimit)
  const DisclosureIcon = expanded ? ChevronUp : ChevronDown
  const firstRev = BigInt(changes.revisions[0])
  const compareDisabled = !isOpen ? '打开场景后可对比' : firstRev <= 1n ? '首版之前没有可对比的画面' : ''

  const restore = async (batches: readonly RestoreBatch[], name?: string) => {
    const state = refresh.current
    if (!account || busy || state.busy || !state.mounted) return
    const warning = openBridge(documentID)?.restoreWarning?.(batches.flatMap((batch) => batch.units))
    if (warning) {
      setNotice(warning)
      return
    }
    const wasCached = !!useAgentRuns.getState().runs[runID]
    state.busy = true
    // A read that started before the write cannot publish the restored state.
    state.generation++
    state.inFlight?.abort()
    state.inFlight = null
    setBusy(true)
    setNotice('')
    const outcome = await submitBatches(batches, (batch) => {
      const changed = openBridge(documentID)?.restoreWarning?.(batch.units)
      if (changed) return Promise.reject(new Error(changed))
      return commandScene(
        account,
        documentID,
        crypto.randomUUID(),
        new Date().toISOString(),
        restorePayload(batch),
      )
    })
    if (wasCached && !useAgentRuns.getState().runs[runID]) {
      state.busy = false
      if (state.mounted) setBusy(false)
      return
    }
    if (outcome.written.length) {
      recordRestoredRevisions(documentID, runID, outcome.written)
      state.writtenRevision = outcome.written.at(-1) ?? null
      state.selfInvalidating = true
      try {
        const bridge = openBridge(documentID)
        bridge?.afterRestore({ documentID, runID, writtenRevisions: outcome.written })
        notifyCanvasInvalidate(bridge ? { sceneAlreadyInvalidated: documentID } : undefined)
      } finally {
        queueMicrotask(() => { state.selfInvalidating = false })
      }
    }
    state.busy = false
    if (!state.mounted) return
    const refreshed = await load(true)
    if (state.mounted) {
      setNotice(outcomeText(outcome, name, refreshed))
      setBusy(false)
    }
  }

  return (<>
    {linked}<section
      className="cc-agent-scene-changes"
      aria-label={`本轮对「${title}」的改动`}
    >
      <header>
        <span title={title}>{studio ? '本轮改动 · ' + changes.entries.length : '本轮改动 · ' + title}</span>
        <button type="button" className="cc-agent-scene-compare" disabled={!!compareDisabled}
          title={compareDisabled || (compareLoading ? '取消读取改前画面' : undefined)}
          aria-pressed={compareActive}
          onClick={() => void openBridge(documentID)?.toggleCompare({ documentID, runID, beforeRevision: String(firstRev - 1n) })}>
          {compareLoading ? '取消读取' : compareActive ? '切回改后画面' : '对比改前画面'}
        </button>
        <button
          type="button"
          disabled={!account || busy || failed || !changes.undo_all.length}
          onClick={() => void restore(changes.undo_all)}
        >
          撤销本轮
        </button>
      </header>
      <ul id={listID}>
        {visibleEntries.map((entry) => {
          const target = entry.target.kind === 'object' && entry.target.object_id
            ? { kind: 'object' as const, objectID: entry.target.object_id }
            : { kind: 'unit' as const, unit: entry.target.unit ?? '' }
          const id = entry.target.object_id ?? entry.target.unit ?? ''
          const name = entry.name || '未命名'
          const location = resolveEntryLocation(entry, evidence, markers)
          const { level, autoFrame, autoShotID, frames, paths, bones, touchedData, touchedMaterial } = location
          const locate = (frame: number | null, shotID?: string | null) => {
            if (level === 'none') return
            openBridge(documentID)?.locate({ documentID, target, level, frame, shotID, paths, bones, touchedData, touchedMaterial })
          }
          const scope = restoreScopeInfo(entry)
          const where = studio && autoFrame !== null ? markers.find((m) => m.frame === autoFrame)?.name : ''
          const label = studio ? scope.shortLabel.replace('完整内容单元', '物件参数与动画').replace('摆放与名称/变换动画', '摆放与变换') : scope.shortLabel
          const back = entry.restored || (!studio && entry.blocked?.reason === 'changed_by_others' &&
            restored.has(entry.blocked.revision))
          return (
            <li key={`${target.kind}:${id}`}>
              <div className="cc-agent-scene-entry">
                {level === 'none' || (back && entry.change === 'added') ? <span className="cc-agent-scene-name" title={name}>{name}</span> :
                  <button type="button" className="cc-agent-scene-name cc-agent-scene-locate"
                    disabled={!isOpen} title={isOpen ? `定位「${name}」` : '打开场景后可定位'}
                    onClick={() => locate(autoFrame, autoShotID)}>
                    {name}
                  </button>}
                <span className="cc-agent-scene-change">{changeLabels[entry.change]}</span>
                {entry.restore ? (
                  <button type="button" disabled={!account || busy || failed}
                    title={scope.detail} aria-description={scope.detail}
                    onClick={() => entry.restore && void restore([entry.restore], name)}>
                    恢复这一处
                  </button>
                ) : back && <span className="cc-agent-scene-blocked">已恢复</span>}
              </div>
              {(!back && entry.blocked) || target.kind === 'unit' && target.unit === 'objects' ? (
                <span className="cc-agent-scene-blocked">不可恢复：{entry.blocked ? blockedText(entry.blocked) : scope.detail}</span>
              ) : entry.restore && scope.shortLabel && (
                <span className="cc-agent-scene-scope" data-destructive={scope.destructive || undefined}
                  title={scope.detail}>{where && where + ' · '}{label}</span>
              )}
              {isOpen && level !== 'none' && autoFrame === null && frames.length > 0 && (
                <div className="cc-agent-scene-frames" aria-label="可定位的帧">
                  {frames.map((frame) => (
                    <button key={frame} type="button" onClick={() => locate(frame)}>{frame} 帧</button>
                  ))}
                </div>
              )}
            </li>
          )
        })}
      </ul>
      {remainingCount > 0 && (
        <button
          type="button"
          className="cc-agent-fold"
          aria-expanded={expanded}
          aria-controls={listID}
          onClick={() => setExpanded((value) => !value)}
        >
          <DisclosureIcon size={12} aria-hidden="true" />
          {expanded ? '收起改动' : `展开其余 ${remainingCount} 项改动`}
        </button>
      )}
      {(failed || retryDetails) && (
        <p className="cc-agent-note">
          {failed ? '改动清单刷新失败' : '部分定位详情暂不可用'}
          <button type="button" className="cc-agent-fold" onClick={() => { retryDetails?.(); void load(true) }}>重试</button>
        </p>
      )}
      {notice && (
        <p className="cc-agent-note" role="status">
          {notice}
        </p>
      )}
    </section></>
  )
}
