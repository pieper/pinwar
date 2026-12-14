import { describe, expect, it } from 'vitest';
import { Sim } from '../src/sim/sim';
import { computeTrajectoryPreview } from '../src/sim/preview';
import { BALL_R, CELL, LAUNCH_Y, LOGICAL_W, TOP_OFFSET } from '../src/sim/constants';
import type { Block } from '../src/sim/types';

const block = (id: number, col: number, row: number, hp: number, special: Block['special'] = null): Block => {
  const y = TOP_OFFSET + row * CELL;
  return { id, col, row, x: col * CELL, y, startY: y, targetY: y, hp, maxHp: hp, special };
};

function playTurn(s: Sim, angle: number) {
  s.setAim(angle);
  s.fireVolley();
  for (let f = 0; f < 60 * 150 && s.phase !== 'AIMING' && s.phase !== 'GAMEOVER'; f++) s.update(1 / 60);
}

describe('trajectory preview', () => {
  it('straight up with no blocks: top wall then back to the floor', () => {
    const pts = computeTrajectoryPreview(LOGICAL_W / 2, -Math.PI / 2, []);
    expect(pts.length).toBe(3);
    expect(pts[1].y).toBeCloseTo(BALL_R, 6);
    expect(pts[2].isFloor).toBe(true);
    expect(pts[2].y).toBe(LAUNCH_Y);
  });

  it('a 1-HP block is hit at most once in a path; a sturdy block can be re-hit', () => {
    const walls = [block(1, 4, 3, 1), block(2, 0, 6, 1), block(3, 9, 6, 1)];
    const sturdy = walls.map((b) => ({ ...b, hp: 50, maxHp: 50 }));
    let maxHitsWeak = 0, maxHitsSturdy = 0;
    for (let a = -Math.PI + 0.14; a < -0.14; a += 0.004) {
      const count = (blocks: Block[]) => {
        const pts = computeTrajectoryPreview(LOGICAL_W / 2, a, blocks);
        const n = new Map<number, number>();
        for (const p of pts) if (p.blockId != null) n.set(p.blockId, (n.get(p.blockId) || 0) + 1);
        return Math.max(0, ...n.values());
      };
      maxHitsWeak = Math.max(maxHitsWeak, count(walls));
      maxHitsSturdy = Math.max(maxHitsSturdy, count(sturdy));
    }
    expect(maxHitsWeak).toBe(1);
    expect(maxHitsSturdy).toBeGreaterThanOrEqual(2);
  });

  it('never exceeds 8 bounces', () => {
    const s = new Sim(7); s.reset();
    for (let a = -3.0; a < -0.14; a += 0.1) { s.setAim(a); expect(s.previewPath.length).toBeLessThanOrEqual(9); }
  });
});

describe('bombs', () => {
  it('3x3 area bomb damages neighbours and chains into another bomb', () => {
    const s = new Sim(1); s.reset(); s.wave = 1; s.blocks = [];
    const bomb = block(100, 4, 4, 1, 'bomb_area');
    const n1 = block(101, 5, 4, 3);
    const n2 = block(102, 5, 5, 50, 'bomb_row');   // survives
    const n3 = block(103, 3, 3, 3, 'bomb_row');    // destroyed -> chains a row bomb on row 3
    const far = block(104, 9, 3, 30);              // only reached by the chained row bomb
    const out = block(105, 9, 9, 30);              // untouched
    s.blocks = [n1, n2, n3, far, out];
    s.detonateBomb(bomb);
    const dmg = Math.max(4, Math.ceil(1 * 1.8 + 4)); // 6
    expect(s.blocks.find((b) => b.id === 101)).toBeUndefined();
    expect(s.blocks.find((b) => b.id === 102)!.hp).toBe(50 - dmg);
    expect(s.blocks.find((b) => b.id === 103)).toBeUndefined();
    expect(s.blocks.find((b) => b.id === 104)!.hp).toBe(30 - dmg);
    expect(s.blocks.find((b) => b.id === 105)!.hp).toBe(30);
    const kinds = s.drainEvents().filter((e) => e.type === 'bomb').map((e: any) => [e.kind, e.chained]);
    expect(kinds).toEqual([['bomb_area', false], ['bomb_row', true]]);
  });
});

describe('turn evaluation', () => {
  it('large HP removal is upbeat, tiny removal downbeat', () => {
    const s = new Sim(3); s.reset();
    s.blocks = [block(1, 0, 0, 10), block(2, 1, 0, 10)];
    s.turnStartTotalHp = 20; s.turnStartBlocks = 2;
    s.blocks[0].hp = 2; // removed 8 of 20 = 40%
    s.drainEvents(); s.endTurnAndDescend();
    expect((s.drainEvents().find((e) => e.type === 'turnEnd') as any).verdict).toBe('upbeat');

    const t = new Sim(3); t.reset();
    t.blocks = [block(1, 0, 0, 100)];
    t.turnStartTotalHp = 100; t.turnStartBlocks = 1; t.blocks[0].hp = 95;
    t.drainEvents(); t.endTurnAndDescend();
    expect((t.drainEvents().find((e) => e.type === 'turnEnd') as any).verdict).toBe('downbeat');
  });
});

describe('determinism', () => {
  it('same seed + same aims => identical games', () => {
    const run = () => {
      const s = new Sim(4242); s.reset();
      const angles = [-1.2, -2.0, -0.6, -1.57, -2.6, -0.3, -1.9, -1.1];
      for (const a of angles) playTurn(s, a);
      return JSON.stringify(s.snapshot());
    };
    expect(run()).toBe(run());
  });

  it('the first returning ball sets the next launch x', () => {
    const s = new Sim(9); s.reset();
    playTurn(s, -1.0);
    expect(s.launchX).not.toBe(LOGICAL_W / 2);
    expect(s.launchX).toBeGreaterThanOrEqual(24);
    expect(s.launchX).toBeLessThanOrEqual(LOGICAL_W - 24);
  });
});

describe('home rush', () => {
  const playTurn = (seed: number, angle: number, rush: boolean) => {
    const s = new Sim(seed); s.homeRush = rush; s.reset();
    s.setAim(angle); s.fireVolley();
    let ticks = 0, rushes = 0;
    while (s.phase === 'SHOOTING' && ticks < 60 * 120) {
      s.update(1 / 60); ticks++;
      for (const e of s.drainEvents()) if (e.type === 'ballRush') rushes++;
    }
    const board = s.blocks.map((b) => `${b.id}:${b.hp}`).join(',') + '|' + s.pickups.map((p) => p.id).join(',');
    return { board, score: s.score, extra: s.ballCount, ticks, rushes };
  };

  it('never changes what gets hit — only how fast the turn ends', () => {
    let totalRushes = 0, fasterTurns = 0, n = 0, ticksOff = 0, ticksOn = 0;
    for (let seed = 1; seed <= 40; seed++) {
      for (const deg of [-35, -62, -90, -118, -150]) {
        const a = playTurn(seed, (deg * Math.PI) / 180, false);
        const b = playTurn(seed, (deg * Math.PI) / 180, true);
        expect(b.board).toBe(a.board);
        expect(b.score).toBe(a.score);
        expect(b.extra).toBe(a.extra);
        expect(b.ticks).toBeLessThanOrEqual(a.ticks);
        totalRushes += b.rushes; fasterTurns += b.ticks < a.ticks ? 1 : 0; n++;
        ticksOff += a.ticks; ticksOn += b.ticks;
      }
    }
    expect(totalRushes).toBeGreaterThan(n); // rushing actually happens
    expect(fasterTurns).toBeGreaterThan(n * 0.5);
    console.log(`home rush: ${totalRushes} rushes over ${n} turns; ${fasterTurns} turns shorter; mean turn ${(ticksOff / n / 60).toFixed(2)}s -> ${(ticksOn / n / 60).toFixed(2)}s`);
  });

  it('a ball fired into an empty lane rushes and lands where it would have', () => {
    const run = (rush: boolean) => {
      const s = new Sim(5); s.homeRush = rush; s.reset(); s.clearBoard(); s.ballCount = 1;
      s.setAim((-70 * Math.PI) / 180); s.fireVolley();
      let landed: number | null = null, t = 0;
      while (s.phase === 'SHOOTING' && t++ < 6000) {
        s.update(1 / 60);
        for (const e of s.drainEvents()) if (e.type === 'ballReturn') landed = e.x;
      }
      return { landed: landed!, t };
    };
    const a = run(false), b = run(true);
    expect(Math.abs(b.landed - a.landed)).toBeLessThan(6);
    expect(b.t).toBeLessThan(a.t * 0.55);
  });
});
