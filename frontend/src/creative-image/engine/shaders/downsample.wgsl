// Deterministic 2x2 mipmap downsample compute shader with alpha-aware averaging.

@group(0) @binding(0) var srcTex: texture_2d<f32>;
@group(0) @binding(1) var outTex: texture_storage_2d<rgba8unorm, write>;

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) pos: vec3u) {
  let outDims = textureDimensions(outTex);
  if (pos.x >= outDims.x || pos.y >= outDims.y) {
    return;
  }
  let srcDims = vec2i(textureDimensions(srcTex));
  let base = vec2i(pos.xy) * 2;
  let c00 = textureLoad(srcTex, clamp(base, vec2i(0), srcDims - vec2i(1)), 0);
  let c10 = textureLoad(srcTex, clamp(base + vec2i(1, 0), vec2i(0), srcDims - vec2i(1)), 0);
  let c01 = textureLoad(srcTex, clamp(base + vec2i(0, 1), vec2i(0), srcDims - vec2i(1)), 0);
  let c11 = textureLoad(srcTex, clamp(base + vec2i(1, 1), vec2i(0), srcDims - vec2i(1)), 0);

  // Match the worker and local preview byte for byte, including half ties.
  let a = vec4u(round(c00 * 255.0));
  let b = vec4u(round(c10 * 255.0));
  let c = vec4u(round(c01 * 255.0));
  let d = vec4u(round(c11 * 255.0));
  let sum = a.a + b.a + c.a + d.a;
  let weighted = a.rgb * a.a + b.rgb * b.a + c.rgb * c.a + d.rgb * d.a;
  let rgb = (weighted + vec3u(sum / 2u)) / max(sum, 1u);
  textureStore(outTex, vec2i(pos.xy), vec4f(vec4u(rgb, (sum + 2u) / 4u)) / 255.0);
}
