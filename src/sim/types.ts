export type Phase = 'AIMING' | 'SHOOTING' | 'DESCENDING' | 'GAMEOVER';
/** bomb_keg: a vault's powder keg (5x5 blast). */
export type BombKind = 'bomb_area' | 'bomb_row' | 'bomb_keg';
/**
 * Treasures sit inside Syndicate vaults (escalation): chest +5 orbs, tiger = the next volley hits for
 * double, seal = the Syndicate skips its next advance, thunder = lightning down the drum's row and
 * column. (The fifth treasure, the powder keg, is a block: special 'bomb_keg'.)
 */
export type TreasurePickup = 'chest' | 'tiger' | 'seal' | 'thunder';
export type TreasureKind = TreasurePickup | 'keg';
export type PickupKind = 'plus1' | 'plus2' | 'plus3' | 'split2' | 'split3' | TreasurePickup;
export const TREASURE_PICKUPS: readonly PickupKind[] = ['chest', 'tiger', 'seal', 'thunder'];

export interface Block {
  id: number;
  col: number;
  row: number;
  x: number;      // top-left, logical units
  y: number;
  startY: number;
  targetY: number;
  hp: number;
  maxHp: number;
  special: BombKind | null;
  /** Iron-bound wall of a Syndicate vault (escalation). */
  armored?: boolean;
  /** The vault this block belongs to (walls and keg). */
  vault?: number;
}

export interface Pickup {
  id: number;
  col: number;
  row: number;
  x: number;      // centre
  y: number;
  startY: number;
  targetY: number;
  kind: PickupKind;
  hitsThisTurn: number;
  /** The vault this treasure sits in. */
  vault?: number;
}

/**
 * Jade Dragon Pagoda: a ball lock toy (Phase 6). It sits in a grid cell and descends with the rows.
 * Balls that reach its mouth are held; the third one wakes the dragon (multiball). A lock that
 * drifts into the danger rows with balls inside breaks open at the next volley (jailbreak).
 */
export interface Lock {
  id: number;
  col: number;
  row: number;
  x: number;      // centre
  y: number;
  startY: number;
  targetY: number;
  held: number;
  capacity: number;
  /** Released this turn; removed at turn end. */
  spent: boolean;
  /** Reached the danger rows holding balls: breaks open when the next volley starts. */
  jailbreak: boolean;
}

/**
 * Bund Clock-Tower Loop: a ball that reaches the tower rides a chrome wireform spiral round it and
 * is fired back up the table, faster. Each ride advances the tower clock; at midnight it pays out.
 */
/** One cell of a planned wave row: what the Syndicate will send down that column. */
export interface RowPlanCell {
  col: number; kind: 'block' | 'pickup'; hp?: number; special?: BombKind | null; pickup?: PickupKind;
  /** An agent got to this tile before it shipped: hp halved, fuse pulled; origHp is what it was. */
  sabotaged?: boolean; origHp?: number;
  /** Part of a vault: iron-bound walls round a treasure. */
  armored?: boolean; vault?: number;
}
/** A wave row decided before it arrives (Syndicate intel shows it one turn ahead). */
export interface RowPlan {
  wave: number; cells: RowPlanCell[];
  /** This row carries part of a vault: 0 = its bottom wall, 1 = the treasure row, 2 = the top wall. */
  vault?: { id: number; col: number; part: number; treasure: TreasureKind };
}

/** Golden Tulip start pocket (pachinko): a ball that drops in starts a jackpot-reel spin. */
export interface Tulip {
  id: number; col: number; row: number; x: number; y: number; startY: number; targetY: number;
  /** Turns left with the petals wide open (bigger mouth), after a sevens/jackpot win. */
  open: number;
}
export type ReelPayout = 'jackpot' | 'sevens' | 'strike' | 'orbs' | 'agent';
/** One jackpot-reel spin: decided when the ball drops in, revealed when the reels stop. */
export interface ReelSpin {
  id: number; result: [number, number, number]; reach: boolean; payout: ReelPayout | null;
  t: number; dur: number; fever: boolean; started: boolean;
}

export interface Loop {
  id: number;
  col: number;
  row: number;
  x: number;
  y: number;
  startY: number;
  targetY: number;
  /** Rides taken this turn; at LOOP_TURN_CAP the wireform jams until the next volley. */
  rides: number;
}

/** A ball on a loop's wireform (out of play until it is fired back out). */
export interface Ride { ball: Ball; loop: number; t: number; dur: number; index: number }

export interface Ball {
  id: number;
  x: number;
  y: number;
  /** Position at the start of the current tick (render interpolation). */
  px: number;
  py: number;
  vx: number;
  vy: number;
  speedBoost: number;
  hitPickups: Set<number>;
  age: number;
  /** Ball this one was split from (0 = launched). */
  parent: number;
  /** Home-rush speed multiplier (0 = not rushing). Set once the path home provably can't hit anything. */
  rush?: number;
  /** Direction signature at the last home-rush check (re-check only after a bounce). */
  rushChk?: number;
}

export interface PreviewPoint { x: number; y: number; bounce: number; isFloor?: boolean; blockId?: number | null; /** The path ends in a toy that takes the ball. */ toy?: 'lock' | 'loop' | 'tulip' }

/** Everything the renderer and audio react to. Positions are logical board units. */
export type SimEvent =
  | { type: 'ballLaunch'; ball: number; x: number; y: number; vx: number; vy: number }
  | { type: 'ballReturn'; ball: number; x: number; y: number; first: boolean }
  | { type: 'ballRush'; ball: number; x: number; y: number; vx: number; vy: number }
  | { type: 'wallHit'; ball: number; x: number; y: number; nx: number; ny: number; speed: number }
  | { type: 'blockHit'; ball: number; block: number; x: number; y: number; cx: number; cy: number; nx: number; ny: number;
      hpBefore: number; hp: number; maxHp: number; speed: number; speedBoost: number; row: number; col: number; special: BombKind | null; combo: number }
  | { type: 'blockShatter'; ball: number; block: number; cx: number; cy: number; maxHp: number; row: number; col: number;
      special: BombKind | null; dangerLevel: number; speed: number; speedBoost: number }
  | { type: 'pickupHit'; ball: number; pickup: number; kind: PickupKind; x: number; y: number; hits: number; bonus: number;
      fwTier: number; turnFever: number; speedBoost: number }
  | { type: 'split'; ball: number; pickup: number; x: number; y: number; children: number[]; copies: number }
  | { type: 'bomb'; block: number; kind: BombKind; cx: number; cy: number; row: number; col: number; blastDmg: number;
      turnFever: number; chained: boolean }
  | { type: 'blastDamage'; block: number; cx: number; cy: number; hp: number; destroyed: boolean; special: BombKind | null }
  | { type: 'lockSpawn'; lock: number; x: number; y: number; col: number; row: number }
  | { type: 'lockCapture'; ball: number; lock: number; x: number; y: number; bx: number; by: number; held: number; capacity: number; speed: number }
  | { type: 'multiball'; lock: number; x: number; y: number; balls: number; bonus: number; jailbreak: boolean }
  | { type: 'lockEject'; ball: number; lock: number; x: number; y: number; vx: number; vy: number; index: number; total: number }
  | { type: 'loopSpawn'; loop: number; x: number; y: number; col: number; row: number }
  | { type: 'loopEnter'; ball: number; loop: number; x: number; y: number; dur: number }
  | { type: 'loopExit'; ball: number; loop: number; x: number; y: number; vx: number; vy: number; hour: number; combo: number }
  | { type: 'midnight'; loop: number; x: number; y: number; bonusBalls: number }
  | { type: 'clutch'; cx: number; cy: number; dangerLevel: number; fireJitter: number; turnFever: number }
  | { type: 'floatText'; x: number; y: number; text: string; color: string }
  | { type: 'announce'; slot: 'dragon' | 'warrior' | 'maiden' | 'sage'; message: string }
  | { type: 'turnStart'; balls: number; angle: number; x: number }
  | { type: 'turnEnd'; downgradePct: number; blocksCleared: number; verdict: 'upbeat' | 'downbeat' | 'neutral'; wave: number }
  | { type: 'waveSpawned'; wave: number; row: number }
  | { type: 'intel'; plan: RowPlan }
  | { type: 'tulipSpawn'; tulip: number; x: number; y: number; col: number; row: number }
  | { type: 'agentRecruited'; agents: number; source: 'dynasty' | 'reels' }
  | { type: 'sabotage'; col: number; hpBefore: number; hpAfter: number; defused: boolean; agents: number }
  | { type: 'tulipBump'; ball: number; tulip: number; x: number; y: number; speed: number }
  | { type: 'tulipCapture'; ball: number; tulip: number; x: number; y: number; hold: number; queued: boolean; speed: number }
  | { type: 'reelStart'; spin: number; result: [number, number, number]; reach: boolean; payout: ReelPayout | null; dur: number; hold: number; fever: boolean }
  | { type: 'reelStop'; spin: number; result: [number, number, number]; payout: ReelPayout | null; hold: number; feverSpins: number }
  | { type: 'vault'; vault: number; col: number; part: number; treasure: TreasureKind; wave: number }
  | { type: 'treasure'; kind: TreasureKind; x: number; y: number; row: number; col: number }
  | { type: 'thunder'; x: number; y: number; row: number; col: number; blastDmg: number }
  | { type: 'tigerVolley'; damage: number; charges: number }
  | { type: 'sealHold'; wave: number }
  | { type: 'descendDone' }
  | { type: 'dynasty'; index: number; announce: boolean }
  | { type: 'museReveal'; kind: 'princess' | 'heroine'; index: number; forced: boolean }
  | { type: 'heroineRotate'; index: number }
  | { type: 'gameOver'; score: number; wave: number }
  | { type: 'reset' };

export type SimEventOf<T extends SimEvent['type']> = Extract<SimEvent, { type: T }>;
