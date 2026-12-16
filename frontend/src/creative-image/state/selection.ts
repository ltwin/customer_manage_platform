// Document-space coverage. Missing tiles inherit the background. A flat tile
// costs one number even for a 20,000 px-wide select-all or inverted marquee.
export type SelectPoint = { x: number; y: number }
export type SelectSize = { width: number; height: number }
export type SelectShape = { kind: 'rect' | 'ellipse' | 'lasso'; points: SelectPoint[] }
export type SelectOp = 'replace' | 'add' | 'subtract' | 'intersect'
export type MaskSelectionTile = SelectPoint & SelectSize & { pixels: Uint8Array }
export type SelectionCommand =
  | { type: 'limit'; ceiling: Selection }
  | { type: 'mask'; op: SelectOp; background: number; tiles: MaskSelectionTile[] }
  | { type: 'draw'; shape: SelectShape; op: SelectOp; feather: number }
  | { type: 'move'; dx: number; dy: number }
  | { type: 'all' | 'invert' }
  | { type: 'feather'; radius: number }
export type Selection = SelectSize & {
  background: number
  tiles: Map<number, Uint8Array | number>
  max: number
  outline: string
}
export const EDGE = 512
const STRIDE = 64 // document edge ≤ 20,000, at most 40 tiles
const key = (x: number, y: number) => (y >> 9) * STRIDE + (x >> 9)
const offset = (x: number, y: number) => (y & 511) * EDGE + (x & 511)
export function coverageAt(s: Selection | null, x: number, y: number): number {
  if (!s) return 255
  if (x < 0 || x >= s.width || y < 0 || y >= s.height) return 0
  const tile = s.tiles.get(key(x, y)) ?? s.background
  return typeof tile === 'number' ? tile : tile[offset(x, y)]!
}
export function combineCoverage(a: number, b: number, op: SelectOp) {
  if (op === 'replace') return b
  const overlap = Math.round((a * b) / 255)
  if (op === 'intersect') return overlap
  return op === 'add' ? a + b - overlap : a - overlap
}
export function operationForKeys(mode: SelectOp, shift: boolean, alt: boolean): SelectOp {
  return shift ? (alt ? 'intersect' : 'add') : alt ? 'subtract' : mode
}
export function selectionBox(
  origin: SelectPoint,
  end: SelectPoint,
  square: boolean,
  center: boolean,
): [SelectPoint, SelectPoint] {
  let dx = end.x - origin.x,
    dy = end.y - origin.y
  if (square) {
    const size = Math.max(Math.abs(dx), Math.abs(dy))
    dx = (Math.sign(dx) || 1) * size
    dy = (Math.sign(dy) || 1) * size
  }
  return [center ? { x: origin.x - dx, y: origin.y - dy } : origin, { x: origin.x + dx, y: origin.y + dy }]
}

type Patch = SelectPoint & SelectSize & { data: Uint8Array }
function patchFor(size: SelectSize, shape: SelectShape, padding: number): Patch {
  let x0 = size.width,
    y0 = size.height,
    x1 = 0,
    y1 = 0
  for (const p of shape.points) {
    x0 = Math.min(x0, p.x)
    y0 = Math.min(y0, p.y)
    x1 = Math.max(x1, p.x)
    y1 = Math.max(y1, p.y)
  }
  const x = Math.max(0, Math.floor(x0) - padding),
    y = Math.max(0, Math.floor(y0) - padding)
  const width = Math.max(0, Math.min(size.width, Math.ceil(x1) + padding) - x)
  const height = Math.max(0, Math.min(size.height, Math.ceil(y1) + padding) - y)
  return { x, y, width, height, data: new Uint8Array(width * height) }
}

// Four sub-scanlines, with analytic horizontal coverage. Polygon crossings
// use half-open edges so corners and self intersections follow the even/odd rule.
function rasterize(p: Patch, shape: SelectShape) {
  const { points, kind } = shape
  const [a, b] = points
  if (!a || !b || p.width === 0 || p.height === 0) return
  const cx = (a.x + b.x) / 2,
    cy = (a.y + b.y) / 2,
    rx = Math.abs(a.x - b.x) / 2,
    ry = Math.abs(a.y - b.y) / 2
  const line = new Float32Array(p.width)
  const span = (left: number, right: number) => {
    const start = Math.max(0, left - p.x),
      end = Math.min(p.width, right - p.x)
    if (start >= end) return
    for (let i = Math.floor(start); i < end; i++) line[i]! += Math.min(i + 1, end) - Math.max(i, start)
  }
  for (let row = 0; row < p.height; row++) {
    line.fill(0)
    for (let k = 0; k < 4; k++) {
      const y = p.y + row + (k + 0.5) / 4
      if (kind !== 'lasso') {
        if (y < cy - ry || y >= cy + ry) continue
        const w = kind === 'ellipse' ? rx * Math.sqrt(Math.max(0, 1 - ((y - cy) / ry) ** 2)) : rx
        span(cx - w, cx + w)
      } else {
        const hits: number[] = []
        let prev = points.at(-1)!
        for (const point of points) {
          if (point.y > y !== prev.y > y)
            hits.push(prev.x + ((point.x - prev.x) * (y - prev.y)) / (point.y - prev.y))
          prev = point
        }
        hits.sort((l, r) => l - r)
        for (let i = 1; i < hits.length; i += 2) span(hits[i - 1]!, hits[i]!)
      }
    }
    for (let col = 0; col < p.width; col++)
      p.data[row * p.width + col] = Math.min(255, Math.round(line[col]! * 63.75))
  }
}

// The two axes share a pair of scanlines. Keep Float32 rounding between
// the three box passes and quantize to 8-bit only when writing an axis.
function boxFilter(sigma: number, length: number) {
  const width = Math.sqrt(4 * sigma * sigma + 1)
  const lo = Math.max(1, 2 * Math.floor((width - 1) / 2) + 1)
  const narrow = Math.round((3 * (lo + 2) ** 2 - 12 * sigma * sigma - 3) / (4 * lo + 4))
  const radii = [0, 1, 2].map((pass) => (lo - 1) / 2 + (pass < narrow ? 0 : 1))
  const input = new Float32Array(length)
  const temp = new Float32Array(length)
  const apply = (n: number) => {
    let src = input,
      dst = temp
    for (const r of radii) {
      if (!r) continue
      let sum = src[0]! * r
      for (let j = 0; j <= r; j++) sum += src[Math.min(n - 1, j)]!
      for (let j = 0; j < n; j++) {
        dst[j] = sum / (r * 2 + 1)
        sum += src[Math.min(n - 1, j + r + 1)]! - src[Math.max(0, j - r)]!
      }
      ;[src, dst] = [dst, src]
    }
    return src
  }
  return { input, apply, halo: radii.reduce((a, b) => a + b, 0) }
}

function soften(p: Patch, sigma: number) {
  if (!p.width || !p.height || sigma <= 0) return
  const filter = boxFilter(sigma, Math.max(p.width, p.height))
  for (const horizontal of [true, false]) {
    const count = horizontal ? p.height : p.width,
      n = horizontal ? p.width : p.height
    const step = horizontal ? 1 : p.width
    for (let i = 0; i < count; i++) {
      const start = horizontal ? i * p.width : i
      for (let j = 0; j < n; j++) filter.input[j] = p.data[start + j * step]!
      const result = filter.apply(n)
      for (let j = 0; j < n; j++) p.data[start + j * step] = Math.round(result[j]!)
    }
  }
}

// An existing selection may be inverted, disconnected or nearly the size
// of the document. Filter only runs of tiles within reach of a transition.
// The vertical pass consumes the horizontal output in place, one column at
// a time. Neither pass allocates a canvas-sized plane or edits the old mask.
function featherSelection(s: Selection, old: Selection | null, radius: number) {
  s.background = old?.background ?? 255
  if (!old?.tiles.size) return finish(s)
  s.tiles = new Map(old.tiles)
  const { input, apply, halo } = boxFilter(radius, Math.max(s.width, s.height))
  if (!halo) return finish(s)
  const reach = Math.ceil(halo / EDGE)
  for (const horizontal of [true, false]) {
    const length = horizontal ? s.width : s.height
    const breadth = horizontal ? s.height : s.width
    const step = horizontal ? 1 : EDGE
    const pitch = horizontal ? EDGE : 1
    for (let band = 0; band < breadth; band += EDGE) {
      const lines = Math.min(EDGE, breadth - band)
      const ids = Array.from({ length: Math.ceil(length / EDGE) }, (_, i) =>
        horizontal ? key(i * EDGE, band) : key(band, i * EDGE),
      )
      const tiles = ids.map((id) => s.tiles.get(id) ?? s.background)
      const active = tiles.map((tile, i) => {
        if (typeof tile !== 'number') return true
        for (let j = Math.max(0, i - reach); j <= Math.min(tiles.length - 1, i + reach); j++) {
          if (tiles[j] !== tile) return true
        }
        return false
      })
      for (let first = 0; first < tiles.length; ) {
        if (!active[first]) {
          first++
          continue
        }
        let last = first + 1
        while (active[last]) last++
        const start = Math.max(0, first * EDGE - halo)
        const end = Math.min(length, last * EDGE + halo)
        const output = tiles
          .slice(first, last)
          .map((tile) => (!horizontal && typeof tile !== 'number' ? tile : new Uint8Array(EDGE * EDGE)))
        for (let line = 0; line < lines; line++) {
          const base = line * pitch
          for (let i = start >> 9; i * EDGE < end; i++) {
            const tile = tiles[i]!
            const a = Math.max(start, i * EDGE)
            const b = Math.min(end, (i + 1) * EDGE)
            if (typeof tile === 'number') input.fill(tile, a - start, b - start)
            else for (let j = a; j < b; j++) input[j - start] = tile[base + (j & 511) * step]!
          }
          const result = apply(end - start)
          for (let i = first; i < last; i++) {
            const dest = output[i - first]!
            const count = Math.min(EDGE, length - i * EDGE)
            const offset = i * EDGE - start
            for (let j = 0; j < count; j++) dest[base + j * step] = Math.round(result[offset + j]!)
          }
        }
        for (let i = first; i < last; i++) {
          const id = ids[i]!
          const tile = output[i - first]!
          const count = Math.min(EDGE, length - i * EDGE)
          const value = tile[0]!
          let flat = true
          for (let line = 0; line < lines && flat; line++) {
            for (let j = 0; j < count; j++) {
              if (tile[line * pitch + j * step] !== value) {
                flat = false
                break
              }
            }
          }
          if (flat && value === s.background) s.tiles.delete(id)
          else s.tiles.set(id, flat ? value : tile)
        }
        first = last
      }
    }
  }
  return finish(s)
}

// Preserve the phase around a curve. A fresh SVG M for every one-pixel run
// restarts the dash pattern, causing the entire diagonal to blink at once.
class Outline {
  private readonly edges = new Map<number, number[]>()
  private readonly stride = 20001
  private connect(a: number, b: number) {
    const list = this.edges.get(a)
    if (list) list.push(b)
    else this.edges.set(a, [b])
  }
  line(x: number, y: number, endX: number, endY: number) {
    const a = y * this.stride + x,
      b = endY * this.stride + endX
    this.connect(a, b)
    this.connect(b, a)
  }
  path() {
    const parts: string[] = []
    for (const [start, adjacent] of this.edges) {
      while (adjacent.length) {
        let at = start
        parts.push('M' + (at % this.stride) + ' ' + Math.floor(at / this.stride))
        do {
          const next = this.edges.get(at)?.pop()
          if (next === undefined) break
          const other = this.edges.get(next)!
          other.splice(other.indexOf(at), 1)
          parts.push(
            at % this.stride === next % this.stride
              ? 'V' + Math.floor(next / this.stride)
              : 'H' + (next % this.stride),
          )
          at = next
        } while (at !== start)
      }
    }
    return parts.join('')
  }
}

function finish(s: Selection) {
  if (!s.tiles.size) {
    s.max = s.background
    s.outline = s.max >= 128 ? `M0 0H${s.width}V${s.height}H0Z` : ''
    return s
  }
  const parts = new Outline()
  let max = 0
  // Each tile owns its top and left transitions. Adjacent edges on the
  // same scanline form one run, even when the selection has interior holes.
  for (let y = 0; y < s.height; y += EDGE)
    for (let x = 0; x < s.width; x += EDGE) {
      const w = Math.min(EDGE, s.width - x),
        h = Math.min(EDGE, s.height - y)
      const tile = s.tiles.get(key(x, y)) ?? s.background
      const flat = typeof tile === 'number'
      if (flat) max = Math.max(max, tile)
      let right = -1,
        bottom = -1
      const vertical = new Int32Array(w).fill(-1)
      const prev = new Uint8Array(w)
      for (let i = 0; i < w; i++) prev[i] = +(coverageAt(s, x + i, y - 1) >= 128)
      for (let j = 0; j < h; j++) {
        let left = coverageAt(s, x - 1, y + j) >= 128
        let start = -1
        // Flat tiles have no internal transitions.
        const cols = flat && j > 0 ? 1 : w
        for (let i = 0; i < cols; i++) {
          const v = flat ? tile : tile[j * EDGE + i]!
          if (v > max) max = v
          const on = v >= 128
          if (on !== left) {
            if (vertical[i] === -1) vertical[i] = j
          } else if (vertical[i] !== -1) {
            parts.line(x + i, y + vertical[i]!, x + i, y + j)
            vertical[i] = -1
          }
          if (+on !== prev[i]) {
            if (start < 0) start = i
          } else if (start >= 0) {
            parts.line(x + start, y + j, x + i, y + j)
            start = -1
          }
          left = on
          prev[i] = +on
        }
        if (start >= 0) parts.line(x + start, y + j, x + w, y + j)
        if (x + w === s.width) {
          if (left && right < 0) right = j
          if (!left && right >= 0) {
            parts.line(s.width, y + right, s.width, y + j)
            right = -1
          }
        }
      }
      if (right >= 0) parts.line(s.width, y + right, s.width, y + h)
      for (let i = 0; i < w; i++) {
        if (vertical[i] !== -1) parts.line(x + i, y + vertical[i]!, x + i, y + h)
        if (y + h === s.height) {
          if (prev[i] && bottom < 0) bottom = i
          if (!prev[i] && bottom >= 0) {
            parts.line(x + bottom, s.height, x + i, s.height)
            bottom = -1
          }
        }
      }
      if (bottom >= 0) parts.line(x + bottom, s.height, x + w, s.height)
    }
  s.max = max
  s.outline = parts.path()
  return s
}

// Untouched interior and exterior tiles need no pixel plane. At 8K the
// only full-resolution work for a hard marquee is along the boundary.
function marquee(s: Selection, shape: SelectShape) {
  const [a, b] = shape.points
  if (!a || !b) return finish(s)
  const cx = (a.x + b.x) / 2,
    cy = (a.y + b.y) / 2
  const rx = Math.abs(a.x - b.x) / 2,
    ry = Math.abs(a.y - b.y) / 2
  if (!rx || !ry) return finish(s)
  const inside = (dx: number, dy: number) =>
    shape.kind === 'rect' ? dx <= rx && dy <= ry : (dx / rx) ** 2 + (dy / ry) ** 2 <= 1
  for (let y = 0; y < s.height; y += EDGE)
    for (let x = 0; x < s.width; x += EDGE) {
      const w = Math.min(EDGE, s.width - x),
        h = Math.min(EDGE, s.height - y)
      const dx = Math.abs(x + w / 2 - cx),
        dy = Math.abs(y + h / 2 - cy)
      if (!inside(Math.max(0, dx - w / 2), Math.max(0, dy - h / 2))) continue
      if (inside(dx + w / 2, dy + h / 2)) {
        s.tiles.set(key(x, y), 255)
        continue
      }
      const data = new Uint8Array(EDGE * EDGE)
      rasterize({ x, y, width: EDGE, height: h, data }, shape)
      if (w < EDGE) for (let i = 0; i < h; i++) data.fill(0, i * EDGE + w, (i + 1) * EDGE)
      if (data.some(Boolean)) s.tiles.set(key(x, y), data)
    }
  return finish(s)
}

export function applySelection(old: Selection | null, size: SelectSize, cmd: SelectionCommand): Selection {
  const { width, height } = size
  const s: Selection = { width, height, background: 0, tiles: new Map(), max: 0, outline: '' }
  // 授权上限与工具选区按覆盖度取小值。两者共享同一羽化边缘时不能再次相乘。
  if (cmd.type === 'limit') {
    const cap = cmd.ceiling
    if (!old || old.width !== width || old.height !== height || cap.width !== width || cap.height !== height)
      throw new Error('选区与授权画幅不一致')
    s.background = Math.min(old.background, cap.background)
    for (const id of new Set([...old.tiles.keys(), ...cap.tiles.keys()])) {
      const a = old.tiles.get(id) ?? old.background
      const b = cap.tiles.get(id) ?? cap.background
      if (a === 0 || b === 0) {
        if (s.background) s.tiles.set(id, 0)
        continue
      }
      if (typeof a === 'number' && typeof b === 'number') {
        const v = Math.min(a, b)
        if (v !== s.background) s.tiles.set(id, v)
        continue
      }
      const tile = new Uint8Array(EDGE * EDGE)
      for (let i = 0; i < tile.length; i++) {
        tile[i] = Math.min(typeof a === 'number' ? a : a[i]!, typeof b === 'number' ? b : b[i]!)
      }
      s.tiles.set(id, tile)
    }
    return finish(s)
  }
  if (cmd.type === 'mask') {
    // Mask tiles can use a different edge and origin from the selection.
    // Copy only the intersection, leaving sparse slots at the mask default.
    s.background = cmd.background
    for (const tile of cmd.tiles) {
      const right = Math.min(width, tile.x + tile.width)
      const bottom = Math.min(height, tile.y + tile.height)
      for (let y = Math.max(0, tile.y); y < bottom; y++) {
        for (let x = Math.max(0, tile.x); x < right;) {
          const id = key(x, y)
          let dest = s.tiles.get(id)
          if (!(dest instanceof Uint8Array)) {
            dest = new Uint8Array(EDGE * EDGE).fill(s.background)
            s.tiles.set(id, dest)
          }
          const start = (y - tile.y) * tile.width + x - tile.x
          const n = Math.min(right - x, EDGE - (x % EDGE))
          dest.set(tile.pixels.subarray(start, start + n), offset(x, y))
          x += n
        }
      }
    }
    if (!old || cmd.op === 'replace') return finish(s)
    for (const id of new Set([...s.tiles.keys(), ...old.tiles.keys()])) {
      const a = old.tiles.get(id) ?? old.background
      const b = s.tiles.get(id) ?? s.background
      if (typeof a === 'number' && typeof b === 'number') {
        s.tiles.set(id, combineCoverage(a, b, cmd.op))
        continue
      }
      const dest = new Uint8Array(EDGE * EDGE)
      for (let i = 0; i < dest.length; i++) dest[i] = combineCoverage(
        typeof a === 'number' ? a : a[i]!, typeof b === 'number' ? b : b[i]!, cmd.op)
      s.tiles.set(id, dest)
    }
    s.background = combineCoverage(old.background, s.background, cmd.op)
    return finish(s)
  }
  if (cmd.type === 'all' || (cmd.type === 'invert' && !old)) {
    s.background = 255
    return finish(s)
  }
  if (cmd.type === 'invert' && old) {
    s.background = 255 - old.background
    for (const [id, tile] of old.tiles)
      s.tiles.set(id, typeof tile === 'number' ? 255 - tile : tile.map((v) => 255 - v))
    return finish(s)
  }
  let p: Patch | undefined
  let op: SelectOp = 'replace'
  if (cmd.type === 'draw') {
    op = old ? cmd.op : 'replace'
    if (op === 'replace' && !cmd.feather && cmd.shape.kind !== 'lasso') return marquee(s, cmd.shape)
    p = patchFor(size, cmd.shape, Math.ceil(cmd.feather * 3) + 3)
    rasterize(p, cmd.shape)
    soften(p, cmd.feather)
    if (old && (op === 'add' || op === 'subtract')) {
      s.background = old.background
      s.tiles = new Map(old.tiles)
    }
  } else if (cmd.type === 'feather') {
    return featherSelection(s, old, cmd.radius)
  }
  const x0 = p ? (p.x >> 9) * EDGE : 0,
    y0 = p ? (p.y >> 9) * EDGE : 0
  const endX = p ? p.x + p.width : width,
    endY = p ? p.y + p.height : height
  for (let ty = y0; ty < endY; ty += EDGE)
    for (let tx = x0; tx < endX; tx += EDGE) {
      const buf = new Uint8Array(EDGE * EDGE)
      let min = 255,
        max = 0
      for (let y = ty; y < Math.min(height, ty + EDGE); y++)
        for (let x = tx; x < Math.min(width, tx + EDGE); x++) {
          const b =
            p && x >= p.x && x < endX && y >= p.y && y < endY ? p.data[(y - p.y) * p.width + x - p.x]! : 0
          const v =
            cmd.type === 'move'
              ? coverageAt(old, x - cmd.dx, y - cmd.dy)
              : op === 'replace'
                ? b
                : combineCoverage(coverageAt(old, x, y), b, op)
          buf[offset(x, y)] = v
          if (v < min) min = v
          if (v > max) max = v
        }
      if (min === max && max === s.background) s.tiles.delete(key(tx, ty))
      else s.tiles.set(key(tx, ty), min === max ? max : buf)
    }
  return finish(s)
}

// Detach the coverage from the mutable edit target. Only exceptions to
// default_fill become slots, including clipped edge tiles at their true size.
export function maskTiles(s: Selection, invert: boolean) {
  const tiles = []
  const constants = new Map<string, Uint8Array>()
  for (let y = 0; y < s.height; y += EDGE)
    for (let x = 0; x < s.width; x += EDGE) {
      const tile = s.tiles.get(key(x, y)) ?? s.background
      if (tile === 0) continue
      const width = Math.min(EDGE, s.width - x),
        height = Math.min(EDGE, s.height - y)
      let pixels: Uint8Array
      if (typeof tile === 'number') {
        const id = [width, height, tile].join('/')
        pixels = constants.get(id) ?? new Uint8Array(width * height).fill(invert ? 255 - tile : tile)
        constants.set(id, pixels)
      } else {
        pixels = new Uint8Array(width * height)
        for (let row = 0; row < height; row++)
          pixels.set(tile.subarray(row * EDGE, row * EDGE + width), row * width)
        if (invert) for (let i = 0; i < pixels.length; i++) pixels[i] = 255 - pixels[i]!
      }
      tiles.push({ tx: x / EDGE, ty: y / EDGE, width, height, pixels })
    }
  return tiles
}
