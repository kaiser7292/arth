"""
Year in Review music - "Utsav", an original, festive piece composed in code, so the app ships
no third-party audio.

    python scripts/make-year-review-music.py            the app's loop: assets/audio/year-review-loop.wav
    python scripts/make-year-review-music.py --promo    a version with an ending, for the promo video:
                                                        build-output/promo/year-review-promo-music.wav (stereo, 44.1 kHz)

D major, 128 BPM, 16 bars (30 seconds):
  A  a drone, a bright santoor figure with echoes, a pad
  B  a dhol in a bhangra-style chaal, claps, tambourine, bouncing octave bass
  C  the bansuri-style hook over a steady kick
  D  the full band: four on the floor, bells, the hook's answer an octave up
Chords: D(add9) - A - Bm7 - G(add9). The loop is made circularly (reverb and echoes wrap round
the end), so it repeats without a seam. Everything is synthesised with numpy: no samples.
"""

import os
import sys
import wave

import numpy as np

PROMO = "--promo" in sys.argv
SR = 44100 if PROMO else 24000
BPM = 128
BEAT = 60 / BPM
BAR = BEAT * 4
rng = np.random.default_rng(2026)

# Bar plan: one section letter per bar; 16 bars at 128 BPM is 30 seconds. The promo has a
# two-bar ending in place of the last two bars.
if PROMO:
    PLAN = ["A"] * 1 + ["B"] * 1 + ["C"] * 8 + ["D"] * 4
    TAIL = 2 * 60 / BPM * 4
else:
    PLAN = ["A"] * 2 + ["B"] * 2 + ["C"] * 8 + ["D"] * 4
    TAIL = 0.0
BARS = len(PLAN)
LENGTH = int(SR * (BAR * BARS + TAIL))
LOOP = not PROMO


def midi(n):
    return 440.0 * 2 ** ((n - 69) / 12)


def t_of(n):
    return np.arange(n) / SR


class Bus:
    """One instrument's track. Notes ringing past the end wrap round (loop) or are cut (promo)."""

    def __init__(self):
        self.x = np.zeros(LENGTH)

    def add(self, sig, start_s, gain=1.0):
        i = int(round(start_s * SR))
        n = len(sig)
        if LOOP:
            i %= LENGTH
            end = i + n
            if end <= LENGTH:
                self.x[i:end] += sig * gain
            else:
                k = LENGTH - i
                self.x[i:] += sig[:k] * gain
                rest = sig[k:]
                while len(rest):
                    m = min(len(rest), LENGTH)
                    self.x[:m] += rest[:m] * gain
                    rest = rest[m:]
        else:
            if i >= LENGTH:
                return
            end = min(LENGTH, i + n)
            self.x[i:end] += sig[: end - i] * gain


def env_adsr(n, a=0.005, d=0.1, s=0.7, r=0.2):
    t = t_of(n)
    dur = n / SR
    e = np.ones(n) * s
    e[t < a] = t[t < a] / a
    m = (t >= a) & (t < a + d)
    e[m] = 1 - (1 - s) * (t[m] - a) / d
    rel = t > dur - r
    e[rel] *= np.clip((dur - t[rel]) / r, 0, 1)
    return e


def fft_filter(x, lo=None, hi=None, circular=LOOP):
    """Gentle low/high-pass in the frequency domain (the whole array at once; wraps round, which a loop wants)."""
    n = len(x)
    X = np.fft.rfft(x)
    f = np.fft.rfftfreq(n, 1 / SR)
    g = np.ones_like(f)
    if hi:
        g *= 1 / np.sqrt(1 + (f / hi) ** 4)
    if lo:
        g *= 1 / np.sqrt(1 + (lo / np.maximum(f, 1e-3)) ** 4)
    return np.fft.irfft(X * g, n)


# ── Instruments ──


def santoor(note, dur=1.6, bright=1.0):
    """A hammered string: bright attack, slightly stretched partials, highs dying first."""
    n = int(SR * dur)
    t = t_of(n)
    f0 = midi(note)
    sig = np.zeros(n)
    for h in range(1, 9):
        fh = f0 * h * (1 + 0.0007 * h * h)
        if fh > SR / 2.2:
            break
        amp = (1 / h ** 0.9) * (bright if h > 2 else 1)
        decay = 2.2 + 1.8 * h
        # Two strings per course, a hair apart: the santoor's shimmer.
        sig += amp * np.exp(-decay * t) * (np.sin(2 * np.pi * fh * t) + 0.7 * np.sin(2 * np.pi * fh * 1.0018 * t + 0.3))
    click = rng.standard_normal(n) * np.exp(-t * 900) * 0.25
    return (sig + click) * np.minimum(1, t / 0.002)


def tanpura(note, dur):
    """A drone string with the buzzing bridge: many partials, each swelling at its own pace."""
    n = int(SR * dur)
    t = t_of(n)
    f0 = midi(note)
    sig = np.zeros(n)
    for h in range(1, 18):
        fh = f0 * h
        if fh > SR / 2.5:
            break
        swell = 0.5 + 0.5 * np.sin(2 * np.pi * (0.13 + 0.05 * h) * t + h)
        sig += (1 / h ** 0.7) * swell * np.sin(2 * np.pi * fh * t + rng.uniform(0, 6.28))
    return sig * np.exp(-0.35 * t) * np.minimum(1, t / 0.03)


def pad(notes, dur, detune=0.004, seed=0):
    """Warm chord: detuned soft saws (few partials), slow attack and release."""
    n = int(SR * dur)
    t = t_of(n)
    r = np.random.default_rng(seed)
    sig = np.zeros(n)
    for note in notes:
        f0 = midi(note)
        for d in (-detune, 0, detune):
            ph = r.uniform(0, 6.28)
            for h in range(1, 7):
                sig += (1 / h ** 1.3) * np.sin(2 * np.pi * f0 * (1 + d) * h * t + ph * h)
    sig /= len(notes) * 3
    return sig * env_adsr(n, a=0.6, d=0.5, s=0.85, r=0.8)


def bass(note, dur):
    n = int(SR * dur)
    t = t_of(n)
    f0 = midi(note)
    sig = np.sin(2 * np.pi * f0 * t) + 0.25 * np.sin(4 * np.pi * f0 * t) + 0.08 * np.sin(6 * np.pi * f0 * t)
    return np.tanh(1.4 * sig) * env_adsr(n, a=0.008, d=0.2, s=0.8, r=0.08)


def flute(notes, gain_env=None):
    """A bansuri-style line: sine with soft overtones, breath, vibrato that grows into long notes,
    and a short glide between notes. `notes` is [(midi, start_beat, beats)] in one phrase."""
    start = notes[0][1]
    end = max(s + b for _, s, b in notes)
    n = int(SR * (end - start) * BEAT + SR * 0.4)
    t = t_of(n)
    freq = np.zeros(n)
    amp = np.zeros(n)
    for k, (note, s, b) in enumerate(notes):
        i0 = int((s - start) * BEAT * SR)
        i1 = int((s - start + b) * BEAT * SR)
        f = midi(note)
        prev = midi(notes[k - 1][0]) if k else f
        glide = min(int(0.06 * SR), i1 - i0)
        seg = np.full(i1 - i0, f)
        seg[:glide] = np.linspace(prev, f, glide)
        freq[i0:i1] = seg
        a = np.ones(i1 - i0)
        a[: int(0.04 * SR)] = np.linspace(0.55, 1, int(0.04 * SR))[: len(a)]
        a[-int(0.03 * SR):] *= np.linspace(1, 0.75, int(0.03 * SR))[: len(a[-int(0.03 * SR):])]
        amp[i0:i1] = a
    last = int((end - start) * BEAT * SR)
    freq[last:] = freq[last - 1]
    amp[last:] = np.linspace(amp[last - 1], 0, n - last)
    # Vibrato comes in a little after each note starts.
    vib_depth = np.zeros(n)
    for _, s, b in notes:
        i0 = int((s - start) * BEAT * SR)
        i1 = int((s - start + b) * BEAT * SR)
        ramp = np.clip((t_of(i1 - i0) - 0.18) / 0.4, 0, 1) * 0.006
        vib_depth[i0:i1] = ramp
    freq = freq * (1 + vib_depth * np.sin(2 * np.pi * 5.2 * t))
    phase = 2 * np.pi * np.cumsum(freq) / SR
    tone = np.sin(phase) + 0.18 * np.sin(2 * phase) + 0.06 * np.sin(3 * phase)
    breath = fft_filter(rng.standard_normal(n), lo=1500, hi=5000, circular=False) * 0.12
    sm = np.convolve(amp, np.ones(int(0.01 * SR)) / int(0.01 * SR), mode="same")
    return (tone + breath) * sm, start


def kick(dur=0.45):
    n = int(SR * dur)
    t = t_of(n)
    f = 46 + 90 * np.exp(-t * 28)
    ph = 2 * np.pi * np.cumsum(f) / SR
    return np.sin(ph) * np.exp(-t * 7) * np.minimum(1, t / 0.001)


def tabla_ge(dur=0.6):
    """The bass drum of the pair: a low tone that bends up, then settles."""
    n = int(SR * dur)
    t = t_of(n)
    f = 85 + 35 * (1 - np.exp(-t * 9)) - 20 * np.exp(-t * 40)
    ph = 2 * np.pi * np.cumsum(f) / SR
    return np.sin(ph) * np.exp(-t * 5.5)


def tabla_na(pitch=62, dur=0.35, bright=1.0):
    """The treble drum: a ringing tone with its odd overtones, struck."""
    n = int(SR * dur)
    t = t_of(n)
    f0 = midi(pitch)
    sig = np.zeros(n)
    for h, a in ((1, 1), (2, 0.55), (3, 0.45 * bright), (4, 0.3 * bright), (5, 0.18 * bright)):
        sig += a * np.sin(2 * np.pi * f0 * h * t) * np.exp(-t * (9 + 5 * h))
    hit = fft_filter(rng.standard_normal(n), lo=2000, hi=8000, circular=False) * np.exp(-t * 300) * 0.4
    return sig + hit


def shaker(dur=0.09):
    n = int(SR * dur)
    t = t_of(n)
    x = fft_filter(rng.standard_normal(n), lo=5000, hi=None, circular=False)
    return x * np.minimum(1, t / 0.012) * np.exp(-t * 45)


def clap():
    n = int(SR * 0.3)
    t = t_of(n)
    x = fft_filter(rng.standard_normal(n), lo=900, hi=6000, circular=False)
    e = np.zeros(n)
    for k, d in enumerate((0, 0.009, 0.019)):
        i = int(d * SR)
        e[i:] += np.exp(-(t[i:] - d) * (180 if k < 2 else 22))
    return x * e


def riser(dur):
    n = int(SR * dur)
    t = t_of(n)
    x = rng.standard_normal(n)
    # Opening filter: mix a dark and a bright copy as the swell grows.
    dark = fft_filter(x, lo=200, hi=1200, circular=False)
    brt = fft_filter(x, lo=2500, hi=9000, circular=False)
    p = (t / dur) ** 2
    return (dark * (1 - p) + brt * p) * p


def dhol_dagga(dur=0.5):
    """The dhol's bass side, hit with the bent stick: a boom that drops in pitch, with a slap."""
    n = int(SR * dur)
    t = t_of(n)
    f = 68 + 70 * np.exp(-t * 22)
    ph = 2 * np.pi * np.cumsum(f) / SR
    slap = fft_filter(rng.standard_normal(n), lo=300, hi=2500, circular=False) * np.exp(-t * 120) * 0.5
    return (np.sin(ph) + 0.3 * np.sin(2 * ph)) * np.exp(-t * 7) + slap


def dhol_tilli(dur=0.18):
    """The dhol's treble side, the thin cane: a dry, bright crack."""
    n = int(SR * dur)
    t = t_of(n)
    crack = fft_filter(rng.standard_normal(n), lo=1200, hi=7000, circular=False) * np.exp(-t * 70)
    tone = np.sin(2 * np.pi * 420 * t) * np.exp(-t * 45) * 0.6
    return crack + tone


def bell(note, dur=1.2):
    """A small temple-style bell: inharmonic partials, long shimmer."""
    n = int(SR * dur)
    t = t_of(n)
    f0 = midi(note)
    sig = np.zeros(n)
    for r, a, d in ((1, 1, 3), (2.76, 0.5, 5), (5.40, 0.3, 8), (8.93, 0.15, 12)):
        if f0 * r < SR / 2.2:
            sig += a * np.sin(2 * np.pi * f0 * r * t) * np.exp(-t * d)
    return sig * np.minimum(1, t / 0.001)


# ── Score ──

CHORDS = {
    "D": ([50, 54, 57, 62, 64], 38),
    "A": ([45, 49, 52, 57, 61], 33),
    "Bm7": ([47, 50, 54, 57, 62], 35),
    "G": ([43, 50, 55, 57, 59], 31),
}
CYCLE = ["D", "A", "Bm7", "G"]


def chord_for(bar):
    return CYCLE[bar % 4]


# The flute's eight bars, as (midi, beat in bar, beats): a bouncing D-major hook, then its answer.
MELODY = [
    [(78, 0, 0.5), (81, 0.5, 0.5), (83, 1, 0.5), (81, 1.5, 0.5), (78, 2, 1), (76, 3, 0.5), (78, 3.5, 0.5)],
    [(76, 0, 0.5), (73, 0.5, 0.5), (76, 1, 1), (81, 2, 1.5), (78, 3.5, 0.5)],
    [(78, 0, 0.5), (81, 0.5, 0.5), (83, 1, 0.5), (86, 1.5, 0.5), (83, 2, 1), (81, 3, 1)],
    [(79, 0, 1.5), (78, 1.5, 0.5), (76, 2, 2)],
    [(86, 0, 0.5), (85, 0.5, 0.5), (83, 1, 0.5), (81, 1.5, 0.5), (83, 2, 1), (86, 3, 1)],
    [(88, 0, 1.5), (85, 1.5, 0.5), (81, 2, 1), (85, 3, 1)],
    [(83, 0, 0.5), (86, 0.5, 0.5), (83, 1, 0.5), (81, 1.5, 0.5), (78, 2, 1), (81, 3, 1)],
    [(79, 0, 0.5), (81, 0.5, 0.5), (78, 1, 1), (74, 2, 2)],
]

# Santoor figure per bar, as (index into the chord's upper notes, sixteenth step).
FIGURE = [(4, 0), (2, 2), (3, 3), (1, 4), (4, 6), (2, 8), (3, 10), (4, 11), (1, 12), (2, 14)]

# Dhol chaal on sixteenths: the bass side in a 3-3-2 bounce, the cane in between.
DAGGA = [(0, 1.0), (3, 0.7), (6, 0.8), (8, 1.0), (11, 0.7), (14, 0.8)]
TILLI = [(2, 0.5), (5, 0.4), (7, 0.6), (10, 0.5), (12, 0.4), (13, 0.35), (15, 0.6)]

C_START = PLAN.index("C")
D_START = PLAN.index("D")

drone, sant, pads, bas, fl, kik, tab, shk, clp, fx = (Bus() for _ in range(10))
pads_r = Bus()

for bar, sec in enumerate(PLAN):
    t0 = bar * BAR
    name = chord_for(bar)
    notes, root = CHORDS[name]
    level = {"A": 0, "B": 1, "C": 2, "D": 3}[sec]

    # Drone, lighter once the band is in.
    for k, nt in enumerate((45, 50, 50, 38)):
        drone.add(tanpura(nt, BAR * 1.4), t0 + k * BEAT, (0.5 if k < 3 else 0.6) * (1 if level == 0 else 0.6))

    pads.add(pad(notes, BAR + 0.6, seed=bar), t0, 1.0)
    pads_r.add(pad(notes, BAR + 0.6, detune=0.006, seed=bar + 100), t0, 1.0)

    # Santoor sparkle from the chord's upper notes, an octave up.
    upper = sorted(n + 12 for n in notes[1:]) + [notes[1] + 24]
    for idx, step in FIGURE:
        nt = upper[min(idx, len(upper) - 1)]
        vel = 0.9 if step % 4 == 0 else 0.6
        sant.add(santoor(nt, 1.1, bright=1.0 + 0.1 * level), t0 + step * BEAT / 4, vel)

    if level >= 1:
        # Bouncing octave bass.
        for beat, nt, ln in ((0, root, 0.45), (0.5, root + 12, 0.4), (1.5, root, 0.45), (2, root + 7, 0.45), (2.5, root + 12, 0.4), (3.5, root + 7, 0.4)):
            bas.add(bass(nt, ln * BEAT), t0 + beat * BEAT, 0.9)
        for step, v in DAGGA:
            tab.add(dhol_dagga(), t0 + step * BEAT / 4, v)
        for step, v in TILLI:
            tab.add(dhol_tilli(), t0 + step * BEAT / 4, v * 0.8)
        # Tambourine on eighths, the off-beats bright.
        for step in range(0, 16, 2):
            shk.add(shaker(0.12), t0 + step * BEAT / 4, 0.5 if step % 4 == 2 else 0.25)
        for b in (1, 3):
            clp.add(clap(), t0 + b * BEAT, 0.7)

    if level >= 2:
        if level == 2:
            phrase, up = MELODY[(bar - C_START) % 8], 0
        else:
            phrase, up = MELODY[4 + (bar - D_START) % 4], 12 if (bar - D_START) % 4 < 2 else 0
        line, _ = flute([(n + up, b, l) for n, b, l in phrase])
        fl.add(line, t0 + phrase[0][1] * BEAT, 0.55)

    if level >= 3:
        for b in range(4):
            kik.add(kick(), t0 + b * BEAT, 1.0)
        for b in (0, 2):
            sant.add(bell(86 if b == 0 else 93, 1.4), t0 + b * BEAT, 0.35)
    elif level == 2:
        for b in (0, 2):
            kik.add(kick(), t0 + b * BEAT, 0.85)

    # A lift into each new section.
    nxt = PLAN[(bar + 1) % BARS] if (LOOP or bar + 1 < BARS) else None
    if nxt and nxt != sec:
        fx.add(riser(BAR), t0, 0.16)

if PROMO:
    # The ending: one big hit on the home chord, then it rings out under bells.
    t_end = BARS * BAR
    notes, root = CHORDS["D"]
    pads.add(pad(notes, TAIL, seed=999), t_end, 1.1)
    pads_r.add(pad(notes, TAIL, detune=0.006, seed=998), t_end, 1.1)
    drone.add(tanpura(38, TAIL), t_end, 0.6)
    bas.add(bass(38, 1.0), t_end, 0.9)
    sant.add(santoor(86, 3.0), t_end, 0.9)
    sant.add(santoor(78, 3.0), t_end + 0.01, 0.6)
    sant.add(bell(98, 2.5), t_end, 0.4)
    kik.add(kick(), t_end, 1.0)
    tab.add(dhol_dagga(), t_end, 1.0)
    clp.add(clap(), t_end, 0.8)

# ── Mix ──


def norm(x):
    p = np.max(np.abs(x))
    return x / p if p > 0 else x


def echo(x, delay_s, feedback, count=5):
    """Feedback echo, darker each repeat."""
    out = x.copy()
    tap = x
    for k in range(1, count + 1):
        tap = fft_filter(tap, hi=3500) * feedback
        shift = int(delay_s * SR * k)
        out += np.roll(tap, shift) if LOOP else np.concatenate([np.zeros(shift), tap[: len(tap) - shift]])
    return out


def reverb(x, seconds=2.4, seed=0):
    n_ir = int(SR * seconds)
    r = np.random.default_rng(seed)
    t = t_of(n_ir)
    ir = r.standard_normal(n_ir) * np.exp(-t * 6.9 / seconds)
    ir = fft_filter(ir, lo=180, hi=6000, circular=False)
    ir[: int(0.012 * SR)] = 0  # pre-delay
    ir /= np.sqrt(np.sum(ir ** 2))
    if LOOP:
        L = len(x)
        irp = np.zeros(L)
        irp[:n_ir] = ir
        return np.fft.irfft(np.fft.rfft(x) * np.fft.rfft(irp), L)
    L = len(x) + n_ir
    return np.fft.irfft(np.fft.rfft(x, L) * np.fft.rfft(ir, L), L)[: len(x)]


# Sidechain: the pad, drone and bass duck a little on each kick, so the groove breathes.
env = np.zeros(LENGTH)
for bar, sec in enumerate(PLAN):
    if sec == "A":
        continue
    beats = range(4) if sec == "D" else ((0, 2) if sec == "C" else ())
    for b in beats:
        i = int((bar * BAR + b * BEAT) * SR) % LENGTH
        n = int(0.32 * SR)
        shape = 0.45 * np.exp(-t_of(n) * 9)
        end = min(LENGTH, i + n)
        env[i:end] = np.maximum(env[i:end], shape[: end - i])
duck = 1 - env

sant_wet = echo(sant.x, BEAT * 0.75, 0.38)
pad_l = norm(fft_filter(pads.x, hi=2600)) * duck
pad_r = norm(fft_filter(pads_r.x, hi=2600)) * duck
drn = norm(fft_filter(drone.x, hi=3800)) * (0.6 + 0.4 * duck)
bs = norm(fft_filter(bas.x, hi=900)) * duck
sn = norm(sant_wet)
fln = norm(fl.x) if np.any(fl.x) else fl.x
kk = norm(kik.x) if np.any(kik.x) else kik.x
tb = norm(tab.x) if np.any(tab.x) else tab.x
sh = norm(shk.x) if np.any(shk.x) else shk.x
cl = norm(clp.x) if np.any(clp.x) else clp.x
fxn = norm(fx.x) if np.any(fx.x) else fx.x

# (left, right) gains per part.
# Balanced by measured level per bar: bass and kick at the bottom, santoor and flute on top, the
# percussion between, the shaker just audible.
dry_l = 0.24 * pad_l + 0.12 * pad_r + 0.22 * drn + 0.21 * bs + 0.46 * sn + 0.27 * fln + 0.60 * kk + 0.48 * tb + 0.36 * sh + 0.42 * cl + 0.12 * fxn
dry_r = 0.12 * pad_l + 0.24 * pad_r + 0.22 * drn + 0.21 * bs + 0.58 * sn + 0.24 * fln + 0.60 * kk + 0.42 * tb + 0.44 * sh + 0.42 * cl + 0.12 * fxn
send = 0.5 * sn + 0.45 * fln + 0.25 * (pad_l + pad_r) + 0.18 * tb + 0.12 * cl + 0.2 * drn
wet_l = reverb(send, seed=1)
wet_r = reverb(send, seed=2)
L = dry_l + 0.24 * wet_l
R = dry_r + 0.24 * wet_r

# Gentle glue: soft saturation, then level to -1 dBFS.
L = np.tanh(1.3 * L)
R = np.tanh(1.3 * R)
peak = max(np.max(np.abs(L)), np.max(np.abs(R)))
gain = 10 ** (-1 / 20) / peak
L *= gain
R *= gain
if PROMO:
    fade = int(SR * 1.2)
    L[-fade:] *= np.linspace(1, 0, fade)
    R[-fade:] *= np.linspace(1, 0, fade)

root = os.path.join(os.path.dirname(__file__), "..")
if PROMO:
    path = os.path.join(root, "build-output", "promo", "year-review-promo-music.wav")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    data = np.stack([L, R], axis=1)
    channels = 2
else:
    # Phones play this through one speaker most of the time: mono keeps the app small.
    path = os.path.join(root, "assets", "audio", "year-review-loop.wav")
    data = ((L + R) / 2)[:, None]
    data = data / np.max(np.abs(data)) * 10 ** (-1 / 20)
    channels = 1
pcm = (np.clip(data, -1, 1) * 32767).astype("<i2")
with wave.open(path, "wb") as w:
    w.setnchannels(channels)
    w.setsampwidth(2)
    w.setframerate(SR)
    w.writeframes(pcm.tobytes())
print(f"wrote {path}: {len(pcm) / SR:.1f} s, {channels} ch, {SR} Hz, {os.path.getsize(path) / 1e6:.1f} MB")
