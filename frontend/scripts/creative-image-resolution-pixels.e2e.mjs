// Local synthetic LTI1 tiles only. Exercise both comparison messages in a real worker.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { createServer } from 'vite'

const server = await createServer({
  configFile: false,
  cacheDir: 'node_modules/.vite-image-resolution',
  server: { host: '127.0.0.1', port: 0, hmr: false },
  optimizeDeps: { noDiscovery: true, include: ['fflate'] },
})
let browser
try {
  await server.listen()
  browser = await chromium.launch(process.env.CHROME_EXECUTABLE_PATH
    ? { executablePath: process.env.CHROME_EXECUTABLE_PATH } : { channel: 'chrome' })
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await page.route('**/image-resolution', route => route.fulfill({ contentType: 'text/html', body: '<main></main>' }))
  await page.goto(new URL('image-resolution', server.resolvedUrls.local[0]).href)
  const report = await page.evaluate(async () => {
    const { TileWorkerPool } = await import('/src/creative-image/workers/pool.ts')
    const { resolvePixelFace, comparisonBytes } = await import('/src/creative-image/workers/pixelResolution.ts')
    const pool = new TileWorkerPool(2)
    try {
      const rows = []
      for (const format of ['rgba8','r8']) {
        const channels = format === 'rgba8' ? 4 : 1
        const manifests = new Map(), wires = new Map()
        const baseline = new Uint8Array(5 * channels).fill(127)
        for (const id of ['base','proposal','head','mid']) {
          const pixels = baseline.slice()
          if (id === 'proposal') for (const x of [0,1,2,3]) pixels[x * channels] = 51
          if (id === 'head') {
            pixels[channels * 2 - 1] = 78
            pixels[channels * 4] = 9
          }
          if (id === 'mid') pixels[channels * 2] = 70
          const {wire} = await pool.encodeTile(pixels,5,1,format)
          wires.set(id,wire)
          manifests.set(id,{
            pixel_format:format, tile_edge:512, bounds:{x:-514,y:-16,width:517,height:1},
            tiles:[{tx:1,ty:0,tile_id:id}],
          })
        }
        let reads = 0, output
        const input = {base:'base',proposal:'proposal',head:'head',historyComplete:true,intermediate:['mid'],manifests,
          format,defaultFill:0,protectedTiles:new Map([['1,0',new Uint8Array([0,0,0,1,0])]])}
        const options = {
          pool,
          async load(id,cell) {
            reads++
            return (await pool.decodeTile(wires.get(id), {
              expectedWidth:cell.width,expectedHeight:cell.height,expectedFormat:cell.format,
            })).pixels
          },
          async stage(cell,tile) {
            output = {x:cell.x,y:cell.y,pixels:[...tile.pixels],mask:[...tile.conflicts]}
            return 'merged'
          },
        }
        await resolvePixelFace({...input,head:'base',intermediate:[],protectedTiles:undefined},options)
        const skipped = reads
        const result = await resolvePixelFace(input,options)
        rows.push({format,reads,skipped,conflicts:result.conflictPixels,output})
      }
      const bytes = new Uint8Array(512 * 512 * 4)
      const input = { width:512,height:512,format:'rgba8',base:bytes,proposal:bytes,head:bytes,
        protectedMask:new Uint8Array(512 * 512) }
      const first = pool.resolvePixels(input)
      const refused = await pool.resolvePixels(input).then(()=>false,e=>e.message.includes('预算'))
      await first
      const third = await pool.resolvePixels(input)
      return { rows, refused, peak:comparisonBytes(input), bytes:bytes.byteLength, again:third.conflictPixels }
    } finally {
      pool.dispose()
    }
  })
  assert.deepEqual(errors, [])
  assert.equal(report.refused, true)
  assert.ok(report.peak <= 8 * 1024 * 1024)
  assert.equal(report.bytes, 512 * 512 * 4)
  assert.equal(report.again, 0)
  for (const { format, reads, skipped, conflicts, output } of report.rows) {
    assert.deepEqual([reads,skipped,conflicts,output.x,output.y], [4,0,3,-2,-16])
    assert.deepEqual(output.mask,[0,255,255,255,0])
    assert.deepEqual(output.pixels, format === 'r8' ? [51,78,127,127,9] :
      [51,127,127,127, 127,127,127,78, 127,127,127,127, 127,127,127,127, 9,127,127,127])
  }
  console.log(JSON.stringify(report))
} finally {
  await browser?.close()
  await server.close()
}
