// Build a luminance guide on an 8-document-pixel grid. Its phase is fixed
// across dirty rectangles, export bands and negative crop coordinates.
// Premultiply both moments so transparent RGB never tints the neighborhood.
struct Grid {
  offset: vec2i,
  stepSize: i32,
  axis: i32,
}
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var dst: texture_storage_2d<rgba16float, write>;
@group(0) @binding(2) var<uniform> grid: Grid;

@compute @workgroup_size(8,8)
fn main(@builtin(global_invocation_id) pos: vec3u) {
  if (any(pos.xy >= textureDimensions(dst))) { return; }
  let xy = vec2i(pos.xy);
  let limit = vec2i(textureDimensions(src)) - 1;
  var sum = vec4f(0.0);
  if (grid.axis == 0) {
    let origin = xy * grid.stepSize - grid.offset;
    for (var j = 0; j < grid.stepSize; j++) {
      for (var i = 0; i < grid.stepSize; i++) {
        let c = textureLoad(src,clamp(origin + vec2i(i,j),vec2i(0),limit),0);
        let y = dot(c.rgb,vec3f(0.3,0.59,0.11));
        sum += vec4f(y,y*y,1.0,0.0) * c.a;
      }
    }
    sum /= f32(grid.stepSize * grid.stepSize);
  } else {
    // Separable Gaussian, sigma 2 grid cells (16 source pixels), cut at 3 sigma.
    let dir = select(vec2i(1,0),vec2i(0,1),grid.axis == 2);
    var total = 0.0;
    for (var i = -6; i <= 6; i++) {
      let weight = exp(-0.125 * f32(i*i));
      sum += weight * textureLoad(src,clamp(xy + dir*i,vec2i(0),limit),0);
      total += weight;
    }
    sum /= total;
  }
  textureStore(dst,xy,sum);
}
