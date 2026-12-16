// Native WebGPU WGSL Compute 2D layer compositor.
// Fixed 4-sampled-texture layout (bottom, top, mask, lut) + 1 storage write target.
// Implements all 27 Photoshop blend modes, opacity + fill_opacity, and
// document-absolute-coordinate deterministic dissolve.

struct CompositeParams {
  mode: u32,
  docOriginX: i32,
  docOriginY: i32,
  seed: u32,
  opacity: f32,
  fillOpacity: f32,
  hasMask: u32,
  maskDefault: f32,
  maskDensity: f32,
  mipScale: u32,
  operation: u32,
  lookupStrength: f32,
};

@group(0) @binding(0) var bottomTex: texture_2d<f32>;
@group(0) @binding(1) var topTex: texture_2d<f32>;
@group(0) @binding(2) var maskTex: texture_2d<f32>;
@group(0) @binding(3) var outTex: texture_storage_2d<rgba8unorm, write>;
@group(0) @binding(4) var<uniform> p: CompositeParams;
@group(0) @binding(5) var curveLut: texture_2d<f32>;

fn lum(v: vec3f) -> f32 {
  return dot(v, vec3f(0.3, 0.59, 0.11));
}

fn lo(v: vec3f) -> f32 {
  return min(v.x, min(v.y, v.z));
}

fn hi(v: vec3f) -> f32 {
  return max(v.x, max(v.y, v.z));
}

fn sat(v: vec3f) -> f32 {
  return hi(v) - lo(v);
}

fn setSat(v: vec3f, s: f32) -> vec3f {
  let d = sat(v);
  if (d <= 0.000001) {
    return vec3f(0.0);
  }
  return (v - vec3f(lo(v))) * (s / d);
}

fn setLum(v: vec3f, l: f32) -> vec3f {
  var c = v + vec3f(l - lum(v));
  let n = lo(c);
  let x = hi(c);
  if (n < 0.0) {
    c = vec3f(l) + (c - vec3f(l)) * (l / max(l - n, 0.000001));
  }
  if (x > 1.0) {
    c = vec3f(l) + (c - vec3f(l)) * ((1.0 - l) / max(x - l, 0.000001));
  }
  return c;
}

fn dodgeCh(b: f32, s: f32) -> f32 {
  if (b <= 0.0) {
    return 0.0;
  }
  if (s >= 1.0) {
    return 1.0;
  }
  return min(1.0, b / max(0.000001, 1.0 - s));
}

fn dodge(b: vec3f, s: vec3f) -> vec3f {
  return vec3f(dodgeCh(b.x, s.x), dodgeCh(b.y, s.y), dodgeCh(b.z, s.z));
}

fn hardCh(b: f32, s: f32) -> f32 {
  if (s <= 0.5) {
    return 2.0 * b * s;
  }
  return 1.0 - 2.0 * (1.0 - b) * (1.0 - s);
}

fn hard(b: vec3f, s: vec3f) -> vec3f {
  return vec3f(hardCh(b.x, s.x), hardCh(b.y, s.y), hardCh(b.z, s.z));
}

fn softCh(b: f32, s: f32) -> f32 {
  if (s <= 0.5) {
    return b - (1.0 - 2.0 * s) * b * (1.0 - b);
  }
  let d = select(sqrt(b), ((16.0 * b - 12.0) * b + 4.0) * b, b <= 0.25);
  return b + (2.0 * s - 1.0) * (d - b);
}

fn soft(b: vec3f, s: vec3f) -> vec3f {
  return vec3f(softCh(b.x, s.x), softCh(b.y, s.y), softCh(b.z, s.z));
}

fn vividCh(b: f32, s: f32) -> f32 {
  if (s < 0.5) {
    return 1.0 - dodgeCh(1.0 - b, 1.0 - 2.0 * s);
  }
  return dodgeCh(b, 2.0 * s - 1.0);
}

fn vivid(b: vec3f, s: vec3f) -> vec3f {
  return vec3f(vividCh(b.x, s.x), vividCh(b.y, s.y), vividCh(b.z, s.z));
}

fn blendRgb(b: vec3f, s: vec3f, m: u32, fillFactor: f32) -> vec3f {
  switch m {
    case 2u: { return min(b, s); }
    case 3u: { return b * s; }
    case 4u: {
      let sEff = mix(vec3f(1.0), s, fillFactor);
      return vec3f(1.0) - dodge(vec3f(1.0) - b, vec3f(1.0) - sEff);
    }
    case 5u: {
      let sEff = mix(vec3f(1.0), s, fillFactor);
      return max(vec3f(0.0), b + sEff - vec3f(1.0));
    }
    case 6u: { return select(b, s, dot(s, vec3f(1.0)) < dot(b, vec3f(1.0))); }
    case 7u: { return max(b, s); }
    case 8u: { return vec3f(1.0) - (vec3f(1.0) - b) * (vec3f(1.0) - s); }
    case 9u: {
      let sEff = s * fillFactor;
      return dodge(b, sEff);
    }
    case 10u: {
      let sEff = s * fillFactor;
      return min(vec3f(1.0), b + sEff);
    }
    case 11u: { return select(b, s, dot(s, vec3f(1.0)) > dot(b, vec3f(1.0))); }
    case 12u: { return hard(s, b); }
    case 13u: { return soft(b, s); }
    case 14u: { return hard(b, s); }
    case 15u: {
      let sEff = mix(vec3f(0.5), s, fillFactor);
      return vivid(b, sEff);
    }
    case 16u: {
      let sEff = mix(vec3f(0.5), s, fillFactor);
      return clamp(b + 2.0 * sEff - vec3f(1.0), vec3f(0.0), vec3f(1.0));
    }
    case 17u: { return select(max(b, 2.0 * s - vec3f(1.0)), min(b, 2.0 * s), s < vec3f(0.5)); }
    case 18u: {
      let sEff = mix(vec3f(0.5), s, fillFactor);
      return step(vec3f(0.5), vivid(b, sEff));
    }
    case 19u: {
      let sEff = s * fillFactor;
      return abs(b - sEff);
    }
    case 20u: { return b + s - 2.0 * b * s; }
    case 21u: { return max(vec3f(0.0), b - s); }
    case 22u: {
      return vec3f(
        select(min(1.0, b.x / max(s.x, 0.000001)), 1.0, s.x == 0.0),
        select(min(1.0, b.y / max(s.y, 0.000001)), 1.0, s.y == 0.0),
        select(min(1.0, b.z / max(s.z, 0.000001)), 1.0, s.z == 0.0)
      );
    }
    case 23u: { return setLum(setSat(s, sat(b)), lum(b)); }
    case 24u: { return setLum(setSat(b, sat(s)), lum(b)); }
    case 25u: { return setLum(s, lum(b)); }
    case 26u: { return setLum(b, lum(s)); }
    default: { return s; }
  }
}

fn isSpecialFillMode(m: u32) -> bool {
  return m == 4u || m == 5u || m == 9u || m == 10u || m == 15u || m == 16u || m == 18u || m == 19u;
}

fn hueRange(i: i32) -> vec3f {
  let v = round(textureLoad(curveLut, vec2i(i, 0), 0) * 255.0);
  return vec3f(v.r + 256.0 * v.g - 180.0, v.b - 100.0, v.a - 100.0);
}

fn shiftUnit(v: f32, change: f32) -> f32 {
  return mix(v, select(0.0, 1.0, change > 0.0), min(1.0, abs(change) / 100.0));
}

fn shiftHsl(rgb: vec3f) -> vec3f {
  let light = 0.5 * (lo(rgb) + hi(rgb));
  let delta = sat(rgb);
  let master = hueRange(0);
  if (delta <= 0.000001) {
    return vec3f(shiftUnit(light, master.z));
  }
  // Hue in sectors. Range weights are always measured on the input color.
  var h = 0.0;
  if (hi(rgb) == rgb.r) {
    h = (rgb.g - rgb.b) / delta;
    if (h < 0.0) { h += 6.0; }
  } else if (hi(rgb) == rgb.g) {
    h = 2.0 + (rgb.b - rgb.r) / delta;
  } else {
    h = 4.0 + (rgb.r - rgb.g) / delta;
  }
  let sector = i32(floor(h)) % 6;
  let adjustment = master + mix(hueRange(1 + sector), hueRange(1 + (sector + 1) % 6), fract(h));
  if (all(adjustment == vec3f(0.0))) { return rgb; }
  let s = shiftUnit(delta / max(0.000001, 1.0 - abs(2.0 * light - 1.0)), adjustment.y);
  let l = shiftUnit(light, adjustment.z);
  let hue = fract((h + adjustment.x / 60.0) / 6.0 + vec3f(0.0, 2.0/3.0, 1.0/3.0));
  let unit = clamp(abs(6.0 * hue - 3.0) - 1.0, vec3f(0.0), vec3f(1.0));
  return l + (unit - 0.5) * (s * (1.0 - abs(2.0 * l - 1.0)));
}

fn params(i: i32) -> vec4f {
  return round(textureLoad(curveLut, vec2i(i, 0), 0) * 255.0);
}

fn tonal(rgb: vec3f) -> vec3f {
  let slot = vec3i(round(rgb * 255.0));
  return vec3f(textureLoad(curveLut, vec2i(slot.r, 0), 0).r,
               textureLoad(curveLut, vec2i(slot.g, 0), 0).g,
               textureLoad(curveLut, vec2i(slot.b, 0), 0).b);
}

fn whiteBalance(rgb: vec3f) -> vec3f {
  let v = (vec4f(params(0).a, params(1).a, params(2).a, params(3).a) - 100.0) / 100.0;
  let gains = vec3f(v.x, 0.0, -v.x) + v.y * vec3f(0.5, -0.65, 0.5);
  let c = saturate(rgb + 0.75 * gains * rgb * (1.0 - rgb));
  // Prefer muted colors, with reduced boost around warm skin tones.
  let skin = smoothstep(0.0, 0.15, c.r - c.b) * smoothstep(-0.04, 0.04, min(c.r-c.g,c.g-c.b));
  let boost = v.w * (1.0 - sat(c)) * (1.0 - 0.65 * skin);
  return saturate(mix(vec3f(lum(c)), c, (1.0 + v.z) * (1.0 + boost)));
}

// The first six weights are chroma wedges. White and black reach only
// their respective halves, with neutrals excluding the two endpoints.
fn selective(rgb: vec3f) -> vec3f {
  let high = hi(rgb);
  let low = lo(rgb);
  let mid = rgb.r + rgb.g + rgb.b - low - high;
  let first = max(rgb - mid, vec3f(0.0));
  let second = max(mid - rgb, vec3f(0.0));
  let w = array<f32,9>(first.r, second.b, first.g, second.r, first.b, second.g,
    max(0.0, 2.0*low-1.0), 1.0 - abs(high+low-1.0), max(0.0, 1.0-2.0*high));
  let absolute = params(9).r > 0.0;
  var result = rgb;
  for (var i=0; i<9; i++) {
    if (w[i] <= 0.0) { continue; }
    let ink = (params(i)-100.0)/100.0;
    let change = -(ink.rgb + ink.a * (1.0 - ink.rgb));
    let relative = 1.0-rgb;
    result += w[i] * clamp(change * select(relative, vec3f(1.0), absolute), -rgb, 1.0-rgb);
  }
  return saturate(result);
}

fn unpackPair(i: i32) -> vec2f {
  let v = params(i);
  return (v.rb + 256.0 * v.ga - 200.0) / 100.0;
}

fn monochrome(rgb: vec3f) -> vec3f {
  let a = unpackPair(0);
  let b = unpackPair(1);
  let c = unpackPair(2);
  let mid = rgb.r + rgb.g + rgb.b - hi(rgb) - lo(rgb);
  let y = saturate(lo(rgb) + dot(max(rgb-mid,vec3f(0.0)),vec3f(a.x,b.x,c.x)) +
    dot(max(mid-rgb,vec3f(0.0)),vec3f(b.y,c.y,a.y)));
  let tint = params(3);
  if (tint.a == 0.0) { return vec3f(y); }
  return setLum(tint.rgb/255.0, y);
}

fn mixChannels(rgb: vec3f) -> vec3f {
  let c = vec4f(rgb,1.0);
  let red = dot(c,vec4f(unpackPair(0),unpackPair(1)));
  if (params(6).r > 0.0) { return vec3f(saturate(red)); }
  return saturate(vec3f(red,dot(c,vec4f(unpackPair(2),unpackPair(3))),dot(c,vec4f(unpackPair(4),unpackPair(5)))));
}

fn noiseAt(xy: vec2i) -> f32 {
  var h = bitcast<u32>(xy.x) * 747796405u + bitcast<u32>(xy.y) * 2891336453u + p.seed;
  h = ((h >> ((h >> 28u) + 4u)) ^ h) * 277803737u;
  return f32((h >> 22u) ^ h) / 4294967296.0 - 0.5;
}

fn filmGrain(rgb: vec3f, xy: vec2i) -> vec3f {
  let v = params(0).rgb / 100.0;
  let pos = vec2f(xy) / (1.0 + 7.0 * v.y * v.y);
  let cell = vec2i(floor(pos));
  let f = smoothstep(vec2f(0.0),vec2f(1.0),fract(pos));
  let coarse = mix(mix(noiseAt(cell),noiseAt(cell+vec2i(1,0)),f.x),
                   mix(noiseAt(cell+vec2i(0,1)),noiseAt(cell+vec2i(1,1)),f.x),f.y);
  let n = mix(coarse, noiseAt(xy+vec2i(121,73)), v.z);
  return saturate(rgb + n * v.x * (0.22 + 0.35 * (1.0 - abs(2.0*lum(rgb)-1.0))));
}

// Interpolate alpha-weighted moments, not straight colors. One grid cell
// spans eight document pixels even when the viewport changes mip levels.
fn localMoments(xy: vec2i) -> vec3f {
  let scale = i32(p.mipScale);
  let cell = max(1, 8 / scale);
  let offset = (vec2i(p.docOriginX,p.docOriginY) & vec2i(7)) / scale;
  let q = (vec2f(xy + offset) + 0.5) / f32(cell) - 0.5;
  let f = fract(q);
  let edge = vec2i(textureDimensions(topTex)) - 1;
  let a = clamp(vec2i(floor(q)),vec2i(0),edge);
  let b = clamp(vec2i(floor(q))+1,vec2i(0),edge);
  let row0 = mix(textureLoad(topTex,a,0),textureLoad(topTex,vec2i(b.x,a.y),0),f.x);
  let row1 = mix(textureLoad(topTex,vec2i(a.x,b.y),0),textureLoad(topTex,b,0),f.x);
  return mix(row0,row1,f.y).rgb;
}

fn clarityLight(y: f32, xy: vec2i, amount: f32) -> f32 {
  let m = localMoments(xy);
  if (m.z < 0.0001) { return y; }
  let mean = m.x / m.z;
  let variance = max(0.0,m.y / m.z - mean*mean);
  // Suppress sensor noise with a small range-weighted tent before forming
  // the mid-frequency band. Preserve real edges and ignore transparent RGB.
  var local = y;
  if (p.mipScale <= 2u) {
    var sum = 0.0;
    var weight = 0.0;
    let limit = vec2i(textureDimensions(bottomTex))-1;
    for (var j=-1; j<=1; j++) {
      for (var i=-1; i<=1; i++) {
        let c = textureLoad(bottomTex,clamp(xy+vec2i(i,j),vec2i(0),limit),0);
        let l = lum(c.rgb);
        let w = c.a * f32((2-abs(i))*(2-abs(j))) * (1.0-smoothstep(0.04,0.22,abs(y-l)));
        sum += l*w;
        weight += w;
      }
    }
    local = mix(y, sum/max(weight,0.000001),1.0/f32(p.mipScale));
  }
  let band = sign(y-mean) * clamp(sign(y-mean)*(local-mean),0.0,abs(y-mean));
  let mid = 4.0*y*(1.0-y);
  // Roll off at silhouettes, highlights and deep shadows. A negative
  // setting reduces local separation without blurring the RGB image.
  let gain = mid*mid / (1.0 + 12.0*variance + 2.0*abs(band));
  return saturate(y + amount * gain * band);
}

// Luminance USM. [1,4,6,4,1]/16 approximates a Gaussian with sigma 1 px.
// At lower resolutions use three taps with the same document-space variance.
fn unsharpDetail(y: f32, xy: vec2i, masking: f32) -> vec2f {
  let scale = f32(p.mipScale);
  let side = 0.5 / (scale * scale);
  let weights = select(vec3f(1.0-2.0*side,side,0.0),vec3f(6,4,1),p.mipScale == 1u);
  let radius = select(1,2,p.mipScale == 1u);
  let limit = vec2i(textureDimensions(bottomTex)) - 1;
  var sum = 0.0;
  var squares = 0.0;
  var weight = 0.0;
  for (var j=-radius; j<=radius; j++) {
    for (var i=-radius; i<=radius; i++) {
      let c = textureLoad(bottomTex,clamp(xy+vec2i(i,j),vec2i(0),limit),0);
      let w = weights[abs(i)] * weights[abs(j)] * c.a;
      let delta = y - lum(c.rgb);
      sum += delta * w;
      squares += delta * delta * w;
      weight += w;
    }
  }
  let detail = sum / max(weight,0.000001);
  // Contrast across the entire footprint keeps both sides of an edge.
  // Measure around the center pixel to avoid cancellation on flat fields.
  var mask = 1.0;
  if (masking > 0.0) {
    let variance = max(0.0, squares / max(weight,0.000001) - detail*detail);
    let threshold = masking * (0.01 + 0.19 * masking);
    mask = smoothstep(0.65*threshold,1.25*threshold,sqrt(variance)*scale);
  }
  // Fade in over two levels to avoid a hard noise threshold.
  return vec2f(detail * smoothstep(2.0/255.0,4.0/255.0,abs(detail)),mask);
}

fn localContrast(rgb: vec3f, xy: vec2i) -> vec3f {
  let v = (params(0) - vec4f(100,100,0,0)) / 100.0;
  var crisp = rgb;
  if (v.x != 0.0 || v.z != 0.0) {
    let y = lum(rgb);
    var light = y;
    if (v.x != 0.0) { light = clarityLight(y,xy,v.x); }
    if (v.z != 0.0) {
      let usm = unsharpDetail(y,xy,v.w);
      light += v.z * usm.x * usm.y;
    }
    crisp = setLum(rgb,saturate(light));
  }
  if (v.y == 0.0) { return crisp; }
  // Keep the dark-channel footprint independent from clarity.
  var dark = lo(rgb);
  let limit = vec2i(textureDimensions(bottomTex)) - 1;
  let taps = select(2, 1, p.mipScale >= 4u);
  let stepSize = max(1, 2 / i32(p.mipScale));
  let reach = min(1.0, 4.0/f32(p.mipScale));
  for (var j=-taps; j<=taps; j++) {
    for (var i=-taps; i<=taps; i++) {
      let c = textureLoad(bottomTex,clamp(xy+vec2i(i,j)*stepSize,vec2i(0),limit),0);
      dark = min(dark, mix(lo(rgb),lo(c.rgb),c.a * reach));
    }
  }
  let haze = max(v.y,0.0) * min(0.65,0.75*dark);
  let clear = (crisp - haze * vec3f(0.92,0.95,1.0)) / (1.0 - haze);
  return saturate(mix(clear,vec3f(0.92,0.95,1.0),max(-v.y,0.0)*0.55));
}

fn cubeAt(v: vec3i) -> vec3f {
  return textureLoad(curveLut, vec2i(v.x+17*(v.y+17*v.z),0),0).rgb;
}

fn cubeSlice(a: vec3i, f: vec2f) -> vec3f {
  return mix(mix(cubeAt(a),cubeAt(a+vec3i(1,0,0)),f.x),
             mix(cubeAt(a+vec3i(0,1,0)),cubeAt(a+vec3i(1,1,0)),f.x),f.y);
}

fn lookupColor(rgb: vec3f) -> vec3f {
  let pos = rgb*16.0;
  let a = min(vec3i(pos),vec3i(15));
  let f = pos - vec3f(a);
  return mix(rgb, mix(cubeSlice(a,f.xy),cubeSlice(a+vec3i(0,0,1),f.xy),f.z), p.lookupStrength);
}

fn adjusted(rgb: vec3f, xy: vec2i) -> vec3f {
  let doc = vec2i(p.docOriginX,p.docOriginY) + xy * i32(p.mipScale);
  switch p.operation {
    case 4u: { return tonal(rgb); }
    case 5u: { return shiftHsl(rgb); }
    case 7u: { return whiteBalance(tonal(rgb)); }
    case 8u: { return selective(rgb); }
    case 9u: {
      let jitter = noiseAt(doc)*params(0).a;
      return textureLoad(curveLut,vec2i(i32(clamp(round(lum(rgb)*255.0+jitter),0.0,255.0)),0),0).rgb;
    }
    case 10u: { return vec3f(step(params(0).r,round(lum(rgb)*255.0))); }
    case 11u: {
      let v = params(0);
      let c = mix(rgb, rgb*v.rgb/255.0, v.a/100.0);
      return select(c,setLum(c,lum(rgb)),params(1).r>0.0);
    }
    case 12u: { return monochrome(rgb); }
    case 13u: { return mixChannels(rgb); }
    case 14u: { return filmGrain(rgb,doc); }
    case 15u: { return localContrast(rgb,xy); }
    case 18u: { return vec3f(unsharpDetail(lum(rgb),xy,params(0).a/100.0).y); }
    case 16u: { return lookupColor(rgb); }
    case 17u: {
      let v = hueRange(0);
      let l = shiftUnit(0.5*(hi(rgb)+lo(rgb)),v.z);
      let h = fract(v.x/360.0 + vec3f(0.0, 2.0/3.0, 1.0/3.0));
      return l + (saturate(abs(6.0*h-3.0)-1.0)-0.5) * (max(0.0,v.y)/100.0 * (1.0-abs(2.0*l-1.0)));
    }
    default: {}
  }
  // v1 balance uses triangular weights at 0, 0.5 and 1. Each axis has
  // half-scale reach. Preserve luminosity using the blend engine's gamut map.
  let shadow = textureLoad(curveLut, vec2i(0, 0), 0);
  let middle = textureLoad(curveLut, vec2i(1, 0), 0);
  let high = textureLoad(curveLut, vec2i(2, 0), 0);
  let t = lo(rgb) + hi(rgb) - 1.0;
  let side = select(shadow, high, t > 0.0);
  let axes = mix(round(middle.rgb * 255.0), round(side.rgb * 255.0), abs(t)) - 100.0;
  let result = rgb + axes / 200.0;
  if (middle.a > 0.5) { return setLum(result, lum(rgb)); }
  return clamp(result, vec3f(0.0), vec3f(1.0));
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) pos: vec3u) {
  let dims = textureDimensions(outTex);
  if (pos.x >= dims.x || pos.y >= dims.y) {
    return;
  }
  let xy = vec2i(pos.xy);
  let b = textureLoad(bottomTex, xy, 0);
  var s: vec4f;
  if (p.operation >= 4u) {
    if (b.a == 0.0 || p.fillOpacity == 0.0 || p.opacity == 0.0) {
      textureStore(outTex, xy, b);
      return;
    }
    s = vec4f(adjusted(b.rgb, xy), 1.0);
  } else {
    s = textureLoad(topTex, xy, 0);
  }

  var coverage = p.maskDefault;
  if (p.hasMask != 0u) {
    let m = textureLoad(maskTex, xy, 0);
    coverage = mix(p.maskDefault, m.r, m.a);
  }
  let maskVal = mix(1.0, coverage, p.maskDensity);
  if (p.operation == 3u) {
    // Pass-through groups already contain the original backdrop. Attenuate
    // their contribution in premultiplied space instead of layering it twice.
    let amount = clamp(maskVal * p.opacity * p.fillOpacity, 0.0, 1.0);
    let alpha = mix(b.a, s.a, amount);
    let premul = mix(b.rgb * b.a, s.rgb * s.a, amount);
    let rgb = select(b.rgb, premul / max(alpha, 0.000001), alpha > 0.0);
    textureStore(outTex, xy, vec4f(rgb, alpha));
    return;
  }

  let specialFill = isSpecialFillMode(p.mode);
  let fillFactor = clamp(p.fillOpacity, 0.0, 1.0);
  var a = s.a * maskVal * clamp(p.opacity, 0.0, 1.0) * select(fillFactor, 1.0, specialFill);
  a = clamp(a, 0.0, 1.0);

  if (p.mode == 1u) {
    let absX = bitcast<u32>(p.docOriginX + i32(pos.x * p.mipScale));
    let absY = bitcast<u32>(p.docOriginY + i32(pos.y * p.mipScale));
    var h = absX * 747796405u + absY * 2891336453u + p.seed;
    h = ((h >> ((h >> 28u) + 4u)) ^ h) * 277803737u;
    h = (h >> 22u) ^ h;
    a = select(0.0, 1.0, (f32(h) / 4294967296.0) < a);
  }

  let blended = blendRgb(b.rgb, s.rgb, p.mode, fillFactor);
  if (p.operation == 1u || p.operation == 2u || p.operation >= 4u) {
    // A clip recolors its base without filling holes or accumulating alpha.
    // Picking needs only the intersection of candidate and base coverage.
    let rgb = select(b.rgb, mix(b.rgb, blended, a), b.a > 0.0);
    let alpha = select(b.a, b.a * a, p.operation == 2u);
    textureStore(outTex, xy, vec4f(rgb, alpha));
    return;
  }
  let outAlpha = a + b.a * (1.0 - a);
  if (outAlpha <= 0.000001) {
    // Preserve bottom straight RGB when bottom carries hidden RGB, else preserve source straight RGB.
    let keepRgb = select(s.rgb, b.rgb, any(b.rgb > vec3f(0.0)));
    textureStore(outTex, xy, vec4f(keepRgb, 0.0));
    return;
  }
  let rgb = (a * (1.0 - b.a) * s.rgb + a * b.a * blended + (1.0 - a) * b.a * b.rgb) / outAlpha;
  textureStore(outTex, xy, vec4f(clamp(rgb, vec3f(0.0), vec3f(1.0)), clamp(outAlpha, 0.0, 1.0)));
}
