import { isAdjustment, type Adjustment } from './state/adjustment.ts'
import type { components } from '../api/schema'
import { isTransientImageError } from './host/transient.ts'
import { ApiError, request } from '../api/transport.ts'
import { authorizedFetch, getAuthSnapshot } from '../auth/session.ts'
import { currentAccount, read } from '../creative-canvas/editor/api.ts'
import { invalidateReads } from '../creative-canvas/editor/readCache.ts'
import { runTileTasks } from './workers/tileTasks.ts'
import { TILE_EDGE_DEFAULT, type PixelFormat } from './workers/protocol.ts'

export type ImageDocument = Omit<components['schemas']['CreativeImageDocument'], 'image'> & { image: ImageState }
export type ImageState = Omit<components['schemas']['CreativeImageState'], 'layers'> & { layers: ImageLayer[] }
export type ImageCanvas = components['schemas']['CreativeImageCanvas']
export type ImageOrigin = components['schemas']['CreativeImageOrigin']
export type ImageLayer = Omit<components['schemas']['CreativeImageLayer'], 'adjustment'> & { adjustment?: Adjustment }
export type ImageMask = components['schemas']['CreativeImageMask']
export type ImageMaskProperties = components['schemas']['CreativeImageMaskProperties']
export type ImageBounds = components['schemas']['CreativeImageBounds']
export type ImageManifest = components['schemas']['CreativeImageManifest']
export type ImageSlot = components['schemas']['CreativeImageSlot']
export type ImageCoordinate = components['schemas']['CreativeImageCoordinate']
export type ImageTileDescriptor = components['schemas']['CreativeImageTileDescriptor']
export type ImageTileUploadItem = components['schemas']['CreativeImageTileUploadItem']
export type ImageTileResult = components['schemas']['CreativeImageTileResult']
export type ImageTileTicket = components['schemas']['CreativeImageTicket']
export type ImageInputPayload = components['schemas']['CreativeImageSelectionPayload']
export type ImageInputResult = components['schemas']['CreativeImageInputResult']
export type ImagePreviewPayload = components['schemas']['CreativeImagePreviewPayload']
export type ImagePreviewResult = components['schemas']['CreativeImagePreviewResult']
export type ImageExportPayload = components['schemas']['CreativeImageExportPayload']
export type ImageExportResult = components['schemas']['CreativeImageExportResult']
export type CommandReceipt = components['schemas']['CreativeDocumentCommandResult']
export type DocumentCommandPayload = components['schemas']['CreativeDocumentCommandPayload']
export type RevisionPage = components['schemas']['CreativeDocumentRevisionPage']
export type RevisionView = components['schemas']['CreativeDocumentRevisionView']
export type RevisionItem = components['schemas']['CreativeDocumentRevisionItem']
export type PartAuthorization = components['schemas']['CreativeUploadPartAuthorization']

const documentPath = (id: string) => `/documents/${encodeURIComponent(id)}`

export type ProjectMaterial = components['schemas']['CreativeImageMaterial']
export type MaterialSource = components['schemas']['CreativeImageMaterialSource']
export type MaterialPatch = components['schemas']['CreativeImageMaterialPatch']
export type MaterialChoice = components['schemas']['CreativeImageMaterialSelection']
export type MaterialOperation =
  | { op: 'put_image_material'; entries: MaterialPatch[]; base_document_revision?: string }
  | { op: 'remove_image_material'; entry_id: string }
export type ImageReader = 'affine-v1' | 'masks-v1' | 'adjustments-v1' | 'adjustments-v2' | 'paint-v1' | 'composite-v1'

function imageRenderPath(path: string, capability: ImageReader = 'composite-v1') {
  return path + (path.includes('?') ? '&' : '?') + 'image_render=' + capability
}

export type PaintSource = components['schemas']['CreativeImagePaintDetail'] & { layer_id: string }

export async function readPaintSource(doc: string, revision: string, layerID: string, face: 'image' | 'mask',
  signal: AbortSignal): Promise<PaintSource> {
  const query = new URLSearchParams({ revision, layer_id: layerID, face, brush_features: 'fine-v1,studio-v1,contour-v1' })
  const source = await read<components['schemas']['CreativeImagePaintDetail']>(
    imageRenderPath(documentPath(doc) + '/paint-source?' + query), signal)
  if (source.face !== face) throw new Error('绘画来源不匹配，请重新打开')
  return { ...source, layer_id: layerID }
}

const BASE64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

/** Generates a layer ID matching backend regex `^lyr_[A-Za-z0-9_-]{21}$`. */
export function generateLayerID(): string {
  const bytes = new Uint8Array(21)
  crypto.getRandomValues(bytes)
  let suffix = ''
  for (let i = 0; i < 21; i++) {
    suffix += BASE64URL_ALPHABET[bytes[i]! & 63]!
  }
  return `lyr_${suffix}`
}

export async function readImageDocument(
  id: string,
  signal?: AbortSignal,
): Promise<ImageDocument> {
  const doc = await read<components['schemas']['CreativeDocument']>(imageRenderPath(documentPath(id)), signal)
  if (doc.type_key !== 'layered_image') {
    throw new Error('这不是分层图像文档')
  }
  if (!!doc.image.composition !== !!doc.unit_revs['cg:materials']) throw new Error('工程素材与文档版本不一致，请重新打开')
  return { ...doc, image: decodeRunImage(doc.image) }
}

export function decodeRunImage(image: components['schemas']['CreativeImageState']): ImageState {
  if (image.composition !== undefined && (image.composition?.version !== 1 || !image.composition.materials ||
    typeof image.composition.materials !== 'object' || Array.isArray(image.composition.materials))) {
    throw new Error('工程素材格式不受支持，请升级后重新打开')
  }
  const layers = image.layers.map((layer): ImageLayer => {
    const { adjustment, ...rest } = layer
    if (layer.kind === 'adjustment' && isAdjustment(adjustment)) return { ...rest, adjustment }
    if (layer.kind === 'adjustment' || adjustment !== undefined) throw new Error('调整图层参数不完整，请刷新文档')
    return rest
  })
  return { ...image, layers }
}

export function imageCommandReader(payload: DocumentCommandPayload, reader: ImageReader = 'composite-v1'): ImageReader {
  // Old outbox requests have frozen idempotency keys and no positioning
  // dependencies. Replaying them must not invent versions from a newer head.
  const legacyPixels = payload.operations.some((op) =>
    op.op === 'set_layer_pixels' && typeof op.id === 'string' &&
    (!payload.expected?.canvas || !payload.expected['layer:' + op.id]))
  return legacyPixels ? 'affine-v1' : reader
}

export function commandImageDocument(
  account: string,
  id: string,
  operationID: string,
  createdAt: string,
  payload: DocumentCommandPayload,
  keepalive = false,
  reader?: ImageReader,
): Promise<CommandReceipt> {
  if (currentAccount() !== account) {
    return Promise.reject(new Error('账号已变化，请重新登录原账号'))
  }
  const body = JSON.stringify({
    operation_id: operationID,
    client_created_at: createdAt,
    payload,
  })
  const before = getAuthSnapshot()
  return request<CommandReceipt>(imageRenderPath(`/creative${documentPath(id)}/commands`, imageCommandReader(payload, reader)), {
    method: 'POST',
    headers: { 'Idempotency-Key': operationID },
    body,
    keepalive: keepalive && body.length < 60_000,
  }).then((value) => {
    if (
      currentAccount() !== account ||
      getAuthSnapshot().sessionEpoch !== before.sessionEpoch
    ) {
      throw new Error('登录会话已变化；修改是否保存需要重新确认')
    }
    invalidateReads()
    return value
  })
}

export function readImageRevisions(
  id: string,
  cursor: string | null,
  signal?: AbortSignal,
  filter: { since?: string; limit?: number } = {},
): Promise<RevisionPage> {
  const query = new URLSearchParams({ limit: String(filter.limit ?? 50) })
  if (cursor) query.set('cursor', cursor)
  if (filter.since) query.set('since_revision', filter.since)
  return read<RevisionPage>(`${documentPath(id)}/revisions?${query}`, signal)
}

export function readImageRevision(
  id: string,
  revision: string,
  units?: readonly string[],
  signal?: AbortSignal,
): Promise<RevisionView> {
  const suffix = units && units.length > 0 ? `?units=${encodeURIComponent(units.join(','))}` : ''
  return read<RevisionView>(
    imageRenderPath(`${documentPath(id)}/revisions/${encodeURIComponent(revision)}${suffix}`),
    signal,
  )
}

export async function lookupImageTiles(
  documentID: string,
  items: readonly ImageTileDescriptor[],
  signal?: AbortSignal,
): Promise<components['schemas']['CreativeImageTileResults']> {
  const out: ImageTileResult[] = []
  let formats: string[] | undefined
  for (let i = 0; i < items.length; i += 256) {
    const batch = items.slice(i, i + 256)
    const res = await request<components['schemas']['CreativeImageTileResults']>(
      '/creative/image-tiles/lookup',
      {
        method: 'POST',
        signal,
        body: JSON.stringify({ document_id: documentID, items: batch }),
      },
    )
    if (res.items.length !== batch.length) throw new Error('分块查重响应不完整')
    formats = i === 0 ? res.source_formats : formats?.filter((type) => res.source_formats?.includes(type))
    out.push(...res.items)
  }
  return { items: out, source_formats: formats }
}

export async function importImageSource(documentID: string, digest: string,
  source: { blob: Blob; revision?: string }, signal: AbortSignal) {
  const query = new URLSearchParams({ pixel_digest: digest })
  if (source.revision) query.set('revision_id', source.revision)
  const response = await authorizedFetch(`/api/v1/creative${documentPath(documentID)}/image-import?${query}`, {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream' },
    body: source.revision ? undefined : source.blob, signal,
  })
  // Older instances in a rolling deploy and upstream body limits can
  // decline this optimization. Authorization and quota failures are final.
  if ([404, 405, 413, 415, 501].includes(response.status)) return false
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    throw new ApiError(response.status, body?.error?.code ?? 'image_import', body?.error?.message ?? `原图保存失败（${response.status}）`)
  }
  const result: components['schemas']['CreativeImageImportResult'] = await response.json()
  return result.status === 'ready'
}

export function createImageTileUploads(
  account: string,
  documentID: string,
  operationID: string,
  createdAt: string,
  items: readonly ImageTileUploadItem[],
  signal?: AbortSignal,
): Promise<ImageTileResult[]> {
  if (currentAccount() !== account) {
    return Promise.reject(new Error('账号已变化，请重新登录原账号'))
  }
  return request<components['schemas']['CreativeImageTileResults']>(
    '/creative/image-tiles/uploads',
    {
      method: 'POST',
      signal,
      headers: { 'Idempotency-Key': operationID },
      body: JSON.stringify({
        operation_id: operationID,
        client_created_at: createdAt,
        payload: { document_id: documentID, items },
      }),
    },
  ).then((res) => res.items)
}

export function completeImageTileUploads(
  account: string,
  operationID: string,
  createdAt: string,
  uploadIDs: readonly string[],
  signal?: AbortSignal,
): Promise<ImageTileResult[]> {
  if (currentAccount() !== account) {
    return Promise.reject(new Error('账号已变化，请重新登录原账号'))
  }
  return request<components['schemas']['CreativeImageTileResults']>(
    '/creative/image-tiles/uploads/complete',
    {
      method: 'POST',
      signal,
      headers: { 'Idempotency-Key': operationID },
      body: JSON.stringify({
        operation_id: operationID,
        client_created_at: createdAt,
        payload: { upload_ids: uploadIDs },
      }),
    },
  ).then((res) => res.items)
}

export async function issueImageTileTickets(
  tileIDs: readonly string[],
  signal?: AbortSignal,
): Promise<ImageTileTicket[]> {
  const unique = [...new Set(tileIDs)]
  const out: ImageTileTicket[] = []
  for (let i = 0; i < unique.length; i += 256) {
    const batch = unique.slice(i, i + 256)
    const res = await request<components['schemas']['CreativeImageTickets']>(
      '/creative/image-tiles/read-tickets',
      {
        method: 'POST',
        signal,
        body: JSON.stringify({ tile_ids: batch }),
      },
    )
    out.push(...res.items)
  }
  return out
}

export async function createImageManifest(
  input: components['schemas']['CreativeImageManifestRequest'],
  signal?: AbortSignal,
): Promise<string> {
  const res = await request<components['schemas']['CreativeImageManifestRoot']>(
    '/creative/image-manifests',
    {
      method: 'POST',
      signal,
      body: JSON.stringify(input),
    },
  )
  return res.manifest_id
}

export async function batchGetImageManifests(
  manifestIDs: readonly string[],
  signal?: AbortSignal,
): Promise<Record<string, ImageManifest>> {
  const unique = [...new Set(manifestIDs.filter(Boolean))]
  const out: Record<string, ImageManifest> = {}
  for (let i = 0; i < unique.length; i += 256) {
    const batch = unique.slice(i, i + 256)
    const res = await request<components['schemas']['CreativeImageManifests']>(
      '/creative/image-manifests/batch-get',
      {
        method: 'POST',
        signal,
        body: JSON.stringify({ manifest_ids: batch }),
      },
    )
    Object.assign(out, res.manifests)
  }
  return out
}

async function imageDecision<T>(
  account: string, documentID: string,
  route: 'image-resolutions' | `image-resolutions/${string}/decisions` | 'image-inputs' | 'image-protections' | 'image-run-decisions',
  body: ImageResolutionRequest | ImageResolutionStartRequest | components['schemas']['CreativeImageRunDecisionRequest'] |
    components['schemas']['CreativeImageInputRequest'] | components['schemas']['CreativeImageProtectionRequest'],
  signal?: AbortSignal,
): Promise<T> {
  if (currentAccount() !== account) throw new Error('账号已变化，请重新登录原账号')
  const epoch = getAuthSnapshot().sessionEpoch
  const result = await request<T>(imageRenderPath(`/creative${documentPath(documentID)}/${route}`), {
    method: 'POST', signal, headers: { 'Idempotency-Key': body.operation_id }, body: JSON.stringify(body),
  })
  if (currentAccount() !== account || getAuthSnapshot().sessionEpoch !== epoch)
    throw new Error('登录会话已变化，请切回原账号核对修改')
  return result
}

export function createImageInput(
  account: string, documentID: string, body: components['schemas']['CreativeImageInputRequest'], signal: AbortSignal,
) {
  return imageDecision<ImageInputResult>(account, documentID, 'image-inputs', body, signal)
}

export function protectImageStroke(
  account: string, documentID: string, body: components['schemas']['CreativeImageProtectionRequest'],
) {
  return imageDecision<components['schemas']['CreativeImageProtectionResult']>(account, documentID, 'image-protections', body)
}

export function publishImagePreview(
  account: string,
  documentID: string,
  operationID: string,
  createdAt: string,
  payload: ImagePreviewPayload,
  signal?: AbortSignal,
): Promise<ImagePreviewResult> {
  if (currentAccount() !== account) {
    return Promise.reject(new Error('账号已变化，请重新登录原账号'))
  }
  return request<ImagePreviewResult>(imageRenderPath(`/creative${documentPath(documentID)}/image-preview`), {
    method: 'POST',
    signal,
    headers: { 'Idempotency-Key': operationID },
    body: JSON.stringify({
      operation_id: operationID,
      client_created_at: createdAt,
      payload,
    }),
  }).then((res) => {
    invalidateReads()
    return res
  })
}

export function exportImageDocument(
  account: string,
  documentID: string,
  operationID: string,
  createdAt: string,
  payload: ImageExportPayload,
  signal?: AbortSignal,
): Promise<ImageExportResult> {
  if (currentAccount() !== account) {
    return Promise.reject(new Error('账号已变化，请重新登录原账号'))
  }
  return request<ImageExportResult>(imageRenderPath(`/creative${documentPath(documentID)}/image-exports`), {
    method: 'POST',
    signal,
    headers: { 'Idempotency-Key': operationID },
    body: JSON.stringify({
      operation_id: operationID,
      client_created_at: createdAt,
      payload,
    }),
  }).then((res) => {
    invalidateReads()
    return res
  })
}

// Network failures reject fetch with TypeError. Keep permission, quota,
// invalid input and version conflicts out of both retry loops.
export { isTransientImageError }

/** Direct PUT to presigned part URL without depending on response body or ETag. */
export async function uploadTilePart(
  part: PartAuthorization,
  wire: Uint8Array,
  signal?: AbortSignal,
): Promise<void> {
  const body = wire.buffer instanceof ArrayBuffer
    ? new Uint8Array(wire.buffer, wire.byteOffset, wire.byteLength)
    : new Uint8Array(wire)
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(part.url, {
        method: part.method,
        headers: part.headers,
        body,
        signal,
        credentials: 'omit',
      })
      if (!res.ok) {
        throw new ApiError(res.status, 'tile_put', `分块直传失败（${res.status}）`)
      }
      return
    } catch (err) {
      if (attempt >= 2 || signal?.aborted || !isTransientImageError(err)) throw err
      await new Promise((r) => setTimeout(r, 300 * (attempt + 1)))
    }
  }
}

export type PreparedUploadTile = {
  tx: number
  ty: number
  width: number
  height: number
  format: PixelFormat
  sha256: string
  wire: Uint8Array
}

/** Upload pre-checked misses. Preserve input order even if authorization races a cache hit. */
export async function uploadMissingImageTiles(
  account: string,
  documentID: string,
  missing: readonly PreparedUploadTile[],
  onProgress?: (done: number, total: number) => void,
  signal?: AbortSignal,
): Promise<string[]> {
  const ids = new Array<string>(missing.length)
  let sent = 0
  onProgress?.(sent, missing.length)
  for (let i = 0; i < missing.length; i += 64) {
    const batch = missing.slice(i, i + 64)
    const created = await createImageTileUploads(
      account,
      documentID,
      crypto.randomUUID(),
      new Date().toISOString(),
      batch.map((t) => ({
        tile_hash: t.sha256,
        pixel_format: t.format,
        width: t.width,
        height: t.height,
        declared_size: t.wire.byteLength,
      })),
      signal,
    )

    const toUpload: { index: number; tile: PreparedUploadTile; uploadID: string; part: PartAuthorization }[] = []
    for (let j = 0; j < batch.length; j++) {
      const tile = batch[j]!
      const item = created[j]
      if (item?.status === 'ready' && item.tile_id) {
        ids[i + j] = item.tile_id
        onProgress?.(++sent, missing.length)
      } else if (item?.upload_id && item.part) {
        toUpload.push({ index: i + j, tile, uploadID: item.upload_id, part: item.part })
      } else {
        throw new Error('分块上传授权响应缺少上传会话')
      }
    }

    if (toUpload.length > 0) {
      await runTileTasks(toUpload, 6, async (item) => {
        await uploadTilePart(item.part, item.tile.wire, signal)
        onProgress?.(++sent, missing.length)
      })
      const completed = await completeImageTileUploads(
        account,
        crypto.randomUUID(),
        new Date().toISOString(),
        toUpload.map((u) => u.uploadID),
        signal,
      )
      for (let j = 0; j < toUpload.length; j++) {
        const res = completed[j]
        if (!res?.tile_id) {
          throw new Error('分块完成结算未返回有效 tile_id')
        }
        ids[toUpload[j]!.index] = res.tile_id
      }
    }
  }
  return ids
}

/**
 * Deduplicates tiles by (sha256, format, width, height), queries lookup, uploads
 * missing tiles in <= 64 batches, completes them, and creates the immutable A2
 * manifest root. Returns manifest_id + full manifest object.
 */
export async function uploadTilesAndCreateManifest(args: {
  account: string
  documentID: string
  bounds: ImageBounds
  format: PixelFormat
  tileEdge?: 256 | 512
  tiles: readonly PreparedUploadTile[]
  onProgress?: (done: number, total: number) => void
  baseManifestID?: string
  remove?: readonly ImageCoordinate[]
  signal?: AbortSignal
}): Promise<{ manifestID: string; manifest: ImageManifest; tileIDByCoord: Map<string, string> }> {
  const { account, documentID, bounds, format, tileEdge = TILE_EDGE_DEFAULT as 512, tiles, baseManifestID, remove, signal } = args
  const keyOf = (t: { sha256: string; format: PixelFormat; width: number; height: number }) =>
    `${t.sha256}:${t.format}:${t.width}x${t.height}`

  const uniqueByKey = new Map<string, PreparedUploadTile>()
  for (const t of tiles) {
    const k = keyOf(t)
    if (!uniqueByKey.has(k)) uniqueByKey.set(k, t)
  }

  const uniqueList = [...uniqueByKey.values()]
  const resolvedTileID = new Map<string, string>()

  if (uniqueList.length > 0) {
    const { items: lookupRes } = await lookupImageTiles(
      documentID,
      uniqueList.map((t) => ({
        tile_hash: t.sha256,
        pixel_format: t.format,
        width: t.width,
        height: t.height,
      })),
      signal,
    )

    const missing: PreparedUploadTile[] = []
    for (let i = 0; i < uniqueList.length; i++) {
      const tile = uniqueList[i]!
      const res = lookupRes[i]
      if (res?.status === 'ready' && res.tile_id) {
        resolvedTileID.set(keyOf(tile), res.tile_id)
      } else {
        missing.push(tile)
      }
    }

    const ids = await uploadMissingImageTiles(account, documentID, missing, args.onProgress, signal)
    missing.forEach((t, i) => resolvedTileID.set(keyOf(t), ids[i]!))
  }

  const putSlots: ImageSlot[] = tiles.map((t) => {
    const id = resolvedTileID.get(keyOf(t))
    if (!id) throw new Error(`缺少分块 ID：${t.tx},${t.ty}`)
    return { tx: t.tx, ty: t.ty, tile_id: id }
  })
  putSlots.sort((a, b) => (a.ty !== b.ty ? a.ty - b.ty : a.tx - b.tx))

  const manifestID = await createImageManifest(
    {
      document_id: documentID,
      base_manifest_id: baseManifestID,
      tile_edge: tileEdge,
      pixel_format: format,
      bounds,
      put: putSlots,
      remove: remove ? [...remove] : undefined,
    },
    signal,
  )

  const tileIDByCoord = new Map<string, string>()
  for (const s of putSlots) {
    tileIDByCoord.set(`${s.tx},${s.ty}`, s.tile_id)
  }

  return {
    manifestID,
    manifest: {
      tile_edge: tileEdge,
      pixel_format: format,
      bounds,
      tiles: putSlots,
    },
    tileIDByCoord,
  }
}

export type ImageRunPage = components['schemas']['CreativeImageRunChanges']
export type ImageRunEntry = components['schemas']['CreativeImageRunEntry']
export type ImageRunDecision = components['schemas']['CreativeImageRunDecisionPayload']

export async function readRunPage(doc: string, run: string, signal: AbortSignal,
  params: { cursor: string } | { preview_key: string; plan_id: string } | null = null) {
  const query = new URLSearchParams({ run_id: run, ...params })
  const plan = await read<ImageRunPage>(imageRenderPath(documentPath(doc) + '/run-changes?' + query), signal)
  if (plan.type_key !== 'layered_image' || plan.document_id !== doc || plan.run_id !== run)
    throw new Error('文档或运行已变化，请刷新')
  return plan
}

export async function decideImageRun(account: string, id: string, payload: ImageRunDecision) {
  const result = await imageDecision<components['schemas']['CreativeImageRunDecisionResult']>(
    account, id, 'image-run-decisions', { payload, operation_id: crypto.randomUUID(), client_created_at: new Date().toISOString() })
  invalidateReads()
  return result
}

export type ImageResolutionStartRequest = components['schemas']['CreativeImageResolutionStartRequest']
export type ImageResolutionStart = components['schemas']['CreativeImageResolutionStartPayload']
export type ImageResolutionResult = components['schemas']['CreativeImageResolutionResult']
export type ImageResolution = components['schemas']['CreativeImageResolution']
export type ImageResolutionRequest = components['schemas']['CreativeImageResolutionDecisionRequest']

export async function startResolution(account: string, doc: string, body: ImageResolutionStartRequest, signal: AbortSignal) {
  const receipt = await imageDecision<ImageResolutionResult>(account, doc, 'image-resolutions', body, signal)
  return getResolution(account, doc, receipt.resolution_id, body.payload.at_revision, signal)
}

export async function getResolution(account: string, doc: string, id: string, at: string, signal: AbortSignal) {
  const path = documentPath(doc) + '/image-resolutions/' + encodeURIComponent(id)
  const review = await read<ImageResolution>(imageRenderPath(path), signal)
  if (review.resolution_id !== id || review.at_revision !== at ||
      currentAccount() !== account) throw new Error('对比版本已变化，请重新查看')
  return review
}

export async function decideResolution(account: string, doc: string, id: string, body: ImageResolutionRequest) {
  const result = await imageDecision<ImageResolutionResult>(account, doc,
    `image-resolutions/${encodeURIComponent(id)}/decisions`, body)
  invalidateReads()
  if (result.resolution_id !== id || result.at_revision !== body.payload.at_revision)
    throw new Error('回执不匹配，请刷新核对')
  return result
}
