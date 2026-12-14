#!/usr/bin/env node
// Builds the PinWar art book from docs/art/cast.json:
//   - composes self-contained image prompts (portrait / full figure / turnaround) from each
//     character's look + shots and the fixed lighting rig, and writes them back into cast.json
//   - docs/art/CAST.md, docs/art/artbook.html, assets/cast/manifest.json
//   - the generated "Sets" region of docs/art/ART_BIBLE.md
// Usage: node tools/artbook/build.mjs
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const p = (...a) => join(root, ...a);
const data = JSON.parse(readFileSync(p('docs/art/cast.json'), 'utf8'));
const { world, characters: chars, sets } = data;

// ---------------------------------------------------------------- the fixed rig (ART_BIBLE §4)
export const RIG = {
  light: 'Lighting: hard warm tungsten key from high left through venetian blinds, casting slatted shadow bars; cool teal neon rim light from behind; low red paper-lantern fill; drifting smoke haze glowing in the beams; inky blacks.',
  lensPortrait: '85mm f/1.8, shallow depth of field, 35mm film grain, crimson-and-jade grade, soft halation.',
  lensFull: '50mm f/2.8, sharp head to toe, 35mm film grain, crimson-and-jade grade, soft halation.',
  tail: 'Photorealistic, natural skin texture, sultry 1920s Shanghai-noir glamour. No text or watermark.',
  turnaround: 'Relaxed A-pose, arms slightly away from the body, feet hip-width apart, neutral expression. Plain seamless mid-grey background, flat even studio light from all sides, no cast shadows, no scenery. Sharp focus head to toe, true proportions, identical costume detail in every view. No text, labels or watermark.',
};
const SHOTS = [
  { key: 'portrait', label: 'Portrait', aspect: '3:4', file: 'portrait.png' },
  { key: 'full', label: 'Full figure', aspect: '2:3', file: 'full.png' },
  { key: 'turnaround', label: 'Turnaround', aspect: '16:9', file: 'turnaround.png' },
];
const GROUPS = [
  { key: 'champion', title: 'Champions', blurb: 'Squadron captains: one leads each volley and rotates in the backglass captain frame. Batch 1, so generate these first.' },
  { key: 'muse', title: 'Muses', blurb: 'Patrons and judges of the Paragon Gala, revealed on the backglass as your score crosses each threshold. Batch 2.' },
  { key: 'syndicate', title: 'Iron Lotus Syndicate', blurb: 'The enemy power. Each lieutenant commands one zodiac war-machine unit and argues that iron, not flesh, is progress. Batch 3.' },
];

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const adult = (c) => (c.gender === 'woman' ? 'adult woman' : c.gender === 'man' ? 'adult man' : 'androgynous adult');
const words = (s) => s.trim().split(/\s+/).length;

// the turnaround asks for a neutral expression, so drop expression clauses from the face
const neutralFace = (f) => f.split(', ').filter((x) => !/smile|grin|stare|look|gaze|glamour|composure|smirk/.test(x)).join(', ').replace(/,? and$/, '');
function compose(c) {
  const L = c.look, S = c.shots;
  const who = `a ${c.age}-year-old ${adult(c)}, ${L.subject}`;
  const turnProps = L.turnProps === undefined ? `holding ${L.props} at one side` : L.turnProps || 'hands empty and relaxed';
  return {
    portrait: `Head-and-shoulders portrait, vertical 3:4, of ${who}. ${cap(L.face)}. ${cap(L.hair)}. Wearing ${L.costume}. ${S.portrait.pose}. Setting: ${S.portrait.setting}. ${RIG.light} ${RIG.lensPortrait} ${RIG.tail}`,
    full: `Full-length fashion photograph, vertical 2:3, head to toe, of ${who}. ${cap(L.face.split(', ').slice(0, 3).join(', '))}. ${cap(L.hair)}. Wearing ${L.costume}, with ${L.props}. ${S.full.pose}. Setting: ${S.full.setting}. ${RIG.light} ${RIG.lensFull} ${RIG.tail}`,
    turnaround: `Photorealistic character turnaround sheet for 3D modelling, wide 16:9: the same ${c.age}-year-old ${adult(c)}, ${L.subject}, shown three times side by side at identical scale: front, left profile, back. ${cap(neutralFace(L.face))}. ${cap(L.hair)}. Wearing ${L.costume}, ${turnProps}. ${RIG.turnaround}`,
  };
}

// ---------------------------------------------------------------- compose + validate
const ids = new Set(chars.map((c) => c.id));
const problems = [];
const counts = { portrait: [], full: [], turnaround: [], set: [] };
for (const c of chars) {
  c.prompts = compose(c);
  c.files = Object.fromEntries(SHOTS.map((s) => [s.key, `assets/cast/${c.id}/${s.file}`]));
  for (const s of SHOTS) {
    const n = words(c.prompts[s.key]);
    counts[s.key].push([n, c.id]);
    if (!c.prompts[s.key].includes(`${c.age}-year-old`)) problems.push(`${c.id}: ${s.key} lacks age`);
  }
  if (c.age < 22) problems.push(`${c.id}: age ${c.age} < 22`);
  for (const r of c.relationships) if (!ids.has(r.id)) problems.push(`${c.id}: unknown relationship ${r.id}`);
  const bw = words(c.bio);
  if (bw < 90 || bw > 160) problems.push(`${c.id}: bio ${bw} words`);
}
for (const s of sets) {
  s.file = `assets/sets/${s.id}.png`;
  counts.set.push([words(s.prompt), s.id]);
}
const range = (a) => { const v = a.map((x) => x[0]); return `${Math.min(...v)}-${Math.max(...v)} (avg ${Math.round(v.reduce((x, y) => x + y, 0) / v.length)})`; };
for (const k of Object.keys(counts)) console.log(`${k.padEnd(10)} words ${range(counts[k])}`);
const outliers = Object.values(counts).flat().filter(([n]) => n < 115 || n > 190);
if (outliers.length) console.log('outside 115-190 words:', outliers.map(([n, id]) => `${id}=${n}`).join(', '));
const g = (k) => chars.filter((c) => c.group === k);
const genderCount = chars.reduce((m, c) => ((m[c.gender] = (m[c.gender] || 0) + 1), m), {});
console.log('roster', Object.fromEntries(GROUPS.map((x) => [x.key, g(x.key).length])), genderCount);
if (problems.length) { console.error('PROBLEMS:\n ' + problems.join('\n ')); process.exitCode = 1; }

writeFileSync(p('docs/art/cast.json'), JSON.stringify(data, null, 2) + '\n');

// ---------------------------------------------------------------- manifest
const manifest = {
  _note: 'Generated by tools/artbook/build.mjs from docs/art/cast.json. Drop a PNG at the listed path to replace the placeholder.',
  characters: Object.fromEntries(chars.map((c) => [c.id, { name: c.name, group: c.group, slot: c.slot, role: c.role, batch: c.batch, dynasty: c.dynasty, files: c.files }])),
  sets: Object.fromEntries(sets.map((s) => [s.id, { name: s.name, kind: s.kind, aspect: s.aspect, file: s.file }])),
};
writeFileSync(p('assets/cast/manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

// ---------------------------------------------------------------- CAST.md
const md = [];
md.push('# PinWar cast', '', `_Generated from \`docs/art/cast.json\` by \`tools/artbook/build.mjs\`. Edit the JSON, then rerun the build. See [ART_BIBLE.md](ART_BIBLE.md) for the rig and workflow._`, '');
md.push(`## ${world.title}`, '', world.logline, '');
md.push('| | Name | Age | Heritage | Stratum | Slot | Role |', '|---|---|---|---|---|---|---|');
for (const c of chars) md.push(`| ${c.group === 'champion' ? '★' : ''} | [${c.name}](#${c.id}) | ${c.age} | ${c.heritage} | ${c.stratum} | ${c.group} ${c.slot} | ${c.role} |`);
md.push('', '★ = batch 1, generate first.', '');
for (const grp of GROUPS) {
  md.push(`## ${grp.title}`, '', grp.blurb, '');
  for (const c of g(grp.key)) {
    md.push(`<a id="${c.id}"></a>`, `### ${c.name}${c.nativeName ? ` · ${c.nativeName}` : ''}: ${c.role}`, '');
    md.push(`*${c.epithet}*. ${c.age}, ${c.gender}${c.pronouns ? ` (${c.pronouns})` : ''} · ${c.heritage} · ${c.stratum} · ${c.occupation} · ${grp.key} slot ${c.slot} · dynasty: ${world.dynasties[c.dynasty]}`, '');
    if (c.commands) md.push(`**Commands:** ${c.commands.unit}: ${c.commands.behavior}. Opera mask: ${c.commands.mask}.`, '');
    md.push(`**Case:** “${c.case}”`, '', `**Bio.** ${c.bio}`, '', `**Motivation.** ${c.motivation}`, '');
    md.push(`**Look.** ${cap(c.look.costume)}. *Hair:* ${c.look.hair}. *Face:* ${c.look.face}. *Props:* ${c.look.props}. *Palette:* ${c.look.palette.map((x) => `${x.name} \`${x.hex}\``).join(', ')}.`, '');
    md.push(`**Relationships.** ${c.relationships.map((r) => `${r.kind} of [${chars.find((x) => x.id === r.id).name}](#${r.id}): ${r.note}`).join(' · ')}`, '');
    for (const s of SHOTS) md.push(`**${s.label}** (${s.aspect}) → \`${c.files[s.key]}\``, '', '```text', c.prompts[s.key], '```', '');
  }
}
md.push('## Sets: toys and environments', '');
for (const s of sets) md.push(`### ${s.name}`, '', `${s.use} Aspect ${s.aspect} → \`${s.file}\``, '', '```text', s.prompt, '```', '');
writeFileSync(p('docs/art/CAST.md'), md.join('\n'));

// ---------------------------------------------------------------- ART_BIBLE sets region
const biblePath = p('docs/art/ART_BIBLE.md');
if (existsSync(biblePath)) {
  const bible = readFileSync(biblePath, 'utf8');
  const region = ['<!-- SETS:BEGIN (generated from cast.json by tools/artbook/build.mjs) -->', ''];
  for (const s of sets) region.push(`### ${s.name} (${s.kind}, ${s.aspect}) → \`${s.file}\``, '', s.use, '', '```text', s.prompt, '```', '');
  region.push('<!-- SETS:END -->');
  const re = /<!-- SETS:BEGIN[\s\S]*?<!-- SETS:END -->/;
  if (re.test(bible)) writeFileSync(biblePath, bible.replace(re, region.join('\n')));
}

// ---------------------------------------------------------------- artbook.html
const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);

function heroSvg() {
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const cx = 600, cy = 372;
  let rays = '';
  for (let i = 0; i < 36; i++) {
    if (i % 2) continue;
    const a0 = Math.PI + (i / 36) * Math.PI, a1 = Math.PI + ((i + 1) / 36) * Math.PI;
    rays += `<polygon points="${cx},${cy} ${(cx + 1100 * Math.cos(a0)).toFixed(0)},${(cy + 1100 * Math.sin(a0)).toFixed(0)} ${(cx + 1100 * Math.cos(a1)).toFixed(0)},${(cy + 1100 * Math.sin(a1)).toFixed(0)}"/>`;
  }
  const burst = (x, y, r, col, n) => {
    let s = `<circle class="gl" cx="${x}" cy="${y}" r="${r * 1.5}" fill="url(#glow-${col})"/>`;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2, r0 = r * 0.25, r1 = r * (0.8 + 0.2 * rnd());
      s += `<line x1="${(x + r0 * Math.cos(a)).toFixed(1)}" y1="${(y + r0 * Math.sin(a)).toFixed(1)}" x2="${(x + r1 * Math.cos(a)).toFixed(1)}" y2="${(y + r1 * Math.sin(a) + r * 0.08).toFixed(1)}"/>`;
      s += `<circle cx="${(x + r1 * Math.cos(a)).toFixed(1)}" cy="${(y + r1 * Math.sin(a) + r * 0.1).toFixed(1)}" r="2.2"/>`;
    }
    return `<g class="fw fw-${col}">${s}</g>`;
  };
  // far skyline
  let far = '';
  for (let x = 0; x < 1200; x += 34 + rnd() * 30) far += `<rect x="${x.toFixed(0)}" y="${(318 - rnd() * 60).toFixed(0)}" width="${(30 + rnd() * 26).toFixed(0)}" height="120"/>`;
  // near skyline: [x, w, h, roof]
  const blds = [[40, 70, 70, 'flat'], [118, 58, 92, 'flat'], [182, 96, 118, 'dome'], [286, 64, 150, 'clock'], [356, 90, 104, 'flat'], [452, 78, 128, 'flat'], [536, 86, 176, 'pyramid'], [628, 70, 110, 'flat'], [704, 104, 96, 'dome'], [814, 66, 138, 'stepped'], [886, 92, 100, 'flat'], [984, 58, 122, 'flat'], [1048, 110, 86, 'flat'], [1164, 60, 104, 'flat']];
  const base = 400;
  let near = '', wins = '', refl = '';
  for (const [x, w, h, roof] of blds) {
    const top = base - h;
    near += `<rect x="${x}" y="${top}" width="${w}" height="${h}"/>`;
    if (roof === 'dome') near += `<path d="M${x + w * 0.2} ${top} a${w * 0.3} ${w * 0.3} 0 0 1 ${w * 0.6} 0z"/>`;
    if (roof === 'pyramid') near += `<polygon class="patina" points="${x + 8},${top} ${x + w / 2},${top - 52} ${x + w - 8},${top}"/>`;
    if (roof === 'stepped') near += `<rect x="${x + 10}" y="${top - 22}" width="${w - 20}" height="22"/><rect x="${x + 22}" y="${top - 40}" width="${w - 44}" height="18"/>`;
    if (roof === 'clock') near += `<rect x="${x + 16}" y="${top - 70}" width="${w - 32}" height="70"/><polygon points="${x + 16},${top - 70} ${x + w / 2},${top - 98} ${x + w - 16},${top - 70}"/><circle class="clockface" cx="${x + w / 2}" cy="${top - 46}" r="10"/>`;
    for (let wy = top + 10; wy < base - 8; wy += 13) for (let wx = x + 6; wx < x + w - 8; wx += 11) if (rnd() < 0.34) {
      wins += `<rect x="${wx}" y="${wy}" width="5" height="7"/>`;
      if (rnd() < 0.18) refl += `<rect x="${wx}" y="${base + 6 + rnd() * 30}" width="4" height="${(20 + rnd() * 60).toFixed(0)}"/>`;
    }
  }
  const plane = (x, y, s) => `<path transform="translate(${x} ${y}) scale(${s})" d="M-30 0 L28 -3 L34 0 L28 3 Z M-4 -2 L4 -26 L12 -26 L8 -2 Z M-4 2 L4 26 L12 26 L8 2 Z M-28 -1 L-24 -10 L-19 -10 L-21 -1 Z M-28 1 L-24 10 L-19 10 L-21 1 Z"/>`;
  let planes = '';
  [[930, 92, 0.9], [990, 70, 0.8], [1000, 118, 0.8], [1060, 50, 0.7], [1068, 98, 0.7], [1080, 142, 0.7]].forEach(([x, y, s]) => (planes += plane(x, y, s)));
  let lanterns = '';
  for (let i = 0; i < 9; i++) {
    const t = (i + 0.5) / 9, x = t * 1200, y = 26 + 52 * 4 * t * (1 - t) * 0.55 + 8;
    lanterns += `<circle cx="${x.toFixed(0)}" cy="${(y + 14).toFixed(0)}" r="26" fill="url(#glow-red)"/><line x1="${x.toFixed(0)}" y1="${(y - 6).toFixed(0)}" x2="${x.toFixed(0)}" y2="${y.toFixed(0)}" class="cord"/><ellipse cx="${x.toFixed(0)}" cy="${(y + 14).toFixed(0)}" rx="12" ry="15" class="lantern"/><rect x="${(x - 7).toFixed(0)}" y="${(y - 2).toFixed(0)}" width="14" height="3" class="cap"/><rect x="${(x - 7).toFixed(0)}" y="${(y + 28).toFixed(0)}" width="14" height="3" class="cap"/>`;
  }
  const junk = `<g class="junk" transform="translate(150 446)"><path d="M-70 0 Q0 22 78 -4 L86 -18 L60 -10 L-60 -10 L-80 -22 Z"/><path class="sail" d="M-40 -12 L-40 -98 Q-6 -92 0 -60 Q-12 -40 -6 -12 Z"/><path class="sail" d="M8 -12 L8 -120 Q46 -112 52 -74 Q38 -46 46 -12 Z"/><path class="sail" d="M58 -14 L58 -70 Q80 -66 84 -44 Q74 -30 78 -16 Z"/>${[-88, -70, -52, -34].map((y) => `<line x1="-40" y1="${y}" x2="${-4 + (y + 88) * 0.06}" y2="${y + 4}" class="rib"/>`).join('')}${[-108, -88, -68, -48, -28].map((y) => `<line x1="8" y1="${y}" x2="${48 - (y + 108) * 0.05}" y2="${y + 4}" class="rib"/>`).join('')}</g>`;
  return `<svg class="art" viewBox="0 0 1200 520" preserveAspectRatio="xMidYMid slice" role="img" aria-label="Art Deco poster of the Bund at night: a gold sunburst behind the skyline, fireworks, iron bombers in formation, a junk on the river and red lanterns, striped by venetian-blind shadows">
<defs>
<linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#16040a"/><stop offset=".62" stop-color="#5e0b17"/><stop offset=".77" stop-color="#9b1b22"/></linearGradient>
<linearGradient id="river" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1c060b"/><stop offset="1" stop-color="#060203"/></linearGradient>
<radialGradient id="glow-gold"><stop offset="0" stop-color="#ffd27a" stop-opacity=".55"/><stop offset="1" stop-color="#ffd27a" stop-opacity="0"/></radialGradient>
<radialGradient id="glow-jade"><stop offset="0" stop-color="#5ef2d8" stop-opacity=".45"/><stop offset="1" stop-color="#5ef2d8" stop-opacity="0"/></radialGradient>
<radialGradient id="glow-red"><stop offset="0" stop-color="#ff5a3c" stop-opacity=".55"/><stop offset="1" stop-color="#ff5a3c" stop-opacity="0"/></radialGradient>
<radialGradient id="sun"><stop offset="0" stop-color="#ffe2a0"/><stop offset=".6" stop-color="#e3a24a"/><stop offset="1" stop-color="#b8682a"/></radialGradient>
<pattern id="blinds" width="46" height="46" patternUnits="userSpaceOnUse" patternTransform="rotate(-24)"><rect width="46" height="20" fill="#000" opacity=".34"/></pattern>
</defs>
<rect width="1200" height="520" fill="url(#sky)"/>
<g class="rays">${rays}</g>
<circle cx="${cx}" cy="${cy}" r="120" fill="url(#sun)" opacity=".85"/>
${[150, 180, 210].map((r) => `<circle cx="${cx}" cy="${cy}" r="${r}" class="ring"/>`).join('')}
${burst(250, 150, 70, 'gold', 26)}${burst(470, 96, 54, 'jade', 22)}${burst(780, 170, 62, 'red', 24)}${burst(160, 60, 40, 'jade', 18)}
<g class="planes">${planes}</g>
<g class="far">${far}</g>
<g class="near">${near}</g>
<g class="wins">${wins}</g>
<rect y="${base}" width="1200" height="${520 - base}" fill="url(#river)"/>
<g class="refl">${refl}</g>
${junk}
<path d="M0 30 Q600 ${30 + 52 * 0.55 * 1.6} 1200 30" class="cord"/>
${lanterns}
<rect width="1200" height="520" fill="url(#blinds)"/>
</svg>`;
}

const plate = (c) => {
  const [a, b, d] = c.look.palette.map((x) => x.hex);
  const glyph = c.nativeName || c.name.replace(/[“”"]/g, '').split(/\s+/).map((w) => w[0]).join('').slice(0, 3);
  return `<div class="plate" style="--a:${a};--b:${b};--d:${d || b}"><span class="glyph${c.nativeName ? '' : ' mono'}">${esc(glyph)}</span><span class="sw">${c.look.palette.map((x) => `<i style="background:${x.hex}" title="${esc(x.name)} ${x.hex}"></i>`).join('')}</span></div>`;
};
const promptBlock = (id, label, aspect, file, text) => `<div class="pr" data-k="${esc(id)}">
<div class="prh"><label class="done"><input type="checkbox" id="done-${esc(id.replace(':', '-'))}" data-k="${esc(id)}"> <span>${esc(label)} <small>${esc(aspect)}</small></span></label><button type="button" class="cp" data-k="${esc(id)}">Copy prompt</button></div>
<code class="file">${esc(file)}</code>
<details><summary>Show prompt <small>${words(text)} words</small></summary><p class="pt" id="pt-${esc(id.replace(':', '-'))}">${esc(text)}</p></details>
</div>`;
const nameOf = (id) => chars.find((x) => x.id === id).name;
const card = (c) => `<article class="card" id="${c.id}" data-g="${c.group}" data-s="${esc([c.name, c.nativeName, c.heritage, c.stratum, c.occupation, c.role, c.epithet].join(' ').toLowerCase())}">
${plate(c)}
<div class="body">
<h3>${esc(c.name)}</h3>
<p class="epi">${esc(c.epithet)}${c.batch === 1 ? ' <b class="b1">Batch 1</b>' : ''}</p>
<p class="meta">${c.age} · ${esc(c.heritage)} · ${esc(c.stratum)}${c.pronouns ? ` · ${esc(c.pronouns)}` : ''}</p>
<p class="meta">${esc(c.occupation)}. Game slot: ${esc(c.group)} ${c.slot}, “${esc(c.role)}”, ${esc(world.dynasties[c.dynasty])}.</p>
${c.commands ? `<p class="cmd">Commands the <b>${esc(c.commands.unit)}</b>: ${esc(c.commands.behavior)}. Mask: ${esc(c.commands.mask)}.</p>` : ''}
<blockquote>${esc(c.case)}</blockquote>
<p>${esc(c.bio)}</p>
<p><b>Why it must be them.</b> ${esc(c.motivation)}</p>
<details class="look"><summary>Look and relationships</summary>
<p><b>Costume.</b> ${esc(cap(c.look.costume))}.</p><p><b>Hair.</b> ${esc(cap(c.look.hair))}. <b>Face.</b> ${esc(cap(c.look.face))}. <b>Props.</b> ${esc(cap(c.look.props))}.</p>
<ul class="rel">${c.relationships.map((r) => `<li><a href="#${r.id}">${esc(nameOf(r.id))}</a> <span>${esc(r.kind)}: ${esc(r.note)}</span></li>`).join('')}</ul>
</details>
<div class="prs">${SHOTS.map((s) => promptBlock(`${c.id}:${s.key}`, s.label, s.aspect, c.files[s.key], c.prompts[s.key])).join('')}</div>
</div></article>`;
const setCard = (s) => `<article class="card set" id="${s.id}" data-g="set" data-s="${esc((s.name + ' ' + s.kind + ' ' + s.use).toLowerCase())}">
<div class="body"><h3>${esc(s.name)}</h3><p class="epi">${esc(cap(s.kind))}</p><p>${esc(s.use)}</p>
<div class="prs">${promptBlock(`${s.id}:set`, s.kind === 'toy' ? 'Toy reference' : 'Environment', s.aspect, s.file, s.prompt)}</div></div></article>`;

const nPrompts = chars.length * 3 + sets.length;
const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>PinWar Art Book</title>
<meta name="claude:search" content="An art book and prompt sheet for a 1920s Shanghai-noir pinball war game: thirty characters with bios, motivations and costume notes, plus toy and set designs. Each card has copyable image-generation prompts for a portrait, a full figure and a 3D turnaround, with target file names and a done checkbox. Dark lacquer-red Art Deco styling with an illustrated Bund skyline, like a casting book or character bible.">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Limelight&family=Bodoni+Moda:opsz,wght@6..96,600&family=Jost:wght@400;500;600&display=swap" rel="stylesheet">
<style>
:root{color-scheme:dark;--bg:#120406;--card:#1d070b;--ink:#f3e6cf;--mute:#cdb99a;--red:#7a0d1c;--ox:#2a070d;--iron:#17191d;--jade:#38d1bb;--gold:#d4a24c;--line:#d4a24c55}
:root[data-theme=light],:root[data-theme=dark]{color-scheme:dark}
*{box-sizing:border-box;min-width:0}
html{scroll-padding-top:72px}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 Jost,"Futura","Avenir Next",system-ui,sans-serif;overflow-x:clip}
a{color:var(--jade)}
h1,h2{font-family:Limelight,"Bodoni Moda",Didot,Georgia,serif;font-weight:400;line-height:1.05;margin:0}
h1{font-size:clamp(34px,6vw,52px)}h2{font-size:clamp(28px,4vw,40px)}
h3{font-family:"Bodoni Moda",Didot,Georgia,serif;font-size:24px;line-height:1.1;margin:0}
.band{padding-block:clamp(28px,4vw,56px);padding-left:max(5vw,16px,env(safe-area-inset-left,0px));padding-right:max(5vw,16px,env(safe-area-inset-right,0px))}
.wrap{max-width:1240px;margin:0 auto}
.hero{position:relative;background:#16040a}
.art{display:block;width:100%;height:clamp(300px,52vh,540px)}
.rays polygon{fill:#ffcf7a;opacity:.09}.ring{fill:none;stroke:#ffcf7a;stroke-opacity:.18;stroke-width:2}
.fw line{stroke-width:2;stroke-linecap:round}.fw-gold line{stroke:#ffd27a}.fw-gold circle:not(.gl){fill:#ffe9b0}.fw-jade line{stroke:#5ef2d8}.fw-jade circle:not(.gl){fill:#b8fff2}.fw-red line{stroke:#ff6a4a}.fw-red circle:not(.gl){fill:#ffc0a8}
.planes path{fill:#0a0405}.far rect{fill:#3a0a12}.near rect,.near path,.near polygon{fill:#0b0305}.near .patina{fill:#16302a}.clockface{fill:#e8b65a}
.wins rect{fill:#f3b860}.refl rect{fill:#f3b860;opacity:.28}
.junk path{fill:#070203}.junk .sail{fill:#4b0a10}.junk .rib{stroke:#070203;stroke-width:2}
.cord{fill:none;stroke:#2a0a0c;stroke-width:2}.lantern{fill:#d8262a}.cap{fill:#d4a24c}
.title{position:absolute;left:0;right:0;bottom:0;padding:40px max(5vw,16px) 20px;background:linear-gradient(transparent,#120406d9 55%)}
.title p{margin:8px 0 0;max-width:62ch;color:var(--mute)}
.figs{display:flex;flex-wrap:wrap;gap:8px 22px;margin-top:12px}.figs b{font-family:"Bodoni Moda",Georgia,serif;font-size:26px;color:var(--ink)}.figs span{color:var(--mute)}
nav.scroll{display:flex;gap:4px;overflow-x:auto;padding:6px max(5vw,16px);background:var(--red);position:sticky;top:0;z-index:5}
nav.scroll a{flex:none;color:var(--ink);text-decoration:none;padding:10px 12px;border-radius:8px}nav.scroll a:hover,nav.scroll a:focus-visible{background:#0003}
.steps{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,230px),1fr));gap:14px;margin-top:18px;counter-reset:s}
.step{background:#0005;border:1px solid var(--line);border-radius:14px;padding:16px}
.step b{display:block;font-family:"Bodoni Moda",Georgia,serif;font-size:20px;margin-bottom:4px}
.lede{max-width:70ch;color:var(--mute)}
.world{max-width:70ch;margin:0 0 28px;font-size:17px}.world b{font-family:"Bodoni Moda",Georgia,serif;color:var(--gold)}
.fixes{display:flex;flex-wrap:wrap;gap:8px;margin:14px 0 0;padding:0;list-style:none}.fixes li{background:#0005;border:1px solid var(--line);border-radius:999px;padding:6px 12px;font-size:15px}
.rig{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,250px),1fr));gap:10px;margin-top:16px}
.rig div{display:flex;gap:12px;align-items:center;background:#0004;border-radius:12px;padding:10px 12px}
.rig i{flex:none;width:34px;height:34px;border-radius:50%;border:1px solid #fff3}
#workflow{background:var(--ox)}#rig{background:var(--bg)}
#champion{background:#5a0a14}#muse{background:var(--ox)}#syndicate{background:var(--iron)}#sets{background:#0b0607}#rules{background:var(--red)}
.tools{display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin:0 auto;max-width:1240px}
.tools input[type=search]{flex:1 1 220px;font:inherit;font-size:16px;color:var(--ink);background:#0006;border:1px solid var(--line);border-radius:10px;padding:10px 12px;min-height:44px}
.chip{font:inherit;color:var(--ink);background:#0005;border:1px solid var(--line);border-radius:999px;padding:8px 14px;min-height:44px;cursor:pointer}
.chip[aria-pressed=true]{background:var(--gold);color:#1a0508;border-color:var(--gold)}
.hd{display:flex;align-items:center;gap:8px;min-height:44px}
.bar{background:#0c0304;padding:12px max(5vw,16px);border-bottom:1px solid var(--line)}
.prog{margin-left:auto;color:var(--mute)}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,360px),1fr));gap:18px;margin-top:20px}
.card{background:var(--card);border:1px solid var(--line);border-radius:16px;overflow:hidden;display:flex;flex-direction:column}
#syndicate .card{background:#202329}
.plate{position:relative;height:128px;background:linear-gradient(120deg,var(--a),var(--b) 70%,var(--d));overflow:hidden}
.plate::before{content:"";position:absolute;inset:0;background:repeating-conic-gradient(from 180deg at 50% 120%,#fff1 0 5deg,#0000 5deg 10deg)}
.plate::after{content:"";position:absolute;inset:0;background:repeating-linear-gradient(-24deg,#0000 0 16px,#0004 16px 30px)}
.glyph{position:absolute;left:18px;bottom:10px;z-index:1;font-size:34px;line-height:1.1;color:#fff8ea;text-shadow:0 2px 10px #000c;max-width:calc(100% - 36px);overflow-wrap:anywhere}
.glyph.mono{font-family:Limelight,Georgia,serif;font-size:44px}
.sw{position:absolute;right:12px;top:12px;z-index:1;display:flex;gap:4px}.sw i{width:16px;height:16px;border-radius:50%;border:1px solid #fff6}
.body{padding:16px 18px 18px;display:flex;flex-direction:column;gap:8px}
.body p{margin:0}
.epi{color:var(--gold);font-style:italic}
.b1{font-style:normal;font-weight:600;font-size:13px;background:var(--jade);color:#08201c;border-radius:999px;padding:2px 8px;margin-left:6px}
.meta{color:var(--mute);font-size:15px}
.cmd{background:#0005;border-radius:10px;padding:8px 10px;font-size:15px}
blockquote{margin:4px 0;font-family:"Bodoni Moda",Georgia,serif;font-size:19px;line-height:1.3;color:var(--jade)}
details summary{cursor:pointer;color:var(--gold);min-height:32px;display:flex;align-items:center;gap:8px}
details summary small{color:var(--mute)}
.look p{margin-top:6px;font-size:15px}
.rel{margin:6px 0 0;padding-left:18px;font-size:15px}.rel span{color:var(--mute)}
.prs{display:flex;flex-direction:column;gap:10px;margin-top:6px}
.pr{background:#0006;border:1px solid #d4a24c33;border-radius:12px;padding:8px 10px}
.pr.ok{border-color:var(--jade)}
.prh{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.done{display:flex;align-items:center;gap:8px;min-height:44px;flex:1;cursor:pointer}
.done input{width:20px;height:20px;accent-color:var(--jade)}
.done small{color:var(--mute);margin-left:4px}
.cp{font:inherit;font-weight:600;color:#1a0508;background:var(--gold);border:0;border-radius:10px;padding:10px 14px;min-height:44px;cursor:pointer}
.cp.ok{background:var(--jade)}
.file{display:block;font-size:13px;color:var(--mute);overflow-wrap:anywhere}
.pt{margin:8px 0 2px;font-size:15px;line-height:1.5;white-space:pre-wrap}
.set .body{padding-top:18px}
.rules{columns:2 300px;column-gap:28px;margin-top:14px}.rules p{break-inside:avoid;margin:0 0 12px}
footer{padding:18px max(5vw,16px);color:var(--mute);font-size:14px;background:#0b0304}
:focus-visible{outline:2px solid var(--jade);outline-offset:2px}
.hide{display:none!important}
</style>
</head>
<body>
<header class="hero">
${heroSvg()}
<div class="title wrap">
<h1>PinWar art book</h1>
<p>Thirty characters and eight sets for Nano Banana, with a bio, a motivation and three ready-to-paste prompts for every person in the Paragon Gala.</p>
<div class="figs"><span><b>${g('champion').length}</b> champions</span><span><b>${g('muse').length}</b> muses</span><span><b>${g('syndicate').length}</b> syndicate</span><span><b>${sets.length}</b> sets</span><span><b>${nPrompts}</b> prompts</span></div>
</div>
</header>
<nav class="scroll" aria-label="Sections"><a href="#workflow">Workflow</a><a href="#rig">Rig</a><a href="#champion">Champions</a><a href="#muse">Muses</a><a href="#syndicate">Syndicate</a><a href="#sets">Sets</a><a href="#rules">Rules</a></nav>

<section id="workflow" class="band"><div class="wrap">
<p class="world"><b>${esc(world.title)}.</b> ${esc(world.logline)}</p>
<h2>Generate the eight champions first</h2>
<p class="lede">Each character has three shots. The portrait fixes the face; attaching it as a reference keeps that identity in the full figure and the turnaround. Every prompt restates the full rig, so any one can be pasted on its own.</p>
<div class="steps">
<div class="step"><b>Portrait, 3:4</b>Paste the portrait prompt, set the aspect ratio to 3:4 in the app, and regenerate until the face and costume are right. Save it as portrait.png in the path shown.</div>
<div class="step"><b>Full figure, 2:3</b>Attach portrait.png as a reference image, paste the full-figure prompt, set 2:3. Begin with “Same woman as the reference image” (or man) if identity drifts.</div>
<div class="step"><b>Turnaround, 16:9</b>Attach the portrait and the full figure, paste the turnaround prompt and set 16:9. Flat grey, A-pose: this one feeds image-to-3D for the playfield figures.</div>
<div class="step"><b>Fix by conversation</b>Edit in follow-up turns instead of rewriting the prompt, then tick the box. Ticks stay in this browser only.</div>
</div>
<ul class="fixes" aria-label="Fix-up phrases">
<li>Keep the face, costume and lighting exactly the same; only change the pose</li>
<li>Remove all text and lettering from the image</li>
<li>Stronger venetian-blind shadow bars across the face</li>
<li>Deeper blacks; less fill light</li>
<li>Make the background smoke thicker and lit red</li>
<li>Show the full figure head to toe with space around the feet</li>
<li>Plain mid-grey background, no shadow</li>
</ul>
</div></section>

<section id="rig" class="band"><div class="wrap">
<h2>One rig for every shot</h2>
<p class="lede">Every portrait and full figure is lit the same way, so the art sits together on the backglass and matches the game's lights and post-processing.</p>
<div class="rig">
<div><i style="background:#ffb46b"></i><span><b>Key</b>: hard warm tungsten from high left</span></div>
<div><i style="background:repeating-linear-gradient(-24deg,#ffb46b 0 5px,#120406 5px 10px)"></i><span><b>Gobo</b>: venetian-blind slats across subject and wall</span></div>
<div><i style="background:#2ec4c9"></i><span><b>Rim</b>: cool teal neon from behind</span></div>
<div><i style="background:#e0372e"></i><span><b>Fill</b>: low red paper lantern</span></div>
<div><i style="background:radial-gradient(#cdb99a,#3a0a12)"></i><span><b>Haze</b>: smoke glowing in the beams</span></div>
<div><i style="background:#0a0607"></i><span><b>Blacks</b>: deep and inky, never lifted</span></div>
<div><i style="background:linear-gradient(135deg,#b3122e 50%,#29b8a5 50%)"></i><span><b>Grade</b>: crimson and jade, soft halation, 35mm grain</span></div>
<div><i style="background:#808080"></i><span><b>Turnaround</b>: mid-grey seamless, flat even light</span></div>
</div>
</div></section>

<div class="bar"><div class="tools">
<input type="search" id="q" placeholder="Search name, heritage, stratum, role" aria-label="Search the cast">
<button type="button" class="chip" data-g="all" aria-pressed="true">All</button>
<button type="button" class="chip" data-g="champion" aria-pressed="false">Champions</button>
<button type="button" class="chip" data-g="muse" aria-pressed="false">Muses</button>
<button type="button" class="chip" data-g="syndicate" aria-pressed="false">Syndicate</button>
<button type="button" class="chip" data-g="set" aria-pressed="false">Sets</button>
<label class="hd"><input type="checkbox" id="hidedone"> Hide finished</label>
<span class="prog" id="prog"></span>
</div></div>

${GROUPS.map((grp) => `<section id="${grp.key}" class="band grp" data-g="${grp.key}"><div class="wrap">
<h2>${esc(grp.title)}</h2>
<p class="lede">${esc(grp.blurb)}</p>
<div class="grid">${g(grp.key).map(card).join('\n')}</div>
</div></section>`).join('\n')}

<section id="sets" class="band grp" data-g="set"><div class="wrap">
<h2>Toys and sets</h2>
<p class="lede">Reference images for the 3D table toys and the two big environment paintings. The toys are shown on grey so they can go straight to image-to-3D; the environments are flat lit for texturing.</p>
<div class="grid">${sets.map(setCard).join('\n')}</div>
</div></section>

<section id="rules" class="band"><div class="wrap">
<h2>House rules for every image</h2>
<div class="rules">
<p><b>Adults only.</b> Every character is 22 or older, and every prompt states the age and “adult woman” or “adult man”. Keep it that way in any edit.</p>
<p><b>Glamour, not explicit.</b> Period-poster and red-carpet sensuality: silk, slits, bare shoulders and backs, furs, pearls, sweat-sheen and tattoos. No nudity, no lingerie-only looks.</p>
<p><b>Fictional people.</b> Names and faces are invented. Never prompt with a real person's name or “looks like” a celebrity, and reject results that read as a known face.</p>
<p><b>Dignity for every heritage.</b> Garments and ornaments are described accurately and worn with pride, never as costume jokes, and no one is a sinister or exotic stereotype. Even the Syndicate argue from grief and conviction.</p>
<p><b>No text in the image.</b> Titles, names and numbers are drawn by the game, so regenerate any image with lettering, signage or watermarks.</p>
<p><b>Files.</b> Save PNGs at the paths shown. The game reads assets/cast/manifest.json and swaps out each placeholder silhouette as its file appears.</p>
</div>
</div></section>
<footer>Generated from docs/art/cast.json by tools/artbook/build.mjs. Full rig, references and workflow are in docs/art/ART_BIBLE.md.</footer>

<script>
{
  const KEY = 'pinwar-artbook-done-v1';
  let done = {};
  try { done = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (e) { done = {}; }
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(done)); } catch (e) {} };
  const boxes = [...document.querySelectorAll('.done input')];
  const cards = [...document.querySelectorAll('.card')];
  const sections = [...document.querySelectorAll('.grp')];
  const q = document.getElementById('q');
  const hide = document.getElementById('hidedone');
  const prog = document.getElementById('prog');
  let group = 'all';
  const paint = () => {
    for (const b of boxes) { b.checked = !!done[b.dataset.k]; b.closest('.pr').classList.toggle('ok', b.checked); }
    const n = boxes.filter((b) => b.checked).length;
    prog.textContent = n + ' of ' + boxes.length + ' images done';
  };
  const filter = () => {
    const t = q.value.trim().toLowerCase();
    for (const c of cards) {
      const finished = [...c.querySelectorAll('.done input')].every((b) => b.checked);
      const show = (group === 'all' || c.dataset.g === group) && (!t || c.dataset.s.includes(t) || c.id.includes(t)) && !(hide.checked && finished);
      c.classList.toggle('hide', !show);
    }
    for (const s of sections) s.classList.toggle('hide', !s.querySelector('.card:not(.hide)'));
  };
  for (const b of boxes) b.addEventListener('change', () => { done[b.dataset.k] = b.checked; if (!b.checked) delete done[b.dataset.k]; save(); paint(); filter(); });
  for (const ch of document.querySelectorAll('.chip')) ch.addEventListener('click', () => {
    group = ch.dataset.g;
    for (const o of document.querySelectorAll('.chip')) o.setAttribute('aria-pressed', String(o === ch));
    filter();
  });
  q.addEventListener('input', filter);
  hide.addEventListener('change', filter);
  for (const btn of document.querySelectorAll('.cp')) btn.addEventListener('click', async () => {
    const pr = btn.closest('.pr');
    const text = pr.querySelector('.pt').textContent;
    const label = btn.textContent;
    try {
      await navigator.clipboard.writeText(text);
      btn.textContent = 'Copied'; btn.classList.add('ok');
    } catch (e) {
      const d = pr.querySelector('details'); d.open = true;
      const r = document.createRange(); r.selectNodeContents(pr.querySelector('.pt'));
      const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
      btn.textContent = 'Selected: press Copy';
    }
    setTimeout(() => { btn.textContent = label; btn.classList.remove('ok'); }, 1600);
  });
  paint(); filter();
}
</script>
</body>
</html>
`;
writeFileSync(p('docs/art/artbook.html'), html);
console.log(`wrote docs/art/cast.json, CAST.md, artbook.html (${(html.length / 1024).toFixed(0)} KB), assets/cast/manifest.json`);
