import type { DragEvent } from 'react'
import { getAuthSnapshot } from '../../auth/session.ts'
import type { Asset, Content } from './api.ts'

export type ImageReference = { id: string; title: string; kind: 'image'; content?: Content }

export function imageReference(id: string, title: string, content?: Content): ImageReference {
  return { id, title: title.trim() || '未命名图片', kind: 'image',
    ...(content?.id === id && content.kind === 'image' && { content }) }
}

// A drag only carries a short-lived key. Do not expose media URLs or accept
// image metadata supplied by another tab, a webpage or an old login session.
const format = 'application/x-creative-image-reference'
type ActiveDrag = {
  key: string
  asset?: Asset
  images: ImageReference[]
  epoch: number
  finish: (used?: boolean) => void
}
let active: ActiveDrag | undefined

export function startImageDrag(event: DragEvent, images: ImageReference[], onEnd?: (used: boolean) => void) {
  if (!images.length) return
  beginDrag(event, images, onEnd)
}

export function startLayeredDrag(event: DragEvent, asset: Asset) {
  if (asset.kind === 'layered_image' && !asset.deleted_at && !asset.unavailable) beginDrag(event, [], undefined, asset)
}

function beginDrag(event: DragEvent, images: ImageReference[], onEnd?: (used: boolean) => void, asset?: Asset) {
  active?.finish()
  const key = crypto.randomUUID()
  const { dataTransfer } = event
  dataTransfer.setData(format, key)
  dataTransfer.effectAllowed = 'copy'
  const thumb = event.currentTarget.querySelector('img')
  if (images.length === 1 && thumb?.naturalWidth && thumb.clientWidth <= 120)
    dataTransfer.setDragImage(thumb, thumb.clientWidth / 2, thumb.clientHeight / 2)
  function finish(used = false) {
    if (active?.key !== key) return
    active = undefined
    window.removeEventListener('dragend', cancel, true)
    window.removeEventListener('drop', afterDrop, true)
    delete document.documentElement.dataset.draggingImage
    document.querySelectorAll<HTMLElement>('[data-image-over]').forEach(el => delete el.dataset.imageOver)
    onEnd?.(used)
  }
  // A successful drop may unmount the source before it sees dragend.
  function cancel() { finish() }
  function afterDrop() { setTimeout(cancel, 0) }
  active = { key, images, asset, epoch: getAuthSnapshot().sessionEpoch, finish }
  window.addEventListener('dragend', cancel, true)
  window.addEventListener('drop', afterDrop, true)
  document.documentElement.dataset.draggingImage = asset ? 'layers' : 'true'
}

export function imageDropTarget<T extends HTMLElement>(
  receive?: (images: ImageReference[], event: DragEvent<T>) => void,
  receiveLayers?: (asset: Asset, event: DragEvent<T>) => void,
) {
  const matches = (event: DragEvent<T>) => !!active && event.dataTransfer.types.includes(format)
    && active.epoch === getAuthSnapshot().sessionEpoch
  return {
    onDragOver(event: DragEvent<T>) {
      if (!matches(event)) return
      event.stopPropagation()
      event.preventDefault()
      const handler = active?.asset ? receiveLayers : receive
      event.dataTransfer.dropEffect = handler ? 'copy' : 'none'
      if (handler) event.currentTarget.dataset.imageOver = 'true'
    },
    onDragLeave(event: DragEvent<T>) {
      if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)))
        delete event.currentTarget.dataset.imageOver
    },
    onDrop(event: DragEvent<T>) {
      if (!matches(event) || !active) return
      event.stopPropagation()
      event.preventDefault()
      if (active.key !== event.dataTransfer.getData(format)) return
      const { images, asset } = active
      if (asset ? !receiveLayers : !receive) return
      active.finish(true)
      if (asset) receiveLayers?.(asset, event)
      else receive?.(images, event)
    },
  }
}
