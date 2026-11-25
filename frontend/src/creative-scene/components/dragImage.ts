let image: HTMLImageElement | null = null

export function blankDragImage(): HTMLImageElement | null {
  if (typeof window === 'undefined' || typeof Image === 'undefined') return null
  if (!image) {
    image = new Image(1, 1)
    image.src = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
  }
  return image
}

// Let the browser decode the image before the first drag.
blankDragImage()

export function hideNativeDragPreview(dt: DataTransfer | null | undefined): void {
  const img = blankDragImage()
  if (img) dt?.setDragImage?.(img, 0, 0)
}
