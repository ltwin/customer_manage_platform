// A stroke has one ordered cursor. Its residual distance is in document pixels,
// independent of event packets, the tile grid, and the preview frame rate.
struct Input {
  count: u32,
  flags: u32,
  tool: u32,
  tonesOrStride: u32, // retouch tone range in v1, vec4 count per segment in v2
  size: f32,
  spacing: f32,
  hardness: f32,
  flow: f32,
  opacity: f32,
  exposure: f32, // v1 retouch exposure or v2 color-stop count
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
  if (p.tonesOrStride == 0u) { response = (1.0 - y) * (1.0 - y); }
  if (p.tonesOrStride == 2u) { response = y * y; }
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

fn shade(src: vec4f, a: f32, ink: vec3f) -> vec4f {
  if (p.tool >= DODGE) {
    if (src.a == 0.0 || p.exposure == 0.0) { return src; }
    return vec4f(retouch(src.rgb, a), src.a);
  }
  if (enabled(MASK)) {
    return vec4f(vec3f(mix(src.r, dot(ink, LUMA), a)), 1.0);
  }
  if (enabled(LOCK_ALPHA)) {
    if (src.a == 0.0 || p.tool == ERASER) { return src; }
    return vec4f(mix(src.rgb, ink, a), src.a);
  }
  if (p.tool == ERASER) { return vec4f(src.rgb, src.a * (1.0 - a)); }
  let remainder = src.a * (1.0 - a);
  let alpha = a + remainder;
  if (alpha * 255.0 < 0.5) { return src; }
  return vec4f((ink * a + src.rgb * remainder) / alpha, alpha);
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
  if (u != 0.0) { textureStore(output, pixel, shade(textureLoad(source, pixel, 0), u, p.ink.rgb)); }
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

// v2. Project the pixel square onto the stroke normal. Its area below
// a line is a trapezoid CDF. Subtract both sides so a half-pixel strand
// does not become a full pixel, even exactly through a pixel centre.
fn areaBelow(x: f32, axes: vec2f) -> f32 {
  let a = max(axes.x, axes.y);
  let b = min(axes.x, axes.y);
  let t = max(0.0, (a + b) * 0.5 - abs(x));
  var c = (t - b * 0.5) / a;
  if (t < b) { c = t * t / (2.0 * a * b); }
  return select(c, 1.0 - c, x > 0.0);
}

fn band(d: f32, radius: f32, axes: vec2f) -> f32 {
  return clamp(areaBelow(d + radius, axes) - areaBelow(d - radius, axes), 0.0, 1.0);
}

fn fineWeight(d: f32, radius: f32, axes: vec2f, hardness: f32) -> f32 {
  let core = hardness * radius;
  if (d >= radius + 0.71 || radius <= 0.0) { return 0.0; }
  if (d <= core - 0.71) { return 1.0; }
  if (hardness == 1.0) { return band(d, radius, axes); }
  if (radius - core > 8.0) { return 1.0 - smoothstep(core, radius, d); }
  var result = 0.0;
  for (var j = 0u; j < 8u; j++) {
    let t = f32(j) / 8.0;
    let delta = smoothstep(0.0, 1.0, t + 0.125) - smoothstep(0.0, 1.0, t);
    result += delta * band(d, mix(core, radius, t + 0.0625), axes);
  }
  return result;
}

// End caps and isolated taps have curvature in both dimensions.
fn capWeight(delta: vec2f, radius: f32, hardness: f32) -> f32 {
  let d = length(delta);
  if (d > radius + 0.71 || radius <= 0.0) { return 0.0; }
  // At the centre a radial normal is undefined. Use the same area
  // samples as a small tap there, including for soft pressure dots.
  if (radius >= 1.5 && d > 1e-6) { return fineWeight(d, radius, abs(delta) / d, hardness); }
  var coverage = 0.0;
  for (var j = 0u; j < 64u; j++) {
    let r = length(delta + (vec2f(f32(j % 8u), f32(j / 8u)) + 0.5) / 8.0 - 0.5);
    if (r < radius) {
      if (hardness == 1.0) { coverage += 1.0; }
      else { coverage += 1.0 - smoothstep(hardness * radius, radius, r); }
    }
  }
  return coverage / 64.0;
}

// The same join can be evaluated using fused or unfused dot products
// in adjacent workgroups. Bias both tests toward the outgoing segment by
// the same tiny document-space amount. A zero plane denotes an open end.
fn beyondJoin(offset: vec2f, plane: vec2f) -> bool {
  let tolerance = 2e-6 * (abs(offset.x * plane.x) + abs(offset.y * plane.y));
  return dot(offset, plane) >= -tolerance;
}

// Each item has two endpoints (xy, full width before taper, opacity)
// and the two envelope values. Preserve the product of pressure and
// taper inside a segment, including zero width at BOTH ends.
fn deposit(pos: vec2f, j: u32, before: f32) -> f32 {
  let first = p.points[j];
  let last = p.points[j+1u];
  let taper = p.points[j+2u].xy;
  let arc = p.points[j+2u].zw; // distance before/after this interval
  let planes = p.points[j+3u];
  let v = last.xy - first.xy;
  let relative = pos - first.xy;
  let ext = 0.71 + 0.5 * max(first.z, last.z);
  if (any(abs(relative - v*0.5) > abs(v)*0.5 + ext)) { return before; }
  let len = length(v);
  let axis = v / max(1e-6, len);
  let along = dot(relative, axis);
  // Both sides test exactly the same (unnormalized) plane and origin.
  // One owns the boundary. Opposing directions retain their real overlap.
  if (arc.x > 0.0 && !beyondJoin(relative, planes.xy)) { return before; }
  let tail = pos - last.xy;
  if (arc.y > 0.0 && beyondJoin(tail, planes.zw) &&
      (dot(v, planes.zw) >= 0.0 || dot(tail, v) >= 0.0)) { return before; }
  let t = clamp(along / max(1e-6, len), 0.0, 1.0);
  let profile = mix(first.zw, last.zw, t);
  let radius = 0.5 * mix(min(profile.x, p.padding.x), profile.x, mix(taper.x, taper.y, t));
  if (radius <= 0.0 || profile.y <= before || p.flow == 0.0) { return before; }
  var weightAtPixel: f32;
  if (along < 0.0 || along > len || len < 1e-6) {
    weightAtPixel = capWeight(relative - t*v, radius, p.hardness);
  } else {
    let normal = vec2f(-axis.y, axis.x);
    weightAtPixel = fineWeight(abs(dot(relative, normal)), radius, abs(normal), p.hardness);
  }
  let desired = profile.y * weightAtPixel;
  return accumulate(before,desired,len,along,arc,radius);
}

fn accumulate(before: f32, desired: f32, len: f32, along: f32, arc: vec2f, radius: f32) -> f32 {
  if (desired <= before) { return before; }
  // Full flow is a union. At lower flow use the length under the tip,
  // preserving density when one straight run arrives in several packets.
  if (p.flow == 1.0) { return desired; }
  var density = 1.0;
  if (len > 0.0) {
    let half = max(radius, 0.5);
    // Integrate along the stroke, not just the current event interval.
    // The geometric clip above already assigns each projection to a segment.
    let travel = max(0.0, min(half, len - along + arc.y) + min(half, along + arc.x));
    // Contact deposits at least one dab, even if a tap jitters by a
    // fraction of a pixel. Width and taper still control its footprint.
    density = max(1.0, travel / (2.0 * half * p.spacing));
  }
  return before + (desired - before) * (1.0 - pow(1.0 - p.flow, density));
}

// Unit-circle metric, multiplied by the axis ratio. Scaling the long
// direction down avoids huge coordinates for subpixel short axes.
fn metric(v: vec2f, axis: vec2f) -> vec2f {
  return vec2f(dot(v, axis) * p.padding.y, dot(v, vec2f(-axis.y, axis.x)));
}

// Integrate the clipped chords along the dominant screen axis. A thin
// ellipse still contributes area between pixel centres.
fn ellipseArea(offset: vec2f, axis: vec2f, radius: f32, ratio: f32) -> f32 {
  let swap = abs(axis.x) < abs(axis.y);
  let uv = select(offset, offset.yx, swap);
  let d = select(axis, axis.yx, swap);
  let extent2 = d.x*d.x + d.y*d.y*ratio*ratio;
  let extent = radius * sqrt(extent2);
  let left = max(uv.x - 0.5, -extent);
  let right = min(uv.x + 0.5, extent);
  if (right <= left) { return 0.0; }
  let slope = d.x*d.y*(1.0-ratio*ratio) / extent2;
  let stepX = (right-left) / 8.0;
  var area = 0.0;
  for (var i = 0u; i < 8u; i++) {
    let x = left + (f32(i)+0.5)*stepX;
    let y = x*slope - uv.y;
    let half = ratio * sqrt(max(0.0, extent*extent - x*x)) / extent2;
    area += max(0.0, min(0.5, y+half) - max(-0.5, y-half));
  }
  return clamp(area * stepX, 0.0, 1.0);
}

fn ellipseCapAt(v: vec2f, axis: vec2f, radius: f32, ratio: f32, hardness: f32) -> f32 {
  let r = length(vec2f(dot(v,axis)*ratio,dot(v,vec2f(-axis.y,axis.x))));
  let short = ratio * radius;
  if (r >= short + 0.71 || radius <= 0.0) { return 0.0; }
  if (r <= short * hardness - 0.71) { return 1.0; }
  if (hardness == 1.0) { return ellipseArea(v, axis, radius, ratio); }
  if ((1.0-hardness)*short > 8.0) { return 1.0 - smoothstep(hardness*short, short, r); }
  var value = 0.0;
  for (var i = 0u; i < 8u; i++) {
    let t = f32(i)/8.0;
    let w = smoothstep(0.0,1.0,t+0.125)-smoothstep(0.0,1.0,t);
    value += w * ellipseArea(v,axis,radius*mix(hardness,1.0,t+0.0625),ratio);
  }
  return value;
}


fn cross2(a: vec2f, b: vec2f) -> f32 { return a.x*b.y - a.y*b.x; }

// Both endpoint caps are already covered. Within the angular interval
// swept by the major axis the outer envelope is a circular sector.
fn inTurn(delta: vec2f, previous: vec2f, next: vec2f) -> bool {
  if (all(previous == vec2f(0.0)) || all(next == vec2f(0.0))) { return false; }
  let cosine = dot(previous,next);
  var last = next;
  if (abs(cosine) < 1e-6) {
    last = vec2f(-previous.y,previous.x);
  } else if (cosine < 0.0) { last = -next; }
  let angle = cross2(previous,last);
  if (abs(angle) < 1e-7) { return false; }
  let v = select(delta,-delta,dot(delta,previous+last)<0.0);
  return cross2(previous,v)*angle>=0.0 && cross2(v,last)*angle>=0.0;
}

// Return accumulated opacity and the contact fraction on this segment.
fn flatDeposit(pos: vec2f, j: u32, before: f32) -> vec2f {
  let first = p.points[j];
  let last = p.points[j+1u];
  let v = last.xy-first.xy;
  let delta = pos-first.xy;
  let ext = 0.71+0.5*max(first.z,last.z);
  if (any(abs(delta-v*0.5)>abs(v)*0.5+ext)) { return vec2f(before,0.0); }
  let axes = p.points[j+4u];
  let major = axes.xy;
  let step = metric(v,major);
  let dir = metric(delta,major);
  // Use one owner per forward join. Otherwise a broad first cap grabs
  // the next interval's colour and a smooth bend shows discrete bands.
  let planes = p.points[j+3u];
  let tail = pos-last.xy;
  let span = p.points[j+8u];
  if ((any(planes.xy != vec2f(0.0)) && !beyondJoin(pos-span.xy,planes.xy)) ||
      (any(planes.zw != vec2f(0.0)) && beyondJoin(pos-span.zw,planes.zw))) { return vec2f(before,0.0); }
  // An artificial cut clips the strip, not the sector swept at a real
  // turn. In particular a short first strip may be narrower than the nib.
  let strip = !((axes.z>0.0 && dot(dir,step)<0.0) || (axes.w>0.0 && dot(metric(tail,major),step)>=0.0));
  let turns = p.points[j+7u];
  if (!strip && all(turns==vec4f(0.0))) { return vec2f(before,0.0); }
  let len = length(v);
  let travel = dot(dir,step) / max(1e-30,dot(step,step));
  let projection = clamp(travel,0.0,1.0);
  // Join planes decide ownership only. Width, taper, opacity and colour
  // use travel along this axis, independent of artificial track cuts.
  let t = projection;
  let profile = mix(first.zw,last.zw,t);
  let taper = p.points[j+2u];
  let radius = 0.5*mix(min(profile.x,p.padding.x),profile.x,mix(taper.x,taper.y,t));
  let h0 = p.points[j+5u].w;
  let h1 = p.points[j+6u].w;
  let hard = mix(h0,h1,t);
  var weightAtPixel = 0.0;
  if (strip) {
    if (len<1e-6 || travel<0.0 || travel>1.0) {
      weightAtPixel = ellipseCapAt(delta-projection*v,major,radius,p.padding.y,hard);
    } else {
      let normal = vec2f(-v.y,v.x)/len;
      let support = length(step)/len;
      weightAtPixel = fineWeight(abs(dot(delta,normal)), radius*support, abs(normal), hard);
    }
  }
  var desired = weightAtPixel * profile.y;
  var contact = t;
  // Each half of a shared corner owns its part of the rotation. An
  // unshared (folding) corner still sweeps once on its outgoing segment.
  if ((all(planes.xy==vec2f(0.0)) || travel<=0.0) && inTurn(delta,turns.xy,major)) {
    let startRadius = 0.5*mix(min(first.z,p.padding.x),first.z,taper.x);
    let corner = first.w*capWeight(delta,startRadius,h0);
    if (corner>desired) { desired=corner; contact=0.0; }
  }
  if (travel>=1.0 && inTurn(tail,major,turns.zw)) {
    let endRadius = 0.5*mix(min(last.z,p.padding.x),last.z,taper.y);
    let corner = last.w*capWeight(tail,endRadius,h1);
    if (corner>desired) { desired=corner; contact=1.0; }
  }
  let extent = radius*p.padding.y*len / max(1e-15,length(step));
  return vec2f(accumulate(before,desired,len,travel*len,taper.zw,extent),contact);
}

// Contour programs. A join is a cross-section, shared by adjacent segments.
// Measuring progress from the two cross-sections keeps the radius and colour
// continuous on the inside of a bend, even far from the centre line.
fn contourSupport(tip: vec4f, tangent: vec2f) -> f32 {
  let x = dot(tip.xy,tangent);
  let y = cross2(tip.xy,tangent);
  return length(vec2f(x*tip.z,y));
}

// Orthogonal projection is only correct for a circular cap. The tangent
// plane of an oblique ellipse is shifted along the direction of travel.
fn capPlane(axis: vec2f, tip: vec4f) -> vec2f {
  // The round case already has a unit plane. Renormalizing it can move an
  // interpolated colour across an 8-bit rounding boundary.
  if (tip.z==1.0) { return axis; }
  let unit = axis + (tip.z*tip.z-1.0)*dot(axis,tip.xy)*tip.xy;
  return unit/max(1e-7,dot(unit,axis));
}

fn edgeCDF(delta: f32, gradient: vec2f) -> f32 {
  let scale = length(gradient);
  if (scale<1e-6) { return select(0.0,1.0,delta>0.0); }
  return areaBelow(delta/scale,abs(gradient)/scale);
}

fn contourBand(distance: f32, radius: f32, normal: vec2f, slope: vec2f, hardness: f32) -> f32 {
  if (radius<=0.0) { return 0.0; }
  let aa = 0.71*(1.0+length(slope));
  if (abs(distance) >= radius+aa) { return 0.0; }
  if (abs(distance) <= hardness*radius-aa) { return 1.0; }
  if (hardness<1.0 && (1.0-hardness)*radius>8.0*aa) {
    return 1.0-smoothstep(hardness*radius,radius,abs(distance));
  }
  // Integrate both sides independently. Using only the centre-line normal
  // aliases a steep taper even on a perfectly straight stroke.
  if (hardness==1.0) {
    return clamp(edgeCDF(radius-distance,slope-normal)+edgeCDF(radius+distance,slope+normal)-1.0,0.0,1.0);
  }
  var w = 0.0;
  for (var i=0u;i<8u;i++) {
    let u = f32(i)*0.125;
    let f = mix(hardness,1.0,u+0.0625);
    let step = smoothstep(0.0,1.0,u+0.125)-smoothstep(0.0,1.0,u);
    w += step*clamp(edgeCDF(f*radius-distance,f*slope-normal)+edgeCDF(f*radius+distance,f*slope+normal)-1.0,0.0,1.0);
  }
  return w;
}

fn contourDeposit(pos: vec2f,j: u32,before: f32) -> vec2f {
  let left = p.points[j];
  let right = p.points[j+1u];
  let v = right.xy-left.xy;
  let start = pos-left.xy;
  let tail = pos-right.xy;
  let ext = 1.0+max(left.z,right.z)*0.5;
  if (any(abs(start-0.5*v)>abs(v)*0.5+ext)) { return vec2f(before,0.0); }
  let cuts = p.points[j+3u];
  let arcs = p.points[j+2u];
  let first = p.points[j+7u];
  let last = p.points[j+8u];
  let len = length(v);
  if (len < 1e-6) {
    if (arcs.z+arcs.w>0.0) { return vec2f(before,0.0); }
    let w = ellipseCapAt(start,first.xy,left.z*0.5,first.z,first.w);
    return vec2f(accumulate(before,left.w*w,0.0,0.0,arcs.zw,left.z*0.5),0.0);
  }
  let span = p.points[j+4u];
  let axis = normalize(span.zw-span.xy);
  let normal = vec2f(-axis.y,axis.x);
  let along = dot(start,axis);
  let entry = arcs.z>0.0 && any(cuts.xy!=vec2f(0.0));
  let exit = arcs.w>0.0 && any(cuts.zw!=vec2f(0.0));
  if ((entry && !beyondJoin(start,cuts.xy)) || (exit && beyondJoin(tail,cuts.zw))) { return vec2f(before,0.0); }
  let a = select(capPlane(axis,first),cuts.xy/max(1e-6,dot(cuts.xy,axis)),entry);
  let b = select(capPlane(axis,last),cuts.zw/max(1e-6,dot(cuts.zw,axis)),exit);
  let u = dot(start,a);
  let h = -dot(tail,b);
  let sum = max(u+h,1e-6);
  let t = clamp(u/sum,0.0,1.0);
  let profile = mix(left.zw,right.zw,t);
  if (profile.y<=before) { return vec2f(before,t); }
  let taper = mix(arcs.x,arcs.y,t);
  let floorWidth = min(profile.x,p.padding.x);
  let r = 0.5*mix(floorWidth,profile.x,taper);
  if (r<=0.0) { return vec2f(before,t); }
  let strength = mix(first.w,last.w,t);
  let da = contourSupport(first,select(axis,normalize(a),entry));
  let db = contourSupport(last,select(axis,normalize(b),exit));
  let support = mix(da,db,t);
  let dist = dot(start,normal);
  var amountHere = 0.0;
  if (!entry && u < 0.0) {
    amountHere = ellipseCapAt(start,first.xy,r,first.z,strength);
  } else if (!exit && h < 0.0) {
    amountHere = ellipseCapAt(tail,last.xy,r,last.z,strength);
  } else if ((entry && dot(pos-span.xy,axis)<0.0) || (exit && dot(pos-span.zw,axis)>0.0)) {
    // Radial coverage is relative to the physical corner. Track changes
    // split the interpolation interval but must not stamp extra round caps.
    let delta = pos-select(span.xy,span.zw,dot(pos-span.zw,axis)>0.0);
    amountHere = contourBand(length(delta),r*support,delta/max(1e-6,length(delta)),vec2f(0.0),strength);
  } else {
    let dr = 0.5*((right.z-left.z)*select(taper,1.0,profile.x<=p.padding.x)+(profile.x-floorWidth)*(arcs.y-arcs.x));
    let slope = (support*dr+r*(db-da))*mix(a,b,t)/sum;
    amountHere = contourBand(dist,r*support,normal,slope,strength);
  }
  let half = r*mix(first.z,last.z,t)/max(1e-6,support);
  return vec2f(accumulate(before,amountHere*profile.y,len,along,arcs.zw,half),t);
}

@compute @workgroup_size(8, 8)
fn paintFine(@builtin(global_invocation_id) id: vec3u) {
  if (any(id.xy >= tile.extent)) { return; }
  let pixel = tile.offset + id.xy;
  let i = pixel.y * textureDimensions(source).x + pixel.x;
  let mask = textureLoad(selection, pixel, 0).r;
  if (mask == 0.0) { return; }
  let pos = vec2f(tile.origin + vec2i(pixel)) + 0.5;
  var a = amount[i];
  let before = a;
  for (var j = 0u; j < p.count && a < 1.0; j += p.tonesOrStride) {
    if (enabled(256u)) {
      a = contourDeposit(pos,j,a).x;
    } else if (p.padding.y < 1.0) {
      a = flatDeposit(pos,j,a).x;
    } else {
      a = deposit(pos,j,a);
    }
  }
  if (a == before && !enabled(128u)) { return; }
  if (!enabled(PREDICT)) { amount[i] = a; }
  let src = textureLoad(source, pixel, 0);
  var result = src;
  if (a > 0.0) { result = shade(src, min(a, p.opacity) * mask, p.ink.rgb); }
  textureStore(output, pixel, result);
}

// Only the variable-colour pipeline binds this buffer. No extra allocations
// for round, flat or fixed-colour strokes. A new stroke starts with a=0.
@group(0) @binding(9) var<storage, read_write> pigment: array<vec4f>;
@group(0) @binding(10) var<storage, read> stops: array<vec4f>;

// Same bounded Hermite tangents as smoothValue. A flat channel or a
// change of direction flattens the tangent at the shared color stop.
fn colorTangent(delta: vec3f, adjacent: vec3f, ratio: f32) -> vec3f {
  let m = 2.0*delta*abs(adjacent) / max(vec3f(1e-12),abs(adjacent)+abs(delta)*ratio);
  return select(vec3f(0.0),m,delta*adjacent>vec3f(0.0));
}

fn contactColor(j: u32, t: f32) -> vec3f {
  let arc = p.points[j+5u];
  let count = u32(p.exposure);
  if (count==0u) { return mix(arc.rgb,p.points[j+6u].rgb,t); }
  let pos = mix(arc.x,arc.y,t);
  var lo = 0u;
  var hi = count-1u;
  if (pos<=stops[lo].w) { return stops[lo].rgb; }
  if (pos>=stops[hi].w) { return stops[hi].rgb; }
  while (hi-lo>1u) {
    let mid = (lo+hi)/2u;
    if (stops[mid].w<pos) { lo=mid; } else { hi=mid; }
  }
  let a = stops[lo];
  let b = stops[hi];
  let width = b.w-a.w;
  let f = (pos-a.w)/width;
  if (!enabled(512u)) { return mix(a.rgb,b.rgb,f); }
  let d = b.rgb-a.rgb;
  var left = d;
  var right = d;
  if (lo>0u) {
    let prev = stops[lo-1u];
    left = colorTangent(d,a.rgb-prev.rgb,(a.w-prev.w)/width);
  }
  if (hi+1u<count) {
    let next = stops[hi+1u];
    right = colorTangent(d,next.rgb-b.rgb,(next.w-b.w)/width);
  }
  return a.rgb+d*f*f*(3.0-2.0*f)+f*(1.0-f)*((1.0-f)*left-f*right);
}

@compute @workgroup_size(8, 8)
fn paintColor(@builtin(global_invocation_id) id: vec3u) {
  if (any(id.xy >= tile.extent)) { return; }
  let pixel = tile.offset + id.xy;
  let i = pixel.y * textureDimensions(source).x + pixel.x;
  let mask = textureLoad(selection, pixel, 0).r;
  if (mask == 0.0) { return; }
  let pos = vec2f(tile.origin + vec2i(pixel)) + 0.5;
  var a = amount[i];
  let before = a;
  var rgb = vec3f(0.0);
  if (a>0.0) { rgb=pigment[i].rgb; }
  for (var j = 0u; j < p.count && a < 1.0; j += p.tonesOrStride) {
    var contact: vec2f;
    if (enabled(256u)) {
      contact = contourDeposit(pos,j,a);
    } else if (p.padding.y < 1.0) {
      contact = flatDeposit(pos,j,a);
    } else {
      let v = p.points[j+1u].xy - p.points[j].xy;
      let t = dot(pos-p.points[j].xy,v)/max(1e-12,dot(v,v));
      contact = vec2f(deposit(pos,j,a),clamp(t,0.0,1.0));
    }
    if (contact.x > a) {
      let color = floor(contactColor(j,contact.y)+0.5)/255.0;
      rgb += (contact.x-a)*color;
      a = contact.x;
    }
  }
  if (a == before && !enabled(128u)) { return; }
  if (!enabled(PREDICT)) {
    amount[i] = a;
    pigment[i] = vec4f(rgb,0.0);
  }
  let src = textureLoad(source,pixel,0);
  var result = src;
  if (a > 0.0) { result = shade(src, min(a,p.opacity)*mask, rgb/a); }
  textureStore(output,pixel,result);
}
