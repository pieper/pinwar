// Visual effects director: firework shells (8 types), sparks/debris, transient lights and smoke
// clouds. Particles go to a ParticleSink (the GPU system); lights and smoke clouds stay on the CPU
// because the renderer and the haze need them every frame.
import { localToWorld, TILT, type V3 } from '../world';
import { NULL_SINK, type ParticleSink } from '../render/particles';
import { PK } from '../render/fxshaders';

/** A transient point light. `src` is the emitting sphere's radius (m): a firework burst is a big soft source. */
export interface Light { p: V3; color: [number, number, number]; intensity: number; radius: number; life: number; max: number; flicker?: number; src: number }

export interface ShellAudio {
  launch(shell: Shell): { update(p: V3, v: V3): void; stop(): void } | null;
  burst(p: V3, stage: 1 | 2 | 3, tier: number): void;
}

export type ShellType = 'peony' | 'chrysanthemum' | 'willow' | 'crossette' | 'ring' | 'palm' | 'glitter' | 'crackle';
export const SHELL_TYPES: ShellType[] = ['peony', 'chrysanthemum', 'willow', 'crossette', 'ring', 'palm', 'glitter', 'crackle'];

export interface Shell {
  p: V3; v: V3; fuse: number; tier: number; palette: [number, number, number][]; type: ShellType;
  stage: 1 | 2 | 3; voice: { update(p: V3, v: V3): void; stop(): void } | null; trailT: number;
}

interface SmokeCloud { p: V3; r: number; dens: number; life: number; max: number }
interface Scheduled { t: number; fn: () => void }

export const PALETTES: Record<string, [number, number, number][]> = {
  imperial: [[1.0, 0.72, 0.22], [1.0, 0.18, 0.08], [1.0, 0.93, 0.68]],
  lotus: [[1.0, 0.3, 0.62], [1.0, 0.78, 0.9], [1.0, 0.58, 0.18]],
  mystic: [[0.18, 0.82, 1.0], [0.62, 0.4, 1.0], [0.88, 0.94, 1.0]],
  dragon: [[1.0, 0.32, 0.04], [1.0, 0.82, 0.18], [1.0, 0.08, 0.04]],
  clutch: [[1.0, 0.08, 0.22], [1.0, 0.88, 0.38], [1.0, 0.42, 0.08]],
  jade: [[0.16, 1.0, 0.55], [0.86, 1.0, 0.66], [0.08, 0.66, 0.48]],
  gold: [[1.0, 0.7, 0.28], [1.0, 0.82, 0.45], [1.0, 0.6, 0.2]],
  silver: [[0.82, 0.86, 1.0], [1.0, 1.0, 1.0], [0.7, 0.78, 0.95]],
};

const TABLE_N: V3 = [0, Math.cos(TILT), Math.sin(TILT)];
const G = 9.81;
/** Scales the palette's HDR multipliers for burst stars. */
const STAR_GAIN = 0.6;

function randUnit(R: () => number): V3 {
  const z = R() * 2 - 1, a = R() * Math.PI * 2, r = Math.sqrt(1 - z * z);
  return [r * Math.cos(a), z, r * Math.sin(a)];
}

/** Closed-form position/velocity under linear drag k and gravity g*grav (matches the GPU integrator closely). */
function ballistic(p0: V3, v0: V3, k: number, grav: number, t: number): { p: V3; v: V3 } {
  const e = Math.exp(-k * t), g = G * grav;
  const vy0 = v0[1] + g / k;
  return {
    p: [p0[0] + (v0[0] / k) * (1 - e), p0[1] + (vy0 / k) * (1 - e) - (g / k) * t, p0[2] + (v0[2] / k) * (1 - e)],
    v: [v0[0] * e, vy0 * e - g / k, v0[2] * e],
  };
}

export class Effects {
  lights: Light[] = [];
  shells: Shell[] = [];
  clouds: SmokeCloud[] = [];
  private scheduled: Scheduled[] = [];
  time = 0;
  rand = Math.random;
  audio: ShellAudio | null = null;
  sink: ParticleSink = NULL_SINK;
  /** Quality scale for particle counts (1 desktop, ~0.5 phone). */
  quality = 1;
  maxShells = 22;

  clear() {
    for (const s of this.shells) s.voice?.stop();
    this.lights = []; this.shells = []; this.clouds = []; this.scheduled = [];
  }

  after(delay: number, fn: () => void) { this.scheduled.push({ t: this.time + delay, fn }); }

  // ------------------------------------------------------------------ primitives
  spark(p: V3, v: V3, color: ArrayLike<number>, life: number, size: number, drag = 1.5, grav = 1, kind: number = PK.spark, extra: { streak?: number; bright?: number; delay?: number } = {}) {
    this.sink.emit({ p, v, life, color, size, drag, grav, kind, streak: extra.streak ?? 0.025, bright: extra.bright ?? 1, delay: extra.delay ?? 0 });
  }

  light(p: V3, color: [number, number, number], intensity: number, radius: number, life: number, flicker = 0, src = 0.05) {
    this.lights.push({ p: [...p] as V3, color, intensity, radius, life, max: life, flicker, src });
    if (this.lights.length > 160) this.lights.splice(0, this.lights.length - 160);
  }

  smoke(p: V3, n: number, spread: number, size: number, life: number, dens: number, rise = 0.03) {
    const R = this.rand;
    n = Math.max(1, Math.round(n * this.quality));
    for (let i = 0; i < n; i++) {
      const d = randUnit(R);
      const q: V3 = [p[0] + d[0] * spread * R(), p[1] + d[1] * spread * R() * 0.6, p[2] + d[2] * spread * R()];
      this.sink.emit({
        p: q, v: [d[0] * 0.05, rise + R() * 0.02, d[2] * 0.05], life: life * (0.7 + R() * 0.6),
        color: [0.75, 0.72, 0.78], size: size * (0.6 + R() * 0.8), drag: 0.6, grav: -0.0015, kind: PK.smoke,
        bright: dens * (0.6 + R() * 0.6), growth: size * 0.22,
      });
    }
    this.clouds.push({ p: [...p] as V3, r: spread + size, dens, life, max: life });
    if (this.clouds.length > 48) this.clouds.shift();
  }

  /** Radial burst of sparks at a world point. */
  burstAt(p: V3, n: number, speed: number, palette: [number, number, number][], life = 0.9, size = 0.006, grav = 0.35, drag = 1.6) {
    const R = this.rand;
    n = Math.max(1, Math.round(n * this.quality));
    for (let i = 0; i < n; i++) {
      const d = randUnit(R);
      const s = speed * (0.75 + R() * 0.5);
      const c = palette[i % palette.length];
      this.spark(p, [d[0] * s, d[1] * s, d[2] * s], [c[0] * 3.6, c[1] * 3.6, c[2] * 3.6], life * (0.7 + R() * 0.6), size, drag, grav);
    }
  }

  /** Smoke haze factor at a point (sum of nearby clouds), fed to the volumetric haze per light. */
  hazeAt(p: V3): number {
    let s = 0;
    for (const c of this.clouds) {
      const f = c.life / c.max;
      const dx = p[0] - c.p[0], dy = p[1] - c.p[1], dz = p[2] - c.p[2];
      s += c.dens * f * Math.exp(-(dx * dx + dy * dy + dz * dz) / (c.r * c.r * 4));
    }
    return Math.min(1.5, s);
  }

  // ------------------------------------------------------------------ shells
  /** Launch a firework shell from a table point (table-local metres). Bigger tiers fly higher and burst wider. */
  launchShell(fromLocal: V3, tier: number, paletteKey = 'imperial', type?: ShellType) {
    if (this.shells.length >= this.maxShells) return;
    const R = this.rand;
    tier = Math.max(1, Math.min(8, tier));
    const p = localToWorld(fromLocal);
    const H = 0.22 + tier * 0.085 + R() * 0.06;           // burst height above launch (m)
    const g = G * 0.35;
    const vUp = Math.sqrt(2 * g * H);
    const v: V3 = [(R() - 0.5) * 0.3, vUp, 0.08 + R() * 0.22];
    const shell: Shell = {
      p, v, fuse: (vUp / g) * 0.92, tier, palette: PALETTES[paletteKey] ?? PALETTES.imperial,
      type: type ?? this.pickType(tier, paletteKey), stage: 1, voice: null, trailT: 0,
    };
    shell.voice = this.audio?.launch(shell) ?? null;
    this.shells.push(shell);
  }

  private pickType(tier: number, palette: string): ShellType {
    const R = this.rand;
    const pools: ShellType[][] = [
      ['peony', 'crackle', 'glitter'],                          // 1-2
      ['peony', 'chrysanthemum', 'ring', 'crackle'],            // 3-4
      ['chrysanthemum', 'crossette', 'willow', 'ring', 'palm'], // 5-6
      ['willow', 'crossette', 'palm', 'chrysanthemum'],         // 7-8
    ];
    let pool = pools[Math.min(3, Math.floor((tier - 1) / 2))];
    if (palette === 'mystic') pool = pool.concat(['ring', 'glitter']);
    if (palette === 'dragon') pool = pool.concat(['crossette', 'palm']);
    return pool[Math.floor(R() * pool.length)];
  }

  private explode(s: Shell) {
    const R = this.rand, q = this.quality;
    const T = s.tier;
    const radius = 0.1 + T * 0.048;                 // visual burst radius (m)
    const main = s.palette[0], second = s.palette[1 % s.palette.length], accent = s.palette[2 % s.palette.length];
    // Star colours stay moderately HDR so the palette survives tonemapping (white-hot only in the flash core).
    const hdr = (c: number[], k: number): [number, number, number] => [c[0] * k * STAR_GAIN, c[1] * k * STAR_GAIN, c[2] * k * STAR_GAIN];
    const N = Math.round((34 + T * 20) * q);
    const p = s.p;

    // flash core + light + smoke + sound
    const lightCol: [number, number, number] = [main[0] * 0.75 + 0.25, main[1] * 0.75 + 0.2, main[2] * 0.75 + 0.15];
    // flash core: white-hot, tinted by the shell's colour
    this.spark(p, [0, 0, 0], [2.2 + lightCol[0] * 2.6, 2.0 + lightCol[1] * 2.6, 1.8 + lightCol[2] * 2.6], 0.13, 0.026 + T * 0.007, 0, 0, PK.flash, { bright: 1.1 });
    const flick = s.type === 'glitter' || s.type === 'crackle' ? 0.5 : 0;
    this.light(p, lightCol, 0.35 + T * 0.2, 1.2 + T * 0.18, 0.9 + T * 0.14, flick, radius * 0.6);
    this.smoke(p, 3 + T * 1.2, radius * 0.55, 0.035 + T * 0.009, 4.5 + T * 0.5, 0.5 + T * 0.05);
    this.audio?.burst(p, s.stage, T);

    const star = (dir: V3, speed: number, col: [number, number, number], o: {
      life?: number; size?: number; drag?: number; grav?: number; kind?: number; streak?: number; bright?: number;
      trail?: number; trailGap?: number; trailCol?: [number, number, number]; trailKind?: number;
    } = {}) => {
      const v: V3 = [dir[0] * speed, dir[1] * speed, dir[2] * speed];
      const life = (o.life ?? 1.4) * (0.85 + R() * 0.3);
      const drag = o.drag ?? 1.8, grav = o.grav ?? 0.28, size = o.size ?? 0.0075;
      this.sink.emit({ p, v, life, color: col, size, drag, grav, kind: o.kind ?? PK.spark, streak: o.streak ?? 0.035, bright: o.bright ?? 1 });
      const n = Math.round((o.trail ?? 0) * Math.min(1, q + 0.25));
      for (let k = 1; k <= n; k++) {
        const f = 1 - k / (n + 1);
        this.sink.emit({
          p, v, life: life * (0.55 + 0.4 * f), color: o.trailCol ?? col, size: size * (0.55 + 0.4 * f), drag, grav,
          kind: o.trailKind ?? PK.ember, delay: k * (o.trailGap ?? 0.035), streak: 0.05, bright: (o.bright ?? 1) * 0.55 * f,
        });
      }
    };
    const k = 1.8; // default drag; star speed = radius * drag gives roughly the burst radius
    switch (s.type) {
      case 'peony':
        for (let i = 0; i < N; i++) star(randUnit(R), radius * k * (0.85 + R() * 0.3), hdr(i % 3 === 2 ? second : main, 4.2));
        break;
      case 'chrysanthemum':
        for (let i = 0; i < Math.round(N * 0.8); i++)
          star(randUnit(R), radius * k * (0.9 + R() * 0.2), hdr(main, 4.4), { trail: 5, trailGap: 0.04, trailCol: hdr([1, 0.72, 0.38], 2.2), trailKind: PK.ember });
        break;
      case 'willow': {
        const gold: [number, number, number] = [3.4, 2.2, 0.8];
        for (let i = 0; i < Math.round(N * 0.7); i++) {
          const d = randUnit(R); d[1] = Math.abs(d[1]) * 0.6 + 0.2;
          star(d, radius * 2.0 * (0.85 + R() * 0.3), gold, { life: 2.8, drag: 2.0, grav: 0.55, size: 0.006, trail: 8, trailGap: 0.07, trailCol: [2.2, 1.2, 0.35], trailKind: PK.ember, bright: 1.1 });
        }
        break;
      }
      case 'crossette': {
        const n = Math.max(8, Math.round(10 + T * 1.5));
        const tSplit = 0.38 + R() * 0.08;
        const col = hdr(main, 4.6), col2 = hdr(accent, 4.2);
        const starts: Array<{ v: V3 }> = [];
        for (let i = 0; i < n; i++) {
          const d = randUnit(R);
          const sp = radius * k * 0.8;
          const v: V3 = [d[0] * sp, d[1] * sp, d[2] * sp];
          this.sink.emit({ p, v, life: tSplit, color: col, size: 0.009, drag: k, grav: 0.28, kind: PK.spark, streak: 0.05, bright: 1.2 });
          starts.push({ v });
        }
        this.after(tSplit, () => {
          for (const st of starts) {
            const b = ballistic(p, st.v, k, 0.28, tSplit);
            const fwd = st.v;
            const m = Math.hypot(fwd[0], fwd[1], fwd[2]) || 1;
            const f: V3 = [fwd[0] / m, fwd[1] / m, fwd[2] / m];
            // two perpendicular axes
            const a: V3 = Math.abs(f[1]) < 0.9 ? [f[2], 0, -f[0]] : [1, 0, 0];
            const am = Math.hypot(a[0], a[1], a[2]); a[0] /= am; a[1] /= am; a[2] /= am;
            const c: V3 = [f[1] * a[2] - f[2] * a[1], f[2] * a[0] - f[0] * a[2], f[0] * a[1] - f[1] * a[0]];
            for (const [x, y] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
              const sp = radius * 1.1;
              const v: V3 = [b.v[0] * 0.3 + (a[0] * x + c[0] * y) * sp, b.v[1] * 0.3 + (a[1] * x + c[1] * y) * sp, b.v[2] * 0.3 + (a[2] * x + c[2] * y) * sp];
              this.sink.emit({ p: b.p, v, life: 0.8 + R() * 0.3, color: col2, size: 0.007, drag: 2.2, grav: 0.3, kind: PK.spark, streak: 0.05, bright: 1.1 });
            }
          }
          const mid = ballistic(p, [0, 0, 0], k, 0.28, tSplit).p;
          this.light(mid, [accent[0] * 0.7 + 0.3, accent[1] * 0.7 + 0.25, accent[2] * 0.7 + 0.2], 0.5 + T * 0.2, 1.5, 0.5, 0, radius * 0.5);
          this.audio?.burst(mid, 2, T);
        });
        break;
      }
      case 'ring': {
        // A ring facing the player (mostly +z), tilted a little, plus a small core.
        const tilt = (R() - 0.5) * 0.9, roll = R() * Math.PI;
        const nrm: V3 = [Math.sin(tilt) * Math.cos(roll), Math.sin(tilt) * Math.sin(roll) * 0.5 + 0.25, Math.cos(tilt)];
        const nm = Math.hypot(nrm[0], nrm[1], nrm[2]); nrm[0] /= nm; nrm[1] /= nm; nrm[2] /= nm;
        const u: V3 = [1, 0, 0];
        const uDot = u[0] * nrm[0]; u[0] -= uDot * nrm[0]; u[1] -= uDot * nrm[1]; u[2] -= uDot * nrm[2];
        const um = Math.hypot(u[0], u[1], u[2]); u[0] /= um; u[1] /= um; u[2] /= um;
        const w: V3 = [nrm[1] * u[2] - nrm[2] * u[1], nrm[2] * u[0] - nrm[0] * u[2], nrm[0] * u[1] - nrm[1] * u[0]];
        const n = Math.round(N * 0.7);
        for (let i = 0; i < n; i++) {
          const a = (i / n) * Math.PI * 2;
          const d: V3 = [u[0] * Math.cos(a) + w[0] * Math.sin(a), u[1] * Math.cos(a) + w[1] * Math.sin(a), u[2] * Math.cos(a) + w[2] * Math.sin(a)];
          star(d, radius * k, hdr(main, 4.8), { bright: 1.15 });
        }
        for (let i = 0; i < Math.round(N * 0.2); i++) star(randUnit(R), radius * k * 0.35, hdr(accent, 3.6), { life: 1.0 });
        break;
      }
      case 'palm': {
        const n = 6 + Math.floor(T / 2);
        for (let i = 0; i < n; i++) {
          const a = (i / n) * Math.PI * 2 + R() * 0.3;
          const d: V3 = [Math.cos(a) * 0.8, 0.55 + R() * 0.25, Math.sin(a) * 0.8];
          star(d, radius * 2.1, [4.2, 2.8, 1.0], { life: 2.2, drag: 1.5, grav: 0.6, size: 0.012, streak: 0.06, bright: 1.3, trail: 10, trailGap: 0.03, trailCol: [2.6, 1.5, 0.45], trailKind: PK.ember });
        }
        for (let i = 0; i < Math.round(N * 0.4); i++) star(randUnit(R), radius * k * 0.6, hdr(main, 3.4), { kind: PK.glitter, life: 1.6 });
        break;
      }
      case 'glitter':
        for (let i = 0; i < N; i++) star(randUnit(R), radius * k * (0.8 + R() * 0.4), i % 2 ? [3.2, 3.0, 2.6] : hdr(main, 3.6), { kind: PK.glitter, life: 1.8, grav: 0.32 });
        break;
      case 'crackle': {
        const n = Math.round(N * 1.3);
        let maxLife = 0;
        for (let i = 0; i < n; i++) {
          const life = 0.9 + R() * 0.5;
          maxLife = Math.max(maxLife, life);
          star(randUnit(R), radius * k * (0.5 + R() * 0.6), [3.0, 2.7, 2.2], { kind: PK.crackle, life, size: 0.005, drag: 2.2 });
        }
        // the crackle chorus arrives as the stars pop
        const pop = ballistic(p, [0, 0, 0], k, 0.28, 1.0).p;
        for (let i = 0; i < 3; i++) this.after(0.82 + i * 0.12, () => this.audio?.burst(pop, 3, T));
        break;
      }
    }
  }

  // ------------------------------------------------------------------ update
  update(dt: number) {
    this.time += dt;
    const R = this.rand;
    // scheduled events (crossette splits, salvos, crackle)
    if (this.scheduled.length) {
      const due = this.scheduled.filter((e) => e.t <= this.time);
      if (due.length) {
        this.scheduled = this.scheduled.filter((e) => e.t > this.time);
        for (const e of due) e.fn();
      }
    }
    // shells
    for (let i = this.shells.length - 1; i >= 0; i--) {
      const s = this.shells[i];
      s.v[1] -= G * 0.35 * dt;
      for (let k = 0; k < 3; k++) s.p[k] += s.v[k] * dt;
      s.fuse -= dt;
      s.voice?.update(s.p, s.v);
      s.trailT -= dt;
      if (s.trailT <= 0) {
        s.trailT = 0.012;
        // rising comet tail: hot gold sparks falling away + a thin smoke thread
        this.spark(s.p, [(R() - 0.5) * 0.12, -0.25 - R() * 0.2, (R() - 0.5) * 0.12], [3.6, 1.8, 0.5], 0.35 + R() * 0.2, 0.0045, 2.2, 0.3, PK.ember, { streak: 0.04 });
        if (R() < 0.1 * this.quality) this.sink.emit({ p: s.p, v: [0, 0.02, 0], life: 2.0, color: [0.7, 0.68, 0.72], size: 0.014, drag: 0.8, grav: -0.001, kind: PK.smoke, bright: 0.3, growth: 0.012 });
      }
      if (s.fuse <= 0) {
        s.voice?.stop();
        this.shells.splice(i, 1);
        this.explode(s);
      }
    }
    // lights
    for (let i = this.lights.length - 1; i >= 0; i--) {
      this.lights[i].life -= dt;
      if (this.lights[i].life <= 0) this.lights.splice(i, 1);
    }
    for (let i = this.clouds.length - 1; i >= 0; i--) {
      const c = this.clouds[i];
      c.life -= dt; c.r += dt * 0.04; c.p[1] += dt * 0.025;
      if (c.life <= 0) this.clouds.splice(i, 1);
    }
  }
}

export { TABLE_N };
