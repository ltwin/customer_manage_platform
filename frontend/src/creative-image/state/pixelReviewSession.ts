import { currentAccount } from '../../creative-canvas/editor/api.ts'
import { batchGetImageManifests, createImageManifest, issueImageTileTickets, uploadMissingImageTiles,
  type ImageManifest, type ImageState } from '../api.ts'
import { stageSharedSelection } from '../session.ts'
import { sha256Hex } from '../workers/lti1.ts'
import { resolvePixelFace, type ResolutionCell } from '../workers/pixelResolution.ts'
import type { TileWorkerPool } from '../workers/pool.ts'
import { SharedSelection, type ShareBinding } from './editRegion.ts'
import { indexProtection, ReviewMask, visibleConflict, type PixelReviewPlan } from './pixelReview.ts'

export type ReviewInput = { tabID?: string; pixel: PixelReviewPlan; binding: ShareBinding; state: ImageState; pool: TileWorkerPool; manifests?: ReadonlyMap<string, ImageManifest> }

export async function preparePixelReview(input: ReviewInput, signal: AbortSignal) {
  const { binding, pixel, state, pool } = input
  const { document: documentID, account, canvasID, nodeID, revision, layerID, face } = binding
  const { width, height } = state.canvas
  const check = () => {
    signal.throwIfAborted()
    if (currentAccount() !== account) throw new Error('账号已变化，请重新打开对比')
  }
  check()
  const ids = [pixel.base, pixel.proposal, pixel.head, ...pixel.intermediate].filter((v): v is string => v !== null)
  const manifests = new Map(input.manifests)
  const missing = ids.filter(id => !manifests.has(id))
  for (const [id, m] of Object.entries(await batchGetImageManifests(missing, signal))) manifests.set(id, m)
  const plan = { ...pixel, manifests, defaultFill: pixel.default }
  const protection = indexProtection(pixel, state.canvas)
  const load = async (id: string, cell: ResolutionCell) => {
    check()
    const options = { expectedWidth: cell.width, expectedHeight: cell.height, expectedFormat: cell.format,
      cleanCache: { accountID: account, tileID: id }, signal }
    try {
      return (await pool.fetchAndDecodeTile(null, options)).pixels
    } catch {
      check()
      const [ticket] = await issueImageTileTickets([id], signal)
      if (!ticket || ticket.tile_id !== id) throw new Error('未取得原图分块')
      return (await pool.fetchAndDecodeTile(ticket.url, options)).pixels
    }
  }
  const io = { load, pool, signal, protection }
  const mask = new ReviewMask()
  const { conflictPixels } = await resolvePixelFace(plan, {
    ...io,
    // Preview is read-only. Discard this manifest, retain only the conflict planes.
    async stage(cell, tile) {
      if (tile.conflictPixels) {
        const patch = visibleConflict(cell, tile.conflicts, pixel, state.canvas)
        if (patch) mask.add(cell, patch)
      }
      return 'preview'
    },
  })
  const fingerprint = JSON.stringify([account, input.tabID, documentID, canvasID, nodeID, revision, layerID, face, width, height, pixel])
  const key = 'image-review-' + await sha256Hex(new TextEncoder().encode(fingerprint))
  check()

  // Re-evaluate the same immutable inputs, never a refreshed head. No staged
  // tile becomes visible until the subsequent decision is validated and adopted.
  async function stage() {
    check()
    const result = await resolvePixelFace(plan, {
      ...io, region: mask.region,
      async stage(cell, { pixels }) {
        if (!pixels.some(v => v !== pixel.default)) return null
        const { width, height, format, tx, ty } = cell
        const encoded = await pool.encodeTile(pixels, width, height, format)
        check()
        const [id] = await uploadMissingImageTiles(account, documentID, [
          { ...encoded, width, height, format, tx, ty },
        ], undefined, signal)
        if (!id) throw new Error('合并分块未上传，请重试')
        return id
      },
    })
    check()
    if (result.conflictPixels !== conflictPixels) throw new Error('冲突范围已变化，请重新对比')
    const m = result.manifest
    const candidate_root_id = m && await createImageManifest({
      document_id: documentID, bounds: m.bounds, tile_edge: m.tile_edge, pixel_format: m.pixel_format, put: m.tiles,
    }, signal)
    check()
    if (!conflictPixels) return { candidate_root_id }
    // Explicit zero coverage means "keep current" everywhere in dispute.
    const selection = await pool.select(null, { width, height }, {
      type: 'mask', op: 'replace', background: 0, tiles: mask.selected(),
    }, signal)
    const draft = new SharedSelection(binding, state, selection)
    try {
      const input = await stageSharedSelection(draft, pool, crypto.randomUUID(), new Date().toISOString(), signal)
      check()
      return { candidate_root_id, region_input_id: input.input_id }
    } finally {
      draft.remove()
    }
  }
  return { mask, key, stage, conflictPixels }
}
