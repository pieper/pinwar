// Named board set-ups for debugging (pwctl scenario <name>). Each one starts from a seeded reset,
// then places blocks and pickups deterministically, so the same name + seed is reproducible.
import type { Sim } from '../sim/sim';

export const SCENARIOS: Record<string, (sim: Sim) => void> = {
  default: () => {},

  /** A cluster of bombs around the centre line: one straight-up shot chains them. */
  'bomb-chain': (sim) => {
    sim.clearBoard();
    sim.wave = 6;
    for (let c = 1; c < 9; c++) sim.placeBlock(c, 2, 9);
    sim.placeBlock(4, 4, 1, 'bomb_area');
    sim.placeBlock(5, 4, 2, 'bomb_row');
    sim.placeBlock(3, 4, 6, 'bomb_area');
    sim.placeBlock(6, 4, 6);
    for (let c = 2; c < 8; c++) sim.placeBlock(c, 3, 5);
    sim.placeBlock(4, 5, 1, 'bomb_area');
    sim.setAim(-Math.PI / 2);
  },

  /** Blocks one row above the danger line: breaking them launches clutch fireworks. */
  'danger-row': (sim) => {
    sim.clearBoard();
    sim.wave = 8;
    for (let c = 0; c < 10; c++) if (c !== 4) sim.placeBlock(c, 11, 2 + (c % 3));
    for (let c = 0; c < 10; c += 2) sim.placeBlock(c, 10, 4);
    sim.placeBlock(5, 9, 3, 'bomb_area');
    sim.setAim(-Math.PI / 2 + 0.25);
  },

  /** Splitters stacked in the launch lane, sturdy ceiling: a ball storm (squadron test). */
  'split-cascade': (sim) => {
    sim.clearBoard();
    sim.wave = 4;
    sim.ballCount = 12;
    sim.placePickup(5, 9, 'split3');
    sim.placePickup(4, 7, 'split2');
    sim.placePickup(5, 5, 'split3');
    sim.placePickup(6, 3, 'split2');
    for (let c = 0; c < 10; c++) sim.placeBlock(c, 0, 24 + c * 2);
    sim.setAim(-Math.PI / 2 + 0.05);
  },

  /** Treats everywhere and soft blocks: fever fireworks. */
  fever: (sim) => {
    sim.clearBoard();
    sim.wave = 5;
    sim.ballCount = 16;
    const kinds = ['plus1', 'plus2', 'plus3', 'split2', 'split3'] as const;
    for (let r = 2; r < 9; r += 2) for (let c = (r / 2) % 2; c < 10; c += 2) sim.placePickup(c, r, kinds[(r + c) % kinds.length]);
    for (let r = 1; r < 9; r += 2) for (let c = 0; c < 10; c += 2) sim.placeBlock(c + ((r >> 1) % 2), r, 2 + ((r + c) % 4));
    sim.setAim(-Math.PI / 2 - 0.3);
  },

  /** A Jade Dragon lock one ball from waking, in the launch lane under a ceiling of tiles: multiball. */
  'dragon-lock': (sim) => {
    sim.clearBoard();
    sim.wave = 7;
    sim.ballCount = 8;
    for (let c = 0; c < 10; c++) sim.placeBlock(c, 1, 6 + (c % 4) * 3);
    for (let c = 1; c < 9; c += 2) sim.placeBlock(c, 3, 4 + c);
    sim.placePickup(2, 5, 'plus2');
    sim.placePickup(7, 5, 'split2');
    const L = sim.placeLock(4, 7, undefined, 2);
    sim.aimAtPoint(L.x, L.y);
  },

  /** A clock tower in the lane, one ride from midnight, with a lock beside it. */
  'golden-tulip': (sim) => {
    sim.clearBoard();
    sim.wave = 5;
    sim.ballCount = 8;
    for (let c = 0; c < 10; c++) sim.placeBlock(c, 1, 6 + (c % 4) * 3);
    for (let c = 1; c < 10; c += 2) sim.placeBlock(c, 9, 12);
    const T = sim.placeTulip(4, 6);
    sim.aimAtPoint(T.x, T.y);
  },
  'clock-tower': (sim) => {
    sim.clearBoard();
    sim.wave = 6;
    sim.ballCount = 10;
    sim.clockHour = 9;
    for (let c = 0; c < 10; c++) sim.placeBlock(c, 1, 8 + (c % 3) * 4);
    for (let c = 0; c < 10; c += 3) sim.placeBlock(c, 3, 5);
    const O = sim.placeLoop(5, 8);
    sim.placeLock(2, 6, undefined, 1);
    sim.aimAtPoint(O.x, O.y);
  },

  /** An empty lock mid-board for close-ups. */
  'dragon-showcase': (sim) => {
    sim.clearBoard();
    sim.wave = 4;
    for (let c = 0; c < 10; c++) sim.placeBlock(c, 2, 3 + (c % 3));
    sim.placeLock(4, 6, undefined, 1);
    sim.setAim(-Math.PI / 2 - 0.35);
  },

  /** Two Syndicate vaults: a Thunder Drum behind iron in the centre, a Powder Keg to the right. */
  vaults: (sim) => {
    sim.clearBoard();
    sim.wave = 12;
    sim.ballCount = 24;
    for (let c = 0; c < 10; c++) if (c < 2 || c > 8) sim.placeBlock(c, 3, 10 + c);
    sim.placeVault(4, 3, 'thunder');
    sim.placeVault(7, 6, 'keg');
    for (let c = 0; c < 3; c++) sim.placeBlock(c, 6, 14);
    sim.setAim(-Math.PI / 2 - 0.05);
  },
  /** The four treasure pickups in the open, one straight-up shot from each column's lane. */
  treasures: (sim) => {
    sim.clearBoard();
    sim.wave = 10;
    sim.ballCount = 12;
    (['chest', 'tiger', 'seal', 'thunder'] as const).forEach((k, i) => sim.placePickup(1 + i * 2 + (i > 1 ? 1 : 0), 5, k));
    for (let c = 0; c < 10; c++) sim.placeBlock(c, 2, 12);
    sim.setAim(-Math.PI / 2);
  },
  /** One block per HP level along a row: verifies mass -> pitch/wobble (audio + visual). */
  'mass-ladder': (sim) => {
    sim.clearBoard();
    sim.wave = 10;
    const hps = [1, 2, 4, 8, 12, 16, 24, 32, 48, 64];
    hps.forEach((hp, c) => sim.placeBlock(c, 4, hp));
    sim.setAim(-Math.PI / 2);
  },
};

export function loadScenario(sim: Sim, name: string, seed?: number) {
  const fn = SCENARIOS[name];
  if (!fn) throw new Error(`unknown scenario '${name}' (have: ${Object.keys(SCENARIOS).join(', ')})`);
  sim.reset(seed ?? sim.seed);
  fn(sim);
  sim.updatePreview();
}
