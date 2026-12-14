// Procedural inlay artwork for the playfield, drawn once at startup with Canvas2D.
//
// The table is a black-lacquer mahjong-box lid: two mother-of-pearl dragons chasing the flaming
// pearl (二龍戲珠) among ruyi clouds, a thunder-key fret border (回紋), and sea-and-cliff waves
// (海水江崖) along the launch rail. Pearl plates get gold cloisonné wire outlines and engraved detail.
//
// Output: an RGB mask image (A = 255): R = mother-of-pearl, G = gold (leaf + wire), B = engraved line.
// All drawing is in board units (x 0..440 right, y 0..590 toward the player).

type G = OffscreenCanvasRenderingContext2D;
type P = [number, number];
interface Layers { mop: G; gold: G; eng: G }

export const INLAY_RECT = { x0: -30, y0: -20, w: 500, h: 640 };

const add = (a: P, b: P): P => [a[0] + b[0], a[1] + b[1]];
const sub = (a: P, b: P): P => [a[0] - b[0], a[1] - b[1]];
const mul = (a: P, k: number): P => [a[0] * k, a[1] * k];
const len = (a: P) => Math.hypot(a[0], a[1]);
const norm = (a: P): P => { const l = len(a) || 1; return [a[0] / l, a[1] / l]; };
const perp = (a: P): P => [a[1], -a[0]]; // rotate -90°: with y down this is the "up" side of a rightward vector
const rot = (a: P, r: number): P => [a[0] * Math.cos(r) - a[1] * Math.sin(r), a[0] * Math.sin(r) + a[1] * Math.cos(r)];

/** Uniform Catmull-Rom through the points, resampled to (about) one sample per `step` units of arc length. */
function spline(pts: P[], step: number): P[] {
  const dense: P[] = [];
  const at = (i: number) => pts[Math.max(0, Math.min(pts.length - 1, i))];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = at(i - 1), p1 = at(i), p2 = at(i + 1), p3 = at(i + 2);
    for (let k = 0; k < 24; k++) {
      const t = k / 24, t2 = t * t, t3 = t2 * t;
      dense.push([
        0.5 * (2 * p1[0] + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
        0.5 * (2 * p1[1] + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3),
      ]);
    }
  }
  dense.push(pts[pts.length - 1]);
  const out: P[] = [dense[0]];
  let acc = 0;
  for (let i = 1; i < dense.length; i++) {
    acc += len(sub(dense[i], dense[i - 1]));
    if (acc >= step) { out.push(dense[i]); acc = 0; }
  }
  return out;
}

function poly(g: G, pts: P[], close = true) {
  g.beginPath();
  g.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
  if (close) g.closePath();
}

/** Smooth closed/open curve through points (quadratic midpoints). */
function smooth(g: G, pts: P[], close = true) {
  g.beginPath();
  const n = pts.length;
  if (close) {
    const m0 = mul(add(pts[n - 1], pts[0]), 0.5);
    g.moveTo(m0[0], m0[1]);
    for (let i = 0; i < n; i++) {
      const p = pts[i], q = pts[(i + 1) % n], m = mul(add(p, q), 0.5);
      g.quadraticCurveTo(p[0], p[1], m[0], m[1]);
    }
    g.closePath();
  } else {
    g.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < n - 1; i++) {
      const m = mul(add(pts[i], pts[i + 1]), 0.5);
      g.quadraticCurveTo(pts[i][0], pts[i][1], m[0], m[1]);
    }
    g.lineTo(pts[n - 1][0], pts[n - 1][1]);
  }
}

/** Fill a stroke along a smooth path whose width goes from w0 to w1 (with a round start cap). */
function taper(g: G, pts: P[], w0: number, w1: number, profile = (t: number) => t) {
  const sp = spline(pts, 0.4);
  const n = sp.length;
  if (n < 2) return;
  const L: P[] = [], Rr: P[] = [];
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const d = norm(sub(sp[Math.min(n - 1, i + 1)], sp[Math.max(0, i - 1)]));
    const w = (w0 + (w1 - w0) * profile(t)) / 2;
    const q: P = [-d[1] * w, d[0] * w];
    L.push(add(sp[i], q)); Rr.push(sub(sp[i], q));
  }
  poly(g, L.concat(Rr.reverse())); g.fill();
  g.beginPath(); g.arc(sp[0][0], sp[0][1], w0 / 2, 0, Math.PI * 2); g.fill();
}

function spiral(g: G, c: P, r: number, turns: number, start = 0, dir = 1) {
  g.beginPath();
  const n = Math.ceil(turns * 40);
  for (let i = 0; i <= n; i++) {
    const t = i / n, a = start + dir * t * turns * Math.PI * 2, rr = r * (1 - t * 0.85);
    const p: P = [c[0] + Math.cos(a) * rr, c[1] + Math.sin(a) * rr];
    if (i === 0) g.moveTo(p[0], p[1]); else g.lineTo(p[0], p[1]);
  }
  g.stroke();
}

// ------------------------------------------------------------------------------------ border
/** A running thunder-key (回紋) band in a local frame: a = along, b = across (unit vectors). */
function fretBand(L: Layers, o: P, a: P, b: P, length: number, w: number) {
  const g = L.gold;
  g.save();
  g.transform(a[0], a[1], b[0], b[1], o[0], o[1]);
  g.lineWidth = 0.75;
  g.beginPath(); g.moveTo(0, 0); g.lineTo(length, 0); g.moveTo(0, w); g.lineTo(length, w); g.stroke();
  const n = Math.max(1, Math.round(length / w));
  const p = length / n;
  g.lineWidth = w * 0.1;
  g.lineCap = 'square';
  // baseline near the inner edge, a squared spiral rising from it in every cell
  g.beginPath(); g.moveTo(0, w * 0.8); g.lineTo(length, w * 0.8); g.stroke();
  for (let i = 0; i < n; i++) {
    const x = i * p;
    const s: P[] = [[0.12, 0.8], [0.12, 0.2], [0.86, 0.2], [0.86, 0.64], [0.34, 0.64], [0.34, 0.38], [0.66, 0.38]];
    g.beginPath();
    s.forEach(([u, v], k) => { const X = x + u * p, Y = v * w; if (k === 0) g.moveTo(X, Y); else g.lineTo(X, Y); });
    g.stroke();
  }
  g.restore();
}

function cornerKnot(L: Layers, c: P, w: number) {
  const g = L.gold;
  g.lineWidth = w * 0.1;
  for (const k of [0.42, 0.26, 0.1]) g.strokeRect(c[0] - w * k, c[1] - w * k, w * 2 * k, w * 2 * k);
}

/** Ruyi (如意) head: three lobes and a point, gold with engraved curls. */
function ruyi(L: Layers, c: P, s: number, r: number) {
  const tr = (p: P): P => add(c, rot(mul(p, s), r));
  const lobes: Array<[P, number]> = [[[0, -0.42], 0.42], [[-0.46, 0.02], 0.36], [[0.46, 0.02], 0.36]];
  for (const [p, rr] of lobes) {
    const q = tr(p);
    L.gold.beginPath(); L.gold.arc(q[0], q[1], rr * s, 0, Math.PI * 2); L.gold.fill();
  }
  poly(L.gold, [tr([-0.6, 0.2]), tr([0.6, 0.2]), tr([0, 0.95])]); L.gold.fill();
  L.eng.lineWidth = s * 0.07;
  for (const [p, rr] of lobes) spiral(L.eng, tr(p), rr * s * 0.75, 1.3, r + 1.2);
}

// ------------------------------------------------------------------------------------ clouds
/** Auspicious cloud (祥雲): spiral heads and a trailing tail, pearl with engraved curls. */
function cloud(L: Layers, c: P, s: number, flip = 1, r = 0) {
  const tr = (p: P): P => add(c, rot([p[0] * s * flip, p[1] * s], r));
  const heads: Array<[P, number]> = [[[0, 0], 1], [[1.35, 0.35], 0.72], [[-1.25, 0.4], 0.66], [[0.55, -0.75], 0.5]];
  for (const [p, rr] of heads) {
    const q = tr(p);
    L.mop.beginPath(); L.mop.arc(q[0], q[1], rr * s, 0, Math.PI * 2); L.mop.fill();
  }
  // tail
  smooth(L.mop, [tr([-1.2, 0.0]), tr([-2.6, 0.55]), tr([-4.2, 1.35]), tr([-2.4, 1.0]), tr([-0.8, 1.05]), tr([0.6, 0.9])]);
  L.mop.fill();
  L.eng.lineWidth = Math.max(0.35, s * 0.075);
  for (const [p, rr] of heads) spiral(L.eng, tr(p), rr * s * 0.78, 1.6, r + (flip > 0 ? 0.5 : 2.6), flip);
  smooth(L.eng, [tr([-1.0, 0.75]), tr([-2.4, 0.85]), tr([-3.6, 1.2])], false); L.eng.stroke();
}

// ------------------------------------------------------------------------------------ dragon
function dragon(L: Layers, ctrl: P[], R: number) {
  const sp = spline(ctrl, 1);
  const n = sp.length;
  const tan: P[] = sp.map((_, i) => norm(sub(sp[Math.min(n - 1, i + 1)], sp[Math.max(0, i - 1)])));
  // dorsal side = "up" of the forward (head-ward) direction
  const nrm: P[] = tan.map((t) => perp(mul(t, -1)));
  const total = n - 1;
  const rad = (i: number) => {
    const s = i / total;
    if (s < 0.06) return R * (0.82 + 0.18 * (s / 0.06));
    if (s < 0.3) return R;
    return Math.max(1.0, R * (1 - 0.92 * Math.pow((s - 0.3) / 0.7, 1.15)));
  };
  const at = (i: number, o: number): P => add(sp[i], mul(nrm[i], o * rad(i)));

  // dorsal fins (gold flames along the back), drawn first so the body sits over their roots
  const gold = L.gold;
  for (let i = Math.round(total * 0.04); i < total * 0.93; i += 6) {
    const r = rad(i);
    const j = Math.min(total, i + 5);
    const base0 = at(i, 0.7), base1 = at(j, 0.7);
    const tip = add(at(Math.min(total, i + 7), 0.7), mul(nrm[i], r * 0.95 + 1.2));
    smooth(gold, [base0, add(mul(add(base0, tip), 0.5), mul(nrm[i], r * 0.15)), tip, mul(add(tip, base1), 0.5), base1]);
    gold.fill();
  }
  // legs (behind the body): front pair and hind pair
  for (const [s, side, sweep] of [[0.1, -1, 0.5], [0.16, 1, 0.9], [0.47, -1, -0.4], [0.53, 1, -0.1]] as Array<[number, number, number]>) {
    leg(L, sp, nrm, tan, Math.round(s * total), side, R, sweep);
  }

  // body
  const left: P[] = [], right: P[] = [];
  for (let i = 0; i < n; i++) { left.push(at(i, 1)); right.push(at(i, -1)); }
  poly(L.mop, left.concat(right.reverse())); L.mop.fill();

  // belly scutes: a gold band along the underside with engraved plates
  const bellyA: P[] = [], bellyB: P[] = [];
  const b0 = Math.round(total * 0.03), b1 = Math.round(total * 0.9);
  for (let i = b0; i <= b1; i++) { bellyA.push(at(i, -0.98)); bellyB.push(at(i, -0.42)); }
  poly(gold, bellyA.concat(bellyB.reverse())); gold.fill();
  const eng = L.eng;
  eng.lineWidth = 0.45;
  for (let i = b0 + 2; i <= b1; i += 3) { poly(eng, [at(i, -0.95), at(i + 1, -0.45)], false); eng.stroke(); }

  // scales: rows of overlapping arcs opening toward the head
  eng.lineWidth = 0.4;
  let row = 0;
  for (let i = Math.round(total * 0.05); i < total * 0.97; i += 4, row++) {
    const r = rad(i);
    const sc = Math.max(0.7, r * 0.27);
    const ang = Math.atan2(-tan[i][1], -tan[i][0]); // toward the tail
    for (let o = -0.28 + (row % 2) * 0.24; o < 0.85; o += 0.48) {
      const c = at(i, o);
      eng.beginPath(); eng.arc(c[0], c[1], sc, ang - 1.25, ang + 1.25); eng.stroke();
    }
  }
  // spine line and body outline
  eng.lineWidth = 0.55;
  poly(eng, sp.slice(Math.round(total * 0.04), Math.round(total * 0.97)).map((_, k) => at(k + Math.round(total * 0.04), 0.62)), false); eng.stroke();
  // tail flame
  const tl = sp[total], tt = tan[total];
  for (const r of [-0.6, 0, 0.6]) {
    const tip = add(tl, mul(rot(mul(tt, -1), r), R * 1.6));
    smooth(gold, [add(tl, mul(nrm[total], 1.2)), add(mul(add(tl, tip), 0.5), mul(rot(nrm[total], r), R * 0.4)), tip, add(tl, mul(nrm[total], -1.2))]);
    gold.fill();
  }

  head(L, add(sp[0], mul(tan[0], R * 0.3)), mul(tan[0], -1), nrm[0], R * 1.3);
}

function leg(L: Layers, sp: P[], nrm: P[], tan: P[], i: number, side: number, R: number, sweep: number) {
  const base = add(sp[i], mul(nrm[i], side * R * 0.3));
  const fwd = mul(tan[i], -1);
  const out = mul(nrm[i], side);
  const elbow = add(base, add(mul(out, R * 1.9), mul(fwd, R * sweep)));
  const foot = add(elbow, add(mul(fwd, R * 1.3), mul(out, R * 0.35)));
  const g = L.mop;
  const knee = add(mul(add(base, elbow), 0.5), mul(fwd, -R * 0.35));
  taper(g, [base, knee, elbow], R * 1.0, R * 0.55, (t) => t * t);
  taper(g, [elbow, add(mul(add(elbow, foot), 0.5), mul(out, R * 0.15)), foot], R * 0.6, R * 0.42);
  g.beginPath(); g.ellipse(foot[0], foot[1], R * 0.5, R * 0.36, Math.atan2(fwd[1], fwd[0]), 0, Math.PI * 2); g.fill();
  // elbow flame tufts
  for (let k = 0; k < 3; k++) {
    const tip = add(elbow, add(mul(fwd, -R * (1.4 + k * 0.4)), mul(out, R * (0.55 - k * 0.5))));
    taper(L.gold, [add(elbow, mul(out, R * (0.1 - k * 0.15))), add(mul(add(elbow, tip), 0.5), mul(out, R * 0.35)), tip], R * 0.45, 0.1);
  }
  // claws: four gold talons fanned forward
  L.gold.lineCap = 'round';
  for (let k = 0; k < 4; k++) {
    const a = -0.9 + k * 0.6;
    const d = rot(fwd, a * side);
    const k1 = add(foot, mul(d, R * 0.6));
    const k2 = add(k1, mul(rot(d, 1.0 * side), R * 0.5));
    taper(L.gold, [add(foot, mul(d, R * 0.3)), k1, k2], R * 0.26, 0.15);
  }
  // engraved joint rings
  L.eng.lineWidth = 0.4;
  for (const t of [0.45, 0.75]) {
    const p = add(base, mul(sub(elbow, base), t));
    const q = mul(perp(norm(sub(elbow, base))), R * 0.38);
    poly(L.eng, [add(p, q), sub(p, q)], false); L.eng.stroke();
  }
}

/** The head in a local frame: a along `f` (forward, out of the mouth), b along `u` (up = dorsal). Units of R. */
function head(L: Layers, o: P, f: P, u: P, R: number) {
  const T = (a: number, b: number): P => add(o, add(mul(f, a * R), mul(u, b * R)));
  const S = (pts: Array<[number, number]>) => pts.map(([a, b]) => T(a, b));
  const { mop, gold, eng } = L;

  // mane: flame locks streaming back from the crown (behind the head)
  for (let k = 0; k < 6; k++) {
    const b0 = 0.1 + k * 0.28, back = 1.9 + (k % 2) * 0.5;
    smooth(mop, S([[0.4, b0 - 0.3], [-0.6, b0 + 0.25], [-back, b0 + 0.55 + k * 0.12], [-back + 0.5, b0 + 0.05], [-0.2, b0 - 0.35]]));
    mop.fill();
    eng.lineWidth = 0.4;
    smooth(eng, S([[0.1, b0 - 0.1], [-0.8, b0 + 0.25], [-back + 0.4, b0 + 0.4]]), false); eng.stroke();
  }
  // horns: two branching antlers sweeping back (gold, tapered)
  taper(gold, S([[0.75, 1.0], [0.3, 1.55], [-0.6, 1.95], [-1.9, 2.05], [-2.5, 2.5]]), R * 0.36, R * 0.08);
  taper(gold, S([[-0.35, 1.85], [-0.45, 2.4], [-0.15, 2.9]]), R * 0.2, R * 0.05);
  taper(gold, S([[-1.3, 2.05], [-1.55, 2.55], [-1.4, 2.9]]), R * 0.16, R * 0.04);
  taper(gold, S([[1.1, 0.95], [0.85, 1.45], [0.3, 1.75], [-0.4, 1.7]]), R * 0.28, R * 0.06);

  // upper head + snout
  smooth(mop, S([[-0.4, -0.15], [-0.4, 0.9], [0.3, 1.2], [1.0, 1.15], [1.45, 0.82], [1.9, 0.78], [2.35, 1.05],
    [2.75, 0.85], [2.85, 0.45], [2.6, 0.18], [1.9, 0.12], [1.1, 0.05], [0.5, -0.1]]));
  mop.fill();
  // lower jaw, open
  smooth(mop, S([[0.9, -0.08], [1.6, -0.3], [2.3, -0.55], [2.55, -0.82], [2.3, -0.98], [1.5, -0.9], [0.6, -0.8], [-0.3, -0.6], [-0.4, -0.1]]));
  mop.fill();
  // throat / beard locks (pearl) under the jaw
  for (let k = 0; k < 3; k++) {
    smooth(mop, S([[1.3 - k * 0.45, -0.85], [0.8 - k * 0.5, -1.45 - k * 0.12], [0.3 - k * 0.55, -1.9 - k * 0.2], [0.65 - k * 0.5, -1.25], [0.9 - k * 0.45, -0.8]]));
    mop.fill();
  }
  // teeth and fangs (pearl, in the gap between the jaws)
  for (let k = 0; k < 6; k++) {
    const a = 1.15 + k * 0.24;
    poly(mop, S([[a, 0.1], [a + 0.16, 0.1], [a + 0.08, -0.12]])); mop.fill();
  }
  poly(mop, S([[2.35, 0.15], [2.55, 0.15], [2.45, -0.32]])); mop.fill();
  poly(mop, S([[2.05, -0.5], [2.22, -0.55], [2.2, -0.12]])); mop.fill();
  // cheek frill (gold spikes behind the mouth corner)
  for (let k = 0; k < 4; k++) {
    const b = 0.5 - k * 0.32;
    smooth(gold, S([[0.55, b + 0.1], [0.0, b + 0.05], [-0.75 - (k % 2) * 0.3, b - 0.15], [0.05, b - 0.12], [0.55, b - 0.1]]));
    gold.fill();
  }
  // eye: gold almond with an engraved pupil, heavy brow
  gold.beginPath(); gold.ellipse(T(1.2, 0.68)[0], T(1.2, 0.68)[1], R * 0.32, R * 0.2, Math.atan2(f[1], f[0]), 0, Math.PI * 2); gold.fill();
  eng.lineWidth = 0.55;
  eng.beginPath(); const pc = T(1.28, 0.68); eng.arc(pc[0], pc[1], R * 0.09, 0, Math.PI * 2); eng.fill();
  smooth(eng, S([[0.75, 0.92], [1.15, 1.08], [1.6, 0.95]]), false); eng.stroke();
  // nostril curl and snout ridges
  eng.lineWidth = 0.45;
  spiral(eng, T(2.45, 0.72), R * 0.17, 1.4, 0);
  for (const a of [1.7, 1.95, 2.2]) { smooth(eng, S([[a, 0.98], [a + 0.08, 0.82], [a + 0.02, 0.66]]), false); eng.stroke(); }
  // mouth line, jaw line, head outline
  eng.lineWidth = 0.5;
  smooth(eng, S([[0.6, 0.0], [1.2, 0.05], [1.9, 0.12], [2.6, 0.18]]), false); eng.stroke();
  smooth(eng, S([[0.2, -0.55], [1.0, -0.62], [1.8, -0.62], [2.4, -0.78]]), false); eng.stroke();
  // whiskers: long tapering gold filaments
  taper(gold, S([[2.6, 0.5], [3.3, 0.15], [3.9, 0.65], [4.6, 0.35], [5.1, 0.95]]), R * 0.08, 0.1);
  taper(gold, S([[2.3, -0.7], [2.9, -1.25], [3.5, -0.95], [4.0, -1.55], [4.15, -2.1]]), R * 0.075, 0.1);
}

/** The flaming pearl: a nacre sphere with an engraved swirl, ringed by gold flame tongues. */
function pearl(L: Layers, c: P, r: number) {
  // flame tongues spiral off the pearl and stream away (upward-left), longest on the trailing side
  for (let k = 0; k < 9; k++) {
    const a = (k / 9) * Math.PI * 2;
    const d: P = [Math.cos(a), Math.sin(a)];
    const trail = 0.5 + 0.5 * Math.cos(a - Math.PI * 1.25);   // 1 toward the upper left
    const L1 = r * (0.7 + 1.3 * trail + (k % 2) * 0.25);
    const p0 = add(c, mul(d, r * 1.12));
    const p1 = add(c, mul(rot(d, 0.3), r * 1.12 + L1 * 0.45));
    const p2 = add(c, mul(rot(d, 0.65), r * 1.12 + L1 * 0.85));
    const p3 = add(p2, mul(rot(d, 2.3), r * 0.3));
    taper(L.gold, [p0, p1, p2, p3], r * 0.42, r * 0.04);
  }
  L.mop.beginPath(); L.mop.arc(c[0], c[1], r, 0, Math.PI * 2); L.mop.fill();
  L.eng.lineWidth = 0.55;
  spiral(L.eng, c, r * 0.82, 2.2, 0.4);
  L.eng.beginPath(); L.eng.arc(c[0], c[1], r * 0.98, 0, Math.PI * 2); L.eng.stroke();
}

// ------------------------------------------------------------------------------------ sea
function sea(L: Layers, y0: number, y1: number, x0: number, x1: number) {
  // standing waves (pearl humps with engraved swells and curling crests)
  const crest = y0 + 3, base = y0 + 13;
  const wv = 27;
  const n = Math.round((x1 - x0) / wv);
  const w = (x1 - x0) / n;
  for (let i = 0; i < n; i++) {
    const x = x0 + i * w;
    smooth(L.mop, [[x, base], [x + w * 0.2, crest + 4], [x + w * 0.55, crest], [x + w * 0.8, crest + 3], [x + w * 0.7, crest + 7], [x + w, base]]);
    L.mop.fill();
    L.eng.lineWidth = 0.45;
    for (let k = 1; k <= 3; k++) {
      smooth(L.eng, [[x + w * 0.12 + k * 1.5, base], [x + w * 0.35, crest + 3 + k * 2.4], [x + w * 0.58, crest + 1.5 + k * 2.4], [x + w * 0.85 - k, base]], false);
      L.eng.stroke();
    }
    spiral(L.eng, [x + w * 0.66, crest + 3.6], 2.4, 1.2, -1.2);
    // spray
    for (let k = 0; k < 2; k++) { L.mop.beginPath(); L.mop.arc(x + w * (0.3 + k * 0.4), crest - 3 - k, 1.0, 0, Math.PI * 2); L.mop.fill(); }
  }
  // 立水 standing-water stripes: slanted bands alternating pearl and gold
  const top = base, bottom = y1;
  const sw = 6;
  for (let k = 0, x = x0 - 30; x < x1 + 10; x += sw, k++) {
    const g = k % 2 ? L.gold : L.mop;
    g.save(); g.beginPath(); g.rect(x0, top, x1 - x0, bottom - top); g.clip();
    smooth(g, [[x, bottom], [x + sw * 0.5 + 4, (top + bottom) / 2], [x + 8, top], [x + 8 + sw * 0.55, top], [x + sw * 0.5 + 4 + sw * 0.55, (top + bottom) / 2], [x + sw * 0.55, bottom]]);
    g.fill(); g.restore();
  }
  // three cliffs (江崖) rising from the sea
  for (const [cx, h, wd] of [[220, 15, 22], [96, 9, 14], [344, 9, 14]] as Array<[number, number, number]>) {
    poly(L.gold, [[cx - wd, base + 1], [cx - wd * 0.45, base - h * 0.55], [cx - wd * 0.15, base - h], [cx + wd * 0.2, base - h * 0.7], [cx + wd * 0.5, base - h * 0.85], [cx + wd, base + 1]]);
    L.gold.fill();
    L.eng.lineWidth = 0.45;
    for (let k = 1; k <= 3; k++) {
      poly(L.eng, [[cx - wd * (1 - k * 0.2), base - k * h * 0.22], [cx + wd * (1 - k * 0.22), base - k * h * 0.22 + 1]], false);
      L.eng.stroke();
    }
  }
}

// ------------------------------------------------------------------------------------ build
/** Draw the playfield inlay at `ppu` pixels per board unit. Returns an opaque RGB mask canvas. */
export function buildPlayfieldInlay(ppu: number, lamps: P[] = []): OffscreenCanvas {
  const R = INLAY_RECT;
  const W = Math.round(R.w * ppu), H = Math.round(R.h * ppu);
  const mk = () => {
    const c = new OffscreenCanvas(W, H);
    const g = c.getContext('2d')!;
    g.setTransform(ppu, 0, 0, ppu, -R.x0 * ppu, -R.y0 * ppu);
    g.fillStyle = '#fff'; g.strokeStyle = '#fff'; g.lineCap = 'round'; g.lineJoin = 'round';
    return { c, g };
  };
  const mop = mk(), gold = mk(), eng = mk();
  const L: Layers = { mop: mop.g, gold: gold.g, eng: eng.g };

  // frame: outer gilt line, key-fret bands on three sides, inner gilt line
  L.gold.lineWidth = 1.1;
  L.gold.beginPath(); L.gold.moveTo(1.5, 592); L.gold.lineTo(1.5, 1.5); L.gold.lineTo(438.5, 1.5); L.gold.lineTo(438.5, 592); L.gold.stroke();
  const fw = 10;
  fretBand(L, [14, 4], [1, 0], [0, 1], 412, fw);
  fretBand(L, [4, 14], [0, 1], [1, 0], 576, fw);
  fretBand(L, [436, 14], [0, 1], [-1, 0], 576, fw);
  cornerKnot(L, [9, 9], fw); cornerKnot(L, [431, 9], fw);
  L.gold.lineWidth = 0.8;
  L.gold.beginPath(); L.gold.moveTo(17, 592); L.gold.lineTo(17, 17); L.gold.lineTo(423, 17); L.gold.lineTo(423, 592); L.gold.stroke();
  ruyi(L, [28, 28], 7, -Math.PI / 4); ruyi(L, [412, 28], 7, Math.PI / 4);

  // ruyi clouds in the open lacquer
  const clouds: Array<[number, number, number, number, number]> = [
    [52, 66, 9, 1, -0.1], [118, 38, 6.5, -1, 0.1], [372, 60, 9, -1, 0.1], [398, 178, 7.5, -1, -0.2],
    [196, 42, 6, 1, 0], [48, 300, 8.5, 1, 0.15], [62, 436, 9, 1, -0.1], [404, 330, 7.5, -1, 0.2],
    [388, 456, 9, -1, 0.05], [262, 500, 7, 1, 0], [112, 506, 6.5, -1, 0], [236, 212, 5.5, 1, 0],
  ];
  for (const [x, y, s, fl, r] of clouds) cloud(L, [x, y], s, fl, r);

  // two dragons chasing the flaming pearl, point-symmetric about it
  const C: P = [220, 262];
  const A: P[] = [[155, 262], [135, 276], [108, 273], [85, 245], [78, 205], [95, 168], [130, 148], [175, 150], [215, 168],
    [255, 174], [295, 150], [318, 112], [305, 76], [272, 63], [243, 76], [238, 98]];
  dragon(L, A, 11);
  for (const layer of [L.mop, L.gold, L.eng]) { layer.save(); layer.translate(C[0] * 2, C[1] * 2); layer.scale(-1, -1); }
  dragon(L, A, 11);
  for (const layer of [L.mop, L.gold, L.eng]) layer.restore();
  pearl(L, C, 13);

  // sea and cliffs along the launch rail
  sea(L, 549, 592, 17, 423);

  // gold cash-coin rims around the fever lamps
  L.gold.lineWidth = 1.6;
  for (const c of lamps) { L.gold.beginPath(); L.gold.arc(c[0], c[1], 8.2, 0, Math.PI * 2); L.gold.stroke(); }

  // cloisonné wire: a dilated copy of the pearl layer, kept only outside the pearl
  const wire = new OffscreenCanvas(W, H);
  const wg = wire.getContext('2d')!;
  const wr = Math.max(1, 0.85 * ppu);
  for (let k = 0; k < 12; k++) {
    const a = (k / 12) * Math.PI * 2;
    wg.drawImage(mop.c, Math.cos(a) * wr, Math.sin(a) * wr);
  }

  const out = new OffscreenCanvas(W, H);
  const og = out.getContext('2d')!;
  const dm = mop.g.getImageData(0, 0, W, H).data;
  const dg = gold.g.getImageData(0, 0, W, H).data;
  const de = eng.g.getImageData(0, 0, W, H).data;
  const dw = wg.getImageData(0, 0, W, H).data;
  const img = og.createImageData(W, H);
  const o = img.data;
  for (let i = 0; i < o.length; i += 4) {
    const m = dm[i + 3];
    o[i] = m;
    o[i + 1] = Math.max(dg[i + 3], (dw[i + 3] * (255 - m)) / 255);
    o[i + 2] = de[i + 3];
    o[i + 3] = 255;
  }
  og.putImageData(img, 0, 0);
  return out;
}
