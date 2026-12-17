import { describe, expect, it } from 'vitest';
import { chapterFor, isOffensiveWave, type BoardFacts } from '../src/content/chapters';
import { CHAMPIONS, SYNDICATE } from '../src/content/cast';
import { DYNASTY_MIN_WAVES } from '../src/sim/constants';

const facts = (wave: number, dynasty: number, extra: Partial<BoardFacts> = {}): BoardFacts => ({
  wave, dynasty, baseHp: 10, ramp: 0.2, escalation: true, blocks: 20, strongest: 30, rowsLeft: 6,
  orbs: 24, score: 1200, shattered: 40, musesRevealed: 5, agents: 1, intel: true, nextVault: wave + 2, vaultTreasure: null, ...extra,
});

/** Play the chapters of one long game: the five new eras, then offensives to wave 60. */
function campaign() {
  const seen = new Set<string>();
  const out = [];
  const majors: Array<[number, 'dynasty' | 'offensive', number]> = DYNASTY_MIN_WAVES.slice(1).map((w, i) => [w, 'dynasty', i + 1]);
  for (let w = 16; w <= 60; w++) if (isOffensiveWave(w)) majors.push([w, 'offensive', 5]);
  for (const [w, kind, d] of majors) {
    const ch = chapterFor(kind, facts(w, d), seen);
    for (const p of ch.pages) { seen.delete(p.c.id); seen.add(p.c.id); }
    out.push(ch);
  }
  return out;
}

describe('chapters (major levels)', () => {
  it('offensives come every fifth wave after the last dynasty', () => {
    expect([15, 19, 20, 24, 25, 30].map(isOffensiveWave)).toEqual([false, false, true, false, true, true]);
  });

  it('each new era brings its own lieutenant and champion, each featured once', () => {
    const chs = campaign().filter((c) => c.kind === 'dynasty');
    expect(chs.map((c) => c.wave)).toEqual([3, 6, 9, 12, 15]);
    chs.forEach((ch, i) => {
      expect(ch.pages[0].c.group).toBe('syndicate');
      expect(ch.pages[1].c.group).toBe('champion');
      expect(ch.pages[0].c.dynasty).toBe(i + 1);
      expect(ch.pages[1].c.dynasty).toBe(i + 1);
      expect(ch.captain).toBe(ch.pages[1].c);
    });
    const ids = chs.flatMap((c) => c.pages.map((p) => p.c.id));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('meets the whole cast before anyone returns, and never repeats back to back', () => {
    const chs = campaign();
    const lts = chs.map((c) => c.pages[0].c.id), caps = chs.map((c) => c.pages[1].c.id);
    expect(new Set(lts.slice(0, SYNDICATE.length)).size).toBe(SYNDICATE.length);
    expect(new Set(caps.slice(0, CHAMPIONS.length)).size).toBe(CHAMPIONS.length);
    for (let i = 1; i < chs.length; i++) {
      expect(lts[i]).not.toBe(lts[i - 1]);
      expect(caps[i]).not.toBe(caps[i - 1]);
    }
  });

  it('every page says what the character means for the table, with live numbers', () => {
    for (const lt of SYNDICATE) {
      const seen = new Set(SYNDICATE.filter((c) => c.id !== lt.id).map((c) => c.id));
      const ch = chapterFor('offensive', facts(20, 5, { blocks: 33, rowsLeft: 2 }), seen);
      expect(ch.pages[0].c.id).toBe(lt.id);
      expect(ch.pages[0].board.length).toBeGreaterThanOrEqual(2);
      expect(ch.pages[0].board.join(' ')).toMatch(/\d/);
    }
    const ch = chapterFor('dynasty', facts(3, 1, { orbs: 17 }), new Set());
    expect(ch.pages[1].board[0]).toContain('17 orbs');
    expect(ch.pages[0].board.some((b) => b.includes('agent'))).toBe(true);
    // no defector line without one in hand
    expect(chapterFor('dynasty', facts(3, 1, { agents: 0 }), new Set()).pages[0].board.some((b) => b.includes('agent'))).toBe(false);
  });

  it('names the vault treasure when a vault stands on the table', () => {
    const lt = SYNDICATE.find((c) => c.id === 'luo-bianzhen')!;
    const seen = new Set(SYNDICATE.filter((c) => c.id !== lt.id).map((c) => c.id));
    const ch = chapterFor('offensive', facts(25, 5, { vaultTreasure: 'Thunder Drum' }), seen);
    expect(ch.pages[0].board[0]).toContain('Thunder Drum');
  });
});
