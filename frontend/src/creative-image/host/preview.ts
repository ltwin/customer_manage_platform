import { uploadGenerated } from '../../creative-canvas/editor/media.ts'
import type { CompositorScene, ImageCompositor } from '../engine/compositor.ts'
import { StreamingPngEncoder } from '../workers/pngCodec.ts'

// The editor and the closed-document worker use the same scale, encoder
// and staging purpose. Publication is separate and bound to the caller's lease.
export async function stagePreview(gpu: ImageCompositor, scene: CompositorScene, documentID: string,
  revision: string, signal: AbortSignal, ready?: () => Promise<void>) {
  const rendered = await gpu.renderPreviewRGBA(scene, 1600, signal, ready)
  signal.throwIfAborted()
  const enc = new StreamingPngEncoder(rendered.width, rendered.height, 48 * 1024 * 1024, 1)
  enc.pushStrip(rendered.rgba, rendered.height)
  const file = new File([new Uint8Array(enc.finish())], `preview-r${revision}.png`, { type: 'image/png' })
  await ready?.()
  signal.throwIfAborted()
  return uploadGenerated(file, { kind: 'image', mime: 'image/png' }, {
    kind: 'staged', image_preview: { document_id: documentID, rendered_revision: revision },
  }, signal)
}
