// A set bit is an effective, non-predicted stamp. Store horizontal runs in
// document coordinates, independent of subsequent changes to the tile grid.
export type StrokeCoverage = { encoded: string; unchanged: boolean }
export type StrokeEvidence = StrokeCoverage & {
  stageID: string
  sessionID: string
  layerID: string
  face: 'image' | 'mask'
  sampleRevision?: string
  readRevision: string
  revision: string
  inputID?: string
}
type Run = { start: number; end: number }
const LIMIT = 32768
export const WHOLE_FACE = '/w=='

function pack(runs: Run[], width: number) {
  if (runs.length > LIMIT) return WHOLE_FACE
  runs.sort((a, b) => a.start - b.start)
  const bytes = new Uint8Array(6 * runs.length)
  const view = new DataView(bytes.buffer)
  let count = 0
  for (let i = 0; i < runs.length; i++) {
    const { start, end } = runs[i]!
    let last = end
    const rowEnd = start + width - start % width
    while (i + 1 < runs.length && runs[i + 1]!.start <= last && runs[i + 1]!.start < rowEnd) {
      last = Math.max(last, runs[++i]!.end)
    }
    view.setUint32(count, start, true)
    view.setUint16(count + 4, last - start, true)
    count += 6
  }
  let binary = ''
  for (let i = 0; i < count; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, Math.min(count, i + 8192)))
  return btoa(binary)
}

export function coverageBytes(encoded: string) {
  if (encoded.length > LIMIT * 8) throw new Error('笔迹覆盖记录过长')
  return Uint8Array.from(atob(encoded), c => c.charCodeAt(0))
}

export function combineCoverage(a: string, b: string, width: number) {
  if (a === WHOLE_FACE || b === WHOLE_FACE) return WHOLE_FACE
  const runs: Run[] = []
  for (const encoded of [a, b]) {
    const view = new DataView(coverageBytes(encoded).buffer)
    for (let i = 0; i < view.byteLength; i += 6) {
      const start = view.getUint32(i, true)
      runs.push({ start, end: start + view.getUint16(i + 4, true) })
    }
  }
  return pack(runs, width)
}

export class CoverageRecorder {
  private runs: Run[] = []
  private unchanged = false
  private readonly width: number
  private readonly height: number

  constructor(canvas: { width: number; height: number }) {
    this.width = canvas.width
    this.height = canvas.height
  }

  add(cell: { x: number; y: number; width: number; height: number }, bits: Uint32Array,
    pixels: Uint8Array, before: Uint8Array, channels: 1 | 4) {
    if (bits.length !== Math.ceil(cell.width * cell.height / 32) ||
        pixels.length !== before.length || pixels.length !== cell.width * cell.height * channels)
      throw new Error('笔迹覆盖记录不完整，请重试')
    // Skip untouched words. A soft stroke can both change pixels and
    // intentionally repaint an adjacent pixel to its existing value.
    for (let i = 0; i < bits.length; i++) {
      let word = bits[i]!
      while (word) {
        const p = i * 32 + 31 - Math.clz32(word & -word)
        word &= word - 1
        const x = cell.x + p % cell.width, y = cell.y + Math.floor(p / cell.width)
        if (x < 0 || y < 0 || x >= this.width || y >= this.height || p >= cell.width * cell.height) continue
        const offset = p * channels
        if (pixels[offset] === before[offset] && (channels === 1 ||
            (pixels[offset + 1] === before[offset + 1] && pixels[offset + 2] === before[offset + 2] &&
             pixels[offset + 3] === before[offset + 3]))) this.unchanged = true
        if (this.runs.length > LIMIT) { this.unchanged = true; return }
        const start = y * this.width + x
        const last = this.runs[this.runs.length - 1]
        if (last && x && last.end === start) last.end++
        else this.runs.push({ start, end: start + 1 })
      }
    }
  }

  finish(): StrokeCoverage | undefined {
    if (this.runs.length) return { encoded: pack(this.runs, this.width), unchanged: this.unchanged }
  }
}
