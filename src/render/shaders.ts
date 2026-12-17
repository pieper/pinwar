// WGSL sources. One shared chunk (frame uniforms + lighting) is prepended to each scene shader.
import { ATLAS_COLS } from './glyphs';

export const MAX_LIGHTS = 96;

export const COMMON = /* wgsl */ `
struct Frame {
  viewProj: mat4x4f,
  view: mat4x4f,
  invViewProj: mat4x4f,
  lightViewProj: mat4x4f,
  table: mat4x4f,
  camPos: vec4f,     // xyz, w = time (s)
  keyDir: vec4f,     // direction TO the key light (world), w = intensity
  keyColor: vec4f,   // rgb, w = shadow strength
  sky: vec4f,        // hemisphere sky rgb, w = ambient scale
  ground: vec4f,     // hemisphere ground rgb, w = env reflection scale
  params: vec4f,     // x = light count, y = exposure, z = danger pulse 0..1, w = fever 0..1
  screen: vec4f,     // width, height, 1/width, 1/height
  board: vec4f,      // x = metres per unit, y = dynasty index, z = phase (0 aim,1 shoot,2 desc,3 over), w = launchX
  proj: mat4x4f,
  gobo: vec4f,       // key-light window: x strength, y lattice mix (0 blinds .. 1 lattice), z time, w shaft density
};
// extra: x = local smoke density around the light (feeds the volumetric haze), y = source radius (m)
struct Light { posRadius: vec4f, colorIntensity: vec4f, extra: vec4f };

@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var<storage, read> lights: array<Light>;
@group(0) @binding(2) var shadowMap: texture_depth_2d;
@group(0) @binding(3) var shadowSampler: sampler_comparison;

const PI = 3.14159265;

fn hash12(p: vec2f) -> f32 {
  var p3 = fract(vec3f(p.x, p.y, p.x) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
fn vnoise(p: vec2f) -> f32 {
  let i = floor(p); let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2f(1, 0)), u.x), mix(hash12(i + vec2f(0, 1)), hash12(i + vec2f(1, 1)), u.x), u.y);
}
fn fbm(p0: vec2f) -> f32 {
  var p = p0; var a = 0.5; var s = 0.0;
  for (var i = 0; i < 5; i++) { s += a * vnoise(p); p = p * 2.03 + vec2f(17.1, 9.2); a *= 0.5; }
  return s;
}

// Analytic "noir club" environment for reflections: dark room, warm overhead lamp,
// red & teal neon strips, a pale window. Roughness widens and dims the lobes.
fn envLobe(d: vec3f, dir: vec3f, sharp: f32, rough: f32) -> f32 {
  let e = mix(sharp, 6.0, clamp(rough, 0.0, 1.0));
  let norm = mix(1.0, 0.06, clamp(rough, 0.0, 1.0));
  return pow(max(dot(d, normalize(dir)), 0.0), e) * norm;
}
fn envColor(d: vec3f, rough: f32) -> vec3f {
  var c = mix(vec3f(0.006, 0.004, 0.006), vec3f(0.035, 0.022, 0.03), clamp(d.y * 0.5 + 0.5, 0.0, 1.0));
  c += vec3f(1.0, 0.72, 0.42) * 7.0 * envLobe(d, vec3f(-0.25, 1.0, 0.35), 220.0, rough);
  c += vec3f(1.0, 0.12, 0.18) * 2.4 * envLobe(d, vec3f(-1.0, 0.25, -0.55), 60.0, rough);
  c += vec3f(0.1, 0.9, 0.85) * 1.6 * envLobe(d, vec3f(1.0, 0.2, -0.45), 60.0, rough);
  c += vec3f(0.55, 0.62, 0.75) * 1.2 * envLobe(d, vec3f(0.2, 0.45, 1.0), 30.0, rough);
  return c * F.ground.w;
}

fn shadowFactor(wpos: vec3f, nrm: vec3f) -> f32 {
  let p = F.lightViewProj * vec4f(wpos + nrm * 0.004, 1.0);
  let ndc = p.xyz / p.w;
  let uv = vec2f(ndc.x * 0.5 + 0.5, -ndc.y * 0.5 + 0.5);
  if (any(uv < vec2f(0.0)) || any(uv > vec2f(1.0)) || ndc.z > 1.0) { return 1.0; }
  let texel = 1.0 / vec2f(textureDimensions(shadowMap));
  var s = 0.0;
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      s += textureSampleCompareLevel(shadowMap, shadowSampler, uv + vec2f(f32(x), f32(y)) * texel * 1.5, ndc.z - 0.0015);
    }
  }
  return mix(1.0, s / 9.0, F.keyColor.w);
}

fn shadowHard(wpos: vec3f) -> f32 {
  let p = F.lightViewProj * vec4f(wpos, 1.0);
  let ndc = p.xyz / p.w;
  let uv = vec2f(ndc.x * 0.5 + 0.5, -ndc.y * 0.5 + 0.5);
  if (any(uv < vec2f(0.0)) || any(uv > vec2f(1.0)) || ndc.z > 1.0) { return 1.0; }
  return textureSampleCompareLevel(shadowMap, shadowSampler, uv, ndc.z - 0.002);
}

// The noir key light comes through a window: venetian blinds in the 1920s eras, a carved Chinese
// lattice in the ancient ones (F.gobo.y crossfades). Returns how much of the window's light reaches
// wpos (0..1), in the light's own frame so the pattern is projected, not painted on.
fn goboLit(wpos: vec3f) -> f32 {
  let p = F.lightViewProj * vec4f(wpos, 1.0);
  let q = p.xy / p.w * 1.05;                       // metres across the light's ortho frustum
  let ca = 0.9287; let sa = 0.3709;                // window turned ~22° to the table
  let r = vec2f(ca * q.x - sa * q.y, sa * q.x + ca * q.y);
  let win = (1.0 - smoothstep(0.6, 0.8, abs(r.x - 0.04))) * (1.0 - smoothstep(0.66, 0.86, abs(r.y + 0.02)));
  // blinds: slats drifting in a ceiling fan's breeze, and the window's central mullion
  let period = 0.05;
  let sway = sin(F.gobo.z * 0.35) * 0.16 + sin(F.gobo.z * 0.91 + 1.3) * 0.05;
  let fb = fract(r.y / period + sway);
  let blinds = smoothstep(0.06, 0.2, fb) * (1.0 - smoothstep(0.5, 0.64, fb)) * smoothstep(0.01, 0.022, abs(r.x - 0.04));
  // lattice: square fretwork with a 45° overlay, light falls through the little triangles between bars
  let pl = 0.15;
  let g = abs(fract(r / pl + 0.5) - 0.5) * pl;
  let rd = vec2f(r.x + r.y, r.x - r.y) * 0.70710678;
  let pd = pl * 1.41421356;
  let gd = abs(fract(rd / pd + 0.5) - 0.5) * pd;
  let bar = min(min(g.x, g.y), min(gd.x, gd.y));
  let lattice = smoothstep(0.012, 0.019, bar);
  return win * mix(blinds, lattice, F.gobo.y);
}
fn goboMask(wpos: vec3f) -> f32 {
  if (F.gobo.x <= 0.0) { return 1.0; }
  return mix(1.0, 0.24 + 0.76 * goboLit(wpos), F.gobo.x);
}

fn D_GGX(NdH: f32, a: f32) -> f32 { let a2 = a * a; let d = NdH * NdH * (a2 - 1.0) + 1.0; return a2 / (PI * d * d + 1e-7); }
fn V_SmithJoint(NdV: f32, NdL: f32, a: f32) -> f32 {
  let gv = NdL * sqrt(NdV * NdV * (1.0 - a) + a);
  let gl = NdV * sqrt(NdL * NdL * (1.0 - a) + a);
  return 0.5 / (gv + gl + 1e-5);
}
fn F_Schlick(f0: vec3f, VdH: f32) -> vec3f { return f0 + (1.0 - f0) * pow(1.0 - VdH, 5.0); }

fn brdf(N: vec3f, V: vec3f, L: vec3f, albedo: vec3f, metal: f32, rough: f32) -> vec3f {
  let H = normalize(V + L);
  let NdL = max(dot(N, L), 0.0);
  let NdV = max(dot(N, V), 1e-3);
  let NdH = max(dot(N, H), 0.0);
  let VdH = max(dot(V, H), 0.0);
  let a = max(rough * rough, 0.002);
  let f0 = mix(vec3f(0.04), albedo, metal);
  let Fr = F_Schlick(f0, VdH);
  let spec = D_GGX(NdH, a) * V_SmithJoint(NdV, NdL, a) * Fr;
  let diff = (1.0 - Fr) * (1.0 - metal) * albedo / PI;
  return (diff + spec) * NdL;
}

/** Full lighting: key light (shadowed) + point lights + hemisphere ambient + env reflection. */
fn shade(wpos: vec3f, N: vec3f, albedo: vec3f, metal: f32, rough: f32, ao: f32) -> vec3f {
  let V = normalize(F.camPos.xyz - wpos);
  var c = vec3f(0.0);
  let sh = shadowFactor(wpos, N) * goboMask(wpos);
  c += brdf(N, V, normalize(F.keyDir.xyz), albedo, metal, rough) * F.keyColor.rgb * F.keyDir.w * sh;
  let n = u32(F.params.x);
  for (var i = 0u; i < n; i++) {
    let Lt = lights[i];
    let Lv = Lt.posRadius.xyz - wpos;
    let d2 = dot(Lv, Lv);
    let r = Lt.posRadius.w;
    let win = clamp(1.0 - (d2 * d2) / (r * r * r * r), 0.0, 1.0);
    // Sphere light of radius rs: no near-field blow-up, and a glossy reflection of it is a soft disc
    // (the GGX lobe widens by rs/2d, energy-conserving) instead of a white pin-point.
    let rs = max(Lt.extra.y, 0.05);
    let att = win * win / (d2 + rs * rs);
    if (att > 1e-5) {
      let rl = sqrt(clamp(rough * rough + rs * inverseSqrt(d2) * 0.5, 0.0, 1.0));
      c += brdf(N, V, Lv * inverseSqrt(d2), albedo, metal, rl) * Lt.colorIntensity.rgb * Lt.colorIntensity.w * att;
    }
  }
  let hemi = mix(F.ground.rgb, F.sky.rgb, N.y * 0.5 + 0.5) * F.sky.w;
  let f0 = mix(vec3f(0.04), albedo, metal);
  let NdV = max(dot(N, V), 1e-3);
  let Fr = f0 + (max(vec3f(1.0 - rough), f0) - f0) * pow(1.0 - NdV, 5.0);
  c += hemi * albedo * (1.0 - metal) * ao;
  c += envColor(reflect(-V, N), rough) * Fr * ao;
  return c;
}
`;

// ---------------------------------------------------------------------------------------------
// Instanced PBR objects: blocks, balls, pickups, cabinet. Material id in params.w.
export const OBJECT_WGSL = COMMON + /* wgsl */ `
struct VIn {
  @location(0) pos: vec3f, @location(1) nrm: vec3f, @location(2) uv: vec2f,
  @location(3) m0: vec4f, @location(4) m1: vec4f, @location(5) m2: vec4f, @location(6) m3: vec4f,
  @location(7) color: vec4f, @location(8) params: vec4f, @location(9) scale: vec4f, @location(10) extra: vec4f,
};
struct VOut {
  @builtin(position) clip: vec4f,
  @location(0) wpos: vec3f, @location(1) nrm: vec3f, @location(2) uv: vec2f, @location(3) lpos: vec3f,
  @location(4) color: vec4f, @location(5) @interpolate(flat) params: vec4f, @location(6) @interpolate(flat) scale: vec4f,
  @location(7) @interpolate(flat) extra: vec4f,
};

// Mahjong tile faces: one painted motif per layer (premultiplied, linear after sRGB decode).
@group(1) @binding(0) var motifTex: texture_2d_array<f32>;
@group(1) @binding(1) var motifSamp: sampler;

@vertex fn vs(v: VIn) -> VOut {
  let M = mat4x4f(v.m0, v.m1, v.m2, v.m3);
  let wp = M * vec4f(v.pos, 1.0);
  let s = max(v.scale.xyz, vec3f(1e-6));
  let n = (M * vec4f(v.nrm / (s * s), 0.0)).xyz;
  var o: VOut;
  o.clip = F.viewProj * wp;
  o.wpos = wp.xyz; o.nrm = normalize(n); o.uv = v.uv; o.lpos = v.pos;
  o.color = v.color; o.params = v.params; o.scale = v.scale; o.extra = v.extra;
  return o;
}

@vertex fn vsShadow(v: VIn) -> @builtin(position) vec4f {
  let M = mat4x4f(v.m0, v.m1, v.m2, v.m3);
  return F.lightViewProj * (M * vec4f(v.pos, 1.0));
}

@fragment fn fs(i: VOut, @builtin(front_facing) ff: bool) -> @location(0) vec4f {
  var N = normalize(i.nrm);
  if (!ff) { N = -N; }
  let mat = u32(i.params.w + 0.5);
  var albedo = i.color.rgb;
  var metal = i.params.x;
  var rough = i.params.y;
  var emis = vec3f(0.0);
  let t = F.camPos.w;
  let lp = i.lpos;
  // Tile-face motif coordinates (flat top of the rounded box spans about +-0.36); derivatives taken
  // here, in uniform control flow, for the explicit-gradient sample inside the material branch.
  let muv = lp.xz / 0.72 + 0.5;
  let mdx = dpdx(muv);
  let mdy = dpdy(muv);

  if (mat == 1u) {
    // Mahjong tile: a bone/ivory face layer over a jewel-tone back (the tier colour), with the suit
    // painted into the face. extra: x damage 0..1, y danger 0..1, z hit flash, w bomb kind; scale.w = motif.
    let face = smoothstep(-0.17, -0.11, lp.y);
    let grain = fbm(lp.xz * 5.0 + vec2f(lp.y * 2.5, i.color.g * 7.0));
    // vault walls (extra.w = 4) have a hammered gunmetal face instead of bone
    let iron = step(3.5, i.extra.w);
    let ham = fbm(lp.xz * 16.0 + lp.y * 9.0);
    let ivory = mix(vec3f(0.80, 0.73, 0.56) * (0.88 + 0.2 * grain), vec3f(0.11, 0.105, 0.1) * (0.7 + 0.6 * ham), iron);
    let veins = fbm(lp.xz * 7.0 + lp.y * 3.0 + vec2f(i.extra.w * 3.1, i.color.r * 9.0));
    let back = i.color.rgb * (0.7 + 0.6 * veins);
    albedo = mix(back, ivory, face);
    rough = mix(rough, mix(0.3, 0.34 + 0.2 * ham, iron), face);
    metal = mix(metal * (1.0 - face), 0.9, iron * face);
    // the dark glue seam between the two layers
    albedo *= 1.0 - 0.65 * (1.0 - smoothstep(0.0, 0.02, abs(lp.y + 0.14)));
    // painted, engraved motif on the face
    let top = smoothstep(0.42, 0.48, lp.y);
    let mo = textureSampleGrad(motifTex, motifSamp, muv, i32(i.scale.w + 0.5), mdx, mdy) * top;
    albedo = albedo * (1.0 - mo.a) + mo.rgb;
    rough = mix(rough, 0.42, mo.a);
    // Cracks spread with damage (grime in the bone)
    let cr = abs(fbm(lp.xz * 11.0 + vec2f(lp.y * 5.0, 3.0)) - 0.5);
    let crack = (1.0 - smoothstep(0.0, 0.035 * i.extra.x, cr)) * step(0.02, i.extra.x);
    albedo = mix(albedo, vec3f(0.045, 0.03, 0.02), crack * 0.85);
    // Menacing danger: molten glow through the cracks + pulse
    let pulse = 0.55 + 0.45 * sin(t * 6.0 + lp.x * 3.0);
    emis += vec3f(1.0, 0.12, 0.04) * i.extra.y * (0.25 * pulse + crack * 3.0 * pulse);
    // Bombs: the painted character (中 / 東 / 爆) glows like a paper lantern
    if (i.extra.w > 0.5 && i.extra.w < 3.5) {
      let ink = mo.rgb / max(mo.a, 1e-3);
      emis += (ink * 3.0 + vec3f(0.9, 0.35, 0.08)) * mo.a * (1.6 + 1.2 * sin(t * 5.0));
    }
    emis += vec3f(1.0, 0.95, 0.8) * i.extra.z * 2.5;
  } else if (mat == 2u) {
    // Chrome ball; extra.x = speed boost 0..1 heats it like a tracer round
    emis += vec3f(1.0, 0.45, 0.12) * i.extra.x * 1.6;
  } else if (mat == 3u) {
    // Jade / lotus treat disc: wrapped light + inner glow; extra.x = pulse
    let ring = smoothstep(0.42, 0.48, length(lp.xz)) * step(0.0, lp.y);
    albedo = mix(albedo, vec3f(1.0, 0.78, 0.35), ring);
    metal = mix(metal, 1.0, ring);
    emis += i.color.rgb * (0.35 + 1.8 * i.extra.x) * (1.0 - ring);
  } else if (mat == 4u) {
    // Mystic crystal splitter: fresnel glow
    let V = normalize(F.camPos.xyz - i.wpos);
    let fres = pow(1.0 - abs(dot(N, V)), 2.0);
    emis += i.color.rgb * (0.5 + 2.5 * fres + 2.0 * i.extra.x);
  } else if (mat == 5u) {
    // Lacquer cabinet with fine gold art-deco pinstripes along the length
    let stripe = smoothstep(0.92, 0.97, fract(lp.z * i.scale.z / 0.05)) * smoothstep(0.3, 0.45, lp.y);
    albedo = mix(albedo, vec3f(1.0, 0.75, 0.32), stripe * 0.6);
    metal = mix(metal, 1.0, stripe * 0.6);
  } else if (mat == 6u) {
    // Self-lit emissive (lamps, launcher glow)
    emis += i.color.rgb * i.params.z;
  } else if (mat == 7u) {
    // Backglass: textured light-box handled in its own pipeline; fallback glow
    emis += i.color.rgb * i.params.z;
  } else if (mat == 8u) {
    // Carved jade (toys): waxy and veined, with light glowing up through the stone as the toy
    // charges (extra.x) and flashing on a hit (extra.y). Wrap and fresnel fake the translucency.
    let V = normalize(F.camPos.xyz - i.wpos);
    let veins = fbm(lp.xz * 9.0 + vec2f(lp.y * 6.0, i.extra.w * 3.0));
    let cloud = smoothstep(0.35, 0.75, veins);
    albedo = mix(i.color.rgb * 0.55, mix(i.color.rgb, vec3f(0.85, 0.95, 0.8), 0.35), cloud);
    let fres = pow(1.0 - abs(dot(N, V)), 3.0);
    emis += i.color.rgb * ((0.03 + 0.8 * i.extra.x) * (0.4 + 1.0 * cloud) + 2.5 * i.extra.y) + i.color.rgb * fres * (0.1 + 0.4 * i.extra.x);
  }

  var c = shade(i.wpos, N, albedo, metal, rough, 1.0);
  c += emis + albedo * i.params.z * select(1.0, 0.0, mat == 6u || mat == 4u || mat == 3u || mat == 8u);
  return vec4f(c, 1.0);
}
`;

// ---------------------------------------------------------------------------------------------
// The playfield: one subdivided quad in table space, all detail procedural.
export const PLAYFIELD_WGSL = COMMON + /* wgsl */ `
struct PF { rect: vec4f, info: vec4f };  // rect: x0,y0 (board units) w,h; info: x = dangerY, y = launchY, z = cell
@group(1) @binding(0) var<uniform> P: PF;
// Inlay masks: r = mother-of-pearl, g = gold (leaf + cloisonne wire), b = engraved line.
@group(1) @binding(1) var inlayTex: texture_2d<f32>;
@group(1) @binding(2) var inlaySamp: sampler;

struct VOut { @builtin(position) clip: vec4f, @location(0) wpos: vec3f, @location(1) b: vec2f, @location(2) uv: vec2f };

@vertex fn vs(@location(0) pos: vec3f, @location(1) nrm: vec3f, @location(2) uv: vec2f) -> VOut {
  let bx = P.rect.x + uv.x * P.rect.z;
  let by = P.rect.y + uv.y * P.rect.w;
  let S = F.board.x;
  let local = vec4f((bx - 220.0) * S, 0.0, (by - 590.0) * S, 1.0);
  let wp = F.table * local;
  var o: VOut;
  o.clip = F.viewProj * wp; o.wpos = wp.xyz; o.b = vec2f(bx, by); o.uv = uv;
  return o;
}

fn inlayHeight(m: vec4f) -> f32 { return m.r * 0.5 + m.g * 0.8 - m.b * 0.9; }

fn lineMask(d: f32, w: f32, aa: f32) -> f32 { return 1.0 - smoothstep(w - aa, w + aa, abs(d)); }

@fragment fn fs(i: VOut) -> @location(0) vec4f {
  let b = i.b;
  let t = F.camPos.w;
  let aa = max(fwidth(b.x), 0.02) * 0.9;
  let inField = step(0.0, b.x) * step(b.x, 440.0) * step(0.0, b.y) * step(b.y, 590.0);
  let launchY = P.info.y;

  // Inlay masks + relief: pearl and gold sit proud of the lacquer, engraving is a groove, so the
  // edges of every plate catch the key light and the fireworks.
  let m = textureSample(inlayTex, inlaySamp, i.uv);
  let ts = vec2f(textureDimensions(inlayTex, 0));
  let du = vec2f(1.5 / ts.x, 0.0);
  let dv = vec2f(0.0, 1.5 / ts.y);
  let hx = inlayHeight(textureSample(inlayTex, inlaySamp, i.uv + du)) - inlayHeight(textureSample(inlayTex, inlaySamp, i.uv - du));
  let hy = inlayHeight(textureSample(inlayTex, inlaySamp, i.uv + dv)) - inlayHeight(textureSample(inlayTex, inlaySamp, i.uv - dv));
  let unitsPerTexel = P.rect.z / ts.x;
  let slope = vec2f(hx, hy) / (3.0 * unitsPerTexel) * 0.22;
  let N = normalize((F.table * vec4f(-slope.x, 1.0, -slope.y, 0.0)).xyz);
  let V = normalize(F.camPos.xyz - i.wpos);
  let NdV = max(dot(N, V), 0.0);

  let goldW = m.g;
  let mopW = m.r * (1.0 - goldW);
  let eng = m.b;

  // Black lacquer, deep and faintly warm, with the wood grain ghosting through
  let grain = fbm(vec2f(b.x * 0.012, b.y * 0.11)) * 0.6 + fbm(vec2f(b.x * 0.05, b.y * 0.6)) * 0.4;
  var albedo = mix(vec3f(0.010, 0.004, 0.005), vec3f(0.032, 0.010, 0.009), grain);
  // Mother-of-pearl: nacre platelets with thin-film colour that shifts with the viewing angle
  let plate = fbm(b * 0.55 + vec2f(7.0, 3.0));
  let ph = plate * 2.4 + NdV * 2.0 + b.x * 0.003 + b.y * 0.002;
  let irid = 0.5 + 0.5 * cos(6.2832 * (ph + vec3f(0.0, 0.33, 0.67)));
  let nacre = mix(vec3f(0.3, 0.31, 0.33), irid * 0.5, 0.38) * (0.72 + 0.4 * plate);
  albedo = mix(albedo, nacre, mopW);
  // Gold leaf
  albedo = mix(albedo, vec3f(1.0, 0.74, 0.33), goldW);
  // Engraving: lacquer-filled lines in the pearl, darker incised lines in the gold
  albedo *= 1.0 - eng * (mopW * 0.88 + goldW * 0.6);

  // Faint gilt stringing on the cell grid (helps reading columns)
  let cell = P.info.z;
  let gx = lineMask(fract((b.x) / cell + 0.5) - 0.5, 0.012, aa / cell);
  let gy = lineMask(fract((b.y - 14.0) / cell + 0.5) - 0.5, 0.012, aa / cell);
  let grid = max(gx, gy) * 0.12 * inField * step(b.y, P.info.x) * (1.0 - mopW);
  albedo = mix(albedo, vec3f(1.0, 0.74, 0.33), grid);
  let gold = max(goldW, grid);

  // Danger line: pulsing crimson inlay with molten glow when blocks are near
  let dz = b.y - P.info.x;
  let dangerLine = lineMask(dz, 1.0, aa);
  let pulse = 0.6 + 0.4 * sin(t * 4.0);
  var emis = vec3f(1.0, 0.08, 0.06) * dangerLine * (0.6 + 2.6 * F.params.z * pulse) * inField;
  emis += vec3f(1.0, 0.1, 0.05) * exp(-abs(dz) * 0.09) * 0.25 * F.params.z * pulse * inField;

  // Launch rail
  emis += vec3f(1.0, 0.75, 0.35) * lineMask(b.y - launchY - 12.0, 0.5, aa) * 0.5 * inField;

  // Lamp inserts (fever lamps) along the lower field
  var lamp = 0.0;
  for (var k = 0; k < 7; k++) {
    let c = vec2f(70.0 + f32(k) * 50.0, launchY - 26.0 - abs(f32(k) - 3.0) * 6.0);
    lamp = max(lamp, 1.0 - smoothstep(5.0, 6.5, length(b - c)));
  }
  let lampOn = clamp(F.params.w * 1.2, 0.0, 1.0) * (0.6 + 0.4 * sin(t * 8.0));
  emis += vec3f(1.0, 0.55, 0.2) * lamp * (0.08 + 2.5 * lampOn);

  let metal = gold * (1.0 - eng * 0.5);
  let rough = mix(mix(0.14, 0.2, mopW), 0.3, gold) + eng * 0.25;
  var c = shade(i.wpos, N, albedo, metal, rough, 1.0);
  // Clear-coat: a second sharp reflection layer over the lacquer and pearl
  let fres = 0.04 + 0.96 * pow(1.0 - NdV, 5.0);
  c += envColor(reflect(-V, N), 0.05) * fres * 0.6 * (1.0 - gold);
  // Nacre sheen: the pearl's own iridescent glint of the room
  c += envColor(reflect(-V, N), 0.25) * irid * mopW * 0.18;
  c += emis;
  return vec4f(c, 1.0);
}
`;

// ---------------------------------------------------------------------------------------------
// SDF glyph billboards (block HP numerals, pickup labels, launcher count).
/** HP numerals etc.: drawn AFTER tonemapping, straight onto the swapchain, so bloom and fireworks
 *  never smear them. Colours are display-space. Occlusion: scene depth tested at each glyph anchor.
 *  Glyphs are kept at least ~minPx tall on screen so they stay readable on phones. */
export function glyphOverlayWGSL(multisampledDepth: boolean) {
  return COMMON + /* wgsl */ `
@group(1) @binding(0) var atlas: texture_2d<f32>;
@group(1) @binding(1) var atlasSampler: sampler;
@group(1) @binding(2) var sceneDepth: ${multisampledDepth ? 'texture_depth_multisampled_2d' : 'texture_depth_2d'};

struct GIn { @location(0) center: vec4f, @location(1) glyph: vec4f, @location(2) color: vec4f };
// center: xyz world, w = size (m). glyph: x = index, y = offset (glyph widths), z = min height (device px), w = glow
struct VOut {
  @builtin(position) clip: vec4f, @location(0) uv: vec2f, @location(1) color: vec4f,
  @location(2) @interpolate(flat) glow: f32, @location(3) @interpolate(flat) vis: f32,
  @location(4) @interpolate(flat) style: f32,   // 0 = light fill / dark rim, 1 = dark ink / ivory rim (on tiles)
};

@vertex fn vs(@builtin(vertex_index) vi: u32, g: GIn) -> VOut {
  var corners = array<vec2f, 6>(vec2f(0, 0), vec2f(1, 0), vec2f(1, 1), vec2f(0, 0), vec2f(1, 1), vec2f(0, 1));
  let c = corners[vi];
  let right = vec3f(F.view[0][0], F.view[1][0], F.view[2][0]);
  let up = vec3f(F.view[0][1], F.view[1][1], F.view[2][1]);
  let c0 = F.viewProj * vec4f(g.center.xyz, 1.0);
  let c1 = F.viewProj * vec4f(g.center.xyz + up * g.center.w, 1.0);
  let pxH = abs(c1.y / c1.w - c0.y / c0.w) * 0.5 * F.screen.y;
  // never smaller than the caller's floor (CSS px x DPR, so phones get legible numerals) or ~2% of the screen
  let minPx = max(g.glyph.z, F.screen.y * 0.019);
  let size = g.center.w * max(1.0, minPx / max(pxH, 1e-3));
  let w = size * 0.62;
  let p = g.center.xyz + right * ((c.x - 0.5) * w + g.glyph.y * w * 0.68) + up * (c.y - 0.5) * size;
  var o: VOut;
  o.clip = F.viewProj * vec4f(p, 1.0);
  o.clip.z = 0.0;
  let cols = ${ATLAS_COLS}.0;
  let idx = g.glyph.x;
  let cell = vec2f(floor(idx % cols), floor(idx / cols));
  o.uv = (cell + vec2f(c.x, 1.0 - c.y)) / cols;
  o.color = g.color;
  // glyph.w < 0 selects the ink style; its glow is then -w - 1
  o.style = select(0.0, 1.0, g.glyph.w < 0.0);
  o.glow = select(g.glyph.w, -g.glyph.w - 1.0, g.glyph.w < 0.0);
  // Occlusion at the anchor: hidden behind solid geometry -> dimmed, not removed.
  let ndc = c0.xyz / c0.w;
  let dims = vec2i(textureDimensions(sceneDepth));
  let pix = clamp(vec2i(vec2f((ndc.x * 0.5 + 0.5) * f32(dims.x), (0.5 - ndc.y * 0.5) * f32(dims.y))), vec2i(0), dims - vec2i(1));
  let sd = textureLoad(sceneDepth, pix, 0);
  o.vis = select(1.0, 0.4, ndc.z > sd + 0.0006);
  if (c0.w <= 0.0) { o.vis = 0.0; }
  return o;
}

@fragment fn fs(i: VOut) -> @location(0) vec4f {
  let d = textureSample(atlas, atlasSampler, i.uv).r;
  let w = max(fwidth(d) * 0.7, 0.008);
  let fill = smoothstep(0.5 - w, 0.5 + w, d);
  let rim = smoothstep(0.27 - w, 0.27 + w, d);          // crisp dark outline
  let shadow = smoothstep(0.02, 0.3, d) * 0.6;           // soft dark halo: contrast over any glow
  var ink = vec3f(0.03, 0.008, 0.012);
  var shA = 1.0;
  if (i.style > 0.5) {
    // ink numeral painted on ivory: the rim and halo are pale so it also reads over lacquer and glow
    ink = vec3f(0.97, 0.93, 0.83);
    shA = 0.45;
  }
  var col = i.color.rgb * fill;
  var a = fill;
  let r = rim * (1.0 - a);
  col += ink * r; a += r * 0.96;
  let sh = shadow * shA * (1.0 - a);
  col += ink * sh; a += sh;
  // Optional coloured outer glow (danger numerals), additive on top.
  col += i.color.rgb * smoothstep(0.0, 0.25, d) * (1.0 - rim) * i.glow * 0.5;
  return vec4f(col, a) * (i.color.a * i.vis);
}
`;
}

// ---------------------------------------------------------------------------------------------
// Additive FX: particles, trails, the aim preview ribbon, rings, glows. CPU-expanded triangles.
export const FX_WGSL = COMMON + /* wgsl */ `
struct XIn { @location(0) pos: vec3f, @location(1) uv: vec2f, @location(2) color: vec4f, @location(3) mode: vec2f };
struct VOut { @builtin(position) clip: vec4f, @location(0) uv: vec2f, @location(1) color: vec4f, @location(2) @interpolate(flat) mode: vec2f };

@vertex fn vs(x: XIn) -> VOut {
  var o: VOut;
  o.clip = F.viewProj * vec4f(x.pos, 1.0);
  o.uv = x.uv; o.color = x.color; o.mode = x.mode;
  return o;
}

@fragment fn fs(i: VOut) -> @location(0) vec4f {
  let m = u32(i.mode.x + 0.5);
  var a = 0.0;
  if (m == 0u) {            // soft round spark
    let r = length(i.uv * 2.0 - 1.0);
    a = exp(-r * r * 4.0) + 0.6 * (1.0 - smoothstep(0.0, 0.35, r));
  } else if (m == 1u) {     // ribbon (trail): soft across, fades along
    let v = abs(i.uv.y * 2.0 - 1.0);
    a = exp(-v * v * 5.0) * i.uv.x;
  } else if (m == 2u) {     // ring
    let r = length(i.uv * 2.0 - 1.0);
    let q = (r - 0.75) * 9.0;
    a = exp(-q * q) + 0.15 * exp(-r * r * 6.0);
  } else if (m == 3u) {     // dashed aim preview line; uv.x = distance (m), mode.y = phase
    let v = abs(i.uv.y * 2.0 - 1.0);
    let dash = smoothstep(0.15, 0.3, fract(i.uv.x * 22.0 - F.camPos.w * 1.6)) * (1.0 - smoothstep(0.7, 0.85, fract(i.uv.x * 22.0 - F.camPos.w * 1.6)));
    a = (exp(-v * v * 6.0) * (0.35 + 0.65 * dash)) + exp(-v * v * 40.0) * 0.6;
  } else {                  // big soft glow
    let r = length(i.uv * 2.0 - 1.0);
    a = exp(-r * r * 2.5) * (1.0 - smoothstep(0.85, 1.0, r));
  }
  return vec4f(i.color.rgb * a * i.color.a, 0.0);
}
`;

// ---------------------------------------------------------------------------------------------
// Post: bloom chain + composite (tonemap, grade, vignette, grain, sRGB).
export const POST_WGSL = /* wgsl */ `
struct PostU { texel: vec4f, params: vec4f, grade: vec4f, lo: vec4f, hi: vec4f };
// texel: 1/w,1/h of SOURCE; params: x threshold, y knee, z bloom strength, w time; grade: x exposure, y vignette, z grain, w saturation
// lo: shadow tint offset (rgb), w contrast; hi: highlight multiplier (rgb), w unused  — the per-dynasty grade
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var<uniform> U: PostU;
@group(0) @binding(3) var bloomTex: texture_2d<f32>;

struct VOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vsFull(@builtin(vertex_index) vi: u32) -> VOut {
  let p = vec2f(f32((vi << 1u) & 2u), f32(vi & 2u));
  var o: VOut;
  o.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0);
  o.uv = vec2f(p.x, 1.0 - p.y);
  return o;
}

fn lum(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }

@fragment fn fsPrefilter(i: VOut) -> @location(0) vec4f {
  let t = U.texel.xy;
  var c = textureSample(src, samp, i.uv).rgb * 0.5;
  c += textureSample(src, samp, i.uv + vec2f(-t.x, -t.y)).rgb * 0.125;
  c += textureSample(src, samp, i.uv + vec2f(t.x, -t.y)).rgb * 0.125;
  c += textureSample(src, samp, i.uv + vec2f(-t.x, t.y)).rgb * 0.125;
  c += textureSample(src, samp, i.uv + vec2f(t.x, t.y)).rgb * 0.125;
  c = min(c, vec3f(64.0));
  let l = lum(c);
  let knee = U.params.x * U.params.y;
  var soft = clamp(l - U.params.x + knee, 0.0, 2.0 * knee);
  soft = soft * soft / (4.0 * knee + 1e-4);
  let w = max(soft, l - U.params.x) / max(l, 1e-4);
  return vec4f(c * w, 1.0);
}

@fragment fn fsDown(i: VOut) -> @location(0) vec4f {
  let t = U.texel.xy;
  var c = textureSample(src, samp, i.uv).rgb * 0.5;
  c += textureSample(src, samp, i.uv + vec2f(-t.x, -t.y)).rgb * 0.125;
  c += textureSample(src, samp, i.uv + vec2f(t.x, -t.y)).rgb * 0.125;
  c += textureSample(src, samp, i.uv + vec2f(-t.x, t.y)).rgb * 0.125;
  c += textureSample(src, samp, i.uv + vec2f(t.x, t.y)).rgb * 0.125;
  return vec4f(c, 1.0);
}

@fragment fn fsUp(i: VOut) -> @location(0) vec4f {
  let t = U.texel.xy;
  var c = textureSample(src, samp, i.uv).rgb * 4.0;
  c += textureSample(src, samp, i.uv + vec2f(-t.x, 0.0)).rgb * 2.0;
  c += textureSample(src, samp, i.uv + vec2f(t.x, 0.0)).rgb * 2.0;
  c += textureSample(src, samp, i.uv + vec2f(0.0, -t.y)).rgb * 2.0;
  c += textureSample(src, samp, i.uv + vec2f(0.0, t.y)).rgb * 2.0;
  c += textureSample(src, samp, i.uv + vec2f(-t.x, -t.y)).rgb;
  c += textureSample(src, samp, i.uv + vec2f(t.x, -t.y)).rgb;
  c += textureSample(src, samp, i.uv + vec2f(-t.x, t.y)).rgb;
  c += textureSample(src, samp, i.uv + vec2f(t.x, t.y)).rgb;
  return vec4f(c / 16.0, 1.0);
}

fn aces(x: vec3f) -> vec3f {
  let a = 2.51; let b = 0.03; let c = 2.43; let d = 0.59; let e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), vec3f(0.0), vec3f(1.0));
}
fn srgb(c: vec3f) -> vec3f {
  return select(1.055 * pow(c, vec3f(1.0 / 2.4)) - 0.055, c * 12.92, c <= vec3f(0.0031308));
}
fn hash(p: vec2f) -> f32 { return fract(sin(dot(p, vec2f(12.9898, 78.233))) * 43758.5453); }

@fragment fn fsComposite(i: VOut) -> @location(0) vec4f {
  var hdr = textureSample(src, samp, i.uv).rgb;
  let bloom = textureSample(bloomTex, samp, i.uv).rgb;
  // Film halation: a warm red fringe from the bloom (period film stock look)
  hdr += bloom * U.params.z + bloom * vec3f(0.35, 0.05, 0.02) * U.params.z;
  var c = aces(hdr * U.grade.x);
  // Per-dynasty noir grade: tinted shadows, toned highlights, contrast S-curve, controlled saturation
  let l = lum(c);
  c = mix(vec3f(l), c, U.grade.w);
  c += U.lo.rgb * (1.0 - smoothstep(0.0, 0.35, l));
  c *= mix(vec3f(1.0), U.hi.rgb, smoothstep(0.4, 1.0, l));
  c = mix(c, c * c * (3.0 - 2.0 * c), clamp(U.lo.w - 1.0, 0.0, 1.0));
  let v = i.uv - 0.5;
  c *= 1.0 - U.grade.y * dot(v, v) * 2.2;
  c = srgb(clamp(c, vec3f(0.0), vec3f(1.0)));
  c += (hash(i.uv * 1000.0 + U.params.w) - 0.5) * U.grade.z;
  return vec4f(c, 1.0);
}
`;
