// Builds the per-frame FrameScene from sim state + visual state (springs, flashes, trails, FX).
import { mat4, vec3, type Mat4 } from 'wgpu-matrix';
import { BALL_R, CELL, DANGER_ROW, LAUNCH_Y, LOOP_TURN_CAP } from '../sim/constants';
import type { Sim } from '../sim/sim';
import type { SimEvent, PickupKind, RowPlan } from '../sim/types';
import { boardToLocal, boardToWorld, localToWorld, S, TABLE_D, TABLE_W, tableMatrix, TILT, type V3 } from '../world';
import { blockMaterial, hexToLinear } from '../content/cast';
import { FloatList, newScene, type FrameScene } from './renderer';
import { MAX_LIGHTS } from './shaders';
import { glyphIndex } from './glyphs';
import { motifFor } from './tilemotifs';

/** HP numeral height on a tile face (m; the tile is 0.11 m): as large as the digits fit. */
const tileNumeralSize = (hp: number) => (hp >= 100 ? 0.058 : 0.07);
/** Tile numerals never draw shorter than this on screen (CSS px): ~14 px digits. */
const TILE_MIN_CSS = 24;
/** Reel screen width as a fraction of the backglass width. */
const LCD_FRAC = 0.5;
import type { LcdSpin, LcdState } from './reels';
import type { Camera } from './camera';
import { Effects, PALETTES, type ShellType } from '../fx/effects';
import { PK } from './fxshaders';
import { LOGICAL_W } from '../sim/constants';

const BALL_RM = BALL_R * S;
const BLOCK_W = (CELL - 6) * S;
/** Firework light intensity (sum) above which further bursts add only 15%. */
const FX_LIGHT_BUDGET = 2;
/** Toys are drawn a little larger than their grid cell would suggest, as real playfield toys are. */
const PAGODA_SCALE = 1.18;
const TOWER_SCALE = 1.25;
const TULIP_SCALE = 1.35;

interface BlockVis { ox: number; oz: number; vx: number; vz: number; flash: number; h: number; mass: number }
interface PickupVis { pulse: number; spin: number }
interface LockVis { pulse: number; breath: number; jail: number; mouth: V3 }
/** A captured ball arcing into the dragon's mouth. */
interface Swallow { lock: number; from: V3; t: number; trail: V3[] }
/** A returned ball rolling along the bottom rail to the next launch point. */
interface Homing { x: number; y: number; vx: number; trail: V3[] }

/** Firework palette + preferred shell per block material (so the sky says what you broke). */
const MATERIAL_SHELL: Record<string, [string, ShellType]> = {
  jade: ['jade', 'peony'], lapis: ['mystic', 'ring'], amethyst: ['mystic', 'crackle'],
  cinnabar: ['lotus', 'peony'], bronze: ['gold', 'chrysanthemum'], lacquer: ['dragon', 'crossette'],
};

const PICKUP_COLORS: Record<PickupKind, string> = {
  plus1: '#34d399', plus2: '#f472b6', plus3: '#fbbf24', split2: '#22d3ee', split3: '#a78bfa',
  chest: '#facc15', tiger: '#fb923c', seal: '#34d399', thunder: '#93c5fd',
};
const PICKUP_LABEL: Record<PickupKind, string> = {
  plus1: '+1', plus2: '+2', plus3: '+3', split2: '×2', split3: '×3',
  // vault treasures: gold 金, tiger 虎, seal 印, thunder 雷
  chest: '金', tiger: '虎', seal: '印', thunder: '雷',
};
const isTreasure = (k: PickupKind) => k === 'chest' || k === 'tiger' || k === 'seal' || k === 'thunder';
/** Tile effect code for the shader (extra.w): 1 row bomb, 2 area bomb, 3 powder keg, 4 iron-bound vault wall. */
const tileFx = (special: string | null | undefined, armored?: boolean) =>
  special === 'bomb_row' ? 1 : special === 'bomb_area' ? 2 : special === 'bomb_keg' ? 3 : armored ? 4 : 0;

const m4 = mat4.create();
const m4b = mat4.create();

function pushInst(list: FloatList, model: Mat4, color: ArrayLike<number>, params: ArrayLike<number>, scale: ArrayLike<number>, extra: ArrayLike<number>) {
  const o = list.alloc();
  const d = list.data;
  d.set(model, o);
  d[o + 16] = color[0]; d[o + 17] = color[1]; d[o + 18] = color[2]; d[o + 19] = color[3] ?? 1;
  d[o + 20] = params[0]; d[o + 21] = params[1]; d[o + 22] = params[2]; d[o + 23] = params[3];
  d[o + 24] = scale[0]; d[o + 25] = scale[1]; d[o + 26] = scale[2]; d[o + 27] = scale[3] ?? 0;
  d[o + 28] = extra[0]; d[o + 29] = extra[1]; d[o + 30] = extra[2]; d[o + 31] = extra[3];
}

/** Model = table * T(local) * Ry(yaw) * Rx(rx) * Rz(rz) * S(scale). */
function tableModel(out: Mat4, local: V3, scale: V3, yaw = 0, rx = 0, rz = 0) {
  mat4.translate(tableMatrix, local, out);
  if (yaw) mat4.rotateY(out, yaw, out);
  if (rx) mat4.rotateX(out, rx, out);
  if (rz) mat4.rotateZ(out, rz, out);
  mat4.scale(out, scale, out);
  return out;
}

export class SceneBuilder {
  scene: FrameScene = newScene();
  blockVis = new Map<number, BlockVis>();
  pickupVis = new Map<number, PickupVis>();
  lockVis = new Map<number, LockVis>();
  swallows: Swallow[] = [];
  trails = new Map<number, V3[]>();
  beams: Array<{ kind: 'row' | 'area' | 'keg' | 'cross'; cx: number; cy: number; life: number; max: number }> = [];
  /** Lightning from the Thunder Drum: jagged bolts from the sky (world space), fading. */
  private bolts: Array<{ pts: V3[]; life: number; max: number }> = [];
  fever = 0;
  launcherKick = 0;
  homing: Homing[] = [];
  homeCount = 0;
  homePulse = 0;
  /** Sum of live firework light intensities last frame (debug/perf). */
  fxLightTotal = 0;
  /** Adapted exposure (1 = calm). */
  exposure = 1;
  rushing = new Set<number>();
  onHomeArrive: ((p: V3) => void) | null = null;
  private cabinet: Array<{ list: 'boxes' | 'cylinders' | 'spheres'; model: Mat4; color: number[]; params: number[]; scale: number[]; extra: number[] }> = [];
  backglassModel = mat4.create();
  /** Set by the game while an announce lights a backglass frame. */
  backglassHighlight: NonNullable<FrameScene['backglass']>['highlight'] = null;
  lanternPos: V3[] = [];
  backboxTop: V3[] = [];
  /** Syndicate telegraph: the rack at the foot of the backbox showing next turn's row. */
  private rackY = 0;
  private rackZ = 0;
  private intelPlan: RowPlan | null = null;
  private intelShown: RowPlan | null = null;
  private intelT = 9;
  /** Per-column sabotage flash on the rack (seconds left). */
  private sabFlash = new Float32Array(10);
  /** Agents available, and whether sabotage is possible right now (drives the rack's highlights). */
  agents = 0;
  private sabotageReady = false;
  /** Golden Tulip visuals and the jackpot-reel LCD over the backglass. */
  private tulipVis = new Map<number, { pulse: number; flap: number }>();
  bgCenter: V3 = [0, 0, 0];
  bgSize: [number, number] = [1, 1];
  /** Canvas device-pixel ratio and CSS width (set by the game): glyph floors are given in CSS px. */
  dpr = 1;
  viewCssW = 1;
  lcdUp = 0;
  /** Width of the reel screen as a fraction of the viewport width (last frame it was up). */
  lcdScreenFrac = 0.25;
  private lcdRect: [number, number, number, number] | null = null;
  private camRef: Camera | null = null;
  private simRef: Sim | null = null;
  private lastSpin: LcdSpin | null = null;
  private sinceStop = 9;
  lcdCenter: V3 = [0, 0, 0];

  constructor(public fx: Effects) {
    this.buildCabinet();
  }

  // ------------------------------------------------------------------ static cabinet
  private buildCabinet() {
    const add = (list: 'boxes' | 'cylinders' | 'spheres', local: V3, scale: V3, color: string, metal: number, rough: number, mat: number, emis = 0, rz = 0) => {
      const c = hexToLinear(color);
      this.cabinet.push({ list, model: tableModel(mat4.create(), local, scale, 0, 0, rz), color: [c[0], c[1], c[2], 1], params: [metal, rough, emis, mat], scale, extra: [0, 0, 0, 0] });
    };
    const W = TABLE_W, D = TABLE_D;
    const railW = 0.06, railH = 0.075;
    // side rails (cinnabar lacquer) + gold caps
    for (const sx of [-1, 1]) {
      add('boxes', [sx * (W / 2 + railW / 2), railH / 2 - 0.01, -D / 2], [railW, railH, D + 0.16], '#4a0810', 0, 0.22, 5);
      add('boxes', [sx * (W / 2 + railW / 2), railH - 0.006, -D / 2], [railW + 0.006, 0.01, D + 0.17], '#d4a24c', 1, 0.25, 0);
    }
    // far rail
    add('boxes', [0, railH / 2 - 0.01, -D - railW / 2 - 0.005], [W + 2 * railW, railH, railW], '#4a0810', 0, 0.22, 5);
    add('boxes', [0, railH - 0.006, -D - railW / 2 - 0.005], [W + 2 * railW + 0.006, 0.01, railW + 0.006], '#d4a24c', 1, 0.25, 0);
    // brass corner caps and round bosses, like the fittings on a mahjong case
    for (const sx of [-1, 1]) {
      const x = sx * (W / 2 + railW / 2);
      add('boxes', [x, railH / 2 - 0.008, -D - railW / 2 - 0.005], [railW + 0.016, railH + 0.012, railW + 0.016], '#c8963f', 1, 0.32, 0);
      add('boxes', [x, railH / 2 - 0.008, 0.045], [railW + 0.016, railH + 0.012, 0.07], '#c8963f', 1, 0.32, 0);
      for (const f of [0.25, 0.5, 0.75]) add('cylinders', [x, railH + 0.001, -D * f], [0.014, 0.006, 0.014], '#d9aa52', 1, 0.25, 0);
    }
    // front apron + lockdown bar (chrome)
    add('boxes', [0, 0.02, 0.055], [W + 2 * railW, 0.06, 0.07], '#1a0508', 0, 0.3, 5);
    add('cylinders', [0, 0.058, 0.06], [0.026, W + 2 * railW + 0.02, 0.026], '#e8e6e0', 1, 0.08, 0, 0, Math.PI / 2);
    // cabinet body under the table
    add('boxes', [0, -0.16, -D / 2], [W + 2 * railW + 0.02, 0.3, D + 0.2], '#12030a', 0, 0.35, 5);

    // Backbox: vertical (world-aligned), standing at the far end.
    const base = localToWorld([0, railH, -D - railW]);
    const bbW = W + 2 * railW + 0.04, bbH = 0.66, bbD = 0.16;
    const center: V3 = [base[0], base[1] + bbH / 2 + 0.03, base[2] - bbD / 2];
    const world = (c: V3, s: V3, color: string, metal: number, rough: number, mat: number, emis = 0) => {
      const m = mat4.translation(c);
      mat4.scale(m, s, m);
      const col = hexToLinear(color);
      this.cabinet.push({ list: 'boxes', model: m, color: [col[0], col[1], col[2], 1], params: [metal, rough, emis, mat], scale: s, extra: [0, 0, 0, 0] });
    };
    world(center, [bbW, bbH, bbD], '#14040a', 0, 0.25, 5);
    // Gold trim strips along the front edges (a full-depth gold lid read as a slab from steep cameras).
    world([center[0], center[1] + bbH / 2 + 0.006, center[2] + bbD / 2 - 0.006], [bbW + 0.012, 0.012, 0.024], '#d4a24c', 1, 0.25, 0);
    world([center[0], center[1] - bbH / 2 - 0.006, center[2] + bbD / 2 - 0.006], [bbW + 0.012, 0.012, 0.024], '#d4a24c', 1, 0.25, 0);
    // Stepped art-deco crown on top, dark lacquer.
    world([center[0], center[1] + bbH / 2 + 0.02, center[2] - 0.01], [bbW * 0.6, 0.04, bbD * 0.7], '#1c050c', 0, 0.3, 5);
    world([center[0], center[1] + bbH / 2 + 0.052, center[2] - 0.01], [bbW * 0.3, 0.024, bbD * 0.5], '#1c050c', 0, 0.3, 5);
    // neck between table and backbox
    world([base[0], base[1] + 0.015, base[2] - 0.05], [bbW, 0.05, 0.12], '#14040a', 0, 0.25, 5);
    // Syndicate telegraph: a mahjong rack across the foot of the backbox, the enemy's next hand
    // standing on it facing the player, one tile per playfield column
    this.rackY = base[1] + 0.03;
    this.rackZ = base[2] + 0.016;
    world([base[0], this.rackY - 0.004, this.rackZ], [W + 0.02, 0.008, 0.034], '#2a0a10', 0, 0.3, 5);
    world([base[0], this.rackY - 0.004, this.rackZ + 0.017], [W + 0.026, 0.011, 0.004], '#d4a24c', 1, 0.25, 0);
    for (let c = 0; c <= 10; c++) {
      world([(c * CELL - 220) * S, this.rackY + 0.004, this.rackZ - 0.004], [0.003, 0.014, 0.026], '#b8862f', 1, 0.3, 0);
    }
    // backglass panel model (plane XZ rotated to face +Z, slightly in front of the box face)
    this.bgCenter = [center[0], center[1] + 0.01, center[2] + bbD / 2 + 0.003];
    this.bgSize = [bbW - 0.06, bbH - 0.08];
    this.lcdCenter = [center[0], center[1] + 0.01 - 0.04 * (bbH - 0.08), center[2] + bbD / 2 + 0.016];
    const pm = mat4.translation([center[0], center[1] + 0.01, center[2] + bbD / 2 + 0.003]);
    mat4.rotateX(pm, Math.PI / 2, pm);
    mat4.scale(pm, [bbW - 0.06, 1, bbH - 0.08], pm);
    this.backglassModel = pm;
    this.backboxTop = [
      [center[0] - bbW / 2, center[1] + bbH / 2 + 0.06, center[2]],
      [center[0] + bbW / 2, center[1] + bbH / 2 + 0.06, center[2]],
    ];
    // red silk lanterns on the backbox corners
    for (const sx of [-1, 1]) {
      const lp: V3 = [center[0] + sx * (bbW / 2 + 0.035), center[1] + bbH / 2 - 0.09, center[2] + bbD / 2];
      this.lanternPos.push(lp);
      const m = mat4.translation(lp);
      mat4.scale(m, [0.045, 0.06, 0.045], m);
      const col = hexToLinear('#ff3b2f');
      this.cabinet.push({ list: 'spheres', model: m, color: [col[0], col[1], col[2], 1], params: [0, 0.5, 3.5, 6], scale: [0.045, 0.06, 0.045], extra: [0, 0, 0, 0] });
    }
  }

  // ------------------------------------------------------------------ events
  onEvent(e: SimEvent) {
    const R = this.fx.rand;
    switch (e.type) {
      case 'reset':
        this.blockVis.clear(); this.pickupVis.clear(); this.lockVis.clear(); this.swallows = []; this.trails.clear(); this.beams = []; this.fx.clear(); this.fever = 0;
        this.homing = []; this.homeCount = 0; this.rushing.clear();
        break;
      case 'ballRush':
        this.rushing.add(e.ball);
        break;
      case 'intel':
        this.intelPlan = e.plan;
        this.intelT = 0;
        break;
      case 'sabotage': {
        this.sabFlash[e.col] = 1;
        const p = this.rackSlot(e.col);
        this.fx.burstAt(p, 30, 0.5, PALETTES.mystic, 0.5, 0.004, 0.5, 1.6);
        this.fx.light(p, [0.4, 0.8, 1.0], 0.4, 0.6, 0.5, 0, 0.05);
        if (e.defused) this.fx.smoke(p, 6, 0.03, 0.05, 1.6, 0.6, 0.06);
        break;
      }
      case 'tulipSpawn': {
        const p = boardToWorld(e.x, e.y, 0.03);
        this.fx.burstAt(p, 26, 0.6, PALETTES.gold, 0.6, 0.005, 0.6, 1.5);
        this.fx.light(p, [1.0, 0.75, 0.3], 0.3, 0.6, 0.5, 0, 0.08);
        break;
      }
      case 'tulipCapture': {
        const v = this.tulipVis.get(e.tulip);
        if (v) { v.pulse = 1; v.flap = 1; }
        const p = boardToWorld(e.x, e.y, 0.04);
        this.fx.burstAt(p, 14, 0.45, PALETTES.gold, 0.4, 0.004, 0.8, 1.6);
        this.fx.light(p, [1.0, 0.7, 0.25], 0.25, 0.5, 0.3, 0, 0.06);
        break;
      }
      case 'tulipBump': {
        const v = this.tulipVis.get(e.tulip);
        if (v) v.pulse = Math.max(v.pulse, 0.5);
        break;
      }
      case 'reelStart':
        this.sinceStop = 9;
        break;
      case 'reelStop': {
        this.lastSpin = { result: e.result, reach: true, payout: e.payout, t: 99, dur: 99, fever: e.feverSpins > 0 };
        this.sinceStop = 0;
        if (e.payout) {
          const big = e.payout === 'jackpot' ? 3 : e.payout === 'sevens' ? 2 : 1;
          const pal = e.payout === 'jackpot' ? 'gold' : e.payout === 'sevens' ? 'clutch' : e.payout === 'strike' ? 'jade' : e.payout === 'agent' ? 'mystic' : 'lotus';
          for (let i = 0; i < 2 + big * 2; i++) this.fx.launchShell(boardToLocal(60 + R() * 320, 60 + R() * 260, 0.05), 3 + big + Math.floor(R() * 2), pal);
          this.fx.light(this.lcdCenter, [1.0, 0.75, 0.35], 0.6 * big, 1.6, 1.2, 0, 0.2);
          this.fever = Math.min(1, this.fever + 0.15 * big);
        }
        break;
      }
      case 'ballReturn':
        this.rushing.delete(e.ball);
        this.homing.push({ x: e.x, y: Math.min(e.y, LAUNCH_Y), vx: 0, trail: [] });
        break;
      case 'turnStart':
        this.homeCount = 0;
        break;
      case 'turnEnd': {
        // The verdict in the sky: a finale salvo sized by how much of the enemy line you broke.
        if (e.verdict === 'upbeat') {
          const n = 3 + Math.min(6, Math.round(e.downgradePct * 8 + e.blocksCleared * 0.3));
          const types: ShellType[] = ['willow', 'peony', 'crossette', 'ring', 'palm', 'chrysanthemum', 'glitter', 'willow', 'crackle'];
          const pals = ['imperial', 'lotus', 'mystic', 'gold', 'jade', 'dragon'];
          for (let i = 0; i < n; i++) {
            this.fx.after(i * 0.17, () => {
              const x = 40 + ((i * 97 + 31) % 360);
              this.fx.launchShell(boardToLocal(x, 60 + R() * 120, 0.05), 5 + Math.floor(R() * 3), pals[i % pals.length], types[i % types.length]);
            });
          }
        } else if (e.verdict === 'downbeat') {
          this.fx.launchShell(boardToLocal(220, 120, 0.05), 3, 'silver', 'willow');
        }
        break;
      }
      case 'gameOver':
        for (let i = 0; i < 4; i++) this.fx.after(i * 0.4, () => this.fx.launchShell(boardToLocal(60 + i * 106, 90, 0.05), 6, 'silver', 'willow'));
        break;
      case 'blockHit': {
        const v = this.blockVis.get(e.block);
        const mass = Math.max(1, e.hp);
        if (v) {
          v.flash = 1;
          const k = 0.55 * (e.speed / 560) / Math.pow(mass, 0.66);
          v.vx += -e.nx * k;
          v.vz += -e.ny * k;
        }
        const p = boardToWorld(e.x, e.y, BALL_RM);
        const col = hexToLinear(blockMaterial(e.maxHp, e.special).color);
        const n = 2 + Math.round(3 * (e.speed / 560));
        for (let i = 0; i < n; i++) {
          const a = R() * Math.PI * 2;
          const s = 0.4 + R() * 0.6 * (e.speed / 560);
          const dir = localToWorld([e.nx * 0.6 + Math.cos(a) * 0.5, 0.6 + R() * 0.8, e.ny * 0.6 + Math.sin(a) * 0.5]);
          this.fx.spark(p, [dir[0] * s, dir[1] * s, dir[2] * s], [3 + col[0] * 4, 2 + col[1] * 3, 1 + col[2] * 3], 0.25 + R() * 0.2, 0.0035, 2.5, 0.6);
        }
        this.fx.light(p, [1.0, 0.8, 0.55], 0.018 + 0.022 * (e.speed / 560), 0.25, 0.08, 0, 0.05);
        break;
      }
      case 'blockShatter': {
        const p = boardToWorld(e.cx, e.cy, 0.03);
        const col = hexToLinear(blockMaterial(e.maxHp, e.special).color);
        for (let i = 0; i < 26; i++) {
          const z = R(), a = R() * Math.PI * 2, s = 0.5 + R() * 0.9;
          const d = localToWorld([Math.cos(a) * (1 - z), 0.4 + z * 1.4, Math.sin(a) * (1 - z)]);
          this.fx.spark(p, [d[0] * s, d[1] * s, d[2] * s], [col[0] * 5 + 0.3, col[1] * 5 + 0.3, col[2] * 5 + 0.3], 0.6 + R() * 0.6, 0.006, 1.2, 1.0, PK.ember);
        }
        // Every broken block sends up a small shell in its material's colours.
        const [pal, type] = MATERIAL_SHELL[blockMaterial(e.maxHp, e.special).name] ?? ['imperial', 'peony'];
        if (!e.special && e.dangerLevel < 1) this.fx.launchShell(boardToLocal(e.cx, e.cy, 0.04), 1 + Math.min(3, Math.floor(e.maxHp / 8)) + Math.floor(this.fever * 2), pal, type);
        this.fx.burstAt(p, 14, 0.8, [[1, 0.85, 0.5]], 0.35, 0.004, 0.5, 2.0);
        this.fx.light(p, [col[0] * 0.6 + 0.4, col[1] * 0.6 + 0.3, col[2] * 0.6 + 0.2], 0.14, 0.6, 0.35, 0, 0.07);
        this.blockVis.delete(e.block);
        break;
      }
      case 'blastDamage': {
        const v = this.blockVis.get(e.block);
        if (v) v.flash = 1;
        if (e.destroyed) {
          const p = boardToWorld(e.cx, e.cy, 0.03);
          this.fx.burstAt(p, 22, 0.9, PALETTES.dragon, 0.7, 0.006, 0.8, 1.5);
          this.blockVis.delete(e.block);
        }
        break;
      }
      case 'bomb': {
        const tier = Math.min(8, 5 + Math.floor(e.turnFever / 3));
        this.fx.launchShell(boardToLocal(e.cx, e.cy, 0.04), tier, 'dragon', e.kind === 'bomb_row' ? 'palm' : 'crossette');
        this.fx.after(0.22, () => this.fx.launchShell(boardToLocal(e.cx + 30, e.cy, 0.04), tier - 1, 'imperial', 'willow'));
        if (tier >= 6) this.fx.after(0.45, () => this.fx.launchShell(boardToLocal(e.cx - 30, e.cy, 0.04), tier - 2, 'gold', 'ring'));
        const p = boardToWorld(e.cx, e.cy, 0.05);
        this.fx.light(p, [1.0, 0.45, 0.12], 1.0, 1.6, 0.7, 0, 0.18);
        this.fx.burstAt(p, 60, 1.6, PALETTES.dragon, 0.8, 0.007, 0.6, 1.4);
        this.beams.push({ kind: e.kind === 'bomb_row' ? 'row' : e.kind === 'bomb_keg' ? 'keg' : 'area', cx: e.cx, cy: e.cy, life: e.kind === 'bomb_keg' ? 0.7 : 0.45, max: e.kind === 'bomb_keg' ? 0.7 : 0.45 });
        if (e.kind === 'bomb_keg') {
          // the keg: a ring of bursts round the vault
          for (let k = 0; k < 6; k++) {
            const a = (k / 6) * Math.PI * 2;
            this.fx.after(0.05 + k * 0.06, () => this.fx.launchShell(boardToLocal(e.cx + Math.cos(a) * 60, e.cy + Math.sin(a) * 60, 0.04), tier - 1, k % 2 ? 'gold' : 'dragon', 'crackle'));
          }
          this.fx.light(p, [1.0, 0.55, 0.2], 1.6, 2.2, 0.9, 0, 0.25);
        }
        this.fever = Math.min(1, this.fever + 0.25);
        break;
      }
      case 'pickupHit': {
        const v = this.pickupVis.get(e.pickup);
        if (v) v.pulse = 1;
        const pal = e.kind.startsWith('split') ? 'mystic' : 'lotus';
        this.fx.launchShell(boardToLocal(e.x, e.y, 0.03), e.fwTier, pal);
        const c = hexToLinear(PICKUP_COLORS[e.kind]);
        this.fx.light(boardToWorld(e.x, e.y, 0.04), c, 0.25, 0.5, 0.3, 0, 0.07);
        this.fever = Math.min(1, this.fever + 0.04);
        break;
      }
      case 'treasure': {
        const p = boardToWorld(e.x, e.y, 0.05);
        const pal = e.kind === 'chest' ? 'gold' : e.kind === 'seal' ? 'jade' : e.kind === 'thunder' ? 'silver' : e.kind === 'tiger' ? 'imperial' : 'dragon';
        const col = e.kind === 'keg' ? [1.0, 0.5, 0.15] : hexToLinear(PICKUP_COLORS[e.kind]);
        this.fx.launchShell(boardToLocal(e.x, e.y, 0.04), 7, pal, e.kind === 'chest' ? 'glitter' : 'chrysanthemum');
        this.fx.after(0.25, () => this.fx.launchShell(boardToLocal(e.x - 40, e.y, 0.04), 6, pal, 'ring'));
        this.fx.after(0.4, () => this.fx.launchShell(boardToLocal(e.x + 40, e.y, 0.04), 6, pal, 'willow'));
        this.fx.burstAt(p, 70, 1.4, PALETTES[pal], 0.8, 0.006, 0.7, 1.6);
        this.fx.light(p, col as V3, 1.2, 1.6, 0.8, 0, 0.2);
        this.fever = Math.min(1, this.fever + 0.3);
        break;
      }
      case 'thunder': {
        this.beams.push({ kind: 'cross', cx: e.x, cy: e.y, life: 0.6, max: 0.6 });
        // three jagged bolts out of the sky onto the drum
        for (let k = 0; k < 3; k++) {
          const end = boardToWorld(e.x, e.y, 0.03);
          const pts: V3[] = [];
          const n = 10;
          for (let j = 0; j <= n; j++) {
            const u = j / n;
            const jit = j === n ? 0 : 0.05 * (1 - u * 0.6);
            pts.push([end[0] + (Math.random() - 0.5) * jit + (1 - u) * (k - 1) * 0.12, end[1] + (1 - u) * 1.1, end[2] + (Math.random() - 0.5) * jit + (1 - u) * 0.1]);
          }
          this.bolts.push({ pts, life: 0.32 + k * 0.08, max: 0.32 + k * 0.08 });
        }
        const p = boardToWorld(e.x, e.y, 0.05);
        this.fx.light(p, [0.6, 0.8, 1.0], 2.2, 2.6, 0.5, 0, 0.3);
        this.fx.burstAt(p, 80, 1.8, PALETTES.silver, 0.8, 0.006, 0.6, 1.6);
        for (let k = 1; k <= 3; k++) {
          this.fx.after(k * 0.07, () => {
            for (const [dx, dy] of [[k, 0], [-k, 0], [0, k], [0, -k]]) {
              const x = e.x + dx * CELL, y = e.y + dy * CELL;
              if (x > 0 && x < 440 && y > 0 && y < 590) this.fx.burstAt(boardToWorld(x, y, 0.04), 14, 0.7, PALETTES.mystic, 0.5, 0.004, 0.5, 1.5);
            }
          });
        }
        this.fever = Math.min(1, this.fever + 0.3);
        break;
      }
      case 'sealHold': {
        // the Syndicate's ranks freeze: a jade shimmer across the board
        for (let k = 0; k < 5; k++) this.fx.after(k * 0.08, () => this.fx.launchShell(boardToLocal(44 + k * 88, 120 + (k % 2) * 60, 0.04), 4, 'jade', 'ring'));
        this.fx.light(boardToWorld(220, 200, 0.2), [0.3, 1.0, 0.6], 1.2, 2.5, 1.0, 0, 0.2);
        break;
      }
      case 'tigerVolley':
        this.fx.light(boardToWorld(this.simRef?.launchX ?? 220, 560, 0.08), [1.0, 0.45, 0.1], 1.0, 1.2, 0.8, 0, 0.15);
        break;
      case 'lockSpawn': {
        const p = boardToWorld(e.x, e.y, 0.04);
        this.fx.burstAt(p, 18, 0.6, PALETTES.jade, 0.5, 0.004, 0.6, 1.6);
        this.fx.light(p, [0.3, 1.0, 0.6], 0.2, 0.6, 0.5, 0, 0.07);
        break;
      }
      case 'lockCapture': {
        const v = this.lockVis.get(e.lock);
        if (v) v.pulse = 1;
        this.swallows.push({ lock: e.lock, from: boardToLocal(e.bx, e.by, BALL_RM), t: 0, trail: [] });
        const p = boardToWorld(e.x, e.y, 0.06);
        this.fx.burstAt(p, 24, 0.7, PALETTES.jade, 0.5, 0.005, 0.7, 1.4);
        this.fx.light(p, [0.35, 1.0, 0.55], 0.35 + e.held * 0.12, 0.7, 0.45, 0, 0.08);
        this.fx.launchShell(boardToLocal(e.x, e.y, 0.06), 2 + e.held, 'jade', e.held >= 2 ? 'ring' : 'peony');
        this.fever = Math.min(1, this.fever + 0.08);
        break;
      }
      case 'multiball': {
        const v = this.lockVis.get(e.lock);
        if (v) { v.pulse = 1; v.breath = 1; }
        const p = boardToWorld(e.x, e.y, 0.08);
        this.fx.light(p, e.jailbreak ? [1.0, 0.3, 0.2] : [0.5, 1.0, 0.45], 1.2, 1.6, 0.9, 0, 0.16);
        this.fx.burstAt(p, 70, 1.5, e.jailbreak ? PALETTES.dragon : PALETTES.jade, 0.9, 0.007, 0.7, 1.2);
        const n = e.jailbreak ? 2 : 4;
        const shells: Array<[string, ShellType]> = [['dragon', 'palm'], ['jade', 'willow'], ['gold', 'chrysanthemum'], ['jade', 'crossette']];
        for (let i = 0; i < n; i++) this.fx.after(0.12 + i * 0.2, () => this.fx.launchShell(boardToLocal(e.x + (i - 1.5) * 34, e.y - 20, 0.06), e.jailbreak ? 5 : 7 - (i >> 1), shells[i][0], shells[i][1]));
        this.fever = Math.min(1, this.fever + (e.jailbreak ? 0.2 : 0.45));
        break;
      }
      case 'lockEject': {
        // flame puff at the dragon's mouth, thrown along the ball's heading
        const v = this.lockVis.get(e.lock);
        if (v) v.breath = 1;
        const p = boardToWorld(e.x, e.y + 4, 0.075);
        const sp = Math.hypot(e.vx, e.vy) || 1;
        for (let i = 0; i < 8; i++) {
          const s2 = 0.25 + R() * 0.5;
          const d = localToWorld([(e.vx / sp) * 0.8 + (R() - 0.5) * 0.5, 0.3 + R() * 0.5, (e.vy / sp) * 0.8 + (R() - 0.5) * 0.5]);
          this.fx.spark(p, [d[0] * s2, d[1] * s2, d[2] * s2], [4.5, 1.6 + R(), 0.4], 0.25 + R() * 0.2, 0.005, 1.5, 0.8, PK.ember);
        }
        this.fx.light(p, [1.0, 0.55, 0.2], 0.16, 0.5, 0.12, 0.4, 0.06);
        break;
      }
      case 'loopSpawn': {
        const p = boardToWorld(e.x, e.y, 0.05);
        this.fx.burstAt(p, 16, 0.6, [[0.8, 0.9, 1.0], [1, 0.85, 0.5]], 0.5, 0.004, 0.6, 1.6);
        this.fx.light(p, [0.8, 0.9, 1.0], 0.2, 0.6, 0.5, 0, 0.07);
        break;
      }
      case 'loopExit': {
        const p = boardToWorld(e.x, e.y, 0.03);
        this.fx.burstAt(p, 10 + e.combo * 4, 0.7, [[0.75, 0.9, 1.0], [1, 0.9, 0.6]], 0.35, 0.004, 0.5, 2.0);
        this.fx.light(p, [0.7, 0.85, 1.0], 0.2 + 0.08 * Math.min(5, e.combo), 0.6, 0.3, 0, 0.06);
        if (e.combo >= 2) this.fx.launchShell(boardToLocal(e.x, e.y - 30, 0.05), Math.min(7, 2 + e.combo), 'mystic', e.combo >= 4 ? 'crossette' : 'ring');
        this.fever = Math.min(1, this.fever + 0.05);
        break;
      }
      case 'midnight': {
        const p = boardToWorld(e.x, e.y, 0.1);
        this.fx.light(p, [1.0, 0.85, 0.5], 1.1, 1.5, 0.9, 0, 0.16);
        const shells: Array<[string, ShellType]> = [['gold', 'chrysanthemum'], ['silver', 'ring'], ['gold', 'willow'], ['imperial', 'crossette'], ['gold', 'palm']];
        for (let i = 0; i < shells.length; i++) this.fx.after(0.15 + i * 0.22, () => this.fx.launchShell(boardToLocal(60 + i * 80, 80 + (i % 2) * 40, 0.05), 6, shells[i][0], shells[i][1]));
        this.fever = Math.min(1, this.fever + 0.4);
        break;
      }
      case 'clutch': {
        const tier = Math.min(7, 3 + e.dangerLevel * 2);
        this.fx.launchShell(boardToLocal(e.cx, e.cy, 0.04), tier, 'clutch', e.dangerLevel >= 2 ? 'glitter' : 'crackle');
        if (e.dangerLevel >= 2) this.fx.after(0.2, () => this.fx.launchShell(boardToLocal(e.cx + e.fireJitter, e.cy - 10, 0.04), tier - 1, 'imperial', 'chrysanthemum'));
        this.fx.light(boardToWorld(e.cx, e.cy, 0.05), [1.0, 0.15, 0.2], 0.8, 1.0, 0.6, 0, 0.14);
        break;
      }
      case 'ballLaunch':
        this.launcherKick = 1;
        this.fx.burstAt(boardToWorld(e.x, e.y, BALL_RM), 3, 0.35, [[1, 0.8, 0.4]], 0.18, 0.003, 0.2, 3);
        break;
      case 'museReveal':
      case 'dynasty':
        if (e.type === 'dynasty' && !e.announce) break;
        for (let i = 0; i < (e.type === 'dynasty' ? 5 : 3); i++) {
          const x = 40 + R() * 360;
          this.fx.launchShell(boardToLocal(x, 20 + R() * 60, 0.05), 3 + Math.floor(R() * 3), e.type === 'dynasty' ? 'imperial' : (e.kind === 'princess' ? 'lotus' : 'mystic'));
        }
        break;
    }
  }

  // ------------------------------------------------------------------ frame
  build(sim: Sim, alpha: number, time: number, dt: number, cam: Camera): FrameScene {
    this.camRef = cam;
    this.simRef = sim;
    const sc = this.scene;
    sc.boxes.reset(); sc.spheres.reset(); sc.cylinders.reset(); sc.octas.reset();
    sc.glyphs.reset(); sc.fx.reset(); sc.lights.reset();
    sc.time = time;
    sc.dt = dt;
    this.fx.update(dt);
    this.fever = Math.max(0, this.fever - dt * 0.12);
    this.launcherKick = Math.max(0, this.launcherKick - dt * 8);

    for (const c of this.cabinet) pushInst(sc[c.list], c.model, c.color, c.params, c.scale, c.extra);

    const right: V3 = [cam.view[0], cam.view[4], cam.view[8]];
    const up: V3 = [cam.view[1], cam.view[5], cam.view[9]];

    // ---- blocks
    let maxRow = 0;
    const live = new Set<number>();
    for (const b of sim.blocks) {
      live.add(b.id);
      let v = this.blockVis.get(b.id);
      const mass = Math.max(1, b.hp);
      const targetH = 0.026 + 0.055 * Math.min(1, Math.log1p(b.hp) / Math.log1p(60));
      if (!v) { v = { ox: 0, oz: 0, vx: 0, vz: 0, flash: 0, h: targetH, mass }; this.blockVis.set(b.id, v); }
      // Spring-damper: heavier blocks wobble slower and less (same model as the impact sound).
      const w = (2 * Math.PI * 9) / Math.cbrt(mass);
      const zeta = 0.18;
      for (let k = 0; k < 2; k++) {
        const h = dt / 2;
        v.vx += (-w * w * v.ox - 2 * zeta * w * v.vx) * h; v.ox += v.vx * h;
        v.vz += (-w * w * v.oz - 2 * zeta * w * v.vz) * h; v.oz += v.vz * h;
      }
      v.flash = Math.max(0, v.flash - dt * 5);
      v.h += (targetH - v.h) * Math.min(1, dt * 10);
      if (b.row > maxRow) maxRow = b.row;
      const mat = blockMaterial(b.maxHp, b.special, b.armored);
      const col = hexToLinear(mat.color);
      const danger = Math.max(0, Math.min(1, (b.row - (DANGER_ROW - 4)) / 3));
      const local: V3 = [(b.x + CELL / 2 - 220) * S + v.ox, v.h / 2, (b.y + CELL / 2 - 590) * S + v.oz];
      tableModel(m4, local, [BLOCK_W, v.h, BLOCK_W], 0, v.oz * 6, -v.ox * 6);
      pushInst(sc.boxes, m4, [col[0], col[1], col[2], 1], [mat.metal, mat.rough, 0, 1], [BLOCK_W, v.h, BLOCK_W, motifFor(mat.name, b.special, b.armored)],
        [1 - b.hp / b.maxHp, danger, v.flash, tileFx(b.special, b.armored)]);
      // HP numeral billboard
      // HP painted in ink on the tile face (deep vermilion when the tile nears the danger line)
      const face = localToWorld([local[0], v.h + 0.008, local[2] + 0.008]);
      if (b.armored) {
        // vault wall: gold numerals on the gunmetal face (red-gold as it nears the line)
        this.text(String(b.hp), face, tileNumeralSize(b.hp), [1.0, 0.78 - danger * 0.4, 0.38 - danger * 0.2], 0.25 + danger * 0.5, false, this.tileFloor(face, b.hp));
      } else if (b.special !== 'bomb_keg') {
        const ink = danger > 0 ? [0.55 + danger * 0.3, 0.05, 0.03] : [0.07, 0.05, 0.045];
        this.text(String(b.hp), face, tileNumeralSize(b.hp), ink, danger * 0.6, true, this.tileFloor(face, b.hp));
      }
    }
    for (const id of this.blockVis.keys()) if (!live.has(id)) this.blockVis.delete(id);
    sc.danger = Math.max(0, Math.min(1, (maxRow - (DANGER_ROW - 5)) / 4));

    this.agents = sim.agents;
    this.sabotageReady = sim.agents > 0 && sim.phase === 'AIMING';
    this.drawTelegraph(dt, time);

    // ---- pickups
    const livePickups = new Set<number>();
    for (const p of sim.pickups) {
      livePickups.add(p.id);
      let v = this.pickupVis.get(p.id);
      if (!v) { v = { pulse: 0, spin: Math.random() * 6 }; this.pickupVis.set(p.id, v); }
      v.pulse = Math.max(0, v.pulse - dt * 3);
      v.spin += dt * (1.2 + v.pulse * 8);
      const col = hexToLinear(PICKUP_COLORS[p.kind]);
      const hit = p.hitsThisTurn > 0 ? 1 : 0;
      const bob = Math.sin(time * 2.2 + p.id) * 0.004;
      if (isTreasure(p.kind)) { this.drawTreasure(p.kind, p.x, p.y, v.spin, v.pulse, hit, time, bob); continue; }
      if (p.kind.startsWith('split')) {
        const s = 0.015 * (1 + v.pulse * 0.4);
        const l: V3 = [(p.x - 220) * S, 0.03 + bob, (p.y - 590) * S];
        tableModel(m4, l, [s, s, s], v.spin, 0.3, 0);
        pushInst(sc.octas, m4, [col[0], col[1], col[2], 1], [0, 0.05, 0, 4], [s, s, s], [v.pulse + hit * 0.5, 0, 0, 0]);
        this.glow(localToWorld(l), 0.07, [col[0] * 0.8, col[1] * 0.8, col[2] * 0.8], 0.6 + v.pulse);
        sc.lights.count < MAX_LIGHTS && this.pushLight(localToWorld([l[0], 0.06, l[2]]), col, 0.06 + v.pulse * 0.15, 0.28, 0, 0.07);
        this.text(PICKUP_LABEL[p.kind], localToWorld([l[0], 0.06 + bob, l[2]]), 0.034, [0.7, 0.97, 1.0], 0.25);
      } else {
        const r = 0.032 * (1 + v.pulse * 0.25);
        const l: V3 = [(p.x - 220) * S, 0.012 + bob, (p.y - 590) * S];
        tableModel(m4, l, [r, 0.008, r], v.spin * 0.5, 0, 0);
        pushInst(sc.cylinders, m4, [col[0], col[1], col[2], 1], [0, 0.25, 0, 3], [r, 0.008, r], [v.pulse + hit * 0.5, 0, 0, 0]);
        this.glow(localToWorld([l[0], 0.004, l[2]]), 0.075, [col[0] * 0.7, col[1] * 0.7, col[2] * 0.7], 0.5 + v.pulse);
        this.pushLight(localToWorld([l[0], 0.05, l[2]]), col, 0.05 + v.pulse * 0.15, 0.26, 0, 0.07);
        this.text(PICKUP_LABEL[p.kind], localToWorld([l[0], 0.032 + bob, l[2]]), 0.036, [1.0, 0.9, 0.7], 0.2);
      }
    }
    for (const id of this.pickupVis.keys()) if (!livePickups.has(id)) this.pickupVis.delete(id);

    // ---- Jade Dragon Pagoda ball locks
    const liveLocks = new Set<number>();
    for (const L of sim.locks) {
      liveLocks.add(L.id);
      let v = this.lockVis.get(L.id);
      if (!v) { v = { pulse: 0, breath: 0, jail: 0, mouth: localToWorld([(L.x - 220) * S, 0.07, (L.y - 590) * S]) }; this.lockVis.set(L.id, v); }
      v.pulse = Math.max(0, v.pulse - dt * 2.5);
      v.breath = Math.max(0, v.breath - dt * 3);
      v.jail = L.jailbreak ? 1 : 0;
      v.mouth = this.drawPagoda(L.x, L.y, L.held, L.capacity, L.spent, v, time, L.id);
    }
    for (let i = this.swallows.length - 1; i >= 0; i--) {
      const sw = this.swallows[i];
      const v = this.lockVis.get(sw.lock);
      sw.t += dt / 0.32;
      if (!v || sw.t >= 1) { this.swallows.splice(i, 1); continue; }
      const a = localToWorld(sw.from), b = v.mouth, t = sw.t;
      const e = t * t * (3 - 2 * t);
      const p: V3 = [a[0] + (b[0] - a[0]) * e, a[1] + (b[1] - a[1]) * e + Math.sin(Math.PI * t) * 0.05, a[2] + (b[2] - a[2]) * e];
      const r = BALL_RM * (1 - 0.6 * t);
      mat4.translation(p, m4); mat4.scale(m4, [r, r, r], m4);
      pushInst(sc.spheres, m4, [0.95, 0.93, 0.9, 1], [1, 0.07, 0, 2], [r, r, r], [0.8, 0, 0, 0]);
      sw.trail.push(p); while (sw.trail.length > 8) sw.trail.shift();
      this.ribbon(sw.trail, BALL_RM * 0.8, [0.8, 2.6, 1.4], 0.6, cam);
    }
    for (const id of this.lockVis.keys()) if (!liveLocks.has(id)) this.lockVis.delete(id);

    // ---- Golden Tulips (pachinko start pockets) and the reel LCD
    const liveT = new Set<number>();
    for (const T of sim.tulips) { liveT.add(T.id); this.drawTulip(T.id, T.x, T.y, T.open > 0, sim.tulipClosed(), Math.max(0, sim.reels.length - 1), time, dt); }
    for (const id of this.tulipVis.keys()) if (!liveT.has(id)) this.tulipVis.delete(id);
    this.sinceStop += dt;
    const lcdTarget = sim.reels.length > 0 || this.sinceStop < 2.4 ? 1 : 0;
    this.lcdUp += (lcdTarget - this.lcdUp) * Math.min(1, dt * (lcdTarget ? 7 : 4));
    if (this.lcdUp < 0.01 && !lcdTarget) this.lcdUp = 0;
    sc.lcd = null;
    this.lcdRect = null;
    if (this.lcdUp > 0) {
      const u = this.lcdUp;
      const sx = Math.min(1, u * 2.2), sy = Math.max(0.004, u < 0.45 ? 0.004 : (u - 0.45) / 0.55);
      const w = this.bgSize[0] * LCD_FRAC, h = w / 2;
      // The screen swings out of the backglass to face the player: from the steep phone camera the
      // backglass is seen at a grazing angle, which squashed the reels to a sliver.
      const c0 = this.lcdCenter;
      const toCam = [cam.pos[1] - c0[1], cam.pos[2] - c0[2]];
      const tilt = Math.max(0, Math.min(1.25, Math.atan2(toCam[0], toCam[1]))) * Math.min(1, u * 1.4);
      // pivot about the bottom edge so the top doesn't sink into the box
      const c: V3 = [c0[0], c0[1], c0[2] + (h / 2) * Math.sin(tilt) + 0.004];
      const frame = mat4.translation(c);
      mat4.rotateX(frame, -tilt, frame);
      const lm = mat4.rotateX(frame, Math.PI / 2);
      mat4.scale(lm, [w * sx, 1, h * sy], lm);
      sc.lcd = { model: lm, intensity: 1.25 * Math.min(1, u * 1.5) };
      // how wide the screen is on screen (fraction of the viewport), so the game can paint it 1:1
      const edge = (s: number) => cam.project(vec3.transformMat4([s * w / 2, 0, 0], frame) as V3)[0];
      this.lcdScreenFrac = Math.abs(edge(1) - edge(-1)) / 2;
      // its on-screen rectangle: overlay numerals behind it are skipped (they draw without depth)
      const R: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
      for (const [ax, ay] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        const q = cam.project(vec3.transformMat4([ax * (w + 0.026) * sx / 2, ay * (h + 0.026) * sy / 2, 0], frame) as V3);
        R[0] = Math.min(R[0], q[0]); R[1] = Math.min(R[1], q[1]); R[2] = Math.max(R[2], q[0]); R[3] = Math.max(R[3], q[1]);
      }
      this.lcdRect = R;
      // gold bezel behind the screen (its front face must stay clear of the screen's plane, or the
      // two z-fight into gold streaks across the reels)
      mat4.translate(frame, [0, 0, -0.010], m4);
      mat4.scale(m4, [(w + 0.026) * sx, (h + 0.026) * sy, 0.012], m4);
      const gold = hexToLinear('#d4a24c');
      pushInst(sc.boxes, m4, [gold[0], gold[1], gold[2], 1], [1, 0.28, 0, 0], [(w + 0.026) * sx, (h + 0.026) * sy, 0.012, 0], [0, 0, 0, 0]);
      this.pushLight([c[0], c[1], c[2] + 0.15], [1.0, 0.6, 0.35], 0.05 * u, 0.9, 0, 0.12);
    }

    // ---- Bund clock-tower loops, and the balls riding their wireforms
    for (const O of sim.loops) {
      const rides = sim.riding.filter((r) => r.loop === O.id);
      this.drawClockTower(O.x, O.y, sim.clockHour, rides.map((r) => r.t / r.dur), time, O.id, cam, O.rides >= LOOP_TURN_CAP);
    }

    // ---- balls + tracer trails
    const liveBalls = new Set<number>();
    for (const b of sim.balls) {
      liveBalls.add(b.id);
      const x = b.px + (b.x - b.px) * alpha, y = b.py + (b.y - b.py) * alpha;
      const local: V3 = [(x - 220) * S, BALL_RM, (y - 590) * S];
      tableModel(m4, local, [BALL_RM, BALL_RM, BALL_RM]);
      // a Tiger Talisman volley runs red-hot
      const heat = Math.max(sim.volleyDamage > 1 ? 0.85 : 0, (b.speedBoost - 1) / 0.48);
      pushInst(sc.spheres, m4, [0.95, 0.93, 0.9, 1], [1, 0.07, 0, 2], [BALL_RM, BALL_RM, BALL_RM], [heat, 0, 0, 0]);
      const wp = localToWorld(local);
      let tr = this.trails.get(b.id);
      if (!tr) { tr = []; this.trails.set(b.id, tr); }
      tr.push(wp);
      const maxLen = heat > 0.3 ? 16 : 9;
      while (tr.length > maxLen) tr.shift();
      const rush = this.rushing.has(b.id);
      const tc: [number, number, number] = rush ? [1.6, 2.2, 3.4] : heat > 0.01 ? [3.2, 1.2 + (1 - heat) * 0.8, 0.35] : [2.2, 1.6, 0.8];
      this.ribbon(tr, BALL_RM * (rush ? 0.75 : 0.9 + heat * 0.6), tc, rush ? 0.5 : 0.55 + heat * 0.6, cam);
    }

    // ---- returned balls roll home along the rail to the next launch point
    {
      const home = sim.phase === 'SHOOTING' ? Math.max(24, Math.min(LOGICAL_W - 24, sim.nextLaunchX ?? sim.launchX)) : sim.launchX;
      this.homePulse = Math.max(0, this.homePulse - dt * 4);
      for (let i = this.homing.length - 1; i >= 0; i--) {
        const h = this.homing[i];
        // drop onto the rail, then accelerate toward home
        h.y += (LAUNCH_Y - h.y) * Math.min(1, dt * 14);
        const dx = home - h.x;
        const dir = Math.sign(dx);
        h.vx += dir * 5200 * dt;
        if (Math.sign(h.vx) !== dir) h.vx = dir * 200;
        h.vx = Math.max(-1600, Math.min(1600, h.vx));
        const step = h.vx * dt;
        const arrived = Math.abs(dx) <= Math.abs(step) + 1.5 && Math.abs(LAUNCH_Y - h.y) < 3;
        h.x = arrived ? home : h.x + step;
        const local: V3 = [(h.x - 220) * S, BALL_RM, (h.y - 590) * S];
        tableModel(m4, local, [BALL_RM, BALL_RM, BALL_RM]);
        pushInst(sc.spheres, m4, [0.95, 0.93, 0.9, 1], [1, 0.07, 0, 2], [BALL_RM, BALL_RM, BALL_RM], [0, 0, 0, 0]);
        const wp = localToWorld(local);
        h.trail.push(wp);
        while (h.trail.length > 7) h.trail.shift();
        this.ribbon(h.trail, BALL_RM * 0.7, [1.4, 1.8, 2.6], 0.35, cam);
        if (arrived) {
          this.homing.splice(i, 1);
          this.homeCount++;
          this.homePulse = 1;
          this.fx.burstAt(wp, 4, 0.25, [[1, 0.85, 0.5]], 0.2, 0.003, 0.3, 3);
          this.onHomeArrive?.(wp);
        }
      }
      if (sim.phase === 'SHOOTING' && this.homeCount > 0) {
        const l = boardToLocal(home, LAUNCH_Y, 0.004);
        this.flatQuad(l, 0.04 + this.homePulse * 0.02, [0.5, 0.75, 1.2], 0.35 + this.homePulse * 0.5, 4);
        this.text(`×${this.homeCount}`, localToWorld([l[0], 0.05, l[2] + 0.012]), 0.036, [0.8, 0.92, 1.0], 0.15);
      }
    }
    for (const id of this.trails.keys()) if (!liveBalls.has(id)) this.trails.delete(id);

    // ---- launcher
    {
      const lx = sim.launchX;
      const l = boardToLocal(lx, LAUNCH_Y, 0.006);
      tableModel(m4, l, [0.036, 0.012, 0.036]);
      pushInst(sc.cylinders, m4, [0.95, 0.65, 0.25, 1], [1, 0.25, 0, 0], [0.036, 0.012, 0.036], [0, 0, 0, 0]);
      tableModel(m4, [l[0], 0.014, l[2]], [0.022, 0.006, 0.022]);
      pushInst(sc.cylinders, m4, [1.0, 0.6, 0.25, 1], [0, 0.4, 2.5 + this.launcherKick * 6, 6], [0.022, 0.006, 0.022], [0, 0, 0, 0]);
      if (sim.phase === 'AIMING') {
        tableModel(m4, [l[0], BALL_RM + 0.004, l[2]], [BALL_RM, BALL_RM, BALL_RM]);
        pushInst(sc.spheres, m4, [0.95, 0.93, 0.9, 1], [1, 0.07, 0, 2], [BALL_RM, BALL_RM, BALL_RM], [0, 0, 0, 0]);
      }
      this.pushLight(localToWorld([l[0], 0.05, l[2]]), [1.0, 0.65, 0.3], 0.08 + this.launcherKick * 0.12, 0.4, 0, 0.08);
      const count = sim.phase === 'SHOOTING' ? sim.volleyRemaining : sim.ballCount + sim.pendingExtraBalls;
      if (count > 0) this.text(`×${count}`, localToWorld([l[0], 0.045, l[2] + 0.01]), 0.042, [1.0, 0.85, 0.55], 0.2);
    }

    // ---- aim preview ribbon (8 bounces)
    if (sim.phase === 'AIMING' && sim.previewPath.length > 1) {
      const pts = sim.previewPath;
      let dist = 0;
      for (let k = 0; k + 1 < pts.length; k++) {
        const a = boardToLocal(pts[k].x, pts[k].y, BALL_RM * 0.3), b = boardToLocal(pts[k + 1].x, pts[k + 1].y, BALL_RM * 0.3);
        const col: [number, number, number] = k < 2 ? [3.0, 2.4, 1.1] : k < 5 ? [3.0, 0.7, 1.0] : [0.5, 2.0, 2.8];
        const fade = Math.max(0.25, 1 - k * 0.09);
        dist = this.flatSegment(a, b, 0.0045, col, fade, dist);
        if (pts[k + 1].toy) {
          // the sightline ends in the dragon's mouth: a pulsing jade ring
          const pulse = 0.75 + 0.25 * Math.sin(time * 7);
          const tc: [number, number, number] = pts[k + 1].toy === 'tulip' ? [3.2, 2.0, 0.5] : [0.6, 3.2, 1.6];
          this.flatQuad(b, 0.05 * pulse + 0.02, tc, 1, 2);
        } else if (k + 1 < pts.length - 1 || !pts[k + 1].isFloor) this.flatQuad(b, 0.024, col, fade * 0.9, 2);
      }
    }

    // ---- bomb beams
    for (let i = this.beams.length - 1; i >= 0; i--) {
      const bm = this.beams[i];
      bm.life -= dt;
      if (bm.life <= 0) { this.beams.splice(i, 1); continue; }
      const f = bm.life / bm.max;
      if (bm.kind === 'row') {
        this.flatSegment(boardToLocal(0, bm.cy, 0.02), boardToLocal(440, bm.cy, 0.02), 0.05 * f + 0.01, [4, 2.2, 0.6], f, 0, 1);
      } else if (bm.kind === 'cross') {
        const w = 0.05 * f + 0.012, c: [number, number, number] = [1.6, 2.4, 5];
        this.flatSegment(boardToLocal(0, bm.cy, 0.02), boardToLocal(440, bm.cy, 0.02), w, c, f, 0, 1);
        this.flatSegment(boardToLocal(bm.cx, 0, 0.02), boardToLocal(bm.cx, 590, 0.02), w, c, f, 0, 1);
      } else {
        const big = bm.kind === 'keg' ? 5.8 : 3.8;
        this.flatQuad(boardToLocal(bm.cx, bm.cy, 0.02), CELL * big * S * (1.2 - f * 0.6), [4, 1.2, 0.4], f, 2);
      }
    }
    for (let i = this.bolts.length - 1; i >= 0; i--) {
      const B = this.bolts[i];
      B.life -= dt;
      if (B.life <= 0) { this.bolts.splice(i, 1); continue; }
      const f = B.life / B.max;
      // flicker: lightning strobes rather than fades
      const fl = f * (0.55 + 0.45 * Math.sin(time * 90 + i));
      this.ribbon(B.pts, 0.006 + 0.01 * f, [3, 3.6, 6], fl, cam);
      this.pushLight(B.pts[Math.floor(B.pts.length / 2)], [0.6, 0.75, 1.0], 0.8 * fl, 1.5, 0, 0.2);
    }

    // ---- shells (particles themselves are simulated and drawn on the GPU)
    for (const s of this.fx.shells) {
      this.billboard(s.p, 0.014, [5, 3.2, 1.2], 1, 0, right, up);
      this.billboard(s.p, 0.05, [1.2, 0.6, 0.2], 0.6, 4, right, up);
      this.pushLight(s.p, [1.0, 0.7, 0.35], 0.07, 0.8, 0, 0.06);
    }

    // ---- lights: lanterns + transient effect lights (most intense first)
    for (const lp of this.lanternPos) this.pushLight(lp, [1.0, 0.25, 0.15], 0.35 + 0.05 * Math.sin(time * 3 + lp[0] * 9), 1.2);
    const fl = this.fx.lights.slice().sort((a, b) => b.intensity * (b.life / b.max) - a.intensity * (a.life / a.max));
    // Light budget: a salvo of twenty bursts should read as a brighter sky, not twenty times brighter.
    // Past FX_LIGHT_BUDGET the total grows at 15% (like an eye/camera adapting).
    let total = 0;
    for (const L of fl) { const f = L.life / L.max; total += L.intensity * f * f * (3 - 2 * f); }
    const budget = total > FX_LIGHT_BUDGET ? (FX_LIGHT_BUDGET + (total - FX_LIGHT_BUDGET) * 0.15) / total : 1;
    this.fxLightTotal = total;
    // Exposure dips as the sky fills with bursts (camera/eye adaptation: fast to close, slow to reopen).
    const target = 1 / (1 + 0.09 * total * budget);
    const k = target < this.exposure ? Math.min(1, dt * 6) : Math.min(1, dt * 1.2);
    this.exposure += (target - this.exposure) * k;
    sc.exposure = this.exposure;
    for (const L of fl) {
      if (sc.lights.count >= MAX_LIGHTS) break;
      const f = L.life / L.max;
      const env = f * f * (3 - 2 * f); // smooth flash decay
      const fl2 = L.flicker ? 1 - L.flicker * 0.5 + L.flicker * Math.random() : 1;
      this.pushLight(L.p, L.color, L.intensity * env * fl2 * budget, L.radius, this.fx.hazeAt(L.p), L.src);
      // visible glow at the light
      if (L.intensity > 0.4) this.billboard(L.p, 0.045 + Math.min(3, L.intensity) * 0.022, [L.color[0] * 0.7, L.color[1] * 0.7, L.color[2] * 0.7], env * 0.35 * budget, 4, right, up);
    }

    sc.fever = this.fever;
    sc.phase = ['AIMING', 'SHOOTING', 'DESCENDING', 'GAMEOVER'].indexOf(sim.phase);
    sc.launchX = sim.launchX;
    sc.dynasty = sim.dynastyIndex;
    sc.backglass = { model: this.backglassModel, intensity: 1.4 + this.fever * 1.2, highlight: this.backglassHighlight };
    return sc;
  }

  // ------------------------------------------------------------------ toys
  /**
   * Jade Dragon Pagoda (original design): a four-tier cinnabar pagoda with jade-glazed hip roofs on a
   * gold plinth, and a gilt dragon coiled twice around it. Its jaws hold the lock's fire pearl; three
   * cups at the foot show the balls held. Returns the world position of the mouth.
   */
  private drawPagoda(bx: number, by: number, held: number, capacity: number, spent: boolean, v: LockVis, time: number, seed: number): V3 {
    const sc = this.scene;
    const X = (bx - 220) * S, Z = (by - 590) * S;
    const charge = spent ? 0.1 : held / capacity;
    const jade = hexToLinear('#22a874'), gold = hexToLinear('#d4a24c'), cinnabar = hexToLinear('#9e1020');
    const jadeExtra = [charge * 0.5 + v.breath * 0.8, v.pulse, 0, seed % 7];
    const K = PAGODA_SCALE;
    const kp = (l: V3): V3 => [X + (l[0] - X) * K, l[1] * K, Z + (l[2] - Z) * K];
    const add = (list: 'boxes' | 'cylinders' | 'spheres' | 'octas', l: V3, sz: V3, c: ArrayLike<number>, params: number[], extra: ArrayLike<number> = [0, 0, 0, 0], yaw = 0, rx = 0, rz = 0) => {
      const z: V3 = [sz[0] * K, sz[1] * K, sz[2] * K];
      tableModel(m4, kp(l), z, yaw, rx, rz);
      pushInst(sc[list], m4, [c[0], c[1], c[2], 1], params, [z[0], z[1], z[2], 0], extra);
    };
    const GOLD = [1, 0.28, 0, 0], JADE = [0, 0.22, 0, 8], RED = [0, 0.32, 0, 0];
    /** A cylinder from a to b (table-local), radius r: one link of a tube. */
    const link = (a0: V3, b0: V3, r0: number, c: ArrayLike<number>, params: number[]) => {
      const a = kp(a0), b = kp(b0), r = r0 * K;
      const d = vec3.sub(b, a), len = vec3.length(d) || 1e-6;
      const dn = vec3.scale(d, 1 / len);
      const axis = vec3.cross([0, 1, 0], dn);
      const sin = vec3.length(axis);
      mat4.translate(tableMatrix, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2], m4);
      if (sin > 1e-5) mat4.axisRotate(m4, vec3.scale(axis, 1 / sin), Math.atan2(sin, dn[1]), m4);
      mat4.scale(m4, [2 * r, len, 2 * r], m4);
      pushInst(sc.cylinders, m4, [c[0], c[1], c[2], 1], params, [2 * r, len, 2 * r, 0], [0, 0, 0, 0]);
    };
    // plinth: gold disc and a lacquer step
    add('cylinders', [X, 0.005, Z], [0.1, 0.01, 0.1], gold, GOLD);
    add('cylinders', [X, 0.0135, Z], [0.074, 0.007, 0.074], cinnabar, RED);
    // four tiers: red walls with a gold band, square jade hip roofs with upturned gold eaves
    const W = [0.05, 0.041, 0.033, 0.026], H = [0.02, 0.017, 0.015, 0.013];
    let y = 0.017;
    const SQ2 = Math.SQRT2;
    for (let k = 0; k < 4; k++) {
      const w = W[k], h = H[k];
      add('boxes', [X, y + h / 2, Z], [w, h, w], cinnabar, RED);
      add('boxes', [X, y + h - 0.0015, Z], [w + 0.002, 0.003, w + 0.002], gold, GOLD);
      const rw = w * 1.45, rh = rw * 0.13;
      const ry = y + h + 0.0005;
      // octahedron rotated 45 degrees: its upper half is a square hip roof
      add('octas', [X, ry, Z], [(rw / 2) * SQ2, rh, (rw / 2) * SQ2], jade, JADE, jadeExtra, Math.PI / 4);
      for (const [cx, cz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
        add('octas', [X + cx * rw * 0.5, ry + 0.002, Z + cz * rw * 0.5], [0.0014, 0.004, 0.0014], gold, GOLD, [0, 0, 0, 0], 0, cz * 0.8, -cx * 0.8);
      }
      y = ry + rh * 0.55;
    }
    // spire
    for (const [dy, r] of [[0.004, 0.0052], [0.011, 0.0042], [0.017, 0.0032]] as const) add('spheres', [X, y + dy, Z], [r, r, r], gold, GOLD);
    add('octas', [X, y + 0.027, Z], [0.0022, 0.0075, 0.0022], gold, GOLD);

    // the dragon: a gilt tube spiralling up one and a half turns, head at the front looking down the table (+z)
    const N = 40, turns = 1.5;
    const breathe = 1 + 0.03 * Math.sin(time * 2.2 + seed);
    const bodyP = [1, 0.22 - 0.08 * charge, 0.12 * charge, 0];
    let prev: V3 | null = null, prevR = 0;
    let head: V3 = [X, 0, Z];
    for (let i = 0; i < N; i++) {
      const t = i / (N - 1);
      const th = Math.PI / 2 - (1 - t) * Math.PI * 2 * turns;
      const rho = (0.05 - 0.014 * t) * breathe;
      const yy = 0.02 + t * 0.068 + 0.005 * Math.sin(t * 16 + time * 1.5);
      const br = 0.0022 + 0.0048 * Math.min(1, t / 0.3) * (1 - 0.15 * Math.max(0, (t - 0.85) / 0.15));
      const p: V3 = [X + Math.cos(th) * rho, yy, Z + Math.sin(th) * rho];
      add('spheres', p, [br, br, br], gold, bodyP);
      if (prev) link(prev, p, Math.min(br, prevR) * 0.97, gold, bodyP);
      if (i % 2 === 1 && t > 0.1 && t < 0.92) add('octas', [p[0], p[1] + br * 0.95, p[2]], [br * 0.28, br * 0.6, br * 0.28], cinnabar, RED, [0, 0, 0, 0], -th);
      if (i % 10 === 5) for (const sx of [-1, 1]) add('octas', [p[0] + Math.sin(th) * br * sx, p[1] - br * 0.7, p[2] - Math.cos(th) * br * sx], [br * 0.25, br * 0.6, br * 0.25], gold, GOLD, [0, 0, 0, 0], -th, 0, sx * 0.9);
      prev = p; prevR = br;
      if (i === N - 1) head = p;
    }
    // head: skull, long snout and lower jaw, horns, whiskers and glowing eyes
    const hp: V3 = [head[0], head[1] + 0.006, head[2] + 0.007];
    link(head, hp, 0.0045, gold, bodyP);
    add('spheres', hp, [0.0105, 0.0088, 0.0115], gold, GOLD);
    const snout: V3 = [hp[0], hp[1] - 0.001, hp[2] + 0.014];
    add('boxes', snout, [0.0115, 0.0062, 0.018], gold, GOLD, [0, 0, 0, 0], 0, 0.12);
    const jawOpen = 0.25 + 0.35 * charge + 0.5 * v.breath;
    add('boxes', [snout[0], snout[1] - 0.0058, snout[2] - 0.001], [0.0088, 0.0035, 0.0145], gold, GOLD, [0, 0, 0, 0], 0, -jawOpen);
    for (const sx of [-1, 1]) {
      add('octas', [hp[0] + sx * 0.0052, hp[1] + 0.0105, hp[2] - 0.006], [0.0014, 0.0085, 0.0014], gold, GOLD, [0, 0, 0, 0], 0, -0.75, sx * 0.3);
      add('octas', [snout[0] + sx * 0.007, snout[1] - 0.002, snout[2] + 0.004], [0.0006, 0.009, 0.0006], gold, GOLD, [0, 0, 0, 0], 0, 1.1, -sx * 0.8);
      add('spheres', [hp[0] + sx * 0.0048, hp[1] + 0.0042, hp[2] + 0.0062], [0.0019, 0.0019, 0.0019], v.jail ? [1, 0.1, 0.05] : [1, 0.3, 0.08], [0, 0.4, 5 + 6 * v.pulse, 6]);
    }
    // the fire pearl between the jaws: the lock itself
    const flick = v.jail ? 0.55 + 0.45 * Math.sin(time * 17) : 1;
    const pr = 0.0042 + 0.0028 * charge + 0.003 * v.breath;
    const mouth: V3 = [snout[0], snout[1] - 0.0035, snout[2] + 0.009];
    const pc = v.jail ? [1, 0.2, 0.1] : [0.55, 1, 0.62];
    add('spheres', mouth, [pr, pr, pr], pc, [0, 0.3, (0.9 + 2.4 * charge + 5 * v.pulse + 6 * v.breath) * flick, 6]);
    const mw = localToWorld(kp(mouth));
    this.pushLight(mw, v.jail ? [1, 0.3, 0.2] : [0.45, 1, 0.55], (0.02 + charge * 0.07 + v.pulse * 0.3 + v.breath * 0.45) * flick, 0.35, 0, 0.045);

    // three cups at the plinth's foot; a held ball sits in each filled cup
    for (let k = 0; k < capacity; k++) {
      const a = Math.PI / 2 + (k - (capacity - 1) / 2) * 0.6;
      const cp: V3 = [X + Math.cos(a) * 0.05, 0.011, Z + Math.sin(a) * 0.05];
      add('cylinders', cp, [0.019, 0.005, 0.019], gold, GOLD);
      if (k < held) {
        const r = BALL_RM * 0.8;
        add('spheres', [cp[0], cp[1] + r * 0.85, cp[2]], [r, r, r], [0.95, 0.93, 0.9], [1, 0.07, 0, 2], [0.35 + 0.5 * v.pulse, 0, 0, 0]);
      } else {
        add('cylinders', [cp[0], cp[1] + 0.0026, cp[2]], [0.013, 0.001, 0.013], jade, JADE, [0.2, 0, 0, 0]);
      }
    }
    // jade light pooling on the lacquer around the toy
    this.glow(localToWorld([X, 0.002, Z]), 0.17 * K, [jade[0], jade[1], jade[2]], 0.1 + 0.35 * charge + 0.8 * v.pulse);
    return mw;
  }

  /** World point on a tower's wireform spiral at progress f (0 = entry at the foot, 1 = top exit). */
  private towerSpiral(X: number, Z: number, f: number, rr = 0.036): V3 {
    const th = Math.PI / 2 + f * Math.PI * 2 * 1.75;
    return [X + Math.cos(th) * rr, 0.014 + f * 0.072, Z + Math.sin(th) * rr];
  }

  /**
   * Bund Clock-Tower (original design): a stepped limestone Art Deco tower with a verdigris spire, a lit
   * clock face showing the tower's hour, and a chrome wireform ramp spiralling round it.
   */
  private drawClockTower(bx: number, by: number, hour: number, rides: number[], time: number, seed: number, cam: Camera, jammed = false) {
    const sc = this.scene;
    const X = (bx - 220) * S, Z = (by - 590) * S;
    const stone = hexToLinear('#cbbd9e'), bronze = hexToLinear('#5a4126'), gold = hexToLinear('#d4a24c');
    const verd = hexToLinear('#3f8f7a'), chrome = [0.92, 0.92, 0.95];
    const K = TOWER_SCALE;
    const kp = (l: V3): V3 => [X + (l[0] - X) * K, l[1] * K, Z + (l[2] - Z) * K];
    const add = (list: 'boxes' | 'cylinders' | 'spheres' | 'octas', l: V3, sz: V3, c: ArrayLike<number>, params: number[], extra: ArrayLike<number> = [0, 0, 0, 0], yaw = 0, rx = 0, rz = 0) => {
      const z: V3 = [sz[0] * K, sz[1] * K, sz[2] * K];
      tableModel(m4, kp(l), z, yaw, rx, rz);
      pushInst(sc[list], m4, [c[0], c[1], c[2], 1], params, [z[0], z[1], z[2], 0], extra);
    };
    const link = (a0: V3, b0: V3, r0: number, c: ArrayLike<number>, params: number[]) => {
      const a = kp(a0), b = kp(b0), r = r0 * K;
      const d = vec3.sub(b, a), len = vec3.length(d) || 1e-6;
      const dn = vec3.scale(d, 1 / len);
      const axis = vec3.cross([0, 1, 0], dn);
      const sin = vec3.length(axis);
      mat4.translate(tableMatrix, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2], m4);
      if (sin > 1e-5) mat4.axisRotate(m4, vec3.scale(axis, 1 / sin), Math.atan2(sin, dn[1]), m4);
      mat4.scale(m4, [2 * r, len, 2 * r], m4);
      pushInst(sc.cylinders, m4, [c[0], c[1], c[2], 1], params, [2 * r, len, 2 * r, 0], [0, 0, 0, 0]);
    };
    // floodlit limestone, as the Bund's towers are at night
    const STONE = [0, 0.55, 0.28, 0], GOLD = [1, 0.28, 0, 0], BRONZE = [0.85, 0.4, 0, 0], CHROME = [1, 0.08, 0, 0];
    const busy = rides.length > 0 ? 1 : 0;
    // plinth, stepped shaft with gold string courses, verdigris spire and a lamp
    add('boxes', [X, 0.005, Z], [0.072, 0.01, 0.072], bronze, BRONZE);
    const steps: Array<[number, number, number]> = [[0.038, 0.05, 0.01], [0.03, 0.02, 0.06], [0.022, 0.014, 0.08]];
    for (const [w, h, y0] of steps) {
      add('boxes', [X, y0 + h / 2, Z], [w, h, w], stone, STONE);
      add('boxes', [X, y0 + h - 0.001, Z], [w + 0.003, 0.0025, w + 0.003], gold, GOLD);
    }
    // vertical deco ribs on the main shaft
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) add('boxes', [X + sx * 0.019, 0.035, Z + sz * 0.019], [0.004, 0.05, 0.004], stone, STONE);
    add('octas', [X, 0.104, Z], [0.0115 * Math.SQRT2, 0.01, 0.0115 * Math.SQRT2], verd, [0.6, 0.45, 0, 0], [0, 0, 0, 0], Math.PI / 4);
    add('octas', [X, 0.121, Z], [0.0016, 0.0065, 0.0016], gold, GOLD);
    // overwound (ride cap reached this turn): the lamp sputters red until the next volley
    const lampGlow = jammed ? 0.8 + 0.8 * Math.max(0, Math.sin(time * 9 + seed)) : 2 + busy * 4 + 1.5 * Math.sin(time * 3 + seed);
    const lampCol = jammed ? [1, 0.18, 0.08] : [1, 0.8, 0.45];
    add('spheres', [X, 0.097, Z], [0.004, 0.004, 0.004], lampCol, [0, 0.4, lampGlow, 6]);
    this.pushLight(localToWorld(kp([X, 0.1, Z])), lampCol, jammed ? 0.02 : 0.03 + busy * 0.08, 0.4, 0, 0.05);

    // clock faces front and back of the main shaft: ivory, gold ring, hour + minute hands
    for (const side of [1, -1]) {
      const fz = Z + side * 0.0195, fy = 0.047;
      add('cylinders', [X, fy, fz], [0.024, 0.002, 0.024], gold, GOLD, [0, 0, 0, 0], 0, Math.PI / 2);
      add('cylinders', [X, fy, fz + side * 0.0008], [0.02, 0.0015, 0.02], [1, 0.93, 0.78], [0, 0.4, jammed ? 0.12 : 0.55 + busy * 1.2, 6], [0, 0, 0, 0], 0, Math.PI / 2);
      const hz = fz + side * 0.0022;
      for (const [ang, len, wdt] of [[-(hour / 12) * Math.PI * 2, 0.0062, 0.0016], [-(time * 0.5 + seed) % (Math.PI * 2), 0.0085, 0.001]] as const) {
        const a = side > 0 ? ang : -ang;
        add('boxes', [X + Math.sin(-a) * len * 0.5, fy + Math.cos(a) * len * 0.5, hz], [wdt, len, 0.0008], [0.05, 0.04, 0.03], [0.5, 0.4, 0, 0], [0, 0, 0, 0], 0, 0, a);
      }
    }

    // chrome wireform: twin rails spiralling round the tower
    const N = 60;
    let pa: V3 | null = null, pb: V3 | null = null;
    for (let i = 0; i <= N; i++) {
      const f = i / N;
      const a = this.towerSpiral(X, Z, f, 0.0335), b = this.towerSpiral(X, Z, f, 0.0405);
      a[1] -= 0.004; b[1] -= 0.004;
      if (pa && pb) { link(pa, a, 0.0011, chrome, CHROME); link(pb, b, 0.0011, chrome, CHROME); }
      if (i % 8 === 0) link(a, b, 0.0009, chrome, CHROME);
      pa = a; pb = b;
    }
    // balls riding round: up the spiral, glowing faster as they climb
    for (const f of rides) {
      const p = kp(this.towerSpiral(X, Z, Math.min(1, f)));
      const r = BALL_RM * 0.9;
      tableModel(m4, [p[0], p[1] + r * 0.6, p[2]], [r, r, r]);
      pushInst(sc.spheres, m4, [0.95, 0.93, 0.9, 1], [1, 0.07, 0, 2], [r, r, r, 0], [0.3 + 0.6 * f, 0, 0, 0]);
      const w = localToWorld(p);
      this.billboard(w, 0.03, [0.9, 1.4, 2.4], 0.5, 4, [cam.view[0], cam.view[4], cam.view[8]], [cam.view[1], cam.view[5], cam.view[9]]);
    }
    this.glow(localToWorld([X, 0.002, Z]), 0.13, [0.8, 0.7, 0.5], 0.15 + 0.4 * busy);
  }

  /** World position of a telegraph rack slot's tile face centre (for sound and effects). */
  rackSlot(col: number): V3 {
    return [(col * CELL + CELL / 2 - 220) * S, this.rackY + 0.024, this.rackZ + 0.01];
  }

  /**
   * The Syndicate's next row, standing on the rack: tiles flip back (old intel) and spring up (new)
   * column by column. Tough tiles glow red at the edges; bombs show their motif; pickups stand as tokens.
   */
  private drawTelegraph(dt: number, time: number) {
    const sc = this.scene;
    this.intelT += dt;
    const STAGGER = 0.045, DOWN = 0.14, UP = 0.24;
    for (let i = 0; i < 10; i++) this.sabFlash[i] = Math.max(0, this.sabFlash[i] - dt * 1.5);
    // agents in hand: a blue lamp and a count at the left end of the rack
    if (this.agents > 0) {
      const lp: V3 = [-TABLE_W / 2 - 0.035, this.rackY + 0.02, this.rackZ + 0.01];
      mat4.translation(lp, m4); mat4.scale(m4, [0.009, 0.009, 0.009], m4);
      pushInst(sc.spheres, m4, [0.35, 0.75, 1.0, 1], [0, 0.3, 3 + 1.5 * Math.sin(time * 3), 6], [0.009, 0.009, 0.009, 0], [0, 0, 0, 0]);
      this.text(`×${this.agents}`, [lp[0], lp[1] - 0.022, lp[2] + 0.01], 0.026, [0.6, 0.85, 1.0], 0.3);
    }
    const TW = BLOCK_W * 0.78, TH = 0.046, TD = 0.014;
    for (let col = 0; col < 10; col++) {
      const t = this.intelT - col * STAGGER;
      // angle: π/2 upright, 0 lying back face-up; flip down, swap, spring up with a little overshoot
      let ang = Math.PI / 2;
      let plan = this.intelPlan;
      if (t < 0) plan = this.intelShown ?? this.intelPlan;
      else if (t < DOWN) { plan = this.intelShown ?? this.intelPlan; ang = Math.PI / 2 * (1 - (t / DOWN) ** 2); }
      else if (t < DOWN + UP) {
        const u = (t - DOWN) / UP;
        const back = 1 + 2.2 * (u - 1) ** 3 + 1.2 * (u - 1) ** 2; // ease-out-back
        ang = (Math.PI / 2) * Math.min(1.12, back);
      }
      if (col === 9 && t >= DOWN + UP) this.intelShown = this.intelPlan;
      const cell = plan?.cells.find((c) => c.col === col);
      if (!cell) continue;
      const pivot: V3 = [(col * CELL + CELL / 2 - 220) * S, this.rackY, this.rackZ];
      const upDir: V3 = [0, Math.sin(ang), -Math.cos(ang)];
      const faceN: V3 = [0, Math.cos(ang), Math.sin(ang)];
      if (cell.kind === 'block') {
        const c: V3 = [pivot[0], pivot[1] + upDir[1] * TH / 2, pivot[2] + upDir[2] * TH / 2];
        mat4.translation(c, m4);
        mat4.rotateX(m4, ang, m4);
        mat4.scale(m4, [TW, TD, TH], m4);
        const mat = blockMaterial(cell.hp!, cell.special ?? null, cell.armored);
        const col3 = hexToLinear(mat.color);
        const base = this.simRef ? this.simRef.baseHp(plan!.wave) : Math.max(2, Math.round(plan!.wave * 1.45 + 2));
        const threat = cell.hp! >= base * 1.5 || cell.special ? 0.55 + 0.45 * Math.sin(time * 5 + col) ** 2 : 0;
        // with an agent in hand, every tile that can still be sabotaged breathes a cold light
        const target = this.sabotageReady && !cell.sabotaged ? 0.25 + 0.25 * Math.sin(time * 4 + col * 0.7) : 0;
        const flash = Math.max(this.sabFlash[col], target);
        const crack = cell.sabotaged ? 1 - cell.hp! / cell.origHp! : 0;
        pushInst(sc.boxes, m4, [col3[0], col3[1], col3[2], 1], [mat.metal, mat.rough, 0, 1], [TW, TD, TH, motifFor(mat.name, cell.special ?? null, cell.armored)],
          [crack, threat, flash, tileFx(cell.special, cell.armored)]);
        if (ang > 1.1) {
          const f: V3 = [c[0] + faceN[0] * (TD / 2 + 0.003), c[1] + faceN[1] * (TD / 2 + 0.003), c[2] + faceN[2] * (TD / 2 + 0.003)];
          if (cell.armored) this.text(String(cell.hp), f, cell.hp! >= 100 ? 0.03 : 0.036, cell.sabotaged ? [0.5, 0.85, 1.0] : [1.0, 0.8, 0.4], 0.3);
          else if (cell.special !== 'bomb_keg') {
            const ink = cell.sabotaged ? [0.05, 0.35, 0.6] : threat > 0 ? [0.75, 0.06, 0.04] : [0.07, 0.05, 0.045];
            this.text(String(cell.hp), f, cell.hp! >= 100 ? 0.03 : 0.036, ink, threat * 0.5, true);
          }
        }
      } else {
        const k = cell.pickup!;
        const pc = hexToLinear(PICKUP_COLORS[k]);
        const r = 0.017;
        const c: V3 = [pivot[0], pivot[1] + upDir[1] * (r + 0.004), pivot[2] + upDir[2] * (r + 0.004)];
        if (k.startsWith('split')) {
          mat4.translation(c, m4);
          mat4.rotateY(m4, time * 1.5 + col, m4);
          mat4.scale(m4, [r * 0.7, r * 0.7, r * 0.7], m4);
          pushInst(sc.octas, m4, [pc[0], pc[1], pc[2], 1], [0, 0.05, 0, 4], [r, r, r], [0.4, 0, 0, 0]);
        } else {
          mat4.translation(c, m4);
          mat4.rotateX(m4, ang, m4);
          mat4.scale(m4, [r * 2, 0.006, r * 2], m4);
          pushInst(sc.cylinders, m4, [pc[0], pc[1], pc[2], 1], [0, 0.25, 0, 3], [r * 2, 0.006, r * 2], [0.4, 0, 0, 0]);
        }
        this.glow([c[0], c[1], c[2] + 0.01], 0.05, [pc[0] * 0.6, pc[1] * 0.6, pc[2] * 0.6], 0.35);
        if (ang > 1.1) this.text(PICKUP_LABEL[k], [c[0], c[1] + 0.004, c[2] + 0.02], 0.026, [1.0, 0.92, 0.75], 0.2);
      }
    }
  }

  /** What the reel LCD should show this frame (the game paints it). */
  lcdState(sim: Sim, time: number): LcdState {
    const R = sim.reels[0];
    const spin: LcdSpin | null = R && R.started
      ? { result: R.result, reach: R.reach, payout: R.payout, t: R.t, dur: R.dur, fever: R.fever }
      : this.lastSpin ? { ...this.lastSpin, t: this.lastSpin.dur + this.sinceStop } : null;
    return { spin, sinceStop: R && R.started ? 0 : this.sinceStop, hold: Math.max(0, sim.reels.length - (R && R.started ? 1 : 0)), feverSpins: sim.reelFever, time };
  }

  /** A pachinko tulip in brass and rose crystal: petals open to catch, shut when the hold is full. */
  private drawTulip(id: number, bx: number, by: number, wide: boolean, closed: boolean, hold: number, time: number, dt: number) {
    const sc = this.scene;
    let v = this.tulipVis.get(id);
    if (!v) { v = { pulse: 0, flap: 0 }; this.tulipVis.set(id, v); }
    v.pulse = Math.max(0, v.pulse - dt * 2.5);
    v.flap = Math.max(0, v.flap - dt * 3.5);
    const X = (bx - 220) * S, Z = (by - 590) * S;
    const K = TULIP_SCALE;
    const P = (dx: number, y: number, dz: number): V3 => [X + dx * K, y * K, Z + dz * K];
    const gold = hexToLinear('#d4a24c'), rose = hexToLinear('#f0306a'), chrome = [0.92, 0.92, 0.95];
    const cyl = (l: V3, sz: V3, c: ArrayLike<number>, params: number[], extra: number[] = [0, 0, 0, 0]) => {
      const z: V3 = [sz[0] * K, sz[1] * K, sz[2] * K];
      tableModel(m4, l, z);
      pushInst(sc.cylinders, m4, [c[0], c[1], c[2], 1], params, [z[0], z[1], z[2], 0], extra);
    };
    cyl(P(0, 0.002, 0), [0.068, 0.004, 0.068], gold, [1, 0.26, 0, 0]);
    cyl(P(0, 0.005, 0), [0.05, 0.006, 0.05], chrome, [1, 0.08, 0, 0]);
    cyl(P(0, 0.017, 0), [0.03, 0.024, 0.03], gold, [1, 0.22, 0.05 + v.pulse * 0.6, 0]);
    cyl(P(0, 0.0295, 0), [0.024, 0.002, 0.024], [0.01, 0.005, 0.005], [0, 0.6, 0, 0]);
    // petals: rose crystal, hinged on the rim; flung wide after a win, nearly shut when every hold lamp is lit
    const base = closed ? 0.12 : wide ? 0.95 : 0.6;
    const ang = base + v.flap * 0.5 * Math.sin(v.flap * 18);
    const petal = (c: V3, sz: V3, yaw: number, tilt: number) => {
      const z: V3 = [sz[0] * K, sz[1] * K, sz[2] * K];
      tableModel(m4, c, z, yaw, 0, tilt);
      pushInst(sc.spheres, m4, [rose[0], rose[1], rose[2], 1], [0, 0.06, 0, 4], [z[0], z[1], z[2], 0], [0.3 + v.pulse, 0, 0, 0]);
    };
    const ph = 0.022;
    for (const sx of [-1, 1]) petal(P(sx * (0.012 + Math.sin(ang) * ph), 0.029 + Math.cos(ang) * ph, 0), [0.011, 0.022, 0.0045], 0, -sx * ang);
    // the back petal stands tall behind the mouth, a tulip in profile
    petal(P(0, 0.05, -0.011), [0.012, 0.024, 0.004], 0, 0);
    // jewel and hold lamps (an arc of four, facing the player)
    tableModel(m4, P(0, 0.012, 0.02), [0.006 * K, 0.006 * K, 0.006 * K]);
    pushInst(sc.spheres, m4, [1.0, 0.7, 0.25, 1], [0, 0.3, 2 + v.pulse * 8 + Math.sin(time * 4) * 0.8, 6], [0.006 * K, 0.006 * K, 0.006 * K, 0], [0, 0, 0, 0]);
    for (let i = 0; i < 4; i++) {
      const a = (i - 1.5) * 0.42;
      const on = i < hold;
      const r = 0.0042 * K;
      tableModel(m4, P(Math.sin(a) * 0.04, 0.005, Math.cos(a) * 0.04), [r, r, r]);
      pushInst(sc.spheres, m4, on ? [1.0, 0.62, 0.15, 1] : [0.25, 0.16, 0.08, 1], [0, 0.3, on ? 5 + Math.sin(time * 6 + i) : 0, on ? 6 : 0], [r, r, r, 0], [0, 0, 0, 0]);
    }
    const w = localToWorld([X, 0.04, Z]);
    this.pushLight(w, [1.0, 0.72, 0.3], 0.03 + v.pulse * 0.2 + hold * 0.01, 0.3, 0, 0.05);
    this.glow(localToWorld([X, 0.003, Z]), 0.1, [0.9, 0.6, 0.2], 0.25 + v.pulse * 0.6);
  }

  // ------------------------------------------------------------------ helpers
  private pushLight(p: V3, c: ArrayLike<number>, intensity: number, radius: number, haze = 0, src = 0.05) {
    const L = this.scene.lights;
    if (L.count >= MAX_LIGHTS || intensity <= 0.001) return;
    const o = L.alloc();
    L.data[o] = p[0]; L.data[o + 1] = p[1]; L.data[o + 2] = p[2]; L.data[o + 3] = radius;
    L.data[o + 4] = c[0]; L.data[o + 5] = c[1]; L.data[o + 6] = c[2]; L.data[o + 7] = intensity;
    L.data[o + 8] = haze; L.data[o + 9] = src; L.data[o + 10] = 0; L.data[o + 11] = 0;
  }

  /** A vault treasure on the board: its own token, a beckoning halo and its seal character. */
  private drawTreasure(kind: PickupKind, x: number, y: number, spin: number, pulse: number, hit: number, time: number, bob: number) {
    const sc = this.scene;
    const col = hexToLinear(PICKUP_COLORS[kind]);
    const lx = (x - 220) * S, lz = (y - 590) * S;
    const beat = 0.5 + 0.5 * Math.sin(time * 3.2 + x);
    const gold = hexToLinear('#e0b050');
    let top = 0.05;
    if (kind === 'chest') {
      // a lacquered strongbox with a gold lid
      tableModel(m4, [lx, 0.02 + bob, lz], [0.07, 0.04, 0.052], spin * 0.25);
      pushInst(sc.boxes, m4, [0.4, 0.05, 0.04, 1], [0, 0.3, 0, 0], [0.07, 0.04, 0.052, 0], [0, 0, 0, 0]);
      tableModel(m4, [lx, 0.045 + bob, lz], [0.076, 0.014, 0.058], spin * 0.25);
      pushInst(sc.boxes, m4, [gold[0], gold[1], gold[2], 1], [1, 0.22, 0, 0], [0.076, 0.014, 0.058, 0], [0, 0, 0, 0]);
      top = 0.08;
    } else if (kind === 'tiger') {
      // an orange-and-black talisman disc standing on edge, turning
      tableModel(m4, [lx, 0.045 + bob, lz], [0.08, 0.016, 0.08], 0, 1.0, 0.25 * Math.sin(time * 1.7 + x));
      pushInst(sc.cylinders, m4, [col[0], col[1], col[2], 1], [0, 0.25, 0, 3], [0.08, 0.016, 0.08], [0.6 + pulse + hit * 0.5, 0, 0, 0]);
      top = 0.1;
    } else if (kind === 'seal') {
      // a carved jade seal: a cube with a knob
      tableModel(m4, [lx, 0.028 + bob, lz], [0.054, 0.054, 0.054], spin * 0.3);
      pushInst(sc.boxes, m4, [col[0], col[1], col[2], 1], [0, 0.3, 0, 8], [0.054, 0.054, 0.054, 0], [0.5 + beat * 0.3, pulse, 0, 1]);
      tableModel(m4, [lx, 0.064 + bob, lz], [0.024, 0.024, 0.024]);
      pushInst(sc.spheres, m4, [col[0], col[1], col[2], 1], [0, 0.3, 0, 8], [0.024, 0.024, 0.024], [0.6, pulse, 0, 2]);
      top = 0.095;
    } else {
      // a red war drum with gold rims
      tableModel(m4, [lx, 0.028 + bob, lz], [0.074, 0.05, 0.074]);
      pushInst(sc.cylinders, m4, [0.6, 0.04, 0.03, 1], [0, 0.32, 0, 0], [0.074, 0.05, 0.074], [0, 0, 0, 0]);
      for (const h of [0.005, 0.028]) {
        tableModel(m4, [lx, h + bob, lz], [0.08, 0.007, 0.08]);
        pushInst(sc.cylinders, m4, [gold[0], gold[1], gold[2], 1], [1, 0.25, 0, 0], [0.08, 0.007, 0.08], [0, 0, 0, 0]);
      }
      top = 0.09;
    }
    const halo = 0.55 + 0.45 * beat + pulse;
    this.glow(localToWorld([lx, 0.004, lz]), 0.11, [col[0] * 0.9, col[1] * 0.9, col[2] * 0.9], halo);
    this.pushLight(localToWorld([lx, 0.12, lz]), col, 0.04 + 0.03 * beat + pulse * 0.2, 0.22, 0, 0.08);
    this.text(PICKUP_LABEL[kind], localToWorld([lx, top + bob, lz]), 0.06, [1.0, 0.92, 0.7], 0.45);
  }

  /**
   * The least on-screen height for a tile's numeral (CSS px): TILE_MIN_CSS, but never so tall that the
   * digits spill past the tile's own width (short landscape screens draw tiles under 20 px wide).
   */
  private tileFloor(face: V3, hp: number) {
    if (!this.camRef) return TILE_MIN_CSS;
    const a = this.camRef.project([face[0] - BLOCK_W / 2, face[1], face[2]]), b = this.camRef.project([face[0] + BLOCK_W / 2, face[1], face[2]]);
    const tileCss = Math.abs(b[0] - a[0]) * 0.5 * this.viewCssW;
    const n = String(hp).length;
    // glyph quads are 0.62 of their height wide and advance 0.68 of that per digit (glyph shader)
    return Math.min(TILE_MIN_CSS, (tileCss * 0.94) / (0.62 * (1 + 0.68 * (n - 1))));
  }

  /**
   * Overlay text; `ink` draws dark numerals with a pale rim (for tile faces). `minCss` is the least
   * height of the glyph quad on screen, in CSS px (phones would otherwise shrink numerals to specks).
   */
  private text(str: string, center: V3, size: number, color: ArrayLike<number>, glow: number, ink = false, minCss = 16) {
    const G = this.scene.glyphs;
    const n = str.length;
    if (this.lcdRect && this.camRef) {
      const q = this.camRef.project(center);
      const R = this.lcdRect;
      if (q[0] > R[0] && q[0] < R[2] && q[1] > R[1] && q[1] < R[3]) return;
    }
    for (let i = 0; i < n; i++) {
      const o = G.alloc();
      const d = G.data;
      d[o] = center[0]; d[o + 1] = center[1]; d[o + 2] = center[2]; d[o + 3] = size;
      d[o + 4] = glyphIndex(str[i]); d[o + 5] = i - (n - 1) / 2; d[o + 6] = minCss * this.dpr; d[o + 7] = ink ? -1 - glow : glow;
      d[o + 8] = color[0]; d[o + 9] = color[1]; d[o + 10] = color[2]; d[o + 11] = 1;
    }
  }

  private vert(p: ArrayLike<number>, u: number, v: number, c: ArrayLike<number>, a: number, mode: number) {
    const L = this.scene.fx;
    const o = L.alloc();
    const d = L.data;
    d[o] = p[0]; d[o + 1] = p[1]; d[o + 2] = p[2]; d[o + 3] = u; d[o + 4] = v;
    d[o + 5] = c[0]; d[o + 6] = c[1]; d[o + 7] = c[2]; d[o + 8] = a; d[o + 9] = mode; d[o + 10] = 0;
  }

  private quad(p00: V3, p10: V3, p11: V3, p01: V3, c: ArrayLike<number>, a: number, mode: number, u0 = 0, u1 = 1) {
    this.vert(p00, u0, 0, c, a, mode); this.vert(p10, u1, 0, c, a, mode); this.vert(p11, u1, 1, c, a, mode);
    this.vert(p00, u0, 0, c, a, mode); this.vert(p11, u1, 1, c, a, mode); this.vert(p01, u0, 1, c, a, mode);
  }

  private billboard(p: V3, size: number, c: ArrayLike<number>, a: number, mode: number, right: V3, up: V3) {
    const h = size / 2;
    const P = (sx: number, sy: number): V3 => [p[0] + (right[0] * sx + up[0] * sy) * h, p[1] + (right[1] * sx + up[1] * sy) * h, p[2] + (right[2] * sx + up[2] * sy) * h];
    this.quad(P(-1, -1), P(1, -1), P(1, 1), P(-1, 1), c, a, mode);
  }

  private glow(p: V3, size: number, c: ArrayLike<number>, a: number) {
    // flat glow pool on the table under an object
    const l = this.worldToLocalApprox(p);
    this.flatQuad(l, size, c, a, 4);
  }

  private worldToLocalApprox(p: V3): V3 {
    // inverse of rotationX(TILT)
    const c = Math.cos(TILT), s = Math.sin(TILT);
    return [p[0], p[1] * c + p[2] * s, -p[1] * s + p[2] * c];
  }

  /** A square lying on the table (table-local centre). */
  private flatQuad(l: V3, size: number, c: ArrayLike<number>, a: number, mode: number) {
    const h = size / 2;
    const P = (dx: number, dz: number) => localToWorld([l[0] + dx * h, l[1], l[2] + dz * h]);
    this.quad(P(-1, -1), P(1, -1), P(1, 1), P(-1, 1), c, a, mode);
  }

  /** A ribbon segment lying on the table; returns accumulated distance (for dashes). */
  private flatSegment(a: V3, b: V3, width: number, c: ArrayLike<number>, alpha: number, dist0: number, mode = 3): number {
    const dx = b[0] - a[0], dz = b[2] - a[2];
    const len = Math.hypot(dx, dz) || 1e-6;
    const nx = (-dz / len) * width / 2, nz = (dx / len) * width / 2;
    const p00 = localToWorld([a[0] - nx, a[1], a[2] - nz]), p01 = localToWorld([a[0] + nx, a[1], a[2] + nz]);
    const p10 = localToWorld([b[0] - nx, b[1], b[2] - nz]), p11 = localToWorld([b[0] + nx, b[1], b[2] + nz]);
    this.quad(p00, p10, p11, p01, c, alpha, mode, mode === 3 ? dist0 : 1, mode === 3 ? dist0 + len : 1);
    return dist0 + len;
  }

  /** Camera-facing ribbon through world points (oldest first). */
  private ribbon(pts: V3[], width: number, c: ArrayLike<number>, alpha: number, cam: Camera) {
    if (pts.length < 2) return;
    const n = pts.length;
    for (let i = 0; i + 1 < n; i++) {
      const a = pts[i], b = pts[i + 1];
      const d: V3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const toCam: V3 = [cam.pos[0] - a[0], cam.pos[1] - a[1], cam.pos[2] - a[2]];
      let sx = d[1] * toCam[2] - d[2] * toCam[1], sy = d[2] * toCam[0] - d[0] * toCam[2], sz = d[0] * toCam[1] - d[1] * toCam[0];
      const sl = Math.hypot(sx, sy, sz) || 1;
      const wa = (width * (i / (n - 1))) / sl, wb = (width * ((i + 1) / (n - 1))) / sl;
      const ua = i / (n - 1), ub = (i + 1) / (n - 1);
      const A0: V3 = [a[0] - sx * wa, a[1] - sy * wa, a[2] - sz * wa], A1: V3 = [a[0] + sx * wa, a[1] + sy * wa, a[2] + sz * wa];
      const B0: V3 = [b[0] - sx * wb, b[1] - sy * wb, b[2] - sz * wb], B1: V3 = [b[0] + sx * wb, b[1] + sy * wb, b[2] + sz * wb];
      this.vert(A0, ua, 0, c, alpha, 1); this.vert(B0, ub, 0, c, alpha, 1); this.vert(B1, ub, 1, c, alpha, 1);
      this.vert(A0, ua, 0, c, alpha, 1); this.vert(B1, ub, 1, c, alpha, 1); this.vert(A1, ua, 1, c, alpha, 1);
    }
  }
}
