import { describe, expect, it } from 'vitest';
import { Sim } from '../src/sim/sim';
import { CELL, CHEST_ORBS, KEG_DMG, VAULT_CORNER, VAULT_EDGE } from '../src/sim/constants';
import type { PickupKind } from '../src/sim/types';

/** Finish whatever is in flight: the volley, then the descent. */
function settle(s: Sim) {
  for (let f = 0; f < 60 * 120 && s.phase !== 'AIMING' && s.phase !== 'GAMEOVER'; f++) s.update(1 / 60);
}

/** End turns without firing a ball (fire, recall at once): the board only advances. */
function skipTurn(s: Sim) {
  s.fireVolley();
  s.recallVolley();
  settle(s);
}

/** One ball straight up column `col` (the lane a pickup in that column sits in). */
function shootColumn(s: Sim, col: number, balls = 1) {
  s.ballCount = balls;
  s.launchX = col * CELL + CELL / 2;
  s.setAim(-Math.PI / 2);
  s.fireVolley();
  settle(s);
}

function treasureBoard(kind: PickupKind) {
  const s = new Sim(9); s.reset(); s.clearBoard();
  s.wave = 10;
  s.placePickup(4, 6, kind);
  return s;
}

describe('escalation: difficulty', () => {
  it('tiles get tougher with the wave; legacy mode keeps the legacy formula', () => {
    const s = new Sim(1); s.reset();
    expect(s.baseHp(3)).toBe(Math.max(2, Math.round(3 * 1.45 + 2)));
    for (let w = 6; w < 80; w++) expect(s.baseHp(w + 1)).toBeGreaterThanOrEqual(s.baseHp(w));
    expect(s.hpScale(60)).toBeGreaterThan(1.1);
    s.escalation = false;
    for (const w of [1, 10, 40]) expect(s.baseHp(w)).toBe(Math.max(2, Math.round(w * 1.45 + 2)));
    expect(s.blastDamage()).toBe(Math.max(4, Math.ceil(s.wave * 1.8 + 4)));
  });

  it('later rows are denser than early ones', () => {
    const s = new Sim(1); s.reset();
    const blocks = (w: number) => {
      let n = 0;
      for (let k = 0; k < 400; k++) n += s.planWaveRow(w, false, (() => { let a = k * 7919 + w; return () => ((a = (a * 1103515245 + 12345) >>> 0) / 2 ** 32); })()).cells.filter((c) => c.kind === 'block').length;
      return n / 400;
    };
    expect(blocks(40)).toBeGreaterThan(blocks(4) + 1);
  });
});

describe('escalation: vaults', () => {
  it('the Syndicate builds a 3x3 iron vault round a treasure, one row per turn, as telegraphed', () => {
    for (const seed of [2, 31, 500]) {
      const s = new Sim(seed); s.reset();
      let vaultId = 0;
      for (let t = 0; t < 10 && !vaultId; t++) {
        skipTurn(s);
        const count = new Map<number, number>();
        for (const b of s.blocks) if (b.armored) count.set(b.vault!, (count.get(b.vault!) || 0) + 1);
        for (const [id, n] of count) if (n === 8) vaultId = id;
      }
      expect(vaultId, `seed ${seed}: a vault by wave 12`).toBeGreaterThan(0);
      const walls = s.blocks.filter((b) => b.vault === vaultId && b.armored);
      expect(walls.length).toBe(8);
      const rows = walls.map((b) => b.row), cols = walls.map((b) => b.col);
      const r0 = Math.min(...rows), c0 = Math.min(...cols);
      expect(Math.max(...rows) - r0).toBe(2);
      expect(Math.max(...cols) - c0).toBe(2);
      // the treasure sits in the middle, walled in on all four sides
      const mid = { row: r0 + 1, col: c0 + 1 };
      const inside = s.pickups.find((p) => p.vault === vaultId) ?? s.blocks.find((b) => b.vault === vaultId && b.special === 'bomb_keg');
      expect(inside).toBeTruthy();
      expect([inside!.row, inside!.col]).toEqual([mid.row, mid.col]);
      // the edges (the ways in) are heavier than the corners
      const edge = walls.filter((b) => b.row === mid.row || b.col === mid.col);
      const corner = walls.filter((b) => b.row !== mid.row && b.col !== mid.col);
      expect(edge.length).toBe(4);
      expect(Math.min(...edge.map((b) => b.maxHp))).toBeGreaterThan(Math.max(...corner.map((b) => b.maxHp)) * (VAULT_EDGE / VAULT_CORNER) * 0.5);
    }
  });

  it('vaults keep coming as the game goes on', () => {
    const s = new Sim(4); s.reset();
    let parts = 0;
    for (let t = 0; t < 40 && s.phase !== 'GAMEOVER'; t++) {
      skipTurn(s);
      for (const e of s.drainEvents()) if (e.type === 'vault' && e.part === 0) parts++;
      // keep the board from filling up: clear what has come down
      s.blocks = s.blocks.filter((b) => b.row < 6);
    }
    expect(parts).toBeGreaterThanOrEqual(5);
  });
});

describe('escalation: treasures', () => {
  it('War Chest: five more orbs', () => {
    const s = treasureBoard('chest');
    shootColumn(s, 4);
    expect(s.ballCount).toBe(1 + CHEST_ORBS);
  });

  it('Tiger Talisman: the next volley hits for double, and the sightline knows it', () => {
    const s = treasureBoard('tiger');
    shootColumn(s, 4);
    expect(s.tigerCharges).toBe(1);
    s.clearBoard();
    const b = s.placeBlock(4, 3, 10);
    shootColumn(s, 4);
    expect(b.hp).toBe(8);
    expect(s.tigerCharges).toBe(0);
    shootColumn(s, 4);
    expect(b.hp).toBe(7); // back to normal
  });

  it('Jade Seal: the Syndicate does not advance that turn', () => {
    const s = treasureBoard('seal');
    const b = s.placeBlock(0, 2, 5);
    const wave = s.wave;
    shootColumn(s, 4);
    expect(s.wave).toBe(wave);
    expect(b.row).toBe(2);
    expect(s.blocks.filter((x) => x.row === 0).length).toBe(0);
    shootColumn(s, 4); // the seal is spent: the next turn advances
    expect(s.wave).toBe(wave + 1);
    expect(b.row).toBe(3);
  });

  it('Thunder Drum: lightning down its row and column, nowhere else', () => {
    const s = treasureBoard('thunder');
    const sameRow = s.placeBlock(0, 6, 400), sameCol = s.placeBlock(4, 1, 400), elsewhere = s.placeBlock(8, 2, 400);
    const dmg = s.blastDamage();
    shootColumn(s, 4);
    expect(sameRow.hp).toBe(400 - dmg);
    expect(sameCol.hp).toBeLessThanOrEqual(400 - dmg);
    expect(elsewhere.hp).toBe(400);
  });

  it('Powder Keg: a 5x5 blast at one and a half times bomb damage', () => {
    const s = new Sim(9); s.reset(); s.clearBoard();
    s.wave = 10;
    s.placeBlock(4, 6, 1, 'bomb_keg');
    const near = s.placeBlock(6, 4, 500), far = s.placeBlock(7, 6, 500);
    const dmg = Math.ceil(s.blastDamage() * KEG_DMG);
    shootColumn(s, 4);
    expect(near.hp).toBe(500 - dmg);
    expect(far.hp).toBe(500);
  });
});
