"""Consolidate generated cast art and build the web copies the game loads.

    uv run -q --with pillow python tools/cast/organize.py        (or: npm run cast)

Art arrives as zips or loose folders, often extracted one level too deep
(assets/cast/<batch>/assets/cast/<id>/portrait.png). This script:

1. Finds every <id>/<shot>.png for a known cast id anywhere under assets/, in folders or zips.
2. Puts the newest copy at the canonical path assets/cast/<id>/<shot>.png (the path in the art book).
   A loose copy is moved there. A zip member is extracted there. Zips are never changed, so nothing
   is lost; a loose copy byte-identical to the canonical file is removed as a duplicate.
3. Writes public/cast/<id>/portrait.webp (768x1024) for every portrait, when its source changed.
4. Writes src/content/cast-data.json: the cast from docs/art/cast.json (minus the image prompts),
   with the web paths of the art that exists.
"""
from __future__ import annotations

import json
import os
import re
import sys
import time
import zipfile
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
ASSETS = ROOT / 'assets'
CAST_DIR = ASSETS / 'cast'
PUBLIC = ROOT / 'public' / 'cast'
DATA_OUT = ROOT / 'src' / 'content' / 'cast-data.json'
SHOTS = ('portrait', 'full', 'turnaround')
PORTRAIT_WEB = (768, 1024)

cast = json.loads((ROOT / 'docs' / 'art' / 'cast.json').read_text())
known = {c['id'] for c in cast['characters']}
pat = re.compile(r'(?:^|/)([a-z0-9-]+)/(' + '|'.join(SHOTS) + r')\.png$')


def canonical(cid: str, shot: str) -> Path:
    return CAST_DIR / cid / f'{shot}.png'


def same_bytes(a: Path, data: bytes) -> bool:
    return a.exists() and a.stat().st_size == len(data) and a.read_bytes() == data


# ---------------------------------------------------------------- 1. gather candidates
# key -> list of (mtime, kind, ref) ; kind 'file' ref=Path, kind 'zip' ref=(zip Path, member name)
cands: dict[tuple[str, str], list] = {}
for p in ASSETS.rglob('*.png'):
    m = pat.search(p.relative_to(ASSETS).as_posix())
    if m and m.group(1) in known and p != canonical(m.group(1), m.group(2)):
        cands.setdefault((m.group(1), m.group(2)), []).append((p.stat().st_mtime, 'file', p))
for z in ASSETS.rglob('*.zip'):
    with zipfile.ZipFile(z) as zf:
        for info in zf.infolist():
            m = pat.search(info.filename)
            if m and m.group(1) in known:
                t = time.mktime(info.date_time + (0, 0, -1))
                cands.setdefault((m.group(1), m.group(2)), []).append((t, 'zip', (z, info.filename)))

# ---------------------------------------------------------------- 2. consolidate
moved = extracted = dupes = 0
for (cid, shot), lst in sorted(cands.items()):
    dst = canonical(cid, shot)
    lst.sort(key=lambda c: c[0], reverse=True)
    t, kind, ref = lst[0]
    if not dst.exists() or t > dst.stat().st_mtime + 1:
        dst.parent.mkdir(parents=True, exist_ok=True)
        if kind == 'file':
            if not same_bytes(dst, ref.read_bytes()):
                os.replace(ref, dst)
                moved += 1
        else:
            z, name = ref
            with zipfile.ZipFile(z) as zf:
                data = zf.read(name)
            if not same_bytes(dst, data):
                dst.write_bytes(data)
                os.utime(dst, (t, t))
                extracted += 1
    # remove loose copies identical to the canonical file (their zip, if any, still holds them)
    for _, k, r in lst:
        if k == 'file' and r.exists() and same_bytes(dst, r.read_bytes()):
            r.unlink()
            dupes += 1

# runtime json copies that came with the zips are superseded by cast-data.json
for p in CAST_DIR.rglob('pinwar-cast-runtime.json'):
    p.unlink()
    dupes += 1
# prune directories the moves emptied
for d in sorted((p for p in CAST_DIR.rglob('*') if p.is_dir()), key=lambda p: len(p.parts), reverse=True):
    if not any(d.iterdir()):
        d.rmdir()

# ---------------------------------------------------------------- 3. web copies
# Zip timestamps can lie (they are local time, often in the future), so a copy is rebuilt when its
# source's size or mtime differs from the one recorded when it was made.
STAMPS = CAST_DIR / '.web-stamps.json'
stamps = json.loads(STAMPS.read_text()) if STAMPS.exists() else {}
made = 0
for cid in sorted(known):
    src = canonical(cid, 'portrait')
    out = PUBLIC / cid / 'portrait.webp'
    if not src.exists():
        continue
    sig = f'{src.stat().st_size}:{int(src.stat().st_mtime)}:{PORTRAIT_WEB[0]}x{PORTRAIT_WEB[1]}'
    if out.exists() and stamps.get(cid) == sig:
        continue
    stamps[cid] = sig
    out.parent.mkdir(parents=True, exist_ok=True)
    im = Image.open(src).convert('RGB')
    # centre-crop to exactly 3:4, then resize
    w, h = im.size
    tw = min(w, round(h * 3 / 4))
    th = round(tw * 4 / 3)
    im = im.crop(((w - tw) // 2, (h - th) // 2, (w - tw) // 2 + tw, (h - th) // 2 + th))
    im = im.resize(PORTRAIT_WEB, Image.LANCZOS)
    im.save(out, 'WEBP', quality=84, method=6)
    made += 1
STAMPS.write_text(json.dumps(stamps, indent=1) + '\n')

# ---------------------------------------------------------------- 4. runtime data
dyn = cast['world']['dynasties']
dyn_names = [d['name'] if isinstance(d, dict) else d for d in dyn]
chars = []
for c in cast['characters']:
    art = {}
    if (PUBLIC / c['id'] / 'portrait.webp').exists():
        art['portrait'] = f"cast/{c['id']}/portrait.webp"
    dname = c.get('dynasty')
    chars.append({
        'id': c['id'], 'group': c['group'], 'slot': c['slot'],
        'name': c['name'], 'nativeName': c.get('nativeName', ''), 'gender': c.get('gender', ''),
        'role': c['role'], 'epithet': c['epithet'],
        'age': c['age'], 'heritage': c['heritage'], 'stratum': c['stratum'], 'occupation': c['occupation'],
        'dynasty': dyn_names.index(dname) if dname in dyn_names else (dname if isinstance(dname, int) else 0),
        'case': c['case'], 'bio': c['bio'], 'motivation': c['motivation'],
        'palette': [p['hex'] for p in c['look']['palette']],
        'art': art,
    })
world = {k: cast['world'][k] for k in ('title', 'logline') if k in cast['world']}
DATA_OUT.write_text(json.dumps({'_note': 'Generated by tools/cast/organize.py from docs/art/cast.json. Do not edit.',
                                'world': world, 'characters': chars}, ensure_ascii=False, indent=1) + '\n')

have = sorted(c['id'] for c in chars if c['art'])
print(f'moved {moved}, extracted {extracted}, removed {dupes} duplicates, wrote {made} web portraits')
print(f'{len(have)}/{len(chars)} characters have portraits: {", ".join(have)}')
missing_full = [cid for cid in have if not canonical(cid, 'full').exists()]
if missing_full:
    print('portrait but no full figure:', ', '.join(missing_full), file=sys.stderr)
