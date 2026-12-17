// Cast UI over the HUD: a reveal card when a muse is unlocked or a new captain takes the squadron,
// and a gallery of the whole cast (bios, motivations, each one's case for human progress).
import { CHAMPIONS, MUSES, SYNDICATE, type CastCharacter } from '../content/cast';

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const artUrl = (c: CastCharacter) => (c.art.portrait ? import.meta.env.BASE_URL + c.art.portrait : '');
const initials = (name: string) => name.replace(/["“”].*?["“”]/g, '').replace(/^(Dr\.|Inspector)\s+/, '').split(/\s+/).filter(Boolean).map((w) => w[0]).slice(0, 2).join('').toUpperCase();

/** Portrait, or a palette-coloured monogram plate for someone not yet painted. */
function face(c: CastCharacter, extra: string, locked = false) {
  const cls = extra === 'face' ? 'face' : `face ${extra}`;
  if (locked) return `<div class="${cls} locked"><span>?</span></div>`;
  const url = artUrl(c);
  if (url) return `<div class="${cls}"><img src="${url}" alt="" loading="lazy" decoding="async"></div>`;
  const [a, b] = [c.palette[0] ?? '#5a1a12', c.palette[1] ?? '#0a0206'];
  return `<div class="${cls} plate" style="--a:${a};--b:${b}"><span>${esc(initials(c.name))}</span></div>`;
}

type Tab = 'champion' | 'muse' | 'syndicate';

export class CastUI {
  private card: HTMLElement;
  private gallery: HTMLElement;
  private cardTimer = 0;
  private tab: Tab = 'champion';
  private musesRevealed = 1;
  private captain = 0;
  /** Lieutenants who have shown their faces in a chapter this game. */
  private met = new Set<string>();
  /** Called when the gallery opens (true) or closes (false), so the game can pause. */
  onOpen: (open: boolean) => void = () => {};

  constructor(root: HTMLElement) {
    this.card = document.createElement('div');
    this.card.className = 'reveal';
    this.card.hidden = true;
    this.card.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.card.addEventListener('click', () => { const id = this.card.dataset.id; this.hideCard(); this.open(id); });
    root.appendChild(this.card);

    this.gallery = document.createElement('div');
    this.gallery.className = 'modal cast';
    this.gallery.hidden = true;
    this.gallery.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.gallery.addEventListener('click', (e) => {
      const t = e.target as HTMLElement;
      const tab = t.closest<HTMLElement>('[data-tab]')?.dataset.tab as Tab | undefined;
      if (tab) { this.tab = tab; this.render(); return; }
      const pick = t.closest<HTMLElement>('[data-pick]')?.dataset.pick;
      if (pick) { this.render(pick); return; }
      if (t.closest('[data-close]') || t === this.gallery) this.close();
    });
    window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !this.gallery.hidden) this.close(); });
    root.appendChild(this.gallery);
  }

  setProgress(musesRevealed: number, captain: number) { this.musesRevealed = musesRevealed; this.captain = captain; }
  /** A Syndicate lieutenant stepped forward (a chapter card): their page opens in the gallery. */
  meet(id: string) { this.met.add(id); }
  resetMet() { this.met.clear(); }

  /** Slide in a card for a newly revealed muse or the captain now leading the squadron. */
  reveal(c: CastCharacter, kicker: string) {
    this.card.dataset.id = c.id;
    this.card.className = `reveal ${c.group}`;
    this.card.innerHTML = `${face(c, 'face')}
      <div class="txt">
        <div class="kicker">${esc(kicker)}</div>
        <div class="name">${esc(c.name)}</div>
        ${c.nativeName ? `<div class="native">${esc(c.nativeName)}</div>` : ''}
        <div class="epithet">${esc(c.epithet)}</div>
        <div class="case">“${esc(c.case)}”</div>
      </div>`;
    this.card.hidden = false;
    this.card.classList.remove('in'); void this.card.offsetWidth; this.card.classList.add('in');
    clearTimeout(this.cardTimer);
    this.cardTimer = window.setTimeout(() => this.hideCard(), c.group === 'muse' ? 5200 : 3800);
  }
  private hideCard() { clearTimeout(this.cardTimer); this.card.hidden = true; }

  open(id?: string) {
    const c = id ? [...CHAMPIONS, ...MUSES, ...SYNDICATE].find((x) => x.id === id) : undefined;
    if (c) this.tab = c.group;
    this.gallery.hidden = false;
    this.render(c && this.unlocked(c) ? c.id : undefined);
    this.onOpen(true);
  }
  close() { this.gallery.hidden = true; this.onOpen(false); }
  get isOpen() { return !this.gallery.hidden; }

  private unlocked(c: CastCharacter) {
    if (c.group === 'champion') return true;
    if (c.group === 'muse') return c.slot < this.musesRevealed;
    return this.met.has(c.id); // the Syndicate shows its faces as its lieutenants enter the war
  }

  private render(pickId?: string) {
    const list = this.tab === 'champion' ? CHAMPIONS : this.tab === 'muse' ? MUSES : SYNDICATE;
    const pick = pickId ? list.find((c) => c.id === pickId) : undefined;
    const count = this.tab === 'muse' ? ` ${Math.min(this.musesRevealed, MUSES.length)}/${MUSES.length}` : '';
    const tabs = (['champion', 'muse', 'syndicate'] as Tab[]).map((t) =>
      `<button data-tab="${t}" class="${t === this.tab ? 'on' : ''}">${t === 'champion' ? 'Champions' : t === 'muse' ? 'Muses' : 'Syndicate'}</button>`).join('');
    const grid = list.map((c) => {
      const open = this.unlocked(c);
      const lead = c.group === 'champion' && c.slot === this.captain ? '<i class="lead">LEADS</i>' : '';
      return `<button class="tile ${open ? '' : 'dim'} ${pick?.id === c.id ? 'sel' : ''}" ${open ? `data-pick="${c.id}"` : 'disabled'}>
        ${face(c, 'face', !open)}${lead}
        <b>${open ? esc(c.name) : '— — —'}</b><small>${open ? esc(c.role) : c.group === 'syndicate' ? 'Iron Lotus' : 'Not yet revealed'}</small></button>`;
    }).join('');
    const detail = pick ? `
      <article class="bio">
        ${face(pick, 'big')}
        <div class="txt">
          <h3>${esc(pick.name)}</h3>
          ${pick.nativeName ? `<div class="native">${esc(pick.nativeName)}</div>` : ''}
          <div class="epithet">${esc(pick.epithet)} · <span>${esc(pick.role)}</span></div>
          <div class="facts">${pick.age} · ${esc(pick.heritage)} · ${esc(pick.occupation)}</div>
          <blockquote>“${esc(pick.case)}”</blockquote>
          <p>${esc(pick.bio)}</p>
          <p class="why"><b>${pick.group === 'syndicate' ? 'Why the Syndicate:' : 'Why the crown:'}</b> ${esc(pick.motivation)}</p>
        </div>
      </article>` : `<p class="hint">${this.tab === 'syndicate' && !this.met.size ? 'The Iron Lotus lieutenants reveal themselves as each new era begins.' : 'Choose a portrait to read their story.'}</p>`;
    this.gallery.innerHTML = `
      <div class="sheet">
        <header><h2>THE PARAGON GALA<span>${count}</span></h2><button data-close>✕</button></header>
        <nav>${tabs}</nav>
        <div class="grid">${grid}</div>
        ${detail}
      </div>`;
    if (pick) this.gallery.querySelector('.bio')?.scrollIntoView({ block: 'nearest' });
  }
}
