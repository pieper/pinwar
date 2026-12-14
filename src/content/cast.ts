// Dynasties (from the prototype) and the cast of the art book (docs/art/cast.json via tools/cast/organize.py).
import castData from './cast-data.json';

export interface Dynasty { minWave: number; name: string; subtitle: string; tint: [number, number, number]; dragon: string; warrior: string }

export const DYNASTIES: Dynasty[] = [
  { minWave: 1, name: 'Tang Dynasty', subtitle: 'Palace of the Crimson Lotus', tint: [0.73, 0.11, 0.11], dragon: 'JADE DRAGON', warrior: 'XUE RENGUI' },
  { minWave: 3, name: '1928 Shanghai Bund', subtitle: 'Velvet Jazz & Crimson Qipao', tint: [0.62, 0.07, 0.22], dragon: 'GOLDEN DRAGON', warrior: 'CHEN WEI' },
  { minWave: 6, name: 'Three Kingdoms', subtitle: 'Red Cliffs Inferno', tint: [0.86, 0.15, 0.15], dragon: 'SCARLET DRAGON', warrior: 'LU BU' },
  { minWave: 9, name: 'Midnight Jazz Club', subtitle: 'Paramount Ballroom — Silk, Smoke & Sapphire', tint: [0.35, 0.11, 0.53], dragon: 'SAPPHIRE DRAGON', warrior: 'LIANG ZHAO' },
  { minWave: 12, name: 'Shang Mythos', subtitle: 'Oracle Flames & Nine-Tailed Spirits', tint: [0.75, 0.07, 0.24], dragon: 'OBSIDIAN DRAGON', warrior: 'YANG JIAN' },
  { minWave: 15, name: 'Nine Heavens Noir', subtitle: 'Immortal Court — Overdrive Skyfire', tint: [0.86, 0.15, 0.47], dragon: 'IMPERIAL DRAGON', warrior: 'GUAN YU' },
];

/** One person from the art book (docs/art/cast.json), as written to cast-data.json by `npm run cast`. */
export interface CastCharacter {
  id: string; group: 'champion' | 'muse' | 'syndicate'; slot: number;
  name: string; nativeName: string; gender: string;
  role: string; epithet: string;
  age: number; heritage: string; stratum: string; occupation: string;
  dynasty: number; case: string; bio: string; motivation: string;
  palette: string[];
  /** Web paths (relative to the site base) of the art that exists; a missing key means placeholder. */
  art: { portrait?: string };
}

const ALL = castData.characters as CastCharacter[];
const group = (g: CastCharacter['group']) => ALL.filter((c) => c.group === g).sort((a, b) => a.slot - b.slot);

/** Squadron captains: one leads each volley (the sim's heroine index). */
export const CHAMPIONS = group('champion');
/** Gala muses: revealed on the backglass as blocks fall (the sim's princess index). */
export const MUSES = group('muse');
/** Iron Lotus lieutenants (Phase 7). */
export const SYNDICATE = group('syndicate');
export const CAST_WORLD = castData.world as { title: string; logline: string };

/** Block material ladder by max HP (legacy palette, re-imagined as precious materials). */
export function blockMaterial(maxHp: number, special: string | null, armored = false) {
  if (special === 'bomb_keg') return { name: 'lacquer', color: '#1a1210', metal: 0.0, rough: 0.24 };
  if (armored) return { name: 'iron', color: '#3a332d', metal: 1.0, rough: 0.42 };
  if (special === 'bomb_row') return { name: 'lacquer', color: '#ea580c', metal: 0.0, rough: 0.28 };
  if (special === 'bomb_area') return { name: 'lacquer', color: '#dc2626', metal: 0.0, rough: 0.28 };
  if (maxHp <= 3) return { name: 'jade', color: '#0d9488', metal: 0.0, rough: 0.22 };
  if (maxHp <= 8) return { name: 'lapis', color: '#2563eb', metal: 0.0, rough: 0.3 };
  if (maxHp <= 15) return { name: 'amethyst', color: '#9333ea', metal: 0.0, rough: 0.18 };
  if (maxHp <= 25) return { name: 'cinnabar', color: '#db2777', metal: 0.0, rough: 0.32 };
  return { name: 'bronze', color: '#b45309', metal: 1.0, rough: 0.34 };
}

export function hexToLinear(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  const f = (c: number) => { const s = c / 255; return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
  return [f((n >> 16) & 255), f((n >> 8) & 255), f(n & 255)];
}
