// Cross-tile zero-seam affine resampling compute shader.
// Uses document-absolute pixel centers and an inverse affine transform matrix so
// every 512px destination tile matches a full-image transform with maxAbsDiff === 0.

struct ResampleParams {
  destOriginX: i32,
  destOriginY: i32,
  srcOriginX: i32,
  srcOriginY: i32,
  srcWidth: i32,
  srcHeight: i32,
  layerMinX: i32,
  layerMinY: i32,
  layerMaxX: i32,
  layerMaxY: i32,
  pad0: i32,
  pad1: i32,
  // Inverse affine: srcDoc = mat2(inv00, inv01, inv10, inv11) * dstDoc + vec2(inv02, inv12)
  inv00: f32,
  inv01: f32,
  inv02: f32,
  inv10: f32,
  inv11: f32,
  inv12: f32,
  pad2: f32,
  pad3: f32,
};

@group(0) @binding(0) var srcTex: texture_2d<f32>;
@group(0) @binding(1) var outTex: texture_storage_2d<rgba8unorm, write>;
@group(0) @binding(2) var<uniform> r: ResampleParams;

fn sampleSrc(docCoord: vec2i) -> vec4f {
  if (
    docCoord.x < r.layerMinX || docCoord.x >= r.layerMaxX ||
    docCoord.y < r.layerMinY || docCoord.y >= r.layerMaxY
  ) {
    return vec4f(0.0);
  }
  let local = docCoord - vec2i(r.srcOriginX, r.srcOriginY);
  if (local.x < 0 || local.y < 0 || local.x >= r.srcWidth || local.y >= r.srcHeight) {
    return vec4f(0.0);
  }
  return textureLoad(srcTex, local, 0);
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) g: vec3u) {
  let dims = textureDimensions(outTex);
  if (g.x >= dims.x || g.y >= dims.y) {
    return;
  }
  let dstCenter = vec2f(f32(r.destOriginX + i32(g.x)) + 0.5, f32(r.destOriginY + i32(g.y)) + 0.5);
  let srcCenter = vec2f(
    r.inv00 * dstCenter.x + r.inv01 * dstCenter.y + r.inv02,
    r.inv10 * dstCenter.x + r.inv11 * dstCenter.y + r.inv12
  );
  // Shift by -0.5 to convert from pixel center coordinates to texel index space.
  let pt = srcCenter - vec2f(0.5);
  let q = vec2i(floor(pt));
  let w = fract(pt);

  let c00 = sampleSrc(q);
  let c10 = sampleSrc(q + vec2i(1, 0));
  let c01 = sampleSrc(q + vec2i(0, 1));
  let c11 = sampleSrc(q + vec2i(1, 1));

  // Premultiply before bilinear interpolation to avoid dark fringes, then unpremultiply cleanly.
  let p00 = vec4f(c00.rgb * c00.a, c00.a);
  let p10 = vec4f(c10.rgb * c10.a, c10.a);
  let p01 = vec4f(c01.rgb * c01.a, c01.a);
  let p11 = vec4f(c11.rgb * c11.a, c11.a);

  let top = mix(p00, p10, w.x);
  let bot = mix(p01, p11, w.x);
  let pm = mix(top, bot, w.y);

  if (pm.a <= 0.000001) {
    textureStore(outTex, vec2i(g.xy), vec4f(0.0));
    return;
  }
  let rgb = clamp(pm.rgb / pm.a, vec3f(0.0), vec3f(1.0));
  textureStore(outTex, vec2i(g.xy), vec4f(rgb, clamp(pm.a, 0.0, 1.0)));
}
