import { describe, expect, it } from 'vitest';
import { ModalBank, modalF0, type ImpactMaterial } from '../src/audio/modal';

// Minimal stand-in for BaseAudioContext: the bank only needs sampleRate and createBuffer.
const SR = 48000;
const fakeCtx = {
  sampleRate: SR,
  createBuffer(_ch: number, len: number, sr: number) {
    const data = new Float32Array(len);
    return { length: len, sampleRate: sr, duration: len / sr, numberOfChannels: 1, getChannelData: () => data };
  },
} as unknown as BaseAudioContext;

function spectrum(x: Float32Array, n = 16384) {
  const re = new Float64Array(n), im = new Float64Array(n);
  for (let i = 0; i < Math.min(n, x.length); i++) re[i] = x[i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / Math.min(n, x.length)));
  // iterative radix-2 FFT
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    for (let i = 0; i < n; i += len) for (let k = 0; k < len / 2; k++) {
      const wr = Math.cos(ang * k), wi = Math.sin(ang * k);
      const a = i + k, b = a + len / 2;
      const xr = re[b] * wr - im[b] * wi, xi = re[b] * wi + im[b] * wr;
      re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
    }
  }
  const mag = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) mag[i] = Math.hypot(re[i], im[i]);
  return mag;
}

const binHz = (n: number) => SR / n;

function lowestStrongPeak(mag: Float64Array, n: number) {
  // the fundamental: the lowest local maximum within 12 dB of the global maximum
  let max = 0;
  for (let i = 2; i < mag.length; i++) max = Math.max(max, mag[i]);
  for (let i = 3; i < mag.length - 1; i++) {
    if (mag[i] > max * 0.25 && mag[i] >= mag[i - 1] && mag[i] >= mag[i + 1]) return i * binHz(n);
  }
  return 0;
}

function centroid(mag: Float64Array, n: number) {
  let num = 0, den = 0;
  for (let i = 1; i < mag.length; i++) { const p = mag[i] ** 2; num += i * binHz(n) * p; den += p; }
  return num / den;
}

describe('modal tile impacts', () => {
  it('pitch falls with mass (HP), on the f0 ∝ m^-0.5 law', () => {
    const bank = new ModalBank(fakeCtx);
    let prev = Infinity;
    for (const hp of [1, 2, 4, 8, 16, 32, 64]) {
      const { buffer, rate } = bank.get('lapis', hp, 1);
      const mag = spectrum(buffer.getChannelData(0));
      const f = lowestStrongPeak(mag, 16384) * rate;
      expect(f).toBeLessThan(prev);
      // within 6% of the model (the bank applies ±1.5% per-mode jitter and bucket rate correction)
      expect(Math.abs(f / modalF0(hp) - 1)).toBeLessThan(0.06);
      prev = f;
    }
  });

  it('a faster ball (shorter Hertzian contact) is brighter', () => {
    const bank = new ModalBank(fakeCtx);
    for (const mat of ['jade', 'amethyst', 'bronze'] as ImpactMaterial[]) {
      // average over the four strike-position variants
      const c = [0.7, 1.35, 2.4].map((sp) => {
        let sum = 0;
        for (let v = 0; v < 4; v++) sum += centroid(spectrum(bank.get(mat, 6, sp).buffer.getChannelData(0)), 16384);
        return sum / 4;
      });
      expect(c[1]).toBeGreaterThan(c[0]);
      expect(c[2]).toBeGreaterThan(c[1]);
    }
  });

  it('heavier tiles ring longer; bronze rings longest; buffers are bounded and finite', () => {
    const bank = new ModalBank(fakeCtx);
    const dur = (mat: ImpactMaterial, hp: number) => bank.get(mat, hp, 1).buffer.duration;
    expect(dur('jade', 32)).toBeGreaterThan(dur('jade', 1));
    expect(dur('bronze', 32)).toBeGreaterThan(dur('cinnabar', 32));
    for (const mat of ['jade', 'lapis', 'amethyst', 'cinnabar', 'bronze', 'lacquer', 'shard'] as ImpactMaterial[]) {
      for (const hp of [0.05, 1, 7, 90]) for (const sp of [0.5, 1, 3.5]) {
        const { buffer, rate } = bank.get(mat, hp, sp);
        const y = buffer.getChannelData(0);
        expect(buffer.duration).toBeLessThan(2.3);
        expect(rate).toBeGreaterThan(0.8); expect(rate).toBeLessThan(1.25);
        let peak = 0, bad = 0;
        for (const v of y) { if (!Number.isFinite(v)) bad++; else peak = Math.max(peak, Math.abs(v)); }
        expect(bad).toBe(0);
        expect(peak).toBeGreaterThan(0.9); expect(peak).toBeLessThanOrEqual(1.0001);
      }
    }
    console.log(`modal bank: ${bank.size} buffers, ${bank.synthMs.toFixed(1)} ms total synthesis`);
  }, 30000);
});
