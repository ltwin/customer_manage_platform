import { ImageGpuDevice } from '../src/creative-image/engine/device.ts'
import { setAuthenticated } from '../src/auth/session.ts'
import { TileWorkerPool } from '../src/creative-image/workers/pool.ts'
import { comparisonBytes } from '../src/creative-image/workers/pixelResolution.ts'
import { preparePixelReview } from '../src/creative-image/state/pixelReviewSession.ts'

// The proposal and the current root are from two independent production
// rendering paths over the same immutable head. No publication from this probe.
setAuthenticated({ access_token: 'qa', expires_in: 600, token_type: 'Bearer' }, { id: 'acc_e2e_1' })
window.benchReview = async ({ document, revision, layerID, canvas, base, proposal, head }) => {
  const pool = new TileWorkerPool(2)
  let peak = 0, compared = 0, decoded = 0
  const merge = pool.resolvePixels.bind(pool)
  pool.resolvePixels = (input, signal) => {
    peak = Math.max(peak, comparisonBytes(input))
    compared++
    return merge(input, signal)
  }
  const decode = pool.fetchAndDecodeTile.bind(pool)
  pool.fetchAndDecodeTile = async (...args) => {
    const result = await decode(...args)
    decoded += result.pixels.byteLength
    return result
  }
  try {
    const start = performance.now()
    const review = await preparePixelReview({
      binding: { account: 'acc_e2e_1', document, revision, layerID, face: 'image', canvasID: 'qa',
        nodeID: document.replace('doc_', 'node_'), sessionID: 'trial' },
      pixel: { format: 'rgba8', offset_x: 0, offset_y: 0, default: 0, historyComplete: true,
        base, proposal, head, intermediate: [], protections: [] },
      state: { canvas, layers: [{ id: layerID }] }, tabID: 'trial', pool,
    }, new AbortController().signal)
    const reviewMs = performance.now() - start
    const first = { reviewMs, conflictPixels:review.conflictPixels, peak, compared, decoded }
    const { blocks } = await review.preview()
    return { ...first, previewMs:performance.now()-start, previewBlocks:blocks.size,
      previewExtraBytes:decoded-first.decoded, peak }
  } finally { pool.dispose() }
}

// Same boundary as I2_OUTBOX_BENCH. Feed the five actual uploaded tiles
// from this burst and keep the coalescing/candidate HTTP timing separate.
window.benchOutbox = async ids => {

  const gpu = new ImageGpuDevice()
  const { budget } = await gpu.initialize('auto')
  const pool = new TileWorkerPool(budget.workerCount)
  try {
    const tickets = await fetch('/api/v1/creative/image-tiles/read-tickets', {
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({tile_ids:ids}),
    })
    const tiles = await Promise.all((await tickets.json()).items.map(async ({url})=>{
      const decoded = await pool.fetchAndDecodeTile(url,{expectedWidth:512,expectedHeight:512,expectedFormat:'rgba8'})
      return decoded.pixels
    }))
    const samples=[]
    for (let i=0;i<=20;i++) {
      const operationID = crypto.randomUUID()
      const start = performance.now()
      const hashes = await Promise.all(tiles.map(async (tile,n)=>{
        tile[i*4] ^= 255
        const { sha256 } = await pool.encodeTile(tile,512,512,'rgba8',{
          accountID:'probe',documentID:'fixture',tabSessionID:'i5',operationID,tileKey:n+'_0',
        })
        return sha256
      }))
      const response = await fetch('/api/v1/i5-outbox-ack', {
        method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(hashes),
      })
      if ((await response.json()).accepted!==5) throw new Error('Incomplete receipt')
      if (i>0) samples.push(performance.now()-start)
      await pool.deleteOpfsOperation('probe','fixture','i5',operationID)
    }
    return {workers:pool.workerCount,samples}
  } finally {
    pool.dispose()
    gpu.dispose()
  }
}
