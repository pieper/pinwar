// Core Web Audio engine: one AudioContext, HRTF spatialization with the listener locked to the
// render camera, a palace-hall reverb, a digital output tap for verification, and an event log
// recording *what* was played *where* (so recordings can be checked against intent).

import tapUrl from './worklets/tap-worklet.js?url';
import { encodeWavFloat32, bytesToBase64 } from './wav';

export type V3 = [number, number, number];

export interface AudioEventRecord {
  t: number;          // AudioContext time (s) the sound starts
  type: string;
  pos?: V3;           // true world position (m)
  az?: number;        // azimuth in listener frame, degrees, + = right
  el?: number;        // elevation, degrees, + = up
  dist?: number;      // metres
  gain?: number;
  f0?: number;        // fundamental (Hz) where meaningful
  [k: string]: unknown;
}

export interface SpatialVoice {
  input: GainNode;
  panner: PannerNode;
  out: GainNode;
  setPosition(p: V3): void;
  release(atTime: number, marginMs?: number): void;
}

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: V3): V3 => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

export class AudioEngine {
  ctx: AudioContext | null = null;
  master!: GainNode;
  compressor!: DynamicsCompressorNode;
  reverb!: ConvolverNode;
  reverbReturn!: GainNode;
  musicBus!: GainNode;
  /** 3D voices (HRTF panner chains) alive now: the main cost on the audio thread. */
  liveVoices = 0;
  /** HRTF panners alive now, and the most allowed: past the cap, voices pan equal-power (cheaper). */
  liveHrtf = 0;
  get hrtfCap() { return Math.max(6, Math.round((this.tier === 'phone' ? 20 : 40) * this.load)); }
  /** 'phone' starts with smaller voice budgets (set by the game from the GPU tier). */
  tier: 'desktop' | 'phone' = 'desktop';
  /**
   * Load governor, 0.2..1: scales the HRTF cap and the impact pool. It drops when the browser reports
   * output underruns (Chrome's AudioContext.playbackStats) and climbs back after a calm spell, so a
   * slower device trades HRTF detail and separate voices for continuous sound.
   */
  load = 1;
  underruns = 0;
  private lastUnderruns = -1;
  private calm = 0;
  private healthTimer = 0;
  noise!: AudioBuffer;
  tap: AudioWorkletNode | null = null;
  enabled = true;
  masterLevel = 0.9;
  /** Lateral exaggeration of source positions in the listener frame (headphone "wide stereo"). */
  lateralExaggeration = 2.0;
  /** Extra interaural level difference layered on the HRTF (0 = pure HRTF). */
  ildBoost = 0.45;
  listener = { pos: [0, 0.6, 0.4] as V3, fwd: [0, -0.6, -0.8] as V3, up: [0, 0.8, -0.6] as V3 };
  events: AudioEventRecord[] = [];
  private starting: Promise<void> | null = null;
  private onStartCbs: Array<() => void> = [];

  get running() { return !!this.ctx && this.ctx.state === 'running'; }
  get now() { return this.ctx ? this.ctx.currentTime : 0; }

  onStart(cb: () => void) { this.onStartCbs.push(cb); if (this.ctx) cb(); }

  /** Idempotent. On iOS this must first be called inside a user gesture. */
  start(): Promise<void> {
    if (this.ctx) {
      if (this.ctx.state !== 'running') this.ctx.resume().catch(() => {});
      return this.starting ?? Promise.resolve();
    }
    // iOS: play even with the ring/silent switch on.
    const nav = navigator as any;
    if (nav.audioSession) { try { nav.audioSession.type = 'playback'; } catch {} }

    const c = new AudioContext({ latencyHint: 'interactive' });
    this.ctx = c;
    c.resume().catch(() => {});

    this.compressor = c.createDynamicsCompressor();
    this.compressor.threshold.value = -14;
    this.compressor.knee.value = 18;
    this.compressor.ratio.value = 6;
    this.compressor.attack.value = 0.003;
    this.compressor.release.value = 0.14;

    this.master = c.createGain();
    this.master.gain.value = this.enabled ? this.masterLevel : 0.0001;
    this.master.connect(this.compressor);
    this.compressor.connect(c.destination);

    this.musicBus = c.createGain();
    this.musicBus.gain.value = 1;
    this.musicBus.connect(this.master);

    // Procedural palace-hall impulse response (~1.6 s, slightly decorrelated L/R).
    const irLen = Math.floor(c.sampleRate * 1.6);
    const ir = c.createBuffer(2, irLen, c.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = ir.getChannelData(ch);
      for (let i = 0; i < irLen; i++) {
        const t = i / irLen;
        const early = i < c.sampleRate * 0.06 && Math.random() < 0.004 ? (Math.random() * 2 - 1) * 0.9 : 0;
        d[i] = (Math.random() * 2 - 1) * Math.pow(1 - t, 3.1) * 0.42 + early;
      }
    }
    this.reverb = c.createConvolver();
    this.reverb.buffer = ir;
    this.reverbReturn = c.createGain();
    this.reverbReturn.gain.value = 0.36;
    this.reverb.connect(this.reverbReturn);
    this.reverbReturn.connect(this.master);

    const nLen = Math.floor(c.sampleRate * 2);
    this.noise = c.createBuffer(1, nLen, c.sampleRate);
    const nd = this.noise.getChannelData(0);
    for (let i = 0; i < nLen; i++) nd[i] = Math.random() * 2 - 1;

    this.applyListener();

    this.starting = (async () => {
      try {
        await c.audioWorklet.addModule(tapUrl);
        const tap = new AudioWorkletNode(c, 'pw-tap', {
          numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2],
          channelCount: 2, channelCountMode: 'explicit',
        });
        this.compressor.connect(tap);
        tap.connect(c.destination); // outputs silence; keeps the node pulled
        this.tap = tap;
      } catch (e) {
        console.warn('audio tap unavailable', e);
      }
      for (const cb of this.onStartCbs) cb();
    })();
    return this.starting;
  }

  setEnabled(on: boolean) {
    this.enabled = on;
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.master.gain.cancelScheduledValues(t);
    this.master.gain.setTargetAtTime(on ? this.masterLevel : 0.0001, t, 0.05);
  }

  private applied = { pos: [NaN, 0, 0] as V3, fwd: [0, 0, -1] as V3, up: [0, 1, 0] as V3 };
  /**
   * Called every frame from the render camera. The AudioListener itself moves only when the camera has
   * moved enough to hear (4 mm, or 0.4 degrees): every listener change makes every panner recompute its
   * direction and cross-fade its filters, which doubles the cost of all HRTF voices (measured offline:
   * 60 static voices, 4.4% of real time -> 9.9% with a per-frame listener update).
   */
  setListener(pos: V3, fwd: V3, up: V3) {
    this.listener = { pos, fwd: norm(fwd), up: norm(up) };
    const a = this.applied, L = this.listener;
    const cosTol = 0.99997; // cos(0.44 deg)
    if (Math.hypot(L.pos[0] - a.pos[0], L.pos[1] - a.pos[1], L.pos[2] - a.pos[2]) > 0.004 || !(dot(L.fwd, a.fwd) > cosTol) || !(dot(L.up, a.up) > cosTol)) {
      this.applied = { pos: [...L.pos] as V3, fwd: [...L.fwd] as V3, up: [...L.up] as V3 };
      this.applyListener();
      this.listenerMoves++;
    }
  }
  listenerMoves = 0;

  private applyListener() {
    const c = this.ctx;
    if (!c) return;
    const L = c.listener;
    const { pos, fwd, up } = this.listener;
    if (L.positionX) {
      const t = c.currentTime;
      L.positionX.setValueAtTime(pos[0], t); L.positionY.setValueAtTime(pos[1], t); L.positionZ.setValueAtTime(pos[2], t);
      L.forwardX.setValueAtTime(fwd[0], t); L.forwardY.setValueAtTime(fwd[1], t); L.forwardZ.setValueAtTime(fwd[2], t);
      L.upX.setValueAtTime(up[0], t); L.upY.setValueAtTime(up[1], t); L.upZ.setValueAtTime(up[2], t);
    } else {
      (L as any).setPosition(...pos);
      (L as any).setOrientation(...fwd, ...up);
    }
  }

  /** Listener-frame coordinates of a world point: x = right, y = up, z = forward. */
  toListener(p: V3): V3 {
    const { pos, fwd, up } = this.listener;
    const right = norm(cross(fwd, up));
    const trueUp = cross(right, fwd);
    const d = sub(p, pos);
    return [dot(d, right), dot(d, trueUp), dot(d, fwd)];
  }

  /** Azimuth/elevation/distance of a world point relative to the listener (true geometry). */
  geometry(p: V3) {
    const [x, y, z] = this.toListener(p);
    const dist = Math.hypot(x, y, z);
    return {
      az: (Math.atan2(x, z) * 180) / Math.PI,
      el: (Math.atan2(y, Math.hypot(x, z)) * 180) / Math.PI,
      dist,
    };
  }

  /**
   * Fit the "sound stage": choose lateralExaggeration so a point halfWidth to the side of `center`
   * (in the listener's right direction) is heard at targetDeg azimuth. The table is ~±12 deg wide
   * from the player camera; mapping it to ~±55 deg gives the wide, physical placement we want.
   */
  fitStage(center: V3, halfWidth: number, targetDeg = 55) {
    const [, , z] = this.toListener(center);
    const depth = Math.max(0.2, Math.abs(z));
    const k = (Math.tan((targetDeg * Math.PI) / 180) * depth) / Math.max(0.05, halfWidth);
    this.lateralExaggeration = Math.max(1, Math.min(10, k));
    return this.lateralExaggeration;
  }

  /** Perceived geometry: the azimuth the listener is meant to hear (after exaggeration). */
  geometryEx(p: V3) { return this.geometry(this.exaggerate(p)); }

  /** World position fed to the PannerNode: lateral offset scaled by lateralExaggeration. */
  exaggerate(p: V3): V3 {
    const k = this.lateralExaggeration;
    if (k === 1) return p;
    const { pos, fwd, up } = this.listener;
    const right = norm(cross(fwd, up));
    const d = sub(p, pos);
    const lat = dot(d, right) * (k - 1);
    return [p[0] + right[0] * lat, p[1] + right[1] * lat, p[2] + right[2] * lat];
  }

  /**
   * Create a one-shot or tracked spatial voice. Distance drives level (inverse model), air
   * absorption (lowpass) and reverb send, so far = darker and wetter, near = crisp and dry.
   */
  /** Per frame: watch for output underruns and steer `load`. */
  health(dt: number) {
    const ps = (this.ctx as any)?.playbackStats;
    if (!ps) return;
    this.healthTimer += dt;
    if (this.healthTimer < 0.25) return;
    this.healthTimer = 0;
    const u = ps.underrunEvents as number;
    if (this.lastUnderruns < 0) { this.lastUnderruns = u; return; }
    const fresh = u - this.lastUnderruns;
    this.lastUnderruns = u;
    if (fresh > 0) {
      this.underruns += fresh;
      this.load = Math.max(0.2, this.load * 0.7);
      this.calm = 0;
    } else if ((this.calm += 0.25) >= 3 && this.load < 1) {
      this.load = Math.min(1, this.load + 0.05);
      this.calm = 2;
    }
  }

  spatial(pos: V3, opts: { refDistance?: number; rolloff?: number; wet?: number; gain?: number; important?: boolean } = {}): SpatialVoice {
    const c = this.ctx!;
    this.liveVoices++;
    const input = c.createGain();
    const air = c.createBiquadFilter();
    air.type = 'lowpass';
    const panner = c.createPanner();
    const hrtf = this.liveHrtf < this.hrtfCap || (!!opts.important && this.liveHrtf < this.hrtfCap * 1.5);
    if (hrtf) this.liveHrtf++;
    panner.panningModel = hrtf ? 'HRTF' : 'equalpower';
    panner.distanceModel = 'inverse';
    panner.refDistance = opts.refDistance ?? 0.6;
    panner.rolloffFactor = opts.rolloff ?? 1.0;
    panner.maxDistance = 100;
    const out = c.createGain();
    out.gain.value = opts.gain ?? 2.0; // compensates inverse-distance loss at ~1-2 m listening distance
    const boost = c.createStereoPanner();
    const wet = c.createGain();
    input.connect(air);
    air.connect(panner);
    panner.connect(boost);
    boost.connect(out);
    out.connect(this.master);
    air.connect(wet);
    wet.connect(this.reverb);

    const self = this;
    // Moving voices set plain values once a frame rather than scheduling smoothing: any automation on
    // these params forces per-sample processing, which doubled the cost of a moving voice (measured
    // offline: 30 moving HRTF voices, 12.4% of real time with setTargetAtTime -> 6.0% with .value).
    // The HRTF panner cross-fades its filters itself, so the steps are inaudible.
    const setPosition = (p: V3) => {
      const e = self.exaggerate(p);
      if (panner.positionX) { panner.positionX.value = e[0]; panner.positionY.value = e[1]; panner.positionZ.value = e[2]; }
      else (panner as any).setPosition(...e);
      const g = self.geometry(p);
      const ge = self.geometryEx(p);
      boost.pan.value = Math.max(-1, Math.min(1, Math.sin((ge.az * Math.PI) / 180) * self.ildBoost));
      air.frequency.value = Math.max(1800, 18000 / (1 + g.dist * 0.9));
      wet.gain.value = Math.min(0.7, (opts.wet ?? 0.18) + g.dist * 0.16);
    };
    // Initial placement without smoothing.
    {
      const e = this.exaggerate(pos);
      if (panner.positionX) { panner.positionX.value = e[0]; panner.positionY.value = e[1]; panner.positionZ.value = e[2]; }
      else (panner as any).setPosition(...e);
      const g = this.geometry(pos);
      boost.pan.value = Math.max(-1, Math.min(1, Math.sin((this.geometryEx(pos).az * Math.PI) / 180) * this.ildBoost));
      air.frequency.value = Math.max(1800, 18000 / (1 + g.dist * 0.9));
      wet.gain.value = Math.min(0.7, (opts.wet ?? 0.18) + g.dist * 0.16);
    }
    let done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      if (done) return;
      done = true;
      self.liveVoices--;
      if (hrtf) self.liveHrtf--;
      try { input.disconnect(); air.disconnect(); panner.disconnect(); boost.disconnect(); wet.disconnect(); out.disconnect(); } catch {}
    };
    return {
      input, panner, out, setPosition,
      // Disconnect once the tail has played out. A later call with an earlier time (a voice stolen
      // for a new hit) moves the disconnect forward; the counts drop exactly once.
      // `marginMs` covers the panner's own tail (a few ms of HRTF delay).
      release(at: number, marginMs = 60) {
        if (done) return;
        clearTimeout(timer);
        timer = setTimeout(finish, Math.max(0, (at - c.currentTime) * 1000) + marginMs);
      },
    };
  }

  log(ev: AudioEventRecord) {
    if (ev.pos) Object.assign(ev, this.geometry(ev.pos), { azEx: this.geometryEx(ev.pos).az });
    this.events.push(ev);
    if (this.events.length > 6000) this.events.splice(0, this.events.length - 6000);
  }

  /** Debug: a sine burst at a listener-relative position (x right, y up, z forward; metres). */
  testTone(rel: V3 = [-1, 0, 0.3], freq = 440, dur = 0.8) {
    const c = this.ctx;
    if (!c) return null;
    const { pos, fwd, up } = this.listener;
    const right = norm(cross(fwd, up));
    const tu = cross(right, fwd);
    const world: V3 = [0, 1, 2].map((i) => pos[i] + right[i] * rel[0] + tu[i] * rel[1] + fwd[i] * rel[2]) as V3;
    const v = this.spatial(world);
    const o = c.createOscillator();
    o.frequency.value = freq;
    const g = c.createGain();
    const t = c.currentTime + 0.02;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.5, t + 0.02);
    g.gain.setValueAtTime(0.5, t + dur - 0.05);
    g.gain.linearRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(v.input);
    o.start(t); o.stop(t + dur + 0.05);
    v.release(t + dur + 0.1);
    this.log({ t, type: 'testTone', pos: world, f0: freq, gain: 0.5, dur });
    return { world, ...this.geometry(world) };
  }

  private ballast: AudioWorkletNode | null = null;
  /** Debug: burn `fraction` of every render quantum on the audio thread, to imitate a slower device. */
  setBallast(fraction: number) {
    const c = this.ctx;
    if (!c || !this.tap) throw new Error('audio not started');
    if (!this.ballast) {
      this.ballast = new AudioWorkletNode(c, 'pw-ballast', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1] });
      const mute = c.createGain(); mute.gain.value = 0;
      this.ballast.connect(mute); mute.connect(c.destination);
    }
    this.ballast.port.postMessage({ fraction });
    return fraction;
  }

  /** Record the master output for `seconds`; optionally run `during` right after recording starts. */
  async record(seconds: number, during?: () => unknown) {
    await this.start();
    const tap = this.tap;
    const c = this.ctx!;
    if (!tap) throw new Error('audio tap not available');
    if (c.state !== 'running') throw new Error(`AudioContext is '${c.state}' — needs a user gesture (tap the page)`);
    const started = new Promise<{ startFrame: number; sampleRate: number }>((res) => {
      const h = (e: MessageEvent) => { if (e.data.evt === 'started') { tap.port.removeEventListener('message', h); res(e.data); } };
      tap.port.addEventListener('message', h);
      tap.port.start();
    });
    tap.port.postMessage({ cmd: 'start' });
    const { startFrame, sampleRate } = await started;
    const t0 = startFrame / sampleRate;
    if (during) await during();
    await new Promise((r) => setTimeout(r, seconds * 1000));
    const data = new Promise<{ L: Float32Array; R: Float32Array }>((res) => {
      const h = (e: MessageEvent) => { if (e.data.evt === 'data') { tap.port.removeEventListener('message', h); res(e.data); } };
      tap.port.addEventListener('message', h);
    });
    tap.port.postMessage({ cmd: 'stop' });
    const { L, R } = await data;
    let peak = 0, sum = 0;
    for (let i = 0; i < L.length; i++) {
      const a = Math.abs(L[i]), b = Math.abs(R[i]);
      if (a > peak) peak = a; if (b > peak) peak = b;
      sum += L[i] * L[i] + R[i] * R[i];
    }
    const dur = L.length / sampleRate;
    const events = this.events
      .filter((e) => e.t >= t0 - 0.05 && e.t <= t0 + dur)
      .map((e) => ({ ...e, t: +(e.t - t0).toFixed(5) }));
    return {
      wav: 'data:audio/wav;base64,' + bytesToBase64(encodeWavFloat32(L, R, sampleRate)),
      sampleRate, startTime: t0, seconds: dur, events,
      listener: this.listener, lateralExaggeration: this.lateralExaggeration,
      peak: +peak.toFixed(4), rms: +Math.sqrt(sum / Math.max(1, 2 * L.length)).toFixed(5),
    };
  }
}

export const audio = new AudioEngine();
