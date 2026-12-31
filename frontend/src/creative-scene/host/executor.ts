import { ApiError } from '../../api/transport.ts'
import type { Generated, Upload, UploadTarget } from '../../creative-canvas/editor/media.ts'
import { jobRenderCapMs, viewBudgetMs } from '../render/engines.ts'
import { carryOver, codeDiffers, type Carried } from '../models/faces.ts'
import type { SceneModel } from '../models/cache.ts'
import { codeGenerator } from '../models/generator.ts'
import { DeviceLostError } from '../render/gpu.ts'
import { TraceNotReady } from '../render/trace/base.ts'
import type { RenderCapability } from '../render/capability.ts'
import type { CompileInput } from '../sandbox/host.ts'
import { isRecord, measureStage, type CompileError } from '../sandbox/protocol.ts'
import { bake, uploadBake, type Baked, type BakeDeps, type BakeOutcome } from './bake.ts'
import { MAX_TIMELINE_FRAME } from '../timeline/dopeSheet.ts'
import { ExportSizeLimitError, shotsOf, uploadShots, type ExportPass, type ExportPlan, type RenderedShots } from './exportShots.ts'
import type { RenderRequest } from './framing.ts'
import { leaseEveryMs, type CompletePayload, type Completion, type JobApi, type JobErrorCode, type SceneJob } from './jobs.ts'
import { parseSolvePoseRequest, SolvePoseError, type SolvePosePayload, type SolvePoseRequest } from '../pose/solvePose.ts'
import type { Ticker } from './ticker.ts'

// Runs one claimed scene job to its end: renews the lease while working,
// does the work, reports the result. What the server answers decides what
// happens to the artifacts: a recorded result keeps them (a conflicted bake
// is retried from them), a lost lease or a job ended elsewhere frees them.
// A page that crashes or closes reports nothing; the lease runs out and the
// job goes back to the queue, at most three claims in all.

/** A screenshot of the confirmed scene and the revision it shows, or why there is none. */
export type Shot = { ok: true; image: Blob; revision: string; renderCapability?: RenderCapability } | { ok: false; message: string }

export type ExecutorDeps = BakeDeps & {
  api: JobApi
  ticker: Ticker
  /** Releases a ready staged upload that will never be committed. */
  discard(upload: Upload): Promise<void>
  render(documentID: string, request: RenderRequest, source?:SceneJob['shot']): Promise<Shot>
  /** The model an instance shows in the scene's confirmed snapshot, or null. */
  replaced(documentID: string, objectID: string, source?:SceneJob['shot']): Promise<SceneModel | null>
  /** Draws an export's images from the scene's confirmed snapshot. */
  exportImages(documentID: string, plan: ExportPlan, source?:SceneJob['shot']): Promise<RenderedShots>
  uploadExport(file: File, declared: Generated, target: NonNullable<UploadTarget['scene_export']>, signal: AbortSignal): Promise<Upload>
  /** Pure-CPU 4-stage humanoid pose solver (api: 助手角色摆姿工具). */
  solvePose?(documentID: string, request: SolvePoseRequest, source?:SceneJob['shot']): Promise<SolvePosePayload>
  /** The device was lost while drawing (render/gpu.ts): the page stops claiming until it has one again. */
  deviceLost(): void
}

type Sent = { ok: true; uploads: Upload[] } | { ok: false; cause: unknown; uploads: Upload[] }

export type JobOutcome =
  /** The server recorded a result, success or failure. */
  | { state: 'completed'; completion: Completion }
  /** The lease was lost or the job ended elsewhere; the artifacts were freed. */
  | { state: 'lost' }
  /** Nothing could be reported; the lease will run out and the job go back to the queue. */
  | { state: 'abandoned'; reason: string }

/** A screenshot that has not come back by then will not; the job is the page's failure. */
export const renderTimeoutMs = viewBudgetMs
/**
 * An export's pictures get at most this long in all; renderShots holds each
 * image and the whole to what they cost, which is less for most exports.
 */
export const exportTimeoutMs = jobRenderCapMs
const completeAttempts = 3
const maxErrorChars = 4000

type Hold = { signal: AbortSignal; lost(): boolean; release(): void }
type Reported = JobOutcome | { state: 'unavailable' }

export class SceneExecutor {
  private readonly deps: ExecutorDeps

  constructor(deps: ExecutorDeps) {
    this.deps = deps
  }

  async run(job: SceneJob): Promise<JobOutcome> {
    const hold = this.hold(job)
    try {
      if (job.kind === 'bake_model') return await this.bakeModel(job, hold)
      if (job.kind === 'render_view') return await this.renderView(job, hold)
      if (job.kind === 'export_shots') return await this.exportShots(job, hold)
      if (job.kind === 'solve_pose') return await this.solvePose(job, hold)
      return { state: 'abandoned', reason: `这个页面不能执行 ${job.kind} 任务` }
    } finally {
      hold.release()
    }
  }

  /** Renews the lease until released; a refused renewal means the job is no longer this page's. */
  private hold(job: SceneJob): Hold {
    const abort = new AbortController()
    let renewing = false
    const stop = this.deps.ticker.every(leaseEveryMs, () => {
      if (renewing || abort.signal.aborted) return
      renewing = true
      this.deps.api
        .lease(job.id, job.claim_token)
        .catch((err: unknown) => {
          // A network failure is retried on the next beat; the lease has 30 seconds.
          if (err instanceof ApiError && (err.status === 409 || err.status === 404)) abort.abort()
        })
        .finally(() => {
          renewing = false
        })
    })
    return { signal: abort.signal, lost: () => abort.signal.aborted, release: stop }
  }

  private async bakeModel(job: SceneJob, hold: Hold): Promise<JobOutcome> {
    const input = bakeInput(job.request)
    if (!input) return this.fail(job, 'host_error', '任务内容不完整')
    // The replaced revision's face assignment is carried to the new GLB
    // (data: 模型内容「重新生成时」); read while the bake runs.
    const objectID = replacedObject(job.request)
    const replacing = objectID ? this.deps.replaced(job.document_id, objectID, job.shot) : Promise.resolve(null)
    replacing.catch(() => {}) // still awaited below unless the bake fails
    const out = await bake(this.deps, input, hold.signal, { live: () => !hold.lost() })
    if (!out.ok) {
      this.discard(out.uploads)
      if (out.stopped) return { state: 'lost' }
      const [code, message] = bakeFailure(out)
      return this.fail(job, code, message)
    }
    const { baked } = out
    let carried: Carried
    try {
      const prior = await replacing
      carried = await carryOver(baked.glb, prior?.faces, codeDiffers(codeGenerator(prior?.generator), { code_sha256: baked.codeSHA256, lib_version: baked.module.lib_version }))
    } catch (err) {
      this.discard(out.uploads)
      return hold.lost() ? { state: 'lost' } : this.fail(job, 'host_error', `读不到替换前的模型：${reason(err)}`)
    }
    return this.deliver(job, hold, '模型文件', out.uploads, ([model, thumbnail]) => ({ bake: bakeResult({ ...baked, model, thumbnail }, carried) }), () =>
      uploadBake(this.deps, baked.glb, baked.png, hold.signal),
    )
  }

  private async renderView(job: SceneJob, hold: Hold): Promise<JobOutcome> {
    const started = performance.now()
    const rendering = this.deps.render(job.document_id, job.request as RenderRequest, job.shot)
    rendering.catch(() => {}) // still awaited below unless the timer wins
    const timer = new AbortController()
    const stopTimer = () => timer.abort()
    hold.signal.addEventListener('abort', stopTimer, { once: true })
    let shot: Shot | 'timeout' | 'stopped'
    try {
      shot = await Promise.race([rendering, this.deps.ticker.wait(renderTimeoutMs, timer.signal).then(() => 'timeout' as const, () => 'stopped' as const)])
    } catch (err) {
      if (hold.lost()) return { state: 'lost' }
      if (err instanceof DeviceLostError) return this.deviceLost()
      // The world-space layer is still being built (D7): the assistant is told to try again later.
      if (err instanceof TraceNotReady) return this.fail(job, 'host_error', err.message)
      return this.fail(job, 'host_error', `截图失败：${reason(err)}`)
    } finally {
      timer.abort()
      hold.signal.removeEventListener('abort', stopTimer)
    }
    if (hold.lost() || shot === 'stopped') return { state: 'lost' }
    if (shot === 'timeout') return this.fail(job, 'host_error', `截图超过 ${Math.round(renderTimeoutMs / 1000)} 秒没有完成`)
    if (!shot.ok) return this.fail(job, 'render_error', shot.message)
    measureStage('shot', started)
    const { image, revision, renderCapability } = shot
    const send = (): Promise<Sent> => uploadOne(this.deps, new File([image], 'view.jpg', { type: 'image/jpeg' }), hold.signal)
    const uploading = performance.now()
    const sent = await send()
    measureStage('shot-upload', uploading)
    if (hold.lost()) {
      this.discard(sent.uploads)
      return { state: 'lost' }
    }
    if (!sent.ok) return this.fail(job, 'host_error', `截图上传失败：${reason(sent.cause)}`)
    return this.deliver(
      job,
      hold,
      '截图',
      sent.uploads,
      ([upload]) => ({
        render: {
          image_upload_id: upload.id,
          scene_revision: revision,
          ...(renderCapability ? { render_capability: renderCapability } : {}),
        },
      }),
      send,
    )
  }

  private async exportShots(job: SceneJob, hold: Hold): Promise<JobOutcome> {
    const plan = exportPlan(job.request)
    const { canvas_id, scene_node_id } = job.request
    if (!plan || typeof canvas_id !== 'string' || !canvas_id || typeof scene_node_id !== 'string' || !scene_node_id)
      return this.fail(job, 'host_error', '任务内容不完整')
    const timer = new AbortController()
    const stopTimer = () => timer.abort()
    hold.signal.addEventListener('abort', stopTimer, { once: true })
    const rendering = this.deps.exportImages(job.document_id, plan, job.shot)
    rendering.catch(() => {})
    let rendered: RenderedShots | 'timeout' | 'stopped'
    try {
      rendered = await Promise.race([rendering, this.deps.ticker.wait(exportTimeoutMs, timer.signal).then(() => 'timeout' as const, () => 'stopped' as const)])
    } catch (err) {
      if (hold.lost()) return { state: 'lost' }
      if (err instanceof DeviceLostError) return this.deviceLost()
      if (err instanceof TraceNotReady) return this.fail(job, 'host_error', err.message)
      return this.fail(job, 'host_error', `导出图渲染失败：${reason(err)}`)
    } finally {
      timer.abort()
      hold.signal.removeEventListener('abort', stopTimer)
    }
    if (hold.lost() || rendered === 'stopped') return { state: 'lost' }
    if (rendered === 'timeout') return this.fail(job, 'host_error', `导出超过 ${exportTimeoutMs / 60_000} 分钟没有完成`)
    if (!rendered.ok) return this.fail(job, rendered.hostError ? 'host_error' : 'render_error', rendered.message)
    const { images, revision, effectiveTransparentBackground, renderCapability } = rendered
    const send = () => uploadShots(
      (file, declared, signal) => this.deps.uploadExport(file, declared, { canvas_id, scene_node_id }, signal),
      images,
      hold.signal,
    )
    const sent = await send()
    if (hold.lost()) {
      this.discard(sent.uploads)
      return { state: 'lost' }
    }
    if (!sent.ok) {
      this.discard(sent.uploads)
      if (sent.cause instanceof ExportSizeLimitError) return this.fail(job, 'host_error', sent.cause.message)
      return this.fail(job, 'host_error', `导出图上传失败：${reason(sent.cause)}`)
    }
    return this.deliver(
      job,
      hold,
      '导出图',
      sent.uploads,
      (uploads) => ({
        export: {
          scene_revision: revision,
          effective_transparent_background: effectiveTransparentBackground,
          shots: shotsOf(images, uploads),
          ...(renderCapability ? { render_capability: renderCapability } : {}),
        },
      }),
      send,
    )
  }

  private async solvePose(job: SceneJob, hold: Hold): Promise<JobOutcome> {
    if (!this.deps.solvePose) return { state: 'abandoned', reason: '这个页面不能执行 solve_pose 任务' }
    const req = parseSolvePoseRequest(job.request)
    if (!req) return this.fail(job, 'host_error', '任务内容不完整')
    const timer = new AbortController()
    const stopTimer = () => timer.abort()
    hold.signal.addEventListener('abort', stopTimer, { once: true })
    const solving = this.deps.solvePose(job.document_id, req, job.shot)
    solving.catch(() => {})
    let payload: SolvePosePayload | 'timeout' | 'stopped'
    try {
      payload = await Promise.race([
        solving,
        this.deps.ticker.wait(renderTimeoutMs, timer.signal).then(() => 'timeout' as const, () => 'stopped' as const),
      ])
    } catch (err) {
      if (hold.lost()) return { state: 'lost' }
      if (err instanceof SolvePoseError) return this.fail(job, 'solve_error', err.message)
      return this.fail(job, 'host_error', `姿态求解失败：${reason(err)}`)
    } finally {
      timer.abort()
      hold.signal.removeEventListener('abort', stopTimer)
    }
    if (hold.lost() || payload === 'stopped') return { state: 'lost' }
    if (payload === 'timeout') return this.fail(job, 'host_error', `姿态求解超过 ${Math.round(renderTimeoutMs / 1000)} 秒没有完成`)
    const reported = await this.report(job, { claim_token: job.claim_token, outcome: 'succeeded', solve_pose: payload })
    return reported.state === 'unavailable' ? { state: 'abandoned', reason: '提交摆姿结果时上传不可用' } : reported
  }

  /**
   * Reports a success built from staged uploads. When the server finds them
   * unusable (expired or used) and the lease still holds, they go up once
   * more; anything that ends the job here frees them.
   */
  private async deliver(
    job: SceneJob,
    hold: Hold,
    what: string,
    uploads: Upload[],
    result: (uploads: Upload[]) => Pick<CompletePayload, 'bake' | 'render' | 'export'>,
    resend: () => Promise<Sent>,
  ): Promise<JobOutcome> {
    for (let resent = false; ; resent = true) {
      const reported = await this.report(job, { claim_token: job.claim_token, outcome: 'succeeded', ...result(uploads) })
      if (
        reported.state === 'lost' ||
        reported.state === 'abandoned' ||
        (job.kind === 'export_shots' && reported.state === 'completed' && reported.completion.state === 'failed')
      ) {
        this.discard(uploads)
      }
      if (reported.state !== 'unavailable') return reported
      if (hold.lost()) return { state: 'lost' }
      if (resent) return this.fail(job, 'host_error', `${what}上传后无法使用`)
      const again = await resend()
      if (hold.lost()) {
        this.discard(again.uploads)
        return { state: 'lost' }
      }
      if (!again.ok) {
        this.discard(again.uploads)
        if (again.cause instanceof ExportSizeLimitError) return this.fail(job, 'host_error', again.cause.message)
        return this.fail(job, 'host_error', `${what}上传失败：${reason(again.cause)}`)
      }
      uploads = again.uploads
    }
  }

  /**
   * Nothing was handed on (the commit point, host/render.ts): not the job's
   * failure, nor the scene's. It goes back to the queue when the lease runs
   * out, for this page once it has a device again or for another.
   */
  private deviceLost(): JobOutcome {
    this.deps.deviceLost()
    return { state: 'abandoned', reason: '渲染设备丢失' }
  }

  private async fail(job: SceneJob, code: JobErrorCode, message: string): Promise<JobOutcome> {
    const reported = await this.report(job, {
      claim_token: job.claim_token,
      outcome: 'failed',
      error: { code, message: clip(message) },
    })
    return reported.state === 'unavailable' ? { state: 'abandoned', reason: '提交失败结果时上传不可用' } : reported
  }

  /**
   * Sends the result under one operation ID, so a retry after a lost
   * response replays the recorded receipt instead of completing twice.
   */
  private async report(job: SceneJob, payload: CompletePayload): Promise<Reported> {
    const operation = crypto.randomUUID()
    const createdAt = new Date().toISOString()
    for (let attempt = 1; ; attempt++) {
      try {
        return { state: 'completed', completion: await this.deps.api.complete(job.id, operation, createdAt, payload) }
      } catch (err) {
        if (err instanceof ApiError) {
          if (err.code === 'creative_upload_unavailable') return { state: 'unavailable' }
          if (err.status === 409 || err.status === 404) return { state: 'lost' }
          // The server refused this result's shape; tell the assistant rather than let the job loop.
          if (err.status < 500 && payload.outcome === 'succeeded') return this.fail(job, 'host_error', `结果没有被接受：${err.message}`)
          if (err.status < 500) return { state: 'abandoned', reason: err.message }
        }
        if (attempt >= completeAttempts) return { state: 'abandoned', reason: reason(err) }
        await this.deps.ticker.wait(1000 * 2 ** (attempt - 1)).catch(() => {})
      }
    }
  }

  private discard(uploads: Upload[]) {
    for (const u of uploads) void this.deps.discard(u).catch(() => {})
  }
}

async function uploadOne(deps: Pick<BakeDeps, 'upload'>, file: File, signal: AbortSignal): Promise<Sent> {
  try {
    return { ok: true, uploads: [await deps.upload(file, { kind: 'image', mime: 'image/jpeg' }, signal)] }
  } catch (cause) {
    return { ok: false, cause, uploads: [] }
  }
}

function exportPlan(request: Record<string, unknown>): ExportPlan | null {
  const { camera_object_ids: cameras, marker_ids: markers, passes, transparent_background: transparent, frame } = request
  const strings = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'string')
  if (!strings(passes)) return null
  if ('transparent_background' in request && transparent !== undefined && typeof transparent !== 'boolean') return null
  if ('frame' in request && frame !== undefined && (typeof frame !== 'number' || !Number.isInteger(frame) || frame < 0 || frame > MAX_TIMELINE_FRAME)) return null
  const override = typeof transparent === 'boolean' ? { transparentBackground: transparent } : {}
  // By shot or by camera, never both (data: 场景时间线「客户端任务的分镜字段」).
  if (strings(markers)) {
    if (frame !== undefined) return null
    return { cameraObjectIDs: [], markerIDs: markers, passes: passes as ExportPass[], ...override }
  }
  if (!strings(cameras)) return null
  return { cameraObjectIDs: cameras, ...(typeof frame === 'number' ? { frame } : {}), passes: passes as ExportPass[], ...override }
}

function bakeInput(request: Record<string, unknown>): CompileInput | null {
  const { code, params, lib_version: libVersion } = request
  if (typeof code !== 'string' || typeof libVersion !== 'number') return null
  if (params !== null && params !== undefined && !isRecord(params)) return null
  return { code, params: params ?? {}, libVersion }
}

/** The instance whose model a bake replaces; none when it adds an object. */
function replacedObject(request: Record<string, unknown>): string | null {
  const { target } = request
  return isRecord(target) && typeof target.object_id === 'string' ? target.object_id : null
}

function bakeResult(baked: Baked, carried: Carried): NonNullable<CompletePayload['bake']> {
  const { mount, params_schema, params } = baked.module
  return {
    glb_upload_id: baked.model.id,
    thumbnail_upload_id: baked.thumbnail.id,
    manifest: baked.manifest,
    module: { mount, params_schema, params },
    ...(carried.faces ? { faces: carried.faces } : {}),
  }
}

/**
 * What a failed bake tells the assistant. Its code is the assistant's to
 * fix; the page's own failures (sandbox not starting, WebGL, uploads) are
 * host errors.
 */
export function bakeFailure(out: Extract<BakeOutcome, { ok: false; stopped?: false }>): [JobErrorCode, string] {
  if (out.stage === 'thumbnail') return ['host_error', `缩略图生成失败：${reason(out.cause)}`]
  if (out.stage === 'upload') return ['host_error', `模型文件上传失败：${reason(out.cause)}`]
  return compileFailure(out.error)
}

export function compileFailure(error: CompileError): [JobErrorCode, string] {
  if (error.host) return ['host_error', error.message]
  const at = error.line === undefined ? '' : `第 ${error.line} 行${error.column === undefined ? '' : `第 ${error.column} 列`}：`
  const code: JobErrorCode = error.kind === 'timeout' ? 'compile_timeout' : error.kind === 'limit' ? 'limit_exceeded' : 'compile_error'
  return [code, at + error.message]
}

function reason(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function clip(message: string): string {
  return message.length > maxErrorChars ? message.slice(0, maxErrorChars - 1) + '…' : message
}
