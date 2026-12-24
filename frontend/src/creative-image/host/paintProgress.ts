// Only the lease holder knows the current face and block. These counters
// are transient display hints, never an operation, a receipt or a lease.
export type PaintProgress = { phase: 'preparing' | 'publishing' | 'confirming' } |
  { phase: 'drawing'; face: number; faces: number; mask: boolean; tile: number; tiles: number }
export type ShowPaintProgress = (progress: PaintProgress) => void

export function paintProgressText(p: PaintProgress) {
  if (p.phase === 'drawing') {
    const face = p.mask ? '蒙版' : '图层'
    const index = p.faces > 1 ? '（' + p.face + '/' + p.faces + '）' : ''
    return '正在绘制' + face + index + ' · 图块 ' + p.tile + '/' + p.tiles
  }
  if (p.phase === 'publishing') return '正在上传绘画结果'
  if (p.phase === 'confirming') return '正在确认绘画结果'
  return '正在准备画笔和图层'
}

// Faces are rendered serially. Count the actual block grid, including
// partial tiles on offset layers. Don't treat the last block as adoption.
export function paintFaces(faces: number, show?: ShowPaintProgress) {
  if (!show) return
  let face = 0, last = -Infinity
  return (mask: boolean) => {
    const current = ++face
    return (tile: number, tiles: number) => {
      const now = performance.now()
      if (tile !== 1 && tile !== tiles && now - last < 125) return
      last = now
      show({ phase: 'drawing', face: current, faces, mask, tile, tiles })
    }
  }
}

function open(account: string, step: string) {
  if (!account || !step) return
  try { return new BroadcastChannel('paint:' + JSON.stringify([account, step])) }
  catch { return } // A restricted channel must never block painting.
}

// A page opened midway requests the current snapshot. A cancellation
// receipt can only wake the normal server lease check, never revoke a job.
export function reportPainting(account: string, step: string, generation: number) {
  const channel = open(account, step)
  if (!channel) return
  let progress: PaintProgress | null = { phase: 'preparing' }
  let check: (() => void) | undefined
  const send = () => channel.postMessage({ generation, progress })
  channel.onmessage = ({ data }) => {
    if (data === 'read') send()
    if (data === 'check') check?.()
  }
  send()
  return {
    show(p: PaintProgress) {
      if (!progress) return
      progress = p
      send()
    },
    refresh() { if (progress) send() },
    onCheck(callback: () => void) { check = callback },
    close() {
      if (!progress) return
      progress = null
      send()
      channel.close()
    },
  }
}

export function requestPaintCheck(account: string, step: string) {
  const channel = open(account, step)
  channel?.postMessage('check')
  channel?.close()
}

function valid(p: PaintProgress) {
  if (p.phase !== 'drawing') return ['preparing', 'publishing', 'confirming'].includes(p.phase)
  return typeof p.mask === 'boolean' && [p.face, p.faces, p.tile, p.tiles].every(Number.isSafeInteger) &&
    p.face >= 1 && p.face <= p.faces && p.faces <= 32 && p.tile >= 1 && p.tile <= p.tiles
}

export function watchPainting(account: string, step: string, show: (p: PaintProgress | null) => void) {
  const channel = open(account, step)
  if (!channel) return
  let generation = 0
  let timeout: ReturnType<typeof setTimeout>
  channel.onmessage = ({ data }) => {
    if (!data || !Number.isSafeInteger(data.generation) || data.generation < Math.max(1, generation)) return
    const p = data.progress
    if (p !== null && (!p || !valid(p))) return
    generation = data.generation
    clearTimeout(timeout)
    show(p)
    // If a tab disappears without a finally, fall back to server status.
    if (p) timeout = setTimeout(() => show(null), 20_000)
  }
  channel.postMessage('read')
  return () => { clearTimeout(timeout); channel.close() }
}
