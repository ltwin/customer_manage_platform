import { socialApi } from '../shootbinding/version.ts'
import { useEffect, useState } from 'react'
import { ImageOff, LoaderCircle } from 'lucide-react'
import { currentAccount, send } from '../creative-canvas/editor/api.ts'
import { locator, type Photo } from '../shootsearch/picker.ts'

const recent = new Map<string, string>()
// Reserve browser connections for pagination, chat and importing, even on a long grid.
let running = 0
const queue: Array<() => void> = []
function pump() {
  while (running < 3 && queue.length) queue.shift()?.()
}
function enqueue(work: () => Promise<void>, signal: AbortSignal, priority: boolean) {
  const run = () => {
    if (signal.aborted) return
    running++
    void work().finally(() => {
      running--
      pump()
    })
  }
  if (priority) queue.unshift(run)
  else queue.push(run)
  pump()
}
export function Media({
  p,
  canvas,
  loaded,
  large = false,
}: {
  loaded?: (id: string, img: HTMLImageElement) => void
  p: Photo
  canvas: string
  large?: boolean
}) {
  const account = currentAccount()
  const key = [account, canvas, p.id, large].join('.')
  const [value, set] = useState<{ key: string; src?: string }>()
  const body = JSON.stringify({ canvas, items: [locator(p)] })
  const hit = recent.get(key)
  const src = hit ?? (value?.key === key ? value.src : undefined)
  useEffect(() => {
    if (!account || hit) return
    const ctl = new AbortController()
    enqueue(
      () =>
        send<{ image: string }>(
          account,
          socialApi + (large ? 'detail' : 'image'),
          body,
          crypto.randomUUID(),
          ctl.signal,
        )
          .then((r) => {
            if (ctl.signal.aborted) return
            const data = 'data:image/jpeg;base64,' + r.image
            if (recent.size >= 96) recent.delete(recent.keys().next().value!)
            recent.set(key, data)
            set({ key, src: data })
          })
          .catch(() => {
            if (!ctl.signal.aborted) set({ key })
          }),
      ctl.signal,
      large,
    )
    return () => ctl.abort()
  }, [account, key, body, large, hit])
  const preview = large ? recent.get([account, canvas, p.id, false].join('.')) : undefined
  if (!src && preview) return <img alt={p.title} draggable={false} src={preview} />
  if (src)
    return <img onLoad={(e) => loaded?.(p.id, e.currentTarget)} alt={p.title} draggable={false} src={src} />
  if (value?.key === key) {
    const sample = p.sample
    if (sample?.image)
      return (
        <span
          className="in-sample"
          style={{
            backgroundImage: 'url(' + sample.image + ')',
            backgroundSize: sample.size,
            backgroundPosition: sample.position,
          }}
        />
      )
    return <ImageOff aria-label="暂不可用" size={19} />
  }
  return <LoaderCircle className="in-spin" size={17} />
}
