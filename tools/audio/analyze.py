#!/usr/bin/env python3
"""Analyze a PinWar audio capture (float32 stereo WAV + .events.json from `pwctl audio`).

Run with an isolated, throwaway environment (no global installs):
    uv run --with numpy,scipy,matplotlib python -I tools/audio/analyze.py captures/x.wav [--out report_prefix]

Outputs <prefix>.png (spectrograms, ILD track, event markers) and <prefix>.json (metrics), and
prints a summary. Per-event metrics are computed in a window starting at the event time:
  ild_db      20*log10(rms_R / rms_L); positive = louder in the right ear
  f0          strongest spectral peak (parabolic-interpolated), Hz
  centroid    spectral centroid, Hz (brightness)
  level_db    RMS level (both channels) in dBFS
Checks:
  * ILD sign agrees with event azimuth (az > +10 deg -> right louder) for isolated events
  * f0 vs hp (impacts) should fall as hp rises  (Spearman rho < 0)
  * centroid vs speed (impacts) should rise with speed (Spearman rho > 0)
"""
import argparse
import json
import math
import os
import sys

import numpy as np
from scipy.io import wavfile
from scipy import signal, stats

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt


def rms(x):
    return float(np.sqrt(np.mean(np.square(x)) + 1e-20))


def spectrum_metrics(x, sr, pre=None):
    """Peak frequency + spectral centroid of x. If `pre` (audio just before the onset) is given, its
    power spectrum is subtracted first, so continuous beds (squadron drone, music) don't win the peak."""
    if len(x) < 64:
        return None, None
    w = np.hanning(len(x))
    n = int(2 ** math.ceil(math.log2(len(x) * 4)))
    P = np.abs(np.fft.rfft(x * w, n)) ** 2
    if pre is not None and len(pre) == len(x):
        Pp = np.abs(np.fft.rfft(pre * w, n)) ** 2
        P = np.maximum(P - 1.5 * Pp, 0.0)
    X = np.sqrt(P)
    f = np.fft.rfftfreq(n, 1 / sr)
    band = (f > 30) & (f < 12000)
    Xb, fb = X[band], f[band]
    if Xb.max() <= 0:
        return None, None
    i = int(np.argmax(Xb))
    # parabolic interpolation on log magnitude
    if 0 < i < len(Xb) - 1:
        a, b, c = np.log(Xb[i - 1] + 1e-12), np.log(Xb[i] + 1e-12), np.log(Xb[i + 1] + 1e-12)
        p = 0.5 * (a - c) / (a - 2 * b + c + 1e-12)
        df = fb[1] - fb[0]
        f0 = fb[i] + p * df
    else:
        f0 = fb[i]
    centroid = float(np.sum(fb * Xb ** 2) / np.sum(Xb ** 2))
    return float(f0), centroid


CONTINUOUS = {"squadron", "ambient"}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("wav")
    ap.add_argument("--events", default=None)
    ap.add_argument("--out", default=None)
    ap.add_argument("--win", type=float, default=0.09, help="analysis window per event (s)")
    ap.add_argument("--iso", type=float, default=0.07, help="isolation: no other event within this many s")
    args = ap.parse_args()

    sr, data = wavfile.read(args.wav)
    data = data.astype(np.float64)
    if data.ndim == 1:
        data = np.stack([data, data], axis=1)
    L, R = data[:, 0], data[:, 1]
    dur = len(L) / sr

    ev_path = args.events or (os.path.splitext(args.wav)[0] + ".events.json")
    meta = {"events": []}
    if os.path.exists(ev_path):
        with open(ev_path) as fh:
            meta = json.load(fh)
    events = sorted(meta.get("events", []), key=lambda e: e["t"])

    prefix = args.out or os.path.splitext(args.wav)[0]

    # ---- per-event metrics
    times = np.array([e["t"] for e in events]) if events else np.zeros(0)
    continuous = np.array([e.get("type") in CONTINUOUS for e in events], dtype=bool)
    rows = []
    for k, e in enumerate(events):
        t0 = max(0.0, e["t"])
        win = float(e.get("dur", args.win)) if e.get("type") == "testTone" else args.win
        a, b = int(t0 * sr), int(min(dur, t0 + win) * sr)
        if b - a < 64:
            continue
        seg_l, seg_r = L[a:b], R[a:b]
        rl, rr = rms(seg_l), rms(seg_r)
        pa = a - (b - a) - int(0.005 * sr)
        pre = 0.5 * (L[pa:a - int(0.005 * sr)] + R[pa:a - int(0.005 * sr)]) if pa >= 0 else None
        f0, cen = spectrum_metrics(0.5 * (seg_l + seg_r), sr, pre)
        others = np.abs(times - e["t"])
        others[k] = 1e9
        others[continuous] = 1e9  # continuous voices (squadron telemetry) don't break isolation
        isolated = bool(others.min() > args.iso) if len(times) > 1 else True
        rows.append({
            "i": k, "t": round(e["t"], 4), "type": e.get("type"),
            "az": e.get("azEx", e.get("az")), "azTrue": e.get("az"), "el": e.get("el"), "dist": e.get("dist"),
            "hp": e.get("hp"), "speed": e.get("speed"), "f0_intended": e.get("f0"),
            "ild_db": round(20 * math.log10(rr / rl), 2),
            "level_db": round(20 * math.log10(math.sqrt(0.5 * (rl * rl + rr * rr))), 2),
            "f0": None if f0 is None else round(f0, 1),
            "centroid": None if cen is None else round(cen, 1),
            "isolated": isolated,
        })

    # ---- checks
    checks = {}
    lat = [r for r in rows if r["isolated"] and r["type"] not in CONTINUOUS and r["az"] is not None and abs(r["az"]) > 10 and r["level_db"] > -60]
    # Continuous voices: does the formation's ILD follow its (perceived) azimuth over time?
    sq = [r for r in rows if r["type"] == "squadron" and r["az"] is not None and r["level_db"] > -60]
    if len(sq) > 5 and np.std([r["az"] for r in sq]) > 1:
        checks["squadron_ild_vs_az_spearman"] = round(float(stats.spearmanr([r["az"] for r in sq], [r["ild_db"] for r in sq]).statistic), 3)
        checks["squadron_n"] = len(sq)
    if lat:
        agree = [r for r in lat if (r["ild_db"] > 0) == (r["az"] > 0)]
        checks["ild_sign_agreement"] = {"n": len(lat), "agree": len(agree), "pct": round(100 * len(agree) / len(lat), 1)}
        azs = np.array([r["az"] for r in lat]); ilds = np.array([r["ild_db"] for r in lat])
        if len(lat) > 2 and np.std(azs) > 0:
            checks["ild_vs_az_spearman"] = round(float(stats.spearmanr(azs, ilds).statistic), 3)
    imp = [r for r in rows if r["type"] == "blockHit" and r["isolated"] and (r["hp"] or 0) > 0 and r["f0"] is not None]
    if len(imp) > 3:
        checks["impact_f0_vs_hp_spearman"] = round(float(stats.spearmanr([r["hp"] for r in imp], [r["f0"] for r in imp]).statistic), 3)
    imps = [r for r in imp if r["speed"] is not None]
    if len(imps) > 3 and np.std([r["speed"] for r in imps]) > 0:
        checks["impact_centroid_vs_speed_spearman"] = round(float(stats.spearmanr([r["speed"] for r in imps], [r["centroid"] for r in imps]).statistic), 3)

    by_type = {}
    for r in rows:
        by_type.setdefault(r["type"], 0)
        by_type[r["type"]] += 1

    summary = {
        "file": args.wav, "sampleRate": sr, "seconds": round(dur, 3),
        "peak": round(float(np.max(np.abs(data))), 4),
        "rms_L_db": round(20 * math.log10(rms(L)), 2), "rms_R_db": round(20 * math.log10(rms(R)), 2),
        "events": len(events), "events_by_type": by_type, "checks": checks,
    }

    # ---- figure
    fig, axes = plt.subplots(3, 1, figsize=(14, 9), sharex=True, gridspec_kw={"height_ratios": [3, 3, 2]})
    for ax, ch, name in ((axes[0], L, "Left"), (axes[1], R, "Right")):
        f, t, S = signal.spectrogram(ch, sr, nperseg=1024, noverlap=768)
        ax.pcolormesh(t, f, 10 * np.log10(S + 1e-14), shading="auto", cmap="magma", vmin=-130, vmax=-30)
        ax.set_yscale("symlog", linthresh=200)
        ax.set_ylim(40, sr / 2)
        ax.set_ylabel(f"{name} Hz")
    hop = int(0.01 * sr)
    n = len(L) // hop
    lt = np.array([rms(L[i * hop:(i + 1) * hop]) for i in range(n)])
    rt = np.array([rms(R[i * hop:(i + 1) * hop]) for i in range(n)])
    tt = np.arange(n) * hop / sr
    axes[2].plot(tt, 20 * np.log10(lt + 1e-9), lw=0.8, label="L dBFS", color="#4ea3ff")
    axes[2].plot(tt, 20 * np.log10(rt + 1e-9), lw=0.8, label="R dBFS", color="#ff6b6b")
    axes[2].set_ylim(-80, 0)
    axes[2].set_ylabel("level dB")
    axes[2].set_xlabel("seconds")
    for e in events:
        az = e.get("azEx", e.get("az"))
        col = "#ffffff" if az is None else ("#ff6b6b" if az > 10 else ("#4ea3ff" if az < -10 else "#cccccc"))
        for ax in axes:
            ax.axvline(e["t"], color=col, lw=0.4, alpha=0.5)
    axes[2].legend(loc="upper right", fontsize=8)
    axes[0].set_title(f"{os.path.basename(args.wav)} — event markers: red=right, blue=left, grey=center")
    fig.tight_layout()
    fig.savefig(prefix + ".png", dpi=90)

    with open(prefix + ".report.json", "w") as fh:
        json.dump({"summary": summary, "events": rows}, fh, indent=1)
    print(json.dumps(summary, indent=2))
    print(f"wrote {prefix}.png and {prefix}.report.json")


if __name__ == "__main__":
    sys.exit(main())
