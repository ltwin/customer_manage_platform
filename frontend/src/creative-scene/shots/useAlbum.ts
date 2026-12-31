import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { getAuthSnapshot } from '../../auth/session.ts'
import { onCanvasInvalidate } from '../../creative-canvas/editor/canvasEvents.ts'
import { readScene, type SceneDocument } from '../api.ts'
import type { UndoStack } from '../state/undo.ts'
import type { SceneSession } from '../state/sync.ts'
import type { ViewportSession } from '../viewportSession.ts'
import type { WorkspaceView } from '../viewState.ts'
import { rememberWorkspace, resumeWorkspace, type PhotoMemory } from './workspace.ts'
import {
  fromDocument,
  sceneKey,
  type Catalog,
  type Shot,
  type ShotChange,
  type ViewCamera,
  type ShotResult,
} from './address.ts'
import { listShots, shotOperation } from './api.ts'

type PersonalHistory = ReturnType<UndoStack['checkpoint']>
type Location = { previous: PersonalHistory; frame: number; camera?: string | null; workspace: PhotoMemory }
type Switch = Partial<Location> & {
  key: string
  seed: SceneDocument
  sceneTitle: string
  reveal: boolean
  epoch: number
}
type Feedback = { message: string; error?: boolean; retry?: () => void; open?: string }
type Busy = 'capture' | 'write' | 'open'
const message = (e: unknown) => (e instanceof Error ? e.message : '请稍后重试')
const empty: Catalog = { revision: '1', items: [], writable: false }

export type Take = { camera_object_id?: string; frame: number; view_camera?: ViewCamera; title?: string }
export type Album = ReturnType<typeof useAlbum>
export type ShotPreviewer = (
  doc: SceneDocument,
  stage: ViewportSession | undefined,
  signal: AbortSignal,
) => Promise<string>
export type ActionPort = {
  thumbnail?: ShotPreviewer
  session: SceneSession
  undo: UndoStack
  stage?: ViewportSession
  workspace: WorkspaceView
  saved: () => Promise<boolean>
  check: () => string | undefined
  frame: number
  camera?: string | null
  fromView: boolean
  flushView: () => void
  reveal: () => void
  record: () => void
  discard: () => void
  drafts: boolean
  favorite?: (shot: Shot) => void
  exportShots?: (shots: Shot[], pass: import('../host/exportShots.ts').ExportPass) => void
  cancelExport?: () => void
  compose: () => Take
}

// Only the active editor keeps a full document and rendering resources.
// Inactive shots keep their personal command history and a small view state.
export function useShotTarget(documentID: string, enabled: boolean) {
  const epoch = getAuthSnapshot().sessionEpoch
  const scope = useMemo(() => ({ documentID, epoch, bank: new Map<string, Location>() }), [documentID, epoch])
  const [selection, select] = useState<Switch>()
  const active =
    enabled && selection?.epoch === epoch && selection.key.split('~')[0] === documentID
      ? selection
      : undefined
  const [listing, store] = useState<{ id: string; epoch: number; data: Catalog }>()
  const catalog = listing?.id === documentID && listing.epoch === epoch ? listing.data : undefined
  const shot = active?.seed.shot_id
  const locked = !!(
    shot &&
    (!catalog?.writable ||
      !catalog.items.some((s) => s.id === shot && !s.archived && s.generation === active?.seed.generation))
  )
  return {
    enabled,
    ...scope,
    active,
    key: active?.key ?? documentID,
    select,
    catalog,
    store,
    locked,
  }
}

export function useAlbum(target: ReturnType<typeof useShotTarget>, port: ActionPort) {
  const { documentID: id, enabled, key, select, epoch, bank, catalog, store } = target
  const [error, fail] = useState('')
  const [busy, wait] = useState<Busy>()
  const [note, announce] = useState<Feedback>()
  const seq = useRef(0)
  const cancelReads = useCallback(() => {
    seq.current++
  }, [])
  const writing = useRef(false)
  const reading = useRef<AbortController | null>(null)
  const live = useRef(port)
  const owner = useRef('')
  useLayoutEffect(() => {
    live.current = port
    owner.current = key
  })
  useLayoutEffect(
    () => () => {
      owner.current = ''
      reading.current?.abort()
    },
    [id, epoch],
  )
  const refresh = useCallback(async () => {
    if (!enabled) return
    const n = ++seq.current
    try {
      const data = await listShots(id)
      if (n === seq.current && getAuthSnapshot().sessionEpoch === epoch) {
        store((old) =>
          old?.id === id && old.epoch === epoch && JSON.stringify(data) === JSON.stringify(old.data)
            ? old
            : { id, epoch, data },
        )
        fail('')
      }
      return data
    } catch (e) {
      if (n === seq.current) fail(message(e))
    }
  }, [enabled, id, epoch, store])
  useEffect(() => {
    if (!enabled) return
    void refresh()
    let timer = 0
    const schedule = () => {
      clearTimeout(timer)
      timer = window.setTimeout(() => void refresh(), 250)
    }
    const stop = onCanvasInvalidate(schedule)
    window.addEventListener('focus', schedule)
    return () => {
      cancelReads()
      clearTimeout(timer)
      stop()
      window.removeEventListener('focus', schedule)
    }
  }, [enabled, refresh, cancelReads])
  const doc = port.session.state.base
  const revision = doc?.revision
  useEffect(() => {
    if (!enabled || !revision || key === id) return
    const timer = window.setTimeout(() => void refresh(), 160)
    return () => clearTimeout(timer)
  }, [enabled, key, id, revision, refresh])
  useEffect(() => {
    if (!note || note.error || port.cancelExport) return
    const timer = window.setTimeout(() => announce(undefined), 4200)
    return () => clearTimeout(timer)
  }, [note, port.cancelExport])
  const data = catalog ?? empty
  const items = data.items.filter((s) => !s.archived)
  const active = items.find((s) => s.id === doc?.shot_id && s.generation === doc.generation)
  const stale = !!(enabled && doc?.shot_id && catalog && !active)
  const valid = () => owner.current === key && epoch === getAuthSnapshot().sessionEpoch
  async function settled(leaving = false) {
    const p = live.current
    const warning = p.check()
    if (warning) throw Error(warning)
    if (
      ((!leaving || p.session.hasUnsaved()) && !(await p.saved())) ||
      p.session.hasUnsaved() ||
      (!leaving && p.session.state.readError)
    )
      throw Error('保存尚未完成，请检查连接或处理保存冲突')
    if (!valid() || live.current.session !== p.session) throw Error('编辑对象已变化')
    const base = p.session.state.base
    if (!base) throw Error('场景尚未就绪')
    return base
  }
  async function open(shot?: Shot, force = false) {
    if (!valid() || writing.current) return
    const next = sceneKey(id, shot)
    if (key === next && !force) {
      reading.current?.abort()
      wait(undefined)
      return
    }
    reading.current?.abort()
    const ctrl = new AbortController()
    reading.current = ctrl
    wait('open')
    announce(undefined)
    try {
      await settled(true)
      if (ctrl.signal.aborted) return
      const seed = await readScene(next, ctrl.signal)
      if (ctrl.signal.aborted || !valid()) return
      const p = live.current
      const warning = p.check()
      if (warning || p.session.hasUnsaved()) throw Error(warning || '刚才的改动还在保存')
      if (seed.trashed_at) throw Error('场景已移到回收站')
      p.flushView()
      if (key === next) void p.session.start(seed)
      bank.set(key, {
        previous: p.undo.checkpoint(),
        frame: p.frame,
        camera: p.camera,
        workspace: rememberWorkspace(p.workspace),
      })
      const previous = bank.get(next)
      const workspace = previous && resumeWorkspace(previous.workspace, seed.scene)
      const sceneTitle = seed.shot_id
        ? (p.session.state.base?.shot_id ? target.active?.sceneTitle : p.session.state.base?.title)
        : seed.title
      select({ ...previous, workspace, key: next, seed, sceneTitle: sceneTitle || '3D 场景', reveal: true, epoch })
    } catch (e) {
      if (!ctrl.signal.aborted && valid())
        announce({ error: true, message: message(e), retry: () => void open(shot, force) })
    } finally {
      if (reading.current === ctrl) {
        reading.current = null
        wait(undefined)
      }
    }
  }
  function change(payload: ShotChange, success: string) {
    if (!valid() || writing.current || reading.current) return
    const op = shotOperation(id, { ...payload, catalog_revision: data.revision })
    const submit = async () => {
      if (!valid() || writing.current || reading.current) return
      writing.current = true
      wait(payload.action === 'capture' ? 'capture' : 'write')
      announce(undefined)
      let result: ShotResult | undefined
      try {
        if (
          (payload.action === 'archive' && payload.shot_id === doc?.shot_id) ||
          (payload.source?.shot_id === doc?.shot_id &&
            payload.source &&
            ['copy', 'reframe'].includes(payload.action))
        ) {
          const saved = await settled()
          if (payload.source && saved.revision !== payload.source.revision)
            throw Error('本镜刚刚更新，请重新打开分镜设置')
        }
        result = await op()
        if (!valid()) return
        const fresh = await refresh()
        if (!valid()) return
        const created = ['capture', 'convert', 'copy'].includes(payload.action)
        const newID = created ? result.shot_id : undefined
        const archived = result.existing && fresh?.items.some((s) => s.id === newID && s.archived)
        announce({
          message: archived
            ? '此版本的分镜已归档，可到管理分镜恢复'
            : result.existing
              ? '这个时间标记已建立分镜'
              : success,
          open: newID,
        })
        if (created) live.current.reveal()
        if (payload.action === 'archive' && payload.shot_id === doc?.shot_id) {
          writing.current = false
          void open()
        }
        if (payload.action === 'reframe') {
          const adjusted = fresh?.items.find((s) => s.id === result?.shot_id)
          if (adjusted) {
            writing.current = false
            void open(adjusted, true)
          }
        }
      } catch (e) {
        if (!valid()) return
        const status = (e as { status?: number }).status
        void refresh()
        const retryable = !status || status >= 500
        announce({
          error: true,
          message: status === 409 ? '现场或目录已变化，请核对后再试' : message(e),
          retry: retryable ? () => void submit() : undefined,
        })
      } finally {
        writing.current = false
        if (!reading.current) wait(undefined)
      }
    }
    void submit()
  }
  async function capture(input?: Take) {
    if (!valid() || busy || writing.current) return
    try {
      if (!data.writable || stale) throw Error('当前分镜不可写，请重新选择')
      const shot = input ?? live.current.compose()
      const base = await settled()
      if (
        (shot.camera_object_id &&
          !base.scene.objects.some((o) => o.id === shot.camera_object_id && o.camera)) ||
        stale
      )
        throw Error('机位已移除，请重新选择')
      change({ action: 'capture', source: fromDocument(base), ...shot }, '已拍摄分镜，继续留在当前现场')
    } catch (e) {
      if (valid()) announce({ error: true, message: message(e) })
    }
  }
  async function convert(markerID: string, revision?: string) {
    try {
      const d = await settled()
      const m = d.scene.timeline.markers.find((m) => m.id === markerID)
      change(
        {
          action: 'convert',
          marker_id: markerID,
          title: m?.name,
          source: { ...fromDocument(d), revision: revision ?? d.revision },
        },
        '已建立独立分镜',
      )
    } catch (e) {
      announce({ error: true, message: message(e) })
    }
  }
  async function restoreOriginal() {
    if (!active || writing.current || busy) return
    writing.current = true
    wait('write')
    try {
      const base = await settled()
      if (base.revision !== active.revision) throw Error('本镜已经更新，请重新查看原拍')
      const result = await live.current.session.restoreWhole('1')
      if (result !== 'restored') throw Error('恢复未完成，请先核对最新修改')
      await refresh()
      writing.current = false
      if (valid()) void open(active, true)
    } catch (e) {
      announce({ error: true, message: message(e) })
    } finally {
      writing.current = false
      if (!reading.current) wait(undefined)
    }
  }
  return {
    id,
    key,
    active,
    takeLabel: port.fromView ? '从当前视角拍摄' : active ? '另拍一镜' : '拍摄分镜',
    items,
    archived: data.items.filter((s) => s.archived),
    doc,
    port,
    ready: !!catalog,
    writable: data.writable && !stale,
    stale,
    refresh,
    open,
    change,
    capture,
    convert,
    restoreOriginal,
    note,
    error,
    announce,
    busy,
    serial: data.revision,
  }
}
