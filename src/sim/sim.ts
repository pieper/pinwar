// Deterministic PinWar simulation — a faithful port of the legacy Imperial Ricochet game logic.
//
// Parity rules (verified by tools/parity): same floating-point operations in the same order, and
// the same sequence of RNG draws (including short-circuit evaluation) as the legacy code with its
// cosmetic randomness removed. Everything presentational leaves the sim as SimEvents.

import {
  AIM_MAX, AIM_MIN, BALL_R, BASE_BALL_SPEED, BLOCK_PAD, CELL, COLS, DANGER_ROW, DYNASTY_MIN_WAVES,
  EJECT_INTERVAL, HEROINE_COUNT, LAUNCH_Y, LOCK_CAPACITY, LOCK_R, LOGICAL_W, LOOP_R, LOOP_RIDE, LOOP_TURN_CAP, MAX_PREVIEW_BOUNCES, MAX_ACTIVE_BALLS, PICKUP_R, PRINCESS_COUNT, RUSH_ACCEL, RUSH_MAX,
  SUBSTEPS, TOP_OFFSET, VOLLEY_INTERVAL,
  FEVER_SPINS, REEL_DUR, REEL_FEVER_P, REEL_HOLD, REEL_P, REEL_REACH_DUR, TULIP_OPEN_R, TULIP_R,
  CHEST_ORBS, ESC_FROM, ESC_LIN, ESC_QUAD, KEG_DMG, KEG_REACH, VAULT_CORNER, VAULT_EDGE,
} from './constants';
import { mulberry32, type Rng } from './rng';
import { computeTrajectoryPreview, raycastCircleVsBox } from './preview';
import type { Ball, Block, BombKind, Lock, Loop, Phase, Pickup, PickupKind, PreviewPoint, Ride, RowPlan, RowPlanCell, ReelPayout, ReelSpin, SimEvent, TreasureKind, Tulip } from './types';

/** What each vault treasure is called when it is announced. */
export const TREASURE_NAMES: Record<TreasureKind, string> = {
  chest: 'WAR CHEST (+5 orbs)', tiger: 'TIGER TALISMAN (next volley hits ×2)', seal: 'JADE SEAL (halts their next advance)',
  thunder: 'THUNDER DRUM (lightning down its row & column)', keg: 'POWDER KEG (5×5 blast)',
};

export class Sim {
  rng: Rng;
  seed: number;

  phase: Phase = 'AIMING';
  wave = 1;
  score = 0;
  ballCount = 10;
  pendingExtraBalls = 0;
  blocksBroken = 0;
  speedMult = 1;

  dynastyIndex = 0;
  princessIndex = 0;
  heroineIndex = 0;
  musesUnlocked = 2;
  nextMuseBlockThreshold = 3;

  launchX = LOGICAL_W / 2;
  nextLaunchX: number | null = null;
  aimAngle = -Math.PI / 2;
  previewPath: PreviewPoint[] = [];

  volleyRemaining = 0;
  volleyTimer = 0;
  volleyAngle = -Math.PI / 2;

  blocks: Block[] = [];
  pickups: Pickup[] = [];
  balls: Ball[] = [];
  locks: Lock[] = [];
  /** Dragon-breath releases in progress (balls leave the mouth one at a time). */
  ejects: Array<{ lock: number; x: number; y: number; total: number; i: number; timer: number; boost: number }> = [];
  locksSpawned = 0;
  loops: Loop[] = [];
  riding: Ride[] = [];
  loopsSpawned = 0;
  /** Clock-tower hour (0..11); twelve rides strike midnight. */
  clockHour = 0;
  loopsThisTurn = 0;

  turnStartTotalHp = 0;
  turnStartBlocks = 0;
  turnFever = 0;
  hitCombo = 0;
  descendProgress = 0;

  /** Sim clock (s) and tick counter. */
  time = 0;
  tick = 0;
  turn = 0;

  /**
   * Home rush: once a ball's remaining path to the floor (straight line with wall bounces) cannot
   * touch any block or pickup, it accelerates home. Pure kinematics, no RNG — but it changes which
   * ball returns first, so the legacy parity harness turns it off.
   */
  homeRush = true;
  /**
   * Split lineage: a splitter's children inherit every pickup their parent already touched, so a
   * family can't re-trigger the same splitters. Legacy children remember only the splitter that made
   * them, which lets two splitters on an empty board feed each other forever (≈300 splits per 10 s
   * against ≈330 returns: the turn never ends). The parity harness turns this off.
   */
  splitLineage = true;
  /**
   * Pinball toys (the Jade Dragon lock). They draw from their own RNG stream, so the legacy wave
   * sequence is untouched, but captured balls change the game; the parity harness turns them off.
   */
  toys = true;
  toyRng: Rng;
  /**
   * Syndicate intel: wave rows come from their own stream and are planned a turn ahead, so the
   * telegraph can show what is coming (and play can't perturb it). Legacy draws rows from the shared
   * stream at spawn time; the parity harness turns this off.
   */
  intel = true;
  waveRng: Rng;
  nextPlan: RowPlan | null = null;
  /** Agents inside the Syndicate: each can sabotage one tile of the telegraphed row. */
  agents = 0;
  /** Golden Tulip start pockets and the jackpot reels they feed (toys; own RNG stream). */
  tulips: Tulip[] = [];
  tulipsSpawned = 0;
  /** reels[0] is on the reels (once started); the rest are held spins. */
  reels: ReelSpin[] = [];
  reelRng: Rng;
  /** Dragon Fever: spins left at the raised (post-jackpot) odds. */
  reelFever = 0;
  /**
   * Escalation: past the early eras the Syndicate's tiles get tougher and denser, and it starts
   * building vaults: iron-bound walls round a treasure, so breaking in is a choice worth aiming for.
   * Rows still come only from the intel stream (vaults need intel). The parity harness turns it off.
   */
  escalation = true;
  /** HP a ball's hit removes this volley (2 under the Tiger Talisman). */
  volleyDamage = 1;
  /** Tiger Talismans waiting for the next volley. */
  tigerCharges = 0;
  /** Jade Seal taken: the Syndicate does not advance at the end of this turn. */
  sealed = false;
  /** Planned rows of a vault still to come (bottom wall first). */
  private formation: RowPlan[] = [];
  nextVaultWave = 5;
  vaultsBuilt = 0;
  /** HP multiplier coefficients (linear, quadratic per wave past ESC_FROM); tunable for balance runs. */
  escCurve: [number, number] = [ESC_LIN, ESC_QUAD];
  private nextSpinId = 1;
  private nextEntityId = 1;
  private nextBallId = 1;
  private events: SimEvent[] = [];

  constructor(seed = 1) {
    this.seed = seed >>> 0;
    this.rng = mulberry32(this.seed);
    this.toyRng = mulberry32((this.seed ^ 0x5bd1e995) >>> 0);
    this.waveRng = mulberry32((this.seed ^ 0x2545f491) >>> 0);
    this.reelRng = mulberry32((this.seed ^ 0x68e31da4) >>> 0);
  }

  emit(e: SimEvent) { this.events.push(e); }
  drainEvents(): SimEvent[] { const e = this.events; this.events = []; return e; }

  // ------------------------------------------------------------------ lifecycle
  reset(seed?: number) {
    if (seed !== undefined) { this.seed = seed >>> 0; this.rng = mulberry32(this.seed); }
    this.toyRng = mulberry32((this.seed ^ 0x5bd1e995) >>> 0);
    this.waveRng = mulberry32((this.seed ^ 0x2545f491) >>> 0);
    this.reelRng = mulberry32((this.seed ^ 0x68e31da4) >>> 0);
    this.nextPlan = null;
    this.agents = 0;
    this.volleyDamage = 1;
    this.tigerCharges = 0;
    this.sealed = false;
    this.formation = [];
    this.nextVaultWave = 5;
    this.vaultsBuilt = 0;
    this.tulips = [];
    this.tulipsSpawned = 0;
    this.reels = [];
    this.reelFever = 0;
    this.phase = 'AIMING';
    this.wave = 1;
    this.score = 0;
    this.ballCount = 10;
    this.pendingExtraBalls = 0;
    this.blocksBroken = 0;

    this.dynastyIndex = 0;
    this.princessIndex = 0;
    this.heroineIndex = 0;
    this.musesUnlocked = 2;
    this.nextMuseBlockThreshold = 3;

    this.launchX = LOGICAL_W / 2;
    this.nextLaunchX = null;
    this.aimAngle = -Math.PI / 2;
    this.previewPath = [];

    this.blocks = [];
    this.pickups = [];
    this.balls = [];
    this.locks = [];
    this.ejects = [];
    this.locksSpawned = 0;
    this.loops = [];
    this.riding = [];
    this.loopsSpawned = 0;
    this.clockHour = 0;
    this.loopsThisTurn = 0;
    this.turnFever = 0;
    this.hitCombo = 0;
    this.turn = 0;
    this.volleyRemaining = 0;

    this.emit({ type: 'reset' });
    this.applyDynastyForWave(1, false);
    this.spawnWaveRow(1, true);
    this.spawnWaveRow(0, true);
    if (this.intel) this.planNext();
    this.updatePreview();
  }

  // ------------------------------------------------------------------ aiming
  updatePreview() {
    this.previewPath = computeTrajectoryPreview(this.launchX, this.aimAngle, this.blocks, MAX_PREVIEW_BOUNCES, LAUNCH_Y, this.tigerCharges > 0 ? 2 : 1);
    if (this.locks.length || this.loops.length || this.tulips.length) this.clipPreviewAtToys();
  }

  /** The sightline stops where a ball would drop into a lock (it never bounces on from there). */
  private clipPreviewAtToys() {
    const pts = this.previewPath;
    const R = BALL_R + LOCK_R;
    for (let k = 0; k + 1 < pts.length; k++) {
      const a = pts[k], b = pts[k + 1];
      const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1e-6;
      const ux = dx / len, uy = dy / len;
      let bestT = Infinity, bestLoop: Loop | null = null, bestTulip = false;
      const entry = (cx: number, cy: number, r: number) => {
        // ray vs circle: first entry along the segment
        const fx = a.x - cx, fy = a.y - cy;
        const bq = fx * ux + fy * uy, c = fx * fx + fy * fy - r * r;
        const disc = bq * bq - c;
        if (disc < 0) return Infinity;
        const t = -bq - Math.sqrt(disc);
        return t >= 0 && t <= len ? t : Infinity;
      };
      for (const L of this.locks) {
        if (L.spent || L.held >= L.capacity) continue;
        const t = entry(L.x, L.y, R);
        if (t < bestT) { bestT = t; bestLoop = null; bestTulip = false; }
      }
      for (const T of this.tulips) {
        if (this.tulipClosed()) break;
        const t = entry(T.x, T.y, BALL_R + this.tulipRadius(T));
        if (t < bestT) { bestT = t; bestLoop = null; bestTulip = true; }
      }
      for (const O of this.loops) {
        if (k === 0 && Math.hypot(a.x - O.x, a.y - O.y) < BALL_R + LOOP_R) continue;
        const t = entry(O.x, O.y, BALL_R + LOOP_R);
        if (t < bestT) { bestT = t; bestLoop = O; bestTulip = false; }
      }
      if (bestT < Infinity) {
        const hit: PreviewPoint = { x: a.x + ux * bestT, y: a.y + uy * bestT, bounce: k + 1, toy: bestLoop ? 'loop' : bestTulip ? 'tulip' : 'lock' };
        let path = pts.slice(0, k + 1).concat([hit]);
        if (bestLoop) {
          // the tower fires the ball straight back up: show where it goes from there
          const rest = MAX_PREVIEW_BOUNCES - (k + 1);
          if (rest > 0) {
            const cont = computeTrajectoryPreview(bestLoop.x, -Math.PI / 2, this.blocks, rest, bestLoop.y);
            path = path.concat(cont.slice(1).map((p) => ({ ...p, bounce: p.bounce + k + 1 })));
          }
        }
        this.previewPath = path;
        return;
      }
    }
  }

  setAim(angle: number) {
    this.aimAngle = Math.max(AIM_MIN, Math.min(AIM_MAX, angle));
    this.updatePreview();
  }

  /** Legacy updateAimFromPointer: aim at a board point (logical units). */
  aimAtPoint(px: number, py: number) {
    const dx = px - this.launchX;
    const dy = Math.min(-24, py - LAUNCH_Y);
    this.setAim(Math.atan2(dy, dx));
  }

  nudgeAim(delta: number) { this.setAim(this.aimAngle + delta); }

  fireVolley() {
    if (this.phase !== 'AIMING') return false;
    this.turnStartTotalHp = this.blocks.reduce((sum, b) => sum + b.hp, 0);
    this.turnStartBlocks = this.blocks.length;
    this.phase = 'SHOOTING';
    this.volleyRemaining = this.ballCount;
    this.volleyTimer = 0;
    this.volleyAngle = this.aimAngle;
    this.nextLaunchX = null;
    this.turnFever = 0;
    this.hitCombo = 0;
    this.turn++;
    this.volleyDamage = 1;
    if (this.tigerCharges > 0) {
      this.tigerCharges--;
      this.volleyDamage = 2;
      this.emit({ type: 'tigerVolley', damage: 2, charges: this.tigerCharges });
      this.emit({ type: 'announce', slot: 'warrior', message: '🐯 TIGER TALISMAN — every hit this volley strikes twice!' });
    }
    this.emit({ type: 'turnStart', balls: this.ballCount, angle: this.aimAngle, x: this.launchX });
    for (const L of this.locks) if (L.jailbreak && !L.spent && L.held > 0) this.releaseLock(L, true);
    this.loopsThisTurn = 0;
    for (const O of this.loops) O.rides = 0;
    return true;
  }

  recallVolley() {
    if (this.phase !== 'SHOOTING') return;
    this.volleyRemaining = 0;
    this.ejects = [];
    for (const r of this.riding) this.emit({ type: 'ballReturn', ball: r.ball.id, x: r.ball.x, y: r.ball.y, first: false });
    this.riding = [];
    for (const b of this.balls) this.emit({ type: 'ballReturn', ball: b.id, x: b.x, y: b.y, first: false });
    this.balls = [];
    this.endTurnAndDescend();
  }

  // ------------------------------------------------------------------ waves
  /**
   * Decide a wave row (pure: the board is not touched). The RNG draws are exactly the legacy
   * spawnWaveRow's, in the same order, so with intel off the legacy sequence is reproduced.
   * `occupied` reports cells already taken in the target row (legacy checks the live board).
   */
  planWaveRow(wave: number, isInitial: boolean, rnd: Rng, occupied: (col: number) => boolean = () => false): RowPlan {
    const esc = this.escalation;
    const baseHp = this.baseHp(wave, isInitial);
    // escalation: 0 through the early eras, 1 once the Syndicate is at full strength
    const ramp = esc ? this.ramp(wave) : 0;
    const pattern = wave % 4;
    const cells: RowPlanCell[] = [];
    let placedPickup = false;
    let placedBomb = false;

    for (let col = 0; col < COLS; col++) {
      let spawnChance = 0.56;
      if (pattern === 1 && (col === 0 || col === COLS - 1 || col === 4 || col === 5)) spawnChance = 0.85;
      if (pattern === 2 && col % 2 === 0) spawnChance = 0.82;
      if (pattern === 3 && (col >= 2 && col <= 7)) spawnChance = 0.78;
      if (esc) spawnChance = Math.min(0.94, spawnChance + 0.16 * ramp);

      if (rnd() < spawnChance) {
        const isTough = rnd() < 0.22 + 0.12 * ramp;
        let hp = Math.max(1, Math.round(baseHp * (isTough ? 1.65 : (0.75 + rnd() * 0.5))));
        // elite tiles: the odd monster in the later eras
        if (esc && wave >= 12 && rnd() < 0.04 + 0.08 * ramp) hp = Math.round(baseHp * 2.6);
        let special: BombKind | null = null;
        if (!placedBomb && rnd() < 0.13) {
          special = rnd() < 0.52 ? 'bomb_area' : 'bomb_row';
          placedBomb = true;
        }
        cells.push({ col, kind: 'block', hp, special });
      } else if (!placedPickup && rnd() < 0.34) {
        const r = rnd();
        let kind: PickupKind = 'plus1';
        if (r < 0.28) kind = 'split2';
        else if (r < 0.42 && wave >= 2) kind = 'split3';
        else if (r < 0.62) kind = 'plus2';
        else if (r < 0.74 && wave >= 3) kind = 'plus3';
        cells.push({ col, kind: 'pickup', pickup: kind });
        placedPickup = true;
      }
    }

    if (!placedPickup) {
      const emptyCols: number[] = [];
      for (let c = 0; c < COLS; c++) {
        if (!cells.some((x) => x.kind === 'block' && x.col === c) && !occupied(c)) emptyCols.push(c);
      }
      if (emptyCols.length > 0) {
        const c = emptyCols[Math.floor(rnd() * emptyCols.length)];
        const kind: PickupKind = rnd() < 0.42 ? 'split2' : 'plus1';
        cells.push({ col: c, kind: 'pickup', pickup: kind });
      }
    }
    return { wave, cells };
  }

  /** A wave's base tile HP (legacy formula, scaled up by escalation). */
  baseHp(wave: number, isInitial = false) {
    const legacy = Math.max(2, Math.round(wave * 1.45 + (isInitial ? 0 : 2)));
    return this.escalation ? Math.max(2, Math.round((wave * 1.45 + (isInitial ? 0 : 2)) * this.hpScale(wave))) : legacy;
  }

  /** Escalation's HP multiplier: flat through the early eras, then a steepening climb. */
  hpScale(wave: number) {
    if (!this.escalation) return 1;
    const w = Math.max(0, wave - ESC_FROM);
    return 1 + this.escCurve[0] * w + this.escCurve[1] * w * w;
  }

  /** Escalation's density/toughness ramp: 0 until ESC_FROM, 1 thirty waves later. */
  ramp(wave: number) { return Math.max(0, Math.min(1, (wave - ESC_FROM) / 30)); }

  // ------------------------------------------------------------------ vaults (escalation)
  /**
   * Plan a vault: three rows that arrive one per turn, bottom wall first, so it stands on the board
   * as a 3x3 of iron-bound tiles with a treasure in the middle. The edge walls (the only ways in)
   * are the heaviest; the corners are lighter. The rest of each row is an ordinary wave row.
   */
  private planVault(wave: number): RowPlan[] {
    const rnd = this.waveRng;
    const id = ++this.vaultsBuilt;
    const col = 1 + Math.floor(rnd() * (COLS - 2));
    const treasure = this.pickTreasure(wave, rnd);
    // the next one: every 5-7 waves at first, every 3-4 once the Syndicate is at full strength
    const ramp = this.ramp(wave);
    this.nextVaultWave = wave + 3 + Math.round(3 * (1 - ramp)) + Math.floor(rnd() * 2);
    const rows: RowPlan[] = [];
    for (let part = 0; part < 3; part++) {
      const w = wave + part;
      const plan = this.planWaveRow(w, false, rnd);
      plan.cells = plan.cells.filter((c) => Math.abs(c.col - col) > 1);
      const base = this.baseHp(w);
      const wall = (c: number, mul: number): RowPlanCell => ({ col: c, kind: 'block', hp: Math.max(3, Math.round(base * mul)), special: null, armored: true, vault: id });
      if (part === 1) {
        plan.cells.push(wall(col - 1, VAULT_EDGE));
        plan.cells.push(treasure === 'keg'
          ? { col, kind: 'block', hp: 1, special: 'bomb_keg', vault: id }
          : { col, kind: 'pickup', pickup: treasure, vault: id });
        plan.cells.push(wall(col + 1, VAULT_EDGE));
      } else {
        plan.cells.push(wall(col - 1, VAULT_CORNER), wall(col, VAULT_EDGE), wall(col + 1, VAULT_CORNER));
      }
      plan.cells.sort((a, b) => a.col - b.col);
      plan.vault = { id, col, part, treasure };
      rows.push(plan);
    }
    return rows;
  }

  /** Chests matter most early (orbs are scarce); seals and kegs matter more as the pressure builds. */
  private pickTreasure(wave: number, rnd: Rng): TreasureKind {
    const r = this.ramp(wave);
    const weights: Array<[TreasureKind, number]> = [['chest', 3 - 1.5 * r], ['keg', 2], ['thunder', 2], ['tiger', 1.6], ['seal', 1 + 1.6 * r]];
    let x = rnd() * weights.reduce((t, [, w]) => t + w, 0);
    for (const [k, w] of weights) { x -= w; if (x <= 0) return k; }
    return 'chest';
  }

  /** Put a planned row on the board (entity ids in plan order, as legacy assigned them). */
  private placeRow(plan: RowPlan, targetRow: number) {
    const rowY = TOP_OFFSET + targetRow * CELL;
    for (const c of plan.cells) {
      if (c.kind === 'block') {
        const hp = c.hp!;
        const b: Block = {
          id: this.nextEntityId++, col: c.col, row: targetRow,
          x: c.col * CELL, y: rowY, startY: rowY, targetY: rowY,
          hp, maxHp: c.sabotaged ? c.origHp! : hp, special: c.special ?? null,
        };
        if (c.armored) b.armored = true;
        if (c.vault) b.vault = c.vault;
        this.blocks.push(b);
      } else {
        const p = this.makePickup(c.col, targetRow, rowY, c.pickup!);
        if (c.vault) p.vault = c.vault;
        this.pickups.push(p);
      }
    }
    const V = plan.vault;
    if (V) {
      this.emit({ type: 'vault', vault: V.id, col: V.col, part: V.part, treasure: V.treasure, wave: plan.wave });
      if (V.part === 0) this.emit({ type: 'announce', slot: 'dragon', message: `🏯 SYNDICATE VAULT — iron walls rising round a ${TREASURE_NAMES[V.treasure]}. Break in!` });
    }
  }

  /** Plan the next turn's row now, from the intel stream, and tell the telegraph. */
  private planNext() {
    const w = this.wave + 1;
    if (this.escalation && !this.formation.length && w >= this.nextVaultWave) this.formation = this.planVault(w);
    const queued = this.formation.shift();
    this.nextPlan = queued && queued.wave === w ? queued : this.planWaveRow(w, false, this.waveRng);
    if (queued && queued.wave !== w) this.formation = [];
    this.emit({ type: 'intel', plan: this.nextPlan });
  }

  spawnWaveRow(targetRow = 0, isInitial = false) {
    const wave = this.wave;
    const rowY = TOP_OFFSET + targetRow * CELL;
    let plan: RowPlan;
    if (!this.intel) plan = this.planWaveRow(wave, isInitial, this.rng, (c) => this.blocks.some((b) => b.row === targetRow && b.col === c));
    else if (!isInitial && this.nextPlan && this.nextPlan.wave === wave) plan = this.nextPlan;
    else plan = this.planWaveRow(wave, isInitial, this.waveRng);
    this.placeRow(plan, targetRow);

    if (this.toys && !isInitial) { this.maybeSpawnLock(targetRow, rowY); this.maybeSpawnLoop(targetRow, rowY); this.maybeSpawnTulip(targetRow, rowY); }
    this.emit({ type: 'waveSpawned', wave, row: targetRow });
    if (this.intel && !isInitial) this.planNext();
  }

  // ------------------------------------------------------------------ toys: Jade Dragon lock
  /** At most one lock on the board; the first arrives on wave 2, later ones by chance. */
  private maybeSpawnLock(row: number, rowY: number) {
    if (this.locks.length > 0 || this.wave < 2) return;
    const r = this.toyRng();
    if (this.locksSpawned > 0 && r > 0.3) return;
    const free = this.freeCols(row);
    if (!free.length) return;
    // prefer the middle of the board, where volleys pass
    free.sort((a, b) => Math.abs(a - 4.5) - Math.abs(b - 4.5));
    const col = free[Math.min(free.length - 1, Math.floor(this.toyRng() * Math.min(3, free.length)))];
    this.placeLock(col, row, rowY);
  }

  private freeCols(row: number) {
    const free: number[] = [];
    for (let c = 0; c < COLS; c++) {
      if (this.blocks.some((b) => b.row === row && b.col === c) || this.pickups.some((p) => p.row === row && p.col === c)) continue;
      if (this.locks.some((L) => L.row === row && L.col === c) || this.loops.some((L) => L.row === row && L.col === c)) continue;
      if (this.tulips.some((T) => T.row === row && T.col === c)) continue;
      free.push(c);
    }
    return free;
  }

  /** At most one tower on the board; the first rises on wave 4, later ones by chance. */
  private maybeSpawnLoop(row: number, rowY: number) {
    if (this.loops.length > 0 || this.wave < 4) return;
    const r = this.toyRng();
    if (this.loopsSpawned > 0 && r > 0.22) return;
    const free = this.freeCols(row);
    if (!free.length) return;
    const col = free[Math.floor(this.toyRng() * free.length)];
    this.placeLoop(col, row, rowY);
  }

  placeLoop(col: number, row: number, rowY = TOP_OFFSET + row * CELL): Loop {
    const y = rowY + CELL / 2;
    const O: Loop = { id: this.nextEntityId++, col, row, x: col * CELL + CELL / 2, y, startY: y, targetY: y, rides: 0 };
    this.loops.push(O);
    this.loopsSpawned++;
    this.emit({ type: 'loopSpawn', loop: O.id, x: O.x, y: O.y, col, row });
    return O;
  }

  // ------------------------------------------------------------------ toys: Golden Tulip + jackpot reels
  /** At most one tulip; the first blooms on wave 3, later ones by chance. */
  private maybeSpawnTulip(row: number, rowY: number) {
    if (this.tulips.length > 0 || this.wave < 3) return;
    const r = this.toyRng();
    if (this.tulipsSpawned > 0 && r > 0.25) return;
    const free = this.freeCols(row);
    if (!free.length) return;
    const col = free[Math.floor(this.toyRng() * free.length)];
    this.placeTulip(col, row, rowY);
  }

  placeTulip(col: number, row: number, rowY = TOP_OFFSET + row * CELL, open = 0): Tulip {
    const y = rowY + CELL / 2;
    const T: Tulip = { id: this.nextEntityId++, col, row, x: col * CELL + CELL / 2, y, startY: y, targetY: y, open };
    this.tulips.push(T);
    this.tulipsSpawned++;
    this.emit({ type: 'tulipSpawn', tulip: T.id, x: T.x, y: T.y, col, row });
    return T;
  }

  tulipRadius(T: Tulip) { return T.open > 0 ? TULIP_OPEN_R : TULIP_R; }
  /** With every hold lamp lit, the tulips shut until a spin finishes. */
  tulipClosed() { return this.reels.length >= REEL_HOLD + 1; }

  /** Decide a spin now (deterministic in capture order) and hold it until the reels are free. */
  queueSpin(): ReelSpin | null {
    if (this.reels.length >= REEL_HOLD + 1) return null;
    const rnd = this.reelRng;
    const fever = this.reelFever > 0;
    if (fever) this.reelFever--;
    const win = rnd() < (fever ? REEL_FEVER_P : REEL_P);
    let result: [number, number, number];
    let payout: ReelPayout | null = null;
    let reach: boolean;
    const other = (d: number) => ((d - 1 + 1 + Math.floor(rnd() * 8)) % 9) + 1; // any digit but d
    if (win) {
      const r = rnd();
      const d = r < 0.12 ? 8 : r < 0.32 ? 7 : [1, 2, 3, 4, 5, 6, 9][Math.floor(rnd() * 7)];
      result = [d, d, d];
      reach = true;
      payout = d === 8 ? 'jackpot' : d === 7 ? 'sevens' : d % 2 === 0 ? 'strike' : d === 3 ? 'orbs' : 'agent';
    } else {
      const a = 1 + Math.floor(rnd() * 9);
      reach = rnd() < 0.35;
      const b = reach ? a : other(a);
      const c = reach ? other(a) : 1 + Math.floor(rnd() * 9);
      result = [a, b, c];
    }
    const spin: ReelSpin = { id: this.nextSpinId++, result, reach, payout, t: 0, dur: reach ? REEL_REACH_DUR : REEL_DUR, fever, started: false };
    this.reels.push(spin);
    return spin;
  }

  /** Reels run on real (not sped-up) time, in any phase, so a spin can finish while you aim. */
  private stepReels(dt: number) {
    const R = this.reels[0];
    if (!R.started) {
      R.started = true;
      this.emit({ type: 'reelStart', spin: R.id, result: R.result, reach: R.reach, payout: R.payout, dur: R.dur, hold: this.reels.length - 1, fever: R.fever });
    }
    R.t += dt;
    if (R.t < R.dur) return;
    this.reels.shift();
    this.applyPayout(R);
    this.emit({ type: 'reelStop', spin: R.id, result: R.result, payout: R.payout, hold: this.reels.length, feverSpins: this.reelFever });
    // the tulip may have reopened, or a strike changed the board under the sightline
    if (this.phase === 'AIMING') this.updatePreview();
  }

  private applyPayout(R: ReelSpin) {
    if (!R.payout) return;
    const [d] = R.result;
    const T = this.tulips[0];
    const fx = T ? T.x : LOGICAL_W / 2, fy = T ? T.y - 20 : 300;
    const orbs = (n: number) => {
      if (this.phase === 'SHOOTING') this.pendingExtraBalls += n; else this.ballCount += n;
      this.emit({ type: 'floatText', x: fx, y: fy, text: `+${n} ORBS`, color: '#fde68a' });
    };
    const openTulips = (turns: number) => { for (const t of this.tulips) t.open = Math.max(t.open, turns); };
    switch (R.payout) {
      case 'orbs':
        orbs(2);
        this.score += 200;
        this.emit({ type: 'announce', slot: 'maiden', message: `🎰 TRIPLE ${d} — TWO FRESH ORBS FOR THE SQUADRON!` });
        break;
      case 'agent':
        this.score += 200;
        this.recruitAgent('reels');
        this.emit({ type: 'announce', slot: 'sage', message: `🎰 TRIPLE ${d} — AN AGENT INSIDE THE SYNDICATE: TAP A TILE ON THEIR RACK TO SABOTAGE IT` });
        break;
      case 'strike':
        this.score += 200;
        this.dragonStrike();
        this.emit({ type: 'announce', slot: 'dragon', message: `🎰 TRIPLE ${d} — DRAGON STRIKE ON THE FRONT RANK!` });
        break;
      case 'sevens':
        orbs(3);
        this.score += 777;
        openTulips(2);
        this.turnFever += 4;
        this.emit({ type: 'announce', slot: 'maiden', message: '🎰 LUCKY 777 — THREE ORBS & THE TULIP BLOOMS WIDE!' });
        break;
      case 'jackpot':
        this.score += 3000;
        this.turnFever += 8;
        this.reelFever = FEVER_SPINS;
        openTulips(3);
        this.dragonStrike();
        this.emit({ type: 'announce', slot: 'warrior', message: `🎰 888 IMPERIAL JACKPOT — DRAGON FEVER: ${FEVER_SPINS} SPINS AT DOUBLE ODDS!` });
        break;
    }
  }

  recruitAgent(source: 'dynasty' | 'reels') {
    this.agents++;
    this.emit({ type: 'agentRecruited', agents: this.agents, source });
  }

  /**
   * Spend an agent on a telegraphed tile (while aiming): its HP is halved and any fuse pulled.
   * One sabotage per tile. Returns false if there is nothing to do.
   */
  sabotage(col: number): boolean {
    if (this.phase !== 'AIMING' || this.agents <= 0 || !this.nextPlan) return false;
    const cell = this.nextPlan.cells.find((c) => c.col === col);
    if (!cell || cell.kind !== 'block' || cell.sabotaged) return false;
    const hpBefore = cell.hp!;
    const defused = !!cell.special;
    cell.origHp = hpBefore;
    cell.hp = Math.max(1, Math.floor(hpBefore / 2));
    cell.special = null;
    cell.sabotaged = true;
    this.agents--;
    this.emit({ type: 'sabotage', col, hpBefore, hpAfter: cell.hp, defused, agents: this.agents });
    return true;
  }

  /** Destroy every block in the most advanced row (the one nearest the danger line). */
  dragonStrike() {
    if (!this.blocks.length) return;
    const row = Math.max(...this.blocks.map((b) => b.row));
    const chained: Block[] = [];
    for (let i = this.blocks.length - 1; i >= 0; i--) {
      const b = this.blocks[i];
      if (b.row !== row) continue;
      this.score += b.hp * 5;
      b.hp = 0;
      this.emit({ type: 'blastDamage', block: b.id, cx: b.x + CELL / 2, cy: b.y + CELL / 2, hp: 0, destroyed: true, special: b.special });
      this.blocks.splice(i, 1);
      this.blocksBroken++;
      if (b.special) chained.push(b);
    }
    this.checkMuseReveal(false);
    for (const b of chained) this.detonateBomb(b, true);
  }

  private stepRides(simDt: number) {
    for (let i = this.riding.length - 1; i >= 0; i--) {
      const r = this.riding[i];
      r.t += simDt;
      if (r.t < r.dur) continue;
      this.riding.splice(i, 1);
      const O = this.loops.find((o) => o.id === r.loop);
      const b = r.ball;
      const x = O ? O.x : b.x, y = O ? O.y : b.y;
      // fired back up the table, a little faster each loop of the combo
      b.speedBoost = Math.min(1.48, b.speedBoost + 0.2);
      const spd = BASE_BALL_SPEED * b.speedBoost;
      const ang = -Math.PI / 2;
      b.x = x; b.y = y; b.px = x; b.py = y;
      b.vx = Math.cos(ang) * spd; b.vy = Math.sin(ang) * spd;
      b.age = 0; b.rush = 0; b.rushChk = undefined;
      this.balls.push(b);
      this.loopsThisTurn++;
      this.clockHour++;
      this.score += 25 * this.loopsThisTurn;
      this.turnFever++;
      this.emit({ type: 'loopExit', ball: b.id, loop: r.loop, x, y, vx: b.vx, vy: b.vy, hour: this.clockHour % 12, combo: this.loopsThisTurn });
      this.emit({ type: 'floatText', x, y: y - 16, text: this.loopsThisTurn > 1 ? `LOOP COMBO ×${this.loopsThisTurn}` : 'LOOP!', color: '#bae6fd' });
      if (this.clockHour >= 12) {
        this.clockHour = 0;
        const bonus = 2;
        this.pendingExtraBalls += bonus;
        this.score += 1000;
        this.turnFever += 4;
        this.emit({ type: 'midnight', loop: r.loop, x, y, bonusBalls: bonus });
        this.emit({ type: 'floatText', x, y: y - 30, text: `MIDNIGHT! +${bonus} ORBS`, color: '#fde68a' });
        this.emit({ type: 'announce', slot: 'warrior', message: '🕛 THE BUND CLOCK STRIKES MIDNIGHT — +2 ORBS!' });
      }
    }
  }

  placeLock(col: number, row: number, rowY = TOP_OFFSET + row * CELL, held = 0): Lock {
    const y = rowY + CELL / 2;
    const L: Lock = { id: this.nextEntityId++, col, row, x: col * CELL + CELL / 2, y, startY: y, targetY: y, held, capacity: LOCK_CAPACITY, spent: false, jailbreak: false };
    this.locks.push(L);
    this.locksSpawned++;
    this.emit({ type: 'lockSpawn', lock: L.id, x: L.x, y: L.y, col, row });
    return L;
  }

  /** Wake the dragon: the held balls (plus bonus balls unless it is a jailbreak) pour out of its mouth. */
  releaseLock(L: Lock, jailbreak: boolean) {
    const bonus = jailbreak ? 0 : 2 + Math.min(4, Math.floor(this.wave / 4));
    const total = L.held + bonus;
    L.spent = true;
    L.held = 0;
    this.ejects.push({ lock: L.id, x: L.x, y: L.y, total, i: 0, timer: jailbreak ? 0.25 : 0.12, boost: jailbreak ? 1.16 : 1.32 });
    this.turnFever += jailbreak ? 2 : 5;
    if (!jailbreak) this.score += 300;
    this.emit({ type: 'multiball', lock: L.id, x: L.x, y: L.y, balls: total, bonus, jailbreak });
    this.emit({ type: 'floatText', x: L.x, y: L.y - 16, text: jailbreak ? 'JAILBREAK!' : `MULTIBALL ×${total}!`, color: jailbreak ? '#fda4af' : '#6ee7b7' });
    this.emit(jailbreak
      ? { type: 'announce', slot: 'dragon', message: '⛓ THE DRAGON WAKES — LOCKED ORBS BREAK FREE!' }
      : { type: 'announce', slot: 'dragon', message: `🐲 DRAGON-BREATH MULTIBALL — ${total} ORBS UNLEASHED!` });
  }

  private stepEjects(simDt: number) {
    for (let q = this.ejects.length - 1; q >= 0; q--) {
      const e = this.ejects[q];
      e.timer -= simDt;
      while (e.timer <= 0 && e.i < e.total) {
        e.timer += EJECT_INTERVAL;
        // The dragon sweeps its breath across the sky, alternating sides from the centre out.
        const k = e.i;
        const side = k % 2 === 0 ? 1 : -1;
        const step = Math.ceil(k / 2);
        const spread = Math.min(1.25, 0.16 * step + 0.05) * side;
        const ang = -Math.PI / 2 + spread;
        const spd = BASE_BALL_SPEED * e.boost;
        e.i++;
        if (this.balls.length >= MAX_ACTIVE_BALLS) continue;
        const ball: Ball = {
          id: this.nextBallId++, x: e.x, y: e.y, px: e.x, py: e.y,
          vx: Math.cos(ang) * spd, vy: Math.sin(ang) * spd, speedBoost: e.boost, hitPickups: new Set(), age: 0, parent: 0,
        };
        this.balls.push(ball);
        this.emit({ type: 'lockEject', ball: ball.id, lock: e.lock, x: e.x, y: e.y, vx: ball.vx, vy: ball.vy, index: k, total: e.total });
      }
      if (e.i >= e.total) this.ejects.splice(q, 1);
    }
  }

  // ------------------------------------------------------------------ home rush
  private checkHomeRush() {
    for (const ball of this.balls) {
      if (ball.rush) continue;
      if (Math.abs(ball.vy) < 60) continue; // the anti-horizontal nudge could still bend this path
      const sig = Math.atan2(ball.vy, ball.vx);
      if (ball.rushChk === sig) continue;
      ball.rushChk = sig;
      if (this.pathHomeClear(ball)) {
        ball.rush = 1;
        this.emit({ type: 'ballRush', ball: ball.id, x: ball.x, y: ball.y, vx: ball.vx, vy: ball.vy });
      }
    }
  }

  /** Straight-line path (with wall reflections) from the ball to the floor misses every block and pickup. */
  pathHomeClear(ball: Ball): boolean {
    let ox = ball.x, oy = ball.y;
    const sp = Math.hypot(ball.vx, ball.vy) || 1;
    let dx = ball.vx / sp, dy = ball.vy / sp;
    const pad = BLOCK_PAD, R = BALL_R + 0.75, PR = BALL_R + PICKUP_R + 1;
    const floorY = LAUNCH_Y + 2;
    for (let seg = 0; seg < 8; seg++) {
      // Distance to the next wall / floor along (dx, dy).
      let tEnd = Infinity, hit: 'floor' | 'x' | 'y' = 'floor';
      if (dy > 1e-6) { tEnd = (floorY - oy) / dy; hit = 'floor'; }
      else if (dy < -1e-6) { tEnd = (BALL_R - oy) / dy; hit = 'y'; }
      if (dx > 1e-6) { const t = (LOGICAL_W - BALL_R - ox) / dx; if (t < tEnd) { tEnd = t; hit = 'x'; } }
      else if (dx < -1e-6) { const t = (BALL_R - ox) / dx; if (t < tEnd) { tEnd = t; hit = 'x'; } }
      if (!Number.isFinite(tEnd)) return false;
      tEnd = Math.max(0, tEnd);
      for (const b of this.blocks) {
        const h = raycastCircleVsBox(ox, oy, dx, dy, b.x + pad, b.y + pad, b.x + CELL - pad, b.y + CELL - pad, R);
        if (h && h.t <= tEnd) return false;
        // Already overlapping (raycast ignores t≈0 starts): treat as blocked.
        const cx = Math.max(b.x + pad, Math.min(ox, b.x + CELL - pad)), cy = Math.max(b.y + pad, Math.min(oy, b.y + CELL - pad));
        if ((ox - cx) ** 2 + (oy - cy) ** 2 < R * R) return false;
      }
      for (const p of this.pickups) {
        if (ball.hitPickups.has(p.id)) continue;
        // Ray vs circle: closest approach within [0, tEnd].
        const t = Math.max(0, Math.min(tEnd, (p.x - ox) * dx + (p.y - oy) * dy));
        const qx = ox + dx * t - p.x, qy = oy + dy * t - p.y;
        if (qx * qx + qy * qy < PR * PR) return false;
      }
      for (const L of this.locks) {
        if (L.spent || L.held >= L.capacity) continue;
        const t = Math.max(0, Math.min(tEnd, (L.x - ox) * dx + (L.y - oy) * dy));
        const qx = ox + dx * t - L.x, qy = oy + dy * t - L.y;
        if (qx * qx + qy * qy < (BALL_R + LOCK_R + 1) ** 2) return false;
      }
      for (const T of this.tulips) {
        const t = Math.max(0, Math.min(tEnd, (T.x - ox) * dx + (T.y - oy) * dy));
        const qx = ox + dx * t - T.x, qy = oy + dy * t - T.y;
        if (qx * qx + qy * qy < (BALL_R + this.tulipRadius(T) + 1) ** 2) return false;
      }
      for (const O of this.loops) {
        if (ball.hitPickups.has(O.id) || O.rides >= LOOP_TURN_CAP) continue;
        const t = Math.max(0, Math.min(tEnd, (O.x - ox) * dx + (O.y - oy) * dy));
        const qx = ox + dx * t - O.x, qy = oy + dy * t - O.y;
        if (qx * qx + qy * qy < (BALL_R + LOOP_R + 1) ** 2) return false;
      }
      ox += dx * tEnd; oy += dy * tEnd;
      if (hit === 'floor') return true;
      if (hit === 'x') dx = -dx; else dy = -dy;
    }
    return false;
  }

  // ------------------------------------------------------------------ scenario helpers (debug only; no RNG)
  placeBlock(col: number, row: number, hp: number, special: BombKind | null = null): Block {
    const y = TOP_OFFSET + row * CELL;
    const b: Block = { id: this.nextEntityId++, col, row, x: col * CELL, y, startY: y, targetY: y, hp, maxHp: hp, special };
    this.blocks.push(b);
    return b;
  }

  /** Build a finished vault on the board (debug scenarios and tests): a 3x3 ring round `treasure`. */
  placeVault(col: number, row: number, treasure: import('./types').TreasureKind, base = this.baseHp(this.wave)): number {
    const id = ++this.vaultsBuilt;
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
      if (dr === 0 && dc === 0) continue;
      const b = this.placeBlock(col + dc, row + dr, Math.max(3, Math.round(base * (dr === 0 || dc === 0 ? VAULT_EDGE : VAULT_CORNER))));
      b.armored = true; b.vault = id;
    }
    if (treasure === 'keg') { const k = this.placeBlock(col, row, 1, 'bomb_keg'); k.vault = id; }
    else this.placePickup(col, row, treasure).vault = id;
    return id;
  }

  placePickup(col: number, row: number, kind: PickupKind): Pickup {
    const p = this.makePickup(col, row, TOP_OFFSET + row * CELL, kind);
    this.pickups.push(p);
    return p;
  }

  clearBoard() { this.blocks = []; this.pickups = []; this.balls = []; this.locks = []; this.ejects = []; this.loops = []; this.riding = []; this.tulips = []; this.reels = []; this.phase = 'AIMING'; this.volleyRemaining = 0; }

  private makePickup(col: number, row: number, rowY: number, kind: PickupKind): Pickup {
    const y = rowY + CELL / 2;
    return { id: this.nextEntityId++, col, row, x: col * CELL + CELL / 2, y, startY: y, targetY: y, kind, hitsThisTurn: 0 };
  }

  // ------------------------------------------------------------------ progression
  applyDynastyForWave(wave: number, announce: boolean) {
    let idx = 0;
    for (let i = 0; i < DYNASTY_MIN_WAVES.length; i++) if (wave >= DYNASTY_MIN_WAVES[i]) idx = i;
    const changed = idx !== this.dynastyIndex;
    this.dynastyIndex = idx;
    if (changed || !announce) this.emit({ type: 'dynasty', index: idx, announce: changed && announce });
    // defectors come over with each new era (Syndicate intel only)
    if (changed && announce && this.intel) this.recruitAgent('dynasty');
  }

  checkMuseReveal(forceNow = false) {
    if (!forceNow && this.blocksBroken < this.nextMuseBlockThreshold) return;
    if (!forceNow) this.nextMuseBlockThreshold += 3 + Math.min(3, Math.floor(this.wave / 4));
    const revealPrincess = forceNow ? true : this.musesUnlocked % 3 !== 0;
    this.musesUnlocked = Math.min(PRINCESS_COUNT + HEROINE_COUNT, this.musesUnlocked + 1);
    if (revealPrincess) {
      this.princessIndex = (this.princessIndex + 1) % PRINCESS_COUNT;
      this.emit({ type: 'museReveal', kind: 'princess', index: this.princessIndex, forced: forceNow });
    } else {
      this.heroineIndex = (this.heroineIndex + 1) % HEROINE_COUNT;
      this.emit({ type: 'museReveal', kind: 'heroine', index: this.heroineIndex, forced: forceNow });
    }
  }

  // ------------------------------------------------------------------ bombs
  /** Bomb damage for the current wave (escalation scales it with the tiles it has to break). */
  blastDamage() {
    const legacy = Math.max(4, Math.ceil(this.wave * 1.8 + 4));
    return this.escalation ? Math.max(4, Math.ceil((this.wave * 1.8 + 4) * this.hpScale(this.wave))) : legacy;
  }

  detonateBomb(bomb: Block, chained = false) {
    const cx = bomb.x + CELL / 2;
    const cy = bomb.y + CELL / 2;
    const keg = bomb.special === 'bomb_keg';
    const blastDmg = keg ? Math.ceil(this.blastDamage() * KEG_DMG) : this.blastDamage();
    this.turnFever += keg ? 6 : 3;
    this.emit({ type: 'bomb', block: bomb.id, kind: bomb.special!, cx, cy, row: bomb.row, col: bomb.col, blastDmg, turnFever: this.turnFever, chained });
    if (keg) {
      this.emit({ type: 'treasure', kind: 'keg', x: cx, y: cy, row: bomb.row, col: bomb.col });
      this.emit({ type: 'announce', slot: 'warrior', message: '🧨 POWDER KEG — THE VAULT GOES UP IN A 5×5 BLAST!' });
    } else {
      this.emit(bomb.special === 'bomb_row'
        ? { type: 'announce', slot: 'dragon', message: '🐉 DRAGON ROW CLEAVE — TWIN SERPENTS UNLEASHED!' }
        : { type: 'announce', slot: 'warrior', message: '💥 CELESTIAL DRAGON NOVA — 3×3 IMPERIAL BLAST!' });
    }
    const reach = keg ? KEG_REACH : 1;
    this.blast(blastDmg, (other) => bomb.special === 'bomb_row'
      ? other.row === bomb.row
      : Math.abs(other.col - bomb.col) <= reach && Math.abs(other.row - bomb.row) <= reach);
  }

  /** Damage every block `hit` selects; destroyed bombs chain. */
  private blast(blastDmg: number, hit: (b: Block) => boolean) {
    const chainedBombs: Block[] = [];
    for (let i = this.blocks.length - 1; i >= 0; i--) {
      const other = this.blocks[i];
      if (!hit(other)) continue;
      other.hp -= blastDmg;
      this.score += blastDmg * 2;
      const destroyed = other.hp <= 0;
      this.emit({ type: 'blastDamage', block: other.id, cx: other.x + CELL / 2, cy: other.y + CELL / 2, hp: other.hp, destroyed, special: other.special });
      if (destroyed) {
        this.blocks.splice(i, 1);
        this.blocksBroken++;
        if (other.special) chainedBombs.push(other);
      }
    }
    this.checkMuseReveal(false);
    for (const cb of chainedBombs) this.detonateBomb(cb, true);
  }

  // ------------------------------------------------------------------ vault treasures
  private claimTreasure(p: Pickup) {
    const kind = p.kind as 'chest' | 'tiger' | 'seal' | 'thunder';
    this.emit({ type: 'treasure', kind, x: p.x, y: p.y, row: p.row, col: p.col });
    this.turnFever += 3;
    this.score += 150;
    switch (kind) {
      case 'chest':
        this.pendingExtraBalls += CHEST_ORBS;
        this.emit({ type: 'floatText', x: p.x, y: p.y - 12, text: `+${CHEST_ORBS} ORBS`, color: '#fde047' });
        this.emit({ type: 'announce', slot: 'maiden', message: `💰 WAR CHEST — ${CHEST_ORBS} MORE ORBS JOIN THE SQUADRON!` });
        break;
      case 'tiger':
        this.tigerCharges++;
        this.emit({ type: 'floatText', x: p.x, y: p.y - 12, text: 'NEXT VOLLEY ×2', color: '#fb923c' });
        this.emit({ type: 'announce', slot: 'warrior', message: '🐯 TIGER TALISMAN — YOUR NEXT VOLLEY STRIKES TWICE AS HARD!' });
        this.updatePreview();
        break;
      case 'seal':
        this.sealed = true;
        this.emit({ type: 'floatText', x: p.x, y: p.y - 12, text: 'SYNDICATE HALTED', color: '#6ee7b7' });
        this.emit({ type: 'announce', slot: 'sage', message: '🟢 JADE SEAL — THE SYNDICATE CANNOT ADVANCE THIS TURN!' });
        break;
      case 'thunder': {
        const blastDmg = this.blastDamage();
        this.turnFever += 3;
        this.emit({ type: 'thunder', x: p.x, y: p.y, row: p.row, col: p.col, blastDmg });
        this.emit({ type: 'announce', slot: 'dragon', message: '⚡ THUNDER DRUM — LIGHTNING SPLITS THE ROW AND COLUMN!' });
        this.blast(blastDmg, (b) => b.row === p.row || b.col === p.col);
        break;
      }
    }
  }

  // ------------------------------------------------------------------ turn end
  endTurnAndDescend() {
    const remainingHp = this.blocks.reduce((sum, b) => sum + b.hp, 0);
    const hpRemoved = Math.max(0, this.turnStartTotalHp - remainingHp);
    const downgradePct = this.turnStartTotalHp > 0 ? hpRemoved / this.turnStartTotalHp : 0;
    const blocksCleared = Math.max(0, this.turnStartBlocks - this.blocks.length);
    let verdict: 'upbeat' | 'downbeat' | 'neutral' = 'neutral';
    if (downgradePct >= 0.34 || blocksCleared >= 5 || this.blocks.length === 0) verdict = 'upbeat';
    else if (this.turnStartTotalHp > 0 && downgradePct < 0.18 && blocksCleared <= 2) verdict = 'downbeat';
    this.emit({ type: 'turnEnd', downgradePct, blocksCleared, verdict, wave: this.wave });

    this.pickups = this.pickups.filter((p) => p.hitsThisTurn === 0);
    this.locks = this.locks.filter((L) => !L.spent);
    this.ballCount += this.pendingExtraBalls;
    this.pendingExtraBalls = 0;
    if (this.nextLaunchX !== null) this.launchX = Math.max(24, Math.min(LOGICAL_W - 24, this.nextLaunchX));

    if (this.sealed) {
      // Jade Seal: the Syndicate holds this turn. Nothing descends, no row arrives, the wave stands.
      this.sealed = false;
      this.emit({ type: 'sealHold', wave: this.wave });
      for (const e of [...this.blocks, ...this.pickups, ...this.locks, ...this.loops, ...this.tulips]) { e.startY = e.y; e.targetY = e.y; }
      this.phase = 'DESCENDING';
      this.descendProgress = 0;
      return;
    }

    this.wave++;
    this.applyDynastyForWave(this.wave, true);
    if (this.wave % 2 === 0) {
      this.heroineIndex = (this.heroineIndex + 1) % HEROINE_COUNT;
      this.emit({ type: 'heroineRotate', index: this.heroineIndex });
    }

    for (const b of this.blocks) {
      b.row += 1;
      b.startY = b.y;
      b.targetY = TOP_OFFSET + b.row * CELL;
    }
    for (const p of this.pickups) {
      p.row += 1;
      p.startY = p.y;
      p.targetY = TOP_OFFSET + p.row * CELL + CELL / 2;
    }
    for (const L of this.locks) {
      L.row += 1;
      L.startY = L.y;
      L.targetY = TOP_OFFSET + L.row * CELL + CELL / 2;
      if (L.row >= DANGER_ROW - 1 && L.held > 0) L.jailbreak = true;
    }
    for (const O of this.loops) {
      O.row += 1;
      O.startY = O.y;
      O.targetY = TOP_OFFSET + O.row * CELL + CELL / 2;
    }
    for (const T of this.tulips) {
      T.row += 1;
      T.startY = T.y;
      T.targetY = TOP_OFFSET + T.row * CELL + CELL / 2;
      if (T.open > 0) T.open--;
    }
    this.spawnWaveRow(0, false);
    this.phase = 'DESCENDING';
    this.descendProgress = 0;
  }

  // ------------------------------------------------------------------ tick
  /** Advance one frame of `dt` seconds (the game loop calls this at a fixed 1/60 s). */
  update(dt: number) {
    this.tick++;
    this.time += dt;
    if (this.reels.length && this.phase !== 'GAMEOVER') this.stepReels(dt);
    for (const b of this.balls) { b.px = b.x; b.py = b.y; }

    if (this.phase === 'DESCENDING') {
      this.descendProgress = Math.min(1, this.descendProgress + dt * 5.2);
      const ease = 1 - Math.pow(1 - this.descendProgress, 3);
      for (const b of this.blocks) b.y = b.startY + (b.targetY - b.startY) * ease;
      for (const p of this.pickups) p.y = p.startY + (p.targetY - p.startY) * ease;
      for (const L of this.locks) L.y = L.startY + (L.targetY - L.startY) * ease;
      for (const O of this.loops) O.y = O.startY + (O.targetY - O.startY) * ease;
      for (const T of this.tulips) T.y = T.startY + (T.targetY - T.startY) * ease;
      if (this.descendProgress >= 1) {
        this.pickups = this.pickups.filter((p) => p.row < DANGER_ROW);
        this.locks = this.locks.filter((L) => L.row < DANGER_ROW);
        this.loops = this.loops.filter((O) => O.row < DANGER_ROW);
        this.tulips = this.tulips.filter((T) => T.row < DANGER_ROW);
        const lost = this.blocks.some((b) => b.row >= DANGER_ROW);
        if (lost) {
          this.phase = 'GAMEOVER';
          this.emit({ type: 'gameOver', score: this.score, wave: this.wave });
        } else {
          this.phase = 'AIMING';
          this.updatePreview();
          this.emit({ type: 'descendDone' });
        }
      }
      return;
    }

    if (this.phase !== 'SHOOTING') return;
    const simDt = dt * this.speedMult;

    if (this.volleyRemaining > 0) {
      this.volleyTimer -= simDt;
      while (this.volleyTimer <= 0 && this.volleyRemaining > 0) {
        this.volleyRemaining--;
        this.volleyTimer += VOLLEY_INTERVAL;
        const vx = Math.cos(this.volleyAngle) * BASE_BALL_SPEED;
        const vy = Math.sin(this.volleyAngle) * BASE_BALL_SPEED;
        const ball: Ball = {
          id: this.nextBallId++, x: this.launchX, y: LAUNCH_Y, px: this.launchX, py: LAUNCH_Y,
          vx, vy, speedBoost: 1.0, hitPickups: new Set(), age: 0, parent: 0,
        };
        this.balls.push(ball);
        this.emit({ type: 'ballLaunch', ball: ball.id, x: ball.x, y: ball.y, vx, vy });
      }
    }

    if (this.ejects.length) this.stepEjects(simDt);
    if (this.riding.length) this.stepRides(simDt);
    if (this.homeRush) this.checkHomeRush();

    const stepDt = simDt / SUBSTEPS;
    for (let step = 0; step < SUBSTEPS; step++) {
      for (let i = this.balls.length - 1; i >= 0; i--) {
        const ball = this.balls[i];
        ball.age += stepDt;
        if (ball.rush) {
          // Ramp to the rush speed along the (already proven clear) path.
          ball.rush = Math.min(RUSH_MAX, ball.rush + RUSH_ACCEL * stepDt);
          const target = BASE_BALL_SPEED * ball.speedBoost * ball.rush;
          const cur = Math.hypot(ball.vx, ball.vy) || 1;
          ball.vx *= target / cur; ball.vy *= target / cur;
        }
        ball.x += ball.vx * stepDt;
        ball.y += ball.vy * stepDt;

        // Walls
        if (ball.x < BALL_R) {
          ball.x = BALL_R;
          ball.vx = Math.abs(ball.vx);
          this.emit({ type: 'wallHit', ball: ball.id, x: ball.x, y: ball.y, nx: 1, ny: 0, speed: Math.hypot(ball.vx, ball.vy) });
        } else if (ball.x > LOGICAL_W - BALL_R) {
          ball.x = LOGICAL_W - BALL_R;
          ball.vx = -Math.abs(ball.vx);
          this.emit({ type: 'wallHit', ball: ball.id, x: ball.x, y: ball.y, nx: -1, ny: 0, speed: Math.hypot(ball.vx, ball.vy) });
        }
        if (ball.y < BALL_R) {
          ball.y = BALL_R;
          ball.vy = Math.abs(ball.vy);
          this.emit({ type: 'wallHit', ball: ball.id, x: ball.x, y: ball.y, nx: 0, ny: 1, speed: Math.hypot(ball.vx, ball.vy) });
        }

        // Prevent flat horizontal infinite loops
        if (Math.abs(ball.vy) < 42 && ball.age > 0.6) ball.vy += (ball.vy >= 0 ? 1 : -1) * 28;

        // Floor return
        if (ball.y >= LAUNCH_Y + 2 && ball.vy > 0) {
          const first = this.nextLaunchX === null;
          if (first) this.nextLaunchX = ball.x;
          this.balls.splice(i, 1);
          this.emit({ type: 'ballReturn', ball: ball.id, x: ball.x, y: ball.y, first });
          continue;
        }

        // Jade Dragon lock: a ball that reaches the mouth is held
        let captured = false;
        for (const L of this.locks) {
          if (L.spent || L.held >= L.capacity) continue;
          if (Math.hypot(ball.x - L.x, ball.y - L.y) < BALL_R + LOCK_R) {
            L.held++;
            this.score += 50;
            this.turnFever++;
            this.balls.splice(i, 1);
            this.emit({ type: 'lockCapture', ball: ball.id, lock: L.id, x: L.x, y: L.y, bx: ball.x, by: ball.y, held: L.held, capacity: L.capacity, speed: Math.hypot(ball.vx, ball.vy) });
            this.emit({ type: 'floatText', x: L.x, y: L.y - 14, text: `LOCK ${L.held}/${L.capacity}`, color: '#6ee7b7' });
            if (L.held >= L.capacity) this.releaseLock(L, false);
            captured = true;
            break;
          }
        }
        if (captured) continue;
        // Golden Tulip: the ball drops into the start pocket and the jackpot reels get a spin
        for (const T of this.tulips) {
          const R = this.tulipClosed() ? TULIP_R : this.tulipRadius(T);
          const dist = Math.hypot(ball.x - T.x, ball.y - T.y);
          if (dist >= BALL_R + R) continue;
          if (this.tulipClosed()) {
            // hold full: the petals are shut and the tulip is just a brass bumper
            const nx = (ball.x - T.x) / (dist || 1), ny = (ball.y - T.y) / (dist || 1);
            const vn = ball.vx * nx + ball.vy * ny;
            if (vn < 0) { ball.vx -= 2 * vn * nx; ball.vy -= 2 * vn * ny; this.emit({ type: 'tulipBump', ball: ball.id, tulip: T.id, x: T.x, y: T.y, speed: Math.abs(vn) }); }
            ball.x = T.x + nx * (BALL_R + R + 0.5); ball.y = T.y + ny * (BALL_R + R + 0.5);
            continue;
          }
          this.balls.splice(i, 1);
          this.score += 30;
          this.queueSpin();
          this.emit({ type: 'tulipCapture', ball: ball.id, tulip: T.id, x: T.x, y: T.y, hold: Math.max(0, this.reels.length - 1), queued: true, speed: Math.hypot(ball.vx, ball.vy) });
          if (this.tulipClosed()) this.emit({ type: 'floatText', x: T.x, y: T.y - 16, text: 'HOLD FULL', color: '#fca5a5' });
          captured = true;
          break;
        }
        if (captured) continue;
        // Clock-tower loop: once per ball, the wireform takes it round and fires it back up
        for (const O of this.loops) {
          if (ball.hitPickups.has(O.id) || O.rides >= LOOP_TURN_CAP) continue;
          if (Math.hypot(ball.x - O.x, ball.y - O.y) < BALL_R + LOOP_R) {
            ball.hitPickups.add(O.id);
            if (++O.rides === LOOP_TURN_CAP) this.emit({ type: 'floatText', x: O.x, y: O.y - 30, text: 'OVERWOUND', color: '#fca5a5' });
            this.balls.splice(i, 1);
            this.riding.push({ ball, loop: O.id, t: 0, dur: LOOP_RIDE, index: this.riding.length });
            this.emit({ type: 'loopEnter', ball: ball.id, loop: O.id, x: O.x, y: O.y, dur: LOOP_RIDE });
            captured = true;
            break;
          }
        }
        if (captured) continue;

        // Pickups (pachinko bumpers: treats & splitters)
        for (const p of this.pickups) {
          if (ball.hitPickups.has(p.id)) continue;
          const dist = Math.hypot(ball.x - p.x, ball.y - p.y);
          if (dist < BALL_R + PICKUP_R) {
            ball.hitPickups.add(p.id);
            p.hitsThisTurn++;
            this.turnFever++;

            ball.speedBoost = Math.min(1.48, ball.speedBoost + 0.16);
            const curSpd = Math.hypot(ball.vx, ball.vy) || BASE_BALL_SPEED;
            const targetSpd = BASE_BALL_SPEED * ball.speedBoost;
            ball.vx = (ball.vx / curSpd) * targetSpd;
            ball.vy = (ball.vy / curSpd) * targetSpd;

            const fwTier = Math.min(7, 1 + p.hitsThisTurn);
            if (p.kind === 'plus1' || p.kind === 'plus2' || p.kind === 'plus3') {
              const bonus = p.kind === 'plus3' ? 3 : p.kind === 'plus2' ? 2 : 1;
              if (p.hitsThisTurn === 1) {
                this.pendingExtraBalls += bonus;
                this.emit({ type: 'floatText', x: p.x, y: p.y - 10, text: `+${bonus} ORB${bonus > 1 ? 'S' : ''}`, color: '#fbcfe8' });
              } else {
                this.score += 15 * p.hitsThisTurn;
                this.emit({ type: 'floatText', x: p.x, y: p.y - 10, text: `FEVER ×${p.hitsThisTurn}!`, color: '#fef08a' });
              }
              this.emit({ type: 'pickupHit', ball: ball.id, pickup: p.id, kind: p.kind, x: p.x, y: p.y, hits: p.hitsThisTurn,
                bonus: p.hitsThisTurn === 1 ? bonus : 0, fwTier, turnFever: this.turnFever, speedBoost: ball.speedBoost });
              if (p.hitsThisTurn === 2) this.emit({ type: 'announce', slot: 'maiden', message: `🎆 PACHINKO FEVER ×${this.turnFever} — LOTUS SKYFIRE!` });
            } else if (p.kind === 'chest' || p.kind === 'tiger' || p.kind === 'seal' || p.kind === 'thunder') {
              this.emit({ type: 'pickupHit', ball: ball.id, pickup: p.id, kind: p.kind, x: p.x, y: p.y, hits: p.hitsThisTurn,
                bonus: p.hitsThisTurn === 1 && p.kind === 'chest' ? CHEST_ORBS : 0, fwTier: fwTier + 2, turnFever: this.turnFever, speedBoost: ball.speedBoost });
              if (p.hitsThisTurn === 1) this.claimTreasure(p);
              else {
                this.score += 25 * p.hitsThisTurn;
                this.emit({ type: 'floatText', x: p.x, y: p.y - 10, text: `TREASURE ×${p.hitsThisTurn}!`, color: '#fde68a' });
              }
            } else {
              const copies = p.kind === 'split3' ? 2 : 1;
              this.emit({ type: 'pickupHit', ball: ball.id, pickup: p.id, kind: p.kind, x: p.x, y: p.y, hits: p.hitsThisTurn,
                bonus: 0, fwTier: fwTier + 1, turnFever: this.turnFever, speedBoost: ball.speedBoost });
              this.emit({ type: 'floatText', x: p.x, y: p.y - 12, text: p.kind === 'split3' ? '×3 SPLIT!' : '×2 SPLIT!', color: '#67e8f9' });
              if (p.hitsThisTurn === 1) this.emit({ type: 'announce', slot: 'sage', message: '⚡ MYSTIC OVERDRIVE — ORBS MULTIPLIED & ACCELERATED!' });
              const baseAng = Math.atan2(ball.vy, ball.vx);
              const children: number[] = [];
              for (let c = 0; c < copies; c++) {
                if (this.balls.length >= MAX_ACTIVE_BALLS) break;
                const spread = (c === 0 ? 1 : -1) * (0.22 + this.rng() * 0.14);
                const newAng = baseAng + spread;
                const child: Ball = {
                  id: this.nextBallId++, x: ball.x, y: ball.y, px: ball.x, py: ball.y,
                  vx: Math.cos(newAng) * targetSpd, vy: Math.sin(newAng) * targetSpd,
                  speedBoost: ball.speedBoost, hitPickups: this.splitLineage ? new Set(ball.hitPickups) : new Set([p.id]), age: 0, parent: ball.id,
                };
                // A split child has already been round any loop its parent rode (no perpetual loop/split feedback).
                for (const O of this.loops) if (ball.hitPickups.has(O.id)) child.hitPickups.add(O.id);
                this.balls.push(child);
                children.push(child.id);
              }
              this.emit({ type: 'split', ball: ball.id, pickup: p.id, x: ball.x, y: ball.y, children, copies });
            }
          }
        }

        // Blocks
        const pad = BLOCK_PAD;
        for (let bi = this.blocks.length - 1; bi >= 0; bi--) {
          const b = this.blocks[bi];
          const minX = b.x + pad;
          const maxX = b.x + CELL - pad;
          const minY = b.y + pad;
          const maxY = b.y + CELL - pad;
          const closestX = Math.max(minX, Math.min(ball.x, maxX));
          const closestY = Math.max(minY, Math.min(ball.y, maxY));
          const dx = ball.x - closestX;
          const dy = ball.y - closestY;
          const distSq = dx * dx + dy * dy;

          if (distSq < BALL_R * BALL_R) {
            const dist = Math.sqrt(distSq) || 0.001;
            const nx = dx / dist;
            const ny = dy / dist;
            ball.x = closestX + nx * (BALL_R + 0.35);
            ball.y = closestY + ny * (BALL_R + 0.35);
            const dot = ball.vx * nx + ball.vy * ny;
            if (dot < 0) {
              ball.vx -= 2 * dot * nx;
              ball.vy -= 2 * dot * ny;
            }

            const hpBefore = b.hp;
            b.hp -= this.volleyDamage;
            this.score += 10 * this.volleyDamage;
            this.hitCombo++;
            const speed = Math.hypot(ball.vx, ball.vy);
            const cx = b.x + CELL / 2;
            const cy = b.y + CELL / 2;
            this.emit({ type: 'blockHit', ball: ball.id, block: b.id, x: closestX, y: closestY, cx, cy, nx, ny,
              hpBefore, hp: b.hp, maxHp: b.maxHp, speed, speedBoost: ball.speedBoost, row: b.row, col: b.col, special: b.special, combo: this.hitCombo });

            if (b.hp <= 0) {
              const dangerLevel = Math.max(0, b.row - (DANGER_ROW - 4));
              this.blocks.splice(bi, 1);
              this.blocksBroken++;
              this.emit({ type: 'blockShatter', ball: ball.id, block: b.id, cx, cy, maxHp: b.maxHp, row: b.row, col: b.col,
                special: b.special, dangerLevel, speed, speedBoost: ball.speedBoost });
              this.checkMuseReveal(dangerLevel >= 3);
              if (b.special) {
                this.detonateBomb(b, false);
              } else if (dangerLevel >= 1) {
                this.turnFever += dangerLevel + 1;
                // Legacy draws one random number here for a secondary fire's x-offset (parity!).
                const fireJitter = dangerLevel >= 2 ? (this.rng() - 0.5) * 34 : 0;
                this.emit({ type: 'clutch', cx, cy, dangerLevel, fireJitter, turnFever: this.turnFever });
                if (dangerLevel >= 2) {
                  this.emit({ type: 'floatText', x: cx, y: cy - 10, text: dangerLevel === 3 ? 'CRITICAL BURST!!' : 'CLUTCH FIREWORKS!', color: '#fef08a' });
                  this.emit({ type: 'announce', slot: 'maiden', message: '🔥 DANGER BLOCK SHATTERED — CLUTCH FIREWORKS!' });
                } else {
                  this.emit({ type: 'floatText', x: cx, y: cy - 8, text: 'DANGER POP!', color: '#fda4af' });
                }
              }
            }
            break;
          }
        }
      }
    }

    if (this.volleyRemaining === 0 && this.balls.length === 0 && this.ejects.length === 0 && this.riding.length === 0) this.endTurnAndDescend();
  }

  // ------------------------------------------------------------------ introspection
  /** Total remaining HP and the deepest occupied row (drives music tension). */
  tension() {
    let totalHp = 0, highHpBlocks = 0, maxRow = 0;
    for (const b of this.blocks) {
      totalHp += b.hp;
      if (b.hp >= 12) highHpBlocks++;
      if (b.row > maxRow) maxRow = b.row;
    }
    const proximity = Math.max(0, (maxRow - 4) / (DANGER_ROW - 4));
    const hpPressure = Math.min(1, (totalHp / 260) * 0.6 + (highHpBlocks / 10) * 0.4);
    return { totalHp, highHpBlocks, maxRow, proximity, value: Math.max(0, Math.min(1, proximity * 0.68 + hpPressure * 0.45)) };
  }

  snapshot() {
    return {
      seed: this.seed, phase: this.phase, wave: this.wave, turn: this.turn, score: this.score,
      ballCount: this.ballCount, pendingExtraBalls: this.pendingExtraBalls, blocksBroken: this.blocksBroken,
      speedMult: this.speedMult, dynastyIndex: this.dynastyIndex, princessIndex: this.princessIndex,
      heroineIndex: this.heroineIndex, musesUnlocked: this.musesUnlocked, nextMuseBlockThreshold: this.nextMuseBlockThreshold,
      launchX: this.launchX, aimAngle: this.aimAngle, aimDeg: +((this.aimAngle * 180) / Math.PI).toFixed(2),
      activeBalls: this.balls.length, volleyRemaining: this.volleyRemaining, turnFever: this.turnFever,
      blocks: this.blocks.map((b) => ({ id: b.id, col: b.col, row: b.row, hp: b.hp, maxHp: b.maxHp, special: b.special, armored: !!b.armored, vault: b.vault ?? 0 })),
      pickups: this.pickups.map((p) => ({ id: p.id, col: p.col, row: p.row, kind: p.kind, hits: p.hitsThisTurn })),
      locks: this.locks.map((L) => ({ id: L.id, col: L.col, row: L.row, held: L.held, spent: L.spent, jailbreak: L.jailbreak })),
      loops: this.loops.map((O) => ({ id: O.id, col: O.col, row: O.row })), clockHour: this.clockHour, riding: this.riding.length,
      intel: this.nextPlan, agents: this.agents,
      escalation: this.escalation, volleyDamage: this.volleyDamage, tigerCharges: this.tigerCharges, sealed: this.sealed,
      nextVaultWave: this.nextVaultWave, vaultsBuilt: this.vaultsBuilt, hpScale: +this.hpScale(this.wave).toFixed(3),
      tulips: this.tulips.map((T) => ({ id: T.id, col: T.col, row: T.row, open: T.open })),
      reels: this.reels.map((R) => ({ result: R.result, payout: R.payout, t: +R.t.toFixed(2), dur: R.dur })), reelFever: this.reelFever,
      preview: this.previewPath.map((p) => ({ x: +p.x.toFixed(2), y: +p.y.toFixed(2), b: p.bounce })),
      tension: this.tension(),
    };
  }
}
