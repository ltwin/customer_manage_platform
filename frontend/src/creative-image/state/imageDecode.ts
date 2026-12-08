import { align256 } from '../engine/geometry.ts'
import { TILE_EDGE_DEFAULT } from '../workers/protocol.ts'

export type DecodedTileSlice = {
  tx: number
  ty: number
  width: number
  height: number
  pixels: Uint8Array
}

export type DecodedImageTiles = {
  width: number
  height: number
  tiles: DecodedTileSlice[]
}

/**
 * Decodes an image Blob (PNG/JPEG/WebP) with EXIF orientation correction and
 * straight-alpha 8-bit sRGB conversion into exact 512px (edge-cropped) RGBA8 tiles.
 * Uses WebGPU copyExternalImageToTexture when available (zero Canvas2D premultiplication!),
 * falling back to OffscreenCanvas/canvas only when no GPUDevice is active.
 */
export async function decodeBlobToTiles(
  blob: Blob,
  device: GPUDevice | null,
  tileEdge = TILE_EDGE_DEFAULT,
): Promise<DecodedImageTiles> {
  const bitmap = await createImageBitmap(blob, {
    imageOrientation: 'from-image',
    premultiplyAlpha: 'none',
    colorSpaceConversion: 'default',
  })
  try {
    const width = bitmap.width
    const height = bitmap.height
    if (width < 1 || height < 1 || width > 20000 || height > 20000 || width * height > 10240 * 10240) {
      throw new Error(`图片尺寸超出平台上限（${width}×${height}）`)
    }
    if (device) {
      return await sliceBitmapWithWebGpu(bitmap, device, tileEdge)
    }
    return sliceBitmapFallback(bitmap, tileEdge)
  } finally {
    bitmap.close()
  }
}

async function sliceBitmapWithWebGpu(
  bitmap: ImageBitmap,
  device: GPUDevice,
  tileEdge: number,
): Promise<DecodedImageTiles> {
  const width = bitmap.width
  const height = bitmap.height
  const tilesX = Math.ceil(width / tileEdge)
  const tilesY = Math.ceil(height / tileEdge)
  const tiles: DecodedTileSlice[] = []

  // Process one tile at a time using at most a single 512x512 GPU texture (1 MiB) —
  // never allocates an oversized single 8K/10K texture on baseline 8192 devices!
  for (let ty = 0; ty < tilesY; ty++) {
    for (let tx = 0; tx < tilesX; tx++) {
      const w = Math.min(tileEdge, width - tx * tileEdge)
      const h = Math.min(tileEdge, height - ty * tileEdge)
      const tex = device.createTexture({
        size: [w, h],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC | GPUTextureUsage.RENDER_ATTACHMENT,
      })
      device.queue.copyExternalImageToTexture(
        { source: bitmap, origin: [tx * tileEdge, ty * tileEdge] },
        { texture: tex, premultipliedAlpha: false, colorSpace: 'srgb' },
        [w, h],
      )
      const rowBytes = align256(w * 4)
      const readback = device.createBuffer({
        size: rowBytes * h,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      })
      const encoder = device.createCommandEncoder({ label: `import-tile-${tx}-${ty}` })
      encoder.copyTextureToBuffer(
        { texture: tex },
        { buffer: readback, bytesPerRow: rowBytes },
        [w, h],
      )
      device.queue.submit([encoder.finish()])
      await readback.mapAsync(GPUMapMode.READ)
      const mapped = new Uint8Array(readback.getMappedRange())
      const pixels = new Uint8Array(w * h * 4)
      let nonEmpty = false
      for (let row = 0; row < h; row++) {
        const srcRow = mapped.subarray(row * rowBytes, row * rowBytes + w * 4)
        pixels.set(srcRow, row * w * 4)
        if (!nonEmpty) {
          for (let i = 3; i < srcRow.length; i += 4) {
            if (srcRow[i]! !== 0) {
              nonEmpty = true
              break
            }
          }
        }
      }
      readback.unmap()
      readback.destroy()
      tex.destroy()
      if (nonEmpty) {
        tiles.push({ tx, ty, width: w, height: h, pixels })
      }
    }
  }
  return { width, height, tiles }
}

function sliceBitmapFallback(bitmap: ImageBitmap, tileEdge: number): DecodedImageTiles {
  const width = bitmap.width
  const height = bitmap.height
  const tilesX = Math.ceil(width / tileEdge)
  const tilesY = Math.ceil(height / tileEdge)
  const canvas = document.createElement('canvas')
  canvas.width = tileEdge
  canvas.height = tileEdge
  const ctx = canvas.getContext('2d', { willReadFrequently: true, colorSpace: 'srgb' })
  if (!ctx) throw new Error('无法解码图片像素')
  const tiles: DecodedTileSlice[] = []
  for (let ty = 0; ty < tilesY; ty++) {
    for (let tx = 0; tx < tilesX; tx++) {
      const w = Math.min(tileEdge, width - tx * tileEdge)
      const h = Math.min(tileEdge, height - ty * tileEdge)
      ctx.clearRect(0, 0, w, h)
      ctx.drawImage(bitmap, tx * tileEdge, ty * tileEdge, w, h, 0, 0, w, h)
      const imgData = ctx.getImageData(0, 0, w, h)
      const pixels = new Uint8Array(imgData.data.buffer.slice(0))
      let nonEmpty = false
      for (let i = 3; i < pixels.length; i += 4) {
        if (pixels[i]! !== 0) {
          nonEmpty = true
          break
        }
      }
      if (nonEmpty) {
        tiles.push({ tx, ty, width: w, height: h, pixels })
      }
    }
  }
  return { width, height, tiles }
}
