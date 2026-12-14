import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { CHAMPIONS, MUSES, SYNDICATE } from '../src/content/cast';
import { HEROINE_COUNT, PRINCESS_COUNT } from '../src/sim/constants';

describe('cast data', () => {
  it('fills every sim slot from the art book', () => {
    expect(CHAMPIONS.length).toBe(HEROINE_COUNT);
    expect(MUSES.length).toBe(PRINCESS_COUNT);
    expect(SYNDICATE.length).toBe(6);
    expect(CHAMPIONS.map((c) => c.slot)).toEqual([...Array(HEROINE_COUNT).keys()]);
    expect(MUSES.map((c) => c.slot)).toEqual([...Array(PRINCESS_COUNT).keys()]);
  });
  it('only points at art that exists', () => {
    for (const c of [...CHAMPIONS, ...MUSES, ...SYNDICATE]) {
      if (c.art.portrait) expect(existsSync(`public/${c.art.portrait}`), c.id).toBe(true);
      expect(c.palette.length, c.id).toBeGreaterThan(0);
    }
  });
});
