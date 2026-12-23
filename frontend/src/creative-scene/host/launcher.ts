import { pageImages, type ImageJobs } from '../../creative-image/host/pageJobs.ts'
import type { ImageJob } from '../../creative-image/host/jobs.ts'
import { useEffect, useMemo } from 'react'
import { useStore } from 'zustand'
import { createStore, type StoreApi } from 'zustand/vanilla'
import { ApiError } from '../../api/transport.ts'
import { onCanvasInvalidate } from '../../creative-canvas/editor/canvasEvents.ts'
import { cpuJobKinds, jobApi, leaseEveryMs, newEditorSessionID, pageJobKinds, type JobApi, type JobKind, type SceneJob } from './jobs.ts'
import { probeRender, recoverDevice } from '../render/probe.ts'
import { LeaveGuard } from './leaveGuard.ts'
import { backgroundTicker, type Ticker } from './ticker.ts'

// The page's one claim loop for the assistant's scene jobs. It lives on the
// workspace page without three.js: the executor (sandbox, thumbnails,
// screenshots) loads with the first job. An open scene editor only asks for
// its scene to go first; two loops in one page would race each other. Tabs
// do not coordinate: whoever claims first runs the job, and the lease brings
// it back if that tab goes away.

/** The executor as loaded for this page. */
export type PageRunner = { run(job: SceneJob): Promise<unknown>; dispose(): void }

/** What jobs this page can claim: full (GPU + CPU), cpu (pure-CPU solve_pose only), or none (tablet/narrow window). */
export type DeviceCapability = 'full' | 'cpu' | 'none'

export type LauncherDeps = {
  api: JobApi
  images?: ImageJobs
  ticker: Ticker
  /** Whether this device can run GPU jobs (`true`/`'full'`), CPU-only (`false`/`'cpu'`), or none (`'none'`); asked once, before the first claim. */
  probe(): Promise<boolean | DeviceCapability>
  /** Loads the executor; called on the first job. */
  load(): Promise<PageRunner>
  /** After a device loss: whether a device can be had again (render/probe.ts). */
  recover(): Promise<boolean>
  now?: () => number
}

export type HostState = {
  /** The job this page works on now. */
  holding: { id: string; documentID: string; kind: SceneJob['kind'] | ImageJob['kind']; image?: true } | null
  /** The first job this page took over after another page let it go, for 「已继续助手的任务」. */
  resumed: string | null
  /** False when the GPU device probe failed or the executor would not load (pure-CPU solve_pose may still run unless probe returned 'none' or chunk load failed). */
  capable: boolean
}

const throttleMs = 500
/** After a device loss, a wake tries for a device again at most this often. */
export const recoverEveryMs = 10_000

export class SceneJobLauncher {
  readonly store: StoreApi<HostState> = createStore<HostState>(() => ({ holding: null, resumed: null, capable: true }))
  private readonly deps: LauncherDeps
  private readonly preferred: string[] = []
  private readonly editors: { id: string; drawing: () => boolean }[] = []
  private readonly previewRetries = new Map<string, string>()
  private imageFirst = false
  private probing: Promise<void> | null = null
  private capability: DeviceCapability | null = null
  private loadFailed = false
  /** When the device was last lost or last tried for since; null while the page has one. */
  private lostAt: number | null = null
  private tookOver = false
  private busy = false
  private again = false
  private stopped = true
  private runner: Promise<PageRunner> | null = null
  private throttled: (() => void) | null = null

  constructor(deps: LauncherDeps) {
    this.deps = deps
  }

  start(): () => void {
    this.stopped = false
    this.poke()
    return () => this.stop()
  }

  /** The open editor's scene: its jobs go before the account's oldest. */
  prefer(documentID: string): () => void {
    this.preferred.push(documentID)
    this.poke()
    return () => {
      const i = this.preferred.lastIndexOf(documentID)
      if (i >= 0) this.preferred.splice(i, 1)
    }
  }

  get imageBrushFeatures() {
    return this.deps.images?.brushFeatures?.() ?? []
  }

  preferImage(id: string, drawing: () => boolean): () => void {
    const editor = { id, drawing }
    this.editors.push(editor)
    this.poke()
    return () => {
      const i = this.editors.indexOf(editor)
      if (i >= 0) this.editors.splice(i, 1)
    }
  }

  /** A canvas notification: something may have been queued. At most one claim per 500 ms. */
  retryPreview(documentID: string, revision: string): void {
    this.previewRetries.set(documentID, revision)
    this.imageFirst = true
    this.poke()
  }

  invalidated(): void {
    if (this.throttled || this.stopped) return
    this.throttled = this.deps.ticker.after(throttleMs, () => {
      this.throttled = null
      this.poke()
    })
  }

  /** Claims until nothing waits, one job at a time; a nudge while busy claims again afterwards. */
  poke(): void {
    void this.loop()
  }

  /**
   * A job's device was lost: claim nothing until a wake (a notification,
   * focus, a reconnect) at least 10 seconds on finds a device again, so the
   * page does not take jobs only to give them back.
   */
  deviceLost(): void {
    this.lostAt = this.now()
  }

  private now(): number {
    return (this.deps.now ?? (() => performance.now()))()
  }

  private async recovered(): Promise<boolean> {
    if (this.lostAt === null) return true
    if (this.now() - this.lostAt < recoverEveryMs) return false
    this.lostAt = this.now()
    const ok = await this.deps.recover().catch(() => false)
    if (ok) this.lostAt = null
    return ok
  }

  private async loop() {
    if (this.stopped) return
    if (this.busy) {
      this.again = true
      return
    }
    this.busy = true
    try {
      while (!this.stopped) {
        this.again = false
        const first = this.imageFirst
        if (await this.tryOne(first)) continue
        if (!this.stopped && await this.tryOne(!first)) continue
        if (!this.again) break
      }
    } finally {
      this.busy = false
      if (this.stopped) this.release()
    }
  }

  // A failed claim or loader only affects its own kind. Rotate after each
  // acquired lease, including failures, so a long queue cannot starve peers.
  private async tryOne(image: boolean): Promise<boolean> {
    try {
      if (image) {
        const images = this.deps.images
        if (!images) return false
        const retry = this.previewRetries.entries().next().value
        if (retry) {
          this.previewRetries.delete(retry[0])
          this.again = true
        }
        const job = retry ? await images.claim(...retry) : await images.claim(this.editors.at(-1)?.id)
        if (!job) return false
        this.imageFirst = false
        await this.executeImage(images, job)
      } else {
        const kinds = await this.claimableKinds()
        if (!kinds.length || this.stopped) return false
        const job = await this.claim(kinds)
        if (!job) return false
        this.imageFirst = true
        await this.execute(job)
      }
      return true
    } catch {
      return false
    }
  }

  private async executeImage(images: ImageJobs, job: ImageJob) {
    // Derived previews have neither an assistant activity nor a leave prompt.
    if (job.kind === 'refresh_preview') {
      await images.run(job, () => this.editors.some(editor => editor.drawing()))
      return
    }
    const first = job.generation > 1 && !this.tookOver
    if (first) this.tookOver = true
    this.store.setState({ holding: { id: job.id, documentID: job.document_id, kind: job.kind, image: true },
      ...(first ? { resumed: job.id } : {}) })
    try {
      await images.run(job, () => this.editors.some(editor => editor.drawing()))
    } finally {
      this.store.setState({ holding: null })
    }
  }

  private async probeOnce(): Promise<void> {
    this.probing ??= this.deps.probe().then(
      (result) => {
        const cap: DeviceCapability = result === true ? 'full' : result === false ? 'cpu' : result
        this.capability = cap
        if (cap !== 'full') this.store.setState({ capable: false })
      },
      () => {
        this.capability = 'cpu'
        this.store.setState({ capable: false })
      },
    )
    await this.probing
  }

  private async claimableKinds(): Promise<JobKind[]> {
    if (this.loadFailed) return []
    await this.probeOnce()
    if (this.loadFailed || this.capability === 'none') return []
    if (this.capability === 'cpu') return cpuJobKinds
    return (await this.recovered()) ? pageJobKinds : cpuJobKinds
  }

  private async claim(kinds: JobKind[]): Promise<SceneJob | null> {
    const documentID = this.preferred.at(-1)
    if (documentID) {
      const job = await this.deps.api.claim({ documentID, kinds })
      if (job) return job
    }
    return this.deps.api.claim({ kinds })
  }

  private async execute(job: SceneJob) {
    const first = job.attempt > 0 && !this.tookOver
    if (first) this.tookOver = true
    this.store.setState({ holding: { id: job.id, documentID: job.document_id, kind: job.kind }, ...(first ? { resumed: job.id } : {}) })
    try {
      const runner = await this.loadWhileLeasing(job)
      if (runner) await runner.run(job)
    } finally {
      this.store.setState({ holding: null })
    }
  }

  /** The executor, renewing the lease meanwhile: on a slow network the chunk can outlast the 30-second lease. */
  private async loadWhileLeasing(job: SceneJob): Promise<PageRunner | null> {
    let lost = false
    const stop = this.deps.ticker.every(leaseEveryMs, () => {
      this.deps.api.lease(job.id, job.claim_token).catch((err: unknown) => {
        if (err instanceof ApiError && (err.status === 409 || err.status === 404)) lost = true
      })
    })
    try {
      this.runner ??= this.deps.load()
      const runner = await this.runner
      return lost ? null : runner
    } catch (err) {
      // A chunk that failed to load stays failed for this page: stop claiming,
      // and tell the assistant now instead of after three lease timeouts.
      this.loadFailed = true
      this.store.setState({ capable: false })
      if (!lost) {
        const message = `页面没能加载渲染模块：${err instanceof Error ? err.message : String(err)}`
        await this.deps.api
          .complete(job.id, crypto.randomUUID(), new Date().toISOString(), { claim_token: job.claim_token, outcome: 'failed', error: { code: 'host_error', message } })
          .catch(() => {})
      }
      return null
    } finally {
      stop()
    }
  }

  /** Stops claiming; a job under way finishes first (leaving the page within the app does not cut it off). */
  private stop() {
    this.stopped = true
    this.throttled?.()
    this.throttled = null
    if (!this.busy) this.release()
  }

  private release() {
    const runner = this.runner
    this.runner = null
    void runner?.then(
      (r) => r.dispose(),
      () => {},
    )
  }
}

/**
 * A renderer (WebGL2 or WebGPU), Workers, a precise pointer and a desktop-wide
 * window: a tablet's canvas page claims nothing ('none'), while a desktop page
 * without a GPU renderer still runs pure-CPU solve_pose jobs ('cpu').
 */
export async function probeDevice(): Promise<DeviceCapability> {
  try {
    if (typeof Worker === 'undefined') return 'none'
    if (!window.matchMedia('(pointer: fine)').matches || window.innerWidth < 1024) return 'none'
    return (await probeRender()) ? 'full' : 'cpu'
  } catch {
    return 'cpu'
  }
}

export function pageLauncher(account: string, withImages = false): SceneJobLauncher {
  const api = jobApi(account, newEditorSessionID())
  const launcher: SceneJobLauncher = new SceneJobLauncher({
    api,
    ticker: backgroundTicker(),
    images: withImages ? pageImages(account, backgroundTicker()) : undefined,
    probe: probeDevice,
    load: () => import('./pageExecutor.ts').then((m) => m.createPageExecutor(api, () => launcher.deviceLost())),
    recover: recoverDevice,
  })
  return launcher
}

/**
 * The workspace page's renderer: one launcher for the account, nudged by
 * canvas notifications, focus and reconnects, and the close guard while it
 * holds a job.
 */
export function useSceneHost(account: string, withImages = false): { launcher: SceneJobLauncher; state: HostState } {
  // The workspace survives canvas navigation. Replacing its launcher mid-job
  // would create two concurrent GPU owners and lose the active leave guard.
  const launcher = useMemo(() => pageLauncher(account, withImages), [account, withImages])
  const guard = useMemo(() => new LeaveGuard(), [])
  useEffect(() => {
    const stop = launcher.start()
    const visible = () => {
      if (!document.hidden) launcher.poke()
    }
    const poke = () => launcher.poke()
    const unsubscribe = onCanvasInvalidate(event => {
      const retry = event?.retryPreview
      if (retry) launcher.retryPreview(retry.documentID, retry.revision)
      else launcher.invalidated()
    })
    document.addEventListener('visibilitychange', visible)
    window.addEventListener('online', poke)
    window.addEventListener('focus', poke)
    return () => {
      unsubscribe()
      document.removeEventListener('visibilitychange', visible)
      window.removeEventListener('online', poke)
      window.removeEventListener('focus', poke)
      stop()
    }
  }, [launcher])
  useEffect(() => guard.start(), [guard])
  const state = useStore(launcher.store)
  useEffect(() => guard.setHolding(!!state.holding), [guard, state.holding])
  return { launcher, state }
}
