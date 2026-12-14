// Music bed: solo guqin pieces (public/music, built by tools/music/build.py from freely licensed
// recordings on Wikimedia Commons). Two <audio> elements stream them into the Web Audio graph and
// crossfade from piece to piece, so nothing long is decoded into memory. The bed ducks while the
// squadron flies and darkens (a closing low-pass) as the Syndicate nears the line. Each piece sets
// `harmony`, so the game's own musical cues play in its tuning and scale.
//
// ?music=synth brings back the prototype's synthesized score; ?music=off silences the bed.
import { audio } from './engine';
import { harmony, DEFAULT_SCALE } from './harmony';

export interface MusicTrack {
  id: string; file: string; title: string; titleZh: string; performer: string; instrument: string;
  score: string; recorded: string; license: string; licenseUrl: string; source: string;
  duration: number; lufs: number; tuneCents: number; scale: number[];
}

export type MusicMode = 'tracks' | 'synth' | 'off';

interface Deck { el: HTMLAudioElement; gain: GainNode; track: MusicTrack | null; token: number }

const XFADE = 6;           // seconds of overlap between pieces
const FIRST_FADE = 3;      // the first piece fades in
const OPEN_HZ = 18000;     // low-pass cutoff at rest
const DARK_HZ = 1500;      // ...and at full tension

export class Music {
  mode: MusicMode = 'tracks';
  tracks: MusicTrack[] = [];
  current: MusicTrack | null = null;
  state: 'idle' | 'ready' | 'playing' | 'error' = 'idle';
  error = '';
  /** Bed level into the music bus while aiming (the files are normalized to -18 LUFS). */
  level = 0.42;
  /** Ducked level, as a fraction of `level`, while the squadron flies. */
  duckTo = 0.5;
  onTrack: ((t: MusicTrack) => void) | null = null;

  private manifest: Promise<void> | null = null;
  private decks: Deck[] = [];
  private active = -1;
  private bed: GainNode | null = null;
  private tone: BiquadFilterNode | null = null;
  private order: number[] = [];
  private started = 0;
  private fading = false;
  private failures = 0;
  private tokens = 0;

  /** Fetch the playlist early (at page load), so the first tap can start a piece at once. */
  load(base: string = import.meta.env.BASE_URL): Promise<void> {
    if (this.mode !== 'tracks') return Promise.resolve();
    this.manifest ??= fetch(base + 'music/manifest.json')
      .then((r) => {
        if (!r.ok) throw new Error(`music manifest: HTTP ${r.status}`);
        return r.json() as Promise<{ tracks: MusicTrack[] }>;
      })
      .then((j) => {
        this.tracks = j.tracks.map((t) => ({ ...t, file: base + t.file }));
        if (this.state === 'idle') this.state = 'ready';
      })
      .catch((e) => this.fail(String(e?.message || e)));
    return this.manifest;
  }

  /**
   * Call inside the first user gesture, right after audio.start(). iOS lets an <audio> element play
   * without a gesture only once play() has been called on it from one, so both decks are unlocked
   * here, silently (their gains are zero), before any piece is chosen.
   */
  begin() {
    if (this.mode !== 'tracks' || this.decks.length || !audio.ctx) return;
    const c = audio.ctx;
    this.tone = c.createBiquadFilter();
    this.tone.type = 'lowpass';
    this.tone.frequency.value = OPEN_HZ;
    this.tone.Q.value = 0.5;
    this.bed = c.createGain();
    this.bed.gain.value = this.level;
    this.bed.connect(this.tone);
    this.tone.connect(audio.musicBus);
    const silence = silentWavUrl();
    for (let i = 0; i < 2; i++) {
      const el = new Audio();
      el.preload = 'auto';
      el.setAttribute('playsinline', '');
      el.src = silence;
      const gain = c.createGain();
      gain.gain.value = 0;
      c.createMediaElementSource(el).connect(gain);
      gain.connect(this.bed);
      const deck: Deck = { el, gain, track: null, token: 0 };
      el.addEventListener('error', () => this.deckError(deck));
      el.play().catch(() => {});
      this.decks.push(deck);
    }
    void this.load().then(() => { if (this.tracks.length) this.next(); });
  }

  /** Per frame: duck while the squadron flies, darken with tension, crossfade near a piece's end. */
  update(_dt: number, aiming: boolean, tension: number) {
    if (this.mode !== 'tracks' || !this.bed || !this.tone || !audio.ctx) return;
    const now = audio.ctx.currentTime;
    const t = Math.min(1, Math.max(0, tension));
    const danger = smoothstep(0.5, 1, t);
    this.bed.gain.setTargetAtTime(this.level * (aiming ? 1 : this.duckTo) * (1 - 0.3 * danger), now, aiming ? 0.9 : 0.45);
    const k = Math.min(1, Math.max(0, (t - 0.3) / 0.7));
    this.tone.frequency.setTargetAtTime(OPEN_HZ * Math.pow(DARK_HZ / OPEN_HZ, k), now, 0.8);

    const d = this.decks[this.active];
    if (d?.track && !this.fading) {
      const el = d.el;
      const dur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : d.track.duration;
      if (el.ended || (el.currentTime > 1 && el.currentTime >= dur - XFADE)) {
        this.fading = true;
        this.next();
      }
    }
  }

  /** Pause the stream while the sound is off; resume the current piece when it comes back. */
  setPaused(paused: boolean) {
    if (paused) { for (const d of this.decks) d.el.pause(); return; }
    const d = this.decks[this.active];
    if (d?.track) d.el.play().catch(() => {});
  }

  /** Skip to another piece (debug, or a future music button). */
  skip() { if (this.decks.length && this.tracks.length) { this.fading = true; this.next(); } }

  info() {
    const d = this.decks[this.active];
    return {
      mode: this.mode, state: this.state, error: this.error || undefined,
      track: this.current?.id ?? null,
      time: d ? +d.el.currentTime.toFixed(1) : 0,
      duration: d && Number.isFinite(d.el.duration) ? +d.el.duration.toFixed(1) : null,
      paused: d ? d.el.paused : null,
      bed: this.bed ? +this.bed.gain.value.toFixed(3) : null,
      cutoff: this.tone ? Math.round(this.tone.frequency.value) : null,
      harmony: { cents: harmony.cents, scale: harmony.scale },
      tracks: this.tracks.length,
    };
  }

  private next() {
    const c = audio.ctx;
    if (!c || !this.tracks.length) return;
    const idx = this.pick();
    const track = this.tracks[idx];
    const old = this.active >= 0 ? this.decks[this.active] : null;
    const di = this.active >= 0 ? (this.active + 1) % this.decks.length : 0;
    const deck = this.decks[di];
    const token = ++this.tokens;
    deck.track = track;
    deck.token = token;
    deck.el.src = track.file;
    const now = c.currentTime;
    const fade = old ? XFADE : FIRST_FADE;
    deck.gain.gain.cancelScheduledValues(now);
    deck.gain.gain.setValueAtTime(0.0001, now);
    deck.gain.gain.linearRampToValueAtTime(1, now + fade);
    deck.el.play().catch((e) => {
      // A newer src replaced this one before it started: not a failure.
      if (deck.token === token && e?.name !== 'AbortError') this.deckError(deck, String(e?.message || e));
    });
    if (old && old !== deck) {
      const g = old.gain.gain;
      g.cancelScheduledValues(now);
      g.setValueAtTime(Math.max(0.0001, g.value), now);
      g.linearRampToValueAtTime(0.0001, now + XFADE);
      const oldToken = old.token;
      setTimeout(() => { if (old.token === oldToken) old.el.pause(); }, (XFADE + 0.5) * 1000);
    }
    this.active = di;
    this.fading = false;
    this.current = track;
    this.state = 'playing';
    this.started++;
    harmony.set(track.tuneCents ?? 0, track.scale ?? DEFAULT_SCALE);
    this.onTrack?.(track);
  }

  /** The first piece opens every game; after that, a shuffle that never repeats back to back. */
  private pick(): number {
    if (this.started === 0) return 0;
    const cur = this.current ? this.tracks.indexOf(this.current) : -1;
    if (!this.order.length) {
      this.order = this.tracks.map((_, i) => i).filter((i) => i !== cur || this.tracks.length === 1);
      for (let i = this.order.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [this.order[i], this.order[j]] = [this.order[j], this.order[i]];
      }
    }
    return this.order.pop()!;
  }

  private deckError(deck: Deck, msg?: string) {
    if (!deck.track || this.decks[this.active] !== deck) return;
    const err = msg ?? deck.el.error?.message ?? `media error ${deck.el.error?.code ?? '?'}`;
    console.warn(`music: ${deck.track.id} failed: ${err}`);
    deck.track = null;
    if (++this.failures >= this.tracks.length * 2) { this.fail(err); return; }
    setTimeout(() => { this.fading = true; this.next(); }, 1500);
  }

  private fail(msg: string) {
    this.state = 'error';
    this.error = msg;
    console.warn('music unavailable:', msg);
  }
}

/** A 0.1 s silent WAV, used to unlock the <audio> elements inside the first gesture. */
function silentWavUrl(): string {
  const sr = 8000, n = 800;
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const str = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, n * 2, true);
  return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
}

function smoothstep(a: number, b: number, x: number) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

export const music = new Music();
