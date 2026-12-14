import { describe, expect, it } from 'vitest';
import { Sim } from '../src/sim/sim';
import { CELL, LOCK_CAPACITY, TOP_OFFSET } from '../src/sim/constants';
import type { SimEvent } from '../src/sim/types';

const runTurn = (s: Sim, maxTicks = 60 * 120) => {
  const ev: SimEvent[] = [];
  let t = 0;
  while ((s.phase === 'SHOOTING' || s.phase === 'DESCENDING') && t++ < maxTicks) {
    s.update(1 / 60);
    ev.push(...s.drainEvents());
  }
  return ev;
};

describe('Jade Dragon lock', () => {
  it('toys never change the legacy wave sequence', () => {
    for (const seed of [1, 2, 3, 99, 1234]) {
      const a = new Sim(seed); a.toys = false; a.reset();
      const b = new Sim(seed); b.toys = true; b.reset();
      for (let w = 2; w < 24; w++) {
        for (const s of [a, b]) { s.wave = w; for (const x of [...s.blocks, ...s.pickups, ...s.locks]) x.row++; s.spawnWaveRow(0, false); }
      }
      const sig = (s: Sim) => JSON.stringify([s.blocks.map((x) => [x.col, x.row, x.hp, x.special]), s.pickups.map((x) => [x.col, x.row, x.kind])]);
      expect(sig(b)).toBe(sig(a));
      expect(b.locksSpawned).toBeGreaterThan(0);
      // a lock never shares a cell with a block or a pickup
      for (const L of b.locks) {
        expect(b.blocks.some((x) => x.row === L.row && x.col === L.col)).toBe(false);
        expect(b.pickups.some((x) => x.row === L.row && x.col === L.col)).toBe(false);
      }
    }
  });

  it('the third ball wakes the dragon: held + bonus balls pour out, then the lock is gone', () => {
    const s = new Sim(11); s.reset(); s.clearBoard(); s.wave = 8; s.ballCount = 3;
    const L = s.placeLock(4, 6, TOP_OFFSET + 6 * CELL, LOCK_CAPACITY - 1);
    s.drainEvents();
    s.aimAtPoint(L.x, L.y);
    s.fireVolley();
    const ev = runTurn(s);
    const mb = ev.filter((e) => e.type === 'multiball');
    expect(mb.length).toBe(1);
    const m = mb[0] as Extract<SimEvent, { type: 'multiball' }>;
    expect(m.jailbreak).toBe(false);
    expect(m.balls).toBe(LOCK_CAPACITY + m.bonus);
    expect(ev.filter((e) => e.type === 'lockEject').length).toBe(m.balls);
    // every launched or ejected ball came home except the one that filled the lock
    const out = ev.filter((e) => e.type === 'ballLaunch').length + m.balls;
    const caught = ev.filter((e) => e.type === 'lockCapture').length;
    expect(ev.filter((e) => e.type === 'ballReturn').length).toBe(out - caught);
    expect(s.locks.some((x) => x.id === L.id)).toBe(false); // (a fresh lock may arrive with the next row)
    expect(s.ballCount).toBe(3); // a locked ball is served again, as in pinball
  });

  it('a lock that drifts into the danger rows holding balls breaks open next volley', () => {
    const s = new Sim(12); s.reset(); s.clearBoard(); s.wave = 5; s.ballCount = 1;
    s.placeLock(0, 10, TOP_OFFSET + 10 * CELL, 1);
    s.setAim(-0.5); // away from the lock
    s.fireVolley();
    runTurn(s);
    expect(s.locks[0].row).toBe(11);
    expect(s.locks[0].jailbreak).toBe(true);
    s.fireVolley();
    const ev = runTurn(s);
    const m = ev.find((e) => e.type === 'multiball') as Extract<SimEvent, { type: 'multiball' }>;
    expect(m?.jailbreak).toBe(true);
    expect(m.balls).toBe(1);
  });
});

describe('Bund Clock-Tower loop', () => {
  it('takes a ball round once, fires it back up, and the clock advances', () => {
    const s = new Sim(21); s.reset(); s.clearBoard(); s.wave = 6; s.ballCount = 1;
    const O = s.placeLoop(4, 7);
    s.drainEvents();
    s.aimAtPoint(O.x, O.y);
    expect(s.previewPath.some((p) => p.toy === 'loop')).toBe(true);
    s.fireVolley();
    const ev = runTurn(s);
    const enter = ev.filter((e) => e.type === 'loopEnter'), exit = ev.filter((e) => e.type === 'loopExit');
    expect(enter.length).toBe(1);
    expect(exit.length).toBe(1);
    const x = exit[0] as Extract<SimEvent, { type: 'loopExit' }>;
    expect(x.vy).toBeLessThan(0); // fired up the table
    expect(s.clockHour).toBe(1);
    expect(ev.filter((e) => e.type === 'ballReturn').length).toBe(1);
  });

  it('twelve rides strike midnight: two orbs', () => {
    const s = new Sim(22); s.reset(); s.clearBoard(); s.wave = 6; s.ballCount = 1;
    s.clockHour = 11;
    const O = s.placeLoop(4, 7);
    s.aimAtPoint(O.x, O.y);
    s.fireVolley();
    const ev = runTurn(s);
    expect(ev.some((e) => e.type === 'midnight')).toBe(true);
    expect(s.clockHour).toBe(0);
    expect(s.ballCount).toBe(3);
  });
});

describe('toys in real games', () => {
  it('every turn still ends, across many seeded games', () => {
    const tally = { lockCapture: 0, multiball: 0, loopExit: 0, midnight: 0, tulipCapture: 0, reelStop: 0, turns: 0 };
    let maxTurnTicks = 0;
    for (let seed = 1; seed <= 30; seed++) {
      const s = new Sim(seed * 7919); s.reset();
      let rnd = seed;
      const next = () => ((rnd = (rnd * 1103515245 + 12345) >>> 0) / 2 ** 32);
      for (let turn = 0; turn < 28 && s.phase !== 'GAMEOVER'; turn++) {
        // half the shots aim at a toy when one is on the board, as a player would
        const toy = [...s.locks.filter((L) => !L.spent), ...s.loops, ...s.tulips][Math.floor(next() * 3) % 3] ?? [...s.locks.filter((L) => !L.spent), ...s.loops, ...s.tulips][0];
        if (toy && next() < 0.5) s.aimAtPoint(toy.x, toy.y); else s.setAim(-Math.PI + 0.14 + next() * (Math.PI - 0.28));
        expect(s.fireVolley()).toBe(true);
        let t = 0;
        while (s.phase === 'SHOOTING' || s.phase === 'DESCENDING') {
          s.update(1 / 60);
          for (const e of s.drainEvents()) if (e.type in tally) (tally as any)[e.type]++;
          if (++t > 60 * 240) throw new Error(`seed ${seed} turn ${turn} never ended`);
        }
        maxTurnTicks = Math.max(maxTurnTicks, t);
        tally.turns++;
        expect(s.balls.length).toBe(0);
        expect(s.riding.length).toBe(0);
        expect(s.ejects.length).toBe(0);
      }
    }
    console.log('toys soak:', JSON.stringify(tally), `longest turn ${(maxTurnTicks / 60).toFixed(1)}s`);
    expect(tally.lockCapture).toBeGreaterThan(0);
    expect(tally.loopExit).toBeGreaterThan(0);
    expect(tally.tulipCapture).toBeGreaterThan(0);
    expect(tally.reelStop).toBeGreaterThan(0);
  }, 120_000);
});

describe('Syndicate intel', () => {
  it('the telegraphed row is exactly the row that arrives, whatever happens during the turn', () => {
    for (const seed of [3, 17, 4242]) {
      const s = new Sim(seed); s.reset();
      let rnd = seed;
      const next = () => ((rnd = (rnd * 1103515245 + 12345) >>> 0) / 2 ** 32);
      for (let turn = 0; turn < 12 && s.phase !== 'GAMEOVER'; turn++) {
        const plan = JSON.parse(JSON.stringify(s.nextPlan));
        expect(plan.wave).toBe(s.wave + 1);
        const waveBefore = s.wave;
        s.setAim(-Math.PI + 0.14 + next() * (Math.PI - 0.28));
        s.fireVolley();
        let t = 0;
        while (s.phase === 'SHOOTING' || s.phase === 'DESCENDING') { s.update(1 / 60); if (++t > 60 * 240) throw new Error('turn never ended'); }
        if ((s.phase as string) === 'GAMEOVER') break;
        if (s.wave === waveBefore) continue; // a Jade Seal held the Syndicate: no row arrived
        const tag = (o: any, x: { armored?: boolean; vault?: number }) => { if (x.armored) o.armored = true; if (x.vault) o.vault = x.vault; return o; };
        const row0 = [
          ...s.blocks.filter((b) => b.row === 0).map((b) => tag({ col: b.col, kind: 'block', hp: b.maxHp, special: b.special }, b)),
          ...s.pickups.filter((p) => p.row === 0).map((p) => tag({ col: p.col, kind: 'pickup', pickup: p.kind }, p)),
        ].sort((a, b) => a.col - b.col);
        const want = [...plan.cells].sort((a: any, b: any) => a.col - b.col);
        expect(row0).toEqual(want);
      }
    }
  });

  it('rows depend only on the seed, not on how the turns were played', () => {
    const rows = (aim: number) => {
      const s = new Sim(77); s.reset();
      const out: string[] = [];
      for (let turn = 0; turn < 8 && s.phase !== 'GAMEOVER'; turn++) {
        out.push(JSON.stringify(s.nextPlan));
        s.setAim(aim);
        s.fireVolley();
        while (s.phase === 'SHOOTING' || s.phase === 'DESCENDING') s.update(1 / 60);
      }
      return out;
    };
    const a = rows(-0.4), b = rows(-2.6);
    const n = Math.min(a.length, b.length);
    expect(n).toBeGreaterThan(3);
    expect(b.slice(0, n)).toEqual(a.slice(0, n));
  });
});

describe('Golden Tulip + jackpot reels', () => {
  it('a ball that drops in spins the reels, which resolve on real time even after the turn', () => {
    const s = new Sim(31); s.reset(); s.clearBoard(); s.wave = 5; s.ballCount = 1;
    const T = s.placeTulip(4, 7);
    s.drainEvents();
    s.aimAtPoint(T.x, T.y);
    expect(s.previewPath[s.previewPath.length - 1].toy).toBe('tulip');
    s.fireVolley();
    const ev = runTurn(s);
    const cap = ev.filter((e) => e.type === 'tulipCapture');
    expect(cap.length).toBe(1);
    expect(ev.some((e) => e.type === 'reelStart')).toBe(true);
    // the spin may still be on the reels while aiming; keep ticking
    const more: SimEvent[] = [];
    for (let i = 0; i < 60 * 5; i++) { s.update(1 / 60); more.push(...s.drainEvents()); }
    const stop = [...ev, ...more].find((e) => e.type === 'reelStop') as Extract<SimEvent, { type: 'reelStop' }>;
    expect(stop).toBeTruthy();
    const [a, b, c] = stop.result;
    expect(stop.payout !== null).toBe(a === b && b === c);
    expect(s.reels.length).toBe(0);
    expect(s.ballCount).toBe(1); // the pocketed ball is not lost
  });

  it('888 pays the imperial jackpot: score, the front rank struck, Dragon Fever odds for 5 spins', () => {
    const s = new Sim(32); s.reset(); s.clearBoard(); s.wave = 6;
    s.placeTulip(2, 3);
    for (let c = 0; c < 10; c += 2) s.placeBlock(c, 9, 30);
    s.placeBlock(5, 4, 30);
    s.reelRng = () => 0; // win, and the 8
    const spin = s.queueSpin()!;
    expect(spin.result).toEqual([8, 8, 8]);
    expect(spin.payout).toBe('jackpot');
    const score0 = s.score;
    for (let i = 0; i < 60 * 5 && s.reels.length; i++) s.update(1 / 60);
    expect(s.score - score0).toBeGreaterThanOrEqual(3000);
    expect(s.blocks.map((b) => b.row)).toEqual([4]); // row 9 gone, row 4 untouched
    expect(s.reelFever).toBe(5);
    expect(s.tulips[0].open).toBe(3);
  });

  it('odds: about 1 in 5 spins win (1 in 2 in Dragon Fever); a payout always shows a triple', () => {
    const s = new Sim(33); s.reset();
    let wins = 0, reaches = 0;
    const N = 20000;
    for (let i = 0; i < N; i++) {
      s.reels = [];
      const sp = s.queueSpin()!;
      const [a, b, c] = sp.result;
      expect(sp.payout !== null).toBe(a === b && b === c);
      if (sp.payout) wins++; else if (sp.reach) { reaches++; expect(a).toBe(b); expect(c).not.toBe(a); }
    }
    expect(Math.abs(wins / N - 0.2)).toBeLessThan(0.015);
    expect(reaches / N).toBeGreaterThan(0.2);
    s.reelFever = 1e9;
    let fw = 0;
    for (let i = 0; i < N; i++) { s.reels = []; if (s.queueSpin()!.payout) fw++; }
    expect(Math.abs(fw / N - 0.5)).toBeLessThan(0.02);
  });

  it('the hold is four deep behind the spinning reel', () => {
    const s = new Sim(34); s.reset();
    for (let i = 0; i < 5; i++) expect(s.queueSpin()).not.toBeNull();
    expect(s.queueSpin()).toBeNull();
  });
});

describe('Syndicate agents', () => {
  it('sabotage halves a telegraphed tile, pulls its fuse, and it arrives cracked', () => {
    const s = new Sim(5); s.reset();
    s.agents = 2;
    const plan = s.nextPlan!;
    plan.cells.push({ col: 99, kind: 'pickup', pickup: 'plus1' }); // a non-block cell can't be sabotaged
    expect(s.sabotage(99)).toBe(false);
    plan.cells.pop();
    const cell = plan.cells.find((c) => c.kind === 'block')!;
    cell.hp = 9; cell.special = 'bomb_area';
    expect(s.sabotage(cell.col)).toBe(true);
    expect(cell.hp).toBe(4);
    expect(cell.special).toBe(null);
    expect(s.agents).toBe(1);
    expect(s.sabotage(cell.col)).toBe(false); // once per tile
    s.setAim(-0.3); s.fireVolley();
    expect(s.sabotage(cell.col)).toBe(false); // only while aiming
    while (s.phase === 'SHOOTING' || s.phase === 'DESCENDING') s.update(1 / 60);
    const b = s.blocks.find((x) => x.row === 0 && x.col === cell.col)!;
    expect(b.hp).toBe(4);
    expect(b.maxHp).toBe(9);
    expect(b.special).toBe(null);
  });

  it('a defector joins with each new dynasty (intel on), not in legacy mode', () => {
    for (const intel of [true, false]) {
      const s = new Sim(8); s.intel = intel; s.reset();
      for (let w = 1; w < 7; w++) s.applyDynastyForWave(w, true);
      expect(s.agents).toBe(intel ? 2 : 0); // waves 3 and 6
    }
  });
});
