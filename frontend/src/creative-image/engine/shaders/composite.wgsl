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
  pad1: u32,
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

fn adjusted(rgb: vec3f) -> vec3f {
  if (p.operation == 4u) {
    let slot = vec3i(round(rgb * 255.0));
    return vec3f(textureLoad(curveLut, vec2i(slot.r, 0), 0).r,
                 textureLoad(curveLut, vec2i(slot.g, 0), 0).g,
                 textureLoad(curveLut, vec2i(slot.b, 0), 0).b);
  }
  if (p.operation == 5u) { return shiftHsl(rgb); }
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
  var s = textureLoad(topTex, xy, 0);
  if (p.operation >= 4u) {
    if (b.a == 0.0 || p.fillOpacity == 0.0 || p.opacity == 0.0) {
      textureStore(outTex, xy, b);
      return;
    }
    s = vec4f(adjusted(b.rgb), 1.0);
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
