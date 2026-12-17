// The game controller: fixed-step sim -> event stream -> {3D scene, spatial audio, HUD}, plus input,
// camera framing, and the debug hooks used by pwctl.
import { vec3 } from 'wgpu-matrix';
import { Sim } from './sim/sim';
import { BALL_R, BASE_BALL_SPEED, CELL, DANGER_ROW, LOGICAL_H, LOGICAL_W, reelStopTimes, TICK_DT, TOP_OFFSET } from './sim/constants';
import { TREASURE_NAMES } from './sim/sim';
import type { SimEvent } from './sim/types';
import { resizeGpu, type Gpu } from './gpu/device';
import { Renderer } from './render/renderer';
import { SceneBuilder } from './render/scene';
import { Camera, PRESETS } from './render/camera';
import { BG_H, BG_W, loadPortraits, paintBackglass, portraitsLoaded, SLOT_NEON, SLOT_RECTS, type BackglassSlot, type BackglassState } from './render/backglass';
import { blockMaterial, CHAMPIONS, MUSES, type CastCharacter } from './content/cast';
import { chapterFor, isOffensiveWave, type BoardFacts, type Chapter } from './content/chapters';
import { CastUI } from './ui/castui';
import { ChapterUI } from './ui/chapterui';
import { LCD_W, paintReels } from './render/reels';
import { isAppleMobile, onFullscreenChange, standalone, toggleFullscreen } from './ui/fullscreen';
import { Effects } from './fx/effects';
import { audio } from './audio/engine';
import { sfx } from './audio/sfx';
import { music } from './audio/music';
import type { ImpactMaterial } from './audio/modal';
import { Hud } from './ui/hud';
import { BUILD, reloadFresh, watchForUpdates } from './ui/update';
import { boardToWorld, localToWorld, rayToBoard, S, TABLE_D, TABLE_W, type V3 } from './world';
import { loadScenario, SCENARIOS } from './debug/scenarios';
import type { CaptureResult, DebugHooks } from './debug/api';

type CamMode = 'auto' | 'player' | 'tactical';
const BALL_RM = BALL_R * S;

export class Game {
  sim: Sim;
  cam = new Camera();
  renderer: Renderer;
  fx: Effects;
  scene: SceneBuilder;
  hud: Hud;
  camMode: CamMode = 'auto';

  paused = false;
  timescale = 1;
  private acc = 0;
  private last = 0;
  private time = 0;
  private aspect = 0;
  private dragging = false;
  private audioStarted = false;
  private backglassCanvas = document.createElement('canvas');
  private lcdCanvas = document.createElement('canvas');
  private lcdPaintMs = 0;
  private bgState: BackglassState = { dynasty: 0, princess: 0, heroine: 0, musesRevealed: 1 };
  private bgDirty = true;
  private bgHighlightTimer = 0;
  private bgPaints = 0;
  private bgPaintMs = 0;
  private castUI!: CastUI;
  private chapterUI!: ChapterUI;
  /** A major level was crossed this turn: its chapter opens once the board has settled. */
  private chapterDue: Chapter['kind'] | null = null;
  private lastChapterWave = 0;
  /** Cast featured in chapters this game (each appears once while others remain). */
  private featured = new Set<string>();
  /** The champion a chapter handed command to: they lead until the next chapter (no rotation meanwhile). */
  private chapterCaptain: CastCharacter | null = null;
  /** Modal cards open (gallery, chapter): the game is held paused while any is. */
  private holds = 0;
  private heldPaused = false;
  private castHeld = false;
  private hudCache = '';
  /** The camera preset in use and the layout it was fitted to (window size and HUD bands). */
  private camName = '';
  private fitKey = '';
  private layoutClock = 0;
  private safeProbe: HTMLElement | null = null;
  private captures: Array<{ scale: number; resolve: (r: CaptureResult) => void }> = [];
  private turnWaiters: Array<() => void> = [];
  private frames = 0;
  private fpsT = 0;
  fps = 0;
  cpuMs = 0;
  ticks = 0;

  constructor(public gpu: Gpu, hudRoot: HTMLElement, seed: number) {
    this.renderer = new Renderer(gpu);
    this.fx = new Effects();
    this.fx.sink = this.renderer.particles;
    this.fx.quality = gpu.tier === 'high' ? 1 : gpu.tier === 'medium' ? 0.55 : 0.35;
    this.fx.maxShells = gpu.tier === 'high' ? 22 : 14;
    this.fx.audio = {
      launch: (shell) => sfx.flare(shell.p),
      burst: (p, stage, tier) => sfx.explosion(p, stage, tier),
    };
    this.scene = new SceneBuilder(this.fx);
    this.scene.onHomeArrive = (p) => sfx.homeClack(p);
    const hz = new URLSearchParams(location.search).get('haze');
    if (hz !== null) this.scene.scene.haze = Number(hz);
    this.cam.framePoints = this.scene.backboxTop;
    this.hud = new Hud(hudRoot, {
      speed: () => this.toggleSpeed(),
      recall: () => this.sim.recallVolley(),
      sound: () => {
        audio.setEnabled(!audio.enabled);
        music.setPaused(!audio.enabled); // stop streaming while muted
        this.hud.setButton('sound', audio.enabled ? '🔊 On' : '🔇 Off', !audio.enabled);
      },
      camera: () => this.cycleCamera(),
      restart: () => this.restart(),
      cast: () => this.castUI.open(),
      fullscreen: () => this.toggleFullscreen(),
      person: (id) => this.castUI.open(id),
      info: () => this.hud.info(this.hud.infoOpen ? null : this.infoLines()),
      update: () => reloadFresh(),
      reload: () => reloadFresh(),
    });
    // A newer deploy: load it straight away if the first volley hasn't flown, else offer a button.
    watchForUpdates((id) => {
      const played = this.sim.wave > 1 || this.sim.phase !== 'AIMING';
      if (!played && reloadFresh(id)) return;
      this.hud.updateReady(id);
    });
    if (standalone()) this.hud.el.fullscreen.hidden = true; // launched from the Home Screen: already full
    onFullscreenChange((on) => this.hud.setButton('fullscreen', on ? '⛶ Exit' : '⛶ Full', on));
    this.castUI = new CastUI(hudRoot);
    this.chapterUI = new ChapterUI(hudRoot);
    this.chapterUI.onOpen = (open) => this.hold(open);
    this.chapterUI.onPage = (ch, i) => this.chapterPage(ch, i);
    music.onTrack = (t) => { if (audio.enabled) this.hud.nowPlaying(t); };
    audio.tier = gpu.tier === 'high' ? 'desktop' : 'phone';
    this.castUI.onOpen = (open) => {
      if (open !== this.castHeld) { this.castHeld = open; this.hold(open); }
      this.castUI.setProgress(this.bgState.musesRevealed, this.bgState.heroine);
    };
    this.sim = new Sim(seed);
    this.sim.reset(seed);
    this.drain();
    this.repaintBackglass();
    this.showPeople();
    loadPortraits(() => { this.bgDirty = true; });
    this.bindInput();
  }

  /** Hold the game paused while a card is open; the last one to close restores the earlier state. */
  private hold(on: boolean) {
    if (on) { if (this.holds++ === 0) { this.heldPaused = this.paused; this.paused = true; } }
    else if (this.holds > 0 && --this.holds === 0) this.paused = this.heldPaused;
  }

  // ------------------------------------------------------------------ loop
  /**
   * Debug only: keep ticking on a timer while the tab is hidden (requestAnimationFrame stops when the
   * window is covered or the display sleeps), so unattended pwctl runs still play. Normal play pauses.
   */
  keepAliveHidden = false;

  start() {
    this.last = performance.now();
    let token = 0;
    const run = (my: number) => (now: number) => {
      if (my !== token) return; // a newer loop took over (visibility changed)
      this.frame(now);
      next(my);
    };
    const next = (my: number) => {
      if (document.hidden && this.keepAliveHidden) setTimeout(() => run(my)(performance.now()), 16);
      else requestAnimationFrame(run(my));
    };
    document.addEventListener('visibilitychange', () => { token++; this.last = performance.now(); next(token); });
    next(token);
  }

  private frame(now: number) {
    const t0 = performance.now();
    const dt = Math.min(0.1, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    this.time += dt;

    resizeGpu(this.gpu);
    const aspect = this.gpu.width / Math.max(1, this.gpu.height);
    if (Math.abs(aspect - this.aspect) > 1e-4) { this.aspect = aspect; this.refit(); }
    // Twice a second: refit if the HUD bands moved without the canvas changing shape (safe areas,
    // fonts, a Home Screen launch settling), and refresh the info panel while it is open.
    if ((this.layoutClock -= dt) <= 0) {
      this.layoutClock = 0.5;
      if (this.layoutKey() !== this.fitKey) this.refit();
      if (this.hud.infoOpen) this.hud.info(this.infoLines());
    }

    if (!this.paused) {
      this.acc += dt * this.timescale;
      let steps = 0;
      while (this.acc >= TICK_DT && steps < 12) {
        this.sim.update(TICK_DT);
        this.drain();
        this.acc -= TICK_DT;
        steps++;
        this.ticks++;
      }
      if (steps >= 12) this.acc = 0;
    }
    const alpha = this.paused ? 1 : this.acc / TICK_DT;
    const fxDt = this.paused ? 0 : dt * this.timescale;

    if (this.bgHighlightTimer > 0) {
      this.bgHighlightTimer -= dt;
      const hl = this.scene.backglassHighlight;
      if (hl) hl.amount = Math.min(1, this.bgHighlightTimer / 0.6);
      if (this.bgHighlightTimer <= 0) this.scene.backglassHighlight = null;
    }
    if (this.bgDirty) this.paintBackglassNow();

    this.scene.dpr = this.gpu.dpr;
    this.scene.viewCssW = this.gpu.width / this.gpu.dpr;
    const sc = this.scene.build(this.sim, alpha, this.time, fxDt, this.cam);
    if (sc.lcd) {
      // the reel LCD is up: repaint it (small canvas, ~0.3 ms) and upload
      const t0 = performance.now();
      // paint at the screen's on-screen pixel size (a minified single-mip texture shimmered)
      const px = this.scene.lcdScreenFrac * this.gpu.width;
      const scale = Math.max(0.75, Math.min(3, Math.round((px / LCD_W) * 1.15 * 4) / 4));
      paintReels(this.lcdCanvas, this.scene.lcdState(this.sim, this.time), scale);
      this.renderer.setLcd(this.lcdCanvas);
      this.lcdPaintMs = performance.now() - t0;
    }
    this.renderer.render(sc, this.cam, () => this.onSubmitted());

    this.updateAudio(dt);
    this.updateHud();

    this.cpuMs = this.cpuMs * 0.9 + (performance.now() - t0) * 0.1;
    this.frames++;
    if (now - this.fpsT > 1000) { this.fps = (this.frames * 1000) / (now - this.fpsT); this.frames = 0; this.fpsT = now; }
  }

  private drain() {
    for (const e of this.sim.drainEvents()) this.dispatch(e);
  }

  // ------------------------------------------------------------------ events -> scene/audio/HUD
  private dispatch(e: SimEvent) {
    this.scene.onEvent(e);
    switch (e.type) {
      case 'blockHit':
        // A killing blow is voiced by blockShatter alone (legacy behaviour).
        if (e.hp > 0) sfx.blockHit(boardToWorld(e.cx, e.cy, 0.03), e.hp, e.speed / BASE_BALL_SPEED,
          { block: e.block, hpBefore: e.hpBefore, maxHp: e.maxHp, speed: e.speed, boost: e.speedBoost, combo: e.combo },
          blockMaterial(e.maxHp, e.special).name as ImpactMaterial);
        break;
      case 'blockShatter':
        sfx.blockShatter(boardToWorld(e.cx, e.cy, 0.03), e.speed / BASE_BALL_SPEED,
          { block: e.block, maxHp: e.maxHp, boost: e.speedBoost, speed: e.speed, danger: e.dangerLevel },
          blockMaterial(e.maxHp, e.special).name as ImpactMaterial, e.maxHp);
        break;
      case 'pickupHit':
        if (e.kind.startsWith('plus')) sfx.treat(boardToWorld(e.x, e.y, 0.03), e.hits);
        break;
      case 'split':
        sfx.split(boardToWorld(e.x, e.y, 0.03));
        break;
      case 'ballRush':
        sfx.rushWhoosh(boardToWorld(e.x, e.y, BALL_RM));
        break;
      case 'bomb':
        sfx.dragonRoar(boardToWorld(e.cx, e.cy, 0.05));
        if (e.kind === 'bomb_keg') sfx.thunder(boardToWorld(e.cx, e.cy, 0.05));
        break;
      case 'treasure':
        if (e.kind !== 'thunder' && e.kind !== 'keg') sfx.treasure(boardToWorld(e.x, e.y, 0.05), e.kind);
        break;
      case 'thunder':
        sfx.thunder(boardToWorld(e.x, e.y, 0.05));
        break;
      case 'sealHold':
        sfx.sealHold();
        this.hud.announce('🟢 THE JADE SEAL HOLDS — the Syndicate cannot advance');
        break;
      case 'tigerVolley':
        sfx.tigerVolley(boardToWorld(this.sim.launchX, 560, 0.05));
        break;
      case 'lockCapture':
        sfx.lockClunk(boardToWorld(e.x, e.y, 0.05), e.held, e.capacity);
        break;
      case 'multiball':
        sfx.dragonBreath(boardToWorld(e.x, e.y, 0.08), e.balls, e.jailbreak);
        break;
      case 'lockEject':
        sfx.eject(boardToWorld(e.x, e.y, 0.08), e.index);
        break;
      case 'loopEnter':
        sfx.loopRoll(boardToWorld(e.x, e.y, 0.05), e.dur / this.sim.speedMult);
        break;
      case 'loopExit':
        sfx.loopChime(boardToWorld(e.x, e.y, 0.09), e.hour, e.combo);
        break;
      case 'midnight':
        sfx.midnightBells(boardToWorld(e.x, e.y, 0.12));
        break;
      case 'floatText': {
        const q = this.toScreen(boardToWorld(e.x, e.y, 0.05));
        if (q) this.hud.floatText(q[0], q[1], e.text, e.color);
        break;
      }
      case 'announce':
        this.hud.announce(e.message);
        this.highlightBackglass(e.slot);
        break;
      case 'sabotage':
        sfx.sabotage(this.scene.rackSlot(e.col), e.defused);
        break;
      case 'agentRecruited':
        sfx.agentRecruited();
        if (e.source === 'dynasty') this.hud.announce(`🕵️ A SYNDICATE DEFECTOR JOINS YOU — tap a tile on their rack to sabotage it (agents: ${e.agents})`);
        break;
      case 'tulipCapture':
        sfx.tulipDrop(boardToWorld(e.x, e.y, 0.03), e.hold);
        break;
      case 'tulipBump':
        sfx.tulipBump(boardToWorld(e.x, e.y, 0.03), e.speed);
        break;
      case 'reelStart':
        sfx.reelSpin(this.scene.lcdCenter, e.dur, e.reach, reelStopTimes(e.dur, e.reach));
        break;
      case 'reelStop':
        sfx.reelResult(this.scene.lcdCenter, e.payout);
        break;
      case 'intel': {
        // tiles spring upright on the rack column by column (timing matches SceneBuilder.drawTelegraph)
        sfx.rackClatter(e.plan.cells.map((c) => ({
          pos: this.scene.rackSlot(c.col),
          mat: (c.kind === 'block' ? blockMaterial(c.hp!, c.special ?? null).name : 'shard') as ImpactMaterial,
          when: c.col * 0.045 + 0.14 + 0.12,
        })));
        if (e.plan.wave === 3) this.hud.announce('🀄 SYNDICATE INTEL — their next row stands on the rack under the backglass');
        break;
      }
      case 'turnEnd':
        if (e.verdict === 'upbeat') sfx.upbeatChimes();
        else if (e.verdict === 'downbeat') sfx.downbeatStrings();
        break;
      case 'dynasty':
        this.hud.dynasty(e.index);
        this.bgState.dynasty = e.index;
        this.repaintBackglass();
        if (e.announce) { sfx.museUnlock(); this.chapterDue = 'dynasty'; }
        break;
      case 'museReveal':
        if (e.kind === 'princess') {
          this.bgState.princess = e.index;
          this.bgState.musesRevealed = Math.min(MUSES.length, this.bgState.musesRevealed + 1);
          this.highlightBackglass('maiden');
          this.revealPerson('muse', MUSES[e.index % MUSES.length], 'MUSE REVEALED');
        } else if (!this.chapterCaptain) {
          this.bgState.heroine = e.index % CHAMPIONS.length;
          this.highlightBackglass('sage');
          this.revealPerson('captain', CHAMPIONS[this.bgState.heroine], 'NOW LEADING THE SQUADRON');
        }
        this.castUI.setProgress(this.bgState.musesRevealed, this.bgState.heroine);
        this.repaintBackglass();
        sfx.museUnlock();
        break;
      case 'heroineRotate':
        if (this.chapterCaptain) break; // the chapter's champion holds command until the next chapter
        this.bgState.heroine = e.index % CHAMPIONS.length;
        this.highlightBackglass('sage');
        this.revealPerson('captain', CHAMPIONS[this.bgState.heroine], 'NOW LEADING THE SQUADRON');
        this.castUI.setProgress(this.bgState.musesRevealed, this.bgState.heroine);
        this.repaintBackglass();
        break;
      case 'descendDone':
        this.maybeOpenChapter();
        this.resolveTurnWaiters();
        break;
      case 'gameOver':
        this.chapterDue = null;
        this.hud.gameOver(e.score, e.wave);
        this.resolveTurnWaiters();
        break;
      case 'reset':
        this.hud.hideGameOver();
        this.bgState = { dynasty: 0, princess: 0, heroine: 0, musesRevealed: 1 };
        this.scene.backglassHighlight = null;
        this.chapterDue = null;
        this.lastChapterWave = 0;
        this.featured.clear();
        this.chapterCaptain = null;
        this.chapterUI?.clear();
        this.castUI?.resetMet();
        this.repaintBackglass();
        this.showPeople();
        break;
    }
  }

  /** Mark the backglass for repaint; it is painted once per frame at most. */
  private repaintBackglass() { this.bgDirty = true; }

  private paintBackglassNow() {
    const t0 = performance.now();
    this.bgDirty = false;
    this.bgState.dynasty = this.sim?.dynastyIndex ?? this.bgState.dynasty;
    paintBackglass(this.backglassCanvas, this.bgState, this.renderer.backglassScale);
    this.renderer.setBackglass(this.backglassCanvas);
    this.bgPaints++;
    this.bgPaintMs = performance.now() - t0;
  }

  /** Light one backglass frame with a pulsing neon edge (drawn by the panel shader) for a few seconds. */
  private highlightBackglass(slot: BackglassSlot) {
    const [x, y, w, h] = SLOT_RECTS[slot];
    const n = parseInt(SLOT_NEON[slot].slice(1), 16);
    const lin = (c: number) => Math.pow(c / 255, 2.2) * 1.6;
    this.scene.backglassHighlight = {
      rect: [x / BG_W, y / BG_H, (x + w) / BG_W, (y + h) / BG_H],
      color: [lin((n >> 16) & 255), lin((n >> 8) & 255), lin(n & 255)],
      amount: 1, circle: slot === 'dragon' || slot === 'warrior',
    };
    this.bgHighlightTimer = 2.6;
  }

  // ------------------------------------------------------------------ cast on screen
  /** Rail portraits (wide layout) for the current captain and muse. */
  private showPeople() {
    if (!this.hud) return;
    this.hud.person('captain', CHAMPIONS[this.bgState.heroine % CHAMPIONS.length]);
    this.hud.person('muse', MUSES[this.bgState.princess % MUSES.length]);
  }

  /** Someone new steps up: a lit rail card in the wide layout, a slide-in card on tall screens. */
  private revealPerson(slot: 'captain' | 'muse', c: CastCharacter, kicker: string) {
    this.hud.person(slot, c, kicker);
    if (!this.hud.wide) this.castUI.reveal(c, kicker);
  }

  /** The table as a chapter card describes it. */
  boardFacts(): BoardFacts {
    const s = this.sim;
    let strongest = 0, maxRow = -1, vaultTreasure: string | null = null;
    for (const b of s.blocks) { strongest = Math.max(strongest, b.hp); maxRow = Math.max(maxRow, b.row); }
    // 'WAR CHEST (+5 orbs)' -> 'War Chest (+5 orbs)' inside a sentence
    const named = (t: string) => t.replace(/^[A-Z][A-Z ]+/, (m) => m.toLowerCase().replace(/(^|\s)\S/g, (x) => x.toUpperCase()));
    for (const p of s.pickups) if (p.vault && p.kind in TREASURE_NAMES) vaultTreasure = named(TREASURE_NAMES[p.kind as keyof typeof TREASURE_NAMES]);
    if (!vaultTreasure && s.blocks.some((b) => b.vault && b.special === 'bomb_keg')) vaultTreasure = named(TREASURE_NAMES.keg);
    return {
      wave: s.wave, dynasty: s.dynastyIndex, baseHp: s.baseHp(s.wave), ramp: s.escalation ? s.ramp(s.wave) : 0, escalation: s.escalation,
      blocks: s.blocks.length, strongest, rowsLeft: maxRow < 0 ? DANGER_ROW : Math.max(0, DANGER_ROW - maxRow),
      orbs: s.ballCount, score: s.score, shattered: s.blocksBroken, musesRevealed: this.bgState.musesRevealed,
      agents: s.agents, intel: s.intel, nextVault: s.nextVaultWave, vaultTreasure,
    };
  }

  /** After a turn settles: open the chapter for a major level crossed this turn. */
  private maybeOpenChapter() {
    const s = this.sim;
    if (s.phase === 'GAMEOVER') { this.chapterDue = null; return; }
    const kind = this.chapterDue ?? (isOffensiveWave(s.wave) ? 'offensive' : null);
    this.chapterDue = null;
    if (!kind || s.wave === this.lastChapterWave) return;
    this.openChapter(kind);
  }

  /** Open a chapter card now (also used by the debug API). */
  openChapter(kind: Chapter['kind'] = 'dynasty') {
    this.lastChapterWave = this.sim.wave;
    const ch = chapterFor(kind, this.boardFacts(), this.featured);
    for (const p of ch.pages) { this.featured.delete(p.c.id); this.featured.add(p.c.id); } // most recent last
    this.chapterUI.open(ch);
    return { wave: ch.wave, kind, pages: ch.pages.map((p) => p.c.id) };
  }

  /** A chapter page appears: lieutenants join the gallery, the champion takes command of the squadron. */
  private chapterPage(ch: Chapter, i: number) {
    const c = ch.pages[i].c;
    if (c.group === 'syndicate') { this.castUI.meet(c.id); return; }
    if (c !== ch.captain) return;
    this.chapterCaptain = c;
    if (this.bgState.heroine === c.slot) return;
    this.bgState.heroine = c.slot;
    this.castUI.setProgress(this.bgState.musesRevealed, c.slot);
    this.hud.person('captain', c, 'TAKES COMMAND');
    this.highlightBackglass('sage');
    this.repaintBackglass();
  }

  /** Which backglass portrait frame (captain or muse) is under a client point, if any. */
  glassHit(cx: number, cy: number): CastCharacter | null {
    const r = this.gpu.canvas.getBoundingClientRect();
    const [bx, by, bz] = this.scene.bgCenter, [bw, bh] = this.scene.bgSize;
    const toClient = (u: number, v: number) => {
      const q = this.cam.project([bx + (u - 0.5) * bw, by + (0.5 - v) * bh, bz]);
      return [r.left + (q[0] * 0.5 + 0.5) * r.width, r.top + (0.5 - q[1] * 0.5) * r.height];
    };
    for (const slot of ['sage', 'maiden'] as const) {
      const [x, y, w, h] = SLOT_RECTS[slot];
      // all four corners: seen from above, the glass is keystoned (its top edge is drawn narrower)
      const q = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]].map(([u, v]) => toClient(u / BG_W, v / BG_H));
      const xs = q.map((p) => p[0]), ys = q.map((p) => p[1]);
      if (cx >= Math.min(...xs) && cx <= Math.max(...xs) && cy >= Math.min(...ys) && cy <= Math.max(...ys)) {
        return slot === 'sage' ? CHAMPIONS[this.bgState.heroine % CHAMPIONS.length] : MUSES[this.bgState.princess % MUSES.length];
      }
    }
    return null;
  }

  // ------------------------------------------------------------------ audio
  private ensureAudio() {
    if (this.audioStarted) return;
    this.audioStarted = true;
    const started = audio.start();
    music.begin(); // in the gesture: iOS unlocks the <audio> decks only here
    started.then(() => { if (music.mode === 'synth') sfx.startAmbient(); sfx.startSquadron(); }).catch((err) => console.warn('audio start failed', err));
  }

  private updateAudio(dt: number) {
    if (!audio.ctx) return;
    audio.setListener(this.cam.pos, this.cam.forward, this.cam.trueUp);
    const balls = this.sim.balls;
    let cx = 0, cy = 0, vx = 0, vy = 0, boost = 0;
    // Rushing balls rev the formation (capped so the drone doesn't run away).
    for (const b of balls) { cx += b.x; cy += b.y; vx += b.vx; vy += b.vy; boost += b.speedBoost * (b.rush ? Math.min(1.5, 1 + (b.rush - 1) * 0.25) : 1); }
    const n = Math.max(1, balls.length);
    const centroid = boardToWorld(cx / n, cy / n, BALL_RM);
    const vel = localToWorld([(vx / n) * S * this.sim.speedMult, 0, (vy / n) * S * this.sim.speedMult]);
    sfx.updateSquadron(dt, {
      count: balls.length, centroid, velocity: vel, avgBoost: balls.length ? boost / n : 1,
      shooting: this.sim.phase === 'SHOOTING',
    });
    const aiming = this.sim.phase === 'AIMING', tension = this.sim.tension().value;
    if (music.mode === 'synth') sfx.updateAmbient(dt, aiming, tension);
    else music.update(dt, aiming, tension);
    sfx.tick(dt);
  }

  // ------------------------------------------------------------------ HUD
  private updateHud() {
    const s = this.sim;
    const key = `${s.wave}|${s.score}|${s.ballCount}`;
    if (key !== this.hudCache) {
      this.hudCache = key;
      this.hud.stats(s.wave, s.score, s.ballCount);
      if (this.hud.wide) {
        // what the people on the rails are doing on the table right now
        this.hud.personNote('captain', `Leads your ${s.ballCount} orbs`);
        const left = Math.max(1, s.nextMuseBlockThreshold - s.blocksBroken);
        this.hud.personNote('muse', `${this.bgState.musesRevealed} of ${MUSES.length} revealed · next after ${left} more ${left === 1 ? 'tile' : 'tiles'}`);
      }
    }
  }

  private toScreen(p: V3): [number, number] | null {
    const q = this.cam.project(p);
    if (q[2] <= 0 || q[2] >= 1) return null;
    const r = this.gpu.canvas.getBoundingClientRect();
    return [r.left + (q[0] * 0.5 + 0.5) * r.width, r.top + (0.5 - q[1] * 0.5) * r.height];
  }

  // ------------------------------------------------------------------ camera
  private refit() {
    if (this.hud.layout(window.innerWidth, window.innerHeight)) { this.hudCache = ''; this.showPeople(); }
    // Auto: the steep tactical view on portrait screens and on short wide ones (a phone or an unfolded
    // foldable on its side), where the low player view shrinks the far rows; the player view elsewhere.
    const steep = this.aspect < 0.85 || window.innerHeight < 760;
    const name = this.camMode === 'auto' ? (steep ? 'tactical' : 'player') : this.camMode;
    this.camName = name;
    this.cam.fit(this.aspect, PRESETS[name], this.hud.insets());
    this.fitKey = this.layoutKey();
    audio.setListener(this.cam.pos, this.cam.forward, this.cam.trueUp);
    audio.fitStage(localToWorld([0, 0, -TABLE_D / 2]), TABLE_W / 2);
  }

  private layoutKey(): string {
    const i = this.hud.insets();
    return `${window.innerWidth}x${window.innerHeight}:${[i.top, i.bottom, i.left, i.right].map((v) => v.toFixed(3)).join(',')}`;
  }

  /** The info panel: the build, and what the screen looks like to the game. */
  private infoLines(): string[] {
    const r = Math.round;
    const vv = window.visualViewport;
    const o = innerWidth > innerHeight ? 'landscape' : 'portrait';
    if (!this.safeProbe) {
      this.safeProbe = document.createElement('div');
      this.safeProbe.style.cssText = 'position:fixed;left:0;top:0;visibility:hidden;pointer-events:none;' +
        'padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)';
      document.body.appendChild(this.safeProbe);
    }
    const cs = getComputedStyle(this.safeProbe);
    const sa = [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft].map((v) => r(parseFloat(v) || 0));
    // the board's on-screen box, and one cell's width at the far and near ends of the tile rows
    const pts = [[0, 0], [LOGICAL_W, 0], [0, LOGICAL_H], [LOGICAL_W, LOGICAL_H]].map(([x, y]) => this.toScreen(boardToWorld(x, y)));
    const cell = (row: number) => {
      const y = TOP_OFFSET + (row + 0.5) * CELL;
      const a = this.toScreen(boardToWorld(LOGICAL_W / 2 - CELL / 2, y)), b = this.toScreen(boardToWorld(LOGICAL_W / 2 + CELL / 2, y));
      return a && b ? r(Math.hypot(b[0] - a[0], b[1] - a[1])) : 0;
    };
    let board = 'board off screen';
    if (pts.every(Boolean)) {
      const xs = pts.map((p) => p![0]), ys = pts.map((p) => p![1]);
      board = `board ${r(Math.max(...xs) - Math.min(...xs))}×${r(Math.max(...ys) - Math.min(...ys))} · cells ${cell(0)}–${cell(DANGER_ROW - 1)} wide`;
    }
    return [
      `PinWar ${BUILD.id} · built ${BUILD.at}`,
      `${standalone() ? 'Home Screen app' : 'browser tab'} · ${o}`,
      `window ${innerWidth}×${innerHeight} · screen ${screen.width}×${screen.height} · dpr ${devicePixelRatio}`,
      vv ? `visible ${r(vv.width)}×${r(vv.height)} · zoom ${vv.scale.toFixed(2)}` : 'visible ?',
      `safe area top ${sa[0]} right ${sa[1]} bottom ${sa[2]} left ${sa[3]}`,
      `layout ${this.hud.wide ? 'wide (side rails)' : 'tall (top and bottom bars)'} · camera ${this.camName}${this.camMode === 'auto' ? ' (auto)' : ''}`,
      `canvas ${this.gpu.width}×${this.gpu.height} px at ×${this.gpu.dpr}`,
      board,
      `(sizes in CSS px)`,
    ];
  }

  private toggleFullscreen() {
    void toggleFullscreen().then((ok) => {
      if (!ok) this.hud.announce(isAppleMobile()
        ? 'For full screen on iPhone: tap Share, then “Add to Home Screen”, and play from the icon'
        : 'This browser cannot go full screen');
    });
  }

  cycleCamera() {
    const order: CamMode[] = ['auto', 'player', 'tactical'];
    this.camMode = order[(order.indexOf(this.camMode) + 1) % order.length];
    this.hud.setButton('camera', `🎥 ${this.camMode[0].toUpperCase()}${this.camMode.slice(1)}`, this.camMode !== 'auto');
    this.refit();
  }

  toggleSpeed() {
    this.sim.speedMult = this.sim.speedMult === 1 ? 2 : 1;
    this.hud.setButton('speed', `⚡ ${this.sim.speedMult}×`, this.sim.speedMult === 2);
  }

  restart(seed = (Math.random() * 2 ** 32) >>> 0) {
    this.sim.reset(seed);
    this.drain();
    this.repaintBackglass();
  }

  // ------------------------------------------------------------------ input
  /** Pointer (CSS px, client coords) -> board point via camera ray onto the inclined table. */
  pointerToBoard(clientX: number, clientY: number) {
    const r = this.gpu.canvas.getBoundingClientRect();
    const { origin, dir } = this.cam.ray(clientX - r.left, clientY - r.top, r.width, r.height);
    return rayToBoard(origin, dir, BALL_RM);
  }

  private aimAtClient(x: number, y: number) {
    const b = this.pointerToBoard(x, y);
    if (b) this.sim.aimAtPoint(b.x, b.y);
  }

  /** Which telegraph rack tile (column) is under a client point, if any block tile is there. */
  rackHit(cx: number, cy: number): number | null {
    const plan = this.sim.nextPlan;
    if (!plan) return null;
    const r = this.gpu.canvas.getBoundingClientRect();
    const toScreen = (p: V3) => {
      const n = vec3.transformMat4(p, this.cam.viewProj);
      return [r.left + (n[0] * 0.5 + 0.5) * r.width, r.top + (0.5 - n[1] * 0.5) * r.height];
    };
    let best: number | null = null, bestD = Infinity;
    for (const c of plan.cells) {
      if (c.kind !== 'block') continue;
      const p = this.scene.rackSlot(c.col);
      const [sx, sy] = toScreen(p);
      const [ex] = toScreen([p[0] + 0.05, p[1], p[2]]);
      const half = Math.max(14, Math.abs(ex - sx)); // generous on phones
      const dx = Math.abs(cx - sx), dy = Math.abs(cy - sy);
      if (dx < half && dy < half * 0.9 && dx + dy < bestD) { best = c.col; bestD = dx + dy; }
    }
    return best;
  }

  private bindInput() {
    const canvas = this.gpu.canvas;
    canvas.style.touchAction = 'none';
    canvas.addEventListener('pointerdown', (e) => {
      this.ensureAudio();
      // a tap on a portrait on the backglass opens that character's story (and never fires a volley)
      const who = this.glassHit(e.clientX, e.clientY);
      if (who) { this.castUI.open(who.id); e.preventDefault(); return; }
      if (this.sim.phase !== 'AIMING') return;
      // an agent in hand + a tap on a telegraphed tile = sabotage, not an aim
      if (this.sim.agents > 0) {
        const col = this.rackHit(e.clientX, e.clientY);
        if (col !== null && this.sim.sabotage(col)) { this.drain(); e.preventDefault(); return; }
      }
      this.dragging = true;
      canvas.setPointerCapture(e.pointerId);
      this.aimAtClient(e.clientX, e.clientY);
      e.preventDefault();
    });
    canvas.addEventListener('pointermove', (e) => {
      if (this.dragging && this.sim.phase === 'AIMING') this.aimAtClient(e.clientX, e.clientY);
      else if (e.pointerType === 'mouse') canvas.style.cursor = this.glassHit(e.clientX, e.clientY) || (this.sim.agents > 0 && this.sim.phase === 'AIMING' && this.rackHit(e.clientX, e.clientY) !== null) ? 'pointer' : '';
    });
    const up = () => {
      if (!this.dragging) return;
      this.dragging = false;
      if (this.sim.phase === 'AIMING') this.sim.fireVolley();
    };
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', () => { this.dragging = false; });
    window.addEventListener('keydown', (e) => {
      this.ensureAudio();
      if (this.castUI.isOpen || this.chapterUI.isOpen) return;
      if (e.key === 'c') { this.cycleCamera(); return; }
      if (e.key === 'f') { this.toggleFullscreen(); return; }
      if (this.sim.phase !== 'AIMING') return;
      if (e.key === 'ArrowLeft') this.sim.nudgeAim(-0.05);
      else if (e.key === 'ArrowRight') this.sim.nudgeAim(0.05);
      else if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); this.sim.fireVolley(); }
    });
  }

  // ------------------------------------------------------------------ debug hooks
  private onSubmitted() {
    if (!this.captures.length) return;
    const canvas = this.gpu.canvas;
    for (const c of this.captures.splice(0)) {
      if (c.scale >= 1) { c.resolve({ dataUrl: canvas.toDataURL('image/png'), width: canvas.width, height: canvas.height }); continue; }
      const w = Math.max(1, Math.round(canvas.width * c.scale)), h = Math.max(1, Math.round(canvas.height * c.scale));
      const off = document.createElement('canvas');
      off.width = w; off.height = h;
      off.getContext('2d')!.drawImage(canvas, 0, 0, w, h);
      c.resolve({ dataUrl: off.toDataURL('image/png'), width: w, height: h });
    }
  }

  private resolveTurnWaiters() {
    for (const r of this.turnWaiters.splice(0)) r();
  }

  debugHooks(): DebugHooks {
    return {
      state: () => ({
        ...this.sim.snapshot(),
        camera: { mode: this.camMode, preset: this.cam.preset.name, pos: this.cam.pos, target: this.cam.target },
        gpu: { tier: this.gpu.tier, size: [this.gpu.width, this.gpu.height], dpr: this.gpu.dpr, adapter: this.gpu.adapterInfo },
        audio: audio.ctx?.state ?? 'none',
      }),
      capture: (scale) => new Promise((resolve) => this.captures.push({ scale: scale || 1, resolve })),
      perf: () => ({
        fps: +this.fps.toFixed(1), cpuMs: +this.cpuMs.toFixed(2), gpuMs: this.renderer.gpuMs,
        particles: this.renderer.particles.stats(), shells: this.fx.shells.length, lights: this.scene.scene.lights.count,
        clouds: this.fx.clouds.length, homing: this.scene.homing.length, fxLight: +this.scene.fxLightTotal.toFixed(2), exposure: +this.scene.exposure.toFixed(3),
        instances: { boxes: this.scene.scene.boxes.count, spheres: this.scene.scene.spheres.count, fx: this.scene.scene.fx.count, glyphs: this.scene.scene.glyphs.count },
        balls: this.sim.balls.length, ticks: this.ticks,
        backglass: { paints: this.bgPaints, lastPaintMs: +this.bgPaintMs.toFixed(1), portraits: portraitsLoaded(), state: { ...this.bgState } },
        lcd: { up: +this.scene.lcdUp.toFixed(2), lastPaintMs: +this.lcdPaintMs.toFixed(2) },
        music: music.info(),
        voices: {
          live: audio.liveVoices, hrtf: audio.liveHrtf, hrtfCap: audio.hrtfCap, load: +audio.load.toFixed(2), underruns: audio.underruns,
          pool: sfx.poolSize(), stolen: sfx.stolen, toHail: sfx.dropped, listenerMoves: audio.listenerMoves,
        },
      }),
      scenario: (name, seed) => {
        loadScenario(this.sim, name, seed);
        this.drain();
        this.repaintBackglass();
        return { loaded: name, available: Object.keys(SCENARIOS), state: this.sim.snapshot() };
      },
      aim: (deg) => { this.sim.setAim((deg * Math.PI) / 180); return { aimDeg: (this.sim.aimAngle * 180) / Math.PI, preview: this.sim.previewPath.length }; },
      fire: () => ({ fired: this.sim.fireVolley() }),
      waitTurn: (timeoutMs) => new Promise((resolve) => {
        if (this.sim.phase === 'AIMING' || this.sim.phase === 'GAMEOVER') {
          // Not mid-turn: nothing to wait for.
          resolve({ phase: this.sim.phase, already: true });
          return;
        }
        const timer = setTimeout(() => resolve({ timeout: true, phase: this.sim.phase }), timeoutMs);
        this.turnWaiters.push(() => { clearTimeout(timer); resolve({ phase: this.sim.phase, score: this.sim.score, wave: this.sim.wave }); });
      }),
    };
  }
}
