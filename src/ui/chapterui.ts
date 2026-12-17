// The chapter card: at each major level the cast steps forward at full size, with their story and
// what they mean for the table right now. Pages: the Iron Lotus lieutenant, then the champion who
// answers them. The game pauses while it is open.
import type { CastCharacter } from '../content/cast';
import type { Chapter } from '../content/chapters';

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const artUrl = (c: CastCharacter) => (c.art.portrait ? import.meta.env.BASE_URL + c.art.portrait : '');

export class ChapterUI {
  private el: HTMLElement;
  private queue: Chapter[] = [];
  private cur: Chapter | null = null;
  private page = 0;
  /** Called when the card opens (true) or the last page closes (false). */
  onOpen: (open: boolean) => void = () => {};
  /** Called as each page is shown (the game makes the champion captain when their page appears). */
  onPage: (ch: Chapter, page: number) => void = () => {};

  constructor(root: HTMLElement) {
    this.el = document.createElement('div');
    this.el.className = 'modal chapter';
    this.el.hidden = true;
    this.el.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.el.addEventListener('click', (e) => {
      const t = e.target as HTMLElement;
      if (t.closest('[data-next]')) this.next();
      else if (t.closest('[data-skip]')) this.close();
      else if (t.closest('[data-page]')) this.show(Number(t.closest<HTMLElement>('[data-page]')!.dataset.page));
    });
    window.addEventListener('keydown', (e) => {
      if (this.el.hidden) return;
      if (e.key === 'Escape') this.close();
      else if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowRight') this.next();
      else if (e.key === 'ArrowLeft' && this.page > 0) this.show(this.page - 1);
      else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    }, true);
    root.appendChild(this.el);
  }

  get isOpen() { return !this.el.hidden; }

  /** Queue a chapter; it opens now unless another is showing. */
  open(ch: Chapter) {
    this.queue.push(ch);
    if (!this.cur) this.advanceChapter();
  }

  /** Drop everything (a new game). */
  clear() {
    this.queue = [];
    if (this.cur) { this.cur = null; this.el.hidden = true; this.onOpen(false); }
  }

  private advanceChapter() {
    const ch = this.queue.shift();
    if (!ch) { this.close(); return; }
    const opening = !this.cur;
    this.cur = ch;
    this.el.hidden = false;
    if (opening) this.onOpen(true);
    this.show(0);
  }

  private next() {
    if (!this.cur) return;
    if (this.page + 1 < this.cur.pages.length) this.show(this.page + 1);
    else if (this.queue.length) this.advanceChapter();
    else this.close();
  }

  private close() {
    // closing skips any later pages, but their side effects (a new captain) still happen
    if (this.cur) for (let i = this.page + 1; i < this.cur.pages.length; i++) this.onPage(this.cur, i);
    this.queue = [];
    this.cur = null;
    this.el.hidden = true;
    this.onOpen(false);
  }

  private show(i: number) {
    const ch = this.cur!;
    this.page = i;
    const p = ch.pages[i];
    const c = p.c;
    const last = i + 1 >= ch.pages.length && !this.queue.length;
    const nextLabel = last ? 'To battle ▸' : i + 1 < ch.pages.length ? `${esc(ch.pages[i + 1].c.name)} ▸` : 'Next chapter ▸';
    const url = artUrl(c);
    const dots = ch.pages.map((_, k) => `<button class="dot ${k === i ? 'on' : ''}" data-page="${k}" aria-label="page ${k + 1}"></button>`).join('');
    this.el.innerHTML = `
      <div class="sheet ${c.group}">
        <header class="era">
          <div class="kicker">${esc(ch.kicker)}</div>
          <h2>${esc(ch.title)}</h2>
          <div class="sub">${esc(ch.subtitle)}</div>
          <button class="skip" data-skip aria-label="close">✕</button>
        </header>
        <article class="page">
          <div class="face big">${url ? `<img src="${url}" alt="${esc(c.name)}" decoding="async">` : ''}</div>
          <div class="txt">
            <div class="role">${esc(p.kicker)}</div>
            <h3>${esc(c.name)}</h3>
            ${c.nativeName ? `<div class="native">${esc(c.nativeName)}</div>` : ''}
            <div class="epithet">${esc(c.epithet)} · <span>${esc(c.role)}</span></div>
            <section class="board">
              <h4>On the table</h4>
              <ul>${p.board.map((b) => `<li>${esc(b)}</li>`).join('')}</ul>
            </section>
            <blockquote>“${esc(c.case)}”</blockquote>
            <p class="facts">${c.age} · ${esc(c.heritage)} · ${esc(c.occupation)}</p>
            <p>${esc(c.bio)}</p>
            <p class="why"><b>${c.group === 'syndicate' ? 'Why the Syndicate:' : 'Why the crown:'}</b> ${esc(c.motivation)}</p>
          </div>
        </article>
        <footer><div class="dots">${dots}</div><button class="go" data-next>${nextLabel}</button></footer>
      </div>`;
    this.el.querySelector('.page')?.scrollTo(0, 0);
    this.el.querySelector('.txt')?.scrollTo(0, 0);
    (this.el.querySelector('[data-next]') as HTMLElement | null)?.focus({ preventScroll: true });
    this.onPage(ch, i);
  }
}

