// The prototype's sound design, ported onto real 3D positions (HRTF, listener = camera).
// Each sound is logged with its world position and parameters so captures can be verified.
import { audio, type SpatialVoice, type V3 } from './engine';
import { ModalBank, type ImpactMaterial } from './modal';
import { harmony } from './harmony';

// Musical cues play in the key of the piece now playing (see harmony.ts). At rest these are the
// prototype's scales: C-D-E-G-A from middle C (SCALE) and from C5 (CHIME_SCALE), at A440.
const SCALE: number[] = [];
const CHIME_SCALE: number[] = [];
function retune() {
  SCALE.splice(0, SCALE.length, ...Array.from({ length: 10 }, (_, i) => harmony.note(i, 4)));
  CHIME_SCALE.splice(0, CHIME_SCALE.length, ...Array.from({ length: 9 }, (_, i) => harmony.note(i, 5)));
}
retune();
harmony.listeners.push(retune);

interface PoolVoice { t0: number; end: number; stop: ((at: number) => void) | null }

export interface SquadronInput { count: number; centroid: V3; velocity: V3; avgBoost: number; shooting: boolean }

export class Sfx {
  private recentHitTimes: number[] = [];
  private activeFlares = 0;
  private ambientStarted = false;
  private zenGain!: GainNode;
  private tensionGain!: GainNode;
  private tensionFilter!: BiquadFilterNode;
  private zenBellTimer = 2.2;
  private guzhengTimer = 0.45;
  private guzhengStep = 0;
  private diziTimer = 3.4;
  private squadron: {
    voice: ReturnType<typeof audio.spatial>; master: GainNode; filter: BiquadFilterNode;
    engines: Array<{ osc: OscillatorNode; baseF: number }>; chop: OscillatorNode;
  } | null = null;

  /** 'modal' = physically modelled tiles (default); 'legacy' = the prototype's oscillator blips (A/B). */
  impactModel: 'modal' | 'legacy' = 'modal';
  /**
   * Percussive voice pool (tile strikes, shards, crackle, clacks) on a desktop at full health; a phone
   * gets half, and the engine's load governor scales both. When the pool is full a new hit steals the
   * oldest (most decayed) voice; when even that is too fresh to cut, the hit joins the hail instead.
   */
  impactBudget = 32;
  private pool: PoolVoice[] = [];
  private bank: ModalBank | null = null;
  /** Hits that joined the hail instead of getting a voice of their own. */
  dropped = 0;
  /** Ringing voices cut short to make room for a new hit. */
  stolen = 0;
  private hailNodes: { gain: GainNode; lp: BiquadFilterNode; pan: StereoPannerNode } | null = null;
  private hailE = 0;
  private hailPan = 0;
  private hailBright = 0.5;
  /** Strikes per second in the hail loop (set when it is built). */
  private hailRate = 1;
  /** Output level of the hail for one hit per second of amplitude 1 (calibrated against real voices). */
  hailCal = 1.0;
  hailHits = 0;

  get c() { return audio.ctx; }

  get modal() {
    if (!this.bank && audio.ctx) this.bank = new ModalBank(audio.ctx);
    return this.bank;
  }

  poolSize() {
    return Math.max(4, Math.round((audio.tier === 'phone' ? this.impactBudget / 2 : this.impactBudget) * audio.load));
  }

  /**
   * A slot in the percussive pool until `end`, or null when the hit should join the hail. A full pool
   * steals its oldest voice (a 15 ms fade); `prio` hits (hard strikes, booms) always steal.
   */
  private claim(now: number, start: number, end: number, prio: boolean): PoolVoice | null {
    this.pool = this.pool.filter((v) => v.end > now);
    const size = this.poolSize();
    while (this.pool.length >= size) {
      let oi = 0;
      for (let i = 1; i < this.pool.length; i++) if (this.pool[i].t0 < this.pool[oi].t0) oi = i;
      const old = this.pool[oi];
      if (!prio && start - old.t0 < 0.045) { this.dropped++; return null; }
      old.stop?.(Math.max(now, old.t0));
      this.pool.splice(oi, 1);
      this.stolen++;
    }
    const v: PoolVoice = { t0: start, end, stop: null };
    this.pool.push(v);
    return v;
  }

  /** Cut a pooled voice: fade its input and free its panner early. */
  private static stopper(v: SpatialVoice) {
    return (at: number) => {
      try { v.input.gain.setTargetAtTime(0, at, 0.005); } catch {}
      v.release(at + 0.035, 15); // 7 time constants: -60 dB
    };
  }

  // ------------------------------------------------------------------ hail
  /**
   * The hail: a seamless 4 s loop of scattered tile strikes (mixed materials and sizes, spread across
   * the stereo field), built once from the modal bank and played at zero gain until hits overflow the
   * pool. Its loudness follows the overflow rate (energy-matched to the voices it stands in for), its
   * pan follows where they land and its brightness their speed and size, so a dense storm thickens
   * into a roar of tiles instead of dropping out. One looping source: a constant, small cost.
   */
  private buildHail() {
    const c = audio.ctx, bank = this.modal;
    if (this.hailNodes || !c || !bank) return;
    const sr = c.sampleRate, secs = 4, n = sr * secs;
    const L = new Float32Array(n), R = new Float32Array(n);
    const mats: ImpactMaterial[] = ['jade', 'lapis', 'bronze', 'lacquer', 'amethyst', 'cinnabar', 'shard'];
    const kinds: Array<{ y: Float32Array; rate: number }> = [];
    let seed = 0x9e3779b9;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    for (let k = 0; k < 16; k++) {
      const r = bank.get(mats[k % mats.length], Math.pow(2, rnd() * 5), 0.8 + rnd() * 1.6);
      kinds.push({ y: r.buffer.getChannelData(0), rate: r.rate });
    }
    const grains = 360;
    for (let gi = 0; gi < grains; gi++) {
      const kd = kinds[Math.floor(rnd() * kinds.length)];
      const rate = kd.rate * (0.94 + rnd() * 0.12);
      const amp = 0.35 + rnd() * 0.65;
      const p = rnd() * 2 - 1;
      const gl = amp * Math.cos((p + 1) * Math.PI / 4), gr = amp * Math.sin((p + 1) * Math.PI / 4);
      const at = Math.floor(rnd() * n);
      const len = Math.floor((kd.y.length - 1) / rate);
      for (let i = 0; i < len; i++) {
        const x = i * rate, i0 = x | 0, fr = x - i0;
        const v = kd.y[i0] + (kd.y[i0 + 1] - kd.y[i0]) * fr;
        const j = (at + i) % n; // wraps: the loop is seamless
        L[j] += v * gl;
        R[j] += v * gr;
      }
    }
    const buf = c.createBuffer(2, n, sr);
    buf.copyToChannel(L, 0);
    buf.copyToChannel(R, 1);
    this.hailRate = grains / secs;
    const src = c.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    const lp = c.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = 6000; lp.Q.value = 0.6;
    const gain = c.createGain();
    gain.gain.value = 0;
    const pan = c.createStereoPanner();
    const send = c.createGain();
    send.gain.value = 0.25;
    src.connect(lp); lp.connect(gain); gain.connect(pan); pan.connect(audio.master); pan.connect(send); send.connect(audio.reverb);
    src.start();
    this.hailNodes = { gain, lp, pan };
  }

  /** A hit that found no voice: its energy feeds the hail, its position and character steer it. */
  private hail(pos: V3, amp: number, speed: number, mass: number) {
    this.hailHits++;
    this.hailE += amp * amp;
    const az = audio.geometryEx(pos).az;
    const p = Math.max(-1, Math.min(1, Math.sin((az * Math.PI) / 180)));
    this.hailPan += (p - this.hailPan) * 0.12;
    const bright = Math.min(1, Math.max(0, (speed - 0.5) / 2)) * (1 - Math.min(0.6, Math.log2(1 + mass) / 10));
    this.hailBright += (bright - this.hailBright) * 0.1;
  }

  /** Per frame: the hail's level, pan and colour; the engine's load governor. */
  tick(dt: number) {
    audio.health(dt);
    const n = this.hailNodes;
    if (!n || !audio.ctx) return;
    const tau = 0.2;
    this.hailE *= Math.exp(-dt / tau);
    if (this.hailE < 1e-7) this.hailE = 0;
    const level = Math.min(0.8, Math.sqrt(this.hailE / (tau * this.hailRate)) * this.hailCal);
    n.gain.gain.setTargetAtTime(level, audio.ctx.currentTime, 0.03);
    // plain values (no automation) keep the filter and panner on their cheap per-block path
    n.pan.pan.value = this.hailPan * 0.8;
    n.lp.frequency.value = 1400 + 9000 * this.hailBright;
  }

  /**
   * A struck tile: modal response for its material, mass (HP) and ball speed, placed at `pos`.
   * Returns the start time, or -1 if dropped.
   */
  modalStrike(pos: V3, mat: ImpactMaterial, mass: number, speed: number, gain: number, opts: { crack?: boolean; when?: number; detune?: number; spread?: number; prio?: boolean } = {}) {
    const c = audio.ctx!;
    const bank = this.modal!;
    if (!this.hailNodes) this.buildHail();
    const now = c.currentTime + (opts.when ?? 0);
    const { buffer, rate, f0, tau } = bank.get(mat, mass, speed, opts.crack);
    const r = rate * (1 + (opts.detune ?? 0));
    const end = now + buffer.duration / r;
    const slot = this.claim(c.currentTime, now, end, opts.prio ?? (speed >= 1.3 || !!opts.crack));
    if (!slot) { this.hail(pos, gain * (opts.spread ?? 1), speed, mass); return { t: -1, f0, tau }; }
    const v = audio.spatial(pos, { gain: 2.0 * (opts.spread ?? 1) });
    slot.stop = Sfx.stopper(v);
    const src = c.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = r;
    const g = c.createGain();
    g.gain.value = gain;
    src.connect(g); g.connect(v.input);
    src.start(now);
    v.release(end + 0.05);
    return { t: now, f0: f0 * (1 + (opts.detune ?? 0)), tau };
  }

  private ok() { return !!audio.ctx && audio.enabled; }

  // ------------------------------------------------------------------ impacts
  /** Legacy physics-based impact: HP -> pitch (thud..ping), speed -> sharpness, rapid hits -> shake. */
  blockHit(pos: V3, hp: number, speedFactor = 1, meta: Record<string, unknown> = {}, mat: ImpactMaterial = 'jade') {
    if (!this.ok()) return;
    const c = audio.ctx!;
    const now = c.currentTime;
    this.recentHitTimes.push(now);
    while (this.recentHitTimes.length && now - this.recentHitTimes[0] > 0.145) this.recentHitTimes.shift();
    const rapid = Math.min(1, Math.max(0, (this.recentHitTimes.length - 1) / 6));
    if (this.impactModel === 'modal') {
      // rapid-fire hits set the tile chattering: random detune grows with the hit rate (legacy "shake")
      const detune = (Math.random() - 0.5) * 0.06 * rapid;
      const gain = 0.16 * Math.min(1.5, Math.pow(Math.max(0.4, speedFactor), 0.8)) * (1 - 0.35 * rapid);
      const r = this.modalStrike(pos, mat, hp, speedFactor, gain, { detune });
      if (r.t < 0) return;
      audio.log({ t: r.t, type: 'blockHit', model: 'modal', mat, pos, hp, speed: speedFactor, f0: r.f0, tauMs: +(r.tau * 1000).toFixed(3), gain, rapid, ...meta });
      return;
    }
    // Too many simultaneous voices? Keep the impact transient only.
    const v = audio.spatial(pos);
    const hpNorm = Math.min(1, Math.log1p(Math.max(1, hp)) / Math.log1p(45));
    const baseFreq = 980 * Math.pow(0.11, hpNorm);
    const sharp = Math.max(0.85, Math.min(1.65, speedFactor));

    const osc = c.createOscillator();
    const body = c.createGain();
    osc.type = hp > 10 ? 'triangle' : 'sine';
    const dur = hp > 12 ? 0.14 : 0.085;
    osc.frequency.setValueAtTime(baseFreq * (1 + 0.14 * sharp), now);
    osc.frequency.exponentialRampToValueAtTime(Math.max(48, baseFreq * (hp > 8 ? 0.62 : 0.94)), now + dur);
    if (rapid > 0.08) {
      const lfo = c.createOscillator();
      const amt = c.createGain();
      lfo.frequency.value = 32 + rapid * 24 + Math.random() * 10;
      amt.gain.value = baseFreq * (0.045 + rapid * 0.09);
      lfo.connect(amt); amt.connect(osc.frequency);
      lfo.start(now); lfo.stop(now + dur + 0.03);
    }
    const peak = 0.13 * Math.min(1.25, sharp);
    body.gain.setValueAtTime(0.001, now);
    body.gain.linearRampToValueAtTime(peak, now + 0.003);
    body.gain.exponentialRampToValueAtTime(0.0008, now + dur);
    osc.connect(body); body.connect(v.input);
    osc.start(now); osc.stop(now + dur + 0.02);

    const n = c.createBufferSource();
    n.buffer = audio.noise;
    const bp = c.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = (650 + (1 - hpNorm) * 1800) * sharp;
    bp.Q.value = 1.8 + sharp * 1.4;
    const ng = c.createGain();
    ng.gain.setValueAtTime(Math.max(0.02, 0.04 + (sharp - 0.8) * 0.11), now);
    ng.gain.exponentialRampToValueAtTime(0.0008, now + 0.028);
    n.connect(bp); bp.connect(ng); ng.connect(v.input);
    n.start(now, Math.random() * 1.2, 0.035);
    v.release(now + dur + 0.05);
    audio.log({ t: now, type: 'blockHit', pos, hp, speed: speedFactor, f0: baseFreq, gain: peak, rapid, ...meta });
  }

  blockShatter(pos: V3, speedFactor = 1, meta: Record<string, unknown> = {}, mat: ImpactMaterial = 'jade', mass = 1) {
    if (!this.ok()) return;
    const c = audio.ctx!;
    const now = c.currentTime;
    if (this.impactModel === 'modal') {
      // the killing blow cracks the tile (damped, hard click), then fragments fly: each shard is a small
      // modal body, so its pitch follows its size; bigger tiles throw more, lower shards
      const crack = this.modalStrike(pos, mat, Math.max(1, mass), Math.max(1.4, speedFactor * 1.4), 0.2, { crack: true });
      const n = 4 + Math.min(5, Math.round(Math.log2(1 + mass)));
      for (let i = 0; i < n; i++) {
        const frac = 0.01 + Math.random() * 0.09;
        const delay = 0.012 + i * 0.013 + Math.random() * 0.02;
        const sp: V3 = [pos[0] + (Math.random() - 0.5) * 0.14, pos[1] + Math.random() * 0.05, pos[2] + (Math.random() - 0.5) * 0.14];
        this.modalStrike(sp, 'shard', Math.max(1, mass) * frac, 1 + Math.random(), 0.05 + Math.random() * 0.04, { when: delay, spread: 0.8 });
      }
      const src = c.createBufferSource();
      src.buffer = audio.noise;
      const hpF = c.createBiquadFilter();
      hpF.type = 'highpass';
      hpF.frequency.value = 2400 * Math.min(1.4, speedFactor);
      const g = c.createGain();
      g.gain.setValueAtTime(0.09, now);
      g.gain.exponentialRampToValueAtTime(0.0008, now + 0.1);
      const slot = this.claim(now, now, now + 0.12, false);
      if (slot) {
        const v = audio.spatial(pos);
        slot.stop = Sfx.stopper(v);
        src.connect(hpF); hpF.connect(g); g.connect(v.input);
        src.start(now, Math.random() * 1.1, 0.12);
        v.release(now + 0.2);
      }
      audio.log({ t: now, type: 'blockShatter', model: 'modal', mat, pos, hp: mass, speed: speedFactor, f0: crack.f0, shards: n, gain: 0.2, ...meta });
      return;
    }
    const v = audio.spatial(pos);
    const src = c.createBufferSource();
    src.buffer = audio.noise;
    const hp = c.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 2200 * Math.min(1.4, speedFactor);
    const g = c.createGain();
    g.gain.setValueAtTime(0.15, now);
    g.gain.exponentialRampToValueAtTime(0.0008, now + 0.14);
    src.connect(hp); hp.connect(g); g.connect(v.input);
    src.start(now, Math.random() * 1.1, 0.16);
    v.release(now + 0.3);
    // Five jade shards flying apart — each its own source a few cm away from the block.
    for (let i = 0; i < 5; i++) {
      const delay = i * 0.016 + Math.random() * 0.014;
      const sp: V3 = [pos[0] + (Math.random() - 0.5) * 0.12, pos[1] + Math.random() * 0.06, pos[2] + (Math.random() - 0.5) * 0.12];
      const sv = audio.spatial(sp, { gain: 1.6 });
      const o = c.createOscillator();
      const sg = c.createGain();
      o.type = i % 2 === 0 ? 'sine' : 'triangle';
      const f = 1450 + Math.random() * 2600;
      o.frequency.setValueAtTime(f, now + delay);
      o.frequency.exponentialRampToValueAtTime(f * 0.86, now + delay + 0.11);
      sg.gain.setValueAtTime(0.055, now + delay);
      sg.gain.exponentialRampToValueAtTime(0.0006, now + delay + 0.11);
      o.connect(sg); sg.connect(sv.input);
      o.start(now + delay); o.stop(now + delay + 0.13);
      sv.release(now + delay + 0.2);
    }
    audio.log({ t: now, type: 'blockShatter', pos, speed: speedFactor, gain: 0.15, ...meta });
  }

  // ------------------------------------------------------------------ simple positional tones
  private tone(pos: V3 | null, freq: number, dur: number, type: OscillatorType, gainVal: number, slideTo: number | null, when = 0) {
    const c = audio.ctx!;
    const now = c.currentTime + when;
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, now);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, now + dur);
    g.gain.setValueAtTime(gainVal, now);
    g.gain.exponentialRampToValueAtTime(0.0008, now + dur);
    o.connect(g);
    if (pos) { const v = audio.spatial(pos); g.connect(v.input); v.release(now + dur + 0.05); }
    else g.connect(audio.musicBus);
    o.start(now); o.stop(now + dur + 0.01);
    return now;
  }

  /** The Syndicate rack re-stacking: each tile clacks down onto the rack as it springs upright. */
  rackClatter(slots: Array<{ pos: V3; mat: ImpactMaterial; when: number }>) {
    if (!this.ok() || this.impactModel !== 'modal') return;
    for (const s of slots) this.modalStrike(s.pos, s.mat, 0.35, 1.1, 0.05, { when: s.when, spread: 0.7 });
    audio.log({ t: audio.ctx!.currentTime, type: 'rackClatter', pos: slots[0]?.pos, tiles: slots.length });
  }

  // ------------------------------------------------------------------ Golden Tulip + jackpot reels
  /** An agent at work on a rack tile: a chisel bite, the tile cracking, and a hiss if a fuse is pulled. */
  sabotage(pos: V3, defused: boolean) {
    if (!this.ok()) return;
    const c = audio.ctx!, now = c.currentTime;
    this.modalStrike(pos, 'bronze', 0.15, 2.4, 0.08);
    this.modalStrike(pos, 'jade', 2, 2.0, 0.14, { crack: true, when: 0.09 });
    for (let i = 0; i < 4; i++) this.modalStrike(pos, 'shard', 0.05 + Math.random() * 0.1, 1.5, 0.04, { when: 0.12 + i * 0.03 });
    if (defused) {
      const n = c.createBufferSource(); n.buffer = audio.noise;
      const bp = c.createBiquadFilter(); bp.type = 'highpass'; bp.frequency.value = 3500;
      const g = c.createGain(); g.gain.setValueAtTime(0.05, now + 0.15); g.gain.exponentialRampToValueAtTime(0.0005, now + 0.8);
      const v = audio.spatial(pos);
      n.connect(bp); bp.connect(g); g.connect(v.input); n.start(now + 0.15, Math.random(), 0.7); v.release(now + 0.9);
    }
    audio.log({ t: now, type: 'sabotage', pos, defused });
  }

  /** A new agent: a muted trumpet's two-note spy motif (non-spatial, from the band). */
  agentRecruited() {
    if (!this.ok()) return;
    const r = harmony.ratio();
    const t = this.tone(null, 311.1 * r, 0.22, 'square', 0.025, null);
    this.tone(null, 293.7 * r, 0.5, 'square', 0.025, 277.2 * r, 0.24);
    audio.log({ t, type: 'agentRecruited' });
  }

  /** A ball drops into the start pocket: brass clink, a rattle down the chute, the chucker bell. */
  tulipDrop(pos: V3, hold: number) {
    if (!this.ok()) return;
    const c = audio.ctx!, now = c.currentTime;
    this.modalStrike(pos, 'bronze', 0.25, 1.6, 0.09);
    for (let i = 0; i < 3; i++) this.modalStrike([pos[0], pos[1] - 0.02 * i, pos[2]], 'shard', 0.3 + i * 0.15, 1.2, 0.05, { when: 0.05 + i * 0.045 });
    const bell = 2093 * Math.pow(2, Math.min(4, hold) / 12);
    this.tone(pos, bell, 0.5, 'sine', 0.06, null, 0.12);
    this.tone(pos, bell * 2.76, 0.18, 'sine', 0.02, null, 0.12);
    audio.log({ t: now, type: 'tulipDrop', pos, hold, f0: bell });
  }

  /** Closed petals: the tulip is a brass bumper. */
  tulipBump(pos: V3, speed: number) {
    if (!this.ok()) return;
    const r = this.modalStrike(pos, 'bronze', 0.6, Math.max(0.6, speed / 560), 0.08);
    audio.log({ t: r.t, type: 'tulipBump', pos, f0: r.f0 });
  }

  /**
   * The reels: a whirr of detents per reel until it stops (heavy clunk), and on a reach a
   * tension swell under the last reel's crawl. Timing comes from the sim's reel schedule.
   */
  reelSpin(pos: V3, dur: number, reach: boolean, stops: [number, number, number]) {
    if (!this.ok()) return;
    const c = audio.ctx!, now = c.currentTime;
    for (let r = 0; r < 3; r++) {
      const p: V3 = [pos[0] + (r - 1) * 0.16, pos[1], pos[2]];
      const v = audio.spatial(p, { gain: 1.3, wet: 0.25 });
      const n = c.createBufferSource(); n.buffer = audio.noise; n.loop = true;
      const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 700 + r * 260; bp.Q.value = 2.2;
      const am = c.createGain(); am.gain.value = 0;
      const lfo = c.createOscillator(); lfo.type = 'square'; lfo.frequency.value = 24 + r * 3;
      const lg = c.createGain(); lg.gain.value = 0.5;
      lfo.connect(lg); lg.connect(am.gain);
      const env = c.createGain();
      const tStop = now + stops[r];
      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(0.05, now + 0.08);
      if (reach && r === 2) {
        // the crawl: detents slow with the reel
        lfo.frequency.setValueAtTime(27, tStop - 1.9);
        lfo.frequency.exponentialRampToValueAtTime(2.2, tStop);
      }
      env.gain.setValueAtTime(0.05, tStop - 0.02);
      env.gain.exponentialRampToValueAtTime(0.0001, tStop + 0.03);
      n.connect(bp); bp.connect(am); am.connect(env); env.connect(v.input);
      n.start(now, Math.random()); n.stop(tStop + 0.05); lfo.start(now); lfo.stop(tStop + 0.05);
      v.release(tStop + 0.3);
      this.modalStrike(p, 'lacquer', 3, 1.4, 0.16, { when: stops[r] });
    }
    if (reach) {
      // REACH: two detuned saws climbing under a heartbeat drum until the last reel lands
      const t0 = now + stops[1], t1 = now + stops[2];
      const v = audio.spatial(pos, { gain: 1.0, wet: 0.35 });
      const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(600, t0); lp.frequency.exponentialRampToValueAtTime(3800, t1);
      const g = c.createGain(); g.gain.setValueAtTime(0.0001, t0); g.gain.linearRampToValueAtTime(0.035, t0 + 0.3); g.gain.setValueAtTime(0.035, t1 - 0.05); g.gain.exponentialRampToValueAtTime(0.0001, t1 + 0.08);
      for (const det of [-7, 7]) {
        const o = c.createOscillator(); o.type = 'sawtooth'; o.detune.value = det;
        o.frequency.setValueAtTime(220, t0); o.frequency.exponentialRampToValueAtTime(660, t1);
        o.connect(lp); o.start(t0); o.stop(t1 + 0.1);
      }
      lp.connect(g); g.connect(v.input); v.release(t1 + 0.3);
      for (let t = t0; t < t1 - 0.1; t += Math.max(0.16, 0.42 * (1 - (t - t0) / (t1 - t0)))) this.tone(pos, 62, 0.16, 'sine', 0.12, 40, t - now);
    }
    audio.log({ t: now, type: 'reelSpin', pos, dur, reach });
  }

  /** The reels settle: fanfare by payout, or a soft let-down. */
  reelResult(pos: V3, payout: string | null) {
    if (!this.ok()) return;
    const c = audio.ctx!, now = c.currentTime;
    if (!payout) {
      this.tone(pos, harmony.note(3, 4), 0.22, 'triangle', 0.05, harmony.note(2, 4));
      this.tone(pos, harmony.note(1, 4), 0.3, 'triangle', 0.045, harmony.note(0, 4), 0.16);
    } else {
      const big = payout === 'jackpot' ? 3 : payout === 'sevens' ? 2 : 1;
      const n = 5 + big * 4;
      for (let i = 0; i < n; i++) {
        const f = CHIME_SCALE[(i * 2) % CHIME_SCALE.length] * (i >= CHIME_SCALE.length ? 2 : 1);
        const p: V3 = [pos[0] + Math.sin(i * 1.7) * 0.4, pos[1] + 0.1, pos[2]];
        this.tone(p, f, 0.5, 'sine', 0.05, null, i * 0.07);
      }
      if (big >= 2) this.midnightBells(pos);
      if (payout === 'strike' || payout === 'jackpot') this.dragonRoar([pos[0], pos[1] - 0.3, pos[2] + 0.3]);
      // gong
      const o = c.createOscillator(), g = c.createGain();
      o.type = 'sine'; o.frequency.setValueAtTime(harmony.note(3, 2), now); o.frequency.exponentialRampToValueAtTime(harmony.note(3, 2) * 0.939, now + 2.5);
      g.gain.setValueAtTime(0.0001, now); g.gain.linearRampToValueAtTime(0.1 * big, now + 0.02); g.gain.exponentialRampToValueAtTime(0.0003, now + 2.8);
      const v = audio.spatial(pos, { gain: 1.4, wet: 0.6 });
      o.connect(g); g.connect(v.input); o.start(now); o.stop(now + 2.9); v.release(now + 3.2);
    }
    audio.log({ t: now, type: 'reelResult', pos, payout });
  }

  treat(pos: V3, hits: number) {
    if (!this.ok()) return;
    const idx = Math.min(SCALE.length - 1, 3 + hits);
    const t = this.tone(pos, SCALE[idx], 0.14, 'sine', 0.09, SCALE[idx] * 1.25);
    audio.log({ t, type: 'treat', pos, f0: SCALE[idx], hits });
  }

  split(pos: V3) {
    if (!this.ok()) return;
    const t = this.tone(pos, 659.25, 0.12, 'sawtooth', 0.055, 987.77);
    audio.log({ t, type: 'split', pos, f0: 659.25 });
  }

  dragonRoar(pos: V3) {
    if (!this.ok()) return;
    const t = this.tone(pos, 145, 0.42, 'sawtooth', 0.1, 68);
    const mirrored: V3 = [-pos[0] * 0.5, pos[1], pos[2]];
    this.tone(mirrored, 220, 0.3, 'triangle', 0.075, 105);
    audio.log({ t, type: 'dragonRoar', pos, f0: 145 });
  }

  // ------------------------------------------------------------------ vault treasures (escalation)
  /** A spatial noise burst through a filter (thunder, stone, coins). */
  private noiseHit(pos: V3, type: BiquadFilterType, freq: number, q: number, gain: number, attack: number, decay: number, when = 0, wet = 0.3) {
    const c = audio.ctx!, t0 = c.currentTime + when;
    const v = audio.spatial(pos, { gain: 1.6, wet, important: true });
    const n = c.createBufferSource(); n.buffer = audio.noise; n.loop = true;
    const f = c.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t0); g.gain.linearRampToValueAtTime(gain, t0 + attack); g.gain.exponentialRampToValueAtTime(0.0004, t0 + attack + decay);
    n.connect(f); f.connect(g); g.connect(v.input);
    n.start(t0, Math.random() * 1.2); n.stop(t0 + attack + decay + 0.05);
    v.release(t0 + attack + decay + 0.4);
    return f;
  }

  /** Breaking into a vault: each treasure has its own voice, over a gong that follows the music's key. */
  treasure(pos: V3, kind: string) {
    if (!this.ok()) return;
    const c = audio.ctx!, now = c.currentTime;
    // the gong under every treasure
    const gong = harmony.note(0, 2);
    for (const [mul, amp, dec] of [[1, 0.12, 3.2], [1.48, 0.05, 2.2], [2.27, 0.04, 1.6], [3.1, 0.025, 1.0]] as const) {
      const o = c.createOscillator(), g = c.createGain();
      o.type = 'sine'; o.frequency.setValueAtTime(gong * mul * 1.02, now); o.frequency.exponentialRampToValueAtTime(gong * mul, now + 0.4);
      g.gain.setValueAtTime(0.0001, now); g.gain.linearRampToValueAtTime(amp, now + 0.02); g.gain.exponentialRampToValueAtTime(0.0003, now + dec);
      const v = audio.spatial(pos, { gain: 1.3, wet: 0.55 });
      o.connect(g); g.connect(v.input); o.start(now); o.stop(now + dec + 0.05); v.release(now + dec + 0.5);
    }
    if (kind === 'chest') {
      // a spill of coins: bright pings climbing the scale
      for (let k = 0; k < 10; k++) {
        const f = harmony.note(k % 5 + 5, 5 + Math.floor(k / 5));
        this.tone(pos, f, 0.22, 'sine', 0.05, f * 1.003, 0.05 + k * 0.045 + Math.random() * 0.02);
      }
      this.noiseHit(pos, 'highpass', 5200, 0.7, 0.05, 0.005, 0.5, 0.05);
    } else if (kind === 'tiger') {
      // a growl: a low sawtooth through a throaty band, shaken
      const o = c.createOscillator(), f = c.createBiquadFilter(), g = c.createGain(), lfo = c.createOscillator(), lg = c.createGain();
      o.type = 'sawtooth'; o.frequency.setValueAtTime(92, now); o.frequency.exponentialRampToValueAtTime(64, now + 0.9);
      f.type = 'bandpass'; f.frequency.value = 420; f.Q.value = 2.2;
      lfo.frequency.value = 23; lg.gain.value = 0.05; lfo.connect(lg); lg.connect(g.gain);
      g.gain.setValueAtTime(0.0001, now); g.gain.linearRampToValueAtTime(0.11, now + 0.08); g.gain.exponentialRampToValueAtTime(0.0005, now + 1.0);
      const v = audio.spatial(pos, { gain: 1.6, wet: 0.3, important: true });
      o.connect(f); f.connect(g); g.connect(v.input);
      o.start(now); lfo.start(now); o.stop(now + 1.05); lfo.stop(now + 1.05); v.release(now + 1.5);
    } else if (kind === 'seal') {
      // the seal stamps down: a stone thud, then two jade chimes
      this.tone(pos, 72, 0.3, 'sine', 0.16, 44);
      this.noiseHit(pos, 'lowpass', 600, 0.8, 0.09, 0.003, 0.18);
      this.tone(pos, harmony.note(4, 5), 0.9, 'sine', 0.06, null, 0.12);
      this.tone(pos, harmony.note(2, 6), 1.1, 'sine', 0.045, null, 0.26);
    }
    audio.log({ t: now, type: 'treasure', pos, kind });
  }

  /** The Thunder Drum: a crack overhead, then a long rolling rumble across the board. */
  thunder(pos: V3) {
    if (!this.ok()) return;
    const now = audio.ctx!.currentTime;
    const sky: V3 = [pos[0], pos[1] + 0.8, pos[2]];
    this.noiseHit(sky, 'highpass', 1800, 0.6, 0.26, 0.002, 0.16);
    this.noiseHit(sky, 'bandpass', 900, 0.9, 0.18, 0.004, 0.35, 0.02);
    const f = this.noiseHit(pos, 'lowpass', 260, 0.7, 0.22, 0.05, 2.6, 0.06, 0.6);
    f.frequency.setValueAtTime(260, now + 0.06); f.frequency.exponentialRampToValueAtTime(90, now + 2.6);
    this.tone(pos, 55, 1.6, 'sine', 0.12, 38, 0.05);
    audio.log({ t: now, type: 'thunder', pos });
  }

  /** The Jade Seal holds the line: the Syndicate's advance grinds to a stop. */
  sealHold() {
    if (!this.ok()) return;
    const now = audio.ctx!.currentTime;
    [0, 2, 4].forEach((deg, i) => this.tone(null, harmony.note(deg, 4), 1.2, 'sine', 0.06, null, i * 0.12));
    audio.log({ t: now, type: 'sealHold' });
  }

  /** A Tiger Talisman volley: a brass snarl as the squadron launches. */
  tigerVolley(pos: V3) {
    if (!this.ok()) return;
    this.tone(pos, 110, 0.5, 'sawtooth', 0.07, 82);
    this.tone(pos, 165, 0.45, 'square', 0.03, 123);
    audio.log({ t: audio.ctx!.currentTime, type: 'tigerVolley', pos });
  }

  // ------------------------------------------------------------------ Jade Dragon lock
  /** A ball drops into the dragon's mouth: brass latch, jade body thump, and a rising bell per ball held. */
  lockClunk(pos: V3, held: number, capacity: number) {
    if (!this.ok()) return;
    const c = audio.ctx!, now = c.currentTime;
    const v = audio.spatial(pos, { gain: 1.6, wet: 0.2 });
    // latch: two quick inharmonic clicks
    for (const [dt, f] of [[0, 1850], [0.045, 2400]] as const) {
      const o = c.createOscillator(), g = c.createGain();
      o.type = 'square'; o.frequency.value = f;
      g.gain.setValueAtTime(0.018, now + dt); g.gain.exponentialRampToValueAtTime(0.0004, now + dt + 0.03);
      o.connect(g); g.connect(v.input); o.start(now + dt); o.stop(now + dt + 0.04);
    }
    // jade body: a low modal thump (stone resonances)
    for (const [mul, amp, dec] of [[1, 0.09, 0.35], [2.32, 0.04, 0.22], [4.1, 0.02, 0.12]] as const) {
      const o = c.createOscillator(), g = c.createGain();
      o.type = 'sine'; o.frequency.value = 118 * mul;
      g.gain.setValueAtTime(amp, now); g.gain.exponentialRampToValueAtTime(0.0005, now + dec);
      o.connect(g); g.connect(v.input); o.start(now); o.stop(now + dec + 0.02);
    }
    v.release(now + 1.2);
    // the bell climbs the scale as the lock fills
    const f = SCALE[Math.min(SCALE.length - 1, 2 + held * 2)];
    this.tone(pos, f, 0.55, 'triangle', 0.07, null, 0.06);
    this.tone(pos, f * 2.01, 0.35, 'sine', 0.03, null, 0.06);
    audio.log({ t: now, type: 'lockClunk', pos, f0: f, held, capacity });
  }

  /** The dragon wakes: a roar, then a long breath of fire (filtered noise sweep) and a gong. */
  dragonBreath(pos: V3, balls: number, jailbreak: boolean) {
    if (!this.ok()) return;
    this.dragonRoar(pos);
    const c = audio.ctx!, now = c.currentTime;
    const dur = 0.5 + balls * 0.065;
    const v = audio.spatial(pos, { gain: 1.8, wet: 0.35 });
    const n = c.createBufferSource(); n.buffer = audio.noise; n.loop = true;
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 3;
    lp.frequency.setValueAtTime(260, now); lp.frequency.exponentialRampToValueAtTime(3200, now + 0.25); lp.frequency.exponentialRampToValueAtTime(500, now + dur);
    const g = c.createGain(); g.gain.setValueAtTime(0.0001, now); g.gain.linearRampToValueAtTime(jailbreak ? 0.05 : 0.09, now + 0.08); g.gain.exponentialRampToValueAtTime(0.0005, now + dur);
    n.connect(lp); lp.connect(g); g.connect(v.input); n.start(now); n.stop(now + dur + 0.05);
    v.release(now + dur + 1.5);
    // gong: inharmonic partials with a slow bloom
    if (!jailbreak) for (const [mul, amp] of [[1, 0.06], [1.47, 0.04], [2.09, 0.03], [2.76, 0.02], [3.9, 0.012]] as const) {
      const o = c.createOscillator(), og = c.createGain();
      const g2 = harmony.note(3, 2);
      o.type = 'sine'; o.frequency.setValueAtTime(g2 * mul, now + 0.05); o.frequency.linearRampToValueAtTime(g2 * mul * 0.985, now + 2.5);
      og.gain.setValueAtTime(0.0001, now + 0.05); og.gain.linearRampToValueAtTime(amp, now + 0.18); og.gain.exponentialRampToValueAtTime(0.0004, now + 2.6);
      o.connect(og); og.connect(audio.musicBus); o.start(now + 0.05); o.stop(now + 2.7);
    }
    audio.log({ t: now, type: 'dragonBreath', pos, balls, jailbreak });
  }

  private lastEject = 0;
  /** One ball spat from the dragon's mouth: a short fiery chuff. */
  eject(pos: V3, index: number) {
    if (!this.ok()) return;
    const c = audio.ctx!, now = c.currentTime;
    if (now - this.lastEject < 0.04) return;
    this.lastEject = now;
    const v = audio.spatial(pos, { gain: 1.2, wet: 0.15 });
    const n = c.createBufferSource(); n.buffer = audio.noise;
    const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 1.6;
    bp.frequency.setValueAtTime(700 + (index % 5) * 140, now); bp.frequency.exponentialRampToValueAtTime(260, now + 0.12);
    const g = c.createGain(); g.gain.setValueAtTime(0.05, now); g.gain.exponentialRampToValueAtTime(0.0005, now + 0.14);
    n.connect(bp); bp.connect(g); g.connect(v.input); n.start(now, Math.random() * 1.5, 0.16);
    v.release(now + 0.3);
    audio.log({ t: now, type: 'eject', pos, index });
  }

  // ------------------------------------------------------------------ Bund clock-tower loop
  /** A ball rolling up the chrome wireform: rising rumble plus the tick of the clock's escapement. */
  loopRoll(pos: V3, dur: number) {
    if (!this.ok()) return;
    const c = audio.ctx!, now = c.currentTime;
    const v = audio.spatial(pos, { gain: 1.4, wet: 0.15 });
    const n = c.createBufferSource(); n.buffer = audio.noise; n.loop = true;
    const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 6;
    bp.frequency.setValueAtTime(500, now); bp.frequency.exponentialRampToValueAtTime(1900, now + dur);
    const g = c.createGain(); g.gain.setValueAtTime(0.0001, now); g.gain.linearRampToValueAtTime(0.05, now + 0.05); g.gain.exponentialRampToValueAtTime(0.002, now + dur);
    n.connect(bp); bp.connect(g); g.connect(v.input); n.start(now, Math.random()); n.stop(now + dur + 0.05);
    const ticks = 5;
    for (let k = 0; k < ticks; k++) {
      const t = now + (k / ticks) * dur;
      const o = c.createOscillator(), og = c.createGain();
      o.type = 'square'; o.frequency.value = k % 2 ? 2600 : 3100;
      og.gain.setValueAtTime(0.01, t); og.gain.exponentialRampToValueAtTime(0.0003, t + 0.015);
      o.connect(og); og.connect(v.input); o.start(t); o.stop(t + 0.02);
    }
    v.release(now + dur + 0.3);
    audio.log({ t: now, type: 'loopRoll', pos, dur });
  }

  /** Out of the loop: a tower-bell ding that climbs with the combo. */
  loopChime(pos: V3, hour: number, combo: number) {
    if (!this.ok()) return;
    const f = CHIME_SCALE[Math.min(CHIME_SCALE.length - 1, combo - 1)];
    const t = this.tone(pos, f, 0.9, 'sine', 0.06, null);
    this.tone(pos, f * 2.76, 0.4, 'sine', 0.02, null);
    this.tone(pos, f * 5.4, 0.18, 'sine', 0.01, null);
    audio.log({ t, type: 'loopChime', pos, f0: f, hour, combo });
  }

  /** Midnight on the Bund: three deep strikes of the great bell. */
  midnightBells(pos: V3) {
    if (!this.ok()) return;
    const c = audio.ctx!, now = c.currentTime;
    for (let k = 0; k < 3; k++) {
      const t0 = now + k * 0.55;
      for (const [mul, amp, dec] of [[1, 0.09, 2.6], [2, 0.05, 1.8], [2.4, 0.04, 1.4], [3, 0.03, 1.0], [4.2, 0.015, 0.6]] as const) {
        const o = c.createOscillator(), g = c.createGain();
        o.type = 'sine'; o.frequency.value = harmony.note(0, 3) * mul;
        g.gain.setValueAtTime(0.0001, t0); g.gain.linearRampToValueAtTime(amp, t0 + 0.01); g.gain.exponentialRampToValueAtTime(0.0003, t0 + dec);
        const v = audio.spatial(pos, { gain: 1.2, wet: 0.5 });
        o.connect(g); g.connect(v.input); o.start(t0); o.stop(t0 + dec + 0.05); v.release(t0 + dec + 0.6);
      }
    }
    audio.log({ t: now, type: 'midnightBells', pos });
  }

  museUnlock() {
    if (!this.ok()) return;
    [0, 2, 3, 5].forEach((deg, i) => this.tone(null, harmony.note(deg, 5), 0.18, 'sine', 0.07, null, i * 0.065));
    audio.log({ t: audio.now, type: 'museUnlock' });
  }

  // ------------------------------------------------------------------ turn stingers
  upbeatChimes() {
    if (!this.ok()) return;
    const c = audio.ctx!;
    const now = c.currentTime;
    [0, 2, 3, 5, 4, 6, 7, 8].forEach((idx, step, arr) => {
      const t = now + step * 0.088;
      const freq = CHIME_SCALE[idx % CHIME_SCALE.length];
      const o = c.createOscillator(), over = c.createOscillator(), g = c.createGain(), pan = c.createStereoPanner();
      o.type = 'sine'; over.type = 'triangle';
      o.frequency.setValueAtTime(freq, t); over.frequency.setValueAtTime(freq * 2.756, t);
      pan.pan.value = ((step / (arr.length - 1)) * 2 - 1) * 0.85;
      g.gain.setValueAtTime(0.001, t); g.gain.linearRampToValueAtTime(0.085, t + 0.006); g.gain.exponentialRampToValueAtTime(0.0006, t + 0.72);
      const og = c.createGain(); og.gain.value = 0.22;
      over.connect(og); og.connect(g); o.connect(g); g.connect(pan); pan.connect(audio.musicBus); pan.connect(audio.reverb);
      o.start(t); over.start(t); o.stop(t + 0.75); over.stop(t + 0.75);
    });
    audio.log({ t: now, type: 'upbeatChimes' });
  }

  downbeatStrings() {
    if (!this.ok()) return;
    const c = audio.ctx!;
    const now = c.currentTime;
    const bow = c.createOscillator(), bf = c.createBiquadFilter(), bg = c.createGain(), bp = c.createStereoPanner();
    bow.type = 'sawtooth';
    bow.frequency.setValueAtTime(harmony.note(1, 2), now); bow.frequency.linearRampToValueAtTime(harmony.note(0, 2), now + 1.35);
    const vib = c.createOscillator(), vg = c.createGain(); vib.frequency.value = 4.8; vg.gain.value = 1.2; vib.connect(vg); vg.connect(bow.frequency);
    bf.type = 'lowpass'; bf.frequency.setValueAtTime(240, now); bf.frequency.linearRampToValueAtTime(420, now + 0.45); bf.frequency.linearRampToValueAtTime(160, now + 1.5); bf.Q.value = 2.4;
    bg.gain.setValueAtTime(0.0001, now); bg.gain.linearRampToValueAtTime(0.15, now + 0.36); bg.gain.exponentialRampToValueAtTime(0.0008, now + 1.65);
    bp.pan.value = -0.35;
    bow.connect(bf); bf.connect(bg); bg.connect(bp); bp.connect(audio.musicBus); bp.connect(audio.reverb);
    bow.start(now); vib.start(now); bow.stop(now + 1.7); vib.stop(now + 1.7);
    [4, 3, 2, 0].forEach((deg, i) => {
      const t = now + 0.08 + i * 0.24;
      const f = harmony.note(deg, 3);
      const o = c.createOscillator(), pf = c.createBiquadFilter(), pg = c.createGain(), pp = c.createStereoPanner();
      o.type = 'sawtooth'; o.frequency.setValueAtTime(f, t); o.frequency.exponentialRampToValueAtTime(f * 0.985, t + 0.42);
      pf.type = 'lowpass'; pf.frequency.setValueAtTime(1600, t); pf.frequency.exponentialRampToValueAtTime(260, t + 0.38);
      pg.gain.setValueAtTime(0.001, t); pg.gain.linearRampToValueAtTime(0.09, t + 0.005); pg.gain.exponentialRampToValueAtTime(0.0008, t + 0.46);
      pp.pan.value = 0.55 - i * 0.32;
      o.connect(pf); pf.connect(pg); pg.connect(pp); pp.connect(audio.musicBus); pp.connect(audio.reverb);
      o.start(t); o.stop(t + 0.5);
    });
    audio.log({ t: now, type: 'downbeatStrings' });
  }

  // ------------------------------------------------------------------ fireworks
  /** Jet roar + shrieking-bomb whistle that follows a rising shell in 3D, with Doppler. */
  flare(p: V3): { update(p: V3, v: V3): void; stop(): void } | null {
    if (!this.ok() || this.activeFlares >= 4) return null;
    this.activeFlares++;
    const c = audio.ctx!;
    const now = c.currentTime;
    const v = audio.spatial(p, { gain: 2.2 });
    const mg = c.createGain();
    mg.gain.setValueAtTime(0.001, now); mg.gain.linearRampToValueAtTime(0.085, now + 0.04);
    mg.connect(v.input);
    const jet = c.createBufferSource(); jet.buffer = audio.noise; jet.loop = true;
    const jf = c.createBiquadFilter(); jf.type = 'bandpass'; jf.frequency.value = 900; jf.Q.value = 2.2;
    const jg = c.createGain(); jg.gain.value = 0.72;
    jet.connect(jf); jf.connect(jg); jg.connect(mg); jet.start(now, Math.random());
    const sh = c.createOscillator(); sh.type = 'sawtooth';
    const base = 1150 + Math.random() * 650;
    sh.frequency.setValueAtTime(base, now);
    const sf = c.createBiquadFilter(); sf.type = 'bandpass'; sf.frequency.value = base * 1.15; sf.Q.value = 5.5;
    const sg = c.createGain(); sg.gain.value = 0.24;
    sh.connect(sf); sf.connect(sg); sg.connect(mg); sh.start(now);
    audio.log({ t: now, type: 'flare', pos: p, f0: base });
    let stopped = false;
    const C = 9; // exaggerated "speed of sound" (m/s) so table-scale motion gives audible Doppler
    return {
      update: (pos: V3, vel: V3) => {
        if (stopped || !audio.ctx) return;
        const t = audio.ctx.currentTime;
        v.setPosition(pos);
        const L = audio.listener.pos;
        const d: V3 = [L[0] - pos[0], L[1] - pos[1], L[2] - pos[2]];
        const dl = Math.hypot(d[0], d[1], d[2]) || 1;
        const vr = (vel[0] * d[0] + vel[1] * d[1] + vel[2] * d[2]) / dl; // + = approaching
        const dop = Math.max(0.7, Math.min(1.45, C / Math.max(1, C - vr)));
        sh.frequency.setTargetAtTime(base * dop, t, 0.03);
        sf.frequency.setTargetAtTime(base * dop * 1.1, t, 0.03);
        jf.frequency.setTargetAtTime(700 * dop + 300, t, 0.03);
      },
      stop: () => {
        if (stopped || !audio.ctx) return;
        stopped = true;
        this.activeFlares = Math.max(0, this.activeFlares - 1);
        const t = audio.ctx.currentTime;
        try {
          mg.gain.cancelScheduledValues(t); mg.gain.setTargetAtTime(0.0001, t, 0.025);
          jet.stop(t + 0.1); sh.stop(t + 0.1);
        } catch {}
        v.release(t + 0.2);
      },
    };
  }

  explosion(p: V3, stage: 1 | 2 | 3, tier: number) {
    if (!this.ok()) return;
    const c = audio.ctx!;
    const now = c.currentTime;
    if (stage === 3) { this.crackle(p); return; }
    const slot = this.claim(now, now, now + 0.3, true);
    const v = audio.spatial(p, { gain: 2.4, wet: 0.3, important: stage === 1 });
    if (slot) slot.stop = Sfx.stopper(v);
    if (stage === 1) {
      const boom = c.createOscillator(), bg = c.createGain();
      boom.type = 'sine';
      boom.frequency.setValueAtTime(118 + tier * 6, now); boom.frequency.exponentialRampToValueAtTime(32, now + 0.24);
      bg.gain.setValueAtTime(Math.min(0.24, 0.11 + tier * 0.02), now); bg.gain.exponentialRampToValueAtTime(0.0008, now + 0.26);
      boom.connect(bg); bg.connect(v.input); boom.start(now); boom.stop(now + 0.28);
      const n = c.createBufferSource(); n.buffer = audio.noise;
      const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 650 + tier * 150; bp.Q.value = 0.85;
      const ng = c.createGain(); ng.gain.setValueAtTime(Math.min(0.22, 0.09 + tier * 0.02), now); ng.gain.exponentialRampToValueAtTime(0.0008, now + 0.22);
      n.connect(bp); bp.connect(ng); ng.connect(v.input); n.start(now, Math.random() * 1.1, 0.25);
    } else if (stage === 2) {
      const n = c.createBufferSource(); n.buffer = audio.noise;
      const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1450 + Math.random() * 600; bp.Q.value = 1.6;
      const ng = c.createGain(); ng.gain.setValueAtTime(0.11, now); ng.gain.exponentialRampToValueAtTime(0.0008, now + 0.14);
      n.connect(bp); bp.connect(ng); ng.connect(v.input); n.start(now, Math.random() * 1.1, 0.16);
    }
    v.release(now + 0.4);
    audio.log({ t: now, type: `explosion${stage}`, pos: p, tier });
  }

  /** The crackle after a burst: four bright pops scattered around it, pooled like any strike. */
  private crackle(p: V3) {
    const c = audio.ctx!, now = c.currentTime;
    for (let k = 0; k < 4; k++) {
      const d = k * 0.032 + Math.random() * 0.025;
      const sp: V3 = [p[0] + (Math.random() - 0.5) * 0.3, p[1] + (Math.random() - 0.5) * 0.2, p[2] + (Math.random() - 0.5) * 0.3];
      const slot = this.claim(now, now + d, now + d + 0.06, false);
      if (!slot) { this.hail(sp, 0.05, 2.4, 0.3); continue; }
      const pv = audio.spatial(sp, { gain: 2.0 });
      slot.stop = Sfx.stopper(pv);
      const n = c.createBufferSource(); n.buffer = audio.noise;
      const hp = c.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 2800 + Math.random() * 1800;
      const pg = c.createGain(); pg.gain.setValueAtTime(0.065, now + d); pg.gain.exponentialRampToValueAtTime(0.0006, now + d + 0.045);
      n.connect(hp); hp.connect(pg); pg.connect(pv.input); n.start(now + d, Math.random() * 1.2, 0.055);
      pv.release(now + d + 0.1);
    }
    audio.log({ t: now, type: 'explosion3', pos: p });
  }

  // ------------------------------------------------------------------ home rush / return
  private lastWhoosh = 0;
  /** A ball with nothing left to hit opens the throttle and dives for home. */
  rushWhoosh(pos: V3) {
    if (!this.ok()) return;
    const c = audio.ctx!, now = c.currentTime;
    if (now - this.lastWhoosh < 0.07) return;
    this.lastWhoosh = now;
    const slot = this.claim(now, now, now + 0.32, false);
    if (!slot) return;
    const v = audio.spatial(pos, { gain: 1.5, wet: 0.12 });
    slot.stop = Sfx.stopper(v);
    const n = c.createBufferSource(); n.buffer = audio.noise;
    const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 2.4;
    bp.frequency.setValueAtTime(420, now); bp.frequency.exponentialRampToValueAtTime(2400, now + 0.24);
    const g = c.createGain(); g.gain.setValueAtTime(0.0001, now); g.gain.linearRampToValueAtTime(0.045, now + 0.06); g.gain.exponentialRampToValueAtTime(0.0006, now + 0.3);
    n.connect(bp); bp.connect(g); g.connect(v.input); n.start(now, Math.random() * 1.2, 0.32);
    v.release(now + 0.45);
    audio.log({ t: now, type: 'rush', pos });
  }

  private lastClack = 0;
  /** Steel ball clacking into the launcher trough. */
  homeClack(pos: V3) {
    if (!this.ok()) return;
    const c = audio.ctx!, now = c.currentTime;
    if (now - this.lastClack < 0.03) return;
    this.lastClack = now;
    const slot = this.claim(now, now, now + 0.08, false);
    if (!slot) { this.hail(pos, 0.03, 2.4, 0.5); return; }
    const v = audio.spatial(pos, { gain: 1.4, wet: 0.08 });
    slot.stop = Sfx.stopper(v);
    const f0 = 2100 + Math.random() * 500;
    for (const [mul, amp] of [[1, 0.03], [1.73, 0.018], [2.91, 0.01]] as const) {
      const o = c.createOscillator(), g = c.createGain();
      o.type = 'sine'; o.frequency.value = f0 * mul;
      g.gain.setValueAtTime(amp, now); g.gain.exponentialRampToValueAtTime(0.0004, now + 0.05 / mul + 0.02);
      o.connect(g); g.connect(v.input); o.start(now); o.stop(now + 0.1);
    }
    v.release(now + 0.2);
    audio.log({ t: now, type: 'clack', pos, f0 });
  }

  // ------------------------------------------------------------------ ambient score (non-spatial)
  startAmbient() {
    if (this.ambientStarted || !audio.ctx) return;
    this.ambientStarted = true;
    const c = audio.ctx;
    const amb = c.createGain(); amb.gain.value = 0.16; amb.connect(audio.musicBus);
    this.zenGain = c.createGain(); this.zenGain.gain.value = 0.42;
    const zf = c.createBiquadFilter(); zf.type = 'lowpass'; zf.frequency.value = 680;
    this.zenGain.connect(zf); zf.connect(amb); zf.connect(audio.reverb);
    [73.42, 110.0, 185.0, 220.0].forEach((f, idx) => {
      const o = c.createOscillator(), g = c.createGain(), pan = c.createStereoPanner();
      o.type = idx < 2 ? 'sine' : 'triangle'; o.frequency.value = f;
      g.gain.value = idx === 0 ? 0.28 : idx === 1 ? 0.18 : 0.08;
      pan.pan.value = idx % 2 === 0 ? -0.55 : 0.55;
      const lfo = c.createOscillator(), lg = c.createGain();
      lfo.frequency.value = 0.08 + idx * 0.03; lg.gain.value = g.gain.value * 0.32;
      lfo.connect(lg); lg.connect(g.gain);
      o.connect(g); g.connect(pan); pan.connect(this.zenGain); o.start(); lfo.start();
    });
    this.tensionGain = c.createGain(); this.tensionGain.gain.value = 0.0001;
    this.tensionFilter = c.createBiquadFilter(); this.tensionFilter.type = 'lowpass'; this.tensionFilter.frequency.value = 180;
    this.tensionGain.connect(this.tensionFilter); this.tensionFilter.connect(amb);
    [46.25, 65.41, 98.0, 138.59].forEach((f, idx) => {
      const o = c.createOscillator(), g = c.createGain(), pan = c.createStereoPanner();
      o.type = idx === 0 ? 'sine' : 'sawtooth'; o.frequency.value = f;
      g.gain.value = idx === 0 ? 0.42 : 0.11;
      pan.pan.value = idx % 2 === 0 ? -0.75 : 0.75;
      const b = c.createOscillator(), bg = c.createGain();
      b.frequency.value = 0.22 + idx * 0.09; bg.gain.value = idx === 0 ? 0.6 : 1.8;
      b.connect(bg); bg.connect(o.frequency);
      o.connect(g); g.connect(pan); pan.connect(this.tensionGain); o.start(); b.start();
    });
  }

  updateAmbient(dt: number, aiming: boolean, tension: number) {
    if (!this.ambientStarted || !this.ok()) return;
    const now = audio.ctx!.currentTime;
    this.zenGain.gain.setTargetAtTime(aiming ? 0.58 : 0.16, now, 0.35);
    this.tensionGain.gain.setTargetAtTime(Math.max(0.0001, tension * (aiming ? 0.64 : 0.28)), now, 0.4);
    this.tensionFilter.frequency.setTargetAtTime(160 + tension * 440, now, 0.4);
    if (!aiming) return;
    this.zenBellTimer -= dt;
    if (this.zenBellTimer <= 0) { this.zenBellTimer = 2.4 + Math.random() * 2.2; this.zenShimmer(tension); }
    this.guzhengTimer -= dt;
    if (this.guzhengTimer <= 0) {
      this.guzhengTimer = this.guzhengStep % 4 === 3 ? 0.68 + Math.random() * 0.22 : 0.34 + Math.random() * 0.09;
      this.guzheng(this.guzhengStep++, tension);
    }
    this.diziTimer -= dt;
    if (this.diziTimer <= 0) { this.diziTimer = 4.2 + Math.random() * 3.4; this.dizi(tension); }
  }

  private guzheng(step: number, tension: number) {
    const c = audio.ctx!;
    const now = c.currentTime;
    const serene = [293.66, 329.63, 369.99, 440.0, 493.88, 587.33, 659.25, 739.99, 880.0];
    const tense = [293.66, 311.13, 349.23, 440.0, 466.16, 587.33, 622.25, 698.46, 880.0];
    const pool = tension > 0.62 ? tense : serene;
    const pattern = [0, 2, 3, 5, 4, 3, 2, 6, 5, 3, 1, 4, 5, 7, 6, 3];
    const freq = pool[pattern[step % pattern.length]];
    const o = c.createOscillator(), h = c.createOscillator(), f = c.createBiquadFilter(), g = c.createGain(), pan = c.createStereoPanner();
    o.type = 'sawtooth'; h.type = 'triangle';
    o.frequency.setValueAtTime(freq, now); h.frequency.setValueAtTime(freq * 2, now);
    f.type = 'lowpass'; f.frequency.setValueAtTime(2400 - tension * 600, now); f.frequency.exponentialRampToValueAtTime(340, now + 0.95); f.Q.value = 1.6;
    g.gain.setValueAtTime(0.0008, now); g.gain.linearRampToValueAtTime(0.052, now + 0.008); g.gain.exponentialRampToValueAtTime(0.0006, now + 1.25);
    const hg = c.createGain(); hg.gain.value = 0.25;
    h.connect(hg); hg.connect(f); o.connect(f); f.connect(g);
    pan.pan.value = Math.sin(step * 0.85) * 0.78;
    g.connect(pan); pan.connect(audio.musicBus); pan.connect(audio.reverb);
    o.start(now); h.start(now); o.stop(now + 1.3); h.stop(now + 1.3);
  }

  private dizi(tension: number) {
    const c = audio.ctx!;
    const now = c.currentTime;
    const notes = tension > 0.62 ? [587.33, 698.46, 622.25, 523.25] : [587.33, 739.99, 880.0, 659.25, 587.33];
    const n1 = notes[Math.floor(Math.random() * notes.length)], n2 = notes[Math.floor(Math.random() * notes.length)];
    const dur = 1.9 + Math.random() * 0.9;
    const o = c.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(n1, now); o.frequency.exponentialRampToValueAtTime(n2, now + dur * 0.55);
    const vib = c.createOscillator(), vg = c.createGain(); vib.frequency.value = 5.4; vg.gain.value = 6.5; vib.connect(vg); vg.connect(o.frequency);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, now); g.gain.linearRampToValueAtTime(0.036, now + 0.35); g.gain.setValueAtTime(0.032, now + dur * 0.65); g.gain.exponentialRampToValueAtTime(0.0005, now + dur);
    const pan = c.createStereoPanner(); pan.pan.value = (Math.random() * 2 - 1) * 0.72;
    o.connect(g); g.connect(pan); pan.connect(audio.musicBus); pan.connect(audio.reverb);
    const b = c.createBufferSource(); b.buffer = audio.noise;
    const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = n1 * 2.1; bp.Q.value = 6;
    const bg = c.createGain(); bg.gain.setValueAtTime(0.0001, now); bg.gain.linearRampToValueAtTime(0.012, now + 0.35); bg.gain.exponentialRampToValueAtTime(0.0004, now + dur);
    b.connect(bp); bp.connect(bg); bg.connect(pan); b.start(now, Math.random() * 0.8, dur + 0.05);
    o.start(now); vib.start(now); o.stop(now + dur + 0.05); vib.stop(now + dur + 0.05);
  }

  private zenShimmer(tension: number) {
    const c = audio.ctx!;
    const now = c.currentTime;
    const notes = tension > 0.65 ? [293.66, 311.13, 440.0, 466.16] : [440.0, 523.25, 587.33, 659.25, 880.0];
    const freq = notes[Math.floor(Math.random() * notes.length)];
    const o = c.createOscillator(), g = c.createGain(), pan = c.createStereoPanner();
    o.type = 'sine'; o.frequency.setValueAtTime(freq, now);
    pan.pan.value = (Math.random() * 2 - 1) * 0.85;
    g.gain.setValueAtTime(0.0001, now); g.gain.linearRampToValueAtTime(0.032, now + 0.14); g.gain.exponentialRampToValueAtTime(0.0001, now + 2.4);
    o.connect(g); g.connect(pan); pan.connect(audio.reverb); pan.connect(audio.musicBus);
    o.start(now); o.stop(now + 2.5);
  }

  // ------------------------------------------------------------------ WWII squadron drone
  startSquadron() {
    if (this.squadron || !audio.ctx) return;
    const c = audio.ctx;
    const voice = audio.spatial([0, 0.1, -0.7], { gain: 2.2, wet: 0.24 });
    const master = c.createGain(); master.gain.value = 0.0001;
    const filter = c.createBiquadFilter(); filter.type = 'lowpass'; filter.frequency.value = 950; filter.Q.value = 1.1;
    const chopGain = c.createGain(); chopGain.gain.value = 0.78;
    const chop = c.createOscillator(); chop.type = 'sine'; chop.frequency.value = 17.5;
    const chopDepth = c.createGain(); chopDepth.gain.value = 0.24;
    chop.connect(chopDepth); chopDepth.connect(chopGain.gain); chop.start();
    chopGain.connect(filter); filter.connect(master); master.connect(voice.input);
    const engines = [54.5, 67.8, 82.4, 103.5].map((baseF, idx) => {
      const osc = c.createOscillator(), g = c.createGain();
      osc.type = idx % 2 === 0 ? 'sawtooth' : 'triangle'; osc.frequency.value = baseF;
      g.gain.value = idx < 2 ? 0.26 : 0.16;
      const drift = c.createOscillator(), dg = c.createGain();
      drift.frequency.value = 0.35 + idx * 0.19; dg.gain.value = 1.4 + idx * 0.5;
      drift.connect(dg); dg.connect(osc.frequency);
      osc.connect(g); g.connect(chopGain); osc.start(); drift.start();
      return { osc, baseF };
    });
    const wash = c.createBufferSource(); wash.buffer = audio.noise; wash.loop = true;
    const wbp = c.createBiquadFilter(); wbp.type = 'bandpass'; wbp.frequency.value = 340; wbp.Q.value = 1.3;
    const wg = c.createGain(); wg.gain.value = 0.22;
    wash.connect(wbp); wbp.connect(wg); wg.connect(chopGain); wash.start();
    this.squadron = { voice, master, filter, engines, chop };
  }

  /** Squadron mix level (debug tests set 0 to isolate impacts). */
  squadronLevel = 1;
  private squadronLogT = 0;
  updateSquadron(dt: number, s: SquadronInput) {
    const q = this.squadron;
    if (!q || !this.ok()) return;
    const now = audio.ctx!.currentTime;
    if (s.count === 0 || !s.shooting) { q.master.gain.setTargetAtTime(0.0001, now, 0.14); return; }
    const size = Math.min(1, Math.log1p(s.count) / Math.log1p(28));
    const gain = (0.045 + size * 0.145) * this.squadronLevel;
    q.master.gain.setTargetAtTime(Math.max(0.0001, gain), now, 0.07);
    q.voice.setPosition(s.centroid);
    // Doppler from the formation's radial velocity toward the listener (exaggerated sound speed)
    const L = audio.listener.pos;
    const d = [L[0] - s.centroid[0], L[1] - s.centroid[1], L[2] - s.centroid[2]];
    const dl = Math.hypot(d[0], d[1], d[2]) || 1;
    const vr = (s.velocity[0] * d[0] + s.velocity[1] * d[1] + s.velocity[2] * d[2]) / dl;
    const doppler = 1 + Math.max(-0.12, Math.min(0.16, vr / 9));
    const rpm = (0.94 + (s.avgBoost - 1) * 0.65) * doppler;
    for (const e of q.engines) e.osc.frequency.setTargetAtTime(e.baseF * rpm, now, 0.06);
    const g = audio.geometry(s.centroid);
    q.filter.frequency.setTargetAtTime(420 + Math.max(0, 1.6 - g.dist) * 900 + (s.avgBoost - 1) * 550, now, 0.06);
    q.chop.frequency.setTargetAtTime(14 + size * 7 + (s.avgBoost - 1) * 10, now, 0.07);
    this.squadronLogT -= dt;
    if (this.squadronLogT <= 0) {
      this.squadronLogT = 0.1;
      audio.log({ t: now, type: 'squadron', pos: s.centroid, count: s.count, gain, f0: q.engines[0].baseF * rpm, doppler });
    }
  }
}

export const sfx = new Sfx();
