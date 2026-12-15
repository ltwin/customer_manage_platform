// Each workgroup filters 64 adjacent outputs. The input has a full 3σ halo
// on each side, even at a tile or export-band boundary. Reuse input samples
// in shared memory; the maximum radius is 3 * 250 document pixels.
struct Kernel {
  vertical: u32,
  radius: u32,
  background: f32,
  weights: array<f32>,
}

@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var dst: texture_storage_2d<rgba8unorm, write>;
@group(0) @binding(2) var<storage, read> kernel: Kernel;
var<workgroup> samples: array<f32, 1564>;

@compute @workgroup_size(64)
fn main(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
  let vertical = kernel.vertical != 0u;
  let r = kernel.radius;
  let x = group.x * 64u;
  let y = group.y;
  let limit = select(textureDimensions(src).x, textureDimensions(src).y, vertical);
  for (var i = lane; i < 64u + 2u * r; i += 64u) {
    let p = vec2u(min(x + i, limit - 1u), y);
    let raw = textureLoad(src, vec2i(select(p, p.yx, vertical)), 0);
    // Missing slots have zero alpha. Actual R8 tiles have alpha one.
    samples[i] = select(mix(kernel.background, raw.r, raw.a), raw.r + raw.g / 255.0, vertical);
  }
  workgroupBarrier();
  let p = vec2u(x + lane, y);
  let outXY = select(p, p.yx, vertical);
  if (any(outXY >= textureDimensions(dst))) { return; }
  let center = lane + r;
  var value = samples[center] * kernel.weights[0];
  for (var i = 1u; i <= r; i++) {
    value += (samples[center - i] + samples[center + i]) * kernel.weights[i];
  }
  value = clamp(value, 0.0, 1.0);
  // Keep fractional coverage in the second channel between passes.
  let packed = vec2f(floor(value * 255.0) / 255.0, fract(value * 255.0));
  textureStore(dst, vec2i(outXY), vec4f(select(packed, vec2f(value, 0.0), vertical), 0.0, 1.0));
}
