// Chapters: the major levels of a game, when the cast steps forward in a full-size card.
//
// Each new dynasty (waves 3, 6, 9, 12, 15) and, after the last one, every fifth wave (a Syndicate
// offensive) opens a chapter. An Iron Lotus lieutenant arrives first, introduced by the escalation
// they are bringing to the table, then a champion takes command of the squadron to answer them.
// Characters already featured in this game are skipped while others remain.
import { CHAMPIONS, DYNASTIES, SYNDICATE, type CastCharacter } from './cast';

/** What the table looks like now: the facts a chapter card quotes. */
export interface BoardFacts {
  wave: number;
  dynasty: number;
  /** Typical front-rank tile HP this wave, and its scale over the early-era curve. */
  baseHp: number;
  /** Escalation 0 (early eras) .. 1 (the Syndicate at full strength); 0 when escalation is off. */
  ramp: number;
  escalation: boolean;
  blocks: number;
  strongest: number;
  /** Rows between the nearest tile and the line (0 = on it). */
  rowsLeft: number;
  orbs: number;
  score: number;
  shattered: number;
  musesRevealed: number;
  agents: number;
  intel: boolean;
  /** Wave the next iron vault is planned for (escalation only). */
  nextVault: number;
  /** Treasure locked in a vault on the table right now, if any. */
  vaultTreasure: string | null;
}

export interface ChapterPage {
  c: CastCharacter;
  /** "THE IRON LOTUS SENDS" / "TAKES COMMAND OF YOUR SQUADRON". */
  kicker: string;
  /** What this character means for the table right now, most important first. */
  board: string[];
}

export interface Chapter {
  wave: number;
  kind: 'dynasty' | 'offensive';
  kicker: string;
  title: string;
  subtitle: string;
  pages: ChapterPage[];
  /** The champion who takes command (the game makes them the squadron captain). */
  captain: CastCharacter | null;
}

/** First wave of each Syndicate offensive after the last dynasty: 20, 25, 30, ... */
export const OFFENSIVE_FROM = 20;
export const OFFENSIVE_EVERY = 5;
export const isOffensiveWave = (wave: number) => wave >= OFFENSIVE_FROM && (wave - OFFENSIVE_FROM) % OFFENSIVE_EVERY === 0;

const pct = (x: number) => `${Math.round(x * 100)}%`;
/** Mean tile fill of a row over the four wave patterns (sim.planWaveRow), plus the escalation ramp. */
const rowFill = (ramp: number) => Math.min(0.94, 0.654 + 0.16 * ramp);

/**
 * Each lieutenant's scheme, as the escalation it brings to the table (every number is the sim's own:
 * see Sim.planWaveRow and planVault).
 */
const SCHEMES: Record<string, (f: BoardFacts) => string> = {
  'lim-siew-hoon': (f) => `Her tin fortune armours the Syndicate's tiles: ${pct(0.22 + 0.12 * f.ramp)} of them now arrive tough, at 1.65× strength.`,
  'wen-tiehua': (f) => `Her mills never stop: the Syndicate's rows now arrive about ${pct(rowFill(f.ramp))} full${f.escalation ? `, rising toward ${pct(rowFill(1))}` : ''}.`,
  'edmund-varley': (f) => `He has priced every tile: the front rank now carries about ${f.baseHp} HP, and the price rises with every wave.`,
  'luo-bianzhen': (f) => f.vaultTreasure
    ? `His iron vault stands on the table with the ${f.vaultTreasure} locked inside: break its walls to claim it.`
    : f.escalation
      ? `He hides treasure behind iron: the next vault is due around wave ${f.nextVault}. Break its walls to claim what is inside.`
      : 'He wears a thousand faces: watch the rack, where the Syndicate\'s next row stands before it falls.',
  'yuan-tiexin': (f) => f.escalation && f.wave >= 12
    ? `Her iron-hearted elite tiles, at 2.6× strength, now stand in ${pct(0.04 + 0.08 * f.ramp)} of the Syndicate's tiles.`
    : 'Her arsenal never sleeps: every Syndicate tile is forged a little harder than the last.',
  'dolores-vance': (f) => `Her iron squadron presses the advance: ${f.blocks} tiles on the table, the nearest ${f.rowsLeft} ${f.rowsLeft === 1 ? 'row' : 'rows'} from your line.`,
};

function lieutenantBoard(c: CastCharacter, f: BoardFacts): string[] {
  const out = [(SCHEMES[c.id] ?? SCHEMES['dolores-vance'])(f)];
  if (c.id !== 'dolores-vance') out.push(`${f.blocks} Syndicate tiles on the table · strongest ${f.strongest} HP · nearest ${f.rowsLeft} ${f.rowsLeft === 1 ? 'row' : 'rows'} from the line.`);
  const their = c.gender === 'man' ? 'his' : c.gender === 'woman' ? 'her' : 'their';
  if (f.intel && f.agents > 0) out.push(`A defector slipped out of ${their} ranks: ${f.agents === 1 ? 'one agent is' : `${f.agents} agents are`} with you. Tap a tile on the rack to halve its HP before it lands.`);
  return out;
}

function championBoard(c: CastCharacter, f: BoardFacts): string[] {
  const d = DYNASTIES[f.dynasty] ?? DYNASTIES[0];
  return [
    `${c.name} now leads your squadron of ${f.orbs} orbs.`,
    `This era's bombs: the ${titleCase(d.dragon)} cleaves a whole row; ${titleCase(d.warrior)} blasts the 3×3 around them.`,
    `Score ${f.score.toLocaleString()} · ${f.shattered} tiles shattered · ${f.musesRevealed} of 16 muses revealed.`,
  ];
}
const titleCase = (s: string) => s.toLowerCase().replace(/(^|\s)\S/g, (m) => m.toUpperCase());

/**
 * The cast member to feature: the era's own first, then anyone not yet seen, then whoever was
 * featured longest ago (`seen` is kept in the order people were featured, most recent last).
 */
function pick(list: CastCharacter[], dynasty: number | null, seen: Set<string>): CastCharacter {
  const fresh = list.filter((c) => !seen.has(c.id));
  const own = dynasty === null ? [] : fresh.filter((c) => c.dynasty === dynasty);
  if (own[0] ?? fresh[0]) return own[0] ?? fresh[0];
  for (const id of seen) { const c = list.find((x) => x.id === id); if (c) return c; }
  return list[0];
}

/**
 * The chapter that opens at `facts.wave` (a new dynasty, or an offensive: see isOffensiveWave).
 * `seen` holds the ids already featured this game, oldest first; the caller moves the new ones to its end.
 */
export function chapterFor(kind: Chapter['kind'], facts: BoardFacts, seen: Set<string>): Chapter {
  const offensive = kind === 'offensive';
  const n = offensive ? Math.floor((facts.wave - OFFENSIVE_FROM) / OFFENSIVE_EVERY) + 1 : 0;
  const lieutenant = pick(SYNDICATE, offensive ? null : facts.dynasty, seen);
  const champion = pick(CHAMPIONS, offensive ? null : facts.dynasty, seen);
  const d = DYNASTIES[facts.dynasty] ?? DYNASTIES[0];
  return {
    wave: facts.wave,
    kind,
    kicker: offensive ? `WAVE ${facts.wave} · SYNDICATE OFFENSIVE ${roman(n)}` : `WAVE ${facts.wave} · A NEW ERA`,
    title: offensive ? 'The Iron Lotus Advances' : d.name,
    subtitle: offensive ? `${lieutenant.epithet} leads the assault` : d.subtitle,
    pages: [
      { c: lieutenant, kicker: 'THE IRON LOTUS SENDS', board: lieutenantBoard(lieutenant, facts) },
      { c: champion, kicker: 'TAKES COMMAND OF YOUR SQUADRON', board: championBoard(champion, facts) },
    ],
    captain: champion,
  };
}

function roman(n: number): string {
  const r: Array<[number, string]> = [[10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];
  let s = '';
  for (const [v, t] of r) while (n >= v) { s += t; n -= v; }
  return s;
}
