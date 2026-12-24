// Fullscreen viewport presenter with low-contrast darkroom checkerboard,
// pan/zoom canvas framing, and crisp nearest/linear sampling.

struct PresentUniforms {
  viewportWidth: f32,
  viewportHeight: f32,
  canvasWidth: f32,
  canvasHeight: f32,
  panX: f32,
  panY: f32,
  zoom: f32,
  dpr: f32,
  texOriginX: f32,
  texOriginY: f32,
  texWidth: f32,
  texHeight: f32,
  inspection: f32,
};

@group(0) @binding(0) var compositeTex: texture_2d<f32>;
@group(0) @binding(1) var compositeSampler: sampler;
@group(0) @binding(2) var<uniform> u: PresentUniforms;

struct VsOut {
  @builtin(position) clip: vec4f,
  @location(0) screenPx: vec2f,
};

@vertex
fn vsMain(@builtin(vertex_index) idx: u32) -> VsOut {
  var positions = array<vec2f, 3>(
    vec2f(-1.0, -1.0),
    vec2f(3.0, -1.0),
    vec2f(-1.0, 3.0)
  );
  let pos = positions[idx];
  var out: VsOut;
  out.clip = vec4f(pos, 0.0, 1.0);
  // Map NDC to top-left origin CSS pixels.
  let uv = vec2f(pos.x * 0.5 + 0.5, 0.5 - pos.y * 0.5);
  out.screenPx = uv * vec2f(u.viewportWidth, u.viewportHeight);
  return out;
}

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4f {
  let center = vec2f(u.viewportWidth, u.viewportHeight) * 0.5 + vec2f(u.panX, u.panY);
  let docPos = (in.screenPx - center) / max(u.zoom, 0.001) + vec2f(u.canvasWidth, u.canvasHeight) * 0.5;

  // Outside document frame: darkroom --bg (#0b0b0c) with subtle 1px hairline border.
  let borderCss = 1.0 / max(u.zoom, 0.001);
  let inDoc =
    docPos.x >= 0.0 && docPos.y >= 0.0 &&
    docPos.x < u.canvasWidth && docPos.y < u.canvasHeight;
  if (!inDoc) {
    let onBorder =
      docPos.x >= -borderCss && docPos.y >= -borderCss &&
      docPos.x < u.canvasWidth + borderCss && docPos.y < u.canvasHeight + borderCss;
    if (onBorder) {
      return vec4f(0.14, 0.14, 0.155, 1.0);
    }
    return vec4f(11.0 / 255.0, 11.0 / 255.0, 12.0 / 255.0, 1.0);
  }

  // Low-contrast darkroom checkerboard (8 CSS px squares).
  let cell = vec2i(floor(in.screenPx / 8.0));
  let isLight = ((cell.x + cell.y) & 1) == 0;
  var checker = select(vec3f(0.085, 0.085, 0.092), vec3f(0.125, 0.125, 0.135), isLight);

  if (u.inspection != 0.0) { checker = vec3f(select(0.08, 0.94, u.inspection > 0.0)); }
  let uv = (docPos - vec2f(u.texOriginX, u.texOriginY)) / max(vec2f(u.texWidth, u.texHeight), vec2f(1.0));
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) {
    return vec4f(checker, 1.0);
  }
  let sample = textureSampleLevel(compositeTex, compositeSampler, uv, 0.0);
  let rgb = mix(checker, sample.rgb, sample.a);
  return vec4f(rgb, 1.0);
}
