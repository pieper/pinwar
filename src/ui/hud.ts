// DOM HUD over the WebGPU canvas: stats, announcements, floating texts, controls, game over.
//
// Two layouts. Tall screens (phones in portrait) keep a bar across the top and the buttons along the
// bottom. Wide screens (an unfolded phone, a tablet or desktop in landscape) move everything into two
// side rails, so the table gets the full height, and the rails carry large portraits of the
// squadron captain and the latest muse.
import { DYNASTIES, type CastCharacter } from '../content/cast';
import type { Insets } from '../render/camera';

export interface HudActions {
  speed(): void; recall(): void; sound(): void; camera(): void; restart(): void; cast(): void; fullscreen(): void;
  /** A rail portrait was tapped: show that character's story. */
  person(id: string): void;
  /** The title was tapped: show or hide the build and screen panel. */
  info(): void;
  /** Load the newer deployed build. */
  update(): void;
  /** Load the page again, bypassing caches. */
  reload(): void;
}

export type PersonSlot = 'captain' | 'muse';

/** A control button: an icon and a word, so narrow phones can stack them compactly. */
const btn = (a: string, text: string, k = '') => {
  const [icon, ...rest] = text.split(' ');
  return `<button data-a="${a}"${k ? ` data-k="${k}"` : ''}><i>${icon}</i><span>${rest.join(' ')}</span></button>`;
};
const person = (slot: PersonSlot, kicker: string) => `
  <div class="person ${slot}" data-k="${slot}" role="button" tabindex="0">
    <div class="kick">${kicker}</div>
    <div class="face"><img alt="" decoding="async"></div>
    <b class="nm"></b><small class="ep"></small><small class="sub"></small>
  </div>`;

/** Wide layout from this aspect up (landscape phones, unfolded foldables, tablets, desktops). */
export const WIDE_ASPECT = 1.15;

export class Hud {
  root: HTMLElement;
  el: Record<string, HTMLElement> = {};
  wide = false;
  private floatLayer: HTMLElement;
  private announceTimer = 0;
  private people: Record<PersonSlot, string> = { captain: '', muse: '' };

  constructor(root: HTMLElement, actions: HudActions) {
    this.root = root;
    root.innerHTML = `
      <div class="rail left">
        <header class="bar">
          <div class="brand" data-k="brand" role="button" tabindex="0"><span class="mark">龍</span><div><div class="title">PINWAR</div><div class="dyn" data-k="dynasty">Tang Dynasty</div></div></div>
          <div class="stats">
            <div class="stat"><label>Wave</label><b data-k="wave">1</b></div>
            <div class="stat"><label>Score</label><b data-k="score">0</b></div>
            <div class="stat orbs"><label>Orbs</label><b data-k="orbs">10</b></div>
          </div>
        </header>
        <button class="update" data-a="update" data-k="update" hidden><i>⟳</i><span>New version · tap to update</span></button>
        <div class="announce" data-k="announce">Drag to aim (8-bounce sightline) • release to unleash your squadron</div>
        ${person('captain', 'SQUADRON CAPTAIN')}
        <div class="music" data-k="music"></div>
      </div>
      <div class="floats" data-k="floats"></div>
      <div class="rail right">
        <footer class="controls">
          ${btn('speed', '⚡ 1×', 'speed')}
          ${btn('recall', '↩ Recall')}
          ${btn('sound', '🔊 On', 'sound')}
          ${btn('camera', '🎥 Auto', 'camera')}
          ${btn('cast', '🎭 Cast')}
          ${btn('fullscreen', '⛶ Full', 'fullscreen')}
          ${btn('restart', '⟲ Restart')}
        </footer>
        ${person('muse', 'MUSE OF THE GALA')}
      </div>
      <div class="diag" data-k="diag" hidden><pre data-k="diagText"></pre>
        <div class="row"><button data-a="reload"><i>⟳</i><span>Reload</span></button><button data-a="info"><span>Close</span></button></div>
      </div>
      <div class="modal" data-k="over" hidden>
        <div class="card">
          <div class="lantern">🏮</div>
          <h2>COURT FALLEN</h2>
          <p>The syndicate's legions breached the lower sanctum.</p>
          <div class="final"><div><label>Score</label><b data-k="finalScore">0</b></div><div><label>Wave</label><b data-k="finalWave">1</b></div></div>
          <button data-a="restart">PLAY A NEW DYNASTY</button>
        </div>
      </div>`;
    root.querySelectorAll<HTMLElement>('[data-k]').forEach((e) => (this.el[e.dataset.k!] = e));
    root.querySelectorAll<HTMLButtonElement>('[data-a]').forEach((b) => {
      b.addEventListener('pointerdown', (e) => e.stopPropagation());
      b.addEventListener('click', (e) => { e.stopPropagation(); (actions as any)[b.dataset.a!](); });
    });
    for (const slot of ['captain', 'muse'] as PersonSlot[]) {
      const card = this.el[slot];
      card.addEventListener('pointerdown', (e) => e.stopPropagation());
      card.addEventListener('click', (e) => { e.stopPropagation(); if (this.people[slot]) actions.person(this.people[slot]); });
      card.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && this.people[slot]) { e.preventDefault(); e.stopPropagation(); actions.person(this.people[slot]); } });
    }
    const brand = this.el.brand;
    brand.addEventListener('pointerdown', (e) => e.stopPropagation());
    brand.addEventListener('click', (e) => { e.stopPropagation(); actions.info(); });
    this.el.diag.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.floatLayer = this.el.floats;
  }

  /** Show the build and screen panel with these lines, or hide it (null). */
  info(lines: string[] | null) {
    this.el.diag.hidden = !lines;
    if (lines) this.el.diagText.textContent = lines.join('\n');
  }

  get infoOpen() { return !this.el.diag.hidden; }

  /** Offer the newer build (when one was found mid-game, so it doesn't reload under the player). */
  updateReady(id: string) {
    const b = this.el.update;
    b.hidden = false;
    b.title = `Build ${id} is out`;
  }

  /** Pick the layout for a viewport (CSS px). Returns true when it changed. */
  layout(w: number, h: number): boolean {
    const wide = w / Math.max(1, h) >= WIDE_ASPECT;
    if (wide === this.wide) return false;
    this.wide = wide;
    this.root.classList.toggle('wide', wide);
    return true;
  }

  /** Screen bands the HUD covers on each side, in NDC units (the viewport is 2 wide and 2 tall). */
  insets(): Insets {
    const w = window.innerWidth || 1, h = window.innerHeight || 1;
    if (this.wide) {
      const l = this.root.querySelector('.rail.left')?.getBoundingClientRect();
      const r = this.root.querySelector('.rail.right')?.getBoundingClientRect();
      const left = l && l.width ? l.right + 6 : 0;
      const right = r && r.width ? w - r.left + 6 : 0;
      return { top: 0, bottom: 0, left: (2 * left) / w, right: (2 * right) / w };
    }
    const bar = this.root.querySelector('.bar')?.getBoundingClientRect();
    const ctl = this.root.querySelector('.controls')?.getBoundingClientRect();
    const top = bar ? Math.max(0, bar.bottom + 4) : 0;
    // the buttons sit over the lockdown bar; keep only part of their band clear
    const bottom = ctl ? Math.max(0, h - ctl.top) * 0.6 : 0;
    return { top: (2 * top) / h, bottom: (2 * bottom) / h, left: 0, right: 0 };
  }

  stats(wave: number, score: number, orbs: number) {
    this.el.wave.textContent = String(wave);
    this.el.score.textContent = score.toLocaleString();
    this.el.orbs.textContent = String(orbs);
  }

  dynasty(i: number) {
    const d = DYNASTIES[i] ?? DYNASTIES[0];
    this.el.dynasty.textContent = d.name;
  }

  /** Put a character on a rail card (wide layout); `flash` lights the card with a new kicker. */
  person(slot: PersonSlot, c: CastCharacter, flash?: string) {
    const card = this.el[slot];
    if (this.people[slot] !== c.id) {
      this.people[slot] = c.id;
      const img = card.querySelector('img')!;
      if (c.art.portrait) { img.src = import.meta.env.BASE_URL + c.art.portrait; img.hidden = false; } else img.hidden = true;
      card.querySelector('.nm')!.textContent = c.name;
      card.querySelector('.ep')!.textContent = c.epithet;
      card.style.setProperty('--neon', c.palette[2] ?? c.palette[0] ?? '#d4a24c');
    }
    if (flash) {
      const k = card.querySelector('.kick')!;
      k.textContent = flash;
      card.classList.remove('flash'); void card.offsetWidth; card.classList.add('flash');
      card.onanimationend = () => { card.classList.remove('flash'); k.textContent = slot === 'captain' ? 'SQUADRON CAPTAIN' : 'MUSE OF THE GALA'; };
    }
  }
  /** The small line under a rail portrait: what that character is doing on the table right now. */
  personNote(slot: PersonSlot, text: string) {
    const s = this.el[slot].querySelector('.sub')!;
    if (s.textContent !== text) s.textContent = text;
  }

  announce(msg: string) {
    const a = this.el.announce;
    a.textContent = msg;
    a.classList.remove('flash');
    void a.offsetWidth;
    a.classList.add('flash');
    clearTimeout(this.announceTimer);
  }

  /** A piece of music begins: its title and the credit its license asks for, shown briefly. */
  nowPlaying(t: { titleZh: string; title: string; instrument: string; performer: string; license: string; source: string }) {
    const el = this.el.music;
    const span = (cls: string, text: string) => { const e = document.createElement('span'); e.className = cls; e.textContent = text; return e; };
    const link = document.createElement('a');
    link.href = t.source; link.target = '_blank'; link.rel = 'noopener'; link.textContent = t.license;
    link.addEventListener('pointerdown', (e) => e.stopPropagation());
    const by = span('by', `${t.instrument}: ${t.performer.replace(/\s*\(.*\)$/, '')} · `);
    by.appendChild(link);
    el.replaceChildren(span('note', '♪'), span('zh', t.titleZh), span('en', t.title), by);
    // tall layout: sit just above the buttons, however many rows they wrapped into (the wide
    // layout keeps it at the foot of the left rail)
    const ctl = this.root.querySelector('.controls')?.getBoundingClientRect();
    el.style.bottom = !this.wide && ctl && ctl.height ? `${Math.round(window.innerHeight - ctl.top + 8)}px` : '';
    el.classList.remove('show');
    void el.offsetWidth;
    el.classList.add('show');
    el.onanimationend = () => el.classList.remove('show');
  }

  floatText(x: number, y: number, text: string, color: string) {
    if (this.floatLayer.childElementCount > 40) this.floatLayer.firstElementChild?.remove();
    const s = document.createElement('span');
    s.className = 'float';
    s.textContent = text;
    s.style.left = `${x}px`;
    s.style.top = `${y}px`;
    s.style.color = color;
    this.floatLayer.appendChild(s);
    setTimeout(() => s.remove(), 1000);
  }

  gameOver(score: number, wave: number) {
    this.el.finalScore.textContent = score.toLocaleString();
    this.el.finalWave.textContent = String(wave);
    this.el.over.hidden = false;
  }
  hideGameOver() { this.el.over.hidden = true; }
  setButton(k: string, text: string, active = false) {
    const [icon, ...rest] = text.split(' ');
    const b = this.el[k];
    b.querySelector('i')!.textContent = icon;
    b.querySelector('span')!.textContent = rest.join(' ');
    b.classList.toggle('on', active);
  }
}
