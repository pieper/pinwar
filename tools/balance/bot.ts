// Headless balance bot: plays whole games with a sightline-greedy aim and reports how long they
// last, so difficulty changes can be measured rather than guessed.
//   npx vite-node tools/balance/bot.ts -- --games 40 --cap 120 [--legacy] [--seed 1]
// The bot scores candidate angles by what the 8-bounce sightline hits (tiles near the danger line
// count more, treasures and vault walls are worth breaking into), like a player reading the preview.
import { Sim } from '../../src/sim/sim';
import { AIM_MAX, AIM_MIN, BALL_R, DANGER_ROW, PICKUP_R } from '../../src/sim/constants';

const argv = process.argv.slice(2);
const opt = (k: string, d: number) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? Number(argv[i + 1]) : d; };
const flag = (k: string) => argv.includes(`--${k}`);
const GAMES = opt('games', 40), CAP = opt('cap', 120), SEED0 = opt('seed', 1);
const SPEED = opt('speed', 2);

function mulberry(a: number) { return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

function chooseAngle(s: Sim, rnd: () => number): number {
  let best = -Infinity, bestA = -Math.PI / 2;
  const N = 48;
  for (let i = 0; i < N; i++) {
    const a = AIM_MIN + ((AIM_MAX - AIM_MIN) * (i + 0.5)) / N;
    s.setAim(a);
    const pts = s.previewPath;
    let score = 0;
    for (const p of pts) {
      if (p.blockId == null) continue;
      const b = s.blocks.find((x) => x.id === p.blockId);
      if (b) score += 1 + Math.max(0, b.row - 5) * 0.6 + (b.special ? 2 : 0);
    }
    for (let k = 0; k + 1 < pts.length; k++) {
      const A = pts[k], B = pts[k + 1];
      const dx = B.x - A.x, dy = B.y - A.y, L2 = dx * dx + dy * dy || 1;
      for (const p of s.pickups) {
        const t = Math.max(0, Math.min(1, ((p.x - A.x) * dx + (p.y - A.y) * dy) / L2));
        if (Math.hypot(A.x + dx * t - p.x, A.y + dy * t - p.y) < BALL_R + PICKUP_R) score += p.kind.startsWith('plus') || p.kind === 'chest' ? 4 : 2;
      }
    }
    score += rnd() * 0.5;
    if (score > best) { best = score; bestA = a; }
  }
  return bestA;
}

interface GameResult { seed: number; wave: number; balls: number; turnSec: number[]; hpPerBall: number[]; vaults: number; treasures: Record<string, number> }

function play(seed: number): GameResult {
  const s = new Sim(seed);
  if (flag('legacy')) s.escalation = false;
  if (argv.includes('--lin')) s.escCurve = [opt('lin', 0), opt('quad', 0)];
  s.reset(seed);
  s.speedMult = SPEED;
  const rnd = mulberry(seed * 7919);
  const turnSec: number[] = [], hpPerBall: number[] = [];
  const treasures: Record<string, number> = {};
  let vaults = 0;
  while (s.phase !== 'GAMEOVER' && s.wave < CAP) {
    while (s.phase === 'DESCENDING') s.update(1 / 60);
    if (s.phase === 'GAMEOVER') break;
    // use agents the way a player would: on the heaviest tile of the telegraphed row
    while (s.agents > 0 && s.nextPlan) {
      const cells = s.nextPlan.cells.filter((c) => c.kind === 'block' && !c.sabotaged);
      if (!cells.length) break;
      cells.sort((a, b) => (b.hp ?? 0) - (a.hp ?? 0));
      if (!s.sabotage(cells[0].col)) break;
    }
    hpPerBall.push(s.blocks.reduce((t, b) => t + b.hp, 0) / Math.max(1, s.ballCount));
    s.setAim(chooseAngle(s, rnd));
    s.fireVolley();
    const t0 = s.time;
    for (let f = 0; f < 60 * 400 && s.phase === 'SHOOTING'; f++) {
      s.update(1 / 60);
      for (const e of s.drainEvents()) {
        if (e.type === 'vault' && e.part === 0) vaults++;
        if (e.type === 'treasure') treasures[e.kind] = (treasures[e.kind] || 0) + 1;
      }
    }
    if (s.phase === 'SHOOTING') s.recallVolley();
    turnSec.push((s.time - t0) * SPEED);
    s.drainEvents();
  }
  return { seed, wave: s.wave, balls: s.ballCount, turnSec, hpPerBall, vaults, treasures };
}

const results: GameResult[] = [];
for (let g = 0; g < GAMES; g++) results.push(play(SEED0 + g));
const waves = results.map((r) => r.wave).sort((a, b) => a - b);
const q = (p: number) => waves[Math.min(waves.length - 1, Math.floor(p * waves.length))];
const capped = results.filter((r) => r.wave >= CAP).length;
const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);
// HP per ball at a few waves (mean over games that got there)
const at = (w: number) => mean(results.filter((r) => r.hpPerBall.length > w).map((r) => r.hpPerBall[w]));
const turnAt = (w0: number, w1: number) => mean(results.flatMap((r) => r.turnSec.slice(w0, w1)));
const tre: Record<string, number> = {};
for (const r of results) for (const [k, v] of Object.entries(r.treasures)) tre[k] = (tre[k] || 0) + v;
console.log(JSON.stringify({
  rules: flag('legacy') ? 'legacy curve' : argv.includes('--lin') ? `escalation lin ${opt('lin', 0)} quad ${opt('quad', 0)}` : 'escalation',
  games: GAMES, cap: CAP,
  wave: { p10: q(0.1), p25: q(0.25), median: q(0.5), p75: q(0.75), p90: q(0.9), max: waves[waves.length - 1] },
  reachedCap: capped,
  hpPerBall: { w5: +at(5).toFixed(2), w15: +at(15).toFixed(2), w30: +at(30).toFixed(2), w50: +at(50).toFixed(2) },
  turnSeconds: { w1_10: +turnAt(0, 10).toFixed(1), w10_30: +turnAt(10, 30).toFixed(1), w30_60: +turnAt(30, 60).toFixed(1) },
  vaultsPerGame: +mean(results.map((r) => r.vaults)).toFixed(2), treasures: tre,
}, null, 1));
