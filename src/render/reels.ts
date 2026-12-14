// The jackpot-reel LCD that rises over the backglass while the Golden Tulip's spins play out.
// Painted on a small canvas each frame it is visible; the renderer shows it as a lit panel.
// Reel motion is a pure function of the spin's clock, so picture and sound agree on every stop.
import { reelStopTimes } from '../sim/constants';
import type { ReelPayout } from '../sim/types';

export const LCD_W = 640;
export const LCD_H = 320;

export interface LcdSpin {
  result: [number, number, number];
  reach: boolean;
  payout: ReelPayout | null;
  t: number;
  dur: number;
  fever: boolean;
}

export interface LcdState {
  /** The spin on the reels, or the one that just finished (t ≥ dur) while its result is shown. */
  spin: LcdSpin | null;
  /** Seconds since the shown spin stopped (for the result banner). */
  sinceStop: number;
  hold: number;
  feverSpins: number;
  time: number;
}

const SPIN_SPEED = 13; // digits per second at full spin
const REACH_CRAWL = 1.1;
const REACH_DECEL = 1.9; // seconds over which the reach reel slows

/** Distance (in digits) still to travel at `u` seconds before the stop. */
function approach(u: number, reach: boolean): number {
  if (!reach) return SPIN_SPEED * u;
  const D = REACH_DECEL;
  if (u <= D) return REACH_CRAWL * u + (SPIN_SPEED - REACH_CRAWL) * (u * u) / (2 * D);
  return REACH_CRAWL * D + (SPIN_SPEED - REACH_CRAWL) * D / 2 + SPIN_SPEED * (u - D);
}

/** Reel speed (digits/s) at `u` seconds before the stop. */
function approachSpeed(u: number, reach: boolean): number {
  if (!reach || u > REACH_DECEL) return SPIN_SPEED;
  return REACH_CRAWL + (SPIN_SPEED - REACH_CRAWL) * u / REACH_DECEL;
}

/** Reel position in digit units (digit d sits at integer d - 1, cyclic over 9). */
export function reelPos(t: number, stopT: number, target: number, reach: boolean): number {
  const base = target - 1;
  if (t >= stopT) {
    const a = t - stopT;
    return base + 0.16 * Math.sin(a * 26) * Math.exp(-a * 11); // the reel clunks into its detent
  }
  return base - approach(stopT - t, reach);
}

/** Wide, heavy numerals (Futura's 900 is its normal-width Bold; never fall back to a condensed face). */
const DIGIT_FONT = 'Futura, "Avenir Next", "Helvetica Neue", "Arial Black", Arial, sans-serif';

const digitOf = (k: number) => (((k % 9) + 9) % 9) + 1;

const BANNER: Record<ReelPayout, [string, string]> = {
  jackpot: ['IMPERIAL JACKPOT', '#ffd36b'],
  sevens: ['LUCKY SEVENS', '#ff6b6b'],
  strike: ['DRAGON STRIKE', '#7ee8c6'],
  orbs: ['+2 ORBS', '#f7b2e0'],
  agent: ['AGENT RECRUITED', '#9ad7ff'],
};

export function paintReels(canvas: HTMLCanvasElement | OffscreenCanvas, st: LcdState, scale = 1.5) {
  const W = LCD_W, H = LCD_H;
  if (canvas.width !== Math.round(W * scale)) { canvas.width = Math.round(W * scale); canvas.height = Math.round(H * scale); }
  const g = canvas.getContext('2d') as CanvasRenderingContext2D;
  g.setTransform(scale, 0, 0, scale, 0, 0);
  const sp = st.spin;
  const t = sp ? Math.min(sp.t, sp.dur + 3) : 0;
  const stops = sp ? reelStopTimes(sp.dur, sp.reach) : [0, 0, 0];
  const reachOn = !!sp && sp.reach && t >= stops[1] && t < stops[2];
  const done = !!sp && t >= sp.dur;
  const win = done && !!sp!.payout;

  // background: black lacquer with a red heart that throbs on a reach
  const bg = g.createRadialGradient(W / 2, H / 2, 20, W / 2, H / 2, W * 0.6);
  const throb = reachOn ? 0.5 + 0.5 * Math.sin(st.time * 14) : 0;
  bg.addColorStop(0, win ? '#5a1d08' : `rgb(${50 + throb * 90}, ${6 + throb * 4}, ${12})`);
  bg.addColorStop(1, '#070204');
  g.fillStyle = bg;
  g.fillRect(0, 0, W, H);
  // sunburst rays when a win lands
  if (win) {
    g.save();
    g.translate(W / 2, H / 2 + 10);
    g.rotate(st.time * 0.6);
    for (let i = 0; i < 16; i++) {
      g.rotate(Math.PI / 8);
      g.fillStyle = i % 2 ? 'rgba(255,200,90,0.10)' : 'rgba(255,120,60,0.07)';
      g.beginPath(); g.moveTo(0, 0); g.lineTo(W, -40); g.lineTo(W, 40); g.closePath(); g.fill();
    }
    g.restore();
  }
  // gold art-deco double frame
  g.strokeStyle = '#d4a24c'; g.lineWidth = 4; g.strokeRect(6, 6, W - 12, H - 12);
  g.strokeStyle = 'rgba(212,162,76,0.55)'; g.lineWidth = 1.5; g.strokeRect(14, 14, W - 28, H - 28);
  for (const [cx, cy] of [[14, 14], [W - 14, 14], [14, H - 14], [W - 14, H - 14]]) {
    g.fillStyle = '#d4a24c'; g.beginPath(); g.arc(cx, cy, 5, 0, Math.PI * 2); g.fill();
  }

  // header
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.font = '700 22px "Cinzel Decorative", Futura, "Avenir Next", serif';
  if (st.feverSpins > 0 || sp?.fever) {
    const f = 0.6 + 0.4 * Math.sin(st.time * 9);
    g.shadowColor = '#ff3b2f'; g.shadowBlur = 14 * scale;
    g.fillStyle = `rgba(255, ${170 + 60 * f}, 90, 1)`;
    g.fillText(`DRAGON FEVER · ${st.feverSpins} LEFT`, W / 2, 36);
  } else {
    g.shadowColor = '#d4a24c'; g.shadowBlur = 8 * scale;
    g.fillStyle = '#f4d58d';
    g.fillText('GOLDEN TULIP · JACKPOT REELS', W / 2, 36);
  }
  g.shadowBlur = 0;

  // three reel windows
  const RW = 150, RH = 168, gap = 22;
  const x0 = (W - (3 * RW + 2 * gap)) / 2, y0 = 62;
  for (let r = 0; r < 3; r++) {
    const x = x0 + r * (RW + gap);
    const win3 = g.createLinearGradient(0, y0, 0, y0 + RH);
    win3.addColorStop(0, '#2a2420'); win3.addColorStop(0.18, '#f3ead6'); win3.addColorStop(0.82, '#f3ead6'); win3.addColorStop(1, '#2a2420');
    g.fillStyle = win3;
    g.fillRect(x, y0, RW, RH);
    g.save();
    g.beginPath(); g.rect(x, y0, RW, RH); g.clip();
    const target = sp ? sp.result[r] : 8;
    const pos = sp ? reelPos(t, stops[r], target, sp.reach && r === 2) : 7;
    const speed = sp && t < stops[r] ? approachSpeed(stops[r] - t, sp.reach && r === 2) : 0;
    const k0 = Math.floor(pos), frac = pos - k0;
    const cell = RH * 0.62;
    const blur = Math.min(1, speed / SPIN_SPEED);
    g.font = `900 ${Math.round(cell * 0.92)}px ${DIGIT_FONT}`;
    for (let k = -2; k <= 2; k++) {
      const d = digitOf(k0 + k);
      const cy = y0 + RH / 2 + (k - frac) * cell;
      const matched = (reachOn && r < 2) || (win && r < 3);
      const col = d === 7 ? '#c81e1e' : d === 8 ? '#b8860b' : '#1d1410';
      g.fillStyle = col;
      if (blur > 0.15) {
        // motion blur: a soft streak of copies along the travel direction
        const n = 9;
        g.globalAlpha = 0.5 / n + 0.5 * (1 - blur) / n * 4;
        for (let s = 0; s < n; s++) g.fillText(String(d), x + RW / 2, cy + (s / (n - 1) - 0.5) * cell * 0.5 * blur);
        g.globalAlpha = 1;
      } else {
        if (matched) { g.shadowColor = d === 7 ? '#ff2a2a' : '#ffcc33'; g.shadowBlur = (12 + 8 * Math.sin(st.time * 12)) * scale; }
        g.fillText(String(d), x + RW / 2, cy);
        g.shadowBlur = 0;
      }
    }
    // the drum's curvature: digits darken as they roll away from the pay line
    const drum = g.createLinearGradient(0, y0, 0, y0 + RH);
    drum.addColorStop(0, 'rgba(24,16,12,0.92)'); drum.addColorStop(0.24, 'rgba(24,16,12,0.35)'); drum.addColorStop(0.36, 'rgba(24,16,12,0)');
    drum.addColorStop(0.64, 'rgba(24,16,12,0)'); drum.addColorStop(0.76, 'rgba(24,16,12,0.35)'); drum.addColorStop(1, 'rgba(24,16,12,0.92)');
    g.fillStyle = drum;
    g.fillRect(x, y0, RW, RH);
    g.restore();
    // chrome bezel
    g.strokeStyle = '#d9d4c8'; g.lineWidth = 3; g.strokeRect(x - 1.5, y0 - 1.5, RW + 3, RH + 3);
  }
  // pay line
  g.strokeStyle = 'rgba(200,30,30,0.55)'; g.lineWidth = 2;
  g.beginPath(); g.moveTo(x0 - 10, y0 + RH / 2); g.lineTo(x0 + 3 * RW + 2 * gap + 10, y0 + RH / 2); g.stroke();

  // REACH! / result banners
  if (reachOn) {
    const a = 0.65 + 0.35 * Math.sin(st.time * 16);
    g.font = `900 64px ${DIGIT_FONT}`;
    g.shadowColor = '#ff1a1a'; g.shadowBlur = 24 * scale;
    g.fillStyle = `rgba(255, ${200 * a}, ${60 * a}, 1)`;
    g.save(); g.translate(W / 2, y0 + RH / 2); g.rotate(-0.08); g.fillText('REACH!', 0, 0); g.restore();
    g.shadowBlur = 0;
  } else if (win) {
    const [text, colr] = BANNER[sp!.payout!];
    const pop = Math.min(1, st.sinceStop * 5);
    g.font = `900 54px ${DIGIT_FONT}`;
    const fit = Math.min(1, (W - 70) / g.measureText(text).width);
    const s = (0.6 + 0.4 * pop + 0.05 * Math.sin(st.time * 10)) * fit;
    g.save(); g.translate(W / 2, y0 + RH / 2); g.scale(s, s);
    g.lineWidth = 8; g.strokeStyle = '#1a0505'; g.strokeText(text, 0, 0);
    g.shadowColor = colr; g.shadowBlur = 26 * scale; g.fillStyle = colr;
    g.fillText(text, 0, 0);
    g.restore();
    g.shadowBlur = 0;
  }

  // hold lamps (spins waiting behind this one)
  const lampY = H - 34;
  g.font = '600 13px Futura, "Avenir Next", Arial, sans-serif';
  g.fillStyle = 'rgba(244,213,141,0.8)';
  g.fillText('HOLD', W / 2 - 92, lampY);
  for (let i = 0; i < 4; i++) {
    const on = i < st.hold;
    const cx = W / 2 - 46 + i * 34;
    g.beginPath(); g.arc(cx, lampY, 10, 0, Math.PI * 2);
    g.fillStyle = on ? '#ffb02e' : '#2b1a10';
    if (on) { g.shadowColor = '#ffb02e'; g.shadowBlur = 14 * scale; }
    g.fill(); g.shadowBlur = 0;
    g.strokeStyle = '#d4a24c'; g.lineWidth = 1.5; g.stroke();
  }
  // scanlines, on whole device pixels (the canvas is painted at its on-screen size, so finer
  // lines would alias into stripes)
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.fillStyle = 'rgba(0,0,0,0.10)';
  const step = Math.max(3, Math.round(scale * 2));
  for (let y = 0; y < canvas.height; y += step) g.fillRect(0, y, canvas.width, 1);
}
