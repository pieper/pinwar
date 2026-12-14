// Runs the untouched legacy game (in an iframe, script transformed at runtime) and the new
// deterministic Sim side by side with the same seeds, dt and aim angles, and diffs them.
import legacyHtml from '../../legacy/imperial_ricochet_2d.html?raw';
import { Sim } from '../../src/sim/sim';
import { mulberry32 } from '../../src/sim/rng';
import { AIM_MAX, AIM_MIN } from '../../src/sim/constants';

const q = new URLSearchParams(location.search);
const GAMES = Number(q.get('games') || 50);
const TURNS = Number(q.get('turns') || 30);
const SPEED = Number(q.get('speed') || 1);
const SEED0 = Number(q.get('seed') || 1000);
const DT = 1 / 60;
const MAX_FRAMES_PER_TURN = 60 * 150;

function transform(html: string): string {
  let h = html;
  h = h.replace(/<script src="https:\/\/cdn\.tailwindcss\.com"><\/script>/, '');
  h = h.replace(/<link[^>]+fonts\.(googleapis|gstatic)\.com[^>]*>/g, '');
  h = h.replace(/(src|href)="https?:\/\/[^"]*"/g, '$1=""');
  h = h.replace(/onerror="[^"]*"/g, '');
  if (!h.includes('window.onload = function () {')) throw new Error('legacy onload marker not found');
  h = h.replace('window.onload = function () {', 'window.__legacyOnload = function () {');
  const idx = h.lastIndexOf('})();');
  const expose = `
    ;(function(){
      const noop = () => {};
      for (const k of Object.keys(SoundEngine)) if (typeof SoundEngine[k] === 'function') SoundEngine[k] = () => null;
      spawnParticles = noop; spawnFloatingText = noop; addBoardLight = noop; igniteBoardFire = noop;
      detonateSkyShell = noop; spawnOverTheTopFirework = noop; launchSkySalute = noop; spawnCelestialDragon = noop;
      triggerCourtSpirit = noop; swapPortrait = noop; updateHUD = noop;
      initAmbientPetals = function () { state.ambientPetals = []; };
      window.__legacy = { state, update, fireVolley, recallVolley, resetGame, computeTrajectoryPreview };
    })();
  `;
  return h.slice(0, idx) + expose + h.slice(idx);
}

function loadLegacy(): Promise<Window & { __legacy: any }> {
  const iframe = document.createElement('iframe');
  document.body.appendChild(iframe);
  return new Promise((res, rej) => {
    iframe.onload = () => {
      const w = iframe.contentWindow as any;
      if (!w.__legacy) rej(new Error('legacy did not expose __legacy'));
      else res(w);
    };
    iframe.srcdoc = transform(legacyHtml);
  });
}

interface Mismatch { game: number; seed: number; turn: number; frame?: number; what: string; legacy: unknown; ported: unknown }

function blocksKey(blocks: any[]) {
  return blocks.map((b) => `${b.col},${b.row},${b.hp},${b.maxHp},${b.special},${b.y}`).sort().join('|');
}
function pickupsKey(pickups: any[]) {
  return pickups.map((p) => `${p.col},${p.row},${p.kind},${p.hitsThisTurn},${p.y}`).sort().join('|');
}
const FIELDS = ['phase', 'wave', 'score', 'ballCount', 'pendingExtraBalls', 'blocksBroken', 'launchX', 'dynastyIndex',
  'princessIndex', 'heroineIndex', 'musesUnlocked', 'nextMuseBlockThreshold', 'turnFever', 'hitCombo'] as const;

async function run() {
  const out = document.getElementById('out')!;
  const w = await loadLegacy();
  const L = w.__legacy;
  const mismatches: Mismatch[] = [];
  const stats = { games: 0, turns: 0, frames: 0, gameOvers: 0, recalls: 0, maxBalls: 0, previewPoints: 0, events: {} as Record<string, number> };

  for (let g = 0; g < GAMES && mismatches.length < 20; g++) {
    const seed = SEED0 + g;
    w.Math.random = mulberry32(seed);
    L.state.speedMult = SPEED;
    L.resetGame();
    const s = new Sim(seed);
    s.homeRush = false; // legacy has no home rush
    s.splitLineage = false; // legacy children remember only their own splitter
    s.toys = false; // nor pinball toys
    s.intel = false; // legacy draws each row from the shared stream at spawn time
    s.escalation = false; // nor difficulty escalation or vaults
    s.speedMult = SPEED;
    s.reset();
    const drv = mulberry32(seed ^ 0x9e3779b9);
    stats.games++;
    let gameBad = false;

    const cmpState = (turn: number, frame?: number) => {
      const ls = L.state;
      for (const f of FIELDS) {
        if (ls[f] !== (s as any)[f]) { mismatches.push({ game: g, seed, turn, frame, what: f, legacy: ls[f], ported: (s as any)[f] }); return false; }
      }
      const lb = blocksKey(ls.blocks), pb = blocksKey(s.blocks);
      if (lb !== pb) { mismatches.push({ game: g, seed, turn, frame, what: 'blocks', legacy: lb, ported: pb }); return false; }
      const lp = pickupsKey(ls.pickups), pp = pickupsKey(s.pickups);
      if (lp !== pp) { mismatches.push({ game: g, seed, turn, frame, what: 'pickups', legacy: lp, ported: pp }); return false; }
      return true;
    };

    if (!cmpState(0)) continue;

    for (let t = 1; t <= TURNS && !gameBad; t++) {
      if (L.state.phase === 'GAMEOVER') { stats.gameOvers++; break; }
      const a = AIM_MIN + drv() * (AIM_MAX - AIM_MIN);
      L.state.aimAngle = a;
      L.computeTrajectoryPreview();
      s.setAim(a);
      const lpv = L.state.previewPath.map((p: any) => `${p.x},${p.y},${p.bounce}`).join(';');
      const ppv = s.previewPath.map((p) => `${p.x},${p.y},${p.bounce}`).join(';');
      stats.previewPoints += s.previewPath.length;
      if (lpv !== ppv) { mismatches.push({ game: g, seed, turn: t, what: 'preview', legacy: lpv, ported: ppv }); gameBad = true; break; }

      L.fireVolley();
      s.fireVolley();
      let f = 0;
      for (; f < MAX_FRAMES_PER_TURN; f++) {
        L.update(DT, 0);
        s.update(DT);
        for (const e of s.drainEvents()) stats.events[e.type] = (stats.events[e.type] || 0) + 1;
        const lbs = L.state.balls, pbs = s.balls;
        if (lbs.length > stats.maxBalls) stats.maxBalls = lbs.length;
        if (lbs.length !== pbs.length) { mismatches.push({ game: g, seed, turn: t, frame: f, what: 'ballCount(active)', legacy: lbs.length, ported: pbs.length }); gameBad = true; break; }
        for (let i = 0; i < lbs.length; i++) {
          if (lbs[i].x !== pbs[i].x || lbs[i].y !== pbs[i].y || lbs[i].vx !== pbs[i].vx || lbs[i].vy !== pbs[i].vy) {
            mismatches.push({ game: g, seed, turn: t, frame: f, what: `ball[${i}]`, legacy: [lbs[i].x, lbs[i].y, lbs[i].vx, lbs[i].vy], ported: [pbs[i].x, pbs[i].y, pbs[i].vx, pbs[i].vy] });
            gameBad = true; break;
          }
        }
        if (gameBad) break;
        if (L.state.phase === 'AIMING' || L.state.phase === 'GAMEOVER') break;
      }
      if (gameBad) break;
      if (f >= MAX_FRAMES_PER_TURN) {
        stats.recalls++;
        L.recallVolley(); s.recallVolley();
        for (let k = 0; k < 120 && L.state.phase === 'DESCENDING'; k++) { L.update(DT, 0); s.update(DT); }
      }
      stats.frames += f;
      stats.turns++;
      if (!cmpState(t)) { gameBad = true; break; }
    }
    out.textContent = `game ${g + 1}/${GAMES}  turns ${stats.turns}  mismatches ${mismatches.length}`;
  }

  const result = { done: true, ok: mismatches.length === 0, params: { GAMES, TURNS, SPEED, SEED0 }, stats, mismatches: mismatches.slice(0, 10) };
  (window as any).__parity = result;
  out.textContent = JSON.stringify(result, null, 2);
}

run().catch((e) => {
  (window as any).__parity = { done: true, ok: false, error: String(e?.stack || e) };
  document.getElementById('out')!.textContent = String(e?.stack || e);
});
