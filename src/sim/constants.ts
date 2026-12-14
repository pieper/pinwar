// Board geometry & tuning — identical to legacy/imperial_ricochet_2d.html (parity reference).
export const COLS = 10;
export const ROWS = 13;
export const CELL = 44;
export const LOGICAL_W = COLS * CELL; // 440
export const TOP_OFFSET = 14;
export const LOGICAL_H = 590;
export const LAUNCH_Y = LOGICAL_H - 18; // 572
export const DANGER_ROW = 12;
export const BALL_R = 5.5;
export const BASE_BALL_SPEED = 560;
export const MAX_PREVIEW_BOUNCES = 8;
export const MAX_ACTIVE_BALLS = 95;
export const PICKUP_R = 14;
export const VOLLEY_INTERVAL = 0.052;
export const BLOCK_PAD = 2.0;
export const SUBSTEPS = 3;
/** The sim ticks at a fixed 60 Hz (legacy behaviour at 60 fps), independent of render rate. */
export const TICK_DT = 1 / 60;
export const AIM_MIN = -Math.PI + 0.14;
export const AIM_MAX = -0.14;
export const PRINCESS_COUNT = 16;
export const HEROINE_COUNT = 8;
export const DYNASTY_MIN_WAVES = [1, 3, 6, 9, 12, 15];

/** Home rush: balls whose way home is provably clear accelerate to this multiple of their speed. */
export const RUSH_MAX = 3.2;
/** Rush ramp rate (multiplier units per second of sim time). */
export const RUSH_ACCEL = 9;

/** Jade Dragon Pagoda ball lock (Phase 6 toy). */
export const LOCK_R = 15;
export const LOCK_CAPACITY = 3;
/** Seconds between balls in the dragon-breath release. */
export const EJECT_INTERVAL = 0.065;
/** Bund Clock-Tower Loop (Phase 6 toy). */
export const LOOP_R = 15;
/** Seconds a ball spends on the wireform. */
export const LOOP_RIDE = 0.42;
/** Safety valve: a loop takes at most this many rides per turn, so loop + splitter feedback always ends. */
export const LOOP_TURN_CAP = 12;

// Golden Tulip start pocket + jackpot reels (pachinko)
export const TULIP_R = 12;
export const TULIP_OPEN_R = 19;
/** Spins held in reserve behind the one on the reels (pachinko's four hold lamps). */
export const REEL_HOLD = 4;
export const REEL_DUR = 2.4;
export const REEL_REACH_DUR = 3.9;
/** Win odds per spin, and during Dragon Fever (the post-jackpot probability change). */
export const REEL_P = 0.2;
export const REEL_FEVER_P = 0.5;
export const FEVER_SPINS = 5;

/** When each reel stops (s from spin start). On a reach the third reel crawls for suspense. */
export function reelStopTimes(dur: number, reach: boolean): [number, number, number] {
  return reach ? [0.8, 1.35, dur - 0.15] : [0.8, 1.35, dur - 0.2];
}

// Escalation (difficulty ramp + Syndicate vaults); off in the legacy parity harness.
/** Wave from which tile HP, density and toughness start to climb. */
export const ESC_FROM = 6;
/** HP multiplier per wave past ESC_FROM: 1 + LIN·w + QUAD·w². */
export const ESC_LIN = 0.004;
export const ESC_QUAD = 0;
/** Vault wall HP as multiples of the wave's base HP: the edges (the ways in) and the corners. */
export const VAULT_EDGE = 2.4;
export const VAULT_CORNER = 1.5;
/** Vault treasures: War Chest orbs, Powder Keg blast reach (cells from centre) and damage multiplier. */
export const CHEST_ORBS = 5;
export const KEG_REACH = 2;
export const KEG_DMG = 1.5;
