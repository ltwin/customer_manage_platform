// Drop isolated predictions such as ceiling lights without discarding a
// detached prop, a second subject, or a fine edge connected to the subject.
export function removeSpecks(alpha: Uint8ClampedArray, w: number, h: number) {
  const min = Math.max(4, Math.floor(w * h * 0.0013))
  const marks = new Uint8Array(w * h)
  const queue = new Int32Array(w * h)
  for (let i = 0; i < marks.length; i++) {
    if (marks[i] || !alpha[i * 4 + 3]) continue
    marks[i] = 1
    queue[0] = i
    let count = 1
    for (let q = 0; q < count; q++) {
      const p = queue[q],
        x = p % w
      for (let dy = -w; dy <= w; dy += w)
        for (let dx = x ? -1 : 0; dx <= (x === w - 1 ? 0 : 1); dx++) {
          const j = p + dy + dx
          if (j < 0 || j >= marks.length || marks[j] || !alpha[j * 4 + 3]) continue
          marks[j] = 1
          queue[count++] = j
        }
    }
    if (count < min) for (let q = 0; q < count; q++) alpha[queue[q] * 4 + 3] = 0
  }
}

// Detect two contacts along the lower edge only when asked to fit two points. Work
// only on this strip, rejecting merged silhouettes and ambiguous spans.
export function contactPoints(alpha: Uint8ClampedArray, w: number, h: number, totalHeight = h) {
  const runs: { start: number; end: number; bottom: number; at: number }[] = []
  for (let x = 0; x < w; x++) {
    let y = h - 1
    while (y >= 0 && alpha[4 * (x + w * y) + 3] < 144) y--
    if (y < 0) continue
    const prev = runs.at(-1)
    if (!prev || x > prev.end + 2) runs.push({ start: x, end: x, at: x, bottom: y })
    else {
      prev.end = x
      if (y > prev.bottom) {
        prev.at = x
        prev.bottom = y
      }
    }
  }
  const contacts = runs.filter((r) => r.end - r.start >= w * 0.035).sort((a, b) => b.bottom - a.bottom)
  if (contacts.length !== 2 || Math.abs(contacts[0].at - contacts[1].at) < w * 0.12) return
  return contacts.map((r) => ({ x: (r.at + 0.5) / w, y: (h - 1 - r.bottom) / totalHeight }))
}
