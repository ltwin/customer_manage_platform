// A single dispatch edits straight RGBA8 or four packed R8 mask pixels per
// invocation. No canvas/premultiplied conversion on the way in or out.
struct Stop {
  at: f32,
  value: u32,
}

struct FillParams {
  origin: vec2i,
  start: vec2f,
  axis: vec2f,
  opacity: f32,
  width: u32,
  count: u32,
  flags: u32,
  color: u32,
  colors: u32,
  alphas: u32,
  pad: u32,
  stops: array<Stop>,
}

@group(0) @binding(0) var<storage, read> source: array<u32>;
@group(0) @binding(1) var<storage, read> coverage: array<u32>;
@group(0) @binding(2) var<storage, read_write> result: array<u32>;
@group(0) @binding(3) var<storage, read> p: FillParams;

const INVERT = 32u;
const MASK = 1u;
const LOCK_ALPHA = 2u;
const RADIAL = 4u;
const REVERSE = 8u;
const DITHER = 16u;

fn rgb(color: u32) -> vec3f {
  return vec3f(f32(color >> 16u), f32((color >> 8u) & 255u), f32(color & 255u)) / 255.0;
}

// Find the interval independently for colors and opacity. At coincident stops
// use the last one at the exact position to preserve intentional hard edges.
fn interval(t: f32, first: u32, count: u32) -> vec2u {
  let last = first + count - 1u;
  var i = first;
  if (t < p.stops[first].at) { return vec2u(first); }
  while (i < last && p.stops[i + 1u].at <= t) { i++; }
  return vec2u(i, min(i + 1u, last));
}

fn weight(t: f32, pair: vec2u) -> f32 {
  if (pair.x == pair.y) { return 0.0; }
  let start = p.stops[pair.x].at;
  return clamp((t - start) / (p.stops[pair.y].at - start), 0.0, 1.0);
}

// A sub-LSB perturbation tied to the document, never to a dispatch or tile.
fn noise(point: vec2i) -> f32 {
  var h = bitcast<u32>(point.x) * 747796405u + bitcast<u32>(point.y) * 2891336453u + 15731u;
  h = ((h >> ((h >> 28u) + 4u)) ^ h) * 277803737u;
  h = (h >> 22u) ^ h;
  return (f32(h & 65535u) / 65535.0 - 0.5) / 255.0;
}

fn ink(i: u32) -> vec4f {
  if (p.colors == 0u) { return vec4f(rgb(p.color), 1.0); }
  let point = p.origin + vec2i(vec2u(i % p.width, i / p.width));
  let delta = vec2f(point) + 0.5 - p.start;
  let length2 = dot(p.axis, p.axis);
  var t = dot(delta, p.axis) / length2;
  if ((p.flags & RADIAL) != 0u) { t = sqrt(dot(delta, delta) / length2); }
  t = clamp(t, 0.0, 1.0);
  if ((p.flags & REVERSE) != 0u) { t = 1.0 - t; }
  let c = interval(t, 0u, p.colors);
  let a = interval(t, p.colors, p.alphas);
  let w = weight(t, c);
  let left = p.stops[c.x].value;
  let right = p.stops[c.y].value;
  var color = mix(rgb(left), rgb(right), w);
  let alpha = mix(bitcast<f32>(p.stops[a.x].value), bitcast<f32>(p.stops[a.y].value), weight(t, a));
  if ((p.flags & DITHER) != 0u && w > 0.0 && w < 1.0 && left != right) {
    color = clamp(color + noise(point), vec3f(0.0), vec3f(1.0));
  }
  return vec4f(color, alpha);
}

fn amount(i: u32) -> f32 {
  return p.opacity * (f32((coverage[i / 4u] >> ((i % 4u) * 8u)) & 255u) / 255.0);
}

@compute @workgroup_size(128)
fn main(@builtin(global_invocation_id) pos: vec3u) {
  let word = pos.x;
  if ((p.flags & MASK) != 0u) {
    let first = word * 4u;
    if (first >= p.count) { return; }
    var gray = unpack4x8unorm(source[word]);
    for (var lane = 0u; lane < 4u && first + lane < p.count; lane++) {
      let i = first + lane;
      let u = amount(i);
      if (u == 0.0) { continue; }
      if ((p.flags & INVERT) != 0u) {
        gray[lane] = mix(gray[lane], 1.0 - gray[lane], u);
        continue;
      }
      let paint = ink(i);
      let light = dot(paint.rgb, vec3f(0.2126, 0.7152, 0.0722));
      gray[lane] = mix(gray[lane], light, u * paint.a);
    }
    result[word] = pack4x8unorm(gray);
    return;
  }
  if (word >= p.count) { return; }
  let original = source[word];
  let dst = unpack4x8unorm(original);
  let locked = (p.flags & LOCK_ALPHA) != 0u;
  let u = amount(word);
  result[word] = original;
  if (u == 0.0 || (locked && dst.a == 0.0)) { return; }
  if ((p.flags & INVERT) != 0u) {
    if (dst.a > 0.0) {
      result[word] = pack4x8unorm(vec4f(mix(dst.rgb, vec3f(1.0) - dst.rgb, u), dst.a));
    }
    return;
  }
  let paint = ink(word);
  let a = u * paint.a;
  if (a == 0.0) { return; }
  if (locked) {
    result[word] = pack4x8unorm(vec4f(mix(dst.rgb, paint.rgb, a), dst.a));
    return;
  }
  let remainder = dst.a * (1.0 - a);
  let alpha = a + remainder;
  if (alpha * 255.0 < 0.5) { return; }
  let color = (paint.rgb * a + dst.rgb * remainder) / alpha;
  result[word] = pack4x8unorm(vec4f(color, alpha));
}
