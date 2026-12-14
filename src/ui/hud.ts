// DOM HUD over the WebGPU canvas: stats, announcements, floating texts, controls, game over.
import { DYNASTIES } from '../content/cast';

export interface HudActions {
  speed(): void; recall(): void; sound(): void; camera(): void; restart(): void; cast(): void; fullscreen(): void;
}

/** A control button: an icon and a word, so narrow phones can stack them compactly. */
const btn = (a: string, text: string, k = '') => {
  const [icon, ...rest] = text.split(' ');
  return `<button data-a="${a}"${k ? ` data-k="${k}"` : ''}><i>${icon}</i><span>${rest.join(' ')}</span></button>`;
};

export class Hud {
  root: HTMLElement;
  el: Record<string, HTMLElement> = {};
  private floatLayer: HTMLElement;
  private announceTimer = 0;

  constructor(root: HTMLElement, actions: HudActions) {
    this.root = root;
    root.innerHTML = `
      <header class="bar">
        <div class="brand"><span class="mark">龍</span><div><div class="title">PINWAR</div><div class="dyn" data-k="dynasty">Tang Dynasty</div></div></div>
        <div class="stats">
          <div class="stat"><label>Wave</label><b data-k="wave">1</b></div>
          <div class="stat"><label>Score</label><b data-k="score">0</b></div>
          <div class="stat orbs"><label>Orbs</label><b data-k="orbs">10</b></div>
        </div>
      </header>
      <div class="announce" data-k="announce">Drag to aim (8-bounce sightline) • release to unleash your squadron</div>
      <div class="floats" data-k="floats"></div>
      <div class="music" data-k="music"></div>
      <footer class="controls">
        ${btn('speed', '⚡ 1×', 'speed')}
        ${btn('recall', '↩ Recall')}
        ${btn('sound', '🔊 On', 'sound')}
        ${btn('camera', '🎥 Auto', 'camera')}
        ${btn('cast', '🎭 Cast')}
        ${btn('fullscreen', '⛶ Full', 'fullscreen')}
        ${btn('restart', '⟲ Restart')}
      </footer>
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
    this.floatLayer = this.el.floats;
  }

  /** Screen bands the HUD covers at the top and bottom, in NDC units (the viewport is 2 tall). */
  insets(): { top: number; bottom: number } {
    const h = window.innerHeight || 1;
    const bar = this.root.querySelector('.bar')?.getBoundingClientRect();
    const ctl = this.root.querySelector('.controls')?.getBoundingClientRect();
    const top = bar ? Math.max(0, bar.bottom + 4) : 0;
    // the buttons sit over the lockdown bar; keep only part of their band clear
    const bottom = ctl ? Math.max(0, h - ctl.top) * 0.6 : 0;
    return { top: (2 * top) / h, bottom: (2 * bottom) / h };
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
    // sit just above the buttons, however many rows they wrapped into
    const ctl = this.root.querySelector('.controls')?.getBoundingClientRect();
    if (ctl && ctl.height) el.style.bottom = `${Math.round(window.innerHeight - ctl.top + 8)}px`;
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
