"""Build the game's music bed from freely licensed guqin recordings on Wikimedia Commons.

    uv run -q --with numpy python tools/music/build.py        (or: npm run music)

1. Downloads each original (Ogg Vorbis) into assets/music/src/ (cached; delete a file to fetch it again).
2. Cleans it with ffmpeg:
   - a high-pass at 38 Hz removes the DC offset of the 2006 sessions (+0.07, about -23 dBFS) and rumble;
     the qin's lowest string is about 64 Hz, so the instrument is untouched;
   - a narrow notch at the measured mains-hum frequency (about 50 Hz), applied only when the hum stands
     well above the surrounding noise;
   - trims the silence at each end, keeps the natural decay, and fades in and out;
   - normalizes every track to the same loudness (-18 LUFS), with a limiter for the pluck peaks.
3. Encodes AAC in .m4a with the moov atom first, so browsers can stream it with range requests:
   64 kb/s for the mono 2006 sessions, 96 kb/s for the stereo 2013 sessions. Safari, Chrome and
   Firefox all play this format.
4. Measures each processed track's tuning offset (cents from A440) and its best-fitting anhemitonic
   pentatonic set, from note fundamentals (overtones are discarded). The game uses these values to
   play its own musical cues in the same tuning and scale as the piece that is playing.
5. Writes public/music/<id>.m4a, public/music/manifest.json and public/music/CREDITS.md.

The recordings are by Charlie Huang (Charles R Tsua), released under CC BY 2.5 or CC BY-SA 3.0. Those
licenses require credit, a link to the license, and a note of the changes made; CREDITS.md and the
in-game "now playing" caption provide them. The processed CC BY-SA files stay under CC BY-SA 3.0.
"""
from __future__ import annotations

import json
import subprocess
import sys
import urllib.parse
import urllib.request
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / 'assets' / 'music' / 'src'
OUT = ROOT / 'public' / 'music'
UA = 'pinwar-music-build/1.0 (game asset build script)'
TARGET_LUFS = -18.0
LIMIT = 0.84  # about -1.5 dBFS

BY25 = ('CC BY 2.5', 'https://creativecommons.org/licenses/by/2.5/')
BYSA3 = ('CC BY-SA 3.0', 'https://creativecommons.org/licenses/by-sa/3.0/')

# Playlist order: the first track opens the game; later ones are shuffled.
TRACKS = [
    dict(id='pingsha-luoyan', file='Pingsha Luoyan.ogg', title='Wild Geese Descending on the Sandbank',
         titleZh='平沙落雁', score="Jiao'an Qinpu (1868)", recorded='23 April 2006', license=BY25),
    dict(id='zuiyu-changwan', file='Guqin-Zuiyu Changwan.ogg', title='The Evening Song of the Drunken Fisherman',
         titleZh='醉漁唱晚', score='Tianwen Ge Qinpu (1876)', recorded='6 October 2013', license=BYSA3),
    dict(id='liu-shui', file='Liu Shui.ogg', title='Flowing Water (Sichuan style)',
         titleZh='流水', score='Tianwen Ge Qinpu (1876)', recorded='15 April 2006', license=BY25),
    dict(id='yangguan-sandie', file='Guqin-Yangguan Sandie.ogg', title='Three Refrains on the Yang Pass Theme',
         titleZh='陽關三疊', score='Qinxue Rumen (1867)', recorded='6 October 2013', license=BYSA3),
    dict(id='kongzi-duyi', file='Kongzi Duyi.ogg', title='Confucius Reads the Book of Changes',
         titleZh='孔子讀易', score='Tianwen Ge Qinpu (1876)', recorded='15 April 2006', license=BY25),
]
PERFORMER = 'Charlie Huang (Charles R Tsua)'
NOTE_NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B']


def commons_page(file: str) -> str:
    return 'https://commons.wikimedia.org/wiki/File:' + urllib.parse.quote(file.replace(' ', '_'))


def download(file: str) -> Path:
    dst = SRC / file.replace(' ', '_')
    if dst.exists() and dst.stat().st_size > 0:
        return dst
    api = ('https://commons.wikimedia.org/w/api.php?action=query&prop=imageinfo&iiprop=url&format=json&titles='
           + urllib.parse.quote('File:' + file))
    req = urllib.request.Request(api, headers={'User-Agent': UA})
    info = json.load(urllib.request.urlopen(req, timeout=30))
    url = next(iter(info['query']['pages'].values()))['imageinfo'][0]['url']
    print(f'  downloading {url}')
    req = urllib.request.Request(url, headers={'User-Agent': UA})
    data = urllib.request.urlopen(req, timeout=120).read()
    dst.parent.mkdir(parents=True, exist_ok=True)
    dst.write_bytes(data)
    return dst


def decode(path: Path, af: str | None = None, sr: int = 22050, extra: list[str] | None = None) -> np.ndarray:
    cmd = ['ffmpeg', '-v', 'error', *(extra or []), '-i', str(path)]
    if af:
        cmd += ['-af', af]
    cmd += ['-ac', '1', '-ar', str(sr), '-f', 'f32le', '-']
    return np.frombuffer(subprocess.run(cmd, capture_output=True, check=True).stdout, np.float32).astype(np.float64)


def probe(path: Path) -> dict:
    out = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'stream=channels:format=duration',
                          '-of', 'json', str(path)], capture_output=True, check=True, text=True).stdout
    j = json.loads(out)
    return {'channels': j['streams'][0]['channels'], 'duration': float(j['format']['duration'])}


def quiet_frames(x: np.ndarray, sr: int, pct: float = 10) -> np.ndarray:
    w = int(0.1 * sr)
    n = len(x) // w
    fr = x[: n * w].reshape(n, w)
    rms = np.sqrt((fr ** 2).mean(1))
    return fr[rms <= np.percentile(rms, pct)].ravel()


def hum(x: np.ndarray, sr: int) -> tuple[float, float]:
    """Mains-hum frequency near 50 Hz and its prominence (dB above neighbouring bins), in quiet frames."""
    q = quiet_frames(x - x.mean(), sr)[: sr * 40]
    spec = np.abs(np.fft.rfft(q * np.hanning(len(q))))
    fq = np.fft.rfftfreq(len(q), 1 / sr)
    m = (fq > 47.5) & (fq < 52.5)
    i = int(np.argmax(spec[m]))
    nb = ((fq > 38) & (fq < 45)) | ((fq > 55) & (fq < 60))
    return float(fq[m][i]), float(20 * np.log10(spec[m][i] / np.median(spec[nb])))


def active_span(x: np.ndarray, sr: int) -> tuple[float, float]:
    w = int(0.05 * sr)
    n = len(x) // w
    rms = 20 * np.log10(np.sqrt((x[: n * w].reshape(n, w) ** 2).mean(1)) + 1e-12)
    on = np.where(rms > np.percentile(rms, 95) - 32)[0]
    start = max(0.0, on[0] * 0.05 - 0.25)
    end = min(len(x) / sr, (on[-1] + 1) * 0.05 + 2.5)
    return start, end


def loudness(path: Path, af: str) -> float:
    r = subprocess.run(['ffmpeg', '-hide_banner', '-nostats', '-i', str(path), '-af', af + ',ebur128=framelog=quiet',
                        '-f', 'null', '-'], capture_output=True, text=True)
    for line in reversed(r.stderr.splitlines()):
        line = line.strip()
        if line.startswith('I:') and 'LUFS' in line:
            return float(line.split()[1])
    raise RuntimeError('no loudness reading:\n' + r.stderr[-800:])


def key(x: np.ndarray, sr: int) -> dict:
    """Tuning offset and best anhemitonic pentatonic set, from note fundamentals (overtones discarded)."""
    n, hop = 8192, 2048
    win = np.hanning(n)
    ff = np.fft.rfftfreq(n, 1 / sr)
    sel = (ff > 55) & (ff < 2000)
    fsel = ff[sel]
    cents, weights = [], []
    for s in range(0, len(x) - n, hop):
        spec = np.abs(np.fft.rfft(x[s:s + n] * win))[sel]
        if spec.max() < 1e-3:
            continue
        thr = spec.max() * 0.08
        idx = np.where((spec[1:-1] > spec[:-2]) & (spec[1:-1] > spec[2:]) & (spec[1:-1] > thr))[0] + 1
        peaks = []
        for i in idx:
            a, b, c = spec[i - 1], spec[i], spec[i + 1]
            d = 0.5 * (a - c) / (a - 2 * b + c)
            peaks.append((fsel[i] + d * (sr / n), b))
        peaks.sort()
        fund: list[tuple[float, float]] = []
        for f, a in peaks:
            if any(abs(f / (k * g) - 1) < 0.015 and ga > 0.25 * a for g, ga in fund for k in (2, 3, 4, 5, 6)):
                continue
            fund.append((f, a))
        for f, a in fund:
            cents.append(1200 * np.log2(f / 440.0) + 900)  # cents above C
            weights.append(a)
    cw = np.array(cents) % 1200
    pcs = np.zeros(1200)
    np.add.at(pcs, cw.astype(int) % 1200, np.array(weights))
    k = np.arange(1200)
    off = float(np.angle((pcs * np.exp(2j * np.pi * k / 100)).sum()) / (2 * np.pi) * 100)
    chroma = np.array([pcs[np.abs(((k - (c * 100 + off)) + 600) % 1200 - 600) < 50].sum() for c in range(12)])
    chroma /= chroma.sum()
    gong = max(range(12), key=lambda t: sum(chroma[(t + d) % 12] for d in (0, 2, 4, 7, 9)))
    scale = sorted((gong + d) % 12 for d in (0, 2, 4, 7, 9))
    fit = float(sum(chroma[p] for p in scale))
    return {'tuneCents': round(off, 1), 'scale': scale, 'gong': gong, 'scaleFit': round(fit, 2)}


def build(t: dict) -> dict:
    src = download(t['file'])
    info = probe(src)
    raw = decode(src, sr=8000)
    hz, prom = hum(raw, 8000)
    filters = ['highpass=f=38:poles=2']
    if prom > 15:  # the 2006 sessions: about 25 dB; the 2013 sessions: under 15 dB
        filters += [f'bandreject=f={hz:.2f}:width_type=h:width=3.5'] * 2
    clean = ','.join(filters)
    x = decode(src, clean)
    start, end = active_span(x, 22050)
    dur = end - start
    trim = f'atrim=start={start:.2f}:end={end:.2f},asetpts=PTS-STARTPTS'
    fades = f'afade=t=in:d=0.4,afade=t=out:st={dur - 2.5:.2f}:d=2.5'
    chain = f'{clean},{trim},{fades}'
    lufs = loudness(src, chain)
    gain = TARGET_LUFS - lufs
    final = f'{chain},volume={gain:.2f}dB,alimiter=limit={LIMIT}:attack=3:release=60:level=false'
    stereo = info['channels'] >= 2
    dst = OUT / f"{t['id']}.m4a"
    enc = ['-c:a', 'aac_at', '-b:a', '96k' if stereo else '64k']
    cmd = ['ffmpeg', '-v', 'error', '-y', '-i', str(src), '-af', final, '-ar', '44100', *enc,
           '-movflags', '+faststart', '-map_metadata', '-1',
           '-metadata', f"title={t['titleZh']} {t['title']}", '-metadata', f'artist={PERFORMER}',
           '-metadata', f"copyright={t['license'][0]} {t['license'][1]}", str(dst)]
    if subprocess.run(cmd).returncode != 0:  # no AudioToolbox (not macOS): ffmpeg's own AAC encoder
        cmd[cmd.index('aac_at')] = 'aac'
        subprocess.run(cmd, check=True)
    out = decode(dst)
    k = key(out, 22050)
    out_lufs = loudness(dst, 'anull')
    print(f"  {t['id']}: {dur / 60:4.1f} min, hum {hz:.2f} Hz +{prom:.0f} dB{' (notched)' if prom > 15 else ''}, "
          f"gain {gain:+.1f} dB -> {out_lufs:.1f} LUFS, tuning {k['tuneCents']:+.0f} c, "
          f"scale {' '.join(NOTE_NAMES[p] for p in k['scale'])} (fit {k['scaleFit']}), {dst.stat().st_size // 1024} KB")
    return {
        'id': t['id'], 'file': f"music/{t['id']}.m4a", 'title': t['title'], 'titleZh': t['titleZh'],
        'performer': PERFORMER, 'instrument': 'guqin', 'score': t['score'], 'recorded': t['recorded'],
        'license': t['license'][0], 'licenseUrl': t['license'][1], 'source': commons_page(t['file']),
        'duration': round(dur, 2), 'lufs': round(out_lufs, 1), **k,
        'changes': 'DC offset and rumble removed' + (', mains hum notched' if prom > 15 else '')
                   + ', silence trimmed, faded, loudness-normalized, encoded to AAC',
    }


def credits(manifest: list[dict]) -> str:
    lines = [
        '# Music credits',
        '',
        'All music in PinWar is solo guqin (seven-string zither) played by **Charlie Huang (Charles R Tsua)**,',
        'recorded at Shaoyun Xuan, Birmingham, UK, and published by him on Wikimedia Commons.',
        'The compositions are traditional; the scores used are 19th-century qin handbooks.',
        '',
        'The files here were changed from the originals: DC offset and rumble removed, mains hum notched',
        '(2006 recordings), silence trimmed, faded in and out, loudness-normalized, and encoded to AAC.',
        'Each file keeps the license of its original. The CC BY-SA 3.0 files are shared under CC BY-SA 3.0.',
        '',
        '| Piece | Score | Recorded | License | Original |',
        '|---|---|---|---|---|',
    ]
    for m in manifest:
        lines.append(f"| {m['titleZh']} *{m['title']}* | {m['score']} | {m['recorded']} | "
                     f"[{m['license']}]({m['licenseUrl']}) | [Wikimedia Commons]({m['source']}) |")
    lines.append('')
    return '\n'.join(lines)


def main() -> int:
    OUT.mkdir(parents=True, exist_ok=True)
    manifest = []
    for t in TRACKS:
        print(t['id'])
        manifest.append(build(t))
    (OUT / 'manifest.json').write_text(json.dumps({'tracks': manifest}, ensure_ascii=False, indent=2) + '\n')
    (OUT / 'CREDITS.md').write_text(credits(manifest))
    total = sum((OUT / f"{m['id']}.m4a").stat().st_size for m in manifest)
    print(f"{len(manifest)} tracks, {sum(m['duration'] for m in manifest) / 60:.1f} min, {total / 1e6:.1f} MB -> {OUT}")
    return 0


if __name__ == '__main__':
    sys.exit(main())
