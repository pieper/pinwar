// Mahjong tile faces, painted once at startup with Canvas2D (one layer per motif, transparent ground).
// The block tiers map onto suits: jade = bamboo (條), lapis = circles (筒), amethyst = characters (萬),
// cinnabar = plum-blossom flower tile, bronze = green dragon (發); the bombs are the red dragon (中,
// 3x3 blast) and the east wind (東, which sweeps its row).

export const MOTIFS = ['bamboo', 'circles', 'wan', 'plum', 'fa', 'zhong', 'dong', 'white', 'iron', 'bao'] as const;
export type Motif = typeof MOTIFS[number];

const CJK = '"Kaiti SC", "STKaiti", "KaiTi", "BiauKai", "Songti SC", "STSong", "SimSun", "Noto Serif CJK SC", "Noto Sans CJK SC", "PingFang SC", "Hiragino Mincho ProN", serif';
const INK = { red: '#b3122a', green: '#17703a', blue: '#1b4a96', black: '#16120e', gold: '#b8862b' };

/** Motif for a block's material tier / special. */
export function motifFor(material: string, special: string | null, armored = false): number {
  if (special === 'bomb_keg') return MOTIFS.indexOf('bao');
  if (armored) return MOTIFS.indexOf('iron');
  if (special === 'bomb_area') return MOTIFS.indexOf('zhong');
  if (special === 'bomb_row') return MOTIFS.indexOf('dong');
  const m: Record<string, Motif> = { jade: 'bamboo', lapis: 'circles', amethyst: 'wan', cinnabar: 'plum', bronze: 'fa' };
  return MOTIFS.indexOf(m[material] ?? 'white');
}

type G = OffscreenCanvasRenderingContext2D;

function bambooStick(g: G, x: number, y: number, h: number, w: number, col: string) {
  g.fillStyle = col;
  g.beginPath(); g.roundRect(x - w / 2, y - h / 2, w, h, w * 0.45); g.fill();
  g.strokeStyle = 'rgba(0,0,0,0.55)'; g.lineWidth = w * 0.12;
  for (const t of [-0.18, 0.18]) { g.beginPath(); g.moveTo(x - w * 0.5, y + h * t); g.lineTo(x + w * 0.5, y + h * t); g.stroke(); }
  g.strokeStyle = 'rgba(255,255,255,0.35)'; g.lineWidth = w * 0.12;
  g.beginPath(); g.moveTo(x - w * 0.15, y - h * 0.4); g.lineTo(x - w * 0.15, y + h * 0.4); g.stroke();
}

function coin(g: G, x: number, y: number, r: number, outer: string, inner: string) {
  g.fillStyle = outer; g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#efe6d2'; g.beginPath(); g.arc(x, y, r * 0.78, 0, Math.PI * 2); g.fill();
  g.strokeStyle = inner; g.lineWidth = r * 0.12;
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2;
    g.beginPath(); g.arc(x + Math.cos(a) * r * 0.48, y + Math.sin(a) * r * 0.48, r * 0.18, 0, Math.PI * 2); g.stroke();
  }
  g.fillStyle = INK.red; g.beginPath(); g.arc(x, y, r * 0.22, 0, Math.PI * 2); g.fill();
}

function glyph(g: G, ch: string, x: number, y: number, size: number, col: string) {
  g.fillStyle = col;
  g.font = `700 ${size}px ${CJK}`;
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(ch, x, y);
}

function plumFlower(g: G, x: number, y: number, r: number) {
  g.fillStyle = INK.red;
  for (let k = 0; k < 5; k++) {
    const a = (k / 5) * Math.PI * 2 - Math.PI / 2;
    g.beginPath(); g.arc(x + Math.cos(a) * r * 0.55, y + Math.sin(a) * r * 0.55, r * 0.48, 0, Math.PI * 2); g.fill();
  }
  g.fillStyle = INK.gold; g.beginPath(); g.arc(x, y, r * 0.28, 0, Math.PI * 2); g.fill();
}

function drawMotif(g: G, m: Motif, s: number) {
  const c = s / 2;
  switch (m) {
    case 'bamboo': {
      const h = s * 0.3, w = s * 0.1;
      for (const [dx, dy] of [[-0.24, -0.22], [0.24, -0.22], [-0.24, 0.22], [0.24, 0.22]]) bambooStick(g, c + dx * s, c + dy * s, h, w, INK.green);
      bambooStick(g, c, c, h, w, INK.red);
      break;
    }
    case 'circles':
      for (const [dx, dy, col] of [[-0.22, -0.22, INK.blue], [0.22, -0.22, INK.green], [-0.22, 0.22, INK.green], [0.22, 0.22, INK.blue]] as Array<[number, number, string]>) coin(g, c + dx * s, c + dy * s, s * 0.15, col, col);
      coin(g, c, c, s * 0.15, INK.red, INK.green);
      break;
    case 'wan':
      glyph(g, '三', c, s * 0.27, s * 0.34, INK.black);
      glyph(g, '萬', c, s * 0.66, s * 0.46, INK.red);
      break;
    case 'plum': {
      g.strokeStyle = '#4a2a14'; g.lineWidth = s * 0.035; g.lineCap = 'round';
      g.beginPath(); g.moveTo(s * 0.18, s * 0.84); g.quadraticCurveTo(s * 0.42, s * 0.55, s * 0.82, s * 0.2); g.stroke();
      g.lineWidth = s * 0.022;
      g.beginPath(); g.moveTo(s * 0.45, s * 0.53); g.quadraticCurveTo(s * 0.32, s * 0.36, s * 0.3, s * 0.2); g.stroke();
      g.beginPath(); g.moveTo(s * 0.6, s * 0.4); g.quadraticCurveTo(s * 0.72, s * 0.55, s * 0.84, s * 0.6); g.stroke();
      for (const [x, y, r] of [[0.3, 0.22, 0.09], [0.82, 0.2, 0.08], [0.84, 0.6, 0.085], [0.5, 0.5, 0.1], [0.24, 0.72, 0.075]]) plumFlower(g, x * s, y * s, r * s);
      glyph(g, '梅', s * 0.2, s * 0.15, s * 0.16, INK.blue);
      break;
    }
    case 'fa': glyph(g, '發', c, c * 1.04, s * 0.7, INK.green); break;
    case 'zhong': glyph(g, '中', c, c * 1.04, s * 0.74, INK.red); break;
    case 'dong': glyph(g, '東', c, c * 1.04, s * 0.72, INK.blue); break;
    case 'iron': {
      // a vault wall: a gunmetal face (the shader's) bound in bright steel straps, gold rivets
      g.strokeStyle = '#8d8a86'; g.lineWidth = s * 0.08;
      g.strokeRect(s * 0.1, s * 0.1, s * 0.8, s * 0.8);
      g.strokeStyle = 'rgba(255,255,255,0.35)'; g.lineWidth = s * 0.012;
      g.strokeRect(s * 0.075, s * 0.075, s * 0.85, s * 0.85);
      for (const [x, y] of [[0.1, 0.1], [0.9, 0.1], [0.1, 0.9], [0.9, 0.9], [0.1, 0.5], [0.9, 0.5], [0.5, 0.1], [0.5, 0.9]]) {
        g.fillStyle = INK.gold; g.beginPath(); g.arc(x * s, y * s, s * 0.05, 0, Math.PI * 2); g.fill();
        g.fillStyle = 'rgba(255,240,200,0.7)'; g.beginPath(); g.arc(x * s - s * 0.014, y * s - s * 0.014, s * 0.017, 0, Math.PI * 2); g.fill();
      }
      break;
    }
    case 'bao':
      glyph(g, '爆', c, c * 1.04, s * 0.7, INK.red);
      g.strokeStyle = INK.gold; g.lineWidth = s * 0.03;
      g.beginPath(); g.arc(c, c, s * 0.42, 0, Math.PI * 2); g.stroke();
      break;
    case 'white':
      g.strokeStyle = INK.blue; g.lineWidth = s * 0.04;
      g.strokeRect(s * 0.18, s * 0.14, s * 0.64, s * 0.72);
      g.lineWidth = s * 0.015; g.strokeRect(s * 0.25, s * 0.21, s * 0.5, s * 0.58);
      break;
  }
}

/** One canvas per motif (size x size), transparent ground with painted ink. */
export function buildTileMotifs(size = 256): OffscreenCanvas[] {
  return MOTIFS.map((m) => {
    const cv = new OffscreenCanvas(size, size);
    const g = cv.getContext('2d')!;
    drawMotif(g, m, size);
    return cv;
  });
}
