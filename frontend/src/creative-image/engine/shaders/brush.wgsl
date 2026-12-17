// A stroke has one ordered cursor. Its residual distance is in document pixels,
// independent of event packets, the tile grid, and the preview frame rate.
struct Input {
  count: u32,
  flags: u32,
  tool: u32,
  tones: u32,
  size: f32,
  spacing: f32,
  hardness: f32,
  flow: f32,
  opacity: f32,
  exposure: f32,
  padding: vec2f,
  ink: vec4f,
  points: array<vec4f>,
}

struct Cursor {
  index: u32, // reset for each input batch, retained if its output needs several passes
  started: u32,
  next: f32,
  tail: u32,
  last: vec4f,
  first: f32,
  emitted: u32,
}

struct Stamps {
  count: u32,
  bounds: array<vec4f, 64>, // one conservative bounding box per 16 consecutive dabs
  dabs: array<vec4f>,
}

struct Tile {
  origin: vec2i,
  offset: vec2u,
  extent: vec2u,
}

const MASK = 1u;
const LOCK_ALPHA = 2u;
const SIZE_PRESSURE = 4u;
const OPACITY_PRESSURE = 8u;
const PROTECT = 16u;
const PREDICT = 32u;
const FINAL = 64u;
const ERASER = 1u;
const DODGE = 2u;
const LUMA = vec3f(0.2126, 0.7152, 0.0722);

@group(0) @binding(0) var<storage, read> p: Input;
@group(0) @binding(1) var<storage, read_write> cursor: Cursor;
@group(0) @binding(2) var<storage, read_write> stamps: Stamps;
@group(0) @binding(3) var<uniform> tile: Tile;
@group(0) @binding(4) var source: texture_2d<f32>;
@group(0) @binding(5) var selection: texture_2d<f32>;
@group(0) @binding(6) var<storage, read_write> amount: array<f32>;
@group(0) @binding(7) var output: texture_storage_2d<rgba8unorm, write>;

// Temporary only. The exact tile always replays the pen from its immutable
// input, so reduced viewport samples never enter the history or the outbox.
@compute @workgroup_size(8, 8)
fn expandPreview(@builtin(global_invocation_id) id: vec3u) {
  if (any(id.xy >= textureDimensions(output))) { return; }
  let pos = id.xy / u32(tile.origin.x);
  var color = vec4f(f32(tile.origin.y));
  if (all(pos < textureDimensions(source))) { color = textureLoad(source, pos, 0); }
  textureStore(output, id.xy, color);
}

fn enabled(flag: u32) -> bool { return (p.flags & flag) != 0u; }

fn emit(point: vec3f) -> f32 {
  let pressure = clamp(point.z, 0.0, 1.0);
  let diameter = max(1.0, p.size * select(1.0, pressure, enabled(SIZE_PRESSURE)));
  let radius = diameter * 0.5;
  let n = stamps.count;
  stamps.dabs[n] = vec4f(point.xy, radius, select(1.0, pressure, enabled(OPACITY_PRESSURE)));
  let extent = radius + 0.5;
  let group = n / 16u;
  var box = vec4f(point.xy - extent, point.xy + extent);
  if (n % 16u != 0u) {
    let prev = stamps.bounds[group];
    box = vec4f(min(prev.xy, box.xy), max(prev.zw, box.zw));
  }
  stamps.bounds[group] = box;
  stamps.count = n + 1u;
  return max(1.0, diameter * p.spacing);
}

@compute @workgroup_size(1)
fn interpolate() {
  stamps.count = 0u;
  let capacity = arrayLength(&stamps.dabs);
  while (cursor.index < p.count) {
    let point = p.points[cursor.index];
    if (cursor.started == 0u) {
      cursor.started = 1u;
      cursor.next = emit(point.xyz);
    } else {
      let delta = point.xyz - cursor.last.xyz;
      let len = length(delta.xy);
      if (len == 0.0) {
        cursor.index++;
        continue;
      }
      // A segment shorter than the remaining step still moves the true tail.
      cursor.tail = 1u;
      if (cursor.emitted == 0u) { cursor.first = cursor.next; }
      while (cursor.next <= len) {
        if (stamps.count == capacity) { return; }
        // Repeated f32 addition of a fractional spacing can otherwise produce
        // an extra terminal dab. Use a fixed origin for equal steps and snap
        // only at the precision of a segment length stored as a float.
        let endpoint = len - cursor.next <= len * 2e-7;
        let sample = select(cursor.last.xyz + delta * (cursor.next / len), point.xyz, endpoint);
        cursor.tail = u32(!endpoint);
        let step = emit(sample);
        cursor.emitted++;
        if (!enabled(SIZE_PRESSURE) || delta.z == 0.0) {
          // Preserve the same origin even across stamp-buffer boundaries.
          cursor.next = cursor.first + f32(cursor.emitted) * step;
        } else {
          cursor.next += step;
        }
      }
      cursor.next -= len;
      cursor.emitted = 0u;
    }
    cursor.last = point;
    cursor.index++;
  }
  if (enabled(FINAL) && cursor.tail != 0u && stamps.count < capacity) {
    _ = emit(cursor.last.xyz);
    cursor.tail = 0u;
  }
}

fn weight(pos: vec2f, dab: vec4f) -> f32 {
  let d = distance(pos, dab.xy);
  if (p.hardness == 1.0) { return clamp(dab.z + 0.5 - d, 0.0, 1.0); }
  // A one-pixel soft tip can fall between all four pixel centers. Integrate
  // four subsamples for these tiny dabs so such taps still leave coverage.
  if (dab.z < 1.0) {
    let delta = pos - dab.xy;
    let d4 = vec4f(length(delta + 0.25), length(delta - 0.25),
      length(delta + vec2f(0.25, -0.25)), length(delta + vec2f(-0.25, 0.25)));
    return dot(1.0 - smoothstep(vec4f(dab.z * p.hardness), vec4f(dab.z), d4), vec4f(0.25));
  }
  return 1.0 - smoothstep(dab.z * p.hardness, dab.z, d);
}

// Provisional response curves for the I0 reference strips. Scale chroma only
// when translating it to the new luminance would cross the RGB gamut.
fn retouch(rgb: vec3f, coverage: f32) -> vec3f {
  let y = dot(rgb, LUMA);
  var response = 4.0 * y * (1.0 - y);
  if (p.tones == 0u) { response = (1.0 - y) * (1.0 - y); }
  if (p.tones == 2u) { response = y * y; }
  let strength = p.exposure * coverage * response;
  let end = select(0.0, 1.0, p.tool == DODGE);
  if (!enabled(PROTECT)) { return mix(rgb, vec3f(end), strength); }
  let targetY = mix(y, end, strength);
  let chroma = rgb - y;
  let high = max(max(chroma.r, chroma.g), chroma.b);
  let low = min(min(chroma.r, chroma.g), chroma.b);
  let scale = min(1.0, min((1.0 - targetY) / max(high, 1e-6), targetY / max(-low, 1e-6)));
  return vec3f(targetY) + chroma * scale;
}

fn shade(src: vec4f, a: f32) -> vec4f {
  if (p.tool >= DODGE) {
    if (src.a == 0.0 || p.exposure == 0.0) { return src; }
    return vec4f(retouch(src.rgb, a), src.a);
  }
  if (enabled(MASK)) {
    return vec4f(vec3f(mix(src.r, dot(p.ink.rgb, LUMA), a)), 1.0);
  }
  if (enabled(LOCK_ALPHA)) {
    if (src.a == 0.0 || p.tool == ERASER) { return src; }
    return vec4f(mix(src.rgb, p.ink.rgb, a), src.a);
  }
  if (p.tool == ERASER) { return vec4f(src.rgb, src.a * (1.0 - a)); }
  let remainder = src.a * (1.0 - a);
  let alpha = a + remainder;
  if (alpha * 255.0 < 0.5) { return src; }
  return vec4f((p.ink.rgb * a + src.rgb * remainder) / alpha, alpha);
}

// Exactly one writer per pixel. Predictions may shade output but never update
// the full-precision accumulator or the cursor for real points.
@compute @workgroup_size(8, 8)
fn paint(@builtin(global_invocation_id) id: vec3u) {
  if (any(id.xy >= tile.extent) || stamps.count == 0u) { return; }
  let pixel = tile.offset + id.xy;
  let i = pixel.y * textureDimensions(source).x + pixel.x;
  let mask = textureLoad(selection, pixel, 0).r;
  if (mask == 0.0) { return; }
  let pos = vec2f(tile.origin + vec2i(pixel)) + 0.5;
  var a = amount[i];
  let before = a;
  for (var j = 0u; j < stamps.count && a < 1.0; j += 16u) {
    let box = stamps.bounds[j / 16u];
    if (any(pos < box.xy) || any(pos > box.zw)) { continue; }
    let end = min(stamps.count, j + 16u);
    for (var k = j; k < end && a < 1.0; k++) {
      let dab = stamps.dabs[k];
      a += max(dab.w - a, 0.0) * (p.flow * weight(pos, dab));
    }
  }
  if (a == before) { return; }
  if (!enabled(PREDICT)) { amount[i] = a; }
  let u = a * mask * p.opacity;
  if (u != 0.0) { textureStore(output, pixel, shade(textureLoad(source, pixel, 0), u)); }
}

// One invocation owns a word. The persistent accumulator excludes predictions
// and samples outside the selection, even when the final color is unchanged.
@group(0) @binding(8) var<storage, read_write> footprint: array<u32>;

@compute @workgroup_size(64)
fn packFootprint(@builtin(global_invocation_id) id: vec3u) {
  let word = id.x;
  if (word >= arrayLength(&footprint)) { return; }
  let width = textureDimensions(source).x;
  let retouching = p.tool >= DODGE;
  let blocked = p.opacity == 0.0 || (retouching && p.exposure == 0.0)
    || (enabled(LOCK_ALPHA) && p.tool == ERASER);
  var bits = 0u;
  if (!blocked) {
    for (var offset = 0u; offset < 32u; offset++) {
      let i = word * 32u + offset;
      if (i >= arrayLength(&amount)) { break; }
      if (amount[i] <= 0.0) { continue; }
      if ((enabled(LOCK_ALPHA) || retouching) && textureLoad(source, vec2u(i % width, i / width), 0).a == 0.0) {
        continue;
      }
      bits |= 1u << offset;
    }
  }
  footprint[word] = bits;
}
