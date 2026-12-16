// Raw alpha bytes are integer weights. Even 1024² opaque samples fit u32.
// Aggregate locally so smooth skies don't serialize all work on one bin.
@group(0) @binding(0) var inputTex: texture_2d<f32>;
@group(0) @binding(1) var<storage, read_write> bins: array<atomic<u32>, 768>;
var<workgroup> localBins: array<atomic<u32>, 768>;

@compute @workgroup_size(16, 16)
fn main(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) index: u32) {
  if (all(id.xy < textureDimensions(inputTex))) {
    let rgba = vec4u(round(textureLoad(inputTex, vec2i(id.xy), 0) * 255.0));
    if (rgba.a > 0u) {
      atomicAdd(&localBins[rgba.r], rgba.a);
      atomicAdd(&localBins[256u + rgba.g], rgba.a);
      atomicAdd(&localBins[512u + rgba.b], rgba.a);
    }
  }
  workgroupBarrier();
  for (var i = index; i < 768u; i += 256u) {
    let n = atomicLoad(&localBins[i]);
    if (n > 0u) { atomicAdd(&bins[i], n); }
  }
}
