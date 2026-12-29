import { DataTexture, DataUtils, HalfFloatType, LinearFilter, RedFormat } from 'three'
import * as tsl from 'three/tsl'
import type { TSLNode } from '../../materials/patterns.ts'
import { horizontalCount as H, verticalCount as W } from '../../fixtures/ies.ts'
import type { Distribution } from '../../fixtures/photometry.ts'

// One shared, filterable R16F sheet for the finite built-in combinations.
// Imported measurements belong to their mounted lamp, not the global catalogue.
const cols = 8,
  rows = 16
export function sheet(nx: number, ny: number) {
  const image = new DataTexture(new Uint16Array(nx * W * ny * H), nx * W, ny * H, RedFormat, HalfFloatType)
  image.magFilter = image.minFilter = LinearFilter
  image.name = 'photometric distribution'
  image.generateMipmaps = false
  image.needsUpdate = true
  return image
}
export function writeSheet(map: DataTexture, n: number, d: Distribution) {
  const { width, data } = map.image
  if (!data) throw Error('配光纹理不可写')
  const across = width / W
  const x = (n % across) * W,
    y = Math.floor(n / across) * H
  for (let p = 0; p < H; p++)
    for (let i = 0; i < W; i++) data[(y + p) * width + x + i] = DataUtils.toHalfFloat(d.lut[p * W + i])
  map.needsUpdate = true
}
const stock = new Map<Distribution, number>()
let images: DataTexture | undefined
export type Binding = { map: DataTexture; index: number; d: Distribution }
// The fragment stage has to share texture bindings with materials, LTCs,
// shadows, etc. Pack imported webs in pages too. An active lamp alone owns
// its cell. Changing files in place must preserve the shader's texture binding.
const pageSlots = 64
const imports = new Map<DataTexture, (Binding | undefined)[]>()
function imported(d: Distribution, prev?: Binding) {
  const assign = (map: DataTexture, index: number) => {
    writeSheet(map, index, d)
    const binding = { map, index, d }
    imports.get(map)![index] = binding
    return binding
  }
  if (prev && imports.get(prev.map)?.[prev.index] === prev) return assign(prev.map, prev.index)
  for (const [map, entries] of imports) {
    const free = entries.findIndex((entry) => entry === undefined)
    if (free !== -1) return assign(map, free)
  }
  const map = sheet(cols, pageSlots / cols)
  imports.set(map, Array.from({ length: pageSlots }))
  return assign(map, 0)
}
export function releaseProfile(binding?: Binding) {
  if (!binding || binding.d.source !== 'imported') return
  const { map, index } = binding
  const entries = imports.get(map)
  if (!entries || entries[index] !== binding) return
  entries[index] = undefined
  // Clear this cell before returning it to the pool. Do not invalidate
  // other lamps still using the texture, including concurrent views.
  const { width, data } = map.image
  if (data) {
    const start = Math.floor(index / cols) * H * width + (index % cols) * W
    for (let y = 0; y < H; y++) data.fill(0, start + y * width, start + y * width + W)
    map.needsUpdate = true
  }
  if (entries.some(Boolean)) return
  imports.delete(map)
  map.dispose()
}
export function bindProfile(d: Distribution, prev?: Binding): Binding {
  if (d === prev?.d && (d.source !== 'imported' || imports.get(prev.map)?.[prev.index] === prev)) return prev
  if (d.source === 'imported') return imported(d, prev)
  releaseProfile(prev)
  images ??= sheet(cols, rows)
  let index = stock.get(d)
  if (index === undefined) {
    index = stock.size
    if (index >= cols * rows) throw Error('请扩充内置灯具配光表')
    stock.set(d, index)
    writeSheet(images, index, d)
  }
  return { map: images, index, d }
}

type Op = (...args: TSLNode[]) => TSLNode
const {
  atan,
  acos,
  clamp,
  cross,
  dot,
  normalize,
  vec2,
  mix,
  select,
  texture,
  floor,
  fract,
  mod,
  max,
  float,
  uint,
} = tsl as unknown as Record<string, Op>

// Return fractional texel coordinates. At a pole atan(0,0) is undefined.
// C0 is local +X and C90 is +Y as viewed from the illuminating side.
export const photometricUV = (delta: TSLNode, xAxis: TSLNode, yAxis: TSLNode) => {
  const dir = delta.div(max(delta.length(), 1e-7)).toVar()
  const axis = normalize(cross(xAxis, yAxis)).toVar()
  const x = dot(dir, normalize(xAxis)).toVar()
  const y = dot(dir, normalize(yAxis)).toVar()
  const angle = acos(clamp(dot(dir, axis.negate()), 0, 1)).mul(180 / Math.PI)
  const phi = atan(y, select(x.abs().add(y.abs()).lessThan(1e-7), float(1), x))
  return vec2(angle, fract(phi.div(2 * Math.PI).add(1)).mul(H - 1)).toVar()
}
export function readSheet(map: DataTexture, index: TSLNode, uv: TSLNode) {
  const { width, height } = map.image
  const across = width / W
  const origin = vec2(mod(index, across).mul(W), floor(index.div(across)).mul(H))
  const texel = origin.add(uv).add(0.5).div(vec2(width, height))
  return texture(map, texel).level(0).r
}

// Trace hits use the same lookup, packed behind the light rows, leaving the
// reflection stage's 16 texture bindings intact. Four scalar texels per vec4.
export function readTable(table: TSLNode, base: TSLNode, uv: TSLNode) {
  const lo = floor(uv)
      .min(vec2(W - 2, H - 2))
      .toVar(),
    t = uv.sub(lo).toVar()
  const first = lo.y.mul(W).add(lo.x).toUint().toVar()
  const at = (n: TSLNode) => table.element(base.add(n.shiftRight(uint(2)))).element(n.bitAnd(uint(3)))
  const right = select(lo.x.lessThan(W - 1), first.add(uint(1)), first)
  const top = mix(at(first), at(right), t.x)
  const bottom = mix(at(first.add(uint(W))), at(right.add(uint(W))), t.x)
  return mix(top, bottom, t.y)
}
