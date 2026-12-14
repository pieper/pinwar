// Backglass art, painted into a canvas and uploaded as the backbox light-box texture.
//
// Layout (logical 1024 x 496, painted at `scale` for sharpness):
//   left   the squadron captain (champion) leading this volley
//   right  the muse most recently revealed
//   centre title, dynasty, the dynasty's dragon (row bomb) and warrior (area bomb) emblems,
//          and the gallery of all 16 muses, lit as they are revealed
// Portraits come from public/cast/<id>/portrait.webp (made by `npm run cast`); a character without
// art gets a neon silhouette in their palette colour. Announce highlights are drawn by the panel
// shader over SLOT_RECTS, so they pulse without repainting this canvas.
import { CHAMPIONS, DYNASTIES, MUSES, type CastCharacter } from '../content/cast';

export type BackglassSlot = 'dragon' | 'warrior' | 'maiden' | 'sage';
export interface BackglassState { dynasty: number; princess: number; heroine: number; musesRevealed: number }

export const BG_W = 1024, BG_H = 496;
const DECO = 'Futura, "Avenir Next Condensed", "Gill Sans", "Helvetica Neue", sans-serif';
const SERIF = 'Didot, "Bodoni 72", "Big Caslon", Georgia, serif';
const NATIVE = '"Songti SC", "Kaiti SC", "PingFang SC", "Hiragino Mincho ProN", "Noto Serif", Georgia, serif';

const PW = 236, PH = 314, PX = 30, PY = 40;
const CX = BG_W / 2, EY = 262, ER = 36, EDX = 84;
/** Frame rectangles [x, y, w, h] in logical units, for the shader highlight. */
export const SLOT_RECTS: Record<BackglassSlot, [number, number, number, number]> = {
  sage: [PX, PY, PW, PH],
  maiden: [BG_W - PX - PW, PY, PW, PH],
  dragon: [CX - EDX - ER, EY - ER, 2 * ER, 2 * ER],
  warrior: [CX + EDX - ER, EY - ER, 2 * ER, 2 * ER],
};
export const SLOT_NEON: Record<BackglassSlot, string> = { dragon: '#ff5a3c', warrior: '#ffc55a', maiden: '#ff6fb1', sage: '#5fe6ff' };

// ------------------------------------------------------------------ portraits
const portraits = new Map<string, ImageBitmap | null>();

/** Start fetching every portrait that exists; `onReady` runs as each arrives (repaint then). */
export function loadPortraits(onReady: () => void) {
  for (const c of [...CHAMPIONS, ...MUSES]) {
    const path = c.art.portrait;
    if (!path || portraits.has(c.id)) continue;
    portraits.set(c.id, null);
    fetch(import.meta.env.BASE_URL + path)
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(`${r.status} ${path}`))))
      .then((b) => createImageBitmap(b))
      .then((bmp) => { portraits.set(c.id, bmp); onReady(); })
      .catch((e) => console.warn('portrait', c.id, e));
  }
}
export const portraitsLoaded = () => [...portraits.values()].filter(Boolean).length;

// ------------------------------------------------------------------ colour helpers
function hexRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
/** The most saturated palette colour, lifted to neon brightness. */
function neonOf(c: CastCharacter): string {
  let best = c.palette[0] ?? '#d4a24c', bestS = -1;
  for (const h of c.palette) {
    const [r, g, b] = hexRgb(h);
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    const s = (mx - mn) * (0.4 + mx / 255);
    if (s > bestS) { bestS = s; best = h; }
  }
  let [r, g, b] = hexRgb(best);
  const k = 235 / Math.max(r, g, b, 1);
  r = Math.min(255, r * k + 30); g = Math.min(255, g * k + 30); b = Math.min(255, b * k + 30);
  return `rgb(${r | 0},${g | 0},${b | 0})`;
}
const initials = (name: string) => name.replace(/["“”].*?["“”]/g, '').replace(/^(Dr\.|Inspector)\s+/, '').split(/\s+/).filter(Boolean).map((w) => w[0]).slice(0, 2).join('').toUpperCase();

// ------------------------------------------------------------------ drawing
let S = 1; // current paint scale (shadowBlur ignores the canvas transform)

type Shape = 'dragon' | 'warrior' | 'woman' | 'man';
function silhouette(g: CanvasRenderingContext2D, kind: Shape, x: number, y: number, w: number, h: number, rim: string) {
  g.save();
  g.translate(x + w / 2, y + h);
  const s = h / 220;
  g.scale(s, s);
  g.beginPath();
  if (kind === 'woman') {
    // chignon, long neck, high qipao collar, bare shoulder line
    g.arc(0, -168, 26, 0, Math.PI * 2);
    g.moveTo(14, -186); g.arc(20, -190, 15, 0, Math.PI * 2);
    g.moveTo(-9, -146); g.lineTo(-10, -118); g.lineTo(-62, -96); g.quadraticCurveTo(-80, -40, -70, 0);
    g.lineTo(70, 0); g.quadraticCurveTo(80, -40, 62, -96); g.lineTo(10, -118); g.lineTo(9, -146); g.closePath();
  } else if (kind === 'man') {
    // fedora, squared shoulders, peaked lapels
    g.ellipse(0, -176, 46, 9, 0, 0, Math.PI * 2);
    g.moveTo(-27, -178); g.quadraticCurveTo(-26, -212, 0, -208); g.quadraticCurveTo(26, -212, 27, -178); g.closePath();
    g.moveTo(24, -150); g.arc(0, -150, 24, 0, Math.PI * 2);
    g.moveTo(-12, -126); g.lineTo(-84, -106); g.quadraticCurveTo(-98, -60, -90, 0);
    g.lineTo(90, 0); g.quadraticCurveTo(98, -60, 84, -106); g.lineTo(12, -126); g.closePath();
  } else if (kind === 'warrior') {
    // helmet with plume, pauldrons, spear
    g.moveTo(-26, -150); g.quadraticCurveTo(0, -205, 26, -150); g.lineTo(22, -128); g.lineTo(-22, -128); g.closePath();
    g.moveTo(0, -196); g.quadraticCurveTo(30, -230, 48, -206); g.quadraticCurveTo(26, -214, 4, -190);
    g.moveTo(-14, -128); g.lineTo(-86, -104); g.lineTo(-92, 0); g.lineTo(92, 0); g.lineTo(86, -104); g.lineTo(14, -128); g.closePath();
    g.moveTo(96, 0); g.lineTo(104, -215); g.lineTo(110, -215); g.lineTo(102, 0); g.closePath();
  } else {
    // coiled dragon: S-curve body with dorsal spikes
    g.moveTo(-90, 0);
    g.bezierCurveTo(-110, -90, 60, -60, 40, -130);
    g.bezierCurveTo(25, -180, -60, -170, -30, -215);
    g.lineTo(-10, -205);
    g.bezierCurveTo(-40, -160, 50, -175, 60, -125);
    g.bezierCurveTo(80, -50, -80, -80, -60, 0);
    g.closePath();
    for (let i = 0; i < 9; i++) {
      const t = i / 8;
      const px = -80 + t * 120 + Math.sin(t * 6) * 20, py = -20 - t * 180;
      g.moveTo(px, py); g.lineTo(px - 14, py - 16); g.lineTo(px + 6, py - 6);
    }
  }
  g.shadowColor = rim; g.shadowBlur = 18 * S;
  g.fillStyle = '#050104';
  g.fill();
  g.shadowBlur = 0;
  g.lineWidth = 2.2; g.strokeStyle = rim; g.globalAlpha = 0.85; g.stroke();
  g.restore();
}

/** Stepped art-deco gilt frame. */
function gilt(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) {
  g.save();
  g.strokeStyle = '#d4a24c'; g.lineWidth = 3;
  g.strokeRect(x + 1.5, y + 1.5, w - 3, h - 3);
  g.strokeStyle = 'rgba(244,214,150,0.7)'; g.lineWidth = 1;
  g.strokeRect(x + 6.5, y + 6.5, w - 13, h - 13);
  // stepped corner blocks
  g.fillStyle = '#d4a24c';
  for (const [cx, cy, sx, sy] of [[x, y, 1, 1], [x + w, y, -1, 1], [x, y + h, 1, -1], [x + w, y + h, -1, -1]]) {
    g.fillRect(cx, cy, sx * 16, sy * 4); g.fillRect(cx, cy, sx * 4, sy * 16);
    g.fillRect(cx + sx * 8, cy + sy * 8, sx * 5, sy * 5);
  }
  g.restore();
}

function letterspaced(g: CanvasRenderingContext2D, text: string, x: number, y: number, track: number) {
  // canvas letterSpacing is widely supported now; fall back to plain text where it isn't
  const anyG = g as any;
  if ('letterSpacing' in anyG) { anyG.letterSpacing = `${track}px`; g.fillText(text, x + track / 2, y); anyG.letterSpacing = '0px'; }
  else g.fillText(text, x, y);
}

function portraitFrame(g: CanvasRenderingContext2D, slot: BackglassSlot, c: CastCharacter, label: string) {
  const [x, y, w, h] = SLOT_RECTS[slot];
  const neon = SLOT_NEON[slot];
  g.fillStyle = '#060205'; g.fillRect(x, y, w, h);
  const ix = x + 8, iy = y + 8, iw = w - 16, ih = h - 16;
  g.save();
  g.beginPath(); g.rect(ix, iy, iw, ih); g.clip();
  const img = portraits.get(c.id);
  if (img) {
    // cover-fit, anchored a little above centre where the faces sit
    const s = Math.max(iw / img.width, ih / img.height);
    const dw = img.width * s, dh = img.height * s;
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, ix + (iw - dw) / 2, iy + (ih - dh) * 0.4, dw, dh);
  } else {
    // Not painted yet: a noir stand-in in the art bible's rig, warm key through venetian blinds,
    // a glow of the character's own colour behind them, and a neon rim on the silhouette.
    const rim = neonOf(c);
    g.fillStyle = '#0a0306'; g.fillRect(ix, iy, iw, ih);
    const glow = g.createRadialGradient(ix + iw * 0.5, iy + ih * 0.42, 4, ix + iw * 0.5, iy + ih * 0.5, ih * 0.62);
    glow.addColorStop(0, rim.replace('rgb', 'rgba').replace(')', ',0.30)')); glow.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = glow; g.fillRect(ix, iy, iw, ih);
    g.save();
    g.translate(ix + iw * 0.5, iy + ih * 0.4); g.rotate(-0.42);
    for (let k = -9; k <= 9; k++) {
      g.fillStyle = `rgba(255,180,107,${0.05 + 0.03 * Math.cos(k * 0.7)})`;
      g.fillRect(-iw, k * 19, iw * 2, 8);
    }
    g.restore();
    if (c.nativeName) {
      g.save();
      g.fillStyle = 'rgba(255,220,160,0.07)'; g.textAlign = 'center';
      g.font = `700 60px ${NATIVE}`;
      g.fillText(c.nativeName, ix + iw / 2, iy + ih * 0.26, iw - 10);
      g.restore();
    }
    silhouette(g, c.gender === 'man' ? 'man' : 'woman', ix + 20, iy + 40, iw - 40, ih - 40, rim);
  }
  // vignette so the frame and plaque read over any image
  const vg = g.createLinearGradient(0, iy, 0, iy + ih);
  vg.addColorStop(0, 'rgba(0,0,0,0.5)'); vg.addColorStop(0.12, 'rgba(0,0,0,0)');
  vg.addColorStop(0.82, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(0,0,0,0.45)');
  g.fillStyle = vg; g.fillRect(ix, iy, iw, ih);
  g.restore();
  gilt(g, x, y, w, h);

  // label plaque straddling the top edge
  g.font = `600 10.5px ${DECO}`;
  const lw = g.measureText(label).width + label.length * 1.6 + 22;
  g.fillStyle = '#0b0306'; g.fillRect(x + w / 2 - lw / 2, y - 8, lw, 17);
  g.strokeStyle = '#d4a24c'; g.lineWidth = 1.2; g.strokeRect(x + w / 2 - lw / 2 + 0.5, y - 7.5, lw - 1, 16);
  g.fillStyle = neon; g.textAlign = 'center';
  letterspaced(g, label, x + w / 2, y + 4.5, 1.6);

  // name plate
  const ny = y + h + 27;
  g.textAlign = 'center';
  g.fillStyle = '#f6dca0';
  g.font = `700 20px ${DECO}`;
  g.fillText(c.name.toUpperCase(), x + w / 2, ny, w + 20);
  let ly = ny + 18;
  if (c.nativeName) {
    g.fillStyle = 'rgba(246,220,160,0.7)'; g.font = `500 13px ${NATIVE}`;
    g.fillText(c.nativeName, x + w / 2, ly, w);
    ly += 17;
  }
  g.fillStyle = 'rgba(255,232,190,0.85)'; g.font = `italic 13px ${SERIF}`;
  g.fillText(c.epithet, x + w / 2, ly, w + 16);
  ly += 17;
  g.fillStyle = neon; g.font = `600 10.5px ${DECO}`;
  letterspaced(g, c.role.toUpperCase(), x + w / 2, ly, 1.8);
}

function emblem(g: CanvasRenderingContext2D, slot: 'dragon' | 'warrior', title: string, caption: string) {
  const [x, y, w] = SLOT_RECTS[slot];
  const cx = x + w / 2, cy = y + w / 2, r = w / 2;
  const neon = SLOT_NEON[slot];
  g.save();
  const bg = g.createRadialGradient(cx, cy - r * 0.3, 2, cx, cy, r);
  bg.addColorStop(0, '#2a0812'); bg.addColorStop(1, '#070104');
  g.fillStyle = bg; g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.fill();
  g.beginPath(); g.arc(cx, cy, r - 1, 0, Math.PI * 2); g.clip();
  silhouette(g, slot, cx - r * 0.55, cy - r * 0.62, r * 1.1, r * 1.32, neon);
  g.restore();
  g.strokeStyle = '#d4a24c'; g.lineWidth = 2.5; g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.stroke();
  g.strokeStyle = 'rgba(244,214,150,0.6)'; g.lineWidth = 1; g.beginPath(); g.arc(cx, cy, r - 5, 0, Math.PI * 2); g.stroke();
  g.textAlign = 'center';
  g.fillStyle = '#f4dca0'; g.font = `700 12px ${DECO}`;
  g.fillText(title, cx, cy + r + 17, 150);
  g.fillStyle = neon; g.font = `600 9.5px ${DECO}`;
  letterspaced(g, caption, cx, cy + r + 30, 1.4);
}

function museGallery(g: CanvasRenderingContext2D, revealed: number, current: number) {
  const n = MUSES.length, perRow = 8, r = 15, dx = 38, y0 = 384, dy = 38;
  g.textAlign = 'center';
  g.fillStyle = 'rgba(255,225,170,0.8)'; g.font = `600 10.5px ${DECO}`;
  letterspaced(g, `MUSES OF THE GALA  ·  ${Math.min(revealed, n)} / ${n}`, CX, y0 - 25, 1.8);
  for (let i = 0; i < n; i++) {
    const cx = CX + ((i % perRow) - (perRow - 1) / 2) * dx, cy = y0 + Math.floor(i / perRow) * dy;
    const c = MUSES[i];
    const shown = i < revealed;
    g.save();
    g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.clip();
    if (shown) {
      const img = portraits.get(c.id);
      if (img) {
        // a square around the face: upper middle of the 3:4 portrait
        const side = img.width * 0.5;
        g.drawImage(img, img.width * 0.25, img.height * 0.14, side, side, cx - r, cy - r, 2 * r, 2 * r);
      } else {
        const [pr, pg, pb] = hexRgb(c.palette[0] ?? '#3a0a14');
        const bg = g.createRadialGradient(cx, cy - 5, 1, cx, cy, r);
        bg.addColorStop(0, `rgb(${Math.min(255, pr + 40)},${Math.min(255, pg + 40)},${Math.min(255, pb + 40)})`); bg.addColorStop(1, '#0a0206');
        g.fillStyle = bg; g.fillRect(cx - r, cy - r, 2 * r, 2 * r);
        g.fillStyle = neonOf(c); g.font = `700 11px ${DECO}`;
        g.fillText(initials(c.name), cx, cy + 4);
      }
    } else {
      g.fillStyle = '#0a0307'; g.fillRect(cx - r, cy - r, 2 * r, 2 * r);
      g.fillStyle = 'rgba(212,162,76,0.35)'; g.font = `600 12px ${SERIF}`;
      g.fillText('?', cx, cy + 4.5);
    }
    g.restore();
    const isCur = shown && i === current;
    g.strokeStyle = isCur ? '#ffe39a' : shown ? '#d4a24c' : 'rgba(212,162,76,0.35)';
    g.lineWidth = isCur ? 2.6 : 1.4;
    if (isCur) { g.shadowColor = '#ffb85a'; g.shadowBlur = 10 * S; }
    g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.stroke();
    g.shadowBlur = 0;
  }
}

export function paintBackglass(canvas: HTMLCanvasElement | OffscreenCanvas, st: BackglassState, scale = 2) {
  S = scale;
  canvas.width = Math.round(BG_W * scale); canvas.height = Math.round(BG_H * scale);
  const g = canvas.getContext('2d') as CanvasRenderingContext2D;
  g.setTransform(scale, 0, 0, scale, 0, 0);
  const dyn = DYNASTIES[st.dynasty] ?? DYNASTIES[0];
  const [tr, tg, tb] = dyn.tint.map((v) => Math.round(v * 255));

  // background: lacquer + art-deco sunburst rising behind the title
  const bg = g.createRadialGradient(CX, BG_H * 1.05, 20, CX, BG_H * 0.9, BG_W * 0.75);
  bg.addColorStop(0, `rgb(${tr},${tg},${tb})`); bg.addColorStop(0.45, '#2a050f'); bg.addColorStop(1, '#070105');
  g.fillStyle = bg; g.fillRect(0, 0, BG_W, BG_H);
  g.save();
  g.translate(CX, BG_H * 1.02);
  for (let i = -16; i <= 16; i++) {
    const a = (i / 16) * 1.35 - Math.PI / 2;
    g.beginPath(); g.moveTo(0, 0); g.lineTo(Math.cos(a - 0.025) * 900, Math.sin(a - 0.025) * 900); g.lineTo(Math.cos(a + 0.025) * 900, Math.sin(a + 0.025) * 900); g.closePath();
    g.fillStyle = i % 2 ? 'rgba(255,200,110,0.06)' : 'rgba(255,200,110,0.025)'; g.fill();
  }
  for (const r of [150, 230, 320]) { g.beginPath(); g.arc(0, 0, r, Math.PI, 2 * Math.PI); g.strokeStyle = 'rgba(230,180,90,0.25)'; g.lineWidth = 2; g.stroke(); }
  g.restore();

  // the captain and the muse
  const captain = CHAMPIONS[st.heroine % CHAMPIONS.length];
  const muse = MUSES[st.princess % MUSES.length];
  portraitFrame(g, 'sage', captain, 'SQUADRON CAPTAIN');
  portraitFrame(g, 'maiden', muse, 'MUSE OF THE GALA');

  // title block
  g.textAlign = 'center';
  g.shadowColor = '#ff9a3c'; g.shadowBlur = 24 * S;
  g.fillStyle = '#ffd98a';
  g.font = `900 84px ${SERIF}`;
  g.fillText('PINWAR', CX, 104, 440);
  g.shadowBlur = 0;
  g.fillStyle = 'rgba(255,225,170,0.78)'; g.font = `600 11px ${DECO}`;
  letterspaced(g, 'THE PARAGON GALA', CX, 128, 4);
  g.strokeStyle = '#d4a24c'; g.lineWidth = 1.6;
  g.beginPath(); g.moveTo(CX - 150, 144); g.lineTo(CX + 150, 144); g.stroke();
  for (const sx of [-1, 1]) { g.beginPath(); g.moveTo(CX + sx * 158, 144); g.lineTo(CX + sx * 168, 139); g.lineTo(CX + sx * 178, 144); g.lineTo(CX + sx * 168, 149); g.closePath(); g.fillStyle = '#d4a24c'; g.fill(); }
  g.fillStyle = '#f6c56b'; g.font = `700 21px ${DECO}`;
  g.fillText(dyn.name.toUpperCase(), CX, 175, 430);
  g.fillStyle = 'rgba(255,225,170,0.72)'; g.font = `500 13px ${DECO}`;
  g.fillText(dyn.subtitle, CX, 195, 430);

  emblem(g, 'dragon', dyn.dragon, 'ROW CLEAVE');
  emblem(g, 'warrior', dyn.warrior, '3×3 NOVA');
  museGallery(g, st.musesRevealed, st.princess % MUSES.length);

  // outer border
  g.strokeStyle = '#d4a24c'; g.lineWidth = 6; g.strokeRect(6, 6, BG_W - 12, BG_H - 12);
  g.lineWidth = 1.5; g.strokeRect(16, 16, BG_W - 32, BG_H - 32);
  return canvas;
}
