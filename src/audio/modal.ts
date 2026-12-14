// Modal impact synthesis: each block is a struck mahjong tile, rendered as a sum of exponentially
// decaying modes. Physics drives every parameter:
//   mass (current HP)  -> fundamental f0 ∝ m^-0.5 (heavier = lower) and a longer ring
//   material           -> mode ratios, relative amplitudes and how fast high modes are damped
//   ball speed         -> Hertzian contact time τ ∝ v^-0.5 (exaggerated from the physical v^-1/5 so
//                         it reads on headphones): the half-sine contact pulse's spectrum weights the
//                         modes, so a faster ball excites more of the high ones (brighter crack)
//   strike position    -> per-variant mode weights sin(π k p), so repeated hits don't sound cloned
// Responses are rendered once into AudioBuffers (lazily, cached by mass/speed bucket and variant);
// a hit is then one BufferSource with a fine playbackRate correction: cheap enough for multiball.

export type ImpactMaterial = 'jade' | 'lapis' | 'amethyst' | 'cinnabar' | 'bronze' | 'lacquer' | 'shard';

interface ModeSet {
  ratios: number[];
  amps: number[];
  /** Ring time (s, to -60 dB) of the fundamental at mass 1. */
  t60: number;
  /** High-mode damping: t60_k = t60 / (1 + damp * (ratio_k - 1)). */
  damp: number;
  /** Level of the broadband contact click. */
  click: number;
  /** How much the ivory tile face "clack" (fixed ~3.1 kHz mode) is mixed in. */
  face: number;
}

// Mode ratios: stones and crystal follow the free–free bar (1, 2.76, 5.40, 8.93) bent by the tile's
// thickness; lacquered wood is heavily damped; bronze uses bell-like partials (hum, prime, tierce, quint, nominal).
const MATERIALS: Record<ImpactMaterial, ModeSet> = {
  jade: { ratios: [1, 2.32, 2.71, 4.25, 6.63], amps: [1, 0.55, 0.3, 0.28, 0.14], t60: 0.16, damp: 0.5, click: 0.35, face: 0.5 },
  lapis: { ratios: [1, 2.18, 2.94, 4.6, 6.1], amps: [1, 0.6, 0.35, 0.22, 0.12], t60: 0.13, damp: 0.7, click: 0.4, face: 0.55 },
  amethyst: { ratios: [1, 2.76, 5.4, 8.93], amps: [1, 0.45, 0.3, 0.18], t60: 0.24, damp: 0.25, click: 0.25, face: 0.4 },
  cinnabar: { ratios: [1, 2.6, 3.9, 5.2, 7.4], amps: [1, 0.7, 0.45, 0.3, 0.2], t60: 0.075, damp: 1.6, click: 0.7, face: 0.65 },
  bronze: { ratios: [0.5, 1, 1.19, 1.5, 2.0, 2.51, 2.66, 3.01], amps: [0.5, 1, 0.65, 0.45, 0.6, 0.25, 0.22, 0.18], t60: 0.55, damp: 0.12, click: 0.2, face: 0.3 },
  lacquer: { ratios: [1, 1.71, 2.45, 3.6], amps: [1, 0.6, 0.35, 0.2], t60: 0.06, damp: 1.8, click: 0.9, face: 0.4 },
  shard: { ratios: [1, 2.45, 4.1, 6.3], amps: [1, 0.5, 0.35, 0.2], t60: 0.05, damp: 0.6, click: 0.15, face: 0 },
};

/** f0 for a given mass (HP); public so the event log can record what was intended. */
export function modalF0(mass: number): number {
  return Math.max(55, Math.min(7000, 1300 * Math.pow(Math.max(0.02, mass), -0.5)));
}

/** Contact time (s) of the ball on the tile: τ ∝ v^-0.5 (exaggerated Hertz). */
export function contactTime(speed: number): number {
  return 0.00022 * Math.pow(Math.max(0.3, speed), -0.5);
}

/** Normalised half-sine force spectrum |F(f)| / |F(0)| for contact time τ. */
function contactWeight(f: number, tau: number): number {
  const x = 2 * f * tau;
  const d = 1 - x * x;
  if (Math.abs(d) < 1e-4) return Math.PI / 4;
  return Math.abs(Math.cos(Math.PI * f * tau) / d);
}

const SPEED_BUCKETS = [0.7, 1.0, 1.35, 1.8, 2.4, 3.2];
const VARIANTS = 4;

function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class ModalBank {
  private cache = new Map<string, AudioBuffer>();
  private variantCounter = 0;
  synthMs = 0;
  static MAX = 384;
  constructor(private ctx: BaseAudioContext) {}

  get size() { return this.cache.size; }

  /**
   * A buffer for this strike plus the playbackRate that lands its fundamental exactly on modalF0(mass).
   * `crack` renders a fractured tile: extra damping and a harder click.
   */
  get(mat: ImpactMaterial, mass: number, speed: number, crack = false): { buffer: AudioBuffer; rate: number; f0: number; tau: number } {
    // mass buckets every half-octave of f0 (quarter-power of mass); the rate fixes the remainder
    const lm = Math.log2(Math.max(0.02, mass));
    const mb = Math.pow(2, Math.round(lm * 2) / 2);
    let si = 0;
    for (let i = 1; i < SPEED_BUCKETS.length; i++) if (Math.abs(SPEED_BUCKETS[i] - speed) < Math.abs(SPEED_BUCKETS[si] - speed)) si = i;
    const variant = this.variantCounter++ % VARIANTS;
    const key = `${mat}|${mb}|${si}|${variant}|${crack ? 1 : 0}`;
    let buffer = this.cache.get(key);
    if (!buffer) {
      const t0 = performance.now();
      buffer = this.render(MATERIALS[mat], mb, SPEED_BUCKETS[si], variant, crack);
      this.synthMs += performance.now() - t0;
      this.cache.set(key, buffer);
      // bounded memory: drop the oldest responses first (~60 KB each)
      if (this.cache.size > ModalBank.MAX) this.cache.delete(this.cache.keys().next().value!);
    }
    const f0 = modalF0(mass);
    return { buffer, rate: f0 / modalF0(mb), f0, tau: contactTime(SPEED_BUCKETS[si]) };
  }

  private render(m: ModeSet, mass: number, speed: number, variant: number, crack: boolean): AudioBuffer {
    const sr = this.ctx.sampleRate;
    const rnd = mulberry(Math.round(mass * 977) ^ (variant * 7919) ^ (crack ? 0x5bd1 : 0)); // not speed: speed changes only the contact spectrum
    const f0 = modalF0(mass);
    const tau = contactTime(speed) * (crack ? 0.7 : 1);
    // heavier tiles ring longer (more stored energy, lower radiation damping per cycle)
    const ringScale = 0.75 + 0.25 * Math.log2(1 + mass);
    const t60 = m.t60 * ringScale * (crack ? 0.35 : 1);
    const strike = 0.12 + rnd() * 0.3; // where along the tile the ball lands
    const modes: Array<{ f: number; a: number; d: number; ph: number }> = [];
    for (let k = 0; k < m.ratios.length; k++) {
      const f = f0 * m.ratios[k] * (1 + (rnd() - 0.5) * 0.03);
      if (f > sr * 0.45 || f < 30) continue;
      const pos = Math.abs(Math.sin(Math.PI * (k + 1) * strike)) * 0.7 + 0.3;
      const a = m.amps[k] * contactWeight(f, tau) * pos;
      const tk = t60 / (1 + m.damp * (m.ratios[k] - 1));
      modes.push({ f, a, d: 6.91 / Math.max(0.008, tk), ph: rnd() * Math.PI * 2 });
    }
    // ivory face of the mahjong tile: a short, bright clack that is the same on every block
    if (m.face > 0) {
      const ff = 3100 * (1 + (rnd() - 0.5) * 0.08);
      modes.push({ f: ff, a: m.face * 0.45 * contactWeight(ff, tau), d: 6.91 / 0.028, ph: rnd() * 6.28 });
      const f2 = ff * 1.63;
      modes.push({ f: f2, a: m.face * 0.22 * contactWeight(f2, tau), d: 6.91 / 0.018, ph: rnd() * 6.28 });
    }
    const longest = modes.reduce((mx, q) => Math.max(mx, 6.91 / q.d), 0.03);
    const len = Math.ceil(sr * Math.min(2.2, longest + 0.02));
    const buf = this.ctx.createBuffer(1, len, sr);
    const y = buf.getChannelData(0);
    for (const q of modes) {
      const w = (2 * Math.PI * q.f) / sr;
      const dec = Math.exp(-q.d / sr);
      // recursive oscillator: y_k[n] = a r^n sin(w n + ph)
      let s0 = Math.sin(q.ph), s1 = Math.sin(q.ph - w) * (1 / dec);
      const c2 = 2 * Math.cos(w) * dec, dd = dec * dec;
      const amp = q.a;
      const n = Math.min(len, Math.ceil((6.91 / q.d + 0.01) * sr));
      for (let i = 0; i < n; i++) {
        y[i] += amp * s0;
        const s2 = c2 * s0 - dd * s1;
        s1 = s0; s0 = s2;
      }
    }
    // contact click: noise shaped by the contact pulse (one-pole lowpass at ~1/(2τ)), a few τ long
    const clickLen = Math.max(8, Math.round(sr * tau * 6));
    const fc = 1 / (2 * tau);
    const alpha = 1 - Math.exp((-2 * Math.PI * fc) / sr);
    let lp = 0;
    const clickAmp = m.click * (crack ? 1.8 : 1);
    for (let i = 0; i < clickLen && i < len; i++) {
      lp += alpha * ((rnd() * 2 - 1) - lp);
      const env = Math.sin((Math.PI * i) / clickLen);
      y[i] += clickAmp * lp * env;
    }
    // contact onset: the force rises over ~τ, so the modes don't start with a hard step
    const rise = Math.max(2, Math.round(sr * tau));
    for (let i = 0; i < rise && i < len; i++) y[i] *= Math.sin((0.5 * Math.PI * i) / rise);
    // normalise peak, then a short fade at the tail
    let peak = 1e-9;
    for (let i = 0; i < len; i++) peak = Math.max(peak, Math.abs(y[i]));
    const g = 1 / peak;
    const fade = Math.min(len, Math.round(sr * 0.01));
    for (let i = 0; i < len; i++) y[i] *= g * (i > len - fade ? (len - i) / fade : 1);
    return buf;
  }
}
