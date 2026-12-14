// GPU fireworks: particle compute update, spark streaks (additive), lit smoke (soft premultiplied),
// and the analytic volumetric haze (single scattering from every point light through smoky air).
import { COMMON } from './shaders';

/** Floats per particle (5 x vec4). */
export const PARTICLE_FLOATS = 20;

/** Particle kinds (dyn.z). */
export const PK = { spark: 0, glitter: 1, ember: 2, smoke: 3, crackle: 4, flash: 5 } as const;

const PARTICLE_STRUCT = /* wgsl */ `
struct Particle {
  posLife: vec4f,    // xyz world pos, w = life remaining (s); <= 0 dead
  velMax: vec4f,     // xyz velocity (m/s), w = total life
  colorSize: vec4f,  // rgb HDR colour, w = size (m)
  dyn: vec4f,        // x drag (1/s), y gravity scale, z kind, w seed
  ext: vec4f,        // x delay (s, invisible+frozen until 0), y streak (s of motion), z brightness, w size growth (m/s)
};
`;

export const PARTICLE_COMPUTE_WGSL = PARTICLE_STRUCT + /* wgsl */ `
struct SimU { dt: f32, time: f32, count: u32, pad: u32, tableN: vec4f };
@group(0) @binding(0) var<storage, read_write> parts: array<Particle>;
@group(0) @binding(1) var<uniform> SU: SimU;

@compute @workgroup_size(64) fn update(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= SU.count) { return; }
  var p = parts[i];
  if (p.posLife.w <= 0.0) { return; }
  let dt = SU.dt;
  if (p.ext.x > 0.0) { p.ext.x -= dt; parts[i] = p; return; }   // trail copy waiting its turn
  p.posLife.w -= dt;
  let kind = u32(p.dyn.z + 0.5);
  var v = p.velMax.xyz * exp(-p.dyn.x * dt);
  v.y -= 9.81 * p.dyn.y * dt;
  if (kind == 3u) {
    // smoke: slow curling drift, growing
    let t = SU.time * 0.4 + p.dyn.w * 37.0;
    v += vec3f(sin(t * 1.3 + p.posLife.y * 7.0), 0.15 * sin(t * 0.7), cos(t * 1.1 + p.posLife.x * 6.0)) * 0.05 * dt;
    p.colorSize.w += p.ext.w * dt;
  }
  var pos = p.posLife.xyz + v * dt;
  if (kind != 3u) {
    // bounce off the lacquered playfield (plane through the origin, normal tableN)
    let N = SU.tableN.xyz;
    let h = dot(pos, N);
    if (h < 0.002) {
      let vn = dot(v, N);
      if (vn < 0.0) {
        let vt = v - vn * N;
        v = vt * 0.55 - vn * N * 0.35;
      }
      pos += (0.002 - h) * N;
    }
  }
  p.posLife = vec4f(pos, p.posLife.w);
  p.velMax = vec4f(v, p.velMax.w);
  parts[i] = p;
}
`;

export const PARTICLE_RENDER_WGSL = COMMON + PARTICLE_STRUCT + /* wgsl */ `
@group(1) @binding(0) var<storage, read> parts: array<Particle>;
// x spark gain, y smoke light gain, z smoke opacity, w smoke light cap
struct FxTune { g: vec4f };
@group(1) @binding(1) var<uniform> TU: FxTune;

fn hash11(x: f32) -> f32 { return fract(sin(x * 127.1 + 311.7) * 43758.5453); }

struct SOut {
  @builtin(position) clip: vec4f, @location(0) uv: vec2f, @location(1) color: vec3f,
  @location(2) @interpolate(flat) shape: vec2f,   // streak length, radius (view units)
};

@vertex fn vsSpark(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> SOut {
  var o: SOut;
  o.clip = vec4f(2.0, 2.0, 2.0, 1.0);
  o.uv = vec2f(0.0); o.color = vec3f(0.0); o.shape = vec2f(0.0, 1.0);
  let p = parts[ii];
  if (p.posLife.w <= 0.0 || p.ext.x > 0.0) { return o; }
  let age = clamp(1.0 - p.posLife.w / p.velMax.w, 0.0, 1.0);
  let kind = u32(p.dyn.z + 0.5);
  var b = p.ext.z;
  var size = p.colorSize.w;
  if (kind == 0u) {
    b *= pow(1.0 - age, 1.3);
  } else if (kind == 1u) {          // glitter / strobe
    let f = hash11(p.dyn.w * 113.0 + floor(F.camPos.w * 24.0 + p.dyn.w * 7.0));
    b *= (0.12 + 2.4 * step(0.58, f)) * (1.0 - age);
  } else if (kind == 2u) {          // ember: cools from white-gold to red
    b *= (1.0 - age) * (1.0 - age);
  } else if (kind == 4u) {          // crackle: dim fizz then a hard pop
    let pop = smoothstep(0.84, 0.88, age) * (1.0 - smoothstep(0.92, 1.0, age));
    b *= 0.22 * (1.0 - age) + 6.0 * pop;
    size *= 1.0 + 2.2 * pop;
  } else if (kind == 5u) {          // burst flash core
    b *= pow(1.0 - age, 2.5);
    size *= 0.5 + age * 1.5;
  }
  if (b < 0.002) { return o; }
  // Streak: a view-space capsule from (pos - vel*streak) to pos.
  let head = (F.view * vec4f(p.posLife.xyz, 1.0)).xyz;
  let tail = (F.view * vec4f(p.posLife.xyz - p.velMax.xyz * p.ext.y, 1.0)).xyz;
  let axis = head.xy - tail.xy;
  let len = length(axis);
  let dir = select(vec2f(1.0, 0.0), axis / max(len, 1e-6), len > 1e-6);
  let side = vec2f(-dir.y, dir.x);
  var corners = array<vec2f, 6>(vec2f(0, -1), vec2f(1, -1), vec2f(1, 1), vec2f(0, -1), vec2f(1, 1), vec2f(0, 1));
  let c = corners[vi];
  let along = mix(-size, len + size, c.x);
  let vp = vec3f(tail.xy + dir * along + side * c.y * size, mix(tail.z, head.z, c.x));
  o.clip = F.proj * vec4f(vp, 1.0);
  o.uv = vec2f(along, c.y * size);
  o.shape = vec2f(len, size);
  var col = p.colorSize.rgb;
  if (kind == 2u) { col = mix(col, vec3f(1.0, 0.25, 0.06) * length(col) * 0.6, age); }
  if (kind == 5u) { col = mix(vec3f(1.0, 0.92, 0.8) * length(col), col, age); }
  // Brightness is spread over the streak length so fast sparks don't get brighter by stretching.
  o.color = col * b * (size / (size + len * 0.5)) * TU.g.x;
  return o;
}

@fragment fn fsSpark(i: SOut) -> @location(0) vec4f {
  // Distance to the tail->head segment, in units of the radius; the falloff is exactly 0 at the edge.
  let len = i.shape.x;
  let s = max(i.shape.y, 1e-6);
  let dx = max(0.0, -i.uv.x) + max(0.0, i.uv.x - len);
  let d2 = (dx * dx + i.uv.y * i.uv.y) / (s * s);
  let edge = max(0.0, 1.0 - d2);
  let core = edge * edge * (0.3 + 0.7 * exp(-d2 * 5.0));
  let t = select(1.0, clamp(i.uv.x / len, 0.0, 1.0), len > 1e-6);
  let fade = mix(0.15, 1.0, t * t);    // the streak cools toward its tail
  return vec4f(i.color * core * fade, 0.0);
}

struct MOut {
  @builtin(position) clip: vec4f, @location(0) uv: vec2f, @location(1) color: vec3f,
  @location(2) @interpolate(flat) dens: f32, @location(3) @interpolate(flat) seed: f32,
};

@vertex fn vsSmoke(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> MOut {
  var o: MOut;
  o.clip = vec4f(2.0, 2.0, 2.0, 1.0);
  o.uv = vec2f(0.0); o.color = vec3f(0.0); o.dens = 0.0; o.seed = 0.0;
  let p = parts[ii];
  if (p.posLife.w <= 0.0 || p.ext.x > 0.0) { return o; }
  let age = clamp(1.0 - p.posLife.w / p.velMax.w, 0.0, 1.0);
  let dens = p.ext.z * smoothstep(0.0, 0.08, age) * pow(1.0 - age, 1.6);
  if (dens < 0.003) { return o; }
  var corners = array<vec2f, 6>(vec2f(-1, -1), vec2f(1, -1), vec2f(1, 1), vec2f(-1, -1), vec2f(1, 1), vec2f(-1, 1));
  let c = corners[vi];
  let ang = p.dyn.w * 6.2832 + age * 0.8;
  let rc = vec2f(c.x * cos(ang) - c.y * sin(ang), c.x * sin(ang) + c.y * cos(ang));
  let right = vec3f(F.view[0][0], F.view[1][0], F.view[2][0]);
  let up = vec3f(F.view[0][1], F.view[1][1], F.view[2][1]);
  let ctr = p.posLife.xyz;
  let size = p.colorSize.w;
  o.clip = F.viewProj * vec4f(ctr + (right * rc.x + up * rc.y) * size, 1.0);
  // Light the puff: every firework light scatters into the smoke (forward-ish phase).
  let V = normalize(F.camPos.xyz - ctr);
  var L = p.colorSize.rgb * (F.sky.rgb * 2.5 + vec3f(0.012, 0.01, 0.014));
  let n = min(u32(F.params.x), 32u);
  for (var i = 0u; i < n; i++) {
    let Lt = lights[i];
    let d = Lt.posRadius.xyz - ctr;
    let d2 = dot(d, d);
    let r = Lt.posRadius.w * 1.5;
    let win = clamp(1.0 - d2 / (r * r), 0.0, 1.0);
    let ph = 0.6 + 0.8 * max(dot(-normalize(d), V), 0.0);   // brighter when the light is behind the smoke
    let rs = max(Lt.extra.y, 0.05);
    L += Lt.colorIntensity.rgb * (Lt.colorIntensity.w * win * ph / (d2 + rs * rs + size * size));
  }
  // Scattered radiance, soft-limited so a dozen overlapping bursts tint the smoke instead of whiting it out.
  let S = L * TU.g.y;
  let lum = dot(S, vec3f(0.2126, 0.7152, 0.0722));
  o.color = S / (1.0 + lum / TU.g.w);
  o.uv = c; o.dens = dens; o.seed = p.dyn.w;
  return o;
}

@fragment fn fsSmoke(i: MOut) -> @location(0) vec4f {
  let r = length(i.uv);
  let base = 1.0 - smoothstep(0.25, 1.0, r);
  let q = i.uv * 1.7 + vec2f(i.seed * 31.0, i.seed * 17.0) + vec2f(F.camPos.w * 0.03, 0.0);
  let nz = vnoise(q) * 0.65 + vnoise(q * 2.3 + 5.1) * 0.35;
  let a = base * smoothstep(0.15, 0.85, nz + base * 0.35) * i.dens;
  // Premultiplied: coverage a*opacity, radiance = scattered light (so stacking puffs converges to it).
  let cov = a * TU.g.z;
  return vec4f(i.color * cov, cov);
}
`;

/** Analytic single scattering from point lights in a homogeneous, noise-modulated medium. */
export function hazeWGSL(multisampledDepth: boolean) {
  return COMMON + /* wgsl */ `
struct HazeU { density: f32, base: f32, core: f32, maxLights: f32 };
@group(1) @binding(0) var sceneDepth: ${multisampledDepth ? 'texture_depth_multisampled_2d' : 'texture_depth_2d'};
@group(1) @binding(1) var<uniform> H: HazeU;

@vertex fn vs(@builtin(vertex_index) vi: u32) -> @builtin(position) vec4f {
  let p = vec2f(f32((vi << 1u) & 2u), f32(vi & 2u));
  return vec4f(p * 2.0 - 1.0, 0.0, 1.0);
}

@fragment fn fs(@builtin(position) fc: vec4f) -> @location(0) vec4f {
  let pix = vec2i(fc.xy);
  let z = textureLoad(sceneDepth, pix, 0);
  let ndc = vec2f(fc.x * F.screen.z * 2.0 - 1.0, 1.0 - fc.y * F.screen.w * 2.0);
  let w4 = F.invViewProj * vec4f(ndc, z, 1.0);
  let wp = w4.xyz / w4.w;
  let cam = F.camPos.xyz;
  let seg = wp - cam;
  // Background pixels (nothing hit) only integrate through the room around the table, not to the far plane.
  let T = min(length(seg), select(9.0, 3.0, z >= 1.0));
  let dir = seg / max(length(seg), 1e-5);
  // One patchy-smoke sample per pixel, drifting slowly.
  let q = cam + dir * min(T, 2.2);
  let nse = fbm(vec2f(q.x * 2.6 + q.y * 1.9, q.z * 2.6 - F.camPos.w * 0.05));
  var sum = vec3f(0.0);
  let n = min(u32(F.params.x), u32(H.maxLights));
  for (var i = 0u; i < n; i++) {
    let Lt = lights[i];
    let lp = Lt.posRadius.xyz - cam;
    let t0 = dot(lp, dir);
    let h = sqrt(max(dot(lp, lp) - t0 * t0, 1e-6)) + H.core;
    let I = (atan((T - t0) / h) - atan(-t0 / h)) / h;
    sum += Lt.colorIntensity.rgb * Lt.colorIntensity.w * I * (H.base + Lt.extra.x);
  }
  var outc = sum * (0.45 + 1.1 * nse) * H.density;
  // Key-light shafts: march the smoky air over the table, lit where the window's slats / lattice and
  // the shadow map let light through. Henyey-Greenstein forward scattering toward the window.
  if (F.gobo.w > 0.0) {
    let R = mat3x3f(F.table[0].xyz, F.table[1].xyz, F.table[2].xyz);
    let tOrg = F.table[3].xyz;
    let Tm = min(T, 3.2);
    let jit = hash12(fc.xy + vec2f(fract(F.camPos.w * 7.3) * 97.0, 0.0));
    var acc = 0.0;
    for (var s = 0; s < 10; s++) {
      let t = (f32(s) + jit) * 0.1 * Tm;
      let p = cam + dir * t;
      let loc = transpose(R) * (p - tOrg);
      let over = (1.0 - smoothstep(0.5, 0.75, abs(loc.x))) * smoothstep(-1.75, -1.4, loc.z) * (1.0 - smoothstep(0.0, 0.3, loc.z));
      let dens = over * exp(-max(loc.y, 0.0) / 0.22) * step(0.0, loc.y);
      if (dens > 0.002) { acc += dens * goboLit(p) * shadowHard(p); }
    }
    let g = 0.45;
    let ct = dot(dir, normalize(F.keyDir.xyz));
    let hg = (1.0 - g * g) / (4.0 * PI * pow(1.0 + g * g - 2.0 * g * ct, 1.5));
    outc += F.keyColor.rgb * F.keyDir.w * acc * 0.1 * Tm * hg * F.gobo.w * (0.5 + nse);
  }
  return vec4f(outc, 0.0);
}
`;
}
