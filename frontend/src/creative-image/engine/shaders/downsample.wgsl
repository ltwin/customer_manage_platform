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

  let sumA = c00.a + c10.a + c01.a + c11.a;
  if (sumA <= 0.000001) {
    textureStore(outTex, vec2i(pos.xy), vec4f(0.0));
    return;
  }
  let sumRgb = c00.rgb * c00.a + c10.rgb * c10.a + c01.rgb * c01.a + c11.rgb * c11.a;
  textureStore(outTex, vec2i(pos.xy), vec4f(clamp(sumRgb / sumA, vec3f(0.0), vec3f(1.0)), clamp(sumA * 0.25, 0.0, 1.0)));
}
