import { useEffect, useState } from 'react'
import { ApiError } from '../../api/transport.ts'
import { invalidateMediaTicket, mediaTicket, readMediaImage } from '../../creative-canvas/editor/media.ts'
import { checkImageSize, type PlacementPreview, type Size } from '../state/placement.ts'

export async function readPlacementOriginal(revision: string, signal: AbortSignal) {
  try {
    const ticket = await mediaTicket(revision, 'original', 'display')
    signal.throwIfAborted()
    return await readMediaImage(ticket.url, signal)
  } catch (err) {
    if (err instanceof ApiError && [404, 410].includes(err.status)) {
      throw new Error('原图已不可用')
    }
    if (err instanceof ApiError && err.status === 403) invalidateMediaTicket(revision, 'original')
    if (err instanceof TypeError || (err instanceof ApiError && err.status >= 500)) {
      throw new Error('原图加载失败，请重试')
    }
    throw err
  }
}

type Loaded = Size & { blob: Blob; url: string }
type Result = { source: PlacementPreview; attempt: number; original?: Loaded; error?: string }

export function usePlacementMedia(source?: PlacementPreview) {
  const [preview, setPreview] = useState<{ source: PlacementPreview; url: string } | null>(null)
  const [result, setResult] = useState<Result | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!source) return
    let active = true
    void mediaTicket(source.revision, source.role, 'display').then(({ url }) => {
      if (!active) return
      const image = new Image()
      image.src = url
      return image.decode().then(() => {
        if (active) setPreview({ source, url })
      })
    }).catch(() => { /* The original can still complete without a rendition. */ })
    return () => { active = false }
  }, [source])

  useEffect(() => {
    if (!source) return
    const controller = new AbortController()
    const { signal } = controller
    let url: string | undefined
    async function load(selected: PlacementPreview) {
      const blob = await readPlacementOriginal(selected.revision, signal)
      signal.throwIfAborted()
      url = URL.createObjectURL(blob)
      const image = new Image()
      image.src = url
      await image.decode()
      signal.throwIfAborted()
      const size = { width: image.naturalWidth, height: image.naturalHeight }
      checkImageSize(size)
      setResult({ source: selected, attempt, original: { blob, url, ...size } })
    }
    void load(source).catch((err: unknown) => {
      if (url) URL.revokeObjectURL(url)
      if (!signal.aborted) setResult({ source, attempt, error: err instanceof Error ? err.message : '原图加载失败' })
    })
    return () => {
      controller.abort()
      if (url) URL.revokeObjectURL(url)
      setResult(null)
    }
  }, [source, attempt])

  const current = result?.source === source && result?.attempt === attempt ? result : null
  return { original: current?.original, error: current?.error,
    previewURL: preview && preview.source === source ? preview.url : undefined,
    retry: () => setAttempt((n) => n + 1) }
}
