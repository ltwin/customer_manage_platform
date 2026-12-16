import { checkImageSize, type Size } from './placement.ts'
import { align256 } from '../engine/geometry.ts'
import { StreamingPngEncoder } from '../workers/pngCodec.ts'
import { TILE_EDGE_DEFAULT } from '../workers/protocol.ts'

export type DecodedTileSlice = Size & { tx: number; ty: number; pixels: Uint8Array }
export type DecodedTileBatch = { tiles: DecodedTileSlice[]; scanned: number; total: number }

const BATCH_BYTES = 32 * 1024 * 1024
const READBACK_GROUP = 4

// Keep the bitmap alive only while the consumer is pulling batches, including
// early returns, device loss and failed requests.
export async function withImageTiles<T>(
  blob: Blob,
  device: GPUDevice | null,
  resize: Size | undefined,
  consume: (size: Size, batches: AsyncIterable<DecodedTileBatch>) => Promise<T>,
): Promise<T> {
  const bitmap = await createImageBitmap(blob, {
    imageOrientation: 'from-image',
    ...(resize && { resizeWidth: resize.width, resizeHeight: resize.height, resizeQuality: 'high' }),
    premultiplyAlpha: 'none',
    colorSpaceConversion: 'default',
  })
  try {
    checkImageSize(bitmap)
    return await consume({ width: bitmap.width, height: bitmap.height }, sliceBitmap(bitmap, device))
  } finally {
    if (bitmap.width) bitmap.close()
  }
}

// Some bitmap/GPU paths round-trip through premultiplied channels even when
// straight alpha is requested. Detect the loss before uploading a large file.
// The server still compares every tile for each original it actually receives.
const pngFidelity = new WeakMap<GPUDevice, Promise<boolean>>()

async function probePngFidelity(device: GPUDevice) {
  const pixels = Uint8Array.of(17, 99, 201, 0, 19, 123, 177, 1, 81, 132, 47, 128, 65, 23, 212, 255)
  const encoder = new StreamingPngEncoder(4, 1, 1024, 0)
  encoder.pushStrip(pixels, 1)
  const png = new Blob([new Uint8Array(encoder.finish())], { type: 'image/png' })
  return withImageTiles(png, device, undefined, async (_, batches) => {
    for await (const batch of batches) {
      const actual = batch.tiles[0]?.pixels
      return actual?.length === pixels.length && pixels.every((v, i) => v === actual[i])
    }
    return false
  })
}

export async function importSourceFor(blob: Blob, device: GPUDevice | null, revision?: string) {
  if (blob.type === 'image/png') {
    if (!device) return undefined
    let exact = pngFidelity.get(device)
    if (!exact) {
      exact = probePngFidelity(device).catch(() => false)
      pngFidelity.set(device, exact)
    }
    if (!await exact) return undefined
  }
  return { blob, revision }
}

type TileRect = Omit<DecodedTileSlice, 'pixels'>

// Bound the amount read ahead even when most of the source is transparent.
// 64 is the upload authorization limit. Count bytes before allocating pixels.
export function* imageTileGroups(size: Size): Generator<TileRect[]> {
  const edge = TILE_EDGE_DEFAULT
  let group: TileRect[] = []
  let bytes = 0
  for (let ty = 0; ty * edge < size.height; ty++) {
    for (let tx = 0; tx * edge < size.width; tx++) {
      const width = Math.min(edge, size.width - tx * edge)
      const height = Math.min(edge, size.height - ty * edge)
      const length = width * height * 4
      if (bytes + length > BATCH_BYTES || group.length === 64) {
        yield group
        group = []
        bytes = 0
      }
      group.push({ tx, ty, width, height })
      bytes += length
    }
  }
  if (group.length) yield group
}

async function* sliceBitmap(bitmap: ImageBitmap, device: GPUDevice | null): AsyncGenerator<DecodedTileBatch> {
  const total = Math.ceil(bitmap.width / TILE_EDGE_DEFAULT) * Math.ceil(bitmap.height / TILE_EDGE_DEFAULT)
  const fallback = device ? null : canvasReader(bitmap)
  let scanned = 0
  for (const group of imageTileGroups(bitmap)) {
    const tiles: DecodedTileSlice[] = []
    if (device) {
      for (let i = 0; i < group.length; i += READBACK_GROUP) {
        tiles.push(...await readGpuTiles(bitmap, device, group.slice(i, i + READBACK_GROUP)))
      }
    } else {
      for (const rect of group) {
        const pixels = fallback!(rect)
        if (hasVisiblePixels(pixels)) tiles.push({ ...rect, pixels })
      }
    }
    scanned += group.length
    // Do not hold the decoder's full raster through the final upload or transform.
    if (scanned === total) bitmap.close()
    yield { tiles, scanned, total }
  }
}

function hasVisiblePixels(pixels: Uint8Array): boolean {
  for (let i = 3; i < pixels.length; i += 4) if (pixels[i] !== 0) return true
  return false
}

// Copy up to four independent 512px textures into one aligned staging buffer.
// A single submission/map fences the group, never a full 8K+ texture.
async function readGpuTiles(bitmap: ImageBitmap, device: GPUDevice, rects: TileRect[]) {
  let size = 0
  const copies = rects.map((rect) => {
    const offset = size
    const bytesPerRow = align256(rect.width * 4)
    size += bytesPerRow * rect.height
    return { rect, offset, bytesPerRow }
  })
  const textures: GPUTexture[] = []
  const buffer = device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
  try {
    const encoder = device.createCommandEncoder({ label: 'import-tiles' })
    for (const { rect: { tx, ty, width, height }, offset, bytesPerRow } of copies) {
      const texture = device.createTexture({
        size: [width, height], format: 'rgba8unorm',
        usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC | GPUTextureUsage.RENDER_ATTACHMENT,
      })
      textures.push(texture)
      device.queue.copyExternalImageToTexture(
        { source: bitmap, origin: [tx * TILE_EDGE_DEFAULT, ty * TILE_EDGE_DEFAULT] },
        { texture, premultipliedAlpha: false, colorSpace: 'srgb' }, [width, height],
      )
      encoder.copyTextureToBuffer({ texture }, { buffer, offset, bytesPerRow }, [width, height])
    }
    device.queue.submit([encoder.finish()])
    await buffer.mapAsync(GPUMapMode.READ)
    const mapped = new Uint8Array(buffer.getMappedRange())
    const tiles: DecodedTileSlice[] = []
    for (const { rect, offset, bytesPerRow } of copies) {
      const stride = rect.width * 4
      const pixels = new Uint8Array(stride * rect.height)
      if (stride === bytesPerRow) {
        pixels.set(mapped.subarray(offset, offset + pixels.length))
      } else {
        for (let row = 0; row < rect.height; row++) {
          const start = offset + row * bytesPerRow
          pixels.set(mapped.subarray(start, start + stride), row * stride)
        }
      }
      if (hasVisiblePixels(pixels)) tiles.push({ ...rect, pixels })
    }
    return tiles
  } finally {
    if (buffer.mapState === 'mapped') buffer.unmap()
    buffer.destroy()
    for (const texture of textures) texture.destroy()
  }
}

function canvasReader(bitmap: ImageBitmap) {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = TILE_EDGE_DEFAULT
  const ctx = canvas.getContext('2d', { willReadFrequently: true, colorSpace: 'srgb' })
  if (!ctx) throw new Error('无法解码图片像素')
  return ({ tx, ty, width, height }: TileRect) => {
    ctx.clearRect(0, 0, width, height)
    ctx.drawImage(bitmap, tx * TILE_EDGE_DEFAULT, ty * TILE_EDGE_DEFAULT, width, height, 0, 0, width, height)
    return new Uint8Array(ctx.getImageData(0, 0, width, height).data.buffer)
  }
}
