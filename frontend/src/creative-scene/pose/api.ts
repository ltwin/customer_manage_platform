import type { components } from '../../api/schema'
import { ApiError } from '../../api/transport.ts'
import { read, send } from '../../creative-canvas/editor/api.ts'
import { uploadGenerated } from '../../creative-canvas/editor/media.ts'
import { getAuthSnapshot } from '../../auth/session.ts'

type CreateRequest = components['schemas']['CreateCreativePoseRequest']
type RevisionRequest = components['schemas']['SaveCreativePoseRevisionRequest']
type Result = components['schemas']['CreativeAssetCreateResult']
export type PoseWriteResult = Result
export type PoseAssetRow = components['schemas']['CreativeLibraryAsset']
export type PoseAssetTarget = components['schemas']['CreativeUploadAssetTarget']

export function createPoseAsset(account: string, body: CreateRequest, signal?: AbortSignal) {
  return send<Result>(account, '/assets/poses', JSON.stringify(body), body.operation_id, signal ?? AbortSignal.timeout(25_000))
}

export function savePoseRevision(account: string, assetID: string, body: RevisionRequest, signal?: AbortSignal) {
  return send<Result>(account, `/assets/${encodeURIComponent(assetID)}/pose-revisions`, JSON.stringify(body), body.operation_id, signal ?? AbortSignal.timeout(25_000))
}

export function listPoseAssets(filters: { q: string; group: string; tag: string }, cursor = '', signal?: AbortSignal) {
  const query = new URLSearchParams({ kind: 'pose', limit: '60' })
  if (filters.q.trim()) query.set('q', filters.q.trim())
  if (filters.group) query.set('group_id', filters.group)
  if (filters.tag) query.append('tag_ids', filters.tag)
  if (cursor) query.set('cursor', cursor)
  return read<components['schemas']['CreativeAssetPage']>(`/assets?${query}`, signal)
}

const revisions = new Map<string, Promise<components['schemas']['CreativePosePayload']>>()
let revisionEpoch: ReturnType<typeof getAuthSnapshot>['sessionEpoch'] | undefined

export function readPoseRevision(contentRevisionID: string) {
  const epoch = getAuthSnapshot().sessionEpoch
  if (epoch !== revisionEpoch) {
    revisions.clear()
    revisionEpoch = epoch
  }
  const cached = revisions.get(contentRevisionID)
  if (cached) return cached
  const request = read<components['schemas']['CreativeContentRevision']>(`/content-revisions/${encodeURIComponent(contentRevisionID)}`)
    .then(({ payload }) => {
      if (payload && 'pose' in payload && payload.pose) return payload.pose
      throw new Error('无法读取姿态内容')
    })
  revisions.set(contentRevisionID, request)
  const oldest = revisions.keys().next().value
  if (revisions.size > 120 && oldest) revisions.delete(oldest)
  void request.catch(() => {
    if (revisions.get(contentRevisionID) === request) revisions.delete(contentRevisionID)
  })
  return request
}

export async function stagePoseThumbnail(png: Blob) {
  const upload = await uploadGenerated(new File([png], 'pose.png', { type: 'image/png' }), { kind: 'image', mime: 'image/png' }, { kind: 'staged' })
  return upload.id
}

export function poseConflict(error: unknown) {
  return error instanceof ApiError && error.status === 409 && error.code === 'creative_revision_conflict'
}

export type PoseReplayEnvelope = Readonly<{ operationId: string; clientCreatedAt: string; thumbnailUploadId?: string }>

/** The submit closure freezes the payload, including the expected asset revision. */
export function poseWriteAttempt<T>(
  submit: (envelope: PoseReplayEnvelope) => Promise<T>,
  stage?: (renew: boolean) => Promise<string>,
) {
  let envelope: PoseReplayEnvelope | undefined
  let renew = false
  let createdAt = 0
  let definitive = false
  let unknownOutcome = false
  let inFlight: Promise<T> | undefined
  const run = async (mayRenew: boolean): Promise<T> => {
    if (!envelope) {
      const thumbnailUploadId = await stage?.(renew)
      createdAt = Math.max(Date.now(), createdAt + 1)
      envelope = { operationId: crypto.randomUUID(), clientCreatedAt: new Date(createdAt).toISOString(), thumbnailUploadId }
    }
    try {
      return await submit(envelope)
    } catch (error) {
      if (stage && error instanceof ApiError && error.status === 409 && error.code === 'creative_upload_unavailable') {
        envelope = undefined
        renew = true
        definitive = false
        unknownOutcome = false
        if (mayRenew) return run(false)
      } else if (error instanceof ApiError && error.status >= 400 && error.status < 500 &&
        error.status !== 408 && error.status !== 429 &&
        !(unknownOutcome && (error.status === 401 || error.status === 403))) {
        // A definite refusal allows the form to be corrected. Preserve the
        // staged upload for the next payload; it was never consumed.
        definitive = true
      } else {
        unknownOutcome = true
      }
      throw error
    }
  }
  return {
    run: () => inFlight ??= run(true).finally(() => { inFlight = undefined }),
    get pendingReplay() { return !!envelope && !definitive },
    get refused() { return definitive },
    get stagedThumbnail() { return envelope?.thumbnailUploadId },
  }
}

export function poseRequestFields({ operationId, clientCreatedAt }: PoseReplayEnvelope) {
  return { operation_id: operationId, client_created_at: clientCreatedAt }
}
